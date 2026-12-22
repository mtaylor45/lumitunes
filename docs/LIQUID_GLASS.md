# Liquid Glass redesign (Lightwright style guide)

Lumitunes' web UI follows the Lightwright Liquid Glass style guide (v1, 22 Dec 2026). This page records how the guide
maps onto the app, the choices made where the guide leaves room, and how to check the result. It replaces the CSS
parts of [HIG_CHANGES.md](HIG_CHANGES.md); the HIG pass's accessibility work (names, focus, toasts, Dynamic Type)
carries over unchanged.

## Files

| File | What it is |
|---|---|
| `public/lightwright.css` | The guide's stylesheet (Appendix A), copied unchanged: tokens for night, day and Increase Contrast, product-line tints, glass, and the components. |
| `public/lightwright-ui.js` | The guide's helper (Appendix B), unchanged. A classic script in `<head>`: sets `data-theme`, `data-glass` and `data-motion` on `<html>` before the first paint, and exposes `window.LW`. |
| `public/app.css` | The app layer, loaded **after** `lightwright.css`. Only guide tokens, no colour literals. The old stylesheet was deleted, not layered over, so no old `.card`, `.row` or `.btn` rule collides. |
| `public/icons/sprite.svg` | One SVG sprite of Phosphor icons (MIT, credited in the file): fill style for places and objects, bold for actions. `icon(name)` in `js/icons.js` returns `<svg class="i"><use href="/icons/sprite.svg#name"/></svg>`. |

The service worker caches all four (`lumitunes-v6`).

## How the guide maps onto Lumitunes

- **Product line:** `data-line="light"` (amber). The theme defaults to night (dark). Settings › Appearance offers Auto, Light or Dark.
- **The content is the colour.** Effect colours appear only on the stage: the hero strip, the effect tile art and
  the logo. They reach the page through `--fx1`/`--fx2` or inline gradients. Every value goes through
  `stageColor()`, so only `#rrggbb` gets into a style attribute. Interface colour comes from the tint, so the UI stays
  readable whatever colours a user gives an effect. This also retires the old per-tile ink calculation: labels sit on
  the surface, below the art.
- **Navigation:**
  - Phones: four tabs (Home, Light, Music, Routines) in a floating glass tab bar, with the red Stop button beside it.
    Settings is the gear in the glass toolbar group, with the speaker picker.
  - At 900px and wider: a 248px glass sidebar, with Settings and About at its foot, and Stop at the top right.
  - Routes stay `#hash`. No element id equals a route name; a test checks this.
- **Stop:** one tap, no confirmation.
  - Every light goes off on all devices, whatever the target, and playing music is paused.
  - The toast offers **Turn back on**, which restores exactly what was on: each light with its effect, and the music.
  - Lumitunes can't read device state, so Stop always sends "off". It offers the way back only when something was on.
- **Now playing:** a glass capsule above the tab bar (phones) or bottom centre (wide). Its height is measured, so
  content and toasts always clear it.
- **Details:** sheets are a glass-thick panel.
  - Phones: a bottom sheet.
  - 900–1199px: a 372px panel on the right over a scrim, modal.
  - 1200px and wider: the same panel beside the page. The page makes room and stays usable, so there is no scrim, no
    `inert` and no focus trap.
  - Every panel has a Close button, and Escape works.
- **Hero:**
  - The name, then the state in words with an icon (for example, Light show · Effect 1).
  - Then a stage strip with one share per device, lit in that device's effect colours or unlit.
  - Then the actions. The power button is the one tinted button on Home and Light.
  - There is no level marker, because Lumitunes knows on, off and the effect, but not a level (show only what the app
    knows).
- **One tinted button per view.** Play/pause on Music. The power button on Home and Light. Update on About. None on
  Routines or Settings (Run and Save are neutral). Each sheet has at most one. A test renders every view and sheet in
  four fixtures to check this.
- **Status:** always a word plus an icon.
  - Connection shows only while reconnecting.
  - A playing effect shows "Playing" and a ring.
  - The selected option in a sheet has a check.
- **Type and layout:**
  - The guide's text styles, in sentence case, with no uppercase labels.
  - One large title per screen. Section headings are Title 3.
- **Switches:** the views' `button[role=switch]` keeps its semantics and handlers, with an inner `<span>` styled like
  the guide's switch.
- **Sliders:** volume shows its number beside the slider. Seek shows times.
- **Settings › Appearance:** Theme (Auto, Light, Dark), Glass (Clear, Solid) and Reduce motion (Auto, On, Off). These
  are radio groups with arrow-key roving, stored by `lightwright-ui.js`. Reduce motion set to Auto follows the
  device; On or Off overrides it.

## Deviations and judgement calls

- **Dynamic Type on iOS.** The guide sizes text in rem on a 16px root. On iOS, the root takes
  `font: -apple-system-body`, so text follows the iOS text-size setting. At the default size that root is 17px, so
  text is about 6% larger than the guide's figures. This was kept deliberately, as accessibility matters more than
  exact pixel sizes.
- **Pointer targets.** The guide's own CSS reduces chips and toolbar buttons to 38px under `(pointer: fine)`, which
  means mouse or trackpad only. Touch screens always get 44px. Segmented buttons are 38px with a 3px overlay above and
  below, so the hit area is 44px.
- **Toast with an action.** "Turn back on" stays until it is used or dismissed, rather than timing out, so nobody loses
  the way back by being slow.
- **Glass budget.** At most four blurred surfaces show at once. Phones: toolbar group, capsule, tab bar and panel.
  Wide: sidebar, toolbar group, capsule and panel. The toast is solid.

## Checking it

- `npm test` includes the Liquid Glass checks in `test/frontend.test.js`. They cover:
  - tokens equal across themes
  - no colour literals in `app.css`, and every token it reads exists
  - stage colours sanitised
  - text styles
  - glass only on `.glass`/`.glass-thick` and off for Solid, Reduce Transparency and Increase Contrast
  - one tinted button per view and sheet
  - hero, tiles, Stop
  - 44px targets
  - Reduce Motion
  - panel modality
  - Appearance settings
  - nav
  - the icon sprite
- `node test/ui/hig-audit.mjs [outDir]` is a manual check that needs Playwright and Chromium; set `AXE_DIR` for
  axe-core. It boots the simulator and renders every screen at 390, 1024 and 1440 widths, in these modes: dark, day,
  Solid, Increase Contrast, Reduce Transparency, AX5 text and forced colours. It then checks:
  - target sizes (touch on the phone viewport)
  - overflow
  - content hidden under the bars
  - the number of glass surfaces
  - motion
  - axe
  - toasts
  - Stop and Turn back on, live
- Not covered here: a real iPhone, VoiceOver, and the iOS text-size setting on a device.

Screenshots of key screens from the audit run are in `docs/screenshots/glass/`. They cover phone dark and day, a
phone sheet, AX5 text, the tablet modal panel with Solid glass, and desktop with the panel beside the page.
