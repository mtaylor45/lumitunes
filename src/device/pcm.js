import net from 'node:net';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { commands, snapSampleRate } from './commands.js';

/**
 * Experimental: the legacy "WiFi Media Player" raw-PCM path (docs/PROTOCOL.md §3).
 * Decodes with ffmpeg to s16le stereo and streams it over TCP 48898.
 */
export class PcmStreamer extends EventEmitter {
  constructor(client, { tcpPort = 48898, ffmpeg = 'ffmpeg' } = {}) {
    super();
    this.client = client;
    this.tcpPort = tcpPort;
    this.ffmpeg = ffmpeg;
    this.proc = null;
    this.sock = null;
    this.startedAt = 0;
    this.offset = 0;
  }

  get playing() { return !!this.proc; }
  get position() { return this.proc ? this.offset + (Date.now() - this.startedAt) / 1000 : this.offset; }

  async play(input, { seek = 0, sampleRate = 44100 } = {}) {
    await this.stop({ silent: true });
    const rate = snapSampleRate(sampleRate);
    await this.client.send(commands.soundRate(rate));
    await this.client.send(commands.soundStart());
    const sock = net.connect({ host: this.client.host, port: this.tcpPort, timeout: 5000 });
    await new Promise((resolve, reject) => { sock.once('connect', resolve); sock.once('error', reject); });
    sock.setTimeout(0);
    const args = ['-hide_banner', '-loglevel', 'error', '-re'];
    if (seek > 0) args.push('-ss', String(seek));
    args.push('-i', input, '-f', 's16le', '-acodec', 'pcm_s16le', '-ac', '2', '-ar', String(rate), 'pipe:1');
    const proc = spawn(this.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.pipe(sock);
    proc.stderr.on('data', (d) => this.emit('log', d.toString()));
    sock.on('error', () => proc.kill('SIGKILL'));
    proc.on('exit', (code) => {
      const natural = this.proc === proc;
      this.proc = null;
      sock.end();
      if (natural) {
        this.client.send(commands.soundStop()).catch(() => {});
        this.emit(code === 0 ? 'ended' : 'error', code);
      }
    });
    Object.assign(this, { proc, sock, startedAt: Date.now(), offset: seek });
  }

  async pause() {
    const pos = this.position;
    await this.stop({ silent: true });
    this.offset = pos;
  }

  async stop({ silent = false } = {}) {
    const proc = this.proc;
    this.proc = null;
    if (proc) proc.kill('SIGKILL');
    this.sock?.destroy();
    this.sock = null;
    if (!silent || proc) await this.client.send(commands.soundStop()).catch(() => {});
    if (!silent) this.offset = 0;
  }
}
