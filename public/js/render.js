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

// The current effect's two colours, for the stage only (the hero strip and effect art). Interface colour comes
// from the product-line tint in lightwright.css, never from the effect, so the chrome stays legible in any theme.
export function applyTheme() {
  const [c1, c2] = themeColors();
  document.documentElement.style.setProperty('--fx1', c1);
  document.documentElement.style.setProperty('--fx2', c2);
}

// Four tabs on phones (Lightwright: 3-5 tabs). Settings is the toolbar gear on phones and sits at the foot of the
// sidebar on wide screens, with About under it.
export const NAV = [['home', 'Home', 'home'], ['light', 'Light', 'bulb'], ['music', 'Music', 'music'], ['routines', 'Routines', 'clock']];
export const NAV_FOOT = [['settings', 'Settings', 'gear'], ['about', 'About', 'info']];
// Pages that sit under another page: About lives under Settings, which stays marked while it is open.
const PARENT = { about: 'settings' };

const navLink = (r, [id, label, ic], cls = '') => `<a href="#${id}"${cls ? ` class="${cls}"` : ''}${r === id ? ' aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`;
export function navHtml(r = route()) {
  return {
    tabs: NAV.map((n) => navLink(r, n)).join(''),
    side: `<div class="side-brand" aria-hidden="true"><span class="logo"></span><span>Lumitunes</span></div>${NAV.map((n) => navLink(r, n)).join('')}
      <div class="side-foot">${NAV_FOOT.map((n) => navLink(r, n, PARENT[r] === n[0] ? 'sub-current' : '')).join('')}</div>`,
  };
}
export function renderNav() {
  const r = route();
  const h = navHtml(r);
  const tabs = $('#nav'); if (tabs) tabs.innerHTML = h.tabs;
  const side = $('#side'); if (side) side.innerHTML = h.side;
  // The gear is the phone's way into Settings; it is marked while Settings or a page under it is open.
  const gear = $('#gear');
  if (gear) { if (r === 'settings' || PARENT[r] === 'settings') gear.setAttribute('aria-current', 'page'); else gear.removeAttribute('aria-current'); }
}

// ------------------------------------------------------------------ sheets (the detail panel)
// Phones: a glass sheet from the bottom. 900-1199px: a 372px panel on the right over a scrim. ≥1200px: the same
// panel beside the page, which stays usable, so the panel is not modal there (no scrim, no inert, no focus trap).
export const BESIDE_QUERY = '(min-width: 1200px)';
export const panelBeside = () => typeof matchMedia === 'function' && matchMedia(BESIDE_QUERY).matches;
// Re-rendering keeps focus on the element with the same data-id (the switcher refreshes from /ws while open).
export function renderSheet() {
  const s = ui.sheet;
  const el = $('#sheet');
  const modal = !!s && !panelBeside();
  el.hidden = !s;
  $('#sheetBackdrop').hidden = !modal;
  if (s) el.setAttribute('aria-modal', String(modal)); else el.removeAttribute('aria-modal');
  // Everything behind a modal sheet is inert, so VoiceOver and Tab stay in the sheet (aria-modal alone is not enough on iOS).
  const app = document.querySelector('.app');
  if (app) { app.inert = modal; app.classList?.toggle('with-panel', !!s && !modal); }
  if (!s) return;
  const active = document.activeElement;
  const keep = el.contains(active) ? active.dataset.id : undefined;
  el.innerHTML = `<div class="grabber" aria-hidden="true"></div><button type="button" class="icon-btn panel-x" data-act="closeSheet" aria-label="Close">${icon('x')}</button>${(sheets[s.type] || (() => ''))()}`;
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
  // First focus goes into the content, not to the panel's own Close button (Escape and Close both still work).
  const el = $('#sheet');
  (sheet.focus ? el.querySelector(sheet.focus) : [...el.querySelectorAll('button, input, select')].find((x) => !x.classList.contains('panel-x')))?.focus();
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
  globalThis.LW?.fillAll?.(view); // keep each slider's filled part under its thumb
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
    // From the capsule's top edge to the top of the tab bar (phones), or to the bottom of the screen (wide screens,
    // where the tab bar is a sidebar and the capsule floats on its own).
    const nav = $('#nav').getBoundingClientRect();
    const floor = nav.height > 0 && nav.top > window.innerHeight / 2 ? nav.top : window.innerHeight;
    h = Math.max(0, Math.ceil(floor - m.getBoundingClientRect().top));
  }
  document.documentElement.style.setProperty('--mini-h', `${h}px`);
  if (!miniObserver && typeof ResizeObserver === 'function') { miniObserver = new ResizeObserver(() => syncMiniHeight(m)); miniObserver.observe(m); }
}
// The now-playing capsule (Lightwright accessory): above the tab bar on phones, bottom centre on wide screens.
function miniHtml(p) {
  return `<div class="thumb">${safeArt(p.current.art) ? `<img src="${esc(safeArt(p.current.art))}" alt="">` : icon('music')}</div>
    <a class="t np-link" href="#music"><b>${esc(p.current.title)}</b><span class="muted">${esc(p.status === 'playing' ? (p.output?.name || 'Playing') : 'Paused')}</span></a>
    <button class="icon-btn" data-act="toggle" aria-label="${p.status === 'playing' ? 'Pause' : 'Play'}">${icon(p.status === 'playing' ? 'pause' : 'play')}</button>
    <button class="icon-btn" data-act="next" aria-label="Next">${icon('next')}</button>
    <div class="bar" data-live="minibar" aria-hidden="true" style="width:${pct(livePos(), p.duration)}%"></div>`;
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
  const out = $('#outputChip');
  const outName = S.player.output?.name || 'No speaker';
  out.innerHTML = `${icon('speaker')}<span>${esc(outName)}</span>`;
  out.setAttribute('aria-label', `Speaker: ${outName}. Choose speaker`);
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
  if (ev.key !== 'Tab' || !ui.sheet || panelBeside()) return;
  const items = [...$('#sheet').querySelectorAll(FOCUSABLE)];
  ev.preventDefault();
  const n = nextFocusIndex(items.length, items.indexOf(document.activeElement), ev.shiftKey);
  if (n >= 0) items[n].focus();
}
