import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INDUCTION_MOTOR_PRESETS,
  SOLENOID_PRESETS,
  VOICE_COIL_PRESETS,
  evaluateMotorPanel,
  evaluateSolenoidPanel,
  evaluateVoiceCoilPanel,
  getInductionMotorPreset,
  getSolenoidPreset,
  getVoiceCoilPreset,
} from '../src/ui/roboticsMotorActuatorModel';

test('evaluates all 3-phase induction motor presets with Steinmetz torque-speed SVG (#3083)', () => {
  for (const preset of INDUCTION_MOTOR_PRESETS) {
    const summary = evaluateMotorPanel(preset.input);
    assert.ok(summary.result.synchronousSpeedRpm > summary.result.rotorSpeedRpm);
    assert.ok(summary.result.shaftPowerW > 2000);
    assert.ok(summary.result.efficiencyPct > 75 && summary.result.efficiencyPct < 99);
    assert.ok(summary.result.breakdownTorqueNm > summary.result.shaftTorqueNm);
    assert.ok(summary.overloadRatio > 1.5);
    assert.ok(summary.torqueSpeedCurveSvg.includes('<polyline'));
    assert.ok(summary.torqueSpeedCurveSvg.includes('N·m'));
  }

  const base = getInductionMotorPreset('nema-15kw-4p');
  const sLow = evaluateMotorPanel({ ...base.input, slip: 0.02 });
  const sHigh = evaluateMotorPanel({ ...base.input, slip: 0.05 });
  assert.ok(sHigh.result.statorCurrentA > sLow.result.statorCurrentA);
  assert.ok(sHigh.result.rotorSpeedRpm < sLow.result.rotorSpeedRpm);
});

test('evaluates all DC solenoid and Lorentz voice-coil actuator presets with physical trends (#3083)', () => {
  for (const preset of SOLENOID_PRESETS) {
    const res = evaluateSolenoidPanel(preset.input);
    assert.ok(res.pullForceN > 10);
    assert.equal(res.fillFactorFeasible, true);
    assert.equal(res.thermallySafe, true);
    assert.ok(res.steadyStateCoilTempC > (preset.input.ambientTempC ?? 25));
  }

  const latch = getSolenoidPreset('latch-24v');
  const closeGap = evaluateSolenoidPanel({ ...latch.input, airGapM: 0.001 });
  const wideGap = evaluateSolenoidPanel({ ...latch.input, airGapM: 0.003 });
  assert.ok(closeGap.pullForceN > wideGap.pullForceN);

  for (const preset of VOICE_COIL_PRESETS) {
    const res = evaluateVoiceCoilPanel(preset.input);
    assert.ok(res.lorentzForceN > 4);
    assert.ok(res.motorConstantNPerSqrtW > 1);
    assert.ok(res.peakAccelerationG > 5);
    assert.ok(res.electricalBandwidthHz > 100);
  }

  const stage = getVoiceCoilPreset('fast-stage-vca');
  const baseStage = evaluateVoiceCoilPanel(stage.input);
  const hiCurrent = evaluateVoiceCoilPanel({ ...stage.input, currentA: stage.input.currentA * 2 });
  assert.ok(Math.abs(hiCurrent.lorentzForceN - baseStage.lorentzForceN * 2) < 1e-6);
  assert.ok(Math.abs(hiCurrent.powerDissipationW - baseStage.powerDissipationW * 4) < 1e-6);
});
