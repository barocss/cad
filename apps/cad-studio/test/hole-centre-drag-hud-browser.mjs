// Regression: dragging a hole's centre puck while "Edit Hole" is open must not make the HUD or the viewport's refusal
// callout flicker. Before the fix every pointer move published new values (preview 'busy') and the worker answered a
// frame later ('ok' / 'error'), so the HUD's status badge, Apply button and refusal notice (166 <-> 367 px) and the
// viewport's "3D feature diagnostic" callout flipped / mounted and unmounted on every move. Both now present one shared
// held preview state through a held drag's brief busy (src/state/heldPreview.ts, src/app/hudPreviewHold.ts).
// Box 60 x 60 x 20 with a Ø8 hole; its rim is clicked to show the c0+c1 puck, which is dragged with real pointer events
// at 1440 px (HUD in the dock) and 1000 px (floating HUD over the stage):
//   drag A stays on the top face (answers 'ok'); drag B pulls the hole off the body (answers 'error') and keeps moving there.
// A sampler records the HUD and the callout each animation frame (present, element identity, visibility, height, status)
// and a MutationObserver records HUD / callout insertions and removals.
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
  const ident = el => { if (!el.__sampleId) el.__sampleId = ++seq; return el.__sampleId; };
  const describe = () => {
    const el = document.querySelector('.hud[role="dialog"]'), callout = document.querySelector('.error-diag-callout');
    const hud = el ? (() => { const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      return { present: true, id: ident(el), parent: el.parentElement?.className?.slice(0, 40), visible: cs.display !== 'none' && cs.visibility === 'visible' && cs.opacity === '1',
        h: Math.round(r.height), status: el.querySelector('.status')?.textContent, applyDisabled: [...el.querySelectorAll('button')].find(b => b.textContent === 'Apply')?.disabled ?? null }; })() : { present: false };
    return { ...hud, callout: callout ? ident(callout) : null };
  };
  const tick = () => { if (log.on) log.frames.push({ t: performance.now(), ...describe() }); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  new MutationObserver(list => { if (!log.on) return; for (const m of list) for (const [kind, nodes] of [['removed', m.removedNodes], ['added', m.addedNodes]])
    for (const n of nodes) if (n.nodeType === 1) for (const [what, sel] of [['hud', '.hud'], ['callout', '.error-diag-callout']])
      if (n.matches?.(sel) || n.querySelector?.(sel)) log.muts.push({ t: performance.now(), kind, what });
  }).observe(document.documentElement, { childList: true, subtree: true });
}

const f = await createFlow({ name: 'hole-centre-drag-hud', envFrozen: 'HOLE_HUD_SOURCE_FROZEN', output: process.argv[2], qualification: 'HOLE_CENTRE_DRAG_HUD_STEADY',
  limits: ['Headless Chrome: DOM / style evidence per animation frame, not a display vsync or GPU compositor capture.'],
  initialFiles: ['apps/cad-studio/test/flow-helper.mjs', 'apps/cad-studio/src/ui/Hud.tsx', 'apps/cad-studio/src/state/heldPreview.ts', 'apps/cad-studio/src/app/hudPreviewHold.ts', 'apps/cad-studio/src/app/useFeatureDiagnostic.ts'],
  requiredFrozen: ['apps/cad-studio/src/ui/Hud.tsx'] });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const status = () => f.page.evaluate(() => document.querySelector('.hud[role="dialog"] .status')?.textContent ?? null);
const record = on => f.page.evaluate(on => { const l = window.__hudLog; if (on) { l.frames = []; l.muts = []; } l.on = on; return on ? null : l; }, on);
const summarize = (width, label, log, extra = {}) => {
  const frames = log.frames, set = k => [...new Set(frames.map(x => x[k]))];
  return { width, label, frames: frames.length, mutations: log.muts, parents: set('parent'), ids: set('id'), statuses: set('status'), heights: set('h'), applyDisabled: set('applyDisabled'), callouts: set('callout'), allVisible: frames.every(x => x.present && x.visible), ...extra };
};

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
    const puckAt = () => f.page.evaluate(() => { const r = document.querySelector('g.gizmo-handle[data-handle="c0+c1"] circle:nth-of-type(2)')?.getBoundingClientRect(); return r ? [r.left + r.width / 2, r.top + r.height / 2] : null; });
    let puck = await puckAt();
    assert.ok(puck, 'centre puck drawn');

    // Drag A: small moves on the top face; every answer is 'ok'.
    f.phase = `drag A ${width}`;
    await f.page.mouse.move(puck[0], puck[1]); await f.page.mouse.down();
    // (The first move opens the edit; sampling starts once the HUD has its first answer.)
    await f.page.mouse.move(puck[0] + 0.4, puck[1] - 0.1);
    await f.page.waitForFunction(() => document.querySelector('.hud[role="dialog"] .status')?.textContent === 'preview', null, { timeout: 15000 });
    await record(true);
    for (let i = 2; i <= 60; i++) { await f.page.mouse.move(puck[0] + i * 0.4, puck[1] - i * 0.12); await sleep(16); }
    const a = await record(false);
    const centre = await f.page.evaluate(() => [...document.querySelectorAll('.hud input')].filter(i => /^Centre/.test(i.getAttribute('aria-label') ?? '')).map(i => Number(i.value)));
    await f.page.mouse.up();
    await f.page.waitForFunction(() => document.querySelector('.hud[role="dialog"] .status')?.textContent === 'preview', null, { timeout: 15000 });
    await f.snapshot(`${width}-01-after-drag-a`);
    const sa = summarize(width, 'on-face', a, { centre });
    f.report.observations.push(sa); await f.persist(); console.log(JSON.stringify(sa));
    await writeFile(join(f.output, `${width}-drag-a-frames.json`), JSON.stringify(a, null, 1));
    assert.ok(a.frames.length >= 30, 'sampled the drag');
    assert.notDeepEqual(centre, [24, 40], 'the drag moved the hole centre');
    assert.equal(sa.allVisible, true, 'the HUD stays mounted and visible on every frame');
    assert.deepEqual(a.muts, [], 'the HUD is never removed or re-inserted');
    assert.equal(sa.ids.length, 1, 'one HUD element throughout (no remount)');
    assert.deepEqual(sa.statuses, ['preview'], 'the status badge does not flip to evaluating… on each move');
    assert.deepEqual(sa.applyDisabled, [false], 'Apply does not flip disabled / enabled on each move');
    assert.equal(sa.heights.length, 1, 'the HUD keeps its height');
    assert.deepEqual(sa.callouts, [null], 'no refusal callout on the face');

    // Drag B: pull the hole off the body (+Y past 60 mm), then keep moving there; every answer is 'error'.
    f.phase = `drag B ${width}`;
    puck = await puckAt(); assert.ok(puck, 'centre puck drawn after drag A');
    const p0 = await at([centre[0], centre[1], 20]), p1 = await at([centre[0], centre[1] + 30, 20]), p2 = await at([centre[0], centre[1] + 42, 20]);
    const off = [puck[0] - p0[0], puck[1] - p0[1]];
    await f.page.mouse.move(puck[0], puck[1]); await f.page.mouse.down();
    for (let i = 1; i <= 20; i++) { await f.page.mouse.move(p0[0] + (p1[0] - p0[0]) * i / 20 + off[0], p0[1] + (p1[1] - p0[1]) * i / 20 + off[1]); await sleep(16); }
    await f.page.waitForFunction(() => document.querySelector('.hud[role="dialog"] .status')?.textContent === 'refused' && !!document.querySelector('.error-diag-callout'), null, { timeout: 15000 });
    await record(true);
    for (let i = 1; i <= 50; i++) { await f.page.mouse.move(p1[0] + (p2[0] - p1[0]) * i / 50 + off[0], p1[1] + (p2[1] - p1[1]) * i / 50 + off[1]); await sleep(16); }
    const b = await record(false);
    const centreB = await f.page.evaluate(() => [...document.querySelectorAll('.hud input')].filter(i => /^Centre/.test(i.getAttribute('aria-label') ?? '')).map(i => Number(i.value)));
    await f.page.mouse.up();
    // (Released: the real state is shown — still refused off the body, with its callout.)
    await sleep(400);
    const released = await f.page.evaluate(() => ({ status: document.querySelector('.hud[role="dialog"] .status')?.textContent ?? null, callout: !!document.querySelector('.error-diag-callout'),
      notice: !!document.querySelector('.hud[role="dialog"] .hud-error, .hud[role="dialog"] [class*="failure"]') }));
    await f.snapshot(`${width}-02-after-drag-b`);
    const sb = summarize(width, 'off-body', b, { centre: centreB, released });
    f.report.observations.push(sb); await f.persist(); console.log(JSON.stringify(sb));
    await writeFile(join(f.output, `${width}-drag-b-frames.json`), JSON.stringify(b, null, 1));
    assert.ok(b.frames.length >= 30, 'sampled the refused drag');
    assert.ok(centreB[1] > 70, 'the drag moved the hole off the body');
    assert.equal(sb.allVisible, true, 'the HUD stays mounted and visible on every refused frame');
    assert.deepEqual(b.muts, [], 'neither the HUD nor the refusal callout is removed or re-inserted while refused');
    assert.equal(sb.ids.length, 1, 'one HUD element throughout');
    assert.deepEqual(sb.statuses, ['refused'], 'the badge stays refused (no evaluating… blips)');
    assert.equal(sb.heights.length, 1, 'the HUD keeps its height (the refusal notice stays)');
    assert.equal(sb.callouts.length, 1, 'one refusal callout element on every frame');
    assert.notEqual(sb.callouts[0], null, 'the refusal callout is shown on every frame');
    assert.deepEqual({ status: released.status, callout: released.callout }, { status: 'refused', callout: true }, 'released: the real (refused) state is shown');
    await f.page.keyboard.press('Escape');
  }
});
