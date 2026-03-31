// TabFlow v2.0 — Background Service Worker
// Key fix: MV3 service workers die after ~30s of inactivity.
// We use chrome.alarms (which reliably wake the SW) AND a self-ping
// alarm every 20s to keep state fresh.

const COMPANION_URL = 'http://localhost:27843';
const ALARM_TAB     = 'tabflow-tab';
const ALARM_WIN     = 'tabflow-win';
const ALARM_APP     = 'tabflow-app';
const ALARM_ALIVE   = 'tabflow-keepalive';

// In-memory indices (reset on SW restart — that's fine, we re-read from storage)
let tabIdx = 0;
let winIdx = 0;
let appIdx = 0;

// ── Defaults ──────────────────────────────────────────────────
const DEFAULTS = {
  tabSwitchEnabled:  false,
  tabSwitchDelay:    5,
  winSwitchEnabled:  false,
  winSwitchDelay:    10,
  appSwitchEnabled:  false,
  appSwitchDelay:    8,
  skipMinimized:     true,
  scrollEnabled:     false,
  scrollSpeed:       3,
  scrollDirection:   'down',
  onlyCurrentWindow: true,
  skipPinnedTabs:    false,
  loopTabs:          true,
};

// ── Storage ───────────────────────────────────────────────────
function getSettings() {
  return new Promise(r => chrome.storage.local.get(DEFAULTS, r));
}
function saveSettings(data) {
  return new Promise(r => chrome.storage.local.set(data, r));
}

// ── Companion API (talks to Python local server) ──────────────
async function companionFetch(path, body = null) {
  try {
    const opts = body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { method: 'GET' };
    const res = await fetch(COMPANION_URL + path, opts);
    return await res.json();
  } catch (_) {
    return null; // companion not running
  }
}

async function companionAvailable() {
  const r = await companionFetch('/ping');
  return r && r.ok === true;
}

// ── Badge ─────────────────────────────────────────────────────
async function updateBadge() {
  const s = await getSettings();
  const active = s.tabSwitchEnabled || s.winSwitchEnabled || s.appSwitchEnabled;
  chrome.action.setBadgeText({ text: active ? '▶' : '' });
  if (active) chrome.action.setBadgeBackgroundColor({ color: '#22c55e' });
}

// ── Keepalive alarm ───────────────────────────────────────────
// Fires every 20s so the SW wakes and chrome knows it's still needed.
function ensureKeepalive() {
  chrome.alarms.get(ALARM_ALIVE, a => {
    if (!a) chrome.alarms.create(ALARM_ALIVE, { periodInMinutes: 0.3 }); // 18s
  });
}

// ── Helper: create/restart an alarm ──────────────────────────
function setAlarm(name, delaySecs) {
  chrome.alarms.clear(name, () => {
    const mins = delaySecs / 60;
    chrome.alarms.create(name, { delayInMinutes: mins, periodInMinutes: mins });
  });
}

// ── Tab helpers ───────────────────────────────────────────────
async function getEligibleTabs(s) {
  const q = s.onlyCurrentWindow ? { currentWindow: true } : { windowType: 'normal' };
  const tabs = await chrome.tabs.query(q);
  return tabs.filter(t => {
    if (s.skipPinnedTabs && t.pinned) return false;
    if (!t.url || /^(chrome|edge|about|moz-extension|chrome-extension):/.test(t.url)) return false;
    return true;
  });
}

async function injectScroll(tabId, speed, direction) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (spd, dir) => window.postMessage({ type: 'TABFLOW_START_SCROLL', speed: spd, direction: dir }, '*'),
      args: [speed, direction]
    });
  } catch (_) {}
}

// ── Tab switching ─────────────────────────────────────────────
async function doTabSwitch() {
  const s = await getSettings();
  if (!s.tabSwitchEnabled) return;
  try {
    const tabs = await getEligibleTabs(s);
    if (!tabs.length) return;
    if (tabIdx >= tabs.length) tabIdx = 0;
    const t = tabs[tabIdx];
    await chrome.tabs.update(t.id, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
    tabIdx = (tabIdx + 1) % tabs.length;
    if (s.scrollEnabled) await injectScroll(t.id, s.scrollSpeed, s.scrollDirection);
  } catch (e) { console.warn('TabFlow tab switch:', e.message); }
}

// ── Browser window switching ──────────────────────────────────
async function doWinSwitch() {
  const s = await getSettings();
  if (!s.winSwitchEnabled) return;
  try {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const eligible = wins.filter(w => !(s.skipMinimized && w.state === 'minimized'));
    if (!eligible.length) return;
    if (winIdx >= eligible.length) winIdx = 0;
    const w = eligible[winIdx];
    winIdx = (winIdx + 1) % eligible.length;
    await chrome.windows.update(w.id, {
      focused: true,
      state: w.state === 'minimized' ? 'normal' : w.state
    });
    // Focus the active tab in this window and scroll if needed
    const [activeTab] = await chrome.tabs.query({ windowId: w.id, active: true });
    if (activeTab && s.scrollEnabled) await injectScroll(activeTab.id, s.scrollSpeed, s.scrollDirection);
  } catch (e) { console.warn('TabFlow win switch:', e.message); }
}

// ── OS App switching (via companion) ─────────────────────────
async function doAppSwitch() {
  const s = await getSettings();
  if (!s.appSwitchEnabled) return;
  try {
    await companionFetch('/switch-next', {});
  } catch (e) { console.warn('TabFlow app switch:', e.message); }
}

// ── Start helpers ─────────────────────────────────────────────
async function startTabSwitch() {
  tabIdx = 0;
  const s = await getSettings();
  setAlarm(ALARM_TAB, s.tabSwitchDelay);
  setTimeout(doTabSwitch, 300);
  ensureKeepalive();
  await updateBadge();
}

async function stopTabSwitch() {
  chrome.alarms.clear(ALARM_TAB);
  await updateBadge();
}

async function startWinSwitch() {
  winIdx = 0;
  const s = await getSettings();
  setAlarm(ALARM_WIN, s.winSwitchDelay);
  setTimeout(doWinSwitch, 500);
  ensureKeepalive();
  await updateBadge();
}

async function stopWinSwitch() {
  chrome.alarms.clear(ALARM_WIN);
  await updateBadge();
}

async function startAppSwitch() {
  appIdx = 0;
  const s = await getSettings();
  setAlarm(ALARM_APP, s.appSwitchDelay);
  setTimeout(doAppSwitch, 700);
  ensureKeepalive();
  await updateBadge();
}

async function stopAppSwitch() {
  chrome.alarms.clear(ALARM_APP);
  await updateBadge();
}

// ── Alarm dispatcher ──────────────────────────────────────────
chrome.alarms.onAlarm.addListener(async alarm => {
  switch (alarm.name) {
    case ALARM_TAB:   await doTabSwitch();  break;
    case ALARM_WIN:   await doWinSwitch();  break;
    case ALARM_APP:   await doAppSwitch();  break;
    case ALARM_ALIVE: break; // just keeps SW alive, no action needed
  }
});

// ── Message handler ───────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg.action) {

      case 'START_TAB_SWITCH':
        await saveSettings({ tabSwitchEnabled: true });
        await startTabSwitch();
        sendResponse({ ok: true }); break;

      case 'STOP_TAB_SWITCH':
        await saveSettings({ tabSwitchEnabled: false });
        await stopTabSwitch();
        sendResponse({ ok: true }); break;

      case 'START_WIN_SWITCH':
        await saveSettings({ winSwitchEnabled: true });
        await startWinSwitch();
        sendResponse({ ok: true }); break;

      case 'STOP_WIN_SWITCH':
        await saveSettings({ winSwitchEnabled: false });
        await stopWinSwitch();
        sendResponse({ ok: true }); break;

      case 'START_APP_SWITCH':
        await saveSettings({ appSwitchEnabled: true });
        await startAppSwitch();
        sendResponse({ ok: true }); break;

      case 'STOP_APP_SWITCH':
        await saveSettings({ appSwitchEnabled: false });
        await stopAppSwitch();
        sendResponse({ ok: true }); break;

      case 'START_SCROLL': {
        await saveSettings({ scrollEnabled: true });
        const s = await getSettings();
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab) await injectScroll(tab.id, s.scrollSpeed, s.scrollDirection);
        } catch (_) {}
        sendResponse({ ok: true }); break;
      }

      case 'STOP_SCROLL':
        await saveSettings({ scrollEnabled: false });
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab) {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              func: () => window.postMessage({ type: 'TABFLOW_STOP_SCROLL' }, '*')
            });
          }
        } catch (_) {}
        sendResponse({ ok: true }); break;

      case 'SAVE_SETTINGS':
        await saveSettings(msg.settings);
        // Restart active features with updated settings
        const ns = await getSettings();
        if (ns.tabSwitchEnabled)  await startTabSwitch();
        if (ns.winSwitchEnabled)  await startWinSwitch();
        if (ns.appSwitchEnabled)  await startAppSwitch();
        sendResponse({ ok: true }); break;

      case 'GET_STATUS': {
        const s = await getSettings();
        const alarms = await chrome.alarms.getAll();
        const names  = alarms.map(a => a.name);
        const companionOk = await companionAvailable();
        let apps = [];
        if (companionOk) {
          const r = await companionFetch('/list-apps');
          if (r && r.apps) apps = r.apps;
        }
        sendResponse({
          tabSwitchEnabled: s.tabSwitchEnabled && names.includes(ALARM_TAB),
          winSwitchEnabled: s.winSwitchEnabled && names.includes(ALARM_WIN),
          appSwitchEnabled: s.appSwitchEnabled && names.includes(ALARM_APP),
          scrollEnabled:    s.scrollEnabled,
          companionOnline:  companionOk,
          apps,
          settings: s,
        });
        break;
      }

      case 'GET_APPS': {
        const r = await companionFetch('/list-apps');
        sendResponse({ apps: (r && r.apps) ? r.apps : [], ok: !!r });
        break;
      }

      case 'COMPANION_PING': {
        const ok = await companionAvailable();
        sendResponse({ ok });
        break;
      }

      default:
        sendResponse({ ok: false, error: 'Unknown: ' + msg.action });
    }
  })();
  return true;
});

// ── Lifecycle ─────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async () => {
  await saveSettings(DEFAULTS);
  ensureKeepalive();
  console.log('TabFlow v2.0 installed');
});

chrome.runtime.onStartup.addListener(async () => {
  ensureKeepalive();
  const s = await getSettings();
  if (s.tabSwitchEnabled) await startTabSwitch();
  if (s.winSwitchEnabled) await startWinSwitch();
  if (s.appSwitchEnabled) await startAppSwitch();
});

// Keep SW alive when popup is open via long-lived port
chrome.runtime.onConnect.addListener(port => {
  if (port.name === 'tabflow-keepalive') {
    port.onDisconnect.addListener(() => {}); // just hold the connection
  }
});
