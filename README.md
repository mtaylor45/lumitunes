# Lumitunes

[![CI](https://github.com/mtaylor45/lumitunes/actions/workflows/ci.yml/badge.svg)](https://github.com/mtaylor45/lumitunes/actions/workflows/ci.yml)

A self-hosted, open-source replacement for the **Sylvania LiteTunes** Android app. Lumitunes
runs in Docker and serves a mobile-first web app (installable as a PWA) that controls the
LiteTunes light show, its switched sockets and its built-in WiFi speaker. It also adds
things the original app never had: scenes, schedules, a wake-up fade, a sleep timer of any
length, internet radio, DLNA library browsing and a real play queue.

> Not affiliated with, endorsed by or sponsored by Sylvania, LEDVANCE or Macnie. "Sylvania" and
> "LiteTunes" are trademarks of their respective owners and are used here only to say which
> hardware this works with. The protocol was recovered by reverse engineering the official app
> for interoperability; see [docs/PROTOCOL.md](docs/PROTOCOL.md). This repository contains no
> code, images or other material from the original app.

## Features

| | Original LiteTunes app (v4.0) | Lumitunes |
|---|---|---|
| Light show on/off | ✓ | ✓ |
| 10 light effects | Cycle button / carousel | Grid of tiles you can rename and recolour, plus favourites on Home |
| Auto-off timer | 1/2/4/8/12 h | Any length; the 1/2/4/8/12 h options also arm the device's own timer, and music fades out |
| Sockets 1–6 | ✓ | ✓ named, hide the unused ones |
| GPIO 14/16/22 | Hidden tab | Advanced settings |
| Music on the speaker (DLNA) | Phone's own songs only | Server music folder, any DLNA media server, internet radio, URLs |
| Spotify, Apple Music and other streaming | – | Optional, through [Music Assistant](#music-assistant-optional), per speaker |
| Play modes | Sequential, repeat one, shuffle | Once, repeat all, repeat one, shuffle, editable queue |
| Auto-advance | Timer guess | Polls the renderer's transport state |
| Scenes | – | One tap: light, sockets, volume, music |
| Schedules | – | Time and days, any actions, e.g. a wake-up with volume fade-in |
| Multi-user / multi-device | One phone | Any browser; live sync over WebSocket |
| Raw PCM stream mode | Unreachable code | Experimental output (needs ffmpeg, included) |
| API | – | REST + WebSocket, easy to call from Home Assistant |

## Quick start

```bash
git clone https://github.com/mtaylor45/lumitunes.git && cd lumitunes
cp docker-compose.override.example.yml docker-compose.override.yml
# edit docker-compose.override.yml: point /music at your music folder and set TZ
docker compose up -d --build
```

Keep your own settings in `docker-compose.override.yml`, not in `docker-compose.yml`. Docker Compose
merges the two, git ignores the override, and updates can then pull new versions without touching it.

Open `http://<server-ip>:8080` on your phone and use **Add to Home Screen** to install it.

Prefer a prebuilt image? Replace the `build:` block in `docker-compose.yml` with
`image: ghcr.io/mtaylor45/lumitunes:latest` (published for each release tag). The update helper below
only works with the `build:` setup, because it rebuilds from this checkout.

### Updating

**About** (in the sidebar on a computer, or **Settings → About Lumitunes** on a phone) shows the running
version and build, and checks GitHub for new commits on `main`.

To update from the terminal, run this in the checkout:

```bash
scripts/update.sh            # pull, rebuild, restart (does nothing if already up to date)
scripts/update.sh --check    # only say whether an update is available
scripts/update.sh --force    # rebuild and restart anyway
```

It refuses to run if the checkout has local changes or isn't on `main`. If you edited
`docker-compose.yml`, move those settings into `docker-compose.override.yml` and run
`git checkout docker-compose.yml`. The show keeps running while the
image builds. Only the restart at the end interrupts it, usually for a few seconds. If the build fails,
the old container keeps running.

To get an **Update** button on the About page, install the update helper once on the host (Linux
with systemd; your user must be in the `docker` group):

```bash
sudo scripts/install-updater.sh              # sudo scripts/install-updater.sh --uninstall to remove it
```

The container gets no Docker access. The button only writes `data/update-request.json`, and a systemd
unit on the host runs `scripts/update.sh` when that file appears. Progress shows on the About page; the
full output is in `data/update.log`. Anyone who can open the web UI can press Update (see
[SECURITY.md](SECURITY.md)).

### Networking: please read

The LiteTunes is controlled over UDP at the fixed address **`10.10.10.254`**, the address the
unit uses on the WiFi network it creates itself. The machine running Lumitunes must be able to
reach that address, and the speaker must be able to reach Lumitunes over HTTP to stream music.
The usual setups:

1. **Bridge the speaker to your home WiFi.** These modules (Hi-Link HLK-RM04 class) have a
   web admin page at `http://10.10.10.254` where you can set up client/bridge mode. Then
   enter the unit's new IP under **Settings → Device**.
2. **Join the LiteTunes WiFi** from the Lumitunes host, using a spare USB WiFi adapter or a
   Raspberry Pi.

Use `network_mode: host`, as in the compose file. Multicast SSDP discovery and the
speaker fetching media from the container both depend on it. If the speaker can't reach the
auto-detected URL, set **Settings → Music → Media URL**.

### Try it without hardware

A full simulator (UDP control channel, PCM sink and a DLNA renderer) is included:

```bash
npm install
npm run sim &   # UDP 48899 / TCP 48898 / renderer on :49152
npm start       # then set Device IP 127.0.0.1 and Local UDP port 48900
```

Or use `docker compose --profile demo up`, which starts two simulated units; ports are listed in
`docker-compose.yml`.

### Multiple units and groups

One Lumitunes can control several LiteTunes units. Add each one under **Devices** (or with
`POST /api/devices`) and give it its own address and ports. One unit is the **default**. The
v0.1 routes (`/api/light/*`, `/api/relays/*`, `/api/gpio`, `/api/raw`) always act on the default
unit, so existing clients keep working.

A **group** is a named set of units, each with an `offsetMs` delay. Use it to stagger an
effect across units, for example a chase that moves from the front yard to the roof:

```bash
curl -X POST http://lumitunes.local:8080/api/groups -H 'Content-Type: application/json' \
  -d '{"id":"front","name":"Front yard","members":[{"device":"main","offsetMs":0},{"device":"roof","offsetMs":150}]}'
```

Actions take a `device` field: a unit id, a group id, or `"*"` for every unit. `staggerMs`
spaces the units out evenly instead of using each member's `offsetMs`. Light, relay and sleep
actions accept `device` and `staggerMs`. Music actions ignore `device`, because there is one player.

Each unit must have its own UDP local port (or `0` for automatic), and its own `host:port`.
Data saved by v0.1 is upgraded to the new format on first start, and the old file is kept as
`lumitunes.json.v1.bak`.

## Music Assistant (optional)

Lumitunes can connect to a [Music Assistant](https://music-assistant.io/) (MA) server and play
through it. MA does the streaming: Spotify, Apple Music and the other services are MA music
providers. Lumitunes searches them and sends MA's play commands to a LiteTunes speaker. Lumitunes
works without MA, and nothing changes for speakers that stay on Lumitunes.

### Setup

1. **Run Music Assistant** on your network. The compose file has a commented `music-assistant`
   service you can enable, or use your existing MA install. Lumitunes expects MA on port **8095**
   (`ws://<ma-host>:8095/ws`).
2. **Create a long-lived token** in Music Assistant. The menu for this is in MA's web UI under
   your user settings, and its name can differ between MA versions.
3. In Lumitunes, open **Settings > Music Assistant**, turn on **Use Music Assistant**, and enter
   the URL (for example `ws://ma.local:8095/ws`; `ma.local` and `http://ma.local:8095` also work)
   and the token. Press **Test connection**, then **Save**. The status row shows when it is
   connected.
4. **Link the unit.** Under *LiteTunes plays in Music Assistant as*, choose the MA player for
   this unit. Lumitunes first looks for an MA player whose ID matches the speaker's DLNA device
   ID (UDN), and then for one whose IP address matches the speaker. When it finds one
   automatically, the row says *Found automatically*. A choice you make yourself is kept.
5. **Add the music providers in MA.** In MA's web UI, go to **Settings > Providers** and add and
   sign in to each service you want. Lumitunes only searches providers that MA reports as
   available, and greys out the others in the search screen.

### Music providers

- **Spotify:** add the Spotify music provider in MA and sign in. This needs a Spotify **Premium**
  account. Free Spotify accounts can't stream to a player like this.
- **Apple Music:** add the Apple Music provider and sign in. This needs an Apple Music
  subscription. MA marks this provider as **beta**, so expect rough edges.
- **Pandora:** only if your MA version has a Pandora provider. **Unverified:** this has not yet
  been checked against a real MA server. If your MA doesn't list Pandora, it isn't available here.
- **Free and self-hosted:** MA can also play local files, internet radio (TuneIn) and servers you
  run yourself, such as Jellyfin, Plex or Subsonic. YouTube Music, Tidal, Qobuz, Deezer and
  SoundCloud are MA providers too, but each needs its own account, often a paid one.

The providers available depend on your MA version. Check MA's own provider list.

> **Public performance:** streaming-service terms are for personal use. Playing them to the public
> at a display, such as in a shop, venue or party, may need a public performance licence, so check
> yours.

### Source toggle

Each speaker has one source at a time: **Lumitunes** (its own library, radio, URLs and queue) or
**Music Assistant**. In the Music tab, choose **Lumitunes | Music Assistant** for a speaker. The
Music Assistant option is available only when MA is connected and the speaker is linked to an MA
player; otherwise it shows why.

- Switching stops the other side first. Switching to MA stops Lumitunes' playback on the
  speaker. Switching back stops MA's playback before Lumitunes takes over. If MA can't be reached
  on the way back, the switch still succeeds with a warning, so the speaker is never left without
  control.
- While a speaker is on MA, Lumitunes sends it nothing, so MA is the only controller.
- Lumitunes playback routes (for example `/api/player/queue`, `/api/player/url`) return
  `409 MA_SOURCE_ACTIVE` for that speaker. Scene and schedule `play` steps are skipped (the
  speaker's status shows why) unless the step sets `"takeOver": true`. This keeps a morning schedule from silently changing
  a setting you chose.
- A `maPlay` scene step switches the speaker to MA.

### Trying it without Music Assistant

`docker compose --profile demo up` starts `ma-mock`, a fake MA server on port 8095 with one
player. Set the Music Assistant URL to `ws://127.0.0.1:8095/ws`. Its `MA_MOCK_SCENARIO` setting
(see `docker-compose.yml`) can be `default`, `none` (no providers), `no-match` (search finds
nothing) or `old` (an MA version that is too old).

The token is stored only on the Lumitunes server, in the data file (`DATA_DIR/lumitunes.json`),
and it is never sent back to the browser. The data file is created with permissions `0600`
(readable only by its owner). Anyone with access to that file can read the token, so protect
`DATA_DIR` as you would any other credential.

### Season profiles and packs

A profile is a named set of scenes and schedules that you can switch in one call. A pack is a
profile saved as a JSON file that can be imported on another setup, with each role mapped to
one of your own props. The sample Halloween and Christmas packs are in `examples/profiles/`.
See [docs/PACKS.md](docs/PACKS.md) for the format and the import steps.

## Configuration

| Env var | Default | |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `DATA_DIR` | `/data` | settings, scenes, schedules (`lumitunes.json`) |
| `MUSIC_DIR` | `/music` | music library (mp3, m4a, flac, wav, ogg, …) |
| `TZ` | UTC | time zone for schedules. **Settings → Clock** shows the server time and zone the schedules use; `GET /api/health` returns them too |
| `LUMITUNES_TOKEN` | *(none)* | if set, the API needs `Authorization: Bearer <token>`; open the UI once with `?token=<token>` |
| `LUMITUNES_UPDATE_CHECK` | on | `off` stops About from asking GitHub whether an update is available |
| `LUMITUNES_UPDATE_REPO` | `mtaylor45/lumitunes` | the GitHub repository that About compares this build with (for forks) |
| `LUMITUNES_UPDATE_BRANCH` | `main` | the branch it compares with (`scripts/update.sh` reads the same variable) |

Everything else (device IP/ports, socket names, effect names and colours) is set in the UI.

Upgrading from a pre-release build called *Lumitune*? The old `lumitune.json` data file and
`LUMITUNE_TOKEN` variable are still read.

Lumitunes has no user accounts. Read [SECURITY.md](SECURITY.md) before exposing it beyond a
trusted LAN.

Building behind a TLS-intercepting proxy? Pass its CA:
`docker build --secret id=ca,src=/path/ca.pem .` The CA is used only during the build.

## API

All endpoints are JSON. `GET /api/state` returns everything; `ws://host/ws` pushes the same
state whenever it changes.

```
GET  /api/health             {ok, time, localTime, timeZone, utcOffset}   (the clock schedules run on)
GET  /api/about              version, build commit, server clock, update helper state
GET  /api/about/updates      compare with GitHub (?force=1 skips the 10-minute cache)
POST /api/about/update       ask the host update helper to update (409 UPDATER_MISSING / UPDATE_RUNNING)
POST /api/light/power        {"on": true}
POST /api/light/effect       {"n": 1..10}
POST /api/light/next-effect
POST /api/light/timer        {"minutes": 90}      DELETE /api/light/timer
POST /api/relays/:ch         {"on": true}         (omit "on" to toggle)
POST /api/gpio               {"pin": 14, "value": 1}
POST /api/raw                {"command": "FFAA MODE START BB"}
POST /api/player/queue       {"library": true} | {"items": [...]} [, "startIndex", "append"]
POST /api/player/url         {"url": "https://…", "title": "…"}
POST /api/player/{play,pause,toggle,stop,next,prev}
POST /api/player/seek        {"seconds": 42}
POST /api/player/volume      {"volume": 0..100}
POST /api/player/mode        {"mode": "once|repeat-all|repeat-one|shuffle"}
GET  /api/library?q=         POST /api/library/rescan
POST /api/outputs/discover   POST /api/outputs/select {"id"}   POST /api/outputs/manual {"location"}
GET  /api/servers/:id/browse?objectId=0
GET|POST|PUT|DELETE /api/{scenes,schedules,stations}[/:id]
POST /api/scenes/:id/run

GET  /api/devices            POST /api/devices  {"name", "host", "port"?, "localPort"?, "tcpPort"?}
GET|PUT|DELETE /api/devices/:deviceId
POST /api/devices/:deviceId/light/power           POST /api/devices/:deviceId/light/effect
POST /api/devices/:deviceId/light/next-effect     POST|DELETE /api/devices/:deviceId/light/timer
POST /api/devices/:deviceId/relays/:ch            POST /api/devices/:deviceId/gpio  and  /raw
GET  /api/groups             POST /api/groups
PUT|DELETE /api/groups/:id
POST /api/actions            {"actions": [{"type": "effect", "n": 3, "device": "front", "staggerMs": 100}]}
```

Home Assistant example (`configuration.yaml`):

```yaml
rest_command:
  litetunes_party:
    url: http://lumitunes.local:8080/api/scenes/party/run
    method: POST
```

Scene and schedule action types: `power`, `effect`, `relay`, `relaysAll`, `sleep`, `volume`,
`volumeRamp`, `play` (`library-shuffle` | `library-all` | `url`, with optional `takeOver`), `pause`,
`stop`, `scene`, `wait`, and the Music Assistant steps `maPlay`, `maTransport` and `maVolume`.

## Limitations

- **The device doesn't report state.** No status query exists in the protocol, so Lumitunes
  shows what it last sent. If someone uses the physical remote, the UI won't know.
- Effect names are invented. The original app only shows ten coloured buttons.
- The raw PCM output is experimental. That code path is dead in the official app, so it
  hasn't been confirmed on hardware.
- Tested end to end against the included simulator only. Feedback from real units is welcome.

## Development

```bash
npm install
npm test        # unit tests + end-to-end tests against the simulator
```

No front-end build step: `public/` is plain HTML, CSS and ES modules. See
[CONTRIBUTING.md](CONTRIBUTING.md). Have a real LiteTunes? A
[hardware report](../../issues/new?template=hardware_report.yml) helps a lot.

## License

[MIT](LICENSE)
