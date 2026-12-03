import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';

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
 * The expected schema-v2 object for a v0.1 or v1 fixture, built independently of the code under
 * test: the top-level device/effects/relays become devices[0] (id 'main'), over the defaults.
 */
function expectedMerge(fixtureName) {
  const saved = JSON.parse(fixtureBytes(fixtureName).toString('utf8'));
  const d = S.defaults();
  const { device, effects, relays, schemaVersion: _v, ...rest } = saved;
  const unit = { ...d.devices[0], ...device, id: 'main' };
  if (Array.isArray(effects)) unit.effects = effects;
  if (Array.isArray(relays)) unit.relays = relays;
  return { ...d, ...rest, defaultDevice: 'main', devices: [unit], groups: [], output: { ...d.output, ...saved.output }, schemaVersion: 2 };
}

const V2_BASE = () => ({ schemaVersion: 2, defaultDevice: 'main', devices: [{ id: 'main', host: '10.0.0.5' }], groups: [] });

test('exports CURRENT_SCHEMA_VERSION, MIGRATIONS, migrate and StoreError', () => {
  assert.equal(S.CURRENT_SCHEMA_VERSION, 2);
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

test('first run: v2 defaults with schemaVersion 2, migratedFrom null, no file until save', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  assert.equal(store.data.schemaVersion, 2);
  assert.equal(store.migratedFrom, null);
  assert.deepEqual(store.data, { ...S.defaults(), schemaVersion: 2 });
  assert.equal(store.data.defaultDevice, 'main');
  assert.deepEqual(store.data.groups, []);
  assert.equal(store.data.devices.length, 1);
  assert.equal(store.data.devices[0].id, 'main');
  assert.equal(store.data.devices[0].effects.length, 10);
  assert.equal(store.data.devices[0].relays.length, 6);
  for (const k of ['device', 'effects', 'relays']) assert.equal(Object.hasOwn(store.data, k), false, `no top-level ${k} in v2`);
  assert.deepEqual(listDir(dir), []);
  store.flush();
  assert.deepEqual(listDir(dir), ['lumitunes.json']);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8')))[0], 'schemaVersion');
});

test('v0.1 full fixture: migrates, round-trips byte-stable, and keeps a .v0.bak', () => {
  const original = fixtureBytes('v0.1-full.json');
  assert.equal(Object.hasOwn(JSON.parse(original.toString('utf8')), 'schemaVersion'), false, 'fixture is a v0.1 file');
  const dir = dirWith('lumitunes.json', original);
  const file = path.join(dir, 'lumitunes.json');

  const store = new Store(dir);
  assert.equal(store.data.schemaVersion, 2);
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
  assert.equal(JSON.parse(first.toString('utf8')).schemaVersion, 2);

  const again = new Store(dir);
  assert.equal(again.migratedFrom, null, 'a v2 file is not migrated again');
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
  assert.equal(store.data.schemaVersion, 2);
  assert.deepEqual(store.data, expectedMerge('lumitune-legacy.json'));
  assert.deepEqual(listDir(dir), ['lumitune.json'], 'no backup, no new file before flush');
  store.flush();
  assert.deepEqual(listDir(dir), ['lumitune.json', 'lumitunes.json']);
  assert.ok(fs.readFileSync(path.join(dir, 'lumitune.json')).equals(original), 'legacy file is never written');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8')).schemaVersion, 2);
});

test('a v1 file migrates to v2: .v1.bak, migratedFrom 1, unknown keys kept', () => {
  const bytes = JSON.stringify({ schemaVersion: 1, device: { host: '10.0.0.9' }, somethingElse: { x: 1 } });
  const dir = dirWith('lumitunes.json', bytes);
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 1);
  assert.equal(store.data.schemaVersion, 2);
  assert.equal(store.data.devices[0].host, '10.0.0.9');
  assert.equal(store.data.devices[0].id, 'main');
  assert.deepEqual(store.data.somethingElse, { x: 1 });
  assert.deepEqual(listDir(dir), ['lumitunes.json', 'lumitunes.json.v1.bak']);
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json.v1.bak'), 'utf8'), bytes);
  assert.equal(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8'), bytes, 'loading alone does not rewrite the file');
});

for (const [fixture, label] of [['v1-full.json', 'full'], ['v1-partial.json', 'partial']]) {
  test(`v1 ${label} fixture: migrates to v2, backs up as .v1.bak, round-trips byte-stable`, () => {
    const original = fixtureBytes(fixture);
    assert.equal(JSON.parse(original.toString('utf8')).schemaVersion, 1, 'fixture is a v1 file');
    const dir = dirWith('lumitunes.json', original);
    const file = path.join(dir, 'lumitunes.json');

    const store = new Store(dir);
    assert.equal(store.migratedFrom, 1);
    assert.equal(store.data.schemaVersion, 2);
    assert.deepEqual(store.data, expectedMerge(fixture));
    assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v1.bak')).equals(original));
    assert.ok(!fs.existsSync(path.join(dir, 'lumitunes.json.v0.bak')), 'no .v0.bak for a v1 file');
    assert.ok(fs.readFileSync(file).equals(original));

    store.flush();
    const first = fs.readFileSync(file);
    const parsed = JSON.parse(first.toString('utf8'));
    assert.equal(Object.keys(parsed)[0], 'schemaVersion');
    assert.equal(parsed.schemaVersion, 2);
    assert.equal(parsed.defaultDevice, 'main');
    assert.deepEqual(parsed.groups, []);
    for (const k of ['device', 'effects', 'relays']) assert.equal(Object.hasOwn(parsed, k), false, `no top-level ${k}`);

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

test('v0.1 -> v2 in one load: one .v0.bak, no .v1.bak, same result as the v1 route', () => {
  const dir = dirWith('lumitunes.json', fixtureBytes('v0.1-full.json'));
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 0);
  assert.deepEqual(listDir(dir), ['lumitunes.json', 'lumitunes.json.v0.bak']);
  const viaV1 = new Store(dirWith('lumitunes.json', fixtureBytes('v1-full.json')));
  assert.deepEqual(store.data, viaV1.data);
});

// ---- v2 withDefaults / load-time defaults
test('a valid v2 file is not migrated; devices are filled from deviceDefaults and are idempotent', () => {
  const v2 = { ...V2_BASE(), devices: [{ id: 'main', host: '10.0.0.5' }, { id: 'roof', name: 'Roof', host: '10.0.0.6', effects: [{ n: 1, name: 'Only', colors: ['#000', '#111'], favorite: false }] }] };
  const dir = dirWith('lumitunes.json', JSON.stringify(v2));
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
  assert.equal(store.data.schemaVersion, 2);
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
  const bytes = JSON.stringify({ schemaVersion: 3, device: { host: '1.1.1.1' } });
  const err = assertRefusal({ 'lumitunes.json': bytes }, 'STORE_TOO_NEW');
  assert.match(err.message, /schemaVersion 3/);
  assert.match(err.message, /supports up to 2/);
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

test('migrate of a v1 object lands on v2 and does not mutate the input', () => {
  const input = { schemaVersion: 1, device: { host: 'x' }, effects: [{ n: 1 }], relays: [{ ch: 1 }] };
  const frozen = structuredClone(input);
  const out = S.migrate(input);
  assert.equal(out.schemaVersion, 2);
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

test('S03 a v2 file without `ma` loads with defaults, stays v2, and flushes byte-stable', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify(V2_BASE()));
  const file = path.join(dir, 'lumitunes.json');
  const store = new Store(dir);
  assert.equal(store.data.schemaVersion, 2, 'no schema bump');
  assert.deepEqual(store.data.ma, MA_DEFAULTS);
  assert.equal(store.migratedFrom, null);
  store.flush();
  const first = fs.readFileSync(file);
  assert.equal(JSON.parse(first.toString('utf8')).schemaVersion, 2);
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

test('S04 a v2 file without `ma.sources` (S03 file) loads with {}, stays v2, makes no backup, and flushes byte-stable', () => {
  const dir = dirWith('lumitunes.json', JSON.stringify({ ...V2_BASE(), ma: { enabled: true, url: 'ws://h:8095/ws', token: 't', players: [] } }));
  const store = new Store(dir);
  assert.deepEqual(store.data.ma.sources, {});
  assert.equal(store.data.schemaVersion, 2, 'no schema bump');
  assert.equal(S.CURRENT_SCHEMA_VERSION, 2);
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
  assert.equal(store.data.schemaVersion, 2);
  assert.deepEqual(store.data.ma.sources, {});
});
