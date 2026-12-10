import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VESSEL_GEOMETRY_OPTIONS,
  runAsmeVesselCalculation,
  runShrinkFitCalculation,
} from '../src/ui/shrinkFitVesselPanelModel';

test('Lamé Shrink-Fit computes contact pressure, slip torque, press force & oven temp (#3045)', () => {
  const res = runShrinkFitCalculation({
    shaftMaterialId: 'steel-4140',
    hubMaterialId: 'steel-1045',
    nominalDiameterMM: 40,
    hubOuterDiameterMM: 76,
    shaftInnerDiameterMM: 0,
    engagementLengthMM: 45,
    diametralInterferenceMM: 0.045,
    slipFrictionMu: 0.15,
  });
  assert.ok(res.interfacePressureMPa > 20);
  assert.ok(res.slipTorqueCapacityNm > 500);
  assert.ok(res.assemblyPressForceN > 10_000);
  assert.ok(res.shrinkFitTargetTempC > 100);
  assert.equal(res.passesYieldChecks, true);
});

test('ASME Section VIII Div. 1 Pressure Vessel evaluates all 4 shell/head geometries (#3045)', () => {
  for (const geom of VESSEL_GEOMETRY_OPTIONS) {
    const res = runAsmeVesselCalculation({
      geometry: geom.value,
      materialId: 'sa516-70',
      insideDiameterMM: 600,
      wallThicknessMM: 12,
      internalPressureMPa: 3.5,
      weldJointEfficiency: 0.85,
      corrosionAllowanceMM: 1.5,
    });
    assert.ok(res.asmeMawpMPa > 0, `${geom.value} MAWP must be positive`);
    assert.ok(res.asmeRequiredThicknessMM > 1.5);
    assert.equal(res.passesAsmeCode, true, `${geom.value} default 12 mm wall should pass ASME code`);
  }
});
