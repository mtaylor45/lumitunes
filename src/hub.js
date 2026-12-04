import os from 'node:os';
import { EventEmitter } from 'node:events';
import { PcmStreamer } from './device/pcm.js';
import { DEVICE_TIMER_HOURS, EFFECT_COUNT, RELAY_COUNT } from './device/commands.js';
import { discover, describe } from './upnp/ssdp.js';
import { browse } from './upnp/soap.js';
import { parseDidl } from './upnp/didl.js';
import { Player } from './player.js';
import { Store, DEVICE_ID_RE, deviceDefaults } from './store.js';
import { Unit, resolveTargets, fanOut, RegistryError, UnknownDeviceError } from './units.js';
import { EVENTS } from './events.js';
import { MaService, MaRequestError } from './ma/service.js';
import { WIRE, MA_URI_RE } from './ma/protocol.js';

export { MA_URI_RE };
import { ApiError } from './api-error.js';
import { ID_RE, PropGate, validateProp, propState, resolveToggle, uniqueSlug } from './props.js';
import { validateLayout, validateProfile, profileSummary, propRefs, exportPack, planImport, buildImport } from './profiles.js';

const EVENT_NAMES = new Set(Object.values(EVENTS));
const MA_TRANSPORT = new Set(['play', 'pause', 'toggle', 'stop', 'next', 'prev', 'seek']);
const PROP_STATES = ['on', 'off', 'toggle', 'pulse'];
const QUEUE_OPTION = { now: 'replace', next: 'next', add: 'add' };

/** Everything the API needs: device, light state, music, scenes and schedules. */
export class Hub extends EventEmitter {
  constructor({ store, library, port, gapMs }) {
    super();
    this.store = store;
    this.library = library;
    this.httpPort = port;
    this.gapMs = gapMs;
    this.disposed = false;
    this.fanoutTimers = new Set();
    this.reportedErrors = new WeakSet(); // a bind failure arrives as both a socket 'error' and a send rejection
    this.units = new Map(); // LiteTunes light controllers by id, in store order
    for (const cfg of store.data.devices) this.#attach(new Unit(cfg, { gapMs }));
    const d = this.defaultUnit.config;
    this.pcm = new PcmStreamer(this.defaultUnit.client, { tcpPort: d.tcpPort });
    // Without a listener, a non-zero ffmpeg exit would throw ERR_UNHANDLED_ERROR.
    this.pcm.on('error', (code) => this.publish(EVENTS.DEVICE_ERROR, { source: 'pcm', message: `ffmpeg exited with code ${code}`, code, deviceId: this.defaultUnit.id }));
    this.devices = new Map(); // UPnP devices by id
    this.discovering = false;
    this.player = new Player({ resolveTrack: (t) => this.resolveTrack(t), pcm: this.pcm });
    this.player.on('track-changed', (p) => this.publish(EVENTS.TRACK_CHANGED, { ...p, source: 'lumitunes', deviceId: this.defaultUnit.id }));
    this.player.on('change', () => this.changed());
    this.sleepTimer = null;
    this.firedKeys = new Set();
    this.propGate = new PropGate();
    this.propTimers = new Set(); // pulse holds: { handle, resolve }
    this.scheduleTimer = setInterval(() => this.tickSchedules(), 15000);
    this.discoveryTimer = null;
    this.pending = null;
    this.ma = new MaService({ store, hub: this });
    this.ma.on('ma-player', (p) => {
      p.on('track-changed', (e) => this.publish(EVENTS.TRACK_CHANGED, e));
      p.on('change', () => this.changed());
    });
    this.applyOwnership();
  }

  // ---------------------------------------------------------------- ownership (S04 design section 1)
  #sourceLock = Promise.resolve();

  /** Run `fn` after every earlier source switch / ownership change has finished. */
  #locked(fn) {
    const p = this.#sourceLock.then(fn, fn);
    this.#sourceLock = p.then(() => {}, () => {});
    return p;
  }

  /** `music-assistant` only when chosen AND Music Assistant is on AND the unit has a mapped player; else `lumitunes`. */
  effectiveSource(deviceId) {
    const cfg = this.store.data.ma;
    return cfg.sources[deviceId] === 'music-assistant' && cfg.enabled && this.ma.playerId(deviceId) ? 'music-assistant' : 'lumitunes';
  }

  /**
   * Re-evaluate who owns the default unit's speaker: the Lumitunes Player is passive exactly while Music Assistant is
   * effective there. Passive is set synchronously (so no new Lumitunes command can start); the one owed Stop
   * (Player.stopOwed) is sent later, under the lock, after any in-flight playIndex settles. Never rejects.
   */
  applyOwnership() {
    this.changed();
    if (this.effectiveSource(this.defaultUnit.id) === 'music-assistant') this.player.setPassive(true);
    return this.#locked(() => this.#ownership()).catch((e) => console.error('[ownership]', e?.message ?? e));
  }

  async #ownership() {
    if (this.disposed) return;
    if (this.effectiveSource(this.defaultUnit.id) === 'music-assistant') {
      this.ma.maPlayer(this.defaultUnit.id);
      await this.player.releaseRenderer(); // sends the one Stop only if Player.stopOwed; a no-op otherwise
    } else if (this.player.passive) this.player.setPassive(false);
    this.changed();
  }

  get activePlayer() { return this.playerFor(this.defaultUnit.id); }

  /** The player that drives `deviceId`'s speaker: its MaPlayer while Music Assistant is effective there, else the Lumitunes Player. */
  playerFor(deviceId) {
    this.unit(deviceId);
    return this.effectiveSource(deviceId) === 'music-assistant' ? this.ma.maPlayer(deviceId) : this.player;
  }

  /**
   * Switch a unit between Lumitunes and Music Assistant. Serialised; the side that stops does so first.
   * @returns {Promise<{source:string, warnings:string[]}>}
   */
  setSource(deviceId, source) {
    if (source !== 'lumitunes' && source !== 'music-assistant') return Promise.reject(new MaRequestError(400, 'MA_BAD_SOURCE', 'source must be "lumitunes" or "music-assistant"'));
    try { this.unit(deviceId); } catch (e) { return Promise.reject(e); }
    return this.#locked(() => this.#switchSource(deviceId, source));
  }

  async #switchSource(deviceId, source) {
    const cfg = this.store.data.ma;
    const warnings = [];
    const isDefault = deviceId === this.defaultUnit.id;
    if (source === 'music-assistant') {
      if (this.effectiveSource(deviceId) === 'music-assistant') return { source, warnings };
      if (!this.ma.connected) throw new MaRequestError(409, 'MA_NOT_CONNECTED', 'Music Assistant is not connected');
      if (!this.ma.playerId(deviceId)) throw new MaRequestError(409, 'MA_NOT_MAPPED', 'This speaker is not linked to a Music Assistant player');
      if (isDefault) await this.player.releaseRenderer(); // the one Stop; then passive
      cfg.sources[deviceId] = 'music-assistant';
      const mp = this.ma.maPlayer(deviceId);
      this.store.save();
      let t; // show what Music Assistant already has before anything else is sent, but never wait long
      await Promise.race([mp.initialSync, new Promise((r) => { t = setTimeout(r, 3000); })]);
      clearTimeout(t);
    } else {
      if (this.effectiveSource(deviceId) === 'music-assistant') {
        const mp = this.ma.maPlayer(deviceId);
        mp.cancelRamp(); // a fade or volumeRamp on Music Assistant must not keep fighting the new owner
        try { await mp.stop({ timeoutMs: 3000 }); } catch { warnings.push('MA_STOP_FAILED'); } // never strand the user
      }
      cfg.sources[deviceId] = 'lumitunes';
      this.store.save();
    }
    await this.#ownership();
    this.changed();
    return { source, warnings };
  }

  // ---------------------------------------------------------------- Music Assistant commands (routes and scene actions)
  /** Put the unit on Music Assistant if it is not already (Lumitunes stops first). */
  async #ensureMa(deviceId) {
    if (this.effectiveSource(deviceId) !== 'music-assistant') await this.setSource(deviceId, 'music-assistant');
  }

  /** `mode`: now | next | add. Switches the unit to Music Assistant first. */
  async maQueuePlay({ uri, mode = 'now', radio = false, device } = {}) {
    const option = QUEUE_OPTION[mode];
    if (!option) throw new RegistryError(400, 'mode must be now, next or add');
    const unit = this.#unitFor(device);
    await this.#ensureMa(unit.id);
    await this.ma.request(WIRE.PLAY_MEDIA, { queue_id: this.ma.queueId(unit.id), media: uri, option, radio_mode: radio === true });
  }

  /** Transport on the unit's Music Assistant player, without switching the source. */
  async maTransport(action, { seconds, device } = {}) {
    if (!MA_TRANSPORT.has(action)) throw new RegistryError(400, `Unknown transport action: ${action}`);
    const p = this.ma.maPlayer(this.#unitFor(device).id);
    if (action === 'seek') return p.seek(seconds);
    return p[action === 'prev' ? 'prev' : action]();
  }

  async maVolume(value, { device } = {}) { return this.ma.maPlayer(this.#unitFor(device).id).setVolume(value); }

  /** A run-time Music Assistant failure inside a scene: note it, publish it, carry on. */
  async #maSoft(deviceId, fn) {
    try { await fn(); } catch (e) {
      const message = e?.message ?? String(e);
      try { this.ma.maPlayer(deviceId).setNote(message); } catch { /* unit vanished */ }
      this.publish(EVENTS.DEVICE_ERROR, { source: 'ma', message, code: e?.code, deviceId });
    }
  }

  /** pause / stop / volume steps: on the active player; a Lumitunes failure is ignored (as before), a Music Assistant one is reported. */
  async #activeStep(fn) {
    const p = this.activePlayer;
    if (p === this.player) await fn(p).catch(() => {});
    else await this.#maSoft(p.deviceId, () => fn(p));
  }

  #attach(unit) {
    unit.client.on('error', (e) => { unit.lastError = e.message; this.changed(); this.#reportUdpError(e, undefined, unit.id); });
    unit.on('send-error', (e, payload) => this.#reportUdpError(e, payload, unit.id));
    unit.on('change', () => this.changed());
    this.units.set(unit.id, unit);
  }

  get defaultUnit() { return this.units.get(this.store.data.defaultDevice) ?? this.units.values().next().value; }
  get client() { return this.defaultUnit.client; }
  get light() { return this.defaultUnit.light; }
  get lastDeviceError() { return this.defaultUnit.lastError; }

  unit(id) {
    const u = this.units.get(id);
    if (!u) throw new UnknownDeviceError(id);
    return u;
  }

  #unitFor(device) { return device === undefined || device === null || device === '' ? this.defaultUnit : this.unit(device); }

  resolve(device, staggerMs) {
    if (staggerMs !== undefined && staggerMs !== null && (!Number.isInteger(staggerMs) || staggerMs < 0 || staggerMs > 5000)) {
      throw new RegistryError(400, 'staggerMs must be an integer from 0 to 5000');
    }
    return resolveTargets(device, { units: this.units, groups: this.store.data.groups, defaultId: this.defaultUnit.id, staggerMs });
  }

  async start() {
    this.ma.start();
    this.library.scan().then(() => this.changed());
    await this.refreshDevices().catch(() => {});
    if (this.disposed) return;
    this.discoveryTimer = setInterval(() => this.refreshDevices().catch(() => {}), 5 * 60 * 1000);
    this.discoveryTimer.unref?.();
  }

  /**
   * The only way to emit a bus event (see src/events.js). Listener failures are logged, never thrown,
   * so a bad subscriber cannot fail the caller.
   */
  publish(type, payload) {
    if (!EVENT_NAMES.has(type)) throw new TypeError(`Unknown bus event: ${type}`);
    if (payload === undefined || payload === null) payload = {};
    else if (typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError(`Bus event payload must be an object, got ${Array.isArray(payload) ? 'array' : typeof payload}`);
    const event = payload.at === undefined ? { ...payload, at: Date.now() } : payload;
    for (const listener of this.rawListeners(type)) {
      try {
        const r = listener.call(this, event);
        if (r && typeof r.then === 'function') r.then(undefined, (err) => console.error('[bus]', type, err));
      } catch (err) {
        console.error('[bus]', type, err);
      }
    }
  }

  #reportUdpError(e, command, deviceId) {
    if (e && typeof e === 'object') {
      if (this.reportedErrors.has(e)) return;
      this.reportedErrors.add(e);
    }
    const payload = { source: 'udp', message: e?.message ?? String(e), code: e?.code, deviceId };
    if (command !== undefined) payload.command = command;
    this.publish(EVENTS.DEVICE_ERROR, payload);
  }

  changed() {
    if (this.disposed || this.pending) return;
    this.pending = setTimeout(() => { this.pending = null; this.publish(EVENTS.STATE_CHANGED, { state: this.state() }); }, 30);
  }

  snapshotUnit(u) { return { ...u.snapshot(), default: u.id === this.defaultUnit.id, source: this.effectiveSource(u.id) }; }

  state() {
    const s = this.store.data;
    const du = this.defaultUnit;
    const c = du.config;
    return {
      device: { name: c.name, host: c.host, port: c.port, localPort: c.localPort, tcpPort: c.tcpPort },
      light: du.light,
      effects: c.effects,
      relays: c.relays.map((r) => ({ ...r, on: du.light.relays[r.ch - 1] })),
      showGpio: s.showGpio,
      player: this.activePlayer.snapshot(),
      outputs: this.outputs(),
      servers: [...this.devices.values()].filter((d) => d.kind === 'server').map(({ id, name }) => ({ id, name })),
      discovering: this.discovering,
      stations: s.stations,
      scenes: s.scenes,
      schedules: s.schedules,
      sleepTimer: this.sleepTimer && { endsAt: this.sleepTimer.endsAt, minutes: this.sleepTimer.minutes },
      library: { count: this.library.tracks.size, scanning: this.library.scanning, scannedAt: this.library.scannedAt },
      traffic: du.client.log.slice(-25),
      settings: { publicBaseUrl: s.publicBaseUrl, output: s.output, baseUrl: this.baseUrl() },
      devices: [...this.units.values()].map((u) => this.snapshotUnit(u)),
      defaultDevice: du.id,
      groups: s.groups,
      ma: this.ma.snapshot(),
      activeProfile: s.activeProfile,
      profiles: s.profiles.map((p) => profileSummary(p, s.activeProfile)),
      props: this.listProps(),
      layouts: s.layouts,
      theme: this.#activeProfile().theme,
      playlists: this.#activeProfile().playlists,
    };
  }

  #activeProfile() {
    const d = this.store.data;
    return d.profiles.find((p) => p.id === d.activeProfile) ?? d.profiles[0];
  }

  // ---------------------------------------------------------------- device
  send(payload, { device } = {}) { return this.#unitFor(device).send(payload); }
  setPower(on, { device } = {}) { return this.#unitFor(device).setPower(on); }
  setEffect(n, { device } = {}) { return this.#unitFor(device).setEffect(n); }
  setRelay(ch, on, { device } = {}) { return this.#unitFor(device).setRelay(ch, on); }
  setGpio(pin, value, { device } = {}) { return this.#unitFor(device).setGpio(pin, value); }

  /**
   * Sleep timer: uses the device's own timer for 1/2/4/8/12 h, plus one server timer for any duration.
   * `device`/`staggerMs` pick the target units (default: the default unit).
   */
  async setSleepTimer(minutes, { fadeMusic = true, device, staggerMs } = {}) {
    this.clearSleepTimer();
    if (!minutes) { this.changed(); return; }
    const targets = this.resolve(device, staggerMs);
    const hours = minutes / 60;
    if (DEVICE_TIMER_HOURS.includes(hours)) await fanOut(targets, (u) => u.setTimerHours(hours), { timers: this.fanoutTimers });
    const endsAt = Date.now() + minutes * 60000;
    const fadeMs = Math.min(5 * 60000, minutes * 60000 / 3);
    const fadeT = fadeMusic && this.activePlayer.status === 'playing'
      ? setTimeout(() => {
        // The speaker that is audible at fire time (activePlayer is resolved now, not at arm time). Fade only if it plays.
        const p = this.activePlayer;
        if (p.status !== 'playing') return;
        p.rampVolume(Math.min(5, p.volume), fadeMs);
      }, minutes * 60000 - fadeMs) : null;
    const t = setTimeout(async () => {
      this.sleepTimer = null;
      await this.activePlayer.stop().catch(() => {});
      await fanOut(targets, (u) => u.setPower(false), { timers: this.fanoutTimers }).catch(() => {});
    }, minutes * 60000);
    this.sleepTimer = { endsAt, minutes, t, fadeT, targets: targets.map((x) => x.unit.id) };
    for (const { unit } of targets) unit.light.timer = { endsAt };
    this.changed();
  }

  clearSleepTimer() {
    if (this.sleepTimer) { clearTimeout(this.sleepTimer.t); clearTimeout(this.sleepTimer.fadeT); }
    this.sleepTimer = null;
    for (const u of this.units.values()) u.light.timer = null;
  }

  // ---------------------------------------------------------------- units and groups
  #checkPort(v, name, { min = 0 } = {}) {
    const n = Number(v);
    if (v === '' || v === null || !Number.isInteger(n) || n < min || n > 65535) throw new RegistryError(400, `${name} must be an integer from ${min} to 65535`);
    return n;
  }

  #cleanUnitFields(src, base) {
    const out = {};
    if (src.name !== undefined || !base) {
      if (typeof src.name !== 'string' || !src.name.trim()) throw new RegistryError(400, 'name required');
      out.name = src.name.trim().slice(0, 40);
    }
    if (src.host !== undefined || !base) {
      if (typeof src.host !== 'string' || !src.host.trim()) throw new RegistryError(400, 'host required');
      out.host = src.host.trim();
    }
    if (src.port !== undefined) out.port = this.#checkPort(src.port, 'port', { min: 1 });
    if (src.localPort !== undefined) out.localPort = this.#checkPort(src.localPort, 'localPort');
    if (src.tcpPort !== undefined) out.tcpPort = this.#checkPort(src.tcpPort, 'tcpPort', { min: 1 });
    return out;
  }

  #checkSockets(cfg, selfId) {
    for (const u of this.units.values()) {
      if (u.id === selfId) continue;
      if (u.config.host === cfg.host && Number(u.config.port) === Number(cfg.port)) throw new RegistryError(409, `${cfg.host}:${cfg.port} is already used by device ${u.id}`);
      if (Number(cfg.localPort) !== 0 && Number(u.config.localPort) === Number(cfg.localPort)) throw new RegistryError(409, `Local port ${cfg.localPort} is already used by device ${u.id}`);
    }
  }

  #idTaken(id) { return id === '*' || this.units.has(id) || this.store.data.groups.some((g) => g.id === id); }

  #slug(name) {
    const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || 'device';
    let id = base;
    for (let i = 2; this.#idTaken(id); i++) { const suffix = `-${i}`; id = base.slice(0, 32 - suffix.length) + suffix; }
    return id;
  }

  addUnit(cfg = {}) {
    if (this.units.size >= 16) throw new RegistryError(409, 'At most 16 devices');
    const fields = this.#cleanUnitFields(cfg, null);
    let id;
    if (cfg.id !== undefined) {
      id = cfg.id;
      if (typeof id !== 'string' || !DEVICE_ID_RE.test(id)) throw new RegistryError(400, 'invalid device id');
      if (this.#idTaken(id)) throw new RegistryError(409, `id ${id} is already in use`);
    } else id = this.#slug(fields.name);
    const config = { ...deviceDefaults(id), id, localPort: 0, ...fields };
    this.#checkSockets(config, null);
    this.store.data.devices.push(config);
    const unit = new Unit(config, { gapMs: this.gapMs });
    this.#attach(unit);
    this.store.save();
    this.changed();
    return this.snapshotUnit(unit);
  }

  updateUnit(id, patch = {}) {
    const unit = this.unit(id);
    const fields = this.#cleanUnitFields(patch, unit.config);
    this.#checkSockets({ ...unit.config, ...fields }, id);
    unit.reconfigure(fields);
    if (unit.id === this.defaultUnit.id) this.pcm.tcpPort = Number(unit.config.tcpPort);
    this.store.save();
    this.changed();
    return this.snapshotUnit(unit);
  }

  /** Validate everything, then apply: a bad field leaves the settings untouched. */
  async applySettings(b = {}) {
    const target = b.defaultDevice !== undefined ? this.unit(String(b.defaultDevice)) : this.defaultUnit;
    let fields = null;
    if (b.device) {
      const p = { ...b.device };
      if (typeof p.name === 'string' && !p.name.trim()) delete p.name;
      fields = this.#cleanUnitFields(p, target.config);
      this.#checkSockets({ ...target.config, ...fields }, target.id);
    }
    if (b.publicBaseUrl !== undefined && (typeof b.publicBaseUrl !== 'string' || b.publicBaseUrl.length > 500)) {
      throw new RegistryError(400, 'publicBaseUrl must be a string of at most 500 characters');
    }
    if (b.defaultDevice !== undefined) await this.setDefaultUnit(target.id);
    if (fields) this.updateUnit(target.id, fields);
    if (b.publicBaseUrl !== undefined) this.store.data.publicBaseUrl = b.publicBaseUrl;
    if (b.showGpio !== undefined) this.store.data.showGpio = !!b.showGpio;
    this.store.save();
    this.changed();
    return this.state().settings;
  }

  reconfigureDevice(patch) {
    // v0.1 PUT /api/settings posted name: '' when the field was cleared; keep the current name, not a 400.
    const p = { ...patch };
    if (typeof p.name === 'string' && !p.name.trim()) delete p.name;
    return this.updateUnit(this.defaultUnit.id, p);
  }

  removeUnit(id) {
    const unit = this.unit(id);
    if (id === this.defaultUnit.id) throw new RegistryError(409, 'The default device cannot be removed; make another device the default first');
    const bound = this.store.data.props.filter((p) => p.output?.device === id).map((p) => p.id);
    if (bound.length) throw new ApiError(409, 'PROP_BOUND', `Device ${id} is used by prop${bound.length > 1 ? 's' : ''}: ${bound.join(', ')}`);
    const list = this.store.data.devices;
    list.splice(list.indexOf(unit.config), 1);
    this.units.delete(id);
    for (const g of this.store.data.groups) g.members = g.members.filter((m) => m.device !== id);
    if (this.sleepTimer) this.sleepTimer.targets = this.sleepTimer.targets.filter((x) => x !== id);
    unit.dispose();
    this.ma.dropDevice(id);
    this.store.save();
    this.applyOwnership();
    this.changed();
  }

  async setDefaultUnit(id) {
    const unit = this.unit(id);
    if (this.player.output?.kind === 'pcm') await this.player.stop().catch(() => {});
    this.store.data.defaultDevice = id;
    this.pcm.client = unit.client;
    this.pcm.tcpPort = Number(unit.config.tcpPort);
    this.store.save();
    await this.applyOwnership();
    this.changed();
  }

  saveGroup(g = {}) {
    if (typeof g.name !== 'string' || !g.name.trim()) throw new RegistryError(400, 'name required');
    if (!Array.isArray(g.members)) throw new RegistryError(400, 'members required');
    const groups = this.store.data.groups;
    const existing = g.id !== undefined ? groups.find((x) => x.id === g.id) : undefined;
    let id = g.id;
    if (id === undefined) id = this.#slug(g.name);
    else if (typeof id !== 'string' || !DEVICE_ID_RE.test(id)) throw new RegistryError(400, 'invalid group id');
    else if (!existing && this.#idTaken(id)) throw new RegistryError(409, `id ${id} is already in use`);
    else if (this.units.has(id)) throw new RegistryError(409, `id ${id} is already in use`);
    const seen = new Set();
    const members = g.members.map((m) => {
      if (!m || typeof m.device !== 'string' || !this.units.has(m.device)) throw new RegistryError(400, `Unknown group member: ${m?.device}`);
      if (seen.has(m.device)) throw new RegistryError(400, `Duplicate group member: ${m.device}`);
      seen.add(m.device);
      const offsetMs = m.offsetMs === undefined ? 0 : m.offsetMs;
      if (!Number.isInteger(offsetMs) || offsetMs < 0 || offsetMs > 10000) throw new RegistryError(400, 'offsetMs must be an integer from 0 to 10000');
      return { device: m.device, offsetMs };
    });
    const group = { id, name: g.name.trim().slice(0, 40), members };
    if (existing) groups[groups.indexOf(existing)] = group; else groups.push(group);
    this.store.save();
    this.changed();
    return group;
  }

  removeGroup(id) {
    const groups = this.store.data.groups;
    const i = groups.findIndex((g) => g.id === id);
    if (i < 0) throw new RegistryError(404, `Unknown group: ${id}`);
    groups.splice(i, 1);
    this.store.save();
    this.changed();
  }

  // ---------------------------------------------------------------- music
  baseUrl() {
    if (this.store.data.publicBaseUrl) return this.store.data.publicBaseUrl.replace(/\/$/, '');
    // Pick the LAN address on the same subnet as the speaker if possible.
    const target = this.defaultUnit.config.host.split('.').slice(0, 3).join('.');
    const addrs = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal);
    const best = addrs.find((a) => a.address.startsWith(target)) || addrs[0];
    return `http://${best?.address || '127.0.0.1'}:${this.httpPort}`;
  }

  resolveTrack(item) {
    if (item.source === 'library') {
      const t = this.library.get(item.id);
      if (!t) throw new Error('Track no longer in library');
      const base = this.baseUrl();
      return { ...item, file: t.file, sampleRate: t.sampleRate, mime: t.mime, url: `${base}/media/${t.id}`, art: t.hasArt ? `${base}/art/${t.id}` : undefined };
    }
    return item;
  }

  libraryItems(tracks) {
    return tracks.map((t) => ({ source: 'library', id: t.id, title: t.title, artist: t.artist, album: t.album, duration: t.duration, art: t.hasArt ? `/art/${t.id}` : null }));
  }

  outputs() {
    const list = [...this.devices.values()].filter((d) => d.kind === 'renderer').map(({ id, name, model, manufacturer }) => ({ id, name, model, manufacturer, kind: 'dlna' }));
    list.push({ id: 'pcm', name: 'Direct stream (experimental)', kind: 'pcm' });
    return list;
  }

  async refreshDevices() {
    this.discovering = true;
    this.changed();
    try {
      const found = await discover();
      const manual = this.store.data.output.location;
      if (manual) found.push(await describe(manual).catch(() => null));
      for (const d of found.filter(Boolean)) this.devices.set(d.id, d);
      await this.autoSelectOutput();
      this.ma.remap();
    } finally {
      this.discovering = false;
      this.changed();
    }
  }

  async autoSelectOutput() {
    if (this.player.output) return;
    const pref = this.store.data.output;
    if (pref.kind === 'pcm') { await this.player.setOutput('pcm'); return this.applyOwnership(); }
    const renderers = [...this.devices.values()].filter((d) => d.kind === 'renderer');
    const preferred = renderers.find((r) => r.id === pref.id)
      || renderers.find((r) => r.location === pref.location)
      // Prefer a renderer living at the LiteTunes address, like the original app's "first renderer".
      || renderers.find((r) => new URL(r.location).hostname === this.defaultUnit.config.host)
      || renderers[0];
    if (preferred) await this.player.setOutput(preferred);
    await this.applyOwnership();
  }

  async selectOutput(id) {
    if (id === 'pcm') {
      if (this.effectiveSource(this.defaultUnit.id) === 'music-assistant') throw new MaRequestError(409, 'MA_SOURCE_ACTIVE', 'The speaker is on Music Assistant');
      await this.player.setOutput('pcm');
      this.store.data.output = { ...this.store.data.output, kind: 'pcm' };
    } else {
      const d = this.devices.get(id);
      if (!d) throw new Error('Unknown speaker');
      await this.player.setOutput(d);
      this.store.data.output = { ...this.store.data.output, kind: 'dlna', id };
    }
    this.store.save();
    await this.applyOwnership();
  }

  async addManualRenderer(location) {
    const d = await describe(location);
    this.devices.set(d.id, d);
    this.ma.remap();
    if (d.kind === 'renderer') {
      this.store.data.output = { kind: 'dlna', id: d.id, location };
      this.store.save();
      await this.player.setOutput(d);
    }
    await this.applyOwnership();
    this.changed();
    return d;
  }

  async browseServer(id, objectId = '0') {
    const d = this.devices.get(id);
    if (!d) throw new Error('Unknown media server');
    const { result } = await browse(d, objectId);
    const { containers, items } = parseDidl(result);
    return { containers, items: items.map((i) => ({ ...i, source: 'dlna' })) };
  }

  playUrl(url, title) {
    return this.player.setQueue([{ source: 'url', id: url, url, title: title || url, artist: 'Stream', mime: 'audio/mpeg' }]);
  }

  // ---------------------------------------------------------------- scenes & schedules
  static ACTION_TYPES = new Set(['power', 'effect', 'relay', 'relaysAll', 'sleep', 'volume', 'volumeRamp', 'play', 'pause', 'stop', 'scene', 'wait', 'maPlay', 'maTransport', 'maVolume', 'prop']);
  static MAX_SCENE_DEPTH = 8;
  static MAX_SCENE_STEPS = 1000;

  #checkStagger(v) {
    if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 0 || v > 5000)) throw new RegistryError(400, 'staggerMs must be an integer from 0 to 5000');
  }

  /** Shape of one action (no device lookups). Throws RegistryError(400). */
  #checkActionShape(a) {
    if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.type !== 'string') throw new RegistryError(400, 'each action needs a type');
    if (!Hub.ACTION_TYPES.has(a.type)) throw new RegistryError(400, `Unknown action type: ${a.type}`);
    const num = (v, name) => {
      if (v === undefined || v === null || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v))) throw new RegistryError(400, `${a.type}: ${name} must be a number`);
    };
    const int = (v, name, min, max) => {
      const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v);
      if (v === null || typeof v === 'boolean' || !Number.isInteger(n) || n < min || n > max) throw new RegistryError(400, `${a.type}: ${name} must be an integer from ${min} to ${max}`);
    };
    if (a.type === 'prop') {
      if (a.role !== undefined) throw new RegistryError(400, 'prop: role is only valid in packs; use prop with a prop id');
      if (a.on !== undefined) throw new RegistryError(400, 'prop: use state (on, off, toggle or pulse), not on');
    }
    if (a.on !== undefined && typeof a.on !== 'boolean') throw new RegistryError(400, `${a.type}: on must be true or false`);
    this.#checkStagger(a.staggerMs);
    switch (a.type) {
      case 'effect': int(a.n, 'n', 1, EFFECT_COUNT); break;
      case 'relay': int(a.ch, 'ch', 1, RELAY_COUNT); break;
      case 'sleep': num(a.minutes, 'minutes'); break;
      case 'wait': num(a.seconds, 'seconds'); break;
      case 'volume': num(a.value, 'value'); break;
      case 'volumeRamp': num(a.to, 'to'); num(a.minutes, 'minutes'); break;
      case 'prop':
        if (typeof a.prop !== 'string' || !ID_RE.test(a.prop)) throw new RegistryError(400, 'prop: prop must be a prop id');
        if (!PROP_STATES.includes(a.state)) throw new RegistryError(400, `prop: state must be one of ${PROP_STATES.join(', ')}`);
        if (a.ms !== undefined && (a.state !== 'pulse' || typeof a.ms !== 'number' || !Number.isInteger(a.ms) || a.ms < 50 || a.ms > 60000)) {
          throw new RegistryError(400, a.state === 'pulse' ? 'prop: ms must be an integer from 50 to 60000' : 'prop: ms is only for pulse');
        }
        break;
      case 'scene': if (typeof a.id !== 'string') throw new RegistryError(400, 'scene: id required'); break;
      case 'play': if (a.takeOver !== undefined && typeof a.takeOver !== 'boolean') throw new RegistryError(400, 'play: takeOver must be true or false'); break;
      case 'maPlay':
        if (typeof a.uri !== 'string' || a.uri.length < 1 || a.uri.length > 1000 || !MA_URI_RE.test(a.uri)) throw new RegistryError(400, 'maPlay: uri must be a Music Assistant uri like spotify://track/id (at most 1000 characters)');
        for (const k of ['enqueue', 'radioMode']) if (a[k] !== undefined && typeof a[k] !== 'boolean') throw new RegistryError(400, `maPlay: ${k} must be true or false`);
        break;
      case 'maTransport':
        if (!MA_TRANSPORT.has(a.action)) throw new RegistryError(400, `maTransport: action must be one of ${[...MA_TRANSPORT].join(', ')}`);
        if (a.action === 'seek') {
          if (typeof a.seconds !== 'number' || !Number.isFinite(a.seconds) || a.seconds < 0 || a.seconds > 86400) throw new RegistryError(400, 'maTransport: seconds must be a number from 0 to 86400');
        } else if (a.seconds !== undefined) throw new RegistryError(400, 'maTransport: seconds is only for seek');
        break;
      case 'maVolume':
        if (typeof a.value !== 'number' || !Number.isFinite(a.value) || a.value < 0 || a.value > 100) throw new RegistryError(400, 'maVolume: value must be a number from 0 to 100');
        break;
      default:
    }
  }

  /** Save-time check: a list of at most 50 well-formed actions. Unit existence is not checked. */
  #checkActionList(actions) {
    if (actions === undefined) return;
    if (!Array.isArray(actions)) throw new RegistryError(400, 'actions must be a list');
    if (actions.length > 50) throw new RegistryError(400, 'at most 50 actions');
    for (const a of actions) this.#checkActionShape(a);
  }

  /** Who a step targets: unit/group fan-out targets, a unit for the Music Assistant steps (404 if unknown), else null. */
  #planFor(a) {
    if (['power', 'effect', 'relay', 'relaysAll', 'sleep'].includes(a.type)) return this.resolve(a.device, a.staggerMs);
    if (a.type === 'prop') return this.#propTarget(a.prop);
    if (a.type === 'maPlay' || a.type === 'maTransport' || a.type === 'maVolume') return this.#unitFor(a.device);
    return null;
  }

  /**
   * Run-time check: shapes, unit/group existence, nested scenes (skipping any already on the stack), and a total
   * budget of Hub.MAX_SCENE_STEPS visited steps across all nesting. Returns the target plan.
   */
  #validateActions(actions, stack = [], budget = { steps: 0 }, scenes = this.store.data.scenes) {
    this.#checkActionList(actions);
    return actions.map((a) => {
      if (++budget.steps > Hub.MAX_SCENE_STEPS) throw new RegistryError(400, `Scene expands to more than ${Hub.MAX_SCENE_STEPS} steps`);
      const plan = this.#planFor(a);
      if (a.type === 'scene' && !stack.includes(a.id)) {
        const sc = scenes.find((x) => x.id === a.id);
        if (sc) {
          if (stack.length >= Hub.MAX_SCENE_DEPTH) throw new RegistryError(400, `Scenes are nested more than ${Hub.MAX_SCENE_DEPTH} deep`);
          this.#validateActions(sc.actions, [...stack, a.id], budget, scenes);
        }
      }
      return plan;
    });
  }

  /** `stack` holds the ids of the scenes currently running in this call chain; a scene already on it is skipped. */
  async runActions(actions = [], { stack = [], validated = false, scenes } = {}) {
    // The scene list is captured once, so one run keeps one profile even if activate lands mid-run.
    scenes ??= this.store.data.scenes;
    // Validate everything first: nothing is sent when any step (or nested step) is bad. A nested run was validated with its parent.
    const plan = validated ? actions.map((a) => this.#planFor(a)) : this.#validateActions(actions, stack, { steps: 0 }, scenes);
    const fan = (targets, fn) => fanOut(targets, fn, { timers: this.fanoutTimers });
    for (const [i, a] of actions.entries()) {
      const targets = plan[i];
      switch (a.type) {
        case 'power': await fan(targets, (u) => u.setPower(a.on)); break;
        case 'effect': await fan(targets, (u) => u.setEffect(Number(a.n))); break;
        case 'relay': await fan(targets, (u) => u.setRelay(Number(a.ch), a.on)); break;
        case 'relaysAll':
          await fan(targets, async (u) => { for (const r of u.config.relays.filter((x) => x.enabled)) await u.setRelay(r.ch, a.on); });
          break;
        case 'sleep': await this.setSleepTimer(Number(a.minutes), { device: a.device, staggerMs: a.staggerMs }); break;
        case 'volume': await this.#activeStep((p) => p.setVolume(a.value)); break;
        case 'volumeRamp': this.activePlayer.rampVolume(Number(a.to), Number(a.minutes) * 60000); break;
        case 'maPlay':
          await this.#maSoft(targets.id, () => this.maQueuePlay({ uri: a.uri, mode: a.enqueue === true ? 'add' : 'now', radio: a.radioMode === true, device: targets.id }));
          break;
        case 'maTransport': await this.#maSoft(targets.id, () => this.maTransport(a.action, { seconds: a.seconds, device: targets.id })); break;
        case 'maVolume': await this.#maSoft(targets.id, () => this.maVolume(a.value, { device: targets.id })); break;
        case 'play':
          if (this.effectiveSource(this.defaultUnit.id) === 'music-assistant') {
            // A morning schedule must not silently flip a persistent setting: skip, unless the step says takeOver.
            if (a.takeOver !== true) { this.activePlayer.setNote('Lumitunes playback skipped: the speaker is on Music Assistant'); break; }
            await this.setSource(this.defaultUnit.id, 'lumitunes');
          }
          if (a.source === 'url') await this.playUrl(a.url, a.title);
          else {
            if (a.source === 'library-shuffle') this.player.setMode('shuffle');
            const items = this.libraryItems(this.library.list());
            if (items.length) await this.player.setQueue(items, { startIndex: a.source === 'library-shuffle' ? -1 : 0 });
          }
          break;
        case 'pause': await this.#activeStep((p) => p.pause()); break;
        case 'stop': await this.#activeStep((p) => p.stop()); break;
        case 'scene': {
          const sc = scenes.find((x) => x.id === a.id);
          if (sc && !stack.includes(a.id)) await this.runActions(sc.actions, { stack: [...stack, a.id], validated: true, scenes });
          break;
        }
        case 'prop': await this.#runPropStep(targets.prop, a); break;
        case 'wait': await new Promise((r) => setTimeout(r, Number(a.seconds) * 1000)); break;
        default: throw new Error(`Unknown action ${a.type}`);
      }
    }
  }

  async runScene(id) {
    const scenes = this.store.data.scenes;
    const sc = scenes.find((s) => s.id === id);
    if (!sc) throw new Error('Unknown scene');
    await this.runActions(sc.actions, { stack: [id], scenes });
  }

  // ---------------------------------------------------------------- props (S05)
  /** The stored prop and its unit; 404 for either missing. Runs in the validation pass, so a bad step sends nothing. */
  #propTarget(id) {
    const prop = this.store.data.props.find((p) => p.id === id);
    if (!prop) throw new RegistryError(404, `Unknown prop: ${id}`);
    const unit = this.units.get(prop.output?.device);
    if (!unit) throw new RegistryError(404, `Prop ${id} is bound to a missing device: ${prop.output?.device}`);
    return { prop, unit };
  }

  #propView(p) {
    const state = propState(p, this.units);
    return { ...p, state, status: state === null ? 'unbound' : 'ok' };
  }

  listProps() { return this.store.data.props.map((p) => this.#propView(p)); }

  getProp(id) {
    const p = this.store.data.props.find((x) => x.id === id);
    if (!p) throw new RegistryError(404, `Unknown prop: ${id}`);
    return this.#propView(p);
  }

  #propHold(ms) {
    return new Promise((resolve) => {
      const w = { handle: null, resolve };
      w.handle = setTimeout(() => { this.propTimers.delete(w); resolve(); }, ms);
      this.propTimers.add(w);
    });
  }

  /** The existing Unit methods only: no wire format here. The unit is looked up again, the gate may have waited. */
  async #driveProp(prop, on) {
    const unit = this.units.get(prop.output.device);
    if (!unit) throw new RegistryError(404, `Prop ${prop.id} is bound to a missing device: ${prop.output.device}`);
    if (prop.output.kind === 'relay') return unit.setRelay(prop.output.ch, on);
    return on ? unit.setEffect(prop.output.n) : unit.setPower(false);
  }

  #gated(prop, state) { return this.propGate.run(prop, state, () => this.#driveProp(prop, state === 'on')); }

  async #runPropStep(prop, a) {
    if (a.state === 'pulse') {
      await this.#gated(prop, 'on');
      await this.#propHold(Math.max(a.ms ?? 1000, Number(prop.minOnMs) || 0));
      if (this.disposed) return;
      await this.#gated(prop, 'off');
      return;
    }
    await this.#gated(prop, a.state === 'toggle' ? resolveToggle(prop, this.units) : a.state);
  }

  /** POST /api/props/:id/state: the same path as the `prop` action. */
  async setPropState(id, state, { ms } = {}) {
    const step = { type: 'prop', prop: id, state };
    if (ms !== undefined) step.ms = ms;
    await this.runActions([step]);
    return this.getProp(id);
  }

  createProp(body = {}) {
    const props = this.store.data.props;
    let id = body?.id;
    if (id === undefined || id === null) id = uniqueSlug(body?.name, (x) => props.some((p) => p.id === x), 'prop');
    const out = validateProp({ ...body, id }, { units: this.units, props });
    if (body?.id !== undefined && body?.id !== null && props.some((p) => p.id === id)) throw new RegistryError(409, `id ${id} is already in use`);
    props.push(out);
    this.store.save();
    this.changed();
    return this.#propView(out);
  }

  updateProp(id, body = {}) {
    const props = this.store.data.props;
    const i = props.findIndex((p) => p.id === id);
    if (i < 0) throw new RegistryError(404, `Unknown prop: ${id}`);
    const out = validateProp({ ...body, id }, { units: this.units, existing: props[i], props });
    props[i] = out;
    this.store.save();
    this.changed();
    return this.#propView(out);
  }

  removeProp(id) {
    const d = this.store.data;
    if (!d.props.some((p) => p.id === id)) throw new RegistryError(404, `Unknown prop: ${id}`);
    const refs = propRefs(d.profiles, id);
    if (refs.length) throw Object.assign(new ApiError(409, 'PROP_IN_USE', `Prop ${id} is used by ${refs.length} scene or schedule step list(s)`), { refs });
    d.props = d.props.filter((p) => p.id !== id);
    for (const l of d.layouts) {
      l.props = l.props.filter((x) => x !== id);
      delete l.positions[id];
    }
    this.store.save();
    this.changed();
  }

  // ---------------------------------------------------------------- layouts (S05)
  listLayouts() { return this.store.data.layouts; }

  getLayout(id) {
    const l = this.store.data.layouts.find((x) => x.id === id);
    if (!l) throw new RegistryError(404, `Unknown layout: ${id}`);
    return l;
  }

  createLayout(body = {}) {
    const d = this.store.data;
    let id = body?.id;
    const given = id !== undefined && id !== null;
    if (!given) id = uniqueSlug(body?.name, (x) => d.layouts.some((l) => l.id === x), 'layout');
    const out = validateLayout({ ...body, id }, { props: d.props });
    if (given && d.layouts.some((l) => l.id === id)) throw new RegistryError(409, `id ${id} is already in use`);
    d.layouts.push(out);
    this.store.save();
    this.changed();
    return out;
  }

  updateLayout(id, body = {}) {
    const d = this.store.data;
    const i = d.layouts.findIndex((l) => l.id === id);
    if (i < 0) throw new RegistryError(404, `Unknown layout: ${id}`);
    const out = validateLayout({ ...body, id }, { props: d.props });
    d.layouts[i] = out;
    this.store.save();
    this.changed();
    return out;
  }

  removeLayout(id) {
    const d = this.store.data;
    if (!d.layouts.some((l) => l.id === id)) throw new RegistryError(404, `Unknown layout: ${id}`);
    const users = d.profiles.filter((p) => p.layout === id).map((p) => p.id);
    if (users.length) throw new ApiError(409, 'LAYOUT_IN_USE', `Layout ${id} is used by profile(s): ${users.join(', ')}`);
    d.layouts = d.layouts.filter((l) => l.id !== id);
    this.store.save();
    this.changed();
  }

  // ---------------------------------------------------------------- profiles (S05)
  listProfiles() {
    const d = this.store.data;
    return d.profiles.map((p) => profileSummary(p, d.activeProfile));
  }

  getProfile(id) {
    const p = this.store.data.profiles.find((x) => x.id === id);
    if (!p) throw new RegistryError(404, `Unknown profile: ${id}`);
    return p;
  }

  createProfile(body = {}) {
    const d = this.store.data;
    const checkActions = (list) => this.#checkActionList(list);
    const isObj = body !== null && typeof body === 'object' && !Array.isArray(body);
    if (!isObj) throw new RegistryError(400, 'profile must be an object');
    let id = body.id;
    const given = id !== undefined && id !== null;
    if (!given) id = uniqueSlug(body.name, (x) => d.profiles.some((p) => p.id === x), 'profile');
    let from = null;
    if (body.copyFrom !== undefined && body.copyFrom !== null) {
      from = typeof body.copyFrom === 'string' ? d.profiles.find((p) => p.id === body.copyFrom) : undefined;
      if (!from) throw new RegistryError(404, `Unknown profile: ${String(body.copyFrom)}`);
    }
    const input = { ...body, id };
    if (from) for (const k of ['scenes', 'schedules', 'stations']) if (input[k] === undefined) input[k] = from[k];
    const out = validateProfile(input, { layouts: d.layouts, checkActions });
    if (given && d.profiles.some((p) => p.id === id)) throw new RegistryError(409, `id ${id} is already in use`);
    d.profiles.push(out);
    this.store.save();
    this.changed();
    return out;
  }

  updateProfile(id, body = {}) {
    const d = this.store.data;
    const i = d.profiles.findIndex((p) => p.id === id);
    if (i < 0) throw new RegistryError(404, `Unknown profile: ${id}`);
    const out = validateProfile(body, { layouts: d.layouts, checkActions: (list) => this.#checkActionList(list), existing: d.profiles[i] });
    d.profiles[i] = { ...d.profiles[i], ...out };
    this.store.save();
    this.changed();
    return d.profiles[i];
  }

  deleteProfile(id) {
    const d = this.store.data;
    if (!d.profiles.some((p) => p.id === id)) throw new RegistryError(404, `Unknown profile: ${id}`);
    if (d.profiles.length === 1) throw new ApiError(409, 'PROFILE_LAST', 'The last profile cannot be deleted');
    if (d.activeProfile === id) throw new ApiError(409, 'PROFILE_ACTIVE', 'The active profile cannot be deleted; activate another one first');
    d.profiles = d.profiles.filter((p) => p.id !== id);
    this.store.save();
    this.changed();
  }

  /**
   * Atomic switch: one synchronous block, no await, so nothing observes a half-switched state. Does not stop in-flight
   * runs (they keep their captured profile), the sleep timer, or any prop. Firing keys are namespaced by profile, so
   * A -> B -> A inside a minute never double fires.
   */
  activateProfile(id) {
    const d = this.store.data;
    const target = d.profiles.find((p) => p.id === id);
    if (!target) throw new RegistryError(404, `Unknown profile: ${id}`);
    const previous = d.activeProfile;
    if (previous === id) return { activeProfile: id, previous, changed: false };
    d.activeProfile = id;
    this.store.save();
    this.publish(EVENTS.PROFILE_ACTIVATED, { from: previous, to: id, name: target.name });
    this.changed();
    return { activeProfile: id, previous, changed: true };
  }

  exportProfile(id) {
    const d = this.store.data;
    return exportPack(this.getProfile(id), { props: d.props, layouts: d.layouts, defaultDevice: this.defaultUnit.id });
  }

  importPlan(body = {}) { return planImport(body?.pack, { props: this.store.data.props }); }

  importCommit(body = {}) {
    const d = this.store.data;
    const b = body ?? {};
    const { profile, layout } = buildImport(b.pack, b.mapping, {
      props: d.props, existingProfileIds: d.profiles.map((p) => p.id), existingLayoutIds: d.layouts.map((l) => l.id),
      enableSchedules: b.enableSchedules, id: b.id, name: b.name, checkActions: (list) => this.#checkActionList(list),
    });
    if (layout) d.layouts.push(layout);
    d.profiles.push(profile);
    this.store.save();
    this.changed();
    return { profile, layout };
  }

  tickSchedules(now = new Date()) {
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const dayKey = now.toISOString().slice(0, 10);
    for (const s of this.store.data.schedules) {
      if (!s.enabled || s.time !== hhmm || !(s.days?.length ? s.days.includes(now.getDay()) : true)) continue;
      const key = `${this.store.data.activeProfile}/${s.id}@${dayKey}T${hhmm}`;
      if (this.firedKeys.has(key)) continue;
      this.firedKeys.add(key);
      if (this.firedKeys.size > 500) this.firedKeys = new Set([...this.firedKeys].slice(-100));
      this.runActions(s.actions).catch((e) => { this.activePlayer.lastError = `Schedule "${s.name}": ${e.message}`; this.changed(); });
      if (s.once) { s.enabled = false; this.store.save(); }
    }
  }

  upsert(kind, obj) {
    const list = this.store.data[kind];
    if (!obj.id) obj.id = Store.id();
    const i = list.findIndex((x) => x.id === obj.id);
    if (kind === 'scenes' || kind === 'schedules') this.#checkActionList(i >= 0 ? { ...list[i], ...obj }.actions : obj.actions);
    if (i >= 0) list[i] = { ...list[i], ...obj }; else list.push(obj);
    this.store.save();
    this.changed();
    return obj;
  }

  remove(kind, id) {
    this.store.data[kind] = this.store.data[kind].filter((x) => x.id !== id);
    this.store.save();
    this.changed();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.pending);
    this.pending = null;
    clearInterval(this.scheduleTimer);
    clearInterval(this.discoveryTimer);
    for (const h of this.fanoutTimers) clearTimeout(h);
    this.fanoutTimers.clear();
    this.clearSleepTimer();
    this.propGate.dispose();
    for (const w of this.propTimers) { clearTimeout(w.handle); w.resolve(); }
    this.propTimers.clear();
    this.player.dispose();
    this.ma.dispose();
    for (const u of this.units.values()) u.dispose();
    this.ma.stop().catch(() => {});
  }
}
