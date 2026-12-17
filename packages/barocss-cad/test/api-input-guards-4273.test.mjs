import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  extrudeProfileWithHoles,
  importStep,
  importStepWithReport,
  sweepSolid,
  tessellateBrep,
  thickenSolid,
} from '../dist/index.js';

const flatSurface = {
  kind: 'surface',
  id: 's0',
  degreeU: 1,
  degreeV: 1,
  knotsU: [0, 0, 1, 1],
  knotsV: [0, 0, 1, 1],
  controlPoints: [
    [[0, 0, 0], [0, 10, 0]],
    [[10, 0, 0], [10, 10, 0]],
  ],
  weights: [[1, 1], [1, 1]],
};

const unitBox = extrudeProfileWithHoles({
  id: 'guard_box',
  outer: [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [10, 0] },
    { kind: 'line', start: [10, 10] },
    { kind: 'line', start: [0, 10] },
  ],
  holes: [],
  height: 10,
});

const isCodedBrepInput = err => err && err.code === 'INPUT' && err.name === 'BrepError';

test('checkBrep throws coded BrepError(INPUT) for null or malformed B-rep (#4273)', () => {
  for (const bad of [null, undefined, {}, { bodies: [] }]) {
    assert.throws(
      () => checkBrep(bad),
      isCodedBrepInput,
    );
  }
});

test('brepSurfaceArea and brepMassProperties throw coded SOLID_MASS for null or malformed B-rep (#4273)', () => {
  for (const bad of [null, undefined, {}]) {
    assert.throws(
      () => brepSurfaceArea(bad),
      err => err && err.code === 'SOLID_MASS',
    );
    assert.throws(
      () => brepMassProperties(bad, 1),
      err => err && err.code === 'SOLID_MASS',
    );
  }
});

test('thickenSolid throws coded BrepError(INPUT) for null request or NaN/non-positive thickness (#4273)', () => {
  assert.throws(() => thickenSolid(null), isCodedBrepInput);
  for (const thickness of [NaN, 0, -2, Infinity]) {
    assert.throws(
      () => thickenSolid({ surface: flatSurface, thickness }),
      isCodedBrepInput,
    );
  }
});

test('sweepSolid throws coded BrepError(INPUT) for null request, zero-length path, or too-few profile points (#4273)', () => {
  assert.throws(() => sweepSolid(null), isCodedBrepInput);
  assert.throws(() => sweepSolid({}), isCodedBrepInput);
  const zeroPath = {
    kind: 'curve',
    id: 'p0',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[0, 0, 0], [0, 0, 0]],
    weights: [1, 1],
  };
  assert.throws(
    () => sweepSolid({
      outer: [[0, 0], [1, 0], [0, 1]],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      path: zeroPath,
    }),
    isCodedBrepInput,
  );
  assert.throws(
    () => sweepSolid({
      outer: [[0, 0], [1, 0]],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      path: zeroPath,
    }),
    isCodedBrepInput,
  );
});

test('importStep and importStepWithReport throw coded BrepError(INPUT) for non-string source or null options (#4273)', () => {
  for (const bad of [null, undefined, 123, {}]) {
    assert.throws(() => importStep(bad), isCodedBrepInput);
    assert.throws(() => importStepWithReport(bad), isCodedBrepInput);
  }
  assert.throws(() => importStep('', null), isCodedBrepInput);
});

test('tessellateBrep throws coded BrepError(INPUT) for invalid B-rep or invalid segmentsPerQuarter (#4273)', () => {
  assert.throws(() => tessellateBrep(null), isCodedBrepInput);
  for (const badSpq of [0, -3, NaN, 2.5, 999]) {
    assert.throws(() => tessellateBrep(unitBox, { segmentsPerQuarter: badSpq }), isCodedBrepInput);
  }
});

test('booleanAnalytic throws coded BrepError(INPUT) for null/malformed B-reps or invalid operation (#4273)', () => {
  assert.throws(() => booleanAnalytic(null, unitBox, 'union'), isCodedBrepInput);
  assert.throws(() => booleanAnalytic(unitBox, null, 'difference'), isCodedBrepInput);
  assert.throws(() => booleanAnalytic({}, unitBox, 'intersection'), isCodedBrepInput);
  assert.throws(() => booleanAnalytic(unitBox, unitBox, 'xor'), isCodedBrepInput);
});
