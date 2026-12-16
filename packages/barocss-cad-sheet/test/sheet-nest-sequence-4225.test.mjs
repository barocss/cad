import assert from 'node:assert/strict';
import test from 'node:test';
import { nestSheetParts2D, simulateBendSequence } from '../src/index.ts';

test('#4225: nestSheetParts2D and simulateBendSequence reject zero-area polygons, NaN rotation angles, and duplicate flange IDs', () => {
  assert.throws(
    () => nestSheetParts2D(
      [{ id: 'p1', outer: [[0, 0], [10, 0], [20, 0]] }],
      { widthMM: 500, heightMM: 500 },
    ),
    RangeError,
  );
  assert.throws(
    () => nestSheetParts2D(
      [{ id: 'p1', outer: [[0, 0], [10, 0], [10, 10], [0, 10]], rotationAnglesDeg: [0, Number.NaN] }],
      { widthMM: 500, heightMM: 500 },
    ),
    RangeError,
  );
  assert.throws(
    () => simulateBendSequence(
      {
        baseWidthMM: 100,
        baseDepthMM: 80,
        flanges: [
          { id: 'f1', side: 'front', heightMM: 20 },
          { id: 'f1', side: 'back', heightMM: 20 },
        ],
      },
      ['f1'],
      { punchHeightMM: 100, punchBodyWidthMM: 20, gooseneckReliefMM: 10, dieOpeningMM: 12 },
    ),
    RangeError,
  );
  assert.throws(
    () => simulateBendSequence(
      {
        baseWidthMM: 100,
        baseDepthMM: 80,
        flanges: [{ id: 'f1', side: 'front', heightMM: 20 }],
      },
      ['f1', 'f1'],
      { punchHeightMM: 100, punchBodyWidthMM: 20, gooseneckReliefMM: 10, dieOpeningMM: 12 },
    ),
    RangeError,
  );
});
