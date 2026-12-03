// Light view: hero, effects, sockets, sleep timer and effect editor sheets.
import { esc, S, ui, api, post, toast, effectOf, timerLeft } from '../core.js';
import { icon } from '../icons.js';
import { registerView, registerSheet, registerActions, renderView, openSheet, closeSheet } from '../render.js';

// Local alias of core's $ (the shared one is not imported so that top-level scans stay simple).
const $ = (sel, el = document) => el.querySelector(sel);

export function heroCard() {
  const e = effectOf(S.light.effect);
  const left = timerLeft();
  return `<section class="hero ${S.light.on ? 'on' : ''}" aria-label="Light">
    <div class="glow"></div>
    <h1>${esc(S.device.name || 'LiteTunes')}</h1>
    <div class="state">${S.light.on ? `Light show · ${esc(e.name)}` : 'Lights off'}</div>
    <button class="power" data-act="power" aria-label="Turn light ${S.light.on ? 'off' : 'on'}" aria-pressed="${S.light.on}">${icon('power')}</button>
    <div class="meta">
      <button class="chip" data-act="nextEffect">${icon('wand')} Next effect</button>
      <button class="chip" data-act="sheet" data-sheet="timer">${icon('moon')} ${left ? `Off in ${left}` : 'Sleep timer'}</button>
    </div>
  </section>`;
}

export function socketTiles() {
  const relays = S.relays.filter((r) => r.enabled);
  if (!relays.length) return '';
  return `<h2>Sockets</h2><div class="grid auto">${relays.map((r) => `
    <button class="tile ${r.on ? 'on' : ''}" data-act="relay" data-ch="${r.ch}" aria-pressed="${r.on}">
      <span class="ico">${icon('plug')}</span><span><div class="label">${esc(r.name)}</div><div class="sub">${r.on ? 'On' : 'Off'}</div></span>
    </button>`).join('')}</div>`;
}

export function effectTile(e) {
  const active = S.light.on && S.light.effect === e.n;
  return `<button class="effect ${active ? 'active' : ''}" style="--e1:${esc(e.colors[0])};--e2:${esc(e.colors[1])}" data-act="${ui.editEffects ? 'editEffect' : 'effect'}" data-n="${e.n}" aria-pressed="${active}">
    <span class="num">#${e.n}</span>${ui.editEffects ? `<span class="fav icon-btn">${icon('edit')}</span>` : ''}
    <span>${esc(e.name)}</span></button>`;
}

function viewLight() {
  return `${heroCard()}
    <div class="row between"><h2>Effects</h2><button class="chip" data-act="toggleEditEffects">${ui.editEffects ? 'Done' : `${icon('edit')} Edit`}</button></div>
    <div class="grid auto">${S.effects.map(effectTile).join('')}</div>
    <p class="note" style="margin-top:14px">The LiteTunes runs built-in light shows. It doesn't report its state, so what you see here is what Lumitunes last sent.</p>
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
  const e = S.effects[ui.sheet.n - 1];
  return `<h3>Effect #${e.n}</h3><div class="stack">
    <label class="field"><span>Name</span><input type="text" id="effName" value="${esc(e.name)}"></label>
    <div class="grid cols-2"><label class="field"><span>Colour 1</span><input type="color" id="effC1" value="${esc(e.colors[0])}" style="width:100%;height:44px;border:0;background:none"></label>
    <label class="field"><span>Colour 2</span><input type="color" id="effC2" value="${esc(e.colors[1])}" style="width:100%;height:44px;border:0;background:none"></label></div>
    <div class="row between"><span>Show on Home</span><button class="switch" role="switch" id="effFav" aria-checked="${!!e.favorite}" data-act="flip"></button></div>
    <button class="btn primary" data-act="saveEffect">Save</button></div>`;
}

registerView('light', viewLight);
registerSheet('timer', sheetTimer);
registerSheet('effect', sheetEffect);
registerActions({
  power: () => post('/api/light/power', { on: !S.light.on }),
  nextEffect: () => post('/api/light/next-effect'),
  effect: (d) => post('/api/light/effect', { n: Number(d.n) }),
  toggleEditEffects: () => { ui.editEffects = !ui.editEffects; renderView(); },
  editEffect: (d) => openSheet({ type: 'effect', n: Number(d.n) }),
  flip: (_, el) => el.setAttribute('aria-checked', el.getAttribute('aria-checked') !== 'true'),
  saveEffect: async () => {
    await api('PUT', `/api/effects/${ui.sheet.n}`, { name: $('#effName').value, colors: [$('#effC1').value, $('#effC2').value], favorite: $('#effFav').getAttribute('aria-checked') === 'true' });
    closeSheet();
  },
  relay: (d) => post(`/api/relays/${d.ch}`),
  sheet: (d) => openSheet({ type: d.sheet }),
  timer: async (d) => { const m = Number(d.min); if (m) await post('/api/light/timer', { minutes: m }); else await api('DELETE', '/api/light/timer'); closeSheet(); toast(m ? 'Sleep timer set' : 'Timer cancelled'); },
});
