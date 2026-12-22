# Apple HIG pass: what changed and why

> **Superseded in part.** The visual layer (tokens, materials, shell, tiles) has since been redone to the Lightwright
> Liquid Glass style guide: see [LIQUID_GLASS.md](LIQUID_GLASS.md). The accessibility work recorded here (names,
> focus, toasts, Dynamic Type, 44px targets) still applies; class names and token names below are historical.

This pass brings the Lumitunes PWA in line with Apple's Human Interface Guidelines for
accessibility, icons, colour, layout, materials and typography. The goal is an app that feels
native on an iPhone home screen and works one-handed outdoors at night. Every existing feature,
the dark appearance, the amber brand and the copy stay as they were.

It landed in five commits, one per phase:

1. Tokens and foundations
2. Shell layout
3. Accessibility
4. Scene icons and app icon
5. Verification (this document and the screenshots)

## Before and after, by screen

| Screen | Before | After |
|---|---|---|
| **Shell** (tab bar, top bar, mini player, toast) | <ul><li>Fixed 15px text that ignored the iOS text-size setting.</li><li>The content padding (90px) and the toast offset (84px) were guesses.</li><li>Blur had no `-webkit-` prefix, so iOS 17 and earlier got none.</li><li>The connection dot was colour only.</li><li>Toasts vanished after 3.2s, errors included.</li></ul> | <ul><li>Text follows Dynamic Type.</li><li>The mini player is measured into `--mini-h`. The content clears the tab bar and the mini player at any text size, and the toast sits above the mini player only while it shows.</li><li>The blur is prefixed and feature-gated.</li><li>The dot is a hollow ring while reconnecting and a filled dot when connected, with a live `aria-label`.</li><li>Errors stay until dismissed. Confirmations last 5s.</li><li>The page behind an open sheet is `inert`.</li></ul> |
| **Home** | <ul><li>The power button was pinned top-right, out of thumb reach.</li><li>Scene chips used emoji and were 36px tall.</li><li>The chip row gave no sign it scrolled.</li></ul> | <ul><li>The power button (64px) sits bottom-trailing in the hero, and the meta chips sit top-leading.</li><li>Scene chips use glyphs and are 44px tall.</li><li>The chip row fades at its trailing edge and wraps at large text.</li></ul> |
| **Light** | <ul><li>White labels on light effect gradients measured down to 1.3:1.</li><li>The "Playing" tag was 10px.</li><li>The "Show on Home" switch had no name.</li></ul> | <ul><li>Each tile picks dark or light ink, or puts a dark plate behind the label when neither works. Every label is at least 4.5:1.</li><li>The tag is Caption 1 (12px).</li><li>The switch is labelled by its text.</li></ul> |
| **Music** (local and Music Assistant) | <ul><li>Ranges were 28px tall with an 18px thumb.</li><li>Segmented buttons were 36px.</li><li>The current queue row was marked by colour only.</li></ul> | <ul><li>Ranges are 44px tall with a 28px thumb.</li><li>Segmented buttons are 44px, and they stack at large text.</li><li>The current row has `aria-current`, a play glyph and hidden "Now playing" text.</li></ul> |
| **Routines** | <ul><li>Scene tiles used emoji.</li><li>"Run" was 36px.</li><li>The schedule time was an inline 26px style.</li></ul> | <ul><li>Scene tiles use glyphs.</li><li>"Run" is 44px.</li><li>The schedule time is Title 1, set through the `.sched-time` class.</li></ul> |
| **Scene and schedule editor** | <ul><li>The delete button was an unnamed trash icon.</li><li>The icon was an emoji text field.</li><li>Day buttons were 38px.</li><li>The step rows squeezed at large text.</li></ul> | <ul><li>The delete button is named "Delete Party" (for example).</li><li>The icon is chosen in a radio-group picker of 15 glyphs, with one tab stop and arrow keys.</li><li>Day buttons are 44px and wrap on narrow phones.</li><li>The step rows stack at large text.</li></ul> |
| **Settings, Devices and groups** | <ul><li>Long addresses ran under the edit button at large text.</li><li>Switches were 32px tall.</li></ul> | <ul><li>Long strings wrap.</li><li>Switches keep their look and gain a 44px hit area.</li></ul> |
| **App icon** | <ul><li>`apple-touch-icon` pointed at the 192px PNG.</li><li>The 192px and 512px PNGs had transparent corners.</li></ul> | <ul><li>A new opaque 180×180 `apple-touch-icon.png`.</li><li>The 192px and 512px icons are flattened onto the brand background.</li><li>The maskable icon is unchanged.</li></ul> |

## Tokens

The `:root` block in `public/app.css` is now the only place that holds literal colours and
font sizes. Its media-query overrides are the one exception.

### Colour

| Token | Value | Use |
|---|---|---|
| `--bg`, `--surface`, `--surface-2`, `--surface-3` | `#0d0f14` … `#282d3a` | Backgrounds, cards and fills |
| `--line` / `--line-strong` | `#2b3040` / `#6b7490` | Hairlines; input and switch borders |
| `--text` / `--muted` | `#f2f4f8` / `#9aa3b5` | Primary and secondary text |
| `--c1`, `--c2` | `#fea022`, `#f29443` | Brand. They mean "on / active" and nothing else. |
| `--accent` | `#8b7bff` | Focus ring and interactive accent |
| `--ok`, `--danger` | `#3ddc97`, `#ff5d73` | Status |
| `--on-text` | `#111` | Text on `--text` fills: primary buttons, active chips, toasts, the power button when on |
| `--knob` | `#fff` | Switch and range thumbs, the "Playing" tag |
| `--scrim` | `#000` | Shadows, backdrops and masks |
| `--on-effect` | `var(--knob)` | Effect tile ink. Light tiles switch to `--on-text`. |
| `--glass-nav`, `--glass-mini`, `--glass-power` | `color-mix(…)` | Control-layer glass |
| `--hero-chip` | 85% `--surface` | The solid fill of the hero meta chips |
| `--effect-plate` | 60% `--scrim` | The label plate on effect tiles that no single ink can serve |
| `--shadow-*`, `--hairline-*`, `--backdrop`, `--log-*` | `color-mix(…)` on the tokens above | Shadows and hairlines |

### Type

All sizes are in rem of a 17px Body. On iOS the root font is `-apple-system-body`, so every
size follows the Larger Text setting. Elsewhere the root is 106.25%, which makes 1rem = 17px.

| Text style | Token | px at default | Used by |
|---|---|---|---|
| Large Title | `--t-large` | 34 | (available) |
| Title 1 | `--t-title1` | 28 | `.hero h1`, `.sched-time` |
| Title 2 | `--t-title2` | 22 | `.np-title` |
| Title 3 | `--t-title3` | 20 | `.sheet h3` |
| Headline | `--t-headline` | 17 | `.brand`, `.brand-btn` |
| Body | `--t-body` | 17 | body |
| Callout | `--t-callout` | 16 | (available) |
| Subhead | `--t-subhead` | 15 | `.chip`, `.hero .state`, sidebar links |
| Footnote | `--t-footnote` | 13 | `h2`, `.small`, `.sub`, `.note`, field labels, `.ma-sub`, `.field-error`, `.days` |
| Caption 1 | `--t-caption1` | 12 | `.times`, `.effect .num`, `.prov`, `.badge` (was 10), the "Playing" tag (was 10), `.log` |
| Caption 2 | `--t-caption2` | 11 | `.prov-badge`, tab bar labels (capped, see deviations) |

Views use utility classes for text styles: `.t-title1` … `.t-caption2`, `.strong` and
`.semibold`. No view sets a font inline.

### Spacing and shape

- Spacing runs `--s-1` to `--s-8`: 4, 8, 12, 16, 20, 24, 32 and 44px.
- `--target` is 44px.
- Rules this pass touched use logical properties (`inset-inline-*`, `margin-inline-start`).

## Deviations from the HIG, with reasons

| # | Deviation | Reason |
|---|---|---|
| 1 | **Dark appearance only.** | This is deliberate. The app is used outdoors at night, next to light displays. `color-scheme: dark` stays and there is no light theme. Increase Contrast and Reduce Transparency are honoured within the dark appearance. |
| 2 | **Tab bar labels stop growing at 16px** (`--t-tab`). | UIKit tab bars don't scale with Dynamic Type either. iOS shows the Large Content Viewer on a long press instead, and the web can't. Uncapped labels at AX5 would make the bar about 180px tall. Icons and labels stay readable at the cap. |
| 3 | **`-apple-system-body` applies only where `-webkit-touch-callout` is supported**, which in practice means iOS. | On macOS Safari the same keyword is 13px, which would shrink the desktop layout. |
| 4 | **The hero's visual order and its DOM order differ.** | The chips appear above the title, but they come after the power button in the DOM. VoiceOver and Tab therefore meet the light's name, its state and the power button first, which is what you want with cold hands. The cost is that focus order doesn't follow the visual top-to-bottom order. |
| 5 | **Effect 6 (`#f0056a`→`#b20f62`) gets a dark label plate.** | Neither white (4.26:1) nor dark ink reaches 4.5:1 on it. User-edited colours that fail both inks get the same plate. |
| 6 | **Day buttons wrap onto a second row on phones narrower than about 375pt** (iPhone SE). | Seven 44px targets don't fit in 288pt. Shrinking them would break the 44px rule. |
| 7 | **The scene icon migration runs on read, in the client.** | The server seeds and packs still store emoji. The UI maps them to glyphs, and a scene is saved with its glyph name the next time it is edited. Nothing changes on the server. |
| 8 | **`prefers-reduced-transparency`** | The override is in place and verified in Chromium. As far as we know WebKit doesn't expose this media feature yet, so on iPhone the iOS setting may not reach the page. The rest of the glass already sits on near-opaque fills (88–92%). Check on a device. |
| 9 | **Forced colours** (Windows High Contrast) | Gradients drop out, as the browser forces them to. The layout and labels hold up (`docs/screenshots/hig/390x844/forced`). This mode isn't an iOS target. |
| 10 | **`icon-192.png` and `icon-512.png` are now full squares.** | Launchers that don't mask "any"-purpose icons show them square. Android's adaptive icon still uses the unchanged maskable icon. |

## Product decisions to confirm

These were left as they are, or chosen conservatively. Each needs an owner's call.

- **Should the whole hero card be the power toggle?** Today only the 64px button is. A
  card-sized target would suit gloves better, but it would clash with the two chips inside the
  card, which have actions of their own.
- **How long should a cleared error last?** An error toast now goes away on the next action that
  succeeds. An alternative is to keep it until it is dismissed.
- **Should the server seeds move from emoji to glyph names** (`src/store.js` and the
  `examples/` packs)? It isn't needed, because the client maps them, but it would make stored
  data match the UI.
- **The effect 6 plate.** The alternative is to darken that default pair slightly so white ink
  passes. That changes a colour taken from the original app.

## Verification

### Automated checks in `npm test`

The new tests are the `HIG …` cases in `test/frontend.test.js`. They cover the following:

- **Colour literals.** No hex colour appears outside `:root` token definitions.
- **Tokens.** The named tokens exist, and the Increase Contrast block is present.
- **Type.**
  - Every `font-size` is a text-style token in rem, and none is below Caption 2.
  - The root follows Dynamic Type on iOS.
  - No view sets a font inline.
- **Materials.**
  - Blur appears only on the tab bar, mini player and power button.
  - Each blur has both prefixes and sits inside `@supports`.
  - Every blur is switched off under Reduce Transparency, and that override comes after the blur in the stylesheet.
- **Effect tile contrast.**
  - All 10 default effects are at least 4.5:1, recomputed independently of `effectInk`.
  - 400 random user colour pairs, plus edge cases (black/white, invalid, empty), are also at least 4.5:1.
  - The tile markup carries the chosen ink.
- **Shell.**
  - The power button keeps its label and state, isn't absolutely positioned, is at least 56px, and comes after the title in the DOM.
  - The content and toast spacing come from `--mini-h`.
  - Chip rows have the fade mask and wrap in a rem-based container query.
- **Accessible names.**
  - Every view (single unit, two units with a group, Music Assistant active, local or off, every music tab) and every sheet (timer, output, effect, scene and schedule editors new and existing with every step type, Music Assistant item, switcher, add and edit device, new and existing group) is rendered.
  - The test fails on any `<button>` or `<a>` without text or `aria-label`/`aria-labelledby`.
  - It found two gaps, the editor's delete button and the effect sheet's switch, and both are fixed.
- **44×44 targets.**
  - These controls are at least 44px: chips, segmented buttons, day buttons, ranges, buttons, icon buttons and the now-playing links.
  - The switch has its `::before` hit area.
  - No view shrinks a target inline.
- **Toasts.** Errors are `alert`s with no timeout and are dismissible. Confirmations are `status`es lasting at least 5s. Pause on hover and focus is wired up, and success clears an earlier error.
- **Reduce Motion.** It covers the effect tap scale, the switch and glow transitions, the glow drift and the sheet slide.
- **Status without colour.**
  - The connection dot has `role="img"`, a live label and a hollow offline state.
  - The page behind a sheet is `inert`.
  - Closing a sheet returns focus to its opener.
- **Scene icons.**
  - There are 15 glyphs, and every emoji in the seeds and example packs maps to a specific glyph.
  - Junk, markup and prototype keys fall back to sparkle. The test caught a real `constructor` bug here.
  - No emoji is rendered.
  - The picker is a radio group with one checked item and one tab stop.
  - `pickIcon` stores only known glyph names.
- **App icon.** The 180×180 RGB touch icon exists, the 192 and 512 icons have no alpha channel, and the maskable icon remains.

### Browser audit: `test/ui/hig-audit.mjs`

This is a manual Playwright run, like `snapshot.mjs`. It isn't part of `npm test`.

```bash
node test/ui/hig-audit.mjs                       # writes docs/screenshots/hig and report.json
AXE_DIR=/path/with/node_modules/axe-core node test/ui/hig-audit.mjs   # add axe-core checks
```

The audit boots the simulator, the Music Assistant mock and the server, with two units, a playing
queue, a favourite effect and a schedule. It then visits 10 screens at 390×844 and 1024×1366
under these modes:

- default
- Increase Contrast
- Reduce Transparency
- AX5 text: a 53px root font, at 390 only
- forced colours, at 390 only

That makes 80 states. For each state it checks:

- that every visible control is at least 44×44 (`getBoundingClientRect`, counting `::before` hit areas)
- that there is no horizontal overflow and no text spills out of its box
- that the last row isn't hidden under the tab bar or mini player
- that no `backdrop-filter` is active under Reduce Transparency
- that no animation is running and the tap, switch and glow transitions are `0s` under Reduce Motion, after pressing an effect tile
- axe-core: `color-contrast`, `button-name`, `link-name`, `label`, `aria-*-name`, `target-size`, `nested-interactive`

It also runs a live toast check:

- An error is still showing after 6.5s, has `role="alert"`, and its close button is at least 44px and dismisses it.
- A confirmation is still showing at 4.6s and stays while hovered.
- An error disappears after the next successful action.

**The last run passed all 80 states and the toast check.** axe-core 4.14.1 ran on the 70
non-forced states. It isn't a dependency of the app: it was installed in a scratch folder and
passed in through `AXE_DIR`. The report is in `docs/screenshots/hig/report.json`.

### Screenshot matrix

The screenshots are in `docs/screenshots/hig/<viewport>/<mode>/<screen>.png`. They are
palette-compressed with FASTOCTREE and dithering to keep the repository small, so gradients
show slight dithering.

| | Viewports | Screens |
|---|---|---|
| Modes `default`, `contrast`, `transparency` | 390x844, 1024x1366 | `home`, `light`, `music-local`, `music-queue`, `music-ma`, `routines`, `editor-scene`, `editor-schedule`, `settings`, `switcher` |
| Modes `large` (AX5), `forced` | 390x844 | the same screens |

### Acceptance criteria

| Criterion | Status |
|---|---|
| `grep -nE '#[0-9a-fA-F]{3,8}\b' public/app.css` lists only `:root` and media-query token definitions | Done (17 lines in `:root`, 1 in the Increase Contrast `:root`) |
| `grep -n 'font-size' public/js` returns nothing | Done |
| No `font-size` below Caption 2 | Done (tested) |
| Larger Text at maximum: no clipped or overlapping text, and the bars and sheet stay usable | Simulated at AX5 (53px root) in Chromium: no overflow, no spilled text, no covered rows. **Confirm on a device.** |
| Playwright screenshots at 390×844 and 1024×1366 with motion, contrast, transparency and forced-colours emulation | Done (`docs/screenshots/hig`) |
| axe-core: no contrast, name or target-size violations on each route | Done (axe-core 4.14.1 from a scratch install, not a dependency) |
| Every effect tile label is at least 4.5:1 for the 10 defaults | Done (unit test over the defaults from `deviceDefaults`, which are `ORIGINAL_EFFECT_COLORS`) |
| A test proves every icon-only control has an accessible name | Done |
| Error toasts persist until dismissed | Done (unit test and live check) |
| All interactive targets measure at least 44×44 in Playwright | Done (all 80 states) |
| No `backdrop-filter` is active with Reduce Transparency on | Done in Chromium. See deviation 8 for WebKit. |
| Nothing slides, scales or spins with Reduce Motion on | Done |
| `npm test` passes, with no tests skipped or loosened | Done. One existing assertion was made stricter: the Music Assistant queue's current row must now also carry `aria-current` and the visible mark. |
| VoiceOver walk-through on a device | **For the owner.** See the checklist below. |

## Manual device checklist (owner, on an iPhone)

Add the app to the home screen first, so it runs as the installed PWA.

1. **Home screen icon.** The icon is the amber-to-magenta bulb on a dark square, with no black
   corners and no white halo.
2. **Larger Text.** Go to Settings → Accessibility → Display & Text Size → Larger Text, turn on
   Larger Accessibility Sizes and drag to the maximum. Then visit each screen:
   - [ ] Home
   - [ ] Light
   - [ ] Music, local mode
   - [ ] Music, Music Assistant mode
   - [ ] Routines
   - [ ] Scene editor
   - [ ] Schedule editor
   - [ ] Settings
   - [ ] Devices and groups

   On each, check that no text is clipped or overlapping, that the tab bar and mini player stay
   usable, that the last row scrolls clear of the bars, and that the sheet scrolls and closes.
3. **Increase Contrast** (Accessibility → Display & Text Size). Hairlines and secondary text are
   stronger, and the bars are solid.
4. **Reduce Transparency.** The bars and power button are solid. If they still look blurred,
   WebKit doesn't expose the setting yet (deviation 8).
5. **Reduce Motion.** The hero glow doesn't drift, tiles don't shrink when pressed, the sheet
   doesn't slide and switches snap.
6. **VoiceOver walk-through, without looking at the screen:**
   - [ ] Power on. On Home, swipe to "Turn light on, toggle button" and double-tap. It should
     announce the pressed state.
   - [ ] Pick effect 3. Go to Light and swipe to "Effect 3". Double-tap. It should become
     "selected" / pressed.
   - [ ] Run a scene. On Home, swipe to the scene chips, then double-tap "Party". You should hear
     "Scene started".
   - [ ] Delete a scene. Go to Routines, choose "Edit Party", then choose "Delete Party". The sheet
     closes and Party is gone from the list. The Edit button that opened the sheet no longer
     exists, so VoiceOver focus lands on the page rather than a neighbouring scene.
   - [ ] Play music. Go to Music and double-tap "Play". The queue row reads "Now playing: …".
   - [ ] An error, such as unplugging the unit and pressing Next effect, is announced
     immediately and stays until "Dismiss".
