# Human checks

Items the sprint runner can't verify from the cloud: real hardware, real accounts, or owner
decisions. Sprints add to this list as they close. Tick an item when it's done and add the result.

## Known before round 1

- [ ] **Hardware validation (before trusting S08 timing):** measure DLNA renderer latency, UDP
  command loss, relay type and safe switching rate, and effect-change latency on a real unit.
  Record the results in `docs/PROTOCOL.md`.
- [ ] **Music Assistant (S03/S04):** connect to a real MA server. Confirm the command and event
  names and the auth flow against the pinned version.
- [ ] **Spotify Premium, Apple Music (S04):** play through MA to the LiteTunes.
- [ ] **Pandora (S04):** confirm whether the pinned MA release has a Pandora provider.
- [ ] **WLED and Home Assistant (S13):** test the adapters against real devices.
- [ ] **Release (S14):** review and merge the 1.0 PR, then push the `v1.0.0` tag.

## Added by S01

- [ ] **Optional:** if you have a data file from the pre-release *Lumitune* build
  (`lumitune.json`), add a copy to `test/fixtures/store/` to replace the hand-made legacy
  fixture.

## Added by S02

- **Deferred indefinitely (owner has one unit):** a group chase across two real units and the
  multi-unit partial-failure toast. Multi-unit timing is verified on the simulator only
  (±20 ms); treat it as unproven on hardware. Sprints must not depend on this check.
- [ ] **Unreachable unit (one unit is enough):** unplug the unit and confirm the device shows
  "Not responding" and a command reports the failure (the simulator can't produce this state).

## Added by S04

- [ ] **Spotify Premium and Apple Music through a real MA:** with Spotify Premium and an Apple
  Music subscription added in the pinned MA, search, play now, play next and add to queue to the
  real LiteTunes unit. Note whether MA's DLNA provider drives the unit well and whether the
  Apple Music beta works.
- [ ] **Pandora provider:** check whether the pinned MA release has a Pandora provider. Record the
  result in the Pandora row of `docs/ROADMAP.md` (A5) and remove the "Unverified" marker from the
  README.
- [ ] **Real MA after a source switch:** switch a unit from Lumitunes to Music Assistant, play
  something in MA, then confirm MA keeps control of the renderer (no Lumitunes commands
  interrupt it) and that switching back stops MA first. The simulator can't reproduce MA's own
  DLNA control.

## Added by S03

- [ ] **Music Assistant names (before S04 relies on them):** connect to your real MA server and
  confirm every ⚠ item in `src/ma/protocol.js` (endpoint, server-info, auth, `players/all`,
  player events, minimum version). Only that file and the mock defaults should need changes.
- [ ] **Token path:** note where MA's UI creates a long-lived token, so the README and the card
  hint can name it.

## Added by S05

- [ ] **Relay switching rate (non-blocking):** on the real unit, find the fastest safe on/off cycle for a relay channel. Compare it with the `minOnMs` and `minOffMs` defaults (1000 ms each, which are conservative). Record the result in `docs/PROTOCOL.md` and set the props' limits to match.
- [ ] **Effect-prop off (non-blocking):** an effect-kind prop turned off calls the unit's power-off, which turns the whole unit off, not only that effect. Confirm this suits your unit and your setup. If not, use a relay prop for anything that must switch on its own.
- [ ] **Halloween to Christmas on show hardware:** import `examples/profiles/halloween.json` and `christmas.json` with your own props as the mapping, activate Halloween, then Christmas. Confirm that the scenes and schedules change, that the props respond, and that the schedules stay disabled until you enable them.
