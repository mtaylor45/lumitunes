import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { expectsReply } from './commands.js';

/**
 * UDP client for the LiteTunes control channel.
 * One socket, sends serialised with a small gap so the module's UART bridge is not flooded.
 */
export class LiteTunesClient extends EventEmitter {
  constructor({ host, port = 48899, localPort = 48899, gapMs = 60, replyTimeoutMs = 3000 }) {
    super();
    Object.assign(this, { host, port, localPort, gapMs, replyTimeoutMs });
    this.queue = Promise.resolve();
    this.socket = null;
    this.waiter = null;
    this.log = []; // recent traffic, newest last
  }

  configure(opts) {
    const rebind = opts.localPort !== undefined && opts.localPort !== this.localPort;
    Object.assign(this, opts);
    if (rebind) this.close();
  }

  async #ensureSocket() {
    if (this.socket) return this.socket;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('message', (buf, rinfo) => {
      const text = buf.toString('utf8').trim();
      this.#record('rx', text, rinfo.address);
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w(text);
      }
      this.emit('reply', text);
    });
    sock.on('error', (err) => this.emit('error', err));
    await new Promise((resolve, reject) => {
      sock.once('error', reject);
      sock.bind(this.localPort, () => { sock.off('error', reject); resolve(); });
    });
    this.socket = sock;
    return sock;
  }

  #record(dir, text, peer) {
    this.log.push({ t: Date.now(), dir, text, peer });
    if (this.log.length > 100) this.log.shift();
    this.emit('traffic', this.log.at(-1));
  }

  /** Send one payload. Resolves to the reply text (or null when none expected / timed out). */
  send(payload, { waitReply = expectsReply(payload) } = {}) {
    const job = this.queue.then(async () => {
      const sock = await this.#ensureSocket();
      let replyP = null;
      if (waitReply) {
        replyP = new Promise((resolve) => {
          const timer = setTimeout(() => { this.waiter = null; resolve(null); }, this.replyTimeoutMs);
          this.waiter = (t) => { clearTimeout(timer); resolve(t); };
        });
      }
      await new Promise((resolve, reject) =>
        sock.send(Buffer.from(payload, 'ascii'), this.port, this.host, (e) => (e ? reject(e) : resolve())));
      this.#record('tx', payload, `${this.host}:${this.port}`);
      const reply = replyP ? await replyP : null;
      await new Promise((r) => setTimeout(r, this.gapMs));
      return reply;
    });
    this.queue = job.catch(() => {});
    return job;
  }

  close() {
    try { this.socket?.close(); } catch { /* already closed */ }
    this.socket = null;
  }
}
