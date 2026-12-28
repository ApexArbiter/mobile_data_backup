// Android & iPhone Backup: the window.
// The Library page shows the user's own backed-up photos to them; the phone itself is only read.
'use strict';
const T = window.__TAURI__;
const invoke = T.core.invoke;
const listen = T.event.listen;
const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ================================================================ settings
// [light accent, light accent-2, dark accent, dark accent-2]
const ACCENTS = {
  blue: ['#2563eb', '#7c3aed', '#6b9bff', '#a78bfa'],
  green: ['#15803d', '#0d9488', '#4cc472', '#2dd4bf'],
  purple: ['#7c3aed', '#db2777', '#a78bfa', '#f472b6'],
  orange: ['#c2410c', '#db2777', '#fb923c', '#f472b6'],
  teal: ['#0f766e', '#2563eb', '#2dd4bf', '#6b9bff'],
  graphite: ['#334155', '#64748b', '#cbd5e1', '#94a3b8'],
};
const DEFAULTS = {
  theme: 'system', accent: 'blue', textSize: '15', motion: true,
  source: 'iphone', androidMode: 'mtp', layout: 'ym', folderName: 'iPhone Backup', folderNameAndroid: 'Android Backup',
  types: { photo: true, video: true, sidecar: true, other: true }, edited: true,
  testSize: 10, workers: '2', keepAwake: true, autoVerify: true, notify: true, confirmEject: true,
  saveReport: true, reportDir: '',
};
let S = load('settings', {});
S = { ...DEFAULTS, ...S, types: { ...DEFAULTS.types, ...(S.types || {}) } };
if (!ACCENTS[S.accent]) S.accent = 'blue';
function load(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } }
function save() { localStorage.setItem('settings', JSON.stringify(S)); }

const LAYOUTS = {
  ym: ['Year / Month', '2026 / 2026-07 / IMG_4571.JPG'],
  ymd: ['Year / Month / Day', '2026 / 2026-07 / 2026-07-12 / IMG_4571.JPG'],
  y: ['Year', '2026 / IMG_4571.JPG'],
  flat: ['One folder', 'IMG_4571.JPG'],
};
const engineOpts = () => ({
  layout: S.layout,
  edited: !!S.edited,
  types: Object.keys(S.types).filter((k) => S.types[k]),
  workers: Number(S.workers) || 2,
});

const media = matchMedia('(prefers-color-scheme: dark)');
const THEME_ICON = { system: 'i-auto', light: 'i-sun', dark: 'i-moon' };
function applyLook() {
  const theme = S.theme === 'system' ? (media.matches ? 'dark' : 'light') : S.theme;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.motion = S.motion ? '1' : '0';
  const a = ACCENTS[S.accent];
  const dark = theme === 'dark';
  root.style.setProperty('--accent', dark ? a[2] : a[0]);
  root.style.setProperty('--accent-2', dark ? a[3] : a[1]);
  root.style.setProperty('--on-accent', dark ? '#0b1220' : '#ffffff');
  root.style.setProperty('--fs', S.textSize + 'px');
  $$('#theme-seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.theme));
  $$('#swatches button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.accent));
  $('btn-theme').innerHTML = `<svg><use href="#${THEME_ICON[S.theme]}"/></svg>`;
  $('btn-theme').title = 'Theme: ' + { system: 'Auto', light: 'Light', dark: 'Dark' }[S.theme];
}
media.addEventListener('change', applyLook);
$('btn-theme').onclick = () => {
  S.theme = { system: 'light', light: 'dark', dark: 'system' }[S.theme];
  save(); applyLook();
  toast('Theme: ' + { system: 'Auto', light: 'Light', dark: 'Dark' }[S.theme], '', 1400);
};

// ================================================================ helpers
const GB = 1e9;
const fmtBytes = (b) => {
  if (b == null) return '–';
  if (b >= GB) return (b / GB).toFixed(b >= 100 * GB ? 0 : 1) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(0) + ' MB';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + ' KB';
  return b + ' B';
};
const gb = (b) => (b / GB).toFixed(2) + ' GB';
const n = (x) => Number(x || 0).toLocaleString('en-US');
function dur(s) {
  if (s == null || !isFinite(s)) return '–';
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : m ? `${m}m ${String(sec).padStart(2, '0')}s` : `${sec}s`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sep = (p) => (p.includes('\\') && !p.includes('/') ? '\\' : '/');
const join = (a, b) => a.replace(/[\\/]+$/, '') + sep(a) + b;
const base = (p) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
const parent = (p) => p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
const now = () => new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const monthOf = (secs) => secs ? new Date(secs * 1000).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '';

function toast(text, kind = '', ms = 4000) {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = text;
  $('toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
}
async function msgBox(text, title = 'Android & iPhone Backup', kind = 'info') {
  try { await T.dialog.message(text, { title, kind }); } catch { alert(text); }
}
async function askBox(text, title = 'Android & iPhone Backup') {
  try { return await T.dialog.ask(text, { title, kind: 'warning' }); } catch { return confirm(text); }
}
async function notify(title, body) {
  if (!S.notify || document.hasFocus()) return;
  const N = T.notification;
  try {
    let ok = await N.isPermissionGranted();
    if (!ok) ok = (await N.requestPermission()) === 'granted';
    if (ok) N.sendNotification({ title, body });
  } catch { /* notifications not available */ }
}
async function saveAs(name, text, ext, label) {
  try {
    const path = await T.dialog.save({ defaultPath: name, filters: [{ name: label, extensions: [ext] }] });
    if (!path) return;
    await invoke('save_text', { path, text });
    toast('Saved: ' + path, 'ok');
  } catch (err) { toast(String(err), 'bad'); }
}
const csvCell = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? '');
const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

// numbers count up smoothly
function countTo(el, value, fmt = n) {
  const from = Number(el.dataset.v || 0);
  el.dataset.v = value;
  if (!S.motion || from === value) { el.textContent = fmt(value); return; }
  const t0 = performance.now(), d = 700;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(Math.round(from + (value - from) * e));
    if (k < 1 && el.dataset.v == value) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ================================================================ log + history
const logLines = [];
function log(line) {
  logLines.push(`[${new Date().toLocaleTimeString('en-GB')}] ${line}`);
  if (logLines.length > 2000) logLines.shift();
  const el = $('log');
  el.textContent = logLines.join('\n');
  el.scrollTop = el.scrollHeight;
  $('log-count').textContent = `${logLines.length} lines`;
}
$('btn-log-export').onclick = () => saveAs(`backup-log-${new Date().toISOString().slice(0, 10)}.txt`, logLines.join('\n'), 'txt', 'Text');

let hist = load('history', []);
function addHistory(entry) {
  hist.unshift({ when: now(), ...entry });
  hist = hist.slice(0, 200);
  localStorage.setItem('history', JSON.stringify(hist));
  renderHistory();
}
function renderHistory() {
  if (!hist.length) { $('hist-list').innerHTML = '<div class="empty">Nothing yet. Backups and checks will show up here.</div>'; return; }
  $('hist-list').innerHTML = `<div class="hist-grid">${hist.map((h, i) => {
    const good = /^(OK|Complete)$/.test(h.result), bad = /Error|missing|not copied/i.test(h.result);
    const bits = [h.files != null && `${n(h.files)} files`, h.bytes != null && gb(h.bytes), h.seconds != null && dur(h.seconds)].filter(Boolean).join(' · ');
    return `<div class="h-item" style="--n:${Math.min(i, 20)}">
      <div class="h-ico ${good ? 'ok' : bad ? 'bad' : ''}"><svg><use href="#${good ? 'i-check' : bad ? 'i-x' : 'i-refresh'}"/></svg></div>
      <div class="h-main"><b>${esc(h.what)}: ${esc(h.result)}</b><span>${esc(bits)}</span><span title="${esc(h.dest)}">${esc(h.dest)}</span></div>
      <div class="h-when">${esc(h.when)}</div></div>`;
  }).join('')}</div>`;
}
$('btn-hist-export').onclick = () => saveAs('backup-history.csv',
  toCsv([['When', 'What', 'Result', 'Files', 'Bytes', 'Seconds', 'Folder'], ...hist.map((h) => [h.when, h.what, h.result, h.files, h.bytes, h.seconds && Math.round(h.seconds), h.dest])]),
  'csv', 'CSV');
$('btn-hist-clear').onclick = async () => {
  if (await askBox('Clear the history list? Only this list is cleared. No photos or backups are touched.')) {
    hist = []; localStorage.setItem('history', '[]'); renderHistory();
  }
};

// ================================================================ tabs + settings sheet
const pill = document.createElement('span');
pill.className = 'tab-pill';
document.querySelector('.tabs').prepend(pill);
function movePill() {
  const on = document.querySelector('.tab.on');
  pill.style.width = on.offsetWidth + 'px';
  pill.style.transform = `translateX(${on.offsetLeft}px)`;
}
function go(page) {
  $$('.tab').forEach((b) => b.classList.toggle('on', b.dataset.page === page));
  $$('.page').forEach((p) => {
    const show = p.dataset.page === page;
    p.classList.toggle('hidden', !show);
    if (show) { p.classList.remove('enter'); void p.offsetWidth; p.classList.add('enter'); }
  });
  movePill();
  document.querySelector('main').scrollTop = 0;
  if (page === 'library' && (!lib.folder || !lib.items.length)) loadLibrary();
  if (page !== 'library' && lib.selecting) setSelecting(false);
}
$$('.tab').forEach((b) => (b.onclick = () => go(b.dataset.page)));
addEventListener('resize', movePill);

function sheet(open) {
  $('sheet').classList.toggle('open', open);
  $('sheet').setAttribute('aria-hidden', String(!open));
  $('scrim').classList.toggle('hidden', !open);
}
$('btn-settings').onclick = () => sheet(true);
$('btn-close').onclick = $('scrim').onclick = () => sheet(false);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') sheet(false);
  if (e.key === '/' && !$('lib-photos').closest('.hidden') && document.activeElement.tagName !== 'INPUT') { $('lib-search').focus(); e.preventDefault(); }
  if ((e.ctrlKey || e.metaKey) && /^[1-3]$/.test(e.key)) { go(['backup', 'library', 'history'][e.key - 1]); e.preventDefault(); }
  if ((e.ctrlKey || e.metaKey) && e.key === ',') { sheet(true); e.preventDefault(); }
});

// ================================================================ state
const PH = () => (S.source === 'android' ? 'Android phone' : 'iPhone');
const destKey = () => 'dest-' + S.source;
if (localStorage.getItem('dest') && !localStorage.getItem('dest-iphone')) localStorage.setItem('dest-iphone', localStorage.getItem('dest'));
const state = {
  env: null, device: null, drives: [], found: [], finding: false, dest: localStorage.getItem(destKey()) || '',
  destInfo: null, compare: null, compareKey: '',
  copying: false, pairing: false, verifying: false, scanning: false,
  lastDone: null, startedAt: 0, testRun: false, media: null,
};
const busy = () => state.copying || state.pairing || state.verifying || state.scanning;
const phoneOk = () => !!(state.device && state.device.connected && state.device.paired);
const adbMode = () => S.source === 'android' && S.androidMode === 'adb';
const engineFor = (e = state.env) => !!e && (S.source === 'android' ? (adbMode() ? e.python_ready && e.adb : e.android_ready) : e.engine_ready);

// ================================================================ one-time setup
async function checkEnv() {
  const e = await invoke('env_check');
  state.env = e;
  const items = [];
  if (e.bundled) {
    // Python and every library came inside the app: nothing to download
    if (S.source === 'iphone' && e.os === 'linux') items.push([e.usbmuxd, 'iPhone driver (usbmuxd)']);
  } else if (S.source === 'iphone') {
    if (e.os === 'linux') {
      items.push([e.usbmuxd, 'iPhone driver (usbmuxd)']);
      items.push([e.python && e.venv, 'Python 3 with venv']);
    } else {
      items.push([e.python, 'Python 3 (python.org, tick “Add to PATH”)']);
    }
    items.push([e.engine_ready, 'iPhone library (pymobiledevice3)']);
  } else {
    items.push([e.os === 'linux' ? e.python && e.venv : e.python, 'Python 3']);
    items.push([e.android_ready, 'App libraries']);
  }
  if (S.source === 'iphone' && e.os === 'windows') items.push([e.apple_driver, 'Apple’s iPhone driver (the free “Apple Devices” app)']);
  const allOk = items.every(([ok]) => ok);
  $('setup').classList.toggle('hidden', allOk);
  $('setup-list').innerHTML = items.map(([ok, label]) => `<li class="${ok ? 'yes' : 'no'}">${ok ? '✓' : '✗'} ${esc(label)}</li>`).join('');
  const sysMissing = e.os === 'linux' ? (S.source === 'iphone' && !e.usbmuxd) || !e.python || !e.venv : !e.python;
  if (e.bundled) $('setup-note').textContent = '';
  $('btn-install').classList.toggle('hidden', !(sysMissing && e.os === 'linux'));
  $('btn-engine').classList.toggle('hidden', e.bundled || (S.source === 'iphone' ? e.engine_ready : e.android_ready) || sysMissing);
  $('btn-apple').classList.toggle('hidden', !(S.source === 'iphone' && e.os === 'windows' && !e.apple_driver));
  $('btn-engine').textContent = 'Download app libraries';
  $('setup-note').textContent = e.os === 'windows'
    ? (S.source === 'iphone' ? 'Windows also needs “Apple Devices” from the Microsoft Store (or iTunes) for the iPhone driver.' : 'Install Python from python.org first.')
    : sysMissing ? 'A password window will open. Needed only once.' : 'Downloads about 70 MB, once.';
  if (e.os === 'windows' && S.source === 'iphone' && !e.apple_driver)
    $('setup-note').textContent = 'Windows needs Apple’s free iPhone driver. Press the button, install “Apple Devices” from the Microsoft Store, then come back.';
  // Android: tools and (Linux) USB rules
  const android = S.source === 'android';
  $('android-help').classList.toggle('hidden', !android);
  $('a-mtp').classList.toggle('hidden', adbMode());
  $('a-adb').classList.toggle('hidden', !adbMode());
  $('btn-amode').textContent = adbMode() ? 'Use normal File transfer instead' : 'Advanced: use USB debugging instead';
  $('android-tools').classList.toggle('hidden', !adbMode() || e.adb);
  $('android-rules').classList.toggle('hidden', !adbMode() || e.android_rules || e.os !== 'linux');
  $('btn-adb').disabled = !e.python_ready;
  $('adb-status').textContent = e.python_ready ? '' : 'Do the one-time setup at the top first.';
  $('viewer-setup').classList.toggle('hidden', !e.python_ready || e.viewer_ready);
  return allOk && (!adbMode() || e.adb);
}
function setupLog(line) {
  const el = $('setup-log');
  el.classList.remove('hidden');
  el.textContent += line + '\n';
  el.scrollTop = el.scrollHeight;
}
$('btn-install').onclick = async () => {
  $('btn-install').disabled = true;
  setupLog('Installing system parts…');
  try { setupLog(await invoke('install_system_deps')); } catch (err) { setupLog(String(err)); }
  $('btn-install').disabled = false;
  await checkEnv();
};
$('btn-engine').onclick = async () => {
  $('btn-engine').disabled = true;
  try { await invoke('setup_engine'); toast('The app libraries are ready.', 'ok'); } catch (err) { setupLog(String(err)); toast('Setup failed. See the log.', 'bad'); }
  $('btn-engine').disabled = false;
  await checkEnv();
  refreshDevice();
};
listen('setup-log', (e) => setupLog(e.payload));
$('btn-adb').onclick = async () => {
  $('btn-adb').disabled = true;
  $('adb-status').textContent = 'Starting download…';
  try { await invoke('setup_android'); toast('Android tools are ready.', 'ok'); }
  catch (err) { $('adb-status').textContent = String(err); }
  $('btn-adb').disabled = false;
  await checkEnv();
  refreshDevice();
};
listen('android-setup', (e) => { if (e.payload?.text) $('adb-status').textContent = e.payload.text; });
$('btn-apple').onclick = () => invoke('get_apple_driver').catch((err) => toast(String(err), 'bad'));
let appleTimer = 0;
addEventListener('focus', () => { clearTimeout(appleTimer); appleTimer = setTimeout(() => state.env && !state.env.apple_driver && checkEnv(), 500); });
$('btn-amode').onclick = () => setAndroidMode(adbMode() ? 'mtp' : 'adb');
async function setAndroidMode(mode) {
  if (busy()) return;
  S.androidMode = mode; save(); syncSettings();
  await invoke('set_source', { kind: S.source, mode }).catch(() => {});
  state.device = null; state.compareKey = '';
  log(mode === 'adb' ? 'Android: using USB debugging' : 'Android: using File transfer');
  await checkEnv();
  refreshDevice();
}
$('btn-rules').onclick = async () => {
  $('btn-rules').disabled = true;
  try { toast(await invoke('install_android_rules'), 'ok', 6000); } catch (err) { msgBox(String(err)); }
  $('btn-rules').disabled = false;
  await checkEnv();
};

// ================================================================ phone kind (iPhone / Android)
function renderSwitch() {
  $('src-switch').dataset.v = S.source;
  $$('#src-switch button').forEach((b) => { b.classList.toggle('on', b.dataset.v === S.source); b.setAttribute('aria-checked', b.dataset.v === S.source); b.disabled = busy(); });
  $('phone-ic').innerHTML = `<use href="#${S.source === 'android' ? 'i-android' : 'i-phone'}"/>`;
  $('cmp-title').textContent = `${S.source === 'android' ? 'Phone' : 'iPhone'} vs backup`;
  $('c-phone-l').textContent = S.source === 'android' ? 'on phone' : 'on iPhone';
  $('safe-txt').textContent = `Only reads from your ${PH()}. Never deletes anything.`;
  $('btn-trust').textContent = S.source === 'android' ? 'I tapped Allow' : 'Trust';
  if (!state.device) $('phone-title').textContent = `Looking for ${PH()}…`;
}
async function setSource(kind) {
  if (busy() || kind === S.source) return;
  try { await invoke('set_source', { kind, mode: S.androidMode }); } catch (err) { toast(String(err), 'bad'); return; }
  S.source = kind; save();
  state.device = null; state.compare = null; state.compareKey = ''; state.lastDone = null; state.media = null;
  state.dest = localStorage.getItem(destKey()) || '';
  state.destInfo = null;
  renderSwitch();
  resetCompare(); setHero('idle'); setPct(0, '');
  $('phone-title').textContent = `Looking for ${PH()}…`;
  $('phone-detail').textContent = ''; $('phone-dot').className = 'dot';
  $('phone-storage').classList.add('hidden'); $('phone-storage-txt').classList.add('hidden');
  $('media-body').classList.add('hidden'); $('media-empty').classList.remove('hidden');
  log(`Switched to ${PH()}`);
  await checkEnv();
  if (!state.dest) autoDest(); else { renderPlaces(); renderFound(); refreshDestInfo(); }
  updateUi();
  refreshDevice();
}
$$('#src-switch button').forEach((b) => (b.onclick = () => setSource(b.dataset.v)));

// ================================================================ phone
function showDevice(d) {
  const was = phoneOk();
  state.device = d;
  const android = S.source === 'android';
  let title, detail = '', trust = false, kind = '';
  if (!d) {
    title = `Could not check the ${PH()}`; kind = 'bad';
  } else if (d.problem === 'no_lib') {
    title = 'One part is missing'; detail = 'Press “Download app libraries” at the top'; kind = 'warn';
  } else if (android && !adbMode() && d.problem === 'locked') {
    title = d.name || PH(); kind = 'warn';
    detail = 'Unlock the phone. If it asks “Allow access to phone data?”, tap Allow';
  } else if (d.problem === 'no_adb') {
    title = 'Android tools needed'; detail = 'Press “Download Android tools” below'; kind = 'warn';
  } else if (d.problem === 'usbmuxd') {
    title = 'iPhone driver not running'; kind = 'bad';
    detail = state.env?.os === 'windows' ? 'Install “Apple Devices” from the Microsoft Store' : 'Unplug and plug in the iPhone again';
  } else if (!d.connected) {
    title = `Plug in your ${PH()}`;
    detail = !android ? 'Use a cable, then unlock it'
      : adbMode() ? 'Turn on USB debugging (steps below), then plug it in'
      : 'Unlock it, then choose “File transfer” on the phone (steps below)';
  } else if (!d.paired) {
    title = d.name || d.model || PH(); kind = 'warn';
    if (android) {
      detail = d.problem === 'no_permissions' ? 'Install the Android USB rules below' : 'Unlock the phone and tap Allow';
      trust = adbMode() && d.problem === 'unauthorized';
    } else {
      detail = d.problem === 'locked' ? 'Unlock it, then press Trust' : 'Press Trust, then tap Trust on the iPhone';
      trust = true;
    }
  } else {
    title = d.name || PH(); kind = 'ok';
    detail = [d.model, d.ios && 'iOS ' + d.ios, d.android && 'Android ' + d.android].filter(Boolean).join(' · ');
  }
  $('phone-title').textContent = title;
  $('phone-detail').textContent = detail;
  $('phone-dot').className = 'dot ' + kind;
  $('card-phone').classList.toggle('ready', kind === 'ok');
  $('btn-trust').classList.toggle('hidden', !trust || state.pairing);
  if (android && d?.problem === 'no_permissions') $('android-rules').classList.remove('hidden');
  const has = !!(d && d.phone_total);
  $('phone-storage').classList.toggle('hidden', !has);
  $('phone-storage-txt').classList.toggle('hidden', !has);
  if (has) {
    const used = d.phone_total - (d.phone_free || 0);
    $('phone-storage').querySelector('i').style.width = ((100 * used) / d.phone_total).toFixed(1) + '%';
    $('phone-storage-txt').textContent = `${(used / 1e9).toFixed(1)} of ${(d.phone_total / 1e9).toFixed(0)} GB used`;
  }
  // Android steps stay visible until the phone is ready
  if (android) $('android-help').classList.toggle('hidden', kind === 'ok' && engineFor());
  if (!was && phoneOk()) log(`${PH()} ready: ${title}`);
  updateUi();
  maybeCompare();
}
let deviceBusy = false;
async function refreshDevice() {
  if (deviceBusy || busy() || !state.env) return;
  if (!engineFor()) {
    if (S.source === 'android' && state.env.python_ready && !state.env.adb) showDevice({ connected: false, problem: 'no_adb' });
    return;
  }
  deviceBusy = true;
  const src = S.source;
  try { const d = await invoke('device_info'); if (src === S.source) showDevice(d); }
  catch (err) { if (src === S.source) { showDevice(null); $('phone-detail').textContent = String(err); } }
  deviceBusy = false;
}
$('btn-trust').onclick = async () => {
  state.pairing = true;
  $('btn-trust').classList.add('hidden');
  $('phone-detail').textContent = S.source === 'android' ? 'Unlock the phone and tap Allow…' : 'Unlock the iPhone and tap Trust…';
  $('phone-dot').className = 'dot warn';
  log(`Asking the ${PH()} to trust this computer`);
  updateUi();
  try {
    const r = await invoke('pair_device');
    if (r.status === 'trusted') { toast(`The ${PH()} trusts this computer now.`, 'ok'); log('Trusted'); }
    else if (r.status === 'denied') msgBox('The iPhone said “Don’t Trust”. Unplug it, plug it in again and try again.');
    else msgBox(`The ${PH()} was not allowed in time. Unlock it and try again.`);
  } catch (err) { msgBox(String(err)); }
  state.pairing = false;
  refreshDevice();
};

// ================================================================ where to save
function placeOf(p) {
  return state.drives
    .filter((d) => p && (p === d.mount || p.startsWith(d.mount.replace(/[\\/]+$/, '') + sep(d.mount))))
    .sort((a, b) => b.mount.length - a.mount.length)[0];
}
const mountArg = () => { const pl = placeOf(state.dest); return pl && pl.kind === 'drive' ? pl.mount : null; };
const placeName = (pl) => (pl.kind === 'computer' ? 'This computer' : pl.label);
const defaultFolderName = () => (S.source === 'android' ? S.folderNameAndroid || 'Android Backup' : S.folderName || 'iPhone Backup');
// a found backup that fits this phone kind (by name), so iPhone and Android backups don't mix
const fitsSource = (f) => {
  const nm = base(f.path).toLowerCase();
  return S.source === 'android' ? /android|galaxy|pixel|samsung/.test(nm) : !/android|galaxy|pixel|samsung/.test(nm);
};

function renderPlaces() {
  const cur = placeOf(state.dest);
  $('places').innerHTML = state.drives.map((d, i) => {
    const used = d.total ? (100 * (d.total - d.free)) / d.total : 0;
    const pc = d.kind === 'computer';
    return `<button class="place ${cur && cur.mount === d.mount ? 'sel' : ''}" data-i="${i}">
      <span class="p-ic"><svg><use href="#${pc ? 'i-pc' : 'i-drive'}"/></svg></span>
      <span class="p-txt"><b>${esc(placeName(d))}</b>
        <span>${pc ? esc(base(d.mount)) + ' · ' : ''}${fmtBytes(d.free)} free of ${fmtBytes(d.total)}</span>
        <span class="meter"><i style="width:${used.toFixed(1)}%"></i></span>
        ${d.read_only ? '<em>Read-only. If it is a Windows drive, use Safely Remove on Windows first.</em>' : ''}</span>
      <span class="radio"></span></button>`;
  }).join('') || '<div class="f-none">No drives found.</div>';
  $$('.place').forEach((b) => (b.onclick = () => pickPlace(state.drives[b.dataset.i], true)));
}
// Pick a place. With ask: open the folder chooser on that place right away.
async function pickPlace(d, ask = false) {
  if (busy()) return;
  const f = state.found.find((x) => placeOf(x.path)?.mount === d.mount && fitsSource(x));
  const suggested = f ? f.path : join(d.mount, defaultFolderName());
  if (!ask) { f ? useFound(f) : setDest(suggested); return; }
  const picked = await chooseFolder(f ? f.path : d.mount, `Choose a folder on ${placeName(d)} for your ${PH()} backup`);
  if (picked) return usePicked(picked);
  // cancelled: still switch to this place, with the suggested folder
  f ? useFound(f) : setDest(suggested);
  $('folder-box').classList.remove('pulse'); void $('folder-box').offsetWidth; $('folder-box').classList.add('pulse');
}
async function chooseFolder(start, title) {
  try { return await T.dialog.open({ directory: true, defaultPath: start || undefined, title }); } catch { return null; }
}
async function usePicked(picked) {
  const f = await invoke('folder_info', { path: picked }).catch(() => null);
  if (f && f.layout) {
    if (!state.found.some((x) => x.path === picked)) state.found.unshift(f);
    useFound(f);
  } else setDest(picked);
  toast('Backups will be saved in: ' + picked, 'ok', 3500);
}

function renderFound() {
  const box = $('found-list');
  $('btn-find').classList.toggle('spin', state.finding);
  $('found-status').textContent = state.finding ? 'searching…' : state.found.length ? `${state.found.length} found` : '';
  if (!state.found.length) {
    box.innerHTML = `<div class="f-none">${state.finding ? 'Looking on this computer and your drives…' : 'No earlier backups found. A new folder will be made.'}</div>`;
    return;
  }
  box.innerHTML = state.found.map((f, i) => {
    const pl = placeOf(f.path);
    const where = pl ? placeName(pl) : parent(f.path);
    const sel = f.path === state.dest;
    return `<button class="f-item ${sel ? 'sel' : ''}" data-i="${i}" title="${esc(f.path)}" style="animation-delay:${i * 60}ms">
      <span class="f-txt"><b>${esc(base(f.path))}</b>
      <span>${esc(where)} · ${n(f.files)} files · ${fmtBytes(f.bytes)}${f.newest ? ' · until ' + monthOf(f.newest) : ''}</span></span>
      <span class="tag">${sel ? 'In use' : 'Use'}</span></button>`;
  }).join('');
  $$('.f-item', box).forEach((b) => (b.onclick = () => useFound(state.found[b.dataset.i])));
  renderLibFolders();
}
function useFound(f) {
  if (busy()) return;
  if (f.layout && LAYOUTS[f.layout] && f.layout !== S.layout) {
    S.layout = f.layout; save(); syncSettings();
    toast(`Using this backup’s folder style (${LAYOUTS[f.layout][0]}).`, '', 3000);
  }
  setDest(f.path);
}
function setDest(p) {
  if (p === state.dest) return;
  state.dest = p;
  localStorage.setItem(destKey(), p);
  state.compare = null; state.compareKey = ''; state.lastDone = null;
  resetCompare();
  renderPlaces(); renderFound();
  refreshDestInfo();
  updateUi();
}
function crumbs(p) {
  const pl = placeOf(p);
  if (!pl) return esc(p);
  const rest = p.slice(pl.mount.replace(/[\\/]+$/, '').length).split(/[\\/]/).filter(Boolean);
  return [esc(placeName(pl)), ...rest.map(esc)].join('<span class="sep">›</span>');
}
async function refreshDestInfo() {
  const p = state.dest;
  $('btn-dest-open').disabled = !p;
  if (!p) { $('dest-crumbs').textContent = 'No folder chosen'; $('dest-info').textContent = 'Pick a place above, then choose a folder.'; return; }
  $('dest-crumbs').innerHTML = crumbs(p);
  $('dest-crumbs').title = p;
  $('dest-show').textContent = p;
  $('dest-info').textContent = 'Reading folder…';
  try {
    const f = await invoke('folder_info', { path: p });
    if (p !== state.dest) return;
    state.destInfo = f;
    $('dest-info').textContent = f.files
      ? `Already here: ${n(f.files)} files · ${fmtBytes(f.bytes)}${f.newest ? ' · newest ' + monthOf(f.newest) : ''}`
      : 'New folder: it will be made when the backup starts.';
    $('btn-dest-open').disabled = !f.files;
    if (!f.files) showEmptyCompare();
  } catch { $('dest-info').textContent = ''; }
  maybeCompare();
  if (!document.querySelector('.page[data-page=library]').classList.contains('hidden')) loadLibrary(p);
  else lib.folder = '';
}
function autoDest() {
  const f = state.found.find(fitsSource);
  if (f) {
    useFound(f);
    toast(`Found your backup: ${base(f.path)} (${n(f.files)} files)`, 'ok');
  } else if (state.drives.length) {
    const ext = state.drives.filter((d) => d.kind === 'drive' && !d.read_only);
    pickPlace(ext[0] || state.drives[0]);
  }
}
async function findBackups() {
  if (state.finding) return;
  state.finding = true; renderFound();
  const roots = [];
  for (const d of state.drives) {
    if (d.kind === 'computer') roots.push(parent(d.mount)); else roots.push(d.mount);
  }
  try { state.found = await invoke('find_backups', { roots: [...new Set(roots)] }); } catch { state.found = []; }
  state.finding = false;
  if (state.found.length) log(`Found ${state.found.length} earlier backup${state.found.length > 1 ? 's' : ''}: ` + state.found.map((f) => `${f.path} (${n(f.files)} files)`).join('; '));
  // first start, or the chosen folder is gone: use the newest fitting backup found
  const curOk = state.dest && placeOf(state.dest);
  if (!state.dest || !curOk) autoDest();
  renderFound();
}
$('btn-find').onclick = findBackups;

async function browse() {
  if (busy()) return;
  const pl = placeOf(state.dest);
  const picked = await chooseFolder(state.dest || pl?.mount, `Choose where to save your ${PH()} backup`);
  if (picked) usePicked(picked);
}
$('btn-browse').onclick = $('btn-browse2').onclick = browse;
$('btn-dest-open').onclick = () => state.dest && invoke('open_folder', { path: state.dest }).catch((err) => toast(String(err), 'bad'));

let driveSig = '';
async function refreshDrives() {
  try { state.drives = await invoke('list_drives'); } catch { state.drives = []; }
  const sig = state.drives.map((d) => d.mount).join('|');
  renderPlaces();
  updateUi();
  if (sig !== driveSig) {
    driveSig = sig;
    findBackups();
  }
}

// ================================================================ compare (phone vs backup)
function resetCompare() {
  ['c-phone', 'c-ok', 'c-todo'].forEach((id) => { $(id).textContent = '–'; $(id).dataset.v = 0; });
  $('c-bar-ok').style.width = $('c-bar-todo').style.width = '0';
  $('c-more').innerHTML = '';
  $('c-status').textContent = `Connect the ${PH()} and pick a folder to compare.`;
  $('card-compare').classList.remove('busy');
}
function showEmptyCompare() {
  $('c-status').textContent = `This folder is empty, so everything on the ${PH()} will be copied.`;
  $('c-ok').textContent = '0';
}
function maybeCompare() {
  const key = state.dest + '|' + (state.device?.udid || state.device?.name || '');
  if (!phoneOk() || !state.dest || busy() || !state.destInfo?.files || state.compareKey === key) return;
  state.compareKey = key;
  runVerify(false);
}
async function runVerify(withReport = true) {
  if (busy() || !state.dest) return;
  state.verifying = true; updateUi();
  $('card-compare').classList.add('busy');
  $('c-status').textContent = `Comparing your ${PH()} with the backup…`;
  const reportDir = withReport && S.saveReport ? S.reportDir : null;
  try {
    const r = await invoke('verify_backup', { dest: state.dest, reportDir, opts: engineOpts() });
    if (r.event === 'error') throw r.message;
    state.compare = r;
    renderCompare(r);
    log(`Compared: ${n(r.ok)} of ${n(r.phone_files)} already saved, ${n(r.missing + r.wrong_size)} to copy, ${n(r.extra_on_drive)} only in the backup`);
    if (withReport) {
      addHistory({ what: 'Check', result: r.all_good ? 'Complete' : `${n(r.missing + r.wrong_size)} missing`, files: r.ok, bytes: r.phone_bytes, dest: state.dest });
      notify(r.all_good ? 'Backup complete' : 'Backup not complete', `${n(r.ok)} of ${n(r.phone_files)} files are in the backup.`);
    }
  } catch (err) {
    $('c-status').textContent = String(err);
  }
  $('card-compare').classList.remove('busy');
  state.verifying = false; updateUi();
}
$('btn-verify').onclick = () => runVerify(true);
listen('verify-event', (e) => {
  const m = e.payload;
  if (m.event === 'log' && m.text) log(m.text);
  if (m.event === 'scan') $('c-status').textContent = m.stage === 'checking'
    ? `Comparing… ${n(m.files)} of ${n(m.folders)}` : `Reading the list on the ${PH()}… ${n(m.files)} files`;
});
function renderCompare(r) {
  const todo = r.missing + r.wrong_size;
  countTo($('c-phone'), r.phone_files);
  countTo($('c-ok'), r.ok);
  countTo($('c-todo'), todo);
  const tot = Math.max(1, r.phone_files);
  $('c-bar-ok').style.width = ((100 * r.ok) / tot).toFixed(2) + '%';
  $('c-bar-todo').style.width = ((100 * todo) / tot).toFixed(2) + '%';
  let s = r.all_good
    ? `✓ Everything on your ${PH()} is already saved here (${fmtBytes(r.ok_bytes ?? r.phone_bytes)}).`
    : todo ? `${n(todo)} files${r.todo_bytes != null ? ` (${fmtBytes(r.todo_bytes)})` : ''} are not saved yet. Press Back up to copy only these.`
      : 'Some files need a look (see below).';
  if (r.extra_on_drive) s += ` ${n(r.extra_on_drive)} older files are only in the backup and are kept.`;
  $('c-status').textContent = s;
  const lists = [['Not saved yet', r.missing_list, r.missing], ['Different size', r.wrong_list, r.wrong_size], ['Different date (same size)', r.date_list, r.date_diff],
    ['Unfinished .part files', r.part_list, r.part_files], ['Empty files', r.empty_list, r.empty]].filter(([, l]) => l && l.length);
  $('c-more').innerHTML = lists.map(([t, l, total]) =>
    `<details><summary>${esc(t)}: ${n(total)}</summary><ul>${l.map((x) => `<li>${esc(x)}</li>`).join('')}${total > l.length ? `<li>…and ${n(total - l.length)} more (all in the report)</li>` : ''}</ul></details>`).join('')
    + (r.report_html ? '<div class="row"><button class="btn sm" id="btn-open-html">Open report</button><button class="btn sm ghost" id="btn-open-reports">Reports folder</button></div>' : '');
  if (r.report_html) {
    $('btn-open-html').onclick = () => invoke('open_folder', { path: r.report_html });
    $('btn-open-reports').onclick = () => invoke('open_folder', { path: S.reportDir });
  }
  if (!state.copying && !state.lastDone) {
    const pct = (100 * r.ok) / tot;
    setPct(pct, r.all_good ? 'all saved' : 'already saved');
    setHero(r.all_good ? 'done' : 'idle');
  }
  updateUi();
}

// ================================================================ main screen state
function setHero(kind) {
  const h = $('hero');
  h.classList.toggle('idle', kind === 'idle');
  h.classList.toggle('copying', kind === 'copying');
  h.classList.toggle('done', kind === 'done');
}
function setStatus(text, kind = '') {
  const el = $('status');
  if (el.textContent === text && el.dataset.k === kind) return;
  el.textContent = text;
  el.dataset.k = kind;
  el.className = 'status swap ' + kind;
}
function updateUi() {
  const pl = placeOf(state.dest);
  const ro = !!(pl && pl.read_only);
  const destOk = !!state.dest && !ro;
  const idle = !busy();
  const anyType = Object.values(S.types).some(Boolean);
  const can = phoneOk() && destOk && idle && anyType;
  $('btn-start').disabled = !can;
  $('btn-test').disabled = !can;
  $('btn-start').classList.toggle('hidden', state.copying);
  $('btn-stop').classList.toggle('hidden', !state.copying);
  $('btn-test').classList.toggle('hidden', state.copying);
  $('btn-verify').disabled = !(phoneOk() && state.dest && idle);
  $('btn-scan').disabled = !(phoneOk() && idle);
  $$('#src-switch button').forEach((b) => (b.disabled = !idle));
  $('btn-open').disabled = !state.dest;
  $('btn-eject').disabled = !(pl && pl.kind === 'drive' && idle);
  $('btn-eject').classList.toggle('hidden', !!pl && pl.kind === 'computer');
  $('test-n').textContent = S.testSize;
  $('layout-example').textContent = LAYOUTS[S.layout][1];
  const c = state.compare;
  const todo = c ? c.missing + c.wrong_size : null;
  $('btn-start').textContent = todo ? `Back up ${n(todo)} new file${todo === 1 ? '' : 's'}` : c && c.all_good ? 'Back up again' : 'Back up now';
  $('flow-arrow')?.classList.toggle('ready', can);
  if (idle && !state.lastDone) {
    if (!anyType) setStatus('Nothing to copy: turn on Photos or Videos in Settings.', 'bad');
    else if (state.device?.problem === 'no_adb') setStatus('Download the Android tools (left) to start.', 'warn');
    else if (!state.device || !state.device.connected) setStatus(`Plug in your ${PH()} to start.`);
    else if (!phoneOk()) setStatus(S.source === 'android' ? (adbMode() ? 'Unlock the phone and tap Allow on it.' : 'Unlock the phone and choose File transfer.') : 'Press Trust, then tap Trust on your iPhone.', 'warn');
    else if (!state.dest) setStatus('Choose where to save.');
    else if (ro) setStatus('This drive is read-only. Pick another place.', 'bad');
    else if (c && c.all_good) setStatus(`Your ${PH()} is fully backed up.`, 'ok');
    else if (c) setStatus(`Ready. ${n(todo)} new files to copy.`);
    else setStatus('Ready to back up.');
  }
}

// ================================================================ copy
const RING = 552.9;
function setPct(pct, sub) {
  $('ring-fg').style.strokeDashoffset = (RING * (1 - Math.min(100, pct) / 100)).toFixed(1);
  $('ring-pct').textContent = (pct >= 99.95 || pct === 0 ? pct.toFixed(0) : pct.toFixed(1)) + '%';
  if (sub != null) $('ring-sub').textContent = sub;
  $('bar-fill').style.width = Math.min(100, pct).toFixed(2) + '%';
}
function resetProgress() {
  setPct(0, 'starting');
  ['st-files', 'st-size', 'st-speed', 'st-eta'].forEach((id) => ($(id).textContent = '–'));
  $('st-current').textContent = '';
  $('failed').innerHTML = '';
  $('failed').classList.add('hidden');
}
async function startCopy(test) {
  if (!state.dest) return;
  state.copying = true;
  state.testRun = !!test;
  state.lastDone = null;
  state.startedAt = Date.now();
  resetProgress();
  setHero('copying');
  setStatus('Starting…');
  log(`${test ? `Test copy of ${test} files` : 'Backup'} to ${state.dest} (${LAYOUTS[S.layout][0]})`);
  updateUi();
  try {
    await invoke('start_copy', { dest: state.dest, mount: mountArg(), test: test || null, opts: engineOpts(), keepAwake: !!S.keepAwake });
  } catch (err) {
    state.copying = false;
    setHero('idle');
    setStatus(String(err), 'bad');
    updateUi();
  }
}
$('btn-start').onclick = () => startCopy(0);
$('btn-test').onclick = () => startCopy(Number(S.testSize) || 10);
$('btn-stop').onclick = async () => {
  setStatus('Stopping… finished files are kept.');
  try { await invoke('stop_copy'); } catch (err) { toast(String(err), 'bad'); }
};

function showProgress(p) {
  const pct = p.bytes_total ? (100 * p.bytes_done) / p.bytes_total : 100;
  setPct(pct, `${n(p.files_done)} of ${n(p.files_total)}`);
  $('st-files').textContent = `${n(p.files_done)} / ${n(p.files_total)}`;
  $('st-size').textContent = `${fmtBytes(p.bytes_done)} / ${fmtBytes(p.bytes_total)}`;
  $('st-speed').textContent = p.speed ? (p.speed / 1e6).toFixed(1) + ' MB/s' : '–';
  $('st-eta').textContent = dur(p.eta);
  $('st-current').textContent = p.current ? 'Copying ' + p.current : '';
  document.title = `${pct.toFixed(0)}% · Android & iPhone Backup`;
}

let hadError = false;
listen('copy-event', (e) => {
  const m = e.payload;
  switch (m.event) {
    case 'start': hadError = false; setStatus(`Connecting to the ${PH()}…`); break;
    case 'scan':
      setStatus(m.stage === 'edited' ? `Looking for edited photos… ${n(m.files)} files` : `Counting files on the ${PH()}… ${n(m.files)}`);
      $('ring-sub').textContent = 'counting';
      break;
    case 'scanned':
      log(`Found ${n(m.files)} files (${gb(m.bytes)}): ${n(m.originals)} originals, ${n(m.edited)} edited versions`);
      break;
    case 'plan': {
      const t = m.skip_files
        ? `${n(m.skip_files)} already saved, skipped. Copying ${n(m.todo_files)} new files (${fmtBytes(m.todo_bytes)})…`
        : `Copying ${n(m.todo_files)} files (${fmtBytes(m.todo_bytes)})…`;
      setStatus(t); log(t + ` Free space: ${gb(m.free_bytes)}`);
      break;
    }
    case 'progress': showProgress(m); break;
    case 'log': if (m.text) log(m.text); break;
    case 'file_failed': {
      const li = document.createElement('li');
      li.textContent = `Could not read ${m.file.split('/').pop()} (${m.reason}). It will be tried again next time.`;
      $('failed').appendChild(li); $('failed').classList.remove('hidden');
      log('Could not read ' + m.file + ' (' + m.reason + ')');
      break;
    }
    case 'done': {
      state.lastDone = m;
      const what = m.test ? 'Test copy' : 'Backup';
      if (m.failed) {
        setStatus(`Finished, but ${n(m.failed)} files did not copy. Press Back up again to retry them.`, 'bad');
        setHero('idle');
        notify('Backup finished with problems', `${n(m.failed)} files did not copy.`);
      } else {
        setStatus(m.copied_now ? `Done! ${n(m.copied_now)} new files saved. ${n(m.files_done)} files in the backup.` : `Done! Everything was already saved (${n(m.files_done)} files).`, 'ok');
        setPct(100, m.test ? 'test done' : 'done');
        setHero('done');
        toast(`${what} done: ${n(m.files_done)} files.`, 'ok');
        notify(`${what} done`, `${n(m.files_done)} files, ${gb(m.bytes_done)}.`);
      }
      log(`${what} done: ${n(m.files_done)}/${n(m.files_total)} files, ${n(m.copied_now)} copied now, ${n(m.failed)} failed, ${dur(m.seconds)}, average ${(m.avg_speed / 1e6).toFixed(1)} MB/s`);
      addHistory({ what, result: m.failed ? `${n(m.failed)} not copied` : 'OK', files: m.files_done, bytes: m.bytes_done, seconds: m.seconds, dest: state.dest });
      break;
    }
    case 'stopped':
      state.lastDone = m;
      setHero('idle');
      setStatus('Stopped. Press Back up to continue: finished files are skipped.', 'warn');
      log('Stopped by you');
      addHistory({ what: state.testRun ? 'Test copy' : 'Backup', result: 'Stopped', dest: state.dest, seconds: (Date.now() - state.startedAt) / 1000 });
      break;
    case 'error':
      hadError = true; state.lastDone = m;
      setHero('idle');
      setStatus('Stopped: ' + m.message, 'bad');
      log('ERROR: ' + m.message);
      addHistory({ what: state.testRun ? 'Test copy' : 'Backup', result: 'Error: ' + m.code, dest: state.dest, seconds: (Date.now() - state.startedAt) / 1000 });
      notify('Backup stopped', m.message);
      if (m.code === 'drive') msgBox('Could not write to the drive. It may have been unplugged, or it may be failing.\n\nCheck the cable and USB port. If this happens again, stop: the drive may be failing.', 'Drive problem', 'error');
      break;
    case 'device': if (m.connected) showDevice(m); break;
  }
});

listen('copy-exit', (e) => {
  state.copying = false;
  document.title = 'Android & iPhone Backup';
  $('st-current').textContent = '';
  const { code, stderr } = e.payload;
  if (![0, 2, 4].includes(code) && !hadError && !(state.lastDone && state.lastDone.event)) {
    setHero('idle');
    setStatus('The backup stopped unexpectedly. ' + (stderr || '').split('\n').slice(-2).join(' '), 'bad');
    log('Engine stopped unexpectedly: ' + stderr);
  }
  updateUi();
  refreshDrives();
  refreshDestInfo();
  const m = state.lastDone;
  if (code === 0 && m?.event === 'done' && !m.test && S.autoVerify) {
    toast('Checking the backup…');
    state.compareKey = state.dest + '|' + (state.device?.udid || state.device?.name || '');
    runVerify(true);
  }
});

$('btn-open').onclick = () => invoke('open_folder', { path: state.dest }).catch((err) => toast(String(err), 'bad'));
$('btn-eject').onclick = async () => {
  const pl = placeOf(state.dest);
  if (!pl || pl.kind !== 'drive') return;
  if (S.confirmEject && !(await askBox(`Safely remove “${pl.label}”? Close any windows that show files on it first.`))) return;
  try {
    const msg = await invoke('eject_drive', { mount: pl.mount });
    log(msg); toast(msg, 'ok', 6000);
  } catch (err) { msgBox(String(err), 'Drive', 'warning'); }
  refreshDrives();
};

// ================================================================ library: your photos and videos
const fileSrc = (p) => T.core.convertFileSrc(p);
const WEB_IMG = /\.(jpe?g|png|gif|webp|bmp)$/i;
const lib = { folder: '', items: [], view: [], filter: 'all', q: '', thumbs: new Map(), meta: new Map(), loading: false, tiles: new Map(), lb: -1, slide: 0,
  selecting: false, sel: new Set(), phone: null, phoneInfo: null, phoneFor: '', checking: false, lastTap: -1 };
// one key per file, the same however the path was written (Windows: any case, either slash)
const keyOf = (p) => { const k = p.replace(/[\\/]+/g, '/'); return navigator.platform.startsWith('Win') ? k.toLowerCase() : k; };

$$('#lib-mode button').forEach((b) => (b.onclick = () => {
  $$('#lib-mode button').forEach((x) => x.classList.toggle('on', x === b));
  $('lib-photos').classList.toggle('hidden', b.dataset.v !== 'photos');
  $('lib-summary').classList.toggle('hidden', b.dataset.v !== 'summary');
}));
$('btn-viewer').onclick = async () => {
  $('btn-viewer').disabled = true; $('btn-viewer').textContent = 'Downloading…';
  try { await invoke('setup_viewer'); toast('Photo viewer is on.', 'ok'); } catch (err) { msgBox(String(err)); }
  $('btn-viewer').disabled = false; $('btn-viewer').textContent = 'Turn on';
  await checkEnv();
  lib.thumbs.clear(); renderLib();
};

function renderLibFolders() {
  const opts = [];
  const add = (p, label) => { if (p && !opts.some((o) => o[0] === p)) opts.push([p, label]); };
  add(state.dest, `${base(state.dest)} (in use)`);
  state.found.forEach((f) => { const pl = placeOf(f.path); add(f.path, `${base(f.path)} · ${pl ? placeName(pl) : parent(f.path)}`); });
  if (lib.folder) add(lib.folder, base(lib.folder));
  opts.push(['__pick', 'Other folder…']);
  $('lib-folder').innerHTML = opts.map(([p, l]) => `<option value="${esc(p)}" ${p === lib.folder ? 'selected' : ''}>${esc(l)}</option>`).join('');
}
$('lib-folder').onchange = async () => {
  let p = $('lib-folder').value;
  if (p === '__pick') {
    p = await chooseFolder(lib.folder, 'Choose a folder with photos to view');
    if (!p) { renderLibFolders(); return; }
  }
  loadLibrary(p);
};

async function loadLibrary(folder = lib.folder || state.dest) {
  if (!folder) {
    lib.items = []; renderLibFolders();
    showLibEmpty('Choose where your backup is on the <b>Backup</b> page first.');
    return;
  }
  if (lib.loading) return;
  lib.loading = true;
  if (folder !== lib.folder) { lib.phone = null; lib.phoneInfo = null; lib.sel.clear(); }
  lib.folder = folder;
  renderLibFolders();
  $('lib-count').textContent = 'Loading…';
  $('lib-sub').textContent = folder;
  try { lib.items = await invoke('list_media', { dir: folder }); }
  catch (err) { lib.items = []; showLibEmpty(esc(String(err)) + '<br>Back up your phone first, then the photos show here.'); lib.loading = false; return; }
  lib.loading = false;
  renderLib();
}
function showLibEmpty(html) {
  $('lib-grid').innerHTML = '';
  $('lib-empty').innerHTML = html;
  $('lib-empty').classList.remove('hidden');
  $('lib-count').textContent = '';
  $('lib-jump').innerHTML = '';
}

const monthKey = (t) => { const d = new Date(t * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const monthLabel = (k) => new Date(k + '-01T12:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const fmtDate = (t) => new Date(t * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmtDur = (s) => (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + String(Math.floor((s % 3600) / 60)).padStart(s >= 3600 ? 2 : 1, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');

let tileObs = null;
function renderLib() {
  const q = lib.q.trim().toLowerCase();
  lib.view = lib.items.filter((it) =>
    (lib.filter === 'all' || (lib.filter === 'edited' ? it.edited : it.kind === lib.filter)) && (!q || it.name.toLowerCase().includes(q)));
  const photos = lib.items.filter((i) => i.kind === 'photo').length;
  $('lib-count').textContent = lib.items.length
    ? `${n(lib.view.length)} shown · ${n(photos)} photos · ${n(lib.items.length - photos)} videos`
    : '';
  if (!lib.items.length) { showLibEmpty('No photos or videos in this folder yet.'); return; }
  if (!lib.view.length) { showLibEmpty('Nothing matches. Try another filter or search.'); return; }
  $('lib-empty').classList.add('hidden');
  const groups = [];
  lib.view.forEach((it, i) => {
    const k = monthKey(it.time);
    if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, start: i, list: [] });
    groups[groups.length - 1].list.push(i);
  });
  $('lib-jump').innerHTML = '<option value="">Jump to…</option>' + groups.map((g) => `<option value="${g.k}">${esc(monthLabel(g.k))} (${n(g.list.length)})</option>`).join('');
  const html = [];
  for (const g of groups) {
    html.push(`<section class="lib-month" id="m-${g.k}"><h3>${esc(monthLabel(g.k))}<span>${n(g.list.length)}</span><button class="m-sel" data-k="${g.k}">Select</button></h3><div class="lib-tiles">`);
    for (const i of g.list) {
      const it = lib.view[i];
      const ext = (it.name.split('.').pop() || '').toUpperCase();
      const k = keyOf(it.path), onp = lib.phone?.has(k);
      html.push(`<button class="lt${onp ? ' onphone' : ''}${lib.sel.has(k) ? ' sel' : ''}" data-i="${i}" title="${esc(it.name)}"><span class="ph">${esc(ext)}</span><span class="selmark"><svg><use href="#i-check"/></svg></span>${
        onp ? '<span class="badge b-phone" title="Also still on the phone"><svg><use href="#i-phone"/></svg></span>' : ''}${
        it.kind === 'video' ? '<span class="badge b-video"><svg><use href="#i-play"/></svg><span class="dur"></span></span>' : ''}${
        it.edited ? '<span class="badge b-edit">Edited</span>' : ''}</button>`);
    }
    html.push('</div></section>');
  }
  $('lib-grid').innerHTML = html.join('');
  updateMonthButtons();
  lib.tiles.clear();
  tileObs?.disconnect();
  tileObs = new IntersectionObserver(onTilesSeen, { rootMargin: '600px 0px' });
  $$('.lt', $('lib-grid')).forEach((el) => {
    const it = lib.view[el.dataset.i];
    lib.tiles.set(it.path, el);
    if (lib.thumbs.has(it.path)) paintTile(el, it.path); else tileObs.observe(el);
  });
}
let wantQueue = [], wantTimer = 0;
function onTilesSeen(entries) {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    tileObs.unobserve(e.target);
    const it = lib.view[e.target.dataset.i];
    if (it) wantQueue.push(it);
  }
  clearTimeout(wantTimer);
  wantTimer = setTimeout(askThumbs, 60);
}
function askThumbs() {
  const list = wantQueue.splice(0);
  if (!list.length) return;
  if (state.env?.viewer_ready) {
    invoke('thumbs', { paths: list.map((i) => i.path).reverse(), px: 360 }).catch((err) => log('Viewer: ' + err));
  } else {
    // without the viewer libraries: show the photos the window can open by itself
    for (const it of list) {
      if (it.kind === 'photo' && WEB_IMG.test(it.name)) { lib.thumbs.set(it.path, fileSrc(it.path)); paintTile(lib.tiles.get(it.path), it.path); }
      else if (it.kind === 'video') videoThumb(it);
      else lib.tiles.get(it.path)?.classList.add('noimg');
    }
  }
}
listen('thumb-event', (e) => {
  const m = e.payload;
  if (m.px > 1000) { lbPreview(m); return; }
  if (!m.thumb) {
    const it = lib.view.find((x) => x.path === m.path);
    if (it && it.kind === 'video') videoThumb(it); else lib.tiles.get(m.path)?.classList.add('noimg');
    return;
  }
  lib.thumbs.set(m.path, fileSrc(m.thumb));
  lib.meta.set(m.path, m);
  paintTile(lib.tiles.get(m.path), m.path);
  if (lib.lb >= 0) lbStrip();
});
// A frame from the video, taken by the window itself (no extra library needed).
const vq = []; let vBusy = false;
function videoThumb(it) { if (!vq.includes(it)) vq.push(it); if (!vBusy) nextVideoThumb(); }
function nextVideoThumb() {
  if (lib.lb >= 0 && lib.view[lib.lb]?.kind === 'video') { vBusy = false; return; }  // let the open video have the disk
  const it = vq.shift();
  if (!it) { vBusy = false; return; }
  vBusy = true;
  const v = document.createElement('video');
  v.muted = true; v.preload = 'metadata'; v.crossOrigin = 'anonymous';
  let done = false;
  const finish = (url) => {
    if (done) return; done = true;
    if (url) { lib.thumbs.set(it.path, url); lib.meta.set(it.path, { duration: v.duration || 0, w: v.videoWidth, h: v.videoHeight }); paintTile(lib.tiles.get(it.path), it.path); }
    else lib.tiles.get(it.path)?.classList.add('noimg');
    v.removeAttribute('src'); v.load();
    setTimeout(nextVideoThumb, 30);
  };
  v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 0) / 3); };
  v.onseeked = () => {
    try {
      const k = Math.min(1, 360 / Math.max(v.videoWidth, v.videoHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(v.videoWidth * k)); c.height = Math.max(1, Math.round(v.videoHeight * k));
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      finish(c.toDataURL('image/jpeg', 0.8));
    } catch { finish(null); }
  };
  v.onerror = () => finish(null);
  setTimeout(() => finish(null), 8000);
  v.src = fileSrc(it.path);
}
function paintTile(el, path) {
  if (!el || el.querySelector('img')) return;
  const img = new Image();
  img.alt = '';
  img.decoding = 'async';
  img.onload = () => el.classList.add('ready');
  img.onerror = () => { el.classList.add('noimg'); img.remove(); };
  img.src = lib.thumbs.get(path);
  el.prepend(img);
  const m = lib.meta.get(path);
  if (m?.duration) { const d = el.querySelector('.dur'); if (d) d.textContent = fmtDur(m.duration); }
}
$('lib-grid').onclick = (e) => {
  const m = e.target.closest('.m-sel');
  if (m) { selectMonth(m.dataset.k); return; }
  const t = e.target.closest('.lt');
  if (!t) return;
  if (lib.selecting) { if (!dragSel.moved) tapTile(t, e.shiftKey); return; }
  lbOpen(Number(t.dataset.i));
};
$$('#lib-filter button').forEach((b) => (b.onclick = () => {
  lib.filter = b.dataset.v;
  $$('#lib-filter button').forEach((x) => x.classList.toggle('on', x === b));
  renderLib();
}));
let searchT = 0;
$('lib-search').oninput = () => { clearTimeout(searchT); searchT = setTimeout(() => { lib.q = $('lib-search').value; renderLib(); }, 200); };
$('lib-jump').onchange = () => {
  const k = $('lib-jump').value; if (!k) return;
  $('m-' + k)?.scrollIntoView({ behavior: S.motion ? 'smooth' : 'auto', block: 'start' });
  $('lib-jump').value = '';
};
const setTile = () => { $('lib-grid').style.setProperty('--tile', $('lib-size').value + 'px'); localStorage.setItem('tile', $('lib-size').value); };
$('lib-size').value = localStorage.getItem('tile') || 150;
$('lib-size').oninput = setTile; setTile();

// ---------------------------------------------------------------- the big viewer
function lbOpen(i) {
  lib.lb = i;
  $('lb').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  lbShow();
}
function lbClose() {
  lbStop();
  $('lb-media').innerHTML = '';
  $('lb').classList.add('hidden');
  document.body.style.overflow = '';
  const el = lib.tiles.get(lib.view[lib.lb]?.path);
  lib.lb = -1;
  if (vq.length && !vBusy) nextVideoThumb();
  el?.focus({ preventScroll: false });
}
function lbGo(d) {
  const j = lib.lb + d;
  if (j < 0 || j >= lib.view.length) { if (lib.slide) lbStop(); return; }
  lib.lb = j; lbShow();
}
function lbShow() {
  const it = lib.view[lib.lb];
  if (!it) return;
  $('lb-name').textContent = it.name;
  $('lb-sub').textContent = `${fmtDate(it.time)} · ${fmtBytes(it.size)} · ${lib.lb + 1} of ${n(lib.view.length)}`;
  $('lb-prev').disabled = lib.lb === 0;
  $('lb-next').disabled = lib.lb === lib.view.length - 1;
  const box = $('lb-media');
  box.classList.remove('scroll');
  if (it.kind === 'video') {
    box.innerHTML = '';
    const v = document.createElement('video');
    v.controls = true; v.playsInline = true; v.preload = 'auto';
    if (lib.thumbs.has(it.path)) v.poster = lib.thumbs.get(it.path);
    // Start only when enough is loaded, from a fresh first frame. Starting at once made the sound run
    // ahead while the picture froze, until the user went back to the start.
    const spin = document.createElement('div'); spin.className = 'vload'; spin.innerHTML = '<i></i>';
    let started = false, ready = false;
    const begin = () => {
      if (started || !ready || lib.view[lib.lb] !== it) return;
      started = true; spin.remove();
      v.play().catch(() => {});
    };
    v.addEventListener('loadeddata', () => {
      v.addEventListener('seeked', () => {
        ready = true;
        if (v.readyState >= 4) begin();
        else { v.addEventListener('canplaythrough', begin, { once: true }); setTimeout(begin, 2500); }
      }, { once: true });
      v.currentTime = 0;
    }, { once: true });
    v.addEventListener('play', () => { started = true; spin.remove(); });
    v.addEventListener('waiting', () => { if (started && !spin.isConnected) box.append(spin); });
    v.addEventListener('playing', () => spin.remove());
    v.onerror = () => {
      box.innerHTML = `<div class="lb-msg"><svg><use href="#i-play"/></svg><b>This video can’t play inside the app.</b>
        <span>Open it in your video player instead.</span><button class="btn primary" id="lb-open2">Open in video player</button></div>`;
      $('lb-open2').onclick = () => openFile(it.path);
    };
    v.onended = () => { if (lib.slide) lbGo(1); };
    v.src = fileSrc(it.path);
    box.append(v, spin);
  } else {
    if (vq.length && !vBusy) setTimeout(nextVideoThumb, 50);
    const img = new Image();
    img.alt = it.name;
    if (lib.thumbs.has(it.path)) { img.src = lib.thumbs.get(it.path); img.className = 'blur'; }
    box.innerHTML = ''; box.append(img);
    img.onclick = () => { img.classList.toggle('zoomed'); box.classList.toggle('scroll', img.classList.contains('zoomed')); };
    if (WEB_IMG.test(it.name)) {
      const full = new Image();
      full.onload = () => { if (lib.view[lib.lb] === it) { img.src = full.src; img.classList.remove('blur'); } };
      full.onerror = () => askPreview(it);
      full.src = fileSrc(it.path);
    } else askPreview(it);
  }
  lbInfo(); lbStrip();
  // get the neighbours ready
  [lib.view[lib.lb + 1], lib.view[lib.lb - 1]].forEach((x) => {
    if (x && x.kind === 'photo' && WEB_IMG.test(x.name)) { const p = new Image(); p.src = fileSrc(x.path); }
  });
}
function askPreview(it) {
  if (!state.env?.viewer_ready) {
    if (!lib.thumbs.has(it.path)) $('lb-media').innerHTML = `<div class="lb-msg"><svg><use href="#i-image"/></svg><b>Turn on the photo viewer in Library to see this photo here.</b><button class="btn primary" id="lb-open2">Open with another app</button></div>`;
    $('lb-open2')?.addEventListener('click', () => openFile(it.path));
    return;
  }
  invoke('thumbs', { paths: [it.path], px: 2048 }).catch(() => {});
}
function lbPreview(m) {
  const it = lib.view[lib.lb];
  if (!it || it.path !== m.path) return;
  const img = $('lb-media').querySelector('img');
  if (m.thumb && img) {
    const full = new Image();
    full.onload = () => { img.src = full.src; img.classList.remove('blur'); };
    full.src = fileSrc(m.thumb);
  } else if (!m.thumb) {
    $('lb-media').innerHTML = `<div class="lb-msg"><svg><use href="#i-image"/></svg><b>This photo can’t be shown here.</b><button class="btn primary" id="lb-open2">Open with another app</button></div>`;
    $('lb-open2').onclick = () => openFile(it.path);
  }
  if (m.w) { lib.meta.set(m.path, { ...(lib.meta.get(m.path) || {}), w: m.w, h: m.h }); lbInfo(); }
}
function lbInfo() {
  const it = lib.view[lib.lb];
  if (!it || $('lb-info').classList.contains('hidden')) return;
  const m = lib.meta.get(it.path) || {};
  const rows = [
    ['Name', it.name], ['Date', fmtDate(it.time)], ['Size', fmtBytes(it.size)],
    m.w && ['Dimensions', `${m.w} × ${m.h}${m.w * m.h > 1e6 ? ` (${((m.w * m.h) / 1e6).toFixed(1)} MP)` : ''}`],
    m.duration && ['Length', fmtDur(m.duration)],
    ['Type', it.kind === 'video' ? 'Video' : it.edited ? 'Edited photo' : 'Photo'],
    ['Folder', parent(it.path)],
  ].filter(Boolean);
  $('lb-info').innerHTML = `<dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
}
function lbStrip() {
  const from = Math.max(0, lib.lb - 8), to = Math.min(lib.view.length, lib.lb + 9);
  const want = [];
  $('lb-strip').innerHTML = lib.view.slice(from, to).map((it, k) => {
    const i = from + k;
    const t = lib.thumbs.get(it.path);
    if (!t) want.push(it);
    return `<button data-i="${i}" class="${i === lib.lb ? 'on' : ''}" title="${esc(it.name)}">${t ? `<img src="${t}" alt="">` : ''}</button>`;
  }).join('');
  if (want.length && state.env?.viewer_ready) invoke('thumbs', { paths: want.map((x) => x.path), px: 360 }).catch(() => {});
}
$('lb-strip').onclick = (e) => { const b = e.target.closest('button'); if (b) { lib.lb = Number(b.dataset.i); lbShow(); } };
const openFile = (p) => invoke('open_folder', { path: p }).catch((err) => toast(String(err), 'bad'));
$('lb-prev').onclick = () => lbGo(-1);
$('lb-next').onclick = () => lbGo(1);
$('lb-close').onclick = lbClose;
$('lb-open').onclick = () => openFile(lib.view[lib.lb].path);
$('lb-folder').onclick = () => openFile(parent(lib.view[lib.lb].path));
$('lb-info-btn').onclick = () => { $('lb-info').classList.toggle('hidden'); $('lb-info-btn').classList.toggle('on'); lbInfo(); };
function lbStop() { clearInterval(lib.slide); lib.slide = 0; $('lb-play').classList.remove('on'); $('lb-stage').querySelector('.lb-play-bar')?.remove(); }
function lbBar() {
  $('lb-stage').querySelector('.lb-play-bar')?.remove();
  const bar = document.createElement('i'); bar.className = 'lb-play-bar'; bar.style.animationDuration = '4s';
  $('lb-stage').append(bar);
}
$('lb-play').onclick = () => {
  if (lib.slide) { lbStop(); return; }
  $('lb-play').classList.add('on');
  lbBar();
  lib.slide = setInterval(() => {
    if (lib.view[lib.lb]?.kind === 'video' && !$('lb-media').querySelector('video')?.ended) return;
    lbGo(1); if (lib.slide) lbBar();
  }, 4000);
};
// swipe on touch screens
let touchX = null;
$('lb-stage').addEventListener('touchstart', (e) => (touchX = e.touches[0].clientX), { passive: true });
$('lb-stage').addEventListener('touchend', (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX; touchX = null;
  if (Math.abs(dx) > 50) lbGo(dx < 0 ? 1 : -1);
});
document.addEventListener('keydown', (e) => {
  if (lib.lb < 0) return;
  const k = e.key;
  if (k === 'Escape') lbClose();
  else if (k === 'ArrowRight') lbGo(1);
  else if (k === 'ArrowLeft') lbGo(-1);
  else if (k === 'Home') { lib.lb = 0; lbShow(); }
  else if (k === 'End') { lib.lb = lib.view.length - 1; lbShow(); }
  else if (k === 'i' || k === 'I') $('lb-info-btn').click();
  else if (k === 's' || k === 'S') $('lb-play').click();
  else return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);

// ================================================================ library: select, free up space on the phone
// Only phone files whose backup copy is complete can be deleted; the engine checks each one again,
// reads its backup copy back, and only then deletes the phone copy. The backup itself is never touched.
const isIphone = () => S.source !== 'android';
const dragSel = { on: false, moved: false, to: true, start: -1, seen: new Set() };

function setSelecting(on) {
  lib.selecting = on;
  document.body.classList.toggle('selecting', on);
  $('lib-grid').classList.toggle('selecting', on);
  $('sel-bar').classList.toggle('show', on);
  $('btn-select').classList.toggle('on', on);
  $('btn-select').lastChild.textContent = on ? 'Cancel' : 'Select';
  if (!on) { lib.sel.clear(); $$('.lt.sel', $('lib-grid')).forEach((el) => el.classList.remove('sel')); }
  else if (!phoneReady() && !lib.checking) checkPhone();
  updateSelBar();
}
function phoneReady() { return !!(lib.phone && lib.phoneFor === S.source + '|' + lib.folder); }
async function checkPhone() {
  if (!lib.folder) return;
  lib.checking = true; lib.phoneErr = ''; lib.checkText = ''; updateSelBar();
  try {
    if (!phoneOk()) {
      const d = engineFor() ? await invoke('device_info').catch(() => null) : null;
      if (!d?.connected || !d?.paired) throw new Error(`Connect and unlock your ${PH()} to see which photos are still on it.`);
    }
    const m = await invoke('phone_delete', { backup: lib.folder, only: null });
    if (m.event !== 'delete_plan') throw new Error(m.message || 'The phone could not be checked.');
    lib.phone = new Map(m.safe.map((x) => [keyOf(x.b), x]));
    lib.phoneInfo = m; lib.phoneFor = S.source + '|' + lib.folder;
    markPhoneTiles();
  } catch (err) { lib.phone = null; lib.phoneErr = String(err.message || err); }
  lib.checking = false;
  updateSelBar();
}
function markPhoneTiles() {
  $('lib-grid').classList.toggle('checked', !!lib.phone);
  for (const [path, el] of lib.tiles) {
    const on = !!lib.phone?.has(keyOf(path));
    el.classList.toggle('onphone', on);
    const b = el.querySelector('.b-phone');
    if (on && !b) el.insertAdjacentHTML('beforeend', '<span class="badge b-phone" title="Also still on the phone"><svg><use href="#i-phone"/></svg></span>');
    if (!on && b && !el.classList.contains('freed')) b.remove();
  }
  updateMonthButtons();
}
function setSel(el, on) {
  const it = lib.view[el.dataset.i]; if (!it) return false;
  const k = keyOf(it.path);
  if (on && lib.phone && !lib.phone.has(k)) return false;  // not on the phone: nothing to delete
  if (on) lib.sel.add(k); else lib.sel.delete(k);
  el.classList.toggle('sel', on);
  return true;
}
function tapTile(el, shift) {
  const i = Number(el.dataset.i);
  if (shift && lib.lastTap >= 0) {
    const [a, b] = [Math.min(i, lib.lastTap), Math.max(i, lib.lastTap)];
    for (let j = a; j <= b; j++) { const t = lib.tiles.get(lib.view[j].path); if (t) setSel(t, true); }
  } else {
    const it = lib.view[i];
    const want = !lib.sel.has(keyOf(it.path));
    if (!setSel(el, want)) { el.classList.remove('nope'); void el.offsetWidth; el.classList.add('nope'); toast('This one is not on the phone (or its backup copy does not match), so there is nothing to delete.'); }
  }
  lib.lastTap = i;
  updateSelBar(true);
}
function selectMonth(k) {
  const els = $$('.lt', $('m-' + k));
  const allOn = els.every((el) => el.classList.contains('sel') || (lib.phone && !lib.phone.has(keyOf(lib.view[el.dataset.i].path))));
  els.forEach((el) => setSel(el, !allOn));
  updateSelBar(true);
}
function updateMonthButtons() {
  $$('.lib-month').forEach((sec) => {
    const b = sec.querySelector('.m-sel'); if (!b) return;
    const els = $$('.lt', sec);
    const pick = els.filter((el) => !lib.phone || lib.phone.has(keyOf(lib.view[el.dataset.i].path)));
    b.textContent = pick.length && pick.every((el) => el.classList.contains('sel')) ? 'Deselect' : 'Select';
    b.disabled = !pick.length;
  });
}
function selStats(keys) {
  const byKey = new Map(lib.items.map((it) => [keyOf(it.path), it]));
  let photos = 0, videos = 0, bytes = 0;
  for (const k of keys) { const it = byKey.get(k); if (!it) continue; it.kind === 'video' ? videos++ : photos++; bytes += it.size; }
  return { photos, videos, bytes, byKey };
}
function updateSelBar(bump) {
  if (!lib.selecting) return;
  const nSel = lib.sel.size;
  const c = $('sel-count');
  c.textContent = nSel ? `${n(nSel)} selected · ${fmtBytes(selStats(lib.sel).bytes)}` : 'Tap photos to select them';
  if (bump) { c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump'); }
  const info = lib.phoneInfo;
  $('sel-sub').textContent = lib.checking ? (lib.checkText || `Checking which photos are still on the ${PH()}…`)
    : lib.phoneErr ? lib.phoneErr
    : phoneReady() ? `${n(lib.phone.size)} in this backup are still on the ${PH()} (${fmtBytes(info.safe_bytes)}). Drag across photos or use Shift to select many.`
    : 'Drag across photos or use Shift to select many.';
  $('sel-phone').disabled = !phoneReady() || !lib.phone.size;
  $('sel-clear').disabled = !nSel;
  const del = $('sel-delete');
  del.disabled = !nSel || !phoneReady();
  del.querySelector('span').textContent = isIphone() ? 'How to delete on iPhone' : nSel ? `Delete ${n(nSel)} from phone` : 'Delete from phone';
  updateMonthButtons();
}
$('btn-select').onclick = () => setSelecting(!lib.selecting);
$('sel-done').onclick = () => setSelecting(false);
$('sel-clear').onclick = () => { lib.sel.clear(); $$('.lt.sel', $('lib-grid')).forEach((el) => el.classList.remove('sel')); updateSelBar(true); };
$('sel-phone').onclick = () => {
  if (!phoneReady()) return;
  for (const k of lib.phone.keys()) lib.sel.add(k);
  for (const [path, el] of lib.tiles) if (lib.sel.has(keyOf(path))) el.classList.add('sel');
  updateSelBar(true);
};
$('btn-free').onclick = async () => {
  if (!lib.selecting) setSelecting(true);
  if (!phoneReady()) await checkPhone();
  if (!phoneReady()) { if (lib.phoneErr) toast(lib.phoneErr, 'bad', 6000); return; }
  if (!lib.phone.size) { openDel('none'); return; }
  $('sel-phone').click();
  openDel();
};
$('sel-delete').onclick = () => openDel();

// drag across tiles to select many, like on a phone
$('lib-grid').addEventListener('pointerdown', (e) => {
  const t = e.target.closest('.lt');
  dragSel.moved = false;
  if (!lib.selecting || !t || e.button !== 0) return;
  dragSel.on = true; dragSel.start = Number(t.dataset.i); dragSel.seen = new Set([t]);
  dragSel.to = !lib.sel.has(keyOf(lib.view[t.dataset.i].path));
});
addEventListener('pointermove', (e) => {
  if (!dragSel.on) return;
  const t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.lt');
  if (!t || dragSel.seen.has(t)) return;
  if (!dragSel.moved) { dragSel.moved = true; setSel(lib.tiles.get(lib.view[dragSel.start].path), dragSel.to); }
  dragSel.seen.add(t);
  setSel(t, dragSel.to);
  updateSelBar();
});
addEventListener('pointerup', () => { if (dragSel.on && dragSel.moved) updateSelBar(true); dragSel.on = false; setTimeout(() => (dragSel.moved = false), 0); });
document.addEventListener('keydown', (e) => {
  if (!lib.selecting || lib.lb >= 0 || !$('del-dlg').classList.contains('hidden')) return;
  if (e.key === 'Escape') { setSelecting(false); e.preventDefault(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) {
    for (const [, el] of lib.tiles) setSel(el, true);
    updateSelBar(true); e.preventDefault();
  }
});

// ---------------------------------------------------------------- the delete dialog
let delRun = null;
function closeDel() { if (delRun?.busy) return; $('del-dlg').classList.add('hidden'); delRun = null; }
$('del-cancel').onclick = () => { if (delRun?.busy) { invoke('stop_copy').catch(() => {}); $('del-cancel').disabled = true; $('del-cancel').textContent = 'Stopping…'; } else closeDel(); };
$('del-dlg').onclick = (e) => { if (e.target === $('del-dlg')) closeDel(); };
$('del-ok').onchange = () => { $('del-go').disabled = !$('del-ok').checked; };

function delDialog({ icon = '', title, text, stats = '', warn = '', warnInfo = false, list = null, confirm = false, go = '', cancel = 'Cancel' }) {
  $('del-ico').className = 'dlg-ico ' + icon;
  $('del-ico').innerHTML = `<svg><use href="#${icon === 'ok' ? 'i-check' : icon === 'info' ? 'i-phone' : 'i-trash'}"/></svg>`;
  $('del-title').textContent = title;
  $('del-text').innerHTML = text;
  $('del-stats').innerHTML = stats;
  $('del-warn').innerHTML = warn; $('del-warn').classList.toggle('info', warnInfo);
  $('del-list-box').classList.toggle('hidden', !list);
  if (list) {
    $('del-list-sum').textContent = `See the ${n(list.length)} file names`;
    $('del-list').innerHTML = list.slice(0, 3000).map((x) => `<li>${esc(x)}</li>`).join('') + (list.length > 3000 ? `<li>… and ${n(list.length - 3000)} more</li>` : '');
    $('del-list-box').open = false;
  }
  $('del-ok-row').classList.toggle('hidden', !confirm);
  $('del-ok').checked = false;
  $('del-prog').classList.add('hidden');
  $('del-go').classList.toggle('hidden', !go);
  $('del-go').textContent = go; $('del-go').disabled = confirm;
  $('del-cancel').textContent = cancel; $('del-cancel').disabled = false;
  $('del-dlg').classList.remove('hidden');
}
function openDel(kind) {
  const info = lib.phoneInfo || {};
  const dev = info.device || PH();
  if (kind === 'none' || (phoneReady() && !lib.phone.size)) {
    delDialog({ icon: 'ok', title: 'Nothing to free up', cancel: 'Close',
      text: `None of the photos in this backup are still on <b>${esc(dev)}</b>.` + (info.not_backed ? ` ${n(info.not_backed)} files on the phone are not in this backup yet: back them up first.` : '') });
    return;
  }
  if (isIphone()) { iphoneHelp(); return; }
  const keys = [...lib.sel].filter((k) => lib.phone.has(k));
  if (!keys.length) return;
  const st = selStats(keys);
  const notOn = lib.sel.size - keys.length;
  delDialog({
    title: `Delete ${n(keys.length)} ${keys.length === 1 ? 'item' : 'items'} from ${dev}?`,
    text: `They stay in your backup in <b>${esc(base(lib.folder))}</b>. Before deleting each one, the app reads its backup copy back to make sure it is complete. Anything it is not sure about stays on the phone.`,
    stats: `<span><b>${n(st.photos)}</b> photos</span><span><b>${n(st.videos)}</b> videos</span><span>Frees <b>${fmtBytes(st.bytes)}</b></span>`,
    warn: `This deletes them from the phone for good. Files deleted over the cable do not go to the phone’s “Recently deleted”.${notOn ? `<br>${n(notOn)} selected items are not on the phone and are left alone.` : ''}`,
    list: keys.map((k) => st.byKey.get(k)?.name || k),
    confirm: true, go: `Delete ${n(keys.length)} from phone`,
  });
  $('del-go').onclick = () => runDelete(keys.map((k) => lib.phone.get(k).b));
}
function iphoneHelp() {
  const i = lib.phoneInfo || {};
  const all = !i.not_backed;
  const until = i.last ? new Date(i.last + 'T12:00').toLocaleDateString(undefined, { dateStyle: 'long' }) : '';
  delDialog({
    icon: 'info', title: 'Free up space on your iPhone', cancel: 'Close',
    text: `<b>${n(i.safe.length)}</b> photos and videos on your iPhone (${fmtBytes(i.safe_bytes)}) are safely in this backup` +
      (i.first ? `, taken from ${esc(new Date(i.first + 'T12:00').toLocaleDateString(undefined, { dateStyle: 'long' }))} to ${esc(until)}.` : '.') +
      (all ? ' Everything on the iPhone is backed up.' : ` <b>${n(i.not_backed)}</b> are not backed up yet (${fmtBytes(i.not_backed_bytes)}): back them up first.`),
    warn: `Apple only lets the iPhone itself delete photos properly. Deleting them over the cable would leave blank, broken photos in the Photos app, so this app doesn’t do it.
      <ul class="steps"><li>On the iPhone open <b>Photos</b>, tap <b>Select</b>, and slide your finger across the photos${all ? '' : ` up to ${esc(until)}`}.</li>
      <li>Tap the <b>bin</b>, then empty <b>Recently Deleted</b> (under Utilities) to get the space back.</li>
      <li>If <b>iCloud Photos</b> is on, this also deletes them from iCloud and your other devices.</li></ul>`,
    warnInfo: true,
  });
}
async function runDelete(paths) {
  delRun = { busy: true, n: paths.length, done: 0, skipped: [], bytes: 0 };
  $('del-ok-row').classList.add('hidden');
  $('del-go').classList.add('hidden');
  $('del-prog').classList.remove('hidden');
  $('del-bar').style.width = '0';
  $('del-prog-text').textContent = `Checking the ${PH()}…`;
  $('del-cancel').textContent = 'Stop';
  log(`Deleting ${n(paths.length)} files from the phone (backed up in ${lib.folder})`);
  let res = null, err = null;
  try { res = await invoke('phone_delete', { backup: lib.folder, only: paths }); } catch (e) { err = String(e); }
  delRun.busy = false;
  const d = delRun;
  log(`Deleted ${n(d.done)} files from the phone (${fmtBytes(d.bytes)} freed)` + (d.skipped.length ? `, kept ${n(d.skipped.length)}` : ''));
  lib.sel.clear(); $$('.lt.sel', $('lib-grid')).forEach((el) => el.classList.remove('sel'));
  updateSelBar();
  const stopped = res?.event === 'stopped';
  const failed = err || (res?.event === 'error' ? res.message : '');
  delDialog({
    icon: failed ? '' : 'ok',
    title: failed ? 'Stopped' : stopped ? 'Stopped' : `Freed ${fmtBytes(d.bytes)} on the phone`,
    text: (failed ? esc(failed) + '<br>' : '') + `${n(d.done)} of ${n(d.n)} deleted from the phone. They are all still in your backup.`,
    warn: d.skipped.length ? `${n(d.skipped.length)} kept on the phone:<br>` + d.skipped.slice(0, 6).map((x) => `• ${esc(base(x.b))}: ${esc(x.reason)}`).join('<br>') : '',
    cancel: 'Close',
  });
  if (d.done) toast(`Freed ${fmtBytes(d.bytes)} on the phone`, 'ok');
}
listen('delete-event', (e) => {
  const m = e.payload;
  if (m.event === 'scan' && lib.checking) { lib.checkText = `Checking the ${PH()}… ${n(m.files)} files`; updateSelBar(); }
  if (!delRun) return;
  if (m.event === 'scan') $('del-prog-text').textContent = `Checking the ${PH()}… ${n(m.files)} files`;
  else if (m.event === 'delete_start') $('del-prog-text').textContent = `Deleting 0 of ${n(m.files)}…`;
  else if (m.event === 'deleted' || m.event === 'delete_skip') {
    if (m.event === 'deleted') {
      delRun.done++; delRun.bytes = m.bytes;
      const k = keyOf(m.b);
      lib.phone?.delete(k);
      for (const [path, el] of lib.tiles) if (keyOf(path) === k) { el.classList.remove('onphone', 'sel'); el.classList.add('freed'); setTimeout(() => { el.querySelector('.b-phone')?.remove(); el.classList.remove('freed'); }, 1300); }
    } else delRun.skipped.push(m);
    $('del-bar').style.width = (100 * m.i / m.n).toFixed(1) + '%';
    $('del-prog-text').textContent = `Deleting ${n(m.i)} of ${n(m.n)}… ${fmtBytes(delRun.bytes)} freed`;
  }
});

// ================================================================ library: phone summary
let metric = 'files';
$('btn-scan').onclick = async () => {
  state.scanning = true; updateUi();
  $('btn-scan').classList.add('spin');
  $('media-status').textContent = `Reading the list of files on the ${PH()}…`;
  try {
    const r = await invoke('media_summary', { opts: engineOpts() });
    if (r.event === 'error') throw r.message;
    state.media = r;
    renderMedia();
    $('media-status').textContent = `Scanned ${now()}.`;
    log(`Scanned the ${PH()}: ${n(r.files)} files, ${gb(r.bytes)}`);
  } catch (err) { $('media-status').textContent = String(err); toast('Scan failed', 'bad'); }
  $('btn-scan').classList.remove('spin');
  state.scanning = false; updateUi();
};
listen('media-event', (e) => {
  const m = e.payload;
  if (m.event === 'log' && m.text) log(m.text);
  if (m.event === 'scan') $('media-status').textContent = `Reading the list of files on the ${PH()}… ${n(m.files)} files`;
});
$$('#media-metric button').forEach((b) => (b.onclick = () => {
  metric = b.dataset.v;
  $$('#media-metric button').forEach((x) => x.classList.toggle('on', x === b));
  renderMedia();
}));
function table(head, rows, numCols = []) {
  return `<div class="tbl-scroll"><table><thead><tr>${head.map((h, i) => `<th class="${numCols.includes(i) ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${r.map((c, i) => `<td class="${numCols.includes(i) ? 'num' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const tile = (k, v, s = '', i = 0) => `<div class="tile" style="animation-delay:${i * 60}ms"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`;
function renderMedia() {
  const r = state.media;
  if (!r) return;
  $('media-empty').classList.add('hidden');
  $('media-body').classList.remove('hidden');
  const k = (name) => r.kinds[name] || { files: 0, bytes: 0 };
  $('media-tiles').innerHTML = [
    tile('Everything', n(r.files), fmtBytes(r.bytes), 0),
    tile('Photos', n(k('photo').files), fmtBytes(k('photo').bytes), 1),
    tile('Videos', n(k('video').files), fmtBytes(k('video').bytes), 2),
    tile('Edited', n(k('edited').files), fmtBytes(k('edited').bytes), 3),
    tile('Dates', r.first ? r.first.slice(0, 7) : '–', r.last ? 'until ' + r.last : '', 4),
  ].join('');
  const months = r.months;
  const max = Math.max(1, ...months.map((m) => m[metric]));
  $('chart-months').innerHTML = months.map((m, i) =>
    `<div class="col" data-tip="${esc(m.key)}: ${n(m.files)} files, ${fmtBytes(m.bytes)}"><i style="--n:${i};height:${((100 * m[metric]) / max).toFixed(1)}%"></i></div>`).join('');
  const step = Math.ceil(months.length / 12);
  $('chart-x').innerHTML = months.map((m, i) => `<span>${i % step === 0 ? esc(m.key) : ''}</span>`).join('');
  $('chart-months').setAttribute('aria-label', `${metric === 'files' ? 'Files' : 'Size'} per month, ${months.length} months`);
  $('tbl-months').innerHTML = table(['Month', 'Files', 'Size'], months.map((m) => [m.key, n(m.files), fmtBytes(m.bytes)]), [1, 2]);
  $('tbl-years').innerHTML = table(['Year', 'Files', 'Size'], r.years.map((y) => [y.key, n(y.files), fmtBytes(y.bytes)]), [1, 2]);
  $('tbl-exts').innerHTML = table(['Type', 'Files', 'Size'], r.exts.map((y) => [y.key, n(y.files), fmtBytes(y.bytes)]), [1, 2]);
  $('tbl-largest').innerHTML = table(['Name', 'Date', 'Size'], r.largest.map((f) => [f.name, f.date, fmtBytes(f.bytes)]), [2]);
}
document.addEventListener('mousemove', (e) => {
  const col = e.target.closest?.('[data-tip]');
  const tip = $('tip');
  if (!col) { tip.classList.add('hidden'); return; }
  tip.textContent = col.dataset.tip;
  tip.classList.remove('hidden');
  tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 12) + 'px';
  tip.style.top = e.clientY - 36 + 'px';
});
$('btn-media-csv').onclick = () => {
  const r = state.media; if (!r) return;
  const rows = [['Group', 'Key', 'Files', 'Bytes']];
  Object.entries(r.kinds).forEach(([k, v]) => rows.push(['Type', k, v.files, v.bytes]));
  r.years.forEach((y) => rows.push(['Year', y.key, y.files, y.bytes]));
  r.months.forEach((y) => rows.push(['Month', y.key, y.files, y.bytes]));
  r.exts.forEach((y) => rows.push(['Extension', y.key, y.files, y.bytes]));
  r.largest.forEach((f) => rows.push(['Largest', `${f.name} (${f.date})`, 1, f.bytes]));
  saveAs((S.source + '-media-summary.csv'), toCsv(rows), 'csv', 'CSV');
};
$('btn-media-json').onclick = () => state.media && saveAs((S.source + '-media-summary.json'), JSON.stringify(state.media, null, 2), 'json', 'JSON');

// ================================================================ settings
function syncSettings() {
  $$('[data-set]').forEach((el) => {
    const v = S[el.dataset.set];
    if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
  });
  $$('[data-type]').forEach((el) => (el.checked = !!S.types[el.dataset.type]));
  $('set-report-dir').textContent = S.reportDir;
  $('dest-show').textContent = state.dest;
  applyLook();
  updateUi();
}
$$('[data-set]').forEach((el) => (el.onchange = () => {
  const k = el.dataset.set;
  const before = S.layout;
  S[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Math.max(1, Math.min(500, Number(el.value) || 10)) : el.value;
  save(); syncSettings();
  if (k === 'layout' && before !== S.layout && state.destInfo?.files) {
    toast('Note: files already saved in the old folder style will be copied again in the new style.', '', 6000);
  }
  if (['layout', 'edited'].includes(k)) { state.compareKey = ''; maybeCompare(); }
  if (k === 'androidMode') setAndroidMode(S.androidMode);
}));
$$('[data-type]').forEach((el) => (el.onchange = () => { S.types[el.dataset.type] = el.checked; save(); syncSettings(); state.compareKey = ''; maybeCompare(); }));
$('swatches').innerHTML = Object.entries(ACCENTS).map(([k, c]) => `<button data-v="${k}" style="background:linear-gradient(135deg,${c[0]},${c[1]})" title="${k}" aria-label="${k}"></button>`).join('');
$$('#swatches button').forEach((b) => (b.onclick = () => { S.accent = b.dataset.v; save(); applyLook(); }));
$$('#theme-seg button').forEach((b) => (b.onclick = () => { S.theme = b.dataset.v; save(); syncSettings(); }));
$('btn-set-report-dir').onclick = async () => {
  const p = await T.dialog.open({ directory: true, defaultPath: S.reportDir || undefined, title: 'Where to save reports' });
  if (p) { S.reportDir = p; save(); syncSettings(); }
};
$('btn-set-export').onclick = () => saveAs('iphone-backup-settings.json', JSON.stringify(S, null, 2), 'json', 'JSON');
$('btn-set-import').onclick = () => {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    try {
      const data = JSON.parse(await inp.files[0].text());
      S = { ...DEFAULTS, ...data, types: { ...DEFAULTS.types, ...(data.types || {}) } };
      if (!ACCENTS[S.accent]) S.accent = 'blue';
      save(); syncSettings(); toast('Settings imported', 'ok');
    } catch { toast('That file is not a settings file.', 'bad'); }
  };
  inp.click();
};
$('btn-set-reset').onclick = async () => {
  if (!(await askBox('Reset all settings to the defaults?'))) return;
  const dir = await invoke('default_report_dir');
  S = { ...DEFAULTS, types: { ...DEFAULTS.types }, reportDir: dir };
  save(); syncSettings(); toast('Settings reset', 'ok');
};

// ================================================================ start
(async () => {
  if (!S.reportDir) { S.reportDir = await invoke('default_report_dir'); save(); }
  await invoke('set_source', { kind: S.source, mode: S.androidMode }).catch(() => {});
  renderSwitch();
  syncSettings();
  renderHistory();
  go('backup');
  setHero('idle');
  setPct(0, '');
  log('App started');
  const ready = await checkEnv();
  await refreshDrives();
  refreshDestInfo();
  if (ready) await refreshDevice();
  setInterval(refreshDevice, 4000);
  setInterval(() => { if (!state.copying) refreshDrives(); }, 6000);
})();
