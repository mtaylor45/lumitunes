import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Colours sampled from the original app's ten "Light Function" buttons (top, bottom).
const ORIGINAL_EFFECT_COLORS = [
  ['#fea022', '#f29443'], ['#f49f60', '#e85f9e'], ['#f5cf14', '#9ec927'], ['#13cbf7', '#1888cb'],
  ['#1e6d55', '#1c489d'], ['#f0056a', '#b20f62'], ['#332ab3', '#564498'], ['#f5ded7', '#f6b59d'],
  ['#7fc70d', '#949b25'], ['#9a419c', '#4e204f'],
];

export const defaults = () => ({
  device: { name: 'LiteTunes', host: '10.10.10.254', port: 48899, localPort: 48899, tcpPort: 48898 },
  publicBaseUrl: '',
  output: { kind: 'auto', location: '' }, // auto | dlna | pcm
  effects: ORIGINAL_EFFECT_COLORS.map((colors, i) => ({ n: i + 1, name: `Effect ${i + 1}`, colors, favorite: false })),
  relays: Array.from({ length: 6 }, (_, i) => ({ ch: i + 1, name: `Socket ${i + 1}`, enabled: i < 2 })),
  showGpio: false,
  stations: [
    { id: 'somafm-groovesalad', name: 'SomaFM Groove Salad', url: 'https://ice1.somafm.com/groovesalad-128-mp3' },
    { id: 'somafm-dronezone', name: 'SomaFM Drone Zone', url: 'https://ice1.somafm.com/dronezone-128-mp3' },
  ],
  scenes: [
    { id: 'party', name: 'Party', icon: '🎉', actions: [{ type: 'power', on: true }, { type: 'effect', n: 6 }, { type: 'volume', value: 60 }, { type: 'play', source: 'library-shuffle' }] },
    { id: 'relax', name: 'Relax', icon: '🌙', actions: [{ type: 'power', on: true }, { type: 'effect', n: 7 }, { type: 'volume', value: 25 }] },
    { id: 'all-off', name: 'All off', icon: '⏻', actions: [{ type: 'stop' }, { type: 'power', on: false }, { type: 'relaysAll', on: false }] },
  ],
  schedules: [
    { id: 'wake', name: 'Gentle wake-up', enabled: false, time: '07:00', days: [1, 2, 3, 4, 5],
      actions: [{ type: 'power', on: true }, { type: 'effect', n: 1 }, { type: 'volume', value: 5 }, { type: 'play', source: 'library-shuffle' }, { type: 'volumeRamp', to: 40, minutes: 10 }] },
  ],
});

export class Store {
  constructor(dir) {
    this.file = path.join(dir, 'lumitunes.json');
    fs.mkdirSync(dir, { recursive: true });
    // Fall back to the pre-rename file (lumitune.json); the next save writes lumitunes.json.
    const legacy = path.join(dir, 'lumitune.json');
    const source = !fs.existsSync(this.file) && fs.existsSync(legacy) ? legacy : this.file;
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(source, 'utf8')); } catch { /* first run */ }
    const d = defaults();
    this.data = { ...d, ...saved, device: { ...d.device, ...saved.device }, output: { ...d.output, ...saved.output } };
    this.timer = null;
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }

  flush() {
    clearTimeout(this.timer);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  static id() { return crypto.randomUUID().slice(0, 8); }
}
