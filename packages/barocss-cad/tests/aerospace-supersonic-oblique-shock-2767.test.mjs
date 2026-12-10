import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePrandtlMeyerAngleDeg,
  solvePrandtlMeyerExpansion,
  analyzeSupersonicObliqueShock,
} from '../dist/index.js';

describe('Wave 84-3: Supersonic Oblique Shock (theta-beta-M) & Prandtl-Meyer Expansion (#2767)', () => {
  it('reproduces NACA 1135 Mach 2.0 oblique shock (10 deg wedge -> beta ~ 39.3 deg, theta_max ~ 22.97 deg)', () => {
    const res = analyzeSupersonicObliqueShock({
      upstreamMach: 2.0,
      deflectionAngleDeg: 10.0,
      gamma: 1.4,
    });

    assert.ok(Math.abs(res.machWaveAngleDeg - 30.0) < 1e-6);
    assert.ok(Math.abs(res.maxDeflectionAngleDeg - 22.973) < 0.05);
    assert.equal(res.isShockDetached, false);
    assert.ok(res.weakShockAngleDeg !== null && Math.abs(res.weakShockAngleDeg - 39.314) < 0.05);
    assert.ok(res.strongShockAngleDeg !== null && res.strongShockAngleDeg > 80);
    assert.ok(res.downstreamMach !== null && Math.abs(res.downstreamMach - 1.6405) < 0.01);
    assert.ok(res.staticPressureRatioP2OverP1 !== null && Math.abs(res.staticPressureRatioP2OverP1 - 1.7066) < 0.01);
    assert.ok(res.totalPressureRecoveryP02OverP01 !== null && res.totalPressureRecoveryP02OverP01 > 0.98 && res.totalPressureRecoveryP02OverP01 < 1.0);
  });

  it('detects detached bow shock above theta_max and solves exact NACA 1135 Prandtl-Meyer expansion', () => {
    const detached = analyzeSupersonicObliqueShock({
      upstreamMach: 2.0,
      deflectionAngleDeg: 25.0, // > 22.97 deg -> detached bow shock
    });
    assert.equal(detached.isShockDetached, true);
    assert.equal(detached.weakShockAngleDeg, null);

    // Exact NACA 1135 Prandtl-Meyer check: nu(2.0) = 26.380 deg; turning 15 deg -> nu = 41.380 deg -> M2 ~ 2.601
    assert.ok(Math.abs(computePrandtlMeyerAngleDeg(2.0, 1.4) - 26.38) < 0.02);
    const exp = solvePrandtlMeyerExpansion(2.0, 15.0, 1.4);
    assert.ok(Math.abs(exp.downstreamMach - 2.601) < 0.01);
    assert.ok(exp.staticPressureRatioP2OverP1 < 0.5);
    assert.ok(exp.staticTemperatureRatioT2OverT1 < 0.85);

    assert.throws(() =>
      analyzeSupersonicObliqueShock({ upstreamMach: 0.9, deflectionAngleDeg: 5 })
    );
  });
});
