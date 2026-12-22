#!/usr/bin/env node
// Manual Liquid Glass / HIG audit (NOT part of `npm test`; needs Playwright + Chromium). See docs/LIQUID_GLASS.md.
//
//   node test/ui/hig-audit.mjs [outDir]          default outDir: docs/screenshots/hig
//
// Boots the simulator, the Music Assistant mock and the server from the working tree (two units, so the
// device switcher and groups render), then for every screen x viewport x appearance mode:
//   - writes <outDir>/<viewport>/<mode>/<state>.png
//   - measures every visible control with getBoundingClientRect and reports any under 44x44 CSS px
//   - checks the page has no horizontal overflow and that nothing hides the last row of the view
//   - with Reduce Transparency or Glass: Solid, no element has an active backdrop-filter; otherwise at most four do
//   - with Reduce Motion: after interacting, no animation is running and the tap/switch transitions are off
//   - runs axe-core (contrast, names, target size) when it can be resolved: from node_modules, or from the
//     directory in $AXE_DIR. It is never a dependency of the app.
// Modes: default (dark), day (the light theme), solid (Glass: Solid), contrast (prefers-contrast: more),
// transparency (prefers-reduced-transparency: reduce),
// large (root font at 53px, the iOS AX5 Body size; 390 only), forced (forced-colors: active; 390 only).
// Exit code 1 if any check fails. A JSON report is written to <outDir>/report.json.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { bootMa } from '../helpers/ma-env.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const require = createRequire(import.meta.url);
const OUT = path.resolve(process.argv[2] || path.join(REPO, 'docs', 'screenshots', 'hig'));

const VIEWPORTS = [{ id: '390x844', width: 390, height: 844 }, { id: '1024x1366', width: 1024, height: 1366 }, { id: '1440x900', width: 1440, height: 900 }];
const MODES = {
  default: {},
  day: { prefs: { 'lw-theme': 'day' } },
  solid: { prefs: { 'lw-glass': 'solid' }, noBlur: true },
  contrast: { features: [{ name: 'prefers-contrast', value: 'more' }] },
  transparency: { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }], noBlur: true },
  large: { large: true, only: '390x844' },
  forced: { features: [{ name: 'forced-colors', value: 'active' }], only: '390x844', noAxe: true },
};
// Screens. `ma` picks the music source before the state is shown; `open` opens a sheet; `pre` clicks first.
const STATES = [
  { id: 'home', route: 'home' },
  { id: 'light', route: 'light' },
  { id: 'timer', route: 'light', open: '[data-act="sheet"][data-sheet="timer"]' },
  { id: 'output', route: 'music', ma: false, open: '#outputChip' },
  { id: 'music-local', route: 'music', ma: false },
  { id: 'music-queue', route: 'music', ma: false, pre: '[data-act="tab"][data-tab="queue"]' },
  { id: 'music-ma', route: 'music', ma: true },
  { id: 'routines', route: 'routines' },
  { id: 'editor-scene', route: 'routines', open: '[data-act="editScene"][data-id]' },
  { id: 'editor-schedule', route: 'routines', open: '[data-act="editSchedule"]:not([data-id])' },
  { id: 'settings', route: 'settings' },
  { id: 'about', route: 'about' },
  { id: 'switcher', route: 'home', open: '#deviceName' },
];

function resolveAxe() {
  for (const base of [process.env.AXE_DIR, REPO].filter(Boolean)) {
    try { return require.resolve('axe-core/axe.min.js', { paths: [base] }); } catch { /* next */ }
  }
  return null;
}

// Runs in the page.
const MEASURE = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !el.closest('[hidden]'); };
  const sel = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=switch], [role=tab], [role=radio], [role=button]';
  const small = [];
  for (const el of document.querySelectorAll(sel)) {
    if (!vis(el)) continue;
    if (el.tagName === 'A' && el.closest('p, li.prose') && !el.matches('.btn, .chip')) continue; // inline text link (WCAG 2.5.8 inline exception)
    if (el.closest('.effect') && el !== el.closest('.effect')) continue; // decorative span inside an effect tile button
    const r = el.getBoundingClientRect();
    // The hit area is the box plus any ::before/::after overlay that extends it.
    let w = r.width; let h = r.height;
    for (const pseudo of ['::before', '::after']) {
      const b = getComputedStyle(el, pseudo);
      if (b.content === 'none' || b.position !== 'absolute') continue;
      const px = (v) => (v === 'auto' ? 0 : parseFloat(v) || 0);
      w = Math.max(w, r.width - px(b.left) - px(b.right)); h = Math.max(h, r.height - px(b.top) - px(b.bottom));
    }
    // 44px for touch; Lightwright allows 32px controls for a fine pointer (mouse or trackpad), never for touch.
    const min = matchMedia('(pointer: fine)').matches ? 31.5 : 43.5;
    if (w < min || h < min) small.push(`${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).trim().split(/\s+/).join('.') : ''}${el.dataset.act ? `[data-act=${el.dataset.act}]` : ''} "${(el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 30)}" ${Math.round(w)}x${Math.round(h)}`);
  }
  const overflowX = document.documentElement.scrollWidth - window.innerWidth;
  const wide = overflowX > 1 ? [...document.querySelectorAll('#view *, .toolbar *, #sheet *')].filter((el) => vis(el) && el.getBoundingClientRect().right > window.innerWidth + 1 && ![...el.children].some((c) => c.getBoundingClientRect().right > window.innerWidth + 1)).slice(0, 4).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).trim().replace(/\s+/g, '.')}`) : [];
  const blur = [...document.querySelectorAll('*')].filter((el) => { const cs = getComputedStyle(el); const f = cs.backdropFilter || cs.webkitBackdropFilter; return f && f !== 'none' && vis(el); }).map((el) => el.id || el.className);
  // Text that spills out of its box (intentional ellipsis and sideways-scrolling rows excepted).
  const spill = [...document.querySelectorAll('#view *, .toolbar *, #sheet *, #mini *')].filter((el) => {
    if (!vis(el) || el.clientWidth === 0 || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'inline' || cs.textOverflow === 'ellipsis' || /auto|scroll/.test(cs.overflowX) || el.closest('.ellipsis, select, .scroll-row')) return false;
    return el.scrollWidth > el.clientWidth + 1;
  }).slice(0, 4).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).trim().replace(/\s+/g, '.')} "${el.textContent.trim().slice(0, 24)}"`);
  return { small, overflowX, wide, blur, spill };
};

// Scroll to the bottom and check the last element of the view (or sheet) is not under the tab bar or mini player.
const COVERED = () => {
  const sheet = document.querySelector('#sheet:not([hidden])');
  const scroller = sheet || document.scrollingElement;
  scroller.scrollTop = scroller.scrollHeight;
  const root = sheet || document.querySelector('#view');
  const last = [...root.querySelectorAll('button, a, p, li, .card, .tile, .note, input, select')].filter((e) => e.getBoundingClientRect().height > 0).pop();
  if (!last) return null;
  const r = last.getBoundingClientRect();
  if (sheet) return r.bottom > window.innerHeight + 1 ? `sheet: last item ends at ${Math.round(r.bottom)} > ${window.innerHeight}` : null;
  // The floating bars over the content: the tab bar and Stop (phones) and the capsule (all sizes). The sidebar is beside it.
  const bars = ['#dock', '#nav', '#mini', '#stopBtn'].map((s) => document.querySelector(s)).filter((e) => e && !e.hidden && getComputedStyle(e).position === 'fixed').map((e) => e.getBoundingClientRect())
    .filter((b) => b.height > 0 && b.top > window.innerHeight / 2);
  const top = Math.min(window.innerHeight, ...bars.map((b) => b.top));
  return r.bottom > top + 1 ? `last item ends at ${Math.round(r.bottom)}, under a bar at ${Math.round(top)}` : null;
};

const MOTION = () => {
  const running = document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || a.transitionProperty || 'animation');
  const dur = (sel, pseudo) => { const el = document.querySelector(sel); return el ? getComputedStyle(el, pseudo).transitionDuration : '0s'; };
  const transitions = { effect: dur('.effect'), switch: dur('.switch span'), knob: dur('.switch span', '::after'), button: dur('.btn') };
  return { running, transitions };
};

async function main() {
  const { chromium } = require('playwright');
  const cleanups = [];
  const t = { after: (fn) => cleanups.push(fn) };
  const env = await bootMa(t, { ma: 'connect', library: 3, extraUnits: [{ id: 'roof', name: 'Roof' }] });
  const base = `http://127.0.0.1:${env.app.port}`;
  // Some content: a playing queue (mini player and Now Playing), a favourite effect, a schedule.
  const lib = await env.ok('GET', '/api/library');
  await env.ok('POST', '/api/player/queue', { library: true, ids: lib.map((x) => x.id) });
  await env.ok('PUT', '/api/devices/main/effects/3', { favorite: true });
  await env.ok('POST', '/api/schedules', { name: 'Evening', enabled: true, time: '17:30', days: [1, 2, 3, 4, 5], actions: [{ type: 'power', on: true }] });
  await env.ok('POST', '/api/devices/main/light/power', { on: true });

  const axePath = resolveAxe();
  const axeVersion = axePath ? JSON.parse(fs.readFileSync(path.join(path.dirname(axePath), 'package.json'), 'utf8')).version : null;
  const report = { axe: axePath ? `axe-core ${axeVersion}` : 'skipped: axe-core is not installed (set AXE_DIR to a folder with node_modules/axe-core)', results: [] };
  const browser = await chromium.launch();
  let failures = 0;
  try {
    for (const vp of VIEWPORTS) {
      for (const [mode, m] of Object.entries(MODES)) {
        if (m.only && m.only !== vp.id) continue;
        // The phone viewport is a touch screen (pointer: coarse), so the 44px rule applies there in full.
        const touch = vp.width < 900 ? { hasTouch: true, isMobile: true } : {};
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, serviceWorkers: 'block', reducedMotion: 'reduce', colorScheme: 'dark', ...touch });
        if (m.prefs) await ctx.addInitScript((p) => { try { for (const [k, v] of Object.entries(p)) localStorage.setItem(k, v); } catch { /* about:blank */ } }, m.prefs);
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, ...(m.features ?? [])] });
        const dir = path.join(OUT, vp.id, mode);
        fs.mkdirSync(dir, { recursive: true });
        for (const st of STATES) {
          if (st.ma !== undefined) await env.setSource(st.ma ? 'music-assistant' : 'lumitunes');
          if (st.ma) await env.playOnMa().catch(() => {});
          await page.goto('about:blank');
          await page.goto(`${base}/#${st.route}`, { waitUntil: 'load' });
          await page.waitForFunction(() => document.querySelector('#view')?.innerHTML.length > 50 && document.querySelector('#nav')?.children.length === 4, null, { timeout: 10000 });
          if (m.large) await page.addStyleTag({ content: 'html { font-size: 53px !important; }' }); // iOS AX5 Body size
          if (st.pre) await page.click(st.pre);
          if (st.open) { await page.click(st.open); await page.waitForSelector('#sheet:not([hidden])', { timeout: 5000 }); }
          await page.waitForTimeout(350);
          await page.screenshot({ path: path.join(dir, `${st.id}.png`), animations: 'disabled' });
          const r = { viewport: vp.id, mode, state: st.id, ...(await page.evaluate(MEASURE)) };
          r.covered = await page.evaluate(COVERED);
          if (mode === 'default' && st.id === 'light') { await page.hover('.effect'); await page.mouse.down(); r.motion = await page.evaluate(MOTION); await page.mouse.up(); }
          if (axePath && !m.noAxe) {
            await page.addScriptTag({ path: axePath });
            const ax = await page.evaluate(async () => {
              const res = await window.axe.run(document, { runOnly: { type: 'rule', values: ['color-contrast', 'button-name', 'link-name', 'label', 'aria-input-field-name', 'aria-toggle-field-name', 'target-size', 'image-alt', 'aria-command-name', 'aria-dialog-name', 'nested-interactive'] } });
              return res.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary?.split('\n').slice(1, 2).join(' ').trim()}`) }));
            });
            r.axe = ax;
          }
          r.errors = errors.splice(0);
          const probs = [
            ...r.small.map((s) => `target ${s}`),
            ...(r.overflowX > 1 ? [`horizontal overflow ${r.overflowX}px: ${r.wide.join(', ')}`] : []),
            ...r.spill.map((x) => `text spills out of its box: ${x}`),
            ...(r.covered ? [`covered: ${r.covered}`] : []),
            ...(m.noBlur && r.blur.length ? [`blur in ${mode} mode: ${r.blur.join(', ')}`] : []),
            ...(r.blur.length > 4 ? [`${r.blur.length} glass surfaces at once (Lightwright: at most 4): ${r.blur.join(', ')}`] : []),
            ...(r.motion && (r.motion.running.length || Object.values(r.motion.transitions).some((d) => d !== '0s')) ? [`motion: ${JSON.stringify(r.motion)}`] : []),
            ...(r.axe ?? []).flatMap((v) => v.nodes.map((n) => `axe ${v.id}: ${n}`)),
            ...r.errors.map((e) => `page error: ${e}`),
          ];
          r.problems = probs;
          failures += probs.length;
          report.results.push(r);
          console.log(`${probs.length ? 'FAIL' : 'ok  '} ${vp.id} ${mode.padEnd(12)} ${st.id}${probs.length ? '\n      ' + probs.join('\n      ') : ''}`);
        }
        await ctx.close();
      }
    }
    // Toasts, live: an error stays until dismissed (and its close button is 44px); a confirmation lasts at least 5 s.
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(`${base}/#home`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelector('#view')?.innerHTML.length > 50);
      const shown = () => page.evaluate(() => !document.querySelector('#toast').hidden);
      const probs = [];
      await page.evaluate(() => import('/js/core.js').then((m) => m.toast('Something failed', true)));
      await page.waitForTimeout(6500);
      if (!(await shown())) probs.push('error toast hid itself');
      const role = await page.evaluate(() => document.querySelector('#toast').getAttribute('role'));
      if (role !== 'alert') probs.push(`error toast role ${role}`);
      const box = await page.locator('#toastClose').boundingBox();
      if (!box || box.width < 44 || box.height < 44) probs.push(`close button ${box?.width}x${box?.height}`);
      await page.click('#toastClose');
      if (await shown()) probs.push('close button did not dismiss');
      await page.evaluate(() => import('/js/core.js').then((m) => m.toast('Saved')));
      await page.waitForTimeout(4600);
      if (!(await shown())) probs.push('confirmation gone before 5 s');
      await page.hover('#toast'); await page.waitForTimeout(1500);
      if (!(await shown())) probs.push('confirmation hid while hovered');
      await page.mouse.move(5, 5); await page.waitForTimeout(2200);
      if (await shown()) probs.push('confirmation did not hide after hover ended');
      // An error, then a successful action: the error goes.
      await page.evaluate(() => import('/js/core.js').then((m) => m.toast('Old error', true)));
      await page.click('[data-act="nextEffect"]'); await page.waitForTimeout(500);
      if (await shown()) probs.push('error survived a successful action');
      await page.close();
      failures += probs.length;
      report.toast = probs;
      console.log(`${probs.length ? 'FAIL' : 'ok  '} toast behaviour${probs.length ? '\n      ' + probs.join('\n      ') : ''}`);
    }
    // Stop, live: one tap turns every light off and pauses the music; Turn back on restores them.
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const probs = [];
      await env.ok('POST', '/api/devices/main/light/power', { on: true });
      await env.ok('POST', '/api/devices/main/light/effect', { n: 5 });
      await page.goto(`${base}/#light`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelector('#view')?.innerHTML.length > 50);
      const box = await page.locator('#stopBtn').boundingBox();
      if (!box || box.width < 44 || box.height < 44) probs.push(`Stop is ${box?.width}x${box?.height}`);
      await page.click('#stopBtn'); await page.waitForTimeout(600);
      const st = await env.ok('GET', '/api/state');
      if (st.devices.some((u) => u.light.on)) probs.push('a light stayed on after Stop');
      const msg = await page.textContent('#toastMsg');
      if (!/^Lights off/.test(msg)) probs.push(`toast says "${msg}"`);
      if (await page.locator('#toastAction').isHidden()) probs.push('no Turn back on');
      await page.click('#toastAction'); await page.waitForTimeout(600);
      const back = (await env.ok('GET', '/api/state')).devices.find((u) => u.id === 'main');
      if (!back.light.on || back.light.effect !== 5) probs.push(`Turn back on left main at ${JSON.stringify(back.light)}`);
      await page.close();
      failures += probs.length;
      report.stop = probs;
      console.log(`${probs.length ? 'FAIL' : 'ok  '} Stop and Turn back on${probs.length ? '\n      ' + probs.join('\n      ') : ''}`);
    }
  } finally {
    await browser.close();
    for (const fn of cleanups.reverse()) await fn();
  }
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1) + '\n');
  console.log(`\naxe: ${report.axe}\n${failures ? `FAIL: ${failures} problem(s)` : 'PASS'}; report: ${path.relative(REPO, path.join(OUT, 'report.json'))}`);
  return failures ? 1 : 0;
}
process.exit(await main());
