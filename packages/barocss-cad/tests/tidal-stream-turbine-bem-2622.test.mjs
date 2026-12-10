import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeGarrettCumminsChannelLimit,
  analyzeTidalStreamTurbine,
} from '../dist/index.js';

test('Garrett-Cummins blocked-channel momentum matches Betz 16/27 and exact 1/(1-B)^2 augmentation', () => {
  // Unconfined free stream (B = 0) at alpha4 = 1/3 -> exact Betz limit Cp = 16/27, Ct = 8/9
  const betz = computeGarrettCumminsChannelLimit(0, 1 / 3);
  assert.ok(Math.abs(betz.powerCoefficientCp - 16 / 27) < 1e-12);
  assert.ok(Math.abs(betz.thrustCoefficientCt - 8 / 9) < 1e-12);

  // Blocked channel (B = 0.25) at alpha4 = 1/3 -> exact Garrett-Cummins Cp = (16/27)/(0.75)^2 = 256/243 = 1.0535
  const blocked = computeGarrettCumminsChannelLimit(0.25, 1 / 3);
  assert.ok(Math.abs(blocked.powerCoefficientCp - 256 / 243) < 1e-10);
  assert.ok(blocked.powerCoefficientCp > betz.powerCoefficientCp);
  assert.ok(blocked.bypassVelocityRatio > 1.3);
});

test('16 m marine tidal turbine computes MW power augmentation & blade-tip cavitation check', () => {
  // 16 m diameter tidal turbine in 3.0 m/s tidal race, 20 m hub submergence, 20% channel blockage
  const rotorArea = Math.PI * 8 * 8;
  const res = analyzeTidalStreamTurbine({
    rotorDiameterM: 16,
    currentSpeedMPerS: 3.0,
    channelAreaM2: rotorArea / 0.2,
    tipSpeedRatio: 4.5,
    hubDepthM: 20,
    bladeTipMinCpMagnitude: 0.65,
  });

  assert.ok(Math.abs(res.blockageRatio - 0.2) < 1e-9);
  // Blocked Cp = (16/27) / 0.8^2 = 0.9259 -> ~2.58 MW hydrodynamic, ~2.27 MW electrical
  assert.ok(Math.abs(res.powerCoefficientCp - (16 / 27) / 0.64) < 1e-6);
  assert.ok(res.electricalPowerKW > 2000 && res.electricalPowerKW < 2600);
  // At 20 m hub depth (12 m tip submergence), P_tip = 222 kPa, W_tip ~ 13.7 m/s -> sigma ~ 2.3 >> 0.65
  assert.equal(res.cavitationFree, true);
  assert.ok(res.tipCavitationNumber > 1.5);

  // Overspeeding TSR = 10 at shallow 9 m hub depth triggers blade-tip cavitation
  const cavitating = analyzeTidalStreamTurbine({
    rotorDiameterM: 16,
    currentSpeedMPerS: 3.0,
    tipSpeedRatio: 10,
    hubDepthM: 9.0,
    bladeTipMinCpMagnitude: 0.65,
  });
  assert.equal(cavitating.cavitationFree, false);
});
