import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLaminaReducedQ,
  computeTransformedQbar,
  analyzeCompositeLaminateClt,
} from '../dist/index.js';

const AS4_3501_6 = {
  name: 'AS4/3501-6 Carbon/Epoxy',
  e1MPa: 142000,
  e2MPa: 10300,
  g12MPa: 7200,
  nu12: 0.27,
  xtMPa: 2280,
  xcMPa: 1440,
  ytMPa: 57,
  ycMPa: 228,
  s12MPa: 71,
};

test('Quasi-isotropic [0/45/-45/90]s CFRP laminate exhibits isotropic in-plane Ex == Ey and B == 0', () => {
  const q = computeLaminaReducedQ(AS4_3501_6);
  assert.ok(q[0][0] > 142000 && q[0][0] < 144000);
  const q90 = computeTransformedQbar(AS4_3501_6, 90);
  assert.ok(Math.abs(q90[0][0] - q[1][1]) < 1e-6);
  assert.ok(Math.abs(q90[1][1] - q[0][0]) < 1e-6);

  const angles = [0, 45, -45, 90, 90, -45, 45, 0];
  const plies = angles.map((angleDeg) => ({
    material: AS4_3501_6,
    angleDeg,
    thicknessMM: 0.125,
  }));

  // Total thickness = 1.0 mm, apply uniaxial tension Nx = 400 N/mm (400 MPa average stress)
  const res = analyzeCompositeLaminateClt(plies, { nNPerMM: [400, 0, 0] });
  assert.equal(res.totalThicknessMM, 1.0);
  assert.equal(res.isSymmetric, true);
  assert.equal(res.isBalanced, true);

  // Quasi-isotropic identity: Ex == Ey and Gxy == Ex / (2*(1 + nu_xy))
  assert.ok(Math.abs(res.effectiveExMPa - res.effectiveEyMPa) < 1e-4);
  const expectedG = res.effectiveExMPa / (2 * (1 + res.effectiveNuXy));
  assert.ok(Math.abs(res.effectiveGxyMPa - expectedG) < 1e-3);
  assert.ok(res.effectiveExMPa > 50000 && res.effectiveExMPa < 62000);
  assert.ok(res.effectiveNuXy > 0.28 && res.effectiveNuXy < 0.34);

  // Under uniaxial X tension, 90-degree plies experience transverse matrix tension first -> critical ply is 90 deg!
  const critPly = res.plies[res.criticalPlyIndex];
  assert.equal(critPly.angleDeg, 90);
  assert.ok(res.minTsaiWuReserveFactor < 1.0); // 400 MPa exceeds 90-deg ply matrix cracking strength (~300 MPa)
  assert.equal(res.firstPlyFailureSafe, false);
});

test('Asymmetric [0/90] cross-ply exhibits nonzero B-matrix extension-bending coupling', () => {
  const plies = [
    { material: AS4_3501_6, angleDeg: 0, thicknessMM: 0.5 },
    { material: AS4_3501_6, angleDeg: 90, thicknessMM: 0.5 },
  ];
  const res = analyzeCompositeLaminateClt(plies, { nNPerMM: [100, 0, 0] });
  assert.equal(res.isSymmetric, false);
  // B11 must be nonzero and opposite sign to B22
  assert.ok(Math.abs(res.matrixB[0][0]) > 1000);
  assert.ok(Math.abs(res.matrixB[0][0] + res.matrixB[1][1]) < 1e-6);
  // Pure membrane pull Nx induces non-zero curvature kappaX due to B-matrix coupling!
  assert.ok(Math.abs(res.curvaturePerMM[0]) > 1e-5);

  // Extension-bending coupling sharply lowers asymmetric [0/90] FPF load vs symmetric [0/90/90/0]
  const symPlies = [
    { material: AS4_3501_6, angleDeg: 0, thicknessMM: 0.25 },
    { material: AS4_3501_6, angleDeg: 90, thicknessMM: 0.25 },
    { material: AS4_3501_6, angleDeg: 90, thicknessMM: 0.25 },
    { material: AS4_3501_6, angleDeg: 0, thicknessMM: 0.25 },
  ];
  const symRes = analyzeCompositeLaminateClt(symPlies, { nNPerMM: [100, 0, 0] });
  assert.equal(symRes.isSymmetric, true);
  assert.equal(symRes.firstPlyFailureSafe, true);
  assert.ok(symRes.minTsaiWuReserveFactor > res.minTsaiWuReserveFactor * 2);

  // Under a moderate load (Nx = 20 N/mm), asymmetric [0/90] remains FPF-safe
  const lowLoadAsym = analyzeCompositeLaminateClt(plies, { nNPerMM: [20, 0, 0] });
  assert.equal(lowLoadAsym.firstPlyFailureSafe, true);
});
