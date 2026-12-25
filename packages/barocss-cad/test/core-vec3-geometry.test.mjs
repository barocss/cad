import test from 'node:test';
import assert from 'node:assert/strict';
import {
  add3,
  sub3,
  scale3,
  dot3,
  cross3,
  len3,
  dist3,
  lerp3,
  norm3,
  clamp,
  roundTo,
  angleBetweenDeg,
  orthonormalBasis3,
  pointToSegmentDistance3,
  pointToAabbDistanceMM,
  signedPointToAabbDistance,
  aabbDistanceMM,
  signedAabbDistance,
  segmentToAabbDistanceMM,
  rayIntersectAabbMM,
  symmetricEigenvaluesDesc,
} from '../dist/index.js';
import {
  add2,
  addScaled,
  addScaled2,
  aabb3OfPoints,
  cardinalOrthonormalBasis,
  clone3,
  det3,
  dir3,
  div3,
  dotSub,
  expandAabb3,
  isFinitePoint3,
  len2,
  lenSq,
  lerp2,
  lineSeg2,
  mulMat3Vec,
  neg,
  profileLine2,
  reject3,
  scale2,
  solve3,
  solveDenseLinear,
  solveDenseLinearMulti,
  solveFlatLinear,
  sub2,
  subScaled,
  triCross,
  unit2,
  unitCross,
  wrapPi,
} from '../dist/core/vec3.js';
import {
  addToMapSet,
  appendToMapArray,
  binomialCoeff,
  freezeDeep,
  incMapCount,
  indexById,
  indexFieldById,
  isFiniteNum,
  isPlainRecord,
  makeCheckedArithmetic,
  reverseCopy,
} from '../dist/core/kernel-ssot-utils.js';
import { bsplineBasisDersAtSpan, curveEndpoints, curveMidpoint, makeCurve, makeSurface } from '../dist/core/math.js';
import { makeDiagnostic } from '../dist/core/barocss-error.js';

test('core/vec3 canonical 3D vector, basis, angle & rounding primitives', () => {
  assert.deepEqual(add3([1, 2, 3], [4, 5, 6]), [5, 7, 9]);
  assert.deepEqual(sub3([5, 7, 9], [1, 2, 3]), [4, 5, 6]);
  assert.deepEqual(scale3([1, -2, 3], 2), [2, -4, 6]);
  assert.equal(dot3([1, 2, 3], [4, -5, 6]), 12);
  assert.deepEqual(cross3([1, 0, 0], [0, 1, 0]), [0, 0, 1]);
  assert.equal(len3([3, 4, 0]), 5);
  assert.equal(dist3([1, 1, 1], [4, 5, 1]), 5);
  assert.deepEqual(lerp3([0, 0, 0], [10, 20, 30], 0.25), [2.5, 5, 7.5]);
  assert.deepEqual(norm3([0, 0, 0], [0, 1, 0]), [0, 1, 0]);
  assert.equal(clamp(15, 0, 10), 10);
  assert.equal(roundTo(3.14159, 3), 3.142);
  assert.ok(Math.abs(angleBetweenDeg([1, 0, 0], [0, 1, 0]) - 90) < 1e-6);

  const basis = orthonormalBasis3([0.3, 0.4, 0.866]);
  assert.ok(Math.abs(dot3(basis.u, basis.v)) < 1e-9);
  assert.ok(Math.abs(dot3(basis.u, basis.n)) < 1e-9);
  assert.ok(Math.abs(dot3(basis.v, basis.n)) < 1e-9);
  assert.ok(Math.abs(len3(basis.u) - 1) < 1e-9);
});

test('core/vec3 canonical AABB, segment, ray-slab & symmetric Jacobi eigensolver primitives', () => {
  const boxA = { minMM: [0, 0, 0], maxMM: [10, 10, 10] };
  const boxB = { minMM: [13, 0, 0], maxMM: [20, 10, 10] };
  const boxOverlap = { minMM: [8, 0, 0], maxMM: [20, 10, 10] };

  assert.equal(pointToSegmentDistance3([5, 3, 0], [0, 0, 0], [10, 0, 0]), 3);
  assert.equal(pointToAabbDistanceMM([14, 5, 5], boxA), 4);
  assert.equal(signedPointToAabbDistance([2, 5, 5], boxA.minMM, boxA.maxMM), -2);
  assert.equal(aabbDistanceMM(boxA, boxB), 3);
  assert.equal(signedAabbDistance(boxA.minMM, boxA.maxMM, boxOverlap.minMM, boxOverlap.maxMM), -2);
  assert.equal(segmentToAabbDistanceMM([-5, 5, 5], [15, 5, 5], boxA), 0);

  const hit = rayIntersectAabbMM([-5, 5, 5], [1, 0, 0], 20, boxA);
  assert.equal(hit, 5);
  assert.equal(rayIntersectAabbMM([-5, 25, 5], [1, 0, 0], 20, boxA), null);

  // Symmetric 3x3 matrix with known eigenvalues [5, 3, 1]
  const eigs = symmetricEigenvaluesDesc([
    [3, 0, 0],
    [0, 3, 2],
    [0, 2, 3],
  ]);
  assert.ok(Math.abs(eigs[0] - 5) < 1e-6);
  assert.ok(Math.abs(eigs[1] - 3) < 1e-6);
  assert.ok(Math.abs(eigs[2] - 1) < 1e-6);
});

test('core/vec3 linear solvers (solve3, solveDenseLinear, solveDenseLinearMulti, solveFlatLinear) handle exact, singular, and non-finite inputs', () => {
  // Exact 3x3 system: x = 2, y = -1, z = 4
  const A3 = [
    [2, 1, -1],
    [-3, -1, 2],
    [-2, 1, 2],
  ];
  const b3 = [8, -11, -3];
  const x3 = solve3(A3, b3);
  assert.ok(x3 !== null);
  assert.ok(Math.abs(x3[0] - 2) < 1e-12 && Math.abs(x3[1] - 3) < 1e-12 && Math.abs(x3[2] - (-1)) < 1e-12);

  const xd = solveDenseLinear(A3, b3);
  assert.ok(xd !== null);
  assert.ok(Math.abs(xd[0] - 2) < 1e-12 && Math.abs(xd[1] - 3) < 1e-12 && Math.abs(xd[2] - (-1)) < 1e-12);

  const xm = solveDenseLinearMulti(A3, [
    [8, 1],
    [-11, 0],
    [-3, 0],
  ]);
  assert.ok(xm !== null);
  assert.ok(Math.abs(xm[0][0] - 2) < 1e-12 && Math.abs(xm[1][0] - 3) < 1e-12 && Math.abs(xm[2][0] - (-1)) < 1e-12);

  const xf = solveFlatLinear(new Float64Array(A3.flat()), new Float64Array(b3), 3);
  assert.ok(Math.abs(xf[0] - 2) < 1e-12 && Math.abs(xf[1] - 3) < 1e-12 && Math.abs(xf[2] - (-1)) < 1e-12);

  // Singular systems return null
  const singular = [
    [1, 2, 3],
    [2, 4, 6],
    [0, 1, 1],
  ];
  assert.equal(solve3(singular, [1, 2, 3]), null);
  assert.equal(solveDenseLinear(singular, [1, 2, 3]), null);
  assert.equal(solveDenseLinearMulti(singular, [[1], [2], [3]]), null);

  // Non-finite A[1][0] = NaN, A[0][1] = NaN, b[0] = NaN, b[0] = Infinity MUST return null (never silently treat NaN as 0)
  assert.equal(solveDenseLinear([[1, 0], [Number.NaN, 1]], [1, 1]), null);
  assert.equal(solveDenseLinear([[1, Number.NaN], [0, 1]], [1, 1]), null);
  assert.equal(solveDenseLinear([[1, 0], [0, 1]], [Number.NaN, 1]), null);
  assert.equal(solveDenseLinear([[1, 0], [0, 1]], [Number.POSITIVE_INFINITY, 1]), null);
  assert.equal(solveDenseLinear([[1, 0], [0, 1]], [Number.NEGATIVE_INFINITY, 1]), null);

  assert.equal(solveDenseLinearMulti([[1, 0], [Number.NaN, 1]], [[1, 2], [1, 3]]), null);
  assert.equal(solveDenseLinearMulti([[1, Number.NaN], [0, 1]], [[1, 2], [1, 3]]), null);
  assert.equal(solveDenseLinearMulti([[1, 0], [0, 1]], [[Number.NaN, 2], [1, 3]]), null);
  assert.equal(solveDenseLinearMulti([[1, 0], [0, 1]], [[Number.POSITIVE_INFINITY, 2], [1, 3]]), null);

  assert.equal(solve3([[1, 0, 0], [Number.NaN, 1, 0], [0, 0, 1]], [1, 1, 1]), null);
  assert.equal(solve3([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [Number.NaN, 1, 1]), null);
  assert.equal(solve3([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [Number.POSITIVE_INFINITY, 1, 1]), null);

  // solveFlatLinear: zero-multiplier skip avoids 0 * NaN propagation & guards non-finite results
  const flatNoProp = solveFlatLinear(new Float64Array([1, 0, 0, 1]), new Float64Array([Number.NaN, 5]), 2);
  assert.equal(flatNoProp[0], 0);
  assert.equal(flatNoProp[1], 5);

  const flatInf = solveFlatLinear(new Float64Array([1, 0, 0, 1]), new Float64Array([Number.POSITIVE_INFINITY, 3]), 2);
  assert.equal(flatInf[0], 0);
  assert.equal(flatInf[1], 3);

  const flatNanEntry = solveFlatLinear(new Float64Array([1, 0, Number.NaN, 1]), new Float64Array([2, 3]), 2);
  assert.ok(Number.isFinite(flatNanEntry[0]) && Number.isFinite(flatNanEntry[1]));
});

test('Layer-0 SSOT fused vec3 and kernel-ssot-utils helpers', () => {
  assert.deepEqual(addScaled([1, 2, 3], [2, -1, 4], 3), [7, -1, 15]);
  assert.deepEqual(subScaled([7, -1, 15], [2, -1, 4], 3), [1, 2, 3]);
  assert.equal(dotSub([4, 5, 6], [1, 2, 3], [2, 0, -1]), 3);
  assert.deepEqual(neg([1, -2, 3]), [-1, 2, -3]);
  assert.deepEqual(dir3([4, 2, 3], [1, 2, 3]), [1, 0, 0]);
  assert.deepEqual(dir3([1, 1, 1], [1, 1, 1]), [0, 0, 0]);
  assert.deepEqual(triCross([1, 1, 1], [2, 1, 1], [1, 3, 1]), [0, 0, 2]);
  assert.deepEqual(add2([1, 2], [3, 4]), [4, 6]);
  assert.deepEqual(sub2([4, 6], [1, 2]), [3, 4]);
  assert.equal(len2([3, 4]), 5);
  assert.deepEqual(unit2([3, 4]), [0.6, 0.8]);
  assert.ok(Math.abs(wrapPi(3 * Math.PI) - Math.PI) < 1e-12);
  assert.ok(Math.abs(wrapPi(-3 * Math.PI) - Math.PI) < 1e-12);
  const [e1, e2, n] = cardinalOrthonormalBasis([0, 0, -5]);
  assert.deepEqual([e1, e2, n], [[1, 0, 0], [0, -1, 0], [0, 0, -1]]);

  const items = [{ id: 'a', val: 10 }, { id: 'b', val: 20 }];
  const byId = indexById(items);
  assert.equal(byId.get('b')?.val, 20);
  const fieldById = indexFieldById(items, 'val');
  assert.equal(fieldById.get('a'), 10);
  const tree = freezeDeep({ a: [1, { b: 2 }] });
  assert.equal(Object.isFrozen(tree), true);
  assert.equal(Object.isFrozen(tree.a), true);
  assert.equal(Object.isFrozen(tree.a[1]), true);
});

test('Layer-0 SSOT pass-2 vec3, collection, NURBS & diagnostic helpers', () => {
  assert.deepEqual(unitCross([2, 0, 0], [0, 3, 0]), [0, 0, 1]);
  assert.deepEqual(div3([6, -9, 12], 3), [2, -3, 4]);
  assert.equal(isFinitePoint3([1, 2, 3]), true);
  assert.equal(isFinitePoint3([1, Number.NaN, 3]), false);
  assert.equal(det3([1, 0, 0], [0, 2, 0], [0, 0, 3]), 6);
  assert.deepEqual(mulMat3Vec([2, 0, 0, 0, 3, 0, 0, 0, 4], [1, 2, 3]), [2, 6, 12]);
  assert.deepEqual(scale2([3, -4], 2), [6, -8]);
  assert.equal(lenSq([3, 4, 12]), 169);
  assert.deepEqual(reject3([3, 4, 5], [0, 0, 1]), [3, 4, 0]);
  const orig = [1, 2, 3];
  const copy = clone3(orig);
  assert.deepEqual(copy, [1, 2, 3]);
  assert.notEqual(copy, orig);
  assert.deepEqual(addScaled2([1, 2], [3, -1], 2), [7, 0]);
  assert.deepEqual(lerp2([0, 10], [10, 20], 0.25), [2.5, 12.5]);
  assert.deepEqual(lineSeg2([0, 0], [1, 1]), { kind: 'line', a: [0, 0], b: [1, 1] });
  assert.deepEqual(profileLine2([0, 0], [1, 1]), { kind: 'line', start: [0, 0], end: [1, 1] });

  const boxMin = [Infinity, Infinity, Infinity];
  const boxMax = [-Infinity, -Infinity, -Infinity];
  expandAabb3(boxMin, boxMax, [1, -2, 3]);
  expandAabb3(boxMin, boxMax, [-4, 5, 0]);
  assert.deepEqual(boxMin, [-4, -2, 0]);
  assert.deepEqual(boxMax, [1, 5, 3]);
  assert.deepEqual(aabb3OfPoints([[1, -2, 3], [-4, 5, 0]]), { min: [-4, -2, 0], max: [1, 5, 3] });

  assert.deepEqual(reverseCopy([1, 2, 3]), [3, 2, 1]);
  const arrMap = new Map();
  appendToMapArray(arrMap, 'k', 1);
  appendToMapArray(arrMap, 'k', 2);
  assert.deepEqual(arrMap.get('k'), [1, 2]);
  const setMap = new Map();
  addToMapSet(setMap, 'k', 'a');
  addToMapSet(setMap, 'k', 'b');
  assert.deepEqual([...setMap.get('k')], ['a', 'b']);
  const countMap = new Map();
  assert.equal(incMapCount(countMap, 'x'), 1);
  assert.equal(incMapCount(countMap, 'x', 2), 3);
  assert.equal(isFiniteNum(42), true);
  assert.equal(isFiniteNum(Number.POSITIVE_INFINITY), false);
  assert.equal(isPlainRecord({ a: 1 }), true);
  assert.equal(isPlainRecord([1]), false);
  assert.equal(isPlainRecord(null), false);
  assert.equal(binomialCoeff(5, 2), 10);
  assert.equal(Object.is(binomialCoeff(5, 6), 0), true);
  assert.equal(Object.is(binomialCoeff(5, -1), 0), true);

  const arith = makeCheckedArithmetic(msg => { throw new Error(msg); });
  assert.equal(arith.product(3, 4), 12);
  assert.equal(arith.quotient(12, 4), 3);
  assert.throws(() => arith.quotient(1, 0), /nonzero denominator/i);

  const ders = bsplineBasisDersAtSpan(2, 0.5, 2, [0, 0, 0, 1, 1, 1], 1);
  assert.ok(Math.abs(ders[0][0] + ders[0][1] + ders[0][2] - 1) < 1e-12);
  assert.ok(Math.abs(ders[1][0] + ders[1][1] + ders[1][2]) < 1e-12);

  const c = makeCurve('c1', 1, [0, 0, 1, 1], [[0, 0, 0], [10, 0, 0]]);
  assert.deepEqual(c.weights, [1, 1]);
  assert.deepEqual(curveMidpoint(c), [5, 0, 0]);
  assert.deepEqual(curveEndpoints(c), [[0, 0, 0], [10, 0, 0]]);

  const s = makeSurface('s1', 1, 1, [0, 0, 1, 1], [0, 0, 1, 1], [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]]);
  assert.deepEqual(s.weights, [[1, 1], [1, 1]]);

  const diag = makeDiagnostic('TEST_CODE', ['e1'], 'hint', 5, 10, 'mm');
  assert.deepEqual(diag, { diagnosticCode: 'TEST_CODE', entityIds: ['e1'], measured: 5, limit: 10, unit: 'mm', recoveryHint: 'hint' });
});
