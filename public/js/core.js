// Shared helpers, state holder and API access. No DOM access at import time.
import { icon } from './icons.js';
export const $ = (sel, el = document) => el.querySelector(sel);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// ------------------------------------------------------------------ toast
// Confirmations stay at least 5 s; errors stay until dismissed (44px close button) or until the next action that
// succeeds. The timer pauses while the toast has hover or focus. Info is a polite status, an error is an alert.
export const TOAST_MS = 5000;
export const toastPolicy = (err) => (err
  ? { role: 'alert', timeout: null, dismissible: true }
  : { role: 'status', timeout: TOAST_MS, dismissible: false });
let toastT = null;
let toastLeft = 0; // ms left on the timer while it is paused
let toastAt = 0;
let toastPaused = false;
let toastSeq = 0;
let toastErr = 0; // sequence number of the error toast on screen, 0 when none
let toastBound = false;
function armToast(ms) {
  clearTimeout(toastT); toastT = null; toastLeft = ms ?? 0; toastAt = Date.now();
  if (ms && !toastPaused) toastT = setTimeout(hideToast, ms);
}
function bindToast(t) {
  if (toastBound) return;
  toastBound = true;
  const pause = () => { if (toastPaused) return; toastPaused = true; if (toastT) { clearTimeout(toastT); toastT = null; toastLeft = Math.max(0, toastLeft - (Date.now() - toastAt)); } };
  const resume = () => { if (!toastPaused || t.matches(':hover') || t.contains(document.activeElement)) return; toastPaused = false; if (toastLeft) armToast(Math.max(toastLeft, 1500)); };
  t.addEventListener('pointerenter', pause); t.addEventListener('focusin', pause);
  t.addEventListener('pointerleave', resume); t.addEventListener('focusout', () => setTimeout(resume, 0));
  $('#toastClose')?.addEventListener('click', hideToast);
  $('#toastAction')?.addEventListener('click', async () => { const fn = toastFn; hideToast(); if (fn) { try { await fn(); } catch { /* toast already shown */ } } });
}
let toastFn = null; // the toast's action button, when it has one (e.g. "Turn back on" after Stop)
// action: { label, run } adds one button to the toast. A toast with an action stays until used or dismissed.
export function toast(msg, err = false, action = null) {
  const t = $('#toast');
  bindToast(t);
  const pol = toastPolicy(err);
  t.className = `toast${err ? ' err' : ''}`;
  t.setAttribute('role', pol.role);
  t.setAttribute('aria-live', err ? 'assertive' : 'polite');
  ($('#toastMsg') ?? t).textContent = msg;
  const a = $('#toastAction');
  toastFn = action?.run ?? null;
  if (a) { a.hidden = !action; a.textContent = action?.label ?? ''; }
  const x = $('#toastClose'); if (x) x.hidden = !(pol.dismissible || action);
  t.hidden = false;
  toastSeq += 1; toastErr = err ? toastSeq : 0;
  armToast(action ? null : pol.timeout);
}
export function hideToast() {
  clearTimeout(toastT); toastT = null; toastErr = 0; toastPaused = false; toastFn = null;
  const t = $('#toast');
  if (t.contains(document.activeElement)) document.querySelector('#view')?.focus({ preventScroll: true });
  t.hidden = true;
}
/** The error toast on screen (0 for none). app.js reads it before an action, and clears that same one if the action succeeds. */
export const errorToastId = () => toastErr;
export function clearErrorToast(id) { if (id && id === toastErr) hideToast(); }

export const fmt = (sec) => { sec = Math.max(0, Math.floor(sec || 0)); const m = Math.floor(sec / 60); const s = sec % 60; return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`; };

// The auth token is read lazily: app.js calls initToken() at boot, so this module can be imported without a DOM.
export let token = '';
export function initToken() {
  token = new URLSearchParams(location.search).get('token') || localStorage.getItem('lumitunes.token') || localStorage.getItem('lumitune.token') || '';
  if (token) localStorage.setItem('lumitunes.token', token);
}

// ------------------------------------------------------------------ state & api
export let S = null; // server state (live binding; replace it only through setState)
export function setState(s) { S = s; }
// target: device id, group id or '*' (see target.js). sheet.focus: selector focused when a sheet opens.
export const ui = { tab: 'library', libQuery: '', library: [], browse: null, sheet: null, interacting: false, posAt: 0, editEffects: false, target: null, targetName: null, opener: null, focusRow: null,
  // Music Assistant mode (S04): tab, search text, last search reply, sequence number that drops stale replies, library chip + items.
  maTab: 'search', maQuery: '', maResults: null, maSeq: 0, maBusy: false, maError: null, maKind: 'playlists', maLib: null };

export const OFFLINE_MSG = "Can't reach Lumitunes. Check your connection.";

// One request, no toast. Resolves to { ok, status, data }. A network failure throws OFFLINE_MSG.
export async function request(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new Error(OFFLINE_MSG); }
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

// Request that toasts failures, with friendly copy where the context is known.
export async function api(method, path, body) {
  let r;
  try { r = await request(method, path, body); } catch (e) { toast(e.message, true); throw e; }
  if (!r.ok) {
    const msg = friendlyError(r.status, path, r.data.error);
    toast(msg, true);
    throw new Error(msg);
  }
  return r.data;
}
export const post = (p, b = {}) => api('POST', p, b);

export function friendlyError(status, path, msg = '') {
  if (status === 500 && /failed on /.test(msg)) return partialFailure(msg);
  if (status === 404 && /device/i.test(msg)) return /\/(run|actions)$/.test(path) ? 'Not run. A step points at a device that was removed.' : 'That device was removed.';
  return msg || `Request failed (${status})`;
}

// "Effect failed on roof, fence: <msg>" -> "Roof and Fence didn't respond. The others ran." (UX spec 7.2)
export function partialFailure(msg) {
  const ids = (msg.match(/failed on (.+?):/)?.[1] ?? '').split(/[\s,]+/).filter(Boolean);
  const names = ids.map((id) => S?.devices?.find((u) => u.id === id)?.name).filter(Boolean);
  if (!names.length) return "Some devices didn't respond. The rest ran.";
  const who = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.length} devices`;
  return `${who} didn't respond. The others ran.`;
}

// ------------------------------------------------------------------ helpers
export const route = () => (location.hash.slice(1) || 'home');
export const effectOf = (n) => S.effects[(n || 1) - 1] || S.effects[0];
export const player = () => S.player;
export function livePos() {
  const p = player();
  return p.status === 'playing' ? Math.min(p.position + (Date.now() - ui.posAt) / 1000, p.duration || Infinity) : p.position;
}
export const pct = (a, b) => (b ? Math.min(100, (a / b) * 100) : 0);
export const modeIcon = { once: 'once', 'repeat-all': 'repeat', 'repeat-one': 'repeat1', shuffle: 'shuffle' };
export const modeNext = { once: 'repeat-all', 'repeat-all': 'repeat-one', 'repeat-one': 'shuffle', shuffle: 'once' };
export const modeLabel = { once: 'Play once', 'repeat-all': 'Repeat all', 'repeat-one': 'Repeat one', shuffle: 'Shuffle' };
// Cover art from Music Assistant (or a DLNA server) is untrusted. It goes into an <img src> only when it is an
// http(s) URL or a same-origin path; anything else (javascript:, data:, //host, backslashes) is dropped.
export function safeArt(u) {
  if (typeof u !== 'string') return '';
  const v = u.trim();
  if (/^https?:\/\/[^\s]+$/i.test(v)) { try { return new URL(v).protocol.startsWith('http') ? v : ''; } catch { return ''; } }
  return /^\/(?![\/\\])[^\s]*$/.test(v) ? v : '';
}
// The current queue row says so in text and with a glyph, not only in colour.
export const nowPlayingMark = () => `<span class="np-mark">${icon('play')}<span class="sr">Now playing: </span></span>`;
export const thumb = (art) => (safeArt(art) ? `<img src="${esc(safeArt(art))}" alt="" loading="lazy">` : icon('music'));
// Music Assistant helpers: the block is absent or disabled on installs that don't use it, and then nothing MA-related renders.
export const maEnabled = () => !!S?.ma?.enabled;
export const maRow = (device = S?.defaultDevice) => S?.ma?.mapping?.find((m) => m.device === device) ?? null;
export const maActive = () => maEnabled() && (maRow()?.source ?? S?.player?.source) === 'music-assistant';
export function timerLeft() {
  if (!S.sleepTimer) return null;
  const m = Math.max(0, Math.round((S.sleepTimer.endsAt - Date.now()) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
