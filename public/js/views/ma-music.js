// Music tab, Music Assistant mode (S04 design section 6): source toggle, Search / Library / Queue, result action sheet.
// State comes only from S (GET /api/state and /ws): S.ma, S.player. UI-only state (query, last reply) lives in ui.ma*.
// Every string that came from Music Assistant (names, artists, albums, providers, art URLs, ids) is escaped with esc()
// when it is rendered, and art goes into an <img src> only through safeArt() (http(s) or a same-origin path).
import { $, esc, S, ui, api, post, request, toast, thumb, maEnabled, maRow, maActive, nowPlayingMark } from '../core.js';
import { icon } from '../icons.js';
import { registerSheet, registerActions, renderView, openSheet, closeSheet } from '../render.js';

const device = () => S.defaultDevice;
const KINDS = [['playlists', 'Playlists'], ['radios', 'Radio'], ['albums', 'Albums'], ['artists', 'Artists'], ['tracks', 'Tracks']];
const GROUPS = [['tracks', 'Tracks'], ['albums', 'Albums'], ['artists', 'Artists'], ['playlists', 'Playlists'], ['radios', 'Radio stations']];
const TABS = [['search', 'Search'], ['library', 'Library'], ['queue', 'Queue']];

// ------------------------------------------------------------------ pure helpers (also used by tests)
// "ws://ma.local:8095/ws" -> "http://ma.local:8095". Only the origin is kept (no credentials, no path); anything else -> ''.
export function maWebUrl(saved) {
  if (typeof saved !== 'string' || !saved.trim()) return '';
  const raw = saved.trim();
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { return ''; }
  const proto = { 'ws:': 'http:', 'http:': 'http:', 'wss:': 'https:', 'https:': 'https:' }[u.protocol];
  return proto ? `${proto}//${u.host}` : '';
}
// "apple_music" -> "Apple Music". Prefers the name Music Assistant gave the provider.
export function providerName(id) {
  const known = (S?.ma?.providers ?? []).find((p) => p.id === id || p.domain === id);
  if (known?.name) return known.name;
  return String(id ?? '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
// Which actions the sheet offers for an item: radio stations can't start a radio; artists can't be queued next or added.
export function itemActions(item) {
  const t = item?.mediaType;
  const out = [['now', 'Play now']];
  if (t !== 'artist') out.push(['next', 'Play next'], ['add', 'Add to queue']);
  if (t !== 'radio') out.push(['radio', 'Start radio']);
  return out;
}

// ------------------------------------------------------------------ source toggle (shown whenever MA is enabled)
const STATUS_COPY = {
  MA_AUTH_REQUIRED: 'Music Assistant needs a token.',
  MA_AUTH_FAILED: "That token wasn't accepted.",
  MA_UNREACHABLE: "Can't reach Music Assistant at that address.",
  MA_PROTOCOL: "Music Assistant sent something LiteTunes doesn't understand.",
};
// Plain-text reason Music Assistant can't be chosen (the toggle appends a Settings link), or null when it can.
export function maBlocker() {
  const st = S?.ma?.status ?? {};
  if (st.state !== 'connected') {
    if (st.code === 'MA_VERSION_TOO_OLD') {
      const min = S.ma.minVersion;
      return `${st.serverVersion ? `Music Assistant ${st.serverVersion}` : 'Music Assistant'} is too old for LiteTunes.${min ? ` Update it to ${min} or newer.` : ''}`;
    }
    return STATUS_COPY[st.code] ?? "Music Assistant isn't connected.";
  }
  const row = maRow();
  if (!row || !row.playerId || row.ok === false) return "This speaker isn't linked to a Music Assistant player.";
  return null;
}

// True when Music Assistant is on but not connected (down, unreachable, too old, auth). Transport is disabled then.
export const maDown = () => maEnabled() && S?.ma?.status?.state !== 'connected';

export function sourceToggle() {
  if (!maEnabled()) return '';
  const on = maActive();
  const reason = maBlocker();
  const down = maDown();
  // The reason is shown under the toggle: when MA can't be chosen, and when MA is the source but offline (above the fold).
  const showReason = reason && (!on || down);
  return `<div class="src" data-ma="source">
    <div class="segmented src-toggle" role="radiogroup" aria-label="Music source" data-rove>
      <button type="button" role="radio" aria-checked="${!on}" data-act="maSource" data-source="lumitunes" tabindex="${on ? -1 : 0}" data-row="ma-src-l">Lumitunes</button>
      <button type="button" role="radio" aria-checked="${on}" data-act="maSource" data-source="music-assistant" ${!on && reason ? `disabled aria-describedby="ma-reason"` : ''} tabindex="${on ? 0 : -1}" data-row="ma-src-m">Music Assistant</button>
    </div>
    ${showReason ? `<p class="note src-reason" id="ma-reason" ${on ? 'role="status"' : ''}>${esc(reason.replace(/\.$/, ''))} - <a href="#settings">Settings</a>${down ? ` <button type="button" class="btn" data-act="maReconnectNow">Reconnect</button>` : ''}</p>` : ''}</div>`;
}

// ------------------------------------------------------------------ states
function offlinePanel() {
  const st = S.ma.status ?? {};
  const head = st.code === 'MA_VERSION_TOO_OLD' ? maBlocker() : (STATUS_COPY[st.code] ?? "Music Assistant isn't connected.");
  const link = `<a href="#settings">Settings</a>`;
  return `<div class="empty ma-empty" data-ma="down"><p>${esc(head)}</p><p class="small">Check the connection in ${link}.</p>
    <button class="btn" data-act="maReconnectNow">Reconnect</button>
    <button class="btn" data-act="maSource" data-source="lumitunes">Use Lumitunes instead</button></div>`;
}
function noProvidersPanel() {
  const url = maWebUrl(S.ma.url);
  return `<div class="empty ma-empty" data-ma="no-providers"><p>Music Assistant has no music providers yet. Add Spotify, Apple Music or others in Music Assistant, under Settings &gt; Providers.</p>
    ${url ? `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open Music Assistant</a>` : ''}</div>`;
}
const connected = () => S.ma?.status?.state === 'connected';

function providerStrip() {
  const list = S.ma.providers ?? [];
  if (!list.length) return '';
  return `<ul class="provs" aria-label="Music providers">${list.map((p) => `<li class="prov ${p.available === false ? 'off' : ''}">${esc(p.name)}${p.available === false ? '<span class="sr"> (unavailable)</span>' : ''}</li>`).join('')}</ul>`;
}

// ------------------------------------------------------------------ rows
function itemRow(item, kind, i) {
  const sub = [item.artist, item.album].filter(Boolean).join(' · ') || ({ track: 'Track', album: 'Album', artist: 'Artist', playlist: 'Playlist', radio: 'Radio' }[item.mediaType] ?? '');
  return `<li><div class="thumb">${thumb(item.art)}</div>
    <button class="main" data-act="maItem" data-kind="${esc(kind)}" data-i="${i}"><div class="t ellipsis">${esc(item.name)}</div><div class="s ellipsis">${esc(sub)}</div></button>
    ${item.provider ? `<span class="badge prov-badge">${esc(providerName(item.provider))}</span>` : ''}</li>`;
}

function searchBody() {
  if (S.ma.providers && S.ma.providers.length === 0 && connected()) return noProvidersPanel();
  const r = ui.maResults;
  let results = '';
  if (ui.maError) results = `<div class="empty">${esc(ui.maError)}</div>`;
  else if (r?.noProviders) results = noProvidersPanel();
  else if (r) {
    const total = GROUPS.reduce((n, [k]) => n + (r.results?.[k]?.length ?? 0), 0);
    results = total === 0 ? `<div class="empty" data-ma="no-match">No match found for "${esc(r.query)}"</div>`
      : GROUPS.filter(([k]) => r.results?.[k]?.length).map(([k, label]) => `<h2>${label}</h2><ul class="list">${r.results[k].map((it, i) => itemRow(it, `s:${k}`, i)).join('')}</ul>`).join('');
  } else if (!ui.maQuery.trim()) results = '<div class="empty">Search songs, albums, artists, playlists and radio from your Music Assistant providers.</div>';
  return `<div class="row" style="margin:14px 0 8px"><input type="search" placeholder="Search music" value="${esc(ui.maQuery)}" data-live="masearch" aria-label="Search Music Assistant" autocomplete="off"></div>
    ${providerStrip()}
    <div data-live="maresults">${results}</div>`;
}

function libraryBody() {
  if (S.ma.providers && S.ma.providers.length === 0 && connected()) return noProvidersPanel();
  const l = ui.maLib;
  let body;
  if (!l || l.loading) body = '<div class="empty">Loading…</div>';
  else if (l.error) body = `<div class="empty">${esc(l.error)}</div>`;
  else if (!l.items.length) body = '<div class="empty">Nothing in this part of your library yet.</div>';
  else body = `<ul class="list">${l.items.map((it, i) => itemRow(it, `l:${ui.maKind}`, i)).join('')}</ul>`;
  return `<div class="chips" role="group" aria-label="Library" style="margin-top:12px">${KINDS.map(([k, label]) => `<button class="chip ${ui.maKind === k ? 'active' : ''}" aria-pressed="${ui.maKind === k}" data-act="maKind" data-kind="${k}">${label}</button>`).join('')}</div>${body}`;
}

function queueBody() {
  const p = S.player;
  if (!p.queue.length) return '<div class="empty">The queue is empty.</div>';
  return `<ul class="list" style="margin-top:12px">${p.queue.map((t, i) => `<li class="${i === p.index ? 'current' : ''}"${i === p.index ? ' aria-current="true"' : ''}><div class="thumb">${thumb(t.art)}</div>
    <button class="main" data-act="playIndex" data-i="${i}"><div class="t ellipsis">${i === p.index ? nowPlayingMark() : ''}${esc(t.title)}</div><div class="s ellipsis">${esc(t.artist || '')}</div></button>
    ${t.provider ? `<span class="badge prov-badge">${esc(providerName(t.provider))}</span>` : ''}
    <button class="icon-btn" data-act="dequeue" data-i="${i}" aria-label="Remove">${icon('x')}</button></li>`).join('')}</ul>`;
}

// The right-hand column in MA mode (the Now Playing column is shared with music.js).
export function maTabsHtml() {
  const tab = TABS.some(([id]) => id === ui.maTab) ? ui.maTab : 'search';
  const body = !connected() ? offlinePanel() : { search: searchBody, library: libraryBody, queue: queueBody }[tab]();
  return `<div class="segmented" role="tablist" aria-label="Music Assistant" style="margin-top:18px" data-rove>${TABS.map(([id, l]) => `<button role="tab" aria-selected="${tab === id}" data-act="maTab" data-tab="${id}" id="ma-tab-${id}" aria-controls="ma-panel" tabindex="${tab === id ? 0 : -1}" data-row="ma-tab-${id}">${l}</button>`).join('')}</div>
    <div role="tabpanel" id="ma-panel" aria-labelledby="ma-tab-${tab}">${body}</div>`;
}

// ------------------------------------------------------------------ sheet
function sheetItem() {
  const it = ui.sheet.item;
  const sub = [it.artist, it.album].filter(Boolean).join(' · ');
  return `<h3>${esc(it.name)}</h3>${sub ? `<p class="muted" style="margin:-8px 0 10px">${esc(sub)}</p>` : ''}
    ${itemActions(it).map(([mode, label]) => `<button class="option" data-id="${mode}" data-act="maPlay" data-mode="${mode}">${icon(mode === 'radio' ? 'radio' : mode === 'add' ? 'plus' : 'play')}<span class="grow">${label}</span></button>`).join('')}
    <button class="btn block" style="margin-top:10px" data-act="closeSheet">Cancel</button>`;
}

// ------------------------------------------------------------------ search and library requests
const errorText = (r) => (r.status === 409 ? "Music Assistant isn't connected." : r.data?.error || `Search failed (${r.status})`);

function refocus(sel, el) {
  const pos = el?.selectionStart ?? null;
  renderView();
  const f = $(sel);
  if (f && el) { f.focus({ preventScroll: true }); if (pos !== null) f.setSelectionRange?.(pos, pos); }
}

// One persistent live region lives outside #view (index.html), so it is not rebuilt by renderView() and screen readers hear it.
function announce(text) { const el = $('#maStatus'); if (el) el.textContent = text; }
export function summary(r, error) {
  if (error) return error;
  if (!r) return '';
  if (r.noProviders) return 'Music Assistant has no music providers yet.';
  const n = GROUPS.reduce((c, [k]) => c + (r.results?.[k]?.length ?? 0), 0);
  return n === 0 ? `No match found for "${r.query}"` : `${n} result${n === 1 ? '' : 's'}`;
}

async function runSearch(q, el) {
  const seq = ++ui.maSeq;
  q = q.trim();
  if (!q) { ui.maResults = null; ui.maError = null; announce(''); refocus('[data-live="masearch"]', el); return; }
  const status = $('[data-live="maresults"]');
  if (status) status.setAttribute('aria-busy', 'true');
  let r;
  try { r = await request('GET', `/api/ma/search?q=${encodeURIComponent(q.slice(0, 200))}&limit=10`); } catch (e) { r = { ok: false, status: 0, data: { error: e.message } }; }
  if (seq !== ui.maSeq) return; // a newer search started: drop this reply
  if (r.ok) { ui.maResults = r.data; ui.maError = null; } else { ui.maResults = null; ui.maError = errorText(r); }
  announce(summary(ui.maResults, ui.maError));
  refocus('[data-live="masearch"]', document.activeElement === el ? el : null);
}

async function loadLib(kind) {
  ui.maKind = kind;
  ui.maLib = { loading: true, items: [] };
  renderView();
  let r;
  try { r = await request('GET', `/api/ma/library/${encodeURIComponent(kind)}?limit=50`); } catch (e) { r = { ok: false, status: 0, data: { error: e.message } }; }
  if (ui.maKind !== kind) return;
  ui.maLib = r.ok ? { items: r.data.items ?? [] } : { items: [], error: errorText(r) };
  renderView();
}

// Delegated input handler, called from music.js. Returns true when it handled the element.
export function handleInput(el) {
  if (el.dataset.live !== 'masearch') return false;
  ui.maQuery = el.value;
  clearTimeout(ui.maT);
  ui.maT = setTimeout(() => runSearch(el.value, el), 300);
  return true;
}

registerSheet('maitem', sheetItem);
registerActions({
  maReconnectNow: async () => { await post('/api/ma/reconnect'); toast('Reconnecting to Music Assistant…'); },
  maSource: async (d) => {
    const r = await api('PUT', `/api/ma/source/${encodeURIComponent(device())}`, { source: d.source });
    const warn = (r.warnings ?? []).includes('MA_STOP_FAILED');
    if (ui.sheet) closeSheet();
    toast(warn ? "Switched. Music Assistant didn't confirm it stopped." : d.source === 'music-assistant' ? 'Using Music Assistant' : 'Using Lumitunes');
  },
  maTab: (d) => { ui.maTab = d.tab; if (d.tab === 'library' && !ui.maLib) loadLib(ui.maKind); else renderView(); },
  maKind: (d) => loadLib(d.kind),
  maItem: (d) => {
    const list = d.kind.startsWith('s:') ? ui.maResults?.results?.[d.kind.slice(2)] : ui.maLib?.items;
    const item = list?.[Number(d.i)];
    if (item) openSheet({ type: 'maitem', item });
  },
  maPlay: async (d) => {
    const it = ui.sheet?.item;
    if (!it) return;
    const radio = d.mode === 'radio';
    await post('/api/ma/queue/play', { uri: it.uri, mode: radio ? 'now' : d.mode, radio, device: device() });
    closeSheet();
    toast({ now: 'Playing', next: 'Playing next', add: 'Added to queue', radio: 'Radio started' }[d.mode]);
  },
  closeSheet: () => closeSheet(),
});
