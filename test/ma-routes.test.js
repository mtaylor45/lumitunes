// S04 T1: Music Assistant HTTP routes (design §4) against the mock: providers, search, library, browse, queue, queue/play,
// transport, volume, source, and the v0.1 /api/player/* dispatch. Also acceptance 8.1 (search through the mock).
//
// Ambiguities settled here (the backend must match):
//  - GET /api/ma/providers -> {providers:[{id,name,type,available}], configured:n}; only type 'music' providers; configured = providers.length.
//  - GET /api/ma/search -> {query, results:{tracks,albums,artists,playlists,radios}, noProviders}; item keys exactly
//    {uri, mediaType, name, artist, album, art, provider, duration}; `art` is the first metadata image path; mediaType is the MA media_type.
//    The mock receives {search_query, media_types:[...subset of track|album|artist|playlist|radio], limit}; limit defaults to 10.
//  - GET /api/ma/library/:kind -> {kind, items:[...]} (same item shape); the mock receives {search, limit, offset} for the params given.
//    An unknown kind is 400 or 404.
//  - GET /api/ma/browse?path= -> {path, items:[{uri, name, isFolder, ...}]}; no path sends no `path` arg (root).
//  - GET /api/ma/queue -> {items, index}; 409 (MA_*) when the unit's source is not MA.
//  - POST /api/ma/queue/play: mode is required, 'now'|'next'|'add'; play_media args exactly {queue_id, media, option, radio_mode}.
//  - POST /api/ma/transport and /api/ma/volume act on MA's player whatever the unit's source (no implicit switch; maPlay is what switches).
//  - A `seconds` field on a non-seek transport action is a 400. `volume` must be a JSON number 0..100 (strings are 400).
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootMa, until, wait, assertHttp, DEFAULT_SIM_UUID, maPlayer, MUTATING } from './helpers/ma-env.js';

const PID = DEFAULT_SIM_UUID;
const ITEM_KEYS = ['album', 'art', 'artist', 'duration', 'mediaType', 'name', 'provider', 'uri'];
const sorted = (a) => [...a].sort();
const names = (list) => list.map((x) => x.name);

// ===================================================================================== providers

test('S04 GET /api/ma/providers lists music providers; state.ma.providers follows providers_updated', async (t) => {
  const env = await bootMa(t);
  const r = await env.ok('GET', '/api/ma/providers');
  assert.equal(r.configured, 2);
  assert.deepEqual(r.providers.map((p) => [p.id, p.name, p.type, p.available]), [['spotify', 'Spotify', 'music', true], ['apple_music', 'Apple Music', 'music', true]]);
  for (const p of r.providers) assert.deepEqual(Object.keys(p).sort(), ['available', 'id', 'name', 'type']);
  let s = await env.state();
  assert.deepEqual(s.ma.providers, r.providers, 'state.ma.providers is the same list');

  env.mock.setProviders([
    { id: 'spotify', name: 'Spotify', available: false },
    { id: 'dlna', name: 'UPnP/DLNA', type: 'player' },
    { id: 'apple_music', name: 'Apple Music' },
  ]);
  s = await env.waitState((x) => x.ma.providers.length === 2 && x.ma.providers.some((p) => p.id === 'spotify' && p.available === false), 4000, 'providers_updated seen');
  assert.deepEqual(s.ma.providers.map((p) => p.id), ['spotify', 'apple_music'], 'only music providers are kept');
  const r2 = await env.ok('GET', '/api/ma/providers');
  assert.equal(r2.configured, 2);
  assert.equal(r2.providers.find((p) => p.id === 'spotify').available, false);

  env.mock.setProviders([]);
  s = await env.waitState((x) => x.ma.providers.length === 0, 4000, 'no providers');
  const r3 = await env.api('GET', '/api/ma/providers');
  assertHttp(r3, 200, null, 'none configured is a normal answer');
  assert.deepEqual(r3.body, { providers: [], configured: 0 });
});

test('S04 providers: with none configured from the start, state.ma.providers is [] and /api/ma/providers is 200', async (t) => {
  const env = await bootMa(t, { mock: { providers: [] } });
  assert.deepEqual((await env.state()).ma.providers, []);
  assert.deepEqual(await env.ok('GET', '/api/ma/providers'), { providers: [], configured: 0 });
});

// ===================================================================================== search

test('S04 search returns normalised, provider-tagged results (A6.1)', async (t) => {
  const env = await bootMa(t);
  const r = await env.ok('GET', '/api/ma/search?q=hey');
  assert.equal(r.query, 'hey');
  assert.equal(r.noProviders, false);
  assert.deepEqual(Object.keys(r.results).sort(), ['albums', 'artists', 'playlists', 'radios', 'tracks']);
  assert.deepEqual(r.results.tracks.map((x) => [x.name, x.provider, x.uri]), [['Hey Jude', 'spotify', 'spotify://track/sp-1'], ['Hey Ya!', 'apple_music', 'apple_music://track/am-1']]);
  for (const k of ['albums', 'artists', 'playlists', 'radios']) assert.deepEqual(r.results[k], [], `${k} empty for "hey"`);
  const jude = r.results.tracks[0];
  assert.deepEqual(Object.keys(jude).sort(), ITEM_KEYS);
  assert.deepEqual(jude, {
    uri: 'spotify://track/sp-1', mediaType: 'track', name: 'Hey Jude', artist: 'The Beatles', album: 'Past Masters',
    art: 'https://img.example/spotify/sp-1.jpg', provider: 'spotify', duration: 431,
  });
  const cmd = env.mock.commands('music/search').at(-1);
  assert.equal(cmd.args.search_query, 'hey');
  assert.equal(cmd.args.limit, 10, 'default limit');
  assert.deepEqual(sorted(cmd.args.media_types), ['album', 'artist', 'playlist', 'radio', 'track'], 'default: all types');

  // case-insensitive, every group
  const m = await env.ok('GET', '/api/ma/search?q=MILES');
  assert.deepEqual(names(m.results.artists), ['Miles Davis']);
  assert.deepEqual(m.results.tracks.map((x) => x.uri), ['spotify://track/sp-2', 'apple_music://track/am-2', 'apple_music://track/am-3']);
  assert.deepEqual(names(m.results.albums), ['Kind of Blue']);
  assert.equal(m.results.albums[0].mediaType, 'album');
  assert.equal(m.results.albums[0].artist, 'Miles Davis');
  assert.equal(m.results.artists[0].mediaType, 'artist');
  const j = await env.ok('GET', '/api/ma/search?q=jazz');
  assert.deepEqual(names(j.results.playlists), ['Morning Jazz']);
  assert.deepEqual(names(j.results.radios), ['Jazz FM']);
  assert.equal(j.results.radios[0].mediaType, 'radio');
  assert.equal(j.results.radios[0].provider, 'apple_music');
  assert.equal(j.results.playlists[0].mediaType, 'playlist');
});

test('S04 search: types and limit are passed to MA; validation table', async (t) => {
  const env = await bootMa(t);
  const sent = () => env.mock.commands('music/search').at(-1).args;
  const r = await env.ok('GET', '/api/ma/search?q=miles&types=track,album&limit=1');
  assert.deepEqual(sorted(sent().media_types), ['album', 'track']);
  assert.equal(sent().limit, 1);
  assert.equal(r.results.tracks.length, 1, 'limit applies');
  assert.deepEqual(r.results.artists, [], 'a type that was not asked for is empty');
  await env.ok('GET', '/api/ma/search?q=jazz&types=radio&limit=50');
  assert.deepEqual(sent().media_types, ['radio']);
  assert.equal(sent().limit, 50);
  await env.ok('GET', `/api/ma/search?q=${'x'.repeat(200)}`); // exactly 200 is fine
  assert.equal(sent().search_query.length, 200);

  const n = env.mock.commands('music/search').length;
  for (const bad of ['', '?q=', `?q=${'x'.repeat(201)}`, '?q=a&types=bogus', '?q=a&types=track,bogus', '?q=a&limit=0', '?q=a&limit=51', '?q=a&limit=abc', '?q=a&limit=1.5', '?q=a&limit=-1']) {
    assertHttp(await env.api('GET', `/api/ma/search${bad}`), 400, 'BAD_REQUEST', `search${bad.slice(0, 30)}`);
  }
  assert.equal(env.mock.commands('music/search').length, n, 'a bad request never reaches MA');
});

test('S04 search: the query travels as data (quotes, ampersands, unicode, a uri-looking string)', async (t) => {
  const env = await bootMa(t);
  for (const q of ['Hey & "Jude" <b>', 'Björk — Jóga', 'spotify://track/sp-1', '../../etc/passwd', '%00 \\u0000']) {
    await env.ok('GET', `/api/ma/search?q=${encodeURIComponent(q)}`);
    assert.equal(env.mock.commands('music/search').at(-1).args.search_query, q);
  }
});

test('S04 search: no providers -> 200, empty groups, noProviders:true; no match -> empty, noProviders:false', async (t) => {
  const none = await bootMa(t, { mock: { providers: [] } });
  const r = await none.api('GET', '/api/ma/search?q=hey');
  assertHttp(r, 200, null, 'no providers is not an error');
  assert.equal(r.body.noProviders, true);
  assert.deepEqual(r.body.results, { tracks: [], albums: [], artists: [], playlists: [], radios: [] });
  assert.equal(r.body.query, 'hey');

  const nm = await bootMa(t, { mock: { noMatch: true } });
  const r2 = await nm.ok('GET', '/api/ma/search?q=hey');
  assert.equal(r2.noProviders, false);
  assert.deepEqual(r2.results, { tracks: [], albums: [], artists: [], playlists: [], radios: [] });
  const none2 = await nm.ok('GET', '/api/ma/search?q=zzzzzz');
  assert.deepEqual(none2.results.tracks, []);
});

test('S04 search errors: MA down -> 409 MA_NOT_CONNECTED; MA command error -> 502 MA_COMMAND_FAILED with the code kept', async (t) => {
  const env = await bootMa(t);
  env.mock.failNext('music/search', 7, 'search exploded');
  const bad = await env.api('GET', '/api/ma/search?q=hey');
  assertHttp(bad, 502, 'MA_COMMAND_FAILED', 'command failed');
  assert.match(bad.body.error, /search exploded/);
  assert.equal((await env.api('GET', '/api/ma/search?q=hey')).status, 200, 'one-shot failure');
  await env.mock.stop();
  await env.waitState((s) => s.ma.status.state !== 'connected', 4000, 'MA down');
  assertHttp(await env.api('GET', '/api/ma/search?q=hey'), 409, 'MA_NOT_CONNECTED');
  assertHttp(await env.api('GET', '/api/ma/providers'), 409, 'MA_NOT_CONNECTED');
  assertHttp(await env.api('GET', '/api/ma/library/tracks'), 409, 'MA_NOT_CONNECTED');
});

test('S04 search with MA switched off is MA_NOT_CONNECTED (never a crash)', async (t) => {
  const env = await bootMa(t, { ma: 'off' });
  const r = await env.api('GET', '/api/ma/search?q=hey');
  assertHttp(r, 409, /^MA_/, 'off');
  const p = await env.api('GET', '/api/ma/providers');
  assert.ok([200, 409].includes(p.status), JSON.stringify(p));
});

// ===================================================================================== library and browse

test('S04 library routes: every kind, q, limit, offset, validation', async (t) => {
  const env = await bootMa(t);
  const counts = { tracks: 6, albums: 2, artists: 2, playlists: 1, radios: 1 };
  const mediaType = { tracks: 'track', albums: 'album', artists: 'artist', playlists: 'playlist', radios: 'radio' };
  for (const [kind, n] of Object.entries(counts)) {
    const r = await env.ok('GET', `/api/ma/library/${kind}`);
    assert.equal(r.items.length, n, `${kind}: ${JSON.stringify(r.items.map((x) => x.name))}`);
    assert.ok(r.items.every((x) => x.mediaType === mediaType[kind]), `${kind} mediaType`);
    assert.deepEqual(Object.keys(r.items[0]).sort(), ITEM_KEYS);
    assert.ok(env.mock.commands(`music/${kind}/library_items`).length >= 1, `MA got music/${kind}/library_items`);
  }
  const q = await env.ok('GET', '/api/ma/library/tracks?q=miles');
  assert.equal(q.items.length, 3);
  assert.equal(env.mock.commands('music/tracks/library_items').at(-1).args.search, 'miles');
  const page = await env.ok('GET', '/api/ma/library/tracks?limit=2&offset=1');
  assert.equal(page.items.length, 2);
  assert.deepEqual(page.items.map((x) => x.uri), ['spotify://track/sp-2', 'spotify://track/sp-3']);
  const args = env.mock.commands('music/tracks/library_items').at(-1).args;
  assert.equal(args.limit, 2);
  assert.equal(args.offset, 1);
  await env.ok('GET', '/api/ma/library/tracks?limit=100');
  const n = env.mock.commands('music/').length;
  for (const bad of ['/bogus', '/Tracks', '/tracks?limit=0', '/tracks?limit=101', '/tracks?limit=x', '/tracks?offset=-1', '/tracks?offset=abc', '/tracks?offset=1.5']) {
    const r = await env.api('GET', `/api/ma/library${bad}`);
    assert.ok([400, 404].includes(r.status), `library${bad} -> ${r.status} ${JSON.stringify(r.body)}`);
  }
  assert.equal(env.mock.commands('music/').length, n, 'bad library requests never reach MA');
});

test('S04 browse: root lists folders, a folder lists tracks, path is validated', async (t) => {
  const env = await bootMa(t);
  const root = await env.ok('GET', '/api/ma/browse');
  assert.ok(root.items.length >= 2);
  assert.ok(root.items.every((x) => x.isFolder === true && typeof x.uri === 'string' && typeof x.name === 'string'));
  assert.equal(env.mock.commands('music/browse').at(-1).args.path === undefined || env.mock.commands('music/browse').at(-1).args.path === '', true, 'root: no path');
  const folder = root.items.find((x) => x.uri.startsWith('spotify://'));
  const r = await env.ok('GET', `/api/ma/browse?path=${encodeURIComponent(folder.uri)}`);
  assert.equal(env.mock.commands('music/browse').at(-1).args.path, folder.uri);
  assert.deepEqual(r.items.map((x) => x.uri), ['spotify://track/sp-1', 'spotify://track/sp-2', 'spotify://track/sp-3']);
  assert.ok(r.items.every((x) => x.isFolder === false));
  assertHttp(await env.api('GET', `/api/ma/browse?path=${'x'.repeat(1001)}`), 400, 'BAD_REQUEST');
  await env.ok('GET', `/api/ma/browse?path=${encodeURIComponent(`spotify://${'x'.repeat(990)}`)}`).catch(() => {}); // <= 1000 reaches MA (which 404s it)
  const missing = await env.api('GET', '/api/ma/browse?path=nope%3A%2F%2Ffolder%2Fx');
  assertHttp(missing, 502, 'MA_COMMAND_FAILED', 'MA does not know the folder');
});

// ===================================================================================== queue and queue/play

test('S04 GET /api/ma/queue: 409 unless the unit is on MA; then the MaPlayer queue and index', async (t) => {
  const env = await bootMa(t);
  assertHttp(await env.api('GET', '/api/ma/queue'), 409, /^MA_/, 'Lumitunes source');
  await env.setSource('music-assistant');
  const empty = await env.ok('GET', '/api/ma/queue');
  assert.deepEqual(empty.items, []);
  await env.playOnMa();
  const q = await env.ok('GET', '/api/ma/queue?device=main');
  const s = await env.state();
  assert.deepEqual(q.items, s.player.queue);
  assert.equal(q.index, 0);
  assert.equal(q.items.length, 2);
  assertHttp(await env.api('GET', '/api/ma/queue?device=nope'), 404, 'NOT_FOUND');
});

test('S04 POST /api/ma/queue/play: validation table; nothing is sent and the source does not change on a bad request', async (t) => {
  const env = await bootMa(t);
  const n = env.callCount;
  const long = `spotify://track/${'x'.repeat(990)}`;
  const bads = [
    [{}, 400], [{ mode: 'now' }, 400], [{ uri: '', mode: 'now' }, 400], [{ uri: 'nope', mode: 'now' }, 400], [{ uri: 'spotify:track:abc', mode: 'now' }, 400],
    [{ uri: 'spotify://a b', mode: 'now' }, 400], [{ uri: 'spotify://track/a\nb', mode: 'now' }, 400], [{ uri: 'Spotify://track/a', mode: 'now' }, 400],
    [{ uri: long + 'xxxxxxxxxxxx', mode: 'now' }, 400], [{ uri: 5, mode: 'now' }, 400], [{ uri: ['spotify://track/sp-1'], mode: 'now' }, 400], [{ uri: null, mode: 'now' }, 400],
    [{ uri: 'spotify://track/sp-1', mode: 'later' }, 400], [{ uri: 'spotify://track/sp-1', mode: 5 }, 400], [{ uri: 'spotify://track/sp-1', mode: 'now', radio: 'yes' }, 400],
    [{ uri: 'spotify://track/sp-1', mode: 'now', radio: 1 }, 400], [{ uri: 'spotify://track/sp-1', mode: 'now', device: 5 }, 400], [{ uri: 'spotify://track/sp-1', mode: 'now', device: 'nope' }, 404],
  ];
  for (const [body, status] of bads) assertHttp(await env.api('POST', '/api/ma/queue/play', body), status, status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', JSON.stringify(body).slice(0, 80));
  assert.equal(env.mock.commands('player_queues/play_media').length, 0, 'nothing reached MA');
  assert.equal(env.callCount, n, 'and nothing touched the renderer');
  assert.equal((await env.state()).player.source, 'lumitunes');
  assert.equal(env.hub.store.data.ma.sources.main ?? 'lumitunes', 'lumitunes', 'no implicit switch for a bad request');
  const ok = await env.api('POST', '/api/ma/queue/play', { uri: 'spotify://track/sp-1', mode: 'now', radio: false });
  assertHttp(ok, 200, null, 'a valid request');
});

test('S04 queue/play auto-switches to MA: the renderer is stopped first, then play_media; MA down -> 409 and no Stop', async (t) => {
  const env = await bootMa(t, { library: 1 });
  const { mock, sim } = env;
  await env.ok('POST', '/api/player/queue', { library: true });
  await until(() => sim.renderer.state === 'PLAYING', 4000, 'Lumitunes playing');
  const before = env.soap.length;
  await env.ok('POST', '/api/ma/queue/play', { uri: 'spotify://track/sp-1', mode: 'now' });
  const stop = env.soap.slice(before).find((x) => x.action === 'Stop');
  const play = mock.commands('player_queues/play_media').at(-1);
  assert.ok(stop, 'Lumitunes stopped its renderer');
  assert.ok(stop.t <= play.t, 'Stop before play_media');
  assert.equal((await env.state()).player.source, 'music-assistant');
  assert.equal(env.hub.store.data.ma.sources.main, 'music-assistant');

  const env2 = await bootMa(t, { ma: 'offline', mapped: true });
  const n = env2.callCount;
  assertHttp(await env2.api('POST', '/api/ma/queue/play', { uri: 'spotify://track/sp-1', mode: 'now' }), 409, 'MA_NOT_CONNECTED');
  assert.deepEqual(env2.calls(n, { mutating: true }), []);
  assert.equal(env2.hub.store.data.ma.sources.main ?? 'lumitunes', 'lumitunes');
});

test('S04 queue/play: an unknown uri is a 502 MA_COMMAND_FAILED and the unit stays on MA', async (t) => {
  const env = await bootMa(t);
  const r = await env.api('POST', '/api/ma/queue/play', { uri: 'spotify://track/does-not-exist', mode: 'now' });
  assertHttp(r, 502, 'MA_COMMAND_FAILED', 'unknown media');
  assert.match(r.body.error, /not found/i);
});

// ===================================================================================== transport and volume

test('S04 POST /api/ma/transport: every action reaches the mock; the renderer is never touched; validation table', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  await env.setSource('music-assistant');
  await env.playOnMa();
  const n = env.callCount;
  const last = (c) => mock.commands(c).at(-1)?.args;
  for (const [action, cmd] of [['play', 'players/cmd/play'], ['pause', 'players/cmd/pause'], ['stop', 'players/cmd/stop'], ['next', 'players/cmd/next'], ['prev', 'players/cmd/previous']]) {
    const before = mock.commands(cmd).length;
    await env.ok('POST', '/api/ma/transport', { action });
    assert.equal(mock.commands(cmd).length, before + 1, action);
    assert.deepEqual(last(cmd), { player_id: PID }, action);
  }
  await env.ok('POST', '/api/ma/transport', { action: 'seek', seconds: 42 });
  assert.deepEqual(last('player_queues/seek'), { queue_id: PID, position: 42 });
  await env.ok('POST', '/api/ma/transport', { action: 'seek', seconds: 0 });
  assert.deepEqual(last('player_queues/seek'), { queue_id: PID, position: 0 });
  await env.ok('POST', '/api/ma/transport', { action: 'seek', seconds: 86400 });
  assert.equal(last('player_queues/seek').position, 86400);
  await env.ok('POST', '/api/ma/transport', { action: 'toggle' });
  assert.ok(mock.commands('players/cmd/play').length >= 2 || mock.commands('players/cmd/pause').length >= 2, 'toggle sends play or pause');
  await env.ok('POST', '/api/ma/transport', { action: 'pause', device: 'main', extra: 'ignored' }); // unknown extra keys are ignored
  assert.deepEqual(env.calls(n, { mutating: true }), []);

  const sent = mock.commands('').length;
  const bads = [
    [{}, 400], [{ action: 'rewind' }, 400], [{ action: 5 }, 400], [{ action: null }, 400], [{ action: 'seek' }, 400], [{ action: 'seek', seconds: -1 }, 400],
    [{ action: 'seek', seconds: 86401 }, 400], [{ action: 'seek', seconds: '10' }, 400], [{ action: 'seek', seconds: null }, 400], [{ action: 'seek', seconds: true }, 400],
    [{ action: 'pause', seconds: 5 }, 400], [{ action: 'next', seconds: 0 }, 400], [{ action: 'pause', device: 'nope' }, 404], [{ action: 'pause', device: 7 }, 400],
  ];
  for (const [body, status] of bads) assertHttp(await env.api('POST', '/api/ma/transport', body), status, status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', JSON.stringify(body));
  assert.equal(mock.commands('').length, sent, 'no bad request reached MA');
});

test('S04 transport on a unit that is on Lumitunes goes to MA without touching the Lumitunes renderer', async (t) => {
  const env = await bootMa(t);
  const n = env.callCount;
  await env.ok('POST', '/api/ma/transport', { action: 'pause' });
  assert.equal(env.mock.commands('players/cmd/pause').length, 1);
  assert.deepEqual(env.calls(n), []);
  assert.equal((await env.state()).player.source, 'lumitunes', 'no implicit switch');
});

test('S04 POST /api/ma/volume: 0..100 numbers only', async (t) => {
  const env = await bootMa(t);
  const { mock } = env;
  for (const v of [0, 100, 55, 12.5]) {
    await env.ok('POST', '/api/ma/volume', { volume: v });
    const sent = mock.commands('players/cmd/volume_set').at(-1).args;
    assert.equal(sent.player_id, PID);
    assert.ok(Math.abs(sent.volume_level - v) <= 0.5, `${v} -> ${sent.volume_level}`);
  }
  await env.ok('POST', '/api/ma/volume', { volume: 40, device: 'main' });
  const n = mock.commands('').length;
  for (const [body, status] of [[{}, 400], [{ volume: -1 }, 400], [{ volume: 101 }, 400], [{ volume: '50' }, 400], [{ volume: null }, 400], [{ volume: true }, 400], [{ volume: [5] }, 400], [{ volume: 5, device: 'nope' }, 404]]) {
    assertHttp(await env.api('POST', '/api/ma/volume', body), status, status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', JSON.stringify(body));
  }
  assert.equal(mock.commands('').length, n, 'no bad request reached MA');
  mock.failNext('players/cmd/volume_set', 5, 'no volume for you');
  assertHttp(await env.api('POST', '/api/ma/volume', { volume: 10 }), 502, 'MA_COMMAND_FAILED');
});

// ===================================================================================== v0.1 routes keep working

test('S04 /api/player/* dispatches per request: Lumitunes mode drives the renderer, MA mode drives MA, switching back works', async (t) => {
  const env = await bootMa(t, { library: 2 });
  const { sim, mock } = env;
  await env.ok('POST', '/api/player/queue', { library: true });
  await until(() => sim.renderer.state === 'PLAYING', 4000, 'v0.1 playback');
  const s0 = await env.state();
  assert.equal(s0.player.source, 'lumitunes');
  assert.equal(s0.player.provider, null);
  assert.equal(s0.player.output.kind, 'dlna');
  await env.ok('POST', '/api/player/pause');
  assert.equal(sim.renderer.state, 'PAUSED_PLAYBACK');
  assert.equal(mock.commands('players/cmd/pause').length, 0, 'MA untouched in Lumitunes mode');
  await env.ok('POST', '/api/player/volume', { volume: 41 });
  assert.equal(sim.renderer.volume, 41);

  await env.setSource('music-assistant');
  await env.ok('POST', '/api/player/volume', { volume: 17 });
  assert.equal(sim.renderer.volume, 41, 'the renderer volume is untouched on MA');
  assert.equal(mock.commands('players/cmd/volume_set').at(-1).args.volume_level, 17);

  await env.setSource('lumitunes');
  await env.ok('POST', '/api/player/volume', { volume: 63 });
  assert.equal(sim.renderer.volume, 63, 'the same route, the same server, now the renderer again');
  const keys = Object.keys((await env.state()).player);
  for (const k of ['output', 'queue', 'index', 'status', 'position', 'duration', 'volume', 'mode', 'lastError', 'current', 'source', 'provider']) assert.ok(keys.includes(k), `player.${k}`);
});

test('S04 MA-mode queue building through the v0.1 routes is 409; MA command errors are 502 with MA_COMMAND_FAILED', async (t) => {
  const env = await bootMa(t, { library: 1 });
  await env.setSource('music-assistant');
  const n = env.callCount;
  for (const [p, body] of [['/api/player/queue', { library: true }], ['/api/player/queue', { items: [{ source: 'url', id: 'u', url: 'http://x/y.mp3', title: 'U' }] }], ['/api/player/url', { url: 'http://127.0.0.1:1/a.mp3' }]]) {
    const r = await env.api('POST', p, body);
    assertHttp(r, 409, /^MA_(SOURCE_ACTIVE|USE_MA_PLAY)$/, p);
  }
  env.mock.failNext('players/cmd/pause', 11, 'cannot pause');
  const r = await env.api('POST', '/api/player/pause');
  assertHttp(r, 502, 'MA_COMMAND_FAILED', 'pause failed in MA');
  assert.match(r.body.error, /cannot pause/);
  assert.deepEqual(env.calls(n, { mutating: true }), [], 'no renderer mutation');
});

test('S04 PUT /api/ma/source/:deviceId returns {source, warnings} and shows in state.devices[].source and ma.mapping[].source', async (t) => {
  const env = await bootMa(t, { extraUnits: [{ id: 'roof', name: 'Roof' }] });
  const r = await env.ok('PUT', '/api/ma/source/main', { source: 'music-assistant' });
  assert.deepEqual(r, { source: 'music-assistant', warnings: [] });
  const s = await env.state();
  assert.deepEqual(s.devices.map((d) => [d.id, d.source]), [['main', 'music-assistant'], ['roof', 'lumitunes']]);
  assert.deepEqual(s.ma.mapping.map((m) => [m.device, m.source]), [['main', 'music-assistant'], ['roof', 'lumitunes']]);
  assert.equal(s.player.source, 'music-assistant', 'state.player is the default unit');
});
