import { EventEmitter } from 'node:events';
import { CMD, WIRE, playerStatus, queueMode, repeatFor, normalizeQueueItem } from './protocol.js';

/** An HTTP-ish error: `status` and an MA_* `code` pass straight through server.js. */
class MaPlayerError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const MODES = ['once', 'repeat-all', 'repeat-one', 'shuffle'];
const clampVol = (v) => {
  const n = Number(v);
  if (typeof v === 'boolean' || v === null || v === '' || !Number.isFinite(n)) throw new RangeError('volume must be a number');
  return Math.round(Math.min(100, Math.max(0, n)));
};

/**
 * One unit's Music Assistant player, with the same surface as `Player` (S04 design section 2).
 * `ma` = `{ request(cmd, args, opts), playerId(deviceId), queueId(deviceId), playerName?(deviceId) }`.
 *
 * No faked readback: every command is only sent. State changes only through onPlayer/onQueue/onItems/onTime
 * (MA's own events and the resync after `ready`). The one exception is the *display* position, which is
 * interpolated from the last `elapsed_time` while playing.
 */
export class MaPlayer extends EventEmitter {
  #last = null; // the current item object last announced as 'track-changed'
  #cache = new Map(); // queue_item_id -> item object, so identity is stable across refetches

  constructor({ deviceId, ma }) {
    super();
    this.deviceId = deviceId;
    this.ma = ma;
    this.queue = [];
    this.index = -1;
    this.currentId = null;
    this.status = 'stopped';
    this.volume = 0;
    this.mode = 'once';
    this.lastError = null;
    this.elapsed = 0;
    this.elapsedAt = Date.now();
    this.name = null;
    this.ramp = null;
    this.initialSync = Promise.resolve(); // set by MaService when the player is created
  }

  get #pid() {
    const id = this.ma.playerId(this.deviceId);
    if (!id) throw new MaPlayerError(409, 'MA_NOT_MAPPED', 'This speaker is not linked to a Music Assistant player');
    return id;
  }

  get current() {
    if (this.currentId !== null) return this.queue.find((x) => x.id === this.currentId) ?? null;
    return this.queue[this.index] ?? null;
  }

  #position() {
    const cur = this.current;
    let p = this.elapsed + (this.status === 'playing' ? (Date.now() - this.elapsedAt) / 1000 : 0);
    if (cur?.duration) p = Math.min(p, cur.duration);
    return Math.max(0, Math.round(p));
  }

  snapshot() {
    const cur = this.current;
    return {
      output: { kind: 'ma', id: this.ma.playerId(this.deviceId) ?? null, name: this.ma.playerName?.(this.deviceId) ?? this.name ?? this.deviceId },
      queue: this.queue, index: this.index, status: this.status,
      position: this.#position(), duration: Math.round(cur?.duration || 0),
      volume: this.volume, mode: this.mode, lastError: this.lastError,
      current: cur, source: 'music-assistant', provider: cur?.provider ?? null,
    };
  }

  /** Every state change calls this: 'track-changed' (before 'change') when the current item object changed. */
  #changed() {
    const cur = this.current;
    if (cur !== this.#last) {
      const previous = this.#last ? { ...this.#last } : null;
      this.#last = cur;
      this.emit('track-changed', { at: Date.now(), track: cur ? { ...cur } : null, previous, index: this.index, status: this.status, source: 'music-assistant', deviceId: this.deviceId });
    }
    this.emit('change');
  }

  /** A message for the UI (a skipped scene step, a failed run-time command). Not a state readback. */
  setNote(message) { this.lastError = message; this.#changed(); }

  // ---------------------------------------------------------------- commands: sent, never applied locally
  #cmd(cmd, args, opts) { return this.ma.request(cmd, args, opts); }
  async play() { await this.#cmd(WIRE.PLAY, { player_id: this.#pid }); }
  resume() { return this.play(); }
  async pause() { await this.#cmd(WIRE.PAUSE, { player_id: this.#pid }); }
  toggle() { return this.status === 'playing' ? this.pause() : this.play(); }
  async stop(opts) { await this.#cmd(WIRE.STOP, { player_id: this.#pid }, opts); }
  async next() { await this.#cmd(WIRE.NEXT, { player_id: this.#pid }); }
  async prev() { await this.#cmd(WIRE.PREVIOUS, { player_id: this.#pid }); }
  async seek(seconds) {
    const s = Number(seconds);
    if (typeof seconds === 'boolean' || seconds === null || seconds === '' || !Number.isFinite(s)) throw new RangeError('seconds must be a number');
    await this.#cmd(WIRE.SEEK, { queue_id: this.ma.queueId(this.deviceId) ?? this.#pid, position: Math.max(0, s) });
  }
  async setVolume(v) { await this.#cmd(WIRE.VOLUME_SET, { player_id: this.#pid, volume_level: clampVol(v) }); }
  async playIndex(i) {
    if (!Number.isInteger(i) || i < 0) throw new RangeError('index must be a non-negative integer');
    await this.#cmd(WIRE.PLAY_INDEX, { queue_id: this.ma.queueId(this.deviceId) ?? this.#pid, index: i });
  }
  async removeAt(i) {
    if (!Number.isInteger(i) || i < 0) throw new RangeError('index must be a non-negative integer');
    await this.#cmd(WIRE.DELETE_ITEM, { queue_id: this.ma.queueId(this.deviceId) ?? this.#pid, item_id_or_index: i });
  }
  async setMode(mode) {
    if (!MODES.includes(mode)) throw new RangeError('bad mode');
    const queue_id = this.ma.queueId(this.deviceId) ?? this.#pid;
    await this.#cmd(WIRE.SHUFFLE, { queue_id, shuffle_enabled: mode === 'shuffle' });
    const repeat = repeatFor(mode);
    if (repeat) await this.#cmd(WIRE.REPEAT, { queue_id, repeat_mode: repeat });
  }

  /** Queue building stays in Music Assistant (POST /api/ma/queue/play). */
  setQueue() { throw new MaPlayerError(409, 'MA_USE_MA_PLAY', 'Use /api/ma/queue/play to queue music on Music Assistant'); }
  enqueue() { return this.setQueue(); }

  /** Gradually change volume; same step rule as Player (one step per 3 s, at most 200). */
  rampVolume(to, ms) {
    this.cancelRamp();
    const from = this.volume;
    const steps = Math.max(1, Math.min(200, Math.round(ms / 3000)));
    let k = 0;
    this.ramp = setInterval(() => {
      k++;
      this.setVolume(from + ((to - from) * k) / steps).catch(() => {});
      if (k >= steps) this.cancelRamp();
    }, ms / steps);
  }

  cancelRamp() { clearInterval(this.ramp); this.ramp = null; }

  dispose() { this.cancelRamp(); }

  // ---------------------------------------------------------------- MA -> here
  #item(qi) {
    const n = normalizeQueueItem(qi);
    if (!n) return null;
    let o = this.#cache.get(n.id);
    if (!o) { o = n; this.#cache.set(n.id, o); }
    return o;
  }

  #applyPlayer(p) {
    if (!p || typeof p !== 'object') return;
    if (p.state !== undefined) this.status = playerStatus(p.state);
    if (typeof p.volume_level === 'number' && Number.isFinite(p.volume_level)) this.volume = Math.round(p.volume_level);
    if (typeof p.name === 'string' && p.name) this.name = p.name;
    this.lastError = null;
  }

  #applyQueue(q) {
    if (!q || typeof q !== 'object') return;
    this.index = Number.isInteger(q.current_index) ? q.current_index : -1;
    this.currentId = typeof q.current_item?.queue_item_id === 'string' ? q.current_item.queue_item_id : null;
    this.mode = queueMode(q.shuffle_enabled, q.repeat_mode);
    this.#setElapsed(q.elapsed_time);
  }

  #applyItems(list) {
    const items = (Array.isArray(list) ? list : []).map((x) => this.#item(x)).filter(Boolean);
    this.queue = items;
    const keep = new Set(items.map((x) => x.id));
    for (const id of this.#cache.keys()) if (!keep.has(id)) this.#cache.delete(id);
  }

  #setElapsed(sec) {
    if (typeof sec === 'number' && Number.isFinite(sec) && sec >= 0) { this.elapsed = sec; this.elapsedAt = Date.now(); }
  }

  onPlayer(p) { this.#applyPlayer(p); this.#changed(); }
  onQueue(q) { this.#applyQueue(q); this.#changed(); }
  onItems(list) { this.#applyItems(list); this.#changed(); }
  /** `queue_time_updated`: position only. Deliberately no 'change': clients interpolate. */
  onTime(sec) { this.#setElapsed(sec); }

  /** The connection to MA is gone: stopped, with the reason; the queue stays. */
  disconnected(message = 'Music Assistant is not connected') {
    this.status = 'stopped';
    this.lastError = message;
    this.#changed();
  }

  /** One resync (after `ready`): the player, its active queue and the queue items. */
  async resync() {
    const pid = this.ma.playerId(this.deviceId);
    if (!pid) return;
    const all = await this.ma.request(CMD.PLAYERS_ALL, {});
    const q = await this.ma.request(WIRE.ACTIVE_QUEUE, { player_id: pid });
    const items = await this.ma.request(WIRE.QUEUE_ITEMS, { queue_id: this.ma.queueId(this.deviceId) ?? pid, limit: 200 });
    this.#applyItems(items);
    this.#applyQueue(q);
    this.#applyPlayer(Array.isArray(all) ? all.find((x) => x?.player_id === pid) : null);
    this.lastError = null;
    this.#changed();
  }
}
