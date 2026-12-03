// #1399: Fence Edit In Place against stale assembly ghosts and sketch snaps when placed worker replies are delayed.
import assert from 'node:assert/strict';
import { createFlow, sha256 } from './flow-helper.mjs';
import { installD523PlacedReplyScheduler } from './placed-worker-reply-scheduler.mjs';

const pins = [
  'apps/cad-studio/test/edit-in-place-stale-context-browser.mjs',
  'apps/cad-studio/test/placed-worker-reply-scheduler.mjs',
  'apps/cad-studio/src/app/editInPlace.ts',
  'apps/cad-studio/src/app/editInPlaceActions.ts',
  'apps/cad-studio/src/app/controllers/useStudioSessionController.ts',
  'apps/cad-studio/src/viewport/instanceEvaluation.ts',
  'apps/cad-studio/src/viewport/modelSketchSnaps.ts',
];

const f = await createFlow({
  name: 'edit-in-place-stale-context',
  envFrozen: 'D1399_SOURCE_FROZEN',
  output: process.argv[2],
  navigationTimeoutMs: 60000,
  headless: process.env.HEADLESS === '0' ? false : true,
  qualification: 'Refuse Edit In Place while visible sibling context is pending/stale, allow hidden-only pending siblings, and retain accurate crossings and Finish/Cancel history.',
  limits: ['Three-instance native box assembly (Part A, Part B, Hidden C) with delayed placed worker replies via __d523Placed.'],
  initialFiles: pins,
  requiredFrozen: pins,
  snapshotExtra: () => ({
    inPlace: !!document.querySelector('.in-place-bar'),
    snapCue: document.querySelector('.vp-overlay .sk-osnap text')?.textContent ?? null,
    instanceBounds: window.__studioInstanceBounds?.() ?? [],
    dirty: !!document.querySelector('[aria-label="Unsaved changes"]'),
  }),
});

const boxDoc = (width = 10, height = 20) => ({
  format: 'barocss-cad-model',
  schema: 3,
  units: 'mm',
  parameters: {},
  nodes: [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, 10], id: 'n0', sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] } },
    { kind: 'extrude', sketch: 0, height, id: 'n1' },
  ],
  outputs: { b1: { node: 1, side: 'solid' } },
  nextId: 2,
});

const partA = boxDoc(10, 20);
const partB = boxDoc(10, 20);
const partBWider = boxDoc(25, 20);
const baseDoc = {
  ...boxDoc(2, 2),
  instances: [
    { id: 'a', name: 'Part A', doc: partA, position: [10, 0, 0], rotation: [0, 0, 0] },
    { id: 'b', name: 'Part B', doc: partB, position: [30, 0, 0], rotation: [0, 0, 0], part: { id: 'part-b', rev: 'A' } },
    { id: 'c', name: 'Hidden C', doc: partB, position: [120, 0, 0], rotation: [0, 0, 0], hidden: true },
  ],
};

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const banner = () => f.page.getByRole('status', { name: 'Editing a part in place', exact: true });
const cue = () => f.page.locator('.vp-overlay .sk-osnap text');
const outlinerRow = name => f.page.locator('.ol.instance:not(.nested)').filter({ hasText: name }).first();

async function openAssembly(doc) {
  const [chooser] = await Promise.all([f.page.waitForEvent('filechooser'), button(f.page, 'Open').click()]);
  await chooser.setFiles({ name: '1399-assembly.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) });
  await f.same(doc);
  await f.page.waitForFunction(() => {
    const b = window.__studioInstanceBounds?.() ?? [];
    return b.some(x => x.id === 'a') && b.some(x => x.id === 'b');
  });
}

async function selectInstance(name) {
  await outlinerRow(name).click();
  const panel = f.page.getByRole('complementary', { name: 'Instance', exact: true });
  await panel.waitFor();
  return panel;
}

async function pixel3D(point) {
  const p = await f.page.evaluate(world => {
    const at = window.__studioScreenOf(world);
    return at && document.elementFromPoint(...at)?.closest('canvas.vp-canvas') ? at : null;
  }, point);
  assert.ok(p, `point ${JSON.stringify(point)} must be on canvas`);
  return p;
}

async function frame3D(points3D) {
  for (let i = 0; i < 12; i++) {
    const read = await f.page.evaluate(pts => {
      const c = document.querySelector('.vp-canvas');
      const r = c.getBoundingClientRect();
      const hits = pts.map(p => {
        const q = window.__studioScreenOf(p);
        return q && q[0] > r.left + 28 && q[0] < r.right - 28 && q[1] > r.top + 28 && q[1] < r.bottom - 28
          && !!document.elementFromPoint(q[0], q[1])?.closest('.vp-canvas');
      });
      return { canvas: [r.left, r.top, r.width, r.height], allOnCanvas: hits.every(Boolean) };
    }, points3D);
    if (read.allOnCanvas) return;
    const [left, top, width, height] = read.canvas;
    await f.page.mouse.move(left + width / 2, top + height / 2);
    await f.page.mouse.wheel(0, 400);
    await f.page.waitForTimeout(300);
  }
  assert.fail(`Could not frame 3D points: ${JSON.stringify(points3D)}`);
}

async function hover3D(point, expectedCue) {
  const p = await pixel3D(point);
  await f.page.mouse.move(...p);
  await f.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  if (expectedCue) {
    await cue().waitFor();
    assert.equal(await cue().textContent(), expectedCue);
  } else {
    await cue().waitFor({ state: 'hidden' });
  }
  return p;
}

async function beginSketchAtZ(offsetZ) {
  await button(f.page.getByRole('navigation', { name: 'Tools', exact: true }), 'Sketch').click();
  await f.sketchPanel().waitFor();
  if (offsetZ !== 0) {
    const offset = f.sketchPanel().getByLabel('Plane offset', { exact: true });
    await offset.fill(String(offsetZ));
  }
  await f.tool('Rectangle', 'r');
}

async function cancelSketch() {
  await f.page.evaluate(() => document.activeElement?.blur());
  await f.page.keyboard.press('Escape');
  await f.sketchPanel().waitFor({ state: 'hidden' });
}

await f.run(async () => {
  const origin = new URL(f.server.resolvedUrls.local[0]).origin;
  const createContext = f.browser.newContext.bind(f.browser);
  f.browser.newContext = async options => {
    const context = await createContext({ ...options, acceptDownloads: false, serviceWorkers: 'block' });
    context.setDefaultTimeout(15000);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
      return ['http:', 'https:'].includes(url.protocol) && url.origin !== origin ? route.abort() : route.continue();
    });
    await context.addInitScript(installD523PlacedReplyScheduler);
    return context;
  };

  // --- Scenario 1: Moved visible sibling with held placed reply ---
  f.phase = 'moved visible sibling refuses Edit In Place while placed reply is held';
  await f.newPage();
  await openAssembly(baseDoc);
  const bPanel = await selectInstance('Part B');
  await f.page.evaluate(() => window.__d523Placed.arm({ onlyPlaced: true }));
  const bX = bPanel.getByLabel('Instance X', { exact: true }).first();
  await bX.fill('80');
  await bX.press('Enter');
  await f.page.waitForFunction(() => window.__studioDoc.instances?.[1]?.position[0] === 80);
  await f.page.waitForFunction(() => {
    const run = window.__d523Placed.snapshot();
    return run.claimed && run.events.some(e => e.kind === 'native-event-held' && e.id === run.claimed.id && e.resultOK);
  });
  assert.equal((await f.page.evaluate(() => window.__studioInstanceBounds().find(i => i.id === 'b')?.min[0])), 30);

  const aPanel = await selectInstance('Part A');
  await button(aPanel, 'Edit part').click();
  const refusalNotice = await f.waitToast(/Other visible parts have not finished computing/);
  assert.equal(await banner().count(), 0, 'must refuse entry while moved sibling placed reply is pending');
  assert.equal((await f.doc()).instances.length, 3);
  f.report.observations.push({ label: 'moved-sibling-refusal', refusalNotice });
  await f.snapshot('01-moved-sibling-refused');

  f.phase = 'release moved sibling reply, enter Edit In Place, and verify current Z=10 crossings and Z=0 vertices';
  await f.page.evaluate(() => window.__d523Placed.release());
  await f.page.waitForFunction(() => window.__studioInstanceBounds?.().find(i => i.id === 'b')?.min[0] === 80);
  await f.dismissToasts();
  await button(await selectInstance('Part A'), 'Edit part').click();
  await banner().waitFor();
  await f.page.waitForFunction(() => !window.__studioDoc.instances);
  await f.ready();
  await f.snapshot('02-moved-sibling-entered');

  await beginSketchAtZ(10);
  await frame3D([[0, 0, 10], [20, 0, 10], [30, 10, 10], [70, 0, 10], [80, 10, 10]]);
  await hover3D([20.02, 0.02, 10], null);
  await hover3D([30.02, 10.02, 10], null);
  const c1 = await hover3D([70.02, 0.02, 10], 'Crossing');
  await f.page.mouse.click(...c1);
  const c2 = await hover3D([80.02, 10.02, 10], 'Crossing');
  await f.snapshot('03-current-crossing-snap-70-80');
  await f.page.mouse.click(...c2);
  const sketched = (await f.finishSketch('04-snapped-crossing-rect')).doc;
  assert.deepEqual(sketched.nodes.at(-1).min, [70, 0]);
  assert.deepEqual(sketched.nodes.at(-1).max, [80, 10]);

  await beginSketchAtZ(0);
  await frame3D([[0, 0, 0], [70, 0, 0], [80, 10, 0]]);
  await hover3D([20.02, 0.02, 0], null);
  await hover3D([70.02, 0.02, 0], 'End');
  await cancelSketch();

  f.phase = 'verify Cancel -> Discard restores assembly without altering history';
  await banner().getByRole('button', { name: 'Cancel', exact: true }).click();
  await banner().getByRole('button', { name: 'Discard', exact: true }).waitFor();
  await banner().getByRole('button', { name: 'Discard', exact: true }).click();
  await banner().waitFor({ state: 'hidden' });
  await f.page.waitForFunction(() => window.__studioDoc.instances?.length === 3);
  await f.ready();
  assert.equal((await f.doc()).instances[0].doc.nodes.length, 2, 'discarded in-place sketch leaves Part A unchanged');

  // --- Scenario 2: Changed sibling definition with held placed reply ---
  f.phase = 'changed sibling definition refuses Edit In Place while placed reply is held';
  await f.newPage();
  const movedDoc = structuredClone(baseDoc);
  movedDoc.instances[1].position = [80, 0, 0];
  await openAssembly(movedDoc);
  const revPanel = await selectInstance('Part B');
  await revPanel.getByLabel('New revision file', { exact: true }).setInputFiles({
    name: 'part-b-wider.bcad',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(partBWider)),
  });
  const waiting = revPanel.getByRole('status', { name: 'Revision waiting', exact: true });
  await button(waiting, 'Accept Rev B').waitFor();
  await f.page.evaluate(() => window.__d523Placed.arm({ onlyPlaced: true }));
  await button(waiting, 'Accept Rev B').click();
  await f.page.waitForFunction(() => window.__studioDoc.instances?.[1]?.part?.rev === 'B');
  await f.page.waitForFunction(() => {
    const run = window.__d523Placed.snapshot();
    return run.claimed && run.events.some(e => e.kind === 'native-event-held' && e.id === run.claimed.id && e.resultOK);
  });
  assert.equal((await f.page.evaluate(() => window.__studioInstanceBounds().find(i => i.id === 'b')?.max[0])), 90);

  await button(await selectInstance('Part A'), 'Edit part').click();
  await f.waitToast(/Other visible parts have not finished computing/);
  assert.equal(await banner().count(), 0, 'must refuse entry while revised sibling placed reply is pending');
  await f.snapshot('05-changed-definition-refused');

  await f.page.evaluate(() => window.__d523Placed.release());
  await f.page.waitForFunction(() => window.__studioInstanceBounds?.().find(i => i.id === 'b')?.max[0] === 105);
  await f.dismissToasts();
  await button(await selectInstance('Part A'), 'Edit part').click();
  await banner().waitFor();
  await f.page.waitForFunction(() => !window.__studioDoc.instances);
  await f.ready();

  await beginSketchAtZ(10);
  await frame3D([[0, 0, 10], [80, 10, 10], [95, 10, 10]]);
  await hover3D([80.02, 10.02, 10], null);
  await hover3D([95.02, 10.02, 10], 'Crossing');
  await f.snapshot('06-changed-definition-crossing-95');
  await cancelSketch();
  await banner().getByRole('button', { name: 'Cancel', exact: true }).click();
  await banner().waitFor({ state: 'hidden' });

  // --- Scenario 3: Hidden-only pending sibling does not block; Finish & Undo/Redo history unchanged ---
  f.phase = 'hidden sibling with held placed reply does not block Edit In Place and Finish/Undo/Redo works';
  await f.newPage();
  await openAssembly(movedDoc);
  const cPanel = await selectInstance('Hidden C');
  await f.page.evaluate(() => window.__d523Placed.arm({ onlyPlaced: true }));
  const cX = cPanel.getByLabel('Instance X', { exact: true }).first();
  await cX.fill('150');
  await cX.press('Enter');
  await f.page.waitForFunction(() => window.__studioDoc.instances?.[2]?.position[0] === 150);
  await f.page.waitForFunction(() => {
    const run = window.__d523Placed.snapshot();
    return run.claimed && run.events.some(e => e.kind === 'native-event-held' && e.id === run.claimed.id && e.resultOK);
  });
  const beforeEditAssembly = await f.doc();

  await button(await selectInstance('Part A'), 'Edit part').click();
  await banner().waitFor();
  await f.page.waitForFunction(() => !window.__studioDoc.instances);
  await f.ready();
  assert.equal((await f.toasts()).length, 0, 'hidden-only pending sibling must enter without refusal');
  await f.snapshot('07-hidden-pending-enters');

  await f.page.evaluate(() => window.__d523Placed.release());
  await f.openFeatureEditor(1, 'extrude');
  await f.editor().getByRole('spinbutton', { name: 'Distance', exact: true }).fill('32');
  const prevPart = await f.doc();
  await f.editor().getByRole('button', { name: 'Apply', exact: true }).click();
  await f.changed(prevPart);
  await f.closeEditor();

  await banner().getByRole('button', { name: 'Finish', exact: true }).click();
  await banner().waitFor({ state: 'hidden' });
  await f.page.waitForFunction(() => window.__studioDoc.instances?.length === 3);
  await f.ready();
  const finishedAssembly = await f.doc();
  assert.equal(finishedAssembly.instances[0].doc.nodes[1].height, 32);
  assert.equal(finishedAssembly.instances[2].position[0], 150);
  await f.snapshot('08-finished-assembly');

  await f.undo();
  await f.same(beforeEditAssembly);
  await f.redo();
  await f.same(finishedAssembly);
  f.report.observations.push({ label: 'hidden-pending-and-history', sha256Before: sha256(JSON.stringify(beforeEditAssembly)), sha256After: sha256(JSON.stringify(finishedAssembly)) });
  assert.deepEqual(f.report.downloads, []);
});
