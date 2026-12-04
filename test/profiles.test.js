// S05 season profiles (design docs/sprints/designs/S05.md sections 1, 3, 4, 8; contract S05-test-contract.md).
// Profiles CRUD, atomic activation (Halloween -> Christmas in one call: scenes, schedules and stations switch together),
// schedule re-arm, in-flight runs keep their profile, PROFILE_ACTIVATED event + /ws state frame, state keys, and the
// single-unit frontend render with the new state keys present.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { boot, assertHttp, seasonProfile, EFFECT, hhmmOf, wait, drainReporter } from './helpers/profiles.js';

after(drainReporter); // see test/helpers/profiles.js

// Schedules fire at a minute six hours from now, so the hub's own 15 s timer (real clock) can never fire them during a test.
const FAR = new Date(Date.now() + 6 * 3600 * 1000);
FAR.setSeconds(5, 0);
const TIME = hhmmOf(FAR);
const HALLOWEEN = () => ({ ...seasonProfile('halloween', 'Halloween', { effect: 3, time: TIME }), theme: { accent: '#ff7a00' }, playlists: [{ id: 'spooky', name: 'Spooky', uri: 'spotify://playlist/spooky' }] });
const CHRISTMAS = () => ({ ...seasonProfile('christmas', 'Christmas', { effect: 9, time: TIME }), theme: { accent: '#d62828' } });
const FULL_PROFILE_KEYS = ['id', 'layout', 'name', 'playlists', 'scenes', 'schedules', 'stations', 'theme'];

/** Boot with Halloween and Christmas created (Halloween active unless `activate` says otherwise). */
async function seasons(t, { activate = 'halloween' } = {}) {
  const env = await boot(t);
  await env.ok('POST', '/api/profiles', HALLOWEEN());
  await env.ok('POST', '/api/profiles', CHRISTMAS());
  if (activate) await env.ok('POST', `/api/profiles/${activate}/activate`);
  for (const s of env.sims) s.recorder.clear();
  return env;
}

const ids = (list) => list.map((x) => x.id);
/** Which profile a state-like object {activeProfile, scenes, schedules, stations} shows, asserting the three lists agree. */
function profileShown(s, what) {
  const fromScenes = s.scenes[0]?.id?.replace(/-scene$/, '');
  const fromStations = s.stations[0]?.id?.replace(/-radio$/, '');
  const fromSchedules = s.schedules[0]?.name?.replace(/ dusk$/, '').toLowerCase();
  assert.deepEqual([fromScenes, fromSchedules, fromStations], [s.activeProfile, s.activeProfile, s.activeProfile], `${what}: scenes, schedules and stations all belong to activeProfile`);
  return s.activeProfile;
}

// ===================================================================================== pure helpers
test('S05 profileSummary(p, activeId) has exactly {id, name, layout, theme, active, counts}', async () => {
  const { profileSummary } = await import('../src/profiles.js');
  const p = { ...HALLOWEEN(), layout: 'yard' };
  assert.deepEqual(profileSummary(p, 'halloween'), {
    id: 'halloween', name: 'Halloween', layout: 'yard', theme: { accent: '#ff7a00' }, active: true,
    counts: { scenes: 1, schedules: 1, stations: 1, playlists: 1 },
  });
  assert.equal(profileSummary(p, 'christmas').active, false);
});

// ===================================================================================== CRUD
test('S05 GET /api/profiles on a fresh install: one active default profile with the seed counts', async (t) => {
  const { ok } = await boot(t);
  assert.deepEqual(await ok('GET', '/api/profiles'), [
    { id: 'default', name: 'Default', layout: null, theme: { accent: null }, active: true, counts: { scenes: 3, schedules: 1, stations: 2, playlists: 0 } },
  ]);
  const full = await ok('GET', '/api/profiles/default');
  assert.deepEqual(Object.keys(full).sort(), FULL_PROFILE_KEYS);
  assert.deepEqual(ids(full.scenes), ['party', 'relax', 'all-off']);
});

test('S05 POST /api/profiles: defaults to empty lists; id slugged from the name with a suffix on a clash; returns the full profile', async (t) => {
  const { ok } = await boot(t);
  const p = await ok('POST', '/api/profiles', { name: 'Halloween 2026!' });
  assert.deepEqual(p, { id: 'halloween-2026', name: 'Halloween 2026!', layout: null, theme: { accent: null }, playlists: [], scenes: [], schedules: [], stations: [] });
  const p2 = await ok('POST', '/api/profiles', { name: 'Halloween 2026!' });
  assert.equal(p2.id, 'halloween-2026-2');
  const p3 = await ok('POST', '/api/profiles', { name: 'Halloween 2026!' });
  assert.equal(p3.id, 'halloween-2026-3');
  const full = await ok('POST', '/api/profiles', HALLOWEEN());
  assert.deepEqual(Object.keys(full).sort(), FULL_PROFILE_KEYS);
  assert.deepEqual(full.theme, { accent: '#ff7a00' });
  assert.deepEqual(ids(full.scenes), ['halloween-scene']);
  assert.deepEqual(await ok('GET', '/api/profiles/halloween'), full);
  const list = await ok('GET', '/api/profiles');
  assert.deepEqual(ids(list), ['default', 'halloween-2026', 'halloween-2026-2', 'halloween-2026-3', 'halloween']);
  assert.deepEqual(list.map((x) => x.active), [true, false, false, false, false], 'creating does not activate');
});

test('S05 POST /api/profiles copyFrom deep-clones scenes, schedules and stations', async (t) => {
  const { ok, hub } = await boot(t);
  const copy = await ok('POST', '/api/profiles', { id: 'copy', name: 'Copy', copyFrom: 'default' });
  const def = await ok('GET', '/api/profiles/default');
  for (const k of ['scenes', 'schedules', 'stations']) assert.deepEqual(copy[k], def[k], k);
  const [d, c] = hub.store.data.profiles;
  assert.notEqual(c.scenes, d.scenes);
  assert.notEqual(c.scenes[0], d.scenes[0], 'deep, not shallow');
  assert.notEqual(c.scenes[0].actions, d.scenes[0].actions);
  await ok('PUT', '/api/profiles/copy', { scenes: [] });
  assert.equal((await ok('GET', '/api/profiles/default')).scenes.length, 3, 'the source is untouched');
});

test('S05 POST /api/profiles rejections: 404 copyFrom/layout, 409 CONFLICT, 400 for bad id/name/actions/stations/playlists/theme; nothing stored', async (t) => {
  const { api, ok, hub } = await boot(t);
  await ok('POST', '/api/profiles', { id: 'taken', name: 'Taken' });
  const snap = JSON.stringify(hub.store.data);
  assertHttp(await api('POST', '/api/profiles', { name: 'X', copyFrom: 'ghost' }), 404, 'NOT_FOUND', 'copyFrom');
  assertHttp(await api('POST', '/api/profiles', { name: 'X', layout: 'ghost' }), 404, 'NOT_FOUND', 'layout');
  assertHttp(await api('POST', '/api/profiles', { id: 'taken', name: 'X' }), 409, 'CONFLICT', 'id taken');
  const bad = {
    'id with capitals': { id: 'Bad', name: 'X' },
    'id with a space': { id: 'a b', name: 'X' },
    'empty name': { name: '' },
    'name 61 chars': { name: 'x'.repeat(61) },
    'name missing': {},
    'bad action in a scene': { name: 'X', scenes: [{ id: 's', name: 'S', actions: [{ type: 'effect', n: 11 }] }] },
    'unknown action type in a schedule': { name: 'X', schedules: [{ id: 'h', name: 'H', enabled: false, time: '07:00', days: [], actions: [{ type: 'explode' }] }] },
    'scenes not a list': { name: 'X', scenes: 'nope' },
    'station with an ftp url': { name: 'X', stations: [{ id: 'r', name: 'R', url: 'ftp://x.invalid/r' }] },
    'station without a url': { name: 'X', stations: [{ id: 'r', name: 'R' }] },
    'playlist with a bad uri': { name: 'X', playlists: [{ id: 'p', name: 'P', uri: 'not a uri' }] },
    'theme accent not #rrggbb': { name: 'X', theme: { accent: 'orange' } },
    'theme accent #fff': { name: 'X', theme: { accent: '#fff' } },
  };
  for (const [label, body] of Object.entries(bad)) assertHttp(await api('POST', '/api/profiles', body), 400, null, label);
  assert.equal(JSON.stringify(hub.store.data), snap, 'a rejected POST stores nothing');
  await ok('POST', '/api/profiles', { name: 'Edge', theme: { accent: '#A1b2C3' }, stations: [{ id: 'r', name: 'R', url: 'http://x.invalid/r' }] });
});

test('S05 PUT /api/profiles/:id replaces the given fields, all-or-nothing; 404 for an unknown profile or layout', async (t) => {
  const { api, ok, hub } = await boot(t);
  await ok('POST', '/api/profiles', HALLOWEEN());
  const put = await ok('PUT', '/api/profiles/halloween', { name: 'Spooky season', scenes: [{ id: 'new', name: 'New', actions: [{ type: 'effect', n: 2 }] }] });
  assert.equal(put.name, 'Spooky season');
  assert.deepEqual(ids(put.scenes), ['new']);
  assert.deepEqual(ids(put.schedules), ['dusk'], 'lists not given are kept');
  assert.deepEqual(put.theme, { accent: '#ff7a00' });
  const snap = JSON.stringify(hub.store.data);
  assertHttp(await api('PUT', '/api/profiles/halloween', { name: 'Renamed', scenes: [{ id: 'bad', name: 'Bad', actions: [{ type: 'relay', ch: 9, on: true }] }] }), 400, null, 'bad action');
  assertHttp(await api('PUT', '/api/profiles/halloween', { name: '' }), 400, null, 'empty name');
  assertHttp(await api('PUT', '/api/profiles/halloween', { name: 'Renamed', layout: 'ghost' }), 404, 'NOT_FOUND', 'unknown layout');
  assert.equal(JSON.stringify(hub.store.data), snap, 'nothing applied');
  assertHttp(await api('PUT', '/api/profiles/ghost', { name: 'X' }), 404, 'NOT_FOUND');
  assertHttp(await api('GET', '/api/profiles/ghost'), 404, 'NOT_FOUND');
});

test('S05 DELETE /api/profiles/:id: 409 PROFILE_LAST for the only profile, 409 PROFILE_ACTIVE for the active one, else removed', async (t) => {
  const { api, ok } = await boot(t);
  assertHttp(await api('DELETE', '/api/profiles/default'), 409, 'PROFILE_LAST');
  await ok('POST', '/api/profiles', { id: 'x', name: 'X' });
  assertHttp(await api('DELETE', '/api/profiles/default'), 409, 'PROFILE_ACTIVE');
  await ok('DELETE', '/api/profiles/x');
  assert.deepEqual(ids(await ok('GET', '/api/profiles')), ['default']);
  assertHttp(await api('DELETE', '/api/profiles/x'), 404, 'NOT_FOUND');
  await ok('POST', '/api/profiles', { id: 'y', name: 'Y' });
  await ok('POST', '/api/profiles/y/activate');
  await ok('DELETE', '/api/profiles/default');
  assert.deepEqual(ids(await ok('GET', '/api/profiles')), ['y']);
  assertHttp(await api('DELETE', '/api/profiles/y'), 409, 'PROFILE_LAST');
});

// ===================================================================================== activation
test('S05 activate Halloween -> Christmas in one call: scenes, schedules and stations all switch; {activeProfile, previous, changed}', async (t) => {
  const { ok } = await seasons(t);
  const before = await ok('GET', '/api/state');
  assert.equal(profileShown(before, 'before'), 'halloween');
  const r = await ok('POST', '/api/profiles/christmas/activate');
  assert.deepEqual(r, { activeProfile: 'christmas', previous: 'halloween', changed: true });
  const after = await ok('GET', '/api/state');
  assert.equal(profileShown(after, 'after'), 'christmas');
  assert.deepEqual(ids(after.scenes), ['christmas-scene']);
  assert.deepEqual(after.schedules.map((s) => s.name), ['Christmas dusk']);
  assert.deepEqual(ids(after.stations), ['christmas-radio']);
  assert.deepEqual(after.theme, { accent: '#d62828' });
  assert.deepEqual(after.playlists, []);
  assert.deepEqual(after.profiles.map((p) => [p.id, p.active]), [['default', false], ['halloween', false], ['christmas', true]]);
  // The v0.1 list routes follow the active profile.
  assert.deepEqual(ids(await ok('GET', '/api/scenes')), ['christmas-scene']);
  assert.deepEqual((await ok('GET', '/api/schedules')).map((s) => s.name), ['Christmas dusk']);
  assert.deepEqual(ids(await ok('GET', '/api/stations')), ['christmas-radio']);
});

test('S05 activating the active profile is {changed:false} with no event; an unknown id is 404 and changes nothing', async (t) => {
  const { api, ok, events, hub } = await seasons(t);
  const got = events('profile-activated');
  assert.deepEqual(await ok('POST', '/api/profiles/halloween/activate'), { activeProfile: 'halloween', previous: 'halloween', changed: false });
  const snap = JSON.stringify(hub.store.data);
  assertHttp(await api('POST', '/api/profiles/ghost/activate'), 404, 'NOT_FOUND');
  assert.equal(JSON.stringify(hub.store.data), snap);
  await wait(50);
  assert.equal(got.length, 0, 'no event');
});

test('S05 activation publishes profile-activated once with {at, from, to, name}; listeners already see the new profile', async (t) => {
  const { ok, hub } = await seasons(t);
  const { EVENTS } = await import('../src/events.js');
  assert.equal(EVENTS.PROFILE_ACTIVATED, 'profile-activated');
  const got = [];
  hub.on('profile-activated', (e) => got.push({ e, seen: { activeProfile: hub.store.data.activeProfile, scenes: hub.store.data.scenes, schedules: hub.store.data.schedules, stations: hub.store.data.stations } }));
  await ok('POST', '/api/profiles/christmas/activate');
  await wait(50);
  assert.equal(got.length, 1, 'published once');
  const { e, seen } = got[0];
  assert.deepEqual(Object.keys(e).sort(), ['at', 'from', 'name', 'to']);
  assert.equal(typeof e.at, 'number');
  assert.deepEqual({ from: e.from, to: e.to, name: e.name }, { from: 'halloween', to: 'christmas', name: 'Christmas' });
  assert.equal(profileShown(seen, 'inside the listener'), 'christmas');
});

test('S05 activation reaches /ws clients as a state frame carrying activeProfile and the new lists', async (t) => {
  const { ok, app } = await seasons(t);
  const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
  const frames = [];
  ws.on('message', (m) => frames.push(JSON.parse(String(m))));
  t.after(() => ws.terminate());
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  const deadline = Date.now() + 3000;
  while (!frames.length && Date.now() < deadline) await wait(10);
  assert.equal(frames[0]?.state?.activeProfile, 'halloween', 'connect frame');
  await ok('POST', '/api/profiles/christmas/activate');
  let frame;
  while (!(frame = frames.find((f) => f.state?.activeProfile === 'christmas')) && Date.now() < deadline + 3000) await wait(10);
  assert.ok(frame, 'a state frame with activeProfile christmas arrived');
  assert.deepEqual(Object.keys(frame), ['type', 'state'], 'no new WS message type');
  assert.equal(frame.type, 'state');
  assert.equal(profileShown(frame.state, 'ws frame'), 'christmas');
});

test('S05 activateProfile is one synchronous block: the store is all-new the moment it returns, never half-switched', async (t) => {
  const { hub } = await seasons(t);
  assert.equal(typeof hub.activateProfile, 'function', 'Hub#activateProfile is missing');
  const seen = [];
  const look = (when) => { const d = hub.store.data; seen.push({ when, s: { activeProfile: d.activeProfile, scenes: d.scenes, schedules: d.schedules, stations: d.stations } }); };
  queueMicrotask(() => look('microtask queued before'));
  const r = hub.activateProfile('christmas');
  look('sync after return');
  queueMicrotask(() => look('microtask 1 after'));
  queueMicrotask(() => queueMicrotask(() => look('microtask 2 after')));
  assert.ok(!(r && typeof r.then === 'function'), 'activateProfile returns a plain object, not a promise');
  assert.deepEqual(r, { activeProfile: 'christmas', previous: 'halloween', changed: true });
  await wait(20);
  for (const { when, s } of seen) assert.equal(profileShown(s, when), 'christmas', when);
});

test('S05 concurrent HTTP requests around an activation see all-old or all-new, never a mix', async (t) => {
  const { api } = await seasons(t);
  for (let round = 0; round < 6; round++) {
    const target = round % 2 === 0 ? 'christmas' : 'halloween';
    const reqs = [];
    for (let i = 0; i < 8; i++) reqs.push(api('GET', '/api/state'));
    reqs.push(api('POST', `/api/profiles/${target}/activate`));
    for (let i = 0; i < 8; i++) reqs.push(api('GET', '/api/state'));
    const results = await Promise.all(reqs);
    for (const [i, r] of results.entries()) {
      assert.equal(r.status, 200, JSON.stringify(r.body));
      if (!Array.isArray(r.body?.scenes)) continue; // the activate response itself
      const shown = profileShown(r.body, `round ${round} request ${i}`);
      const active = r.body.profiles.filter((p) => p.active).map((p) => p.id);
      assert.deepEqual(active, [shown], 'profiles[].active agrees');
      assert.deepEqual(r.body.theme, { accent: shown === 'halloween' ? '#ff7a00' : '#d62828' }, 'theme agrees');
    }
    const last = await api('GET', '/api/state');
    assert.equal(last.body.activeProfile, target);
  }
});

test('S05 /api/scenes, /api/schedules and /api/stations CRUD act on the active profile only', async (t) => {
  const { ok } = await seasons(t, { activate: 'christmas' });
  await ok('POST', '/api/scenes', { id: 'snow', name: 'Snow', actions: [{ type: 'effect', n: 8 }] });
  await ok('POST', '/api/stations', { id: 'carols', name: 'Carols', url: 'https://x.invalid/carols' });
  await ok('DELETE', '/api/schedules/dusk');
  const xmas = await ok('GET', '/api/profiles/christmas');
  assert.deepEqual(ids(xmas.scenes), ['christmas-scene', 'snow']);
  assert.deepEqual(ids(xmas.stations), ['christmas-radio', 'carols']);
  assert.deepEqual(xmas.schedules, []);
  const hw = await ok('GET', '/api/profiles/halloween');
  assert.deepEqual(ids(hw.scenes), ['halloween-scene']);
  assert.deepEqual(ids(hw.stations), ['halloween-radio']);
  assert.deepEqual(ids(hw.schedules), ['dusk']);
});

test('S05 the active profile is saved and survives a restart', async (t) => {
  const { ok, hub, dataDir } = await seasons(t);
  await ok('POST', '/api/profiles/christmas/activate');
  hub.store.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'lumitunes.json'), 'utf8'));
  assert.equal(saved.activeProfile, 'christmas');
  for (const k of ['scenes', 'schedules', 'stations']) assert.equal(Object.hasOwn(saved, k), false, `no top-level ${k}`);
  const { Store } = await import('../src/store.js');
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-s05-restart-'));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  fs.copyFileSync(path.join(dataDir, 'lumitunes.json'), path.join(copy, 'lumitunes.json'));
  const again = new Store(copy);
  assert.equal(again.data.activeProfile, 'christmas');
  assert.deepEqual(ids(again.data.scenes), ['christmas-scene']);
});

test('S05 schedules re-arm on activation: the incoming profile fires this minute; A -> B -> A does not fire A twice', async (t) => {
  const { ok, hub, sim } = await seasons(t);
  const now = new Date(FAR);
  assert.equal(hhmmOf(now), TIME);
  const count = (n) => sim.recorder.entries.filter((e) => e.cmd === EFFECT(n)).length;
  hub.tickSchedules(now);
  await sim.recorder.waitFor(EFFECT(3));
  hub.tickSchedules(now);
  await wait(250);
  assert.equal(count(3), 1, 'Halloween dusk fired once');

  await ok('POST', '/api/profiles/christmas/activate');
  hub.tickSchedules(new Date(now.getTime() + 15000)); // the next 15 s tick, same minute
  await sim.recorder.waitFor(EFFECT(9));
  await wait(250);
  assert.equal(count(9), 1, 'Christmas dusk (same schedule id) fired on the next tick');

  await ok('POST', '/api/profiles/halloween/activate');
  hub.tickSchedules(new Date(now.getTime() + 30000));
  await ok('POST', '/api/profiles/christmas/activate');
  hub.tickSchedules(new Date(now.getTime() + 45000));
  await wait(300);
  assert.equal(count(3), 1, 'Halloween did not fire again in the same minute');
  assert.equal(count(9), 1, 'Christmas did not fire again in the same minute');

  hub.tickSchedules(new Date(now.getTime() + 24 * 3600 * 1000)); // next day, same time: fires again
  await sim.recorder.waitFor((e) => e.cmd === EFFECT(9) && count(9) === 2);
});

test('S05 an in-flight scene keeps its profile when another profile is activated mid-run (nested scene lookups too)', async (t) => {
  const env = await boot(t);
  const { ok, sim, api } = env;
  await ok('POST', '/api/profiles', {
    id: 'halloween', name: 'Halloween',
    scenes: [
      { id: 'show', name: 'Show', actions: [{ type: 'effect', n: 3 }, { type: 'wait', seconds: 0.4 }, { type: 'scene', id: 'inner' }] },
      { id: 'inner', name: 'Inner', actions: [{ type: 'effect', n: 4 }] },
    ],
  });
  await ok('POST', '/api/profiles', { id: 'christmas', name: 'Christmas', scenes: [{ id: 'inner', name: 'Inner', actions: [{ type: 'effect', n: 9 }] }] });
  await ok('POST', '/api/profiles/halloween/activate');
  sim.recorder.clear();
  const run = api('POST', '/api/scenes/show/run');
  await sim.recorder.waitFor(EFFECT(3));
  await ok('POST', '/api/profiles/christmas/activate');
  const r = await run;
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await wait(200);
  const effects = sim.recorder.entries.filter((e) => /MODE CHOICE/.test(e.cmd)).map((e) => e.cmd);
  assert.deepEqual(effects, [EFFECT(3), EFFECT(4)], 'the nested scene came from Halloween, not Christmas');
});

// ===================================================================================== state keys and render
test('S05 /api/state: profiles summaries, props, layouts, and theme/playlists of the active profile', async (t) => {
  const { ok } = await seasons(t);
  const s = await ok('GET', '/api/state');
  assert.equal(s.activeProfile, 'halloween');
  assert.deepEqual(s.profiles.find((p) => p.id === 'halloween'), { id: 'halloween', name: 'Halloween', layout: null, theme: { accent: '#ff7a00' }, active: true, counts: { scenes: 1, schedules: 1, stations: 1, playlists: 1 } });
  assert.deepEqual(s.theme, { accent: '#ff7a00' });
  assert.deepEqual(s.playlists, [{ id: 'spooky', name: 'Spooky', uri: 'spotify://playlist/spooky' }]);
  assert.deepEqual(s.props, []);
  assert.deepEqual(s.layouts, []);
  const keys = Object.keys(s);
  assert.deepEqual(keys.slice(-6), ['activeProfile', 'profiles', 'props', 'layouts', 'theme', 'playlists'], 'appended after ma, in this order');
});

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const stubGlobal = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

test('S05 frontend: the single-unit render is unchanged with the new state keys present (every view, real Store + Hub)', async (t) => {
  const mem = new Map();
  stubGlobal('localStorage', { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) });
  stubGlobal('location', { hash: '#home', search: '' });
  const imp = (f) => import(pathToFileURL(path.join(PUBLIC, f)).href);
  const core = await imp('js/core.js');
  const renderMod = await imp('js/render.js');
  for (const f of fs.readdirSync(path.join(PUBLIC, 'js', 'views')).filter((x) => x.endsWith('.js')).sort()) await imp(`js/views/${f}`);

  const { Store } = await import('../src/store.js');
  const { Hub } = await import('../src/hub.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-s05-render-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  store.save = () => {};
  const library = { tracks: new Map(), scanning: false, scannedAt: null, get: () => undefined, list: () => [], scan: async () => {} };
  const hub = new Hub({ store, library, port: 0 });
  let st;
  try { st = JSON.parse(JSON.stringify(hub.state())); } finally { hub.dispose(); }
  const NEW = ['activeProfile', 'profiles', 'props', 'layouts', 'theme', 'playlists'];
  for (const k of NEW) assert.ok(k in st, `state has ${k}`);
  assert.deepEqual(ids(st.scenes), ['party', 'relax', 'all-off'], 'scenes still mean the active profile');
  const without = Object.fromEntries(Object.entries(st).filter(([k]) => !NEW.includes(k)));

  const render = (state, route, tab) => {
    core.setState(structuredClone(state));
    if (tab) core.ui.tab = tab;
    globalThis.location.hash = `#${route}`;
    return renderMod.viewHtml(route);
  };
  for (const route of ['home', 'light', 'music', 'routines', 'settings']) {
    for (const tab of route === 'music' ? ['library', 'sources', 'radio', 'queue'] : [null]) {
      const label = `${route}${tab ? `/${tab}` : ''}`;
      const html = render(st, route, tab);
      assert.equal(typeof html, 'string', label);
      assert.ok(html.length > 20, `${label} rendered nothing`);
      assert.doesNotMatch(html, /undefined|\[object Object\]|NaN/, `${label}: unrendered value`);
      assert.equal(html, render(without, route, tab), `${label}: the new keys change nothing in the UI`);
    }
  }
});
