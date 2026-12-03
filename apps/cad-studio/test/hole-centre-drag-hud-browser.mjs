// Regression: dragging a hole's centre puck while "Edit Hole" is open must not make the HUD flicker.
// Before the fix every pointer move published new values (preview 'busy') and the worker answered a frame later ('ok'),
// so the HUD's status badge, Apply button (and, at a refused spot, the whole refusal notice: 166 <-> 367 px) flipped on
// every move. The HUD now keeps the last answered state through a held drag's brief busy (src/app/hudPreviewHold.ts).
// Box 60 x 60 x 20 with a Ø8 hole; its rim is clicked to show the c0+c1 puck, which is dragged with real pointer events
// (60 moves, 16 ms apart) at 1440 px (HUD in the dock) and 1000 px (floating HUD over the stage). An init-free sampler
// records the HUD each animation frame (present, element identity, display / visibility / opacity, height, status) and
// a MutationObserver records HUD insertions / removals.
// Run from apps/cad-studio:
//   HOLE_HUD_SOURCE_FROZEN=1 PW_DIR=/Users/user/.cache/barocss-playwright/node_modules/playwright \
//   CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node test/hole-centre-drag-hud-browser.mjs /absolute/artifacts
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const doc = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [
  { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60], id: 'n0' },
  { kind: 'extrude', sketch: 0, height: 20, id: 'n1', made: { command: 'box', values: { w: 60, d: 60, h: 20, x: 0, y: 0, z: 0 } } },
  { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [24, 40], radius: 4, id: 'n2' },
], outputs: { b2: { node: 2, side: 'solid' } }, nextId: 3 };

/** Page-side sampler (observation only). */
function sampler() {
  const log = window.__hudLog = { frames: [], muts: [], on: false };
  let seq = 0;
  const describe = () => {
    const el = document.querySelector('.hud[role="dialog"]');
    if (!el) return { present: false };
    if (!el.__hudId) el.__hudId = ++seq;
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    return { present: true, id: el.__hudId, parent: el.parentElement?.className?.slice(0, 40), visible: cs.display !== 'none' && cs.visibility === 'visible' && cs.opacity === '1',
      h: Math.round(r.height), status: el.querySelector('.status')?.textContent, applyDisabled: [...el.querySelectorAll('button')].find(b => b.textContent === 'Apply')?.disabled ?? null };
  };
  const tick = () => { if (log.on) log.frames.push({ t: performance.now(), ...describe() }); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  new MutationObserver(list => { if (!log.on) return; for (const m of list) for (const [kind, nodes] of [['removed', m.removedNodes], ['added', m.addedNodes]])
    for (const n of nodes) if (n.nodeType === 1 && (n.matches?.('.hud') || n.querySelector?.('.hud'))) log.muts.push({ t: performance.now(), kind });
  }).observe(document.documentElement, { childList: true, subtree: true });
}

const f = await createFlow({ name: 'hole-centre-drag-hud', envFrozen: 'HOLE_HUD_SOURCE_FROZEN', output: process.argv[2], qualification: 'HOLE_CENTRE_DRAG_HUD_STEADY',
  limits: ['Headless Chrome: DOM / style evidence per animation frame, not a display vsync or GPU compositor capture.'],
  initialFiles: ['apps/cad-studio/test/flow-helper.mjs', 'apps/cad-studio/src/ui/Hud.tsx', 'apps/cad-studio/src/ui/useHudPreviewHold.ts', 'apps/cad-studio/src/app/hudPreviewHold.ts'],
  requiredFrozen: ['apps/cad-studio/src/ui/Hud.tsx'] });

await f.run(async () => {
  for (const width of [1440, 1000]) {
    f.phase = `open ${width}`;
    await f.newPage();
    await f.page.setViewportSize({ width, height: 900 }); await f.page.waitForTimeout(300);
    await f.page.evaluate(sampler);
    const file = join(f.output, 'hole.bcad'); await writeFile(file, JSON.stringify(doc));
    await f.openFile(file, 3);
    await f.snapshot(`${width}-00-open`);
    // (A first click on the top face, then the hole's rim: the hole's centre puck and diameter arrow.)
    const at = p => f.page.evaluate(p => window.__studioScreenOf(p), p);
    const top = await at([30, 30, 20]); await f.page.mouse.click(top[0], top[1]); await f.page.waitForTimeout(400);
    const rim = await at([27, 43, 18]); await f.page.mouse.click(rim[0], rim[1]);
    await f.page.waitForSelector('g.gizmo-handle[data-handle="c0+c1"]', { state: 'attached', timeout: 15000 });
    const puck = await f.page.evaluate(() => { const r = document.querySelector('g.gizmo-handle[data-handle="c0+c1"] circle:nth-of-type(2)')?.getBoundingClientRect(); return r ? [r.left + r.width / 2, r.top + r.height / 2] : null; });
    assert.ok(puck, 'centre puck drawn');

    f.phase = `drag ${width}`;
    await f.page.mouse.move(puck[0], puck[1]); await f.page.mouse.down();
    // (The first move opens the edit; sampling starts once the HUD has its first answer.)
    await f.page.mouse.move(puck[0] + 0.4, puck[1] - 0.1);
    await f.page.waitForFunction(() => document.querySelector('.hud[role="dialog"] .status')?.textContent === 'preview', null, { timeout: 15000 });
    await f.page.evaluate(() => { window.__hudLog.frames = []; window.__hudLog.muts = []; window.__hudLog.on = true; });
    for (let i = 2; i <= 60; i++) { await f.page.mouse.move(puck[0] + i * 0.4, puck[1] - i * 0.12); await new Promise(r => setTimeout(r, 16)); }
    const during = await f.page.evaluate(() => { window.__hudLog.on = false; return window.__hudLog; });
    const centre = await f.page.evaluate(() => [...document.querySelectorAll('.hud input')].filter(i => /^Centre/.test(i.getAttribute('aria-label') ?? '')).map(i => Number(i.value)));
    await f.page.mouse.up();
    await f.page.waitForFunction(() => document.querySelector('.hud[role="dialog"] .status')?.textContent === 'preview', null, { timeout: 15000 });
    await f.snapshot(`${width}-01-after-drag`);
    await writeFile(join(f.output, `${width}-frames.json`), JSON.stringify(during, null, 1));

    const frames = during.frames, ids = new Set(frames.map(x => x.id)), statuses = new Set(frames.map(x => x.status)), heights = new Set(frames.map(x => x.h)), apply = new Set(frames.map(x => x.applyDisabled));
    const summary = { width, frames: frames.length, mutations: during.muts.length, parents: [...new Set(frames.map(x => x.parent))], ids: [...ids], statuses: [...statuses], heights: [...heights], applyDisabled: [...apply], allVisible: frames.every(x => x.present && x.visible), centre };
    f.report.observations.push(summary); await f.persist();
    console.log(JSON.stringify(summary));
    assert.ok(frames.length >= 30, 'sampled the drag');
    assert.notDeepEqual(centre, [24, 40], 'the drag moved the hole centre');
    assert.equal(summary.allVisible, true, 'the HUD stays mounted and visible on every frame');
    assert.equal(during.muts.length, 0, 'the HUD is never removed or re-inserted');
    assert.equal(ids.size, 1, 'one HUD element throughout (no remount)');
    assert.deepEqual([...statuses], ['preview'], 'the status badge does not flip to evaluating… on each move');
    assert.deepEqual([...apply], [false], 'Apply does not flip disabled / enabled on each move');
    assert.equal(heights.size, 1, 'the HUD keeps its height');
  }
});
