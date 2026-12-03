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
# edit docker-compose.yml: point /music at your music folder and set TZ
docker compose up -d --build
```

Open `http://<server-ip>:8080` on your phone and use **Add to Home Screen** to install it.

Prefer a prebuilt image? Replace `build: .` in `docker-compose.yml` with
`image: ghcr.io/mtaylor45/lumitunes:latest` (published for each release tag).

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

Lumitunes can connect to a [Music Assistant](https://music-assistant.io/) (MA) server and link
each LiteTunes unit to an MA player. This release sets up the connection and the link only.
Playback through MA is not available yet.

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

The token is stored only on the Lumitunes server, in the data file (`DATA_DIR/lumitunes.json`),
and it is never sent back to the browser. The data file is created with permissions `0600`
(readable only by its owner). Anyone with access to that file can read the token, so protect
`DATA_DIR` as you would any other credential.

## Configuration

| Env var | Default | |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `DATA_DIR` | `/data` | settings, scenes, schedules (`lumitunes.json`) |
| `MUSIC_DIR` | `/music` | music library (mp3, m4a, flac, wav, ogg, …) |
| `TZ` | UTC | time zone for schedules |
| `LUMITUNES_TOKEN` | *(none)* | if set, the API needs `Authorization: Bearer <token>`; open the UI once with `?token=<token>` |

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
`volumeRamp`, `play` (`library-shuffle` | `library-all` | `url`), `pause`, `stop`, `scene`, `wait`.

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
