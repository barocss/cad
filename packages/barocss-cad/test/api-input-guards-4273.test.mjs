import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  sweepSolid,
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

test('checkBrep throws coded BrepError(INPUT) for null or malformed B-rep (#4273)', () => {
  for (const bad of [null, undefined, {}, { bodies: [] }]) {
    assert.throws(
      () => checkBrep(bad),
      err => err && err.code === 'INPUT' && err.name === 'BrepError',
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

test('thickenSolid throws coded BrepError(INPUT) for NaN or non-positive thickness (#4273)', () => {
  for (const thickness of [NaN, 0, -2, Infinity]) {
    assert.throws(
      () => thickenSolid({ surface: flatSurface, thickness }),
      err => err && err.code === 'INPUT' && err.name === 'BrepError',
    );
  }
});

test('sweepSolid throws coded BrepError(INPUT) for zero-length path or too-few profile points (#4273)', () => {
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
    err => err && err.code === 'INPUT' && err.name === 'BrepError',
  );
  assert.throws(
    () => sweepSolid({
      outer: [[0, 0], [1, 0]],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      path: zeroPath,
    }),
    err => err && err.code === 'INPUT' && err.name === 'BrepError',
  );
});
