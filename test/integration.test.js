import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSimulator } from '../sim/simulator.js';
import { createServer } from '../src/server.js';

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
    assert.equal(sim.device.commands.at(-1), 'SOUND STOP');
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
