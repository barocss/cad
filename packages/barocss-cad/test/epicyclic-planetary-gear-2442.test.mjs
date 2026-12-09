import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePlanetaryGearset } from '../dist/index.js';

describe('Wave 31 Item 3 (#2442) — Epicyclic / Planetary Gearset Synthesis & Willis Kinematics', () => {
  it('validates a 3-planet ring-fixed reducer (Zs=20, Zp=25, Zr=70) with Willis ratio 4.5', () => {
    // Z_r = 20 + 2*25 = 70; (20 + 70)/3 = 30 integer; ratio = 1 + 70/20 = 4.5
    const res = evaluatePlanetaryGearset({
      sunTeeth: 20,
      planetTeeth: 25,
      planetCount: 3,
      moduleMM: 2,
      mode: 'ring-fixed',
      inputSpeedRpm: 1800,
      inputTorqueNm: 50,
      singleMeshEfficiency: 0.985,
    });

    assert.equal(res.ringTeeth, 70);
    assert.equal(res.geometricallyValid, true);
    assert.equal(res.concentricityValid, true);
    assert.equal(res.assemblyConditionValid, true);
    assert.equal(res.adjacentClearanceValid, true);
    assert.ok(Math.abs(res.transmissionRatio - 4.5) < 1e-9);
    assert.ok(Math.abs(res.outputSpeedRpm - 400) < 1e-9);
    // Epicyclic efficiency must exceed carrier-fixed 2-mesh efficiency (0.985^2 = 0.9702)
    assert.ok(res.epicyclicEfficiency > 0.975 && res.epicyclicEfficiency < 0.985);
    assert.ok(res.outputTorqueNm > 215 && res.outputTorqueNm < 225);
    assert.ok(res.tangentialToothLoadPerPlanetN > 800 && res.tangentialToothLoadPerPlanetN < 900);
  });

  it('detects assembly-condition failure and adjacent planet tip collision', () => {
    // Zs=20, Zp=25, Zr=70 with Np=4 -> (20+70)=90 not divisible by 4!
    const badAssembly = evaluatePlanetaryGearset({
      sunTeeth: 20,
      planetTeeth: 25,
      planetCount: 4,
      moduleMM: 2,
      mode: 'ring-fixed',
      inputSpeedRpm: 1000,
      inputTorqueNm: 40,
    });
    assert.equal(badAssembly.assemblyConditionValid, false);
    assert.equal(badAssembly.geometricallyValid, false);

    // Too many large planets: Zs=18, Zp=30, Np=6 -> planets collide!
    const collision = evaluatePlanetaryGearset({
      sunTeeth: 18,
      planetTeeth: 30,
      planetCount: 6,
      moduleMM: 2,
      mode: 'ring-fixed',
      inputSpeedRpm: 1000,
      inputTorqueNm: 40,
    });
    assert.equal(collision.adjacentClearanceValid, false);
    assert.ok(collision.adjacentTipClearanceMM < 0);
  });

  it('supports carrier-fixed reversing star gear and sun-fixed modes accurately', () => {
    const star = evaluatePlanetaryGearset({
      sunTeeth: 24,
      planetTeeth: 18,
      planetCount: 3,
      moduleMM: 2,
      mode: 'carrier-fixed',
      inputSpeedRpm: 1500,
      inputTorqueNm: 30,
    });
    // Z_r = 24 + 36 = 60 => ratio = -60/24 = -2.5
    assert.ok(Math.abs(star.transmissionRatio - -2.5) < 1e-9);
    assert.ok(Math.abs(star.ringSpeedRpm - -600) < 1e-9);

    const sunFixed = evaluatePlanetaryGearset({
      sunTeeth: 24,
      planetTeeth: 18,
      planetCount: 3,
      moduleMM: 2,
      mode: 'sun-fixed',
      inputSpeedRpm: 1400,
      inputTorqueNm: 80,
    });
    // ratio = 1 + 24/60 = 1.4 => carrier = 1000 rpm
    assert.ok(Math.abs(sunFixed.transmissionRatio - 1.4) < 1e-9);
    assert.ok(Math.abs(sunFixed.carrierSpeedRpm - 1000) < 1e-9);
  });
});
