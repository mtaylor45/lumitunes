// Music Assistant wire protocol: every MA name and frame shape Lumitunes relies on lives here (S03 design §1).
// Everything in this file is an ASSUMPTION to verify against a real MA server (docs/sprints/HUMAN_CHECKS.md).
// sim/ma-mock.js imports the same constants, so a corrected name is changed in one place.
// No imports, no I/O: pure constants and helpers.

/** ⚠ Default MA server port and WebSocket path: ws://<host>:8095/ws */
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
