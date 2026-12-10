import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePlittPartition,
  analyzeSlurryHydrocyclonePlitt,
} from '../dist/index.js';

test('Plitt partition curve equals 0.50 corrected at d = d50c and approaches Rf as d -> 0', () => {
  const pZero = evaluatePlittPartition(0, 75, 2.5, 0.22);
  assert.equal(pZero.correctedEfficiency, 0);
  assert.ok(Math.abs(pZero.actualEfficiency - 0.22) < 1e-12);

  const pCut = evaluatePlittPartition(75, 75, 2.5, 0.22);
  assert.ok(Math.abs(pCut.correctedEfficiency - 0.5) < 1e-12);
  assert.ok(Math.abs(pCut.actualEfficiency - (0.22 + 0.78 * 0.5)) < 1e-12);

  const pCoarse = evaluatePlittPartition(500, 75, 2.5, 0.22);
  assert.ok(pCoarse.actualEfficiency > 0.999);
});

test('250 mm quartz slurry hydrocyclone obeys Plitt cut-size, pressure drop & spigot-split physics', () => {
  const base = analyzeSlurryHydrocyclonePlitt({
    cycloneDiameterMm: 250,
    inletDiameterMm: 75,
    vortexFinderDiameterMm: 90,
    spigotDiameterMm: 50,
    freeVortexHeightMm: 600,
    feedFlowRateM3PerHr: 55,
    feedSolidsVolumeFraction: 0.22,
    solidDensityKgPerM3: 2650,
  });

  // Realistic 250 mm industrial grinding-circuit cyclone metrics
  assert.ok(base.d50cMicrons > 25 && base.d50cMicrons < 120, `d50c=${base.d50cMicrons}`);
  assert.ok(base.pressureDropKpa > 50 && base.pressureDropKpa < 250, `dP=${base.pressureDropKpa}`);
  assert.ok(base.bypassFractionRf > 0.05 && base.bypassFractionRf < 0.45, `Rf=${base.bypassFractionRf}`);
  assert.ok(base.sharpnessM > 1.0 && base.sharpnessM < 4.5, `m=${base.sharpnessM}`);
  assert.ok(Math.abs(base.underflowRateM3PerHr + base.overflowRateM3PerHr - 55) < 1e-9);
  assert.ok(base.d25cMicrons < base.d50cMicrons && base.d50cMicrons < base.d75cMicrons);
  assert.equal(base.sprayDischargeRegime, true);

  // Opening spigot diameter Du increases underflow split and produces a finer cut d50c
  const widerSpigot = analyzeSlurryHydrocyclonePlitt({
    cycloneDiameterMm: 250,
    inletDiameterMm: 75,
    vortexFinderDiameterMm: 90,
    spigotDiameterMm: 62,
    freeVortexHeightMm: 600,
    feedFlowRateM3PerHr: 55,
    feedSolidsVolumeFraction: 0.22,
    solidDensityKgPerM3: 2650,
  });
  assert.ok(widerSpigot.volumetricFlowSplitS > base.volumetricFlowSplitS);
  assert.ok(widerSpigot.d50cMicrons < base.d50cMicrons);
});
