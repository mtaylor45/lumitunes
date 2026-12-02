# Store fixtures (S01)

Not matched by the `test/*.test.js` glob. Used by `test/store.test.js`.

- `v0.1-full.json`: generated from base-commit code, not hand-written.
  1. `git show 0e3e245:src/store.js > $SCRATCH/gen/store.js`
  2. In a script next to it: `new Store(emptyDir)`, then edit `data`: rename effect 3 to "Sunset" and
     favourite it, push scene `movie`, schedule `evening` and station `kexp`, set
     `device.host = '192.168.1.77'`, `device.name = 'Patio LiteTunes'`,
     `publicBaseUrl = 'http://192.168.1.10:8080'`.
  3. `store.flush()` and copy the resulting `lumitunes.json` here. No `schemaVersion` key (version 0).
- `v0.1-partial.json`: the shape written at the top of `test/integration.test.js`.
- `lumitune-legacy.json`: hand-made pre-rename file (`lumitune.json`). Pre-rename code is not in git
  history, so this is a plausible sparse file. Replace with a real one if the owner supplies it.

## Schema v1 fixtures (S02)

- `v1-full.json`, `v1-partial.json`: what the S01 code (schema v1) writes after loading the matching v0.1
  fixture. Generated from the pre-S02 `src/store.js`, not hand-written:
  1. `git show 274faff:src/store.js > $SCRATCH/gen/store.js` (any commit before the S02 store change).
  2. In a script next to it: copy `v0.1-full.json` (or `v0.1-partial.json`) to `<tmpdir>/lumitunes.json`,
     `const s = new Store(tmpdir); s.flush();`, and copy the resulting `lumitunes.json` here.
  3. The result has `schemaVersion: 1`, a top-level `device`, `effects` and `relays`, and the v1 defaults merged in.
  Do not regenerate with S02 code: the point is a real v1 file.
  Note the v1 "partial" file is complete after the v1 merge; partial v1 input to the 1 -> 2 step is covered
  by direct `MIGRATIONS[1]` unit tests in `test/store.test.js`.
