// Target (one device, a group, or All devices) and the state derived from it. Derived in the browser;
// never sent to the server and never stored. Single-unit installs always resolve to the default device.
import { S, ui, api, post, toast } from './core.js';

export const ALL = '*';
const KEY = 'lumitunes.target';

export const multi = () => (S?.devices?.length ?? 1) > 1;
export const unitsOf = () => S?.devices ?? [];
export const unitById = (id) => unitsOf().find((u) => u.id === id);
export const groupsOf = () => S?.groups ?? [];
export const groupById = (id) => groupsOf().find((g) => g.id === id);
export const defaultUnit = () => unitById(S.defaultDevice) ?? unitsOf()[0];
export const isValidTarget = (id) => id === ALL || !!unitById(id) || !!groupById(id);
export const countOf = (n) => `${n} device${n === 1 ? '' : 's'}`;
export const effectName = (u, n) => (u.effects[(n || 1) - 1] || u.effects[0])?.name ?? '';

export function targetName(id) {
  if (id === ALL) return 'All devices';
  return groupById(id)?.name ?? unitById(id)?.name ?? defaultUnit()?.name ?? 'Lumitunes';
}

export function setTarget(id) {
  ui.target = id; ui.targetName = targetName(id);
  try { localStorage.setItem(KEY, id); } catch { /* storage unavailable: keep it for this page only */ }
}

// Run from render(). First load: the saved target if it still exists, else the default device.
// Later: a target that has been removed (in another tab) falls back to the default, with one toast.
export function ensureTarget() {
  if (!multi()) return;
  if (ui.target === null) {
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch { /* ignore */ }
    if (saved && isValidTarget(saved)) { ui.target = saved; ui.targetName = targetName(saved); } else { ui.target = defaultUnit().id; ui.targetName = targetName(ui.target); }
    return;
  }
  if (!isValidTarget(ui.target)) {
    const gone = ui.targetName;
    setTarget(defaultUnit().id);
    const shown = targetName(ui.target);
    toast(gone ? `${gone} was removed. Showing ${shown}.` : `That device was removed. Showing ${shown}.`, true);
  }
}

// The current target as the views need it. `units` are the devices it controls, in fire order.
export function targetState() {
  const id = multi() && ui.target ? ui.target : S.defaultDevice;
  if (id === ALL || (multi() && groupById(id))) {
    const g = groupById(id);
    const units = id === ALL ? unitsOf() : g.members.map((m) => unitById(m.device)).filter(Boolean);
    return { kind: id === ALL ? 'all' : 'group', id, name: targetName(id), units, first: units[0] };
  }
  const u = unitById(id) ?? defaultUnit();
  return { kind: 'unit', id: u.id, name: u.name || 'LiteTunes', units: [u], first: u };
}

// Hero and tile state for a target (UX spec 6.2). pressed: true | false | 'mixed'.
export function lightSummary(T) {
  const { units, first } = T;
  if (T.kind === 'unit') {
    const on = !!first.light.on;
    return { pressed: on, effect: on ? first.light.effect : null, line: on ? `Light show · ${effectName(first, first.light.effect)}` : 'Lights off', mixed: false, disabled: false };
  }
  const n = units.length;
  if (!n) return { pressed: false, effect: null, line: 'No devices in this group', mixed: false, disabled: true };
  const k = units.filter((u) => u.light.on).length;
  if (k === 0) return { pressed: false, effect: null, line: `Lights off · ${countOf(n)}`, mixed: false, disabled: false };
  if (k < n) return { pressed: 'mixed', effect: null, line: `Mixed · ${k} of ${n} on`, mixed: true, disabled: false };
  const eff = first.light.effect;
  if (units.every((u) => u.light.effect === eff)) return { pressed: true, effect: eff, line: `Light show · ${effectName(first, eff)} · ${countOf(n)}`, mixed: false, disabled: false };
  return { pressed: true, effect: null, line: `Light show · Mixed effects · ${countOf(n)}`, mixed: false, disabled: false };
}

// Status text for one device (UX spec 6.3).
export function unitStatus(u) {
  if (u.lastError) return { warn: true, text: 'Not responding' };
  return { warn: false, text: u.light.on ? `Light show · ${effectName(u, u.light.effect)}` : 'Lights off' };
}

// Colours for the theme come from the first device of the target (names and colours are per unit).
export function themeColors() {
  const T = targetState();
  const u = T.first ?? defaultUnit();
  const e = u ? (u.effects[(u.light.effect || 1) - 1] || u.effects[0]) : null;
  return e?.colors ?? ['#ffffff', '#888888'];
}

// Single-unit installs keep the v0.1 routes; multi-unit installs use /api/devices/:id/... (design S02 5).
export function lightUrl(path) {
  const T = targetState();
  if (T.kind !== 'unit') return null;
  return multi() ? `/api/devices/${T.id}/${path}` : `/api/${path}`;
}

// Groups and All devices go through /api/actions with the target as the action's device.
const viaActions = (T, action) => post('/api/actions', { actions: [{ ...action, device: T.id }] });

export function setPower() {
  const T = targetState();
  const on = lightSummary(T).pressed !== true; // a mixed group turns on
  return T.kind === 'unit' ? post(lightUrl('light/power'), { on }) : viaActions(T, { type: 'power', on });
}
export function setEffect(n) {
  const T = targetState();
  return T.kind === 'unit' ? post(lightUrl('light/effect'), { n }) : viaActions(T, { type: 'effect', n });
}
export function nextEffect() {
  const T = targetState();
  if (T.kind === 'unit') return post(lightUrl('light/next-effect'));
  if (T.first) return setEffect((T.first.light.effect % 10) + 1);
  return undefined;
}
export function setTimer(minutes) {
  const T = targetState();
  return T.kind === 'unit' ? post(lightUrl('light/timer'), { minutes }) : viaActions(T, { type: 'sleep', minutes });
}
export const cancelTimer = () => api('DELETE', lightUrl('light/timer') ?? '/api/light/timer');
export const toggleRelay = (ch) => post(lightUrl(`relays/${ch}`));
