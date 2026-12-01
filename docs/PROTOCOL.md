# Sylvania LiteTunes — recovered protocol

Recovered by static analysis of the official Android app. Nothing here comes from
Sylvania/Macnie documentation; treat it as a best-effort interoperability spec.

| Artifact | Value |
|---|---|
| Package | `com.macnie.lite` ("Lite Tunes") |
| Version | 4.0 (versionCode 4), minSdk 8, targetSdk 15, signed 2015-01-16 |
| APK SHA-256 | `079816aa3c0c735f939b9271d53be9e5087a4effa0cc7ef36097c523b2067bff` |
| Source | Publicly downloadable APK, analysed locally. The APK and decompiled code are not redistributed here. |
| Tooling | REA 7.0.0 (`rea-agents`) with jadx-headless-mcp 0.8.0 (JAR SHA-256 `4b9a01c2…2a372`) |

The app is small: 28 first-party classes in `com.macnie.*`, plus `com.nietech.lite.*`
(a vendor "WiFi Media Player" SDK), `com.wireme.*` (a tiny DLNA media server) and
Cling 1.x (`org.teleal.cling`) for UPnP/DLNA.

## 1. Architecture

The LiteTunes unit is two independent things on one WiFi module:

1. **A light/relay controller** that takes plain-ASCII UDP datagrams.
2. **A standard UPnP/DLNA MediaRenderer** (speaker). The app plays music by running a
   DLNA *MediaServer* on the phone and telling the renderer to fetch tracks from it.

The module boots as a WiFi access point and the app hard-codes the device address
**`10.10.10.254`**, the factory default of Hi-Link HLK-RM04-class WiFi modules. The
legacy settings screen mentions `10.10.100.254` (the USR-WIFI232 default), so some
hardware revisions may use that address. Port numbers are fixed in code; there is no
discovery on the control channel.

| Channel | Transport | Port | Used for |
|---|---|---|---|
| Control | UDP, ASCII | device **48899** | lights, timer, relays, GPIO, PCM-stream control |
| PCM stream | TCP | device **48898** | raw PCM audio (legacy "WiFi Media Player" mode) |
| DLNA | SSDP 1900 + HTTP/SOAP | discovered | music playback, volume, seek |

## 2. Control channel (UDP 48899)

Every command is one UDP datagram whose payload is the ASCII string, with no terminator.

- `LedControler$ClientThread.run` (REA evidence `ev_919c24fc…`) sends from a socket
  bound to local port **4567** to `10.10.10.254:48899` and never reads a reply.
- `nietech.lite.net.UDPConnection.send` binds local port **48899**, sends to
  `ip:48899`, then waits up to 12 s for one reply datagram on the same socket. So the
  device answers to the sender's source port.

### 2.1 Light commands (`FFAA … BB` framing)

| Function | Payload | Source |
|---|---|---|
| Light show on | `FFAA MODE START BB` | `SendLedStartCmd(true)` `ev_afbc9329…` |
| Light show off | `FFAA MODE STOP BB` | `SendLedStartCmd(false)` |
| Select effect *n* (1–10) | `FFAA MODE CHOICE 0n BB` (for n < 10), `FFAA MODE CHOICE 10 BB` | `SendLedCtrlCmd` `ev_08b07c30…`, `SendLedCtrlCmdEx` |
| Auto-off timer | `FFAA TIME 0k BB` with k = 0…4 → **1, 2, 4, 8, 12 h** | `SendControlTime` `ev_d26be57b…`, `SetTimeActivity.SetRunTimer` `ev_e5345aa1…` |
| Relay/socket *c* (1–6) | `FFAA RELAY 0c ON BB` / `FFAA RELAY 0c OFF BB` | `SocketCtrlCmd` `ev_733d6120…` |

Notes:
- Effects have no names in the app. They are ten colour-coded "Light Function"
  buttons. Tapping the button cycles 1 → 10 → 1. The newer swipe carousel
  (`FuntionToActivity`) sends the same values.
- The timer index is `tm − 1`, where `tm` is the 1-based dial position. Selecting a
  timer also marks the light as on in app state.
- `SocketCtrlCmd(bOn, uid)` has inverted naming: the app sends `OFF` when its flag is
  true. The UI flag starts `true` and flips before sending, so the first tap sends
  `ON`. The wire format above is what matters.
- No status query exists. The device never reports power, effect or relay state,
  so any client must keep optimistic state.

### 2.2 GPIO (legacy tab)

`GPIO <pin> OUT <0|1>` for pins 14, 16 and 22. Replies are `GPIO OK` or `GPIO NOK`.

### 2.3 PCM streaming control

| Payload | Reply |
|---|---|
| `SOUND LRCLK <rate>` with rate ∈ {8000, 16000, 32000, 44100, 48000} | `SOUND OK` / `SOUND NOK` |
| `SOUND START` | `SOUND OK` |
| `SOUND STOP` | `SOUND OK` |

The legacy delay-relay constants `DATA  DELAY 0n ON|OFF` (two spaces) are defined
but never referenced.

## 3. PCM stream (TCP 48898)

`PlayerActivity` + `nietech.lite.media.DecoderTransfer` decode a local file with a
bundled FFmpeg (`libffmpeg_jni.so`). They then:

1. send `SOUND LRCLK <rate>`, where the rate is the file's rate snapped to the nearest
   supported value (or a fixed rate from Settings);
2. send `SOUND START`;
3. open TCP to `ip:48898` (5 s connect timeout) and write raw decoded PCM —
   **2 channels**, signed 16-bit (FFmpeg default `s16`, little-endian on ARM) — with
   no header or framing;
4. send `SOUND STOP` at the end.

This path is only reachable from `MainActivity`, which nothing launches in v4.0, so
DLNA is the shipping music path. Lumitunes implements PCM as an experimental output.

## 4. DLNA music path

`WifiPlayer` (Cling):

- Discovery: SSDP search; devices whose type contains `MediaRenderer` become
  speakers, and those containing `MediaServer` become libraries. The first renderer
  found is used.
- Play: `AVTransport.Stop` → wait → `SetAVTransportURI(url)` → `Play`.
- Pause/stop: `AVTransport.Pause` / `Stop`.
- Seek: `AVTransport.Seek(REL_TIME, "HH:MM:SS")`.
- Volume: `RenderingControl.GetVolume` / `SetVolume` (0–100, channel Master).
- Progress: polls `GetPositionInfo` and `GetCurrentTransportActions`. Auto-advance
  uses a local seconds counter compared with the track duration.
- Play modes: 0 = sequential with wrap, 1 = repeat one, 2 = shuffle.
- Library: `com.wireme.mediaserver` publishes the phone's MediaStore audio over HTTP
  as `http://<phone-ip>:<port>/<id>`. Other DLNA servers are browsed via
  `ContentDirectory.Browse`.

## 5. Other observations

- Permissions include `READ_PHONE_STATE`. The IMEI is used only as the DLNA server's
  serial (`WifiPlayer.LoadConfig`).
- `AudioTrackActivity` contains a hard-coded debug socket to `192.168.63.236:40000`.
  It is unreachable from the UI.
- There are no cloud endpoints, authentication or encryption. Anything on the
  device's network can control it.
