import test from 'node:test';
import assert from 'node:assert/strict';
import { BarocssError, evaluateCadPart, exportIGES } from '../dist/index.js';

function makeBox() {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 10 },
    ],
  }).outputs[0].brep;
}

test('exportIGES rejects B-rep and malformed model inputs with coded BarocssError(INPUT)', () => {
  const box = makeBox();

  for (const invalid of [
    null,
    undefined,
    box,
    { version: 0, lengthUnit: 'mm' },
    { version: 0, lengthUnit: 'mm', name: 'part' },
    { version: 0, lengthUnit: 'mm', objects: [] },
  ]) {
    assert.throws(
      () => exportIGES(invalid, ['c1']),
      (err) => err instanceof BarocssError && err.code === 'INPUT',
      `expected coded INPUT BarocssError for exportIGES(${JSON.stringify(invalid)?.slice(0, 40)})`,
    );
  }
});
