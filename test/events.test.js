import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Hub } from '../src/hub.js';
import { Player } from '../src/player.js';
import { defaults } from '../src/store.js';
import { commands } from '../src/device/commands.js';

// src/events.js is imported dynamically so a missing module fails the tests that need it, not the whole file.
const eventsModule = await import('../src/events.js').catch((e) => ({ loadError: e }));
const NAMES = {
  TRACK_CHANGED: 'track-changed', CUE_FIRED: 'cue-fired', TRIGGER: 'trigger',
  DEVICE_ERROR: 'device-error', STATE_CHANGED: 'state-changed',
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeHub() {
  const store = { data: defaults(), save() {} };
  const library = { tracks: new Map(), scanning: false, scannedAt: null, get: () => undefined, scan: async () => {} };
  return new Hub({ store, library, port: 0 });
}

/** Collect every payload published for `type`. */
function collect(emitter, type) {
  const got = [];
  emitter.on(type, (p) => got.push(p));
  return got;
}

const item = (id) => ({ source: 'library', id, title: `Track ${id}`, artist: 'A', album: 'B', duration: 10 });

test('src/events.js exports the frozen EVENTS name table', () => {
  assert.ok(!eventsModule.loadError, `src/events.js failed to load: ${eventsModule.loadError?.message}`);
  assert.deepEqual({ ...eventsModule.EVENTS }, NAMES);
  assert.ok(Object.isFrozen(eventsModule.EVENTS));
  assert.ok(!Object.values(eventsModule.EVENTS).includes('error'), "no event may be named 'error'");
});

test('Hub#publish', async (t) => {
  const hub = makeHub();
  t.after(() => hub.dispose());
  assert.equal(typeof hub.publish, 'function', 'Hub#publish is missing');

  await t.test('throws TypeError for an unknown event type', () => {
    assert.throws(() => hub.publish('nope', {}), TypeError);
    assert.throws(() => hub.publish('error', {}), TypeError);
    assert.throws(() => hub.publish('state', {}), TypeError, 'the old "state" event is not a bus event');
  });

  await t.test('fills in `at` when missing and keeps it when given', () => {
    const got = collect(hub, NAMES.TRIGGER);
    const before = Date.now();
    hub.publish(NAMES.TRIGGER, { id: 'a', source: 'manual' });
    hub.publish(NAMES.TRIGGER, { at: 123, id: 'b', source: 'manual' });
    assert.equal(got.length, 2);
    assert.ok(got[0].at >= before && got[0].at <= Date.now());
    assert.equal(got[0].id, 'a');
    assert.equal(got[1].at, 123);
    hub.removeAllListeners(NAMES.TRIGGER);
  });

  await t.test('a throwing listener and a rejecting async listener do not stop the others or the caller', async (tt) => {
    const errors = tt.mock.method(console, 'error', () => {});
    const order = [];
    hub.on(NAMES.CUE_FIRED, () => { order.push('first'); });
    hub.on(NAMES.CUE_FIRED, () => { order.push('throws'); throw new Error('sync boom'); });
    hub.on(NAMES.CUE_FIRED, async () => { order.push('rejects'); throw new Error('async boom'); });
    hub.on(NAMES.CUE_FIRED, () => { order.push('last'); });
    assert.doesNotThrow(() => hub.publish(NAMES.CUE_FIRED, { showId: 's', cueIndex: 0, cueAt: 0, actions: [], driftMs: 0 }));
    assert.deepEqual(order, ['first', 'throws', 'rejects', 'last']);
    await wait(20); // let the rejection settle
    const calls = errors.mock.calls.map((c) => c.arguments);
    assert.equal(calls.length, 2, 'both failures are logged');
    for (const args of calls) {
      assert.equal(args[0], '[bus]');
      assert.equal(args[1], NAMES.CUE_FIRED);
      assert.ok(args[2] instanceof Error);
    }
    assert.deepEqual(calls.map((a) => a[2].message).sort(), ['async boom', 'sync boom']);
    hub.removeAllListeners(NAMES.CUE_FIRED);
  });

  await t.test('once listeners fire once and are removed', () => {
    let n = 0;
    hub.once(NAMES.TRIGGER, () => { n++; });
    hub.publish(NAMES.TRIGGER, { id: 'x', source: 'manual' });
    hub.publish(NAMES.TRIGGER, { id: 'x', source: 'manual' });
    assert.equal(n, 1);
    assert.equal(hub.listenerCount(NAMES.TRIGGER), 0);
  });
});

test('state-changed', async (t) => {
  const hub = makeHub();
  t.after(() => hub.dispose());

  await t.test('fires once per burst with {at, state}, and the old "state" event is gone', async () => {
    const got = collect(hub, NAMES.STATE_CHANGED);
    const legacy = collect(hub, 'state');
    for (let i = 0; i < 5; i++) hub.changed();
    assert.equal(got.length, 0, 'debounced, not synchronous');
    await wait(120);
    assert.equal(got.length, 1);
    assert.equal(typeof got[0].at, 'number');
    assert.deepEqual(Object.keys(got[0]).sort(), ['at', 'state']);
    assert.deepEqual(got[0].state, hub.state());
    assert.equal(legacy.length, 0, "'state' is no longer emitted");
    hub.changed();
    await wait(120);
    assert.equal(got.length, 2, 'a later burst fires again');
  });
});

test('device-error', async (t) => {
  const mkErr = (message = 'bind failed', code = 'EADDRINUSE') => Object.assign(new Error(message), { code });

  await t.test('from a UDP client error event', async () => {
    const hub = makeHub();
    t.after(() => hub.dispose());
    const got = collect(hub, NAMES.DEVICE_ERROR);
    const err = mkErr();
    hub.client.emit('error', err);
    assert.equal(got.length, 1);
    assert.equal(got[0].source, 'udp');
    assert.equal(got[0].message, 'bind failed');
    assert.equal(got[0].code, 'EADDRINUSE');
    assert.equal(typeof got[0].at, 'number');
    assert.equal(hub.lastDeviceError, 'bind failed', 'lastDeviceError is kept');
  });

  await t.test('from a rejecting client.send, with the command, and the error is rethrown', async () => {
    const hub = makeHub();
    t.after(() => hub.dispose());
    const got = collect(hub, NAMES.DEVICE_ERROR);
    const err = mkErr('send failed', 'ECONNREFUSED');
    hub.client.send = async () => { throw err; };
    await assert.rejects(hub.send(commands.power(true)), (e) => e === err);
    assert.equal(got.length, 1);
    assert.equal(got[0].source, 'udp');
    assert.equal(got[0].message, 'send failed');
    assert.equal(got[0].code, 'ECONNREFUSED');
    assert.equal(got[0].command, commands.power(true));
  });

  await t.test('a failing setPower is isolated from a throwing subscriber', async (tt) => {
    const hub = makeHub();
    t.after(() => hub.dispose());
    tt.mock.method(console, 'error', () => {});
    hub.on(NAMES.DEVICE_ERROR, () => { throw new Error('bad subscriber'); });
    const err = mkErr('send failed');
    hub.client.send = async () => { throw err; };
    await assert.rejects(hub.setPower(true), (e) => e === err, 'the caller sees the original error, not the subscriber error');
  });

  await t.test('the same error object arriving through both paths fires once (socket error first)', async () => {
    const hub = makeHub();
    t.after(() => hub.dispose());
    const got = collect(hub, NAMES.DEVICE_ERROR);
    const err = mkErr();
    hub.client.send = async () => { hub.client.emit('error', err); throw err; };
    await assert.rejects(hub.send(commands.power(true)), (e) => e === err);
    assert.equal(got.length, 1);
    assert.equal(got[0].source, 'udp');
  });

  await t.test('the same error object arriving through both paths fires once (send rejection first)', async () => {
    const hub = makeHub();
    t.after(() => hub.dispose());
    const got = collect(hub, NAMES.DEVICE_ERROR);
    const err = mkErr();
    hub.client.send = async () => { throw err; };
    await assert.rejects(hub.send(commands.power(true)), (e) => e === err);
    hub.client.emit('error', err);
    assert.equal(got.length, 1);
  });

  await t.test('two distinct errors fire twice', async () => {
    const hub = makeHub();
    t.after(() => hub.dispose());
    const got = collect(hub, NAMES.DEVICE_ERROR);
    hub.client.emit('error', mkErr('one'));
    hub.client.emit('error', mkErr('two'));
    assert.deepEqual(got.map((g) => g.message), ['one', 'two']);
  });

  await t.test('from pcm error: published, and no ERR_UNHANDLED_ERROR crash', async () => {
    const hub = makeHub();
    t.after(() => hub.dispose());
    const got = collect(hub, NAMES.DEVICE_ERROR);
    assert.doesNotThrow(() => hub.pcm.emit('error', 1));
    assert.equal(got.length, 1);
    assert.equal(got[0].source, 'pcm');
    assert.equal(got[0].code, 1);
    assert.equal(got[0].message, 'ffmpeg exited with code 1');
    assert.equal(typeof got[0].at, 'number');
  });
});

test('Player stops and records lastError on pcm error', async (t) => {
  const pcm = new EventEmitter();
  const p = new Player({ resolveTrack: (x) => x, pcm });
  t.after(() => p.dispose());
  p.queue = [item('a'), item('b')];
  p.index = 0;
  p.output = { kind: 'pcm', id: 'pcm', name: 'pcm' };
  p.status = 'playing';
  p.userStopped = false;
  let played = 0;
  p.playIndex = async () => { played++; };
  let changes = 0;
  p.on('change', () => changes++);

  // PcmStreamer emits the bare exit code (src/device/pcm.js), not an Error.
  pcm.emit('error', 1);
  await wait(10);

  assert.equal(p.status, 'stopped');
  assert.equal(p.lastError, 'ffmpeg exited with code 1');
  assert.ok(changes >= 1, 'change fired');
  assert.equal(played, 0, 'no auto-advance');
  assert.equal(p.index, 0);
});

test('Player track-changed (identity based)', async (t) => {
  const mk = (pcm = null) => {
    const p = new Player({ resolveTrack: (x) => x, pcm });
    t.after(() => p.dispose());
    return p;
  };

  await t.test('setQueue(play:false), removeAt and enqueue', () => {
    const p = mk();
    const got = collect(p, NAMES.TRACK_CHANGED);

    p.setQueue([item('a'), item('b'), item('c')], { play: false });
    assert.equal(got.length, 1);
    assert.equal(got[0].index, 0);
    assert.equal(got[0].previous, null);
    assert.equal(got[0].track.id, 'a');
    assert.equal(got[0].status, 'stopped');
    assert.equal(typeof got[0].at, 'number');
    assert.deepEqual(got[0].track, p.queue[0], 'track is a copy equal to the queue item');

    // Removing a later item leaves the current object alone.
    p.removeAt(2);
    assert.equal(got.length, 1);

    // Removing the current item makes the next object current.
    const old = p.queue[0];
    p.removeAt(0);
    assert.equal(got.length, 2);
    assert.equal(got[1].track.id, 'b');
    assert.equal(got[1].index, 0);
    assert.equal(got[1].previous.id, old.id);
    assert.equal(got[1].previous.key, old.key);

    // Removing the last item empties the queue: current becomes null.
    p.removeAt(0);
    assert.equal(got.length, 3);
    assert.equal(got[2].track, null);
    assert.equal(got[2].index, -1);
    assert.equal(got[2].previous.id, 'b');

    // Enqueue into an empty queue fires, into a non-empty queue does not.
    p.enqueue([item('d')]);
    assert.equal(got.length, 4);
    assert.equal(got[3].track.id, 'd');
    assert.equal(got[3].index, 0);
    p.enqueue([item('e')]);
    assert.equal(got.length, 4);
  });

  await t.test('removing an item before the current one does not fire (same object, shifted index)', () => {
    const p = mk();
    p.setQueue([item('a'), item('b'), item('c')], { startIndex: 2, play: false });
    const got = collect(p, NAMES.TRACK_CHANGED);
    p.removeAt(0);
    assert.equal(p.index, 1);
    assert.equal(got.length, 0);
  });

  await t.test('same ids in a new queue still fire (identity, not key or id)', () => {
    const p = mk();
    const got = collect(p, NAMES.TRACK_CHANGED);
    p.setQueue([item('a')], { play: false });
    p.setQueue([item('a')], { play: false });
    assert.equal(got.length, 2);
  });

  await t.test('setMode and setVolume do not fire', async () => {
    const p = mk();
    p.setQueue([item('a'), item('b')], { play: false });
    const got = collect(p, NAMES.TRACK_CHANGED);
    p.setMode('shuffle');
    p.setMode('repeat-one');
    await p.setVolume(10);
    assert.equal(got.length, 0);
  });

  await t.test('fires before the change event', () => {
    const p = mk();
    const log = [];
    p.on(NAMES.TRACK_CHANGED, () => log.push('track-changed'));
    p.on('change', () => log.push('change'));
    p.setQueue([item('a')], { play: false });
    assert.deepEqual(log, ['track-changed', 'change']);
    log.length = 0;
    p.setMode('once');
    assert.deepEqual(log, ['change']);
  });

  await t.test('playIndex to another item fires; stop, pause and repeat-one replays do not', async () => {
    const pcm = Object.assign(new EventEmitter(), {
      play: async () => {}, stop: async () => {}, pause: async () => {}, position: 0, offset: 0,
    });
    const p = mk(pcm);
    await p.setOutput('pcm');
    p.setQueue([item('a'), item('b')], { play: false });
    const got = collect(p, NAMES.TRACK_CHANGED);

    await p.playIndex(0); // already current
    assert.equal(got.length, 0);
    await p.playIndex(1);
    assert.equal(got.length, 1);
    assert.equal(got[0].index, 1);
    assert.equal(got[0].track.id, 'b');
    assert.equal(got[0].previous.id, 'a');

    await p.pause();
    await p.stop();
    assert.equal(got.length, 1);

    p.setMode('repeat-one');
    await p.playIndex(1);
    pcm.emit('ended'); // auto-advance replays the same item
    await wait(20);
    assert.equal(got.length, 1, 'repeat-one restart is not a track change');

    p.setMode('repeat-all');
    pcm.emit('ended'); // auto-advance to the next item (wraps to index 0)
    await wait(20);
    assert.equal(got.length, 2);
    assert.equal(got[1].index, 0);
    assert.equal(got[1].track.id, 'a');
    assert.equal(got[1].previous.id, 'b');
  });
});

test('Hub republishes Player track-changed on the bus', async (t) => {
  const hub = makeHub();
  t.after(() => hub.dispose());
  assert.equal(typeof hub.publish, 'function', 'Hub#publish is missing');
  const got = collect(hub, NAMES.TRACK_CHANGED);
  hub.player.setQueue([item('a')], { play: false });
  assert.equal(got.length, 1);
  assert.equal(got[0].track.id, 'a');
  assert.equal(got[0].index, 0);
  assert.equal(typeof got[0].at, 'number');
});
