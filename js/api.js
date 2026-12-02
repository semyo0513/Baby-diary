/**
 * api.js - Google Apps Script 백엔드 통신 및 오프라인 outbox 큐
 * 모든 통신은 CORS preflight를 피하기 위해 Content-Type: text/plain POST로 전송
 */

import { CONFIG } from '../config.js';

const STORAGE_KEYS = {
  TOKEN: 'baby_food_token',
  ROLE: 'baby_food_role',
  OUTBOX: 'baby_food_outbox_queue',
  EDITOR_PIN: 'baby_food_editor_pin',
  VIEWER_PIN: 'baby_food_viewer_pin',
  PIN_VERIFIERS: 'baby_food_pin_verifiers'
};

const NON_OUTBOX_ACTIONS = new Set(['bootstrap', 'auth.login', 'sync.batch']);

let autoReloginAttempted = false;

export class ApiError extends Error {
  constructor(message, type = 'server', status = 0) {
    super(message);
    this.name = 'ApiError';
    this.type = type; // 'network' | 'auth' | 'permission' | 'server'
    this.status = status;
  }
}

function getStorage() {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

export function getToken() {
  const ls = getStorage();
  return ls ? (ls.getItem(STORAGE_KEYS.TOKEN) || '') : '';
}

export function hasStoredToken() {
  return Boolean(getToken());
}

export function getRole() {
  const ls = getStorage();
  return ls ? (ls.getItem(STORAGE_KEYS.ROLE) || 'viewer') : 'viewer';
}

export function setAuth(token, role) {
  const ls = getStorage();
  if (!ls) return;
  ls.setItem(STORAGE_KEYS.TOKEN, token);
  ls.setItem(STORAGE_KEYS.ROLE, role);
  autoReloginAttempted = false;
}

export function clearAuth() {
  const ls = getStorage();
  if (!ls) return;
  ls.removeItem(STORAGE_KEYS.TOKEN);
  ls.removeItem(STORAGE_KEYS.ROLE);
  ls.removeItem(STORAGE_KEYS.EDITOR_PIN);
  ls.removeItem(STORAGE_KEYS.VIEWER_PIN);
}

/**
 * JWT 페이로드 디코딩 (만료 시간 클라이언트 확인용)
 */
export function parseJwtPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr = typeof atob === 'function'
      ? decodeURIComponent(Array.from(atob(padded), c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''))
      : Buffer.from(padded, 'base64').toString('utf8');
    return JSON.parse(jsonStr);
  } catch (e) {
    return null;
  }
}

export function isTokenExpired(token = getToken()) {
  if (!token) return true;
  const payload = parseJwtPayload(token);
  if (!payload) return true;
  if (payload.exp && Date.now() >= payload.exp) return true;
  return false;
}

export function isAuthenticated() {
  const token = getToken();
  return Boolean(token) && !isTokenExpired(token);
}

export function hasSavedEditorPin() {
  const ls = getStorage();
  return Boolean(ls && ls.getItem(STORAGE_KEYS.EDITOR_PIN));
}

/**
 * 서버 오류 메시지 유형 분류
 */
export function classifyServerError(message = '') {
  const msg = String(message);
  if (
    msg.includes('인증 토큰이 누락') ||
    msg.includes('인증 세션이 만료') ||
    msg.includes('토큰 서명이 유효하지') ||
    msg.includes('유효하지 않은 인증 토큰')
  ) {
    return 'auth';
  }
  if (msg.includes('조회 전용(viewer)') || msg.includes('권한')) {
    return 'permission';
  }
  return 'server';
}

/**
 * UUID 생성 유틸
 */
export function generateUuid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'op_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
}

/**
 * 기본 API 호출 함수
 */
export async function request(action, payload = {}, opId = generateUuid()) {
  const gasUrl = CONFIG.GAS_URL;

  const reqBody = {
    action: action,
    token: getToken(),
    opId: opId,
    payload: payload
  };

  // GAS_URL 미설정 시 오프라인/로컬 모드로 처리
  if (!gasUrl || gasUrl.trim() === '') {
    console.warn('[API] GAS_URL이 설정되지 않아 로컬 모드로 동작합니다.');
    return { ok: true, data: null, isLocal: true };
  }

  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!isOnline) {
    const netErr = new ApiError('네트워크에 연결되어 있지 않습니다.', 'network');
    if (!NON_OUTBOX_ACTIONS.has(action)) {
      enqueueOutbox({ action, payload, opId, timestamp: Date.now() });
    }
    throw netErr;
  }

  try {
    const res = await fetch(gasUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(reqBody),
      redirect: 'follow'
    });

    if (!res.ok) {
      throw new ApiError(`HTTP 오류: ${res.status} ${res.statusText}`, 'server', res.status);
    }

    const rawText = await res.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch (parseErr) {
      throw new ApiError('서버 응답 형식이 올바르지 않습니다. GAS 배포 설정을 확인해주세요.', 'server', res.status);
    }

    if (!data.ok) {
      const errType = classifyServerError(data.error);
      throw new ApiError(data.error || '요청 처리 중 오류가 발생했습니다.', errType, res.status);
    }

    return data;
  } catch (err) {
    const apiErr = err instanceof ApiError
      ? err
      : new ApiError(err && err.message ? err.message : '네트워크 통신 실패', 'network');

    // sync.batch / bootstrap / auth.login 은 절대 outbox에 중첩 적재하지 않음
    if (!NON_OUTBOX_ACTIONS.has(action) && (apiErr.type === 'network' || apiErr.type === 'auth')) {
      enqueueOutbox({ action, payload, opId, timestamp: Date.now() });
    }

    if (apiErr.type === 'auth') {
      clearAuth();
    }

    throw apiErr;
  }
}

// =============================================================================
// Outbox 큐 관리 (오프라인 쓰기 동기화)
// =============================================================================

/**
 * 과거 버그로 sync.batch가 중첩 적재된 큐를 평탄화 및 중복 제거
 */
export function normalizeOutboxQueue(rawQueue) {
  if (!Array.isArray(rawQueue)) return { queue: [], changed: true };

  const flattened = [];
  const seenOpIds = new Set();
  let changed = false;

  function visit(item) {
    if (!item || typeof item !== 'object') {
      changed = true;
      return;
    }
    if (item.action === 'sync.batch') {
      changed = true;
      const nestedOps = item.payload && Array.isArray(item.payload.ops) ? item.payload.ops : [];
      for (const inner of nestedOps) {
        visit(inner);
      }
      return;
    }
    if (!item.action || NON_OUTBOX_ACTIONS.has(item.action)) {
      changed = true;
      return;
    }
    const id = item.opId || generateUuid();
    if (!item.opId) changed = true;
    if (seenOpIds.has(id)) {
      changed = true;
      return;
    }
    seenOpIds.add(id);
    flattened.push({ ...item, opId: id });
  }

  for (const entry of rawQueue) {
    visit(entry);
  }

  return { queue: flattened, changed };
}

export function getOutbox() {
  const ls = getStorage();
  if (!ls) return [];
  try {
    const raw = JSON.parse(ls.getItem(STORAGE_KEYS.OUTBOX) || '[]');
    const { queue, changed } = normalizeOutboxQueue(raw);
    if (changed) {
      setOutbox(queue);
    }
    return queue;
  } catch (e) {
    return [];
  }
}

export function setOutbox(queue) {
  const ls = getStorage();
  if (!ls) return;
  ls.setItem(STORAGE_KEYS.OUTBOX, JSON.stringify(queue));
}

export function enqueueOutbox(item) {
  if (!item || !item.action || NON_OUTBOX_ACTIONS.has(item.action)) return;
  const queue = getOutbox();
  if (!queue.some(q => q.opId === item.opId)) {
    queue.push(item);
    setOutbox(queue);
  }
}

/**
 * 대기 중인 outbox 작업 백엔드로 일괄 전송
 * 성공한 항목만 제거하고 실패한 항목은 유지하여 데이터 유실 방지
 */
export async function flushOutbox() {
  const queue = getOutbox();
  if (queue.length === 0 || !CONFIG.GAS_URL) {
    return { flushed: 0, remaining: queue.length };
  }
  if (!isAuthenticated()) {
    return { flushed: 0, remaining: queue.length, reason: 'auth_required', error: '로그인이 필요합니다.' };
  }

  try {
    const res = await request('sync.batch', { ops: queue });
    const results = Array.isArray(res.data) ? res.data : null;

    if (!results) {
      setOutbox([]);
      return { flushed: queue.length, remaining: 0, result: res.data };
    }

    const resultMap = new Map();
    for (const r of results) {
      if (r && r.opId) {
        resultMap.set(r.opId, r);
      }
    }

    const remainingOps = [];
    const failedErrors = [];
    for (const op of queue) {
      const itemRes = resultMap.get(op.opId);
      if (itemRes && itemRes.ok === false) {
        remainingOps.push(op);
        if (itemRes.error) failedErrors.push(itemRes.error);
      }
    }

    setOutbox(remainingOps);
    return {
      flushed: queue.length - remainingOps.length,
      remaining: remainingOps.length,
      result: results,
      error: failedErrors.length > 0 ? failedErrors[0] : null
    };
  } catch (err) {
    console.warn('[Outbox] 동기화 실패 (다음 온라인 시도 대기):', err.message);
    return {
      flushed: 0,
      remaining: queue.length,
      reason: err.type === 'auth' ? 'auth_required' : (err.type || 'network'),
      error: err.message
    };
  }
}

async function hashPinOffline(pin) {
  const raw = `${String(pin).trim()}:baby_food_offline_2026`;
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return '';
}

/**
 * PIN 로그인 호출
 */
export async function loginWithPin(pin) {
  const cleanPin = String(pin).trim();
  const res = await request('auth.login', { pin: cleanPin });
  if (res.data && res.data.token) {
    setAuth(res.data.token, res.data.role);
    const ls = getStorage();
    if (ls) {
      // 평문 PIN은 저장하지 않고 오프라인 잠금 해제용 SHA-256 해시만 보관
      ls.removeItem(STORAGE_KEYS.EDITOR_PIN);
      ls.removeItem(STORAGE_KEYS.VIEWER_PIN);
      const pinHash = await hashPinOffline(cleanPin);
      if (pinHash) {
        try {
          const prev = JSON.parse(ls.getItem(STORAGE_KEYS.PIN_VERIFIERS) || '{}');
          if (res.data.role === 'editor') prev.editorHash = pinHash;
          else prev.viewerHash = pinHash;
          ls.setItem(STORAGE_KEYS.PIN_VERIFIERS, JSON.stringify(prev));
        } catch (e) {
          // ignore
        }
      }
    }
  }
  return res.data;
}

/**
 * 오프라인 상태에서 기존에 인증된 적 있는 PIN인지 해시 대조
 */
export async function verifyOfflinePin(pin) {
  const ls = getStorage();
  if (!ls) return null;
  const cleanPin = String(pin || '').trim();
  if (!cleanPin) return null;
  const pinHash = await hashPinOffline(cleanPin);
  if (!pinHash) return null;
  try {
    const verifiers = JSON.parse(ls.getItem(STORAGE_KEYS.PIN_VERIFIERS) || '{}');
    if (verifiers.editorHash && verifiers.editorHash === pinHash) return 'editor';
    if (verifiers.viewerHash && verifiers.viewerHash === pinHash) return 'viewer';
  } catch (e) {
    return null;
  }
  return null;
}

/**
 * 보안상 토큰 만료/로그아웃 시 자동 재로그인으로 잠금을 우회하지 않음
 */
export async function tryAutoRelogin() {
  return false;
}
