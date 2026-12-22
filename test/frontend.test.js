// Static, browser-free checks of the S02 front-end split (design section 5, phase F1/F2).
// Nothing here executes browser code: source files are read and scanned as text.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Harness fix. With `--test-force-exit` (npm test) the runner calls process.exit() as soon as the last test
// has been finalized, and the reporter pipeline can still hold the last few results. Under CPU load they were
// lost and the run reported fewer tests with exit 0. This root hook runs after the last test and gives the
// pipeline several event-loop turns, then waits for stdout to drain, before the runner exits.
after(async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  await new Promise((r) => process.stdout.write('', r));
  await new Promise((r) => setTimeout(r, 20));
});

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const rel = (f) => path.relative(PUBLIC, f).split(path.sep).join('/');

// F1 file list from the design. F2 adds target.js and views/devices.js; they are picked up by the glob.
const REQUIRED = [
  'js/core.js', 'js/icons.js', 'js/render.js',
  'js/views/home.js', 'js/views/light.js', 'js/views/music.js', 'js/views/routines.js', 'js/views/settings.js',
];
const VIEWS = REQUIRED.filter((f) => f.startsWith('js/views/'));

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}
const jsFiles = () => walk(path.join(PUBLIC, 'js')).filter((f) => f.endsWith('.js')).sort();
const read = (f) => fs.readFileSync(f, 'utf8');

// ------------------------------------------------------------------ lexical scanner
// Yields tokens of a JS source with comments, strings, template literals and regex literals blanked out,
// so that import parsing and top-level checks are not fooled by their contents.
// Returns { code, strings }: `code` has the same length as the source, with string bodies replaced by spaces
// (quotes kept), so offsets are preserved; `strings` maps the offset of an opening quote to its contents.
export function blank(src) {
  const out = src.split('');
  const strings = new Map();
  const n = src.length;
  const tplStack = []; // brace depths at which a template `${` was opened
  let braces = 0;
  let i = 0;
  let prevSig = ''; // last significant char, for regex-vs-divide
  const clear = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  const scanTemplate = () => { // positioned just after a backtick or after the `}` closing a `${`
    const start = i;
    while (i < n) {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { clear(start, i); i++; prevSig = '`'; return; }
      if (c === '$' && src[i + 1] === '{') { clear(start, i); i += 2; tplStack.push(braces); braces++; out[i - 1] = '{'; out[i - 2] = ' '; prevSig = '{'; return; }
      i++;
    }
  };
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? n : e; clear(i, end); i = end; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; clear(i, end); i = end; continue; }
    if (c === '"' || c === "'") {
      const q = c; let j = i + 1;
      while (j < n && src[j] !== q) j += src[j] === '\\' ? 2 : 1;
      strings.set(i, src.slice(i + 1, j));
      clear(i + 1, j); i = j + 1; prevSig = q; continue;
    }
    if (c === '`') { i++; scanTemplate(); continue; }
    if (c === '{') { braces++; prevSig = c; i++; continue; }
    if (c === '}') {
      braces--; i++;
      // Keep the `}` that closes a `${`: its `{` is kept above, so brace matching stays balanced.
      if (tplStack.length && tplStack[tplStack.length - 1] === braces) { tplStack.pop(); scanTemplate(); continue; }
      prevSig = '}'; continue;
    }
    if (c === '/') {
      // regex literal when the previous significant char cannot end an expression
      if (prevSig === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prevSig)) {
        let j = i + 1; let cls = false;
        while (j < n && src[j] !== '\n') {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false;
          else if (src[j] === '/' && !cls) break;
          j++;
        }
        clear(i, j + 1); i = j + 1; prevSig = ')'; continue;
      }
    }
    if (!/\s/.test(c)) prevSig = c;
    i++;
  }
  return { code: out.join(''), strings };
}

// Relative (and root-absolute) import specifiers of a module, including re-exports and literal dynamic imports.
export function importSpecs(src) {
  const { code, strings } = blank(src);
  const specs = [];
  const re = /\b(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])|\bimport\s*(['"])|\bimport\s*\(\s*(['"])/g;
  let m;
  while ((m = re.exec(code))) {
    const q = m.index + m[0].length - 1;
    if (strings.has(q)) specs.push(strings.get(q));
  }
  return specs;
}

// Identifiers that are evaluated while the module is being imported: everything except function parameters
// and bodies (function declarations/expressions, arrows, class and object methods), which run later.
export function topLevelIdents(src) {
  const { code } = blank(src);
  const n = code.length;
  const match = new Map(); // bracket index -> matching index
  const st = [];
  for (let i = 0; i < n; i++) {
    const c = code[i];
    if ('{(['.includes(c)) st.push(i);
    else if ('})]'.includes(c)) { const o = st.pop(); if (o !== undefined) { match.set(o, i); match.set(i, o); } }
  }
  const skipWs = (i) => { while (i < n && /\s/.test(code[i])) i++; return i; };
  const prevNonWs = (i) => { i--; while (i >= 0 && /\s/.test(code[i])) i--; return i; };
  const deferred = [];
  const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);
  // arrow functions
  for (const m of code.matchAll(/=>/g)) {
    const pi = prevNonWs(m.index);
    if (code[pi] === ')') deferred.push([match.get(pi), pi + 1]);
    const bs = skipWs(m.index + 2);
    if (code[bs] === '{') { deferred.push([bs, match.get(bs) + 1]); continue; }
    let d = 0; let i = bs;
    for (; i < n; i++) {
      const c = code[i];
      if ('{(['.includes(c)) d++;
      else if ('})]'.includes(c)) { if (d === 0) break; d--; }
      else if (d === 0 && (c === ';' || c === ',')) break;
      else if (d === 0 && c === '\n' && /\S/.test(code[i + 1] ?? ' ')) break; // next top-level statement (column 0)
    }
    deferred.push([bs, i]);
  }
  // function expressions/declarations and method shorthand: `name(...) {` outside control statements
  for (let i = 0; i < n; i++) {
    if (code[i] !== '(' || !match.has(i)) continue;
    const close = match.get(i);
    const after = skipWs(close + 1);
    if (code[after] !== '{') continue;
    const pi = prevNonWs(i);
    const word = code.slice(0, pi + 1).match(/[A-Za-z_$][\w$]*$/)?.[0];
    if (!word && code[pi] !== '*') continue;
    if (word && CONTROL.has(word)) continue;
    deferred.push([i, match.get(after) + 1]);
  }
  // `import { $, x } from` / `export { a as b }` specifier lists are bindings, not accesses.
  for (const m of code.matchAll(/\b(?:import|export)\s*(?:[A-Za-z_$][\w$]*\s*,\s*)?\{/g)) {
    const open = m.index + m[0].length - 1;
    if (match.has(open)) deferred.push([open, match.get(open) + 1]);
  }
  const inDeferred = (k) => deferred.some(([a, b]) => k >= a && k < b);
  const found = [];
  const re = /[A-Za-z_$][\w$]*/g;
  let m;
  while ((m = re.exec(code))) {
    const pi = prevNonWs(m.index);
    if (code[pi] === '.' && code[pi - 1] !== '.') continue; // property access
    if (inDeferred(m.index)) continue;
    const prev = code.slice(0, pi + 1).match(/[A-Za-z_$][\w$]*$/)?.[0] ?? '';
    found.push({ name: m[0], index: m.index, prev });
  }
  return { found, code };
}

const DOM_GLOBALS = new Set(['document', 'window', 'location', 'localStorage', 'sessionStorage', 'navigator', 'history', 'screen', '$', '$$']);

export function topLevelDomAccess(src) {
  const { found, code } = topLevelIdents(src);
  return found
    .filter((f) => DOM_GLOBALS.has(f.name))
    .filter((f) => f.prev !== 'typeof') // `typeof location !== 'undefined'` guards are fine
    .filter((f) => !/^\s*[:=]/.test(code.slice(f.index + f.name.length)) || f.name === 'document' || f.name === 'window') // skip `$ = ...` style bindings
    .filter((f) => !['const', 'let', 'var', 'function', 'import', 'as', 'export'].includes(f.prev))
    .map((f) => f.name);
}

// ------------------------------------------------------------------ scanner self-checks
test('scanner: ignores comments, strings, templates and deferred arrow bodies', () => {
  const src = [
    "import { a } from './a.js'; // document.title",
    'const s = "window.x"; const t = `${1} document ${ {a:1}.a }`;',
    'const f = () => document.title;',
    "const g = (el = document) => el.x;",
    'function h() { return location.hash; }',
    'const re = /document/g;',
    '',
  ].join('\n');
  assert.deepEqual(topLevelDomAccess(src), []);
  assert.deepEqual(importSpecs(src), ['./a.js']);
});

test('scanner: finds top-level DOM access', () => {
  assert.deepEqual(topLevelDomAccess("document.title = 'x';"), ['document']);
  assert.deepEqual(topLevelDomAccess("const token = new URLSearchParams(location.search).get('t') || localStorage.getItem('k');"), ['location', 'localStorage']);
  assert.deepEqual(topLevelDomAccess("window.addEventListener('x', () => {});"), ['window']);
  assert.deepEqual(topLevelDomAccess("$('#nav').innerHTML = '';"), ['$']);
  assert.deepEqual(topLevelDomAccess("const ok = typeof location !== 'undefined' ? location.hash : '';").length, 1); // the unguarded second use
});

test('scanner: template ${} inside a function keeps braces balanced; import lists are bindings', () => {
  const src = [
    "import { $, esc } from './core.js';",
    "export { $ as dollar };",
    'function toast(msg, err) {',
    '  const t = document.createElement("div");',
    '  t.className = `toast ${err ? "err" : ""}`;',
    "  $('#toasts').append(t);",
    '}',
    'const later = () => document.title;',
    '',
  ].join('\n');
  assert.deepEqual(topLevelDomAccess(src), []);
  // A real top-level access after such a function is still caught.
  assert.deepEqual(topLevelDomAccess(src + "document.title = 'x';\n"), ['document']);
});

test('scanner: import forms', () => {
  const src = "import './side.js';\nimport d, { x as y } from '../core.js';\nexport { z } from \"./z.js\";\nexport * from './all.js';\nconst l = () => import('./lazy.js');\n";
  assert.deepEqual(importSpecs(src), ['./side.js', '../core.js', './z.js', './all.js', './lazy.js']);
});

// ------------------------------------------------------------------ module files
test('F1 module files exist under public/js', () => {
  const missing = REQUIRED.filter((f) => !fs.existsSync(path.join(PUBLIC, f)));
  assert.deepEqual(missing, [], `missing module files: ${missing.join(', ')}`);
});

function graph() {
  const files = [path.join(PUBLIC, 'app.js'), ...jsFiles()].filter((f) => fs.existsSync(f));
  const edges = new Map(); const unresolved = [];
  for (const f of files) {
    const deps = [];
    for (const spec of importSpecs(read(f))) {
      if (!spec.startsWith('.') && !spec.startsWith('/')) continue; // bare specifiers are not expected in a no-build UI
      const target = spec.startsWith('/') ? path.join(PUBLIC, spec) : path.resolve(path.dirname(f), spec);
      if (!fs.existsSync(target)) unresolved.push(`${rel(f)} -> ${spec}`);
      deps.push(target);
    }
    edges.set(f, deps);
  }
  return { files, edges, unresolved };
}

test('every import resolves to a file under public/', () => {
  assert.ok(fs.existsSync(path.join(PUBLIC, 'js')), 'public/js does not exist yet');
  const { unresolved } = graph();
  assert.deepEqual(unresolved, []);
});

test('imports are relative or root-absolute, never bare or remote', () => {
  for (const f of [path.join(PUBLIC, 'app.js'), ...jsFiles()]) {
    for (const spec of importSpecs(read(f))) assert.match(spec, /^(\.{1,2}\/|\/)/, `${rel(f)} imports ${spec}`);
  }
});

test('module import graph has no cycles', () => {
  assert.ok(fs.existsSync(path.join(PUBLIC, 'js')), 'public/js does not exist yet');
  const { edges } = graph();
  const state = new Map(); const stack = [];
  const visit = (f) => {
    if (state.get(f) === 2) return;
    if (state.get(f) === 1) assert.fail(`import cycle: ${[...stack.slice(stack.indexOf(f)), f].map(rel).join(' -> ')}`);
    state.set(f, 1); stack.push(f);
    for (const d of edges.get(f) || []) visit(d);
    stack.pop(); state.set(f, 2);
  };
  for (const f of edges.keys()) visit(f);
});

test('render.js, core.js and icons.js never import a view or app.js', () => {
  for (const f of ['js/render.js', 'js/core.js', 'js/icons.js']) {
    const file = path.join(PUBLIC, f);
    assert.ok(fs.existsSync(file), `${f} missing`);
    for (const spec of importSpecs(read(file))) {
      const target = rel(path.resolve(path.dirname(file), spec));
      assert.ok(!target.startsWith('js/views/') && target !== 'app.js', `${f} imports ${target}`);
    }
  }
});

test('app.js imports every view so that they register', () => {
  const app = path.join(PUBLIC, 'app.js');
  const imported = new Set(importSpecs(read(app)).map((s) => rel(path.resolve(path.dirname(app), s))));
  const missing = VIEWS.filter((v) => !imported.has(v));
  assert.deepEqual(missing, []);
});

test('nothing but app.js touches the DOM, location or storage at module top level', () => {
  const files = jsFiles();
  assert.ok(files.length > 0, 'no files under public/js yet');
  const offenders = {};
  for (const f of files) {
    const hits = topLevelDomAccess(read(f));
    if (hits.length) offenders[rel(f)] = [...new Set(hits)];
  }
  assert.deepEqual(offenders, {});
});

// ------------------------------------------------------------------ service worker and html
function shellList() {
  const sw = read(path.join(PUBLIC, 'sw.js'));
  const m = sw.match(/const\s+SHELL\s*=\s*\[([\s\S]*?)\]/);
  assert.ok(m, 'SHELL array not found in sw.js');
  return [...m[1].matchAll(/(['"])(.*?)\1/g)].map((x) => x[2]);
}

test('sw.js uses cache lumitunes-v6 (bumped for the Liquid Glass shell: lightwright.css, lightwright-ui.js, sprite.svg)', () => {
  assert.match(read(path.join(PUBLIC, 'sw.js')), /const\s+CACHE\s*=\s*['"]lumitunes-v6['"]/);
});

test('sw.js SHELL caches the Lightwright files and the icon sprite that index.html and icons.js load', () => {
  const shell = new Set(shellList());
  for (const need of ['/lightwright.css', '/lightwright-ui.js', '/icons/sprite.svg']) assert.ok(shell.has(need), `SHELL lacks ${need}`);
});

test('sw.js SHELL lists /js/views/ma.js (S03 A14)', () => {
  assert.ok(shellList().includes('/js/views/ma.js'), 'SHELL lacks /js/views/ma.js');
  assert.ok(fs.existsSync(path.join(PUBLIC, 'js/views/ma.js')), 'public/js/views/ma.js does not exist');
});

test('sw.js SHELL lists every public/js file', () => {
  const files = jsFiles();
  assert.ok(files.length > 0, 'no files under public/js yet');
  const shell = new Set(shellList());
  const missing = files.map((f) => '/' + rel(f)).filter((u) => !shell.has(u));
  assert.deepEqual(missing, []);
  for (const need of ['/', '/app.js', '/app.css']) assert.ok(shell.has(need), `SHELL lacks ${need}`);
});

test('sw.js SHELL has no entry for a missing file', () => {
  for (const u of shellList()) {
    if (u === '/') continue;
    assert.ok(fs.existsSync(path.join(PUBLIC, u)), `SHELL lists ${u} but it does not exist`);
  }
});

test('index.html loads app.js as a module', () => {
  const html = read(path.join(PUBLIC, 'index.html'));
  const tags = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
  const app = tags.filter((t) => /\bsrc=["']\/?app\.js["']/.test(t));
  assert.equal(app.length, 1, 'expected exactly one app.js script tag');
  assert.match(app[0], /\btype=["']module["']/);
  // One classic script only: lightwright-ui.js, in <head> before the stylesheets, so theme, glass and motion are set
  // on <html> before the first paint. It has no imports and touches nothing but <html> and its own helpers.
  const classic = tags.filter((t) => !/\btype=["']module["']/.test(t) && /\bsrc=/.test(t));
  assert.deepEqual(classic, ['<script src="/lightwright-ui.js">'], 'the only classic script is lightwright-ui.js');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(head.indexOf('lightwright-ui.js') >= 0 && head.indexOf('lightwright-ui.js') < head.indexOf('lightwright.css'), 'lightwright-ui.js runs before the CSS');
  assert.ok(head.indexOf('/lightwright.css') < head.indexOf('/app.css'), 'app.css loads after lightwright.css (Lightwright: new CSS last)');
  assert.doesNotMatch(read(path.join(PUBLIC, 'lightwright-ui.js')), /\bimport\b|\bfetch\(|XMLHttpRequest|https?:\/\//, 'no network, no modules');
});

test('app.js is a thin entry: no view code remains in it', () => {
  const app = read(path.join(PUBLIC, 'app.js'));
  assert.ok(importSpecs(app).length >= VIEWS.length, 'app.js should import the split modules');
  assert.ok(app.split('\n').length < 300, `app.js still has ${app.split('\n').length} lines`);
});

// ---------------------------------------------------------------------------------------------
// S03 A14 (design section 6): single-unit render check through the viewHtml(route) test hook, and the
// sheet focus trap. Browser globals are stubbed; nothing here needs a DOM.
import { pathToFileURL } from 'node:url';
import { Hub } from '../src/hub.js';
import { defaults, deviceDefaults } from '../src/store.js';

const TOKEN_CANARY = 'MA-TOKEN-CANARY-9f3a';
const stubGlobal = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const mem = new Map();
stubGlobal('localStorage', { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) });
stubGlobal('location', { hash: '#home', search: '' });

// Dynamic imports so a missing export fails one test, not the file. No top-level await: with
// --test-force-exit (npm test) tests registered after a top-level await are silently dropped.
const importPub = (f) => import(pathToFileURL(path.join(PUBLIC, f)).href);
let loaded;
function load() {
  loaded ??= (async () => {
    const core = await importPub('js/core.js').catch((e) => ({ loadError: e }));
    const renderMod = await importPub('js/render.js').catch((e) => ({ loadError: e }));
    const viewMods = {};
    for (const f of walk(path.join(PUBLIC, 'js', 'views')).filter((x) => x.endsWith('.js')).sort()) {
      viewMods[rel(f)] = await importPub(rel(f)).catch((e) => ({ loadError: e }));
    }
    return { core, renderMod, viewMods };
  })();
  return loaded;
}

/** The real single-unit state shape from Hub#state(), with a given `ma` block. */
function singleUnitState(ma) {
  const store = { data: defaults(), save() {} };
  const library = { tracks: new Map(), scanning: false, scannedAt: null, get: () => undefined, scan: async () => {} };
  const hub = new Hub({ store, library, port: 0 });
  try {
    const st = JSON.parse(JSON.stringify(hub.state()));
    st.ma = ma;
    return st;
  } finally { hub.dispose(); }
}

const PLAYERS = [
  { id: 'uuid:sim-1', name: 'Living room', provider: 'dlna', available: true },
  { id: 'uuid:sim-2', name: 'Kitchen <b>x</b>', provider: 'dlna', available: false },
];
const maFixture = (status, over = {}) => ({
  enabled: true, url: 'ws://ma.local:8095/ws', hasToken: true, token: TOKEN_CANARY, // a stray `token` must never be rendered
  status: { state: 'connected', code: null, message: null, serverVersion: '2.6.1', schemaVersion: 26, since: 0, attempt: 0, nextRetryAt: null, ...status },
  players: PLAYERS,
  mapping: [{ device: 'main', playerId: 'uuid:sim-1', playerName: 'Living room', how: 'udn', ok: true }],
  ...over,
});

const MA_STATES = [
  { state: 'idle' }, { state: 'connecting' }, { state: 'authenticating' }, { state: 'connected' },
  { state: 'reconnecting', code: 'MA_UNREACHABLE', message: 'unreachable', attempt: 3, nextRetryAt: Date.now() + 12000 },
  ...['MA_BAD_URL', 'MA_AUTH_REQUIRED', 'MA_AUTH_FAILED', 'MA_VERSION_TOO_OLD', 'MA_PROTOCOL', 'MA_DROPPED', 'MA_TIMEOUT', 'MA_COMMAND_FAILED', 'MA_NOT_CONFIGURED', 'MA_DISABLED']
    .map((code) => ({ state: 'failed', code, message: `${code} message` })),
];

const count = (html, re) => (html.match(re) ?? []).length;

test('A14 render.js exports the viewHtml(route) test hook', async () => {
  const { renderMod } = await load();
  assert.ok(!renderMod.loadError, `render.js failed to import under stubs: ${renderMod.loadError?.message}`);
  assert.equal(typeof renderMod.viewHtml, 'function', 'viewHtml is not exported');
});

test('A14 every view module imports under the stubs (no duplicate action keys)', async () => {
  const { viewMods } = await load();
  for (const [f, m] of Object.entries(viewMods)) assert.ok(!m.loadError, `${f}: ${m.loadError?.message}`);
  assert.ok('js/views/ma.js' in viewMods, 'views/ma.js is missing');
  assert.ok(!Object.keys(viewMods).some((f) => /Duplicate/.test(viewMods[f].loadError?.message ?? '')));
});

const ROUTES = ['home', 'light', 'music', 'routines', 'settings'];

test('A14 single-unit fixture: every view renders with no switcher and no addDevice outside Settings', async () => {
  const { core, renderMod } = await load();
  assert.equal(typeof renderMod.viewHtml, 'function', 'viewHtml is not exported');
  core.setState(singleUnitState(maFixture({})));
  assert.equal(core.S.devices.length, 1, 'fixture is a single-unit state');
  for (const route of ROUTES) {
    for (const tab of route === 'music' ? ['library', 'sources', 'radio', 'queue'] : [null]) {
      if (tab) core.ui.tab = tab;
      globalThis.location.hash = `#${route}`;
      const html = renderMod.viewHtml(route);
      assert.equal(typeof html, 'string', `${route}${tab ? '/' + tab : ''} returned ${typeof html}`);
      assert.ok(html.length > 20, `${route} rendered nothing`);
      assert.doesNotMatch(html, /switchDevice|data-act="switcher"|brand-btn/, `${route}: switcher marker in a single-unit view`);
      assert.equal(count(html, /data-act="addDevice"/g), route === 'settings' ? 1 : 0, `${route}: addDevice count`);
      assert.doesNotMatch(html, new RegExp(TOKEN_CANARY), `${route}: token leaked into HTML`);
      assert.doesNotMatch(html, /undefined|\[object Object\]|NaN/, `${route}: unrendered value`);
    }
  }
});

test('A14 Settings has exactly one addDevice and exactly one MA card', async () => {
  const { core, renderMod } = await load();
  assert.equal(typeof renderMod.viewHtml, 'function', 'viewHtml is not exported');
  core.setState(singleUnitState(maFixture({})));
  const html = renderMod.viewHtml('settings');
  assert.equal(count(html, /data-act="addDevice"/g), 1);
  assert.equal(count(html, /data-card="ma"/g), 1, 'one data-card="ma" block');
});

test('A14 the MA card renders for every status.state and code, enabled or not, and never shows the token', async () => {
  const { core, renderMod } = await load();
  assert.equal(typeof renderMod.viewHtml, 'function', 'viewHtml is not exported');
  for (const status of MA_STATES) {
    for (const enabled of [true, false]) {
      core.setState(singleUnitState(maFixture(status, { enabled })));
      let html;
      assert.doesNotThrow(() => { html = renderMod.viewHtml('settings'); }, `${status.state}/${status.code}/${enabled}`);
      assert.equal(count(html, /data-card="ma"/g), 1, `${status.state}/${status.code}: card present`);
      assert.doesNotMatch(html, new RegExp(TOKEN_CANARY), `${status.state}: token leaked`);
      assert.equal(count(html, /data-act="addDevice"/g), 1);
      assert.doesNotMatch(html, /switchDevice|data-act="switcher"/);
      assert.doesNotMatch(html, /<b>x<\/b>/, 'player names are escaped');
    }
  }
});

test('A14 the MA card copes with an unlinked unit, no players, and a missing ma block', async () => {
  const { core, renderMod } = await load();
  assert.equal(typeof renderMod.viewHtml, 'function', 'viewHtml is not exported');
  for (const ma of [
    maFixture({}, { mapping: [{ device: 'main', playerId: null, playerName: null, how: null, ok: false }] }),
    maFixture({ state: 'idle' }, { players: [], mapping: [] }),
    maFixture({}, { hasToken: false }),
  ]) {
    core.setState(singleUnitState(ma));
    assert.doesNotThrow(() => renderMod.viewHtml('settings'));
  }
});

test('A14 nextFocusIndex wraps in both directions', async () => {
  const { core, renderMod } = await load();
  assert.equal(typeof renderMod.nextFocusIndex, 'function', 'nextFocusIndex is not exported');
  const f = renderMod.nextFocusIndex;
  assert.equal(f(3, 0, false), 1);
  assert.equal(f(3, 1, false), 2);
  assert.equal(f(3, 2, false), 0, 'Tab on the last wraps to the first');
  assert.equal(f(3, 2, true), 1);
  assert.equal(f(3, 1, true), 0);
  assert.equal(f(3, 0, true), 2, 'Shift+Tab on the first wraps to the last');
  assert.equal(f(1, 0, false), 0);
  assert.equal(f(1, 0, true), 0);
  assert.equal(f(3, -1, false), 0, 'focus outside the sheet enters at the first');
  assert.equal(f(3, -1, true), 2, 'Shift+Tab from outside enters at the last');
  assert.equal(f(0, -1, false), -1, 'no focusable elements');
});

test('A14 trapFocus is exported, and app.js wires it into the keydown listener', async () => {
  const { core, renderMod } = await load();
  assert.equal(typeof renderMod.trapFocus, 'function', 'trapFocus is not exported');
  const app = read(path.join(PUBLIC, 'app.js'));
  assert.match(app, /\btrapFocus\b/, 'app.js does not use trapFocus');
  assert.match(app, /keydown[\s\S]*trapFocus|trapFocus[\s\S]*keydown/, 'trapFocus is not wired to keydown');
});

test('A14 trapFocus ignores keys other than Tab and does nothing with no open sheet', async () => {
  const { core, renderMod } = await load();
  assert.equal(typeof renderMod.trapFocus, 'function', 'trapFocus is not exported');
  let prevented = 0;
  const ev = (key, shiftKey = false) => ({ key, shiftKey, preventDefault: () => { prevented++; } });
  core.ui.sheet = null;
  assert.doesNotThrow(() => renderMod.trapFocus(ev('a')));
  assert.doesNotThrow(() => renderMod.trapFocus(ev('Tab')));
  assert.equal(prevented, 0);
});

// ---------------------------------------------------------------------------------------------
// S04 F1: Music Assistant mode in the Music tab, the picker carry-over, and the new scene step types.
const HOSTILE = '<img src=x onerror=alert(1)>"\'&<script>alert(2)</script>';
const MA_URL = 'ws://ma.local:8095/ws';

/** A single-unit state with MA on. `source` is the unit's effective source; extra goes into the ma block. */
function s04State({ source = 'music-assistant', ma = {}, player = {} } = {}) {
  const st = singleUnitState(maFixture({}, {
    url: MA_URL, minVersion: '2.5.0',
    providers: [{ id: 'spotify', name: 'Spotify', type: 'music', available: true }, { id: 'apple_music', name: 'Apple Music', type: 'music', available: false }],
    mapping: [{ source, device: 'main', playerId: 'uuid:sim-1', playerName: 'Living room', how: 'udn', ok: true }],
    ...ma,
  }));
  Object.assign(st.player, { source, provider: 'spotify', output: { kind: 'ma', id: 'uuid:sim-1', name: 'Living room' } }, player);
  st.defaultDevice = st.devices[0].id;
  st.ma.mapping[0].device = st.defaultDevice;
  return st;
}
const resetMaUi = (ui) => Object.assign(ui, { tab: 'library', maTab: 'search', maQuery: '', maResults: null, maError: null, maLib: null, maKind: 'playlists', sheet: null });

test('S04 shouldDeferRender: typing and an open MA picker defer, everything else rebuilds', async () => {
  const { renderMod } = await load();
  assert.equal(typeof renderMod.shouldDeferRender, 'function', 'shouldDeferRender is not exported');
  const f = renderMod.shouldDeferRender;
  const view = { contains: (el) => el.inView === true };
  const el = (tagName, extra = {}) => ({ tagName, inView: true, dataset: {}, ...extra });
  assert.equal(f(null, view), false, 'nothing focused');
  assert.equal(f(el('INPUT', { type: 'text' }), view), true, 'typing');
  assert.equal(f(el('TEXTAREA'), view), true);
  assert.equal(f(el('SELECT', { dataset: { maMap: '1' } }), view), true, 'an open MA player picker is in use');
  assert.equal(f(el('SELECT'), view), true);
  assert.equal(f(el('INPUT', { type: 'range' }), view), false, 'a range input is handled by ui.interacting');
  assert.equal(f(el('BUTTON'), view), false);
  assert.equal(f(el('INPUT', { type: 'text', inView: false }), view), false, 'focus outside the view');
  assert.equal(f(el('INPUT', { type: 'text' }), null), false);
  assert.equal(f(el('select', { dataset: { maMap: '1' } }), view), true, 'tag name case does not matter');
});

test('S04 safeArt and maWebUrl', async () => {
  const { core, viewMods } = await load();
  for (const ok of ['http://x.test/a.jpg', 'https://x.test/a b'.replace(' ', '%20'), '/art/abc', '/imageproxy?path=1&x=2']) assert.equal(core.safeArt(ok), ok, ok);
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:image/svg+xml,<svg onload=alert(1)>', '//evil.test/x', '/\\evil.test', 'art.png', '', null, undefined, 5, 'http://x.test/a b', 'ftp://x.test/a', 'file:///etc/passwd', ' javascript:1']) assert.equal(core.safeArt(bad), '', String(bad));
  const { maWebUrl } = viewMods['js/views/ma-music.js'];
  assert.equal(maWebUrl('ws://ma.local:8095/ws'), 'http://ma.local:8095');
  assert.equal(maWebUrl('wss://ma.example.org/ws'), 'https://ma.example.org');
  assert.equal(maWebUrl('ma.local:8095'), 'http://ma.local:8095');
  assert.equal(maWebUrl('ws://user:secret@ma.local:8095/ws?token=abc'), 'http://ma.local:8095', 'credentials, path and query are dropped');
  assert.equal(maWebUrl('javascript:alert(1)'), '');
  assert.equal(maWebUrl(''), '');
  assert.equal(maWebUrl(null), '');
});

test('S04 MA off: the Music tab renders exactly as it did, with no MA markup', async () => {
  const { core, renderMod } = await load();
  const base = singleUnitState(maFixture({}, { enabled: false }));
  const none = singleUnitState(undefined);
  delete none.ma;
  for (const st of [base, none, { ...base, ma: { ...base.ma, mapping: [{ ...base.ma.mapping[0], source: 'music-assistant' }] } }]) {
    core.setState(st);
    for (const tab of ['library', 'sources', 'radio', 'queue']) {
      core.ui.tab = tab; core.ui.sheet = null;
      const html = renderMod.viewHtml('music');
      assert.doesNotMatch(html, /data-ma=|maSource|maTab|masearch|Music Assistant|role="radiogroup"/, `${tab}: MA markup with MA off`);
      assert.match(html, /data-act="sheet" data-sheet="output"/);
    }
  }
  core.setState(base); core.ui.tab = 'queue';
  const a = renderMod.viewHtml('music');
  core.setState(none);
  assert.equal(renderMod.viewHtml('music'), a, 'disabled and absent ma blocks render the same');
});

test('S04 MA on, speaker on Lumitunes: toggle above Now Playing, local tabs stay, MA option explains why it is disabled', async () => {
  const { core, renderMod } = await load();
  resetMaUi(core.ui);
  core.setState(s04State({ source: 'lumitunes' }));
  let html = renderMod.viewHtml('music');
  assert.match(html, /role="radiogroup"/);
  assert.ok(html.indexOf('data-ma="source"') < html.indexOf('class="art"'), 'toggle is above Now Playing');
  assert.match(html, /data-source="lumitunes"[^>]*>Lumitunes</);
  assert.doesNotMatch(html, /data-source="music-assistant"[^>]*disabled/, 'connected and linked: MA option is enabled');
  assert.match(html, /role="radio" aria-checked="false" data-act="maSource" data-source="music-assistant"/);
  assert.match(html, /data-tab="library"[\s\S]*data-tab="sources"[\s\S]*data-tab="radio"[\s\S]*data-tab="queue"/, 'local tabs are unchanged');
  assert.doesNotMatch(html, /data-act="maTab"/);
  // not connected
  core.setState(s04State({ source: 'lumitunes', ma: { status: { state: 'reconnecting', code: 'MA_UNREACHABLE', message: 'x', serverVersion: null, since: 0, attempt: 1, nextRetryAt: null } } }));
  html = renderMod.viewHtml('music');
  assert.match(html, /data-source="music-assistant" disabled aria-describedby="ma-reason"/);
  assert.match(html, /id="ma-reason"[^>]*>Can&#39;t reach Music Assistant at that address - <a href="#settings">Settings<\/a>/);
  // not linked
  core.setState(s04State({ source: 'lumitunes', ma: { mapping: [{ source: 'lumitunes', device: 'main', playerId: null, playerName: null, how: null, ok: false }] } }));
  core.S.ma.mapping[0].device = core.S.defaultDevice;
  html = renderMod.viewHtml('music');
  assert.match(html, /data-source="music-assistant" disabled/);
  assert.match(html, /This speaker isn&#39;t linked to a Music Assistant player - <a href="#settings">Settings<\/a>/);
  // too old
  core.setState(s04State({ source: 'lumitunes', ma: { status: { state: 'failed', code: 'MA_VERSION_TOO_OLD', message: 'x', serverVersion: '2.4.0', since: 0, attempt: 0, nextRetryAt: null } } }));
  html = renderMod.viewHtml('music');
  assert.match(html, /Music Assistant 2\.4\.0 is too old for LiteTunes\. Update it to 2\.5\.0 or newer/);
  assert.match(html, /data-source="music-assistant" disabled/);
});

test('S04 MA mode: Search / Library / Queue tabs, local tabs hidden, static speaker label, badges', async () => {
  const { core, renderMod } = await load();
  resetMaUi(core.ui);
  core.setState(s04State());
  const html = renderMod.viewHtml('music');
  assert.deepEqual([...html.matchAll(/data-act="maTab" data-tab="(\w+)"/g)].map((m) => m[1]), ['search', 'library', 'queue']);
  assert.doesNotMatch(html, /data-tab="(sources|radio)"|data-act="tab"|data-sheet="output"|data-act="playAll"/, 'local tabs and the output button are gone');
  assert.match(html, /data-ma="speaker"[^>]*>[\s\S]*Music Assistant - Living room/);
  assert.match(html, /role="radio" aria-checked="true" data-act="maSource" data-source="music-assistant"/);
  assert.match(html, /data-live="masearch"/);
  assert.match(html, /<li class="prov ">Spotify<\/li>/);
  assert.match(html, /<li class="prov off">Apple Music<span class="sr"> \(unavailable\)<\/span><\/li>/);
  assert.match(html, /class="badge prov-badge">Spotify</, 'now-playing provider badge');
  assert.doesNotMatch(html, /undefined|\[object Object\]|NaN/);
  // results with provider badges, grouped
  core.ui.maQuery = 'beat';
  core.ui.maResults = { query: 'beat', noProviders: false, results: {
    tracks: [{ uri: 'spotify://track/1', mediaType: 'track', name: 'Beat It', artist: 'MJ', album: 'Thriller', art: 'https://i.test/a.jpg', provider: 'spotify', duration: 200 }],
    albums: [], artists: [{ uri: 'apple_music://artist/9', mediaType: 'artist', name: 'Beat Club', artist: null, album: null, art: null, provider: 'apple_music', duration: null }], playlists: [], radios: [] } };
  const r = renderMod.viewHtml('music');
  assert.match(r, /<h2>Tracks<\/h2>/);
  assert.match(r, /<h2>Artists<\/h2>/);
  assert.doesNotMatch(r, /<h2>Albums<\/h2>/, 'empty groups are not shown');
  assert.match(r, /Beat It[\s\S]*prov-badge">Spotify</);
  assert.match(r, /Beat Club[\s\S]*prov-badge">Apple Music</, 'provider ids become names');
  assert.match(r, /<img src="https:\/\/i\.test\/a\.jpg"/);
  // queue tab lists the MaPlayer queue with remove and play-index
  core.ui.maTab = 'queue';
  core.S.player.queue = [{ source: 'ma', id: 'q1', uri: 'spotify://track/1', title: 'One', artist: 'A', album: 'B', duration: 10, art: null, provider: 'spotify', mediaType: 'track' }, { source: 'ma', id: 'q2', title: 'Two', artist: '', provider: 'apple_music' }];
  core.S.player.index = 1;
  const q = renderMod.viewHtml('music');
  assert.equal(count(q, /data-act="playIndex"/g), 2);
  assert.equal(count(q, /data-act="dequeue"/g), 2);
  assert.match(q, /<li class="current" aria-current="true">[\s\S]*?class="np-mark"[\s\S]*?Now playing: <\/span><\/span>Two/); // current row: aria-current plus a visible glyph, not colour alone
  // library tab
  core.ui.maTab = 'library'; core.ui.maLib = { items: [{ uri: 'spotify://playlist/1', mediaType: 'playlist', name: 'Mix', provider: 'spotify' }] };
  const l = renderMod.viewHtml('music');
  assert.deepEqual([...l.matchAll(/data-act="maKind" data-kind="(\w+)"/g)].map((m) => m[1]), ['playlists', 'radios', 'albums', 'artists', 'tracks']);
  assert.match(l, /aria-pressed="true" data-act="maKind" data-kind="playlists"/);
  assert.match(l, /Mix/);
  resetMaUi(core.ui);
});

test('S04 empty states: no providers, no match, MA down, too old, and a search failure', async () => {
  const { core, renderMod } = await load();
  resetMaUi(core.ui);
  // no providers configured: the explanation and a link to the web UI (http form of the saved URL, origin only)
  core.setState(s04State({ ma: { providers: [] } }));
  let html = renderMod.viewHtml('music');
  assert.match(html, /Music Assistant has no music providers yet\. Add Spotify, Apple Music or others in Music Assistant, under Settings &gt; Providers\./);
  assert.match(html, /<a class="btn" href="http:\/\/ma\.local:8095" target="_blank" rel="noopener noreferrer">Open Music Assistant<\/a>/);
  assert.doesNotMatch(html, /data-live="masearch"/, 'nothing to search without providers');
  core.ui.maTab = 'library';
  assert.match(renderMod.viewHtml('music'), /no music providers yet/);
  core.ui.maTab = 'search';
  // the same message when the server answers noProviders
  core.setState(s04State());
  core.ui.maQuery = 'x'; core.ui.maResults = { query: 'x', noProviders: true, results: { tracks: [], albums: [], artists: [], playlists: [], radios: [] } };
  assert.match(renderMod.viewHtml('music'), /no music providers yet/);
  // no match, with the query escaped
  core.ui.maQuery = HOSTILE; core.ui.maResults = { query: HOSTILE, noProviders: false, results: { tracks: [], albums: [], artists: [], playlists: [], radios: [] } };
  html = renderMod.viewHtml('music');
  assert.match(html, /No match found for "&lt;img src=x onerror=alert\(1\)&gt;&quot;&#39;&amp;&lt;script&gt;/);
  assert.doesNotMatch(html, /<script|<img src=x/);
  // a failed search shows the message, escaped
  core.ui.maResults = null; core.ui.maError = HOSTILE;
  html = renderMod.viewHtml('music');
  assert.doesNotMatch(html, /<script|<img src=x/);
  assert.match(html, /&lt;script&gt;/);
  resetMaUi(core.ui);
  // MA down while the speaker is on MA: status copy plus "Use Lumitunes instead"
  core.setState(s04State({ ma: { status: { state: 'reconnecting', code: 'MA_UNREACHABLE', message: 'x', serverVersion: null, since: 0, attempt: 2, nextRetryAt: null } } }));
  html = renderMod.viewHtml('music');
  assert.match(html, /data-ma="down"/);
  assert.match(html, /Can&#39;t reach Music Assistant at that address\./);
  assert.match(html, /data-act="maSource" data-source="lumitunes">Use Lumitunes instead</);
  assert.doesNotMatch(html, /data-live="masearch"/);
  // too old
  core.setState(s04State({ ma: { status: { state: 'failed', code: 'MA_VERSION_TOO_OLD', message: 'x', serverVersion: '2.4.0', since: 0, attempt: 0, nextRetryAt: null } } }));
  html = renderMod.viewHtml('music');
  assert.match(html, /data-ma="down"[\s\S]*Music Assistant 2\.4\.0 is too old for LiteTunes\. Update it to 2\.5\.0 or newer\./);
  assert.match(html, /Use Lumitunes instead/);
  // a saved URL that cannot be a link gives no link
  core.setState(s04State({ ma: { providers: [], url: 'javascript:alert(1)' } }));
  assert.doesNotMatch(renderMod.viewHtml('music'), /Open Music Assistant|javascript:/);
});

test('S04 hostile Music Assistant strings are escaped everywhere they render', async () => {
  const { core, renderMod } = await load();
  const { esc } = core;
  resetMaUi(core.ui);
  const evil = { uri: 'spotify://track/1', mediaType: 'track', name: HOSTILE, artist: HOSTILE, album: HOSTILE, art: 'javascript:alert(1)', provider: HOSTILE, duration: 5 };
  const st = s04State({
    ma: { providers: [{ id: 'p', name: HOSTILE, type: 'music', available: true }], mapping: [{ source: 'music-assistant', device: 'main', playerId: 'x', playerName: HOSTILE, how: 'udn', ok: true }] },
    player: { provider: HOSTILE, output: { kind: 'ma', id: 'x', name: HOSTILE }, lastError: HOSTILE,
      current: { source: 'ma', id: 'q', title: HOSTILE, artist: HOSTILE, album: HOSTILE, art: 'data:text/html,<script>alert(1)</script>', provider: HOSTILE },
      queue: [{ source: 'ma', id: HOSTILE, title: HOSTILE, artist: HOSTILE, art: '" onerror="alert(1)', provider: HOSTILE }], index: 0 },
  });
  core.setState(st);
  const results = { query: 'q', noProviders: false, results: { tracks: [evil], albums: [{ ...evil, mediaType: 'album' }], artists: [{ ...evil, mediaType: 'artist' }], playlists: [{ ...evil, mediaType: 'playlist' }], radios: [{ ...evil, mediaType: 'radio' }] } };
  for (const tab of ['search', 'library', 'queue']) {
    core.ui.maTab = tab; core.ui.maResults = results; core.ui.maLib = { items: [evil] }; core.ui.maQuery = HOSTILE;
    const html = renderMod.viewHtml('music');
    assert.doesNotMatch(html, /<script/, `${tab}: raw <script`);
    assert.doesNotMatch(html, /<img src=x/, `${tab}: raw <img from a name`);
    assert.doesNotMatch(html, /src="javascript:|src="data:/i, `${tab}: unsafe art`);
    // Once the escaped hostile text itself is removed, no attribute or tag from it may remain.
    const pretty = HOSTILE.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const clean = html.split(esc(HOSTILE)).join('').split(esc(pretty)).join('');
    assert.doesNotMatch(clean, /onerror/i, `${tab}: attribute injection`);
    assert.ok(html.includes('&lt;script&gt;'), `${tab}: the hostile text is shown, escaped`);
  }
  // the action sheet
  core.ui.sheet = { type: 'maitem', item: evil };
  const doc = fakeDocument();
  stubGlobal('document', doc); stubGlobal('CSS', { escape: (x) => x });
  try {
    renderMod.renderSheet();
    const sheet = doc.els['#sheet'].innerHTML;
    assert.doesNotMatch(sheet, /<script|<img src=x/i);
    assert.doesNotMatch(sheet.split(esc(HOSTILE)).join(''), /onerror/i);
    assert.ok(sheet.includes('&lt;script&gt;'));
  } finally { delete globalThis.document; delete globalThis.CSS; core.ui.sheet = null; }
  resetMaUi(core.ui);
});

/** Just enough DOM for renderSheet(): records what is written to #sheet. */
function fakeDocument() {
  const els = {};
  const mk = (sel) => (els[sel] ??= {
    hidden: true, innerHTML: '', dataset: {}, contains: () => false, setAttribute() {}, removeAttribute() {}, focus() {},
    querySelector: () => null, querySelectorAll: () => [],
  });
  return { els, activeElement: null, querySelector: (sel) => mk(sel) };
}

test('S04 action sheet offers the right actions per item type', async () => {
  const { core, renderMod, viewMods } = await load();
  const { itemActions } = viewMods['js/views/ma-music.js'];
  const names = (t) => itemActions({ mediaType: t }).map(([m]) => m);
  assert.deepEqual(names('track'), ['now', 'next', 'add', 'radio']);
  assert.deepEqual(names('album'), ['now', 'next', 'add', 'radio']);
  assert.deepEqual(names('playlist'), ['now', 'next', 'add', 'radio']);
  assert.deepEqual(names('artist'), ['now', 'radio'], 'artists: no play next / add');
  assert.deepEqual(names('radio'), ['now', 'next', 'add'], 'radio stations: no start radio');
  core.setState(s04State());
  const doc = fakeDocument();
  stubGlobal('document', doc); stubGlobal('CSS', { escape: (x) => x });
  try {
    core.ui.sheet = { type: 'maitem', item: { uri: 'spotify://track/1', mediaType: 'track', name: 'Song', artist: 'Me', provider: 'spotify' } };
    renderMod.renderSheet();
    const html = doc.els['#sheet'].innerHTML;
    assert.deepEqual([...html.matchAll(/data-act="maPlay" data-mode="(\w+)"/g)].map((m) => m[1]), ['now', 'next', 'add', 'radio']);
    for (const label of ['Play now', 'Play next', 'Add to queue', 'Start radio']) assert.ok(html.includes(label), label);
    assert.match(html, /<h3>Song<\/h3>/);
  } finally { delete globalThis.document; delete globalThis.CSS; core.ui.sheet = null; }
});

test('S04 scene editor: the Music Assistant step types, only offered when MA is on', async () => {
  const { core, renderMod, viewMods } = await load();
  const routines = viewMods['js/views/routines.js'];
  assert.ok(!routines.loadError, routines.loadError?.message);
  const doc = fakeDocument();
  stubGlobal('document', doc); stubGlobal('CSS', { escape: (x) => x });
  const open = (draft) => { core.ui.sheet = { type: 'editor', kind: 'scenes', draft }; renderMod.renderSheet(); return doc.els['#sheet'].innerHTML; };
  const field = (name, value, extra = {}) => ({ dataset: { ...name }, value, ...extra });
  try {
    core.setState(singleUnitState(maFixture({})));
    let html = open({ name: 'x', actions: [{ type: 'power', on: true }] });
    for (const label of ['Play on Music Assistant', 'Music Assistant transport', 'Music Assistant volume']) assert.ok(html.includes(label), `${label} offered with MA on`);
    core.setState(singleUnitState(maFixture({}, { enabled: false })));
    html = open({ name: 'x', actions: [{ type: 'power', on: true }] });
    assert.doesNotMatch(html, /Music Assistant/, 'MA step types are hidden with MA off');
    core.setState(singleUnitState(undefined));
    delete core.S.ma;
    assert.doesNotMatch(open({ name: 'x', actions: [{ type: 'power', on: true }] }), /Music Assistant/);
    html = open({ name: 'x', actions: [{ type: 'maVolume', value: 20 }] });
    assert.ok(html.includes('<option value="maVolume" selected>'), 'a saved MA step stays editable with MA off');
    core.setState(singleUnitState(maFixture({})));

    // choosing each type gives a draft step the server accepts, and the matching editor
    const draft = { name: 'x', actions: [{ type: 'power', on: true }] };
    open(draft);
    routines.handleChange(field({ atype: '0' }, 'maPlay'));
    assert.deepEqual(draft.actions[0], { type: 'maPlay', uri: '' });
    html = doc.els['#sheet'].innerHTML;
    assert.match(html, /data-k="uri"/); assert.match(html, /data-k="enqueue"/); assert.match(html, /data-k="radioMode"/);
    routines.handleInput(field({ ap: '0', k: 'uri' }, 'spotify://playlist/abc'));
    routines.handleInput(field({ ap: '0', k: 'enqueue' }, 'true'));
    routines.handleInput(field({ ap: '0', k: 'radioMode' }, 'true'));
    assert.deepEqual(draft.actions[0], { type: 'maPlay', uri: 'spotify://playlist/abc', enqueue: true, radioMode: true });
    routines.handleInput(field({ ap: '0', k: 'enqueue' }, 'false'));
    assert.ok(!('enqueue' in draft.actions[0]), 'an off boolean is left out of the payload');

    routines.handleChange(field({ atype: '0' }, 'maTransport'));
    assert.deepEqual(draft.actions[0], { type: 'maTransport', action: 'toggle' });
    html = doc.els['#sheet'].innerHTML;
    for (const v of ['play', 'pause', 'toggle', 'stop', 'next', 'prev', 'seek']) assert.ok(html.includes(`<option value="${v}"`), `transport ${v}`);
    assert.doesNotMatch(html, /data-k="seconds"/, 'seconds only for seek');
    routines.handleInput(field({ ap: '0', k: 'action' }, 'seek'));
    assert.equal(draft.actions[0].action, 'seek');
    assert.equal(draft.actions[0].seconds, 0);
    assert.match(doc.els['#sheet'].innerHTML, /data-k="seconds"/);
    routines.handleInput(field({ ap: '0', k: 'seconds' }, '90'));
    assert.equal(draft.actions[0].seconds, 90, 'seconds is a number');
    routines.handleInput(field({ ap: '0', k: 'action' }, 'next'));
    assert.deepEqual(draft.actions[0], { type: 'maTransport', action: 'next' }, 'seconds dropped when not seeking (the server rejects it)');

    routines.handleChange(field({ atype: '0' }, 'maVolume'));
    assert.deepEqual(draft.actions[0], { type: 'maVolume', value: 30 });
    routines.handleInput(field({ ap: '0', k: 'value' }, '55'));
    assert.equal(draft.actions[0].value, 55);
    assert.match(doc.els['#sheet'].innerHTML, /data-k="value"/);
    // switching back to a non-MA type drops the MA fields
    routines.handleChange(field({ atype: '0' }, 'power'));
    assert.deepEqual(draft.actions[0], { type: 'power' });
  } finally { delete globalThis.document; delete globalThis.CSS; core.ui.sheet = null; }
});

test('S04 MA step types are device-routed in a multi-unit editor and the new files are wired', () => {
  const r = read(path.join(PUBLIC, 'js/views/routines.js'));
  assert.match(r, /DEVICE_STEPS = \[[^\]]*'maPlay'[^\]]*'maTransport'[^\]]*'maVolume'/, 'MA steps take a device like the other device steps');
  assert.ok(shellList().includes('/js/views/ma-music.js'), 'SHELL lists ma-music.js');
  const music = read(path.join(PUBLIC, 'js/views/music.js'));
  assert.ok(importSpecs(music).includes('./ma-music.js'), 'music.js loads ma-music.js, so its actions register');
  const mm = read(path.join(PUBLIC, 'js/views/ma-music.js'));
  assert.doesNotMatch(mm, /innerHTML\s*=(?!=)[^;]*\$\{(?!esc\()/, 'no raw interpolation into innerHTML assignments');
});

// A single source of truth: the MA views read S, never a second store.
test('S04 ma-music.js keeps no copy of server state', () => {
  const mm = read(path.join(PUBLIC, 'js/views/ma-music.js'));
  assert.doesNotMatch(mm, /localStorage|sessionStorage|new WebSocket/);
});

// ---------------------------------------------------------------------------------------------
// S04 UX review fixes (H1, H2, M1-M6).
const DOWN = { state: 'reconnecting', code: 'MA_UNREACHABLE', message: 'x', serverVersion: null, since: 0, attempt: 2, nextRetryAt: null };
const OLD = { state: 'failed', code: 'MA_VERSION_TOO_OLD', message: 'x', serverVersion: '2.4.0', since: 0, attempt: 0, nextRetryAt: null };

test('S04 H1/M2/M3: MA is the source but offline: blocker under the toggle, subtitle replaced, transport disabled, one message', async () => {
  const { core, renderMod } = await load();
  for (const [status, text, notText] of [[DOWN, /Can&#39;t reach Music Assistant at that address/, null], [OLD, /Music Assistant 2\.4\.0 is too old for LiteTunes\. Update it to 2\.5\.0 or newer/, /isn&#39;t connected/]]) {
    resetMaUi(core.ui);
    core.setState(s04State({ ma: { status }, player: { lastError: 'Music Assistant is not connected' } }));
    const html = renderMod.viewHtml('music');
    const iReason = html.indexOf('id="ma-reason"');
    assert.ok(iReason > 0, 'blocker shown under the toggle');
    assert.ok(iReason < html.indexOf('class="art"'), 'blocker is above Now Playing');
    assert.match(html.slice(iReason, html.indexOf('class="art"')), text);
    assert.match(html.slice(iReason, html.indexOf('class="art"')), /data-act="maReconnectNow">Reconnect</, 'M1: Reconnect in the blocker');
    assert.match(html, /<div class="np-artist[^>]*>[^<]*(Can&#39;t reach|too old)/, 'subtitle is the blocker');
    assert.doesNotMatch(html, /Search Music Assistant to play something/);
    for (const act of ['mode', 'prev', 'toggle', 'next']) assert.match(html, new RegExp(`data-act="${act}" disabled`), `${act} disabled`);
    assert.match(html, /data-live="volume" disabled/);
    assert.match(html, /data-live="seek"[^>]*disabled/);
    assert.doesNotMatch(html, /Music Assistant is not connected/, 'M2: the stale lastError is not shown beside the cause');
    if (notText) assert.doesNotMatch(html, notText, 'too old does not also say not connected');
    assert.match(html, /data-act="maSource" data-source="music-assistant"(?! disabled)/, 'MA stays selected and enabled');
  }
  // connected: transport enabled, no blocker
  core.setState(s04State());
  const ok = renderMod.viewHtml('music');
  assert.doesNotMatch(ok, /id="ma-reason"|data-act="toggle" disabled|data-live="volume" disabled/);
});

test('S04 M4: failed artwork falls back to the icon placeholder', async () => {
  const { renderMod } = await load();
  assert.equal(typeof renderMod.artFallback, 'function');
  const mkImg = (inThumb) => { const log = []; return { log, tagName: 'IMG', closest: () => inThumb, insertAdjacentHTML: (w, h) => log.push(['ins', w, h]), remove: () => log.push(['rm']) }; };
  const img = mkImg(true);
  assert.equal(renderMod.artFallback(img), true);
  assert.deepEqual(img.log.map((l) => l[0]), ['ins', 'rm']);
  assert.match(img.log[0][2], /<svg/);
  const other = mkImg(false);
  assert.equal(renderMod.artFallback(other), false, 'only art images are replaced');
  assert.deepEqual(other.log, []);
  assert.equal(renderMod.artFallback({ tagName: 'DIV' }), false);
  assert.equal(renderMod.artFallback(null), false);
});

test('S04 M5: the Music Assistant step controls have accessible names', async () => {
  const { core, renderMod, viewMods } = await load();
  const doc = fakeDocument();
  stubGlobal('document', doc); stubGlobal('CSS', { escape: (x) => x });
  try {
    core.setState(singleUnitState(maFixture({})));
    const draft = { name: 'x', actions: [{ type: 'maPlay', uri: '' }, { type: 'maTransport', action: 'seek', seconds: 5 }, { type: 'maVolume', value: 30 }] };
    core.ui.sheet = { type: 'editor', kind: 'scenes', draft }; renderMod.renderSheet();
    const html = doc.els['#sheet'].innerHTML;
    for (const name of ['Queue behaviour', 'Play or start radio', 'Transport action', 'Seek to \\(seconds\\)', 'Volume \\(0 to 100\\)', 'Music Assistant link']) assert.match(html, new RegExp(`aria-label="${name}"`), name);
    // every select and input of an MA step row is named
    for (const m of html.matchAll(/<(select|input)\b[^>]*data-(?:ap|k)[^>]*>/g)) assert.match(m[0], /aria-label=/, m[0]);
  } finally { delete globalThis.document; delete globalThis.CSS; core.ui.sheet = null; }
});

test('S04 H2: one persistent status region outside #view; results are not a live region', () => {
  const html = read(path.join(PUBLIC, 'index.html'));
  assert.match(html, /<p[^>]*id="maStatus"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.ok(html.indexOf('id="maStatus"') > html.indexOf('</main>'), 'outside #view');
  assert.doesNotMatch(read(path.join(PUBLIC, 'js/views/ma-music.js')), /data-live="maresults" aria-live/);
});

test('S04 H2: result summaries for the status region', async () => {
  const { viewMods } = await load();
  const { summary } = viewMods['js/views/ma-music.js'];
  const r = (n) => ({ query: 'q"', noProviders: false, results: { tracks: Array.from({ length: n }, () => ({})), albums: [], artists: [], playlists: [], radios: [] } });
  assert.equal(summary(r(0)), 'No match found for "q""');
  assert.equal(summary(r(1)), '1 result');
  assert.equal(summary(r(12)), '12 results');
  assert.equal(summary(null, 'boom'), 'boom');
  assert.equal(summary(null, null), '');
});

test('S04 M6: roving focus for the source toggle and MA tabs', async () => {
  const { core, renderMod } = await load();
  core.setState(s04State()); resetMaUi(core.ui);
  const html = renderMod.viewHtml('music');
  assert.equal(count(html, /data-rove/g), 2);
  assert.match(html, /role="tabpanel" id="ma-panel" aria-labelledby="ma-tab-search"/);
  assert.match(html, /id="ma-tab-search" aria-controls="ma-panel" tabindex="0"/);
  assert.match(html, /id="ma-tab-queue" aria-controls="ma-panel" tabindex="-1"/);
  const btns = ['a', 'b', 'c'].map((n) => ({ n }));
  const group = { querySelectorAll: () => btns };
  const f = renderMod.roveTarget;
  assert.equal(f(group, btns[0], 'ArrowRight'), btns[1]);
  assert.equal(f(group, btns[2], 'ArrowRight'), btns[0], 'wraps');
  assert.equal(f(group, btns[0], 'ArrowLeft'), btns[2]);
  assert.equal(f(group, btns[1], 'Home'), btns[0]);
  assert.equal(f(group, btns[1], 'End'), btns[2]);
  assert.equal(f(group, btns[1], 'x'), null);
  assert.equal(f(group, { n: 'z' }, 'ArrowRight'), null);
});

// ---------------------------------------------------------------------------------------------
// Liquid Glass pass (Lightwright style guide; docs/LIQUID_GLASS.md). Replaces the HIG pass's CSS checks: the same
// guarantees (tokens only, text styles, glass only on controls, 44px targets, Reduce Motion, colour never alone),
// stated against lightwright.css + app.css.
const CSS_FILE = path.join(PUBLIC, 'app.css');
/** Every declaration of a stylesheet with its enclosing preludes (outermost first). Comments are blanked. */
export function cssDecls(css) {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const out = []; const stack = []; let buf = '';
  const push = () => { const d = buf.trim(); buf = ''; if (!d) return; const i = d.indexOf(':'); out.push({ ctx: [...stack], prop: d.slice(0, i).trim().toLowerCase(), value: d.slice(i + 1).trim() }); };
  for (const ch of src) {
    if (ch === '{') { stack.push(buf.trim().replace(/\s+/g, ' ')); buf = ''; } else if (ch === '}') { push(); stack.pop(); } else if (ch === ';') push(); else buf += ch;
  }
  return out;
}
const innermostRule = (ctx) => [...ctx].reverse().find((p) => !p.startsWith('@')) ?? '';
const LW_FILE = path.join(PUBLIC, 'lightwright.css');
const bothDecls = () => [...cssDecls(read(LW_FILE)), ...cssDecls(read(CSS_FILE))];
const GUIDE_PX = { '--t-large': 34, '--t-title1': 28, '--t-title2': 22, '--t-title3': 20, '--t-headline': 17, '--t-body': 17, '--t-callout': 16, '--t-subhead': 15, '--t-footnote': 13, '--t-caption': 12, '--t-tab': 11 };
const lwStub = (vals = {}) => { const set = []; const LW = { get: (k) => vals[k] ?? { theme: 'night', glass: 'clear', motion: 'auto' }[k], set: (k, v) => set.push([k, v]) }; return { LW, set }; };

test('Liquid Glass tokens: night and day define the same tokens, and so do their Increase Contrast blocks', () => {
  const decls = cssDecls(read(LW_FILE));
  const props = (ctx) => decls.filter((d) => d.ctx.join(' > ') === ctx && d.prop.startsWith('--')).map((d) => d.prop).sort();
  const night = props(':root, [data-theme="night"]');
  const day = props('[data-theme="day"]');
  assert.ok(night.length >= 35, `${night.length} night tokens`);
  assert.deepEqual(day, night, 'day defines every night token');
  assert.deepEqual(props('@media (prefers-contrast: more) > :root, [data-theme="night"]'), night, 'Increase Contrast (night)');
  assert.deepEqual(props('@media (prefers-contrast: more) > [data-theme="day"]'), night, 'Increase Contrast (day)');
  for (const t of ['--ground', '--surface', '--ink', '--ink-2', '--line-control', '--focus', '--stage', '--on-stage', '--live', '--stop-fill', '--on-stop', '--stop-ink', '--glass-fill', '--glass-solid']) assert.ok(night.includes(t), `missing ${t}`);
  // The product line re-tints the app; Lumitunes is the light line.
  assert.ok(decls.some((d) => d.ctx.join() === ':root, [data-line="light"]' && d.prop === '--tint-fill' && d.value === 'var(--light-fill)'));
  assert.match(read(path.join(PUBLIC, 'index.html')), /<html lang="en" data-line="light" data-theme="night" data-glass="clear">/);
});

test('Liquid Glass colour: app.css has no colour literal, and every token it reads is defined (or set from JS)', () => {
  const css = read(CSS_FILE);
  const decls = cssDecls(css);
  const lit = decls.filter((d) => /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(|\b(white|black|red|green|blue|gray|grey|yellow|orange|purple|pink)\b/i.test(d.value));
  assert.deepEqual(lit.map((d) => `${d.ctx.join(' > ')} { ${d.prop}: ${d.value} }`), []);
  const defined = new Set(bothDecls().filter((d) => d.prop.startsWith('--')).map((d) => d.prop));
  const fromJs = new Set(['--fx1', '--fx2', '--mini-h', '--top-h', '--v', '--track']); // render.js, app.js, lightwright-ui.js
  const used = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]);
  const unknown = [...new Set(used.filter((v) => !defined.has(v) && !fromJs.has(v)))];
  assert.deepEqual(unknown, [], 'app.css reads only real tokens');
  // The guide's file is the only place with raw colours outside the stage.
  assert.equal(css.includes('!important') ? css.match(/!important/g).length : 0, 1, 'only [hidden] uses !important');
});

test('Liquid Glass colour: effect colours reach the page only on the stage, sanitised', async () => {
  const { core, viewMods } = await load();
  const L = viewMods['js/views/light.js'];
  assert.equal(L.stageColor('#AbCdEf'), '#abcdef');
  for (const bad of ['red', '#fff', 'url(x)', '#123456;background:url(x)', '"><script>', null, undefined, 42]) assert.equal(L.stageColor(bad), '#ffffff', String(bad));
  core.setState(singleUnitState(maFixture({})));
  const e = { n: 1, name: 'Evil', colors: ['#000000;background:url(//x)', '"><img src=x onerror=alert(1)>'] };
  const tile = L.effectTile(e, { pressed: false });
  assert.doesNotMatch(tile, /url\(|onerror|<img/);
  assert.match(tile, /<span class="art" style="background:linear-gradient\(135deg, #ffffff, #ffffff\)"><\/span>/);
  // Hex literals in the front-end JS: only the stage fallbacks.
  const hexIn = (f) => (read(path.join(PUBLIC, f)).match(/'#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})'/gi) ?? []);
  for (const f of jsFiles().map(rel)) {
    const allowed = { 'js/target.js': ["'#ffffff'", "'#888888'"], 'js/views/light.js': ["'#ffffff'"] }[f] ?? [];
    assert.deepEqual([...new Set(hexIn(`${f}`))].filter((h) => !allowed.includes(h)), [], `${f} has a colour literal`);
  }
  for (const f of jsFiles()) assert.doesNotMatch(read(f), /style="[^"]*\bcolor:/, `${rel(f)} sets a colour inline`);
  // The theme hook names stage variables, not interface ones.
  const src = read(path.join(PUBLIC, 'js', 'render.js'));
  assert.match(src, /setProperty\('--fx1', c1\)/);
  assert.doesNotMatch(src, /setProperty\('--c1'/);
});

test('Liquid Glass type: text-style tokens in rem on a 16px root; every font size is a token; Dynamic Type on iOS', () => {
  const decls = cssDecls(read(CSS_FILE));
  for (const [tok, px] of Object.entries(GUIDE_PX)) {
    const d = decls.find((x) => x.ctx.join() === ':root' && x.prop === tok);
    assert.ok(d, `missing ${tok}`);
    const rem = /^([\d.]+)rem$/.exec(d.value);
    assert.ok(rem, `${tok} is in rem (${d.value})`);
    assert.ok(Math.abs(Number(rem[1]) * 16 - px) < 0.05, `${tok} is ${px}px at a 16px root (${d.value})`);
    assert.ok(Number(rem[1]) * 16 >= 10.99, `${tok} is below the 11px floor`);
  }
  const allowed = (d) => innermostRule(d.ctx) === ':root' || /^var\(--t-[a-z0-9]+\)$/.test(d.value) || d.value === 'inherit' || d.value === '.92em'
    || d.value === 'min(var(--t-tab), 16px)' || (innermostRule(d.ctx) === 'html' && (d.value === '100%' || d.value === '-apple-system-body'));
  const bad = decls.filter((d) => (d.prop === 'font-size' || d.prop === 'font') && !allowed(d));
  assert.deepEqual(bad.map((d) => `${innermostRule(d.ctx)} { ${d.prop}: ${d.value} }`), []);
  assert.ok(decls.some((d) => d.ctx.some((c) => c.includes('-apple-system-body') && c.includes('-webkit-touch-callout')) && d.prop === 'font' && d.value === '-apple-system-body'), 'iOS root follows Dynamic Type');
  assert.ok(decls.some((d) => d.ctx.join() === 'html' && d.prop === 'font-size' && d.value === '100%'));
  // The guide's own text styles: no uppercase anywhere, and nothing under 11px.
  for (const d of bothDecls()) {
    assert.notEqual(d.value, 'uppercase', `${d.ctx.join(' > ')} uppercases text`);
    const r = /^(?:\d+ )?([\d.]+)rem\//.exec(d.prop === 'font' ? d.value : '');
    if (r) assert.ok(Number(r[1]) * 16 >= 10.99, `${d.ctx.join()} font ${d.value}`);
  }
});

test('Liquid Glass type: views carry no inline font styles and no all-caps labels', () => {
  for (const f of jsFiles()) assert.doesNotMatch(read(f), /font-size|font-weight|text-transform/, `${rel(f)} sets a font inline`);
  for (const f of jsFiles()) assert.doesNotMatch(read(f), /<span class="badge[^"]*">[A-Z]{2,}[A-Z ]*<\/span>|>\s*(ON DEVICE|NEW|LIVE|PLAYING|DEFAULT|SELECTED)\s*</, `${rel(f)} has an all-caps label`);
});

test('Liquid Glass materials: blur only on .glass/.glass-thick, gated and prefixed, and off for Solid, Reduce Transparency and Increase Contrast', () => {
  assert.doesNotMatch(read(CSS_FILE), /backdrop-filter/, 'app.css adds no blur of its own');
  const decls = cssDecls(read(LW_FILE));
  const blurs = decls.filter((d) => /backdrop-filter$/.test(d.prop) && d.value !== 'none');
  assert.equal(blurs.length, 4);
  for (const d of blurs) {
    assert.ok(d.ctx[0].startsWith('@supports'), `${d.ctx.join(' > ')} blurs outside @supports`);
    assert.ok(['.glass', '.glass-thick'].includes(innermostRule(d.ctx)), `blur on ${innermostRule(d.ctx)}`);
  }
  for (const ctx0 of ['@media (prefers-reduced-transparency: reduce)', '@media (prefers-contrast: more)', null]) {
    const off = decls.filter((d) => (ctx0 ? d.ctx[0] === ctx0 : d.ctx.length === 1) && /glass/.test(innermostRule(d.ctx)) && /backdrop-filter$/.test(d.prop) && d.value === 'none');
    assert.deepEqual(off.map((d) => d.prop).sort(), ['-webkit-backdrop-filter', 'backdrop-filter'], `blur off for ${ctx0 ?? '[data-glass="solid"]'}`);
  }
  // Glass surfaces are fixed controls: sidebar, tab bar, toolbar group, capsule, panel. Never in view content.
  const html = read(path.join(PUBLIC, 'index.html'));
  const glass = [...html.matchAll(/<(\w+)[^>]*class="(glass(?:-thick)?)\b[^"]*"[^>]*>/g)].map((m) => `${m[2]} ${(/id="([^"]+)"/.exec(m[0]) ?? [, /class="([^"]+)"/.exec(m[0])[1]])[1]}`);
  assert.deepEqual(glass, ['glass side', 'glass glass bar-group', 'glass mini', 'glass nav', 'glass-thick sheet']);
  for (const f of jsFiles()) assert.doesNotMatch(read(f), /class="[^"]*\bglass\b/, `${rel(f)} puts glass in content`);
  // At most four at once: the sidebar is hidden on phones, the tab bar on wide screens.
  const app = cssDecls(read(CSS_FILE));
  assert.ok(app.some((d) => d.ctx.join() === '.sidebar' && d.prop === 'display' && d.value === 'none'));
  assert.ok(app.some((d) => d.ctx.join() === '@media (min-width: 900px),.sidebar' && d.prop === 'display' && d.value === 'flex'));
  assert.ok(app.some((d) => d.ctx.join() === '@media (min-width: 900px),.tabbar, .gear' && d.prop === 'display' && d.value === 'none'));
});

test('Liquid Glass: one tinted button per view and per sheet, in every fixture', async () => {
  const { core, renderMod } = await load();
  const tinted = (html) => count(html, /class="[^"]*\b(btn-prominent|play-btn)\b/g);
  const fixtures = { single: () => singleUnitState(maFixture({})), multi: multiUnitState, maMode: () => s04State(), maOff: () => singleUnitState({ enabled: false }) };
  const over = [];
  for (const [name, make] of Object.entries(fixtures)) {
    const st = make();
    st.player.current = { id: 'x', title: 'T' }; st.scenes.push({ id: 'x2', name: 'Two', icon: 'tree', actions: [] });
    core.setState(st); resetMaUi(core.ui); core.ui.target = null;
    for (const route of [...ROUTES, 'about', 'devices']) {
      for (const tab of route === 'music' ? ['library', 'sources', 'radio', 'queue'] : [null]) {
        if (tab) core.ui.tab = tab;
        globalThis.location.hash = `#${route}`;
        const n = tinted(renderMod.viewHtml(route));
        if (n > 1) over.push(`${name}/${route}${tab ? `/${tab}` : ''}: ${n}`);
      }
    }
    for (const sh of [{ type: 'timer' }, { type: 'output' }, { type: 'effect', n: 1 }, { type: 'editor', kind: 'scenes', draft: { id: 'a', name: 'A', icon: 'tree', actions: [], days: [] } }, { type: 'switcher' }, { type: 'confirmUpdate' }]) {
      const n = tinted(renderMod.sheetHtml(sh));
      if (n > 1) over.push(`${name}/sheet ${sh.type}: ${n}`);
    }
  }
  assert.deepEqual(over, []);
  // Home and Light: the tinted one is the power button.
  core.setState(singleUnitState(maFixture({})));
  for (const r of ['home', 'light']) assert.match(renderMod.viewHtml(r), /class="btn btn-prominent btn-lg power" data-act="power"/);
});

test('Liquid Glass hero: name, state in words with an icon, a stage strip, then the actions; no level marker', async () => {
  const { core, viewMods } = await load();
  const L = viewMods['js/views/light.js'];
  const st = singleUnitState(maFixture({}));
  core.setState(st);
  st.devices[0].light.on = false;
  let hero = L.heroCard();
  const at = (s) => hero.indexOf(s);
  assert.ok(at('id="heroName"') > 0 && at('id="heroName"') < at('class="status') && at('class="status') < at('hero-strip') && at('hero-strip') < at('data-act="power"'), 'DOM order');
  assert.match(hero, /aria-labelledby="heroName"/);
  assert.match(hero, /<span>Lights off<\/span>/);
  assert.match(hero, /<span>Turn on<\/span>/);
  assert.match(hero, /class="strip strip-lg hero-strip" aria-hidden="true"/);
  assert.equal(count(hero, /<i class="off"><\/i>/g), L.STRIP_SEGMENTS, 'off: every segment unlit');
  assert.doesNotMatch(hero, /class="mark"|<input/, 'no level marker or level input: Lumitunes does not know a level');
  st.devices[0].light = { ...st.devices[0].light, on: true, effect: 1 };
  hero = L.heroCard();
  assert.match(hero, /class="status status-live hero-state">/);
  assert.match(hero, /<span>Turn off<\/span>/);
  assert.equal(count(hero, /<i class="lit" style="background:#[0-9a-f]{6}"><\/i>/g), L.STRIP_SEGMENTS);
  // Groups: one share of the strip per device, lit or not.
  const u = (on) => ({ light: { on, effect: 1 }, effects: [{ colors: ['#ff0000', '#0000ff'] }] });
  const segs = L.stripSegments([u(true), u(false)]);
  assert.equal(segs.length, L.STRIP_SEGMENTS);
  assert.ok(segs.slice(0, 12).every(Boolean) && segs.slice(12).every((c) => c === null), 'half lit, half unlit');
  assert.equal(segs[0], '#ff0000'); assert.equal(segs[11], '#0000ff');
  assert.deepEqual(L.stripSegments([]), Array(L.STRIP_SEGMENTS).fill(null));
  const decls = cssDecls(read(CSS_FILE));
  assert.ok(decls.some((d) => d.ctx.join() === '.hero' && d.prop === 'display' && d.value === 'grid'));
  assert.ok(!decls.some((d) => /^\.hero/.test(innermostRule(d.ctx)) && d.prop === 'position' && d.value === 'absolute'), 'nothing in the hero is absolutely positioned');
});

test('Liquid Glass effect tiles: the scene pattern (art on the stage, name on the surface), Playing in words', async () => {
  const { core, viewMods } = await load();
  const L = viewMods['js/views/light.js'];
  core.setState(singleUnitState(maFixture({})));
  const e = core.S.devices[0].effects[2];
  const idle = L.effectTile(e, { pressed: false });
  assert.match(idle, /^<button class="scene effect" data-act="effect" data-n="3" aria-pressed="false">/);
  assert.match(idle, /<span class="cap"><b>[^<]+<\/b>/);
  const on = L.effectTile(e, { pressed: true, effect: 3 });
  assert.match(on, /aria-pressed="true"/);
  assert.match(on, /<span class="status status-live"><svg class="i" aria-hidden="true">[^]*?<\/svg><span>Playing<\/span><\/span>/);
  core.ui.editEffects = true;
  assert.match(L.effectTile(e, { pressed: false }), /data-act="editEffect"[^>]*aria-label="Edit /);
  core.ui.editEffects = false;
  const lw = cssDecls(read(LW_FILE));
  assert.ok(lw.some((d) => d.ctx.join() === '.scene[aria-pressed="true"]' && d.prop === 'box-shadow'), 'the playing tile has a ring as well as the word');
});

test('Liquid Glass layout: content, capsule and toast clear the dock by the measured capsule height', async () => {
  const decls = cssDecls(read(CSS_FILE));
  const val = (sel, prop) => decls.filter((d) => innermostRule(d.ctx) === sel && d.prop === prop).map((d) => d.value);
  assert.ok(val('.content', 'padding').length && val('.content', 'padding').every((v) => /var\(--dock-space\) \+ var\(--mini-h, 0px\)/.test(v)), 'content pads by dock + capsule');
  assert.match(val('.toast', 'bottom')[0], /var\(--dock-space\) \+ var\(--mini-h, 0px\) \+ var\(--space-4\)/);
  assert.doesNotMatch(read(CSS_FILE), /\+ 90px|\+ 84px/, 'no fixed guesses');
  for (const [tok, v] of [['--bar-h', '62px'], ['--side-w', '248px'], ['--panel-w', '372px']]) assert.ok(decls.some((d) => d.ctx.join() === ':root' && d.prop === tok && d.value === v), `${tok} is ${v}`);
  assert.ok(cssDecls(read(LW_FILE)).some((d) => d.ctx.join() === '.tabbar' && d.prop === 'height' && d.value === '62px'));
  const { renderMod } = await load();
  assert.equal(typeof renderMod.syncMiniHeight, 'function');
  assert.match(read(path.join(PUBLIC, 'app.js')), /resize[^\n]*syncMiniHeight\(\)/, 'remeasured on resize');
  // Panel: modal sheet on phones and at 900-1199px, beside the page at ≥1200px.
  assert.equal(renderMod.BESIDE_QUERY, '(min-width: 1200px)');
  assert.ok(decls.some((d) => d.ctx.join() === '@media (min-width: 1200px),.app.with-panel .content' && d.prop === 'margin-inline-end'), 'the page makes room for the panel');
  assert.ok(decls.some((d) => d.ctx.join() === '@media (min-width: 900px),.panel' && d.prop === 'width' && d.value === 'var(--panel-w)'));
});

test('Liquid Glass layout: button rows fade at the trailing edge and wrap at accessibility text sizes', () => {
  const decls = cssDecls(read(CSS_FILE));
  const row = decls.filter((d) => d.ctx.join() === '.scroll-row');
  assert.ok(row.some((d) => d.prop === 'mask-image') && row.some((d) => d.prop === '-webkit-mask-image'));
  const cq = decls.filter((d) => d.ctx[0]?.startsWith('@container') && d.ctx[1] === '.scroll-row');
  assert.ok(cq.some((d) => d.prop === 'flex-wrap' && d.value === 'wrap'));
  assert.ok(cq.some((d) => d.prop === 'mask-image' && d.value === 'none'));
  assert.match(decls.find((d) => d.ctx[0]?.startsWith('@container')).ctx[0], /max-width: \d+rem/, 'the query is in rem, so it follows the text size');
  assert.ok(decls.some((d) => d.ctx.join() === '.content, .panel' && d.prop === 'container-type' && d.value === 'inline-size'), 'the page and the panel are both containers');
  assert.ok(decls.some((d) => d.ctx[0]?.startsWith('@container') && d.ctx[1] === '.action-row, .action-target.with-stagger'), 'editor step rows stack');
});

// Phase 3: accessibility.
/** Every <button> and <a> in an HTML string that has neither visible/sr text nor aria-label(ledby). */
export function unnamedControls(html) {
  const out = [];
  for (const m of html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const attrs = m[2];
    if (/\baria-label="[^"]*\S[^"]*"/.test(attrs) || /\baria-labelledby="[^"]+"/.test(attrs)) continue;
    const text = m[3].replace(/<svg\b[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/&nbsp;|&#160;/g, ' ').trim();
    if (!text) out.push(m[0].slice(0, 160));
  }
  return out;
}
/** A two-unit state with a group, so the multi-unit markup (switcher, device steps, group sheet) renders. */
function multiUnitState() {
  const st = singleUnitState(maFixture({}));
  const roof = JSON.parse(JSON.stringify(st.devices[0]));
  Object.assign(roof, { id: 'roof', name: 'Roof' });
  st.devices.push(roof);
  st.groups = [{ id: 'yard', name: 'Yard', members: [{ device: st.devices[0].id, offsetMs: 0 }, { device: 'roof', offsetMs: 150 }] }];
  return st;
}

test('HIG a11y: every button and link in every view and sheet has an accessible name', async () => {
  const { core, renderMod } = await load();
  assert.equal(typeof renderMod.sheetHtml, 'function', 'render.js exports the sheetHtml(sheet) test hook');
  const problems = [];
  const check = (where, html) => { assert.equal(typeof html, 'string', where); for (const c of unnamedControls(html)) problems.push(`${where}: ${c}`); };
  const fixtures = {
    single: () => singleUnitState(maFixture({})),
    multi: multiUnitState,
    maMode: () => s04State(),
    maLocal: () => s04State({ source: 'lumitunes' }),
    maOff: () => singleUnitState({ enabled: false }),
  };
  for (const [name, make] of Object.entries(fixtures)) {
    const st = make();
    st.player.queue = [{ id: 'q1', title: 'One', artist: 'A' }, { id: 'q2', title: 'Two', artist: 'B' }];
    st.player.index = 1; st.player.current = st.player.queue[1];
    st.devices[0].effects[0].favorite = true;
    core.setState(st); resetMaUi(core.ui); core.ui.target = null;
    for (const route of [...ROUTES, 'devices']) {
      for (const tab of route === 'music' ? ['library', 'sources', 'radio', 'queue'] : [null]) {
        for (const maTab of route === 'music' ? ['search', 'library', 'queue'] : [null]) {
          if (tab) core.ui.tab = tab;
          if (maTab) core.ui.maTab = maTab;
          globalThis.location.hash = `#${route}`;
          check(`${name}/${route}${tab ? `/${tab}` : ''}${maTab ? `/${maTab}` : ''}`, renderMod.viewHtml(route));
        }
      }
    }
    core.ui.editEffects = true; check(`${name}/light (editing effects)`, renderMod.viewHtml('light')); core.ui.editEffects = false;
    const S = core.S; const u = S.devices[0];
    const scene = S.scenes[0]; const sched = { id: 's1', name: 'Evening', enabled: true, time: '17:30', days: [1, 2], actions: [{ type: 'power', on: true }] };
    const allSteps = ['power', 'effect', 'relay', 'relaysAll', 'play', 'stop', 'volume', 'volumeRamp', 'sleep', 'scene', 'wait', 'maPlay', 'maTransport', 'maVolume'].map((type) => ({ type, device: name === 'multi' ? '*' : undefined }));
    const sheets = [
      { type: 'timer' }, { type: 'output' }, { type: 'effect', n: 1 },
      { type: 'editor', kind: 'scenes', draft: { ...JSON.parse(JSON.stringify(scene)), days: [] } },
      { type: 'editor', kind: 'scenes', draft: { name: '', icon: 'sparkle', actions: allSteps, days: [] } },
      { type: 'editor', kind: 'schedules', draft: sched },
      { type: 'editor', kind: 'schedules', draft: { ...sched, id: undefined, name: '' } },
      { type: 'maitem', item: { uri: 'spotify://playlist/1', mediaType: 'playlist', name: 'Mix', provider: 'spotify' } },
      { type: 'switcher' },
      { type: 'addDevice', draft: { name: '', host: '', port: '48899', localPort: '0', tcpPort: '48898' }, errors: {}, formError: null, busy: false, more: true, added: null },
      { type: 'editDevice', id: u.id, draft: { name: u.name, host: u.host, port: String(u.port), localPort: String(u.localPort), tcpPort: String(u.tcpPort) }, errors: {}, formError: null, busy: false, more: true, confirm: true },
      { type: 'group', draft: { id: null, name: '', members: [], gap: '150', effect: 1, addPick: '' }, saved: null, savedName: '', errors: {}, formError: null, busy: false, confirm: false, chasing: false },
    ];
    if (S.groups.length) {
      const g = S.groups[0];
      const draft = { id: g.id, name: g.name, members: g.members.map((m) => ({ device: m.device, offsetMs: String(m.offsetMs) })), gap: '150', effect: 1, addPick: '' };
      sheets.push({ type: 'group', draft, saved: JSON.stringify({ name: g.name, members: draft.members.map((m) => [m.device, m.offsetMs]) }), savedName: g.name, errors: {}, formError: null, busy: false, confirm: true, chasing: false });
    }
    for (const sh of sheets) check(`${name}/sheet ${sh.type}${sh.kind ? ` ${sh.kind}` : ''}${sh.draft?.id ? ' (existing)' : ''}`, renderMod.sheetHtml(sh));
  }
  assert.deepEqual(problems, []);
  // The audit's confirmed gap: the editor's delete button is named after what it deletes.
  core.setState(singleUnitState(maFixture({})));
  const ed = renderMod.sheetHtml({ type: 'editor', kind: 'scenes', draft: { id: 'party', name: 'Party', actions: [], days: [] } });
  assert.match(ed, /data-act="deleteEditor" aria-label="Delete Party"/);
  // The checker itself catches an icon-only control.
  assert.equal(unnamedControls(`<button data-act="x"><svg aria-hidden="true"><path/></svg></button><a href="#">${'<span class="sr">ok</span>'}</a>`).length, 1);
});

test('Liquid Glass a11y: controls meet 44x44, with small visuals growing their hit area instead', () => {
  const decls = bothDecls();
  const get = (sel, prop) => decls.filter((d) => innermostRule(d.ctx) === sel && d.prop === prop && d.ctx.length === 1).map((d) => d.value);
  const atLeast = (v, n) => { const m = /^(\d+)px$/.exec(v); return !!m && Number(m[1]) >= n; };
  for (const [sel, prop, n] of [['.btn', 'min-height', 44], ['.icon-btn', 'width', 44], ['.icon-btn', 'height', 44], ['.chip', 'min-height', 44], ['.switch', 'height', 44], ['.switch', 'width', 44],
    ['.slider', 'height', 44], ['.input', 'min-height', 44], ['.days button', 'min-width', 44], ['.days button', 'min-height', 44], ['.icon-pick button', 'width', 44], ['.icon-pick button', 'height', 44],
    ['.np-link', 'min-height', 44], ['.option', 'min-height', 44], ['.list > li', 'min-height', 56], ['.tabbar', 'height', 62], ['.stop-btn', 'width', 62], ['.stop-btn', 'height', 62]]) {
    const v = get(sel, prop);
    assert.ok(v.length && v.every((x) => atLeast(x, n)), `${sel} ${prop}: ${v}`);
  }
  // A 38px segment grows to 44 with an overlay: 38 + 3 + 3.
  assert.deepEqual(get('.segmented button', 'min-height'), ['38px']);
  assert.deepEqual(get('.segmented button::after', 'inset'), ['-3px 0']);
  // Smaller targets only for a fine pointer (mouse), never on touch.
  for (const d of decls.filter((x) => /^(min-height|width|height)$/.test(x.prop) && /^3\dpx$/.test(x.value) && /\.(chip|btn|icon-btn)\b/.test(innermostRule(x.ctx)))) {
    assert.equal(d.ctx[0], '@media (pointer: fine)', `${d.ctx.join(' > ')} shrinks a touch target`);
  }
  assert.ok(decls.some((d) => d.ctx.join() === '.days' && d.prop === 'flex-wrap' && d.value === 'wrap'), 'day buttons wrap rather than shrink');
  for (const f of jsFiles()) assert.doesNotMatch(read(f), /min-height:\s*3\dpx/, `${rel(f)} shrinks a target inline`);
});

test('Liquid Glass a11y: error toasts persist, confirmations stay at least 5 s, and Stop offers a way back', async () => {
  const { core } = await load();
  assert.equal(typeof core.toastPolicy, 'function');
  assert.deepEqual(core.toastPolicy(true), { role: 'alert', timeout: null, dismissible: true });
  const info = core.toastPolicy(false);
  assert.equal(info.role, 'status'); assert.equal(info.dismissible, false);
  assert.ok(info.timeout >= 5000, `confirmations last ${info.timeout} ms`);
  const html = read(path.join(PUBLIC, 'index.html'));
  assert.match(html, /<div class="toast lw" id="toast" role="status" aria-live="polite" hidden><span id="toastMsg"><\/span><button type="button" class="btn toast-act" id="toastAction" hidden><\/button><button type="button" class="icon-btn toast-x" id="toastClose" aria-label="Dismiss" hidden>/);
  const app = read(path.join(PUBLIC, 'app.js'));
  assert.match(app, /const errBefore = errorToastId\(\);[^\n]*\n\s*try \{ await fn\(el\.dataset, el\); clearErrorToast\(errBefore\); \}/, 'a successful action clears the earlier error');
  const src = read(path.join(PUBLIC, 'js', 'core.js'));
  for (const ev of ['pointerenter', 'focusin', 'pointerleave', 'focusout']) assert.match(src, new RegExp(`addEventListener\\('${ev}'`), `toast timer reacts to ${ev}`);
  // A toast with an action has no timer (it stays until used or dismissed) and shows the close button.
  assert.match(src, /armToast\(action \? null : pol\.timeout\)/);
  assert.match(src, /x\.hidden = !\(pol\.dismissible \|\| action\)/);
});

test('Liquid Glass Stop: one tap turns every light off and pauses music, and the toast can turn them back on', async () => {
  const { viewMods, renderMod } = await load();
  const L = viewMods['js/views/light.js'];
  assert.equal(typeof renderMod.actions.stopAll, 'function');
  const html = read(path.join(PUBLIC, 'index.html'));
  assert.match(html, /<button type="button" class="stop-btn" id="stopBtn" data-act="stopAll" aria-label="Stop: lights off and music paused">/);
  const st = singleUnitState(maFixture({}));
  st.devices[0].light = { ...st.devices[0].light, on: true, effect: 4 }; st.player.status = 'playing';
  let p = L.stopPlan(st);
  assert.deepEqual(p.stop, [['/api/light/power', { on: false }], ['/api/player/toggle', {}]]);
  assert.deepEqual(p.back, [['/api/light/power', { on: true }], ['/api/light/effect', { n: 4 }], ['/api/player/toggle', {}]]);
  assert.equal(p.msg, 'Lights off and music paused.');
  st.devices[0].light.on = false; st.player.status = 'paused';
  p = L.stopPlan(st);
  assert.deepEqual(p.stop, [['/api/light/power', { on: false }]], 'still sends off: the device does not report its state');
  assert.deepEqual(p.back, [], 'nothing to restore, no Turn back on');
  const m = multiUnitState();
  m.devices[1].light = { ...m.devices[1].light, on: true, effect: 2 };
  p = L.stopPlan(m);
  assert.deepEqual(p.stop, [['/api/actions', { actions: [{ type: 'power', on: false, device: '*' }] }]], 'all devices, whatever the target');
  assert.deepEqual(p.back, [['/api/actions', { actions: [{ type: 'power', on: true, device: 'roof' }, { type: 'effect', n: 2, device: 'roof' }] }]], 'only what was on comes back');
  assert.match(read(path.join(PUBLIC, 'js', 'views', 'light.js')), /label: 'Turn back on'/);
});

test('Liquid Glass a11y: Reduce Motion follows the app switch (default: the device), and covers the panel and toast', () => {
  const lw = cssDecls(read(LW_FILE));
  const rm = lw.filter((d) => innermostRule(d.ctx).startsWith('[data-motion="reduce"]'));
  assert.ok(rm.some((d) => d.prop === 'animation' && d.value === 'none') && rm.some((d) => d.prop === 'transition' && d.value === 'none'));
  assert.ok(lw.some((d) => d.ctx[0] === '@media (prefers-reduced-motion: reduce)' && /:root:not\(\[data-motion\]\)/.test(d.ctx[1])), 'without the helper, the device setting still applies');
  const ui = read(path.join(PUBLIC, 'lightwright-ui.js'));
  assert.match(ui, /root\.dataset\.motion = motion === "auto" \? \(still\.matches \? "reduce" : "full"\) : motion/);
  // Every animated element is inside .lw, where the rule applies.
  const html = read(path.join(PUBLIC, 'index.html'));
  for (const id of ['sheet', 'toast']) assert.match(html, new RegExp(`class="[^"]*\\blw\\b[^"]*" id="${id}"`), `#${id} is .lw`);
  assert.match(html, /<div class="app lw">/);
  const app = cssDecls(read(CSS_FILE));
  assert.ok(app.some((d) => d.ctx.join() === '[data-motion="reduce"] .spinner, [data-motion="reduce"] .ma-dot.busy' && d.prop === 'border-top-color'), 'a stopped spinner shows a full ring');
  assert.ok(app.some((d) => innermostRule(d.ctx).includes('[data-motion="reduce"] .effect:active') && d.prop === 'transform' && d.value === 'none'));
});

test('Liquid Glass a11y: connection status is a word and an icon; the panel is modal except beside the page', () => {
  const html = read(path.join(PUBLIC, 'index.html'));
  assert.match(html, /<span class="status status-error" id="conn" role="status" hidden><\/span>/);
  const app = read(path.join(PUBLIC, 'app.js'));
  assert.match(app, /c\.hidden = on;/);
  assert.match(app, /\$\{icon\('offline'\)\}<span>Reconnecting<\/span>/);
  const render = read(path.join(PUBLIC, 'js', 'render.js'));
  assert.match(render, /const modal = !!s && !panelBeside\(\);/);
  assert.match(render, /app\.inert = modal;/, 'the page behind a modal panel is inert');
  assert.match(render, /\$\('#sheetBackdrop'\)\.hidden = !modal;/);
  assert.match(render, /if \(ev\.key !== 'Tab' \|\| !ui\.sheet \|\| panelBeside\(\)\) return;/, 'no focus trap beside the page');
  assert.match(render, /if \(back\?\.isConnected\) back\.focus/, 'closing returns focus to the opener');
  assert.match(render, /class="icon-btn panel-x" data-act="closeSheet" aria-label="Close"/, 'every panel has a Close button');
});

test('Liquid Glass Settings: Theme, Glass and Reduce motion, as labelled radio groups that only accept known values', async () => {
  const { core, renderMod, viewMods } = await load();
  core.setState(singleUnitState(maFixture({})));
  globalThis.location.hash = '#settings';
  const { LW, set } = lwStub({ theme: 'day', glass: 'solid', motion: 'reduce' });
  const prev = globalThis.LW; globalThis.LW = LW;
  try {
    const h = renderMod.viewHtml('settings');
    assert.ok(h.indexOf('<h2>Appearance</h2>') > 0);
    for (const [name, label, on, values] of [['theme', 'Theme', 'day', ['auto', 'day', 'night']], ['glass', 'Glass', 'solid', ['clear', 'solid']], ['motion', 'Reduce motion', 'reduce', ['auto', 'reduce', 'full']]]) {
      assert.match(h, new RegExp(`<p class="subhead semibold" id="look-${name}">${label}</p>`));
      assert.match(h, new RegExp(`role="radiogroup" aria-labelledby="look-${name}" data-rove`));
      assert.equal(count(h, new RegExp(`data-look="${name}"`, 'g')), values.length);
      assert.match(h, new RegExp(`aria-checked="true" tabindex="0" data-act="look" data-look="${name}" data-value="${on}"`));
      assert.equal(count(h, new RegExp(`tabindex="0" data-act="look" data-look="${name}"`, 'g')), 1, 'one tab stop per group');
    }
    assert.equal(viewMods['js/views/settings.js'].LOOKS.length, 3);
    // The action needs a DOM to re-render; the value check comes first, so junk never reaches LW.set.
    for (const junk of [{ look: 'theme', value: 'neon' }, { look: '__proto__', value: 'x' }, { look: 'glass', value: 'night' }]) renderMod.actions.look(junk);
    assert.deepEqual(set, []);
  } finally { globalThis.LW = prev; }
});

// Phase 4: icons.
const EMOJI_RE = /\p{Extended_Pictographic}|⏻/u;
test('HIG icons: scene glyphs exist, and old emoji icons (seeds, packs, examples) map to them', async () => {
  const icons = await importPub('js/icons.js');
  assert.ok(icons.SCENE_ICONS.length >= 10 && icons.SCENE_ICONS.length <= 15, `${icons.SCENE_ICONS.length} scene icons`);
  for (const [n, label] of icons.SCENE_ICONS) {
    assert.ok(icons.I[n], `icons.js has a ${n} glyph`);
    assert.ok(label && !EMOJI_RE.test(label), `${n} has a text name`);
    assert.equal(icons.sceneIcon(n), n, 'a glyph name stays as it is');
  }
  for (const n of ['sparkle', 'tree', 'star', 'snowflake', 'moon', 'sun', 'party', 'music', 'bell', 'gift', 'heart', 'home']) assert.ok(icons.SCENE_ICONS.some(([x]) => x === n), `required glyph ${n}`);
  // Every emoji that ships in seeds and example packs, and the old editor default.
  const shipped = new Set([...defaults().scenes.map((s) => s.icon), '✨']);
  for (const f of walk(path.resolve(PUBLIC, '..', 'examples')).filter((x) => x.endsWith('.json'))) for (const m of read(f).matchAll(/"icon":\s*"([^"]*)"/g)) shipped.add(m[1]);
  for (const e of shipped) assert.ok(e === '✨' || icons.sceneIcon(e) !== 'sparkle', `shipped icon ${e} maps to a specific glyph (got ${icons.sceneIcon(e)})`);
  assert.equal(icons.sceneIcon('🎉'), 'party');
  assert.equal(icons.sceneIcon('🌙'), 'moon');
  assert.equal(icons.sceneIcon('⏻'), 'power');
  assert.equal(icons.sceneIcon('❄️'), 'snowflake', 'variation selectors are ignored');
  assert.equal(icons.sceneIcon('🎄'), 'tree');
  assert.equal(icons.sceneIcon('💀'), 'ghost');
  for (const junk of ['🦄', '', '   ', null, undefined, 42, {}, '<img src=x onerror=alert(1)>', 'constructor', '__proto__']) assert.equal(icons.sceneIcon(junk), 'sparkle', `${String(junk)} falls back`);
});

test('HIG icons: no emoji as interface icons; scenes render glyphs and the editor has an icon picker', async () => {
  const { core, renderMod } = await load();
  const st = singleUnitState(maFixture({}));
  st.scenes = [...st.scenes, { id: 'old', name: 'Old', icon: '🦄', actions: [] }, { id: 'new', name: 'New', icon: 'tree', actions: [] }];
  core.setState(st);
  for (const route of ['home', 'routines']) {
    const html = renderMod.viewHtml(route);
    assert.doesNotMatch(html, EMOJI_RE, `${route} renders an emoji`);
    assert.ok(count(html, /<svg[^>]*aria-hidden="true"/g) >= st.scenes.length, `${route}: decorative glyphs are hidden`);
  }
  const sheet = (draft) => renderMod.sheetHtml({ type: 'editor', kind: 'scenes', draft: { actions: [], days: [], ...draft } });
  const ed = sheet({ id: 'party', name: 'Party', icon: '🎉' });
  assert.doesNotMatch(ed, EMOJI_RE);
  assert.match(ed, /role="radiogroup" aria-labelledby="iconPickLabel" data-rove/);
  assert.equal(count(ed, /role="radio"/g), 15);
  assert.equal(count(ed, /aria-checked="true"/g), 1);
  assert.match(ed, /aria-checked="true" tabindex="0" aria-label="Party" data-act="pickIcon" data-icon="party"/, 'the old emoji shows as its glyph');
  assert.equal(count(ed, /tabindex="0"/g), 1, 'one tab stop in the group');
  assert.doesNotMatch(sheet({ name: 'x' }), /aria-checked="true"[^>]*data-icon="(?!sparkle)/, 'no icon means sparkle');
  assert.doesNotMatch(renderMod.sheetHtml({ type: 'editor', kind: 'schedules', draft: { name: 'x', time: '07:00', days: [], actions: [] } }), /radiogroup/, 'schedules have no icon');
  for (const f of ['js/views/home.js', 'js/views/routines.js']) assert.doesNotMatch(read(path.join(PUBLIC, f)), EMOJI_RE, `${f} has an emoji literal`);
});

test('HIG icons: picking an icon updates the draft with a glyph name, and openEditor migrates the emoji', async () => {
  const { core, renderMod } = await load();
  core.setState(singleUnitState(maFixture({})));
  const src = read(path.join(PUBLIC, 'js', 'views', 'routines.js'));
  assert.match(src, /if \(kind === 'scenes'\) draft\.icon = sceneIcon\(draft\.icon\);/);
  assert.equal(typeof renderMod.actions.pickIcon, 'function');
  // pickIcon re-renders the sheet, which needs a DOM; check the draft change with renderSheet's DOM calls stubbed out.
  const el = { innerHTML: '', hidden: false, querySelector: () => null, setAttribute() {}, removeAttribute() {}, contains: () => false };
  const prevDoc = globalThis.document; const prevCss = globalThis.CSS;
  stubGlobal('document', { querySelector: (s) => (s === '.app' ? {} : el), activeElement: null });
  stubGlobal('CSS', { escape: (x) => x });
  try {
    core.ui.sheet = { type: 'editor', kind: 'scenes', draft: { name: 'x', icon: 'sparkle', actions: [], days: [] } };
    renderMod.actions.pickIcon({ icon: 'gift' });
    assert.equal(core.ui.sheet.draft.icon, 'gift');
    renderMod.actions.pickIcon({ icon: '<b>' });
    assert.equal(core.ui.sheet.draft.icon, 'sparkle', 'only known glyphs are stored');
  } finally { core.ui.sheet = null; stubGlobal('document', prevDoc); stubGlobal('CSS', prevCss); }
});

test('HIG icons: an opaque 180px apple-touch-icon, and opaque 192/512 icons', () => {
  const html = read(path.join(PUBLIC, 'index.html'));
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\/icons\/apple-touch-icon.png">/);
  const png = (f) => { const b = fs.readFileSync(path.join(PUBLIC, 'icons', f)); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colorType: b[25] }; };
  assert.deepEqual(png('apple-touch-icon.png'), { w: 180, h: 180, colorType: 2 }, 'RGB, no alpha channel');
  assert.equal(png('icon-192.png').colorType, 2);
  assert.equal(png('icon-512.png').colorType, 2);
  assert.match(read(path.join(PUBLIC, 'manifest.webmanifest')), /"purpose": "maskable"/, 'the maskable icon stays');
});

// ---------------------------------------------------------------------------------------------
// About page and the Settings clock (version, update check, Update button). State is set through the about.js test
// hooks; the views must never print undefined/NaN, must escape GitHub data, and must only offer Update when the host
// helper is installed.
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const aboutInfo = (over = {}) => ({
  version: '0.1.0', commit: SHA_A, builtAt: '2026-12-10T08:00:00.000Z', repo: 'mtaylor45/lumitunes', branch: 'main',
  repoUrl: 'https://github.com/mtaylor45/lumitunes', checkEnabled: true,
  server: { time: '2026-12-11T06:22:21.000Z', localTime: '2026-12-11T01:22:21', timeZone: 'America/New_York', utcOffset: '-05:00' },
  updater: { installed: true, request: null, status: null }, ...over,
});
const aboutCheck = (over = {}) => ({
  enabled: true, checkedAt: '2026-12-11T06:20:00.000Z', current: SHA_A, branch: 'main', repo: 'mtaylor45/lumitunes', status: 'ahead', behindBy: 7, updateAvailable: true,
  latest: { sha: SHA_B, message: 'Latest', date: '2026-12-10T12:00:00.000Z' },
  commits: Array.from({ length: 7 }, (_, i) => ({ sha: SHA_B, message: i === 0 ? 'Fix <img src=x onerror=alert(1)>' : `Change ${i}`, date: '2026-12-10T12:00:00.000Z' })), ...over,
});

async function aboutEnv() {
  const { core, renderMod, viewMods } = await load();
  const about = viewMods['js/views/about.js'];
  assert.ok(about && !about.loadError, `views/about.js: ${about?.loadError?.message}`);
  core.setState(singleUnitState(maFixture({})));
  globalThis.location.hash = '#about';
  const html = (over) => { about._resetAbout(over); return renderMod.viewHtml('about'); };
  return { core, renderMod, about, html };
}
const clean = (html, what) => assert.doesNotMatch(html, /undefined|\[object Object\]|NaN/, `${what}: unrendered value`);

test('About: version, build link and server time; update available lists 5 changes, escaped, with the Update button', async () => {
  const { about, html } = await aboutEnv();
  about._takeClock(aboutInfo().server);
  const h = html({ info: aboutInfo(), check: aboutCheck() });
  clean(h, 'update available');
  assert.match(h, /0\.1\.0/);
  assert.match(h, /href="https:\/\/github\.com\/mtaylor45\/lumitunes\/commit\/a{40}"/);
  assert.match(h, /<code>aaaaaaa<\/code>/);
  assert.match(h, /data-live="clock"/);
  assert.match(h, /America\/New_York/);
  assert.match(h, /7 updates are available/);
  assert.equal((h.match(/<li>/g) ?? []).length, 5, 'the five newest changes');
  assert.match(h, /…and 2 more/);
  assert.match(h, /Fix &lt;img src=x onerror=alert\(1\)&gt;/, 'commit messages are escaped');
  assert.doesNotMatch(h, /<img src=x/);
  assert.equal((h.match(/data-act="confirmUpdate"/g) ?? []).length, 1);
  assert.match(h, /data-act="checkUpdates"/);
});

test('About: without the host helper there is no Update button, only the install command', async () => {
  const { html } = await aboutEnv();
  const h = html({ info: aboutInfo({ updater: { installed: false, request: null, status: null } }), check: aboutCheck() });
  clean(h, 'no helper');
  assert.doesNotMatch(h, /data-act="confirmUpdate"/);
  assert.match(h, /sudo scripts\/install-updater\.sh/);
  assert.match(h, /scripts\/update\.sh/);
});

test('About: up to date, newer than main, unknown build, check off, check error, loading', async () => {
  const { html } = await aboutEnv();
  const up = html({ info: aboutInfo(), check: aboutCheck({ status: 'identical', behindBy: 0, updateAvailable: false, commits: [] }) });
  clean(up, 'up to date');
  assert.match(up, /Lumitunes is up to date/);
  assert.doesNotMatch(up, /data-act="confirmUpdate"/);
  assert.match(html({ info: aboutInfo(), check: aboutCheck({ status: 'behind', behindBy: 0, updateAvailable: false, commits: [] }) }), /newer than main/);
  const unknown = html({ info: aboutInfo({ commit: null, builtAt: null }), check: aboutCheck({ status: 'unknown', behindBy: null, updateAvailable: null, commits: [], current: null }) });
  clean(unknown, 'unknown build');
  assert.match(unknown, /Can't tell if an update is available/);
  assert.match(unknown, /Unknown/);
  assert.match(unknown, /data-act="confirmUpdate"/, 'an unknown build can still be updated through the helper');
  assert.match(html({ info: aboutInfo({ checkEnabled: false }) }), /LUMITUNES_UPDATE_CHECK=off/);
  const err = html({ info: aboutInfo(), checkError: 'GitHub is limiting update checks from this network. Try again in an hour.' });
  assert.match(err, /role="alert"[^>]*>GitHub is limiting/);
  const loading = html({ info: null, loading: true });
  clean(loading, 'loading');
  assert.match(loading, /Loading…/);
  assert.match(html({ info: null, loadError: "Can't reach Lumitunes. Check your connection." }), /data-act="reloadAbout"/);
});

test('About: a running update shows progress and no buttons; a stuck request says what to check; a failed run shows its log', async () => {
  const { html } = await aboutEnv();
  const running = html({ info: aboutInfo({ updater: { installed: true, request: null, status: { state: 'running', step: 'build', message: 'Building the new image', startedAt: new Date().toISOString(), log: [] } } }), check: aboutCheck() });
  clean(running, 'running');
  assert.match(running, /Building the new image/);
  assert.match(running, /reloads by itself/);
  assert.doesNotMatch(running, /data-act="(confirmUpdate|checkUpdates)"/);
  const stuck = html({ info: aboutInfo({ updater: { installed: true, request: { requestedAt: '2026-12-11T06:00:00.000Z', stuck: true }, status: { state: 'running', step: 'start', message: 'Waiting', startedAt: new Date().toISOString(), log: [] } } }) });
  assert.match(stuck, /systemctl status lumitunes-update\.path/);
  const failed = html({ info: aboutInfo({ updater: { installed: true, request: null, status: { state: 'failed', step: 'build', message: 'The image build failed. <b>x</b>', finishedAt: '2026-12-11T06:10:00.000Z', log: ['ERROR: <script>'] } } }), check: aboutCheck() });
  clean(failed, 'failed');
  assert.match(failed, /The last update failed/);
  assert.match(failed, /The image build failed\. &lt;b&gt;x&lt;\/b&gt;/);
  assert.match(failed, /ERROR: &lt;script&gt;/);
  assert.match(failed, /data-act="confirmUpdate"/, 'retry is possible after a failure');
});

test('About: the confirm sheet names the change count and warns about the restart', async () => {
  const { renderMod, about } = await aboutEnv();
  about._resetAbout({ info: aboutInfo(), check: aboutCheck() });
  const sh = renderMod.sheetHtml({ type: 'confirmUpdate' });
  clean(sh, 'sheet');
  assert.match(sh, /<h3>Update Lumitunes\?<\/h3>/);
  assert.match(sh, /7 new changes/);
  assert.match(sh, /stop for a few seconds/);
  assert.match(sh, /data-act="startUpdate"/);
  assert.match(sh, /data-act="closeSheet"/);
  about._resetAbout({ info: aboutInfo(), check: aboutCheck({ status: 'unknown', updateAvailable: null, behindBy: null, commits: [] }) });
  assert.match(renderMod.sheetHtml({ type: 'confirmUpdate' }), /the latest version/);
});

test('Settings: a Clock card with the server zone, a UTC warning, and an About row instead of the old About card', async () => {
  const { about, renderMod } = await aboutEnv();
  globalThis.location.hash = '#settings';
  about._takeClock(aboutInfo().server);
  const h = renderMod.viewHtml('settings');
  clean(h, 'settings');
  assert.match(h, /<h2>Clock<\/h2>/);
  assert.match(h, /Schedules run on this clock/);
  assert.match(h, /<b>America\/New_York<\/b> \(UTC−05:00\)/);
  assert.match(h, /data-live="clock">\d\d:\d\d:\d\d</);
  assert.doesNotMatch(h, /server is on UTC/);
  assert.match(h, /href="#about"/);
  assert.equal((h.match(/Protocol notes/g) ?? []).length, 0, 'the About card moved to the About page');
  about._takeClock({ time: '2026-12-11T06:22:21.000Z', localTime: '2026-12-11T06:22:21', timeZone: 'Etc/UTC', utcOffset: '+00:00' });
  assert.match(renderMod.viewHtml('settings'), /server is on UTC/);
});

test('About: serverClock shows the server wall time from its offset, not the phone zone', async () => {
  const { about } = await aboutEnv();
  about._takeClock({ time: new Date(Date.now()).toISOString(), localTime: '', timeZone: 'Asia/Kolkata', utcOffset: '+05:30' });
  const now = Date.parse('2026-12-11T06:22:21Z');
  // skew is ~0, so the server clock is UTC + 5:30 at `now`.
  assert.match(about.serverClock(now), /^11:52:2[0-2]$/);
  about._takeClock({ time: new Date(Date.now()).toISOString(), localTime: '', timeZone: 'America/New_York', utcOffset: '-05:00' });
  assert.match(about.serverClock(now), /^01:22:2[0-2]$/);
});

test('Nav: four tabs on phones; Settings and About at the foot of the sidebar; the gear is marked under Settings', async () => {
  const { renderMod } = await load();
  const el = { '#nav': { innerHTML: '' }, '#side': { innerHTML: '' }, '#gear': { cur: null, setAttribute(k, v) { this.cur = v; }, removeAttribute() { this.cur = null; } } };
  stubGlobal('document', { querySelector: (s) => el[s] ?? null });
  try {
    globalThis.location.hash = '#about';
    renderMod.renderNav();
    const tabs = el['#nav'].innerHTML;
    assert.deepEqual([...tabs.matchAll(/href="#(\w+)"/g)].map((m) => m[1]), ['home', 'light', 'music', 'routines'], 'Lightwright: 3-5 tabs');
    assert.doesNotMatch(tabs, /aria-current/);
    const side = el['#side'].innerHTML;
    assert.match(side, /<div class="side-foot"><a href="#settings" class="sub-current"><svg[^]*?<span>Settings<\/span><\/a><a href="#about" aria-current="page">/);
    assert.equal(el['#gear'].cur, 'page', 'the gear stays marked on About');
    globalThis.location.hash = '#music';
    renderMod.renderNav();
    assert.match(el['#nav'].innerHTML, /<a href="#music" aria-current="page">/);
    assert.equal(el['#gear'].cur, null);
    globalThis.location.hash = '#settings';
    renderMod.renderNav();
    assert.match(el['#side'].innerHTML, /<a href="#settings" aria-current="page">/);
    assert.equal(el['#gear'].cur, 'page');
    // Every route a page links to has a view; no element id equals a route name (a #hash would jump to it).
    const html = read(path.join(PUBLIC, 'index.html'));
    for (const r of [...ROUTES, 'about']) assert.doesNotMatch(html, new RegExp(`id="${r}"`), `an element has the id ${r}`);
    assert.match(html, /<a class="icon-btn gear" id="gear" href="#settings" aria-label="Settings">/);
  } finally { delete globalThis.document; }
});

test('Icons: one Phosphor sprite with a symbol for every icon name, credited, and icon() points into it', async () => {
  const icons = await importPub('js/icons.js');
  const sprite = read(path.join(PUBLIC, 'icons', 'sprite.svg'));
  assert.match(sprite, /Phosphor Icons[^]*MIT/);
  const ids = new Set([...sprite.matchAll(/<symbol id="([^"]+)" viewBox="0 0 256 256">/g)].map((m) => m[1]));
  for (const n of Object.keys(icons.I)) assert.ok(ids.has(n), `sprite lacks ${n}`);
  assert.doesNotMatch(sprite, /stroke=|<script|href="http/, 'filled shapes only, nothing executable or remote');
  assert.equal(icons.icon('play'), '<svg class="i" aria-hidden="true"><use href="/icons/sprite.svg#play"/></svg>');
  assert.equal(icons.icon('nope'), '');
  assert.equal(icons.icon('__proto__'), '');
  for (const f of jsFiles()) assert.doesNotMatch(read(f), /viewBox="0 0 24 24"/, `${rel(f)} still draws an old inline icon`);
});
