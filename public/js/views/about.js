// About view: version, server clock, update check and the Update button. Also exports the server clock helpers
// that the Settings view shows. No DOM access at import time.
import { esc, request, api, toast, route } from '../core.js';
import { icon } from '../icons.js';
import { registerView, registerSheet, registerActions, openSheet, closeSheet, render } from '../render.js';

const CLOCK_REFRESH_MS = 10 * 60_000; // re-read after a while, so a daylight-saving change shows up
const POLL_MS = 3000;
const WATCH_MAX_MS = 50 * 60_000;

// ------------------------------------------------------------------ server clock
// From /api/health: the server's ISO time, its local time, IANA zone and UTC offset. The page keeps the difference
// to the phone's clock and ticks it locally (tickClock), so it never polls for the time.
const clock = { data: null, skewMs: 0, offMin: 0, at: 0, loading: false };

function takeClock(d) {
  if (!d || typeof d.time !== 'string' || Number.isNaN(Date.parse(d.time))) return;
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(d.utcOffset ?? '');
  clock.data = d;
  clock.skewMs = Date.parse(d.time) - Date.now();
  clock.offMin = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  clock.at = Date.now();
}

function rerenderIf(...routes) { if (routes.includes(route())) render(); }

/** Fetch the server clock if it's missing or old. Safe to call from a render: it never throws. */
export function ensureClock() {
  if (clock.loading || (clock.data && Date.now() - clock.at < CLOCK_REFRESH_MS)) return;
  clock.loading = true;
  request('GET', '/api/health')
    .then((r) => { if (r.ok) { takeClock(r.data); rerenderIf('settings', 'about'); } })
    .catch(() => { /* offline: the clock shows a dash */ })
    .finally(() => { clock.loading = false; });
}

/** The server's wall-clock time now, as HH:MM:SS, or null before the first reading. */
export function serverClock(now = Date.now()) {
  if (!clock.data) return null;
  return new Date(now + clock.skewMs + clock.offMin * 60_000).toISOString().slice(11, 19);
}

const prettyOffset = (o) => `UTC${String(o ?? '+00:00').replace('-', '−')}`;
const isUtc = (tz) => /^(Etc\/)?(UTC|UCT|GMT|Universal|Zulu)$/i.test(tz ?? '');

/** The live time span: tickClock() refreshes every [data-live="clock"] element twice a second. */
export const clockSpan = () => `<span class="tabular" data-live="clock">${esc(serverClock() ?? '–:–')}</span>`;

export function tickClock() {
  const t = serverClock();
  if (!t) return;
  for (const el of document.querySelectorAll('[data-live="clock"]')) if (el.textContent !== t) el.textContent = t;
}

/** Settings > Clock: what schedules run on, and how to change it. */
export function clockCard() {
  ensureClock();
  const d = clock.data;
  const phoneTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return null; } })();
  const zone = d ? `<b>${esc(d.timeZone)}</b> (${esc(prettyOffset(d.utcOffset))})` : 'Loading…';
  return `<h2>Clock</h2>
    <div class="card stack">
      <div class="row between"><div><div class="semibold">Server time</div><div class="muted small">Schedules run on this clock</div></div><div class="semibold">${clockSpan()}</div></div>
      <div class="row between"><span>Time zone</span><span>${zone}</span></div>
      ${d && isUtc(d.timeZone) ? '<p class="note warn">The server is on UTC, so schedules run on UTC time. Set <code>TZ</code> to your time zone in docker-compose.yml.</p>' : ''}
      ${d && phoneTz && !isUtc(d.timeZone) && phoneTz !== d.timeZone ? `<p class="note warn">This phone is set to ${esc(phoneTz)}, but schedules use the server's ${esc(d.timeZone)}.</p>` : ''}
      <p class="note">To change the time zone, set <code>TZ</code> (for example <code>TZ=America/Chicago</code>) in docker-compose.yml, then run <code>docker compose up -d lumitunes</code>.</p>
    </div>`;
}

// ------------------------------------------------------------------ about + updates state
// info: GET /api/about. check: GET /api/about/updates. watch: set while an update runs, until the new build answers.
const A = { info: null, loading: false, loadError: null, check: null, checking: false, checkError: null, requesting: false, watch: null, restarting: false, timer: null };

const short = (sha) => (sha ? sha.slice(0, 7) : '');
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

async function loadInfo() {
  A.loading = true;
  try {
    const r = await request('GET', '/api/about');
    if (!r.ok) throw new Error(r.data.error || `Request failed (${r.status})`);
    A.info = r.data; A.loadError = null; A.restarting = false;
    takeClock(r.data.server);
  } catch (e) {
    A.loadError = e.message;
    if (A.watch) A.restarting = true; // during an update, a failed request means the container is restarting
  } finally { A.loading = false; }
}

async function runCheck(force = false) {
  if (A.checking || A.info?.checkEnabled === false) return;
  A.checking = true; A.checkError = null; rerenderIf('about');
  try {
    const r = await request('GET', `/api/about/updates${force ? '?force=1' : ''}`);
    if (!r.ok) throw new Error(r.data.error || `Request failed (${r.status})`);
    A.check = r.data;
  } catch (e) { A.checkError = e.message; } finally { A.checking = false; rerenderIf('about'); }
}

function ensureAbout() {
  if (A.info || A.loading || A.loadError) return;
  loadInfo().then(() => {
    const st = A.info?.updater?.status;
    if (st?.state === 'running' && !st.stale) startWatch(); // an update was already running when the page opened
    rerenderIf('about');
    if (A.info) runCheck();
  });
}

// While an update runs: poll /api/about. Requests fail while the container restarts; the first answer from a build
// with a different commit means it worked, and the page reloads to pick up the new app files.
function startWatch() {
  A.watch ??= { since: Date.now(), from: A.info?.commit ?? null };
  clearInterval(A.timer);
  A.timer = setInterval(pollWatch, POLL_MS);
}
function stopWatch() { clearInterval(A.timer); A.timer = null; A.watch = null; A.restarting = false; }

async function pollWatch() {
  const w = A.watch;
  if (!w) return stopWatch();
  if (Date.now() - w.since > WATCH_MAX_MS) { stopWatch(); toast('The update is taking too long. Check data/update.log on the server.', true); rerenderIf('about'); return; }
  await loadInfo();
  const info = A.info;
  const st = info?.updater?.status;
  const finishedAfter = st?.finishedAt && Date.parse(st.finishedAt) >= w.since - 5000;
  if (!A.restarting && info?.commit && w.from && info.commit !== w.from) {
    stopWatch();
    toast(`Lumitunes updated to ${short(info.commit)}. Reloading…`);
    setTimeout(() => location.reload(), 1500);
    return;
  }
  if (st?.state === 'failed' && finishedAfter) { stopWatch(); toast(`Update failed: ${st.message}`, true); }
  else if (st?.state === 'done' && finishedAfter && (!w.from || info.commit === w.from)) {
    stopWatch();
    toast(st.message || 'Update finished.');
    A.check = null; runCheck(true);
  }
  rerenderIf('about');
}

// ------------------------------------------------------------------ view
function updaterMissing() {
  return `<div class="note stack">
      <div>To update from here, install the update helper on the server once:</div>
      <code>sudo scripts/install-updater.sh</code>
      <div>Or update from the server's terminal at any time with <code>scripts/update.sh</code>.</div>
    </div>`;
}

function lastRun(st) {
  if (!st || st.state === 'running') return '';
  if (st.state === 'failed' || st.state === 'unknown') {
    return `<details class="note warn"><summary>The last update failed${st.finishedAt ? ` (${esc(when(st.finishedAt))})` : ''}: ${esc(st.message)}</summary>
      ${st.log?.length ? `<div class="log" aria-label="Update log">${st.log.map((l) => `<div>${esc(l)}</div>`).join('')}</div>` : ''}</details>`;
  }
  return st.finishedAt ? `<p class="muted small">Last update ${esc(when(st.finishedAt))}: ${esc(st.message)}</p>` : '';
}

function updatesCard() {
  const info = A.info;
  const u = info.updater ?? {};
  const st = u.status;
  const running = A.watch || (st?.state === 'running' && !st.stale);
  if (running) {
    return `<div class="card stack" aria-live="polite">
      <div class="row"><span class="spinner" aria-hidden="true"></span><span class="semibold">${A.restarting ? 'Restarting Lumitunes…' : esc(st?.state === 'running' ? st.message : 'Starting the update…')}</span></div>
      <p class="note">The show keeps running while the new version builds, which can take a few minutes. Music and lights stop for a few seconds when Lumitunes restarts. This page reloads by itself when it's done.</p>
      ${u.request?.stuck && !A.restarting ? '<p class="note warn">The update helper hasn\'t picked up the request. On the server, check <code>systemctl status lumitunes-update.path</code>.</p>' : ''}
    </div>`;
  }
  const again = `<button class="btn" data-act="checkUpdates" ${A.checking ? 'disabled aria-busy="true"' : ''}>${icon('refresh')} ${A.checking ? 'Checking…' : 'Check again'}</button>`;
  if (info.checkEnabled === false) {
    return `<div class="card stack"><p>Update checks are turned off (<code>LUMITUNES_UPDATE_CHECK=off</code>).</p>${lastRun(st)}</div>`;
  }
  let body;
  const c = A.check;
  if (A.checkError) body = `<p class="note warn" role="alert">${esc(A.checkError)}</p>`;
  else if (!c) body = '<p class="muted">Checking for updates…</p>';
  else if (c.updateAvailable) {
    const n = c.behindBy ?? c.commits.length;
    const list = c.commits.slice(0, 5).map((x) => `<li>${esc(x.message)}${x.date ? ` <span class="muted small">${esc(when(x.date))}</span>` : ''}</li>`).join('');
    body = `<div><div class="semibold">${n === 1 ? 'An update is available' : `${n} updates are available`}</div>
        <div class="muted small">Latest on ${esc(c.branch)}: ${esc(short(c.latest?.sha))}${c.latest?.date ? `, ${esc(when(c.latest.date))}` : ''}</div></div>
      ${list ? `<ul class="changes">${list}</ul>${n > 5 ? `<p class="muted small">…and ${n - 5} more. <a href="${esc(info.repoUrl)}/commits/${esc(c.branch)}" target="_blank" rel="noopener">See all on GitHub</a></p>` : ''}` : ''}
      ${u.installed ? `<button class="btn btn-prominent btn-wide" data-act="confirmUpdate">${icon('download')} Update</button>` : updaterMissing()}`;
  } else if (c.updateAvailable === false) {
    body = `<div><div class="semibold">${c.status === 'behind' ? 'This build is newer than ' + esc(c.branch) : 'Lumitunes is up to date'}</div>
      <div class="muted small">Checked ${esc(when(c.checkedAt))}</div></div>`;
  } else {
    body = `<div><div class="semibold">Can't tell if an update is available</div>
        <div class="muted small">This build doesn't record which commit it was built from. Latest on ${esc(c.branch)}: ${esc(c.latest?.message ?? '')} (${esc(short(c.latest?.sha))}).</div></div>
      <p class="note">Updating once through the helper or <code>scripts/update.sh</code> records it, and later checks work.</p>
      ${u.installed ? `<button class="btn btn-wide" data-act="confirmUpdate">${icon('download')} Update to the latest version</button>` : updaterMissing()}`;
  }
  return `<div class="card stack" aria-live="polite">${body}${lastRun(st)}<div class="row">${again}</div></div>`;
}

// About sits under Settings: on phones (no sidebar) a back link leads there.
const aboutHead = () => `<a class="btn btn-plain back-link" href="#settings">${icon('back')}<span>Settings</span></a><h1 class="large-title page-title">About</h1>`;
function viewAbout() {
  ensureAbout();
  ensureClock();
  if (!A.info) {
    return `${aboutHead()}<h2>About</h2><div class="card stack">${A.loadError
      ? `<p class="note warn" role="alert">${esc(A.loadError)}</p><button class="btn" data-act="reloadAbout">${icon('refresh')} Try again</button>`
      : '<p class="muted">Loading…</p>'}</div>`;
  }
  const i = A.info;
  const build = i.commit
    ? `<a href="${esc(i.repoUrl)}/commit/${esc(i.commit)}" target="_blank" rel="noopener"><code>${esc(short(i.commit))}</code></a>${i.builtAt ? ` · ${esc(when(i.builtAt))}` : ''}`
    : '<span class="muted">Unknown</span>';
  return `${aboutHead()}<h2>Lumitunes</h2>
    <div class="card stack">
      <div class="row between"><span>Version</span><span class="semibold">${esc(i.version ?? 'Unknown')}</span></div>
      <div class="row between"><span>Build</span><span>${build}</span></div>
      <div class="row between"><span>Server time</span><span class="num">${clockSpan()} <span class="muted small">${esc(i.server?.timeZone ?? '')}</span></span></div>
    </div>
    <h2>Updates</h2>
    ${updatesCard()}
    <h2>About</h2>
    <div class="card stack"><p>Lumitunes is open-source software for Sylvania LiteTunes. It isn't affiliated with Sylvania or Macnie.</p>
      <div class="row"><a class="btn" href="${esc(i.repoUrl)}" target="_blank" rel="noopener">Source on GitHub</a><a class="btn" href="/PROTOCOL.md">Protocol notes</a></div></div>`;
}

function sheetConfirmUpdate() {
  const c = A.check;
  const n = c?.updateAvailable ? (c.behindBy ?? c.commits.length) : 0;
  return `<h3>Update Lumitunes?</h3>
    <div class="stack">
      <p>Lumitunes downloads ${n ? `${n} new change${n === 1 ? '' : 's'}` : 'the latest version'} from GitHub, rebuilds and restarts.</p>
      <p class="note">The build takes a few minutes while the show keeps running. Music and lights stop for a few seconds when it restarts.</p>
      <button class="btn btn-prominent btn-wide" data-act="startUpdate" data-id="startUpdate" ${A.requesting ? 'disabled aria-busy="true"' : ''}>${A.requesting ? 'Starting…' : 'Update now'}</button>
      <button class="btn btn-wide" data-act="closeSheet" data-id="cancel">Cancel</button>
    </div>`;
}

registerView('about', viewAbout);
registerSheet('confirmUpdate', sheetConfirmUpdate);
registerActions({
  checkUpdates: () => runCheck(true),
  reloadAbout: () => { A.loadError = null; ensureAbout(); render(); },
  confirmUpdate: () => openSheet({ type: 'confirmUpdate', focus: '[data-id="startUpdate"]' }),
  startUpdate: async () => {
    if (A.requesting) return;
    A.requesting = true;
    try {
      const r = await api('POST', '/api/about/update');
      if (A.info) A.info.updater = r.updater;
      closeSheet();
      startWatch();
      toast('Update started');
    } finally { A.requesting = false; render(); }
  },
});

/** Test hook: reset the module state (the About view keeps it between renders). */
export function _resetAbout(over = {}) { stopWatch(); Object.assign(A, { info: null, loading: false, loadError: null, check: null, checking: false, checkError: null, requesting: false }, over); }
/** Test hook: set the clock reading. */
export const _takeClock = takeClock;
