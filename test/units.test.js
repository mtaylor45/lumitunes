// S02 T3: pure tests for src/units.js (Unit, resolveTargets, fanOut) and the Hub's unit/group validation.
// src/units.js is imported dynamically so a missing module fails each test with a clear message, not the whole file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hub } from '../src/hub.js';
import { defaults } from '../src/store.js';
import { commands } from '../src/device/commands.js';

const unitsModule = await import('../src/units.js').catch((e) => ({ loadError: e }));
function mod() {
  assert.ok(!unitsModule.loadError, `src/units.js failed to load: ${unitsModule.loadError?.message}`);
  return unitsModule;
}

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

/** Assert fn throws/rejects with an error whose .status is one of `statuses`. */
async function rejectsWithStatus(fn, statuses, msg) {
  let err;
  try { await fn(); } catch (e) { err = e; }
  assert.ok(err, `${msg}: expected an error`);
  assert.ok(statuses.includes(err.status), `${msg}: expected status ${statuses.join('/')}, got ${err.status} (${err.message})`);
  return err;
}

// ------------------------------------------------------------------------------------------- resolveTargets

const fakeUnits = () => new Map(['a', 'b', 'c'].map((id) => [id, { id }]));
const GROUPS = [
  { id: 'front', name: 'Front', members: [{ device: 'a', offsetMs: 0 }, { device: 'b', offsetMs: 150 }, { device: 'c', offsetMs: 300 }] },
  { id: 'rev', name: 'Reverse', members: [{ device: 'c', offsetMs: 0 }, { device: 'a', offsetMs: 20 }] },
];
const resolve = (device, extra = {}) => mod().resolveTargets(device, { units: fakeUnits(), groups: GROUPS, defaultId: 'b', ...extra })
  .map(({ unit, offsetMs }) => [unit.id, offsetMs]);

test('resolveTargets: absent or "" -> the default unit at 0', () => {
  assert.deepEqual(resolve(undefined), [['b', 0]]);
  assert.deepEqual(resolve(''), [['b', 0]]);
  assert.deepEqual(resolve(undefined, { staggerMs: 100 }), [['b', 0]]);
});

test('resolveTargets: a unit id -> that unit at 0', () => {
  assert.deepEqual(resolve('c'), [['c', 0]]);
  assert.deepEqual(resolve('a', { staggerMs: 250 }), [['a', 0]]);
});

test('resolveTargets: a group id -> members in member order with member.offsetMs', () => {
  assert.deepEqual(resolve('front'), [['a', 0], ['b', 150], ['c', 300]]);
  assert.deepEqual(resolve('rev'), [['c', 0], ['a', 20]], 'member order, not store order');
});

test('resolveTargets: staggerMs overrides group offsets with i * staggerMs (0 counts as given)', () => {
  assert.deepEqual(resolve('front', { staggerMs: 50 }), [['a', 0], ['b', 50], ['c', 100]]);
  assert.deepEqual(resolve('rev', { staggerMs: 40 }), [['c', 0], ['a', 40]]);
  assert.deepEqual(resolve('front', { staggerMs: 0 }), [['a', 0], ['b', 0], ['c', 0]], 'staggerMs: 0 is not "absent"');
});

test("resolveTargets: '*' -> all units in store order at i * (staggerMs ?? 0)", () => {
  assert.deepEqual(resolve('*'), [['a', 0], ['b', 0], ['c', 0]]);
  assert.deepEqual(resolve('*', { staggerMs: 100 }), [['a', 0], ['b', 100], ['c', 200]]);
  const reordered = new Map(['c', 'a', 'b'].map((id) => [id, { id }]));
  assert.deepEqual(resolve('*', { units: reordered, staggerMs: 10 }), [['c', 0], ['a', 10], ['b', 20]]);
});

test('resolveTargets: an unknown id throws UnknownDeviceError with status 404', () => {
  mod(); // a load failure must not be mistaken for the expected throw below
  for (const bad of ['nope', 'A', 'front ', '**']) {
    assert.throws(() => resolve(bad), (e) => {
      assert.equal(e.status, 404, `${bad}: status`);
      assert.equal(e.constructor.name, 'UnknownDeviceError');
      assert.ok(e.message.includes(bad.trim() || bad), `${bad}: message names the id: ${e.message}`);
      return true;
    });
  }
});

// ------------------------------------------------------------------------------------------- fanOut (fake clock)

/**
 * Fake clock: setTimeout and Date are mocked; performance.now() is pinned to the mocked Date so t0 + offset - now is
 * exact. If an implementation captured performance.now before the mock, real elapsed time is microseconds and the
 * 10 ms margins below still hold.
 */
function fakeClock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  t.mock.method(performance, 'now', () => Date.now());
  return async (ms) => { t.mock.timers.tick(ms); await flush(); };
}

const targetsOf = (spec) => spec.map(([id, offsetMs]) => ({ unit: { id }, offsetMs }));

test('fanOut: each target fires at t0 + offsetMs, in offset order, from one t0', async (t) => {
  const advance = fakeClock(t);
  const fired = [];
  const p = mod().fanOut(targetsOf([['a', 0], ['b', 150], ['c', 300]]), async (u) => { fired.push([u.id, Date.now()]); }, { timers: new Set() });
  await advance(0);
  assert.deepEqual(fired.map((f) => f[0]), ['a']);
  await advance(140);
  assert.deepEqual(fired.map((f) => f[0]), ['a'], 'b not before 150');
  await advance(10);
  assert.deepEqual(fired.map((f) => f[0]), ['a', 'b']);
  await advance(140);
  assert.deepEqual(fired.map((f) => f[0]), ['a', 'b'], 'c not before 300');
  await advance(10);
  await p;
  assert.deepEqual(fired, [['a', 0], ['b', 150], ['c', 300]]);
});

test('fanOut: offsets are from t0, not from the previous send (a slow fn does not delay the next target)', async (t) => {
  const advance = fakeClock(t);
  const fired = [];
  const slow = (u) => new Promise((res) => { fired.push([u.id, Date.now()]); setTimeout(res, 120); }); // e.g. a 60 ms gap + reply wait
  const p = mod().fanOut(targetsOf([['a', 0], ['b', 100], ['c', 200]]), slow, { timers: new Set() });
  await advance(0);
  for (let i = 0; i < 20; i++) await advance(10);
  assert.deepEqual(fired, [['a', 0], ['b', 100], ['c', 200]]);
  await advance(200);
  await p;
});

test('fanOut: equal offsets all fire at t0, in target order', async (t) => {
  const advance = fakeClock(t);
  const fired = [];
  const p = mod().fanOut(targetsOf([['c', 0], ['a', 0], ['b', 0]]), async (u) => { fired.push(u.id); }, { timers: new Set() });
  await advance(0);
  await p;
  assert.deepEqual(fired, ['c', 'a', 'b']);
});

test('fanOut: waits for every target (allSettled) before settling', async (t) => {
  const advance = fakeClock(t);
  let settled = false;
  const fn = (u) => new Promise((res) => setTimeout(res, u.id === 'c' ? 50 : 0));
  const p = mod().fanOut(targetsOf([['a', 0], ['b', 150], ['c', 300]]), fn, { timers: new Set() }).finally(() => { settled = true; });
  await advance(300);
  assert.equal(settled, false, 'c is still sending');
  await advance(50);
  assert.equal(settled, true);
  await p;
});

test('fanOut: one failing unit does not stop the others; rejects with FanOutError listing only the failed ids', async (t) => {
  const advance = fakeClock(t);
  const fired = [];
  const fn = async (u) => {
    fired.push(u.id);
    if (u.id === 'roof') throw Object.assign(new Error('send EHOSTUNREACH 10.0.0.2:48899'), { code: 'EHOSTUNREACH', syscall: 'send' });
    if (u.id === 'deck') throw new Error('socket closed');
  };
  const p = mod().fanOut(targetsOf([['main', 0], ['roof', 100], ['porch', 200], ['deck', 300]]), fn, { timers: new Set() });
  let err = null;
  p.catch((e) => { err = e; });
  await advance(100);
  assert.equal(err, null, 'does not reject on the first failure');
  await advance(200);
  await assert.rejects(p);
  assert.deepEqual(fired, ['main', 'roof', 'porch', 'deck'], 'porch and deck still fire after roof failed');
  assert.equal(err.constructor.name, 'FanOutError');
  assert.match(err.message, /\broof\b/);
  assert.match(err.message, /\bdeck\b/);
  assert.doesNotMatch(err.message, /\b(main|porch)\b/, 'does not blame units that succeeded');
});

test('fanOut: timer handles go into `timers` so dispose() can cancel pending sends', async (t) => {
  const advance = fakeClock(t);
  const timers = new Set();
  const fired = [];
  mod().fanOut(targetsOf([['a', 0], ['b', 150], ['c', 300]]), async (u) => { fired.push(u.id); }, { timers }).catch(() => {});
  await advance(0);
  assert.ok(timers.size >= 2, `pending b and c handles are tracked (size ${timers.size})`);
  for (const h of timers) clearTimeout(h); // what Hub#dispose does with hub.fanoutTimers
  timers.clear();
  await advance(1000);
  assert.deepEqual(fired, ['a'], 'cleared timers never fire');
});

// ------------------------------------------------------------------------------------------- Unit

const unitConfig = (extra = {}) => ({ id: 'roof', name: 'Roof', host: '127.0.0.1', port: 9, localPort: 0, tcpPort: 9, ...extra });

/** Replace the unit's client.send with a recorder; `fail` makes it reject like dgram does. */
function stubClient(unit, { fail = null } = {}) {
  const sent = [];
  unit.client.send = async (payload) => {
    if (fail) throw fail;
    sent.push(payload);
    return /^GPIO /.test(payload) ? 'GPIO OK' : null;
  };
  return sent;
}

test('fanOut: a unit disposed before its offset fires is skipped, not sent to', async (t) => {
  const tick = fakeClock(t);
  const fired = [];
  const targets = targetsOf([['a', 0], ['b', 150]]);
  const p = mod().fanOut(targets, async (u) => { fired.push(u.id); }, { timers: new Set() });
  targets[1].unit.disposed = true; // removed between t0 and its 150 ms offset
  await tick(200);
  await p;
  assert.deepEqual(fired, ['a']);
});

test('Unit: holds a live config ref and its own client', (t) => {
  const { Unit } = mod();
  const cfg = unitConfig();
  const u = new Unit(cfg, { gapMs: 0 });
  t.after(() => u.dispose());
  assert.equal(u.id, 'roof');
  assert.equal(u.config, cfg, 'live ref into store.data.devices[i]');
  assert.equal(u.client.host, '127.0.0.1');
  assert.equal(u.client.port, 9);
  assert.equal(u.client.gapMs, 0);
  assert.equal(u.lastError, null);
  assert.deepEqual(u.light.relays, Array(6).fill(false));
  assert.equal(u.light.on, false);

  const v = new Unit(unitConfig({ id: 'deck', port: 10 }), { gapMs: 0 });
  t.after(() => v.dispose());
  assert.notEqual(u.client, v.client, 'each unit has its own client (socket and send queue)');
});

test('Unit: setters send commands.* and update optimistic state only after success', async (t) => {
  const { Unit } = mod();
  const u = new Unit(unitConfig(), { gapMs: 0 });
  t.after(() => u.dispose());
  const sent = stubClient(u);
  await u.setEffect(3); // off -> power on first (hub.js "power on before CHOICE" rule)
  await u.setRelay(2, true);
  assert.equal(await u.setGpio(16, 1), 'GPIO OK');
  await u.setPower(false);
  assert.deepEqual(sent, [commands.power(true), commands.effect(3), commands.relay(2, true), commands.gpio(16, 1), commands.power(false)]);
  assert.equal(u.light.on, false);
  assert.equal(u.light.effect, 3);
  assert.equal(u.light.relays[1], true);
  assert.equal(typeof u.light.lastCommandAt, 'number');
  await assert.rejects(u.setEffect(11), RangeError);
});

test("Unit: a failed send emits 'send-error'(err, payload), rethrows the same error and leaves state unchanged", async (t) => {
  const { Unit } = mod();
  const u = new Unit(unitConfig(), { gapMs: 0 });
  t.after(() => u.dispose());
  const err = Object.assign(new Error('send ENETUNREACH 127.0.0.1:9'), { code: 'ENETUNREACH', syscall: 'send' });
  stubClient(u, { fail: err });
  const seen = [];
  u.on('send-error', (e, payload) => seen.push([e, payload]));
  const before = structuredClone(u.light);
  await assert.rejects(u.setPower(true), (e) => e === err);
  await assert.rejects(u.setRelay(1, true), (e) => e === err);
  assert.deepEqual(seen, [[err, commands.power(true)], [err, commands.relay(1, true)]]);
  assert.deepEqual(u.light, before, 'nothing is read back or assumed after a failure');
});

test('Unit: reconfigure updates the live config and the client; dispose closes the client', (t) => {
  const { Unit } = mod();
  const cfg = unitConfig();
  const u = new Unit(cfg, { gapMs: 0 });
  u.reconfigure({ host: '127.0.0.2', port: 4000, name: 'Deck' });
  assert.equal(cfg.host, '127.0.0.2');
  assert.equal(cfg.name, 'Deck');
  assert.equal(u.client.host, '127.0.0.2');
  assert.equal(u.client.port, 4000);
  let closed = 0;
  const orig = u.client.close.bind(u.client);
  u.client.close = () => { closed++; orig(); };
  u.dispose();
  assert.equal(closed, 1);
});

test('Unit: snapshot() has the §4 devices[] fields', (t) => {
  const { Unit } = mod();
  const u = new Unit(unitConfig({ effects: [], relays: [] }), { gapMs: 0 });
  t.after(() => u.dispose());
  const s = u.snapshot();
  for (const k of ['id', 'name', 'host', 'port', 'localPort', 'tcpPort', 'light', 'effects', 'relays', 'lastError', 'traffic']) {
    assert.ok(Object.hasOwn(s, k), `snapshot is missing ${k}`);
  }
  assert.equal(s.id, 'roof');
  assert.equal(s.lastError, null);
});

// ------------------------------------------------------------------------------------------- Hub validation

// addUnit's return value is not pinned by the design: accept a snapshot/config ({id, localPort}) or a Unit ({config}).
const cfgOf = (r) => r?.config ?? r;

function makeHub(t) {
  const store = { data: defaults(), save() {} };
  const library = { tracks: new Map(), scanning: false, scannedAt: null, get: () => undefined, list: () => [], scan: async () => {} };
  const hub = new Hub({ store, library, port: 0 });
  t.after(() => hub.dispose());
  return hub;
}

test('Hub validation: host:port must be unique on create and update (409)', async (t) => {
  const hub = makeHub(t);
  assert.equal(typeof hub.addUnit, 'function', 'Hub#addUnit is missing');
  const main = hub.store.data.devices[0];
  await rejectsWithStatus(() => hub.addUnit({ name: 'Clash', host: main.host, port: main.port }), [409], 'same host:port as main');
  const roof = cfgOf(await hub.addUnit({ name: 'Roof', host: '10.0.0.2' }));
  assert.equal(roof.id, 'roof');
  assert.equal(roof.localPort, 0, 'new units default to an ephemeral localPort');
  await rejectsWithStatus(() => hub.updateUnit('roof', { host: main.host, port: main.port }), [409], 'update onto main\'s host:port');
  assert.equal(hub.units.get('roof').config.host, '10.0.0.2', 'a refused update changes nothing');
  await hub.addUnit({ name: 'Same host other port', host: '10.0.0.2', port: 48900 }); // host alone may repeat
});

test('Hub validation: a non-zero localPort must be unique; 0 may repeat (409)', async (t) => {
  const hub = makeHub(t);
  assert.equal(typeof hub.addUnit, 'function', 'Hub#addUnit is missing');
  const mainLocal = hub.store.data.devices[0].localPort;
  assert.equal(mainLocal, 48899, 'the migrated/default main keeps 48899');
  await rejectsWithStatus(() => hub.addUnit({ name: 'X', host: '10.0.0.3', localPort: mainLocal }), [409], 'same localPort as main');
  await hub.addUnit({ name: 'A', host: '10.0.0.4', localPort: 0 });
  await hub.addUnit({ name: 'B', host: '10.0.0.5', localPort: 0 });
  await hub.updateUnit('a', { localPort: 50000 });
  await rejectsWithStatus(() => hub.updateUnit('b', { localPort: 50000 }), [409], 'update b onto a\'s localPort');
  await rejectsWithStatus(() => hub.addUnit({ name: 'C', host: '10.0.0.6', localPort: 50000 }), [409], 'create onto a\'s localPort');
  await hub.updateUnit('a', { localPort: 50000 }); // a unit does not clash with itself
});

test('Hub validation: ids are unique across devices and groups; * is reserved; members must exist and be unique', async (t) => {
  const hub = makeHub(t);
  assert.equal(typeof hub.addUnit, 'function', 'Hub#addUnit is missing');
  await hub.addUnit({ name: 'Roof', host: '10.0.0.2' });
  const m = (device, offsetMs = 0) => ({ device, offsetMs });
  await rejectsWithStatus(() => hub.saveGroup({ id: 'roof', name: 'G', members: [m('main')] }), [400, 409], 'group id = device id');
  await rejectsWithStatus(() => hub.saveGroup({ id: '*', name: 'All', members: [m('main')] }), [400, 409], 'group id *');
  await rejectsWithStatus(() => hub.saveGroup({ id: 'g1', name: 'G', members: [m('main'), m('ghost')] }), [400, 404], 'unknown member');
  await rejectsWithStatus(() => hub.saveGroup({ id: 'g2', name: 'G', members: [m('main'), m('main', 10)] }), [400, 409], 'duplicate member');
  await rejectsWithStatus(() => hub.saveGroup({ id: 'g3', name: 'G', members: [m('main', 10001)] }), [400], 'offsetMs > 10000');
  await rejectsWithStatus(() => hub.saveGroup({ id: 'g4', name: 'G', members: [m('main', -1)] }), [400], 'offsetMs < 0');
  await rejectsWithStatus(() => hub.saveGroup({ id: 'g5', name: 'G', members: [m('main', 1.5)] }), [400], 'offsetMs not an integer');
  assert.deepEqual(hub.store.data.groups, [], 'refused groups are not stored');

  await hub.saveGroup({ id: 'front', name: 'Front', members: [m('main'), m('roof', 150)] });
  // A device whose name slugs to an existing group id must not take that id.
  let created = null;
  try { created = cfgOf(await hub.addUnit({ name: 'Front', host: '10.0.0.9' })); } catch (e) { assert.ok([400, 409].includes(e.status), e.message); }
  if (created) assert.ok(!['front', 'main', 'roof'].includes(created.id), `slug clash produced id ${created.id}`);
  let dup = null;
  try { dup = cfgOf(await hub.addUnit({ name: 'Roof', host: '10.0.0.10' })); } catch (e) { assert.ok([400, 409].includes(e.status), e.message); }
  if (dup) assert.notEqual(dup.id, 'roof');
  const ids = hub.store.data.devices.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length, 'device ids stay unique');
});

test('Hub validation: at most 16 units', async (t) => {
  const hub = makeHub(t);
  assert.equal(typeof hub.addUnit, 'function', 'Hub#addUnit is missing');
  for (let i = 2; i <= 16; i++) await hub.addUnit({ name: `Unit ${i}`, host: `10.0.1.${i}` });
  assert.equal(hub.units.size, 16);
  await rejectsWithStatus(() => hub.addUnit({ name: 'Seventeen', host: '10.0.1.17' }), [400, 409], '17th unit');
  assert.equal(hub.units.size, 16);
  assert.equal(hub.store.data.devices.length, 16);
});

test('Hub registry: unit(id) 404s; removeUnit refuses the default (409) and drops the unit from groups', async (t) => {
  const hub = makeHub(t);
  assert.equal(typeof hub.addUnit, 'function', 'Hub#addUnit is missing');
  assert.throws(() => hub.unit('nope'), (e) => e.status === 404);
  await rejectsWithStatus(() => hub.updateUnit('nope', { host: '10.0.0.1' }), [404], 'update unknown');
  await hub.addUnit({ name: 'Roof', host: '10.0.0.2' });
  await hub.saveGroup({ id: 'front', name: 'Front', members: [{ device: 'main', offsetMs: 0 }, { device: 'roof', offsetMs: 150 }] });
  await rejectsWithStatus(() => hub.removeUnit('main'), [409], 'remove default');
  await hub.removeUnit('roof');
  assert.equal(hub.units.has('roof'), false);
  assert.deepEqual(hub.store.data.groups[0].members, [{ device: 'main', offsetMs: 0 }]);
  assert.equal(hub.defaultUnit.id, 'main');
  assert.equal(hub.client, hub.defaultUnit.client, 'compatibility getter: hub.client is the default unit\'s client');
  assert.equal(hub.light, hub.defaultUnit.light, 'compatibility getter: hub.light is the default unit\'s light');
});

test('Hub: v0.1 reconfigureDevice with a blank name keeps the current name and applies the rest', async (t) => {
  const hub = makeHub(t);
  const before = hub.defaultUnit.config.name;
  await hub.reconfigureDevice({ name: '  ', host: '10.0.0.9' });
  assert.equal(hub.defaultUnit.config.name, before);
  assert.equal(hub.defaultUnit.config.host, '10.0.0.9');
  await rejectsWithStatus(() => hub.updateUnit(hub.defaultUnit.id, { name: '' }), [400], 'the v1 route still requires a name');
});

test('Unit: dispose() marks the unit disposed', (t) => {
  const hub = makeHub(t);
  const u = hub.defaultUnit;
  u.dispose();
  assert.equal(u.disposed, true);
});
