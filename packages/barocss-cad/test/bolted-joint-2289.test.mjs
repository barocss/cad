import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ISO_METRIC_COARSE_THREADS,
  ISO_BOLT_PROPERTY_CLASSES,
  analyzeBoltedJoint,
  analyzeBoltGroupEccentricShear,
} from '../dist/index.js';

test('VDI 2230 / ISO 898-1 / Shigley Preloaded Bolted Joint: exact stress area, stiffness constant C, torque, separation & Goodman fatigue', () => {
  const m12 = ISO_METRIC_COARSE_THREADS.M12;
  const cls88 = ISO_BOLT_PROPERTY_CLASSES['8.8'];

  // ISO 898-1 M12x1.75 tensile stress area At = 84.27 mm^2
  assert.ok(Math.abs(m12.tensileStressAreaMM2 - 84.27) < 0.05, `unexpected M12 At: ${m12.tensileStressAreaMM2}`);
  assert.equal(cls88.proofStrengthMPa, 600);

  // Two 20 mm steel plates (grip L = 40 mm), M12x60 Class 8.8 bolt (LT = 2*12 + 6 = 30 mm -> ld = 30 mm, lt = 10 mm)
  const steelJoint = analyzeBoltedJoint({
    thread: 'M12',
    propertyClass: '8.8',
    layers: [
      { name: 'top-flange', thicknessMM: 20, elasticModulusMPa: 207_000, bearingLimitMPa: 600 },
      { name: 'bottom-flange', thicknessMM: 20, elasticModulusMPa: 207_000 },
    ],
    boltLengthMM: 60,
    jointType: 'reusable',
    torqueCoefficientK: 0.20,
    externalAxialLoadMinN: 0,
    externalAxialLoadMaxN: 20_000,
    transverseShearLoadN: 2_000,
    interfaceFrictionMu: 0.20,
  });

  // Exact grip split: ld = 30 mm, lt = 10 mm
  assert.equal(steelJoint.gripLengthMM, 40);
  assert.equal(steelJoint.unthreadedGripLengthMM, 30);
  assert.equal(steelJoint.threadedGripLengthMM, 10);

  // Exact closed-form kb = 1 / (30/(Ad*E) + 10/(At*E))
  const expectedKb = 1 / (30 / (m12.shankAreaMM2 * 207_000) + 10 / (m12.tensileStressAreaMM2 * 207_000));
  assert.ok(Math.abs(steelJoint.boltStiffnessNPerMM - expectedKb) < 1e-6);

  // Steel-on-steel clamped frustum stiffness is ~3-5x stiffer than bolt -> C in [0.15, 0.30]
  assert.ok(
    steelJoint.jointStiffnessConstantC > 0.15 && steelJoint.jointStiffnessConstantC < 0.30,
    `unexpected C=${steelJoint.jointStiffnessConstantC}`,
  );

  // Exact proof load, 75% reusable preload, and tightening torque T = K * Fi * d
  const expectedFp = m12.tensileStressAreaMM2 * 600;
  const expectedFi = 0.75 * expectedFp;
  const expectedTorque = (0.20 * expectedFi * 12) / 1000;
  assert.ok(Math.abs(steelJoint.proofLoadN - expectedFp) < 1e-6);
  assert.ok(Math.abs(steelJoint.preloadN - expectedFi) < 1e-6);
  assert.ok(Math.abs(steelJoint.tighteningTorqueNm - expectedTorque) < 1e-6);

  // Joint remains closed and passes all proof, separation, Goodman fatigue & friction slip checks
  assert.equal(steelJoint.jointRemainsClosed, true);
  assert.ok(steelJoint.proofSafetyFactor > 1.15);
  assert.ok(steelJoint.separationSafetyFactor > 2.0);
  assert.ok(steelJoint.fatigueSafetyFactorGoodman > 1.5);
  assert.ok(steelJoint.slipSafetyFactor > 2.0);
  assert.equal(steelJoint.passesAllChecks, true);

  // Replacing lower steel flange with compliant Aluminum 6061 (E = 69 GPa) reduces km,
  // raises C (more alternating load goes into the bolt), and lowers fatigue safety factor
  const steelAlJoint = analyzeBoltedJoint({
    thread: 'M12',
    propertyClass: '8.8',
    layers: [
      { name: 'steel-flange', thicknessMM: 20, elasticModulusMPa: 207_000 },
      { name: 'al-housing', thicknessMM: 20, elasticModulusMPa: 69_000 },
    ],
    boltLengthMM: 60,
    externalAxialLoadMinN: 0,
    externalAxialLoadMaxN: 20_000,
  });
  assert.ok(steelAlJoint.memberStiffnessNPerMM < steelJoint.memberStiffnessNPerMM * 0.65);
  assert.ok(steelAlJoint.jointStiffnessConstantC > steelJoint.jointStiffnessConstantC);
  assert.ok(steelAlJoint.fatigueSafetyFactorGoodman < steelJoint.fatigueSafetyFactorGoodman);

  // Overload decompression check: P_max = 65,000 N must separate the joint
  const overloaded = analyzeBoltedJoint({
    thread: 'M12',
    propertyClass: '8.8',
    layers: [{ thicknessMM: 40, elasticModulusMPa: 207_000 }],
    boltLengthMM: 60,
    externalAxialLoadMaxN: 65_000,
  });
  assert.equal(overloaded.jointRemainsClosed, false);
  assert.ok(overloaded.separationSafetyFactor < 1.0);
  assert.equal(overloaded.passesAllChecks, false);
});

test('Eccentric Bolt-Group Shear & Bearing: exact primary + torsional shear vectors & static equilibrium', () => {
  // Classic 4-bolt rectangular bracket: bolts at (0,0), (60,0), (60,80), (0,80) mm
  // Centroid = (30, 40) mm; every bolt radius r = sqrt(30^2 + 40^2) = 50 mm
  // Downward force Fy = -16,000 N applied at (230, 40) mm -> eccentricity e = 200 mm -> Mc = -3,200,000 N*mm
  const res = analyzeBoltGroupEccentricShear({
    bolts: [
      { id: 'BL', xMM: 0, yMM: 0, diameterMM: 12, propertyClass: '8.8' },
      { id: 'BR', xMM: 60, yMM: 0, diameterMM: 12, propertyClass: '8.8' },
      { id: 'TR', xMM: 60, yMM: 80, diameterMM: 12, propertyClass: '8.8' },
      { id: 'TL', xMM: 0, yMM: 80, diameterMM: 12, propertyClass: '8.8' },
    ],
    appliedForceN: [0, -16_000],
    applicationPointMM: [230, 40],
    plateThicknessMM: 10,
  });

  assert.ok(Math.abs(res.centroidMM[0] - 30) < 1e-9);
  assert.ok(Math.abs(res.centroidMM[1] - 40) < 1e-9);
  assert.ok(Math.abs(res.eccentricMomentNmm - (-3_200_000)) < 1e-6);

  // Exact analytical solution for right-side critical bolts (BR & TR):
  // Primary: [0, -4000] N
  // Secondary magnitude: |Mc| / (4 * 50) = 16,000 N
  // At BR (dx=+30, dy=-40): F'' = (Mc / (4*2500)) * [-dy, dx] = -320 * [40, 30] = [-12800, -9600] N
  // Total at BR: [-12800, -13600] N -> |F| = sqrt(12800^2 + 13600^2) = 18676.188048... N
  const expectedCriticalForce = Math.hypot(12_800, 13_600);
  const expectedLeftForce = Math.hypot(12_800, 5_600);

  const br = res.bolts.find(b => b.id === 'BR');
  const tr = res.bolts.find(b => b.id === 'TR');
  const bl = res.bolts.find(b => b.id === 'BL');
  assert.ok(br && tr && bl);

  assert.ok(Math.abs(br.totalShearN[0] - (-12_800)) < 1e-6);
  assert.ok(Math.abs(br.totalShearN[1] - (-13_600)) < 1e-6);
  assert.ok(Math.abs(br.resultantForceN - expectedCriticalForce) < 1e-6);
  assert.ok(Math.abs(tr.resultantForceN - expectedCriticalForce) < 1e-6);
  assert.ok(Math.abs(bl.resultantForceN - expectedLeftForce) < 1e-6);

  assert.ok(res.criticalBoltId === 'BR' || res.criticalBoltId === 'TR');
  assert.ok(Math.abs(br.plateBearingStressMPa - expectedCriticalForce / (12 * 10)) < 1e-6);
  assert.ok(br.shearYieldSafetyFactor > 1.5, 'M12 8.8 shank should survive 18.7 kN single shear');

  // Exact global static equilibrium residuals must vanish
  assert.ok(res.equilibriumResidual.forceN < 1e-9);
  assert.ok(res.equilibriumResidual.momentNmm < 1e-6);
});
