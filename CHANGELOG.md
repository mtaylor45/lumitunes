# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

### Changed

- A corrupt, unreadable or newer-version data file now stops startup with a clear error
  (exit 1) instead of being silently replaced with defaults.
- Data file schema 2. The single `device` block becomes a `devices` list with a
  `defaultDevice`, and `groups` is added. Existing v1 files migrate automatically on first start.
  The original is kept as `lumitunes.json.v1.bak`.
- v0.1 `PUT /api/settings` validates the device. An invalid device returns 400, and a host and
  port that clash with another unit return 409.
- Device name slugs get an automatic numeric suffix on collision (`roof`, `roof-2`, …).
- A failed group or `*` effect reports `Effect failed on <unit>: …`, naming each unit that failed.
- The web app is split into ES modules under `public/js/`. Behaviour is unchanged.

### Fixed

- An ffmpeg failure in the experimental direct-stream output no longer crashes the server.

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
