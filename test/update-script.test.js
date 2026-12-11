// scripts/update.sh against a real git remote and clone, with a fake `docker` on PATH that records its calls.
// Needs bash, git and flock (util-linux); skipped where they are missing (not on Linux CI, where they are present).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers/sims.js';
import { drainReporter } from './helpers/profiles.js';

after(drainReporter);

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'update.sh');
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
const skip = ['bash', 'git', 'flock'].filter((c) => !has(c)).map((c) => `${c} is not installed`)[0] ?? false;

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// The fake docker. State lives in $FAKE_DIR: `rev` is the running container's revision label, `built` the last build.
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "docker $* GIT_COMMIT=\${GIT_COMMIT:-}" >> "$FAKE_DIR/calls"
case "$*" in
  "compose version") exit 0 ;;
  "compose config --services") echo lumitunes; exit 0 ;;
  "compose ps -q lumitunes") [ -f "$FAKE_DIR/rev" ] && echo cid123; exit 0 ;;
  inspect*) cat "$FAKE_DIR/rev" 2>/dev/null; exit 0 ;;
  "compose build lumitunes")
    printf 'step 1/9 : he said "hi" \\\\ back\\ttab\\n'
    [ -n "\${FAKE_BUILD_FAIL:-}" ] && { echo "ERROR: build broke"; exit 1; }
    echo "$GIT_COMMIT" > "$FAKE_DIR/built"; exit 0 ;;
  "compose up -d --no-deps lumitunes") [ -n "\${FAKE_NO_SWAP:-}" ] || cp "$FAKE_DIR/built" "$FAKE_DIR/rev"; exit 0 ;;
  "compose exec -T lumitunes"*) [ -n "\${FAKE_UNHEALTHY:-}" ] && exit 1; exit 0 ;;
esac
echo "fake docker: unexpected: $*" >&2; exit 3
`;

/** A remote with one commit, a clone of it, a data dir and a fake docker. `runningRev` seeds the container label. */
function setup(t) {
  const root = tmpDir(t, 'lumitunes-upd-');
  const remote = path.join(root, 'origin.git');
  const seed = path.join(root, 'seed');
  const clone = path.join(root, 'app');
  const fake = path.join(root, 'fake');
  const bin = path.join(root, 'bin');
  for (const d of [seed, fake, bin]) fs.mkdirSync(d);
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'docker-compose.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(seed, '.gitignore'), 'data/\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'first');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', '-b', 'main', remote, clone);
  fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  const first = git(clone, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(fake, 'rev'), `${first}\n`);
  const data = path.join(clone, 'data');
  const env = { ...process.env, ...GIT_ENV, PATH: `${bin}:${process.env.PATH}`, FAKE_DIR: fake, REPO_DIR: clone, DATA_DIR: data, HEALTH_TIMEOUT: '4' };
  const pushCommit = (msg) => {
    fs.writeFileSync(path.join(seed, `${msg}.txt`), msg);
    git(seed, 'add', '.');
    git(seed, 'commit', '-q', '-m', msg);
    git(seed, 'push', '-q', 'origin', 'main');
    return git(seed, 'rev-parse', 'HEAD');
  };
  const run = (args = [], extra = {}) => spawnSync('bash', [SCRIPT, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000 });
  const status = () => JSON.parse(fs.readFileSync(path.join(data, 'update-status.json'), 'utf8'));
  const calls = () => (fs.existsSync(path.join(fake, 'calls')) ? fs.readFileSync(path.join(fake, 'calls'), 'utf8').trim().split('\n') : []);
  const running = () => fs.readFileSync(path.join(fake, 'rev'), 'utf8').trim();
  return { root, clone, data, fake, env, first, pushCommit, run, status, calls, running };
}

const out = (r) => `exit ${r.status}\n${r.stdout}\n${r.stderr}`;

test('update.sh pulls new commits, builds with GIT_COMMIT, restarts, verifies and reports done', { skip }, (t) => {
  const s = setup(t);
  const next = s.pushCommit('second');
  fs.mkdirSync(s.data);
  fs.writeFileSync(path.join(s.data, 'update-request.json'), '{"requestedAt":"2026-12-11T10:00:00Z"}');
  const r = s.run();
  assert.equal(r.status, 0, out(r));
  assert.equal(git(s.clone, 'rev-parse', 'HEAD'), next, 'fast-forwarded');
  assert.equal(s.running(), next, 'the new container runs the new commit');
  assert.equal(fs.existsSync(path.join(s.data, 'update-request.json')), false, 'the request is consumed');
  const st = s.status();
  assert.equal(st.state, 'done');
  assert.equal(st.step, 'done');
  assert.equal(st.from, s.first);
  assert.equal(st.to, next);
  assert.match(st.message, new RegExp(`Updated to ${next.slice(0, 7)}`));
  assert.ok(st.startedAt && st.finishedAt);
  assert.ok(st.log.some((l) => l.includes('he said "hi"')), 'quotes, backslashes and tabs in the log survive as valid JSON');
  const order = s.calls().filter((c) => /compose (build|up|exec)/.test(c)).map((c) => c.split(' ').slice(1, 3).join(' '));
  assert.deepEqual(order, ['compose build', 'compose up', 'compose exec']);
  assert.ok(s.calls().find((c) => c.startsWith('docker compose build')).endsWith(`GIT_COMMIT=${next}`));
  assert.ok(fs.readFileSync(path.join(s.data, 'update.log'), 'utf8').includes('Done: Lumitunes is running'));
});

test('update.sh: already up to date changes nothing; --force rebuilds anyway', { skip }, (t) => {
  const s = setup(t);
  const r = s.run();
  assert.equal(r.status, 0, out(r));
  assert.equal(s.status().state, 'done');
  assert.equal(s.status().message, 'Already up to date.');
  assert.equal(s.calls().some((c) => /compose (build|up)/.test(c)), false, 'no build, no restart');
  const f = s.run(['--force']);
  assert.equal(f.status, 0, out(f));
  assert.ok(s.calls().some((c) => c.startsWith('docker compose build')));
  assert.ok(s.calls().some((c) => c.startsWith('docker compose up')));
});

test('update.sh rebuilds when the checkout is current but the running container is older', { skip }, (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.fake, 'rev'), 'deadbeef\n');
  const r = s.run();
  assert.equal(r.status, 0, out(r));
  assert.equal(s.running(), s.first);
  assert.equal(s.status().state, 'done');
});

test('update.sh --check reports and changes nothing', { skip }, (t) => {
  const s = setup(t);
  s.pushCommit('second');
  const r = s.run(['--check']);
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /Update available: 1 new commit/);
  assert.match(r.stdout, /second/);
  assert.equal(git(s.clone, 'rev-parse', 'HEAD'), s.first);
  assert.equal(fs.existsSync(path.join(s.data, 'update-status.json')), false);
  assert.equal(s.calls().some((c) => /compose (build|up)/.test(c)), false);
});

test('update.sh refuses local changes and a different branch, before touching anything', { skip }, (t) => {
  const s = setup(t);
  s.pushCommit('second');
  fs.writeFileSync(path.join(s.clone, 'docker-compose.yml'), 'services: {x: {}}\n');
  const r = s.run();
  assert.equal(r.status, 1, out(r));
  assert.equal(s.status().state, 'failed');
  assert.equal(s.status().step, 'preflight');
  assert.match(s.status().message, /docker-compose\.yml has local edits/);
  assert.match(s.status().message, /docker-compose\.override\.yml/, 'says where personal settings belong');
  assert.equal(git(s.clone, 'rev-parse', 'HEAD'), s.first);
  assert.equal(s.calls().some((c) => /compose build/.test(c)), false);

  git(s.clone, 'checkout', '-q', '--', 'docker-compose.yml');
  fs.writeFileSync(path.join(s.clone, '.gitignore'), 'data/\nmine/\n');
  const o = s.run();
  assert.equal(o.status, 1, out(o));
  assert.match(s.status().message, /local changes to: \.gitignore\./);
  assert.doesNotMatch(s.status().message, /override/);
  assert.equal(git(s.clone, 'rev-parse', 'HEAD'), s.first);

  git(s.clone, 'checkout', '-q', '--', '.gitignore');
  git(s.clone, 'checkout', '-q', '-b', 'mine');
  const b = s.run();
  assert.equal(b.status, 1, out(b));
  assert.match(s.status().message, /on "mine", not "main"/);
});

test('update.sh updates with personal settings in an untracked docker-compose.override.yml', { skip }, (t) => {
  const s = setup(t);
  const next = s.pushCommit('second');
  const override = path.join(s.clone, 'docker-compose.override.yml');
  fs.writeFileSync(override, 'services:\n  lumitunes:\n    environment:\n      - TZ=Europe/London\n');
  const r = s.run();
  assert.equal(r.status, 0, out(r));
  assert.equal(s.status().state, 'done');
  assert.equal(git(s.clone, 'rev-parse', 'HEAD'), next);
  assert.equal(fs.readFileSync(override, 'utf8').includes('Europe/London'), true, 'the override is left alone');
});

test('update.sh: a failed build leaves the old container running and says so', { skip }, (t) => {
  const s = setup(t);
  s.pushCommit('second');
  const r = s.run([], { FAKE_BUILD_FAIL: '1' });
  assert.equal(r.status, 1, out(r));
  const st = s.status();
  assert.equal(st.state, 'failed');
  assert.equal(st.step, 'build');
  assert.match(st.message, /still running the previous version/);
  assert.ok(st.log.some((l) => l.includes('ERROR: build broke')), 'the log tail is in the status');
  assert.equal(s.running(), s.first);
  assert.equal(s.calls().some((c) => c.startsWith('docker compose up')), false, 'no restart after a failed build');
});

test('update.sh: a new container that never answers is a failed "verify"', { skip }, (t) => {
  const s = setup(t);
  s.pushCommit('second');
  const r = s.run([], { FAKE_UNHEALTHY: '1', HEALTH_TIMEOUT: '1' });
  assert.equal(r.status, 1, out(r));
  assert.equal(s.status().step, 'verify');
  assert.match(s.status().message, /didn't answer/);
});

test('update.sh: a restart that leaves the old build running is a failed "verify"', { skip }, (t) => {
  const s = setup(t);
  const next = s.pushCommit('second');
  const r = s.run([], { FAKE_NO_SWAP: '1' });
  assert.equal(r.status, 1, out(r));
  assert.equal(s.status().step, 'verify');
  assert.match(s.status().message, new RegExp(`reports build ${s.first}, expected ${next}`));
});

test('update.sh: only one run at a time (exit 75), and the request is still consumed', { skip }, async (t) => {
  const s = setup(t);
  fs.mkdirSync(s.data);
  const holder = spawn('flock', [path.join(s.data, '.update.lock'), 'sleep', '3']);
  t.after(() => holder.kill());
  await new Promise((r) => setTimeout(r, 300));
  fs.writeFileSync(path.join(s.data, 'update-request.json'), '{}');
  const r = s.run();
  assert.equal(r.status, 75, out(r));
  assert.match(r.stderr, /already running/);
  assert.equal(fs.existsSync(path.join(s.data, 'update-request.json')), false);
});
