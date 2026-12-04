// S05 profile packs (design docs/sprints/designs/S05.md section 5; contract S05-test-contract.md).
// Pure: exportPack / planImport / buildImport tables incl. role regex and __proto__. HTTP: export, two-step import with
// every rejection (nothing written), the round trip onto different props, and no secrets in an export.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, assertHttp, relayProp, RELAY, findDeep, wait, drainReporter } from './helpers/profiles.js';

after(drainReporter); // see test/helpers/profiles.js

const load = () => import('../src/profiles.js');

const prop = (id, type, ch, extra = {}) => ({ id, name: `Prop ${id}`, type, role: null, output: { kind: 'relay', device: 'main', ch }, watts: 0, minOnMs: 0, minOffMs: 0, warmupMs: 0, icon: 'x', ...extra });

/** The design's Halloween example (section 5). */
const PACK = () => ({
  format: 'lumitunes-profile', version: 1, name: 'Halloween', description: 'Spooky',
  theme: { accent: '#ff7a00' },
  roles: [{ role: 'fogger', type: 'fogger', label: 'Fog machine' }, { role: 'skeleton', type: 'animatronic' }],
  layout: { grid: { cols: 6, rows: 4 }, positions: { fogger: { col: 1, row: 2 }, skeleton: { col: 3, row: 1 } } },
  scenes: [
    { id: 'scare', name: 'Scare', icon: '💀', actions: [{ type: 'prop', role: 'fogger', state: 'pulse', ms: 3000 }, { type: 'prop', role: 'skeleton', state: 'on' }] },
    { id: 'lights-out', name: 'Lights out', icon: 'x', actions: [{ type: 'prop', role: 'fogger', state: 'off' }, { type: 'prop', role: 'skeleton', state: 'off' }, { type: 'power', on: false }] },
  ],
  schedules: [{ id: 'dusk', name: 'Dusk', enabled: true, time: '18:30', days: [], actions: [{ type: 'scene', id: 'scare' }] }],
  stations: [{ id: 'x', name: 'Spooky radio', url: 'https://radio.invalid/spooky.mp3' }],
  playlists: [{ id: 'spooky', name: 'Spooky', uri: 'spotify://playlist/abc' }],
});

function expectCode(fn, status, code, what) {
  let e;
  try { fn(); } catch (x) { e = x; }
  assert.ok(e, `${what}: expected a throw`);
  assert.equal(e.status, status, `${what}: status (${e.message})`);
  if (Array.isArray(code)) assert.ok(code.includes(e.code), `${what}: code ${e.code} not in ${code}`);
  else assert.equal(e.code, code, `${what}: code (${e.message})`);
  return e;
}

// ===================================================================================== exportPack
const EXPORT_PROPS = () => [
  prop('my-fogger-77', 'fogger', 3, { name: 'Fog machine', role: 'fogger' }),
  prop('skelly-12', 'animatronic', 4, { name: 'Skeleton' }),
  prop('unused-9', 'spotlight', 5),
];
const EXPORT_PROFILE = () => ({
  id: 'halloween', name: 'Halloween', layout: 'yard', theme: { accent: '#ff7a00' }, playlists: [{ id: 'spooky', name: 'Spooky', uri: 'spotify://playlist/abc' }],
  scenes: [{ id: 'scare', name: 'Scare', icon: '💀', actions: [
    { type: 'prop', prop: 'my-fogger-77', state: 'pulse', ms: 3000 },
    { type: 'prop', prop: 'skelly-12', state: 'on' },
    { type: 'relay', ch: 4, on: false, device: 'main' }, // bound to skelly-12: becomes a role action
    { type: 'relay', ch: 6, on: true, device: 'main' }, // bound to nothing: dropped with a warning
    { type: 'power', on: true, device: 'main' }, // device stripped with a warning
    { type: 'relaysAll', on: true }, // dropped with a warning (packs carry no unit-wide relay steps)
    { type: 'effect', n: 3 },
  ] }],
  schedules: [{ id: 'dusk', name: 'Dusk', enabled: true, time: '18:30', days: [5, 6], actions: [{ type: 'scene', id: 'scare' }] }],
  stations: [{ id: 'kexp', name: 'KEXP', url: 'https://kexp.invalid/stream' }],
});
const EXPORT_LAYOUTS = () => [{ id: 'yard', name: 'Yard', props: ['my-fogger-77', 'skelly-12'], grid: { cols: 6, rows: 4 }, positions: { 'my-fogger-77': { col: 1, row: 2 }, 'skelly-12': { col: 2, row: 2 } } }];

test('S05 exportPack: format/version/name/theme, roles from props (role, else id), role actions, layout keyed by role', async () => {
  const { exportPack } = await load();
  const profile = EXPORT_PROFILE();
  const frozen = structuredClone(profile);
  const pack = exportPack(profile, { props: EXPORT_PROPS(), layouts: EXPORT_LAYOUTS() });
  assert.deepEqual(profile, frozen, 'pure: the profile is not mutated');
  assert.equal(pack.format, 'lumitunes-profile');
  assert.equal(pack.version, 1);
  assert.equal(pack.name, 'Halloween');
  assert.deepEqual(pack.theme, { accent: '#ff7a00' });
  assert.deepEqual([...pack.roles].sort((a, b) => a.role.localeCompare(b.role)), [
    { role: 'fogger', type: 'fogger', label: 'Fog machine' },
    { role: 'skelly-12', type: 'animatronic', label: 'Skeleton' },
  ], 'only props the profile uses; label = prop name');
  assert.deepEqual(pack.layout, { grid: { cols: 6, rows: 4 }, positions: { fogger: { col: 1, row: 2 }, 'skelly-12': { col: 2, row: 2 } } });
  assert.deepEqual(pack.scenes, [{ id: 'scare', name: 'Scare', icon: '💀', actions: [
    { type: 'prop', role: 'fogger', state: 'pulse', ms: 3000 },
    { type: 'prop', role: 'skelly-12', state: 'on' },
    { type: 'prop', role: 'skelly-12', state: 'off' },
    { type: 'power', on: true },
    { type: 'effect', n: 3 },
  ] }]);
  assert.deepEqual(pack.schedules, profile.schedules, 'schedules export as stored (enabled kept)');
  assert.deepEqual(pack.stations, profile.stations);
  assert.deepEqual(pack.playlists, profile.playlists);
  assert.ok(Array.isArray(pack.exportWarnings) && pack.exportWarnings.length >= 2, `warnings for the dropped relay and the stripped device: ${JSON.stringify(pack.exportWarnings)}`);
  assert.ok(pack.exportWarnings.every((w) => typeof w === 'string'));
  assert.deepEqual(findDeep(pack, (k) => k === 'device'), [], 'no device field anywhere');
  assert.deepEqual(findDeep(pack, (k, v) => k === 'type' && v === 'relay'), [], 'no relay action');
  assert.deepEqual(findDeep(pack, (k, v) => k === 'type' && v === 'relaysAll'), [], 'no relaysAll action');
  assert.ok(pack.exportWarnings.some((w) => w.includes('relaysAll')), 'the dropped relaysAll step is warned about');
  assert.deepEqual(findDeep(pack.scenes, (k) => k === 'prop'), [], 'actions carry role, never prop');
  assert.equal(JSON.stringify(pack).includes('my-fogger-77'), false, 'a prop with a role never leaks its id');
  assert.equal('id' in pack, false, 'no profile id');
});

test('S05 exportPack: two used props sharing a role each fall back to their prop id; a clean profile has no warnings', async () => {
  const { exportPack } = await load();
  const props = [prop('left-tree', 'string-lights', 1, { role: 'lights' }), prop('right-tree', 'string-lights', 2, { role: 'lights' })];
  const profile = { id: 'x', name: 'X', layout: null, theme: { accent: null }, playlists: [], stations: [], schedules: [],
    scenes: [{ id: 's', name: 'S', actions: [{ type: 'prop', prop: 'left-tree', state: 'on' }, { type: 'prop', prop: 'right-tree', state: 'on' }] }] };
  const pack = exportPack(profile, { props, layouts: [] });
  assert.deepEqual(pack.scenes[0].actions.map((a) => a.role), ['left-tree', 'right-tree']);
  assert.deepEqual(pack.roles.map((r) => r.role).sort(), ['left-tree', 'right-tree']);
  assert.equal(pack.layout ?? null, null, 'no layout when the profile has none');
  assert.equal((pack.exportWarnings ?? []).length, 0);
});

// ===================================================================================== planImport
const PLAN_PROPS = () => [prop('fog-a', 'fogger', 1), prop('fog-b', 'fogger', 2), prop('bones', 'animatronic', 3, { role: 'skeleton' }), prop('bones-2', 'animatronic', 4)];

test('S05 planImport: the plan shape, uses, suggested (role match, then single type match) and candidates (all of the type)', async () => {
  const { planImport } = await load();
  const pack = PACK();
  const frozen = structuredClone(pack);
  const plan = planImport(pack, { props: PLAN_PROPS() });
  assert.deepEqual(pack, frozen, 'pure');
  assert.deepEqual(Object.keys(plan).sort(), ['description', 'format', 'name', 'roles', 'scenes', 'schedules', 'version']);
  assert.deepEqual({ ...plan, roles: undefined }, { format: 'lumitunes-profile', version: 1, name: 'Halloween', description: 'Spooky', roles: undefined, scenes: 2, schedules: 1 });
  const by = Object.fromEntries(plan.roles.map((r) => [r.role, r]));
  assert.deepEqual(Object.keys(by).sort(), ['fogger', 'skeleton']);
  for (const r of plan.roles) assert.deepEqual(Object.keys(r).sort(), ['candidates', 'label', 'role', 'suggested', 'type', 'uses']);
  assert.deepEqual(by.fogger, { role: 'fogger', type: 'fogger', label: 'Fog machine', uses: 2, suggested: null, candidates: ['fog-a', 'fog-b'] }, 'two foggers: no suggestion');
  assert.equal(by.skeleton.suggested, 'bones', 'a prop whose role equals the role wins over the type');
  assert.deepEqual([...by.skeleton.candidates].sort(), ['bones', 'bones-2']);
  assert.equal(by.skeleton.uses, 2);
  const one = planImport(PACK(), { props: [prop('only-fog', 'fogger', 1)] });
  assert.equal(one.roles.find((r) => r.role === 'fogger').suggested, 'only-fog', 'a single prop of the type is suggested');
  const none = planImport(PACK(), { props: [] });
  assert.ok(none.roles.every((r) => r.suggested === null && r.candidates.length === 0));
});

test('S05 planImport: unknown top-level keys are ignored (forward compatible)', async () => {
  const { planImport } = await load();
  assert.doesNotThrow(() => planImport({ ...PACK(), futureKey: { x: 1 }, ma: { token: 'x' } }, { props: [] }));
});

const withScene = (actions) => ({ ...PACK(), scenes: [{ id: 's', name: 'S', actions }] });
const REJECT = {
  PACK_FORMAT: {
    'a wrong format': { ...PACK(), format: 'something-else' },
    'no format': { ...PACK(), format: undefined },
    'null': null,
    'an array': [PACK()],
    'a string': 'lumitunes-profile',
  },
  PACK_VERSION: {
    'version 2': { ...PACK(), version: 2 },
    'version 99': { ...PACK(), version: 99 },
  },
  PACK_INVALID: {
    'a relay action in a scene': withScene([{ type: 'relay', ch: 1, on: true }]),
    'a relaysAll action in a scene (S05 review: would switch every output, bypassing roles and the gate)': withScene([{ type: 'relaysAll', on: true }]),
    'a relaysAll action in a schedule': { ...PACK(), schedules: [{ id: 'h', name: 'H', enabled: false, time: '07:00', days: [], actions: [{ type: 'relaysAll', on: false }] }] },
    'a relay action in a schedule': { ...PACK(), schedules: [{ id: 'h', name: 'H', enabled: false, time: '07:00', days: [], actions: [{ type: 'relay', ch: 2, on: false }] }] },
    'a device field on an action': withScene([{ type: 'power', on: true, device: 'main' }]),
    'a device field on a prop action': withScene([{ type: 'prop', role: 'fogger', state: 'on', device: 'main' }]),
    'a prop action with prop instead of role': withScene([{ type: 'prop', prop: 'fog-a', state: 'on' }]),
    'an action role with capitals': withScene([{ type: 'prop', role: 'Fogger', state: 'on' }]),
    'an action role __proto__': withScene([{ type: 'prop', role: '__proto__', state: 'on' }]),
    'an action role with a space': withScene([{ type: 'prop', role: 'fog machine', state: 'on' }]),
    'a roles[] entry with a bad role': { ...PACK(), roles: [{ role: 'Bad Role', type: 'fogger' }] },
    'a layout position with a bad role': { ...PACK(), layout: { grid: { cols: 2, rows: 2 }, positions: { 'BAD!': { col: 1, row: 1 } } } },
    'scenes not a list': { ...PACK(), scenes: { scare: {} } },
    '101 scenes': { ...PACK(), scenes: Array.from({ length: 101 }, (_, i) => ({ id: `s${i}`, name: 'S', actions: [] })) },
    '101 schedules': { ...PACK(), schedules: Array.from({ length: 101 }, (_, i) => ({ id: `h${i}`, name: 'H', enabled: false, time: '07:00', days: [], actions: [] })) },
    '101 stations': { ...PACK(), stations: Array.from({ length: 101 }, (_, i) => ({ id: `r${i}`, name: 'R', url: 'https://x.invalid/r' })) },
    '51 playlists': { ...PACK(), playlists: Array.from({ length: 51 }, (_, i) => ({ id: `p${i}`, name: 'P', uri: 'spotify://playlist/x' })) },
    '51 roles': { ...PACK(), roles: Array.from({ length: 51 }, (_, i) => ({ role: `r${i}`, type: 'other' })) },
  },
};

test('S05 planImport rejects bad packs with PACK_FORMAT, PACK_VERSION and PACK_INVALID (400)', async () => {
  const { planImport } = await load();
  for (const [code, cases] of Object.entries(REJECT)) {
    for (const [label, pack] of Object.entries(cases)) expectCode(() => planImport(pack, { props: PLAN_PROPS() }), 400, code, label);
  }
  expectCode(() => planImport({ ...PACK(), version: '1' }, { props: [] }), 400, ['PACK_INVALID', 'PACK_VERSION'], 'version as a string');
  expectCode(() => planImport({ ...PACK(), version: undefined }, { props: [] }), 400, ['PACK_INVALID', 'PACK_VERSION'], 'no version');
});

test('S05 planImport limits: exactly 100 scenes, 50 roles and 50 playlists are accepted', async () => {
  const { planImport } = await load();
  assert.doesNotThrow(() => planImport({ ...PACK(), scenes: Array.from({ length: 100 }, (_, i) => ({ id: `s${i}`, name: 'S', actions: [] })) }, { props: [] }));
  assert.doesNotThrow(() => planImport({ ...PACK(), layout: undefined, scenes: [], schedules: [], roles: Array.from({ length: 50 }, (_, i) => ({ role: `r${i}`, type: 'other' })) }, { props: [] }));
  assert.doesNotThrow(() => planImport({ ...PACK(), playlists: Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, name: 'P', uri: 'spotify://playlist/x' })) }, { props: [] }));
});

// ===================================================================================== buildImport
const MAP = () => ({ fogger: 'fog-a', skeleton: 'bones' });

test('S05 buildImport: roles rewritten to prop ids, schedules disabled, layout <id>-layout, id slugged from the name; pure', async () => {
  const { buildImport } = await load();
  const pack = PACK();
  const frozen = structuredClone(pack);
  const { profile, layout } = buildImport(pack, MAP(), { props: PLAN_PROPS(), existingProfileIds: ['default'] });
  assert.deepEqual(pack, frozen, 'pure');
  assert.equal(profile.id, 'halloween');
  assert.equal(profile.name, 'Halloween');
  assert.equal(profile.layout, 'halloween-layout');
  assert.deepEqual(profile.theme, { accent: '#ff7a00' });
  assert.deepEqual(profile.playlists, PACK().playlists);
  assert.deepEqual(profile.stations, PACK().stations);
  assert.deepEqual(profile.scenes[0].actions, [{ type: 'prop', prop: 'fog-a', state: 'pulse', ms: 3000 }, { type: 'prop', prop: 'bones', state: 'on' }]);
  assert.deepEqual(findDeep(profile, (k) => k === 'role'), [], 'no role left');
  assert.deepEqual(findDeep(profile, (k) => k === 'device'), [], 'no device');
  assert.deepEqual(profile.schedules.map((s) => s.enabled), [false], 'imported schedules are disabled');
  assert.deepEqual(Object.keys(profile).sort(), ['id', 'layout', 'name', 'playlists', 'scenes', 'schedules', 'stations', 'theme']);
  assert.equal(layout.id, 'halloween-layout');
  assert.deepEqual(layout.props, ['fog-a', 'bones']);
  assert.deepEqual(layout.grid, { cols: 6, rows: 4 });
  assert.deepEqual(layout.positions, { 'fog-a': { col: 1, row: 2 }, bones: { col: 3, row: 1 } });
  assert.equal(typeof layout.name, 'string');
});

test('S05 buildImport options: enableSchedules keeps enabled; id and name; slug suffix -2, -3; a taken explicit id is 409', async () => {
  const { buildImport } = await load();
  const opts = { props: PLAN_PROPS(), existingProfileIds: ['default'] };
  assert.deepEqual(buildImport(PACK(), MAP(), { ...opts, enableSchedules: true }).profile.schedules.map((s) => s.enabled), [true]);
  const named = buildImport(PACK(), MAP(), { ...opts, id: 'spooky', name: 'Spooky 2026' }).profile;
  assert.deepEqual([named.id, named.name, named.layout], ['spooky', 'Spooky 2026', 'spooky-layout']);
  assert.equal(buildImport(PACK(), MAP(), { ...opts, existingProfileIds: ['halloween'] }).profile.id, 'halloween-2');
  assert.equal(buildImport(PACK(), MAP(), { ...opts, existingProfileIds: ['halloween', 'halloween-2'] }).profile.id, 'halloween-3');
  expectCode(() => buildImport(PACK(), MAP(), { ...opts, id: 'default' }), 409, 'CONFLICT', 'explicit id taken');
  expectCode(() => buildImport(PACK(), MAP(), { ...opts, id: 'Not Valid' }), 400, 'BAD_REQUEST', 'explicit id invalid');
});

test('S05 buildImport: two roles may map to one prop (first role wins the layout position); no layout in the pack -> none built', async () => {
  const { buildImport } = await load();
  const { profile, layout } = buildImport(PACK(), { fogger: 'fog-a', skeleton: 'fog-a' }, { props: PLAN_PROPS(), existingProfileIds: [] });
  assert.deepEqual(profile.scenes[0].actions.map((a) => a.prop), ['fog-a', 'fog-a']);
  assert.deepEqual(layout.props, ['fog-a']);
  assert.deepEqual(layout.positions, { 'fog-a': { col: 1, row: 2 } });
  const bare = buildImport({ ...PACK(), layout: undefined }, MAP(), { props: PLAN_PROPS(), existingProfileIds: [] });
  assert.equal(bare.layout, null);
  assert.equal(bare.profile.layout, null);
});

test('S05 buildImport rejects: PACK_UNMAPPED_ROLE (lists them), PACK_UNKNOWN_ROLE, PACK_UNKNOWN_PROP, __proto__ keys; plus step-1 codes', async () => {
  const { buildImport } = await load();
  const opts = { props: PLAN_PROPS(), existingProfileIds: [] };
  const e = expectCode(() => buildImport(PACK(), {}, opts), 400, 'PACK_UNMAPPED_ROLE', 'empty mapping');
  assert.match(e.message, /fogger/);
  assert.match(e.message, /skeleton/);
  const e2 = expectCode(() => buildImport(PACK(), { fogger: 'fog-a' }, opts), 400, 'PACK_UNMAPPED_ROLE', 'one role unmapped');
  assert.match(e2.message, /skeleton/);
  expectCode(() => buildImport(PACK(), { ...MAP(), ghost: 'fog-b' }, opts), 400, 'PACK_UNKNOWN_ROLE', 'a role the pack does not use');
  expectCode(() => buildImport(PACK(), { ...MAP(), Fogger: 'fog-b' }, opts), 400, 'PACK_UNKNOWN_ROLE', 'a key failing the role regex');
  expectCode(() => buildImport(PACK(), { ...MAP(), skeleton: 'nope' }, opts), 400, 'PACK_UNKNOWN_PROP', 'an unknown prop id');
  const proto = JSON.parse('{"__proto__": "fog-a", "fogger": "fog-a", "skeleton": "bones"}');
  assert.ok(Object.hasOwn(proto, '__proto__'));
  expectCode(() => buildImport(PACK(), proto, opts), 400, 'PACK_UNKNOWN_ROLE', '__proto__ as a mapping key');
  // Inherited keys never count as a mapping.
  const inherited = Object.create({ skeleton: 'bones' });
  inherited.fogger = 'fog-a';
  expectCode(() => buildImport(PACK(), inherited, opts), 400, 'PACK_UNMAPPED_ROLE', 'an inherited key is not a mapping');
  assert.equal({}.polluted, undefined);
  for (const [code, cases] of Object.entries(REJECT)) {
    for (const [label, pack] of Object.entries(cases)) expectCode(() => buildImport(pack, MAP(), opts), 400, code, `commit: ${label}`);
  }
});

test('S05 buildImport: unknown top-level pack keys and exportWarnings are not stored', async () => {
  const { buildImport } = await load();
  const { profile } = buildImport({ ...PACK(), futureKey: 1, exportWarnings: ['x'], ma: { token: 't' } }, MAP(), { props: PLAN_PROPS(), existingProfileIds: [] });
  for (const k of ['futureKey', 'exportWarnings', 'ma', 'format', 'version', 'roles', 'description']) assert.equal(k in profile, false, k);
});

// ===================================================================================== HTTP
/** Server with props fog-a (relay 1), fog-b (relay 2), bones (relay 3, role skeleton). */
async function packEnv(t) {
  const env = await boot(t);
  await env.ok('POST', '/api/props', relayProp('fog-a', 1, { type: 'fogger', minOnMs: 0, minOffMs: 0 }));
  await env.ok('POST', '/api/props', relayProp('fog-b', 2, { type: 'fogger', minOnMs: 0, minOffMs: 0 }));
  await env.ok('POST', '/api/props', relayProp('bones', 3, { type: 'animatronic', role: 'skeleton', minOnMs: 0, minOffMs: 0 }));
  return env;
}

test('S05 POST /api/profiles/import (step 1) returns the plan and writes nothing', async (t) => {
  const { ok, hub } = await packEnv(t);
  const snap = JSON.stringify(hub.store.data);
  const plan = await ok('POST', '/api/profiles/import', { pack: PACK() });
  assert.equal(plan.name, 'Halloween');
  assert.equal(plan.scenes, 2);
  assert.equal(plan.schedules, 1);
  const by = Object.fromEntries(plan.roles.map((r) => [r.role, r]));
  assert.deepEqual(by.fogger.candidates, ['fog-a', 'fog-b']);
  assert.equal(by.fogger.suggested, null);
  assert.equal(by.skeleton.suggested, 'bones');
  assert.equal(JSON.stringify(hub.store.data), snap, 'nothing stored');
});

test('S05 step 1 and step 2 reject bad packs over HTTP with the PACK_* codes, writing nothing', async (t) => {
  const { api, hub } = await packEnv(t);
  const snap = JSON.stringify(hub.store.data);
  for (const [code, cases] of Object.entries(REJECT)) {
    for (const [label, pack] of Object.entries(cases)) {
      assertHttp(await api('POST', '/api/profiles/import', { pack }), 400, code, `step 1: ${label}`);
      assertHttp(await api('POST', '/api/profiles/import/commit', { pack, mapping: MAP() }), 400, code, `step 2: ${label}`);
    }
  }
  assertHttp(await api('POST', '/api/profiles/import', {}), 400, 'PACK_FORMAT', 'no pack');
  assert.equal(JSON.stringify(hub.store.data), snap, 'nothing stored');
});

test('S05 POST /api/profiles/import/commit rejects unmapped/unknown roles and unknown props, writing nothing', async (t) => {
  const { api, hub } = await packEnv(t);
  const snap = JSON.stringify(hub.store.data);
  const r1 = await api('POST', '/api/profiles/import/commit', { pack: PACK(), mapping: { fogger: 'fog-a' } });
  assertHttp(r1, 400, 'PACK_UNMAPPED_ROLE');
  assert.match(r1.body.error, /skeleton/);
  assertHttp(await api('POST', '/api/profiles/import/commit', { pack: PACK(), mapping: { ...MAP(), ghost: 'fog-b' } }), 400, 'PACK_UNKNOWN_ROLE');
  assertHttp(await api('POST', '/api/profiles/import/commit', { pack: PACK(), mapping: { ...MAP(), fogger: 'not-a-prop' } }), 400, 'PACK_UNKNOWN_PROP');
  // A raw body so "__proto__" arrives as an own key, as it would from any client.
  const res = await fetch(`http://127.0.0.1:${hub.httpPort}/api/profiles/import/commit`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: `{"pack": ${JSON.stringify(PACK())}, "mapping": {"__proto__": "fog-a", "fogger": "fog-a", "skeleton": "bones"}}`,
  });
  const body = await res.json();
  assertHttp({ status: res.status, body }, 400, 'PACK_UNKNOWN_ROLE', '__proto__ mapping key');
  assertHttp(await api('POST', '/api/profiles/import/commit', { pack: withScene([{ type: 'prop', role: 'fogger', state: 'on' }, { type: 'effect', n: 11 }]), mapping: MAP() }), 400, 'BAD_REQUEST', 'a bad action shape goes through the save-time check');
  assertHttp(await api('POST', '/api/profiles/import/commit', { pack: PACK(), mapping: MAP(), id: 'default' }), 409, 'CONFLICT', 'explicit id taken');
  assert.equal(JSON.stringify(hub.store.data), snap, 'nothing stored');
});

test('S05 commit creates the profile (not activated, schedules disabled) and its layout; the imported scene runs on the sim', async (t) => {
  const { ok, sim } = await packEnv(t);
  const r = await ok('POST', '/api/profiles/import/commit', { pack: { ...PACK(), futureKey: 1 }, mapping: { fogger: 'fog-b', skeleton: 'bones' } });
  assert.deepEqual(Object.keys(r).sort(), ['layout', 'profile']);
  assert.equal(r.profile.id, 'halloween');
  assert.equal(r.layout.id, 'halloween-layout');
  const st = await ok('GET', '/api/state');
  assert.equal(st.activeProfile, 'default', 'an imported profile is not activated');
  const p = await ok('GET', '/api/profiles/halloween');
  assert.deepEqual(p.schedules.map((s) => s.enabled), [false]);
  assert.equal(p.layout, 'halloween-layout');
  assert.equal('futureKey' in p, false);
  assert.deepEqual((await ok('GET', '/api/layouts/halloween-layout')).props, ['fog-b', 'bones']);
  const again = await ok('POST', '/api/profiles/import/commit', { pack: PACK(), mapping: MAP(), enableSchedules: true, name: 'Halloween again' });
  assert.equal(again.profile.id, 'halloween-2', 'slug of the pack name with a suffix (design: id from `id`, else slug of pack name)');
  assert.equal(again.profile.name, 'Halloween again', 'name from the commit body');
  assert.deepEqual(again.profile.schedules.map((s) => s.enabled), [true]);

  await ok('POST', '/api/profiles/halloween/activate');
  sim.recorder.clear();
  await ok('POST', '/api/scenes/lights-out/run');
  await sim.recorder.waitForCount(3);
  await wait(100);
  assert.deepEqual(sim.recorder.entries.map((e) => e.cmd), [RELAY(2, false), RELAY(3, false), 'FFAA MODE STOP BB']);
});

test('S05 GET /api/profiles/:id/export: the pack, 404 for an unknown id, and no secrets, hosts or unit wiring', async (t) => {
  const { api, ok, hub } = await packEnv(t);
  const TOKEN = 'tok-S05-export-canary-91c2';
  hub.store.data.ma = { ...hub.store.data.ma, url: 'ws://ma-host.invalid:8095/ws', token: TOKEN };
  await ok('POST', '/api/layouts', { id: 'yard', name: 'Yard', props: ['fog-a', 'bones'], grid: { cols: 3, rows: 3 }, positions: { 'fog-a': { col: 1, row: 1 } } });
  await ok('POST', '/api/profiles', {
    id: 'halloween', name: 'Halloween', layout: 'yard', theme: { accent: '#ff7a00' },
    scenes: [{ id: 'scare', name: 'Scare', actions: [{ type: 'prop', prop: 'fog-a', state: 'pulse', ms: 500 }, { type: 'prop', prop: 'bones', state: 'on' }, { type: 'relay', ch: 1, on: false }, { type: 'effect', n: 4, device: 'main' }] }],
    schedules: [{ id: 'dusk', name: 'Dusk', enabled: true, time: '18:30', days: [], actions: [{ type: 'scene', id: 'scare' }] }],
  });
  assertHttp(await api('GET', '/api/profiles/ghost/export'), 404, 'NOT_FOUND');
  const pack = await ok('GET', '/api/profiles/halloween/export');
  assert.equal(pack.format, 'lumitunes-profile');
  assert.equal(pack.version, 1);
  assert.deepEqual(pack.scenes[0].actions, [
    { type: 'prop', role: 'fog-a', state: 'pulse', ms: 500 },
    { type: 'prop', role: 'skeleton', state: 'on' },
    { type: 'prop', role: 'fog-a', state: 'off' }, // a relay step without device targets the default unit, which is bound to fog-a
    { type: 'effect', n: 4 },
  ]);
  assert.deepEqual(pack.schedules[0].enabled, true, 'exported as stored');
  const text = JSON.stringify(pack);
  for (const secret of [TOKEN, 'ma-host.invalid', '127.0.0.1', String(hub.units.get('main').config.port)]) assert.equal(text.includes(secret), false, `export leaks ${secret}`);
  assert.deepEqual(findDeep(pack, (k) => ['device', 'ma', 'token', 'host', 'devices', 'output'].includes(k)), []);
});

test('S05 round trip: export a profile with two props, delete the props, import onto two different props with another mapping', async (t) => {
  const { ok, hub, sim } = await boot(t);
  await ok('POST', '/api/props', relayProp('old-fog', 1, { type: 'fogger', role: 'fogger', minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/props', relayProp('old-skel', 2, { type: 'animatronic', role: 'skeleton', minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/profiles', {
    id: 'halloween', name: 'Halloween', theme: { accent: '#ff7a00' }, playlists: [{ id: 'sp', name: 'Spooky', uri: 'spotify://playlist/sp' }],
    scenes: [{ id: 'scare', name: 'Scare', icon: '💀', actions: [{ type: 'prop', prop: 'old-fog', state: 'pulse', ms: 100 }, { type: 'prop', prop: 'old-skel', state: 'on' }] }],
    schedules: [{ id: 'dusk', name: 'Dusk', enabled: true, time: '18:30', days: [], actions: [{ type: 'scene', id: 'scare' }] }],
    stations: [{ id: 'r', name: 'R', url: 'https://radio.invalid/r' }],
  });
  const pack = await ok('GET', '/api/profiles/halloween/export');
  const original = await ok('GET', '/api/profiles/halloween');
  await ok('DELETE', '/api/profiles/halloween');
  await ok('DELETE', '/api/props/old-fog');
  await ok('DELETE', '/api/props/old-skel');
  await ok('POST', '/api/props', relayProp('new-skel', 5, { type: 'animatronic', minOnMs: 0, minOffMs: 0 }));
  await ok('POST', '/api/props', relayProp('new-fog', 6, { type: 'fogger', minOnMs: 0, minOffMs: 0 }));
  const before = structuredClone({ props: hub.store.data.props, layouts: hub.store.data.layouts, others: hub.store.data.profiles, active: hub.store.data.activeProfile });

  const plan = await ok('POST', '/api/profiles/import', { pack: JSON.parse(JSON.stringify(pack)) });
  const by = Object.fromEntries(plan.roles.map((r) => [r.role, r]));
  assert.deepEqual(Object.keys(by).sort(), ['fogger', 'skeleton']);
  assert.equal(by.fogger.suggested, 'new-fog', 'single prop of the type');
  assert.equal(by.skeleton.suggested, 'new-skel');
  const r = await ok('POST', '/api/profiles/import/commit', { pack, mapping: { fogger: 'new-fog', skeleton: 'new-skel' } });

  const p = await ok('GET', '/api/profiles/halloween');
  assert.equal(r.profile.id, 'halloween');
  assert.deepEqual(p.scenes, [{ ...original.scenes[0], actions: [{ type: 'prop', prop: 'new-fog', state: 'pulse', ms: 100 }, { type: 'prop', prop: 'new-skel', state: 'on' }] }]);
  assert.deepEqual(p.schedules, [{ ...original.schedules[0], enabled: false }], 'schedules disabled, otherwise as exported');
  assert.deepEqual(p.stations, original.stations);
  assert.deepEqual(p.playlists, original.playlists);
  assert.deepEqual(p.theme, original.theme);
  assert.equal(p.name, original.name);
  // Nothing else changed.
  assert.deepEqual(hub.store.data.props, before.props);
  assert.deepEqual(hub.store.data.layouts, before.layouts, 'the export had no layout, so none is created');
  assert.deepEqual(hub.store.data.profiles.filter((x) => x.id !== 'halloween'), before.others);
  assert.equal(hub.store.data.activeProfile, before.active);

  await ok('POST', '/api/profiles/halloween/activate');
  sim.recorder.clear();
  await ok('POST', '/api/scenes/scare/run');
  await sim.recorder.waitForCount(3);
  assert.deepEqual(sim.recorder.entries.map((e) => e.cmd), [RELAY(6, true), RELAY(6, false), RELAY(5, true)]);
});
