import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeCastingSolidificationAndRiser,
  analyzeCastingGatingFill,
} from '../dist/index.js';

test('Wave 23 Item 3 (#2394) — Metal Casting Chvorinov Solidification, Riser & Gating Fill', async (t) => {
  await t.test('sizes an A356 aluminum sand casting top-open vs insulated riser via Chvorinov modulus and feed volume', () => {
    // 20 x 15 x 4 cm aluminum plate: V = 1200 cm^3, A = 2*(300 + 80 + 60) = 880 cm^2 => M_c = 1.3636 cm
    const openRiser = analyzeCastingSolidificationAndRiser({
      alloy: 'a356-aluminum',
      castingVolumeCm3: 1200,
      castingSurfaceAreaCm2: 880,
      modulusSafetyFactor: 1.2,
      riserConfiguration: 'top-open',
      riserHeightToDiameter: 1.0,
    });

    assert.ok(Math.abs(openRiser.castingModulusCm - 1200 / 880) < 1e-9);
    // t_c = 180 * (1.3636)^2 = 334.7 s
    assert.ok(Math.abs(openRiser.castingSolidificationTimeS - 334.71) < 0.2);
    assert.ok(openRiser.riserSolidificationTimeS >= 1.43 * openRiser.castingSolidificationTimeS);
    assert.equal(openRiser.feedVolumeSufficient, true);
    assert.ok(openRiser.castingYieldFraction > 0.5 && openRiser.castingYieldFraction < 0.85);

    // Insulated top sleeve achieves higher casting yield with a smaller riser diameter
    const insulated = analyzeCastingSolidificationAndRiser({
      alloy: 'a356-aluminum',
      castingVolumeCm3: 1200,
      castingSurfaceAreaCm2: 880,
      modulusSafetyFactor: 1.2,
      riserConfiguration: 'top-insulated',
      riserHeightToDiameter: 1.0,
    });
    assert.ok(insulated.riserDiameterCm < openRiser.riserDiameterCm);
    assert.ok(insulated.castingYieldFraction > openRiser.castingYieldFraction);
  });

  await t.test('evaluates bottom-gated vs top-gated mold fill time and Campbell critical velocity limit', () => {
    const bottom = analyzeCastingGatingFill({
      alloy: 'a356-aluminum',
      gatingMode: 'bottom-gated',
      castingVolumeCm3: 1200,
      sprueHeadHeightMm: 180,
      cavityHeightAboveGateMm: 120,
      ingateAreaMm2: 200,
      dischargeCoeff: 0.75,
    });
    const top = analyzeCastingGatingFill({
      alloy: 'a356-aluminum',
      gatingMode: 'top-gated',
      castingVolumeCm3: 1200,
      sprueHeadHeightMm: 180,
      ingateAreaMm2: 200,
      dischargeCoeff: 0.75,
    });

    // Bottom-gated slows down as metal head builds up, so fill time exceeds top-gated
    assert.ok(bottom.fillTimeS > top.fillTimeS * 1.2);
    assert.ok(bottom.meanIngateVelocityMs < bottom.initialIngateVelocityMs);
    // 180 mm head => v_init = 0.75 * sqrt(2*9.80665*0.18) = 1.409 m/s > 0.5 m/s Campbell limit
    assert.equal(bottom.laminarFillSafe, false);

    // Low-head quiescent gating (20 mm head, cd=0.75 => v = 0.47 m/s <= 0.5 m/s) passes Campbell rule
    const gentle = analyzeCastingGatingFill({
      alloy: 'a356-aluminum',
      gatingMode: 'top-gated',
      castingVolumeCm3: 1200,
      sprueHeadHeightMm: 20,
      ingateAreaMm2: 500,
      dischargeCoeff: 0.75,
    });
    assert.equal(gentle.laminarFillSafe, true);
  });
});
