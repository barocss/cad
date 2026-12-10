import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BALL_SCREW_PRESETS,
  PLANETARY_PRESETS,
  formatLifeHours,
  runBallScrewCalc,
  runPlanetaryGearCalc,
} from '../src/ui/ballScrewPlanetaryModel';

test('ISO 3408-5 ball-screw axis computes L10 life, critical whipping speed & Euler buckling (#3065)', () => {
  for (const preset of BALL_SCREW_PRESETS) {
    const res = runBallScrewCalc(preset);
    assert.ok(res.criticalWhippingSpeedRPM > res.operatingSpeedRPM);
    assert.ok(res.bucklingSafetyFactor > 1.5);
    assert.ok(res.l10LifeHours > 1000);
    assert.equal(res.passesSpeedAndBucklingChecks, true);
  }
  assert.equal(formatLifeHours(24500), '24.5k h');
});

test('Epicyclic planetary gear train verifies concentricity, phasing, clearance & ratio (#3065)', () => {
  const servo5 = runPlanetaryGearCalc(PLANETARY_PRESETS[0]);
  assert.equal(servo5.geometryChecks.allValid, true);
  assert.ok(Math.abs(servo5.transmissionRatio - 5.0) < 1e-6);
  assert.ok(servo5.epicyclicEfficiency > 0.95);
  assert.ok(servo5.actualOutputTorqueNm > 80);

  const star = runPlanetaryGearCalc(PLANETARY_PRESETS[2]);
  assert.equal(star.geometryChecks.allValid, true);
  assert.ok(star.transmissionRatio < 0, 'carrier-fixed star mode reverses direction');
});
