import { BrepError, lineCurve, type AnalyticSurfaceDescriptor, type Brep, type BrepEdge, type BrepFace, type BrepLoopInput } from '../brep/brep-core.js';
import type { BrepEdgeInput, BrepVertexInput } from '../brep/freeform-surface-utils.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { analyticCylinder } from '../brep/analytic-descriptor.js';
import { validateCurve, validateSurface, makeCurve, makeSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, clamp, neg, unitCross, midpoint3, div3, lenSq } from '../core/vec3.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { Curve, Point, Surface } from '../types.js';
import { isStraightCurve, type Geo } from './edge-finish-reach.js';
import type { FilletReport, RadiusAt } from './rolling-ball.js';
import { unitSurfaceNormal } from '../brep/setback-audit.js';

import { makeDiagnostic } from '../core/barocss-error.js';

export interface SetbackTopologyContext {
  readonly usesOf: ReadonlyMap<string, readonly { readonly face: BrepFace; readonly geometry: Geo; readonly sense: 'forward' | 'reversed' }[]>;
  readonly atVertex: ReadonlyMap<string, readonly BrepEdge[]>;
  readonly ends: (edge: BrepEdge) => readonly { readonly v: string; readonly x: Point; readonly out: Point }[];
  readonly facesOf: (edge: BrepEdge) => readonly string[];
  readonly geom: (faceId: string) => Geo;
  readonly convexAt: (sides: readonly { readonly n: Point; readonly w: Point }[]) => boolean;
}

export interface SetbackFinishOptions {
  readonly edgeRadii?: Readonly<Record<string, number>>;
  readonly radii?: readonly RadiusAt[];
  /** Explicit setback margin multiplier relative to max corner radius (default: 0.45). */
  readonly setbackFactor?: number;
  /** Per-edge explicit setback distance in mm (keyed by edge name or id, floored to geometric minimum). */
  readonly edgeSetbacks?: Readonly<Record<string, number>>;
  /** Corner blend mode: `'ball'` (rolling-ball default) or `'g2'` (G2 smooth setback patch, #3865). */
  readonly corner?: 'ball' | 'g2';
  /** Uniform minimum setback distance in mm along each incident corner edge (defaults to `1.5 * radius` for `corner: 'g2'`). */
  readonly setback?: number;
  readonly cornerBoundDeg?: number;
  readonly reports?: FilletReport[];
}

interface PlaneInfo {
  readonly o: Point;
  readonly n: Point;
}

export interface EdgeStripData {
  readonly edge: BrepEdge;
  readonly radius: number;
  readonly convex: boolean;
  readonly v0: string;
  readonly v1: string;
  readonly p0: Point;
  readonly p1: Point;
  readonly u: Point; // unit from v0 -> v1
  readonly length: number;
  readonly f0Id: string; // face whose inward vector w0 lies left/side0
  readonly f1Id: string;
  readonly n0: Point;
  readonly n1: Point;
  readonly w0: Point;
  readonly w1: Point;
  readonly t0: number; // contact offset into f0Id
  readonly t1: number; // contact offset into f1Id
  setback0: number;
  setback1: number;
  freeEnd0?: FreeEndCap | null;
  freeEnd1?: FreeEndCap | null;
}

export interface FreeEndCap {
  readonly endVertexId: string;
  readonly planeFaceIds: ReadonlySet<string>;
  readonly plane: PlaneInfo;
  readonly p0: Point; // projected contact on f0Id
  readonly p1: Point; // projected contact on f1Id
  readonly mid: Point; // affine-projected rational quadratic middle control point
  readonly weight: number;
  readonly curve: Curve; // f0 -> f1
  readonly filletMidNormal: Point;
}

interface StarArm {
  readonly strip: EdgeStripData;
  readonly isStart: boolean; // true if star vertex is strip.v0
  readonly uOut: Point; // unit away from corner vertex
  readonly fPrevId: string; // face between (k-1) and k
  readonly fCurrId: string; // face between k and (k+1)
  readonly nPrev: Point;
  readonly nCurr: Point;
  readonly wPrev: Point;
  readonly wCurr: Point;
  readonly tPrev: number;
  readonly tCurr: number;
}

interface StarSector {
  readonly faceId: string;
  readonly plane: PlaneInfo;
  readonly pPrevL: Point; // contact of arm[k] on fCurr at setback
  readonly pCurrR: Point; // contact of arm[k+1] on fCurr at setback
  readonly curve: Curve; // cubic trim S_k from pPrevL -> pCurrR
}

export interface CornerStar {
  readonly vertexId: string;
  readonly vertexPoint: Point;
  readonly convex: boolean;
  readonly arms: readonly StarArm[]; // ordered CCW around outward vertex normal
  readonly sectors: readonly StarSector[];
  readonly avgNormal: Point;
}

export function setbackRefuse(
  code: KernelDiagnostic['diagnosticCode'],
  reason: 'CAPABILITY' | 'GEOMETRY' | 'PARAMETER',
  message: string,
  diagnostic: KernelDiagnostic,
): never {
  const brepReason = reason === 'PARAMETER' ? 'INPUT' : 'GEOMETRY';
  throw new BrepError(brepReason, `${reason}: [${code}] ${message}`, undefined, undefined, { ...diagnostic, diagnosticCode: code });
}

/** A kernel geometry identifier (`/^[A-Za-z_][A-Za-z0-9_-]*$/`) derived from a feature-scoped name. */
export function gid(name: string): string {
  const clean = name.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(clean) ? clean : `g_${clean}`;
}

export function closestParamOnSegment(a: Point, b: Point, q: Point): { readonly dist: number; readonly t: number } {
  const ab = sub(b, a);
  const L2 = lenSq(ab);
  if (!(L2 > 1e-18)) return { dist: dist(q, a), t: 0 };
  const t = clamp(dotSub(q, a, ab) / L2, 0, 1);
  const proj = addScaled(a, ab, t);
  return { dist: dist(q, proj), t };
}

/** Construct exact rolling-ball frame and contact offsets for straight edge `e` between two planar faces. */
export function buildStripData(
  body: Brep,
  e: BrepEdge,
  radius: number,
  ctx: SetbackTopologyContext,
): EdgeStripData | null {
  if (!isStraightCurve(e.curve)) return null;
  const uses = ctx.usesOf.get(e.id) ?? [];
  if (uses.length !== 2) return null;
  const g0 = uses[0].geometry, g1 = uses[1].geometry;
  if (g0.kind !== 'plane' || g1.kind !== 'plane') return null;

  const p0 = body.vertices.find(v => v.id === e.vertices[0])!.point;
  const p1 = body.vertices.find(v => v.id === e.vertices[1])!.point;
  const d = sub(p1, p0);
  const length = len(d);
  if (!(length > 1e-6)) return null;
  const u = div3(d, length);

  const dir0 = uses[0].sense === 'forward' ? u : neg(u);
  const dir1 = uses[1].sense === 'forward' ? u : neg(u);
  const n0 = g0.n, n1 = g1.n;
  const w0 = unitCross(n0, dir0);
  const w1 = unitCross(n1, dir1);
  const convex = ctx.convexAt([{ n: n0, w: w0 }, { n: n1, w: w1 }]);
  const sgn = convex ? 1 : -1;

  // Solve t0*w0 - t1*w1 = sgn * radius * (n0 - n1) in plane perpendicular to u.
  const rhs = scale(sub(n0, n1), sgn * radius);
  const a00 = lenSq(w0), a01 = -dot(w0, w1), a11 = lenSq(w1);
  const b0 = dot(w0, rhs), b1 = -dot(w1, rhs);
  const det = a00 * a11 - a01 * a01;
  if (!(Math.abs(det) > 1e-12)) return null;
  const t0 = (a11 * b0 - a01 * b1) / det;
  const t1 = (-a01 * b0 + a00 * b1) / det;
  if (!(t0 > 1e-6 && t1 > 1e-6)) return null;

  return {
    edge: e,
    radius,
    convex,
    v0: e.vertices[0],
    v1: e.vertices[1],
    p0,
    p1,
    u,
    length,
    f0Id: uses[0].face.id,
    f1Id: uses[1].face.id,
    n0,
    n1,
    w0,
    w1,
    t0,
    t1,
    setback0: 0,
    setback1: 0,
  };
}

export function filletArcAt(
  strip: EdgeStripData,
  sFromV0: number,
  fromFace0To1: boolean,
): { readonly pStart: Point; readonly pEnd: Point; readonly mid: Point; readonly weight: number; readonly curve: Curve; readonly midNormal: Point } {
  const sgn = strip.convex ? 1 : -1;
  const xBase = addScaled(strip.p0, strip.u, sFromV0);
  const pF0 = addScaled(xBase, strip.w0, strip.t0);
  const pF1 = addScaled(xBase, strip.w1, strip.t1);
  const C = subScaled(pF0, strip.n0, sgn * strip.radius);
  const r0 = sub(pF0, C);
  const r1 = sub(pF1, C);
  const cosPhi = clamp(dot(strip.n0, strip.n1), -1 + 1e-9, 1 - 1e-9);
  const phi = Math.acos(cosPhi);
  const weight = Math.max(0.05, Math.cos(phi / 2));
  const dMid = unit(add(r0, r1));
  const mid = addScaled(C, dMid, strip.radius / weight);
  const pStart = fromFace0To1 ? pF0 : pF1;
  const pEnd = fromFace0To1 ? pF1 : pF0;
  const curve: Curve = makeCurve(gid(`arc_${strip.edge.id}_${Math.round(sFromV0 * 1e4)}`), 2, [0, 0, 0, 1, 1, 1], [pStart, mid, pEnd], [1, weight, 1]);
  const midNormal = scale(dMid, sgn);
  return { pStart, pEnd, mid, weight, curve, midNormal };
}

function projectAlongDirectionToPlane(pt: Point, dir: Point, plane: PlaneInfo): Point | null {
  const denom = dot(dir, plane.n);
  if (!(Math.abs(denom) > 1e-7)) return null;
  const lambda = dotSub(plane.o, pt, plane.n) / denom;
  return addScaled(pt, dir, lambda);
}

export function buildFreeEndCap(
  body: Brep,
  strip: EdgeStripData,
  isStart: boolean,
  chain: ReadonlyMap<string, BrepEdge>,
  ctx: SetbackTopologyContext,
): FreeEndCap | null {
  const vertexId = isStart ? strip.v0 : strip.v1;
  const V = isStart ? strip.p0 : strip.p1;
  const incidentEdges = ctx.atVertex.get(vertexId) ?? [];
  const incidentChain = new Set(incidentEdges.filter(e => chain.has(e.id)).map(e => e.id));
  if (incidentChain.size !== 1) return null;

  const ownFaces = new Set([strip.f0Id, strip.f1Id]);
  const otherFaceIds = new Set<string>();
  for (const e of incidentEdges) {
    for (const fid of ctx.facesOf(e)) {
      if (!ownFaces.has(fid)) otherFaceIds.add(fid);
    }
  }
  if (!otherFaceIds.size) return null;

  const uDirOut = isStart ? strip.u : neg(strip.u); // points into edge from V
  const acrossPlanes: { readonly fid: string; readonly plane: PlaneInfo }[] = [];
  for (const fid of otherFaceIds) {
    const g = ctx.geom(fid);
    if (g.kind !== 'plane') return null;
    if (Math.abs(dot(g.n, uDirOut)) > 1e-6) {
      acrossPlanes.push({ fid, plane: { o: g.o, n: g.n } });
    }
  }
  if (!acrossPlanes.length) return null;
  const ref = acrossPlanes[0].plane;
  const scaleMM = Math.max(1, dist(strip.p1, strip.p0));
  for (const entry of acrossPlanes) {
    if (dist(entry.plane.n, ref.n) > 1e-7 || Math.abs(dotSub(entry.plane.o, ref.o, ref.n)) > 1e-6 * scaleMM) {
      return null;
    }
  }
  if (!(Math.abs(dot(ref.n, strip.u)) > 1e-6)) return null;

  const baseArc = filletArcAt(strip, isStart ? 0 : strip.length, true);
  const p0 = projectAlongDirectionToPlane(baseArc.pStart, strip.u, ref);
  const mid = projectAlongDirectionToPlane(baseArc.mid, strip.u, ref);
  const p1 = projectAlongDirectionToPlane(baseArc.pEnd, strip.u, ref);
  if (!p0 || !mid || !p1) return null;

  // Check projection stays inside solid edge span relative to V.
  const d0 = dotSub(p0, V, uDirOut);
  const d1 = dotSub(p1, V, uDirOut);
  if (d0 >= strip.length - 1e-4 || d1 >= strip.length - 1e-4) {
    setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', `edge ${strip.edge.name ?? strip.edge.id}: fillet radius ${strip.radius} mm reaches past free end face`, makeDiagnostic('RADIUS_EXCEEDS_FACE', [strip.edge.name ?? strip.edge.id], undefined, strip.radius, undefined, 'mm', V));
  }
  // Ensure the contact lines at V still hit the boundary edges of the free end face inside positive edge span.
  for (const adjE of incidentEdges) {
    if (adjE.id === strip.edge.id) continue;
    const adjOther = ctx.facesOf(adjE);
    const matchesF0 = adjOther.includes(strip.f0Id);
    const matchesF1 = adjOther.includes(strip.f1Id);
    if (!matchesF0 && !matchesF1) continue;
    const otherVId = adjE.vertices[0] === vertexId ? adjE.vertices[1] : adjE.vertices[0];
    const otherPt = body.vertices.find(v => v.id === otherVId)!.point;
    const adjLen = dist(otherPt, V);
    const adjDir = scale(sub(otherPt, V), 1 / Math.max(1e-12, adjLen));
    const targetPt = matchesF0 ? p0 : p1;
    const distAlong = dotSub(targetPt, V, adjDir);
    if (!(distAlong > 1e-4 && distAlong < adjLen - 1e-4)) {
      const fName = body.faces.find(f => f.id === (matchesF0 ? strip.f0Id : strip.f1Id))?.name;
      setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', `edge ${strip.edge.name ?? strip.edge.id}: fillet radius ${strip.radius} mm reaches past adjacent edge on ${fName ?? 'face'}`, makeDiagnostic('RADIUS_EXCEEDS_FACE', [strip.edge.name ?? strip.edge.id, ...(fName ? [fName] : [])], undefined, strip.radius, +adjLen.toFixed(6), 'mm', V));
    }
  }

  const curve: Curve = makeCurve(gid(`end_${strip.edge.id}_${vertexId}`), 2, [0, 0, 0, 1, 1, 1], [p0, mid, p1], [1, baseArc.weight, 1]);
  validateCurve(curve);
  return {
    endVertexId: vertexId,
    planeFaceIds: new Set(acrossPlanes.map(a => a.fid)),
    plane: ref,
    p0,
    p1,
    mid,
    weight: baseArc.weight,
    curve,
    filletMidNormal: baseArc.midNormal,
  };
}

/** Build planar cubic trim curve on face `F` between `P_start` (-uPrev tangent) and `P_end` (+uNext tangent). */
function buildSectorTrimCurve(
  id: string,
  pPrevL: Point,
  uPrevOut: Point,
  pCurrR: Point,
  uCurrOut: Point,
  plane: PlaneInfo,
): Curve {
  // Intersect contact lines (pPrevL - alpha * uPrevOut) and (pCurrR - beta * uCurrOut) inside `plane`.
  const dU0 = subScaled(uPrevOut, plane.n, dot(uPrevOut, plane.n));
  const dU1 = subScaled(uCurrOut, plane.n, dot(uCurrOut, plane.n));
  const r = sub(pCurrR, pPrevL);
  const a00 = -lenSq(dU0), a01 = dot(dU0, dU1), a11 = -lenSq(dU1);
  // The symmetric system projects -alpha*dU0 + beta*dU1 = r onto dU0 and -dU1.
  const b0 = dot(r, dU0), b1 = -dot(r, dU1);
  const det = a00 * a11 - a01 * a01;
  let Q: Point;
  if (Math.abs(det) > 1e-12) {
    const alpha = (a11 * b0 - a01 * b1) / det;
    const beta = (-a01 * b0 + a00 * b1) / det;
    const qA = addScaled(pPrevL, dU0, -alpha);
    const qB = addScaled(pCurrR, dU1, -beta);
    Q = midpoint3(qA, qB);
  } else {
    Q = midpoint3(pPrevL, pCurrR);
  }
  const h = 0.55;
  const c0: Point = [...pPrevL];
  const c1: Point = addScaled(pPrevL, sub(Q, pPrevL), h);
  const c2: Point = addScaled(pCurrR, sub(Q, pCurrR), h);
  const c3: Point = [...pCurrR];
  const curve: Curve = makeCurve(gid(id), 3, [0, 0, 0, 0, 1, 1, 1, 1], [c0, c1, c2, c3], [1, 1, 1, 1]);
  validateCurve(curve);
  return curve;
}

/** Order star edges CCW around outward vertex normal `avgNormal`, validating a closed 2N planar-face cycle. */
export function buildCornerStar(
  body: Brep,
  vertexId: string,
  incidentChainStrips: readonly EdgeStripData[],
  ctx: SetbackTopologyContext,
  options: Pick<SetbackFinishOptions, 'setbackFactor' | 'edgeSetbacks' | 'corner' | 'setback'> = {},
): CornerStar | null {
  const V = body.vertices.find(v => v.id === vertexId)!.point;
  const convex = incidentChainStrips[0].convex;
  const armDrafts = incidentChainStrips.map(strip => {
    const isStart = strip.v0 === vertexId;
    const uOut = isStart ? strip.u : neg(strip.u);
    return { strip, isStart, uOut };
  });

  // Compute outward average normal across all faces adjacent to these strips at V.
  let sumN: Point = [0, 0, 0];
  const seenFaces = new Set<string>();
  const faceNormals: Point[] = [];
  for (const a of armDrafts) {
    for (const fid of [a.strip.f0Id, a.strip.f1Id]) {
      if (seenFaces.has(fid)) continue;
      seenFaces.add(fid);
      const n = a.strip.f0Id === fid ? a.strip.n0 : a.strip.n1;
      faceNormals.push(n);
      sumN = add(sumN, n);
    }
  }
  const sumLen = len(sumN);
  if (!(sumLen > 1e-6)) return null;
  const avgNormal = div3(sumN, sumLen);
  let sortNormal: Point = avgNormal;
  // By polar cone duality, `(u_k x u_{k+1}) . w` has the sign of `n_k . w`. When any face normal
  // approaches or crosses `avgNormal^perp` (`min_k dot(n_k, avgNormal) <= 0.05`), sort arms around
  // a strictly positive polar-cone axis: the oriented 3-plane circumcone axis for `N = 3`, or the
  // best oriented triple circumcone axis / normalized sum for convex `N >= 4` cones.
  const minDotWith = (axis: Point): number => {
    let minD = Infinity;
    for (const n of faceNormals) {
      const d = dot(n, axis);
      if (d < minD) minD = d;
    }
    return minD;
  };
  if (minDotWith(avgNormal) <= 0.05) {
    if (faceNormals.length === 3) {
      const [n0, n1, n2] = faceNormals;
      const cRaw = add(add(cross(n1, n2), cross(n2, n0)), cross(n0, n1));
      const cLen = len(cRaw);
      const det = dot(n0, cRaw);
      if (cLen > 1e-8 && Math.abs(det) > 1e-10) {
        sortNormal = scale(cRaw, (det >= 0 ? 1 : -1) / cLen);
      }
    } else if (faceNormals.length >= 4) {
      const fnLen = faceNormals.length;
      const candidates: Point[] = [];
      let sumAxes: Point = [0, 0, 0];
      const pushTripleAxis = (ni: Point, nj: Point, nk: Point): void => {
        const cRaw = add(add(cross(nj, nk), cross(nk, ni)), cross(ni, nj));
        const cLen = len(cRaw);
        const det = dot(ni, cRaw);
        if (cLen > 1e-8 && Math.abs(det) > 1e-10) {
          const axis = scale(cRaw, (det >= 0 ? 1 : -1) / cLen);
          candidates.push(axis);
          sumAxes = add(sumAxes, axis);
        }
      };
      if (fnLen <= 12) {
        for (let i = 0; i < fnLen; i++) {
          for (let j = i + 1; j < fnLen; j++) {
            for (let k = j + 1; k < fnLen; k++) {
              pushTripleAxis(faceNormals[i], faceNormals[j], faceNormals[k]);
            }
          }
        }
      } else {
        for (let i = 0; i < fnLen; i++) {
          pushTripleAxis(faceNormals[i], faceNormals[(i + 1) % fnLen], faceNormals[(i + 2) % fnLen]);
        }
      }
      const sumAxesLen = len(sumAxes);
      if (sumAxesLen > 1e-8) {
        candidates.push(div3(sumAxes, sumAxesLen));
      }
      let bestAxis: Point | null = null;
      let bestMinDot = 1e-3;
      for (const cand of candidates) {
        const md = minDotWith(cand);
        if (md > bestMinDot) {
          bestMinDot = md;
          bestAxis = cand;
        }
      }
      if (bestAxis) {
        sortNormal = bestAxis;
      }
    }
  }

  // Order cyclically around sortNormal using signed planar angles in sortNormal^perp.
  const ref0 = subScaled(armDrafts[0].uOut, sortNormal, dot(armDrafts[0].uOut, sortNormal));
  if (!(len(ref0) > 1e-8)) return null;
  const e1 = unit(ref0);
  const e2 = unitCross(sortNormal, e1);

  const sortedDrafts = [...armDrafts].sort((a, b) => {
    const aa = Math.atan2(dot(a.uOut, e2), dot(a.uOut, e1));
    const ab = Math.atan2(dot(b.uOut, e2), dot(b.uOut, e1));
    return (aa < 0 ? aa + 2 * Math.PI : aa) - (ab < 0 ? ab + 2 * Math.PI : ab);
  });

  // Identify shared planar face fCurr between sorted arm k and arm (k+1)%N.
  const N = sortedDrafts.length;
  const arms: StarArm[] = [];
  for (let k = 0; k < N; k++) {
    const curr = sortedDrafts[k];
    const next = sortedDrafts[(k + 1) % N];
    const prev = sortedDrafts[(k - 1 + N) % N];
    const currFaces = [curr.strip.f0Id, curr.strip.f1Id];
    const nextFaces = [next.strip.f0Id, next.strip.f1Id];
    const prevFaces = [prev.strip.f0Id, prev.strip.f1Id];
    const fCurrId = currFaces.find(fid => nextFaces.includes(fid));
    const fPrevId = currFaces.find(fid => prevFaces.includes(fid));
    if (!fCurrId || !fPrevId || fCurrId === fPrevId) return null;

    const prevIsF0 = fPrevId === curr.strip.f0Id;
    const currIsF0 = fCurrId === curr.strip.f0Id;
    arms.push({
      strip: curr.strip,
      isStart: curr.isStart,
      uOut: curr.uOut,
      fPrevId,
      fCurrId,
      nPrev: prevIsF0 ? curr.strip.n0 : curr.strip.n1,
      nCurr: currIsF0 ? curr.strip.n0 : curr.strip.n1,
      wPrev: prevIsF0 ? curr.strip.w0 : curr.strip.w1,
      wCurr: currIsF0 ? curr.strip.w0 : curr.strip.w1,
      tPrev: prevIsF0 ? curr.strip.t0 : curr.strip.t1,
      tCurr: currIsF0 ? curr.strip.t0 : curr.strip.t1,
    });
  }

  // Compute required local setback s_k on each arm so every sector contact ray intersection (Q_k) stays ahead of setback.
  const factor = options.setbackFactor !== undefined && Number.isFinite(options.setbackFactor) && options.setbackFactor > 0
    ? options.setbackFactor : (options.corner === 'g2' ? 0.5 : 0.45);
  const margin = factor * Math.max(...arms.map(a => a.strip.radius));
  const customSetback = (arm: StarArm): number => {
    let minSet = 0;
    if (options.corner === 'g2') minSet = Math.max(minSet, 1.5 * arm.strip.radius);
    if (options.setback !== undefined && Number.isFinite(options.setback) && options.setback > 0) {
      minSet = Math.max(minSet, options.setback);
    }
    const map = options.edgeSetbacks;
    if (map) {
      const v = (arm.strip.edge.name ? map[arm.strip.edge.name] : undefined) ?? map[arm.strip.edge.id];
      if (v !== undefined && Number.isFinite(v) && v > 0) minSet = Math.max(minSet, v);
    }
    return minSet;
  };
  for (let k = 0; k < N; k++) {
    const aK = arms[k];
    const aNext = arms[(k + 1) % N];
    const cosAlpha = clamp(dot(aK.uOut, aNext.uOut), -0.999, 0.999);
    const sinAlpha = Math.max(0.05, Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha)));
    const reqCurr = (aK.tCurr * cosAlpha + aNext.tPrev) / sinAlpha + margin;
    const reqNext = (aNext.tPrev * cosAlpha + aK.tCurr) / sinAlpha + margin;
    const floorK = Math.max(aK.tPrev, aK.tCurr) + margin;
    const floorNext = Math.max(aNext.tPrev, aNext.tCurr) + margin;
    const setK = Math.max(floorK, reqCurr, customSetback(aK));
    const setNext = Math.max(floorNext, reqNext, customSetback(aNext));
    if (aK.isStart) aK.strip.setback0 = Math.max(aK.strip.setback0, setK);
    else aK.strip.setback1 = Math.max(aK.strip.setback1, setK);
    if (aNext.isStart) aNext.strip.setback0 = Math.max(aNext.strip.setback0, setNext);
    else aNext.strip.setback1 = Math.max(aNext.strip.setback1, setNext);
  }

  // Defer building sector curves until after checking total setbacks across all edges.
  return {
    vertexId,
    vertexPoint: V,
    convex,
    arms,
    sectors: arms.map(a => {
      const g = ctx.geom(a.fCurrId);
      const plane = g.kind === 'plane' ? { o: g.o, n: g.n } : { o: V, n: a.nCurr };
      return {
        faceId: a.fCurrId,
        plane,
        pPrevL: V,
        pCurrR: V,
        curve: lineCurve(gid(`${vertexId}.placeholder`), V, add(V, [1, 0, 0])), // placeholder finalized after setbacks settle
      };
    }),
    avgNormal,
  };
}

/** Finalize exact sector trim curves on `star` now that all edge setbacks are settled. */
export function finalizeCornerStarSectors(star: CornerStar, id: string, cornerIdx: number): CornerStar {
  const N = star.arms.length;
  const sectors: StarSector[] = [];
  for (let k = 0; k < N; k++) {
    const aK = star.arms[k];
    const aNext = star.arms[(k + 1) % N];
    const sK = aK.isStart ? aK.strip.setback0 : aK.strip.length - aK.strip.setback1;
    const sNext = aNext.isStart ? aNext.strip.setback0 : aNext.strip.length - aNext.strip.setback1;
    const pPrevL = addScaled(addScaled(aK.strip.p0, aK.strip.u, sK), aK.wCurr, aK.tCurr);
    const pCurrR = addScaled(addScaled(aNext.strip.p0, aNext.strip.u, sNext), aNext.wPrev, aNext.tPrev);
    const curve = buildSectorTrimCurve(`${id}.trim_${cornerIdx}_${k}`, pPrevL, aK.uOut, pCurrR, aNext.uOut, star.sectors[k].plane);
    sectors.push({
      faceId: star.sectors[k].faceId,
      plane: star.sectors[k].plane,
      pPrevL,
      pCurrR,
      curve,
    });
  }
  return { ...star, sectors };
}

/** Construct a degree (1 x 2) rational circular fillet surface oriented with outward normal matching face normals. */
export function buildFilletCylinderSurface(
  id: string,
  strip: EdgeStripData,
  startS: number,
  endS: number,
): { readonly surface: Surface; readonly analytic: AnalyticSurfaceDescriptor } {
  const sgn = strip.convex ? 1 : -1;
  const arc0 = filletArcAt(strip, startS, true);
  const arc1 = filletArcAt(strip, endS, true);

  // Align control net direction so (du x dv) points outward along arc0.midNormal.
  let row0: Point[] = [arc0.pStart, arc0.mid, arc0.pEnd];
  let row1: Point[] = [arc1.pStart, arc1.mid, arc1.pEnd];
  let controlPoints: Point[][] = [row0, row1];
  let weights: number[][] = [[1, arc0.weight, 1], [1, arc0.weight, 1]];
  const axisC = subScaled(addScaled(strip.p0, strip.w0, strip.t0), strip.n0, sgn * strip.radius);

  let surf: Surface = makeSurface(gid(id), 1, 2, [0, 0, 1, 1], [0, 0, 0, 1, 1, 1], controlPoints, weights);
  const nTest = unitSurfaceNormal(surf, 'forward', 0.5, 0.5);
  if (nTest && dot(nTest, arc0.midNormal) < 0) {
    // Swap arc direction V to reverse normal cleanly so every face remains 'forward'.
    row0 = [arc0.pEnd, arc0.mid, arc0.pStart];
    row1 = [arc1.pEnd, arc1.mid, arc1.pStart];
    controlPoints = [row0, row1];
    weights = [[1, arc0.weight, 1], [1, arc0.weight, 1]];
    surf = { ...surf, controlPoints, weights };
  }
  validateSurface(surf);
  const analytic = analyticCylinder(axisC, strip.u, strip.radius, strip.convex ? 1 : -1);
  return { surface: surf, analytic };
}

/** Shared 27-neighbor vertex/edge topology builder for setback and alternating-vertex corner blends. */
export function createBlendTopologyBuilder(id: string, prefix: string, weldTol: number) {
  const vertexSpatial = new SpatialVertexIndex27(weldTol);
  const vertices: BrepVertexInput[] = [];
  const vertexById = new Map<string, BrepVertexInput>();
  const edgeBySegKey = new Map<string, BrepEdgeInput>();
  const edges: BrepEdgeInput[] = [];
  let vSeq = 0, eSeq = 0;

  const ensureVertex = (p: Point, tol = 1e-5): BrepVertexInput => {
    const existingIdx = vertexSpatial.findPoint(p);
    if (existingIdx >= 0) {
      const existing = vertices[existingIdx];
      if (tol > (existing.tolerance ?? 1e-5)) (existing as { tolerance?: number }).tolerance = tol;
      return existing;
    }
    vertexSpatial.getOrInsertPoint(p);
    const v: BrepVertexInput = { id: `${id}.${prefix}v${++vSeq}`, point: [...p], tolerance: tol };
    vertices.push(v);
    vertexById.set(v.id, v);
    return v;
  };

  const ensureEdge = (
    segKey: string, curve: Curve, vStart: Point, vEnd: Point, name: string, tol = 1e-5,
  ): { readonly edge: BrepEdgeInput; readonly forward: boolean } => {
    const va = ensureVertex(vStart, tol), vb = ensureVertex(vEnd, tol);
    const kFwd = `${segKey}:${va.id}->${vb.id}`, kRev = `${segKey}:${vb.id}->${va.id}`;
    const eFwd = edgeBySegKey.get(kFwd);
    if (eFwd) {
      if (tol > (eFwd.tolerance ?? 1e-5)) (eFwd as { tolerance?: number }).tolerance = tol;
      return { edge: eFwd, forward: true };
    }
    const eRev = edgeBySegKey.get(kRev);
    if (eRev) {
      if (tol > (eRev.tolerance ?? 1e-5)) (eRev as { tolerance?: number }).tolerance = tol;
      return { edge: eRev, forward: false };
    }
    const edge: BrepEdgeInput = { id: `${id}.${prefix}e${++eSeq}`, name, vertices: [va.id, vb.id], curve, tolerance: tol };
    edgeBySegKey.set(kFwd, edge);
    edges.push(edge);
    return { edge, forward: true };
  };

  const orientTo = (edge: BrepEdgeInput, targetStart: Point, targetEnd: Point): 'forward' | 'reversed' => {
    const v0Pt = vertexById.get(edge.vertices[0])!.point;
    return dist(v0Pt, targetStart) <= dist(v0Pt, targetEnd) ? 'forward' : 'reversed';
  };

  const makeLoopInput = (
    kind: 'outer' | 'inner',
    orientedEdges: readonly { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[],
  ): BrepLoopInput => ({
    kind,
    uses: orientedEdges.map(({ edge, sense, pcurve }) => ({ edge: edge.id, sense, pcurve })),
  });

  return { vertices, vertexById, edges, ensureVertex, ensureEdge, orientTo, makeLoopInput };
}

/** Shorten an unfilleted edge at free-end fillet caps on `faceId` and emit its coedge input (shared by setback & alternating vertex blends). */
export function rebuildUnfilletedEdgeCoedge(params: {
  readonly id: string;
  readonly faceId: string;
  readonly faceName: string;
  readonly cur: { readonly c: { readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }; readonly e: BrepEdge; readonly startV: string; readonly endV: string };
  readonly ctx: SetbackTopologyContext;
  readonly stripsByEdgeId: ReadonlyMap<string, EdgeStripData>;
  readonly freeCapsOnFaceAtVertex: ReadonlyMap<string, readonly FreeEndCap[]>;
  readonly origVertexById: ReadonlyMap<string, { readonly point: Point }>;
  readonly ensureEdge: ReturnType<typeof createBlendTopologyBuilder>['ensureEdge'];
  readonly nextLineSeq: () => number;
  readonly kindLabel: 'fillet' | 'setback';
  readonly radius?: number;
}): { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null } {
  const { id, faceId, faceName, cur, ctx, stripsByEdgeId, freeCapsOnFaceAtVertex, origVertexById, ensureEdge, nextLineSeq, kindLabel, radius } = params;
  const origA = origVertexById.get(cur.startV)!.point;
  const origB = origVertexById.get(cur.endV)!.point;
  const trimPointAt = (vId: string, fallback: Point): Point => {
    let pt = fallback;
    for (const cand of ctx.atVertex.get(vId) ?? []) {
      const st = stripsByEdgeId.get(cand.id);
      if (!st || (st.f0Id !== faceId && st.f1Id !== faceId)) continue;
      const isSt = st.v0 === vId;
      if (st.freeEnd0 && isSt) { pt = faceId === st.f0Id ? st.freeEnd0.p0 : st.freeEnd0.p1; break; }
      if (st.freeEnd1 && !isSt) { pt = faceId === st.f0Id ? st.freeEnd1.p0 : st.freeEnd1.p1; break; }
    }
    const caps = freeCapsOnFaceAtVertex.get(`${faceId}:${vId}`);
    if (caps) {
      const curFaces = ctx.facesOf(cur.e);
      for (const cap of caps) {
        const st = [...stripsByEdgeId.values()].find(s => s.freeEnd0 === cap || s.freeEnd1 === cap)!;
        if (curFaces.includes(st.f0Id)) pt = cap.p0;
        else if (curFaces.includes(st.f1Id)) pt = cap.p1;
      }
    }
    return pt;
  };
  const pStart = trimPointAt(cur.startV, origA);
  const pEnd = trimPointAt(cur.endV, origB);
  const unchanged = pStart.every((x, k) => x === origA[k]) && pEnd.every((x, k) => x === origB[k]);
  const forward = cur.c.sense === 'forward';
  const start = forward ? pStart : pEnd, end = forward ? pEnd : pStart;
  let curve = cur.e.curve;
  if (!unchanged) {
    if (!isStraightCurve(cur.e.curve)) {
      setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', `A free ${kindLabel} end cannot shorten a curved adjacent edge`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [cur.e.name ?? cur.e.id], undefined, undefined, undefined, undefined, origA));
    }
    const newVec = sub(pEnd, pStart);
    if (!(len(newVec) > 1e-4 && dot(newVec, sub(origB, origA)) > 0)) {
      setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', `The ${kindLabel} collapses an adjacent edge`, makeDiagnostic('RADIUS_EXCEEDS_FACE', [faceName, cur.e.name ?? cur.e.id], undefined, radius, undefined, radius !== undefined ? 'mm' : undefined, origA));
    }
    curve = lineCurve(gid(`${id}.ol_${nextLineSeq()}`), start, end);
  }
  const { edge } = ensureEdge(`orig:${cur.e.id}`, curve, start, end, cur.e.name ?? cur.e.id, cur.e.tolerance);
  return { edge, sense: cur.c.sense, pcurve: unchanged ? cur.c.pcurve : null };
}
