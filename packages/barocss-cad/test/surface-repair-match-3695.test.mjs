import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrep,
  evaluateCurve,
  evaluateSurface,
  extendSurfaceG2OrLawAngle,
  extractSurfaceIsoCurve,
  matchSurfaceContinuity,
  untrimFace,
} from '../dist/index.js';

function makeQuarterCylinderSurface(id, radius, height) {
  const w = Math.SQRT1_2;
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[radius, 0, 0], [radius, 0, height]],
      [[radius, radius, 0], [radius, radius, height]],
      [[0, radius, 0], [0, radius, height]],
    ],
    weights: [
      [1, 1],
      [w, w],
      [1, 1],
    ],
  };
}

function makeCurvedQuarterTorusPatch(id, R, r) {
  // Quarter patch in u (0..90 deg around Z) and v (0..60 deg around tube)
  // Both u and v have real curvature and rotating boundary tangents/normals!
  const w = Math.SQRT1_2;
  const th1 = Math.PI / 3;
  const wv = Math.cos(th1 / 2);
  const rMid = r / wv;
  const aMid = th1 / 2;

  const radAt = (vIdx) => {
    if (vIdx === 0) return [R + r, 0];
    if (vIdx === 1) return [R + rMid * Math.cos(aMid), rMid * Math.sin(aMid)];
    return [R + r * Math.cos(th1), r * Math.sin(th1)];
  };

  const controlPoints = [];
  const weights = [];
  const uCoords = [
    [1, 0, 1],
    [1, 1, w],
    [0, 1, 1],
  ];
  const vWeights = [1, wv, 1];

  for (let i = 0; i < 3; i++) {
    const row = [];
    const wRow = [];
    for (let j = 0; j < 3; j++) {
      const [rho, z] = radAt(j);
      row.push([rho * uCoords[i][0], rho * uCoords[i][1], z]);
      wRow.push(uCoords[i][2] * vWeights[j]);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }

  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights,
  };
}

function makeCurvedTargetSurface(id, cubicCoeff = 0.0) {
  const knots = [0, 0, 0, 0, 1, 1, 1, 1];
  const controlPoints = [];
  for (let i = 0; i < 4; i++) {
    const x = (20 * i) / 3;
    const a = 4.0;
    const b = cubicCoeff * 8000;
    const zs = [0, 0, a / 3, a + b];
    const row = [];
    for (let j = 0; j < 4; j++) {
      const y = (20 * j) / 3;
      row.push([x, y, zs[j]]);
    }
    controlPoints.push(row);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU: knots,
    knotsV: knots,
    controlPoints,
    weights: controlPoints.map((r) => r.map(() => 1)),
  };
}

function makeRationalHighOrderSurface(id) {
  // Degree-3 rational NURBS surface whose non-uniform weights introduce a strong s^4 term
  // near vMax (v = 1) that triggers the srmEvaluateBoundaryFrame residual fallback branch.
  const knotsU = [0, 0, 1, 1];
  const knotsV = [0, 0, 0, 0, 1, 1, 1, 1];
  const L = 20;
  const zV = [6.0, 2.0, 0.0, 0.0];
  const wV = [1.0, 0.15, 3.5, 1.0];
  const controlPoints = [0, 20].map((x) =>
    zV.map((z, j) => [x, (L * j) / 3, z]),
  );
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 3,
    knotsU,
    knotsV,
    controlPoints,
    weights: [wV, wV],
  };
}

function makeTaperedPlanarSurface(id, yStart, yEnd0, yEnd1, zStart) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[0, yStart, zStart], [0, yEnd0, zStart]],
      [[20, yStart, zStart], [20, yEnd1, zStart]],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

test('Fix 1a: extendSurfaceG2OrLawAngle("g2") on curved 90° boundary achieves G1 <= 0.5° & G2 <= 1e-2 /mm (#3695)', () => {
  const torusPatch = makeCurvedQuarterTorusPatch('qtorus', 30, 15);
  const res = extendSurfaceG2OrLawAngle({
    id: 'ext_qtorus_g2',
    surface: torusPatch,
    edge: 'vMax',
    distance: 8,
    mode: 'g2',
    sewWithSource: true,
  });

  assert.equal(res.strictCheck.valid, true, `strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(res.seamContinuity, 'expected seam continuity');
  assert.equal(res.seamContinuity.isG0, true);
  assert.equal(
    res.seamContinuity.isG1,
    true,
    `Curved boundary G1 failed: maxAngle=${res.seamContinuity.maxTangentAngleDeg} deg`,
  );
  assert.equal(
    res.seamContinuity.isG2,
    true,
    `Curved boundary G2 failed: maxCurvJump=${res.seamContinuity.maxCurvatureJumpPerMM} /mm`,
  );
  assert.ok(res.seamContinuity.maxTangentAngleDeg < 0.5);
  assert.ok(res.seamContinuity.maxCurvatureJumpPerMM <= 1e-2);
});

test('Fix 1b: matchSurfaceContinuity on curved boundary & tapered width (L = 10 -> 50 mm) eliminates phase & Jensen curvature errors (#3695)', () => {
  // 1) Tapered width L = 10 -> 50 mm against curved target surface
  const target = makeCurvedTargetSurface('taper_target', 0.0);
  const taperedSource = makeTaperedPlanarSurface('taper_src', 20, 30, 70, 4.0);

  const resTaper = matchSurfaceContinuity({
    id: 'match_taper_g2',
    sourceSurface: taperedSource,
    sourceEdge: 'vMin',
    targetSurface: target,
    targetEdge: 'vMax',
    continuity: 'G2',
  });
  assert.equal(resTaper.strictCheck.valid, true, `taper strict failed: ${resTaper.strictCheck.issues.join('; ')}`);
  assert.equal(resTaper.seamContinuity?.isG1, true, `taper G1 angle=${resTaper.seamContinuity?.maxTangentAngleDeg}`);
  assert.equal(resTaper.seamContinuity?.isG2, true, `taper G2 jump=${resTaper.seamContinuity?.maxCurvatureJumpPerMM}`);
  assert.ok(
    resTaper.seamContinuity.maxCurvatureJumpPerMM < 1e-3,
    `Expected near-zero G2 error on tapered surface, got ${resTaper.seamContinuity.maxCurvatureJumpPerMM}`,
  );

  // 2) Curved 90° quarter-cylinder boundary matched G1 & G2
  const qCyl = makeQuarterCylinderSurface('qcyl_target', 20, 15);
  // Source patch starting at z = 15 going to z = 30 on same quarter arc
  const qSrc = {
    ...makeQuarterCylinderSurface('qcyl_src', 20, 15),
    controlPoints: [
      [[20, 0, 15], [22, 0, 30]],
      [[20, 20, 15], [22, 22, 30]],
      [[0, 20, 15], [0, 22, 30]],
    ],
  };

  const resCurved = matchSurfaceContinuity({
    id: 'match_qcyl_g2',
    sourceSurface: qSrc,
    sourceEdge: 'vMin',
    targetSurface: qCyl,
    targetEdge: 'vMax',
    continuity: 'G2',
  });
  assert.equal(resCurved.strictCheck.valid, true, `curved match strict failed: ${resCurved.strictCheck.issues.join('; ')}`);
  assert.equal(resCurved.seamContinuity?.isG1, true, `curved G1 angle=${resCurved.seamContinuity?.maxTangentAngleDeg}`);
  assert.equal(resCurved.seamContinuity?.isG2, true, `curved G2 jump=${resCurved.seamContinuity?.maxCurvatureJumpPerMM}`);
  assert.ok(resCurved.seamContinuity.maxTangentAngleDeg < 0.5);
});

test('Fix 2: srmEvaluateBoundaryFrame quartic fallback recovers exact curvature rate without 3x underestimation (#3695)', () => {
  const quarticTarget = makeRationalHighOrderSurface('quartic_target');
  const flatSource = makeTaperedPlanarSurface('quartic_src', 20, 40, 40, 0);

  const g2 = matchSurfaceContinuity({
    id: 'quartic_g2',
    sourceSurface: flatSource,
    sourceEdge: 'vMin',
    targetSurface: quarticTarget,
    targetEdge: 'vMax',
    continuity: 'G2',
  });
  const g3 = matchSurfaceContinuity({
    id: 'quartic_g3',
    sourceSurface: flatSource,
    sourceEdge: 'vMin',
    targetSurface: quarticTarget,
    targetEdge: 'vMax',
    continuity: 'G3',
  });

  assert.equal(g3.strictCheck.valid, true);
  assert.equal(g3.seamContinuity?.isG1, true);
  assert.equal(g3.seamContinuity?.isG2, true);
  assert.ok(
    g3.maxCurvatureRateJumpPerMM2 < 1e-3,
    `Expected accurate G3 rate match on quartic surface, got ${g3.maxCurvatureRateJumpPerMM2}`,
  );
  assert.ok(
    g3.maxCurvatureRateJumpPerMM2 < g2.maxCurvatureRateJumpPerMM2 * 0.5,
    `Expected G3 jump (${g3.maxCurvatureRateJumpPerMM2}) << G2 jump (${g2.maxCurvatureRateJumpPerMM2})`,
  );
});

function makeFull360CylinderSurface(id, radius, height) {
  const w = Math.SQRT1_2;
  const ring = [
    [radius, 0, 1],
    [radius, radius, w],
    [0, radius, 1],
    [-radius, radius, w],
    [-radius, 0, 1],
    [-radius, -radius, w],
    [0, -radius, 1],
    [radius, -radius, w],
    [radius, 0, 1],
  ];
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: ring.map(([x, y]) => [
      [x, y, 0],
      [x, y, height],
    ]),
    weights: ring.map(([, , wt]) => [wt, wt]),
  };
}

function makeFull360TorusSurface(id, R, r) {
  const w = Math.SQRT1_2;
  const circle = [
    [1, 0, 1],
    [1, 1, w],
    [0, 1, 1],
    [-1, 1, w],
    [-1, 0, 1],
    [-1, -1, w],
    [0, -1, 1],
    [1, -1, w],
    [1, 0, 1],
  ];
  const knots = [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1];
  const controlPoints = [];
  const weights = [];
  for (let i = 0; i < 9; i++) {
    const [cu, su, wu] = circle[i];
    const row = [];
    const wRow = [];
    for (let j = 0; j < 9; j++) {
      const [cv, sv, wv] = circle[j];
      const rho = R + r * cv;
      row.push([rho * cu, rho * su, r * sv]);
      wRow.push(wu * wv);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: knots,
    knotsV: knots,
    controlPoints,
    weights,
  };
}

function makeSingleFaceSheet(id, surface) {
  const isoV0 = extractSurfaceIsoCurve(surface, { fixedAxis: 'v', parameter: 0, curveId: `${id}_v0` }).curve;
  const isoU1 = extractSurfaceIsoCurve(surface, { fixedAxis: 'u', parameter: 1, curveId: `${id}_u1` }).curve;
  const isoV1 = extractSurfaceIsoCurve(surface, { fixedAxis: 'v', parameter: 1, curveId: `${id}_v1` }).curve;
  const p0 = evaluateCurve(isoV0, 0);
  const p1 = evaluateCurve(isoV1, 0);
  const sameV = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) < 1e-6;
  const vertices = sameV
    ? [{ id: 'v0', point: p0 }]
    : [{ id: 'v0', point: p0 }, { id: 'v1', point: p1 }];
  const edges = sameV
    ? [
        { id: 'e_v', curve: isoV0, vertices: ['v0', 'v0'] },
        { id: 'e_u', curve: isoU1, vertices: ['v0', 'v0'] },
      ]
    : [
        { id: 'e_bot', curve: isoV0, vertices: ['v0', 'v0'] },
        { id: 'e_seam', curve: isoU1, vertices: ['v0', 'v1'] },
        { id: 'e_top', curve: isoV1, vertices: ['v1', 'v1'] },
      ];
  const uses = sameV
    ? [
        { edge: 'e_v', sense: 'forward' },
        { edge: 'e_u', sense: 'forward' },
        { edge: 'e_v', sense: 'reversed' },
        { edge: 'e_u', sense: 'reversed' },
      ]
    : [
        { edge: 'e_bot', sense: 'forward' },
        { edge: 'e_seam', sense: 'forward' },
        { edge: 'e_top', sense: 'reversed' },
        { edge: 'e_seam', sense: 'reversed' },
      ];
  return buildBrep({
    source: { family: 'test-periodic', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_b`,
      kind: 'sheet',
      shells: [{
        id: `${id}_s`,
        closed: false,
        faces: [{
          id: `${id}_face`,
          surface,
          sense: 'forward',
          loops: [{ kind: 'outer', uses }],
        }],
      }],
    }],
    tolerance: 1e-4,
  });
}

test('Fix 3: untrimFace deduplicates periodic seam edges on full cylinder and torus faces (#3695)', () => {
  // 1) Full 360° cylinder lateral face
  const cylBrep = makeSingleFaceSheet('full_cyl', makeFull360CylinderSurface('cyl_s', 10, 25));
  const cylFace = cylBrep.faces[0];

  const untrimmedCyl = untrimFace({
    id: 'untrim_full_cyl',
    brep: cylBrep,
    faceId: cylFace.id,
    mode: 'all',
  });
  assert.equal(
    untrimmedCyl.strictCheck.valid,
    true,
    `untrim cylinder failed strict check: ${untrimmedCyl.strictCheck.issues.join('; ')}`,
  );
  // Full cylinder has 2 closed circular end edges + 1 shared seam edge = 3 unique edges (NOT 4!)
  assert.equal(untrimmedCyl.brep.edges.length, 3, `Expected 3 unique edges on untrimmed cylinder, got ${untrimmedCyl.brep.edges.length}`);
  const cylCoedgeCounts = new Map();
  for (const ce of untrimmedCyl.brep.coedges) {
    const arr = cylCoedgeCounts.get(ce.edge) ?? [];
    arr.push(ce.sense);
    cylCoedgeCounts.set(ce.edge, arr);
  }
  const cylSharedSeams = [...cylCoedgeCounts.values()].filter((senses) => senses.length === 2);
  assert.equal(cylSharedSeams.length, 1, 'Expected exactly 1 shared seam edge on full cylinder');
  assert.deepEqual(cylSharedSeams[0].slice().sort(), ['forward', 'reversed']);

  // 2) Full 360° torus face
  const torusBrep = makeSingleFaceSheet('full_torus', makeFull360TorusSurface('torus_s', 20, 6));
  const torusFace = torusBrep.faces[0];
  const untrimmedTorus = untrimFace({
    id: 'untrim_full_torus',
    brep: torusBrep,
    faceId: torusFace.id,
    mode: 'all',
  });
  assert.equal(
    untrimmedTorus.strictCheck.valid,
    true,
    `untrim torus failed strict check: ${untrimmedTorus.strictCheck.issues.join('; ')}`,
  );
  // Full torus has 2 shared seam edges (NOT 4 duplicate edges!)
  assert.equal(untrimmedTorus.brep.edges.length, 2, `Expected 2 unique seam edges on untrimmed torus, got ${untrimmedTorus.brep.edges.length}`);
  const torusCoedgeCounts = new Map();
  for (const ce of untrimmedTorus.brep.coedges) {
    const arr = torusCoedgeCounts.get(ce.edge) ?? [];
    arr.push(ce.sense);
    torusCoedgeCounts.set(ce.edge, arr);
  }
  const torusSharedSeams = [...torusCoedgeCounts.values()].filter((senses) => senses.length === 2);
  assert.equal(torusSharedSeams.length, 2, 'Expected 2 shared seam edges on full torus');
  for (const senses of torusSharedSeams) {
    assert.deepEqual(senses.slice().sort(), ['forward', 'reversed']);
  }
});

test('Fix 4: law-angle >= 90° preserves rotated normal alignment and same-side G3 diagnostic respects signDir (#3695)', () => {
  const basePlane = makeTaperedPlanarSurface('base_xy', 0, 20, 20, 0);

  for (const angleDeg of [90, 110, 135]) {
    const res = extendSurfaceG2OrLawAngle({
      id: `ext_law_${angleDeg}`,
      surface: basePlane,
      edge: 'vMax',
      distance: 10,
      mode: 'law-angle',
      angleLaw: { kind: 'constant', angleDeg },
      sewWithSource: true,
    });
    assert.equal(
      res.strictCheck.valid,
      true,
      `law-angle ${angleDeg}° failed strict check: ${res.strictCheck.issues.join('; ')}`,
    );
    for (const a of res.sampledAnglesDeg) {
      assert.ok(
        Math.abs(a - angleDeg) < 0.25,
        `law-angle ${angleDeg}° departure mismatch: got ${a}°`,
      );
    }
    // Check extension normal matches rotated expected normal:
    // source normal = [0, 0, 1], outwardTangent = [0, 1, 0]
    // expectedN = [0, -sin(rad), cos(rad)]
    const rad = (angleDeg * Math.PI) / 180;
    const expN = [0, -Math.sin(rad), Math.cos(rad)];
    const p00 = evaluateSurface(res.extensionSurface, 0.5, 0.05);
    const pu = evaluateSurface(res.extensionSurface, 0.5 + 1e-4, 0.05);
    const pv = evaluateSurface(res.extensionSurface, 0.5, 0.05 + 1e-4);
    const du = [pu[0] - p00[0], pu[1] - p00[1], pu[2] - p00[2]];
    const dv = [pv[0] - p00[0], pv[1] - p00[1], pv[2] - p00[2]];
    const nx = du[1] * dv[2] - du[2] * dv[1];
    const ny = du[2] * dv[0] - du[0] * dv[2];
    const nz = du[0] * dv[1] - du[1] * dv[0];
    const nLen = Math.hypot(nx, ny, nz);
    const dotN = (nx * expN[0] + ny * expN[1] + nz * expN[2]) / nLen;
    assert.ok(
      dotN > 0.99,
      `law-angle ${angleDeg}° extension normal flipped! dot(extN, expectedN) = ${dotN}`,
    );
  }

  // Same-side G3 matching (sourceSurface overlaps same Y side as targetSurface -> signDir = -1)
  const targetCurved = makeCurvedTargetSurface('same_side_target', 0.00025);
  const sameSideSource = makeTaperedPlanarSurface('same_side_src', 20, 0, 0, 4.0);
  const sameSideG3 = matchSurfaceContinuity({
    id: 'same_side_g3',
    sourceSurface: sameSideSource,
    sourceEdge: 'vMin',
    targetSurface: targetCurved,
    targetEdge: 'vMax',
    continuity: 'G3',
    sewResult: false,
  });
  assert.equal(sameSideG3.strictCheck.valid, true);
  assert.ok(
    sameSideG3.maxCurvatureRateJumpPerMM2 < 2e-3,
    `Same-side G3 diagnostic reported inverted sign jump: ${sameSideG3.maxCurvatureRateJumpPerMM2}`,
  );
});
