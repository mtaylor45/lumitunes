// Multi-device UI (design S02 section 5, UX spec 3-5, 7, 9): the switcher sheet, the Devices & groups card,
// the Add and Edit device sheets and the group editor. Only shown when there are two or more devices.
import { $, esc, S, ui, api, request, toast } from '../core.js';
import { icon } from '../icons.js';
import { registerSheet, registerActions, registerForm, renderSheet, renderView, openSheet, closeSheet, render } from '../render.js';
import { ALL, multi, unitsOf, unitById, groupsOf, groupById, targetName, setTarget, lightSummary, unitStatus, effectName, countOf } from '../target.js';

const WARN_IP = '10.10.10.254';
const LIMIT = "You've reached the limit of 16 devices.";
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOSTNAME = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const toInt = (v) => (String(v ?? '').trim() === '' ? NaN : Number(String(v).trim()));
const isPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;
const hostLine = (u) => (Number(u.port) === 48899 ? u.host : `${u.host}:${u.port}`);
const nameClash = (name) => `There is already a device or group called "${name}". Pick another name.`;
const stepsUsing = (id) => [...(S.scenes ?? []), ...(S.schedules ?? [])].reduce((n, x) => n + (x.actions ?? []).filter((a) => a.device === id).length, 0);
const stepsText = (n) => `${n} routine step${n === 1 ? ' uses' : 's use'} it and will stop working.`;

function nameTaken(name, self = {}) {
  const n = name.trim().toLowerCase();
  return unitsOf().some((u) => u.id !== self.unit && u.name.trim().toLowerCase() === n)
    || groupsOf().some((g) => g.id !== self.group && g.name.trim().toLowerCase() === n);
}

// The 10.10.10.254 notice (UX spec 4.3). `details` collapses it, as in the Devices & groups card.
function warnBox(details = false) {
  const body = `<p>A LiteTunes on its own WiFi network is always at <b>10.10.10.254</b>. Every unit left that way has the same address, so Lumitunes can't use them together.</p>
    <p>To fix it, one unit at a time:</p>
    <ol><li>Join that LiteTunes' WiFi network on your phone or laptop.</li><li>Open <code>http://10.10.10.254</code> and switch it to client (bridge) mode on your home WiFi.</li><li>Note the new IP address, then enter it here.</li></ol>
    <p class="muted small">Tip: reserve each address in your router so it doesn't change.</p>`;
  return details
    ? `<details class="note warn"><summary><b>Each LiteTunes needs its own address</b></summary>${body}</details>`
    : `<div class="note warn"><p><b>Each LiteTunes needs its own address</b></p>${body}</div>`;
}

// ------------------------------------------------------------------ device form fields (add and edit)
function field(sh, key, label, { value = '', ph = '', hint = '', type = 'text', mode = '' }) {
  const err = sh.errors?.[key];
  const ids = [hint ? `hint-${key}` : '', err ? `err-${key}` : ''].filter(Boolean).join(' ');
  return `<div class="fieldset"><label class="form-field"><span>${label}</span><input type="${type}" data-f="${key}" data-id="${key}" value="${esc(value)}" placeholder="${esc(ph)}" autocomplete="off" ${mode} ${err ? 'aria-invalid="true"' : ''} ${ids ? `aria-describedby="${ids}"` : ''}></label>
    ${hint ? `<p class="muted small" id="hint-${key}">${esc(hint)}</p>` : ''}${err ? `<p class="field-error" id="err-${key}">${esc(err)}</p>` : ''}</div>`;
}
function deviceFields(sh) {
  const d = sh.draft; const e = sh.errors ?? {};
  const num = 'inputmode="numeric"';
  return `${field(sh, 'name', 'Name', { value: d.name, ph: 'Roof', hint: 'Shown in the device list.', mode: 'maxlength="40"' })}
    ${field(sh, 'host', 'IP address', { value: d.host, ph: '192.168.1.50', hint: 'Its address on your home WiFi, not 10.10.10.254.', mode: 'inputmode="decimal" autocapitalize="none" spellcheck="false"' })}
    <div id="warn-host">${d.host.trim() === WARN_IP ? warnBox() : ''}</div>
    <details class="moreopts" data-more ${sh.more || e.port || e.localPort || e.tcpPort ? 'open' : ''}><summary>More options</summary>
      ${field(sh, 'port', 'UDP port', { value: d.port, type: 'number', mode: num, hint: 'Leave this unless your setup is unusual.' })}
      ${field(sh, 'localPort', 'Local UDP port', { value: d.localPort, type: 'number', mode: num, hint: '0 means automatic. If socket or sound readings never arrive, give each device its own number.' })}
      ${field(sh, 'tcpPort', 'PCM TCP port', { value: d.tcpPort, type: 'number', mode: num, hint: 'Used when streaming raw audio.' })}
    </details>`;
}

// Client-side rules first, in the order of UX spec 4.2. The server repeats the clash rules as 409s.
function checkDevice(d, selfId) {
  const e = {};
  const name = (d.name ?? '').trim(); const host = (d.host ?? '').trim();
  const port = toInt(d.port); const local = toInt(d.localPort); const tcp = toInt(d.tcpPort);
  if (!name) e.name = 'Give it a name, like Roof.';
  else if (nameTaken(name, { unit: selfId })) e.name = nameClash(name);
  if (!host) e.host = 'Enter its IP address, like 192.168.1.50.';
  else if (/\s/.test(host) || !(IPV4.test(host) || HOSTNAME.test(host))) e.host = "That doesn't look like an IP address. Use numbers like 192.168.1.50.";
  if (!isPort(port)) e.port = 'Use a port from 1 to 65535.';
  if (!(local === 0 || isPort(local))) e.localPort = 'Use 0 or a port from 1 to 65535.';
  if (!isPort(tcp)) e.tcpPort = 'Use a port from 1 to 65535.';
  if (!e.host && isPort(port)) {
    const dup = unitsOf().find((u) => u.id !== selfId && u.host === host && Number(u.port) === port);
    if (dup) e.host = host === WARN_IP ? `${dup.name} is also at 10.10.10.254. Devices left on their own WiFi can't be used together.` : `${dup.name} already uses ${host}:${port}. Each device needs its own address.`;
  }
  if (!e.localPort && local > 0) {
    const dup = unitsOf().find((u) => u.id !== selfId && Number(u.localPort) === local);
    if (dup) e.localPort = `Local port ${local} is already used by ${dup.name}. Use 0 for automatic, or a different number.`;
  }
  return e;
}

// Maps a 409 from the server onto the field it concerns (UX spec 9.2).
function serverClash(msg, name) {
  let m = msg.match(/^(.+):(\d+) is already used by device (\S+)$/);
  if (m) {
    const other = unitById(m[3])?.name ?? 'Another device';
    return { field: 'host', text: m[1] === WARN_IP ? `${other} is also at 10.10.10.254. Devices left on their own WiFi can't be used together.` : `${other} already uses ${m[1]}:${m[2]}. Each device needs its own address.` };
  }
  m = msg.match(/^Local port (\d+) is already used by device (\S+)$/);
  if (m) return { field: 'localPort', text: `Local port ${m[1]} is already used by ${unitById(m[2])?.name ?? 'another device'}. Use 0 for automatic, or a different number.` };
  if (/already in use/.test(msg)) return { field: 'name', text: nameClash(name) };
  if (/At most 16/.test(msg)) return { text: LIMIT };
  return { text: 'That address or port is already used by another device.' };
}

// Used by the forms and the group editor. Returns the response for any HTTP status, or null after a network failure.
async function sendFor(sh, method, path, body) {
  try { return await request(method, path, body); } catch (e) {
    sh.busy = false; sh.chasing = false; sh.formError = e.message; sh.focusId = 'submit'; renderSheet(); return null;
  }
}

function showErrors(sh, errors, order) {
  sh.errors = errors; sh.formError = null; sh.busy = false;
  if (errors.port || errors.localPort || errors.tcpPort) sh.more = true;
  sh.focusId = order.find((k) => errors[k]) ?? 'submit';
  renderSheet();
}

function setField(d, el) {
  if (el.dataset.gi !== undefined) { const m = d.members?.[Number(el.dataset.gi)]; if (m) m.offsetMs = el.value; return; }
  if (el.dataset.f === 'effect') d.effect = Number(el.value);
  else d[el.dataset.f] = el.value;
}
const syncFields = (root, d) => root.querySelectorAll('[data-f],[data-gi]').forEach((el) => setField(d, el));

// ------------------------------------------------------------------ Devices & groups card (Settings, multi only)
export function devicesCard() {
  const units = unitsOf();
  const full = units.length >= 16;
  const unitItem = (u) => {
    const st = unitStatus(u);
    return `<li><span class="thumb">${icon('bulb')}</span><span class="main"><span class="t">${esc(u.name)}</span>${u.id === S.defaultDevice ? ' <span class="badge lg">Default</span>' : ''}
      <span class="line s">${esc(hostLine(u))}</span><span class="line s ${st.warn ? 'warn-text' : ''}">${st.warn ? `${icon('warn')} ` : ''}${esc(st.text)}</span></span>
      <button class="icon-btn" data-act="editDevice" data-id="${esc(u.id)}" data-row="${esc(u.id)}" aria-label="Edit ${esc(u.name)}">${icon('edit')}</button></li>`;
  };
  const groupItem = (g) => {
    const delays = g.members.map((m) => m.offsetMs);
    const sub = delays.every((x) => x === 0) ? `${countOf(g.members.length)} · Same time` : `${countOf(g.members.length)} · delays ${delays.join(', ')} ms`;
    return `<li><span class="thumb">${icon('group')}</span><span class="main"><span class="t">${esc(g.name)}</span><span class="line s">${esc(sub)}</span></span>
      <button class="icon-btn" data-act="editGroup" data-id="${esc(g.id)}" data-row="${esc(g.id)}" aria-label="Edit ${esc(g.name)}">${icon('edit')}</button></li>`;
  };
  return `<h2>Devices &amp; groups</h2>
    <div class="card stack">
      <ul class="list" aria-label="Devices">${units.map(unitItem).join('')}</ul>
      ${groupsOf().length ? `<ul class="list" aria-label="Groups">${groupsOf().map(groupItem).join('')}</ul>` : ''}
      ${units.some((u) => u.host === WARN_IP) ? warnBox(true) : ''}
      <div class="row wrap">
        <button class="btn grow" data-act="addDevice" data-id="addDevice" ${full ? 'disabled' : ''}>${icon('plus')} Add another LiteTunes</button>
        <button class="btn" data-act="newGroup" data-id="newGroup">New group</button>
      </div>
      ${full ? `<p class="muted small">Limit reached: 16 devices.</p>` : ''}
    </div>`;
}

// ------------------------------------------------------------------ switcher (topbar sheet)
function groupStatus(units) {
  const L = lightSummary({ kind: 'group', units, first: units[0] });
  const k = units.filter((u) => u.light.on).length;
  if (L.pressed === 'mixed') return `Mixed (${k} of ${units.length} on)`;
  if (L.pressed === true) return L.effect !== null ? `Light show · ${effectName(units[0], L.effect)}` : 'Light show · Mixed effects';
  return 'Lights off';
}
function switcherSheet() {
  const sel = ui.target ?? S.defaultDevice;
  const row = (id, title, sub, { selected = false, isDefault = false, disabled = false, warn = false, icn = 'bulb' }) => `<button type="button" class="option ${selected ? 'selected' : ''}" data-act="pickTarget" data-id="${esc(id)}" ${selected ? 'aria-current="true"' : ''} ${disabled ? 'disabled' : ''}>${icon(icn)}
    <span class="grow"><span class="opt-title">${esc(title)} ${selected ? '<span class="badge lg">Selected</span>' : ''} ${isDefault ? '<span class="badge lg">Default</span>' : ''}</span><span class="sub ${warn ? 'warn-text' : ''}">${warn ? `${icon('warn')} ` : ''}${esc(sub)}</span></span></button>`;
  const units = unitsOf().map((u) => { const st = unitStatus(u); return row(u.id, u.name, st.text, { selected: sel === u.id, isDefault: u.id === S.defaultDevice, warn: st.warn }); }).join('');
  const groups = groupsOf().map((g) => {
    const members = g.members.map((m) => unitById(m.device)).filter(Boolean);
    const sub = members.length ? `${countOf(members.length)} · ${groupStatus(members)}` : 'No devices. Add one in Settings.';
    return row(g.id, g.name, sub, { selected: sel === g.id, disabled: !members.length, icn: 'group' });
  }).join('');
  const label = (t) => (groupsOf().length ? `<p class="muted small sec-label">${t}</p>` : '');
  return `<h3 id="sheetTitle">Choose device</h3>
    ${label('Devices')}${units}
    ${groupsOf().length ? `${label('Groups')}${groups}` : ''}
    ${row(ALL, 'All devices', `${countOf(unitsOf().length)} · ${groupStatus(unitsOf())}`, { selected: sel === ALL, icn: 'speaker' })}`;
}

// ------------------------------------------------------------------ Add a LiteTunes (S2)
function addDefaults() { return { name: '', host: '', port: '48899', localPort: '0', tcpPort: '48898' }; }
export function addDevice() {
  openSheet({ type: 'addDevice', draft: addDefaults(), errors: {}, formError: null, busy: false, more: false, added: null, focus: '[data-id="name"]' });
}
function addSheet() {
  const sh = ui.sheet;
  if (sh.added) return `<h3 id="sheetTitle">Added ${esc(sh.added.name)}.</h3>
    <div class="row" style="justify-content:flex-end"><button class="btn btn-prominent" data-act="addDone" data-id="submit">Done</button></div>`;
  if (unitsOf().length >= 16) return `<h3 id="sheetTitle">Add a LiteTunes</h3><p class="note">${LIMIT}</p>`;
  const showWarn = unitsOf().some((u) => u.host === WARN_IP);
  return `<h3 id="sheetTitle">Add a LiteTunes</h3>
    ${showWarn ? warnBox() : ''}
    ${sh.formError ? `<p class="field-error" role="alert">${esc(sh.formError)}</p>` : ''}
    <form class="stack" data-form="addDevice" novalidate>
      ${deviceFields(sh)}
      <button class="btn btn-prominent btn-wide" type="submit" data-id="submit" ${sh.busy ? 'disabled aria-busy="true"' : ''}>${sh.busy ? 'Adding…' : 'Add LiteTunes'}</button>
      <button class="btn btn-wide" type="button" data-act="cancelSheet" data-id="cancel">Cancel</button>
    </form>`;
}

// ------------------------------------------------------------------ Edit device (S6)
export function editDevice(id) {
  const u = unitById(id);
  if (!u) { toast(`That device was removed.`, true); return; }
  openSheet({ type: 'editDevice', id, draft: { name: u.name, host: u.host, port: String(u.port), localPort: String(u.localPort), tcpPort: String(u.tcpPort) }, errors: {}, formError: null, busy: false, more: false, confirm: false, focus: '[data-id="name"]' });
}
function editSheet() {
  const sh = ui.sheet;
  const u = unitById(sh.id);
  if (!u) return '<h3 id="sheetTitle">Edit device</h3><p class="note">That device was removed.</p>';
  const isDefault = u.id === S.defaultDevice;
  const groupsWith = groupsOf().filter((g) => g.members.some((m) => m.device === u.id)).map((g) => g.name);
  const steps = stepsUsing(u.id);
  const confirm = `<div class="stack"><p><b>Remove ${esc(u.name)}?</b></p>
    ${groupsWith.length ? `<p class="small">It will leave these groups: ${esc(groupsWith.join(', '))}.</p>` : ''}
    ${steps ? `<p class="small">${stepsText(steps)}</p>` : ''}
    <div class="row"><button class="btn grow" data-act="cancelConfirm" data-id="cancelConfirm">Cancel</button><button class="btn btn-destructive grow" data-act="removeDevice" data-id="removeDevice">Remove ${esc(u.name)}</button></div></div>`;
  return `<h3 id="sheetTitle">Edit ${esc(u.name)}</h3>
    ${u.lastError ? `<p class="field-error">${icon('warn')} Last command didn't go through. Check the IP address and power.</p>` : ''}
    ${sh.formError ? `<p class="field-error" role="alert">${esc(sh.formError)}</p>` : ''}
    <form class="stack" data-form="editDevice" novalidate>
      ${deviceFields(sh)}
      <button class="btn btn-prominent btn-wide" type="submit" data-id="submit" ${sh.busy ? 'disabled aria-busy="true"' : ''}>${sh.busy ? 'Saving…' : 'Save'}</button>
    </form>
    <div class="stack" style="margin-top:16px">
      ${isDefault ? '' : `<button class="btn btn-wide" data-act="makeDefault" data-id="makeDefault">Make default</button>
      <p class="muted small">The default device is what Lumitunes controls when nothing else is chosen: schedules, scenes and other apps.</p>`}
      ${sh.confirm ? confirm : `<button class="btn btn-destructive btn-wide" data-act="askRemove" data-id="askRemove" ${isDefault ? 'disabled' : ''}>Remove device</button>
      ${isDefault ? '<p class="muted small">Make another device the default first.</p>' : ''}`}
    </div>`;
}

// ------------------------------------------------------------------ group editor (S7)
const groupSnap = (d) => JSON.stringify({ name: d.name.trim(), members: d.members.map((m) => [m.device, String(m.offsetMs).trim()]) });
export function newGroup() {
  openSheet({ type: 'group', draft: { id: null, name: '', members: [], gap: '150', effect: 1, addPick: '' }, saved: null, savedName: '', errors: {}, formError: null, busy: false, confirm: false, chasing: false, focus: '[data-id="name"]' });
}
export function editGroup(id) {
  const g = groupById(id);
  if (!g) { toast('That group was removed.', true); return; }
  const first = unitById(g.members[0]?.device);
  const draft = { id: g.id, name: g.name, members: g.members.map((m) => ({ device: m.device, offsetMs: String(m.offsetMs) })), gap: '150', effect: first ? first.light.effect : 1, addPick: '' };
  openSheet({ type: 'group', draft, saved: groupSnap(draft), savedName: g.name, errors: {}, formError: null, busy: false, confirm: false, chasing: false, focus: '[data-id="name"]' });
}
function previewText(d) {
  if (!d.members.length) return '';
  const nums = d.members.map((m) => toInt(m.offsetMs));
  if (nums.every((n) => n === 0)) return 'All devices play at the same time.';
  if (nums.some((n) => !Number.isFinite(n))) return '';
  const parts = d.members.map((m, i) => `${i + 1} ${unitById(m.device)?.name ?? 'Removed'} at ${nums[i]} ms`);
  return `Plays ${parts.join(', ')}. Total ${Math.max(...nums)} ms.`;
}
function checkGroup(d) {
  const e = {};
  const name = d.name.trim();
  if (!name) e.name = 'Give the group a name, like Front yard.';
  else if (nameTaken(name, { group: d.id })) e.name = nameClash(name);
  if (!d.members.length) e.members = 'Add at least one device.';
  else if (d.members.some((m) => !unitById(m.device))) e.members = 'Remove the missing device and save again.';
  d.members.forEach((m, i) => {
    const s = String(m.offsetMs).trim();
    if (!/^-?\d+$/.test(s)) e[`delay-${i}`] = 'Enter whole milliseconds, like 150.';
    else if (Number(s) < 0 || Number(s) > 10000) e[`delay-${i}`] = 'Use 0 to 10000 ms (10 seconds).';
  });
  return e;
}
function memberRow(m, i, sh) {
  const u = unitById(m.device);
  const name = u?.name ?? 'Removed';
  const last = sh.draft.members.length - 1;
  const err = sh.errors?.[`delay-${i}`];
  return `<div class="member" role="group" aria-label="${esc(name)}">
    <div class="row"><span class="grow ellipsis semibold">${esc(name)}</span>${u ? '' : '<span class="badge lg">Removed</span>'}
      <button class="icon-btn up" data-act="grpUp" data-i="${i}" data-id="up-${i}" aria-label="Move ${esc(name)} up" ${i === 0 ? 'disabled' : ''}>${icon('chev')}</button>
      <button class="icon-btn" data-act="grpDown" data-i="${i}" data-id="down-${i}" aria-label="Move ${esc(name)} down" ${i === last ? 'disabled' : ''}>${icon('chev')}</button>
      <button class="icon-btn" data-act="grpRemove" data-i="${i}" data-id="rm-${i}" aria-label="Remove ${esc(name)} from group">${icon('x')}</button>
    </div>
    <label class="form-field delay"><span>Delay (ms)</span><input type="number" inputmode="numeric" min="0" max="10000" step="10" data-gi="${i}" data-id="delay-${i}" value="${esc(m.offsetMs)}" aria-label="Delay (ms) for ${esc(name)}" ${u ? '' : 'disabled'} ${err ? 'aria-invalid="true"' : ''}></label>
    ${i === 0 ? '<p class="muted small">The first device is usually 0.</p>' : ''}
    ${err ? `<p class="field-error" id="err-delay-${i}">${esc(err)}</p>` : ''}
  </div>`;
}
function groupSheet() {
  const sh = ui.sheet; const d = sh.draft; const e = sh.errors ?? {};
  const dirty = groupSnap(d) !== sh.saved;
  const first = unitById(d.members[0]?.device) ?? unitsOf()[0];
  const effects = first?.effects ?? [];
  const canTest = !!sh.saved && !dirty && d.members.length > 0 && !sh.chasing;
  const help = sh.chasing ? '' : !sh.saved ? 'Save the group first, then test it.' : dirty ? 'Save your changes to test them.' : '';
  const pick = unitsOf().filter((u) => !d.members.some((m) => m.device === u.id));
  const gap = toInt(d.gap);
  return `<h3 id="sheetTitle">${d.id ? `Edit ${esc(sh.savedName)}` : 'New group'}</h3>
    ${sh.formError ? `<p class="field-error" role="alert">${esc(sh.formError)}</p>` : ''}
    <div class="stack">
      <div class="fieldset"><label class="form-field"><span>Name</span><input type="text" data-f="name" data-id="name" value="${esc(d.name)}" placeholder="Front yard" maxlength="40" autocomplete="off" ${e.name ? 'aria-invalid="true" aria-describedby="err-name"' : ''}></label>${e.name ? `<p class="field-error" id="err-name">${esc(e.name)}</p>` : ''}</div>
      <h2>Members</h2>
      ${d.members.length ? d.members.map((m, i) => memberRow(m, i, sh)).join('') : '<p class="empty">No devices yet. Add one below.</p>'}
      ${pick.length ? `<div class="row wrap"><label class="form-field grow"><span>Device to add</span><select data-f="addPick" data-id="addPick"><option value="">Choose a device</option>${pick.map((u) => `<option value="${esc(u.id)}" ${d.addPick === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label><button class="btn" data-act="grpAdd" data-id="grpAdd" ${d.addPick ? '' : 'disabled'}>Add</button></div>` : (d.members.length ? '<p class="muted small">All devices are in this group.</p>' : '')}
      ${e.members ? `<p class="field-error" id="err-members">${esc(e.members)}</p>` : ''}
      <h2>Even stagger</h2>
      <div class="row wrap" style="align-items:flex-end">
        <div class="fieldset grow"><label class="form-field"><span>Gap between devices (ms)</span><input type="number" inputmode="numeric" min="0" max="5000" step="10" data-f="gap" data-id="gap" value="${esc(d.gap)}" ${e.gap ? 'aria-invalid="true" aria-describedby="err-gap"' : ''}></label>${e.gap ? `<p class="field-error" id="err-gap">${esc(e.gap)}</p>` : ''}</div>
        <button class="btn" data-act="grpApply" data-id="grpApply">Apply</button>
      </div>
      <p class="muted small">Sets delays to 0, ${esc(Number.isFinite(gap) ? gap : 0)}, ${esc(Number.isFinite(gap) ? 2 * gap : 0)}… in the order above.</p>
      <p class="muted small" id="grpPreview">${esc(previewText(d))}</p>
      <h2>Test chase</h2>
      <label class="form-field"><span>Effect</span><select data-f="effect" data-id="effect">${effects.map((x) => `<option value="${x.n}" ${x.n === d.effect ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <button class="btn btn-wide" data-act="grpTest" data-id="grpTest" aria-describedby="grpTestHelp" ${canTest ? '' : 'disabled'} ${sh.chasing ? 'aria-busy="true"' : ''}>${sh.chasing ? 'Chasing…' : 'Test chase'}</button>
      <p class="muted small" id="grpTestHelp">${help}</p>
      ${sh.confirm ? `<div class="stack"><p><b>Delete ${esc(sh.savedName)}?</b> The devices stay as they are.${stepsUsing(d.id) ? ` ${esc(stepsText(stepsUsing(d.id)))}` : ''}</p>
        <div class="row"><button class="btn grow" data-act="cancelConfirm" data-id="cancelConfirm">Cancel</button><button class="btn btn-destructive grow" data-act="grpDelete" data-id="grpDelete">Delete group</button></div></div>`
        : `<div class="row"><button class="btn btn-prominent grow" data-act="grpSave" data-id="submit" ${sh.busy ? 'disabled aria-busy="true"' : ''}>${sh.busy ? 'Saving…' : 'Save'}</button>${d.id ? `<button class="btn btn-destructive" data-act="grpAskDelete" data-id="grpAskDelete">Delete group</button>` : ''}</div>`}
    </div>`;
}
async function saveGroup(sh) {
  const d = sh.draft;
  const errors = checkGroup(d);
  if (Object.keys(errors).length) {
    const order = ['name', 'members', ...d.members.map((_, i) => `delay-${i}`)];
    showErrors(sh, errors, order.map((k) => (k === 'members' ? 'addPick' : k)));
    return;
  }
  sh.errors = {}; sh.formError = null; sh.busy = true; sh.focusId = 'submit'; renderSheet();
  const body = { name: d.name.trim(), members: d.members.map((m) => ({ device: m.device, offsetMs: toInt(m.offsetMs) })) };
  const r = d.id ? await sendFor(sh, 'PUT', `/api/groups/${encodeURIComponent(d.id)}`, body) : await sendFor(sh, 'POST', '/api/groups', body);
  if (!r) return;
  sh.busy = false;
  if (!r.ok) {
    if (r.status === 404) { closeSheet(); toast(`${d.name} was removed.`, true); return; }
    if (r.status === 409) { sh.errors = { name: nameClash(d.name) }; sh.focusId = 'name'; } else { sh.formError = r.data.error || "Couldn't save. Try again."; sh.focusId = 'submit'; }
    renderSheet(); return;
  }
  d.id = r.data.id; sh.saved = groupSnap(d); sh.savedName = d.name.trim();
  toast('Group saved');
  renderSheet();
}

// ------------------------------------------------------------------ fields, toggles, sheet wiring
// Error text for one field, updated in place: typing or blurring never re-renders the sheet, so focus stays put.
function setFieldError(el, key, msg) {
  const wrap = el.closest('.fieldset, .member');
  const id = `err-${key}`;
  wrap?.querySelector(`#${id}`)?.remove();
  const ids = (el.getAttribute('aria-describedby') || '').split(' ').filter((x) => x && x !== id);
  if (msg) {
    const p = document.createElement('p');
    p.className = 'field-error'; p.id = id; p.textContent = msg;
    wrap?.append(p);
    ids.push(id);
    el.setAttribute('aria-invalid', 'true');
  } else el.removeAttribute('aria-invalid');
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' ')); else el.removeAttribute('aria-describedby');
}

// Called from app.js on input and change. Keeps the draft current so that a re-render never loses typed values.
// Changing a field clears its error, and typing 10.10.10.254 shows the WiFi notice under the IP field (UX 4.3).
export function handleField(el) {
  const sh = ui.sheet;
  if (!sh?.draft || !el.closest?.('#sheet')) return;
  if (el.dataset.f === undefined && el.dataset.gi === undefined) return;
  setField(sh.draft, el);
  const key = el.dataset.gi !== undefined ? `delay-${el.dataset.gi}` : el.dataset.f;
  if (sh.errors?.[key]) { delete sh.errors[key]; setFieldError(el, key, null); }
  if (key === 'host') { const slot = document.getElementById('warn-host'); if (slot) slot.innerHTML = el.value.trim() === WARN_IP ? warnBox() : ''; }
  if (sh.type === 'group') { const p = $('#grpPreview'); if (p) p.textContent = previewText(sh.draft); }
}
// Host is checked when the field loses focus (UX 4.2), with the same rules as on submit.
export function handleBlur(el) {
  const sh = ui.sheet;
  if (!sh?.draft || !el.closest?.('#sheet') || el.dataset.f !== 'host') return;
  if (sh.type !== 'addDevice' && sh.type !== 'editDevice') return;
  setField(sh.draft, el);
  const msg = checkDevice(sh.draft, sh.type === 'editDevice' ? sh.id : null).host ?? null;
  sh.errors = sh.errors ?? {};
  if (msg) sh.errors.host = msg; else delete sh.errors.host;
  setFieldError(el, 'host', msg);
}
export function handleToggle(el) {
  if (el.matches?.('details[data-more]') && ui.sheet) ui.sheet.more = el.open;
}

registerSheet('switcher', switcherSheet);
registerSheet('addDevice', addSheet);
registerSheet('editDevice', editSheet);
registerSheet('group', groupSheet);

registerForm('addDevice', async (f) => {
  const sh = ui.sheet;
  if (sh?.type !== 'addDevice' || sh.added) return;
  syncFields(f, sh.draft);
  const d = sh.draft;
  const errors = checkDevice(d, null);
  if (Object.keys(errors).length) return showErrors(sh, errors, ['name', 'host', 'port', 'localPort', 'tcpPort']);
  sh.errors = {}; sh.formError = null; sh.busy = true; sh.focusId = 'submit'; renderSheet();
  const r = await sendFor(sh, 'POST', '/api/devices', { name: d.name.trim(), host: d.host.trim(), port: Number(d.port), localPort: Number(d.localPort), tcpPort: Number(d.tcpPort) });
  if (!r) return;
  if (!r.ok) {
    sh.busy = false;
    const c = serverClash(r.data.error || '', d.name.trim());
    if (c.field) { sh.errors = { [c.field]: c.text }; sh.focusId = c.field; } else { sh.formError = c.text; sh.focusId = 'submit'; }
    renderSheet(); return;
  }
  sh.busy = false;
  sh.added = { id: r.data.id, name: r.data.name };
  sh.focusId = 'submit';
  renderSheet();
});

registerForm('editDevice', async (f) => {
  const sh = ui.sheet;
  const u = sh?.type === 'editDevice' ? unitById(sh.id) : null;
  if (!u) return;
  syncFields(f, sh.draft);
  const d = sh.draft;
  const name = d.name.trim();
  const errors = checkDevice(d, u.id);
  if (Object.keys(errors).length) return showErrors(sh, errors, ['name', 'host', 'port', 'localPort', 'tcpPort']);
  const body = { name, host: d.host.trim(), port: Number(d.port), localPort: Number(d.localPort), tcpPort: Number(d.tcpPort) };
  sh.errors = {}; sh.formError = null; sh.busy = true; sh.focusId = 'submit'; renderSheet();
  const r = await sendFor(sh, 'PUT', `/api/devices/${encodeURIComponent(u.id)}`, body);
  if (!r) return;
  if (!r.ok) {
    if (r.status === 404) { closeSheet(); toast(`${u.name} was removed.`, true); return; }
    sh.busy = false;
    const c = serverClash(r.data.error || '', name);
    if (c.field) { sh.errors = { [c.field]: c.text }; sh.focusId = c.field; } else { sh.formError = c.text; sh.focusId = 'submit'; }
    renderSheet(); return;
  }
  const moved = u.host !== body.host || Number(u.port) !== body.port;
  closeSheet();
  toast(moved ? `Saved. ${name} may take a moment to respond.` : 'Saved');
});

registerActions({
  switcher: () => openSheet({ type: 'switcher', focus: '[aria-current="true"]' }),
  pickTarget: (d) => { setTarget(d.id); closeSheet(); render(); },
  addDevice: () => addDevice(),
  addDone: () => { ui.focusRow = ui.sheet?.added?.id ?? null; closeSheet(); renderView(); },
  cancelSheet: () => closeSheet(),
  cancelConfirm: () => { ui.sheet.confirm = false; ui.sheet.focusId = ui.sheet.type === 'group' ? 'grpAskDelete' : 'askRemove'; renderSheet(); },
  editDevice: (d) => editDevice(d.id),
  makeDefault: async () => {
    const u = unitById(ui.sheet.id);
    await api('PUT', '/api/settings', { defaultDevice: u.id });
    closeSheet(); toast(`${u.name} is now the default.`);
  },
  askRemove: () => { ui.sheet.confirm = true; ui.sheet.focusId = 'removeDevice'; renderSheet(); },
  removeDevice: async () => {
    const sh = ui.sheet; const u = unitById(sh.id);
    if (!u) { closeSheet(); return; }
    const r = await sendFor(sh, 'DELETE', `/api/devices/${encodeURIComponent(u.id)}`);
    if (!r) return;
    if (r.status === 404) { closeSheet(); toast(`${u.name} was removed.`, true); return; }
    if (!r.ok) {
      sh.confirm = false;
      sh.formError = /default/.test(r.data.error || '') ? `${u.name} is the default. Make another device the default first.` : (r.data.error || "Couldn't save. Try again.");
      sh.focusId = 'submit'; renderSheet(); return;
    }
    closeSheet(); toast(`Removed ${u.name}.`);
  },
  newGroup: () => newGroup(),
  editGroup: (d) => editGroup(d.id),
  grpUp: (d) => {
    const sh = ui.sheet; const i = Number(d.i); const m = sh.draft.members;
    [m[i - 1], m[i]] = [m[i], m[i - 1]];
    sh.focusId = i - 1 === 0 ? 'down-0' : `up-${i - 1}`; renderSheet();
  },
  grpDown: (d) => {
    const sh = ui.sheet; const i = Number(d.i); const m = sh.draft.members;
    [m[i + 1], m[i]] = [m[i], m[i + 1]];
    sh.focusId = i + 1 === m.length - 1 ? `up-${i + 1}` : `down-${i + 1}`; renderSheet();
  },
  grpRemove: (d) => { const sh = ui.sheet; sh.draft.members.splice(Number(d.i), 1); sh.focusId = 'addPick'; renderSheet(); },
  grpAdd: () => {
    const sh = ui.sheet; const dr = sh.draft;
    if (!dr.addPick) return;
    const gap = toInt(dr.gap) || 0;
    const prev = dr.members.length ? toInt(dr.members[dr.members.length - 1].offsetMs) : null;
    dr.members.push({ device: dr.addPick, offsetMs: String(prev === null ? 0 : (Number.isFinite(prev) ? prev : 0) + gap) });
    dr.addPick = '';
    sh.focusId = `delay-${dr.members.length - 1}`; renderSheet();
  },
  grpApply: () => {
    const sh = ui.sheet; const gap = toInt(sh.draft.gap);
    if (!Number.isInteger(gap) || gap < 0 || gap > 5000) { showErrors(sh, { gap: 'Use 0 to 5000 ms for the gap.' }, ['gap']); return; }
    sh.draft.members.forEach((m, i) => { m.offsetMs = String(i * gap); });
    sh.errors = {}; sh.focusId = 'grpApply'; renderSheet();
  },
  grpSave: () => saveGroup(ui.sheet),
  grpTest: async () => {
    const sh = ui.sheet; const d = sh.draft;
    sh.chasing = true; sh.focusId = 'grpTest'; renderSheet();
    try { await api('POST', '/api/actions', { actions: [{ type: 'effect', n: d.effect, device: d.id }] }); } catch { sh.chasing = false; renderSheet(); return; }
    toast('Chase sent. Watch the lights.');
    const longest = Math.max(0, ...d.members.map((m) => toInt(m.offsetMs) || 0));
    setTimeout(() => { if (ui.sheet === sh) { sh.chasing = false; renderSheet(); } }, longest + 400);
  },
  grpAskDelete: () => { ui.sheet.confirm = true; ui.sheet.focusId = 'grpDelete'; renderSheet(); },
  grpDelete: async () => {
    const sh = ui.sheet;
    const r = await sendFor(sh, 'DELETE', `/api/groups/${encodeURIComponent(sh.draft.id)}`);
    if (!r) return;
    if (r.status === 404) { closeSheet(); toast(`${sh.savedName} was removed.`, true); return; }
    if (!r.ok) { sh.confirm = false; sh.formError = r.data.error || "Couldn't save. Try again."; sh.focusId = 'submit'; renderSheet(); return; }
    closeSheet(); toast('Group deleted');
  },
});
