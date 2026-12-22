// Routines view: scenes, schedules and the step editor sheet.
import { esc, S, ui, api, post, toast, maEnabled } from '../core.js';
import { icon, sceneIcon, SCENE_ICONS, DEFAULT_SCENE_ICON } from '../icons.js';
import { registerView, registerSheet, registerActions, renderSheet, openSheet, closeSheet } from '../render.js';
import { multi, unitById, groupById } from '../target.js';

const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function describeDays(days) {
  if (!days?.length || days.length === 7) return 'Every day';
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return 'Weekdays';
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'Weekends';
  return days.map((d) => DAY_NAMES[d]).join(', ');
}

function viewRoutines() {
  return `<h1 class="large-title page-title">Routines</h1>
    <div class="row between sec-head"><h2>Scenes</h2><button class="btn btn-plain" data-act="editScene">${icon('plus')}<span>New scene</span></button></div>
    <div class="grid auto">${S.scenes.map((s) => `<div class="card tile"><span class="ico">${icon(sceneIcon(s.icon))}</span>
      <div class="headline">${esc(s.name)}</div><div class="sub footnote muted">${s.actions.length} step${s.actions.length === 1 ? '' : 's'}</div>
      <div class="row"><button class="btn grow" data-act="scene" data-id="${esc(s.id)}">Run</button><button class="icon-btn" data-act="editScene" data-id="${esc(s.id)}" aria-label="Edit ${esc(s.name)}">${icon('edit')}</button></div></div>`).join('')}</div>
    <div class="row between sec-head"><h2>Schedules</h2><button class="btn btn-plain" data-act="editSchedule">${icon('plus')}<span>New schedule</span></button></div>
    <div class="stack">${S.schedules.map((s) => `<div class="card row">
      <button class="grow sched-main" data-act="editSchedule" data-id="${esc(s.id)}"><div class="sched-time">${esc(s.time)}</div><div class="muted subhead">${esc(s.name)} · ${describeDays(s.days)}</div></button>
      <button class="switch" role="switch" aria-checked="${!!s.enabled}" aria-label="Enable ${esc(s.name)}" data-act="toggleSchedule" data-id="${esc(s.id)}"><span></span></button></div>`).join('') || '<div class="empty">No schedules yet. Try a wake-up alarm that fades the music in.</div>'}</div>
    <p class="note">Schedules run on the Lumitunes server in its time zone (set <code>TZ</code> in Docker). The device's own timer only supports 1, 2, 4, 8 and 12 hours.</p>`;
}

// Steps the server routes by device (UX spec 8). Music, scene and wait steps ignore it, so they never show it.
const DEVICE_STEPS = ['power', 'effect', 'relay', 'relaysAll', 'sleep', 'maPlay', 'maTransport', 'maVolume'];
// Names shown in a step come from one unit: its own device, the first member of a group, or the first device for All.
function namesUnit(dev) {
  if (!dev) return S.devices.find((u) => u.id === S.defaultDevice) ?? S.devices[0];
  if (dev === '*') return S.devices[0];
  const g = groupById(dev);
  return g ? unitById(g.members[0]?.device) ?? S.devices[0] : unitById(dev) ?? S.devices[0];
}
function relayChoices(dev) {
  if (dev === '*' || groupById(dev)) return [1, 2, 3, 4, 5, 6].map((ch) => [ch, `Socket ${ch}`]);
  return namesUnit(dev).relays.map((r) => [r.ch, r.name]);
}

const ACTION_TYPES = {
  power: 'Light power', effect: 'Light effect', relay: 'Socket', relaysAll: 'All sockets', play: 'Play music', stop: 'Stop music',
  volume: 'Set volume', volumeRamp: 'Fade volume', sleep: 'Sleep timer', scene: 'Run scene', wait: 'Wait',
  maPlay: 'Play on Music Assistant', maTransport: 'Music Assistant transport', maVolume: 'Music Assistant volume',
};
const MA_STEPS = ['maPlay', 'maTransport', 'maVolume'];
// New steps start with values the server accepts (a select shows its first option even when the draft has no value).
const STEP_DEFAULTS = { maPlay: () => ({ uri: '' }), maTransport: () => ({ action: 'toggle' }), maVolume: () => ({ value: 30 }) };
const MA_TRANSPORT = [['play', 'Play'], ['pause', 'Pause'], ['toggle', 'Play or pause'], ['stop', 'Stop'], ['next', 'Next track'], ['prev', 'Previous track'], ['seek', 'Seek to…']];
// The Music Assistant step types are offered only when Music Assistant is on (or a saved step already uses one).
const typeChoices = (a) => Object.entries(ACTION_TYPES).filter(([k]) => !MA_STEPS.includes(k) || maEnabled() || a.type === k);
function actionParams(a, i) {
  const sel = (name, opts, val, label) => `<select data-ap="${i}" data-k="${name}"${label ? ` aria-label="${esc(label)}"` : ''}>${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const num = (name, val, ph, label) => `<input type="number" data-ap="${i}" data-k="${name}" value="${esc(val ?? '')}" placeholder="${ph}"${label ? ` aria-label="${esc(label)}"` : ''}>`;
  switch (a.type) {
    case 'power': case 'relaysAll': return sel('on', [['true', 'On'], ['false', 'Off']], a.on);
    case 'effect': return sel('n', namesUnit(a.device).effects.map((e) => [e.n, e.name]), a.n);
    case 'relay': return `<div class="row">${sel('ch', relayChoices(a.device), a.ch)}${sel('on', [['true', 'On'], ['false', 'Off']], a.on)}</div>`;
    case 'play': return a.source === 'url' ? `<input type="url" data-ap="${i}" data-k="url" value="${esc(a.url || '')}" placeholder="Stream URL">` : sel('source', [['library-shuffle', 'Library, shuffled'], ['library-all', 'Library in order'], ['url', 'Stream URL…']], a.source);
    case 'volume': return num('value', a.value, '0–100');
    case 'volumeRamp': return `<div class="row">${num('to', a.to, 'to %')}${num('minutes', a.minutes, 'min')}</div>`;
    case 'sleep': return num('minutes', a.minutes, 'minutes');
    case 'scene': return sel('id', S.scenes.map((s) => [s.id, s.name]), a.id);
    case 'wait': return num('seconds', a.seconds, 'seconds');
    case 'maPlay': return `<div class="stack"><input type="text" data-ap="${i}" data-k="uri" value="${esc(a.uri || '')}" placeholder="spotify://playlist/…" aria-label="Music Assistant link" autocomplete="off" autocapitalize="off" spellcheck="false">
      <div class="row">${sel('enqueue', [['false', 'Replace the queue'], ['true', 'Add to the queue']], !!a.enqueue, 'Queue behaviour')}${sel('radioMode', [['false', 'Play it'], ['true', 'Start radio']], !!a.radioMode, 'Play or start radio')}</div></div>`;
    case 'maTransport': return `<div class="row">${sel('action', MA_TRANSPORT, a.action, 'Transport action')}${a.action === 'seek' ? num('seconds', a.seconds, 'seconds', 'Seek to (seconds)') : ''}</div>`;
    case 'maVolume': return num('value', a.value, '0–100', 'Volume (0 to 100)');
    default: return '<span></span>';
  }
}
// Device select and stagger for a step (multi only). Stagger shows only for All devices; a group uses its own delays.
function stepTarget(a, i) {
  if (!multi() || !DEVICE_STEPS.includes(a.type)) return '';
  const dev = a.device ?? '';
  const known = dev === '' || dev === '*' || !!unitById(dev) || !!groupById(dev);
  const g = groupById(dev);
  const opts = [`<option value="" ${dev === '' ? 'selected' : ''}>Default device</option>`,
    ...S.devices.map((u) => `<option value="${esc(u.id)}" ${dev === u.id ? 'selected' : ''}>${esc(u.name)}</option>`)];
  if (S.groups.length) opts.push(`<optgroup label="Groups">${S.groups.map((x) => `<option value="${esc(x.id)}" ${dev === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>`);
  opts.push(`<option value="*" ${dev === '*' ? 'selected' : ''}>All devices</option>`);
  if (!known) opts.push(`<option value="${esc(dev)}" selected disabled>Missing device (${esc(dev)})</option>`);
  const stagger = dev === '*';
  return `<div class="action-target ${stagger ? 'with-stagger' : ''}">
    <label class="form-field"><span>Device</span><select data-adev="${i}" data-id="adev-${i}">${opts.join('')}</select></label>
    ${stagger ? `<label class="form-field"><span>Stagger (ms)</span><input type="number" inputmode="numeric" min="0" max="5000" step="10" placeholder="0" value="${esc(a.staggerMs ?? '')}" data-astagger="${i}" aria-describedby="hint-stagger-${i}"></label><p class="muted small" id="hint-stagger-${i}" style="grid-column:1/-1">Gap between devices. 0 starts them all together.</p>` : ''}
    ${g ? `<p class="muted small">Uses the group's delays: ${esc(g.members.map((m) => m.offsetMs).join(', '))} ms.</p>` : ''}
    ${known ? '' : `<p class="note status-error" role="status">This device was removed. Pick another, or this step will fail.</p>`}
  </div>`;
}

// The scene icon picker: a radio group of glyphs, arrow keys move the choice (data-rove), one tab stop.
function iconPicker(cur) {
  return `<div><p class="muted small field-label" id="iconPickLabel">Icon</p>
    <div class="icon-pick" role="radiogroup" aria-labelledby="iconPickLabel" data-rove>${SCENE_ICONS.map(([n, label]) => `<button type="button" role="radio" aria-checked="${n === cur}" tabindex="${n === cur ? 0 : -1}" aria-label="${label}" data-act="pickIcon" data-icon="${n}" data-id="icon-${n}">${icon(n)}</button>`).join('')}</div></div>`;
}

function sheetEditor() {
  const e = ui.sheet.draft;
  const isSched = ui.sheet.kind === 'schedules';
  return `<h3>${e.id ? 'Edit' : 'New'} ${isSched ? 'schedule' : 'scene'}</h3>
    <div class="stack">
      <input type="text" data-d="name" value="${esc(e.name || '')}" placeholder="Name" aria-label="Name">
      ${isSched ? '' : iconPicker(sceneIcon(e.icon))}
      ${isSched ? `<input type="time" data-d="time" value="${esc(e.time || '07:00')}" aria-label="Time">
        <div class="days" role="group" aria-label="Days">${DAYS.map((l, d) => `<button type="button" aria-pressed="${(e.days || []).includes(d)}" aria-label="${DAY_NAMES[d]}" data-act="day" data-day="${d}">${l}</button>`).join('')}</div>
        <p class="muted small" style="margin:0">${describeDays(e.days)}</p>` : ''}
      <h2 style="margin-top:8px">Steps</h2>
      ${e.actions.map((a, i) => `<div class="action-row${MA_STEPS.includes(a.type) ? ' ma-step' : ''}"><select data-atype="${i}" aria-label="Step ${i + 1}">${typeChoices(a).map(([k, l]) => `<option value="${k}" ${a.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${actionParams(a, i)}<button class="icon-btn" data-act="delAction" data-i="${i}" aria-label="Remove step">${icon('x')}</button></div>${stepTarget(a, i)}`).join('')}
      <button class="btn" data-act="addAction">${icon('plus')} Add step</button>
      <div class="row"><button class="btn btn-prominent grow" data-act="saveEditor">Save</button>${e.id ? `<button class="btn btn-destructive" data-act="deleteEditor" aria-label="Delete ${esc(e.name || (isSched ? 'schedule' : 'scene'))}">${icon('trash')}</button>` : ''}</div>
    </div>`;
}

function openEditor(kind, id) {
  const src = id ? S[kind].find((x) => x.id === id) : null;
  const draft = src ? JSON.parse(JSON.stringify(src)) : (kind === 'schedules'
    ? { name: '', enabled: true, time: '07:00', days: [1, 2, 3, 4, 5], actions: [{ type: 'power', on: true }] }
    : { name: '', icon: DEFAULT_SCENE_ICON, actions: [{ type: 'power', on: true }, { type: 'effect', n: 1 }] });
  draft.days ??= [];
  if (kind === 'scenes') draft.icon = sceneIcon(draft.icon); // an old emoji becomes its glyph, and is saved as one
  openSheet({ type: 'editor', kind, draft });
}

// Delegated input/change handlers, called from app.js.
export function handleInput(el) {
  if (ui.sheet?.type === 'editor') {
    const d = ui.sheet.draft;
    if (el.dataset.d) d[el.dataset.d] = el.value;
    if (el.dataset.ap !== undefined) {
      const a = d.actions[Number(el.dataset.ap)];
      const k = el.dataset.k;
      a[k] = ['on', 'enqueue', 'radioMode'].includes(k) ? el.value === 'true' : ['n', 'ch', 'value', 'to', 'minutes', 'seconds'].includes(k) ? Number(el.value) : el.value;
      if (k === 'source') renderSheet();
      if (a.type === 'maPlay' && !a[k] && ['enqueue', 'radioMode'].includes(k)) delete a[k]; // optional booleans stay out of the payload when off
      if (a.type === 'maTransport' && k === 'action') { if (a.action !== 'seek') delete a.seconds; else a.seconds ??= 0; renderSheet(); }
    }
    if (el.dataset.astagger !== undefined) {
      const a = d.actions[Number(el.dataset.astagger)];
      const v = el.value.trim();
      if (v === '') delete a.staggerMs; else a.staggerMs = Number(v);
    }
  }
}
export function handleChange(el) {
  if (ui.sheet?.type !== 'editor') return;
  if (el.dataset.atype !== undefined) {
    // A new step type keeps the device only if the new type supports one.
    const i = Number(el.dataset.atype); const prev = ui.sheet.draft.actions[i];
    const next = { type: el.value, ...(STEP_DEFAULTS[el.value]?.() ?? {}) };
    if (DEVICE_STEPS.includes(el.value) && prev.device !== undefined) next.device = prev.device;
    ui.sheet.draft.actions[i] = next; renderSheet();
  }
  if (el.dataset.adev !== undefined) {
    const a = ui.sheet.draft.actions[Number(el.dataset.adev)];
    if (el.value) a.device = el.value; else delete a.device;
    if (a.device !== '*') delete a.staggerMs;
    renderSheet();
  }
}

registerView('routines', viewRoutines);
registerSheet('editor', sheetEditor);
registerActions({
  scene: async (d) => { await post(`/api/scenes/${encodeURIComponent(d.id)}/run`); toast('Scene started'); },
  editScene: (d) => openEditor('scenes', d.id),
  editSchedule: (d) => openEditor('schedules', d.id),
  toggleSchedule: (d) => { const s = S.schedules.find((x) => x.id === d.id); return api('PUT', `/api/schedules/${encodeURIComponent(d.id)}`, { enabled: !s.enabled }); },
  day: (d) => { const e = ui.sheet.draft; const n = Number(d.day); e.days = e.days.includes(n) ? e.days.filter((x) => x !== n) : [...e.days, n].sort(); renderSheet(); },
  pickIcon: (d) => { ui.sheet.draft.icon = sceneIcon(d.icon); ui.sheet.focusId = `icon-${ui.sheet.draft.icon}`; renderSheet(); },
  addAction: () => { ui.sheet.draft.actions.push({ type: 'power', on: true }); renderSheet(); },
  delAction: (d) => { ui.sheet.draft.actions.splice(Number(d.i), 1); renderSheet(); },
  saveEditor: async () => {
    const { kind, draft } = ui.sheet;
    if (!draft.name?.trim()) { toast('Give it a name', true); return; }
    if (draft.actions.some((a) => a.type === 'maPlay' && !a.uri?.trim())) { toast('Enter a Music Assistant link like spotify://playlist/…', true); return; }
    await (draft.id ? api('PUT', `/api/${kind}/${encodeURIComponent(draft.id)}`, draft) : post(`/api/${kind}`, draft));
    closeSheet(); toast('Saved');
  },
  deleteEditor: async () => { const { kind, draft } = ui.sheet; await api('DELETE', `/api/${kind}/${encodeURIComponent(draft.id)}`); closeSheet(); },
});
