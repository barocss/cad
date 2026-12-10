import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateRotorBalanceIsolator,
  getRotorTwoPlanePreset,
  ROTOR_BALANCE_ISOLATOR_DEFAULTS,
  ROTOR_TWO_PLANE_PRESETS,
} from '../src/ui/rotorBalanceIsolatorPanelModel';

describe('rotorBalanceIsolatorPanelModel', () => {
  it('solves two-plane rotor trim weights and isolator sizing for all presets', () => {
    for (const preset of ROTOR_TWO_PLANE_PRESETS) {
      const res = evaluateRotorBalanceIsolator({
        presetId: preset.id,
        initAmp1: preset.balancingInput.initialVibration1.amplitude,
        initAmp2: preset.balancingInput.initialVibration2.amplitude,
        supportedMassKg: preset.supportedMassKg,
        disturbanceFrequencyHz: preset.disturbanceFrequencyHz,
        targetIsolationPercent: preset.targetIsolationPercent,
        mountCount: preset.mountCount,
      });
      assert.equal(res.valid, true);
      assert.ok(res.balancing);
      assert.ok(res.isolator);
      assert.ok(res.balancing.correctionWeightA.massG > 0);
      assert.ok(res.balancing.correctionWeightB.massG > 0);
      assert.ok(res.isolator.requiredPerMountStiffnessNPerMM > 0);
      assert.equal(res.isolator.verification.regime, 'isolation');
      assert.ok(res.polarSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.polarSvg), false);
    }
  });

  it('requires softer mounts when higher isolation efficiency is requested', () => {
    const iso80 = evaluateRotorBalanceIsolator({
      ...ROTOR_BALANCE_ISOLATOR_DEFAULTS,
      targetIsolationPercent: 80,
    });
    const iso95 = evaluateRotorBalanceIsolator({
      ...ROTOR_BALANCE_ISOLATOR_DEFAULTS,
      targetIsolationPercent: 95,
    });
    assert.ok(
      iso95.isolator!.requiredPerMountStiffnessNPerMM <
        iso80.isolator!.requiredPerMountStiffnessNPerMM,
    );
    assert.equal(getRotorTwoPlanePreset('blower-skid').id, 'blower-skid');
  });
});
