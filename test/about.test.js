// /api/health clock, /api/about, the GitHub update check and the hand-off to the host update helper (src/updates.js).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { Updates, serverTime, readCommit, readVersion, REQUEST_FILE, STATUS_FILE, MARKER_FILE, REQUEST_STALE_MS, RUNNING_STALE_MS, CHECK_TTL_MS, CHECK_ERROR_TTL_MS } from '../src/updates.js';
import { writeDataFile, tmpDir, apiClient, wait } from './helpers/sims.js';
import { drainReporter } from './helpers/profiles.js';

after(drainReporter);

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const MID = 'c'.repeat(40);
const PKG_VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const ghCommit = (sha, message, date = '2026-12-10T12:00:00Z') => ({ sha, commit: { message, committer: { date } } });

/** A fake GitHub: `head` is the branch head; compare answers from `compare`. Records every URL asked. */
function fakeGitHub({ head = NEW, compare, status = 200, fail = false } = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    if (fail) throw new TypeError('fetch failed');
    const u = new URL(url);
    const json = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body });
    if (status !== 200) return json(status, { message: 'nope' });
    if (/\/commits\/[^/]+$/.test(u.pathname)) return head ? json(200, ghCommit(head, `Head commit\n\nbody text`)) : json(404, {});
    if (u.pathname.includes('/compare/')) return compare ? json(200, compare) : json(404, { message: 'Not Found' });
    return json(404, {});
  };
  return { fetch, calls };
}

async function boot(t, updates = {}) {
  const dir = tmpDir(t, 'lumitunes-about-');
  const dataDir = path.join(dir, 'data');
  writeDataFile(dataDir, { device: { host: '127.0.0.1', port: 9, localPort: 0, tcpPort: 9 } });
  const app = await createServer({ port: 0, dataDir, musicDir: path.join(dir, 'music'), updates: { apiBase: 'https://gh.invalid', ...updates } });
  t.after(() => Promise.race([app.close().catch(() => {}), wait(1500)]));
  return { app, dataDir, api: apiClient(app.port) };
}

const installMarker = (dataDir) => fs.writeFileSync(path.join(dataDir, MARKER_FILE), JSON.stringify({ installed: true, installedAt: new Date().toISOString(), user: 'pi' }));

// ------------------------------------------------------------------ clock

test('serverTime follows TZ: zone name, offset and local wall time', () => {
  const saved = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const winter = serverTime(new Date('2026-12-11T06:22:21Z'));
    assert.deepEqual(winter, { time: '2026-12-11T06:22:21.000Z', localTime: '2026-12-11T01:22:21', timeZone: 'America/New_York', utcOffset: '-05:00' });
    assert.equal(serverTime(new Date('2026-07-01T12:00:00Z')).utcOffset, '-04:00', 'daylight saving');
    process.env.TZ = 'Asia/Kolkata';
    const ist = serverTime(new Date('2026-12-11T06:22:21Z'));
    assert.equal(ist.utcOffset, '+05:30');
    assert.equal(ist.localTime, '2026-12-11T11:52:21');
    process.env.TZ = 'UTC';
    assert.equal(serverTime(new Date('2026-12-11T06:22:21Z')).utcOffset, '+00:00');
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

test('serverTime agrees with the scheduler: localTime HH:MM is what tickSchedules compares', () => {
  const d = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  assert.equal(serverTime(d).localTime.slice(11, 16), hhmm);
});

test('GET /api/health keeps ok:true and adds the server clock', async (t) => {
  const { api } = await boot(t);
  const before = Date.now();
  const r = await api('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.deepEqual(Object.keys(r.body), ['ok', 'time', 'localTime', 'timeZone', 'utcOffset']);
  assert.ok(Math.abs(Date.parse(r.body.time) - before) < 5000, 'time is now');
  assert.match(r.body.localTime, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
  assert.match(r.body.utcOffset, /^[+-]\d\d:\d\d$/);
  assert.equal(r.body.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
});

// ------------------------------------------------------------------ version and commit

test('readVersion reads package.json; readCommit prefers LUMITUNES_COMMIT, else reads .git without git', (t) => {
  assert.equal(readVersion(), PKG_VERSION);
  const root = tmpDir(t, 'lumitunes-git-');
  assert.equal(readCommit(root, {}), null, 'no .git, no env');
  assert.equal(readCommit(root, { LUMITUNES_COMMIT: NEW.toUpperCase() }), NEW, 'env, normalised');
  assert.equal(readCommit(root, { LUMITUNES_COMMIT: 'not-a-sha' }), null, 'a bad env value is ignored');

  const git = path.join(root, '.git');
  fs.mkdirSync(path.join(git, 'refs', 'heads'), { recursive: true });
  fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(git, 'refs', 'heads', 'main'), `${OLD}\n`);
  assert.equal(readCommit(root, {}), OLD, 'loose ref');
  fs.rmSync(path.join(git, 'refs', 'heads', 'main'));
  fs.writeFileSync(path.join(git, 'packed-refs'), `# pack-refs with: peeled\n${MID} refs/heads/main\n${NEW} refs/heads/other\n`);
  assert.equal(readCommit(root, {}), MID, 'packed ref');
  fs.writeFileSync(path.join(git, 'HEAD'), `${NEW}\n`);
  assert.equal(readCommit(root, {}), NEW, 'detached HEAD');
  fs.writeFileSync(path.join(root, 'outside'), `${MID}\n`); // a sha-looking file outside .git
  fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/../../outside\n');
  assert.equal(readCommit(root, {}), null, 'a ref with .. is refused, even when its target holds a sha');

  // A worktree: .git is a file pointing at the real git dir, refs live in the common dir.
  const wt = tmpDir(t, 'lumitunes-wt-');
  const common = path.join(wt, 'main.git');
  const wtGit = path.join(common, 'worktrees', 'x');
  fs.mkdirSync(path.join(common, 'refs', 'heads'), { recursive: true });
  fs.mkdirSync(wtGit, { recursive: true });
  fs.writeFileSync(path.join(wtGit, 'HEAD'), 'ref: refs/heads/feature\n');
  fs.writeFileSync(path.join(wtGit, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(common, 'refs', 'heads', 'feature'), `${MID}\n`);
  const checkout = path.join(wt, 'checkout');
  fs.mkdirSync(checkout);
  fs.writeFileSync(path.join(checkout, '.git'), `gitdir: ${wtGit}\n`);
  assert.equal(readCommit(checkout, {}), MID, 'worktree');
});

test('the repo and branch settings are validated', (t) => {
  const dataDir = tmpDir(t);
  assert.throws(() => new Updates({ dataDir, env: { LUMITUNES_UPDATE_REPO: 'nope' } }), /owner\/name/);
  assert.throws(() => new Updates({ dataDir, env: { LUMITUNES_UPDATE_REPO: 'a/b/../c' } }), /owner\/name/);
  assert.throws(() => new Updates({ dataDir, env: { LUMITUNES_UPDATE_BRANCH: 'a..b' } }), /branch/);
  assert.throws(() => new Updates({ dataDir, env: { LUMITUNES_UPDATE_BRANCH: 'a b' } }), /branch/);
  const u = new Updates({ dataDir, env: { LUMITUNES_UPDATE_REPO: 'someone/fork', LUMITUNES_UPDATE_BRANCH: 'release/2026', LUMITUNES_UPDATE_CHECK: 'OFF' } });
  assert.equal(u.repo, 'someone/fork');
  assert.equal(u.branch, 'release/2026');
  assert.equal(u.checkEnabled, false);
  assert.equal(new Updates({ dataDir, env: {} }).repo, 'mtaylor45/lumitunes');
});

test('GET /api/about: version, commit, repo, server clock and the helper state', async (t) => {
  const { api, dataDir } = await boot(t, { commit: OLD, fetch: fakeGitHub().fetch });
  const r = await api('GET', '/api/about');
  assert.equal(r.status, 200);
  assert.equal(r.body.version, PKG_VERSION);
  assert.equal(r.body.commit, OLD);
  assert.equal(r.body.repo, 'mtaylor45/lumitunes');
  assert.equal(r.body.branch, 'main');
  assert.equal(r.body.repoUrl, 'https://github.com/mtaylor45/lumitunes');
  assert.equal(r.body.checkEnabled, true);
  assert.deepEqual(Object.keys(r.body.server), ['time', 'localTime', 'timeZone', 'utcOffset']);
  assert.deepEqual(r.body.updater, { installed: false, request: null, status: null });
  installMarker(dataDir);
  assert.equal((await api('GET', '/api/about')).body.updater.installed, true);
  fs.writeFileSync(path.join(dataDir, MARKER_FILE), '{"installed":"yes"}');
  assert.equal((await api('GET', '/api/about')).body.updater.installed, false, 'only installed:true counts');
});

// ------------------------------------------------------------------ update check

test('check: main has new commits -> updateAvailable with the newest commits first', async (t) => {
  const gh = fakeGitHub({ compare: { status: 'ahead', ahead_by: 2, behind_by: 0, commits: [ghCommit(MID, 'Older change\n\ndetails'), ghCommit(NEW, 'Newer change')] } });
  const { api } = await boot(t, { commit: OLD, fetch: gh.fetch });
  const r = await api('GET', '/api/about/updates');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.enabled, true);
  assert.equal(r.body.updateAvailable, true);
  assert.equal(r.body.status, 'ahead');
  assert.equal(r.body.behindBy, 2);
  assert.equal(r.body.current, OLD);
  assert.deepEqual(r.body.latest, { sha: NEW, message: 'Head commit', date: '2026-12-10T12:00:00.000Z' });
  assert.deepEqual(r.body.commits.map((c) => [c.sha, c.message]), [[NEW, 'Newer change'], [MID, 'Older change']], 'newest first, first line only');
  assert.deepEqual(gh.calls, [
    'https://gh.invalid/repos/mtaylor45/lumitunes/commits/main',
    `https://gh.invalid/repos/mtaylor45/lumitunes/compare/${OLD}...${NEW}`,
  ]);
});

test('check: up to date, newer than main, unknown build, and a commit GitHub does not know', async (t) => {
  const same = await boot(t, { commit: NEW, fetch: fakeGitHub().fetch });
  const s = (await same.api('GET', '/api/about/updates')).body;
  assert.equal(s.updateAvailable, false);
  assert.equal(s.status, 'identical');
  assert.deepEqual(s.commits, []);

  const shortSha = await boot(t, { commit: NEW.slice(0, 7), fetch: fakeGitHub().fetch });
  assert.equal((await shortSha.api('GET', '/api/about/updates')).body.updateAvailable, false, 'a short sha of the head is up to date');

  const newer = await boot(t, { commit: OLD, fetch: fakeGitHub({ compare: { status: 'behind', ahead_by: 0, behind_by: 3, commits: [] } }).fetch });
  const n = (await newer.api('GET', '/api/about/updates')).body;
  assert.equal(n.updateAvailable, false);
  assert.equal(n.status, 'behind');

  const zero = await boot(t, { commit: OLD, fetch: fakeGitHub({ compare: { status: 'ahead', ahead_by: 0, commits: [] } }).fetch });
  assert.equal((await zero.api('GET', '/api/about/updates')).body.updateAvailable, false, '"ahead" by 0 is no update');

  const unknown = await boot(t, { commit: null, fetch: fakeGitHub().fetch });
  const u = (await unknown.api('GET', '/api/about/updates')).body;
  assert.equal(u.updateAvailable, null);
  assert.equal(u.status, 'unknown');
  assert.equal(u.latest.sha, NEW);

  const local = await boot(t, { commit: OLD, fetch: fakeGitHub({ compare: null }).fetch });
  const l = (await local.api('GET', '/api/about/updates')).body;
  assert.equal(l.updateAvailable, null, 'compare 404: a local commit');
  assert.equal(l.status, 'unknown');
});

test('check: GitHub failures are 502 UPDATE_CHECK_FAILED with a readable message', async (t) => {
  for (const [opts, re] of [
    [{ fail: true }, /Couldn't reach GitHub/],
    [{ status: 403 }, /limiting update checks/],
    [{ status: 500 }, /answered 500/],
    [{ head: null }, /no branch "main"/],
  ]) {
    const { api } = await boot(t, { commit: OLD, fetch: fakeGitHub(opts).fetch });
    const r = await api('GET', '/api/about/updates');
    assert.equal(r.status, 502, JSON.stringify(opts));
    assert.equal(r.body.code, 'UPDATE_CHECK_FAILED');
    assert.match(r.body.error, re);
  }
});

test('check: cached for 10 minutes, failures for 1; force skips the cache; concurrent checks share one request', async (t) => {
  let now = 1_000_000;
  const gh = fakeGitHub({ compare: { status: 'ahead', ahead_by: 1, commits: [ghCommit(NEW, 'x')] } });
  const u = new Updates({ dataDir: tmpDir(t), commit: OLD, fetch: gh.fetch, apiBase: 'https://gh.invalid', now: () => now, env: {} });
  const [a, b] = await Promise.all([u.check(), u.check()]);
  assert.equal(gh.calls.length, 2, 'one head + one compare for two concurrent checks');
  assert.equal(a.cached, false);
  assert.equal(b.updateAvailable, true);
  now += CHECK_TTL_MS - 1;
  assert.equal((await u.check()).cached, true);
  assert.equal(gh.calls.length, 2);
  await u.check({ force: true });
  assert.equal(gh.calls.length, 4, 'force asks GitHub again');
  now += CHECK_TTL_MS;
  await u.check();
  assert.equal(gh.calls.length, 6, 'expired');

  let fail = true;
  const calls = [];
  const flaky = new Updates({ dataDir: tmpDir(t), commit: OLD, apiBase: 'https://gh.invalid', now: () => now, env: {},
    fetch: async (url) => { calls.push(url); if (fail) throw new TypeError('down'); return fakeGitHub().fetch(url); } });
  await assert.rejects(flaky.check(), { code: 'UPDATE_CHECK_FAILED' });
  fail = false;
  await assert.rejects(flaky.check(), { code: 'UPDATE_CHECK_FAILED' }, 'the failure is cached');
  assert.equal(calls.length, 1);
  now += CHECK_ERROR_TTL_MS;
  assert.equal((await flaky.check()).enabled, true, 'retried after a minute');
});

test('check: untrusted GitHub data is cleaned (bad shas dropped, messages cut to one line of 200)', async (t) => {
  const long = `${'x'.repeat(300)}\nsecond line`;
  const gh = fakeGitHub({ compare: { status: 'ahead', ahead_by: 'lots', commits: [ghCommit('<script>', 'bad'), ghCommit(MID, long, 'not a date'), { nonsense: true }] } });
  const { api } = await boot(t, { commit: OLD, fetch: gh.fetch });
  const r = (await api('GET', '/api/about/updates')).body;
  assert.equal(r.behindBy, null);
  assert.equal(r.updateAvailable, true);
  assert.deepEqual(r.commits, [{ sha: MID, message: 'x'.repeat(200), date: null }]);
});

test('check: LUMITUNES_UPDATE_CHECK=off answers {enabled:false} and never calls GitHub', async (t) => {
  const gh = fakeGitHub();
  const { api } = await boot(t, { commit: OLD, fetch: gh.fetch, checkEnabled: false });
  assert.deepEqual((await api('GET', '/api/about/updates')).body, { enabled: false });
  assert.equal((await api('GET', '/api/about')).body.checkEnabled, false);
  assert.equal(gh.calls.length, 0);
});

// ------------------------------------------------------------------ update request

test('POST /api/about/update: 409 UPDATER_MISSING until the helper is installed; nothing written', async (t) => {
  const { api, dataDir } = await boot(t, { commit: OLD, fetch: fakeGitHub().fetch });
  const r = await api('POST', '/api/about/update');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'UPDATER_MISSING');
  assert.match(r.body.error, /install-updater\.sh/);
  assert.equal(fs.existsSync(path.join(dataDir, REQUEST_FILE)), false);
});

test('POST /api/about/update writes one request; a second is 409 UPDATE_RUNNING until the helper picks it up', async (t) => {
  const { api, dataDir } = await boot(t, { commit: OLD, fetch: fakeGitHub().fetch });
  installMarker(dataDir);
  const r = await api('POST', '/api/about/update');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.requested, true);
  const req = JSON.parse(fs.readFileSync(path.join(dataDir, REQUEST_FILE), 'utf8'));
  assert.equal(req.requestedAt, r.body.requestedAt);
  assert.equal(typeof req.ip, 'string');
  assert.equal(r.body.updater.request.stuck, false);
  assert.deepEqual(fs.readdirSync(dataDir).filter((f) => f.includes('.tmp')), [], 'no temp file left');

  const again = await api('POST', '/api/about/update');
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'UPDATE_RUNNING');

  fs.rmSync(path.join(dataDir, REQUEST_FILE)); // the helper consumed it and is running
  fs.writeFileSync(path.join(dataDir, STATUS_FILE), JSON.stringify({ state: 'running', step: 'build', message: 'Building', startedAt: new Date().toISOString() }));
  const busy = await api('POST', '/api/about/update');
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, 'UPDATE_RUNNING');

  fs.writeFileSync(path.join(dataDir, STATUS_FILE), JSON.stringify({ state: 'done', step: 'done', message: 'Updated', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), from: OLD, to: NEW }));
  assert.equal((await api('POST', '/api/about/update')).status, 200, 'allowed again after a finished run');
});

test('a stuck request (helper not running) and a stale "running" status can be replaced', (t) => {
  const dataDir = tmpDir(t);
  let now = Date.parse('2026-12-11T10:00:00Z');
  const u = new Updates({ dataDir, commit: OLD, fetch: fakeGitHub().fetch, now: () => now, env: {} });
  installMarker(dataDir);
  u.requestUpdate({ ip: '10.0.0.5' });
  assert.throws(() => u.requestUpdate({}), { code: 'UPDATE_RUNNING' });
  now += REQUEST_STALE_MS + 1;
  assert.equal(u.updater().request.stuck, true);
  assert.equal(u.requestUpdate({}).requested, true, 'a stuck request is replaced');

  fs.rmSync(path.join(dataDir, REQUEST_FILE));
  fs.writeFileSync(path.join(dataDir, STATUS_FILE), JSON.stringify({ state: 'running', step: 'build', message: 'Building', startedAt: new Date(now).toISOString() }));
  assert.throws(() => u.requestUpdate({}), { code: 'UPDATE_RUNNING' });
  now += RUNNING_STALE_MS + 1;
  assert.equal(u.updater().status.stale, true);
  assert.equal(u.requestUpdate({}).requested, true, 'a helper that died mid-run does not block forever');
});

test('the status file is untrusted: cleaned, capped, and unreadable files are reported, not thrown', (t) => {
  const dataDir = tmpDir(t);
  const u = new Updates({ dataDir, commit: OLD, fetch: fakeGitHub().fetch, env: {} });
  const write = (o) => fs.writeFileSync(path.join(dataDir, STATUS_FILE), typeof o === 'string' ? o : JSON.stringify(o));
  write('{not json');
  assert.equal(u.updater().status.state, 'unknown');
  write({ state: 'pwned' });
  assert.equal(u.updater().status.state, 'unknown');
  write({ state: 'failed', step: 'build', message: 'm'.repeat(500), from: 'nope', to: NEW, startedAt: 'yesterday', log: [...Array.from({ length: 40 }, (_, i) => `line ${i}`), 42, 'z'.repeat(400)] });
  const s = u.updater().status;
  assert.equal(s.state, 'failed');
  assert.equal(s.message.length, 300);
  assert.equal(s.from, null);
  assert.equal(s.to, NEW);
  assert.equal(s.startedAt, null);
  assert.equal(s.log.length, 30);
  assert.equal(s.log.at(-1).length, 300);
  assert.ok(!s.log.includes(42));
});

test('UPDATE_ and UPDATER_ codes pass through the server; other routes are unaffected', async (t) => {
  const { api } = await boot(t, { commit: OLD, fetch: fakeGitHub({ status: 403 }).fetch });
  assert.equal((await api('GET', '/api/about/updates')).body.code, 'UPDATE_CHECK_FAILED');
  assert.equal((await api('POST', '/api/about/update')).body.code, 'UPDATER_MISSING');
  assert.equal((await api('GET', '/api/about/nope')).status, 404);
});
