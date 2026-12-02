// S02 multi-unit tests.
//  - "T1 sim:" tests cover the test infrastructure (simulator uuid/name, mergeRecordings, startSims). They must pass now.
//  - "T3 multi-unit:" tests drive three simulators through one server over the S02 API (/api/devices, /api/groups,
//    /api/actions). They fail until B2/B3 land, and every failure should name a missing route (404) or module.
import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startSimulator, DEFAULT_SIM_UUID } from '../sim/simulator.js';
import { createRecorder, mergeRecordings } from '../sim/recorder.js';
import { describe as describeRenderer } from '../src/upnp/ssdp.js';
import { LiteTunesClient } from '../src/device/udp.js';
import { commands } from '../src/device/commands.js';
import { createServer } from '../src/server.js';
import { startSims, writeDataFile, deviceFor, tmpDir, wait, median, apiClient, simUuid } from './helpers/sims.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// ===================================================================================== T1: simulator infrastructure

test('T1 sim: startSimulator({uuid, name}) sets the UDN and friendlyName; the default UDN is unchanged', async (t) => {
  const custom = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1', uuid: 'uuid:roof-0001', name: 'Roof & Deck (simulated)' });
  const plain = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  t.after(async () => { await custom.close(); await plain.close(); });

  assert.equal(custom.uuid, 'uuid:roof-0001');
  assert.equal(custom.name, 'Roof & Deck (simulated)');
  const xml = await (await fetch(custom.location)).text();
  assert.match(xml, /<UDN>uuid:roof-0001<\/UDN>/);
  assert.match(xml, /<friendlyName>Roof &amp; Deck \(simulated\)<\/friendlyName>/, 'name is XML-escaped');

  // What the Hub actually sees: describe() keys the UPnP map by UDN.
  const a = await describeRenderer(custom.location);
  const b = await describeRenderer(plain.location);
  assert.equal(a.id, 'uuid:roof-0001');
  assert.equal(a.name, 'Roof & Deck (simulated)');
  assert.equal(b.id, DEFAULT_SIM_UUID, 'default UDN is the pre-S02 value');
  assert.equal(b.name, 'LiteTunes Speaker (simulated)');

  const bare = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1', uuid: 'abc' });
  t.after(() => bare.close());
  assert.equal(bare.uuid, 'uuid:abc', 'a bare id gets the uuid: prefix');
  await assert.rejects(startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, uuid: '' }), TypeError);
});

test('T1 sim: SIM_UUID and SIM_NAME env vars configure the CLI simulator', async (t) => {
  const child = spawn(process.execPath, [path.join(ROOT, 'sim', 'simulator.js')], {
    env: { ...process.env, SIM_UDP: '0', SIM_TCP: '0', SIM_HTTP: '0', SIM_UUID: 'uuid:env-roof-0002', SIM_NAME: 'Roof (simulated)' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  const location = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no startup line within 5 s; stdout: ${out}`)), 5000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = /renderer (http:\/\/\S+\/description\.xml)/.exec(out);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`simulator exited ${code}; stdout: ${out}`)); });
  });
  assert.match(out, /Roof \(simulated\)/);
  const d = await describeRenderer(location);
  assert.equal(d.id, 'uuid:env-roof-0002');
  assert.equal(d.name, 'Roof (simulated)');
});

test('T1 sim: mergeRecordings gives [{t, cmd, unit}] sorted by t, stable on ties', () => {
  let clock = 0;
  const a = createRecorder({ now: () => clock });
  const b = createRecorder({ now: () => clock });
  clock = 10; a.record(commands.power(true), 'x');
  clock = 5; b.record(commands.power(true), 'y');
  clock = 20; b.record(commands.effect(2), 'y');
  clock = 20; a.record(commands.effect(2), 'x');
  clock = 15; a.record(commands.effect(3), 'x'); // out of order within a recorder is still sorted
  const cArray = [{ t: 12, cmd: commands.relay(1, true), from: 'z' }];

  const merged = mergeRecordings({ a, b, c: cArray });
  assert.deepEqual(merged, [
    { t: 5, cmd: commands.power(true), unit: 'b' },
    { t: 10, cmd: commands.power(true), unit: 'a' },
    { t: 12, cmd: commands.relay(1, true), unit: 'c' },
    { t: 15, cmd: commands.effect(3), unit: 'a' },
    { t: 20, cmd: commands.effect(2), unit: 'a' }, // tie at 20: source order (a before b)
    { t: 20, cmd: commands.effect(2), unit: 'b' },
  ]);
  assert.equal(a.entries.length, 3, 'inputs are not modified');
  assert.deepEqual(mergeRecordings({}), []);
  assert.throws(() => mergeRecordings(null), TypeError);
  assert.throws(() => mergeRecordings([a]), TypeError);
  assert.throws(() => mergeRecordings({ a: 5 }), TypeError);
});

test('T1 sim: startSims(3) gives distinct ports and UDNs; mergeRecordings orders real traffic across sims', async (t) => {
  const sims = await startSims(3);
  t.after(() => sims.close());
  assert.equal(sims.length, 3);
  assert.deepEqual(sims.map((s) => s.label), ['a', 'b', 'c']);
  assert.equal(new Set(sims.map((s) => s.udpPort)).size, 3);
  assert.equal(new Set(sims.map((s) => s.tcpPort)).size, 3);
  assert.deepEqual(sims.map((s) => s.uuid), [simUuid(0), simUuid(1), simUuid(2)]);
  const ids = await Promise.all(sims.map((s) => describeRenderer(s.location).then((d) => d.id)));
  assert.equal(new Set(ids).size, 3, 'each sim is its own renderer in the UPnP map');

  // Send through the real client, one per sim (what a Unit owns), in a known interleaved order.
  const clients = sims.map((s) => new LiteTunesClient({ host: '127.0.0.1', port: s.udpPort, localPort: 0, gapMs: 0 }));
  t.after(() => clients.forEach((c) => c.close()));
  const plan = [[2, commands.power(true)], [0, commands.power(true)], [1, commands.effect(4)], [0, commands.effect(4)], [2, commands.relay(3, true)], [1, commands.power(false)]];
  for (const [i, cmd] of plan) {
    await clients[i].send(cmd);
    await sims[i].recorder.waitFor(cmd, { after: -Infinity });
    await wait(2); // distinct timestamps; sends are awaited so arrival order equals plan order
  }
  const merged = mergeRecordings(Object.fromEntries(sims.map((s) => [s.label, s.recorder])));
  assert.deepEqual(merged.map((e) => [e.unit, e.cmd]), plan.map(([i, cmd]) => [sims[i].label, cmd]));
  for (let i = 1; i < merged.length; i++) assert.ok(merged[i].t >= merged[i - 1].t);
});

test('T1 sim: writeDataFile writes <dir>/lumitunes.json and creates the dir', async (t) => {
  const dir = path.join(tmpDir(t), 'nested', 'data');
  const file = writeDataFile(dir, { device: { host: '127.0.0.1', port: 1 } });
  assert.equal(file, path.join(dir, 'lumitunes.json'));
  const { readFileSync } = await import('node:fs');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { device: { host: '127.0.0.1', port: 1 } });
});

// ===================================================================================== T3: three units, one server

// Why the stagger bounds are what they are.
// fanOut takes t0 = performance.now() once and gives each target its own setTimeout(t0 + offsetMs - now), and each
// unit has its own client, socket and send queue. The sims and the server share one process and one performance.now()
// clock, and the recorder stamps arrival in the first line of the sim's 'message' handler (S01: within 5 ms of the
// independent arrival time). So on a healthy implementation the only error sources are setTimeout lateness and
// loopback delivery, which are well under a millisecond when the loop is idle.
//  - median |error| <= 5 ms: the precision the design promises. It also catches systematic bias: offsets measured from
//    the previous send instead of from t0, or one unit's command waiting behind another's 60 ms gapMs, show up as a
//    constant +60/+120 ms on every trial.
//  - >= 19/20 trials with every |error| <= 20 ms: the brief's "stagger +-20 ms" acceptance bound. One trial in 20 may
//    land on a GC pause or a scheduler preemption on a loaded CI box (S01 lesson: no fixed bound on single samples).
//  - max |error| <= 60 ms: even the outlier must be smaller than one full gapMs, which is what a unit stuck behind
//    another unit's queue would cost. Anything at or above that is a bug, not jitter.
// Warm-up first (power on every unit, then 150 ms) so socket binds, JIT and the implicit power-on before an effect
// are not charged to trial 0. Trials are >= 400 ms apart so each queue is idle when a trial starts.
const STAGGER = { trials: 20, medianMs: 5, perTrialMs: 20, minGood: 19, maxMs: 60 };

/** Collect error statistics: `errors` is one array per trial. */
function staggerStats(errors) {
  const all = errors.flat().map(Math.abs);
  return { median: median(all), max: Math.max(...all), good: errors.filter((e) => e.every((x) => Math.abs(x) <= STAGGER.perTrialMs)).length };
}
const fmtTrials = (errors) => errors.map((e, i) => `#${i}: ${e.map((x) => x.toFixed(1)).join(', ')}`).join(' | ');

test('T3 multi-unit: three sims, one server', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lumitunes-mu-'));
  const sims = await startSims(3);
  const [simA, simB, simC] = sims;
  // A v0.1 data file whose `device` is sim A: it migrates to unit `main`.
  writeDataFile(path.join(dir, 'data'), { device: deviceFor(simA), publicBaseUrl: 'http://127.0.0.1:1' });
  const app = await createServer({ port: 0, dataDir: path.join(dir, 'data'), musicDir: path.join(dir, 'music') });
  // One hook, in order: app.close() flushes the store into dir, so dir is removed last.
  t.after(async () => { await app.close(); await sims.close(); rmSync(dir, { recursive: true, force: true }); });
  const api = apiClient(app.port);
  const ok = async (method, p, body) => {
    const r = await api(method, p, body);
    assert.ok(r.status >= 200 && r.status < 300, `${method} ${p} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const recs = { main: simA.recorder, b: simB.recorder, c: simC.recorder };
  const simOf = { main: simA, b: simB, c: simC };
  const clearAll = () => sims.forEach((s) => { s.recorder.clear(); s.device.commands.length = 0; });
  /** Wait for every unit's queue to drain, then assert no sim received anything since `mark`. */
  const assertNothingSent = async (mark, why) => {
    await wait(150);
    const got = mergeRecordings(recs).filter((e) => e.t >= mark);
    assert.deepEqual(got, [], `${why}: nothing may reach any sim`);
  };
  const deviceErrors = [];
  app.hub.on('device-error', (e) => deviceErrors.push(e));

  let ready = false;
  const needSetup = () => assert.ok(ready, 'setup subtest failed (POST /api/devices); see the first failure');

  await t.test('setup: B and C are added over the API with localPort 0; GET /api/devices lists all three', async () => {
    const b = await ok('POST', '/api/devices', { name: 'B', ...deviceFor(simB) });
    const c = await ok('POST', '/api/devices', { name: 'C', ...deviceFor(simC) });
    assert.equal(b.id, 'b', 'id is slugged from the name');
    assert.equal(c.id, 'c');
    assert.equal(b.localPort, 0);
    assert.equal(b.default, false);
    const list = await ok('GET', '/api/devices');
    assert.deepEqual(list.map((d) => d.id), ['main', 'b', 'c'], 'store order; the migrated v0.1 device is main');
    assert.deepEqual(list.map((d) => d.default), [true, false, false]);
    assert.deepEqual(list.map((d) => d.port), [simA.udpPort, simB.udpPort, simC.udpPort]);
    assert.deepEqual([...app.hub.units.keys()], ['main', 'b', 'c'], 'hub.units mirrors the store');
    ready = true;
  });

  await t.test('routing: each /api/devices/:id route reaches only its own sim', async () => {
    needSetup();
    for (const id of ['main', 'b', 'c']) {
      clearAll();
      await ok('POST', `/api/devices/${id}/light/power`, { on: true });
      await ok('POST', `/api/devices/${id}/light/effect`, { n: 4 });
      await ok('POST', `/api/devices/${id}/light/next-effect`);
      await ok('POST', `/api/devices/${id}/relays/2`, { on: true });
      const g = await ok('POST', `/api/devices/${id}/gpio`, { pin: 16, value: 1 });
      assert.equal(g.reply, 'GPIO OK', `${id}: the reply reaches the unit's own (ephemeral) socket`);
      const raw = await ok('POST', `/api/devices/${id}/raw`, { command: commands.relay(3, false) });
      assert.equal(raw.reply, null);
      await ok('POST', `/api/devices/${id}/light/timer`, { hours: 2 });
      await ok('DELETE', `/api/devices/${id}/light/timer`);
      await ok('POST', `/api/devices/${id}/light/power`, { on: false });
      const expected = [commands.power(true), commands.effect(4), commands.effect(5), commands.relay(2, true),
        commands.gpio(16, 1), commands.relay(3, false), commands.timerHours(2), commands.power(false)];
      await simOf[id].recorder.waitForCount(expected.length);
      for (const [other, sim] of Object.entries(simOf)) {
        assert.deepEqual(sim.device.commands, other === id ? expected : [], `/api/devices/${id}/... -> sim ${other}`);
      }
      const snap = await ok('GET', `/api/devices/${id}`);
      assert.equal(snap.id, id);
      assert.equal(snap.light.on, false);
      assert.equal(snap.light.effect, 5);
      assert.equal(snap.relays[1].on, true);
      assert.equal(snap.lastError, null);
    }
  });

  await t.test('routing: the `device` field on a scene action reaches only that unit', async () => {
    needSetup();
    clearAll();
    await ok('POST', '/api/scenes', { id: 'roofonly', name: 'C only', actions: [{ type: 'power', on: true, device: 'c' }, { type: 'effect', n: 7, device: 'c' }] });
    await ok('POST', '/api/scenes/roofonly/run');
    await simC.recorder.waitForCount(2);
    await wait(100);
    assert.deepEqual(simC.device.commands, [commands.power(true), commands.effect(7)]);
    assert.deepEqual(simA.device.commands, []);
    assert.deepEqual(simB.device.commands, []);
  });

  await t.test('404 before send: an unknown device anywhere in the batch sends nothing at all', async () => {
    needSetup();
    clearAll();
    let mark = performance.now();
    const r = await api('POST', '/api/actions', { actions: [{ type: 'power', on: true, device: 'main' }, { type: 'effect', n: 3, device: 'nope' }] });
    assert.equal(r.status, 404, JSON.stringify(r.body));
    assert.match(String(r.body?.error), /nope/);
    await assertNothingSent(mark, 'unknown id in action 2');

    mark = performance.now();
    await ok('POST', '/api/scenes', { id: 'bad', name: 'Bad', actions: [{ type: 'power', on: true }, { type: 'relay', ch: 1, on: true, device: 'ghost' }] });
    assert.equal((await api('POST', '/api/scenes/bad/run')).status, 404, 'scene with an unknown device');
    await assertNothingSent(mark, 'scene with an unknown id in step 2');

    mark = performance.now();
    assert.equal((await api('POST', '/api/devices/nope/light/power', { on: true })).status, 404);
    assert.equal((await api('GET', '/api/devices/nope')).status, 404);
    assert.equal((await api('POST', '/api/actions', { actions: [{ type: 'effect', n: 2, device: '*', staggerMs: 5001 }] })).status, 400, 'staggerMs is 0-5000');
    assert.equal((await api('POST', '/api/actions', { actions: Array.from({ length: 51 }, () => ({ type: 'power', on: true })) })).status, 400, 'at most 50 actions');
    await assertNothingSent(mark, 'rejected requests');
  });

  await t.test('409 socket clash: host:port and non-zero localPort must be unique (create and update)', async () => {
    needSetup();
    const mark = performance.now();
    // A free UDP port to use as an explicit localPort. It is only reserved in config here; nothing binds it.
    const probe = dgram.createSocket('udp4');
    await new Promise((r) => probe.bind(0, '127.0.0.1', r));
    const lp = probe.address().port;
    probe.close();

    const clashHost = await api('POST', '/api/devices', { name: 'D', ...deviceFor(simA) });
    assert.equal(clashHost.status, 409, `same host:port as main: ${JSON.stringify(clashHost.body)}`);
    assert.equal((await api('PUT', '/api/devices/c', { port: simB.udpPort })).status, 409, 'update c onto b\'s host:port');

    await ok('PUT', '/api/devices/b', { localPort: lp });
    const clashLocal = await api('POST', '/api/devices', { name: 'D', host: '127.0.0.1', port: 9, localPort: lp });
    assert.equal(clashLocal.status, 409, `same localPort as b: ${JSON.stringify(clashLocal.body)}`);
    assert.equal((await api('PUT', '/api/devices/c', { localPort: lp })).status, 409, 'update c onto b\'s localPort');
    await ok('PUT', '/api/devices/b', { localPort: 0 });

    const list = await ok('GET', '/api/devices');
    assert.deepEqual(list.map((d) => d.id), ['main', 'b', 'c'], 'no unit was created');
    assert.deepEqual(list.map((d) => [d.port, d.localPort]), [[simA.udpPort, 0], [simB.udpPort, 0], [simC.udpPort, 0]], 'nothing changed');
    await assertNothingSent(mark, 'config-only requests');
  });

  /**
   * Run `trials` of one action and return per-trial arrival times per unit (recorder t).
   * Each trial uses a different effect number so its commands are unambiguous.
   */
  async function runTrials(action, units, trials) {
    const out = [];
    for (let i = 0; i < trials; i++) {
      const n = (i % 9) + 2; // 2..10, never the warm-up effect
      const start = performance.now();
      await ok('POST', '/api/actions', { actions: [{ ...action, n }] });
      const hits = await Promise.all(units.map((u) => recs[u].waitFor(commands.effect(n), { after: start })));
      out.push(Object.fromEntries(units.map((u, k) => [u, hits[k].t])));
      await wait(Math.max(100, 400 - (performance.now() - start)));
    }
    return out;
  }

  let warmedUp = false;
  async function warmUp() {
    if (warmedUp) return;
    const start = performance.now();
    await ok('POST', '/api/actions', { actions: [{ type: 'power', on: true, device: '*' }, { type: 'effect', n: 1, device: '*' }] });
    await Promise.all(Object.values(recs).map((r) => r.waitFor(commands.effect(1), { after: start })));
    await wait(150);
    warmedUp = true;
  }

  await t.test('stagger acceptance: group front = main:0, b:150, c:300 over 20 trials', async () => {
    needSetup();
    const g = await ok('POST', '/api/groups', { id: 'front', name: 'Front', members: [{ device: 'main', offsetMs: 0 }, { device: 'b', offsetMs: 150 }, { device: 'c', offsetMs: 300 }] });
    assert.equal(g.id, 'front');
    assert.deepEqual((await ok('GET', '/api/groups')).map((x) => x.id), ['front']);
    await warmUp();

    const times = await runTrials({ type: 'effect', device: 'front' }, ['main', 'b', 'c'], STAGGER.trials);
    const errors = times.map((x) => [(x.b - x.main) - 150, (x.c - x.main) - 300]);
    const s = staggerStats(errors);
    const detail = `median ${s.median.toFixed(2)} ms, max ${s.max.toFixed(2)} ms, ${s.good}/${STAGGER.trials} within ${STAGGER.perTrialMs} ms; errors (b, c): ${fmtTrials(errors)}`;
    assert.ok(s.median <= STAGGER.medianMs, `median |error| > ${STAGGER.medianMs} ms: ${detail}`);
    assert.ok(s.good >= STAGGER.minGood, `fewer than ${STAGGER.minGood}/${STAGGER.trials} trials within +-${STAGGER.perTrialMs} ms: ${detail}`);
    assert.ok(s.max <= STAGGER.maxMs, `max |error| > ${STAGGER.maxMs} ms: ${detail}`);
    t.diagnostic(`front stagger: ${detail}`);
  });

  await t.test("stagger: device '*' with staggerMs 100 fires main, b, c in order at 0/100/200", async () => {
    needSetup();
    await warmUp();
    const trials = 10;
    const times = await runTrials({ type: 'effect', device: '*', staggerMs: 100 }, ['main', 'b', 'c'], trials);
    for (const [i, x] of times.entries()) assert.ok(x.main < x.b && x.b < x.c, `trial ${i}: order is not main, b, c: ${JSON.stringify(x)}`);
    const errors = times.map((x) => [(x.b - x.main) - 100, (x.c - x.main) - 200]);
    const s = staggerStats(errors);
    const detail = `median ${s.median.toFixed(2)}, max ${s.max.toFixed(2)}, ${s.good}/${trials}; ${fmtTrials(errors)}`;
    assert.ok(s.median <= STAGGER.medianMs, detail);
    assert.ok(s.good >= trials - 1, detail);
    assert.ok(s.max <= STAGGER.maxMs, detail);
  });

  await t.test("stagger: device '*' with staggerMs 0 lands on all three within 20 ms", async () => {
    needSetup();
    await warmUp();
    const trials = 10;
    const times = await runTrials({ type: 'effect', device: '*', staggerMs: 0 }, ['main', 'b', 'c'], trials);
    const spreads = times.map((x) => [Math.max(x.main, x.b, x.c) - Math.min(x.main, x.b, x.c)]);
    const s = staggerStats(spreads);
    const detail = `spread median ${s.median.toFixed(2)}, max ${s.max.toFixed(2)}, ${s.good}/${trials} within 20 ms; ${fmtTrials(spreads)}`;
    assert.ok(s.median <= STAGGER.medianMs, detail);
    assert.ok(s.good >= trials - 1, detail);
    assert.ok(s.max <= STAGGER.maxMs, detail);
  });

  await t.test('partial failure: b rejects, main and c still get the command, 500 names b, device-error has deviceId b', async () => {
    needSetup();
    await warmUp();
    const unitB = app.hub.units.get('b');
    // The same shape dgram's send callback produces on a real failure (what LiteTunesClient.send rejects with).
    const sendErr = Object.assign(new Error('send EHOSTUNREACH 127.0.0.1:9'), { errno: -113, code: 'EHOSTUNREACH', syscall: 'send', address: '127.0.0.1', port: 9 });
    unitB.client.send = async () => { throw sendErr; };
    try {
      deviceErrors.length = 0;
      const start = performance.now();
      const r = await api('POST', '/api/actions', { actions: [{ type: 'effect', n: 6, device: 'front' }] });
      assert.equal(r.status, 500, JSON.stringify(r.body));
      assert.match(String(r.body?.error), /\bb\b/, 'the error names the failed unit');
      assert.match(String(r.body?.error), /EHOSTUNREACH/, 'and carries the cause');
      assert.doesNotMatch(String(r.body?.error), /\b(main|c)\b/, 'units that succeeded are not blamed');
      await simA.recorder.waitFor(commands.effect(6), { after: start });
      await simC.recorder.waitFor(commands.effect(6), { after: start });
      assert.equal(simB.recorder.since(start).length, 0);

      const errs = deviceErrors.filter((e) => e.deviceId === 'b');
      assert.equal(errs.length, 1, `device-error events: ${JSON.stringify(deviceErrors)}`);
      assert.equal(errs[0].source, 'udp');
      assert.equal(errs[0].code, 'EHOSTUNREACH');
      assert.equal(errs[0].command, commands.effect(6));
      assert.equal(typeof errs[0].at, 'number');
      assert.equal(deviceErrors.length, 1, 'no device-error for the units that succeeded');
    } finally {
      delete unitB.client.send; // back to LiteTunesClient.prototype.send
    }
  });

  await t.test('removal and default: removing b drops it from front; the default unit cannot be removed; v0.1 routes follow the default', async () => {
    needSetup();
    const del = await api('DELETE', '/api/devices/b');
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const front = (await ok('GET', '/api/groups')).find((x) => x.id === 'front');
    assert.deepEqual(front.members, [{ device: 'main', offsetMs: 0 }, { device: 'c', offsetMs: 300 }]);
    assert.equal(app.hub.units.has('b'), false);
    assert.equal((await api('POST', '/api/devices/b/light/power', { on: true })).status, 404);

    const delMain = await api('DELETE', '/api/devices/main');
    assert.equal(delMain.status, 409, JSON.stringify(delMain.body));
    assert.ok(app.hub.units.has('main'));

    await ok('PUT', '/api/settings', { defaultDevice: 'c' });
    const st = await ok('GET', '/api/state');
    assert.equal(st.defaultDevice, 'c');
    assert.deepEqual(st.device, { name: st.devices.find((d) => d.id === 'c').name, host: '127.0.0.1', port: simC.udpPort, localPort: 0, tcpPort: simC.tcpPort });
    clearAll();
    await ok('POST', '/api/light/effect', { n: 2 });
    await ok('POST', '/api/relays/4', { on: true });
    await simC.recorder.waitFor(commands.relay(4, true));
    await wait(100);
    assert.deepEqual(simC.device.commands.filter((c) => c !== commands.power(true)), [commands.effect(2), commands.relay(4, true)]);
    assert.deepEqual(simA.device.commands, [], 'the old default gets nothing');
    assert.equal((await api('DELETE', '/api/devices/c')).status, 409, 'c is now the default');
    assert.equal((await api('DELETE', '/api/devices/main')).status, 200, 'main is no longer the default');
  });
});
