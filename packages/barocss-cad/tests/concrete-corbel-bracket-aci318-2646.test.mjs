import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeAci318CorbelMaxShearKN,
  analyzeConcreteCorbelAci318,
} from '../dist/index.js';

test('ACI 318-19 Table 22.9.4.4 shear-friction ceiling respects 0.2*fc, 3.3+0.08*fc, and 11 MPa caps', () => {
  // For f'c = 35 MPa: min(0.2*35=7.0, 3.3+2.8=6.1, 11.0) = 6.1 MPa -> 6.1 * 350 * 400 / 1000 = 854 kN
  const vn35 = computeAci318CorbelMaxShearKN({
    widthMm: 350,
    effectiveDepthMm: 400,
    concreteFcMPa: 35,
  });
  assert.ok(Math.abs(vn35 - 854) < 1e-6);

  // For f'c = 25 MPa: min(5.0, 5.3, 11.0) = 5.0 MPa -> 5.0 * 350 * 400 / 1000 = 700 kN
  const vn25 = computeAci318CorbelMaxShearKN({
    widthMm: 350,
    effectiveDepthMm: 400,
    concreteFcMPa: 25,
  });
  assert.ok(Math.abs(vn25 - 700) < 1e-6);
});

test('Reinforced concrete precast beam corbel enforces Nuc >= 0.2*Vu, primary steel Asc & closed ties Ah', () => {
  // Column corbel bw = 350 mm, h = 450 mm, d = 400 mm, h_outer = 250 mm, av = 180 mm
  // Vu = 400 kN, Nuc omitted -> ACI enforces Nuc = 0.20 * 400 = 80 kN
  const res = analyzeConcreteCorbelAci318({
    widthMm: 350,
    totalDepthAtFaceMm: 450,
    effectiveDepthMm: 400,
    depthAtOuterEdgeMm: 250,
    shearSpanMm: 180,
    concreteFcMPa: 35,
    rebarFyMPa: 420,
    factoredShearKN: 400,
    bearingPlateAreaMm2: 300 * 150, // 45,000 mm^2 -> phi*Bn = 0.65*0.85*35*45 = 870 kN >> 400 kN
  });

  assert.equal(res.passesAci318Checks, true);
  assert.ok(Math.abs(res.designHorizontalTensionKN - 80) < 1e-9);
  // Mu = 400*0.18 + 80*0.05 = 76.0 kN*m
  assert.ok(Math.abs(res.factoredMomentKNm - 76.0) < 1e-9);
  // Avf = 400000 / (0.75 * 1.4 * 420) = 907 mm^2; An = 80000 / (0.75 * 420) = 254 mm^2
  assert.ok(Math.abs(res.shearFrictionSteelMm2 - 907.03) < 0.5);
  assert.ok(Math.abs(res.tensionTieSteelMm2 - 253.97) < 0.5);
  assert.ok(res.requiredPrimarySteelAscMm2 >= res.flexuralSteelMm2 + res.tensionTieSteelMm2 - 1e-6);
  assert.ok(
    Math.abs(
      res.requiredClosedTiesAhMm2 -
        0.5 * (res.requiredPrimarySteelAscMm2 - res.tensionTieSteelMm2),
    ) < 1e-9,
  );
});
