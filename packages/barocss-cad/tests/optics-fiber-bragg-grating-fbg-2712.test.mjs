import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateFbgReflectivity,
  analyzeFiberBraggGrating,
} from '../dist/index.js';

test('1550 nm C-band uniform FBG matches Erdogan CMT peak reflectivity, FWHM, strain & thermal sensitivities', () => {
  const res = analyzeFiberBraggGrating({
    gratingPeriodNm: 535.221,
    effectiveCoreIndexNeff: 1.448,
    indexModulationDeltaN: 2.5e-4,
    gratingLengthMm: 10,
    modeOverlapFactorEta: 0.8,
    appliedAxialStrainMicrostrain: 1000,
    temperatureChangeC: 50,
  });

  // lambda_B0 = 2 * 1.448 * 535.221 = 1550.000 nm
  assert.ok(Math.abs(res.referenceBraggWavelengthNm - 1550) < 0.01);
  // Classical silica 1550 nm FBG sensitivities: ~1.21 pm/ue and ~11.1 pm/C
  assert.ok(res.strainSensitivityPmPerMicrostrain > 1.18 && res.strainSensitivityPmPerMicrostrain < 1.24);
  assert.ok(res.temperatureSensitivityPmPerC > 10.5 && res.temperatureSensitivityPmPerC < 11.6);
  // +1000 ue (+1.21 nm) + 50 C (+0.55 nm) -> ~1551.76 nm
  assert.ok(res.shiftedBraggWavelengthNm > 1551.6 && res.shiftedBraggWavelengthNm < 1551.9);

  // Strong 10 mm grating: kappa*L ~ 4.05 -> R_max = tanh^2(4.05) > 0.998 (> 27 dB notch)
  assert.ok(res.peakReflectivity > 0.998);
  assert.ok(res.transmissionNotchDepthDb > 27);
  assert.ok(res.fwhmBandwidthNm > 0.1 && res.fwhmBandwidthNm < res.firstZeroBandwidthNm);

  // Verify exact FWHM midpoint matches 0.5 * R_max
  const rAtHalf = evaluateFbgReflectivity(
    res.referenceBraggWavelengthNm + 0.5 * res.fwhmBandwidthNm,
    res.referenceBraggWavelengthNm,
    1.448,
    res.couplingCoeffKappaPerM,
    0.01
  );
  assert.ok(Math.abs(rAtHalf - 0.5 * res.peakReflectivity) < 1e-4);
});

test('Weak FBG grating has lower reflectivity and narrower FWFZ approaching lambda_B^2 / (n_eff * L)', () => {
  const weak = analyzeFiberBraggGrating({
    gratingPeriodNm: 535.221,
    effectiveCoreIndexNeff: 1.448,
    indexModulationDeltaN: 1.0e-5,
    gratingLengthMm: 10,
  });
  const weakLimitNm = (1550e-9 * 1550e-9) / (1.448 * 0.01) * 1e9; // ~0.166 nm
  assert.ok(weak.peakReflectivity < 0.05);
  assert.ok(Math.abs(weak.firstZeroBandwidthNm - weakLimitNm) / weakLimitNm < 0.01);
});
