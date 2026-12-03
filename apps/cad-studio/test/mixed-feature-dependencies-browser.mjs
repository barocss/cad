import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow, readSavedStudioFile } from './flow-helper.mjs';

const f = await createFlow({
  name: 'mixed-feature-dependencies', envFrozen: 'MIXED_FEATURE_FROZEN', output: process.argv[2],
  qualification: 'Qualify one edited, suppressed and reordered drilled plate with an independent cylinder.',
  initialFiles: ['apps/cad-studio/test/mixed-feature-dependencies-browser.mjs'],
  inspectorSource: `
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toPartDocument } from '@barocss/cad-model/engine/part';
import { checkOutput, evaluateCadPart, massPropertiesOf, reevaluate } from '@barocss/cad';
const doc = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const previous = JSON.parse(process.argv[3]);
const part = toPartDocument(doc);
const fresh = evaluateCadPart(part);
const seed = evaluateCadPart(toPartDocument(previous));
const update = reevaluate(seed, { document: part });
assert.deepEqual(update.outputs, fresh.outputs);
const restoredCylinder = update.outputs.find(o => o.id === 'n3');
assert.deepEqual(restoredCylinder, seed.outputs.find(o => o.id === 'n3'));
const outputs = fresh.outputs.map(body => ({ id: body.id, valid: checkOutput(body).valid, ...massPropertiesOf(body) }));
console.log(JSON.stringify({ outputs, work: update.recomputation }));
`,
});
const ref = node => ({ node, side: 'solid' });
const source = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {},
  nodes: [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 8 },
    { id: 'n2', kind: 'sketch', profile: 'circle', center: [50, 10], radius: 5 },
    { id: 'n3', kind: 'extrude', sketch: 2, height: 6 },
    { id: 'n4', kind: 'hole', parent: ref(1), center: [15, 10], radius: 2, face: 'n1.top' },
  ],
  outputs: { b3: ref(3), b4: ref(4) }, nextId: 5,
};
source.drivenDimensions = {
  drilledHeight: {
    kind: 'face-distance', a: { body: ref(4), face: 'n1.top' },
    b: { body: ref(4), face: 'n1.bottom' }, mode: 'normal',
  },
};
const [plateSketch, plate, cylinderSketch, cylinder, hole] = source.nodes;
const reordered = {
  ...source,
  nodes: [cylinderSketch, { ...cylinder, sketch: 0 }, plateSketch, { ...plate, sketch: 2 }, { ...hole, parent: ref(3) }],
  outputs: { b3: ref(1), b4: ref(4) },
};
const button = name => f.page.getByRole('button', { name, exact: true });
async function historyAction(index, name) {
  await f.page.locator(`.history .hs[data-node-index="${index}"]`).click({ button: 'right' });
  await f.page.getByRole('menuitem', { name, exact: true }).click();
}
async function check(label, previous, depth, drilled = true) {
  await f.ready();
  const doc = await f.doc();
  const native = await f.inspect(label, doc, previous);
  const { bodies } = await f.bodies();
  assert.equal(native.outputs.length, 2);
  assert.equal(bodies.length, 2);
  const facts = [
    ['n3', 'b3', 150 * Math.PI, [50, 10, 3]],
    ['n4', 'b4', depth * (600 - (drilled ? 4 * Math.PI : 0)), [15, 10, depth / 2]],
  ];
  for (const [id, key, volume, centroid] of facts) {
    const output = native.outputs.find(o => o.id === id);
    assert.equal(output?.valid, true, JSON.stringify(native.outputs));
    for (const body of [output, bodies.find(b => b.key === key)]) {
      assert.ok(Math.abs(body.volume - volume) < 1e-5);
      assert.ok(Math.hypot(...body.centroid.map((v, i) => v - centroid[i])) < 1e-6);
    }
  }
  f.report.observations.push({ label, ...native });
  return native.work;
}

await f.run(async () => {
  await f.newPage();
  await f.openFile({ name: 'Drilled plate.bcad', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(source)) }, 5);
  await check('source', source, 8);
  const original = await f.doc();
  await f.openFeatureEditor(1, 'plate extrusion');
  const distance = () => f.editor().getByLabel('Distance', { exact: true });
  // Observe the real evaluation reply for this edit before the UI consumes it.
  await f.page.evaluate(() => {
    window.__editRebuilds = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(request, ...args) {
      if (request.type === 'evaluate') {
        const observe = ({ data }) => {
          if (data.id !== request.id || !data.result) return;
          this.removeEventListener('message', observe);
          const rebuild = data.result.rebuild;
          if (rebuild) window.__editRebuilds.push({ evaluated: rebuild.evaluated, reused: rebuild.reused });
        };
        this.addEventListener('message', observe);
      }
      return post.call(this, request, ...args);
    };
  });
  await distance().fill('10');
  await f.applyEditor(original, '01-height-edit');
  const edited = await f.doc();
  assert.equal(edited.nodes[1].height, 10);
  const work = await check('edited', original, 10);
  assert.deepEqual(work.evaluated, ['n1', 'n4']);
  assert.deepEqual(work.reused, ['n3']);

  const workerReports = await f.page.evaluate(() => window.__editRebuilds);
  assert.ok(workerReports.some(r => r.evaluated.join() === 'n1,n4' && r.reused.join() === 'n3'), JSON.stringify(workerReports));
  f.report.observations.push({ label: 'height-edit-worker', workerReports });

  await f.openFeatureEditor(1, 'dependency cycle');
  await f.editor().getByLabel('Distance parameter', { exact: true }).selectOption('drilledHeight');
  await f.editor().getByRole('button', { name: 'Apply', exact: true }).click();
  const diagnostic = f.editor().locator('[data-diagnostic-code="PARAMETER_CYCLE"]');
  await diagnostic.getByText('Kernel detail', { exact: true }).click();
  await diagnostic.getByText(/circular dependency.*drilledHeight/i).waitFor();
  await f.same(edited);
  await f.snapshot('02-cycle-refused');
  await f.closeEditor();
  await f.undo();
  await f.same(original);
  await f.redo();
  await f.same(edited);

  await historyAction(4, 'Suppress');
  await f.changed(edited);
  const suppressed = await f.doc();
  assert.equal(suppressed.nodes[4].suppressed, true);
  await check('suppressed', edited, 10, false);
  await f.snapshot('03-suppressed');
  await f.undo();
  await f.same(edited);
  await check('restored-hole', suppressed, 10);

  await historyAction(3, 'Move earlier');
  await f.changed(edited);
  const moved = await f.doc();
  assert.deepEqual(moved.nodes, reordered.nodes.map(n => n.id === 'n1' ? { ...n, height: 10 } : n));
  assert.deepEqual(moved.outputs, reordered.outputs);
  await check('reordered', edited, 10);
  await historyAction(4, 'Move earlier');
  await f.waitToast(/Cannot move Hole.*built on the step before it/s);
  await f.same(moved);
  await f.undo();
  await f.same(edited);
  await f.redo();
  await f.same(moved);

  await f.page.evaluate(() => {
    window.showSaveFilePicker = async () => ({ createWritable: async () => ({
      write: async blob => { window.__savedBytes = Array.from(new Uint8Array(await new Blob([blob]).arrayBuffer())); },
      close: async () => {},
    }) });
  });
  await button('Save').click();
  await f.page.waitForFunction(() => window.__savedBytes?.length);
  const bytes = Buffer.from(await f.page.evaluate(() => window.__savedBytes));
  assert.deepEqual((await readSavedStudioFile(bytes)).doc, moved);
  const file = join(f.output, 'drilled-plate.bcad');
  await writeFile(file, bytes);
  await f.freshOpen(file, moved, '04-fresh-open');
  await check('fresh-open', edited, 10);
});
