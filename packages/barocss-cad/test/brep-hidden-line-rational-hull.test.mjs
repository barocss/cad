import test from 'node:test';
import assert from 'node:assert/strict';
import { projectBrepHiddenLines, evaluateCurve, validateCurve } from '../dist/index.js';
import { insertCurveKnotCoefficientsTrusted } from '../dist/nurbs/curves/curve-knot-insertion.js';
import { extractPositiveBezierCoefficients, splitPositiveBezierPoles } from '../dist/nurbs/curves/positive-rational-bezier.js';
const TOP = { toward: [0, 0, 1], up: [0, 1, 0] };
const poles = [[0, 0, 0], [.5, .01, 0], [1, 0, 0]];
const curve = (id, weights = [1e-6, 1, 1e6]) => ({ kind: 'curve', id, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: structuredClone(poles), weights });
const binomial = (p, i) => { let n = 1; for (let j = 1; j <= i; j++) n = n * (p - j + 1) / j; return n; };
// Independent original-weight Bernstein D0; no nominal parabola or gauge replacement.
function bernstein(c, t) {
  const terms = c.weights.map((w, i) => w * binomial(c.degree, i) * t ** i * (1 - t) ** (c.degree - i)), denominator = terms.reduce((a, b) => a + b, 0);
  assert.ok(denominator > 0);
  return [0, 1, 2].map(k => terms.reduce((s, w, i) => s + w * c.controlPoints[i][k], 0) / denominator);
}
function distance(q, a, b) {
  const d = b.map((x, i) => x - a[i]), L = d.reduce((s, x) => s + x * x, 0);
  const t = L ? Math.max(0, Math.min(1, q.reduce((s, x, i) => s + (x - a[i]) * d[i], 0) / L)) : 0;
  return Math.hypot(...q.map((x, i) => x - a[i] - t * d[i]));
}
function result(c, interval, tolerance) {
  const trace = { name: c.id, curve: c, ...(interval ? { interval } : {}), ...(tolerance === undefined ? {} : { chordTolerance: tolerance }) };
  const projection = projectBrepHiddenLines([], TOP, { segmentsPerQuarter: 12, curves: [trace] });
  assert.equal(projection.edges.length, 1);
  const edge = projection.edges[0]; assert.equal(edge.name, c.id);
  const points = edge.pieces.flatMap(p => {
    assert.equal(p.visible, true); assert.notEqual(p.ink, false);
    assert.ok(p.curve.kind === 'line' || p.curve.kind === 'polyline');
    return p.curve.kind === 'line' ? [p.curve.a, p.curve.b] : p.curve.points;
  });
  assert.ok(points.length >= 2 && points.length <= 16384);
  assert.ok(points.flat().every(Number.isFinite));
  return { projection, edge, points };
}
function witnessDistance(point, points) { return Math.min(...points.slice(1).map((b, i) => distance(point.slice(0, 2), points[i], b))); }
function defaultTolerance(c) {
  return Math.max(1e-7, Math.hypot(...[0, 1, 2].map(k => Math.max(...c.controlPoints.map(p => p[k])) - Math.min(...c.controlPoints.map(p => p[k])))) / 10000);
}
function checkWitnesses(c, ts, interval, reference = t => bernstein(c, t)) {
  validateCurve(c); const before = JSON.stringify(c), r = result(c, interval), tolerance = defaultTolerance(c);
  const limits = interval ? [...interval].sort((a, b) => a - b) : [0, 1];
  for (const t of ts.filter(t => t >= limits[0] && t <= limits[1])) {
    const expected = reference(t), native = evaluateCurve(c, t);
    assert.ok(Math.hypot(...native.map((x, i) => x - expected[i])) <= 1024 * Number.EPSILON * Math.max(1, ...expected.map(Math.abs)));
    assert.ok(witnessDistance(expected, r.points) <= tolerance, `Original source at ${t} must be represented within the declared display estimate.`);
  }
  for (const [i, t] of limits.entries()) assert.deepEqual(r.edge.ends[i], evaluateCurve(c, t));
  assert.equal(JSON.stringify(c), before);
  return r;
}

test('compressed original weights retain the interior feature without an injected sampling parameter', () => {
  const c = curve('compressed'), t = 1 / (1 + 1e6), witness = bernstein(c, t);
  assert.ok(Math.abs(witness[1] - .005) < 1e-17);
  const r = checkWitnesses(c, [0, t, 1 / 32, 1 / 8, .5, 1]);
  assert.ok(Math.max(...r.points.map(p => p[1])) > .0049, 'The accepted output cannot remain the old near-line.');
  const ordinary = checkWitnesses(curve('ordinary', [1, 1, 1]), Array.from({ length: 65 }, (_, i) => i / 64));
  assert.ok(Math.max(...ordinary.points.map(p => p[1])) >= .005 - 1e-15);
});

test('endpoint weight reflection and native clipping retain their original source geometry', () => {
  const c = curve('reflected', [1e6, 1, 1e-6]);
  checkWitnesses(c, [0, .5, 1 - 1 / (1 + 1e6), 1]);
  const forward = curve('clipped');
  const ts = [0, 1 / (1 + 1e6), 1 / 32, 1 / 16, 1 / 8];
  checkWitnesses(forward, ts, [0, 1 / 8]);
  assert.deepEqual(result(forward, [0, 1 / 8]).projection, result(forward, [1 / 8, 0]).projection);
  checkWitnesses(forward, [.25, .375, .5, .625, .75], [.25, .75]);
});

test('native degrees1 through5 keep positive rational hull coverage and source endpoints', () => {
  for (let degree = 1; degree <= 5; degree++) {
    const controlPoints = Array.from({ length: degree + 1 }, (_, i) => [i / degree, i === 0 || i === degree ? 0 : .01 * Math.sin(Math.PI * i / degree), 0]);
    const weights = Array.from({ length: degree + 1 }, (_, i) => 10 ** (-6 + 12 * i / degree));
    const c = { kind: 'curve', id: 'degree_' + degree, degree, controlPoints, weights, knots: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)] };
    const ratio = (weights.at(-1) / weights[0]) ** (1 / degree);
    const ts = Array.from({ length: 65 }, (_, i) => { const s = i / 64; return s / (ratio + (1 - ratio) * s); });
    checkWitnesses(c, ts);
  }
});

test('multiple native knot spans and clipped guarded boundaries preserve both original Bezier pieces', () => {
  const c = { kind: 'curve', id: 'two_spans', degree: 3, knots: [0, 0, 0, 0, .5, .5, .5, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [.15, .02, 0], [.35, .02, 0], [.5, 0, 0], [.65, -.02, 0], [.85, -.02, 0], [1, 0, 0]], weights: [1e-6, .01, 10, 1e6, 10, .01, 1e-6] };
  const reference = t => { const second = t > .5, local = second ? (t - .5) * 2 : t * 2, offset = second ? 3 : 0; return bernstein({ ...c, controlPoints: c.controlPoints.slice(offset, offset + 4), weights: c.weights.slice(offset, offset + 4) }, local); };
  const ts = [...Array.from({ length: 65 }, (_, i) => i / 64), 1e-6, .5, 1 - 1e-6];
  checkWitnesses(c, ts, undefined, reference);
  checkWitnesses(c, ts, [.125, .875], reference);
});

test('a degenerate endpoint chord preserves the interior excursion and fixed caps refuse atomically', () => {
  const loop = { ...curve('zero_chord', [1, 1, 1]), controlPoints: [[0, 0, 0], [.01, .01, 0], [0, 0, 0]] };
  const r = checkWitnesses(loop, [0, .25, .5, .75, 1]);
  assert.ok(Math.max(...r.points.map(p => p[0])) >= .005 - 1e-15);
  const c = curve('unresolved', [1, 1, 1]), before = JSON.stringify(c);
  assert.throws(() => result(c, undefined, 1e-30), /adaptive sampling (depth exhausted|point budget exhausted|arithmetic|split)/);
  assert.equal(JSON.stringify(c), before);
});

test('the shared coefficient primitive retains identity extraction and positive degree-local subdivisions', () => {
  const finite = value => { assert.ok(Number.isFinite(value)); return value; };
  const arithmetic = { finite, product: (a, b) => finite(a * b), ratio: (a, b) => finite(a / b),
    check: (condition, _category, detail) => assert.ok(condition, detail), copyPoint: p => [...p], validateGenerated: (w, p) => assert.ok(w > 0 && p.every(Number.isFinite)), partitionTolerance: 64 * Number.EPSILON };
  for (let degree = 1; degree <= 5; degree++) {
    const c = { kind: 'curve', id: 'coeff_' + degree, degree, knots: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)],
      controlPoints: Array.from({ length: degree + 1 }, (_, i) => [i / degree, i % 2 ? .02 : 0, 0]), weights: Array.from({ length: degree + 1 }, (_, i) => 1 + i) };
    validateCurve(c); const extracted = extractPositiveBezierCoefficients(c, degree, 0, arithmetic);
    assert.deepEqual(extracted.controlPoints, c.controlPoints); assert.deepEqual(extracted.weights, c.weights);
    const split = splitPositiveBezierPoles(extracted.controlOrigins.map(p => p.homogeneous), .3);
    assert.equal(split.blends, degree * (degree + 1) / 2); assert.equal(split.lower.length, degree + 1); assert.equal(split.upper.length, degree + 1);
    assert.equal(split.lower.at(-1), split.upper[0], 'One actual shared homogeneous endpoint.');
    const refined = insertCurveKnotCoefficientsTrusted(c, .3, degree).candidate;
    const cartesian = row => row.map(h => h.slice(0, 3).map(x => x / h[3]));
    assert.deepEqual(split.lower.map(h => h[3]), refined.weights.slice(0, degree + 1));
    assert.deepEqual(split.upper.map(h => h[3]), refined.weights.slice(degree));
    assert.deepEqual(cartesian(split.lower), refined.controlPoints.slice(0, degree + 1));
    assert.deepEqual(cartesian(split.upper), refined.controlPoints.slice(degree));
    for (const row of [...split.lower, ...split.upper]) assert.ok(row.every(Number.isFinite) && row[3] > 0);
    const point = split.lower.at(-1).slice(0, 3).map(x => x / split.lower.at(-1)[3]);
    assert.ok(Math.hypot(...point.map((x, i) => x - bernstein(c, .3)[i])) < 1e-14);
  }
});
