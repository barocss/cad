import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ISO_21940_BALANCE_GRADES,
  computeIso21940PermissibleUnbalance,
  solveTwoPlaneRotorBalancing,
  analyzeVibrationIsolation,
  sizeVibrationIsolatorMounts,
} from '../dist/index.js';

describe('Wave 13 Item 4 (#2327) — ISO 21940-11 Two-Plane Rotor Balancing & Vibration Isolation', () => {
  it('computes exact ISO 21940-11 permissible residual unbalance and solves two-plane complex influence-coefficient balancing', () => {
    // 1. ISO 21940-11 Grade G6.3, 50 kg fan rotor at 1500 RPM, 2 planes, R = 200 mm
    assert.equal(ISO_21940_BALANCE_GRADES['G6.3'].eOmegaMMPerSec, 6.3);
    const iso = computeIso21940PermissibleUnbalance({
      rotorMassKg: 50,
      serviceSpeedRPM: 1500,
      grade: 'G6.3',
      planes: 2,
      correctionRadiusMM: 200,
    });
    const omega = (2 * Math.PI * 1500) / 60;
    const expectedEperUM = (6.3 / omega) * 1000;
    const expectedUTotal = 50 * expectedEperUM; // g*mm (since 1000*kg * mm = kg * um)
    assert.ok(Math.abs(iso.angularVelocityRadPerSec - omega) < 1e-12);
    assert.ok(Math.abs(iso.permissibleSpecificUnbalanceUM - expectedEperUM) < 1e-9);
    assert.ok(Math.abs(iso.totalPermissibleUnbalanceGmm - expectedUTotal) < 1e-9);
    assert.ok(Math.abs(iso.perPlanePermissibleUnbalanceGmm - expectedUTotal / 2) < 1e-9);
    assert.ok(Math.abs((iso.perPlanePermissibleMassG ?? 0) - expectedUTotal / 400) < 1e-9);
    assert.ok(iso.residualCentrifugalForceN > 0);

    // 2. Synthetic two-plane rotor with known complex influence matrix & true unbalance weights
    // Let true unbalance weights be U_A = 12 g @ 45 deg, U_B = 8 g @ 210 deg -> exact correction is -U_A (12 @ 225), -U_B (8 @ 30)!
    const toC = (m, d) => ({ re: m * Math.cos((d * Math.PI) / 180), im: m * Math.sin((d * Math.PI) / 180) });
    const add = (x, y) => ({ re: x.re + y.re, im: x.im + y.im });
    const mul = (x, y) => ({ re: x.re * y.re - x.im * y.im, im: x.re * y.im + x.im * y.re });
    const toPol = (z) => {
      let deg = (Math.atan2(z.im, z.re) * 180) / Math.PI;
      if (deg < 0) deg += 360;
      return { amplitude: Math.hypot(z.re, z.im), phaseDeg: deg };
    };

    const a11 = toC(0.5, 25);
    const a12 = toC(0.18, 110);
    const a21 = toC(0.22, -70);
    const a22 = toC(0.45, 40);

    const uA = toC(12, 45);
    const uB = toC(8, 210);
    const wtA = toC(5, 0);
    const wtB = toC(5, 90);

    const v10 = add(mul(a11, uA), mul(a12, uB));
    const v20 = add(mul(a21, uA), mul(a22, uB));
    const v1A = add(v10, mul(a11, wtA));
    const v2A = add(v20, mul(a21, wtA));
    const v1B = add(v10, mul(a12, wtB));
    const v2B = add(v20, mul(a22, wtB));

    const sol = solveTwoPlaneRotorBalancing({
      initialVibration1: toPol(v10),
      initialVibration2: toPol(v20),
      trialWeightA: { massG: 5, angleDeg: 0 },
      trialRunAVibration1: toPol(v1A),
      trialRunAVibration2: toPol(v2A),
      trialWeightB: { massG: 5, angleDeg: 90 },
      trialRunBVibration1: toPol(v1B),
      trialRunBVibration2: toPol(v2B),
    });

    // Correction weights must exactly cancel uA (12 @ 45 -> 12 @ 225) and uB (8 @ 210 -> 8 @ 30)
    assert.ok(Math.abs(sol.correctionWeightA.massG - 12) < 1e-9);
    assert.ok(Math.abs(sol.correctionWeightA.angleDeg - 225) < 1e-9);
    assert.ok(Math.abs(sol.correctionWeightB.massG - 8) < 1e-9);
    assert.ok(Math.abs(sol.correctionWeightB.angleDeg - 30) < 1e-9);
    assert.ok(sol.predictedResidual1.amplitude < 1e-12);
    assert.ok(sol.predictedResidual2.amplitude < 1e-12);

    // Also verify keepTrialWeightADuringRunB = true produces identical correction weights
    const v1AB = add(v1A, mul(a12, wtB));
    const v2AB = add(v2A, mul(a22, wtB));
    const solKeep = solveTwoPlaneRotorBalancing({
      initialVibration1: toPol(v10),
      initialVibration2: toPol(v20),
      trialWeightA: { massG: 5, angleDeg: 0 },
      trialRunAVibration1: toPol(v1A),
      trialRunAVibration2: toPol(v2A),
      trialWeightB: { massG: 5, angleDeg: 90 },
      trialRunBVibration1: toPol(v1AB),
      trialRunBVibration2: toPol(v2AB),
      keepTrialWeightADuringRunB: true,
    });
    assert.ok(Math.abs(solKeep.correctionWeightA.massG - 12) < 1e-9);
    assert.ok(Math.abs(solKeep.correctionWeightB.massG - 8) < 1e-9);
  });

  it('verifies exact 1-DOF vibration transmissibility crossover at r=sqrt(2), resonant Q, and closed-form isolator mount sizing', () => {
    // 1. Crossover identity: at r = sqrt(2), T === 1.0 identically for ANY damping ratio zeta!
    const m = 100; // kg
    const kTotal = 39.47841760435743; // N/mm -> k = 39478.4 N/m -> wn = 2*pi*sqrt(10)? Let's compute exact fn
    const fnExact = Math.sqrt((kTotal * 1000) / m) / (2 * Math.PI);

    for (const zeta of [0.02, 0.1, 0.35, 0.7]) {
      const cross = analyzeVibrationIsolation({
        supportedMassKg: m,
        totalStiffnessNPerMM: kTotal,
        dampingRatio: zeta,
        disturbanceFrequencyHz: fnExact * Math.SQRT2,
      });
      assert.ok(Math.abs(cross.transmissibility - 1.0) < 1e-12, `T at sqrt(2) for zeta=${zeta} was ${cross.transmissibility}`);
      assert.equal(cross.regime, 'crossover');
    }

    // 2. Resonance at r = 1 matches Q = sqrt(1 + 1/(4*zeta^2))
    const res = analyzeVibrationIsolation({
      supportedMassKg: 100,
      totalStiffnessNPerMM: kTotal,
      dampingRatio: 0.05,
      disturbanceFrequencyHz: fnExact,
    });
    assert.ok(Math.abs(res.transmissibility - res.resonantTransmissibilityQ) < 1e-12);
    assert.equal(res.regime, 'amplification');
    assert.ok(res.transmissibility > 10);

    // 3. Closed-form isolator mount sizing for 90% isolation at 30 Hz (4 elastomeric mounts, zeta = 0.08)
    const sizing = sizeVibrationIsolatorMounts({
      supportedMassKg: 240,
      disturbanceFrequencyHz: 30,
      targetIsolationPercent: 90,
      dampingRatio: 0.08,
      mountCount: 4,
    });
    assert.ok(sizing.requiredFrequencyRatio > Math.SQRT2);
    assert.ok(Math.abs(sizing.verification.transmissibility - 0.10) < 1e-11);
    assert.ok(Math.abs(sizing.verification.isolationEfficiencyPercent - 90) < 1e-9);
    assert.equal(sizing.verification.regime, 'isolation');
    assert.ok(Math.abs(sizing.requiredPerMountStiffnessNPerMM * 4 - sizing.requiredTotalStiffnessNPerMM) < 1e-12);
    assert.ok(sizing.expectedStaticDeflectionMM > 0);
  });
});
