// S03 A13 (design section 6): action validation is all-or-nothing and happens before anything is sent;
// scene recursion is guarded; scenes and schedules are validated on save; PUT /api/settings is atomic.
// Everything runs against the simulator's show recorder on ephemeral ports.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { startSims, deviceFor, writeDataFile, tmpDir, apiClient, wait } from './helpers/sims.js';

const LIGHT_CMD = /MODE CHOICE|MODE STOP|RELAY/; // setEffect also powers on, so MODE START is not counted
const sent = (sim) => sim.recorder.entries.filter((e) => LIGHT_CMD.test(e.cmd)).map((e) => e.cmd);
const EFFECT = (n) => `FFAA MODE CHOICE ${String(n).padStart(2, '0')} BB`;

/** Server with `n` sims; unit 'main' is sim a, and 'roof' (sim b) is added when n > 1. */
async function boot(t, n = 1) {
  const sims = await startSims(n);
  const tmp = tmpDir(t, 'lumitunes-actval-');
  const dataDir = path.join(tmp, 'data');
  writeDataFile(dataDir, { device: deviceFor(sims[0]) });
  const app = await createServer({ port: 0, dataDir, musicDir: path.join(tmp, 'music') });
  t.after(async () => {
    await Promise.race([app.close().catch(() => {}), wait(1500)]);
    await sims.close();
  });
  const api = apiClient(app.port);
  if (n > 1) {
    const r = await api('POST', '/api/devices', { id: 'roof', name: 'Roof', ...deviceFor(sims[1]) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  for (const s of sims) s.recorder.clear();
  // Bound runaway scene recursion so a missing guard fails the test instead of hanging the process.
  const realRun = app.hub.runActions.bind(app.hub);
  let calls = 0;
  app.hub.runActions = (...a) => {
    if (++calls > 200) throw new Error('runaway scene recursion (runActions called > 200 times)');
    return realRun(...a);
  };
  return { sims, sim: sims[0], app, api };
}

/** A fetch with a hard deadline, so a runaway recursion fails the test instead of hanging it. */
const withDeadline = (p, ms = 3000) => Promise.race([p, wait(ms).then(() => ({ status: 'TIMEOUT', body: null }))]);

// ------------------------------------------------------------------ bad action input -> 400, nothing sent
const BAD_STEP2 = {
  'effect n is a non-numeric string': { type: 'effect', n: 'x' },
  'effect n is 0': { type: 'effect', n: 0 },
  'effect n is 11': { type: 'effect', n: 11 },
  'effect n is fractional': { type: 'effect', n: 1.5 },
  'effect n is missing': { type: 'effect' },
  'relay ch is 7': { type: 'relay', ch: 7, on: true },
  'relay ch is 9': { type: 'relay', ch: 9, on: true },
  'relay ch is 0': { type: 'relay', ch: 0, on: true },
  'relay ch is fractional': { type: 'relay', ch: 1.5, on: true },
  'relay ch is a string': { type: 'relay', ch: 'a', on: true },
  'relay on is not a boolean': { type: 'relay', ch: 1, on: 'yes' },
  'unknown action type': { type: 'explode' },
  'sleep minutes is not a number': { type: 'sleep', minutes: 'abc' },
  'wait seconds is not a number': { type: 'wait', seconds: 'abc' },
  'volume value is not a number': { type: 'volume', value: 'loud' },
};

test('A13 a bad step 2 gives 400 before step 1 runs, and nothing is sent', async (t) => {
  const { sim, api } = await boot(t);
  for (const [label, bad] of Object.entries(BAD_STEP2)) {
    const r = await api('POST', '/api/actions', { actions: [{ type: 'effect', n: 3 }, bad] });
    assert.equal(r.status, 400, `${label}: ${JSON.stringify(r.body)}`);
  }
  await wait(200);
  assert.deepEqual(sent(sim), [], 'the recorder saw no light command');
});

test('A13 a good list still runs, in order', async (t) => {
  const { sim, api } = await boot(t);
  const r = await api('POST', '/api/actions', { actions: [{ type: 'effect', n: 3 }, { type: 'relay', ch: 6, on: true }, { type: 'effect', n: 10 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(sent(sim), [EFFECT(3), 'FFAA RELAY 06 ON BB', EFFECT(10)]);
});

test('A13 a bad step inside a stored scene gives 400 before any step runs', async (t) => {
  const { sim, app, api } = await boot(t);
  app.hub.store.data.scenes.push({ id: 'bad', name: 'Bad', actions: [{ type: 'effect', n: 4 }, { type: 'relay', ch: 7, on: true }] });
  const r = await api('POST', '/api/actions', { actions: [{ type: 'effect', n: 2 }, { type: 'scene', id: 'bad' }] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  await wait(200);
  assert.deepEqual(sent(sim), []);
});

// ------------------------------------------------------------------ scene recursion
test('A13 a self-referencing scene run from /api/actions completes and sends each command once', async (t) => {
  const { sim, app, api } = await boot(t);
  app.hub.store.data.scenes.push({ id: 'loop', name: 'Loop', actions: [{ type: 'effect', n: 3 }, { type: 'scene', id: 'loop' }] });
  const r = await withDeadline(api('POST', '/api/actions', { actions: [{ type: 'scene', id: 'loop' }] }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await wait(200);
  assert.deepEqual(sent(sim), [EFFECT(3)]);
});

test('A13 a self-referencing scene run from POST /api/scenes/:id/run completes once', async (t) => {
  const { sim, app, api } = await boot(t);
  app.hub.store.data.scenes.push({ id: 'loop', name: 'Loop', actions: [{ type: 'effect', n: 3 }, { type: 'scene', id: 'loop' }] });
  const r = await withDeadline(api('POST', '/api/scenes/loop/run'));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await wait(200);
  assert.deepEqual(sent(sim), [EFFECT(3)]);
});

test('A13 A -> B -> A run from /api/actions completes and sends each command once', async (t) => {
  const { sim, app, api } = await boot(t);
  app.hub.store.data.scenes.push(
    { id: 'a', name: 'A', actions: [{ type: 'effect', n: 3 }, { type: 'scene', id: 'b' }] },
    { id: 'b', name: 'B', actions: [{ type: 'effect', n: 4 }, { type: 'scene', id: 'a' }] },
  );
  const r = await withDeadline(api('POST', '/api/actions', { actions: [{ type: 'scene', id: 'a' }] }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await wait(200);
  assert.deepEqual(sent(sim), [EFFECT(3), EFFECT(4)]);
});

test('A13 B -> C -> B reached through an outer scene A also terminates, once each', async (t) => {
  const { sim, app, api } = await boot(t);
  app.hub.store.data.scenes.push(
    { id: 'a', name: 'A', actions: [{ type: 'effect', n: 2 }, { type: 'scene', id: 'b' }] },
    { id: 'b', name: 'B', actions: [{ type: 'effect', n: 3 }, { type: 'scene', id: 'c' }] },
    { id: 'c', name: 'C', actions: [{ type: 'effect', n: 4 }, { type: 'scene', id: 'b' }] },
  );
  const r = await withDeadline(api('POST', '/api/actions', { actions: [{ type: 'scene', id: 'a' }] }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await wait(200);
  assert.deepEqual(sent(sim), [EFFECT(2), EFFECT(3), EFFECT(4)]);
});

test('A13 a schedule that runs a self-referencing scene terminates', async (t) => {
  const { sim, app, api } = await boot(t);
  app.hub.store.data.scenes.push({ id: 'loop', name: 'Loop', actions: [{ type: 'effect', n: 5 }, { type: 'scene', id: 'loop' }] });
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const r = await api('POST', '/api/schedules', { id: 's', name: 'S', enabled: true, time: hhmm, days: [], actions: [{ type: 'scene', id: 'loop' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  app.hub.tickSchedules(now);
  await wait(400);
  assert.deepEqual(sent(sim), [EFFECT(5)]);
});

// Chain c1 -> c2 -> ... -> cN, where cN holds the only effect. Running [scene c1] nests N scenes deep.
function chain(app, n) {
  for (let i = 1; i <= n; i++) {
    app.hub.store.data.scenes.push({ id: `c${i}`, name: `C${i}`, actions: i < n ? [{ type: 'scene', id: `c${i + 1}` }] : [{ type: 'effect', n: 7 }] });
  }
}

test('A13 nesting 8 scenes deep runs, 9 deep gives 400 and sends nothing', async (t) => {
  const ok = await boot(t);
  chain(ok.app, 8);
  const r8 = await withDeadline(ok.api('POST', '/api/actions', { actions: [{ type: 'scene', id: 'c1' }] }));
  assert.equal(r8.status, 200, JSON.stringify(r8.body));
  assert.deepEqual(sent(ok.sim), [EFFECT(7)]);

  const deep = await boot(t);
  chain(deep.app, 9);
  const r9 = await withDeadline(deep.api('POST', '/api/actions', { actions: [{ type: 'effect', n: 2 }, { type: 'scene', id: 'c1' }] }));
  assert.equal(r9.status, 400, JSON.stringify(r9.body));
  await wait(200);
  assert.deepEqual(sent(deep.sim), []);
});

// ------------------------------------------------------------------ save-time validation

for (const kind of ['scenes', 'schedules']) {
  const make = (id, actions, extra = {}) => ({ id, name: 'X', actions, ...(kind === 'schedules' ? { enabled: false, time: '07:00', days: [] } : {}), ...extra });

  test(`A13 ${kind}: staggerMs 5001, -1 and 1.5 on an action give 400 on POST and PUT, and nothing is stored`, async (t) => {
    const { app, api } = await boot(t);
    const before = structuredClone(app.hub.store.data[kind]); // the data file gets default scenes/schedules
    for (const bad of [5001, -1, 1.5]) {
      const post = await api('POST', `/api/${kind}`, make('p', [{ type: 'power', on: true, staggerMs: bad }]));
      assert.equal(post.status, 400, `POST staggerMs ${bad}: ${JSON.stringify(post.body)}`);
    }
    assert.deepEqual(app.hub.store.data[kind], before, 'a rejected POST stores nothing');
    const good = await api('POST', `/api/${kind}`, make('g', [{ type: 'power', on: true, staggerMs: 5000 }]));
    assert.equal(good.status, 200, JSON.stringify(good.body));
    for (const bad of [5001, -1, 1.5]) {
      const put = await api('PUT', `/api/${kind}/g`, make('g', [{ type: 'power', on: true, staggerMs: bad }]));
      assert.equal(put.status, 400, `PUT staggerMs ${bad}: ${JSON.stringify(put.body)}`);
    }
    assert.equal(app.hub.store.data[kind].find((x) => x.id === 'g').actions[0].staggerMs, 5000, 'a rejected PUT changes nothing');
  });

  test(`A13 ${kind}: bad action shapes are rejected on save with 400`, async (t) => {
    const { api } = await boot(t);
    const cases = {
      'actions not an array': { actions: 'nope' },
      'more than 50 actions': { actions: Array.from({ length: 51 }, () => ({ type: 'wait', seconds: 1 })) },
      'unknown type': { actions: [{ type: 'explode' }] },
      'effect n NaN': { actions: [{ type: 'effect', n: 'x' }] },
      'relay ch 7': { actions: [{ type: 'relay', ch: 7, on: true }] },
      'an action that is not an object': { actions: [null] },
    };
    for (const [label, body] of Object.entries(cases)) {
      const r = await api('POST', `/api/${kind}`, make('p', undefined, body));
      assert.equal(r.status, 400, `${label}: ${JSON.stringify(r.body)}`);
    }
  });

  test(`A13 ${kind}: exactly 50 actions and a removed unit's name are still accepted`, async (t) => {
    const { api } = await boot(t);
    const fifty = await api('POST', `/api/${kind}`, make('f', Array.from({ length: 50 }, () => ({ type: 'wait', seconds: 0 }))));
    assert.equal(fifty.status, 200, JSON.stringify(fifty.body));
    const ghost = await api('POST', `/api/${kind}`, make('gh', [{ type: 'power', on: true, device: 'removed-unit' }]));
    assert.equal(ghost.status, 200, `save-time validation does not check device existence: ${JSON.stringify(ghost.body)}`);
  });
}

// ------------------------------------------------------------------ atomic PUT /api/settings
test('A13 PUT /api/settings: a bad device with a valid defaultDevice changes nothing', async (t) => {
  const { app, api } = await boot(t, 2);
  const before = await api('GET', '/api/state');
  assert.equal(before.body.defaultDevice, 'main');
  const snap = JSON.stringify(app.hub.store.data);

  for (const device of [{ port: 99999 }, { name: 5 }, { tcpPort: 'x' }]) {
    const r = await api('PUT', '/api/settings', { defaultDevice: 'roof', device, showGpio: true, publicBaseUrl: 'http://changed.invalid' });
    assert.equal(r.status, 400, `${JSON.stringify(device)}: ${JSON.stringify(r.body)}`);
    const after = await api('GET', '/api/state');
    assert.equal(after.body.defaultDevice, 'main', 'the default unit was not switched');
    assert.equal(JSON.stringify(app.hub.store.data), snap, 'the stored data is unchanged');
  }
});

test('A13 PUT /api/settings: a device edit that clashes with another unit once the default is switched gives 409 and changes nothing', async (t) => {
  const { sims, app, api } = await boot(t, 2);
  const snap = JSON.stringify(app.hub.store.data);
  // After the switch the default is roof; giving roof main's host:port is a clash.
  const r = await api('PUT', '/api/settings', { defaultDevice: 'roof', device: { host: '127.0.0.1', port: sims[0].udpPort } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal((await api('GET', '/api/state')).body.defaultDevice, 'main');
  assert.equal(JSON.stringify(app.hub.store.data), snap);
});

test('A13 PUT /api/settings: an unknown defaultDevice, bad publicBaseUrl or bad showGpio changes nothing', async (t) => {
  const { app, api } = await boot(t, 2);
  const snap = JSON.stringify(app.hub.store.data);
  const bad = [
    { defaultDevice: 'nope', showGpio: true },
    { defaultDevice: 'roof', publicBaseUrl: 12 },
    { defaultDevice: 'roof', publicBaseUrl: 'x'.repeat(501) },
  ];
  for (const body of bad) {
    const r = await api('PUT', '/api/settings', body);
    assert.ok(r.status === 400 || r.status === 404, `${JSON.stringify(body).slice(0, 60)}: ${r.status}`);
    assert.equal(JSON.stringify(app.hub.store.data), snap, 'nothing applied');
  }
});

test('A13 PUT /api/settings: a fully valid body applies everything', async (t) => {
  const { app, api } = await boot(t, 2);
  const r = await api('PUT', '/api/settings', { defaultDevice: 'roof', device: { name: 'Roof lamp' }, showGpio: true, publicBaseUrl: 'http://lumi.invalid:8080' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const st = (await api('GET', '/api/state')).body;
  assert.equal(st.defaultDevice, 'roof');
  assert.equal(st.showGpio, true);
  assert.equal(st.settings.publicBaseUrl, 'http://lumi.invalid:8080');
  assert.equal(app.hub.store.data.devices.find((d) => d.id === 'roof').name, 'Roof lamp');
});
