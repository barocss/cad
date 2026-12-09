import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeUltrasonicHorn } from '../dist/index.js';

test('Wave 26 Item 2 (#2410) — Ultrasonic Welding Horn (Sonotrode) Acoustic Waveguide', async (t) => {
  await t.test('compares stepped, exponential, and catenoidal 20 kHz Ti-6Al-4V horns at N=2 diameter ratio', () => {
    const common = {
      alloy: 'ti-6al-4v',
      frequencyHz: 20_000,
      inputDiameterMm: 50,
      outputDiameterMm: 25, // N = 2
      inputAmplitudeUm: 15,
    };

    const stepped = analyzeUltrasonicHorn({ ...common, profile: 'stepped' });
    const exp = analyzeUltrasonicHorn({ ...common, profile: 'exponential' });
    const cat = analyzeUltrasonicHorn({ ...common, profile: 'catenoidal' });

    // Ti-6Al-4V bar sound speed = sqrt(113.8e9 / 4430) = 5068.4 m/s -> lambda/2 = 126.71 mm
    assert.ok(Math.abs(stepped.barSoundSpeedMs - 5068.4) < 2.0);
    assert.ok(Math.abs(stepped.resonantLengthMm - 126.71) < 0.2);
    assert.ok(Math.abs(stepped.amplitudeGainM - 4.0) < 1e-12); // N^2 = 4

    // Exponential horn: gain = N = 2.0, length slightly > lambda/2 (~129.8 mm), node shifted toward thick end
    assert.ok(Math.abs(exp.amplitudeGainM - 2.0) < 1e-12);
    assert.ok(exp.resonantLengthMm > stepped.resonantLengthMm);
    assert.ok(exp.nodalPlaneFromInputMm < 0.5 * exp.resonantLengthMm);

    // Catenoidal horn achieves strictly higher gain than exponential at equal N, with much lower stress than stepped!
    assert.ok(cat.amplitudeGainM > exp.amplitudeGainM && cat.amplitudeGainM < stepped.amplitudeGainM);
    assert.ok(cat.peakAxialStressMpa < stepped.peakAxialStressMpa * 0.65);
    assert.equal(cat.fatigueSafe, true);
  });

  await t.test('flags fatigue overload on high-gain Al-7075 stepped horn driven at excessive amplitude', () => {
    const overloaded = analyzeUltrasonicHorn({
      profile: 'stepped',
      alloy: 'al-7075',
      frequencyHz: 20_000,
      inputDiameterMm: 60,
      outputDiameterMm: 20, // N = 3 => gain = 9
      inputAmplitudeUm: 20,
    });
    assert.equal(overloaded.amplitudeGainM, 9);
    assert.equal(overloaded.fatigueSafe, false);
    assert.ok(overloaded.fatigueSafetyFactor < 1.0);
  });
});
