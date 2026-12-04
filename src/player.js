import { EventEmitter } from 'node:events';
import { Renderer } from './upnp/soap.js';

const POLL_MS = 1000;

/** Thrown by a passive Player (the speaker's unit is on Music Assistant). Matches server.js' MA_* code rule. */
export class PassiveError extends Error {
  constructor() { super('The speaker is on Music Assistant'); this.name = 'PassiveError'; this.status = 409; this.code = 'MA_SOURCE_ACTIVE'; }
}

/**
 * Play queue + transport state for one output (a DLNA renderer or the raw-PCM stream).
 * Replaces the original app's counter-based auto-advance with real transport polling.
 */
export class Player extends EventEmitter {
  #lastCurrent = null; // the current queue item object, for identity-based 'track-changed'

  constructor({ resolveTrack, pcm }) {
    super();
    this.resolveTrack = resolveTrack; // (queueItem) => {url, art, ...}
    this.pcm = pcm;
    this.renderer = null;
    this.output = null; // {kind:'dlna'|'pcm', id, name}
    this.queue = [];
    this.index = -1;
    this.status = 'stopped'; // stopped | loading | playing | paused
    this.position = 0;
    this.duration = 0;
    this.volume = 30;
    this.mode = 'repeat-all'; // once | repeat-all | repeat-one | shuffle
    this.lastError = null;
    this.seenPlaying = false;
    this.userStopped = true;
    this.ramp = null;
    this.busy = false;
    this.passive = false; // true while Music Assistant owns the speaker: this Player sends the renderer nothing
    this.stopOwed = false; // set when the Player goes passive from non-passive; releaseRenderer() sends its one Stop iff set, then clears it
    this.pollTimer = setInterval(() => this.#poll().catch(() => {}), POLL_MS);
    pcm?.on('ended', () => this.#advance(false));
    pcm?.on('error', (e) => {
      if (this.output?.kind !== 'pcm') return;
      this.status = 'stopped';
      this.userStopped = true;
      // PcmStreamer emits ffmpeg's numeric exit code; give the UI a readable message.
      this.#fail(typeof e === 'number' ? new Error(`ffmpeg exited with code ${e}`) : e);
    });
  }

  snapshot() {
    return {
      output: this.output, queue: this.queue, index: this.index, status: this.status,
      position: Math.round(this.position), duration: Math.round(this.duration),
      volume: this.volume, mode: this.mode, lastError: this.lastError,
      current: this.queue[this.index] ?? null, source: 'lumitunes', provider: null,
    };
  }

  /**
   * Every mutation calls this. Emits 'track-changed' (before 'change') when the current queue item
   * is a different object than last time. Identity, not key: keys can collide within a millisecond.
   */
  #changed() {
    const cur = this.queue[this.index] ?? null;
    if (cur !== this.#lastCurrent) {
      const previous = this.#lastCurrent ? { ...this.#lastCurrent } : null;
      this.#lastCurrent = cur;
      this.emit('track-changed', { at: Date.now(), track: cur ? { ...cur } : null, previous, index: this.index, status: this.status, source: 'lumitunes' });
    }
    this.emit('change');
  }
  #fail(e) { this.lastError = e?.message || String(e); this.#changed(); }

  /**
   * The hard ownership guarantee: while passive, nothing here touches the renderer or the PCM stream.
   * Going passive from non-passive owes the renderer one Stop (`stopOwed`), which releaseRenderer() sends.
   * Going un-passive cancels an owed Stop: the handover was called off, so Lumitunes keeps the speaker.
   */
  setPassive(on) {
    const next = !!on;
    if (next && !this.passive) this.stopOwed = true;
    if (!next) this.stopOwed = false;
    this.passive = next;
  }

  #guard() { if (this.passive) throw new PassiveError(); }

  /**
   * Hand the speaker to Music Assistant: one Stop (the only renderer call a passive-bound Player makes),
   * status stopped, queue kept, then passive. The Stop is sent iff `stopOwed` (set by the first passive
   * transition, which may have happened synchronously before this call). Never throws on a renderer failure.
   */
  async releaseRenderer() {
    this.userStopped = true; // the poll must not read the Stop below as "track ended"
    this.cancelRamp();
    // Go passive first so a playIndex already in flight stops before its next renderer call, then let it
    // settle, so the Stop below is the last thing Lumitunes ever sends.
    this.setPassive(true);
    await this.#inflight?.catch(() => {});
    // Re-check after the await: only a Stop still owed is sent, and it is cleared before the send so it can never double.
    if (this.stopOwed) {
      this.stopOwed = false;
      try {
        if (this.output?.kind === 'pcm') await this.pcm.stop();
        else if (this.renderer) await this.renderer.stop();
      } catch { /* a speaker that is already gone is released */ }
    }
    this.status = 'stopped';
    this.position = 0;
    this.seenPlaying = false;
    this.setPassive(true); // never a bare assignment: keeps the stopOwed invariant in one place
    this.#changed();
  }

  async setOutput(desc) {
    if (this.status !== 'stopped' && !this.passive) await this.stop().catch(() => {});
    if (desc === 'pcm') {
      this.renderer = null;
      this.output = { kind: 'pcm', id: 'pcm', name: 'LiteTunes direct stream (experimental)' };
    } else if (desc) {
      this.renderer = new Renderer(desc);
      this.output = { kind: 'dlna', id: desc.id, name: desc.name };
      try { const v = await this.renderer.getVolume(); if (Number.isFinite(v)) this.volume = v; } catch { /* ignore */ }
    } else {
      this.renderer = null;
      this.output = null;
    }
    this.#changed();
  }

  setQueue(items, { startIndex = 0, play = true } = {}) {
    if (play) this.#guard();
    this.queue = items.map((it, i) => ({ ...it, key: `${Date.now().toString(36)}-${i}` }));
    if (this.mode === 'shuffle' && play && startIndex === -1) startIndex = Math.floor(Math.random() * this.queue.length);
    this.index = this.queue.length ? Math.max(0, startIndex) : -1;
    this.#changed();
    return play && this.index >= 0 ? this.playIndex(this.index) : Promise.resolve();
  }

  enqueue(items) {
    this.queue.push(...items.map((it, i) => ({ ...it, key: `${Date.now().toString(36)}-q${i}` })));
    if (this.index < 0 && this.queue.length) this.index = 0;
    this.#changed();
  }

  removeAt(i) {
    if (i < 0 || i >= this.queue.length) return;
    this.queue.splice(i, 1);
    if (i < this.index) this.index--;
    else if (i === this.index) this.index = Math.min(this.index, this.queue.length - 1);
    this.#changed();
  }

  #requireOutput() {
    if (!this.output) throw new Error('No speaker selected. Open Music → Output to pick one.');
  }

  #inflight = null;

  playIndex(i) {
    const run = this.#playIndex(i);
    this.#inflight = run;
    run.catch(() => {}).finally(() => { if (this.#inflight === run) this.#inflight = null; });
    return run;
  }

  async #playIndex(i) {
    this.#guard();
    this.#requireOutput();
    if (i < 0 || i >= this.queue.length) return;
    this.index = i;
    const track = this.resolveTrack(this.queue[i]);
    Object.assign(this, { status: 'loading', position: 0, duration: track.duration || 0, lastError: null, seenPlaying: false, userStopped: false });
    this.#changed();
    this.busy = true;
    try {
      if (this.output.kind === 'pcm') {
        await this.pcm.play(track.file || track.url, { sampleRate: track.sampleRate || 44100 });
      } else {
        // Same sequence as the original app: Stop → SetAVTransportURI → Play.
        // Re-check between calls: Music Assistant may have taken the speaker while we awaited.
        await this.renderer.stop().catch(() => {});
        this.#guard();
        await this.renderer.setUri(track);
        this.#guard();
        await this.renderer.play();
      }
      this.status = 'playing';
      this.startedAt = Date.now();
    } catch (e) {
      this.status = 'stopped';
      if (!(e instanceof PassiveError)) this.#fail(e); // handed over mid-play: not an error to show
      throw e;
    } finally {
      this.busy = false;
    }
    this.#changed();
  }

  async play() {
    if (this.status === 'paused') return this.resume();
    if (this.index < 0 && this.queue.length) this.index = 0;
    return this.playIndex(this.index);
  }

  async pause() {
    this.#guard();
    this.#requireOutput();
    if (this.output.kind === 'pcm') await this.pcm.pause(); else await this.renderer.pause();
    this.status = 'paused';
    this.#changed();
  }

  async resume() {
    this.#guard();
    this.#requireOutput();
    if (this.output.kind === 'pcm') {
      const track = this.resolveTrack(this.queue[this.index]);
      await this.pcm.play(track.file || track.url, { seek: this.pcm.offset, sampleRate: track.sampleRate || 44100 });
    } else await this.renderer.play();
    this.status = 'playing';
    this.userStopped = false;
    this.#changed();
  }

  toggle() { return this.status === 'playing' ? this.pause() : this.play(); }

  async stop() {
    if (this.passive) return; // Music Assistant owns the speaker; releaseRenderer() already stopped it
    this.userStopped = true;
    this.cancelRamp();
    if (this.output?.kind === 'pcm') await this.pcm.stop();
    else if (this.renderer) await this.renderer.stop();
    this.status = 'stopped';
    this.position = 0;
    this.#changed();
  }

  #nextIndex(manual) {
    const n = this.queue.length;
    if (!n) return -1;
    if (this.mode === 'repeat-one' && !manual) return this.index;
    if (this.mode === 'shuffle') {
      if (n === 1) return 0;
      let j;
      do { j = Math.floor(Math.random() * n); } while (j === this.index);
      return j;
    }
    const j = this.index + 1;
    if (j < n) return j;
    return this.mode === 'once' && !manual ? -1 : 0;
  }

  next() { const j = this.#nextIndex(true); return j >= 0 ? this.playIndex(j) : this.stop(); }

  prev() {
    if (this.position > 5) return this.seek(0);
    const n = this.queue.length;
    return n ? this.playIndex((this.index - 1 + n) % n) : Promise.resolve();
  }

  async #advance(manual) {
    if (this.passive) return;
    const j = this.#nextIndex(manual);
    if (j < 0) { this.status = 'stopped'; this.userStopped = true; this.#changed(); return; }
    await this.playIndex(j).catch(() => {});
  }

  async seek(seconds) {
    this.#guard();
    this.#requireOutput();
    const s = Math.max(0, Number(seconds) || 0);
    if (this.output.kind === 'pcm') {
      const track = this.resolveTrack(this.queue[this.index]);
      await this.pcm.play(track.file || track.url, { seek: s, sampleRate: track.sampleRate || 44100 });
    } else await this.renderer.seek(s);
    this.position = s;
    this.#changed();
  }

  async setVolume(v) {
    this.#guard();
    this.volume = Math.round(Math.min(100, Math.max(0, Number(v))));
    this.#changed();
    if (this.renderer) await this.renderer.setVolume(this.volume);
  }

  setMode(mode) {
    if (!['once', 'repeat-all', 'repeat-one', 'shuffle'].includes(mode)) throw new Error('bad mode');
    this.mode = mode;
    this.#changed();
  }

  /**
   * Gradually change volume (the `volumeRamp` action, and the sleep-timer fade). The caller binds the player: the
   * hub resolves `activePlayer` when the step starts and calls this on that player only. A later switch to
   * Music Assistant (releaseRenderer) or back to Lumitunes (the MA player's cancelRamp) cancels the ramp, so it
   * never keeps fighting the new owner. A new ramp on the same player replaces the old one.
   * @param {number} to target volume 0..100
   * @param {number} ms total duration; one step per 3 s, at most 200 steps
   */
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

  async #poll() {
    if (this.busy || this.passive) return;
    if (this.output?.kind === 'pcm') {
      if (this.status === 'playing') this.position = this.pcm.position;
      return;
    }
    if (!this.renderer || this.status === 'stopped' && this.userStopped) return;
    const [state, pos] = await Promise.all([this.renderer.transportState(), this.renderer.position()]);
    this.position = pos.position;
    if (pos.duration) this.duration = pos.duration;
    if (state === 'PLAYING') { this.seenPlaying = true; this.status = 'playing'; }
    else if (state === 'PAUSED_PLAYBACK') this.status = 'paused';
    else if ((state === 'STOPPED' || state === 'NO_MEDIA_PRESENT') && this.seenPlaying && !this.userStopped) {
      this.seenPlaying = false;
      await this.#advance(false);
      return;
    }
    // Clients interpolate position locally, so only broadcast real changes (plus a periodic resync).
    const sig = `${this.status}|${Math.round(this.duration)}|${this.index}`;
    if (sig !== this.lastSig || Date.now() - (this.lastEmit || 0) > 10000) {
      this.lastSig = sig;
      this.lastEmit = Date.now();
      this.#changed();
    }
  }

  dispose() { clearInterval(this.pollTimer); this.cancelRamp(); }
}
