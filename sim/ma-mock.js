// Music Assistant server mock (S03 T1): the WebSocket API subset Lumitunes uses, with fault injection for tests.
// Every MA name and frame shape comes from src/ma/protocol.js, so a corrected assumption is fixed in one place.
//
//   node sim/ma-mock.js                                  # ws://0.0.0.0:8095/ws, no token, version 2.6.0
//   MA_MOCK_PORT=18095 MA_MOCK_TOKEN=secret MA_MOCK_VERSION=2.4.0 node sim/ma-mock.js
//   MA_MOCK_AUTH_MODE=header node sim/ma-mock.js         # check the Bearer header on the upgrade (401) instead of `auth`
//
// The CLI serves one player whose id is the simulator's default UDN, so `npm run sim` + this mock auto-map.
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

/** A player in MA's assumed shape (protocol.js PLAYER_FIELDS). */
export function maPlayer({ id, name = id, provider = 'dlna', available = true, type = 'player', ip = '127.0.0.1', model = 'LiteTunes', manufacturer = 'Sylvania (sim)' }) {
  return { player_id: id, provider, name, available, type, device_info: { model, manufacturer, ip_address: ip } };
}

export async function startMaMock({
  port = 0, host = '127.0.0.1', version = '2.6.0', schemaVersion = 26, token = null, authMode = 'command',
  players = [], infoDelayMs = 0, sendInfo = true, rawInfo = null, serverId = 'ma-mock-0001',
} = {}) {
  if (authMode !== 'command' && authMode !== 'header') throw new TypeError("authMode must be 'command' or 'header'");
  const cfg = { version, schemaVersion, token, muted: false, reorder: false };
  let playerList = clone(players);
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
    return reply(c, error(id, ERROR_CODE.UNKNOWN_COMMAND, `Invalid command: ${command}`));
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
  const mock = await startMaMock({
    port: Number(process.env.MA_MOCK_PORT ?? DEFAULT_PORT), host: process.env.MA_MOCK_HOST || '0.0.0.0',
    token: process.env.MA_MOCK_TOKEN || null, version: process.env.MA_MOCK_VERSION || '2.6.0',
    authMode: process.env.MA_MOCK_AUTH_MODE || 'command',
    players: [maPlayer({ id: DEFAULT_SIM_UUID, name: DEFAULT_SIM_NAME })],
  });
  const auth = process.env.MA_MOCK_TOKEN ? `token required (${process.env.MA_MOCK_AUTH_MODE || 'command'} mode)` : 'no token';
  console.log(`Music Assistant mock ${process.env.MA_MOCK_VERSION || '2.6.0'} on ${mock.url}, ${auth}, 1 player (${DEFAULT_SIM_UUID})`);
  const shutdown = async () => { await mock.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
