import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OPTICAL_MATERIALS,
  SPECTRAL_OPTICS_WGSL,
  evaluateSellmeierIor,
  intersectAsphericSurface,
  refractOpticalRay,
  traceOpticalSystem,
  traceAcrylicLightGuide,
} from '../dist/index.js';

test('Sellmeier dispersion matches Schott N-BK7 & N-SF11 catalog n_d and WGSL shader defines spectral kernel', () => {
  assert.match(SPECTRAL_OPTICS_WGSL, /@compute\s+@workgroup_size\(64\)\s+fn trace_spectral_rays/);
  assert.match(SPECTRAL_OPTICS_WGSL, /fn sellmeierIor/);
  assert.match(SPECTRAL_OPTICS_WGSL, /atomicAdd\(&irradianceAccum/);

  const nbk7_d = evaluateSellmeierIor('N-BK7', 587.56);
  const nbk7_F = evaluateSellmeierIor('N-BK7', 486.13);
  const nbk7_C = evaluateSellmeierIor('N-BK7', 656.27);
  assert.ok(Math.abs(nbk7_d - OPTICAL_MATERIALS['N-BK7'].nd) < 5e-4, `N-BK7 n_d=${nbk7_d}`);
  assert.ok(nbk7_F > nbk7_d && nbk7_d > nbk7_C, 'normal dispersion: blue IOR > green > red');

  const nsf11_d = evaluateSellmeierIor('N-SF11', 587.56);
  assert.ok(Math.abs(nsf11_d - OPTICAL_MATERIALS['N-SF11'].nd) < 5e-4, `N-SF11 n_d=${nsf11_d}`);

  // Direct Snell law verification (< 1e-5 rad) and TIR detection
  const refr = refractOpticalRay([0.5, 0, Math.sqrt(0.75)], [0, 0, -1], 1.0, nbk7_d);
  assert.equal(refr.isTir, false);
  assert.ok(refr.snellErrorRad < 1e-10, `expected Snell error < 1e-10 rad, got ${refr.snellErrorRad}`);

  // Grazing exit from PMMA (n=1.49) to Air at 55° > critical angle 42.1° -> TIR!
  const tir = refractOpticalRay([Math.sin((55 * Math.PI) / 180), 0, Math.cos((55 * Math.PI) / 180)], [0, 0, -1], 1.4917, 1.0);
  assert.equal(tir.isTir, true);
  assert.equal(tir.fresnelReflectance, 1.0);
});

test('Achromatic doublet (N-BK7 + N-SF11) suppresses chromatic aberration vs singlet with Snell error < 1e-5 rad', () => {
  // 1. N-BK7 Biconvex Singlet (f ≈ 50 mm)
  const singlet = [
    { vertexZMM: 0, radiusMM: 51.68, semiApertureMM: 12.5, materialAfter: 'N-BK7' },
    { vertexZMM: 6, radiusMM: -51.68, semiApertureMM: 12.5, materialAfter: 'Air' },
  ];
  const sPre = traceOpticalSystem(singlet, {
    sensorZMM: 54,
    entrancePupilRadiusMM: 8,
    wavelengthsNm: [486.1, 587.6, 656.3],
    raysPerWavelength: 121,
  });
  const singletFocusD = sPre.perWavelength[1].bestFocusZMM;
  const sRes = traceOpticalSystem(singlet, {
    sensorZMM: singletFocusD,
    sensorSizeMM: 2.0,
    sensorResolution: 48,
    entrancePupilRadiusMM: 8,
    wavelengthsNm: [486.1, 587.6, 656.3],
    raysPerWavelength: 169,
  });

  // 2. Cemented Achromatic Doublet (Crown N-BK7 + Flint N-SF11, textbook Fraunhofer F/C correction, f ≈ 50 mm)
  const doublet = [
    { vertexZMM: 0, radiusMM: 30.9, conicK: -0.35, semiApertureMM: 12.5, materialAfter: 'N-BK7' },
    { vertexZMM: 6.0, radiusMM: -30.9, semiApertureMM: 12.5, materialAfter: 'N-SF11' },
    { vertexZMM: 8.5, radiusMM: -65.7, semiApertureMM: 12.5, materialAfter: 'Air' },
  ];
  const dPre = traceOpticalSystem(doublet, {
    sensorZMM: 54,
    entrancePupilRadiusMM: 8,
    wavelengthsNm: [486.1, 587.6, 656.3],
    raysPerWavelength: 121,
  });
  const doubletFocusD = dPre.perWavelength[1].bestFocusZMM;
  const dRes = traceOpticalSystem(doublet, {
    sensorZMM: doubletFocusD,
    sensorSizeMM: 2.0,
    sensorResolution: 48,
    entrancePupilRadiusMM: 8,
    wavelengthsNm: [486.1, 587.6, 656.3],
    raysPerWavelength: 169,
  });

  assert.equal(sRes.meetsSnellTolerance1e5Rad, true);
  assert.equal(dRes.meetsSnellTolerance1e5Rad, true);
  assert.ok(sRes.maxSnellErrorRad < 1e-5);
  assert.ok(dRes.maxSnellErrorRad < 1e-5);
  assert.ok(
    dRes.longitudinalChromaticAberrationMM < sRes.longitudinalChromaticAberrationMM * 0.5,
    `expected doublet LCA (${dRes.longitudinalChromaticAberrationMM}mm) < 50% of singlet LCA (${sRes.longitudinalChromaticAberrationMM}mm)`,
  );
  assert.ok(dRes.peakLux > 0 && dRes.opticalEfficiencyPct > 75);

  // Verify exact Newton-Raphson intersection on an even-asphere surface
  const asph = intersectAsphericSurface([5, 0, -10], [0, 0, 1], {
    vertexZMM: 0,
    radiusMM: 40,
    conicK: -0.5,
    asphereEven: [1e-6, -2e-9, 0],
    semiApertureMM: 12,
    materialAfter: 'N-BK7',
  });
  assert.equal(asph.hit, true);
  assert.ok(Math.abs(asph.radialMM - 5) < 1e-9);
});

test('traceAcrylicLightGuide propagates PMMA LED rays via TIR with high out-coupling efficiency', () => {
  const res = traceAcrylicLightGuide({
    lengthMM: 80,
    heightMM: 12,
    exitHeightMM: 12,
    ledHalfAngleDeg: 32,
    rayCount: 160,
    material: 'PMMA',
  });

  assert.ok(res.totalTirBounces > 150, `expected >150 TIR bounces, got ${res.totalTirBounces}`);
  assert.ok(res.outCouplingEfficiencyPct > 90, `expected >90% TIR efficiency, got ${res.outCouplingEfficiencyPct}%`);
  assert.ok(res.maxSnellErrorRad < 1e-5);
});
