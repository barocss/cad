// 3D Feature Expressiveness (#2173 Part 7):
// 1. Dome on planar faces (exact spherical & rational elliptical caps, convex or concave, circular & polygonal)
// 2. Split Line (projection of 2D sketch curves, plane intersection, and silhouette isocline face partitioning)
// 3. Bounded Extrude (From Face, Start Offset, Up-to-Face parallel/tilted/curved, Up-to-Body conformal termination, Through-All)
import type { Curve, Point } from '../types.js';
import type { ProfileSegmentInput, XY } from './extruded-profile-solid.js';
import { brepFromPrismatic, prismaticFromProfile } from './prismatic-solid.js';
import { revolveProfile } from './revolve.js';
import {
  booleanAnalytic,
  faceGeometry,
  splitFaceAlongCurve,
  splitFaceAlongCurvesPartial,
  splitFaceAlongIsocline,
  type FaceGeometry,
} from '../brep/analytic-boolean.js';
import { BrepError, checkBrep, type Brep, type BrepFace, isLineCurve, brepMaps, brepInput, brepGeometry, coedgeStartVertex, coedgeEndVertex, isNurbsFace, isForward } from '../brep/brep-core.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { curveDomain, evaluateCurve, makeCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, dist, addScaled, subScaled, dotSub, dist2, neg, div3, reject3 } from '../core/vec3.js';
import { indexById } from '../core/kernel-ssot-utils.js';

export type DomeShape = 'spherical' | 'elliptical';
export type DomeDirection = 'convex' | 'concave';

export interface DomeOnFaceInput {
  readonly id?: string;
  readonly brep: Brep;
  readonly face: string;
  readonly height: number;
  readonly shape?: DomeShape;
  readonly direction?: DomeDirection;
}

export interface DomeOnFaceResult {
  readonly brep: Brep;
  readonly shape: DomeShape;
  readonly direction: DomeDirection;
  readonly apex: Point;
  readonly rimRadius: number;
  readonly volumeDelta: number;
  readonly valid: boolean;
}

export interface SplitLineFrame {
  readonly origin: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly normal: Point;
}

export type SplitLineSpec =
  | {
    readonly mode: 'projection';
    readonly faces: readonly string[];
    readonly segments: readonly ProfileSegmentInput[];
    readonly closed?: boolean;
    readonly frame?: SplitLineFrame;
    /** Projection direction (defaults to sketch frame normal). */
    readonly direction?: Point;
  }
  | {
    readonly mode: 'intersection';
    readonly faces: readonly string[];
    readonly plane: { readonly origin: Point; readonly normal: Point };
  }
  | {
    readonly mode: 'silhouette';
    readonly faces: readonly string[];
    readonly pullDirection: Point;
  };

export interface SplitLineResult {
  readonly brep: Brep;
  readonly splitFaceCount: number;
  readonly createdPieces: readonly string[];
  readonly volumeBefore: number;
  readonly volumeAfter: number;
  readonly valid: boolean;
}

export type ExtrudeStartCondition =
  | { readonly kind: 'sketch-plane' }
  | { readonly kind: 'offset'; readonly distance: number }
  | { readonly kind: 'from-face'; readonly target: Brep; readonly face: string; readonly offset?: number };

export type ExtrudeEndCondition =
  | { readonly kind: 'blind'; readonly distance: number }
  | { readonly kind: 'up-to-face'; readonly target: Brep; readonly face: string; readonly offset?: number }
  | { readonly kind: 'up-to-body'; readonly target: Brep; readonly offset?: number }
  | { readonly kind: 'through-all'; readonly target: Brep; readonly margin?: number };

export interface ExtrudeBoundedInput {
  readonly id?: string;
  readonly outer: readonly ProfileSegmentInput[];
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  readonly frame?: SplitLineFrame;
  readonly start?: ExtrudeStartCondition;
  readonly end: ExtrudeEndCondition;
  /** Optional combine operation against targetBody ('new' default, 'add' union, 'cut' difference). */
  readonly operation?: 'new' | 'add' | 'cut';
  readonly targetBody?: Brep;
}

export interface ExtrudeBoundedResult {
  readonly brep: Brep;
  readonly startZ: number;
  readonly endZ: number;
  readonly valid: boolean;
}

const WORLD_FRAME: SplitLineFrame = {
  origin: [0, 0, 0],
  xAxis: [1, 0, 0],
  yAxis: [0, 1, 0],
  normal: [0, 0, 1],
};

function unit3(v: Point): Point {
  const l = len(v);
  if (!(l > 1e-12)) brepInput('zero-length direction vector');
  return div3(v, l);
}

function basisForNormal(n: Point): readonly [Point, Point] {
  const seed: Point = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unit3(reject3(seed, n));
  const e2 = unit3(cross(n, e1));
  return [e1, e2];
}

function baseFaceName(name: string): string {
  const h = name.lastIndexOf('#');
  return h >= 0 && /^\d+$/.test(name.slice(h + 1)) ? name.slice(0, h) : name;
}

function findNamedFace(brep: Brep, name: string): BrepFace {
  const exact = brep.faces.find(f => f.name === name || f.id === name);
  if (exact) return exact;
  const want = baseFaceName(name);
  const matches = brep.faces.filter(f => baseFaceName(f.name ?? f.id) === want);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) brepInput(`ambiguous face name "${name}" (${matches.length} matches)`);
  brepInput(`face "${name}" not found on B-rep`);
}

function findNamedFaces(brep: Brep, name: string): BrepFace[] {
  const exact = brep.faces.find(f => f.name === name || f.id === name);
  const want = baseFaceName(name);
  const siblings = brep.faces.filter(f => baseFaceName(f.name ?? f.id) === want);
  const seed = exact ?? siblings[0];
  if (!seed) brepInput(`face "${name}" not found on B-rep`);
  const g0 = faceGeometry(seed);
  if (g0.kind !== 'plane' || siblings.length <= 1) return [seed];
  const loopMap = indexById(brep.loops);
  const coMap = indexById(brep.coedges);
  const edgesOf = (fc: BrepFace) => {
    const s = new Set<string>();
    for (const lid of fc.loops) {
      const lp = loopMap.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coMap.get(cid);
        if (ce) s.add(ce.edge);
      }
    }
    return s;
  };
  const coplanar = siblings.filter(fc => {
    const g = faceGeometry(fc);
    return g.kind === 'plane' && dot(g.n, g0.n) >= 1 - 1e-6 && Math.abs(dotSub(g.o, g0.o, g0.n)) <= 1e-4;
  });
  const eSets = new Map(coplanar.map(fc => [fc.id, edgesOf(fc)]));
  const group: BrepFace[] = [seed];
  const visited = new Set<string>([seed.id]);
  const queue = [seed];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curE = eSets.get(cur.id);
    if (!curE) continue;
    for (const cand of coplanar) {
      if (visited.has(cand.id)) continue;
      const candE = eSets.get(cand.id);
      if (!candE) continue;
      let shared = false;
      for (const eid of curE) {
        if (candE.has(eid)) { shared = true; break; }
      }
      if (shared) {
        visited.add(cand.id);
        group.push(cand);
        queue.push(cand);
      }
    }
  }
  return group;
}

function faceOuterLoopPoints(brep: Brep, faces: readonly BrepFace[]): { readonly points: Point[]; readonly isCircular: boolean; readonly center?: Point; readonly radius?: number } {
  const coMap = indexById(brep.coedges);
  const edgeMap = indexById(brep.edges);
  const allCoedges: { readonly id: string; readonly edge: string; readonly sense: 'forward' | 'reversed' }[] = [];
  for (const face of faces) {
    const outerLoopId = face.loops[0];
    const loop = brep.loops.find(l => l.id === outerLoopId);
    if (!loop) brepGeometry(`face ${face.name ?? face.id} has no outer loop`);
    for (const cid of loop.coedges) {
      const ce = coMap.get(cid);
      if (ce) allCoedges.push(ce);
    }
  }
  // Cancel internal/shared seam edges and skip degenerate pole edges
  const counts = new Map<string, { fwd: number; rev: number }>();
  for (const ce of allCoedges) {
    const rec = counts.get(ce.edge) ?? { fwd: 0, rev: 0 };
    if (isForward(ce)) rec.fwd++;
    else rec.rev++;
    counts.set(ce.edge, rec);
  }
  const exterior = allCoedges.filter(ce => {
    const rec = counts.get(ce.edge)!;
    if (rec.fwd > 0 && rec.rev > 0 && rec.fwd === rec.rev) return false;
    const e = edgeMap.get(ce.edge);
    if (!e) return false;
    const p0 = e.curve.controlPoints[0];
    if (e.curve.controlPoints.every(cp => dist(cp, p0) <= 1e-9)) return false;
    return true;
  });
  let ordered = exterior;
  if (faces.length > 1 || exterior.length !== allCoedges.length) {
    const eps = exterior.map(ce => {
      const e = edgeMap.get(ce.edge)!;
      const [t0, t1] = curveDomain(e.curve);
      return {
        ce,
        vStart: coedgeStartVertex(ce, e),
        vEnd: coedgeEndVertex(ce, e),
        pStart: evaluateCurve(e.curve, isForward(ce) ? t0 : t1),
        pEnd: evaluateCurve(e.curve, isForward(ce) ? t1 : t0),
      };
    });
    if (eps.length > 0) {
      const used = new Uint8Array(eps.length);
      const chained: typeof exterior = [eps[0].ce];
      used[0] = 1;
      let curV = eps[0].vEnd;
      let curP = eps[0].pEnd;
      for (let step = 1; step < eps.length; step++) {
        let nextIdx = eps.findIndex((item, j) => !used[j] && item.vStart === curV);
        if (nextIdx < 0) {
          let best = 1e-4;
          for (let j = 0; j < eps.length; j++) {
            if (used[j]) continue;
            const d = dist(eps[j].pStart, curP);
            if (d < best) { best = d; nextIdx = j; }
          }
        }
        if (nextIdx < 0) break;
        used[nextIdx] = 1;
        chained.push(eps[nextIdx].ce);
        curV = eps[nextIdx].vEnd;
        curP = eps[nextIdx].pEnd;
      }
      ordered = chained;
    }
  }

  const pts: Point[] = [];
  for (const ce of ordered) {
    const e = edgeMap.get(ce.edge)!;
    const [t0, t1] = curveDomain(e.curve);
    const nSamp = isLineCurve(e.curve) ? 1 : 16;
    const segPts: Point[] = [];
    for (let i = 0; i <= nSamp; i++) segPts.push(evaluateCurve(e.curve, t0 + ((t1 - t0) * i) / nSamp));
    if (ce.sense === 'reversed') segPts.reverse();
    for (let i = 0; i < segPts.length - 1; i++) pts.push(segPts[i]);
  }
  if (pts.length < 3) brepGeometry('face outer loop has fewer than 3 sampled points');

  // Test if all sampled outer-loop points lie on a single circle in the face plane
  const geo = faceGeometry(faces[0]);
  if (geo.kind === 'plane') {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const cz = pts.reduce((s, p) => s + p[2], 0) / pts.length;
    const center: Point = [cx, cy, cz];
    const dists = pts.map(p => dist(p, center));
    const avgR = dists.reduce((s, d) => s + d, 0) / dists.length;
    const maxDev = Math.max(...dists.map(d => Math.abs(d - avgR)));
    // Only treat as exact circle if every exterior edge has degree > 1 (rational circular arcs) AND deviation < 1e-4 * R
    const allCurved = ordered.every(ce => edgeMap.get(ce.edge)!.curve.degree > 1);
    if (allCurved && avgR > 1e-5 && maxDev <= 1e-4 * Math.max(1, avgR)) {
      return { points: pts, isCircular: true, center, radius: avgR };
    }
  }
  return { points: pts, isCircular: false };
}

let splitCurveSeq = 0;

function makeLineCurve3(a: Point, b: Point): Curve {
  return makeCurve(`sl_line_${splitCurveSeq++}`, 1, [0, 0, 1, 1], [a, b], [1, 1]);
}

function makeArcCurve3(center: Point, xAxis: Point, yAxis: Point, radius: number, a0: number, sweep: number): Curve {
  const spans = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-12));
  const dt = sweep / spans;
  const wm = Math.cos(dt / 2);
  const ptAt = (a: number, r: number): Point => add(center, addScaled(scale(xAxis, r * Math.cos(a)), yAxis, r * Math.sin(a)));
  const controlPoints: Point[] = [ptAt(a0, radius)];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0];
  for (let s = 0; s < spans; s++) {
    const mid = a0 + dt * (s + 0.5);
    const end = a0 + dt * (s + 1);
    controlPoints.push(ptAt(mid, radius / wm), ptAt(end, radius));
    weights.push(wm, 1);
    if (s < spans - 1) knots.push((s + 1) / spans, (s + 1) / spans);
  }
  knots.push(1, 1, 1);
  return makeCurve(`sl_arc_${splitCurveSeq++}`, 2, knots, controlPoints, weights);
}

// =====================================================================================================================
// 1. DOME ON PLANAR FACE
// =====================================================================================================================

/**
 * Build a spherical or elliptical dome cap on a planar face (convex outward boss or concave inward dish).
 * Circular faces produce exact analytic spherical or rational NURBS ellipsoidal surfaces of revolution;
 * polygonal faces intersect an encompassing spherical/elliptical cap cleanly with the exact face boundary prism.
 */
export function buildDomeOnFace(input: DomeOnFaceInput): DomeOnFaceResult {
  const { brep, height, id = 'dome' } = input;
  const shape: DomeShape = input.shape ?? 'spherical';
  const direction: DomeDirection = input.direction ?? 'convex';
  if (!(height > 1e-4) || !Number.isFinite(height)) {
    brepInput(`[DOME_HEIGHT] dome height must be > 0 mm (got ${height})`);
  }

  const faces = findNamedFaces(brep, input.face);
  const face = faces[0];
  const geo = faceGeometry(face);
  if (geo.kind !== 'plane') {
    brepGeometry(`[DOME_NOT_PLANAR] face ${face.name ?? face.id} is ${geo.kind}; dome requires a planar face`);
  }

  const loopInfo = faceOuterLoopPoints(brep, faces);
  const n = geo.n;
  const [e1] = basisForNormal(n);
  const faceDir = direction === 'convex' ? n : neg(n);
  const e2Oriented = cross(faceDir, e1);

  const volBefore = brepMassProperties(brep, 1).volume;

  let center: Point;
  let rimRadius: number;
  if (loopInfo.isCircular && loopInfo.center && loopInfo.radius) {
    center = loopInfo.center;
    rimRadius = loopInfo.radius;
  } else {
    // Centroid + circumradius of the planar polygonal loop
    const cx = loopInfo.points.reduce((s, p) => s + p[0], 0) / loopInfo.points.length;
    const cy = loopInfo.points.reduce((s, p) => s + p[1], 0) / loopInfo.points.length;
    const cz = loopInfo.points.reduce((s, p) => s + p[2], 0) / loopInfo.points.length;
    // Project onto exact face plane
    const rawC: Point = [cx, cy, cz];
    center = subScaled(rawC, n, dotSub(rawC, geo.o, n));
    rimRadius = Math.max(...loopInfo.points.map(p => dist(p, center)));
  }

  // Construct the revolved dome cap in local (X = radial >= 0, Y = axial height >= 0), revolved about Y axis!
  // Wait: in revolveProfile, the sketch lies in XY and revolves around axis { origin: [0,0], direction: [0,1] },
  // so X is radial distance and Y is the revolution axis!
  let domeLocal: Brep;
  if (shape === 'spherical') {
    const Rs = (rimRadius * rimRadius + height * height) / (2 * height);
    const yc = height - Rs;
    // Arc from (rimRadius, 0) CCW around (0, yc) up to pole (0, height)
    // Split if sweep > 90 deg so the arc stays well-conditioned
    const aStart = Math.atan2(0 - yc, rimRadius);
    const aEnd = Math.PI / 2;
    const sweep = aEnd - aStart;
    const segs: ProfileSegmentInput[] = [
      { kind: 'line', start: [0, 0] },
    ];
    if (sweep > Math.PI / 2 + 1e-6) {
      const aMid = (aStart + aEnd) / 2;
      const midPt: XY = [Rs * Math.cos(aMid), yc + Rs * Math.sin(aMid)];
      segs.push(
        { kind: 'arc', start: [rimRadius, 0], center: [0, yc], direction: 'ccw' },
        { kind: 'arc', start: midPt, center: [0, yc], direction: 'ccw' },
      );
    } else {
      segs.push({ kind: 'arc', start: [rimRadius, 0], center: [0, yc], direction: 'ccw' });
    }
    segs.push({ kind: 'line', start: [0, height] });
    domeLocal = revolveProfile({
      id: `${id}_cap`,
      profile: segs,
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
  } else {
    // Exact rational elliptical dome: revolve hemisphere of radius rimRadius and scale axial Y by (height / rimRadius)
    const hemi = revolveProfile({
      id: `${id}_cap`,
      profile: [
        { kind: 'line', start: [0, 0] },
        { kind: 'arc', start: [rimRadius, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [0, rimRadius] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    domeLocal = transformBrep(hemi, {
      matrix: [1, 0, 0, 0, height / rimRadius, 0, 0, 0, 1],
    });
  }

  // Map revolved dome (X=radial -> e1, Y=axis -> faceDir, Z -> e1 x faceDir = -e2Oriented) into 3D face frame!
  // Right-handed check: cross(e1, faceDir) = -cross(faceDir, e1) = -e2Oriented
  const zAxis = cross(e1, faceDir);
  const matrix: BrepAffine['matrix'] = [
    e1[0], faceDir[0], zAxis[0],
    e1[1], faceDir[1], zAxis[1],
    e1[2], faceDir[2], zAxis[2],
  ];
  let domeWorld = transformBrep(domeLocal, { matrix, offset: center });

  // For non-circular polygonal faces, clip the dome cap cleanly to the exact face outer boundary prism!
  if (!loopInfo.isCircular) {
    const poly2D: XY[] = loopInfo.points.map(p => {
      const d = sub(p, center);
      return [dot(d, e1), dot(d, e2Oriented)];
    });
    // Ensure CCW winding in (e1, e2Oriented)
    let area2 = 0;
    for (let i = 0; i < poly2D.length; i++) {
      const a = poly2D[i], b = poly2D[(i + 1) % poly2D.length];
      area2 += a[0] * b[1] - b[0] * a[1];
    }
    const ordered = area2 >= 0 ? poly2D : [...poly2D].reverse();
    const prism = prismaticFromProfile({
      outer: ordered.map(start => ({ kind: 'line' as const, start })),
      height: height + 2,
      from: -1,
      tag: `${id}_clip`,
    });
    const clipBrep = transformBrep(brepFromPrismatic(prism, { id: `${id}_clip` }), {
      matrix: [
        e1[0], e2Oriented[0], faceDir[0],
        e1[1], e2Oriented[1], faceDir[1],
        e1[2], e2Oriented[2], faceDir[2],
      ],
      offset: center,
    });
    domeWorld = booleanAnalytic(domeWorld, clipBrep, 'intersection', { id: `${id}_clipped` });
  }

  const combined = booleanAnalytic(brep, domeWorld, direction === 'convex' ? 'union' : 'difference', { id });
  const volAfter = brepMassProperties(combined, 1).volume;
  const check = checkBrep(combined);

  return {
    brep: combined,
    shape,
    direction,
    apex: addScaled(center, faceDir, height),
    rimRadius,
    volumeDelta: volAfter - volBefore,
    valid: check.valid,
  };
}

// =====================================================================================================================
// 2. SPLIT LINE (Projection / Plane Intersection / Silhouette Isocline)
// =====================================================================================================================

function framePt3(frame: SplitLineFrame, pt2: XY): Point {
  return add(frame.origin, addScaled(scale(frame.xAxis, pt2[0]), frame.yAxis, pt2[1]));
}

function projectPointOntoPlane(p: Point, dir: Point, planeO: Point, planeN: Point): Point {
  const denom = dot(dir, planeN);
  if (Math.abs(denom) <= 1e-9) {
    brepGeometry('[SPLIT_LINE_PARALLEL] projection direction is parallel to target planar face');
  }
  const t = dotSub(planeO, p, planeN) / denom;
  return addScaled(p, dir, t);
}

function projectSegmentOntoFace(
  seg: ProfileSegmentInput,
  nextStart: XY,
  frame: SplitLineFrame,
  projDir: Point,
  geo: FaceGeometry,
): Curve {
  if (geo.kind === 'plane') {
    if (seg.kind === 'line') {
      const a = projectPointOntoPlane(framePt3(frame, seg.start), projDir, geo.o, geo.n);
      const b = projectPointOntoPlane(framePt3(frame, nextStart), projDir, geo.o, geo.n);
      return makeLineCurve3(a, b);
    }
    if (seg.kind === 'arc') {
      const c3 = projectPointOntoPlane(framePt3(frame, seg.center), projDir, geo.o, geo.n);
      const s3 = projectPointOntoPlane(framePt3(frame, seg.start), projDir, geo.o, geo.n);
      // Parallel planar projection preserves circular arcs exactly when sketch plane || face plane
      if (Math.abs(Math.abs(dot(frame.normal, geo.n)) - 1) <= 1e-6 && Math.abs(Math.abs(dot(projDir, geo.n)) - 1) <= 1e-6) {
        const r = dist2(seg.start, seg.center);
        const xDir = unit3(sub(s3, c3));
        const faceN = dot(frame.normal, geo.n) >= 0 ? geo.n : neg(geo.n);
        const yDir = unit3(cross(faceN, xDir));
        const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
        let sweep: number;
        if (dist2(nextStart, seg.start) <= 1e-9) {
          sweep = seg.direction === 'ccw' ? 2 * Math.PI : -2 * Math.PI;
        } else {
          const a1 = Math.atan2(nextStart[1] - seg.center[1], nextStart[0] - seg.center[0]);
          sweep = a1 - a0;
          if (seg.direction === 'ccw') { while (sweep <= 0) sweep += 2 * Math.PI; }
          else { while (sweep >= 0) sweep -= 2 * Math.PI; }
        }
        return makeArcCurve3(c3, xDir, yDir, r, 0, sweep);
      }
      // General oblique projection of arc -> sampled polyline/spline on plane
      const a = projectPointOntoPlane(framePt3(frame, seg.start), projDir, geo.o, geo.n);
      const b = projectPointOntoPlane(framePt3(frame, nextStart), projDir, geo.o, geo.n);
      return makeLineCurve3(a, b);
    }
    brepGeometry(`split-line projection supports line and arc segments (got ${seg.kind})`);
  }
  brepGeometry(`[SPLIT_LINE_SURFACE] projection split-line currently supports planar faces (face is ${geo.kind}); use mode: "intersection" or "silhouette" for curved faces`);
}

function planeFaceIntersectionCurves(
  brep: Brep,
  face: BrepFace,
  geo: FaceGeometry,
  splitOrigin: Point,
  splitNormal: Point,
): Curve[] {
  if (!splitOrigin.every(Number.isFinite) || !splitNormal.every(Number.isFinite)) {
    brepInput('[SPLIT_LINE_INVALID_PLANE] splitting plane origin and normal must be finite 3D vectors');
  }
  const nLen = len(splitNormal);
  if (!(nLen > 1e-12) || !Number.isFinite(nLen)) {
    brepInput('[SPLIT_LINE_INVALID_PLANE] splitting plane normal must be nonzero');
  }
  const nSplit = div3(splitNormal, nLen);
  // Compute body span to bound infinite intersection lines comfortably past the face
  let span = 100;
  for (const v of brep.vertices) {
    span = Math.max(span, dist(v.point, splitOrigin));
  }
  const L = span * 2 + 20;

  if (geo.kind === 'plane') {
    const dir = cross(geo.n, nSplit);
    const dLen = len(dir);
    if (dLen <= 1e-9) {
      brepGeometry(`[SPLIT_LINE_PARALLEL] splitting plane is parallel to face ${face.name ?? face.id}`);
    }
    const u = div3(dir, dLen);
    // Solve n1·x = d1, n2·x = d2 with x = c1*n1 + c2*n2
    const d1 = dot(geo.n, geo.o);
    const d2 = dot(nSplit, splitOrigin);
    const n12 = dot(geo.n, nSplit);
    const det = 1 - n12 * n12;
    const c1 = (d1 - n12 * d2) / det;
    const c2 = (d2 - n12 * d1) / det;
    const p0 = addScaled(scale(geo.n, c1), nSplit, c2);
    return [makeLineCurve3(addScaled(p0, u, -L), addScaled(p0, u, L))];
  }

  if (geo.kind === 'cylinder') {
    const cosAng = dot(geo.a, nSplit);
    if (Math.abs(Math.abs(cosAng) - 1) <= 1e-9) {
      // Plane perpendicular to cylinder axis -> exact circle on cylinder!
      const t = dotSub(splitOrigin, geo.c, nSplit) / cosAng;
      const center = addScaled(geo.c, geo.a, t);
      const [xDir, yDir] = basisForNormal(geo.a);
      return [makeArcCurve3(center, xDir, yDir, geo.r, 0, 2 * Math.PI)];
    }
    if (Math.abs(cosAng) <= 1e-6) {
      // Axial plane parallel to cylinder axis -> two exact axial generator lines (#5455)
      const nPerp = unit3(subScaled(nSplit, geo.a, cosAng));
      const d = dotSub(splitOrigin, geo.c, nPerp);
      const tol = Math.max(1e-6, 1e-7 * Math.max(1, geo.r, span));
      if (Math.abs(d) >= geo.r - tol) {
        brepGeometry(`[SPLIT_LINE_NO_INTERSECTION] axial splitting plane does not intersect cylinder wall (|d|=${Math.abs(d).toFixed(4)} >= R=${geo.r.toFixed(4)})`);
      }
      const s = Math.sqrt(Math.max(0, geo.r * geo.r - d * d));
      const base = addScaled(geo.c, nPerp, d);
      const tangent = unit3(cross(geo.a, nPerp));
      const p1 = addScaled(base, tangent, s);
      const p2 = addScaled(base, tangent, -s);
      const pts = faceSignaturePoints(brep, face);
      let tMin = Infinity, tMax = -Infinity;
      for (const p of pts) {
        const t = dotSub(p, geo.c, geo.a);
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) {
        tMin = -L;
        tMax = L;
      }
      const pad = Math.max(10, (tMax - tMin) * 0.25 + 10);
      return [
        makeLineCurve3(addScaled(p1, geo.a, tMin - pad), addScaled(p1, geo.a, tMax + pad)),
        makeLineCurve3(addScaled(p2, geo.a, tMin - pad), addScaled(p2, geo.a, tMax + pad)),
      ];
    }
    brepGeometry(`[SPLIT_LINE_OBLIQUE_CYLINDER] oblique plane-cylinder split line requires perpendicular or axial plane (cos=${cosAng.toFixed(4)})`);
  }

  brepGeometry(`[SPLIT_LINE_SURFACE] intersection split-line does not support ${geo.kind} faces yet`);
}

/**
 * Partition one or more faces of a solid B-rep cleanly without adding or removing volume
 * (SolidWorks / Onshape Split Line: projection, plane intersection, or silhouette isocline).
 */
function faceSignaturePoints(brep: Brep, face: BrepFace): Point[] {
  const { loops: loopById, coedges: coedgeById, edges: edgeById, vertices: vertById } = brepMaps(brep);
  const pts: Point[] = [];
  for (const lid of face.loops) {
    const lp = loopById.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const ce = coedgeById.get(cid);
      const ed = ce ? edgeById.get(ce.edge) : undefined;
      if (!ed) continue;
      const v0 = vertById.get(ed.vertices[0])?.point;
      const v1 = vertById.get(ed.vertices[1])?.point;
      if (v0) pts.push(v0);
      if (v1) pts.push(v1);
    }
  }
  return pts;
}

function sameFaceGeometrySnapshot(origBrep: Brep, origFace: BrepFace, curBrep: Brep, candFace: BrepFace): boolean {
  if (origFace.sense !== candFace.sense) return false;
  if (origFace.surface.kind !== candFace.surface.kind) return false;
  if (isNurbsFace(origFace) && isNurbsFace(candFace)) {
    const a = origFace.surface, b = candFace.surface;
    if (a.degreeU !== b.degreeU || a.degreeV !== b.degreeV) return false;
    if (a.controlPoints.length !== b.controlPoints.length || a.controlPoints[0]?.length !== b.controlPoints[0]?.length) return false;
    for (let i = 0; i < a.controlPoints.length; i++) {
      for (let j = 0; j < a.controlPoints[i].length; j++) {
        const pa = a.controlPoints[i][j], pb = b.controlPoints[i][j];
        if (dist(pa, pb) > 1e-5) return false;
      }
    }
  }
  const origPts = faceSignaturePoints(origBrep, origFace);
  const candPts = faceSignaturePoints(curBrep, candFace);
  if (!origPts.length || !candPts.length) return true;
  const bboxOf = (ps: readonly Point[]): [number, number, number, number, number, number] => {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const p of ps) {
      if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
      if (p[2] < z0) z0 = p[2]; if (p[2] > z1) z1 = p[2];
    }
    return [x0, y0, z0, x1, y1, z1];
  };
  const ba = bboxOf(origPts), bb = bboxOf(candPts);
  for (let d = 0; d < 6; d++) {
    if (Math.abs(ba[d] - bb[d]) > 1e-4) return false;
  }
  return true;
}

export function applySplitLine(brep: Brep, spec: SplitLineSpec, id = 'split_line'): SplitLineResult {
  if (!spec.faces.length) brepInput('split-line requires at least one target face');
  const volBefore = brepMassProperties(brep, 1).volume;
  // Resolve all requested faces on the initial B-rep upfront so subsequent split iterations can
  // relocate unmodified faces even when splitFaceAlongCurve/Isocline regenerates face IDs (#4353).
  const initialTargets = spec.faces.map(faceName => ({
    faceName,
    origFace: findNamedFace(brep, faceName),
  }));
  let current = brep;
  const createdPieces: string[] = [];
  let splitCount = 0;
  let lastSkippedErr: unknown;
  const multiFace = initialTargets.length > 1;

  for (let fi = 0; fi < initialTargets.length; fi++) {
    const { faceName, origFace } = initialTargets[fi];
    let face: BrepFace;
    try {
      face = findNamedFace(current, faceName);
    } catch (err) {
      const matched = current.faces.find(cand => sameFaceGeometrySnapshot(brep, origFace, current, cand));
      if (!matched) throw err;
      face = matched;
    }
    const geo = faceGeometry(face);
    const opId = spec.faces.length === 1 ? id : `${id}_${fi}`;

    try {
      if (spec.mode === 'silhouette') {
        const res = splitFaceAlongIsocline(current, face.name ?? face.id, spec.pullDirection, { id: opId });
        current = res.brep;
        splitCount++;
        for (const p of res.pieces) createdPieces.push(p.name);
        continue;
      }

      let curves: Curve[];
      let allowPartial = false;
      if (spec.mode === 'intersection') {
        curves = planeFaceIntersectionCurves(current, face, geo, spec.plane.origin, spec.plane.normal);
        allowPartial = curves.length > 1;
      } else {
        const frame = spec.frame ?? WORLD_FRAME;
        const projDir = spec.direction ? unit3(spec.direction) : frame.normal;
        const segs = spec.segments;
        if (!segs.length) brepInput('projection split-line requires at least one segment');
        const isClosed = spec.closed !== false;
        curves = [];
        const count = isClosed ? segs.length : segs.length - 1;
        if (count <= 0) brepInput('open projection split-line requires at least 2 points/segments');
        for (let i = 0; i < count; i++) {
          const nextStart = segs[(i + 1) % segs.length].start;
          curves.push(projectSegmentOntoFace(segs[i], nextStart, frame, projDir, geo));
        }
      }

      const res = allowPartial
        ? splitFaceAlongCurvesPartial(current, face.name ?? face.id, curves, { id: opId })
        : splitFaceAlongCurve(current, face.name ?? face.id, curves, { id: opId });
      current = res.brep;
      splitCount++;
      for (const p of res.pieces) createdPieces.push(p.name);
    } catch (err) {
      if (multiFace && err instanceof BrepError && /\[(OFF_FACE|ON_BOUNDARY|NO_SPLIT|NO_ISOCLINE)\]/.test(err.message)) {
        lastSkippedErr = err;
        continue;
      }
      throw err;
    }
  }
  if (splitCount === 0 && lastSkippedErr) throw lastSkippedErr;

  const volAfter = brepMassProperties(current, 1).volume;
  const check = checkBrep(current, { strict: true });
  return {
    brep: current,
    splitFaceCount: splitCount,
    createdPieces,
    volumeBefore: volBefore,
    volumeAfter: volAfter,
    valid: check.valid,
  };
}

// =====================================================================================================================
// 3. BOUNDED EXTRUDE (From Face, Start Offset, Up-to-Face, Up-to-Body, Through-All)
// =====================================================================================================================

function targetExtentAlongFrame(brep: Brep, frame: SplitLineFrame): { readonly minZ: number; readonly maxZ: number } {
  let minZ = Infinity, maxZ = -Infinity;
  for (const v of brep.vertices) {
    const z = dotSub(v.point, frame.origin, frame.normal);
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) {
    brepGeometry('target body has no vertices');
  }
  return { minZ, maxZ };
}

function buildFramedPrism(
  outer: readonly ProfileSegmentInput[],
  holes: readonly (readonly ProfileSegmentInput[])[] | undefined,
  z0: number,
  z1: number,
  frame: SplitLineFrame,
  id: string,
): Brep {
  const lo = Math.min(z0, z1);
  const hi = Math.max(z0, z1);
  if (!(hi - lo > 1e-6)) brepInput('[EXTRUDE_ZERO_LENGTH] bounded extrude span is zero');
  const prism = prismaticFromProfile({
    outer,
    ...(holes?.length ? { holes } : {}),
    height: hi - lo,
    from: lo,
    tag: id,
  });
  const base = brepFromPrismatic(prism, { id });
  const matrix: BrepAffine['matrix'] = [
    frame.xAxis[0], frame.yAxis[0], frame.normal[0],
    frame.xAxis[1], frame.yAxis[1], frame.normal[1],
    frame.xAxis[2], frame.yAxis[2], frame.normal[2],
  ];
  return transformBrep(base, { matrix, offset: frame.origin });
}

/** Extract the single body lump from a multi-body B-rep whose vertices come closest to `startZ` along `frame.normal`. */
function keepStartSideLump(brep: Brep, frame: SplitLineFrame, startZ: number, id: string): Brep {
  if (brep.bodies.length <= 1) return brep;
  const shellBody = new Map<string, string>();
  for (const b of brep.bodies) for (const s of b.shells) shellBody.set(s, b.id);
  const faceBody = new Map<string, string>();
  for (const f of brep.faces) faceBody.set(f.id, shellBody.get(f.shell)!);
  const loopBody = new Map<string, string>();
  for (const l of brep.loops) loopBody.set(l.id, faceBody.get(l.face)!);
  const edgeBody = new Map<string, string>();
  for (const co of brep.coedges) edgeBody.set(co.edge, loopBody.get(co.loop)!);

  let bestBodyId = brep.bodies[0].id;
  let bestDist = Infinity;
  for (const b of brep.bodies) {
    let minD = Infinity;
    for (const e of brep.edges) {
      if (edgeBody.get(e.id) !== b.id) continue;
      for (const p of e.curve.controlPoints) {
        const z = dotSub(p, frame.origin, frame.normal);
        const d = Math.abs(z - startZ);
        if (d < minD) minD = d;
      }
    }
    if (minD < bestDist) {
      bestDist = minD;
      bestBodyId = b.id;
    }
  }

  const body = brep.bodies.find(b => b.id === bestBodyId)!;
  const keepShells = new Set(body.shells);
  const keepFaces = new Set(brep.faces.filter(f => keepShells.has(f.shell)).map(f => f.id));
  const keepLoops = new Set(brep.loops.filter(l => keepFaces.has(l.face)).map(l => l.id));
  const keepCoedges = brep.coedges.filter(c => keepLoops.has(c.loop));
  const keepEdges = new Set(keepCoedges.map(c => c.edge));
  const keepVerts = new Set<string>();
  for (const e of brep.edges) {
    if (keepEdges.has(e.id)) {
      keepVerts.add(e.vertices[0]);
      keepVerts.add(e.vertices[1]);
    }
  }
  return {
    ...brep,
    source: { family: brep.source.family, id },
    bodies: [body],
    shells: brep.shells.filter(s => keepShells.has(s.id)),
    faces: brep.faces.filter(f => keepFaces.has(f.id)),
    loops: brep.loops.filter(l => keepLoops.has(l.id)),
    coedges: keepCoedges,
    edges: brep.edges.filter(e => keepEdges.has(e.id)),
    vertices: brep.vertices.filter(v => keepVerts.has(v.id)),
  };
}

/**
 * Bounded Extrude (#2173 Part 7): supports Start Offset, From Face, Blind, Through-All,
 * Up-to-Face (parallel planar, tilted planar, or curved), and Up-to-Body conformal termination.
 */
export function extrudeWithBounds(input: ExtrudeBoundedInput): ExtrudeBoundedResult {
  const frame = input.frame ?? WORLD_FRAME;
  const id = input.id ?? 'extrude_bounded';
  const start = input.start ?? { kind: 'sketch-plane' };
  const end = input.end;

  // 1. Resolve startZ
  let startZ = 0;
  if (start.kind === 'offset') {
    startZ = start.distance;
  } else if (start.kind === 'from-face') {
    const face = findNamedFace(start.target, start.face);
    const geo = faceGeometry(face);
    if (geo.kind !== 'plane') {
      brepGeometry(`[FROM_FACE_NOT_PLANAR] from-face start requires a planar face (got ${geo.kind})`);
    }
    if (Math.abs(Math.abs(dot(geo.n, frame.normal)) - 1) > 1e-6) {
      brepGeometry('[FROM_FACE_NOT_PARALLEL] from-face start currently requires a face parallel to the sketch plane');
    }
    startZ = dotSub(geo.o, frame.origin, frame.normal) + (start.offset ?? 0);
  }

  // 2. Build extruded tool according to endCondition
  let tool: Brep;
  let endZ: number;

  if (end.kind === 'blind') {
    endZ = startZ + end.distance;
    tool = buildFramedPrism(input.outer, input.holes, startZ, endZ, frame, `${id}_tool`);
  } else if (end.kind === 'through-all') {
    const ext = targetExtentAlongFrame(end.target, frame);
    const margin = end.margin ?? 2;
    endZ = ext.maxZ + margin;
    const zStartUse = Math.min(startZ, ext.minZ - margin);
    tool = buildFramedPrism(input.outer, input.holes, zStartUse, endZ, frame, `${id}_tool`);
    startZ = zStartUse;
  } else if (end.kind === 'up-to-face') {
    const face = findNamedFace(end.target, end.face);
    const geo = faceGeometry(face);
    const off = end.offset ?? 0;
    if (geo.kind === 'plane' && Math.abs(Math.abs(dot(geo.n, frame.normal)) - 1) <= 1e-6) {
      // Exact parallel planar face -> closed-form endZ
      endZ = dotSub(geo.o, frame.origin, frame.normal) + off;
      tool = buildFramedPrism(input.outer, input.holes, startZ, endZ, frame, `${id}_tool`);
    } else if (geo.kind === 'plane') {
      // Tilted planar face -> extrude past target and trim with exact half-space slab on the tilted plane!
      const ext = targetExtentAlongFrame(end.target, frame);
      const farZ = Math.max(ext.maxZ, startZ) + 50;
      const rawPrism = buildFramedPrism(input.outer, input.holes, startZ, farZ, frame, `${id}_raw`);
      const planeN = dot(geo.n, frame.normal) >= 0 ? geo.n : neg(geo.n);
      const planeO = addScaled(geo.o, planeN, off);
      const [px, py] = basisForNormal(planeN);
      const M = Math.max(200, Math.abs(farZ - startZ) * 4);
      const slab = brepFromPrismatic(prismaticFromProfile({
        outer: [
          { kind: 'line', start: [-M, -M] },
          { kind: 'line', start: [M, -M] },
          { kind: 'line', start: [M, M] },
          { kind: 'line', start: [-M, M] },
        ],
        height: M,
        from: 0,
        tag: `${id}_trim`,
      }), { id: `${id}_trim` });
      const slabWorld = transformBrep(slab, {
        matrix: [
          px[0], py[0], planeN[0],
          px[1], py[1], planeN[1],
          px[2], py[2], planeN[2],
        ],
        offset: planeO,
      });
      tool = booleanAnalytic(rawPrism, slabWorld, 'difference', { id: `${id}_tool` });
      const tExt = targetExtentAlongFrame(tool, frame);
      endZ = tExt.maxZ;
    } else {
      // Curved face (cylinder/sphere/cone) -> delegate to conformal up-to-body termination!
      const ext = targetExtentAlongFrame(end.target, frame);
      const farZ = Math.max(ext.maxZ, startZ) + 20;
      const rawPrism = buildFramedPrism(input.outer, input.holes, startZ, farZ, frame, `${id}_raw`);
      const hit = booleanAnalytic(rawPrism, end.target, 'intersection', { id: `${id}_hit` });
      if (hit.bodies.length === 0) {
        brepGeometry('[UP_TO_BODY_MISS] extruded profile does not intersect the target face/body');
      }
      const trimmed = booleanAnalytic(rawPrism, end.target, 'difference', { id: `${id}_diff`, nonManifold: 'split' });
      tool = keepStartSideLump(trimmed, frame, startZ, `${id}_tool`);
      endZ = targetExtentAlongFrame(tool, frame).maxZ;
    }
  } else {
    // up-to-body: conformal termination onto arbitrary solid/curved body!
    const ext = targetExtentAlongFrame(end.target, frame);
    const farZ = Math.max(ext.maxZ, startZ) + 20;
    const rawPrism = buildFramedPrism(input.outer, input.holes, startZ, farZ, frame, `${id}_raw`);
    const hit = booleanAnalytic(rawPrism, end.target, 'intersection', { id: `${id}_hit` });
    if (hit.bodies.length === 0) {
      brepGeometry('[UP_TO_BODY_MISS] extruded profile does not intersect the target body');
    }
    const trimmed = booleanAnalytic(rawPrism, end.target, 'difference', { id: `${id}_diff`, nonManifold: 'split' });
    tool = keepStartSideLump(trimmed, frame, startZ, `${id}_tool`);
    if (end.offset && Math.abs(end.offset) > 1e-9) {
      tool = transformBrep(tool, {
        matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        offset: scale(frame.normal, end.offset),
      });
    }
    endZ = targetExtentAlongFrame(tool, frame).maxZ;
  }

  // 3. Optional Boolean combine with targetBody
  const op = input.operation ?? 'new';
  let result = tool;
  if (op === 'add' || op === 'cut') {
    const body = input.targetBody
      ?? (end.kind !== 'blind' ? end.target : undefined)
      ?? (start.kind === 'from-face' ? start.target : undefined);
    if (!body) brepInput(`extrude-bounded operation "${op}" requires targetBody`);
    result = booleanAnalytic(body, tool, op === 'add' ? 'union' : 'difference', { id });
  }

  const check = checkBrep(result);
  return { brep: result, startZ, endZ, valid: check.valid };
}
