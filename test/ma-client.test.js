// S03 T2: Music Assistant client (src/ma/client.js) against sim/ma-mock.js, acceptance A1-A7 (design §2, §8).
//  - "T1 ma-mock:" and "protocol:" tests cover the mock and src/ma/protocol.js. They must pass now.
//  - "A1".."A7" tests fail until B2 lands src/ma/client.js. The module is imported dynamically so a missing
//    module fails each test with a clear message instead of the whole file.
//
// Timing (S01 lesson): backoff is asserted exactly under fake timers with an injected WebSocketImpl and `random`;
// the real-socket stop()/restart() test only uses lower bounds (timers never fire early) and loose upper bounds.
//
// Test hooks this file relies on beyond the design's interface (resolved ambiguities, see the T2 report):
//  - `client.pendingCount`: number of requests in the pending map (A6 "the pending map is empty").
//  - `status.nextRetryAt` / `status.since` are Date.now() epoch ms; in `reconnecting`, `status.attempt` is the n
//    used in delay(n), starting at 1 for the first retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startMaMock, maPlayer } from '../sim/ma-mock.js';
import { DEFAULT_SIM_UUID } from '../sim/simulator.js';
import { CMD, EVT, ERROR_CODE, DEFAULT_PATH, MA_MIN_VERSION, parseFrame, buildCommand, compareVersions, normalizeUdn } from '../src/ma/protocol.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const clientModule = await import('../src/ma/client.js').catch((e) => ({ loadError: e }));
function mod() {
  assert.ok(!clientModule.loadError, `src/ma/client.js failed to load: ${clientModule.loadError?.message}`);
  return clientModule;
}

// Distinctive secrets: A7 checks that neither ever appears in a status, payload or error the client produces.
const TOKEN = 'tok-S3CRET-a1b2c3d4e5f60718293a4b5c';
const WRONG = 'tok-WR0NG-ffeeddccbbaa99887766554433';
const SECRETS = [TOKEN, WRONG];
/** Everything the client handed us: serialized statuses, ready/event payloads, error messages/details, results. */
const observed = [];
const observe = (kind, v) => observed.push({ kind, text: typeof v === 'string' ? v : JSON.stringify(v) ?? String(v) });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await pred()) return; await wait(5); }
  assert.fail(`timed out after ${ms} ms waiting for ${what}`);
}

const PLAYERS = [
  maPlayer({ id: DEFAULT_SIM_UUID, name: 'LiteTunes', ip: '127.0.0.1' }),
  maPlayer({ id: 'chromecast_kitchen', name: 'Kitchen', provider: 'chromecast', available: false, ip: '10.0.0.9', model: 'Nest', manufacturer: 'Google' }),
];

const FAST_BACKOFF = { baseMs: 30, maxMs: 200, jitter: 0, resetAfterMs: 10000 };
const FAST_TIMEOUTS = { openMs: 1000, infoMs: 1000, authMs: 1000, requestMs: 2000, pingMs: 60000, pongMs: 2000 };

async function mockFor(t, opts = {}) {
  const m = await startMaMock({ players: PLAYERS, ...opts });
  t.after(() => m.close());
  return m;
}

/** A client with fast defaults, recording every status (with arrival time `_t`), ready payload and event. */
function mk(t, { backoff, timeouts, ...opts } = {}) {
  const { MaClient } = mod();
  const c = new MaClient({ backoff: { ...FAST_BACKOFF, ...backoff }, timeouts: { ...FAST_TIMEOUTS, ...timeouts }, ...opts });
  const h = { c, statuses: [], events: [], ready: [] };
  c.on('status', (s) => { h.statuses.push({ ...s, _t: Date.now() }); observe('status', s); });
  c.on('ready', (i) => { h.ready.push(i); observe('ready', i); });
  c.on('event', (e) => { h.events.push(e); observe('event', e); });
  t.after(async () => { observe('final status', c.status); await c.stop().catch(() => {}); });
  return h;
}
/** Status entries where the state changed (the first one included). */
const transitions = (h) => h.statuses.filter((s, i) => i === 0 || s.state !== h.statuses[i - 1].state);
const states = (h) => transitions(h).map((s) => s.state);
const waitState = (h, state, ms = 3000, from = 0) =>
  waitFor(() => h.statuses.slice(from).some((s) => s.state === state), ms, `state '${state}' (seen: ${states(h).join(' -> ')})`);
const lastOf = (h, state) => [...h.statuses].reverse().find((s) => s.state === state);

/** Await a rejection with MaError `code`. Records message/details for the A7 leak check. */
async function rejectsMa(promise, code, why) {
  const { MaError } = mod();
  let err;
  try { const v = await promise; observe('result', v); } catch (e) { err = e; }
  assert.ok(err, `${why}: expected a rejection with ${code}`);
  observe('error.message', err.message);
  observe('error.details', err.details ?? '');
  assert.ok(err instanceof MaError, `${why}: expected MaError, got ${err?.constructor?.name}: ${err?.message}`);
  assert.equal(err.code, code, `${why}: code (message: ${err.message})`);
  return err;
}

/** No queueing while not connected: rejects with some MaError (the design names no code for this). */
async function rejectsAnyMa(promise, why) {
  const { MaError } = mod();
  const err = await Promise.race([promise.then(() => null, (e) => e), wait(200).then(() => 'pending')]);
  assert.notEqual(err, 'pending', `${why}: must reject at once, not queue`);
  assert.ok(err instanceof MaError, `${why}: expected MaError, got ${err?.constructor?.name}: ${err?.message}`);
  assert.match(err.code, /^MA_/);
  observe('error.message', err.message);
  return err;
}

const STATUS_KEYS = ['state', 'code', 'message', 'serverVersion', 'schemaVersion', 'serverId', 'since', 'attempt', 'nextRetryAt'];

// ===================================================================================== T1: the mock itself

/** A raw ws client against the mock: collects frames, sends commands. */
async function rawClient(t, url, headers = {}) {
  const ws = new WebSocket(url, { headers });
  const frames = [];
  ws.on('message', (d) => frames.push(JSON.parse(String(d))));
  t.after(() => ws.terminate());
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let seq = 0;
  const send = (command, args) => {
    const id = `r${++seq}`;
    ws.send(JSON.stringify(buildCommand(id, command, args)));
    return id;
  };
  const reply = (id, ms = 2000) => waitFor(() => frames.some((f) => f.message_id === id), ms, `reply ${id}`).then(() => frames.find((f) => f.message_id === id));
  return { ws, frames, send, reply };
}

test('T1 ma-mock: server info first, players/all, echo, unknown command, events from setPlayers/emit', async (t) => {
  const mock = await mockFor(t, { version: '2.6.1', schemaVersion: 27 });
  assert.match(mock.url, new RegExp(`^ws://127\\.0\\.0\\.1:${mock.port}${DEFAULT_PATH}$`));
  const r = await rawClient(t, mock.url);
  await waitFor(() => r.frames.length >= 1, 2000, 'server info');
  const info = parseFrame(JSON.stringify(r.frames[0]));
  assert.equal(info.kind, 'info');
  assert.equal(info.info.server_version, '2.6.1');
  assert.equal(info.info.schema_version, 27);
  for (const k of ['server_id', 'min_supported_schema_version', 'base_url', 'onboard_done']) assert.ok(k in info.info, k);

  const all = await r.reply(r.send(CMD.PLAYERS_ALL));
  assert.deepEqual(all.result, PLAYERS);
  assert.deepEqual((await r.reply(r.send('echo', { n: 7 }))).result, { n: 7 });
  const bad = await r.reply(r.send('nope/what'));
  assert.equal(bad.error_code, ERROR_CODE.UNKNOWN_COMMAND);
  assert.equal(parseFrame(JSON.stringify(bad)).kind, 'error');
  assert.deepEqual(mock.received.map((x) => x.command), [CMD.PLAYERS_ALL, 'echo', 'nope/what']);

  const n = r.frames.length;
  mock.setPlayers([{ ...PLAYERS[0], available: false }, maPlayer({ id: 'new_one', ip: '10.0.0.3' })]);
  await waitFor(() => r.frames.length >= n + 3, 2000, 'three player events');
  const evs = r.frames.slice(n).map((f) => [f.event, f.object_id]);
  assert.deepEqual(evs.sort(), [[EVT.PLAYER_ADDED, 'new_one'], [EVT.PLAYER_REMOVED, PLAYERS[1].player_id], [EVT.PLAYER_UPDATED, DEFAULT_SIM_UUID]].sort());
  mock.emit('custom_event', 'x1', { a: 1 });
  await waitFor(() => r.frames.some((f) => f.event === 'custom_event'), 2000, 'custom event');
  assert.deepEqual(parseFrame(JSON.stringify(r.frames.at(-1))), { kind: 'event', event: 'custom_event', objectId: 'x1', data: { a: 1 } });
});

test('T1 ma-mock: auth in command mode and header mode; the connections log', async (t) => {
  const cmdMock = await mockFor(t, { token: TOKEN });
  const a = await rawClient(t, cmdMock.url);
  const failed = await a.reply(a.send(CMD.AUTH, { token: WRONG }));
  assert.ok(failed.error_code, 'wrong token -> error reply');
  const ok = await a.reply(a.send(CMD.AUTH, { token: TOKEN }));
  assert.ok('result' in ok, 'right token -> result');
  assert.ok('result' in (await a.reply(a.send(CMD.PLAYERS_ALL))), 'authenticated -> players/all works');

  const b = await rawClient(t, cmdMock.url);
  const closed = new Promise((res) => b.ws.once('close', (code) => res(code)));
  const req = await b.reply(b.send(CMD.PLAYERS_ALL));
  assert.equal(req.error_code, ERROR_CODE.AUTH_REQUIRED, 'unauthenticated command -> AUTH_REQUIRED');
  assert.equal(await closed, 4001, 'then the mock closes with 4001');

  const hdrMock = await mockFor(t, { token: TOKEN, authMode: 'header' });
  const status = (headers) => new Promise((res) => {
    const ws = new WebSocket(hdrMock.url, { headers });
    ws.once('unexpected-response', (_req, resp) => { res(resp.statusCode); ws.terminate(); });
    ws.once('open', () => { res(101); ws.terminate(); });
    ws.once('error', () => {});
  });
  assert.equal(await status({}), 401);
  assert.equal(await status({ Authorization: `Bearer ${WRONG}` }), 401);
  assert.equal(await status({ Authorization: `Bearer ${TOKEN}` }), 101);
  assert.deepEqual(hdrMock.connections.map((c) => [c.accepted, c.status]), [[false, 401], [false, 401], [true, 101]]);
  assert.equal(hdrMock.connections[2].headers.authorization, `Bearer ${TOKEN}`);
});

test('T1 ma-mock: stop/restart on the same port, dropAll, mutePongs, failNext, holdNext, reorderReplies, rawInfo', async (t) => {
  const mock = await mockFor(t);
  const port = mock.port;
  const r = await rawClient(t, mock.url);
  const closed = new Promise((res) => r.ws.once('close', (code) => res(code)));
  await mock.stop();
  assert.equal(await closed, 1006, 'stop() drops open sockets');
  await assert.rejects(new Promise((res, rej) => { const ws = new WebSocket(mock.url); ws.once('open', res); ws.once('error', rej); }), /ECONNREFUSED/);
  await mock.restart();
  assert.equal(mock.port, port);
  const r2 = await rawClient(t, mock.url);

  const pong = (ws) => new Promise((res) => { const tm = setTimeout(() => res(false), 150); ws.once('pong', () => { clearTimeout(tm); res(true); }); ws.ping(); });
  assert.equal(await pong(r2.ws), true, 'pongs by default');
  mock.mutePongs(true);
  assert.equal(await pong(r2.ws), false, 'muted');
  mock.mutePongs(false);

  mock.failNext(CMD.PLAYERS_ALL, 42, 'boom');
  const f = await r2.reply(r2.send(CMD.PLAYERS_ALL));
  assert.deepEqual([f.error_code, f.details], [42, 'boom']);
  assert.ok('result' in (await r2.reply(r2.send(CMD.PLAYERS_ALL))), 'failNext is one-shot');

  mock.holdNext('echo');
  const held = r2.send('echo', { n: 1 });
  const answered = r2.send('echo', { n: 2 });
  await r2.reply(answered);
  await wait(50);
  assert.equal(r2.frames.some((x) => x.message_id === held), false, 'held command gets no reply');

  mock.reorderReplies(true);
  const i1 = r2.send('echo', { n: 1 });
  const i2 = r2.send('echo', { n: 2 });
  await r2.reply(i1);
  await r2.reply(i2);
  const order = r2.frames.filter((x) => x.message_id === i1 || x.message_id === i2).map((x) => x.message_id);
  assert.deepEqual(order, [i2, i1], 'replies reversed');
  assert.deepEqual(mock.sent.slice(-2).map((x) => x.message_id), [i2, i1], 'sent log shows the wire order');
  mock.reorderReplies(false);

  const c2 = new Promise((res) => r2.ws.once('close', (code) => res(code)));
  assert.equal(mock.dropAll(4321), 1);
  assert.equal(await c2, 4321);

  const garbled = await mockFor(t, { rawInfo: 'not json {' });
  const g = new WebSocket(garbled.url);
  t.after(() => g.terminate());
  const first = await new Promise((res, rej) => { g.once('message', (d) => res(String(d))); g.once('error', rej); });
  assert.equal(first, 'not json {');
  assert.equal(parseFrame(first).kind, 'unknown');
});

test('T1 ma-mock: CLI serves the default sim player and honours MA_MOCK_* env vars', async (t) => {
  const child = spawn(process.execPath, [path.join(ROOT, 'sim', 'ma-mock.js')], {
    env: { ...process.env, MA_MOCK_PORT: '0', MA_MOCK_HOST: '127.0.0.1', MA_MOCK_TOKEN: TOKEN, MA_MOCK_VERSION: '2.7.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no startup line within 5 s; stdout: ${out}`)), 5000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = /(ws:\/\/\S+\/ws)/.exec(out);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`mock exited ${code}; stdout: ${out}`)); });
  });
  assert.equal(out.includes(TOKEN), false, 'the CLI never prints the token');
  const r = await rawClient(t, url);
  await waitFor(() => r.frames.length >= 1, 2000, 'info');
  assert.equal(r.frames[0].server_version, '2.7.1');
  await r.reply(r.send(CMD.AUTH, { token: TOKEN }));
  const all = await r.reply(r.send(CMD.PLAYERS_ALL));
  assert.equal(all.result.length, 1);
  assert.equal(all.result[0].player_id, DEFAULT_SIM_UUID, 'the demo player is the simulator UDN, so the demo auto-maps');
});

// ===================================================================================== protocol.js (pure)

test('protocol: parseFrame classifies info/result/error/event/unknown and never throws', () => {
  assert.equal(parseFrame(JSON.stringify({ server_id: 'x', server_version: '2.6.0', schema_version: 26 })).kind, 'info');
  assert.deepEqual(parseFrame('{"message_id":"3","result":[1]}'), { kind: 'result', id: '3', result: [1] });
  assert.deepEqual(parseFrame('{"message_id":"4","error_code":9,"details":"d"}'), { kind: 'error', id: '4', errorCode: 9, details: 'd' });
  assert.deepEqual(parseFrame('{"event":"player_added","object_id":"p","data":{}}'), { kind: 'event', event: 'player_added', objectId: 'p', data: {} });
  for (const junk of ['', 'nope', '[]', 'null', '42', '{"x":1}']) assert.equal(parseFrame(junk).kind, 'unknown', junk);
  assert.deepEqual(buildCommand(5, 'players/all'), { message_id: '5', command: 'players/all' });
  assert.deepEqual(buildCommand('6', 'auth', { token: 'x' }), { message_id: '6', command: 'auth', args: { token: 'x' } });
  assert.ok(Object.isFrozen(CMD) && Object.isFrozen(EVT));
});

test('A3 protocol: compareVersions table (numeric, pre-release ignored, unparsable -> null)', () => {
  const table = [
    ['2.5.0', '2.5.0', 0], ['2.5.1', '2.5.0', 1], ['2.4.9', '2.5.0', -1], ['2.10.0', '2.9.0', 1], ['3.0.0', '2.99.99', 1],
    ['2.5.0b3', '2.5.0', 0], ['2.5.0-beta.1', '2.5.0', 0], ['2.6.0.dev2024', '2.5.0', 1], ['2.4.0rc1', '2.5.0', -1],
    ['2.5', '2.5.0', 0], ['10.0.0', '9.9.9', 1],
    ['dev', '2.5.0', null], ['', '2.5.0', null], [undefined, '2.5.0', null], [null, '2.5.0', null], ['2.5.0', 'x', null],
  ];
  for (const [a, b, want] of table) assert.equal(compareVersions(a, b), want, `compareVersions(${JSON.stringify(a)}, ${JSON.stringify(b)})`);
  assert.equal(MA_MIN_VERSION, '2.5.0');
  assert.equal(normalizeUdn('UUID:ABC-def'), 'abc-def');
  assert.equal(normalizeUdn('uuid:5a1e'), '5a1e');
  assert.equal(normalizeUdn('dlna_uuid:5A1E'), 'dlna_uuid:5a1e', 'only a leading uuid: is stripped; suffix matching handles prefixes');
  assert.equal(normalizeUdn(null), '');
});

// ===================================================================================== A1 connect

test('A1 connect with a token: connecting -> authenticating -> connected; auth first; players/all resolves', async (t) => {
  const mock = await mockFor(t, { token: TOKEN, version: '2.6.1', schemaVersion: 27 });
  const h = mk(t, { url: mock.url, token: TOKEN });
  assert.equal(h.c.status.state, 'idle', 'constructed -> idle');
  for (const k of STATUS_KEYS) assert.ok(k in h.c.status, `status has ${k}`);
  h.c.start();
  h.c.start(); // idempotent
  await waitState(h, 'connected');
  assert.deepEqual(states(h), ['connecting', 'authenticating', 'connected']);
  const s = h.c.status;
  assert.equal(s.serverVersion, '2.6.1');
  assert.equal(s.schemaVersion, 27);
  assert.equal(s.serverId, 'ma-mock-0001');
  assert.equal(s.code, null);
  assert.equal(s.nextRetryAt, null);
  assert.equal(h.ready.length, 1, 'ready once');
  assert.equal(h.ready[0].server_version, '2.6.1', 'ready carries the server info');
  assert.equal(mock.connections.length, 1, 'start() twice opens one socket');
  assert.equal(mock.received[0].command, CMD.AUTH, 'auth is the first command');
  assert.deepEqual(mock.received[0].args, { token: TOKEN });
  assert.equal(mock.connections[0].headers.authorization, `Bearer ${TOKEN}`, 'Bearer header on the upgrade too');

  const players = await h.c.request(CMD.PLAYERS_ALL);
  observe('result', players);
  assert.deepEqual(players, PLAYERS);
  const ids = mock.received.map((r) => r.message_id);
  assert.ok(ids.every((id) => typeof id === 'string'), 'message ids are strings');
  assert.equal(new Set(ids).size, ids.length, 'message ids are unique');
});

test('A1 connect without a token: no Bearer header, players/all is the first command; events reach the client', async (t) => {
  const mock = await mockFor(t);
  const h = mk(t, { url: mock.url });
  h.c.start();
  await waitState(h, 'connected');
  assert.deepEqual(states(h), ['connecting', 'authenticating', 'connected']);
  assert.equal(mock.connections[0].headers.authorization, undefined);
  assert.equal(mock.received[0].command, CMD.PLAYERS_ALL);
  assert.equal(mock.received.some((r) => r.command === CMD.AUTH), false);

  mock.emit(EVT.PLAYER_UPDATED, DEFAULT_SIM_UUID, { ...PLAYERS[0], available: false });
  await waitFor(() => h.events.length >= 1, 2000, 'event');
  assert.deepEqual(h.events[0], { event: EVT.PLAYER_UPDATED, objectId: DEFAULT_SIM_UUID, data: { ...PLAYERS[0], available: false } });
});

test('A1 out-of-order replies are matched by message_id; an unknown id is ignored', async (t) => {
  const mock = await mockFor(t);
  const h = mk(t, { url: mock.url });
  h.c.start();
  await waitState(h, 'connected');
  mock.reorderReplies(true);
  const [a, b, c] = await Promise.all([h.c.request('echo', { n: 1 }), h.c.request('echo', { n: 2 }), h.c.request('echo', { n: 3 })]);
  assert.deepEqual([a, b, c], [{ n: 1 }, { n: 2 }, { n: 3 }]);
  const sentIds = mock.sent.slice(-3).map((x) => x.message_id);
  const reqIds = mock.received.filter((r) => r.command === 'echo').map((r) => r.message_id);
  assert.deepEqual(sentIds, [...reqIds].reverse(), 'the mock really answered in reverse order');
  mock.reorderReplies(false);

  // Replies with ids the client never used: ignored, the connection is unaffected.
  const before = h.statuses.length;
  mock.sendRaw({ message_id: '999999', result: 'stray' });
  mock.sendRaw({ message_id: '999998', error_code: 3, details: 'stray error' });
  assert.deepEqual(await h.c.request('echo', { n: 4 }), { n: 4 });
  assert.equal(h.statuses.length, before, 'no status change from stray replies');
  assert.equal(h.c.status.state, 'connected');
});

test('A1 testConnection: ok result with mapped players, one shot, always closes', async (t) => {
  const { testConnection } = mod();
  const mock = await mockFor(t, { token: TOKEN, version: '2.6.2', schemaVersion: 28 });
  const r = await testConnection({ url: mock.url, token: TOKEN });
  observe('testConnection', r);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.serverVersion, '2.6.2');
  assert.equal(r.schemaVersion, 28);
  assert.deepEqual(r.players, [
    { id: DEFAULT_SIM_UUID, name: 'LiteTunes', provider: 'dlna', available: true },
    { id: 'chromecast_kitchen', name: 'Kitchen', provider: 'chromecast', available: false },
  ]);
  await waitFor(() => mock.openSockets === 0, 2000, 'testConnection closes its socket');
  assert.equal(mock.connections.length, 1);
});

// ===================================================================================== A2 auth

for (const authMode of ['command', 'header']) {
  test(`A2 bad token (${authMode} mode) -> failed/MA_AUTH_FAILED, no retry within 3x baseMs; reconnectNow() leaves failed`, async (t) => {
    const mock = await mockFor(t, { token: TOKEN, authMode });
    const h = mk(t, { url: mock.url, token: WRONG, backoff: { baseMs: 40 } });
    h.c.start();
    await waitState(h, 'failed');
    const s = h.c.status;
    assert.equal(s.code, 'MA_AUTH_FAILED', s.message);
    assert.equal(s.nextRetryAt, null);
    assert.equal(typeof s.message, 'string');
    await wait(3 * 40 + 60);
    assert.equal(mock.connections.length, 1, 'no new connection after failed');
    assert.equal(h.c.status.state, 'failed', 'still failed');
    await waitFor(() => mock.openSockets === 0, 2000, 'socket closed after auth failure');
    await rejectsAnyMa(h.c.request(CMD.PLAYERS_ALL), 'request while failed (no queueing)');

    mock.setToken(WRONG); // the server now accepts the client's token
    const from = h.statuses.length;
    h.c.reconnectNow();
    await waitState(h, 'connected', 3000, from);
    assert.equal(h.c.status.code, null);
  });

  test(`A2 no token against a token server (${authMode} mode) -> failed/MA_AUTH_REQUIRED`, async (t) => {
    const mock = await mockFor(t, { token: TOKEN, authMode });
    const h = mk(t, { url: mock.url, backoff: { baseMs: 40 } });
    h.c.start();
    await waitState(h, 'failed');
    assert.equal(h.c.status.code, 'MA_AUTH_REQUIRED', h.c.status.message);
    await wait(3 * 40 + 60);
    assert.equal(mock.connections.length, 1, 'no retry');
  });
}

test('A2 testConnection with a bad token -> {ok:false, code:MA_AUTH_FAILED}; no token -> MA_AUTH_REQUIRED', async (t) => {
  const { testConnection } = mod();
  const mock = await mockFor(t, { token: TOKEN });
  const bad = await testConnection({ url: mock.url, token: WRONG });
  observe('testConnection', bad);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'MA_AUTH_FAILED');
  assert.equal(typeof bad.message, 'string');
  const none = await testConnection({ url: mock.url });
  observe('testConnection', none);
  assert.equal(none.code, 'MA_AUTH_REQUIRED');
  await waitFor(() => mock.openSockets === 0, 2000, 'sockets closed');
});

// ===================================================================================== A3 version

test('A3 old server -> failed/MA_VERSION_TOO_OLD, socket closed, no auth sent, no retry', async (t) => {
  const mock = await mockFor(t, { token: TOKEN, version: '2.4.9' });
  const h = mk(t, { url: mock.url, token: TOKEN, backoff: { baseMs: 40 } });
  h.c.start();
  await waitState(h, 'failed');
  assert.equal(h.c.status.code, 'MA_VERSION_TOO_OLD', h.c.status.message);
  assert.equal(h.c.status.serverVersion, '2.4.9', 'the version is reported so the UI can show it');
  await waitFor(() => mock.openSockets === 0, 2000, 'socket closed');
  await wait(3 * 40 + 60);
  assert.equal(mock.connections.length, 1, 'no retry');
  assert.equal(mock.received.some((r) => r.command === CMD.AUTH), false, 'the version gate runs before auth');
});

test('A3 version gate on a live server: pre-release and unparsable versions connect; minVersion is honoured', async (t) => {
  const mock = await mockFor(t);
  const cases = [
    ['2.5.0', null, 'connected'], ['2.5.0b3', null, 'connected'], ['2.10.0', null, 'connected'],
    ['2.4.99', null, 'failed'], ['2.6.0', '2.7.0', 'failed'], ['2.7.0rc1', '2.7.0', 'connected'],
  ];
  for (const [version, minVersion, want] of cases) {
    mock.setVersion(version);
    const h = mk(t, { url: mock.url, ...(minVersion ? { minVersion } : {}) });
    h.c.start();
    await waitFor(() => ['connected', 'failed'].includes(h.c.status.state), 3000, `${version}: settle`);
    assert.equal(h.c.status.state, want, `${version} vs ${minVersion ?? MA_MIN_VERSION}`);
    if (want === 'failed') assert.equal(h.c.status.code, 'MA_VERSION_TOO_OLD');
    await h.c.stop();
  }
  mock.setVersion('dev-build');
  const h = mk(t, { url: mock.url });
  h.c.start();
  await waitState(h, 'connected');
  assert.equal(h.c.status.message, 'Unknown server version');
  assert.equal(h.c.status.serverVersion, 'dev-build');
});

test('A3 testConnection against an old server -> MA_VERSION_TOO_OLD', async (t) => {
  const { testConnection } = mod();
  const mock = await mockFor(t, { version: '2.0.0' });
  const r = await testConnection({ url: mock.url });
  observe('testConnection', r);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'MA_VERSION_TOO_OLD');
  await waitFor(() => mock.openSockets === 0, 2000, 'socket closed');
});

// ===================================================================================== A4 drop

test('A4 dropAll(): pending requests reject MA_DROPPED (not replayed) -> reconnecting -> connected; events flow again', async (t) => {
  const mock = await mockFor(t, { token: TOKEN });
  const h = mk(t, { url: mock.url, token: TOKEN });
  h.c.start();
  await waitState(h, 'connected');
  mock.holdNext('echo', 2);
  const p1 = h.c.request('echo', { n: 1 });
  const p2 = h.c.request('echo', { n: 2 });
  await waitFor(() => mock.received.filter((r) => r.command === 'echo').length === 2, 2000, 'both requests reach the mock');
  const from = h.statuses.length;
  mock.dropAll();
  await rejectsMa(p1, 'MA_DROPPED', 'pending 1');
  await rejectsMa(p2, 'MA_DROPPED', 'pending 2');
  assert.equal(h.c.pendingCount, 0);
  await waitState(h, 'connected', 3000, from);
  const seq = transitions({ statuses: h.statuses.slice(from) }).map((s) => s.state);
  assert.equal(seq[0], 'reconnecting', `first transition after the drop: ${seq.join(' -> ')}`);
  assert.equal(h.statuses.slice(from).find((s) => s.state === 'reconnecting').code, 'MA_DROPPED');
  assert.equal(seq.at(-1), 'connected');
  assert.equal(h.c.status.code, null, 'code cleared once connected');
  assert.equal(mock.received.filter((r) => r.command === 'echo').length, 2, 'nothing replayed');

  const n = h.events.length;
  mock.emit(EVT.PLAYER_ADDED, 'p9', maPlayer({ id: 'p9' }));
  await waitFor(() => h.events.length > n, 2000, 'event after reconnect');
  assert.equal(h.events.at(-1).objectId, 'p9');
  assert.deepEqual(await h.c.request('echo', { n: 3 }), { n: 3 });
});

// ===================================================================================== A5 backoff

/**
 * An injectable WebSocketImpl with the `ws` client surface (EventEmitter + addEventListener). It never touches the
 * network or timers: events are delivered on microtasks, so mock.timers controls all timing.
 * server.mode: 'refuse' (error ECONNREFUSED + close 1006) or 'accept' (open, then MA server info; replies to
 * every command with a result; answers pings).
 */
function fakeWsImpl() {
  const server = { mode: 'refuse', created: [] };
  const EMPTY = Buffer.alloc(0);
  class FakeWs extends EventEmitter {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    CONNECTING = 0; OPEN = 1; CLOSING = 2; CLOSED = 3;
    constructor(url, opts = {}) {
      super();
      this.url = String(url); this.opts = opts; this.readyState = 0; this.sent = [];
      server.created.push({ t: Date.now(), ws: this });
      const mode = server.mode;
      queueMicrotask(() => (mode === 'refuse' ? this.#refuse() : this.#accept()));
    }
    #fire(type, ...args) {
      if (type === 'error' && this.listenerCount('error') === 0) return;
      this.emit(type, ...args);
    }
    addEventListener(type, fn) {
      this.on(type, (...a) => {
        if (type === 'message') fn({ type, data: String(a[0]) });
        else if (type === 'close') fn({ type, code: a[0], reason: String(a[1] ?? '') });
        else if (type === 'error') fn({ type, error: a[0], message: a[0]?.message });
        else fn({ type });
      });
    }
    removeEventListener() {}
    #refuse() {
      this.readyState = 3;
      this.#fire('error', Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }));
      this.#fire('close', 1006, EMPTY);
    }
    #accept() {
      this.readyState = 1;
      this.#fire('open');
      this.#msg({ server_id: 'fake', server_version: '2.6.0', schema_version: 26, min_supported_schema_version: 24, base_url: 'http://fake', onboard_done: true });
    }
    #msg(obj) { if (this.readyState === 1) this.#fire('message', Buffer.from(JSON.stringify(obj)), false); }
    send(data, a, b) {
      const cb = typeof a === 'function' ? a : b;
      const m = JSON.parse(String(data));
      this.sent.push(m);
      queueMicrotask(() => this.#msg({ message_id: m.message_id, result: m.command === CMD.PLAYERS_ALL ? [] : { ok: true } }));
      cb?.();
    }
    ping() { queueMicrotask(() => this.readyState === 1 && this.#fire('pong', EMPTY)); }
    pong() {}
    close(code = 1000) {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      queueMicrotask(() => { this.readyState = 3; this.#fire('close', code, EMPTY); });
    }
    terminate() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      queueMicrotask(() => this.#fire('close', 1006, EMPTY));
    }
  }
  return { FakeWs, server };
}

/** Fake clock over setTimeout/setInterval/Date (performance.now pinned to it). tick(ms) also drains I/O-free callbacks. */
function fakeClock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const drain = async () => { for (let i = 0; i < 20; i++) { await new Promise((r) => setImmediate(r)); } };
  const tick = async (ms) => { for (let i = 0; i < ms; i++) { t.mock.timers.tick(1); await drain(); } };
  return { drain, tick, tickTo: async (at) => { while (Date.now() < at) await tick(1); } };
}

const delayFor = (n, r, { baseMs, maxMs, jitter }) => Math.min(maxMs, baseMs * 2 ** (n - 1)) * (1 - jitter + 2 * jitter * r);

for (const r of [0, 1, 0.5]) {
  test(`A5 backoff (fake clock, random=${r}): delay(n) = min(max, base*2^(n-1)) * (1 - j + 2j*r), capped`, async (t) => {
    const { MaClient } = mod();
    const clock = fakeClock(t);
    const { FakeWs, server } = fakeWsImpl();
    const backoff = { baseMs: 20, maxMs: 100, jitter: 0.2, resetAfterMs: 10000 };
    const c = new MaClient({ url: 'ws://ma.test:8095/ws', WebSocketImpl: FakeWs, backoff, random: () => r, timeouts: { ...FAST_TIMEOUTS, pingMs: 1e9 } });
    const statuses = [];
    c.on('status', (s) => { statuses.push({ ...s, _t: Date.now() }); observe('status', s); });
    t.after(() => c.stop().catch(() => {}));
    c.start();
    await clock.drain();
    assert.equal(server.created.length, 1, 'start() opens one socket at once');
    assert.equal(server.created[0].ws.url, 'ws://ma.test:8095/ws');
    for (let n = 1; n <= 7; n++) {
      const want = delayFor(n, r, backoff);
      const s = statuses.filter((x) => x.state === 'reconnecting').at(-1);
      assert.ok(s, `attempt ${n}: a reconnecting status`);
      assert.equal(s.code, 'MA_UNREACHABLE', `attempt ${n}: code`);
      assert.equal(s.attempt, n, `attempt ${n}: status.attempt`);
      assert.ok(Math.abs(s.nextRetryAt - (s._t + want)) <= 1, `attempt ${n}: nextRetryAt ${s.nextRetryAt - s._t} ms ahead, want ${want}`);
      // Measured from the moment the client entered reconnecting (s._t, fake clock), not from the last tick.
      const count = server.created.length;
      const due = s._t + want;
      await clock.tickTo(Math.ceil(due) - 1);
      assert.equal(server.created.length, count, `attempt ${n}: no socket before ${want} ms`);
      await clock.tickTo(Math.ceil(due) + 1);
      assert.equal(server.created.length, count + 1, `attempt ${n}: one new socket at ${want} ms`);
    }
    // The last three delays are the cap.
    assert.equal(delayFor(5, r, backoff), delayFor(7, r, backoff));
  });
}

test('A5 attempt resets only after staying connected for resetAfterMs (fake clock)', async (t) => {
  const { MaClient } = mod();
  const clock = fakeClock(t);
  const { FakeWs, server } = fakeWsImpl();
  server.mode = 'accept';
  const backoff = { baseMs: 20, maxMs: 1000, jitter: 0, resetAfterMs: 500 };
  const c = new MaClient({ url: 'ws://ma.test:8095/ws', WebSocketImpl: FakeWs, backoff, random: () => 0.5, timeouts: { ...FAST_TIMEOUTS, pingMs: 1e9 } });
  const statuses = [];
  c.on('status', (s) => { statuses.push({ ...s, _t: Date.now() }); observe('status', s); });
  t.after(() => c.stop().catch(() => {}));
  const lastRetry = () => { const s = statuses.filter((x) => x.state === 'reconnecting').at(-1); return { attempt: s.attempt, ahead: s.nextRetryAt - s._t }; };
  const dropAfter = async (ms) => {
    assert.equal(c.status.state, 'connected', 'connected before the drop');
    await clock.tick(ms);
    server.created.at(-1).ws.terminate();
    await clock.drain();
  };
  /** Tick 1 ms at a time until connected, so "connected for N ms" below is measured from the real connect time. */
  const untilConnected = async (maxMs) => {
    for (let i = 0; i <= maxMs && c.status.state !== 'connected'; i++) await clock.tick(1);
    assert.equal(c.status.state, 'connected', `reconnected within ${maxMs} ms`);
  };
  c.start();
  await clock.drain();
  assert.equal(c.status.state, 'connected');

  // A server that accepts and then drops: attempt keeps growing, so no tight loop.
  await dropAfter(10);
  assert.deepEqual(lastRetry(), { attempt: 1, ahead: 20 });
  await untilConnected(21);
  await dropAfter(499);
  assert.deepEqual(lastRetry(), { attempt: 2, ahead: 40 }, 'connected for less than resetAfterMs: no reset');
  await untilConnected(41);
  await dropAfter(100);
  assert.deepEqual(lastRetry(), { attempt: 3, ahead: 80 });
  await untilConnected(81);
  await dropAfter(501);
  assert.deepEqual(lastRetry(), { attempt: 1, ahead: 20 }, 'connected for resetAfterMs: reset');
});

test('A5 real sockets: mock stop() then restart() on the same port; spacing follows the formula; cap reached', async (t) => {
  const mock = await mockFor(t);
  const backoff = { baseMs: 20, maxMs: 80, jitter: 0.2, resetAfterMs: 10000 };
  const h = mk(t, { url: mock.url, backoff, random: () => 1 });
  h.c.start();
  await waitState(h, 'connected');
  const from = h.statuses.length;
  await mock.stop();
  await waitFor(() => h.statuses.slice(from).filter((s) => s.state === 'reconnecting').length >= 5, 5000, 'five retries');
  const port = mock.port;
  await mock.restart();
  assert.equal(mock.port, port);
  await waitState(h, 'connected', 5000, from);

  const tr = transitions({ statuses: h.statuses.slice(from) });
  const retries = tr.map((s, i) => [s, tr[i + 1]]).filter(([s]) => s.state === 'reconnecting');
  assert.ok(retries.length >= 5);
  retries.forEach(([s, next], i) => {
    const n = i + 1;
    const want = delayFor(n, 1, backoff);
    assert.equal(s.attempt, n, `retry ${n}: attempt`);
    assert.equal(s.code, i === 0 ? 'MA_DROPPED' : 'MA_UNREACHABLE', `retry ${n}: code`);
    const ahead = s.nextRetryAt - s._t;
    assert.ok(ahead <= want + 1 && ahead >= want - 5, `retry ${n}: nextRetryAt is ${ahead} ms ahead, want ${want}`);
    assert.ok(next, `retry ${n}: followed by connecting`);
    assert.equal(next.state, 'connecting');
    const gap = next._t - s._t;
    // A timer never fires early (1 ms rounding allowed); the upper bound is loose for loaded CI.
    assert.ok(gap >= want - 2 && gap <= want + 250, `retry ${n}: gap ${gap} ms, want ${want}`);
  });
  assert.ok(Math.abs(delayFor(retries.length, 1, backoff) - backoff.maxMs * 1.2) < 1e-6, 'the cap was reached');
});

// ===================================================================================== A6 faults

test('A6 request timeout -> MA_TIMEOUT and the pending map is empty; failNext -> MA_COMMAND_FAILED with maCode', async (t) => {
  const mock = await mockFor(t);
  const h = mk(t, { url: mock.url, timeouts: { requestMs: 80 } });
  h.c.start();
  await waitState(h, 'connected');
  assert.equal(h.c.pendingCount, 0);

  mock.holdNext('echo');
  const t0 = Date.now();
  const p = h.c.request('echo', { n: 1 }, { timeoutMs: 50 });
  assert.equal(h.c.pendingCount, 1, 'one pending while in flight');
  await rejectsMa(p, 'MA_TIMEOUT', 'per-request timeout');
  assert.ok(Date.now() - t0 >= 48, 'not before timeoutMs');
  assert.equal(h.c.pendingCount, 0, 'the timed-out entry is deleted');

  mock.holdNext('echo');
  await rejectsMa(h.c.request('echo', {}), 'MA_TIMEOUT', 'default requestMs');
  assert.equal(h.c.pendingCount, 0);
  assert.equal(h.c.status.state, 'connected', 'a request timeout does not drop the connection');

  mock.failNext(CMD.PLAYERS_ALL, 42, 'Player boom');
  const e = await rejectsMa(h.c.request(CMD.PLAYERS_ALL), 'MA_COMMAND_FAILED', 'failNext');
  assert.equal(e.maCode, 42);
  assert.match(e.message + (e.details ?? ''), /Player boom/);
  assert.equal(h.c.pendingCount, 0);
  assert.equal(h.c.status.state, 'connected');
  assert.deepEqual(await h.c.request('echo', { ok: 1 }), { ok: 1 }, 'still usable');
});

test('A6 no queueing: request() while idle rejects at once and sends nothing', async (t) => {
  const mock = await mockFor(t);
  const h = mk(t, { url: mock.url });
  await rejectsAnyMa(h.c.request(CMD.PLAYERS_ALL), 'request while idle');
  assert.equal(mock.connections.length, 0);
  assert.equal(h.c.pendingCount, 0);
});

test('A6 mutePongs -> terminate -> MA_DROPPED, then reconnect once pongs resume', async (t) => {
  const mock = await mockFor(t);
  const h = mk(t, { url: mock.url, timeouts: { pingMs: 40, pongMs: 40 } });
  h.c.start();
  await waitState(h, 'connected');
  await wait(300); // control: with pongs, several ping rounds pass without a drop
  assert.deepEqual(states(h), ['connecting', 'authenticating', 'connected'], 'no drop while pongs arrive');
  const from = h.statuses.length;
  mock.mutePongs(true);
  await waitState(h, 'reconnecting', 2000, from);
  assert.equal(h.statuses.slice(from).find((s) => s.state === 'reconnecting').code, 'MA_DROPPED');
  mock.mutePongs(false);
  await waitState(h, 'connected', 3000, from);
});

for (const [label, opts, timeouts] of [
  ['garbled first frame', { rawInfo: 'garbage{{' }, {}],
  ['a JSON first frame that is not server info', { rawInfo: '{"hello":"world"}' }, {}],
  ['no server info within infoMs', { sendInfo: false }, { infoMs: 60 }],
]) {
  test(`A6 ${label} -> reconnecting/MA_PROTOCOL`, async (t) => {
    const mock = await mockFor(t, opts);
    const h = mk(t, { url: mock.url, timeouts, backoff: { baseMs: 1000 } });
    h.c.start();
    await waitState(h, 'reconnecting', 3000);
    assert.equal(lastOf(h, 'reconnecting').code, 'MA_PROTOCOL');
    assert.equal(states(h).includes('connected'), false);
    await waitFor(() => mock.openSockets === 0, 2000, 'the client closed the socket');
  });
}

test('A6 auth reply missing within authMs -> reconnecting/MA_TIMEOUT', async (t) => {
  const mock = await mockFor(t, { token: TOKEN });
  mock.holdNext(CMD.AUTH);
  const h = mk(t, { url: mock.url, token: TOKEN, timeouts: { authMs: 60 }, backoff: { baseMs: 1000 } });
  h.c.start();
  await waitState(h, 'reconnecting', 3000);
  assert.equal(lastOf(h, 'reconnecting').code, 'MA_TIMEOUT');
});

test('A6 stop(): pending requests reject MA_STOPPED; stop() while reconnecting leaves no timers and no new connections', async (t) => {
  const mock = await mockFor(t);
  const timersBefore = process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;
  const h = mk(t, { url: mock.url, backoff: { baseMs: 150, maxMs: 150 } });
  h.c.start();
  await waitState(h, 'connected');
  mock.holdNext('echo');
  const p = h.c.request('echo', {});
  await waitFor(() => mock.received.some((r) => r.command === 'echo'), 2000, 'echo sent');
  await h.c.stop();
  await rejectsMa(p, 'MA_STOPPED', 'pending at stop');
  assert.equal(h.c.status.state, 'idle');
  assert.equal(h.c.pendingCount, 0);

  h.c.start();
  await waitState(h, 'connected', 3000, h.statuses.length - 1);
  await mock.stop();
  const from = h.statuses.length;
  await waitState(h, 'reconnecting', 2000, from);
  await h.c.stop();
  assert.equal(h.c.status.state, 'idle');
  assert.equal(h.c.status.nextRetryAt, null);
  const conns = mock.connections.length;
  const nStatus = h.statuses.length;
  await mock.restart();
  await wait(3 * 150 + 100);
  assert.equal(mock.connections.length, conns, 'no connection after stop()');
  assert.equal(h.statuses.length, nStatus, 'no status after stop()');
  const timersAfter = process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;
  assert.ok(timersAfter <= timersBefore, `no timers left: ${timersBefore} before, ${timersAfter} after`);
});

// ===================================================================================== A7 hygiene

test('A7 normalizeUrl table; userinfo, other schemes and missing hosts -> MaError MA_BAD_URL', () => {
  const { normalizeUrl, MaError } = mod();
  const ok = [
    ['ma.local', 'ws://ma.local:8095/ws'],
    ['ma.local:8095', 'ws://ma.local:8095/ws'],
    ['192.168.1.5', 'ws://192.168.1.5:8095/ws'],
    ['192.168.1.5:9000', 'ws://192.168.1.5:9000/ws'],
    ['http://h:8095', 'ws://h:8095/ws'],
    ['http://h:8095/', 'ws://h:8095/ws'],
    ['http://h', 'ws://h:8095/ws'],
    ['https://h:8443', 'wss://h:8443/ws'],
    ['ws://h:8095/ws', 'ws://h:8095/ws'],
    ['wss://h:9443/ws', 'wss://h:9443/ws'],
    ['WS://MA.Local:8095/ws', 'ws://ma.local:8095/ws'],
  ];
  for (const [input, want] of ok) assert.equal(normalizeUrl(input), want, `normalizeUrl(${JSON.stringify(input)})`);
  const bad = ['', '   ', 'ftp://h', 'file:///etc/passwd', 'ws://user:pw@h:8095/ws', 'http://tok@h:8095', 'https://a:b@h', 'http://', 'ws://', 'javascript:alert(1)', 42, null, undefined];
  for (const input of bad) {
    assert.throws(() => normalizeUrl(input), (e) => {
      assert.ok(e instanceof MaError, `${JSON.stringify(input)}: MaError, got ${e?.constructor?.name}`);
      assert.equal(e.code, 'MA_BAD_URL', `${JSON.stringify(input)}: code`);
      return true;
    }, `normalizeUrl(${JSON.stringify(input)}) throws`);
  }
});

test('A7 redaction: the token never appears in a status, payload, result or error; the mock saw the Bearer header', async (t) => {
  // Fresh traffic in this test too, so it also stands alone under --test-name-pattern.
  const mock = await mockFor(t, { token: TOKEN });
  const h = mk(t, { url: mock.url, token: TOKEN });
  h.c.start();
  await waitState(h, 'connected');
  assert.equal(mock.connections[0].headers.authorization, `Bearer ${TOKEN}`, 'Bearer header on the upgrade');
  assert.deepEqual(mock.received[0].args, { token: TOKEN }, 'auth command carries the token');
  // A server that echoes the token in an error must not get it into our errors.
  mock.failNext(CMD.PLAYERS_ALL, 7, `token ${TOKEN} rejected`);
  const e = await rejectsMa(h.c.request(CMD.PLAYERS_ALL), 'MA_COMMAND_FAILED', 'echoed token');
  assert.equal(e.message.includes(TOKEN), false, `message redacted: ${e.message}`);
  assert.equal(String(e.details ?? '').includes(TOKEN), false, 'details redacted');
  assert.equal(String(e.stack ?? '').includes(TOKEN), false, 'stack redacted');
  // The mock's auth error echoes the offered (wrong) token.
  const bad = mk(t, { url: mock.url, token: WRONG });
  bad.c.start();
  await waitState(bad, 'failed');
  observe('status', bad.c.status);
  assert.equal(JSON.stringify(bad.c.status).includes(WRONG), false, `status redacted: ${bad.c.status.message}`);
  observe('status', h.c.status);

  assert.ok(observed.length >= 10, `enough traffic observed (${observed.length})`);
  const leaks = observed.filter((o) => SECRETS.some((s) => o.text.includes(s)));
  assert.deepEqual(leaks, [], 'no token in anything the client produced across A1-A7');
  for (const c of [h.c, bad.c]) {
    assert.equal(JSON.stringify(c).includes(TOKEN) || JSON.stringify(c).includes(WRONG), false, 'JSON.stringify(client)');
    assert.equal(Object.values(c).some((v) => typeof v === 'string' && SECRETS.includes(v)), false, 'no public field holds the token');
  }
});
