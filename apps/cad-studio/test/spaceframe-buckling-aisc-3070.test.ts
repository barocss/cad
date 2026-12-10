import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BASE_PLATE_PRESETS,
  COLUMN_BUCKLING_PRESETS,
  runAiscBasePlateCalc,
  runEccentricColumnSecantCalc,
} from '../src/ui/spaceFrameBucklingAiscModel';

test('Eccentric column secant formula computes P-Delta B1, bowing deflection & load SF (#3070)', () => {
  for (const preset of COLUMN_BUCKLING_PRESETS) {
    const res = runEccentricColumnSecantCalc(preset);
    assert.equal(res.isElasticallyBuckled, false);
    assert.ok(res.momentMagnificationB1 > 1.0);
    assert.ok(res.maxLateralDeflectionMM > 0);
    assert.ok(res.loadSafetyFactor > 1.1);
  }
});

test('AISC 360-22 column base plate verifies concrete bearing & required plate thickness (#3070)', () => {
  for (const preset of BASE_PLATE_PRESETS) {
    const res = runAiscBasePlateCalc(preset);
    assert.equal(res.concreteBearingPass, true);
    assert.equal(res.overallPass, true);
    assert.ok(res.requiredThicknessMm > 8 && res.requiredThicknessMm <= preset.providedPlateThicknessMm);
  }
});
