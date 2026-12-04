// S03 T3: Music Assistant integration, acceptance A8-A11 (design §3-§5, §8).
// Server + LiteTunes simulator + sim/ma-mock.js, all on ephemeral ports. These fail until B1-B5 land: every
// failure should name a missing route (404 on /api/ma/*) or a missing state key.
//
// The server builds its MaClient with the design defaults (baseMs 1000, jitter 0.2), so a reconnect after a drop
// takes 0.8-1.2 s; waits below allow 6 s.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import { startSimulator } from '../sim/simulator.js';
import { startMaMock, maPlayer } from '../sim/ma-mock.js';
import { createServer } from '../src/server.js';
import { writeDataFile, deviceFor, apiClient, wait } from './helpers/sims.js';

const TOKEN = 'tok-S3CRET-integration-7f3e9a1c55d2b6';
const WRONG = 'tok-WR0NG-integration-0c4d8e2a91b7f3';
const SECRETS = [TOKEN, WRONG];

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await wait(25); }
  assert.fail(`timed out after ${ms} ms waiting for ${what}`);
}

/** A port nothing listens on. */
async function closedPort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

/**
 * Sim + server (+ optional mocks). Every API response body and /ws frame is kept as text for the leak checks.
 * One after-hook, in order: the server flushes the store into dir, so dir is removed last.
 */
async function setup(t, { ws = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-ma-'));
  const sim = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  const dataDir = path.join(dir, 'data');
  const file = writeDataFile(dataDir, { device: deviceFor(sim), publicBaseUrl: 'http://127.0.0.1:1' });
  const app = await createServer({ port: 0, dataDir, musicDir: path.join(dir, 'music') });
  const mocks = [];
  const extraSims = [];
  const texts = [];
  const frames = [];
  let socket = null;
  t.after(async () => {
    socket?.terminate();
    await app.close();
    await Promise.allSettled([...mocks.map((m) => m.close()), sim.close(), ...extraSims.map((s) => s.close())]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const raw = apiClient(app.port);
  const api = async (method, p, body) => {
    const r = await raw(method, p, body);
    texts.push(`${method} ${p} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r;
  };
  const ok = async (method, p, body) => {
    const r = await api(method, p, body);
    assert.ok(r.status >= 200 && r.status < 300, `${method} ${p} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const env = {
    dir, dataDir, file, sim, app, api, ok, texts, frames,
    async mock(opts = {}) { const m = await startMaMock(opts); mocks.push(m); return m; },
    async sim2(opts = {}) {
      const s = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1', uuid: 'uuid:5a1e7e00-11fe-4000-8000-0000000000b2', name: 'B (simulated)', ...opts });
      extraSims.push(s);
      return s;
    },
    status: async () => (await ok('GET', '/api/ma/status')).status,
    async waitMa(pred, ms, what) {
      return until(async () => { const ma = await ok('GET', '/api/ma/status'); return pred(ma) ? ma : null; }, ms, what);
    },
    /** Frames received after index `from` whose state.ma passes pred. */
    maFrames: (from = 0) => frames.slice(from).map((f) => f.json?.state?.ma).filter(Boolean),
  };
  // Guard: a clear failure when the MA routes are not there yet.
  const probe = await api('GET', '/api/ma/status');
  assert.equal(probe.status, 200, `GET /api/ma/status -> ${probe.status} ${JSON.stringify(probe.body)} (MA routes not implemented yet: B5)`);
  if (ws) {
    socket = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
    socket.on('message', (m) => { const text = String(m); let json = null; try { json = JSON.parse(text); } catch {} frames.push({ text, json }); });
    await new Promise((res, rej) => { socket.once('open', res); socket.once('error', rej); });
    await until(() => frames.length >= 1, 3000, 'first /ws frame');
  }
  return env;
}

/** No secret in any API body, /ws frame or extra text gathered so far. */
function assertNoSecrets(env, extra = []) {
  const all = [...env.texts, ...env.frames.map((f) => f.text), ...extra];
  for (const s of SECRETS) {
    const hit = all.find((x) => x.includes(s));
    assert.equal(hit, undefined, `a token leaked: ${hit?.slice(0, 300)}`);
  }
}

const PLAYER_KEYS = ['id', 'name', 'provider', 'available'];
const MA_KEYS = ['enabled', 'url', 'hasToken', 'status', 'players', 'mapping'];

// ===================================================================================== A8

test('A8 PUT /api/ma/settings -> connected; the token never leaves the server; the data file is 0600', async (t) => {
  const env = await setup(t, { ws: true });
  const mock = await env.mock({ token: TOKEN, players: [maPlayer({ id: 'p1', name: 'One' }), maPlayer({ id: 'p2', name: 'Two', available: false })] });

  const initial = await env.ok('GET', '/api/ma/status');
  for (const k of MA_KEYS) assert.ok(k in initial, `state.ma has ${k}`);
  assert.equal(initial.enabled, false, 'off by default');
  assert.equal(initial.hasToken, false);
  const state0 = await env.ok('GET', '/api/state');
  const keys0 = Object.keys(state0);
  // S05 appends its keys after `ma`; `ma` still follows `groups` directly.
  assert.equal(keys0[keys0.indexOf('groups') + 1], 'ma', 'state.ma follows groups');
  assert.deepEqual(keys0.slice(keys0.indexOf('ma') + 1), ['activeProfile', 'profiles', 'props', 'layouts', 'theme', 'playlists'], 'only the S05 keys follow ma');

  const put = await env.ok('PUT', '/api/ma/settings', { enabled: true, url: `127.0.0.1:${mock.port}`, token: TOKEN });
  assert.equal(put.enabled, true);
  assert.equal(put.url, mock.url, 'the URL is stored normalized');
  assert.equal(put.hasToken, true);
  assert.equal('token' in put, false, 'no token field in state.ma');

  const ma = await env.waitMa((m) => m.status.state === 'connected', 6000, 'connected');
  assert.equal(ma.status.code, null);
  assert.equal(ma.status.serverVersion, '2.6.0');
  assert.deepEqual(ma.players.map((p) => Object.keys(p).sort()), [PLAYER_KEYS.sort(), PLAYER_KEYS.sort()]);
  assert.deepEqual(ma.players.map((p) => [p.id, p.name, p.available]), [['p1', 'One', true], ['p2', 'Two', false]]);
  assert.equal(mock.connections.at(-1).headers.authorization, `Bearer ${TOKEN}`, 'the saved token is what the server sent');
  const st = await env.ok('GET', '/api/state');
  assert.equal(st.ma.status.state, 'connected');
  await until(() => env.maFrames().some((m) => m.status.state === 'connected'), 3000, '/ws frame with ma connected');

  // Bad-token run: the mock echoes the offered token in its auth error.
  await env.ok('PUT', '/api/ma/settings', { token: WRONG });
  const failed = await env.waitMa((m) => m.status.state === 'failed', 6000, 'failed');
  assert.equal(failed.status.code, 'MA_AUTH_FAILED');
  assert.equal(failed.hasToken, true);
  await env.ok('GET', '/api/state');
  await until(() => env.maFrames().some((m) => m.status.state === 'failed'), 3000, '/ws frame with ma failed');

  // Error bodies.
  const errs = [
    await env.api('PUT', '/api/ma/settings', { enabled: 'yes', token: TOKEN }),
    await env.api('PUT', '/api/ma/settings', { url: 'ftp://h', token: TOKEN }),
    await env.api('PUT', '/api/ma/settings', { url: 'ws://user:pw@h:8095/ws', token: TOKEN }),
    await env.api('PUT', '/api/ma/settings', { token: 7 }),
    await env.api('POST', '/api/ma/test', { url: 'ws://user:pw@h:8095/ws', token: TOKEN }),
  ];
  for (const e of errs) assert.equal(e.status, 400, JSON.stringify(e.body));
  const t1 = await env.ok('POST', '/api/ma/test', { url: mock.url, token: WRONG });
  assert.equal(t1.ok, false);
  assert.equal(t1.code, 'MA_AUTH_FAILED');

  // Data file: mode 0600 once it holds the secret; the token is stored server-side (plain text, §3).
  const saved = await until(() => {
    try { const j = JSON.parse(fs.readFileSync(env.file, 'utf8')); return j.ma?.token === WRONG ? j : null; } catch { return null; }
  }, 3000, 'the data file to hold the saved token');
  assert.equal(saved.ma.enabled, true);
  assert.equal(saved.ma.url, mock.url);
  assert.equal(fs.statSync(env.file).mode & 0o777, 0o600, `data file mode ${(fs.statSync(env.file).mode & 0o777).toString(8)}`);

  // Clearing the token.
  const cleared = await env.ok('PUT', '/api/ma/settings', { token: '' });
  assert.equal(cleared.hasToken, false);

  assert.ok(env.frames.length >= 3, 'some /ws traffic was checked');
  assertNoSecrets(env);
});

// ===================================================================================== A9

test('A9 POST /api/ma/test: ok / MA_AUTH_FAILED / MA_VERSION_TOO_OLD / MA_UNREACHABLE; saved token fallback; live link untouched', async (t) => {
  const env = await setup(t);
  const mock = await env.mock({ token: TOKEN, players: [maPlayer({ id: 'p1', name: 'One' }), maPlayer({ id: 'p2', name: 'Two' })] });
  const old = await env.mock({ version: '2.0.0' });
  const deadPort = await closedPort();

  await env.ok('PUT', '/api/ma/settings', { enabled: true, url: mock.url, token: TOKEN });
  const live = await env.waitMa((m) => m.status.state === 'connected', 6000, 'connected');
  const liveConnections = mock.connections.length;

  const good = await env.ok('POST', '/api/ma/test', { url: mock.url, token: TOKEN });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.serverVersion, '2.6.0');
  assert.deepEqual(good.players.map((p) => [p.id, p.name, p.provider, p.available]), [['p1', 'One', 'dlna', true], ['p2', 'Two', 'dlna', true]]);

  const bad = await env.ok('POST', '/api/ma/test', { url: mock.url, token: WRONG });
  assert.deepEqual([bad.ok, bad.code], [false, 'MA_AUTH_FAILED']);
  assert.equal(typeof bad.message, 'string');

  const tooOld = await env.ok('POST', '/api/ma/test', { url: old.url });
  assert.deepEqual([tooOld.ok, tooOld.code], [false, 'MA_VERSION_TOO_OLD']);

  const dead = await env.ok('POST', '/api/ma/test', { url: `ws://127.0.0.1:${deadPort}/ws` });
  assert.deepEqual([dead.ok, dead.code], [false, 'MA_UNREACHABLE']);

  const badUrl = await env.api('POST', '/api/ma/test', { url: 'ftp://nope' });
  assert.equal(badUrl.status, 400);

  // Omitted token -> the saved one; omitted url -> the saved one.
  const before = mock.received.filter((r) => r.command === 'auth').length;
  const fallback = await env.ok('POST', '/api/ma/test', { url: mock.url });
  assert.equal(fallback.ok, true, `saved token used: ${JSON.stringify(fallback)}`);
  const auths = mock.received.filter((r) => r.command === 'auth');
  assert.equal(auths.length, before + 1);
  assert.deepEqual(auths.at(-1).args, { token: TOKEN });
  const empty = await env.ok('POST', '/api/ma/test', {});
  assert.equal(empty.ok, true, `saved url and token used: ${JSON.stringify(empty)}`);

  // The live connection is unchanged: same state and since, no reconnect, and nothing was saved.
  const after = await env.ok('GET', '/api/ma/status');
  assert.equal(after.status.state, 'connected');
  assert.equal(after.status.since, live.status.since, 'no reconnect of the live client');
  assert.equal(after.url, mock.url);
  assert.equal(after.hasToken, true);
  assert.equal(mock.connections.length, liveConnections + 4, 'four test connections to this mock, no new live one');
  await until(() => mock.openSockets === 1, 3000, 'test sockets closed, the live one still open');
  const keep = await env.mock({ token: WRONG });
  const otherUrl = await env.ok('POST', '/api/ma/test', { url: keep.url, token: WRONG });
  assert.equal(otherUrl.ok, true);
  assert.equal((await env.ok('GET', '/api/ma/status')).url, mock.url, 'a test with other values saves nothing');
  assertNoSecrets(env);
});

// ===================================================================================== A10

test('A10 mapping: UDN auto-map, manual sticks across reconnect, 404/400, removing a unit drops its mapping', async (t) => {
  const env = await setup(t);
  const { sim } = env;
  const kitchen = maPlayer({ id: 'chromecast_kitchen', name: 'Kitchen', provider: 'chromecast', ip: '10.0.0.9' });
  const mock = await env.mock({ players: [maPlayer({ id: sim.uuid, name: 'LiteTunes', ip: '10.9.9.9' }), kitchen] });
  await env.ok('POST', '/api/outputs/manual', { location: sim.location });
  await env.ok('PUT', '/api/ma/settings', { enabled: true, url: mock.url });
  await env.waitMa((m) => m.status.state === 'connected', 6000, 'connected');

  const auto = await env.waitMa((m) => m.mapping.find((x) => x.device === 'main')?.playerId, 3000, 'main auto-mapped');
  assert.deepEqual(auto.mapping, [{ device: 'main', playerId: sim.uuid, playerName: 'LiteTunes', how: 'udn', ok: true, source: 'lumitunes' }]);
  assert.deepEqual(env.app.hub.store.data.ma.players.map(({ device, playerId, how }) => ({ device, playerId, how })),
    [{ device: 'main', playerId: sim.uuid, how: 'udn' }]);

  // Manual mapping.
  const manual = await env.ok('PUT', '/api/ma/mapping/main', { playerId: 'chromecast_kitchen' });
  assert.deepEqual(manual.mapping.find((x) => x.device === 'main'), { device: 'main', playerId: 'chromecast_kitchen', playerName: 'Kitchen', how: 'manual', ok: true, source: 'lumitunes' });
  assert.equal((await env.api('PUT', '/api/ma/mapping/nope', { playerId: 'chromecast_kitchen' })).status, 404, 'unknown device');
  assert.equal((await env.api('PUT', '/api/ma/mapping/main', { playerId: 'not_a_player' })).status, 400, 'unknown player while connected');
  assert.equal((await env.api('PUT', '/api/ma/mapping/main', { playerId: 5 })).status, 400, 'bad id');
  assert.equal((await env.api('PUT', '/api/ma/mapping/main', {})).status, 400, 'missing playerId');
  assert.equal((await env.ok('GET', '/api/ma/status')).mapping.find((x) => x.device === 'main').playerId, 'chromecast_kitchen', 'rejected PUTs changed nothing');

  // Across a drop + reconnect (player events and ready re-run auto-mapping) the manual mapping sticks.
  const conns = mock.connections.length;
  mock.dropAll();
  await until(() => mock.connections.length > conns, 6000, 'the server reconnects');
  // 'connected' is published before the player list is re-read, so wait for the row to be resolved too
  // (S05 flake hunt: asserting at 'connected' alone saw ok:false / playerName null under load).
  const back = await env.waitMa((m) => m.status.state === 'connected' && m.mapping.find((x) => x.device === 'main')?.ok, 6000, 'connected again with main resolved');
  assert.deepEqual(back.mapping.find((x) => x.device === 'main'), { device: 'main', playerId: 'chromecast_kitchen', playerName: 'Kitchen', how: 'manual', ok: true, source: 'lumitunes' });
  mock.setPlayers([maPlayer({ id: sim.uuid, name: 'LiteTunes (renamed)', ip: '10.9.9.9' }), kitchen]);
  await wait(200);
  await env.ok('POST', '/api/ma/reconnect');
  const again = await env.waitMa((m) => m.status.state === 'connected', 6000, 'connected after /api/ma/reconnect');
  assert.equal(again.mapping.find((x) => x.device === 'main').playerId, 'chromecast_kitchen', 'manual survives events and /api/ma/reconnect');
  assert.equal(again.mapping.find((x) => x.device === 'main').how, 'manual');

  // A second unit gets its own row; removing it drops its mapping (store and state).
  const simB = await env.sim2();
  const b = await env.ok('POST', '/api/devices', { name: 'B', host: '127.0.0.1', port: simB.udpPort, localPort: 0, tcpPort: simB.tcpPort });
  const withB = await env.waitMa((m) => m.mapping.some((x) => x.device === b.id), 3000, 'a mapping row for the new unit');
  assert.deepEqual(withB.mapping.map((x) => x.device), ['main', b.id], 'one row per unit, store order');
  await env.ok('PUT', `/api/ma/mapping/${b.id}`, { playerId: 'chromecast_kitchen' });
  assert.ok(env.app.hub.store.data.ma.players.some((x) => x.device === b.id), 'stored');
  await env.ok('DELETE', `/api/devices/${b.id}`);
  const gone = await env.ok('GET', '/api/ma/status');
  assert.deepEqual(gone.mapping.map((x) => x.device), ['main']);
  assert.equal(env.app.hub.store.data.ma.players.some((x) => x.device === b.id), false, 'removed from the store');
  assert.equal((await env.api('PUT', `/api/ma/mapping/${b.id}`, { playerId: 'chromecast_kitchen' })).status, 404, 'the removed unit is unknown');
});

test('A10 mapping by IP: a single player at the unit host -> how:ip; two IP matches -> no auto-map', async (t) => {
  const env = await setup(t);
  const ipA = maPlayer({ id: 'upnp_some_other_id', name: 'Speaker', ip: '127.0.0.1' });
  const ipB = maPlayer({ id: 'airplay_also_here', name: 'Also here', provider: 'airplay', ip: '127.0.0.1' });
  const far = maPlayer({ id: 'chromecast_kitchen', name: 'Kitchen', provider: 'chromecast', ip: '10.0.0.9' });
  // No renderer at the unit host is known to the hub, so the UDN step finds nothing.
  const mock = await env.mock({ players: [ipA, ipB, far] });
  await env.ok('PUT', '/api/ma/settings', { enabled: true, url: mock.url });
  const ma = await env.waitMa((m) => m.status.state === 'connected' && m.players.length === 3, 6000, 'connected with 3 players');
  await wait(200);
  const amb = (await env.ok('GET', '/api/ma/status')).mapping.find((x) => x.device === 'main');
  assert.equal(amb?.playerId ?? null, null, `two players at 127.0.0.1: no auto-map (got ${JSON.stringify(amb)}; first status ${ma.status.state})`);

  mock.setPlayers([ipA, far]); // player_removed event -> auto-mapping runs again
  const mapped = await env.waitMa((m) => m.mapping.find((x) => x.device === 'main')?.playerId, 3000, 'auto-map by IP after the event');
  assert.deepEqual(mapped.mapping.find((x) => x.device === 'main'), { device: 'main', playerId: 'upnp_some_other_id', playerName: 'Speaker', how: 'ip', ok: true, source: 'lumitunes' });
});

// ===================================================================================== A11

test('A11 drop and reconnect seen over /ws; an invalid settings PUT is all-or-nothing', async (t) => {
  const env = await setup(t, { ws: true });
  const mock = await env.mock({ token: TOKEN });

  const unconfigured = await env.api('PUT', '/api/ma/settings', { enabled: true });
  assert.equal(unconfigured.status, 400, `enabled with no URL -> 400 MA_NOT_CONFIGURED: ${JSON.stringify(unconfigured.body)}`);
  assert.equal((await env.ok('GET', '/api/ma/status')).enabled, false);

  await env.ok('PUT', '/api/ma/settings', { enabled: true, url: mock.url, token: TOKEN });
  await until(() => env.maFrames().some((m) => m.status.state === 'connected'), 6000, '/ws: connected');

  const mark = env.frames.length;
  mock.dropAll();
  await until(() => env.maFrames(mark).some((m) => m.status.state === 'connected'), 6000, '/ws: connected again');
  const seq = env.maFrames(mark).map((m) => m.status.state).filter((s, i, a) => i === 0 || s !== a[i - 1]);
  const ri = seq.indexOf('reconnecting');
  assert.ok(ri >= 0, `/ws showed reconnecting (seen: ${seq.join(' -> ')})`);
  assert.ok(seq.indexOf('connected', ri) > ri, `then connected (seen: ${seq.join(' -> ')})`);
  const rec = env.maFrames(mark).find((m) => m.status.state === 'reconnecting');
  assert.equal(rec.status.code, 'MA_DROPPED');
  assert.equal(typeof rec.status.nextRetryAt, 'number', 'reconnecting carries nextRetryAt for "Retrying in Ns"');

  // All or nothing: a valid new URL and token with a bad `enabled` change nothing at all.
  const before = await env.ok('GET', '/api/ma/status');
  const storeBefore = structuredClone(env.app.hub.store.data.ma);
  const conns = mock.connections.length;
  const bad = [
    { enabled: 'yes', url: 'ws://other.local:8095/ws', token: 'new-token-value' },
    { enabled: true, url: '', token: 'new-token-value' },
    { url: `ws://${'a'.repeat(500)}.local/ws` },
    { url: 'ws://other.local:8095/ws', token: 'x'.repeat(4097) },
    { url: 42 },
  ];
  for (const body of bad) {
    const r = await env.api('PUT', '/api/ma/settings', body);
    assert.equal(r.status, 400, `${JSON.stringify(body).slice(0, 80)} -> ${r.status} ${JSON.stringify(r.body)}`);
  }
  await wait(100);
  const after = await env.ok('GET', '/api/ma/status');
  assert.deepEqual([after.enabled, after.url, after.hasToken], [before.enabled, before.url, before.hasToken]);
  assert.equal(after.status.state, 'connected');
  assert.equal(after.status.since, before.status.since, 'the client was not restarted');
  assert.deepEqual(env.app.hub.store.data.ma, storeBefore, 'the stored ma block is unchanged');
  assert.equal(mock.connections.length, conns, 'no new connection');
  assertNoSecrets(env);
});
