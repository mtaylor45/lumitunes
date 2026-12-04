// Season profiles, layouts and shareable packs. Pure functions over plain data (no I/O, no timers).
import { ApiError } from './api-error.js';
import { MA_URI_RE } from './ma/protocol.js';
import { ID_RE, ROLE_RE, PROP_TYPES, uniqueSlug } from './props.js';

export const PACK_FORMAT = 'lumitunes-profile';
export const PACK_VERSION = 1;
export const PACK_LIMITS = Object.freeze({ scenes: 100, schedules: 100, stations: 100, playlists: 50, roles: 50 });

const ACCENT_RE = /^#[0-9a-fA-F]{6}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, min, max) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const bad = (message) => new ApiError(400, 'BAD_REQUEST', message);
const invalid = (message) => new ApiError(400, 'PACK_INVALID', message);
const clone = (v) => structuredClone(v);

// ------------------------------------------------------------------------------------------ layouts
/** Normalise a layout {id, name, props, grid, positions}. `props` is the list of stored props. Throws ApiError. */
export function validateLayout(input, { props = [] } = {}) {
  if (!isObj(input)) throw bad('layout must be an object');
  const { id, name } = input;
  if (typeof id !== 'string' || !ID_RE.test(id)) throw bad(`id must match ${ID_RE}`);
  if (typeof name !== 'string' || name.trim().length < 1 || name.length > 60) throw bad('name must be 1 to 60 characters');
  const known = new Set(props.map((p) => p.id));
  const list = input.props === undefined ? [] : input.props;
  if (!Array.isArray(list)) throw bad('props must be a list of prop ids');
  const seen = new Set();
  for (const pid of list) {
    if (typeof pid !== 'string' || !known.has(pid)) throw new ApiError(400, 'PROP_UNKNOWN', `Unknown prop: ${String(pid)}`);
    if (seen.has(pid)) throw bad(`props lists "${pid}" twice`);
    seen.add(pid);
  }
  let grid = null;
  if (input.grid !== undefined && input.grid !== null) {
    if (!isObj(input.grid) || !isInt(input.grid.cols, 1, 50) || !isInt(input.grid.rows, 1, 50)) throw bad('grid must be {cols, rows}, integers from 1 to 50, or null');
    grid = { cols: input.grid.cols, rows: input.grid.rows };
  }
  const positions = {};
  if (input.positions !== undefined && input.positions !== null) {
    if (!isObj(input.positions)) throw bad('positions must be an object keyed by prop id');
    for (const [pid, pos] of Object.entries(input.positions)) {
      if (!seen.has(pid)) throw bad(`positions has "${pid}", which is not in props`);
      if (!grid) throw bad('positions need a grid');
      if (!isObj(pos) || !isInt(pos.col, 1, grid.cols) || !isInt(pos.row, 1, grid.rows)) throw bad(`position of "${pid}" must be {col 1..${grid.cols}, row 1..${grid.rows}}`);
      positions[pid] = { col: pos.col, row: pos.row };
    }
  }
  return { id, name, props: [...list], grid, positions };
}

// ------------------------------------------------------------------------------------------ profiles
function checkItems(kind, list, checkActions) {
  if (!Array.isArray(list)) throw bad(`${kind} must be a list`);
  const ids = new Set();
  for (const [i, x] of list.entries()) {
    if (!isObj(x) || typeof x.id !== 'string' || x.id === '') throw bad(`${kind}[${i}] needs a string id`);
    if (ids.has(x.id)) throw bad(`${kind} has more than one "${x.id}"`);
    ids.add(x.id);
    if (kind === 'schedules') {
      if (x.time !== undefined && (typeof x.time !== 'string' || !TIME_RE.test(x.time))) throw bad(`schedules[${i}]: time must be HH:MM`);
      if (x.days !== undefined && (!Array.isArray(x.days) || !x.days.every((d) => isInt(d, 0, 6)))) throw bad(`schedules[${i}]: days must be a list of 0..6`);
    }
    if (kind === 'scenes' || kind === 'schedules') checkActions?.(x.actions);
  }
}

function checkStations(list) {
  if (!Array.isArray(list)) throw bad('stations must be a list');
  for (const [i, s] of list.entries()) {
    if (!isObj(s) || typeof s.id !== 'string' || s.id === '' || typeof s.name !== 'string') throw bad(`stations[${i}] needs {id, name, url}`);
    let ok = false;
    try { ok = typeof s.url === 'string' && ['http:', 'https:'].includes(new URL(s.url).protocol); } catch { /* not a url */ }
    if (!ok) throw bad(`stations[${i}]: url must be an http(s) url`);
  }
}

function checkPlaylists(list) {
  if (!Array.isArray(list)) throw bad('playlists must be a list');
  for (const [i, p] of list.entries()) {
    if (!isObj(p) || typeof p.id !== 'string' || p.id === '' || typeof p.name !== 'string') throw bad(`playlists[${i}] needs {id, name, uri}`);
    if (typeof p.uri !== 'string' || p.uri.length > 1000 || !MA_URI_RE.test(p.uri)) throw bad(`playlists[${i}]: uri must be a Music Assistant uri like spotify://playlist/id`);
  }
}

function checkTheme(theme) {
  if (!isObj(theme)) throw bad('theme must be an object');
  const accent = theme.accent ?? null;
  if (accent !== null && (typeof accent !== 'string' || !ACCENT_RE.test(accent))) throw bad('theme.accent must be #rrggbb or null');
  return { accent };
}

/**
 * Normalise a profile. Fields absent from `input` come from `existing` (PUT) or default (empty lists, no layout).
 * `layouts` is the stored layout list (unknown layout -> 404); `checkActions(list)` is the hub's save-time check.
 * Returns {id, name, layout, theme, playlists, scenes, schedules, stations}; lists are deep copies. Throws ApiError.
 */
export function validateProfile(input, { layouts = [], checkActions, existing } = {}) {
  if (!isObj(input)) throw bad('profile must be an object');
  const has = (k) => input[k] !== undefined;
  const id = existing?.id ?? input.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) throw bad(`id must match ${ID_RE}`);
  const name = has('name') ? input.name : existing?.name;
  if (typeof name !== 'string' || name.trim().length < 1 || name.length > 60) throw bad('name must be 1 to 60 characters');
  let layout = has('layout') ? input.layout : (existing?.layout ?? null);
  if (layout !== null) {
    if (typeof layout !== 'string') throw bad('layout must be a layout id or null');
    if (!layouts.some((l) => l.id === layout)) throw new ApiError(404, 'NOT_FOUND', `Unknown layout: ${layout}`);
  } else layout = null;
  const theme = has('theme') ? checkTheme(input.theme) : (existing?.theme ? { accent: existing.theme.accent ?? null } : { accent: null });
  const pick = (k) => (has(k) ? input[k] : (existing?.[k] ?? []));
  const playlists = pick('playlists');
  const stations = pick('stations');
  const scenes = pick('scenes');
  const schedules = pick('schedules');
  checkPlaylists(playlists);
  checkStations(stations);
  for (const [kind, list] of [['scenes', scenes], ['schedules', schedules]]) {
    // Existing lists were validated when saved; only re-check what the caller sent.
    if (has(kind)) checkItems(kind, list, checkActions);
  }
  return { id, name, layout, theme, playlists: clone(playlists), scenes: clone(scenes), schedules: clone(schedules), stations: clone(stations) };
}

export function profileSummary(p, activeId) {
  return {
    id: p.id, name: p.name, layout: p.layout ?? null, theme: p.theme, active: p.id === activeId,
    counts: { scenes: p.scenes.length, schedules: p.schedules.length, stations: p.stations.length, playlists: (p.playlists ?? []).length },
  };
}

/** Scenes and schedules, in any profile, that have a `prop` action on `propId`. */
export function propRefs(profiles, propId) {
  const refs = [];
  for (const p of profiles) {
    for (const kind of ['scenes', 'schedules']) {
      for (const item of p[kind] ?? []) {
        if ((item.actions ?? []).some((a) => a?.type === 'prop' && a.prop === propId)) refs.push({ profile: p.id, kind, id: item.id });
      }
    }
  }
  return refs;
}

// ------------------------------------------------------------------------------------------ packs
const relayKey = (device, ch) => `${device}#${ch}`;

/**
 * Export a profile as a pack: prop actions use roles, no ids of the user's props, no device fields, no relay or relaysAll actions.
 * Pure. `defaultDevice` resolves relay steps without a device.
 */
export function exportPack(profile, { props = [], layouts = [], defaultDevice } = {}) {
  const warnings = [];
  const byId = new Map(props.map((p) => [p.id, p]));
  const byRelay = new Map(props.filter((p) => p.output?.kind === 'relay').map((p) => [relayKey(p.output.device, p.output.ch), p]));
  const layout = profile.layout ? layouts.find((l) => l.id === profile.layout) : undefined;
  const used = new Map(); // prop id -> prop (or a stub for a dangling reference), first-use order
  const use = (id) => {
    if (!used.has(id)) used.set(id, byId.get(id) ?? { id, type: 'other', name: id, role: null, dangling: true });
    return used.get(id);
  };
  const relayProp = (a) => byRelay.get(relayKey(a.device ?? defaultDevice, Number(a.ch)));
  const lists = [...(profile.scenes ?? []), ...(profile.schedules ?? [])];
  for (const item of lists) {
    for (const a of item.actions ?? []) {
      if (a?.type === 'prop') use(a.prop);
      else if (a?.type === 'relay') { const p = relayProp(a); if (p) use(p.id); }
    }
  }
  for (const pid of layout?.props ?? []) if (byId.has(pid)) use(pid);

  const wanted = (p) => p.role || p.id;
  const counts = new Map();
  for (const p of used.values()) counts.set(wanted(p), (counts.get(wanted(p)) ?? 0) + 1);
  const roleOf = new Map([...used.values()].map((p) => [p.id, counts.get(wanted(p)) > 1 ? p.id : wanted(p)]));

  const convert = (where, actions = []) => {
    const out = [];
    for (const a of actions) {
      if (!isObj(a)) { out.push(clone(a)); continue; }
      if (a.type === 'prop') {
        const { prop, ...rest } = a;
        if (!byId.has(prop)) warnings.push(`${where}: prop "${prop}" does not exist; exported as an unmapped role`);
        out.push({ ...clone(rest), role: roleOf.get(prop) });
        continue;
      }
      if (a.type === 'relay') {
        const p = relayProp(a);
        if (!p) { warnings.push(`${where}: dropped a relay step that is not bound to a prop`); continue; }
        out.push({ type: 'prop', role: roleOf.get(p.id), state: a.on === true ? 'on' : a.on === false ? 'off' : 'toggle' });
        continue;
      }
      if (a.type === 'relaysAll') {
        warnings.push(`${where}: dropped a relaysAll step (packs switch outputs only through prop roles)`);
        continue;
      }
      if (Object.hasOwn(a, 'device')) {
        const { device, ...rest } = a; // eslint-disable-line no-unused-vars
        warnings.push(`${where}: removed the device from a ${a.type} step`);
        out.push(clone(rest));
        continue;
      }
      out.push(clone(a));
    }
    return out;
  };
  const items = (kind) => (profile[kind] ?? []).map((x) => ({ ...clone(x), actions: convert(`${kind} "${x.id}"`, x.actions) }));
  const scenes = items('scenes');
  const schedules = items('schedules');

  const pack = {
    format: PACK_FORMAT, version: PACK_VERSION, name: profile.name, theme: clone(profile.theme ?? { accent: null }),
    roles: [...used.values()].map((p) => ({ role: roleOf.get(p.id), type: p.type, label: p.name })),
  };
  if (layout?.grid) {
    const positions = {};
    for (const [pid, pos] of Object.entries(layout.positions ?? {})) if (roleOf.has(pid)) positions[roleOf.get(pid)] = { col: pos.col, row: pos.row };
    pack.layout = { grid: clone(layout.grid), positions };
  }
  Object.assign(pack, { scenes, schedules, stations: clone(profile.stations ?? []), playlists: clone(profile.playlists ?? []) });
  if (warnings.length) pack.exportWarnings = warnings;
  return pack;
}

/** Validate a pack's structure; returns {name, description, roles: Map(role -> {type,label,uses}), ...}. Throws PACK_*. */
function readPack(pack) {
  if (!isObj(pack) || pack.format !== PACK_FORMAT) throw new ApiError(400, 'PACK_FORMAT', `Not a Lumitunes profile pack (format must be "${PACK_FORMAT}")`);
  if (typeof pack.version !== 'number' || !Number.isInteger(pack.version) || pack.version < 1) throw invalid('version must be a positive integer');
  if (pack.version > PACK_VERSION) throw new ApiError(400, 'PACK_VERSION', `This pack (version ${pack.version}) was made by a newer Lumitunes; this one reads version ${PACK_VERSION}`);
  if (typeof pack.name !== 'string' || pack.name.trim() === '' || pack.name.length > 60) throw invalid('name must be 1 to 60 characters');
  const list = (key) => {
    const v = pack[key] ?? [];
    if (!Array.isArray(v)) throw invalid(`${key} must be a list`);
    if (v.length > PACK_LIMITS[key]) throw invalid(`at most ${PACK_LIMITS[key]} ${key}`);
    return v;
  };
  const scenes = list('scenes');
  const schedules = list('schedules');
  const stations = list('stations');
  const playlists = list('playlists');
  const roleList = list('roles');
  const roles = new Map();
  const touch = (role, what) => {
    if (typeof role !== 'string' || !ROLE_RE.test(role)) throw invalid(`${what}: role must match ${ROLE_RE}`);
    if (!roles.has(role)) {
      if (roles.size >= PACK_LIMITS.roles) throw invalid(`at most ${PACK_LIMITS.roles} roles`);
      roles.set(role, { role, type: null, label: role, uses: 0 });
    }
    return roles.get(role);
  };
  for (const [i, r] of roleList.entries()) {
    if (!isObj(r)) throw invalid(`roles[${i}] must be an object`);
    const e = touch(r.role, `roles[${i}]`);
    if (r.type !== undefined) {
      if (!PROP_TYPES.includes(r.type)) throw invalid(`roles[${i}]: type must be one of ${PROP_TYPES.join(', ')}`);
      e.type = r.type;
    }
    if (typeof r.label === 'string' && r.label) e.label = r.label.slice(0, 40);
  }
  for (const [kind, items] of [['scenes', scenes], ['schedules', schedules]]) {
    for (const [i, item] of items.entries()) {
      if (!isObj(item)) throw invalid(`${kind}[${i}] must be an object`);
      const actions = item.actions ?? [];
      if (!Array.isArray(actions)) throw invalid(`${kind}[${i}]: actions must be a list`);
      for (const a of actions) {
        if (!isObj(a)) throw invalid(`${kind}[${i}]: each action must be an object`);
        if (a.type === 'relay' || a.type === 'relaysAll') throw invalid(`${kind}[${i}]: ${a.type} actions are not allowed in a pack (use a prop role)`);
        if (Object.hasOwn(a, 'device')) throw invalid(`${kind}[${i}]: actions may not carry a device`);
        if (a.type === 'prop') {
          if (Object.hasOwn(a, 'prop')) throw invalid(`${kind}[${i}]: a pack prop action uses "role", not "prop"`);
          touch(a.role, `${kind}[${i}]`).uses += 1;
        }
      }
    }
  }
  let layout = null;
  if (pack.layout !== undefined && pack.layout !== null) {
    const l = pack.layout;
    if (!isObj(l) || !isObj(l.grid) || !isInt(l.grid.cols, 1, 50) || !isInt(l.grid.rows, 1, 50)) throw invalid('layout.grid must be {cols, rows}, integers from 1 to 50');
    const positions = l.positions ?? {};
    if (!isObj(positions)) throw invalid('layout.positions must be an object keyed by role');
    for (const [role, pos] of Object.entries(positions)) {
      touch(role, 'layout.positions');
      if (!isObj(pos) || !isInt(pos.col, 1, l.grid.cols) || !isInt(pos.row, 1, l.grid.rows)) throw invalid(`layout position of "${role}" is outside the grid`);
    }
    layout = { grid: { cols: l.grid.cols, rows: l.grid.rows }, positions };
  }
  return { name: pack.name, version: pack.version, description: typeof pack.description === 'string' ? pack.description : '', roles, scenes, schedules, stations, playlists, layout, theme: pack.theme };
}

/** Step 1 of an import: describe the pack and suggest a mapping. Pure; nothing is stored. */
export function planImport(pack, { props = [] } = {}) {
  const p = readPack(pack);
  const roles = [...p.roles.values()].map((r) => {
    const sameRole = props.filter((x) => x.role === r.role);
    const sameType = r.type === null ? [] : props.filter((x) => x.type === r.type);
    const suggested = sameRole.length === 1 ? sameRole[0].id : sameType.length === 1 ? sameType[0].id : null;
    return { role: r.role, type: r.type, label: r.label, uses: r.uses, suggested, candidates: sameType.map((x) => x.id) };
  });
  return { format: PACK_FORMAT, version: p.version, name: p.name, description: p.description, roles, scenes: p.scenes.length, schedules: p.schedules.length };
}

/**
 * Step 2: build the profile (and layout) to insert. `mapping` is {role: propId}. Pure; the caller inserts both
 * in one synchronous block. `checkActions(list)` is the hub's save-time check; `existingLayoutIds` avoids layout id clashes.
 */
export function buildImport(pack, mapping, { props = [], existingProfileIds = [], existingLayoutIds = [], enableSchedules = false, id, name, checkActions } = {}) {
  const p = readPack(pack);
  const map = isObj(mapping) ? mapping : {};
  const keys = Object.keys(map);
  const strays = keys.filter((k) => !ROLE_RE.test(k) || !p.roles.has(k));
  if (strays.length) throw new ApiError(400, 'PACK_UNKNOWN_ROLE', `The pack has no role ${strays.map((k) => JSON.stringify(k)).join(', ')}`);
  const missing = [...p.roles.keys()].filter((r) => !Object.hasOwn(map, r));
  if (missing.length) throw new ApiError(400, 'PACK_UNMAPPED_ROLE', `Map every role to a prop; missing: ${missing.join(', ')}`);
  const propIds = new Set(props.map((x) => x.id));
  for (const role of p.roles.keys()) {
    if (typeof map[role] !== 'string' || !propIds.has(map[role])) throw new ApiError(400, 'PACK_UNKNOWN_PROP', `Role "${role}" is mapped to an unknown prop: ${JSON.stringify(map[role])}`);
  }

  const taken = new Set(existingProfileIds);
  let profileId;
  if (id !== undefined) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw bad(`id must match ${ID_RE}`);
    if (taken.has(id)) throw new ApiError(409, 'CONFLICT', `A profile with id "${id}" already exists`);
    profileId = id;
  } else profileId = uniqueSlug(p.name, (x) => taken.has(x), 'profile');
  if (name !== undefined && (typeof name !== 'string' || name.trim() === '' || name.length > 60)) throw bad('name must be 1 to 60 characters');
  const profileName = name ?? p.name;

  const rewrite = (item) => ({
    ...clone(item),
    actions: (item.actions ?? []).map((a) => {
      if (a.type !== 'prop') return clone(a);
      const { role, ...rest } = a;
      return { ...clone(rest), prop: map[role] };
    }),
  });
  const scenes = p.scenes.map(rewrite);
  const schedules = p.schedules.map((s) => {
    const out = rewrite(s);
    out.enabled = enableSchedules === true && s.enabled === true;
    return out;
  });

  let layout = null;
  if (p.layout) {
    const layoutTaken = new Set(existingLayoutIds);
    const base = `${profileId.slice(0, 25)}-layout`;
    let layoutId = profileId.length + 7 <= 32 ? `${profileId}-layout` : base;
    for (let i = 2; layoutTaken.has(layoutId); i++) layoutId = `${base.slice(0, 32 - String(i).length - 1)}-${i}`;
    const propList = [];
    const positions = {};
    for (const role of p.roles.keys()) {
      const pid = map[role];
      if (!propList.includes(pid)) propList.push(pid);
      if (Object.hasOwn(p.layout.positions, role) && !Object.hasOwn(positions, pid)) positions[pid] = { col: p.layout.positions[role].col, row: p.layout.positions[role].row };
    }
    layout = { id: layoutId, name: `${profileName} layout`.slice(0, 60), props: propList, grid: p.layout.grid, positions };
  }

  const profile = validateProfile({
    id: profileId, name: profileName, layout: null, theme: p.theme ?? { accent: null }, playlists: p.playlists, scenes, schedules, stations: p.stations,
  }, { checkActions });
  profile.layout = layout ? layout.id : null;
  return { profile, layout };
}
