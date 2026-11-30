import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { ExtrudedProfileLimits } from '../features/extruded-profile-solid.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point } from '../types.js';

export type Refuse = (code: 'CAPABILITY' | 'GEOMETRY' | 'PARAMETER', message: string) => never;

export function pathTolerance(path: Curve, refuse: Refuse): number {
  const extent = geometryScaleMM(path.controlPoints);
  if (extent > CadNumericPolicy.coordinateAbs) return refuse('PARAMETER', 'Exact sweep path coordinates must be within ±10000 mm.');
  return linearToleranceMM(extent);
}

/** Recover the circular carrier of one or two validated quadratic spans. */
export function circularPath(path: Curve, refuse: Refuse) {
  const unsupported = () => refuse('CAPABILITY', 'Exact sweep needs one open circular arc from 30° to 120°.');
  const count = path.controlPoints.length;
  if (path.degree !== 2 || (count !== 3 && count !== 5)) return unsupported();
  const [w0, w1, w2] = path.weights;
  if (w0 !== w2 || (count === 5 && (path.knots[3] !== path.knots[4] || w0 !== path.weights[4]))) return unsupported();
  const tolerance = pathTolerance(path, refuse);
  if (count === 5) return joinedCircularSpans(path, tolerance) ?? unsupported();
  const [start, middle, end] = path.controlPoints;
  return circularSpan(start, middle, end, w1 / w0, tolerance) ?? unsupported();
}

export function circularSpan(start: Point, middle: Point, end: Point, weight: number, tolerance: number) {
  const halfChord = scale(sub(end, start), 0.5), a = len(halfChord);
  if (a <= tolerance) return;
  const chordDirection = scale(halfChord, 1 / a);
  const fromMidpoint = sub(sub(middle, start), halfChord);
  const alongChord = dot(fromMidpoint, chordDirection);
  const perpendicular = sub(fromMidpoint, scale(chordDirection, alongChord)), h = len(perpendicular);
  if (h <= tolerance) return;
  const minHeight = a * Math.tan(Math.PI / 12);
  const maxHeight = a * Math.sqrt(3);
  // Bound the displacement over the whole span when projecting the pole and correcting the weight.
  // The middle Bernstein coefficient is at most 1/2 and the denominator is at least the minimum weight.
  const deviation = (height: number) => {
    const poleDistance = Math.hypot(a, height), canonicalWeight = a / poleDistance;
    const diameter = Math.max(2 * a, poleDistance);
    const poleCorrection = Math.hypot(alongChord, h - height);
    return poleCorrection + 0.5 * Math.abs(weight - canonicalWeight) * diameter / Math.min(1, weight, canonicalWeight);
  };
  // Keep a rounded quarter arc that previously fitted 90° in one output span.
  const circularHeight = h > a && deviation(a) <= tolerance ? a : Math.max(minHeight, Math.min(maxHeight, h));
  if (deviation(circularHeight) > tolerance) return;

  const heightDirection = scale(perpendicular, 1 / h);
  const toCentre = sub(halfChord, scale(heightDirection, a * (a / circularHeight)));
  const tangent = unit(add(halfChord, scale(heightDirection, circularHeight)));
  const angle = circularHeight === maxHeight ? 2 * Math.PI / 3 : 2 * Math.atan2(circularHeight, a);
  return { start, toCentre, tangent, radius: len(toCentre), angle, tolerance };
}

/** Certify the ordered rational quadrants of a full circle without fitting or sampling the curve. */
export function closedCircularPath(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: poles, weights, knots } = path;
  if (degree !== 2 || poles.length !== 9) return;
  const unsupported = () => refuse('CAPABILITY', 'Exact closed-circle sweep needs one full circular path with four rational quarter spans.');
  const [first, second, third, fourth, last] = [knots[2], knots[3], knots[5], knots[7], knots[9]];
  if (knots[0] !== first || knots[4] !== second || knots[6] !== third || knots[8] !== fourth || knots[11] !== last
    || !(first < second && second < third && third < fourth && fourth < last)
    || weights.some((weight, index) => index % 2 === 0 && weight !== weights[0])) return unsupported();
  const tolerance = pathTolerance(path, refuse), [start] = poles;
  const relative = poles.map(pole => sub(pole, start));
  // A Sketch-derived Direct curve writes nine decimal places, including the final sin(2π) pole.
  const closureTolerance = Math.min(tolerance, 2e-9 + 128 * Number.EPSILON * Math.max(1, geometryScaleMM(poles)));
  const open = () => refuse('GEOMETRY', 'The exact closed-circle sweep path must close with a common forward tangent.');
  if (len(relative[8]) > closureTolerance) return open();

  // The first and third quadrant vertices are opposite on the diameter. Work relative to the first pole.
  const toCentre = scale(relative[4], 0.5), radial = scale(toCentre, -1), radius = len(radial);
  if (!(radius > tolerance)) return unsupported();
  const e0 = scale(radial, 1 / radius), side = sub(relative[2], toCentre);
  const transverse = sub(side, scale(e0, dot(side, e0)));
  if (!(len(transverse) > tolerance)) return unsupported();
  const tangent = unit(transverse), nextRadial = scale(tangent, radius);
  const quadrants = [radial, nextRadial, scale(radial, -1), scale(nextRadial, -1), radial];
  const angularTolerance = 4 * closureTolerance / radius;
  for (let turn = 0; turn < 4; turn++) {
    const i = 2 * turn, a = quadrants[turn], b = quadrants[turn + 1], weight = weights[i + 1] / weights[0];
    if (!(weight > 0 && weight < 1)) return unsupported();
    const poleError = Math.max(len(sub(sub(relative[i], toCentre), a)), len(sub(sub(relative[i + 1], toCentre), add(a, b))),
      len(sub(sub(relative[i + 2], toCentre), b)));
    // A positive rational span moves by at most the largest pole correction. For the weight correction,
    // B1(1−B1) ≤ 1/4, the denominators are ≥ (1+w)/2, and the tangent pole is within R of the chord.
    const weightError = radius * Math.abs(weight - Math.SQRT1_2) / ((1 + weight) * (1 + Math.SQRT1_2));
    if (poleError + weightError > tolerance) return unsupported();
    const departure = unit(sub(relative[i + 1], relative[i])), arrival = unit(sub(relative[i + 2], relative[i + 1]));
    // The canonical arrival is −a/R, also the next canonical departure, including at the closed seam.
    if (len(sub(departure, scale(b, 1 / radius))) > angularTolerance
      || len(add(arrival, scale(a, 1 / radius))) > angularTolerance) return open();
  }
  return { start, tangent, toCentre, radius, tolerance };
}

/** Recover a circle through both path ends and certify both spans on that one carrier. */
export function joinedCircularSpans(path: Curve, tolerance: number) {
  const [start] = path.controlPoints;
  const [, p1, join, p3, end] = path.controlPoints.map(point => sub(point, start));
  const [, w1, , w3] = path.weights.map(weight => weight / path.weights[0]);
  if (dot(sub(join, p1), sub(p3, join)) <= 0) return undefined;
  const origin: Point = [0, 0, 0];
  const halfChord = scale(end, 0.5), a = len(halfChord);
  if (a <= tolerance) return undefined;
  const chordDirection = scale(halfChord, 1 / a);
  const midpoint = (a: Point, b: Point, c: Point, w: number) => scale(add(add(a, c), scale(b, 2 * w)), 0.5 / (1 + w));
  // Use the largest sagitta of the join and two span midpoints to condition the circle recovery.
  let along = 0, height = 0, sagitta = origin;
  for (const point of [join, midpoint(origin, p1, join, w1), midpoint(join, p3, end, w3)]) {
    const fromMid = sub(point, halfChord), x = dot(fromMid, chordDirection);
    const perpendicular = sub(fromMid, scale(chordDirection, x)), y = len(perpendicular);
    if (y > height) { along = x; height = y; sagitta = perpendicular; }
  }
  if (height <= tolerance) return undefined;
  const heightDirection = scale(sagitta, 1 / height), axis = unit(cross(heightDirection, chordDirection));
  const centreHeight = ((along - a) * (along + a) + height * height) / (2 * height);
  const rawAngle = 2 * Math.atan2(a, -centreHeight);

  const fit = (angle: number) => {
    const toCentre = sub(halfChord, scale(heightDirection, a / Math.tan(angle / 2)));
    const radial0 = scale(toCentre, -1), radius = len(radial0), tangent = unit(cross(axis, radial0));
    const relativeJoin = sub(join, toCentre), x = dot(relativeJoin, scale(radial0, 1 / radius)), y = dot(relativeJoin, tangent);
    const joinAngle = Math.atan2(y, x);
    if (!(joinAngle > 0 && joinAngle < angle)) return undefined;
    const radialJoin = scale(add(scale(radial0, x / radius), scale(tangent, y)), radius / Math.hypot(x, y));
    const commonJoin = add(toCentre, radialJoin);
    const joinCorrection = len(sub(join, commonJoin));
    const spanFits = (p0: Point, pole: Point, p2: Point, radialA: Point, radialB: Point, chord: number, turn: number, weight: number) => {
      // For a positive-weight quadratic, the projected radial cross derivative is a positive
      // combination of these three ordered crosses. This rules out a kink that reverses travel.
      const ra = sub(p0, toCentre), rm = sub(pole, toCentre), rb = sub(p2, toCentre);
      if (!(dot(axis, cross(ra, rm)) > 0 && dot(axis, cross(ra, rb)) > 0 && dot(axis, cross(rm, rb)) > 0)) return false;
      const canonicalWeight = Math.cos(turn / 2);
      const canonicalPole = add(toCentre, scale(add(radialA, radialB), 0.5 / (canonicalWeight * canonicalWeight)));
      const poleCorrection = Math.max(joinCorrection, len(sub(pole, canonicalPole)));
      // Rational weights are positive. The pole error is their convex average. B1 is at most 1/2,
      // and the canonical pole's distance to either endpoint is half the chord divided by its weight.
      const diameter = Math.max(chord, 0.5 * chord / canonicalWeight);
      const weightCorrection = 0.5 * Math.abs(weight - canonicalWeight) * diameter / Math.min(1, weight, canonicalWeight);
      return poleCorrection + weightCorrection <= tolerance;
    };
    if (!spanFits(origin, p1, join, radial0, radialJoin, len(commonJoin), joinAngle, w1)
      || !spanFits(join, p3, end, radialJoin, sub(end, toCentre), len(sub(end, commonJoin)), angle - joinAngle, w3)) return undefined;
    return { start, toCentre, tangent, radius, angle, tolerance };
  };
  // Preserve one output span for rounded quarter arcs. Both source spans must pass this fit too.
  return (rawAngle > Math.PI / 2 ? fit(Math.PI / 2) : undefined)
    ?? fit(Math.max(Math.PI / 6, Math.min(2 * Math.PI / 3, rawAngle)));
}

/** Read the two encodings emitted by Studio's Edge as a curve and Make curves. */
export function straightSpan(path: Curve, refuse: Refuse) {
  const unsupported = () => refuse('CAPABILITY', 'Exact straight sweep needs one open straight segment.');
  const { degree, controlPoints, weights } = path;
  if (!((degree === 1 && controlPoints.length === 2) || (degree === 2 && controlPoints.length === 3))
    || !weights.every(w => w === weights[0])) return unsupported();
  const tolerance = pathTolerance(path, refuse);
  const start = controlPoints[0], end = controlPoints[degree];
  const chord = sub(end, start), length = len(chord);
  if (length < ExtrudedProfileLimits.minimumLengthMM) return refuse('PARAMETER', 'Exact straight sweep needs a path at least 0.0001 mm long.');
  if (degree === 2) {
    // The path differs from its chord by 2t(1−t) times the middle pole's displacement.
    // Its maximum deviation over the whole span is half that displacement.
    const midpointError = sub(sub(controlPoints[1], start), scale(chord, 0.5));
    if (len(midpointError) > 2 * tolerance) return unsupported();
  }
  return { start, tangent: scale(chord, 1 / length), length };
}

export function linearSpan(start: Point, middle: Point, end: Point) {
  const chord = sub(end, start);
  return { length: len(chord), tangent: unit(chord), error: 0.5 * len(sub(sub(middle, start), scale(chord, 0.5))) };
}

export function tangentMatches(line: ReturnType<typeof linearSpan>, tangent: Point, handle: Point, extent: number, tolerance: number) {
  const roundoff = 256 * Number.EPSILON * Math.max(1, extent) / Math.min(line.length, len(handle));
  const angleTolerance = Math.min(CadNumericPolicy.relativeComparison, roundoff);
  // Compare the authored and recovered tangents. Place the straight span in the same exact native frame as the bend.
  const directionError = len(sub(line.tangent, tangent));
  return directionError <= angleTolerance && len(sub(line.tangent, unit(handle))) <= angleTolerance
    && line.error + line.length * directionError <= tolerance;
}

export function tangentLineArc(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: poles, weights, knots } = path;
  if (degree !== 2 || poles.length !== 5 || weights[0] !== weights[1] || weights[1] !== weights[2]) return;
  const unsupported = () => refuse('CAPABILITY', 'Exact line-and-arc sweep needs a straight segment followed by one circular arc from 30° to 120°.');
  if (weights[4] !== weights[0] || knots[0] !== knots[2] || knots[3] !== knots[4] || knots[5] !== knots[7]
    || !(knots[2] < knots[3] && knots[4] < knots[5])) return unsupported();
  const [start, middle, join, arcPole, end] = poles;
  const tolerance = pathTolerance(path, refuse);
  const line = linearSpan(start, middle, join);
  if (line.length < ExtrudedProfileLimits.minimumLengthMM)
    return refuse('PARAMETER', 'Exact line-and-arc sweep needs a straight segment at least 0.0001 mm long.');
  if (line.error > tolerance) return unsupported();
  const arc = circularSpan(join, arcPole, end, weights[3] / weights[2], tolerance);
  if (!arc || joinedCircularSpans(path, tolerance)) return unsupported();
  if (!tangentMatches(line, arc.tangent, sub(arcPole, join), geometryScaleMM(poles), tolerance))
    return refuse('GEOMETRY', 'The exact line-and-arc sweep path must meet with a common forward tangent.');
  return { ...arc, length: line.length };
}

/** Reuse the certified line-and-arc rail with exact NURBS parameter reversal. */
export function tangentArcLine(path: Curve, refuse: Refuse) {
  const { degree, controlPoints, weights, knots } = path;
  if (degree !== 2 || controlPoints.length !== 5 || weights[0] === weights[1]
    || weights[2] !== weights[3] || weights[3] !== weights[4]) return;
  const sum = knots[0] + knots[knots.length - 1];
  return tangentLineArc({ ...path, controlPoints: [...controlPoints].reverse(), weights: [...weights].reverse(),
    knots: [...knots].reverse().map(knot => sum - knot) }, refuse);
}

/** Keep the existing producer's diagnostics, but identify the authored rail order. */
export function arcLineRefusal(refuse: Refuse): Refuse {
  return (code, message) => refuse(code, message.replaceAll('line-and-arc', 'arc-and-line')
    .replace('a straight segment followed by one circular arc from 30° to 120°',
      'one circular arc from 30° to 120° followed by one straight segment')
    .replace('Exact sweep needs a path radius larger', 'Exact arc-and-line sweep needs a path radius larger'));
}

export function tangentLineArcLine(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: poles, weights, knots } = path;
  if (degree !== 2 || poles.length !== 7 || (weights[0] !== weights[1] && weights[5] !== weights[6])) return;
  const unsupported = () => refuse('CAPABILITY', 'Exact line-arc-line sweep needs a straight segment, one circular arc from 30° to 120°, and a straight segment.');
  const weight = weights[0];
  if (weights.some((value, i) => i !== 3 && value !== weight) || knots[0] !== knots[2] || knots[3] !== knots[4]
    || knots[5] !== knots[6] || knots[7] !== knots[9] || !(knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7]))
    return unsupported();
  const [start, middle, join, arcPole, arcEnd, tailMiddle, end] = poles;
  const lead = linearSpan(start, middle, join), tail = linearSpan(arcEnd, tailMiddle, end);
  if (Math.min(lead.length, tail.length) < ExtrudedProfileLimits.minimumLengthMM)
    return refuse('PARAMETER', 'Exact line-arc-line sweep needs both straight segments at least 0.0001 mm long.');
  const tolerance = pathTolerance(path, refuse);
  if (lead.error > tolerance || tail.error > tolerance) return unsupported();
  const arc = circularSpan(join, arcPole, arcEnd, weights[3] / weight, tolerance);
  if (!arc) return unsupported();
  const { tangent, toCentre, angle } = arc;
  const inward = unit(sub(toCentre, scale(tangent, dot(toCentre, tangent))));
  const exit = unit(add(scale(tangent, Math.cos(angle)), scale(inward, Math.sin(angle))));
  const extent = geometryScaleMM(poles);
  if (!tangentMatches(lead, tangent, sub(arcPole, join), extent, tolerance)
    || !tangentMatches(tail, exit, sub(arcEnd, arcPole), extent, tolerance))
    return refuse('GEOMETRY', 'The exact line-arc-line sweep path must meet with a common forward tangent at both joins.');
  return { ...arc, length: lead.length, tailLength: tail.length };
}

/** Recover two separate circular carriers with one planar, forward tangent join. */
export function tangentArcPair(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: poles, weights, knots } = path;
  if (degree !== 2 || poles.length !== 5 || weights[0] !== weights[2] || weights[2] !== weights[4]
    || !(weights[1] < weights[0] && weights[3] < weights[0]) || knots[0] !== knots[2] || knots[3] !== knots[4]
    || knots[5] !== knots[7] || !(knots[2] < knots[3] && knots[4] < knots[5])) return;
  const [start, leadPole, join, tailPole, end] = poles, tolerance = pathTolerance(path, refuse);
  const first = circularSpan(start, leadPole, join, weights[1] / weights[0], tolerance);
  const second = circularSpan(join, tailPole, end, weights[3] / weights[0], tolerance);
  if (!first || !second || joinedCircularSpans(path, tolerance)) return;
  const inward = (arc: typeof first) => unit(sub(arc.toCentre, scale(arc.tangent, dot(arc.toCentre, arc.tangent))));
  const n = inward(first), c = Math.cos(first.angle), s = Math.sin(first.angle);
  const forward = add(scale(first.tangent, c), scale(n, s)), turned = add(scale(n, c), scale(first.tangent, -s));
  const secondInward = inward(second);
  const turn: 1 | -1 = dot(turned, secondInward) > 0 ? 1 : -1;
  // Keep a true single carrier on the existing one-arc path, including its total-angle limit.
  if (turn === 1 && Math.abs(first.radius - second.radius) <= tolerance) return;
  const lead = sub(join, leadPole), tail = sub(tailPole, join);
  const roundoff = 256 * Number.EPSILON * Math.max(1, geometryScaleMM(poles), first.radius, second.radius);
  const angular = Math.min(CadNumericPolicy.relativeComparison, roundoff / Math.min(len(lead), len(tail)));
  if ([unit(lead), unit(tail), second.tangent].some(tangent => len(sub(forward, tangent)) > angular))
    return refuse('GEOMETRY', 'The exact two-arc sweep path must meet with a common forward tangent.');
  const inwardError = len(sub(scale(turned, turn), secondInward));
  if (inwardError > angular || 2 * second.radius * (inwardError + len(sub(forward, second.tangent))) > tolerance)
    return refuse('CAPABILITY', 'Exact two-arc sweep needs two coplanar circular arcs.');
  return { first, second, turn };
}

/** Two explicit quarter carriers may change bend plane once, without a general frame law. */
export function perpendicularQuarterPair(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: p, weights: w, knots: k } = path;
  if (degree !== 2 || p.length !== 5 || w.length !== 5 || k.length !== 8 || w[0] !== w[2] || w[2] !== w[4]
    || !(w[1] > 0 && w[1] < w[0] && w[3] > 0 && w[3] < w[0])
    || k[0] !== k[1] || k[1] !== k[2] || k[3] !== k[4] || k[5] !== k[6] || k[6] !== k[7]
    || !(k[2] < k[3] && k[4] < k[5])) return;
  const tolerance = pathTolerance(path, refuse);
  const first = circularSpan(p[0], p[1], p[2], w[1] / w[0], tolerance / 4);
  const second = circularSpan(p[2], p[3], p[4], w[3] / w[0], tolerance / 4);
  if (!first || !second) return;
  const roundoff = 256 * Number.EPSILON * Math.max(1, geometryScaleMM(p), first.radius, second.radius);
  const lead = sub(p[2], p[1]), tail = sub(p[3], p[2]);
  const angular = Math.min(CadNumericPolicy.relativeComparison, roundoff / Math.min(first.radius, second.radius, len(lead), len(tail)));
  if (Math.abs(first.angle - Math.PI / 2) > angular || Math.abs(second.angle - Math.PI / 2) > angular) return;
  const inward = (arc: typeof first) => unit(sub(arc.toCentre, scale(arc.tangent, dot(arc.toCentre, arc.tangent))));
  const n1 = inward(first), n2 = inward(second);
  const forward = add(scale(first.tangent, Math.cos(first.angle)), scale(n1, Math.sin(first.angle)));
  if ([unit(lead), unit(tail), second.tangent].some(tangent => len(sub(forward, tangent)) > angular)
    || Math.abs(dot(unit(cross(first.tangent, n1)), unit(cross(second.tangent, n2)))) > angular) return;
  return { first: { ...first, tolerance }, second: { ...second, tolerance } };
}

/** Reserve only two perpendicular quarter carriers followed by one explicit forward quadratic line. */
export function perpendicularQuarterOutlet(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: p, weights: w, knots: k } = path;
  if (degree !== 2 || p.length !== 7 || w.length !== 7 || k.length !== 10
    || w[0] === w[1] || w[2] === w[3] || w[4] !== w[5] || w[5] !== w[6]
    || k[7] !== k[8] || k[8] !== k[9] || !(k[6] < k[7])) return;
  const prefix: Curve = { ...path, controlPoints: p.slice(0, 5), weights: w.slice(0, 5), knots: [...k.slice(0, 7), k[6]] };
  const pair = perpendicularQuarterPair(prefix, refuse);
  if (!pair) return;
  const tolerance = pathTolerance(path, refuse), line = linearSpan(p[4], p[5], p[6]);
  if (line.length < ExtrudedProfileLimits.minimumLengthMM)
    return refuse('PARAMETER', 'Exact perpendicular arc-arc-line sweep needs an outlet at least 0.0001 mm long.');
  const { second } = pair;
  const inward = unit(sub(second.toCentre, scale(second.tangent, dot(second.toCentre, second.tangent))));
  const terminal = add(scale(second.tangent, Math.cos(second.angle)), scale(inward, Math.sin(second.angle)));
  if (!tangentMatches(line, terminal, sub(p[4], p[3]), geometryScaleMM(p), tolerance))
    return refuse('GEOMETRY', 'Exact perpendicular arc-arc-line sweep needs one straight outlet with the common forward tangent.');
  return { pair, prefix, line, tolerance };
}

/** Reserve one forward quadratic inlet before the existing perpendicular quarter pair. */
export function perpendicularQuarterInlet(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: p, weights: w, knots: k } = path;
  if (degree !== 2 || p.length !== 7 || w.length !== 7 || k.length !== 10
    || w[0] !== w[1] || w[1] !== w[2] || w[2] === w[3] || w[4] === w[5]
    || k[0] !== k[1] || k[1] !== k[2] || !(k[2] < k[3])) return;
  const suffix: Curve = { ...path, controlPoints: p.slice(2), weights: w.slice(2), knots: [k[3], ...k.slice(3)] };
  const pair = perpendicularQuarterPair(suffix, refuse);
  if (!pair) return;
  const tolerance = pathTolerance(path, refuse), line = linearSpan(p[0], p[1], p[2]);
  if (line.length < ExtrudedProfileLimits.minimumLengthMM)
    return refuse('PARAMETER', 'Exact perpendicular line-arc-arc sweep needs an inlet at least 0.0001 mm long.');
  if (!tangentMatches(line, pair.first.tangent, sub(p[3], p[2]), geometryScaleMM(p), tolerance))
    return refuse('GEOMETRY', 'Exact perpendicular line-arc-arc sweep needs one straight inlet with the common forward tangent.');
  return { pair, suffix, line, tolerance };
}

/** Admit only the two existing straight-end encodings around the same perpendicular quarter pair. */
export function perpendicularQuarterEnds(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: p, weights: w, knots: k } = path;
  if (degree !== 2 || p.length !== 9 || w.length !== 9 || k.length !== 12
    || w[0] !== w[1] || w[1] !== w[2] || w[2] === w[3] || w[4] === w[5]
    || w[6] !== w[7] || w[7] !== w[8]) return;
  const inletPath: Curve = { ...path, controlPoints: p.slice(0, 7), weights: w.slice(0, 7), knots: [...k.slice(0, 9), k[8]] };
  const outletPath: Curve = { ...path, controlPoints: p.slice(2), weights: w.slice(2), knots: [k[3], ...k.slice(3)] };
  const inlet = perpendicularQuarterInlet(inletPath, refuse), outlet = perpendicularQuarterOutlet(outletPath, refuse);
  if (!inlet || !outlet) return;
  return { inlet, inletPath, outlet: { rail: outlet, path: outletPath, tolerance: pathTolerance(path, refuse) } };
}

/** Read two coplanar circular spans with one forward tangent quadratic straight span between them. */
export function tangentArcLineArc(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: poles, weights, knots } = path;
  if (degree !== 2 || poles.length !== 7 || weights[0] === weights[1] || weights[5] === weights[6]
    || weights[2] !== weights[3] || weights[3] !== weights[4]) return;
  const unsupported = () => refuse('CAPABILITY',
    'Exact arc-line-arc sweep needs two coplanar circular arcs separated by one straight segment.');
  const weight = weights[0];
  if (weights.some((value, index) => index !== 1 && index !== 5 && value !== weight)
    || knots[0] !== knots[2] || knots[3] !== knots[4] || knots[5] !== knots[6] || knots[7] !== knots[9]
    || !(knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7])) return unsupported();
  const [start, firstPole, firstEnd, middle, secondStart, secondPole, end] = poles;
  const tolerance = pathTolerance(path, refuse), line = linearSpan(firstEnd, middle, secondStart);
  if (line.length < ExtrudedProfileLimits.minimumLengthMM)
    return refuse('PARAMETER', 'Exact arc-line-arc sweep needs a straight segment at least 0.0001 mm long.');
  if (line.error > tolerance) return unsupported();
  const first = circularSpan(start, firstPole, firstEnd, weights[1] / weight, tolerance);
  const second = circularSpan(secondStart, secondPole, end, weights[5] / weight, tolerance);
  if (!first || !second) return unsupported();
  const inward = (arc: typeof first) => unit(sub(arc.toCentre, scale(arc.tangent, dot(arc.toCentre, arc.tangent))));
  const n = inward(first), c = Math.cos(first.angle), s = Math.sin(first.angle);
  const forward = add(scale(first.tangent, c), scale(n, s)), turned = add(scale(n, c), scale(first.tangent, -s));
  const extent = geometryScaleMM(poles);
  if (!tangentMatches(line, forward, sub(firstEnd, firstPole), extent, tolerance)
    || !tangentMatches(line, second.tangent, sub(secondPole, secondStart), extent, tolerance))
    return refuse('GEOMETRY', 'The exact arc-line-arc sweep path must meet with a common forward tangent at both joins.');
  const roundoff = 256 * Number.EPSILON * Math.max(1, extent, first.radius, second.radius);
  const angular = Math.min(CadNumericPolicy.relativeComparison,
    roundoff / Math.min(line.length, len(sub(firstEnd, firstPole)), len(sub(secondPole, secondStart))));
  const secondInward = inward(second), turn: 1 | -1 = dot(turned, secondInward) > 0 ? 1 : -1;
  const inwardError = len(sub(scale(turned, turn), secondInward));
  if (inwardError > angular || 2 * second.radius * (inwardError + len(sub(forward, second.tangent))) > tolerance)
    return unsupported();
  return { first, second, turn, length: line.length };
}

/** Reserve the explicit leading-line/spaced-arc pattern without changing circular or unmatched nine-pole routes. */
export function tangentLineArcLineArc(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: poles, weights, knots } = path;
  if (degree !== 2 || poles.length !== 9 || weights.length !== 9 || knots.length !== 12
    || weights.some((weight, index) => index !== 3 && index !== 7 && weight !== weights[0])
    || !(weights[3] > 0 && weights[3] < weights[0] && weights[7] > 0 && weights[7] < weights[0])
    || knots[0] !== knots[1] || knots[1] !== knots[2] || knots[3] !== knots[4] || knots[5] !== knots[6]
    || knots[7] !== knots[8] || knots[9] !== knots[10] || knots[10] !== knots[11]
    || !(knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7] && knots[8] < knots[9])) return;
  const unsupported = () => refuse('CAPABILITY', 'Exact line-arc-line-arc sweep needs a straight lead followed by two coplanar circular arcs separated by one straight segment.');
  const tolerance = pathTolerance(path, refuse), lead = linearSpan(poles[0], poles[1], poles[2]);
  if (lead.length < ExtrudedProfileLimits.minimumLengthMM)
    return refuse('PARAMETER', 'Exact line-arc-line-arc sweep needs a leading straight segment at least 0.0001 mm long.');
  if (lead.error > tolerance) return unsupported();
  const railRefuse: Refuse = (code, message) => refuse(code, message.replaceAll('arc-line-arc', 'line-arc-line-arc')
    .replace('both joins', 'all three joins'));
  const spaced = tangentArcLineArc({ ...path, controlPoints: poles.slice(2), weights: weights.slice(2),
    knots: [knots[3], ...knots.slice(3)] }, railRefuse);
  if (!spaced) return unsupported();
  if (!tangentMatches(lead, spaced.first.tangent, sub(poles[3], poles[2]), geometryScaleMM(poles), tolerance))
    return refuse('GEOMETRY', 'The exact line-arc-line-arc sweep path must meet with a common forward tangent at all three joins.');
  return { ...spaced, leadLength: lead.length };
}

/** Keep the five-span diagnostics distinct while reusing the certified shorter producers. */
export function fiveSpanRefusal(refuse: Refuse): Refuse {
  return (code, message) => refuse(code, message.replace(/line-arc-line-arc|arc-line-arc/g, 'line-arc-line-arc-line')
    .replace(/all three joins|both joins/g, 'all four joins'));
}

/** Recognize only the explicit quadratic lead/bend/spacer/opposite-bend/outlet family. */
export function tangentLineArcLineArcLine(path: Curve, refuse: Refuse) {
  const { degree, controlPoints: poles, weights, knots } = path;
  if (degree !== 2 || poles.length !== 11 || weights[1] !== weights[0]) return;
  const unsupported = () => refuse('CAPABILITY', 'Exact line-arc-line-arc-line sweep needs a straight lead, two opposite-turn coplanar circular arcs separated by one straight segment, and a straight outlet.');
  if (weights.length !== 11 || knots.length !== 14
    || weights.some((weight, index) => index !== 3 && index !== 7 && weight !== weights[0])
    || !(weights[3] > 0 && weights[3] < weights[0] && weights[7] > 0 && weights[7] < weights[0])
    || knots[9] !== knots[10] || knots[11] !== knots[12] || knots[12] !== knots[13]
    || !(knots[10] < knots[11])) return unsupported();
  const tolerance = pathTolerance(path, refuse), tail = linearSpan(poles[8], poles[9], poles[10]);
  if (tail.length < ExtrudedProfileLimits.minimumLengthMM)
    return refuse('PARAMETER', 'Exact line-arc-line-arc-line sweep needs an outlet straight segment at least 0.0001 mm long.');
  if (tail.error > tolerance) return unsupported();
  const leading = tangentLineArcLineArc({ ...path, controlPoints: poles.slice(0, 9), weights: weights.slice(0, 9),
    knots: [...knots.slice(0, 11), knots[10]] }, fiveSpanRefusal(refuse));
  if (!leading || leading.turn !== -1) return unsupported();
  const { second } = leading;
  const inward = unit(sub(second.toCentre, scale(second.tangent, dot(second.toCentre, second.tangent))));
  const terminal = add(scale(second.tangent, Math.cos(second.angle)), scale(inward, Math.sin(second.angle)));
  if (!tangentMatches(tail, terminal, sub(poles[8], poles[7]), geometryScaleMM(poles), tolerance))
    return refuse('GEOMETRY', 'The exact line-arc-line-arc-line sweep path must meet with a common forward tangent at all four joins.');
  return { ...leading, tailLength: tail.length };
}
