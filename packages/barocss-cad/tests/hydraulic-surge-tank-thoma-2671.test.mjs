import test from 'node:test';
import assert from 'node:assert/strict';
import {
  simulateSurgeTankRejection,
  analyzeHydraulicSurgeTank,
} from '../dist/index.js';

test('RK4 surge tank ODE matches exact frictionless analytical Z_* and quarter-period T_s/4 at vanishing friction', () => {
  const L = 1200;
  const At = 20;
  const As = 150;
  const Q0 = 60;
  const sim = simulateSurgeTankRejection(L, At, As, Q0, 1e-6, 0, 1.0, 720);
  const zStar = Q0 * Math.sqrt(L / (9.80665 * At * As));
  const periodS = 2 * Math.PI * Math.sqrt((L * As) / (9.80665 * At));

  assert.ok(Math.abs(sim.peakUpsurgeM - zStar) / zStar < 1e-4);
  assert.ok(Math.abs(sim.timeToPeakUpsurgeS - periodS / 4) / (periodS / 4) < 0.01);
});

test('Hydropower surge tank verifies Thoma stability safety factor, Calame-Gaden agreement & orifice damping', () => {
  const simple = analyzeHydraulicSurgeTank({
    tunnelLengthM: 1800,
    tunnelAreaM2: 24,
    surgeTankAreaM2: 180,
    grossHeadM: 160,
    steadyFlowRateM3PerS: 72,
    steadyTunnelFrictionLossM: 4.5,
  });

  // V0 = 3 m/s, Hn = 155.5 m -> A_Thoma = 1800 * 24 * 9 / (2 * 9.80665 * 4.5 * 155.5) = 28.33 m2
  assert.ok(simple.thomaCriticalAreaM2 > 25 && simple.thomaCriticalAreaM2 < 32);
  assert.equal(simple.thomaStable, true);
  assert.equal(simple.meetsRecommendedSafetyFactor, true);
  // Calame-Gaden damped upsurge closely tracks exact nonlinear RK4 upsurge (within ~3%)
  assert.ok(
    Math.abs(simple.calameGadenPeakUpsurgeM - simple.nonlinearPeakUpsurgeM) /
      simple.nonlinearPeakUpsurgeM <
      0.04
  );
  assert.ok(simple.nonlinearPeakUpsurgeM < simple.frictionlessSurgeAmplitudeM);
  assert.ok(simple.nonlinearPeakDownsurgeM < 0);

  // Adding a throttling orifice further reduces peak upsurge amplitude
  const throttled = analyzeHydraulicSurgeTank({
    tunnelLengthM: 1800,
    tunnelAreaM2: 24,
    surgeTankAreaM2: 180,
    grossHeadM: 160,
    steadyFlowRateM3PerS: 72,
    steadyTunnelFrictionLossM: 4.5,
    orificeHeadLossAtQ0M: 3.0,
  });
  assert.ok(throttled.nonlinearPeakUpsurgeM < simple.nonlinearPeakUpsurgeM);
});
