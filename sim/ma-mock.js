// Music Assistant server mock (S03 T1): the WebSocket API subset Lumitunes uses, with fault injection for tests.
// Every MA name and frame shape comes from src/ma/protocol.js, so a corrected assumption is fixed in one place.
//
//   node sim/ma-mock.js                                  # ws://0.0.0.0:8095/ws, no token, version 2.6.0
//   MA_MOCK_PORT=18095 MA_MOCK_TOKEN=secret MA_MOCK_VERSION=2.4.0 node sim/ma-mock.js
//   MA_MOCK_AUTH_MODE=header node sim/ma-mock.js         # check the Bearer header on the upgrade (401) instead of `auth`
//
// The CLI serves one player whose id is the simulator's default UDN, so `npm run sim` + this mock auto-map.
//   MA_MOCK_SCENARIO=default|none|no-match|old   # none: no music providers; no-match: search finds nothing; old: server 2.4.0 (MA_MOCK_VERSION still wins)
//
// S04 (T1): music providers, search/library/browse, players/cmd/*, player_queues/*, and the player_updated /
// queue_updated / queue_items_updated / queue_time_updated events a real MA pushes after every state change.
// The mock NEVER talks to the simulator's DLNA renderer: any renderer call seen in a test came from Lumitunes.
// Hooks: commands(prefix?), player(id), setPlayerState(id, patch), advance(sec, id?), setProviders(list), plus the
// test-only holdEvents()/releaseEvents() (buffer the state events, to prove no state is faked before MA says so).
// Every S04 MA name below is assumed (see WIRE); a corrected name is a one-line change in WIRE and src/ma/protocol.js.
//
// Test-only extras beyond the design's interface:
//   - command `echo` replies with its args (to tell replies apart in reorder tests);
//   - holdNext(command): the next such command gets no reply (pending requests, timeouts);
//   - sendRaw(frame) to any socket (stray replies);
//   - `sent` log of replies in send order, `openSockets`, and option `rawInfo` (a raw first frame instead of server info);
//   - the mock deliberately echoes the offered token in its `auth` error details, like a careless server would,
//     so tests can prove the client redacts what the server says.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { CMD, EVT, DEFAULT_PORT, DEFAULT_PATH, ERROR_CODE } from '../src/ma/protocol.js';
import { DEFAULT_SIM_UUID, DEFAULT_SIM_NAME } from './simulator.js';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const REORDER_WINDOW_MS = 30;

/** Assumed S04 wire names (the single place this file defines them; protocol.js is expected to carry the same strings). */
export const WIRE = Object.freeze({
  PROVIDERS: 'providers',
  SEARCH: 'music/search',
  LIBRARY: (kind) => `music/${kind}/library_items`,
  BROWSE: 'music/browse',
  PLAY: 'players/cmd/play', PAUSE: 'players/cmd/pause', STOP: 'players/cmd/stop', NEXT: 'players/cmd/next',
  PREVIOUS: 'players/cmd/previous', VOLUME_SET: 'players/cmd/volume_set',
  ACTIVE_QUEUE: 'player_queues/get_active_queue', QUEUE_ITEMS: 'player_queues/items', PLAY_MEDIA: 'player_queues/play_media',
  PLAY_INDEX: 'player_queues/play_index', SEEK: 'player_queues/seek', SHUFFLE: 'player_queues/shuffle',
  REPEAT: 'player_queues/repeat', DELETE_ITEM: 'player_queues/delete_item', CLEAR: 'player_queues/clear',
  EVT_QUEUE_UPDATED: 'queue_updated', EVT_QUEUE_ITEMS_UPDATED: 'queue_items_updated',
  EVT_QUEUE_TIME_UPDATED: 'queue_time_updated', EVT_PROVIDERS_UPDATED: 'providers_updated',
});
/** Error codes for argument and lookup problems (the real numbers are unknown; clients only see MA_COMMAND_FAILED). */
export const MOCK_ERROR = Object.freeze({ INVALID_ARGS: 2, NOT_FOUND: 3 });
export const MEDIA_TYPES = Object.freeze(['track', 'album', 'artist', 'playlist', 'radio']);
const LIBRARY_KINDS = Object.freeze({ tracks: 'track', albums: 'album', artists: 'artist', playlists: 'playlist', radios: 'radio' });
const REPEAT_MODES = Object.freeze(['off', 'one', 'all']);

class Fail extends Error { constructor(code, details) { super(details); this.code = code; } }

const T = (provider, id, name, artist, album, duration) => ({ uri: `${provider}://track/${id}`, name, artist, album, provider, duration });
/** Catalog entries: {uri, name, artist?, album?, provider, duration?, art?, track_uris?} grouped by library kind. */
export function defaultCatalog() {
  return {
    tracks: [
      T('spotify', 'sp-1', 'Hey Jude', 'The Beatles', 'Past Masters', 431),
      T('spotify', 'sp-2', 'Blue in Green', 'Miles Davis', 'Kind of Blue', 337),
      T('spotify', 'sp-3', 'Take Five', 'Dave Brubeck', 'Time Out', 324),
      T('apple_music', 'am-1', 'Hey Ya!', 'OutKast', 'Speakerboxxx/The Love Below', 235),
      T('apple_music', 'am-2', 'So What', 'Miles Davis', 'Kind of Blue', 562),
      T('apple_music', 'am-3', 'Freddie Freeloader', 'Miles Davis', 'Kind of Blue', 589),
    ],
    albums: [
      { uri: 'spotify://album/sa-1', name: 'Past Masters', artist: 'The Beatles', provider: 'spotify', track_uris: ['spotify://track/sp-1'] },
      { uri: 'apple_music://album/aa-1', name: 'Kind of Blue', artist: 'Miles Davis', provider: 'apple_music', track_uris: ['apple_music://track/am-2', 'apple_music://track/am-3'] },
    ],
    artists: [
      { uri: 'spotify://artist/sar-1', name: 'Miles Davis', provider: 'spotify' },
      { uri: 'apple_music://artist/aar-1', name: 'OutKast', provider: 'apple_music' },
    ],
    playlists: [
      { uri: 'spotify://playlist/spl-1', name: 'Morning Jazz', provider: 'spotify', track_uris: ['spotify://track/sp-2', 'spotify://track/sp-3'] },
    ],
    radios: [
      { uri: 'apple_music://radio/ar-1', name: 'Jazz FM', provider: 'apple_music', duration: 0 },
    ],
  };
}
/** Default providers: two music services. `[]` means none configured. */
export const defaultProviders = () => [
  { instance_id: 'spotify', domain: 'spotify', name: 'Spotify', type: 'music', available: true },
  { instance_id: 'apple_music', domain: 'apple_music', name: 'Apple Music', type: 'music', available: true },
];
const providerEntry = (p) => ({
  instance_id: p.instance_id ?? p.id ?? p.domain, domain: p.domain ?? p.instance_id ?? p.id, name: p.name ?? p.id ?? p.domain,
  type: p.type ?? 'music', available: p.available !== false,
});

/** A player in MA's assumed shape (protocol.js PLAYER_FIELDS). */
export function maPlayer({ id, name = id, provider = 'dlna', available = true, type = 'player', ip = '127.0.0.1', model = 'LiteTunes', manufacturer = 'Sylvania (sim)', state = 'idle', volume = 30 }) {
  return {
    player_id: id, provider, name, available, type, device_info: { model, manufacturer, ip_address: ip },
    state, volume_level: volume, current_media: null, active_source: null,
  };
}

export async function startMaMock({
  port = 0, host = '127.0.0.1', version = '2.6.0', schemaVersion = 26, token = null, authMode = 'command',
  players = [], infoDelayMs = 0, sendInfo = true, rawInfo = null, serverId = 'ma-mock-0001',
  providers = defaultProviders(), catalog = defaultCatalog(), noMatch = false,
} = {}) {
  if (authMode !== 'command' && authMode !== 'header') throw new TypeError("authMode must be 'command' or 'header'");
  const cfg = { version, schemaVersion, token, muted: false, reorder: false };
  let playerList = clone(players);
  let providerList = clone(providers).map(providerEntry);
  const cat = clone(catalog);
  const queues = new Map(); // player_id -> queue
  let held = null; // null, or the buffered state events while holdEvents() is on
  const fail = new Map(); // command -> [{errorCode, details}]
  const hold = new Map(); // command -> count of replies to swallow
  const conns = new Set();
  const received = [];
  const sent = [];
  const connections = [];
  let listening = false;
  let closed = false;

  const info = () => ({
    server_id: serverId, server_version: cfg.version, schema_version: cfg.schemaVersion,
    min_supported_schema_version: Math.min(24, cfg.schemaVersion), base_url: `http://${host}:${mock.port}`, onboard_done: true,
  });

  const wss = new WebSocketServer({ noServer: true, autoPong: false });
  const server = http.createServer((req, res) => res.writeHead(426, { 'Content-Type': 'text/plain' }).end('WebSocket only'));

  server.on('upgrade', (req, socket, head) => {
    const rec = { t: Date.now(), headers: { ...req.headers }, accepted: false, status: 0 };
    connections.push(rec);
    const refuse = (status, text) => {
      rec.status = status;
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    if (new URL(req.url, 'http://x').pathname !== DEFAULT_PATH) return refuse(404, 'Not Found');
    if (authMode === 'header' && cfg.token != null && req.headers.authorization !== `Bearer ${cfg.token}`) return refuse(401, 'Unauthorized');
    wss.handleUpgrade(req, socket, head, (ws) => {
      rec.accepted = true;
      rec.status = 101;
      onConnection(ws, rec.headers);
    });
  });

  function onConnection(ws, headers) {
    const c = { ws, headers, authed: cfg.token == null || authMode === 'header', buffer: [], flushTimer: null, infoTimer: null };
    conns.add(c);
    ws.on('ping', (d) => { if (!cfg.muted && ws.readyState === 1) ws.pong(d); });
    ws.on('close', () => { conns.delete(c); clearTimeout(c.flushTimer); clearTimeout(c.infoTimer); });
    ws.on('error', () => {});
    ws.on('message', (data) => onMessage(c, String(data)));
    const greet = () => {
      if (!sendInfo || ws.readyState !== 1) return;
      ws.send(rawInfo != null ? String(rawInfo) : JSON.stringify(info()));
    };
    if (infoDelayMs > 0) c.infoTimer = setTimeout(greet, infoDelayMs); else greet();
  }

  function send(c, obj) {
    if (c.ws.readyState === 1) c.ws.send(JSON.stringify(obj));
  }

  function reply(c, obj) {
    sent.push({ t: Date.now(), message_id: obj.message_id, error: 'error_code' in obj });
    if (!cfg.reorder) return send(c, obj);
    // Buffer, then flush newest first: two requests sent back to back get their replies in reverse order.
    c.buffer.push(obj);
    if (!c.flushTimer) {
      c.flushTimer = setTimeout(() => {
        c.flushTimer = null;
        const out = c.buffer.reverse();
        c.buffer = [];
        // Rewrite the log for this batch so `sent` shows the real wire order.
        const ids = new Set(out.map((o) => o.message_id));
        for (let i = sent.length - 1; i >= 0 && ids.size; i--) if (ids.has(sent[i].message_id)) { ids.delete(sent[i].message_id); sent.splice(i, 1); }
        for (const o of out) { sent.push({ t: Date.now(), message_id: o.message_id, error: 'error_code' in o }); send(c, o); }
      }, REORDER_WINDOW_MS);
    }
  }

  const error = (id, errorCode, details) => ({ message_id: id, error_code: errorCode, details });

  function onMessage(c, text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const { message_id: id, command, args } = msg;
    received.push({ t: Date.now(), command, args: clone(args), headers: c.headers, message_id: id });
    if (typeof command !== 'string' || id === undefined) return;

    const held = hold.get(command);
    if (held) { if (held > 1) hold.set(command, held - 1); else hold.delete(command); return; }
    const queued = fail.get(command);
    if (queued?.length) {
      const f = queued.shift();
      if (!queued.length) fail.delete(command);
      return reply(c, error(id, f.errorCode, f.details));
    }

    if (command === CMD.AUTH) {
      const offered = args?.token;
      if (cfg.token == null || offered === cfg.token) { c.authed = true; return reply(c, { message_id: id, result: { authenticated: true } }); }
      return reply(c, error(id, ERROR_CODE.AUTH_FAILED, `Authentication failed for token ${offered}`));
    }
    if (!c.authed) {
      reply(c, error(id, ERROR_CODE.AUTH_REQUIRED, 'Authentication required'));
      setTimeout(() => { if (c.ws.readyState === 1) c.ws.close(4001, 'authentication required'); }, 5);
      return;
    }
    if (command === CMD.PLAYERS_ALL) return reply(c, { message_id: id, result: clone(playerList) });
    if (command === 'echo') return reply(c, { message_id: id, result: clone(args ?? null) });
    const handler = handlerFor(command);
    if (!handler) return reply(c, error(id, ERROR_CODE.UNKNOWN_COMMAND, `Invalid command: ${command}`));
    try {
      return reply(c, { message_id: id, result: clone(handler(args) ?? null) });
    } catch (e) {
      if (e instanceof Fail) return reply(c, error(id, e.code, e.message));
      throw e;
    }
  }

  // ------------------------------------------------------------ S04 music and playback model
  const isObjArgs = (a) => a !== null && typeof a === 'object' && !Array.isArray(a);
  const isInt = (v) => Number.isInteger(v);
  /** Strict argument check: an object, only known keys, every required key present. Unknown args never succeed silently. */
  function strict(args, required, optional = []) {
    if (args === undefined && required.length === 0) return {};
    if (!isObjArgs(args)) throw new Fail(MOCK_ERROR.INVALID_ARGS, 'Invalid arguments: expected an object');
    const known = new Set([...required, ...optional]);
    for (const k of Object.keys(args)) if (!known.has(k)) throw new Fail(MOCK_ERROR.INVALID_ARGS, `Unknown argument: ${k}`);
    for (const k of required) if (args[k] === undefined) throw new Fail(MOCK_ERROR.INVALID_ARGS, `Missing argument: ${k}`);
    return args;
  }
  const bad = (m) => new Fail(MOCK_ERROR.INVALID_ARGS, m);
  const needStr = (v, name) => { if (typeof v !== 'string' || !v) throw bad(`${name} must be a non-empty string`); return v; };
  const needInt = (v, name, min = 0, max = Infinity) => { if (!isInt(v) || v < min || v > max) throw bad(`${name} must be an integer from ${min} to ${max}`); return v; };
  const needBool = (v, name) => { if (typeof v !== 'boolean') throw bad(`${name} must be a boolean`); return v; };

  const activeProviders = () => new Set(providerList.filter((p) => p.type === 'music' && p.available).map((p) => p.domain));
  const imageOf = (e) => e.art ?? `https://img.example/${e.provider}/${e.uri.split('/').pop()}.jpg`;
  /** A catalog entry in MA's media item shape (the assumed ⚠ shape the backend normalises). */
  function maItem(e, mediaType) {
    const item = {
      item_id: e.uri.split('/').pop(), provider: e.provider, name: e.name, uri: e.uri, media_type: mediaType,
      metadata: { images: [{ type: 'thumb', path: imageOf(e), provider: e.provider }] },
    };
    if (e.duration !== undefined || mediaType === 'track') item.duration = e.duration ?? 0;
    if (e.artist) item.artists = [{ name: e.artist }];
    if (e.album && mediaType === 'track') item.album = { name: e.album };
    return item;
  }
  const entries = (kind) => (cat[kind] ?? []).filter((e) => activeProviders().has(e.provider));
  const matches = (e, q) => {
    const n = String(q).toLowerCase();
    return [e.name, e.artist, e.album].some((x) => typeof x === 'string' && x.toLowerCase().includes(n));
  };
  const findEntry = (uri) => {
    for (const [kind, mediaType] of Object.entries(LIBRARY_KINDS)) {
      const e = (cat[kind] ?? []).find((x) => x.uri === uri);
      if (e) return { e, mediaType };
    }
    return null;
  };
  /** Queue entries (catalog tracks) a media uri expands to. */
  function expand(uri) {
    const hit = findEntry(uri);
    if (!hit) throw new Fail(MOCK_ERROR.NOT_FOUND, `Media not found: ${uri}`);
    const { e, mediaType } = hit;
    if (mediaType === 'track' || mediaType === 'radio') return [{ e, mediaType }];
    if (mediaType === 'artist') return (cat.tracks ?? []).filter((t) => t.artist === e.name && t.provider === e.provider).map((t) => ({ e: t, mediaType: 'track' }));
    return (e.track_uris ?? []).map((u) => findEntry(u)).filter(Boolean);
  }

  const playerOf = (id) => playerList.find((p) => p.player_id === id);
  const needPlayer = (id) => {
    const p = playerOf(needStr(id, 'player_id'));
    if (!p) throw new Fail(MOCK_ERROR.NOT_FOUND, `Player not found: ${id}`);
    if (p.state === undefined) p.state = 'idle';
    if (p.volume_level === undefined) p.volume_level = 30;
    return p;
  };
  const queueOf = (p) => {
    if (!queues.has(p.player_id)) queues.set(p.player_id, { id: p.player_id, items: [], index: null, elapsed: 0, shuffle: false, repeat: 'off', seq: 0 });
    return queues.get(p.player_id);
  };
  /** queue_id is a player's active_source when set, else its player_id. */
  function needQueue(queueId) {
    needStr(queueId, 'queue_id');
    const p = playerList.find((x) => (x.active_source || x.player_id) === queueId) ?? playerList.find((x) => x.player_id === queueId);
    if (!p) throw new Fail(MOCK_ERROR.NOT_FOUND, `Queue not found: ${queueId}`);
    return { p, qq: queueOf(p), queueId: p.active_source || p.player_id };
  }
  const qid = (p) => p.active_source || p.player_id;
  const current = (qq) => (qq.index !== null ? qq.items[qq.index] ?? null : null);
  const queueItem = (qq, p, { e, mediaType }) => {
    const item = maItem(e, mediaType);
    return { queue_id: qid(p), queue_item_id: `${qid(p)}:${++qq.seq}`, name: e.name, duration: item.duration ?? 0, media_item: item, image: { type: 'thumb', path: imageOf(e), provider: e.provider } };
  };
  const mediaOf = (p, qq) => {
    const it = current(qq);
    if (!it) return null;
    const m = it.media_item;
    return {
      uri: m.uri, media_type: m.media_type, title: it.name, artist: m.artists?.[0]?.name ?? null, album: m.album?.name ?? null,
      image_url: it.image.path, duration: it.duration, queue_id: qid(p), queue_item_id: it.queue_item_id,
    };
  };
  const queueObj = (p, qq) => ({
    queue_id: qid(p), active: true, display_name: p.name, available: p.available !== false, items: qq.items.length,
    shuffle_enabled: qq.shuffle, repeat_mode: qq.repeat, current_index: qq.index, elapsed_time: Math.floor(qq.elapsed), state: p.state,
    current_item: clone(current(qq)),
  });
  /** State events: buffered while holdEvents() is on. */
  function notify(event, objectId, data) {
    if (held) held.push({ event, objectId, data }); else broadcast(event, objectId, data);
  }
  const syncMedia = (p, qq) => { p.current_media = mediaOf(p, qq); };
  const emitPlayer = (p) => notify(EVT.PLAYER_UPDATED, p.player_id, clone(p));
  const emitQueue = (p, qq) => notify(WIRE.EVT_QUEUE_UPDATED, qid(p), queueObj(p, qq));
  const emitItems = (p, qq) => notify(WIRE.EVT_QUEUE_ITEMS_UPDATED, qid(p), queueObj(p, qq));
  const emitTime = (p, qq) => notify(WIRE.EVT_QUEUE_TIME_UPDATED, qid(p), qq.elapsed);

  function startIndex(p, qq, i) {
    qq.index = i; qq.elapsed = 0; p.state = 'playing';
    syncMedia(p, qq);
    emitQueue(p, qq); emitPlayer(p); emitTime(p, qq);
  }
  /** Step to the next item. auto=true is the end of the current item (repeat-one replays it). */
  function step(p, qq, delta, auto) {
    const n = qq.items.length;
    if (!n) return;
    if (auto && qq.repeat === 'one') return startIndex(p, qq, qq.index ?? 0);
    let i = (qq.index ?? (delta > 0 ? -1 : 1)) + delta;
    if (i >= n || i < 0) {
      if (qq.repeat === 'all') i = (i + n) % n;
      else if (delta < 0) i = 0;
      else {
        qq.elapsed = 0; p.state = 'idle'; syncMedia(p, qq);
        emitQueue(p, qq); emitPlayer(p); emitTime(p, qq);
        return;
      }
    }
    startIndex(p, qq, i);
  }
  function setItems(p, qq, list, index) {
    qq.items = list; qq.index = index; qq.elapsed = 0;
    syncMedia(p, qq);
    emitItems(p, qq); emitQueue(p, qq);
  }

  function playMedia(a) {
    const args = strict(a, ['queue_id', 'media'], ['option', 'radio_mode']);
    const { p, qq } = needQueue(args.queue_id);
    const media = Array.isArray(args.media) ? args.media : [args.media];
    if (!media.length || !media.every((m) => typeof m === 'string' && m)) throw bad('media must be a uri or a non-empty list of uris');
    const option = args.option ?? 'replace';
    if (!['replace', 'next', 'add'].includes(option)) throw bad(`option must be replace, next or add (got ${JSON.stringify(option)})`);
    if (args.radio_mode !== undefined) needBool(args.radio_mode, 'radio_mode');
    const fresh = media.flatMap(expand).map((x) => queueItem(qq, p, x));
    if (!fresh.length) throw new Fail(MOCK_ERROR.NOT_FOUND, 'Nothing to play');
    if (option === 'replace') {
      setItems(p, qq, fresh, 0);
      p.state = 'playing'; qq.elapsed = 0; syncMedia(p, qq);
      emitPlayer(p); emitTime(p, qq);
    } else {
      const at = option === 'next' ? (qq.index ?? -1) + 1 : qq.items.length;
      const items = [...qq.items.slice(0, at), ...fresh, ...qq.items.slice(at)];
      setItems(p, qq, items, qq.index ?? 0);
      if (qq.index !== null && p.current_media === null) { syncMedia(p, qq); emitPlayer(p); }
    }
  }

  function removeItem(a) {
    const args = strict(a, ['queue_id', 'item_id_or_index']);
    const { p, qq } = needQueue(args.queue_id);
    const k = args.item_id_or_index;
    const i = isInt(k) ? k : qq.items.findIndex((x) => x.queue_item_id === k);
    if (!isInt(i) || i < 0 || i >= qq.items.length) throw new Fail(MOCK_ERROR.NOT_FOUND, `No such queue item: ${k}`);
    const wasCurrent = i === qq.index;
    qq.items.splice(i, 1);
    if (!qq.items.length) { qq.index = null; p.state = 'idle'; }
    else if (i < qq.index) qq.index -= 1;
    else if (wasCurrent) { qq.index = Math.min(qq.index, qq.items.length - 1); qq.elapsed = 0; }
    syncMedia(p, qq);
    emitItems(p, qq); emitQueue(p, qq); emitPlayer(p);
  }

  function transport(kind, a) {
    const args = strict(a, kind === 'volume' ? ['player_id', 'volume_level'] : ['player_id']);
    const p = needPlayer(args.player_id);
    const qq = queueOf(p);
    if (kind === 'volume') {
      const v = args.volume_level;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) throw bad('volume_level must be a number from 0 to 100');
      p.volume_level = Math.round(v);
      emitPlayer(p);
    } else if (kind === 'play') {
      if (p.state === 'playing') return;
      if (p.state === 'idle' && qq.index === null && qq.items.length) return startIndex(p, qq, 0);
      if (!qq.items.length && p.state === 'idle') return;
      p.state = 'playing'; emitPlayer(p); emitQueue(p, qq);
    } else if (kind === 'pause') {
      if (p.state !== 'playing') return;
      p.state = 'paused'; emitPlayer(p); emitQueue(p, qq);
    } else if (kind === 'stop') {
      if (p.state === 'idle' && qq.elapsed === 0) return;
      p.state = 'idle'; qq.elapsed = 0; emitPlayer(p); emitQueue(p, qq); emitTime(p, qq);
    } else if (kind === 'next') step(p, qq, 1, false);
    else if (kind === 'previous') step(p, qq, -1, false);
  }

  function handlerFor(command) {
    switch (command) {
      case WIRE.PROVIDERS: return (a) => { strict(a, []); return providerList; };
      case WIRE.SEARCH: return (a) => {
        const args = strict(a, ['search_query'], ['media_types', 'limit', 'library_only']);
        needStr(args.search_query, 'search_query');
        const types = args.media_types ?? MEDIA_TYPES;
        if (!Array.isArray(types) || !types.length || !types.every((x) => MEDIA_TYPES.includes(x))) throw bad(`media_types must be a non-empty subset of ${MEDIA_TYPES.join(',')}`);
        const limit = args.limit === undefined ? 50 : needInt(args.limit, 'limit', 1, 100);
        const out = { artists: [], albums: [], tracks: [], playlists: [], radio: [] };
        if (noMatch) return out;
        for (const [kind, mediaType] of Object.entries(LIBRARY_KINDS)) {
          if (!types.includes(mediaType)) continue;
          const key = mediaType === 'radio' ? 'radio' : kind;
          out[key] = entries(kind).filter((e) => matches(e, args.search_query)).slice(0, limit).map((e) => maItem(e, mediaType));
        }
        return out;
      };
      case WIRE.BROWSE: return (a) => {
        const args = strict(a, [], ['path']);
        if (args.path === undefined || args.path === '') {
          return [...activeProviders()].map((d) => ({ uri: `${d}://folder/featured`, path: `${d}://folder/featured`, name: `${d} featured`, media_type: 'folder', is_playable: false, provider: d }));
        }
        needStr(args.path, 'path');
        const m = /^([a-z0-9_.+-]+):\/\/folder\/featured$/.exec(args.path);
        if (!m || !activeProviders().has(m[1])) throw new Fail(MOCK_ERROR.NOT_FOUND, `No such folder: ${args.path}`);
        return entries('tracks').filter((t) => t.provider === m[1]).map((t) => maItem(t, 'track'));
      };
      case WIRE.PLAY: return (a) => transport('play', a);
      case WIRE.PAUSE: return (a) => transport('pause', a);
      case WIRE.STOP: return (a) => transport('stop', a);
      case WIRE.NEXT: return (a) => transport('next', a);
      case WIRE.PREVIOUS: return (a) => transport('previous', a);
      case WIRE.VOLUME_SET: return (a) => transport('volume', a);
      case WIRE.ACTIVE_QUEUE: return (a) => { const args = strict(a, ['player_id']); const p = needPlayer(args.player_id); return queueObj(p, queueOf(p)); };
      case WIRE.QUEUE_ITEMS: return (a) => {
        const args = strict(a, ['queue_id'], ['limit', 'offset']);
        const { qq } = needQueue(args.queue_id);
        const limit = args.limit === undefined ? 500 : needInt(args.limit, 'limit', 1, 1000);
        const offset = args.offset === undefined ? 0 : needInt(args.offset, 'offset');
        return qq.items.slice(offset, offset + limit);
      };
      case WIRE.PLAY_MEDIA: return playMedia;
      case WIRE.PLAY_INDEX: return (a) => {
        const args = strict(a, ['queue_id', 'index']);
        const { p, qq } = needQueue(args.queue_id);
        if (!isInt(args.index) || args.index < 0 || args.index >= qq.items.length) throw bad(`index out of range: ${args.index}`);
        startIndex(p, qq, args.index);
      };
      case WIRE.SEEK: return (a) => {
        const args = strict(a, ['queue_id', 'position']);
        const { p, qq } = needQueue(args.queue_id);
        if (typeof args.position !== 'number' || !Number.isFinite(args.position) || args.position < 0) throw bad('position must be a number >= 0');
        qq.elapsed = args.position;
        emitQueue(p, qq); emitTime(p, qq);
      };
      case WIRE.SHUFFLE: return (a) => {
        const args = strict(a, ['queue_id', 'shuffle_enabled']);
        const { p, qq } = needQueue(args.queue_id);
        qq.shuffle = needBool(args.shuffle_enabled, 'shuffle_enabled');
        emitQueue(p, qq);
      };
      case WIRE.REPEAT: return (a) => {
        const args = strict(a, ['queue_id', 'repeat_mode']);
        const { p, qq } = needQueue(args.queue_id);
        if (!REPEAT_MODES.includes(args.repeat_mode)) throw bad(`repeat_mode must be ${REPEAT_MODES.join('|')}`);
        qq.repeat = args.repeat_mode;
        emitQueue(p, qq);
      };
      case WIRE.DELETE_ITEM: return removeItem;
      case WIRE.CLEAR: return (a) => {
        const args = strict(a, ['queue_id']);
        const { p, qq } = needQueue(args.queue_id);
        qq.items = []; qq.index = null; qq.elapsed = 0; p.state = 'idle'; syncMedia(p, qq);
        emitItems(p, qq); emitQueue(p, qq); emitPlayer(p);
      };
      default: {
        const m = /^music\/(tracks|albums|artists|playlists|radios)\/library_items$/.exec(command);
        if (!m) return null;
        return (a) => {
          const args = strict(a, [], ['search', 'limit', 'offset', 'order_by', 'favorite']);
          if (args.search !== undefined && typeof args.search !== 'string') throw bad('search must be a string');
          const limit = args.limit === undefined ? 50 : needInt(args.limit, 'limit', 1, 500);
          const offset = args.offset === undefined ? 0 : needInt(args.offset, 'offset');
          return entries(m[1]).filter((e) => !args.search || matches(e, args.search)).slice(offset, offset + limit).map((e) => maItem(e, LIBRARY_KINDS[m[1]]));
        };
      }
    }
  }

  function broadcast(event, objectId, data) {
    const frame = { event };
    if (objectId !== undefined && objectId !== null) frame.object_id = objectId;
    if (data !== undefined) frame.data = data;
    for (const c of conns) if (c.authed) send(c, frame);
  }

  const listen = (p) => new Promise((resolve, reject) => {
    const onErr = (e) => reject(e);
    server.once('error', onErr);
    server.listen(p, host, () => { server.off('error', onErr); listening = true; resolve(); });
  });

  async function shutdown() {
    for (const c of conns) c.ws.terminate();
    conns.clear();
    if (!listening) return;
    listening = false;
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
  }

  await listen(port);

  const mock = {
    port: server.address().port,
    get url() { return `ws://${host}:${mock.port}${DEFAULT_PATH}`; },
    received, sent, connections,
    /** Sockets currently open on the mock side. */
    get openSockets() { return conns.size; },
    get players() { return clone(playerList); },
    /** Close every client socket. 1006 (default) is an abrupt terminate; any other code is a close frame with that code. */
    dropAll(code = 1006) {
      const n = conns.size;
      for (const c of [...conns]) {
        if (code === 1006) c.ws.terminate(); else c.ws.close(code, 'mock drop');
      }
      return n;
    },
    /** Stop listening and drop every socket; the port is kept for restart(). */
    stop: () => shutdown(),
    /** Listen again on the same port. */
    async restart() {
      if (closed) throw new Error('mock is closed');
      if (!listening) await listen(mock.port);
    },
    setVersion(v) { cfg.version = String(v); },
    setToken(t) { cfg.token = t ?? null; },
    /** Replace the player list; connected clients get player_removed / player_added / player_updated for the diff. */
    setPlayers(list) {
      const next = clone(list);
      for (const p of next) if (p.state === undefined && playerOf(p.player_id)) { const o = playerOf(p.player_id); p.state = o.state; p.volume_level = o.volume_level; p.current_media = o.current_media; }
      const before = new Map(playerList.map((p) => [p.player_id, p]));
      const after = new Map(next.map((p) => [p.player_id, p]));
      playerList = next;
      for (const [id, p] of before) if (!after.has(id)) broadcast(EVT.PLAYER_REMOVED, id, clone(p));
      for (const [id, p] of after) {
        if (!before.has(id)) broadcast(EVT.PLAYER_ADDED, id, clone(p));
        else if (JSON.stringify(before.get(id)) !== JSON.stringify(p)) broadcast(EVT.PLAYER_UPDATED, id, clone(p));
      }
    },
    /** Send a raw frame (object -> JSON, string as is) to every open socket, authenticated or not. */
    sendRaw(frame) { for (const c of conns) if (c.ws.readyState === 1) c.ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame)); },
    /** Send a raw event to every authenticated client. */
    emit(event, objectId, data) { broadcast(event, objectId, data); },
    mutePongs(on = true) { cfg.muted = !!on; },

    // ---- S04 hooks
    /** Received commands whose name starts with `prefix` (all when omitted), as {t, command, args}. Includes rejected and held ones. */
    commands(prefix = '') { return received.filter((r) => typeof r.command === 'string' && r.command.startsWith(prefix)).map(({ t, command, args }) => ({ t, command, args: clone(args) })); },
    /** A player with its queue: {...player, queue: {...queue object, items: [full queue items]}}; null when unknown. */
    player(id) {
      const p = playerOf(id);
      if (!p) return null;
      const qq = queueOf(p);
      return { ...clone(p), queue: { ...queueObj(p, qq), items: clone(qq.items) } };
    },
    /**
     * Simulate MA's own UI. patch keys: state ('idle'|'playing'|'paused'), volume_level (0-100), current_index, elapsed_time,
     * shuffle_enabled, repeat_mode, items (list of catalog uris, replaces the queue). Emits the matching events.
     */
    setPlayerState(id, patch = {}) {
      const p = needPlayer(id);
      const qq = queueOf(p);
      const allowed = ['state', 'volume_level', 'current_index', 'elapsed_time', 'shuffle_enabled', 'repeat_mode', 'items'];
      for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw new TypeError(`setPlayerState: unknown key ${k}`);
      let items = false; let queue = false; let play = false; let time = false;
      if (patch.items !== undefined) {
        qq.items = patch.items.flatMap(expand).map((x) => queueItem(qq, p, x));
        qq.index = qq.items.length ? 0 : null; qq.elapsed = 0; items = queue = play = true;
      }
      if (patch.current_index !== undefined) {
        if (patch.current_index !== null && (!isInt(patch.current_index) || patch.current_index < 0 || patch.current_index >= qq.items.length)) throw new RangeError('current_index out of range');
        qq.index = patch.current_index; qq.elapsed = 0; queue = play = true;
      }
      if (patch.elapsed_time !== undefined) { qq.elapsed = Number(patch.elapsed_time); queue = time = true; }
      if (patch.shuffle_enabled !== undefined) { qq.shuffle = !!patch.shuffle_enabled; queue = true; }
      if (patch.repeat_mode !== undefined) {
        if (!REPEAT_MODES.includes(patch.repeat_mode)) throw new RangeError('repeat_mode');
        qq.repeat = patch.repeat_mode; queue = true;
      }
      if (patch.state !== undefined) { p.state = patch.state; queue = play = true; }
      if (patch.volume_level !== undefined) { p.volume_level = Math.round(Number(patch.volume_level)); play = true; }
      syncMedia(p, qq);
      if (items) emitItems(p, qq);
      if (queue) emitQueue(p, qq);
      if (play) emitPlayer(p);
      if (time) emitTime(p, qq);
    },
    /**
     * Move the clock: every playing player (or just `id`) advances `sec` seconds, rolling over items per its repeat mode.
     * Emits queue_time_updated, and queue_updated/player_updated when the item changes or the queue ends. No timers.
     */
    advance(sec, id) {
      for (const p of playerList) {
        if (id !== undefined && p.player_id !== id) continue;
        const qq = queueOf(p);
        const it = current(qq);
        if (p.state !== 'playing' || !it) continue;
        qq.elapsed += sec;
        let guard = 0;
        while (guard++ < 1000 && p.state === 'playing' && current(qq)?.duration > 0 && qq.elapsed >= current(qq).duration) {
          const carry = qq.elapsed - current(qq).duration;
          step(p, qq, 1, true);
          if (p.state === 'playing') qq.elapsed = carry;
        }
        emitTime(p, qq);
      }
    },
    get providers() { return clone(providerList); },
    /** Replace the provider list (each {id|instance_id, name, type?='music', available?=true}); emits providers_updated. */
    setProviders(list) {
      providerList = clone(list).map(providerEntry);
      notify(WIRE.EVT_PROVIDERS_UPDATED, undefined, clone(providerList));
    },
    /** Buffer player_updated / queue_* / providers_updated events until releaseEvents() (command replies still flow). */
    holdEvents() { held ??= []; },
    releaseEvents() { const h = held ?? []; held = null; for (const e of h) broadcast(e.event, e.objectId, e.data); },
    failNext(command, errorCode, details = 'Command failed') {
      if (!fail.has(command)) fail.set(command, []);
      fail.get(command).push({ errorCode, details });
    },
    holdNext(command, count = 1) { hold.set(command, (hold.get(command) || 0) + count); },
    reorderReplies(on = true) { cfg.reorder = !!on; },
    async close() { closed = true; await shutdown(); wss.close(); },
  };
  return mock;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const scenario = process.env.MA_MOCK_SCENARIO || 'default';
  if (!['default', 'none', 'no-match', 'old'].includes(scenario)) {
    console.error(`Unknown MA_MOCK_SCENARIO "${scenario}" (use default, none, no-match or old)`);
    process.exit(2);
  }
  const version = process.env.MA_MOCK_VERSION || (scenario === 'old' ? '2.4.0' : '2.6.0');
  const mock = await startMaMock({
    port: Number(process.env.MA_MOCK_PORT ?? DEFAULT_PORT), host: process.env.MA_MOCK_HOST || '0.0.0.0',
    token: process.env.MA_MOCK_TOKEN || null, version,
    authMode: process.env.MA_MOCK_AUTH_MODE || 'command',
    players: [maPlayer({ id: DEFAULT_SIM_UUID, name: DEFAULT_SIM_NAME })],
    providers: scenario === 'none' ? [] : defaultProviders(),
    noMatch: scenario === 'no-match',
  });
  const auth = process.env.MA_MOCK_TOKEN ? `token required (${process.env.MA_MOCK_AUTH_MODE || 'command'} mode)` : 'no token';
  console.log(`Music Assistant mock ${version} on ${mock.url}, ${auth}, scenario ${scenario}, 1 player (${DEFAULT_SIM_UUID})`);
  const clock = setInterval(() => mock.advance(1), 1000); // the only timer: tests drive advance() themselves
  const shutdown = async () => { clearInterval(clock); await mock.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
