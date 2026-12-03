# S04 UX review: Music tab, Music Assistant mode (U2)

Verdict: **not ready** until the two high findings are fixed (H1 operator status when MA is down or too old, H2 search results not announced). The MA-mode flows work end to end at 360x780 and 1280x800: switch, search, play next, add to queue, start radio, library actions, queue, transport, scene steps, and the disabled-source reasons. MA off renders no MA markup, and the snapshot check PASSes.

Scope: design `docs/sprints/designs/S04.md` section 6 (UI) and its copy. Scenarios: default, none, no-match, old, MA down (mock stopped), and MA off. Viewports 360x780 and 1280x800. Light and dark: the app is dark only (`color-scheme: dark`, no light tokens, S02/S03 decision). A light-scheme emulation still renders dark, which is recorded as a known limit, not a defect.

Screenshots: `docs/sprints/screens/S04/review-*` (new files only; the 13 existing files are untouched). Driver scripts and raw JSON are in the scratchpad, not in the repo.

## Fixes made (public/app.css only, scoped to MA markup)

1. MA mode tab bar (Search, Library, Queue) raised from 36px to 44px: `[role="tablist"][aria-label="Music Assistant"] button`.
2. Library chips raised from 36px to 44px: `[role="group"][aria-label="Library"] .chip`.
3. Inline "Settings" links in the source-toggle reason and the offline panel get a 44px hit area (padding with a matching negative margin, so layout does not move).
4. Scene MA step rows stack their selects (`.action-row.ma-step .row`). "Replace the queue" was clipped to "Replace the qu" at 360.

MA-off Music tab markup and CSS are not touched by these rules. The MA-off 36px tabs (Library, Sources, Radio, Queue) are pre-existing and left alone, since the MA-off UI must stay exactly as before.

Gates after the CSS change:
- `npm test`: `# tests 361`, `# pass 361`, `# fail 0`.
- `node test/ui/snapshot.mjs check WORKTREE`: PASS, run with no simulator of mine on the default ports. An earlier run with my simulator still running on UDP 48899 FAILed with 11 differences (speaker name leaking into the snapshot's discovery). That was environmental, not the CSS.

## Verified OK

- Source toggle: MA option disabled with a linked reason when unreachable ("Can't reach Music Assistant at that address - Settings") or unlinked ("This speaker isn't linked to a Music Assistant player - Settings"). `aria-describedby` resolves. Switching works and toasts.
- Search: focus stays in the field while typing and the value survives re-render. Provider badges and grouped sections (Tracks, Albums, Artists) render.
- Action sheet: focus moves into the dialog, Tab is trapped, Escape closes, focus returns to the opening row. Play now, Play next, Add to queue and Start radio each toast and change the queue. Radio stations have no Start radio. Artists have no Play next or Add to queue.
- Library: five chips with aria-pressed; Tracks lists items; Play now plays.
- Queue: remove drops one item; play/pause reaches MA.
- Settings picker: the same select node and focus survive a live update while focused. A control case (unfocused select) is rebuilt, so the test discriminates.
- No providers: copy is correct and "Open Music Assistant" links to the http origin. No match: `No match found for "zzqx"`.
- Too old: the offline panel reads "Music Assistant 2.4.0 is too old for LiteTunes. Update it to 2.5.0 or newer." and offers "Use Lumitunes instead".
- MA down: "Use Lumitunes instead" switches to Lumitunes and shows "Switched. Music Assistant didn't confirm it stopped."
- Scene editor: MA step types appear with MA on. An empty link blocks save with "Enter a Music Assistant link like spotify://playlist/…" (role=alert). A save with the three MA steps stores `maPlay`, `maTransport` (seek, 30) and `maVolume` (35). Running it returns ok.
- MA off: no `data-ma`, `masearch`, `maSource`, `maTab` or `prov-badge` markup in the Music tab. Snapshot PASS.
- Contrast: 14 text samples in MA mode, all at or above 4.5:1 (lowest 6.26:1). Focus ring (`--accent` #8b7bff) about 5.8:1 on the background.
- Focus: every keyboard stop in MA mode shows `:focus-visible` with a solid outline.
- No page errors or console errors in any run.

## Findings

Severity: blocker / high / medium / low. Owner: backend or frontend. Fixes that touch JS or markup are handed back, since the brief limits me to app.css.

| ID | Sev | Owner | Finding | Evidence | Concrete fix |
|---|---|---|---|---|---|
| H1 | high | frontend | MA is the active source but disconnected or too old: the first screen looks normal ("Music Assistant" selected, "Search Music Assistant to play something"). The warning is a red line under the speaker label and an offline panel, both below the fold at 360. Operator cannot see status at a glance. | `review-too-old-panel-360.png`, `review-ma-down-state-360.png` | In `sourceToggle()` (ma-music.js), show `maBlocker()` under the toggle when MA is active and blocked, not only when it is inactive. Keep the MA option enabled. Replace the now-playing subtitle with the blocker text while disconnected. |
| H2 | high | frontend | Search results are not announced. `renderView()` rebuilds `#view`, so the `data-live="maresults"` live region is a new node on every search (verified: same node does not survive). WCAG 4.1.3 (AA). "No match" and result counts are not reliably spoken. | Driver check "live region" FAIL | Move one persistent `role="status"` element outside `#view` (e.g. next to `#toast` in index.html). `runSearch` writes a short summary ("12 results" / "No match found for …") into it. Keep `aria-busy` on the results container. |
| M1 | medium | backend | After MA is too old, the server stays in `MA_VERSION_TOO_OLD` with `nextRetryAt: null`. Upgrading MA or swapping the mock to 2.6.0 does not reconnect; a manual Reconnect is needed. The Music tab offers no Reconnect. | Observed: mock 2.4.0 then 2.6.0, status still `failed` for 4 s and after | Retry on a slow timer for version failures too, or add a Reconnect button to the offline panel. |
| M2 | medium | frontend | Copy conflict: the red note says "Music Assistant is not connected" (`lastError` from the boot path) while the panel says "too old". | `review-too-old-panel-360.png` | Backend should set `lastError` from the same code as the status, or the frontend hides `lastError` when the panel names the cause. |
| M3 | medium | frontend | Disconnected MA mode says "Search Music Assistant to play something" and keeps transport buttons enabled. Copy should say MA is offline. | `review-ma-down-state-360.png` | In `nowPlaying()` (music.js), use the blocker copy when not connected. Copy-only change; it lives in JS, so handed back. |
| M4 | medium | frontend | Artwork that fails to load shows an empty grey box at 360 and the browser's broken-image glyph at 1280. `thumb()` (core.js) renders `<img>` only, with no icon fallback. | `review-search-results-1280.png`, `review-search-results-360.png` | Render the music icon behind the image and let a failed image show it (e.g. `onerror` removes the `<img>`, or an absolutely positioned img over the icon). |
| M5 | medium | frontend | Scene-step selects have no accessible name. `sel()` in routines.js adds no `aria-label`, so "Replace the queue", "Play it", "Seek to…" and the transport action select are unnamed (WCAG 4.1.2). | Source: `sel()` at routines.js:54 | Pass a label into `sel()` and set `aria-label` on each select, e.g. "Queue behaviour", "Play or start radio", "Transport action". |
| M6 | medium | frontend | Source toggle and the MA tabs use `role="radio"` / `role="tab"` without arrow-key roving focus or `tabpanel`. Both buttons are Tab stops, so the keyboard works, but the ARIA promises a different keyboard model. | `src-toggle`, `maTabsHtml()` | Either add arrow-key handling with roving tabindex and `aria-controls`, or use `aria-pressed` buttons. |
| L1 | low | frontend | Seek and Volume sliders are 28px tall in both modes (pre-existing). Passes WCAG 2.5.8 (24px) but not the project's 44px rule. | `targetsMa` in result JSON | Add a 44px hit area to `input[type=range]` (transparent padding) in app.css, or accept as pre-existing. |
| L2 | low | frontend | Library chips scroll sideways and "Tracks" is cut at the right edge at 360 with no hint. | `review-library-360.png` | Add a fade or peek on the right edge of `.chips` (CSS, next pass). |
| L3 | low | frontend | Toasts (3.2 s) cover search results, the no-match copy and scene steps on small screens. | `review-scene-maplay-error-360.png`, `review-no-match-360.png` | Show status toasts at the top, or keep them out of the content area on narrow widths. |
| L4 | low | frontend | Provider badges are 11px and the `.badge` base is 10px. Contrast passes; the size is small for guests on a sidewalk. | Source: `.prov-badge` in app.css | Raise to 12px. |
| L5 | low | backend | Auto-map by host does not work in this sandbox: the seeded unit's host is 10.10.10.254 while the simulated renderer is on 127.0.0.1, so `how: none`. I linked the speaker by hand through the Settings picker. Sim-only, but worth a hardware check. | `GET /api/ma/status` during setup | Hardware check (human check list). |
| K1 | known | frontend | A new scene opens with two default steps (Light power, Light effect), so a new MA scene starts with extra steps. Pre-existing, not S04. | `routines.js` default draft | None for S04. |
| K2 | known | n/a | No light theme. Dark only by decision (S02/S03). | Light-scheme emulation stays rgb(13,15,20) | None. |

## Notes on the review method

- Some first-screen screenshots were taken while the success toast was still up. Those were re-shot with a wait for the toast to clear.
- Tab order wraps out of `#view` to the browser chrome (`BODY`) after the last control. This is expected, not a fault.
- The scene-editor check's own step-count assertions were wrong (two default steps plus my extra adds). The saved MA step shapes were correct, so the findings above stand.
