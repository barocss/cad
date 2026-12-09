import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBoxWeldPattern,
  buildCChannelWeldPattern,
  analyzeFilletWeldGroup,
} from '../dist/index.js';

test('AWS D1.1 / Blodgett C-Channel Weld Group: matches exact Shigley Table 9-1 Au, centroid, Ju & closed-loop minimum leg sizing', () => {
  // C-channel weld: b = 50 mm flanges, d = 100 mm spine
  const b = 50;
  const d = 100;
  const cPattern = buildCChannelWeldPattern(b, d);

  const res = analyzeFilletWeldGroup({
    segments: cPattern,
    legSizeMM: 8,
    electrode: 'E70XX',
    appliedForceN: [0, -25_000, 0],
    applicationPointMM: [150, 0, 0],
    targetAwsSafetyFactor: 1.25,
  });

  // Exact Shigley Table 9-1 Case 5 closed-form formulas
  const expectedAu = 2 * b + d; // 200 mm
  const expectedXc = (b * b) / (2 * b + d); // 12.5 mm
  const expectedJu = Math.pow(2 * b + d, 3) / 12 - (b * b * Math.pow(b + d, 2)) / (2 * b + d);

  assert.ok(Math.abs(res.section.totalWeldLengthMM - expectedAu) < 1e-9);
  assert.ok(Math.abs(res.section.centroidMM[0] - expectedXc) < 1e-9);
  assert.ok(Math.abs(res.section.centroidMM[1] - 0) < 1e-9);
  assert.ok(Math.abs(res.section.JuMM3 - expectedJu) < 1e-6, `expected Ju=${expectedJu}, got ${res.section.JuMM3}`);

  // Exact peak unit-throat flow at right outer corners (x=50, y=+-50):
  // rx = 37.5, ry = +-50; Mc = -25000 * (150 - 12.5) = -3,437,500 N*mm
  const Mc = -25_000 * (150 - expectedXc);
  const qx = (-Mc * 50) / expectedJu;
  const qy = -25_000 / expectedAu + (Mc * 37.5) / expectedJu;
  const expectedMaxQ = Math.hypot(qx, qy);
  assert.ok(Math.abs(res.maxForceFlowNPerMM - expectedMaxQ) < 1e-6);
  assert.ok(Math.abs(res.criticalPointMM[0] - 50) < 1e-9);
  assert.ok(Math.abs(Math.abs(res.criticalPointMM[1]) - 50) < 1e-9);

  // Exact Gauss-Legendre static equilibrium residuals must vanish
  assert.ok(res.equilibriumResidual.forceN < 1e-6);
  assert.ok(res.equilibriumResidual.momentNmm < 1e-4);

  // Closed-loop sizing check: re-evaluating at requiredMinLegSizeMM must hit targetAwsSafetyFactor = 1.250000
  const sized = analyzeFilletWeldGroup({
    segments: cPattern,
    legSizeMM: res.requiredMinLegSizeMM,
    electrode: 'E70XX',
    appliedForceN: [0, -25_000, 0],
    applicationPointMM: [150, 0, 0],
    targetAwsSafetyFactor: 1.25,
  });
  assert.ok(Math.abs(sized.awsSafetyFactor - 1.25) < 1e-6);
  assert.equal(sized.passesAwsCheck, true);
});

test('3D Out-of-Plane Cantilever Box Weld & Asymmetric L-Weld: exact Blodgett Ixu/Iyu & full 6-DOF equilibrium', () => {
  // 1. Rectangular box weld 80 x 120 mm cantilevered 250 mm out of the XY weld plane
  const b = 80;
  const d = 120;
  const box = analyzeFilletWeldGroup({
    segments: buildBoxWeldPattern(b, d),
    legSizeMM: 10,
    electrode: 'E80XX',
    appliedForceN: [6_000, -18_000, 5_000],
    applicationPointMM: [0, 0, 250],
    appliedMomentNm: [0, 0, 1200],
  });

  // Exact Blodgett Table 9-2 Case 4 second moments of unit area
  const expectedIxu = (d * d * (3 * b + d)) / 6;
  const expectedIyu = (b * b * (b + 3 * d)) / 6;
  assert.ok(Math.abs(box.section.IxuMM3 - expectedIxu) < 1e-6);
  assert.ok(Math.abs(box.section.IyuMM3 - expectedIyu) < 1e-6);
  assert.ok(Math.abs(box.section.IxyuMM3) < 1e-9);
  assert.ok(box.equilibriumResidual.forceN < 1e-6);
  assert.ok(box.equilibriumResidual.momentNmm < 1e-3);

  // 2. Asymmetric L-shaped weld group (Ixyu != 0) under combined 3D biaxial bending + shear + torsion
  const lWeld = analyzeFilletWeldGroup({
    segments: [
      { id: 'horiz', startMM: [0, 0], endMM: [100, 0] },
      { id: 'vert', startMM: [0, 0], endMM: [0, 80] },
    ],
    legSizeMM: 8,
    electrode: 'E70XX',
    appliedForceN: [4_000, -10_000, 3_000],
    applicationPointMM: [40, 20, 180],
  });
  assert.ok(Math.abs(lWeld.section.IxyuMM3) > 1000, 'L-weld must have non-zero product of inertia Ixyu');
  assert.ok(lWeld.equilibriumResidual.forceN < 1e-6, 'unsymmetric L-weld force equilibrium must vanish');
  assert.ok(lWeld.equilibriumResidual.momentNmm < 1e-3, 'unsymmetric L-weld 3D bending+torsion equilibrium must vanish');
});
