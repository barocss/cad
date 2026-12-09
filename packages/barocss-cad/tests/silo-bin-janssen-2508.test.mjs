import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeJenikeMassFlowHalfAngleDeg,
  analyzeSiloJanssen,
} from '../dist/index.js';

const WHEAT_GRAIN = {
  name: 'Dry Wheat',
  unitWeightKNPerM3: 8.5,
  internalFrictionDeg: 32,
  wallFrictionDeg: 18,
};

test('Janssen silo exponential depth saturation, wall friction equilibrium, and discharge hoop stress', () => {
  // Slender grain silo: D = 6 m, H = 24 m (H/D = 4.0), wall thickness t = 8 mm
  const silo = analyzeSiloJanssen({
    diameterM: 6.0,
    cylinderFillHeightM: 24.0,
    material: WHEAT_GRAIN,
    dischargeHorizontalFactorCh: 1.35,
    hopperHalfAngleDeg: 22,
    wallThicknessMM: 8.0,
  });

  assert.equal(silo.slendernessClass, 'slender');
  assert.equal(silo.hydraulicRadiusM, 1.5);
  // Hydrostatic pressure would be gamma*H = 8.5*24 = 204 kPa; Janssen saturation keeps base p_v far below!
  assert.ok(silo.baseVerticalPressureKPa < 100);
  assert.ok(silo.baseVerticalPressureKPa < silo.asymptoticVerticalPressureKPa);
  // Over 60% of the grain weight is carried by cylinder wall friction!
  assert.ok(silo.wallCarriedWeightFraction > 0.55 && silo.wallCarriedWeightFraction < 0.85);
  // Discharge horizontal pressure exceeds static filling pressure by C_h = 1.35
  const base = silo.profile[silo.profile.length - 1];
  assert.ok(Math.abs(base.horizontalDischargePressureKPa / base.horizontalFillingPressureKPa - 1.35) < 1e-9);
  assert.ok(silo.peakHoopStressMPa !== null && silo.peakHoopStressMPa > 10 && silo.peakHoopStressMPa < 60);
  assert.ok(silo.hopperTransitionSwitchPressureKPa !== null && silo.hopperTransitionSwitchPressureKPa > silo.baseVerticalPressureKPa);
});

test('Jenike mass-flow vs funnel-flow hopper angle classification responds to wall friction', () => {
  // Smoother wall (lower phi_w) permits a wider hopper half-angle while maintaining mass flow
  const smoothLimit = computeJenikeMassFlowHalfAngleDeg(12, 35);
  const roughLimit = computeJenikeMassFlowHalfAngleDeg(28, 35);
  assert.ok(smoothLimit > roughLimit + 8);

  const steepHopper = analyzeSiloJanssen({
    diameterM: 4.0,
    cylinderFillHeightM: 12.0,
    material: WHEAT_GRAIN,
    hopperHalfAngleDeg: 18,
  });
  const shallowHopper = analyzeSiloJanssen({
    diameterM: 4.0,
    cylinderFillHeightM: 12.0,
    material: WHEAT_GRAIN,
    hopperHalfAngleDeg: 40,
  });
  assert.equal(steepHopper.hopperFlowMode, 'mass-flow');
  assert.equal(shallowHopper.hopperFlowMode, 'funnel-flow');
});
