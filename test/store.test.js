import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-store-'));

test('reads the pre-rename lumitune.json when lumitunes.json is missing', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'lumitune.json'), JSON.stringify({ device: { host: '192.168.1.50' } }));
  const store = new Store(dir);
  assert.equal(store.data.device.host, '192.168.1.50');
  store.flush();
  assert.ok(fs.existsSync(path.join(dir, 'lumitunes.json')));
});

test('prefers lumitunes.json over the legacy file', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'lumitune.json'), JSON.stringify({ device: { host: '192.168.1.50' } }));
  fs.writeFileSync(path.join(dir, 'lumitunes.json'), JSON.stringify({ device: { host: '192.168.1.60' } }));
  assert.equal(new Store(dir).data.device.host, '192.168.1.60');
});
