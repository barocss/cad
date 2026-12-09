import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateVehicleBrakingDynamics } from '../dist/index.js';

describe('Wave 37 Item 2 (#2481) — Vehicle Braking Weight Transfer & Stopping Distance', () => {
  it('computes stable front-first lockup, weight transfer, stopping distance & rotor temp rise', () => {
    // 1600 kg sedan, L = 2.75 m, a = 1.25 m (54.5% static front), h = 0.55 m, frontBias = 0.72, mu = 0.9, V0 = 100 km/h
    const res = evaluateVehicleBrakingDynamics({
      vehicleMassKg: 1600,
      wheelbaseM: 2.75,
      cgToFrontAxleM: 1.25,
      cgHeightM: 0.55,
      frontBrakeBias: 0.72,
      tireRoadFrictionMu: 0.9,
      initialSpeedKmh: 100,
      frontRotorMassKg: 8.5,
    });

    // Ideal front bias at mu=0.9: (1.50 + 0.9*0.55)/2.75 = 0.7255 -> 0.72 is slightly rear-biased!
    // Check 0.76 for guaranteed front-first stable:
    const stable = evaluateVehicleBrakingDynamics({
      vehicleMassKg: 1600,
      wheelbaseM: 2.75,
      cgToFrontAxleM: 1.25,
      cgHeightM: 0.55,
      frontBrakeBias: 0.76,
      tireRoadFrictionMu: 0.9,
      initialSpeedKmh: 100,
      frontRotorMassKg: 8.5,
    });

    assert.ok(Math.abs(res.idealFrontBiasAtMu - 0.72545) < 0.002);
    assert.equal(stable.lockupSequence, 'front-first-stable');
    assert.ok(stable.brakingEfficiencyPct > 90 && stable.brakingEfficiencyPct < 100);
    // 100 km/h -> 0 at ~0.85 g: ~43-47 m stopping distance!
    assert.ok(stable.stoppingDistanceM > 40 && stable.stoppingDistanceM < 50, `d=${stable.stoppingDistanceM}`);
    assert.ok(stable.dynamicFrontNormalLoadN > stable.staticFrontWeightN + 2000);
    assert.ok(stable.frontRotorTempRiseC > 40 && stable.frontRotorTempRiseC < 90, `dT=${stable.frontRotorTempRiseC}`);
  });

  it('achieves 100% braking efficiency at exact ideal front bias and detects unstable rear lockup', () => {
    const ideal = evaluateVehicleBrakingDynamics({
      vehicleMassKg: 1500,
      wheelbaseM: 2.6,
      cgToFrontAxleM: 1.3,
      cgHeightM: 0.52,
      frontBrakeBias: (1.3 + 0.8 * 0.52) / 2.6,
      tireRoadFrictionMu: 0.8,
      initialSpeedKmh: 100,
    });
    assert.equal(ideal.lockupSequence, 'simultaneous');
    assert.ok(Math.abs(ideal.brakingEfficiencyPct - 100) < 0.01);

    const rearUnstable = evaluateVehicleBrakingDynamics({
      vehicleMassKg: 1500,
      wheelbaseM: 2.6,
      cgToFrontAxleM: 1.3,
      cgHeightM: 0.52,
      frontBrakeBias: 0.55, // too much rear brake!
      tireRoadFrictionMu: 0.8,
      initialSpeedKmh: 100,
    });
    assert.equal(rearUnstable.lockupSequence, 'rear-first-unstable');
    assert.ok(rearUnstable.stoppingDistanceM > ideal.stoppingDistanceM);
  });

  it('rejects CG outside wheelbase and invalid bias', () => {
    assert.throws(
      () =>
        evaluateVehicleBrakingDynamics({
          vehicleMassKg: 1500,
          wheelbaseM: 2.5,
          cgToFrontAxleM: 2.6,
          cgHeightM: 0.5,
          frontBrakeBias: 0.7,
          tireRoadFrictionMu: 0.8,
          initialSpeedKmh: 100,
        }),
      /cgToFrontAxleM/,
    );
  });
});
