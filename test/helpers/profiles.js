// Test helpers for the S05 props / layouts / profiles / packs tests (design docs/sprints/designs/S05.md).
// Not a test file: the `test/*.test.js` glob in package.json does not pick up test/helpers/.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from '../../src/server.js';
import { startSims, deviceFor, writeDataFile, tmpDir, apiClient, wait } from './sims.js';

export { wait };

/** Assert an HTTP result {status, body} has the given status and (optionally) error code. */
export function assertHttp(r, status, code, what = '') {
  assert.equal(r.status, status, `${what} expected ${status}${code ? ` ${code}` : ''}, got ${r.status} ${JSON.stringify(r.body)}`);
  if (code) {
    assert.equal(r.body?.code, code, `${what} error code: ${JSON.stringify(r.body)}`);
    assert.equal(typeof r.body?.error, 'string', `${what} error message present`);
  }
  return r.body;
}

/** A relay prop body. */
export const relayProp = (id, ch, extra = {}) => ({ id, name: `Prop ${id}`, type: 'other', output: { kind: 'relay', device: 'main', ch }, ...extra });
/** An effect prop body. */
export const effectProp = (id, n, extra = {}) => ({ id, name: `Prop ${id}`, type: 'projector', output: { kind: 'effect', device: 'main', n }, ...extra });

export const RELAY = (ch, on) => `FFAA RELAY ${String(ch).padStart(2, '0')} ${on ? 'ON' : 'OFF'} BB`;
export const EFFECT = (n) => `FFAA MODE CHOICE ${String(n).padStart(2, '0')} BB`;
export const POWER = (on) => (on ? 'FFAA MODE START BB' : 'FFAA MODE STOP BB');

export const hhmmOf = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/**
 * Server + n simulators on ephemeral ports. Unit 'main' is sim a; with n > 1 further units 'u2', 'u3', … are added
 * through POST /api/devices. Recorders are cleared before returning.
 * Returns {sims, sim, app, hub, api, ok, events(name), dataDir}.
 */
export async function boot(t, { units = 1, data } = {}) {
  const sims = await startSims(units);
  const tmp = tmpDir(t, 'lumitunes-s05-');
  const dataDir = path.join(tmp, 'data');
  writeDataFile(dataDir, data ? data(sims) : { device: deviceFor(sims[0]) });
  let app;
  try {
    app = await createServer({ port: 0, dataDir, musicDir: path.join(tmp, 'music') });
  } catch (e) {
    await sims.close();
    throw e;
  }
  t.after(async () => {
    await Promise.race([app.close().catch(() => {}), wait(1500)]);
    await sims.close();
  });
  const api = apiClient(app.port);
  const ok = async (method, p, body) => {
    const r = await api(method, p, body);
    assert.ok(r.status >= 200 && r.status < 300, `${method} ${p}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  for (let i = 1; i < units; i++) await ok('POST', '/api/devices', { id: `u${i + 1}`, name: `Unit ${i + 1}`, ...deviceFor(sims[i]) });
  for (const s of sims) s.recorder.clear();
  const events = (name) => {
    const got = [];
    app.hub.on(name, (e) => got.push(e));
    return got;
  };
  return { sims, sim: sims[0], app, hub: app.hub, api, ok, events, dataDir };
}

/** Commands seen by a sim's recorder that match `re` (default: relay/effect/power frames). */
export const frames = (sim, re = /RELAY|MODE/) => sim.recorder.entries.filter((e) => re.test(e.cmd));

/**
 * A manual clock for PropGate: now(), setTimer(fn, ms), clearTimer(h); advance(ms) fires due timers in order and
 * lets promise continuations run between them.
 */
export function fakeClock(start = 1_000_000) {
  let t = start;
  let seq = 0;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  const clock = {
    now: () => t,
    setTimer: (fn, ms) => { const h = { id: ++seq }; timers.set(h, { at: t + Math.max(0, Number(ms) || 0), fn, seq: h.id }); return h; },
    clearTimer: (h) => { timers.delete(h); },
    pending: () => [...timers.values()].map((x) => x.at - t).sort((a, b) => a - b),
    flush,
    async advance(ms) {
      const end = t + ms;
      await flush();
      for (;;) {
        const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at || a[1].seq - b[1].seq)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
        await flush();
      }
      t = end;
      await flush();
    },
  };
  return clock;
}

/** Two profiles with distinct content, for activation tests. Each scene/schedule/station id carries the profile id. */
export function seasonProfile(id, name, { effect = 3, time = '18:30', enabled = true, scenes = [] } = {}) {
  return {
    id, name,
    scenes: [{ id: `${id}-scene`, name: `${name} scene`, icon: '*', actions: [{ type: 'effect', n: effect }] }, ...scenes],
    schedules: [{ id: 'dusk', name: `${name} dusk`, enabled, time, days: [], actions: [{ type: 'effect', n: effect }] }],
    stations: [{ id: `${id}-radio`, name: `${name} radio`, url: `https://radio.invalid/${id}.mp3` }],
  };
}

/** Deep search: every value under `obj` for which pred(key, value) is true. */
export function findDeep(obj, pred, at = '$', out = []) {
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (pred(k, v)) out.push(`${at}.${k}`);
      findDeep(v, pred, `${at}.${k}`, out);
    }
  }
  return out;
}

/**
 * Root `after` hook (same fix as test/frontend.test.js): with `--test-force-exit` the runner can exit while the reporter
 * still holds the last results, so a run silently reports fewer tests. Give the pipeline a few turns and drain stdout.
 * Use: `after(drainReporter)` at the top level of a test file.
 */
export async function drainReporter() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  await new Promise((r) => process.stdout.write('', r));
  await new Promise((r) => setTimeout(r, 20));
}
