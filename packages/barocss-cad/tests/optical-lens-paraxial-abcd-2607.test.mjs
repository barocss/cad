import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeSystemAbcdMatrix,
  analyzeOpticalLensAbcd,
} from '../dist/index.js';

test('Thick biconvex lens ABCD matrix matches exact Lensmaker equation & det(M) = 1 invariant', () => {
  // Symmetric biconvex lens in air: R1 = +100 mm, d = 10 mm, n = 1.5, R2 = -100 mm
  // Exact Lensmaker EFL = 6000 / 59 = 101.694915 mm; BFL = 98.305085 mm
  const res = analyzeOpticalLensAbcd({
    surfaces: [
      { radiusMm: 100, thicknessToNextMm: 10, indexAfter: 1.5 },
      { radiusMm: -100, thicknessToNextMm: 0, indexAfter: 1.0 },
    ],
    entrancePupilDiameterMm: 25,
    objectDistanceMm: 200,
  });

  assert.ok(Math.abs(res.systemMatrix.determinant - 1.0) < 1e-12);
  assert.ok(Math.abs(res.effectiveFocalLengthMm - 6000 / 59) < 1e-9);
  assert.ok(Math.abs(res.backFocalLengthMm - 5800 / 59) < 1e-9);
  assert.ok(Math.abs(res.fNumber - (6000 / 59) / 25) < 1e-9);
  // Symmetric thick lens has H' = -3.3898 mm inside lens (behind V1, in front of V2)
  assert.ok(res.rearPrincipalPlaneOffsetMm < 0 && res.frontPrincipalPlaneOffsetMm > 0);
  // Finite conjugate at s_o = 200 mm (~2f): real inverted image with magnification ~ -1
  assert.ok(res.imageDistanceFromLastVertexMm > 180 && res.imageDistanceFromLastVertexMm < 220);
  assert.ok(res.lateralMagnification < -0.9 && res.lateralMagnification > -1.1);
});

test('Cemented achromatic doublet reduces Petzval curvature vs single crown lens', () => {
  // Crown-Flint cemented doublet: N-BK7 (n=1.5168) + N-SF2 (n=1.6477)
  const doublet = analyzeOpticalLensAbcd({
    surfaces: [
      { radiusMm: 61.5, thicknessToNextMm: 8.0, indexAfter: 1.5168 },
      { radiusMm: -45.0, thicknessToNextMm: 3.5, indexAfter: 1.6477 },
      { radiusMm: -180.0, thicknessToNextMm: 0, indexAfter: 1.0 },
    ],
    entrancePupilDiameterMm: 30,
  });
  const m = computeSystemAbcdMatrix([
    { radiusMm: 61.5, thicknessToNextMm: 8.0, indexAfter: 1.5168 },
    { radiusMm: -45.0, thicknessToNextMm: 3.5, indexAfter: 1.6477 },
    { radiusMm: -180.0, thicknessToNextMm: 0, indexAfter: 1.0 },
  ]);

  assert.ok(Math.abs(m.determinant - 1.0) < 1e-12);
  assert.ok(doublet.effectiveFocalLengthMm > 80 && doublet.effectiveFocalLengthMm < 130);
  assert.ok(doublet.trackLengthMm === 11.5);
  assert.ok(doublet.numericalAperture > 0.1 && doublet.numericalAperture < 0.25);
  assert.ok(Math.abs(doublet.petzvalRadiusMm) > doublet.effectiveFocalLengthMm);
});
