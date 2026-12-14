import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import {
  buildEquationSurface3D,
  buildMedialAxisVCarve,
} from '../src/index.ts';
import { ringToPrimitives } from '../src/explode-text.ts';

function pointInRing(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const hit = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-30) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

test('#3813 [1]: ringToPrimitives preserves full circles with 2π ± ε sweep without deleting the arc', () => {
  const TAU = Math.PI * 2;
  for (const sweep of [TAU + 1e-12, -(TAU + 1e-12), TAU, -TAU, TAU - 5e-7]) {
    const prims = ringToPrimitives([
      { kind: 'arc', c: [10, 20], r: 8, t0: 0.3, sweep },
    ]);
    assert.ok(prims.length >= 2, `full circle sweep=${sweep} must split into >= 2 valid arcs, got ${prims.length}`);
    let totalSweep = 0;
    for (let i = 0; i < prims.length; i++) {
      const p = prims[i];
      assert.equal(p.kind, 'arc');
      const next = prims[(i + 1) % prims.length];
      assert.ok(
        Math.hypot(p.end[0] - next.start[0], p.end[1] - next.start[1]) < 1e-9,
        'adjacent full-circle sub-arcs must connect continuously',
      );
      totalSweep += 4 * Math.atan(p.bulge);
    }
    assert.ok(
      Math.abs(Math.abs(totalSweep) - TAU) < 1e-6,
      `expected total sweep ±2π, got ${totalSweep}`,
    );
    assert.equal(Math.sign(totalSweep), Math.sign(sweep));
  }
});

test('#3813 [2]: ringToPrimitives validates radius compatibility and recomputes bulge when snapping tiny closing segment after arc', () => {
  // Arc from 0 to pi/2, line back to near (10, 0), plus tiny 5e-5 mm closing line onto exact (10, 0) on circle R=10
  const r = 10;
  const epsAngle = 5e-6; // chord ~5e-5 < MIN_SEG_LEN (1e-4)
  const nearEnd = [r * Math.cos(-epsAngle), r * Math.sin(-epsAngle)];
  const primsOnCircle = ringToPrimitives([
    { kind: 'line', a: [r, 0], b: [0, 0] },
    { kind: 'line', a: [0, 0], b: [0, r] },
    { kind: 'arc', c: [0, 0], r, t0: Math.PI / 2, sweep: -Math.PI / 2 - epsAngle },
    { kind: 'line', a: nearEnd, b: [r, 0] },
  ]);
  // Tiny closing segment popped -> preceding arc snapped cleanly to [r, 0] with recomputed bulge!
  const lastArc = primsOnCircle[primsOnCircle.length - 1];
  assert.equal(lastArc.kind, 'arc');
  assert.deepEqual(lastArc.end, [r, 0]);
  const expectedSweep = -Math.PI / 2;
  const actualSweep = 4 * Math.atan(lastArc.bulge);
  assert.ok(
    Math.abs(actualSweep - expectedSweep) < 1e-7,
    `recomputed arc bulge sweep ${actualSweep} must match snapped endpoint sweep ${expectedSweep}`,
  );

  // When firstStart is radially incompatible with the preceding arc (off-circle by 5e-5 > 1e-6*r), must degrade to line!
  const offStart = [r + 5e-5, 0];
  const primsOffCircle = ringToPrimitives([
    { kind: 'line', a: offStart, b: [0, 0] },
    { kind: 'line', a: [0, 0], b: [0, r] },
    { kind: 'arc', c: [0, 0], r, t0: Math.PI / 2, sweep: -Math.PI / 2 },
    { kind: 'line', a: [r, 0], b: offStart },
  ]);
  const lastFallback = primsOffCircle[primsOffCircle.length - 1];
  assert.equal(lastFallback.kind, 'line', 'radially incompatible snap must fall back to line instead of corrupt arc');
  assert.deepEqual(lastFallback.end, offStart);
});

test('#3700 [1]: buildMedialAxisVCarve creates ~90 mm medial spine & exact volume on 100x10 mm slot', () => {
  const slot = [
    [0, 0],
    [100, 0],
    [100, 10],
    [0, 10],
  ];
  const res = buildMedialAxisVCarve({
    id: 'slot_100x10',
    contours: [slot],
    vBitAngleDeg: 90,
  });
  assert.equal(res.valid, true, `strict B-Rep failed: ${JSON.stringify(res.checkReport.issues)}`);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.sharpCornerCount, 4);
  assert.ok(Math.abs(res.maxCarveDepthMM - 5) < 0.15, `expected depth ~5 mm, got ${res.maxCarveDepthMM}`);

  const interiorSpine = res.medialSpine.filter((n) => !n.isSharpCornerTip && n.carveDepthMM >= 4.5);
  assert.ok(interiorSpine.length >= 10, `expected continuous medial spine (>=10 nodes), got ${interiorSpine.length}`);
  const xs = interiorSpine.map((n) => n.point2D[0]);
  const spineSpanX = Math.max(...xs) - Math.min(...xs);
  assert.ok(spineSpanX >= 84, `expected ~90 mm spine span along X, got ${spineSpanX.toFixed(2)} mm`);

  // Exact analytic volume of 100x10 90-deg V-groove = 2250 + 166.67 = 2416.67 mm³ (old pyramid bug gave 1666.7!)
  const exactVol = 2250 + (100 * 5) / 3;
  const relErr = Math.abs(res.removedVolumeEstimateMM3 - exactVol) / exactVol;
  assert.ok(
    relErr < 0.03,
    `expected volume near ${exactVol.toFixed(1)} mm³ (<3% err), got ${res.removedVolumeEstimateMM3.toFixed(1)} mm³ (${(relErr * 100).toFixed(2)}%)`,
  );
});

test('#3700 [2]: buildMedialAxisVCarve handles non-convex L-glyph and holed O-glyph without exterior/hole intrusion', () => {
  // 1. Non-convex L-shape (10 mm stroke width, 40 mm horizontal arm, 40 mm vertical arm)
  const lGlyph = [
    [0, 0],
    [40, 0],
    [40, 10],
    [10, 10],
    [10, 40],
    [0, 40],
  ];
  const lRes = buildMedialAxisVCarve({
    id: 'l_glyph',
    contours: [lGlyph],
    vBitAngleDeg: 90,
  });
  assert.equal(lRes.valid, true, `L-glyph strict B-Rep failed: ${JSON.stringify(lRes.checkReport.issues)}`);
  assert.ok(lRes.maxCarveDepthMM > 4.5 && lRes.maxCarveDepthMM < 7.5, `L-glyph max depth out of range: ${lRes.maxCarveDepthMM}`);
  // Verify EVERY triangle centroid lies strictly inside the L-glyph (none in exterior [10..40]x[10..40] notch!)
  const lPos = lRes.troughMesh.positions;
  const lIdx = lRes.troughMesh.indices;
  for (let t = 0; t < lIdx.length; t += 3) {
    const a = lIdx[t] * 3, b = lIdx[t + 1] * 3, c = lIdx[t + 2] * 3;
    const cx = (lPos[a] + lPos[b] + lPos[c]) / 3;
    const cy = (lPos[a + 1] + lPos[b + 1] + lPos[c + 1]) / 3;
    assert.equal(pointInRing(cx, cy, lGlyph), true, `L-glyph triangle centroid (${cx.toFixed(2)}, ${cy.toFixed(2)}) escaped contour`);
  }

  // 2. Holed O-glyph: 40x40 outer square with 20x20 inner square hole (10 mm wall thickness ->
  // straight-wall depth 5 mm, exact maximal inscribed corner circle radius 10*(2 - sqrt(2)) ≈ 5.8579 mm)
  const oOuter = [
    [0, 0],
    [40, 0],
    [40, 40],
    [0, 40],
  ];
  const oHole = [
    [10, 10],
    [10, 30],
    [30, 30],
    [30, 10],
  ];
  const oRes = buildMedialAxisVCarve({
    id: 'o_glyph',
    contours: [oOuter, oHole],
    vBitAngleDeg: 90,
  });
  assert.equal(oRes.valid, true, `O-glyph strict B-Rep failed: ${JSON.stringify(oRes.checkReport.issues)}`);
  const exactCornerMaxDepth = 10 * (2 - Math.SQRT2); // ≈ 5.85786 mm (tangent to outer corner & inner corner)
  assert.ok(
    Math.abs(oRes.maxCarveDepthMM - exactCornerMaxDepth) < 0.2,
    `O-glyph corner max depth must be ~${exactCornerMaxDepth.toFixed(3)} mm (not 20 mm!), got ${oRes.maxCarveDepthMM}`,
  );
  // Mid-arm spine nodes along x=20 (y in [0..10] or [30..40]) must have straight-wall depth ≈ 5.0 mm
  const midArmNodes = oRes.medialSpine.filter(
    (n) => !n.isSharpCornerTip && n.point2D[0] >= 15 && n.point2D[0] <= 25,
  );
  assert.ok(midArmNodes.length >= 2, 'O-glyph must have medial spine nodes along top/bottom straight arms');
  for (const n of midArmNodes) {
    assert.ok(Math.abs(n.carveDepthMM - 5) < 0.25, `straight-arm depth must be ~5 mm, got ${n.carveDepthMM}`);
  }

  const oPos = oRes.troughMesh.positions;
  const oIdx = oRes.troughMesh.indices;
  for (let t = 0; t < oIdx.length; t += 3) {
    const a = oIdx[t] * 3, b = oIdx[t + 1] * 3, c = oIdx[t + 2] * 3;
    const cx = (oPos[a] + oPos[b] + oPos[c]) / 3;
    const cy = (oPos[a + 1] + oPos[b + 1] + oPos[c + 1]) / 3;
    assert.equal(pointInRing(cx, cy, oOuter), true, `O-glyph triangle escaped outer contour`);
    assert.equal(pointInRing(cx, cy, oHole), false, `O-glyph triangle intruded into inner hole at (${cx.toFixed(2)}, ${cy.toFixed(2)})`);
  }

  // Exact integral of d(x,y) over 40x40 minus 20x20 square ring is ~3050 mm³ (well below solid 40x40 pyramid 10667 mm³!)
  assert.ok(
    oRes.removedVolumeEstimateMM3 > 2800 && oRes.removedVolumeEstimateMM3 < 3400,
    `O-glyph volume expected ~3050 mm³, got ${oRes.removedVolumeEstimateMM3.toFixed(1)} mm³`,
  );
});

test('#3700 [3]: vcarveMapTo3D offsets continuously across nz = 0 on vertical/overhanging cylindrical NURBS surface', () => {
  // Cylinder surface whose outward normal crosses nz = 0 smoothly (u in [-0.6, 0.6] rad -> z = R*sin(u) crosses 0)
  // du = (-R*sin(u), 0, R*cos(u)), dv = (0, 1, 0) => du x dv = (-R*cos(u), 0, -R*sin(u)) points INWARD toward axis!
  // With flipNormal: true, normal points OUTWARD (+cos(u), 0, +sin(u)), so -depth*n carves strictly INWARD (radius < R)!
  const R = 30;
  const cylWall = buildEquationSurface3D({
    id: 'vertical_cyl_wall',
    coordSystem: 'parametric',
    xExpr: `${R} * cos(u)`,
    yExpr: 'v',
    zExpr: `${R} * sin(u)`,
    uRange: [-0.6, 0.6],
    vRange: [0, 40],
    toleranceMM: 0.02,
  });
  assert.equal(cylWall.valid, true);

  const bar = [
    [0, 0],
    [30, 0],
    [30, 8],
    [0, 8],
  ];
  const engravedInward = buildMedialAxisVCarve({
    id: 'cyl_engrave_in',
    contours: [bar],
    vBitAngleDeg: 90,
    maxDepthMM: 2,
    targetSurface: { kind: 'nurbs', surface: cylWall.surface, flipNormal: true },
  });
  assert.equal(engravedInward.valid, true);

  const spineNodes = engravedInward.medialSpine.filter((n) => !n.isSharpCornerTip && n.carveDepthMM > 1.0);
  assert.ok(spineNodes.length >= 4);
  let hasNegZ = false;
  let hasPosZ = false;
  for (const node of spineNodes) {
    const [px, , pz] = node.point3D;
    if (pz < -1) hasNegZ = true;
    if (pz > 1) hasPosZ = true;
    const rad = Math.hypot(px, pz);
    assert.ok(
      rad < R - 0.5,
      `spine node at z=${pz.toFixed(2)} must carve strictly inward (r=${rad.toFixed(3)} < ${R - 0.5}) without nz=0 sign flip`,
    );
  }
  assert.equal(hasNegZ && hasPosZ, true, 'spine must span both sides of nz = 0 equator');

  // Default flipNormal=false offsets consistently to the opposite side (all radii > R + 0.5, zero flip across nz = 0)
  const engravedOpposite = buildMedialAxisVCarve({
    id: 'cyl_engrave_out',
    contours: [bar],
    vBitAngleDeg: 90,
    maxDepthMM: 2,
    targetSurface: { kind: 'nurbs', surface: cylWall.surface },
  });
  for (const node of engravedOpposite.medialSpine.filter((n) => !n.isSharpCornerTip && n.carveDepthMM > 1.0)) {
    const rad = Math.hypot(node.point3D[0], node.point3D[2]);
    assert.ok(rad > R + 0.5, `expected coherent outward offset across nz=0, got r=${rad.toFixed(3)}`);
  }
});

test('#3700 [4]: buildEquationSurface3D merges periodic seams and collapses degenerate poles to pass checkBrep({ strict: true })', () => {
  // 1. Full 2π closed cylindrical surface
  const cyl = buildEquationSurface3D({
    id: 'full_cyl_eq',
    coordSystem: 'cylindrical',
    rExpr: '20',
    zExpr: 'v',
    uRange: [0, Math.PI * 2],
    vRange: [0, 30],
    angleUnit: 'rad',
    toleranceMM: 0.05,
  });
  assert.equal(cyl.valid, true, `full cylinder checkBrep failed: ${JSON.stringify(cyl.checkReport.issues)}`);
  assert.equal(checkBrep(cyl.brep, { strict: true }).valid, true);
  assert.equal(cyl.brep.vertices.length, 2, 'full cylinder must merge seam endpoints into 2 shared vertices');
  assert.equal(cyl.brep.edges.length, 3, 'full cylinder must have 2 circular rims + 1 shared seam edge');
  assert.equal(cyl.brep.shells[0].closed, false, 'open-ended cylinder sheet must remain closed=false');

  // 2. Full closed sphere (u in [0, 2π], v in [0, π]) with both north & south poles collapsed
  const sph = buildEquationSurface3D({
    id: 'full_sphere_eq',
    coordSystem: 'spherical',
    rExpr: '15',
    uRange: [0, Math.PI * 2],
    vRange: [0, Math.PI],
    angleUnit: 'rad',
    toleranceMM: 0.05,
  });
  assert.equal(sph.valid, true, `full sphere checkBrep failed: ${JSON.stringify(sph.checkReport.issues)}`);
  assert.equal(checkBrep(sph.brep, { strict: true }).valid, true);
  assert.equal(sph.brep.vertices.length, 2, 'full sphere must collapse poles into 2 pole vertices');
  assert.equal(sph.brep.edges.length, 1, 'full sphere must omit zero-length pole edges and share 1 meridian seam edge');
  assert.equal(sph.brep.shells[0].closed, true, 'full sphere with all seam edges paired must mark shell closed=true');

  // 3. Full closed torus (both u and v periodic over [0, 2π])
  const tor = buildEquationSurface3D({
    id: 'full_torus_eq',
    coordSystem: 'parametric',
    xExpr: '(20 + 6 * cos(v)) * cos(u)',
    yExpr: '(20 + 6 * cos(v)) * sin(u)',
    zExpr: '6 * sin(v)',
    uRange: [0, Math.PI * 2],
    vRange: [0, Math.PI * 2],
    toleranceMM: 0.08,
  });
  assert.equal(tor.valid, true, `full torus checkBrep failed: ${JSON.stringify(tor.checkReport.issues)}`);
  assert.equal(checkBrep(tor.brep, { strict: true }).valid, true);
  assert.equal(tor.brep.vertices.length, 1, 'full doubly-periodic torus must merge all 4 corners into 1 vertex');
  assert.equal(tor.brep.edges.length, 2, 'full doubly-periodic torus must have 2 shared periodic seam edges');
  assert.equal(tor.brep.shells[0].closed, true, 'full torus must mark shell closed=true');
});
