import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Colours sampled from the original app's ten "Light Function" buttons (top, bottom).
const ORIGINAL_EFFECT_COLORS = [
  ['#fea022', '#f29443'], ['#f49f60', '#e85f9e'], ['#f5cf14', '#9ec927'], ['#13cbf7', '#1888cb'],
  ['#1e6d55', '#1c489d'], ['#f0056a', '#b20f62'], ['#332ab3', '#564498'], ['#f5ded7', '#f6b59d'],
  ['#7fc70d', '#949b25'], ['#9a419c', '#4e204f'],
];

export const DEVICE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * A complete device entry for `id`. The original unit ('main') keeps the v0.1 local port 48899;
 * any other id defaults to localPort 0 (ephemeral), so two units never share a bound port.
 */
export const deviceDefaults = (id) => ({
  id,
  name: 'LiteTunes',
  host: '10.10.10.254',
  port: 48899,
  localPort: id === 'main' ? 48899 : 0,
  tcpPort: 48898,
  effects: ORIGINAL_EFFECT_COLORS.map((colors, i) => ({ n: i + 1, name: `Effect ${i + 1}`, colors, favorite: false })),
  relays: Array.from({ length: 6 }, (_, i) => ({ ch: i + 1, name: `Socket ${i + 1}`, enabled: i < 2 })),
});

export const maDefaults = () => ({ enabled: false, url: '', token: '', players: [], sources: {} });

const SOURCES = new Set(['lumitunes', 'music-assistant']);
/** Keep only own entries for a known unit id with an enum value; anything else (junk, prototype keys) is dropped. */
function cleanSources(raw, devices) {
  const out = {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const ids = new Set(devices.map((u) => u.id));
  for (const k of Object.keys(raw)) {
    if (ids.has(k) && SOURCES.has(raw[k])) Object.defineProperty(out, k, { value: raw[k], enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Fresh seed content (S04 seed), used by defaults() and by the v2 -> v3 migration. */
export const seedContent = () => ({
  scenes: [
    { id: 'party', name: 'Party', icon: '🎉', actions: [{ type: 'power', on: true }, { type: 'effect', n: 6 }, { type: 'volume', value: 60 }, { type: 'play', source: 'library-shuffle' }] },
    { id: 'relax', name: 'Relax', icon: '🌙', actions: [{ type: 'power', on: true }, { type: 'effect', n: 7 }, { type: 'volume', value: 25 }] },
    { id: 'all-off', name: 'All off', icon: '⏻', actions: [{ type: 'stop' }, { type: 'power', on: false }, { type: 'relaysAll', on: false }] },
  ],
  schedules: [
    { id: 'wake', name: 'Gentle wake-up', enabled: false, time: '07:00', days: [1, 2, 3, 4, 5],
      actions: [{ type: 'power', on: true }, { type: 'effect', n: 1 }, { type: 'volume', value: 5 }, { type: 'play', source: 'library-shuffle' }, { type: 'volumeRamp', to: 40, minutes: 10 }] },
  ],
  stations: [
    { id: 'somafm-groovesalad', name: 'SomaFM Groove Salad', url: 'https://ice1.somafm.com/groovesalad-128-mp3' },
    { id: 'somafm-dronezone', name: 'SomaFM Drone Zone', url: 'https://ice1.somafm.com/dronezone-128-mp3' },
  ],
});

const LIST_KEYS = ['scenes', 'schedules', 'stations'];
const PROFILE_KEYS = ['id', 'name', 'layout', 'theme', 'playlists', ...LIST_KEYS];

const activeProfileOf = (data) => data.profiles.find((p) => p.id === data.activeProfile) ?? data.profiles[0];

/**
 * Non-enumerable accessors scenes/schedules/stations on `data`, proxying to the active profile.
 * Non-enumerable keeps them out of JSON.stringify and spreads (nothing duplicated on disk).
 */
export function installAccessors(data) {
  for (const k of LIST_KEYS) {
    Object.defineProperty(data, k, {
      enumerable: false,
      configurable: true,
      get() { return activeProfileOf(data)[k]; },
      set(v) { activeProfileOf(data)[k] = v; },
    });
  }
  return data;
}

const profileDefaults = (id, name, seed) => ({
  id, name, layout: null, theme: { accent: null }, playlists: [], scenes: seed.scenes, schedules: seed.schedules, stations: seed.stations,
});

export const defaults = () => installAccessors({
  defaultDevice: 'main',
  devices: [deviceDefaults('main')],
  groups: [],
  publicBaseUrl: '',
  output: { kind: 'auto', location: '' }, // auto | dlna | pcm
  ma: maDefaults(),
  showGpio: false,
  props: [],
  layouts: [],
  profiles: [profileDefaults('default', 'Default', seedContent())],
  activeProfile: 'default',
});

export const CURRENT_SCHEMA_VERSION = 3;

// MIGRATIONS[v] turns a version-v object into version v+1. Each step receives its own
// structuredClone and returns the new object; migrate() sets schemaVersion, steps never do.
// Invariant: MIGRATIONS.length === CURRENT_SCHEMA_VERSION.
export const MIGRATIONS = [
  /* 0 -> 1: v0.1 shape plus schemaVersion; nothing else changes. Template for later steps. */
  (d) => d,
  /* 1 -> 2: top-level device/effects/relays become devices[0] ('main'); adds defaultDevice and
     groups. Input may be partial: effects/relays are carried only when they are arrays. */
  (d) => {
    const { device, effects, relays, ...rest } = d;
    const unit = { ...(isPlainObject(device) ? device : {}), id: 'main' };
    if (Array.isArray(effects)) unit.effects = effects;
    if (Array.isArray(relays)) unit.relays = relays;
    return { ...rest, defaultDevice: 'main', devices: [unit], groups: [] };
  },
  /* 2 -> 3: top-level scenes/schedules/stations move into profiles[0] 'default'; adds props, layouts,
     activeProfile. An absent list takes the seed; a present non-list throws (the store then refuses). */
  (d) => {
    const { scenes, schedules, stations, ...rest } = d;
    const seed = seedContent();
    const take = (v, fallback, name) => {
      if (v === undefined) return fallback;
      if (!Array.isArray(v)) throw new Error(`"${name}" is not a list`);
      return v;
    };
    return {
      ...rest, props: [], layouts: [], activeProfile: 'default',
      profiles: [{
        id: 'default', name: 'Default', layout: null, theme: { accent: null }, playlists: [],
        scenes: take(scenes, seed.scenes, 'scenes'),
        schedules: take(schedules, seed.schedules, 'schedules'),
        stations: take(stations, seed.stations, 'stations'),
      }],
    };
  },
];

const UNTOUCHED = 'The file was left untouched.';

export class StoreError extends Error {
  /** @param {string} message @param {{code?: string, file?: string, cause?: unknown}} [opts] */
  constructor(message, { code, file, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'StoreError';
    this.code = code;
    this.file = file;
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

const versionOf = (data) => (Object.hasOwn(data, 'schemaVersion') ? data.schemaVersion : 0);
const isValidVersion = (v) => Number.isInteger(v) && v >= 0;

/**
 * Load-time validation of a v2 object (before defaults are merged). Returns a problem
 * description, or null when the data is acceptable.
 */
function v2Problem(data) {
  const { devices, groups } = data;
  if (Object.hasOwn(data, 'ma') && !isPlainObject(data.ma)) return 'has an "ma" value that is not an object';
  if (devices === undefined) return null;
  if (!Array.isArray(devices)) return 'has a "devices" value that is not a list';
  const ids = new Set();
  for (const [i, u] of devices.entries()) {
    if (!isPlainObject(u)) return `has devices[${i}] that is not an object`;
    if (typeof u.id !== 'string' || !DEVICE_ID_RE.test(u.id)) {
      return `has devices[${i}] with an invalid id ${JSON.stringify(u.id)}; ids must match ${DEVICE_ID_RE}`;
    }
    if (ids.has(u.id)) return `has more than one device with id "${u.id}"`;
    ids.add(u.id);
  }
  if (Array.isArray(groups)) {
    for (const [i, g] of groups.entries()) {
      const gid = isPlainObject(g) ? g.id : undefined;
      if (gid === '*') return `has groups[${i}] with the reserved id "*"`;
      if (ids.has(gid)) return `has groups[${i}] with id "${gid}", which is also a device id`;
    }
  }
  return null;
}

/**
 * Load-time validation of the v3 additions (profiles, props, layouts). Dangling references are
 * not load errors. Returns a problem description, or null.
 */
function v3Problem(data) {
  const { profiles, activeProfile, props, layouts } = data;
  if (profiles !== undefined) {
    if (!Array.isArray(profiles) || profiles.length === 0) return 'has a "profiles" value that is not a non-empty list';
    const ids = new Set();
    for (const [i, p] of profiles.entries()) {
      if (!isPlainObject(p)) return `has profiles[${i}] that is not an object`;
      if (typeof p.id !== 'string' || !DEVICE_ID_RE.test(p.id)) {
        return `has profiles[${i}] with an invalid id ${JSON.stringify(p.id)}; ids must match ${DEVICE_ID_RE}`;
      }
      if (ids.has(p.id)) return `has more than one profile with id "${p.id}"`;
      ids.add(p.id);
      for (const k of LIST_KEYS) {
        if (Object.hasOwn(p, k) && !Array.isArray(p[k])) return `has profiles[${i}] with a "${k}" value that is not a list`;
      }
    }
    if (activeProfile !== undefined && !ids.has(activeProfile)) return `has an "activeProfile" ${JSON.stringify(activeProfile)} that names no profile`;
  }
  for (const [name, list] of [['props', props], ['layouts', layouts]]) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) return `has a "${name}" value that is not a list`;
    const ids = new Set();
    for (const [i, x] of list.entries()) {
      const id = isPlainObject(x) ? x.id : undefined;
      if (typeof id !== 'string') return `has ${name}[${i}] without a string id`;
      if (ids.has(id)) return `has more than one ${name.slice(0, -1)} with id "${id}"`;
      ids.add(id);
    }
  }
  return null;
}

/**
 * Pure: returns a new object at version migrations.length; the input is never mutated.
 * Throws StoreError (STORE_TOO_NEW, STORE_MIGRATION_FAILED).
 */
export function migrate(data, { migrations = MIGRATIONS } = {}) {
  const target = migrations.length;
  if (!isPlainObject(data)) {
    const kind = data === null ? 'null' : Array.isArray(data) ? 'an array' : typeof data;
    throw new StoreError(`Data must be a JSON object (found ${kind}).`, { code: 'STORE_CORRUPT' });
  }
  const from = versionOf(data);
  if (!isValidVersion(from)) {
    throw new StoreError(`Data has an invalid schemaVersion ${JSON.stringify(from) ?? String(from)}; it must be a non-negative integer.`, { code: 'STORE_CORRUPT' });
  }
  if (from > target) {
    throw new StoreError(`Data has schemaVersion ${from}, but this Lumitunes supports up to ${target}.`, { code: 'STORE_TOO_NEW' });
  }
  let cur = structuredClone(data);
  for (let v = from; v < target; v++) {
    try {
      const next = migrations[v](structuredClone(cur));
      if (!isPlainObject(next)) throw new Error(`step returned ${next === null ? 'null' : typeof next}, not an object`);
      next.schemaVersion = v + 1;
      cur = next;
    } catch (e) {
      throw new StoreError(`Migration from schema ${v} to ${v + 1} failed: ${e?.message ?? e}`, { code: 'STORE_MIGRATION_FAILED', cause: e });
    }
  }
  if (from === target) cur.schemaVersion = target;
  return cur;
}

/**
 * The v2 merge over defaults, with schemaVersion forced to CURRENT and written first.
 * Idempotent: feeding its output back in yields the same object with the same key order.
 */
function withDefaults(saved) {
  const d = defaults();
  const devices = Array.isArray(saved.devices) && saved.devices.length > 0
    ? saved.devices.map((u) => {
      const base = deviceDefaults(u.id);
      const unit = { ...base, ...u };
      if (!Array.isArray(unit.effects)) unit.effects = base.effects;
      if (!Array.isArray(unit.relays)) unit.relays = base.relays;
      return unit;
    })
    : d.devices;
  const seed = seedContent();
  const profiles = Array.isArray(saved.profiles) && saved.profiles.length > 0
    ? saved.profiles.map((p) => ({
      id: p.id,
      name: typeof p.name === 'string' ? p.name : p.id,
      layout: p.layout ?? null,
      theme: { accent: null, ...(isPlainObject(p.theme) ? p.theme : {}) },
      playlists: Array.isArray(p.playlists) ? p.playlists : [],
      scenes: Array.isArray(p.scenes) ? p.scenes : [],
      schedules: Array.isArray(p.schedules) ? p.schedules : [],
      stations: Array.isArray(p.stations) ? p.stations : [],
      ...Object.fromEntries(Object.entries(p).filter(([k]) => !PROFILE_KEYS.includes(k))),
    }))
    : [profileDefaults('default', 'Default', seed)];
  const activeProfile = profiles.some((p) => p.id === saved.activeProfile) ? saved.activeProfile : profiles[0].id;
  const defaultDevice = devices.some((u) => u.id === saved.defaultDevice) ? saved.defaultDevice : devices[0].id;
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...d,
    ...saved,
    defaultDevice,
    devices,
    groups: Array.isArray(saved.groups) ? saved.groups : [],
    props: Array.isArray(saved.props) ? saved.props : [],
    layouts: Array.isArray(saved.layouts) ? saved.layouts : [],
    profiles,
    activeProfile,
    output: { ...d.output, ...saved.output },
    ma: { ...maDefaults(), ...saved.ma, players: Array.isArray(saved.ma?.players) ? saved.ma.players : [], sources: cleanSources(saved.ma?.sources, devices) },
    schemaVersion: CURRENT_SCHEMA_VERSION, // eslint-disable-line no-dupe-keys
  };
}

export class Store {
  constructor(dir) {
    dir = path.resolve(dir);
    this.file = path.join(dir, 'lumitunes.json');
    fs.mkdirSync(dir, { recursive: true });
    // Fall back to the pre-rename file (lumitune.json); the next save writes lumitunes.json.
    const legacy = path.join(dir, 'lumitune.json');
    const source = !fs.existsSync(this.file) && fs.existsSync(legacy) ? legacy : this.file;
    const fail = (code, what, fix, cause) => new StoreError(`${source} ${what} ${fix} ${UNTOUCHED}`, { code, file: source, cause });

    // 1-2. Read. ENOENT on both files is a first run; any other read error refuses.
    let bytes = null;
    try {
      bytes = fs.readFileSync(source);
    } catch (e) {
      if (e?.code !== 'ENOENT') {
        throw fail('STORE_UNREADABLE', `could not be read (${e?.code ?? e?.message ?? e}).`,
          'Check that it is a regular file and that Lumitunes may read it, then restart.', e);
      }
    }

    let raw;
    let from;
    if (bytes === null) {
      raw = { schemaVersion: CURRENT_SCHEMA_VERSION };
      from = CURRENT_SCHEMA_VERSION;
    } else {
      // 3. Parse and validate.
      const corruptFix = 'Fix the JSON by hand or restore a backup (lumitunes.json.v<N>.bak), or move it away to start with defaults.';
      try {
        raw = JSON.parse(bytes.toString('utf8'));
      } catch (e) {
        throw fail('STORE_CORRUPT', `is not valid JSON (${e.message}).`, corruptFix, e);
      }
      if (!isPlainObject(raw)) {
        const kind = raw === null ? 'null' : Array.isArray(raw) ? 'an array' : typeof raw;
        throw fail('STORE_CORRUPT', `does not hold a JSON object (found ${kind}).`, corruptFix);
      }
      from = versionOf(raw);
      if (!isValidVersion(from)) {
        throw fail('STORE_CORRUPT', `has an invalid schemaVersion ${JSON.stringify(raw.schemaVersion)}; it must be a non-negative integer.`, corruptFix);
      }
      // 4. Newer than this build.
      if (from > CURRENT_SCHEMA_VERSION) {
        throw fail('STORE_TOO_NEW', `has schemaVersion ${from}, but this Lumitunes supports up to ${CURRENT_SCHEMA_VERSION}.`,
          `It was written by a newer Lumitunes; upgrade, or restore ${this.file}.v${CURRENT_SCHEMA_VERSION}.bak.`);
      }
    }

    // 5. Migrate (pure; nothing written yet).
    let migrated = raw;
    if (from < CURRENT_SCHEMA_VERSION) {
      try {
        migrated = migrate(raw);
      } catch (e) {
        const msg = e instanceof StoreError ? e.message : `Migration failed: ${e?.message ?? e}`;
        throw fail('STORE_MIGRATION_FAILED', `could not be migrated from schema ${from} to ${CURRENT_SCHEMA_VERSION}: ${msg}`,
          'Report this bug and keep running the previous Lumitunes version until it is fixed.', e);
      }
    }

    // 3b. Validate the v2 shape (device ids, group ids) before anything is written.
    if (bytes !== null) {
      const problem = v2Problem(migrated) ?? v3Problem(migrated);
      if (problem) {
        throw fail('STORE_CORRUPT', `${problem}.`,
          'Fix the device and group ids by hand or restore a backup (lumitunes.json.v<N>.bak).');
      }
    }

    if (from < CURRENT_SCHEMA_VERSION) {
      // 6. Back up the original bytes, never replacing an existing backup. The legacy source
      // is never written, so it needs no backup.
      if (source === this.file) {
        try {
          fs.copyFileSync(source, `${this.file}.v${from}.bak`, fs.constants.COPYFILE_EXCL);
        } catch (e) {
          if (e?.code !== 'EEXIST') {
            // Refuse rather than migrate without a safety copy (e.g. a read-only data dir).
            throw fail('STORE_UNREADABLE', `could not be backed up before migrating (${e?.code ?? e?.message ?? e}).`,
              'Check that the data directory is writable, or make a copy of the file and remove it.', e);
          }
        }
      }
    }

    // 7-8.
    this.data = installAccessors(withDefaults(migrated));
    this.migratedFrom = from < CURRENT_SCHEMA_VERSION ? from : null;
    this.timer = null;
  }

  /** The active profile object. */
  profile() { return activeProfileOf(this.data); }

  profileById(id) { return this.data.profiles.find((p) => p.id === id); }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }

  flush() {
    clearTimeout(this.timer);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  static id() { return crypto.randomUUID().slice(0, 8); }
}
