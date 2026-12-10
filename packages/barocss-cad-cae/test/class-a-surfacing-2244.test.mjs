import test from 'node:test';
import assert from 'node:assert/strict';

import { computeCurveCurvatureComb, computeEdgeCurvatureComb, evaluateSurfaceCurvatureField, measureSeamContinuity, auditBrepSeamContinuity } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';

function makeBoxBrep(w = 20, d = 20, h = 20) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'b', kind: 'extrude', sketch: 's', height: h },
    ],
  });
  return outputOf(snap, 'b').brep;
}

function makeCylinderBrep(radius = 10, height = 25) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id: 'c', kind: 'extrude', sketch: 's', height },
    ],
  });
  return outputOf(snap, 'c').brep;
}

function makeExactQuarterCircleCurve(radius = 10) {
  const w = Math.SQRT1_2;
  return {
    kind: 'curve',
    id: 'quarter_circle',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [radius, 0, 0],
      [radius, radius, 0],
      [0, radius, 0],
    ],
    weights: [1, w, 1],
  };
}

function makeStraightLineCurve() {
  return {
    kind: 'curve',
    id: 'straight_line',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [40, 0, 0],
    ],
    weights: [1, 1],
  };
}

function makeCubicSCurve() {
  return {
    kind: 'curve',
    id: 's_curve',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [10, 20, 0],
      [20, -20, 0],
      [30, 0, 0],
    ],
    weights: [1, 1, 1, 1],
  };
}

function makeSpherePatchSurface(radius = 12) {
  // Exact rational biquadratic NURBS octant of a sphere of radius R (Piegl & Tiller §8.5):
  // Tensor product of meridian quarter-circle (u) and equatorial quarter-circle (v).
  const w = Math.SQRT1_2;
  const R = radius;
  return {
    kind: 'surface',
    id: 'sphere_octant',
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [[R, 0, 0], [R, R, 0], [0, R, 0]],
      [[R, 0, R], [R, R, R], [0, R, R]],
      [[0, 0, R], [0, 0, R], [0, 0, R]],
    ],
    weights: [
      [1, w, 1],
      [w, w * w, w],
      [1, w, 1],
    ],
  };
}

function makeHyperbolicSaddleSurface(a = 0.02) {
  // Exact quadratic Bezier surface z = a * (x^2 - y^2) over [-10, 10]^2.
  const xs = [-10, 0, 10];
  const ys = [-10, 0, 10];
  const c = [100, -100, 100];
  const controlPoints = [];
  const weights = [];
  for (let i = 0; i < 3; i++) {
    const row = [];
    const wRow = [];
    for (let j = 0; j < 3; j++) {
      row.push([xs[i], ys[j], a * (c[i] - c[j])]);
      wRow.push(1);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  return {
    kind: 'surface',
    id: 'saddle',
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights,
  };
}

test('Class-A Curvature Comb: exact circle radius, straight line zero curvature, S-curve inflection count', () => {
  const circleComb = computeCurveCurvatureComb(makeExactQuarterCircleCurve(10), {
    sampleCount: 33,
    combScale: 20,
  });
  assert.equal(circleComb.samples.length, 33);
  assert.equal(circleComb.inflectionCount, 0);
  assert.ok(Math.abs(circleComb.maxCurvature - 0.1) < 1e-3, `expected maxCurvature ~0.1, got ${circleComb.maxCurvature}`);
  assert.ok(Math.abs(circleComb.minCurvature - 0.1) < 1e-3, `expected minCurvature ~0.1, got ${circleComb.minCurvature}`);
  assert.ok(Math.abs(circleComb.minRadiusMM - 10) < 0.1, `expected minRadiusMM ~10, got ${circleComb.minRadiusMM}`);
  assert.ok(circleComb.fairnessVariation < 5e-3, `circle comb should be ultra-fair, got ${circleComb.fairnessVariation}`);
  const mid = circleComb.samples[16];
  const radialLen = Math.hypot(mid.combTip[0], mid.combTip[1]);
  assert.ok(radialLen < 10 - 1.5, `expected inward comb spike tip < 8.5mm from origin, got ${radialLen}`);

  const lineComb = computeCurveCurvatureComb(makeStraightLineCurve(), { sampleCount: 17 });
  assert.ok(lineComb.maxCurvature < 1e-6);
  assert.equal(lineComb.minRadiusMM, Number.POSITIVE_INFINITY);
  assert.equal(lineComb.inflectionCount, 0);

  const sComb = computeCurveCurvatureComb(makeCubicSCurve(), { sampleCount: 65 });
  assert.equal(sComb.inflectionCount, 1, `cubic S-curve must have exactly 1 inflection, got ${sComb.inflectionCount}`);
  assert.ok(sComb.maxCurvature > 0.05);
  assert.ok(sComb.fairnessVariation > 0.05);

  // B-rep edge comb on a real cylinder's circular rim edge (R=10)
  const cylBrep = makeCylinderBrep(10, 20);
  const curvedEdge = cylBrep.edges.find((e) => e.curve.degree >= 2);
  assert.ok(curvedEdge, 'cylinder should have curved rim edge');
  const edgeComb = computeEdgeCurvatureComb(cylBrep, curvedEdge.id, { sampleCount: 25 });
  assert.ok(Math.abs(edgeComb.minRadiusMM - 10) < 0.25, `cylinder edge radius should be ~10, got ${edgeComb.minRadiusMM}`);
});

test('Class-A Surface Curvature Field & Zebra Stripes: planar, developable cylinder, elliptic sphere, hyperbolic saddle', () => {
  // 1. Planar face of a box
  const boxBrep = makeBoxBrep(20, 20, 20);
  const planeField = evaluateSurfaceCurvatureField(boxBrep.faces[0].surface, {
    samplesU: 5,
    samplesV: 5,
  });
  assert.equal(planeField.dominantClass, 'planar');
  assert.ok(Math.abs(planeField.maxGaussianK) < 1e-6);
  assert.ok(Math.abs(planeField.maxMeanH) < 1e-6);
  for (const s of planeField.samples) {
    assert.ok(s.zebraBand === 0 || s.zebraBand === 1);
  }

  // 2. Cylindrical face (R = 10 => K = 0, |H| = 1/(2R) = 0.05, |k_max| = 0.1)
  const cylBrep = makeCylinderBrep(10, 25);
  const cylFace = cylBrep.faces.find((f) => f.analytic?.kind === 'cylinder');
  assert.ok(cylFace);
  const cylField = evaluateSurfaceCurvatureField(cylFace.surface, { samplesU: 7, samplesV: 5 });
  assert.equal(cylField.dominantClass, 'developable');
  assert.ok(Math.abs(cylField.maxGaussianK) < 1e-4, `cylinder K should be ~0, got ${cylField.maxGaussianK}`);
  const midCylH = Math.abs(cylField.samples[Math.floor(cylField.samples.length / 2)].meanH);
  assert.ok(Math.abs(midCylH - 0.05) < 2e-3, `cylinder |H| should be ~0.05, got ${midCylH}`);
  assert.ok(Math.abs(cylField.maxAbsPrincipalCurvature - 0.1) < 3e-3);

  // 3. Spherical patch (R = 12 => K = 1/144 ≈ 0.006944, |H| = 1/12 ≈ 0.08333)
  const sphSurface = makeSpherePatchSurface(12);
  const sphField = evaluateSurfaceCurvatureField(sphSurface, {
    samplesU: 7,
    samplesV: 7,
    margin: 0.15,
  });
  assert.equal(sphField.dominantClass, 'elliptic-dome');
  const midSph = sphField.samples[Math.floor(sphField.samples.length / 2)];
  assert.ok(Math.abs(midSph.gaussianK - 1 / 144) < 5e-4, `sphere K expected ~0.00694, got ${midSph.gaussianK}`);
  assert.ok(Math.abs(Math.abs(midSph.meanH) - 1 / 12) < 3e-3, `sphere |H| expected ~0.0833, got ${Math.abs(midSph.meanH)}`);

  // 4. Hyperbolic saddle surface (z = 0.02*(x^2 - y^2) => K < 0)
  const saddleField = evaluateSurfaceCurvatureField(makeHyperbolicSaddleSurface(0.02), {
    samplesU: 5,
    samplesV: 5,
  });
  assert.equal(saddleField.dominantClass, 'hyperbolic-saddle');
  assert.ok(saddleField.minGaussianK < -1e-3, `saddle must have negative Gaussian K, got ${saddleField.minGaussianK}`);
});

test('Class-A B-rep Seam Continuity Audit: G0 box edges, G1 R=3 fillet seam (delta kappa = 1/3), G2/G3 smooth cylinder seam', () => {
  // 1. Sharp box: 12 manifold edges, all G0 with 90° dihedral angle
  const boxBrep = makeBoxBrep(20, 20, 20);
  const boxAudit = auditBrepSeamContinuity(boxBrep, { sampleCount: 5 });
  assert.equal(boxAudit.totalSeams, 12);
  assert.equal(boxAudit.countsByGrade.G0, 12);
  assert.equal(boxAudit.countsByGrade.broken, 0);
  assert.ok(boxAudit.worstG0GapMM < 1e-4);
  assert.ok(Math.abs(boxAudit.worstG1AngleDeg - 90) < 0.25);

  // 2. Filleted box (R = 3 mm): fillet–plane tangent seams are G1 with Δκ_n = 1/3 ≈ 0.3333 mm^-1
  const topEdge = boxBrep.edges.map((e) => e.name).find((name) => name && /top/.test(name));
  assert.ok(topEdge, 'box should have a named top edge');
  const filletSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'f', kind: 'fillet', target: 'b', edges: [topEdge], radius: 3 },
    ],
  });
  const filletBrep = outputOf(filletSnap, 'f').brep;
  const filletAudit = auditBrepSeamContinuity(filletBrep, { sampleCount: 7 });
  const g1Seams = filletAudit.seams.filter((s) => s.grade === 'G1');
  assert.ok(g1Seams.length >= 2, `expected at least 2 G1 tangent seams on filleted box, got ${g1Seams.length}`);
  for (const seam of g1Seams) {
    assert.ok(seam.maxG0GapMM < 5e-3, `G1 seam gap too large: ${seam.maxG0GapMM}`);
    assert.ok(seam.maxG1AngleDeg < 0.5, `G1 seam angle should be near 0°, got ${seam.maxG1AngleDeg}`);
    assert.ok(
      Math.abs(seam.maxG2CurvatureJump - 1 / 3) < 0.03,
      `R=3 plane–cylinder fillet seam must show Δκ_n ≈ 0.3333, got ${seam.maxG2CurvatureJump}`,
    );
  }

  // 3. Cylinder B-rep: vertical seams between two half-cylinder faces are G2/G3 smooth, while cap rims are G0 (90°)
  const cylBrep = makeCylinderBrep(10, 25);
  const cylAudit = auditBrepSeamContinuity(cylBrep, { sampleCount: 7 });
  const smoothSeams = cylAudit.seams.filter((s) => s.grade === 'G2' || s.grade === 'G3');
  assert.ok(smoothSeams.length >= 2, `cylinder half-shell vertical seams should be G2/G3, got ${smoothSeams.length}`);
  for (const s of smoothSeams) {
    assert.ok(s.maxG1AngleDeg < 0.1);
    assert.ok(s.maxG2CurvatureJump < 1e-3);
  }
  const singleReport = measureSeamContinuity(cylBrep, smoothSeams[0].edgeId, { sampleCount: 5 });
  assert.ok(singleReport.grade === 'G2' || singleReport.grade === 'G3');
});
