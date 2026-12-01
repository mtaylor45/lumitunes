# Security

## Threat model

Lumitunes is built for a trusted home network.

- **No user accounts.** By default, anyone who can reach the HTTP port can control the lights,
  sockets, GPIO pins and speaker, and can send raw commands to the device (`POST /api/raw`).
- **The device itself is unauthenticated.** The LiteTunes accepts plain UDP commands from anyone
  on its network. Lumitunes can't fix that.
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
