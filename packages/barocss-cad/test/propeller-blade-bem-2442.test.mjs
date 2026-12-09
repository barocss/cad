import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateBemRotor } from '../dist/index.js';

describe('Wave 31 Item 1 (#2442) — Blade Element Momentum (BEM) Rotor Aerodynamics', () => {
  it('evaluates a 3-blade horizontal-axis wind turbine with realistic C_P below Betz limit', () => {
    // 20 m radius HAWT at V = 10 m/s, 33.4 rpm (tip speed ratio ~ 7.0)
    const stations = [
      { radiusFraction: 0.25, chordM: 1.8, twistDeg: 14 },
      { radiusFraction: 0.40, chordM: 1.45, twistDeg: 8.5 },
      { radiusFraction: 0.55, chordM: 1.15, twistDeg: 5.0 },
      { radiusFraction: 0.70, chordM: 0.90, twistDeg: 2.8 },
      { radiusFraction: 0.85, chordM: 0.70, twistDeg: 1.2 },
      { radiusFraction: 0.95, chordM: 0.55, twistDeg: 0.4 },
    ];
    const res = evaluateBemRotor({
      mode: 'wind-turbine',
      bladeCount: 3,
      rotorRadiusM: 20,
      hubRadiusM: 2,
      freestreamVelocityMPerS: 10,
      rotationalSpeedRpm: 33.4,
      stations,
    });

    assert.ok(res.tipSpeedRatio > 6.8 && res.tipSpeedRatio < 7.2);
    assert.ok(res.powerCoefficientCp > 0.30 && res.powerCoefficientCp < 0.593, `Cp=${res.powerCoefficientCp}`);
    assert.ok(res.betzEfficiencyRatio > 0.5 && res.betzEfficiencyRatio < 1.0);
    assert.ok(res.totalThrustN > 30000 && res.totalThrustN < 75000, `T=${res.totalThrustN}`);
    assert.ok(res.thrustCoefficientCt > 0.4 && res.thrustCoefficientCt < 1.0, `Ct=${res.thrustCoefficientCt}`);
    assert.ok(res.shaftPowerW > 200000);
    // Prandtl tip loss reduces near tip station
    assert.ok(res.stations[res.stations.length - 1].prandtlLossFactor < res.stations[2].prandtlLossFactor);
  });

  it('evaluates a 2-blade aircraft propeller with positive thrust and propulsive efficiency', () => {
    const stations = [
      { radiusFraction: 0.30, chordM: 0.14, twistDeg: 38 },
      { radiusFraction: 0.45, chordM: 0.15, twistDeg: 30 },
      { radiusFraction: 0.60, chordM: 0.14, twistDeg: 24 },
      { radiusFraction: 0.75, chordM: 0.12, twistDeg: 19 },
      { radiusFraction: 0.90, chordM: 0.09, twistDeg: 15 },
    ];
    const res = evaluateBemRotor({
      mode: 'propeller',
      bladeCount: 2,
      rotorRadiusM: 0.85,
      hubRadiusM: 0.12,
      freestreamVelocityMPerS: 45,
      rotationalSpeedRpm: 2400,
      stations,
    });

    assert.ok(res.totalThrustN > 500, `T=${res.totalThrustN}`);
    assert.ok(res.shaftPowerW > 20000, `P=${res.shaftPowerW}`);
    assert.ok(res.propulsiveEfficiency > 0.65 && res.propulsiveEfficiency < 0.95, `eta=${res.propulsiveEfficiency}`);
    assert.ok(res.advanceRatioJ > 0.5 && res.advanceRatioJ < 0.9);
  });

  it('rejects stations outside hub..tip bounds', () => {
    assert.throws(
      () =>
        evaluateBemRotor({
          mode: 'wind-turbine',
          bladeCount: 3,
          rotorRadiusM: 10,
          hubRadiusM: 2,
          freestreamVelocityMPerS: 8,
          rotationalSpeedRpm: 40,
          stations: [
            { radiusFraction: 0.15, chordM: 1, twistDeg: 10 },
            { radiusFraction: 0.7, chordM: 0.6, twistDeg: 3 },
          ],
        }),
      /radiusFraction/,
    );
  });
});
