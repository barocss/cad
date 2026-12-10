import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSoilNailWallFhwa } from '../dist/index.js';

test('9 m FHWA GEC-7 soil nail wall satisfies pullout, tendon yield, shotcrete punching & global wedge FS', () => {
  const res = analyzeSoilNailWallFhwa({
    wallHeightM: 9.0,
    soilUnitWeightKnPerM3: 19,
    soilFrictionAngleDeg: 33,
    soilCohesionKpa: 8,
    surchargeLoadKpa: 12,
    nailVerticalSpacingM: 1.5,
    nailHorizontalSpacingM: 1.5,
    nailLengthM: 8.5,
    nailInclinationDeg: 15,
    drillholeDiameterMm: 150,
    ultimateBondStrengthKpa: 120,
    barDiameterMm: 28,
    barYieldStrengthMpa: 520,
    facingThicknessMm: 150,
    bearingPlateWidthMm: 225,
    facingConcreteFcMpa: 28,
  });

  assert.equal(res.numberOfNailRows, 6);
  // Lower rows have shorter active wedge lengths -> longer effective bond lengths behind slip plane
  assert.ok(res.rows[5].effectiveBondLengthM > res.rows[0].effectiveBondLengthM);
  assert.ok(res.globalStabilitySafetyFactor > 1.5);
  assert.ok(res.minPulloutSafetyFactor >= 2.0);
  assert.ok(res.barTensileSafetyFactor >= 1.8);
  assert.ok(res.facingPunchingSafetyFactor >= 1.5);
  assert.equal(res.allFhwaChecksPass, true);
});

test('Shortening soil nails below active wedge depth causes pullout & global stability failure', () => {
  const shortNails = analyzeSoilNailWallFhwa({
    wallHeightM: 9.0,
    soilUnitWeightKnPerM3: 19,
    soilFrictionAngleDeg: 30,
    soilCohesionKpa: 2,
    nailVerticalSpacingM: 1.5,
    nailHorizontalSpacingM: 1.5,
    nailLengthM: 3.5,
    drillholeDiameterMm: 150,
    ultimateBondStrengthKpa: 80,
    barDiameterMm: 25,
  });

  assert.equal(shortNails.allFhwaChecksPass, false);
  assert.ok(shortNails.minPulloutSafetyFactor < 2.0);
});
