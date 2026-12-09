import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAashtoReliabilityZR,
  evaluateAashto1993Log10W18,
  solveRequiredStructuralNumber,
  analyzeFlexiblePavementAashto,
} from '../dist/index.js';

test('AASHTO 1993 reliability Z_R and Structural Number equation inversion round-trip exactly', () => {
  assert.ok(Math.abs(computeAashtoReliabilityZR(95) - -1.645) < 1e-6);
  assert.ok(Math.abs(computeAashtoReliabilityZR(90) - -1.282) < 1e-6);

  const zR = -1.645;
  const s0 = 0.45;
  const dPsi = 1.7;
  const mrPsi = 7500;
  const targetW18 = 10_000_000;
  const sn = solveRequiredStructuralNumber(targetW18, zR, s0, dPsi, mrPsi);
  const logW18 = evaluateAashto1993Log10W18(sn, zR, s0, dPsi, mrPsi);
  assert.ok(Math.abs(logW18 - Math.log10(targetW18)) < 1e-6);
  // Classic 10M ESAL highway over 7500 psi subgrade at 95% reliability requires SN ~ 4.8–5.5
  assert.ok(sn > 4.6 && sn < 5.7);
});

test('interstate flexible asphalt pavement multilayer Structural Number verification', () => {
  // 10M ESAL, 95% reliability, MR = 55 MPa (~8000 psi)
  // Layers: 150 mm HMA (a=0.44) + 250 mm crushed stone base (a=0.14, m=1.0) + 300 mm subbase (a=0.11, m=1.0)
  // SN_prov = 0.44*(150/25.4) + 0.14*(250/25.4) + 0.11*(300/25.4) = 2.598 + 1.378 + 1.299 = 5.276
  const res = analyzeFlexiblePavementAashto({
    designEsalW18: 10_000_000,
    reliabilityPct: 95,
    standardDeviationS0: 0.45,
    initialServiceabilityP0: 4.2,
    terminalServiceabilityPt: 2.5,
    subgradeResilientModulusMpa: 55,
    layers: [
      { name: 'HMA Surface', thicknessMm: 150, layerCoefficientA: 0.44 },
      { name: 'Crushed Stone Base', thicknessMm: 250, layerCoefficientA: 0.14, drainageCoeffM: 1.0 },
      { name: 'Granular Subbase', thicknessMm: 300, layerCoefficientA: 0.11, drainageCoeffM: 1.0 },
    ],
  });

  assert.equal(res.totalPavementThicknessMm, 700);
  assert.ok(Math.abs(res.providedStructuralNumberSn - 5.276) < 0.02);
  assert.equal(res.passesStructuralDesign, true);
  assert.ok(res.allowableEsalCapacityW18 >= 10_000_000);
  assert.ok(res.trafficCapacityRatio >= 1.0);

  // Weak clay subgrade (MR = 25 MPa) with same layers fails structural design
  const weakSubgrade = analyzeFlexiblePavementAashto({
    designEsalW18: 10_000_000,
    reliabilityPct: 95,
    subgradeResilientModulusMpa: 25,
    layers: [
      { thicknessMm: 150, layerCoefficientA: 0.44 },
      { thicknessMm: 250, layerCoefficientA: 0.14 },
      { thicknessMm: 300, layerCoefficientA: 0.11 },
    ],
  });
  assert.equal(weakSubgrade.passesStructuralDesign, false);
  assert.ok(weakSubgrade.requiredStructuralNumberSn > res.requiredStructuralNumberSn + 1.0);
});
