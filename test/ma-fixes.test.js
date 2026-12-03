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

test('the saved token is only ever sent to the saved address', async (t) => {
  const { startMaMock } = await import('../sim/ma-mock.js');
  const home = await startMaMock({ token: 's3cret-token' });
  const other = await startMaMock();
  t.after(async () => { await home.close(); await other.close(); });
  const { app, api } = await boot(t);
  const saved = await api('PUT', '/api/ma/settings', { enabled: false, url: home.url, token: 's3cret-token' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  // Test against a different address with no token: the saved token must not travel there.
  await api('POST', '/api/ma/test', { url: other.url });
  const leaked = JSON.stringify([other.connections, other.received]).includes('s3cret-token');
  assert.equal(leaked, false, 'saved token sent to a different host by /api/ma/test');

  // Test against the saved address with a blank token still uses the saved one.
  const ok = await api('POST', '/api/ma/test', { url: home.url, token: '' });
  assert.equal(ok.body.ok, true, JSON.stringify(ok.body));

  // Changing the address without a token clears the saved token.
  await api('PUT', '/api/ma/settings', { url: other.url });
  assert.equal((await api('GET', '/api/ma/status')).body.hasToken, false);
  assert.equal(JSON.stringify(app.hub.store.data.ma).includes('s3cret-token'), false);
});

test('a JSON null body on the MA routes is a 400, not a 500', async (t) => {
  const { api } = await boot(t);
  for (const [m, u] of [['POST', '/api/ma/test'], ['PUT', '/api/ma/settings'], ['PUT', '/api/ma/mapping/main']]) {
    const r = await api(m, u, null);
    assert.equal(r.status, 400, `${m} ${u}: ${r.status} ${JSON.stringify(r.body)}`);
  }
});
