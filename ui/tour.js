// Welcome tour: shown once for new users, and again from the ? button.
'use strict';
(() => {
  const art = {
    hello: '<div class="a-dev"><svg><use href="#i-phone"/></svg></div><div class="a-path"><i></i><i></i><i></i></div><div class="a-dev"><svg><use href="#i-drive"/></svg></div>',
    done: '<div class="a-done"><svg><use href="#i-check"/></svg></div>',
  };
  const STEPS = [
    { art: 'hello', title: 'Welcome to Android & iPhone Backup', text: 'Copy every photo and video from your iPhone or Android phone to a drive or this computer, over the cable. Here is a short tour.' },
    { el: '#src-switch', title: 'iPhone or Android', text: 'Pick the kind of phone you have. Each one keeps its own backup folder, so they never mix.' },
    { el: '#card-phone', title: 'Your phone', text: 'Plug in the phone and unlock it. iPhone: press Trust, then tap Trust on the phone. Android: choose “File transfer” on the phone. No settings to change.' },
    { el: '#card-dest', title: 'Where to save', text: 'Pick a USB drive or This computer, then choose the exact folder with “Choose folder…”. Backups you made before are found automatically, so nothing is copied twice.' },
    { el: '#card-compare', title: 'Phone vs backup', text: 'See what is already saved and what is new. The app compares by name, size and date.' },
    { el: '#hero', title: 'Back up', text: 'Press the big button. You see the files, size, speed and time left. You can stop at any time and continue later.' },
    { el: '.tabs', title: 'Library and History', text: 'Library shows your backed-up photos and videos: browse by month, search, and open them full screen. History lists every backup and check.' },
    { el: '#btn-settings', title: 'Settings and help', text: 'Choose light or dark, colours, what to copy and how folders are sorted. Answers to common questions are here too.' },
    { art: 'done', title: 'You are ready!', text: 'Nothing is ever deleted from your phone or your drive. You can take this tour again from the ? button.', last: true },
  ];
  const el = (id) => document.getElementById(id);
  const tour = el('tour'), hole = el('tour-hole'), card = el('tour-card');
  let i = 0, open = false;

  function place() {
    const st = STEPS[i];
    const target = st.el && document.querySelector(st.el);
    const vw = innerWidth, vh = innerHeight, m = 16;
    tour.classList.toggle('center', !target);
    if (!target) {
      hole.style.cssText = `left:${vw / 2}px;top:${vh / 2}px;width:0;height:0`;
      card.style.left = (vw - card.offsetWidth) / 2 + 'px';
      card.style.top = Math.max(m, (vh - card.offsetHeight) / 2) + 'px';
      return;
    }
    const r = target.getBoundingClientRect(), pad = 8;
    const h = { x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 };
    hole.style.cssText = `left:${h.x}px;top:${h.y}px;width:${h.w}px;height:${h.h}px`;
    const cw = card.offsetWidth, ch = card.offsetHeight;
    let x, y;
    if (h.x + h.w + m + cw < vw) { x = h.x + h.w + m; y = h.y; }            // right
    else if (h.x - m - cw > 0) { x = h.x - m - cw; y = h.y; }               // left
    else if (h.y + h.h + m + ch < vh) { x = h.x; y = h.y + h.h + m; }       // below
    else { x = h.x; y = h.y - m - ch; }                                     // above
    card.style.left = Math.min(Math.max(m, x), vw - cw - m) + 'px';
    card.style.top = Math.min(Math.max(m, y), vh - ch - m) + 'px';
  }

  function show(n) {
    i = Math.max(0, Math.min(STEPS.length - 1, n));
    const st = STEPS[i];
    el('tour-art').innerHTML = st.art ? art[st.art] : '';
    el('tour-step').textContent = st.el ? `Step ${i} of ${STEPS.length - 2}` : '';
    el('tour-title').textContent = st.title;
    el('tour-text').textContent = st.text;
    el('tour-dots').innerHTML = STEPS.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('');
    el('tour-back').classList.toggle('hidden', i === 0);
    el('tour-skip').classList.toggle('hidden', !!st.last);
    el('tour-next').textContent = st.last ? 'Get started' : i === 0 ? 'Show me' : 'Next';
    card.classList.remove('swap'); void card.offsetWidth; card.classList.add('swap');
    const target = st.el && document.querySelector(st.el);
    if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    place();
    setTimeout(place, 350);
    el('tour-next').focus({ preventScroll: true });
  }

  function start() {
    sheet(false);
    go('backup');
    open = true;
    tour.classList.remove('hidden');
    show(0);
  }
  function end() {
    open = false;
    tour.classList.add('hidden');
    localStorage.setItem('toured', '1');
  }
  el('tour-next').onclick = () => (STEPS[i].last ? end() : show(i + 1));
  el('tour-back').onclick = () => show(i - 1);
  el('tour-skip').onclick = end;
  el('btn-tour').onclick = start;
  el('btn-tour2').onclick = start;
  addEventListener('resize', () => open && place());
  document.querySelector('main').addEventListener('scroll', () => open && place(), { passive: true });
  document.addEventListener('keydown', (e) => {
    if (!open) return;
    if (e.key === 'Escape') end();
    else if (e.key === 'ArrowRight') el('tour-next').click();
    else if (e.key === 'ArrowLeft' && i > 0) show(i - 1);
  });
  if (!localStorage.getItem('toured')) setTimeout(start, 900);
})();
