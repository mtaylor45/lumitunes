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
