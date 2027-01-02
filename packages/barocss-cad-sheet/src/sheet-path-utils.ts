// Shared connected line+arc path geometry, exact NURBS patch constructors, and sheet-face topological helpers.
import {
  buildBrep,
  checkBrep,
  lineCurve,
  loopVectorArea,
  surfaceNormalAtCentre,
  type Brep,
  type BrepEdge,
  type BrepFace,
  type BrepVertex,
} from '@barocss/cad/plugin';
import {
  analyticCone,
  analyticCylinder,
  analyticPlane,
  analyticTorus,
  type AnalyticSurfaceDescriptor,
} from '@barocss/cad/plugin';
import { faceGeometry } from '@barocss/cad/plugin';
import { curveDomain, evaluateCurve, validateCurve, validateSurface } from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub, unit } from '@barocss/cad/plugin';
import type { Curve, Point, Surface } from '@barocss/cad/plugin';
import type { CurveSegment2, XY } from '@barocss/cad/plugin';
import { baseName } from '@barocss/cad/plugin';

export type PathSeg2D =
  | {
      readonly kind: 'line';
      readonly start: XY;
      readonly end: XY;
      readonly length: number;
      readonly t0: XY;
      readonly t1: XY;
    }
  | {
      readonly kind: 'arc';
      readonly start: XY;
      readonly end: XY;
      readonly center: XY;
      readonly radius: number;
      readonly startAngle: number;
      readonly sweep: number;
      readonly ccw: boolean;
      readonly length: number;
      readonly t0: XY;
      readonly t1: XY;
    };

export interface ConnectedPath2D {
  readonly segments: readonly PathSeg2D[];
  readonly closed: boolean;
  readonly g1Tangent: boolean;
  readonly totalLength: number;
}

export interface Frame3D {
  readonly origin: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly normal: Point;
}

export const WORLD_XY_FRAME: Frame3D = {
  origin: [0, 0, 0],
  xAxis: [1, 0, 0],
  yAxis: [0, 1, 0],
  normal: [0, 0, 1],
};

export function to3D(frame: Frame3D, p: XY, z = 0): Point {
  return [
    frame.origin[0] + frame.xAxis[0] * p[0] + frame.yAxis[0] * p[1] + frame.normal[0] * z,
    frame.origin[1] + frame.xAxis[1] * p[0] + frame.yAxis[1] * p[1] + frame.normal[1] * z,
    frame.origin[2] + frame.xAxis[2] * p[0] + frame.yAxis[2] * p[1] + frame.normal[2] * z,
  ];
}

export function dir3D(frame: Frame3D, v: XY): Point {
  return unit([
    frame.xAxis[0] * v[0] + frame.yAxis[0] * v[1],
    frame.xAxis[1] * v[0] + frame.yAxis[1] * v[1],
    frame.xAxis[2] * v[0] + frame.yAxis[2] * v[1],
  ]);
}

export function to2D(frame: Frame3D, p: Point): XY {
  const d = sub(p, frame.origin);
  return [dot(d, frame.xAxis), dot(d, frame.yAxis)];
}

export function perpLeft(t: XY): XY {
  return [-t[1], t[0]];
}

export function perpRight(t: XY): XY {
  return [t[1], -t[0]];
}

export function dist2(a: XY, b: XY): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Convert an unordered raw input path/segments array into a validated connected chain of lines & circular arcs. */
export function normalizeConnectedPath(
  rawSegments: readonly (
    | { readonly kind: 'line'; readonly start: XY; readonly end?: XY }
    | { readonly kind: 'arc'; readonly start: XY; readonly end?: XY; readonly center: XY; readonly direction: 'ccw' | 'cw' }
  )[],
  options: {
    readonly closed?: boolean;
    readonly requireTangent?: boolean;
    readonly fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', msg: string) => never;
  },
): ConnectedPath2D {
  const { fail, closed = false, requireTangent = false } = options;
  if (!rawSegments.length) fail('INPUT', 'path must contain at least one segment');
  const out: PathSeg2D[] = [];
  const tol = 1e-4;
  for (let i = 0; i < rawSegments.length; i++) {
    const raw = rawSegments[i];
    const nextRaw = rawSegments[(i + 1) % rawSegments.length];
    const start: XY = [raw.start[0], raw.start[1]];
    let end: XY | undefined = raw.end ? [raw.end[0], raw.end[1]] : undefined;
    if (!end) {
      if (i < rawSegments.length - 1 || closed) {
        end = [nextRaw.start[0], nextRaw.start[1]];
      } else {
        fail('INPUT', `open path segment ${i} requires an explicit end point`);
      }
    }
    if (i > 0) {
      const prev = out[i - 1];
      if (dist2(prev.end, start) > tol) {
        fail('GEOMETRY', `segment ${i} start does not connect continuously to segment ${i - 1} end`);
      }
    }
    const resolvedEnd: XY = end!;
    const sPt: XY = i > 0 ? out[i - 1].end : start;
    if (raw.kind === 'line') {
      const dx = resolvedEnd[0] - sPt[0], dy = resolvedEnd[1] - sPt[1], length = Math.hypot(dx, dy);
      if (!(length > 1e-4)) fail('PARAMETER', `line segment ${i} has zero length`);
      const t: XY = [dx / length, dy / length];
      out.push({ kind: 'line', start: sPt, end: resolvedEnd, length, t0: t, t1: t });
    } else {
      const c: XY = [raw.center[0], raw.center[1]];
      const r0 = dist2(c, sPt), r1 = dist2(c, resolvedEnd);
      if (!(r0 > 1e-4)) fail('PARAMETER', `arc segment ${i} radius must be positive`);
      if (Math.abs(r0 - r1) > Math.max(1e-3, 1e-4 * r0)) {
        fail('GEOMETRY', `arc segment ${i} end does not lie on the circle centered at [${c[0]}, ${c[1]}]`);
      }
      const a0 = Math.atan2(sPt[1] - c[1], sPt[0] - c[0]);
      const a1 = Math.atan2(resolvedEnd[1] - c[1], resolvedEnd[0] - c[0]);
      const ccw = raw.direction === 'ccw';
      let sweep = a1 - a0;
      if (ccw) {
        while (sweep <= 1e-7) sweep += 2 * Math.PI;
      } else {
        while (sweep >= -1e-7) sweep -= 2 * Math.PI;
      }
      if (Math.abs(sweep) < 1e-5) fail('PARAMETER', `arc segment ${i} has zero sweep`);
      const sign = ccw ? 1 : -1;
      const t0: XY = [-Math.sin(a0) * sign, Math.cos(a0) * sign];
      const aEnd = a0 + sweep;
      const t1: XY = [-Math.sin(aEnd) * sign, Math.cos(aEnd) * sign];
      const exactEnd: XY = dist2(sPt, resolvedEnd) <= tol ? sPt : resolvedEnd;
      out.push({
        kind: 'arc',
        start: sPt,
        end: exactEnd,
        center: c,
        radius: r0,
        startAngle: a0,
        sweep,
        ccw,
        length: Math.abs(sweep) * r0,
        t0,
        t1,
      });
    }
  }
  const actualClosed = closed || (out.length >= 1 && dist2(out[0].start, out[out.length - 1].end) <= tol);
  let g1Tangent = true;
  const junctionCount = actualClosed ? out.length : out.length - 1;
  for (let i = 0; i < junctionCount; i++) {
    const a = out[i], b = out[(i + 1) % out.length];
    const cosAng = a.t1[0] * b.t0[0] + a.t1[1] * b.t0[1];
    if (cosAng < Math.cos((0.5 * Math.PI) / 180)) {
      g1Tangent = false;
      if (requireTangent) {
        fail('GEOMETRY', `[PATH_NOT_TANGENT] segment ${i} and segment ${(i + 1) % out.length} are not G1 tangent`);
      }
    }
  }
  const totalLength = out.reduce((s, g) => s + g.length, 0);
  return { segments: out, closed: actualClosed, g1Tangent, totalLength };
}

/** Convert 2D polyline points into line segments. */
export function pathFromPoints(
  pts: readonly XY[],
  closed: boolean,
  requireTangent: boolean,
  fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', msg: string) => never,
): ConnectedPath2D {
  if (pts.length < (closed ? 3 : 2)) fail('INPUT', `path needs at least ${closed ? 3 : 2} points`);
  const segs: { kind: 'line'; start: XY; end: XY }[] = [];
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    segs.push({ kind: 'line', start: pts[i], end: pts[(i + 1) % pts.length] });
  }
  return normalizeConnectedPath(segs, { closed, requireTangent, fail });
}

/** Convert Sketch CurveSegment2[] loop into ConnectedPath2D. */
export function pathFromCurveSegments2(
  loop: readonly CurveSegment2[],
  options: { readonly closed?: boolean; readonly requireTangent?: boolean; readonly fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', msg: string) => never },
): ConnectedPath2D {
  const segs = loop.map(s => {
    if (s.kind === 'curve') options.fail('INPUT', 'spline sketch curves are not supported yet; use lines and tangent arcs');
    if (s.kind === 'line') {
      return { kind: 'line' as const, start: s.a, end: s.b };
    }
    const start: XY = [s.c[0] + s.r * Math.cos(s.t0), s.c[1] + s.r * Math.sin(s.t0)];
    const end: XY = [s.c[0] + s.r * Math.cos(s.t0 + s.sweep), s.c[1] + s.r * Math.sin(s.t0 + s.sweep)];
    return { kind: 'arc' as const, start, end, center: s.c, direction: (s.sweep >= 0 ? 'ccw' : 'cw') as 'ccw' | 'cw' };
  });
  return normalizeConnectedPath(segs, options);
}

/** Sample points along a PathSeg2D. */
export function segAt2D(seg: PathSeg2D, u: number): XY {
  if (seg.kind === 'line') {
    return [seg.start[0] + (seg.end[0] - seg.start[0]) * u, seg.start[1] + (seg.end[1] - seg.start[1]) * u];
  }
  const a = seg.startAngle + seg.sweep * u;
  return [seg.center[0] + seg.radius * Math.cos(a), seg.center[1] + seg.radius * Math.sin(a)];
}

export function segTangent2D(seg: PathSeg2D, u: number): XY {
  if (seg.kind === 'line') return seg.t0;
  const a = seg.startAngle + seg.sweep * u;
  const sign = seg.ccw ? 1 : -1;
  return [-Math.sin(a) * sign, Math.cos(a) * sign];
}

/** Compute exact rational quadratic NURBS data on the unit circle for a sweep split into <= 90° pieces. */
export function unitArcNurbs(sweep: number): { knots: number[]; pts: XY[]; w: number[] } {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-12));
  const d = sweep / n, h = d / 2, c = Math.cos(h);
  const pts: XY[] = [[1, 0]], w: number[] = [1];
  for (let i = 0; i < n; i++) {
    const a = i * d + h, b = (i + 1) * d;
    pts.push([Math.cos(a) / c, Math.sin(a) / c], [Math.cos(b), Math.sin(b)]);
    w.push(c, 1);
  }
  const knots: number[] = [0, 0, 0];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    knots.push(t, t);
  }
  knots.push(1, 1, 1);
  return { knots, pts, w };
}

/** Exact rational quadratic 3D circular arc curve centered at `center3`, starting along `uAxis3` through angle `sweep` around `uAxis3 × vAxis3`. */
export function arcCurve3D(
  id: string,
  center3: Point,
  uAxis3: Point,
  vAxis3: Point,
  radius: number,
  sweep: number,
): Curve {
  const { knots, pts, w } = unitArcNurbs(sweep);
  const controlPoints = pts.map(([x, y]): Point => [
    center3[0] + radius * (uAxis3[0] * x + vAxis3[0] * y),
    center3[1] + radius * (uAxis3[1] * x + vAxis3[1] * y),
    center3[2] + radius * (uAxis3[2] * x + vAxis3[2] * y),
  ]);
  const curve: Curve = { kind: 'curve', id, degree: 2, knots, controlPoints, weights: w };
  validateCurve(curve);
  return curve;
}

/** Padded bilinear planar NURBS surface covering `pts3D` with normal aligned to `normalHint`. */
export function planeSurfaceForPoints(
  id: string,
  pts3D: readonly Point[],
  normalHint: Point,
  pad = 2,
): { readonly surface: Surface; readonly analytic: AnalyticSurfaceDescriptor; readonly sense: 'forward' | 'reversed' } {
  const n = unit(normalHint);
  const seed: Point = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unit(sub(seed, scale(n, dot(seed, n))));
  const e2 = unit(cross(n, e1));
  const origin = pts3D[0];
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const p of pts3D) {
    const d = sub(p, origin);
    const u = dot(d, e1), v = dot(d, e2);
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const margin = Math.max(pad, 0.1 * Math.max(uMax - uMin, vMax - vMin, 1));
  const u0 = uMin - margin, u1 = uMax + margin, v0 = vMin - margin, v1 = vMax + margin;
  const at = (u: number, v: number): Point => [
    origin[0] + e1[0] * u + e2[0] * v,
    origin[1] + e1[1] * u + e2[1] * v,
    origin[2] + e1[2] * u + e2[2] * v,
  ];
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[at(u0, v0), at(u0, v1)], [at(u1, v0), at(u1, v1)]],
    weights: [[1, 1], [1, 1]],
  };
  validateSurface(surface);
  const sn = surfaceNormalAtCentre(surface);
  const sense: 'forward' | 'reversed' = dot(sn, n) >= 0 ? 'forward' : 'reversed';
  return { surface, analytic: analyticPlane(origin, n, e1, e2), sense };
}

/** Orient loop coedge uses so area normal aligns with (or against for holes) `outward`. */
export function orientLoopUses(
  uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[],
  curvesByEdgeId: ReadonlyMap<string, Curve>,
  outward: Point,
  hole = false,
): { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] {
  const vecArea = loopVectorArea(
    uses.map(u => ({ curve: curvesByEdgeId.get(u.edge)!, sense: u.sense })),
  );
  const aligned = dot(vecArea, outward) >= 0;
  const keep = hole ? !aligned : aligned;
  if (keep) return [...uses];
  return [...uses].reverse().map(u => ({
    edge: u.edge,
    sense: u.sense === 'forward' ? 'reversed' : 'forward',
  }));
}

/** Determine face sense so its effective normal agrees with `outward`. */
export function senseForOutward(surface: Surface, outward: Point): 'forward' | 'reversed' {
  return dot(surfaceNormalAtCentre(surface), outward) >= 0 ? 'forward' : 'reversed';
}

/** Collect 3D sample points along all curves of a face's loops. */
export function sampleEdgesPoints(uses: readonly { readonly edge: string }[], edges: ReadonlyMap<string, Curve>): Point[] {
  const pts: Point[] = [];
  for (const u of uses) {
    const c = edges.get(u.edge)!;
    const [t0, t1] = curveDomain(c);
    for (const f of [0, 0.25, 0.5, 0.75, 1]) pts.push(evaluateCurve(c, t0 + (t1 - t0) * f));
  }
  return pts;
}

export interface Face2DContainmentReport {
  readonly ok: boolean;
  readonly violation?: 'no-outer-loop' | 'outside-outer' | 'outer-margin' | 'inside-hole' | 'hole-margin';
  readonly minOuterClearanceMM: number;
  readonly minHoleClearanceMM: number;
  readonly minMarginMM: number;
}

/** Inspect 2D footprint containment against a planar B-rep face's outer boundary and inner cutout/louver holes. */
export function inspectFace2DContainment(
  brep: Brep,
  face: BrepFace,
  frame: Frame3D,
  samples: readonly XY[],
  minMargin: number,
): Face2DContainmentReport {
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const loops = new Map(brep.loops.map(l => [l.id, l]));

  const sampleLoopPoly = (loopId: string): XY[] => {
    const l = loops.get(loopId)!;
    const poly: XY[] = [];
    for (const cid of l.coedges) {
      const ce = coedges.get(cid)!;
      const edge = edges.get(ce.edge)!;
      const [t0, t1] = curveDomain(edge.curve);
      const steps = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2 ? 4 : 16;
      for (let k = 0; k < steps; k++) {
        const f = ce.sense === 'forward' ? k / steps : 1 - k / steps;
        const p = evaluateCurve(edge.curve, t0 + (t1 - t0) * f);
        poly.push(to2D(frame, p));
      }
    }
    return poly;
  };

  const outerId = face.loops.find(id => loops.get(id)?.kind === 'outer');
  if (!outerId) {
    return {
      ok: false,
      violation: 'no-outer-loop',
      minOuterClearanceMM: -Infinity,
      minHoleClearanceMM: Infinity,
      minMarginMM: minMargin,
    };
  }
  const outerPoly = sampleLoopPoly(outerId);
  const holePolys = face.loops.filter(id => loops.get(id)?.kind === 'inner').map(sampleLoopPoly);

  const pointInPoly = (pt: XY, poly: readonly XY[]): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };

  const distPointToPoly = (pt: XY, poly: readonly XY[]): number => {
    let best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const ax = poly[j][0], ay = poly[j][1], bx = poly[i][0], by = poly[i][1];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / l2)) : 0;
      const d = Math.hypot(pt[0] - (ax + t * dx), pt[1] - (ay + t * dy));
      if (d < best) best = d;
    }
    return best;
  };

  let minOuterClearanceMM = Infinity;
  let minHoleClearanceMM = Infinity;
  for (const pt of samples) {
    const inOuter = pointInPoly(pt, outerPoly);
    const dOuter = distPointToPoly(pt, outerPoly);
    const cOuter = inOuter ? dOuter : -dOuter;
    if (cOuter < minOuterClearanceMM) minOuterClearanceMM = cOuter;
    for (const h of holePolys) {
      const inHole = pointInPoly(pt, h);
      const dHole = distPointToPoly(pt, h);
      const cHole = inHole ? -dHole : dHole;
      if (cHole < minHoleClearanceMM) minHoleClearanceMM = cHole;
    }
  }

  let violation: Face2DContainmentReport['violation'];
  if (minOuterClearanceMM < 0) violation = 'outside-outer';
  else if (minHoleClearanceMM < 0) violation = 'inside-hole';
  else if (minOuterClearanceMM < minMargin) violation = 'outer-margin';
  else if (minHoleClearanceMM < minMargin) violation = 'hole-margin';

  return {
    ok: violation === undefined,
    ...(violation ? { violation } : {}),
    minOuterClearanceMM,
    minHoleClearanceMM,
    minMarginMM: minMargin,
  };
}

/** Check if a planar B-rep face contains all sampled 2D points cleanly inside its outer loop and outside holes. */
export function sampleFace2DContains(
  brep: Brep,
  face: BrepFace,
  frame: Frame3D,
  samples: readonly XY[],
  minMargin: number,
): boolean {
  return inspectFace2DContainment(brep, face, frame, samples, minMargin).ok;
}

/**
 * Validate that a sheet-forming feature's 2D footprint lies cleanly inside BOTH opposing skin faces
 * (`face` and `opposite`) and maintains minimum DFM bend clearance (`max(2·T, R_inner + T)`) from
 * every adjacent cylindrical bend tangent edge on either skin.
 */
export function checkSheetFormingClearance(opts: {
  readonly brep: Brep;
  readonly face: BrepFace;
  readonly opposite: BrepFace;
  readonly frame: Frame3D;
  readonly samples: readonly XY[];
  readonly thickness: number;
  readonly edgeMargin: number;
  readonly featureLabel: string;
  readonly outOfFaceMessage: string;
  readonly fail: (code: 'GEOMETRY', msg: string) => never;
}): void {
  const { brep, face, opposite, frame, samples, thickness, edgeMargin, featureLabel, outOfFaceMessage, fail } = opts;

  if (
    !sampleFace2DContains(brep, face, frame, samples, edgeMargin) ||
    !sampleFace2DContains(brep, opposite, frame, samples, edgeMargin)
  ) {
    fail('GEOMETRY', outOfFaceMessage);
  }

  // Inspect edges of both skin faces to detect cylindrical bend tangent boundaries.
  const loopsById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brep.edges.map(e => [e.id, e]));
  const facesByEdge = new Map<string, BrepFace[]>();
  for (const f of brep.faces) {
    for (const lid of f.loops) {
      const lp = loopsById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgesById.get(cid);
        if (!ce) continue;
        let arr = facesByEdge.get(ce.edge);
        if (!arr) {
          arr = [];
          facesByEdge.set(ce.edge, arr);
        }
        arr.push(f);
      }
    }
  }

  const skinEdgeIds = new Set<string>();
  for (const skin of [face, opposite]) {
    for (const lid of skin.loops) {
      const lp = loopsById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgesById.get(cid);
        if (ce) skinEdgeIds.add(ce.edge);
      }
    }
  }

  const distPointToSeg2D = (pt: XY, a: XY, b: XY): number => {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / l2)) : 0;
    return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
  };

  for (const eid of skinEdgeIds) {
    const owners = facesByEdge.get(eid);
    if (!owners) continue;
    let maxReqClearance = 0;
    let rInnerForMsg = 0;
    for (const adj of owners) {
      if (adj.id === face.id || adj.id === opposite.id) continue;
      const g = faceGeometry(adj);
      if (g.kind !== 'cylinder') continue;
      // Only cylindrical BEND faces have their axis lying in the sheet plane (perpendicular to face normal);
      // cylinders whose axis is parallel to face normal are curved sheet-edge cut walls / holes / obround ends.
      if (Math.abs(dot(unit(g.a), frame.normal)) > 1e-3) continue;
      const rInner = g.out === -1 ? g.r : Math.max(0, g.r - thickness);
      const req = Math.max(2 * thickness, rInner + thickness);
      if (req > maxReqClearance) {
        maxReqClearance = req;
        rInnerForMsg = rInner;
      }
    }
    if (!(maxReqClearance > 0)) continue;

    const edge = edgesById.get(eid);
    if (!edge) continue;
    const [t0, t1] = curveDomain(edge.curve);
    const steps = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2 ? 1 : 16;
    const edgePts: XY[] = [];
    for (let k = 0; k <= steps; k++) {
      edgePts.push(to2D(frame, evaluateCurve(edge.curve, t0 + ((t1 - t0) * k) / steps)));
    }

    let minDist = Infinity;
    for (const pt of samples) {
      for (let k = 0; k < edgePts.length - 1; k++) {
        const d = distPointToSeg2D(pt, edgePts[k], edgePts[k + 1]);
        if (d < minDist) minDist = d;
      }
    }
    if (minDist < maxReqClearance - 1e-6) {
      fail(
        'GEOMETRY',
        `[SHEET_BEND_CLEARANCE] ${featureLabel} footprint encroaches within ${minDist.toFixed(2)} mm of a bend tangent line (minimum bend clearance ${maxReqClearance.toFixed(2)} mm for R${rInnerForMsg.toFixed(2)} / T${thickness.toFixed(2)})`,
      );
    }
  }
}

/** Find a sheet face and its opposing planar skin face at thickness T. */
export function resolveSheetSkinPair(
  brep: Brep,
  faceName: string,
  thickness: number,
  fail: (code: 'REFERENCE' | 'GEOMETRY' | 'CAPABILITY', msg: string) => never,
): { readonly face: BrepFace; readonly opposite: BrepFace; readonly frame: Frame3D } {
  const faceMatches = brep.faces.filter(f => f.name === faceName || baseName(f.name ?? f.id) === faceName);
  if (!faceMatches.length) fail('REFERENCE', `no face named ${faceName}`);
  if (faceMatches.length > 1) fail('REFERENCE', `face name ${faceName} is ambiguous (${faceMatches.length} pieces)`);
  const face = faceMatches[0];
  const g = faceGeometry(face);
  if (g.kind !== 'plane') fail('GEOMETRY', `face ${faceName} must be planar`);
  const n = unit(g.n);
  const seed: Point = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const xAxis = unit(sub(seed, scale(n, dot(seed, n))));
  const yAxis = unit(cross(n, xAxis));
  const frame: Frame3D = { origin: g.o, xAxis, yAxis, normal: n };

  let opposite: BrepFace | null = null;
  for (const f of brep.faces) {
    if (f.id === face.id) continue;
    const fg = faceGeometry(f);
    if (fg.kind !== 'plane') continue;
    if (dot(fg.n, n) > -0.9999) continue;
    const sep = dot(sub(g.o, fg.o), n);
    if (Math.abs(sep - thickness) <= Math.max(1e-3, 1e-4 * thickness)) {
      opposite = f;
      break;
    }
  }
  if (!opposite) {
    fail('CAPABILITY', `[NOT_A_SHEET] could not find opposing skin face ${thickness} mm from ${faceName}`);
  }
  return { face, opposite, frame };
}

/** Topological surgery: rebuild a B-rep preserving existing untouched faces while inserting new hole loops & faces. */
export interface BrepSurgery {
  readonly baseBrep: Brep;
  /** Face id -> extra inner hole loops to append to that planar face. */
  readonly addedHoles?: ReadonlyMap<string, readonly (readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[])[]>;
  /** Face ids removed/replaced. */
  readonly removedFaceIds?: ReadonlySet<string>;
  /** Replacement or brand-new faces. */
  readonly addedFaces: readonly {
    readonly id: string;
    readonly name?: string;
    readonly surface: Surface | import('@barocss/cad/plugin').FacetPatch;
    readonly sense: 'forward' | 'reversed';
    readonly analytic?: AnalyticSurfaceDescriptor;
    readonly loops: readonly { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] }[];
  }[];
  /** New vertices (existing ones from baseBrep are kept automatically). */
  readonly newVertices: readonly BrepVertex[];
  /** New edges (existing ones from baseBrep are kept automatically). */
  readonly newEdges: readonly { readonly id: string; readonly name?: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly tolerance?: number }[];
  readonly source: Brep['source'];
}

export function applyBrepSurgery(s: BrepSurgery): Brep {
  const b = s.baseBrep;
  const coedges = new Map(b.coedges.map(c => [c.id, c]));
  const loops = new Map(b.loops.map(l => [l.id, l]));
  const removed = s.removedFaceIds ?? new Set<string>();

  const faces: {
    readonly id: string;
    readonly name?: string;
    readonly surface: Surface | import('@barocss/cad/plugin').FacetPatch;
    readonly sense: 'forward' | 'reversed';
    readonly analytic?: AnalyticSurfaceDescriptor;
    readonly loops: readonly { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] }[];
  }[] = [];
  for (const f of b.faces) {
    if (removed.has(f.id)) continue;
    const faceLoops: { kind: 'outer' | 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
    for (const lid of f.loops) {
      const l = loops.get(lid)!;
      faceLoops.push({
        kind: l.kind,
        uses: l.coedges.map(cid => {
          const ce = coedges.get(cid)!;
          return { edge: ce.edge, sense: ce.sense };
        }),
      });
    }
    const extra = s.addedHoles?.get(f.id);
    if (extra) {
      for (const holeUses of extra) {
        faceLoops.push({ kind: 'inner', uses: [...holeUses] });
      }
    }
    faces.push({
      id: f.id,
      ...(f.name !== undefined ? { name: f.name } : {}),
      surface: f.surface,
      sense: f.sense,
      ...(f.analytic !== undefined ? { analytic: f.analytic } : {}),
      loops: faceLoops,
    });
  }
  for (const af of s.addedFaces) faces.push(af);

  const usedEdges = new Set<string>();
  for (const f of faces) for (const l of f.loops) for (const u of l.uses) usedEdges.add(u.edge);

  const allEdgesRaw = [
    ...b.edges.map(e => ({ id: e.id, ...(e.name !== undefined ? { name: e.name } : {}), curve: e.curve, vertices: e.vertices, tolerance: e.tolerance })),
    ...s.newEdges.map(e => ({ ...e })),
  ].filter(e => usedEdges.has(e.id));

  const usedVerts = new Set<string>();
  for (const e of allEdgesRaw) {
    usedVerts.add(e.vertices[0]);
    usedVerts.add(e.vertices[1]);
  }
  const allVerts = [
    ...b.vertices.map(v => ({ id: v.id, point: v.point, tolerance: v.tolerance })),
    ...s.newVertices,
  ].filter(v => usedVerts.has(v.id));

  const built = buildBrep({
    source: s.source,
    vertices: allVerts,
    edges: allEdgesRaw,
    bodies: [{ id: b.bodies[0]?.id ?? `${s.source.id}_body`, kind: 'solid', shells: [{ id: 's', closed: true, faces }] }],
  });

  // Assign deterministic face-pair names for newly added edges lacking names.
  const faceNameById = new Map(built.faces.map(f => [f.id, f.name ?? f.id]));
  const loopFace = new Map(built.loops.map(l => [l.id, l.face]));
  const owners = new Map<string, string[]>();
  for (const ce of built.coedges) {
    const fId = loopFace.get(ce.loop)!;
    const fName = faceNameById.get(fId)!;
    const arr = owners.get(ce.edge) ?? [];
    arr.push(fName);
    owners.set(ce.edge, arr);
  }
  const seenNames = new Set(built.edges.map(e => e.name).filter((x): x is string => x !== undefined));
  const namedEdges: BrepEdge[] = built.edges.map(e => {
    if (e.name !== undefined) return e;
    const base = [...new Set(owners.get(e.id) ?? [])].sort().join('|') || e.id;
    let candidate = base, k = 1;
    while (seenNames.has(candidate)) {
      candidate = `${base}#${++k}`;
    }
    seenNames.add(candidate);
    return { ...e, name: candidate };
  });

  const out: Brep = { ...built, edges: namedEdges };
  const report = checkBrep(out, { strict: true });
  if (!report.valid) {
    throw new Error(`Strict B-rep validation failed: ${report.issues[0]}`);
  }
  return out;
}

/** Vertex registry deduplicating by spatial proximity. */
export class VertexPool {
  readonly vertices: BrepVertex[] = [];
  private counter = 0;
  constructor(private readonly prefix: string, private readonly tol = 1e-6) {}
  getOrAdd(p: Point): string {
    for (const v of this.vertices) {
      if (len(sub(v.point, p)) <= this.tol) return v.id;
    }
    const id = `${this.prefix}_v${this.counter++}`;
    this.vertices.push({ id, point: [p[0], p[1], p[2]], tolerance: 1e-6 });
    return id;
  }
}

/** Build an analytic cylinder surface for a 3D circular arc curve extruded by delta vector `extrudeVec` (supports oblique start/end planes). */
export function ruledArcCylinderSurface(
  id: string,
  curve0: Curve,
  curve1: Curve,
  center3: Point,
  axis3: Point,
  radius: number,
  outwardSign: 1 | -1,
): { readonly surface: Surface; readonly analytic: AnalyticSurfaceDescriptor; readonly sense: 'forward' | 'reversed' } {
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: curve0.degree,
    degreeV: 1,
    knotsU: curve0.knots,
    knotsV: [0, 0, 1, 1],
    controlPoints: curve0.controlPoints.map((p0, i) => [p0, curve1.controlPoints[i]]),
    weights: curve0.weights.map((w, i) => [w, curve1.weights[i]]),
  };
  validateSurface(surface);
  const mid = evaluateCurve(curve0, 0.5);
  const off = sub(mid, center3);
  const radial = unit(sub(off, scale(axis3, dot(off, axis3))));
  const wantOut = scale(radial, outwardSign);
  const sense = senseForOutward(surface, wantOut);
  const analytic = analyticCylinder(center3, unit(axis3), radius, outwardSign);
  return { surface, analytic, sense };
}

/** Resolve exact analytic surface for revolving a 2D section curve in (r, z) about vertical axis `(origin3, zAxis3)` over `[phi0, phi1]`. */
export function revolveSectionPatch(
  id: string,
  axisOrigin: Point,
  axisDir: Point,
  uRef: Point,
  vRef: Point,
  phi0: number,
  phi1: number,
  meridianCurveRZ: Curve,
  sectionSegKind: 'line' | 'arc',
  sectionArcRZ?: { readonly centerR: number; readonly centerZ: number; readonly minorR: number },
  outwardInSectionMidRZ?: XY,
): { readonly surface: Surface; readonly analytic?: AnalyticSurfaceDescriptor; readonly sense: 'forward' | 'reversed' } {
  const dphi = phi1 - phi0;
  const arc = unitArcNurbs(dphi);
  const c0 = Math.cos(phi0), s0 = Math.sin(phi0);
  const prof = meridianCurveRZ.controlPoints;
  const pw = meridianCurveRZ.weights;
  const evalPt = (zVal: number, rVal: number, x: number, y: number): Point => {
    const X = x * c0 - y * s0, Y = x * s0 + y * c0;
    return [
      axisOrigin[0] + axisDir[0] * zVal + (uRef[0] * X + vRef[0] * Y) * rVal,
      axisOrigin[1] + axisDir[1] * zVal + (uRef[1] * X + vRef[1] * Y) * rVal,
      axisOrigin[2] + axisDir[2] * zVal + (uRef[2] * X + vRef[2] * Y) * rVal,
    ];
  };

  const p0 = prof[0], pLast = prof[prof.length - 1];
  const r0 = p0[0], z0 = p0[1], r1 = pLast[0], z1 = pLast[1];
  const midPhi = (phi0 + phi1) / 2;
  const radDirMid: Point = add(scale(uRef, Math.cos(midPhi)), scale(vRef, Math.sin(midPhi)));
  const nRZ = outwardInSectionMidRZ ?? [0, 1];
  const wantOut = unit(add(scale(radDirMid, nRZ[0]), scale(axisDir, nRZ[1])));

  let surface: Surface;
  let analytic: AnalyticSurfaceDescriptor | undefined;

  if (sectionSegKind === 'line' && Math.abs(z1 - z0) <= 1e-9) {
    // Horizontal planar annulus sector.
    const rmax = Math.max(Math.abs(r0), Math.abs(r1)) * 1.25 + 1;
    const planeOrigin = add(axisOrigin, scale(axisDir, z0));
    const at = (a: number, b: number): Point => add(planeOrigin, add(scale(uRef, a), scale(vRef, b)));
    surface = {
      kind: 'surface',
      id,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [[at(-rmax, -rmax), at(-rmax, rmax)], [at(rmax, -rmax), at(rmax, rmax)]],
      weights: [[1, 1], [1, 1]],
    };
    analytic = analyticPlane(planeOrigin, wantOut, uRef, vRef);
  } else {
    surface = {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: meridianCurveRZ.degree,
      knotsU: arc.knots,
      knotsV: meridianCurveRZ.knots,
      controlPoints: arc.pts.map(([x, y]) => prof.map(([rVal, zVal]) => evalPt(zVal, rVal, x, y))),
      weights: arc.w.map(wa => pw.map(wp => wa * wp)),
    };
    if (sectionSegKind === 'line') {
      if (Math.abs(r1 - r0) <= 1e-9) {
        const cylR = (r0 + r1) / 2;
        if (cylR > 1e-6) {
          analytic = analyticCylinder(axisOrigin, unit(axisDir), cylR, nRZ[0] >= 0 ? 1 : -1);
        }
      } else {
        const dh = z1 - z0, dr = r1 - r0;
        const halfAngle = Math.atan2(Math.abs(dr), Math.abs(dh));
        if (halfAngle > 1e-7 && halfAngle < Math.PI / 2 - 1e-7) {
          const incAxis = dr * dh > 0 ? unit(axisDir) : scale(unit(axisDir), -1);
          const minH = r0 <= r1 ? z0 : z1;
          const minR = Math.max(0, Math.min(r0, r1));
          analytic = analyticCone(add(axisOrigin, scale(axisDir, minH)), incAxis, minR, halfAngle, nRZ[0] >= 0 ? 1 : -1);
        }
      }
    } else if (sectionArcRZ && sectionArcRZ.centerR > 1e-6) {
      const center = add(axisOrigin, scale(axisDir, sectionArcRZ.centerZ));
      const outSign: 1 | -1 = nRZ[0] !== 0 || nRZ[1] !== 0
        ? (() => {
            const pMid = evaluateCurve(meridianCurveRZ, 0.5);
            return (pMid[0] - sectionArcRZ.centerR) * nRZ[0] + (pMid[1] - sectionArcRZ.centerZ) * nRZ[1] >= 0 ? 1 : -1;
          })()
        : 1;
      analytic = analyticTorus(center, unit(axisDir), sectionArcRZ.centerR, sectionArcRZ.minorR, outSign);
    }
  }
  validateSurface(surface);
  const sense = senseForOutward(surface, wantOut);
  return { surface, analytic, sense };
}

export { buildBrep, checkBrep, lineCurve };
