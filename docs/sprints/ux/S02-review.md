# S02 UX review (task U2)

Reviewed against `docs/sprints/ux/S02.md`, WCAG 2.2 AA and the builder, operator and guest users.
Driven with Playwright at 360x780 and 1280x800 against two simulators plus one dead address
(Front, Roof, Fence, group "Front yard"). Screenshots: `docs/sprints/screens/S02/u2/` (prefix 360- or 1280-).
Owner decisions applied: no Home devices glance, no All off. Known S03 gaps (Settings > Sockets and
Advanced device selects, sheet focus trap, fetch-reject toast) are not re-reported. Note: the
fetch-reject toast does exist and works (`360-offline-toast.png`, role="alert").

## Verdict

Pass with findings. No blockers. Single-unit UI is unchanged apart from the one permitted button
(`snapshot.mjs check WORKTREE` PASS, `npm test` 180/180). The multi-unit flows work end to end. The
open items are form polish (stale errors, one missing warning) and one coverage gap.

## Fixes made (public/app.css only)

1. `--line-strong: #6b7490` was already present. Measured: 3.42:1 on `--surface-2`, 3.78:1 on `--surface`,
   4.13:1 on `--bg`. All at least 3:1 for UI borders (1.4.11). Used on inputs, selects, unchecked switch, `.note.warn`.
2. `.toast.err` now dark text `#111` on `--danger`: 6.35:1 (was white, about 3:1). Merged into the
   base rule and removed the duplicate override at the end of the file.
3. `.fieldset` gets `margin-bottom: 14px`. Hints sat flush against the next field's label
   (`360-add-wifi-warning.png`, `360-edit-device.png`).
4. `.action-target` margin is now `10px 0 20px`. The "Device" label under a step hugged the previous
   step and read as that step's label (`360-scene-editor.png`).
5. `.option .badge.lg` gets `margin-left: 8px`. SELECTED and DEFAULT ran together (`360-switcher.png`).

Other contrast measured: `--danger` on `--surface` 5.91:1, `--muted` on `--surface` 6.92:1,
`--muted` on `--surface-3` 5.42:1. All pass.

## Findings, ranked

### Medium

M1. **Validation errors go stale.** After a failed submit, fixing a field does not clear its error, and
blur validation (spec 4.2, "on blur for host") is not implemented. Typing "not an ip" and tabbing out
shows the old "Give it a name" and "Enter its IP address" errors, with no error for the bad value.
Builder, outdoors, will think the form is still wrong. Screenshot: `360-add-wifi-warning.png`.
Fix (frontend): in `handleField` clear `sh.errors[key]` for the edited field (and `aria-invalid`),
and run `checkDevice` for `host` on `change`.

M2. **Typed 10.10.10.254 shows no warning.** Spec 4.3 place 2: the `.note.warn` should show under the IP
field when the typed host is 10.10.10.254, even with no clash. Today it only appears with a clash
(`warn boxes: 0`). This is the most common builder mistake. Screenshot: `360-add-wifi-warning.png`.
Fix (frontend): render `wifiNote()` under the host field when `sh.draft.host.trim() === WARN_IP`.

M3. **"Turn on to check" step is missing.** Success shows "Added Roof." and Done only. The spec marks it as
an optional addition, and it was not on the owner's drop list, so confirm with the owner. Without it the
builder has no proof the address is right before leaving the sheet. Screenshot: `360-add-success.png`.
Fix (frontend, small): button posting `/api/devices/{id}/light/power {on:true}` with the 4.4 status copy.

M4. **Sheets have no accessible name by id.** `#sheet` has `aria-label` fixed at "Choose device" in the
switcher, and `aria-labelledby` is null elsewhere (`sheet role/labelledby ["dialog",null,"Choose device"]`).
Check that the add, edit, group and scene sheets are not announced as "Choose device". Spec 11 asks
for `aria-labelledby` to the `h3`. Fix (frontend): set `aria-labelledby="sheetTitle"` and drop the
static label on open.

### Low

L1. **"Not responding" could not be exercised.** A UDP send to a closed local port does not set
`lastError` in the simulator, so the danger row, the hero note, the Edit sheet line and the 7.2 partial
failure toast were reviewed from code only (`target.js:77`, `devices.js:206`, `core.js:64`). Needs a
test with a client that raises a UDP error. Not visually verified.

L2. **Offline banner not seen.** The WebSocket stayed open when the server was closed in the harness, so
the 3 second banner did not show (`#offline` hidden). The banner markup and timer exist
(`index.html:25`, `app.js:27`). Re-test by killing the process.

L3. **"All devices" row uses the speaker icon** in the switcher and Settings (`360-switcher.png`). A speaker
suggests audio output. Use the `group` icon. Cosmetic.

L4. **Scene editor at 360: a Device select per step doubles the step height** (step 1 and 2 use 140 px). It
works and every control is 44 px or taller, but a four-step scene needs two screens. Acceptable;
consider showing the select only for steps whose device is not Default, behind a "Choose device" link.

L5. **Light view stacks three notes** (names, "Mixed" explanation, sockets) on group targets
(`360-light-group.png`). Merge the first two or collapse the Mixed explanation into a `details`.

L6. **Light theme.** There is none (`color-scheme: dark` only). Recorded per spec 0.7. A light colour scheme request renders
dark. Nothing to fix now.

### Pre-existing, out of S02 scope

- Touch targets under 44 px: chips 36 px (spec allows), Show socket / GPIO buttons 32 px, "Choose speaker"
  36 px, "Protocol notes" link 19 px, nav labels 11 px. Pre-existing. Nav label 11 px is below the 13 px rule.

## Checks that passed

- Single unit: exactly one `data-act="addDevice"`; no switcher, no group UI.
- Topbar button: name "Controlling Front. Change device", visible text matches (2.5.3), focus returns to
  `#deviceName` after choosing.
- Switcher: SELECTED and DEFAULT as text; `Mixed (2 of 3 on)` with text; hero `aria-pressed="mixed"` with
  dashed border and "Mixed · 2 of 3 on"; Sockets replaced by the one-device note.
- Add: empty submit shows both errors with focus on Name; name clash is case-insensitive; duplicate
  host and port copy matches spec; More options is closed by default and opens on a port error.
- Edit device: Make default helper, Remove confirm names groups, default device shows
  "Make another device the default first."
- Group editor: 44 px up, down and remove buttons, preview line, even stagger, Test chase, no horizontal
  scroll at 360 or 1280 (`overflow: false`).
- Fetch failure: toast "Can't reach Lumitunes. Check your connection." with `role="alert"`.
- Guest: Home at 360 shows hero, scenes and music without the switcher; no IP or acronym in the path.
- No console or page errors in either viewport.
