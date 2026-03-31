// TabFlow v2.0 — Popup Script
// Keeps service worker alive via long-lived port while popup is open

// ── Keepalive port (prevents SW from sleeping while popup is open) ──
let keepAlivePort = null;
function connectKeepalive() {
  try {
    keepAlivePort = chrome.runtime.connect({ name: 'tabflow-keepalive' });
    keepAlivePort.onDisconnect.addListener(() => {
      keepAlivePort = null;
      // Reconnect if popup still open
      setTimeout(() => { try { connectKeepalive(); } catch (_) {} }, 1000);
    });
  } catch (_) {}
}
connectKeepalive();

// ── State ─────────────────────────────────────────────────────
let S = {
  tabSwitchEnabled: false, tabSwitchDelay: 5,
  winSwitchEnabled: false, winSwitchDelay: 10, skipMinimized: true,
  appSwitchEnabled: false, appSwitchDelay: 8,  appSwitchDir: 'forward',
  scrollEnabled: false, scrollSpeed: 3, scrollDirection: 'down',
  onlyCurrentWindow: true, skipPinnedTabs: false, loopTabs: true,
};
let companionOnline = false;

// ── DOM ───────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

// Tab
const tabCard=$('tabCard'), tabHdr=$('tabHdr'), tabBody=$('tabBody');
const tabTgl=$('tabTgl'), tabTglWrap=$('tabTglWrap');
const tabDelay=$('tabDelay'), tabDelayLbl=$('tabDelayLbl');
const optCurWin=$('optCurWin'), optPin=$('optPin'), optLoop=$('optLoop');

// Window
const winCard=$('winCard'), winHdr=$('winHdr'), winBody=$('winBody');
const winTgl=$('winTgl'), winTglWrap=$('winTglWrap');
const winDelay=$('winDelay'), winDelayLbl=$('winDelayLbl');
const optSkipMin=$('optSkipMin');

// App
const appCard=$('appCard'), appHdr=$('appHdr'), appBody=$('appBody');
const appTgl=$('appTgl'), appTglWrap=$('appTglWrap');
const appDelay=$('appDelay'), appDelayLbl=$('appDelayLbl');
const appDirFwd=$('appDirFwd'), appDirBack=$('appDirBack');
const appList=$('appList');

// Scroll
const scrollCard=$('scrollCard'), scrollHdr=$('scrollHdr'), scrollBody=$('scrollBody');
const scrollTgl=$('scrollTgl'), scrollTglWrap=$('scrollTglWrap');
const speedSlider=$('speedSlider'), speedLbl=$('speedLbl');
const dirDown=$('dirDown'), dirUp=$('dirUp'), dirBounce=$('dirBounce');

const btnAll=$('btnAll'), btnStop=$('btnStop');
const statusPill=$('statusPill'), statusText=$('statusText');
const sTab=$('sTab'), sWin=$('sWin'), sApp=$('sApp'), sScroll=$('sScroll');
const companionBar=$('companionBar'), companionText=$('companionText');
const toast=$('toast'), installLink=$('installLink');

// ── Toast ─────────────────────────────────────────────────────
let toastTmr = null;
function showToast(m) {
  toast.textContent = m;
  toast.classList.add('show');
  if (toastTmr) clearTimeout(toastTmr);
  toastTmr = setTimeout(() => toast.classList.remove('show'), 2200);
}

// ── Messaging ─────────────────────────────────────────────────
function msg(payload) {
  return new Promise(r => {
    chrome.runtime.sendMessage(payload, res => {
      if (chrome.runtime.lastError) r(null); else r(res);
    });
  });
}

// ── UI render ─────────────────────────────────────────────────
function renderUI() {
  // Tab
  tabTgl.checked = S.tabSwitchEnabled;
  tabBody.className = 'cb' + (S.tabSwitchEnabled ? '' : ' h');
  tabCard.className = 'card' + (S.tabSwitchEnabled ? ' on-g' : '');
  tabDelay.value = S.tabSwitchDelay;
  tabDelayLbl.textContent = S.tabSwitchDelay + 's';
  optCurWin.checked = S.onlyCurrentWindow;
  optPin.checked    = S.skipPinnedTabs;
  optLoop.checked   = S.loopTabs;

  // Window
  winTgl.checked = S.winSwitchEnabled;
  winBody.className = 'cb' + (S.winSwitchEnabled ? '' : ' h');
  winCard.className = 'card' + (S.winSwitchEnabled ? ' on-p' : '');
  winDelay.value = S.winSwitchDelay;
  winDelayLbl.textContent = S.winSwitchDelay + 's';
  optSkipMin.checked = S.skipMinimized;

  // App
  appTgl.checked  = S.appSwitchEnabled;
  appTgl.disabled = !companionOnline;
  appBody.className = 'cb' + (S.appSwitchEnabled ? '' : ' h');
  appCard.className = 'card' + (S.appSwitchEnabled ? ' on-a' : '');
  appDelay.value = S.appSwitchDelay;
  appDelayLbl.textContent = S.appSwitchDelay + 's';
  appDirFwd.className  = 'sb' + (S.appSwitchDir === 'forward'  ? ' sba' : '');
  appDirBack.className = 'sb' + (S.appSwitchDir === 'backward' ? ' sba' : '');

  // Scroll
  scrollTgl.checked = S.scrollEnabled;
  scrollBody.className = 'cb' + (S.scrollEnabled ? '' : ' h');
  scrollCard.className = 'card' + (S.scrollEnabled ? ' on-g' : '');
  speedSlider.value = S.scrollSpeed;
  speedLbl.textContent = S.scrollSpeed + '×';
  dirDown.className   = 'sb' + (S.scrollDirection === 'down'   ? ' sbg' : '');
  dirUp.className     = 'sb' + (S.scrollDirection === 'up'     ? ' sbg' : '');
  dirBounce.className = 'sb' + (S.scrollDirection === 'bounce' ? ' sbg' : '');

  // Stats
  sScroll.textContent = S.scrollEnabled ? 'ON' : 'OFF';
  sScroll.style.color = S.scrollEnabled ? 'var(--green)' : 'var(--dim)';

  // Status pill
  const anyActive = S.tabSwitchEnabled || S.winSwitchEnabled || S.appSwitchEnabled || S.scrollEnabled;
  statusPill.className = 'pill ' + (anyActive ? 'active' : 'idle');
  statusText.textContent = anyActive ? 'Active' : 'Idle';

  // Companion bar
  if (companionOnline) {
    companionBar.className = 'companion-bar online';
    companionText.textContent = '✓ Companion online — OS app switching enabled';
  } else {
    companionBar.className = 'companion-bar offline';
    companionText.innerHTML = 'Companion offline — <a href="#" id="installLink">Install companion app</a> for OS switching';
    document.getElementById('installLink').addEventListener('click', openInstallGuide);
  }
}

function openInstallGuide() {
  chrome.tabs.create({ url: chrome.runtime.getURL('install.html') });
}

async function refreshCounts() {
  const tabs = await chrome.tabs.query({});
  sTab.textContent = tabs.length;
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
  sWin.textContent = wins.length;
}

async function refreshApps() {
  if (!companionOnline) {
    appList.innerHTML = '<div class="app-empty">Companion not running</div>';
    sApp.textContent = '—';
    return;
  }
  const r = await msg({ action: 'GET_APPS' });
  if (!r || !r.apps || !r.apps.length) {
    appList.innerHTML = '<div class="app-empty">No apps found</div>';
    sApp.textContent = '0';
    return;
  }
  sApp.textContent = r.apps.length;
  appList.innerHTML = '';
  r.apps.forEach(app => {
    const el = document.createElement('div');
    el.className = 'app-item';
    el.innerHTML = `<span class="app-name" title="${app.title}">${app.title}</span>
      <span class="app-exc" data-pid="${app.pid}" title="Exclude this app">skip</span>`;
    el.querySelector('.app-exc').addEventListener('click', e => {
      e.stopPropagation();
      el.classList.toggle('excluded');
      showToast('App ' + (el.classList.contains('excluded') ? 'excluded' : 'included'));
    });
    appList.appendChild(el);
  });
}

// ── Load state ────────────────────────────────────────────────
async function loadState() {
  const r = await msg({ action: 'GET_STATUS' });
  if (r && r.settings) {
    S = { ...S, ...r.settings };
    S.tabSwitchEnabled = !!r.tabSwitchEnabled;
    S.winSwitchEnabled = !!r.winSwitchEnabled;
    S.appSwitchEnabled = !!r.appSwitchEnabled;
    S.scrollEnabled    = !!r.scrollEnabled;
    companionOnline    = !!r.companionOnline;
  }
  renderUI();
  refreshCounts();
  refreshApps();
}

async function save() {
  await msg({ action: 'SAVE_SETTINGS', settings: S });
}

// ── Card expand/collapse (click header but not toggle) ─────────
function makeCollapsible(hdrEl, bodyEl, tglWrap) {
  hdrEl.addEventListener('click', () => bodyEl.classList.toggle('h'));
  tglWrap.addEventListener('click', e => e.stopPropagation());
}
makeCollapsible(tabHdr,    tabBody,    tabTglWrap);
makeCollapsible(winHdr,    winBody,    winTglWrap);
makeCollapsible(appHdr,    appBody,    appTglWrap);
makeCollapsible(scrollHdr, scrollBody, scrollTglWrap);

// ── Tab events ────────────────────────────────────────────────
tabTgl.addEventListener('change', async () => {
  S.tabSwitchEnabled = tabTgl.checked;
  renderUI(); await save();
  await msg({ action: S.tabSwitchEnabled ? 'START_TAB_SWITCH' : 'STOP_TAB_SWITCH' });
  showToast(S.tabSwitchEnabled ? '⇄ Tab switching started' : '■ Tab switching stopped');
});
tabDelay.addEventListener('input', () => { S.tabSwitchDelay = +tabDelay.value; tabDelayLbl.textContent = S.tabSwitchDelay + 's'; });
tabDelay.addEventListener('change', async () => { await save(); if (S.tabSwitchEnabled) showToast('Delay → ' + S.tabSwitchDelay + 's'); });
optCurWin.addEventListener('change', async () => { S.onlyCurrentWindow = optCurWin.checked; await save(); });
optPin.addEventListener('change',    async () => { S.skipPinnedTabs    = optPin.checked;    await save(); });
optLoop.addEventListener('change',   async () => { S.loopTabs          = optLoop.checked;   await save(); });

// ── Window events ─────────────────────────────────────────────
winTgl.addEventListener('change', async () => {
  S.winSwitchEnabled = winTgl.checked;
  renderUI(); await save();
  await msg({ action: S.winSwitchEnabled ? 'START_WIN_SWITCH' : 'STOP_WIN_SWITCH' });
  showToast(S.winSwitchEnabled ? '⊞ Window switching started' : '■ Window switching stopped');
});
winDelay.addEventListener('input', () => { S.winSwitchDelay = +winDelay.value; winDelayLbl.textContent = S.winSwitchDelay + 's'; });
winDelay.addEventListener('change', async () => { await save(); if (S.winSwitchEnabled) { await msg({ action: 'START_WIN_SWITCH' }); } });
optSkipMin.addEventListener('change', async () => { S.skipMinimized = optSkipMin.checked; await save(); });

// ── App events ────────────────────────────────────────────────
appTgl.addEventListener('change', async () => {
  if (!companionOnline) { appTgl.checked = false; showToast('⚠ Start the companion app first'); return; }
  S.appSwitchEnabled = appTgl.checked;
  renderUI(); await save();
  await msg({ action: S.appSwitchEnabled ? 'START_APP_SWITCH' : 'STOP_APP_SWITCH' });
  showToast(S.appSwitchEnabled ? '⎘ App switching started' : '■ App switching stopped');
});
appDelay.addEventListener('input', () => { S.appSwitchDelay = +appDelay.value; appDelayLbl.textContent = S.appSwitchDelay + 's'; });
appDelay.addEventListener('change', async () => { await save(); if (S.appSwitchEnabled) await msg({ action: 'START_APP_SWITCH' }); });

[appDirFwd, appDirBack].forEach(b => b.addEventListener('click', async () => {
  S.appSwitchDir = b.dataset.dir;
  appDirFwd.className  = 'sb' + (S.appSwitchDir === 'forward'  ? ' sba' : '');
  appDirBack.className = 'sb' + (S.appSwitchDir === 'backward' ? ' sba' : '');
  await save();
}));

// ── Scroll events ─────────────────────────────────────────────
scrollTgl.addEventListener('change', async () => {
  S.scrollEnabled = scrollTgl.checked;
  renderUI(); await save();
  await msg({ action: S.scrollEnabled ? 'START_SCROLL' : 'STOP_SCROLL' });
  showToast(S.scrollEnabled ? '↕ Scroll started' : '■ Scroll stopped');
});
speedSlider.addEventListener('input', () => { S.scrollSpeed = +speedSlider.value; speedLbl.textContent = S.scrollSpeed + '×'; });
speedSlider.addEventListener('change', async () => { await save(); if (S.scrollEnabled) await msg({ action: 'START_SCROLL' }); });
[dirDown, dirUp, dirBounce].forEach(b => b.addEventListener('click', async () => {
  S.scrollDirection = b.dataset.dir;
  dirDown.className   = 'sb' + (S.scrollDirection === 'down'   ? ' sbg' : '');
  dirUp.className     = 'sb' + (S.scrollDirection === 'up'     ? ' sbg' : '');
  dirBounce.className = 'sb' + (S.scrollDirection === 'bounce' ? ' sbg' : '');
  await save();
  if (S.scrollEnabled) await msg({ action: 'START_SCROLL' });
}));

// ── Start / Stop All ──────────────────────────────────────────
btnAll.addEventListener('click', async () => {
  S.tabSwitchEnabled = true;
  S.winSwitchEnabled = true;
  S.appSwitchEnabled = companionOnline;
  S.scrollEnabled    = true;
  tabTgl.checked = winTgl.checked = scrollTgl.checked = true;
  appTgl.checked = companionOnline;
  renderUI(); await save();
  await msg({ action: 'START_TAB_SWITCH' });
  await msg({ action: 'START_WIN_SWITCH' });
  if (companionOnline) await msg({ action: 'START_APP_SWITCH' });
  await msg({ action: 'START_SCROLL' });
  showToast('▶ All features started!');
});

btnStop.addEventListener('click', async () => {
  S.tabSwitchEnabled = S.winSwitchEnabled = S.appSwitchEnabled = S.scrollEnabled = false;
  tabTgl.checked = winTgl.checked = appTgl.checked = scrollTgl.checked = false;
  renderUI(); await save();
  await msg({ action: 'STOP_TAB_SWITCH' });
  await msg({ action: 'STOP_WIN_SWITCH' });
  await msg({ action: 'STOP_APP_SWITCH' });
  await msg({ action: 'STOP_SCROLL' });
  showToast('■ Everything stopped');
});

// ── Poll companion status every 5s ───────────────────────────
async function pollCompanion() {
  const r = await msg({ action: 'COMPANION_PING' });
  const wasOnline = companionOnline;
  companionOnline = !!(r && r.ok);
  if (companionOnline !== wasOnline) {
    renderUI();
    if (companionOnline) { refreshApps(); showToast('✓ Companion connected'); }
    else if (S.appSwitchEnabled) { showToast('⚠ Companion disconnected'); }
  }
}
setInterval(pollCompanion, 5000);

// ── Init ──────────────────────────────────────────────────────
loadState();
