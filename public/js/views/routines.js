// Routines view: scenes, schedules and the step editor sheet.
import { esc, S, ui, api, post, toast } from '../core.js';
import { icon } from '../icons.js';
import { registerView, registerSheet, registerActions, renderSheet, openSheet, closeSheet } from '../render.js';

const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function describeDays(days) {
  if (!days?.length || days.length === 7) return 'Every day';
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return 'Weekdays';
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'Weekends';
  return days.map((d) => DAY_NAMES[d]).join(', ');
}

function viewRoutines() {
  return `<div class="row between"><h2>Scenes</h2><button class="chip" data-act="editScene">${icon('plus')} New scene</button></div>
    <div class="grid auto">${S.scenes.map((s) => `<div class="tile"><span class="ico">${esc(s.icon || '✨')}</span>
      <div class="label">${esc(s.name)}</div><div class="sub">${s.actions.length} step${s.actions.length === 1 ? '' : 's'}</div>
      <div class="row"><button class="btn primary" style="flex:1;min-height:36px" data-act="scene" data-id="${esc(s.id)}">Run</button><button class="icon-btn" data-act="editScene" data-id="${esc(s.id)}" aria-label="Edit ${esc(s.name)}">${icon('edit')}</button></div></div>`).join('')}</div>
    <div class="row between"><h2>Schedules</h2><button class="chip" data-act="editSchedule">${icon('plus')} New schedule</button></div>
    <div class="stack">${S.schedules.map((s) => `<div class="card row">
      <button class="grow" style="text-align:left" data-act="editSchedule" data-id="${esc(s.id)}"><div style="font-size:26px;font-weight:800;font-variant-numeric:tabular-nums">${esc(s.time)}</div><div class="muted small">${esc(s.name)} · ${describeDays(s.days)}</div></button>
      <button class="switch" role="switch" aria-checked="${!!s.enabled}" aria-label="Enable ${esc(s.name)}" data-act="toggleSchedule" data-id="${esc(s.id)}"></button></div>`).join('') || '<div class="empty">No schedules yet. Try a wake-up alarm that fades the music in.</div>'}</div>
    <p class="note" style="margin-top:14px">Schedules run on the Lumitunes server in its time zone (set <code>TZ</code> in Docker). The device's own timer only supports 1, 2, 4, 8 and 12 hours.</p>`;
}

const ACTION_TYPES = {
  power: 'Light power', effect: 'Light effect', relay: 'Socket', relaysAll: 'All sockets', play: 'Play music', stop: 'Stop music',
  volume: 'Set volume', volumeRamp: 'Fade volume', sleep: 'Sleep timer', scene: 'Run scene', wait: 'Wait',
};
function actionParams(a, i) {
  const sel = (name, opts, val) => `<select data-ap="${i}" data-k="${name}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const num = (name, val, ph) => `<input type="number" data-ap="${i}" data-k="${name}" value="${esc(val ?? '')}" placeholder="${ph}">`;
  switch (a.type) {
    case 'power': case 'relaysAll': return sel('on', [['true', 'On'], ['false', 'Off']], a.on);
    case 'effect': return sel('n', S.effects.map((e) => [e.n, e.name]), a.n);
    case 'relay': return `<div class="row">${sel('ch', S.relays.map((r) => [r.ch, r.name]), a.ch)}${sel('on', [['true', 'On'], ['false', 'Off']], a.on)}</div>`;
    case 'play': return a.source === 'url' ? `<input type="url" data-ap="${i}" data-k="url" value="${esc(a.url || '')}" placeholder="Stream URL">` : sel('source', [['library-shuffle', 'Library, shuffled'], ['library-all', 'Library in order'], ['url', 'Stream URL…']], a.source);
    case 'volume': return num('value', a.value, '0–100');
    case 'volumeRamp': return `<div class="row">${num('to', a.to, 'to %')}${num('minutes', a.minutes, 'min')}</div>`;
    case 'sleep': return num('minutes', a.minutes, 'minutes');
    case 'scene': return sel('id', S.scenes.map((s) => [s.id, s.name]), a.id);
    case 'wait': return num('seconds', a.seconds, 'seconds');
    default: return '<span></span>';
  }
}
function sheetEditor() {
  const e = ui.sheet.draft;
  const isSched = ui.sheet.kind === 'schedules';
  return `<h3>${e.id ? 'Edit' : 'New'} ${isSched ? 'schedule' : 'scene'}</h3>
    <div class="stack">
      <div class="row">${isSched ? '' : `<input type="text" data-d="icon" value="${esc(e.icon || '')}" style="width:64px;text-align:center" aria-label="Icon (emoji)">`}<input type="text" data-d="name" value="${esc(e.name || '')}" placeholder="Name" aria-label="Name"></div>
      ${isSched ? `<input type="time" data-d="time" value="${esc(e.time || '07:00')}" aria-label="Time">
        <div class="days" role="group" aria-label="Days">${DAYS.map((l, d) => `<button type="button" aria-pressed="${(e.days || []).includes(d)}" aria-label="${DAY_NAMES[d]}" data-act="day" data-day="${d}">${l}</button>`).join('')}</div>
        <p class="muted small" style="margin:0">${describeDays(e.days)}</p>` : ''}
      <h2 style="margin-top:8px">Steps</h2>
      ${e.actions.map((a, i) => `<div class="action-row"><select data-atype="${i}" aria-label="Step ${i + 1}">${Object.entries(ACTION_TYPES).map(([k, l]) => `<option value="${k}" ${a.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${actionParams(a, i)}<button class="icon-btn" data-act="delAction" data-i="${i}" aria-label="Remove step">${icon('x')}</button></div>`).join('')}
      <button class="btn" data-act="addAction">${icon('plus')} Add step</button>
      <div class="row"><button class="btn primary grow" data-act="saveEditor">Save</button>${e.id ? `<button class="btn danger" data-act="deleteEditor">${icon('trash')}</button>` : ''}</div>
    </div>`;
}

function openEditor(kind, id) {
  const src = id ? S[kind].find((x) => x.id === id) : null;
  const draft = src ? JSON.parse(JSON.stringify(src)) : (kind === 'schedules'
    ? { name: '', enabled: true, time: '07:00', days: [1, 2, 3, 4, 5], actions: [{ type: 'power', on: true }] }
    : { name: '', icon: '✨', actions: [{ type: 'power', on: true }, { type: 'effect', n: 1 }] });
  draft.days ??= [];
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
      a[k] = k === 'on' ? el.value === 'true' : ['n', 'ch', 'value', 'to', 'minutes', 'seconds'].includes(k) ? Number(el.value) : el.value;
      if (k === 'source') renderSheet();
    }
  }
}
export function handleChange(el) {
    if (el.dataset.atype !== undefined) { ui.sheet.draft.actions[Number(el.dataset.atype)] = { type: el.value }; renderSheet(); }
}

registerView('routines', viewRoutines);
registerSheet('editor', sheetEditor);
registerActions({
  scene: async (d) => { await post(`/api/scenes/${encodeURIComponent(d.id)}/run`); toast('Scene started'); },
  editScene: (d) => openEditor('scenes', d.id),
  editSchedule: (d) => openEditor('schedules', d.id),
  toggleSchedule: (d) => { const s = S.schedules.find((x) => x.id === d.id); return api('PUT', `/api/schedules/${encodeURIComponent(d.id)}`, { enabled: !s.enabled }); },
  day: (d) => { const e = ui.sheet.draft; const n = Number(d.day); e.days = e.days.includes(n) ? e.days.filter((x) => x !== n) : [...e.days, n].sort(); renderSheet(); },
  addAction: () => { ui.sheet.draft.actions.push({ type: 'power', on: true }); renderSheet(); },
  delAction: (d) => { ui.sheet.draft.actions.splice(Number(d.i), 1); renderSheet(); },
  saveEditor: async () => {
    const { kind, draft } = ui.sheet;
    if (!draft.name?.trim()) { toast('Give it a name', true); return; }
    await (draft.id ? api('PUT', `/api/${kind}/${encodeURIComponent(draft.id)}`, draft) : post(`/api/${kind}`, draft));
    closeSheet(); toast('Saved');
  },
  deleteEditor: async () => { const { kind, draft } = ui.sheet; await api('DELETE', `/api/${kind}/${encodeURIComponent(draft.id)}`); closeSheet(); },
});
