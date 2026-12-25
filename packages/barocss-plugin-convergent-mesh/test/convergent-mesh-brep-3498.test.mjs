import test from 'node:test';
import assert from 'node:assert/strict';

import { exportStep, extrudeProfileWithHoles, tessellateBrep } from '@barocss/cad';
import {
  meshToBrep,
  applyConvergentMeshFeature,
} from '../src/index.ts';

function makeBoxScanMesh(sx = 30, sy = 20, sz = 16, noiseAmp = 0.01) {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const raw = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, hy, -hz],
    [-hx, hy, -hz],
    [-hx, -hy, hz],
    [hx, -hy, hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  const positions = raw.map((p, i) => [
    p[0] + Math.sin(i * 7.3) * noiseAmp,
    p[1] + Math.cos(i * 5.1) * noiseAmp,
    p[2] + Math.sin(i * 3.7) * noiseAmp,
  ]);
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    3, 0, 4, 3, 4, 7,
  ];
  return { id: 'noisy_box_scan', positions, indices };
}

function makeCylinderScanMesh(radius = 10, height = 24, segs = 32, noiseAmp = 0.01) {
  const positions = [];
  const indices = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    const r0 = radius + Math.sin(i * 11.1) * noiseAmp;
    const r1 = radius + Math.cos(i * 13.7) * noiseAmp;
    positions.push([r0 * Math.cos(a), r0 * Math.sin(a), 0]);
    positions.push([r1 * Math.cos(a), r1 * Math.sin(a), height]);
  }
  for (let i = 0; i < segs; i++) {
    const next = (i + 1) % segs;
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = next * 2;
    const t1 = b1 + 1;
    indices.push(b0, b1, t1, b0, t1, t0);
  }
  return { id: 'noisy_cyl_scan', positions, indices };
}

function makeSphereScanMesh(radius = 14, uSegs = 20, vSegs = 12, noiseAmp = 0.01) {
  const positions = [];
  const indices = [];
  for (let j = 0; j <= vSegs; j++) {
    const phi = -0.42 * Math.PI + (0.84 * Math.PI * j) / vSegs;
    for (let i = 0; i < uSegs; i++) {
      const theta = (2 * Math.PI * i) / uSegs;
      const r = radius + Math.sin(i * 5 + j * 7) * noiseAmp;
      positions.push([
        r * Math.cos(phi) * Math.cos(theta),
        r * Math.cos(phi) * Math.sin(theta),
        r * Math.sin(phi),
      ]);
    }
  }
  for (let j = 0; j < vSegs; j++) {
    for (let i = 0; i < uSegs; i++) {
      const next = (i + 1) % uSegs;
      const a = j * uSegs + i;
      const b = j * uSegs + next;
      const c = (j + 1) * uSegs + next;
      const d = (j + 1) * uSegs + i;
      indices.push(a, b, c, a, c, d);
    }
  }
  return { id: 'noisy_sphere_scan', positions, indices };
}

test('meshToBrep segments noisy box scan into 6 planes (< 0.05 mm RMS), synthesizes Extrude, and exports STEP (#3498)', () => {
  const boxScan = makeBoxScanMesh(30, 20, 16, 0.01);
  const res = meshToBrep(boxScan, { distanceToleranceMM: 0.05, synthesizeFeatureTree: true });

  assert.equal(res.regions.length, 6);
  assert.ok(res.regions.every((r) => r.primitive.kind === 'plane'));
  assert.ok(
    res.overallRmsDeviationMM < 0.05,
    `expected < 0.05 mm RMS, got ${res.overallRmsDeviationMM.toFixed(5)} mm`,
  );
  assert.equal(res.strictCheck.valid, true);
  assert.ok(res.synthesizedFeatures.some((f) => f.kind === 'extrude'));

  const step = exportStep(res.brep);
  assert.ok(step.includes('ISO-10303-21'));
});

test('meshToBrep fits noisy cylinder and sphere scans with exact radius and < 0.05 mm RMS (#3498)', () => {
  const cylScan = makeCylinderScanMesh(10, 24, 32, 0.01);
  const cylRes = meshToBrep(cylScan, { distanceToleranceMM: 0.05 });
  const cylReg = cylRes.regions.find((r) => r.primitive.kind === 'cylinder');
  assert.ok(cylReg, 'expected cylinder primitive fit');
  assert.ok(Math.abs(cylReg.primitive.radius - 10) < 0.05, `radius=${cylReg.primitive.radius}`);
  assert.ok(cylRes.overallRmsDeviationMM < 0.05);
  assert.equal(cylRes.strictCheck.valid, true);

  const sphScan = makeSphereScanMesh(14, 20, 12, 0.01);
  const sphRes = meshToBrep(sphScan, { distanceToleranceMM: 0.05 });
  const sphReg = sphRes.regions.find((r) => r.primitive.kind === 'sphere');
  assert.ok(sphReg, 'expected sphere primitive fit');
  assert.ok(Math.abs(sphReg.primitive.radius - 14) < 0.05, `radius=${sphReg.primitive.radius}`);
  assert.ok(sphRes.overallRmsDeviationMM < 0.05);
  assert.ok(sphRes.synthesizedFeatures.some((f) => f.kind === 'revolve'));
});

test('Convergent B-Rep x Mesh datum-plane cut, mounting boss, and bolt hole stay watertight with analytic tags (#3498)', () => {
  const boxScan = makeBoxScanMesh(30, 20, 16, 0);

  const cutRes = applyConvergentMeshFeature(boxScan, {
    kind: 'datum-plane-cut',
    id: 'top_datum_cut',
    origin: [0, 0, 4],
    normal: [0, 0, 1],
  });
  assert.equal(cutRes.watertight, true, `open edges: ${cutRes.openBoundaryEdgeCount}`);
  assert.equal(cutRes.analyticFaceGroupCount, 1);
  assert.ok(cutRes.removedTriangleCount > 0);
  assert.ok(cutRes.addedTriangleCount >= 4);
  assert.equal(cutRes.mesh.faceGroups[1].analyticKind, 'plane');

  const bossRes = applyConvergentMeshFeature(cutRes.mesh, {
    kind: 'mounting-boss',
    id: 'm6_boss',
    origin: [0, 0, 4],
    axis: [0, 0, 1],
    radius: 5,
    height: 8,
  });
  assert.equal(bossRes.watertight, true, `open edges: ${bossRes.openBoundaryEdgeCount}`);
  assert.equal(bossRes.analyticFaceGroupCount, 3);
  assert.ok(bossRes.mesh.faceGroups.some((g) => g.groupId === 'top_datum_cut' && g.analyticKind === 'plane'));
  assert.ok(bossRes.mesh.faceGroups.some((g) => g.analyticKind === 'cylinder' && g.radius === 5));

  const holeRes = applyConvergentMeshFeature(bossRes.mesh, {
    kind: 'cylindrical-hole',
    id: 'm3_bolt_hole',
    origin: [0, 0, 4],
    axis: [0, 0, 1],
    radius: 1.6,
    depth: 8,
  });
  assert.equal(holeRes.watertight, true);
  assert.ok(holeRes.mesh.faceGroups.some((g) => g.analyticKind === 'cylinder' && g.radius === 1.6));
});

test('Convergent mesh and meshToBrep reject invalid inputs with [INVALID_INPUT] (#3498)', () => {
  assert.throws(() => meshToBrep({ positions: [[0, 0, 0]], indices: [0, 0, 0] }), /\[INVALID_INPUT\]/);
  const box = makeBoxScanMesh(10, 10, 10, 0);
  assert.throws(
    () =>
      applyConvergentMeshFeature(box, {
        kind: 'mounting-boss',
        origin: [0, 0, 0],
        axis: [0, 0, 1],
        radius: -2,
        height: 5,
      }),
    /\[INVALID_INPUT\]/,
  );
});

test('#5177: chained applyConvergentMeshFeature preserves all prior analytic faceGroups and meshToBrep classifies 2-ring cylinders (H/R <= 1.05) as cylinders', () => {
  const toScanMesh = (id, brep) => {
    const t = tessellateBrep(brep, { segmentsPerQuarter: 8 });
    const positions = [];
    for (let i = 0; i < t.positions.length; i += 3) {
      positions.push([t.positions[i], t.positions[i + 1], t.positions[i + 2]]);
    }
    return { id, positions, indices: Array.from(t.indices) };
  };

  // 1) Chained datum-plane-cut -> mounting-boss -> cylindrical-hole preserves all prior analytic faceGroups
  const box = extrudeProfileWithHoles({
    id: 'box',
    outer: [
      { kind: 'line', start: [-30, -20] },
      { kind: 'line', start: [30, -20] },
      { kind: 'line', start: [30, 20] },
      { kind: 'line', start: [-30, 20] },
    ],
    holes: [],
    height: 24,
  });
  const s1 = applyConvergentMeshFeature(toScanMesh('scan', box), {
    kind: 'datum-plane-cut', id: 'datum_A', origin: [0, 0, 20], normal: [0, 0, 1],
  });
  const s2 = applyConvergentMeshFeature(s1.mesh, {
    kind: 'mounting-boss', id: 'boss_1', origin: [-15, 0, 18], axis: [0, 0, 1], radius: 8, height: 10,
  });
  const s3 = applyConvergentMeshFeature(s2.mesh, {
    kind: 'cylindrical-hole', id: 'bore_1', origin: [-15, 0, -2], axis: [0, 0, 1], radius: 4, depth: 34,
  });
  assert.equal(s3.watertight, true, `open edges: ${s3.openBoundaryEdgeCount}`);
  assert.equal(s3.analyticFaceGroupCount, 4);
  const groupIds = s3.mesh.faceGroups.map((g) => g.groupId);
  assert.ok(groupIds.includes('datum_A'), `missing datum_A in ${groupIds.join(', ')}`);
  assert.ok(groupIds.includes('boss_1_cylinder'), `missing boss_1_cylinder in ${groupIds.join(', ')}`);
  assert.ok(groupIds.includes('boss_1_caps'), `missing boss_1_caps in ${groupIds.join(', ')}`);
  assert.ok(groupIds.includes('bore_1_cylinder'), `missing bore_1_cylinder in ${groupIds.join(', ')}`);
  const coveredTris = s3.mesh.faceGroups.reduce((sum, g) => sum + g.triangleCount, 0);
  assert.equal(coveredTris, s3.mesh.indices.length / 3);

  // 2) 2-ring hollow cylinder (outer R=30, inner R=12, H=25, H/R = 0.833 <= 1.05) must NOT classify as spheres
  const arcCircle = (r, dir) => [
    { kind: 'arc', start: [r, 0], center: [0, 0], direction: dir },
    { kind: 'arc', start: [-r, 0], center: [0, 0], direction: dir },
  ];
  const hollowCyl = extrudeProfileWithHoles({
    id: 'hc',
    outer: arcCircle(30, 'ccw'),
    holes: [arcCircle(12, 'cw')],
    height: 25,
  });
  const m2b = meshToBrep(toScanMesh('hc_scan', hollowCyl), { synthesizeFeatureTree: true });
  assert.equal(m2b.strictCheck.valid, true);
  assert.equal(
    m2b.regions.filter((r) => r.primitive.kind === 'sphere').length,
    0,
    '2-ring cylinder must never be misclassified as a circumscribed sphere',
  );
  const cylRegions = m2b.regions.filter((r) => r.primitive.kind === 'cylinder');
  assert.ok(cylRegions.some((r) => Math.abs(r.primitive.radius - 30) < 1e-3), 'outer R=30 cylinder detected');
  assert.ok(cylRegions.some((r) => Math.abs(r.primitive.radius - 12) < 1e-3), 'inner R=12 bore cylinder detected');
  assert.equal(
    m2b.synthesizedFeatures.filter((f) => f.kind === 'revolve').length,
    0,
    'no spurious sphere revolve features synthesized',
  );
});
