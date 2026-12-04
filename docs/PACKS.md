# Profile packs

A **profile** is a named set of scenes, schedules, stations and playlists, with an optional layout
and theme. A **pack** is a profile written to a JSON file that someone else can import. Packs are
how a Halloween setup becomes a Christmas setup on another unit, or how you share a setup.

Sample packs are in [`examples/profiles/`](../examples/profiles/): `halloween.json` and
`christmas.json`. They use roles, so you map them to your own props on import.

## Props, roles and profiles

- A **prop** is a physical thing on a unit output: a relay channel (`kind: "relay"`, ch 1..6) or an
  effect channel (`kind: "effect"`, n 1..10). Each prop has a `type` (`inflatable`, `fogger`,
  `spotlight`, `animatronic`, `string-lights`, `projector`, `speaker`, `other`), a name, and the
  switching limits `minOnMs` and `minOffMs` (default 1000 each).
- A prop may have a **role**: a short name such as `fogger` or `string-lights` (lowercase letters,
  digits, `-` and `_`, up to 32 characters). Packs refer to props only by role. Without a role, a
  prop exports under its own id.
- A **profile** holds scenes, schedules, stations and playlists. Exactly one profile is active. The
  active profile drives `/api/scenes`, `/api/schedules` and `/api/stations`.
- A **layout** is an optional grid (`cols` and `rows`, 1 to 50) that places props. Positions are
  1-based.

## Pack format (version 1)

```json
{
  "format": "lumitunes-profile",
  "version": 1,
  "name": "Halloween",
  "description": "Fog, a skeleton, a spotlight and string lights.",
  "theme": { "accent": "#ff7a00" },
  "roles": [
    { "role": "fogger", "type": "fogger", "label": "Fog machine" }
  ],
  "layout": { "grid": { "cols": 6, "rows": 4 }, "positions": { "fogger": { "col": 1, "row": 3 } } },
  "scenes": [
    { "id": "scare", "name": "Scare", "icon": "💀",
      "actions": [ { "type": "prop", "role": "fogger", "state": "pulse", "ms": 3000 } ] }
  ],
  "schedules": [
    { "id": "dusk", "name": "Dusk", "enabled": false, "time": "18:30", "days": [],
      "actions": [ { "type": "scene", "id": "scare" } ] }
  ],
  "stations": [ { "id": "x", "name": "Station", "url": "https://example.com/stream" } ],
  "playlists": [ { "id": "spooky", "name": "Spooky", "uri": "spotify://playlist/ID" } ]
}
```

Rules:

- `format` must be `"lumitunes-profile"`. `version` is an integer. A version above 1 is refused
  (`PACK_VERSION`) because it was made by a newer Lumitunes. Unknown top-level keys are ignored.
- A `prop` action uses `role`, never `prop`. The actions are the same as in a normal scene
  (`state` is `on`, `off`, `toggle` or `pulse`, and `ms` applies to `pulse` only).
- A pack must **not** contain `relay` or `relaysAll` actions or any `device` field. Those are specific to your
  wiring, so a pack that has them is refused (`PACK_INVALID`). Other action types (`effect`,
  `scene`, `volume`, `play` and so on) are allowed and use the default unit.
- Every role used by an action, a layout position or `roles[]` must match the role pattern.
- Limits: 100 scenes, 100 schedules, 100 stations, 50 playlists, 50 roles. The request body is
  limited to 1 MB.
- A pack never contains your Music Assistant token, its address, your unit addresses, or the ids
  of your props. Export strips them.

### Roles

| Role | Type | Used by |
|---|---|---|
| `fogger` | fogger | Halloween |
| `skeleton` | animatronic | Halloween |
| `spotlight` | spotlight | Halloween |
| `string-lights` | string-lights | Halloween, Christmas |
| `tree` | other | Christmas |
| `inflatable` | inflatable | Christmas |
| `projector` | projector | Christmas |

A role's `type` is a hint for the import screen. It is optional.

## Export

```
GET /api/profiles/:id/export
```

Returns the pack for a profile. A `relay` step bound to a prop becomes a `prop` step with a role.
A relay step that is not bound to a prop and every `relaysAll` step are dropped, and a `device` field is removed from other
steps. Each of these is listed in an `exportWarnings` array in the pack. That array is ignored on
import.

## Import: two steps

Importing never writes until the second step, and nothing is stored between the two steps. The
client sends the pack again in step 2.

### Step 1: plan

```
POST /api/profiles/import
{ "pack": { ...the pack... } }
```

The response describes the pack and suggests a mapping. It writes nothing:

```json
{ "format": "lumitunes-profile", "version": 1, "name": "Halloween", "description": "...",
  "roles": [ { "role": "fogger", "type": "fogger", "label": "Fog machine", "uses": 1,
               "suggested": "garage-fog", "candidates": ["garage-fog", "hall-fog"] } ],
  "scenes": 3, "schedules": 1 }
```

- `uses` is the number of prop actions that use the role.
- `suggested` is the one prop whose `role` equals the pack role. If there is none, it is the one
  prop of the same `type`. Otherwise it is `null`.
- `candidates` lists all props of the role's type, so the user can pick another.

### Step 2: commit

```
POST /api/profiles/import/commit
{ "pack": { ...the pack... },
  "mapping": { "fogger": "garage-fog", "string-lights": "porch-lights" },
  "id": "halloween-2026",          // optional; default is a slug of the pack name
  "name": "Halloween 2026",        // optional; overrides the pack name
  "enableSchedules": false }       // optional; default false
```

The response is `{ "profile": {...}, "layout": {...} | null }`.

- Every role in the pack needs a mapping. A missing one is `PACK_UNMAPPED_ROLE`, and the message
  lists them. A mapping key the pack does not use is `PACK_UNKNOWN_ROLE`. A prop id that does not
  exist is `PACK_UNKNOWN_PROP`. Two roles may map to the same prop.
- Each role becomes `prop: <id>` in the stored actions. Actions go through the same save-time
  check as any scene. A bad action is `BAD_REQUEST`, and nothing is written.
- **Imported schedules arrive disabled.** A shared pack must not start running at night. Set
  `enableSchedules: true` only when you want them live, or enable them yourself later.
- **The imported profile is not activated.** It appears in `GET /api/profiles` with `active:false`.
- If the pack has a layout, a layout `<profileId>-layout` is created with the mapped props.
- A taken `id` is `CONFLICT`. A slug that is taken gets `-2`, `-3` and so on.

## Activate

```
POST /api/profiles/:id/activate
```

Returns `{ "activeProfile": "halloween", "previous": "default", "changed": true }`. The switch is
atomic: the scenes, schedules and stations change together. Activating the profile that is already
active returns `changed: false` and does nothing.

Activation does not stop scenes that are already running (they finish on the profile they started
with), does not stop the sleep timer, and does not set any prop's state.

## Props and the switching gate

Every prop action (a scene step, a schedule step, or `POST /api/props/:id/state`) goes through a
per-prop gate. The gate waits `minOnMs` after the last *on* before an *off*, and `minOffMs` after
the last *off* before an *on*. Reasserting the same state sends at once and does not restart the
wait. A gate wait delays the rest of the scene. On the simulator, `minOnMs 250` and `minOffMs 300`
give an on-to-off gap of at least 240 ms and an off-to-on gap of at least 290 ms.

**Raw relay steps bypass the gate.** `POST /api/relays/:ch`, `POST /api/devices/:id/relays/:ch`
and the `relay` scene step send the command at once, with no minimum on or off time. Use a prop
for anything that is switched often, such as a fogger.

Effect-kind props have one caveat. Turning an effect prop **off** calls the unit's power-off
command, which turns the whole unit off, not only that effect. Relay props switch only their own
channel. See `docs/sprints/HUMAN_CHECKS.md`.

## Volume ramps and the sleep fade

- **`volumeRamp`** (a scene or schedule step) binds the active player when the step starts. It
  changes that player's volume over the given time, and only that player. A switch of the speaker
  to Music Assistant cancels the Lumitunes ramp, and switching the speaker back to Lumitunes
  cancels a ramp running on Music Assistant.
- **The sleep fade** resolves the active player when the timer fires, not when it was set. It
  fades only if that player is `playing` at that moment. If nothing is playing, there is nothing to
  fade. The fade is armed only when music is playing at the time the sleep timer is set.

## Trying it

1. Start Lumitunes and open the sample pack in an editor, or export one from a profile.
2. `POST /api/profiles/import` with the pack. Note the roles and their suggested props.
3. `POST /api/profiles/import/commit` with the mapping.
4. `POST /api/profiles/<id>/activate` when you want it live.
5. Run a scene from the app or `POST /api/scenes/<id>/run`.
