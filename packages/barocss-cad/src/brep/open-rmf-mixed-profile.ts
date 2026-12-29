import { binary64Dyadic } from '../core/dyadic.js';
import { maxOf, minAt, maxAt } from '../core/extent.js';
import { evaluateCurve, makeCurve, makeSurface } from '../core/math.js';
import { add, scale, sub, dist, addScaled, dist2, clone3, lineSeg2 } from '../core/vec3.js';
import { sideName, type SideTags } from '../document/side-names.js';
import { buildProfileLoop, segmentCurve, type ProfileSegment, type ProfileSegmentInput, type XY } from './profile-loop-core.js';
import type { Curve, Point, Surface } from '../types.js';
import { buildBrep, type BrepBuildInput, type BrepFaceInput, type BrepLoopInput, brepOuterLoop } from './brep-core.js';
import { curveTolerance, intersectSegments, segDistance, type CurveSegment2 } from './curved-arrangement.js';

type Refuse = (code: 'CAPABILITY' | 'GEOMETRY' | 'PARAMETER', message: string) => never;
type Four<T> = [T, T, T, T];
type Dyadic = { m: bigint; k: number };
type PlaneVector = readonly [Dyadic, Dyadic];
const lineKnots = [0, 0, 1, 1];
const quadraticStart = [0, 0, 0];
const axes = [0, 1, 2];

export interface OpenRmfMixedProfile {
  /** Original XY section curves. Arc handles are their exact tangent intersections. */
  readonly curves: readonly Curve[];
  /** The same rational curves in the enclosing rectangle's parameter chart. */
  readonly uvCurves: readonly Curve[];
  readonly corners: Four<Point>;
  readonly centroid: Point;
  readonly radius: number;
  readonly minimumWidth: number;
  /** Largest normalized binary64 UV denominator exponent; bounded by eight when exactChart is true. */
  readonly maximumUvShift: number;
  /** True when every arc handle and normalized UV coordinate is exact dyadic on the bounding rectangle. */
  readonly exactChart: boolean;
  readonly boundaryPoints: Point[];
  readonly tags: readonly string[] | undefined;
}

function reduced(value: Dyadic): Dyadic {
  let { m, k } = value;
  if (m === 0n) return { m: 0n, k: 0 };
  while (k > 0 && !(m & 1n)) { m >>= 1n; k--; }
  return { m, k };
}

function plus(a: Dyadic, b: Dyadic): Dyadic {
  const k = Math.max(a.k, b.k);
  return reduced({ m: (a.m << BigInt(k - a.k)) + (b.m << BigInt(k - b.k)), k });
}
const negative = ({ m, k }: Dyadic): Dyadic => ({ m: -m, k });
const minus = (a: Dyadic, b: Dyadic): Dyadic => plus(a, negative(b));
const times = (a: Dyadic, b: Dyadic): Dyadic => reduced({ m: a.m * b.m, k: a.k + b.k });
const same = (a: Dyadic, b: Dyadic): boolean => minus(a, b).m === 0n;
const withPoles = (curve: Curve, id: string, controlPoints: Point[]): Curve => ({ ...curve, id, controlPoints });

/** Return only an exactly representable result; no rounded coefficient enters the native chart. */
function stored(value: Dyadic, refuse: Refuse): number {
  const { m, k } = reduced(value), magnitude = m < 0n ? -m : m;
  if (k > 1074 || magnitude.toString(2).length > 53)
    return refuse('GEOMETRY', '[OPEN_SWEEP_CLEARANCE] Mixed sweep coefficients cannot preserve the certified affine chart.');
  const result = Number(m) * 2 ** -k;
  if (!Number.isFinite(result) || !same(binary64Dyadic(result), value))
    return refuse('GEOMETRY', '[OPEN_SWEEP_CLEARANCE] Mixed sweep coefficients cannot preserve the certified affine chart.');
  return result;
}

function differenceXY(a: Point, b: Point): PlaneVector {
  return [minus(binary64Dyadic(a[0]), binary64Dyadic(b[0])), minus(binary64Dyadic(a[1]), binary64Dyadic(b[1]))];
}
const quarterTurn = ([x, y]: PlaneVector): PlaneVector => [negative(y), x];
const lowerHalf = ([x, y]: PlaneVector): boolean => y.m < 0n || (y.m === 0n && x.m < 0n);
const crossesWindingCut = (from: PlaneVector, to: PlaneVector): boolean => lowerHalf(from) && !lowerHalf(to);

const crossXY = (a: PlaneVector, b: PlaneVector): Dyadic => minus(times(a[0], b[1]), times(a[1], b[0]));
const dotXY = (a: PlaneVector, b: PlaneVector): Dyadic => plus(times(a[0], b[0]), times(a[1], b[1]));

function forwardJoin(a: PlaneVector, b: PlaneVector): boolean {
  const cross = crossXY(a, b).m, dot = dotXY(a, b).m;
  return cross >= 0n && dot >= 0n && (cross !== 0n || dot !== 0n);
}

/** Divide by a positive dyadic only when the quotient has a power-of-two denominator. */
function divideDyadic(numerator: Dyadic, denominator: Dyadic): Dyadic | undefined {
  let odd = denominator.m, exponent = numerator.k - denominator.k;
  while (!(odd & 1n)) { odd >>= 1n; exponent++; }
  if (numerator.m % odd !== 0n) return;
  const quotient = numerator.m / odd;
  return exponent < 0 ? { m: quotient << BigInt(-exponent), k: 0 } : reduced({ m: quotient, k: exponent });
}

function shortArc(a: PlaneVector, b: PlaneVector): { handle: PlaneVector; weight: number } | undefined {
  const radius2 = dotXY(a, a), dot = dotXY(a, b);
  if (dot.m <= 0n || crossXY(a, b).m <= 0n || !same(radius2, dotXY(b, b))) return;
  const sum = plus(radius2, dot);
  const x = divideDyadic(times(radius2, plus(a[0], b[0])), sum);
  const y = divideDyadic(times(radius2, plus(a[1], b[1])), sum);
  if (!x || !y) return;

  // Convert the positive squared half-angle cosine to binary64. This rounding
  // applies to the weight only. The endpoints and tangent intersection are exact.
  const exponent = Math.max(sum.k, radius2.k);
  const ratio = (sum.m << BigInt(exponent - sum.k + 60)) / (radius2.m << BigInt(exponent - radius2.k + 1));
  const weight = Math.sqrt(Number(ratio) * 2 ** -60);
  if (weight < 1) return { handle: [x, y], weight };
}

function segmentMidpoint(segment: ProfileSegment): XY {
  if (segment.kind === 'line') return [(segment.start[0] + segment.end[0]) / 2, (segment.start[1] + segment.end[1]) / 2];
  if (segment.kind === 'arc') {
    const mid = segment.startAngle + segment.sweep / 2;
    return [segment.center[0] + segment.radius * Math.cos(mid), segment.center[1] + segment.radius * Math.sin(mid)];
  }
  return [...segment.start];
}

function isSimpleMixedLoop(segments: readonly ProfileSegment[]): boolean {
  if (segments.some(segment => segment.kind === 'nurbs')) return false;
  for (const segment of segments) {
    if (segment.kind !== 'arc') continue;
    const r0 = dist2(segment.start, segment.center);
    const r1 = dist2(segment.end, segment.center);
    if (!(r0 > 0) || Math.abs(r0 - r1) > 1e-11 * Math.max(1, r0)) return false;
  }
  const ring: CurveSegment2[] = segments.map((segment): CurveSegment2 => {
    if (segment.kind === 'line') return lineSeg2(segment.start, segment.end);
    if (segment.kind === 'arc') return { kind: 'arc', c: segment.center, r: segment.radius, t0: segment.startAngle, sweep: segment.sweep };
    throw new Error('unreachable');
  });
  const tol = curveTolerance([ring]);
  const atJoin = (p: XY, q: XY) => dist2(p, q) <= tol;
  for (let i = 0; i < ring.length; i++) {
    const midI = segmentMidpoint(segments[i]);
    for (let j = i + 1; j < ring.length; j++) {
      if (segDistance(ring[j], midI) <= tol || segDistance(ring[i], segmentMidpoint(segments[j])) <= tol) return false;
      const meets = intersectSegments(ring[i], ring[j], tol);
      if (meets.some(p => !(j === i + 1 && atJoin(p, segments[j].start))
        && !(i === 0 && j === ring.length - 1 && atJoin(p, segments[0].start)))) return false;
    }
  }
  return true;
}

function tryExactDyadicArc(segment: Extract<ProfileSegment, { kind: 'arc' }>, original: ProfileSegmentInput,
  reversed: boolean, id: string, refuse: Refuse): { curve: Curve; startTangent: PlaneVector; endTangent: PlaneVector; wraps: number } | undefined {
  if (original.kind !== 'arc' || original.direction !== (reversed ? 'cw' : 'ccw')) return;
  const start: Point = [segment.start[0], segment.start[1], 0], end: Point = [segment.end[0], segment.end[1], 0];
  const center: Point = [segment.center[0], segment.center[1], 0];
  const first = differenceXY(start, center), last = differenceXY(end, center);
  const quarter = quarterTurn(first), half = quarterTurn(quarter), threeQuarters = quarterTurn(half);
  const quarterRadii = [first, quarter, half, threeQuarters];
  const exactQuarter = quarterRadii.findIndex(([x, y]) => same(x, last[0]) && same(y, last[1]));
  // On a counter-clockwise arc the remainder is strictly inside one of these four quadrants.
  const quarters = exactQuarter >= 0 ? exactQuarter
    : quarterRadii.findIndex(radial => crossXY(radial, last).m > 0n && dotXY(radial, last).m > 0n);
  if (exactQuarter === 0 || quarters < 0) return;
  const remainder = exactQuarter < 0 ? shortArc(quarterRadii[quarters], last) : undefined;
  if (exactQuarter < 0 && !remainder) return;

  const radii = quarterRadii.slice(0, quarters + 1);
  if (remainder) radii.push(last);
  const spanCount = radii.length - 1, arcTangents = radii.map(quarterTurn);
  const cx = binary64Dyadic(center[0]), cy = binary64Dyadic(center[1]);
  const atRadius = ([x, y]: PlaneVector): Point => [stored(plus(cx, x), refuse), stored(plus(cy, y), refuse), 0];
  const points: Point[] = [start], weights = [1], knots = quadraticStart.slice();
  let wraps = 0;
  for (let i = 0; i < spanCount; i++) {
    const [x, y] = radii[i], [nextX, nextY] = radii[i + 1];
    const tail = i === quarters ? remainder : undefined;
    // For a quarter turn the tangent intersection is the sum of its two radii.
    const handle = atRadius(tail?.handle ?? [plus(x, nextX), plus(y, nextY)]);
    const next = i === spanCount - 1 ? end : atRadius(radii[i + 1]);
    points.push(handle, next); weights.push(tail?.weight ?? Math.SQRT1_2, 1);
    if (i < spanCount - 1) knots.push((i + 1) / spanCount, (i + 1) / spanCount);
    if (crossesWindingCut(arcTangents[i], arcTangents[i + 1])) wraps++;
  }
  knots.push(1, 1, 1);
  return {
    curve: makeCurve(id, 2, knots, points, weights),
    startTangent: arcTangents[0], endTangent: arcTangents[spanCount], wraps,
  };
}

const OPEN_RMF_MIXED_MAX_SIDES = 64;

/** Admit a simple closed line-and-arc section (up to 64 segments); preserve exact dyadic charts when available. */
export function admitOpenRmfMixedProfile(
  outer: readonly ProfileSegmentInput[],
  tags: SideTags | undefined,
  refuse: Refuse,
  allowGeneral = false,
): OpenRmfMixedProfile {
  const unsupported = () => refuse('CAPABILITY', allowGeneral
    ? `[OPEN_SWEEP_PROFILE] Fitted section-law sweep needs one simple closed line/arc section with valid circular arcs and at most ${OPEN_RMF_MIXED_MAX_SIDES} sides.`
    : `[OPEN_SWEEP_PROFILE] Fitted mixed sweep needs one simple closed line-and-arc section with valid circular arcs and at most ${OPEN_RMF_MIXED_MAX_SIDES} sides.`);
  const expanded: readonly ProfileSegmentInput[] =
    allowGeneral && outer.length === 1 && outer[0].kind === 'arc'
      ? [
          outer[0],
          {
            kind: 'arc',
            start: [
              outer[0].center[0] - (outer[0].start[0] - outer[0].center[0]),
              outer[0].center[1] - (outer[0].start[1] - outer[0].center[1]),
            ],
            center: outer[0].center,
            direction: outer[0].direction,
          },
        ]
      : outer;
  const effectiveTags = expanded !== outer && tags?.outer.length === 1
    ? { ...tags, outer: [`${tags.outer[0]}_0`, `${tags.outer[0]}_1`] }
    : tags;
  if (expanded.length < 2 || expanded.length > OPEN_RMF_MIXED_MAX_SIDES
    || (!allowGeneral && (!expanded.some(segment => segment.kind === 'line') || !expanded.some(segment => segment.kind === 'arc')))) return unsupported();
  let loop;
  try { loop = buildProfileLoop(expanded); } catch { return unsupported(); }
  if (!isSimpleMixedLoop(loop.segments)) return unsupported();
  const tangents: { start: PlaneVector; end: PlaneVector }[] = [];
  let wraps = 0, exactCandidate = true;
  const curves = loop.segments.map((segment, index): Curve => {
    const id = `mixed_section${index}`, start: Point = [segment.start[0], segment.start[1], 0], end: Point = [segment.end[0], segment.end[1], 0];
    if (segment.kind === 'line') {
      const along = differenceXY(end, start);
      tangents.push({ start: along, end: along });
      return makeCurve(id, 1, lineKnots, [start, end], [1, 1]);
    }
    if (segment.kind !== 'arc') return unsupported();
    const original = expanded[loop.reversed ? expanded.length - 1 - index : index];
    const exactArc = exactCandidate ? tryExactDyadicArc(segment, original, loop.reversed, id, refuse) : undefined;
    if (exactArc) {
      wraps += exactArc.wraps;
      tangents.push({ start: exactArc.startTangent, end: exactArc.endTangent });
      return exactArc.curve;
    }
    exactCandidate = false;
    return segmentCurve(segment, 0, id);
  });
  if (exactCandidate) {
    // Check whether the exact dyadic convex fast-path applies.
    for (let i = 0; i < tangents.length; i++) {
      const current = tangents[i].end, next = tangents[(i + 1) % tangents.length].start;
      if (!forwardJoin(current, next)) { exactCandidate = false; break; }
      if (crossesWindingCut(current, next)) wraps++;
    }
    if (wraps !== 1) exactCandidate = false;
  }
  // Positive rational weights enclose every whole boundary span in this complete control hull.
  const points = curves.flatMap(curve => curve.controlPoints);
  const left = minAt(points, 0), right = maxAt(points, 0), bottom = minAt(points, 1), top = maxAt(points, 1);
  const width = right - left, height = top - bottom;
  if (!(width > 0 && height > 0)) return unsupported();
  let maximumUvShift = 0, exactChart = exactCandidate;
  if (exactChart) {
    for (const curve of curves) for (const point of curve.controlPoints) for (let axis = 0; axis < 2; axis++) {
      const origin = axis === 0 ? left : bottom, limit = axis === 0 ? right : top, extent = axis === 0 ? width : height;
      const value = (point[axis] - origin) / extent, exact = binary64Dyadic(value);
      if (!(value >= 0 && value <= 1) || exact.k > 8
        || !same(times(exact, minus(binary64Dyadic(limit), binary64Dyadic(origin))), minus(binary64Dyadic(point[axis]), binary64Dyadic(origin)))) {
        exactChart = false;
        break;
      }
      maximumUvShift = Math.max(maximumUvShift, exact.k);
    }
  }
  if (!exactChart) maximumUvShift = 0;
  const uvCurves = curves.map(curve => withPoles(curve, curve.id, curve.controlPoints.map((point): Point => {
    const u = point[0] === left ? 0 : point[0] === right ? 1 : (point[0] - left) / width;
    const v = point[1] === bottom ? 0 : point[1] === top ? 1 : (point[1] - bottom) / height;
    if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return unsupported();
    return [u, v, 0];
  })));
  const corners: Four<Point> = [[left, bottom, 0], [right, bottom, 0], [right, top, 0], [left, top, 0]];
  const centroid: Point = [...loop.centroid, 0];
  // Only actual boundary points witness an initial fold. Tangent handles are outside the material.
  const boundaryPoints = curves.flatMap(curve => {
    const pts = curve.controlPoints.filter((_, i) => i % curve.degree === 0);
    if (curve.degree === 2) {
      const breaks = [...new Set(curve.knots)];
      for (let i = 0; i + 1 < breaks.length; i++) pts.push(evaluateCurve(curve, (breaks[i] + breaks[i + 1]) / 2));
    }
    return pts;
  });
  return { curves, uvCurves, corners, centroid, radius: maxOf(corners.map(point => dist(point, centroid))),
    minimumWidth: Math.min(width, height), maximumUvShift, exactChart, boundaryPoints,
    tags: loop.reversed ? effectiveTags?.outer.slice().reverse() : effectiveTags?.outer };
}

function affineRows(section: OpenRmfMixedProfile, tracks: readonly Curve[], refuse: Refuse): Point[][][] {
  if (tracks.length !== 4 || tracks.some(track => track.degree !== 5 || track.controlPoints.length !== tracks[0].controlPoints.length
    || track.knots.length !== tracks[0].knots.length || track.knots.some((value, i) => value !== tracks[0].knots[i])
    || track.weights.some(value => value !== 1)))
    return refuse('GEOMETRY', '[OPEN_SWEEP_CLEARANCE] Mixed sweep needs four common certified rectangle tracks.');
  const exact = tracks.map(track => track.controlPoints.map(point => point.map(binary64Dyadic)));
  for (let pole = 0; pole < tracks[0].controlPoints.length; pole++) for (let axis = 0; axis < 3; axis++) {
    const [a, b, c, d] = exact.map(track => track[pole][axis]);
    if (!same(c, minus(plus(b, d), a)))
      return refuse('GEOMETRY', '[OPEN_SWEEP_CLEARANCE] Mixed sweep rectangle coefficients are not exactly affine.');
  }
  if (!section.exactChart) {
    return section.uvCurves.map(curve => curve.controlPoints.map(([u, v]) => tracks[0].controlPoints.map((_, pole): Point => {
      const a = tracks[0].controlPoints[pole], b = tracks[1].controlPoints[pole], d = tracks[3].controlPoints[pole];
      return add(a, addScaled(scale(sub(b, a), u), sub(d, a), v));
    })));
  }
  return section.uvCurves.map(curve => curve.controlPoints.map(([u, v]) => tracks[0].controlPoints.map((_, pole): Point => {
    const result = axes.map(axis => {
      const [a, b, , d] = exact.map(track => track[pole][axis]);
      return stored(plus(a, plus(times(binary64Dyadic(u), minus(b, a)), times(binary64Dyadic(v), minus(d, a)))), refuse);
    });
    return clone3(result);
  })));
}

/** Every stored wall is the same certified affine rectangle chart restricted to the original rational section. */
export function buildOpenRmfMixedBrep(id: string, section: OpenRmfMixedProfile, tracks: readonly Curve[], refuse: Refuse): ReturnType<typeof buildBrep> {
  const grids = affineRows(section, tracks, refuse), knots = tracks[0].knots;
  const start = knots[0], end = knots[knots.length - 1], count = section.curves.length;
  const caps = ['start', 'end'] as const;
  const vertex = (cap: typeof caps[number], side: number) => `${id}_${cap}v${side}`;
  const rim = (cap: typeof caps[number], side: number) => `${id}_${cap}e${side}`;
  const seam = (side: number) => `${id}_track${side}`;
  const at = (cap: typeof caps[number], side: number): Point => {
    const row = grids[side][0]; return row[cap === 'start' ? 0 : row.length - 1];
  };
  const makeLine = (id: string, a: Point, b: Point, lo = 0, hi = 1): Curve =>
    (makeCurve(id, 1, [lo, lo, hi, hi], [a, b], [1, 1]));
  const vertices = caps.flatMap(cap => section.curves.map((_, side) => ({ id: vertex(cap, side), point: at(cap, side) })));
  const rims = caps.flatMap(cap => section.curves.map((curve, side) => {
    const controlPoints = grids[side].map(row => row[cap === 'start' ? 0 : row.length - 1]);
    const edge = rim(cap, side);
    return { id: edge, curve: withPoles(curve, edge + 'c', controlPoints), vertices: [vertex(cap, side), vertex(cap, (side + 1) % count)] as const };
  }));
  const seams = section.curves.map((_, side) => ({ id: seam(side), curve: withPoles(tracks[0], seam(side), grids[side][0]),
    vertices: [vertex('start', side), vertex('end', side)] as const }));
  const edges: BrepBuildInput['edges'] = [...rims, ...seams];
  const use = (id: string, edge: string, sense: 'forward' | 'reversed', a: Point, b: Point, lo?: number, hi?: number): BrepLoopInput['uses'][number] =>
    ({ edge, sense, pcurve: makeLine(id, a, b, lo, hi) });
  const faces: BrepFaceInput[] = section.curves.map((curve, side) => {
    const face = `${id}_side${side}`, next = (side + 1) % count;
    const surface: Surface = makeSurface(face + 's', curve.degree, 5, curve.knots, knots, grids[side], curve.weights.map(weight => tracks[0].weights.map(() => weight)));
    return { id: face, name: sideName(id, side, section.tags), sense: 'forward', surface, loops: [brepOuterLoop([
      use(face + '_pc0', rim('start', side), 'forward', [0, start, 0], [1, start, 0]),
      use(face + '_pc1', seam(next), 'forward', [1, start, 0], [1, end, 0], start, end),
      use(face + '_pc2', rim('end', side), 'reversed', [0, end, 0], [1, end, 0]),
      use(face + '_pc3', seam(side), 'reversed', [0, start, 0], [0, end, 0], start, end),
    ])] };
  });
  for (const cap of caps) {
    const face = `${id}_${cap}`, sense = cap === 'start' ? 'reversed' : 'forward';
    const atCorner = (side: number) => {
      const points = tracks[side].controlPoints; return points[cap === 'start' ? 0 : points.length - 1];
    };
    const surface: Surface = makeSurface(face + 's', 1, 1, lineKnots, lineKnots, [[atCorner(0), atCorner(3)], [atCorner(1), atCorner(2)]], [[1, 1], [1, 1]]);
    const uses = section.uvCurves.map((curve, side): BrepLoopInput['uses'][number] =>
      ({ edge: rim(cap, side), sense, pcurve: withPoles(curve, face + '_pc' + side, curve.controlPoints) }));
    faces.push({ id: face, name: `${id}.${cap}`, sense, surface, loops: [brepOuterLoop(cap === 'start' ? uses.reverse() : uses)] });
  }
  return buildBrep({ source: { family: 'sweep-curve', id }, vertices, edges,
    bodies: [{ id, kind: 'solid', shells: [{ id: id + '_shell', faces, closed: true }] }] });
}
