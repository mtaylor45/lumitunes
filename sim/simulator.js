// LiteTunes hardware simulator: UDP control channel, TCP PCM sink, and a DLNA MediaRenderer
// (SSDP + description + AVTransport/RenderingControl SOAP). Use it to try Lumitunes without the device.
//
//   node sim/simulator.js            # UDP 48899, TCP 48898, HTTP 49152, answers SSDP
//   SIM_UDP=58899 SIM_HTTP=0 node sim/simulator.js
//   SIM_UUID=uuid:… SIM_NAME='Roof (simulated)' node sim/simulator.js   # a second unit needs its own UDN
import dgram from 'node:dgram';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { parser } from '../src/upnp/xml.js';
import { hmsToSeconds, secondsToHms } from '../src/upnp/didl.js';
import { createRecorder } from './recorder.js';

export const DEFAULT_SIM_UUID = 'uuid:5a1e7e00-11fe-4000-8000-00000000c0de';
export const DEFAULT_SIM_NAME = 'LiteTunes Speaker (simulated)';

const xmlText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function startSimulator({ udpPort = 48899, tcpPort = 48898, httpPort = 49152, ssdp = true, host = '0.0.0.0', name = DEFAULT_SIM_NAME, uuid = DEFAULT_SIM_UUID, recorderLimit = 10000 } = {}) {
  // The UDN identifies the renderer in Hub#devices (UPnP map), so several sims must each have their own.
  if (typeof uuid !== 'string' || !uuid) throw new TypeError('uuid must be a non-empty string');
  if (!uuid.startsWith('uuid:')) uuid = `uuid:${uuid}`;
  name = String(name);
  const events = new EventEmitter();
  const recorder = createRecorder({ limit: recorderLimit });
  const device = { on: false, effect: 0, timer: null, relays: {}, gpio: {}, sound: false, rate: null, pcmBytes: 0, commands: [] };
  const r = { state: 'NO_MEDIA_PRESENT', uri: '', meta: '', volume: 30, startedAt: 0, offset: 0, duration: 0, calls: [] };

  // ---- UDP control channel
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', (buf, rinfo) => {
    const t = performance.now(); // must stay first: timing accuracy for the show recorder
    const cmd = buf.toString('ascii');
    const entry = recorder.record(cmd, `${rinfo.address}:${rinfo.port}`, t);
    device.commands.push(cmd);
    let reply = null;
    let m;
    if (cmd === 'FFAA MODE START BB') device.on = true;
    else if (cmd === 'FFAA MODE STOP BB') device.on = false;
    else if ((m = /^FFAA MODE CHOICE (\d\d) BB$/.exec(cmd))) device.effect = Number(m[1]);
    else if ((m = /^FFAA TIME 0(\d) BB$/.exec(cmd))) { device.timer = [1, 2, 4, 8, 12][Number(m[1])]; device.on = true; }
    else if ((m = /^FFAA RELAY (\d\d) (ON|OFF) BB$/.exec(cmd))) device.relays[Number(m[1])] = m[2] === 'ON';
    else if ((m = /^GPIO (\d+) OUT ([01])$/.exec(cmd))) { device.gpio[m[1]] = Number(m[2]); reply = 'GPIO OK'; }
    else if ((m = /^SOUND LRCLK (\d+)$/.exec(cmd))) { device.rate = Number(m[1]); reply = 'SOUND OK'; }
    else if (cmd === 'SOUND START') { device.sound = true; reply = 'SOUND OK'; }
    else if (cmd === 'SOUND STOP') { device.sound = false; reply = 'SOUND OK'; }
    if (reply) udp.send(reply, rinfo.port, rinfo.address);
    events.emit('command', cmd, entry);
  });
  await new Promise((res) => udp.bind(udpPort, host, res));

  // ---- TCP PCM sink
  const tcp = net.createServer((s) => s.on('data', (d) => { device.pcmBytes += d.length; }));
  await new Promise((res) => tcp.listen(tcpPort, host, res));

  // ---- DLNA renderer
  const position = () => (r.state === 'PLAYING' ? r.offset + (Date.now() - r.startedAt) / 1000 : r.offset);
  const tick = () => {
    if (r.state === 'PLAYING' && r.duration && position() >= r.duration) { r.state = 'STOPPED'; r.offset = 0; events.emit('ended'); }
  };
  const tickTimer = setInterval(tick, 200);
  const description = (base) => `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion>
<URLBase>${base}</URLBase><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>${xmlText(name)}</friendlyName><manufacturer>Sylvania (sim)</manufacturer><modelName>LiteTunes</modelName><UDN>${xmlText(uuid)}</UDN>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><serviceId>urn:upnp-org:serviceId:AVTransport</serviceId><controlURL>/avt</controlURL><eventSubURL>/evt</eventSubURL><SCPDURL>/avt.xml</SCPDURL></service>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><serviceId>urn:upnp-org:serviceId:RenderingControl</serviceId><controlURL>/rc</controlURL><eventSubURL>/evt</eventSubURL><SCPDURL>/rc.xml</SCPDURL></service>
</serviceList></device></root>`;
  const soapReply = (st, action, inner = '') => `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action}Response xmlns:u="${st}">${inner}</u:${action}Response></s:Body></s:Envelope>`;

  const web = http.createServer(async (req, res) => {
    const base = `http://${req.headers.host}/`;
    if (req.method === 'GET' && req.url === '/description.xml') { res.writeHead(200, { 'Content-Type': 'text/xml' }).end(description(base)); return; }
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    let body = '';
    for await (const c of req) body += c;
    const [st, action] = String(req.headers.soapaction || '').replace(/"/g, '').split('#');
    const args = parser.parse(body)?.Envelope?.Body?.[action] ?? {};
    r.calls.push({ action, args });
    events.emit('soap', action, args);
    let inner = '';
    switch (action) {
      case 'SetAVTransportURI': {
        r.uri = String(args.CurrentURI); r.meta = String(args.CurrentURIMetaData || '');
        const d = /duration="([\d:]+)/.exec(r.meta);
        r.duration = d ? hmsToSeconds(d[1]) : 0;
        r.state = 'STOPPED'; r.offset = 0; break;
      }
      case 'Play': if (r.uri) { r.state = 'PLAYING'; r.startedAt = Date.now(); } break;
      case 'Pause': r.offset = position(); r.state = 'PAUSED_PLAYBACK'; break;
      case 'Stop': r.offset = 0; r.state = r.uri ? 'STOPPED' : 'NO_MEDIA_PRESENT'; break;
      case 'Seek': r.offset = hmsToSeconds(args.Target); r.startedAt = Date.now(); break;
      case 'GetTransportInfo': tick(); inner = `<CurrentTransportState>${r.state}</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus><CurrentSpeed>1</CurrentSpeed>`; break;
      case 'GetPositionInfo': inner = `<Track>1</Track><TrackDuration>${secondsToHms(r.duration)}</TrackDuration><TrackURI>${r.uri.replace(/&/g, '&amp;')}</TrackURI><RelTime>${secondsToHms(position())}</RelTime><AbsTime>NOT_IMPLEMENTED</AbsTime>`; break;
      case 'GetVolume': inner = `<CurrentVolume>${r.volume}</CurrentVolume>`; break;
      case 'SetVolume': r.volume = Number(args.DesiredVolume); break;
      default: res.writeHead(500).end(); return;
    }
    res.writeHead(200, { 'Content-Type': 'text/xml' }).end(soapReply(st, action, inner));
  });
  await new Promise((res) => web.listen(httpPort, host, res));
  const actualHttp = web.address().port;
  const location = `http://127.0.0.1:${actualHttp}/description.xml`;

  // ---- SSDP responder
  let ssdpSock = null;
  if (ssdp) {
    try {
      ssdpSock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      ssdpSock.on('message', (msg, rinfo) => {
        const s = msg.toString();
        if (!s.startsWith('M-SEARCH') || !/MediaRenderer|ssdp:all/i.test(s)) return;
        const lan = Object.values(os.networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && !a.internal)?.address || '127.0.0.1';
        const resp = `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: http://${lan}:${actualHttp}/description.xml\r\nSERVER: Linux UPnP/1.0 LumitunesSim/1\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\nUSN: ${uuid}::urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n`;
        ssdpSock.send(resp, rinfo.port, rinfo.address);
      });
      await new Promise((res, rej) => { ssdpSock.once('error', rej); ssdpSock.bind(1900, res); });
      ssdpSock.addMembership('239.255.255.250');
    } catch { ssdpSock?.close(); ssdpSock = null; }
  }

  return {
    device, renderer: r, events, recorder, location, uuid, name,
    udpPort: udp.address().port, tcpPort: tcp.address().port, httpPort: actualHttp,
    async close() {
      clearInterval(tickTimer);
      udp.close(); ssdpSock?.close();
      await Promise.all([new Promise((x) => tcp.close(x)), new Promise((x) => { web.closeAllConnections?.(); web.close(x); })]);
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sim = await startSimulator({
    udpPort: Number(process.env.SIM_UDP ?? 48899), tcpPort: Number(process.env.SIM_TCP ?? 48898), httpPort: Number(process.env.SIM_HTTP ?? 49152),
    uuid: process.env.SIM_UUID || undefined, name: process.env.SIM_NAME || undefined,
  });
  console.log(`LiteTunes simulator "${sim.name}" (${sim.uuid}): UDP ${sim.udpPort}, PCM TCP ${sim.tcpPort}, renderer ${sim.location}`);
  sim.events.on('command', (c) => console.log('[udp]', c));
  sim.events.on('soap', (a) => a.startsWith('Get') || console.log('[dlna]', a));
}
