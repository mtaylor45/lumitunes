// Props: validation, readback and the switching-dwell gate. Pure except PropGate (timers).
// A prop is a physical thing on a unit output. Its state is always read back from the Unit (never stored here).
import { ApiError } from './api-error.js';

export const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const ROLE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const PROP_TYPES = Object.freeze(['inflatable', 'fogger', 'spotlight', 'animatronic', 'string-lights', 'projector', 'speaker', 'other']);
export const RELAY_CHANNELS = 6;
export const EFFECT_CHANNELS = 10;

const bad = (message) => new ApiError(400, 'BAD_REQUEST', message);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, min, max) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Slug of `name` that `isTaken` does not claim (suffix -2, -3 ...), at most 32 chars. */
export function uniqueSlug(name, isTaken, fallback = 'item') {
  const base = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || fallback;
  let id = base;
  for (let i = 2; isTaken(id); i++) { const suffix = `-${i}`; id = base.slice(0, 32 - suffix.length) + suffix; }
  return id;
}

function validateOutput(output, units) {
  const err = (m) => new ApiError(400, 'PROP_UNKNOWN_OUTPUT', m);
  if (!isObj(output)) throw err('output must be an object like {kind:"relay", device, ch}');
  const { kind, device } = output;
  if (kind !== 'relay' && kind !== 'effect') throw err('output.kind must be "relay" or "effect"');
  if (typeof device !== 'string' || !units?.has(device)) throw err(`output.device must be a known unit id (got ${JSON.stringify(device)})`);
  if (kind === 'relay') {
    if (!isInt(output.ch, 1, RELAY_CHANNELS)) throw err(`output.ch must be an integer from 1 to ${RELAY_CHANNELS}`);
    return { kind, device, ch: output.ch };
  }
  if (!isInt(output.n, 1, EFFECT_CHANNELS)) throw err(`output.n must be an integer from 1 to ${EFFECT_CHANNELS}`);
  return { kind, device, n: output.n };
}

const sameOutput = (a, b) => a?.kind === b.kind && a.device === b.device && (b.kind === 'relay' ? a.ch === b.ch : a.n === b.n);

/**
 * Normalise a prop. `units` is a Map keyed by unit id, `props` the full list, `existing` the stored prop on PUT
 * (its own output is not "taken"). Throws ApiError.
 */
export function validateProp(input, { units, existing, props = [] } = {}) {
  if (!isObj(input)) throw bad('prop must be an object');
  const { id, name, type, role, watts, minOnMs, minOffMs, warmupMs, icon, notes } = input;
  if (typeof id !== 'string' || !ID_RE.test(id)) throw bad(`id must match ${ID_RE}`);
  if (typeof name !== 'string' || name.trim().length < 1 || name.length > 40) throw bad('name must be 1 to 40 characters');
  if (typeof type !== 'string' || !PROP_TYPES.includes(type)) throw new ApiError(400, 'PROP_BAD_TYPE', `type must be one of ${PROP_TYPES.join(', ')}`);
  if (role !== undefined && role !== null && (typeof role !== 'string' || !ROLE_RE.test(role))) throw bad(`role must be null or match ${ROLE_RE}`);
  const output = validateOutput(input.output, units);
  const num = (v, def, field, check, what) => {
    if (v === undefined) return def;
    if (!check(v)) throw bad(`${field} must be ${what}`);
    return v;
  };
  const w = num(watts, 0, 'watts', (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 5000, 'a number from 0 to 5000');
  const ms = (v, def, field) => num(v, def, field, (x) => isInt(x, 0, 600000), 'an integer from 0 to 600000');
  const out = {
    id, name, type, role: role ?? null, output, watts: w,
    minOnMs: ms(minOnMs, 1000, 'minOnMs'), minOffMs: ms(minOffMs, 1000, 'minOffMs'), warmupMs: ms(warmupMs, 0, 'warmupMs'),
    icon: num(icon, '💡', 'icon', (v) => typeof v === 'string' && [...v].length <= 16, 'a string of at most 16 characters'),
  };
  if (notes !== undefined) out.notes = num(notes, undefined, 'notes', (v) => typeof v === 'string' && v.length <= 500, 'a string of at most 500 characters');
  const clash = props.find((p) => p.id !== existing?.id && p !== existing && sameOutput(p.output, output));
  if (clash) throw new ApiError(409, 'PROP_OUTPUT_TAKEN', `That output is already used by prop "${clash.id}"`);
  return out;
}

/** 'on' | 'off' | null (unit missing). A straight readback from the Unit. */
export function propState(prop, units) {
  const unit = units.get(prop.output?.device);
  if (!unit) return null;
  const { output } = prop;
  if (output.kind === 'relay') return unit.light.relays[output.ch - 1] ? 'on' : 'off';
  return unit.light.on && unit.light.effect === output.n ? 'on' : 'off';
}

/** Target state for a toggle: 'off' iff currently on, else 'on' (unknown -> on). */
export const resolveToggle = (prop, units) => (propState(prop, units) === 'on' ? 'off' : 'on');

/**
 * Per-prop FIFO with a minimum dwell between state CHANGES (minOnMs before going off, minOffMs before going on),
 * measured from commands issued through this gate in this process run. The first command, and a command that
 * repeats the last state (a reassert), do not wait. These are our own command times, not device state.
 */
export class PropGate {
  constructor({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.entries = new Map(); // prop id -> { chain, state, at }
    this.waiters = new Set(); // { handle, reject }
    this.disposed = false;
  }

  static #disposed() { return new ApiError(503, 'PROP_DISPOSED', 'The prop gate was disposed'); }

  /** Run `fn` once the dwell allows `state`; resolves with fn()'s value. A rejected fn is not recorded. */
  run(prop, state, fn) {
    if (this.disposed) return Promise.reject(PropGate.#disposed());
    let entry = this.entries.get(prop.id);
    if (!entry) { entry = { chain: Promise.resolve(), state: null, at: 0 }; this.entries.set(prop.id, entry); }
    const task = entry.chain.then(async () => {
      if (this.disposed) throw PropGate.#disposed();
      if (entry.state !== null && entry.state !== state) {
        const dwell = entry.state === 'on' ? prop.minOnMs : prop.minOffMs;
        const wait = (Number(dwell) || 0) - (this.now() - entry.at);
        if (wait > 0) await this.#sleep(wait);
        if (this.disposed) throw PropGate.#disposed();
      }
      const at = this.now();
      const result = await fn();
      if (entry.state !== state) { entry.state = state; entry.at = at; }
      return result;
    });
    entry.chain = task.then(() => {}, () => {});
    return task;
  }

  #sleep(ms) {
    return new Promise((resolve, reject) => {
      const w = { handle: null, reject };
      const set = this.setTimer;
      w.handle = set(() => { this.waiters.delete(w); resolve(); }, ms);
      this.waiters.add(w);
    });
  }

  dispose() {
    this.disposed = true;
    const clear = this.clearTimer;
    for (const w of this.waiters) { clear(w.handle); w.reject(PropGate.#disposed()); }
    this.waiters.clear();
  }
}
