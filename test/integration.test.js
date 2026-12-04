import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSimulator } from '../sim/simulator.js';
import WebSocket from 'ws';
import { createServer } from '../src/server.js';
import * as storeModule from '../src/store.js';
import { commands } from '../src/device/commands.js';

// S05 harness fix (as in test/frontend.test.js): with --test-force-exit the runner can exit before the reporter
// has written the last results, so a run silently reports fewer tests. Drain the pipeline after the last test.
after(async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  await new Promise((r) => process.stdout.write('', r));
  await new Promise((r) => setTimeout(r, 20));
});

function writeWav(file, seconds) {
  const rate = 8000, n = rate * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(file, b);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await wait(100); }
  return false;
}

test('end to end against the simulator', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-'));
  const music = path.join(tmp, 'music');
  fs.mkdirSync(path.join(music, 'Album'), { recursive: true });
  writeWav(path.join(music, 'Album', 'one.wav'), 2);
  writeWav(path.join(music, 'Album', 'two.wav'), 2);

  const sim = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'lumitunes.json'), JSON.stringify({
    device: { host: '127.0.0.1', port: sim.udpPort, localPort: 0, tcpPort: sim.tcpPort },
    publicBaseUrl: 'http://127.0.0.1:1', // replaced below once the port is known
  }));
  const app = await createServer({ port: 0, dataDir, musicDir: music });
  app.hub.store.data.publicBaseUrl = `http://127.0.0.1:${app.port}`;
  const api = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${p}: ${json.error}`);
    return json;
  };
  t.after(async () => { await app.close(); await sim.close(); });

  await t.test('light, effects, relays and timer reach the device', async () => {
    await api('POST', '/api/light/effect', { n: 4 }); // implicitly powers on first
    await api('POST', '/api/relays/2', { on: true });
    await api('POST', '/api/light/timer', { hours: 2 });
    await api('POST', '/api/light/power', { on: false });
    assert.ok(await until(() => sim.device.commands.length >= 5));
    assert.deepEqual(sim.device.commands, [
      'FFAA MODE START BB', 'FFAA MODE CHOICE 04 BB', 'FFAA RELAY 02 ON BB', 'FFAA TIME 01 BB', 'FFAA MODE STOP BB',
    ]);
    const s = await api('GET', '/api/state');
    assert.equal(s.light.on, false);
    assert.equal(s.light.effect, 4);
    assert.equal(s.relays[1].on, true);
  });

  await t.test('GPIO gets the device reply', async () => {
    const r = await api('POST', '/api/gpio', { pin: 16, value: 1 });
    assert.equal(r.reply, 'GPIO OK');
  });

  await t.test('DLNA playback, volume and auto-advance', async () => {
    await api('POST', '/api/outputs/manual', { location: sim.location });
    assert.ok(await until(async () => (await api('GET', '/api/library')).length === 2));
    await api('POST', '/api/player/mode', { mode: 'repeat-all' });
    const trackChanges = [];
    app.hub.on('track-changed', (p) => trackChanges.push(p));
    await api('POST', '/api/player/queue', { library: true });
    const set = sim.renderer.calls.find((c) => c.action === 'SetAVTransportURI');
    assert.match(String(set.args.CurrentURI), /\/media\/[0-9a-f]{16}$/);
    // The renderer must be able to fetch the media with a range request.
    const media = await fetch(String(set.args.CurrentURI), { headers: { range: 'bytes=0-3' } });
    assert.equal(media.status, 206);
    assert.equal(Buffer.from(await media.arrayBuffer()).toString(), 'RIFF');

    await api('POST', '/api/player/volume', { volume: 42 });
    assert.equal(sim.renderer.volume, 42);

    const firstUri = sim.renderer.uri;
    assert.ok(await until(() => sim.renderer.uri !== firstUri && sim.renderer.state === 'PLAYING', 8000), 'advanced to next track');
    const s = await api('GET', '/api/state');
    assert.equal(s.player.index, 1);

    // The bus saw the first track start, then the auto-advance to the second.
    assert.ok(trackChanges.length >= 2, `expected >= 2 track-changed events, got ${trackChanges.length}`);
    assert.equal(trackChanges[0].index, 0);
    assert.equal(trackChanges[0].previous, null);
    assert.equal(trackChanges[0].track.source, 'library');
    assert.equal(typeof trackChanges[0].at, 'number');
    assert.equal(trackChanges[1].index, 1);
    assert.equal(trackChanges[1].previous.key, trackChanges[0].track.key);
    assert.notEqual(trackChanges[1].track.id, trackChanges[0].track.id);

    await api('POST', '/api/player/pause');
    assert.equal(sim.renderer.state, 'PAUSED_PLAYBACK');
    await api('POST', '/api/player/stop');
    assert.equal(sim.renderer.state, 'STOPPED');
  });

  await t.test('experimental PCM output streams audio over TCP', { skip: !process.env.PATH.split(':').some((d) => fs.existsSync(path.join(d, 'ffmpeg'))) }, async () => {
    sim.device.commands.length = 0;
    await api('POST', '/api/outputs/select', { id: 'pcm' });
    await api('POST', '/api/player/play', { index: 0 });
    assert.ok(await until(() => sim.device.pcmBytes > 10000), 'PCM bytes arrived');
    assert.deepEqual(sim.device.commands.slice(0, 2), ['SOUND LRCLK 8000', 'SOUND START']);
    await api('POST', '/api/player/stop');
    // UDP delivery to the simulator and the HTTP reply race on the same event loop: wait for the datagram, same final condition.
    assert.ok(await until(() => sim.device.commands.at(-1) === 'SOUND STOP', 2000), `last command was ${sim.device.commands.at(-1)}`);
  });

  await t.test('scenes run multi-step actions', async () => {
    sim.device.commands.length = 0;
    await api('POST', '/api/scenes', { id: 't', name: 'Test', actions: [{ type: 'power', on: true }, { type: 'effect', n: 9 }, { type: 'relay', ch: 1, on: false }] });
    await api('POST', '/api/scenes/t/run');
    assert.ok(await until(() => sim.device.commands.length >= 3));
    assert.deepEqual(sim.device.commands, ['FFAA MODE START BB', 'FFAA MODE CHOICE 09 BB', 'FFAA RELAY 01 OFF BB']);
  });

  await t.test('schedules fire once per minute', async () => {
    sim.device.commands.length = 0;
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    await api('POST', '/api/schedules', { id: 's', name: 'Now', enabled: true, time: hhmm, days: [], actions: [{ type: 'effect', n: 3 }] });
    app.hub.tickSchedules(now);
    app.hub.tickSchedules(now);
    assert.ok(await until(() => sim.device.commands.includes('FFAA MODE CHOICE 03 BB')));
    await wait(200);
    assert.equal(sim.device.commands.filter((c) => c === 'FFAA MODE CHOICE 03 BB').length, 1);
  });
});

// The key list of Hub#state() at v0.1 (src/hub.js). S02 keeps these keys, in this order, and only appends.
const V01_STATE_KEYS = [
  'device', 'light', 'effects', 'relays', 'showGpio', 'player', 'outputs', 'servers', 'discovering',
  'stations', 'scenes', 'schedules', 'sleepTimer', 'library', 'traffic', 'settings',
];
const S02_STATE_KEYS = [...V01_STATE_KEYS, 'devices', 'defaultDevice', 'groups'];
const S03_STATE_KEYS = [...S02_STATE_KEYS, 'ma']; // S03 appends `ma` after `groups` (design section 4)
// S05 (design section 3) appends the profile keys after `ma`; scenes/schedules/stations keep their place and mean the active profile.
const S05_STATE_KEYS = [...S03_STATE_KEYS, 'activeProfile', 'profiles', 'props', 'layouts', 'theme', 'playlists'];
const V01_DEVICE_KEYS = ['name', 'host', 'port', 'localPort', 'tcpPort'];

test('/ws frames keep the v0.1 shape and broadcast after a state change', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-ws-'));
  const sim = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'lumitunes.json'), JSON.stringify({
    device: { host: '127.0.0.1', port: sim.udpPort, localPort: 0, tcpPort: sim.tcpPort },
  }));
  const app = await createServer({ port: 0, dataDir, musicDir: path.join(tmp, 'music') });
  const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
  const frames = [];
  ws.on('message', (m) => frames.push(JSON.parse(String(m))));
  t.after(async () => { ws.terminate(); await app.close(); await sim.close(); });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });

  assert.ok(await until(() => frames.length >= 1, 3000), 'connect frame arrived');
  assert.deepEqual(Object.keys(frames[0]), ['type', 'state']);
  assert.equal(frames[0].type, 'state');
  assert.deepEqual(Object.keys(frames[0].state), S05_STATE_KEYS);
  assert.equal('schemaVersion' in frames[0].state, false);

  const before = frames.length;
  const res = await fetch(`http://127.0.0.1:${app.port}/api/light/power`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: true }),
  });
  assert.equal(res.status, 200);
  assert.ok(await until(() => frames.slice(before).some((f) => f.state?.light?.on === true), 3000), 'broadcast after power');
  const bcast = frames.slice(before).find((f) => f.state?.light?.on === true);
  assert.deepEqual(Object.keys(bcast), ['type', 'state']);
  assert.equal(bcast.type, 'state');
  assert.deepEqual(Object.keys(bcast.state), S05_STATE_KEYS);

  const rest = await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();
  assert.deepEqual(Object.keys(rest), S05_STATE_KEYS);
  assert.deepEqual(Object.keys(rest).slice(0, V01_STATE_KEYS.length), V01_STATE_KEYS, 'v0.1 keys keep their order');
  assert.deepEqual(Object.keys(rest).slice(0, S03_STATE_KEYS.length), S03_STATE_KEYS, 'S02/S03 keys keep their order');

  // `device` keeps exactly its v0.1 fields: no id, effects or relays leak in.
  assert.deepEqual(Object.keys(rest.device), V01_DEVICE_KEYS);
  assert.deepEqual(rest.device, { name: 'LiteTunes', host: '127.0.0.1', port: sim.udpPort, localPort: 0, tcpPort: sim.tcpPort });
  assert.deepEqual(Object.keys(frames[0].state.device), V01_DEVICE_KEYS);

  // Appended keys on a single-unit install.
  assert.equal(rest.defaultDevice, 'main');
  assert.deepEqual(rest.groups, []);
  assert.equal(rest.devices.length, 1);
  assert.equal(rest.devices[0].id, 'main');
  assert.equal(rest.devices[0].default, true);
  assert.deepEqual(rest.devices[0].light, rest.light);
  assert.deepEqual(rest.devices[0].effects, rest.effects);
  assert.deepEqual(rest.devices[0].relays, rest.relays);
  assert.deepEqual(rest.devices[0].traffic, rest.traffic);
  assert.equal(rest.devices[0].lastError, null);
  assert.equal('schemaVersion' in rest, false);

  // S05 keys on a single-unit install migrated from a v0.1 file: one default profile holding the seed.
  assert.equal(rest.activeProfile, 'default');
  assert.deepEqual(rest.profiles, [{ id: 'default', name: 'Default', layout: null, theme: { accent: null }, active: true, counts: { scenes: 3, schedules: 1, stations: 2, playlists: 0 } }]);
  assert.deepEqual(rest.props, []);
  assert.deepEqual(rest.layouts, []);
  assert.deepEqual(rest.theme, { accent: null });
  assert.deepEqual(rest.playlists, []);
  assert.deepEqual(rest.scenes.map((x) => x.id), ['party', 'relax', 'all-off'], 'scenes = the active profile');
  assert.deepEqual(rest.schedules.map((x) => x.id), ['wake']);
  assert.deepEqual(rest.stations.map((x) => x.id), ['somafm-groovesalad', 'somafm-dronezone']);
});

test('v0.1 routes with two units act only on the default unit', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-2u-'));
  const simMain = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  const simRoof = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir);
  // The DEFAULT is the second unit in the list, so "first unit" and "default unit" are not the same thing.
  const unit = (id, name, sim) => ({ id, name, host: '127.0.0.1', port: sim.udpPort, localPort: 0, tcpPort: sim.tcpPort });
  fs.writeFileSync(path.join(dataDir, 'lumitunes.json'), JSON.stringify({
    schemaVersion: 2,
    defaultDevice: 'roof',
    devices: [unit('main', 'Main', simMain), unit('roof', 'Roof', simRoof)],
    groups: [],
  }));
  t.after(async () => { await simRoof.close(); await simMain.close(); }); // before createServer, which may reject
  const app = await createServer({ port: 0, dataDir, musicDir: path.join(tmp, 'music') });
  t.after(() => app.close());
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const json = await res.json();
    assert.ok(res.ok, `${method} ${p}: ${res.status} ${json.error}`);
    return json;
  };

  const before = await call('GET', '/api/state');
  assert.equal(before.defaultDevice, 'roof');
  assert.deepEqual(before.devices.map((d) => [d.id, d.default]), [['main', false], ['roof', true]]);
  assert.deepEqual(before.device, { name: 'Roof', host: '127.0.0.1', port: simRoof.udpPort, localPort: 0, tcpPort: simRoof.tcpPort }, 'state.device is the default unit');

  await call('POST', '/api/light/power', { on: true });
  await call('POST', '/api/light/effect', { n: 3 });
  await call('POST', '/api/light/next-effect');
  await call('POST', '/api/light/timer', { hours: 2 });
  await call('POST', '/api/relays/1', { on: true });
  await call('POST', '/api/gpio', { pin: 16, value: 1 });
  await call('POST', '/api/raw', { command: commands.relay(2, true) });
  await call('DELETE', '/api/light/timer');
  await call('PUT', '/api/effects/3', { name: 'Roof chase', favorite: true });
  await call('PUT', '/api/relay-config/3', { name: 'Roof lamp', enabled: true });

  const expected = [
    commands.power(true), commands.effect(3), commands.effect(4), commands.timerHours(2),
    commands.relay(1, true), commands.gpio(16, 1), commands.relay(2, true),
  ];
  assert.ok(await until(() => simRoof.device.commands.length >= expected.length, 4000), `roof saw ${JSON.stringify(simRoof.device.commands)}`);
  await wait(250); // a leak to the other unit would have arrived by now
  assert.deepEqual(simRoof.device.commands, expected);
  assert.deepEqual(simMain.device.commands, [], 'the non-default unit received nothing');

  const after = await call('GET', '/api/state');
  const main = after.devices.find((d) => d.id === 'main');
  const roof = after.devices.find((d) => d.id === 'roof');
  // The v0.1 keys mirror the default unit's entry in devices[].
  assert.deepEqual(after.light, roof.light);
  assert.deepEqual(after.effects, roof.effects);
  assert.deepEqual(after.relays, roof.relays);
  assert.deepEqual(after.traffic, roof.traffic);
  assert.equal(after.light.effect, 4);
  assert.equal(after.relays[0].on, true);
  assert.equal(after.relays[2].name, 'Roof lamp');
  assert.equal(after.effects[2].name, 'Roof chase');
  assert.ok(after.traffic.length > 0);
  // The other unit is untouched.
  assert.equal(main.light.on, false);
  assert.equal(main.light.effect, 1);
  assert.deepEqual(main.light.relays, Array(6).fill(false));
  assert.deepEqual(main.traffic, []);
  assert.equal(main.effects[2].name, 'Effect 3');
  assert.equal(main.relays[2].name, 'Socket 3');
  assert.deepEqual(Object.keys(after), S05_STATE_KEYS);
  assert.deepEqual(Object.keys(after.device), V01_DEVICE_KEYS);
});

test('createServer rejects with StoreError for a corrupt data dir and leaves the file alone', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-corrupt-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir);
  const file = path.join(dataDir, 'lumitunes.json');
  fs.writeFileSync(file, '{"device": {"host"');
  const outcome = await createServer({ port: 0, dataDir, musicDir: path.join(tmp, 'music') }).then((app) => ({ app }), (error) => ({ error }));
  if (outcome.app) await outcome.app.close(); // do not leak a listening server when the assertion below fails
  assert.ok(storeModule.StoreError, 'StoreError is not exported from src/store.js');
  assert.ok(outcome.error, 'createServer must reject');
  assert.ok(outcome.error instanceof storeModule.StoreError, `expected StoreError, got ${outcome.error?.name}`);
  assert.equal(outcome.error.code, 'STORE_CORRUPT');
  assert.ok(outcome.error.message.includes(file));
  assert.equal(fs.readFileSync(file, 'utf8'), '{"device": {"host"');
  assert.deepEqual(fs.readdirSync(dataDir), ['lumitunes.json']);
});

// ---------------------------------------------------------------------------------------------
// S04: the pinned /api/state and /ws shapes. S04 added no top-level key (S03_STATE_KEYS); additive fields inside
// `player`, `devices[]`, `ma.providers` and `ma.mapping[]`. S05 appends only its six profile keys (S05_STATE_KEYS).
test('S04 /api/state and /ws frames: no new top-level key beyond S05\'s; player.source/provider, devices[].source, ma.providers, ma.mapping[].source', async (t) => {
  const { bootMa } = await import('./helpers/ma-env.js');
  const env = await bootMa(t, { ma: 'connect' });
  const rest = await (await fetch(`http://127.0.0.1:${env.app.port}/api/state`)).json();
  assert.deepEqual(Object.keys(rest), S05_STATE_KEYS, 'S04 adds no top-level state key; S05 appends its six');
  assert.deepEqual(Object.keys(rest).slice(0, V01_STATE_KEYS.length), V01_STATE_KEYS);
  const pk = Object.keys(rest.player);
  assert.deepEqual(pk.slice(0, 10), ['output', 'queue', 'index', 'status', 'position', 'duration', 'volume', 'mode', 'lastError', 'current'], 'v0.1 player keys keep their order');
  assert.deepEqual(pk.slice(10).sort(), ['provider', 'source']);
  assert.equal(rest.player.source, 'lumitunes');
  assert.equal(rest.player.provider, null);
  assert.ok(Object.keys(rest.devices[0]).includes('source'));
  assert.equal(rest.devices[0].source, 'lumitunes');
  assert.ok(Array.isArray(rest.ma.providers));
  assert.deepEqual(rest.ma.providers.map((p) => Object.keys(p).sort()), [['available', 'id', 'name', 'type'], ['available', 'id', 'name', 'type']]);
  assert.deepEqual(rest.ma.mapping.map((m) => Object.keys(m).sort()), [['device', 'how', 'ok', 'playerId', 'playerName', 'source']]);
  assert.equal(rest.ma.mapping[0].source, 'lumitunes');
  for (const k of ['enabled', 'url', 'hasToken', 'status', 'players', 'mapping']) assert.ok(k in rest.ma, `ma.${k} keeps existing`);

  await env.setSource('music-assistant');
  const frame = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${env.app.port}/ws`);
    ws.once('message', (m) => { ws.terminate(); resolve(JSON.parse(String(m))); });
    ws.once('error', reject);
  });
  assert.deepEqual(Object.keys(frame), ['type', 'state']);
  assert.deepEqual(Object.keys(frame.state), S05_STATE_KEYS);
  assert.equal(frame.state.player.source, 'music-assistant');
  assert.equal(frame.state.player.output.kind, 'ma');
  assert.equal(frame.state.devices[0].source, 'music-assistant');
  assert.equal(frame.state.ma.mapping[0].source, 'music-assistant');
});
