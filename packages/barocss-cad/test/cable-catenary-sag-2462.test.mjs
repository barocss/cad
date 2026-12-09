import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCableCatenary } from '../dist/index.js';

describe('Wave 34 Item 2 (#2462) — Overhead & Mooring Catenary Cable Statics', () => {
  it('solves exact hyperbolic catenary from horizontal tension and round-trips via targetSagM', () => {
    // 300 m transmission line span, ACSR conductor 1.6 kg/m, d = 28 mm, H = 25000 N
    const direct = evaluateCableCatenary({
      spanM: 300,
      cableMassKgPerM: 1.6,
      cableDiameterMM: 28,
      horizontalTensionN: 25000,
      ratedBreakingLoadN: 120000,
    });

    // Exact catenary sag is slightly larger than parabolic w*S^2/(8*H)
    assert.ok(direct.exactSagM > direct.parabolicSagM);
    assert.ok(direct.exactSagM > 6.8 && direct.exactSagM < 7.3, `sag=${direct.exactSagM}`);
    assert.ok(direct.arcLengthM > 300 && direct.slackLengthM > 0.3);
    assert.ok(Math.abs(direct.maxSupportTensionN - (25000 + direct.resultantLoadNPerM * direct.exactSagM)) < 1e-6);
    assert.ok(direct.breakingSafetyFactor > 4.5);

    // Round-trip: solve from exactSagM -> recovers H = 25000 N!
    const inverse = evaluateCableCatenary({
      spanM: 300,
      cableMassKgPerM: 1.6,
      cableDiameterMM: 28,
      targetSagM: direct.exactSagM,
    });
    assert.ok(Math.abs(inverse.horizontalTensionN - 25000) < 1e-3);
  });

  it('computes combined ice accretion and transverse wind drag resultant load', () => {
    const bare = evaluateCableCatenary({
      spanM: 250,
      cableMassKgPerM: 1.2,
      cableDiameterMM: 24,
      horizontalTensionN: 20000,
    });
    const storm = evaluateCableCatenary({
      spanM: 250,
      cableMassKgPerM: 1.2,
      cableDiameterMM: 24,
      horizontalTensionN: 20000,
      radialIceThicknessMM: 12.5,
      windSpeedMPerS: 25,
    });

    assert.ok(storm.iceWeightNPerM > 10);
    assert.ok(storm.windLoadNPerM > 15);
    assert.ok(storm.resultantLoadNPerM > bare.resultantLoadNPerM * 2);
    assert.ok(storm.exactSagM > bare.exactSagM * 2);
  });

  it('requires specifying exactly one of horizontalTensionN or targetSagM', () => {
    assert.throws(
      () =>
        evaluateCableCatenary({
          spanM: 100,
          cableMassKgPerM: 1,
          cableDiameterMM: 20,
          horizontalTensionN: 10000,
          targetSagM: 2,
        }),
      /exactly one/i,
    );
  });
});
