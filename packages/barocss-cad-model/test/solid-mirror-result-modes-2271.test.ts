import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function picked(doc: StudioDoc): Ctx {
  const res = evaluateDoc(doc, doc.nodes.length - 1);
  assert.ok(res.ok, res.ok ? '' : res.error.title);
  return { doc, bodies: res.bodies, selection: { bodies: [0], faces: [], edges: [] } };
}

const mirror = commandById('mirror')!;

test('solid mirror exposes combined, separate, and reflected result modes with combined as default', () => {
  const ctx = picked(rectanglePart(20, 10, 8));
  const resultField = mirror.fields!(ctx).find(f => f.key === 'result');
  assert.ok(resultField && resultField.kind === 'choice');
  assert.deepEqual(resultField.options.map(o => o.value), ['combined', 'separate', 'reflected']);
  assert.equal(mirror.defaults!(ctx).result, 'combined');
});

test('solid mirror separate creates two independent bodies across origin and offset planes', () => {
  const ctx = picked(rectanglePart(20, 10, 8)); // X: [0, 20]
  const baseVol = ctx.bodies[0].volume;

  // Across offset plane YZ at X = 25 -> original [0, 20] + mirrored [30, 50]
  const sepOffset = mirror.build!(ctx, { plane: 'yz', at: 25, result: 'separate' });
  const evOffset = evaluateDoc(sepOffset, sepOffset.nodes.length - 1);
  assert.ok(evOffset.ok, evOffset.ok ? '' : evOffset.error.title);
  assert.equal(evOffset.bodies.length, 2);
  const ranges = evOffset.bodies
    .map(b => [Math.round(b.mesh.bounds.min[0]), Math.round(b.mesh.bounds.max[0])])
    .sort((a, b) => a[0] - b[0]);
  assert.deepEqual(ranges, [[0, 20], [30, 50]]);
  assert.ok(Math.abs(evOffset.bodies[0].volume - baseVol) < 1e-2);
  assert.ok(Math.abs(evOffset.bodies[1].volume - baseVol) < 1e-2);

  // Across origin plane YZ at X = 0 -> original [0, 20] + mirrored [-20, 0]
  const sepOrigin = mirror.build!(ctx, { plane: 'yz', at: 0, result: 'separate' });
  const evOrigin = evaluateDoc(sepOrigin, sepOrigin.nodes.length - 1);
  assert.ok(evOrigin.ok, evOrigin.ok ? '' : evOrigin.error.title);
  assert.equal(evOrigin.bodies.length, 2);
  const originRanges = evOrigin.bodies
    .map(b => [Math.round(b.mesh.bounds.min[0]), Math.round(b.mesh.bounds.max[0])])
    .sort((a, b) => a[0] - b[0]);
  assert.deepEqual(originRanges, [[-20, 0], [0, 20]]);
});

test('solid mirror reflected reflects body in place without boolean union across origin and offset planes', () => {
  const ctx = picked(rectanglePart(20, 10, 8)); // X: [0, 20]
  const baseVol = ctx.bodies[0].volume;

  // Reflect across YZ at X = 25 -> single body at [30, 50]
  const refOffset = mirror.build!(ctx, { plane: 'yz', at: 25, result: 'reflected' });
  const evOffset = evaluateDoc(refOffset, refOffset.nodes.length - 1);
  assert.ok(evOffset.ok, evOffset.ok ? '' : evOffset.error.title);
  assert.equal(evOffset.bodies.length, 1);
  assert.ok(Math.abs(evOffset.bodies[0].volume - baseVol) < 1e-2);
  assert.ok(Math.abs(evOffset.bodies[0].mesh.bounds.min[0] - 30) < 1e-3);
  assert.ok(Math.abs(evOffset.bodies[0].mesh.bounds.max[0] - 50) < 1e-3);

  // Reflect across origin XY at Z = 0 -> single body at Z [-8, 0]
  const refOrigin = mirror.build!(ctx, { plane: 'xy', at: 0, result: 'reflected' });
  const evOrigin = evaluateDoc(refOrigin, refOrigin.nodes.length - 1);
  assert.ok(evOrigin.ok, evOrigin.ok ? '' : evOrigin.error.title);
  assert.equal(evOrigin.bodies.length, 1);
  assert.ok(Math.abs(evOrigin.bodies[0].mesh.bounds.min[2] - -8) < 1e-3);
  assert.ok(Math.abs(evOrigin.bodies[0].mesh.bounds.max[2] - 0) < 1e-3);
});

test('sheet-metal mirror keeps combined and reflected-only options and refuses separate', () => {
  const sheetDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] }),
    { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 1.5, kFactor: 0.44 },
  );
  const ctx = picked(sheetDoc);
  const resultField = mirror.fields!(ctx).find(f => f.key === 'result');
  assert.ok(resultField && resultField.kind === 'choice');
  assert.deepEqual(resultField.options.map(o => o.value), ['combined', 'reflected']);
  assert.throws(
    () => mirror.build!(ctx, { plane: 'yz', at: 0, result: 'separate' }),
    /non-sheet body/i,
  );
});
