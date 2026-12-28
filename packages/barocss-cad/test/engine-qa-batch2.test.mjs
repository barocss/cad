import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkAssemblyInterference,
  evaluateCadPart,
  measureMinClearance,
  prismaticFromProfile,
  revolveProfile,
  solveAssemblyMates3D,
  solveGcs2D,
  transformBrep,
  extrudeProfileWithHoles,
} from '../dist/index.js';
import {
  makeCwPolygon2D,
  makeLShapePolygon2D,
  makeUShapePolygon2D,
} from './helpers/adversarial-fixtures.mjs';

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

test('multi-shell disjoint bodies, non-convex U/L (CW), thin slivers, and ULP-kissing curved pairs classify interference accurately', () => {
  // 1. Disjoint 12-tick circular ring (shells.length === 12): overlapping 2 deg vs staggered 15 deg vs SE(3) rotated
  const mk12 = degOff => {
    const feats = [];
    for (let k = 0; k < 12; k++) {
      const a = (k * 30 + degOff) * Math.PI / 180;
      const c = Math.cos(a), s = Math.sin(a);
      feats.push({
        id: `sk${k}`, kind: 'sketch', profile: 'polygon',
        points: [
          [20 * c + 2 * s, 20 * s - 2 * c],
          [30 * c + 2 * s, 30 * s - 2 * c],
          [30 * c - 2 * s, 30 * s + 2 * c],
          [20 * c - 2 * s, 20 * s + 2 * c],
        ],
      });
      feats.push({ id: `t${k}`, kind: 'extrude', sketch: `sk${k}`, from: 0, height: 5 });
      if (k === 1) feats.push({ id: 'u1', kind: 'union', target: 't0', tool: 't1' });
      else if (k > 1) feats.push({ id: `u${k}`, kind: 'union', target: `u${k - 1}`, tool: `t${k}` });
    }
    return evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: feats }).outputs[0].brep;
  };
  const r0 = mk12(0);
  const r2 = mk12(2);
  const r15 = mk12(15);
  assert.equal(r0.shells.length, 12);
  const clr12Ov = measureMinClearance(r0, r2);
  assert.equal(clr12Ov.interfering, true);
  assert.equal(clr12Ov.minClearanceMm, 0);
  const vol12Ov = brepMassProperties(booleanAnalytic(r0, r2, 'intersection', { id: 'ix12' }), 1).volume;
  assert.ok(vol12Ov > 1871 && vol12Ov < 1872.5, `expected ~1871.78 mm^3, got ${vol12Ov}`);

  const clr12Stagger = measureMinClearance(r0, r15);
  assert.equal(clr12Stagger.interfering, false);
  assert.ok(Math.abs(clr12Stagger.minClearanceMm - 1.2552682433) < 1e-4, `got ${clr12Stagger.minClearanceMm}`);

  const se3 = { matrix: [0.8, -0.6, 0, 0.48, 0.64, -0.6, 0.36, 0.48, 0.8], offset: [150, -80, 45] };
  const clr12Se3 = measureMinClearance(transformBrep(r0, se3), transformBrep(r2, se3));
  assert.equal(clr12Se3.interfering, true);
  assert.equal(clr12Se3.minClearanceMm, 0);

  // 2. Non-convex U-shape & L-shape (including CW winding) coplanar overlaps
  const extrudePoly = (pts, h, dx = 0) => evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'polygon', points: pts.map(([x, y]) => [x + dx, y]) },
      { id: 'e', kind: 'extrude', sketch: 's', from: 0, height: h },
    ],
  }).outputs[0].brep;
  for (const [label, pts, expectedVol] of [
    ['U-ccw', makeUShapePolygon2D(), 13100],
    ['U-cw', makeCwPolygon2D(makeUShapePolygon2D()), 13100],
    ['L-ccw', makeLShapePolygon2D(), 6600],
    ['L-cw', makeCwPolygon2D(makeLShapePolygon2D()), 6600],
  ]) {
    const a = extrudePoly(pts, 10, 0);
    const b = extrudePoly(pts, 10, 1);
    const clr = measureMinClearance(a, b);
    assert.equal(clr.interfering, true, `${label} must detect interference`);
    assert.equal(clr.minClearanceMm, 0, `${label} clearance must be 0`);
    const vol = brepMassProperties(booleanAnalytic(a, b, 'intersection', { id: label }), 1).volume;
    assert.ok(Math.abs(vol - expectedVol) < 1e-6, `${label} vol ${vol} vs ${expectedVol}`);
  }

  // 3. Thin 0.01 mm coplanar sliver overlap vs flush 0 mm contact
  const box = (x0, x1, id) => extrudeProfileWithHoles({
    id,
    outer: [{ kind: 'line', start: [x0, 0] }, { kind: 'line', start: [x1, 0] }, { kind: 'line', start: [x1, 20] }, { kind: 'line', start: [x0, 20] }],
    from: 0, height: 20,
  });
  const sA = box(0, 20, 'sa');
  const sB = box(19.99, 39.99, 'sb');
  const clrSliver = measureMinClearance(sA, sB);
  assert.equal(clrSliver.interfering, true);
  assert.equal(clrSliver.minClearanceMm, 0);
  const volSliver = brepMassProperties(booleanAnalytic(sA, sB, 'intersection', { id: 'slv' }), 1).volume;
  assert.ok(Math.abs(volSliver - 4) < 1e-6, `sliver vol ${volSliver} vs 4`);
  const clrFlush = measureMinClearance(sA, box(20, 40, 'sf'));
  assert.equal(clrFlush.interfering, false);
  assert.equal(clrFlush.minClearanceMm, 0);

  // 4. Kissing torus elbow + cylinder spool (exact 0 and ULP 1e-13 mm overlap): fast exact non-interfering exit
  const elbow = revolveProfile({
    id: 'el',
    profile: [
      { kind: 'arc', start: [27.9 + 18, 0], center: [27.9, 0], direction: 'ccw' },
      { kind: 'arc', start: [27.9 - 18, 0], center: [27.9, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 90,
  });
  const spool = extrudeProfileWithHoles({
    id: 'sp',
    outer: [
      { kind: 'arc', start: [18, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [-18, 0], center: [0, 0], direction: 'ccw' },
    ],
    from: 0, height: 40,
  });
  // elbow sits in x >= 0, z >= 0 with cap on z = 0 centered at (27.9, 0, 0); align spool flush on z <= 0 with 1e-13 mm ULP shift
  const spoolUlp = transformBrep(spool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [27.9, 0, -40 + 1e-13] });
  const t0 = performance.now();
  const clrElbow = measureMinClearance(elbow, spoolUlp, { exactCurvedBoolean: true });
  const dtElbow = performance.now() - t0;
  assert.equal(clrElbow.interfering, false);
  assert.equal(clrElbow.minClearanceMm, 0);
  assert.equal(clrElbow.exactBooleanChecked, true);
  assert.equal(clrElbow.exactIntersectionVolumeMm3, 0);
  assert.ok(dtElbow < 100, `ULP-kissing elbow+spool should skip booleanAnalytic (<100ms), got ${dtElbow.toFixed(1)}ms`);
});
