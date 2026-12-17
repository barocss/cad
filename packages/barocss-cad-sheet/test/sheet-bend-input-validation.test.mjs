import test from 'node:test';
import assert from 'node:assert/strict';
import { BarocssError, evaluateCadPart } from '@barocss/cad';
import { recognizeSheetBends } from '../src/index.ts';

function makeBox() {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 2 },
    ],
  }).outputs[0].brep;
}

test('recognizeSheetBends rejects omitted or invalid rules and invalid B-rep with coded BarocssError', () => {
  const box = makeBox();

  for (const badRules of [undefined, null, {}, 'kFactor']) {
    assert.throws(
      () => recognizeSheetBends(box, 2, badRules),
      (err) => err instanceof BarocssError && err.code === 'INPUT',
      `expected coded INPUT BarocssError for rules=${String(badRules)}`,
    );
  }

  assert.throws(
    () => recognizeSheetBends(null, 2, { kFactor: 0.44 }),
    (err) => err instanceof BarocssError && err.code === 'INPUT',
    'expected coded INPUT BarocssError for null brep',
  );

  assert.throws(
    () => recognizeSheetBends(box, 2, { kFactor: 0.44 }, undefined, null),
    (err) => err instanceof BarocssError && err.code === 'INPUT',
    'expected coded INPUT BarocssError for null options',
  );

  assert.throws(
    () => recognizeSheetBends(box, 2, undefined, (code, msg) => {
      throw new Error(`[${code}] ${msg}`);
    }),
    /\[PARAMETER\]/,
    'expected fail callback to receive PARAMETER code when rules omitted',
  );
});
