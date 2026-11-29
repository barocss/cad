import { binary64Dyadic } from '../core/dyadic.js';
import { maxOf, minAt, maxAt } from '../core/extent.js';
import { len, sub } from '../core/vec3.js';
import { sideName, type SideTags } from '../document/side-names.js';
import { buildProfileLoop, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { Curve, Point, Surface } from '../types.js';
import { buildBrep, type BrepBuildInput, type BrepFaceInput, type BrepLoopInput } from './brep-core.js';

type Refuse = (code: 'CAPABILITY' | 'GEOMETRY' | 'PARAMETER', message: string) => never;
type Four<T> = [T, T, T, T];
type Dyadic = { m: bigint; k: number };
const lineKnots = [0, 0, 1, 1];
const quadraticStart = [0, 0, 0];
const axes = [0, 1, 2];
const directions: Point[] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];

export interface OpenRmfMixedProfile {
  /** Original XY section curves. Cardinal arc handles are their exact tangent intersections. */
  readonly curves: readonly Curve[];
  /** The same rational curves in the enclosing rectangle's parameter chart. */
  readonly uvCurves: readonly Curve[];
  readonly corners: Four<Point>;
  readonly centroid: Point;
  readonly radius: number;
  readonly minimumWidth: number;
  /** Largest normalized binary64 UV denominator exponent; bounded by eight. */
  readonly maximumUvShift: number;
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

function direction(point: readonly number[]): number {
  if (point[1] === 0 && point[0] !== 0) return point[0] > 0 ? 0 : 2;
  if (point[0] === 0 && point[1] !== 0) return point[1] > 0 ? 1 : 3;
  return -1;
}

/** A bounded sufficient convexity admission: positive quarter arcs and cardinal lines turn once. */
export function admitOpenRmfMixedProfile(outer: readonly ProfileSegmentInput[], tags: SideTags | undefined, refuse: Refuse): OpenRmfMixedProfile {
  const unsupported = () => refuse('CAPABILITY', '[OPEN_SWEEP_PROFILE] Fitted mixed sweep needs one convex cardinal line-and-arc section with at most eight sides.');
  if (outer.length < 2 || outer.length > 8 || !outer.some(segment => segment.kind === 'line') || !outer.some(segment => segment.kind === 'arc')) return unsupported();
  const loop = buildProfileLoop(outer);
  const turns: { start: number; end: number; quarters: number }[] = [];
  const curves = loop.segments.map((segment, index): Curve => {
    const id = `mixed_section${index}`, start: Point = [segment.start[0], segment.start[1], 0], end: Point = [segment.end[0], segment.end[1], 0];
    if (segment.kind === 'line') {
      const along = direction(sub(end, start));
      if (along < 0) return unsupported();
      turns.push({ start: along, end: along, quarters: 0 });
      return { kind: 'curve', id, degree: 1, knots: lineKnots, controlPoints: [start, end], weights: [1, 1] };
    }
    const center: Point = [segment.center[0], segment.center[1], 0], first = sub(start, center), last = sub(end, center);
    const a = direction(first), b = direction(last), quarters = (b - a + 4) % 4;
    if (a < 0 || b < 0 || quarters < 1 || segment.sweep <= 0) return unsupported();
    const radial = (point: Point, along: number): Dyadic => {
      const axis = along % 2, offset = minus(binary64Dyadic(point[axis]), binary64Dyadic(center[axis]));
      return along < 2 ? offset : negative(offset);
    };
    const radius = radial(start, a);
    if (!same(radius, radial(end, b))) return unsupported();
    const cardinalPoint = (along: Point): Point => [
      stored(plus(binary64Dyadic(center[0]), times(radius, binary64Dyadic(along[0]))), refuse),
      stored(plus(binary64Dyadic(center[1]), times(radius, binary64Dyadic(along[1]))), refuse), 0,
    ];
    const points: Point[] = [start], weights = [1], knots = quadraticStart.slice();
    for (let quarter = 0; quarter < quarters; quarter++) {
      const before = directions[(a + quarter) % 4], after = directions[(a + quarter + 1) % 4];
      // Cardinal endpoints make the original circle's tangent intersection exact, without trigonometric residue.
      const handle = cardinalPoint([before[0] + after[0], before[1] + after[1], 0]);
      const next = quarter === quarters - 1 ? end : cardinalPoint(after);
      points.push(handle, next); weights.push(Math.SQRT1_2, 1);
      if (quarter < quarters - 1) knots.push((quarter + 1) / quarters, (quarter + 1) / quarters);
    }
    knots.push(1, 1, 1);
    turns.push({ start: (a + 1) % 4, end: (b + 1) % 4, quarters });
    return { kind: 'curve', id, degree: 2, knots, controlPoints: points, weights };
  });
  let totalTurns = 0;
  for (let i = 0; i < turns.length; i++) {
    const current = turns[i], next = turns[(i + 1) % turns.length], join = (next.start - current.end + 4) % 4;
    if (join > 1) return unsupported();
    totalTurns += current.quarters + join;
  }
  if (totalTurns !== 4) return unsupported();
  // Positive rational weights enclose every whole boundary span in this complete control hull.
  const points = curves.flatMap(curve => curve.controlPoints);
  const left = minAt(points, 0), right = maxAt(points, 0), bottom = minAt(points, 1), top = maxAt(points, 1);
  const width = right - left, height = top - bottom;
  if (!(width > 0 && height > 0)) return unsupported();
  let maximumUvShift = 0;
  const uvCurves = curves.map(curve => withPoles(curve, curve.id, curve.controlPoints.map((point): Point => {
    const values = [left, bottom].map((origin, axis) => {
      const extent = axis === 0 ? width : height, value = (point[axis] - origin) / extent;
      const exact = binary64Dyadic(value);
      if (!(value >= 0 && value <= 1) || exact.k > 8
        || !same(times(exact, minus(binary64Dyadic(axis === 0 ? right : top), binary64Dyadic(origin))), minus(binary64Dyadic(point[axis]), binary64Dyadic(origin)))) return unsupported();
      maximumUvShift = Math.max(maximumUvShift, exact.k);
      return value;
    });
    return [values[0], values[1], 0];
  })));
  const corners: Four<Point> = [[left, bottom, 0], [right, bottom, 0], [right, top, 0], [left, top, 0]];
  const centroid: Point = [...loop.centroid, 0];
  // Only actual span ends witness an initial fold. The tangent handles are outside the material.
  const boundaryPoints = curves.flatMap(curve => curve.controlPoints.filter((_, i) => i % curve.degree === 0));
  return { curves, uvCurves, corners, centroid, radius: maxOf(corners.map(point => len(sub(point, centroid)))),
    minimumWidth: Math.min(width, height), maximumUvShift, boundaryPoints,
    tags: loop.reversed ? tags?.outer.slice().reverse() : tags?.outer };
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
  return section.uvCurves.map(curve => curve.controlPoints.map(([u, v]) => tracks[0].controlPoints.map((_, pole): Point => {
    const result = axes.map(axis => {
      const [a, b, , d] = exact.map(track => track[pole][axis]);
      return stored(plus(a, plus(times(binary64Dyadic(u), minus(b, a)), times(binary64Dyadic(v), minus(d, a)))), refuse);
    });
    return [result[0], result[1], result[2]];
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
    ({ kind: 'curve', id, degree: 1, knots: [lo, lo, hi, hi], controlPoints: [a, b], weights: [1, 1] });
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
    const surface: Surface = { kind: 'surface', id: face + 's', degreeU: curve.degree, degreeV: 5, knotsU: curve.knots, knotsV: knots,
      controlPoints: grids[side], weights: curve.weights.map(weight => tracks[0].weights.map(() => weight)) };
    return { id: face, name: sideName(id, side, section.tags), sense: 'forward', surface, loops: [{ kind: 'outer', uses: [
      use(face + '_pc0', rim('start', side), 'forward', [0, start, 0], [1, start, 0]),
      use(face + '_pc1', seam(next), 'forward', [1, start, 0], [1, end, 0], start, end),
      use(face + '_pc2', rim('end', side), 'reversed', [0, end, 0], [1, end, 0]),
      use(face + '_pc3', seam(side), 'reversed', [0, start, 0], [0, end, 0], start, end),
    ] }] };
  });
  for (const cap of caps) {
    const face = `${id}_${cap}`, sense = cap === 'start' ? 'reversed' : 'forward';
    const atCorner = (side: number) => {
      const points = tracks[side].controlPoints; return points[cap === 'start' ? 0 : points.length - 1];
    };
    const surface: Surface = { kind: 'surface', id: face + 's', degreeU: 1, degreeV: 1, knotsU: lineKnots, knotsV: lineKnots,
      controlPoints: [[atCorner(0), atCorner(3)], [atCorner(1), atCorner(2)]], weights: [[1, 1], [1, 1]] };
    const uses = section.uvCurves.map((curve, side): BrepLoopInput['uses'][number] =>
      ({ edge: rim(cap, side), sense, pcurve: withPoles(curve, face + '_pc' + side, curve.controlPoints) }));
    faces.push({ id: face, name: `${id}.${cap}`, sense, surface, loops: [{ kind: 'outer', uses: cap === 'start' ? uses.reverse() : uses }] });
  }
  return buildBrep({ source: { family: 'sweep-curve', id }, vertices, edges,
    bodies: [{ id, kind: 'solid', shells: [{ id: id + '_shell', faces, closed: true }] }] });
}
