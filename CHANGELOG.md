# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added (About and updates)

- An **About** page: version, build commit and date, and the server clock. It checks GitHub for new
  commits on `main` (cached for 10 minutes; `LUMITUNES_UPDATE_CHECK=off` turns this off).
- `scripts/update.sh` pulls, rebuilds and restarts Lumitunes in one step. It refuses local changes,
  waits for the new container to answer and records progress in `data/update-status.json`.
- An **Update** button on the About page, with confirmation. It needs the host helper, installed once with
  `sudo scripts/install-updater.sh`. The container still gets no Docker access.
- **Settings → Clock**: the server time and time zone that schedules run on, with a warning when the
  server is on UTC or the phone is in another zone. `GET /api/health` now returns the same clock.

### Fixed

- Personal settings had to be edited into `docker-compose.yml`, which then blocked every update. They now
  go in `docker-compose.override.yml` (git-ignored; start from `docker-compose.override.example.yml`),
  and `update.sh` says so when it finds edits in `docker-compose.yml`.
- The Docker healthcheck failed with `LUMITUNES_TOKEN` set (the API answered 401). It now sends the
  token.

### Changed

- Apple HIG pass for the web app (see `docs/HIG_CHANGES.md`).
  - Text follows the iOS text-size setting.
  - Colours, sizes and spacing come from design tokens, with Increase Contrast and Reduce
    Transparency support.
  - Every control is at least 44×44 and has an accessible name.
  - Effect tile labels are readable on every colour.
  - The power button sits within thumb reach.
  - Error messages stay until they are dismissed.
  - Scenes use a set of glyph icons instead of emoji, and older scenes map automatically.
  - There is an opaque 180px home-screen icon.

### Added

- Schema versioning and ordered migrations for the data file. A backup
  (`lumitunes.json.v<N>.bak`) is written before migrating.
- An internal event bus with `state-changed`, `track-changed` and `device-error` events.
  `cue-fired` and `trigger` are reserved for later use.
- A timestamped command recorder in the simulator, for timing tests.
- Multiple LiteTunes units. Register several units, each with its own address, ports, effect
  names and socket names, and choose a default unit.
- Groups of units with staggered fan-out. A group effect or power change fires on every member,
  with a per-member offset (`offsetMs`) or a `staggerMs` on the action.
- `/api/devices` (list, create) and `/api/devices/:deviceId` (read, update, delete), plus
  per-unit light, relay, GPIO, raw and effect routes under `/api/devices/:deviceId/...`.
- `/api/groups` (list, create, update, delete) for group management.
- `POST /api/actions` runs ad-hoc actions. The `device` field on an action takes a unit id, a
  group id or `"*"` (all units).
- A device switcher and group editor in the web app. With a single unit, the UI looks as it did.
- The demo compose profile starts a second simulated unit (`simulator-2`, ports 58999/58998/49153).
- v0.1 API compatibility: the existing `/api/light/*`, `/api/relays/*`, `/api/gpio`, `/api/raw`
  and `/api/state` routes are unchanged and act on the default unit.
- Music Assistant connection. Lumitunes connects to a Music Assistant server over
  WebSocket, with token auth, a version check, automatic reconnection with backoff, and a
  connection test.
- Settings > Music Assistant card: URL, token, status, Test connection, and a mapping row that
  links each LiteTunes unit to an MA player (found by DLNA UDN, then by IP, or chosen by hand).
- `GET /api/ma/status`, `PUT /api/ma/settings`, `POST /api/ma/test`, `POST /api/ma/reconnect`
  and `PUT /api/ma/mapping/:deviceId`. The token is never returned by any route.
- `state.ma` (in `/api/state` and `/ws`) reports the Music Assistant status, players and
  mapping. It has `hasToken` but never the token itself.
- `npm run ma-mock` and the `ma-mock` service in the demo compose profile: a mock Music
  Assistant on port 8095 for trying the connection without a real server.
- A commented `music-assistant` example in `docker-compose.yml` (optional, host networking).
- A "Music Assistant (optional)" setup section in the README.
- Playback through Music Assistant. A `MaPlayer` per linked unit sends play, pause, stop, next,
  previous, seek, volume, play-index and remove commands to MA, and shows MA's state. Lumitunes
  never sets device state from its own commands; it changes only from MA events.
- Per-speaker source (**Lumitunes** or **Music Assistant**), with an ownership guarantee: while a
  speaker is on MA, Lumitunes sends it no renderer commands. Switching stops the other side first.
- Music Assistant search, library, browse, queue, transport, volume and source routes:
  `GET /api/ma/providers`, `GET /api/ma/search`, `GET /api/ma/library/:kind`, `GET /api/ma/browse`,
  `GET /api/ma/queue`, `POST /api/ma/queue/play`, `POST /api/ma/transport`, `POST /api/ma/volume`
  and `PUT /api/ma/source/:deviceId`.
- Scene and schedule steps `maPlay`, `maTransport` and `maVolume` (Play on Music Assistant, MA
  transport and MA volume).
- A Music tab mode for Music Assistant: search with provider badges, library chips, the queue, and
  an action sheet (play now, play next, add to queue, start radio). The Lumitunes source tabs are
  hidden in this mode.
- Music Assistant mock scenarios for the `ma-mock` demo service: `MA_MOCK_SCENARIO=default|none|no-match|old`.
- README sections on each music provider (Spotify Premium, Apple Music beta, Pandora unverified,
  free and self-hosted options), the source toggle, and a note on public-performance licensing.
- Props: a named output on a unit (a relay channel or an effect channel) with a type, switching
  limits (`minOnMs`, `minOffMs`) and an optional role. `GET/POST /api/props`,
  `GET/PUT/DELETE /api/props/:id` and `POST /api/props/:id/state`. Deleting a prop that a scene or
  schedule uses returns 409 with the references.
- Layouts: a grid of props with positions. `GET/POST /api/layouts` and `GET/PUT/DELETE /api/layouts/:id`.
- Season profiles: a named set of scenes, schedules, stations, playlists, theme and layout.
  `GET/POST /api/profiles`, `GET/PUT/DELETE /api/profiles/:id` and `POST /api/profiles/:id/activate`.
  Activation switches scenes, schedules and stations in one step. `POST /api/profiles` takes
  `copyFrom` to clone another profile.
- A `prop` scene and schedule step (`on`, `off`, `toggle` or `pulse`) that drives a prop through
  a per-prop gate, so a relay or effect is not switched faster than its minimum times.
- Profile packs (`lumitunes-profile`, version 1): `GET /api/profiles/:id/export`, then a
  two-step import. `POST /api/profiles/import` shows the roles and suggests props, and
  `POST /api/profiles/import/commit` takes the role-to-prop mapping. Imported schedules arrive
  disabled and the profile is not activated. See `docs/PACKS.md`.
- Sample packs `examples/profiles/halloween.json` and `examples/profiles/christmas.json`.
- Rate limiting on `GET /api/ma/search` (30 a minute, burst 10) and `POST /api/ma/queue/play`
  (20 a minute, burst 5), per client address. A refused request returns 429 `RATE_LIMITED` with
  a `Retry-After` header.
- CI fails when the test count drops below the floor in `.github/min-tests`, or when any test
  fails or is cancelled. A `flake-hunt` workflow (manual run, `runs` input, default 30) reruns the
  suite and uploads the TAP output.

### Changed

- Data file schema 3. The top-level scenes, schedules and stations move into a default profile,
  and the file gains top-level `props`, `layouts` and `profiles`. Existing v2 files migrate on
  first start. The original is kept as `lumitunes.json.v2.bak`, and a file that cannot be migrated
  is left untouched.
- `/api/player/*` acts on the speaker's active source. With Music Assistant on a speaker, transport,
  volume and mode go to MA; queue-building routes return 409.
- Lumitunes playback routes return `409 MA_SOURCE_ACTIVE` while Music Assistant owns the speaker.
- Scene and schedule validation is bounded at 1000 total steps, counting nested steps. Larger
  scenes return 400.
- A library `play` step is skipped while Music Assistant owns the speaker, unless the step sets
  `takeOver: true`.
- A `maPlay` step that reaches Music Assistant switches the speaker to Music Assistant.
- Changing the Music Assistant address without entering a token clears the saved token, and Test connection only uses the saved token for the saved address, so the token is never sent to another host.
- API error bodies now include a machine-readable `code` next to `error`; status codes are unchanged.
- Editing a scene or schedule re-validates the whole record, so a v0.1 record with an invalid action must be fixed before it can be saved; `publicBaseUrl` must be a string.

- A corrupt, unreadable or newer-version data file now stops startup with a clear error
  (exit 1) instead of being silently replaced with defaults.
- The data file is written with mode `0600` (owner read/write only), because it can hold the
  Music Assistant token.
- Data file schema 2. The single `device` block becomes a `devices` list with a
  `defaultDevice`, and `groups` is added. Existing v1 files migrate automatically on first start.
  The original is kept as `lumitunes.json.v1.bak`.
- v0.1 `PUT /api/settings` validates the device. An invalid device returns 400, and a host and
  port that clash with another unit return 409.
- Device name slugs get an automatic numeric suffix on collision (`roof`, `roof-2`, …).
- A failed group or `*` effect reports `Effect failed on <unit>: …`, naming each unit that failed.
- The web app is split into ES modules under `public/js/`. Behaviour is unchanged.

### Fixed

- Saving Music Assistant settings while a speaker is playing no longer leaves a short window in
  which Lumitunes can still send renderer commands. The speaker gets exactly one Stop.
- The sleep-timer fade only runs if the speaker that is audible when the timer fires is still
  playing.
- Handing the speaker to Music Assistant while a Lumitunes track is starting can no longer let that track's commands reach the speaker afterwards.
- Switching a speaker back to Lumitunes stops any volume fade still running on Music Assistant.

- Pending Music Assistant requests are rejected when the connection drops or a send fails, so
  they no longer hang until their timeout.
- Restarting the Music Assistant client is serialised. Two quick settings saves leave one
  client and one socket.
- The open player picker is no longer rebuilt by live updates, so a selection you are making
  is kept.
- Frontend test results are no longer dropped under load.
- An ffmpeg failure in the experimental direct-stream output no longer crashes the server.
- A scene that runs itself, directly or through another scene (A→B→A), no longer recurses
  forever. Each run tracks the scenes it is already running, so a scene is skipped when it is
  reached again, and nesting deeper than 8 levels returns 400. This applies to schedules and
  `POST /api/actions` too.
- Invalid actions return 400 before anything is sent: an unknown action type, a relay channel
  outside 1–6, an effect number outside the valid range, or a non-numeric value. Previously some
  of these were sent partway, or caused a 500.
- Scenes and schedules are validated when saved, so a bad `staggerMs` or an oversized action list
  gets a 400 instead of failing later when run.
- `PUT /api/settings` no longer changes the default unit when another field in the same request
  is invalid.

## [0.1.0] - 2026-12-01

First public release. Tested against the bundled simulator only; not yet confirmed on real
LiteTunes hardware.

### Added

- Light control: show on/off, ten effects (renameable, recolourable, favourites) and an
  auto-off timer of any length that also arms the device's own 1/2/4/8/12 h timer.
- Switched sockets 1–6 with names, plus GPIO control under advanced settings.
- Music on the LiteTunes speaker over DLNA: a local music library with Range support,
  DLNA media-server browsing, internet radio and direct URLs.
- A real play queue with once / repeat-all / repeat-one / shuffle and auto-advance that polls
  the renderer's transport state.
- Scenes and schedules, including a wake-up with volume fade-in.
- REST and WebSocket API, with optional token auth (`LUMITUNES_TOKEN`).
- Mobile-first installable PWA with live sync across browsers.
- Experimental raw-PCM output via ffmpeg (TCP 48898).
- A hardware simulator (`sim/`) and end-to-end tests that run against it.
- The recovered protocol spec in `docs/PROTOCOL.md`.
- Docker image and Compose file (host networking).

### Changed

- Renamed from the pre-release name *Lumitune*. The old `lumitune.json` data file and
  `LUMITUNE_TOKEN` variable are still read.

[Unreleased]: https://github.com/mtaylor45/lumitunes/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/mtaylor45/lumitunes/releases/tag/v0.1.0
