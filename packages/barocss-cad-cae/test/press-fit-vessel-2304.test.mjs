import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeInterferenceShrinkFit,
  analyzePressureVessel,
} from '../src/index.ts';

test('Lamé Interference Shrink-Fit: exact same-material & dissimilar solid/hollow pressure, stresses, slip torque & oven temp', () => {
  const steel = {
    name: 'AISI 4140 Steel',
    elasticModulusMPa: 207_000,
    poissonsRatio: 0.30,
    yieldStrengthMPa: 655,
    thermalExpansionPerC: 11.7e-6,
  };
  const aluminum = {
    name: 'Al 6061-T6',
    elasticModulusMPa: 69_000,
    poissonsRatio: 0.33,
    yieldStrengthMPa: 276,
    thermalExpansionPerC: 23.6e-6,
  };

  // Same-material solid steel shaft (d=50 mm) pressed into steel hub (Do=100 mm), L=60 mm, diametral interference = 0.06 mm
  // Exact Shigley Eq. 3-57 (same material, solid shaft): p = E * delta_r / (2*R) * (1 - (R/ro)^2) = E*delta_d/(4*R) * (1 - 0.25)
  const solidSteel = analyzeInterferenceShrinkFit({
    nominalDiameterMM: 50,
    hubOuterDiameterMM: 100,
    engagementLengthMM: 60,
    diametralInterferenceMM: 0.06,
    shaftMaterial: steel,
    hubMaterial: steel,
    slipFrictionMu: 0.15,
    pressFrictionMu: 0.12,
    shrinkAssemblyClearanceMM: 0.05,
    ambientTempC: 20,
  });

  const R = 25, ro = 50, deltaR = 0.03;
  const expectedP = (207_000 * deltaR * (ro * ro - R * R)) / (2 * R * ro * ro);
  assert.ok(Math.abs(solidSteel.interfacePressureMPa - expectedP) < 1e-6);

  // Exact hub bore hoop stress = p * (ro^2 + R^2) / (ro^2 - R^2) = p * (5/3)
  assert.ok(Math.abs(solidSteel.hubBoreHoopStressMPa - expectedP * (5 / 3)) < 1e-6);
  assert.ok(Math.abs(solidSteel.hubBoreRadialStressMPa - (-expectedP)) < 1e-6);
  assert.ok(Math.abs(solidSteel.shaftMaxVonMisesMPa - expectedP) < 1e-6);
  assert.equal(solidSteel.passesYieldChecks, true);

  // Exact slip torque T = 2*pi*R^2*L*mu*p / 1000
  const expectedSlipTorque = (2 * Math.PI * R * R * 60 * 0.15 * expectedP) / 1000;
  assert.ok(Math.abs(solidSteel.slipTorqueCapacityNm - expectedSlipTorque) < 1e-6);

  // Exact thermal shrink-fit heating delta-T = (0.06 + 0.05) / (11.7e-6 * 50) ~= 188.03 degC
  const expectedDeltaT = (0.06 + 0.05) / (11.7e-6 * 50);
  assert.ok(Math.abs(solidSteel.shrinkFitDeltaTC - expectedDeltaT) < 1e-6);
  assert.ok(Math.abs(solidSteel.shrinkFitTargetTempC - (20 + expectedDeltaT)) < 1e-6);

  // Dissimilar aluminum hub on hollow steel shaft (di = 25 mm): lower contact pressure & compressive shaft bore hoop stress
  const hollowAlHub = analyzeInterferenceShrinkFit({
    nominalDiameterMM: 50,
    hubOuterDiameterMM: 100,
    shaftInnerDiameterMM: 25,
    engagementLengthMM: 60,
    diametralInterferenceMM: 0.06,
    shaftMaterial: steel,
    hubMaterial: aluminum,
  });
  assert.ok(hollowAlHub.interfacePressureMPa < solidSteel.interfacePressureMPa * 0.5);
  assert.ok(
    Math.abs(hollowAlHub.shaftMaxCompressiveHoopMPa - (-2 * hollowAlHub.interfacePressureMPa * 25 * 25) / (25 * 25 - 12.5 * 12.5)) < 1e-6,
  );
});

test('Lamé Thick-Walled Cylinder & ASME BPVC Sec VIII Div 1: exact UG-27/UG-32 wall thickness, MAWP & head comparison', () => {
  // High-pressure thick-walled hydraulic cylinder: Di = 200 mm, t = 25 mm, Pi = 40 MPa, S = 138 MPa, E = 0.85, CA = 3 mm
  const thickCyl = analyzePressureVessel({
    geometry: 'cylindrical-shell',
    insideDiameterMM: 200,
    wallThicknessMM: 25,
    internalPressureMPa: 40,
    allowableStressMPa: 138,
    yieldStrengthMPa: 350,
    weldJointEfficiency: 0.85,
    corrosionAllowanceMM: 3,
  });

  // t_eff = 22 mm, Ri = 100 mm -> Ri/t = 4.545 <= 10 -> thick-walled Lamé regime
  assert.equal(thickCyl.effectiveWallThicknessMM, 22);
  assert.equal(thickCyl.isThinWalled, false);

  // Exact Lamé inner hoop stress: Pi * (ro^2 + ri^2) / (ro^2 - ri^2) with ri=100, ro=122
  const expectedInnerHoop = (40 * (122 * 122 + 100 * 100)) / (122 * 122 - 100 * 100);
  const expectedOuterHoop = (40 * 2 * 100 * 100) / (122 * 122 - 100 * 100);
  assert.ok(Math.abs(thickCyl.innerHoopStressMPa - expectedInnerHoop) < 1e-6);
  assert.ok(Math.abs(thickCyl.outerHoopStressMPa - expectedOuterHoop) < 1e-6);

  // Exact ASME UG-27(c)(1) required thickness: P*Ri / (S*E - 0.6*P) + CA
  const expectedTReq = (40 * 100) / (138 * 0.85 - 0.6 * 40) + 3;
  assert.ok(Math.abs(thickCyl.asmeRequiredThicknessMM - expectedTReq) < 1e-6);
  assert.equal(thickCyl.passesAsmeCode, false, '25 mm wall is thinner than ~45.87 mm ASME UG-27 requirement');

  // Re-evaluating at exact asmeRequiredThicknessMM must hit asmeMarginFactor = 1.000000
  const sizedCyl = analyzePressureVessel({
    geometry: 'cylindrical-shell',
    insideDiameterMM: 200,
    wallThicknessMM: thickCyl.asmeRequiredThicknessMM,
    internalPressureMPa: 40,
    allowableStressMPa: 138,
    weldJointEfficiency: 0.85,
    corrosionAllowanceMM: 3,
  });
  assert.ok(Math.abs(sizedCyl.asmeMarginFactor - 1.0) < 1e-6);
  assert.equal(sizedCyl.passesAsmeCode, true);

  // ASME Head comparison at identical Di=1000 mm, P=2 MPa, S=138 MPa, E=1.0:
  // Hemispherical < 2:1 Ellipsoidal < Torispherical F&D required thickness!
  const baseHead = { insideDiameterMM: 1000, wallThicknessMM: 15, internalPressureMPa: 2, allowableStressMPa: 138, weldJointEfficiency: 1.0 };
  const hemi = analyzePressureVessel({ ...baseHead, geometry: 'hemispherical-head' });
  const ellip = analyzePressureVessel({ ...baseHead, geometry: 'ellipsoidal-2to1-head' });
  const tori = analyzePressureVessel({ ...baseHead, geometry: 'torispherical-fd-head' });
  assert.ok(hemi.asmeRequiredThicknessMM < ellip.asmeRequiredThicknessMM);
  assert.ok(ellip.asmeRequiredThicknessMM < tori.asmeRequiredThicknessMM);
});

test('Vacuum Vessel Negative Gauge Internal Pressure (#5196): routes negative internalPressureMPa into external differential pressure instead of zeroing', () => {
  const vac = analyzePressureVessel({
    geometry: 'cylindrical-shell',
    insideDiameterMM: 2000,
    wallThicknessMM: 2,
    internalPressureMPa: -0.101325,
    allowableStressMPa: 138,
    weldJointEfficiency: 1.0,
  });
  const equivExt = analyzePressureVessel({
    geometry: 'cylindrical-shell',
    insideDiameterMM: 2000,
    wallThicknessMM: 2,
    internalPressureMPa: 0,
    externalPressureMPa: 0.101325,
    allowableStressMPa: 138,
    weldJointEfficiency: 1.0,
  });

  assert.ok(vac.innerHoopStressMPa < -50, `expected compressive vacuum hoop stress < -50 MPa, got ${vac.innerHoopStressMPa}`);
  assert.ok(vac.asmeRequiredThicknessMM > 0, `expected positive required thickness, got ${vac.asmeRequiredThicknessMM}`);
  assert.ok(Number.isFinite(vac.asmeMarginFactor));
  assert.ok(Math.abs(vac.innerHoopStressMPa - equivExt.innerHoopStressMPa) < 1e-12);
  assert.ok(Math.abs(vac.asmeRequiredThicknessMM - equivExt.asmeRequiredThicknessMM) < 1e-12);
});
