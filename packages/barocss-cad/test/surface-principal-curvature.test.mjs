import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSurfaceCurvature, NativeCurvatureDiagnosticCode, NativeCurvatureError,
} from '../dist/index.js';

const coordinates = [0, 0.5, 1];
const weakBend = 2 ** -56;

// Exact quadratic Bernstein net for z = (a*x² + y²)/2, over nonunit U/V domains.
// At x=y=0 the tangent plane is XY and the Hessian eigenvalues are a and 1.
function graph(a, reverse, collapsed = false) {
  const poles = coordinates.map((x, i) => coordinates.map((y, j) =>
    [x, collapsed ? 0 : y, (i === 2 ? a / 2 : 0) + (j === 2 ? 0.5 : 0)]));
  return {
    kind: 'surface', id: 'quadratic', degreeU: 2, degreeV: 2,
    knotsU: [2, 2, 2, 6, 6, 6], knotsV: [-3, -3, -3, 5, 5, 5],
    controlPoints: reverse ? coordinates.map((_, i) => poles.map(row => row[i])) : poles,
    weights: coordinates.map(() => [1, 1, 1]),
  };
}

for (const reverse of [false, true]) {
  for (const [kind, bend] of [['elliptic', weakBend], ['saddle', -weakBend], ['parabolic', 0]]) {
    test(`surface principal curvature preserves the weak ${kind} direction (swapped U/V=${reverse})`, () => {
      const surface = graph(bend, reverse), before = structuredClone(surface);
      const result = evaluateSurfaceCurvature(surface, 2, -3);
      const normalSign = reverse ? -1 : 1;
      const expected = reverse ? [-1, bend === 0 ? 0 : -bend] : [bend, 1];
      assert.deepEqual(result.derivatives.point, [0, 0, 0]);
      assert.deepEqual(result.unitNormal, [0, 0, normalSign]);
      assert.equal(Math.abs(result.meanCurvaturePer - normalSign * (1 + bend) / 2), 0);
      assert.equal(Math.abs(result.gaussianCurvaturePer - bend), 0);
      assert.deepEqual(result.principalCurvaturesPer, expected);
      assert.deepEqual(surface, before);
    });
  }
}

test('surface principal curvature still refuses a singular tangent and an exterior parameter', () => {
  assert.throws(() => evaluateSurfaceCurvature(graph(weakBend, false, true), 2, -3),
    error => error instanceof NativeCurvatureError && error.code === NativeCurvatureDiagnosticCode.REGULARITY);
  assert.throws(() => evaluateSurfaceCurvature(graph(weakBend, false), 1, -3),
    error => error instanceof NativeCurvatureError && error.code === NativeCurvatureDiagnosticCode.DERIVATIVE);
});
