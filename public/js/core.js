// Shared helpers, state holder and API access. No DOM access at import time.
import { icon } from './icons.js';
export const $ = (sel, el = document) => el.querySelector(sel);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
export const ui = { tab: 'library', libQuery: '', library: [], browse: null, sheet: null, interacting: false, posAt: 0, editEffects: false };

export async function api(method, path, body) {
  const res = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(data.error || `Request failed (${res.status})`, true); throw new Error(data.error); }
  return data;
}
export const post = (p, b = {}) => api('POST', p, b);

let toastT;
export function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = `toast${err ? ' err' : ''}`; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3200);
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
export const thumb = (art) => (art ? `<img src="${esc(art)}" alt="" loading="lazy">` : icon('music'));
export function timerLeft() {
  if (!S.sleepTimer) return null;
  const m = Math.max(0, Math.round((S.sleepTimer.endsAt - Date.now()) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
