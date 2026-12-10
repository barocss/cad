import assert from 'node:assert/strict';
import test from 'node:test';

import {
  evaluateRandlesImpedance,
  analyzeElectrochemicalImpedanceRandles,
} from '../dist/index.js';

test('Ideal Randles semicircle hits exact apex at f_c = 1/(2*pi*Rct*Cdl) and Warburg 45-deg tail', () => {
  // Rs = 10 Ohm, Rct = 100 Ohm, Cdl = 50 uF -> f_c = 1 / (2*pi*100*50e-6) = 31.831 Hz
  // At f = f_c (omega*Rct*Cdl = 1): Z' = Rs + Rct/2 = 60 Ohm, -Z'' = Rct/2 = 50 Ohm
  const fc = 1 / (2 * Math.PI * 100 * 50e-6);
  const apex = evaluateRandlesImpedance(
    {
      solutionResistanceOhm: 10,
      chargeTransferResistanceOhm: 100,
      doubleLayerCapacitanceF: 50e-6,
    },
    fc,
  );
  assert.ok(Math.abs(apex.zRealOhm - 60) < 1e-9);
  assert.ok(Math.abs(apex.negZImagOhm - 50) < 1e-9);

  // Adding Warburg diffusion produces a ~45 deg phase slope at very low frequency
  const lowFreqWarburg = evaluateRandlesImpedance(
    {
      solutionResistanceOhm: 10,
      chargeTransferResistanceOhm: 50,
      doubleLayerCapacitanceF: 20e-6,
      warburgSigmaOhmSqrtS: 100,
    },
    1e-4,
  );
  // At 1e-4 Hz, Warburg impedance dominates (~4000 Ohm) -> phase near -45 deg
  assert.ok(Math.abs(lowFreqWarburg.phaseDeg - -45) < 1.5);
});

test('EIS Randles sweep computes Stern-Geary constant & ASTM G102 steel corrosion rate', () => {
  // Carbon steel in aerated brine: Rs = 15 Ohm, Rct = 500 Ohm, Area = 2 cm^2 -> Rp = 1000 Ohm*cm^2
  // beta_a = beta_c = 120 mV/dec -> B = 120 / (2 * ln(10)) = 26.058 mV
  // i_corr = 26.058 uA/cm^2 -> CR = 3.27e-3 * 26.058 * 27.92 / 7.87 = 0.302 mm/yr
  const res = analyzeElectrochemicalImpedanceRandles({
    solutionResistanceOhm: 15,
    chargeTransferResistanceOhm: 500,
    doubleLayerCapacitanceF: 40e-6,
    warburgSigmaOhmSqrtS: 15,
    electrodeAreaCm2: 2.0,
    anodicTafelMvPerDec: 120,
    cathodicTafelMvPerDec: 120,
    minFrequencyHz: 0.01,
    maxFrequencyHz: 1e5,
  });

  assert.ok(Math.abs(res.sternGearyConstantMv - 26.058) < 0.02);
  assert.ok(Math.abs(res.corrosionCurrentDensityUaPerCm2 - 26.058) < 0.02);
  assert.ok(Math.abs(res.corrosionRateMmPerYear - 0.302) < 0.005);
  assert.ok(res.sweep.length > 20);
  // High-frequency sweep point converges to Rs = 15 Ohm
  assert.ok(Math.abs(res.sweep[0].zRealOhm - 15) < 0.5);
  assert.ok(res.peakCapacitivePhaseDeg < -40);
});
