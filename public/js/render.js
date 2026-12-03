// View, sheet, action and form registries plus the render pipeline. Never imports a view.
import { $, esc, S, ui, route, player, livePos, pct } from './core.js';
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

export const NAV = [['home', 'Home', 'home'], ['light', 'Light', 'bulb'], ['music', 'Music', 'music'], ['routines', 'Routines', 'clock'], ['settings', 'Settings', 'gear']];

export function renderNav() {
  $('#nav').innerHTML = NAV.map(([id, label, ic]) => `<a href="#${id}" ${route() === id ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`).join('');
}

// ------------------------------------------------------------------ sheets
// Re-rendering keeps focus on the element with the same data-id (the switcher refreshes from /ws while open).
export function renderSheet() {
  const s = ui.sheet;
  const el = $('#sheet');
  $('#sheet').hidden = $('#sheetBackdrop').hidden = !s;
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

// ------------------------------------------------------------------ render
export function renderView() {
  if (!S) return;
  const v = views[route()] || views.home;
  const view = $('#view');
  view.innerHTML = v();
  if (ui.focusRow) {
    const row = view.querySelector(`[data-row="${CSS.escape(ui.focusRow)}"]`);
    ui.focusRow = null;
    row?.focus({ preventScroll: true });
  }
}

export function renderMini() {
  const p = player();
  const show = route() !== 'music' && p.current;
  const m = $('#mini');
  m.hidden = !show;
  if (!show) return;
  m.innerHTML = `<div class="thumb">${p.current.art ? `<img src="${esc(p.current.art)}" alt="">` : ''}</div>
    <a class="grow" href="#music" style="color:inherit;text-decoration:none"><div class="ellipsis" style="font-weight:700">${esc(p.current.title)}</div><div class="ellipsis muted small">${esc(p.output?.name || '')}</div></a>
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

export function render() {
  if (!S) return;
  ensureTarget();
  applyTheme();
  renderBrand();
  $('#outputChip').innerHTML = `${icon('speaker')} ${esc(S.player.output?.name || 'No speaker')}`;
  renderNav();
  renderMini();
  // Don't rebuild the view under the user's fingers or while they're typing.
  const a = document.activeElement;
  const typing = a && $('#view').contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName) && a.type !== 'range';
  if (!ui.interacting && !typing) renderView();
  if (ui.sheet && ['timer', 'output', 'switcher'].includes(ui.sheet.type)) renderSheet();
}
