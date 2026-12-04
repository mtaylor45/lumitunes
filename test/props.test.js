// S05 props and layouts (design docs/sprints/designs/S05.md sections 1, 3, 4; contract S05-test-contract.md).
// Pure: validateProp, propState, resolveToggle, PropGate (injected clock). HTTP: props CRUD incl. unknown/taken outputs,
// delete blocked by a referencing action in ANY profile, PROP_BOUND on unit removal, layouts CRUD.
// src modules are imported per test, so a missing module fails each test instead of dropping the file.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { boot, assertHttp, relayProp, effectProp, fakeClock, drainReporter } from './helpers/profiles.js';

after(drainReporter); // see test/helpers/profiles.js

const loadProps = () => import('../src/props.js');
const loadApiError = () => import('../src/api-error.js');

const fakeUnit = (light = {}) => ({ light: { on: false, effect: 1, relays: Array(6).fill(false), ...light } });
const UNITS = () => new Map([['main', fakeUnit()], ['roof', fakeUnit()]]);
const BASE = () => ({ id: 'fog', name: 'Fogger', type: 'fogger', output: { kind: 'relay', device: 'main', ch: 3 } });

/** Run fn and return the thrown error (fails if nothing is thrown). */
function thrown(fn, what) {
  try { fn(); } catch (e) { return e; }
  assert.fail(`${what}: expected a throw`);
}

function expectApiError(fn, status, code, what) {
  const e = thrown(fn, what);
  assert.equal(e?.status, status, `${what}: status (${e?.message})`);
  assert.equal(e?.code, code, `${what}: code (${e?.message})`);
  return e;
}

// ===================================================================================== ApiError
test('S05 ApiError(status, code, message) carries status and code', async () => {
  const { ApiError } = await loadApiError();
  const e = new ApiError(409, 'PROP_IN_USE', 'in use');
  assert.ok(e instanceof Error);
  assert.equal(e.status, 409);
  assert.equal(e.code, 'PROP_IN_USE');
  assert.equal(e.message, 'in use');
});

// ===================================================================================== validateProp
test('S05 validateProp normalises a relay prop: defaults filled, unknown keys dropped (also inside output)', async () => {
  const { validateProp } = await loadProps();
  const out = validateProp({ ...BASE(), extra: 1, state: 'on', status: 'ok', output: { kind: 'relay', device: 'main', ch: 3, n: 4, junk: true } }, { units: UNITS(), props: [] });
  assert.deepEqual(out, {
    id: 'fog', name: 'Fogger', type: 'fogger', role: null, output: { kind: 'relay', device: 'main', ch: 3 },
    watts: 0, minOnMs: 1000, minOffMs: 1000, warmupMs: 0, icon: '💡',
  });
});

test('S05 validateProp keeps given values and an effect output; notes are kept when given', async () => {
  const { validateProp } = await loadProps();
  const input = { id: 'proj', name: 'Projector', type: 'projector', role: 'string-lights', output: { kind: 'effect', device: 'roof', n: 10 }, watts: 12.5, minOnMs: 0, minOffMs: 600000, warmupMs: 2000, icon: 'projector', notes: 'by the door' };
  const out = validateProp(input, { units: UNITS(), props: [] });
  assert.deepEqual(out, { ...input, output: { kind: 'effect', device: 'roof', n: 10 } });
});

test('S05 validateProp boundaries that are accepted', async () => {
  const { validateProp, PROP_TYPES } = await loadProps();
  const ok = (patch, what) => assert.doesNotThrow(() => validateProp({ ...BASE(), ...patch }, { units: UNITS(), props: [] }), what);
  for (const type of ['inflatable', 'fogger', 'spotlight', 'animatronic', 'string-lights', 'projector', 'speaker', 'other']) ok({ type }, type);
  if (PROP_TYPES !== undefined) assert.deepEqual([...PROP_TYPES].sort(), ['animatronic', 'fogger', 'inflatable', 'other', 'projector', 'speaker', 'spotlight', 'string-lights']);
  for (const watts of [0, 5000, 0.5]) ok({ watts }, `watts ${watts}`);
  for (const k of ['minOnMs', 'minOffMs', 'warmupMs']) for (const v of [0, 600000]) ok({ [k]: v }, `${k} ${v}`);
  ok({ name: 'x'.repeat(40) }, 'name 40');
  ok({ icon: 'x'.repeat(16) }, 'icon 16');
  for (const role of [null, 'a', 'fogger', 'string-lights', 'string_lights', '0x', 'r'.repeat(32)]) ok({ role }, `role ${role}`);
  for (const ch of [1, 6]) ok({ output: { kind: 'relay', device: 'main', ch } }, `ch ${ch}`);
  for (const n of [1, 10]) ok({ output: { kind: 'effect', device: 'main', n } }, `n ${n}`);
  for (const id of ['a', 'fog-2', 'x'.repeat(32)]) ok({ id }, `id ${id}`);
});

const UNKNOWN_OUTPUT = {
  'an unknown device': { kind: 'relay', device: 'ghost', ch: 1 },
  'no device': { kind: 'relay', ch: 1 },
  'relay ch 0': { kind: 'relay', device: 'main', ch: 0 },
  'relay ch 7': { kind: 'relay', device: 'main', ch: 7 },
  'relay ch 1.5': { kind: 'relay', device: 'main', ch: 1.5 },
  'relay ch "3"': { kind: 'relay', device: 'main', ch: '3' },
  'relay with only n': { kind: 'relay', device: 'main', n: 3 },
  'effect n 0': { kind: 'effect', device: 'main', n: 0 },
  'effect n 11': { kind: 'effect', device: 'main', n: 11 },
  'an unknown kind': { kind: 'gpio', device: 'main', ch: 1 },
  'no kind': { device: 'main', ch: 1 },
  'output null': null,
  'output a string': 'main:3',
};
test('S05 validateProp: unknown or out-of-range outputs are 400 PROP_UNKNOWN_OUTPUT', async () => {
  const { validateProp } = await loadProps();
  for (const [label, output] of Object.entries(UNKNOWN_OUTPUT)) {
    expectApiError(() => validateProp({ ...BASE(), output }, { units: UNITS(), props: [] }), 400, 'PROP_UNKNOWN_OUTPUT', label);
  }
  const noOutput = BASE();
  delete noOutput.output;
  expectApiError(() => validateProp(noOutput, { units: UNITS(), props: [] }), 400, 'PROP_UNKNOWN_OUTPUT', 'output missing');
});

test('S05 validateProp: a type outside the enum is 400 PROP_BAD_TYPE', async () => {
  const { validateProp } = await loadProps();
  for (const type of ['Fogger', 'laser', '', 5, null, undefined]) {
    expectApiError(() => validateProp({ ...BASE(), type }, { units: UNITS(), props: [] }), 400, 'PROP_BAD_TYPE', `type ${JSON.stringify(type)}`);
  }
});

const BAD_FIELDS = {
  'watts -1': { watts: -1 }, 'watts 5001': { watts: 5001 }, 'watts "10"': { watts: '10' }, 'watts true': { watts: true },
  'minOnMs -1': { minOnMs: -1 }, 'minOnMs 600001': { minOnMs: 600001 }, 'minOnMs 1.5': { minOnMs: 1.5 }, 'minOnMs "100"': { minOnMs: '100' },
  'minOffMs -1': { minOffMs: -1 }, 'minOffMs 600001': { minOffMs: 600001 }, 'minOffMs 2.5': { minOffMs: 2.5 },
  'warmupMs -1': { warmupMs: -1 }, 'warmupMs 600001': { warmupMs: 600001 }, 'warmupMs null': { warmupMs: null },
  'name empty': { name: '' }, 'name 41 chars': { name: 'x'.repeat(41) }, 'name a number': { name: 5 }, 'name missing': { name: undefined },
  'icon 17 chars': { icon: 'x'.repeat(17) }, 'icon a number': { icon: 5 },
  'role with capitals': { role: 'Fog' }, 'role starting with _': { role: '_x' }, 'role starting with -': { role: '-x' },
  'role with a space': { role: 'a b' }, 'role __proto__': { role: '__proto__' }, 'role 33 chars': { role: 'r'.repeat(33) }, 'role a number': { role: 5 },
  'id with capitals': { id: 'Fog' }, 'id starting with -': { id: '-x' }, 'id with _': { id: 'a_b' }, 'id 33 chars': { id: 'x'.repeat(33) },
};
test('S05 validateProp: other bad fields are 400 BAD_REQUEST', async () => {
  const { validateProp } = await loadProps();
  for (const [label, patch] of Object.entries(BAD_FIELDS)) {
    const input = { ...BASE(), ...patch };
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete input[k];
    expectApiError(() => validateProp(input, { units: UNITS(), props: [] }), 400, 'BAD_REQUEST', label);
  }
});

test('S05 validateProp: an output already used by another prop is 409 PROP_OUTPUT_TAKEN; the prop itself may keep it', async () => {
  const { validateProp } = await loadProps();
  const units = UNITS();
  const a = validateProp({ ...BASE(), id: 'a' }, { units, props: [] });
  const e = validateProp({ ...BASE(), id: 'e', output: { kind: 'effect', device: 'main', n: 3 } }, { units, props: [a] });
  const props = [a, e];
  expectApiError(() => validateProp({ ...BASE(), id: 'b' }, { units, props }), 409, 'PROP_OUTPUT_TAKEN', 'same relay');
  expectApiError(() => validateProp({ ...BASE(), id: 'f', output: { kind: 'effect', device: 'main', n: 3 } }, { units, props }), 409, 'PROP_OUTPUT_TAKEN', 'same effect');
  assert.doesNotThrow(() => validateProp({ ...BASE(), id: 'b', output: { kind: 'relay', device: 'roof', ch: 3 } }, { units, props }), 'same ch on another unit');
  assert.doesNotThrow(() => validateProp({ ...BASE(), id: 'b', output: { kind: 'relay', device: 'main', ch: 4 } }, { units, props }), 'another ch');
  assert.doesNotThrow(() => validateProp({ ...BASE(), id: 'b', output: { kind: 'effect', device: 'main', n: 4 } }, { units, props }), 'another effect');
  assert.doesNotThrow(() => validateProp({ ...BASE(), id: 'a', name: 'Renamed' }, { units, props, existing: a }), 'a PUT keeps its own output');
});

// ===================================================================================== propState / resolveToggle
test('S05 propState reads the unit: relay from light.relays, effect from light.on && light.effect; null when the unit is missing', async () => {
  const { propState, resolveToggle } = await loadProps();
  const relay = { id: 'r', output: { kind: 'relay', device: 'main', ch: 2 } };
  const eff = { id: 'e', output: { kind: 'effect', device: 'main', n: 4 } };
  const ghost = { id: 'g', output: { kind: 'relay', device: 'ghost', ch: 1 } };
  const off = new Map([['main', fakeUnit()]]);
  assert.equal(propState(relay, off), 'off');
  assert.equal(propState(eff, off), 'off');
  assert.equal(propState(ghost, off), null);
  const on = new Map([['main', fakeUnit({ on: true, effect: 4, relays: [false, true, false, false, false, false] })]]);
  assert.equal(propState(relay, on), 'on');
  assert.equal(propState(eff, on), 'on');
  const otherEffect = new Map([['main', fakeUnit({ on: true, effect: 5 })]]);
  assert.equal(propState(eff, otherEffect), 'off', 'another effect running');
  const powerOff = new Map([['main', fakeUnit({ on: false, effect: 4 })]]);
  assert.equal(propState(eff, powerOff), 'off', 'right effect but powered off');
  assert.equal(resolveToggle(relay, off), 'on');
  assert.equal(resolveToggle(relay, on), 'off');
  assert.equal(resolveToggle(eff, on), 'off');
  assert.equal(resolveToggle(ghost, off), 'on', 'unknown -> on');
});

// ===================================================================================== PropGate (injected clock)
const gateProp = (id = 'p', minOnMs = 300, minOffMs = 500) => ({ id, minOnMs, minOffMs });

async function makeGate() {
  const { PropGate } = await loadProps();
  const clock = fakeClock();
  const gate = new PropGate({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const calls = [];
  const run = (prop, state) => gate.run(prop, state, () => { calls.push({ id: prop.id, state, at: clock.now() }); return `${prop.id}:${state}`; });
  return { gate, clock, calls, run };
}

test('S05 PropGate: the first command has no wait, and run() resolves with fn()\'s result', async () => {
  const { clock, calls, run } = await makeGate();
  const r = run(gateProp(), 'on');
  await clock.flush();
  assert.deepEqual(calls.map((c) => c.state), ['on']);
  assert.equal(await r, 'p:on');
  assert.deepEqual(clock.pending(), [], 'no timer');
});

test('S05 PropGate: going off waits until minOnMs after the on, to the millisecond', async () => {
  const { clock, calls, run } = await makeGate();
  const p = gateProp('p', 300, 500);
  const t0 = clock.now();
  await run(p, 'on');
  await clock.advance(100);
  const off = run(p, 'off');
  await clock.advance(199);
  assert.equal(calls.length, 1, 'off not sent at +299 ms');
  await clock.advance(1);
  assert.equal(calls.length, 2, 'off sent at +300 ms');
  assert.equal(calls[1].at - t0, 300);
  await off;
});

test('S05 PropGate: going on waits until minOffMs after the off', async () => {
  const { clock, calls, run } = await makeGate();
  const p = gateProp('p', 0, 500);
  await run(p, 'on');
  await run(p, 'off');
  const tOff = calls[1].at;
  const on = run(p, 'on');
  await clock.advance(499);
  assert.equal(calls.length, 2, 'on not sent before minOffMs');
  await clock.advance(1);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].at - tOff, 500);
  await on;
});

test('S05 PropGate: no wait once the dwell has already elapsed', async () => {
  const { clock, calls, run } = await makeGate();
  const p = gateProp('p', 300, 500);
  await run(p, 'on');
  await clock.advance(400);
  await run(p, 'off');
  assert.equal(calls[1].at - calls[0].at, 400);
  assert.deepEqual(clock.pending(), []);
});

test('S05 PropGate: commands for one prop run in order (on, off, on queued at once)', async () => {
  const { clock, calls, run } = await makeGate();
  const p = gateProp('p', 100, 200);
  const all = Promise.all([run(p, 'on'), run(p, 'off'), run(p, 'on')]);
  await clock.advance(1000);
  assert.deepEqual(await all, ['p:on', 'p:off', 'p:on']);
  const t0 = calls[0].at;
  assert.deepEqual(calls.map((c) => [c.state, c.at - t0]), [['on', 0], ['off', 100], ['on', 300]]);
});

test('S05 PropGate: props are independent; a waiting prop does not hold up another', async () => {
  const { clock, calls, run } = await makeGate();
  const a = gateProp('a', 1000, 1000);
  const b = gateProp('b', 1000, 1000);
  await run(a, 'on');
  const aOff = run(a, 'off');
  await clock.flush();
  await run(b, 'on');
  assert.deepEqual(calls.map((c) => `${c.id}:${c.state}`), ['a:on', 'b:on'], 'b went at once');
  await clock.advance(1000);
  await aOff;
  assert.deepEqual(calls.map((c) => `${c.id}:${c.state}`), ['a:on', 'b:on', 'a:off']);
});

test('S05 PropGate: a no-change command skips the wait and still sends (reassert)', async () => {
  const { clock, calls, run } = await makeGate();
  const p = gateProp('p', 300, 5000);
  await run(p, 'on');
  await clock.advance(10);
  await run(p, 'on');
  assert.equal(calls.length, 2, 'the reassert was sent');
  assert.equal(calls[1].at - calls[0].at, 10, 'without waiting');
});

test('S05 PropGate: dwell is measured from the last state change, not from a reassert', async () => {
  // Settled in the S05 test contract: the relay has been on since the first on; a reassert does not restart minOnMs.
  const { clock, calls, run } = await makeGate();
  const p = gateProp('p', 300, 0);
  await run(p, 'on');
  await clock.advance(200);
  await run(p, 'on');
  const off = run(p, 'off');
  await clock.advance(99);
  assert.equal(calls.length, 2);
  await clock.advance(1);
  assert.equal(calls.length, 3, 'off at +300 ms from the first on');
  assert.equal(calls[2].at - calls[0].at, 300);
  await off;
});

test('S05 PropGate: a failed fn rejects run(), does not record the state, and does not jam the queue', async () => {
  const { PropGate } = await loadProps();
  const clock = fakeClock();
  const gate = new PropGate({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const p = gateProp('p', 300, 300);
  const sent = [];
  await gate.run(p, 'on', () => sent.push('on'));
  await clock.advance(400);
  await assert.rejects(gate.run(p, 'off', () => { throw new Error('send failed'); }), /send failed/);
  // The off never reached the device: the last known state is still on, so another on is a reassert (no minOff wait).
  await gate.run(p, 'on', () => sent.push('on again'));
  assert.deepEqual(sent, ['on', 'on again']);
  assert.deepEqual(clock.pending(), []);
});

test('S05 PropGate: dispose() clears timers and rejects waiters with PROP_DISPOSED; fn is never called', async () => {
  const { clock, calls, run, gate } = await makeGate();
  const p = gateProp('p', 10000, 10000);
  await run(p, 'on');
  const off = run(p, 'off');
  const offErr = off.then(() => null, (e) => e);
  await clock.flush();
  assert.equal(clock.pending().length, 1, 'one timer while waiting');
  gate.dispose();
  // Bounded with a real timer so a waiter that never settles fails here instead of stalling the file.
  const e = await Promise.race([offErr, new Promise((r) => { setTimeout(() => r('still pending after dispose'), 500); })]);
  assert.notEqual(e, 'still pending after dispose', 'dispose() must settle the waiter');
  assert.ok(e, 'the waiter rejected');
  assert.equal(e.code, 'PROP_DISPOSED');
  assert.deepEqual(clock.pending(), [], 'timer cleared');
  await clock.advance(20000);
  assert.equal(calls.length, 1, 'fn never called for the disposed waiter');
  const late = await run(p, 'on').then(() => null, (x) => x);
  assert.equal(late?.code, 'PROP_DISPOSED', 'run after dispose rejects');
});

// ===================================================================================== HTTP: props CRUD
test('S05 POST/GET/PUT/DELETE /api/props: create, list with live state and status, full replace, delete', async (t) => {
  const { api, ok } = await boot(t);
  const created = await ok('POST', '/api/props', relayProp('fog', 3, { type: 'fogger', role: 'fogger', minOnMs: 2000, extra: 'dropped' }));
  assert.equal(created.id, 'fog');
  assert.equal(created.minOnMs, 2000);
  assert.equal(created.minOffMs, 1000, 'default');
  assert.equal('extra' in created, false);
  const list = await ok('GET', '/api/props');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'fog');
  assert.equal(list[0].state, 'off');
  assert.equal(list[0].status, 'ok');
  assert.deepEqual(list[0].output, { kind: 'relay', device: 'main', ch: 3 });
  const one = await ok('GET', '/api/props/fog');
  assert.equal(one.name, 'Prop fog');
  assert.equal(one.state, 'off');

  const put = await ok('PUT', '/api/props/fog', { id: 'other', name: 'Fog machine', type: 'fogger', output: { kind: 'relay', device: 'main', ch: 4 } });
  assert.equal(put.id, 'fog', 'the id is fixed by the path');
  const after = await ok('GET', '/api/props/fog');
  assert.equal(after.name, 'Fog machine');
  assert.deepEqual(after.output, { kind: 'relay', device: 'main', ch: 4 });
  assert.equal(after.minOnMs, 1000, 'PUT is a full replace: omitted fields return to defaults');
  assert.equal(after.role, null);
  assertHttp(await api('GET', '/api/props/other'), 404, 'NOT_FOUND');

  await ok('DELETE', '/api/props/fog');
  assert.deepEqual(await ok('GET', '/api/props'), []);
  for (const [m, body] of [['GET'], ['PUT', relayProp('fog', 3)], ['DELETE'], ['POST', { state: 'on' }]]) {
    assertHttp(await api(m, `/api/props/fog${m === 'POST' ? '/state' : ''}`, body), 404, 'NOT_FOUND', `${m} unknown prop`);
  }
});

test('S05 POST /api/props without id slugs the name with a suffix on a clash; a taken id is 409 CONFLICT', async (t) => {
  const { api, ok } = await boot(t);
  const a = await ok('POST', '/api/props', { name: 'Big Pumpkin!', type: 'inflatable', output: { kind: 'relay', device: 'main', ch: 1 } });
  assert.equal(a.id, 'big-pumpkin');
  const b = await ok('POST', '/api/props', { name: 'Big Pumpkin!', type: 'inflatable', output: { kind: 'relay', device: 'main', ch: 2 } });
  assert.equal(b.id, 'big-pumpkin-2');
  assertHttp(await api('POST', '/api/props', relayProp('big-pumpkin', 5)), 409, 'CONFLICT');
});

test('S05 /api/props rejects unknown outputs, taken outputs, bad types and bad numbers; nothing is stored or changed', async (t) => {
  const { api, ok, hub } = await boot(t);
  await ok('POST', '/api/props', relayProp('a', 1));
  const snap = JSON.stringify(hub.store.data);
  assertHttp(await api('POST', '/api/props', relayProp('b', 1, { output: { kind: 'relay', device: 'ghost', ch: 1 } })), 400, 'PROP_UNKNOWN_OUTPUT', 'unknown unit');
  assertHttp(await api('POST', '/api/props', relayProp('b', 7)), 400, 'PROP_UNKNOWN_OUTPUT', 'ch 7');
  assertHttp(await api('POST', '/api/props', effectProp('b', 11)), 400, 'PROP_UNKNOWN_OUTPUT', 'n 11');
  assertHttp(await api('POST', '/api/props', relayProp('b', 1)), 409, 'PROP_OUTPUT_TAKEN', 'relay 1 taken');
  assertHttp(await api('POST', '/api/props', relayProp('b', 2, { type: 'laser' })), 400, 'PROP_BAD_TYPE');
  assertHttp(await api('POST', '/api/props', relayProp('b', 2, { minOffMs: 600001 })), 400, 'BAD_REQUEST');
  assertHttp(await api('POST', '/api/props', relayProp('b', 2, { watts: -5 })), 400, 'BAD_REQUEST');
  assert.equal(JSON.stringify(hub.store.data), snap, 'nothing stored');
  await ok('POST', '/api/props', relayProp('b', 2));
  const snap2 = JSON.stringify(hub.store.data);
  assertHttp(await api('PUT', '/api/props/b', relayProp('b', 1)), 409, 'PROP_OUTPUT_TAKEN', 'PUT onto a taken output');
  assertHttp(await api('PUT', '/api/props/b', relayProp('b', 2, { type: 'nope' })), 400, 'PROP_BAD_TYPE');
  assert.equal(JSON.stringify(hub.store.data), snap2, 'a rejected PUT changes nothing');
});

test('S05 props persist at the top level of the data file (global, not per profile)', async (t) => {
  const { ok, hub, dataDir } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { type: 'fogger' }));
  hub.store.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'lumitunes.json'), 'utf8'));
  assert.deepEqual(saved.props.map((p) => p.id), ['fog']);
  assert.equal(saved.props[0].output.ch, 3);
  for (const p of saved.profiles) assert.equal('props' in p, false);
});

test('S05 DELETE /api/props/:id is 409 PROP_IN_USE while an action in ANY profile references it; refs listed', async (t) => {
  const { api, ok } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3));
  await ok('POST', '/api/profiles', {
    id: 'halloween', name: 'Halloween',
    scenes: [{ id: 'scare', name: 'Scare', actions: [{ type: 'prop', prop: 'fog', state: 'pulse', ms: 500 }] }],
    schedules: [{ id: 'dusk', name: 'Dusk', enabled: false, time: '18:30', days: [], actions: [{ type: 'prop', prop: 'fog', state: 'on' }] }],
  });
  const r = await api('DELETE', '/api/props/fog');
  assertHttp(r, 409, 'PROP_IN_USE', 'referenced from the inactive profile');
  assert.ok(Array.isArray(r.body.refs), `refs listed: ${JSON.stringify(r.body)}`);
  assert.deepEqual(
    [...r.body.refs].sort((a, b) => a.kind.localeCompare(b.kind)),
    [{ profile: 'halloween', kind: 'scenes', id: 'scare' }, { profile: 'halloween', kind: 'schedules', id: 'dusk' }],
  );
  assert.equal((await ok('GET', '/api/props')).length, 1, 'still there');
  await ok('PUT', '/api/profiles/halloween', { scenes: [], schedules: [] });
  await ok('DELETE', '/api/props/fog');
  assert.deepEqual(await ok('GET', '/api/props'), []);
});

test('S05 propRefs scans prop actions of every profile', async () => {
  const { propRefs } = await import('../src/profiles.js');
  const profiles = [
    { id: 'a', scenes: [{ id: 's1', actions: [{ type: 'prop', prop: 'fog', state: 'on' }] }, { id: 's2', actions: [{ type: 'effect', n: 1 }] }], schedules: [], stations: [] },
    { id: 'b', scenes: [], schedules: [{ id: 'h1', actions: [{ type: 'prop', prop: 'fog', state: 'off' }, { type: 'prop', prop: 'other', state: 'on' }] }], stations: [] },
  ];
  assert.deepEqual(propRefs(profiles, 'fog'), [{ profile: 'a', kind: 'scenes', id: 's1' }, { profile: 'b', kind: 'schedules', id: 'h1' }]);
  assert.deepEqual(propRefs(profiles, 'nope'), []);
});

test('S05 DELETE /api/devices/:id is 409 PROP_BOUND while a prop is bound to the unit; the message lists the props', async (t) => {
  const { api, ok, hub } = await boot(t, { units: 2 });
  await ok('POST', '/api/props', relayProp('roof-fog', 1, { output: { kind: 'relay', device: 'u2', ch: 1 } }));
  await ok('POST', '/api/props', effectProp('roof-proj', 2, { output: { kind: 'effect', device: 'u2', n: 2 } }));
  const r = await api('DELETE', '/api/devices/u2');
  assertHttp(r, 409, 'PROP_BOUND');
  assert.match(r.body.error, /roof-fog/);
  assert.match(r.body.error, /roof-proj/);
  assert.ok(hub.units.has('u2'), 'the unit stays');
  await ok('DELETE', '/api/props/roof-fog');
  await ok('DELETE', '/api/props/roof-proj');
  await ok('DELETE', '/api/devices/u2');
  assert.equal(hub.units.has('u2'), false);
});

test('S05 a prop on a missing unit (hand edit) lists as status "unbound" with state null; others stay "ok"', async (t) => {
  const { ok, hub } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3));
  hub.store.data.props.push({ id: 'lost', name: 'Lost', type: 'other', role: null, output: { kind: 'relay', device: 'gone', ch: 1 }, watts: 0, minOnMs: 0, minOffMs: 0, warmupMs: 0, icon: 'x' });
  const list = await ok('GET', '/api/props');
  const by = Object.fromEntries(list.map((p) => [p.id, p]));
  assert.equal(by.fog.status, 'ok');
  assert.equal(by.lost.status, 'unbound');
  assert.equal(by.lost.state, null);
  const st = await ok('GET', '/api/state');
  assert.deepEqual(st.props.map((p) => [p.id, p.status, p.state]), [['fog', 'ok', 'off'], ['lost', 'unbound', null]]);
});

test('S05 GET /api/props state is a readback of the unit (relay and effect) after commands', async (t) => {
  const { ok } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/props', effectProp('proj', 5, { minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/props/fog/state', { state: 'on' });
  await ok('POST', '/api/props/proj/state', { state: 'on' });
  let by = Object.fromEntries((await ok('GET', '/api/props')).map((p) => [p.id, p.state]));
  assert.deepEqual(by, { fog: 'on', proj: 'on' });
  await ok('POST', '/api/light/effect', { n: 6 }); // another effect: the effect prop reads back off
  by = Object.fromEntries((await ok('GET', '/api/props')).map((p) => [p.id, p.state]));
  assert.deepEqual(by, { fog: 'on', proj: 'off' });
  await ok('POST', '/api/relays/3', { on: false }); // raw relay route bypasses the gate but the readback follows the unit
  by = Object.fromEntries((await ok('GET', '/api/props')).map((p) => [p.id, p.state]));
  assert.equal(by.fog, 'off');
});

test('S05 POST /api/props/:id/state validates its body', async (t) => {
  const { api, ok } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 0, minOffMs: 0 }));
  for (const body of [{}, { state: 'blink' }, { state: 'on', ms: 500 }, { state: 'pulse', ms: 10 }, { state: 'pulse', ms: 60001 }, { state: true }]) {
    assertHttp(await api('POST', '/api/props/fog/state', body), 400, null, JSON.stringify(body));
  }
});

// ===================================================================================== HTTP: layouts
test('S05 layouts CRUD: create, list, get, full replace, delete; positions are 1-based inside the grid', async (t) => {
  const { api, ok } = await boot(t);
  await ok('POST', '/api/props', relayProp('a', 1));
  await ok('POST', '/api/props', relayProp('b', 2));
  const body = { id: 'yard', name: 'Front yard', props: ['a', 'b'], grid: { cols: 6, rows: 4 }, positions: { a: { col: 1, row: 1 }, b: { col: 6, row: 4 } } };
  const created = await ok('POST', '/api/layouts', { ...body, junk: 1 });
  assert.deepEqual(created, body);
  assert.deepEqual(await ok('GET', '/api/layouts'), [body]);
  assert.deepEqual(await ok('GET', '/api/layouts/yard'), body);
  const replaced = await ok('PUT', '/api/layouts/yard', { name: 'Yard', props: ['b'], grid: null, positions: {} });
  assert.deepEqual(replaced, { id: 'yard', name: 'Yard', props: ['b'], grid: null, positions: {} });
  const st = await ok('GET', '/api/state');
  assert.deepEqual(st.layouts, [replaced]);
  await ok('DELETE', '/api/layouts/yard');
  assert.deepEqual(await ok('GET', '/api/layouts'), []);
  for (const m of ['GET', 'PUT', 'DELETE']) assertHttp(await api(m, '/api/layouts/yard', m === 'PUT' ? body : undefined), 404, 'NOT_FOUND', m);
});

test('S05 layouts validation: unknown prop is 400 PROP_UNKNOWN; positions outside the grid or for props not listed are 400', async (t) => {
  const { api, ok, hub } = await boot(t);
  await ok('POST', '/api/props', relayProp('a', 1));
  const snap = JSON.stringify(hub.store.data);
  const L = (patch) => ({ id: 'yard', name: 'Yard', props: ['a'], grid: { cols: 3, rows: 2 }, positions: {}, ...patch });
  assertHttp(await api('POST', '/api/layouts', L({ props: ['a', 'ghost'] })), 400, 'PROP_UNKNOWN');
  const bad = {
    'col 0': { positions: { a: { col: 0, row: 1 } } },
    'col past cols': { positions: { a: { col: 4, row: 1 } } },
    'row past rows': { positions: { a: { col: 1, row: 3 } } },
    'fractional col': { positions: { a: { col: 1.5, row: 1 } } },
    'position for an unlisted prop': { positions: { b: { col: 1, row: 1 } } },
    'positions with grid null': { grid: null, positions: { a: { col: 1, row: 1 } } },
    'grid cols 0': { grid: { cols: 0, rows: 2 } },
    'grid rows 51': { grid: { cols: 2, rows: 51 } },
    'name missing': { name: '' },
  };
  for (const [label, patch] of Object.entries(bad)) assertHttp(await api('POST', '/api/layouts', L(patch)), 400, null, label);
  assert.equal(JSON.stringify(hub.store.data), snap, 'nothing stored');
  await ok('POST', '/api/layouts', L({ grid: { cols: 50, rows: 50 }, positions: { a: { col: 50, row: 50 } } }));
});

test('S05 DELETE /api/layouts/:id is 409 LAYOUT_IN_USE while a profile uses it', async (t) => {
  const { api, ok } = await boot(t);
  await ok('POST', '/api/layouts', { id: 'yard', name: 'Yard', props: [], grid: null, positions: {} });
  await ok('POST', '/api/profiles', { id: 'halloween', name: 'Halloween', layout: 'yard' });
  assertHttp(await api('DELETE', '/api/layouts/yard'), 409, 'LAYOUT_IN_USE');
  await ok('PUT', '/api/profiles/halloween', { layout: null });
  await ok('DELETE', '/api/layouts/yard');
});

test('S05 deleting a prop also removes it from every layout (props list and positions)', async (t) => {
  const { ok } = await boot(t);
  await ok('POST', '/api/props', relayProp('a', 1));
  await ok('POST', '/api/props', relayProp('b', 2));
  await ok('POST', '/api/layouts', { id: 'yard', name: 'Yard', props: ['a', 'b'], grid: { cols: 2, rows: 1 }, positions: { a: { col: 1, row: 1 }, b: { col: 2, row: 1 } } });
  await ok('DELETE', '/api/props/a');
  const l = await ok('GET', '/api/layouts/yard');
  assert.deepEqual(l.props, ['b']);
  assert.deepEqual(l.positions, { b: { col: 2, row: 1 } });
});
