import os from 'node:os';
import { EventEmitter } from 'node:events';
import { LiteTunesClient } from './device/udp.js';
import { PcmStreamer } from './device/pcm.js';
import { commands, DEVICE_TIMER_HOURS, EFFECT_COUNT } from './device/commands.js';
import { discover, describe } from './upnp/ssdp.js';
import { browse } from './upnp/soap.js';
import { parseDidl } from './upnp/didl.js';
import { Player } from './player.js';
import { Store } from './store.js';
import { EVENTS } from './events.js';

const EVENT_NAMES = new Set(Object.values(EVENTS));

/** Everything the API needs: device, light state, music, scenes and schedules. */
export class Hub extends EventEmitter {
  constructor({ store, library, port }) {
    super();
    this.store = store;
    this.library = library;
    this.httpPort = port;
    const d = store.data.device;
    this.client = new LiteTunesClient({ host: d.host, port: d.port, localPort: d.localPort });
    this.reportedErrors = new WeakSet(); // a bind failure arrives as both a socket 'error' and a send rejection
    this.client.on('error', (e) => { this.lastDeviceError = e.message; this.changed(); this.#reportUdpError(e); });
    this.pcm = new PcmStreamer(this.client, { tcpPort: d.tcpPort });
    // Without a listener, a non-zero ffmpeg exit would throw ERR_UNHANDLED_ERROR.
    this.pcm.on('error', (code) => this.publish(EVENTS.DEVICE_ERROR, { source: 'pcm', message: `ffmpeg exited with code ${code}`, code }));
    // The device cannot report state, so this is optimistic (what we last told it).
    this.light = { on: false, effect: 1, relays: Array(6).fill(false), timer: null, lastCommandAt: null };
    this.devices = new Map(); // UPnP devices by id
    this.discovering = false;
    this.player = new Player({ resolveTrack: (t) => this.resolveTrack(t), pcm: this.pcm });
    this.player.on('track-changed', (p) => this.publish(EVENTS.TRACK_CHANGED, p));
    this.player.on('change', () => this.changed());
    this.sleepTimer = null;
    this.firedKeys = new Set();
    this.scheduleTimer = setInterval(() => this.tickSchedules(), 15000);
    this.pending = null;
  }

  async start() {
    this.library.scan().then(() => this.changed());
    await this.refreshDevices().catch(() => {});
    setInterval(() => this.refreshDevices().catch(() => {}), 5 * 60 * 1000).unref();
  }

  /**
   * The only way to emit a bus event (see src/events.js). Listener failures are logged, never thrown,
   * so a bad subscriber cannot fail the caller.
   */
  publish(type, payload = {}) {
    if (!EVENT_NAMES.has(type)) throw new TypeError(`Unknown bus event: ${type}`);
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

  #reportUdpError(e, command) {
    if (e && typeof e === 'object') {
      if (this.reportedErrors.has(e)) return;
      this.reportedErrors.add(e);
    }
    const payload = { source: 'udp', message: e?.message ?? String(e), code: e?.code };
    if (command !== undefined) payload.command = command;
    this.publish(EVENTS.DEVICE_ERROR, payload);
  }

  changed() {
    if (this.pending) return;
    this.pending = setTimeout(() => { this.pending = null; this.publish(EVENTS.STATE_CHANGED, { state: this.state() }); }, 30);
  }

  state() {
    const s = this.store.data;
    return {
      device: s.device,
      light: this.light,
      effects: s.effects,
      relays: s.relays.map((r) => ({ ...r, on: this.light.relays[r.ch - 1] })),
      showGpio: s.showGpio,
      player: this.player.snapshot(),
      outputs: this.outputs(),
      servers: [...this.devices.values()].filter((d) => d.kind === 'server').map(({ id, name }) => ({ id, name })),
      discovering: this.discovering,
      stations: s.stations,
      scenes: s.scenes,
      schedules: s.schedules,
      sleepTimer: this.sleepTimer && { endsAt: this.sleepTimer.endsAt, minutes: this.sleepTimer.minutes },
      library: { count: this.library.tracks.size, scanning: this.library.scanning, scannedAt: this.library.scannedAt },
      traffic: this.client.log.slice(-25),
      settings: { publicBaseUrl: s.publicBaseUrl, output: s.output, baseUrl: this.baseUrl() },
    };
  }

  // ---------------------------------------------------------------- device
  async send(payload) {
    let reply;
    try {
      reply = await this.client.send(payload);
    } catch (e) {
      this.#reportUdpError(e, payload);
      throw e;
    }
    this.light.lastCommandAt = Date.now();
    this.changed();
    return reply;
  }

  async setPower(on) {
    await this.send(commands.power(on));
    this.light.on = !!on;
    if (!on) { this.light.timer = null; }
    this.changed();
  }

  async setEffect(n) {
    if (n < 1 || n > EFFECT_COUNT) throw new RangeError('effect 1-10');
    // The original app only sends CHOICE; most units need the show running, so start it first.
    if (!this.light.on) await this.setPower(true);
    await this.send(commands.effect(n));
    this.light.effect = n;
    this.changed();
  }

  async setRelay(ch, on) {
    await this.send(commands.relay(ch, on));
    this.light.relays[ch - 1] = !!on;
    this.changed();
  }

  async setGpio(pin, value) { return this.send(commands.gpio(pin, value)); }

  /** Sleep timer: uses the device's own timer for 1/2/4/8/12 h, plus a server timer for any duration. */
  async setSleepTimer(minutes, { fadeMusic = true } = {}) {
    this.clearSleepTimer();
    if (!minutes) { this.changed(); return; }
    const hours = minutes / 60;
    if (DEVICE_TIMER_HOURS.includes(hours)) {
      await this.send(commands.timerHours(hours));
      this.light.on = true;
    }
    const endsAt = Date.now() + minutes * 60000;
    const fadeMs = Math.min(5 * 60000, minutes * 60000 / 3);
    const fadeT = fadeMusic && this.player.status === 'playing'
      ? setTimeout(() => this.player.rampVolume(Math.min(5, this.player.volume), fadeMs), minutes * 60000 - fadeMs) : null;
    const t = setTimeout(async () => {
      this.sleepTimer = null;
      await this.player.stop().catch(() => {});
      await this.setPower(false).catch(() => {});
    }, minutes * 60000);
    this.sleepTimer = { endsAt, minutes, t, fadeT };
    this.light.timer = { endsAt };
    this.changed();
  }

  clearSleepTimer() {
    if (this.sleepTimer) { clearTimeout(this.sleepTimer.t); clearTimeout(this.sleepTimer.fadeT); }
    this.sleepTimer = null;
    this.light.timer = null;
  }

  reconfigureDevice(patch) {
    Object.assign(this.store.data.device, patch);
    const d = this.store.data.device;
    this.client.configure({ host: d.host, port: Number(d.port), localPort: Number(d.localPort) });
    this.pcm.tcpPort = Number(d.tcpPort);
    this.store.save();
    this.changed();
  }

  // ---------------------------------------------------------------- music
  baseUrl() {
    if (this.store.data.publicBaseUrl) return this.store.data.publicBaseUrl.replace(/\/$/, '');
    // Pick the LAN address on the same subnet as the speaker if possible.
    const target = this.store.data.device.host.split('.').slice(0, 3).join('.');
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
    } finally {
      this.discovering = false;
      this.changed();
    }
  }

  async autoSelectOutput() {
    if (this.player.output) return;
    const pref = this.store.data.output;
    if (pref.kind === 'pcm') return this.player.setOutput('pcm');
    const renderers = [...this.devices.values()].filter((d) => d.kind === 'renderer');
    const preferred = renderers.find((r) => r.id === pref.id)
      || renderers.find((r) => r.location === pref.location)
      // Prefer a renderer living at the LiteTunes address, like the original app's "first renderer".
      || renderers.find((r) => new URL(r.location).hostname === this.store.data.device.host)
      || renderers[0];
    if (preferred) await this.player.setOutput(preferred);
  }

  async selectOutput(id) {
    if (id === 'pcm') {
      await this.player.setOutput('pcm');
      this.store.data.output = { ...this.store.data.output, kind: 'pcm' };
    } else {
      const d = this.devices.get(id);
      if (!d) throw new Error('Unknown speaker');
      await this.player.setOutput(d);
      this.store.data.output = { ...this.store.data.output, kind: 'dlna', id };
    }
    this.store.save();
  }

  async addManualRenderer(location) {
    const d = await describe(location);
    this.devices.set(d.id, d);
    if (d.kind === 'renderer') {
      this.store.data.output = { kind: 'dlna', id: d.id, location };
      this.store.save();
      await this.player.setOutput(d);
    }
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
  async runActions(actions = []) {
    for (const a of actions) {
      switch (a.type) {
        case 'power': await this.setPower(a.on); break;
        case 'effect': await this.setEffect(Number(a.n)); break;
        case 'relay': await this.setRelay(Number(a.ch), a.on); break;
        case 'relaysAll':
          for (const r of this.store.data.relays.filter((x) => x.enabled)) await this.setRelay(r.ch, a.on);
          break;
        case 'sleep': await this.setSleepTimer(Number(a.minutes)); break;
        case 'volume': await this.player.setVolume(a.value).catch(() => {}); break;
        case 'volumeRamp': this.player.rampVolume(Number(a.to), Number(a.minutes) * 60000); break;
        case 'play':
          if (a.source === 'url') await this.playUrl(a.url, a.title);
          else {
            if (a.source === 'library-shuffle') this.player.setMode('shuffle');
            const items = this.libraryItems(this.library.list());
            if (items.length) await this.player.setQueue(items, { startIndex: a.source === 'library-shuffle' ? -1 : 0 });
          }
          break;
        case 'pause': await this.player.pause().catch(() => {}); break;
        case 'stop': await this.player.stop().catch(() => {}); break;
        case 'scene': {
          const sc = this.store.data.scenes.find((s) => s.id === a.id);
          if (sc && a.id !== this.runningSceneId) await this.runActions(sc.actions);
          break;
        }
        case 'wait': await new Promise((r) => setTimeout(r, Number(a.seconds) * 1000)); break;
        default: throw new Error(`Unknown action ${a.type}`);
      }
    }
  }

  async runScene(id) {
    const sc = this.store.data.scenes.find((s) => s.id === id);
    if (!sc) throw new Error('Unknown scene');
    this.runningSceneId = id;
    try { await this.runActions(sc.actions); } finally { this.runningSceneId = null; }
  }

  tickSchedules(now = new Date()) {
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const dayKey = now.toISOString().slice(0, 10);
    for (const s of this.store.data.schedules) {
      if (!s.enabled || s.time !== hhmm || !(s.days?.length ? s.days.includes(now.getDay()) : true)) continue;
      const key = `${s.id}@${dayKey}T${hhmm}`;
      if (this.firedKeys.has(key)) continue;
      this.firedKeys.add(key);
      if (this.firedKeys.size > 500) this.firedKeys = new Set([...this.firedKeys].slice(-100));
      this.runActions(s.actions).catch((e) => { this.player.lastError = `Schedule "${s.name}": ${e.message}`; this.changed(); });
      if (s.once) { s.enabled = false; this.store.save(); }
    }
  }

  upsert(kind, obj) {
    const list = this.store.data[kind];
    if (!obj.id) obj.id = Store.id();
    const i = list.findIndex((x) => x.id === obj.id);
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
    clearInterval(this.scheduleTimer);
    this.clearSleepTimer();
    this.player.dispose();
    this.client.close();
  }
}
