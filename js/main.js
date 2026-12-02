/**
 * main.js - 앱 부트스트랩 및 탭 내비게이션 라우터
 */

import { store } from './store.js';
import { isAuthenticated, hasStoredToken, tryAutoRelogin, loginWithPin } from './api.js';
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

  if (tabHome) tabHome.onclick = () => store.setTab('home');
  if (tabCal) tabCal.onclick = () => store.setTab('calendar');
  if (tabPlus) tabPlus.onclick = () => openEntrySheet();
  if (tabCubes) tabCubes.onclick = () => store.setTab('cubes');
  if (tabMore) tabMore.onclick = () => store.setTab('more');

  async function runManualSync() {
    if (!btnSync) return;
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
        openPinModal();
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

  // 스토어 변경 구독
  store.subscribe(state => {
    updateHeader(state);
    updateTabActive(state.currentTab);
    renderCurrentTab(state);
  });

  // 온라인 / 오프라인 감지
  window.addEventListener('online', async () => {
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
    showToast('오프라인 모드로 전환되었습니다. 작성한 내용은 브라우저에 안전하게 저장됩니다.', 'info');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      store.refreshData();
    }
  });

  // 초기 렌더링
  const initial = store.getState();
  updateHeader(initial);
  updateTabActive(initial.currentTab);
  renderCurrentTab(initial);

  // 인증 체크 및 자동 복구
  if (CONFIG.GAS_URL && !isAuthenticated()) {
    if (hasStoredToken()) {
      tryAutoRelogin().then(reauthed => {
        if (reauthed) {
          store.refreshData();
        } else {
          store.state.syncStatus = 'auth_required';
          updateHeader(store.getState());
          openPinModal();
        }
      });
    } else {
      store.state.syncStatus = 'auth_required';
      updateHeader(store.getState());
      openPinModal();
    }
  } else {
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

  if (!navigator.onLine || state.syncStatus === 'offline') {
    statusEl.textContent = pending > 0 ? `● 오프라인 (대기 ${pending})` : '● 오프라인';
    statusEl.className = 'header-status-badge offline';
    statusEl.title = state.lastSyncError || '네트워크 미연결';
  } else if (state.syncStatus === 'auth_required') {
    statusEl.textContent = pending > 0 ? `🔒 로그인 필요 (${pending})` : '🔒 로그인 필요';
    statusEl.className = 'header-status-badge warning';
    statusEl.style.cursor = 'pointer';
    statusEl.title = '터치하여 PIN 로그인 후 구글 드라이브와 동기화';
    statusEl.onclick = () => openPinModal();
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
  const container = document.getElementById('main-content');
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

export function openPinModal() {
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
  const localMealCount = (store.getState().meals || []).length;
  if (pendingCount > 0 || localMealCount > 0) {
    const rescueNotice = document.createElement('div');
    rescueNotice.className = 'pin-rescue-notice';
    rescueNotice.textContent = pendingCount > 0
      ? `💾 현재 브라우저에 미동기화 기록 ${pendingCount}건이 안전하게 보관되어 있습니다. 로그인하면 구글 드라이브에 자동 저장됩니다.`
      : `💾 브라우저에 저장된 기록은 로그인 후 구글 드라이브와 안전하게 병합·저장됩니다.`;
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
      closeSheet();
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

  // 로컬 둘러보기 버튼
  const skipBtn = document.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'btn btn-outline btn-block btn-sm';
  skipBtn.style.marginTop = '10px';
  skipBtn.textContent = '로그인 없이 로컬 데이터로 계속하기';
  skipBtn.onclick = () => {
    closeSheet();
  };
  wrap.appendChild(skipBtn);

  openSheet({
    title: '인증',
    content: wrap
  });
}

// 앱 실행
document.addEventListener('DOMContentLoaded', initApp);
