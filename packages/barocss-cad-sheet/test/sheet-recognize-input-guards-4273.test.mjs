import test from 'node:test';
import assert from 'node:assert/strict';
import { extrudeProfileWithHoles } from '@barocss/cad';
import { isSheetMetalError, recognizeSheetBends } from '../src/index.ts';

const unitPlate = extrudeProfileWithHoles({
  id: 'guard_plate',
  outer: [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [40, 0] },
    { kind: 'line', start: [40, 20] },
    { kind: 'line', start: [0, 20] },
  ],
  holes: [],
  height: 2,
});

test('recognizeSheetBends throws coded sheet-metal error for missing/malformed brep or rules (#4273)', () => {
  for (const badBrep of [null, undefined, {}]) {
    assert.throws(
      () => recognizeSheetBends(badBrep, 2, { kFactor: 0.44 }),
      err => isSheetMetalError(err) && err.code === 'GEOMETRY',
    );
  }
  for (const badRules of [undefined, null, {}, 'kFactor']) {
    assert.throws(
      () => recognizeSheetBends(unitPlate, 2, badRules),
      err => isSheetMetalError(err) && err.code === 'PARAMETER',
    );
  }
});
