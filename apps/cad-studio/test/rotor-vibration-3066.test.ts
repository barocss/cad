import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROTOR_BALANCE_PRESETS,
  VIBRATION_MOUNT_PRESETS,
  buildTransmissibilityCurveSvg,
  runIso21940RotorBalance,
  runVibrationIsolationCalc,
} from '../src/ui/rotorVibrationPanelModel';

test('ISO 21940-11 rotor balancing computes permissible unbalance & residual mass (#3066)', () => {
  const spindle = runIso21940RotorBalance(ROTOR_BALANCE_PRESETS[0]);
  assert.ok(spindle.result.permissibleSpecificUnbalanceUM < 1.0, 'G1 at 24k RPM has sub-micron eccentricity');
  assert.ok(spindle.result.perPlanePermissibleMassG !== undefined && spindle.result.perPlanePermissibleMassG > 0);
  assert.ok(spindle.result.residualCentrifugalForceN > 0);
});

test('1-DOF vibration isolation distinguishes isolation vs amplification & builds SVG (#3066)', () => {
  const chiller = runVibrationIsolationCalc(VIBRATION_MOUNT_PRESETS[0]);
  assert.equal(chiller.regime, 'isolation');
  assert.ok(chiller.isolationEfficiencyPercent > 80);
  const svg = buildTransmissibilityCurveSvg(
    VIBRATION_MOUNT_PRESETS[0].dampingRatio,
    chiller.frequencyRatio,
    chiller.transmissibility,
  );
  assert.ok(svg.includes('<svg') && svg.includes('Transmissibility'));

  const stiff = runVibrationIsolationCalc(VIBRATION_MOUNT_PRESETS[2]);
  assert.equal(stiff.regime, 'amplification');
});
