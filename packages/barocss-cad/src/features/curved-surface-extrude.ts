import { BrepError, checkBrep, type Brep, type BrepCheckReport, type BrepFace } from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { analyticOfFace } from '../brep/analytic-descriptor.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { transformBrep } from '../brep/brep-transform.js';
import { brepFromPrismatic, prismaticFromProfile } from './prismatic-solid.js';
import { revolveProfile } from './revolve.js';
import { evaluateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Point, Surface, XY } from '../types.js';
import type { ProfileSegmentInput } from './extruded-profile-solid.js';

export type CurvedExtrudeStartCondition =
  | { readonly kind: 'sketch-plane' }
  | { readonly kind: 'offset-from-plane'; readonly distance: number }
  | { readonly kind: 'from-surface'; readonly face: string; readonly offset?: number };

export type CurvedExtrudeEndCondition =
  | { readonly kind: 'blind'; readonly distance: number }
  | { readonly kind: 'up-to-next' }
  | { readonly kind: 'up-to-surface'; readonly face: string }
  | { readonly kind: 'offset-from-surface'; readonly face: string; readonly offset: number; readonly reverse?: boolean }
  | { readonly kind: 'through-all-both' };

export type CurvedExtrudeOperation = 'add' | 'cut' | 'intersect' | 'new-body';

export type CurvedSurfaceCarrierKind = 'plane' | 'cylinder' | 'sphere' | 'cone' | 'nurbs' | 'none';

export interface SketchPlaneFrame {
  readonly origin: Point;
  readonly uAxis: Point;
  readonly vAxis: Point;
  readonly normal?: Point;
}

export interface CurvedExtrudeOptions {
  readonly target?: Brep;
  readonly profile: readonly ProfileSegmentInput[];
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  readonly frame?: SketchPlaneFrame;
  readonly direction?: Point;
  readonly start?: CurvedExtrudeStartCondition;
  readonly end: CurvedExtrudeEndCondition;
  readonly operation?: CurvedExtrudeOperation;
  readonly id?: string;
}

export interface StartEndConditionAnalysis {
  readonly feasible: boolean;
  readonly reason?: string;
  readonly startSurfaceKind: CurvedSurfaceCarrierKind;
  readonly endSurfaceKind: CurvedSurfaceCarrierKind;
  readonly resolvedStartFace?: string;
  readonly resolvedEndFace?: string;
  readonly startDistanceMM: number;
  readonly endDistanceMM: number;
}

export interface CurvedExtrudeResult {
  readonly brep: Brep;
  readonly toolBrep: Brep;
  readonly operation: CurvedExtrudeOperation;
  readonly analysis: StartEndConditionAnalysis;
  readonly checkReport: BrepCheckReport;
}

export interface CurvedRevolveOptions {
  readonly target?: Brep;
  readonly profile: readonly ProfileSegmentInput[];
  readonly axis: { readonly origin: XY; readonly direction: XY };
  readonly angleDeg?: number;
  readonly end?: CurvedExtrudeEndCondition;
  readonly operation?: CurvedExtrudeOperation;
  readonly id?: string;
}

export interface CurvedRevolveResult {
  readonly brep: Brep;
  readonly toolBrep: Brep;
  readonly operation: CurvedExtrudeOperation;
  readonly endSurfaceKind: CurvedSurfaceCarrierKind;
  readonly resolvedEndFace?: string;
  readonly checkReport: BrepCheckReport;
}

type AnalyticCarrier =
  | { readonly kind: 'plane'; readonly o: Point; readonly n: Point }
  | { readonly kind: 'cylinder'; readonly c: Point; readonly a: Point; readonly r: number; readonly out: 1 | -1 }
  | { readonly kind: 'sphere'; readonly c: Point; readonly r: number; readonly out: 1 | -1 }
  | { readonly kind: 'cone'; readonly apex: Point; readonly axis: Point; readonly slope: number; readonly cosHalf: number; readonly out: 1 | -1 }
  | { readonly kind: 'nurbs'; readonly face: BrepFace };

interface NormalizedFrame {
  readonly origin: Point;
  readonly uAxis: Point;
  readonly vAxis: Point;
  readonly normal: Point;
  readonly dir: Point;
}

interface BBox3 {
  readonly lo: Point;
  readonly hi: Point;
  readonly diagonal: number;
}

const DEFAULT_FRAME: SketchPlaneFrame = {
  origin: [0, 0, 0],
  uAxis: [1, 0, 0],
  vAxis: [0, 1, 0],
  normal: [0, 0, 1],
};

function bodyScaleMM(body: Brep): number {
  let maxAbs = 1;
  for (const v of body.vertices) {
    for (const c of v.point) {
      const a = Math.abs(c);
      if (a > maxAbs) maxAbs = a;
    }
  }
  return maxAbs;
}

function brepBBox(body: Brep): BBox3 {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const v of body.vertices) {
    for (let k = 0; k < 3; k++) {
      if (v.point[k] < lo[k]) lo[k] = v.point[k];
      if (v.point[k] > hi[k]) hi[k] = v.point[k];
    }
  }
  for (const f of body.faces) {
    if (f.surface.kind === 'surface') {
      for (const row of f.surface.controlPoints) {
        for (const p of row) {
          for (let k = 0; k < 3; k++) {
            if (p[k] < lo[k]) lo[k] = p[k];
            if (p[k] > hi[k]) hi[k] = p[k];
          }
        }
      }
    }
  }
  if (!Number.isFinite(lo[0])) return { lo: [0, 0, 0], hi: [0, 0, 0], diagonal: 1 };
  const diag = Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  return { lo, hi, diagonal: diag };
}

function faceBBox(body: Brep, face: BrepFace): BBox3 {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const loopSet = new Set(face.loops);
  const edgeIds = new Set<string>();
  for (const co of body.coedges) {
    if (loopSet.has(co.loop)) edgeIds.add(co.edge);
  }
  for (const e of body.edges) {
    if (!edgeIds.has(e.id)) continue;
    for (const p of e.curve.controlPoints) {
      for (let k = 0; k < 3; k++) {
        if (p[k] < lo[k]) lo[k] = p[k];
        if (p[k] > hi[k]) hi[k] = p[k];
      }
    }
  }
  if (face.surface.kind === 'surface') {
    for (const row of face.surface.controlPoints) {
      for (const p of row) {
        for (let k = 0; k < 3; k++) {
          if (p[k] < lo[k]) lo[k] = p[k];
          if (p[k] > hi[k]) hi[k] = p[k];
        }
      }
    }
  }
  if (!Number.isFinite(lo[0])) return { lo: [0, 0, 0], hi: [0, 0, 0], diagonal: 1 };
  const diag = Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  return { lo, hi, diagonal: diag };
}

function pointInBBox(pt: Point, box: BBox3, pad: number): boolean {
  return (
    pt[0] >= box.lo[0] - pad && pt[0] <= box.hi[0] + pad &&
    pt[1] >= box.lo[1] - pad && pt[1] <= box.hi[1] + pad &&
    pt[2] >= box.lo[2] - pad && pt[2] <= box.hi[2] + pad
  );
}

function normalizeFrame(frame: SketchPlaneFrame | undefined, direction: Point | undefined): NormalizedFrame {
  const f = frame ?? DEFAULT_FRAME;
  const uAxis = unit(f.uAxis);
  const vRaw = sub(f.vAxis, scale(uAxis, dot(f.vAxis, uAxis)));
  if (len(vRaw) <= 1e-12) {
    throw new BrepError('INPUT', 'PARAMETER: sketch frame uAxis and vAxis must be linearly independent');
  }
  const vAxis = unit(vRaw);
  const normal = f.normal ? unit(f.normal) : unit(cross(uAxis, vAxis));
  const dir = direction ? unit(direction) : normal;
  return { origin: f.origin, uAxis, vAxis, normal, dir };
}

function profileCentroid2D(profile: readonly ProfileSegmentInput[]): XY {
  if (!profile.length) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const seg of profile) {
    sx += seg.start[0];
    sy += seg.start[1];
  }
  return [sx / profile.length, sy / profile.length];
}

function profileSamplePoints3D(profile: readonly ProfileSegmentInput[], frame: NormalizedFrame): Point[] {
  const c2 = profileCentroid2D(profile);
  const pts2: XY[] = [c2];
  for (let i = 0; i < profile.length; i++) {
    const p = profile[i].start;
    // Blend 70% toward centroid so rays stay strictly inside the profile boundary
    pts2.push([0.3 * p[0] + 0.7 * c2[0], 0.3 * p[1] + 0.7 * c2[1]]);
  }
  return pts2.map(([u, v]) => add(frame.origin, add(scale(frame.uAxis, u), scale(frame.vAxis, v))));
}

function findFaceByNameOrId(body: Brep, selector: string): BrepFace | undefined {
  return body.faces.find(f => f.name === selector || f.id === selector);
}

function surfaceNormalAtUV(surface: Surface, sense: 'forward' | 'reversed', u: number, v: number): Point | null {
  const u0 = surface.knotsU[surface.degreeU];
  const u1 = surface.knotsU[surface.knotsU.length - 1 - surface.degreeU];
  const v0 = surface.knotsV[surface.degreeV];
  const v1 = surface.knotsV[surface.knotsV.length - 1 - surface.degreeV];
  const du = Math.max(1e-6 * (u1 - u0), 1e-7);
  const dv = Math.max(1e-6 * (v1 - v0), 1e-7);
  const ua = Math.max(u0, u - du);
  const ub = Math.min(u1, u + du);
  const va = Math.max(v0, v - dv);
  const vb = Math.min(v1, v + dv);
  const su = sub(evaluateSurface(surface, ub, v), evaluateSurface(surface, ua, v));
  const sv = sub(evaluateSurface(surface, u, vb), evaluateSurface(surface, u, va));
  const n = cross(su, sv);
  if (len(n) <= 1e-12) return null;
  const uN = unit(n);
  return sense === 'reversed' ? scale(uN, -1) : uN;
}

function classifyFaceCarrier(face: BrepFace, scaleMM: number): AnalyticCarrier {
  const analytic = analyticOfFace(face);
  if (analytic) {
    if (analytic.kind === 'plane') {
      return { kind: 'plane', o: analytic.origin, n: unit(analytic.normal) };
    }
    if (analytic.kind === 'cylinder') {
      return { kind: 'cylinder', c: analytic.origin, a: unit(analytic.axis), r: analytic.radius, out: analytic.outward };
    }
    if (analytic.kind === 'sphere') {
      return { kind: 'sphere', c: analytic.center, r: analytic.radius, out: analytic.outward };
    }
    if (analytic.kind === 'cone') {
      const a = unit(analytic.axis);
      const slope = Math.tan(analytic.halfAngle);
      const cosHalf = Math.cos(analytic.halfAngle);
      if (Math.abs(slope) > 1e-9 && cosHalf > 1e-6) {
        const apex = sub(analytic.origin, scale(a, analytic.radius / slope));
        return { kind: 'cone', apex, axis: a, slope: Math.abs(slope), cosHalf, out: analytic.outward };
      }
    }
  }
  const geo: FaceGeometry = faceGeometry(face, scaleMM);
  if (geo.kind === 'plane') {
    return { kind: 'plane', o: geo.o, n: unit(geo.n) };
  }
  if (geo.kind === 'cylinder') {
    return { kind: 'cylinder', c: geo.c, a: unit(geo.a), r: geo.r, out: geo.out };
  }
  return { kind: 'nurbs', face };
}

interface RayHit {
  readonly t: number;
  readonly point: Point;
  readonly outwardNormal: Point;
}

function intersectRayWithCarrier(
  origin: Point,
  dir: Point,
  carrier: AnalyticCarrier,
  box: BBox3,
  tol: number,
): RayHit[] {
  const hits: RayHit[] = [];
  const pad = Math.max(1e-3 * box.diagonal, 1e-4);

  if (carrier.kind === 'plane') {
    const denom = dot(dir, carrier.n);
    if (Math.abs(denom) <= 1e-12) return hits;
    const t = dot(sub(carrier.o, origin), carrier.n) / denom;
    const pt = add(origin, scale(dir, t));
    if (pointInBBox(pt, box, pad)) {
      hits.push({ t, point: pt, outwardNormal: carrier.n });
    }
    return hits;
  }

  if (carrier.kind === 'cylinder') {
    const d0 = sub(origin, carrier.c);
    const dPerp = sub(dir, scale(carrier.a, dot(dir, carrier.a)));
    const oPerp = sub(d0, scale(carrier.a, dot(d0, carrier.a)));
    const A = dot(dPerp, dPerp);
    if (A <= 1e-12) return hits;
    const B = 2 * dot(oPerp, dPerp);
    const C = dot(oPerp, oPerp) - carrier.r * carrier.r;
    const disc = B * B - 4 * A * C;
    if (disc < -tol) return hits;
    const s = Math.sqrt(Math.max(0, disc));
    const roots = s <= 1e-12 ? [-B / (2 * A)] : [(-B - s) / (2 * A), (-B + s) / (2 * A)];
    for (const t of roots) {
      const pt = add(origin, scale(dir, t));
      if (!pointInBBox(pt, box, pad)) continue;
      const dp = sub(pt, carrier.c);
      const rad = sub(dp, scale(carrier.a, dot(dp, carrier.a)));
      if (len(rad) <= 1e-12) continue;
      const n = scale(unit(rad), carrier.out);
      hits.push({ t, point: pt, outwardNormal: n });
    }
    return hits;
  }

  if (carrier.kind === 'sphere') {
    const oc = sub(origin, carrier.c);
    const B = 2 * dot(oc, dir);
    const C = dot(oc, oc) - carrier.r * carrier.r;
    const disc = B * B - 4 * C;
    if (disc < -tol) return hits;
    const s = Math.sqrt(Math.max(0, disc));
    const roots = s <= 1e-12 ? [-B / 2] : [(-B - s) / 2, (-B + s) / 2];
    for (const t of roots) {
      const pt = add(origin, scale(dir, t));
      if (!pointInBBox(pt, box, pad)) continue;
      const rad = sub(pt, carrier.c);
      if (len(rad) <= 1e-12) continue;
      hits.push({ t, point: pt, outwardNormal: scale(unit(rad), carrier.out) });
    }
    return hits;
  }

  if (carrier.kind === 'cone') {
    const oc = sub(origin, carrier.apex);
    const da = dot(dir, carrier.axis);
    const oa = dot(oc, carrier.axis);
    const dPerp = sub(dir, scale(carrier.axis, da));
    const oPerp = sub(oc, scale(carrier.axis, oa));
    const k2 = carrier.slope * carrier.slope;
    const A = dot(dPerp, dPerp) - k2 * da * da;
    const B = 2 * (dot(oPerp, dPerp) - k2 * oa * da);
    const C = dot(oPerp, oPerp) - k2 * oa * oa;
    if (Math.abs(A) <= 1e-12) {
      if (Math.abs(B) > 1e-12) {
        const t = -C / B;
        const pt = add(origin, scale(dir, t));
        if (dot(sub(pt, carrier.apex), carrier.axis) > 0 && pointInBBox(pt, box, pad)) {
          const dp = sub(pt, carrier.apex);
          const rad = sub(dp, scale(carrier.axis, dot(dp, carrier.axis)));
          if (len(rad) > 1e-12) {
            const n = unit(sub(unit(rad), scale(carrier.axis, carrier.slope)));
            hits.push({ t, point: pt, outwardNormal: scale(n, carrier.out) });
          }
        }
      }
      return hits;
    }
    const disc = B * B - 4 * A * C;
    if (disc < -tol) return hits;
    const s = Math.sqrt(Math.max(0, disc));
    const roots = s <= 1e-12 ? [-B / (2 * A)] : [(-B - s) / (2 * A), (-B + s) / (2 * A)];
    for (const t of roots) {
      const pt = add(origin, scale(dir, t));
      if (dot(sub(pt, carrier.apex), carrier.axis) <= 0 || !pointInBBox(pt, box, pad)) continue;
      const dp = sub(pt, carrier.apex);
      const rad = sub(dp, scale(carrier.axis, dot(dp, carrier.axis)));
      if (len(rad) <= 1e-12) continue;
      const n = unit(sub(unit(rad), scale(carrier.axis, carrier.slope)));
      hits.push({ t, point: pt, outwardNormal: scale(n, carrier.out) });
    }
    return hits;
  }

  // General NURBS surface ray intersection via coarse grid + local closest-point projection
  if (carrier.face.surface.kind === 'surface') {
    const surf = carrier.face.surface;
    const u0 = surf.knotsU[surf.degreeU];
    const u1 = surf.knotsU[surf.knotsU.length - 1 - surf.degreeU];
    const v0 = surf.knotsV[surf.degreeV];
    const v1 = surf.knotsV[surf.knotsV.length - 1 - surf.degreeV];
    let bestDist = Infinity;
    let bestU = 0.5 * (u0 + u1);
    let bestV = 0.5 * (v0 + v1);
    let bestT = 0;
    const grid = 12;
    for (let i = 0; i <= grid; i++) {
      const u = u0 + ((u1 - u0) * i) / grid;
      for (let j = 0; j <= grid; j++) {
        const v = v0 + ((v1 - v0) * j) / grid;
        const p = evaluateSurface(surf, u, v);
        const rel = sub(p, origin);
        const t = dot(rel, dir);
        const perp = sub(rel, scale(dir, t));
        const d = len(perp);
        if (d < bestDist) {
          bestDist = d;
          bestU = u;
          bestV = v;
          bestT = t;
        }
      }
    }
    if (bestDist < 0.25 * box.diagonal) {
      const pt = evaluateSurface(surf, bestU, bestV);
      const n = surfaceNormalAtUV(surf, carrier.face.sense, bestU, bestV) ?? dir;
      hits.push({ t: bestT, point: pt, outwardNormal: n });
    }
  }
  return hits;
}

function isPointInsideCarrierSolid(pt: Point, carrier: AnalyticCarrier, offsetMM: number): boolean {
  if (carrier.kind === 'plane') {
    const oOff = add(carrier.o, scale(carrier.n, offsetMM));
    return dot(sub(pt, oOff), carrier.n) < 0;
  }
  if (carrier.kind === 'cylinder') {
    const rEff = carrier.r + carrier.out * offsetMM;
    const d = sub(pt, carrier.c);
    const rad = len(sub(d, scale(carrier.a, dot(d, carrier.a))));
    return rad < rEff;
  }
  if (carrier.kind === 'sphere') {
    const rEff = carrier.r + carrier.out * offsetMM;
    return len(sub(pt, carrier.c)) < rEff;
  }
  if (carrier.kind === 'cone') {
    const d = sub(pt, carrier.apex);
    const h = dot(d, carrier.axis);
    if (h <= 0) return false;
    const rad = len(sub(d, scale(carrier.axis, h)));
    const rEff = h * carrier.slope + (carrier.out * offsetMM) / carrier.cosHalf;
    return rad < rEff;
  }
  return false;
}

function buildCarrierSolid(
  carrier: AnalyticCarrier,
  offsetMM: number,
  extentMM: number,
  refPt: Point,
  id: string,
): Brep {
  const size = Math.max(4 * extentMM, 40);

  if (carrier.kind === 'plane') {
    const n = unit(carrier.n);
    const o = add(carrier.o, scale(n, offsetMM));
    const e1 = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
    const e2 = cross(n, e1);
    const h = size / 2;
    // Half-space on inward side (-n): from = -size, height = size -> z in [-size, 0]
    const prism = brepFromPrismatic(
      prismaticFromProfile({
        outer: [
          { kind: 'line', start: [-h, -h] },
          { kind: 'line', start: [h, -h] },
          { kind: 'line', start: [h, h] },
          { kind: 'line', start: [-h, h] },
        ],
        from: -size,
        height: size,
        tag: id,
      }),
      { id },
    );
    return transformBrep(prism, {
      matrix: [e1[0], e2[0], n[0], e1[1], e2[1], n[1], e1[2], e2[2], n[2]],
      offset: [o[0], o[1], o[2]],
    });
  }

  if (carrier.kind === 'cylinder') {
    const rEff = carrier.r + carrier.out * offsetMM;
    if (!(rEff > 1e-4)) {
      throw new BrepError(
        'GEOMETRY',
        `OFFSET_COLLAPSE: cylinder offset ${offsetMM} mm collapses radius ${carrier.r} mm to ${rEff} mm`,
        undefined,
        undefined,
        { diagnosticCode: 'OFFSET_COLLAPSE', measured: offsetMM, limit: carrier.r, unit: 'mm' },
      );
    }
    const a = unit(carrier.a);
    const e1 = unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a));
    const e2 = cross(a, e1);
    const dc = dot(sub(refPt, carrier.c), a);
    const prism = brepFromPrismatic(
      prismaticFromProfile({
        outer: [
          { kind: 'arc', start: [rEff, 0], center: [0, 0], direction: 'ccw' },
          { kind: 'arc', start: [-rEff, 0], center: [0, 0], direction: 'ccw' },
        ],
        from: 0,
        height: size,
        tag: id,
      }),
      { id },
    );
    const offset = add(carrier.c, scale(a, dc - size / 2));
    return transformBrep(prism, {
      matrix: [e1[0], e2[0], a[0], e1[1], e2[1], a[1], e1[2], e2[2], a[2]],
      offset: [offset[0], offset[1], offset[2]],
    });
  }

  if (carrier.kind === 'sphere') {
    const rEff = carrier.r + carrier.out * offsetMM;
    if (!(rEff > 1e-4)) {
      throw new BrepError(
        'GEOMETRY',
        `OFFSET_COLLAPSE: sphere offset ${offsetMM} mm collapses radius ${carrier.r} mm to ${rEff} mm`,
        undefined,
        undefined,
        { diagnosticCode: 'OFFSET_COLLAPSE', measured: offsetMM, limit: carrier.r, unit: 'mm' },
      );
    }
    const rawSphere = revolveProfile({
      id,
      profile: [
        { kind: 'line', start: [0, -rEff] },
        { kind: 'arc', start: [0, rEff], center: [0, 0], direction: 'cw' },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    return transformBrep(rawSphere, {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [carrier.c[0], carrier.c[1], carrier.c[2]],
    });
  }

  if (carrier.kind === 'cone') {
    const a = unit(carrier.axis);
    const shiftH = (carrier.out * offsetMM) / (carrier.cosHalf * carrier.slope);
    const apexEff = add(carrier.apex, scale(a, -shiftH));
    const hMax = Math.max(dot(sub(refPt, apexEff), a) + size, size);
    const rMax = hMax * carrier.slope;
    const e1 = unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a));
    const e3 = cross(e1, a);
    const rawCone = revolveProfile({
      id,
      profile: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [rMax, hMax] },
        { kind: 'line', start: [0, hMax] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    return transformBrep(rawCone, {
      matrix: [e1[0], a[0], e3[0], e1[1], a[1], e3[1], e1[2], a[2], e3[2]],
      offset: [apexEff[0], apexEff[1], apexEff[2]],
    });
  }

  // General NURBS fallback: local tangent plane at closest sample to refPt
  const surf = carrier.face.surface as Surface;
  const uMid = 0.5 * (surf.knotsU[surf.degreeU] + surf.knotsU[surf.knotsU.length - 1 - surf.degreeU]);
  const vMid = 0.5 * (surf.knotsV[surf.degreeV] + surf.knotsV[surf.knotsV.length - 1 - surf.degreeV]);
  const pt = evaluateSurface(surf, uMid, vMid);
  const n = surfaceNormalAtUV(surf, carrier.face.sense, uMid, vMid) ?? [0, 0, 1];
  return buildCarrierSolid({ kind: 'plane', o: pt, n }, offsetMM, extentMM, refPt, id);
}

function buildExtrusionPrism(
  profile: readonly ProfileSegmentInput[],
  holes: readonly (readonly ProfileSegmentInput[])[] | undefined,
  frame: NormalizedFrame,
  zFrom: number,
  zTo: number,
  tag: string,
): Brep {
  const height = zTo - zFrom;
  if (!(height > 1e-6)) {
    throw new BrepError('INPUT', `PARAMETER: extrusion span [${zFrom}, ${zTo}] must have positive height`);
  }
  const prism = brepFromPrismatic(
    prismaticFromProfile({
      outer: profile,
      ...(holes && holes.length ? { holes } : {}),
      from: zFrom,
      height,
      tag,
    }),
    { id: tag },
  );
  return transformBrep(prism, {
    matrix: [
      frame.uAxis[0], frame.vAxis[0], frame.dir[0],
      frame.uAxis[1], frame.vAxis[1], frame.dir[1],
      frame.uAxis[2], frame.vAxis[2], frame.dir[2],
    ],
    offset: [frame.origin[0], frame.origin[1], frame.origin[2]],
  });
}

function findNextFaceAlongRays(
  target: Brep,
  sampleOrigins: readonly Point[],
  dir: Point,
  minT: number,
  preferExitFace: boolean,
  scaleMM: number,
): { readonly face: BrepFace; readonly carrier: AnalyticCarrier; readonly t: number } | null {
  const tol = 1e-5 * scaleMM;
  let bestT = Infinity;
  let bestFace: BrepFace | null = null;
  let bestCarrier: AnalyticCarrier | null = null;

  let fallbackT = Infinity;
  let fallbackFace: BrepFace | null = null;
  let fallbackCarrier: AnalyticCarrier | null = null;

  for (const face of target.faces) {
    const carrier = classifyFaceCarrier(face, scaleMM);
    const box = faceBBox(target, face);
    for (const orig of sampleOrigins) {
      const hits = intersectRayWithCarrier(orig, dir, carrier, box, tol);
      for (const hit of hits) {
        if (hit.t <= minT + tol) continue;
        const align = dot(dir, hit.outwardNormal);
        const matchesKind = preferExitFace ? align > 1e-4 : align < -1e-4;
        if (matchesKind && hit.t < bestT) {
          bestT = hit.t;
          bestFace = face;
          bestCarrier = carrier;
        }
        if (hit.t < fallbackT) {
          fallbackT = hit.t;
          fallbackFace = face;
          fallbackCarrier = carrier;
        }
      }
    }
  }

  if (bestFace && bestCarrier) {
    return { face: bestFace, carrier: bestCarrier, t: bestT };
  }
  if (fallbackFace && fallbackCarrier) {
    return { face: fallbackFace, carrier: fallbackCarrier, t: fallbackT };
  }
  return null;
}

function sampleCarrierSpanAlongRays(
  target: Brep,
  face: BrepFace,
  carrier: AnalyticCarrier,
  sampleOrigins: readonly Point[],
  dir: Point,
  scaleMM: number,
): { readonly minT: number; readonly maxT: number; readonly meanT: number } | null {
  const box = faceBBox(target, face);
  const tol = 1e-5 * scaleMM;
  const ts: number[] = [];
  for (const orig of sampleOrigins) {
    const hits = intersectRayWithCarrier(orig, dir, carrier, box, tol);
    if (!hits.length) continue;
    // Choose the hit closest to the ray origin (smallest |t|) or largest t along +dir
    hits.sort((a, b) => {
      const aFwd = a.t >= -tol ? 0 : 1;
      const bFwd = b.t >= -tol ? 0 : 1;
      if (aFwd !== bFwd) return aFwd - bFwd;
      const aAlign = dot(dir, a.outwardNormal) > 0 ? 0 : 1;
      const bAlign = dot(dir, b.outwardNormal) > 0 ? 0 : 1;
      if (aAlign !== bAlign) return aAlign - bAlign;
      return Math.abs(a.t) - Math.abs(b.t);
    });
    ts.push(hits[0].t);
  }
  if (!ts.length) return null;
  let minT = Infinity;
  let maxT = -Infinity;
  let sum = 0;
  for (const t of ts) {
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;
    sum += t;
  }
  return { minT, maxT, meanT: sum / ts.length };
}

interface ResolvedExtrudePlan {
  readonly frame: NormalizedFrame;
  readonly operation: CurvedExtrudeOperation;
  readonly startCarrier?: AnalyticCarrier;
  readonly startOffsetMM: number;
  readonly endCarrier?: AnalyticCarrier;
  readonly endOffsetMM: number;
  readonly zRawLo: number;
  readonly zRawHi: number;
  readonly keepPtStart?: Point;
  readonly keepPtEnd?: Point;
  readonly analysis: StartEndConditionAnalysis;
}

function failAnalysis(reason: string): { readonly analysis: StartEndConditionAnalysis } {
  return {
    analysis: {
      feasible: false,
      reason,
      startSurfaceKind: 'none',
      endSurfaceKind: 'none',
      startDistanceMM: 0,
      endDistanceMM: 0,
    },
  };
}

function planCurvedExtrude(options: CurvedExtrudeOptions): { readonly plan?: ResolvedExtrudePlan; readonly analysis: StartEndConditionAnalysis } {
  if (!options.profile.length) {
    return failAnalysis('Extrusion profile must contain at least one segment.');
  }
  const frame = normalizeFrame(options.frame, options.direction);
  const start: CurvedExtrudeStartCondition = options.start ?? { kind: 'sketch-plane' };
  const end: CurvedExtrudeEndCondition = options.end;
  const operation: CurvedExtrudeOperation = options.operation ?? (options.target ? 'add' : 'new-body');
  const target = options.target;
  const scaleMM = target ? bodyScaleMM(target) : 100;
  const bbox = target ? brepBBox(target) : { lo: [-10, -10, -10] as Point, hi: [10, 10, 10] as Point, diagonal: 40 };
  const sampleOrigins = profileSamplePoints3D(options.profile, frame);
  const centerOrigin = sampleOrigins[0];

  let startSurfaceKind: CurvedSurfaceCarrierKind = 'plane';
  let resolvedStartFace: string | undefined;
  let startCarrier: AnalyticCarrier | undefined;
  let startOffsetMM = 0;
  let startDistanceMM = 0;
  let zStartMin = 0;
  let zStartMax = 0;

  if (start.kind === 'sketch-plane') {
    startSurfaceKind = 'plane';
    startDistanceMM = 0;
    zStartMin = 0;
    zStartMax = 0;
  } else if (start.kind === 'offset-from-plane') {
    if (!Number.isFinite(start.distance)) return failAnalysis('start.distance must be finite.');
    startSurfaceKind = 'plane';
    startDistanceMM = start.distance;
    zStartMin = start.distance;
    zStartMax = start.distance;
  } else {
    if (!target) return failAnalysis("start.kind='from-surface' requires a target B-Rep body.");
    const face = findFaceByNameOrId(target, start.face);
    if (!face) return failAnalysis(`Start face '${start.face}' was not found on target body.`);
    const carrier = classifyFaceCarrier(face, scaleMM);
    startCarrier = carrier;
    startSurfaceKind = carrier.kind;
    resolvedStartFace = face.name ?? face.id;
    startOffsetMM = start.offset ?? 0;
    if (!Number.isFinite(startOffsetMM)) return failAnalysis('start.offset must be finite.');
    const span = sampleCarrierSpanAlongRays(target, face, carrier, sampleOrigins, frame.dir, scaleMM);
    if (!span) {
      return failAnalysis(`Sketch profile does not project onto start face '${start.face}' along the extrusion direction.`);
    }
    zStartMin = span.minT + startOffsetMM;
    zStartMax = span.maxT + startOffsetMM;
    startDistanceMM = span.meanT + startOffsetMM;
  }

  let endSurfaceKind: CurvedSurfaceCarrierKind = 'plane';
  let resolvedEndFace: string | undefined;
  let endCarrier: AnalyticCarrier | undefined;
  let endOffsetMM = 0;
  let endDistanceMM = 0;
  let zEndMax = 0;

  if (end.kind === 'blind') {
    if (!(Number.isFinite(end.distance) && end.distance > 0)) {
      return failAnalysis(`end.distance must be finite and positive (got ${end.distance}).`);
    }
    endSurfaceKind = 'plane';
    endDistanceMM = zStartMax + end.distance;
    zEndMax = endDistanceMM;
  } else if (end.kind === 'through-all-both') {
    if (!target) return failAnalysis("end.kind='through-all-both' requires a target B-Rep body.");
    const pad = Math.max(0.5 * bbox.diagonal, 10);
    // Project all 8 bbox corners onto frame.dir
    let loT = Infinity;
    let hiT = -Infinity;
    for (let ix = 0; ix < 2; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        for (let iz = 0; iz < 2; iz++) {
          const corner: Point = [
            ix === 0 ? bbox.lo[0] : bbox.hi[0],
            iy === 0 ? bbox.lo[1] : bbox.hi[1],
            iz === 0 ? bbox.lo[2] : bbox.hi[2],
          ];
          const t = dot(sub(corner, frame.origin), frame.dir);
          if (t < loT) loT = t;
          if (t > hiT) hiT = t;
        }
      }
    }
    startSurfaceKind = 'none';
    endSurfaceKind = 'none';
    startDistanceMM = loT - pad;
    endDistanceMM = hiT + pad;
    zStartMin = startDistanceMM;
    zEndMax = endDistanceMM;
  } else if (end.kind === 'up-to-surface' || end.kind === 'offset-from-surface') {
    if (!target) return failAnalysis(`end.kind='${end.kind}' requires a target B-Rep body.`);
    const face = findFaceByNameOrId(target, end.face);
    if (!face) return failAnalysis(`End face '${end.face}' was not found on target body.`);
    const carrier = classifyFaceCarrier(face, scaleMM);
    endCarrier = carrier;
    endSurfaceKind = carrier.kind;
    resolvedEndFace = face.name ?? face.id;
    const rawOff = end.kind === 'offset-from-surface' ? end.offset : 0;
    if (!Number.isFinite(rawOff)) return failAnalysis('end.offset must be finite.');
    endOffsetMM = end.kind === 'offset-from-surface' && end.reverse ? -rawOff : rawOff;
    const span = sampleCarrierSpanAlongRays(target, face, carrier, sampleOrigins, frame.dir, scaleMM);
    if (!span) {
      return failAnalysis(`Sketch profile does not intersect end face '${end.face}' along the extrusion direction.`);
    }
    endDistanceMM = span.meanT + endOffsetMM;
    zEndMax = Math.max(span.maxT + Math.abs(endOffsetMM), span.meanT + endOffsetMM) + Math.max(0.25 * bbox.diagonal, 5);
  } else {
    // up-to-next
    if (!target) return failAnalysis("end.kind='up-to-next' requires a target B-Rep body.");
    const preferExit = operation === 'cut';
    const nextHit = findNextFaceAlongRays(target, sampleOrigins, frame.dir, zStartMin, preferExit, scaleMM);
    if (!nextHit) {
      return failAnalysis('Up-To-Next found no intersected target face ahead of the start condition.');
    }
    endCarrier = nextHit.carrier;
    endSurfaceKind = nextHit.carrier.kind;
    resolvedEndFace = nextHit.face.name ?? nextHit.face.id;
    endOffsetMM = 0;
    endDistanceMM = nextHit.t;
    zEndMax = nextHit.t + Math.max(0.5 * bbox.diagonal, 10);
  }

  const margin = Math.max(0.25 * bbox.diagonal, 5);
  let zRawLo = startCarrier ? zStartMin - margin : zStartMin;
  let zRawHi = endCarrier ? Math.max(zEndMax, endDistanceMM + margin) : zEndMax;
  if (startCarrier && (startCarrier.kind === "cylinder" || startCarrier.kind === "sphere")) {
    const tCenter = dot(sub(startCarrier.c, frame.origin), frame.dir);
    if (tCenter < startDistanceMM) zRawLo = Math.max(zRawLo, tCenter);
  }
  if (endCarrier && (endCarrier.kind === "cylinder" || endCarrier.kind === "sphere")) {
    const tCenter = dot(sub(endCarrier.c, frame.origin), frame.dir);
    if (tCenter > endDistanceMM) zRawHi = Math.min(zRawHi, tCenter);
  }
  if (!(zRawHi > zRawLo + 1e-6)) {
    return failAnalysis(`End condition (${endDistanceMM.toFixed(4)} mm) does not lie ahead of start condition (${startDistanceMM.toFixed(4)} mm).`);
  }

  const midT = 0.5 * (startDistanceMM + endDistanceMM);
  const keepPtStart = startCarrier ? add(centerOrigin, scale(frame.dir, Math.max(midT, zStartMax + 0.5))) : undefined;
  const keepPtEnd = endCarrier ? add(centerOrigin, scale(frame.dir, Math.min(midT, startDistanceMM + 0.25 * Math.max(1, endDistanceMM - startDistanceMM)))) : undefined;

  const analysis: StartEndConditionAnalysis = {
    feasible: true,
    startSurfaceKind,
    endSurfaceKind,
    ...(resolvedStartFace ? { resolvedStartFace } : {}),
    ...(resolvedEndFace ? { resolvedEndFace } : {}),
    startDistanceMM,
    endDistanceMM,
  };

  return {
    plan: {
      frame,
      operation,
      startCarrier,
      startOffsetMM,
      endCarrier,
      endOffsetMM,
      zRawLo,
      zRawHi,
      keepPtStart,
      keepPtEnd,
      analysis,
    },
    analysis,
  };
}

/**
 * Analyze start/end conditions (including curved-surface `from-surface`, `up-to-next`,
 * `up-to-surface`, `offset-from-surface`, and `through-all-both`) without modifying the target body.
 */
export function analyzeStartEndConditions(options: CurvedExtrudeOptions): StartEndConditionAnalysis {
  return planCurvedExtrude(options).analysis;
}

/**
 * Extrude a 2D profile with full curved-surface start and end conditions (`sketch-plane`,
 * `offset-from-plane`, `from-surface`, `blind`, `up-to-next`, `up-to-surface`,
 * `offset-from-surface`, `through-all-both`) and apply `add`, `cut`, `intersect`, or `new-body`.
 */
export function extrudeWithConditions(options: CurvedExtrudeOptions): CurvedExtrudeResult {
  const id = options.id ?? 'curved_extrude';
  const { plan, analysis } = planCurvedExtrude(options);
  if (!plan || !analysis.feasible) {
    const diag: KernelDiagnostic = {
      diagnosticCode: 'START_END_CONDITION_UNSUPPORTED',
      recoveryHint: analysis.reason ?? 'Verify that the sketch profile projects onto the target start/end surfaces.',
    };
    throw new BrepError(
      'GEOMETRY',
      `START_END_CONDITION_UNSUPPORTED: ${analysis.reason ?? 'cannot resolve start/end conditions'}`,
      undefined,
      undefined,
      diag,
    );
  }

  const target = options.target;
  const extentMM = target ? brepBBox(target).diagonal : Math.max(20, plan.zRawHi - plan.zRawLo);
  let tool = buildExtrusionPrism(options.profile, options.holes, plan.frame, plan.zRawLo, plan.zRawHi, `${id}_prism`);

  // Trim start condition if curved / from-surface
  if (plan.startCarrier && plan.keepPtStart) {
    // For 'add' with zero offset on a curved surface, embed slightly into the surface for a clean Boolean union
    // unless caller wants standalone 'new-body' or positive clearance offset.
    const embedForAdd = plan.operation === 'add' && Math.abs(plan.startOffsetMM) <= 1e-9;
    const effectiveStartOffset = embedForAdd ? -Math.min(1.0, 0.1 * extentMM) : plan.startOffsetMM;
    const startSolid = buildCarrierSolid(plan.startCarrier, effectiveStartOffset, extentMM, plan.keepPtStart, `${id}_start`);
    const keepInside = isPointInsideCarrierSolid(plan.keepPtStart, plan.startCarrier, effectiveStartOffset);
    tool = booleanAnalytic(tool, startSolid, keepInside ? 'intersection' : 'difference', { id: `${id}_trim_s` });
  }

  // Trim end condition if curved / up-to-surface / offset-from-surface / up-to-next
  if (plan.endCarrier && plan.keepPtEnd) {
    const endSolid = buildCarrierSolid(plan.endCarrier, plan.endOffsetMM, extentMM, plan.keepPtEnd, `${id}_end`);
    const keepInside = isPointInsideCarrierSolid(plan.keepPtEnd, plan.endCarrier, plan.endOffsetMM);
    tool = booleanAnalytic(tool, endSolid, keepInside ? 'intersection' : 'difference', { id: `${id}_trim_e` });
  }

  let brep: Brep;
  if (plan.operation === 'new-body' || !target) {
    brep = attachOperationLineage(tool, target ? [target] : [], id, 'extrude');
  } else if (plan.operation === 'add') {
    const raw = booleanAnalytic(target, tool, 'union', { id });
    brep = attachOperationLineage(raw, [target], id, 'extrude');
  } else if (plan.operation === 'cut') {
    const raw = booleanAnalytic(target, tool, 'difference', { id });
    brep = attachOperationLineage(raw, [target], id, 'extrude-cut');
  } else {
    const raw = booleanAnalytic(target, tool, 'intersection', { id });
    brep = attachOperationLineage(raw, [target], id, 'extrude-intersect');
  }

  const checkReport = checkBrep(brep, { strict: true });
  if (!checkReport.valid) {
    throw new BrepError(
      'GEOMETRY',
      `CURVED_EXTRUDE_INVALID_BREP: extrudeWithConditions failed strict B-Rep validation (${checkReport.issues.join('; ')})`,
    );
  }

  return {
    brep,
    toolBrep: tool,
    operation: plan.operation,
    analysis,
    checkReport,
  };
}

/**
 * Revolve a 2D profile with optional curved-surface end termination (`up-to-surface`,
 * `offset-from-surface`, or blind angle) and apply `add`, `cut`, `intersect`, or `new-body`.
 */
export function revolveWithConditions(options: CurvedRevolveOptions): CurvedRevolveResult {
  const id = options.id ?? 'curved_revolve';
  const target = options.target;
  const operation: CurvedExtrudeOperation = options.operation ?? (target ? 'add' : 'new-body');
  const angle = options.angleDeg ?? 360;
  if (!(Number.isFinite(angle) && angle > 0 && angle <= 360)) {
    throw new BrepError('INPUT', `PARAMETER: angleDeg must lie in (0, 360] (got ${angle})`);
  }

  let tool = revolveProfile({
    id: `${id}_rev`,
    profile: options.profile,
    axis: options.axis,
    angle,
  });

  let endSurfaceKind: CurvedSurfaceCarrierKind = 'none';
  let resolvedEndFace: string | undefined;

  if (options.end && (options.end.kind === 'up-to-surface' || options.end.kind === 'offset-from-surface')) {
    if (!target) {
      throw new BrepError('INPUT', `end.kind='${options.end.kind}' requires a target B-Rep body.`);
    }
    const face = findFaceByNameOrId(target, options.end.face);
    if (!face) {
      throw new BrepError('INPUT', `End face '${options.end.face}' was not found on target body.`);
    }
    const scaleMM = bodyScaleMM(target);
    const extentMM = brepBBox(target).diagonal;
    const carrier = classifyFaceCarrier(face, scaleMM);
    endSurfaceKind = carrier.kind;
    resolvedEndFace = face.name ?? face.id;
    const rawOff = options.end.kind === 'offset-from-surface' ? options.end.offset : 0;
    const effOff = options.end.kind === 'offset-from-surface' && options.end.reverse ? -rawOff : rawOff;
    const c2 = profileCentroid2D(options.profile);
    const keepPt: Point = [c2[0], c2[1], 0];
    const endSolid = buildCarrierSolid(carrier, effOff, extentMM, keepPt, `${id}_end`);
    const keepInside = isPointInsideCarrierSolid(keepPt, carrier, effOff);
    tool = booleanAnalytic(tool, endSolid, keepInside ? 'intersection' : 'difference', { id: `${id}_trim_e` });
  }

  let brep: Brep;
  if (operation === 'new-body' || !target) {
    brep = attachOperationLineage(tool, target ? [target] : [], id, 'revolve');
  } else if (operation === 'add') {
    const raw = booleanAnalytic(target, tool, 'union', { id });
    brep = attachOperationLineage(raw, [target], id, 'revolve');
  } else if (operation === 'cut') {
    const raw = booleanAnalytic(target, tool, 'difference', { id });
    brep = attachOperationLineage(raw, [target], id, 'revolve-cut');
  } else {
    const raw = booleanAnalytic(target, tool, 'intersection', { id });
    brep = attachOperationLineage(raw, [target], id, 'revolve-intersect');
  }

  const checkReport = checkBrep(brep, { strict: true });
  if (!checkReport.valid) {
    throw new BrepError(
      'GEOMETRY',
      `CURVED_REVOLVE_INVALID_BREP: revolveWithConditions failed strict B-Rep validation (${checkReport.issues.join('; ')})`,
    );
  }

  return {
    brep,
    toolBrep: tool,
    operation,
    endSurfaceKind,
    resolvedEndFace,
    checkReport,
  };
}
