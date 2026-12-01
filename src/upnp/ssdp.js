import dgram from 'node:dgram';
import { parser, asArray, text } from './xml.js';

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

/** Fetch and normalise a UPnP device description. */
export async function describe(location) {
  const res = await fetch(location, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`description ${res.status}`);
  const root = parser.parse(await res.text()).root;
  const base = text(root.URLBase) || location;
  const device = root.device;
  const services = {};
  const collect = (dev) => {
    for (const s of asArray(dev?.serviceList?.service)) {
      services[text(s.serviceType)] = new URL(text(s.controlURL), base).href;
    }
    for (const child of asArray(dev?.deviceList?.device)) collect(child);
  };
  collect(device);
  const type = text(device.deviceType);
  return {
    id: text(device.UDN) || location,
    name: text(device.friendlyName) || new URL(location).hostname,
    manufacturer: text(device.manufacturer),
    model: text(device.modelName),
    type,
    kind: /MediaRenderer/.test(type) ? 'renderer' : /MediaServer/.test(type) ? 'server' : 'other',
    location,
    services,
  };
}

/** M-SEARCH for renderers and servers. Resolves to described devices. */
export async function discover({ timeoutMs = 3000, iface } = {}) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const locations = new Set();
  sock.on('message', (msg) => {
    const m = /^location:\s*(.+)$/im.exec(msg.toString());
    if (m) locations.add(m[1].trim());
  });
  await new Promise((resolve) => sock.bind(0, iface, resolve));
  try { sock.setMulticastTTL(4); } catch { /* ignore */ }
  for (const st of ['urn:schemas-upnp-org:device:MediaRenderer:1', 'urn:schemas-upnp-org:device:MediaServer:1']) {
    const msg = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`);
    for (let i = 0; i < 2; i++) sock.send(msg, SSDP_PORT, SSDP_ADDR, () => {});
  }
  await new Promise((r) => setTimeout(r, timeoutMs));
  sock.close();
  const results = await Promise.allSettled([...locations].map(describe));
  return results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}
