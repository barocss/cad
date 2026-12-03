// Follow-ups to #1449 (drag UI stability), against the real Studio in headless Chrome, observation only:
//  A. Independent Extrude (join available): dragging the distance arrow must not flip Apply's look on every move
//     (it compared the independent preview's values with the ones each move just published). Opening Extrude with the
//     keyboard still focuses its first field.
//  B. Dragging an idle hole puck opens Edit Hole without moving focus into the HUD (the drag keeps the keyboard).
//  C. The on-canvas drag readout ("Centre … mm, … mm") stays inside the stage, not under the docked panel, at 1100 px.
// A sampler records each animation frame; see the summaries printed per case.
// Run from apps/cad-studio:
//   DRAG_UI_SOURCE_FROZEN=1 PW_DIR=/Users/user/.cache/barocss-playwright/node_modules/playwright \
//   CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node test/drag-ui-followups-browser.mjs /absolute/artifacts
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const ref = node => ({ node, side: 'solid' });
const rect = (id, min, max, z) => ({ id, kind: 'sketch', profile: 'rectangle', min, max, ...(z === undefined ? {} : { plane: { origin: [0, 0, z], normal: [0, 0, 1], xAxis: [1, 0, 0] } }) });
const joinDoc = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {},
  nodes: [rect('n0', [0, 0], [20, 20]), { id: 'n1', kind: 'extrude', sketch: 0, height: 10 }, rect('n2', [5, 5], [15, 15], 10)],
  outputs: { b1: ref(1) }, bodies: { b1: { name: 'Stock A' } }, nextId: 3 };
const holeDoc = { format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [
  { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60], id: 'n0' },
  { kind: 'extrude', sketch: 0, height: 20, id: 'n1', made: { command: 'box', values: { w: 60, d: 60, h: 20, x: 0, y: 0, z: 0 } } },
  { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [24, 40], radius: 4, id: 'n2' },
], outputs: { b2: { node: 2, side: 'solid' } }, nextId: 3 };

function sampler() {
  const log = window.__uiLog = { frames: [], on: false };
  let pointerX;
  window.addEventListener('pointermove', e => { pointerX = e.clientX; }, true);
  const tick = () => {
    if (log.on) {
      const hud = document.querySelector('.hud[role="dialog"]'), chip = document.querySelector('g.gizmo-readout rect'), dock = document.querySelector('.dock');
      const r = chip?.getBoundingClientRect(), d = dock?.getBoundingClientRect(), canvas = document.querySelector('.vp-canvas')?.getBoundingClientRect();
      log.frames.push({ status: hud?.querySelector('.status')?.textContent ?? null,
        applyDisabled: hud ? [...hud.querySelectorAll('button')].find(b => b.textContent === 'Apply')?.disabled ?? null : null,
        focusInHud: !!hud && hud.contains(document.activeElement), focus: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? null,
        chip: r ? { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) } : null,
        dockLeft: d && d.width > 0 && canvas ? Math.min(d.left, canvas.right) : null,
        defaultChipRight: r && pointerX !== undefined ? pointerX + 16 + r.width : null,
        readout: document.querySelector('g.gizmo-readout text')?.textContent ?? null });
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const f = await createFlow({ name: 'drag-ui-followups', envFrozen: 'DRAG_UI_SOURCE_FROZEN', output: process.argv[2], qualification: 'DRAG_UI_FOLLOWUPS',
  limits: ['Headless Chrome: DOM evidence per animation frame, not a display vsync.'],
  initialFiles: ['apps/cad-studio/test/drag-ui-followups-browser.mjs', 'apps/cad-studio/test/flow-helper.mjs', 'apps/cad-studio/src/ui/Hud.tsx', 'apps/cad-studio/src/state/heldPreview.ts', 'apps/cad-studio/src/viewport/GizmoMarks.tsx'],
  requiredFrozen: ['apps/cad-studio/src/ui/Hud.tsx'] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const record = on => f.page.evaluate(on => { const l = window.__uiLog; if (on) l.frames = []; l.on = on; return on ? null : l.frames; }, on);
const set = (frames, k) => [...new Set(frames.map(x => JSON.stringify(x[k])))].map(x => JSON.parse(x));
const only = process.env.DRAG_UI_CASE;
assert.ok(!only || ['A', 'BC'].includes(only), 'unknown drag case');

async function openDoc(doc, width) {
  await f.newPage();
  if (width) { await f.page.setViewportSize({ width, height: 900 }); await f.page.waitForTimeout(300); }
  await f.page.evaluate(sampler);
  const file = join(f.output, `doc-${doc.nodes.length}.bcad`); await writeFile(file, JSON.stringify(doc));
  await f.openFile(file, doc.nodes.length);
  await f.snapshot(`open-${doc.nodes.length}-${width ?? 1440}`);
}
const handleAt = id => f.page.evaluate(id => {
  const g = document.querySelector(`g.gizmo-handle[data-handle="${id}"]`); if (!g) return null;
  const mid = e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const circles = g.querySelectorAll('circle'), poly = g.querySelector('polygon');
  return { head: poly ? mid(poly) : null, root: circles.length ? mid(circles[circles.length - 1]) : null };
}, id);

await f.run(async () => {
  if (!only || only === 'A') {
    f.phase = 'A independent extrude';
    await openDoc(joinDoc);
    await f.page.getByRole('group', { name: 'History', exact: true }).getByRole('button', { name: 'Sketch · rectangle', exact: true }).click();
    await f.editor().waitFor(); await f.closeEditor();
    await f.openExtrudeHud();
    await f.page.waitForFunction(() => document.querySelector('.hud .status')?.textContent === 'preview', null, { timeout: 20000 });
    const keyboardFocus = await f.page.evaluate(() => ({ inHud: document.querySelector('.hud')?.contains(document.activeElement) ?? false, label: document.activeElement?.getAttribute('aria-label') }));
    const handles = await f.page.evaluate(() => [...document.querySelectorAll('g.gizmo-handle')].map(g => g.getAttribute('data-handle')));
    const id = handles.find(h => h === 'h');
    assert.ok(id, `extrude handle drawn (${handles.join(', ')})`);
    const distance = f.hud().getByLabel('Distance', { exact: true });
    const initialDistance = Number(await distance.inputValue());
    const { head, root } = await handleAt(id);
    const len = Math.hypot(head[0] - root[0], head[1] - root[1]) || 1, u = [(head[0] - root[0]) / len, (head[1] - root[1]) / len];
    await f.page.mouse.move(head[0], head[1]); await f.page.mouse.down();
    await f.page.mouse.move(head[0] + u[0], head[1] + u[1]);
    await f.page.waitForFunction(() => document.querySelector('.hud .status')?.textContent === 'preview', null, { timeout: 20000 });
    await record(true);
    for (let i = 2; i <= 60; i++) { await f.page.mouse.move(head[0] + u[0] * i, head[1] + u[1] * i); await sleep(16); }
    const frames = await record(false);
    await f.page.mouse.up();
    await f.page.waitForFunction(() => document.querySelector('.hud .status')?.textContent === 'preview', null, { timeout: 20000 });
    const finalDistance = Number(await distance.inputValue());
    assert.notEqual(finalDistance, initialDistance, 'the drag changes the independent Extrude distance');
    const released = await f.page.evaluate(() => [...document.querySelector('.hud').querySelectorAll('button')].find(b => b.textContent === 'Apply')?.disabled);
    await f.snapshot('A-after');
    let flips = 0; for (let i = 1; i < frames.length; i++) if (frames[i].applyDisabled !== frames[i - 1].applyDisabled) flips++;
    const s = { case: 'A', handle: id, keyboardFocus, initialDistance, finalDistance, frames: frames.length, statuses: set(frames, 'status'), applyDisabled: set(frames, 'applyDisabled'), applyFlips: flips, releasedApplyDisabled: released,
      operation: await f.page.evaluate(() => document.querySelector('.hud select[aria-label="Operation"]')?.value ?? null) };
    f.report.observations.push(s); await f.persist(); process.stdout.write(JSON.stringify(s) + '\n');
    await f.page.keyboard.press('Escape');
    assert.equal(keyboardFocus.inHud, true, 'a keyboard-opened HUD still focuses its first field');
    assert.ok(frames.length >= 30);
    assert.deepEqual(s.statuses, ['preview']);
    assert.deepEqual(s.applyDisabled, [false], 'Apply does not flip disabled / enabled on each move');
    assert.equal(released, false, 'released: Apply enabled on the real answer');
  }
  if (!only || only === 'BC') {
    f.phase = 'B/C hole puck drag at 1100';
    await openDoc(holeDoc, 1100);
    const at = p => f.page.evaluate(p => window.__studioScreenOf(p), p);
    const top = await at([30, 30, 20]); await f.page.mouse.click(top[0], top[1]); await f.page.waitForTimeout(400);
    const rim = await at([27, 43, 18]); await f.page.mouse.click(rim[0], rim[1]);
    await f.page.waitForSelector('g.gizmo-handle[data-handle="c0+c1"]', { state: 'attached', timeout: 15000 });
    const puck = (await handleAt('c0+c1')).root;
    // (Towards +X, the docked panel's side; far enough for the chip to reach its edge.)
    const right = await f.page.evaluate(() => Math.min(document.querySelector('.vp-canvas').getBoundingClientRect().right,
      document.querySelector('.dock').getBoundingClientRect().left));
    const before = await f.page.evaluate(() => document.activeElement?.tagName ?? null);
    await f.page.mouse.move(puck[0], puck[1]); await f.page.mouse.down();
    await record(true);
    for (let i = 1; i <= 60; i++) { await f.page.mouse.move(puck[0] + (right - 10 - puck[0]) * i / 60, puck[1]); await sleep(16); }
    await sleep(200);
    const frames = await record(false);
    await f.page.mouse.up(); await sleep(400);
    const after = await f.page.evaluate(() => ({ inHud: document.querySelector('.hud')?.contains(document.activeElement) ?? false, focus: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName }));
    await f.snapshot('BC-after');
    const withChip = frames.filter(x => x.chip && x.dockLeft !== null);
    const overDock = withChip.filter(x => x.chip.right > x.dockLeft);
    const s = { case: 'B/C', frames: frames.length, focusBefore: before, focusInHudFrames: frames.filter(x => x.focusInHud).length, focusAfter: after,
      chipFrames: withChip.length, wouldOverflow: withChip.filter(x => x.defaultChipRight > x.dockLeft).length, chipOverDockFrames: overDock.length, maxChipRight: Math.max(...withChip.map(x => x.chip.right)), dockLeft: withChip[0]?.dockLeft ?? null,
      lastReadout: frames.filter(x => x.readout).at(-1)?.readout ?? null };
    f.report.observations.push(s); await f.persist(); process.stdout.write(JSON.stringify(s) + '\n');
    await f.page.keyboard.press('Escape');
    assert.ok(frames.some(x => x.status), 'the drag opened Edit Hole');
    assert.equal(s.focusInHudFrames, 0, 'focus never moves into the HUD during the drag');
    assert.equal(after.inHud, false, 'nor after it');
    assert.ok(withChip.length >= 20, 'the readout chip was drawn with the dock beside the canvas');
    assert.ok(s.wouldOverflow > 0, 'the unclamped chip would cross the stage boundary');
    assert.equal(overDock.length, 0, 'the readout chip never runs under the docked panel');
  }
});
