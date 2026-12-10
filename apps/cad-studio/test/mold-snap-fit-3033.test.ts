import assert from 'node:assert/strict';
import test from 'node:test';
import {
  POLYMER_SNAP_MATERIAL_OPTIONS,
  formatRetentionForce,
  runSnapFitCalculation,
} from '../src/ui/moldSnapFitPanelModel';

test('Cantilever Snap-Fit evaluates all 9 BASF polymer resins with taper & wall flexibility Q (#3033)', () => {
  for (const opt of POLYMER_SNAP_MATERIAL_OPTIONS) {
    const res = runSnapFitCalculation({
      material: opt.id,
      lengthMM: 20,
      baseThicknessMM: 2.0,
      tipThicknessMM: 1.2,
      baseWidthMM: 8.0,
      undercutMM: 1.0,
      leadInAngleDeg: 30,
      returnAngleDeg: 60,
      rootFilletRadiusMM: 1.0,
    });
    assert.ok(res.matingInsertionForceN > 0, `${opt.id} insertion force must be positive`);
    assert.ok(res.taperDeflectionFactorK > 1.0, 'tapered beam must increase K > 1');
    assert.ok(res.wallFlexibilityFactorQ > 1.0, 'BASF wall flexibility Q must exceed 1');
    assert.ok(res.maxAllowableUndercutMM > 0);
  }
});

test('Cantilever Snap-Fit distinguishes separable (60 deg) vs permanent self-locking (90 deg) return angles (#3033)', () => {
  const sep = runSnapFitCalculation({
    material: 'abs',
    lengthMM: 18,
    baseThicknessMM: 2.0,
    tipThicknessMM: 1.2,
    baseWidthMM: 8.0,
    undercutMM: 1.5,
    leadInAngleDeg: 30,
    returnAngleDeg: 50,
    rootFilletRadiusMM: 1.0,
  });
  const perm = runSnapFitCalculation({
    material: 'abs',
    lengthMM: 18,
    baseThicknessMM: 2.0,
    tipThicknessMM: 1.2,
    baseWidthMM: 8.0,
    undercutMM: 1.5,
    leadInAngleDeg: 30,
    returnAngleDeg: 90,
    rootFilletRadiusMM: 1.0,
  });
  assert.equal(sep.isPermanentLock, false);
  assert.equal(perm.isPermanentLock, true);
  assert.equal(formatRetentionForce(perm), 'Permanent Lock');
  assert.ok(formatRetentionForce(sep).endsWith(' N'));
});
