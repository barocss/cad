// Injection-molded enclosure DFM feature geometry builders (#1195):
//   1. Mounting Boss (stand-off cylinder/frustum with pilot hole, optional draft, radial stiffening ribs)
//   2. Lip & Groove (stepped mating rim flange / rabbet groove along an open shelled rim)
//   3. Snap-Fit Hook (tapered cantilever latch with undercut, entry ramp, and retention ledge)
//   4. Vent / Grill (linear slot, honeycomb hex, and radial concentric-arc cutout patterns)
//
// All builders emit exact PrismaticSolid or strict manifold Brep geometry suitable for
// checkBrep({ strict: true }), STEP/STL export, and downstream shell/fillet operations.
import {
  checkBrep,
  type Brep,
  type BrepFace,
} from '../brep/brep-core.js';
import {
  booleanCurveRegions,
  curveTolerance,
  pointInPolygon,
  regionArea,
  regionInteriorPoint,
  sampleRing,
  segReverse,
  type CurveRegion2,
  type CurveSegment2,
  type XY,
} from '../brep/curved-arrangement.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { curveDomain, curveEvaluator } from '../core/math.js';
import { cross, dot, len, scale, sub, unit, addScaled, dotSub, dist2, clamp, len2 } from '../core/vec3.js';
import { rayHit, triangleBvh } from '../mesh/triangle-bvh.js';
import { CadNumericPolicy } from '../numeric-policy.js';
import type { Point } from '../types.js';
import { draftedExtrusion } from './drafted-extrusion.js';
import { type ProfileSegmentInput } from './extruded-profile-solid.js';
import {
  booleanPrismatic,
  brepFromPrismatic,
  prismaticFromProfile,
  type PrismaticSolid,
} from './prismatic-solid.js';
import { erodeSection, growSection } from './section-offset.js';
import { indexById } from '../core/kernel-ssot-utils.js';

export type VentPattern = 'linear' | 'honeycomb' | 'radial';
export type WebPattern = 'grid' | 'cross' | 'diagonal' | 'radial';
export type LipGrooveSide = 'outer' | 'inner';
export type LipGrooveMode = 'lip' | 'groove';
export type PlasticRestShape = 'rectangle' | 'stadium' | 'circle';
export type PlasticRestMode = 'raised' | 'recessed' | 'stepped';
export type LivingHingePattern = 'staggered' | 'straight' | 'lattice';
export type SnapGrooveStyle = 'pocket' | 'window' | 'loop';

export interface EnclosureFaceFrame {
  /** Point on the planar face (for cardinal faces: [0,0,z], [x,0,0], or [0,y,0]). */
  readonly origin: Point;
  /** Outward unit normal of the face. */
  readonly normal: Point;
  /** User 2D u-axis in the face plane. */
  readonly uAxis: Point;
  /** User 2D v-axis in the face plane. */
  readonly vAxis: Point;
  /** Right-handed placement basis: basisX = uAxis, basisY = cross(normal, uAxis), basisZ = normal. */
  readonly basisX: Point;
  readonly basisY: Point;
  /** +1 if vAxis aligns with basisY, -1 if opposite (e.g. -Z face where user (x, y) is world (x, y)). */
  readonly vSign: 1 | -1;
  readonly cardinalAxis: 'x' | 'y' | 'z' | null;
  readonly cardinalSign: 1 | -1 | 0;
  readonly faces: readonly BrepFace[];
}

export type EnclosureFail = (code: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'CAPABILITY', detail: string) => never;

const TAU = 2 * Math.PI;
const EPS = 1e-9;

function snapUnit(v: Point): Point {
  const u = unit(v);
  return u.map(c => (Math.abs(c) < 1e-12 ? 0 : Math.abs(Math.abs(c) - 1) < 1e-12 ? Math.sign(c) : c)) as Point;
}

/** Map face-local user coordinates (u, v, w) to 3D world point. */
export function frameToWorld(frame: EnclosureFaceFrame, u: number, v: number, w = 0): Point {
  return [
    frame.origin[0] + frame.uAxis[0] * u + frame.vAxis[0] * v + frame.normal[0] * w,
    frame.origin[1] + frame.uAxis[1] * u + frame.vAxis[1] * v + frame.normal[1] * w,
    frame.origin[2] + frame.uAxis[2] * u + frame.vAxis[2] * v + frame.normal[2] * w,
  ];
}

/** Map 3D world point onto face-local user coordinates (u, v). */
export function worldToFrame2D(frame: EnclosureFaceFrame, p: Point): XY {
  const d = sub(p, frame.origin);
  return [dot(d, frame.uAxis), dot(d, frame.vAxis)];
}

/** Right-handed affine transform from local (x, y, z) to world space on `frame` centered at user `(u0, v0)`. */
export function frameAffine(frame: EnclosureFaceFrame, u0 = 0, v0 = 0, angleRad = 0): BrepAffine {
  const c = Math.cos(angleRad), s = Math.sin(angleRad);
  const bx = addScaled(scale(frame.basisX, c), frame.basisY, s);
  const by = addScaled(scale(frame.basisX, -s), frame.basisY, c);
  const bz = frame.normal;
  const o = frameToWorld(frame, u0, v0, 0);
  return {
    matrix: [bx[0], by[0], bz[0], bx[1], by[1], bz[1], bx[2], by[2], bz[2]],
    offset: o,
  };
}

/** Resolve one named planar face (or coplanar split fragments sharing one base name) on a solid B-rep. */
export function resolveEnclosureFaceFrame(brep: Brep, faceName: string, fail: EnclosureFail): EnclosureFaceFrame {
  const exact = brep.faces.filter(f => f.name === faceName);
  const matched = exact.length ? exact : brep.faces.filter(f => (f.name ?? '').split('#')[0] === faceName);
  if (!matched.length) fail('REFERENCE', `no face named "${faceName}" on the target solid`);

  let baseOrigin: Point | null = null;
  let baseNormal: Point | null = null;
  for (const face of matched) {
    const g = faceGeometry(face);
    if (g.kind !== 'plane') fail('SELECTION', `face "${faceName}" is not planar`);
    if (!g.o.every(Number.isFinite) || !g.n.every(Number.isFinite) || !(len(g.n) > 1e-12)) {
      fail('SELECTION', `face "${faceName}" does not have a valid planar normal`);
    }
    const n = snapUnit(g.n);
    if (!baseNormal || !baseOrigin) {
      baseNormal = n;
      baseOrigin = g.o;
    } else if (dot(n, baseNormal) < 1 - 1e-6 || Math.abs(dotSub(g.o, baseOrigin, baseNormal)) > 1e-5) {
      fail('SELECTION', `face "${faceName}" matches non-coplanar faces`);
    }
  }
  const n = baseNormal!;
  const o = baseOrigin!;
  const k = [0, 1, 2].find(i => Math.abs(Math.abs(n[i]) - 1) <= 1e-9);
  if (k === 2) {
    const sign = (n[2] > 0 ? 1 : -1) as 1 | -1;
    const uAxis: Point = [1, 0, 0];
    const vAxis: Point = [0, 1, 0];
    const basisY = snapUnit(cross(n, uAxis));
    return {
      origin: [0, 0, o[2]],
      normal: n,
      uAxis,
      vAxis,
      basisX: uAxis,
      basisY,
      vSign: dot(vAxis, basisY) >= 0 ? 1 : -1,
      cardinalAxis: 'z',
      cardinalSign: sign,
      faces: matched,
    };
  }
  if (k === 0) {
    const sign = (n[0] > 0 ? 1 : -1) as 1 | -1;
    const uAxis: Point = [0, 1, 0];
    const vAxis: Point = [0, 0, 1];
    const basisY = snapUnit(cross(n, uAxis));
    return {
      origin: [o[0], 0, 0],
      normal: n,
      uAxis,
      vAxis,
      basisX: uAxis,
      basisY,
      vSign: dot(vAxis, basisY) >= 0 ? 1 : -1,
      cardinalAxis: 'x',
      cardinalSign: sign,
      faces: matched,
    };
  }
  if (k === 1) {
    const sign = (n[1] > 0 ? 1 : -1) as 1 | -1;
    const uAxis: Point = [1, 0, 0];
    const vAxis: Point = [0, 0, 1];
    const basisY = snapUnit(cross(n, uAxis));
    return {
      origin: [0, o[1], 0],
      normal: n,
      uAxis,
      vAxis,
      basisX: uAxis,
      basisY,
      vSign: dot(vAxis, basisY) >= 0 ? 1 : -1,
      cardinalAxis: 'y',
      cardinalSign: sign,
      faces: matched,
    };
  }
  // General oblique planar face.
  const h = len2(n);
  const uAxis = h > 1e-9 ? snapUnit([-n[1] / h, n[0] / h, 0]) : ([1, 0, 0] as Point);
  const vAxis = snapUnit(cross(n, uAxis));
  const d = dot(o, n);
  return {
    origin: [n[0] * d, n[1] * d, n[2] * d],
    normal: n,
    uAxis,
    vAxis,
    basisX: uAxis,
    basisY: vAxis,
    vSign: 1,
    cardinalAxis: null,
    cardinalSign: 0,
    faces: matched,
  };
}

/** Measure local wall thickness directly behind a point on a planar face by BVH raycasting inward. */
export function measureWallThickness(brep: Brep, point3D: Point, normal: Point, probes: readonly Point[] = []): number {
  const nLen = len(normal);
  if (!Number.isFinite(nLen) || nLen <= 1e-12) return Infinity;
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const bvh = triangleBvh(mesh.positions, mesh.indices);
  const inward = scale(normal, -1 / nLen);
  const offset = 1e-3;
  const pts = [point3D, ...probes];
  let best = Infinity;
  for (const p of pts) {
    const origin = addScaled(p, inward, offset);
    const hit = rayHit(bvh, origin, inward, 1e-6);
    if (Number.isFinite(hit) && hit > 1e-6) {
      best = Math.min(best, hit + offset);
    }
  }
  return best;
}

/** Fit an exact circle through 3 non-collinear 2D points, returning null if collinear. */
function circleFrom3Points(a: XY, b: XY, c: XY): { center: XY; radius: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - ux, a[1] - uy);
  if (!Number.isFinite(r) || r < 1e-9) return null;
  return { center: [ux, uy], radius: r };
}

/** Convert one planar face's boundary loops into exact 2D line+arc rings in `(u, v)` coordinates. */
export function extractFaceLoops2D(
  brep: Brep,
  frame: EnclosureFaceFrame,
): { outer: CurveSegment2[][]; inner: CurveSegment2[][] } {
  const loopsById = indexById(brep.loops);
  const coedgesById = indexById(brep.coedges);
  const edgesById = indexById(brep.edges);
  const outer: CurveSegment2[][] = [];
  const inner: CurveSegment2[][] = [];

  for (const face of frame.faces) {
    for (const loopId of face.loops) {
      const loop = loopsById.get(loopId);
      if (!loop || !loop.coedges.length) continue;
      const segs: CurveSegment2[] = [];
      for (const cid of loop.coedges) {
        const co = coedgesById.get(cid);
        const edge = co && edgesById.get(co.edge);
        if (!co || !edge) continue;
        const curve = edge.curve;
        const forward = co.sense === 'forward';
        if (curve.degree === 1 && curve.controlPoints.length === 2) {
          const p0 = worldToFrame2D(frame, forward ? curve.controlPoints[0] : curve.controlPoints[1]);
          const p1 = worldToFrame2D(frame, forward ? curve.controlPoints[1] : curve.controlPoints[0]);
          if (dist2(p1, p0) > 1e-9) {
            segs.push({ kind: 'line', a: p0, b: p1 });
          }
        } else {
          const [t0, t1] = curveDomain(curve);
          const evalC = curveEvaluator(curve);
          const sample = (s: number): XY => {
            const t = forward ? t0 + (t1 - t0) * s : t1 - (t1 - t0) * s;
            return worldToFrame2D(frame, evalC(t));
          };
          const p0 = sample(0), pMid = sample(0.5), p1 = sample(1);
          const fitted = circleFrom3Points(p0, pMid, p1);
          let isArc = false;
          if (fitted) {
            isArc = true;
            for (const s of [0.15, 0.35, 0.65, 0.85]) {
              const q = sample(s);
              if (Math.abs(dist2(q, fitted.center) - fitted.radius) > 1e-4 * Math.max(1, fitted.radius)) {
                isArc = false;
                break;
              }
            }
          }
          if (isArc && fitted) {
            const a0 = Math.atan2(p0[1] - fitted.center[1], p0[0] - fitted.center[0]);
            const aMid = Math.atan2(pMid[1] - fitted.center[1], pMid[0] - fitted.center[0]);
            const a1 = Math.atan2(p1[1] - fitted.center[1], p1[0] - fitted.center[0]);
            const closedFull = dist2(p1, p0) < 1e-6 * Math.max(1, fitted.radius);
            let sweep: number;
            if (closedFull) {
              // Determine CCW vs CW from sample(0.25)
              const pQ = sample(0.25);
              const crossZ = (pQ[0] - p0[0]) * (pMid[1] - p0[1]) - (pQ[1] - p0[1]) * (pMid[0] - p0[0]);
              sweep = crossZ >= 0 ? TAU : -TAU;
            } else {
              // Compute signed angular sweep passing through aMid.
              let d1 = aMid - a0;
              while (d1 <= -Math.PI) d1 += TAU;
              while (d1 > Math.PI) d1 -= TAU;
              let d2 = a1 - aMid;
              while (d2 <= -Math.PI) d2 += TAU;
              while (d2 > Math.PI) d2 -= TAU;
              sweep = d1 + d2;
            }
            if (Math.abs(sweep) > 1e-9) {
              segs.push({ kind: 'arc', c: fitted.center, r: fitted.radius, t0: a0, sweep });
            }
          } else {
            // General curve fallback: polyline approximation.
            const steps = 16;
            let prev = p0;
            for (let i = 1; i <= steps; i++) {
              const cur = sample(i / steps);
              if (dist2(cur, prev) > 1e-9) {
                segs.push({ kind: 'line', a: prev, b: cur });
              }
              prev = cur;
            }
          }
        }
      }
      if (!segs.length) continue;
      if (loop.kind === 'outer') outer.push(segs);
      else inner.push(segs);
    }
  }
  return { outer, inner };
}

/** Signed area of a 2D line+arc ring (>0 for CCW, <0 for CW). */
export function ringSignedArea(ring: readonly CurveSegment2[]): number {
  const pts = sampleRing(ring, Math.PI / 32);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

/** Ensure a ring is oriented CCW (positive signed area). */
export function ensureCCW(ring: readonly CurveSegment2[]): CurveSegment2[] {
  return ringSignedArea(ring) >= 0 ? [...ring] : [...ring].reverse().map(segReverse);
}

/**
 * Exact mitered/concentric offset of a closed CCW line+arc ring by `distance` (+outward, -inward).
 * Returns null if corners cannot be cleanly mitered (caller then uses erodeSection/growSection).
 */
function trySharpOffsetRing(ringCCW: readonly CurveSegment2[], distance: number, tag: string): CurveSegment2[] | null {
  if (Math.abs(distance) < 1e-9) return ringCCW.map(s => ({ ...s, tag }));
  // Single full circle fast path.
  if (ringCCW.length === 1 && ringCCW[0].kind === 'arc' && Math.abs(ringCCW[0].sweep) >= TAU - 1e-6) {
    const a = ringCCW[0];
    const r = a.r + distance;
    if (!(r > 1e-4)) return null;
    return [{ kind: 'arc', c: a.c, r, t0: a.t0, sweep: a.sweep, tag }];
  }
  // All-arc circle split into pieces on same center & radius.
  if (ringCCW.every(s => s.kind === 'arc')) {
    const first = ringCCW[0] as Extract<CurveSegment2, { kind: 'arc' }>;
    const concentric = ringCCW.every(s => s.kind === 'arc'
      && dist2(s.c, first.c) < 1e-6
      && Math.abs(s.r - first.r) < 1e-6);
    if (concentric) {
      const r = first.r + distance;
      if (!(r > 1e-4)) return null;
      return [{ kind: 'arc', c: first.c, r, t0: 0, sweep: TAU, tag }];
    }
  }

  // Merge consecutive collinear line segments before mitering.
  const simplified: CurveSegment2[] = [];
  for (const s of ringCCW) {
    const prev = simplified[simplified.length - 1];
    if (prev && prev.kind === 'line' && s.kind === 'line') {
      const d1x = prev.b[0] - prev.a[0], d1y = prev.b[1] - prev.a[1], l1 = Math.hypot(d1x, d1y);
      const d2x = s.b[0] - s.a[0], d2y = s.b[1] - s.a[1], l2 = Math.hypot(d2x, d2y);
      if (l1 > 1e-9 && l2 > 1e-9) {
        const cr = (d1x * d2y - d1y * d2x) / (l1 * l2);
        const dp = (d1x * d2x + d1y * d2y) / (l1 * l2);
        if (Math.abs(cr) < 1e-7 && dp > 0) {
          simplified[simplified.length - 1] = { kind: 'line', a: prev.a, b: s.b };
          continue;
        }
      }
    }
    simplified.push(s);
  }
  if (simplified.length > 1) {
    const first = simplified[0], last = simplified[simplified.length - 1];
    if (first.kind === 'line' && last.kind === 'line') {
      const d1x = last.b[0] - last.a[0], d1y = last.b[1] - last.a[1], l1 = Math.hypot(d1x, d1y);
      const d2x = first.b[0] - first.a[0], d2y = first.b[1] - first.a[1], l2 = Math.hypot(d2x, d2y);
      if (l1 > 1e-9 && l2 > 1e-9 && Math.abs((d1x * d2y - d1y * d2x) / (l1 * l2)) < 1e-7 && (d1x * d2x + d1y * d2y) > 0) {
        simplified[0] = { kind: 'line', a: last.a, b: first.b };
        simplified.pop();
      }
    }
  }

  const n = simplified.length;
  if (n < 2) return null;

  // Outward unit normal for a CCW ring: to the RIGHT of the segment direction.
  const outNormal = (s: CurveSegment2, at: 'start' | 'end'): XY | null => {
    if (s.kind === 'line') {
      const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], l = Math.hypot(dx, dy);
      if (!(l > 1e-9)) return null;
      return [dy / l, -dx / l];
    }
    if (s.kind === 'arc') {
      const ang = at === 'start' ? s.t0 : s.t0 + s.sweep;
      const radial: XY = [Math.cos(ang), Math.sin(ang)];
      return s.sweep >= 0 ? radial : [-radial[0], -radial[1]];
    }
    return null;
  };
  const tangent = (s: CurveSegment2, at: 'start' | 'end'): XY | null => {
    const nm = outNormal(s, at);
    return nm ? [-nm[1], nm[0]] : null;
  };
  const segPoint = (s: CurveSegment2, at: 'start' | 'end'): XY => {
    if (s.kind === 'line') return at === 'start' ? s.a : s.b;
    if (s.kind === 'arc') {
      const ang = at === 'start' ? s.t0 : s.t0 + s.sweep;
      return [s.c[0] + s.r * Math.cos(ang), s.c[1] + s.r * Math.sin(ang)];
    }
    return at === 'start' ? s.f(s.t0) : s.f(s.t1);
  };

  const corners: XY[] = [];
  for (let i = 0; i < n; i++) {
    const prev = simplified[(i - 1 + n) % n];
    const curr = simplified[i];
    const v = segPoint(curr, 'start');
    const ta = tangent(prev, 'end'), tb = tangent(curr, 'start');
    const na = outNormal(prev, 'end'), nb = outNormal(curr, 'start');
    if (!ta || !tb || !na || !nb) return null;
    const cr = ta[0] * tb[1] - ta[1] * tb[0];
    const dp = ta[0] * tb[0] + ta[1] * tb[1];
    if (Math.abs(cr) < 1e-6 && dp > 0) {
      // Tangent joint (e.g. rounded rectangle line-arc join).
      corners.push([v[0] + nb[0] * distance, v[1] + nb[1] * distance]);
    } else if (prev.kind === 'line' && curr.kind === 'line') {
      if (Math.abs(cr) < 1e-7) return null;
      const pa: XY = [v[0] + na[0] * distance, v[1] + na[1] * distance];
      const pb: XY = [v[0] + nb[0] * distance, v[1] + nb[1] * distance];
      const tParam = ((pb[0] - pa[0]) * tb[1] - (pb[1] - pa[1]) * tb[0]) / cr;
      const corner: XY = [pa[0] + ta[0] * tParam, pa[1] + ta[1] * tParam];
      // Reject extreme spikes.
      if (dist2(corner, v) > 10 * Math.abs(distance) + 1) return null;
      corners.push(corner);
    } else {
      return null;
    }
  }

  const out: CurveSegment2[] = [];
  for (let i = 0; i < n; i++) {
    const s = simplified[i];
    const p0 = corners[i], p1 = corners[(i + 1) % n];
    if (s.kind === 'line') {
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      const origDx = s.b[0] - s.a[0], origDy = s.b[1] - s.a[1];
      if (dx * origDx + dy * origDy <= 1e-9) return null;
      out.push({ kind: 'line', a: p0, b: p1, tag });
    } else if (s.kind === 'arc') {
      const r = s.r + (s.sweep >= 0 ? distance : -distance);
      if (!(r > 1e-4)) return null;
      out.push({ kind: 'arc', c: s.c, r, t0: s.t0, sweep: s.sweep, tag });
    } else {
      return null;
    }
  }
  return ringSignedArea(out) > 1e-6 ? out : null;
}

const ringsOf = (regions: readonly CurveRegion2[]) => regions.flatMap(r => [r.outer, ...r.holes]);

/** Build a closed circle profile for prismaticFromProfile / draftedExtrusion. */
function circleProfile(center: XY, radius: number): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [center[0] + radius, center[1]], center, direction: 'ccw' },
    { kind: 'arc', start: [center[0] - radius, center[1]], center, direction: 'ccw' },
  ];
}

/** Build a CCW CurveSegment2[] ring from polygon vertices. */
function polyRing(pts: readonly XY[], tag?: string): CurveSegment2[] {
  const out: CurveSegment2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if (dist2(b, a) > 1e-9) {
      out.push(tag === undefined ? { kind: 'line', a, b } : { kind: 'line', a, b, tag });
    }
  }
  return out;
}

/** Build a CCW CurveSegment2[] circle ring. */
function circleRing(center: XY, radius: number, tag?: string): CurveSegment2[] {
  return [tag === undefined
    ? { kind: 'arc', c: center, r: radius, t0: 0, sweep: TAU }
    : { kind: 'arc', c: center, r: radius, t0: 0, sweep: TAU, tag }];
}

/** Build a PrismaticSolid from arbitrary 2D CurveRegion2[] across [z0, z1] with cap tags. */
function prismaticFromRegions(regions: readonly CurveRegion2[], z0: number, z1: number, tag: string): PrismaticSolid {
  const tagged = regions.map(r => ({
    outer: r.outer.map((s, i) => ({ ...s, tag: s.tag || `${tag}.side${i}` })),
    holes: r.holes.map((h, hi) => h.map((s, si) => ({ ...s, tag: s.tag || `${tag}.hole${hi}.side${si}` }))),
  }));
  const lo = Math.min(z0, z1), hi = Math.max(z0, z1);
  return {
    kind: 'prismatic-solid',
    slabs: [{ z0: lo, z1: hi, regions: tagged }],
    caps: [
      { z: lo, regions: tagged, tag: `${tag}.bottom` },
      { z: hi, regions: tagged, tag: `${tag}.top` },
    ],
  };
}

/** Re-tag all segments of a CurveRegion2 array with a given tag prefix. */
function retagRegions(regions: readonly CurveRegion2[], tag: string): CurveRegion2[] {
  return regions.map((r, ri) => ({
    outer: r.outer.map((s, si) => ({ ...s, tag: `${tag}.r${ri}.side${si}` })),
    holes: r.holes.map((h, hi) => h.map((s, si) => ({ ...s, tag: `${tag}.r${ri}.hole${hi}.side${si}` }))),
  }));
}

/** Map a 2D user-coordinate CurveSegment2 ring to local right-handed frame coordinates (handles vSign = -1). */
export function ringToLocalFrame(ring: readonly CurveSegment2[], vSign: 1 | -1): CurveSegment2[] {
  if (vSign === 1) return [...ring];
  const mapped: CurveSegment2[] = ring.map(s => {
    if (s.kind === 'line') return { ...s, a: [s.a[0], -s.a[1]], b: [s.b[0], -s.b[1]] };
    if (s.kind === 'arc') return { ...s, c: [s.c[0], -s.c[1]], t0: -s.t0, sweep: -s.sweep };
    return s;
  });
  // Reflection reverses orientation; reverse back so material stays on the left.
  return mapped.reverse().map(segReverse);
}

export function regionsToLocalFrame(regions: readonly CurveRegion2[], vSign: 1 | -1): CurveRegion2[] {
  if (vSign === 1) return [...regions];
  return regions.map(r => ({
    outer: ringToLocalFrame(r.outer, -1),
    holes: r.holes.map(h => ringToLocalFrame(h, -1)),
  }));
}

// ----------------------------------------------------------------------------------------------------
// 1. Mounting Boss
// ----------------------------------------------------------------------------------------------------

export interface MountingBossParams {
  readonly center: XY;
  readonly outerDiameter: number;
  readonly height: number;
  readonly holeDiameter: number;
  readonly holeDepth: number;
  readonly draftDeg: number;
  readonly ribCount: number;
  readonly ribThickness: number;
  readonly ribHeight: number;
  readonly ribLength: number;
  readonly ribAngleDeg: number;
}

export interface MountingBossBuildResult {
  /** Fast upright prismatic boss+ribs and optional hole cutter when target is upright on ±Z with 0° draft. */
  readonly upright?: {
    readonly additive: PrismaticSolid;
    readonly hole: PrismaticSolid | null;
  };
  /** General world-placed B-rep solids (boss, ribs, optional hole cutter). */
  readonly general?: {
    readonly boss: Brep;
    readonly ribs: readonly Brep[];
    readonly hole: Brep | null;
  };
}

export function buildMountingBossTools(
  brep: Brep,
  targetIsUpright: boolean,
  frame: EnclosureFaceFrame,
  params: MountingBossParams,
  at: string,
  fail: EnclosureFail,
): MountingBossBuildResult {
  const {
    center, outerDiameter, height, holeDiameter, holeDepth, draftDeg,
    ribCount, ribThickness, ribHeight, ribLength, ribAngleDeg,
  } = params;
  const outerRadius = outerDiameter / 2;
  const holeRadius = holeDiameter / 2;
  const draftRad = (draftDeg * Math.PI) / 180;
  const topOuterRadius = outerRadius - height * Math.tan(draftRad);

  if (!(outerRadius >= 0.2)) fail('PARAMETER', 'mounting boss outerDiameter must be at least 0.4 mm');
  if (!(height >= 0.1)) fail('PARAMETER', 'mounting boss height must be at least 0.1 mm');
  if (!(draftDeg >= 0 && draftDeg < 30)) fail('PARAMETER', 'mounting boss draftDeg must be between 0 and 30 degrees');
  if (!(topOuterRadius >= 0.15)) fail('PARAMETER', 'mounting boss draftDeg collapses the boss top before reaching height');
  if (holeDiameter < 0) fail('PARAMETER', 'mounting boss holeDiameter must be non-negative');
  if (holeDiameter > 0) {
    if (!(holeRadius <= topOuterRadius - 0.1)) {
      fail('PARAMETER', `mounting boss holeDiameter (${holeDiameter} mm) leaves less than 0.1 mm wall at the top (top OD ${(2 * topOuterRadius).toFixed(2)} mm)`);
    }
    if (!(holeDepth >= 0.1)) fail('PARAMETER', 'mounting boss holeDepth must be at least 0.1 mm when holeDiameter > 0');
  }
  if (!Number.isInteger(ribCount) || ribCount < 0 || ribCount > 12) {
    fail('PARAMETER', 'mounting boss ribCount must be an integer between 0 and 12');
  }
  if (ribCount > 0) {
    if (!(ribThickness >= 0.1 && ribThickness < outerDiameter)) {
      fail('PARAMETER', 'mounting boss ribThickness must be positive and narrower than outerDiameter');
    }
    if (!(ribHeight >= 0.1 && ribHeight <= height + EPS)) {
      fail('PARAMETER', 'mounting boss ribHeight must be positive and at most boss height');
    }
    if (!(ribLength >= 0.1)) fail('PARAMETER', 'mounting boss ribLength must be at least 0.1 mm');
  }

  // Extract host face 2D boundary so radial stiffening ribs are clipped cleanly to the host face
  // (e.g. terminating at an enclosure's inner walls instead of protruding through outer walls).
  const faceLoops = ribCount > 0 ? extractFaceLoops2D(brep, frame) : { outer: [], inner: [] };
  const faceOuterCCW = faceLoops.outer.map(ensureCCW);
  const faceInnerCCW = faceLoops.inner.map(ensureCCW);
  const faceTol = faceOuterCCW.length ? curveTolerance([...faceOuterCCW, ...faceInnerCCW]) : 1e-4;
  const faceRegions: CurveRegion2[] = faceOuterCCW.length
    ? (faceInnerCCW.length
        ? booleanCurveRegions(faceOuterCCW, faceInnerCCW, 'difference', faceTol)
        : faceOuterCCW.map(o => ({ outer: o, holes: [] as CurveSegment2[][] })))
    : [];
  const faceRings = ringsOf(faceRegions);

  const clipRibToHostFace = (
    cx: number,
    cy: number,
    dir: XY,
    alongMin: number,
    alongMax: number,
    halfThick: number,
  ): CurveRegion2[] => {
    const perp: XY = [-dir[1], dir[0]];
    const pt = (a: number, b: number): XY => [cx + dir[0] * a + perp[0] * b, cy + dir[1] * a + perp[1] * b];
    const ribRing = ensureCCW(polyRing([
      pt(alongMin, -halfThick),
      pt(alongMax, -halfThick),
      pt(alongMax, halfThick),
      pt(alongMin, halfThick),
    ]));
    if (!faceRings.length) return [{ outer: ribRing, holes: [] }];
    const clipped = booleanCurveRegions([ribRing], faceRings, 'intersection', faceTol);
    return clipped.filter(r => regionArea(r) > 1e-4);
  };

  const shiftRegions2D = (regions: readonly CurveRegion2[], dx: number, dy: number): CurveRegion2[] => {
    const shiftSeg = (s: CurveSegment2): CurveSegment2 => {
      if (s.kind === 'line') return { ...s, a: [s.a[0] + dx, s.a[1] + dy], b: [s.b[0] + dx, s.b[1] + dy] };
      if (s.kind === 'arc') return { ...s, c: [s.c[0] + dx, s.c[1] + dy] };
      const baseF = s.f;
      return {
        ...s,
        f: (t: number): XY => {
          const p = baseF(t);
          return [p[0] + dx, p[1] + dy];
        },
        ...(s.nurbs ? { nurbs: { ...s.nurbs, controlPoints: s.nurbs.controlPoints.map(p => [p[0] + dx, p[1] + dy] as XY) } } : {}),
      };
    };
    return regions.map(r => ({
      outer: r.outer.map(shiftSeg),
      holes: r.holes.map(h => h.map(shiftSeg)),
    }));
  };

  // Fast & exact upright prismatic path (0° draft on ±Z face of upright target).
  if (targetIsUpright && frame.cardinalAxis === 'z' && draftDeg === 0) {
    const z0 = frame.origin[2];
    const sign = frame.cardinalSign;
    const zLo = sign > 0 ? z0 : z0 - height;
    let additive = prismaticFromProfile({
      outer: circleProfile(center, outerRadius),
      from: zLo,
      height,
      tag: `${at}.boss`,
    });
    if (ribCount > 0) {
      const zRibLo = sign > 0 ? z0 : z0 - ribHeight;
      const baseAngle = (ribAngleDeg * Math.PI) / 180;
      for (let k = 0; k < ribCount; k++) {
        const theta = baseAngle + (TAU * k) / ribCount;
        const dir: XY = [Math.cos(theta), Math.sin(theta)];
        const clipped = clipRibToHostFace(center[0], center[1], dir, 0, outerRadius + ribLength, ribThickness / 2);
        if (!clipped.length) continue;
        const ribPrism = prismaticFromRegions(
          retagRegions(clipped, `${at}.rib${k}`),
          zRibLo,
          zRibLo + ribHeight,
          `${at}.rib${k}`,
        );
        additive = booleanPrismatic(additive, ribPrism, 'union');
      }
    }
    let hole: PrismaticSolid | null = null;
    if (holeDiameter > 0) {
      const over = 0.5;
      const hLo = sign > 0 ? z0 + height - holeDepth : z0 - height - over;
      hole = prismaticFromProfile({
        outer: circleProfile(center, holeRadius),
        from: hLo,
        height: holeDepth + over,
        tag: `${at}.hole`,
      });
    }
    return { upright: { additive, hole } };
  }

  // General B-rep path (drafted boss, non-Z planar face, or general B-rep target).
  const center3D = frameToWorld(frame, center[0], center[1], 0);
  const wallT = measureWallThickness(brep, center3D, frame.normal);
  const embed = Number.isFinite(wallT) && wallT > 0.15 ? Math.min(0.4, wallT * 0.35) : 0.25;
  const placement = frameAffine(frame, center[0], center[1], 0);

  let localBoss: Brep;
  if (draftDeg > 0) {
    const baseR = outerRadius + embed * Math.tan(draftRad);
    localBoss = draftedExtrusion({
      profile: circleProfile([0, 0], baseR),
      z0: -embed,
      z1: height,
      draft: draftDeg,
      tag: `${at}.boss`,
      id: `${at}_boss`,
    });
  } else {
    const prism = prismaticFromProfile({
      outer: circleProfile([0, 0], outerRadius),
      from: -embed,
      height: height + embed,
      tag: `${at}.boss`,
    });
    localBoss = brepFromPrismatic(prism, { id: `${at}_boss` });
  }
  const boss = transformBrep(localBoss, placement);

  const ribs: Brep[] = [];
  if (ribCount > 0) {
    const baseAngle = (ribAngleDeg * Math.PI) / 180;
    const ribTopR = outerRadius - ribHeight * Math.tan(draftRad);
    // Keep ribs starting inside the boss core (away from exact cone apex/axis singularity, yet overlapping solidly).
    const rStart = clamp(holeRadius > 0 ? holeRadius * 0.5 : outerRadius * 0.25, 0.05, ribTopR * 0.35);
    const ribEmbed = Math.min(embed, ribHeight * 0.5);
    for (let k = 0; k < ribCount; k++) {
      const thetaUV = baseAngle + (TAU * k) / ribCount;
      const dirUV: XY = [Math.cos(thetaUV), Math.sin(thetaUV)];
      const clippedUV = clipRibToHostFace(center[0], center[1], dirUV, rStart, outerRadius + ribLength, ribThickness / 2);
      if (!clippedUV.length) continue;
      const localRegions = regionsToLocalFrame(shiftRegions2D(clippedUV, -center[0], -center[1]), frame.vSign);
      const localRibPrism = prismaticFromRegions(
        retagRegions(localRegions, `${at}.rib${k}`),
        -ribEmbed,
        ribHeight,
        `${at}.rib${k}`,
      );
      const localRib = brepFromPrismatic(localRibPrism, { id: `${at}_rib${k}` });
      ribs.push(transformBrep(localRib, placement));
    }
  }

  let hole: Brep | null = null;
  if (holeDiameter > 0) {
    const over = 0.5;
    const localHolePrism = prismaticFromProfile({
      outer: circleProfile([0, 0], holeRadius),
      from: height - holeDepth,
      height: holeDepth + over,
      tag: `${at}.hole`,
    });
    hole = transformBrep(brepFromPrismatic(localHolePrism, { id: `${at}_hole` }), placement);
  }

  return { general: { boss, ribs, hole } };
}

// ----------------------------------------------------------------------------------------------------
// 2. Lip & Groove
// ----------------------------------------------------------------------------------------------------

export interface LipGrooveParams {
  readonly lipHeight: number;
  readonly lipThickness: number;
  readonly clearance: number;
  readonly side: LipGrooveSide;
  readonly mode: LipGrooveMode;
}

export interface LipGrooveBuildResult {
  readonly operation: 'union' | 'difference';
  readonly upright?: PrismaticSolid;
  readonly general?: Brep;
}

export function buildLipGrooveTool(
  brep: Brep,
  targetIsUpright: boolean,
  frame: EnclosureFaceFrame,
  params: LipGrooveParams,
  at: string,
  fail: EnclosureFail,
): LipGrooveBuildResult {
  const { lipHeight, lipThickness, clearance, side, mode } = params;
  if (!(lipHeight >= 0.1)) fail('PARAMETER', 'lip-groove lipHeight must be at least 0.1 mm');
  if (!(lipThickness >= 0.1)) fail('PARAMETER', 'lip-groove lipThickness must be at least 0.1 mm');
  if (!(clearance >= 0)) fail('PARAMETER', 'lip-groove clearance must be non-negative');

  const effectiveWidth = mode === 'lip' ? lipThickness - clearance : lipThickness + clearance;
  if (!(effectiveWidth >= 0.05)) {
    fail('PARAMETER', `lip-groove clearance (${clearance} mm) must be smaller than lipThickness (${lipThickness} mm)`);
  }

  const loops = extractFaceLoops2D(brep, frame);
  if (!loops.outer.length || !loops.inner.length) {
    fail('SELECTION', 'lip-groove requires an open shelled rim face with both an outer perimeter and an inner cavity loop');
  }
  const outerCCW = loops.outer.map(ensureCCW);
  const innerCCW = loops.inner.map(ensureCCW);
  const tol = curveTolerance([...outerCCW, ...innerCCW]);

  const rimRegions = booleanCurveRegions(outerCCW, innerCCW, 'difference', tol);
  const rimArea = rimRegions.reduce((acc, r) => acc + regionArea(r), 0);
  if (!rimRegions.length || !(rimArea > 1e-4)) {
    fail('GEOMETRY', 'lip-groove could not extract a non-degenerate rim region from the selected face');
  }

  let rawBand: CurveRegion2[];
  if (side === 'outer') {
    const erodedRings: (readonly CurveSegment2[])[] = [];
    for (const o of outerCCW) {
      const sharp = trySharpOffsetRing(o, -effectiveWidth, `${at}.step`);
      if (sharp) {
        erodedRings.push(sharp);
      } else {
        const eroded = erodeSection([{ outer: o, holes: [] }], effectiveWidth, () => false, () => `${at}.step`, tol);
        erodedRings.push(...ringsOf(eroded));
      }
    }
    rawBand = erodedRings.length
      ? booleanCurveRegions(outerCCW, erodedRings, 'difference', tol)
      : rimRegions;
  } else {
    const grownRings: (readonly CurveSegment2[])[] = [];
    for (const inn of innerCCW) {
      const sharp = trySharpOffsetRing(inn, effectiveWidth, `${at}.step`);
      if (sharp) {
        grownRings.push(sharp);
      } else {
        const grown = growSection([{ outer: inn, holes: [] }], effectiveWidth, tol);
        grownRings.push(...ringsOf(grown));
      }
    }
    rawBand = booleanCurveRegions(grownRings, innerCCW, 'difference', tol);
  }

  const bandRegions = retagRegions(
    booleanCurveRegions(ringsOf(rawBand), ringsOf(rimRegions), 'intersection', tol),
    `${at}.${mode}`,
  );
  const bandArea = bandRegions.reduce((acc, r) => acc + regionArea(r), 0);
  if (!bandRegions.length || !(bandArea > 1e-4)) {
    fail('PARAMETER', 'lip-groove dimensions produced an empty mating flange on the selected rim');
  }
  if (bandArea >= rimArea * 0.995) {
    fail('PARAMETER', 'lip-groove thickness (with clearance) exceeds the rim wall thickness and leaves no mating step');
  }

  const operation: 'union' | 'difference' = mode === 'lip' ? 'union' : 'difference';

  if (targetIsUpright && frame.cardinalAxis === 'z') {
    const zRim = frame.origin[2];
    const sign = frame.cardinalSign;
    if (mode === 'lip') {
      const z0 = sign > 0 ? zRim : zRim - lipHeight;
      const z1 = sign > 0 ? zRim + lipHeight : zRim;
      return { operation, upright: prismaticFromRegions(bandRegions, z0, z1, `${at}.lip`) };
    }
    const over = 0.5;
    const z0 = sign > 0 ? zRim - lipHeight : zRim - over;
    const z1 = sign > 0 ? zRim + over : zRim + lipHeight;
    return { operation, upright: prismaticFromRegions(bandRegions, z0, z1, `${at}.groove`) };
  }

  // General / non-Z B-rep path.
  const localRegions = regionsToLocalFrame(bandRegions, frame.vSign);
  const placement = frameAffine(frame, 0, 0, 0);
  let localPrism: PrismaticSolid;
  if (mode === 'lip') {
    // Embed slightly into rim wall so analytic/polyhedral union has positive volume overlap.
    const samplePt = regionInteriorPoint(bandRegions[0]);
    const wallT = samplePt ? measureWallThickness(brep, frameToWorld(frame, samplePt[0], samplePt[1], 0), frame.normal) : Infinity;
    const embed = Number.isFinite(wallT) && wallT > 0.2 ? Math.min(0.4, wallT * 0.3, lipHeight * 0.5) : Math.min(0.3, lipHeight * 0.5);
    localPrism = prismaticFromRegions(localRegions, -embed, lipHeight, `${at}.lip`);
  } else {
    localPrism = prismaticFromRegions(localRegions, -lipHeight, 0.5, `${at}.groove`);
  }
  const localBrep = brepFromPrismatic(localPrism, { id: `${at}_${mode}` });
  return { operation, general: transformBrep(localBrep, placement) };
}

// ----------------------------------------------------------------------------------------------------
// 3. Snap-Fit Hook
// ----------------------------------------------------------------------------------------------------

export interface SnapFitParams {
  readonly position: XY;
  readonly directionDeg: number;
  readonly baseThickness: number;
  readonly tipThickness: number;
  readonly beamLength: number;
  readonly width: number;
  readonly hookUndercut: number;
  readonly entryAngleDeg: number;
  readonly retentionAngleDeg: number;
}

export function buildSnapFitTool(
  brep: Brep,
  frame: EnclosureFaceFrame,
  params: SnapFitParams,
  at: string,
  fail: EnclosureFail,
): Brep {
  const {
    position, directionDeg, baseThickness, tipThickness, beamLength, width,
    hookUndercut, entryAngleDeg, retentionAngleDeg,
  } = params;

  if (!(baseThickness >= 0.2)) fail('PARAMETER', 'snap-fit baseThickness must be at least 0.2 mm');
  if (!(tipThickness >= 0.15)) fail('PARAMETER', 'snap-fit tipThickness must be at least 0.15 mm');
  if (!(beamLength >= 0.5)) fail('PARAMETER', 'snap-fit beamLength must be at least 0.5 mm');
  if (!(width >= 0.3)) fail('PARAMETER', 'snap-fit width must be at least 0.3 mm');
  if (!(hookUndercut >= 0.1)) fail('PARAMETER', 'snap-fit hookUndercut must be at least 0.1 mm');
  if (!(entryAngleDeg >= 5 && entryAngleDeg <= 85)) fail('PARAMETER', 'snap-fit entryAngleDeg must be between 5 and 85 degrees');
  if (!(retentionAngleDeg >= 15 && retentionAngleDeg <= 90)) fail('PARAMETER', 'snap-fit retentionAngleDeg must be between 15 and 90 degrees');

  const pos3D = frameToWorld(frame, position[0], position[1], 0);
  const wallT = measureWallThickness(brep, pos3D, frame.normal);
  const embed = Number.isFinite(wallT) && wallT > 0.2 ? Math.min(0.5, wallT * 0.35) : 0.3;

  // Build 2D cantilever side-profile in (x, z) centered on the root thickness at x = 0.
  const xBack = -baseThickness / 2;
  const xRootFront = baseThickness / 2;
  const xNeckFront = xBack + tipThickness;
  const xBarb = xNeckFront + hookUndercut;

  const dzRet = retentionAngleDeg >= 89.99 ? 0 : hookUndercut / Math.tan((retentionAngleDeg * Math.PI) / 180);
  const barbFlat = clamp(tipThickness * 0.25, 0.1, 0.35);
  const dzEntry = hookUndercut / Math.tan((entryAngleDeg * Math.PI) / 180);

  const zRetStart = beamLength;
  const zBarbLo = zRetStart + dzRet;
  const zBarbHi = zBarbLo + barbFlat;
  const zTop = zBarbHi + dzEntry;

  const profilePts: XY[] = [
    [xBack, -embed],
    [xRootFront, -embed],
  ];
  // Add root surface knee only if beam tapers (avoids redundant collinear edge when baseThickness === tipThickness).
  if (Math.abs(xRootFront - xNeckFront) > 1e-6) {
    profilePts.push([xRootFront, 0]);
  }
  profilePts.push(
    [xNeckFront, zRetStart],
    [xBarb, zBarbLo],
    [xBarb, zBarbHi],
    [xNeckFront, zTop],
    [xBack, zTop],
  );

  const profile: ProfileSegmentInput[] = profilePts.map(p => ({ kind: 'line', start: p }));
  const prism = prismaticFromProfile({
    outer: profile,
    from: -width / 2,
    height: width,
    tag: `${at}.snap`,
  });
  const prismBrep = brepFromPrismatic(prism, { id: `${at}_snap_raw` });

  // Map prism (X=overhang, Y=beamAxis, Z=width) -> local frame (X=overhang, Y=-width, Z=beamAxis), det = +1.
  const localHook = transformBrep(prismBrep, {
    matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0],
    offset: [0, 0, 0],
  });

  // Rotate about face normal by directionDeg and translate to position on face.
  const angleRad = ((directionDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, position[0], position[1], angleRad);
  const placed = transformBrep(localHook, placement);
  const check = checkBrep(placed, { strict: true });
  if (!check.valid) fail('GEOMETRY', `snap-fit hook geometry is invalid: ${check.issues[0]}`);
  return placed;
}

// ----------------------------------------------------------------------------------------------------
// 4. Vent / Grill
// ----------------------------------------------------------------------------------------------------

export interface VentParams {
  readonly boundaryRing: readonly CurveSegment2[];
  readonly pattern: VentPattern;
  readonly rimWidth: number;
  readonly sparWidth: number;
  readonly slotWidth: number;
  readonly depth: number | null;
  readonly angleDeg: number;
  readonly spokeCount: number;
  /** Optional analytic inward margin (mm) from host face boundaries/holes to resolve exact 0-thickness tangent pinches (#4196). */
  readonly pinchReliefMM?: number;
}

export interface VentBuildResult {
  readonly upright?: PrismaticSolid;
  readonly general?: readonly Brep[];
}

function rotatePoint2D(p: XY, c: XY, cosA: number, sinA: number): XY {
  const dx = p[0] - c[0], dy = p[1] - c[1];
  return [c[0] + dx * cosA - dy * sinA, c[1] + dx * sinA + dy * cosA];
}

function regionsBounds2D(regions: readonly CurveRegion2[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of regions) {
    for (const p of sampleRing(r.outer, Math.PI / 32)) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  return { minX, minY, maxX, maxY };
}

function pointInsideRegions2D(p: XY, regions: readonly CurveRegion2[]): boolean {
  for (const r of regions) {
    const outerPoly = sampleRing(r.outer, Math.PI / 24);
    if (!pointInPolygon(p, outerPoly)) continue;
    let inHole = false;
    for (const h of r.holes) {
      if (pointInPolygon(p, sampleRing(h, Math.PI / 24))) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function faceRegions2D(brep: Brep, frame: EnclosureFaceFrame): { regions: CurveRegion2[]; tol: number; hasOuter: boolean } {
  const loops = extractFaceLoops2D(brep, frame);
  if (!loops.outer.length) return { regions: [], tol: 1e-6, hasOuter: false };
  const outer = loops.outer.map(ensureCCW);
  const inner = loops.inner.map(ensureCCW);
  const tol = curveTolerance([...outer, ...inner]);
  return { regions: booleanCurveRegions(outer, inner, 'difference', tol), tol, hasOuter: true };
}

export function buildVentBoundaryRing(
  kind: 'rectangle' | 'circle',
  center: XY,
  width: number,
  height: number,
): CurveSegment2[] {
  if (kind === 'circle') {
    return circleRing(center, width / 2);
  }
  const hw = width / 2, hh = height / 2;
  return polyRing([
    [center[0] - hw, center[1] - hh],
    [center[0] + hw, center[1] - hh],
    [center[0] + hw, center[1] + hh],
    [center[0] - hw, center[1] + hh],
  ]);
}

export function buildVentCutoutTools(
  brep: Brep,
  targetIsUpright: boolean,
  frame: EnclosureFaceFrame,
  params: VentParams,
  at: string,
  fail: EnclosureFail,
): VentBuildResult {
  const { boundaryRing, pattern, rimWidth, sparWidth, slotWidth, depth, angleDeg, spokeCount } = params;
  if (!(rimWidth >= 0)) fail('PARAMETER', 'vent rimWidth must be non-negative');
  if (!(sparWidth >= 0.2)) fail('PARAMETER', 'vent sparWidth must be at least 0.2 mm');
  if (!(slotWidth >= 0.3)) fail('PARAMETER', 'vent slotWidth must be at least 0.3 mm');
  if (depth !== null && !(depth >= 0.1)) fail('PARAMETER', 'vent depth must be at least 0.1 mm when specified');
  if (pattern === 'radial' && (!Number.isInteger(spokeCount) || spokeCount < 3 || spokeCount > 16)) {
    fail('PARAMETER', 'radial vent spokeCount must be an integer between 3 and 16');
  }

  const boundaryCCW = ensureCCW(boundaryRing);
  const tol = curveTolerance([boundaryCCW]);
  const baseRegions = booleanCurveRegions([boundaryCCW], [], 'union', tol);
  if (!baseRegions.length) fail('PARAMETER', 'vent boundary must enclose positive area');

  // Erode boundary inward by rimWidth.
  let innerRegions: CurveRegion2[];
  if (rimWidth > 1e-6) {
    const sharp = trySharpOffsetRing(boundaryCCW, -rimWidth, `${at}.rim`);
    if (sharp) {
      innerRegions = booleanCurveRegions([sharp], [], 'union', tol);
    } else {
      innerRegions = erodeSection(baseRegions, rimWidth, () => false, () => `${at}.rim`, tol);
    }
  } else {
    innerRegions = baseRegions;
  }
  if (!innerRegions.length || innerRegions.reduce((a, r) => a + regionArea(r), 0) < 0.1) {
    fail('PARAMETER', 'vent rimWidth is too large for the vent boundary and leaves no opening area');
  }

  const bbox = regionsBounds2D(innerRegions);
  const cx = (bbox.minX + bbox.maxX) / 2;
  const cy = (bbox.minY + bbox.maxY) / 2;
  const spanX = bbox.maxX - bbox.minX;
  const spanY = bbox.maxY - bbox.minY;
  const diag = Math.hypot(spanX, spanY);
  const angleRad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(angleRad), sinA = Math.sin(angleRad);
  const center: XY = [cx, cy];

  let cutoutRegions: CurveRegion2[] = [];

  if (pattern === 'linear') {
    const pitch = slotWidth + sparWidth;
    const halfSpan = diag / 2 + pitch;
    const countHalf = Math.min(48, Math.ceil(halfSpan / pitch));
    const slotRings: CurveSegment2[][] = [];
    for (let k = -countHalf; k <= countHalf; k++) {
      const yMid = cy + k * pitch;
      const y0 = yMid - slotWidth / 2;
      const y1 = yMid + slotWidth / 2;
      const pts: XY[] = [
        rotatePoint2D([cx - halfSpan, y0], center, cosA, sinA),
        rotatePoint2D([cx + halfSpan, y0], center, cosA, sinA),
        rotatePoint2D([cx + halfSpan, y1], center, cosA, sinA),
        rotatePoint2D([cx - halfSpan, y1], center, cosA, sinA),
      ];
      slotRings.push(polyRing(pts));
    }
    let clipped = booleanCurveRegions(slotRings, ringsOf(innerRegions), 'intersection', tol);
    // Add a central cross-spar for wide linear vents so long thin ribs stay supported.
    if (spanX >= Math.max(4 * slotWidth, 24) && sparWidth > 0) {
      const sx0 = cx - sparWidth / 2, sx1 = cx + sparWidth / 2;
      const sparPts: XY[] = [
        rotatePoint2D([sx0, cy - halfSpan], center, cosA, sinA),
        rotatePoint2D([sx1, cy - halfSpan], center, cosA, sinA),
        rotatePoint2D([sx1, cy + halfSpan], center, cosA, sinA),
        rotatePoint2D([sx0, cy + halfSpan], center, cosA, sinA),
      ];
      clipped = booleanCurveRegions(ringsOf(clipped), [polyRing(sparPts)], 'difference', tol);
    }
    cutoutRegions = clipped;
  } else if (pattern === 'honeycomb') {
    const pitch = slotWidth + sparWidth;
    const hexR = slotWidth / Math.sqrt(3); // circumradius for flat-to-flat = slotWidth
    const dx = pitch;
    const dy = (pitch * Math.sqrt(3)) / 2;
    const cols = Math.min(32, Math.ceil(diag / (2 * dx)) + 2);
    const rows = Math.min(32, Math.ceil(diag / (2 * dy)) + 2);
    const wholeHexRings: CurveSegment2[][] = [];
    const allHexRings: CurveSegment2[][] = [];

    for (let row = -rows; row <= rows; row++) {
      const xShift = (Math.abs(row) % 2) * (dx / 2);
      for (let col = -cols; col <= cols; col++) {
        const hx = cx + col * dx + xShift;
        const hy = cy + row * dy;
        const hCenter = rotatePoint2D([hx, hy], center, cosA, sinA);
        const verts: XY[] = [];
        for (let v = 0; v < 6; v++) {
          // Pointy-top hexagon: flat-to-flat along X equals slotWidth.
          const a = (Math.PI / 6) + (v * Math.PI) / 3;
          const local: XY = [hx + hexR * Math.cos(a), hy + hexR * Math.sin(a)];
          verts.push(rotatePoint2D(local, center, cosA, sinA));
        }
        const ring = polyRing(verts);
        allHexRings.push(ring);
        if (pointInsideRegions2D(hCenter, innerRegions) && verts.every(v => pointInsideRegions2D(v, innerRegions))) {
          wholeHexRings.push(ring);
        }
      }
    }
    if (wholeHexRings.length > 0) {
      cutoutRegions = booleanCurveRegions(wholeHexRings, [], 'union', tol);
    } else {
      // Fallback: clip hexagons against innerRegions when boundary is tight.
      const clipped = booleanCurveRegions(allHexRings, ringsOf(innerRegions), 'intersection', tol);
      cutoutRegions = clipped.filter(r => regionArea(r) >= 0.2 * slotWidth * slotWidth);
    }
  } else {
    // Radial concentric circular-arc slots separated by radial spars.
    const pitch = slotWidth + sparWidth;
    const rStart = Math.max(sparWidth, slotWidth * 0.6);
    const rMax = diag / 2 + pitch;
    const ringCount = Math.min(24, Math.floor((rMax - rStart) / pitch) + 1);
    let annuli: CurveRegion2[] = [];
    for (let k = 0; k < ringCount; k++) {
      const rIn = rStart + k * pitch;
      const rOut = rIn + slotWidth;
      const ann = booleanCurveRegions([circleRing(center, rOut)], [circleRing(center, rIn)], 'difference', tol);
      annuli = annuli.length ? booleanCurveRegions(ringsOf(annuli), ringsOf(ann), 'union', tol) : ann;
    }
    // Subtract radial spars emanating from center.
    const spokeRings: CurveSegment2[][] = [];
    const spokeLen = rMax + 2;
    for (let j = 0; j < spokeCount; j++) {
      const a = angleRad + (TAU * j) / spokeCount;
      const dir: XY = [Math.cos(a), Math.sin(a)];
      const perp: XY = [-dir[1], dir[0]];
      const hw = sparWidth / 2;
      const pt = (s: number, t: number): XY => [cx + dir[0] * s + perp[0] * t, cy + dir[1] * s + perp[1] * t];
      spokeRings.push(polyRing([pt(0, -hw), pt(spokeLen, -hw), pt(spokeLen, hw), pt(0, hw)]));
    }
    const withoutSpokes = annuli.length
      ? booleanCurveRegions(ringsOf(annuli), spokeRings, 'difference', tol)
      : [];
    cutoutRegions = withoutSpokes.length
      ? booleanCurveRegions(ringsOf(withoutSpokes), ringsOf(innerRegions), 'intersection', tol)
      : [];
  }

  const pinchRelief = params.pinchReliefMM ?? 0;
  if (pinchRelief > 1e-6 && cutoutRegions.length) {
    const { regions: fr, tol: ft } = faceRegions2D(brep, frame);
    const sf = fr.length ? erodeSection(fr, pinchRelief, () => false, () => `${at}.relief`, ft) : [];
    if (sf.length) cutoutRegions = booleanCurveRegions(ringsOf(cutoutRegions), ringsOf(sf), 'intersection', Math.max(tol, ft));
  }

  // Filter out microscopic slivers that could degrade downstream Booleans.
  const minArea = Math.max(1e-3, 0.05 * slotWidth * slotWidth);
  cutoutRegions = retagRegions(cutoutRegions.filter(r => regionArea(r) >= minArea), `${at}.vent`);
  if (!cutoutRegions.length) {
    fail('PARAMETER', `vent (${pattern}) produced no openings inside the boundary with rimWidth=${rimWidth}, sparWidth=${sparWidth}, slotWidth=${slotWidth}`);
  }

  // Probe local wall thickness across sample cutout interiors when depth is omitted (through local wall).
  let cutDepth: number;
  if (depth !== null) {
    cutDepth = depth;
  } else {
    const probes: Point[] = [];
    for (const r of cutoutRegions.slice(0, 8)) {
      const pt = regionInteriorPoint(r);
      if (pt) probes.push(frameToWorld(frame, pt[0], pt[1], 0));
    }
    const wallT = measureWallThickness(brep, frameToWorld(frame, cx, cy, 0), frame.normal, probes);
    if (!Number.isFinite(wallT) || !(wallT > CadNumericPolicy.linearTolerance)) {
      fail('GEOMETRY', 'vent could not determine local wall thickness; specify an explicit cut depth');
    }
    cutDepth = wallT + 0.25;
  }

  const over = 0.25;

  if (targetIsUpright && frame.cardinalAxis === 'z') {
    const zFace = frame.origin[2];
    const sign = frame.cardinalSign;
    const z0 = sign > 0 ? zFace - cutDepth : zFace - over;
    const z1 = sign > 0 ? zFace + over : zFace + cutDepth;
    return { upright: prismaticFromRegions(cutoutRegions, z0, z1, `${at}.vent`) };
  }

  // General / non-Z B-rep path: emit one single-body Brep cutter per cutout opening.
  const localRegions = regionsToLocalFrame(cutoutRegions, frame.vSign);
  const placement = frameAffine(frame, 0, 0, 0);
  const cutters: Brep[] = localRegions.map((region, idx) => {
    const prism = prismaticFromRegions([region], -cutDepth, over, `${at}.vent${idx}`);
    const localBrep = brepFromPrismatic(prism, { id: `${at}_vent_${idx}` });
    return transformBrep(localBrep, placement);
  });
  return { general: cutters };
}

// ----------------------------------------------------------------------------------------------------
// 5. Internal Stiffening Web (Rib Network)
// ----------------------------------------------------------------------------------------------------

export interface EnclosureWebParams {
  readonly pattern: WebPattern;
  readonly rows: number;
  readonly columns: number;
  readonly spokeCount: number;
  readonly ribThickness: number;
  readonly height: number;
  readonly draftDeg: number;
  readonly margin: number;
  readonly angleDeg: number;
}

export interface EnclosureWebBuildResult {
  readonly upright?: PrismaticSolid;
  readonly general?: readonly Brep[];
}

function curveRingToProfileSegments(ring: readonly CurveSegment2[]): ProfileSegmentInput[] {
  const out: ProfileSegmentInput[] = [];
  for (const s of ring) {
    if (s.kind === 'line') {
      out.push({ kind: 'line', start: s.a, ...(s.tag ? { tag: s.tag } : {}) });
    } else if (s.kind === 'arc') {
      const start: XY = [s.c[0] + s.r * Math.cos(s.t0), s.c[1] + s.r * Math.sin(s.t0)];
      out.push({
        kind: 'arc',
        start,
        center: s.c,
        direction: s.sweep >= 0 ? 'ccw' : 'cw',
        ...(s.tag ? { tag: s.tag } : {}),
      });
    }
  }
  return out;
}

export function buildEnclosureWebTools(
  brep: Brep,
  targetIsUpright: boolean,
  frame: EnclosureFaceFrame,
  params: EnclosureWebParams,
  at: string,
  fail: EnclosureFail,
): EnclosureWebBuildResult {
  const { pattern, rows, columns, spokeCount, ribThickness, height, draftDeg, margin, angleDeg } = params;
  if (!(ribThickness >= 0.2)) fail('PARAMETER', 'web ribThickness must be at least 0.2 mm');
  if (!(height >= 0.1)) fail('PARAMETER', 'web height must be at least 0.1 mm');
  if (!(draftDeg >= 0 && draftDeg <= 15)) fail('PARAMETER', 'web draft must be in [0, 15] degrees');
  if (!(margin >= 0)) fail('PARAMETER', 'web margin must be non-negative');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'web angle must be a finite number');
  if (pattern === 'grid') {
    if (!Number.isInteger(rows) || rows < 0 || rows > 12 || !Number.isInteger(columns) || columns < 0 || columns > 12) {
      fail('PARAMETER', 'grid web rows and columns must be integers between 0 and 12');
    }
    if (rows + columns < 1) {
      fail('PARAMETER', 'grid web requires at least 1 row or 1 column');
    }
  }
  if (pattern === 'radial' && (!Number.isInteger(spokeCount) || spokeCount < 3 || spokeCount > 16)) {
    fail('PARAMETER', 'radial web spokeCount must be an integer between 3 and 16');
  }

  const draftRad = (draftDeg * Math.PI) / 180;
  if (draftDeg > 0 && ribThickness - 2 * height * Math.tan(draftRad) < 0.1) {
    fail('PARAMETER', `web ribThickness (${ribThickness} mm) tapers below 0.1 mm at top for height ${height} mm and ${draftDeg}° draft`);
  }

  const { regions: faceRegions, tol, hasOuter } = faceRegions2D(brep, frame);
  if (!hasOuter) fail('GEOMETRY', 'web host face has no outer boundary loop');
  if (!faceRegions.length) fail('GEOMETRY', 'web host face has zero area');

  let clipRegions: CurveRegion2[] = faceRegions;
  if (margin > 1e-6) {
    clipRegions = erodeSection(faceRegions, margin, () => false, () => `${at}.margin`, tol);
    if (!clipRegions.length || clipRegions.reduce((a, r) => a + regionArea(r), 0) < 0.1) {
      fail('PARAMETER', `web margin (${margin} mm) is too large for the selected face`);
    }
  }

  const bbox = regionsBounds2D(clipRegions);
  const cx = (bbox.minX + bbox.maxX) / 2;
  const cy = (bbox.minY + bbox.maxY) / 2;
  const spanX = bbox.maxX - bbox.minX;
  const spanY = bbox.maxY - bbox.minY;
  const diag = Math.hypot(spanX, spanY) + 4;
  const center: XY = [cx, cy];
  const angleRad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(angleRad), sinA = Math.sin(angleRad);

  const buildStripRings = (halfThick: number): CurveSegment2[][] => {
    const out: CurveSegment2[][] = [];
    const rotatedStrip = (ptCenter: XY, stripAngle: number, halfLen: number, startOff = -halfLen): CurveSegment2[] => {
      const ca = Math.cos(stripAngle), sa = Math.sin(stripAngle);
      const px = -sa, py = ca;
      const p = (s: number, t: number): XY => [
        ptCenter[0] + ca * s + px * t,
        ptCenter[1] + sa * s + py * t,
      ];
      return polyRing([
        p(startOff, -halfThick),
        p(halfLen, -halfThick),
        p(halfLen, halfThick),
        p(startOff, halfThick),
      ]);
    };

    if (pattern === 'grid') {
      const halfSpan = diag / 2;
      for (let i = 0; i < rows; i++) {
        const v = bbox.minY + (spanY * (i + 1)) / (rows + 1);
        const cPt = rotatePoint2D([cx, v], center, cosA, sinA);
        out.push(rotatedStrip(cPt, angleRad, halfSpan));
      }
      for (let j = 0; j < columns; j++) {
        const u = bbox.minX + (spanX * (j + 1)) / (columns + 1);
        const cPt = rotatePoint2D([u, cy], center, cosA, sinA);
        out.push(rotatedStrip(cPt, angleRad + Math.PI / 2, halfSpan));
      }
    } else if (pattern === 'cross') {
      const halfSpan = diag / 2;
      out.push(rotatedStrip(center, angleRad, halfSpan));
      out.push(rotatedStrip(center, angleRad + Math.PI / 2, halfSpan));
    } else if (pattern === 'diagonal') {
      const halfSpan = diag / 2;
      out.push(rotatedStrip(center, angleRad + Math.PI / 4, halfSpan));
      out.push(rotatedStrip(center, angleRad - Math.PI / 4, halfSpan));
    } else {
      for (let k = 0; k < spokeCount; k++) {
        const a = angleRad + (TAU * k) / spokeCount;
        out.push(rotatedStrip(center, a, diag / 2, -halfThick));
      }
    }
    return out;
  };

  const minArea = Math.max(1e-3, 0.05 * ribThickness * ribThickness);

  if (draftDeg === 0) {
    const stripRings = buildStripRings(ribThickness / 2);
    const unified = booleanCurveRegions(stripRings, [], 'union', tol);
    let webRegions = unified.length
      ? booleanCurveRegions(ringsOf(unified), ringsOf(clipRegions), 'intersection', tol)
      : [];
    webRegions = retagRegions(webRegions.filter(r => regionArea(r) >= minArea), `${at}.web`);
    if (!webRegions.length) {
      fail('PARAMETER', 'web produced no ribs inside the selected face boundary');
    }

    if (targetIsUpright && frame.cardinalAxis === 'z') {
      const zFace = frame.origin[2];
      const sign = frame.cardinalSign;
      const z0 = sign > 0 ? zFace : zFace - height;
      const z1 = sign > 0 ? zFace + height : zFace;
      return { upright: prismaticFromRegions(webRegions, z0, z1, `${at}.web`) };
    }

    const wallT = measureWallThickness(brep, frameToWorld(frame, cx, cy, 0), frame.normal);
    const embed = Number.isFinite(wallT) && wallT > 0.15 ? Math.min(0.4, wallT * 0.35, height * 0.5) : Math.min(0.25, height * 0.5);
    const localRegions = regionsToLocalFrame(webRegions, frame.vSign);
    const placement = frameAffine(frame, 0, 0, 0);
    const general: Brep[] = localRegions.map((region, idx) => {
      const prism = prismaticFromRegions([region], -embed, height, `${at}.web${idx}`);
      const localBrep = brepFromPrismatic(prism, { id: `${at}_web_${idx}` });
      return transformBrep(localBrep, placement);
    });
    return { general };
  }

  // Drafted ribs: extrude each clipped strip individually with exact mold draft and union onto the target body.
  const wallT = measureWallThickness(brep, frameToWorld(frame, cx, cy, 0), frame.normal);
  const embed = Number.isFinite(wallT) && wallT > 0.15 ? Math.min(0.4, wallT * 0.35, height * 0.5) : Math.min(0.25, height * 0.5);
  const baseHalfThick = ribThickness / 2 + embed * Math.tan(draftRad);
  const stripRings = buildStripRings(baseHalfThick);
  const placement = frameAffine(frame, 0, 0, 0);
  const general: Brep[] = [];
  let ribIdx = 0;

  for (const sr of stripRings) {
    const clipped = booleanCurveRegions([sr], ringsOf(clipRegions), 'intersection', tol)
      .filter(r => regionArea(r) >= minArea && r.holes.length === 0);
    const localRegs = regionsToLocalFrame(clipped, frame.vSign);
    for (const reg of localRegs) {
      const profile = curveRingToProfileSegments(reg.outer);
      if (profile.length < 3) continue;
      const localBrep = draftedExtrusion({
        profile,
        z0: -embed,
        z1: height,
        draft: draftDeg,
        tag: `${at}.web${ribIdx}`,
        id: `${at}_web_${ribIdx}`,
      });
      general.push(transformBrep(localBrep, placement));
      ribIdx++;
    }
  }
  if (!general.length) {
    fail('PARAMETER', 'drafted web produced no valid ribs inside the selected face boundary');
  }
  return { general };
}

export interface PlasticRestParams {
  readonly center: XY;
  readonly shape: PlasticRestShape;
  readonly mode: PlasticRestMode;
  readonly width: number;
  readonly length: number;
  readonly height: number;
  readonly cornerRadius: number;
  readonly angleDeg: number;
  readonly draftDeg: number;
  readonly rimWidth: number;
  readonly recessDepth: number;
}

export interface PlasticRestBuildResult {
  readonly additive: Brep | null;
  readonly subtractive: Brep | null;
}

function restProfile2D(shape: PlasticRestShape, width: number, length: number, cornerRadius: number): ProfileSegmentInput[] {
  const hw = width / 2;
  const hl = length / 2;
  if (shape === 'circle') {
    return circleProfile([0, 0], hw);
  }
  if (shape === 'stadium') {
    if (Math.abs(width - length) < 1e-5) return circleProfile([0, 0], hw);
    if (width > length) {
      const r = hl;
      const dx = hw - r;
      return [
        { kind: 'line', start: [-dx, -r] },
        { kind: 'arc', start: [dx, -r], center: [dx, 0], direction: 'ccw' },
        { kind: 'line', start: [dx, r] },
        { kind: 'arc', start: [-dx, r], center: [-dx, 0], direction: 'ccw' },
      ];
    }
    const r = hw;
    const dy = hl - r;
    return [
      { kind: 'line', start: [r, -dy] },
      { kind: 'arc', start: [r, dy], center: [0, dy], direction: 'ccw' },
      { kind: 'line', start: [-r, dy] },
      { kind: 'arc', start: [-r, -dy], center: [0, -dy], direction: 'ccw' },
    ];
  }
  const r = Math.max(0, Math.min(cornerRadius, hw - 1e-3, hl - 1e-3));
  if (r <= 1e-4) {
    return [
      { kind: 'line', start: [-hw, -hl] },
      { kind: 'line', start: [hw, -hl] },
      { kind: 'line', start: [hw, hl] },
      { kind: 'line', start: [-hw, hl] },
    ];
  }
  return [
    { kind: 'line', start: [-hw + r, -hl] },
    { kind: 'arc', start: [hw - r, -hl], center: [hw - r, -hl + r], direction: 'ccw' },
    { kind: 'line', start: [hw, -hl + r] },
    { kind: 'arc', start: [hw, hl - r], center: [hw - r, hl - r], direction: 'ccw' },
    { kind: 'line', start: [hw - r, hl] },
    { kind: 'arc', start: [-hw + r, hl], center: [-hw + r, hl - r], direction: 'ccw' },
    { kind: 'line', start: [-hw, hl - r] },
    { kind: 'arc', start: [-hw, -hl + r], center: [-hw + r, -hl + r], direction: 'ccw' },
  ];
}

function buildRestPrismOrDraft(
  shape: PlasticRestShape,
  width: number,
  length: number,
  cornerRadius: number,
  z0: number,
  z1: number,
  draftDeg: number,
  tag: string,
  id: string,
): Brep {
  const profile = restProfile2D(shape, width, length, cornerRadius);
  if (Math.abs(draftDeg) > 1e-6) {
    return draftedExtrusion({
      profile,
      z0,
      z1,
      draft: draftDeg,
      tag,
      id,
    });
  }
  const prism = prismaticFromProfile({
    outer: profile,
    from: z0,
    height: z1 - z0,
    tag,
  });
  return brepFromPrismatic(prism, { id });
}

/**
 * Build exact B-rep additive pad and/or subtractive recess cutter for a Plastic -> Enclosure -> Rest (#2729).
 */
export function buildPlasticRestTools(
  brep: Brep,
  frame: EnclosureFaceFrame,
  params: PlasticRestParams,
  at: string,
  fail: EnclosureFail,
): PlasticRestBuildResult {
  const { center, shape, mode, width, length: rawLength, height, cornerRadius, angleDeg, draftDeg, rimWidth, recessDepth } = params;
  const length = shape === 'circle' ? width : rawLength;

  if (!(width >= 1)) fail('PARAMETER', 'plastic rest width must be at least 1 mm');
  if (!(length >= 1)) fail('PARAMETER', 'plastic rest length must be at least 1 mm');
  if (!(height >= 0.2)) fail('PARAMETER', 'plastic rest height must be at least 0.2 mm');
  if (!(draftDeg >= 0 && draftDeg <= 25)) fail('PARAMETER', 'plastic rest draft must be between 0 and 25 degrees');
  if (cornerRadius < 0) fail('PARAMETER', 'plastic rest cornerRadius must be non-negative');
  if (shape === 'rectangle' && cornerRadius > Math.min(width, length) / 2 - 0.05) {
    fail('PARAMETER', 'plastic rest cornerRadius must be less than half of the smaller pad dimension');
  }

  const tanDraft = Math.tan((draftDeg * Math.PI) / 180);
  const deltaH = height * tanDraft;
  const topW = width - 2 * deltaH;
  const topL = length - 2 * deltaH;
  if (!(topW >= 0.4 && topL >= 0.4)) {
    fail('PARAMETER', 'plastic rest draft angle collapses the pad face before reaching height');
  }
  const effectiveCornerR = shape === 'rectangle' ? cornerRadius : 0;
  if (effectiveCornerR > 1e-4 && draftDeg > 0 && effectiveCornerR - deltaH < 0.08) {
    fail('PARAMETER', 'plastic rest cornerRadius collapses under the requested draft angle and height');
  }

  const center3D = frameToWorld(frame, center[0], center[1], 0);
  const wallT = measureWallThickness(brep, center3D, frame.normal);
  const embed = Number.isFinite(wallT) && wallT > 0.15 ? Math.min(0.4, wallT * 0.35) : 0.25;
  const over = 0.5;
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, center[0], center[1], angleRad);

  if (mode === 'recessed') {
    const floorW = topW;
    const floorL = topL;
    const floorR = effectiveCornerR > 1e-4 ? Math.max(0.05, effectiveCornerR - deltaH) : 0;
    const localPocket = buildRestPrismOrDraft(
      shape,
      floorW,
      floorL,
      floorR,
      -height,
      over,
      -draftDeg,
      `${at}.rest.recess`,
      `${at}_rest_recess`,
    );
    return { additive: null, subtractive: transformBrep(localPocket, placement) };
  }

  const baseDelta = embed * tanDraft;
  const baseW = width + 2 * baseDelta;
  const baseL = length + 2 * baseDelta;
  const baseR = effectiveCornerR > 1e-4 ? effectiveCornerR + baseDelta : 0;
  const localPad = buildRestPrismOrDraft(
    shape,
    baseW,
    baseL,
    baseR,
    -embed,
    height,
    draftDeg,
    `${at}.rest.pad`,
    `${at}_rest_pad`,
  );
  const additive = transformBrep(localPad, placement);

  if (mode === 'raised') {
    return { additive, subtractive: null };
  }

  // Stepped mode: raised pad with centered recessed seating pocket on top.
  if (!(rimWidth >= 0.4)) fail('PARAMETER', 'plastic rest rimWidth must be at least 0.4 mm in stepped mode');
  if (!(recessDepth >= 0.2)) fail('PARAMETER', 'plastic rest recessDepth must be at least 0.2 mm in stepped mode');
  const pocketOpenW = topW - 2 * rimWidth;
  const pocketOpenL = topL - 2 * rimWidth;
  const pocketDelta = recessDepth * tanDraft;
  const pocketFloorW = pocketOpenW - 2 * pocketDelta;
  const pocketFloorL = pocketOpenL - 2 * pocketDelta;
  if (!(pocketFloorW >= 0.4 && pocketFloorL >= 0.4)) {
    fail('PARAMETER', 'plastic rest rimWidth and recessDepth leave insufficient inner seat area');
  }
  const topR = effectiveCornerR > 1e-4 ? Math.max(0.05, effectiveCornerR - deltaH) : 0;
  const pocketOpenR = topR > 1e-4 ? Math.max(0, topR - rimWidth) : 0;
  const pocketFloorR = pocketOpenR > 1e-4
    ? (draftDeg > 0 && pocketOpenR - pocketDelta < 0.08 ? 0 : Math.max(0.05, pocketOpenR - pocketDelta))
    : 0;
  const localSeat = buildRestPrismOrDraft(
    shape,
    pocketFloorW,
    pocketFloorL,
    pocketFloorR,
    height - recessDepth,
    height + over,
    -draftDeg,
    `${at}.rest.seat`,
    `${at}_rest_seat`,
  );
  return { additive, subtractive: transformBrep(localSeat, placement) };
}

// ----------------------------------------------------------------------------------------------------
// 7. Living Hinge (Compliant Kerf-Bend Flexure Pattern, #2776)
// ----------------------------------------------------------------------------------------------------

export interface LivingHingeParams {
  readonly center: XY;
  readonly pattern: LivingHingePattern;
  readonly hingeLength: number;
  readonly hingeWidth: number;
  readonly slitWidth: number;
  readonly slitPitch: number;
  readonly bridgeWidth: number;
  readonly depth: number | null;
  readonly angleDeg: number;
}

export interface LivingHingeBuildResult {
  readonly upright?: PrismaticSolid;
  readonly general?: readonly Brep[];
}

function rotatedStadiumRing(
  center: XY,
  localX: number,
  y0: number,
  y1: number,
  width: number,
  angleRad: number,
  tag: string,
): CurveSegment2[] {
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const mapPt = (lx: number, ly: number): XY => [
    center[0] + lx * cosA - ly * sinA,
    center[1] + lx * sinA + ly * cosA,
  ];
  const r = width / 2;
  const span = y1 - y0;
  if (span <= width + 1e-4) {
    return [{ kind: 'arc', c: mapPt(localX, (y0 + y1) / 2), r, t0: 0, sweep: TAU, tag }];
  }
  const yb = y0 + r;
  const yt = y1 - r;
  return [
    { kind: 'arc', c: mapPt(localX, yb), r, t0: Math.PI + angleRad, sweep: Math.PI, tag: `${tag}.bot` },
    { kind: 'line', a: mapPt(localX + r, yb), b: mapPt(localX + r, yt), tag: `${tag}.r` },
    { kind: 'arc', c: mapPt(localX, yt), r, t0: angleRad, sweep: Math.PI, tag: `${tag}.top` },
    { kind: 'line', a: mapPt(localX - r, yt), b: mapPt(localX - r, yb), tag: `${tag}.l` },
  ];
}

/**
 * Build exact prismatic/B-rep kerf-bend living hinge slit cutters on a planar wall (#2776).
 *
 * Cuts columns of rounded-end (stadium) flexure slits oriented along the bend axis (local Y),
 * spaced across local X by `slitPitch`, leaving solid torsion/bending bridges of `bridgeWidth`.
 */
export function buildLivingHingeTools(
  brep: Brep,
  targetIsUpright: boolean,
  frame: EnclosureFaceFrame,
  params: LivingHingeParams,
  at: string,
  fail: EnclosureFail,
): LivingHingeBuildResult {
  const { center, pattern, hingeLength, hingeWidth, slitWidth, slitPitch, bridgeWidth, depth, angleDeg } = params;

  if (!(hingeLength >= 4)) fail('PARAMETER', 'living-hinge hingeLength must be at least 4 mm');
  if (!(hingeWidth >= 2)) fail('PARAMETER', 'living-hinge hingeWidth must be at least 2 mm');
  if (!(slitWidth >= 0.3)) fail('PARAMETER', 'living-hinge slitWidth must be at least 0.3 mm');
  if (!(slitPitch >= slitWidth + 0.4)) {
    fail('PARAMETER', `living-hinge slitPitch (${slitPitch} mm) must exceed slitWidth (${slitWidth} mm) by at least 0.4 mm`);
  }
  if (!(bridgeWidth >= 0.4)) fail('PARAMETER', 'living-hinge bridgeWidth must be at least 0.4 mm');
  if (depth !== null && !(depth >= 0.1)) fail('PARAMETER', 'living-hinge depth must be at least 0.1 mm when specified');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'living-hinge angle must be a finite number');

  const halfLen = hingeLength / 2;
  const minSlitLen = slitWidth + 0.1;

  // Compute symmetrical column count across hingeWidth.
  const rawCols = Math.floor((hingeWidth - slitWidth) / slitPitch) + 1;
  if (rawCols < 2) {
    fail('PARAMETER', 'living-hinge hingeWidth is too narrow for at least 2 slit columns at the requested slitPitch');
  }
  const colCount = Math.min(40, rawCols);
  const angleRad = (angleDeg * Math.PI) / 180;

  const slitSpecs: Array<{ x: number; y0: number; y1: number }> = [];
  for (let k = 0; k < colCount; k++) {
    const x = (k - (colCount - 1) / 2) * slitPitch;
    if (pattern === 'straight') {
      const y0 = -halfLen + bridgeWidth;
      const y1 = halfLen - bridgeWidth;
      if (y1 - y0 < minSlitLen) {
        fail('PARAMETER', 'living-hinge hingeLength is too short for the requested bridgeWidth and slitWidth');
      }
      slitSpecs.push({ x, y0, y1 });
    } else if (pattern === 'staggered') {
      if (k % 2 === 0) {
        const y0 = -halfLen + bridgeWidth;
        const y1 = halfLen - bridgeWidth;
        if (y1 - y0 < minSlitLen) {
          fail('PARAMETER', 'living-hinge hingeLength is too short for the requested bridgeWidth and slitWidth');
        }
        slitSpecs.push({ x, y0, y1 });
      } else {
        const halfBridge = bridgeWidth / 2;
        if (halfLen - halfBridge < minSlitLen) {
          fail('PARAMETER', 'living-hinge hingeLength is too short for staggered split slits at this bridgeWidth');
        }
        slitSpecs.push({ x, y0: -halfLen, y1: -halfBridge });
        slitSpecs.push({ x, y0: halfBridge, y1: halfLen });
      }
    } else {
      // 'lattice': 2 slits on even columns (with outer rim bridges) + 3 slits on odd columns (reaching outer edges).
      const halfBridge = bridgeWidth / 2;
      if (k % 2 === 0) {
        const segLen = halfLen - bridgeWidth - halfBridge;
        if (segLen < minSlitLen) {
          fail('PARAMETER', 'living-hinge hingeLength is too short for lattice pattern at this bridgeWidth');
        }
        slitSpecs.push({ x, y0: -halfLen + bridgeWidth, y1: -halfBridge });
        slitSpecs.push({ x, y0: halfBridge, y1: halfLen - bridgeWidth });
      } else {
        const third = hingeLength / 3;
        const innerHalf = third / 2 - halfBridge;
        const outerStart = third / 2 + halfBridge;
        if (2 * innerHalf < minSlitLen || halfLen - outerStart < minSlitLen) {
          fail('PARAMETER', 'living-hinge hingeLength is too short for 3-segment lattice pattern at this bridgeWidth');
        }
        slitSpecs.push({ x, y0: -halfLen, y1: -outerStart });
        slitSpecs.push({ x, y0: -innerHalf, y1: innerHalf });
        slitSpecs.push({ x, y0: outerStart, y1: halfLen });
      }
    }
  }

  const { regions: faceRegions, hasOuter } = faceRegions2D(brep, frame);
  if (!hasOuter) fail('GEOMETRY', 'living-hinge host face has no outer boundary loop');
  if (!faceRegions.length) fail('GEOMETRY', 'living-hinge host face has zero area');

  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const mapPt = (lx: number, ly: number): XY => [
    center[0] + lx * cosA - ly * sinA,
    center[1] + lx * sinA + ly * cosA,
  ];

  const cutoutRegions: CurveRegion2[] = [];
  const probes: Point[] = [];
  let anyInside = false;
  for (let i = 0; i < slitSpecs.length; i++) {
    const s = slitSpecs[i];
    const ring = rotatedStadiumRing(center, s.x, s.y0, s.y1, slitWidth, angleRad, `${at}.hinge.s${i}`);
    cutoutRegions.push({ outer: ring, holes: [] });
    const mid = mapPt(s.x, (s.y0 + s.y1) / 2);
    if (pointInsideRegions2D(mid, faceRegions)) {
      anyInside = true;
      if (probes.length < 8) probes.push(frameToWorld(frame, mid[0], mid[1], 0));
    }
  }
  if (!anyInside && !pointInsideRegions2D(center, faceRegions)) {
    fail('PARAMETER', 'living-hinge slits do not overlap the selected planar face');
  }
  if (probes.length === 0) {
    probes.push(frameToWorld(frame, center[0], center[1], 0));
  }

  let cutDepth: number;
  if (depth !== null) {
    cutDepth = depth;
  } else {
    const wallT = measureWallThickness(brep, probes[0], frame.normal, probes);
    if (!Number.isFinite(wallT) || !(wallT > CadNumericPolicy.linearTolerance)) {
      fail('GEOMETRY', 'living-hinge could not determine local wall thickness; specify an explicit cut depth');
    }
    cutDepth = wallT + 0.25;
  }

  const over = 0.25;

  if (targetIsUpright && frame.cardinalAxis === 'z') {
    const zFace = frame.origin[2];
    const sign = frame.cardinalSign;
    const z0 = sign > 0 ? zFace - cutDepth : zFace - over;
    const z1 = sign > 0 ? zFace + over : zFace + cutDepth;
    return { upright: prismaticFromRegions(cutoutRegions, z0, z1, `${at}.hinge`) };
  }

  const localRegions = regionsToLocalFrame(cutoutRegions, frame.vSign);
  const placement = frameAffine(frame, 0, 0, 0);
  const cutters: Brep[] = localRegions.map((region, idx) => {
    const prism = prismaticFromRegions([region], -cutDepth, over, `${at}.hinge${idx}`);
    const localBrep = brepFromPrismatic(prism, { id: `${at}_hinge_${idx}` });
    return transformBrep(localBrep, placement);
  });
  return { general: cutters };
}

// ----------------------------------------------------------------------------------------------------
// 8. Snap-Fit Groove / Catch (Mating Pocket, Through-Window, or Raised Bridge Loop, #2797)
// ----------------------------------------------------------------------------------------------------

export interface SnapGrooveParams {
  readonly center: XY;
  readonly style: SnapGrooveStyle;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly wallThickness: number;
  readonly leadIn: number;
  readonly angleDeg: number;
}

export interface SnapGrooveBuildResult {
  readonly operation: 'union' | 'difference';
  readonly tool: Brep;
}

const SNAP_GROOVE_CUTTER_MATRIX: readonly [number, number, number, number, number, number, number, number, number] = [
  0, 0, 1,
  1, 0, 0,
  0, 1, 0,
];

const SNAP_GROOVE_LOOP_MATRIX: readonly [number, number, number, number, number, number, number, number, number] = [
  1, 0, 0,
  0, 0, -1,
  0, 1, 0,
];

const ZERO_OFFSET: Point = [0, 0, 0];

/**
 * Build exact analytical B-rep tool for a mating snap-fit catch groove/window/loop (#2797).
 * - `pocket`: blind recessed catch pocket with sharp +V retention ledge and optional -V entry lead-in ramp.
 * - `window`: through-wall rectangular catch window with optional -V entry lead-in bevel.
 * - `loop`: raised inverted-U catch bridge projecting off the wall face to receive a cantilever hook.
 */
export function buildSnapGrooveTools(
  brep: Brep,
  frame: EnclosureFaceFrame,
  params: SnapGrooveParams,
  at: string,
  fail: EnclosureFail,
): SnapGrooveBuildResult {
  const { center, style, width, height, depth, wallThickness, leadIn, angleDeg } = params;

  if (!(width >= 0.8)) fail('PARAMETER', 'snap-groove width must be at least 0.8 mm');
  if (!(height >= 0.8)) fail('PARAMETER', 'snap-groove height must be at least 0.8 mm');
  if (!(depth >= 0.2)) fail('PARAMETER', 'snap-groove depth must be at least 0.2 mm');
  if (!(leadIn >= 0)) fail('PARAMETER', 'snap-groove leadIn must be non-negative');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'snap-groove angle must be a finite number');

  const center3D = frameToWorld(frame, center[0], center[1], 0);
  const wallT = measureWallThickness(brep, center3D, frame.normal);
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const placement = frameAffine(frame, center[0], center[1], angleRad);

  if (style === 'loop') {
    if (!(wallThickness >= 0.4)) fail('PARAMETER', 'snap-groove wallThickness must be at least 0.4 mm in loop style');
    const embed = Number.isFinite(wallT) && wallT > 0.2 ? Math.min(0.45, wallT * 0.35) : 0.25;
    const hw = width / 2;
    const t = wallThickness;
    const clearH = depth;
    const pts: readonly XY[] = [
      [-hw - t, -embed],
      [-hw, -embed],
      [-hw, clearH],
      [hw, clearH],
      [hw, -embed],
      [hw + t, -embed],
      [hw + t, clearH + t],
      [-hw - t, clearH + t],
    ];
    const profile: ProfileSegmentInput[] = pts.map(p => ({ kind: 'line', start: p }));
    const prism = prismaticFromProfile({
      outer: profile,
      from: -height / 2,
      height,
      tag: `${at}.snap_loop`,
    });
    const rawBrep = brepFromPrismatic(prism, { id: `${at}_snap_loop_raw` });
    const localBrep = transformBrep(rawBrep, { matrix: SNAP_GROOVE_LOOP_MATRIX, offset: ZERO_OFFSET });
    const placed = transformBrep(localBrep, placement);
    const check = checkBrep(placed, { strict: true });
    if (!check.valid) fail('GEOMETRY', `snap-groove loop geometry is invalid: ${check.issues[0]}`);
    return { operation: 'union', tool: placed };
  }

  const over = 0.4;
  const hh = height / 2;
  let cutDepth: number;
  if (style === 'window') {
    if (Number.isFinite(wallT) && wallT > CadNumericPolicy.linearTolerance) {
      cutDepth = wallT + 0.35;
    } else {
      cutDepth = depth;
    }
  } else {
    cutDepth = depth;
  }

  const pts: XY[] = [
    [-hh, -cutDepth],
    [hh, -cutDepth],
    [hh, over],
  ];
  if (leadIn > 1e-4) {
    if (style === 'window' && Number.isFinite(wallT) && wallT > 0.6) {
      const rampDepth = Math.min(leadIn, Math.max(0.25, wallT * 0.45), cutDepth - 0.15);
      pts.push([-hh - leadIn, over], [-hh - leadIn, 0]);
      if (rampDepth > 0.05 && rampDepth < cutDepth - 0.05) {
        pts.push([-hh, -rampDepth]);
      }
    } else {
      pts.push([-hh - leadIn, over], [-hh - leadIn, 0]);
    }
  } else {
    pts.push([-hh, over]);
  }

  const profile: ProfileSegmentInput[] = pts.map(p => ({ kind: 'line', start: p }));
  const prism = prismaticFromProfile({
    outer: profile,
    from: -width / 2,
    height: width,
    tag: `${at}.snap_groove`,
  });
  const rawBrep = brepFromPrismatic(prism, { id: `${at}_snap_groove_raw` });
  const localBrep = transformBrep(rawBrep, { matrix: SNAP_GROOVE_CUTTER_MATRIX, offset: ZERO_OFFSET });
  const placed = transformBrep(localBrep, placement);
  const check = checkBrep(placed, { strict: true });
  if (!check.valid) fail('GEOMETRY', `snap-groove cutter geometry is invalid: ${check.issues[0]}`);
  return { operation: 'difference', tool: placed };
}

// ----------------------------------------------------------------------------------------------------
// 9. Keyhole Slot (Wall-Mount Screw-Head Entry Bore + Narrow Locking Slot + Stepped Undercut, #2814)
// ----------------------------------------------------------------------------------------------------

export type KeyholeSlotStyle = 'through' | 'stepped';

export interface KeyholeSlotParams {
  readonly center: XY;
  readonly style: KeyholeSlotStyle;
  readonly headDiameter: number;
  readonly neckWidth: number;
  readonly slotLength: number;
  readonly depth: number | null;
  readonly ledgeThickness: number;
  readonly angleDeg: number;
}

export interface KeyholeSlotBuildResult {
  readonly cutters: readonly Brep[];
}

/**
 * Build exact analytical B-rep cutter solid(s) for a wall-mount keyhole slot (#2814).
 * - Entry circle centered at local `(0, 0)` of diameter `headDiameter`.
 * - Narrow locking slot of width `neckWidth` extending along `+U` (rotated by `angleDeg`) to `(slotLength, 0)` with a semicircular end cap.
 * - `through`: single keyhole prism cutting through the local wall (or to explicit blind `depth`).
 * - `stepped`: adds a recessed full-`headDiameter` stadium (obround) screw-head clearance channel behind `ledgeThickness` down to `cutDepth` so a pan/flange screw head slides behind the retaining wall lip.
 */
export function buildKeyholeSlotTools(
  brep: Brep,
  frame: EnclosureFaceFrame,
  params: KeyholeSlotParams,
  at: string,
  fail: EnclosureFail,
): KeyholeSlotBuildResult {
  const { center, style, headDiameter, neckWidth, slotLength, depth, ledgeThickness, angleDeg } = params;

  if (!(headDiameter >= 2)) fail('PARAMETER', 'keyhole-slot headDiameter must be at least 2 mm');
  if (!(neckWidth >= 1)) fail('PARAMETER', 'keyhole-slot neckWidth must be at least 1 mm');
  if (!(neckWidth < headDiameter - 0.5)) {
    fail('PARAMETER', `keyhole-slot neckWidth (${neckWidth} mm) must be at least 0.5 mm smaller than headDiameter (${headDiameter} mm)`);
  }
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'keyhole-slot angle must be a finite number');
  if (depth !== null && !(depth >= 0.4)) fail('PARAMETER', 'keyhole-slot depth must be at least 0.4 mm when specified');

  const rHead = headDiameter / 2;
  const rNeck = neckWidth / 2;
  const xInt = Math.sqrt(rHead * rHead - rNeck * rNeck);
  const minSlotLength = xInt + 0.25;
  if (!(slotLength >= minSlotLength)) {
    fail('PARAMETER', `keyhole-slot slotLength (${slotLength} mm) must be at least ${minSlotLength.toFixed(2)} mm so the narrow neck extends past the entry bore`);
  }

  const center3D = frameToWorld(frame, center[0], center[1], 0);
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const tipU = center[0] + slotLength * Math.cos((angleDeg * Math.PI) / 180);
  const tipV = center[1] + slotLength * Math.sin((angleDeg * Math.PI) / 180);
  const tip3D = frameToWorld(frame, tipU, tipV, 0);
  const wallT = measureWallThickness(brep, center3D, frame.normal, [center3D, tip3D]);

  const over = 0.4;
  let cutDepth: number;
  if (depth !== null) {
    cutDepth = depth;
  } else {
    if (!Number.isFinite(wallT) || !(wallT > CadNumericPolicy.linearTolerance)) {
      fail('GEOMETRY', 'keyhole-slot could not determine local wall thickness; specify an explicit cut depth');
    }
    cutDepth = wallT + over;
  }

  if (style === 'stepped') {
    if (!(ledgeThickness >= 0.4)) {
      fail('PARAMETER', 'keyhole-slot ledgeThickness must be at least 0.4 mm in stepped style');
    }
    const effectiveWall = depth !== null ? depth : wallT;
    if (!(ledgeThickness < effectiveWall - 0.3)) {
      fail('PARAMETER', `keyhole-slot ledgeThickness (${ledgeThickness} mm) must be at least 0.3 mm thinner than the cut/wall depth (${effectiveWall.toFixed(2)} mm)`);
    }
  }

  const placement = frameAffine(frame, center[0], center[1], angleRad);

  // Exact CCW analytical keyhole loop: bottom intersection -> neck bottom -> semicircular tip -> neck top -> split circular head arcs.
  const keyholeProfile: ProfileSegmentInput[] = [
    { kind: 'line', start: [xInt, -rNeck] },
    { kind: 'arc', start: [slotLength, -rNeck], center: [slotLength, 0], direction: 'ccw' },
    { kind: 'line', start: [slotLength, rNeck] },
    { kind: 'arc', start: [xInt, rNeck], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-rHead, 0], center: [0, 0], direction: 'ccw' },
  ];

  const primaryPrism = prismaticFromProfile({
    outer: keyholeProfile,
    from: -cutDepth,
    height: cutDepth + over,
    tag: `${at}.keyhole`,
  });
  const primaryRaw = brepFromPrismatic(primaryPrism, { id: `${at}_keyhole_raw` });
  const primaryPlaced = transformBrep(primaryRaw, placement);
  const primaryCheck = checkBrep(primaryPlaced, { strict: true });
  if (!primaryCheck.valid) fail('GEOMETRY', `keyhole-slot cutter geometry is invalid: ${primaryCheck.issues[0]}`);

  if (style === 'through') {
    return { cutters: [primaryPlaced] };
  }

  // Stepped style: recessed full-headDiameter stadium channel behind the retaining ledge.
  const undercutProfile: ProfileSegmentInput[] = [
    { kind: 'line', start: [0, -rHead] },
    { kind: 'arc', start: [slotLength, -rHead], center: [slotLength, 0], direction: 'ccw' },
    { kind: 'line', start: [slotLength, rHead] },
    { kind: 'arc', start: [0, rHead], center: [0, 0], direction: 'ccw' },
  ];
  const undercutHeight = cutDepth - ledgeThickness;
  const undercutPrism = prismaticFromProfile({
    outer: undercutProfile,
    from: -cutDepth,
    height: undercutHeight,
    tag: `${at}.keyhole_undercut`,
  });
  const undercutRaw = brepFromPrismatic(undercutPrism, { id: `${at}_keyhole_undercut_raw` });
  const undercutPlaced = transformBrep(undercutRaw, placement);
  const undercutCheck = checkBrep(undercutPlaced, { strict: true });
  if (!undercutCheck.valid) fail('GEOMETRY', `keyhole-slot undercut cutter geometry is invalid: ${undercutCheck.issues[0]}`);

  return { cutters: [primaryPlaced, undercutPlaced] };
}

export type CaptiveNutEntry = 'top' | 'side';

export interface CaptiveNutSlotParams {
  readonly center: readonly [number, number];
  readonly entry: CaptiveNutEntry;
  readonly acrossFlats: number;
  readonly nutDepth: number;
  readonly boltDiameter: number;
  readonly seatDepth: number;
  readonly slotLength: number;
  readonly depth: number | null;
  readonly angleDeg: number;
}

export interface CaptiveNutSlotBuildResult {
  readonly cutters: readonly Brep[];
}

/**
 * Build exact analytical B-rep cutter solid(s) for a captive hex-nut trap on a planar enclosure wall (#2843).
 * - `top` (Drop-in hex pocket): hexagonal anti-rotation nut counterbore from the picked face to `nutDepth`,
 *   plus optional coaxial circular bolt clearance bore continuing through the wall (or to explicit `depth`).
 * - `side` (Side-entry slide trap): recessed internal 5-sided hex-backstop slide channel seated at `seatDepth`
 *   below the picked face (`nutDepth` tall, opening laterally along `+U` to `slotLength`) plus coaxial bolt clearance bore.
 */
export function buildCaptiveNutSlotTools(
  brep: Brep,
  frame: EnclosureFaceFrame,
  params: CaptiveNutSlotParams,
  at: string,
  fail: EnclosureFail,
): CaptiveNutSlotBuildResult {
  const { center, entry, acrossFlats, nutDepth, boltDiameter, seatDepth, slotLength, depth, angleDeg } = params;

  if (!(acrossFlats >= 4)) fail('PARAMETER', 'captive-nut-slot acrossFlats must be at least 4 mm');
  if (!(nutDepth >= 1.5)) fail('PARAMETER', 'captive-nut-slot nutDepth must be at least 1.5 mm');
  if (!(boltDiameter >= 0)) fail('PARAMETER', 'captive-nut-slot boltDiameter must be non-negative');
  if (boltDiameter > 0 && !(boltDiameter < acrossFlats - 0.5)) {
    fail('PARAMETER', `captive-nut-slot boltDiameter (${boltDiameter} mm) must be at least 0.5 mm smaller than acrossFlats (${acrossFlats} mm)`);
  }
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'captive-nut-slot angle must be a finite number');
  if (depth !== null && !(depth >= 0.4)) fail('PARAMETER', 'captive-nut-slot depth must be at least 0.4 mm when specified');

  const halfAF = acrossFlats / 2;
  const rHex = acrossFlats / Math.sqrt(3);
  const center3D = frameToWorld(frame, center[0], center[1], 0);
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const tipU = center[0] + (entry === 'side' ? slotLength : rHex) * Math.cos((angleDeg * Math.PI) / 180);
  const tipV = center[1] + (entry === 'side' ? slotLength : rHex) * Math.sin((angleDeg * Math.PI) / 180);
  const tip3D = frameToWorld(frame, tipU, tipV, 0);
  const wallT = measureWallThickness(brep, center3D, frame.normal, [center3D, tip3D]);

  const over = 0.4;
  let boltCutDepth: number;
  if (depth !== null) {
    boltCutDepth = depth;
  } else {
    if (!Number.isFinite(wallT) || !(wallT > CadNumericPolicy.linearTolerance)) {
      fail('GEOMETRY', 'captive-nut-slot could not determine local wall thickness; specify an explicit cut depth');
    }
    boltCutDepth = wallT + over;
  }

  const effectiveWall = depth !== null ? depth : wallT;
  if (entry === 'side') {
    if (!(seatDepth >= 0.6)) fail('PARAMETER', 'captive-nut-slot seatDepth must be at least 0.6 mm in side-entry mode');
    if (!(slotLength >= rHex + 1.0)) {
      fail('PARAMETER', `captive-nut-slot slotLength (${slotLength} mm) must extend at least ${(rHex + 1.0).toFixed(2)} mm past the nut center`);
    }
    if (Number.isFinite(effectiveWall) && !(seatDepth + nutDepth < effectiveWall - 0.3)) {
      fail('PARAMETER', `captive-nut-slot seatDepth + nutDepth (${(seatDepth + nutDepth).toFixed(2)} mm) must stay at least 0.3 mm inside wall thickness (${effectiveWall.toFixed(2)} mm)`);
    }
  }

  const placement = frameAffine(frame, center[0], center[1], angleRad);
  const cutters: Brep[] = [];

  if (entry === 'top') {
    // Regular CCW hexagon with flats parallel to ±V so rotation 0° aligns flat-to-flat horizontally.
    const hexProfile: ProfileSegmentInput[] = [];
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      hexProfile.push({ kind: 'line', start: [rHex * Math.cos(a), rHex * Math.sin(a)] });
    }
    const hexPrism = prismaticFromProfile({
      outer: hexProfile,
      from: -nutDepth,
      height: nutDepth + over,
      tag: `${at}.nut_pocket`,
    });
    const hexPlaced = transformBrep(brepFromPrismatic(hexPrism, { id: `${at}_nut_pocket_raw` }), placement);
    const hexCheck = checkBrep(hexPlaced, { strict: true });
    if (!hexCheck.valid) fail('GEOMETRY', `captive-nut-slot hex pocket cutter is invalid: ${hexCheck.issues[0]}`);
    cutters.push(hexPlaced);
  } else {
    // 5-vertex convex CCW side-entry slide channel with 120° V-backstop centered at (0, 0).
    const slideProfile: ProfileSegmentInput[] = [
      { kind: 'line', start: [-rHex, 0] },
      { kind: 'line', start: [-rHex / 2, -halfAF] },
      { kind: 'line', start: [slotLength + over, -halfAF] },
      { kind: 'line', start: [slotLength + over, halfAF] },
      { kind: 'line', start: [-rHex / 2, halfAF] },
    ];
    const slidePrism = prismaticFromProfile({
      outer: slideProfile,
      from: -(seatDepth + nutDepth),
      height: nutDepth,
      tag: `${at}.nut_slide`,
    });
    const slidePlaced = transformBrep(brepFromPrismatic(slidePrism, { id: `${at}_nut_slide_raw` }), placement);
    const slideCheck = checkBrep(slidePlaced, { strict: true });
    if (!slideCheck.valid) fail('GEOMETRY', `captive-nut-slot side slide cutter is invalid: ${slideCheck.issues[0]}`);
    cutters.push(slidePlaced);
  }

  if (boltDiameter > 0) {
    const rBolt = boltDiameter / 2;
    const boreProfile: ProfileSegmentInput[] = [
      { kind: 'arc', start: [rBolt, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [-rBolt, 0], center: [0, 0], direction: 'ccw' },
    ];
    const borePrism = prismaticFromProfile({
      outer: boreProfile,
      from: -boltCutDepth,
      height: boltCutDepth + over,
      tag: `${at}.nut_bore`,
    });
    const borePlaced = transformBrep(brepFromPrismatic(borePrism, { id: `${at}_nut_bore_raw` }), placement);
    const boreCheck = checkBrep(borePlaced, { strict: true });
    if (!boreCheck.valid) fail('GEOMETRY', `captive-nut-slot bolt bore cutter is invalid: ${boreCheck.issues[0]}`);
    cutters.push(borePlaced);
  }

  return { cutters };
}

export type PanelCutoutStyle = 'double-d' | 'd-flat' | 'keyed';

export interface PanelCutoutParams {
  readonly center: readonly [number, number];
  readonly style: PanelCutoutStyle;
  readonly diameter: number;
  readonly flatSpan: number;
  readonly keyWidth: number;
  readonly keyDepth: number;
  readonly mountHoleDiameter: number;
  readonly mountHoleSpacing: number;
  readonly depth: number | null;
  readonly angleDeg: number;
}

export interface PanelCutoutBuildResult {
  readonly cutters: readonly Brep[];
}

const MOUNT_EAR_SIGNS: readonly [number, number] = [-1, 1];
const PANEL_CUTOUT_PROBE_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * Build exact analytical B-rep cutter solid(s) for an anti-rotation bulkhead panel cutout (#2915).
 * - `double-d`: circular bore trimmed symmetrically by two parallel flats at `±flatSpan / 2`.
 * - `d-flat`: circular bore with one anti-rotation flat at distance `flatSpan` from the opposite circular arc.
 * - `keyed`: circular bore with a radial rectangular anti-rotation keyway notch (`keyWidth x keyDepth`) along `+V`.
 * - Optional twin flange mounting holes along the local `U` axis at `±mountHoleSpacing / 2`.
 */
export function buildPanelCutoutTools(
  brep: Brep,
  frame: EnclosureFaceFrame,
  params: PanelCutoutParams,
  at: string,
  fail: EnclosureFail,
): PanelCutoutBuildResult {
  const {
    center,
    style,
    diameter,
    flatSpan,
    keyWidth,
    keyDepth,
    mountHoleDiameter,
    mountHoleSpacing,
    depth,
    angleDeg,
  } = params;

  if (style !== 'double-d' && style !== 'd-flat' && style !== 'keyed') {
    fail('PARAMETER', `panel-cutout style must be double-d, d-flat, or keyed (got ${String(style)})`);
  }
  if (!(diameter >= 4)) fail('PARAMETER', 'panel-cutout diameter must be at least 4 mm');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'panel-cutout angle must be a finite number');
  if (depth !== null && !(depth >= 0.4)) fail('PARAMETER', 'panel-cutout depth must be at least 0.4 mm when specified');

  const r = diameter / 2;
  let mainProfile: ProfileSegmentInput[];

  if (style === 'double-d') {
    if (!(flatSpan >= Math.max(2, diameter * 0.45))) {
      fail('PARAMETER', `panel-cutout flatSpan (${flatSpan} mm) is too narrow for diameter ${diameter} mm`);
    }
    if (!(flatSpan <= diameter - 0.4)) {
      fail('PARAMETER', `panel-cutout flatSpan (${flatSpan} mm) must be at least 0.4 mm smaller than diameter (${diameter} mm)`);
    }
    const halfF = flatSpan / 2;
    const xInt = Math.sqrt(r * r - halfF * halfF);
    mainProfile = [
      { kind: 'line', start: [-xInt, -halfF] },
      { kind: 'arc', start: [xInt, -halfF], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [xInt, halfF] },
      { kind: 'arc', start: [-xInt, halfF], center: [0, 0], direction: 'ccw' },
    ];
  } else if (style === 'd-flat') {
    if (!(flatSpan > r + 0.3)) {
      fail('PARAMETER', `panel-cutout flatSpan (${flatSpan} mm) must exceed radius + 0.3 mm (${(r + 0.3).toFixed(1)} mm) in d-flat style`);
    }
    if (!(flatSpan <= diameter - 0.3)) {
      fail('PARAMETER', `panel-cutout flatSpan (${flatSpan} mm) must be at least 0.3 mm smaller than diameter (${diameter} mm)`);
    }
    const yFlat = flatSpan - r;
    const xInt = Math.sqrt(r * r - yFlat * yFlat);
    mainProfile = [
      { kind: 'line', start: [xInt, yFlat] },
      { kind: 'arc', start: [-xInt, yFlat], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' },
    ];
  } else {
    if (!(keyWidth >= 1.2)) fail('PARAMETER', 'panel-cutout keyWidth must be at least 1.2 mm');
    if (!(keyWidth <= diameter - 1.6)) {
      fail('PARAMETER', `panel-cutout keyWidth (${keyWidth} mm) must be at least 1.6 mm smaller than diameter (${diameter} mm)`);
    }
    if (!(keyDepth >= 0.8)) fail('PARAMETER', 'panel-cutout keyDepth must be at least 0.8 mm');
    const halfW = keyWidth / 2;
    const yInt = Math.sqrt(r * r - halfW * halfW);
    const yTop = r + keyDepth;
    mainProfile = [
      { kind: 'line', start: [halfW, yInt] },
      { kind: 'line', start: [halfW, yTop] },
      { kind: 'line', start: [-halfW, yTop] },
      { kind: 'arc', start: [-halfW, yInt], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' },
    ];
  }

  if (mountHoleDiameter < 0) fail('PARAMETER', 'panel-cutout mountHoleDiameter must be non-negative');
  if (mountHoleDiameter > 0) {
    if (mountHoleDiameter < 1.2) fail('PARAMETER', 'panel-cutout mountHoleDiameter must be at least 1.2 mm when enabled');
    const minSpacing = diameter + mountHoleDiameter + 1.6;
    if (!(mountHoleSpacing >= minSpacing)) {
      fail('PARAMETER', `panel-cutout mountHoleSpacing (${mountHoleSpacing} mm) must be at least ${minSpacing.toFixed(1)} mm to clear the main bore`);
    }
  }

  const center3D = frameToWorld(frame, center[0], center[1], 0);
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const probeR = r + 0.5;
  const wallProbes: Point[] = [center3D];
  for (let i = 0; i < PANEL_CUTOUT_PROBE_DIRS.length; i++) {
    const [du, dv] = PANEL_CUTOUT_PROBE_DIRS[i];
    wallProbes.push(frameToWorld(frame, center[0] + du * probeR, center[1] + dv * probeR, 0));
  }
  const wallT = measureWallThickness(brep, center3D, frame.normal, wallProbes);

  const over = 0.4;
  let cutDepth: number;
  if (depth !== null) {
    cutDepth = depth;
  } else {
    if (!Number.isFinite(wallT) || !(wallT > CadNumericPolicy.linearTolerance)) {
      fail('GEOMETRY', 'panel-cutout could not determine local wall thickness; specify an explicit cut depth');
    }
    cutDepth = wallT + over;
  }

  const placement = frameAffine(frame, center[0], center[1], angleRad);
  const cutters: Brep[] = [];

  const mainPrism = prismaticFromProfile({
    outer: mainProfile,
    from: -cutDepth,
    height: cutDepth + over,
    tag: `${at}.cutout`,
  });
  const mainPlaced = transformBrep(brepFromPrismatic(mainPrism, { id: `${at}_cutout_raw` }), placement);
  const mainCheck = checkBrep(mainPlaced, { strict: true });
  if (!mainCheck.valid) fail('GEOMETRY', `panel-cutout main cutter geometry is invalid: ${mainCheck.issues[0]}`);
  cutters.push(mainPlaced);

  if (mountHoleDiameter > 0) {
    const rEar = mountHoleDiameter / 2;
    const halfSpan = mountHoleSpacing / 2;
    for (let i = 0; i < MOUNT_EAR_SIGNS.length; i++) {
      const cx = MOUNT_EAR_SIGNS[i] * halfSpan;
      const earProfile: ProfileSegmentInput[] = [
        { kind: 'arc', start: [cx + rEar, 0], center: [cx, 0], direction: 'ccw' },
        { kind: 'arc', start: [cx - rEar, 0], center: [cx, 0], direction: 'ccw' },
      ];
      const earPrism = prismaticFromProfile({
        outer: earProfile,
        from: -cutDepth,
        height: cutDepth + over,
        tag: `${at}.mount_${i}`,
      });
      const earPlaced = transformBrep(brepFromPrismatic(earPrism, { id: `${at}_mount_${i}_raw` }), placement);
      const earCheck = checkBrep(earPlaced, { strict: true });
      if (!earCheck.valid) fail('GEOMETRY', `panel-cutout mounting ear cutter is invalid: ${earCheck.issues[0]}`);
      cutters.push(earPlaced);
    }
  }

  return { cutters };
}

export type CableGrommetStyle = 'round' | 'slot' | 'twin';

export interface CableGrommetParams {
  readonly center: readonly [number, number];
  readonly style: CableGrommetStyle;
  /** Cable pass-through bore diameter (or slot width) in mm. */
  readonly boreDiameter: number;
  /** Overall stadium slot length in mm (`slot` style) or center-to-center cable pitch (`twin` style). */
  readonly span: number;
  /** Optional recessed snap-in grommet flange outer diameter / width in mm (`0` = no recess). */
  readonly flangeDiameter: number;
  /** Recessed grommet flange pocket depth in mm (`0` = no recess). */
  readonly flangeDepth: number;
  /** Optional raised anti-chafe guide collar height above host face in mm (`0` = flush). */
  readonly collarHeight: number;
  /** Radial wall thickness of the raised anti-chafe collar in mm. */
  readonly collarWall: number;
  /** Explicit cut depth in mm, or `null` for auto-through wall thickness. */
  readonly depth: number | null;
  /** In-plane orientation angle in degrees. */
  readonly angleDeg: number;
}

export interface CableGrommetBuildResult {
  readonly preCutters: readonly Brep[];
  readonly additions: readonly Brep[];
  readonly postCutters: readonly Brep[];
}

function grommetCircleProfile(cx: number, r: number): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [cx + r, 0], center: [cx, 0], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, 0], center: [cx, 0], direction: 'ccw' },
  ];
}

function grommetStadiumProfile(halfSpan: number, r: number): ProfileSegmentInput[] {
  return [
    { kind: 'line', start: [-halfSpan, -r] },
    { kind: 'arc', start: [halfSpan, -r], center: [halfSpan, 0], direction: 'ccw' },
    { kind: 'line', start: [halfSpan, r] },
    { kind: 'arc', start: [-halfSpan, r], center: [-halfSpan, 0], direction: 'ccw' },
  ];
}

/**
 * Build exact analytical B-rep tools for a Plastic -> Openings -> Cable Grommet (#2947):
 * optional recessed flange pocket -> optional raised anti-chafe guide collar -> through/blind cable bore(s).
 */
export function buildCableGrommetTools(
  brep: Brep,
  frame: EnclosureFaceFrame,
  params: CableGrommetParams,
  at: string,
  fail: EnclosureFail,
): CableGrommetBuildResult {
  const {
    center,
    style,
    boreDiameter,
    span,
    flangeDiameter,
    flangeDepth,
    collarHeight,
    collarWall,
    depth,
    angleDeg,
  } = params;

  if (style !== 'round' && style !== 'slot' && style !== 'twin') {
    fail('PARAMETER', `cable-grommet style must be round, slot, or twin (got ${String(style)})`);
  }
  if (!(boreDiameter >= 2)) fail('PARAMETER', 'cable-grommet boreDiameter must be at least 2 mm');
  if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'cable-grommet angle must be a finite number');
  if (depth !== null && !(depth >= 0.4)) fail('PARAMETER', 'cable-grommet depth must be at least 0.4 mm when specified');
  if (flangeDepth < 0 || flangeDiameter < 0) fail('PARAMETER', 'cable-grommet flange dimensions must be non-negative');
  if (collarHeight < 0 || collarWall < 0) fail('PARAMETER', 'cable-grommet collar dimensions must be non-negative');

  const rBore = boreDiameter / 2;
  let halfSpan = 0;
  if (style === 'slot') {
    if (!(span >= boreDiameter + 2)) {
      fail('PARAMETER', `cable-grommet slot length (${span} mm) must exceed boreDiameter by at least 2 mm`);
    }
    halfSpan = (span - boreDiameter) / 2;
  } else if (style === 'twin') {
    if (!(span >= boreDiameter + 1.6)) {
      fail('PARAMETER', `cable-grommet twin pitch (${span} mm) must exceed boreDiameter by at least 1.6 mm`);
    }
    halfSpan = span / 2;
  }

  const hasCollar = collarHeight > 0;
  if (hasCollar && !(collarWall >= 0.8)) {
    fail('PARAMETER', 'cable-grommet collarWall must be at least 0.8 mm when collarHeight > 0');
  }
  const hasFlange = flangeDepth > 0 && flangeDiameter > 0;
  if (hasFlange) {
    const minFlangeD = hasCollar ? boreDiameter + 2 * collarWall + 1.2 : boreDiameter + 1.2;
    if (flangeDiameter < minFlangeD) {
      fail('PARAMETER', `cable-grommet flangeDiameter (${flangeDiameter} mm) must be at least ${minFlangeD.toFixed(1)} mm`);
    }
  }

  const center3D = frameToWorld(frame, center[0], center[1], 0);
  const angleRad = ((angleDeg * Math.PI) / 180) * frame.vSign;
  const probeR = halfSpan + Math.max(rBore, flangeDiameter / 2, rBore + collarWall) + 0.5;
  const wallProbes: Point[] = [center3D];
  for (let i = 0; i < PANEL_CUTOUT_PROBE_DIRS.length; i++) {
    const [du, dv] = PANEL_CUTOUT_PROBE_DIRS[i];
    wallProbes.push(frameToWorld(frame, center[0] + du * probeR, center[1] + dv * probeR, 0));
  }
  const wallT = measureWallThickness(brep, center3D, frame.normal, wallProbes);

  const over = 0.4;
  let cutDepth: number;
  if (depth !== null) {
    cutDepth = depth;
  } else {
    if (!Number.isFinite(wallT) || !(wallT > CadNumericPolicy.linearTolerance)) {
      fail('GEOMETRY', 'cable-grommet could not determine local wall thickness; specify an explicit cut depth');
    }
    cutDepth = wallT + over;
  }

  const effectiveWall = Number.isFinite(wallT) && wallT > 0 ? wallT : cutDepth;
  if (hasFlange && flangeDepth >= effectiveWall - 0.3) {
    fail('PARAMETER', `cable-grommet flangeDepth (${flangeDepth} mm) must be shallower than wall thickness (${effectiveWall.toFixed(1)} mm)`);
  }

  const placement = frameAffine(frame, center[0], center[1], angleRad);
  const preCutters: Brep[] = [];
  const additions: Brep[] = [];
  const postCutters: Brep[] = [];

  // 1. Optional recessed snap-in grommet flange counterbore.
  if (hasFlange) {
    const rFlange = flangeDiameter / 2;
    const flangeProfile = style === 'round'
      ? grommetCircleProfile(0, rFlange)
      : grommetStadiumProfile(halfSpan, rFlange);
    const flPrism = prismaticFromProfile({
      outer: flangeProfile,
      from: -flangeDepth,
      height: flangeDepth + over,
      tag: `${at}.flange`,
    });
    const flPlaced = transformBrep(brepFromPrismatic(flPrism, { id: `${at}_flange_raw` }), placement);
    const flCheck = checkBrep(flPlaced, { strict: true });
    if (!flCheck.valid) fail('GEOMETRY', `cable-grommet flange cutter is invalid: ${flCheck.issues[0]}`);
    preCutters.push(flPlaced);
  }

  // 2. Optional raised anti-chafe guide collar sleeve (anchored cleanly below wall/flange floor).
  if (hasCollar) {
    const rCollar = rBore + collarWall;
    const collarProfile = style === 'round'
      ? grommetCircleProfile(0, rCollar)
      : grommetStadiumProfile(halfSpan, rCollar);
    const embed = clamp((effectiveWall - flangeDepth) * 0.45, 0.25, 1.0);
    const zStart = -(flangeDepth + embed);
    const colPrism = prismaticFromProfile({
      outer: collarProfile,
      from: zStart,
      height: collarHeight - zStart,
      tag: `${at}.collar`,
    });
    const colPlaced = transformBrep(brepFromPrismatic(colPrism, { id: `${at}_collar_raw` }), placement);
    const colCheck = checkBrep(colPlaced, { strict: true });
    if (!colCheck.valid) fail('GEOMETRY', `cable-grommet collar solid is invalid: ${colCheck.issues[0]}`);
    additions.push(colPlaced);
  }

  // 3. Central cable pass-through bore(s) cutting cleanly through both collar and enclosure wall.
  const boreHeight = cutDepth + collarHeight + over;
  if (style === 'twin') {
    for (let i = 0; i < MOUNT_EAR_SIGNS.length; i++) {
      const cx = MOUNT_EAR_SIGNS[i] * halfSpan;
      const bPrism = prismaticFromProfile({
        outer: grommetCircleProfile(cx, rBore),
        from: -cutDepth,
        height: boreHeight,
        tag: `${at}.bore_${i}`,
      });
      const bPlaced = transformBrep(brepFromPrismatic(bPrism, { id: `${at}_bore_${i}_raw` }), placement);
      const bCheck = checkBrep(bPlaced, { strict: true });
      if (!bCheck.valid) fail('GEOMETRY', `cable-grommet twin bore cutter is invalid: ${bCheck.issues[0]}`);
      postCutters.push(bPlaced);
    }
  } else {
    const boreProfile = style === 'round'
      ? grommetCircleProfile(0, rBore)
      : grommetStadiumProfile(halfSpan, rBore);
    const bPrism = prismaticFromProfile({
      outer: boreProfile,
      from: -cutDepth,
      height: boreHeight,
      tag: `${at}.bore`,
    });
    const bPlaced = transformBrep(brepFromPrismatic(bPrism, { id: `${at}_bore_raw` }), placement);
    const bCheck = checkBrep(bPlaced, { strict: true });
    if (!bCheck.valid) fail('GEOMETRY', `cable-grommet bore cutter is invalid: ${bCheck.issues[0]}`);
    postCutters.push(bPlaced);
  }

  return { preCutters, additions, postCutters };
}
