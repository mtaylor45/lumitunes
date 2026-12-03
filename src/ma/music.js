// Music Assistant browsing and request validation (S04 design section 4, owner B2).
// Routes in server.js call these functions. Input is checked here before anything is sent to MA. Search text and
// URIs travel as argument values only (never interpolated into a command). Every MA name lives in protocol.js.
import { WIRE, LIBRARY_KINDS, MEDIA_TYPES, normalizeProviders, normalizeSearch, normalizeMediaItem, normalizeBrowseItem } from './protocol.js';
import { MaRequestError } from './service.js';

/** A request error with an HTTP status and, optionally, an MA_* code (server.js passes MA_* codes through). */
export class MusicError extends Error {
  constructor(status, message, code) { super(message); this.status = status; if (code) this.code = code; }
}

const bad = (message) => new MusicError(400, message);
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const SEARCH_MAX_Q = 200;
const URI_RE = /^[a-z0-9_.+-]+:\/\/\S+$/;
const URI_MAX = 1000;
const TRANSPORT = Object.freeze(['play', 'pause', 'toggle', 'stop', 'next', 'prev', 'seek']);
const QUEUE_MODES = Object.freeze(['now', 'next', 'add']);

const emptyResults = () => ({ tracks: [], albums: [], artists: [], playlists: [], radios: [] });

/** Integer query parameter. Absent -> def. Only plain digits are accepted (no signs, no fractions). */
function intParam(raw, def, min, max, name) {
  if (raw === null) return def;
  if (!/^\d{1,9}$/.test(raw)) throw bad(`${name} must be a whole number`);
  const n = Number(raw);
  if (n < min || n > max) throw bad(`${name} must be from ${min} to ${max}`);
  return n;
}

/** `types` query: comma-separated subset of the media types. Absent -> all of them. */
function typesParam(raw) {
  if (raw === null) return [...MEDIA_TYPES];
  const parts = raw.split(',');
  if (!parts.every((t) => MEDIA_TYPES.includes(t))) throw bad(`types must be a comma-separated subset of ${MEDIA_TYPES.join(',')}`);
  return [...new Set(parts)];
}

function queryText(raw, name) {
  const q = raw ?? '';
  if (q.length < 1 || q.length > SEARCH_MAX_Q) throw bad(`${name} must be 1 to ${SEARCH_MAX_Q} characters`);
  return q;
}

/** GET /api/ma/providers -> {providers:[{id,name,type,available}], configured}. A list of none is a normal answer. */
export async function providers(ma) {
  const list = normalizeProviders(await ma.request(WIRE.PROVIDERS));
  return { providers: list, configured: list.length };
}

/**
 * GET /api/ma/search?q&types&limit. No configured providers -> 200 with empty groups and noProviders:true (MA is not asked).
 * MA not connected -> 409 MA_NOT_CONNECTED.
 */
export async function search(ma, query) {
  const q = queryText(query.get('q'), 'q');
  const types = typesParam(query.get('types'));
  const limit = intParam(query.get('limit'), 10, 1, 50, 'limit');
  if (!ma.connected) throw new MaRequestError(409, 'MA_NOT_CONNECTED', 'Music Assistant is not connected');
  if (ma.providers.length === 0) return { query: q, results: emptyResults(), noProviders: true };
  const raw = await ma.request(WIRE.SEARCH, { search_query: q, media_types: types, limit });
  return { query: q, results: normalizeSearch(raw), noProviders: false };
}

/** GET /api/ma/library/:kind?q&limit&offset -> {kind, items}. */
export async function library(ma, kind, query) {
  if (!Object.prototype.hasOwnProperty.call(LIBRARY_KINDS, kind)) throw bad(`kind must be one of ${Object.keys(LIBRARY_KINDS).join(', ')}`);
  const args = { limit: intParam(query.get('limit'), 50, 1, 100, 'limit'), offset: intParam(query.get('offset'), 0, 0, 1e9, 'offset') };
  const q = query.get('q') ?? '';
  if (q.length > SEARCH_MAX_Q) throw bad(`q must be at most ${SEARCH_MAX_Q} characters`);
  if (q) args.search = q;
  const raw = await ma.request(WIRE.LIBRARY(kind), args);
  return { kind, items: (Array.isArray(raw) ? raw : []).map(normalizeMediaItem).filter(Boolean) };
}

/** GET /api/ma/browse?path= -> {path, items:[{uri,name,isFolder,...}]}. No path (or empty) browses the root. */
export async function browse(ma, query) {
  const path = query.get('path');
  if (path !== null && path.length > URI_MAX) throw bad(`path must be at most ${URI_MAX} characters`);
  const raw = await ma.request(WIRE.BROWSE, path ? { path } : {});
  return { path: path || null, items: (Array.isArray(raw) ? raw : []).map(normalizeBrowseItem).filter(Boolean) };
}

// ---------------------------------------------------------------------------- request bodies

const needBody = (b) => { if (!isPlain(b)) throw bad('a JSON object body is required'); return b; };

function deviceArg(v) {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length === 0 || v.length > 200) throw bad('device must be a unit id');
  return v;
}

function uriArg(v) {
  if (typeof v !== 'string' || v.length < 1 || v.length > URI_MAX || !URI_RE.test(v)) throw bad(`uri must look like provider://kind/id, at most ${URI_MAX} characters`);
  return v;
}

/** POST /api/ma/queue/play body -> {uri, mode, radio, device}. */
export function queuePlayArgs(b) {
  const o = needBody(b);
  const uri = uriArg(o.uri);
  if (!QUEUE_MODES.includes(o.mode)) throw bad('mode must be now, next or add');
  if (o.radio !== undefined && typeof o.radio !== 'boolean') throw bad('radio must be true or false');
  return { uri, mode: o.mode, radio: o.radio === true, device: deviceArg(o.device) };
}

/** POST /api/ma/transport body -> {action, seconds, device}. `seconds` is for seek only. */
export function transportArgs(b) {
  const o = needBody(b);
  if (!TRANSPORT.includes(o.action)) throw bad(`action must be one of ${TRANSPORT.join(', ')}`);
  let seconds;
  if (o.action === 'seek') {
    if (typeof o.seconds !== 'number' || !Number.isFinite(o.seconds) || o.seconds < 0 || o.seconds > 86400) throw bad('seconds must be a number from 0 to 86400');
    seconds = o.seconds;
  } else if (o.seconds !== undefined) {
    throw bad('seconds is only for the seek action');
  }
  return { action: o.action, seconds, device: deviceArg(o.device) };
}

/** POST /api/ma/volume body -> {volume, device}. */
export function volumeArgs(b) {
  const o = needBody(b);
  if (typeof o.volume !== 'number' || !Number.isFinite(o.volume) || o.volume < 0 || o.volume > 100) throw bad('volume must be a number from 0 to 100');
  return { volume: o.volume, device: deviceArg(o.device) };
}
