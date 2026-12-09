// Light view: hero, effects, sockets, sleep timer and effect editor sheets. Follows the current target (target.js).
import { $, esc, S, ui, api, toast, timerLeft } from '../core.js';
import { icon } from '../icons.js';
import { registerView, registerSheet, registerActions, renderView, openSheet, closeSheet } from '../render.js';
import { multi, targetState, lightSummary, lightUrl, setPower, setEffect, nextEffect, setTimer, cancelTimer, toggleRelay } from '../target.js';

export function heroCard() {
  const T = targetState();
  const L = lightSummary(T);
  const left = timerLeft();
  const cls = [L.pressed === true ? 'on' : '', L.mixed ? 'mixed' : ''].filter(Boolean).join(' ');
  return `<section class="hero ${cls}" aria-label="Light">
    <div class="glow" aria-hidden="true"></div>
    <div class="hero-text"><h1>${esc(T.name)}</h1>
    <div class="state">${esc(L.line)}</div></div>
    <button class="power" data-act="power" aria-label="${L.pressed === 'mixed' ? 'Turn all lights on (some are off)' : `Turn light ${L.pressed === true ? 'off' : 'on'}`}" aria-pressed="${L.pressed}"${L.disabled ? ' disabled' : ''}>${icon('power')}</button>
    <div class="meta">
      <button class="chip" data-act="nextEffect">${icon('wand')} Next effect</button>
      <button class="chip" data-act="sheet" data-sheet="timer">${icon('moon')} ${left ? `Off in ${left}` : 'Sleep timer'}</button>
    </div>
  </section>`;
}

export function socketTiles() {
  const T = targetState();
  if (T.kind !== 'unit') return multi() ? '<h2>Sockets</h2><p class="note">Sockets belong to one device. Pick a device to use them.</p>' : '';
  const relays = T.first.relays.filter((r) => r.enabled);
  if (!relays.length) return '';
  return `<h2>Sockets</h2><div class="grid auto">${relays.map((r) => `
    <button class="tile ${r.on ? 'on' : ''}" data-act="relay" data-ch="${r.ch}" aria-pressed="${r.on}">
      <span class="ico">${icon('plug')}</span><span><div class="label">${esc(r.name)}</div><div class="sub">${r.on ? 'On' : 'Off'}</div></span>
    </button>`).join('')}</div>`;
}

// ------------------------------------------------------------------ effect tile ink (WCAG contrast)
// Effect colours are user-editable, so the label ink is chosen per tile: light text, dark text, or (when no
// single ink reaches 4.5:1 across the gradient) light text on a dark plate. Pure functions, tested in frontend.test.js.
export const MIN_CONTRAST = 4.5;
export const INK_LIGHT = [255, 255, 255]; // --knob
export const INK_DARK = [17, 17, 17]; // --on-text
export const PLATE_ALPHA = 0.6; // --effect-plate: --scrim at 60%
export function parseHex(h) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h ?? '').trim());
  if (!m) return null;
  const x = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16));
}
const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrast(a, b) { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
// The tile is a 140deg gradient between the two colours; the label can sit anywhere on it, so sample the whole ramp.
export function gradientSamples(colors) {
  const [a, b] = colors.map(parseHex);
  if (!a || !b) return null;
  return Array.from({ length: 11 }, (_, i) => a.map((v, k) => v + (b[k] - v) * (i / 10)));
}
export const worstContrast = (ink, samples) => Math.min(...samples.map((c) => contrast(ink, c)));
/** { ink: 'light'|'dark', plate, ratio } — ratio is the worst label contrast the tile will actually show. */
export function effectInk(colors = []) {
  const samples = gradientSamples(colors);
  if (!samples) return { ink: 'light', plate: true, ratio: plateContrast([255, 255, 255]) };
  const light = worstContrast(INK_LIGHT, samples);
  const dark = worstContrast(INK_DARK, samples);
  const best = Math.max(light, dark);
  if (best >= MIN_CONTRAST) return { ink: dark > light ? 'dark' : 'light', plate: false, ratio: best };
  return { ink: 'light', plate: true, ratio: Math.min(...samples.map(plateContrast)) };
}
function plateContrast(c) { return contrast(INK_LIGHT, c.map((v) => v * (1 - PLATE_ALPHA))); }

export function effectTile(e, L = lightSummary(targetState())) {
  const active = L.pressed === true && L.effect === e.n;
  const editable = ui.editEffects && targetState().kind === 'unit';
  const ink = effectInk(e.colors);
  const cls = ['effect', active ? 'active' : '', ink.ink === 'dark' ? 'ink-dark' : '', ink.plate ? 'plate' : ''].filter(Boolean).join(' ');
  return `<button class="${cls}" style="--e1:${esc(e.colors[0])};--e2:${esc(e.colors[1])}" data-act="${editable ? 'editEffect' : 'effect'}" data-n="${e.n}" aria-pressed="${active}">
    <span class="num">#${e.n}</span>${editable ? `<span class="fav icon-btn">${icon('edit')}</span>` : ''}
    <span class="lbl">${esc(e.name)}</span></button>`;
}

function viewLight() {
  const T = targetState();
  const L = lightSummary(T);
  const unit = T.kind === 'unit';
  const note = multi()
    ? 'LiteTunes units don\'t report their state, so what you see is what Lumitunes last sent. "Mixed" means the last commands sent to them were different. It doesn\'t mean something is wrong.'
    : 'The LiteTunes runs built-in light shows. It doesn\'t report its state, so what you see here is what Lumitunes last sent.';
  return `${heroCard()}
    <div class="row between"><h2>Effects</h2>${unit ? `<button class="chip" data-act="toggleEditEffects">${ui.editEffects ? 'Done' : `${icon('edit')} Edit`}</button>` : ''}</div>
    <div class="grid auto">${T.first ? T.first.effects.map((e) => effectTile(e, L)).join('') : ''}</div>${unit ? '' : `<p class="note" style="margin-top:8px">Names come from ${esc(T.first?.name ?? 'the first device')}. Effect numbers match on every device.</p>`}
    <p class="note" style="margin-top:14px">${note}</p>
    ${socketTiles()}`;
}

function sheetTimer() {
  const opts = [[15, '15 min'], [30, '30 min'], [60, '1 hour', true], [120, '2 hours', true], [240, '4 hours', true], [480, '8 hours', true], [720, '12 hours', true]];
  return `<h3>Sleep timer</h3>
    <p class="muted small" style="margin-top:-6px">Turns the lights off and fades out the music.${S.sleepTimer ? ` Ends in ${timerLeft()}.` : ''}</p>
    ${opts.map(([m, l, native]) => `<button class="option ${S.sleepTimer?.minutes === m ? 'selected' : ''}" data-act="timer" data-min="${m}">${icon('moon')}<span class="grow">${l}</span>${native ? '<span class="badge">ON DEVICE</span>' : ''}</button>`).join('')}
    ${S.sleepTimer ? `<button class="btn danger block" style="margin-top:10px" data-act="timer" data-min="0">Cancel timer</button>` : ''}`;
}

function sheetEffect() {
  const e = targetState().first.effects[ui.sheet.n - 1];
  return `<h3>Effect #${e.n}</h3><div class="stack">
    <label class="field"><span>Name</span><input type="text" id="effName" value="${esc(e.name)}"></label>
    <div class="grid cols-2"><label class="field"><span>Colour 1</span><input type="color" id="effC1" value="${esc(e.colors[0])}" style="width:100%;height:44px;border:0;background:none"></label>
    <label class="field"><span>Colour 2</span><input type="color" id="effC2" value="${esc(e.colors[1])}" style="width:100%;height:44px;border:0;background:none"></label></div>
    <div class="row between"><span id="effFavLabel">Show on Home</span><button class="switch" role="switch" id="effFav" aria-labelledby="effFavLabel" aria-checked="${!!e.favorite}" data-act="flip"></button></div>
    <button class="btn primary" data-act="saveEffect">Save</button></div>`;
}

registerView('light', viewLight);
registerSheet('timer', sheetTimer);
registerSheet('effect', sheetEffect);
registerActions({
  power: () => setPower(),
  nextEffect: () => nextEffect(),
  effect: (d) => setEffect(Number(d.n)),
  toggleEditEffects: () => { ui.editEffects = !ui.editEffects; renderView(); },
  editEffect: (d) => openSheet({ type: 'effect', n: Number(d.n) }),
  flip: (_, el) => el.setAttribute('aria-checked', el.getAttribute('aria-checked') !== 'true'),
  saveEffect: async () => {
    await api('PUT', lightUrl(`effects/${ui.sheet.n}`), { name: $('#effName').value, colors: [$('#effC1').value, $('#effC2').value], favorite: $('#effFav').getAttribute('aria-checked') === 'true' });
    closeSheet();
  },
  relay: (d) => toggleRelay(d.ch),
  sheet: (d) => openSheet({ type: d.sheet }),
  timer: async (d) => { const m = Number(d.min); if (m) await setTimer(m); else await cancelTimer(); closeSheet(); toast(m ? 'Sleep timer set' : 'Timer cancelled'); },
});
