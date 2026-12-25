import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzePlanetaryGearStage,
  enumeratePlanetaryToothSolutions,
} from '../src/index.ts';

test('Planetary Gear Train: Willis kinematics, assembly phasing, planet clearance, torque equilibrium & circulating-power efficiency', () => {
  // Classic 4:1 planetary reducer: Zs = 24, Zp = 24, Zr = 72 (u = 3.0 -> i = 1 + 3 = 4.0), Np = 3 planets
  // Concentric: 24 + 2*24 = 72; Phasing: (24 + 72) % 3 = 0; Clearance: (24+24)*sin(60 deg) - 26 = 41.57 - 26 > 0!
  const reducer = analyzePlanetaryGearStage({
    moduleMM: 2,
    sunTeeth: 24,
    planetTeeth: 24,
    ringTeeth: 72,
    planetCount: 3,
    mode: 'ring-fixed-sun-in',
    inputRpm: 2000,
    inputTorqueNm: 50,
    baseEfficiencyEta0: 0.97,
  });

  assert.equal(reducer.geometryChecks.allValid, true);
  assert.equal(reducer.transmissionRatio, 4.0);
  assert.equal(reducer.speedsRpm.outputRpm, 500);
  assert.equal(reducer.speedsRpm.carrierRpm, 500);
  // Planet relative spin speed = -(2000 - 500) * (24/24) = -1500 RPM
  assert.ok(Math.abs(reducer.speedsRpm.planetRelativeSpinRpm - (-1500)) < 1e-9);

  // Exact static torque equilibrium: Ts + Tr + Tc = 50 + 150 + (-200) = 0!
  assert.ok(Math.abs(reducer.idealTorquesNm.sunNm - 50) < 1e-9);
  assert.ok(Math.abs(reducer.idealTorquesNm.ringNm - 150) < 1e-9);
  assert.ok(Math.abs(reducer.idealTorquesNm.carrierNm - (-200)) < 1e-9);
  assert.ok(reducer.idealTorquesNm.equilibriumResidualNm < 1e-12);

  // Epicyclic efficiency (1 + 3*0.97)/4 = 0.9775 > base eta0 = 0.97!
  assert.ok(Math.abs(reducer.epicyclicEfficiency - 0.9775) < 1e-9);
  assert.ok(reducer.epicyclicEfficiency > 0.97);
  assert.ok(Math.abs(reducer.actualOutputTorqueNm - 200 * 0.9775) < 1e-6);

  // Reversing star-gear mode (carrier fixed): ratio = -u = -3.0, efficiency = base eta0 = 0.97
  const star = analyzePlanetaryGearStage({
    moduleMM: 2,
    sunTeeth: 24,
    planetTeeth: 24,
    ringTeeth: 72,
    planetCount: 3,
    mode: 'carrier-fixed-sun-in',
    inputRpm: 2000,
    inputTorqueNm: 50,
    baseEfficiencyEta0: 0.97,
  });
  assert.equal(star.transmissionRatio, -3.0);
  assert.ok(Math.abs(star.speedsRpm.ringRpm - (-2000 / 3)) < 1e-6);
  assert.ok(Math.abs(star.epicyclicEfficiency - 0.97) < 1e-9);

  // Invalid phasing & planet clash detection: Zs=20, Zp=30, Zr=80 with Np=5 planets:
  // (20+80)%5 == 0 (phasing ok), BUT 50*sin(36 deg) = 29.39 < 32 (planets collide!)
  const clash = analyzePlanetaryGearStage({
    moduleMM: 2,
    sunTeeth: 20,
    planetTeeth: 30,
    ringTeeth: 80,
    planetCount: 5,
    mode: 'ring-fixed-sun-in',
    inputRpm: 1000,
  });
  assert.equal(clash.geometryChecks.concentricitySatisfied, true);
  assert.equal(clash.geometryChecks.assemblyPhasingSatisfied, true);
  assert.equal(clash.geometryChecks.planetClearanceSatisfied, false);
  assert.equal(clash.geometryChecks.allValid, false);
});

test('Planetary Tooth Count Synthesizer: finds exact 5:1 4-planet valid gearsets automatically', () => {
  const solutions = enumeratePlanetaryToothSolutions({
    targetRatio: 5.0,
    mode: 'ring-fixed-sun-in',
    planetCount: 4,
    minSunTeeth: 16,
    maxSunTeeth: 32,
    moduleMM: 2.0,
    maxResults: 5,
  });
  assert.ok(solutions.length >= 1);
  // Best solution must hit EXACT 5.0:1 ratio (e.g. Zs=20, Zp=30, Zr=80 -> wait 4 planets: 50*sin(45)=35.35 > 32 -> VALID!)
  const best = solutions[0];
  assert.ok(Math.abs(best.actualRatio - 5.0) < 1e-9, `expected exact 5:1, got ${best.actualRatio}`);
  assert.equal(best.ringTeeth, best.sunTeeth + 2 * best.planetTeeth);
  assert.equal((best.sunTeeth + best.ringTeeth) % 4, 0);
  assert.ok(best.planetTipClearanceMM > 0);
});

test('Planetary Gear Train (#5196): zeroes transmitted torque/efficiency for non-concentric non-meshing gears & returns negative ratio for carrier-fixed-sun-in', () => {
  // Non-concentric: Zs=20, Zp=10, Zr=80 (Zs + 2*Zp = 40 != 80 -> 40 mm air gap!)
  const disconnected = analyzePlanetaryGearStage({
    moduleMM: 2,
    sunTeeth: 20,
    planetTeeth: 10,
    ringTeeth: 80,
    planetCount: 3,
    mode: 'ring-fixed-sun-in',
    inputRpm: 1000,
    inputTorqueNm: 100,
  });
  assert.equal(disconnected.geometryChecks.concentricitySatisfied, false);
  assert.equal(disconnected.geometryChecks.allValid, false);
  assert.equal(disconnected.epicyclicEfficiency, 0);
  assert.equal(disconnected.actualOutputTorqueNm, 0);
  assert.equal(disconnected.outputPowerW, 0);
  assert.equal(disconnected.tangentialForcePerPlanetN, 0);

  // Reversing star mode ('carrier-fixed-sun-in') must report negative actualRatio (-4.0, matching analyzePlanetaryGearStage)
  const starSolutions = enumeratePlanetaryToothSolutions({
    targetRatio: 4.0,
    mode: 'carrier-fixed-sun-in',
    planetCount: 3,
    minSunTeeth: 15,
    maxSunTeeth: 30,
    moduleMM: 2.0,
    maxResults: 5,
  });
  assert.ok(starSolutions.length >= 1);
  assert.ok(
    Math.abs(starSolutions[0].actualRatio - -4.0) < 1e-9,
    `expected signed reversing ratio -4.0, got ${starSolutions[0].actualRatio}`,
  );
});
