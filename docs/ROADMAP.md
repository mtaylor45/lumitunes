# Lumitunes development plan: streaming services and seasonal show displays

Status: proposal, December 2026. Baseline: v0.1.0.

This plan covers two things:

1. **Part A:** play Spotify, Pandora and Apple Music on the LiteTunes speaker, and keep the
   lights in step with that music, by integrating [Music Assistant](https://music-assistant.io)
   (MA).
2. **Part B:** further features that turn one or more LiteTunes units into the core of a
   modular, interactive holiday display, mainly for Christmas and Halloween. The physical
   layout of such a display changes from one season to the next.

Part C is the phased delivery schedule, and Part D lists risks and open questions. The
phases are split into 14 sprints, each with its own sub-agent roster, in
[sprints/SPRINTS.md](sprints/SPRINTS.md).

---

## 0. Constraints that shape everything

These come from [PROTOCOL.md](PROTOCOL.md) and the current code. Every feature below has to
work within them.

| Constraint | Consequence |
|---|---|
| The light controller runs **10 fixed, built-in effects**. It has no colour, brightness, speed or per-pixel control. | "Music-synced" means choosing *which effect runs when*, plus switching sockets. It cannot mean pixel-level sequencing on the LiteTunes. Pixel work needs extra controllers (see B6). |
| **6 switched sockets and 3 GPIO pins** | Sockets are the main way to bring props in and out: inflatables, foggers, spotlights, animatronics. They are probably mechanical relays, so switching rate must be limited. |
| **No status query.** State is optimistic. | The physical remote and power cuts cause drift. A display that runs for weeks needs periodic state reassertion (B9). |
| **Control is fire-and-forget UDP.** No reply for light commands. | Commands can be lost. Show-critical cues should be sent twice, spaced a little apart. Commands are idempotent, so this is safe. |
| **Music goes to a DLNA renderer.** Position comes from `GetPositionInfo` at 1 s resolution. | Lights can be synced to music at roughly 100–250 ms accuracy with latency calibration. That is fine for choosing effects and hitting sockets on bars or phrases. It is not tight enough for frame-accurate effects. |
| **One device** is hard-wired into `Hub` (`this.client`, `this.light`). | A multi-unit display needs a device registry (B1) before most show features. |
| Project rules: dependency-light, wire formats only in `src/device/commands.js`, no faked state readback ([CONTRIBUTING.md](../CONTRIBUTING.md)) | MA is reached over its WebSocket API with the existing `ws` dependency. Each new runtime dependency gets an issue first. |

---

## Part A: Music Assistant integration

### A1. Why Music Assistant

Lumitunes should not implement Spotify, Pandora or Apple Music itself. Those services need
OAuth or app registration, DRM handling, and terms-of-service compliance that a small
self-hosted project can't sustain. Music Assistant already does this as a self-hosted server,
standalone in Docker or as a Home Assistant add-on. It has music providers for the streaming
services and player providers for speakers, **including DLNA**. MA can therefore already see
the LiteTunes speaker as a player and stream any provider's music to it.

Lumitunes then works as a **show controller and control surface on top of MA**. MA owns
streaming. Lumitunes owns lights, sockets, shows and the display, and listens to MA to know
what is playing.

### A2. Architecture

```
 Spotify / Apple Music / Pandora / local files / radio
                    │  (MA music providers)
                    ▼
        ┌──────────────────────┐   WebSocket API (ws://ma:8095/ws)
        │   Music Assistant    │◀──────────────────────────────┐
        │  queues, players,    │  commands: search, play, vol   │
        │  Spotify Connect     │  events: player/queue updates  │
        └─────────┬────────────┘                                │
                  │ DLNA (MA's own player provider)             │
                  ▼                                             │
        ┌──────────────────────┐   UDP 48899      ┌─────────────┴──────┐
        │  LiteTunes speaker   │◀─────────────────│     Lumitunes      │
        │  + light controller  │  effects/sockets │ show engine, UI,   │
        └──────────────────────┘                  │ scenes, schedules  │
                                                  └────────────────────┘
```

**Rejected alternative:** pulling raw stream URLs out of MA and pushing them through Lumitunes'
own DLNA player. That relies on MA internals, bypasses MA's queue logic and gapless or
crossfade handling, and breaks with provider token expiry. Use only MA's public API.

### A3. Output ownership (the key design problem)

Two controllers driving one DLNA renderer will fight. For example, Lumitunes' 1 s transport
poll would see MA's track and auto-advance its own queue. Add an explicit **music source** per
speaker:

- `source: 'lumitunes'`: the current behaviour. Lumitunes' `Player` drives the renderer.
- `source: 'music-assistant'`: Lumitunes' `Player` for that renderer goes passive. It stops
  polling, auto-advancing and `SetAVTransportURI`. Transport, volume and queue commands are
  proxied to MA, and state comes from MA events.

Switching source stops the other side first. In the UI, the Music tab gets a source toggle.
With MA selected, it shows MA's queue, MA's search across providers, and provider badges.

### A4. Work breakdown

| # | Task | Files | Notes |
|---|---|---|---|
| A4.1 | **MA client**: a WebSocket connection with reconnect and backoff, request/response by `message_id`, an event stream, and an optional auth token (newer MA releases need a long-lived token) | `src/ma/client.js` (new) | Uses the existing `ws` dependency. Pin a minimum MA server version and check it at connect via the server-info message. |
| A4.2 | **Settings**: MA URL, token, a "Test connection" button and a player-mapping picker that links each MA player to a LiteTunes device. Mapping is matched by DLNA UDN, falling back to IP. | `src/store.js`, `public/app.js` | Store the token server-side only and never return it from `GET /api/state`. |
| A4.3 | **`MaPlayer` adapter** with the same surface as `Player` (`snapshot()`, `play/pause/next/prev/seek/setVolume`). Exposed as output kind `ma`. | `src/ma/player.js` (new), `src/hub.js` | Hub picks the `Player` or the `MaPlayer` per source. `snapshot()` gains `source` and `provider` fields. |
| A4.4 | **Search and browse**: `music/search` across providers; library, playlists and radio; "play now", "play next", "add to queue", "start radio" | `src/server.js` (`/api/ma/*`), `public/app.js` | Results carry MA `uri`s such as `spotify://track/…` and `apple_music://…`. |
| A4.5 | **Scene, schedule and show actions**: `maPlay {uri, player, enqueue, radioMode}`, `maTransport`, `maVolume` | `src/hub.js` `runActions` | Lets a Christmas scene start a Spotify playlist. Scenes keep URIs, not provider credentials. |
| A4.6 | **Now-playing bridge**: MA `player_updated`/`queue_updated` events become internal `track-changed` and `position` events. Later the show engine (B3) and music-reactive mode (B4) use them. | `src/ma/player.js` | Position interpolation between MA updates. |
| A4.7 | **Announcements and ducking**: through MA's announcement feature, play a short clip (a scare sound or "show starts in 5 minutes") over the music, then resume | action `announce {url}` | Used by Halloween triggers (B7). Fall back to Lumitunes' own pause → play clip → resume when MA isn't in use. |
| A4.8 | **Simulator and tests**: a mock MA WebSocket server in `sim/ma-mock.js`, with integration tests for search → play → events → passive DLNA player | `sim/`, `test/ma.test.js` | CI stays hardware-free and MA-free. |
| A4.9 | **Docs**: a compose example running Lumitunes and MA side by side (both `network_mode: host`), plus setup notes for each provider | `docker-compose.yml`, `README.md` | |

### A5. Provider notes (verify against the pinned MA version)

| Service | Through MA | Caveats |
|---|---|---|
| **Spotify** | Spotify music provider. Separately, MA's **Spotify Connect** plugin can make the LiteTunes appear as a target inside the Spotify app. | Needs Spotify **Premium**. Spotify's public audio-features and audio-analysis endpoints are closed to new apps, so don't plan on Spotify beat data. Do our own analysis (B4). |
| **Apple Music** | Apple Music music provider | Needs a subscription and an in-MA login. The provider has been marked beta. Treat it as best-effort. |
| **Pandora** | **Unverified: not yet confirmed that the pinned MA release ships a Pandora provider. Confirm before committing to this (human check in `docs/sprints/HUMAN_CHECKS.md`).** | Pandora has no official public API. If MA lacks the provider, Lumitunes won't build one. Document it as unsupported, or as "cast from the phone via MA's AirPlay/Spotify Connect-style receivers if available". |
| Also available | TuneIn and radio, YouTube Music, Tidal, Qobuz, Deezer, SoundCloud, Plex, Jellyfin, Subsonic, local files | These come with MA at no extra cost. Market them as "anything Music Assistant can play". |

**Licensing note for public displays:** music that drive-by visitors hear can count as public
performance. Personal streaming accounts generally don't cover that. The docs should say this
in one neutral sentence. It is a user concern, not something Lumitunes enforces.

### A6. Definition of done for Part A

- With MA configured, a user can search Spotify or Apple Music in Lumitunes and play to the
  LiteTunes speaker. Transport and volume work from Lumitunes and from MA's own UI, and both
  stay in sync.
- Lumitunes never fights MA for the renderer. This is covered by an integration test.
- Scenes and schedules can start MA content.
- Track-change events are available on the internal bus and on the WebSocket API.

---

## Part B: features for a modular, seasonal show display

Features are ordered by dependency. Each one names the problem it solves for a holiday
display.

### B1. Device registry and multi-unit support (foundation)

Large displays use several LiteTunes units: porch, roofline, yard. Refactor the single
`client`/`light` in `Hub` into `devices: Map<id, {client, light, relays, meta}>`. Each unit
gets its own IP, name, effect names and socket names. API routes gain an optional `:deviceId`,
and the existing routes keep targeting the default unit, so v0.1 API users don't break. Every
action gets an optional `device` field, and `"*"` means all units.

Add **groups**, for example "Front yard = units A+B", and **fan-out with stagger**, which sends
to every unit in a group with an optional offset per unit for chase effects across the yard.

### B2. Props, layouts and season profiles (the modular core)

This is the main answer to physical configurations changing from season to season.

- **Prop**: a named physical thing bound to an *output*. An output is a LiteTunes socket,
  GPIO pin, effect channel, or (later) an external fixture from B6. A prop has a type
  (inflatable, fogger, spotlight, animatronic, string lights, projector, speaker), a power
  draw in watts, a minimum on/off time, a warm-up time (foggers), and a photo or icon.
- **Layout**: a set of props with positions on a **yard map**. The map is an uploaded photo of
  the house with tappable hotspots, or a simple grid. It is what a phone user sees on the Home
  tab: tap the skeleton on the lawn to toggle it.
- **Season profile**: a bundle of layout, effect names and colours, scenes, schedules, shows,
  playlists (MA URIs) and theme. Examples: "Halloween 2026", "Christmas 2026", "Off-season".
  Switching profile changes all of these at once. The data model moves from top-level
  `scenes`/`schedules` to `profiles[id].{…}`, with a migration (B12).
- **Wiring map and setup wizard**: when a profile is activated, show a checklist such as
  "Plug *Fog machine* into Unit A, socket 3". Then run a **walk test**: each prop pulses in
  turn while you confirm it on your phone outside. This catches wiring mistakes before
  show night.
- **Power budget**: warn when the props on one unit or circuit exceed a configured wattage.
  Foggers and inflatables add up.
- **Profile import and export**: as a single JSON file or as a share link. Community "season
  packs" carry scenes and shows that refer to props by *role* (`role: "fogger"`). On import, the
  user maps roles to their own props.

### B3. Show engine: timelines synced to music

A **show** is a timeline of cues for one song, or a song-agnostic loop:

```json
{ "id": "wizards-in-winter", "track": {"uri": "spotify://track/…", "durationMs": 185000},
  "offsetMs": -180,
  "cues": [
    {"at": 0,     "do": [{"type":"effect","n":3,"device":"roof"}]},
    {"at": 12400, "do": [{"type":"prop","prop":"mega-tree","on":true}]},
    {"at": 48000, "do": [{"type":"effect","n":6,"device":"*","staggerMs":120}]}
  ] }
```

- **Clock**: the show engine follows the now-playing position from the DLNA poll or MA events.
  It interpolates locally, re-syncs on drift greater than 300 ms, and applies `offsetMs` for
  renderer buffer latency. A **latency calibration** screen has a tap-along to a click track.
- **Auto-attach**: when a track starts that has a show, from any source including Spotify
  through MA, the show runs. Otherwise the season's *default look* runs (B4 or a scene).
- **Authoring**: a timeline editor in the PWA. It shows a waveform for local files and a plain
  time ruler for streamed tracks. Cues can be **tapped in live while the song plays** and
  nudged afterwards. Timing marks can be imported from Audacity label files and xLights
  `.xtiming` files, which many display hobbyists already have.
- **Playlists of shows**: a *show set* such as "Christmas 6–10 pm" runs songs in order with
  intermissions. An intermission is a static scene plus an optional announcement.
- **Safety**: cues are rate-limited per output, using the prop's minimum on/off time, so a
  dense timeline can't burn out a relay. Show-critical cues are double-sent (§0).

### B4. Music-reactive mode (no authoring)

For songs without a hand-made show:

- **Local files**: analyse offline with ffmpeg, which already ships in the image, to get
  loudness and onsets. Derive BPM, sections (verse, chorus, drop) and energy. Cache the result
  per track. This avoids a new npm dependency.
- **Streamed tracks**: Spotify's analysis API isn't available. Options, in order of preference:
  (a) analyse the audio MA sends to a Lumitunes-hosted capture endpoint, only if the pinned MA
  version offers a supported stream tap; (b) a **mic-input mode**, where a phone or USB mic
  near the speaker sends energy and onsets to the server over WebSocket; (c) fall back to tempo
  and genre metadata from MA plus a generic energy curve.
- **Mapping**: effects get an energy rating, entered by the user or set by B10. High-energy
  sections pick high-energy effects. Section changes trigger an effect change. Downbeats can
  pulse props that the user has marked safe for fast switching. Per-season palettes restrict
  effects: Halloween uses only the purple, orange and green effects.

### B5. Calendar, sun and context-aware scheduling

- **Sun-relative times**: "sunset + 15 min", "sunrise − 30 min", computed locally from
  latitude and longitude. This is a small pure-JS solar calculation with no dependency or
  network call.
- **Date-ranged schedules** belong to a profile: "Nov 25 – Jan 6", "every Fri/Sat in October,
  Oct 31 all evening".
- **Special nights**: Halloween peak window, Christmas Eve extended hours, New Year's Eve
  countdown show at 23:59:00, all set as date overrides.
- **Quiet hours and neighbour mode**: a hard cap on volume or music after a configured time.
  Lights continue silently. This helps with HOA or city ordinances.
- **Countdown widgets**: "Show starts in 12 min" on the guest page, and "N days to Christmas".

### B6. External fixtures (go beyond 10 effects)

Add a small **output adapter** interface (`setOn`, `setScene`, `cue`) so props and cues can
target more than LiteTunes sockets:

- **WLED** (JSON/HTTP API; DDP later): pixel strips, matrix faces and singing trees, with real
  colour and preset control. This is the most useful addition for a high-end look.
- **Falcon Player (FPP)**: start or stop xLights sequences on an existing pixel show, so
  Lumitunes becomes the conductor and MA the jukebox.
- **Home Assistant**: anything HA controls (Hue, Govee, smart plugs, Shelly relays) through
  HA's REST/WebSocket API with a long-lived token.
- **MQTT** (publish only at first): DIY props such as ESP32 animatronics.

Each adapter is optional, off by default, and lives in `src/outputs/<name>.js`. LiteTunes
stays the reference adapter.

### B7. Interactive and event-driven features

- **Triggers**: incoming events run actions with a cooldown. Sources are an authenticated
  webhook (`POST /api/triggers/:id`), HA events (motion sensor, doorbell, contact sensor), an
  MQTT topic, and a guest-page button.
- **Halloween "scare" sequence**: a motion sensor fires. The music ducks or pauses (A4.7), all
  units switch to a strobe-style effect, the fogger socket pulses, the animatronic socket
  fires, and a scream clip plays. After 8 s the previous show state is restored. A per-trigger
  cooldown and an "armed" schedule (only 6–9 pm on Oct 31) are included.
- **Guest page** (QR code on a yard sign): a separate, limited, read-mostly page with its own
  revocable guest token. Guests see now playing, can vote or request from a curated list (MA
  playlist), "light the tree", "make it snow" (triggers a prop) and leave a holiday message.
  Rate limits apply per client and globally. The admin enables or disables it per profile.
  Read [SECURITY.md](../SECURITY.md) before this is exposed beyond the LAN. The recommended
  route is a separate reverse-proxied path that only exposes `/guest/*`.
- **Drive-by audio**: document using an MA group or a second MA player feeding an FM
  transmitter, with the LiteTunes speaker as the near-field speaker. The FM transmitter must
  be legal and low-power for the region.

### B8. Show operations dashboard

For the operator on show night:

- Live view: current profile, show set, song, next cue, each unit's last command time, guest
  activity and trigger log
- **Big red "All stop / safe"** button (music stop, foggers off, effects off) and a **"hold"**
  that freezes the show on a static look
- Manual override that times out back to the automatic show after N minutes
- A health panel. Because the device reports nothing, it shows "commands sent / last error
  per unit", MA connection state, and DLNA renderer reachability (SSDP and HTTP description
  fetch). That one is a real signal.

### B9. Unattended reliability for a weeks-long season

- **State reassertion**: every N minutes during show hours, re-send the intended power, effect
  and socket state. This recovers from power blips, someone using the physical remote, or a
  unit rebooting, without pretending to read state back.
- **Renderer watchdog**: if the speaker vanishes from SSDP or the HTTP description fails,
  retry with backoff, then resume the show set at the next song.
- **Weather hooks** through HA or a configured weather entity: rain or high wind turns off
  inflatables and foggers, and the music continues.
- **Notifications** through HA notify or ntfy, for "Unit B unreachable" or "show set failed
  to start".

### B10. Effect characterisation

The ten built-in effects are unnamed and opaque. Add a guided "**Effect lab**": run each
effect, then the user enters a name, dominant colours, speed (slow/medium/fast) and energy
(1–5), optionally with a short phone video. B4 uses this metadata for automatic mapping, and
B2's season palettes use it to filter. Effect metadata is stored per *hardware unit*, because
revisions may differ.

### B11. Home Assistant integration (two-way)

Publish through MQTT discovery: one `light` per unit with effects as an effect list, a `switch`
per prop, a `select` for season profile and show set, `button`s for scenes, and `sensor`s for
current show and song. Accept HA events as triggers (B7). This makes Lumitunes a first-class
part of a smart-home holiday setup without duplicating HA's job. MQTT needs one client
dependency, so open an issue first, per the contributing rules.

### B12. Platform work these features depend on

- **Schema versioning and migrations** in `Store`: a `schemaVersion` plus ordered migration
  functions with tests. `Store` currently does a shallow merge with defaults, which won't
  survive the move to profiles.
- **Event bus** inside `Hub` (`track-changed`, `cue-fired`, `trigger`, `device-error`), shared
  by the show engine, MA bridge, HA/MQTT and the guest page.
- **Auth scopes**: `admin` (the current token) and `guest` (B7). Cue-heavy features also need
  per-endpoint rate limiting.
- **Front-end structure**: `public/app.js` (about 580 lines of vanilla JS) will grow a lot with
  the yard map, timeline editor and dashboard. Split it into ES modules per tab, with no
  framework or build step, to stay consistent with the project.
- **Simulator upgrades**: multiple simulated units, an MA mock, an HA/MQTT mock, and a
  "show recorder" that logs timestamped UDP commands so show timing can be checked in CI.

---

## Part C: phased delivery

Phases are sized for one or two contributors. Every phase ships behind settings that are off
by default and keeps `npm test` green.

| Phase | Theme | Contents | Exit criteria |
|---|---|---|---|
| **0: Foundations** | Make room | B12 (schema migrations, event bus, front-end modules, show recorder in the sim), B1 device registry with backward-compatible API | Existing tests pass. v0.1 data files migrate. Two simulated units are controllable. |
| **1: Music Assistant** | The headline feature | A4.1–A4.9: MA client, `MaPlayer`, output ownership, search and browse UI, scene and schedule actions, MA mock and tests | A6 definition of done. Tested against a real MA instance with Spotify. |
| **2: Seasonal modularity** | Configure once per season | B2 (props, layouts, yard map, season profiles, wiring wizard, walk test, import/export), B5 (sun-relative and date-ranged schedules, quiet hours), B10 Effect lab | A user can build a Halloween profile, switch to Christmas, and get a correct wiring checklist. |
| **3: Shows** | Synced music and light | B3 show engine (clock, auto-attach, tap-in editor, timing import, show sets, safety limits), latency calibration | A hand-authored show stays within 250 ms of the music over a 4-minute song on the sim. Verified by ear and eye on hardware. |
| **4: Reactive and interactive** | Make it feel alive | B4 music-reactive mode (local analysis plus mic mode), B7 triggers, scare sequences, guest page, A4.7 announcements | A motion webhook fires a scare and restores state. The guest page works under rate limits and without the admin token. |
| **5: Operate and extend** | Run it all season | B8 dashboard, B9 reliability (reassertion, watchdog, weather, notifications), B6 adapters (WLED first, then HA and FPP), B11 HA MQTT discovery | The display runs unattended for 7 days on the sim soak test. WLED props work in shows. |

Suggested timing for the 2027 seasons: Phases 0–2 by **September 2027** (Halloween setup),
Phases 3–4 by **mid-October**, and Phase 5 by **mid-November** (Christmas setup).

---

## Part D: risks and open questions

| Risk or question | Mitigation |
|---|---|
| **Real-hardware behaviour is unverified.** v0.1 has only run against the simulator. | Do a hardware validation pass before Phase 3. Measure renderer latency, UDP command loss, the relay type and its safe switching rate, and effect change latency. Record results in PROTOCOL.md and set defaults from them. |
| **MA API changes** between releases | Pin a minimum MA version, keep the client thin, run contract tests against the MA mock, and add a nightly CI job against the latest MA Docker image. |
| **Pandora support** depends on MA | Confirm before Phase 1. If it's missing, document it as unsupported rather than building a scraper. |
| **Relay wear and inrush** from fast cues | Per-prop minimum on/off times enforced in the engine. Defaults are conservative (≥ 1 s) until hardware tests say otherwise. |
| **Public exposure** of the guest page | A separate scope and path, rate limits, a kill switch on the dashboard, and docs recommending a reverse proxy that only exposes `/guest/*`. |
| **DLNA sync accuracy** limits how tight shows can be | Set expectations: phrase-level sync on LiteTunes, beat-level on WLED via B6. Calibrate the offset per renderer. |
| **Scope creep into a full xLights replacement** | Non-goal. Integrate with FPP/xLights (B6) instead of building pixel sequencing. |

### Non-goals

- Implementing streaming-service APIs or DRM in Lumitunes itself
- Pixel-level sequencing on the LiteTunes, which the hardware can't do
- Pretending to read device state, per the project rules
