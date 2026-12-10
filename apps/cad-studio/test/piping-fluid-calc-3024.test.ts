import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CYLINDER_BORE_PRESETS,
  CYLINDER_MOUNTING_OPTIONS,
  LIQUID_FLUID_PRESETS,
  VALVE_STYLE_PRESETS,
  runHydraulicCylinderCalc,
  runLiquidValveSizing,
} from '../src/ui/pipingFluidCalcModel';

test('Piping Fluid Calc model sizes ANSI/ISA-75.01 Control Valve Cv & Hydraulic Cylinder with buckling SF', () => {
  assert.equal(VALVE_STYLE_PRESETS.length, 3);
  assert.equal(LIQUID_FLUID_PRESETS.length, 3);
  assert.equal(CYLINDER_MOUNTING_OPTIONS.length, 4);
  assert.ok(CYLINDER_BORE_PRESETS.includes(63));

  const valve = runLiquidValveSizing({
    fluidId: 'water-20c',
    valveStyleId: 'globe',
    flowRateLpm: 120,
    inletPressureBarAbs: 8,
    outletPressureBarAbs: 5.5,
  });
  assert.ok(valve.valveCv > 4 && valve.valveCv < 10);
  assert.equal(valve.regime, 'non-cavitating');

  const cyl = runHydraulicCylinderCalc({
    boreDiameterMM: 63,
    rodDiameterMM: 36,
    strokeMM: 400,
    operatingPressureBar: 160,
    flowRateLpm: 24,
    mountingStyle: 'pinned-pinned',
  });
  assert.ok(cyl.extendForceN > cyl.retractForceN);
  assert.ok(cyl.extendForceN > 40_000 && cyl.extendForceN < 55_000);
  assert.ok(cyl.bucklingSafetyFactor > 2.0);
  assert.ok((cyl.fullCycleTimeSec ?? 0) > 2.0);
});
