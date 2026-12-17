import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  evaluateCadPart,
  exportIGES,
  exportStep,
  healBrep,
  importStep,
  isoThreadRadius,
  sweepSolid,
  tessellateBrep,
  thickenSolid,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

function makeBoxBrep() {
  const doc = part('box_contract').box({ w: 20, d: 20, h: 10 }).doc;
  return evaluateCadPart(doc).outputs[0].brep;
}

function isCodedError(err, expectedCodes) {
  return Boolean(err && typeof err === 'object' && typeof err.code === 'string' && expectedCodes.includes(err.code));
}

test('API input contract: null/invalid B-rep inputs throw coded errors (#4273)', () => {
  const box = makeBoxBrep();

  assert.throws(() => checkBrep(null), err => isCodedError(err, ['INPUT']));
  assert.throws(() => checkBrep({}), err => isCodedError(err, ['INPUT']));
  assert.throws(() => exportStep(null), err => isCodedError(err, ['INPUT']));
  assert.throws(() => tessellateBrep(null), err => isCodedError(err, ['INPUT']));
  assert.throws(() => brepSurfaceArea(null), err => isCodedError(err, ['INPUT', 'SOLID_MASS']));
  assert.throws(() => brepMassProperties(null, 1), err => isCodedError(err, ['INPUT', 'SOLID_MASS']));
  assert.throws(() => healBrep(null), err => isCodedError(err, ['INPUT']));
  assert.throws(() => exportIGES(box, ['f0']), err => isCodedError(err, ['INPUT']));
  assert.throws(() => exportIGES(null, ['f0']), err => isCodedError(err, ['INPUT']));
});

test('API input contract: importStep rejects non-string inputs with coded INPUT error (#4273)', () => {
  assert.throws(() => importStep(null), err => isCodedError(err, ['INPUT']));
  assert.throws(() => importStep(undefined), err => isCodedError(err, ['INPUT']));
  assert.throws(() => importStep(123), err => isCodedError(err, ['INPUT']));
});

test('API input contract: tessellateBrep rejects invalid segmentsPerQuarter with coded INPUT error (#4273)', () => {
  const box = makeBoxBrep();

  for (const spq of [0, -3, -4, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => tessellateBrep(box, { segmentsPerQuarter: spq }),
      err => isCodedError(err, ['INPUT']),
      `expected coded INPUT error for segmentsPerQuarter=${String(spq)}`,
    );
  }

  const mesh = tessellateBrep(box, { segmentsPerQuarter: 8 });
  assert.ok(mesh.indices.length > 0);
});

test('API input contract: thickenSolid, sweepSolid, isoThreadRadius reject invalid inputs with coded errors (#4273)', () => {
  const box = makeBoxBrep();

  assert.throws(() => thickenSolid(box), err => isCodedError(err, ['INPUT']));
  assert.throws(
    () => sweepSolid({
      outer: [[0, 0], [5, 0], [5, 5], [0, 5]],
      path: {
        kind: 'curve',
        id: 'zero_path',
        degree: 1,
        knots: [0, 0, 1, 1],
        controlPoints: [[0, 0, 0], [0, 0, 0]],
        weights: [1, 1],
      },
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
    }),
    err => isCodedError(err, ['INPUT']),
  );
  assert.throws(() => isoThreadRadius(Number.NaN, 1.5, 0), err => isCodedError(err, ['INPUT']));
  assert.throws(() => isoThreadRadius(-10, 1.5, 0), err => isCodedError(err, ['INPUT']));
});
