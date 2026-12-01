import test from 'node:test';
import assert from 'node:assert/strict';
import {
  basis,
  curveEvaluator,
  evaluateCurve,
  evaluateSurface,
  surfaceD1Into,
  surfaceEvaluatorInto,
} from '../dist/core/math.js';
import { invertOn, sheetOf } from '../dist/blend/rolling-ball-sheet.js';

function makeCubicSurface(rational, scaled = false) {
  const s = scaled ? 100 : 1;
  const shift = scaled ? -50 : 0;
  const knotsU = [0, 0, 0, 0, 0.3, 0.7, 1, 1, 1, 1].map(k => shift + k * s);
  const knotsV = [0, 0, 0, 0, 0.4, 1, 1, 1, 1].map(k => shift + k * s);
  const controlPoints = [];
  const weights = [];
  for (let i = 0; i < 6; i++) {
    const row = [];
    const wRow = [];
    for (let j = 0; j < 5; j++) {
      row.push([i * 3.1 + Math.sin(j), j * 2.7 - Math.cos(i), Math.sin(i * 0.8) * Math.cos(j * 0.7) * 4]);
      wRow.push(rational ? 0.7 + ((i * 5 + j) % 4) * 0.25 : 1);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }
  return { kind: 'surface', id: 'cubic-test', degreeU: 3, degreeV: 3, knotsU, knotsV, controlPoints, weights };
}

test('core/math: unrolled cubic basis, curveEvaluator, and surfaceEvaluatorInto match exact reference bit-for-bit', () => {
  for (const rational of [false, true]) {
    for (const scaled of [false, true]) {
      const surf = makeCubicSurface(rational, scaled);
      const u0 = surf.knotsU[3], u1 = surf.knotsU[6];
      const v0 = surf.knotsV[3], v1 = surf.knotsV[5];
      const evInto = surfaceEvaluatorInto(surf);
      const out = new Float64Array(3);
      // Traverse forward, backward, and jumping across spans to exercise findSpan hint hits and misses.
      const fracs = [0, 0.05, 0.2999, 0.3, 0.5, 0.7, 0.95, 1, 0.65, 0.12, 0.88, 0.4];
      for (const fu of fracs) {
        const u = u0 + (u1 - u0) * fu;
        for (const fv of fracs) {
          const v = v0 + (v1 - v0) * fv;
          const ref = evaluateSurface(surf, u, v);
          evInto(u, v, out);
          assert.equal(out[0], ref[0], `x mismatch at (${fu}, ${fv}) rational=${rational} scaled=${scaled}`);
          assert.equal(out[1], ref[1], `y mismatch at (${fu}, ${fv}) rational=${rational} scaled=${scaled}`);
          assert.equal(out[2], ref[2], `z mismatch at (${fu}, ${fv}) rational=${rational} scaled=${scaled}`);
        }
      }
    }
  }

  const curve = {
    kind: 'curve',
    id: 'cubic-curve',
    degree: 3,
    knots: [-10, -10, -10, -10, -3, 4, 10, 10, 10, 10],
    controlPoints: [[0, 0, 0], [1, 4, -2], [3, -1, 5], [6, 2, 1], [8, 5, -3], [11, 0, 2]],
    weights: [1, 1.4, 0.8, 1.2, 0.9, 1],
  };
  const ce = curveEvaluator(curve);
  for (const t of [-10, -8.5, -3, -2.99, 0, 4, 9.9, 10, -6.2, 7.1]) {
    assert.deepEqual(ce(t), evaluateCurve(curve, t));
    const b = basis(curve.knots, curve.degree, curve.controlPoints.length, t);
    const sum = b.values.reduce((a, v) => a + v, 0);
    assert.ok(Math.abs(sum - 1) < 1e-14);
  }
});

test('core/math: unrolled cubic surfaceD1Into matches central finite differences and refuses C0 interior knots', () => {
  for (const rational of [false, true]) {
    const surf = makeCubicSurface(rational, true);
    const u0 = surf.knotsU[3], u1 = surf.knotsU[6];
    const v0 = surf.knotsV[3], v1 = surf.knotsV[5];
    const d1 = surfaceD1Into(surf);
    const ev = surfaceEvaluatorInto(surf);
    const out = new Float64Array(9), pA = new Float64Array(3), pB = new Float64Array(3);
    const h = 1e-6 * (u1 - u0);
    for (const [fu, fv] of [[0.15, 0.2], [0.5, 0.65], [0.85, 0.9], [0.22, 0.77]]) {
      const u = u0 + (u1 - u0) * fu, v = v0 + (v1 - v0) * fv;
      assert.equal(d1(u, v, out), true);
      ev(u + h, v, pA); ev(u - h, v, pB);
      for (let k = 0; k < 3; k++) {
        const fd = (pA[k] - pB[k]) / (2 * h);
        assert.ok(Math.abs(out[3 + k] - fd) < 1e-7, `du[${k}] ${out[3 + k]} vs ${fd}`);
      }
      ev(u, v + h, pA); ev(u, v - h, pB);
      for (let k = 0; k < 3; k++) {
        const fd = (pA[k] - pB[k]) / (2 * h);
        assert.ok(Math.abs(out[6 + k] - fd) < 1e-7, `dv[${k}] ${out[6 + k]} vs ${fd}`);
      }
    }
  }
  // C0 interior knot (multiplicity = degree = 3) must return false cleanly.
  const c0Surf = {
    kind: 'surface',
    id: 'c0-cubic',
    degreeU: 3,
    degreeV: 1,
    knotsU: [0, 0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: Array.from({ length: 7 }, (_, i) => [[i, 0, 0], [i, 1, 0]]),
    weights: Array.from({ length: 7 }, () => [1, 1]),
  };
  const d1 = surfaceD1Into(c0Surf);
  assert.equal(d1(0.5, 0.5, new Float64Array(9)), false);
  assert.equal(d1(0.25, 0.5, new Float64Array(9)), true);
});

test('rolling-ball-sheet: cached 25x25 invertOn seed grid converges accurately across repeated unhinted calls', () => {
  const surf = makeCubicSurface(true, false);
  const sheet = sheetOf(surf, 'forward');
  const targets = [
    [0.12, 0.23],
    [0.54, 0.67],
    [0.88, 0.91],
    [0.31, 0.44],
    [0.72, 0.15],
  ];
  for (const [uExpected, vExpected] of targets) {
    const pt = sheet.at(uExpected, vExpected);
    const [uFound, vFound] = invertOn(sheet, pt);
    const ptFound = sheet.at(uFound, vFound);
    const dist = Math.hypot(ptFound[0] - pt[0], ptFound[1] - pt[1], ptFound[2] - pt[2]);
    assert.ok(dist < 1e-11, `invertOn dist=${dist} for (${uExpected}, ${vExpected})`);
  }
});
