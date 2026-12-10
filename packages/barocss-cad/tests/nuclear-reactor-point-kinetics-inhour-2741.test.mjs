import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateInhourReactivity,
  analyzeNuclearPointKinetics,
} from '../dist/index.js';

describe('Wave 80-1: Nuclear Reactor Point Kinetics (6-Group Inhour) & Xe-135 (#2741)', () => {
  it('solves exact 6-group U-235 Inhour equation, prompt jump, and PWR equilibrium Xe-135 worth', () => {
    const res = analyzeNuclearPointKinetics({
      fuelType: 'U235_thermal',
      reactivityDeltaKOverK: 0.001, // +100 pcm
      promptGenerationTimeS: 5e-5,
      thermalNeutronFluxPerCm2S: 3e13,
    });

    // Exact Inhour verification: rho(omega_0) == 0.001
    const rhoCheck = evaluateInhourReactivity(res.dominantInversePeriodPerS, 'U235_thermal', 5e-5);
    assert.ok(Math.abs(rhoCheck - 0.001) < 1e-10);
    assert.ok(Math.abs(res.reactivityPcm - 100) < 1e-9);
    assert.ok(res.reactivityDollars > 0.15 && res.reactivityDollars < 0.16);
    assert.equal(res.isPromptCritical, false);
    assert.ok(res.stableReactorPeriodS !== null && res.stableReactorPeriodS > 45 && res.stableReactorPeriodS < 75);
    assert.ok(res.promptJumpPowerRatio !== null && res.promptJumpPowerRatio > 1.15 && res.promptJumpPowerRatio < 1.22);

    // Textbook PWR equilibrium Xe-135 worth ~ -1800 to -3000 pcm
    assert.ok(res.equilibriumXenonWorthPcm < -1500 && res.equilibriumXenonWorthPcm > -3200);
  });

  it('captures Pu-239 smaller beta_eff, negative reactivity -80 s limit, and prompt criticality', () => {
    const u235 = analyzeNuclearPointKinetics({
      fuelType: 'U235_thermal',
      reactivityDeltaKOverK: 0.0025,
    });
    const pu239 = analyzeNuclearPointKinetics({
      fuelType: 'Pu239_thermal',
      reactivityDeltaKOverK: 0.0025, // > beta_eff = 0.0021 -> prompt critical!
    });
    const scram = analyzeNuclearPointKinetics({
      fuelType: 'U235_thermal',
      reactivityDeltaKOverK: -0.05, // -5000 pcm shutdown
    });

    assert.equal(u235.isPromptCritical, false);
    assert.equal(pu239.isPromptCritical, true);
    assert.equal(pu239.promptJumpPowerRatio, null);
    assert.ok(pu239.stableReactorPeriodS !== null && pu239.stableReactorPeriodS < 0.2);

    // Large negative scram approaches -1 / lambda_1 ~ -80.6 s asymptotic period
    assert.ok(scram.stableReactorPeriodS !== null && scram.stableReactorPeriodS < -78 && scram.stableReactorPeriodS > -83);

    assert.throws(() =>
      analyzeNuclearPointKinetics({ fuelType: 'U235_thermal', reactivityDeltaKOverK: 1.5 })
    );
  });
});
