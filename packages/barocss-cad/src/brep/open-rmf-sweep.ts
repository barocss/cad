import { maxOf, minOf } from '../core/extent.js';
import { basis, curveDomain, curveEvaluator, makeCurve, makeSurface } from '../core/math.js';
import { add, cross, dist, dot, len, lerp, scale, sub, unit, addScaled, subScaled, dotSub, dir3, unitCross, reject3 } from '../core/vec3.js';
import { sideName, type SideTags } from '../document/side-names.js';
import type { ProfileSegmentInput } from './profile-loop-core.js';
import { insertCurveKnotCoefficientsTrusted } from '../nurbs/curves/curve-knot-insertion.js';
import { CadNumericPolicy, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { BrepError, buildBrep, type BrepBuildInput, type BrepFaceInput, type BrepLoopInput, flipSense, checkBrepStrict, brepOuterLoop } from './brep-core.js';
import { checkClosedSweepJoins, fitClosedSweep, type ClosedSweepFrameLaw, type SweepRailSpan } from './closed-rmf-fit.js';
import { closedSweepSectionLawValid, type ClosedSweepSectionLaw } from './closed-sweep-section-law.js';
import { prepareClosedSweepFixed } from './closed-rmf-fixed.js';
import { prepareClosedSweepCurvatureFrame } from './closed-rmf-frenet.js';
import { prepareClosedSweepGuide } from './closed-rmf-guide.js';
import { closedSquareOpening, fittedOpeningTracks, squareSection } from './fitted-sweep-square-section.js';
import { cubicClearsRadius } from './open-rmf-curvature.js';
import { fittedSweepIsInjective } from './open-rmf-jacobian.js';
import { admitOpenRmfMixedProfile, buildOpenRmfMixedBrep } from './open-rmf-mixed-profile.js';
import { certifyRationalRail } from './open-rmf-rational-proof.js';
import { hasSupportedRationalKnots, rationalRailStart, sampleRationalRail, type OpenRmfStation } from './open-rmf-rational-rail.js';
import { joinFittedSweepSections, splitFittedSweepTrackAtKnots } from './open-rmf-split-solid.js';
import { transportedSweepAxes } from './rmf-sweep-frames.js';
import { brepMassProperties, type MassProperties } from './solid-mass.js';

export interface OpenSweepFitReport {
  /** Largest observed deviation from the refined numerical frame at the same rail parameter, in mm. */
  readonly sampledDeviationMM: number;
  readonly fitTargetMM: number;
  /** Number of nonzero knot spans on each fitted wall. */
  readonly spanCount: number;
  /** Largest observed change of a section bounding corner after doubling the frame resolution, in mm. */
  readonly frameConvergenceMM: number;
  /** Number of distinct parameters checked on all four fitted tracks. */
  readonly sampleCount: number;
  /** Closed-frame data, with the certified transverse bound when a guide fixes the roll. */
  readonly closure?: { readonly correctionRadians: number; readonly railLengthMM: number; readonly guideMinimumTransverseMM?: number; readonly frenetMinimumCurvaturePerMM?: number; readonly binormalMinimumCurvaturePerMM?: number; readonly fixedMinimumTransverse?: number };
}

type Refuse = (code: 'CAPABILITY' | 'GEOMETRY' | 'PARAMETER', message: string) => never;
type Axes = [Point, Point, Point];
type Four<T> = [T, T, T, T];
type Section = Four<Point>;
type Fit = { knots: number[]; tracks: Four<Curve>; report: OpenSweepFitReport };
type FitJoin = { parameters: readonly number[]; splits?: readonly number[]; minimumSmoothMultiplicity?: number; maximumSmoothMultiplicity?: number; fallback?: boolean; extraSpan?: number };
type RailSpan = SweepRailSpan;
type Station = OpenRmfStation;
type FramedStation = Station & { corners: Section };

const four = [0, 1, 2, 3] as const;
const mapFour = <T>(map: (index: typeof four[number]) => T): Four<T> => [map(0), map(1), map(2), map(3)];
const degree = 5;
const lineKnots = [0, 0, 1, 1], quadraticKnots = [0, 0, 0, 1, 1, 1], quadraticWeights = [1, 1, 1];
const fitPoleCounts = [8, 12, 16];
// A two-join fit has three degree-five carriers with shared endpoints. Give each
// carrier up to two extra knots, within the native limit of 16 poles per wall.
const threeCarrierPoleCounts = [16, 19, 22];
const fourCarrierPoleCounts = [21, 25, 29];
// Five entries at the split and four at each simple join require 19 poles.
// With at most two more, the longest clamped carrier still has at most 16.
const fourSpanSplitPoleCounts = [19, 20, 21];
const capChart = (): Section => [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
// Fixed work limits. The fitter also obeys the 16-pole native surface axis limit.
const stationIntervals = 64;

function insertPolynomialKnot(curve: Curve, knot: number): Curve {
  const p = curve.degree, knots = curve.knots, pts = curve.controlPoints;
  let k = p;
  while (k < pts.length - 1 && knots[k + 1] <= knot) k++;
  const next = Array<Point>(pts.length + 1);
  for (let i = 0; i <= k - p; i++) next[i] = pts[i];
  for (let i = k - p + 1; i <= k; i++) {
    const alpha = (knot - knots[i]) / (knots[i + p] - knots[i]);
    next[i] = lerp(pts[i - 1], pts[i], alpha);
  }
  for (let i = k + 1; i <= pts.length; i++) next[i] = pts[i - 1];
  return {
    ...curve,
    knots: [...knots.slice(0, k + 1), knot, ...knots.slice(k + 1)],
    controlPoints: next,
    weights: Array<number>(next.length).fill(1),
  };
}

function bezierSpans(curve: Curve): RailSpan[] {
  const breaks = [...new Set(curve.knots)];
  // Knot insertion only changes the local representation used for the control hulls.
  let chain = curve;
  for (const knot of breaks.slice(1, -1)) {
    const extra = curve.degree - curve.knots.filter(value => value === knot).length;
    if (!extra) continue;
    if (chain.controlPoints.length + extra <= 16) {
      chain = insertCurveKnotCoefficientsTrusted(chain, knot, extra).candidate;
    } else {
      for (let r = 0; r < extra; r++) chain = insertPolynomialKnot(chain, knot);
    }
  }
  return breaks.slice(1).map((end, i) => ({
    start: breaks[i], end, poles: chain.controlPoints.slice(i * curve.degree, (i + 1) * curve.degree + 1),
  }));
}

function bezierAt(poles: readonly Point[], t: number): Point {
  let level = poles.slice();
  while (level.length > 1) {
    const previous = level;
    level = previous.slice(1).map((p, i) => lerp(previous[i], p, t));
  }
  return level[0];
}

function openRail(path: Curve, tolerance: number, refuse: Refuse, allowPlanar = false): { kind: 'polynomial'; spans: RailSpan[] } | { kind: 'rational'; knots: number[] } {
  const unsupported = () => refuse('CAPABILITY', '[OPEN_SWEEP_RAIL] Fitted open sweep needs a nonplanar clamped degree 3–5 NURBS path with at most 20 knot spans, positive weights, and interior knot multiplicity at most its degree.');
  const [start, end] = curveDomain(path);
  const width = end - start, knots = [...new Set(path.knots)];
  const commonWeights = path.weights.every(w => w === path.weights[0]);
  if (path.degree < 3 || path.degree > 5
    || (!commonWeights && !hasSupportedRationalKnots(path, knots)) || knots.length > 21
    || Math.max(Math.abs(start), Math.abs(end)) > CadNumericPolicy.geometryCoordinateAbs
    || !Number.isFinite(width) || knots.slice(1).some((t, i) => (t - knots[i]) / width < 1e-4)) return unsupported();
  const origin = path.controlPoints[0];
  const relative = path.controlPoints.map(p => sub(p, origin));
  const longest = relative.reduce((a, b) => len(a) >= len(b) ? a : b);
  const normals = relative.map(p => cross(longest, p));
  const normal = unit(normals.reduce((a, b) => len(a) >= len(b) ? a : b));
  if (!allowPlanar && !relative.some(p => Math.abs(dot(p, normal)) > 10 * tolerance)) return unsupported();
  if (dist(origin, path.controlPoints[path.controlPoints.length - 1]) <= 10 * tolerance)
    return refuse('GEOMETRY', '[OPEN_SWEEP_RAIL] Fitted open sweep needs distinct rail ends.');
  if (!commonWeights) return { kind: 'rational', knots };
  // A common positive weight is a polynomial gauge. Keep the authored curve intact and check its own D0 below.
  const spans = bezierSpans({ ...path, weights: path.weights.map(() => 1) });
  const p = path.degree;
  for (let i = 1; i < spans.length; i++) {
    const a = spans[i - 1], b = spans[i];
    const left = scale(sub(a.poles[p], a.poles[p - 1]), width / (a.end - a.start));
    const right = scale(sub(b.poles[1], b.poles[0]), width / (b.end - b.start));
    if (dist(left, right) > 1e-8 * Math.max(len(left), len(right), tolerance))
      return refuse('GEOMETRY', '[OPEN_SWEEP_RAIL] Fitted open sweep needs continuous velocity at every rail knot.');
  }
  return { kind: 'polynomial', spans };
}

function derivativePoles(poles: readonly Point[]): Point[] {
  const degree = poles.length - 1;
  return poles.slice(1).map((p, i) => scale(sub(p, poles[i]), degree));
}

function checkInitialFold(velocity: Point, acceleration: Point, corners: readonly Point[], axes: Axes, tolerance: number, refuse: Refuse): void {
  const [x, y, tangent] = axes, speed = len(velocity);
  if (speed <= tolerance) return;
  const curvature = scale(reject3(acceleration, tangent), 1 / (speed * speed));
  const margin = tolerance * len(curvature) + 64 * Number.EPSILON;
  // The sweep Jacobian is positive at the center. It changes sign if an inward corner lies past
  // the first section's curvature center. Continuity carries this fold into the open rail interval.
  if (corners.some(corner => dot(curvature, addScaled(scale(x, corner[0]), y, corner[1])) > 1 + margin))
    return refuse('GEOMETRY', '[SWEEP_SELF_INTERSECTS] The initial section crosses the rail curvature center.');
}

function splitHalf(poles: Point[]): [Point[], Point[]] {
  const left = [poles[0]], right = [poles[poles.length - 1]];
  let level = poles;
  while (level.length > 1) {
    const previous = level;
    level = previous.slice(1).map((p, i) => lerp(previous[i], p, 0.5));
    left.push(level[0]);
    right.push(level[level.length - 1]);
  }
  return [left, right.reverse()];
}

const quarters = (poles: Point[]) => splitHalf(poles).flatMap(splitHalf);
const midpoint = (points: readonly Point[]) => lerp(points[0], points[points.length - 1], 0.5);

function separated(a: readonly Point[], b: readonly Point[], direction: Point, margin: number): boolean {
  const axis = unit(direction), origin = a[0];
  const x = a.map(p => dotSub(p, origin, axis)), y = b.map(p => dotSub(p, origin, axis));
  return maxOf(x) + margin < minOf(y) || maxOf(y) + margin < minOf(x);
}

function rangesBetween<T>(pieces: readonly T[], i: number, j: number, closed: boolean): T[][] {
  const direct = pieces.slice(i, j + 1);
  return closed && i !== j ? [direct, pieces.slice(j).concat(pieces.slice(0, i + 1))] : [direct];
}

function certifyRailClearance(spans: RailSpan[], radius: number, tolerance: number, refuse: Refuse, closed = false): void {
  const quarters_ = spans.flatMap(span => quarters(span.poles));
  let exactCurvature: boolean | undefined;
  const pieces = (closed ? quarters_.flatMap(splitHalf) : quarters_).map(poles => {
    const derivatives = derivativePoles(poles);
    const axis = dir3(poles[poles.length - 1], poles[0]);
    const speed = minOf(derivatives.map(d => dot(d, axis))) - tolerance;
    if (!(speed > 16 * tolerance))
      return refuse('GEOMETRY', '[OPEN_SWEEP_RAIL] The rail must have a bounded, nonzero forward tangent.');
    // These Bernstein hull bounds hold on the whole subspan, not only at stations.
    const acceleration = maxOf(derivativePoles(derivatives).map(len)) + tolerance;
    // Only the single-span cubic rail uses its original poles here. Multi-span knot insertion is rounded.
    if (!(speed ** 2 > (radius + tolerance) * acceleration)
      && !(exactCurvature ??= spans.length === 1 && spans[0].poles.length === 4 && cubicClearsRadius(spans[0].poles, radius + tolerance)))
      return refuse('GEOMETRY', '[OPEN_SWEEP_CLEARANCE] The section cannot clear the rail curvature.');
    return { poles, derivatives, center: midpoint(poles), curvature: acceleration / speed ** 2 };
  });
  for (let i = 0; i < pieces.length; i++) for (let j = i; j < pieces.length; j++) {
    const a = pieces[i], b = pieces[j];
    if (i !== j && separated(a.poles, b.poles, sub(b.center, a.center), 2 * radius + tolerance)) continue;
    // With radius below the curvature bound, every framed point moves forward along the rail tangent.
    // Tangents less than 90° apart preserve projection beyond the earlier section's own normal plane.
    if (rangesBetween(pieces, i, j, closed).some(range => {
      // On a cyclic interval the center moves at least cos(angle) times its length past the
      // first normal plane. A section offset reaches back at most radius times curvature times
      // that length, including across the seam, irrespective of roll.
      const cosine = closed ? (radius + tolerance) * maxOf(range.map(piece => piece.curvature)) + 1e-8 : 1e-8;
      return range.every(piece => piece.derivatives.every(d =>
        range[0].derivatives.every(earlier => dot(d, earlier) > cosine * len(d) * len(earlier))));
    })) continue;
    return refuse('GEOMETRY', '[OPEN_SWEEP_CLEARANCE] The section cannot be separated from another section of the rail.');
  }
}

function sampleRail(path: Curve, spans: RailSpan[], tolerance: number, refuse: Refuse): Station[] {
  const evaluate = curveEvaluator(path);
  const samples: Station[] = [];
  for (const { start, end, poles } of spans) {
    const d = derivativePoles(poles), width = end - start;
    for (let i = samples.length ? 1 : 0; i <= stationIntervals; i++) {
      const t = i / stationIntervals, r = 1 - t, parameter = i === stationIntervals ? end : start + width * t;
      const center = evaluate(parameter);
      const bezierPoint = poles.length === 4
        ? lerp(lerp(lerp(poles[0], poles[1], t), lerp(poles[1], poles[2], t), t),
          lerp(lerp(poles[1], poles[2], t), lerp(poles[2], poles[3], t), t), t)
        : bezierAt(poles, t);
      if (parameter <= (samples[samples.length - 1]?.parameter ?? -Infinity) || dist(center, bezierPoint) > tolerance / 32)
        return refuse('GEOMETRY', '[OPEN_SWEEP_RAIL] Rail stations cannot preserve the authored parameter and coefficients.');
      const tangent = unit(poles.length === 4
        ? addScaled(addScaled(scale(d[0], r * r), d[1], 2 * r * t), d[2], t * t)
        : bezierAt(d, t));
      samples.push({ parameter, center, tangent });
    }
  }
  return samples;
}

function rotationMinimizingFrames(stations: readonly Station[], corners: Section, initialX: Point, law?: ClosedSweepSectionLaw): FramedStation[] {
  const transported = transportedSweepAxes(stations, initialX);
  const t0 = stations[0].parameter, span = stations[stations.length - 1].parameter - t0;
  return stations.map((station, i) => {
    const { center, tangent } = station;
    let x = transported[i];
    let y = cross(tangent, x);
    if (law) {
      const u = span > 0 ? (station.parameter - t0) / span : 0;
      const angle = (law.twist * Math.PI / 180) * u;
      const size = 1 + (law.scale - 1) * u;
      const cosine = Math.cos(angle), sine = Math.sin(angle);
      const rx = addScaled(scale(x, cosine), y, sine);
      const ry = subScaled(scale(y, cosine), x, sine);
      x = scale(rx, size);
      y = scale(ry, size);
    }
    return { parameter: station.parameter, center, tangent, corners: mapFour(k => add(center, addScaled(scale(x, corners[k][0]), y, corners[k][1]))) };
  });
}

function fitKnots(poles: number, start: number, end: number, join?: FitJoin): number[] {
  const interiorCount = poles - degree - 1;
  const subdivide = (low: number, high: number, count: number) =>
    Array.from({ length: count }, (_, i) => low + (high - low) * (i + 1) / (count + 1));
  const interior = join ? fitInteriorKnots(start, end, interiorCount, join, subdivide) : subdivide(start, end, interiorCount);
  return [...Array<number>(degree + 1).fill(start),
    ...interior,
    ...Array<number>(degree + 1).fill(end)];
}

function fitInteriorKnots(start: number, end: number, count: number, join: FitJoin,
  subdivide: (low: number, high: number, count: number) => number[]): number[] {
  const splitLength = join.splits?.length ?? 0, splitCount = degree * splitLength;
  const smoothCount = join.parameters.length - splitLength;
  const multiplicity = smoothCount
    ? Math.min(join.maximumSmoothMultiplicity ?? degree - 1, Math.floor((count - splitCount) / smoothCount)) : 0;
  const free = count - splitCount - multiplicity * smoothCount, boundaries = [start, ...join.parameters, end];
  const spans = boundaries.length - 1, internal: number[] = [];
  for (let i = 0; i < spans; i++) {
    const allocated = join.extraSpan === undefined
      ? Math.floor(free * (i + 1) / spans) - Math.floor(free * i / spans)
      : join.extraSpan === i ? free : 0;
    for (const knot of subdivide(boundaries[i], boundaries[i + 1], allocated)) internal.push(knot);
    if (i < join.parameters.length) {
      const knot = join.parameters[i], repeats = join.splits?.includes(knot) ? degree : multiplicity;
      for (let j = 0; j < repeats; j++) internal.push(knot);
    }
  }
  return internal;
}

/** Least squares with endpoints fixed, via Householder QR. One matrix fits all corner coordinates. */
function fitTracks(id: string, knots: number[], poleCount: number, stations: readonly FramedStation[], origin: Point): Four<Curve> | undefined {
  const first = stations[0].corners, last = stations[stations.length - 1].corners, free = poleCount - 2;
  const rows = stations.slice(1, -1).map(s => {
    const row = Array<number>(poleCount).fill(0), weights = basis(knots, degree, poleCount, s.parameter);
    weights.values.forEach((w, i) => { row[weights.start + i] = w; });
    const rhs = s.corners.flatMap((point, k) => sub(sub(point, origin),
      addScaled(scale(sub(first[k], origin), row[0]), sub(last[k], origin), row[poleCount - 1])));
    return row.slice(1, -1).concat(rhs);
  });
  for (let c = 0; c < free; c++) {
    const vector = rows.slice(c).map(row => row[c]), norm = Math.hypot(...vector);
    if (!(norm > 1e-10)) return;
    vector[0] += vector[0] < 0 ? -norm : norm;
    const divisor = vector.reduce((sum, v) => sum + v * v, 0);
    for (let j = c; j < free + 12; j++) {
      const factor = 2 / divisor * vector.reduce((sum, v, i) => sum + v * rows[c + i][j], 0);
      vector.forEach((v, i) => { rows[c + i][j] -= factor * v; });
    }
  }
  const controls = Array.from({ length: free }, () => Array<number>(12).fill(0));
  for (let i = free - 1; i >= 0; i--) for (let axis = 0; axis < 12; axis++) {
    let value = rows[i][free + axis];
    for (let j = i + 1; j < free; j++) value -= rows[i][j] * controls[j][axis];
    controls[i][axis] = value / rows[i][i];
  }
  return mapFour(k => (makeCurve(`${id}_track${k}`, degree, knots, [first[k], ...controls.map(values => add(origin, values.slice(k * 3, k * 3 + 3))), last[k]], Array<number>(poleCount).fill(1))));
}

function snapAffineSection(corners: Section, extent: number, uvShift: number): Section {
  const step = 2 ** (Math.ceil(Math.log2(extent)) - 48), axisStep = step * 2 ** uvShift;
  const [origin, across, , up] = corners;
  const snap = (value: number, spacing: number) => Math.round(value / spacing) * spacing;
  const corner: Point = [snap(origin[0], step), snap(origin[1], step), snap(origin[2], step)];
  const vector = (end: Point): Point => {
    const d = sub(end, origin);
    return [snap(d[0], axisStep), snap(d[1], axisStep), snap(d[2], axisStep)];
  };
  const x = vector(across), y = vector(up);
  return [corner, add(corner, x), add(add(corner, x), y), add(corner, y)];
}

/** Give the mixed-profile fit exactly affine sections on a common binary64 lattice. */
function bindAffineTracks(tracks: Four<Curve>, uvShift: number, fixedExtent?: number): Four<Curve> {
  const extent = fixedExtent ?? Math.max(1, geometryScaleMM(...tracks.map(track => track.controlPoints)));
  const [base, across, far, up] = tracks.map(track => track.controlPoints);
  const sections = base.map((_, i): Section => snapAffineSection([base[i], across[i], far[i], up[i]], extent, uvShift));
  return mapFour(i => ({ ...tracks[i], controlPoints: sections.map(section => section[i]) }));
}

function fitCounts(layout: FitJoin | undefined): readonly number[] {
  if (layout?.splits?.length === 3) return fourCarrierPoleCounts;
  if (layout?.splits?.length === 2) return threeCarrierPoleCounts;
  if (layout?.splits?.length === 1 && layout.parameters.length === 3) return fourSpanSplitPoleCounts;
  return fitPoleCounts;
}

function fitSection(id: string, stations: Station[], corners: Section, axes: Axes, fitTargetMM: number, refuse: Refuse,
  uvShift?: number, join?: FitJoin, law?: ClosedSweepSectionLaw): Fit {
  const coarse = rotationMinimizingFrames(stations.filter((_, i) => i % 2 === 0), corners, axes[0], law);
  const dense = rotationMinimizingFrames(stations, corners, axes[0], law);
  let frameConvergenceMM = 0, sampledDeviationMM = Infinity;
  coarse.forEach((s, i) => s.corners.forEach((p, k) => { frameConvergenceMM = Math.max(frameConvergenceMM, dist(p, dense[2 * i].corners[k])); }));
  if (!(frameConvergenceMM <= fitTargetMM / 16))
    return refuse('GEOMETRY', '[APPROX_TOLERANCE_NOT_MET] The rotation-minimizing frame did not converge within the station limit.');
  const first = stations[0], last = stations[stations.length - 1], training = dense.filter((_, i) => i % 4 === 0);
  const layouts = join?.fallback ? [undefined, join] : [join];
  // The mixed layout has one free interior knot. Try the other source intervals if placing
  // it in the last interval does not fit. Both authored knots keep their required multiplicity.
  if (join?.splits?.length === 1 && join.parameters.length === 2) {
    for (let extraSpan = 0; extraSpan < join.parameters.length; extraSpan++)
      layouts.push({ parameters: join.parameters, splits: join.splits, extraSpan });
  }
  for (const layout of layouts) for (const poleCount of fitCounts(layout)) {
    if (layout) {
      const splitCount = layout.splits?.length ?? 0;
      const smoothMultiplicity = splitCount ? degree - 1 : layout.minimumSmoothMultiplicity ?? 0;
      const minimum = splitCount * degree + (layout.parameters.length - splitCount) * smoothMultiplicity;
      if (poleCount - degree - 1 < minimum) continue;
    }
    const knots = fitKnots(poleCount, first.parameter, last.parameter, layout);
    const fitted = fitTracks(id, knots, poleCount, training, first.center);
    if (!fitted) continue;
    const tracks = uvShift === undefined ? fitted : bindAffineTracks(fitted, uvShift);
    if (tracks.some(track => !(geometryScaleMM(track.controlPoints) <= CadNumericPolicy.coordinateAbs))) continue;
    const evaluators = tracks.map(curveEvaluator);
    sampledDeviationMM = 0;
    for (const s of dense) for (const k of four)
      sampledDeviationMM = Math.max(sampledDeviationMM, dist(s.corners[k], evaluators[k](s.parameter)));
    if (sampledDeviationMM <= fitTargetMM) return { tracks, knots, report: {
      sampledDeviationMM, fitTargetMM, spanCount: layout && (layout.splits?.length || layout.parameters.length > 1)
        ? new Set(knots).size - 1 : poleCount - degree,
      frameConvergenceMM, sampleCount: dense.length,
    } };
  }
  if (!Number.isFinite(sampledDeviationMM))
    return refuse('GEOMETRY', '[APPROX_TOLERANCE_NOT_MET] Fitted open sweep exceeded the wall coefficient limits.');
  const threeCarrierLimit = join?.parameters.length === 3 ? 11 : 8;
  const splitCount = join?.splits?.length;
  const defaultLimit = splitCount === 2 ? threeCarrierLimit : fitPoleCounts[fitPoleCounts.length - 1];
  // Each split shares a pole. The extra knots divide evenly among the four charts.
  const fourCarrierLimit = (fourCarrierPoleCounts[fourCarrierPoleCounts.length - 1] + 3) / 4;
  const limit = splitCount === 3 ? fourCarrierLimit : defaultLimit;
  return refuse('GEOMETRY', `[APPROX_TOLERANCE_NOT_MET] The sampled fit error is ${sampledDeviationMM.toPrecision(4)} mm with at most ${limit} control points per wall. The target is ${fitTargetMM.toPrecision(4)} mm.`);
}

function fitSegmentedSection(id: string, stations: Station[], corners: Section, axes: Axes, fitTargetMM: number, refuse: Refuse,
  uvShift: number | undefined, splitKnots: readonly number[], interiorKnots: readonly number[], law?: ClosedSweepSectionLaw): { carriers: Four<Curve>[]; report: OpenSweepFitReport } {
  const coarse = rotationMinimizingFrames(stations.filter((_, i) => i % 2 === 0), corners, axes[0], law);
  const dense = rotationMinimizingFrames(stations, corners, axes[0], law);
  let frameConvergenceMM = 0;
  coarse.forEach((s, i) => s.corners.forEach((p, k) => { frameConvergenceMM = Math.max(frameConvergenceMM, dist(p, dense[2 * i].corners[k])); }));
  if (!(frameConvergenceMM <= fitTargetMM / 16))
    return refuse('GEOMETRY', '[APPROX_TOLERANCE_NOT_MET] The rotation-minimizing frame did not converge within the station limit.');
  const extent = Math.max(1, geometryScaleMM(dense.flatMap(s => s.corners)));
  let worstError = 0, sampledDeviationMM = 0, spanCount = 0;
  const carriers: Four<Curve>[] = [];

  const fitOne = (segment: readonly FramedStation[], simpleKnots: readonly number[], carrierIndex: number): { tracks: Four<Curve>; deviation: number } | undefined => {
    const start = segment[0].parameter, end = segment[segment.length - 1].parameter;
    const training = segment.filter((_, i) => i % 4 === 0 || i === segment.length - 1);
    const layouts: (FitJoin | undefined)[] = simpleKnots.length > 0 && simpleKnots.length <= 10
      ? [{ parameters: simpleKnots, maximumSmoothMultiplicity: 1 }, { parameters: simpleKnots }, undefined] : [undefined];
    let bestDeviation = Infinity;
    for (const layout of layouts) for (const poleCount of fitPoleCounts) {
      if (layout && poleCount - degree - 1 < layout.parameters.length) continue;
      const knots = fitKnots(poleCount, start, end, layout);
      const fitted = fitTracks(`${id}_c${carrierIndex}`, knots, poleCount, training, segment[0].center);
      if (!fitted) continue;
      const tracks = uvShift === undefined ? fitted : bindAffineTracks(fitted, uvShift, extent);
      if (tracks.some(track => !(geometryScaleMM(track.controlPoints) <= CadNumericPolicy.coordinateAbs))) continue;
      const evaluators = tracks.map(curveEvaluator);
      let deviation = 0;
      for (const s of segment) for (const k of four)
        deviation = Math.max(deviation, dist(s.corners[k], evaluators[k](s.parameter)));
      bestDeviation = Math.min(bestDeviation, deviation);
      if (deviation <= fitTargetMM) return { tracks, deviation };
    }
    if (Number.isFinite(bestDeviation)) worstError = Math.max(worstError, bestDeviation);
    return undefined;
  };

  const solveRange = (fromIdx: number, toIdx: number, simpleKnots: readonly number[]): void => {
    const segment = dense.slice(fromIdx, toIdx + 1);
    const result = fitOne(segment, simpleKnots, carriers.length);
    if (result) {
      carriers.push(result.tracks);
      sampledDeviationMM = Math.max(sampledDeviationMM, result.deviation);
      spanCount += new Set(result.tracks[0].knots).size - 1;
      return;
    }
    if (simpleKnots.length > 0) {
      const midPos = Math.floor(simpleKnots.length / 2), midKnot = simpleKnots[midPos];
      const midIdx = dense.findIndex((s, i) => i > fromIdx && i < toIdx && s.parameter === midKnot);
      if (midIdx > fromIdx && midIdx < toIdx) {
        solveRange(fromIdx, midIdx, simpleKnots.slice(0, midPos));
        solveRange(midIdx, toIdx, simpleKnots.slice(midPos + 1));
        return;
      }
    }
    if (!(worstError > 0))
      return refuse('GEOMETRY', '[APPROX_TOLERANCE_NOT_MET] Fitted open sweep exceeded the wall coefficient limits.');
    return refuse('GEOMETRY', `[APPROX_TOLERANCE_NOT_MET] The sampled fit error is ${worstError.toPrecision(4)} mm with at most ${fitPoleCounts[fitPoleCounts.length - 1]} control points per wall. The target is ${fitTargetMM.toPrecision(4)} mm.`);
  };

  const boundaries = [0, ...splitKnots.map(knot => dense.findIndex(s => s.parameter === knot)), dense.length - 1];
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const fromIdx = boundaries[i], toIdx = boundaries[i + 1];
    const lo = dense[fromIdx].parameter, hi = dense[toIdx].parameter;
    const simpleKnots = interiorKnots.filter(knot => knot > lo && knot < hi && !splitKnots.includes(knot));
    solveRange(fromIdx, toIdx, simpleKnots);
  }
  return { carriers, report: { sampledDeviationMM, fitTargetMM, spanCount, frameConvergenceMM, sampleCount: dense.length } };
}

function rangeIsInjective(
  range: readonly { readonly columns: readonly (readonly Point[])[]; readonly axes: readonly Point[] }[],
  tolerance: number,
): boolean {
  const axes = range[Math.floor((range.length - 1) / 2)].axes;
  // 1. Column diagonal dominance in the midpoint orthonormal frame.
  const dominates = (d: Point, k: number) => dot(d, axes[k]) >
    Math.abs(dot(d, axes[(k + 1) % 3])) + Math.abs(dot(d, axes[(k + 2) % 3])) + 16 * tolerance;
  if (range.every(piece => piece.columns.every((column, k) => column.every(d => dominates(d, k))))) {
    return true;
  }
  // 2. Rescaled row diagonal dominance (Levy-Desplanques / H-matrix theorem, #5301):
  // Scaling column 2 (parameter t) by λ > 0 preserves invertibility of every averaged Jacobian J̄
  // whose columns are convex combinations of columns[k]. Existence of λ > 0 making [c0, c1, λ c2]
  // strictly row diagonally dominant in the fixed orthonormal frame certifies det(J̄) ≠ 0 across
  // the entire convex parameter range, even under high twist + scale expansion.
  const margin = 16 * tolerance;
  let a00 = Infinity, a01 = 0, a02 = 0;
  let a10 = 0, a11 = Infinity, a12 = 0;
  let a20 = 0, a21 = 0, a22 = Infinity;
  for (const piece of range) {
    for (const d of piece.columns[0]) {
      a00 = Math.min(a00, dot(d, axes[0]));
      a10 = Math.max(a10, Math.abs(dot(d, axes[1])));
      a20 = Math.max(a20, Math.abs(dot(d, axes[2])));
    }
    for (const d of piece.columns[1]) {
      a01 = Math.max(a01, Math.abs(dot(d, axes[0])));
      a11 = Math.min(a11, dot(d, axes[1]));
      a21 = Math.max(a21, Math.abs(dot(d, axes[2])));
    }
    for (const d of piece.columns[2]) {
      a02 = Math.max(a02, Math.abs(dot(d, axes[0])));
      a12 = Math.max(a12, Math.abs(dot(d, axes[1])));
      a22 = Math.min(a22, dot(d, axes[2]));
    }
  }
  const m0 = a00 - a01 - margin;
  const m1 = a11 - a10 - margin;
  const m2 = a22 - margin;
  if (!(m0 > 0 && m1 > 0 && m2 > 0)) return false;
  const lowerNum = a20 + a21 + margin;
  const upper0Ok = a02 <= 1e-18 || lowerNum * a02 < m0 * m2;
  const upper1Ok = a12 <= 1e-18 || lowerNum * a12 < m1 * m2;
  return upper0Ok && upper1Ok;
}

function certifyFittedClearance(carriers: readonly Four<Curve>[], tolerance: number, refuse: Refuse, closed = false): void {
  let rails = four.map(k => {
    const pieces = carriers.flatMap(tracks => bezierSpans(tracks[k]).flatMap(span => quarters(span.poles)));
    return closed ? pieces.flatMap(splitHalf) : pieces;
  });
  const mean = (points: readonly Point[]) => scale(points.reduce((sum, p) => add(sum, p), [0, 0, 0] as Point), 1 / points.length);
  const maxRefinements = 2;
  for (let level = 0; level <= maxRefinements; level++) {
    const currentRails = rails;
    const pieces = currentRails[0].map((_, index) => {
      const a = currentRails[0][index], b = currentRails[1][index], c = currentRails[2][index], d = currentRails[3][index];
      const controls = [a, b, c, d];
      const across = a.flatMap((p, k) => [sub(b[k], p), sub(c[k], d[k])]);
      const up = a.flatMap((p, k) => [sub(d[k], p), sub(c[k], b[k])]);
      const along = controls.flatMap(derivativePoles), hull = controls.flat();
      const x = unit(mean(across)), z = unitCross(x, mean(up)), y = cross(z, x);
      return { hull, center: mean(hull), columns: [across, up, along], axes: [x, y, z] };
    });
    let certified = true;
    outer: for (let i = 0; i < pieces.length; i++) for (let j = i; j < pieces.length; j++) {
      const a = pieces[i], b = pieces[j];
      if (i !== j && separated(a.hull, b.hull, sub(b.center, a.center), tolerance)) continue;
      // The volume chart joins the same four corner splines by bilinear interpolation. Its three partials
      // are convex combinations of the listed control vectors. Diagonal dominance (or rescaled row diagonal
      // dominance) in a fixed frame makes the averaged Jacobian along any straight parameter segment
      // invertible, so the chart is injective.
      if (rangesBetween(pieces, i, j, closed).some(range => rangeIsInjective(range, tolerance))) continue;
      certified = false;
      break outer;
    }
    if (certified) return;
    if (level < maxRefinements) {
      rails = rails.map(trackPieces => trackPieces.flatMap(splitHalf));
    }
  }
  if (!closed && carriers.length === 1 && fittedSweepIsInjective(carriers[0])) return;
  return refuse('GEOMETRY', '[OPEN_SWEEP_CLEARANCE] The fitted solid cannot separate two of its parameter ranges.');
}

function nativeBrep(id: string, fit: Fit, tags: readonly string[] | undefined, cavityMiddles?: Four<Curve>): ReturnType<typeof buildBrep> {
  const { tracks, knots } = fit, start = knots[0], end = knots[knots.length - 1];
  const makeLine = (id: string, a: Point, b: Point, lo = 0, hi = 1): Curve =>
    (makeCurve(id, 1, [lo, lo, hi, hi], [a, b], [1, 1]));
  const capIndices = ['start', 'end'] as const;
  const vertex = (end: typeof capIndices[number], i: number) => `${id}_${end}v${i}`;
  const rim = (end: typeof capIndices[number], i: number) => `${id}_${end}e${i}`;
  const at = (end: typeof capIndices[number], i: number) => {
    const points = tracks[i].controlPoints;
    return points[end === 'start' ? 0 : points.length - 1];
  };
  const vertices = capIndices.flatMap(end => four.map(i => ({ id: vertex(end, i), point: at(end, i) })));
  const rims = capIndices.flatMap(end => four.map(i => {
    const next = (i + 1) % 4, edge = rim(end, i);
    const middle = cavityMiddles?.[i].controlPoints;
    const boundary: Curve = middle ? makeCurve(edge + 'c', 2, quadraticKnots, [at(end, i), middle[end === 'start' ? 0 : middle.length - 1], at(end, next)], quadraticWeights) : makeLine(edge + 'c', at(end, i), at(end, next));
    return { id: edge, name: edge, curve: boundary, vertices: [vertex(end, i), vertex(end, next)] as const };
  }));
  // Keep the same references that the mesh uses for picks and existing saved feature recipes.
  const edges: BrepBuildInput['edges'] = [...rims, ...tracks.map((curve, i) =>
    ({ id: curve.id, name: curve.id, curve, vertices: [vertex('start', i), vertex('end', i)] as const }))];
  const use = (id: string, edge: string, sense: 'forward' | 'reversed', a: Point, b: Point, lo?: number, hi?: number): BrepLoopInput['uses'][number] =>
    ({ edge, sense, pcurve: makeLine(id, a, b, lo, hi) });
  const faces: BrepFaceInput[] = four.map(i => {
    const next = (i + 1) % 4, face = `${id}_side${i}`;
    const rows = cavityMiddles ? [tracks[i], cavityMiddles[i], tracks[next]] : [tracks[i], tracks[next]];
    const uses = [
      use(face + '_pc0', rim('start', i), 'forward', [0, start, 0], [1, start, 0]),
      use(face + '_pc1', tracks[next].id, 'forward', [1, start, 0], [1, end, 0], start, end),
      use(face + '_pc2', rim('end', i), 'reversed', [0, end, 0], [1, end, 0]),
      use(face + '_pc3', tracks[i].id, 'reversed', [0, start, 0], [0, end, 0], start, end),
    ];
    if (cavityMiddles) uses.reverse();
    return { id: face, name: sideName(id, i, tags), sense: cavityMiddles ? 'reversed' : 'forward',
      surface: makeSurface(face + 's', cavityMiddles ? 2 : 1, degree, cavityMiddles ? quadraticKnots : lineKnots, knots, rows.map(track => track.controlPoints), rows.map(track => track.weights)),
      loops: [brepOuterLoop(cavityMiddles ? uses.map(({ edge, sense, pcurve }) =>
        ({ edge, sense: flipSense(sense), pcurve })) : uses)] };
  });
  if (cavityMiddles) return buildBrep({ source: { family: 'sweep-curve', id }, vertices, edges,
    bodies: [{ id, kind: 'sheet', shells: [{ id: id + '_shell', faces, closed: false }] }] });
  for (const cap of capIndices) {
    const face = `${id}_${cap}`, sense = cap === 'start' ? 'reversed' : 'forward';
    const corners = capChart();
    const surface: Surface = makeSurface(face + 's', 1, 1, lineKnots, lineKnots, [[at(cap, 0), at(cap, 3)], [at(cap, 1), at(cap, 2)]], [[1, 1], [1, 1]]);
    const uses = four.map(i => use(face + '_pc' + i, rim(cap, i), sense, corners[i], corners[(i + 1) % 4]));
    faces.push({ id: face, name: `${id}.${cap}`, sense, surface, loops: [brepOuterLoop(cap === 'start' ? uses.reverse() : uses)] });
  }
  return buildBrep({ source: { family: 'sweep-curve', id }, vertices, edges,
    bodies: [{ id, kind: 'solid', shells: [{ id: id + '_shell', faces, closed: true }] }] });
}

export function openRmfSweep(id: string, path: Curve, outer: readonly ProfileSegmentInput[], holes: readonly (readonly ProfileSegmentInput[])[],
  tags: SideTags | undefined, frame: (tangent: Point) => Axes, refuse: Refuse, guide?: Curve, law?: ClosedSweepSectionLaw, frameLaw?: ClosedSweepFrameLaw): {
    brep: ReturnType<typeof buildBrep>; mass: (density: number) => MassProperties; sweepFit: OpenSweepFitReport;
  } {
  if (dist(path.controlPoints[0], path.controlPoints[path.controlPoints.length - 1]) === 0)
    return closedRmfSweep(id, path, outer, holes, tags, frame, refuse, guide, law, frameLaw);
  if (frameLaw === 'frenet') return refuse('CAPABILITY', '[SWEEP_FRENET] Frenet needs a fitted closed cubic rail.');
  if (frameLaw === 'binormal') return refuse('CAPABILITY', '[SWEEP_BINORMAL] Binormal needs a fitted closed cubic rail.');
  if (frameLaw) return refuse('CAPABILITY', '[SWEEP_FIXED_FRAME] Fixed direction needs a fitted closed cubic rail.');
  if (law) {
    if (path.degree !== 3)
      return refuse('CAPABILITY', '[SWEEP_SECTION_LAW] Twist and scale need a fitted cubic rail.');
    if (!closedSweepSectionLawValid(law))
      return refuse('PARAMETER', '[SWEEP_SECTION_LAW] Twist must be between −180° and 180°. Scale must be finite and greater than zero.');
  }
  if (guide) return refuse('CAPABILITY', '[SWEEP_GUIDE] A Sweep guide needs a fitted closed cubic rail.');
  if (holes.length) return refuse('CAPABILITY', '[OPEN_SWEEP_PROFILE] Fitted open sweep needs one section without holes.');
  const hasArc = outer.some(side => side.kind === 'arc');
  const hasLine = outer.some(side => side.kind === 'line');
  const isSquare = outer.length === 4 && !hasArc && (() => {
    const d = mapFour(i => sub([...outer[(i + 1) % 4].start, 0], [...outer[i].start, 0]));
    const s = len(d[0]), eps = 256 * Number.EPSILON * Math.max(1, s);
    return four.every(i => Math.abs(len(d[i]) - s) <= eps && Math.abs(dot(d[i], d[(i + 1) % 4])) <= eps * s);
  })();
  const mixed = ((hasArc && hasLine) || (law !== undefined && !isSquare))
    ? admitOpenRmfMixedProfile(outer, tags, refuse, law !== undefined) : undefined;
  const centered = (point: Point): Point => mixed ? sub(point, mixed.centroid) : point;
  const section = mixed ? { corners: mapFour(i => centered(mixed.corners[i])), radius: mixed.radius,
    side: mixed.minimumWidth, tags: mixed.tags } : squareSection(outer, tags?.outer, refuse, 'Fitted open sweep');
  const maxSectionScale = law ? Math.max(1, law.scale) : 1;
  const minSectionScale = law ? Math.min(1, law.scale) : 1;
  const foldPoints = mixed ? mixed.boundaryPoints.map(centered) : section.corners;
  const extent = geometryScaleMM(path.controlPoints);
  if (extent > CadNumericPolicy.coordinateAbs)
    return refuse('PARAMETER', '[OPEN_SWEEP_RAIL] Fitted open sweep path coordinates must be within ±10000 mm.');
  const tolerance = linearToleranceMM(extent), rail = openRail(path, tolerance, refuse, law !== undefined);
  const knots = [...new Set(path.knots)], railDegree = path.degree;
  // Keep the polynomial cubic fallback and two-span joined cubic as one carrier; split multi-span rational, higher-degree,
  // or section-law polynomial multi-span rails at curvature jumps (#5423).
  const splitLayout = (rail.kind === 'rational' && !(knots.length === 3 && path.controlPoints.length === 7 && railDegree === 3))
    || railDegree > 3
    || (knots.length === 3 && path.controlPoints.length === 6)
    || (knots.length === 4 && hasSupportedRationalKnots(path, knots))
    || (law !== undefined && knots.length >= 3);
  const interior = path.knots.slice(railDegree + 1, -(railDegree + 1));
  const splitKnots = splitLayout ? knots.slice(1, -1).filter(at => {
    const count = path.knots.filter(knot => knot === at).length;
    return rail.kind === 'rational' || railDegree > 3 || law !== undefined
      ? count >= railDegree - 1
      : count === 2;
  }) : [];
  let initial: Axes, stations: Station[];
  if (rail.kind === 'rational') {
    const { velocity, accelerationForFold } = rationalRailStart(path, rail.knots);
    const speed = len(velocity);
    if (!(speed > 16 * tolerance))
      return refuse('GEOMETRY', '[OPEN_SWEEP_RAIL] The rational rail needs a nonzero forward tangent at the start.');
    initial = frame(unit(velocity));
    checkInitialFold(velocity, accelerationForFold, foldPoints, initial, tolerance, refuse);
    const clearance = certifyRationalRail(path.controlPoints, path.weights, rail.knots, section.radius * maxSectionScale + tolerance, interior, railDegree, law !== undefined);
    if (clearance === 'discontinuous')
      return refuse('GEOMETRY', '[OPEN_SWEEP_RAIL] The rational rail must have the same velocity on both sides of its join.'
        + describeRationalJoinDiscontinuity(path.controlPoints, path.weights, rail.knots, interior, railDegree));
    if (clearance !== 'clear')
      return refuse('GEOMETRY', '[OPEN_SWEEP_CLEARANCE] The rational rail cannot certify curvature clearance and separated sections.');
    const sampled = sampleRationalRail(path, rail.knots, stationIntervals, tolerance);
    if (!sampled) return refuse('GEOMETRY', '[OPEN_SWEEP_RAIL] Rational rail stations cannot preserve the authored parameter and coefficients.');
    stations = sampled;
  } else {
    const { spans } = rail, first = spans[0], derivatives = derivativePoles(first.poles);
    initial = frame(dir3(first.poles[1], first.poles[0]));
    checkInitialFold(derivatives[0], derivativePoles(derivatives)[0], foldPoints, initial, tolerance, refuse);
    certifyRailClearance(spans, section.radius * maxSectionScale, tolerance, refuse);
    stations = sampleRail(path, spans, tolerance, refuse);
  }
  const fitTargetMM = Math.min(0.01, section.side * minSectionScale * 0.005);
  const segmented = (rail.kind === 'rational' && knots.length >= 6) || splitKnots.length >= 4 || ((railDegree > 3 || law !== undefined) && splitKnots.length >= 1);
  if (segmented) {
    const { carriers, report: sweepFit } = fitSegmentedSection(id, stations, section.corners, initial, fitTargetMM, refuse,
      mixed?.maximumUvShift, splitKnots, knots.slice(1, -1), law);
    certifyFittedClearance(carriers, tolerance, refuse);
    try {
      const build = (name: string, tracks: Four<Curve>) => mixed ? buildOpenRmfMixedBrep(name, mixed, tracks, refuse)
        : nativeBrep(name, { tracks, knots: tracks[0].knots, report: sweepFit }, section.tags);
      const brep = carriers.length > 1
        ? joinFittedSweepSections(id, carriers.map((tracks, index) => {
            const suffix = index === 0 ? '_beforeKnot' : index === carriers.length - 1 ? '_afterKnot' : '_betweenKnots' + index;
            const name = id + suffix;
            return build(name, mapFour(i => ({ ...tracks[i], id: name + '_track' + i })));
          }), refuse)
        : build(id, mapFour(i => ({ ...carriers[0][i], id: `${id}_track${i}` })));
      const report = checkBrepStrict(brep);
      if (!report.valid || report.topology[0]?.genus !== 0)
        return refuse('GEOMETRY', '[OPEN_SWEEP_BREP] Fitted open sweep did not produce a valid native solid: ' + report.issues.join(', '));
      return { brep, mass: density => brepMassProperties(brep, density), sweepFit };
    } catch (error) {
      if (error instanceof BrepError) return refuse('GEOMETRY', '[OPEN_SWEEP_BREP] ' + error.message);
      throw error;
    }
  }
  // At a curvature jump the section has two one-sided longitudinal derivatives.
  const fitJoin = splitKnots.length ? { parameters: knots.slice(1, -1), splits: splitKnots, fallback: rail.kind === 'polynomial' }
    : rail.kind === 'rational' && (path.controlPoints.length === railDegree + 2 || knots.length >= 4)
      ? { parameters: knots.slice(1, -1), minimumSmoothMultiplicity: knots.length === 5 ? 3 : undefined } : undefined;
  const fit = fitSection(id, stations, section.corners, initial, fitTargetMM, refuse,
    mixed?.maximumUvShift, fitJoin, law);
  certifyFittedClearance([fit.tracks], tolerance, refuse);
  try {
    const build = (name: string, fitted: Fit) => mixed ? buildOpenRmfMixedBrep(name, mixed, fitted.tracks, refuse)
      : nativeBrep(name, fitted, section.tags);
    const splits = splitKnots.filter(knot => fit.knots.filter(value => value === knot).length === degree);
    const brep = splits.length ? joinFittedSweepSections(id, buildSweepSections(id, fit, splits, build), refuse) : build(id, fit);
    const report = checkBrepStrict(brep);
    if (!report.valid || report.topology[0]?.genus !== 0)
      return refuse('GEOMETRY', '[OPEN_SWEEP_BREP] Fitted open sweep did not produce a valid native solid: ' + report.issues.join(', '));
    return { brep, mass: density => brepMassProperties(brep, density), sweepFit: fit.report };
  } catch (error) {
    if (error instanceof BrepError) return refuse('GEOMETRY', '[OPEN_SWEEP_BREP] ' + error.message);
    throw error;
  }
}

function closedRmfSweep(id: string, path: Curve, outer: readonly ProfileSegmentInput[], holes: readonly (readonly ProfileSegmentInput[])[],
  tags: SideTags | undefined, frame: (tangent: Point) => Axes, refuse: Refuse, guide?: Curve, law?: ClosedSweepSectionLaw, frameLaw?: ClosedSweepFrameLaw) {
  const knots = [...new Set(path.knots)], count = knots.length - 1, [a, b] = curveDomain(path);
  if (path.degree !== 3 || count < 2 || count > 8 || path.weights.some(w => w !== path.weights[0])
    || !(geometryScaleMM(path.controlPoints) <= CadNumericPolicy.coordinateAbs)
    || Math.max(Math.abs(a), Math.abs(b)) > CadNumericPolicy.geometryCoordinateAbs
    || knots.slice(1).some((t, i) => (t - knots[i]) / (b - a) < 1e-4))
    return refuse('CAPABILITY', '[OPEN_SWEEP_RAIL] Fitted closed sweep needs a common-weight cubic rail with two to eight well-spaced knot spans.');
  const section = squareSection(outer, tags?.outer, refuse, 'Fitted closed sweep');
  const spans = bezierSpans({ ...path, weights: path.weights.map(() => 1) });
  const tolerance = linearToleranceMM(geometryScaleMM(path.controlPoints));
  checkClosedSweepJoins(spans, refuse);
  if (law && !closedSweepSectionLawValid(law))
    return refuse('PARAMETER', '[SWEEP_SECTION_LAW] Midpoint twist must be between −180° and 180°. Midpoint scale must be finite and greater than zero.');
  const maximumRadius = section.radius * Math.max(1, law?.scale ?? 1);
  const opening = closedSquareOpening(section, holes, tags?.holes?.[0], 32 * tolerance / Math.min(1, law?.scale ?? 1), refuse);
  certifyRailClearance(spans, maximumRadius, tolerance, refuse, true);
  if (guide && (guide.degree !== 3 || guide.knots.length !== path.knots.length || guide.knots.some((t, i) => t !== path.knots[i])
    || guide.weights.some(w => w !== guide.weights[0]) || dist(guide.controlPoints[0], guide.controlPoints.at(-1)!) !== 0
    || !(geometryScaleMM(guide.controlPoints) <= CadNumericPolicy.coordinateAbs)))
    return refuse('CAPABILITY', '[SWEEP_GUIDE] Use a closed common-weight cubic guide with the same knots as the rail.');
  const aligned = typeof frameLaw === 'string' ? prepareClosedSweepCurvatureFrame(spans, frameLaw, refuse)
    : frameLaw ? prepareClosedSweepFixed(spans, frameLaw.direction, refuse)
    : guide && prepareClosedSweepGuide(spans, bezierSpans({ ...guide, weights: guide.weights.map(() => 1) }), tolerance, refuse);
  const stations = sampleRail(path, spans, tolerance, refuse);
  const initial = frame(stations[0].tangent);
  const fit = fitClosedSweep(id, stations, spans, section.corners, initial[0], Math.min(0.01, section.side * 0.005), refuse, aligned, law);
  certifyFittedClearance(fit.carriers, tolerance, refuse, true);
  try {
    const sections = fit.carriers.map((tracks, i) => nativeBrep(id + '_segment' + (i + 1),
      { tracks, knots: tracks[0].knots, report: fit.report }, section.tags));
    const cavities = opening && fit.carriers.map((tracks, i) => {
      const name = id + '_void_segment' + (i + 1);
      const { corners, middles } = fittedOpeningTracks(tracks, opening.uv, name);
      return nativeBrep(name, { tracks: corners, knots: tracks[0].knots, report: fit.report }, opening.tags, middles);
    });
    const brep = joinFittedSweepSections(id, sections, refuse, true, cavities);
    const report = checkBrepStrict(brep), shellCount = opening ? 2 : 1;
    if (!report.valid || report.topology.length !== 1 || report.topology[0].shells !== shellCount || report.topology[0].genus !== shellCount)
      return refuse('GEOMETRY', '[OPEN_SWEEP_BREP] Fitted closed sweep did not produce one valid ring: ' + report.issues.join(', '));
    return { brep, mass: (density: number) => brepMassProperties(brep, density), sweepFit: fit.report };
  } catch (error) {
    if (error instanceof BrepError) return refuse('GEOMETRY', '[OPEN_SWEEP_BREP] ' + error.message);
    throw error;
  }
}

function buildSweepSections(id: string, fit: Fit, knots: readonly number[], build: (name: string, fit: Fit) => ReturnType<typeof buildBrep>) {
  const carriers = mapFour(i => splitFittedSweepTrackAtKnots(fit.tracks[i], knots));
  return carriers[0].map((_, index, sections) => {
    const suffix = index === 0 ? '_beforeKnot' : index === sections.length - 1 ? '_afterKnot' : '_betweenKnots' + index;
    const name = id + suffix;
    const tracks = mapFour(i => ({ ...carriers[i][index], id: name + '_track' + i }));
    return build(name, { tracks, knots: tracks[0].knots, report: fit.report });
  });
}

function describeRationalJoinDiscontinuity(
  poles: readonly Point[],
  weights: readonly number[],
  railKnots: readonly number[],
  authoredInterior: readonly number[],
  degree: number,
): string {
  const fmt = (value: number) => (Math.abs(value) < 1e-9 ? '0' : Number(value.toFixed(2)).toString());
  const candidates: Array<{ pole: number; left: number; right: number }> = [];
  if (degree === 3 && railKnots.length === 3 && poles.length === 7) {
    candidates.push({ pole: 3, left: railKnots[1] - railKnots[0], right: railKnots[2] - railKnots[1] });
  } else {
    for (let i = 1; i + 1 < railKnots.length; i++) {
      const join = railKnots[i], last = authoredInterior.lastIndexOf(join);
      if (last < degree - 1 || authoredInterior[last - (degree - 1)] !== join) continue;
      candidates.push({ pole: last + 1, left: join - railKnots[i - 1], right: railKnots[i + 1] - join });
    }
  }
  for (const { pole, left, right } of candidates) {
    if (pole < 1 || pole + 1 >= poles.length || !(left > 0) || !(right > 0)) continue;
    const wPrev = weights[pole - 1], wNext = weights[pole + 1];
    if (!(wPrev > 0) || !(wNext > 0)) continue;
    const vLeft = scale(sub(poles[pole], poles[pole - 1]), wPrev * right);
    const vRight = scale(sub(poles[pole + 1], poles[pole]), wNext * left);
    const nLeft = len(vLeft), nRight = len(vRight);
    const ref = Math.max(nLeft, nRight);
    if (!(ref > 0) || !Number.isFinite(ref)) continue;
    if (len(sub(vLeft, vRight)) <= ref * 1e-10) continue;
    const p = poles[pole];
    const at = `[${fmt(p[0])}, ${fmt(p[1])}, ${fmt(p[2])}]`;
    if (nLeft > 0 && nRight > 0) {
      const cosA = Math.max(-1, Math.min(1, dot(vLeft, vRight) / (nLeft * nRight)));
      const angleDeg = Math.acos(cosA) * 180 / Math.PI;
      if (angleDeg > 0.01) {
        return ` Join at ${at} has a ${angleDeg.toFixed(2)}° tangent kink (use a tangent arc via=, smooth=true, or remove twist/scale).`;
      }
      const ratio = nRight / nLeft;
      return ` Join at ${at} has matching tangent direction but unequal parametric speed (ratio ${ratio.toFixed(3)}).`;
    }
    return ` Join at ${at} has a zero-length tangent on one side.`;
  }
  return '';
}
