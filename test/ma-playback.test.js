// S04 T1: Music Assistant playback and output ownership (design §1-§3, §8.1-8.6, 8.8, 8.9).
// Integration: Lumitunes server + LiteTunes simulator + sim/ma-mock.js, all on ephemeral ports.
//
// The mock never touches the simulator's renderer, so every entry in sim.renderer.calls came from Lumitunes.
// The ownership proof: with source = Music Assistant, Lumitunes sends the renderer no SetAVTransportURI, Play,
// Pause, Seek, SetVolume or Stop, while MA's own events still update state.
//
// Ambiguities settled here (the backend must match; see the T1 report):
//  - GET /api/state: state.player.source is the DEFAULT unit's effective source; state.player.output.kind is 'ma' in MA mode.
//  - Queue items from MA: {source:'ma', id: queue_item_id, uri, title, artist, album, duration, art, provider, mediaType}.
//  - `play {index}` in MA mode proxies to player_queues/play_index; `queue` and `url` are 409 MA_SOURCE_ACTIVE (or MA_USE_MA_PLAY).
//  - PUT /api/ma/source/:device -> {source, warnings:[]}; MA_STOP_FAILED when MA could not be stopped on the way back.
//  - `queue_id` is the MA player id in the mock (active_source null).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../src/player.js';
import { describe } from '../src/upnp/ssdp.js';
import { startSimulator } from '../sim/simulator.js';
import { bootMa, until, wait, assertHttp, MUTATING, DEFAULT_SIM_UUID, maPlayer, TOKEN } from './helpers/ma-env.js';

const PID = DEFAULT_SIM_UUID;
const PLAYLIST = 'spotify://playlist/spl-1'; // Blue in Green (337 s), Take Five (324 s)
const ONE = { source: 'library', id: 'x', title: 'X', artist: 'A', album: 'B', duration: 10 };

const maModule = await import('../src/ma/player.js').catch((e) => ({ loadError: e }));
function maMod() {
  assert.ok(!maModule.loadError, `src/ma/player.js failed to load: ${maModule.loadError?.message}`);
  return maModule;
}

const rejects409 = (fn, msg) => assert.rejects(async () => fn(), (e) => {
  assert.equal(e.status, 409, `${msg}: status`);
  assert.match(String(e.code), /^MA_[A-Z_]+$/, `${msg}: code`);
  return true;
}, msg);

// ===================================================================================== Player passive (unit)

async function passivePlayer(t) {
  const sim = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  const desc = await describe(sim.location);
  const p = new Player({ resolveTrack: (x) => ({ ...x, url: 'http://127.0.0.1:1/x.mp3' }), pcm: null });
  t.after(async () => { p.dispose(); await sim.close(); });
  await p.setOutput(desc);
  return { sim, p, desc, calls: (from = 0) => sim.renderer.calls.slice(from).map((c) => c.action) };
}

test('S04 Player.setPassive: every renderer-touching method throws 409 MA_SOURCE_ACTIVE and sends nothing; stop() is a no-op', async (t) => {
  const { p, sim, calls } = await passivePlayer(t);
  assert.equal(typeof p.setPassive, 'function', 'Player#setPassive is missing');
  p.setQueue([ONE, { ...ONE, id: 'y' }], { play: false });
  const n = sim.renderer.calls.length;
  p.setPassive(true);
  for (const [name, fn] of [
    ['play', () => p.play()], ['resume', () => p.resume()], ['pause', () => p.pause()], ['playIndex', () => p.playIndex(0)],
    ['seek', () => p.seek(3)], ['setVolume', () => p.setVolume(10)], ['setQueue(play)', () => p.setQueue([ONE])], ['toggle', () => p.toggle()],
    ['next', () => p.next()], ['prev', () => p.prev()],
  ]) await rejects409(fn, `passive ${name}`);
  await p.stop(); // must resolve, and must not reach the renderer
  assert.deepEqual(calls(n), [], 'a passive Player sends the renderer nothing, not even Stop');
  const snap = p.snapshot();
  assert.equal(snap.source, 'lumitunes');
  assert.equal(snap.provider, null);
  p.setPassive(false);
  await p.pause();
  assert.deepEqual(calls(n), ['Pause'], 'un-passive: it drives the renderer again');
});

test('S04 Player.releaseRenderer: exactly one Stop, status stopped, queue kept, then passive', async (t) => {
  const { p, calls } = await passivePlayer(t);
  assert.equal(typeof p.releaseRenderer, 'function', 'Player#releaseRenderer is missing');
  p.setQueue([ONE, { ...ONE, id: 'y' }], { play: false });
  await p.playIndex(1);
  assert.equal(p.status, 'playing');
  const n = calls().length;
  await p.releaseRenderer();
  assert.deepEqual(calls(n).filter((a) => MUTATING.includes(a)), ['Stop']);
  assert.equal(p.status, 'stopped');
  assert.equal(p.queue.length, 2, 'queue kept');
  assert.equal(p.index, 1);
  await rejects409(() => p.play(), 'passive after release');
});

test('S04 Player.releaseRenderer during an in-flight playIndex: the release Stop is the last renderer call, no SetAVTransportURI/Play after it', async (t) => {
  const { p, calls } = await passivePlayer(t);
  p.setQueue([ONE, { ...ONE, id: 'y' }], { play: false });
  const n = calls().length;
  const playing = p.playIndex(0); // not awaited: Music Assistant takes the speaker while this is in flight
  await p.releaseRenderer();
  await playing.catch(() => {});
  const after = calls(n).filter((a) => MUTATING.includes(a));
  assert.equal(after.at(-1), 'Stop', `the release Stop must be last, got ${JSON.stringify(after)}`);
  assert.ok(!after.includes('Play'), `no Play may reach the renderer, got ${JSON.stringify(after)}`);
  assert.equal(p.status, 'stopped');
  assert.equal(p.passive, true);
  assert.equal(p.lastError, null, 'a handover is not an error');
});

test('S04 a passive Player does not poll the renderer and setOutput skips the old-renderer Stop', async (t) => {
  const { p, sim, desc, calls } = await passivePlayer(t);
  p.setQueue([ONE], { play: false });
  await p.playIndex(0);
  p.setPassive(true);
  const n = sim.renderer.calls.length;
  await wait(1400); // more than one 1 s poll period
  assert.deepEqual(calls(n), [], 'no poll while passive');
  await p.setOutput(desc); // status was playing: a normal Player would Stop the old renderer first
  assert.deepEqual(calls(n).filter((a) => MUTATING.includes(a)), [], 'setOutput on a passive Player sends no mutating call');
});

// ===================================================================================== MaPlayer (unit, fake ma)

function fakeMa() {
  const log = [];
  return { log, request: async (cmd, args) => { log.push([cmd, args]); return null; }, playerId: () => 'pid', queueId: () => 'qid' };
}

test('S04 MaPlayer: commands map to the assumed MA names and nothing is updated locally (no faked readback)', async () => {
  const { MaPlayer } = maMod();
  const ma = fakeMa();
  const p = new MaPlayer({ deviceId: 'main', ma });
  const before = JSON.stringify(p.snapshot());
  await p.play(); await p.pause(); await p.stop(); await p.next(); await p.prev();
  await p.seek(12); await p.setVolume(40); await p.playIndex(2);
  await p.setMode('shuffle'); await p.setMode('once'); await p.setMode('repeat-all'); await p.setMode('repeat-one');
  assert.deepEqual(ma.log.slice(0, 8), [
    ['players/cmd/play', { player_id: 'pid' }], ['players/cmd/pause', { player_id: 'pid' }], ['players/cmd/stop', { player_id: 'pid' }],
    ['players/cmd/next', { player_id: 'pid' }], ['players/cmd/previous', { player_id: 'pid' }],
    ['player_queues/seek', { queue_id: 'qid', position: 12 }], ['players/cmd/volume_set', { player_id: 'pid', volume_level: 40 }],
    ['player_queues/play_index', { queue_id: 'qid', index: 2 }],
  ]);
  const modes = ma.log.slice(8);
  assert.deepEqual(modes.filter(([c]) => c === 'player_queues/shuffle').map(([, a]) => a.shuffle_enabled), [true, false, false, false]);
  assert.deepEqual(modes.filter(([c]) => c === 'player_queues/repeat').map(([, a]) => a.repeat_mode), ['off', 'all', 'one'], 'shuffle leaves repeat alone');
  assert.equal(JSON.stringify(p.snapshot()), before, 'snapshot unchanged: state comes from MA events only');
  const s = p.snapshot();
  assert.equal(s.source, 'music-assistant');
  assert.equal(s.output.kind, 'ma');
  assert.equal(s.status, 'stopped');
  await rejects409(() => p.setQueue([ONE]), 'MaPlayer.setQueue');
  await rejects409(() => p.enqueue([ONE]), 'MaPlayer.enqueue');
  p.dispose?.();
});

// ===================================================================================== A6.2-A6.4 playback through the mock

test('S04 play now/next/add/radio send the right play_media option; state changes only after the MA event', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  await env.setSource('music-assistant');

  // 1. play now. Hold MA's state events: the command goes out and is answered, but Lumitunes must not invent state.
  mock.holdEvents();
  await env.ok('POST', '/api/ma/queue/play', { uri: PLAYLIST, mode: 'now' });
  const cmd = mock.commands('player_queues/play_media').at(-1);
  assert.deepEqual(cmd.args, { queue_id: PID, media: PLAYLIST, option: 'replace', radio_mode: false });
  await wait(250);
  let s = await env.state();
  assert.equal(s.player.status, 'stopped', 'no faked readback: the command alone changes nothing');
  assert.equal(s.player.queue.length, 0);
  assert.equal(s.player.current, null);
  mock.releaseEvents();
  s = await env.waitState((x) => x.player.status === 'playing' && x.player.queue.length === 2, 4000, 'state after the MA events');
  assert.equal(s.player.source, 'music-assistant');
  assert.equal(s.player.output.kind, 'ma');
  assert.equal(s.player.index, 0);
  assert.equal(s.player.current.uri, 'spotify://track/sp-2');
  assert.equal(s.player.current.title, 'Blue in Green');
  assert.equal(s.player.current.artist, 'Miles Davis');
  assert.equal(s.player.current.album, 'Kind of Blue');
  assert.equal(s.player.current.source, 'ma');
  assert.equal(s.player.current.provider, 'spotify');
  assert.equal(s.player.current.mediaType, 'track');
  assert.equal(s.player.current.duration, 337);
  assert.equal(typeof s.player.current.id, 'string', 'id is the queue_item_id');
  assert.deepEqual(s.player.queue.map((q) => q.uri), ['spotify://track/sp-2', 'spotify://track/sp-3']);
  assert.equal(s.player.provider, 'spotify');
  assert.equal(s.player.duration, 337);

  // 2. next, add, radio
  await env.ok('POST', '/api/ma/queue/play', { uri: 'spotify://track/sp-1', mode: 'next' });
  assert.deepEqual(mock.commands('player_queues/play_media').at(-1).args, { queue_id: PID, media: 'spotify://track/sp-1', option: 'next', radio_mode: false });
  await env.ok('POST', '/api/ma/queue/play', { uri: 'apple_music://track/am-1', mode: 'add' });
  assert.deepEqual(mock.commands('player_queues/play_media').at(-1).args, { queue_id: PID, media: 'apple_music://track/am-1', option: 'add', radio_mode: false });
  s = await env.waitState((x) => x.player.queue.length === 4, 4000, 'queue with next and add');
  assert.deepEqual(s.player.queue.map((q) => q.uri), ['spotify://track/sp-2', 'spotify://track/sp-1', 'spotify://track/sp-3', 'apple_music://track/am-1']);
  assert.equal(s.player.index, 0, 'next/add leave the current item alone');

  await env.ok('POST', '/api/ma/queue/play', { uri: 'apple_music://track/am-2', mode: 'now', radio: true });
  assert.deepEqual(mock.commands('player_queues/play_media').at(-1).args, { queue_id: PID, media: 'apple_music://track/am-2', option: 'replace', radio_mode: true });
  s = await env.waitState((x) => x.player.current?.uri === 'apple_music://track/am-2', 4000, 'radio started');
  assert.equal(s.player.current.provider, 'apple_music');
});

test('S04 transport, volume and mode from Lumitunes reach the mock; the effect shows only through MA events', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  await env.setSource('music-assistant');
  await env.playOnMa();
  const last = (prefix) => mock.commands(prefix).at(-1);

  await env.ok('POST', '/api/player/pause');
  assert.deepEqual(last('players/cmd/pause').args, { player_id: PID });
  await env.waitState((s) => s.player.status === 'paused', 3000, 'paused after the event');
  await env.ok('POST', '/api/player/play');
  assert.deepEqual(last('players/cmd/play').args, { player_id: PID });
  await env.waitState((s) => s.player.status === 'playing', 3000, 'playing again');
  await env.ok('POST', '/api/player/toggle'); // playing -> pause
  assert.equal(mock.commands('players/cmd/pause').length, 2, 'toggle while playing pauses');
  await env.waitState((s) => s.player.status === 'paused', 3000, 'toggled to paused');
  await env.ok('POST', '/api/player/toggle');
  assert.equal(mock.commands('players/cmd/play').length, 2, 'toggle while paused plays');
  await env.waitState((s) => s.player.status === 'playing', 3000, 'toggled to playing');

  await env.ok('POST', '/api/player/next');
  assert.deepEqual(last('players/cmd/next').args, { player_id: PID });
  await env.waitState((s) => s.player.index === 1 && s.player.current.uri === 'spotify://track/sp-3', 3000, 'index 1');
  await env.ok('POST', '/api/player/prev');
  assert.deepEqual(last('players/cmd/previous').args, { player_id: PID });
  await env.waitState((s) => s.player.index === 0, 3000, 'back to index 0');
  await env.ok('POST', '/api/player/play', { index: 1 });
  assert.deepEqual(last('player_queues/play_index').args, { queue_id: PID, index: 1 });
  await env.waitState((s) => s.player.index === 1, 3000, 'play_index');

  await env.ok('POST', '/api/player/seek', { seconds: 100 });
  assert.deepEqual(last('player_queues/seek').args, { queue_id: PID, position: 100 });
  await env.waitState((s) => s.player.position >= 100 && s.player.position < 110, 3000, 'seek shows up');

  await env.ok('POST', '/api/player/volume', { volume: 55 });
  assert.deepEqual(last('players/cmd/volume_set').args, { player_id: PID, volume_level: 55 });
  await env.waitState((s) => s.player.volume === 55, 3000, 'volume 55');

  for (const [mode, shuffle, repeat] of [['repeat-all', false, 'all'], ['repeat-one', false, 'one'], ['once', false, 'off'], ['shuffle', true, null]]) {
    await env.ok('POST', '/api/player/mode', { mode });
    const cmds = [...mock.commands('player_queues/shuffle'), ...mock.commands('player_queues/repeat')].sort((a, b) => a.t - b.t);
    assert.equal(mock.commands('player_queues/shuffle').at(-1).args.shuffle_enabled, shuffle, `${mode}: shuffle`);
    if (repeat) assert.equal(mock.commands('player_queues/repeat').at(-1).args.repeat_mode, repeat, `${mode}: repeat`);
    assert.ok(cmds.length > 0);
    await env.waitState((s) => s.player.mode === mode, 3000, `mode ${mode} from the event`);
  }

  await env.ok('DELETE', '/api/player/queue/1');
  await env.waitState((s) => s.player.queue.length === 1, 3000, 'queue item removed');
  assert.equal(mock.commands('player_queues/delete_item').length, 1);
  assert.equal(mock.commands('player_queues/delete_item')[0].args.queue_id, PID);
});

test('S04 two-way sync: what MA itself does ("MA\'s own UI") appears in /api/state', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  await env.setSource('music-assistant');
  await env.playOnMa();

  mock.setPlayerState(PID, { state: 'paused' });
  await env.waitState((s) => s.player.status === 'paused', 3000, 'paused from MA');
  mock.setPlayerState(PID, { volume_level: 71 });
  await env.waitState((s) => s.player.volume === 71, 3000, 'volume from MA');
  mock.setPlayerState(PID, { current_index: 1 });
  let s = await env.waitState((x) => x.player.index === 1, 3000, 'index from MA');
  assert.equal(s.player.current.uri, 'spotify://track/sp-3');
  mock.setPlayerState(PID, { repeat_mode: 'one' });
  await env.waitState((x) => x.player.mode === 'repeat-one', 3000, 'repeat one from MA');
  mock.setPlayerState(PID, { repeat_mode: 'off', shuffle_enabled: true });
  await env.waitState((x) => x.player.mode === 'shuffle', 3000, 'shuffle from MA');
  mock.setPlayerState(PID, { shuffle_enabled: false, repeat_mode: 'all' });
  await env.waitState((x) => x.player.mode === 'repeat-all', 3000, 'repeat all from MA');
  mock.setPlayerState(PID, { elapsed_time: 120 });
  s = await env.waitState((x) => x.player.position === 120, 3000, 'position 120 from MA (paused: not interpolated)');
  mock.setPlayerState(PID, { items: ['apple_music://track/am-2', 'apple_music://track/am-3', 'spotify://track/sp-1'] });
  s = await env.waitState((x) => x.player.queue.length === 3, 3000, 'queue replaced by MA');
  assert.deepEqual(s.player.queue.map((q) => q.title), ['So What', 'Freddie Freeloader', 'Hey Jude']);
  mock.setPlayerState(PID, { state: 'idle' });
  await env.waitState((x) => x.player.status === 'stopped', 3000, 'idle maps to stopped');
});

test('S04 position is interpolated between MA time events, clamped to the duration; queue_time_updated alone does not broadcast', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  await env.setSource('music-assistant');
  await env.playOnMa();
  mock.setPlayerState(PID, { elapsed_time: 335 }); // Blue in Green lasts 337 s
  await env.waitState((s) => s.player.position >= 335, 3000, 'elapsed 335');
  const s = await until(async () => { const x = await env.state(); return x.player.position === 337 ? x : null; }, 4000, 'position clamped to the duration (337) while playing');
  await wait(400);
  assert.equal((await env.state()).player.position, 337, 'never beyond the duration');
  assert.equal(s.player.duration, 337);

  mock.setPlayerState(PID, { elapsed_time: 10 });
  await env.waitState((x) => x.player.position >= 10 && x.player.position < 20, 3000, 'back to 10');
  await wait(100);
  const frames = env.busOf('state-changed').length;
  mock.advance(5); // queue_time_updated only: same item, same status
  await wait(250);
  assert.equal(env.busOf('state-changed').length, frames, 'queue_time_updated does not emit change');
  assert.ok((await env.state()).player.position >= 15, 'but the position moved');
});

test('S04 track-changed: once per item change with source music-assistant, and state-changed follows', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  await env.setSource('music-assistant');
  const from = env.events.length;
  await env.playOnMa();
  await wait(150);
  const tc = () => env.events.slice(from).filter((e) => e.type === 'track-changed').map((e) => e.payload);
  assert.equal(tc().length, 1, 'one event for the first item');
  const a = tc()[0];
  assert.equal(a.source, 'music-assistant');
  assert.equal(a.deviceId, 'main');
  assert.equal(a.index, 0);
  assert.equal(a.previous, null);
  assert.equal(a.track.uri, 'spotify://track/sp-2');
  assert.equal(typeof a.at, 'number');
  assert.ok(['playing', 'stopped', 'loading'].includes(a.status));

  // The bus must not repeat it for things that are not an item change.
  mock.setPlayerState(PID, { state: 'paused' });
  mock.setPlayerState(PID, { volume_level: 20 });
  mock.setPlayerState(PID, { elapsed_time: 50 });
  await env.ok('POST', '/api/ma/queue/play', { uri: 'spotify://track/sp-1', mode: 'add' }); // queue_items_updated refetch
  await wait(250);
  assert.equal(tc().length, 1, 'pause, volume, time and a queue refetch are not item changes');

  mock.setPlayerState(PID, { state: 'playing' });
  mock.advance(340); // Blue in Green ends -> Take Five
  await until(() => tc().length === 2, 3000, 'second track-changed');
  const b = tc()[1];
  assert.equal(b.index, 1);
  assert.equal(b.track.uri, 'spotify://track/sp-3');
  assert.equal(b.previous.uri, 'spotify://track/sp-2');
  assert.equal(b.source, 'music-assistant');
  await wait(150);
  assert.equal(tc().length, 2, 'exactly once');
  // state-changed follows each track-changed and already carries the new current item.
  const log = env.events.slice(from);
  const iB = log.findIndex((e) => e.type === 'track-changed' && e.payload.index === 1);
  const after = log.slice(iB + 1).find((e) => e.type === 'state-changed' && e.payload.state.player.current?.uri === 'spotify://track/sp-3');
  assert.ok(after, 'a state-changed with the new current item follows track-changed');
});

test('S04 a drop shows stopped + lastError with the queue kept; the reconnect resyncs from get_active_queue', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  await env.setSource('music-assistant');
  await env.playOnMa();
  const resyncs = mock.commands('player_queues/get_active_queue').length;
  mock.dropAll();
  const s = await env.waitState((x) => x.ma.status.state !== 'connected', 4000, 'disconnect seen');
  assert.equal(s.player.status, 'stopped', 'status stopped while MA is unreachable');
  assert.ok(s.player.lastError, 'lastError says why');
  assert.equal(s.player.queue.length, 2, 'queue kept');
  mock.setPlayerState(PID, { volume_level: 66 }); // changes while Lumitunes is disconnected
  await env.waitState((x) => x.ma.status.state === 'connected' && x.player.status === 'playing' && x.player.volume === 66, 8000, 'resync after reconnect');
  assert.ok(mock.commands('player_queues/get_active_queue').length > resyncs, 'a resync (get_active_queue) after the reconnect');
});

// ===================================================================================== A6.5 the ownership proof

test('S04 ownership: with source=MA Lumitunes sends the renderer no SetAVTransportURI/Play/Pause/Seek/SetVolume/Stop', async (t) => {
  const env = await bootMa(t, { library: 2 });
  const { sim, mock } = env;
  // Lumitunes plays first: there is a queue, a PLAYING renderer and a poll loop that would auto-advance.
  await env.ok('POST', '/api/player/queue', { library: true });
  await until(() => sim.renderer.state === 'PLAYING', 4000, 'renderer playing');
  await until(async () => (await env.state()).player.status === 'playing', 4000, 'Lumitunes playing');
  const before = env.callCount;

  const res = await env.setSource('music-assistant');
  assert.equal(res.source, 'music-assistant');
  const switchPoint = env.callCount;
  assert.deepEqual(env.calls(before, { mutating: true }), ['Stop'], 'the switch itself is exactly one Stop');

  await env.ok('POST', '/api/ma/queue/play', { uri: PLAYLIST, mode: 'now' });
  await env.waitState((s) => s.player.status === 'playing', 4000, 'MA playing');
  // Make the renderer look like a track just ended: what makes the Lumitunes poll auto-advance.
  sim.renderer.uri = 'http://127.0.0.1:1/leftover.mp3';
  sim.renderer.state = 'PLAYING';
  await wait(1300); // longer than one 1 s poll period: a leaking poll is certain to see PLAYING
  sim.renderer.state = 'STOPPED';
  await wait(2700); // more than 2.5 poll periods (1 s each): a leaking poll would auto-advance in here

  const attempts = [
    ['POST', '/api/player/queue', { library: true }, [409]], ['POST', '/api/player/queue', { items: [ONE], append: true }, [409]],
    ['POST', '/api/player/url', { url: 'http://127.0.0.1:1/a.mp3' }, [409]],
    ['POST', '/api/player/play', {}, [200]], ['POST', '/api/player/play', { index: 0 }, [200, 409]], ['POST', '/api/player/pause', {}, [200]],
    ['POST', '/api/player/toggle', {}, [200]], ['POST', '/api/player/next', {}, [200]], ['POST', '/api/player/prev', {}, [200]],
    ['POST', '/api/player/seek', { seconds: 5 }, [200]], ['POST', '/api/player/volume', { volume: 20 }, [200]],
    ['POST', '/api/player/mode', { mode: 'shuffle' }, [200]], ['DELETE', '/api/player/queue/1', undefined, [200]], ['POST', '/api/player/stop', {}, [200]],
    ['POST', '/api/actions', { actions: [{ type: 'play', source: 'library' }] }, [200]],
    ['POST', '/api/actions', { actions: [{ type: 'play', source: 'library-shuffle' }, { type: 'volume', value: 25 }, { type: 'pause' }, { type: 'stop' }] }, [200]],
    ['POST', '/api/actions', { actions: [{ type: 'volumeRamp', to: 20, minutes: 0 }] }, [200]],
    ['POST', '/api/outputs/select', { id: sim.uuid }, [200]], ['POST', '/api/outputs/select', { id: 'pcm' }, [409]],
    ['POST', '/api/outputs/manual', { location: sim.location }, [200]],
  ];
  for (const [method, p, body, expected] of attempts) {
    const r = await env.api(method, p, body);
    assert.ok(expected.includes(r.status), `${method} ${p} ${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.body)} (wanted ${expected})`);
    if (r.status === 409) assert.match(String(r.body.code), /^MA_[A-Z_]+$/, `${method} ${p}: 409 code`);
  }
  await wait(300);
  assert.deepEqual(env.calls(switchPoint, { mutating: true }), [], 'after the switch the renderer saw no mutating call');
  // Scene actions go to MA (not to the passive Lumitunes Player): count each one, so a scene that used the wrong player is caught.
  const cnt = (c) => mock.commands(c).length;
  const [pauses, stops, vols] = [cnt('players/cmd/pause'), cnt('players/cmd/stop'), cnt('players/cmd/volume_set')];
  await env.ok('POST', '/api/actions', { actions: [{ type: 'volume', value: 25 }, { type: 'pause' }, { type: 'stop' }] });
  assert.equal(cnt('players/cmd/pause'), pauses + 1, 'scene pause reached MA');
  assert.equal(cnt('players/cmd/stop'), stops + 1, 'scene stop reached MA');
  assert.equal(cnt('players/cmd/volume_set'), vols + 1, 'scene volume reached MA');
  assert.equal(mock.commands('players/cmd/volume_set').at(-1).args.volume_level, 25);
  await env.ok('POST', '/api/actions', { actions: [{ type: 'volumeRamp', to: 20, minutes: 0 }] });
  await until(() => mock.commands('players/cmd/volume_set').at(-1).args.volume_level === 20, 3000, 'ramp reached MA');
  assert.deepEqual(env.calls(switchPoint, { mutating: true }), [], 'scenes left the renderer alone');
  const names = env.calls(switchPoint);
  assert.ok(names.every((n) => !MUTATING.includes(n)), `unexpected renderer calls: ${names.join(',')}`);
  // Not vacuous: the transport and volume went to MA instead.
  for (const c of ['players/cmd/play', 'players/cmd/pause', 'players/cmd/next', 'players/cmd/previous', 'players/cmd/stop', 'players/cmd/volume_set', 'player_queues/seek', 'player_queues/shuffle']) {
    assert.ok(mock.commands(c).length > 0, `MA received ${c}`);
  }
  // MA's own events still update state while Lumitunes is passive.
  mock.setPlayerState(PID, { volume_level: 33 });
  await env.waitState((s) => s.player.volume === 33 && s.player.source === 'music-assistant', 3000, 'MA events still update state');
  assert.deepEqual(env.calls(switchPoint, { mutating: true }), []);
});

test('S04 ownership: Lumitunes playback scenes are skipped on MA (lastError), takeOver switches back first', async (t) => {
  const env = await bootMa(t, { library: 2 });
  await env.setSource('music-assistant');
  const n = env.callCount;
  await env.ok('POST', '/api/actions', { actions: [{ type: 'play', source: 'library' }] });
  const s = await env.waitState((x) => x.player.lastError === 'Lumitunes playback skipped: the speaker is on Music Assistant', 3000, 'skip message');
  assert.equal(s.player.source, 'music-assistant');
  assert.deepEqual(env.calls(n, { mutating: true }), []);
  assert.equal(env.mock.commands('players/cmd/stop').length, 0, 'a skipped play does not touch MA');

  await env.ok('POST', '/api/actions', { actions: [{ type: 'play', source: 'library', takeOver: true }] });
  const s2 = await env.waitState((x) => x.player.source === 'lumitunes' && x.player.status === 'playing', 5000, 'taken over');
  assert.equal(env.mock.commands('players/cmd/stop').length, 1, 'MA is stopped before Lumitunes plays');
  assert.ok(env.calls(n).includes('SetAVTransportURI'));
  assert.equal(s2.devices[0].source, 'lumitunes');
  const bad = await env.api('POST', '/api/scenes', { id: 'bad', name: 'Bad', actions: [{ type: 'play', source: 'library', takeOver: 'yes' }] });
  assertHttp(bad, 400, 'BAD_REQUEST', 'takeOver must be a boolean');
});

test('S04 ownership: a passive Player is also silent when MA is offline at boot (persisted source, no connection)', async (t) => {
  const env = await bootMa(t, { ma: 'offline', mapped: true, sources: { main: 'music-assistant' }, library: 1 });
  const s = await env.state();
  assert.equal(s.player.source, 'music-assistant', 'persisted MA with a mapped player is effective even while offline');
  assert.equal(s.devices[0].source, 'music-assistant');
  assert.equal(s.player.status, 'stopped');
  assert.equal(s.player.lastError, 'Music Assistant is not connected');
  env.sim.renderer.state = 'PLAYING';
  await wait(1300);
  env.sim.renderer.state = 'STOPPED';
  await wait(1300);
  assert.deepEqual(env.calls(0, { mutating: true }), [], 'no mutating renderer call at all since boot');
  for (const [method, p, body] of [['POST', '/api/player/queue', { library: true }], ['POST', '/api/player/url', { url: 'http://127.0.0.1:1/a' }]]) assertHttp(await env.api(method, p, body), 409, /^MA_/, `${p} offline`);
  const pause = await env.api('POST', '/api/player/pause');
  assert.equal(pause.status, 409, 'MA offline: the proxied command fails with MA_NOT_CONNECTED');
  assert.equal(pause.body.code, 'MA_NOT_CONNECTED');
  assert.deepEqual(env.calls(0, { mutating: true }), []);
  // "Use Lumitunes instead": always possible, with a warning.
  const back = await env.api('PUT', '/api/ma/source/main', { source: 'lumitunes' });
  assertHttp(back, 200, null, 'back to Lumitunes while MA is down');
  assert.equal(back.body.source, 'lumitunes');
  assert.ok(back.body.warnings.includes('MA_STOP_FAILED'));
  await env.ok('POST', '/api/player/pause');
  assert.ok(env.calls(0).includes('Pause'), 'Lumitunes drives the renderer again');
});

// ===================================================================================== A6.6 switching

test('S04 switch to MA: the renderer\'s one Stop comes before the persisted flip; queue kept; MA_NOT_CONNECTED / MA_NOT_MAPPED / validation', async (t) => {
  const env = await bootMa(t, { library: 2 });
  const { sim, mock, hub } = env;
  await env.ok('POST', '/api/player/queue', { library: true });
  await until(() => sim.renderer.state === 'PLAYING', 4000, 'renderer playing');
  assert.equal((await env.state()).devices[0].source, 'lumitunes', 'default source');
  assert.equal((await env.state()).ma.mapping[0].source, 'lumitunes');

  const stored = [];
  sim.events.on('soap', (a) => { if (a === 'Stop') stored.push(hub.store.data.ma.sources.main ?? 'lumitunes'); });
  const before = env.callCount;
  const r = await env.api('PUT', '/api/ma/source/main', { source: 'music-assistant' });
  assertHttp(r, 200, null, 'switch');
  assert.deepEqual(r.body, { source: 'music-assistant', warnings: [] });
  assert.deepEqual(stored, ['lumitunes'], 'exactly one Stop, and the source was not yet flipped when it arrived');
  assert.deepEqual(env.calls(before, { mutating: true }), ['Stop']);
  assert.equal(hub.store.data.ma.sources.main, 'music-assistant', 'persisted');
  assert.equal(hub.player.snapshot().status, 'stopped');
  assert.equal(hub.player.snapshot().queue.length, 2, 'the Lumitunes queue is kept');
  const s = await env.state();
  assert.equal(s.player.source, 'music-assistant');
  assert.equal(s.devices[0].source, 'music-assistant');
  assert.equal(s.ma.mapping[0].source, 'music-assistant');
  assert.equal(mock.commands('players/cmd/stop').length, 0, 'MA is not asked to stop when switching to it');
  // switching to the same side again is harmless
  assertHttp(await env.api('PUT', '/api/ma/source/main', { source: 'music-assistant' }), 200, null, 'same source again');
  assert.deepEqual(env.calls(before, { mutating: true }), ['Stop'], 'no second Stop');

  // validation
  assertHttp(await env.api('PUT', '/api/ma/source/main', { source: 'spotify' }), 400, 'MA_BAD_SOURCE');
  assertHttp(await env.api('PUT', '/api/ma/source/main', {}), 400, 'MA_BAD_SOURCE');
  assertHttp(await env.api('PUT', '/api/ma/source/main', null), 400, /./);
  assertHttp(await env.api('PUT', '/api/ma/source/nope', { source: 'lumitunes' }), 404, 'NOT_FOUND');
  assert.equal(hub.store.data.ma.sources.main, 'music-assistant', 'failed requests change nothing');
});

test('S04 switch to MA is refused (409) when MA is not connected or the unit is not mapped, and sends the renderer nothing', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  const n = env.callCount;
  await env.ok('PUT', '/api/ma/mapping/main', { playerId: null });
  await env.waitState((s) => s.ma.mapping[0].playerId === null, 3000, 'unmapped');
  assertHttp(await env.api('PUT', '/api/ma/source/main', { source: 'music-assistant' }), 409, 'MA_NOT_MAPPED');
  await env.ok('PUT', '/api/ma/mapping/main', { playerId: PID });
  await mock.stop();
  await env.waitState((s) => s.ma.status.state !== 'connected', 4000, 'MA down');
  assertHttp(await env.api('PUT', '/api/ma/source/main', { source: 'music-assistant' }), 409, 'MA_NOT_CONNECTED');
  assert.deepEqual(env.calls(n, { mutating: true }), [], 'a refused switch never stops the Lumitunes side');
  assert.equal(env.hub.store.data.ma.sources.main ?? 'lumitunes', 'lumitunes');
  await mock.restart();
  await env.waitState((s) => s.ma.status.state === 'connected', 8000, 'MA back');
  assert.equal((await env.setSource('music-assistant')).source, 'music-assistant', 'works once MA is back');
});

test('S04 switch to Lumitunes: MA is stopped first (players/cmd/stop) and Lumitunes stays passive until it is answered; 3 s bound; MA_STOP_FAILED', async (t) => {
  const env = await bootMa(t, { library: 1 });
  const { mock, sim } = env;
  await env.setSource('music-assistant');
  await env.playOnMa();
  const n = env.callCount;

  mock.holdNext('players/cmd/stop'); // MA never answers
  const t0 = Date.now();
  const pending = env.api('PUT', '/api/ma/source/main', { source: 'lumitunes' });
  await until(() => mock.commands('players/cmd/stop').length === 1, 3000, 'MA asked to stop');
  assert.deepEqual(mock.commands('players/cmd/stop')[0].args, { player_id: PID });
  // While MA has not answered, the Player must still be passive and the source unflipped.
  assertHttp(await env.api('POST', '/api/player/url', { url: 'http://127.0.0.1:1/a.mp3' }), 409, /^MA_/, 'still passive while MA stops');
  assert.equal(env.hub.store.data.ma.sources.main, 'music-assistant', 'not persisted before MA stopped');
  assert.deepEqual(env.calls(n, { mutating: true }), []);
  const r = await pending;
  const took = Date.now() - t0;
  assertHttp(r, 200, null, 'the switch still succeeds');
  assert.equal(r.body.source, 'lumitunes');
  assert.ok(r.body.warnings.includes('MA_STOP_FAILED'), JSON.stringify(r.body));
  assert.ok(took >= 2800, `waited for MA's answer (${took} ms)`);
  assert.ok(took < 6000, `bounded by about 3 s, took ${took} ms`);
  assert.equal(env.hub.store.data.ma.sources.main, 'lumitunes');
  await env.ok('POST', '/api/player/pause');
  assert.ok(env.calls(n).includes('Pause'), 'Lumitunes drives the renderer again');
  assert.equal(sim.renderer.calls.filter((c) => c.action === 'SetAVTransportURI').length, 0, 'sanity: nothing loaded');
});

test('S04 switch to Lumitunes with a healthy MA: stop acknowledged, no warning; Lumitunes plays afterwards', async (t) => {
  const env = await bootMa(t, { library: 2 });
  const { mock } = env;
  await env.setSource('music-assistant');
  await env.playOnMa();
  const r = await env.api('PUT', '/api/ma/source/main', { source: 'lumitunes' });
  assertHttp(r, 200, null, 'back');
  assert.deepEqual(r.body, { source: 'lumitunes', warnings: [] });
  assert.equal(mock.commands('players/cmd/stop').length, 1);
  assert.equal(mock.player(PID).state, 'idle', 'MA is silent');
  const n = env.callCount;
  await env.ok('POST', '/api/player/queue', { library: true });
  await until(() => env.sim.renderer.state === 'PLAYING', 4000, 'Lumitunes plays');
  assert.ok(env.calls(n).includes('SetAVTransportURI'));
  assert.equal((await env.state()).player.source, 'lumitunes');
});

test('S04 concurrent switches are serialized: the renderer Stop and the MA stop never interleave, the last call wins', async (t) => {
  const env = await bootMa(t, { library: 1 });
  const { mock, hub, sim } = env;
  await env.ok('POST', '/api/player/queue', { library: true });
  await until(() => sim.renderer.state === 'PLAYING', 4000, 'renderer playing');
  const a = hub.setSource('main', 'music-assistant');
  const b = hub.setSource('main', 'lumitunes');
  const c = hub.setSource('main', 'music-assistant');
  const results = await Promise.all([a, b, c]);
  assert.equal(results.length, 3);
  assert.equal(hub.store.data.ma.sources.main, 'music-assistant', 'the last call wins');
  const stopTimes = env.soap.filter((x) => x.action === 'Stop').map((x) => x.t);
  assert.ok(stopTimes.length >= 1, 'the renderer was stopped on the way to MA');
  const maStops = mock.commands('players/cmd/stop').map((x) => x.t);
  assert.equal(maStops.length, 1, 'one MA stop (the lumitunes leg)');
  assert.ok(stopTimes[0] <= maStops[0], 'to-MA leg finished before the to-Lumitunes leg began');
  assert.equal((await env.state()).player.source, 'music-assistant');
});

test('S04 MA switched off: the effective source is Lumitunes (stored value kept); back on restores MA', async (t) => {
  const env = await bootMa(t, { library: 1 });
  await env.setSource('music-assistant');
  assert.equal((await env.state()).player.source, 'music-assistant');
  await env.ok('PUT', '/api/ma/settings', { enabled: false });
  const s = await env.waitState((x) => x.player.source === 'lumitunes', 3000, 'effective lumitunes after MA off');
  assert.equal(s.devices[0].source, 'lumitunes');
  assert.equal(s.ma.mapping[0].source, 'lumitunes');
  assert.equal(env.hub.store.data.ma.sources.main, 'music-assistant', 'the stored choice is kept');
  const n = env.callCount;
  await env.ok('POST', '/api/player/pause'); // Lumitunes is not passive any more: never a silent unit
  assert.ok(env.calls(n).includes('Pause'));
  await env.ok('PUT', '/api/ma/settings', { enabled: true });
  await env.waitState((x) => x.ma.status.state === 'connected' && x.player.source === 'music-assistant', 8000, 'MA effective again');
  const m = env.callCount;
  await wait(1300);
  assert.deepEqual(env.calls(m), [], 'passive again: not even a poll');
});

test('S04 selecting a renderer while MA is effective re-evaluates ownership and stays passive; PCM is 409', async (t) => {
  const env = await bootMa(t);
  await env.setSource('music-assistant');
  const n = env.callCount;
  assertHttp(await env.api('POST', '/api/outputs/select', { id: 'pcm' }), 409, 'MA_SOURCE_ACTIVE');
  assert.notEqual((await env.state()).settings.output.kind, 'pcm', 'the saved output was not changed');
  await env.ok('POST', '/api/outputs/select', { id: env.sim.uuid });
  await env.ok('POST', '/api/outputs/manual', { location: env.sim.location });
  assert.deepEqual(env.calls(n, { mutating: true }), []);
  assert.equal((await env.state()).player.source, 'music-assistant');
});

// ===================================================================================== A6.8 store, mapping, secrets

test('S04 sources survive setMapping and are dropped with the unit; ma.sources is persisted', async (t) => {
  const env = await bootMa(t, { extraUnits: [{ id: 'roof', name: 'Roof' }], mapped: true, sources: { main: 'music-assistant', roof: 'music-assistant' } });
  assert.deepEqual(env.hub.store.data.ma.sources, { main: 'music-assistant', roof: 'music-assistant' });
  await env.ok('PUT', '/api/ma/mapping/main', { playerId: PID });
  await env.ok('PUT', '/api/ma/mapping/roof', { playerId: PID });
  assert.equal(env.hub.store.data.ma.sources.main, 'music-assistant', 'setMapping replaces the row, not the source');
  assert.equal(env.hub.store.data.ma.sources.roof, 'music-assistant');
  await env.ok('DELETE', '/api/devices/roof');
  assert.deepEqual(env.hub.store.data.ma.sources, { main: 'music-assistant' }, 'removed with the unit');
  env.hub.store.flush();
  const saved = JSON.parse((await import('node:fs')).readFileSync(`${env.dataDir}/lumitunes.json`, 'utf8'));
  assert.equal(saved.schemaVersion, 3); // S05 bumped the schema (v2 -> v3 profiles migration)
  assert.deepEqual(saved.ma.sources, { main: 'music-assistant' });
});

test('S04 the token never appears in /api/state, error bodies, bus events or logs', async (t) => {
  const logs = [];
  for (const k of ['log', 'error', 'warn']) { const orig = console[k]; console[k] = (...a) => { logs.push(a.map(String).join(' ')); }; t.after(() => { console[k] = orig; }); }
  const env = await bootMa(t, { token: TOKEN, mock: { token: TOKEN, players: [maPlayer({ id: PID, name: 'LiteTunes' })] } });
  await env.setSource('music-assistant');
  await env.playOnMa();
  env.mock.failNext('players/cmd/pause', 9, `token ${TOKEN} rejected`);
  const bad = await env.api('POST', '/api/player/pause');
  assert.ok(bad.status >= 400, JSON.stringify(bad));
  env.mock.failNext('music/search', 9, `bad token ${TOKEN}`);
  await env.api('GET', '/api/ma/search?q=hey');
  await env.state();
  const all = [...env.texts, ...JSON.stringify(env.events.map((e) => e.payload)), ...logs].join('\n');
  assert.equal(all.includes(TOKEN), false, 'the token leaked');
  assert.equal(JSON.stringify(env.hub.state()).includes(TOKEN), false);
});

test('S04 MA runtime commands while MA is down: MA_NOT_CONNECTED, never a hang', async (t) => {
  const env = await bootMa(t);
  await env.setSource('music-assistant');
  await env.mock.stop();
  await env.waitState((s) => s.ma.status.state !== 'connected', 4000, 'MA down');
  const t0 = Date.now();
  const r = await env.api('POST', '/api/player/pause');
  assertHttp(r, 409, 'MA_NOT_CONNECTED');
  assert.ok(Date.now() - t0 < 2000);
});
