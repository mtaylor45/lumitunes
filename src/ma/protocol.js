// Music Assistant wire protocol: every MA name and frame shape Lumitunes relies on lives here (S03 design §1).
// Everything in this file is an ASSUMPTION to verify against a real MA server (docs/sprints/HUMAN_CHECKS.md).
// sim/ma-mock.js imports the same constants, so a corrected name is changed in one place.
// No imports, no I/O: pure constants and helpers.

/** ⚠ Default MA server port and WebSocket path: ws://<host>:8095/ws */
/** A Music Assistant media uri such as spotify://track/id (used by maPlay and profile playlists). */
export const MA_URI_RE = /^[a-z0-9_.+-]+:\/\/\S+$/;

export const DEFAULT_PORT = 8095;
export const DEFAULT_PATH = '/ws';

/** ⚠ Oldest MA server version Lumitunes accepts. */
export const MA_MIN_VERSION = '2.5.0';

/** ⚠ Commands used in S03. `auth` takes {token}. */
export const CMD = Object.freeze({
  AUTH: 'auth',
  PLAYERS_ALL: 'players/all',
});

/** ⚠ Unsolicited events used in S03 (no subscribe command). */
export const EVT = Object.freeze({
  PLAYER_ADDED: 'player_added',
  PLAYER_UPDATED: 'player_updated',
  PLAYER_REMOVED: 'player_removed',
});

/** ⚠ Fields of the unsolicited server-info frame sent first on every connection. */
export const INFO_FIELDS = Object.freeze(['server_id', 'server_version', 'schema_version', 'min_supported_schema_version', 'base_url', 'onboard_done']);

/** ⚠ Numeric `error_code` values. Any error reply to `auth` is an auth failure; AUTH_REQUIRED on any other command is too. */
export const ERROR_CODE = Object.freeze({
  UNKNOWN_COMMAND: 1,
  AUTH_REQUIRED: 20,
  AUTH_FAILED: 21,
});
export const AUTH_ERROR_CODES = Object.freeze([ERROR_CODE.AUTH_REQUIRED, ERROR_CODE.AUTH_FAILED]);

/** ⚠ Auth failure signals outside a reply: HTTP status on the upgrade, and WebSocket close codes. */
export const AUTH_HTTP_STATUS = Object.freeze([401, 403]);
export const AUTH_CLOSE_CODES = Object.freeze([4001, 1008]);

/** ⚠ Player shape: {player_id, provider, name, available, type, device_info: {model, manufacturer, ip_address}}. */
export const PLAYER_FIELDS = Object.freeze(['player_id', 'provider', 'name', 'available', 'type', 'device_info']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Classify one text frame. Never throws.
 * -> {kind:'info', info} | {kind:'result', id, result} | {kind:'error', id, errorCode, details}
 *    | {kind:'event', event, objectId, data} | {kind:'unknown', raw}
 */
export function parseFrame(text) {
  let m;
  try { m = JSON.parse(String(text)); } catch { return { kind: 'unknown', raw: text }; }
  if (!isObj(m)) return { kind: 'unknown', raw: text };
  if ('message_id' in m && 'error_code' in m) {
    return { kind: 'error', id: String(m.message_id), errorCode: m.error_code, details: m.details == null ? '' : String(m.details) };
  }
  if ('message_id' in m && 'result' in m) return { kind: 'result', id: String(m.message_id), result: m.result };
  if (typeof m.event === 'string') return { kind: 'event', event: m.event, objectId: m.object_id ?? null, data: m.data ?? null };
  if (typeof m.server_id === 'string' && typeof m.server_version === 'string') return { kind: 'info', info: m };
  return { kind: 'unknown', raw: text };
}

/** The command frame as an object (JSON.stringify it to send). `args` is omitted when undefined. */
export function buildCommand(id, command, args) {
  const msg = { message_id: String(id), command: String(command) };
  if (args !== undefined) msg.args = args;
  return msg;
}

/** Numeric major.minor.patch prefix of a version string ('2.5.0b3' -> [2,5,0]); null when unparsable. */
export function parseVersion(v) {
  if (typeof v !== 'string') return null;
  const m = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

/** -1 / 0 / 1 comparing the numeric prefixes; pre-release suffixes are ignored. null when either side is unparsable. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** Lower case, trimmed, leading `uuid:` stripped. Non-strings give ''. */
export function normalizeUdn(s) {
  if (typeof s !== 'string') return '';
  const t = s.trim().toLowerCase();
  return t.startsWith('uuid:') ? t.slice(5) : t;
}

// ---------------------------------------------------------------------------------------------- S04
// Every name below is ⚠ (assumed, verify against a real server). sim/ma-mock.js exports the same table as `WIRE`.

/** ⚠ Commands and events used for music browsing, transport and queues. */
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

/** ⚠ The library kinds Lumitunes lists, and the media_type each one holds. */
export const LIBRARY_KINDS = Object.freeze({ tracks: 'track', albums: 'album', artists: 'artist', playlists: 'playlist', radios: 'radio' });
export const MEDIA_TYPES = Object.freeze(['track', 'album', 'artist', 'playlist', 'radio']);
/** ⚠ `music/search` replies with one list per key; the radio list is called `radio`. */
export const SEARCH_KEYS = Object.freeze({ track: 'tracks', album: 'albums', artist: 'artists', playlist: 'playlists', radio: 'radio' });

/** ⚠ `players/cmd/*` states -> Player status. Anything unknown is `stopped`. */
export function playerStatus(state) {
  return state === 'playing' ? 'playing' : state === 'paused' ? 'paused' : 'stopped';
}

/** ⚠ queue shuffle flag + repeat mode -> the Player's `mode` (`once|repeat-all|repeat-one|shuffle`). */
export function queueMode(shuffle, repeat) {
  if (shuffle === true) return 'shuffle';
  return repeat === 'all' ? 'repeat-all' : repeat === 'one' ? 'repeat-one' : 'once';
}

/** The `repeat_mode` a Player mode asks for; null = leave repeat alone (shuffle). */
export function repeatFor(mode) {
  return mode === 'once' ? 'off' : mode === 'repeat-all' ? 'all' : mode === 'repeat-one' ? 'one' : null;
}

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** ⚠ A provider -> {id, name, type, available}; null for anything that is not a music provider. */
export function normalizeProvider(p) {
  if (!isObj(p) || p.type !== 'music') return null;
  const id = str(p.instance_id) || str(p.domain);
  if (!id) return null;
  return { id, name: str(p.name) || id, type: 'music', available: p.available !== false };
}
export const normalizeProviders = (list) => (Array.isArray(list) ? list : []).map(normalizeProvider).filter(Boolean);

/** ⚠ A media item (search, library, browse) -> {uri, mediaType, name, artist, album, art, provider, duration}. Null if it has no uri. */
export function normalizeMediaItem(m) {
  if (!isObj(m) || !str(m.uri)) return null;
  const img = Array.isArray(m.metadata?.images) ? m.metadata.images.find((i) => isObj(i) && str(i.path)) : null;
  return {
    uri: m.uri, mediaType: str(m.media_type), name: str(m.name),
    artist: str(m.artists?.[0]?.name) || str(m.artist?.name ?? m.artist), album: str(m.album?.name),
    art: img ? img.path : null, provider: str(m.provider), duration: num(m.duration),
  };
}

/** ⚠ Browse entries: folders have media_type 'folder' (or is_playable false). */
export function normalizeBrowseItem(m) {
  if (!isObj(m)) return null;
  const uri = str(m.uri) || str(m.path);
  if (!uri) return null;
  const isFolder = m.media_type === 'folder' || m.is_playable === false;
  const item = normalizeMediaItem({ ...m, uri });
  return { uri, name: str(m.name), isFolder, ...(item && !isFolder ? { mediaType: item.mediaType, artist: item.artist, album: item.album, art: item.art, provider: item.provider, duration: item.duration } : {}) };
}

/** ⚠ `music/search` reply -> {tracks, albums, artists, playlists, radios} of normalised items. Never throws. */
export function normalizeSearch(raw) {
  const out = { tracks: [], albums: [], artists: [], playlists: [], radios: [] };
  if (!isObj(raw)) return out;
  for (const [type, key] of Object.entries(SEARCH_KEYS)) {
    const list = Array.isArray(raw[key]) ? raw[key] : [];
    out[type === 'radio' ? 'radios' : key] = list.map(normalizeMediaItem).filter(Boolean);
  }
  return out;
}

/** ⚠ A queue item (`player_queues/items` entry or a queue's current_item) -> Lumitunes queue item. Null if it has no id. */
export function normalizeQueueItem(q) {
  if (!isObj(q) || !str(q.queue_item_id)) return null;
  const m = isObj(q.media_item) ? q.media_item : {};
  const img = str(q.image?.path) || str(m.metadata?.images?.[0]?.path);
  return {
    source: 'ma', id: q.queue_item_id, uri: str(m.uri), title: str(q.name) || str(m.name), artist: str(m.artists?.[0]?.name), album: str(m.album?.name),
    duration: num(q.duration ?? m.duration), art: img || null, provider: str(m.provider) || null, mediaType: str(m.media_type) || null,
  };
}
