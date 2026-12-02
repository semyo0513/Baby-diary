/**
 * store.js - 상태 관리, 캐시 우선 렌더링, 낙관적 UI 업데이트 및 오프라인 데이터 구출/동기화
 */

import {
  request,
  getRole,
  flushOutbox,
  generateUuid,
  isAuthenticated,
  hasStoredToken,
  tryAutoRelogin,
  clearAuth,
  getOutbox,
  ApiError
} from './api.js';
import { CONFIG } from '../config.js';
import { getTodayYMD, diffDays } from './dates.js';
import { forecast, calculateRate, recommendBundles, getNewIngredients } from './forecast.js';

const CACHE_KEY = 'baby_food_cached_state';

export const COMMERCIAL_INGREDIENT_ID = 'commercial';
const DEFAULT_ING_IDS = new Set(['ing_rice', 'ing_oat', 'ing_zuc']);
const DEFAULT_MADE_KEY = '2026-10-08|ing_rice|12|초기 쌀미음 제작';

export function isCommercialMeal(meal) {
  return Boolean(meal && meal.ingredient_id === COMMERCIAL_INGREDIENT_ID);
}

export function getCommercialMemo(meal) {
  if (!meal) return '';
  if (meal.commercial_memo) return String(meal.commercial_memo).trim();
  const name = String(meal.name || '').trim();
  if (name.startsWith('시판: ')) return name.slice(4).trim();
  if (name === '시판이유식') return '';
  return name;
}

export function formatCommercialMealName(memo) {
  const clean = String(memo || '').trim();
  return clean ? `시판: ${clean}` : '시판이유식';
}

export function makeMadeEventKey(evt) {
  if (!evt) return '';
  return `${evt.date || ''}|${evt.ingredient_id || ''}|${evt.delta || 0}|${evt.memo || ''}`;
}

function groupMealsToPayload(items) {
  const grouped = {};
  for (const it of items) {
    const no = it.meal_no || 1;
    if (!grouped[no]) grouped[no] = [];
    grouped[no].push({
      id: it.id,
      ingredient_id: it.ingredient_id,
      name: it.name,
      grams: it.grams,
      prepared_grams: it.prepared_grams,
      cubes_used: it.cubes_used,
      use_cube: it.use_cube !== false && String(it.use_cube).toUpperCase() !== 'FALSE'
    });
  }
  return Object.keys(grouped)
    .sort((a, b) => Number(a) - Number(b))
    .map(no => ({
      meal_no: parseInt(no, 10),
      items: grouped[no]
    }));
}

/**
 * 브라우저 로컬 캐시와 서버 부트스트랩 결과를 비교하여
 * 서버에 아직 저장되지 않은 브라우저 전용 오프라인 데이터를 추출한다.
 */
export function findUnsyncedLocalChanges(localState, serverData) {
  const serverItems = (serverData && Array.isArray(serverData.items)) ? serverData.items : [];
  const serverDayLogs = (serverData && serverData.dayLogs) ? serverData.dayLogs : {};
  const serverIngredients = (serverData && Array.isArray(serverData.ingredients)) ? serverData.ingredients : [];
  const serverMadeEvents = (serverData && Array.isArray(serverData.madeEvents)) ? serverData.madeEvents : [];

  const serverMealIds = new Set(serverItems.map(m => m.id));
  const knownSyncedMealIds = new Set(localState.knownSyncedMealIds || []);
  const dirtyDatesSet = new Set(localState.dirtyDates || []);

  const serverMealsByDate = {};
  for (const m of serverItems) {
    if (String(m.deleted).toUpperCase() === 'TRUE') continue;
    if (!serverMealsByDate[m.date]) serverMealsByDate[m.date] = [];
    serverMealsByDate[m.date].push(m);
  }

  const localMealsByDate = {};
  for (const m of (localState.meals || [])) {
    if (String(m.deleted).toUpperCase() === 'TRUE') continue;
    if (!localMealsByDate[m.date]) localMealsByDate[m.date] = [];
    localMealsByDate[m.date].push(m);
  }

  const candidateDates = new Set([
    ...dirtyDatesSet,
    ...Object.keys(localMealsByDate),
    ...Object.keys(localState.dayLogs || {})
  ]);

  const datesToUpload = [];
  for (const date of Array.from(candidateDates).sort()) {
    const localMeals = localMealsByDate[date] || [];
    const serverMeals = serverMealsByDate[date] || [];
    const isDirtyDate = dirtyDatesSet.has(date);

    const unsyncedLocalMeals = localMeals.filter(
      m => !serverMealIds.has(m.id) && (isDirtyDate || !knownSyncedMealIds.has(m.id))
    );

    const localLog = localState.dayLogs ? localState.dayLogs[date] : null;
    const serverLog = serverDayLogs[date] || null;
    const hasLocalLogContent = Boolean(localLog && (localLog.appetite || localLog.tags || localLog.memo));
    const isLogNewer = Boolean(
      localLog && localLog.updated_at && (!serverLog || !serverLog.updated_at || localLog.updated_at > serverLog.updated_at)
    );
    const isLogUnsynced = hasLocalLogContent && (isDirtyDate || !serverLog || isLogNewer);

    if (!isDirtyDate && unsyncedLocalMeals.length === 0 && !isLogUnsynced) {
      continue;
    }

    // dirtyDate인 경우 사용자가 오프라인에서 삭제/수정한 최신 로컬 목록을 우선 유지하고,
    // 서버에만 있는 타 기기 신규 항목이 있으면 함께 보존
    let mergedMeals;
    if (isDirtyDate) {
      mergedMeals = [...localMeals];
    } else {
      const mergedMap = new Map();
      for (const sm of serverMeals) mergedMap.set(sm.id, sm);
      for (const lm of unsyncedLocalMeals) mergedMap.set(lm.id, lm);
      mergedMeals = Array.from(mergedMap.values());
    }

    const mergedDayLog = isLogUnsynced
      ? {
          appetite: localLog.appetite || '',
          tags: localLog.tags || '',
          memo: localLog.memo || ''
        }
      : (serverLog
          ? {
              appetite: serverLog.appetite || '',
              tags: serverLog.tags || '',
              memo: serverLog.memo || ''
            }
          : null);

    datesToUpload.push({
      date,
      meals: groupMealsToPayload(mergedMeals),
      rawMeals: mergedMeals,
      dayLog: mergedDayLog
    });
  }

  // 재료 구출
  const serverIngIds = new Set(serverIngredients.map(i => i.id));
  const knownSyncedIngIds = new Set(localState.knownSyncedIngredientIds || []);
  const dirtyIngIds = new Set(localState.dirtyIngredientIds || []);
  const ingredientsToUpload = (localState.ingredients || []).filter(ing => {
    if (!ing || !ing.id) return false;
    if (serverIngIds.has(ing.id)) return false;
    if (dirtyIngIds.has(ing.id)) return true;
    return !knownSyncedIngIds.has(ing.id) && !DEFAULT_ING_IDS.has(ing.id);
  });

  // 큐브 제작 이벤트 구출
  const serverMadeKeys = new Set(serverMadeEvents.map(makeMadeEventKey));
  const knownMadeKeys = new Set(localState.knownSyncedMadeKeys || []);
  const dirtyMadeKeys = new Set(localState.dirtyMadeKeys || []);
  const madeEventsToUpload = (localState.madeEvents || []).filter(evt => {
    const key = makeMadeEventKey(evt);
    if (!key || serverMadeKeys.has(key)) return false;
    if (dirtyMadeKeys.has(key)) return true;
    return !knownMadeKeys.has(key) && key !== DEFAULT_MADE_KEY;
  });

  // 설정 구출
  const settingsToUpload = localState.settingsDirty ? { ...localState.settings } : null;

  return {
    datesToUpload,
    ingredientsToUpload,
    madeEventsToUpload,
    settingsToUpload
  };
}

// 기본 초기 상태
const defaultState = {
  settings: {
    baby_name: '이은',
    birth_date: '2026-04-24',
    solid_start_date: '2026-10-09',
    count_inclusive: 'TRUE',
    warn_stock: '2',
    due_stock: '1',
    lead_days: '0',
    usage_window_days: '7',
    watch_days: '3',
    stage_json: ''
  },
  ingredients: [
    { id: 'ing_rice', name: '쌀미음', category: 'base', color: '#FF8A65', cube_g: 30, track_cube: 'TRUE', usage_mode: 'fixed', daily_rate: 1, active: 'TRUE', sort: 1 },
    { id: 'ing_oat', name: '오트밀', category: 'base', color: '#FFA726', cube_g: 20, track_cube: 'TRUE', usage_mode: 'fixed', daily_rate: 1, active: 'TRUE', sort: 2 },
    { id: 'ing_zuc', name: '애호박', category: 'topping', color: '#66BB6A', cube_g: 10, track_cube: 'TRUE', usage_mode: 'auto', daily_rate: 0, active: 'TRUE', sort: 3 }
  ],
  meals: [], // MealItems
  dayLogs: {}, // { 'YYYY-MM-DD': { date, appetite, tags, memo } }
  cubeSummary: {
    ing_rice: { stock: 5, recentEaten: {}, firstUsed: '2026-10-09', lastMade: '2026-10-08' },
    ing_oat: { stock: 0, recentEaten: {}, firstUsed: null, lastMade: null },
    ing_zuc: { stock: 6, recentEaten: {}, firstUsed: null, lastMade: null }
  },
  madeEvents: [
    { date: '2026-10-08', ingredient_id: 'ing_rice', delta: 12, memo: '초기 쌀미음 제작' }
  ],
  presets: [],
  selectedDate: getTodayYMD(),
  selectedMonth: getTodayYMD().slice(0, 7),
  currentTab: 'home',
  syncStatus: 'synced', // 'synced' | 'syncing' | 'offline' | 'auth_required' | 'error' | 'local'
  dirtyDates: [],
  settingsDirty: false,
  dirtyIngredientIds: [],
  dirtyMadeKeys: [],
  knownSyncedMealIds: [],
  knownSyncedIngredientIds: [],
  knownSyncedMadeKeys: [],
  lastSyncedAt: null,
  lastSyncError: null
};

class Store {
  constructor() {
    this.state = this.loadCache();
    this.listeners = new Set();
    this._syncPromise = null;
  }

  loadCache() {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...defaultState };
    }
    try {
      const saved = window.localStorage.getItem(CACHE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        const restoredStatus = parsed.syncStatus === 'syncing' ? 'synced' : (parsed.syncStatus || 'synced');
        return {
          ...defaultState,
          ...parsed,
          syncStatus: restoredStatus,
          dirtyDates: Array.isArray(parsed.dirtyDates) ? parsed.dirtyDates : [],
          dirtyIngredientIds: Array.isArray(parsed.dirtyIngredientIds) ? parsed.dirtyIngredientIds : [],
          dirtyMadeKeys: Array.isArray(parsed.dirtyMadeKeys) ? parsed.dirtyMadeKeys : [],
          knownSyncedMealIds: Array.isArray(parsed.knownSyncedMealIds) ? parsed.knownSyncedMealIds : [],
          knownSyncedIngredientIds: Array.isArray(parsed.knownSyncedIngredientIds) ? parsed.knownSyncedIngredientIds : [],
          knownSyncedMadeKeys: Array.isArray(parsed.knownSyncedMadeKeys) ? parsed.knownSyncedMadeKeys : [],
          selectedDate: getTodayYMD(),
          selectedMonth: getTodayYMD().slice(0, 7)
        };
      }
    } catch (e) {
      console.warn('[Store] 캐시 로드 실패:', e);
    }
    return { ...defaultState };
  }

  saveCache() {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(CACHE_KEY, JSON.stringify(this.state));
    } catch (e) {
      console.warn('[Store] 캐시 저장 실패:', e);
    }
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify() {
    this.saveCache();
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch (err) {
        console.error('[Store] 리스너 호출 오류:', err);
      }
    }
  }

  getState() {
    return this.state;
  }

  setTab(tab) {
    this.state.currentTab = tab;
    this.notify();
  }

  setSelectedDate(dateStr) {
    this.state.selectedDate = dateStr;
    this.notify();
  }

  setSelectedMonth(monthStr) {
    this.state.selectedMonth = monthStr;
    this.notify();
  }

  _markDirtyDate(dateStr) {
    if (!dateStr) return;
    if (!Array.isArray(this.state.dirtyDates)) this.state.dirtyDates = [];
    if (!this.state.dirtyDates.includes(dateStr)) {
      this.state.dirtyDates.push(dateStr);
    }
  }

  _clearDirtyDate(dateStr) {
    if (!Array.isArray(this.state.dirtyDates)) return;
    this.state.dirtyDates = this.state.dirtyDates.filter(d => d !== dateStr);
  }

  _updateStatusFromError(err) {
    if (!err) return;
    this.state.lastSyncError = err.message || '동기화 오류';
    if (err.type === 'auth') {
      this.state.syncStatus = 'auth_required';
    } else if (err.type === 'network') {
      this.state.syncStatus = 'offline';
    } else {
      this.state.syncStatus = 'error';
    }
  }

  getPendingSyncCount() {
    const outboxLen = getOutbox().length;
    const dirtyDatesLen = (this.state.dirtyDates || []).length;
    const dirtyIngLen = (this.state.dirtyIngredientIds || []).length;
    const dirtyMadeLen = (this.state.dirtyMadeKeys || []).length;
    const settingsDirty = this.state.settingsDirty ? 1 : 0;
    return Math.max(outboxLen, dirtyDatesLen + dirtyIngLen + dirtyMadeLen + settingsDirty);
  }

  // ===========================================================================
  // 백엔드 동기화 (Outbox Flush -> Bootstrap -> 로컬 미전송 데이터 구출/병합)
  // ===========================================================================
  async refreshData() {
    if (this._syncPromise) {
      return this._syncPromise;
    }
    this._syncPromise = this._performRefreshData();
    try {
      return await this._syncPromise;
    } finally {
      this._syncPromise = null;
    }
  }

  async _performRefreshData() {
    if (!CONFIG.GAS_URL || CONFIG.GAS_URL.trim() === '') {
      this.state.syncStatus = 'local';
      this.state.lastSyncError = null;
      this.notify();
      return { ok: true, mode: 'local', flushed: 0, rescued: 0 };
    }

    // 만료 토큰 감지 시 저장된 PIN으로 1회 자동 재인증 시도
    if (!isAuthenticated()) {
      if (hasStoredToken()) {
        await tryAutoRelogin();
      }
      if (!isAuthenticated()) {
        this.state.syncStatus = 'auth_required';
        this.state.lastSyncError = '구글 드라이브 동기화를 위해 PIN 로그인이 필요합니다.';
        this.notify();
        return { ok: false, reason: 'auth_required', error: this.state.lastSyncError };
      }
    }

    this.state.syncStatus = 'syncing';
    this.notify();

    // 덮어쓰기 전에 현재 브라우저 로컬 상태 스냅샷 보관
    const preSyncState = JSON.parse(JSON.stringify(this.state));

    try {
      // 1. 대기 중인 outbox 먼저 서버로 전송
      const flushRes = await flushOutbox();
      if (flushRes.reason === 'auth_required') {
        clearAuth();
        this.state.syncStatus = 'auth_required';
        this.state.lastSyncError = flushRes.error || '로그인이 필요합니다.';
        this.notify();
        return { ok: false, reason: 'auth_required', error: this.state.lastSyncError };
      }
      if (flushRes.reason === 'network') {
        this.state.syncStatus = 'offline';
        this.state.lastSyncError = flushRes.error || '네트워크 연결 없음';
        this.notify();
        return { ok: false, reason: 'offline', error: this.state.lastSyncError };
      }

      // 2. 서버 부트스트랩 조회
      let res = await request('bootstrap', { month: this.state.selectedMonth });
      if (res.isLocal) {
        this.state.syncStatus = 'local';
        this.notify();
        return { ok: true, mode: 'local', flushed: 0, rescued: 0 };
      }

      let serverData = res.data || {};

      // 3. 브라우저에만 저장되어 있던 미전송 데이터 구출 및 드라이브 업로드
      const unsynced = findUnsyncedLocalChanges(preSyncState, serverData);
      let rescuedCount = 0;
      const failedDates = new Set();
      let rescueError = null;

      const hasUnsynced =
        unsynced.datesToUpload.length > 0 ||
        unsynced.ingredientsToUpload.length > 0 ||
        unsynced.madeEventsToUpload.length > 0 ||
        Boolean(unsynced.settingsToUpload);

      if (hasUnsynced && getRole() === 'editor') {
        for (const ing of unsynced.ingredientsToUpload) {
          try {
            await request('ingredient.save', ing);
            rescuedCount++;
          } catch (e) {
            rescueError = e;
          }
        }

        for (const evt of unsynced.madeEventsToUpload) {
          try {
            await request('cube.made', {
              ingredient_id: evt.ingredient_id,
              qty: parseFloat(evt.delta) || 0,
              date: evt.date,
              memo: evt.memo || ''
            });
            rescuedCount++;
          } catch (e) {
            rescueError = e;
          }
        }

        for (const dItem of unsynced.datesToUpload) {
          try {
            await request('day.save', {
              date: dItem.date,
              meals: dItem.meals,
              dayLog: dItem.dayLog
            });
            rescuedCount++;
          } catch (e) {
            failedDates.add(dItem.date);
            rescueError = e;
          }
        }

        if (unsynced.settingsToUpload) {
          try {
            await request('settings.save', unsynced.settingsToUpload);
            rescuedCount++;
          } catch (e) {
            rescueError = e;
          }
        }

        // 구출 업로드 후 최신 서버 상태 재조회
        if (rescuedCount > 0) {
          const refreshed = await request('bootstrap', { month: this.state.selectedMonth });
          if (refreshed && refreshed.data) {
            serverData = refreshed.data;
          }
        }
      }

      // 4. 서버 상태 반영 (단, 조회자 모드이거나 업로드 실패한 날짜는 로컬 데이터 보존!)
      if (serverData) {
        if (serverData.settings && !this.state.settingsDirty) {
          this.state.settings = { ...this.state.settings, ...serverData.settings };
        }
        if (serverData.ingredients) {
          const serverIngIds = new Set(serverData.ingredients.map(i => i.id));
          const preservedIngs = getRole() !== 'editor'
            ? unsynced.ingredientsToUpload.filter(i => !serverIngIds.has(i.id))
            : [];
          this.state.ingredients = [...serverData.ingredients, ...preservedIngs];
        }
        if (serverData.items) {
          let mergedItems = [...serverData.items];
          const preserveDates = new Set(failedDates);
          if (getRole() !== 'editor') {
            unsynced.datesToUpload.forEach(d => preserveDates.add(d.date));
          }
          if (preserveDates.size > 0) {
            mergedItems = mergedItems.filter(m => !preserveDates.has(m.date));
            for (const dItem of unsynced.datesToUpload) {
              if (preserveDates.has(dItem.date)) {
                mergedItems.push(...dItem.rawMeals);
              }
            }
          }
          this.state.meals = mergedItems;
        }
        if (serverData.dayLogs) {
          const mergedLogs = { ...serverData.dayLogs };
          for (const dItem of unsynced.datesToUpload) {
            if ((failedDates.has(dItem.date) || getRole() !== 'editor') && dItem.dayLog) {
              mergedLogs[dItem.date] = {
                date: dItem.date,
                ...dItem.dayLog,
                updated_at: preSyncState.dayLogs?.[dItem.date]?.updated_at || new Date().toISOString()
              };
            }
          }
          this.state.dayLogs = mergedLogs;
        }
        if (serverData.cubeSummary) this.state.cubeSummary = serverData.cubeSummary;
        if (serverData.madeEvents) this.state.madeEvents = serverData.madeEvents;
        if (serverData.presets) this.state.presets = serverData.presets;
      }

      // 5. 동기화 이력 메타데이터 갱신
      this.state.knownSyncedMealIds = (serverData.items || []).map(m => m.id).filter(Boolean);
      this.state.knownSyncedIngredientIds = (serverData.ingredients || []).map(i => i.id).filter(Boolean);
      this.state.knownSyncedMadeKeys = (serverData.madeEvents || []).map(makeMadeEventKey).filter(Boolean);
      this.state.dirtyDates = Array.from(failedDates);
      if (getRole() === 'editor' && !rescueError) {
        this.state.settingsDirty = false;
        this.state.dirtyIngredientIds = [];
        this.state.dirtyMadeKeys = [];
      }

      if (rescueError) {
        this.state.syncStatus = rescueError.type === 'network' ? 'offline' : 'error';
        this.state.lastSyncError = rescueError.message;
        return {
          ok: false,
          reason: this.state.syncStatus,
          error: rescueError.message,
          flushed: flushRes.flushed || 0,
          rescued: rescuedCount
        };
      }

      if (flushRes.error && flushRes.remaining > 0) {
        this.state.syncStatus = 'error';
        this.state.lastSyncError = flushRes.error;
        return {
          ok: false,
          reason: 'error',
          error: flushRes.error,
          flushed: flushRes.flushed || 0,
          rescued: rescuedCount
        };
      }

      if (hasUnsynced && getRole() !== 'editor') {
        this.state.syncStatus = 'auth_required';
        this.state.lastSyncError = '조회자 권한입니다. 브라우저 기록을 드라이브에 저장하려면 편집자 PIN으로 로그인해주세요.';
        return {
          ok: false,
          reason: 'permission',
          error: this.state.lastSyncError,
          flushed: 0,
          rescued: 0
        };
      }

      this.state.syncStatus = 'synced';
      this.state.lastSyncedAt = new Date().toISOString();
      this.state.lastSyncError = null;
      return {
        ok: true,
        flushed: flushRes.flushed || 0,
        rescued: rescuedCount
      };
    } catch (err) {
      console.warn('[Store] 동기화 실패:', err.message);
      this._updateStatusFromError(err);
      return {
        ok: false,
        reason: this.state.syncStatus,
        error: err.message
      };
    } finally {
      this.notify();
    }
  }

  // ===========================================================================
  // 질의 헬퍼
  // ===========================================================================
  getIngredientsMap() {
    const map = {};
    for (const ing of this.state.ingredients) {
      map[ing.id] = ing;
    }
    return map;
  }

  getDuplicateIngredientNames() {
    const counts = new Map();
    for (const ing of this.state.ingredients) {
      if (!ing || String(ing.active).toUpperCase() === 'FALSE') continue;
      const key = String(ing.name || '').trim();
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const dups = new Set();
    for (const [name, cnt] of counts.entries()) {
      if (cnt > 1) dups.add(name);
    }
    return dups;
  }

  formatIngredientLabel(ing) {
    if (!ing) return '';
    const name = String(ing.name || '').trim();
    const cubeG = parseFloat(ing.cube_g);
    if (this.getDuplicateIngredientNames().has(name) && !isNaN(cubeG) && cubeG > 0) {
      return `${name} (${cubeG}g)`;
    }
    return name;
  }

  getMealsForDate(dateStr) {
    return this.state.meals.filter(m => m.date === dateStr && String(m.deleted).toUpperCase() !== 'TRUE');
  }

  /**
   * 식단이 입력된 날짜 집합 반환 (이유식 디데이 계산용)
   */
  getRecordedMealDates() {
    const set = new Set();
    for (const m of this.state.meals) {
      if (m && m.date && String(m.deleted).toUpperCase() !== 'TRUE') {
        set.add(m.date);
      }
    }
    return set;
  }

  getDayLog(dateStr) {
    return this.state.dayLogs[dateStr] || null;
  }

  /**
   * 단일 재료에 대한 실시간 제작일 예측 계산
   */
  getForecastForIngredient(ingId) {
    const ing = this.state.ingredients.find(i => i.id === ingId);
    if (!ing) return null;

    const summary = this.state.cubeSummary[ingId] || { stock: 0, recentEaten: {}, firstUsed: null };
    const today = getTodayYMD();

    // 오늘 먹은 양
    const mealsToday = this.getMealsForDate(today).filter(m => m.ingredient_id === ingId);
    let eatenToday = 0;
    for (const m of mealsToday) {
      eatenToday += parseFloat(m.cubes_used) || 0;
    }

    // 최근 W일간 소진 합
    const windowDays = parseInt(this.state.settings.usage_window_days, 10) || 7;
    let recentSum = 0;
    if (summary.recentEaten) {
      for (const [d, count] of Object.entries(summary.recentEaten)) {
        if (d < today && diffDays(d, today) <= windowDays) {
          recentSum += count;
        }
      }
    }

    // 사용 가능 일수
    let availableDays = windowDays;
    const refDate = summary.firstUsed || this.state.settings.solid_start_date;
    if (refDate) {
      const daysSinceStart = diffDays(refDate, today);
      if (daysSinceStart >= 0) {
        availableDays = Math.min(windowDays, Math.max(1, daysSinceStart));
      }
    }

    const rate = calculateRate(ing, {
      recentEatenSum: recentSum,
      windowDays: windowDays,
      availableDays: availableDays
    });

    const settings = {
      warn_stock: parseFloat(this.state.settings.warn_stock) || 2,
      due_stock: parseFloat(this.state.settings.due_stock) || 1,
      lead_days: parseFloat(this.state.settings.lead_days) || 0
    };

    const fc = forecast({
      stock: summary.stock || 0,
      rate: rate,
      eatenToday: eatenToday,
      today: today
    }, settings);

    return {
      ingredient: ing,
      stock: summary.stock || 0,
      rate: rate,
      forecast: fc,
      lastMade: summary.lastMade || null
    };
  }

  /**
   * 모든 활성 재료 예측 목록 (임박순 정렬)
   */
  getAllForecasts() {
    const list = [];

    for (const ing of this.state.ingredients) {
      if (String(ing.active).toUpperCase() === 'FALSE') continue;
      const f = this.getForecastForIngredient(ing.id);
      if (f) list.push(f);
    }

    // 정렬 기준: due_date 오름차순, 없으면 재고 오름차순
    list.sort((a, b) => {
      const dueA = a.forecast ? a.forecast.due : '9999-99-99';
      const dueB = b.forecast ? b.forecast.due : '9999-99-99';
      if (dueA !== dueB) return dueA < dueB ? -1 : 1;
      return a.stock - b.stock;
    });

    return list;
  }

  /**
   * 묶음 제작 추천
   */
  getBundleRecommendations() {
    const forecasts = this.getAllForecasts();
    const items = [];
    for (const f of forecasts) {
      if (f.forecast && f.forecast.warn && f.forecast.due) {
        items.push({
          id: f.ingredient.id,
          name: this.formatIngredientLabel(f.ingredient),
          warn: f.forecast.warn,
          due: f.forecast.due
        });
      }
    }
    return recommendBundles(items, getTodayYMD());
  }

  /**
   * 새 재료 관찰 대상 목록
   */
  getNewIngredientsList() {
    const firstUsedMap = {};
    for (const [id, sum] of Object.entries(this.state.cubeSummary)) {
      if (sum.firstUsed) {
        firstUsedMap[id] = sum.firstUsed;
      }
    }
    const watchDays = parseInt(this.state.settings.watch_days, 10) || 3;
    return getNewIngredients(this.state.ingredients, firstUsedMap, getTodayYMD(), watchDays);
  }

  // ===========================================================================
  // 낙관적 UI 상태 변이 (Mutations)
  // ===========================================================================

  /**
   * 식단 저장 (F-02, F-07)
   */
  async saveDayMeals(date, meals, dayLog) {
    const ingMap = this.getIngredientsMap();

    // 1. 기존 날짜 항목 제거 및 재고 복원
    const previousMeals = this.getMealsForDate(date);
    for (const prev of previousMeals) {
      if (String(prev.use_cube).toUpperCase() !== 'FALSE') {
        const ingId = prev.ingredient_id;
        const used = parseFloat(prev.cubes_used) || 0;
        if (this.state.cubeSummary[ingId]) {
          this.state.cubeSummary[ingId].stock = Math.round((this.state.cubeSummary[ingId].stock + used) * 100) / 100;
        }
      }
    }

    this.state.meals = this.state.meals.filter(m => m.date !== date);

    // 2. 새 식단 항목 추가 및 재고 차감
    const nowIso = new Date().toISOString();
    const newItems = [];

    for (const m of meals) {
      const mealNo = m.meal_no || 1;
      for (const it of m.items) {
        const ing = ingMap[it.ingredient_id];
        const ingName = ing ? ing.name : (it.name || '미등록');
        const cubeG = ing && parseFloat(ing.cube_g) > 0 ? parseFloat(ing.cube_g) : 20;
        const parsedGrams = parseFloat(it.grams);
        const grams = isNaN(parsedGrams) ? 20 : parsedGrams;
        const useCube = it.use_cube !== false && String(it.use_cube).toUpperCase() !== 'FALSE';

        let cubesUsed = 0;
        if (useCube) {
          if (it.cubes_used !== undefined && !isNaN(parseFloat(it.cubes_used))) {
            cubesUsed = parseFloat(it.cubes_used);
          } else {
            cubesUsed = Math.round((grams / cubeG) * 100) / 100;
          }
        }

        const preparedGrams = it.prepared_grams !== undefined && !isNaN(parseFloat(it.prepared_grams))
          ? parseFloat(it.prepared_grams)
          : (useCube ? Math.round(cubesUsed * cubeG) : grams);

        newItems.push({
          id: it.id || generateUuid(),
          date: date,
          meal_no: mealNo,
          ingredient_id: it.ingredient_id,
          name: ingName,
          grams: grams,
          prepared_grams: preparedGrams,
          use_cube: useCube ? 'TRUE' : 'FALSE',
          cubes_used: cubesUsed,
          created_at: nowIso,
          updated_at: nowIso,
          deleted: 'FALSE'
        });

        // 큐브 재고 차감
        if (useCube && cubesUsed > 0 && this.state.cubeSummary[it.ingredient_id]) {
          this.state.cubeSummary[it.ingredient_id].stock = Math.round((this.state.cubeSummary[it.ingredient_id].stock - cubesUsed) * 100) / 100;
        }
      }
    }

    this.state.meals.push(...newItems);

    // 3. DayLog 갱신
    if (dayLog) {
      this.state.dayLogs[date] = {
        date: date,
        appetite: dayLog.appetite || '',
        tags: Array.isArray(dayLog.tags) ? dayLog.tags.join(',') : (dayLog.tags || ''),
        memo: dayLog.memo || '',
        updated_at: nowIso
      };
    }

    this._markDirtyDate(date);

    // 4. 낙관적 UI 알림
    this.notify();

    // 5. 서버 비동기 전송 및 최신 재고 반영
    try {
      const res = await request('day.save', { date, meals, dayLog });
      this._clearDirtyDate(date);
      if (res && res.data && res.data.cubeSummary) {
        this.state.cubeSummary = res.data.cubeSummary;
      }
      if (res && !res.isLocal) {
        this.state.syncStatus = 'synced';
        this.state.lastSyncError = null;
        for (const it of newItems) {
          if (!this.state.knownSyncedMealIds.includes(it.id)) {
            this.state.knownSyncedMealIds.push(it.id);
          }
        }
      }
      this.notify();
    } catch (err) {
      console.warn('[Store] 서버 저장 지연(로컬 보존):', err.message);
      this._updateStatusFromError(err);
      this.notify();
    }
  }

  /**
   * 식단 항목 단건 삭제 및 재고 복구
   */
  async deleteMealItem(date, itemId) {
    const allItems = this.getMealsForDate(date);
    const target = allItems.find(m => m.id === itemId);
    if (!target) return;

    const remaining = allItems.filter(m => m.id !== itemId);
    const payloadMeals = groupMealsToPayload(remaining);

    await this.saveDayMeals(date, payloadMeals, this.getDayLog(date));
  }

  /**
   * 큐브 제작 기록 (cube.made)
   */
  async recordCubeMade(ingId, qty, date, memo) {
    if (!this.state.cubeSummary[ingId]) {
      this.state.cubeSummary[ingId] = { stock: 0, recentEaten: {}, firstUsed: null, lastMade: null };
    }

    this.state.cubeSummary[ingId].stock = Math.round((this.state.cubeSummary[ingId].stock + qty) * 100) / 100;
    this.state.cubeSummary[ingId].lastMade = date;
    const evt = { date, ingredient_id: ingId, delta: qty, memo: memo || '' };
    const evtKey = makeMadeEventKey(evt);
    this.state.madeEvents.push(evt);
    if (!this.state.dirtyMadeKeys.includes(evtKey)) {
      this.state.dirtyMadeKeys.push(evtKey);
    }

    this.notify();

    try {
      const res = await request('cube.made', { ingredient_id: ingId, qty, date, memo });
      this.state.dirtyMadeKeys = this.state.dirtyMadeKeys.filter(k => k !== evtKey);
      if (res && !res.isLocal) {
        this.state.syncStatus = 'synced';
        this.state.lastSyncError = null;
      }
      this.notify();
    } catch (err) {
      console.warn('[Store] 큐브 제작 서버 저장 대기:', err.message);
      this._updateStatusFromError(err);
      this.notify();
    }
  }

  /**
   * 큐브 실사 재고 직접 수정 (cube.adjust)
   */
  async adjustCubeStock(ingId, targetStock, date, memo) {
    if (!this.state.cubeSummary[ingId]) {
      this.state.cubeSummary[ingId] = { stock: 0, recentEaten: {}, firstUsed: null, lastMade: null };
    }

    this.state.cubeSummary[ingId].stock = targetStock;
    this.notify();

    try {
      const res = await request('cube.adjust', { ingredient_id: ingId, count: targetStock, date, memo });
      if (res && !res.isLocal) {
        this.state.syncStatus = 'synced';
        this.state.lastSyncError = null;
        this.notify();
      }
    } catch (err) {
      console.warn('[Store] 실사 재고 수정 서버 대기:', err.message);
      this._updateStatusFromError(err);
      this.notify();
    }
  }

  /**
   * 재료 저장/수정
   */
  async saveIngredient(ingData) {
    const ingId = ingData.id || ('ing_' + generateUuid().slice(0, 8));
    const payload = { ...ingData, id: ingId };

    const existingIndex = this.state.ingredients.findIndex(i => i.id === ingId);
    if (existingIndex >= 0) {
      this.state.ingredients[existingIndex] = { ...this.state.ingredients[existingIndex], ...payload };
    } else {
      this.state.ingredients.push({
        ...payload,
        active: 'TRUE'
      });
    }

    if (!this.state.dirtyIngredientIds.includes(ingId)) {
      this.state.dirtyIngredientIds.push(ingId);
    }
    this.notify();

    try {
      const res = await request('ingredient.save', payload);
      this.state.dirtyIngredientIds = this.state.dirtyIngredientIds.filter(id => id !== ingId);
      if (res && !res.isLocal) {
        this.state.syncStatus = 'synced';
        this.state.lastSyncError = null;
      }
      this.notify();
    } catch (err) {
      console.warn('[Store] 재료 저장 서버 대기:', err.message);
      this._updateStatusFromError(err);
      this.notify();
    }
  }

  /**
   * 재료 보관(아카이브)
   */
  async archiveIngredient(ingId) {
    const target = this.state.ingredients.find(i => i.id === ingId);
    if (target) {
      target.active = 'FALSE';
      this.notify();
    }

    try {
      const res = await request('ingredient.archive', { id: ingId });
      if (res && !res.isLocal) {
        this.state.syncStatus = 'synced';
        this.state.lastSyncError = null;
        this.notify();
      }
    } catch (err) {
      console.warn('[Store] 재료 아카이브 서버 대기:', err.message);
      this._updateStatusFromError(err);
      this.notify();
    }
  }

  /**
   * 설정 저장
   */
  async saveSettings(newSettings) {
    this.state.settings = { ...this.state.settings, ...newSettings };
    this.state.settingsDirty = true;
    this.notify();

    try {
      const res = await request('settings.save', newSettings);
      this.state.settingsDirty = false;
      if (res && !res.isLocal) {
        this.state.syncStatus = 'synced';
        this.state.lastSyncError = null;
      }
      this.notify();
    } catch (err) {
      console.warn('[Store] 설정 서버 대기:', err.message);
      this._updateStatusFromError(err);
      this.notify();
    }
  }
}

export const store = new Store();
