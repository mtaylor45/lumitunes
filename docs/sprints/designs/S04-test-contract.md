# S04 contracts settled by the tests (T1)

The backend must match these. They extend `designs/S04.md`.

## Source switching
- `PUT /api/ma/source/:device` → `{source, warnings}`. Errors: 400 `MA_BAD_SOURCE`, 404, 409 `MA_NOT_CONNECTED`, 409 `MA_NOT_MAPPED`. `MA_STOP_FAILED` is a warning, not an error.
- MA stop bounded ~3 s. Until MA answers, the stored source stays unflipped and `/api/player/url` still 409 `MA_SOURCE_ACTIVE`.

## Player proxy and state
- `/api/player/play {index}` proxies to `player_queues/play_index`. `queue` and `url` → 409 `MA_SOURCE_ACTIVE` or `MA_USE_MA_PLAY`.
- MA `queue_id` = MA player id. MaPlayer queue item: `{source:'ma', id:queue_item_id, uri, title, artist, album, duration, art, provider, mediaType}`.
- `state.player.source` = default unit's effective source; `state.player.output.kind = 'ma'` in MA mode. Persisted-MA boot with MA offline: `lastError` "Music Assistant is not connected", status stopped, Player passive.
- Bus `track-changed`: `source:'music-assistant'` + `deviceId`; the Lumitunes Player's event is forwarded by the Hub with `source:'lumitunes'` and the default unit id.
- `ma.mapping[]` rows gain `source`.

## Actions
- Skip message (exact, in `state.player.lastError`): "Lumitunes playback skipped: the speaker is on Music Assistant". `play.takeOver` must be boolean (else 400).
- `maVolume.value`, `maTransport.seconds` must be JSON numbers (strings 400); `seconds` on a non-seek action 400.
- `enqueue:true` → option `add`, else `replace`; `radioMode` → `radio_mode`.
- Failed run-time MA step publishes `device-error {source:'ma', message, deviceId}`; the scene continues.
- Step bound: 1000 allowed, 1001 → 400 "more than 1000 steps". `scene` steps count; the scene being run does not.

## Routes
- Search → `{query, results:{tracks,albums,artists,playlists,radios}, noProviders}`; items exactly `{uri, mediaType, name, artist, album, art, provider, duration}`. Mock receives `{search_query, media_types, limit}` (limit default 10). `art` = first `metadata.images[].path`.
- Library → `{kind, items}` (unknown kind 400 or 404). Browse → `{path, items:[{uri,name,isFolder}]}`; no path = root.
- `GET /api/ma/queue` → `{items, index}`; 409 when the unit isn't on MA.
- `queue/play` sends exactly `{queue_id, media, option, radio_mode}`.
- `/api/ma/transport`, `/api/ma/volume` act on MA without switching source.
- `/api/ma/providers` → `{providers, configured}` (configured = number of music providers).

## Mock wire shapes (normalisers must handle; names exported as `WIRE` in sim/ma-mock.js — add the same strings to src/ma/protocol.js)
- Providers `{instance_id, domain, name, type, available}`.
- Search keys `artists, albums, tracks, playlists, radio`; media items `{item_id, provider, name, uri, media_type, duration, artists:[{name}], album:{name}, metadata.images[].path}`.
- `queue_time_updated` data is a bare number. Player events carry `state, volume_level, current_media`; queue events `current_index, elapsed_time, shuffle_enabled, repeat_mode`.
- Mock args are strict: unknown or missing keys get an error reply.

## Known test-harness issue
`--test-force-exit` can silently drop the tail tests of `test/frontend.test.js` under CPU load (reports fewer tests, exit 0). F1 owns the fix; the gate checks the `# tests` total.
