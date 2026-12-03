import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import WebSocket from 'ws';
import { createServer } from '../src/server.js';
import { startSims, deviceFor, writeDataFile, tmpDir, apiClient } from './helpers/sims.js';

async function boot(t) {
  const sims = await startSims(1);
  const tmp = tmpDir(t, 'lumitunes-fix-');
  const dataDir = path.join(tmp, 'data');
  writeDataFile(dataDir, { device: deviceFor(sims[0]) });
  const app = await createServer({ port: 0, dataDir, musicDir: path.join(tmp, 'music') });
  t.after(async () => { await app.close().catch(() => {}); await sims.close(); });
  return { app, api: apiClient(app.port) };
}

test('close() terminates open /ws clients and resolves promptly', async (t) => {
  const { app } = await boot(t);
  const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
  await new Promise((r, j) => { ws.once('message', r); ws.once('error', j); });
  const closed = new Promise((r) => ws.once('close', r));
  const t0 = Date.now();
  await app.close();
  await closed;
  assert.ok(Date.now() - t0 < 2500);
});

test('error bodies carry a code; state.ma has minVersion; mapping how none vs manual', async (t) => {
  const { app, api } = await boot(t);
  const nf = await api('GET', '/api/nope');
  assert.deepEqual([nf.status, nf.body.code], [404, 'NOT_FOUND']);
  const bad = await api('PUT', '/api/ma/settings', { enabled: true });
  assert.deepEqual([bad.status, bad.body.code], [400, 'MA_NOT_CONFIGURED']);
  const off = await api('POST', '/api/ma/reconnect');
  assert.deepEqual([off.status, off.body.code], [409, 'MA_DISABLED']);
  const st = await api('GET', '/api/ma/status');
  assert.equal(st.body.minVersion, '2.5.0');
  assert.equal(st.body.mapping[0].how, null, 'no attempt while not connected');
  await api('PUT', '/api/ma/mapping/main', { playerId: null });
  assert.equal((await api('GET', '/api/ma/status')).body.mapping[0].how, 'manual');
  assert.ok(app.hub.ma);
});
