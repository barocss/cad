// Audit companion of hole-centre-drag-hud-browser.mjs: other viewport handle drags must not flicker the command HUD.
// Fixture apps/cad-studio/test/fixtures/drag-preview-timing.bcad (60 x 40 x 20 box made by Box, two R5 holes, two top-edge
// fillets R3). Each case selects something, drags one of its handles with real pointer events (60 moves, 16 ms apart) and
// samples the HUD each animation frame (element identity, status badge, Apply disabled, height) plus HUD insertions /
// removals. Cases: the Box width arrow (scalar handle with the bisect wall) and the fillet radius arrow (history fillet).
// Run from apps/cad-studio:
//   DRAG_HUD_SOURCE_FROZEN=1 PW_DIR=/Users/user/.cache/barocss-playwright/node_modules/playwright \
//   CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node test/drag-hud-steady-browser.mjs /absolute/artifacts
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const fixture = join(import.meta.dirname, 'fixtures', 'drag-preview-timing.bcad');

function sampler() {
  const log = window.__hudLog = { frames: [], muts: [], on: false };
  let seq = 0;
  const tick = () => {
    if (log.on) {
      const el = document.querySelector('.hud[role="dialog"]');
      if (el && !el.__sampleId) el.__sampleId = ++seq;
      log.frames.push(el ? { id: el.__sampleId, h: Math.round(el.getBoundingClientRect().height), status: el.querySelector('.status')?.textContent,
        title: el.getAttribute('aria-label'),
        applyDisabled: [...el.querySelectorAll('button')].find(b => b.textContent === 'Apply')?.disabled ?? null } : { id: null });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  new MutationObserver(list => { if (!log.on) return; for (const m of list) for (const [kind, nodes] of [['removed', m.removedNodes], ['added', m.addedNodes]])
    for (const n of nodes) if (n.nodeType === 1 && (n.matches?.('.hud') || n.querySelector?.('.hud'))) log.muts.push({ t: performance.now(), kind });
  }).observe(document.documentElement, { childList: true, subtree: true });
}

const cases = [
  { label: 'box-width-arrow', clicks: [[30, 20, 20]], handle: 'w', px: 1.2 },
  { label: 'fillet-radius-arrow', clicks: [[30, 0.9, 19.1]], handle: null, px: 0.25 },
];

const f = await createFlow({ name: 'drag-hud-steady', envFrozen: 'DRAG_HUD_SOURCE_FROZEN', output: process.argv[2], qualification: 'DRAG_HUD_STEADY',
  limits: ['Headless Chrome: DOM evidence per animation frame, not a display vsync.'],
  initialFiles: ['apps/cad-studio/test/flow-helper.mjs', 'apps/cad-studio/test/fixtures/drag-preview-timing.bcad', 'apps/cad-studio/src/ui/Hud.tsx', 'apps/cad-studio/src/state/heldPreview.ts'],
  requiredFrozen: ['apps/cad-studio/src/ui/Hud.tsx'] });
const sleep = ms => new Promise(r => setTimeout(r, ms));

await f.run(async () => {
  for (const c of cases.filter(c => !process.env.DRAG_HUD_CASE || c.label === process.env.DRAG_HUD_CASE)) {
    f.phase = `${c.label} open`;
    await f.newPage();
    await f.page.evaluate(sampler);
    await f.openFile(fixture, 5);
    await f.snapshot(`${c.label}-00-open`);
    for (const p of c.clicks) { const s = await f.page.evaluate(p => window.__studioScreenOf(p), p); await f.page.mouse.click(s[0], s[1]); await f.page.waitForTimeout(500); }
    const handles = await f.page.evaluate(() => [...document.querySelectorAll('g.gizmo-handle')].map(g => g.getAttribute('data-handle')));
    const id = c.handle ?? handles.find(h => !h.includes('+'));
    assert.ok(id && handles.includes(id), `${c.label}: handle drawn (${handles.join(', ')})`);
    const geom = await f.page.evaluate(id => {
      const g = document.querySelector(`g.gizmo-handle[data-handle="${id}"]`), poly = g.querySelector('polygon'), dot = g.querySelector('circle');
      const mid = e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
      return { head: mid(poly), root: mid(dot) };
    }, id);
    const len = Math.hypot(geom.head[0] - geom.root[0], geom.head[1] - geom.root[1]) || 1, u = [(geom.head[0] - geom.root[0]) / len, (geom.head[1] - geom.root[1]) / len];
    f.phase = `${c.label} drag`;
    await f.page.mouse.move(geom.head[0], geom.head[1]); await f.page.mouse.down();
    await f.page.mouse.move(geom.head[0] + u[0] * c.px, geom.head[1] + u[1] * c.px);
    await f.page.waitForFunction(() => document.querySelector('.hud[role="dialog"] .status')?.textContent === 'preview', null, { timeout: 20000 });
    await f.page.evaluate(() => { window.__hudLog.frames = []; window.__hudLog.muts = []; window.__hudLog.on = true; });
    for (let i = 2; i <= 60; i++) { await f.page.mouse.move(geom.head[0] + u[0] * c.px * i, geom.head[1] + u[1] * c.px * i); await sleep(16); }
    const log = await f.page.evaluate(() => { window.__hudLog.on = false; return window.__hudLog; });
    await f.page.mouse.up();
    await f.page.waitForFunction(() => document.querySelector('.hud[role="dialog"] .status')?.textContent === 'preview', null, { timeout: 20000 });
    await f.snapshot(`${c.label}-01-after`);
    const set = k => [...new Set(log.frames.map(x => x[k]))];
    let flips = 0; for (let i = 1; i < log.frames.length; i++) if (log.frames[i].status !== log.frames[i - 1].status) flips++;
    const summary = { label: c.label, handle: id, title: set('title'), frames: log.frames.length, mutations: log.muts.length, ids: set('id'), statuses: set('status'), statusFlips: flips, applyDisabled: set('applyDisabled'), heights: set('h') };
    f.report.observations.push(summary); await f.persist(); console.log(JSON.stringify(summary));
    await writeFile(join(f.output, `${c.label}-frames.json`), JSON.stringify(log, null, 1));
    await f.page.keyboard.press('Escape');
    assert.ok(log.frames.length >= 30, `${c.label}: sampled the drag`);
    assert.equal(log.muts.length, 0, `${c.label}: HUD never removed or re-inserted`);
    assert.equal(summary.ids.length, 1, `${c.label}: one HUD element`);
    assert.deepEqual(summary.statuses, ['preview'], `${c.label}: the badge does not flip on each move`);
    assert.deepEqual(summary.applyDisabled, [false], `${c.label}: Apply does not flip on each move`);
    assert.equal(summary.heights.length, 1, `${c.label}: the HUD keeps its height`);
  }
});
