# Lumitunes sprint plan (roadmap round 1)

This file splits [ROADMAP.md](../ROADMAP.md) into 14 sprints. Each sprint lists its targeted
sub-agent roster. A row gives the role agent from `.claude/agents/`, the model tier planned for
that role in that sprint, and the brief the orchestrator passes to it. The orchestrator
(`.claude/skills/sprint-runner/SKILL.md`) runs the sprints in order, adjusts models with the usage
gate, and records progress in [state.json](state.json).

Model tiers come from the complexity of the work:

| Tier | Use for | Examples |
|---|---|---|
| `opus` | Concurrency, timing, data migrations, security boundaries, design | Show-engine clock, output ownership, schema migrations, guest auth |
| `sonnet` | Normal feature implementation and UI | Routes, UI tabs, adapters, test suites |
| `haiku` | Mechanical, well-specified work | CI YAML, CHANGELOG, copy fixes, fixture data |

Every sprint runs this sequence: architect → test engineer (failing acceptance tests) → UX spec
(if UI) → backend and frontend devs in parallel → CI/CD → UX review → test engineer verify →
reviewer gate → commit, PR, retro.

Gate types:
- **Soft human check**: the sprint completes, and the item is added to
  [HUMAN_CHECKS.md](HUMAN_CHECKS.md) for the owner to verify on real hardware or accounts.
- **Hard stop**: the orchestrator pauses and notifies the owner.

---

## S01 · Foundations I: store migrations, event bus, show recorder

Roadmap: B12. Goal: make room for profiles and shows without breaking v0.1 data.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | opus | Design `schemaVersion` plus ordered migrations in `src/store.js` (v0.1 → v1), and a typed internal event bus on `Hub` (`track-changed`, `cue-fired`, `trigger`, `device-error`, `state-changed`). |
| lt-test-engineer | sonnet | Migration tests from real v0.1 and pre-rename `lumitune.json` fixtures. Add a "show recorder" to `sim/simulator.js` that logs `{t, cmd}` for every UDP command, with helpers for timing assertions. |
| lt-backend-dev | opus | Implement migrations and the event bus. Emit existing state changes through the bus without changing `/ws` output. |
| lt-cicd-engineer | haiku | Add a CHANGELOG entry. Make sure CI runs new test files (glob check). |
| lt-reviewer | opus | Gate. |

Acceptance criteria:
- A v0.1 data file loads, migrates, saves with `schemaVersion: 1`, and round-trips.
- A corrupt or newer-version file is refused with a clear error and is not overwritten.
- Sim recorder timestamps are accurate to 5 ms under test.
- `npm test` is green and the v0.1 API is unchanged.

## S02 · Foundations II: multi-unit device registry, groups, front-end modules

Roadmap: B1, B12. Goal: several LiteTunes units, backward-compatible API.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | opus | Design `devices: Map` replacing `hub.client` and `hub.light`, plus groups and staggered fan-out. Specify `:deviceId` routes and a default-device fallback. Plan the split of `public/app.js` into per-tab ES modules. |
| lt-test-engineer | sonnet | Run two or three simulator instances on ephemeral ports. Test fan-out order and stagger timing with the recorder. Add v0.1 route compatibility tests. |
| lt-backend-dev | sonnet | Implement the registry, groups, `device` on actions (`"*"` = all) and the migration v1 → v2. |
| lt-ux-designer | sonnet | Spec the device switcher and group editor for 1-unit users (who must see no extra clutter) and 4-unit users. |
| lt-frontend-dev | sonnet | Split `app.js` into modules with no behaviour change. Add the device switcher and group editor. Update the `sw.js` cache list. |
| lt-cicd-engineer | haiku | Add a compose demo profile with two simulated units. Update the CHANGELOG. |
| lt-reviewer | opus | Gate. |

Acceptance criteria: v0.1 clients work unchanged against the default unit. A group effect fires
on all units with a configured stagger within ±20 ms (sim). The UI is identical for a
single-unit setup.

Carried from S01: `Hub.devices` already holds discovered UPnP devices, so pick another
name for the registry. Validate unusual input in `migrate()` and `Hub#publish()` (`null` payloads),
and clear the 30 ms state timer in `Hub#dispose()`. Timing tests need a warm-up and statistical
bounds (see the S01 retro).

## S03 · Music Assistant I: client, mock, settings

Roadmap: A4.1, A4.2, A4.8 (part). Goal: a reliable MA connection.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | opus | Design `src/ma/client.js`: WebSocket request/response by `message_id`, event stream, reconnect with backoff, token auth, server-version check. Design the settings model and the player-to-device mapping (by UDN, then IP). Mark every assumed MA command and event name as *to verify*. |
| lt-test-engineer | sonnet | Build `sim/ma-mock.js`, a WebSocket server implementing the subset of commands and events the design names. Include drop and reconnect, bad-token and old-version scenarios. |
| lt-backend-dev | sonnet | Implement the client, settings, `/api/ma/status`, `/api/ma/test`, and mapping. Never expose the token in state or logs. |
| lt-ux-designer | haiku | Write copy for MA settings, connection states and errors. |
| lt-frontend-dev | sonnet | Build the MA settings panel with Test connection and the mapping picker. |
| lt-cicd-engineer | haiku | Add a commented Music Assistant service to `docker-compose.yml`. Update the CHANGELOG. |
| lt-reviewer | opus | Gate. |

Acceptance criteria: connect, auth failure, version too old, and reconnect after a drop all work
against the mock. The token never appears in `/api/state`. Soft human check: connect to a real MA
server and confirm the command names.

Owner has a single LiteTunes unit: multi-unit features stay simulator-verified only. Prefer
work that improves the single-unit experience; keep multi-unit changes covered by sim tests.

Carried from S02 (fold into S03 where it touches settings, otherwise the next sprint with
frontend work): Settings > Sockets and Advanced device selects for multi-unit; sheet focus trap;
an in-`npm test` single-unit render check (design S02 §6 T5); per-unit sleep timers (a timer set
on one device currently cancels another's); partial-failure toast should name every failed unit
and the real action; validate routine `staggerMs` on save; report a group with no remaining
members instead of a silent no-op; 400 (not 500) for a bad relay channel or effect in
`/api/actions`; a recursion guard in `runActions`; avoid half-applying multi-field
`PUT /api/settings`; U2 low findings in `docs/sprints/ux/S02-review.md`.

## S04 · Music Assistant II: playback, output ownership, search

Roadmap: A3, A4.3–A4.6, A4.9. Goal: Spotify and others on the LiteTunes through MA, without
renderer fights.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | opus | Design the `MaPlayer` adapter with the `Player` surface, a per-speaker `source` (`lumitunes` or `music-assistant`), passive mode for the DLNA `Player`, the now-playing bridge onto the event bus, and the `maPlay`, `maTransport` and `maVolume` actions. |
| lt-test-engineer | opus | Integration test: with source=MA, Lumitunes never sends `SetAVTransportURI` or `Play` to the sim renderer, while MA mock events update state. Switching source stops the other side first. |
| lt-backend-dev | opus | Implement ownership and `MaPlayer`. |
| lt-backend-dev | sonnet | Implement `/api/ma/search`, browse, queue routes and scene actions. |
| lt-ux-designer | sonnet | Spec the source toggle, provider badges, search results and an empty state that says when no providers are configured. |
| lt-frontend-dev | sonnet | Build the Music tab MA mode: search, play now, play next, add to queue, start radio. |
| lt-cicd-engineer | haiku | Write README setup steps for each provider, the public-performance licensing note, and the CHANGELOG entry. |
| lt-reviewer | opus | Gate. |

Acceptance criteria: roadmap A6, using the mock. Soft human checks: real MA with Spotify
Premium, Apple Music, and whether the pinned MA has a Pandora provider. Record the Pandora
result in ROADMAP.md.

Carried from S03: verify every ⚠ Music Assistant name in `src/ma/protocol.js` against the real
server first (human check). Keep the open player picker from being rebuilt by /ws updates
(`render.js` excludes `data-ma-map` from the typing guard). Bound scene-validation work by total
visited steps, not only depth. Reject pending MA requests on `reconnectNow()` and on a `ws.send`
throw. Serialize `MaService#restart`. Browser-check the "No match found" and too-old states
(the mock needs a no-match and an old-version demo option). Investigate two rare flakes seen
once in S03: "experimental PCM output streams audio over TCP" and "scenes run multi-step actions".

## S05 · Seasonal I: props, layouts, season profiles (data and API)

Roadmap: B2 (model). Goal: one switch changes the season.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | opus | Design Prop, Layout and Profile schemas; the migration that moves top-level scenes, schedules and stations into a default profile; role-based import and export with role→prop mapping; and the prop `prop` action. |
| lt-test-engineer | sonnet | Tests for migration, profile switch atomicity, export → import round-trip, role mapping, and rejection of unknown props. |
| lt-backend-dev | sonnet | Implement the schemas, `/api/profiles`, `/api/props`, activate, and import/export. |
| lt-cicd-engineer | haiku | Add sample Halloween and Christmas profile packs under `examples/profiles/`. Update the CHANGELOG. |
| lt-reviewer | opus | Gate. |

Acceptance criteria: a Halloween profile switches to Christmas in one call, and scenes and
schedules change with it. An imported pack asks for role mapping and then runs.

Carried from S04: close the few-ms gap between `effectiveSource` flipping and `Player.passive`
flipping when MA settings are saved mid-play (a poll-driven advance could reach the renderer);
a hub-level test that switching to Lumitunes cancels a running MA volume ramp (fixed in S04,
covered only by review); identify an unnamed flake (1 failure in ~15 full runs at the S04 close;
CI keeps the `# tests` total visible); `volumeRamp`/sleep-fade bind the player at fire time
(document or bind at start); rate limiting for `/api/ma/search` and `/api/ma/queue/play` before
guest access; UX lows in `docs/sprints/ux/S04-review.md` (28 px sliders, chip overflow, toast
overlap, 11 px badges); the frontend test flush is a workaround, find the real cause.

## S06 · Seasonal II: yard map, wiring wizard, walk test, Effect lab

Roadmap: B2 (UI), B10. Goal: setup day is quick and catches wiring mistakes.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | sonnet | Design photo upload storage under `DATA_DIR`, hotspot coordinates, wiring checklist generation, walk-test sequencing (respecting each prop's minimum on/off time), the power budget, and the effect metadata model per unit. |
| lt-ux-designer | sonnet | Spec the setup-day flow end to end: activate profile → checklist → walk test (confirm or flag each prop) → done. Spec the Effect lab flow. |
| lt-backend-dev | sonnet | Implement upload, checklist, the walk-test runner, budget warnings and effect metadata. |
| lt-frontend-dev | sonnet | Build the yard map with tap-to-toggle, the wizard screens and the Effect lab. |
| lt-test-engineer | sonnet | Check walk-test timing with the recorder, budget thresholds and the upload size/type limits. |
| lt-ux-designer (review) | sonnet | Review on a phone viewport in dark mode. |
| lt-cicd-engineer | haiku | Update the CHANGELOG and the screenshots in the README. |
| lt-reviewer | sonnet | Gate. Upload handling is the main security surface. |

Acceptance criteria: the walk test pulses each prop in order and records confirmed or flagged.
The budget warning appears when a unit is over its limit. A non-image or oversized upload is
rejected.

## S07 · Calendar and sun scheduling

Roadmap: B5. Goal: schedules that follow the season and the sunset.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | sonnet | Design a pure-JS solar calculation, sun-relative times, date ranges per profile, date overrides, quiet hours and countdowns. Replace exact-minute matching in `tickSchedules` with next-fire computation. |
| lt-test-engineer | sonnet | Check sun times against published tables for 3 latitudes (±2 min), DST transitions, and date ranges crossing New Year. |
| lt-backend-dev | sonnet | Implement. Quiet hours cap volume at the player layer. |
| lt-frontend-dev | sonnet | Build the schedule editor fields for sun offset, date range and quiet hours. |
| lt-ux-designer | haiku | Write the copy and the "next 5 runs" preview spec. |
| lt-cicd-engineer | haiku | Update the CHANGELOG. |
| lt-reviewer | sonnet | Gate. |

Acceptance criteria: "sunset+15, Nov 25–Jan 6" fires correctly across a simulated season with
fake timers. Quiet hours cap volume.

**Hardware validation: soft human check, before S08 results are trusted.** On a real unit,
measure renderer latency, UDP loss, relay type and safe switching rate, and effect-change
latency. Record the results in `docs/PROTOCOL.md`. S08 ships conservative defaults (offset
−250 ms, minimum relay interval 1 s) until these numbers exist.

## S08 · Show engine I: clock, cues, safety

Roadmap: B3 (engine). Goal: cues land on time and never hurt hardware.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | opus | Design the show clock (interpolation from the DLNA poll or MA events, drift re-sync over 300 ms, `offsetMs`), the cue scheduler, auto-attach by track identity, show sets with intermissions, per-output rate limiting and double-send. |
| lt-test-engineer | opus | Recorder-based timing tests: a 4-minute show on the sim renderer stays within 250 ms. Seek and pause handling. Rate limiter enforcement. |
| lt-backend-dev | opus | Implement `src/show/`. |
| lt-frontend-dev | sonnet | Add a read-only "now running show" panel. |
| lt-cicd-engineer | haiku | Update the CHANGELOG. |
| lt-reviewer | opus | Gate, with a focus on timers, leaks and races. |

Acceptance criteria: as in roadmap Phase 3, using the simulator.

Carried from S01: `track-changed.status` can carry the previous track's status on
`setQueue`; make it reflect the new track before the show engine depends on it.

## S09 · Show engine II: editor, tap-in, imports, calibration

Roadmap: B3 (authoring). Goal: anyone can make a show for a song.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | sonnet | Design the timeline editor data flow; waveform peaks from ffmpeg for local files; tap-in capture with latency compensation; Audacity label and xLights `.xtiming` parsers; the calibration tap-along. |
| lt-ux-designer | sonnet | Spec the editor for phone (tap-in, nudge) and desktop (drag cues). |
| lt-backend-dev | sonnet | Build the parsers, the peaks endpoint, and show CRUD. |
| lt-frontend-dev | opus | Build the timeline editor. It is the most complex UI in the app. |
| lt-test-engineer | sonnet | Parser fixtures, editor smoke tests with Playwright, and a calibration maths test. |
| lt-ux-designer (review) | sonnet | Review on phone and desktop. |
| lt-cicd-engineer | haiku | Update the CHANGELOG. |
| lt-reviewer | sonnet | Gate. |

## S10 · Music-reactive mode and announcements

Roadmap: B4, A4.7. Goal: unauthored songs still look good, and clips can play over music.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | opus | Design ffmpeg-based onset, energy and section analysis with caching; mic mode over WebSocket; energy→effect mapping with season palettes; the `announce` action through MA with a local fallback. |
| lt-backend-dev | sonnet | Implement the analysis and mapping. |
| lt-backend-dev | sonnet | Implement announcements. |
| lt-frontend-dev | sonnet | Build the mic-mode page (getUserMedia) and the palette picker. |
| lt-test-engineer | sonnet | Generate synthetic test audio with ffmpeg (a click track at a known BPM) and assert the detected BPM within ±2. Test the mapping. |
| lt-cicd-engineer | haiku | Confirm ffmpeg is in CI and the image. Update the CHANGELOG. |
| lt-reviewer | sonnet | Gate. |

## S11 · Interactive: triggers, scares, guest page

Roadmap: B7, B12 (auth scopes). Goal: the display reacts to people, safely.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | opus | Design admin and guest token scopes, `/guest/*` routing, per-client and global rate limits, the trigger model (webhook, HA event, guest button) with cooldowns and armed windows, and the scare sequence that snapshots state and restores it. |
| lt-backend-dev | opus | Implement auth scopes and rate limiting. |
| lt-backend-dev | sonnet | Implement triggers and scare sequences. |
| lt-ux-designer | sonnet | Spec the guest page as a 10-second experience: now playing, requests, "light the tree". Write the QR sign copy. |
| lt-frontend-dev | sonnet | Build the guest page as a separate small bundle. |
| lt-test-engineer | sonnet | Check that a guest token can't reach admin routes, rate limits work, a scare restores the prior state, and cooldowns hold. |
| lt-cicd-engineer | haiku | Add a reverse-proxy example that exposes only `/guest/*`. Update SECURITY.md and the CHANGELOG. |
| lt-reviewer | opus | Security-focused gate. |

## S12 · Operations: dashboard, reliability, notifications

Roadmap: B8, B9. Goal: run unattended all season.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | sonnet | Design the dashboard data, all-stop and hold, override timeout, state reassertion, the renderer watchdog, weather hooks, and notifications (ntfy, HA notify). |
| lt-backend-dev | sonnet | Implement. |
| lt-ux-designer | sonnet | Spec the show-night dashboard: glanceable, with all-stop reachable in one tap from every screen. |
| lt-frontend-dev | sonnet | Build the dashboard. |
| lt-test-engineer | sonnet | Soak test: a 7-simulated-day run with fake timers, renderer drop and return, and unit reboot recovered by reassertion. |
| lt-cicd-engineer | haiku | Add a nightly soak workflow. Update the CHANGELOG. |
| lt-reviewer | opus | Gate. All-stop must always win. |

Carried from S01: fsync on save, a temp-file-and-link backup, handle a missing ffmpeg
binary (spawn `'error'` in `src/device/pcm.js`), and include `command` on bind-failure
`device-error` events.

## S13 · Integrations: output adapters, WLED, Home Assistant, FPP, MQTT

Roadmap: B6, B11. Goal: beyond 10 effects, and a first-class part of Home Assistant.

| Agent | Model | Brief |
|---|---|---|
| lt-architect | sonnet | Design the output adapter interface; WLED JSON API; HA REST/WebSocket with a long-lived token; FPP start and stop; a minimal publish-only MQTT 3.1.1 client over `net` (to avoid a new dependency) for HA discovery. |
| lt-backend-dev | sonnet | Implement the WLED and HA adapters. |
| lt-backend-dev | sonnet | Implement FPP, MQTT and HA discovery. |
| lt-test-engineer | sonnet | Mock WLED, HA, FPP and an MQTT broker in `sim/`, with adapter contract tests. |
| lt-frontend-dev | sonnet | Build the adapter settings and external fixtures as props. |
| lt-cicd-engineer | haiku | Add compose examples. Update the CHANGELOG. |
| lt-reviewer | sonnet | Gate, including SSRF checks on adapter URLs. |

Soft human checks: a real WLED device and a real HA instance.

## S14 · Hardening, release 1.0, retrospective, next roadmap

Goal: ship v1.0 and plan round 2.

| Agent | Model | Brief |
|---|---|---|
| lt-test-engineer | sonnet | Run the full regression and soak tests, and triage flakiness. |
| lt-ux-designer | sonnet | Do a whole-app UX and accessibility review on phone and desktop. |
| lt-frontend-dev | sonnet | Fix the review findings. |
| lt-cicd-engineer | sonnet | Prepare the release: version bump to 1.0.0 in a PR, CHANGELOG, and an image build check. Never tag; the owner tags. |
| lt-architect | opus | Read every retro and HUMAN_CHECKS.md, then draft `docs/ROADMAP-next.md` and a proposed sprint split. |
| lt-reviewer | opus | Final gate. |

**Hard stop:** round 2 does not start automatically. The owner approves `ROADMAP-next.md`, and
the orchestrator then rewrites this file and `state.json` for round 2.
