// Shared helpers, state holder and API access. No DOM access at import time.
import { icon } from './icons.js';
export const $ = (sel, el = document) => el.querySelector(sel);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let toastT;
export function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${err ? ' err' : ''}`;
  t.setAttribute('role', err ? 'alert' : 'status');
  t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3200);
}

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
