// Music view: now playing, library, sources, radio, queue, output sheet.
import { $, esc, fmt, S, ui, api, post, toast, route, player, livePos, pct, modeIcon, modeNext, modeLabel, thumb, safeArt, maActive, nowPlayingMark } from '../core.js';
import { icon } from '../icons.js';
import { sourceToggle, maTabsHtml, maDown, maBlocker, providerName as provName, handleInput as maInput } from './ma-music.js';
import { registerView, registerSheet, registerActions, registerForm, actions, renderView, closeSheet } from '../render.js';

function nowPlaying() {
  const p = player();
  const c = p.current;
  const pos = livePos();
  const ma = maActive();
  const down = ma && maDown();
  const dis = down ? ' disabled' : '';
  return `<div class="sticky">${sourceToggle()}
    <div class="art">${safeArt(c?.art) ? `<img src="${esc(safeArt(c.art))}" alt="">` : icon('music')}</div>
    <div class="np-title title-2 ellipsis">${esc(c?.title || 'Nothing playing')}</div>
    <div class="np-artist ellipsis">${esc(c ? [c.artist, c.album].filter(Boolean).join(' — ') : down ? maBlocker() : ma ? 'Search Music Assistant to play something' : 'Pick something from your library')}${ma && p.provider ? ` <span class="badge prov-badge">${esc(provName(p.provider))}</span>` : ''}</div>
    <input type="range" min="0" max="${Math.max(1, p.duration)}" value="${Math.floor(pos)}" step="1" class="slider seek" data-live="seek" aria-label="Seek" style="--v:${pct(pos, p.duration)}%" ${p.duration && !down ? '' : 'disabled'}>
    <div class="times num footnote"><span data-live="pos">${fmt(pos)}</span><span>${p.duration ? fmt(p.duration) : (c ? 'Live' : '')}</span></div>
    <div class="transport">
      <button class="icon-btn ${p.mode !== 'once' ? 'on' : ''}" data-act="mode"${dis} aria-label="${modeLabel[p.mode]}" title="${modeLabel[p.mode]}">${icon(modeIcon[p.mode])}</button>
      <button class="icon-btn" data-act="prev"${dis} aria-label="Previous">${icon('prev')}</button>
      <button class="icon-btn play-btn" data-act="toggle"${dis} aria-label="${p.status === 'playing' ? 'Pause' : 'Play'}">${icon(p.status === 'playing' ? 'pause' : 'play')}</button>
      <button class="icon-btn" data-act="next"${dis} aria-label="Next">${icon('next')}</button>
      <button class="icon-btn" data-act="sheet" data-sheet="timer" aria-label="Sleep timer">${icon('moon')}</button>
    </div>
    <div class="vol">${icon('vol')}<input type="range" class="slider" min="0" max="100" value="${p.volume}" data-out="volOut" data-live="volume"${dis} aria-label="Volume" style="--v:${p.volume}%"><output id="volOut" class="num">${p.volume}%</output></div>
    ${ma ? `<div class="speaker-static" data-ma="speaker">${icon('speaker')} <span class="ellipsis">${esc(`Music Assistant - ${p.output?.name || 'player'}`)}</span></div>`
      : `<button class="btn btn-wide out-row" data-act="sheet" data-sheet="output">${icon('speaker')}<span class="ellipsis">${esc(p.output?.name || 'Choose speaker')}</span></button>`}
    ${p.lastError && !down ? `<p class="note status status-error">${icon('warn')}<span>${esc(p.lastError)}</span></p>` : ''}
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
      <button class="btn" data-act="playAll" ${list.length ? '' : 'disabled'}>${icon('play')}<span>Play</span></button>
      <button class="btn" data-act="shuffleAll" ${list.length ? '' : 'disabled'}>${icon('shuffle')}<span>Shuffle</span></button>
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
  return `<div class="row" style="margin:12px 0"><button class="icon-btn" data-act="browseUp" aria-label="Back">${icon('back')}</button><div class="grow ellipsis strong">${esc(b.path.map((p) => p.title).join(' / '))}</div>
    ${b.items.length ? `<button class="btn" data-act="playFolder">${icon('play')}<span>Play all</span></button>` : ''}</div>
    ${b.loading ? '<div class="empty">Loading…</div>' : `<ul class="list">
      ${b.containers.map((c) => `<li><div class="thumb">${icon('folder')}</div><button class="main" data-act="browse" data-server="${esc(b.server)}" data-object="${esc(c.id)}" data-title="${esc(c.title)}"><div class="t">${esc(c.title)}</div><div class="s">${c.childCount ?? ''}</div></button></li>`).join('')}
      ${b.items.map((t, i) => `${trackLi(t, 'playFolderItem', '')}</li>`.replace(`data-id="${esc(t.id)}"`, `data-id="${esc(t.id)}" data-i="${i}"`)).join('')}
    </ul>`}`;
}

function tabRadio() {
  return `<ul class="list" style="margin-top:12px">${S.stations.map((s) => `<li><div class="thumb">${icon('radio')}</div><button class="main" data-act="playStation" data-id="${esc(s.id)}"><div class="t">${esc(s.name)}</div><div class="s ellipsis">${esc(s.url)}</div></button><button class="icon-btn" data-act="delStation" data-id="${esc(s.id)}" aria-label="Remove station">${icon('trash')}</button></li>`).join('')}</ul>
    <form class="card stack" data-form="station" style="margin-top:12px">
      <label class="form-field"><span>Station name</span><input type="text" name="name" required placeholder="My station"></label>
      <label class="form-field"><span>Stream URL (MP3/AAC)</span><input type="url" name="url" required placeholder="https://…"></label>
      <div class="row"><button class="btn" type="submit">Save station</button><button class="btn" type="button" data-act="playUrlForm">Play now</button></div>
    </form>`;
}

function tabQueue() {
  const p = player();
  if (!p.queue.length) return '<div class="empty">The queue is empty.</div>';
  return `<ul class="list" style="margin-top:12px">${p.queue.map((t, i) => `<li class="${i === p.index ? 'current' : ''}"${i === p.index ? ' aria-current="true"' : ''}><div class="thumb">${thumb(t.art)}</div>
    <button class="main" data-act="playIndex" data-i="${i}"><div class="t ellipsis">${i === p.index ? nowPlayingMark() : ''}${esc(t.title)}</div><div class="s ellipsis">${esc(t.artist || '')}</div></button>
    <button class="icon-btn" data-act="dequeue" data-i="${i}" aria-label="Remove">${icon('x')}</button></li>`).join('')}</ul>`;
}

function viewMusic() {
  if (maActive()) return `<h1 class="large-title page-title">Music</h1><div class="two-col">${nowPlaying()}<div>${maTabsHtml()}</div></div>`;
  const tabs = [['library', 'Library'], ['sources', 'Sources'], ['radio', 'Radio'], ['queue', 'Queue']];
  const body = { library: tabLibrary, sources: tabSources, radio: tabRadio, queue: tabQueue }[ui.tab]();
  return `<h1 class="large-title page-title">Music</h1><div class="two-col">${nowPlaying()}
    <div><div class="segmented" role="tablist" aria-label="Music">${tabs.map(([id, l]) => `<button role="tab" aria-selected="${ui.tab === id}" data-act="tab" data-tab="${id}">${l}</button>`).join('')}</div>${body}</div></div>`;
}

function sheetOutput() {
  const p = player();
  if (maActive()) {
    return `<h3>Play on</h3><p class="muted">This speaker is playing through Music Assistant (${esc(p.output?.name || 'player')}). Use Lumitunes to pick a different speaker.</p>
      <button class="btn btn-wide" data-act="maSource" data-source="lumitunes">Use Lumitunes instead</button>`;
  }
  return `<h3>Play on</h3>
    ${S.outputs.map((o) => `<button class="option ${p.output?.id === o.id ? 'selected' : ''}" data-act="selectOutput" data-id="${esc(o.id)}">${icon(o.kind === 'pcm' ? 'radio' : 'speaker')}<span class="grow"><div class="semibold">${esc(o.name)}</div><div class="muted small">${o.kind === 'pcm' ? 'Raw audio stream to the LiteTunes (TCP 48898)' : esc([o.manufacturer, o.model].filter(Boolean).join(' ') || 'DLNA renderer')}</div></span>${p.output?.id === o.id ? icon('check') : ''}</button>`).join('')}
    <button class="btn btn-wide" style="margin:10px 0" data-act="discover" ${S.discovering ? 'disabled' : ''}>${icon('refresh')} ${S.discovering ? 'Searching…' : 'Search again'}</button>
    <form class="row" data-form="manual"><input type="url" name="location" placeholder="http://10.10.10.254:49152/description.xml" aria-label="Renderer description URL"><button class="btn" type="submit">Add</button></form>`;
}

export async function loadLibrary() {
  ui.library = await api('GET', `/api/library?q=${encodeURIComponent(ui.libQuery)}`).catch(() => []);
  if (route() === 'music' && ui.tab === 'library') renderView();
}

// Delegated input/change handlers, called from app.js.
export function handleInput(el) {
  if (maInput(el)) return;
  if (el.dataset.live === 'seek') { const t = $('[data-live="pos"]'); if (t) t.textContent = fmt(el.value); }
  if (el.dataset.live === 'libsearch') { ui.libQuery = el.value; clearTimeout(ui.searchT); ui.searchT = setTimeout(async () => { ui.library = await api('GET', `/api/library?q=${encodeURIComponent(ui.libQuery)}`); const list = $('#view'); const pos = el.selectionStart; renderView(); const s = $('[data-live="libsearch"]', list); s?.focus(); s?.setSelectionRange(pos, pos); }, 200); }
}
export async function handleChange(el) {
    if (el.dataset.live === 'seek') await post('/api/player/seek', { seconds: Number(el.value) });
    if (el.dataset.live === 'volume') await post('/api/player/volume', { volume: Number(el.value) });
}

registerView('music', viewMusic);
registerSheet('output', sheetOutput);
registerForm('station', async (f) => { await post('/api/stations', { name: f.name.value, url: f.url.value }); f.reset(); toast('Station saved'); });
registerForm('manual', async (f) => { await post('/api/outputs/manual', { location: f.location.value }); closeSheet(); toast('Speaker added'); });
registerActions({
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
});
