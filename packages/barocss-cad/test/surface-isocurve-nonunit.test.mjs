import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileCadModel, curveDomain, evaluateCurveD1, extractSurfaceIsoCurve,
} from '../dist/index.js';

const surface = {
  kind: 'surface', id: 'anisotropic', degreeU: 1, degreeV: 2,
  knotsU: [2, 2, 6, 6], knotsV: [-3, -3, -3, 5, 5, 5],
  controlPoints: [[[0, 0, 0], [0, 4, 2], [0, 8, 0]], [[10, 0, 1], [10, 4, 7], [10, 8, 3]]],
  weights: [[1, 2, 1], [3, 1, 4]],
};

const transpose = grid => grid[0].map((_, i) => grid.map(row => row[i]));
const swapped = {
  ...surface, id: 'swapped', degreeU: surface.degreeV, degreeV: surface.degreeU,
  knotsU: surface.knotsV, knotsV: surface.knotsU,
  controlPoints: transpose(surface.controlPoints), weights: transpose(surface.weights),
};

// Closed-form rational Bernstein surface and derivative in a native parameter.
// No kernel basis, derivative, or source Curve evaluation is used on this side.
function oracle(u, v, varying) {
  const s = (u - 2) / 4, t = (v + 3) / 8;
  const bu = [1 - s, s], bv = [(1 - t) ** 2, 2 * t * (1 - t), t ** 2];
  const du = [-1 / 4, 1 / 4], dv = [-2 * (1 - t) / 8, 2 * (1 - 2 * t) / 8, 2 * t / 8];
  const n = [0, 0, 0], dn = [0, 0, 0];
  let w = 0, dw = 0;
  for (let i = 0; i < 2; i++) for (let j = 0; j < 3; j++) {
    const weight = surface.weights[i][j];
    const b = bu[i] * bv[j] * weight;
    const db = (varying === 'u' ? du[i] * bv[j] : bu[i] * dv[j]) * weight;
    w += b; dw += db;
    for (let k = 0; k < 3; k++) {
      n[k] += b * surface.controlPoints[i][j][k];
      dn[k] += db * surface.controlPoints[i][j][k];
    }
  }
  return { point: n.map(value => value / w), derivative: dn.map((value, i) => (value * w - n[i] * dw) / (w * w)) };
}

function near(actual, expected) {
  assert.ok(Math.hypot(...actual.map((value, i) => value - expected[i])) < 1e-11,
    `expected [${expected}] but got [${actual}]`);
}

for (const spec of [
  { input: surface, fixedAxis: 'u', varyingAxis: 'v', u: 3, originalVarying: 'v', weights: [1.5, 1.75, 1.75], endpoint: null },
  { input: surface, fixedAxis: 'v', varyingAxis: 'u', v: 1, originalVarying: 'u', weights: [1.5, 2.25], endpoint: null },
  { input: swapped, fixedAxis: 'v', varyingAxis: 'u', u: 3, originalVarying: 'v', weights: [1.5, 1.75, 1.75], endpoint: null },
  { input: surface, fixedAxis: 'u', varyingAxis: 'v', u: 6, originalVarying: 'v', weights: [3, 1, 4], endpoint: 'max' },
]) {
  const { input, fixedAxis, varyingAxis, originalVarying, endpoint } = spec;
  const parameter = spec.u ?? spec.v;
  test(`native iso-curve: ${input.id} ${fixedAxis}=${parameter} preserves the signed nonunit parameter and tangent`, () => {
    const before = structuredClone(input);
    const out = extractSurfaceIsoCurve(input, { fixedAxis, parameter, curveId: 'iso_curve' });
    const expectedDomain = originalVarying === 'v' ? [-3, 5] : [2, 6];
    const fixedDomain = originalVarying === 'v' ? [2, 6] : [-3, 5];
    assert.deepEqual(curveDomain(out.curve), expectedDomain);
    assert.deepEqual(out.provenance.fixedDomain, fixedDomain);
    assert.deepEqual(out.provenance.varyingDomain, expectedDomain);
    assert.equal(out.provenance.varyingAxis, varyingAxis);
    assert.equal(out.provenance.endpoint, endpoint);
    assert.equal(out.report.endpointDirectCopy, endpoint !== null);
    assert.equal(out.curve.degree, originalVarying === 'v' ? 2 : 1);
    assert.deepEqual(out.curve.knots, originalVarying === 'v' ? surface.knotsV : surface.knotsU);
    assert.deepEqual(out.curve.weights, spec.weights);
    const parsed = compileCadModel(out.source, { sourceVersion: 0 });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.model.objects, [out.curve]);
    const [lo, hi] = expectedDomain;
    for (let i = 0; i <= 8; i++) {
      const t = lo + (hi - lo) * i / 8;
      const expected = oracle(spec.u ?? t, spec.v ?? t, originalVarying);
      const actual = evaluateCurveD1(parsed.model.objects[0], t);
      near(actual.point, expected.point);
      near(actual.derivative, expected.derivative);
    }
    assert.deepEqual(input, before);
  });
}

test('native iso-curve rejects the wrong domain and nonfinite fixed parameters without editing the original surface', () => {
  const before = structuredClone(surface);
  for (const [fixedAxis, parameter] of [['u', -1], ['v', 6], ['u', NaN]]) {
    assert.throws(() => extractSurfaceIsoCurve(surface, { fixedAxis, parameter, curveId: 'iso_curve' }),
      /Surface iso-Curve: (?:finite parameter inside inclusive original fixed domain|finite numeric data) required/);
    assert.deepEqual(surface, before);
  }
});
