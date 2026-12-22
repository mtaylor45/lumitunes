// Light view: hero, effects, sockets, sleep timer and effect editor sheets. Follows the current target (target.js).
import { $, esc, S, ui, api, post, toast, timerLeft } from '../core.js';
import { icon } from '../icons.js';
import { registerView, registerSheet, registerActions, renderView, openSheet, closeSheet } from '../render.js';
import { ALL, multi, targetState, lightSummary, lightUrl, setPower, setEffect, nextEffect, setTimer, cancelTimer, toggleRelay } from '../target.js';

// ------------------------------------------------------------------ the hero: state, stage strip, the one tinted button
// Stage colours are effect colours, which users edit, so only well-formed hex reaches a style attribute.
const HEX = /^#[0-9a-f]{6}$/i;
export const stageColor = (c) => (HEX.test(String(c ?? '')) ? String(c).toLowerCase() : '#ffffff');
function mixHex(a, b, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}
export const STRIP_SEGMENTS = 24;
/** Segments for the hero strip: each device of the target gets an equal share, coloured with its effect, or null when
 *  it is off. Lumitunes knows on/off and the effect, not a level, so there is no level marker. */
export function stripSegments(units) {
  if (!units.length) return Array(STRIP_SEGMENTS).fill(null);
  return Array.from({ length: STRIP_SEGMENTS }, (_, i) => {
    const k = Math.min(units.length - 1, Math.floor((i * units.length) / STRIP_SEGMENTS));
    const u = units[k];
    if (!u.light.on) return null;
    const e = u.effects[(u.light.effect || 1) - 1] || u.effects[0];
    const share = STRIP_SEGMENTS / units.length;
    const t = share <= 1 ? 0 : (i - k * share) / Math.max(1, share - 1);
    return mixHex(stageColor(e?.colors?.[0]), stageColor(e?.colors?.[1]), Math.min(1, Math.max(0, t)));
  });
}
function powerLabel(L) {
  if (L.pressed === 'mixed') return 'Turn all on';
  return L.pressed === true ? 'Turn off' : 'Turn on';
}
export function heroCard() {
  const T = targetState();
  const L = lightSummary(T);
  const left = timerLeft();
  const segs = stripSegments(T.units);
  const stateIcon = L.pressed === true ? 'live' : L.mixed ? 'group' : 'power';
  return `<section class="card hero" aria-labelledby="heroName">
    <div class="hero-text"><h2 class="title-2" id="heroName">${esc(T.name)}</h2>
    <p class="status${L.pressed === true ? ' status-live' : ''} hero-state">${icon(stateIcon)}<span>${esc(L.line)}</span></p></div>
    <div class="strip strip-lg hero-strip" aria-hidden="true"><div class="px">${segs.map((c) => (c ? `<i class="lit" style="background:${c}"></i>` : '<i class="off"></i>')).join('')}</div></div>
    <div class="hero-actions">
      <button class="btn btn-prominent btn-lg power" data-act="power"${L.disabled ? ' disabled' : ''}>${icon('power')}<span>${powerLabel(L)}</span></button>
      <button class="btn" data-act="nextEffect">${icon('wand')}<span>Next effect</span></button>
      <button class="btn" data-act="sheet" data-sheet="timer">${icon('moon')}<span class="num">${left ? `Off in ${left}` : 'Sleep timer'}</span></button>
    </div>
  </section>`;
}

// Sockets are list rows with a switch: the row names the socket, the switch is its state.
export function socketTiles() {
  const T = targetState();
  if (T.kind !== 'unit') return multi() ? '<h2>Sockets</h2><p class="note">Sockets belong to one device. Pick a device to use them.</p>' : '';
  const relays = T.first.relays.filter((r) => r.enabled);
  if (!relays.length) return '';
  return `<h2>Sockets</h2><ul class="list">${relays.map((r) => `
    <li class="row"><span class="ico">${icon('plug')}</span><span class="t"><b id="sock${r.ch}">${esc(r.name)}</b><span>${r.on ? 'On' : 'Off'}</span></span>
    <button class="switch" role="switch" aria-checked="${!!r.on}" aria-labelledby="sock${r.ch}" data-act="relay" data-ch="${r.ch}"><span></span></button></li>`).join('')}</ul>`;
}

// Effect tiles follow the Lightwright scene pattern: the colours sit on the stage (.art) and the name on the
// surface (.cap), so the label always has the theme's own contrast, whatever colours the user picks.
export function effectTile(e, L = lightSummary(targetState())) {
  const active = L.pressed === true && L.effect === e.n;
  const editable = ui.editEffects && targetState().kind === 'unit';
  const art = `linear-gradient(135deg, ${stageColor(e.colors[0])}, ${stageColor(e.colors[1])})`;
  return `<button class="scene effect" data-act="${editable ? 'editEffect' : 'effect'}" data-n="${e.n}" aria-pressed="${active}"${editable ? ` aria-label="Edit ${esc(e.name)}"` : ''}>
    <span class="art" style="background:${art}"></span>
    <span class="cap"><b>${esc(e.name)}</b>${editable ? icon('edit') : active ? `<span class="status status-live">${icon('live')}<span>Playing</span></span>` : `<span class="num muted footnote">${e.n}</span>`}</span></button>`;
}

function viewLight() {
  const T = targetState();
  const L = lightSummary(T);
  const unit = T.kind === 'unit';
  const note = multi()
    ? 'LiteTunes units don\'t report their state, so what you see is what Lumitunes last sent. "Mixed" means the last commands sent to them were different. It doesn\'t mean something is wrong.'
    : 'The LiteTunes runs built-in light shows. It doesn\'t report its state, so what you see here is what Lumitunes last sent.';
  return `<h1 class="large-title page-title">Light</h1>${heroCard()}
    <div class="row between sec-head"><h2>Effects</h2>${unit ? `<button class="btn btn-plain" data-act="toggleEditEffects" aria-pressed="${ui.editEffects}">${ui.editEffects ? 'Done' : `${icon('edit')}<span>Edit</span>`}</button>` : ''}</div>
    <div class="grid auto">${T.first ? T.first.effects.map((e) => effectTile(e, L)).join('') : ''}</div>${unit ? '' : `<p class="note">Names come from ${esc(T.first?.name ?? 'the first device')}. Effect numbers match on every device.</p>`}
    <p class="note">${note}</p>
    ${socketTiles()}`;
}

function sheetTimer() {
  const opts = [[15, '15 min'], [30, '30 min'], [60, '1 hour', true], [120, '2 hours', true], [240, '4 hours', true], [480, '8 hours', true], [720, '12 hours', true]];
  return `<h3>Sleep timer</h3>
    <p class="muted subhead sheet-lead">Turns the lights off and fades out the music.${S.sleepTimer ? ` Ends in ${timerLeft()}.` : ''}</p>
    ${opts.map(([m, l, native]) => `<button class="option ${S.sleepTimer?.minutes === m ? 'selected' : ''}" data-act="timer" data-min="${m}">${icon('moon')}<span class="grow">${l}</span>${native ? '<span class="badge">On device</span>' : ''}${S.sleepTimer?.minutes === m ? icon('check') : ''}</button>`).join('')}
    ${S.sleepTimer ? `<button class="btn btn-destructive btn-wide" data-act="timer" data-min="0">Cancel timer</button>` : ''}`;
}

function sheetEffect() {
  const e = targetState().first.effects[ui.sheet.n - 1];
  return `<h3>Effect #${e.n}</h3><div class="stack">
    <label class="form-field"><span>Name</span><input type="text" id="effName" value="${esc(e.name)}"></label>
    <div class="grid cols-2"><label class="form-field"><span>Colour 1</span><input type="color" id="effC1" value="${esc(e.colors[0])}"></label>
    <label class="form-field"><span>Colour 2</span><input type="color" id="effC2" value="${esc(e.colors[1])}"></label></div>
    <div class="row between"><span id="effFavLabel">Show on Home</span><button class="switch" role="switch" id="effFav" aria-labelledby="effFavLabel" aria-checked="${!!e.favorite}" data-act="flip"><span></span></button></div>
    <button class="btn btn-prominent btn-wide" data-act="saveEffect">Save</button></div>`;
}

// ------------------------------------------------------------------ Stop
// One tap, no confirmation: every light off (all devices, whatever the target) and the music paused. The toast
// offers the way back, from a snapshot of what was on. Pure planner, so the test can check the requests.
export function stopPlan(state = S) {
  const units = state.devices?.length ? state.devices : [];
  const many = units.length > 1;
  const was = { lights: units.filter((u) => u.light?.on).map((u) => ({ id: u.id, n: u.light.effect || 1 })), music: state.player?.status === 'playing' };
  const off = many ? [['/api/actions', { actions: [{ type: 'power', on: false, device: ALL }] }]] : [['/api/light/power', { on: false }]];
  const pause = was.music ? [['/api/player/toggle', {}]] : [];
  const back = [];
  if (was.lights.length) {
    if (many) back.push(['/api/actions', { actions: was.lights.flatMap((l) => [{ type: 'power', on: true, device: l.id }, { type: 'effect', n: l.n, device: l.id }]) }]);
    else back.push(['/api/light/power', { on: true }], ['/api/light/effect', { n: was.lights[0].n }]);
  }
  if (was.music) back.push(['/api/player/toggle', {}]);
  const msg = was.music ? 'Lights off and music paused.' : 'Lights off.';
  return { stop: [...off, ...pause], back, msg };
}
async function stopAll() {
  const plan = stopPlan();
  await Promise.all(plan.stop.map(([p, b]) => post(p, b)));
  const restore = async () => { for (const [p, b] of plan.back) await post(p, b); toast('Turned back on.'); };
  toast(plan.msg, false, plan.back.length ? { label: 'Turn back on', run: restore } : null);
}

registerView('light', viewLight);
registerSheet('timer', sheetTimer);
registerSheet('effect', sheetEffect);
registerActions({
  stopAll: () => stopAll(),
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
