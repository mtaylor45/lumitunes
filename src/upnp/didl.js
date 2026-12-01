import { parser, escapeXml, asArray, text } from './xml.js';

export function secondsToHms(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function hmsToSeconds(v) {
  if (!v || v === 'NOT_IMPLEMENTED') return 0;
  const parts = String(v).split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/** Build DIDL-Lite metadata for SetAVTransportURI. */
export function buildDidl({ id = '1', title, artist, album, url, mime = 'audio/mpeg', duration, art }) {
  const dur = duration ? ` duration="${secondsToHms(duration)}.000"` : '';
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" '
    + 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
    + `<item id="${escapeXml(id)}" parentID="0" restricted="1">`
    + `<dc:title>${escapeXml(title || 'Unknown')}</dc:title>`
    + (artist ? `<upnp:artist>${escapeXml(artist)}</upnp:artist><dc:creator>${escapeXml(artist)}</dc:creator>` : '')
    + (album ? `<upnp:album>${escapeXml(album)}</upnp:album>` : '')
    + (art ? `<upnp:albumArtURI>${escapeXml(art)}</upnp:albumArtURI>` : '')
    + '<upnp:class>object.item.audioItem.musicTrack</upnp:class>'
    + `<res protocolInfo="http-get:*:${escapeXml(mime)}:*"${dur}>${escapeXml(url)}</res>`
    + '</item></DIDL-Lite>';
}

/** Parse a ContentDirectory Browse Result into containers and items. */
export function parseDidl(xml) {
  if (!xml) return { containers: [], items: [] };
  const doc = parser.parse(xml)['DIDL-Lite'] || {};
  const containers = asArray(doc.container).map((c) => ({
    id: c['@id'], title: text(c.title), childCount: Number(c['@childCount'] ?? 0) || null,
  }));
  const items = asArray(doc.item).map((it) => {
    const res = asArray(it.res).find((r) => /audio|stream/i.test(r?.['@protocolInfo'] ?? '')) ?? asArray(it.res)[0];
    const proto = res?.['@protocolInfo']?.split(':') ?? [];
    return {
      id: it['@id'],
      title: text(it.title),
      artist: text(it.artist) || text(it.creator),
      album: text(it.album),
      art: text(asArray(it.albumArtURI)[0]),
      url: text(res),
      mime: proto[2] || 'audio/mpeg',
      duration: hmsToSeconds(res?.['@duration']?.split('.')[0]),
      upnpClass: text(it.class),
    };
  }).filter((i) => i.url && /audio|music|broadcast/i.test(i.upnpClass || 'audio'));
  return { containers, items };
}
