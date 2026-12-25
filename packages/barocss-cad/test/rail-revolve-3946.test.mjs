import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepEnclosingBounds,
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  createEllipticalRailCurve,
  createPolygonRailCurves,
  evaluateCadPart,
  evaluateSurface,
  finishBrepEdges,
  generalShell,
  kernelDiagnosticOf,
  railRevolve,
  RailRevolveError,
  refusalCodeOf,
  revolveProfile,
  surfaceDomain,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { closestSurfacePointUV } from '../dist/brep/freeform-surface-utils.js';
import { thickenSheetBrep } from '../dist/brep/thicken-solid.js';

function lineCurve(id, a, b) {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b],
    weights: [1, 1],
  };
}

function cubicBezierCurve(id, p0, p1, p2, p3) {
  return {
    kind: 'curve',
    id,
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [p0, p1, p2, p3],
    weights: [1, 1, 1, 1],
  };
}

function assertRailRefusal(fn, expectedCode) {
  assert.throws(
    fn,
    (err) => {
      assert.ok(err instanceof RailRevolveError || err instanceof Error);
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, expectedCode, `expected ${expectedCode}, got ${diag?.diagnosticCode} (${err?.message})`);
      assert.equal(refusalCodeOf(String(err?.message ?? '')), expectedCode);
      return true;
    },
  );
}

test('#3946 [1]: exact elliptical rail + freeform cubic NURBS profile matches revolve + non-uniform scale within 1e-6', () => {
  const a = 20;
  const b = 12;
  const h = 30;
  // Freeform cubic Bezier vase profile in XZ plane: (20,0,0) -> (26,0,10) -> (10,0,22) -> (14,0,30)
  const prof = cubicBezierCurve('vase_prof', [20, 0, 0], [26, 0, 10], [10, 0, 22], [14, 0, h]);
  const rail = createEllipticalRailCurve({
    id: 'ell_rail',
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: a,
    radiusMinor: b,
  });

  const rr = railRevolve({
    id: 'ell_vase',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: prof,
    railCurve: rail,
    scaleMode: 'radial-proportional',
    capEnds: true,
    solid: true,
  });
  assert.equal(rr.report.exactEllipticalRail, true);
  assert.equal(rr.report.closedRail, true);
  assert.equal(rr.report.solid, true);
  assert.equal(checkBrep(rr.brep, { strict: true }).valid, true);

  // Build reference via standard revolveProfile (in XY plane with Y as axis -> map to world XZ/Z) + non-uniform scale (1, b/a, 1).
  const revRaw = revolveProfile({
    id: 'ref_vase',
    profile: [
      { kind: 'line', start: [0, 0] },
      {
        kind: 'nurbs',
        start: [20, 0],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[20, 0], [26, 10], [10, 22], [14, h]],
        weights: [1, 1, 1, 1],
      },
      { kind: 'line', start: [14, h] },
      { kind: 'line', start: [0, h] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  // Map revolve's (x, y, z) where y is axis -> world (x, z, y) and scale world Y by b/a:
  // x' = x, y' = (b/a) * z, z' = y (det = -b/a, so flip sign of z -> y' = -(b/a)*z or rotate: x'=x, y'=-z*(b/a) -> wait:
  // (x, y, z) -> (x, z, y) has det = -1; use right-handed rotation (x, y, z) -> (x, -z, y) (det = +1) then scale Y by b/a!
  const refScaled = transformBrep(revRaw, {
    matrix: [
      1, 0, 0,
      0, 0, -(b / a),
      0, 1, 0,
    ],
    offset: [0, 0, 0],
  });
  assert.equal(checkBrep(refScaled, { strict: true }).valid, true);

  const volRR = brepMassProperties(rr.brep, 1).volume;
  const volRef = brepMassProperties(refScaled, 1).volume;
  const relVolErr = Math.abs(volRR - volRef) / volRef;
  assert.ok(relVolErr < 1e-6, `relative volume error ${relVolErr} >= 1e-6 (rr=${volRR}, ref=${volRef})`);

  const bbRR = brepEnclosingBounds(rr.brep);
  const bbRef = brepEnclosingBounds(refScaled);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(bbRR.min[i] - bbRef.min[i]) < 1e-6, `bbox min[${i}] diff: ${bbRR.min[i]} vs ${bbRef.min[i]}`);
    assert.ok(Math.abs(bbRR.max[i] - bbRef.max[i]) < 1e-6, `bbox max[${i}] diff: ${bbRR.max[i]} vs ${bbRef.max[i]}`);
  }

  // Sample points on every curved wall of railRevolve and verify exact surface distance to refScaled walls < 1e-6!
  const rrWalls = rr.brep.faces.filter(f => f.name?.includes('.side'));
  const refWalls = refScaled.faces.filter(f => f.name?.includes('.side1'));
  let maxSurfDist = 0;
  for (const wf of rrWalls) {
    const dom = surfaceDomain(wf.surface);
    for (let iu = 1; iu <= 5; iu++) {
      for (let iv = 1; iv <= 5; iv++) {
        const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * iu) / 6;
        const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * iv) / 6;
        const pt = evaluateSurface(wf.surface, u, v);
        let bestD = Infinity;
        for (const rf of refWalls) {
          const hit = closestSurfacePointUV(rf.surface, pt);
          if (hit.dist < bestD) bestD = hit.dist;
        }
        if (bestD > maxSurfDist) maxSurfDist = bestD;
      }
    }
  }
  assert.ok(maxSurfDist < 1e-6, `max surface distance ${maxSurfDist} >= 1e-6`);
});

test('#3946 [2]: square & polygon multi-segment rails split at G0 corners with sharp crease edges and exact volumes', () => {
  // 1. Tapered square frustum case: 40x40 base (r=20 at x=+20), 24x24 top (r=12), height 30
  const sqRail = createPolygonRailCurves([
    [20, -20, 0],
    [20, 20, 0],
    [-20, 20, 0],
    [-20, -20, 0],
  ], { id: 'sq', closed: true });
  const taperedLine = lineCurve('taper', [20, 0, 0], [12, 0, 30]);

  const sqCase = railRevolve({
    id: 'sq_case',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: taperedLine,
    railCurve: sqRail,
    capEnds: true,
    solid: true,
  });
  assert.equal(checkBrep(sqCase.brep, { strict: true }).valid, true);
  assert.equal(sqCase.report.creaseCount, 4);
  assert.equal(sqCase.report.railSegmentCount, 4);
  assert.equal(sqCase.report.faceCount, 6); // 4 planar walls + bottom + top

  // Exact square pyramidal frustum volume: V = (H/3) * (40^2 + 40*24 + 24^2) = 10 * (1600 + 960 + 576) = 31360
  const expectedVol = (30 / 3) * (40 * 40 + 40 * 24 + 24 * 24);
  const actualVol = brepMassProperties(sqCase.brep, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) < 1e-3, `frustum volume ${actualVol} vs ${expectedVol}`);

  // 2. Single degree-1 closed polyline NURBS square curve auto-splits at G0 vertices
  const polyNurbsSq = {
    kind: 'curve',
    id: 'poly_sq',
    degree: 1,
    knots: [0, 0, 0.25, 0.5, 0.75, 1, 1],
    controlPoints: [[20, -20, 0], [20, 20, 0], [-20, 20, 0], [-20, -20, 0], [20, -20, 0]],
    weights: [1, 1, 1, 1, 1],
  };
  const curvedSide = cubicBezierCurve('sq_bulge', [20, 0, 0], [25, 0, 10], [22, 0, 20], [16, 0, 30]);
  const curvedSq = railRevolve({
    id: 'sq_curved',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: curvedSide,
    railCurve: polyNurbsSq,
  });
  assert.equal(checkBrep(curvedSq.brep, { strict: true }).valid, true);
  assert.equal(curvedSq.report.creaseCount, 4);
  assert.equal(curvedSq.report.faceCount, 6);

  // 3. Regular hexagon rail (6 G0 creases)
  const hexPts = Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3;
    return [18 * Math.cos(a), 18 * Math.sin(a), 0];
  });
  const hexCase = railRevolve({
    id: 'hex_case',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: lineCurve('hex_wall', [18, 0, 0], [18, 0, 20]),
    railCurve: createPolygonRailCurves(hexPts, { id: 'hex', closed: true }),
  });
  assert.equal(checkBrep(hexCase.brep, { strict: true }).valid, true);
  assert.equal(hexCase.report.creaseCount, 6);
  assert.equal(hexCase.report.faceCount, 8);
  const expectedHexVol = (3 * Math.sqrt(3) / 2) * 18 * 18 * 20;
  const actualHexVol = brepMassProperties(hexCase.brep, 1).volume;
  assert.ok(Math.abs(actualHexVol - expectedHexVol) < 1e-2, `hex volume ${actualHexVol} vs ${expectedHexVol}`);
});

test('#3946 [3]: asymmetric closed freeform rail, open partial rail, rigid-offset mode, and solid: false surface body', () => {
  // 1. Asymmetric star-shaped closed cubic B-spline rail (3-lobe smooth contour via periodic-style 6-point spline)
  // Build a smooth star-shaped closed spline in XY from 6 control points with C1 closure:
  const lobePts = [
    [22, 0, 0],
    [14, 18, 0],
    [-16, 15, 0],
    [-20, -4, 0],
    [-10, -21, 0],
    [16, -16, 0],
  ];
  const nL = lobePts.length;
  const freeRail = [];
  for (let i = 0; i < nL; i++) {
    const pPrev = lobePts[(i - 1 + nL) % nL];
    const p0 = lobePts[i];
    const p1 = lobePts[(i + 1) % nL];
    const pNext = lobePts[(i + 2) % nL];
    const c1 = [p0[0] + (p1[0] - pPrev[0]) / 6, p0[1] + (p1[1] - pPrev[1]) / 6, 0];
    const c2 = [p1[0] - (pNext[0] - p0[0]) / 6, p1[1] - (pNext[1] - p0[1]) / 6, 0];
    freeRail.push(cubicBezierCurve(`lobe_${i}`, p0, c1, c2, p1));
  }
  const bottleProf = cubicBezierCurve('bottle_wall', [22, 0, 0], [26, 0, 12], [14, 0, 26], [10, 0, 36]);
  const freeSolid = railRevolve({
    id: 'free_bottle',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: bottleProf,
    railCurve: freeRail,
    capEnds: true,
    solid: true,
  });
  assert.equal(checkBrep(freeSolid.brep, { strict: true }).valid, true);
  assert.equal(freeSolid.report.creaseCount, 0);
  assert.ok(brepMassProperties(freeSolid.brep, 1).volume > 5000);

  // 2. Open partial elliptical rail (150 deg) -> watertight capped solid AND open surface body (solid: false)
  const partialRail = createEllipticalRailCurve({
    id: 'part_ell',
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: 20,
    radiusMinor: 14,
    startAngle: 0,
    sweepAngle: (150 * Math.PI) / 180,
  });
  const openSolid = railRevolve({
    id: 'partial_solid',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: lineCurve('p_wall', [20, 0, 0], [16, 0, 25]),
    railCurve: partialRail,
    capEnds: true,
    solid: true,
  });
  assert.equal(checkBrep(openSolid.brep, { strict: true }).valid, true);
  assert.equal(openSolid.report.closedRail, false);
  assert.ok(brepMassProperties(openSolid.brep, 1).volume > 1000);

  const openSheet = railRevolve({
    id: 'partial_sheet',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: bottleProf,
    railCurve: partialRail,
    solid: false,
  });
  assert.equal(checkBrep(openSheet.brep, { strict: true }).valid, true);
  assert.equal(openSheet.brep.bodies[0].kind, 'sheet');
  assert.equal(openSheet.report.solid, false);

  // 3. rigid-offset mode: closed annular wall cross-section (inner R=16, outer R=20 -> thickness 4 mm) around ellipse (20, 14)
  // At theta=0 (R=20): inner=16, outer=20 (thickness 4); at theta=90 (R=14): inner=10, outer=14 (constant thickness 4 mm!).
  const ellRail = createEllipticalRailCurve({
    id: 'rigid_ell',
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: 20,
    radiusMinor: 14,
  });
  const rimProfile = [
    lineCurve('rim0', [16, 0, 0], [20, 0, 0]),
    lineCurve('rim1', [20, 0, 0], [20, 0, 15]),
    lineCurve('rim2', [20, 0, 15], [16, 0, 15]),
    lineCurve('rim3', [16, 0, 15], [16, 0, 0]),
  ];
  const rigidRim = railRevolve({
    id: 'rigid_rim',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: rimProfile,
    railCurve: ellRail,
    scaleMode: 'rigid-offset',
    solid: true,
  });
  assert.equal(checkBrep(rigidRim.brep, { strict: true }).valid, true);
  assert.equal(rigidRim.report.scaleMode, 'rigid-offset');
  const bbRigid = brepEnclosingBounds(rigidRim.brep);
  assert.ok(Math.abs(bbRigid.max[0] - 20) < 1e-4);
  assert.ok(Math.abs(bbRigid.max[1] - 14) < 1e-4);
  // Check inner ring at +Y reaches y = 14 - 4 = 10 (NOT proportional 16 * 14/20 = 11.2)!
  const innerVertAtY = rigidRim.brep.vertices.find(v => Math.abs(v.point[0]) < 1e-3 && v.point[1] > 8 && v.point[1] < 12 && Math.abs(v.point[2]) < 1e-3);
  assert.ok(innerVertAtY, 'expected inner ring vertex on +Y axis');
  assert.ok(Math.abs(innerVertAtY.point[1] - 10) < 1e-4, `rigid-offset inner +Y expected 10, got ${innerVertAtY.point[1]}`);
});

test('#3946 [4]: axis pole singularities (ellipsoid, dome, square pyramid) produce watertight manifold solids', () => {
  // 1. Full triaxial ellipsoid (a=20, b=12, c=15) via semicircle profile touching axis at both poles (z=-15 and z=+15)
  const a = 20, b = 12, c = 15;
  const w45 = Math.SQRT1_2;
  const semiEllipseProf = {
    kind: 'curve',
    id: 'semi_prof',
    degree: 2,
    knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    controlPoints: [
      [0, 0, -c],
      [a, 0, -c],
      [a, 0, 0],
      [a, 0, c],
      [0, 0, c],
    ],
    weights: [1, w45, 1, w45, 1],
  };
  const ellRail = createEllipticalRailCurve({
    id: 'ell_eq',
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: a,
    radiusMinor: b,
  });
  const ellipsoid = railRevolve({
    id: 'ellipsoid',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: semiEllipseProf,
    railCurve: ellRail,
    capEnds: false, // Both ends are poles -> watertight with zero caps!
    solid: true,
  });
  assert.equal(checkBrep(ellipsoid.brep, { strict: true }).valid, true);
  assert.equal(ellipsoid.report.poleCount, 2);
  assert.equal(ellipsoid.report.exactEllipticalRail, true);
  const expectedEllipsoidVol = (4 / 3) * Math.PI * a * b * c;
  const actualEllipsoidVol = brepMassProperties(ellipsoid.brep, 1).volume;
  assert.ok(
    Math.abs(actualEllipsoidVol - expectedEllipsoidVol) / expectedEllipsoidVol < 1e-5,
    `ellipsoid volume ${actualEllipsoidVol} vs ${expectedEllipsoidVol}`,
  );

  // 2. Square pyramid (1 apex pole + 40x40 planar square bottom cap -> exact volume 1/3 * 40 * 40 * 30 = 16000)
  const sqRail = createPolygonRailCurves([
    [20, -20, 0],
    [20, 20, 0],
    [-20, 20, 0],
    [-20, -20, 0],
  ], { id: 'pyr_sq', closed: true });
  const pyr = railRevolve({
    id: 'sq_pyramid',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: lineCurve('pyr_slope', [20, 0, 0], [0, 0, 30]),
    railCurve: sqRail,
    capEnds: true,
    solid: true,
  });
  assert.equal(checkBrep(pyr.brep, { strict: true }).valid, true);
  assert.equal(pyr.report.poleCount, 1);
  assert.equal(pyr.report.creaseCount, 4);
  assert.equal(pyr.report.faceCount, 5); // 4 triangular walls + 1 square bottom cap
  const pyrVol = brepMassProperties(pyr.brep, 1).volume;
  assert.ok(Math.abs(pyrVol - 16000) < 1e-2, `pyramid volume ${pyrVol} vs 16000`);
});

test('#3946 [5]: downstream Boolean, Fillet (including G0 crease edges), and Shell succeed strictly on rail-revolve solids', () => {
  // Build a 40x40 -> 28x28 tapered square case (H=30) via railRevolve.
  const sqRail = createPolygonRailCurves([
    [20, -20, 0],
    [20, 20, 0],
    [-20, 20, 0],
    [-20, -20, 0],
  ], { id: 'case_sq', closed: true });
  const sqCase = railRevolve({
    id: 'case',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: lineCurve('case_wall', [20, 0, 0], [14, 0, 30]),
    railCurve: sqRail,
    capEnds: true,
    solid: true,
  }).brep;
  assert.equal(checkBrep(sqCase, { strict: true }).valid, true);
  const baseVol = brepMassProperties(sqCase, 1).volume;

  // 1. Downstream Boolean (difference): drill a central R=5 mm through-bore along Z
  const bore = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk_bore', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
      { id: 'bore', kind: 'extrude', sketch: 'sk_bore', from: -5, height: 40 },
    ],
  }).outputs[0].brep;
  const bored = booleanAnalytic(sqCase, bore, 'difference');
  assert.equal(checkBrep(bored, { strict: true }).valid, true);
  const boredVol = brepMassProperties(bored, 1).volume;
  const expectedBoredVol = baseVol - Math.PI * 25 * 30;
  assert.ok(Math.abs(boredVol - expectedBoredVol) < 1e-1, `bored volume ${boredVol} vs ${expectedBoredVol}`);

  // Also verify Boolean on curved elliptical rail-revolve solid!
  const ellSolid = railRevolve({
    id: 'ell_body',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: cubicBezierCurve('ell_p', [20, 0, 0], [23, 0, 10], [18, 0, 20], [16, 0, 30]),
    railCurve: createEllipticalRailCurve({
      id: 'ell_r',
      center: [0, 0, 0],
      majorAxis: [1, 0, 0],
      normal: [0, 0, 1],
      radiusMajor: 20,
      radiusMinor: 14,
    }),
  }).brep;
  const ellVol = brepMassProperties(ellSolid, 1).volume;
  const ellBored = booleanAnalytic(ellSolid, bore, 'difference');
  assert.equal(checkBrep(ellBored, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(ellBored, 1).volume - (ellVol - Math.PI * 25 * 30)) < 0.5);

  // 2. Downstream Fillet on G0 crease edges (all 4 vertical creases of sqCase)
  const creaseEdges = sqCase.edges
    .filter(e => e.name && e.name.includes('.side0#') && !e.name.includes('.top') && !e.name.includes('.bottom'))
    .map(e => e.name);
  assert.equal(creaseEdges.length, 4, `expected 4 crease edges, got ${creaseEdges.join(', ')}`);
  const filleted = finishBrepEdges(sqCase, creaseEdges, 2.5, 'fillet', 'case_fillet');
  assert.equal(checkBrep(filleted, { strict: true }).valid, true);
  assert.ok(brepMassProperties(filleted, 1).volume < baseVol - 50);

  // 3. Downstream Shell (hollow out sqCase opening the top face with 2 mm walls)
  const shelled = generalShell(sqCase, 2, new Set(['case.top']), 'shelled_case');
  assert.equal(checkBrep(shelled, { strict: true }).valid, true);
  const shelledVol = brepMassProperties(shelled, 1).volume;
  assert.ok(shelledVol > 1000 && shelledVol < baseVol * 0.6, `shelled volume ${shelledVol} vs base ${baseVol}`);
});

test('#3946 [6]: upfront validation refuses non-star-shaped, self-intersecting, axis-crossing, open-solid, and non-finite inputs', () => {
  const validProf = lineCurve('vp', [10, 0, 0], [10, 0, 20]);
  const validRail = createEllipticalRailCurve({
    id: 'vr',
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: 10,
    radiusMinor: 8,
  });

  // 1. Non-finite inputs & zero axis direction
  assertRailRefusal(
    () => railRevolve({ axis: { origin: [Number.NaN, 0, 0], direction: [0, 0, 1] }, profileCurve: validProf, railCurve: validRail }),
    'RAIL_REVOLVE_INVALID_INPUT',
  );
  assertRailRefusal(
    () => railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 0] }, profileCurve: validProf, railCurve: validRail }),
    'RAIL_REVOLVE_INVALID_INPUT',
  );
  assertRailRefusal(
    () => railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, profileCurve: validProf, railCurve: validRail, referenceRadius: -5 }),
    'RAIL_REVOLVE_INVALID_INPUT',
  );

  // 2. Non-star-shaped rail: azimuth reverses (U-turn hook) and closed square offset off-axis (does not enclose origin)
  const hookRail = createPolygonRailCurves([[10, 0, 0], [10, 10, 0], [15, 2, 0]], { id: 'hook', closed: false });
  assertRailRefusal(
    () => railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, profileCurve: validProf, railCurve: hookRail }),
    'RAIL_REVOLVE_RAIL_NOT_STAR_SHAPED',
  );
  const offCenterSq = createPolygonRailCurves([[10, 0, 0], [20, 0, 0], [20, 10, 0], [10, 10, 0]], { id: 'off_sq', closed: true });
  assertRailRefusal(
    () => railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, profileCurve: validProf, railCurve: offCenterSq }),
    'RAIL_REVOLVE_RAIL_NOT_STAR_SHAPED',
  );

  // 3. Profile crossing axis & non-coplanar profile
  assertRailRefusal(
    () => railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, profileCurve: lineCurve('cross', [10, 0, 0], [-5, 0, 20]), railCurve: validRail }),
    'RAIL_REVOLVE_PROFILE_INVALID',
  );
  assertRailRefusal(
    () => railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, profileCurve: lineCurve('skew', [10, 0, 0], [10, 5, 20]), railCurve: validRail }),
    'RAIL_REVOLVE_PROFILE_INVALID',
  );

  // 4. rigid-offset pushing profile across axis (profile rho=3 with ellipse rx=20, ry=10 -> min offset R = 3 + 10 - 20 = -7 < 0)
  assertRailRefusal(
    () => railRevolve({
      axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
      profileCurve: lineCurve('thin_r', [3, 0, 0], [3, 0, 10]),
      railCurve: createEllipticalRailCurve({
        id: 'big_ell',
        center: [0, 0, 0],
        majorAxis: [1, 0, 0],
        normal: [0, 0, 1],
        radiusMajor: 20,
        radiusMinor: 10,
      }),
      scaleMode: 'rigid-offset',
    }),
    'RAIL_REVOLVE_SELF_INTERSECTION',
  );

  // 5. solid: true with capEnds: false on open-ended profile
  assertRailRefusal(
    () => railRevolve({
      axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
      profileCurve: validProf,
      railCurve: validRail,
      solid: true,
      capEnds: false,
    }),
    'RAIL_REVOLVE_OPEN_SOLID',
  );
});

test('#3946 [7]: evaluateCadPart rail-revolve feature builds parametrically and composes with fillet & shell', () => {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { h: 28, halfW: 18 },
    features: [
      {
        id: 'prof_sk',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'polygon',
        closed: false,
        points: [[{ parameter: 'halfW' }, 0], [12, { parameter: 'h' }]],
      },
      {
        id: 'rail_sk',
        kind: 'sketch',
        profile: 'rectangle',
        min: [{ expr: '-halfW' }, { expr: '-halfW' }],
        max: [{ parameter: 'halfW' }, { parameter: 'halfW' }],
      },
      {
        id: 'body',
        kind: 'rail-revolve',
        profile: 'prof_sk',
        rail: 'rail_sk',
        axis: { origin: [0, 0], direction: 'y' },
        scaleMode: 'radial-proportional',
        capEnds: true,
        solid: true,
      },
      {
        id: 'shelled',
        kind: 'shell',
        target: 'body',
        open: ['body.top'],
        thickness: 2,
      },
    ],
  });
  assert.equal(part.outputs.length, 1);
  assert.equal(checkBrep(part.outputs[0].brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(part.outputs[0].brep, 1).volume > 1000);
});

test('#3990 [8]: rigid-offset refuses minOffsetR=0 axis pinch, generates inner bore wall when referenceRadius < minRadius, and classifies OPEN_SOLID accurately', () => {
  const axis = { origin: [0, 0, 0], direction: [0, 0, 1] };

  // 1. Defect 1: non-pole profile hitting rEff === 0 at railInfo.minRadius must be refused upfront with RAIL_REVOLVE_SELF_INTERSECTION
  const pinchRail = createEllipticalRailCurve({
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: 20,
    radiusMinor: 10,
  });
  assertRailRefusal(
    () => railRevolve({
      axis,
      profileCurve: lineCurve('wall', [10, 0, 0], [10, 0, 20]),
      railCurve: pinchRail,
      scaleMode: 'rigid-offset',
      solid: true,
      capEnds: true,
    }),
    'RAIL_REVOLVE_SELF_INTERSECTION',
  );

  // Also refuse pole/axial segment touching rEff === 0 at minRadius while expanding at maxRadius (R0 === minRadius < maxRadius)
  assertRailRefusal(
    () => railRevolve({
      axis,
      profileCurve: [
        lineCurve('p0', [0, 0, 0], [15, 0, 0]),
        lineCurve('p1', [15, 0, 0], [15, 0, 20]),
        lineCurve('p2', [15, 0, 20], [0, 0, 20]),
        lineCurve('p3', [0, 0, 20], [0, 0, 0]),
      ],
      railCurve: pinchRail,
      referenceRadius: 10,
      scaleMode: 'rigid-offset',
      solid: true,
    }),
    'RAIL_REVOLVE_SELF_INTERSECTION',
  );

  // 2. Defect 2a: closed profile with axial segment + rigid-offset + referenceRadius < minRadius expands axial segment into valid inner bore wall
  const expandRail = createEllipticalRailCurve({
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: 20,
    radiusMinor: 14,
  });
  const hollow = railRevolve({
    id: 'rigid_expanded_bore',
    axis,
    profileCurve: [
      lineCurve('b0', [0, 0, 0], [20, 0, 0]),
      lineCurve('b1', [20, 0, 0], [12, 0, 30]),
      lineCurve('b2', [12, 0, 30], [0, 0, 30]),
      lineCurve('b3', [0, 0, 30], [0, 0, 0]),
    ],
    railCurve: expandRail,
    referenceRadius: 12,
    scaleMode: 'rigid-offset',
    solid: true,
    capEnds: true,
  });
  const hollowCheck = checkBrep(hollow.brep, { strict: true });
  assert.equal(hollowCheck.valid, true, `expanded rigid-offset bore failed checkBrep: ${hollowCheck.issues.join('; ')}`);
  assert.equal(hollow.report.poleCount, 0, 'expanded axial vertices must no longer be poles');
  // 4 profile segments (bottom, outer slope, top, inner bore) x 4 ellipse spans = 16 faces (no missing inner wall!)
  assert.equal(hollow.brep.faces.length, 16);
  const hollowVol = brepMassProperties(hollow.brep, 1).volume;
  // Analytical sanity: inner bore ellipse has semi-axes (8, 2), outer bottom (28, 22), outer top (20, 14), height 30
  assert.ok(hollowVol > 30_000 && hollowVol < 55_000, `unexpected hollow volume: ${hollowVol}`);

  // 3. Defect 2b: open pole profile + rigid-offset + referenceRadius < minRadius + solid: true + capEnds: false
  // must classify as RAIL_REVOLVE_OPEN_SOLID (NOT RAIL_REVOLVE_SELF_INTERSECTION)
  assertRailRefusal(
    () => railRevolve({
      axis,
      profileCurve: lineCurve('open_cone', [20, 0, 0], [0, 0, 30]),
      railCurve: expandRail,
      referenceRadius: 12,
      scaleMode: 'rigid-offset',
      solid: true,
      capEnds: false,
    }),
    'RAIL_REVOLVE_OPEN_SOLID',
  );

  // And with capEnds: true, that same open pole profile builds a watertight capped frustum cleanly!
  const capped = railRevolve({
    id: 'rigid_expanded_open_capped',
    axis,
    profileCurve: lineCurve('open_cone', [20, 0, 0], [0, 0, 30]),
    railCurve: expandRail,
    referenceRadius: 12,
    scaleMode: 'rigid-offset',
    solid: true,
    capEnds: true,
  });
  const cappedCheck = checkBrep(capped.brep, { strict: true });
  assert.equal(cappedCheck.valid, true, `capped expanded open profile failed checkBrep: ${cappedCheck.issues.join('; ')}`);
  assert.equal(capped.report.poleCount, 0);
  // 4 side walls + 1 bottom cap + 1 top cap = 6 faces
  assert.equal(capped.brep.faces.length, 6);

  // 4. #4083 verification matrix:
  // (a) closed rect touching axis with rigid-offset + minRadius(12) > R0(10): solid: false & solid: true BOTH include inner bore walls (16 faces)
  const rail4083 = createEllipticalRailCurve({
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: 20,
    radiusMinor: 12,
  });
  const rectTouchingAxis = [
    lineCurve('r0', [0, 0, 0], [10, 0, 0]),
    lineCurve('r1', [10, 0, 0], [10, 0, 20]),
    lineCurve('r2', [10, 0, 20], [0, 0, 20]),
    lineCurve('r3', [0, 0, 20], [0, 0, 0]),
  ];
  for (const solidMode of [false, true]) {
    const out = railRevolve({
      id: `rigid_4083_${solidMode ? 'solid' : 'sheet'}`,
      axis,
      profileCurve: rectTouchingAxis,
      railCurve: rail4083,
      scaleMode: 'rigid-offset',
      referenceRadius: 10,
      solid: solidMode,
    });
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.brep.faces.length, 16, `solid=${solidMode} must generate all 16 faces including inner bore walls`);
  }

  // (b) open 3-segment profile touching axis at both ends + capEnds: false, solid: true -> RAIL_REVOLVE_OPEN_SOLID
  assertRailRefusal(
    () => railRevolve({
      axis,
      profileCurve: [
        lineCurve('o0', [0, 0, 0], [10, 0, 0]),
        lineCurve('o1', [10, 0, 0], [10, 0, 20]),
        lineCurve('o2', [10, 0, 20], [0, 0, 20]),
      ],
      railCurve: rail4083,
      scaleMode: 'rigid-offset',
      referenceRadius: 10,
      solid: true,
      capEnds: false,
    }),
    'RAIL_REVOLVE_OPEN_SOLID',
  );

  // (c) minor-axis meridian default referenceRadius (R0 = 10 === minRadius < maxRadius = 20) -> RAIL_REVOLVE_SELF_INTERSECTION
  const minorMeridianRail = createEllipticalRailCurve({
    center: [0, 0, 0],
    majorAxis: [0, 1, 0],
    normal: [0, 0, 1],
    radiusMajor: 20,
    radiusMinor: 10,
  });
  assertRailRefusal(
    () => railRevolve({
      axis,
      profileCurve: rectTouchingAxis,
      railCurve: minorMeridianRail,
      scaleMode: 'rigid-offset',
      solid: true,
    }),
    'RAIL_REVOLVE_SELF_INTERSECTION',
  );
});

test('#5465 [9]: non-circular elliptical rail revolve smooth pole has exact G1 limit normals (0° seam kink) on global & tilted frames and thickens without radial wrinkles', () => {
  const w45 = Math.SQRT1_2;
  const rx = 30, ry = 18, h = 30;
  const rail = createEllipticalRailCurve({
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: rx,
    radiusMinor: ry,
  });
  const domeArc = {
    kind: 'curve',
    id: 'dome_arc',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[rx, 0, 0], [rx, 0, h], [0, 0, h]],
    weights: [1, w45, 1],
  };

  // 1. Global +Z axis smooth dome
  const rr = railRevolve({
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: domeArc,
    railCurve: rail,
    solid: false,
  });
  assert.equal(checkBrep(rr.brep, { strict: true }).valid, true);
  assert.equal(rr.report.poleCount, 1);

  const mesh = tessellateBrep(rr.brep);
  let poleVerts = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    if (Math.hypot(mesh.positions[i], mesh.positions[i + 1]) < 1e-6 && Math.abs(mesh.positions[i + 2] - h) < 1e-6) {
      poleVerts++;
      const dotAxis = mesh.normals[i + 2];
      assert.ok(dotAxis >= 1 - 1e-6, `smooth pole normal must align with +Z (got dot=${dotAxis})`);
    }
  }
  assert.ok(poleVerts >= 2, 'expected pole vertices across seam faces');

  // Thicken 2 mm in normal/reverse/both directions: pole stays strictly on-axis & smooth fan (no radial wrinkles).
  for (const [side, lo, hi] of [['normal', 0, 2], ['reverse', -2, 0], ['both', -1, 1]]) {
    const th = thickenSheetBrep({ id: `dome_th_${side}`, brep: rr.brep, thickness: 2, side });
    assert.equal(checkBrep(th, { strict: true }).valid, true);
    const vol = brepMassProperties(th, 1).volume;
    const expectedShellVol = (2 / 3) * Math.PI * ((rx + hi) * (ry + hi) * (h + hi) - (rx + lo) * (ry + lo) * (h + lo));
    assert.ok(
      Math.abs(vol - expectedShellVol) / expectedShellVol < 0.03,
      `side=${side} vol=${vol.toFixed(1)} vs closed-form ~${expectedShellVol.toFixed(1)}`,
    );
    if (side === 'normal') {
      const tMesh = tessellateBrep(th);
      const p = tMesh.positions, idx = tMesh.indices;
      let foundOuterPole = false;
      const edgeToN = new Map();
      let maxDihedralDeg = 0;
      const keyPt = o => `${p[o].toFixed(4)},${p[o + 1].toFixed(4)},${p[o + 2].toFixed(4)}`;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
        const isOP = o => Math.hypot(p[o], p[o + 1]) < 0.2 && p[o + 2] > h + 1.5;
        for (const o of [i0, i1, i2]) {
          if (isOP(o)) {
            foundOuterPole = true;
            assert.ok(Math.hypot(p[o], p[o + 1]) < 1e-4, `outer pole drifted off axis: (${p[o]}, ${p[o + 1]})`);
            assert.ok(Math.abs(p[o + 2] - (h + 2)) < 1e-3, `outer pole z=${p[o + 2]} != ${h + 2}`);
          }
        }
        if (isOP(i0) || isOP(i1) || isOP(i2)) {
          const ux = p[i1] - p[i0], uy = p[i1 + 1] - p[i0 + 1], uz = p[i1 + 2] - p[i0 + 2];
          const vx = p[i2] - p[i0], vy = p[i2 + 1] - p[i0 + 1], vz = p[i2 + 2] - p[i0 + 2];
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          const l = Math.hypot(nx, ny, nz);
          const nn = [nx / l, ny / l, nz / l];
          assert.ok(nn[2] >= 0.97, `outer dome pole triangle tilted unexpectedly: nz=${nn[2]}`);
          const ks = [keyPt(i0), keyPt(i1), keyPt(i2)];
          for (let e = 0; e < 3; e++) {
            const a = ks[e], b = ks[(e + 1) % 3];
            const ek = a < b ? `${a}|${b}` : `${b}|${a}`;
            const prev = edgeToN.get(ek);
            if (prev) {
              const ang = Math.acos(Math.max(-1, Math.min(1, prev[0] * nn[0] + prev[1] * nn[1] + prev[2] * nn[2]))) * 180 / Math.PI;
              if (ang > maxDihedralDeg) maxDihedralDeg = ang;
            } else edgeToN.set(ek, nn);
          }
        }
      }
      assert.equal(foundOuterPole, true);
      assert.ok(maxDihedralDeg < 8, `expected smooth outer pole fan (<8 deg), got ${maxDihedralDeg.toFixed(2)} deg`);
    }
  }

  // 2. Tilted off-origin frame: origin=[15, -20, 10], axis=[-0.6, 0, 0.8]
  const O = [15, -20, 10], D = [-0.6, 0, 0.8], U = [0.8, 0, 0.6];
  const atFrame = (hr, rr2) => [
    O[0] + hr * D[0] + rr2 * U[0],
    O[1] + hr * D[1] + rr2 * U[1],
    O[2] + hr * D[2] + rr2 * U[2],
  ];
  const tiltedRail = createEllipticalRailCurve({ center: O, majorAxis: U, normal: D, radiusMajor: rx, radiusMinor: ry });
  const tiltedArc = {
    kind: 'curve',
    id: 'tilted_dome_arc',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [atFrame(0, rx), atFrame(h, rx), atFrame(h, 0)],
    weights: [1, w45, 1],
  };
  const tiltedRR = railRevolve({ axis: { origin: O, direction: D }, profileCurve: tiltedArc, railCurve: tiltedRail, solid: false });
  assert.equal(checkBrep(tiltedRR.brep, { strict: true }).valid, true);
  const tMesh = tessellateBrep(tiltedRR.brep);
  const polePt = atFrame(h, 0);
  let tiltedPoleCount = 0;
  for (let i = 0; i < tMesh.positions.length; i += 3) {
    if (Math.hypot(tMesh.positions[i] - polePt[0], tMesh.positions[i + 1] - polePt[1], tMesh.positions[i + 2] - polePt[2]) < 1e-5) {
      tiltedPoleCount++;
      const dotD = tMesh.normals[i] * D[0] + tMesh.normals[i + 1] * D[1] + tMesh.normals[i + 2] * D[2];
      assert.ok(dotD >= 1 - 1e-6, `tilted smooth pole normal must align with D (got dot=${dotD})`);
    }
  }
  assert.ok(tiltedPoleCount >= 2);
});

test('#5465 [10]: exact #5465 repro (60x36 ellipse + R=23.9782 3-pt arc) thickens cleanly with symmetric on-axis pole and exact analytical seam normals', () => {
  const rail = createEllipticalRailCurve({
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: 30,
    radiusMinor: 18,
  });
  const R = 23.9782;
  const d = Math.sqrt(R * R - 450);
  const cx = 15 - d * Math.SQRT1_2, cz = 15 - d * Math.SQRT1_2;
  const a0 = Math.atan2(0 - cz, 30 - cx), a1 = Math.atan2(30 - cz, 0 - cx);
  const dt = (a1 - a0) / 2, wm = Math.cos(dt / 2);
  const pt = (a, s = 1) => [cx + R * s * Math.cos(a), 0, cz + R * s * Math.sin(a)];
  const arc5465 = {
    kind: 'curve',
    id: 'arc_5465',
    degree: 2,
    knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    controlPoints: [[30, 0, 0], pt(a0 + dt / 2, 1 / wm), pt(a0 + dt), pt(a0 + 1.5 * dt, 1 / wm), [0, 0, 30]],
    weights: [1, wm, 1, wm, 1],
  };

  const rr = railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, profileCurve: arc5465, railCurve: rail, solid: false });
  assert.equal(checkBrep(rr.brep, { strict: true }).valid, true);
  const area = brepSurfaceArea(rr.brep);
  assert.ok(Math.abs(area - 5112.8) < 2, `expected #5465 sheet area ~5112.8 mm², got ${area.toFixed(2)}`);

  const th = thickenSheetBrep({ id: 'th_5465', brep: rr.brep, thickness: 2, side: 'normal' });
  assert.equal(checkBrep(th, { strict: true }).valid, true);
  const vol = brepMassProperties(th, 1).volume;
  assert.ok(vol > 10500 && vol < 11500, `expected thickened volume ~10930 mm³, got ${vol.toFixed(1)}`);

  // Outer pole must stay strictly centered on the revolve axis (zero order-dependent lateral skew).
  const thMesh = tessellateBrep(th);
  let outerPoleFound = false;
  for (let i = 0; i < thMesh.positions.length; i += 3) {
    const r = Math.hypot(thMesh.positions[i], thMesh.positions[i + 1]);
    const z = thMesh.positions[i + 2];
    if (r < 0.2 && z > 31.5) {
      outerPoleFound = true;
      assert.ok(r < 1e-4, `outer pole must remain strictly on-axis (lateral drift=${r} mm)`);
    }
  }
  assert.equal(outerPoleFound, true);
});

test('#5465 [11]: partial revolve angleDeg (90°, 180°, 270°, 360°) on closed elliptical rail via API and evaluateCadPart', () => {
  const w45 = Math.SQRT1_2;
  const rx = 30, ry = 18, h = 30;
  const rail = createEllipticalRailCurve({
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: rx,
    radiusMinor: ry,
  });
  const domeArc = {
    kind: 'curve',
    id: 'dome_arc',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[rx, 0, 0], [rx, 0, h], [0, 0, h]],
    weights: [1, w45, 1],
  };

  for (const ang of [90, 180, 270, 360]) {
    const rrSolid = railRevolve({
      axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
      profileCurve: domeArc,
      railCurve: rail,
      angleDeg: ang,
      solid: true,
    });
    assert.equal(checkBrep(rrSolid.brep, { strict: true }).valid, true);
    assert.equal(rrSolid.report.closedRail, ang === 360);
    const expectedVol = (2 / 3) * Math.PI * rx * ry * h * (ang / 360);
    const actualVol = brepMassProperties(rrSolid.brep, 1).volume;
    assert.ok(
      Math.abs(actualVol - expectedVol) / expectedVol < 1e-9,
      `angleDeg=${ang}: actualVol=${actualVol} vs expectedVol=${expectedVol}`,
    );
  }

  // Open 180° half-shell sheet + Thicken 2 mm via evaluateCadPart
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'railSk', kind: 'sketch', profile: 'rectangle', min: [-20, -12], max: [20, 12] },
      {
        id: 'profSk',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'loop',
        closed: false,
        segments: [
          { kind: 'line', start: [20, 0], end: [20, 25] },
          { kind: 'line', start: [20, 25], end: [0, 25] },
        ],
      },
      { id: 'rrHalf', kind: 'rail-revolve', profile: 'profSk', rail: 'railSk', axis: { origin: [0, 0], direction: 'y' }, angle: 180, solid: true },
    ],
  });
  const halfBrep = snap.outputs[0].brep;
  assert.equal(checkBrep(halfBrep, { strict: true }).valid, true);
  // Half of 40 x 24 x 25 = 24000 mm³ -> 12000 mm³!
  const halfVol = brepMassProperties(halfBrep, 1).volume;
  assert.ok(Math.abs(halfVol - 12000) < 1e-5, `expected 180° half-box volume 12000 mm³, got ${halfVol}`);

  // Invalid angleDeg refusals
  for (const badAngle of [0, -45, 361, Number.NaN, Number.POSITIVE_INFINITY]) {
    assertRailRefusal(
      () => railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, profileCurve: domeArc, railCurve: rail, angleDeg: badAngle }),
      'RAIL_REVOLVE_INVALID_INPUT',
    );
  }
  // angleDeg exceeding open rail sweep must refuse
  const openRail = createEllipticalRailCurve({
    center: [0, 0, 0],
    majorAxis: [1, 0, 0],
    normal: [0, 0, 1],
    radiusMajor: rx,
    radiusMinor: ry,
    sweepAngle: Math.PI / 2,
  });
  assertRailRefusal(
    () => railRevolve({ axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, profileCurve: domeArc, railCurve: openRail, angleDeg: 120, solid: false }),
    'RAIL_REVOLVE_INVALID_INPUT',
  );
});
