import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { inspectBreps } from '../src/inspect.js';

function makePlateWithHole() {
  const doc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 24] },
      { id: 'p', kind: 'extrude', sketch: 's', height: 10 },
      { id: 'h', kind: 'hole', target: 'p', center: [20, 12], radius: 5 },
    ],
  };
  return evaluateCadPart(doc).outputs.map(o => o.brep);
}

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('inspectBreps produces deterministic 1000x1000 PNG with Set-of-Mark face+edge labels and shading (#925)', async () => {
  const breps = makePlateWithHole();
  const res1 = await inspectBreps(breps, {
    shading: 'shaded',
    labels: 'both',
    highlightFaces: ['p.top'],
  });
  const res2 = await inspectBreps(breps, {
    shading: 'shaded',
    labels: 'both',
    highlightFaces: ['p.top'],
  });

  assert.equal(res1.width, 1000);
  assert.equal(res1.height, 1000);
  assert.equal(sha(res1.png), sha(res2.png), 'inspection PNG must be bit-for-bit deterministic');
  assert.ok(Object.values(res1.legend).includes('p.top'), `expected p.top in face legend: ${JSON.stringify(res1.legend)}`);
  assert.ok(Object.keys(res1.edgeLegend).length > 0, 'expected Set-of-Mark E1..En edge labels');
  assert.ok(Object.keys(res1.edgeLegend).every(k => /^E\d+$/.test(k)));
  assert.deepEqual(Object.keys(res1.views), ['front', 'top', 'right', 'iso']);
  assert.ok(res1.views.top.visibleFaces.includes('p.top'));
  assert.ok(res1.views.top.visibleEdges.length > 0);
  assert.ok(res1.views.top.mmPerPx > 0);
});

test('inspectBreps supports single custom camera and is safely re-entrant under concurrent Promise.all calls (#925)', async () => {
  const breps = makePlateWithHole();
  const camA = { position: [120, -160, 100] as const, target: [20, 12, 5] as const, up: [0, 0, 1] as const };
  const camB = { position: [-120, 160, 100] as const, target: [20, 12, 5] as const, up: [0, 0, 1] as const };

  const [seqA, seqB] = [
    await inspectBreps(breps, { camera: camA, cellSize: 320, shading: 'shaded', labels: 'faces' }),
    await inspectBreps(breps, { camera: camB, cellSize: 320, shading: 'flat', labels: 'edges' }),
  ];
  const [parA, parB] = await Promise.all([
    inspectBreps(breps, { camera: camA, cellSize: 320, shading: 'shaded', labels: 'faces' }),
    inspectBreps(breps, { camera: camB, cellSize: 320, shading: 'flat', labels: 'edges' }),
  ]);

  assert.equal(parA.width, 320);
  assert.equal(parA.height, 320);
  assert.equal(sha(parA.png), sha(seqA.png), 'concurrent call A must match sequential output');
  assert.equal(sha(parB.png), sha(seqB.png), 'concurrent call B must match sequential output');
  assert.notEqual(sha(parA.png), sha(parB.png));
});

test('inspectBreps supports sixViews 3x2 sheet and validates camera/view limits (#2958)', async () => {
  const breps = makePlateWithHole();
  const res = await inspectBreps(breps, { sixViews: true, cellSize: 200, shading: 'shaded', labels: 'faces' });
  assert.equal(res.width, 600);
  assert.equal(res.height, 400);
  assert.deepEqual(Object.keys(res.views), ['front', 'back', 'top', 'bottom', 'right', 'left']);

  await assert.rejects(
    () => inspectBreps(breps, { camera: { position: [0, 0, 100], target: [0, 0, 0], up: [0, 0, 1] } }),
    /parallel/i,
  );
});

test('inspectBreps supports rectangular cellWidth/cellHeight viewports (with and without clipPlane) (#5907)', async () => {
  const breps = makePlateWithHole();
  const cam = { position: [120, -160, 100] as const, target: [20, 12, 5] as const, up: [0, 0, 1] as const };
  const rect = await inspectBreps(breps, {
    camera: cam,
    cellWidth: 400,
    cellHeight: 300,
    shading: 'flat',
    labels: 'none',
    frameCells: false,
  });
  assert.equal(rect.width, 400);
  assert.equal(rect.height, 300);
  assert.ok(rect.views.camera.visibleFaces.length > 0);

  const clippedRect = await inspectBreps(breps, {
    camera: cam,
    cellWidth: 400,
    cellHeight: 300,
    shading: 'shaded',
    labels: 'none',
    frameCells: false,
    clipPlane: { normal: [0, 0, 1], offset: 5 },
  });
  assert.equal(clippedRect.width, 400);
  assert.equal(clippedRect.height, 300);
  assert.notEqual(sha(rect.png), sha(clippedRect.png));
});
