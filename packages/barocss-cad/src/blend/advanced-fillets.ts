import { BrepError, checkBrep, type Brep, type BrepCheckReport, type BrepEdge, type BrepFace } from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { measureBrepEdgeContinuity, type BrepEdgeContinuityResult } from '../brep/edge-continuity.js';
import { auditSetbackCornerTopology, projectPointToSurface, SETBACK_G1_ANGULAR_BOUND_DEG, unitSurfaceNormal, type SetbackCornerAuditResult } from '../brep/setback-audit.js';
import { transformBrep } from '../brep/brep-transform.js';
import { brepFromPrismatic, prismaticFromProfile } from '../brep/prismatic-solid.js';
import { revolveProfile } from '../brep/revolve.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, addScaled, subScaled, dotSub, clamp, neg, len2, unitCross, midpoint3 } from '../core/vec3.js';
import type { Point, XY } from '../types.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';
import { computeChordWidthStations } from './blend-laws.js';
import { finishBrepEdges } from './edge-finish.js';
import { validateSetbackNumericOptions } from './setback-corner.js';
import { bodyScaleMM, validateEdgeNames, validateRadiiSchedule } from './edge-finish-diagnostics.js';
import type { FilletReport, RadiusAt } from './rolling-ball.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

export const CONIC_RHO_MIN = 0.05;
export const CONIC_RHO_MAX = 0.95;

export type ConicSectionKind = 'elliptic' | 'parabolic' | 'hyperbolic';

export interface FullRoundCrossSection {
  readonly parameter: number;
  readonly radiusMM: number;
  readonly center: Point;
  readonly contactA: Point;
  readonly contactCenter: Point;
  readonly contactB: Point;
  readonly widthMM: number;
}

export interface FullRoundFilletAnalysis {
  readonly feasible: boolean;
  readonly reason?: string;
  readonly sideFaceA: string;
  readonly centerFace: string;
  readonly sideFaceB: string;
  readonly edgeA?: string;
  readonly edgeB?: string;
  readonly isParallelSides: boolean;
  readonly isConstantRadius: boolean;
  readonly minRadiusMM: number;
  readonly maxRadiusMM: number;
  readonly sections: readonly FullRoundCrossSection[];
}

export interface FullRoundFilletOptions {
  readonly sideFaceA: string;
  readonly centerFace: string;
  readonly sideFaceB: string;
  readonly id?: string;
  readonly samples?: number;
  readonly continuityThresholdDeg?: number;
}

export interface FullRoundFilletResult {
  readonly brep: Brep;
  readonly analysis: FullRoundFilletAnalysis;
  readonly centerFaceConsumed: boolean;
  readonly strategy: 'constant-arc-cutter' | 'conical-arc-cutter';
  readonly checkReport: BrepCheckReport;
  readonly continuityReports: readonly BrepEdgeContinuityResult[];
  readonly worstContinuityAngleDeg: number;
}

export interface ChordWidthFilletOptions {
  readonly id?: string;
  readonly samplesPerEdge?: number;
  readonly clampToCurvature?: boolean;
  readonly curvatureSafetyFactor?: number;
  readonly conicRho?: number;
}

export interface ChordWidthFilletResult {
  readonly brep: Brep;
  readonly chordWidthMM: number;
  readonly minRadiusMM: number;
  readonly maxRadiusMM: number;
  readonly clamped: boolean;
  readonly stationCount: number;
  readonly conicRho?: number;
  readonly conicKind?: ConicSectionKind;
  readonly checkReport: BrepCheckReport;
  readonly continuityReports: readonly BrepEdgeContinuityResult[];
  readonly worstContinuityAngleDeg: number;
}

export interface ConicRhoFilletOptions {
  readonly id?: string;
  readonly radii?: readonly RadiusAt[];
}

export interface ConicRhoFilletResult {
  readonly brep: Brep;
  readonly radiusMM: number;
  readonly rho: number;
  readonly conicKind: ConicSectionKind;
  readonly checkReport: BrepCheckReport;
  readonly continuityReports: readonly BrepEdgeContinuityResult[];
  readonly worstContinuityAngleDeg: number;
}

export interface SetbackVertexBlendOptions {
  readonly id?: string;
  readonly edgeRadii?: Readonly<Record<string, number>>;
  readonly edgeSetbacks?: Readonly<Record<string, number>>;
  readonly setbackFactor?: number;
  readonly cornerBoundDeg?: number;
}

export interface SetbackVertexBlendResult {
  readonly brep: Brep;
  readonly radiusMM: number;
  readonly cornerAudit: SetbackCornerAuditResult;
  readonly filletReports: readonly FilletReport[];
  readonly checkReport: BrepCheckReport;
  readonly continuityReports: readonly BrepEdgeContinuityResult[];
  readonly worstContinuityAngleDeg: number;
}

function classifyConicRho(rho: number): ConicSectionKind {
  if (Math.abs(rho - 0.5) <= 1e-9) return 'parabolic';
  return rho < 0.5 ? 'elliptic' : 'hyperbolic';
}

function validateConicRho(rho: number): void {
  if (!Number.isFinite(rho) || rho < CONIC_RHO_MIN || rho > CONIC_RHO_MAX) {
    const diag: KernelDiagnostic = {
      diagnosticCode: 'INVALID_CONIC_RHO',
      ...(Number.isFinite(rho) ? { measured: rho } : {}),
      limit: CONIC_RHO_MAX,
      unit: 'ratio',
      recoveryHint: `Use a conic rho parameter in [${CONIC_RHO_MIN}, ${CONIC_RHO_MAX}] (0.5 = parabola, <0.5 = ellipse, >0.5 = hyperbola).`,
    };
    throw new BrepError(
      'INPUT',
      `PARAMETER: [INVALID_INPUT] conic rho must lie in [${CONIC_RHO_MIN}, ${CONIC_RHO_MAX}] (got ${rho})`,
      undefined,
      undefined,
      diag,
    );
  }
}

function findFaceByNameOrId(body: Brep, selector: string): BrepFace | undefined {
  return body.faces.find(f => f.name === selector || f.id === selector);
}

function buildEdgeFaceMap(body: Brep): Map<string, Set<string>> {
  const loopToFace = new Map<string, string>();
  for (const loop of body.loops) loopToFace.set(loop.id, loop.face);
  const map = new Map<string, Set<string>>();
  for (const co of body.coedges) {
    const fid = loopToFace.get(co.loop);
    if (!fid) continue;
    let set = map.get(co.edge);
    if (!set) {
      set = new Set<string>();
      map.set(co.edge, set);
    }
    set.add(fid);
  }
  return map;
}

function findSharedEdges(body: Brep, edgeFaces: ReadonlyMap<string, ReadonlySet<string>>, faceIdA: string, faceIdB: string): BrepEdge[] {
  const out: BrepEdge[] = [];
  for (const edge of body.edges) {
    const set = edgeFaces.get(edge.id);
    if (set && set.has(faceIdA) && set.has(faceIdB)) out.push(edge);
  }
  return out;
}

function edgeEndpoints(edge: BrepEdge): [Point, Point] {
  const [t0, t1] = curveDomain(edge.curve);
  return [evaluateCurve(edge.curve, t0), evaluateCurve(edge.curve, t1)];
}

function faceVertices(body: Brep, face: BrepFace): Point[] {
  const loopIds = new Set(face.loops);
  const edgeIds = new Set<string>();
  for (const co of body.coedges) {
    if (loopIds.has(co.loop)) edgeIds.add(co.edge);
  }
  const vertexById = indexFieldById(body.vertices, 'point');
  const seen = new Set<string>();
  const pts: Point[] = [];
  for (const e of body.edges) {
    if (!edgeIds.has(e.id)) continue;
    for (const vid of e.vertices) {
      if (seen.has(vid)) continue;
      seen.add(vid);
      const pt = vertexById.get(vid);
      if (pt) pts.push(pt);
    }
  }
  return pts;
}

function planeFaceReachAlong(body: Brep, face: BrepFace, origin: Point, intoDir: Point): number {
  const pts = faceVertices(body, face);
  let maxProj = 0;
  for (const p of pts) {
    const d = dotSub(p, origin, intoDir);
    if (d > maxProj) maxProj = d;
  }
  return maxProj;
}

function solve3Planes(
  n0: Point, d0: number,
  n1: Point, d1: number,
  n2: Point, d2: number,
): Point | null {
  const det = dot(n0, cross(n1, n2));
  if (Math.abs(det) < 1e-12) return null;
  const c0 = cross(n1, n2);
  const c1 = cross(n2, n0);
  const c2 = cross(n0, n1);
  return scale(addScaled(addScaled(scale(c0, d0), c1, d1), c2, d2), 1 / det);
}

function solve2DIncircle(
  uA: number,
  nAx: number,
  nAy: number,
  uB: number,
  nBx: number,
  nBy: number,
): { readonly cu: number; readonly cv: number; readonly r: number } | null {
  if (Math.abs(nAx) < 1e-9 || Math.abs(nBx) < 1e-9) return null;
  const kA = (nAy - 1) / nAx;
  const kB = (nBy - 1) / nBx;
  const denom = kA - kB;
  if (Math.abs(denom) < 1e-12) return null;
  const r = (uB - uA) / denom;
  if (!(Number.isFinite(r) && r > 1e-9)) return null;
  const cu = uA + r * kA;
  const cv = -r;
  return { cu, cv, r };
}

function measureEdgeContinuityDirect3D(
  edge: BrepEdge,
  face0: BrepFace,
  face1: BrepFace,
): BrepEdgeContinuityResult | null {
  if (face0.surface.kind !== 'surface' || face1.surface.kind !== 'surface') return null;
  const [t0, t1] = curveDomain(edge.curve);
  if (!(Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0)) return null;
  const count = 8;
  const samples: { readonly parameter: number; readonly angleDegrees: number }[] = [];
  let minDeg = Infinity;
  let maxDeg = 0;
  for (let i = 1; i <= count; i++) {
    const t = t0 + ((t1 - t0) * i) / (count + 1);
    const pt = evaluateCurve(edge.curve, t);
    const p0 = projectPointToSurface(face0.surface, pt);
    const p1 = projectPointToSurface(face1.surface, pt);
    const n0 = unitSurfaceNormal(face0.surface, face0.sense, p0.u, p0.v);
    const n1 = unitSurfaceNormal(face1.surface, face1.sense, p1.u, p1.v);
    if (!n0 || !n1) return null;
    const c = clamp(dot(n0, n1), -1, 1);
    const deg = (Math.acos(c) * 180) / Math.PI;
    if (deg < minDeg) minDeg = deg;
    if (deg > maxDeg) maxDeg = deg;
    samples.push({ parameter: t, angleDegrees: deg });
  }
  return {
    status: 'measured',
    edgeId: edge.id,
    ...(edge.name ? { edgeName: edge.name } : {}),
    faces: [
      { id: face0.id, ...(face0.name ? { name: face0.name } : {}) },
      { id: face1.id, ...(face1.name ? { name: face1.name } : {}) },
    ],
    sampleCount: samples.length,
    minimumAngleDegrees: minDeg,
    maximumAngleDegrees: maxDeg,
    samples,
  };
}

function measureBlendBoundaryContinuity(
  brep: Brep,
  featureId: string,
  targetSupportNames?: ReadonlySet<string>,
): { readonly reports: BrepEdgeContinuityResult[]; readonly worstAngleDeg: number } {
  const loopToFace = new Map<string, BrepFace>();
  const faceById = indexById(brep.faces);
  for (const loop of brep.loops) {
    const f = faceById.get(loop.face);
    if (f) loopToFace.set(loop.id, f);
  }
  const facesByEdge = new Map<string, BrepFace[]>();
  for (const co of brep.coedges) {
    const f = loopToFace.get(co.loop);
    if (!f) continue;
    let list = facesByEdge.get(co.edge);
    if (!list) {
      list = [];
      facesByEdge.set(co.edge, list);
    }
    if (!list.some(x => x.id === f.id)) list.push(f);
  }

  const reports: BrepEdgeContinuityResult[] = [];
  let worstAngleDeg = 0;
  const prefix = `${featureId}.`;
  for (const edge of brep.edges) {
    const incident = facesByEdge.get(edge.id) ?? [];
    if (incident.length !== 2) continue;
    const isBlend0 = !!incident[0].name?.startsWith(prefix);
    const isBlend1 = !!incident[1].name?.startsWith(prefix);
    if (!isBlend0 && !isBlend1) continue;
    if (targetSupportNames && targetSupportNames.size > 0) {
      const other = isBlend0 ? incident[1] : incident[0];
      const matchesSupport = (other.name && targetSupportNames.has(other.name)) || targetSupportNames.has(other.id);
      if (!matchesSupport) continue;
    }
    let res = measureBrepEdgeContinuity(brep, edge.id);
    if (res.status === 'unsupported' && res.reason === 'missing-pcurve') {
      const fallback = measureEdgeContinuityDirect3D(edge, incident[0], incident[1]);
      if (fallback) res = fallback;
    }
    reports.push(res);
    if (res.status === 'measured') {
      const isTangentSeam = targetSupportNames ? true : res.minimumAngleDegrees < 45;
      if (isTangentSeam && res.maximumAngleDegrees > worstAngleDeg) {
        worstAngleDeg = res.maximumAngleDegrees;
      }
    }
  }
  return { reports, worstAngleDeg };
}

interface ResolvedConeGeometry {
  readonly apex: Point;
  readonly axis: Point;
  readonly sinAlpha: number;
  readonly cosAlpha: number;
  readonly tanAlpha: number;
}

interface ResolvedPlanarFullRound {
  readonly faceA: BrepFace;
  readonly faceC: BrepFace;
  readonly faceB: BrepFace;
  readonly edgeA: BrepEdge;
  readonly edgeB: BrepEdge;
  readonly planeA: Extract<FaceGeometry, { kind: 'plane' }>;
  readonly planeC: Extract<FaceGeometry, { kind: 'plane' }>;
  readonly planeB: Extract<FaceGeometry, { kind: 'plane' }>;
  readonly pA0: Point;
  readonly pA1: Point;
  readonly pB0: Point;
  readonly pB1: Point;
  readonly spineAxis: Point;
  readonly uAxis: Point;
  readonly vAxis: Point;
  readonly scaleMM: number;
  readonly cone?: ResolvedConeGeometry;
  readonly analysis: FullRoundFilletAnalysis;
}

function failFullRoundAnalysis(
  sideFaceA: string,
  centerFace: string,
  sideFaceB: string,
  reason: string,
  partial?: Partial<FullRoundFilletAnalysis>,
): { readonly analysis: FullRoundFilletAnalysis } {
  return {
    analysis: {
      feasible: false,
      reason,
      sideFaceA,
      centerFace,
      sideFaceB,
      isParallelSides: false,
      isConstantRadius: false,
      minRadiusMM: 0,
      maxRadiusMM: 0,
      sections: [],
      ...partial,
    },
  };
}

function resolvePlanarFullRound(
  body: Brep,
  options: FullRoundFilletOptions,
): { readonly resolved?: ResolvedPlanarFullRound; readonly analysis: FullRoundFilletAnalysis } {
  const { sideFaceA, centerFace, sideFaceB } = options;
  const samples = Math.max(3, Math.floor(options.samples ?? 7));

  if (sideFaceA === centerFace || sideFaceB === centerFace || sideFaceA === sideFaceB) {
    return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, 'sideFaceA, centerFace, and sideFaceB must be three distinct faces.');
  }
  const faceA = findFaceByNameOrId(body, sideFaceA);
  const faceC = findFaceByNameOrId(body, centerFace);
  const faceB = findFaceByNameOrId(body, sideFaceB);
  if (!faceA) return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, `Face '${sideFaceA}' was not found on the body.`);
  if (!faceC) return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, `Face '${centerFace}' was not found on the body.`);
  if (!faceB) return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, `Face '${sideFaceB}' was not found on the body.`);

  const edgeFaces = buildEdgeFaceMap(body);
  const sharedA = findSharedEdges(body, edgeFaces, faceC.id, faceA.id);
  const sharedB = findSharedEdges(body, edgeFaces, faceC.id, faceB.id);
  if (sharedA.length === 0) {
    return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, `centerFace '${centerFace}' does not share an edge with sideFaceA '${sideFaceA}'.`);
  }
  if (sharedB.length === 0) {
    return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, `centerFace '${centerFace}' does not share an edge with sideFaceB '${sideFaceB}'.`);
  }
  const edgeA = sharedA[0];
  const edgeB = sharedB[0];

  const scaleMM = bodyScaleMM(body);
  const geoA = faceGeometry(faceA, scaleMM);
  const geoC = faceGeometry(faceC, scaleMM);
  const geoB = faceGeometry(faceB, scaleMM);
  if (geoA.kind !== 'plane' || geoC.kind !== 'plane' || geoB.kind !== 'plane') {
    return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, 'Full-round 3-face fillet currently requires planar side and center faces.', {
      edgeA: edgeA.name ?? edgeA.id,
      edgeB: edgeB.name ?? edgeB.id,
    });
  }

  const [rawA0, rawA1] = edgeEndpoints(edgeA);
  const [rawB0, rawB1] = edgeEndpoints(edgeB);
  const dA = sub(rawA1, rawA0);
  const dB = sub(rawB1, rawB0);
  if (len(dA) <= 1e-9 * scaleMM || len(dB) <= 1e-9 * scaleMM) {
    return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, 'Boundary edges of centerFace are degenerate.', {
      edgeA: edgeA.name ?? edgeA.id,
      edgeB: edgeB.name ?? edgeB.id,
    });
  }
  const uDA = unit(dA);
  const uDB = unit(dB);
  const flipB = dot(uDA, uDB) < 0;
  const pA0 = rawA0;
  const pA1 = rawA1;
  const pB0 = flipB ? rawB1 : rawB0;
  const pB1 = flipB ? rawB0 : rawB1;
  const dirBAligned = flipB ? neg(uDB) : uDB;

  const vAxis = unit(geoC.n);
  const spineSum = add(uDA, dirBAligned);
  const spineRaw = len(spineSum) > 1e-9 ? unit(spineSum) : uDA;
  const spineProj = subScaled(spineRaw, vAxis, dot(spineRaw, vAxis));
  if (len(spineProj) <= 1e-9) {
    return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, 'Could not determine a valid spine direction along centerFace.', {
      edgeA: edgeA.name ?? edgeA.id,
      edgeB: edgeB.name ?? edgeB.id,
    });
  }
  const spineAxis = unit(spineProj);
  let uAxis = unitCross(vAxis, spineAxis);

  const midA = midpoint3(pA0, pA1);
  const midB = midpoint3(pB0, pB1);
  if (dotSub(midB, midA, uAxis) < 0) {
    uAxis = neg(uAxis);
  }
  const spineRightHanded = unitCross(uAxis, vAxis);

  const nA2Raw: XY = [dot(geoA.n, uAxis), dot(geoA.n, vAxis)];
  const nB2Raw: XY = [dot(geoB.n, uAxis), dot(geoB.n, vAxis)];
  const nA2Len = len2(nA2Raw);
  const nB2Len = len2(nB2Raw);
  if (nA2Len <= 1e-6 || nB2Len <= 1e-6) {
    return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, 'Side faces are parallel to centerFace; cannot form a full-round fillet.', {
      edgeA: edgeA.name ?? edgeA.id,
      edgeB: edgeB.name ?? edgeB.id,
    });
  }
  if (nA2Raw[0] >= -1e-6 || nB2Raw[0] <= 1e-6) {
    return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, 'Full-round 3-face fillet requires convex corners between centerFace and both side faces.', {
      edgeA: edgeA.name ?? edgeA.id,
      edgeB: edgeB.name ?? edgeB.id,
    });
  }

  const nA2: XY = [nA2Raw[0] / nA2Len, nA2Raw[1] / nA2Len];
  const nB2: XY = [nB2Raw[0] / nB2Len, nB2Raw[1] / nB2Len];
  const isParallelSides = len(cross(geoA.n, geoB.n)) < 1e-6 && dot(geoA.n, geoB.n) < -1 + 1e-6;

  // When the 3 planes meet at a finite 3D apex (non-parallel tapered rib), solve the exact 3D
  // 3-plane angle-bisector cone directly (dot(n_k, axis) = -sinAlpha for all 3 planes) instead of
  // projecting & re-normalizing nA/nB into a 2D cross-section plane.
  let cone: ResolvedConeGeometry | undefined;
  const det3 = dot(geoA.n, cross(geoC.n, geoB.n));
  if (Math.abs(det3) >= 1e-9) {
    const apex = solve3Planes(
      geoA.n, dot(geoA.n, geoA.o),
      geoC.n, dot(geoC.n, geoC.o),
      geoB.n, dot(geoB.n, geoB.o),
    );
    const bisector = solve3Planes(geoA.n, -1, geoC.n, -1, geoB.n, -1);
    if (apex && bisector) {
      const bLen = len(bisector);
      if (bLen > 1 + 1e-7 && Number.isFinite(bLen)) {
        const axis = scale(bisector, 1 / bLen);
        const sinAlpha = 1 / bLen;
        const cosAlpha = Math.sqrt(Math.max(0, 1 - sinAlpha * sinAlpha));
        if (sinAlpha > 1e-5 && cosAlpha > 1e-5) {
          cone = {
            apex,
            axis,
            sinAlpha,
            cosAlpha,
            tanAlpha: sinAlpha / cosAlpha,
          };
        }
      }
    }
  }

  const intoA = unit(subScaled(neg(vAxis), geoA.n, dot(neg(vAxis), geoA.n)));
  const intoB = unit(subScaled(neg(vAxis), geoB.n, dot(neg(vAxis), geoB.n)));
  const reachA = planeFaceReachAlong(body, faceA, midA, intoA);
  const reachB = planeFaceReachAlong(body, faceB, midB, intoB);

  const sections: FullRoundCrossSection[] = [];
  let minRadiusMM = Infinity;
  let maxRadiusMM = 0;

  // Tangent ray on centerFace for exact 3D cone stations: contact_C(h) = apex + h * rayC
  const rayC = cone ? addScaled(cone.axis, geoC.n, cone.sinAlpha) : null;

  for (let i = 0; i < samples; i++) {
    const s = samples === 1 ? 0.5 : i / (samples - 1);
    const pA = addScaled(scale(pA0, 1 - s), pA1, s);
    const pB = addScaled(scale(pB0, 1 - s), pB1, s);
    const originS = midpoint3(pA, pB);
    const uA = dotSub(pA, originS, uAxis);
    const uB = dotSub(pB, originS, uAxis);
    const widthMM = uB - uA;
    if (!(widthMM > 1e-6 * scaleMM)) {
      return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, `Center face collapses to zero width at station s=${s.toFixed(3)}.`, {
        edgeA: edgeA.name ?? edgeA.id,
        edgeB: edgeB.name ?? edgeB.id,
      });
    }

    let r: number;
    let center: Point;
    let contactCenter: Point;
    let contactA: Point;
    let contactB: Point;

    if (cone && rayC) {
      const h = dotSub(originS, cone.apex, rayC) / (cone.cosAlpha * cone.cosAlpha);
      if (!(Number.isFinite(h) && h > 1e-6 * scaleMM)) {
        return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, `No valid 3D tangent cone station exists at s=${s.toFixed(3)}.`, {
          edgeA: edgeA.name ?? edgeA.id,
          edgeB: edgeB.name ?? edgeB.id,
        });
      }
      r = h * cone.sinAlpha;
      center = addScaled(cone.apex, cone.axis, h);
      contactCenter = addScaled(center, geoC.n, r);
      contactA = addScaled(center, geoA.n, r);
      contactB = addScaled(center, geoB.n, r);
    } else {
      const solved = solve2DIncircle(uA, nA2[0], nA2[1], uB, nB2[0], nB2[1]);
      if (!solved) {
        return failFullRoundAnalysis(sideFaceA, centerFace, sideFaceB, `No valid tangent incircle exists at station s=${s.toFixed(3)}.`, {
          edgeA: edgeA.name ?? edgeA.id,
          edgeB: edgeB.name ?? edgeB.id,
        });
      }
      const { cu, cv, r: r2d } = solved;
      r = r2d;
      center = add(originS, addScaled(scale(uAxis, cu), vAxis, cv));
      contactCenter = addScaled(originS, uAxis, cu);
      contactA = add(center, addScaled(scale(uAxis, r * nA2[0]), vAxis, r * nA2[1]));
      contactB = add(center, addScaled(scale(uAxis, r * nB2[0]), vAxis, r * nB2[1]));
    }

    const needA = dotSub(contactA, pA, intoA);
    const needB = dotSub(contactB, pB, intoB);
    if (needA > reachA + 1e-5 * scaleMM || needB > reachB + 1e-5 * scaleMM) {
      return failFullRoundAnalysis(
        sideFaceA,
        centerFace,
        sideFaceB,
        `Full-round radius ${r.toFixed(4)} mm exceeds side face height (sideFaceA reach=${reachA.toFixed(4)} mm, need=${needA.toFixed(4)} mm; sideFaceB reach=${reachB.toFixed(4)} mm, need=${needB.toFixed(4)} mm).`,
        {
          edgeA: edgeA.name ?? edgeA.id,
          edgeB: edgeB.name ?? edgeB.id,
          isParallelSides,
          minRadiusMM: r,
          maxRadiusMM: r,
        },
      );
    }

    if (r < minRadiusMM) minRadiusMM = r;
    if (r > maxRadiusMM) maxRadiusMM = r;
    sections.push({
      parameter: s,
      radiusMM: r,
      center,
      contactA,
      contactCenter,
      contactB,
      widthMM,
    });
  }

  const isConstantRadius = !cone && Math.abs(maxRadiusMM - minRadiusMM) <= 1e-5 * Math.max(1, maxRadiusMM);
  const analysis: FullRoundFilletAnalysis = {
    feasible: true,
    sideFaceA: faceA.name ?? faceA.id,
    centerFace: faceC.name ?? faceC.id,
    sideFaceB: faceB.name ?? faceB.id,
    edgeA: edgeA.name ?? edgeA.id,
    edgeB: edgeB.name ?? edgeB.id,
    isParallelSides,
    isConstantRadius,
    minRadiusMM,
    maxRadiusMM,
    sections,
  };

  return {
    resolved: {
      faceA,
      faceC,
      faceB,
      edgeA,
      edgeB,
      planeA: geoA,
      planeC: geoC,
      planeB: geoB,
      pA0,
      pA1,
      pB0,
      pB1,
      spineAxis: spineRightHanded,
      uAxis,
      vAxis,
      scaleMM,
      ...(cone ? { cone } : {}),
      analysis,
    },
    analysis,
  };
}

function projectPointTo2D(pt: Point, origin: Point, uAxis: Point, vAxis: Point): XY {
  const d = sub(pt, origin);
  return [dot(d, uAxis), dot(d, vAxis)];
}

function buildConstantFullRoundCutter(resolved: ResolvedPlanarFullRound, id: string): Brep {
  const { pA0, pA1, pB0, pB1, planeA, planeB, uAxis, vAxis, spineAxis, analysis } = resolved;
  const midSection = analysis.sections[Math.floor(analysis.sections.length / 2)];
  const origin = midSection.contactCenter;
  const r = midSection.radiusMM;
  const growth = Math.max(0.5 * r, 0.25);

  const nA2Raw: XY = [dot(planeA.n, uAxis), dot(planeA.n, vAxis)];
  const nB2Raw: XY = [dot(planeB.n, uAxis), dot(planeB.n, vAxis)];
  const nA2Len = len2(nA2Raw);
  const nB2Len = len2(nB2Raw);
  const nA2: XY = [nA2Raw[0] / nA2Len, nA2Raw[1] / nA2Len];
  const nB2: XY = [nB2Raw[0] / nB2Len, nB2Raw[1] / nB2Len];

  const c2 = projectPointTo2D(midSection.center, origin, uAxis, vAxis);
  const tA = projectPointTo2D(midSection.contactA, origin, uAxis, vAxis);
  const tB = projectPointTo2D(midSection.contactB, origin, uAxis, vAxis);
  const qA = projectPointTo2D(midpoint3(pA0, pA1), origin, uAxis, vAxis);
  const qB = projectPointTo2D(midpoint3(pB0, pB1), origin, uAxis, vAxis);

  const outA: XY = [tA[0] + growth * nA2[0], tA[1] + growth * nA2[1]];
  const outB: XY = [tB[0] + growth * nB2[0], tB[1] + growth * nB2[1]];
  const topY = Math.max(0, tA[1], tB[1]) + growth;
  const topA: XY = [Math.min(qA[0], outA[0]) - growth, topY];
  const topB: XY = [Math.max(qB[0], outB[0]) + growth, topY];

  const profile: ProfileSegmentInput[] = [
    { kind: 'arc', start: tA, center: c2, direction: 'cw' },
    { kind: 'line', start: tB },
    { kind: 'line', start: outB },
    { kind: 'line', start: topB },
    { kind: 'line', start: topA },
    { kind: 'line', start: outA },
  ];

  const pts = [pA0, pA1, pB0, pB1];
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const p of pts) {
    const z = dotSub(p, origin, spineAxis);
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  const ext = Math.max(2 * r, 2 * growth);
  const z0 = zMin - ext;
  const z1 = zMax + ext;

  const prism = brepFromPrismatic(
    prismaticFromProfile({
      outer: profile,
      from: z0,
      height: z1 - z0,
      tag: `${id}_fr`,
      sideTags: { outer: ['f', 't1', 't2', 't3', 't4', 't5'] },
    }),
    { id: `${id}_fr` },
  );
  const placed = transformBrep(prism, {
    matrix: [
      uAxis[0], vAxis[0], spineAxis[0],
      uAxis[1], vAxis[1], spineAxis[1],
      uAxis[2], vAxis[2], spineAxis[2],
    ],
    offset: [origin[0], origin[1], origin[2]],
  });
  return {
    ...placed,
    faces: placed.faces.map(f => ({
      ...f,
      name: f.name?.includes('.side[f]') ? `${id}.face` : `${id}.tool`,
    })),
  };
}

function buildConicalFullRoundCutter(resolved: ResolvedPlanarFullRound, id: string): Brep | null {
  const { planeA, planeC, planeB, pA0, pA1, pB0, pB1, analysis, scaleMM, cone } = resolved;
  if (!cone) return null;

  const { apex, axis, sinAlpha, cosAlpha, tanAlpha } = cone;
  const s0 = analysis.sections[0];
  const s1 = analysis.sections[analysis.sections.length - 1];
  const far = s1.radiusMM >= s0.radiusMM ? s1 : s0;
  const near = s1.radiusMM >= s0.radiusMM ? s0 : s1;

  // Axial extent along cone axis must cover all corner & tangency points strictly without sliver clipping
  const extentPts: Point[] = [
    pA0, pA1, pB0, pB1,
    near.contactA, near.contactCenter, near.contactB,
    far.contactA, far.contactCenter, far.contactB,
  ];
  let hMin = Infinity;
  let hMax = -Infinity;
  for (const p of extentPts) {
    const h = dotSub(p, apex, axis);
    if (h < hMin) hMin = h;
    if (h > hMax) hMax = h;
  }
  if (!(hMin > 1e-6 * scaleMM && hMax > hMin)) return null;

  const margin = Math.max(0.5 * far.radiusMM, 0.5);
  // Guarantee 0 < hStart < hCapStart < hMin <= hMax < hCapEnd < hEnd so the wedge strictly covers
  // [hMin, hMax] even when hMin is close to the apex, and the cone strictly extends past the wedge.
  const lowPad = Math.min(0.4 * hMin, margin);
  const hCapStart = Math.max(2e-4 * scaleMM, hMin - 0.5 * lowPad);
  const hStart = Math.max(1e-4 * scaleMM, hCapStart - 0.4 * lowPad);
  const hCapEnd = hMax + 0.5 * margin;
  const hEnd = hMax + margin;
  const rStart = hStart * tanAlpha;
  const rEnd = hEnd * tanAlpha;

  // Unit radial vectors in the cone cross-section plane (perp to axis) toward the 3 tangent seams:
  // r_k = (n_k + sinAlpha * axis) / cosAlpha.
  const rA = scale(addScaled(planeA.n, axis, sinAlpha), 1 / cosAlpha);
  const rC = scale(addScaled(planeC.n, axis, sinAlpha), 1 / cosAlpha);
  const rB = scale(addScaled(planeB.n, axis, sinAlpha), 1 / cosAlpha);

  // Right-handed cone cross-section frame (uCap, vCap, axis) with vCap = rC pointing toward centerFace
  const vCap = unit(rC);
  const uCap = unitCross(vCap, axis);

  // Place the revolveProfile seam at -vCap (opposite centerFace) so the fillet cone face is seam-free!
  const e1 = neg(vCap);
  const e3 = cross(e1, axis);

  const rawCone = revolveProfile({
    id: `${id}_cone`,
    profile: [
      { kind: 'line', start: [0, hStart] },
      { kind: 'line', start: [rStart, hStart] },
      { kind: 'line', start: [rEnd, hEnd] },
      { kind: 'line', start: [0, hEnd] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
    sideTags: ['b0', 'f', 't1', 'ax'],
  });
  const conePlaced = transformBrep(rawCone, {
    matrix: [
      e1[0], axis[0], e3[0],
      e1[1], axis[1], e3[1],
      e1[2], axis[2], e3[2],
    ],
    offset: [apex[0], apex[1], apex[2]],
  });
  const coneNamed: Brep = {
    ...conePlaced,
    faces: conePlaced.faces.map(f => ({
      ...f,
      name: f.name?.includes('.side[f]') ? `${id}.face` : `${id}.tool`,
    })),
  };

  // Build an exact tangent-bounded angular wedge prism in (uCap, vCap, axis) spanning CCW from
  // the right tangent meridian to the left tangent meridian through vCap (angle pi/2).
  // Because its side planes pass through (apex, axis, rA) and (apex, axis, rB) — perpendicular to
  // planeA and planeB along the tangent seams — it NEVER undercuts side walls below the tangent
  // seams, even for outward-drafted tapered ribs where arc > 180° (v < 0).
  let maxRadial = Math.max(rEnd, far.radiusMM);
  for (const p of extentPts) {
    const d = sub(p, apex);
    const u = dot(d, uCap);
    const v = dot(d, vCap);
    const r = Math.hypot(u, v);
    if (r > maxRadial) maxRadial = r;
  }
  const rOuter = maxRadial + Math.max(2 * far.radiusMM, 4 * margin);

  const angleOf = (dir: Point): number => Math.atan2(dot(dir, vCap), dot(dir, uCap));
  // Normalize angles into (-pi/2, 3*pi/2] so vCap sits at +pi/2 in the middle of the interval
  const normAngle = (a: number): number => {
    let x = a;
    while (x <= -Math.PI / 2) x += 2 * Math.PI;
    while (x > 1.5 * Math.PI) x -= 2 * Math.PI;
    return x;
  };
  const angA = normAngle(angleOf(rA));
  const angB = normAngle(angleOf(rB));
  const angStart = Math.min(angA, angB);
  const angEnd = Math.max(angA, angB);
  const sweep = angEnd - angStart;
  if (!(angStart < Math.PI / 2 && angEnd > Math.PI / 2 && sweep > 1e-4 && sweep < 2 * Math.PI - 1e-3)) return null;

  // Build clean CCW wedge polygon: origin (omitted if sweep ≈ pi to avoid collinear vertices),
  // ray at angStart to rPoly, polygonal outer cap whose chords stay >= rOuter, ray back at angEnd.
  const outerSteps = Math.max(2, Math.ceil(sweep / (Math.PI / 3)));
  const rPoly = rOuter / Math.cos(sweep / (2 * outerSteps));
  const wedgeLoop: ProfileSegmentInput[] = [];
  if (Math.abs(sweep - Math.PI) > 1e-4) {
    wedgeLoop.push({ kind: 'line', start: [0, 0] });
  }
  for (let k = 0; k <= outerSteps; k++) {
    const theta = angStart + (sweep * k) / outerSteps;
    wedgeLoop.push({ kind: 'line', start: [rPoly * Math.cos(theta), rPoly * Math.sin(theta)] });
  }

  const capPrism = brepFromPrismatic(
    prismaticFromProfile({
      outer: wedgeLoop,
      from: hCapStart,
      height: hCapEnd - hCapStart,
      tag: `${id}_cap`,
    }),
    { id: `${id}_cap` },
  );
  const capWedge = transformBrep(capPrism, {
    matrix: [
      uCap[0], vCap[0], axis[0],
      uCap[1], vCap[1], axis[1],
      uCap[2], vCap[2], axis[2],
    ],
    offset: [apex[0], apex[1], apex[2]],
  });

  return booleanAnalytic(capWedge, coneNamed, 'difference', { id: `${id}_cutter` });
}

/**
 * Analyze whether three adjacent faces (`sideFaceA`, `centerFace`, `sideFaceB`) admit an exact
 * full-round (3-face) fillet that consumes `centerFace` and is G1-tangent to all three faces.
 */
export function analyzeFullRoundFillet(body: Brep, options: FullRoundFilletOptions): FullRoundFilletAnalysis {
  return resolvePlanarFullRound(body, options).analysis;
}

/**
 * Construct an exact full-round (3-face) fillet between `sideFaceA`, `centerFace`, and `sideFaceB`,
 * completely consuming `centerFace` with a single smooth blend surface tangent to all three faces.
 */
export function fullRoundFillet(body: Brep, options: FullRoundFilletOptions): FullRoundFilletResult {
  if (
    options.continuityThresholdDeg !== undefined &&
    (!Number.isFinite(options.continuityThresholdDeg) || options.continuityThresholdDeg < 0)
  ) {
    throw new BrepError(
      'INPUT',
      `PARAMETER: continuityThresholdDeg must be finite and >= 0 (got ${options.continuityThresholdDeg})`,
    );
  }
  const id = options.id ?? 'full_round';
  const { resolved, analysis } = resolvePlanarFullRound(body, options);
  if (!resolved || !analysis.feasible) {
    const diag: KernelDiagnostic = {
      diagnosticCode: 'FULL_ROUND_UNSUPPORTED',
      entityIds: [options.sideFaceA, options.centerFace, options.sideFaceB],
      recoveryHint: analysis.reason ?? 'Select three adjacent planar faces where centerFace bridges sideFaceA and sideFaceB.',
    };
    throw new BrepError(
      'GEOMETRY',
      `FULL_ROUND_UNSUPPORTED: ${analysis.reason ?? 'cannot construct full-round fillet'}`,
      undefined,
      undefined,
      diag,
    );
  }

  let cutter: Brep;
  let strategy: 'constant-arc-cutter' | 'conical-arc-cutter';
  if (analysis.isConstantRadius) {
    cutter = buildConstantFullRoundCutter(resolved, id);
    strategy = 'constant-arc-cutter';
  } else {
    const conical = buildConicalFullRoundCutter(resolved, id);
    if (!conical) {
      const diag: KernelDiagnostic = {
        diagnosticCode: 'FULL_ROUND_UNSUPPORTED',
        entityIds: [options.sideFaceA, options.centerFace, options.sideFaceB],
        recoveryHint: 'Tapered full-round requires three planes intersecting at a finite apex.',
      };
      throw new BrepError(
        'GEOMETRY',
        'FULL_ROUND_UNSUPPORTED: could not construct conical full-round cutter for non-parallel side faces.',
        undefined,
        undefined,
        diag,
      );
    }
    cutter = conical;
    strategy = 'conical-arc-cutter';
  }

  const rawResult = booleanAnalytic(body, cutter, 'difference', { id });
  const brep = attachOperationLineage(rawResult, [body], id, 'fillet', {
    generatedSourceEdges: [analysis.edgeA ?? '', analysis.edgeB ?? ''].filter(Boolean),
  });
  const checkReport = checkBrep(brep, { strict: true });
  if (!checkReport.valid) {
    throw new BrepError(
      'GEOMETRY',
      `FULL_ROUND_INVALID_BREP: full-round fillet failed strict B-Rep validation (${checkReport.issues.join('; ')})`,
    );
  }

  const centerFaceConsumed = !brep.faces.some(
    f => (resolved.faceC.name !== undefined && f.name === resolved.faceC.name) || f.id === resolved.faceC.id,
  );
  const supportNames = new Set([resolved.faceA.name ?? resolved.faceA.id, resolved.faceB.name ?? resolved.faceB.id]);
  const { reports: continuityReports, worstAngleDeg } = measureBlendBoundaryContinuity(brep, id, supportNames);

  if (options.continuityThresholdDeg !== undefined && worstAngleDeg > options.continuityThresholdDeg) {
    const diag: KernelDiagnostic = {
      diagnosticCode: 'FULL_ROUND_CONTINUITY_EXCEEDED',
      entityIds: [options.sideFaceA, options.centerFace, options.sideFaceB],
      measured: worstAngleDeg,
      limit: options.continuityThresholdDeg,
      unit: 'deg',
      recoveryHint: `Measured worst G1 boundary angle ${worstAngleDeg.toFixed(4)}° exceeds continuityThresholdDeg=${options.continuityThresholdDeg}°.`,
    };
    throw new BrepError(
      'GEOMETRY',
      `FULL_ROUND_CONTINUITY_EXCEEDED: worst G1 boundary angle ${worstAngleDeg.toFixed(4)}° exceeds threshold ${options.continuityThresholdDeg}°`,
      undefined,
      undefined,
      diag,
    );
  }

  return {
    brep,
    analysis,
    centerFaceConsumed,
    strategy,
    checkReport,
    continuityReports,
    worstContinuityAngleDeg: worstAngleDeg,
  };
}

/**
 * Fillet edges with a constant chord width (width between tangent contact lines) across varying
 * dihedral angles, optionally using a conic-rho (`ρ ∈ [0.05, 0.95]`) cross-section profile.
 */
export function filletEdgesChordWidth(
  body: Brep,
  edgeNames: readonly string[],
  chordWidthMM: number,
  options: ChordWidthFilletOptions = {},
): ChordWidthFilletResult {
  if (!Number.isFinite(chordWidthMM) || chordWidthMM <= 0) {
    throw new BrepError('INPUT', `PARAMETER: chordWidthMM must be finite and positive (got ${chordWidthMM})`);
  }
  if (!Array.isArray(edgeNames) || !edgeNames.length) {
    throw new BrepError('INPUT', 'SELECTION: at least one edge name is required for chord-width fillet');
  }
  validateEdgeNames(edgeNames);
  if (options.conicRho !== undefined) validateConicRho(options.conicRho);

  const id = options.id ?? 'chord_fillet';
  const stationResult = computeChordWidthStations(body, edgeNames, chordWidthMM, {
    samplesPerEdge: options.samplesPerEdge,
    clampToCurvature: options.clampToCurvature,
    curvatureSafetyFactor: options.curvatureSafetyFactor,
  });

  const shape = options.conicRho !== undefined ? { kind: 'conic' as const, rho: options.conicRho } : undefined;
  const brep = finishBrepEdges(body, edgeNames, stationResult.maxRadiusMM, 'fillet', id, {
    radii: stationResult.stations,
    ...(shape ? { shape } : {}),
  });
  const checkReport = checkBrep(brep, { strict: true });
  const { reports: continuityReports, worstAngleDeg } = measureBlendBoundaryContinuity(brep, id);

  return {
    brep,
    chordWidthMM,
    minRadiusMM: stationResult.minRadiusMM,
    maxRadiusMM: stationResult.maxRadiusMM,
    clamped: stationResult.clamped,
    stationCount: stationResult.stations.length,
    ...(options.conicRho !== undefined
      ? { conicRho: options.conicRho, conicKind: classifyConicRho(options.conicRho) }
      : {}),
    checkReport,
    continuityReports,
    worstContinuityAngleDeg: worstAngleDeg,
  };
}

/**
 * Fillet edges with a rational quadratic conic cross-section parameterized by `rho ∈ [0.05, 0.95]`
 * (elliptic `< 0.5`, parabolic `= 0.5`, hyperbolic `> 0.5`).
 */
export function filletEdgesConicRho(
  body: Brep,
  edgeNames: readonly string[],
  radiusMM: number,
  rho: number,
  options: ConicRhoFilletOptions = {},
): ConicRhoFilletResult {
  if (!Number.isFinite(radiusMM) || radiusMM <= 0) {
    throw new BrepError('INPUT', `PARAMETER: radiusMM must be finite and positive (got ${radiusMM})`);
  }
  if (!Array.isArray(edgeNames) || !edgeNames.length) {
    throw new BrepError('INPUT', 'SELECTION: at least one edge name is required for conic-rho fillet');
  }
  validateEdgeNames(edgeNames);
  validateConicRho(rho);
  if (options.radii !== undefined) validateRadiiSchedule(options.radii);

  const id = options.id ?? 'conic_fillet';
  const brep = finishBrepEdges(body, edgeNames, radiusMM, 'fillet', id, {
    shape: { kind: 'conic', rho },
    ...(options.radii ? { radii: options.radii } : {}),
  });
  const checkReport = checkBrep(brep, { strict: true });
  const { reports: continuityReports, worstAngleDeg } = measureBlendBoundaryContinuity(brep, id);

  return {
    brep,
    radiusMM,
    rho,
    conicKind: classifyConicRho(rho),
    checkReport,
    continuityReports,
    worstContinuityAngleDeg: worstAngleDeg,
  };
}

/**
 * Fillet multi-edge vertices using explicit setback distances and/or unequal per-edge radii,
 * auditing G1 corner patch continuity and strict B-Rep manifold validity.
 */
export function filletSetbackVertexBlend(
  body: Brep,
  edgeNames: readonly string[],
  radiusMM: number,
  options: SetbackVertexBlendOptions = {},
): SetbackVertexBlendResult {
  if (!Number.isFinite(radiusMM) || radiusMM <= 0) {
    throw new BrepError(
      'INPUT',
      `PARAMETER: [INVALID_INPUT] radiusMM must be finite and positive (got ${radiusMM})`,
      undefined,
      undefined,
      {
        diagnosticCode: 'INVALID_INPUT',
        ...(Number.isFinite(radiusMM) ? { measured: radiusMM } : {}),
        unit: 'mm',
      },
    );
  }
  if (!Array.isArray(edgeNames) || edgeNames.length < 3) {
    throw new BrepError(
      'INPUT',
      `SELECTION: [INVALID_INPUT] setback vertex blend requires at least 3 edges meeting at a vertex (got ${Array.isArray(edgeNames) ? edgeNames.length : String(edgeNames)})`,
      undefined,
      undefined,
      {
        diagnosticCode: 'INVALID_INPUT',
        ...(Array.isArray(edgeNames) ? { measured: edgeNames.length } : {}),
        limit: 3,
        unit: 'count',
      },
    );
  }
  validateEdgeNames(edgeNames);
  validateSetbackNumericOptions({
    ...(options.edgeSetbacks !== undefined ? { edgeSetbacks: options.edgeSetbacks } : {}),
    ...(options.setbackFactor !== undefined ? { setbackFactor: options.setbackFactor } : {}),
    ...(options.cornerBoundDeg !== undefined ? { cornerBoundDeg: options.cornerBoundDeg } : {}),
  });

  const baseId = options.id ?? 'setback_blend';
  // Auto-disambiguate default/colliding id prefix against existing face/edge names on chained calls (#4334).
  const existingNames = new Set<string>();
  for (const f of body.faces) {
    existingNames.add(f.id);
    if (f.name) existingNames.add(f.name);
  }
  for (const e of body.edges) {
    existingNames.add(e.id);
    if (e.name) existingNames.add(e.name);
  }
  const hasPrefixCollision = (cand: string): boolean => {
    const pDot = `${cand}.`;
    const pUnder = `${cand}_`;
    for (const nm of existingNames) {
      if (nm === cand || nm.startsWith(pDot) || nm.startsWith(pUnder)) return true;
    }
    return false;
  };
  let id = baseId;
  if (hasPrefixCollision(id)) {
    let suffix = 2;
    while (hasPrefixCollision(`${baseId}_${suffix}`)) suffix++;
    id = `${baseId}_${suffix}`;
  }
  const filletReports: FilletReport[] = [];
  const boundDeg = options.cornerBoundDeg ?? SETBACK_G1_ANGULAR_BOUND_DEG;
  const brep = finishBrepEdges(body, edgeNames, radiusMM, 'fillet', id, {
    ...(options.edgeRadii ? { edgeRadii: options.edgeRadii } : {}),
    ...(options.edgeSetbacks ? { edgeSetbacks: options.edgeSetbacks } : {}),
    ...(options.setbackFactor !== undefined ? { setbackFactor: options.setbackFactor } : {}),
    cornerBoundDeg: boundDeg,
    reports: filletReports,
  });

  const checkReport = checkBrep(brep, { strict: true });
  const cornerAudit = auditSetbackCornerTopology(brep, boundDeg);
  const { reports: continuityReports, worstAngleDeg } = measureBlendBoundaryContinuity(brep, id);

  return {
    brep,
    radiusMM,
    cornerAudit,
    filletReports,
    checkReport,
    continuityReports,
    worstContinuityAngleDeg: worstAngleDeg,
  };
}
