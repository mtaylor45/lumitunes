# S03 UX review: Music Assistant settings card

Verdict: not ready until the high findings are fixed. The card itself matches the spec at 360 and 1280.
Screenshots: `docs/sprints/screens/S03/review-*`.

## Fixed during review
- Token field (`input[type=password]`) was unstyled at 27 px; now 44 px (app.css).
- Reconnecting/failed status rows now include the next action (ma.js).
- Removed the duplicate token placeholder (ma.js).

## Findings
| ID | Sev | Owner | Finding |
|---|---|---|---|
| H1 | high | frontend | Offline banner never appears: each failed reconnect restarts the 3 s timer (S02 L2 still failing). |
| H2 | high | backend | SIGTERM leaves browser WebSockets open (`wss.close()` doesn't drop clients); page still says Connected; shutdown unbounded. |
| H3 | high | frontend | MA status frozen while typing or with unsaved changes (render skip + holdView). |
| M1 | medium | frontend | Offline banner scrolls away; should stay under the topbar. |
| M2 | medium | frontend | Offline: Save/Test/Reconnect/switch not disabled, no "You're offline." (known gap). |
| L1 | low | frontend | Buttons use aria-disabled, not disabled. |
| L2 | low | test | Reviewer saw totals 257/261/261; the orchestrator's 3 runs were stable at 261 — likely TAP output truncated by `--test-force-exit` when piped. |
| K1 | known | backend | `{minVersion}` not in state. |
| K2 | known | backend | API error bodies carry no `code`. |
| K3 | known | backend+frontend | "No match found" indistinguishable from manual "Not linked". |
| K4 | known | frontend | Disabled select reads "Linked player" while disconnected. |
| K5 | known | frontend | Live-region announcements may skip transitions. |

Verified OK: token never in DOM or API responses; field error moves focus; status/alert roles; 44 px targets; focus ring; countdown outside live region; auto-reconnect after mock restart; one mapping row for one unit with "Found automatically".
