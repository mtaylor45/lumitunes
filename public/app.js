// Lumitunes web UI — no build step, plain ES modules.
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (sec) => { sec = Math.max(0, Math.floor(sec || 0)); const m = Math.floor(sec / 60); const s = sec % 60; return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`; };
const token = new URLSearchParams(location.search).get('token') || localStorage.getItem('lumitunes.token') || localStorage.getItem('lumitune.token') || '';
if (token) localStorage.setItem('lumitunes.token', token);

// ------------------------------------------------------------------ icons
const I = {
  home: '<path d="M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1.1 1.3 1.1 2.2h5c0-.9.5-1.7 1.1-2.2A6 6 0 0 0 12 3z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  power: '<path d="M12 3v9M6.3 6.3a8 8 0 1 0 11.4 0"/>',
  play: '<path d="M7 4.5v15l13-7.5z" fill="currentColor" stroke-width="1"/>',
  pause: '<rect x="6" y="4" width="4.5" height="16" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.2" fill="currentColor" stroke="none"/>',
  next: '<path d="M5 5v14l10-7z" fill="currentColor" stroke-width="1"/><path d="M18.5 5v14" stroke-width="2.5"/>',
  prev: '<path d="M19 5v14L9 12z" fill="currentColor" stroke-width="1"/><path d="M5.5 5v14" stroke-width="2.5"/>',
  shuffle: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  repeat: '<path d="m17 1 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  repeat1: '<path d="m17 1 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/>',
  once: '<path d="M4 12h13M13 6l6 6-6 6"/>',
  vol: '<path d="M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>',
  vol0: '<path d="M11 5 6 9H2v6h4l5 4z"/>',
  speaker: '<rect x="5" y="2" width="14" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><circle cx="12" cy="6" r="1"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  starFill: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z" fill="currentColor"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  radio: '<circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4M19.1 4.9a10 10 0 0 1 0 14.2M4.9 19.1a10 10 0 0 1 0-14.2"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  wand: '<path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M15 9h.01M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name] || ''}</svg>`;

// ------------------------------------------------------------------ state & api
let S = null; // server state
const ui = { tab: 'library', libQuery: '', library: [], browse: null, sheet: null, interacting: false, posAt: 0, editEffects: false };

async function api(method, path, body) {
  const res = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(data.error || `Request failed (${res.status})`, true); throw new Error(data.error); }
  return data;
}
const post = (p, b = {}) => api('POST', p, b);

let toastT;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = `toast${err ? ' err' : ''}`; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3200);
}

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type !== 'state') return;
    const prevLib = S?.library?.scannedAt;
    S = msg.state; ui.posAt = Date.now();
    if (S.library.scannedAt !== prevLib) loadLibrary();
    render();
  };
  ws.onopen = () => { $('#conn').className = 'conn on'; $('#conn').title = 'Connected'; };
  ws.onclose = () => { $('#conn').className = 'conn'; $('#conn').title = 'Reconnecting…'; setTimeout(connect, 1500); };
}

async function loadLibrary() {
  ui.library = await api('GET', `/api/library?q=${encodeURIComponent(ui.libQuery)}`).catch(() => []);
  if (route() === 'music' && ui.tab === 'library') renderView();
}

// ------------------------------------------------------------------ helpers
const route = () => (location.hash.slice(1) || 'home');
const effectOf = (n) => S.effects[(n || 1) - 1] || S.effects[0];
const player = () => S.player;
function applyTheme() {
  const e = effectOf(S.light.effect);
  document.documentElement.style.setProperty('--c1', e.colors[0]);
  document.documentElement.style.setProperty('--c2', e.colors[1]);
}
function livePos() {
  const p = player();
  return p.status === 'playing' ? Math.min(p.position + (Date.now() - ui.posAt) / 1000, p.duration || Infinity) : p.position;
}
const pct = (a, b) => (b ? Math.min(100, (a / b) * 100) : 0);
const modeIcon = { once: 'once', 'repeat-all': 'repeat', 'repeat-one': 'repeat1', shuffle: 'shuffle' };
const modeNext = { once: 'repeat-all', 'repeat-all': 'repeat-one', 'repeat-one': 'shuffle', shuffle: 'once' };
const modeLabel = { once: 'Play once', 'repeat-all': 'Repeat all', 'repeat-one': 'Repeat one', shuffle: 'Shuffle' };
const thumb = (art) => (art ? `<img src="${esc(art)}" alt="" loading="lazy">` : icon('music'));
function timerLeft() {
  if (!S.sleepTimer) return null;
  const m = Math.max(0, Math.round((S.sleepTimer.endsAt - Date.now()) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

// ------------------------------------------------------------------ views
const NAV = [['home', 'Home', 'home'], ['light', 'Light', 'bulb'], ['music', 'Music', 'music'], ['routines', 'Routines', 'clock'], ['settings', 'Settings', 'gear']];

function renderNav() {
  $('#nav').innerHTML = NAV.map(([id, label, ic]) => `<a href="#${id}" ${route() === id ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`).join('');
}

function heroCard() {
  const e = effectOf(S.light.effect);
  const left = timerLeft();
  return `<section class="hero ${S.light.on ? 'on' : ''}" aria-label="Light">
    <div class="glow"></div>
    <h1>${esc(S.device.name || 'LiteTunes')}</h1>
    <div class="state">${S.light.on ? `Light show · ${esc(e.name)}` : 'Lights off'}</div>
    <button class="power" data-act="power" aria-label="Turn light ${S.light.on ? 'off' : 'on'}" aria-pressed="${S.light.on}">${icon('power')}</button>
    <div class="meta">
      <button class="chip" data-act="nextEffect">${icon('wand')} Next effect</button>
      <button class="chip" data-act="sheet" data-sheet="timer">${icon('moon')} ${left ? `Off in ${left}` : 'Sleep timer'}</button>
    </div>
  </section>`;
}

function socketTiles() {
  const relays = S.relays.filter((r) => r.enabled);
  if (!relays.length) return '';
  return `<h2>Sockets</h2><div class="grid auto">${relays.map((r) => `
    <button class="tile ${r.on ? 'on' : ''}" data-act="relay" data-ch="${r.ch}" aria-pressed="${r.on}">
      <span class="ico">${icon('plug')}</span><span><div class="label">${esc(r.name)}</div><div class="sub">${r.on ? 'On' : 'Off'}</div></span>
    </button>`).join('')}</div>`;
}

function sceneChips() {
  return `<div class="chips">${S.scenes.map((s) => `<button class="chip" data-act="scene" data-id="${esc(s.id)}"><span aria-hidden="true">${esc(s.icon || '✨')}</span>${esc(s.name)}</button>`).join('')}
    <a class="chip" href="#routines">${icon('plus')} New</a></div>`;
}

function nowPlayingCard() {
  const p = player();
  const c = p.current;
  return `<div class="card row">
    <div class="list"><div class="thumb" style="width:56px;height:56px">${thumb(c?.art)}</div></div>
    <a class="grow" href="#music" style="color:inherit;text-decoration:none">
      <div class="ellipsis" style="font-weight:700">${esc(c?.title || 'Nothing playing')}</div>
      <div class="ellipsis muted small">${esc(c ? (c.artist || c.album || '') : (p.output ? `on ${p.output.name}` : 'No speaker found yet'))}</div>
    </a>
    <button class="icon-btn" data-act="toggle" aria-label="${p.status === 'playing' ? 'Pause' : 'Play'}">${icon(p.status === 'playing' ? 'pause' : 'play')}</button>
    <button class="icon-btn" data-act="next" aria-label="Next">${icon('next')}</button>
  </div>`;
}

function viewHome() {
  const favs = S.effects.filter((e) => e.favorite);
  return `${heroCard()}
    <h2>Scenes</h2>${sceneChips()}
    <h2>Music</h2>${nowPlayingCard()}
    ${favs.length ? `<h2>Favourite effects</h2><div class="grid auto">${favs.map(effectTile).join('')}</div>` : ''}
    ${socketTiles()}`;
}

function effectTile(e) {
  const active = S.light.on && S.light.effect === e.n;
  return `<button class="effect ${active ? 'active' : ''}" style="--e1:${esc(e.colors[0])};--e2:${esc(e.colors[1])}" data-act="${ui.editEffects ? 'editEffect' : 'effect'}" data-n="${e.n}" aria-pressed="${active}">
    <span class="num">#${e.n}</span>${ui.editEffects ? `<span class="fav icon-btn">${icon('edit')}</span>` : ''}
    <span>${esc(e.name)}</span></button>`;
}

function viewLight() {
  return `${heroCard()}
    <div class="row between"><h2>Effects</h2><button class="chip" data-act="toggleEditEffects">${ui.editEffects ? 'Done' : `${icon('edit')} Edit`}</button></div>
    <div class="grid auto">${S.effects.map(effectTile).join('')}</div>
    <p class="note" style="margin-top:14px">The LiteTunes runs built-in light shows. It doesn't report its state, so what you see here is what Lumitunes last sent.</p>
    ${socketTiles()}`;
}

function nowPlaying() {
  const p = player();
  const c = p.current;
  const pos = livePos();
  return `<div class="sticky">
    <div class="art">${c?.art ? `<img src="${esc(c.art)}" alt="">` : icon('music')}</div>
    <div class="np-title ellipsis">${esc(c?.title || 'Nothing playing')}</div>
    <div class="np-artist ellipsis">${esc(c ? [c.artist, c.album].filter(Boolean).join(' — ') : 'Pick something from your library')}</div>
    <input type="range" min="0" max="${Math.max(1, p.duration)}" value="${Math.floor(pos)}" step="1" data-live="seek" aria-label="Seek" style="--p:${pct(pos, p.duration)}%;margin-top:14px" ${p.duration ? '' : 'disabled'}>
    <div class="times"><span data-live="pos">${fmt(pos)}</span><span>${p.duration ? fmt(p.duration) : (c ? 'Live' : '')}</span></div>
    <div class="transport">
      <button class="icon-btn ${p.mode !== 'once' ? 'on' : ''}" data-act="mode" aria-label="${modeLabel[p.mode]}" title="${modeLabel[p.mode]}">${icon(modeIcon[p.mode])}</button>
      <button class="icon-btn" data-act="prev" aria-label="Previous">${icon('prev')}</button>
      <button class="icon-btn big" data-act="toggle" aria-label="${p.status === 'playing' ? 'Pause' : 'Play'}">${icon(p.status === 'playing' ? 'pause' : 'play')}</button>
      <button class="icon-btn" data-act="next" aria-label="Next">${icon('next')}</button>
      <button class="icon-btn" data-act="sheet" data-sheet="timer" aria-label="Sleep timer">${icon('moon')}</button>
    </div>
    <div class="vol">${icon('vol0')}<input type="range" min="0" max="100" value="${p.volume}" data-live="volume" aria-label="Volume" style="--p:${p.volume}%">${icon('vol')}</div>
    <button class="btn block" style="margin-top:14px" data-act="sheet" data-sheet="output">${icon('speaker')} ${esc(p.output?.name || 'Choose speaker')}</button>
    ${p.lastError ? `<p class="note" style="color:var(--danger)">${esc(p.lastError)}</p>` : ''}
  </div>`;
}

function trackLi(t, act, extra = '') {
  return `<li ${extra}><div class="thumb">${thumb(t.art)}</div>
    <button class="main" data-act="${act}" data-id="${esc(t.id)}"><div class="t ellipsis">${esc(t.title)}</div><div class="s ellipsis">${esc([t.artist, t.album].filter(Boolean).join(' · ') || ' ')}</div></button>
    ${t.duration ? `<span class="s muted">${fmt(t.duration)}</span>` : ''}`;
}

function tabLibrary() {
  const list = ui.library;
  return `<div class="row" style="margin:14px 0"><input type="search" placeholder="Search songs, artists, albums" value="${esc(ui.libQuery)}" data-live="libsearch" aria-label="Search library"></div>
    <div class="row" style="margin-bottom:10px">
      <button class="btn primary" data-act="playAll" ${list.length ? '' : 'disabled'}>${icon('play')} Play</button>
      <button class="btn" data-act="shuffleAll" ${list.length ? '' : 'disabled'}>${icon('shuffle')} Shuffle</button>
      <span class="grow"></span><span class="muted small">${list.length} songs</span>
    </div>
    ${list.length ? `<ul class="list">${list.map((t) => `${trackLi({ ...t, art: t.hasArt ? `/art/${t.id}` : null }, 'playLib')}<button class="icon-btn" data-act="enqueueLib" data-id="${esc(t.id)}" aria-label="Add to queue">${icon('plus')}</button></li>`).join('')}</ul>`
      : `<div class="empty">${S.library.scanning ? 'Scanning your music folder…' : 'No music found. Mount a folder at <code>/music</code> or browse a media server under Sources.'}</div>`}`;
}

function tabSources() {
  const b = ui.browse;
  if (!b) {
    return `<ul class="list" style="margin-top:12px">${S.servers.map((s) => `<li><div class="thumb">${icon('folder')}</div><button class="main" data-act="browse" data-server="${esc(s.id)}" data-object="0" data-title="${esc(s.name)}"><div class="t">${esc(s.name)}</div><div class="s">DLNA media server</div></button></li>`).join('')}</ul>
      ${S.servers.length ? '' : `<div class="empty">No DLNA media servers found on your network.<br><button class="btn" style="margin-top:12px" data-act="discover">${icon('refresh')} Search again</button></div>`}`;
  }
  return `<div class="row" style="margin:12px 0"><button class="icon-btn" data-act="browseUp" aria-label="Back">${icon('back')}</button><div class="grow ellipsis" style="font-weight:700">${esc(b.path.map((p) => p.title).join(' / '))}</div>
    ${b.items.length ? `<button class="chip" data-act="playFolder">${icon('play')} Play all</button>` : ''}</div>
    ${b.loading ? '<div class="empty">Loading…</div>' : `<ul class="list">
      ${b.containers.map((c) => `<li><div class="thumb">${icon('folder')}</div><button class="main" data-act="browse" data-server="${esc(b.server)}" data-object="${esc(c.id)}" data-title="${esc(c.title)}"><div class="t">${esc(c.title)}</div><div class="s">${c.childCount ?? ''}</div></button></li>`).join('')}
      ${b.items.map((t, i) => `${trackLi(t, 'playFolderItem', '')}</li>`.replace(`data-id="${esc(t.id)}"`, `data-id="${esc(t.id)}" data-i="${i}"`)).join('')}
    </ul>`}`;
}

function tabRadio() {
  return `<ul class="list" style="margin-top:12px">${S.stations.map((s) => `<li><div class="thumb">${icon('radio')}</div><button class="main" data-act="playStation" data-id="${esc(s.id)}"><div class="t">${esc(s.name)}</div><div class="s ellipsis">${esc(s.url)}</div></button><button class="icon-btn" data-act="delStation" data-id="${esc(s.id)}" aria-label="Remove station">${icon('trash')}</button></li>`).join('')}</ul>
    <form class="card stack" data-form="station" style="margin-top:12px">
      <label class="field"><span>Station name</span><input type="text" name="name" required placeholder="My station"></label>
      <label class="field"><span>Stream URL (MP3/AAC)</span><input type="url" name="url" required placeholder="https://…"></label>
      <div class="row"><button class="btn primary" type="submit">Save station</button><button class="btn" type="button" data-act="playUrlForm">Play now</button></div>
    </form>`;
}

function tabQueue() {
  const p = player();
  if (!p.queue.length) return '<div class="empty">The queue is empty.</div>';
  return `<ul class="list" style="margin-top:12px">${p.queue.map((t, i) => `<li class="${i === p.index ? 'current' : ''}"><div class="thumb">${thumb(t.art)}</div>
    <button class="main" data-act="playIndex" data-i="${i}"><div class="t ellipsis">${esc(t.title)}</div><div class="s ellipsis">${esc(t.artist || '')}</div></button>
    <button class="icon-btn" data-act="dequeue" data-i="${i}" aria-label="Remove">${icon('x')}</button></li>`).join('')}</ul>`;
}

function viewMusic() {
  const tabs = [['library', 'Library'], ['sources', 'Sources'], ['radio', 'Radio'], ['queue', 'Queue']];
  const body = { library: tabLibrary, sources: tabSources, radio: tabRadio, queue: tabQueue }[ui.tab]();
  return `<div class="two-col">${nowPlaying()}
    <div><div class="segmented" role="tablist" style="margin-top:18px">${tabs.map(([id, l]) => `<button role="tab" aria-selected="${ui.tab === id}" data-act="tab" data-tab="${id}">${l}</button>`).join('')}</div>${body}</div></div>`;
}

const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function describeDays(days) {
  if (!days?.length || days.length === 7) return 'Every day';
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return 'Weekdays';
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'Weekends';
  return days.map((d) => DAY_NAMES[d]).join(', ');
}

function viewRoutines() {
  return `<div class="row between"><h2>Scenes</h2><button class="chip" data-act="editScene">${icon('plus')} New scene</button></div>
    <div class="grid auto">${S.scenes.map((s) => `<div class="tile"><span class="ico">${esc(s.icon || '✨')}</span>
      <div class="label">${esc(s.name)}</div><div class="sub">${s.actions.length} step${s.actions.length === 1 ? '' : 's'}</div>
      <div class="row"><button class="btn primary" style="flex:1;min-height:36px" data-act="scene" data-id="${esc(s.id)}">Run</button><button class="icon-btn" data-act="editScene" data-id="${esc(s.id)}" aria-label="Edit ${esc(s.name)}">${icon('edit')}</button></div></div>`).join('')}</div>
    <div class="row between"><h2>Schedules</h2><button class="chip" data-act="editSchedule">${icon('plus')} New schedule</button></div>
    <div class="stack">${S.schedules.map((s) => `<div class="card row">
      <button class="grow" style="text-align:left" data-act="editSchedule" data-id="${esc(s.id)}"><div style="font-size:26px;font-weight:800;font-variant-numeric:tabular-nums">${esc(s.time)}</div><div class="muted small">${esc(s.name)} · ${describeDays(s.days)}</div></button>
      <button class="switch" role="switch" aria-checked="${!!s.enabled}" aria-label="Enable ${esc(s.name)}" data-act="toggleSchedule" data-id="${esc(s.id)}"></button></div>`).join('') || '<div class="empty">No schedules yet. Try a wake-up alarm that fades the music in.</div>'}</div>
    <p class="note" style="margin-top:14px">Schedules run on the Lumitunes server in its time zone (set <code>TZ</code> in Docker). The device's own timer only supports 1, 2, 4, 8 and 12 hours.</p>`;
}

function viewSettings() {
  const d = S.device;
  return `<h2>Device</h2>
    <form class="card stack" data-form="device">
      <label class="field"><span>Name</span><input type="text" name="name" value="${esc(d.name)}"></label>
      <div class="grid cols-2">
        <label class="field"><span>Device IP</span><input type="text" name="host" value="${esc(d.host)}" inputmode="decimal"></label>
        <label class="field"><span>UDP port</span><input type="number" name="port" value="${d.port}"></label>
        <label class="field"><span>Local UDP port</span><input type="number" name="localPort" value="${d.localPort}"></label>
        <label class="field"><span>PCM TCP port</span><input type="number" name="tcpPort" value="${d.tcpPort}"></label>
      </div>
      <p class="note">Default is <b>10.10.10.254</b>, the address the speaker uses for its own WiFi network. The server running Lumitunes has to be able to reach it: join that network, or bridge the speaker to your home WiFi.</p>
      <button class="btn primary" type="submit">Save</button>
    </form>
    <h2>Sockets</h2>
    <div class="card stack">${S.relays.map((r) => `<div class="row"><input type="text" value="${esc(r.name)}" data-relay-name="${r.ch}" aria-label="Socket ${r.ch} name">
      <button class="switch" role="switch" aria-checked="${r.enabled}" aria-label="Show socket ${r.ch}" data-act="relayEnabled" data-ch="${r.ch}"></button></div>`).join('')}</div>
    <h2>Music</h2>
    <div class="card stack">
      <div class="row between"><div><div style="font-weight:600">Local library</div><div class="muted small">${S.library.count} songs${S.library.scannedAt ? ` · scanned ${new Date(S.library.scannedAt).toLocaleString()}` : ''}</div></div><button class="btn" data-act="rescan">${icon('refresh')} Rescan</button></div>
      <label class="field"><span>Media URL the speaker uses to reach this server (leave blank to detect it automatically)</span><input type="url" data-setting="publicBaseUrl" value="${esc(S.settings.publicBaseUrl)}" placeholder="${esc(S.settings.baseUrl)}"></label>
      <button class="btn" data-act="sheet" data-sheet="output">${icon('speaker')} Speakers &amp; outputs</button>
    </div>
    <h2>Advanced</h2>
    <div class="card stack">
      <div class="row between"><span>Show GPIO controls</span><button class="switch" role="switch" aria-checked="${S.showGpio}" data-act="showGpio" aria-label="Show GPIO"></button></div>
      ${S.showGpio ? `<div class="grid cols-2">${[14, 16, 22].map((pin) => `<div class="row"><span class="grow">GPIO ${pin}</span><button class="chip" data-act="gpio" data-pin="${pin}" data-v="1">High</button><button class="chip" data-act="gpio" data-pin="${pin}" data-v="0">Low</button></div>`).join('')}</div>` : ''}
      <form class="row" data-form="raw"><input type="text" name="command" placeholder="FFAA MODE START BB" aria-label="Raw command"><button class="btn" type="submit">Send</button></form>
      <div class="log" aria-label="Device traffic">${S.traffic.slice().reverse().map((l) => `<div class="${l.dir}">${new Date(l.t).toLocaleTimeString()} ${l.dir === 'tx' ? '→' : '←'} ${esc(l.text)}</div>`).join('') || '<span class="muted">No traffic yet</span>'}</div>
    </div>
    <h2>About</h2>
    <div class="card"><p style="margin:0">Lumitunes is open-source software for Sylvania LiteTunes. It isn't affiliated with Sylvania or Macnie. <a href="/PROTOCOL.md" style="color:var(--c1)">Protocol notes</a></p></div>`;
}

// ------------------------------------------------------------------ sheets
function sheetTimer() {
  const opts = [[15, '15 min'], [30, '30 min'], [60, '1 hour', true], [120, '2 hours', true], [240, '4 hours', true], [480, '8 hours', true], [720, '12 hours', true]];
  return `<h3>Sleep timer</h3>
    <p class="muted small" style="margin-top:-6px">Turns the lights off and fades out the music.${S.sleepTimer ? ` Ends in ${timerLeft()}.` : ''}</p>
    ${opts.map(([m, l, native]) => `<button class="option ${S.sleepTimer?.minutes === m ? 'selected' : ''}" data-act="timer" data-min="${m}">${icon('moon')}<span class="grow">${l}</span>${native ? '<span class="badge">ON DEVICE</span>' : ''}</button>`).join('')}
    ${S.sleepTimer ? `<button class="btn danger block" style="margin-top:10px" data-act="timer" data-min="0">Cancel timer</button>` : ''}`;
}

function sheetOutput() {
  const p = player();
  return `<h3>Play on</h3>
    ${S.outputs.map((o) => `<button class="option ${p.output?.id === o.id ? 'selected' : ''}" data-act="selectOutput" data-id="${esc(o.id)}">${icon(o.kind === 'pcm' ? 'radio' : 'speaker')}<span class="grow"><div style="font-weight:600">${esc(o.name)}</div><div class="muted small">${o.kind === 'pcm' ? 'Raw audio stream to the LiteTunes (TCP 48898)' : esc([o.manufacturer, o.model].filter(Boolean).join(' ') || 'DLNA renderer')}</div></span></button>`).join('')}
    <button class="btn block" style="margin:10px 0" data-act="discover" ${S.discovering ? 'disabled' : ''}>${icon('refresh')} ${S.discovering ? 'Searching…' : 'Search again'}</button>
    <form class="row" data-form="manual"><input type="url" name="location" placeholder="http://10.10.10.254:49152/description.xml" aria-label="Renderer description URL"><button class="btn" type="submit">Add</button></form>`;
}

const ACTION_TYPES = {
  power: 'Light power', effect: 'Light effect', relay: 'Socket', relaysAll: 'All sockets', play: 'Play music', stop: 'Stop music',
  volume: 'Set volume', volumeRamp: 'Fade volume', sleep: 'Sleep timer', scene: 'Run scene', wait: 'Wait',
};
function actionParams(a, i) {
  const sel = (name, opts, val) => `<select data-ap="${i}" data-k="${name}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const num = (name, val, ph) => `<input type="number" data-ap="${i}" data-k="${name}" value="${esc(val ?? '')}" placeholder="${ph}">`;
  switch (a.type) {
    case 'power': case 'relaysAll': return sel('on', [['true', 'On'], ['false', 'Off']], a.on);
    case 'effect': return sel('n', S.effects.map((e) => [e.n, e.name]), a.n);
    case 'relay': return `<div class="row">${sel('ch', S.relays.map((r) => [r.ch, r.name]), a.ch)}${sel('on', [['true', 'On'], ['false', 'Off']], a.on)}</div>`;
    case 'play': return a.source === 'url' ? `<input type="url" data-ap="${i}" data-k="url" value="${esc(a.url || '')}" placeholder="Stream URL">` : sel('source', [['library-shuffle', 'Library, shuffled'], ['library-all', 'Library in order'], ['url', 'Stream URL…']], a.source);
    case 'volume': return num('value', a.value, '0–100');
    case 'volumeRamp': return `<div class="row">${num('to', a.to, 'to %')}${num('minutes', a.minutes, 'min')}</div>`;
    case 'sleep': return num('minutes', a.minutes, 'minutes');
    case 'scene': return sel('id', S.scenes.map((s) => [s.id, s.name]), a.id);
    case 'wait': return num('seconds', a.seconds, 'seconds');
    default: return '<span></span>';
  }
}
function sheetEditor() {
  const e = ui.sheet.draft;
  const isSched = ui.sheet.kind === 'schedules';
  return `<h3>${e.id ? 'Edit' : 'New'} ${isSched ? 'schedule' : 'scene'}</h3>
    <div class="stack">
      <div class="row">${isSched ? '' : `<input type="text" data-d="icon" value="${esc(e.icon || '')}" style="width:64px;text-align:center" aria-label="Icon (emoji)">`}<input type="text" data-d="name" value="${esc(e.name || '')}" placeholder="Name" aria-label="Name"></div>
      ${isSched ? `<input type="time" data-d="time" value="${esc(e.time || '07:00')}" aria-label="Time">
        <div class="days" role="group" aria-label="Days">${DAYS.map((l, d) => `<button type="button" aria-pressed="${(e.days || []).includes(d)}" aria-label="${DAY_NAMES[d]}" data-act="day" data-day="${d}">${l}</button>`).join('')}</div>
        <p class="muted small" style="margin:0">${describeDays(e.days)}</p>` : ''}
      <h2 style="margin-top:8px">Steps</h2>
      ${e.actions.map((a, i) => `<div class="action-row"><select data-atype="${i}" aria-label="Step ${i + 1}">${Object.entries(ACTION_TYPES).map(([k, l]) => `<option value="${k}" ${a.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${actionParams(a, i)}<button class="icon-btn" data-act="delAction" data-i="${i}" aria-label="Remove step">${icon('x')}</button></div>`).join('')}
      <button class="btn" data-act="addAction">${icon('plus')} Add step</button>
      <div class="row"><button class="btn primary grow" data-act="saveEditor">Save</button>${e.id ? `<button class="btn danger" data-act="deleteEditor">${icon('trash')}</button>` : ''}</div>
    </div>`;
}

function sheetEffect() {
  const e = S.effects[ui.sheet.n - 1];
  return `<h3>Effect #${e.n}</h3><div class="stack">
    <label class="field"><span>Name</span><input type="text" id="effName" value="${esc(e.name)}"></label>
    <div class="grid cols-2"><label class="field"><span>Colour 1</span><input type="color" id="effC1" value="${esc(e.colors[0])}" style="width:100%;height:44px;border:0;background:none"></label>
    <label class="field"><span>Colour 2</span><input type="color" id="effC2" value="${esc(e.colors[1])}" style="width:100%;height:44px;border:0;background:none"></label></div>
    <div class="row between"><span>Show on Home</span><button class="switch" role="switch" id="effFav" aria-checked="${!!e.favorite}" data-act="flip"></button></div>
    <button class="btn primary" data-act="saveEffect">Save</button></div>`;
}

function renderSheet() {
  const s = ui.sheet;
  $('#sheet').hidden = $('#sheetBackdrop').hidden = !s;
  if (!s) return;
  $('#sheet').innerHTML = { timer: sheetTimer, output: sheetOutput, editor: sheetEditor, effect: sheetEffect }[s.type]();
}
function openSheet(sheet) { ui.sheet = sheet; renderSheet(); $('#sheet').querySelector('button, input, select')?.focus(); }
function closeSheet() { ui.sheet = null; renderSheet(); }

// ------------------------------------------------------------------ render
function renderView() {
  if (!S) return;
  const v = { home: viewHome, light: viewLight, music: viewMusic, routines: viewRoutines, settings: viewSettings }[route()] || viewHome;
  $('#view').innerHTML = v();
}

function renderMini() {
  const p = player();
  const show = route() !== 'music' && p.current;
  const m = $('#mini');
  m.hidden = !show;
  if (!show) return;
  m.innerHTML = `<div class="thumb">${p.current.art ? `<img src="${esc(p.current.art)}" alt="">` : ''}</div>
    <a class="grow" href="#music" style="color:inherit;text-decoration:none"><div class="ellipsis" style="font-weight:700">${esc(p.current.title)}</div><div class="ellipsis muted small">${esc(p.output?.name || '')}</div></a>
    <button class="icon-btn" data-act="toggle" aria-label="${p.status === 'playing' ? 'Pause' : 'Play'}">${icon(p.status === 'playing' ? 'pause' : 'play')}</button>
    <button class="icon-btn" data-act="next" aria-label="Next">${icon('next')}</button>
    <div class="bar" data-live="minibar" style="width:${pct(livePos(), p.duration)}%"></div>`;
}

function render() {
  if (!S) return;
  applyTheme();
  $('#deviceName').textContent = S.device.name || 'Lumitunes';
  $('#outputChip').innerHTML = `${icon('speaker')} ${esc(S.player.output?.name || 'No speaker')}`;
  renderNav();
  renderMini();
  // Don't rebuild the view under the user's fingers or while they're typing.
  const a = document.activeElement;
  const typing = a && $('#view').contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName) && a.type !== 'range';
  if (!ui.interacting && !typing) renderView();
  if (ui.sheet && ['timer', 'output'].includes(ui.sheet.type)) renderSheet();
}

setInterval(() => {
  if (!S) return;
  const p = player();
  if (p.status !== 'playing' || ui.interacting) return;
  const pos = livePos();
  const seek = $('[data-live="seek"]');
  if (seek) { seek.value = Math.floor(pos); seek.style.setProperty('--p', `${pct(pos, p.duration)}%`); }
  const t = $('[data-live="pos"]'); if (t) t.textContent = fmt(pos);
  const b = $('[data-live="minibar"]'); if (b) b.style.width = `${pct(pos, p.duration)}%`;
}, 500);

// ------------------------------------------------------------------ actions
const actions = {
  power: () => post('/api/light/power', { on: !S.light.on }),
  nextEffect: () => post('/api/light/next-effect'),
  effect: (d) => post('/api/light/effect', { n: Number(d.n) }),
  toggleEditEffects: () => { ui.editEffects = !ui.editEffects; renderView(); },
  editEffect: (d) => openSheet({ type: 'effect', n: Number(d.n) }),
  flip: (_, el) => el.setAttribute('aria-checked', el.getAttribute('aria-checked') !== 'true'),
  saveEffect: async () => {
    await api('PUT', `/api/effects/${ui.sheet.n}`, { name: $('#effName').value, colors: [$('#effC1').value, $('#effC2').value], favorite: $('#effFav').getAttribute('aria-checked') === 'true' });
    closeSheet();
  },
  relay: (d) => post(`/api/relays/${d.ch}`),
  scene: async (d) => { await post(`/api/scenes/${encodeURIComponent(d.id)}/run`); toast('Scene started'); },
  sheet: (d) => openSheet({ type: d.sheet }),
  timer: async (d) => { const m = Number(d.min); if (m) await post('/api/light/timer', { minutes: m }); else await api('DELETE', '/api/light/timer'); closeSheet(); toast(m ? 'Sleep timer set' : 'Timer cancelled'); },
  toggle: () => post('/api/player/toggle'),
  next: () => post('/api/player/next'),
  prev: () => post('/api/player/prev'),
  mode: () => { const m = modeNext[player().mode]; toast(modeLabel[m]); return post('/api/player/mode', { mode: m }); },
  tab: (d) => { ui.tab = d.tab; if (d.tab === 'library') loadLibrary(); renderView(); },
  playAll: () => post('/api/player/queue', { library: true, ids: ui.library.map((t) => t.id) }),
  shuffleAll: async () => { await post('/api/player/mode', { mode: 'shuffle' }); return post('/api/player/queue', { library: true, ids: ui.library.map((t) => t.id), startIndex: Math.floor(Math.random() * ui.library.length) }); },
  playLib: (d) => post('/api/player/queue', { library: true, ids: ui.library.map((t) => t.id), startIndex: ui.library.findIndex((t) => t.id === d.id) }),
  enqueueLib: async (d) => { await post('/api/player/queue', { library: true, ids: [d.id], append: true }); toast('Added to queue'); },
  playIndex: (d) => post('/api/player/play', { index: Number(d.i) }),
  dequeue: (d) => api('DELETE', `/api/player/queue/${d.i}`),
  discover: () => { toast('Searching for speakers…'); return post('/api/outputs/discover'); },
  selectOutput: async (d) => { await post('/api/outputs/select', { id: d.id }); closeSheet(); },
  browse: async (d) => {
    const path = ui.browse && ui.browse.server === d.server ? [...ui.browse.path, { id: d.object, title: d.title }] : [{ id: d.object, title: d.title }];
    ui.browse = { server: d.server, path, containers: [], items: [], loading: true }; renderView();
    const r = await api('GET', `/api/servers/${encodeURIComponent(d.server)}/browse?objectId=${encodeURIComponent(d.object)}`).catch(() => ({ containers: [], items: [] }));
    Object.assign(ui.browse, r, { loading: false }); renderView();
  },
  browseUp: async () => {
    const b = ui.browse; b.path.pop();
    if (!b.path.length) { ui.browse = null; renderView(); return; }
    const last = b.path.pop();
    return actions.browse({ server: b.server, object: last.id, title: last.title });
  },
  playFolder: () => post('/api/player/queue', { items: ui.browse.items }),
  playFolderItem: (d) => post('/api/player/queue', { items: ui.browse.items, startIndex: Number(d.i) }),
  playStation: (d) => { const s = S.stations.find((x) => x.id === d.id); return post('/api/player/url', { url: s.url, title: s.name }); },
  delStation: (d) => api('DELETE', `/api/stations/${encodeURIComponent(d.id)}`),
  playUrlForm: (_, el) => { const f = el.closest('form'); if (f.url.value) post('/api/player/url', { url: f.url.value, title: f.name.value || undefined }); },
  editScene: (d) => openEditor('scenes', d.id),
  editSchedule: (d) => openEditor('schedules', d.id),
  toggleSchedule: (d) => { const s = S.schedules.find((x) => x.id === d.id); return api('PUT', `/api/schedules/${encodeURIComponent(d.id)}`, { enabled: !s.enabled }); },
  day: (d) => { const e = ui.sheet.draft; const n = Number(d.day); e.days = e.days.includes(n) ? e.days.filter((x) => x !== n) : [...e.days, n].sort(); renderSheet(); },
  addAction: () => { ui.sheet.draft.actions.push({ type: 'power', on: true }); renderSheet(); },
  delAction: (d) => { ui.sheet.draft.actions.splice(Number(d.i), 1); renderSheet(); },
  saveEditor: async () => {
    const { kind, draft } = ui.sheet;
    if (!draft.name?.trim()) { toast('Give it a name', true); return; }
    await (draft.id ? api('PUT', `/api/${kind}/${encodeURIComponent(draft.id)}`, draft) : post(`/api/${kind}`, draft));
    closeSheet(); toast('Saved');
  },
  deleteEditor: async () => { const { kind, draft } = ui.sheet; await api('DELETE', `/api/${kind}/${encodeURIComponent(draft.id)}`); closeSheet(); },
  relayEnabled: (d) => { const r = S.relays[d.ch - 1]; return api('PUT', `/api/relay-config/${d.ch}`, { enabled: !r.enabled }); },
  rescan: () => { toast('Rescanning library…'); return post('/api/library/rescan'); },
  showGpio: () => api('PUT', '/api/settings', { showGpio: !S.showGpio }),
  gpio: async (d) => { const r = await post('/api/gpio', { pin: Number(d.pin), value: Number(d.v) }); toast(r.reply || 'No reply from device', !r.reply || r.reply.includes('NOK')); },
};

function openEditor(kind, id) {
  const src = id ? S[kind].find((x) => x.id === id) : null;
  const draft = src ? JSON.parse(JSON.stringify(src)) : (kind === 'schedules'
    ? { name: '', enabled: true, time: '07:00', days: [1, 2, 3, 4, 5], actions: [{ type: 'power', on: true }] }
    : { name: '', icon: '✨', actions: [{ type: 'power', on: true }, { type: 'effect', n: 1 }] });
  draft.days ??= [];
  openSheet({ type: 'editor', kind, draft });
}

document.addEventListener('click', async (ev) => {
  if (ev.target === $('#sheetBackdrop')) return closeSheet();
  if (ev.target.closest('#outputChip')) return openSheet({ type: 'output' });
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.act];
  if (!fn) return;
  ev.preventDefault();
  try { await fn(el.dataset, el); } catch { /* toast already shown */ }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && ui.sheet) closeSheet();
  if (ev.key === ' ' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement?.tagName)) { ev.preventDefault(); actions.toggle(); }
});

// range inputs: hold off re-rendering while dragging, commit on release
document.addEventListener('pointerdown', (ev) => { if (ev.target.matches?.('input[type=range]')) ui.interacting = true; });
document.addEventListener('pointerup', () => { if (ui.interacting) setTimeout(() => { ui.interacting = false; }, 300); });
document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.type === 'range') el.style.setProperty('--p', `${pct(el.value, el.max)}%`);
  if (el.dataset.live === 'seek') { const t = $('[data-live="pos"]'); if (t) t.textContent = fmt(el.value); }
  if (el.dataset.live === 'libsearch') { ui.libQuery = el.value; clearTimeout(ui.searchT); ui.searchT = setTimeout(async () => { ui.library = await api('GET', `/api/library?q=${encodeURIComponent(ui.libQuery)}`); const list = $('#view'); const pos = el.selectionStart; renderView(); const s = $('[data-live="libsearch"]', list); s?.focus(); s?.setSelectionRange(pos, pos); }, 200); }
  // editor fields
  if (ui.sheet?.type === 'editor') {
    const d = ui.sheet.draft;
    if (el.dataset.d) d[el.dataset.d] = el.value;
    if (el.dataset.ap !== undefined) {
      const a = d.actions[Number(el.dataset.ap)];
      const k = el.dataset.k;
      a[k] = k === 'on' ? el.value === 'true' : ['n', 'ch', 'value', 'to', 'minutes', 'seconds'].includes(k) ? Number(el.value) : el.value;
      if (k === 'source') renderSheet();
    }
  }
});
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  try {
    if (el.dataset.live === 'seek') await post('/api/player/seek', { seconds: Number(el.value) });
    if (el.dataset.live === 'volume') await post('/api/player/volume', { volume: Number(el.value) });
    if (el.dataset.atype !== undefined) { ui.sheet.draft.actions[Number(el.dataset.atype)] = { type: el.value }; renderSheet(); }
    if (el.dataset.relayName) await api('PUT', `/api/relay-config/${el.dataset.relayName}`, { name: el.value });
    if (el.dataset.setting) await api('PUT', '/api/settings', { [el.dataset.setting]: el.value });
  } catch { /* toast shown */ }
  ui.interacting = false;
});
document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  ev.preventDefault();
  try {
    if (f.dataset.form === 'device') {
      const v = Object.fromEntries(new FormData(f));
      await api('PUT', '/api/settings', { device: { name: v.name, host: v.host, port: Number(v.port), localPort: Number(v.localPort), tcpPort: Number(v.tcpPort) } });
      toast('Device settings saved');
    }
    if (f.dataset.form === 'raw') { const r = await post('/api/raw', { command: f.command.value }); toast(r.reply ? `Reply: ${r.reply}` : 'Sent'); }
    if (f.dataset.form === 'station') { await post('/api/stations', { name: f.name.value, url: f.url.value }); f.reset(); toast('Station saved'); }
    if (f.dataset.form === 'manual') { await post('/api/outputs/manual', { location: f.location.value }); closeSheet(); toast('Speaker added'); }
  } catch { /* toast shown */ }
});

window.addEventListener('hashchange', () => { if (ui.sheet) closeSheet(); ui.browse = route() === 'music' ? ui.browse : null; render(); $('#view').focus({ preventScroll: true }); window.scrollTo(0, 0); });
if ('mediaSession' in navigator) {
  for (const [a, fn] of [['play', 'toggle'], ['pause', 'toggle'], ['nexttrack', 'next'], ['previoustrack', 'prev']]) {
    try { navigator.mediaSession.setActionHandler(a, () => actions[fn]()); } catch { /* unsupported */ }
  }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

connect();
loadLibrary();
