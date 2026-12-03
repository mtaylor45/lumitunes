// Music Assistant WebSocket client (S03 design §2). The token never leaves #token except in the Bearer header and the auth command.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { CMD, DEFAULT_PORT, DEFAULT_PATH, MA_MIN_VERSION, AUTH_ERROR_CODES, AUTH_CLOSE_CODES, AUTH_HTTP_STATUS, parseFrame, buildCommand, compareVersions } from './protocol.js';

const redact = (msg, token) => { let s = String(msg ?? ''); if (token) s = s.split(token).join('***'); return s; };

export class MaError extends Error {
  constructor(code, message, { details, maCode } = {}) { super(message); this.code = code; this.details = details; this.maCode = maCode; this.name = 'MaError'; }
}

export function normalizeUrl(input) {
  const bad = (m) => new MaError('MA_BAD_URL', m);
  if (typeof input !== 'string' || !input.trim()) throw bad('URL is empty');
  let s = input.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)) throw bad('Unsupported URL scheme');
    s = `ws://${s}`;
  }
  let u;
  try { u = new URL(s); } catch { throw bad('Invalid URL'); }
  const map = { 'ws:': 'ws:', 'wss:': 'wss:', 'http:': 'ws:', 'https:': 'wss:' };
  if (!map[u.protocol]) throw bad('Unsupported URL scheme');
  if (u.username || u.password) throw bad('URL must not contain a user name or password');
  if (!u.hostname) throw bad('URL has no host');
  const port = u.port || DEFAULT_PORT;
  const p = u.pathname && u.pathname !== '/' ? u.pathname : DEFAULT_PATH;
  return `${map[u.protocol]}//${u.hostname}:${port}${p}`;
}

const MAX_PROTOCOL_FAILURES = 3; // consecutive MA_PROTOCOL errors before giving up
const RETRY = new Set(['MA_UNREACHABLE', 'MA_DROPPED', 'MA_PROTOCOL', 'MA_TIMEOUT']);

export class MaClient extends EventEmitter {
  #token; #ws = null; #seq = 0; #pending = new Map(); #timers = new Set(); #retryTimer = null; #pingTimer = null; #pongTimer = null; #resetTimer = null;
  #st = { state: 'idle', code: null, message: null, serverVersion: null, schemaVersion: null, serverId: null, since: Date.now(), attempt: 0, nextRetryAt: null };
  #started = false; #gen = 0; #protoFails = 0;
  constructor({ url, token, minVersion = MA_MIN_VERSION, WebSocketImpl = WebSocket, backoff = {}, timeouts = {}, random = Math.random } = {}) {
    super();
    this.url = url; this.#token = token || ''; this.minVersion = minVersion; this.WS = WebSocketImpl;
    this.backoff = { baseMs: 1000, maxMs: 60000, jitter: 0.2, resetAfterMs: 10000, ...backoff };
    this.timeouts = { openMs: 5000, infoMs: 5000, authMs: 5000, requestMs: 10000, pingMs: 30000, pongMs: 10000, ...timeouts };
    this.random = random;
  }
  get status() { return { ...this.#st }; }
  get pendingCount() { return this.#pending.size; }
  #set(patch) { this.#st = { ...this.#st, ...patch, since: patch.state && patch.state !== this.#st.state ? Date.now() : this.#st.since }; this.emit('status', this.status); }
  start() { if (this.#started) return; this.#started = true; this.#connect(); }
  reconnectNow() { this.#started = true; this.#protoFails = 0; this.#gen++; this.#teardown(); this.#rejectAll('MA_DROPPED', 'Reconnecting'); this.#st.attempt = 0; this.#connect(); }
  async stop() {
    this.#started = false; this.#gen++;
    this.#teardown();
    this.#rejectAll('MA_STOPPED', 'Client stopped');
    if (this.#st.state !== 'idle') this.#set({ state: 'idle', code: null, message: null, nextRetryAt: null });
  }
  #rejectAll(code, msg) { for (const [, p] of this.#pending) { clearTimeout(p.timer); p.reject(new MaError(code, redact(msg, this.#token))); } this.#pending.clear(); }
  #teardown() {
    clearTimeout(this.#retryTimer); clearInterval(this.#pingTimer); clearTimeout(this.#pongTimer); clearTimeout(this.#resetTimer);
    for (const t of this.#timers) clearTimeout(t); this.#timers.clear();
    const ws = this.#ws; this.#ws = null;
    if (ws) { ws.removeAllListeners?.(); ws.on?.('error', () => {}); try { ws.terminate(); } catch {} }
  }
  #timer(fn, ms) { const t = setTimeout(() => { this.#timers.delete(t); fn(); }, ms); this.#timers.add(t); return t; }
  #fail(code, message) {
    const gen = ++this.#gen;
    this.#teardown();
    this.#rejectAll(code, redact(message, this.#token));
    if (!this.#started) return;
    if (code === 'MA_PROTOCOL') this.#protoFails++;
    if (!RETRY.has(code) || (code === 'MA_PROTOCOL' && this.#protoFails >= MAX_PROTOCOL_FAILURES)) { this.#set({ state: 'failed', code, message: redact(message, this.#token), nextRetryAt: null }); return; }
    const n = this.#st.attempt + 1;
    const { baseMs, maxMs, jitter } = this.backoff;
    const delay = Math.min(maxMs, baseMs * 2 ** (n - 1)) * (1 - jitter + 2 * jitter * this.random());
    this.#retryTimer = setTimeout(() => { if (gen === this.#gen) this.#connect(); }, delay);
    this.#set({ state: 'reconnecting', code, message: redact(message, this.#token), attempt: n, nextRetryAt: Date.now() + delay });
  }
  #connect() {
    let url;
    try { url = normalizeUrl(this.url); } catch (e) { this.#set({ state: 'failed', code: 'MA_BAD_URL', message: redact(e.message, this.#token), nextRetryAt: null }); return; }
    const gen = ++this.#gen;
    this.#set({ state: 'connecting', nextRetryAt: null });
    const ws = new this.WS(url, { headers: this.#token ? { Authorization: `Bearer ${this.#token}` } : {}, handshakeTimeout: this.timeouts.openMs });
    this.#ws = ws;
    let phase = 'open';
    const live = () => gen === this.#gen;
    const authFail = (m) => this.#fail(this.#token ? 'MA_AUTH_FAILED' : 'MA_AUTH_REQUIRED', m);
    ws.on('unexpected-response', (_r, res) => { if (!live()) return; AUTH_HTTP_STATUS.includes(res.statusCode) ? authFail(`HTTP ${res.statusCode}`) : this.#fail('MA_UNREACHABLE', `HTTP ${res.statusCode}`); });
    ws.on('error', (e) => { if (live()) this.#fail(phase === 'ready' ? 'MA_DROPPED' : 'MA_UNREACHABLE', e.message); });
    ws.on('close', (code) => {
      if (!live()) return;
      if (AUTH_CLOSE_CODES.includes(code) && phase !== 'ready') return authFail(`closed ${code}`);
      this.#fail(phase === 'open' ? 'MA_UNREACHABLE' : 'MA_DROPPED', `Connection closed (${code})`);
    });
    ws.on('pong', () => clearTimeout(this.#pongTimer));
    ws.on('open', () => {
      phase = 'info';
      const infoT = this.#timer(() => live() && this.#fail('MA_PROTOCOL', 'No server info'), this.timeouts.infoMs);
      ws.once('message', (d) => {
        clearTimeout(infoT);
        if (!live()) return;
        const f = parseFrame(String(d));
        if (f.kind !== 'info') return this.#fail('MA_PROTOCOL', 'Bad server info');
        const info = f.info;
        const cmp = compareVersions(info.server_version, this.minVersion);
        this.#st = { ...this.#st, serverVersion: info.server_version, schemaVersion: info.schema_version ?? null, serverId: info.server_id };
        if (cmp === -1) return this.#fail('MA_VERSION_TOO_OLD', `Server ${info.server_version} is older than ${this.minVersion}`);
        ws.on('message', (m) => this.#onMessage(String(m)));
        phase = 'auth';
        this.#set({ state: 'authenticating' });
        const first = this.#token ? this.#send(CMD.AUTH, { token: this.#token }, this.timeouts.authMs) : this.#send(CMD.PLAYERS_ALL, {}, this.timeouts.authMs);
        first.then(() => {
          if (!live()) return;
          phase = 'ready';
          this.#protoFails = 0;
          this.#set({ state: 'connected', code: null, message: cmp === null ? 'Unknown server version' : null, nextRetryAt: null });
          this.#resetTimer = setTimeout(() => { this.#st.attempt = 0; }, this.backoff.resetAfterMs);
          this.#pingTimer = setInterval(() => {
            try { ws.ping(); } catch {}
            this.#pongTimer = setTimeout(() => { if (live()) { ws.terminate(); } }, this.timeouts.pongMs);
          }, this.timeouts.pingMs);
          this.emit('ready', { ...info });
        }, (e) => {
          if (!live()) return;
          if (e.code === 'MA_TIMEOUT') return this.#fail('MA_TIMEOUT', 'Auth timed out');
          if (e.code === 'MA_COMMAND_FAILED' && (this.#token || AUTH_ERROR_CODES.includes(e.maCode))) return authFail(e.message);
          if (e.code === 'MA_COMMAND_FAILED') return this.#fail('MA_PROTOCOL', e.message);
        });
      });
    });
  }
  #onMessage(text) {
    const f = parseFrame(text);
    if (f.kind === 'result' || f.kind === 'error') {
      const p = this.#pending.get(f.id); if (!p) return;
      this.#pending.delete(f.id); clearTimeout(p.timer);
      if (f.kind === 'result') p.resolve(f.result);
      else p.reject(new MaError('MA_COMMAND_FAILED', redact(`Command failed (${f.errorCode}): ${f.details}`, this.#token), { details: redact(f.details, this.#token), maCode: f.errorCode }));
    } else if (f.kind === 'event') this.emit('event', { event: f.event, objectId: f.objectId, data: f.data });
  }
  #send(command, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = String(++this.#seq);
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new MaError('MA_TIMEOUT', `${command} timed out`)); }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#ws.send(JSON.stringify(buildCommand(id, command, args)));
      } catch (e) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(new MaError('MA_DROPPED', redact(`Send failed: ${e?.message ?? e}`, this.#token)));
      }
    });
  }
  async request(command, args = {}, { timeoutMs } = {}) {
    if (this.#st.state !== 'connected') throw new MaError(this.#st.state === 'idle' ? 'MA_STOPPED' : 'MA_DROPPED', 'Not connected');
    return this.#send(command, args, timeoutMs ?? this.timeouts.requestMs);
  }
}

export async function testConnection({ url, token }, opts = {}) {
  const c = new MaClient({ url, token, ...opts });
  try {
    const r = await new Promise((resolve) => {
      c.on('status', (s) => { if (s.state === 'failed' || s.state === 'reconnecting') resolve({ ok: false, code: s.code, message: s.message }); });
      c.on('ready', () => resolve(null));
      c.start();
    });
    if (r) return r;
    const players = await c.request(CMD.PLAYERS_ALL);
    return { ok: true, serverVersion: c.status.serverVersion, schemaVersion: c.status.schemaVersion, players: (Array.isArray(players) ? players : []).map((p) => ({ id: p.player_id, name: p.name, provider: p.provider, available: p.available })) };
  } catch (e) { return { ok: false, code: e.code ?? 'MA_UNREACHABLE', message: redact(e.message, token) }; } finally { await c.stop(); }
}
