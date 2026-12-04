// S05 sample packs (design section 9): examples/profiles/*.json through the real HTTP two-step import, the
// Halloween -> Christmas activation on the simulator (the sprint acceptance test), and the commit rules.
// Integration: Lumitunes server + one LiteTunes simulator on ephemeral ports. No Music Assistant.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, assertHttp, relayProp, effectProp, RELAY, EFFECT, drainReporter } from './helpers/profiles.js';
import { until } from './helpers/ma-env.js';

after(drainReporter); // see test/helpers/profiles.js

const PACK_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'profiles');
const readPack = (file) => JSON.parse(fs.readFileSync(path.join(PACK_DIR, file), 'utf8'));
const PACK_FILES = fs.readdirSync(PACK_DIR).filter((f) => f.endsWith('.json')).sort();

/**
 * The props a user would own for both packs. Each role gets a prop of its type, so the step-1 `suggested` finds it.
 * Relays 1-6 and one effect output (the snow projector) on the one unit, `main`.
 */
const OWNED_PROPS = [
  relayProp('fog-machine', 1, { type: 'fogger' }),
  relayProp('skeleton', 2, { type: 'animatronic' }),
  relayProp('spot', 3, { type: 'spotlight' }),
  relayProp('lights', 4, { type: 'string-lights' }), // shared by both packs
  relayProp('xmas-tree', 5, { type: 'other' }),
  relayProp('snowman', 6, { type: 'inflatable' }),
  effectProp('snow-projector', 1, { type: 'projector' }),
];

/** Boot a server with one simulator and the owned props. */
async function setup(t) {
  const env = await boot(t, { units: 1 });
  for (const p of OWNED_PROPS) await env.ok('POST', '/api/props', p);
  return env;
}

/** Step 1, then step 2 with the suggested prop for every role. Returns {plan, out}. */
async function importWithSuggestions(env, file, id) {
  const pack = readPack(file);
  const plan = await env.ok('POST', '/api/profiles/import', { pack });
  const mapping = Object.fromEntries(plan.roles.map((r) => [r.role, r.suggested])); // step 1 returns prop ids
  assert.ok(Object.values(mapping).every(Boolean), `${file}: every role has a suggested prop (${JSON.stringify(mapping)})`);
  const out = await env.ok('POST', '/api/profiles/import/commit', { pack, mapping, id });
  return { pack, plan, mapping, out };
}

// ===================================================================================== import, both packs

test('S05 examples: every sample pack imports through the two-step HTTP import (step 1 lists the roles, step 2 commits with a mapping)', async (t) => {
  const env = await setup(t);
  assert.deepEqual(PACK_FILES, ['christmas.json', 'halloween.json'], 'the two sample packs are present');
  for (const file of PACK_FILES) {
    const pack = readPack(file);
    const plan = await env.ok('POST', '/api/profiles/import', { pack });
    assert.equal(plan.name, pack.name);
    assert.deepEqual(plan.roles.map((r) => r.role).sort(), pack.roles.map((r) => r.role).sort(), `${file}: step 1 lists every role`);
    assert.equal(plan.schedules, pack.schedules.length);
    assert.equal(plan.scenes, pack.scenes.length);
    for (const r of plan.roles) {
      const type = pack.roles.find((x) => x.role === r.role).type;
      assert.ok(r.candidates.length >= 1, `${file}: role ${r.role} has candidates`);
      assert.ok(r.suggested, `${file}: role ${r.role} has a suggested prop`);
      assert.equal(OWNED_PROPS.find((p) => p.id === r.suggested)?.type, type, `${file}: role ${r.role} suggests a prop of its type`);
    }

    const id = pack.name.toLowerCase();
    const { out, mapping } = await importWithSuggestions(env, file, id);
    assert.equal(out.profile.id, id);
    // The hub's save-time action checks accepted the pack (the commit returned 200), and every role became a prop id.
    const actions = out.profile.scenes.flatMap((s) => s.actions);
    assert.ok(actions.length > 0);
    for (const a of actions) {
      if (a.type !== 'prop') continue;
      assert.equal(Object.hasOwn(a, 'role'), false, 'no role left in a committed prop action');
      assert.ok(Object.values(mapping).includes(a.prop), `prop ${a.prop} comes from the mapping`);
    }
    assert.ok(out.profile.schedules.every((s) => s.enabled === false), 'imported schedules arrive disabled');
    assert.equal(out.profile.schedules.length, pack.schedules.length);
    assert.equal(out.profile.theme.accent, pack.theme.accent);
    if (pack.layout) assert.equal(out.layout.id, `${id}-layout`, 'the layout is created with the profile');
  }
  const profiles = await env.ok('GET', '/api/profiles');
  assert.deepEqual(profiles.map((p) => p.id).sort(), ['christmas', 'default', 'halloween'], 'both packs were written, none activated');
  assert.equal((await env.ok('GET', '/api/state')).activeProfile, 'default', 'importing does not activate');
});

// ===================================================================================== acceptance

test('S05 acceptance: Halloween is activated and a scene runs on the sim; Christmas is activated in one call and scenes, schedules and stations all change', async (t) => {
  const env = await setup(t);
  const { sim, ok, events } = env;
  const activations = events('profile-activated');
  await importWithSuggestions(env, 'halloween.json', 'halloween');
  await importWithSuggestions(env, 'christmas.json', 'christmas');

  // Halloween on.
  const h = await ok('POST', '/api/profiles/halloween/activate');
  assert.deepEqual(h, { activeProfile: 'halloween', previous: 'default', changed: true });
  let s = await ok('GET', '/api/state');
  assert.equal(s.activeProfile, 'halloween');
  assert.deepEqual(s.scenes.map((x) => x.id), ['scare', 'witching-hour', 'lights-out']);
  assert.deepEqual(s.schedules.map((x) => x.id), ['dusk']);
  assert.deepEqual(s.stations.map((x) => x.id), ['somafm-dronezone']);
  assert.equal(s.theme.accent, '#ff7a00');
  assert.ok(s.props.some((p) => p.id === 'fog-machine' && p.status === 'ok'), 'props are listed with status');

  // A scene runs on the sim: Witching hour sets the effect and switches the spot and the string lights on.
  sim.recorder.clear();
  await ok('POST', '/api/scenes/witching-hour/run');
  const seen = () => sim.recorder.entries.map((e) => e.cmd);
  await until(() => [EFFECT(2), RELAY(3, true), RELAY(4, true)].every((c) => seen().includes(c)), 3000, 'Witching hour frames on the sim');

  // Christmas on, in one call.
  const c = await ok('POST', '/api/profiles/christmas/activate');
  assert.deepEqual(c, { activeProfile: 'christmas', previous: 'halloween', changed: true }, 'one activate call switches everything');
  s = await ok('GET', '/api/state');
  assert.equal(s.activeProfile, 'christmas');
  assert.deepEqual(s.scenes.map((x) => x.id), ['merry', 'snow-globe', 'lights-out'], 'scenes changed');
  assert.deepEqual(s.schedules.map((x) => x.id), ['evening'], 'schedules changed');
  assert.deepEqual(s.stations, [], 'stations changed (Christmas has none)');
  assert.equal(s.theme.accent, '#d62828', 'theme changed');
  assert.deepEqual(s.profiles.find((p) => p.id === 'christmas').counts, { scenes: 3, schedules: 1, stations: 0, playlists: 1 });
  assert.ok(s.profiles.find((p) => p.id === 'christmas').active && !s.profiles.find((p) => p.id === 'halloween').active);

  // Christmas' Merry scene runs on the same props: the tree and string lights use the same ids as before.
  sim.recorder.clear();
  await ok('POST', '/api/scenes/merry/run');
  await until(() => [EFFECT(6), RELAY(5, true), RELAY(4, true)].every((x) => seen().includes(x)), 3000, 'Merry frames on the sim');

  // One event for each switch, carrying from/to.
  assert.deepEqual(activations.map((e) => [e.from, e.to]), [['default', 'halloween'], ['halloween', 'christmas']]);
  // Activating the active profile again is a no-op.
  assert.deepEqual(await ok('POST', '/api/profiles/christmas/activate'), { activeProfile: 'christmas', previous: 'christmas', changed: false });
  assert.equal(activations.length, 2, 'no event for a no-op activate');
});

// ===================================================================================== commit rules

test('S05 examples: committing without a mapping is rejected (PACK_UNMAPPED_ROLE) and writes nothing', async (t) => {
  const env = await setup(t);
  const pack = readPack('halloween.json');
  const before = (await env.ok('GET', '/api/profiles')).length;

  assertHttp(await env.api('POST', '/api/profiles/import/commit', { pack }), 400, 'PACK_UNMAPPED_ROLE', 'no mapping at all');
  assertHttp(await env.api('POST', '/api/profiles/import/commit', { pack, mapping: {} }), 400, 'PACK_UNMAPPED_ROLE', 'an empty mapping');
  const partial = await env.api('POST', '/api/profiles/import/commit', { pack, mapping: { fogger: 'fog-machine' } });
  assertHttp(partial, 400, 'PACK_UNMAPPED_ROLE', 'three of four roles unmapped');
  for (const role of ['skeleton', 'spotlight', 'string-lights']) {
    assert.ok(JSON.stringify(partial.body).includes(role), `the error lists the unmapped role ${role}: ${JSON.stringify(partial.body)}`);
  }

  assert.equal((await env.ok('GET', '/api/profiles')).length, before, 'no profile was written');
  assert.equal((await env.ok('GET', '/api/layouts')).length, 0, 'no layout was written');
});
