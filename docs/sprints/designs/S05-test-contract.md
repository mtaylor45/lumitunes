# S05 contracts settled by the tests (T1)

The backend must match these. They extend `designs/S05.md`; where the design was ambiguous or contradicted itself the
decision is marked **Settled**. Test files: `test/store.test.js`, `test/props.test.js`, `test/profiles.test.js`,
`test/packs.test.js`, `test/prop-action.test.js`, `test/integration.test.js`; helpers in `test/helpers/profiles.js`.
src modules are imported per test, so a missing module or export fails those tests, not the whole file.

## Store (`src/store.js`)
- Exports: `CURRENT_SCHEMA_VERSION = 3`, `MIGRATIONS` (length 3), `seedContent()`, `defaults()`, `migrate`, `StoreError`,
  `deviceDefaults`, `DEVICE_ID_RE`, `maDefaults`. `seedContent()` returns fresh `{scenes, schedules, stations}` equal to the
  S04 seed (party, relax, all-off; wake; two SomaFM stations).
- `MIGRATIONS[2]` exact output: `{...rest, props: [], layouts: [], activeProfile: 'default', profiles: [{id:'default',
  name:'Default', layout:null, theme:{accent:null}, playlists:[], scenes, schedules, stations}]}`; no top-level lists left.
  Absent list -> seed; `[]` stays `[]`; present non-list (null, string, number, boolean, object) throws -> Store refuses
  `STORE_MIGRATION_FAILED`, message names the key, file untouched, **no `.bak`** (also for a v1 file).
- `.v2.bak` holds the original bytes, is written once, never overwritten (not even after a flush). v0.1 and v1 files go
  straight to 3 with only their own `.v0.bak` / `.v1.bak`.
- Saved file: `schemaVersion` first; no top-level `scenes/schedules/stations`; profile key order
  `id, name, layout, theme, playlists, scenes, schedules, stations`; load -> flush -> load -> flush is byte-stable.
- Too new: `schemaVersion 4` -> `STORE_TOO_NEW`, message "supports up to 3".
- `v3Problem` -> `STORE_CORRUPT`, untouched, for: `profiles` present but not a non-empty array; a profile that is not a plain
  object; profile id missing or not matching `ID_RE`; duplicate profile ids; present `activeProfile` naming no profile;
  a profile's `scenes`/`schedules`/`stations` not an array (incl. `null`); `props`/`layouts` present but not arrays;
  duplicate prop ids; duplicate layout ids. The S02 device/group rules and the `ma` non-object rule apply to v3 files too.
- Not load errors: prop on a missing unit, layout listing a missing prop, profile naming a missing layout.
- **Settled:** absent `profiles` -> the default profile (seed); absent `activeProfile` -> the first profile's id; absent
  `props`/`layouts` -> `[]`. Only present-but-wrong refuses. `withDefaults` fills a profile's missing `layout` (null),
  `theme` ({accent:null}), `playlists` ([]) and keeps unknown profile keys.
- Accessors: `store.data.scenes|schedules|stations` are own, **non-enumerable** get/set accessors returning the active
  profile's array (same reference); setter replaces that array. Not in `Object.keys`, spreads or `JSON.stringify`.
  One assignment to `store.data.activeProfile` switches all three.
- **Settled:** `defaults()` returns its object with the three accessors already installed. Reason: `test/events.test.js`
  and `test/frontend.test.js` build hubs on `{ data: defaults(), save() {} }`; without this, `state().scenes` is undefined.
  For the same reason the hub must read the active profile from `store.data` (e.g. `data.profiles.find(p => p.id ===
  data.activeProfile)`), not only via `store.profile()`, which those fake stores lack.
- `Store#profile()` -> the active profile object; `Store#profileById(id)` -> profile or `undefined`/`null`.

## Errors
- Body `{error, code}`; `DELETE /api/props/:id` 409 adds `refs: [{profile, kind:'scenes'|'schedules', id}]`.
- Passed-through codes: `PROP_UNKNOWN_OUTPUT`, `PROP_OUTPUT_TAKEN`, `PROP_BAD_TYPE`, `PROP_IN_USE`, `PROP_BOUND`,
  `PROP_UNKNOWN`, `PROFILE_ACTIVE`, `PROFILE_LAST`, `LAYOUT_IN_USE`, `PACK_FORMAT`, `PACK_VERSION`, `PACK_INVALID`,
  `PACK_UNMAPPED_ROLE`, `PACK_UNKNOWN_ROLE`, `PACK_UNKNOWN_PROP`. Generic: 400 `BAD_REQUEST`, 404 `NOT_FOUND`, 409 `CONFLICT`.
- `ApiError(status, code, message)` in `src/api-error.js` with `.status`, `.code`.

## Props (`src/props.js`, pure)
- `validateProp(input, {units, existing, props})`: `units` is a `Map` keyed by unit id (`hub.units`); `props` is the
  full list; `existing` the stored prop on PUT (its own output is not "taken"). Returns exactly
  `{id, name, type, role, output, watts, minOnMs, minOffMs, warmupMs, icon}` plus `notes` only when given. Defaults:
  role null, watts 0, minOnMs 1000, minOffMs 1000, warmupMs 0, icon `'💡'`. Unknown keys dropped, also inside `output`.
- Errors: output missing/non-object, unknown device, unknown kind, ch not integer 1..6, n not integer 1..10, wrong key for
  kind -> 400 `PROP_UNKNOWN_OUTPUT`. Same kind+device+ch/n as another prop -> 409 `PROP_OUTPUT_TAKEN` (relay ch 3 and
  effect n 3 on one unit do not clash). Type outside the 8-value enum or missing -> 400 `PROP_BAD_TYPE`.
  **Settled** 400 `BAD_REQUEST`: name not a 1..40 char string (over 40 rejected, not truncated); watts not a JSON number
  0..5000; min/warmup not JSON integers 0..600000 (`null` rejected); icon not a string <= 16 chars; role not null and not
  `ROLE_RE`; id not `ID_RE`.
- `propState(prop, units)` -> `'on'|'off'|null`; `resolveToggle(prop, units)` -> `'off'` iff state is `'on'`, else `'on'`.
- `PropGate({now, setTimer, clearTimer})`, `run(prop, state, fn)` resolves with `fn()`'s value. Per-prop FIFO; props
  independent. Waits `minOnMs` after the last *on* before an off, `minOffMs` after the last *off* before an on.
  **Settled:** timestamps are of state *changes* (taken when `fn` is called); a reassert (same state) sends without waiting
  and does **not** restart the dwell. A rejected `fn` rejects `run`, does not record the state, and does not block later
  commands. `dispose()` clears timers, rejects waiters with `err.code === 'PROP_DISPOSED'`, and later `run()` rejects the same way.

## Props, layouts HTTP
- `GET /api/props` -> props with `state` and `status: 'ok'|'unbound'` (unbound: unit missing, state null). Same entries in
  `state.props`. `GET /api/props/:id` same shape, 404 unknown.
- `POST /api/props` -> 200 with the prop. No `id` -> slug of name (`'Big Pumpkin!'` -> `big-pumpkin`, then `big-pumpkin-2`).
  Taken id -> 409 `CONFLICT`. Props live in top-level `props` of the data file.
- `PUT /api/props/:id` full replace (omitted fields return to defaults), path id wins over body id; rejected PUT changes nothing.
- `DELETE /api/props/:id` -> 409 `PROP_IN_USE` (+`refs`) while any profile's scene/schedule has a `prop` action on it;
  on success also removed from every layout's `props` and `positions`.
- `POST /api/props/:id/state {state, ms?}` -> 200 (body not pinned; the reference returns the prop with live state); same
  path as the action (gate shared), and it returns after the command (or the whole pulse) was sent.
  400 for missing/unknown state, `ms` on a non-pulse, ms outside 50..60000; 404 unknown prop or missing unit.
- `DELETE /api/devices/:id` -> 409 `PROP_BOUND`, message lists every bound prop id; the unit stays.
- Layouts: `POST` returns `{id, name, props, grid, positions}` (unknown keys dropped); `PUT` full replace; `DELETE` 409
  `LAYOUT_IN_USE` while a profile references it. Unknown prop in `props` -> 400 `PROP_UNKNOWN`. **Settled:** positions are
  1-based (`col` 1..cols, `row` 1..rows, integers); a position for a prop not in `props`, outside the grid, or with
  `grid: null` -> 400 `BAD_REQUEST`; grid cols/rows integers 1..50; name required.

## Profiles HTTP
- `GET /api/profiles` -> summaries `{id, name, layout, theme, active, counts:{scenes, schedules, stations, playlists}}`
  (also `profileSummary(p, activeId)` in `src/profiles.js`). Fresh install: one `default` with counts 3/1/2/0.
- `GET /api/profiles/:id` and `POST` response: exactly `{id, name, layout, theme, playlists, scenes, schedules, stations}`.
- `POST`: no id -> slug of name with `-2`, `-3`; defaults empty lists, `theme {accent:null}`, `layout null`; not activated.
  `copyFrom` deep-clones the three lists. 404 `NOT_FOUND` for unknown `copyFrom`/`layout`; 409 `CONFLICT` for a taken id;
  400 for bad id, name not 1..60, a bad action (save-time check), scenes not a list, station url not http(s) or missing,
  playlist uri failing `MA_URI_RE`, `theme.accent` not `#rrggbb`. Nothing stored on any rejection.
- `PUT /api/profiles/:id`: replaces only given fields; all-or-nothing (400/404 changes nothing).
- `DELETE`: **Settled** order: only profile -> 409 `PROFILE_LAST` (checked first, else it could never be seen), active ->
  409 `PROFILE_ACTIVE`, unknown -> 404.

## Activation
- `POST /api/profiles/:id/activate` -> `{activeProfile, previous, changed}`; same id -> `changed:false`, no event; unknown
  -> 404 and nothing changes.
- `Hub#activateProfile(id)` is synchronous (returns the plain object, not a promise); the store shows all-new lists the moment
  it returns and in every microtask after; listeners of `profile-activated` already see the new profile.
- `EVENTS.PROFILE_ACTIVATED = 'profile-activated'`, payload keys exactly `{at, from, to, name}` (`name` = new profile's name),
  published once. `/ws` gets an ordinary `{type:'state', state}` frame with the new `activeProfile` and lists.
- `/api/scenes|schedules|stations` CRUD acts on the active profile only. Active profile is persisted.
- In-flight runs keep their profile, including nested `scene` lookups (captured scene list).
- **Settled (design contradiction):** section 4 step 3 says "delete `firedKeys` entries prefixed `${id}/`" for the incoming
  profile, but also "A -> B -> A inside a minute does not double fire". Deleting the incoming prefix makes A fire twice on
  A -> B -> A. The tests pin the behaviour: keys are namespaced `${activeProfile}/${s.id}@day T hh:mm`; after A -> B the
  incoming profile's matching schedule fires on the next tick even if it shares a schedule id with A; A -> B -> A (and
  B -> A -> B) in the same minute fires nothing twice; the next day fires again. Namespacing alone does this: do not delete keys.

## State keys
`/api/state` and `/ws` keys = S03 keys + `activeProfile, profiles, props, layouts, theme, playlists`, in that order, after
`ma`. `theme`/`playlists` are the active profile's. `scenes/schedules/stations` keep their place and mean the active profile.

## Packs (`src/profiles.js`, pure)
- `exportPack(profile, {props, layouts, defaultDevice})` (**Settled:** `defaultDevice` added so a relay step without
  `device` maps to the default unit's prop). Output: `format:'lumitunes-profile'`, `version:1`, `name`, `theme`, `roles`
  (only props used by an action or the profile's layout; `{role, type, label: prop.name}`), `layout {grid, positions keyed by
  role}` only when the profile has one, `scenes`, `schedules` (as stored, `enabled` kept), `stations`, `playlists`, and
  `exportWarnings: string[]` when something was dropped/stripped. No profile `id`, no `device` key anywhere, no `relay`
  action, no `prop` key in actions. Role = `prop.role`, else `prop.id`; when two used props share a role, each uses its id.
  Bound relay step -> `{type:'prop', role, state:'on'|'off'}`; unbound relay step dropped (warning); `device` stripped from
  other steps (warning). Pure (input untouched). Note: a prop without a role exports its id as the role (design rule).
- `planImport(pack, {props})` -> exactly `{format, version, name, description, roles, scenes:n, schedules:n}`; each role
  exactly `{role, type, label, uses, suggested, candidates}`; `uses` = number of prop actions using it; `suggested` = the one
  prop whose `role` equals it, else the one prop of its `type`, else null; `candidates` = ids of all props of its type.
- Rejections (step 1 and step 2, 400): `PACK_FORMAT` (not an object, wrong/missing format, no pack in body);
  `PACK_VERSION` (integer > 1); `PACK_INVALID` (relay action in scenes or schedules, `device` on any action, prop action
  with `prop`, role failing `ROLE_RE` in actions/roles[]/layout positions, scenes not a list, > 100 scenes/schedules/stations,
  > 50 playlists/roles). Non-integer or missing version -> `PACK_INVALID` or `PACK_VERSION`. Unknown top-level keys ignored.
- `buildImport(pack, mapping, {props, existingProfileIds, enableSchedules, id, name, checkActions?})` -> `{profile, layout}`
  (`layout` null when the pack has none). Roles -> `prop: <id>`; no `role`/`device` left; schedules `enabled:false` unless
  `enableSchedules === true`; id from `id` (invalid -> 400 `BAD_REQUEST`, taken -> 409 `CONFLICT`) else slug of the
  **pack** name with `-2`, `-3`; `name` overrides the name only. Layout `<profileId>-layout`, `props` = mapped ids in first-role
  order without duplicates, positions keyed by prop id (first role wins), pack grid. Unknown pack keys and `exportWarnings`
  are not stored. Errors: `PACK_UNMAPPED_ROLE` (message lists the missing roles; inherited keys do not count),
  `PACK_UNKNOWN_ROLE` (key not used by the pack or failing `ROLE_RE`, incl. an own `__proto__`), `PACK_UNKNOWN_PROP`.

## Packs HTTP
- `GET /api/profiles/:id/export` -> the pack; 404 unknown. Never contains the MA token or url host, unit host/port,
  or keys `device, ma, token, host, devices, output`.
- `POST /api/profiles/import {pack}` -> the plan; writes nothing.
- `POST /api/profiles/import/commit {pack, mapping, id?, name?, enableSchedules?}` -> `{profile, layout}`; not activated;
  actions go through the same save-time check (bad shape -> 400 `BAD_REQUEST`); every rejection writes nothing.

## `prop` action
- Save time (`/api/scenes`, `/api/schedules`, `POST/PUT /api/profiles`, `/api/actions`): 400 `BAD_REQUEST` for prop
  missing/not `ID_RE`, state not one of on/off/toggle/pulse, `ms` on a non-pulse or not a JSON integer 50..60000, `role`
  present (message contains "role is only valid in packs"), `on` present (message contains "use state"). An unknown prop
  id saves.
- Run time: unknown prop or prop on a missing unit -> 404 `NOT_FOUND` before any step is sent (direct, nested scene,
  stored scene, `/api/props/:id/state`).
- Frames: relay on/off -> `FFAA RELAY 0<ch> ON|OFF BB`; effect on -> `MODE START` (if off) + `MODE CHOICE <n>`, effect off ->
  `MODE STOP`; toggle reads the unit back. Pulse: on, hold `max(ms, minOnMs)` (default ms 1000), off; the step (and the
  HTTP request) waits for the off. A gate wait delays the rest of the scene. Only the prop's unit receives frames.
- Gate measured on the wire: minOnMs 250 / minOffMs 300 give on->off >= 240 ms and off->on >= 290 ms; 0/0 gives only UDP
  pacing (< 200 ms). Raw `POST /api/relays/:ch` bypasses the gate.

## Harness
Every T1 test file has a root `after` hook that drains the reporter (same as `test/frontend.test.js`): without it,
`--test-force-exit` dropped the tail of `test/store.test.js` (130 of 133 reported) when many tests failed.
