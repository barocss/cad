import test from 'node:test';
import assert from 'node:assert/strict';

import {
  integratePsdProfileGrms,
  analyzeRandomVibrationMiles,
} from '../dist/index.js';

test('Wave 28 Item 1 (#2423) — Random-Vibration PSD (Miles Equation) & Steinberg 3-Band Fatigue', async (t) => {
  const nasaGevsProfile = [
    { frequencyHz: 20, psdG2PerHz: 0.026 },
    { frequencyHz: 50, psdG2PerHz: 0.16 },
    { frequencyHz: 800, psdG2PerHz: 0.16 },
    { frequencyHz: 2000, psdG2PerHz: 0.026 },
  ];

  await t.test('integrates NASA GEVS qualification PSD to 14.1 Grms and solves Miles SDOF response', () => {
    const summary = integratePsdProfileGrms(nasaGevsProfile);
    // NASA GSFC-STD-7000 (GEVS) qualification overall level is famously 14.1 Grms!
    assert.ok(Math.abs(summary.overallInputGrms - 14.1) < 0.15);

    const resp = analyzeRandomVibrationMiles({
      naturalFrequencyHz: 200,
      qualityFactorQ: 10,
      psdProfile: nasaGevsProfile,
      durationS: 180,
      stressPerGMpa: 1.5,
      snReferenceStressMpa: 150,
      snReferenceCycles: 1e6,
      snSlopeB: 6.4,
    });

    assert.ok(Math.abs(resp.psdAtFnG2PerHz - 0.16) < 1e-9);
    // Miles: sqrt((pi/2) * 200 * 10 * 0.16) = sqrt(502.655) = 22.42 Grms
    assert.ok(Math.abs(resp.responseGrms - 22.42) < 0.05);
    assert.ok(Math.abs(resp.response3SigmaG - 67.26) < 0.15);
    assert.ok(resp.peak3SigmaDisplacementMm > 0.3 && resp.peak3SigmaDisplacementMm < 0.6);
    assert.ok(resp.steinbergCumulativeDamage !== null && resp.steinbergCumulativeDamage < 0.7);
    assert.equal(resp.fatigueSafe, true);
  });

  await t.test('flags Steinberg fatigue failure under severe high-Q / high-stress random vibration', () => {
    const fail = analyzeRandomVibrationMiles({
      naturalFrequencyHz: 200,
      qualityFactorQ: 25,
      psdProfile: nasaGevsProfile,
      durationS: 3600,
      stressPerGMpa: 3.5,
      snReferenceStressMpa: 120,
      snReferenceCycles: 1e6,
      snSlopeB: 6.4,
    });
    assert.ok(fail.steinbergCumulativeDamage !== null && fail.steinbergCumulativeDamage > 1.0);
    assert.equal(fail.fatigueSafe, false);
  });
});
