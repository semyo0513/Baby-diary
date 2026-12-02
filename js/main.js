/**
 * main.js - 앱 부트스트랩, PIN 잠금 게이트 및 탭 내비게이션 라우터
 */

import { store } from './store.js';
import {
  isAuthenticated,
  clearAuth,
  loginWithPin,
  verifyOfflinePin
} from './api.js';
import { CONFIG } from '../config.js';
import { renderHomeView } from './views/home.js';
import { renderCalendarView } from './views/calendar.js';
import { openEntrySheet } from './views/entrySheet.js';
import { renderCubesView } from './views/cubes.js';
import { renderIngredientsView } from './views/ingredients.js';
import { renderSettingsView } from './views/settings.js';
import { openSheet, closeSheet } from './ui/sheet.js';
import { showToast } from './ui/toast.js';

let activeMoreSubTab = 'ingredients'; // 'ingredients' | 'settings'
let offlineUnlockedRole = null;

export function isAppUnlocked() {
  if (!CONFIG.GAS_URL || CONFIG.GAS_URL.trim() === '') {
    return true;
  }
  return isAuthenticated() || offlineUnlockedRole !== null;
}

export function lockApp() {
  offlineUnlockedRole = null;
  clearAuth();
  store.state.syncStatus = 'auth_required';
  renderAppShell();
}

function setChromeVisible(visible) {
  const tabBar = document.querySelector('.tab-bar');
  const btnSync = document.getElementById('btn-sync');
  if (tabBar) tabBar.style.display = visible ? '' : 'none';
  if (btnSync) btnSync.style.display = visible ? '' : 'none';
}

function renderAppShell() {
  const state = store.getState();
  updateHeader(state);

  if (!isAppUnlocked()) {
    setChromeVisible(false);
    renderLockScreen();
    return;
  }

  setChromeVisible(true);
  updateTabActive(state.currentTab);
  renderCurrentTab(state);
}

function renderLockScreen() {
  const container = document.getElementById('main-view-body') || document.getElementById('main-content');
  if (!container) return;

  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  const card = document.createElement('div');
  card.className = 'card lock-screen-card';

  const icon = document.createElement('div');
  icon.className = 'lock-screen-icon';
  icon.textContent = '🔒';

  const title = document.createElement('h2');
  title.className = 'lock-screen-title';
  title.textContent = '이유식 다이어리 잠금';

  const desc = document.createElement('p');
  desc.className = 'lock-screen-desc';
  desc.textContent = '가족 전용 공간입니다. PIN 번호를 입력해야 식단 및 아기 정보를 조회할 수 있습니다.';

  card.appendChild(icon);
  card.appendChild(title);
  card.appendChild(desc);

  const pendingCount = store.getPendingSyncCount();
  const localMealCount = (store.getState().meals || []).length;
  if (pendingCount > 0 || localMealCount > 0) {
    const rescueNotice = document.createElement('div');
    rescueNotice.className = 'pin-rescue-notice';
    rescueNotice.style.textAlign = 'left';
    rescueNotice.textContent = pendingCount > 0
      ? `💾 브라우저에 미동기화 기록 ${pendingCount}건이 보관되어 있습니다. 로그인 시 복원 및 드라이브 동기화됩니다.`
      : '💾 브라우저에 저장된 기록은 PIN 로그인 후 안전하게 조회 및 동기화됩니다.';
    card.appendChild(rescueNotice);
  }

  const form = document.createElement('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const pin = pinInput.value.trim();
    if (!pin) {
      showToast('PIN 번호를 입력해주세요.', 'error');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = '확인 중...';

    try {
      if (navigator.onLine) {
        const auth = await loginWithPin(pin);
        offlineUnlockedRole = null;
        renderAppShell();
        const syncRes = await store.refreshData();
        const totalSynced = (syncRes && ((syncRes.flushed || 0) + (syncRes.rescued || 0))) || 0;
        if (totalSynced > 0) {
          showToast(`${auth.role === 'editor' ? '편집자' : '조회자'} 로그인 완료! 브라우저 기록 ${totalSynced}건을 드라이브에 저장했습니다.`, 'success', 4000);
        } else {
          showToast(`${auth.role === 'editor' ? '편집자' : '조회자'} 모드로 잠금 해제되었습니다!`, 'success');
        }
      } else {
        const verifiedRole = await verifyOfflinePin(pin);
        if (!verifiedRole) {
          showToast('오프라인 상태입니다. 기존에 인증된 PIN을 입력하거나 인터넷 연결 후 로그인해주세요.', 'error', 3500);
          return;
        }
        offlineUnlockedRole = verifiedRole;
        store.state.syncStatus = 'offline';
        renderAppShell();
        showToast(`오프라인 ${verifiedRole === 'editor' ? '편집자' : '조회자'} 모드로 잠금 해제되었습니다.`, 'info');
      }
    } catch (err) {
      showToast(err.message || 'PIN 인증 실패', 'error', 3500);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'PIN 확인 및 잠금 해제';
    }
  };

  const pinInput = document.createElement('input');
  pinInput.type = 'password';
  pinInput.inputMode = 'numeric';
  pinInput.pattern = '[0-9]*';
  pinInput.autocomplete = 'one-time-code';
  pinInput.className = 'form-input';
  pinInput.placeholder = 'PIN 번호 입력';
  pinInput.style.textAlign = 'center';
  pinInput.style.fontSize = '1.4rem';
  pinInput.style.letterSpacing = '6px';
  pinInput.style.marginBottom = '14px';

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'btn btn-primary btn-block';
  submitBtn.textContent = 'PIN 확인 및 잠금 해제';

  form.appendChild(pinInput);
  form.appendChild(submitBtn);
  card.appendChild(form);

  container.appendChild(card);
}

function initApp() {
  // 서비스 워커 등록
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').then(reg => {
      console.log('[SW] Service Worker 등록 성공:', reg.scope);
    }).catch(err => {
      console.warn('[SW] Service Worker 등록 실패:', err);
    });
  }

  // 탭 클릭 이벤트 바인딩
  const tabHome = document.getElementById('tab-home');
  const tabCal = document.getElementById('tab-calendar');
  const tabPlus = document.getElementById('tab-plus');
  const tabCubes = document.getElementById('tab-cubes');
  const tabMore = document.getElementById('tab-more');
  const btnSync = document.getElementById('btn-sync');

  if (tabHome) tabHome.onclick = () => { if (isAppUnlocked()) store.setTab('home'); };
  if (tabCal) tabCal.onclick = () => { if (isAppUnlocked()) store.setTab('calendar'); };
  if (tabPlus) tabPlus.onclick = () => { if (isAppUnlocked()) openEntrySheet(); };
  if (tabCubes) tabCubes.onclick = () => { if (isAppUnlocked()) store.setTab('cubes'); };
  if (tabMore) tabMore.onclick = () => { if (isAppUnlocked()) store.setTab('more'); };

  async function runManualSync() {
    if (!btnSync || !isAppUnlocked()) return;
    btnSync.classList.add('spinning');
    showToast('구글 드라이브와 동기화 중...', 'info', 1500);
    try {
      const res = await store.refreshData();
      if (res && res.ok) {
        const syncedCount = (res.flushed || 0) + (res.rescued || 0);
        if (syncedCount > 0) {
          showToast(`구글 드라이브 동기화 완료! (로컬 기록 ${syncedCount}건 저장됨)`, 'success', 3500);
        } else {
          showToast('구글 드라이브 동기화 완료!', 'success');
        }
      } else if (res && res.reason === 'auth_required') {
        showToast('로그인이 필요합니다. PIN을 입력하면 로컬 기록이 드라이브에 저장됩니다.', 'info', 3000);
        openPinModal({ dismissible: isAppUnlocked() });
      } else if (res && res.reason === 'permission') {
        showToast(res.error || '편집자 PIN으로 로그인해야 저장할 수 있습니다.', 'error', 4000);
      } else {
        showToast('동기화 실패: ' + ((res && res.error) || '네트워크 연결을 확인해주세요.'), 'error', 3500);
      }
    } catch (err) {
      showToast('동기화 실패: ' + err.message, 'error', 3500);
    } finally {
      btnSync.classList.remove('spinning');
    }
  }

  if (btnSync) {
    btnSync.onclick = runManualSync;
  }

  // 스토어 변경 구독 (미인증 상태에서는 절대 정보 렌더링 금지)
  store.subscribe(() => {
    renderAppShell();
  });

  // 온라인 / 오프라인 감지
  window.addEventListener('online', async () => {
    if (!isAppUnlocked()) {
      updateHeader(store.getState());
      return;
    }
    showToast('네트워크에 연결되었습니다. 드라이브 동기화를 진행합니다.', 'info');
    const res = await store.refreshData();
    if (res && res.ok) {
      const syncedCount = (res.flushed || 0) + (res.rescued || 0);
      if (syncedCount > 0) {
        showToast(`오프라인 기록 ${syncedCount}건이 구글 드라이브에 안전하게 저장되었습니다!`, 'success', 3500);
      }
    }
  });

  window.addEventListener('offline', () => {
    store.state.syncStatus = 'offline';
    updateHeader(store.getState());
    if (isAppUnlocked()) {
      showToast('오프라인 모드로 전환되었습니다. 작성한 내용은 브라우저에 안전하게 저장됩니다.', 'info');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (isAppUnlocked()) {
        store.refreshData();
      } else {
        renderAppShell();
      }
    }
  });

  // 초기 부트스트랩: 인증되지 않았으면 잠금 화면만 표시
  if (CONFIG.GAS_URL && !isAuthenticated()) {
    store.state.syncStatus = 'auth_required';
    renderAppShell();
  } else {
    renderAppShell();
    store.refreshData();
  }
}

function updateHeader(state) {
  const statusEl = document.getElementById('header-sync-status');
  if (!statusEl) return;

  const pending = store.getPendingSyncCount();
  statusEl.onclick = null;
  statusEl.style.cursor = 'default';
  statusEl.title = '';

  if (!isAppUnlocked()) {
    statusEl.textContent = '🔒 잠금됨';
    statusEl.className = 'header-status-badge warning';
    return;
  }

  if (!navigator.onLine || state.syncStatus === 'offline') {
    statusEl.textContent = pending > 0 ? `● 오프라인 (대기 ${pending})` : '● 오프라인';
    statusEl.className = 'header-status-badge offline';
    statusEl.title = state.lastSyncError || '네트워크 미연결';
  } else if (state.syncStatus === 'auth_required') {
    statusEl.textContent = pending > 0 ? `🔒 로그인 필요 (${pending})` : '🔒 로그인 필요';
    statusEl.className = 'header-status-badge warning';
    statusEl.style.cursor = 'pointer';
    statusEl.title = '터치하여 PIN 로그인 후 구글 드라이브와 동기화';
    statusEl.onclick = () => openPinModal({ dismissible: isAppUnlocked() });
  } else if (state.syncStatus === 'error') {
    statusEl.textContent = pending > 0 ? `⚠️ 동기화 오류 (${pending})` : '⚠️ 동기화 오류';
    statusEl.className = 'header-status-badge offline';
    statusEl.style.cursor = 'pointer';
    statusEl.title = state.lastSyncError || '터치하여 다시 동기화';
    statusEl.onclick = () => {
      const btn = document.getElementById('btn-sync');
      if (btn) btn.click();
    };
  } else if (state.syncStatus === 'syncing') {
    statusEl.textContent = '↻ 동기화 중...';
    statusEl.className = 'header-status-badge';
  } else if (state.syncStatus === 'local') {
    statusEl.textContent = '● 로컬 모드';
    statusEl.className = 'header-status-badge';
  } else {
    statusEl.textContent = '● 동기화됨';
    statusEl.className = 'header-status-badge';
  }
}

function updateTabActive(currentTab) {
  const tabs = ['home', 'calendar', 'cubes', 'more'];
  tabs.forEach(t => {
    const el = document.getElementById(`tab-${t}`);
    if (el) {
      if (t === currentTab) el.classList.add('active');
      else el.classList.remove('active');
    }
  });
}

function renderCurrentTab(state) {
  if (!isAppUnlocked()) {
    renderLockScreen();
    return;
  }

  const container = document.getElementById('main-view-body') || document.getElementById('main-content');
  if (!container) return;

  switch (state.currentTab) {
    case 'home':
      renderHomeView(container);
      break;
    case 'calendar':
      renderCalendarView(container);
      break;
    case 'cubes':
      renderCubesView(container);
      break;
    case 'more':
      renderMoreTabs(container);
      break;
    default:
      renderHomeView(container);
      break;
  }
}

function renderMoreTabs(container) {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  // 상단 서브 탭 (재료 관리 / 앱 설정)
  const subNav = document.createElement('div');
  subNav.style.display = 'flex';
  subNav.style.gap = '8px';
  subNav.style.marginBottom = '14px';

  const ingBtn = document.createElement('button');
  ingBtn.type = 'button';
  ingBtn.className = `btn btn-sm ${activeMoreSubTab === 'ingredients' ? 'btn-primary' : 'btn-outline'}`;
  ingBtn.style.flex = '1';
  ingBtn.textContent = '🥗 재료 관리';
  ingBtn.onclick = () => {
    activeMoreSubTab = 'ingredients';
    renderMoreTabs(container);
  };

  const setBtn = document.createElement('button');
  setBtn.type = 'button';
  setBtn.className = `btn btn-sm ${activeMoreSubTab === 'settings' ? 'btn-primary' : 'btn-outline'}`;
  setBtn.style.flex = '1';
  setBtn.textContent = '⚙️ 설정 및 인증';
  setBtn.onclick = () => {
    activeMoreSubTab = 'settings';
    renderMoreTabs(container);
  };

  subNav.appendChild(ingBtn);
  subNav.appendChild(setBtn);
  container.appendChild(subNav);

  const subContainer = document.createElement('div');
  container.appendChild(subContainer);

  if (activeMoreSubTab === 'ingredients') {
    renderIngredientsView(subContainer);
  } else {
    renderSettingsView(subContainer);
  }
}

export function openPinModal({ dismissible = true } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'pin-modal-content';
  wrap.style.padding = '8px 4px';

  const title = document.createElement('div');
  title.style.fontSize = '1.15rem';
  title.style.fontWeight = '700';
  title.style.marginBottom = '8px';
  title.textContent = '🔐 이유식 앱 로그인';
  wrap.appendChild(title);

  const desc = document.createElement('div');
  desc.style.fontSize = '0.85rem';
  desc.style.color = 'var(--text-muted)';
  desc.style.marginBottom = '12px';
  desc.textContent = '편집용 또는 조회용 PIN 번호를 입력하세요.';
  wrap.appendChild(desc);

  // 브라우저에 로컬 기록이 있을 경우 안심 안내 박스 표시
  const pendingCount = store.getPendingSyncCount();
  if (pendingCount > 0) {
    const rescueNotice = document.createElement('div');
    rescueNotice.className = 'pin-rescue-notice';
    rescueNotice.textContent = `💾 현재 브라우저에 미동기화 기록 ${pendingCount}건이 안전하게 보관되어 있습니다. 로그인하면 구글 드라이브에 자동 저장됩니다.`;
    wrap.appendChild(rescueNotice);
  }

  const pinInput = document.createElement('input');
  pinInput.type = 'password';
  pinInput.inputMode = 'numeric';
  pinInput.pattern = '[0-9]*';
  pinInput.className = 'form-input';
  pinInput.placeholder = 'PIN 번호 입력';
  pinInput.style.textAlign = 'center';
  pinInput.style.fontSize = '1.4rem';
  pinInput.style.letterSpacing = '6px';
  pinInput.style.marginBottom = '16px';
  wrap.appendChild(pinInput);

  const loginBtn = document.createElement('button');
  loginBtn.type = 'button';
  loginBtn.className = 'btn btn-primary btn-block';
  loginBtn.textContent = '로그인 및 드라이브 동기화';

  loginBtn.onclick = async () => {
    const pin = pinInput.value.trim();
    if (!pin) {
      showToast('PIN을 입력해주세요.', 'error');
      return;
    }

    try {
      loginBtn.disabled = true;
      loginBtn.textContent = '확인 및 동기화 중...';
      const auth = await loginWithPin(pin);
      offlineUnlockedRole = null;
      closeSheet();
      renderAppShell();
      const syncRes = await store.refreshData();
      const totalSynced = (syncRes && ((syncRes.flushed || 0) + (syncRes.rescued || 0))) || 0;
      if (totalSynced > 0) {
        showToast(`${auth.role === 'editor' ? '편집자' : '조회자'} 로그인 완료! 브라우저 기록 ${totalSynced}건을 드라이브에 저장했습니다.`, 'success', 4000);
      } else {
        showToast(`${auth.role === 'editor' ? '편집자' : '조회자'} 모드로 로그인되었습니다!`, 'success');
      }
    } catch (err) {
      showToast(err.message, 'error', 3500);
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = '로그인 및 드라이브 동기화';
    }
  };

  wrap.appendChild(loginBtn);

  openSheet({
    title: '인증',
    content: wrap,
    dismissible
  });
}

// 앱 실행
document.addEventListener('DOMContentLoaded', initApp);
