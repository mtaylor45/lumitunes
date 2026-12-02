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

### Changed

- A corrupt, unreadable or newer-version data file now stops startup with a clear error
  (exit 1) instead of being silently replaced with defaults.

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
