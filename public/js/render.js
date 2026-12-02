// View, sheet, action and form registries plus the render pipeline. Never imports a view.
import { esc, S, ui, route, effectOf, player, livePos, pct } from './core.js';
import { icon } from './icons.js';

// Local alias of core's $ (the shared one is not imported so that top-level scans stay simple).
const $ = (sel, el = document) => el.querySelector(sel);

const views = {};
const sheets = {};
export const actions = {};
export const forms = {};

export function registerView(id, fn) { views[id] = fn; }
export function registerSheet(type, fn) { sheets[type] = fn; }
export function registerActions(map) {
  for (const key of Object.keys(map)) {
    if (Object.hasOwn(actions, key)) throw new Error('Duplicate action: ' + key);
    actions[key] = map[key];
  }
}
export function registerForm(name, fn) {
  if (Object.hasOwn(forms, name)) throw new Error('Duplicate form: ' + name);
  forms[name] = fn;
}

export function applyTheme() {
  const e = effectOf(S.light.effect);
  document.documentElement.style.setProperty('--c1', e.colors[0]);
  document.documentElement.style.setProperty('--c2', e.colors[1]);
}

export const NAV = [['home', 'Home', 'home'], ['light', 'Light', 'bulb'], ['music', 'Music', 'music'], ['routines', 'Routines', 'clock'], ['settings', 'Settings', 'gear']];

const setNav = (html) => { $('#nav').innerHTML = html; };
export function renderNav() {
  setNav(NAV.map(([id, label, ic]) => `<a href="#${id}" ${route() === id ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`).join(''));
}

// ------------------------------------------------------------------ sheets
export function renderSheet() {
  const s = ui.sheet;
  $('#sheet').hidden = $('#sheetBackdrop').hidden = !s;
  if (!s) return;
  $('#sheet').innerHTML = (sheets[s.type] || (() => ''))();
}
export function openSheet(sheet) { ui.sheet = sheet; renderSheet(); $('#sheet').querySelector('button, input, select')?.focus(); }
export function closeSheet() { ui.sheet = null; renderSheet(); }

// ------------------------------------------------------------------ render
export function renderView() {
  if (!S) return;
  const v = views[route()] || views.home;
  $('#view').innerHTML = v();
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


export function render() {
  if (!S) return;
  applyTheme();
  $('#deviceName').textContent = S.device.name || 'Lumitunes';
  $('#outputChip').innerHTML = `${icon('speaker')} ${esc(S.player.output?.name || 'No speaker')}`;
  renderNav();
  renderMini();
  // Don't rebuild the view under the user's fingers or while they're typing.
  const a = document.activeElement;
  const typing = a && $('#view').contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName) && a.type !== 'range';
  if (!ui.interacting && !typing) renderView();
  if (ui.sheet && ['timer', 'output'].includes(ui.sheet.type)) renderSheet();
}
