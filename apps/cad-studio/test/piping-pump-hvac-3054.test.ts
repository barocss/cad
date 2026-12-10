import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DUCT_BRANCH_PRESETS,
  IMPELLER_CLASS_LABELS,
  PUMP_SYSTEM_PRESETS,
  runCentrifugalPumpCalc,
  runHvacDuctCalc,
} from '../src/ui/pipingPumpHvacModel';

test('Centrifugal pump system computes TDH, NPSH cavitation margin, and impeller class (#3054)', () => {
  const flooded = runCentrifugalPumpCalc(PUMP_SYSTEM_PRESETS[0]);
  assert.ok(flooded.totalDynamicHeadM > 18, 'TDH exceeds static head due to pipe friction');
  assert.equal(flooded.cavitationSafe, true, 'flooded suction preset should be cavitation-safe');
  assert.ok(flooded.motorInputPowerKw > flooded.shaftPowerKw);
  assert.ok(IMPELLER_CLASS_LABELS[flooded.impellerClass].length > 0);

  // Higher suction lift lowers NPSHa
  const lift = runCentrifugalPumpCalc(PUMP_SYSTEM_PRESETS[1]);
  assert.ok(lift.npshAvailableM < flooded.npshAvailableM);
});

test('ASHRAE HVAC duct branch computes Huebscher equivalent diameter & quiet-duct limit (#3054)', () => {
  const mainRect = runHvacDuctCalc(DUCT_BRANCH_PRESETS[0]);
  assert.ok(mainRect.huebscherEquivalentDiameterMM > 400 && mainRect.huebscherEquivalentDiameterMM < 600);
  assert.equal(mainRect.passesQuietVelocityLimit, true);
  assert.ok(mainRect.totalPressureLossPa > mainRect.frictionLossPa);

  const highVel = runHvacDuctCalc(DUCT_BRANCH_PRESETS[2]);
  assert.equal(highVel.passesQuietVelocityLimit, false, 'high-velocity exhaust exceeds 10 m/s limit');
});
