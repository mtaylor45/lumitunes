# Security

## Threat model

Lumitunes is built for a trusted home network.

- **No user accounts.** By default, anyone who can reach the HTTP port can control the lights,
  sockets, GPIO pins and speaker, and can send raw commands to the device (`POST /api/raw`).
- **The device itself is unauthenticated.** The LiteTunes accepts plain UDP commands from anyone
  on its network. Lumitunes can't fix that.
- **Anyone who can open the web UI can start an update** (About → Update), if the update helper is
  installed. An update pulls the latest commits from the configured GitHub repository, rebuilds the
  image and restarts Lumitunes, which interrupts a running show for a few seconds. The container itself
  has no Docker access: it only writes a request file, and the host helper (`scripts/update.sh`, run by
  a systemd unit as the checkout's owner) does the work. Set `LUMITUNES_TOKEN` to limit who can do
  this, or don't install the helper.
- **The update check contacts GitHub** (`api.github.com`) from the server when About is opened, at
  most every 10 minutes. Set `LUMITUNES_UPDATE_CHECK=off` to stop it.
- **Media is served without auth.** `/media/*` and `/art/*` stay open even when a token is set,
  because the speaker has to fetch tracks from them and can't send credentials. Anyone who can
  reach the server can download files from your music folder.

## Hardening

- Set **`LUMITUNES_TOKEN`** to a long random value. The API and WebSocket then require
  `Authorization: Bearer <token>` or `?token=<token>`. Open the UI once with `?token=<token>`
  and the browser remembers it.
- Mount your music folder read-only (`:ro`, as in `docker-compose.yml`).
- **Don't expose Lumitunes directly to the internet.** For remote access, use a VPN (WireGuard,
  Tailscale) or a reverse proxy that adds TLS and its own authentication. The token travels in
  clear text over plain HTTP.

## Reporting a vulnerability

Please report security problems privately using GitHub's
[private vulnerability reporting](../../security/advisories/new) instead of opening a public
issue. Include the version, how to reproduce it and the impact. You should get a reply within a
week.

Only the latest release is supported with fixes.
