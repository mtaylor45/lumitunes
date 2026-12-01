# Contributing to Lumitunes

Thanks for helping. Bug reports, hardware reports and pull requests are all welcome.

## Getting started

You need Node 22 (Node 20 also works). There is no build step.

```bash
npm install
npm test          # unit tests + end-to-end tests against the simulator
```

To try the app without hardware, run the simulator and the server in two terminals:

```bash
npm run sim       # fake LiteTunes: UDP 48899, PCM TCP 48898, DLNA renderer on :49152
npm start         # http://localhost:8080
```

In **Settings → Device**, set the IP to `127.0.0.1` and the local UDP port to `48900`, so it
doesn't clash with the simulator's 48899.

## Ground rules

- **Keep `npm test` green.** Add a test for any behaviour you change. The end-to-end tests in
  `test/integration.test.js` run against `sim/simulator.js` on ephemeral ports.
- **Wire formats live only in `src/device/commands.js`.** Any protocol change must match
  [docs/PROTOCOL.md](docs/PROTOCOL.md). If you learn something new from real hardware, update
  the spec in the same pull request and say how you observed it.
- **The device has no status query.** All light and socket state is optimistic. Please don't
  add code that pretends to read state back from the device.
- **No vendor material.** Don't commit the original APK, decompiled code, or images and other
  assets from the official app. Describe behaviour in your own words instead.
- **Keep it dependency-light.** The runtime deps are `ws`, `fast-xml-parser` and
  `music-metadata`. Open an issue before adding another.
- **Front end:** vanilla JS, HTML and CSS in `public/`, mobile-first.

## Pull requests

1. Fork, then create a branch from `main`.
2. Keep changes focused; one topic per PR.
3. Describe what changed and how you tested it, including whether it was on real hardware or
   the simulator.
4. Add a line under *Unreleased* in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
