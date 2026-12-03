// S04 T1: scene and schedule actions maPlay / maTransport / maVolume (design §3, §8.7) and the 1000-step bound (carry-over).
//
// Validation levels (as in S03): shape at save time (400 from POST /api/scenes, /api/schedules), device existence at run time
// (404 from #unitFor, before any step runs), run-time MA failures never abort a scene (they become a bus `device-error`
// with source 'ma').
//
// Settled here (the backend must match):
//  - maVolume.value and maTransport.seconds must be JSON numbers (strings are 400); NaN/Infinity (only reachable through
//    hub.runActions) are 400 too.
//  - maPlay: {uri, enqueue?: bool, radioMode?: bool, device?}; null or non-boolean flags are 400. enqueue -> option 'add', else 'replace'.
//  - The total-step budget counts every visited step including each `scene` step itself and everything nested; exactly 1000 is
//    allowed, 1001 is a 400 whose message contains "more than 1000 steps". The scene being run is not counted as a step.
//  - Failed run-time MA steps publish device-error {source:'ma', message, deviceId} (deviceId = the unit the step targeted).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hub } from '../src/hub.js';
import { bootMa, until, wait, assertHttp, DEFAULT_SIM_UUID } from './helpers/ma-env.js';

const PID = DEFAULT_SIM_UUID;
const TRACK = 'spotify://track/sp-1';
const long = `spotify://track/${'x'.repeat(985)}`; // 1001 chars
assert.equal(long.length, 1001);
const exactly1000 = `spotify://track/${'x'.repeat(984)}`;
assert.equal(exactly1000.length, 1000);

const GOOD = [
  { type: 'maPlay', uri: TRACK }, { type: 'maPlay', uri: TRACK, enqueue: true }, { type: 'maPlay', uri: TRACK, radioMode: true },
  { type: 'maPlay', uri: TRACK, enqueue: false, radioMode: false, device: 'main' }, { type: 'maPlay', uri: exactly1000 },
  { type: 'maPlay', uri: 'a.b+c-d_1://x' },
  ...['play', 'pause', 'toggle', 'stop', 'next', 'prev'].map((action) => ({ type: 'maTransport', action })),
  { type: 'maTransport', action: 'seek', seconds: 0 }, { type: 'maTransport', action: 'seek', seconds: 86400 }, { type: 'maTransport', action: 'seek', seconds: 12.5, device: 'main' },
  { type: 'maVolume', value: 0 }, { type: 'maVolume', value: 100 }, { type: 'maVolume', value: 40.5, device: 'main' },
];
const BAD = [
  // maPlay
  [{ type: 'maPlay' }, 'missing uri'], [{ type: 'maPlay', uri: '' }, 'empty uri'], [{ type: 'maPlay', uri: 5 }, 'number uri'], [{ type: 'maPlay', uri: null }, 'null uri'],
  [{ type: 'maPlay', uri: ['spotify://track/a'] }, 'array uri'], [{ type: 'maPlay', uri: 'nope' }, 'no scheme'], [{ type: 'maPlay', uri: 'spotify:track:a' }, 'single colon'],
  [{ type: 'maPlay', uri: 'spotify://a b' }, 'space'], [{ type: 'maPlay', uri: 'spotify://a\nb' }, 'newline'], [{ type: 'maPlay', uri: 'Spotify://a' }, 'upper-case scheme'],
  [{ type: 'maPlay', uri: '://x' }, 'empty scheme'], [{ type: 'maPlay', uri: 'spotify://' }, 'empty rest'], [{ type: 'maPlay', uri: long }, '1001 chars'],
  [{ type: 'maPlay', uri: TRACK, enqueue: 'yes' }, 'enqueue string'], [{ type: 'maPlay', uri: TRACK, enqueue: 1 }, 'enqueue 1'], [{ type: 'maPlay', uri: TRACK, enqueue: null }, 'enqueue null'],
  [{ type: 'maPlay', uri: TRACK, radioMode: 'true' }, 'radioMode string'], [{ type: 'maPlay', uri: TRACK, radioMode: 0 }, 'radioMode 0'],
  // maTransport
  [{ type: 'maTransport' }, 'no action'], [{ type: 'maTransport', action: 'rewind' }, 'unknown action'], [{ type: 'maTransport', action: 5 }, 'numeric action'],
  [{ type: 'maTransport', action: null }, 'null action'], [{ type: 'maTransport', action: 'PLAY' }, 'upper-case action'],
  [{ type: 'maTransport', action: 'seek' }, 'seek without seconds'], [{ type: 'maTransport', action: 'seek', seconds: -1 }, 'negative seconds'],
  [{ type: 'maTransport', action: 'seek', seconds: 86401 }, 'seconds over a day'], [{ type: 'maTransport', action: 'seek', seconds: '10' }, 'string seconds'],
  [{ type: 'maTransport', action: 'seek', seconds: null }, 'null seconds'], [{ type: 'maTransport', action: 'seek', seconds: true }, 'boolean seconds'],
  [{ type: 'maTransport', action: 'pause', seconds: 5 }, 'seconds on a non-seek action'], [{ type: 'maTransport', action: 'next', seconds: 0 }, 'seconds 0 on next'],
  // maVolume
  [{ type: 'maVolume' }, 'no value'], [{ type: 'maVolume', value: -1 }, 'negative'], [{ type: 'maVolume', value: 101 }, 'over 100'], [{ type: 'maVolume', value: '50' }, 'string'],
  [{ type: 'maVolume', value: null }, 'null'], [{ type: 'maVolume', value: true }, 'boolean'], [{ type: 'maVolume', value: [5] }, 'array'], [{ type: 'maVolume', value: {} }, 'object'],
];
const NUMERIC_BAD = [
  [{ type: 'maVolume', value: NaN }, 'NaN volume'], [{ type: 'maVolume', value: Infinity }, 'Infinity volume'], [{ type: 'maVolume', value: -Infinity }, '-Infinity volume'],
  [{ type: 'maTransport', action: 'seek', seconds: NaN }, 'NaN seconds'], [{ type: 'maTransport', action: 'seek', seconds: Infinity }, 'Infinity seconds'],
];

const status = (e) => e?.status;

test('S04 Hub.ACTION_TYPES includes maPlay, maTransport and maVolume', () => {
  for (const t of ['maPlay', 'maTransport', 'maVolume']) assert.ok(Hub.ACTION_TYPES.has(t), `${t} missing from Hub.ACTION_TYPES`);
  assert.equal(Hub.MAX_SCENE_STEPS, 1000);
});

test('S04 save-time: bad maPlay/maTransport/maVolume steps are 400 in scenes and schedules; good ones save; an unknown device saves', async (t) => {
  const env = await bootMa(t);
  // A new store carries default scenes and a schedule; a rejected save must leave them exactly as they were.
  const scenesBefore = structuredClone(env.hub.store.data.scenes);
  const schedulesBefore = structuredClone(env.hub.store.data.schedules);
  for (const [step, what] of BAD) {
    const sc = await env.api('POST', '/api/scenes', { id: 'x', name: 'X', actions: [{ type: 'power', on: true }, step] });
    assertHttp(sc, 400, 'BAD_REQUEST', `scene: ${what}`);
    const sch = await env.api('POST', '/api/schedules', { id: 'y', name: 'Y', enabled: true, time: '07:00', days: [], actions: [step] });
    assertHttp(sch, 400, 'BAD_REQUEST', `schedule: ${what}`);
  }
  assert.deepEqual(env.hub.store.data.scenes, scenesBefore, 'a rejected save stores nothing');
  assert.deepEqual(env.hub.store.data.schedules, schedulesBefore);
  const saved = await env.api('POST', '/api/scenes', { id: 'good', name: 'Good', actions: GOOD });
  assert.equal(saved.status, 200, `${JSON.stringify(saved.body)} (GOOD has ${GOOD.length} steps, limit 50)`);
  const ghost = await env.api('POST', '/api/scenes', { id: 'ghost', name: 'Ghost', actions: [{ type: 'maVolume', value: 10, device: 'no-such-unit' }] });
  assertHttp(ghost, 200, null, 'device existence is a run-time check');
  // updating with a bad step is rejected too, and the stored scene is intact
  const upd = await env.api('PUT', '/api/scenes/good', { actions: [{ type: 'maVolume', value: 500 }] });
  assertHttp(upd, 400, 'BAD_REQUEST', 'update');
  assert.equal(env.hub.store.data.scenes.find((s) => s.id === 'good').actions.length, GOOD.length);
});

test('S04 run-time: the same table is 400 from POST /api/actions and from hub.runActions (incl. NaN/Infinity); nothing runs', async (t) => {
  const env = await bootMa(t);
  const n = env.mock.commands('').length;
  for (const [step, what] of BAD) {
    const r = await env.api('POST', '/api/actions', { actions: [{ type: 'power', on: true }, { type: 'effect', n: 4 }, step] });
    assertHttp(r, 400, 'BAD_REQUEST', `actions: ${what}`);
  }
  for (const [step, what] of [...BAD, ...NUMERIC_BAD]) {
    await assert.rejects(() => env.hub.runActions([{ type: 'power', on: true }, step]), (e) => { assert.equal(status(e), 400, `${what}: ${e.message}`); return true; }, what);
  }
  await wait(150);
  assert.deepEqual(env.sim.device.commands, [], 'no light command was sent before a bad step was found');
  assert.equal(env.mock.commands('').length, n, 'nothing reached MA');
  assert.deepEqual(env.calls(0, { mutating: true }), []);
  // The table is not vacuous: every valid shape is accepted at run time (a MA-side failure of a valid step is not a 400).
  for (const step of GOOD) {
    const r = await env.api('POST', '/api/actions', { actions: [step] });
    assertHttp(r, 200, null, `valid ${JSON.stringify(step).slice(0, 80)}`);
  }
});

test('S04 unknown device is a run-time 404 before any step runs (also when nested)', async (t) => {
  const env = await bootMa(t);
  for (const step of [{ type: 'maVolume', value: 10, device: 'nope' }, { type: 'maPlay', uri: TRACK, device: 'nope' }, { type: 'maTransport', action: 'pause', device: 'nope' }]) {
    const r = await env.api('POST', '/api/actions', { actions: [{ type: 'power', on: true }, step] });
    assertHttp(r, 404, 'NOT_FOUND', step.type);
  }
  env.hub.store.data.scenes.push({ id: 'inner', name: 'Inner', actions: [{ type: 'maVolume', value: 5, device: 'nope' }] });
  await env.ok('POST', '/api/scenes', { id: 'outer', name: 'Outer', actions: [{ type: 'power', on: true }, { type: 'scene', id: 'inner' }] });
  assertHttp(await env.api('POST', '/api/scenes/outer/run'), 404, 'NOT_FOUND', 'nested unknown device');
  // a nested bad shape (stored by hand, as an old file could hold) is a 400 and runs nothing either
  env.hub.store.data.scenes.push({ id: 'badinner', name: 'Bad', actions: [{ type: 'maPlay', uri: 'nope' }] });
  await env.ok('POST', '/api/scenes', { id: 'outer2', name: 'Outer2', actions: [{ type: 'power', on: true }, { type: 'scene', id: 'badinner' }] });
  assertHttp(await env.api('POST', '/api/scenes/outer2/run'), 400, 'BAD_REQUEST', 'nested bad shape');
  await wait(150);
  assert.deepEqual(env.sim.device.commands, []);
  assert.equal(env.mock.commands('players/cmd/').length + env.mock.commands('player_queues/').length, 0);
});

// ===================================================================================== running

test('S04 a scene runs maPlay, maVolume and maTransport in order against MA; maPlay switches the unit (Lumitunes stops first)', async (t) => {
  const env = await bootMa(t, { library: 1 });
  const { mock, sim } = env;
  await env.ok('POST', '/api/player/queue', { library: true });
  await until(() => sim.renderer.state === 'PLAYING', 4000, 'Lumitunes playing');
  const before = env.soap.length;
  await env.ok('POST', '/api/scenes', {
    id: 'wake', name: 'Wake', actions: [
      { type: 'power', on: true }, { type: 'maPlay', uri: 'spotify://playlist/spl-1' }, { type: 'maVolume', value: 35 },
      { type: 'maTransport', action: 'seek', seconds: 30 }, { type: 'maTransport', action: 'next' }, { type: 'maPlay', uri: 'apple_music://track/am-1', enqueue: true },
      { type: 'maPlay', uri: 'apple_music://track/am-2', radioMode: true }, { type: 'maTransport', action: 'pause' },
    ],
  });
  await env.ok('POST', '/api/scenes/wake/run');
  assert.deepEqual(sim.device.commands.slice(-1), ['FFAA MODE START BB']);
  const order = mock.commands('').filter((c) => /^(player_queues\/(play_media|seek)|players\/cmd\/(volume_set|next|pause))$/.test(c.command));
  assert.deepEqual(order.map((c) => c.command), [
    'player_queues/play_media', 'players/cmd/volume_set', 'player_queues/seek', 'players/cmd/next', 'player_queues/play_media', 'player_queues/play_media', 'players/cmd/pause',
  ]);
  assert.deepEqual(order[0].args, { queue_id: PID, media: 'spotify://playlist/spl-1', option: 'replace', radio_mode: false });
  assert.deepEqual(order[1].args, { player_id: PID, volume_level: 35 });
  assert.deepEqual(order[2].args, { queue_id: PID, position: 30 });
  assert.deepEqual(order[4].args, { queue_id: PID, media: 'apple_music://track/am-1', option: 'add', radio_mode: false });
  assert.deepEqual(order[5].args, { queue_id: PID, media: 'apple_music://track/am-2', option: 'replace', radio_mode: true });
  const stop = env.soap.slice(before).find((x) => x.action === 'Stop');
  assert.ok(stop && stop.t <= order[0].t, 'the Lumitunes renderer was stopped before MA was told to play');
  const s = await env.waitState((x) => x.player.source === 'music-assistant', 3000, 'unit on MA');
  assert.equal(s.devices[0].source, 'music-assistant');
  assert.deepEqual(env.calls(before, { mutating: true }), ['Stop'], 'the scene sent the renderer only the release Stop');
});

test('S04 a maPlay uri travels as one argument, unmodified', async (t) => {
  const env = await bootMa(t);
  const uri = 'spotify://track/x"y\\z,{}[]';
  await env.hub.runActions([{ type: 'maPlay', uri }]);
  assert.equal(env.mock.commands('player_queues/play_media').at(-1).args.media, uri);
});

test('S04 a failing run-time MA step does not abort the scene: device-error source ma, lights keep going; MA down likewise', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  // MA answers with an error (valid shape, unknown media)
  await env.ok('POST', '/api/actions', { actions: [{ type: 'maPlay', uri: 'spotify://track/does-not-exist' }, { type: 'power', on: true }, { type: 'effect', n: 3 }] });
  await until(() => env.sim.device.commands.includes('FFAA MODE CHOICE 03 BB'), 3000, 'lights after a failed MA step');
  let errs = env.busOf('device-error').filter((e) => e.source === 'ma');
  assert.ok(errs.length >= 1, `device-error with source ma, got ${JSON.stringify(env.busOf('device-error'))}`);
  assert.equal(typeof errs[0].message, 'string');
  assert.equal(errs[0].deviceId, 'main');

  // MA is gone
  env.sim.device.commands.length = 0;
  await mock.stop();
  await env.waitState((s) => s.ma.status.state !== 'connected', 4000, 'MA down');
  const n = env.callCount;
  const sourceBefore = env.hub.store.data.ma.sources.main ?? 'lumitunes'; // the first block's maPlay reached MA and switched
  const e0 = env.busOf('device-error').filter((e) => e.source === 'ma').length;
  const r = await env.api('POST', '/api/actions', { actions: [
    { type: 'maPlay', uri: TRACK }, { type: 'maVolume', value: 20 }, { type: 'maTransport', action: 'pause' }, { type: 'power', on: true }, { type: 'effect', n: 5 },
  ] });
  assertHttp(r, 200, null, 'the scene completes');
  await until(() => env.sim.device.commands.includes('FFAA MODE CHOICE 05 BB'), 3000, 'lights after MA-down steps');
  errs = env.busOf('device-error').filter((e) => e.source === 'ma');
  assert.ok(errs.length - e0 >= 3, `one device-error per failed MA step, got ${errs.length - e0}`);
  assert.deepEqual(env.calls(n, { mutating: true }), [], 'a maPlay that cannot reach MA never stops the Lumitunes side');
  assert.equal(env.hub.store.data.ma.sources.main ?? 'lumitunes', sourceBefore, 'and never flips the source');
});

test('S04 maVolume and maTransport on a unit that is on Lumitunes go to MA and leave the renderer alone', async (t) => {
  const env = await bootMa(t);
  const n = env.callCount;
  await env.hub.runActions([{ type: 'maVolume', value: 22 }, { type: 'maTransport', action: 'play' }]);
  assert.equal(env.mock.commands('players/cmd/volume_set').at(-1).args.volume_level, 22);
  assert.equal(env.mock.commands('players/cmd/play').length, 1);
  assert.deepEqual(env.calls(n), []);
});

test('S04 schedules run MA steps through the same path; a failing schedule is reported on the active player', async (t) => {
  const env = await bootMa(t);
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  await env.ok('POST', '/api/schedules', { id: 'morning', name: 'Morning', enabled: true, time: hhmm, days: [], actions: [{ type: 'maPlay', uri: 'spotify://playlist/spl-1' }, { type: 'maVolume', value: 30 }] });
  env.hub.tickSchedules(now);
  await until(() => env.mock.commands('players/cmd/volume_set').length === 1, 3000, 'schedule ran');
  assert.equal(env.mock.commands('player_queues/play_media').at(-1).args.media, 'spotify://playlist/spl-1');
  await env.waitState((s) => s.player.source === 'music-assistant', 3000, 'schedule switched the unit');
});

// ===================================================================================== total-step bound

const wait0 = { type: 'wait', seconds: 0 };
const refs = (id, k) => Array.from({ length: k }, () => ({ type: 'scene', id }));

async function stepFixtures(env) {
  await env.ok('POST', '/api/scenes', { id: 'x49', name: 'X49', actions: Array.from({ length: 49 }, () => wait0) });
  await env.ok('POST', '/api/scenes', { id: 'y1000', name: 'Y1000', actions: refs('x49', 20) }); // 20 + 20 * 49 = 1000 steps
  await env.ok('POST', '/api/scenes', { id: 'y1001', name: 'Y1001', actions: [...refs('x49', 20), wait0] }); // 1001
  await env.ok('POST', '/api/scenes', { id: 'e0', name: 'E0', actions: [wait0] });
  for (let k = 1; k <= 5; k++) await env.ok('POST', '/api/scenes', { id: `e${k}`, name: `E${k}`, actions: refs(`e${k - 1}`, 4) }); // T(e0)=1, T(ek)=4+4*T(e(k-1)): 8, 36, 148, 596, 2388 under e5
}

test('S04 total-step bound: exactly 1000 steps run; 1001 is a 400 "more than 1000 steps" and nothing runs (scene runs and /api/actions)', async (t) => {
  const env = await bootMa(t);
  await stepFixtures(env);
  const t0 = Date.now();
  await env.ok('POST', '/api/scenes/y1000/run');
  assert.ok(Date.now() - t0 < 8000, 'a 1000-step scene is fine');

  const r = await env.api('POST', '/api/scenes/y1001/run');
  assertHttp(r, 400, 'BAD_REQUEST', '1001 steps');
  assert.match(r.body.error, /more than 1000 steps/);
  const viaActions = await env.api('POST', '/api/actions', { actions: [{ type: 'power', on: true }, { type: 'scene', id: 'y1001' }] });
  assertHttp(viaActions, 400, 'BAD_REQUEST', 'via /api/actions');
  assert.match(viaActions.body.error, /more than 1000 steps/);
  await wait(100);
  assert.deepEqual(env.sim.device.commands, [], 'validation failed before the power step ran');
});

test('S04 total-step bound: an exponentially nested scene (4 per level, 5 deep) is rejected whole; saving it is allowed', async (t) => {
  const env = await bootMa(t);
  await stepFixtures(env);
  const t0 = Date.now();
  const r = await env.api('POST', '/api/actions', { actions: [{ type: 'power', on: true }, { type: 'scene', id: 'e5' }] });
  assertHttp(r, 400, 'BAD_REQUEST', 'exponential');
  assert.match(r.body.error, /more than 1000 steps/);
  assert.ok(Date.now() - t0 < 3000, 'rejected up front, not after running');
  assert.deepEqual(env.sim.device.commands, []);
  // e4 alone is 596 steps (T(e0)=1, T(ek)=4+4*T(e(k-1))): allowed
  assert.equal((await env.api('POST', '/api/scenes/e4/run')).status, 200);
});

test('S04 total-step bound: a schedule whose scene is too big reports the error on the player and runs nothing', async (t) => {
  const env = await bootMa(t);
  await stepFixtures(env);
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  await env.ok('POST', '/api/schedules', { id: 'big', name: 'Big', enabled: true, time: hhmm, days: [], actions: [{ type: 'power', on: true }, { type: 'scene', id: 'y1001' }] });
  env.hub.tickSchedules(now);
  const s = await env.waitState((x) => /more than 1000 steps/.test(String(x.player.lastError)), 3000, 'schedule error shown');
  assert.match(s.player.lastError, /Schedule "Big"/);
  assert.deepEqual(env.sim.device.commands, []);
});

test('S04 a scene that refers to itself is still skipped (cycle), not counted forever', async (t) => {
  const env = await bootMa(t);
  await env.ok('POST', '/api/scenes', { id: 'loop', name: 'Loop', actions: [{ type: 'power', on: true }, { type: 'scene', id: 'loop' }] });
  const r = await env.api('POST', '/api/scenes/loop/run');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(() => env.sim.device.commands.length === 1, 3000, 'power once');
});
