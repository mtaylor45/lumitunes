// Test helpers for multi-unit tests: several simulators on ephemeral ports, and data-file setup.
// Not a test file: the `test/*.test.js` glob in package.json does not pick up test/helpers/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSimulator } from '../../sim/simulator.js';

/** Label for sim i: a, b, c, … */
export const simLabel = (i) => String.fromCharCode(97 + i);

/** A distinct, stable UDN per index so several sims never collide in Hub#devices (the UPnP map). */
export const simUuid = (i) => `uuid:5a1e7e00-11fe-4000-8000-${(0xa0 + i).toString(16).padStart(12, '0')}`;

/**
 * Start n simulators on 127.0.0.1 with ephemeral UDP/TCP/HTTP ports, no SSDP, distinct uuid and name.
 * Returns an array of sims (each with `label`) plus a non-enumerable `close()` that closes them all.
 * If one fails to start, the ones already started are closed before rethrowing.
 */
export async function startSims(n, opts = {}) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('startSims(n): n must be a positive integer');
  const sims = [];
  try {
    for (let i = 0; i < n; i++) {
      const label = simLabel(i);
      const sim = await startSimulator({
        udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1',
        uuid: simUuid(i), name: `Sim ${label.toUpperCase()} (simulated)`, ...opts,
      });
      sim.label = label;
      sims.push(sim);
    }
  } catch (e) {
    await Promise.allSettled(sims.map((s) => s.close()));
    throw e;
  }
  Object.defineProperty(sims, 'close', { value: () => Promise.allSettled(sims.map((s) => s.close())).then(() => {}) });
  return sims;
}

/** The v0.1 `device` block (and the body for POST /api/devices) that points at a sim. */
export const deviceFor = (sim, extra = {}) => ({ host: '127.0.0.1', port: sim.udpPort, localPort: 0, tcpPort: sim.tcpPort, ...extra });

/** Write `obj` as `<dir>/lumitunes.json` (creating dir). Returns the file path. */
export function writeDataFile(dir, obj) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'lumitunes.json');
  fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
  return file;
}

/** A fresh temp dir, removed after the test. */
export function tmpDir(t, prefix = 'lumitunes-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** JSON API client for a server on 127.0.0.1:port. Resolves to {status, body}; never throws on HTTP status. */
export function apiClient(port) {
  return async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, {
      method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, body: json };
  };
}
