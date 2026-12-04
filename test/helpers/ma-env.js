// Test helper for the S04 Music Assistant tests: Lumitunes server + LiteTunes simulator + sim/ma-mock.js on ephemeral ports.
// Not a test file (the `test/*.test.js` glob skips test/helpers/).
//
// The mock never touches the simulator's renderer, so every entry of `env.sim.renderer.calls` came from Lumitunes.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startSimulator, DEFAULT_SIM_UUID, DEFAULT_SIM_NAME } from '../../sim/simulator.js';
import { startMaMock, maPlayer } from '../../sim/ma-mock.js';
import { createServer } from '../../src/server.js';
import { apiClient, wait } from './sims.js';

export { DEFAULT_SIM_UUID, DEFAULT_SIM_NAME, maPlayer, wait };

/** The renderer calls that change what the speaker does. A passive Lumitunes sends none of them. */
export const MUTATING = Object.freeze(['SetAVTransportURI', 'Play', 'Pause', 'Seek', 'SetVolume', 'Stop']);

export const TOKEN = 'tok-S3CRET-s04-4f81c0d27ab9e655';

/** The UDN of the i-th extra unit's simulator (bootMa's `extraUnits`, in order). Use it for the MA mock's player list. */
export const extraSimUuid = (i) => `uuid:5a1e7e00-11fe-4000-8000-${(0xb0 + i).toString(16).padStart(12, '0')}`;

export async function until(fn, ms, what) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await wait(15); }
  assert.fail(`timed out after ${ms} ms waiting for ${what}`);
}

/** A port nothing listens on. */
export async function closedPort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

export function writeWav(file, seconds = 2) {
  const rate = 8000, n = rate * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(file, b);
}

/** A v2 unit entry pointing at a sim. */
export const unitFor = (id, name, sim) => ({ id, name, host: '127.0.0.1', port: sim.udpPort, localPort: 0, tcpPort: sim.tcpPort });

/**
 * Boot everything. Options:
 *  mock:    options for startMaMock (default: one player, the simulator's UDN, so the unit auto-maps).
 *  ma:      'connect' (default: enabled, address = the mock, waits until connected and mapped),
 *           'off' (ma.enabled false, mock address saved), 'offline' (enabled, address = a closed port).
 *  output:  true (default) selects the simulator's renderer through /api/outputs/manual (which also maps).
 *  sources: pre-seeded ma.sources.        mapped: pre-seed the mapping row (needed for 'offline').
 *  library: number of 2 s wav files in the music dir.
 *  extraUnits: [{id, name}] further units, each backed by its own simulator (sims in env.extraSims).
 *  token:   MA token to save (the mock must be started with the same one).
 * Returns env; everything is torn down in one after-hook (server first, then sims and mock, then the data dir).
 */
export async function bootMa(t, { mock: mockOpts = {}, ma = 'connect', output = true, sources, mapped = false, library = 0, extraUnits = [], token = '', hubOptions, rateLimits = { search: null, queuePlay: null } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-s04-'));
  const musicDir = path.join(dir, 'music');
  fs.mkdirSync(path.join(musicDir, 'Album'), { recursive: true });
  for (let i = 0; i < library; i++) writeWav(path.join(musicDir, 'Album', `track${i + 1}.wav`), 2);
  const sim = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  const extraSims = [];
  const devices = [unitFor('main', 'Main', sim)];
  for (const u of extraUnits) {
    const s = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1', uuid: extraSimUuid(extraSims.length), name: u.name });
    extraSims.push(s);
    devices.push(unitFor(u.id, u.name, s));
  }
  const mock = await startMaMock({ players: [maPlayer({ id: DEFAULT_SIM_UUID, name: DEFAULT_SIM_NAME })], ...mockOpts });
  const url = ma === 'offline' ? `ws://127.0.0.1:${await closedPort()}/ws` : mock.url;
  const maCfg = { enabled: ma !== 'off', url, token };
  if (sources) maCfg.sources = sources;
  if (mapped) maCfg.players = [{ device: 'main', playerId: DEFAULT_SIM_UUID, udn: DEFAULT_SIM_UUID.replace(/^uuid:/, ''), how: 'udn' }];
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'lumitunes.json'), JSON.stringify({ schemaVersion: 2, defaultDevice: 'main', devices, groups: [], ma: maCfg }));
  // Rate limits are off by default here: validation tables send more requests than a burst.
  // test/ratelimit.test.js covers the limits (pass `rateLimits: {}` for the defaults).
  const app = await createServer({ port: 0, dataDir, musicDir, hubOptions, rateLimits });
  const hub = app.hub;
  hub.store.data.publicBaseUrl = `http://127.0.0.1:${app.port}`;

  const texts = []; // every API response, for the secret checks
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
  const events = []; // everything on the bus, in order: {type, payload}
  for (const type of ['track-changed', 'state-changed', 'device-error', 'ma-status']) hub.on(type, (payload) => events.push({ type, payload, t: Date.now() }));
  const soap = []; // renderer calls with the time they arrived (sim.renderer.calls has no timestamps)
  sim.events.on('soap', (action, args) => soap.push({ action, args, t: Date.now() }));

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.close().catch(() => {});
    await Promise.allSettled([mock.close(), sim.close(), ...extraSims.map((s) => s.close())]);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  t.after(close);

  const env = {
    dir, dataDir, sim, extraSims, mock, app, hub, api, ok, texts, events, soap, close,
    state: () => ok('GET', '/api/state'),
    /** Renderer calls after index `from`, optionally only the mutating ones. */
    calls: (from = 0, { mutating = false } = {}) => sim.renderer.calls.slice(from).filter((c) => !mutating || MUTATING.includes(c.action)).map((c) => c.action),
    get callCount() { return sim.renderer.calls.length; },
    source: async () => (await env.state()).player.source,
    async waitState(pred, ms = 4000, what = 'state') {
      return until(async () => { const s = await env.state(); return pred(s) ? s : null; }, ms, what);
    },
    /** Switch the default unit's source over the API; asserts success. */
    setSource: (source, device = 'main') => ok('PUT', `/api/ma/source/${device}`, { source }),
    /** Put the unit on Music Assistant, with a playlist loaded and playing. */
    async playOnMa(uri = 'spotify://playlist/spl-1') {
      await ok('POST', '/api/ma/queue/play', { uri, mode: 'now' });
      return env.waitState((s) => s.player.status === 'playing' && s.player.queue.length > 0, 4000, 'MA playing');
    },
    busOf: (type) => events.filter((e) => e.type === type).map((e) => e.payload),
  };
  if (output) await ok('POST', '/api/outputs/manual', { location: sim.location });
  if (library) await until(async () => (await ok('GET', '/api/library')).length === library, 5000, 'library scan');
  if (ma === 'connect') {
    await env.waitState((s) => s.ma.status.state === 'connected' && s.ma.mapping.find((m) => m.device === 'main')?.ok, 6000, 'MA connected and mapped');
  }
  return env;
}

/**
 * Write a WAV of `seconds` into the environment's music folder under `title`, rescan, and wait until the library lists it.
 * Returns the library id. Used where a track must still be playing for the whole test (a 2 s file ends on its own).
 */
export async function addTrack(env, title, seconds) {
  writeWav(path.join(env.dir, 'music', 'Album', `${title}.wav`), seconds);
  await env.ok('POST', '/api/library/rescan');
  const found = await until(async () => (await env.ok('GET', '/api/library')).find((t) => t.title === title), 5000, `library scan of ${title}`);
  return found.id;
}

/** Assert err is an HTTP-ish error: status (one of statuses) and, optionally, a code. */
export function assertHttp(r, status, code, msg = '') {
  assert.equal(r.status, status, `${msg} expected ${status}, got ${r.status} ${JSON.stringify(r.body)}`);
  if (code instanceof RegExp) assert.match(String(r.body?.code), code, msg);
  else if (code) assert.equal(r.body?.code, code, `${msg} ${JSON.stringify(r.body)}`);
}
