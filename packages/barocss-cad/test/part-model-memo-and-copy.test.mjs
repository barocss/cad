import test from 'node:test';
import assert from 'node:assert/strict';
import { cloneCurve, cloneSurface, evaluateCadPart, reevaluate, resolvedDefinition, massPropertiesOf, outputOf } from '../dist/part/part-model.js';

test('cloneCurve matches structuredClone and isolates all nested mutations', () => {
  const raw = {
    degree: 2,
    knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [10, 0, 0],
      [10, 10, 0],
      [10, 20, 5],
      [20, 20, 10],
    ],
    weights: [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1],
  };
  const expected = { ...structuredClone(raw), kind: 'curve', id: 'path' };
  const cloned = cloneCurve(raw, 'path');

  assert.deepEqual(cloned, expected);
  assert.notEqual(cloned.knots, raw.knots);
  assert.notEqual(cloned.weights, raw.weights);
  assert.notEqual(cloned.controlPoints, raw.controlPoints);
  for (let i = 0; i < raw.controlPoints.length; i++) {
    assert.notEqual(cloned.controlPoints[i], raw.controlPoints[i]);
  }

  // Mutating the clone does not affect the original.
  cloned.knots[0] = 999;
  cloned.weights[1] = 42;
  cloned.controlPoints[2][1] = -777;
  cloned.controlPoints.push([1, 2, 3]);
  assert.deepEqual(raw.knots, expected.knots);
  assert.deepEqual(raw.weights, expected.weights);
  assert.deepEqual(raw.controlPoints, expected.controlPoints);

  // Mutating the original does not affect a fresh clone.
  const second = cloneCurve(raw, 'custom-id');
  raw.knots[2] = -5;
  raw.weights[0] = 9;
  raw.controlPoints[0][2] = 123;
  assert.equal(second.id, 'custom-id');
  assert.deepEqual(second.knots, expected.knots);
  assert.deepEqual(second.weights, expected.weights);
  assert.deepEqual(second.controlPoints, expected.controlPoints);
});

test('cloneSurface matches structuredClone and isolates all nested grid mutations', () => {
  const raw = {
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[10, 0, 0], [10, 0, 20]],
      [[10, 10, 0], [10, 10, 20]],
      [[0, 10, 0], [0, 10, 20]],
      [[-10, 10, 0], [-10, 10, 20]],
      [[-10, 0, 0], [-10, 0, 20]],
    ],
    weights: [
      [1, 1],
      [Math.SQRT1_2, Math.SQRT1_2],
      [1, 1],
      [Math.SQRT1_2, Math.SQRT1_2],
      [1, 1],
    ],
  };
  const expected = { ...structuredClone(raw), kind: 'surface', id: 'surface' };
  const cloned = cloneSurface(raw, 'surface');

  assert.deepEqual(cloned, expected);
  assert.notEqual(cloned.knotsU, raw.knotsU);
  assert.notEqual(cloned.knotsV, raw.knotsV);
  assert.notEqual(cloned.controlPoints, raw.controlPoints);
  assert.notEqual(cloned.weights, raw.weights);
  for (let i = 0; i < raw.controlPoints.length; i++) {
    assert.notEqual(cloned.controlPoints[i], raw.controlPoints[i]);
    assert.notEqual(cloned.weights[i], raw.weights[i]);
    for (let j = 0; j < raw.controlPoints[i].length; j++) {
      assert.notEqual(cloned.controlPoints[i][j], raw.controlPoints[i][j]);
    }
  }

  // Mutating the clone does not affect the original.
  cloned.knotsU[0] = 99;
  cloned.knotsV[1] = -99;
  cloned.weights[1][0] = 55;
  cloned.controlPoints[2][1][2] = -1234;
  cloned.controlPoints[0].push([0, 0, 0]);
  cloned.weights.push([1, 1]);
  assert.deepEqual(raw.knotsU, expected.knotsU);
  assert.deepEqual(raw.knotsV, expected.knotsV);
  assert.deepEqual(raw.weights, expected.weights);
  assert.deepEqual(raw.controlPoints, expected.controlPoints);

  // Mutating the original does not affect a fresh clone.
  const second = cloneSurface(raw, 'surf-2');
  raw.knotsU[3] = 7;
  raw.knotsV[2] = 8;
  raw.weights[0][1] = 3;
  raw.controlPoints[4][0][0] = 888;
  assert.equal(second.id, 'surf-2');
  assert.deepEqual(second.knotsU, expected.knotsU);
  assert.deepEqual(second.knotsV, expected.knotsV);
  assert.deepEqual(second.weights, expected.weights);
  assert.deepEqual(second.controlPoints, expected.controlPoints);
});

test('reevaluate WeakMap feature/sketch memo reuses unchanged features and invalidates on parameter edits', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { w: 40, h: 20, r: 5, unused: 1 },
    features: [
      { id: 'sk_base', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'w' }, 30] },
      { id: 'ex_base', kind: 'extrude', sketch: 'sk_base', height: { parameter: 'h' } },
      { id: 'sk_boss', kind: 'sketch', profile: 'circle', center: [10, 15], radius: { parameter: 'r' } },
      { id: 'ex_boss', kind: 'extrude', sketch: 'sk_boss', height: 10 },
    ],
  };

  const snap1 = evaluateCadPart(doc);
  assert.deepEqual(snap1.recomputation.evaluated, ['ex_base', 'ex_boss']);
  assert.deepEqual(snap1.recomputation.reused, []);
  const volBase1 = massPropertiesOf(outputOf(snap1, 'ex_base')).volume;
  const volBoss1 = massPropertiesOf(outputOf(snap1, 'ex_boss')).volume;

  // Unused parameter change: every feature is reused from memo.
  const snapUnused = reevaluate(snap1, { parameters: { unused: 99 } });
  assert.deepEqual(snapUnused.recomputation.evaluated, []);
  assert.deepEqual(snapUnused.recomputation.reused, ['ex_base', 'ex_boss']);
  assert.equal(massPropertiesOf(outputOf(snapUnused, 'ex_base')).volume, volBase1);
  assert.equal(massPropertiesOf(outputOf(snapUnused, 'ex_boss')).volume, volBoss1);

  // Sketch parameter change (r) invalidates sk_boss & ex_boss, keeps ex_base reused.
  const snapRadius = reevaluate(snapUnused, { parameters: { r: 8 } });
  assert.deepEqual(snapRadius.recomputation.evaluated, ['ex_boss']);
  assert.deepEqual(snapRadius.recomputation.reused, ['ex_base']);
  assert.equal(massPropertiesOf(outputOf(snapRadius, 'ex_base')).volume, volBase1);
  assert.ok(Math.abs(massPropertiesOf(outputOf(snapRadius, 'ex_boss')).volume - Math.PI * 64 * 10) < 1e-4);

  // Feature parameter change (h) invalidates ex_base, keeps ex_boss reused.
  const snapHeight = reevaluate(snapRadius, { parameters: { h: 25 } });
  assert.deepEqual(snapHeight.recomputation.evaluated, ['ex_base']);
  assert.deepEqual(snapHeight.recomputation.reused, ['ex_boss']);
  assert.ok(Math.abs(massPropertiesOf(outputOf(snapHeight, 'ex_base')).volume - 40 * 30 * 25) < 1e-6);

  // Invalid sketch parameter value is never masked by cached sketch memo.
  assert.throws(() => reevaluate(snap1, { parameters: { r: -2 } }), /positive/);

  // Removing a referenced parameter via document reevaluation still refuses.
  assert.throws(() => reevaluate(snap1, { document: { ...snap1.document, parameters: { w: 40, h: 20, unused: 1 } } }), /unknown parameter r/);
});

test('resolvedDefinition strips id, resolves parameters, and preserves structure', () => {
  const res = resolvedDefinition(
    { id: 'f1', kind: 'extrude', height: { parameter: 'h' }, list: [{ parameter: 'w' }, 7, { id: 'nested', x: 1 }] },
    { h: 15, w: 30 },
  );
  assert.deepEqual(res, { kind: 'extrude', height: 15, list: [30, 7, { x: 1 }] });
});

test('copyCadData, copyPoint3, copyNumberArray, copyPointGrid2D, and ownSnapshot preserve -0, __proto__ own property, and full isolation', async () => {
  const { copyCadData, copyPoint3, copyNumberArray, copyPointGrid2D } = await import('../dist/data-copy.js');
  const { ownSnapshot } = await import('../dist/core/own-data.js');

  // 1. Preserve IEEE-754 -0 across specialized fast paths.
  const pt = [-0, 1.5, -0];
  const ptCopy = copyPoint3(pt);
  assert.ok(Object.is(ptCopy[0], -0));
  assert.ok(Object.is(ptCopy[2], -0));
  ptCopy[0] = 42;
  assert.ok(Object.is(pt[0], -0));

  const nums = [0, -0, 3.25, -0];
  const numsCopy = copyNumberArray(nums);
  assert.ok(Object.is(numsCopy[0], 0));
  assert.ok(Object.is(numsCopy[1], -0));
  assert.ok(Object.is(numsCopy[3], -0));
  numsCopy[1] = 99;
  assert.ok(Object.is(nums[1], -0));

  const grid = [
    [[-0, 2, 3], [4, -0, 6]],
    [[7, 8, -0], [-0, -0, 12]],
  ];
  const gridCopy = copyPointGrid2D(grid);
  assert.ok(Object.is(gridCopy[0][0][0], -0));
  assert.ok(Object.is(gridCopy[0][1][1], -0));
  assert.ok(Object.is(gridCopy[1][0][2], -0));
  assert.ok(Object.is(gridCopy[1][1][0], -0));
  gridCopy[0][0][0] = 100;
  assert.ok(Object.is(grid[0][0][0], -0));

  // 2. copyCadData fast paths: 2-tuple, 3-tuple, flat numeric array, nested mixed array, and __proto__ own data key.
  const payload = Object.defineProperty(
    {
      uv: [-0, 0.75],
      xyz: [1, -0, 3],
      knots: [0, 0, -0, 1, 1],
      mixed: [1, 'two', { nested: [-0, 5] }],
      empty: [],
    },
    '__proto__',
    { value: { safe: -0 }, enumerable: true, configurable: true, writable: true },
  );
  const cloned = copyCadData(payload);
  assert.equal(Object.getPrototypeOf(cloned), Object.prototype);
  assert.equal(Object.hasOwn(cloned, '__proto__'), true);
  assert.equal(({}).safe, undefined, 'must never pollute Object.prototype');
  const ownProtoDesc = Object.getOwnPropertyDescriptor(cloned, '__proto__');
  assert.ok(ownProtoDesc && Object.is(ownProtoDesc.value.safe, -0));
  assert.ok(Object.is(cloned.uv[0], -0));
  assert.ok(Object.is(cloned.xyz[1], -0));
  assert.ok(Object.is(cloned.knots[2], -0));
  assert.ok(Object.is(cloned.mixed[2].nested[0], -0));

  // Mutating cloned branches leaves payload untouched.
  cloned.uv[0] = 9;
  cloned.xyz[2] = -9;
  cloned.knots[0] = 5;
  cloned.mixed[2].nested[1] = 88;
  assert.ok(Object.is(payload.uv[0], -0));
  assert.equal(payload.xyz[2], 3);
  assert.equal(payload.knots[0], 0);
  assert.equal(payload.mixed[2].nested[1], 5);

  // 3. ownSnapshot fast descriptor loop preserves -0 and __proto__ own field while refusing getters, symbols, non-finite, and cycles.
  const spec = {
    input: 'INPUT',
    owned: 'OWNED',
    budget: 'BUDGET',
    fail(code, detail) { throw new Error(`${code}:${detail}`); },
    wrap(code, detail, cause) { throw new Error(`${code}:${detail}:${String(cause)}`); },
    isRefusal(e) { return e instanceof Error && /^(INPUT|OWNED|BUDGET):/.test(e.message); },
  };
  const snap = ownSnapshot(payload, false, spec);
  assert.equal(Object.getPrototypeOf(snap), Object.prototype);
  assert.equal(Object.hasOwn(snap, '__proto__'), true);
  assert.ok(Object.is(snap.xyz[1], -0));

  const withGetter = {};
  Object.defineProperty(withGetter, 'x', { enumerable: true, get: () => 1 });
  assert.throws(() => ownSnapshot(withGetter, false, spec), /INPUT:/);

  const withSymbol = { [Symbol('secret')]: 1 };
  assert.throws(() => ownSnapshot(withSymbol, false, spec), /INPUT:/);

  assert.throws(() => ownSnapshot({ bad: Number.NaN }, false, spec), /INPUT:/);
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.throws(() => ownSnapshot(cyclic, false, spec), /INPUT:/);
});
