// Per-client token buckets for the expensive Music Assistant routes (S05 design section 7).
//
// Keys are `${bucket}:${remoteAddress}`. The address is the socket's remoteAddress, passed in by the caller.
// X-Forwarded-For is NEVER trusted: a client can forge it, so trusting it would let any caller pick its own key.
// Guest access behind a reverse proxy will get its own key rule when it is designed.
//
// No timers except one unref'd prune interval, so the process can exit. The map is capped: when a new key would
// exceed MAX_KEYS, the least recently used key is evicted first.

export const DEFAULT_LIMITS = Object.freeze({
  search: Object.freeze({ perMinute: 30, burst: 10 }),
  queuePlay: Object.freeze({ perMinute: 20, burst: 5 }),
});

export const MAX_KEYS = 1000;
export const PRUNE_MS = 60000;

/**
 * Merge caller overrides onto the defaults. `undefined` keeps the default; `null` disables the bucket;
 * an object replaces it (both fields must then be positive numbers).
 * @returns {Record<string, {perMinute:number, burst:number}|null>}
 */
export function resolveLimits(overrides = {}) {
  const out = {};
  for (const [name, def] of Object.entries(DEFAULT_LIMITS)) {
    const o = overrides[name];
    if (o === undefined) out[name] = def;
    else if (o === null) out[name] = null;
    else {
      const perMinute = Number(o.perMinute), burst = Number(o.burst);
      if (!(perMinute > 0) || !(burst >= 1)) throw new TypeError(`rate limit "${name}" needs perMinute > 0 and burst >= 1`);
      out[name] = { perMinute, burst };
    }
  }
  for (const k of Object.keys(overrides)) if (!(k in DEFAULT_LIMITS)) throw new TypeError(`unknown rate limit bucket "${k}"`);
  return out;
}

export class RateLimiter {
  #limits;
  #buckets = new Map(); // key -> { tokens, at }, in least-recently-used order (Map insertion order)
  #now;
  #timer;

  /**
   * @param {object} [options]
   * @param {Record<string, {perMinute:number,burst:number}|null>} [options.limits] overrides, see resolveLimits()
   * @param {() => number} [options.now] clock in ms (injectable for tests)
   * @param {boolean} [options.prune=true] start the unref'd prune interval
   */
  constructor({ limits, now = Date.now, prune = true } = {}) {
    this.#limits = resolveLimits(limits);
    this.#now = now;
    if (prune) {
      this.#timer = setInterval(() => this.prune(), PRUNE_MS);
      this.#timer.unref?.();
    }
  }

  /** The configured limit for a bucket, or null when disabled. */
  limit(bucket) {
    if (!(bucket in this.#limits)) throw new TypeError(`unknown rate limit bucket "${bucket}"`);
    return this.#limits[bucket];
  }

  /** Number of tracked keys (for tests and diagnostics). */
  get size() { return this.#buckets.size; }

  /**
   * Take one token for `ip` in `bucket`.
   * @returns {{ok:true} | {ok:false, retryAfter:number}} retryAfter in whole seconds (at least 1)
   */
  take(bucket, ip) {
    const lim = this.limit(bucket);
    if (!lim) return { ok: true };
    const now = this.#now();
    const key = `${bucket}:${ip}`;
    const rate = lim.perMinute / 60000; // tokens per ms
    let b = this.#buckets.get(key);
    if (b) this.#buckets.delete(key); // re-inserted below, so Map order stays least-recently-used first
    else {
      if (this.#buckets.size >= MAX_KEYS) this.#buckets.delete(this.#buckets.keys().next().value);
      b = { tokens: lim.burst, at: now };
    }
    b.tokens = Math.min(lim.burst, b.tokens + (now - b.at) * rate);
    b.at = now;
    this.#buckets.set(key, b);
    if (b.tokens >= 1) { b.tokens -= 1; return { ok: true }; }
    return { ok: false, retryAfter: Math.max(1, Math.ceil((1 - b.tokens) / rate / 1000)) };
  }

  /** Drop keys that have refilled to full burst: a fresh bucket behaves identically, so nothing is lost. */
  prune() {
    const now = this.#now();
    for (const [key, b] of this.#buckets) {
      const bucket = key.slice(0, key.indexOf(':'));
      const lim = this.#limits[bucket];
      if (!lim || Math.min(lim.burst, b.tokens + (now - b.at) * (lim.perMinute / 60000)) >= lim.burst) this.#buckets.delete(key);
    }
  }

  dispose() {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#buckets.clear();
  }
}
