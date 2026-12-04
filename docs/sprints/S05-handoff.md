# Handoff: run sprint S05

Written 2026-12-03 at the end of the session that ran S02–S04. A new session should read this
first, then follow `.claude/skills/sprint-runner/SKILL.md`.

## Start here

1. **Run the sprint runner.** Invoke the `sprint-runner` skill. It reads `docs/sprints/state.json`,
   which shows S01–S04 `done`, S05 `pending`, and `pausedReason` unset.
2. **Branch.** Develop on `claude/keen-cannon-qycq8j`. Push only there, never force-push, and
   open draft PRs only.
3. **Line up with the S04 PR.** Step 0 of the skill handles this:
   - If [mtaylor45/lumitunes#7](https://github.com/mtaylor45/lumitunes/pull/7) (S04) is still
     open, merge its head into the branch so S05 stacks on it.
   - If #7 is merged, reset the branch to the latest `main`. Use
     `git checkout -B claude/keen-cannon-qycq8j origin/main` after checking that HEAD is
     contained in `origin/main`.
4. **Run the usage gate** before the sprint and before every dispatch.
   - At handoff, the seven-day limit was at `allowed_warning` until 2026-12-09T20:00Z, which
     means conserve mode: one agent at a time, one model tier down.
   - S05 is not opus-critical.
   - If an agent dies with HTTP 429, commit a WIP checkpoint. Then either wait for the reset and
     `SendMessage` the same agent, or set `pausedReason` and `send_later`.

## S05 scope (from `docs/sprints/SPRINTS.md`)

**Seasonal I: props, layouts, season profiles (data and API).** Goal: one switch changes the
season.

Work:
- Prop, Layout and Profile schemas.
- A migration that moves the top-level scenes, schedules and stations into a default profile.
- `/api/profiles` and `/api/props`, plus activate.
- Role-based import and export with role→prop mapping.
- The `prop` action.
- Sample Halloween and Christmas packs in `examples/profiles/`.

Acceptance: a Halloween profile switches to Christmas in one call, and the scenes and schedules
change with it. An imported pack asks for role mapping, then runs.

### Carried into S05
The full text is in SPRINTS.md. The items:
- A few-ms gap between `effectiveSource` flipping and `Player.passive` flipping when MA settings
  are saved mid-play.
- A hub-level test that switching to Lumitunes cancels a running MA volume ramp. The fix is in;
  the test is missing.
- An unidentified flake: 1 failure in about 15 full runs at the S04 close.
- `volumeRamp` and the sleep fade bind the player when they fire.
- Rate limiting on `/api/ma/search` and `/api/ma/queue/play` before guest access.
- S04 UX lows.
- The real cause behind the `test/frontend.test.js` flush workaround.
- Deferred from S03: per-unit sleep timers, and reporting a group with no remaining members.
  These are multi-unit, so they are low priority (see below).

## Owner context and decisions

- **One unit.** The owner has a single LiteTunes unit. Multi-unit features are verified on the
  simulator only, and multi-unit hardware checks are deferred indefinitely. Prefer work that
  helps a single-unit setup.
- **Music Assistant names unverified.** No MA command or event name has been checked against a
  real server yet. They are marked ⚠ and kept in `src/ma/protocol.js` only, so a correction
  stays in one file. See `docs/sprints/HUMAN_CHECKS.md`.
- **The MA token travels only to the saved MA address.** Changing the URL clears it. Keep this
  rule for anything new.
- **Store schema is 2.** S03 and S04 added keys (`ma`, `ma.sources`) without a schema bump. S05's
  profile migration probably needs a real bump; follow the S01 migration conventions in
  `src/store.js` (ordered `MIGRATIONS`, `.v<N>.bak` backups, refuse on failure).
- **Per-sprint decisions** are logged in `state.json` under each sprint's `decisions`.

## Working rules

The sprint-runner skill and the role agents enforce these:
- Never skip, disable or weaken a test. When a test is wrong, fix its baseline with equal
  strictness and record why in `decisions`.
- No new runtime dependencies. Never merge or tag.
- Commits end with the session's Co-Authored-By and Claude-Session lines. No model IDs go in
  commits or PRs.
- A Stop hook requires everything to be committed and pushed before a turn ends. Checkpoint
  often.

## How the last sprints ran

These are lessons from S03 and S04.

- **Group the design's tasks** into about 8 dispatches (the cap is 14). Resume finished agents
  with `SendMessage` for fix rounds rather than starting new ones.
- **Have the test engineer write a throwaway reference implementation** in the scratchpad and
  deliberately break it. This proves the tests catch real bugs.
- **Write the contracts down.** Have the test engineer's settled contracts written to
  `docs/sprints/designs/<id>-test-contract.md` for the backend.
- **Check the test count.** Check `# tests` as well as `# fail`: `--test-force-exit` once dropped
  results silently. Run `npm test` three times before closing. Node 20 can't be run locally;
  CI covers it.
- **Have the UX review drive a real browser** (Playwright and the sims). It found real defects
  that the tests missed in both S03 and S04.
- **Re-check guarantees across awaits.** The S04 reviewer found that a flag-based guarantee
  needs re-checks after every await.

## Open items for the owner

- Review and merge PR #7 (S04), if it is still open.
- The checks in `docs/sprints/HUMAN_CHECKS.md`, especially the real-MA name check and
  Spotify/Apple Music playback.
- The daily scheduled task created earlier cannot push to GitHub, so sprints only run when
  started by hand.
