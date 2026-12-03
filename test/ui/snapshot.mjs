#!/usr/bin/env node
// Manual UI DOM-comparison tool (NOT part of `npm test`; needs Playwright + Chromium).
//
//   node test/ui/snapshot.mjs snap <ref|WORKTREE> <outDir> [--viewports 360x780,1280x800]
//   node test/ui/snapshot.mjs compare <dirA> <dirB>
//   node test/ui/snapshot.mjs check <ref|WORKTREE>          # snap to a temp dir, compare with test/ui/baseline
//   node test/ui/snapshot.mjs baseline                      # regenerate test/ui/baseline from the base ref
//
// `ref` is any git ref (its src/, public/ and docs/ are exported with `git archive` into a temp dir) or
// WORKTREE for the working tree. The simulator always comes from BASE_REF so that every run talks to
// the same device model. Each run starts the simulator and the server on ephemeral ports with a fresh
// data dir holding one v0.1-shaped LiteTunes unit, drives the UI with Playwright and writes
//   <outDir>/snapshot.json   normalised innerHTML of #nav .topbar #view #mini #sheet per state
//   <outDir>/<viewport>/<state>.png
// Compare mode allows exactly two differences, both in Settings: the "Add another LiteTunes" button (design S02 section 5)
// and the Music Assistant card, the element carrying data-card="ma" (design S03 section 7). S04 adds a guard: the
// Music tab (and everything else) must carry no Music Assistant markup (data-ma, maSource/maTab actions, masearch, provider badges)
// while Music Assistant is off; the Settings card is the only exception (it has data-card, not data-ma).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const BASE_REF = '274faff';
const BASELINE_DIR = path.join(HERE, 'baseline');
const DEFAULT_VIEWPORTS = ['360x780'];
const REGIONS = { nav: '#nav', topbar: '.topbar', view: '#view', mini: '#mini', sheet: '#sheet' };
const ALLOWED_TEXT = 'Add another LiteTunes';

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: REPO, stdio: ['ignore', 'pipe', 'inherit'], ...opts });

// ------------------------------------------------------------------ exporting a tree
function exportTree(ref, label) {
  if (ref === 'WORKTREE') return REPO;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lumitunes-ui-${label}-`));
  const tar = sh('git', ['archive', ref, 'src', 'public', 'sim', 'docs', 'package.json'], { maxBuffer: 1 << 28 });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  return dir;
}

// ------------------------------------------------------------------ normalisation
// Runs in the page: clone a region, blank volatile bits, return its HTML.
const PAGE_REGION = ({ sel }) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const c = el.cloneNode(true);
  c.querySelectorAll('.log').forEach((n) => { n.innerHTML = ''; });          // traffic log has timestamps
  c.querySelectorAll('[data-live]').forEach((n) => { if (n.tagName !== 'INPUT') n.textContent = ''; });
  const attrs = { hidden: el.hidden };
  return { html: c.innerHTML, hidden: attrs.hidden };
};

function normalise(html, ports) {
  let s = html;
  for (const [k, v] of Object.entries(ports)) s = s.split(String(v)).join(`<${k}>`);
  s = s.replace(/Off in [0-9hm ]+/g, 'Off in <T>');
  s = s.replace(/scanned [^<]*/g, 'scanned <T>'); // library scan time
  s = s.replace(/\s*\n\s*/g, ' ').replace(/>\s+</g, '><');
  return s;
}
const pretty = (s) => s.replace(/></g, '>\n<').split('\n');

// ------------------------------------------------------------------ snapshot
const STATES = [
  { id: 'home', route: 'home' },
  { id: 'light', route: 'light' },
  { id: 'music-library', route: 'music', tab: 'library' },
  { id: 'music-sources', route: 'music', tab: 'sources' },
  { id: 'music-radio', route: 'music', tab: 'radio' },
  { id: 'music-queue', route: 'music', tab: 'queue' },
  { id: 'routines', route: 'routines' },
  { id: 'settings', route: 'settings' },
  { id: 'sheet-timer', route: 'light', open: '[data-act="sheet"][data-sheet="timer"]' },
  { id: 'sheet-output', route: 'home', open: '#outputChip' },
  { id: 'sheet-effect', route: 'light', pre: '[data-act="toggleEditEffects"]', open: '[data-act="editEffect"]' },
  { id: 'sheet-editor-scene', route: 'routines', open: '[data-act="editScene"]:not([data-id])' },
  { id: 'sheet-editor-schedule', route: 'routines', open: '[data-act="editSchedule"]:not([data-id])' },
];

async function snap(ref, outDir, viewports) {
  const require = createRequire(import.meta.url);
  let chromium;
  try { ({ chromium } = require('playwright')); } catch (e) { throw new Error(`playwright is not installed (${e.message})`); }

  const tree = exportTree(ref, 'tree');
  const simTree = ref === BASE_REF ? tree : exportTree(BASE_REF, 'sim');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-ui-data-'));
  const dataDir = path.join(tmp, 'data'); const musicDir = path.join(tmp, 'music');
  fs.mkdirSync(dataDir); fs.mkdirSync(musicDir);

  const { startSimulator } = await import(pathToFileURL(path.join(simTree, 'sim', 'simulator.js')));
  const sim = await startSimulator({ udpPort: 0, tcpPort: 0, httpPort: 0, ssdp: false, host: '127.0.0.1' });
  fs.writeFileSync(path.join(dataDir, 'lumitunes.json'), JSON.stringify({
    device: { name: 'LiteTunes', host: '127.0.0.1', port: sim.udpPort, localPort: 0, tcpPort: sim.tcpPort },
    publicBaseUrl: 'http://lumitunes.invalid',
  }, null, 2));
  const { createServer } = await import(pathToFileURL(path.join(tree, 'src', 'server.js')));
  const app = await createServer({ port: 0, dataDir, musicDir });
  const ports = { UDP: sim.udpPort, TCP: sim.tcpPort, HTTP: app.port };
  const base = `http://127.0.0.1:${app.port}`;

  const browser = await chromium.launch();
  const result = { ref, tree: ref === 'WORKTREE' ? 'WORKTREE' : ref, viewports: {} };
  try {
    for (const vp of viewports) {
      const [w, h] = vp.split('x').map(Number);
      fs.mkdirSync(path.join(outDir, vp), { recursive: true });
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block', reducedMotion: 'reduce', colorScheme: 'dark' });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => { throw e; });
      const states = {};
      for (const st of STATES) {
        await page.goto(`${base}/#${st.route}`, { waitUntil: 'load' });
        await page.evaluate(() => localStorage.clear());
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => document.querySelector('#view')?.innerHTML.length > 50 && document.querySelector('#nav')?.children.length === 5, null, { timeout: 10000 });
        if (st.tab) { await page.click(`[data-act="tab"][data-tab="${st.tab}"]`); }
        if (st.pre) await page.click(st.pre);
        if (st.open) {
          await page.click(st.open);
          await page.waitForSelector('#sheet:not([hidden])', { timeout: 5000 });
        }
        await page.waitForTimeout(400); // settle: websocket state, fonts, transitions
        const snap = {};
        for (const [name, sel] of Object.entries(REGIONS)) {
          const r = await page.evaluate(PAGE_REGION, { sel });
          snap[name] = r && { hidden: r.hidden, html: pretty(normalise(r.html, ports)) };
        }
        states[st.id] = snap;
        await page.screenshot({ path: path.join(outDir, vp, `${st.id}.png`), animations: 'disabled' });
      }
      result.viewports[vp] = states;
      await ctx.close();
    }
  } finally {
    await browser.close();
    await app.close();
    await sim.close?.();
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const d of new Set([tree, simTree])) if (d !== REPO) fs.rmSync(d, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'snapshot.json'), JSON.stringify(result, null, 1) + '\n');
  return result;
}

// ------------------------------------------------------------------ compare
// Remove the one permitted addition (the button, plus a wrapper left empty by it) from the Settings view.
function stripAllowed(lines) {
  const s = lines.join('');
  const re = /<button\b(?:(?!<button\b)[^])*?Add another LiteTunes[^]*?<\/button>/;
  const hits = s.match(new RegExp(re.source, 'g'))?.length ?? 0;
  let out = s.replace(re, '');
  out = out.replace(/<(div|p)\b[^>]*><\/\1>/, (m) => (s.includes(m) ? m : '')); // wrapper emptied by the removal
  return { hits, lines: pretty(out) };
}

// Remove the one permitted S03 addition: the Music Assistant card (an element with data-card="ma", balanced
// against nested tags of the same name). Returns the number of cards removed and the remaining lines.
function stripMaCard(lines) {
  let s = lines.join('');
  const open = /<(\w+)\b[^>]*\bdata-card="ma"[^>]*>/;
  let hits = 0;
  for (let m = s.match(open); m; m = s.match(open)) {
    const tag = m[1]; const start = m.index;
    const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g');
    re.lastIndex = start; let depth = 0; let end = -1;
    for (let t = re.exec(s); t; t = re.exec(s)) {
      depth += t[1] ? -1 : 1;
      if (depth === 0) { end = re.lastIndex; break; }
    }
    if (end < 0) break;
    s = s.slice(0, start) + s.slice(end); hits++;
  }
  return { hits, lines: pretty(s) };
}

function diffLines(a, b) { // simple LCS-free diff: first/last mismatch window, enough for review
  const out = [];
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let ja = a.length, jb = b.length;
  while (ja > i && jb > i && a[ja - 1] === b[jb - 1]) { ja--; jb--; }
  if (i === ja && i === jb) return out;
  for (const l of a.slice(i, ja)) out.push(`- ${l}`);
  for (const l of b.slice(i, jb)) out.push(`+ ${l}`);
  return out;
}

export function compareSnapshots(A, B) {
  const problems = []; let allowed = 0; let allowedMa = 0;
  for (const vp of new Set([...Object.keys(A.viewports), ...Object.keys(B.viewports)])) {
    const sa = A.viewports[vp]; const sb = B.viewports[vp];
    if (!sa || !sb) { problems.push(`${vp}: viewport missing in one snapshot`); continue; }
    for (const id of new Set([...Object.keys(sa), ...Object.keys(sb)])) {
      if (!sa[id] || !sb[id]) { problems.push(`${vp}/${id}: state missing in one snapshot`); continue; }
      for (const region of Object.keys(REGIONS)) {
        const ra = sa[id][region]; const rb = sb[id][region];
        // S04: this run has Music Assistant off, so no Music Assistant markup (source toggle, MA tabs, provider badges) may appear anywhere.
        if (rb && /data-ma="|data-act="ma(?:Source|Tab|Kind|Item|Play)"|data-live="masearch"|prov-badge/.test((rb.lines ?? rb.html).join(''))) problems.push(`${vp}/${id}/${region}: Music Assistant markup with Music Assistant off`);
        if (JSON.stringify(ra) === JSON.stringify(rb)) continue;
        if (!ra || !rb) { problems.push(`${vp}/${id}/${region}: present in only one`); continue; }
        let lb = rb.lines ?? rb.html;
        let la = ra.html;
        if (id === 'settings' && region === 'view') {
          const s = stripAllowed(rb.html);
          if (s.hits === 1) { lb = s.lines; allowed++; }
          else if (s.hits > 1) problems.push(`${vp}/${id}/view: "${ALLOWED_TEXT}" appears ${s.hits} times, expected exactly once`);
        }
        if (id === 'settings' && region === 'view') {
          const m = stripMaCard(lb);
          if (m.hits === 1) { lb = m.lines; allowedMa++; }
          else if (m.hits > 1) problems.push(`${vp}/${id}/view: data-card="ma" appears ${m.hits} times, expected exactly once`);
        }
        const d = diffLines(la, lb);
        if (d.length || ra.hidden !== rb.hidden) problems.push(`${vp}/${id}/${region}${ra.hidden !== rb.hidden ? ` (hidden ${ra.hidden} -> ${rb.hidden})` : ''}\n${d.slice(0, 40).map((l) => '    ' + l).join('\n')}`);
      }
    }
  }
  return { problems, allowed, allowedMa };
}

function compareDirs(dirA, dirB) {
  const A = JSON.parse(fs.readFileSync(path.join(dirA, 'snapshot.json'), 'utf8'));
  const B = JSON.parse(fs.readFileSync(path.join(dirB, 'snapshot.json'), 'utf8'));
  const { problems, allowed, allowedMa } = compareSnapshots(A, B);
  // Screenshots are informational only: the permitted Settings button, fonts and animation may differ.
  const shots = [];
  for (const vp of Object.keys(A.viewports)) for (const id of Object.keys(A.viewports[vp])) {
    const f = (d) => { const p = path.join(d, vp, `${id}.png`); return fs.existsSync(p) ? crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex') : null; };
    if (f(dirA) !== f(dirB)) shots.push(`${vp}/${id}.png`);
  }
  console.log(`A: ${A.ref}   B: ${B.ref}`);
  console.log(`states compared: ${Object.values(A.viewports).reduce((n, v) => n + Object.keys(v).length, 0)}; permitted "${ALLOWED_TEXT}" additions seen: ${allowed}; permitted Music Assistant card additions seen: ${allowedMa}`);
  if (shots.length) console.log(`screenshots that differ byte-wise (informational): ${shots.join(', ')}`);
  if (problems.length) { console.log(`\nFAIL: ${problems.length} unexpected difference(s)\n${problems.join('\n')}`); return 1; }
  console.log('\nPASS: DOM identical' + (allowed || allowedMa ? ' apart from the permitted Settings additions (Add button, Music Assistant card)' : ''));
  return 0;
}

// ------------------------------------------------------------------ cli
async function main(argv) {
  const [cmd, ...rest] = argv;
  const vpIdx = rest.indexOf('--viewports');
  const viewports = vpIdx >= 0 ? rest.splice(vpIdx, 2)[1].split(',') : DEFAULT_VIEWPORTS;
  if (cmd === 'snap' && rest.length === 2) { await snap(rest[0], path.resolve(rest[1]), viewports); console.log(`wrote ${path.resolve(rest[1])}`); return 0; }
  if (cmd === 'compare' && rest.length === 2) return compareDirs(path.resolve(rest[0]), path.resolve(rest[1]));
  if (cmd === 'baseline') { fs.rmSync(BASELINE_DIR, { recursive: true, force: true }); await snap(BASE_REF, BASELINE_DIR, viewports); console.log(`wrote ${BASELINE_DIR}`); return 0; }
  if (cmd === 'check' && rest.length === 1) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lumitunes-ui-out-'));
    await snap(rest[0], out, viewports);
    console.log(`screenshots: ${out}`);
    return compareDirs(BASELINE_DIR, out);
  }
  console.error('usage: snap <ref|WORKTREE> <outDir> | compare <dirA> <dirB> | check <ref|WORKTREE> | baseline   [--viewports 360x780,1280x800]');
  return 2;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
