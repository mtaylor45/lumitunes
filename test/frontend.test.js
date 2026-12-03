// Static, browser-free checks of the S02 front-end split (design section 5, phase F1/F2).
// Nothing here executes browser code: source files are read and scanned as text.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('sw.js uses cache lumitunes-v2', () => {
  assert.match(read(path.join(PUBLIC, 'sw.js')), /const\s+CACHE\s*=\s*['"]lumitunes-v2['"]/);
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
  assert.equal(tags.filter((t) => !/\btype=["']module["']/.test(t) && /\bsrc=/.test(t)).length, 0, 'no classic scripts');
});

test('app.js is a thin entry: no view code remains in it', () => {
  const app = read(path.join(PUBLIC, 'app.js'));
  assert.ok(importSpecs(app).length >= VIEWS.length, 'app.js should import the split modules');
  assert.ok(app.split('\n').length < 300, `app.js still has ${app.split('\n').length} lines`);
});
