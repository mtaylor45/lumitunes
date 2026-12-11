// View, sheet, action and form registries plus the render pipeline. Never imports a view.
import { $, esc, S, ui, route, player, livePos, pct, safeArt } from './core.js';
import { icon } from './icons.js';
import { multi, ensureTarget, targetName, themeColors } from './target.js';

const views = {};
const sheets = {};
export const actions = {};
export const forms = {};

export function registerView(id, fn) { views[id] = fn; }
export function registerSheet(type, fn) { sheets[type] = fn; }
export function registerActions(map) {
  for (const key of Object.keys(map)) {
    if (Object.hasOwn(actions, key)) throw new Error(`Duplicate action: ${key}`);
    actions[key] = map[key];
  }
}
export function registerForm(name, fn) {
  if (Object.hasOwn(forms, name)) throw new Error(`Duplicate form: ${name}`);
  forms[name] = fn;
}

export function applyTheme() {
  const [c1, c2] = themeColors();
  document.documentElement.style.setProperty('--c1', c1);
  document.documentElement.style.setProperty('--c2', c2);
}

export const NAV = [['home', 'Home', 'home'], ['light', 'Light', 'bulb'], ['music', 'Music', 'music'], ['routines', 'Routines', 'clock'], ['settings', 'Settings', 'gear'], ['about', 'About', 'info']];
// Pages that sit under a tab on phones: the tab bar keeps five tabs (HIG), so About is a sidebar entry on wide screens
// and a row in Settings on phones, where the Settings tab stays lit while it is open.
const WIDE_ONLY = new Set(['about']);
const PARENT = { about: 'settings' };

export function renderNav() {
  const r = route();
  $('#nav').innerHTML = NAV.map(([id, label, ic]) => {
    const cls = [WIDE_ONLY.has(id) ? 'wide-only' : '', PARENT[r] === id ? 'sub-current' : ''].filter(Boolean).join(' ');
    return `<a href="#${id}"${cls ? ` class="${cls}"` : ''} ${r === id ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`;
  }).join('');
}

// ------------------------------------------------------------------ sheets
// Re-rendering keeps focus on the element with the same data-id (the switcher refreshes from /ws while open).
export function renderSheet() {
  const s = ui.sheet;
  const el = $('#sheet');
  $('#sheet').hidden = $('#sheetBackdrop').hidden = !s;
  // Everything behind an open sheet is inert, so VoiceOver and Tab stay in the sheet (aria-modal alone is not enough on iOS).
  const app = document.querySelector('.app');
  if (app) app.inert = !!s;
  if (!s) return;
  const active = document.activeElement;
  const keep = el.contains(active) ? active.dataset.id : undefined;
  el.innerHTML = (sheets[s.type] || (() => ''))();
  // The dialog is named by its heading. Multi-device sheets carry the id in their markup (devices.js), so the
  // name is a real aria-labelledby reference. Single-unit sheets keep their markup byte-identical (UX 11), so
  // they are named by the same heading text instead.
  const h = el.querySelector('h3');
  if (h?.id) { el.setAttribute('aria-labelledby', h.id); el.removeAttribute('aria-label'); }
  else { el.removeAttribute('aria-labelledby'); el.setAttribute('aria-label', h?.textContent || 'Dialog'); }
  const want = s.focusId ?? keep;
  s.focusId = null;
  if (want) el.querySelector(`[data-id="${CSS.escape(want)}"]`)?.focus({ preventScroll: true });
}
/** The markup of a sheet for a given ui.sheet value, without touching the DOM (test hook, like viewHtml). */
export function sheetHtml(sheet) {
  const prev = ui.sheet;
  ui.sheet = sheet;
  try { return (sheets[sheet.type] || (() => ''))(); } finally { ui.sheet = prev; }
}
export function openSheet(sheet) {
  const a = document.activeElement;
  ui.opener = a && !$('#sheet').contains(a) ? a : null;
  ui.sheet = sheet;
  renderSheet();
  $('#sheet').querySelector(sheet.focus || 'button, input, select')?.focus();
}
// Closing returns focus to the control that opened the sheet, if it is still on the page.
export function closeSheet() {
  const back = ui.opener;
  ui.opener = null; ui.sheet = null;
  renderSheet();
  if (back?.isConnected) back.focus({ preventScroll: true });
}

// Views that hold the DOM while the user has unsaved input (e.g. the Music Assistant form). Each hold is a
// function returning true while it applies. A /ws refresh then skips the rebuild instead of wiping the input.
const holds = [];
export function holdView(fn) { holds.push(fn); }
// Live hooks run after every render() (including a /ws refresh while a view is held). They update only the
// nodes that show server state, and never the form fields the user is editing.
const lives = [];
export function onLive(fn) { lives.push(fn); }

// ------------------------------------------------------------------ render
// The markup for a route, without touching the DOM. Also the test hook for the single-unit render check.
export function viewHtml(route) {
  const v = views[route] || views.home;
  return v();
}

export function renderView() {
  if (!S) return;
  const view = $('#view');
  // Keep focus on the control that had it (by data-row) when the view is rebuilt from a /ws refresh.
  const had = view.contains(document.activeElement) ? document.activeElement.dataset.row : undefined;
  view.innerHTML = viewHtml(route());
  const want = ui.focusRow ?? had;
  ui.focusRow = null;
  if (want) view.querySelector(`[data-row="${CSS.escape(want)}"]`)?.focus({ preventScroll: true });
}

export function renderMini() {
  const p = player();
  const show = route() !== 'music' && p.current;
  const m = $('#mini');
  m.hidden = !show;
  if (show) m.innerHTML = miniHtml(p);
  syncMiniHeight(m);
}
// The space the mini player takes above the tab bar, as --mini-h on the root: .content pads by it so nothing hides
// the last row, and the toast sits above it only while it shows. Re-measured when its height changes (text size).
let miniObserver = null;
export function syncMiniHeight(m = $('#mini')) {
  let h = 0;
  if (!m.hidden) {
    // From the mini player's top edge to the bottom of the screen, less what the tab bar already covers
    // (all of it on phones; nothing at ≥900px, where the tab bar is a sidebar).
    const nav = $('#nav').getBoundingClientRect();
    const navSpace = nav.width >= window.innerWidth / 2 ? window.innerHeight - nav.top : 0;
    h = Math.max(0, Math.ceil(window.innerHeight - m.getBoundingClientRect().top - navSpace));
  }
  document.documentElement.style.setProperty('--mini-h', `${h}px`);
  if (!miniObserver && typeof ResizeObserver === 'function') { miniObserver = new ResizeObserver(() => syncMiniHeight(m)); miniObserver.observe(m); }
}
function miniHtml(p) {
  return `<div class="thumb">${safeArt(p.current.art) ? `<img src="${esc(safeArt(p.current.art))}" alt="">` : ''}</div>
    <a class="grow np-link" href="#music"><div class="ellipsis strong">${esc(p.current.title)}</div><div class="ellipsis muted small">${esc(p.output?.name || '')}</div></a>
    <button class="icon-btn" data-act="toggle" aria-label="${p.status === 'playing' ? 'Pause' : 'Play'}">${icon(p.status === 'playing' ? 'pause' : 'play')}</button>
    <button class="icon-btn" data-act="next" aria-label="Next">${icon('next')}</button>
    <div class="bar" data-live="minibar" style="width:${pct(livePos(), p.duration)}%"></div>`;
}

// Topbar name. With several devices it is a button that opens the switcher. The button is only rebuilt
// when the mode changes, so a focused button survives a /ws refresh.
function renderBrand() {
  const label = multi() ? targetName(ui.target ?? S.defaultDevice) : (S.device.name || 'Lumitunes');
  let el = $('#deviceName');
  if (multi() !== (el.tagName === 'BUTTON')) {
    el.outerHTML = multi()
      ? '<button type="button" class="brand-btn" id="deviceName" data-act="switcher" aria-haspopup="dialog"></button>'
      : '<span id="deviceName"></span>';
    el = $('#deviceName');
  }
  if (multi()) {
    if (el.dataset.name !== label) {
      el.dataset.name = label;
      el.innerHTML = `<span>${esc(label)}</span>${icon('chev')}`;
      el.setAttribute('aria-label', `Controlling ${label}. Change device`);
    }
  } else if (el.textContent !== label) {
    el.textContent = label;
  }
}

// True while the user is working in a field inside the view: a /ws refresh must not rebuild it under them.
// That includes an open Music Assistant player picker (data-ma-map): rebuilding it closes the list mid-choice (S03 carry-over).
// Pure: takes the focused element and the view element, touches no global.
export function shouldDeferRender(activeEl, viewEl) {
  if (!activeEl || !viewEl || typeof viewEl.contains !== 'function' || !viewEl.contains(activeEl)) return false;
  if (!/^(INPUT|SELECT|TEXTAREA)$/.test(String(activeEl.tagName ?? '').toUpperCase())) return false;
  return activeEl.type !== 'range';
}
// The deferred refresh is applied when the field loses focus or its value is chosen.
const deferred = new WeakSet();
function deferUntilBlur(el) {
  if (deferred.has(el)) return;
  deferred.add(el);
  const done = () => { deferred.delete(el); el.removeEventListener('blur', done); el.removeEventListener('change', done); setTimeout(render, 0); };
  el.addEventListener('blur', done);
  el.addEventListener('change', done);
}

// Cover art that fails to load is swapped for the same icon placeholder used when there is no art.
export function artFallback(img) {
  if (!img || img.tagName !== 'IMG' || !img.closest?.('.thumb, .art')) return false;
  img.insertAdjacentHTML('afterend', icon('music'));
  img.remove();
  return true;
}
// Arrow-key roving focus for [data-rove] groups (the Music Assistant source toggle and tabs). Returns the element to activate, or null.
export function roveTarget(group, current, key) {
  const items = [...group.querySelectorAll('button:not([disabled])')];
  const i = items.indexOf(current);
  if (i < 0) return null;
  const n = items.length;
  const j = { ArrowRight: (i + 1) % n, ArrowDown: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 }[key];
  return j === undefined ? null : items[j];
}
let bound = false;
function bindOnce() {
  if (bound) return;
  bound = true;
  document.addEventListener('error', (ev) => artFallback(ev.target), true);
  document.addEventListener('keydown', (ev) => {
    const group = ev.target.closest?.('[data-rove]');
    const next = group && roveTarget(group, ev.target, ev.key);
    if (!next) return;
    ev.preventDefault();
    next.focus();
    next.click(); // radios and tabs activate on arrow, so what has focus is what is selected
  });
}

export function render() {
  if (!S) return;
  bindOnce();
  ensureTarget();
  applyTheme();
  renderBrand();
  $('#outputChip').innerHTML = `${icon('speaker')} ${esc(S.player.output?.name || 'No speaker')}`;
  renderNav();
  renderMini();
  // Don't rebuild the view under the user's fingers or while they're typing.
  const a = document.activeElement;
  const typing = shouldDeferRender(a, $('#view'));
  const held = holds.some((fn) => fn());
  if (typing && a.dataset?.maMap) deferUntilBlur(a);
  if (!ui.interacting && !typing && !held) renderView();
  if (ui.sheet && ['timer', 'output', 'switcher'].includes(ui.sheet.type)) renderSheet();
  for (const fn of lives) fn();
}

// ------------------------------------------------------------------ sheet focus trap
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Index to focus after Tab (or Shift+Tab) inside a list of `count` items. index -1 means focus is outside the list.
// Returns -1 when there is nothing to focus.
export function nextFocusIndex(count, index, shift) {
  if (count <= 0) return -1;
  if (index < 0 || index >= count) return shift ? count - 1 : 0;
  return shift ? (index - 1 + count) % count : (index + 1) % count;
}

// Keeps Tab inside the open sheet. Called from the document keydown listener in app.js. Does nothing with no sheet.
export function trapFocus(ev) {
  if (ev.key !== 'Tab' || !ui.sheet) return;
  const items = [...$('#sheet').querySelectorAll(FOCUSABLE)];
  ev.preventDefault();
  const n = nextFocusIndex(items.length, items.indexOf(document.activeElement), ev.shiftKey);
  if (n >= 0) items[n].focus();
}
