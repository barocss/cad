import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMsfDesalination } from '../dist/index.js';

test('30,000 m^3/day 22-stage brine-recirculation MSF plant GOR, brine ratio & condenser area', () => {
  const res = analyzeMsfDesalination({
    distillateCapacityM3PerDay: 30000,
    numTotalStages: 22,
    numRejectionStages: 3,
    topBrineTempC: 110,
    lastStageBrineTempC: 40,
    seawaterTempC: 28,
    feedSalinityPpm: 42000,
    blowdownSalinityPpm: 68000,
  });

  // Distillate mass flow = 30000 * 1000 / 86400 = 347.22 kg/s
  assert.ok(Math.abs(res.distillateMassFlowKgPerS - 347.222) < 0.1);
  assert.equal(res.numRecoveryStages, 19);
  // Brine recirculation ratio for 70 K flash range is classically ~ 8–10
  assert.ok(res.brineRecirculationRatio > 7.5 && res.brineRecirculationRatio < 10.5);
  // Modern 22-stage MSF Gain Output Ratio (GOR) is classically ~ 5.5–10
  assert.ok(res.gainOutputRatio > 5.0 && res.gainOutputRatio < 11.0);
  // Specific thermal energy ~ 220–420 kJ/kg distillate
  assert.ok(res.specificThermalEnergyKjPerKg > 200 && res.specificThermalEnergyKjPerKg < 450);
  // Salt balance check: M_f = M_d + M_b
  assert.ok(Math.abs(res.makeupFeedFlowKgPerS - (res.distillateMassFlowKgPerS + res.brineBlowdownFlowKgPerS)) < 1e-6);
  assert.ok(res.totalCondenserAreaM2 > 20000 && res.brineHeaterAreaM2 > 2000);
});

test('higher number of recovery stages increases MSF Gain Output Ratio (GOR)', () => {
  const base = {
    distillateCapacityM3PerDay: 25000,
    numRejectionStages: 3,
    topBrineTempC: 110,
    lastStageBrineTempC: 40,
  };
  const stages16 = analyzeMsfDesalination({ ...base, numTotalStages: 16 });
  const stages24 = analyzeMsfDesalination({ ...base, numTotalStages: 24 });
  assert.ok(stages24.gainOutputRatio > stages16.gainOutputRatio * 1.25);
  assert.ok(stages24.brineHeaterDutyMw < stages16.brineHeaterDutyMw);
});
