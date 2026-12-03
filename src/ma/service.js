import { EventEmitter } from 'node:events';
import { MaClient, MaError, normalizeUrl, testConnection } from './client.js';
import { CMD, EVT, MA_MIN_VERSION, normalizeUdn } from './protocol.js';
import { EVENTS } from '../events.js';

const MAX_PLAYERS = 100;
const TEST_TOTAL_MS = 8000;

class MaServiceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const isStr = (v) => typeof v === 'string';

const publicPlayer = (p) => ({ id: p.player_id, name: p.name ?? p.player_id, provider: p.provider ?? '', available: p.available !== false });

/** Music Assistant lifecycle, player cache and unit -> player mapping (S03 design §4). */
export class MaService extends EventEmitter {
  #store; #hub; #factory; #client = null; #players = new Map(); #started = false; #since = Date.now();

  constructor({ store, hub, clientFactory = (o) => new MaClient(o) }) {
    super();
    this.#store = store;
    this.#hub = hub;
    this.#factory = clientFactory;
  }

  get #cfg() { return this.#store.data.ma; }

  start() {
    if (this.#started) return;
    this.#started = true;
    this.#launch();
  }

  async stop() {
    this.#started = false;
    await this.#halt();
  }

  async #halt() {
    const c = this.#client;
    this.#client = null;
    this.#players.clear();
    if (c) { c.removeAllListeners(); c.on('error', () => {}); await c.stop(); }
  }

  #launch() {
    const cfg = this.#cfg;
    if (!this.#started || !cfg.enabled || !cfg.url) return;
    const client = this.#factory({ url: cfg.url, token: cfg.token });
    this.#client = client;
    let last = null;
    client.on('status', (st) => {
      if (client !== this.#client) return;
      if (st.state !== 'connected') this.#players.clear();
      const key = `${st.state}|${st.code}|${st.message}`;
      if (key !== last) {
        last = key;
        this.#hub.publish(EVENTS.MA_STATUS, { state: st.state, code: st.code ?? null, message: st.message ?? null });
      }
      this.#hub.changed();
    });
    client.on('ready', () => { if (client === this.#client) this.#loadPlayers(client); });
    client.on('event', (e) => { if (client === this.#client) this.#onEvent(e); });
    this.#since = Date.now();
    client.start();
  }

  async #restart() {
    await this.#halt();
    this.#since = Date.now();
    this.#launch();
    this.#hub.changed();
  }

  async #loadPlayers(client) {
    try {
      const list = await client.request(CMD.PLAYERS_ALL);
      if (client !== this.#client) return;
      this.#players.clear();
      for (const p of Array.isArray(list) ? list : []) {
        if (p && isStr(p.player_id) && this.#players.size < MAX_PLAYERS) this.#players.set(p.player_id, p);
      }
      this.#autoMap();
      this.#hub.changed();
    } catch { /* the client reports drops and timeouts through status */ }
  }

  /** Re-run auto-mapping (the hub's renderer list changed). */
  remap() { this.#autoMap(); this.#hub.changed(); }

  #onEvent({ event, objectId, data }) {
    const id = (data && isStr(data.player_id) ? data.player_id : null) ?? (isStr(objectId) ? objectId : null);
    if (!id) return;
    if (event === EVT.PLAYER_REMOVED) this.#players.delete(id);
    else if (event === EVT.PLAYER_ADDED || event === EVT.PLAYER_UPDATED) {
      if (!data || typeof data !== 'object') return;
      if (!this.#players.has(id) && this.#players.size >= MAX_PLAYERS) return;
      this.#players.set(id, { ...data, player_id: id });
    } else return;
    this.#autoMap();
    this.#hub.changed();
  }

  // ------------------------------------------------------------ mapping
  #unitUdn(unit) {
    for (const d of this.#hub.devices.values()) {
      if (d.kind !== 'renderer') continue;
      try { if (new URL(d.location).hostname === unit.config.host) return d.id; } catch { /* bad location */ }
    }
    return null;
  }

  #autoMap() {
    if (this.#players.size === 0) return;
    const rows = this.#cfg.players;
    let changed = false;
    for (const unit of this.#hub.units.values()) {
      const row = rows.find((r) => r.device === unit.id);
      if (row?.how === 'manual') continue;
      const udn = this.#unitUdn(unit);
      const want = normalizeUdn(udn ?? '');
      let found = null;
      if (want) {
        const p = [...this.#players.values()].find((x) => { const n = normalizeUdn(x.player_id); return n === want || n.endsWith(want); });
        if (p) found = { playerId: p.player_id, udn, how: 'udn' };
      }
      if (!found) {
        const ip = [...this.#players.values()].filter((x) => x.device_info?.ip_address === unit.config.host);
        if (ip.length === 1) found = { playerId: ip[0].player_id, udn: udn ?? '', how: 'ip' };
      }
      if (!found) continue;
      if (row) {
        if (row.playerId !== found.playerId || row.how !== found.how || row.udn !== found.udn) { Object.assign(row, found); changed = true; }
      } else { rows.push({ device: unit.id, ...found }); changed = true; }
    }
    if (changed) this.#store.save();
  }

  setMapping(deviceId, playerId) {
    this.#hub.unit(deviceId); // 404
    if (playerId !== null && (!isStr(playerId) || !playerId || playerId.length > 500)) throw new MaServiceError(400, 'MA_BAD_PLAYER', 'playerId must be a string or null');
    if (playerId !== null && this.#client?.status.state === 'connected' && !this.#players.has(playerId)) {
      throw new MaServiceError(400, 'MA_BAD_PLAYER', `Unknown player: ${playerId}`);
    }
    const rows = this.#cfg.players;
    const i = rows.findIndex((r) => r.device === deviceId);
    const row = { device: deviceId, playerId, udn: playerId ? normalizeUdn(playerId) : '', how: 'manual' };
    if (i >= 0) rows[i] = row; else rows.push(row);
    this.#store.save();
    this.#hub.changed();
    return this.snapshot();
  }

  dropDevice(deviceId) {
    const rows = this.#cfg.players;
    const i = rows.findIndex((r) => r.device === deviceId);
    if (i >= 0) { rows.splice(i, 1); this.#store.save(); }
  }

  // ------------------------------------------------------------ settings
  async applySettings(body) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new MaServiceError(400, 'MA_BAD_REQUEST', 'Body must be an object');
    const cfg = this.#cfg;
    const next = { enabled: cfg.enabled, url: cfg.url, token: cfg.token };
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') throw new MaServiceError(400, 'MA_BAD_REQUEST', 'enabled must be true or false');
      next.enabled = body.enabled;
    }
    if (body.url !== undefined) {
      if (!isStr(body.url) || body.url.length > 500) throw new MaServiceError(400, 'MA_BAD_URL', 'url must be a string of at most 500 characters');
      next.url = body.url.trim() === '' ? '' : this.#normalize(body.url);
    }
    if (body.token !== undefined) {
      if (!isStr(body.token) || body.token.length > 4096) throw new MaServiceError(400, 'MA_BAD_REQUEST', 'token must be a string of at most 4096 characters');
      next.token = body.token;
    }
    // The saved token belongs to the saved address: a new address without a new token clears it, so a
    // changed URL can never receive the old secret.
    if (next.url !== cfg.url && body.token === undefined) next.token = '';
    if (next.enabled && !next.url) throw new MaServiceError(400, 'MA_NOT_CONFIGURED', 'Enter the Music Assistant address first');
    const restart = next.enabled !== cfg.enabled || next.url !== cfg.url || next.token !== cfg.token;
    Object.assign(cfg, next);
    this.#store.save();
    if (restart) await this.#restart(); else this.#hub.changed();
    return this.snapshot();
  }

  #normalize(url) {
    try { return normalizeUrl(url); } catch (e) { throw new MaServiceError(400, e instanceof MaError ? e.code : 'MA_BAD_URL', e.message); }
  }

  async test(body = {}) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new MaServiceError(400, 'MA_BAD_REQUEST', 'Body must be an object');
    const { url, token } = body;
    if (url !== undefined && !isStr(url)) throw new MaServiceError(400, 'MA_BAD_URL', 'url must be a string');
    if (token !== undefined && !isStr(token)) throw new MaServiceError(400, 'MA_BAD_REQUEST', 'token must be a string');
    const useUrl = url === undefined || url.trim() === '' ? this.#cfg.url : url;
    if (!useUrl) throw new MaServiceError(400, 'MA_NOT_CONFIGURED', 'Enter the Music Assistant address first');
    const target = this.#normalize(useUrl);
    // Only send the saved token to the saved address; a different address must bring its own token.
    const savedTarget = this.#cfg.url ? this.#normalize(this.#cfg.url) : '';
    const useToken = token === undefined || token === '' ? (target === savedTarget ? this.#cfg.token : '') : token;
    let timer;
    const limit = new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, code: 'MA_TIMEOUT', message: 'The test took too long' }), TEST_TOTAL_MS); timer.unref?.(); });
    try {
      return await Promise.race([testConnection({ url: target, token: useToken }, { timeouts: { openMs: 4000, infoMs: 3000, authMs: 3000, requestMs: 4000 } }), limit]);
    } finally { clearTimeout(timer); }
  }

  reconnect() {
    if (!this.#cfg.enabled) throw new MaServiceError(409, 'MA_DISABLED', 'Music Assistant is switched off');
    if (!this.#client) { this.#launch(); } else this.#client.reconnectNow();
    this.#hub.changed();
    return this.snapshot();
  }

  // ------------------------------------------------------------ state
  snapshot() {
    const cfg = this.#cfg;
    const st = this.#client?.status;
    const status = st
      ? { state: st.state, code: st.code ?? null, message: st.message ?? null, serverVersion: st.serverVersion ?? null, since: st.since, attempt: st.attempt ?? 0, nextRetryAt: st.nextRetryAt ?? null }
      : { state: 'idle', code: null, message: null, serverVersion: null, since: this.#since, attempt: 0, nextRetryAt: null };
    const rows = new Map(cfg.players.map((r) => [r.device, r]));
    const mapping = [...this.#hub.units.keys()].map((device) => {
      const r = rows.get(device);
      const p = r?.playerId ? this.#players.get(r.playerId) : null;
      return { device, playerId: r?.playerId ?? null, playerName: p?.name ?? null, how: r?.playerId ? r.how : r?.how === 'manual' ? 'manual' : (st?.state === 'connected' ? 'none' : null), ok: !!p };
    });
    return {
      enabled: cfg.enabled, url: cfg.url, hasToken: !!cfg.token, minVersion: MA_MIN_VERSION, status,
      players: [...this.#players.values()].map(publicPlayer), mapping,
    };
  }
}
