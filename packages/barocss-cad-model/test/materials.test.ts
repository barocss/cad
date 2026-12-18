import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ENGINEERING_MATERIALS,
  computeMassFromVolumeMm3,
  getMaterialSpec,
} from '../src/standards/materials.ts';

function assertClose(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('getMaterialSpec returns expected constants for standard engineering materials', () => {
  const al = getMaterialSpec('al-6061-t6');
  assert.equal(al.densityKgPerM3, 2700);
  assert.equal(al.youngsModulusMPa, 68_900);
  assert.equal(al.yieldStrengthMPa, 276);

  const ss = getMaterialSpec('ss-304');
  assert.equal(ss.densityKgPerM3, 8000);
  assert.ok(Object.keys(ENGINEERING_MATERIALS).length >= 12);
});

test('computeMassFromVolumeMm3 converts mm^3 accurately using material id or custom density', () => {
  // 100 mm cube = 1,000,000 mm^3 = 0.001 m^3
  assertClose(computeMassFromVolumeMm3(1_000_000, 'al-6061-t6'), 2.7);
  assertClose(computeMassFromVolumeMm3(1_000_000, 'ss-304'), 8.0);
  assertClose(computeMassFromVolumeMm3(500_000, 1200), 0.6);
  assert.equal(computeMassFromVolumeMm3(0, 'steel-1018'), 0);
});

test('validation rejects unknown material ids, negative volumes, and invalid densities', () => {
  assert.throws(() => getMaterialSpec('unobtanium' as never), RangeError);
  assert.throws(() => getMaterialSpec('toString' as never), RangeError);
  assert.throws(() => computeMassFromVolumeMm3(-10, 'al-6061-t6'), RangeError);
  assert.throws(() => computeMassFromVolumeMm3(Number.NaN, 'al-6061-t6'), RangeError);
  assert.throws(() => computeMassFromVolumeMm3(1000, 0), RangeError);
  assert.throws(() => computeMassFromVolumeMm3(1000, -500), RangeError);
});
