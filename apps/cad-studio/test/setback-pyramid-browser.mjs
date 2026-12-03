import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const pins = ['corner', 'graph', 'fit', 'strip'].map(name => `packages/barocss-cad/src/blend/setback-${name}.ts`);
pins.push('packages/barocss-cad/src/brep/setback-audit.ts');
const f = await createFlow({
  name: 'setback-pyramid', output: process.argv[2], envFrozen: 'SETBACK_PYRAMID_FROZEN',
  initialFiles: pins, requiredFrozen: pins,
  qualification: 'Edit a four-edge pyramid fillet, undo and redo the edit, save and open it in a fresh desktop context.',
  inspectorSource: `
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { checkBrep, massPropertiesOf } from '@barocss/cad';
import { partSnapshot } from '@barocss/cad-model/engine/part';
const { outputs: [body] } = partSnapshot(JSON.parse(readFileSync(process.argv[2], 'utf8')));
const { brep } = body;
const apex = brep.vertices.find(v => Math.hypot(v.point[0], v.point[1], v.point[2] - 20) < 1e-7);
const edges = apex ? brep.edges.filter(e => e.vertices.includes(apex.id)).map(e => e.name) : [];
console.log(JSON.stringify({ valid: checkBrep(brep, { strict: true }).valid, volume: massPropertiesOf(body).volume,
  faces: brep.faces.length, edges, digest: createHash('sha256').update(JSON.stringify(brep)).digest('hex') }));
`,
});

const ref = node => ({ node, side: 'solid' });
function triangle(id, origin, normal, xAxis, width) {
  return { id, kind: 'sketch', profile: 'loop', plane: { origin, normal, xAxis },
    segments: [[-width / 2, 0], [width / 2, 0], [0, 20]].map(start => ({ kind: 'line', start })) };
}
const stock = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nextId: 5,
  nodes: [
    triangle('n0', [-10, 0, 0], [1, 0, 0], [0, 1, 0], 30),
    { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
    triangle('n2', [0, 15, 0], [0, -1, 0], [1, 0, 0], 20),
    { id: 'n3', kind: 'extrude', sketch: 2, height: 30 },
    { id: 'n4', kind: 'intersect', left: ref(1), right: ref(3) },
  ], outputs: { b4: ref(4) },
};

async function openFixture(doc, name) {
  const file = join(f.output, name + '.bcad');
  await writeFile(file, JSON.stringify(doc));
  await f.openFile(file, doc.nodes.length);
}

async function checkCurrent(label, doc, count) {
  const result = await f.inspect(label, doc);
  assert.equal(result.valid, true);
  assert.equal(result.faces, count);
  const { bodies } = await f.bodies();
  assert.equal(bodies.length, 1);
  assert.ok(Math.abs(bodies[0].volume - result.volume) < 1e-6);
  f.report.observations.push({ label, volume: result.volume, faces: result.faces });
  return result;
}

await f.run(async () => {
  await f.newPage();
  await openFixture(stock, 'pyramid-stock');
  const original = await checkCurrent('stock', stock, 5);
  assert.ok(Math.abs(original.volume - 4000) < 1e-6);
  assert.equal(original.edges.length, 4);
  await f.snapshot('01-pyramid-stock');

  const fillet = { ...stock, nextId: 6, nodes: [...stock.nodes,
    { id: 'n5', kind: 'fillet', parent: ref(4), radius: 1.5, edges: original.edges }], outputs: { b5: ref(5) } };
  await openFixture(fillet, 'pyramid-fillet');
  const first = await checkCurrent('radius-1-5', fillet, 10);
  assert.ok(first.volume < original.volume);
  await f.snapshot('02-apex-fillet');
  await f.openFeatureEditor(5, 'Fillet radius');
  await f.editor().getByLabel('Radius', { exact: true }).fill('1.8');
  const edited = (await f.applyEditor(fillet, '03-radius-edited')).doc;
  assert.equal(edited.nodes[5].radius, 1.8);
  const second = await checkCurrent('radius-1-8', edited, 10);
  assert.ok(second.volume < first.volume);
  await f.undo(); await f.same(fillet);
  assert.equal((await checkCurrent('undo', fillet, 10)).digest, first.digest);
  await f.redo(); await f.same(edited);
  assert.equal((await checkCurrent('redo', edited, 10)).digest, second.digest);
  const saved = await f.save('pyramid-edited');
  await f.freshOpen(saved.file, edited, '04-fresh-open');
  assert.equal((await checkCurrent('reopened', edited, 10)).digest, second.digest);
  await f.openFeatureEditor(5, 'Fillet radius');
  assert.equal(Number(await f.editor().getByLabel('Radius', { exact: true }).inputValue()), 1.8);
  await f.snapshot('05-reopened-editor');
});
