import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isentropicAreaRatio,
  solveMachFromAreaRatio,
  evaluateNormalShock,
  evaluateDeLavalNozzle,
} from '../dist/index.js';

describe('Wave 33 Item 3 (#2455) — 1D Compressible de Laval Nozzle & Normal Shock Solver', () => {
  it('inverts isentropic area-Mach relation on both subsonic and supersonic branches', () => {
    // At gamma = 1.4, M = 2.0 => A/A* = 1.6875 exactly!
    const ar2 = isentropicAreaRatio(2.0, 1.4);
    assert.ok(Math.abs(ar2 - 1.6875) < 1e-6, `A/A*=${ar2}`);

    const mSup = solveMachFromAreaRatio(ar2, 'supersonic', 1.4);
    const mSub = solveMachFromAreaRatio(ar2, 'subsonic', 1.4);
    assert.ok(Math.abs(mSup - 2.0) < 1e-8);
    assert.ok(mSub > 0.35 && mSub < 0.40);
    assert.ok(Math.abs(isentropicAreaRatio(mSub, 1.4) - ar2) < 1e-8);
  });

  it('reproduces exact Rankine-Hugoniot normal shock tables at M1 = 2.0 (gamma = 1.4)', () => {
    // NACA 1135 / Anderson Table A.2 at M1 = 2.0, gamma = 1.4:
    // M2 = 0.57735, P2/P1 = 4.50, rho2/rho1 = 2.6667, T2/T1 = 1.6875, P02/P01 = 0.72087
    const sh = evaluateNormalShock(2.0, 1.4);
    assert.ok(Math.abs(sh.downstreamMach - 0.57735) < 1e-4);
    assert.ok(Math.abs(sh.staticPressureRatioP2OverP1 - 4.5) < 1e-9);
    assert.ok(Math.abs(sh.densityRatioRho2OverRho1 - 8 / 3) < 1e-9);
    assert.ok(Math.abs(sh.staticTempRatioT2OverT1 - 1.6875) < 1e-9);
    assert.ok(Math.abs(sh.totalPressureRatioP02OverP01 - 0.72087) < 1e-4);
  });

  it('evaluates a rocket de Laval nozzle expansion regime, thrust coefficient C_F & Isp', () => {
    // Rocket nozzle: P0 = 5 MPa, T0 = 3200 K, gamma = 1.22, R = 360 J/(kg·K), At = 0.01 m^2, Ae/At = 8
    const seaLevel = evaluateDeLavalNozzle({
      chamberPressurePa: 5e6,
      chamberTempK: 3200,
      ambientPressurePa: 101325,
      throatAreaM2: 0.01,
      exitAreaM2: 0.08,
      gamma: 1.22,
      gasConstantJPerKgK: 360,
    });
    const vacuum = evaluateDeLavalNozzle({
      chamberPressurePa: 5e6,
      chamberTempK: 3200,
      ambientPressurePa: 0,
      throatAreaM2: 0.01,
      exitAreaM2: 0.08,
      gamma: 1.22,
      gasConstantJPerKgK: 360,
    });

    assert.ok(seaLevel.designExitMach > 2.9 && seaLevel.designExitMach < 3.4);
    assert.ok(seaLevel.characteristicVelocityCStarMPerS > 1400 && seaLevel.characteristicVelocityCStarMPerS < 1800);
    assert.ok(seaLevel.thrustCoefficientCf > 1.4 && seaLevel.thrustCoefficientCf < 1.8);
    assert.ok(seaLevel.specificImpulseSec > 240 && seaLevel.specificImpulseSec < 320);
    assert.equal(vacuum.expansionRegime, 'underexpanded');
    assert.ok(vacuum.specificImpulseSec > seaLevel.specificImpulseSec);
  });
});
