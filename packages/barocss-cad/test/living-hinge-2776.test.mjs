import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '../dist/index.js';

function partOf(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
}

function plateDoc(hingeFeature) {
  return [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-45, -25], max: [45, 25] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 3 },
    hingeFeature,
  ];
}

test('living-hinge staggered through-cut produces one strict watertight solid with reduced volume (#2776)', () => {
  const base = partOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-45, -25], max: [45, 25] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 3 },
  ]);
  const res = partOf(plateDoc({
    id: 'hinge',
    kind: 'living-hinge',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    pattern: 'staggered',
    hingeLength: 42,
    hingeWidth: 20,
    slitWidth: 1.2,
    slitPitch: 3.0,
    bridgeWidth: 3.0,
    angle: 0,
  }));
  assert.equal(res.outputs.length, 1);
  const out = res.outputs[0];
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('; '));
  const baseVol = brepMassProperties(base.outputs[0].brep, 1).volume;
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(vol < baseVol - 100, `through slits must remove measurable volume (got ${vol} vs ${baseVol})`);
  assert.ok(vol > baseVol * 0.65, `flexure bridges must keep solid connected (got ${vol} vs ${baseVol})`);
});

test('living-hinge edge-notching staggered hinge spans full plate width cleanly (#2776)', () => {
  const res = partOf(plateDoc({
    id: 'hinge',
    kind: 'living-hinge',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    pattern: 'staggered',
    hingeLength: 52,
    hingeWidth: 18,
    slitWidth: 1.0,
    slitPitch: 3.0,
    bridgeWidth: 3.5,
  }));
  const report = checkBrep(res.outputs[0].brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('; '));
  assert.equal(res.outputs[0].brep.bodies.length, 1);
});

test('living-hinge supports straight and lattice patterns plus partial depth and rotation (#2776)', () => {
  for (const pattern of ['straight', 'lattice']) {
    const res = partOf(plateDoc({
      id: 'hinge',
      kind: 'living-hinge',
      target: 'plate',
      face: 'plate.top',
      center: [0, 0],
      pattern,
      hingeLength: 40,
      hingeWidth: 16,
      slitWidth: 1.0,
      slitPitch: 2.8,
      bridgeWidth: 2.5,
      depth: 1.8,
      angle: 15,
    }));
    const report = checkBrep(res.outputs[0].brep, { strict: true });
    assert.equal(report.valid, true, `${pattern}: ${report.issues.join('; ')}`);
  }
});

test('living-hinge works on non-Z vertical planar wall via general B-rep cutter path (#2776)', () => {
  const res = partOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-4, -30], max: [4, 30] },
    { id: 'wall', kind: 'extrude', sketch: 'sk', height: 50 },
    {
      id: 'hinge',
      kind: 'living-hinge',
      target: 'wall',
      face: 'wall.side1',
      center: [0, 25],
      pattern: 'staggered',
      hingeLength: 36,
      hingeWidth: 12,
      slitWidth: 1.2,
      slitPitch: 3.5,
      bridgeWidth: 3.0,
      depth: 2.5,
    },
  ]);
  const report = checkBrep(res.outputs[0].brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('; '));
});

test('living-hinge rejects invalid pitch or off-face center cleanly (#2776)', () => {
  assert.throws(() => partOf(plateDoc({
    id: 'hinge',
    kind: 'living-hinge',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    pattern: 'staggered',
    hingeLength: 36,
    hingeWidth: 20,
    slitWidth: 2.0,
    slitPitch: 2.1,
    bridgeWidth: 3.0,
  })), /slitPitch/);

  assert.throws(() => partOf(plateDoc({
    id: 'hinge',
    kind: 'living-hinge',
    target: 'plate',
    face: 'plate.top',
    center: [200, 200],
    pattern: 'staggered',
    hingeLength: 36,
    hingeWidth: 20,
    slitWidth: 1.2,
    slitPitch: 3.0,
    bridgeWidth: 3.0,
  })), /overlap/);
});
