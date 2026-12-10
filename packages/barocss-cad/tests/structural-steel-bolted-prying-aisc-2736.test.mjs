import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBoltedPryingAisc } from '../dist/index.js';

describe('Wave 79-2: AISC Part 9 (Thornton) Bolted T-Stub Prying Action (#2736)', () => {
  const baseHanger = {
    factoredTensionPerBoltKn: 140,
    boltDesignTensionCapacityKn: 220,
    flangeThicknessMm: 22,
    flangeTensileStrengthFuMpa: 450,
    tributaryLengthPerBoltMm: 100,
    boltDiameterMm: 24,
    boltHoleDiameterMm: 26,
    boltToStemDistanceBMm: 50,
    boltToEdgeDistanceAMm: 45,
  };

  it('distinguishes thick non-prying flange, combined prying, and thin flange hinge regimes', () => {
    const thickFlange = analyzeBoltedPryingAisc({
      ...baseHanger,
      flangeThicknessMm: 36,
    });
    const mediumFlange = analyzeBoltedPryingAisc({
      ...baseHanger,
      flangeThicknessMm: 22,
    });
    const thinFlange = analyzeBoltedPryingAisc({
      ...baseHanger,
      flangeThicknessMm: 12,
    });

    assert.equal(thickFlange.governingLimitState, 'bolt_tension_no_prying');
    assert.ok(Math.abs(thickFlange.availableTensionPerBoltKn - 220) < 1e-9);
    assert.equal(thickFlange.actualPryingForceQKn, 0);
    assert.equal(thickFlange.isAdequate, true);

    assert.equal(mediumFlange.governingLimitState, 'combined_bolt_and_flange_prying');
    assert.ok(mediumFlange.availableTensionPerBoltKn < 220);
    assert.ok(mediumFlange.actualPryingForceQKn > 0);
    assert.ok(mediumFlange.totalBoltForceWithPryingKn > baseHanger.factoredTensionPerBoltKn);

    assert.equal(thinFlange.governingLimitState, 'flange_bending_hinge');
    assert.ok(thinFlange.availableTensionPerBoltKn < mediumFlange.availableTensionPerBoltKn);
    assert.equal(thinFlange.isAdequate, false);
  });

  it('caps effective edge distance at 1.25*b and enforces equilibrium T_u + Q = B at T_avail', () => {
    const res = analyzeBoltedPryingAisc({
      ...baseHanger,
      boltToEdgeDistanceAMm: 120, // exceeds 1.25 * 50 = 62.5 mm
      flangeThicknessMm: 22,
    });
    assert.ok(Math.abs(res.effectiveEdgeDistanceAMm - 62.5) < 1e-9);

    // At T_u = T_avail in combined prying regime, total bolt force T_u + Q equals B exactly
    const atLimit = analyzeBoltedPryingAisc({
      ...baseHanger,
      boltToEdgeDistanceAMm: 120,
      flangeThicknessMm: 22,
      factoredTensionPerBoltKn: res.availableTensionPerBoltKn,
    });
    assert.ok(Math.abs(atLimit.totalBoltForceWithPryingKn - baseHanger.boltDesignTensionCapacityKn) < 1e-6);

    assert.throws(() =>
      analyzeBoltedPryingAisc({ ...baseHanger, boltToStemDistanceBMm: 8 })
    );
  });
});
