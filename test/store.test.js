import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';

// S05 harness fix (as in test/frontend.test.js): with --test-force-exit the runner can exit before the reporter
// has written the last results, so a run silently reports fewer tests. Drain the pipeline after the last test.
after(async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  await new Promise((r) => process.stdout.write('', r));
  await new Promise((r) => setTimeout(r, 20));
});

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-store-'));

test('reads the pre-rename lumitune.json when lumitunes.json is missing', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'lumitune.json'), JSON.stringify({ device: { host: '192.168.1.50' } }));
  const store = new Store(dir);
  assert.equal(store.data.devices[0].host, '192.168.1.50');
  store.flush();
  assert.ok(fs.existsSync(path.join(dir, 'lumitunes.json')));
});

test('prefers lumitunes.json over the legacy file', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'lumitune.json'), JSON.stringify({ device: { host: '192.168.1.50' } }));
  fs.writeFileSync(path.join(dir, 'lumitunes.json'), JSON.stringify({ device: { host: '192.168.1.60' } }));
  assert.equal(new Store(dir).data.devices[0].host, '192.168.1.60');
});

// ---------------------------------------------------------------------------------------------
// S01: schemaVersion, migrations, refusal to overwrite unreadable data.
// Namespace import so a missing export fails the one test that needs it, not the whole file.
import * as S from '../src/store.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FIXTURES = fileURLToPath(new URL('./fixtures/store/', import.meta.url));
const REPO = fileURLToPath(new URL('../', import.meta.url));
const fixtureBytes = (name) => fs.readFileSync(path.join(FIXTURES, name));
const listDir = (dir) => fs.readdirSync(dir).sort();

/** Fresh data dir holding `bytes` as `name`. */
function dirWith(name, bytes) {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, name), bytes);
  return dir;
}

/**
 * S05: the v3 `profiles[0]` built from a file's top-level scenes/schedules/stations (absent ones use the seed).
 * Uses the literal seed below, not the code under test.
 */
function expectedDefaultProfile(saved) {
  const seed = SEED();
  return {
    id: 'default', name: 'Default', layout: null, theme: { accent: null }, playlists: [],
    scenes: saved.scenes ?? seed.scenes, schedules: saved.schedules ?? seed.schedules, stations: saved.stations ?? seed.stations,
  };
}

/**
 * The expected schema-v3 object for a v0.1, v1 or v2 fixture, built independently of the code under
 * test: the top-level device/effects/relays become devices[0] (id 'main'), the top-level
 * scenes/schedules/stations become profiles[0] ('default'), over the defaults.
 */
function expectedMerge(fixtureName) {
  const saved = JSON.parse(fixtureBytes(fixtureName).toString('utf8'));
  const d = S.defaults();
  const { device, effects, relays, schemaVersion: _v, scenes: _s, schedules: _h, stations: _t, ...rest } = saved;
  const unit = Array.isArray(saved.devices) ? { ...d.devices[0], ...saved.devices[0] } : { ...d.devices[0], ...device, id: 'main' };
  if (Array.isArray(effects)) unit.effects = effects;
  if (Array.isArray(relays)) unit.relays = relays;
  return {
    ...d, ...rest, defaultDevice: 'main', devices: [unit], groups: [], output: { ...d.output, ...saved.output },
    props: [], layouts: [], profiles: [expectedDefaultProfile(saved)], activeProfile: 'default', schemaVersion: 3,
  };
}

/** S05: a saved v3 file keeps scenes/schedules/stations only inside profiles, never at the top level. */
function assertV3File(parsed, what = 'saved file') {
  assert.equal(parsed.schemaVersion, 3, `${what}: schemaVersion`);
  assert.equal(Object.keys(parsed)[0], 'schemaVersion', `${what}: schemaVersion is the first key`);
  for (const k of ['scenes', 'schedules', 'stations']) assert.equal(Object.hasOwn(parsed, k), false, `${what}: no top-level ${k}`);
  assert.ok(Array.isArray(parsed.profiles) && parsed.profiles.length > 0, `${what}: profiles`);
  assert.ok(parsed.profiles.some((p) => p.id === parsed.activeProfile), `${what}: activeProfile names a profile`);
}

// The seed content every fresh install (and a v2 file without these keys) gets, exactly as defaults() held it in S04.
const SEED = () => ({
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

const V2_BASE = () => ({ schemaVersion: 2, defaultDevice: 'main', devices: [{ id: 'main', host: '10.0.0.5' }], groups: [] });
const V3_PROFILE = (id = 'default', extra = {}) => ({ id, name: id === 'default' ? 'Default' : id, layout: null, theme: { accent: null }, playlists: [], scenes: [], schedules: [], stations: [], ...extra });
/** S05: a complete minimal v3 file (what a current Lumitunes writes, minus the defaults it fills). */
const V3_BASE = () => ({
  schemaVersion: 3, defaultDevice: 'main', devices: [{ id: 'main', host: '10.0.0.5' }], groups: [],
  props: [], layouts: [], profiles: [V3_PROFILE()], activeProfile: 'default',
});

test('exports CURRENT_SCHEMA_VERSION, MIGRATIONS, migrate and StoreError', () => {
  assert.equal(S.CURRENT_SCHEMA_VERSION, 3); // S05
  assert.equal(typeof S.deviceDefaults, 'function');
  assert.ok(S.DEVICE_ID_RE instanceof RegExp);
  assert.ok(Array.isArray(S.MIGRATIONS));
  assert.equal(typeof S.migrate, 'function');
  assert.equal(typeof S.StoreError, 'function');
  const e = new S.StoreError('boom');
  assert.ok(e instanceof Error);
});

test('MIGRATIONS.length === CURRENT_SCHEMA_VERSION and 0->1 is the identity', () => {
  assert.equal(S.MIGRATIONS.length, S.CURRENT_SCHEMA_VERSION);
  const sample = { a: 1, nested: { b: [1, 2] } };
  assert.deepEqual(S.MIGRATIONS[0](structuredClone(sample)), sample);
});

test('MIGRATIONS[1] (1 -> 2) moves device/effects/relays into devices[0] and is pure', () => {
  assert.equal(typeof S.MIGRATIONS[1], 'function');
  const effects = [{ n: 1, name: 'X', colors: ['#000', '#fff'], favorite: true }];
  const relays = [{ ch: 1, name: 'Lamp', enabled: true }];
  const input = { device: { name: 'Patio', host: '1.2.3.4', port: 1, localPort: 2, tcpPort: 3 }, effects, relays, stations: [], publicBaseUrl: 'x' };
  const frozen = structuredClone(input);
  const out = S.MIGRATIONS[1](structuredClone(input));
  assert.deepEqual(out, {
    stations: [], publicBaseUrl: 'x', defaultDevice: 'main', groups: [],
    devices: [{ name: 'Patio', host: '1.2.3.4', port: 1, localPort: 2, tcpPort: 3, id: 'main', effects, relays }],
  });
  assert.deepEqual(input, frozen);
});

test('MIGRATIONS[1] accepts partial input: no effects/relays/device keys are invented', () => {
  assert.equal(typeof S.MIGRATIONS[1], 'function');
  assert.deepEqual(S.MIGRATIONS[1]({ device: { host: 'h' } }), { defaultDevice: 'main', groups: [], devices: [{ host: 'h', id: 'main' }] });
  assert.deepEqual(S.MIGRATIONS[1]({}), { defaultDevice: 'main', groups: [], devices: [{ id: 'main' }] });
  assert.deepEqual(S.MIGRATIONS[1]({ device: 'junk', effects: 'junk', relays: null }), { defaultDevice: 'main', groups: [], devices: [{ id: 'main' }] });
});

test('first run: v3 defaults with schemaVersion 3, migratedFrom null, no file until save', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  assert.equal(store.data.schemaVersion, 3);
  assert.equal(store.migratedFrom, null);
  assert.deepEqual(store.data, { ...S.defaults(), schemaVersion: 3 });
  assert.deepEqual(store.data.profiles, [expectedDefaultProfile({})], 'S05: the default profile holds the seed');
  assert.equal(store.data.activeProfile, 'default');
  assert.deepEqual(store.data.props, []);
  assert.deepEqual(store.data.layouts, []);
  assert.equal(store.data.defaultDevice, 'main');
  assert.deepEqual(store.data.groups, []);
  assert.equal(store.data.devices.length, 1);
  assert.equal(store.data.devices[0].id, 'main');
  assert.equal(store.data.devices[0].effects.length, 10);
  assert.equal(store.data.devices[0].relays.length, 6);
  for (const k of ['device', 'effects', 'relays']) assert.equal(Object.hasOwn(store.data, k), false, `no top-level ${k} in v2`);
  assert.deepEqual(listDir(dir), []);
  store.flush();
  assert.deepEqual(listDir(dir), ['lumitunes.json'], 'S05: a fresh install starts at 3, no migration, no backup');
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8')))[0], 'schemaVersion');
  assertV3File(JSON.parse(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8')), 'first-run file');
});

test('v0.1 full fixture: migrates, round-trips byte-stable, and keeps a .v0.bak', () => {
  const original = fixtureBytes('v0.1-full.json');
  assert.equal(Object.hasOwn(JSON.parse(original.toString('utf8')), 'schemaVersion'), false, 'fixture is a v0.1 file');
  const dir = dirWith('lumitunes.json', original);
  const file = path.join(dir, 'lumitunes.json');

  const store = new Store(dir);
  assert.equal(store.data.schemaVersion, 3);
  assert.equal(store.migratedFrom, 0);
  assert.deepEqual(store.data, expectedMerge('v0.1-full.json'));
  // The edits made when generating the fixture survive.
  assert.equal(store.data.devices[0].host, '192.168.1.77');
  assert.equal(store.data.devices[0].name, 'Patio LiteTunes');
  assert.equal(store.data.defaultDevice, 'main');
  assert.ok(store.data.scenes.some((s) => s.id === 'movie'));
  assert.ok(store.data.schedules.some((s) => s.id === 'evening'));
  assert.ok(store.data.stations.some((s) => s.id === 'kexp'));
  assert.equal(store.data.devices[0].effects[2].name, 'Sunset');

  // Backup of the original bytes, written at load time.
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v0.bak')).equals(original));
  assert.ok(fs.readFileSync(file).equals(original), 'loading alone does not rewrite the file');

  store.flush();
  const first = fs.readFileSync(file);
  assert.equal(Object.keys(JSON.parse(first.toString('utf8')))[0], 'schemaVersion');
  assert.equal(JSON.parse(first.toString('utf8')).schemaVersion, 3);
  // S05: the file's scenes/schedules/stations now live in profiles[0] (was: top level).
  const saved = JSON.parse(first.toString('utf8'));
  assertV3File(saved);
  assert.ok(saved.profiles[0].scenes.some((s) => s.id === 'movie'));
  assert.ok(saved.profiles[0].schedules.some((s) => s.id === 'evening'));
  assert.ok(saved.profiles[0].stations.some((s) => s.id === 'kexp'));

  const again = new Store(dir);
  assert.equal(again.migratedFrom, null, 'a v3 file is not migrated again');
  assert.deepEqual(again.data, store.data);
  again.flush();
  assert.ok(fs.readFileSync(file).equals(first), 'flush is byte-stable');
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v0.bak')).equals(original), 'backup untouched');
  assert.deepEqual(listDir(dir), ['lumitunes.json', 'lumitunes.json.v0.bak']);
});

test('v0.1 partial fixture is merged over defaults and migrated', () => {
  const original = fixtureBytes('v0.1-partial.json');
  const dir = dirWith('lumitunes.json', original);
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 0);
  assert.deepEqual(store.data, expectedMerge('v0.1-partial.json'));
  assert.equal(store.data.devices[0].port, 58899);
  assert.equal(store.data.devices[0].name, S.defaults().devices[0].name);
  assert.equal(store.data.devices[0].effects.length, 10, 'effects filled from defaults');
  assert.equal(store.data.devices[0].relays.length, 6, 'relays filled from defaults');
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v0.bak')).equals(original));
});

test('legacy lumitune.json fixture migrates without a backup and without touching the legacy file', () => {
  const original = fixtureBytes('lumitune-legacy.json');
  const dir = dirWith('lumitune.json', original);
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 0);
  assert.equal(store.data.schemaVersion, 3);
  assert.deepEqual(store.data, expectedMerge('lumitune-legacy.json'));
  assert.deepEqual(listDir(dir), ['lumitune.json'], 'no backup, no new file before flush');
  store.flush();
  assert.deepEqual(listDir(dir), ['lumitune.json', 'lumitunes.json']);
  assert.ok(fs.readFileSync(path.join(dir, 'lumitune.json')).equals(original), 'legacy file is never written');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8')).schemaVersion, 3);
  // The legacy file's own scenes land in the default profile.
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8'));
  assertV3File(saved);
  assert.deepEqual(saved.profiles[0].scenes, JSON.parse(original.toString('utf8')).scenes);
});

test('a v1 file migrates to v3: .v1.bak, migratedFrom 1, unknown keys kept', () => {
  const bytes = JSON.stringify({ schemaVersion: 1, device: { host: '10.0.0.9' }, somethingElse: { x: 1 } });
  const dir = dirWith('lumitunes.json', bytes);
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 1);
  assert.equal(store.data.schemaVersion, 3);
  assert.equal(store.data.devices[0].host, '10.0.0.9');
  assert.equal(store.data.devices[0].id, 'main');
  assert.deepEqual(store.data.somethingElse, { x: 1 });
  assert.deepEqual(listDir(dir), ['lumitunes.json', 'lumitunes.json.v1.bak']);
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json.v1.bak'), 'utf8'), bytes);
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8'), bytes, 'loading alone does not rewrite the file');
});

for (const [fixture, label] of [['v1-full.json', 'full'], ['v1-partial.json', 'partial']]) {
  test(`v1 ${label} fixture: migrates to v3, backs up as .v1.bak, round-trips byte-stable`, () => {
    const original = fixtureBytes(fixture);
    assert.equal(JSON.parse(original.toString('utf8')).schemaVersion, 1, 'fixture is a v1 file');
    const dir = dirWith('lumitunes.json', original);
    const file = path.join(dir, 'lumitunes.json');

    const store = new Store(dir);
    assert.equal(store.migratedFrom, 1);
    assert.equal(store.data.schemaVersion, 3);
    assert.deepEqual(store.data, expectedMerge(fixture));
    assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v1.bak')).equals(original));
    assert.ok(!fs.existsSync(path.join(dir, 'lumitunes.json.v0.bak')), 'no .v0.bak for a v1 file');
    assert.ok(fs.readFileSync(file).equals(original));

    store.flush();
    const first = fs.readFileSync(file);
    const parsed = JSON.parse(first.toString('utf8'));
    assert.equal(Object.keys(parsed)[0], 'schemaVersion');
    assert.equal(parsed.schemaVersion, 3);
    assert.equal(parsed.defaultDevice, 'main');
    assert.deepEqual(parsed.groups, []);
    for (const k of ['device', 'effects', 'relays']) assert.equal(Object.hasOwn(parsed, k), false, `no top-level ${k}`);
    assertV3File(parsed);
    assert.deepEqual(parsed.profiles[0], expectedDefaultProfile(JSON.parse(original.toString('utf8'))), 'the v1 lists moved into profiles[0]');

    const again = new Store(dir);
    assert.equal(again.migratedFrom, null);
    assert.deepEqual(again.data, store.data);
    again.flush();
    assert.ok(fs.readFileSync(file).equals(first), 'flush is byte-stable');
    assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v1.bak')).equals(original), 'backup untouched');
    assert.deepEqual(listDir(dir), ['lumitunes.json', 'lumitunes.json.v1.bak']);
  });
}

test('v1 full fixture keeps its edits on the migrated device', () => {
  const store = new Store(dirWith('lumitunes.json', fixtureBytes('v1-full.json')));
  const u = store.data.devices[0];
  assert.equal(u.host, '192.168.1.77');
  assert.equal(u.name, 'Patio LiteTunes');
  assert.equal(u.effects[2].name, 'Sunset');
  assert.equal(u.effects[2].favorite, true);
  assert.ok(store.data.scenes.some((s) => s.id === 'movie'));
  assert.equal(store.data.publicBaseUrl, 'http://192.168.1.10:8080');
});

test('a v1 backup that already exists is never replaced', () => {
  const dir = dirWith('lumitunes.json', fixtureBytes('v1-full.json'));
  fs.writeFileSync(path.join(dir, 'lumitunes.json.v1.bak'), 'older');
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json.v1.bak'), 'utf8'), 'older');
});

test('v0.1 -> v3 in one load: one .v0.bak, no .v1.bak or .v2.bak, same result as the v1 route', () => {
  const dir = dirWith('lumitunes.json', fixtureBytes('v0.1-full.json'));
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 0);
  assert.deepEqual(listDir(dir), ['lumitunes.json', 'lumitunes.json.v0.bak']);
  const viaV1 = new Store(dirWith('lumitunes.json', fixtureBytes('v1-full.json')));
  assert.deepEqual(store.data, viaV1.data);
});

// ---- withDefaults / load-time defaults (S05: a v3 file is the current one)
test('a valid v3 file is not migrated; devices are filled from deviceDefaults and are idempotent', () => {
  const v3 = { ...V3_BASE(), devices: [{ id: 'main', host: '10.0.0.5' }, { id: 'roof', name: 'Roof', host: '10.0.0.6', effects: [{ n: 1, name: 'Only', colors: ['#000', '#111'], favorite: false }] }] };
  const dir = dirWith('lumitunes.json', JSON.stringify(v3));
  const store = new Store(dir);
  assert.equal(store.migratedFrom, null);
  assert.deepEqual(listDir(dir), ['lumitunes.json']);
  const [main, roof] = store.data.devices;
  assert.deepEqual({ ...main }, { ...S.deviceDefaults('main'), host: '10.0.0.5' });
  assert.equal(roof.effects.length, 1, 'an existing effects array is kept as is');
  assert.equal(roof.relays.length, 6, 'missing relays are filled');
  assert.equal(roof.port, S.deviceDefaults('roof').port);
  store.flush();
  const first = fs.readFileSync(path.join(dir, 'lumitunes.json'));
  new Store(dir).flush();
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json')).equals(first));
});

test('v2 defaultDevice naming a missing device falls back to the first device; bad groups become []', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify({ ...V2_BASE(), defaultDevice: 'ghost', groups: 'nope' }));
  const store = new Store(dir);
  assert.equal(store.data.defaultDevice, 'main');
  assert.deepEqual(store.data.groups, []);
});

test('v2 file with an empty or missing devices list gets the default device', () => {
  for (const devices of [[], undefined]) {
    const v2 = { schemaVersion: 2, groups: [] };
    if (devices) v2.devices = devices;
    const store = new Store(dirWith('lumitunes.json', JSON.stringify(v2)));
    assert.equal(store.data.devices.length, 1);
    assert.equal(store.data.devices[0].id, 'main');
    assert.equal(store.data.defaultDevice, 'main');
  }
});

test('deviceDefaults(id) and DEVICE_ID_RE', () => {
  const u = S.deviceDefaults('roof');
  assert.equal(u.id, 'roof');
  assert.equal(u.effects.length, 10);
  assert.equal(u.relays.length, 6);
  for (const k of ['name', 'host', 'port', 'localPort', 'tcpPort']) assert.ok(k in u, k);
  for (const ok of ['main', 'a', '0', 'roof-2', 'a'.repeat(32)]) assert.ok(S.DEVICE_ID_RE.test(ok), ok);
  for (const bad of ['', 'Main', '-x', 'a_b', 'a b', 'a'.repeat(33), '*', 'é']) assert.ok(!S.DEVICE_ID_RE.test(bad), JSON.stringify(bad));
});

test('an existing backup is never replaced', () => {
  const original = fixtureBytes('v0.1-full.json');
  const dir = dirWith('lumitunes.json', original);
  fs.writeFileSync(path.join(dir, 'lumitunes.json.v0.bak'), 'precious older backup');
  // Decided in S01: skip the backup and carry on migrating; never replace and never refuse.
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 0);
  assert.equal(store.data.schemaVersion, 3);
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json.v0.bak'), 'utf8'), 'precious older backup');
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json')).equals(original));
});

test('a backup that cannot be written refuses with STORE_UNREADABLE and leaves the file alone', (t) => {
  const original = fixtureBytes('v0.1-full.json');
  const dir = dirWith('lumitunes.json', original);
  t.mock.method(fs, 'copyFileSync', () => { const e = new Error('read-only file system'); e.code = 'EROFS'; throw e; });
  let err;
  try { new Store(dir); } catch (e) { err = e; }
  assert.ok(err, 'constructor must throw');
  assert.equal(err.code, 'STORE_UNREADABLE');
  assert.ok(err.message.includes('EROFS'), err.message);
  assert.ok(err.message.includes('The file was left untouched.'), err.message);
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json')).equals(original));
  assert.ok(!fs.existsSync(path.join(dir, 'lumitunes.json.tmp')));
});

// ---- refusals
function assertRefusal(files, expectedCode, { culprit = 'lumitunes.json', make } = {}) {
  assert.ok(S.StoreError, 'StoreError is not exported');
  const dir = tmpDir();
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), bytes);
  const before = Object.fromEntries(listDir(dir).map((n) => [n, fs.readFileSync(path.join(dir, n))]));
  let err;
  try { new Store(dir); } catch (e) { err = e; }
  assert.ok(err, 'constructor must throw');
  assert.ok(err instanceof S.StoreError, `expected StoreError, got ${err?.name}: ${err?.message}`);
  assert.equal(err.code, expectedCode);
  const abs = path.join(dir, culprit);
  assert.ok(err.message.includes(abs), `message names the path ${abs}: ${err.message}`);
  assert.ok(err.message.includes('The file was left untouched.'), err.message);
  assert.equal(err.file, abs);
  // Nothing written: same file list, same bytes, no .tmp, no .bak.
  assert.deepEqual(listDir(dir), Object.keys(before).sort());
  for (const [n, b] of Object.entries(before)) assert.ok(fs.readFileSync(path.join(dir, n)).equals(b), `${n} unchanged`);
  assert.ok(!listDir(dir).some((n) => n.endsWith('.tmp') || n.endsWith('.bak')));
  return err;
}

const CORRUPT_CASES = {
  'truncated JSON': '{"device": {"host": "1.2.3',
  'empty file': '',
  'array': '[]',
  'null': 'null',
  'number': '42',
  'schemaVersion as string': '{"schemaVersion":"1"}',
  'schemaVersion negative': '{"schemaVersion":-1}',
  'schemaVersion fractional': '{"schemaVersion":1.5}',
  'schemaVersion null': '{"schemaVersion":null}',
};
for (const [label, bytes] of Object.entries(CORRUPT_CASES)) {
  test(`refuses a corrupt lumitunes.json (${label}) with STORE_CORRUPT`, () => {
    assertRefusal({ 'lumitunes.json': bytes }, 'STORE_CORRUPT');
  });
}

test('refuses a corrupt legacy-only lumitune.json with STORE_CORRUPT', () => {
  assertRefusal({ 'lumitune.json': '{"device":' }, 'STORE_CORRUPT', { culprit: 'lumitune.json' });
});

test('a corrupt lumitunes.json beside a valid legacy file refuses instead of falling back', () => {
  assertRefusal({ 'lumitunes.json': '{oops', 'lumitune.json': fixtureBytes('lumitune-legacy.json') }, 'STORE_CORRUPT');
});

test('refuses a file from a newer Lumitunes with STORE_TOO_NEW', () => {
  const bytes = JSON.stringify({ schemaVersion: 4, device: { host: '1.1.1.1' } });
  const err = assertRefusal({ 'lumitunes.json': bytes }, 'STORE_TOO_NEW');
  assert.match(err.message, /schemaVersion 4/);
  assert.match(err.message, /supports up to 3/);
});

// ---- S02 load-time validation of a v2 file (refused and left untouched, like S01)
const dev = (id) => ({ id, host: '10.0.0.5' });
const REFUSED_V2 = {
  'a devices value that is an object, not a list': { devices: { main: dev('main') } },
  'a devices value that is a string': { devices: 'main' },
  'a device entry that is not an object': { devices: ['main'] },
  'a device id with capitals': { devices: [dev('Main')], defaultDevice: 'Main' },
  'an empty device id': { devices: [dev('')], defaultDevice: '' },
  'a device id starting with a dash': { devices: [dev('-x')], defaultDevice: '-x' },
  'a device id with an underscore': { devices: [dev('a_b')], defaultDevice: 'a_b' },
  'a device id longer than 32 characters': { devices: [dev('a'.repeat(33))], defaultDevice: 'a'.repeat(33) },
  'a device without an id': { devices: [{ host: '10.0.0.5' }], defaultDevice: 'main' },
  'a numeric device id': { devices: [{ id: 5, host: '10.0.0.5' }], defaultDevice: 'main' },
  'a duplicate device id': { devices: [dev('main'), dev('main')] },
  'a group id equal to a device id': { devices: [dev('main'), dev('roof')], groups: [{ id: 'roof', name: 'R', members: [{ device: 'main', offsetMs: 0 }] }] },
  'the group id "*"': { devices: [dev('main')], groups: [{ id: '*', name: 'All', members: [{ device: 'main', offsetMs: 0 }] }] },
};
for (const [label, patch] of Object.entries(REFUSED_V2)) {
  test(`refuses a v2 file with ${label} with STORE_CORRUPT`, () => {
    assertRefusal({ 'lumitunes.json': JSON.stringify({ ...V2_BASE(), ...patch }) }, 'STORE_CORRUPT');
  });
  test(`S05 refuses a v3 file with ${label} with STORE_CORRUPT`, () => {
    assertRefusal({ 'lumitunes.json': JSON.stringify({ ...V3_BASE(), ...patch }) }, 'STORE_CORRUPT');
  });
}

test('a read error other than ENOENT refuses with STORE_UNREADABLE', () => {
  assert.ok(S.StoreError, 'StoreError is not exported');
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'lumitunes.json')); // exists, but reading it fails with EISDIR
  let err;
  try { new Store(dir); } catch (e) { err = e; }
  assert.ok(err instanceof S.StoreError, `expected StoreError, got ${err?.name}: ${err?.message}`);
  assert.equal(err.code, 'STORE_UNREADABLE');
  assert.ok(err.message.includes(path.join(dir, 'lumitunes.json')));
  assert.ok(err.message.includes('The file was left untouched.'));
  assert.deepEqual(listDir(dir), ['lumitunes.json']);
  assert.ok(fs.statSync(path.join(dir, 'lumitunes.json')).isDirectory());
});

test('a refused load never leaves a pending save that could overwrite the file', async () => {
  const dir = dirWith('lumitunes.json', '{"device":');
  try { new Store(dir); } catch { /* expected */ }
  await new Promise((r) => setTimeout(r, 300)); // longer than the 200 ms save debounce
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8'), '{"device":');
  assert.deepEqual(listDir(dir), ['lumitunes.json']);
});

// ---- migration mechanics
test('migrate runs the steps in order, sets the version per step and does not mutate the input', () => {
  assert.equal(typeof S.migrate, 'function');
  const calls = [];
  const a = (d) => { calls.push(['a', d.schemaVersion ?? 0]); d.fromA = true; return d; };
  const b = (d) => { calls.push(['b', d.schemaVersion]); d.fromB = d.fromA === true; return d; };
  const input = { keep: { deep: [1] } };
  const frozenCopy = structuredClone(input);
  const out = S.migrate(input, { migrations: [a, b] });
  assert.deepEqual(calls, [['a', 0], ['b', 1]]);
  assert.equal(out.schemaVersion, 2);
  assert.equal(out.fromA, true);
  assert.equal(out.fromB, true);
  assert.deepEqual(out.keep, { deep: [1] });
  assert.notEqual(out, input);
  assert.notEqual(out.keep, input.keep, 'deep copy');
  assert.deepEqual(input, frozenCopy, 'input not mutated');
});

test('migrate starts at the data schemaVersion', () => {
  const calls = [];
  const out = S.migrate({ schemaVersion: 1 }, { migrations: [() => calls.push('a'), (d) => { calls.push('b'); return d; }] });
  assert.deepEqual(calls, ['b']);
  assert.equal(out.schemaVersion, 2);
});

test('migrate with the real MIGRATIONS lands on CURRENT_SCHEMA_VERSION', () => {
  const out = S.migrate({ device: { host: 'x' } });
  assert.equal(out.schemaVersion, S.CURRENT_SCHEMA_VERSION);
  assert.equal(out.devices[0].host, 'x');
  assert.equal(out.devices[0].id, 'main');
  assert.equal(out.defaultDevice, 'main');
  assert.deepEqual(out.groups, []);
  assert.equal(Object.hasOwn(out, 'device'), false);
});

test('migrate of a v1 object lands on v3 and does not mutate the input', () => {
  const input = { schemaVersion: 1, device: { host: 'x' }, effects: [{ n: 1 }], relays: [{ ch: 1 }] };
  const frozen = structuredClone(input);
  const out = S.migrate(input);
  assert.equal(out.schemaVersion, 3);
  assert.deepEqual(out.profiles, [expectedDefaultProfile({})], 'S05: the 2 -> 3 step ran too');
  assert.deepEqual(out.devices, [{ host: 'x', id: 'main', effects: [{ n: 1 }], relays: [{ ch: 1 }] }]);
  assert.deepEqual(input, frozen);
});

test('migrate(null | [] | 5 | string) throws StoreError STORE_CORRUPT, not a TypeError', () => {
  for (const bad of [null, undefined, [], 5, 'x', true]) {
    let err;
    try { S.migrate(bad); } catch (e) { err = e; }
    assert.ok(err instanceof S.StoreError, `migrate(${JSON.stringify(bad)}): expected StoreError, got ${err?.name}: ${err?.message}`);
    assert.equal(err.code, 'STORE_CORRUPT');
  }
});

test('migrate with a schemaVersion that is not a non-negative integer throws STORE_CORRUPT', () => {
  for (const bad of ['1', -1, 1.5, null, NaN]) {
    let err;
    try { S.migrate({ schemaVersion: bad }); } catch (e) { err = e; }
    assert.ok(err instanceof S.StoreError, `schemaVersion ${JSON.stringify(bad)}: expected StoreError, got ${err?.name}`);
    assert.equal(err.code, 'STORE_CORRUPT');
  }
});

test('a throwing migration step gives STORE_MIGRATION_FAILED', () => {
  assert.ok(S.StoreError, 'StoreError is not exported');
  const boom = new Error('step exploded');
  let err;
  try { S.migrate({}, { migrations: [(d) => d, () => { throw boom; }] }); } catch (e) { err = e; }
  assert.ok(err instanceof S.StoreError, `expected StoreError, got ${err?.name}`);
  assert.equal(err.code, 'STORE_MIGRATION_FAILED');
  assert.match(err.message, /step exploded/);
});

// ---- CLI
test('CLI: a corrupt data file exits 1 with the message on stderr and leaves the file alone', async () => {
  const corrupt = '{"device": {"host"';
  const dir = dirWith('lumitunes.json', corrupt);
  const music = tmpDir();
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: REPO,
    env: { ...process.env, DATA_DIR: dir, MUSIC_DIR: music, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  let stdout = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdout.on('data', (d) => { stdout += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
  const [code, signal] = await new Promise((res) => child.once('exit', (c, s) => res([c, s])));
  clearTimeout(timer);
  assert.equal(signal, null, `process had to be killed (it started instead of refusing). stdout: ${stdout}`);
  assert.equal(code, 1, stderr);
  assert.match(stderr, /^Lumitunes: /m);
  assert.ok(stderr.includes(path.join(dir, 'lumitunes.json')), stderr);
  assert.ok(stderr.includes('The file was left untouched.'), stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8'), corrupt);
  assert.deepEqual(listDir(dir), ['lumitunes.json']);
});

// ---------------------------------------------------------------------------------------------
// S03 A12: the additive `ma` key (no schema bump), refusal of a non-object `ma`, file mode 0600.
const MA_DEFAULTS = { enabled: false, url: '', token: '', players: [], sources: {} }; // S04 adds `sources`

test('S03 maDefaults() exports the documented defaults and defaults() carries them', () => {
  assert.equal(typeof S.maDefaults, 'function', 'maDefaults is not exported');
  assert.deepEqual(S.maDefaults(), MA_DEFAULTS);
  assert.notEqual(S.maDefaults().players, S.maDefaults().players, 'fresh array per call');
  assert.notEqual(S.maDefaults().sources, S.maDefaults().sources, 'fresh object per call (S04)');
  assert.deepEqual(S.defaults().ma, MA_DEFAULTS);
});

test('S03 a v3 file without `ma` loads with defaults, stays v3, and flushes byte-stable', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify(V3_BASE()));
  const file = path.join(dir, 'lumitunes.json');
  const store = new Store(dir);
  assert.equal(store.data.schemaVersion, 3, 'no schema bump');
  assert.deepEqual(store.data.ma, MA_DEFAULTS);
  assert.equal(store.migratedFrom, null);
  store.flush();
  const first = fs.readFileSync(file);
  assert.equal(JSON.parse(first.toString('utf8')).schemaVersion, 3);
  assert.deepEqual(JSON.parse(first.toString('utf8')).ma, MA_DEFAULTS);
  const again = new Store(dir);
  assert.deepEqual(again.data, store.data);
  again.flush();
  assert.ok(fs.readFileSync(file).equals(first), 'second flush is byte-stable');
});

test('S03 a partial `ma` merges over the defaults and keeps its players', () => {
  const players = [{ device: 'main', playerId: 'uuid:abc', udn: 'uuid:abc', how: 'udn' }];
  const dir = dirWith('lumitunes.json', JSON.stringify({ ...V2_BASE(), ma: { enabled: true, url: 'ws://h:8095/ws', players, extra: 1 } }));
  const store = new Store(dir);
  assert.equal(store.data.ma.enabled, true);
  assert.equal(store.data.ma.url, 'ws://h:8095/ws');
  assert.equal(store.data.ma.token, '', 'missing token defaults');
  assert.deepEqual(store.data.ma.players, players);
  const dir2 = dirWith('lumitunes.json', JSON.stringify({ ...V2_BASE(), ma: { enabled: true, players: 'nope' } }));
  assert.deepEqual(new Store(dir2).data.ma.players, [], 'non-array players becomes []');
});

for (const [label, ma] of [['number', 5], ['string', '"x"'], ['array', []], ['null', null], ['boolean', true]]) {
  test(`S03 refuses \`ma\` that is ${label} with STORE_CORRUPT and leaves the file untouched`, () => {
    const bytes = JSON.stringify({ ...V2_BASE(), ma: typeof ma === 'string' ? JSON.parse(ma) : ma });
    assertRefusal({ 'lumitunes.json': bytes }, 'STORE_CORRUPT'); // S05: still refused before the 2 -> 3 backup
  });
  test(`S05 refuses \`ma\` that is ${label} in a v3 file with STORE_CORRUPT`, () => {
    const bytes = JSON.stringify({ ...V3_BASE(), ma: typeof ma === 'string' ? JSON.parse(ma) : ma });
    assertRefusal({ 'lumitunes.json': bytes }, 'STORE_CORRUPT');
  });
}

test('S03 a saved `ma` round-trips with its token and flush writes the file with mode 0600', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify(V2_BASE()));
  const file = path.join(dir, 'lumitunes.json');
  fs.chmodSync(file, 0o644);
  const store = new Store(dir);
  store.data.ma = { ...store.data.ma, enabled: true, url: 'ws://h:8095/ws', token: 'tok-secret' };
  store.flush();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(new Store(dir).data.ma.token, 'tok-secret');
  assert.ok(!listDir(dir).some((n) => n.endsWith('.tmp')));
});

test('S03 a fresh data dir creates lumitunes.json with mode 0600', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  store.flush();
  assert.equal(fs.statSync(path.join(dir, 'lumitunes.json')).mode & 0o777, 0o600);
});

// ---------------------------------------------------------------------------------------------
// S04 A8: `ma.sources` = { [deviceId]: 'lumitunes' | 'music-assistant' }, additive (no schema bump), sanitised on load.
const V2_TWO_UNITS = () => ({ ...V2_BASE(), devices: [{ id: 'main', host: '10.0.0.5' }, { id: 'roof', host: '10.0.0.6' }] });

test('S04 a v3 file without `ma.sources` (S03 shape) loads with {}, stays v3, makes no backup, and flushes byte-stable', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify({ ...V3_BASE(), ma: { enabled: true, url: 'ws://h:8095/ws', token: 't', players: [] } }));
  const store = new Store(dir);
  assert.deepEqual(store.data.ma.sources, {});
  assert.equal(store.data.schemaVersion, 3, 'no schema bump');
  assert.equal(S.CURRENT_SCHEMA_VERSION, 3);
  assert.equal(store.migratedFrom, null);
  store.flush();
  assert.deepEqual(listDir(dir), ['lumitunes.json'], 'no .bak: sources is additive, not a migration');
  const first = fs.readFileSync(path.join(dir, 'lumitunes.json'));
  assert.deepEqual(JSON.parse(first.toString('utf8')).ma.sources, {});
  const again = new Store(dir);
  assert.deepEqual(again.data, store.data);
  again.flush();
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json')).equals(first), 'byte-stable');
});

test('S04 valid `ma.sources` entries load and round-trip', () => {
  const sources = { main: 'music-assistant', roof: 'lumitunes' };
  const dir = dirWith('lumitunes.json', JSON.stringify({ ...V2_TWO_UNITS(), ma: { enabled: true, sources } }));
  const store = new Store(dir);
  assert.deepEqual(store.data.ma.sources, sources);
  store.flush();
  assert.deepEqual(new Store(dir).data.ma.sources, sources);
});

test('S04 `ma.sources` junk is dropped entry by entry, never refused: unknown unit, bad value, odd types, prototype keys', () => {
  const sources = {
    main: 'music-assistant', roof: 'spotify', ghost: 'music-assistant', '': 'music-assistant', constructor: 'music-assistant',
    toString: 'music-assistant', 'Main': 'music-assistant', 'main ': 'music-assistant',
  };
  // JSON.parse makes "__proto__" an own property (an object literal would not), so splice it into the text.
  const text = JSON.stringify({ ...V2_TWO_UNITS(), ma: { sources } }).replace('"sources":{', '"sources":{"__proto__":"music-assistant",');
  assert.ok(text.includes('"__proto__"'));
  const dir = dirWith('lumitunes.json', text);
  const store = new Store(dir);
  assert.deepEqual(store.data.ma.sources, { main: 'music-assistant' }, 'only a known unit with an enum value survives');
  assert.equal(Object.getPrototypeOf(store.data.ma.sources), Object.prototype, 'no prototype swap');
  assert.equal({}.polluted, undefined);
  for (const v of [5, null, true, {}, [], ['lumitunes'], 'Lumitunes', 'MUSIC-ASSISTANT', ' lumitunes']) {
    const d = dirWith('lumitunes.json', JSON.stringify({ ...V2_TWO_UNITS(), ma: { sources: { main: v, roof: 'lumitunes' } } }));
    assert.deepEqual(new Store(d).data.ma.sources, { roof: 'lumitunes' }, `value ${JSON.stringify(v)} dropped`);
  }
});

for (const [label, sources] of [['a string', 'x'], ['a number', 7], ['an array', ['main']], ['null', null], ['true', true]]) {
  test(`S04 \`ma.sources\` that is ${label} becomes {} and the file still loads`, () => {
    const dir = dirWith('lumitunes.json', JSON.stringify({ ...V2_BASE(), ma: { enabled: true, sources } }));
    const store = new Store(dir);
    assert.deepEqual(store.data.ma.sources, {});
    assert.equal(store.data.ma.enabled, true, 'the rest of ma is kept');
  });
}

test('S04 sources for a unit that no longer exists are dropped on load (devices decide)', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify({ ...V2_BASE(), ma: { sources: { main: 'music-assistant', roof: 'music-assistant' } } }));
  assert.deepEqual(new Store(dir).data.ma.sources, { main: 'music-assistant' });
});

test('S04 a v0.1 file migrates and its `ma` (absent) gives sources {}', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify({ device: { host: '10.0.0.5' } }));
  const store = new Store(dir);
  assert.equal(store.data.schemaVersion, 3);
  assert.deepEqual(store.data.ma.sources, {});
});

// ---------------------------------------------------------------------------------------------
// S05 (design section 2): schema 3. Scenes, schedules and stations move into profiles[]; props, layouts and
// activeProfile are added; the 2 -> 3 step refuses a present non-list; v3Problem refuses a bad profile table;
// non-enumerable compatibility accessors keep `store.data.scenes` etc. working on the active profile.

test('S05 seedContent() is exported, holds the S04 seed exactly, and is fresh per call', () => {
  assert.equal(typeof S.seedContent, 'function', 'seedContent is not exported');
  assert.deepEqual(S.seedContent(), SEED());
  assert.notEqual(S.seedContent().scenes, S.seedContent().scenes, 'fresh arrays per call');
  assert.notEqual(S.seedContent().scenes[0], S.seedContent().scenes[0], 'fresh objects per call');
});

test('S05 defaults(): props, layouts, one default profile with the seed, activeProfile; no enumerable top-level lists', () => {
  const d = S.defaults();
  assert.deepEqual(d.props, []);
  assert.deepEqual(d.layouts, []);
  assert.equal(d.activeProfile, 'default');
  assert.deepEqual(d.profiles, [expectedDefaultProfile({})]);
  assert.deepEqual(Object.keys(d.profiles[0]), ['id', 'name', 'layout', 'theme', 'playlists', 'scenes', 'schedules', 'stations'], 'profile key order');
  for (const k of ['scenes', 'schedules', 'stations']) {
    assert.ok(!Object.keys(d).includes(k), `defaults() has no enumerable top-level ${k}`);
    assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(d)), k), false, `${k} is not serialised`);
  }
  // Settled in the S05 test contract: defaults() already carries the accessors, so hubs built on a bare
  // `{ data: defaults() }` store (test/events.test.js, test/frontend.test.js) still see the active profile's lists.
  for (const k of ['scenes', 'schedules', 'stations']) {
    assert.equal(d[k], d.profiles[0][k], `defaults().${k} reads the active profile`);
  }
});

test('S05 MIGRATIONS[2] (2 -> 3) moves the three lists into profiles[0] and adds props, layouts, activeProfile; pure', () => {
  assert.equal(S.MIGRATIONS.length, 3);
  assert.equal(typeof S.MIGRATIONS[2], 'function');
  const scenes = [{ id: 'a', name: 'A', actions: [] }];
  const schedules = [{ id: 'b', name: 'B', enabled: true, time: '07:00', days: [], actions: [] }];
  const stations = [{ id: 'c', name: 'C', url: 'https://x.invalid/c' }];
  const input = { defaultDevice: 'main', devices: [{ id: 'main' }], groups: [], other: { keep: 1 }, scenes, schedules, stations };
  const frozen = structuredClone(input);
  const out = S.MIGRATIONS[2](structuredClone(input));
  assert.deepEqual(out, {
    defaultDevice: 'main', devices: [{ id: 'main' }], groups: [], other: { keep: 1 },
    props: [], layouts: [], activeProfile: 'default',
    profiles: [{ id: 'default', name: 'Default', layout: null, theme: { accent: null }, playlists: [], scenes, schedules, stations }],
  });
  for (const k of ['scenes', 'schedules', 'stations']) assert.equal(Object.hasOwn(out, k), false, `no top-level ${k} after 2 -> 3`);
  assert.deepEqual(input, frozen, 'input not mutated');
});

test('S05 MIGRATIONS[2]: an absent list takes the seed, an empty list stays empty', () => {
  const out = S.MIGRATIONS[2]({ scenes: [] });
  assert.deepEqual(out.profiles[0].scenes, [], 'a user who deleted every scene keeps none');
  assert.deepEqual(out.profiles[0].schedules, SEED().schedules);
  assert.deepEqual(out.profiles[0].stations, SEED().stations);
  assert.deepEqual(S.MIGRATIONS[2]({}).profiles[0], expectedDefaultProfile({}));
});

for (const k of ['scenes', 'schedules', 'stations']) {
  test(`S05 MIGRATIONS[2] throws for a present non-list "${k}"; the Store refuses with STORE_MIGRATION_FAILED and writes nothing`, () => {
    for (const v of [null, 'x', 5, true, { a: 1 }]) {
      assert.throws(() => S.MIGRATIONS[2]({ [k]: v }), Error, `${k}: ${JSON.stringify(v)}`);
      let err;
      try { S.migrate({ ...V2_BASE(), [k]: v }); } catch (e) { err = e; }
      assert.equal(err?.code, 'STORE_MIGRATION_FAILED', `migrate with ${k}: ${JSON.stringify(v)}`);
      const e2 = assertRefusal({ 'lumitunes.json': JSON.stringify({ ...V2_BASE(), [k]: v }) }, 'STORE_MIGRATION_FAILED');
      assert.match(e2.message, new RegExp(k), 'the message names the bad key');
    }
  });
}

test('S05 refusing a v1 file whose scenes are not a list leaves it untouched with no .v1.bak', () => {
  assertRefusal({ 'lumitunes.json': JSON.stringify({ schemaVersion: 1, device: { host: 'h' }, scenes: 'nope' }) }, 'STORE_MIGRATION_FAILED');
});

for (const [fixture, label] of [['v2-full.json', 'full'], ['v2-partial.json', 'partial']]) {
  test(`S05 v2 ${label} fixture: migrates to v3, backs up as .v2.bak, round-trips byte-stable`, () => {
    const original = fixtureBytes(fixture);
    const v2 = JSON.parse(original.toString('utf8'));
    assert.equal(v2.schemaVersion, 2, 'fixture is a v2 file');
    const dir = dirWith('lumitunes.json', original);
    const file = path.join(dir, 'lumitunes.json');

    const store = new Store(dir);
    assert.equal(store.migratedFrom, 2);
    assert.equal(store.data.schemaVersion, 3);
    assert.deepEqual(store.data, expectedMerge(fixture));
    assert.deepEqual(store.data.profiles[0].scenes, v2.scenes, 'the v2 scenes are the default profile');
    assert.deepEqual(store.data.profiles[0].schedules, v2.schedules);
    assert.deepEqual(store.data.profiles[0].stations, v2.stations);
    assert.deepEqual(listDir(dir), ['lumitunes.json', 'lumitunes.json.v2.bak']);
    assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v2.bak')).equals(original), 'backup holds the original bytes');
    assert.ok(fs.readFileSync(file).equals(original), 'loading alone does not rewrite the file');

    store.flush();
    const first = fs.readFileSync(file);
    const parsed = JSON.parse(first.toString('utf8'));
    assertV3File(parsed);
    assert.deepEqual(Object.keys(parsed.profiles[0]), ['id', 'name', 'layout', 'theme', 'playlists', 'scenes', 'schedules', 'stations']);
    assert.deepEqual(parsed.profiles[0].scenes, v2.scenes);
    assert.equal(parsed.activeProfile, 'default');
    assert.deepEqual(parsed.props, []);
    assert.deepEqual(parsed.layouts, []);

    const again = new Store(dir);
    assert.equal(again.migratedFrom, null, 'a v3 file is not migrated again');
    assert.deepEqual(again.data, store.data);
    again.flush();
    assert.ok(fs.readFileSync(file).equals(first), 'flush is byte-stable');
    assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v2.bak')).equals(original), 'backup untouched');
    assert.deepEqual(listDir(dir), ['lumitunes.json', 'lumitunes.json.v2.bak']);
  });
}

test('S05 v2 full fixture keeps its edits in the default profile', () => {
  const store = new Store(dirWith('lumitunes.json', fixtureBytes('v2-full.json')));
  assert.ok(store.data.profiles[0].scenes.some((s) => s.id === 'movie'));
  assert.ok(store.data.profiles[0].schedules.some((s) => s.id === 'evening'));
  assert.ok(store.data.profiles[0].stations.some((s) => s.id === 'kexp'));
  assert.equal(store.data.devices[0].effects[2].name, 'Sunset');
});

test('S05 a .v2.bak that already exists is never replaced', () => {
  const original = fixtureBytes('v2-full.json');
  const dir = dirWith('lumitunes.json', original);
  fs.writeFileSync(path.join(dir, 'lumitunes.json.v2.bak'), 'older v2 backup');
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 2);
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json.v2.bak'), 'utf8'), 'older v2 backup');
  store.flush();
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json.v2.bak'), 'utf8'), 'older v2 backup', 'not after a flush either');
});

test('S05 a partial v2 file: present lists are kept, absent ones take the seed', () => {
  const mine = [{ id: 'mine', name: 'Mine', actions: [{ type: 'effect', n: 2 }] }];
  const store = new Store(dirWith('lumitunes.json', JSON.stringify({ ...V2_BASE(), scenes: mine })));
  assert.equal(store.migratedFrom, 2);
  assert.deepEqual(store.data.profiles[0].scenes, mine);
  assert.deepEqual(store.data.profiles[0].schedules, SEED().schedules);
  assert.deepEqual(store.data.profiles[0].stations, SEED().stations);
});

test('S05 migrate() of v0.1, v1 and v2 objects all land on 3 with the same default profile', () => {
  const lists = { scenes: [{ id: 's', name: 'S', actions: [] }], stations: [] };
  for (const [v, base] of [[0, { device: { host: 'h' } }], [1, { schemaVersion: 1, device: { host: 'h' } }], [2, { ...V2_BASE() }]]) {
    const out = S.migrate({ ...base, ...lists });
    assert.equal(out.schemaVersion, 3, `from ${v}`);
    assert.deepEqual(out.profiles, [{ ...expectedDefaultProfile({}), scenes: lists.scenes, stations: [] }], `from ${v}`);
    assert.equal(out.activeProfile, 'default');
  }
});

// ---- v3 load-time validation (v3Problem): refused and untouched, like S01/S02
const REFUSED_V3 = {
  'profiles that is an object': { profiles: { default: V3_PROFILE() } },
  'profiles that is a string': { profiles: 'default' },
  'an empty profiles list': { profiles: [] },
  'a profile that is not an object': { profiles: ['default'] },
  'a profile with an invalid id': { profiles: [V3_PROFILE('Default')], activeProfile: 'Default' },
  'a profile without an id': { profiles: [{ ...V3_PROFILE(), id: undefined }] },
  'a profile id longer than 32 characters': { profiles: [V3_PROFILE('a'.repeat(33))], activeProfile: 'a'.repeat(33) },
  'a duplicate profile id': { profiles: [V3_PROFILE(), V3_PROFILE()] },
  'an activeProfile that names no profile': { activeProfile: 'ghost' },
  'a profile whose scenes are not a list': { profiles: [V3_PROFILE('default', { scenes: 'x' })] },
  'a profile whose schedules are not a list': { profiles: [V3_PROFILE('default', { schedules: {} })] },
  'a profile whose stations are null': { profiles: [V3_PROFILE('default', { stations: null })] },
  'props that is not a list': { props: { a: 1 } },
  'layouts that is not a list': { layouts: 'x' },
  'a duplicate prop id': { props: [{ id: 'fog', name: 'F', type: 'fogger', output: { kind: 'relay', device: 'main', ch: 1 } }, { id: 'fog', name: 'G', type: 'fogger', output: { kind: 'relay', device: 'main', ch: 2 } }] },
  'a duplicate layout id': { layouts: [{ id: 'yard', name: 'Y', props: [], grid: null, positions: {} }, { id: 'yard', name: 'Z', props: [], grid: null, positions: {} }] },
};
for (const [label, patch] of Object.entries(REFUSED_V3)) {
  test(`S05 refuses a v3 file with ${label} with STORE_CORRUPT`, () => {
    assertRefusal({ 'lumitunes.json': JSON.stringify({ ...V3_BASE(), ...patch }) }, 'STORE_CORRUPT');
  });
}

test('S05 dangling references are not load errors: a prop on a missing unit, a layout naming a missing prop, a profile naming a missing layout', () => {
  const v3 = {
    ...V3_BASE(),
    props: [{ id: 'fog', name: 'Fog', type: 'fogger', role: null, output: { kind: 'relay', device: 'gone', ch: 1 }, watts: 0, minOnMs: 1000, minOffMs: 1000, warmupMs: 0, icon: 'x' }],
    layouts: [{ id: 'yard', name: 'Yard', props: ['fog', 'missing'], grid: { cols: 2, rows: 2 }, positions: { missing: { col: 1, row: 1 } } }],
    profiles: [V3_PROFILE('default', { layout: 'nope', scenes: [{ id: 's', name: 'S', actions: [{ type: 'prop', prop: 'missing', state: 'on' }] }] })],
  };
  const dir = dirWith('lumitunes.json', JSON.stringify(v3));
  const store = new Store(dir);
  assert.equal(store.migratedFrom, null);
  assert.deepEqual(store.data.props, v3.props);
  assert.deepEqual(store.data.layouts, v3.layouts);
  assert.equal(store.data.profiles[0].layout, 'nope');
  assert.deepEqual(listDir(dir), ['lumitunes.json']);
});

test('S05 withDefaults normalises a v3 profile missing layout/theme/playlists, keeps unknown profile keys, and stays idempotent', () => {
  const v3 = { ...V3_BASE(), profiles: [{ id: 'default', name: 'Default', scenes: [], schedules: [], stations: [], future: { x: 1 } }, { id: 'xmas', name: 'Xmas', scenes: [], schedules: [], stations: [] }] };
  const dir = dirWith('lumitunes.json', JSON.stringify(v3));
  const store = new Store(dir);
  for (const p of store.data.profiles) {
    assert.equal(p.layout, null, `${p.id}.layout`);
    assert.deepEqual(p.theme, { accent: null }, `${p.id}.theme`);
    assert.deepEqual(p.playlists, [], `${p.id}.playlists`);
  }
  assert.deepEqual(store.data.profiles[0].future, { x: 1 }, 'unknown profile keys are kept');
  store.flush();
  const first = fs.readFileSync(path.join(dir, 'lumitunes.json'));
  const again = new Store(dir);
  assert.deepEqual(again.data, store.data);
  again.flush();
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json')).equals(first), 'byte-stable');
  assert.deepEqual(listDir(dir), ['lumitunes.json']);
});

test('S05 a v3 file without profiles/activeProfile/props/layouts gets the default profile (seed) and empty lists', () => {
  // Settled in the S05 test contract: absent keys are filled like every other additive key; only present-but-wrong refuses.
  const store = new Store(dirWith('lumitunes.json', JSON.stringify({ schemaVersion: 3, devices: [{ id: 'main', host: '10.0.0.5' }] })));
  assert.equal(store.migratedFrom, null);
  assert.deepEqual(store.data.profiles, [expectedDefaultProfile({})]);
  assert.equal(store.data.activeProfile, 'default');
  assert.deepEqual(store.data.props, []);
  assert.deepEqual(store.data.layouts, []);
  const two = new Store(dirWith('lumitunes.json', JSON.stringify({ ...V3_BASE(), profiles: [V3_PROFILE('xmas'), V3_PROFILE('halloween')], activeProfile: undefined })));
  assert.equal(two.data.activeProfile, 'xmas', 'an absent activeProfile falls back to the first profile');
});

// ---- compatibility accessors
const twoProfiles = () => ({
  ...V3_BASE(),
  profiles: [
    V3_PROFILE('halloween', { scenes: [{ id: 'scare', name: 'Scare', actions: [] }], schedules: [{ id: 'dusk', name: 'Dusk', enabled: false, time: '18:30', days: [], actions: [] }], stations: [{ id: 'spooky', name: 'Spooky', url: 'https://x.invalid/s' }] }),
    V3_PROFILE('christmas', { scenes: [{ id: 'merry', name: 'Merry', actions: [] }], schedules: [{ id: 'evening', name: 'Evening', enabled: false, time: '17:00', days: [], actions: [] }], stations: [{ id: 'carols', name: 'Carols', url: 'https://x.invalid/c' }] }),
  ],
  activeProfile: 'christmas',
});

test('S05 store.data.scenes/schedules/stations are non-enumerable accessors on the active profile', () => {
  const store = new Store(dirWith('lumitunes.json', JSON.stringify(twoProfiles())));
  for (const k of ['scenes', 'schedules', 'stations']) {
    const desc = Object.getOwnPropertyDescriptor(store.data, k);
    assert.ok(desc, `store.data has an own ${k}`);
    assert.equal(desc.enumerable, false, `${k} is not enumerable`);
    assert.equal(typeof desc.get, 'function', `${k} has a getter`);
    assert.equal(typeof desc.set, 'function', `${k} has a setter`);
    assert.equal(store.data[k], store.data.profiles[1][k], `${k} is the active (christmas) profile's list, same reference`);
    assert.ok(!Object.keys(store.data).includes(k), `${k} not in Object.keys`);
    assert.equal(Object.hasOwn({ ...store.data }, k), false, `${k} not copied by a spread`);
    assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(store.data)), k), false, `${k} not serialised`);
  }
  assert.deepEqual(store.data.scenes.map((s) => s.id), ['merry']);
  assert.deepEqual(store.data.schedules.map((s) => s.id), ['evening']);
  assert.deepEqual(store.data.stations.map((s) => s.id), ['carols']);
});

test('S05 one assignment to activeProfile switches all three lists together', () => {
  const store = new Store(dirWith('lumitunes.json', JSON.stringify(twoProfiles())));
  store.data.activeProfile = 'halloween';
  assert.deepEqual([store.data.scenes[0].id, store.data.schedules[0].id, store.data.stations[0].id], ['scare', 'dusk', 'spooky']);
  store.data.activeProfile = 'christmas';
  assert.deepEqual([store.data.scenes[0].id, store.data.schedules[0].id, store.data.stations[0].id], ['merry', 'evening', 'carols']);
});

test('S05 a push through store.data.scenes lands in the active profile and in the saved file, never at the top level', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify(twoProfiles()));
  const store = new Store(dir);
  store.data.scenes.push({ id: 'snow', name: 'Snow', actions: [] });
  store.data.stations = [...store.data.stations, { id: 'jazz', name: 'Jazz', url: 'https://x.invalid/j' }];
  store.data.schedules = store.data.schedules.filter((s) => s.id !== 'evening'); // what Hub#remove does
  assert.deepEqual(store.data.profiles[1].scenes.map((s) => s.id), ['merry', 'snow']);
  assert.deepEqual(store.data.profiles[1].stations.map((s) => s.id), ['carols', 'jazz']);
  assert.deepEqual(store.data.profiles[1].schedules, []);
  assert.deepEqual(store.data.profiles[0].scenes.map((s) => s.id), ['scare'], 'the inactive profile is untouched');
  assert.deepEqual(store.data.profiles[0].schedules.map((s) => s.id), ['dusk']);
  store.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8'));
  assertV3File(saved);
  assert.deepEqual(saved.profiles[1].scenes.map((s) => s.id), ['merry', 'snow']);
  assert.deepEqual(saved.profiles[1].stations.map((s) => s.id), ['carols', 'jazz']);
  const again = new Store(dir);
  assert.deepEqual(again.data.scenes.map((s) => s.id), ['merry', 'snow'], 'accessors are installed on every load');
});

test('S05 Store.profile() is the active profile object and Store.profileById(id) finds any profile', () => {
  const store = new Store(dirWith('lumitunes.json', JSON.stringify(twoProfiles())));
  assert.equal(typeof store.profile, 'function', 'Store#profile is missing');
  assert.equal(typeof store.profileById, 'function', 'Store#profileById is missing');
  assert.equal(store.profile(), store.data.profiles[1]);
  assert.equal(store.profileById('halloween'), store.data.profiles[0]);
  assert.equal(store.profileById('ghost') ?? null, null);
  store.data.activeProfile = 'halloween';
  assert.equal(store.profile(), store.data.profiles[0]);
});

test('S05 a fresh store also has the accessors (first run)', () => {
  const store = new Store(tmpDir());
  assert.deepEqual(store.data.scenes.map((s) => s.id), ['party', 'relax', 'all-off']);
  assert.equal(Object.getOwnPropertyDescriptor(store.data, 'scenes')?.enumerable, false);
});
