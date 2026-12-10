import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import {
  explodeBreps,
  explodeProjectionItems,
  inspectBreps,
  projectGeometry,
  renderVisualDiff,
} from '../src/index.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function makeBox(w: number, d: number, h: number, holeRadius?: number) {
  const features: CadPartDocument['features'] = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'b', kind: 'extrude', sketch: 's', height: h },
  ];
  if (holeRadius !== undefined) {
    features.push({ id: 'h', kind: 'hole', target: 'b', center: [w / 2, d / 2], radius: holeRadius });
  }
  return evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs.map(o => o.brep);
}

test('renderVisualDiff returns zero diff on identical B-reps and deterministic non-zero diff on edits (#926)', async () => {
  const before = makeBox(40, 24, 10);
  const afterHole = makeBox(40, 24, 10, 6);
  const afterWider = makeBox(52, 24, 10);

  const same = await renderVisualDiff(before, before, { cellSize: 256 });
  assert.equal(same.changedPixelRatio, 0);
  assert.equal(same.addedPixels, 0);
  assert.equal(same.removedPixels, 0);
  assert.equal(same.modifiedDepthPixels, 0);
  assert.deepEqual(same.addedFaces, []);
  assert.deepEqual(same.removedFaces, []);

  const holeDiffA = await renderVisualDiff(before, afterHole, { cellSize: 256 });
  const holeDiffB = await renderVisualDiff(before, afterHole, { cellSize: 256 });
  assert.equal(sha(holeDiffA.png), sha(holeDiffB.png), 'visual diff PNG must be deterministic');
  assert.ok(holeDiffA.removedPixels > 0, `expected removed pixels from through-hole: ${JSON.stringify(holeDiffA.views.top)}`);
  assert.ok(holeDiffA.changedPixelRatio > 0 && holeDiffA.changedPixelRatio < 0.5);
  assert.ok(holeDiffA.addedFaces.some(f => f.startsWith('h.')), `expected new hole wall face in addedFaces: ${JSON.stringify(holeDiffA.addedFaces)}`);

  const widerDiff = await renderVisualDiff(before, afterWider, { cellSize: 256 });
  assert.ok(widerDiff.addedPixels > 0, 'widening the box must produce added green pixels');
  assert.equal(widerDiff.removedPixels, 0);
});

test('explodeBreps and explodeProjectionItems separate multi-part assemblies cleanly without mutating inputs (#926)', () => {
  const doc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'left', kind: 'extrude', sketch: 's1', height: 10 },
      { id: 's2', kind: 'sketch', profile: 'rectangle', min: [20, 0], max: [40, 20] },
      { id: 'right', kind: 'extrude', sketch: 's2', height: 10 },
    ],
  };
  const evaluated = evaluateCadPart(doc);
  const breps = evaluated.outputs.map(o => o.brep);
  const snapshotBefore = JSON.stringify(breps);

  const { breps: exploded, offsets } = explodeBreps(breps, { explodeFactor: 1.0 });
  assert.equal(JSON.stringify(breps), snapshotBefore, 'source B-reps must not be mutated');
  assert.equal(offsets.length, 2);
  assert.ok(offsets[0][0] < 0 && offsets[1][0] > 0, `expected outward X separation: ${JSON.stringify(offsets)}`);

  const items = evaluated.outputs.map(o => ({ id: o.id, kind: 'brep' as const, brep: o.brep }));
  const explodedItems = explodeProjectionItems(items, { explodeFactor: 0.75 });
  const projOrig = projectGeometry(items, { view: 'front' });
  const projExpl = projectGeometry(explodedItems, { view: 'front' });
  const origWidth = projOrig.views[0].projection.max[0] - projOrig.views[0].projection.min[0];
  const explWidth = projExpl.views[0].projection.max[0] - projExpl.views[0].projection.min[0];
  assert.ok(explWidth > origWidth + 10, `exploded assembly width (${explWidth}) should exceed assembled width (${origWidth})`);
});

test('inspectBreps clipPlane exposes internal bore face otherwise occluded from the front (#926)', async () => {
  const doc: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'block', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'bore', kind: 'hole', target: 'block', center: [20, 15], radius: 6 },
    ],
  };
  const breps = evaluateCadPart(doc).outputs.map(o => o.brep);

  const uncut = await inspectBreps(breps, {
    views: [{ id: 'front', view: { toward: [0, -1, 0], up: [0, 0, 1] } }],
    cellSize: 300,
    shading: 'shaded',
  });
  assert.ok(!uncut.views.front.visibleFaces.some(f => f.startsWith('bore.')), 'uncut front view should not see internal bore wall');

  // Keep points with -y <= -15 (i.e. y >= 15), slicing away the front half of the block.
  const clipped = await inspectBreps(breps, {
    views: [{ id: 'front', view: { toward: [0, -1, 0], up: [0, 0, 1] } }],
    cellSize: 300,
    shading: 'shaded',
    clipPlane: { normal: [0, -1, 0], offset: -15 },
  });
  assert.ok(clipped.views.front.visibleFaces.some(f => f.startsWith('bore.')), `clipped front view should expose internal bore wall: ${JSON.stringify(clipped.views.front.visibleFaces)}`);
  assert.notEqual(sha(uncut.png), sha(clipped.png));
});
