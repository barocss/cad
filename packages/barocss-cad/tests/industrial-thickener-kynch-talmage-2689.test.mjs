import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTalmageFitchUnitArea,
  analyzeIndustrialThickener,
} from '../dist/index.js';

test('Talmage-Fitch critical solids flux G_L = C0*H0/tu and unit area convert exactly to m2/tpd', () => {
  const tf = computeTalmageFitchUnitArea(1.0, 200, 0.5);
  // G_L = 400 kg/(m2*hr) -> 9.6 t/(m2*day) -> UA = 1 / 9.6 = 0.104167 m2/tpd
  assert.equal(tf.criticalFluxKgPerM2Hr, 400);
  assert.ok(Math.abs(tf.unitAreaM2PerTpd - 1 / 9.6) < 1e-9);
});

test('500 tph tailings thickener preserves exact slurry volumetric balance & switches cleanly between thickening and clarification limits', () => {
  const thickLimited = analyzeIndustrialThickener({
    drySolidsFeedTph: 500,
    feedSolidsMassFraction: 0.2,
    underflowSolidsMassFraction: 0.58,
    solidDensityKgPerM3: 2700,
    batchInitialHeightM: 1.0,
    batchInitialConcKgPerM3: 230,
    talmageUnderflowTimeHr: 0.65,
    freeSettlingVelocityMPerHr: 3.5,
    areaSafetyFactor: 1.25,
    rakeTorqueFactorK: 200,
  });

  // Exact volumetric conservation: Q_feed == Q_overflow + Q_underflow
  assert.ok(
    Math.abs(
      thickLimited.feedSlurryRateM3PerHr -
        (thickLimited.overflowWaterRateM3PerHr + thickLimited.underflowSlurryRateM3PerHr)
    ) < 1e-9
  );
  assert.equal(thickLimited.governingMode, 'thickening_limited');
  assert.ok(thickLimited.thickenerDiameterM > 35 && thickLimited.thickenerDiameterM < 60);
  assert.ok(thickLimited.operatingRiseRateMPerHr < 3.5);
  assert.ok(thickLimited.rakeDesignTorqueKnM > 250 && thickLimited.rakeDrivePowerKw > 0);

  // Very slow free-settling velocity shifts design to clarification_limited
  const clarLimited = analyzeIndustrialThickener({
    drySolidsFeedTph: 500,
    feedSolidsMassFraction: 0.2,
    underflowSolidsMassFraction: 0.58,
    solidDensityKgPerM3: 2700,
    batchInitialHeightM: 1.0,
    batchInitialConcKgPerM3: 230,
    talmageUnderflowTimeHr: 0.65,
    freeSettlingVelocityMPerHr: 0.8,
    areaSafetyFactor: 1.25,
  });
  assert.equal(clarLimited.governingMode, 'clarification_limited');
  assert.ok(clarLimited.thickenerDiameterM > thickLimited.thickenerDiameterM);
});
