import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseFile } from 'music-metadata';

const MIME = {
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wma': 'audio/x-ms-wma',
};

/** Local music library served over HTTP so the LiteTunes renderer can pull tracks. */
export class Library {
  constructor(dir) {
    this.dir = dir;
    this.tracks = new Map();
    this.art = new Map();
    this.scanning = false;
    this.scannedAt = null;
  }

  async scan() {
    if (this.scanning) return;
    this.scanning = true;
    const next = new Map();
    const art = new Map();
    const walk = async (dir) => {
      let entries = [];
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (!e.name.startsWith('.')) await walk(full); continue; }
        const ext = path.extname(e.name).toLowerCase();
        if (!MIME[ext]) continue;
        const rel = path.relative(this.dir, full);
        const id = crypto.createHash('sha1').update(rel).digest('hex').slice(0, 16);
        const t = { id, file: full, rel, mime: MIME[ext], title: path.basename(e.name, ext), artist: '', album: path.basename(dir), duration: 0, hasArt: false };
        try {
          const md = await parseFile(full, { duration: true, skipCovers: false });
          const c = md.common;
          Object.assign(t, {
            title: c.title || t.title, artist: c.artist || c.albumartist || '', album: c.album || t.album,
            duration: Math.round(md.format.duration || 0), track: c.track?.no || 0, sampleRate: md.format.sampleRate,
          });
          const pic = c.picture?.[0];
          if (pic) { art.set(id, { data: Buffer.from(pic.data), mime: pic.format }); t.hasArt = true; }
        } catch { /* keep filename-derived metadata */ }
        next.set(id, t);
      }
    };
    try { await walk(this.dir); } finally { this.scanning = false; }
    this.tracks = next;
    this.art = art;
    this.scannedAt = Date.now();
  }

  list(q = '') {
    const needle = q.trim().toLowerCase();
    return [...this.tracks.values()]
      .filter((t) => !needle || `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(needle))
      .sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album) || (a.track || 0) - (b.track || 0) || a.title.localeCompare(b.title))
      .map(({ file, ...pub }) => pub);
  }

  get(id) { return this.tracks.get(id); }

  /** Serve a file with HTTP Range support (renderers seek with ranges). */
  serve(id, req, res) {
    const t = this.tracks.get(id);
    if (!t) { res.writeHead(404).end(); return; }
    let stat;
    try { stat = fs.statSync(t.file); } catch { res.writeHead(404).end(); return; }
    const headers = {
      'Content-Type': t.mime, 'Accept-Ranges': 'bytes',
      'transferMode.dlna.org': 'Streaming',
      'contentFeatures.dlna.org': 'DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000',
    };
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end(); return; }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(t.file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(t.file).pipe(res);
  }

  serveArt(id, res) {
    const a = this.art.get(id);
    if (!a) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': a.mime, 'Cache-Control': 'max-age=86400' }).end(a.data);
  }
}
