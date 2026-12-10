import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ISO281_BEARING_PRESETS,
  formatBearingHours,
  runIso281BearingCalculation,
} from '../src/ui/engineeringCalcPanelModel';

test('ISO 281 Bearing Life evaluates all 5 catalog presets with ball (p=3) vs roller (p=10/3) exponents (#3029)', () => {
  for (const preset of ISO281_BEARING_PRESETS) {
    const res = runIso281BearingCalculation({
      bearingType: preset.bearingType,
      dynamicC_kN: preset.dynamicC_kN,
      staticC0_kN: preset.staticC0_kN,
      radialLoadN: preset.defaultFrN,
      axialLoadN: preset.defaultFaN,
      rpm: preset.defaultRpm,
      reliability: 0.9,
      aIso: 1.0,
    });
    assert.ok(res.L10hHours > 0, `${preset.id} must have positive L10h`);
    assert.ok(res.staticSafetyFactorS0 > 1.0, `${preset.id} static SF must exceed 1.0`);
    const isRoller =
      preset.bearingType === 'cylindrical-roller' ||
      preset.bearingType === 'tapered-roller' ||
      preset.bearingType === 'spherical-roller';
    if (isRoller) {
      assert.ok(Math.abs(res.lifeExponentP - 10 / 3) < 1e-6);
    } else {
      assert.equal(res.lifeExponentP, 3);
    }
    assert.ok(Math.abs(res.LnahHours - res.L10hHours) < 1e-6);
  }
});

test('ISO 281 reliability scaling (99% < 90%) and a_ISO lubrication scaling (#3029)', () => {
  const r90 = runIso281BearingCalculation({
    bearingType: 'deep-groove-ball',
    dynamicC_kN: 14.8,
    staticC0_kN: 7.8,
    radialLoadN: 1800,
    axialLoadN: 350,
    rpm: 1500,
    reliability: 0.9,
    aIso: 1.0,
  });
  const r99 = runIso281BearingCalculation({
    bearingType: 'deep-groove-ball',
    dynamicC_kN: 14.8,
    staticC0_kN: 7.8,
    radialLoadN: 1800,
    axialLoadN: 350,
    rpm: 1500,
    reliability: 0.99,
    aIso: 2.0,
  });
  assert.ok(r99.reliabilityFactorA1 < r90.reliabilityFactorA1);
  assert.ok(r99.LnahHours < r90.LnahHours);
  assert.equal(formatBearingHours(125_000), '125k h');
  assert.equal(formatBearingHours(24_500), '24.5k h');
  assert.equal(formatBearingHours(1850), '1,850 h');
});
