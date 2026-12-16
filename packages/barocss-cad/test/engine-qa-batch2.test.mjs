import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromPrismatic,
  checkAssemblyInterference,
  evaluateCadPart,
  measureMinClearance,
  prismaticFromProfile,
  solveAssemblyMates3D,
  solveGcs2D,
} from '../dist/index.js';

test('#4199: evaluateCadPart hole refuses consuming or splitting solid body with HOLE_SIZE', () => {
  const mkDoc = radius => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'h', kind: 'hole', target: 'box', face: 'box.top', center: [20, 15], radius },
    ],
  });
  // Case 1: Ø100 consumes the entire 40x30x10 block
  assert.throws(() => evaluateCadPart(mkDoc(50)), /HOLE_SIZE/);
  // Case 2: Ø35 splits the 40x30x10 block into 2 disconnected pieces
  assert.throws(() => evaluateCadPart(mkDoc(17.5)), /HOLE_SIZE/);
  // Control: Ø10 leaves 1 valid solid body
  const ok = evaluateCadPart(mkDoc(5));
  assert.equal(ok.outputs.length, 1);
  assert.equal(ok.outputs[0].brep.bodies.length, 1);
});

test('#4204 & #4209: solveGcs2D rejects NaN constraint/radius inputs and degenerate zero-length symmetry axis', () => {
  // #4204: NaN distance value must NOT report converged=true, maxResidual=0
  const nanRes = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 10, y: 0 },
    ],
    constraints: [
      { id: 'f0', kind: 'fixed', pointId: 'p0', x: 0, y: 0 },
      { id: 'd1', kind: 'distance', pointA: 'p0', pointB: 'p1', value: Number.NaN },
    ],
  });
  assert.equal(nanRes.converged, false);
  assert.equal(nanRes.status, 'conflicting');
  assert.ok(!Number.isFinite(nanRes.maxResidual) || nanRes.maxResidual > 0);
  assert.ok(nanRes.conflictingConstraintIds.includes('d1'));
  assert.ok(nanRes.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)), 'must not propagate NaN to finite points');

  // #4209: Zero-length degenerate symmetry axis must NOT report converged=true for asymmetric points
  const symRes = solveGcs2D({
    points: [
      { id: 'a0', x: 0, y: 0 },
      { id: 'a1', x: 0, y: 0 },
      { id: 'p1', x: 5, y: 3 },
      { id: 'p2', x: -2, y: 4 },
    ],
    lines: [{ id: 'axis', startPointId: 'a0', endPointId: 'a1' }],
    constraints: [
      { id: 'fa0', kind: 'fixed', pointId: 'a0', x: 0, y: 0 },
      { id: 'fa1', kind: 'fixed', pointId: 'a1', x: 0, y: 0 },
      { id: 'sym', kind: 'symmetric', pointA: 'p1', pointB: 'p2', axisLineId: 'axis' },
    ],
  });
  assert.equal(symRes.converged, false);
  assert.equal(symRes.status, 'conflicting');
  assert.ok(symRes.maxResidual > 0);
  assert.ok(symRes.conflictingConstraintIds.includes('sym'));
});

test('#4212: measureMinClearance and checkAssemblyInterference detect coplanar 50% partial overlap', () => {
  const box = (x0, x1, tag) => brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [x0, 0] },
      { kind: 'line', start: [x1, 0] },
      { kind: 'line', start: [x1, 20] },
      { kind: 'line', start: [x0, 20] },
    ],
    height: 20,
    from: 0,
    tag,
  }), { id: tag });

  const b1 = box(0, 20, 'a');
  const b2 = box(10, 30, 'b'); // 10x20x20 = 4000 mm^3 coplanar overlap
  const clr = measureMinClearance(b1, b2);
  assert.equal(clr.interfering, true);
  assert.equal(clr.minClearanceMm, 0);

  const rep = checkAssemblyInterference([{ id: 'A', brep: b1 }, { id: 'B', brep: b2 }]);
  assert.equal(rep.hasInterference, true);
  assert.equal(rep.interferingPairCount, 1);

  // Control: flush side-by-side contact (x=[0..20] and x=[20..40]) must NOT report interference
  const bFlush = box(20, 40, 'c');
  const clrFlush = measureMinClearance(b1, bFlush);
  assert.equal(clrFlush.interfering, false);
  assert.equal(clrFlush.minClearanceMm, 0);
});

test('#4215: solveAssemblyMates3D rejects NaN poses/distances and zero-vector normals', () => {
  const nanPos = solveAssemblyMates3D({
    bodies: [
      { id: 'base', position: [0, 0, 0], fixed: true },
      { id: 'flange', position: [Number.NaN, 0, 0] },
    ],
    mates: [{
      id: 'm1', kind: 'coincident-plane',
      bodyA: 'base', pointA: [0, 0, 0], normalA: [0, 0, 1],
      bodyB: 'flange', pointB: [0, 0, 0], normalB: [0, 0, -1],
      orientation: 'anti-aligned',
    }],
  });
  assert.equal(nanPos.converged, false);
  assert.equal(nanPos.status, 'conflicting');
  assert.ok(nanPos.conflictingMateIds.includes('m1'));

  const nanDist = solveAssemblyMates3D({
    bodies: [
      { id: 'base', position: [0, 0, 0], fixed: true },
      { id: 'flange', position: [10, 0, 0] },
    ],
    mates: [{
      id: 'm2', kind: 'distance',
      bodyA: 'base', pointA: [0, 0, 0],
      bodyB: 'flange', pointB: [0, 0, 0],
      value: Number.NaN,
    }],
  });
  assert.equal(nanDist.converged, false);
  assert.equal(nanDist.status, 'conflicting');
  assert.ok(nanDist.conflictingMateIds.includes('m2'));

  const zeroNormal = solveAssemblyMates3D({
    bodies: [
      { id: 'base', position: [0, 0, 0], fixed: true },
      { id: 'flange', position: [10, 5, 3] },
    ],
    mates: [{
      id: 'm3', kind: 'coincident-plane',
      bodyA: 'base', pointA: [0, 0, 0], normalA: [0, 0, 0],
      bodyB: 'flange', pointB: [0, 0, 0], normalB: [0, 0, 1],
    }],
  });
  assert.equal(zeroNormal.converged, false);
  assert.equal(zeroNormal.status, 'conflicting');
  assert.ok(zeroNormal.conflictingMateIds.includes('m3'));
});
