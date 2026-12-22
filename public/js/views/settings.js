// Settings view: appearance, device, sockets, music, advanced.
import { esc, S, ui, api, post, toast } from '../core.js';
import { icon } from '../icons.js';
import { registerView, registerActions, registerForm, renderView } from '../render.js';
import { multi } from '../target.js';
import { devicesCard } from './devices.js';
import { maCard, maInput, maMapChange } from './ma.js';
import { clockCard } from './about.js';

function deviceCard(d) {
  return `<h2>Device</h2>
    <form class="card stack" data-form="device">
      <label class="form-field"><span>Name</span><input type="text" name="name" value="${esc(d.name)}"></label>
      <div class="grid cols-2">
        <label class="form-field"><span>Device IP</span><input type="text" name="host" value="${esc(d.host)}" inputmode="decimal"></label>
        <label class="form-field"><span>UDP port</span><input type="number" name="port" value="${d.port}"></label>
        <label class="form-field"><span>Local UDP port</span><input type="number" name="localPort" value="${d.localPort}"></label>
        <label class="form-field"><span>PCM TCP port</span><input type="number" name="tcpPort" value="${d.tcpPort}"></label>
      </div>
      <p class="note">Default is <b>10.10.10.254</b>, the address the speaker uses for its own WiFi network. The server running Lumitunes has to be able to reach it: join that network, or bridge the speaker to your home WiFi.</p>
      <button class="btn" type="submit">Save</button>
      <button type="button" class="btn btn-plain" data-act="addDevice">${icon('plus')}<span>Add another LiteTunes</span></button>
    </form>`;
}

// Appearance (Lightwright section 12): theme, glass and motion, kept on this device by lightwright-ui.js.
export const LOOKS = [
  ['theme', 'Theme', [['auto', 'Auto'], ['day', 'Light'], ['night', 'Dark']], 'Auto follows your device.'],
  ['glass', 'Glass', [['clear', 'Clear'], ['solid', 'Solid']], 'Solid turns off the see-through bars, for legibility.'],
  ['motion', 'Reduce motion', [['auto', 'Auto'], ['reduce', 'On'], ['full', 'Off']], 'Auto follows your device. On stops slides and springs in Lumitunes.'],
];
const lookOf = (name) => globalThis.LW?.get?.(name) ?? { theme: 'night', glass: 'clear', motion: 'auto' }[name];
export function appearanceCard() {
  return `<h2>Appearance</h2>
    <div class="card stack">${LOOKS.map(([name, label, opts, hint]) => {
      const cur = lookOf(name);
      return `<div class="look"><p class="subhead semibold" id="look-${name}">${label}</p>
        <div class="segmented" role="radiogroup" aria-labelledby="look-${name}" data-rove>${opts.map(([v, l]) => `<button type="button" role="radio" aria-checked="${cur === v}" tabindex="${cur === v ? 0 : -1}" data-act="look" data-look="${name}" data-value="${v}" data-row="look-${name}-${v}">${l}</button>`).join('')}</div>
        <p class="footnote muted">${hint}</p></div>`;
    }).join('')}</div>`;
}

function viewSettings() {
  const d = S.device;
  return `<h1 class="large-title page-title">Settings</h1>
    ${appearanceCard()}
    ${multi() ? devicesCard() : deviceCard(d)}
    <h2>Sockets</h2>
    <div class="card stack">${S.relays.map((r) => `<div class="row"><input type="text" value="${esc(r.name)}" data-relay-name="${r.ch}" aria-label="Socket ${r.ch} name">
      <button class="switch" role="switch" aria-checked="${r.enabled}" aria-label="Show socket ${r.ch}" data-act="relayEnabled" data-ch="${r.ch}"><span></span></button></div>`).join('')}</div>
    <h2>Music</h2>
    <div class="card stack">
      <div class="row between"><div><div class="semibold">Local library</div><div class="muted small">${S.library.count} songs${S.library.scannedAt ? ` · scanned ${new Date(S.library.scannedAt).toLocaleString()}` : ''}</div></div><button class="btn" data-act="rescan">${icon('refresh')} Rescan</button></div>
      <label class="form-field"><span>Media URL the speaker uses to reach this server (leave blank to detect it automatically)</span><input type="url" data-setting="publicBaseUrl" value="${esc(S.settings.publicBaseUrl)}" placeholder="${esc(S.settings.baseUrl)}"></label>
      <button class="btn" data-act="sheet" data-sheet="output">${icon('speaker')} Speakers &amp; outputs</button>
    </div>
    ${maCard()}
    ${clockCard()}
    <h2>Advanced</h2>
    <div class="card stack">
      <div class="row between"><span>Show GPIO controls</span><button class="switch" role="switch" aria-checked="${S.showGpio}" data-act="showGpio" aria-label="Show GPIO"><span></span></button></div>
      ${S.showGpio ? `<div class="grid cols-2">${[14, 16, 22].map((pin) => `<div class="row"><span class="grow">GPIO ${pin}</span><button class="btn" data-act="gpio" data-pin="${pin}" data-v="1">High</button><button class="btn" data-act="gpio" data-pin="${pin}" data-v="0">Low</button></div>`).join('')}</div>` : ''}
      <form class="row" data-form="raw"><input type="text" name="command" placeholder="FFAA MODE START BB" aria-label="Raw command"><button class="btn" type="submit">Send</button></form>
      <div class="log" aria-label="Device traffic">${S.traffic.slice().reverse().map((l) => `<div class="${l.dir}">${new Date(l.t).toLocaleTimeString()} ${l.dir === 'tx' ? '→' : '←'} ${esc(l.text)}</div>`).join('') || '<span class="muted">No traffic yet</span>'}</div>
    </div>
    <h2>About</h2>
    <a class="card row between link-row" href="#about"><span><span class="semibold">About Lumitunes</span><br><span class="muted small">Version, updates, source code</span></span>${icon('info')}</a>`;
}

// Delegated change handler, called from app.js.
export async function handleChange(el) {
    if ('maMap' in el.dataset) return maMapChange(el);
    if (el.dataset.relayName) await api('PUT', `/api/relay-config/${el.dataset.relayName}`, { name: el.value });
    if (el.dataset.setting) await api('PUT', '/api/settings', { [el.dataset.setting]: el.value });
}

// Delegated input handler (every keystroke), called from app.js. Only the MA form uses it.
export function handleInput(el) { maInput(el); }

registerView('settings', viewSettings);
registerActions({
  look: (d) => { if (!LOOKS.some(([n, , o]) => n === d.look && o.some(([v]) => v === d.value))) return; globalThis.LW?.set?.(d.look, d.value); ui.focusRow = `look-${d.look}-${d.value}`; renderView(); },
});
registerForm('device', async (f) => {
      const v = Object.fromEntries(new FormData(f));
      await api('PUT', '/api/settings', { device: { name: v.name, host: v.host, port: Number(v.port), localPort: Number(v.localPort), tcpPort: Number(v.tcpPort) } });
      toast('Device settings saved');
});
registerForm('raw', async (f) => { const r = await post('/api/raw', { command: f.command.value }); toast(r.reply ? `Reply: ${r.reply}` : 'Sent'); });
registerActions({
  relayEnabled: (d) => { const r = S.relays[d.ch - 1]; return api('PUT', `/api/relay-config/${d.ch}`, { enabled: !r.enabled }); },
  rescan: () => { toast('Rescanning library…'); return post('/api/library/rescan'); },
  showGpio: () => api('PUT', '/api/settings', { showGpio: !S.showGpio }),
  gpio: async (d) => { const r = await post('/api/gpio', { pin: Number(d.pin), value: Number(d.v) }); toast(r.reply || 'No reply from device', !r.reply || r.reply.includes('NOK')); },
});
