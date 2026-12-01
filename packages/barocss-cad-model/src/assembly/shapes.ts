// O24 (c): what mates read from a part's B-rep beyond the kernel's flat and round faces — spheres and cones (the
// kernel's faceGeometry calls them `other`), straight and circular edges by their persistent names, a flat face's area
// centroid and a round face's extent along its axis. Own TypeScript over the kernel's NURBS evaluation: a surface is a
// sphere when its samples sit at one distance from a least-squares centre; a cone when its two boundary iso-curves are
// circles (or a point, the apex) on one axis with different radii and its samples lie on that cone. Each test is within
// the kernel's linear tolerance at the part's scale; anything else stays unmateable.
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, type Brep } from '@barocss/cad';
import { clean } from '../engine/placement';
import type { FaceTable, MateFace, Vec3 } from './mates';
import { segmentsLength, type CurveSegment } from './pathCurve';

type P = readonly number[];
const sub = (a: P, b: P): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addTo = (a: P, b: P): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: P, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P, b: P): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: P) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: P): Vec3 => scale(a, 1 / len(a));
const snap = (p: P): Vec3 => [clean(p[0]), clean(p[1]), clean(p[2])];
const snapUnit = (p: P): Vec3 => unit([clean(p[0], 1e-12), clean(p[1], 1e-12), clean(p[2], 1e-12)]);
const snapAngle = (x: number) => { const d = x * 180 / Math.PI, r = Math.round(d * 1e6) / 1e6; return Math.abs(d - r) < 1e-9 ? r * Math.PI / 180 : x; };

/** A tolerance for a shape about `size` mm across: the kernel's own linear one (1e-6 relative), at least 1e-7 mm. */
const tolFor = (size: number) => Math.max(1e-7, 1e-6 * size);
type Surface = Extract<Brep['faces'][number]['surface'], { controlPoints: unknown }>;
type Face = Brep['faces'][number];

/** A grid of a surface's points, n × n over its domain (borders included). */
function grid(S: Surface, n: number): Vec3[] {
  const d = surfaceDomain(S), out: Vec3[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const p = evaluateSurface(S, d.u[0] + (d.u[1] - d.u[0]) * i / (n - 1), d.v[0] + (d.v[1] - d.v[0]) * j / (n - 1));
    out.push([p[0], p[1], p[2]]);
  }
  return out;
}
/** The outward normal at the middle of a face (∂u × ∂v by its sense). */
function outwardAt(face: Face, S: Surface): { p: Vec3; n: Vec3 } {
  const d = surfaceDomain(S), u = (d.u[0] + d.u[1]) / 2, v = (d.v[0] + d.v[1]) / 2, du = 1e-6 * (d.u[1] - d.u[0]), dv = 1e-6 * (d.v[1] - d.v[0]);
  const p = evaluateSurface(S, u, v), pu = evaluateSurface(S, u + du, v), pv = evaluateSurface(S, u, v + dv);
  const n = unit(cross(sub(pu, p), sub(pv, p)));
  return { p: [p[0], p[1], p[2]], n: face.sense === 'forward' ? n : scale(n, -1) };
}
/** Solves a 4 × 4 system (Gaussian elimination, partial pivots), or null when singular. */
function solve4(A: number[][], b: number[]): number[] | null {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 4; c++) {
    let piv = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < 4; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 5; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[4] / M[i][i]);
}
/** A sphere through the points (least squares on |p|² = 2c·p + k), or null when they are not on one. */
function sphereThrough(pts: readonly Vec3[]): { c: Vec3; r: number } | null {
  // Centre and scale the fit: a translation must not change the conditioning of |p|².
  const origin = pts[0], size = Math.max(...pts.map(p => len(sub(p, origin))));
  if (!(size > 0)) return null;
  const local = pts.map(p => scale(sub(p, origin), 1 / size));
  const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], b = [0, 0, 0, 0];
  for (const p of local) {
    const row = [2 * p[0], 2 * p[1], 2 * p[2], 1], y = dot(p, p);
    for (let i = 0; i < 4; i++) { b[i] += row[i] * y; for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j]; }
  }
  const x = solve4(A, b); if (!x) return null;
  const centre: Vec3 = [x[0], x[1], x[2]], r2 = x[3] + dot(centre, centre);
  if (!(r2 > 0)) return null;
  const c = addTo(origin, scale(centre, size)), r = Math.sqrt(r2) * size, tol = tolFor(r);
  for (const p of pts) if (Math.abs(len(sub(p, c)) - r) > tol) return null;
  return { c, r };
}
/** A circle through three points (its centre, unit normal by their order, radius), or null when they are in a line. */
function circleThrough(a: P, b: P, c: P): { c: Vec3; n: Vec3; r: number } | null {
  const ab = sub(b, a), ac = sub(c, a), n = cross(ab, ac), nn = dot(n, n);
  if (nn < 1e-24 * Math.max(1, dot(ab, ab) * dot(ac, ac))) return null;
  // (The circumcentre: a + (|ac|² (n × ab) + |ab|² (ac × n)) / 2|n|².)
  const o = addTo(a, scale(addTo(scale(cross(n, ab), dot(ac, ac)), scale(cross(ac, n), dot(ab, ab))), 1 / (2 * nn)));
  return { c: o, n: unit(n), r: len(sub(a, o)) };
}
/** Points all on one circle (centre, unit normal, radius), or all one point (r 0), or null. */
function ringOf(pts: readonly Vec3[]): { c: Vec3; n: Vec3 | null; r: number } | null {
  let span = 0;
  for (const p of pts) span = Math.max(span, len(sub(p, pts[0])));
  if (span <= tolFor(span)) return { c: pts[0], n: null, r: 0 };
  const k = pts.length, circ = circleThrough(pts[0], pts[Math.floor(k / 3)], pts[Math.floor(2 * k / 3)]);
  if (!circ) return null;
  const tol = tolFor(circ.r);
  for (const p of pts) if (Math.abs(len(sub(p, circ.c)) - circ.r) > tol || Math.abs(dot(sub(p, circ.c), circ.n)) > tol) return null;
  return circ;
}
/** An iso-curve's points: along u at v (dir 0) or along v at u (dir 1), n of them. */
function iso(S: Surface, dir: 0 | 1, at: number, n: number): Vec3[] {
  const d = surfaceDomain(S), out: Vec3[] = [], [lo, hi] = dir === 0 ? d.u : d.v;
  for (let i = 0; i < n; i++) { const t = lo + (hi - lo) * i / (n - 1), p = dir === 0 ? evaluateSurface(S, t, at) : evaluateSurface(S, at, t); out.push([p[0], p[1], p[2]]); }
  return out;
}
/** A cone: its two boundary iso-curves one way are circles (or the apex) on one axis with different radii. */
function coneOf(S: Surface): { apex: Vec3; axis: Vec3; half: number } | null {
  const d = surfaceDomain(S);
  for (const dir of [0, 1] as const) {
    const [lo, hi] = dir === 0 ? d.v : d.u, r0 = ringOf(iso(S, dir, lo, 7)), r1 = ringOf(iso(S, dir, hi, 7));
    if (!r0 || !r1 || Math.abs(r0.r - r1.r) <= tolFor(Math.max(r0.r, r1.r))) continue;
    const n = r0.n ?? r1.n; if (!n) continue;
    if (r0.n && r1.n && Math.abs(Math.abs(dot(r0.n, r1.n)) - 1) > 1e-9) continue;
    const along = sub(r1.c, r0.c), h = len(along);
    if (h <= tolFor(h) || len(cross(along, n)) > tolFor(h)) continue;
    // (The apex: where the rule lines meet the axis, past the smaller circle; the axis from it toward the base.)
    const big = r0.r > r1.r ? r0 : r1, small = big === r0 ? r1 : r0, toward = unit(sub(big.c, small.c));
    const apex = sub(small.c, scale(toward, small.r * h / (big.r - small.r))), half = Math.atan2(big.r - small.r, h);
    const tol = tolFor(big.r + h), tan = Math.tan(half);
    let onIt = true;
    for (const p of grid(S, 5)) { const q = sub(p, apex), t = dot(q, toward); if (Math.abs(len(sub(q, scale(toward, t))) - t * tan) > tol) { onIt = false; break; } }
    if (onIt) return { apex, axis: toward, half };
  }
  return null;
}

/** A face the kernel calls `other`, as a sphere or a cone when it is one (in the part's coordinates), else null. */
export function curvedFace(face: Face): MateFace | null {
  if (face.surface.kind === 'facets') return null;
  const S = face.surface as Surface, mid = outwardAt(face, S);
  const s = sphereThrough(grid(S, 5));
  if (s) return { kind: 'sphere', point: snap(s.c), radius: clean(s.r), outer: dot(mid.n, sub(mid.p, s.c)) > 0 };
  const c = coneOf(S);
  if (!c) return null;
  const q = sub(mid.p, c.apex), radial = sub(q, scale(c.axis, dot(q, c.axis)));
  return { kind: 'cone', point: snap(c.apex), axis: snapUnit(c.axis), half: snapAngle(c.half), outer: dot(mid.n, radial) > 0 };
}

/** An edge's points in its own direction: a line's two ends, any other curve `EDGE_SAMPLES` along it. */
const EDGE_SAMPLES = 9;
export function edgePoints(edge: Brep['edges'][number]): Vec3[] {
  const [t0, t1] = curveDomain(edge.curve), straight = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2, n = straight ? 2 : EDGE_SAMPLES, out: Vec3[] = [];
  for (let k = 0; k < n; k++) { const p = evaluateCurve(edge.curve, t0 + (t1 - t0) * k / (n - 1)); out.push([p[0], p[1], p[2]]); }
  return out;
}
/** An edge as a mate reads it: a straight one (start, direction, length) or a circular one (centre, normal, radius, an arc's ends). */
export function edgeShape(pts: readonly Vec3[], closed: boolean): MateFace | null {
  const a = pts[0], b = pts[pts.length - 1], d = sub(b, a), l = len(d), tol = tolFor(l);
  let straight = !closed && l > tol;
  for (let k = 1; straight && k < pts.length - 1; k++) straight = len(cross(sub(pts[k], a), d)) / l <= tol;
  if (straight) return { kind: 'line', point: snap(a), axis: snapUnit(d), length: clean(l) };
  const ring = ringOf(pts);
  if (!ring || !ring.n || ring.r <= tol) return null;
  return { kind: 'circle', point: snap(ring.c), axis: snapUnit(ring.n), radius: clean(ring.r), ...(closed ? {} : { ends: [snap(a), snap(b)] as [Vec3, Vec3] }) };
}
/** A general NURBS B-rep edge (spline / freeform curve) as a mateable `curve` face. */
export function nurbsEdgeShape(edge: Brep['edges'][number], closed: boolean): MateFace | null {
  const c = edge.curve;
  if (!c || c.controlPoints.length < 2) return null;
  const seg: Extract<CurveSegment, { kind: 'nurbs' }> = {
    kind: 'nurbs',
    degree: c.degree,
    knots: [...c.knots],
    controlPoints: c.controlPoints.map(p => [p[0], p[1], p[2]] as Vec3),
    weights: [...c.weights],
  };
  const length = segmentsLength([seg]);
  if (!(length > 1e-7)) return null;
  const p0 = seg.controlPoints[0];
  return { kind: 'curve', point: snap(p0), segments: [seg], ...(closed ? { closed: true } : {}), length: clean(length) };
}
function segmentEnds(seg: CurveSegment): [Vec3, Vec3] {
  if (seg.kind === 'line' || seg.kind === 'arc') return [seg.start, seg.end];
  return [seg.controlPoints[0], seg.controlPoints[seg.controlPoints.length - 1]];
}
function reverseSegment(seg: CurveSegment): CurveSegment {
  if (seg.kind === 'line') return { kind: 'line', start: [...seg.end], end: [...seg.start] };
  if (seg.kind === 'arc') return { ...seg, start: [...seg.end], end: [...seg.start], sweep: -seg.sweep };
  const t0 = seg.knots[0], t1 = seg.knots[seg.knots.length - 1];
  return {
    kind: 'nurbs',
    degree: seg.degree,
    knots: [...seg.knots].reverse().map(k => t0 + t1 - k),
    controlPoints: [...seg.controlPoints].reverse().map(p => [...p] as Vec3),
    weights: [...seg.weights].reverse(),
  };
}
/** An edge's name with its pieces' and faces' piece marks taken off (`n1.bottom|n1.side0#2` → `n1.bottom|n1.side0`), or null for a seam (a face meeting itself). */
export function edgeKey(name: string): string | null {
  const sides = name.split('|').map(s => s.replace(/(#\d+)+$/, ''));
  return sides.length === 2 && sides[0] === sides[1] ? null : sides.join('|');
}
const samePoint = (a: Vec3, b: Vec3, tol: number) => len(sub(a, b)) <= tol;
/** Two pieces of one edge name that are one circle, one line, or one connected curve (merged), or null when they are not. */
export function mergeEdges(x: MateFace, y: MateFace): MateFace | null {
  if (x.kind === 'circle' && y.kind === 'circle') {
    const tol = tolFor(x.radius);
    if (len(sub(x.point, y.point)) > tol || Math.abs(x.radius - y.radius) > tol || Math.abs(Math.abs(dot(x.axis, y.axis)) - 1) > 1e-9) return null;
    if (!x.ends || !y.ends) return null; // Keep ambiguous overlaps under their individual names.
    const ends = dot(x.axis, y.axis) < 0 ? [y.ends[1], y.ends[0]] : y.ends;
    let joined: [Vec3, Vec3];
    if (samePoint(x.ends[1], ends[0], tol)) joined = [x.ends[0], ends[1]];
    else if (samePoint(ends[1], x.ends[0], tol)) joined = [ends[0], x.ends[1]];
    else return null;
    return { kind: 'circle', point: x.point, axis: x.axis, radius: x.radius, ...(samePoint(joined[0], joined[1], tol) ? {} : { ends: joined }) };
  }
  if (x.kind === 'line' && y.kind === 'line') {
    const tol = tolFor(Math.max(x.length, y.length));
    if (Math.abs(Math.abs(dot(x.axis, y.axis)) - 1) > 1e-9 || len(cross(sub(y.point, x.point), x.axis)) > tol) return null;
    const a = dot(sub(y.point, x.point), x.axis), b = a + dot(y.axis, x.axis) * y.length;
    if (Math.min(a, b) > x.length + tol || Math.max(a, b) < -tol) return null;
    const ends = [0, x.length, a, b], lo = Math.min(...ends), hi = Math.max(...ends);
    return { kind: 'line', point: snap(addTo(x.point, scale(x.axis, lo))), axis: x.axis, length: clean(hi - lo) };
  }
  if (x.kind === 'curve' && y.kind === 'curve' && !x.closed && !y.closed) {
    const tol = tolFor(Math.max(x.length, y.length));
    const [xs, xe] = [segmentEnds(x.segments[0])[0], segmentEnds(x.segments[x.segments.length - 1])[1]];
    const [ys, ye] = [segmentEnds(y.segments[0])[0], segmentEnds(y.segments[y.segments.length - 1])[1]];
    let segs: CurveSegment[] | null = null;
    if (samePoint(xe, ys, tol)) segs = [...x.segments, ...y.segments];
    else if (samePoint(ye, xs, tol)) segs = [...y.segments, ...x.segments];
    else if (samePoint(xe, ye, tol)) segs = [...x.segments, ...[...y.segments].reverse().map(reverseSegment)];
    else if (samePoint(xs, ys, tol)) segs = [...[...y.segments].reverse().map(reverseSegment), ...x.segments];
    if (!segs) return null;
    const s0 = segmentEnds(segs[0])[0], s1 = segmentEnds(segs[segs.length - 1])[1];
    return { kind: 'curve', point: snap(s0), segments: segs, ...(samePoint(s0, s1, tol) ? { closed: true } : {}), length: clean(x.length + y.length) };
  }
  return null;
}

/**
 * Detect straight slots and circular-arc slots from B-rep faces (semicircular end walls paired with
 * parallel planar side walls or concentric cylindrical walls). Returns `<featureId>.slot` entries.
 */
export function detectSlotsFromFaces(
  table: FaceTable,
  facePoints: ReadonlyMap<string, readonly Vec3[]>,
): Record<string, Extract<MateFace, { kind: 'slot' }>> {
  type CylEntry = { name: string; feat: string; f: Extract<MateFace, { kind: 'cylinder' }>; pts: readonly Vec3[] };
  type PlaneEntry = { name: string; feat: string; f: Extract<MateFace, { kind: 'plane' }>; pts: readonly Vec3[] };
  const cyls: CylEntry[] = [];
  const planes: PlaneEntry[] = [];
  for (const [name, f] of Object.entries(table)) {
    if (name.startsWith('origin:') || name.startsWith('datum:') || name.includes('|')) continue;
    const dotIdx = name.indexOf('.');
    const feat = dotIdx > 0 ? name.slice(0, dotIdx) : name;
    const pts = facePoints.get(name) ?? [];
    if (f.kind === 'cylinder' && f.span) cyls.push({ name, feat, f, pts });
    else if (f.kind === 'plane') planes.push({ name, feat, f, pts });
  }
  const innerCyls = cyls.filter(c => !c.f.outer);
  const usedCaps = new Set<string>();
  const rawSlots: { feat: string; slot: Extract<MateFace, { kind: 'slot' }> }[] = [];

  const sameAxis = (a: Vec3, b: Vec3) => Math.abs(dot(a, b)) > 1 - 1e-6;
  const alignAxis = (a: Vec3, ref: Vec3): Vec3 => dot(a, ref) >= 0 ? a : scale(a, -1);
  const spanInAxis = (c: CylEntry, ax: Vec3): [number, number] => {
    const sign = dot(c.f.axis, ax) >= 0 ? 1 : -1;
    const base = dot(c.f.point, ax);
    const s0 = base + sign * c.f.span![0], s1 = base + sign * c.f.span![1];
    return [Math.min(s0, s1), Math.max(s0, s1)];
  };
  const sameSpan = (a: [number, number], b: [number, number], tol: number) =>
    Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
  const pointOnZ = (p: Vec3, ax: Vec3, z: number): Vec3 => addTo(p, scale(ax, z - dot(p, ax)));
  const isSemicircle = (c: CylEntry, outwardDir: Vec3, tol: number): boolean => {
    if (!c.pts.length) return false;
    let minD = Infinity, maxD = -Infinity;
    for (const p of c.pts) {
      const v = sub(p, c.f.point);
      const d = dot(v, outwardDir);
      minD = Math.min(minD, d); maxD = Math.max(maxD, d);
    }
    // Semicircle vertices stay on the outward half (dot >= -tol) and reach near +radius.
    return minD >= -tol && maxD >= c.f.radius * 0.5;
  };

  // 1. Arc slots: concentric pair (outer:true R_in, outer:false R_out) + two inner semicircular end caps.
  for (const wallIn of cyls) {
    if (!wallIn.f.outer) continue;
    const ax = wallIn.f.axis;
    const spIn = spanInAxis(wallIn, ax);
    for (const wallOut of innerCyls) {
      if (wallOut.f.radius <= wallIn.f.radius + 1e-4) continue;
      if (!sameAxis(ax, wallOut.f.axis)) continue;
      const spOut = spanInAxis(wallOut, ax);
      const rMid = (wallIn.f.radius + wallOut.f.radius) * 0.5;
      const rSlot = (wallOut.f.radius - wallIn.f.radius) * 0.5;
      const tol = Math.max(1e-3, 1e-3 * Math.max(rMid, rSlot));
      if (!sameSpan(spIn, spOut, tol)) continue;
      const cDelta = sub(wallOut.f.point, wallIn.f.point);
      const cPerp = sub(cDelta, scale(ax, dot(cDelta, ax)));
      if (len(cPerp) > tol) continue;
      const origin = pointOnZ(wallIn.f.point, ax, spIn[0]);
      // Find two semicircular end caps with radius ≈ rSlot at distance rMid from origin.
      const caps = innerCyls.filter(c => {
        if (c === wallOut || usedCaps.has(c.name)) return false;
        if (!sameAxis(ax, c.f.axis) || Math.abs(c.f.radius - rSlot) > tol) return false;
        if (!sameSpan(spanInAxis(c, ax), spIn, tol)) return false;
        const p = pointOnZ(c.f.point, ax, spIn[0]);
        return Math.abs(len(sub(p, origin)) - rMid) <= tol;
      });
      if (caps.length < 2) continue;
      // Pick the two caps belonging to the same feature if possible, else first valid pair.
      const ordered = [...caps].sort((a, b) => (a.feat === wallIn.feat ? 0 : 1) - (b.feat === wallIn.feat ? 0 : 1));
      const c1 = ordered[0], c2 = ordered[1];
      const p1 = pointOnZ(c1.f.point, ax, spIn[0]), p2 = pointOnZ(c2.f.point, ax, spIn[0]);
      if (len(sub(p2, p1)) <= tol) continue;
      const e0 = unit(sub(p1, origin)), e1 = cross(ax, e0);
      const v2 = unit(sub(p2, origin));
      let ccw = Math.atan2(dot(v2, e1), dot(v2, e0));
      if (ccw <= 1e-12) ccw += 2 * Math.PI;
      // Use outer wall vertices to determine whether the slot spans CCW (+ccw) or CW (-(2π - ccw)).
      let ccwHits = 0, cwHits = 0;
      for (const pt of wallOut.pts) {
        const rel = sub(pointOnZ(pt, ax, spIn[0]), origin);
        if (len(rel) < 1e-9) continue;
        let a = Math.atan2(dot(rel, e1), dot(rel, e0));
        if (a < 0) a += 2 * Math.PI;
        if (a > 1e-3 && a < ccw - 1e-3) ccwHits++;
        else if (a > ccw + 1e-3 && a < 2 * Math.PI - 1e-3) cwHits++;
      }
      const sweep = cwHits > ccwHits ? -(2 * Math.PI - ccw) : ccw;
      const slotSpan: [number, number] = [0, clean(spIn[1] - spIn[0])];
      usedCaps.add(c1.name); usedCaps.add(c2.name);
      rawSlots.push({
        feat: c1.feat,
        slot: {
          kind: 'slot',
          slotKind: 'arc',
          point: snap(p1),
          end: snap(p2),
          axis: snapUnit(ax),
          radius: clean(rSlot),
          length: clean(rMid * Math.abs(sweep)),
          center: snap(origin),
          arcRadius: clean(rMid),
          sweep,
          span: slotSpan,
        },
      });
    }
  }

  // 2. Straight slots: two inner semicircular end caps + two parallel planar side walls.
  for (let i = 0; i < innerCyls.length; i++) {
    const c1 = innerCyls[i];
    if (usedCaps.has(c1.name)) continue;
    const ax = c1.f.axis;
    const sp1 = spanInAxis(c1, ax);
    for (let j = i + 1; j < innerCyls.length; j++) {
      const c2 = innerCyls[j];
      if (usedCaps.has(c2.name)) continue;
      if (!sameAxis(ax, c2.f.axis)) continue;
      const r = c1.f.radius;
      const tol = Math.max(1e-3, 1e-3 * r);
      if (Math.abs(c2.f.radius - r) > tol) continue;
      if (!sameSpan(sp1, spanInAxis(c2, ax), tol)) continue;
      const p1 = pointOnZ(c1.f.point, ax, sp1[0]);
      const p2 = pointOnZ(c2.f.point, ax, sp1[0]);
      const diff = sub(p2, p1), dist = len(diff);
      if (dist <= tol) continue;
      const u = scale(diff, 1 / dist);
      // Both cylinders must be outward semicircles facing away from the slot interior.
      if (!isSemicircle(c1, scale(u, -1), tol) || !isSemicircle(c2, u, tol)) continue;
      const n = cross(ax, u);
      let hasPosWall = false, hasNegWall = false;
      for (const pl of planes) {
        const pn = alignAxis(pl.f.normal, n);
        if (len(cross(pn, n)) > 1e-4) continue;
        // Signed offset of plane from centerline along +n.
        const signedDist = dot(sub(pl.f.point, p1), n);
        if (Math.abs(Math.abs(signedDist) - r) > tol) continue;
        // Check that plane points span the centerline segment and overlap the axial span.
        let minU = Infinity, maxU = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const pt of pl.pts) {
          const along = dot(sub(pt, p1), u), zz = dot(pt, ax);
          minU = Math.min(minU, along); maxU = Math.max(maxU, along);
          minZ = Math.min(minZ, zz); maxZ = Math.max(maxZ, zz);
        }
        if (minU > tol || maxU < dist - tol || maxZ < sp1[0] + tol || minZ > sp1[1] - tol) continue;
        if (signedDist > 0) hasPosWall = true;
        else hasNegWall = true;
      }
      if (!hasPosWall || !hasNegWall) continue;
      usedCaps.add(c1.name); usedCaps.add(c2.name);
      const slotSpan: [number, number] = [0, clean(sp1[1] - sp1[0])];
      rawSlots.push({
        feat: c1.feat,
        slot: {
          kind: 'slot',
          slotKind: 'straight',
          point: snap(p1),
          end: snap(p2),
          axis: snapUnit(ax),
          radius: clean(r),
          length: clean(dist),
          span: slotSpan,
        },
      });
      break;
    }
  }

  const out: Record<string, Extract<MateFace, { kind: 'slot' }>> = {};
  const counts = new Map<string, number>();
  for (const { feat, slot } of rawSlots) {
    const k = (counts.get(feat) ?? 0) + 1;
    counts.set(feat, k);
    out[k === 1 ? `${feat}.slot` : `${feat}.slot#${k}`] = slot;
  }
  return out;
}

/** A loop's points in order (each coedge's edge points, reversed when it runs backward). */
export function loopCurves(loop: Brep['loops'][number], coedges: ReadonlyMap<string, Brep['coedges'][number]>, edgePts: ReadonlyMap<string, Vec3[]>): Vec3[][] {
  const out: Vec3[][] = [];
  for (const cid of loop.coedges) {
    const c = coedges.get(cid)!, pts = edgePts.get(c.edge) ?? [];
    out.push(c.sense === 'forward' ? pts : [...pts].reverse());
  }
  return out;
}
/** A flat region's area and first moment about the origin, from its loops' points (outer loops add, inner ones take away). */
export function planeMoment(loops: readonly { curves: readonly Vec3[][]; outer: boolean }[], n: Vec3): { area: number; moment: Vec3 } | null {
  let area = 0, moment: Vec3 = [0, 0, 0];
  for (const l of loops) {
    let a = 0, m: Vec3 = [0, 0, 0];
    const pts = l.curves.flat(), p0 = pts[0];
    for (let k = 1; k + 1 < pts.length; k++) {
      const t = dot(cross(sub(pts[k], p0), sub(pts[k + 1], p0)), n) / 2;
      a += t; m = addTo(m, scale(addTo(addTo(p0, pts[k]), pts[k + 1]), t / 3));
    }
    for (const curve of l.curves) {
      const shape = edgeShape(curve, len(sub(curve[0], curve[curve.length - 1])) <= 1e-7);
      if (!shape) return null; // A general curve has no certified area centroid here.
      if (shape.kind !== 'circle') continue;
      // Replace each circular polyline's fan by its analytic sector, including its first moment.
      let theta = 0, fanArea = 0, fanMoment: Vec3 = [0, 0, 0];
      for (let k = 0; k + 1 < curve.length; k++) {
        const u = sub(curve[k], shape.point), v = sub(curve[k + 1], shape.point), cr = dot(n, cross(u, v));
        theta += Math.atan2(cr, dot(u, v)); fanArea += cr / 2;
        fanMoment = addTo(fanMoment, scale(addTo(u, v), cr / 6));
      }
      const delta = shape.radius ** 2 * theta / 2 - fanArea;
      const sectorMoment = scale(cross(n, sub(curve[0], curve[curve.length - 1])), shape.radius ** 2 / 3);
      a += delta; m = addTo(m, addTo(scale(shape.point, delta), sub(sectorMoment, fanMoment)));
    }
    // (A loop's sense is its own: outer loops count positive, inner ones negative, whichever way they run.)
    const s = (l.outer ? 1 : -1) * (a < 0 ? -1 : 1);
    area += s * a; moment = addTo(moment, scale(m, s));
  }
  return { area, moment };
}
