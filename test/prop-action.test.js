// S05 the `prop` action (design docs/sprints/designs/S05.md section 6; contract S05-test-contract.md).
// Save-time shape on every save path, run-time 404 inside the all-or-nothing validation (nothing sent), the frames
// for on/off/toggle/pulse on the simulator's show recorder, and PropGate minOn/minOff delays measured on the wire.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, assertHttp, relayProp, effectProp, frames, RELAY, EFFECT, POWER, wait, drainReporter } from './helpers/profiles.js';

after(drainReporter); // see test/helpers/profiles.js

const LIGHT = /MODE CHOICE|MODE STOP|MODE START|RELAY/;
const sentCmds = (sim) => frames(sim, LIGHT).map((e) => e.cmd);
const gapsOf = (entries) => entries.slice(1).map((e, i) => e.t - entries[i].t);

const BAD_PROP_STEPS = {
  'prop missing': { type: 'prop', state: 'on' },
  'prop a number': { type: 'prop', prop: 5, state: 'on' },
  'prop with capitals': { type: 'prop', prop: 'Fog', state: 'on' },
  'prop empty': { type: 'prop', prop: '', state: 'on' },
  'prop 33 chars': { type: 'prop', prop: 'p'.repeat(33), state: 'on' },
  'state missing': { type: 'prop', prop: 'fog' },
  'state unknown': { type: 'prop', prop: 'fog', state: 'blink' },
  'state a boolean': { type: 'prop', prop: 'fog', state: true },
  'ms on a non-pulse': { type: 'prop', prop: 'fog', state: 'on', ms: 500 },
  'ms 49': { type: 'prop', prop: 'fog', state: 'pulse', ms: 49 },
  'ms 60001': { type: 'prop', prop: 'fog', state: 'pulse', ms: 60001 },
  'ms fractional': { type: 'prop', prop: 'fog', state: 'pulse', ms: 100.5 },
  'ms a string': { type: 'prop', prop: 'fog', state: 'pulse', ms: '100' },
  'role (packs only)': { type: 'prop', role: 'fogger', state: 'on' },
  'role next to prop': { type: 'prop', prop: 'fog', role: 'fogger', state: 'on' },
  'on instead of state': { type: 'prop', prop: 'fog', on: true },
};
const GOOD_PROP_STEPS = [
  { type: 'prop', prop: 'fog', state: 'on' },
  { type: 'prop', prop: 'fog', state: 'off' },
  { type: 'prop', prop: 'fog', state: 'toggle' },
  { type: 'prop', prop: 'fog', state: 'pulse' },
  { type: 'prop', prop: 'fog', state: 'pulse', ms: 50 },
  { type: 'prop', prop: 'fog', state: 'pulse', ms: 60000 },
  { type: 'prop', prop: 'not-created-yet', state: 'on' }, // existence is a run-time check, like `device`
];

// ===================================================================================== save time
test('S05 prop action: bad shapes are 400 on every save path (scenes, schedules, profiles POST/PUT, /api/actions) and nothing is stored or sent', async (t) => {
  const { api, ok, hub, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/profiles', { id: 'p', name: 'P' });
  const snap = JSON.stringify(hub.store.data);
  for (const [label, step] of Object.entries(BAD_PROP_STEPS)) {
    const paths = [
      ['POST', '/api/scenes', { id: 'x', name: 'X', actions: [step] }],
      ['POST', '/api/schedules', { id: 'y', name: 'Y', enabled: false, time: '07:00', days: [], actions: [step] }],
      ['POST', '/api/profiles', { id: 'z', name: 'Z', scenes: [{ id: 's', name: 'S', actions: [step] }] }],
      ['PUT', '/api/profiles/p', { schedules: [{ id: 'h', name: 'H', enabled: false, time: '07:00', days: [], actions: [step] }] }],
      ['POST', '/api/actions', { actions: [{ type: 'effect', n: 2 }, step] }],
    ];
    for (const [m, p, body] of paths) assertHttp(await api(m, p, body), 400, 'BAD_REQUEST', `${label} via ${m} ${p}`);
  }
  assert.equal(JSON.stringify(hub.store.data), snap, 'nothing stored');
  await wait(150);
  assert.deepEqual(sentCmds(sim), [], 'nothing sent');
});

test('S05 prop action: the role and on messages tell the user what to do', async (t) => {
  const { api } = await boot(t);
  const role = await api('POST', '/api/scenes', { id: 'x', name: 'X', actions: [{ type: 'prop', role: 'fogger', state: 'on' }] });
  assertHttp(role, 400, 'BAD_REQUEST');
  assert.match(role.body.error, /role is only valid in packs/);
  const on = await api('POST', '/api/scenes', { id: 'x', name: 'X', actions: [{ type: 'prop', prop: 'fog', on: true }] });
  assertHttp(on, 400, 'BAD_REQUEST');
  assert.match(on.body.error, /use state/);
});

test('S05 prop action: good shapes save, including a prop id that does not exist yet', async (t) => {
  const { ok } = await boot(t);
  await ok('POST', '/api/scenes', { id: 'x', name: 'X', actions: GOOD_PROP_STEPS });
  await ok('POST', '/api/schedules', { id: 'y', name: 'Y', enabled: false, time: '07:00', days: [], actions: GOOD_PROP_STEPS });
  await ok('POST', '/api/profiles', { id: 'z', name: 'Z', scenes: [{ id: 's', name: 'S', actions: GOOD_PROP_STEPS }] });
});

// ===================================================================================== run time: all-or-nothing
test('S05 prop action: an unknown prop is 404 NOT_FOUND at run time and nothing is sent (direct, nested, stored scene, route)', async (t) => {
  const { api, ok, hub, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 0, minOffMs: 0 }));
  hub.store.data.scenes.push({ id: 'inner', name: 'Inner', actions: [{ type: 'prop', prop: 'fog', state: 'on' }, { type: 'prop', prop: 'ghost', state: 'on' }] });
  await ok('POST', '/api/scenes', { id: 'outer', name: 'Outer', actions: [{ type: 'effect', n: 2 }, { type: 'scene', id: 'inner' }] });
  assertHttp(await api('POST', '/api/actions', { actions: [{ type: 'effect', n: 2 }, { type: 'prop', prop: 'fog', state: 'on' }, { type: 'prop', prop: 'ghost', state: 'on' }] }), 404, 'NOT_FOUND', 'direct');
  assertHttp(await api('POST', '/api/actions', { actions: [{ type: 'effect', n: 2 }, { type: 'scene', id: 'inner' }] }), 404, 'NOT_FOUND', 'nested');
  assertHttp(await api('POST', '/api/scenes/outer/run'), 404, 'NOT_FOUND', 'stored scene');
  await wait(200);
  assert.deepEqual(sentCmds(sim), [], 'nothing sent: validation runs before the first step');
});

test('S05 prop action: a prop whose unit is missing (hand edit) is 404 at run time and nothing is sent', async (t) => {
  const { api, hub, sim } = await boot(t);
  hub.store.data.props.push({ id: 'lost', name: 'Lost', type: 'other', role: null, output: { kind: 'relay', device: 'gone', ch: 1 }, watts: 0, minOnMs: 0, minOffMs: 0, warmupMs: 0, icon: 'x' });
  assertHttp(await api('POST', '/api/actions', { actions: [{ type: 'effect', n: 2 }, { type: 'prop', prop: 'lost', state: 'on' }] }), 404, 'NOT_FOUND');
  assertHttp(await api('POST', '/api/props/lost/state', { state: 'on' }), 404, 'NOT_FOUND', 'the route takes the same path');
  await wait(200);
  assert.deepEqual(sentCmds(sim), []);
});

// ===================================================================================== frames
test('S05 prop action on a relay prop: on, off, toggle, toggle send the relay frames in order', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/actions', { actions: ['on', 'off', 'toggle', 'toggle'].map((state) => ({ type: 'prop', prop: 'fog', state })) });
  await sim.recorder.waitForCount(4);
  assert.deepEqual(sentCmds(sim), [RELAY(3, true), RELAY(3, false), RELAY(3, true), RELAY(3, false)]);
});

test('S05 toggle reads the unit back: a relay switched on by the raw route toggles off', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/relays/3', { on: true });
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'fog', state: 'toggle' }] });
  await sim.recorder.waitForCount(2);
  assert.deepEqual(sentCmds(sim), [RELAY(3, true), RELAY(3, false)]);
});

test('S05 prop action on an effect prop: on = setEffect(n) (powers on first), off = power off', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', effectProp('proj', 5, { minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'proj', state: 'on' }] });
  await sim.recorder.waitForCount(2);
  assert.deepEqual(sentCmds(sim), [POWER(true), EFFECT(5)]);
  const st = await ok('GET', '/api/props/proj');
  assert.equal(st.state, 'on');
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'proj', state: 'off' }] });
  await sim.recorder.waitForCount(3);
  assert.deepEqual(sentCmds(sim), [POWER(true), EFFECT(5), POWER(false)]);
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'proj', state: 'toggle' }] });
  await sim.recorder.waitForCount(5);
  assert.deepEqual(sentCmds(sim).slice(3), [POWER(true), EFFECT(5)], 'toggle from off turns it on');
});

test('S05 prop action on a second unit goes only to that unit (multi-unit is only output.device)', async (t) => {
  const { ok, sims } = await boot(t, { units: 2 });
  await ok('POST', '/api/props', relayProp('roof-fog', 2, { minOnMs: 0, minOffMs: 0, output: { kind: 'relay', device: 'u2', ch: 2 } }));
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'roof-fog', state: 'on' }] });
  await sims[1].recorder.waitForCount(1);
  await wait(150);
  assert.deepEqual(sentCmds(sims[1]), [RELAY(2, true)]);
  assert.deepEqual(sentCmds(sims[0]), []);
});

test('S05 pulse: on, hold ms, off; the step awaits the whole pulse', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 0, minOffMs: 0 }));
  const t0 = performance.now();
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'fog', state: 'pulse', ms: 200 }, { type: 'effect', n: 7 }] });
  assert.ok(performance.now() - t0 >= 190, 'the request returned after the pulse');
  await sim.recorder.waitFor(EFFECT(7));
  const f = frames(sim, /RELAY|CHOICE/);
  assert.deepEqual(f.map((e) => e.cmd), [RELAY(3, true), RELAY(3, false), EFFECT(7)], 'the next step runs after the off');
  const [hold] = gapsOf(f);
  assert.ok(hold >= 190 && hold <= 400, `held ${hold.toFixed(1)} ms for ms: 200`);
});

test('S05 pulse without ms holds the default 1000 ms', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'fog', state: 'pulse' }] });
  await sim.recorder.waitForCount(2, { timeoutMs: 3000 });
  const [hold] = gapsOf(frames(sim));
  assert.ok(hold >= 990 && hold <= 1250, `held ${hold.toFixed(1)} ms`);
});

test('S05 pulse honours minOnMs: ms 100 with minOnMs 250 holds about 250 ms', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('fog', 3, { minOnMs: 250, minOffMs: 0 }));
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'fog', state: 'pulse', ms: 100 }] });
  await sim.recorder.waitForCount(2);
  const [hold] = gapsOf(frames(sim));
  assert.ok(hold >= 240 && hold <= 450, `held ${hold.toFixed(1)} ms (max(ms, minOnMs) = 250)`);
});

// ===================================================================================== PropGate on the wire
test('S05 minOnMs/minOffMs delay the next command by the configured amount (recorder), and 0/0 does not', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('slow', 3, { minOnMs: 250, minOffMs: 300 }));
  await ok('POST', '/api/props', relayProp('fast', 4, { minOnMs: 0, minOffMs: 0 }));
  const seq = (prop) => ['on', 'off', 'on'].map((state) => ({ type: 'prop', prop, state }));

  await ok('POST', '/api/actions', { actions: seq('fast') });
  await sim.recorder.waitForCount(3);
  const fast = gapsOf(frames(sim));
  assert.ok(fast.every((g) => g < 200), `without dwell the gaps are only the UDP pacing: ${fast.map((g) => g.toFixed(0))}`);

  sim.recorder.clear();
  await ok('POST', '/api/actions', { actions: seq('slow') });
  await sim.recorder.waitForCount(3);
  const f = frames(sim);
  assert.deepEqual(f.map((e) => e.cmd), [RELAY(3, true), RELAY(3, false), RELAY(3, true)]);
  const [onToOff, offToOn] = gapsOf(f);
  assert.ok(onToOff >= 240 && onToOff <= 450, `on -> off waited minOnMs 250: ${onToOff.toFixed(1)} ms`);
  assert.ok(offToOn >= 290 && offToOn <= 500, `off -> on waited minOffMs 300: ${offToOn.toFixed(1)} ms`);
});

test('S05 the gate is shared by the prop action and POST /api/props/:id/state; the raw relay route bypasses it', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('slow', 3, { minOnMs: 300, minOffMs: 0 }));
  await ok('POST', '/api/actions', { actions: [{ type: 'prop', prop: 'slow', state: 'on' }] });
  const r = await ok('POST', '/api/props/slow/state', { state: 'off' });
  assert.ok(r === null || typeof r === 'object');
  await sim.recorder.waitForCount(2);
  const [gated] = gapsOf(frames(sim));
  assert.ok(gated >= 290 && gated <= 500, `the route waited for minOnMs: ${gated.toFixed(1)} ms`);

  sim.recorder.clear();
  await ok('POST', '/api/props/slow/state', { state: 'on' });
  await ok('POST', '/api/relays/3', { on: false }); // raw route: no gate, by design (PACKS.md)
  await sim.recorder.waitForCount(2);
  const [raw] = gapsOf(frames(sim));
  assert.ok(raw < 200, `the raw relay route is not delayed: ${raw.toFixed(1)} ms`);
});

test('S05 a prop step that waits in the gate delays the rest of the scene', async (t) => {
  const { ok, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('slow', 3, { minOnMs: 300, minOffMs: 0 }));
  await ok('POST', '/api/scenes', { id: 'show', name: 'Show', actions: [{ type: 'prop', prop: 'slow', state: 'on' }, { type: 'prop', prop: 'slow', state: 'off' }, { type: 'effect', n: 8 }] });
  await ok('POST', '/api/scenes/show/run');
  await sim.recorder.waitFor(EFFECT(8));
  const f = frames(sim, /RELAY|CHOICE/);
  assert.deepEqual(f.map((e) => e.cmd), [RELAY(3, true), RELAY(3, false), EFFECT(8)]);
  assert.ok(f[1].t - f[0].t >= 290, 'the off waited');
  assert.ok(f[2].t >= f[1].t, 'the effect came after the delayed off');
});
