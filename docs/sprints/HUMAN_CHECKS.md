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

- [ ] **Two real units:** add a second LiteTunes, build a group with a 150 ms stagger and check
  that the chase looks even outdoors (the sim proves timing to ±20 ms, not the hardware).
- [ ] **Unreachable unit:** unplug one unit and confirm the "Not responding" row and the
  partial-failure toast (the simulator can't produce this state).
