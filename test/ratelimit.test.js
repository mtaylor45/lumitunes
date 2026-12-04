// S05 rate limiting (design section 7): src/ratelimit.js unit tests with an injected clock, and HTTP tests of the
// Music Assistant search (GET) and queue/play (POST) routes with the real defaults (bootMa with `rateLimits: {}`).
// Deterministic: the clock is a number, the prune timer is a mocked interval, and the HTTP tests make no MA calls
// (MA is off, so each allowed request returns a fast error and only the limiter decides between 429 and not-429).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter, DEFAULT_LIMITS, MAX_KEYS, PRUNE_MS, resolveLimits } from '../src/ratelimit.js';
import { bootMa } from './helpers/ma-env.js';

/** A settable clock in ms. */
function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

/** A limiter with no prune timer and a clock the test controls. */
function limiterAt(c, limits) {
  return new RateLimiter({ limits, now: c.now, prune: false });
}

const IP = '203.0.113.7';

// ===================================================================================== defaults and config

test('ratelimit defaults: search 30/min with burst 10; queuePlay 20/min with burst 5; cap 1000 keys; prune every 60 s', () => {
  assert.deepEqual(DEFAULT_LIMITS, { search: { perMinute: 30, burst: 10 }, queuePlay: { perMinute: 20, burst: 5 } });
  assert.equal(MAX_KEYS, 1000);
  assert.equal(PRUNE_MS, 60000);
});

test('resolveLimits: undefined keeps the default, null disables, an object replaces; bad input throws', () => {
  const r = resolveLimits({ search: null });
  assert.equal(r.search, null);
  assert.deepEqual(r.queuePlay, DEFAULT_LIMITS.queuePlay);
  assert.deepEqual(resolveLimits({ search: { perMinute: 60, burst: 2 } }).search, { perMinute: 60, burst: 2 });
  assert.throws(() => resolveLimits({ search: { perMinute: 0, burst: 1 } }), TypeError, 'perMinute must be positive');
  assert.throws(() => resolveLimits({ search: { perMinute: 60, burst: 0.5 } }), TypeError, 'burst must be at least 1');
  assert.throws(() => resolveLimits({ nope: { perMinute: 1, burst: 1 } }), TypeError, 'unknown bucket');
});

test('limit(bucket) returns the configured limit, null when disabled, and throws for an unknown bucket', () => {
  const rl = new RateLimiter({ limits: { search: null }, prune: false });
  assert.equal(rl.limit('search'), null);
  assert.deepEqual(rl.limit('queuePlay'), DEFAULT_LIMITS.queuePlay);
  assert.throws(() => rl.limit('nope'), TypeError);
  rl.dispose();
});

// ===================================================================================== burst and refill

test('burst: a new key gets exactly `burst` tokens, then is refused; addresses and buckets are independent', () => {
  const c = clock();
  const rl = limiterAt(c);
  for (let i = 0; i < 10; i++) assert.deepEqual(rl.take('search', IP), { ok: true }, `search ${i + 1} of the burst`);
  assert.equal(rl.take('search', IP).ok, false, 'the 11th is refused');
  assert.deepEqual(rl.take('search', '198.51.100.1'), { ok: true }, 'another address has its own bucket');
  assert.deepEqual(rl.take('queuePlay', IP), { ok: true }, 'queuePlay is a separate bucket with its own burst');
  rl.dispose();
});

test('refill: one token per 60000/perMinute ms (search: 2 s); refusals spend nothing; idle time caps at the burst', () => {
  const c = clock();
  const rl = limiterAt(c);
  for (let i = 0; i < 10; i++) rl.take('search', IP);
  c.advance(1900);
  assert.equal(rl.take('search', IP).ok, false, 'no whole token after 1.9 s');
  c.advance(2300); // 4.2 s after the burst ran out: about two tokens
  assert.deepEqual(rl.take('search', IP), { ok: true }, 'a token has refilled');
  assert.deepEqual(rl.take('search', IP), { ok: true }, 'and a second one');
  assert.equal(rl.take('search', IP).ok, false, 'only the two that refilled');
  c.advance(60 * 60000); // an hour idle: capped at the burst, not an hour of tokens
  let ok = 0;
  while (rl.take('search', IP).ok) ok++;
  assert.equal(ok, 10, 'idle time refills to the burst and no further');
  rl.dispose();
});

test('queuePlay refills at 20 per minute: one token every 3 s', () => {
  const c = clock();
  const rl = limiterAt(c);
  for (let i = 0; i < 5; i++) rl.take('queuePlay', IP);
  c.advance(2900);
  assert.equal(rl.take('queuePlay', IP).ok, false);
  c.advance(200);
  assert.equal(rl.take('queuePlay', IP).ok, true);
  rl.dispose();
});

// ===================================================================================== retryAfter

test('retryAfter is whole seconds, at least 1, and is the wait for the next token (rounded up)', () => {
  const c = clock();
  const rl = limiterAt(c);
  for (let i = 0; i < 10; i++) rl.take('search', IP);
  const full = rl.take('search', IP);
  assert.equal(full.ok, false);
  assert.equal(full.retryAfter, 2, 'search: one token takes 2 s');

  c.advance(1500); // 0.75 of a token: 0.5 s to go, rounded up to 1
  const part = rl.take('search', IP);
  assert.equal(part.ok, false);
  assert.ok(Number.isInteger(part.retryAfter) && part.retryAfter >= 1, `whole seconds >= 1 (got ${part.retryAfter})`);
  assert.equal(part.retryAfter, 1);

  // queuePlay: 20 per minute, so the next token after an empty bucket is 3 s away.
  const cq = clock();
  const rq = limiterAt(cq);
  for (let i = 0; i < 5; i++) rq.take('queuePlay', IP);
  assert.equal(rq.take('queuePlay', IP).retryAfter, 3);

  // A fast bucket (60000 per minute, burst 1) is 1 ms from a token: the answer is still at least 1 second, never 0.
  const cf = clock();
  const rf = limiterAt(cf, { queuePlay: { perMinute: 60000, burst: 1 } });
  rf.take('queuePlay', IP);
  const soon = rf.take('queuePlay', IP);
  assert.equal(soon.ok, false);
  assert.equal(soon.retryAfter, 1, 'never 0');
  rl.dispose(); rq.dispose(); rf.dispose();
});

// ===================================================================================== the 1000-key cap

test('the map is capped at 1000 keys; the least recently used key is evicted first, a recent one is kept', () => {
  const rl = limiterAt(clock());
  const addr = (i) => `10.1.${i >> 8}.${i & 255}`;
  for (let i = 0; i < 10; i++) rl.take('search', addr(0)); // oldest key, exhausted
  for (let i = 1; i < MAX_KEYS - 1; i++) rl.take('search', addr(i));
  for (let i = 0; i < 10; i++) rl.take('search', addr(MAX_KEYS - 1)); // newest key, exhausted
  assert.equal(rl.size, MAX_KEYS);

  assert.deepEqual(rl.take('search', '10.2.0.1'), { ok: true }); // a new key arrives at the cap
  assert.equal(rl.size, MAX_KEYS, 'still capped');
  assert.equal(rl.take('search', addr(MAX_KEYS - 1)).ok, false, 'the recent exhausted key was kept');
  assert.deepEqual(rl.take('search', addr(0)), { ok: true }, 'the evicted oldest key starts again with a full burst');
  assert.equal(rl.size, MAX_KEYS, 'still capped after re-adding');
  rl.dispose();
});

test('the cap never grows past 1000 keys, however many addresses arrive', () => {
  const rl = limiterAt(clock());
  for (let i = 0; i < 2500; i++) rl.take('queuePlay', `172.16.${i >> 8}.${i & 255}`);
  assert.equal(rl.size, MAX_KEYS);
  rl.dispose();
});

// ===================================================================================== prune

test('prune drops keys that have refilled to a full burst and keeps the rest', () => {
  const c = clock();
  const rl = limiterAt(c);
  rl.take('search', 'a'); // 9 tokens left
  for (let i = 0; i < 10; i++) rl.take('search', 'b'); // exhausted
  c.advance(3000); // a is full again (10); b has 1.5
  rl.prune();
  assert.equal(rl.size, 1, 'only the not-yet-full key remains');
  c.advance(30000); // b is full now
  rl.prune();
  assert.equal(rl.size, 0);
  rl.dispose();
});

test('the prune interval runs on its own; dispose stops it and clears the keys', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const c = clock();
  const rl = new RateLimiter({ now: c.now }); // prune on
  rl.take('search', 'a');
  assert.equal(rl.size, 1);
  c.advance(120000); // refilled
  t.mock.timers.tick(PRUNE_MS); // the interval fires
  assert.equal(rl.size, 0, 'the interval pruned the refilled key');

  rl.take('search', 'b');
  rl.dispose();
  assert.equal(rl.size, 0, 'dispose clears the keys');
  rl.take('search', 'c');
  c.advance(120000);
  t.mock.timers.tick(PRUNE_MS * 5);
  assert.equal(rl.size, 1, 'after dispose no interval prunes anything');
});

// ===================================================================================== HTTP with the real defaults

/** A raw request that keeps the response headers (the shared test client drops them). */
async function call(port, method, p, body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, headers: res.headers, body: json };
}

test('HTTP: /api/ma/queue/play allows a burst of 5 per address, then 429 RATE_LIMITED with a whole-seconds Retry-After', async (t) => {
  const env = await bootMa(t, { ma: 'off', rateLimits: {} });
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await call(env.app.port, 'POST', '/api/ma/queue/play', { uri: 'spotify://playlist/x' })).status);
  assert.ok(statuses.every((s) => s !== 429), `the burst is allowed (got ${statuses})`);
  const r = await call(env.app.port, 'POST', '/api/ma/queue/play', { uri: 'spotify://playlist/x' });
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'RATE_LIMITED');
  assert.equal(typeof r.body.error, 'string');
  const ra = r.headers.get('retry-after');
  assert.match(ra, /^\d+$/, `Retry-After is whole seconds (got ${ra})`);
  assert.ok(Number(ra) >= 1 && Number(ra) <= 3, `the wait for one queue/play token is 1..3 s (got ${ra})`);
});

test('HTTP: a spoofed X-Forwarded-For header does not reset the bucket (the key is the socket address)', async (t) => {
  const env = await bootMa(t, { ma: 'off', rateLimits: {} });
  for (let i = 0; i < 5; i++) {
    const r = await call(env.app.port, 'POST', '/api/ma/queue/play', {}, { 'X-Forwarded-For': `198.51.100.${i + 10}` });
    assert.notEqual(r.status, 429, `request ${i + 1}, each with a new forged address, is inside the burst`);
  }
  const r = await call(env.app.port, 'POST', '/api/ma/queue/play', {}, { 'X-Forwarded-For': '192.0.2.200' });
  assert.equal(r.status, 429, 'a sixth request with yet another forged address is refused');
  assert.equal(r.body.code, 'RATE_LIMITED');
  const again = await call(env.app.port, 'POST', '/api/ma/queue/play', {}, { 'X-Forwarded-For': '192.0.2.201' });
  assert.equal(again.status, 429, 'every forged address shares the one socket bucket');
});

test('HTTP: GET /api/ma/search allows a burst of 10, then 429 RATE_LIMITED with Retry-After', async (t) => {
  const env = await bootMa(t, { ma: 'off', rateLimits: {} });
  const statuses = [];
  for (let i = 0; i < 10; i++) statuses.push((await call(env.app.port, 'GET', '/api/ma/search?q=abba')).status);
  assert.ok(statuses.every((s) => s !== 429), `the burst is allowed (got ${statuses})`);
  const r = await call(env.app.port, 'GET', '/api/ma/search?q=abba');
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'RATE_LIMITED');
  assert.match(r.headers.get('retry-after'), /^\d+$/);
});

test('HTTP: a null bucket is disabled (search is never limited) while queue/play keeps its default', async (t) => {
  const env = await bootMa(t, { ma: 'off', rateLimits: { search: null } });
  for (let i = 0; i < 40; i++) {
    const r = await call(env.app.port, 'GET', '/api/ma/search?q=abba');
    assert.notEqual(r.status, 429, `search ${i + 1} is never limited when disabled`);
  }
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await call(env.app.port, 'POST', '/api/ma/queue/play', {})).status);
  assert.ok(statuses.every((s) => s !== 429), `queue/play burst of 5 is allowed (got ${statuses})`);
  assert.equal((await call(env.app.port, 'POST', '/api/ma/queue/play', {})).status, 429, 'queue/play is still limited');
});
