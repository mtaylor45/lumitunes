// Version, server clock, update check and the hand-off to the host update helper.
//
// The container cannot rebuild itself: it has no Docker access, on purpose. An update is a request file in the data
// directory. On the host, a systemd path unit (scripts/install-updater.sh) sees it and runs scripts/update.sh, which
// pulls, rebuilds and restarts, and writes its progress to update-status.json in the same directory. This module only
// writes the request and reads the status; it never runs a command.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError } from './api-error.js';

export const APP_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_REPO = 'mtaylor45/lumitunes';
export const DEFAULT_BRANCH = 'main';
export const REQUEST_FILE = 'update-request.json';
export const STATUS_FILE = 'update-status.json';
export const MARKER_FILE = 'updater.json';
/** A request the helper has not picked up after this long is reported as stuck and may be replaced. */
export const REQUEST_STALE_MS = 2 * 60_000;
/** A "running" status older than this is treated as a helper that died mid-update. */
export const RUNNING_STALE_MS = 45 * 60_000;
export const CHECK_TTL_MS = 10 * 60_000;
export const CHECK_ERROR_TTL_MS = 60_000;
const MAX_COMMITS = 20;

const SHA_RE = /^[0-9a-f]{7,40}$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^(?!.*\.\.)[A-Za-z0-9_./-]{1,100}$/;
const STATES = new Set(['running', 'done', 'failed']);

const pad = (n, w = 2) => String(n).padStart(w, '0');

/**
 * The server's clock as the scheduler sees it: schedules compare `localTime`'s hour and minute (Hub#tickSchedules).
 * `timeZone` is the IANA name Node resolved from TZ ('UTC' when TZ is unset).
 */
export function serverTime(now = new Date()) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const off = -now.getTimezoneOffset();
  const utcOffset = `${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  const localTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return { time: now.toISOString(), localTime, timeZone, utcOffset };
}

/** The package version, or null when package.json can't be read. */
export function readVersion(root = APP_ROOT) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
    return typeof v === 'string' && v.length <= 40 ? v : null;
  } catch { return null; }
}

/**
 * The commit this copy was built from. Images get it from the GIT_COMMIT build arg (LUMITUNES_COMMIT); a plain
 * checkout reads .git directly (no git binary, no child process). Null when neither is available.
 */
export function readCommit(root = APP_ROOT, env = process.env) {
  const fromEnv = String(env.LUMITUNES_COMMIT ?? '').trim().toLowerCase();
  if (SHA_RE.test(fromEnv)) return fromEnv;
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) { // worktree or submodule: "gitdir: <path>"
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitDir, 'utf8'));
      if (!m) return null;
      gitDir = path.resolve(root, m[1].trim());
    }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (SHA_RE.test(head)) return head;
    const ref = /^ref:\s*(refs\/[^\s]+)$/.exec(head)?.[1];
    if (!ref || ref.includes('..')) return null;
    // A worktree keeps refs in the common dir.
    const common = fs.existsSync(path.join(gitDir, 'commondir'))
      ? path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()) : gitDir;
    for (const dir of [gitDir, common]) {
      try {
        const sha = fs.readFileSync(path.join(dir, ref), 'utf8').trim();
        if (SHA_RE.test(sha)) return sha;
      } catch { /* try packed-refs */ }
    }
    const packed = fs.readFileSync(path.join(common, 'packed-refs'), 'utf8');
    for (const line of packed.split('\n')) {
      const [sha, name] = line.trim().split(' ');
      if (name === ref && SHA_RE.test(sha)) return sha;
    }
  } catch { /* not a checkout */ }
  return null;
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
const firstLine = (v) => (typeof v === 'string' ? v.split('\n')[0].slice(0, 200) : '');
const isoOrNull = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/** A GitHub commit object reduced to what the UI shows. Everything in it is untrusted. */
function commitSummary(c) {
  const sha = typeof c?.sha === 'string' && SHA_RE.test(c.sha) ? c.sha : null;
  if (!sha) return null;
  return { sha, message: firstLine(c.commit?.message), date: isoOrNull(c.commit?.committer?.date ?? c.commit?.author?.date) };
}

export class Updates {
  /**
   * @param {object} o
   * @param {string} o.dataDir where the request, status and marker files live (the container's /data)
   * @param {string} [o.root] app root, for package.json and .git
   * @param {Function} [o.fetch] injectable for tests
   * @param {string} [o.apiBase] GitHub API base URL
   * @param {string} [o.repo] owner/name; default LUMITUNES_UPDATE_REPO or mtaylor45/lumitunes
   * @param {string} [o.branch] default LUMITUNES_UPDATE_BRANCH or main
   * @param {string|null} [o.commit] the running commit; default readCommit()
   * @param {boolean} [o.checkEnabled] default: LUMITUNES_UPDATE_CHECK is not "off"
   * @param {() => number} [o.now]
   */
  constructor({ dataDir, root = APP_ROOT, fetch = globalThis.fetch, apiBase = 'https://api.github.com', repo, branch, commit, checkEnabled, now = () => Date.now(), env = process.env } = {}) {
    this.dataDir = dataDir;
    this.fetch = fetch;
    this.apiBase = apiBase.replace(/\/+$/, '');
    const r = repo ?? env.LUMITUNES_UPDATE_REPO ?? DEFAULT_REPO;
    const b = branch ?? env.LUMITUNES_UPDATE_BRANCH ?? DEFAULT_BRANCH;
    if (!REPO_RE.test(r)) throw new TypeError(`LUMITUNES_UPDATE_REPO must look like owner/name, got "${r}"`);
    if (!BRANCH_RE.test(b)) throw new TypeError(`LUMITUNES_UPDATE_BRANCH is not a valid branch name: "${b}"`);
    this.repo = r;
    this.branch = b;
    this.version = readVersion(root);
    this.commit = commit === undefined ? readCommit(root, env) : commit;
    this.builtAt = isoOrNull(env.LUMITUNES_BUILT_AT);
    this.checkEnabled = checkEnabled ?? String(env.LUMITUNES_UPDATE_CHECK ?? '').toLowerCase() !== 'off';
    this.now = now;
    this.cache = null; // { at, ttl, result | error }
    this.inflight = null;
  }

  #file(name) { return path.join(this.dataDir, name); }

  #readJson(name) {
    try { return JSON.parse(fs.readFileSync(this.#file(name), 'utf8')); } catch (e) { return e.code === 'ENOENT' ? undefined : null; }
  }

  /** What the host helper reported, cleaned up: the file is written outside this process. */
  #status() {
    const s = this.#readJson(STATUS_FILE);
    if (s === undefined) return null;
    if (!s || typeof s !== 'object' || !STATES.has(s.state)) return { state: 'unknown', message: 'The update status file could not be read.' };
    const out = {
      state: s.state,
      step: str(s.step, 40),
      message: str(s.message, 300),
      startedAt: isoOrNull(s.startedAt),
      finishedAt: isoOrNull(s.finishedAt),
      from: typeof s.from === 'string' && SHA_RE.test(s.from) ? s.from : null,
      to: typeof s.to === 'string' && SHA_RE.test(s.to) ? s.to : null,
      log: Array.isArray(s.log) ? s.log.filter((l) => typeof l === 'string').slice(-30).map((l) => l.slice(0, 300)) : [],
    };
    if (out.state === 'running' && out.startedAt && this.now() - Date.parse(out.startedAt) > RUNNING_STALE_MS) out.stale = true;
    return out;
  }

  #request() {
    const r = this.#readJson(REQUEST_FILE);
    if (r === undefined) return null;
    const at = isoOrNull(r?.requestedAt);
    return { requestedAt: at, stuck: !at || this.now() - Date.parse(at) > REQUEST_STALE_MS };
  }

  /** The host helper's state: installed (marker file), the pending request and the last run's status. */
  updater() {
    const marker = this.#readJson(MARKER_FILE);
    return { installed: !!(marker && marker.installed === true), request: this.#request(), status: this.#status() };
  }

  info() {
    return {
      version: this.version,
      commit: this.commit,
      builtAt: this.builtAt,
      repo: this.repo,
      branch: this.branch,
      repoUrl: `https://github.com/${this.repo}`,
      checkEnabled: this.checkEnabled,
      server: serverTime(new Date(this.now())),
      updater: this.updater(),
    };
  }

  async #get(p) {
    let res;
    try {
      res = await this.fetch(`${this.apiBase}${p}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'lumitunes-update-check', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new ApiError(502, 'UPDATE_CHECK_FAILED', "Couldn't reach GitHub to check for updates. Check the server's internet connection.");
    }
    if (res.status === 404) return null;
    if (res.status === 403 || res.status === 429) {
      throw new ApiError(502, 'UPDATE_CHECK_FAILED', 'GitHub is limiting update checks from this network. Try again in an hour.');
    }
    if (!res.ok) throw new ApiError(502, 'UPDATE_CHECK_FAILED', `GitHub answered ${res.status} to the update check.`);
    try { return await res.json(); } catch { throw new ApiError(502, 'UPDATE_CHECK_FAILED', 'GitHub sent an answer Lumitunes could not read.'); }
  }

  async #checkNow() {
    const checkedAt = new Date(this.now()).toISOString();
    const base = { checkedAt, current: this.commit, branch: this.branch, repo: this.repo };
    const latestRaw = await this.#get(`/repos/${this.repo}/commits/${encodeURIComponent(this.branch)}`);
    const latest = commitSummary(latestRaw);
    if (!latest) throw new ApiError(502, 'UPDATE_CHECK_FAILED', `GitHub has no branch "${this.branch}" in ${this.repo}.`);
    if (!this.commit) return { ...base, latest, status: 'unknown', behindBy: null, updateAvailable: null, commits: [] };
    if (latest.sha.startsWith(this.commit) || this.commit.startsWith(latest.sha)) {
      return { ...base, latest, status: 'identical', behindBy: 0, updateAvailable: false, commits: [] };
    }
    const cmp = await this.#get(`/repos/${this.repo}/compare/${this.commit}...${latest.sha}`);
    if (!cmp) return { ...base, latest, status: 'unknown', behindBy: null, updateAvailable: null, commits: [] }; // a local commit GitHub doesn't have
    const status = ['ahead', 'behind', 'identical', 'diverged'].includes(cmp.status) ? cmp.status : 'unknown';
    const behindBy = Number.isInteger(cmp.ahead_by) && cmp.ahead_by >= 0 ? cmp.ahead_by : null;
    const commits = (Array.isArray(cmp.commits) ? cmp.commits : []).map(commitSummary).filter(Boolean).reverse().slice(0, MAX_COMMITS);
    // "ahead"/"diverged" mean main has commits this build lacks. "behind" means this build is newer than main.
    const updateAvailable = (status === 'ahead' || status === 'diverged') && (behindBy ?? 1) > 0;
    return { ...base, latest, status, behindBy, updateAvailable, commits: updateAvailable ? commits : [] };
  }

  /** Compare this build with the branch head on GitHub. Cached (10 min, failures 1 min); `force` skips the cache. */
  async check({ force = false } = {}) {
    if (!this.checkEnabled) return { enabled: false };
    const c = this.cache;
    if (!force && c && this.now() - c.at < c.ttl) {
      if (c.error) throw c.error;
      return { enabled: true, cached: true, ...c.result };
    }
    this.inflight ??= this.#checkNow().then(
      (result) => { this.cache = { at: this.now(), ttl: CHECK_TTL_MS, result }; return result; },
      (error) => { this.cache = { at: this.now(), ttl: CHECK_ERROR_TTL_MS, error }; throw error; },
    ).finally(() => { this.inflight = null; });
    return { enabled: true, cached: false, ...(await this.inflight) };
  }

  /**
   * Ask the host helper to update. Writes the request file and returns; the helper deletes it when it starts.
   * Refused while the helper is missing, while an update runs, or while a fresh request is still waiting.
   */
  requestUpdate({ ip } = {}) {
    const u = this.updater();
    if (!u.installed) {
      throw new ApiError(409, 'UPDATER_MISSING', 'The update helper is not installed on the server. Run scripts/install-updater.sh on the host once, then try again.');
    }
    if (u.status?.state === 'running' && !u.status.stale) throw new ApiError(409, 'UPDATE_RUNNING', 'An update is already running.');
    if (u.request && !u.request.stuck) throw new ApiError(409, 'UPDATE_RUNNING', 'An update was already requested and is about to start.');
    const requestedAt = new Date(this.now()).toISOString();
    const body = JSON.stringify({ requestedAt, ip: typeof ip === 'string' ? ip.slice(0, 64) : null }) + '\n';
    const file = this.#file(REQUEST_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, body, { mode: 0o644 });
      fs.renameSync(tmp, file); // atomic: the path unit never sees a half-written file
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* not there */ }
      throw new ApiError(500, 'UPDATE_REQUEST_FAILED', `Couldn't write the update request: ${e.code || e.message}`);
    }
    return { requested: true, requestedAt, updater: this.updater() };
  }
}
