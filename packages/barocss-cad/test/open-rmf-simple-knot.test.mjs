import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, CadPartError, checkBrep, evaluateCadPart, loadCadPart, saveCadPart, surfaceDomain,
  surfaceEvaluator } from '../dist/index.js';
import { add, cross, dot, len, scale, sub, unit } from '../dist/core/vec3.js';

const rail = {
  degree: 3, knots: [2, 2, 2, 2, 5, 11, 11, 11, 11],
  controlPoints: [[0, 0, 0], [10, 0, 0], [25, 3, 0], [48, 8, 5], [70, 14, 13]],
  weights: [1, 3 / 4, 1, 5 / 4, 1],
};
const sides = ['diameter', 'lower', 'upper'];
const dCenter = 4 / (3 * Math.PI);
const initialX = [0, 1, 0];

function document(path, radius = 1) {
  const section = { id: 's', kind: 'sketch', profile: 'loop',
    plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: initialX },
    segments: [
      { kind: 'line', start: [0, radius] },
      { kind: 'arc', start: [0, -radius], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' },
    ], sideTags: { outer: sides } };
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [section,
    { id: 'w', kind: 'sweep-curve', mode: 'exact', sketch: 's', path },
  ] };
}

// Independent homogeneous de Boor recurrence on the authored spline and its derivative splines.
function deBoor({ points, knots, degree }, t) {
  const last = points.length - 1;
  let span = degree;
  while (span < last && t >= knots[span + 1]) span++;
  const local = points.slice(span - degree, span + 1);
  for (let r = 1; r <= degree; r++) for (let j = degree; j >= r; j--) {
    const i = span - degree + j, alpha = (t - knots[i]) / (knots[i + degree + 1 - r] - knots[i]);
    local[j] = local[j - 1].map((x, k) => (1 - alpha) * x + alpha * local[j][k]);
  }
  return local[degree];
}

function differentiate({ points, knots, degree }) {
  return { degree: degree - 1, knots: knots.slice(1, -1), points: points.slice(1).map((p, i) =>
    p.map((x, axis) => degree * (x - points[i][axis]) / (knots[i + degree + 1] - knots[i + 1]))) };
}

function reference(path) {
  const curve = { knots: path.knots, degree: 3,
    points: path.controlPoints.map((p, i) => [...scale(p, path.weights[i]), path.weights[i]]) };
  const first = differentiate(curve), second = differentiate(first);
  function at(t) {
    const p = deBoor(curve, t), d = deBoor(first, t), e = deBoor(second, t);
    const center = scale(p.slice(0, 3), 1 / p[3]);
    const velocity = scale(sub(d.slice(0, 3), scale(center, d[3])), 1 / p[3]);
    const acceleration = scale(sub(sub(e.slice(0, 3), scale(center, e[3])), scale(velocity, 2 * d[3])), 1 / p[3]);
    const speed = len(velocity), tangent = scale(velocity, 1 / speed);
    const turn = scale(sub(acceleration, scale(tangent, dot(acceleration, tangent))), 1 / speed);
    return { center, speed, tangent, turn };
  }
  return { at, rate: (t, x) => { const { tangent, turn } = at(t); return scale(tangent, -dot(turn, x)); } };
}

function boundary(side, u) {
  if (side === 0) return [0, 1 - 2 * u];
  const a = 1 - u, mixed = Math.SQRT2 * a * u, weight = a * a + mixed + u * u;
  return side === 1 ? [(mixed + u * u) / weight, -(a * a + mixed) / weight]
    : [(a * a + mixed) / weight, (mixed + u * u) / weight];
}

test('the simple interior knot stays in the authored rational spline and the fitted section follows it', t => {
  const authored = document(rail), original = JSON.stringify(authored), snapshot = evaluateCadPart(authored);
  assert.equal(JSON.stringify(authored), original);
  assert.deepEqual(snapshot.document.features[1].path, rail);
  const [{ brep, sweepFit: fit }] = snapshot.outputs, report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.equal(fit.sampleCount, 129);
  const walls = sides.map(tag => brep.faces.find(face => face.name === `w.side[${tag}]`).surface);
  assert.ok(walls.every(wall => surfaceDomain(wall).v.join(',') === '2,11'));
  assert.ok(walls.every(wall => wall.knotsV.filter(knot => knot === 5).length === 4));
  const evaluators = walls.map(surfaceEvaluator), { at, rate } = reference(rail);
  assert.ok(len(sub(at(5).center, [760 / 33, 8 / 3, 25 / 33])) < 1e-12);
  let x = initialX, lengthMM = 0, maxDeviation = 0, joinDeviation = 0;
  for (const [start, end] of [[2, 5], [5, 11]]) {
    const count = 1024, step = (end - start) / count;
    for (let i = 0; i <= count; i++) {
      const p = start + i * step, { center, tangent, speed } = at(p), y = cross(tangent, x);
      lengthMM += speed * step / 3 * (i === 0 || i === count ? 1 : i % 2 ? 4 : 2);
      for (const [side, wall] of evaluators.entries()) {
        const u = ((i * 607) % 997 + 0.5) / 997, [px, py] = boundary(side, u);
        const deviation = len(sub(wall(u, p), add(center, add(scale(x, px - dCenter), scale(y, py)))));
        maxDeviation = Math.max(maxDeviation, deviation);
        if (p === 5) joinDeviation = Math.max(joinDeviation, deviation);
      }
      if (i === count) break;
      const a = rate(p, x), b = rate(p + step / 2, add(x, scale(a, step / 2)));
      const c = rate(p + step / 2, add(x, scale(b, step / 2))), d = rate(p + step, add(x, scale(c, step)));
      x = unit(add(x, scale(add(add(a, d), scale(add(b, c), 2)), step / 6)));
    }
  }
  assert.ok(maxDeviation <= fit.fitTargetMM, JSON.stringify({ maxDeviation, joinDeviation, fit }));
  const volume = brepMassProperties(brep, 1).volume, idealVolume = lengthMM * Math.PI / 2;
  assert.ok(Math.abs(volume - idealVolume) < 0.005, JSON.stringify({ volume, idealVolume }));
  const reopened = loadCadPart(saveCadPart(snapshot));
  assert.deepEqual(reopened.document, snapshot.document);
  assert.deepEqual(reopened.outputs[0].brep, brep);
  assert.deepEqual(reopened.outputs[0].sweepFit, fit);
  t.diagnostic(JSON.stringify({ lengthMM, volume, idealVolume, maxDeviation, joinDeviation, fit }));
});

test('the initial fold check uses curvature from the simple-knot spline', () => {
  const start = reference(rail).at(2), curvature = dot(start.turn, initialX) / start.speed;
  assert.ok(90 * (1 - dCenter) * curvature < 1 && 90 * (1 - dCenter) * curvature * 3 > 1);
  assert.throws(() => evaluateCadPart(document(rail, 90)),
    error => error instanceof CadPartError && /OPEN_SWEEP_CLEARANCE/.test(error.message));
  assert.ok(200 * (1 - dCenter) * curvature > 1);
  assert.throws(() => evaluateCadPart(document(rail, 200)),
    error => error instanceof CadPartError && error.code === 'SWEEP_SELF_INTERSECTS');
});
