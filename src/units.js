import { EventEmitter } from 'node:events';
import { LiteTunesClient } from './device/udp.js';
import { commands, EFFECT_COUNT } from './device/commands.js';

/** An error that carries an HTTP status (400 validation, 409 conflict, 404 unknown). */
export class RegistryError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export class UnknownDeviceError extends RegistryError {
  constructor(id) { super(404, `Unknown device: ${id}`); this.deviceId = id; }
}

/** One or more targets of a fan-out failed. The others still ran. */
export class FanOutError extends Error {
  constructor(failures) {
    super(`Effect failed on ${failures.map((f) => `${f.id}: ${f.error?.message ?? String(f.error)}`).join('; ')}`);
    this.failures = failures;
  }
}

/** One LiteTunes light controller: its own client (socket and send queue) and optimistic light state. */
export class Unit extends EventEmitter {
  constructor(config, { gapMs } = {}) {
    super();
    this.id = config.id;
    this.config = config; // live ref into store.data.devices[i]
    this.client = new LiteTunesClient({
      host: config.host,
      port: Number(config.port),
      localPort: Number(config.localPort),
      ...(gapMs !== undefined ? { gapMs } : {}),
    });
    this.lastError = null;
    // The device cannot report state, so this is optimistic (what we last told it).
    this.light = { on: false, effect: 1, relays: Array(6).fill(false), timer: null, lastCommandAt: null };
  }

  async send(payload) {
    let reply;
    try {
      reply = await this.client.send(payload);
    } catch (e) {
      this.emit('send-error', e, payload);
      throw e;
    }
    this.light.lastCommandAt = Date.now();
    this.emit('change');
    return reply;
  }

  async setPower(on) {
    await this.send(commands.power(on));
    this.light.on = !!on;
    if (!on) this.light.timer = null;
    this.emit('change');
  }

  async setEffect(n) {
    if (n < 1 || n > EFFECT_COUNT) throw new RangeError('effect 1-10');
    // The original app only sends CHOICE; most units need the show running, so start it first.
    if (!this.light.on) await this.setPower(true);
    await this.send(commands.effect(n));
    this.light.effect = n;
    this.emit('change');
  }

  async setRelay(ch, on) {
    await this.send(commands.relay(ch, on));
    this.light.relays[ch - 1] = !!on;
    this.emit('change');
  }

  async setGpio(pin, value) { return this.send(commands.gpio(pin, value)); }

  async setTimerHours(hours) {
    await this.send(commands.timerHours(hours));
    this.light.on = true;
    this.emit('change');
  }

  reconfigure(patch) {
    const keys = ['name', 'host', 'port', 'localPort', 'tcpPort'];
    for (const k of keys) if (patch[k] !== undefined) this.config[k] = patch[k];
    const c = this.config;
    this.client.configure({ host: c.host, port: Number(c.port), localPort: Number(c.localPort) });
    this.emit('change');
  }

  snapshot() {
    const c = this.config;
    return {
      id: this.id, name: c.name, host: c.host, port: c.port, localPort: c.localPort, tcpPort: c.tcpPort,
      light: this.light,
      effects: c.effects,
      relays: (c.relays || []).map((r) => ({ ...r, on: this.light.relays[r.ch - 1] })),
      lastError: this.lastError,
      traffic: this.client.log.slice(-25),
    };
  }

  /** Marks the unit removed so a pending fan-out or sleep timer never re-opens its socket. */
  dispose() { this.disposed = true; this.client.close(); }
}

/** `device` value -> [{unit, offsetMs}] in fire order. See docs/sprints/designs/S02.md section 2. */
export function resolveTargets(device, { units, groups = [], defaultId, staggerMs } = {}) {
  const hasStagger = staggerMs !== undefined && staggerMs !== null;
  if (device === undefined || device === null || device === '') {
    const unit = units.get(defaultId);
    if (!unit) throw new UnknownDeviceError(defaultId);
    return [{ unit, offsetMs: 0 }];
  }
  if (device === '*') return [...units.values()].map((unit, i) => ({ unit, offsetMs: i * (hasStagger ? staggerMs : 0) }));
  if (typeof device === 'string' && units.has(device)) return [{ unit: units.get(device), offsetMs: 0 }];
  const group = typeof device === 'string' ? groups.find((g) => g.id === device) : undefined;
  if (!group) throw new UnknownDeviceError(device);
  return group.members.map((m, i) => {
    const unit = units.get(m.device);
    if (!unit) throw new UnknownDeviceError(m.device);
    return { unit, offsetMs: hasStagger ? i * staggerMs : m.offsetMs };
  });
}

/**
 * Run fn(unit) for every target at t0 + offsetMs (t0 taken once), wait for all of them, and reject with a
 * FanOutError naming the failed ids. Timer handles go into `timers` so Hub#dispose can cancel them.
 */
export async function fanOut(targets, fn, { timers = new Set() } = {}) {
  const t0 = performance.now();
  // A unit removed after this fan-out started is skipped rather than reviving its closed socket.
  const call = async (unit) => { if (!unit.disposed) return fn(unit); };
  const runs = targets.map(({ unit, offsetMs }) => {
    const delay = Math.max(0, t0 + offsetMs - performance.now());
    // Offset 0 fires synchronously: no timer lateness, in target order.
    if (offsetMs <= 0 || delay <= 0) return call(unit);
    return new Promise((resolve, reject) => {
      const h = setTimeout(() => {
        timers.delete(h);
        call(unit).then(resolve, reject);
      }, delay);
      timers.add(h);
    });
  });
  const results = await Promise.allSettled(runs);
  const failures = results
    .map((r, i) => (r.status === 'rejected' ? { id: targets[i].unit.id, error: r.reason } : null))
    .filter(Boolean);
  if (failures.length) throw new FanOutError(failures);
}
