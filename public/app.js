// Lumitunes web UI — no build step, plain ES modules. Entry point: the only module that touches the DOM at load time.
import { $, fmt, S, setState, ui, token, initToken, player, livePos, pct, route, errorToastId, clearErrorToast } from './js/core.js';
import { actions, forms, render, renderView, closeSheet, openSheet, trapFocus, syncMiniHeight } from './js/render.js';
import './js/views/home.js';
import './js/views/light.js';
import { loadLibrary, handleInput as musicInput, handleChange as musicChange } from './js/views/music.js';
import { handleInput as routinesInput, handleChange as routinesChange } from './js/views/routines.js';
import { handleChange as settingsChange, handleInput as settingsInput } from './js/views/settings.js';
import { tickMa } from './js/views/ma.js';
import { tickClock } from './js/views/about.js';
import { handleField, handleBlur, handleToggle } from './js/views/devices.js';

initToken();

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type !== 'state') return;
    const prevLib = S?.library?.scannedAt;
    setState(msg.state); ui.posAt = Date.now();
    if (S.library.scannedAt !== prevLib) loadLibrary();
    render();
  };
  ws.onopen = () => { setConn(true); showOffline(false); setOnline(true); };
  ws.onclose = () => { setConn(false); showOffline(true); setOnline(false); setTimeout(connect, 1500); };
}

// The connection dot: filled green when connected, a hollow red ring when not, so it never relies on colour alone.
function setConn(on) {
  const c = $('#conn');
  c.className = on ? 'conn on' : 'conn';
  c.title = on ? 'Connected' : 'Reconnecting…';
  c.setAttribute('aria-label', on ? 'Connected' : 'Reconnecting');
}

// The banner appears only after 3 seconds offline, so a quick reconnect does not flash it. One timer per outage:
// each failed retry calls this again, and must not restart the timer.
let offlineT = null;
function showOffline(off) {
  const note = $('#offline');
  if (!off) { clearTimeout(offlineT); offlineT = null; note.hidden = true; return; }
  if (offlineT || !note.hidden) return;
  offlineT = setTimeout(() => { offlineT = null; placeBanner(); note.hidden = false; }, 3000);
}
// The banner sticks just under the topbar; its offset is the measured topbar height, not a constant.
function placeBanner() { document.documentElement.style.setProperty('--top-h', `${$('.topbar').offsetHeight}px`); }
window.addEventListener('resize', () => { placeBanner(); syncMiniHeight(); });

// Views read ui.online to disable the controls that need the server. Re-render only when it changes.
function setOnline(on) {
  if (ui.online === on) return;
  ui.online = on;
  render();
}

setInterval(() => {
  if (!S) return;
  tickMa();
  tickClock();
  const p = player();
  if (p.status !== 'playing' || ui.interacting) return;
  const pos = livePos();
  const seek = $('[data-live="seek"]');
  if (seek) { seek.value = Math.floor(pos); seek.style.setProperty('--p', `${pct(pos, p.duration)}%`); }
  const t = $('[data-live="pos"]'); if (t) t.textContent = fmt(pos);
  const b = $('[data-live="minibar"]'); if (b) b.style.width = `${pct(pos, p.duration)}%`;
}, 500);

document.addEventListener('click', async (ev) => {
  if (ev.target === $('#sheetBackdrop')) return closeSheet();
  if (ev.target.closest('#outputChip')) return openSheet({ type: 'output' });
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.act];
  if (!fn) return;
  ev.preventDefault();
  const errBefore = errorToastId(); // an error toast from an earlier action goes once something succeeds
  try { await fn(el.dataset, el); clearErrorToast(errBefore); } catch { /* toast already shown */ }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && ui.sheet) closeSheet();
  trapFocus(ev);
  if (ev.key === ' ' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement?.tagName)) { ev.preventDefault(); actions.toggle(); }
});

// range inputs: hold off re-rendering while dragging, commit on release
document.addEventListener('pointerdown', (ev) => { if (ev.target.matches?.('input[type=range]')) ui.interacting = true; });
document.addEventListener('pointerup', () => { if (ui.interacting) setTimeout(() => { ui.interacting = false; }, 300); });
document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.type === 'range') el.style.setProperty('--p', `${pct(el.value, el.max)}%`);
  musicInput(el);
  routinesInput(el);
  settingsInput(el);
  handleField(el);
});
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  handleField(el);
  try {
    await musicChange(el);
    await routinesChange(el);
    await settingsChange(el);
  } catch { /* toast shown */ }
  ui.interacting = false;
});
document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  ev.preventDefault();
  try {
    const fn = forms[f.dataset.form];
    const errBefore = errorToastId();
    if (fn) { await fn(f); clearErrorToast(errBefore); }
  } catch { /* toast shown */ }
});

document.addEventListener('toggle', (ev) => handleToggle(ev.target), true);
document.addEventListener('focusout', (ev) => handleBlur(ev.target));
window.addEventListener('hashchange', () => { if (ui.sheet) closeSheet(); ui.browse = route() === 'music' ? ui.browse : null; render(); $('#view').focus({ preventScroll: true }); window.scrollTo(0, 0); });
if ('mediaSession' in navigator) {
  for (const [a, fn] of [['play', 'toggle'], ['pause', 'toggle'], ['nexttrack', 'next'], ['previoustrack', 'prev']]) {
    try { navigator.mediaSession.setActionHandler(a, () => actions[fn]()); } catch { /* unsupported */ }
  }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

connect();
loadLibrary();
