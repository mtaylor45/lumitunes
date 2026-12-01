import { parser, escapeXml } from './xml.js';
import { buildDidl, hmsToSeconds, secondsToHms } from './didl.js';

export const ST = {
  AVT: 'urn:schemas-upnp-org:service:AVTransport:1',
  RC: 'urn:schemas-upnp-org:service:RenderingControl:1',
  CD: 'urn:schemas-upnp-org:service:ContentDirectory:1',
};

export class UpnpError extends Error {}

export async function soap(controlUrl, serviceType, action, args = {}, timeoutMs = 5000) {
  const body = Object.entries(args).map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`).join('');
  const envelope = '<?xml version="1.0" encoding="utf-8"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
    + `<s:Body><u:${action} xmlns:u="${serviceType}">${body}</u:${action}></s:Body></s:Envelope>`;
  const res = await fetch(controlUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${serviceType}#${action}"` },
    body: envelope,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const xml = await res.text();
  const doc = parser.parse(xml)?.Envelope?.Body ?? {};
  if (!res.ok || doc.Fault) {
    const err = doc.Fault?.detail?.UPnPError;
    throw new UpnpError(`${action} failed: ${err?.errorDescription || err?.errorCode || res.status}`);
  }
  return doc[`${action}Response`] ?? {};
}

/** Thin wrapper over a discovered renderer (device description already resolved). */
export class Renderer {
  constructor(desc) {
    this.desc = desc;
    this.avt = desc.services[ST.AVT];
    this.rc = desc.services[ST.RC];
  }

  #avt(action, args = {}) { return soap(this.avt, ST.AVT, action, { InstanceID: 0, ...args }); }
  #rc(action, args = {}) { return soap(this.rc, ST.RC, action, { InstanceID: 0, ...args }); }

  setUri(track) {
    return this.#avt('SetAVTransportURI', { CurrentURI: track.url, CurrentURIMetaData: buildDidl(track) });
  }
  play() { return this.#avt('Play', { Speed: 1 }); }
  pause() { return this.#avt('Pause'); }
  stop() { return this.#avt('Stop'); }
  seek(seconds) { return this.#avt('Seek', { Unit: 'REL_TIME', Target: secondsToHms(seconds).padStart(8, '0') }); }

  async transportState() {
    const r = await this.#avt('GetTransportInfo');
    return String(r.CurrentTransportState || 'UNKNOWN');
  }
  async position() {
    const r = await this.#avt('GetPositionInfo');
    return { position: hmsToSeconds(r.RelTime), duration: hmsToSeconds(r.TrackDuration), uri: String(r.TrackURI || '') };
  }
  async getVolume() {
    if (!this.rc) return null;
    const r = await this.#rc('GetVolume', { Channel: 'Master' });
    return Number(r.CurrentVolume);
  }
  setVolume(v) {
    if (!this.rc) return Promise.resolve();
    return this.#rc('SetVolume', { Channel: 'Master', DesiredVolume: Math.round(Math.min(100, Math.max(0, v))) });
  }
}

/** ContentDirectory browsing of a DLNA media server. */
export async function browse(desc, objectId = '0', start = 0, count = 200) {
  const r = await soap(desc.services[ST.CD], ST.CD, 'Browse', {
    ObjectID: objectId, BrowseFlag: 'BrowseDirectChildren', Filter: '*',
    StartingIndex: start, RequestedCount: count, SortCriteria: '',
  }, 10000);
  return { result: String(r.Result || ''), total: Number(r.TotalMatches || 0) };
}
