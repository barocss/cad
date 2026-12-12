// Track C2 (v0.5.0) Class-A Surfacing Diagnostics conformance:
// - analyzeSurfaceCurvature(brep, faceId, opts): analytical plane / cylinder / sphere / G2 fillet curvature,
//   Gaussian & mean extrema, bending energy, zebra stripe phase, and U/V curvature combs.
// - checkEdgeContinuity(brep, edgeId, opts): G0 (sharp 90° box), G1 (circular fillet), G2 (G2 curvature-continuous
//   fillet), boundary/seam handling, and structured errors.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSurfaceCurvature,
  checkEdgeContinuity,
  evaluateCadPart,
  outputOf,
} from '../dist/index.js';
import {
  analyzeSurfaceCurvature as apiAnalyzeSurfaceCurvature,
  checkEdgeContinuity as apiCheckEdgeContinuity,
} from '../dist/api/index.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const approx = (actual, expected, tol, label) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: expected ${expected} ± ${tol}, got ${actual}`);

test('subpath parity: @barocss/cad/api re-exports analyzeSurfaceCurvature and checkEdgeContinuity', () => {
  assert.equal(apiAnalyzeSurfaceCurvature, analyzeSurfaceCurvature);
  assert.equal(apiCheckEdgeContinuity, checkEdgeContinuity);
});

test('analyzeSurfaceCurvature: planar box face has zero curvature, infinite radius, and valid zebra/comb grids', () => {
  const box = outputOf(evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
  ])), 'b').brep;

  const res = analyzeSurfaceCurvature(box, 'b.top', { samplesU: 8, samplesV: 8, combSamples: 9 });
  assert.equal(res.faceName, 'b.top');
  assert.equal(res.surfaceKind, 'plane');
  assert.equal(res.sampleCount, 64);
  approx(res.minPrincipalCurvaturePerMM, 0, 1e-9, 'plane min k');
  approx(res.maxPrincipalCurvaturePerMM, 0, 1e-9, 'plane max k');
  approx(res.minGaussianCurvaturePerMM2, 0, 1e-9, 'plane min K');
  approx(res.maxGaussianCurvaturePerMM2, 0, 1e-9, 'plane max K');
  assert.equal(res.minRadiusOfCurvatureMM, Infinity);
  assert.equal(res.curvatureCombU.length, 9);
  assert.equal(res.curvatureCombV.length, 9);
  assert.ok(res.samples.every(s => s.stripePhase >= 0 && s.stripePhase < 1));
});

test('analyzeSurfaceCurvature: cylinder of radius R=10 has |k|=0.1/mm, K=0, |H|=0.05/mm, and minRadius=10 mm', () => {
  const cyl = outputOf(evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'c', kind: 'extrude', sketch: 's', height: 25 },
  ])), 'c').brep;

  const wall = cyl.faces.find(f => f.name?.startsWith('c.side0'));
  assert.ok(wall, 'cylinder wall face present');
  const res = analyzeSurfaceCurvature(cyl, wall.id, { samplesU: 10, samplesV: 8 });
  assert.equal(res.surfaceKind, 'cylinder');
  approx(res.minRadiusOfCurvatureMM, 10, 1e-3, 'cylinder radius 10 mm');
  approx(Math.max(Math.abs(res.minPrincipalCurvaturePerMM), Math.abs(res.maxPrincipalCurvaturePerMM)), 0.1, 1e-4, 'cylinder |k_max|');
  approx(Math.max(Math.abs(res.minMeanCurvaturePerMM), Math.abs(res.maxMeanCurvaturePerMM)), 0.05, 1e-4, 'cylinder |H|');
  approx(res.maxGaussianCurvaturePerMM2, 0, 1e-6, 'cylinder Gaussian curvature K=0');
  assert.ok(res.bendingEnergy > 0, 'cylinder bending energy > 0');
});

test('analyzeSurfaceCurvature: sphere of radius R=12 has K = 1/R^2 and minRadius = 12 mm', () => {
  const sph = outputOf(evaluateCadPart(doc([
    {
      id: 'arc',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, -12] },
        { kind: 'arc', start: [0, 12], center: [0, 0], direction: 'cw' },
      ],
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    { id: 'sp', kind: 'revolve', sketch: 'arc', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ])), 'sp').brep;

  const face = sph.faces[0];
  const res = analyzeSurfaceCurvature(sph, face.id, { samplesU: 10, samplesV: 10 });
  approx(res.minRadiusOfCurvatureMM, 12, 5e-2, 'sphere radius 12 mm');
  approx(res.maxGaussianCurvaturePerMM2, 1 / 144, 1e-4, 'sphere Gaussian curvature K = 1/144');
});

test('checkEdgeContinuity: distinguishes G0 (90° box edge), G1 (circular fillet tangent edge), and G2 (G2 fillet edge)', () => {
  const base = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const box = outputOf(evaluateCadPart(doc(base)), 'b').brep;

  // 1. Sharp 90° box edge -> G0
  const sharp = checkEdgeContinuity(box, 'b.side0|b.top');
  assert.equal(sharp.achievedLevel, 'G0');
  assert.equal(sharp.isG0, true);
  assert.equal(sharp.isG1, false);
  assert.equal(sharp.isG2, false);
  approx(sharp.maxPositionGapMM, 0, 1e-6, 'sharp box gap');
  approx(sharp.maxTangentAngleDeg, 90, 1e-3, 'sharp box angle');
  assert.match(sharp.diagnosticSummary, /G0/);

  // 2. Circular R=5 fillet tangent edge -> G1 (0° tangent jump, Δκ = 1/5 = 0.2 /mm)
  const g1Part = outputOf(evaluateCadPart(doc([
    ...base,
    { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 5 },
  ])), 'f').brep;
  const g1Edge = g1Part.edges.find(e => e.name?.includes('f.face') && e.name?.includes('b.top'));
  assert.ok(g1Edge, 'circular fillet tangent edge found');
  const g1Check = checkEdgeContinuity(g1Part, g1Edge.id);
  assert.equal(g1Check.achievedLevel, 'G1');
  assert.equal(g1Check.isG0, true);
  assert.equal(g1Check.isG1, true);
  assert.equal(g1Check.isG2, false);
  assert.ok(g1Check.maxTangentAngleDeg < 0.05, `expected ~0° tangent jump, got ${g1Check.maxTangentAngleDeg}`);
  approx(g1Check.maxCurvatureJumpPerMM, 0.2, 5e-3, 'circular R=5 fillet Δκ = 0.2 /mm');

  // 3. G2 curvature-continuous fillet tangent edge -> G2 (0° tangent jump, Δκ ≈ 0 /mm)
  const g2Part = outputOf(evaluateCadPart(doc([
    ...base,
    { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 5, section: { kind: 'g2', tension: 0.5 } },
  ])), 'f').brep;
  const g2Edge = g2Part.edges.find(e => e.name?.includes('f.face') && e.name?.includes('b.top'));
  assert.ok(g2Edge, 'G2 fillet tangent edge found');
  const g2Check = checkEdgeContinuity(g2Part, g2Edge.id);
  assert.equal(g2Check.achievedLevel, 'G2');
  assert.equal(g2Check.isG0, true);
  assert.equal(g2Check.isG1, true);
  assert.equal(g2Check.isG2, true);
  assert.ok(g2Check.maxTangentAngleDeg < 0.05, `G2 tangent angle: ${g2Check.maxTangentAngleDeg}`);
  assert.ok(g2Check.maxCurvatureJumpPerMM !== null && g2Check.maxCurvatureJumpPerMM < 1e-2, `G2 Δκ: ${g2Check.maxCurvatureJumpPerMM}`);
  assert.match(g2Check.diagnosticSummary, /G2/);
});

test('analyzeSurfaceCurvature & checkEdgeContinuity refuse unknown IDs cleanly', () => {
  const box = outputOf(evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
  ])), 'b').brep;
  assert.throws(() => analyzeSurfaceCurvature(box, 'does.not.exist'), /no face matching/);
  assert.throws(() => checkEdgeContinuity(box, 'does.not.exist'), /no edge matching/);
});
