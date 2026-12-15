import { BrepError, lineCurve, type AnalyticSurfaceDescriptor, type Brep, type BrepEdge, type BrepFace } from '../brep/brep-core.js';
import { analyticCylinder } from '../brep/analytic-descriptor.js';
import { validateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { Curve, Point, Surface } from '../types.js';
import { isStraightCurve, type Geo } from './edge-finish-reach.js';
import type { FilletReport, RadiusAt } from './rolling-ball.js';
import { unitSurfaceNormal } from '../brep/setback-audit.js';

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
  const L2 = dot(ab, ab);
  if (!(L2 > 1e-18)) return { dist: len(sub(q, a)), t: 0 };
  const t = Math.max(0, Math.min(1, dot(sub(q, a), ab) / L2));
  const proj = add(a, scale(ab, t));
  return { dist: len(sub(q, proj)), t };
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
  const u = scale(d, 1 / length);

  const dir0 = uses[0].sense === 'forward' ? u : scale(u, -1);
  const dir1 = uses[1].sense === 'forward' ? u : scale(u, -1);
  const n0 = g0.n, n1 = g1.n;
  const w0 = unit(cross(n0, dir0));
  const w1 = unit(cross(n1, dir1));
  const convex = ctx.convexAt([{ n: n0, w: w0 }, { n: n1, w: w1 }]);
  const sgn = convex ? 1 : -1;

  // Solve t0*w0 - t1*w1 = sgn * radius * (n0 - n1) in plane perpendicular to u.
  const rhs = scale(sub(n0, n1), sgn * radius);
  const a00 = dot(w0, w0), a01 = -dot(w0, w1), a11 = dot(w1, w1);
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
  const xBase = add(strip.p0, scale(strip.u, sFromV0));
  const pF0 = add(xBase, scale(strip.w0, strip.t0));
  const pF1 = add(xBase, scale(strip.w1, strip.t1));
  const C = sub(pF0, scale(strip.n0, sgn * strip.radius));
  const r0 = sub(pF0, C);
  const r1 = sub(pF1, C);
  const cosPhi = Math.max(-1 + 1e-9, Math.min(1 - 1e-9, dot(strip.n0, strip.n1)));
  const phi = Math.acos(cosPhi);
  const weight = Math.max(0.05, Math.cos(phi / 2));
  const dMid = unit(add(r0, r1));
  const mid = add(C, scale(dMid, strip.radius / weight));
  const pStart = fromFace0To1 ? pF0 : pF1;
  const pEnd = fromFace0To1 ? pF1 : pF0;
  const curve: Curve = {
    kind: 'curve',
    id: gid(`arc_${strip.edge.id}_${Math.round(sFromV0 * 1e4)}`),
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [pStart, mid, pEnd],
    weights: [1, weight, 1],
  };
  const midNormal = scale(dMid, sgn);
  return { pStart, pEnd, mid, weight, curve, midNormal };
}

function projectAlongDirectionToPlane(pt: Point, dir: Point, plane: PlaneInfo): Point | null {
  const denom = dot(dir, plane.n);
  if (!(Math.abs(denom) > 1e-7)) return null;
  const lambda = dot(sub(plane.o, pt), plane.n) / denom;
  return add(pt, scale(dir, lambda));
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

  const uDirOut = isStart ? strip.u : scale(strip.u, -1); // points into edge from V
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
  const scaleMM = Math.max(1, len(sub(strip.p1, strip.p0)));
  for (const entry of acrossPlanes) {
    if (len(sub(entry.plane.n, ref.n)) > 1e-7 || Math.abs(dot(sub(entry.plane.o, ref.o), ref.n)) > 1e-6 * scaleMM) {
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
  const d0 = dot(sub(p0, V), uDirOut);
  const d1 = dot(sub(p1, V), uDirOut);
  if (d0 >= strip.length - 1e-4 || d1 >= strip.length - 1e-4) {
    setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', `edge ${strip.edge.name ?? strip.edge.id}: fillet radius ${strip.radius} mm reaches past free end face`, {
      diagnosticCode: 'RADIUS_EXCEEDS_FACE',
      entityIds: [strip.edge.name ?? strip.edge.id],
      measured: strip.radius,
      unit: 'mm',
      location: V,
    });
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
    const adjLen = len(sub(otherPt, V));
    const adjDir = scale(sub(otherPt, V), 1 / Math.max(1e-12, adjLen));
    const targetPt = matchesF0 ? p0 : p1;
    const distAlong = dot(sub(targetPt, V), adjDir);
    if (!(distAlong > 1e-4 && distAlong < adjLen - 1e-4)) {
      const fName = body.faces.find(f => f.id === (matchesF0 ? strip.f0Id : strip.f1Id))?.name;
      setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', `edge ${strip.edge.name ?? strip.edge.id}: fillet radius ${strip.radius} mm reaches past adjacent edge on ${fName ?? 'face'}`, {
        diagnosticCode: 'RADIUS_EXCEEDS_FACE',
        entityIds: [strip.edge.name ?? strip.edge.id, ...(fName ? [fName] : [])],
        measured: strip.radius,
        limit: +adjLen.toFixed(6),
        unit: 'mm',
        location: V,
      });
    }
  }

  const curve: Curve = {
    kind: 'curve',
    id: gid(`end_${strip.edge.id}_${vertexId}`),
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [p0, mid, p1],
    weights: [1, baseArc.weight, 1],
  };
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
  const dU0 = sub(uPrevOut, scale(plane.n, dot(uPrevOut, plane.n)));
  const dU1 = sub(uCurrOut, scale(plane.n, dot(uCurrOut, plane.n)));
  const r = sub(pCurrR, pPrevL);
  const a00 = -dot(dU0, dU0), a01 = dot(dU0, dU1), a11 = -dot(dU1, dU1);
  // The symmetric system projects -alpha*dU0 + beta*dU1 = r onto dU0 and -dU1.
  const b0 = dot(r, dU0), b1 = -dot(r, dU1);
  const det = a00 * a11 - a01 * a01;
  let Q: Point;
  if (Math.abs(det) > 1e-12) {
    const alpha = (a11 * b0 - a01 * b1) / det;
    const beta = (-a01 * b0 + a00 * b1) / det;
    const qA = add(pPrevL, scale(dU0, -alpha));
    const qB = add(pCurrR, scale(dU1, -beta));
    Q = scale(add(qA, qB), 0.5);
  } else {
    Q = scale(add(pPrevL, pCurrR), 0.5);
  }
  const h = 0.55;
  const c0: Point = [...pPrevL];
  const c1: Point = add(pPrevL, scale(sub(Q, pPrevL), h));
  const c2: Point = add(pCurrR, scale(sub(Q, pCurrR), h));
  const c3: Point = [...pCurrR];
  const curve: Curve = {
    kind: 'curve',
    id: gid(id),
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [c0, c1, c2, c3],
    weights: [1, 1, 1, 1],
  };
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
    const uOut = isStart ? strip.u : scale(strip.u, -1);
    return { strip, isStart, uOut };
  });

  // Compute outward average normal across all faces adjacent to these strips at V.
  let sumN: Point = [0, 0, 0];
  const seenFaces = new Set<string>();
  for (const a of armDrafts) {
    for (const fid of [a.strip.f0Id, a.strip.f1Id]) {
      if (seenFaces.has(fid)) continue;
      seenFaces.add(fid);
      const n = a.strip.f0Id === fid ? a.strip.n0 : a.strip.n1;
      sumN = add(sumN, n);
    }
  }
  const sumLen = len(sumN);
  if (!(sumLen > 1e-6)) return null;
  const avgNormal = scale(sumN, 1 / sumLen);

  // Order cyclically around avgNormal using signed planar angles in avgNormal^perp.
  const ref0 = sub(armDrafts[0].uOut, scale(avgNormal, dot(armDrafts[0].uOut, avgNormal)));
  if (!(len(ref0) > 1e-8)) return null;
  const e1 = unit(ref0);
  const e2 = unit(cross(avgNormal, e1));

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
    const cosAlpha = Math.max(-0.999, Math.min(0.999, dot(aK.uOut, aNext.uOut)));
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
    const pPrevL = add(add(aK.strip.p0, scale(aK.strip.u, sK)), scale(aK.wCurr, aK.tCurr));
    const pCurrR = add(add(aNext.strip.p0, scale(aNext.strip.u, sNext)), scale(aNext.wPrev, aNext.tPrev));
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
  const axisC = sub(add(strip.p0, scale(strip.w0, strip.t0)), scale(strip.n0, sgn * strip.radius));

  let surf: Surface = {
    kind: 'surface',
    id: gid(id),
    degreeU: 1,
    degreeV: 2,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights,
  };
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
