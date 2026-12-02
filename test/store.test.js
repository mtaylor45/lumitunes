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
  assert.equal(store.data.device.host, '192.168.1.50');
  store.flush();
  assert.ok(fs.existsSync(path.join(dir, 'lumitunes.json')));
});

test('prefers lumitunes.json over the legacy file', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'lumitune.json'), JSON.stringify({ device: { host: '192.168.1.50' } }));
  fs.writeFileSync(path.join(dir, 'lumitunes.json'), JSON.stringify({ device: { host: '192.168.1.60' } }));
  assert.equal(new Store(dir).data.device.host, '192.168.1.60');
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

/** The v0.1 merge of a fixture, plus schemaVersion 1. */
function expectedMerge(fixtureName) {
  const saved = JSON.parse(fixtureBytes(fixtureName).toString('utf8'));
  const d = S.defaults();
  return { ...d, ...saved, device: { ...d.device, ...saved.device }, output: { ...d.output, ...saved.output }, schemaVersion: 1 };
}

test('exports CURRENT_SCHEMA_VERSION, MIGRATIONS, migrate and StoreError', () => {
  assert.equal(S.CURRENT_SCHEMA_VERSION, 1);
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

test('first run: defaults with schemaVersion 1, migratedFrom null, no file until save', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  assert.equal(store.data.schemaVersion, 1);
  assert.equal(store.migratedFrom, null);
  assert.deepEqual(store.data, { ...S.defaults(), schemaVersion: 1 });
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
  assert.equal(store.data.schemaVersion, 1);
  assert.equal(store.migratedFrom, 0);
  assert.deepEqual(store.data, expectedMerge('v0.1-full.json'));
  // The edits made when generating the fixture survive.
  assert.equal(store.data.device.host, '192.168.1.77');
  assert.ok(store.data.scenes.some((s) => s.id === 'movie'));
  assert.ok(store.data.schedules.some((s) => s.id === 'evening'));
  assert.ok(store.data.stations.some((s) => s.id === 'kexp'));
  assert.equal(store.data.effects[2].name, 'Sunset');

  // Backup of the original bytes, written at load time.
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v0.bak')).equals(original));
  assert.ok(fs.readFileSync(file).equals(original), 'loading alone does not rewrite the file');

  store.flush();
  const first = fs.readFileSync(file);
  assert.equal(Object.keys(JSON.parse(first.toString('utf8')))[0], 'schemaVersion');
  assert.equal(JSON.parse(first.toString('utf8')).schemaVersion, 1);

  const again = new Store(dir);
  assert.equal(again.migratedFrom, null, 'a v1 file is not migrated again');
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
  assert.equal(store.data.device.port, 58899);
  assert.equal(store.data.device.name, S.defaults().device.name);
  assert.ok(fs.readFileSync(path.join(dir, 'lumitunes.json.v0.bak')).equals(original));
});

test('legacy lumitune.json fixture migrates without a backup and without touching the legacy file', () => {
  const original = fixtureBytes('lumitune-legacy.json');
  const dir = dirWith('lumitune.json', original);
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 0);
  assert.equal(store.data.schemaVersion, 1);
  assert.deepEqual(store.data, expectedMerge('lumitune-legacy.json'));
  assert.deepEqual(listDir(dir), ['lumitune.json'], 'no backup, no new file before flush');
  store.flush();
  assert.deepEqual(listDir(dir), ['lumitune.json', 'lumitunes.json']);
  assert.ok(fs.readFileSync(path.join(dir, 'lumitune.json')).equals(original), 'legacy file is never written');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'lumitunes.json'), 'utf8')).schemaVersion, 1);
});

test('a v1 file loads as is: no backup, migratedFrom null, unknown keys kept', () => {
  const bytes = JSON.stringify({ schemaVersion: 1, device: { host: '10.0.0.9' }, somethingElse: { x: 1 } });
  const dir = dirWith('lumitunes.json', bytes);
  const store = new Store(dir);
  assert.equal(store.migratedFrom, null);
  assert.equal(store.data.schemaVersion, 1);
  assert.equal(store.data.device.host, '10.0.0.9');
  assert.deepEqual(store.data.somethingElse, { x: 1 });
  assert.deepEqual(listDir(dir), ['lumitunes.json']);
});

test('an existing backup is never replaced', () => {
  const original = fixtureBytes('v0.1-full.json');
  const dir = dirWith('lumitunes.json', original);
  fs.writeFileSync(path.join(dir, 'lumitunes.json.v0.bak'), 'precious older backup');
  // Decided in S01: skip the backup and carry on migrating; never replace and never refuse.
  const store = new Store(dir);
  assert.equal(store.migratedFrom, 0);
  assert.equal(store.data.schemaVersion, 1);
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
  const bytes = JSON.stringify({ schemaVersion: 2, device: { host: '1.1.1.1' } });
  const err = assertRefusal({ 'lumitunes.json': bytes }, 'STORE_TOO_NEW');
  assert.match(err.message, /schemaVersion 2/);
  assert.match(err.message, /supports up to 1/);
});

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
  assert.equal(out.device.host, 'x');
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
