import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SHAFT_MATERIALS,
  analyzeSteppedShaft,
} from '../src/index.ts';

test('Uniform Simply-Supported Shaft: exact Euler-Bernoulli deflection, bearing slope & analytical PDE first critical speed', () => {
  const L = 600; // mm
  const D = 30;  // mm
  const F = 4000; // N downward at midspan
  const mat = SHAFT_MATERIALS['aisi-1045-cd'];
  const E = mat.elasticModulusMPa; // N/mm^2
  const I = (Math.PI / 64) * Math.pow(D, 4);
  const A = (Math.PI / 4) * D * D;

  const res = analyzeSteppedShaft({
    segments: [{ lengthMM: L, outerDiameterMM: D }],
    bearingAXMM: 0,
    bearingBXMM: L,
    loads: [{ xMM: L / 2, radialFyN: -F }],
    material: 'aisi-1045-cd',
    elementsPerSegment: 16,
  });

  // Exact reactions & static equilibrium
  assert.ok(Math.abs(res.bearingReactions.bearingA_N[1] - 2000) < 1e-6);
  assert.ok(Math.abs(res.bearingReactions.bearingB_N[1] - 2000) < 1e-6);
  assert.ok(res.equilibriumResidual.forceN < 1e-6);
  assert.ok(res.equilibriumResidual.momentNmm < 1e-3);

  // Exact midspan bending moment M = F*L/4 = 600,000 N*mm
  assert.ok(Math.abs(res.maxBendingMomentNmm - (F * L) / 4) < 1e-4);

  // Exact midspan deflection delta = F*L^3 / (48*E*I)
  const exactDelta = (F * Math.pow(L, 3)) / (48 * E * I);
  assert.ok(
    Math.abs(res.maxDeflectionMM - exactDelta) / exactDelta < 1e-5,
    `expected delta=${exactDelta.toFixed(6)}, got ${res.maxDeflectionMM.toFixed(6)}`,
  );
  assert.ok(Math.abs(res.maxDeflectionXMM - L / 2) < 1e-6);

  // Exact bearing misalignment slope theta = F*L^2 / (16*E*I)
  const exactSlope = (F * L * L) / (16 * E * I);
  assert.ok(Math.abs(res.bearingReactions.bearingASlopeRad - exactSlope) / exactSlope < 1e-5);
  assert.ok(Math.abs(res.bearingReactions.bearingBSlopeRad - exactSlope) / exactSlope < 1e-5);

  // Exact analytical first critical whirling speed of uniform simply-supported beam:
  // omega_1 = (pi/L_m)^2 * sqrt(E_Pa * I_m4 / (rho * A_m2))
  const L_m = L * 1e-3;
  const E_Pa = E * 1e6;
  const I_m4 = I * 1e-12;
  const A_m2 = A * 1e-6;
  const exactOmega1 = Math.pow(Math.PI / L_m, 2) * Math.sqrt((E_Pa * I_m4) / (mat.densityKgPerM3 * A_m2));
  const relErrOmega = Math.abs(res.firstCriticalSpeedRadPerS - exactOmega1) / exactOmega1;
  assert.ok(
    relErrOmega < 0.005,
    `expected omega1=${exactOmega1.toFixed(2)} rad/s, got ${res.firstCriticalSpeedRadPerS.toFixed(2)} rad/s`,
  );
});

test('Multi-Step Gearbox Countershaft: biaxial loading, shoulder fillet Kt/Kf sensitivity, DE-Goodman fatigue & mounted rotor mass', () => {
  const buildSpec = (filletR, gearMassKg) => ({
    segments: [
      { id: 'left-journal', lengthMM: 100, outerDiameterMM: 35, rightFilletRadiusMM: filletR },
      { id: 'hub', lengthMM: 200, outerDiameterMM: 50, hasKeyway: true },
      { id: 'right-journal', lengthMM: 100, outerDiameterMM: 35, leftFilletRadiusMM: filletR },
    ],
    bearingAXMM: 30,
    bearingBXMM: 370,
    loads: [
      // Input helical gear at x=150 (radial Fy, Fz + axial thrust + input torque + rotor mass)
      {
        id: 'gear-in',
        xMM: 150,
        radialFyN: -3200,
        radialFzN: 1200,
        axialFxN: 800,
        torqueTxNm: 180,
        attachedMassKg: gearMassKg,
      },
      // Output spur gear at x=260 (takes out -180 N*m torque)
      {
        id: 'gear-out',
        xMM: 260,
        radialFyN: 1500,
        radialFzN: -2400,
        torqueTxNm: -180,
        attachedMassKg: gearMassKg * 0.5,
      },
    ],
    material: 'aisi-4140-qt',
    surfaceFinish: 'machined',
    reliability: 0.99,
    operatingRpm: 1800,
  });

  const sharp = analyzeSteppedShaft(buildSpec(0.5, 6.0));
  const generous = analyzeSteppedShaft(buildSpec(3.0, 6.0));
  const bareShaft = analyzeSteppedShaft(buildSpec(3.0, 0.0));

  // Axial reaction taken by locating Bearing A
  assert.ok(Math.abs(sharp.bearingReactions.bearingA_N[0] - (-800)) < 1e-6);
  assert.equal(sharp.bearingReactions.bearingB_N[0], 0);
  assert.ok(sharp.equilibriumResidual.forceN < 1e-5);
  assert.ok(sharp.equilibriumResidual.momentNmm < 1e-2);

  // Generous 3.0 mm shoulder fillet must reduce stress concentration and raise fatigue SF vs sharp 0.5 mm fillet
  const shoulderSharp = sharp.stations.find(s => Math.abs(s.xMM - 100) < 1e-6);
  const shoulderGenerous = generous.stations.find(s => Math.abs(s.xMM - 100) < 1e-6);
  assert.ok(shoulderSharp && shoulderGenerous);
  assert.ok(shoulderSharp.Kf > shoulderGenerous.Kf, 'sharper fillet must produce higher Kf');
  assert.ok(
    shoulderGenerous.fatigueSafetyFactorGoodman > shoulderSharp.fatigueSafetyFactorGoodman,
    'larger fillet must improve DE-Goodman fatigue safety factor at shoulder',
  );

  // Adding 9 kg of mounted gears must significantly reduce first critical whirling speed
  assert.ok(generous.totalRotatingMassKg > bareShaft.shaftMassKg + 8.9);
  assert.ok(
    generous.firstCriticalSpeedRpm < bareShaft.firstCriticalSpeedRpm * 0.75,
    'mounted gear mass must lower first critical whirling speed',
  );
  assert.ok(generous.criticalSpeedRatio > 2.0, 'countershaft must run well below first critical speed');
});

test('Stepped-Shaft Shoulder Torque & Shear Discontinuity (#5196): evaluates both x_i^- and x_i^+ limits so shoulder torque is never blind-spotted', () => {
  const res = analyzeSteppedShaft({
    segments: [
      { lengthMM: 100, outerDiameterMM: 50 },
      { lengthMM: 100, outerDiameterMM: 25, leftFilletRadiusMM: 0.5 },
    ],
    bearingAXMM: 0,
    bearingBXMM: 200,
    loads: [
      { xMM: 100, radialFyN: -1200, torqueTxNm: 450 },
      { xMM: 200, torqueTxNm: -450 },
    ],
    material: 'aisi-1045-cd',
  });

  const shoulder = res.stations.find((s) => Math.abs(s.xMM - 100) < 1e-6);
  assert.ok(shoulder);
  assert.equal(shoulder.torqueNm, 450, 'shoulder must capture right-limit x=100^+ transmitted torque');
  assert.ok(shoulder.meanStressMPa > 200, `shoulder meanStressMPa=${shoulder.meanStressMPa}`);
  assert.ok(
    res.minFatigueSafetyFactor < 0.85 && res.minFatigueSafetyFactor > 0.70,
    `expected true shoulder fatigue SF ~0.785 (FAIL), got ${res.minFatigueSafetyFactor}`,
  );
  assert.ok(
    res.minYieldSafetyFactor < 0.96 && res.minYieldSafetyFactor > 0.85,
    `expected true shoulder yield SF ~0.917 (FAIL), got ${res.minYieldSafetyFactor}`,
  );
});
