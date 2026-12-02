import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { startSimulator } from '../sim/simulator.js';
import { createRecorder, expectTimeline, expectGaps } from '../sim/recorder.js';
import { LiteTunesClient } from '../src/device/udp.js';
import { commands } from '../src/device/commands.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const startSim = (opts = {}) => startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1', ...opts });

function sender(port) {
  const sock = dgram.createSocket('udp4');
  const send = (cmd) => new Promise((res, rej) => sock.send(Buffer.from(cmd, 'ascii'), port, '127.0.0.1', (e) => (e ? rej(e) : res())));
  return { sock, send };
}

test('recorder timestamps are within 5 ms of the send time', async (t) => {
  const sim = await startSim();
  const { sock, send } = sender(sim.udpPort);
  t.after(async () => { sock.close(); await sim.close(); });

  for (let i = 0; i < 20; i++) {
    const cmd = commands.effect((i % 10) + 1);
    const before = sim.recorder.entries.length;
    const tSend = performance.now();
    const p = send(cmd);
    const entry = await sim.recorder.waitFor((e) => e.cmd === cmd && sim.recorder.entries.indexOf(e) >= before);
    await p;
    const d = entry.t - tSend;
    assert.ok(d >= 0 && d <= 5, `send ${i}: entry.t - tSend = ${d} ms`);
    assert.match(entry.from, /^127\.0\.0\.1:\d+$/);
  }
  assert.equal(sim.recorder.entries.length, 20);
});

test('timeline of 10 sends at 50 ms matches the sender within 5 ms', async (t) => {
  const sim = await startSim();
  const { sock, send } = sender(sim.udpPort);
  t.after(async () => { sock.close(); await sim.close(); });

  const sent = [];
  for (let i = 0; i < 10; i++) {
    const cmd = i % 2 ? commands.power(false) : commands.power(true);
    await wait(i === 0 ? 0 : 50);
    sent.push({ at: performance.now(), cmd });
    await send(cmd);
  }
  await sim.recorder.waitForCount(10);
  const origin = sent[0].at;
  expectTimeline(sim.recorder.entries, sent.map((s) => ({ at: s.at - origin, cmd: s.cmd })), { toleranceMs: 5, origin });
  assert.deepEqual(sim.recorder.timeline({ origin }).map((r) => r.cmd), sent.map((s) => s.cmd));
});

test('commands sent through LiteTunesClient (gapMs 60) are at least 55 ms apart', async (t) => {
  const sim = await startSim();
  const client = new LiteTunesClient({ host: '127.0.0.1', port: sim.udpPort, localPort: 0, gapMs: 60 });
  t.after(async () => { client.close(); await sim.close(); });

  await Promise.all([commands.power(true), commands.effect(3), commands.relay(2, true), commands.power(false)].map((c) => client.send(c)));
  const got = await sim.recorder.waitForCount(4);
  assert.deepEqual(got.map((e) => e.cmd), [commands.power(true), commands.effect(3), commands.relay(2, true), commands.power(false)]);
  expectGaps(got, { min: 55 });
  assert.equal(sim.recorder.gaps().length, 3);
  assert.deepEqual(sim.device.commands, got.map((e) => e.cmd), 'device.commands is unchanged');
});

test('simulator emits command events with the recorder entry as second argument', async (t) => {
  const sim = await startSim();
  const { sock, send } = sender(sim.udpPort);
  t.after(async () => { sock.close(); await sim.close(); });
  const seen = new Promise((res) => sim.events.once('command', (cmd, entry) => res({ cmd, entry })));
  await send(commands.power(true));
  const { cmd, entry } = await seen;
  assert.equal(cmd, commands.power(true));
  assert.equal(entry, sim.recorder.entries[0]);
});

test('waitFor matches string, RegExp and function; honours after; rejects on timeout', async () => {
  let clock = 0;
  const rec = createRecorder({ now: () => clock });
  const pending = rec.waitFor('B', { timeoutMs: 500 });
  clock = 10; rec.record('A', 'x');
  clock = 20; const b = rec.record('B', 'x');
  assert.equal(await pending, b);
  assert.equal(await rec.waitFor(/^A$/), rec.entries[0]);
  assert.equal(await rec.waitFor((e) => e.cmd === 'B'), b);
  await assert.rejects(rec.waitFor('B', { after: 20, timeoutMs: 30 }), /timed out/);
  await assert.rejects(rec.waitFor('nope', { timeoutMs: 30 }), /timed out/);
  await assert.rejects(rec.waitForCount(5, { timeoutMs: 30 }), /timed out/);
  assert.deepEqual(rec.since(15).map((e) => e.cmd), ['B']);
  rec.clear();
  assert.equal(rec.entries.length, 0);
});

test('limit drops the oldest entries', async (t) => {
  const rec = createRecorder({ limit: 3 });
  for (const c of ['1', '2', '3', '4', '5']) rec.record(c, '');
  assert.deepEqual(rec.entries.map((e) => e.cmd), ['3', '4', '5']);

  const sim = await startSim({ recorderLimit: 2 });
  const { sock, send } = sender(sim.udpPort);
  t.after(async () => { sock.close(); await sim.close(); });
  for (const c of [commands.effect(1), commands.effect(2), commands.effect(3)]) await send(c);
  await sim.recorder.waitFor(commands.effect(3));
  assert.deepEqual(sim.recorder.entries.map((e) => e.cmd), [commands.effect(2), commands.effect(3)]);
  assert.equal(sim.device.commands.length, 3, 'device.commands is not limited');
});

test('expectTimeline failure message lists the offending row', () => {
  let clock = 1000;
  const rec = createRecorder({ now: () => clock });
  rec.record(commands.power(true)); clock = 1050;
  rec.record(commands.effect(2)); clock = 1160;
  rec.record(commands.power(false));
  const expected = [{ at: 0, cmd: commands.power(true) }, { at: 50, cmd: commands.effect(2) }, { at: 100, cmd: commands.power(false) }];
  assert.throws(() => expectTimeline(rec.entries, expected), (e) => {
    assert.equal(e.name, 'AssertionError');
    const lines = e.message.split('\n');
    assert.ok(lines.some((l) => l.startsWith('!') && l.includes('#2') && l.includes(commands.power(false)) && l.includes('diff 60.0')), e.message);
    assert.ok(!lines.some((l) => l.startsWith('!') && l.includes('#1')), 'good rows are not flagged');
    return true;
  });
  // Wrong command and wrong length are also reported.
  assert.throws(() => expectTimeline(rec.entries, [{ at: 0, cmd: 'X' }], { toleranceMs: 5 }), /#0[\s\S]*#1/);
  expectTimeline(rec.entries, expected, { toleranceMs: 60 });
  assert.throws(() => expectGaps(rec.entries, { min: 55 }), /#0->#1/);
});
