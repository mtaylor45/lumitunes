import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Store, StoreError, CURRENT_SCHEMA_VERSION } from './store.js';
import { Library } from './media/library.js';
import { Hub } from './hub.js';
import * as music from './ma/music.js';
import { RateLimiter } from './ratelimit.js';
import { ApiError } from './api-error.js';
import { Updates, serverTime } from './updates.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.md': 'text/markdown',
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function readJson(req) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 1e6) throw new HttpError(413, 'too large'); }
  if (!body) return {};
  try { return JSON.parse(body); } catch { throw new HttpError(400, 'invalid JSON'); }
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data ?? { ok: true }));
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return false;
  let stat;
  try { stat = fs.statSync(file); } catch { return false; }
  if (!stat.isFile()) return false;
  const ext = path.extname(file);
  res.writeHead(200, {
    'Content-Type': STATIC_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' || file.endsWith('sw.js') ? 'no-cache' : 'max-age=3600',
  });
  if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
  return true;
}

/**
 * Route table. A handler is `(params, body, query, { ip })`; `ip` is the socket's remoteAddress (never X-Forwarded-For).
 * `limiter` (optional) guards the Music Assistant search and queue/play routes; a refused request is a 429 RATE_LIMITED.
 * `updates` (optional) is the Updates instance behind /api/about; without it those routes are 404.
 */
export function buildRoutes(hub, limiter = null, updates = null) {
  const { store, library } = hub;
  const limit = (bucket, ip) => {
    const r = limiter?.take(bucket, ip);
    if (r && !r.ok) {
      const e = new ApiError(429, 'RATE_LIMITED', 'Too many requests, slow down');
      e.retryAfter = r.retryAfter;
      throw e;
    }
  };
  const crud = (kind) => ({
    [`GET /api/${kind}`]: () => store.data[kind],
    [`POST /api/${kind}`]: (_, b) => hub.upsert(kind, b),
    [`PUT /api/${kind}/:id`]: (p, b) => hub.upsert(kind, { ...b, id: p.id }),
    [`DELETE /api/${kind}/:id`]: (p) => hub.remove(kind, p.id),
  });
  /** The light routes, once for the v0.1 paths and once per device. `pick(params)` returns the target unit. */
  function lightRoutes(prefix, pick) {
    return {
      [`POST ${prefix}/light/power`]: (p, b) => { const u = pick(p); return u.setPower(b.on ?? !u.light.on); },
      [`POST ${prefix}/light/effect`]: (p, b) => pick(p).setEffect(Number(b.n)),
      [`POST ${prefix}/light/next-effect`]: (p) => { const u = pick(p); return u.setEffect((u.light.effect % 10) + 1); },
      [`POST ${prefix}/light/timer`]: (p, b) => hub.setSleepTimer(Number(b.minutes ?? Number(b.hours) * 60), { device: pick(p).id }),
      [`DELETE ${prefix}/light/timer`]: (p) => { pick(p); hub.clearSleepTimer(); hub.changed(); },
      [`POST ${prefix}/relays/:ch`]: (p, b) => { const u = pick(p); return u.setRelay(Number(p.ch), b.on ?? !u.light.relays[p.ch - 1]); },
      [`POST ${prefix}/gpio`]: async (p, b) => ({ reply: await pick(p).setGpio(Number(b.pin), Number(b.value)) }),
      [`POST ${prefix}/raw`]: async (p, b) => {
        if (typeof b.command !== 'string' || !b.command || b.command.length > 200) throw new HttpError(400, 'command required');
        return { reply: await pick(p).send(b.command) };
      },
      [`PUT ${prefix}/effects/:n`]: (p, b) => {
        const e = pick(p).config.effects[Number(p.n) - 1];
        if (!e) throw new HttpError(404, 'no such effect');
        Object.assign(e, { name: String(b.name ?? e.name).slice(0, 40), favorite: b.favorite ?? e.favorite, colors: b.colors ?? e.colors });
        store.save(); hub.changed(); return e;
      },
      [`PUT ${prefix}/relay-config/:ch`]: (p, b) => {
        const r = pick(p).config.relays[Number(p.ch) - 1];
        if (!r) throw new HttpError(404, 'no such relay');
        Object.assign(r, { name: String(b.name ?? r.name).slice(0, 40), enabled: b.enabled ?? r.enabled });
        store.save(); hub.changed(); return r;
      },
    };
  }
  return {
    'GET /api/state': () => hub.state(),
    // The server clock is what schedules run on (TZ sets it). See src/updates.js serverTime().
    'GET /api/health': () => ({ ok: true, ...serverTime() }),

    // Version, update check and the hand-off to the host update helper (scripts/update.sh).
    ...(updates ? {
      'GET /api/about': () => updates.info(),
      'GET /api/about/updates': (_, __, q) => updates.check({ force: q.get('force') === '1' }),
      'POST /api/about/update': (_, __, ___, { ip }) => updates.requestUpdate({ ip }),
    } : {}),

    // Light & device: v0.1 routes act on the default unit, /api/devices/:deviceId/... on the named one.
    ...lightRoutes('/api', () => hub.defaultUnit),
    ...lightRoutes('/api/devices/:deviceId', (p) => hub.unit(p.deviceId)),
    'PUT /api/settings': (_, b) => hub.applySettings(b),

    // Devices, groups, ad-hoc actions
    'GET /api/devices': () => [...hub.units.values()].map((u) => hub.snapshotUnit(u)),
    'POST /api/devices': (_, b) => hub.addUnit(b),
    'GET /api/devices/:deviceId': (p) => hub.snapshotUnit(hub.unit(p.deviceId)),
    'PUT /api/devices/:deviceId': (p, b) => hub.updateUnit(p.deviceId, b),
    'DELETE /api/devices/:deviceId': (p) => hub.removeUnit(p.deviceId),
    'GET /api/groups': () => store.data.groups,
    'POST /api/groups': (_, b) => hub.saveGroup(b),
    'PUT /api/groups/:id': (p, b) => hub.saveGroup({ ...b, id: p.id }),
    'DELETE /api/groups/:id': (p) => hub.removeGroup(p.id),
    'POST /api/actions': async (_, b) => {
      if (!Array.isArray(b.actions)) throw new HttpError(400, 'actions required');
      if (b.actions.length > 50) throw new HttpError(400, 'at most 50 actions');
      for (const a of b.actions) {
        if (!a || typeof a !== 'object' || typeof a.type !== 'string') throw new HttpError(400, 'each action needs a type');
        hub.resolve(undefined, a.staggerMs); // validates staggerMs (400)
      }
      await hub.runActions(b.actions);
    },

    // Music Assistant
    'GET /api/ma/status': () => hub.ma.snapshot(),
    'PUT /api/ma/settings': (_, b) => hub.ma.applySettings(b),
    'POST /api/ma/test': (_, b) => hub.ma.test(b),
    'POST /api/ma/reconnect': () => hub.ma.reconnect(),
    'PUT /api/ma/mapping/:deviceId': (p, b) => hub.ma.setMapping(p.deviceId, b?.playerId),
    'GET /api/ma/providers': () => music.providers(hub.ma),
    'GET /api/ma/search': (_, __, q, { ip }) => { limit('search', ip); return music.search(hub.ma, q); },
    'GET /api/ma/library/:kind': (p, _, q) => music.library(hub.ma, p.kind, q),
    'GET /api/ma/browse': (_, __, q) => music.browse(hub.ma, q),
    'GET /api/ma/queue': (_, __, q) => {
      const id = hub.unit(q.get('device') ?? hub.defaultUnit.id).id;
      if (hub.effectiveSource(id) !== 'music-assistant') throw new music.MusicError(409, 'The speaker is not on Music Assistant', 'MA_NOT_ACTIVE');
      const { queue, index } = hub.playerFor(id).snapshot();
      return { items: queue, index };
    },
    'POST /api/ma/queue/play': (_, b, __, { ip }) => { limit('queuePlay', ip); return hub.maQueuePlay(music.queuePlayArgs(b)); },
    'POST /api/ma/transport': (_, b) => { const a = music.transportArgs(b); return hub.maTransport(a.action, { seconds: a.seconds, device: a.device }); },
    'POST /api/ma/volume': (_, b) => { const a = music.volumeArgs(b); return hub.maVolume(a.volume, { device: a.device }); },
    'PUT /api/ma/source/:deviceId': (p, b) => hub.setSource(p.deviceId, b?.source),

    // Music
    'POST /api/outputs/discover': () => { hub.refreshDevices().catch(() => {}); },
    'POST /api/outputs/select': (_, b) => hub.selectOutput(b.id),
    'POST /api/outputs/manual': (_, b) => hub.addManualRenderer(String(b.location)),
    'GET /api/library': (_, __, q) => library.list(q.get('q') || ''),
    'POST /api/library/rescan': () => { library.scan().then(() => hub.changed()); hub.changed(); },
    'GET /api/servers/:id/browse': (p, _, q) => hub.browseServer(p.id, q.get('objectId') || '0'),
    'POST /api/player/queue': (_, b) => {
      let items = b.items;
      if (b.library) items = hub.libraryItems(b.ids ? b.ids.map((id) => library.get(id)).filter(Boolean) : library.list(b.q || ''));
      if (!Array.isArray(items)) throw new HttpError(400, 'items required');
      if (b.append) return hub.activePlayer.enqueue(items);
      return hub.activePlayer.setQueue(items, { startIndex: b.startIndex ?? 0, play: b.play !== false });
    },
    'DELETE /api/player/queue/:i': (p) => hub.activePlayer.removeAt(Number(p.i)),
    'POST /api/player/url': (_, b) => hub.playUrl(String(b.url), b.title),
    'POST /api/player/play': (_, b) => (b.index !== undefined ? hub.activePlayer.playIndex(Number(b.index)) : hub.activePlayer.play()),
    'POST /api/player/pause': () => hub.activePlayer.pause(),
    'POST /api/player/toggle': () => hub.activePlayer.toggle(),
    'POST /api/player/stop': () => hub.activePlayer.stop(),
    'POST /api/player/next': () => hub.activePlayer.next(),
    'POST /api/player/prev': () => hub.activePlayer.prev(),
    'POST /api/player/seek': (_, b) => hub.activePlayer.seek(b.seconds),
    'POST /api/player/volume': (_, b) => hub.activePlayer.setVolume(b.volume),
    'POST /api/player/mode': (_, b) => hub.activePlayer.setMode(b.mode),

    // Props, layouts, profiles (S05)
    'GET /api/props': () => hub.listProps(),
    'POST /api/props': (_, b) => hub.createProp(b),
    'GET /api/props/:id': (p) => hub.getProp(p.id),
    'PUT /api/props/:id': (p, b) => hub.updateProp(p.id, b),
    'DELETE /api/props/:id': (p) => hub.removeProp(p.id),
    'POST /api/props/:id/state': (p, b) => hub.setPropState(p.id, b?.state, { ms: b?.ms }),
    'GET /api/layouts': () => hub.listLayouts(),
    'POST /api/layouts': (_, b) => hub.createLayout(b),
    'GET /api/layouts/:id': (p) => hub.getLayout(p.id),
    'PUT /api/layouts/:id': (p, b) => hub.updateLayout(p.id, b),
    'DELETE /api/layouts/:id': (p) => hub.removeLayout(p.id),
    'GET /api/profiles': () => hub.listProfiles(),
    'POST /api/profiles/import': (_, b) => hub.importPlan(b),
    'POST /api/profiles/import/commit': (_, b) => hub.importCommit(b),
    'POST /api/profiles': (_, b) => hub.createProfile(b),
    'GET /api/profiles/:id': (p) => hub.getProfile(p.id),
    'PUT /api/profiles/:id': (p, b) => hub.updateProfile(p.id, b),
    'DELETE /api/profiles/:id': (p) => hub.deleteProfile(p.id),
    'POST /api/profiles/:id/activate': (p) => hub.activateProfile(p.id),
    'GET /api/profiles/:id/export': (p) => hub.exportProfile(p.id),

    // Scenes, schedules, radio
    ...crud('scenes'),
    ...crud('schedules'),
    ...crud('stations'),
    'POST /api/scenes/:id/run': (p) => hub.runScene(p.id),
  };
}

function compile(routes) {
  return Object.entries(routes).map(([key, fn]) => {
    const [method, pattern] = key.split(' ');
    const names = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`);
    return { method, re, names, fn };
  });
}

/**
 * @param {object} [opts]
 * @param {object} [opts.rateLimits] overrides for the search and queuePlay buckets; `null` disables a bucket (tests)
 * @param {object} [opts.updates] options for the Updates instance (tests inject fetch, apiBase, commit)
 */
export async function createServer({ port = 8080, dataDir = './data', musicDir = './music', hubOptions = {}, rateLimits, updates: updateOpts = {} } = {}) {
  const store = new Store(dataDir); // throws StoreError before anything listens; the file is left untouched
  const library = new Library(musicDir);
  const hub = new Hub({ store, library, port, ...hubOptions });
  const limiter = new RateLimiter({ limits: rateLimits });
  const updates = new Updates({ dataDir, ...updateOpts });
  const routes = compile(buildRoutes(hub, limiter, updates));
  const token = process.env.LUMITUNES_TOKEN || process.env.LUMITUNE_TOKEN || '';

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/PROTOCOL.md') {
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        return fs.createReadStream(path.join(PUBLIC, '..', 'docs', 'PROTOCOL.md')).pipe(res);
      }
      if (url.pathname.startsWith('/media/')) return library.serve(url.pathname.slice(7), req, res);
      if (url.pathname.startsWith('/art/')) return library.serveArt(url.pathname.slice(5), res);
      if (url.pathname.startsWith('/api/')) {
        if (token && req.headers.authorization !== `Bearer ${token}` && url.searchParams.get('token') !== token) throw new HttpError(401, 'unauthorized');
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.re.exec(url.pathname);
          if (!m) continue;
          const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
          const body = ['POST', 'PUT'].includes(req.method) ? await readJson(req) : {};
          const result = await r.fn(params, body, url.searchParams, { ip: req.socket.remoteAddress });
          return send(res, 200, result);
        }
        throw new HttpError(404, 'not found');
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (serveStatic(req, res, url.pathname) || serveStatic(req, res, '/'))) return;
      throw new HttpError(404, 'not found');
    } catch (e) {
      const status = e.status || (e instanceof RangeError ? 400 : 500);
      const code = typeof e.code === 'string' && /^((MA|PROP|PROFILE|LAYOUT|PACK|UPDATE|UPDATER)_[A-Z_]+|RATE_LIMITED)$/.test(e.code) ? e.code
        : ({ 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 404: 'NOT_FOUND', 409: 'CONFLICT', 413: 'TOO_LARGE' }[status] ?? (status >= 500 ? 'INTERNAL' : 'BAD_REQUEST'));
      if (!res.headersSent) {
        if (e.retryAfter != null) res.setHeader('Retry-After', String(e.retryAfter));
        send(res, status, Array.isArray(e.refs) ? { error: e.message, code, refs: e.refs } : { error: e.message, code });
      }
    }
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws, req) => {
    const q = new URL(req.url, 'http://x').searchParams;
    if (token && q.get('token') !== token) { ws.close(4001, 'unauthorized'); return; }
    ws.send(JSON.stringify({ type: 'state', state: hub.state() }));
  });
  hub.on('state-changed', ({ state }) => {
    const msg = JSON.stringify({ type: 'state', state });
    for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
  });

  await new Promise((r) => server.listen(port, r));
  hub.httpPort = server.address().port;
  hub.start();
  return {
    hub, updates, server, port: server.address().port,
    async close() {
      hub.dispose(); // also stops hub.ma
      limiter.dispose();
      store.flush();
      for (const c of wss.clients) c.terminate();
      wss.close();
      let timer;
      const force = new Promise((r) => { timer = setTimeout(() => { server.closeAllConnections?.(); r(); }, 3000); timer.unref?.(); });
      await Promise.race([new Promise((r) => { server.close(r); server.closeIdleConnections?.(); }), force]);
      clearTimeout(timer);
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let app;
  try {
    app = await createServer({
      port: Number(process.env.PORT || 8080),
      dataDir: process.env.DATA_DIR || './data',
      musicDir: process.env.MUSIC_DIR || './music',
    });
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    console.error(`Lumitunes: ${e.message}`);
    process.exit(1);
  }
  if (app.hub.store.migratedFrom != null) {
    console.log(`Migrated data from schema ${app.hub.store.migratedFrom} to ${CURRENT_SCHEMA_VERSION}`);
  }
  console.log(`Lumitunes listening on http://0.0.0.0:${app.port} (renderers will fetch media from ${app.hub.baseUrl()})`);
  const shutdown = async () => {
    setTimeout(() => process.exit(0), 3500).unref();
    await app.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
