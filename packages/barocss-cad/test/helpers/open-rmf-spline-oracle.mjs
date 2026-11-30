import { surfaceEvaluator } from '../../dist/index.js';
import { evaluateSurfaceD1 } from '../../dist/core/derivatives.js';
import { add, cross, dot, len, scale, sub, unit } from '../../dist/core/vec3.js';

export const sides = ['diameter', 'lower', 'upper'];
export const dCenter = 4 / (3 * Math.PI);
export const initialX = [0, 1, 0];

export function document(path, radius = 1) {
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
function deBoor({ points, knots, degree }, t, before) {
  const last = points.length - 1;
  let span = degree;
  while (span < last && (t > knots[span + 1] || (!before && t === knots[span + 1]))) span++;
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

export function reference(path) {
  const curve = { knots: path.knots, degree: 3,
    points: path.controlPoints.map((p, i) => [...scale(p, path.weights[i]), path.weights[i]]) };
  const first = differentiate(curve), second = differentiate(first);
  function at(t, before = false) {
    const p = deBoor(curve, t, before), d = deBoor(first, t, before), e = deBoor(second, t, before);
    const center = scale(p.slice(0, 3), 1 / p[3]);
    const velocity = scale(sub(d.slice(0, 3), scale(center, d[3])), 1 / p[3]);
    const acceleration = scale(sub(sub(e.slice(0, 3), scale(center, e[3])), scale(velocity, 2 * d[3])), 1 / p[3]);
    const speed = len(velocity), tangent = scale(velocity, 1 / speed);
    const turn = scale(sub(acceleration, scale(tangent, dot(acceleration, tangent))), 1 / speed);
    return { center, velocity, acceleration, speed, tangent, turn };
  }
  return { at, rate: (t, x, before) => { const { tangent, turn } = at(t, before); return scale(tangent, -dot(turn, x)); } };
}

export function boundary(side, u) {
  if (side === 0) return [0, 1 - 2 * u];
  const a = 1 - u, mixed = Math.SQRT2 * a * u, weight = a * a + mixed + u * u;
  return side === 1 ? [(mixed + u * u) / weight, -(a * a + mixed) / weight]
    : [(a * a + mixed) / weight, (mixed + u * u) / weight];
}

// Simpson integration of the original rail and independent RK4 transport of its frame.
export function measureDSection(path, spans, joins) {
  return measureSweepSection(path, spans, joins, (side, u) => {
    const [px, py] = boundary(side, u);
    return [px - dCenter, py];
  });
}

export function measureSweepSection(path, spans, joins, centeredBoundary) {
  const { at, rate } = reference(path);
  const measuredJoins = new Map(joins.map(parameter => [parameter, { deviation: 0, x: initialX }]));
  let x = initialX, lengthMM = 0, maxDeviation = 0;
  for (const { start, end, walls } of spans) {
    const evaluators = walls.map(surfaceEvaluator);
    const count = 1024, step = (end - start) / count;
    for (let i = 0; i <= count; i++) {
      const p = i === count ? end : start + i * step, join = measuredJoins.get(p);
      const { center, tangent, speed } = at(p, !!join && p === end), y = cross(tangent, x);
      if (join) join.x = x;
      lengthMM += speed * step / 3 * (i === 0 || i === count ? 1 : i % 2 ? 4 : 2);
      for (const [side, wall] of evaluators.entries()) {
        const u = ((i * 607) % 997 + 0.5) / 997, [px, py] = centeredBoundary(side, u);
        const deviation = len(sub(wall(u, p), add(center, add(scale(x, px), scale(y, py)))));
        maxDeviation = Math.max(maxDeviation, deviation);
        if (join) join.deviation = Math.max(join.deviation, deviation);
      }
      if (i === count) break;
      const a = rate(p, x), b = rate(p + step / 2, add(x, scale(a, step / 2)));
      const atEnd = i === count - 1;
      const c = rate(p + step / 2, add(x, scale(b, step / 2)));
      const d = rate(atEnd ? end : p + step, add(x, scale(c, step)), atEnd && measuredJoins.has(end));
      x = unit(add(x, scale(add(add(a, d), scale(add(b, c), 2)), step / 6)));
    }
  }
  return { lengthMM, maxDeviation, joins: measuredJoins };
}

export function measureDSectionSplit(path, [leftWalls, rightWalls], knot, x) {
  const { at } = reference(path), left = at(knot, true), right = at(knot);
  let samePoints = true, maxSlopeError = 0, maxNormalAngle = 0, maxSlopeJump = 0;
  for (const [side, wall] of leftWalls.entries()) for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    const a = evaluateSurfaceD1(wall, u, knot), b = evaluateSurfaceD1(rightWalls[side], u, knot);
    samePoints = samePoints && a.point.every((value, axis) => Object.is(value, b.point[axis]));
    const [px, py] = boundary(side, u);
    const offset = add(scale(x, px - dCenter), scale(cross(right.tangent, x), py));
    const expectedSlope = source => scale(source.tangent, source.speed - dot(source.turn, offset));
    maxSlopeError = Math.max(maxSlopeError, len(sub(a.dv, expectedSlope(left))), len(sub(b.dv, expectedSlope(right))));
    maxSlopeJump = Math.max(maxSlopeJump, len(sub(a.dv, b.dv)));
    const cosine = dot(unit(cross(a.du, a.dv)), unit(cross(b.du, b.dv)));
    maxNormalAngle = Math.max(maxNormalAngle, Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI);
  }
  return { samePoints, maxSlopeError, maxSlopeJump, maxNormalAngle };
}
