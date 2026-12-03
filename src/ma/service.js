import { EventEmitter } from 'node:events';
import { MaClient, MaError, normalizeUrl, testConnection } from './client.js';
import { CMD, EVT, WIRE, MA_MIN_VERSION, normalizeUdn, normalizeProviders } from './protocol.js';
import { MaPlayer } from './player.js';
import { EVENTS } from '../events.js';

const MAX_PLAYERS = 100;
const TEST_TOTAL_MS = 8000;

class MaServiceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/** What a failed MA command looks like to callers: an HTTP status and an MA_* code that server.js passes through. */
export class MaRequestError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; Object.assign(this, extra); }
}

const isStr = (v) => typeof v === 'string';

const publicPlayer = (p) => ({ id: p.player_id, name: p.name ?? p.player_id, provider: p.provider ?? '', available: p.available !== false });

/** Music Assistant lifecycle, player cache and unit -> player mapping (S03 design §4). */
export class MaService extends EventEmitter {
  #store; #hub; #factory; #client = null; #players = new Map(); #started = false; #since = Date.now();
  #maPlayers = new Map(); // deviceId -> MaPlayer
  #providers = []; #chain = Promise.resolve();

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
    for (const p of this.#maPlayers.values()) p.disconnected();
  }

  #launch() {
    const cfg = this.#cfg;
    if (!this.#started || !cfg.enabled || !cfg.url) return;
    const client = this.#factory({ url: cfg.url, token: cfg.token });
    this.#client = client;
    let last = null;
    client.on('status', (st) => {
      if (client !== this.#client) return;
      if (st.state !== 'connected') { this.#players.clear(); for (const p of this.#maPlayers.values()) p.disconnected(); }
      const key = `${st.state}|${st.code}|${st.message}`;
      if (key !== last) {
        last = key;
        this.#hub.publish(EVENTS.MA_STATUS, { state: st.state, code: st.code ?? null, message: st.message ?? null });
      }
      this.#hub.changed();
    });
    client.on('ready', () => { if (client === this.#client) this.#loadPlayers(client).then(() => this.#afterReady(client)); });
    client.on('event', (e) => { if (client === this.#client) this.#onEvent(e); });
    this.#since = Date.now();
    client.start();
  }

  /** Restarts run one at a time, so overlapping settings changes leave exactly one client and one socket. */
  #restart() {
    const run = () => this.#restart0();
    this.#chain = this.#chain.then(run, run);
    return this.#chain;
  }

  async #restart0() {
    await this.#halt();
    this.#since = Date.now();
    this.#launch();
    this.#hub.applyOwnership?.();
    this.#hub.changed();
  }

  /** Command to MA. Failures carry a status and an MA_* code (409 not connected, 504 timeout, 502 command failed). */
  async request(cmd, args = {}, opts) {
    const c = this.#client;
    if (!c || c.status.state !== 'connected') throw new MaRequestError(409, 'MA_NOT_CONNECTED', 'Music Assistant is not connected');
    try {
      return await c.request(cmd, args, opts);
    } catch (e) {
      const code = e?.code;
      if (code === 'MA_TIMEOUT') throw new MaRequestError(504, 'MA_TIMEOUT', e.message);
      if (code === 'MA_COMMAND_FAILED') throw new MaRequestError(502, 'MA_COMMAND_FAILED', e.message, { details: e.details, maCode: e.maCode });
      throw new MaRequestError(409, 'MA_NOT_CONNECTED', e?.message || 'Music Assistant is not connected');
    }
  }

  get connected() { return this.#client?.status.state === 'connected'; }
  get providers() { return this.#providers; }

  playerId(deviceId) { return this.#cfg.players.find((r) => r.device === deviceId)?.playerId || null; }
  /** ⚠ The queue id is the player's active source when set, else the player id. */
  queueId(deviceId) {
    const id = this.playerId(deviceId);
    return id ? (this.#players.get(id)?.active_source || id) : null;
  }
  playerName(deviceId) { const id = this.playerId(deviceId); return (id && this.#players.get(id)?.name) || null; }

  /** The unit's MaPlayer, created on first use (it syncs at once when connected). */
  maPlayer(deviceId) {
    let p = this.#maPlayers.get(deviceId);
    if (p) return p;
    p = new MaPlayer({ deviceId, ma: this });
    this.#maPlayers.set(deviceId, p);
    this.emit('ma-player', p);
    // `initialSync` settles when the first resync is done, so a caller can wait for a settled state (never rejects).
    if (this.connected) p.initialSync = p.resync().catch(() => {}); else { p.initialSync = Promise.resolve(); p.disconnected(); }
    return p;
  }

  #deviceOfQueue(id) {
    for (const r of this.#cfg.players) {
      if (!r.playerId) continue;
      if (r.playerId === id || this.#players.get(r.playerId)?.active_source === id) return r.device;
    }
    return null;
  }

  async #afterReady(client) {
    if (client !== this.#client) return;
    await Promise.all([...this.#maPlayers.values()].map((p) => p.resync().catch(() => {})));
    try {
      const list = await client.request(WIRE.PROVIDERS, {});
      if (client === this.#client) this.#providers = normalizeProviders(list);
    } catch { /* providers are optional; the client reports drops through status */ }
    if (client === this.#client) this.#hub.changed();
  }

  dispose() {
    for (const p of this.#maPlayers.values()) p.dispose();
    this.#maPlayers.clear();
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
    if (event === WIRE.EVT_QUEUE_UPDATED || event === WIRE.EVT_QUEUE_ITEMS_UPDATED || event === WIRE.EVT_QUEUE_TIME_UPDATED) {
      const device = isStr(objectId) ? this.#deviceOfQueue(objectId) : null;
      const p = device ? this.#maPlayers.get(device) : null;
      if (!p) return;
      if (event === WIRE.EVT_QUEUE_UPDATED) p.onQueue(data);
      else if (event === WIRE.EVT_QUEUE_TIME_UPDATED) p.onTime(data);
      else this.request(WIRE.QUEUE_ITEMS, { queue_id: objectId, limit: 200 }).then((l) => { if (this.#maPlayers.get(device) === p) p.onItems(l); }).catch(() => {});
      return;
    }
    if (event === WIRE.EVT_PROVIDERS_UPDATED) {
      this.#providers = normalizeProviders(data);
      this.#hub.changed();
      return;
    }
    const id = (data && isStr(data.player_id) ? data.player_id : null) ?? (isStr(objectId) ? objectId : null);
    if (!id) return;
    if (event === EVT.PLAYER_REMOVED) this.#players.delete(id);
    else if (event === EVT.PLAYER_ADDED || event === EVT.PLAYER_UPDATED) {
      if (!data || typeof data !== 'object') return;
      if (!this.#players.has(id) && this.#players.size >= MAX_PLAYERS) return;
      this.#players.set(id, { ...data, player_id: id });
      const device = this.#deviceOfQueue(id);
      if (event === EVT.PLAYER_UPDATED && device) this.#maPlayers.get(device)?.onPlayer(data);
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
    this.#hub.applyOwnership?.();
    this.#hub.changed();
    return this.snapshot();
  }

  dropDevice(deviceId) {
    const rows = this.#cfg.players;
    const i = rows.findIndex((r) => r.device === deviceId);
    if (i >= 0) rows.splice(i, 1);
    const had = Object.hasOwn(this.#cfg.sources, deviceId);
    if (had) delete this.#cfg.sources[deviceId];
    if (i >= 0 || had) this.#store.save();
    this.#maPlayers.get(deviceId)?.dispose();
    this.#maPlayers.delete(deviceId);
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
    if (restart) await this.#restart(); else { this.#hub.applyOwnership?.(); this.#hub.changed(); }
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
      return { source: this.#hub.effectiveSource?.(device) ?? 'lumitunes', device, playerId: r?.playerId ?? null, playerName: p?.name ?? null, how: r?.playerId ? r.how : r?.how === 'manual' ? 'manual' : (st?.state === 'connected' ? 'none' : null), ok: !!p };
    });
    return {
      enabled: cfg.enabled, url: cfg.url, hasToken: !!cfg.token, minVersion: MA_MIN_VERSION, status,
      players: [...this.#players.values()].map(publicPlayer), mapping, providers: this.#providers,
    };
  }
}
