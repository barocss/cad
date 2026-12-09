import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBatteryDcFault,
  computeCapacitorDcFault,
  analyzeDcShortCircuit,
} from '../dist/index.js';

test('IEC 61660 stationary battery bank and DC-link capacitor RLC discharge faults', () => {
  // 250 V substation battery, R_B = 0.025 Ohm, cable R_c = 0.010 Ohm, L_c = 0.25 mH
  const bat = computeBatteryDcFault({
    openCircuitVoltageV: 250,
    internalResistanceOhm: 0.025,
    internalInductanceMh: 0.05,
    cableResistanceOhm: 0.01,
    cableInductanceMh: 0.25,
  });
  // ip = 1.05 * 250 / (0.9*0.025 + 0.01) = 262.5 / 0.0325 = 8.077 kA
  assert.ok(Math.abs(bat.peakCurrentKa - 8.077) < 0.02);
  assert.ok(bat.quasiSteadyCurrentKa < bat.peakCurrentKa);
  // tau = 0.30e-3 / 0.035 = 8.57 ms
  assert.ok(Math.abs(bat.decayTimeConstantMs - 8.571) < 0.05);

  // 750 V DC-link capacitor bank (10 mF, R = 0.05 Ohm, L = 0.1 mH)
  const cap = computeCapacitorDcFault({
    voltageV: 750,
    capacitanceMf: 10,
    seriesResistanceOhm: 0.05,
    loopInductanceMh: 0.1,
  });
  assert.equal(cap.quasiSteadyCurrentKa, 0);
  // Underdamped RLC peak ~ 5–7 kA with fast sub-2ms rise time
  assert.ok(cap.peakCurrentKa > 4.5 && cap.peakCurrentKa < 7.5);
  assert.ok(cap.timeToPeakMs > 0.5 && cap.timeToPeakMs < 3.0);
});

test('multi-source DC microgrid short-circuit aggregates peak, steady & breaker checks', () => {
  const res = analyzeDcShortCircuit({
    battery: {
      openCircuitVoltageV: 480,
      internalResistanceOhm: 0.04,
      cableResistanceOhm: 0.015,
      cableInductanceMh: 0.3,
    },
    capacitor: {
      voltageV: 480,
      capacitanceMf: 5,
      seriesResistanceOhm: 0.08,
      loopInductanceMh: 0.12,
    },
    rectifier: {
      dcVoltageV: 480,
      resistanceOhm: 0.1,
      inductanceMh: 0.8,
      currentLimitA: 3000,
    },
    clearingTimeMs: 25,
    breakerInterruptingKa: 25,
    breakerRatedTimeConstantMs: 15,
  });

  assert.equal(res.branches.length, 3);
  assert.ok(res.totalPeakCurrentKa > 12 && res.totalPeakCurrentKa < 22);
  assert.ok(res.totalQuasiSteadyCurrentKa > 10 && res.totalQuasiSteadyCurrentKa < 15);
  assert.ok(res.letThroughEnergyKa2S > 2.0);
  assert.equal(res.passesAllChecks, true);

  // Undersized 10 kA breaker must fail interrupting check
  const failRes = analyzeDcShortCircuit({
    battery: {
      openCircuitVoltageV: 480,
      internalResistanceOhm: 0.04,
      cableResistanceOhm: 0.015,
      cableInductanceMh: 0.3,
    },
    capacitor: {
      voltageV: 480,
      capacitanceMf: 5,
      seriesResistanceOhm: 0.08,
      loopInductanceMh: 0.12,
    },
    breakerInterruptingKa: 10,
  });
  assert.equal(failRes.passesBreakerInterruptingCheck, false);
  assert.equal(failRes.passesAllChecks, false);
});
