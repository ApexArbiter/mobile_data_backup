// Setup window logic.
'use strict';
const T = window.__TAURI__;
const invoke = T.core.invoke;
const win = T.window.getCurrentWindow();
const $ = (id) => document.getElementById(id);
let info = null, mode = 'install';

// twinkling stars
$('stars').innerHTML = Array.from({ length: 40 }, () =>
  `<i style="left:${Math.random() * 100}%;top:${Math.random() * 100}%;--d:${3 + Math.random() * 5}s;--w:${-Math.random() * 8}s"></i>`).join('');

$('w-min').onclick = () => win.minimize();
$('w-close').onclick = () => { if (!working) win.close(); };
$('btn-quit').onclick = () => win.close();

const ORDER = ['welcome', 'work', 'done'];
function show(name) {
  const idx = ORDER.indexOf(name);
  document.querySelectorAll('.step').forEach((s) => {
    const i = ORDER.indexOf(s.dataset.step);
    s.classList.toggle('on', s.dataset.step === name);
    s.classList.toggle('left', i >= 0 && idx >= 0 && i < idx);
  });
  document.querySelectorAll('#dots i').forEach((d, i) => d.classList.toggle('on', i === Math.max(0, idx === -1 ? 1 : idx)));
}

function setProgress(pct, text) {
  $('pbar').style.width = pct + '%';
  $('pct').textContent = Math.round(pct) + '%';
  if (text && $('work-text').textContent !== text) {
    const el = $('work-text');
    el.textContent = text;
    el.classList.remove('swap'); void el.offsetWidth; el.classList.add('swap');
  }
}
T.event.listen('step', (e) => { shown = Math.max(shown, e.payload.pct); setProgress(shown, e.payload.text); });

// slow creep so the bar never looks stuck while waiting for the system
let shown = 0, creep = null, working = false;
function startCreep() {
  clearInterval(creep);
  creep = setInterval(() => { if (shown < 88) { shown += (88 - shown) * 0.02; setProgress(shown); } }, 400);
}

async function run(kind) {
  mode = kind;
  working = true;
  shown = 0;
  $('work-title').textContent = kind === 'remove' ? 'Removing' : info.installed != null ? 'Updating' : 'Installing';
  setProgress(0, 'Preparing…');
  show('work');
  startCreep();
  try {
    await invoke(kind === 'remove' ? 'uninstall' : 'install');
    clearInterval(creep);
    setProgress(100, 'Done');
    await new Promise((r) => setTimeout(r, 500));
    if (kind === 'remove') {
      $('done-title').textContent = 'Removed';
      $('done-text').textContent = 'The app was removed. Your photos and backups were not touched.';
      $('launch-row').classList.add('hidden');
    } else {
      $('done-title').textContent = 'All set!';
      $('done-text').textContent = info.os === 'windows'
        ? 'Android & iPhone Backup is installed. You can find it in the Start menu.'
        : 'Android & iPhone Backup is installed. You can find it in your app menu.';
      $('launch-row').classList.remove('hidden');
      confetti();
    }
    show('done');
  } catch (err) {
    clearInterval(creep);
    $('err-text').textContent = String(err);
    show('error');
  }
  working = false;
}

$('btn-install').onclick = () => run('install');
$('btn-retry').onclick = () => run(mode);
$('btn-remove').onclick = () => {
  $('btn-remove').textContent = 'Click again to remove';
  $('btn-remove').onclick = () => run('remove');
};
$('btn-open-now').onclick = async () => { try { await invoke('launch'); win.close(); } catch (e) { $('fine').textContent = String(e); } };
$('btn-finish').onclick = async () => {
  if (mode !== 'remove' && $('launch').checked) { try { await invoke('launch'); } catch { /* opened from the menu instead */ } }
  win.close();
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.querySelector('.step.on .btn.primary')?.click();
  if (e.key === 'Escape' && !working) win.close();
});

// confetti burst
function confetti() {
  const c = $('confetti'), ctx = c.getContext('2d');
  c.width = c.offsetWidth * devicePixelRatio; c.height = c.offsetHeight * devicePixelRatio;
  ctx.scale(devicePixelRatio, devicePixelRatio);
  const colors = ['#6b8cff', '#a66bff', '#ff6bc1', '#3ddc84', '#ffd36b'];
  const w = c.offsetWidth, h = c.offsetHeight;
  const ps = Array.from({ length: 140 }, () => ({
    x: w / 2, y: h * 0.32, vx: (Math.random() - .5) * 13, vy: -Math.random() * 11 - 3,
    s: 4 + Math.random() * 5, r: Math.random() * 6, vr: (Math.random() - .5) * .3, c: colors[(Math.random() * colors.length) | 0],
  }));
  let t = 0;
  (function frame() {
    ctx.clearRect(0, 0, w, h);
    ps.forEach((p) => {
      p.vy += .32; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.globalAlpha = Math.max(0, 1 - t / 150);
      ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      ctx.restore();
    });
    if (++t < 150) requestAnimationFrame(frame); else ctx.clearRect(0, 0, w, h);
  })();
}

(async () => {
  info = await invoke('info');
  $('kicker').textContent = 'Version ' + info.version;
  const fine = info.os === 'windows'
    ? `Installs just for you · no admin needed · ${info.size_mb.toFixed(0)} MB`
    : `Your password is asked once · also installs the phone drivers if needed`;
  $('fine').textContent = fine;
  if (!info.payload_ok) {
    $('btn-install').disabled = true;
    $('fine').textContent = 'This setup was built without the app inside, so it cannot install.';
  } else if (info.installed != null) {
    const same = info.installed && info.installed.split('-')[0] === info.version;
    $('btn-install').textContent = same ? 'Repair' : 'Update';
    $('btn-open-now').classList.remove('hidden');
    $('btn-remove').classList.remove('hidden');
    $('fine').textContent = (info.installed ? `Version ${info.installed} is installed. ` : 'Already installed. ') + fine;
  }
})();
