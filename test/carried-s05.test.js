// S05 carried items (design docs/sprints/designs/S05.md section 7): the S04 ownership gap, the volumeRamp / MA ramp
// cancel, the volumeRamp binding in both directions, and the sleep fade guard.
// Integration: Lumitunes server + LiteTunes simulator + sim/ma-mock.js, all on ephemeral ports. The mock never touches
// the renderer, so every entry in sim.renderer.calls came from Lumitunes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootMa, until, wait, addTrack, maPlayer, extraSimUuid, DEFAULT_SIM_UUID, assertHttp } from './helpers/ma-env.js';

const MA_VOLUME = 'players/cmd/volume_set';
const MA_ACTIVE_QUEUE = 'player_queues/get_active_queue'; // the first request of a MaPlayer resync
const U2_PLAYER = extraSimUuid(0);
const POLL_PERIOD_MS = 1000; // Player poll interval (src/player.js POLL_MS)

// ===================================================================================== ownership gap (hub level)

test('S05 carried ownership gap: MA made effective while the hub lock is busy stops the Lumitunes player at once; the renderer gets exactly one Stop', async (t) => {
  const env = await bootMa(t, {
    mock: { players: [maPlayer({ id: DEFAULT_SIM_UUID, name: 'LiteTunes' }), maPlayer({ id: U2_PLAYER, name: 'Unit 2', ip: '10.0.0.2' })] },
    extraUnits: [{ id: 'u2', name: 'Unit 2' }],
    library: 1, // one 2 s track: it ends while the hub lock is held, so a passive-too-late Player would advance and drive the renderer
  });
  const { mock } = env;

  // Setup. `main` has MA as its persisted source but no link, so Lumitunes owns the speaker and can play.
  await env.setSource('music-assistant');
  await env.ok('PUT', '/api/ma/mapping/main', { playerId: null });
  await env.waitState((s) => s.player.source === 'lumitunes', 4000, 'main unlinked: Lumitunes owns the speaker');
  assert.equal(env.hub.player.passive, false, 'Lumitunes is not passive before the flip');
  await env.ok('PUT', '/api/ma/mapping/u2', { playerId: U2_PLAYER });

  // While the sim renderer plays under Lumitunes, ...
  await env.ok('POST', '/api/player/queue', { library: true });
  await env.waitState((s) => s.player.status === 'playing', 4000, 'playing on Lumitunes');
  await until(() => env.hub.player.seenPlaying, 3000, 'a poll has seen the track PLAYING');

  // ... a slow setSource holds the hub lock: MA never answers the first resync request of unit u2, so its switch waits its 3 s bound.
  const before = mock.commands(MA_ACTIVE_QUEUE).length;
  mock.holdNext(MA_ACTIVE_QUEUE);
  const u2Switch = env.api('PUT', '/api/ma/source/u2', { source: 'music-assistant' });
  await until(() => mock.commands(MA_ACTIVE_QUEUE).length > before, 3000, 'u2 switch holds the lock');
  let u2Settled = false;
  u2Switch.then(() => { u2Settled = true; });

  // ... flip MA settings so MA becomes effective for `main` (link it to its player).
  const mark = env.callCount;
  await env.ok('PUT', '/api/ma/mapping/main', { playerId: DEFAULT_SIM_UUID });
  assert.equal(env.hub.effectiveSource('main'), 'music-assistant', 'MA is effective for main after the flip');
  assert.equal(env.hub.player.passive, true, 'the Player is passive synchronously, before the lock is free');
  assert.equal(u2Settled, false, 'the hub lock was still busy at the flip');

  const r = await u2Switch;
  assertHttp(r, 200, null, 'the slow u2 switch completes');
  await until(() => env.calls(mark, { mutating: true }).includes('Stop'), 4000, 'the one owed Stop');

  // Advance 2.5 poll periods: a Player that is still driving the renderer would have seen the track end and advanced.
  await wait(2.5 * POLL_PERIOD_MS);
  assert.deepEqual(env.calls(mark, { mutating: true }), ['Stop'], 'after the flip the renderer got exactly one Stop and nothing else');
  const quiet = env.callCount;
  await wait(2.5 * POLL_PERIOD_MS);
  assert.deepEqual(env.calls(quiet), [], 'a released speaker is not polled either');
});

// ===================================================================================== ramp cancel (MA ramp, switch to Lumitunes)

test('S05 carried ramp cancel: switching the unit back to Lumitunes cancels a running MA volumeRamp; no volume_set after the switch over more than one ramp interval', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  await env.setSource('music-assistant');
  await env.ok('POST', '/api/actions', { actions: [{ type: 'volumeRamp', to: 80, minutes: 5 }] }); // 3 s per step
  await until(() => mock.commands(MA_VOLUME).length >= 1, 5000, 'the MA ramp has stepped');
  const ma = env.hub.ma.maPlayer('main');
  assert.ok(ma.ramp, 'the MA ramp is running before the switch');

  const r = await env.api('PUT', '/api/ma/source/main', { source: 'lumitunes' });
  const switchPoint = Date.now();
  assertHttp(r, 200, null, 'switch to Lumitunes');
  assert.deepEqual(r.body.warnings, [], 'MA answered its stop');
  assert.equal(ma.ramp, null, 'the MA ramp is cancelled by the switch');

  const seen = mock.commands(MA_VOLUME).length;
  await wait(3500); // more than one 3 s ramp interval
  const late = mock.commands(MA_VOLUME).filter((c) => c.t > switchPoint);
  assert.deepEqual(late, [], 'no players/cmd/volume_set after the switch point');
  assert.equal(mock.commands(MA_VOLUME).length, seen);
});

// ===================================================================================== volumeRamp binding, both directions

test('S05 carried volumeRamp binding (Lumitunes -> MA): a running Lumitunes ramp is cancelled by the switch to MA and never follows the speaker', async (t) => {
  const env = await bootMa(t, { library: 0 });
  const { mock } = env;
  await env.ok('POST', '/api/actions', { actions: [{ type: 'volumeRamp', to: 80, minutes: 5 }] }); // bound to the Lumitunes Player
  await until(() => env.calls(0).includes('SetVolume'), 5000, 'the Lumitunes ramp has stepped the renderer');
  assert.ok(env.hub.player.ramp, 'the Lumitunes ramp is running before the switch');

  const r = await env.api('PUT', '/api/ma/source/main', { source: 'music-assistant' });
  assertHttp(r, 200, null, 'switch to MA');
  assert.equal(env.hub.player.ramp, null, 'releaseRenderer cancelled the Lumitunes ramp');

  const renderer = env.callCount;
  const maVolumes = mock.commands(MA_VOLUME).length;
  await wait(3500);
  assert.deepEqual(env.calls(renderer), [], 'the renderer sees nothing after the switch (no ramp step, no poll)');
  assert.equal(mock.commands(MA_VOLUME).length, maVolumes, 'the Lumitunes ramp never sent a volume to MA');
});

// ===================================================================================== sleep fade guard

// The sleep timer's fade is armed for `minutes` - fadeMs (fadeMs = min(5 min, minutes/3)). With 10 minutes: the fade fires at
// 400 s and lasts 200 s. Fake timers drive the whole timeline; the HTTP calls to the sim run on real sockets.
const SLEEP_MIN = 10;
const FADE_FIRES_AT_MS = SLEEP_MIN * 60000 - Math.min(5 * 60000, (SLEEP_MIN * 60000) / 3);

async function playingLongTrack(t) {
  const env = await bootMa(t, { ma: 'off' });
  const id = await addTrack(env, 'long', 600);
  await env.ok('POST', '/api/player/queue', { library: true, ids: [id] });
  await env.waitState((s) => s.player.status === 'playing', 4000, 'the long track is playing');
  return env;
}

test('S05 carried sleep fade guard: the fade does nothing when the active player is not playing at fire time', async (t) => {
  const env = await playingLongTrack(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    await env.hub.setSleepTimer(SLEEP_MIN); // armed while playing, so the fade timer exists
    assert.ok(env.hub.sleepTimer?.fadeT, 'the fade timer is armed while playing');
    // Not playing when the fade fires. The status is set directly, not with a pause over HTTP: an HTTP request made inside
    // the mocked-timer window leaves undici's keep-alive timer on the mock clock, and tick() then throws it as an
    // uncaught error. The guard reads only `status`.
    env.hub.activePlayer.status = 'paused';

    t.mock.timers.tick(FADE_FIRES_AT_MS); // the fade fires
    assert.equal(env.hub.activePlayer.ramp, null, 'the guard: no ramp is started on a paused player');
    t.mock.timers.tick(60000); // a ramp would have stepped many times by now
    assert.equal(env.hub.activePlayer.ramp, null);
  } finally {
    env.hub.clearSleepTimer();
    t.mock.timers.reset();
  }
  await wait(300);
  assert.equal(env.calls(0).filter((a) => a === 'SetVolume').length, 0, 'no SetVolume reached the renderer');
});

test('S05 carried sleep fade (control for the guard): the fade runs and steps the renderer when the player is playing at fire time', async (t) => {
  const env = await playingLongTrack(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    await env.hub.setSleepTimer(SLEEP_MIN);
    t.mock.timers.tick(FADE_FIRES_AT_MS);
    assert.ok(env.hub.activePlayer.ramp, 'the fade started while playing');
    t.mock.timers.tick(3000); // one fade step
  } finally {
    env.hub.clearSleepTimer();
    t.mock.timers.reset();
  }
  await until(() => env.calls(0).includes('SetVolume'), 3000, 'the fade reached the renderer');
});
