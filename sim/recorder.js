// Show recorder: logs every UDP command the simulator receives with a monotonic timestamp, so tests can
// assert on timing. Test/simulator infrastructure only; src/ must never import this file.
// Entries store raw command strings and never parse them.
import assert from 'node:assert';

/**
 * @param {{limit?: number, now?: () => number}} [opts]
 */
export function createRecorder({ limit = 10000, now = () => performance.now() } = {}) {
  const entries = [];
  let waiters = [];

  const matcher = (match) => {
    if (typeof match === 'string') return (e) => e.cmd === match;
    if (match instanceof RegExp) return (e) => { match.lastIndex = 0; return match.test(e.cmd); };
    if (typeof match === 'function') return match;
    throw new TypeError('match must be a string, RegExp or function');
  };

  const settle = () => {
    waiters = waiters.filter((w) => !w.check());
  };

  const rec = {
    entries,

    /** Record one command. `t` is optional; pass the timestamp taken at packet arrival. */
    record(cmd, from = '', t = now()) {
      const entry = { t, cmd, from };
      entries.push(entry);
      if (entries.length > limit) entries.splice(0, entries.length - limit);
      settle();
      return entry;
    },

    clear() { entries.length = 0; },

    /** Entries with t >= the given time. */
    since(t) { return entries.filter((e) => e.t >= t); },

    timeline({ origin = entries[0]?.t } = {}) {
      return entries.map((e) => ({ t: e.t - origin, cmd: e.cmd }));
    },

    /** Milliseconds between consecutive entries. */
    gaps() {
      return entries.slice(1).map((e, i) => e.t - entries[i].t);
    },

    /** Resolve with the first entry (with t > after) matching; reject on timeout. */
    waitFor(match, { timeoutMs = 2000, after = -Infinity } = {}) {
      const test = matcher(match);
      return new Promise((resolve, reject) => {
        const w = {
          check() {
            const hit = entries.find((e) => e.t > after && test(e));
            if (!hit) return false;
            clearTimeout(timer);
            resolve(hit);
            return true;
          },
        };
        const timer = setTimeout(() => {
          waiters = waiters.filter((x) => x !== w);
          reject(new Error(`waitFor timed out after ${timeoutMs} ms; saw ${JSON.stringify(entries.map((e) => e.cmd))}`));
        }, timeoutMs);
        if (!w.check()) waiters.push(w);
      });
    },

    /** Resolve with all entries once at least n have been recorded. */
    waitForCount(n, { timeoutMs = 2000 } = {}) {
      return new Promise((resolve, reject) => {
        const w = {
          check() {
            if (entries.length < n) return false;
            clearTimeout(timer);
            resolve([...entries]);
            return true;
          },
        };
        const timer = setTimeout(() => {
          waiters = waiters.filter((x) => x !== w);
          reject(new Error(`waitForCount(${n}) timed out after ${timeoutMs} ms; have ${entries.length}`));
        }, timeoutMs);
        if (!w.check()) waiters.push(w);
      });
    },
  };
  return rec;
}

const f1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : String(n));

/**
 * Assert the recorded commands match `expected` ([{at: relMs, cmd}]) in order, with each time within toleranceMs.
 * Throws AssertionError with an at/actual/diff table.
 */
export function expectTimeline(entries, expected, { toleranceMs = 5, origin = entries[0]?.t } = {}) {
  const rows = [];
  let bad = 0;
  const n = Math.max(entries.length, expected.length);
  for (let i = 0; i < n; i++) {
    const e = entries[i];
    const x = expected[i];
    const actualAt = e ? e.t - origin : NaN;
    const diff = e && x ? actualAt - x.at : NaN;
    const ok = !!(e && x && e.cmd === x.cmd && Math.abs(diff) <= toleranceMs);
    if (!ok) bad++;
    rows.push(`${ok ? ' ' : '!'} #${i} expected ${x ? `${f1(x.at)} ms ${JSON.stringify(x.cmd)}` : '(none)'} | actual ${e ? `${f1(actualAt)} ms ${JSON.stringify(e.cmd)}` : '(none)'} | diff ${f1(diff)} ms`);
  }
  if (bad) {
    const message = `Timeline mismatch (tolerance ${toleranceMs} ms, ${bad} bad row${bad === 1 ? '' : 's'}; '!' marks offenders):\n${rows.join('\n')}`;
    throw new assert.AssertionError({ message, actual: entries.map((e) => e.cmd), expected: expected.map((x) => x.cmd), operator: 'expectTimeline' });
  }
}

/** Assert every gap between consecutive entries is within [min, max]. */
export function expectGaps(entries, { min = 0, max = Infinity } = {}) {
  const bad = [];
  for (let i = 1; i < entries.length; i++) {
    const g = entries[i].t - entries[i - 1].t;
    if (g < min || g > max) bad.push(`#${i - 1}->#${i} ${f1(g)} ms (${JSON.stringify(entries[i - 1].cmd)} -> ${JSON.stringify(entries[i].cmd)})`);
  }
  if (bad.length) {
    throw new assert.AssertionError({ message: `Gap outside [${min}, ${max}] ms:\n${bad.join('\n')}`, operator: 'expectGaps' });
  }
}

/**
 * Merge several units' recordings into one timeline: [{t, cmd, unit}] sorted by t.
 * `sources` maps a unit label to a recorder (anything with `.entries`) or to an entries array.
 * Simulators started in the same process share the performance.now() clock, so their t values compare directly.
 * Ties keep the order of `sources`, then the order within each recording (the sort is stable).
 * @param {Record<string, {entries: {t:number, cmd:string}[]} | {t:number, cmd:string}[]>} sources
 */
export function mergeRecordings(sources) {
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) throw new TypeError('mergeRecordings expects { unit: recorder }');
  const out = [];
  for (const [unit, src] of Object.entries(sources)) {
    const entries = Array.isArray(src) ? src : src?.entries;
    if (!Array.isArray(entries)) throw new TypeError(`mergeRecordings: ${unit} is not a recorder or an entries array`);
    for (const e of entries) out.push({ t: e.t, cmd: e.cmd, unit });
  }
  return out.sort((a, b) => a.t - b.t);
}
