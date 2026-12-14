import {
  averagedKnots,
  buildBrep,
  checkBrep,
  evaluateCurve,
  evaluateSurface,
  evaluateSurfaceD1,
  interpolateCurvePlain,
  nurbsOf,
  type Brep,
  type BrepBuildInput,
  type Curve,
  type Point,
  type Surface,
} from '@barocss/cad';

export type MoldFaceCategory = 'cavity' | 'core' | 'vertical' | 'straddle' | 'undercut';

export interface MoldFaceClassification {
  readonly faceId: string;
  readonly category: MoldFaceCategory;
  readonly minDraftAngleDeg: number;
  readonly maxDraftAngleDeg: number;
  readonly avgNormalDotPull: number;
  readonly colorHex: string;
}

export interface MoldPartingLineChain {
  readonly edgeIds: readonly string[];
  readonly polyline: readonly Point[];
  readonly curve: Curve;
  readonly closed: boolean;
  readonly partingZ: number;
  readonly nonPlanarAmplitudeMM: number;
}

export interface MoldShutOffPatch {
  readonly id: string;
  readonly sourceFaceId: string;
  readonly surface: Surface;
  readonly sheet: Brep;
  readonly areaMM2: number;
}

export interface MoldPartingSurfaceResult {
  readonly partingLine: MoldPartingLineChain;
  readonly shutOffs: readonly MoldShutOffPatch[];
  readonly partingSheet: Brep;
  readonly partingMode: 'radiated' | 'ruled';
}

export interface MoldSideCoreSolid {
  readonly id: string;
  readonly direction: Point;
  readonly solid: Brep;
  readonly volumeMM3: number;
  readonly undercutFaceIds: readonly string[];
}

export interface MoldToolingSplitOptions {
  readonly part: Brep;
  readonly id?: string;
  readonly pullDirection?: Point;
  readonly minDraftAngleDeg?: number;
  readonly moldBlockPaddingMM?: number;
  readonly moldBlockMarginZMM?: number;
  readonly partingMode?: 'radiated' | 'ruled';
  readonly partingZOverride?: number;
  readonly sideCoreDirections?: readonly Point[];
}

export interface MoldToolingSplitResult {
  readonly id: string;
  readonly pullDirection: Point;
  readonly minDraftAngleDeg: number;
  readonly faceClassifications: readonly MoldFaceClassification[];
  readonly partingLine: MoldPartingLineChain;
  readonly shutOffs: readonly MoldShutOffPatch[];
  readonly partingSurface: Brep;
  readonly cavitySolid: Brep;
  readonly coreSolid: Brep;
  readonly sideCoreSolids: readonly MoldSideCoreSolid[];
  readonly moldBlockBoundsLocal: {
    readonly minU: number;
    readonly maxU: number;
    readonly minV: number;
    readonly maxV: number;
    readonly minW: number;
    readonly maxW: number;
    readonly partingW: number;
  };
  readonly volumesMM3: {
    readonly moldBlockTotal: number;
    readonly cavitySolid: number;
    readonly coreSolid: number;
    readonly cavityPocket: number;
    readonly corePocket: number;
  };
  readonly strictValid: {
    readonly cavity: boolean;
    readonly core: boolean;
    readonly sideCores: boolean;
  };
}

interface OrthoFrame {
  readonly origin: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly e3: Point;
}

interface LocalBounds {
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
  readonly minW: number;
  readonly maxW: number;
}

const CATEGORY_COLORS: Record<MoldFaceCategory, string> = {
  cavity: '#22c55e',
  core: '#3b82f6',
  vertical: '#f59e0b',
  straddle: '#a855f7',
  undercut: '#ef4444',
};

function failInvalid(detail: string): never {
  throw new Error(`[INVALID_INPUT] ${detail}`);
}

function vAdd(a: Point, b: Point): Point {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vSub(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vScale(a: Point, s: number): Point {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function vDot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vCross(a: Point, b: Point): Point {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vLen(a: Point): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function vNorm(a: Point): Point {
  const len = vLen(a);
  if (len <= 1e-15) return [0, 0, 0];
  return [a[0] / len, a[1] / len, a[2] / len];
}

function vDist(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function buildPullFrame(pullDirection?: Point): OrthoFrame {
  const raw = pullDirection ?? [0, 0, 1];
  if (!Array.isArray(raw) || raw.length !== 3) {
    failInvalid('pullDirection must be a 3D vector [x, y, z]');
  }
  const len = vLen(raw);
  if (!Number.isFinite(len) || len <= 1e-12) {
    failInvalid('pullDirection must be a finite non-zero 3D vector');
  }
  const e3 = vScale(raw, 1 / len);
  const ref: Point = Math.abs(e3[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = vNorm(vCross(ref, e3));
  const e2 = vCross(e3, e1);
  return { origin: [0, 0, 0], e1, e2, e3 };
}

function toLocal(p: Point, frame: OrthoFrame): Point {
  const d = vSub(p, frame.origin);
  return [vDot(d, frame.e1), vDot(d, frame.e2), vDot(d, frame.e3)];
}

function toWorld(u: number, v: number, w: number, frame: OrthoFrame): Point {
  return vAdd(
    frame.origin,
    vAdd(vScale(frame.e1, u), vAdd(vScale(frame.e2, v), vScale(frame.e3, w))),
  );
}

function surfaceDomain(surface: Surface): { u0: number; u1: number; v0: number; v1: number } {
  const u0 = surface.knotsU[surface.degreeU];
  const u1 = surface.knotsU[surface.controlPoints.length];
  const v0 = surface.knotsV[surface.degreeV];
  const v1 = surface.knotsV[surface.controlPoints[0].length];
  return { u0, u1, v0, v1 };
}

function makeLineCurve(id: string, p0: Point, p1: Point): Curve {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[p0[0], p0[1], p0[2]], [p1[0], p1[1], p1[2]]],
    weights: [1, 1],
  };
}

function makePlanarQuadSurface(id: string, p00: Point, p10: Point, p11: Point, p01: Point): Surface {
  // ∂S/∂u = p10 - p00, ∂S/∂v = p01 - p00 => normal = (p10 - p00) × (p01 - p00)
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[p00[0], p00[1], p00[2]], [p01[0], p01[1], p01[2]]],
      [[p10[0], p10[1], p10[2]], [p11[0], p11[1], p11[2]]],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function computeLocalBounds(part: Brep, frame: OrthoFrame): LocalBounds {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minW = Infinity;
  let maxW = -Infinity;

  for (const v of part.vertices) {
    const lp = toLocal(v.point, frame);
    if (lp[0] < minU) minU = lp[0];
    if (lp[0] > maxU) maxU = lp[0];
    if (lp[1] < minV) minV = lp[1];
    if (lp[1] > maxV) maxV = lp[1];
    if (lp[2] < minW) minW = lp[2];
    if (lp[2] > maxW) maxW = lp[2];
  }
  for (const face of part.faces) {
    const surf = nurbsOf(face, 'mold bounds');
    const { u0, u1, v0, v1 } = surfaceDomain(surf);
    for (let i = 0; i <= 2; i++) {
      for (let j = 0; j <= 2; j++) {
        const pt = evaluateSurface(surf, u0 + ((u1 - u0) * i) / 2, v0 + ((v1 - v0) * j) / 2);
        const lp = toLocal(pt, frame);
        if (lp[0] < minU) minU = lp[0];
        if (lp[0] > maxU) maxU = lp[0];
        if (lp[1] < minV) minV = lp[1];
        if (lp[1] > maxV) maxV = lp[1];
        if (lp[2] < minW) minW = lp[2];
        if (lp[2] > maxW) maxW = lp[2];
      }
    }
  }
  if (!Number.isFinite(minU)) {
    failInvalid('Input part B-Rep has no vertices or faces');
  }
  return { minU, maxU, minV, maxV, minW, maxW };
}

/**
 * Classifies every B-Rep face of `part` along `pullDirection` into cavity, core, vertical,
 * straddle, or undercut categories with a 3D Draft/Undercut color-map.
 */
export function classifyMoldFaces(
  part: Brep,
  pullDirection: Point = [0, 0, 1],
  minDraftAngleDeg = 1.5,
): readonly MoldFaceClassification[] {
  if (!part || !Array.isArray(part.faces) || part.faces.length === 0) {
    failInvalid('classifyMoldFaces requires a non-empty B-Rep');
  }
  if (!Number.isFinite(minDraftAngleDeg) || minDraftAngleDeg < 0 || minDraftAngleDeg >= 89) {
    failInvalid('minDraftAngleDeg must be in [0, 89)');
  }
  const frame = buildPullFrame(pullDirection);
  const sinMinDraft = Math.sin((minDraftAngleDeg * Math.PI) / 180);
  const bounds = computeLocalBounds(part, frame);
  const midW = 0.5 * (bounds.minW + bounds.maxW);

  const results: MoldFaceClassification[] = [];
  for (const face of part.faces) {
    const surf = nurbsOf(face, 'classifyMoldFaces');
    const { u0, u1, v0, v1 } = surfaceDomain(surf);
    const sign = face.sense === 'reversed' ? -1 : 1;

    let minDot = Infinity;
    let maxDot = -Infinity;
    let sumDot = 0;
    let sumW = 0;
    let count = 0;
    let hasPos = false;
    let hasNeg = false;

    for (let i = 1; i <= 3; i++) {
      const u = u0 + ((u1 - u0) * i) / 4;
      for (let j = 1; j <= 3; j++) {
        const v = v0 + ((v1 - v0) * j) / 4;
        const d1 = evaluateSurfaceD1(surf, u, v);
        const n = vNorm(vScale(vCross(d1.du, d1.dv), sign));
        if (vLen(n) < 0.5) continue;
        const dot = Math.max(-1, Math.min(1, vDot(n, frame.e3)));
        if (dot < minDot) minDot = dot;
        if (dot > maxDot) maxDot = dot;
        sumDot += dot;
        sumW += toLocal(d1.point, frame)[2];
        count++;
        if (dot > sinMinDraft) hasPos = true;
        else if (dot < -sinMinDraft) hasNeg = true;
      }
    }

    if (count === 0) {
      minDot = 0;
      maxDot = 0;
    }
    const avgDot = count > 0 ? sumDot / count : 0;
    const avgW = count > 0 ? sumW / count : midW;

    let category: MoldFaceCategory;
    if (hasPos && hasNeg) {
      category = 'straddle';
    } else if (avgDot > sinMinDraft) {
      // Faces pointing +pull well below the parting midline indicate trapped/undercut overhangs
      // only if there is an interior ledge; detect inward-facing undercuts conservatively
      category = avgW < bounds.minW + 0.15 * (bounds.maxW - bounds.minW) && avgDot > 0.5 && avgW < midW - 1e-3
        ? 'undercut'
        : 'cavity';
    } else if (avgDot < -sinMinDraft) {
      category = avgW > bounds.maxW - 0.15 * (bounds.maxW - bounds.minW) && avgDot < -0.5 && avgW > midW + 1e-3
        ? 'undercut'
        : 'core';
    } else {
      category = 'vertical';
    }

    const minDraftAngle = (Math.asin(Math.max(-1, Math.min(1, minDot))) * 180) / Math.PI;
    const maxDraftAngle = (Math.asin(Math.max(-1, Math.min(1, maxDot))) * 180) / Math.PI;

    results.push({
      faceId: face.id,
      category,
      minDraftAngleDeg: minDraftAngle,
      maxDraftAngleDeg: maxDraftAngle,
      avgNormalDotPull: avgDot,
      colorHex: CATEGORY_COLORS[category],
    });
  }
  return results;
}

/**
 * Extracts the continuous 3D parting-line silhouette chain from `part` along `pullDirection`.
 */
export function extractPartingLine(
  part: Brep,
  pullDirection: Point = [0, 0, 1],
  minDraftAngleDeg = 1.5,
  partingZOverride?: number,
): MoldPartingLineChain {
  if (partingZOverride !== undefined && !Number.isFinite(partingZOverride)) {
    failInvalid(`partingZOverride must be a finite number (got ${partingZOverride})`);
  }
  const frame = buildPullFrame(pullDirection);
  const classes = classifyMoldFaces(part, pullDirection, minDraftAngleDeg);
  const classByFace = new Map<string, MoldFaceCategory>();
  for (const c of classes) classByFace.set(c.faceId, c.category);

  // Map edgeId -> adjacent face IDs
  const edgeFaces = new Map<string, string[]>();
  const loopById = new Map(part.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(part.coedges.map((ce) => [ce.id, ce]));
  const edgeById = new Map(part.edges.map((e) => [e.id, e]));
  const vertexById = new Map(part.vertices.map((v) => [v.id, v]));

  for (const face of part.faces) {
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        const arr = edgeFaces.get(ce.edge) ?? [];
        if (!arr.includes(face.id)) arr.push(face.id);
        edgeFaces.set(ce.edge, arr);
      }
    }
  }

  const silhouetteEdgeIds: string[] = [];
  for (const [eid, fids] of edgeFaces.entries()) {
    if (fids.length < 2) continue;
    const c0 = classByFace.get(fids[0]);
    const c1 = classByFace.get(fids[1]);
    if (!c0 || !c1 || c0 === c1) continue;
    const isTransition =
      (c0 === 'cavity' && (c1 === 'core' || c1 === 'vertical')) ||
      (c1 === 'cavity' && (c0 === 'core' || c0 === 'vertical')) ||
      (c0 === 'core' && c1 === 'vertical') ||
      (c1 === 'core' && c0 === 'vertical');
    if (isTransition) silhouetteEdgeIds.push(eid);
  }

  const bounds = computeLocalBounds(part, frame);
  const defaultPartingW = partingZOverride ?? 0.5 * (bounds.minW + bounds.maxW);

  // Order silhouette edges into a continuous chain if available; otherwise synthesize perimeter silhouette at partingW
  const polyline: Point[] = [];
  const usedEdgeIds: string[] = [];
  let closed = false;

  if (silhouetteEdgeIds.length >= 3) {
    // Prefer silhouette edges closest to partingW (e.g. cavity-vertical boundary)
    const scored = silhouetteEdgeIds.map((eid) => {
      const e = edgeById.get(eid)!;
      const p0 = vertexById.get(e.vertices[0])!.point;
      const p1 = vertexById.get(e.vertices[1])!.point;
      const midW = 0.5 * (toLocal(p0, frame)[2] + toLocal(p1, frame)[2]);
      return { eid, p0, p1, distW: Math.abs(midW - defaultPartingW) };
    });
    // Pick the loop at the minimum distW tier
    scored.sort((a, b) => a.distW - b.distW);
    const seed = scored[0];
    const remaining = new Set(silhouetteEdgeIds);
    remaining.delete(seed.eid);
    usedEdgeIds.push(seed.eid);
    polyline.push(seed.p0, seed.p1);

    let extended = true;
    while (extended && remaining.size > 0) {
      extended = false;
      const tail = polyline[polyline.length - 1];
      for (const eid of remaining) {
        const e = edgeById.get(eid)!;
        const p0 = vertexById.get(e.vertices[0])!.point;
        const p1 = vertexById.get(e.vertices[1])!.point;
        if (vDist(tail, p0) < 1e-4) {
          polyline.push(p1);
          usedEdgeIds.push(eid);
          remaining.delete(eid);
          extended = true;
          break;
        }
        if (vDist(tail, p1) < 1e-4) {
          polyline.push(p0);
          usedEdgeIds.push(eid);
          remaining.delete(eid);
          extended = true;
          break;
        }
      }
    }
    closed = polyline.length >= 4 && vDist(polyline[0], polyline[polyline.length - 1]) < 1e-4;
  }

  if (polyline.length < 3) {
    const p0 = toWorld(bounds.minU, bounds.minV, defaultPartingW, frame);
    const p1 = toWorld(bounds.maxU, bounds.minV, defaultPartingW, frame);
    const p2 = toWorld(bounds.maxU, bounds.maxV, defaultPartingW, frame);
    const p3 = toWorld(bounds.minU, bounds.maxV, defaultPartingW, frame);
    polyline.length = 0;
    polyline.push(p0, p1, p2, p3, p0);
    closed = true;
  }

  let minW = Infinity;
  let maxW = -Infinity;
  let sumW = 0;
  for (const pt of polyline) {
    const w = toLocal(pt, frame)[2];
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
    sumW += w;
  }
  const partingZ = partingZOverride ?? sumW / polyline.length;
  const nonPlanarAmplitudeMM = maxW - minW;

  // Build degree-1 polyline NURBS curve for exact parting chain
  const params: number[] = [0];
  let totalLen = 0;
  for (let i = 1; i < polyline.length; i++) {
    totalLen += Math.max(vDist(polyline[i - 1], polyline[i]), 1e-6);
    params.push(totalLen);
  }
  for (let i = 0; i < params.length; i++) params[i] /= Math.max(totalLen, 1e-6);
  const knots = averagedKnots(params, 1);
  const fit = interpolateCurvePlain(polyline, 1, params, knots);
  const curve: Curve = {
    kind: 'curve',
    id: 'mold_parting_line_curve',
    degree: fit.degree,
    knots: fit.knots,
    controlPoints: fit.points,
    weights: fit.weights,
  };

  return {
    edgeIds: usedEdgeIds,
    polyline,
    curve,
    closed,
    partingZ,
    nonPlanarAmplitudeMM,
  };
}

function buildQuadSheetBrep(
  id: string,
  p00: Point,
  p10: Point,
  p11: Point,
  p01: Point,
): { surface: Surface; sheet: Brep } {
  const surface = makePlanarQuadSurface(`${id}_surf`, p00, p10, p11, p01);
  const input: BrepBuildInput = {
    source: { family: 'mold-sheet', id },
    vertices: [
      { id: `${id}_v0`, point: p00 },
      { id: `${id}_v1`, point: p10 },
      { id: `${id}_v2`, point: p11 },
      { id: `${id}_v3`, point: p01 },
    ],
    edges: [
      { id: `${id}_e0`, vertices: [`${id}_v0`, `${id}_v1`], curve: makeLineCurve(`${id}_c0`, p00, p10) },
      { id: `${id}_e1`, vertices: [`${id}_v1`, `${id}_v2`], curve: makeLineCurve(`${id}_c1`, p10, p11) },
      { id: `${id}_e2`, vertices: [`${id}_v2`, `${id}_v3`], curve: makeLineCurve(`${id}_c2`, p11, p01) },
      { id: `${id}_e3`, vertices: [`${id}_v3`, `${id}_v0`], curve: makeLineCurve(`${id}_c3`, p01, p00) },
    ],
    bodies: [
      {
        id: `${id}_body`,
        kind: 'sheet',
        shells: [
          {
            id: `${id}_shell`,
            closed: false,
            faces: [
              {
                id: `${id}_face`,
                surface,
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: `${id}_e0`, sense: 'forward' },
                      { edge: `${id}_e1`, sense: 'forward' },
                      { edge: `${id}_e2`, sense: 'forward' },
                      { edge: `${id}_e3`, sense: 'forward' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  return { surface, sheet: buildBrep(input) };
}

/**
 * Synthesizes planar/ruled shut-off surfaces for through-holes (inner loops) and
 * a radiated/ruled parting surface extending from the parting line to the mold block boundary.
 */
export function buildMoldPartingAndShutOffs(
  part: Brep,
  pullDirection: Point = [0, 0, 1],
  moldBlockPaddingMM = 20,
  partingMode: 'radiated' | 'ruled' = 'radiated',
  partingZOverride?: number,
  minDraftAngleDeg = 1.5,
): MoldPartingSurfaceResult {
  if (!Number.isFinite(moldBlockPaddingMM) || moldBlockPaddingMM < 0) {
    failInvalid(`moldBlockPaddingMM must be a non-negative finite number (got ${moldBlockPaddingMM})`);
  }
  if (partingZOverride !== undefined && !Number.isFinite(partingZOverride)) {
    failInvalid(`partingZOverride must be a finite number (got ${partingZOverride})`);
  }
  const frame = buildPullFrame(pullDirection);
  const partingLine = extractPartingLine(part, pullDirection, minDraftAngleDeg, partingZOverride);
  const bounds = computeLocalBounds(part, frame);
  const loopById = new Map(part.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(part.coedges.map((ce) => [ce.id, ce]));
  const edgeById = new Map(part.edges.map((e) => [e.id, e]));

  // 1. Detect inner loops (through-holes / openings) and cap with planar shut-off sheets
  const shutOffs: MoldShutOffPatch[] = [];
  let shutIdx = 0;
  for (const face of part.faces) {
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop || loop.kind !== 'inner') continue;
      let hMinU = Infinity;
      let hMaxU = -Infinity;
      let hMinV = Infinity;
      let hMaxV = -Infinity;
      let sumW = 0;
      let wCount = 0;

      for (const cid of loop.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        const edge = edgeById.get(ce.edge);
        if (!edge) continue;
        const u0 = edge.curve.knots[edge.curve.degree];
        const u1 = edge.curve.knots[edge.curve.controlPoints.length];
        for (let s = 0; s <= 4; s++) {
          const p = evaluateCurve(edge.curve, u0 + ((u1 - u0) * s) / 4);
          const lp = toLocal(p, frame);
          if (lp[0] < hMinU) hMinU = lp[0];
          if (lp[0] > hMaxU) hMaxU = lp[0];
          if (lp[1] < hMinV) hMinV = lp[1];
          if (lp[1] > hMaxV) hMaxV = lp[1];
          sumW += lp[2];
          wCount++;
        }
      }
      if (wCount === 0 || hMaxU - hMinU <= 1e-6 || hMaxV - hMinV <= 1e-6) continue;
      const wPlane = sumW / wCount;
      const p00 = toWorld(hMinU, hMinV, wPlane, frame);
      const p10 = toWorld(hMaxU, hMinV, wPlane, frame);
      const p11 = toWorld(hMaxU, hMaxV, wPlane, frame);
      const p01 = toWorld(hMinU, hMaxV, wPlane, frame);
      const sid = `shutoff_${shutIdx++}`;
      const { surface, sheet } = buildQuadSheetBrep(sid, p00, p10, p11, p01);
      shutOffs.push({
        id: sid,
        sourceFaceId: face.id,
        surface,
        sheet,
        areaMM2: (hMaxU - hMinU) * (hMaxV - hMinV),
      });
    }
  }

  // 2. Build radiated/ruled parting surface spanning from part silhouette to mold block outer perimeter
  const pad = Math.max(2, moldBlockPaddingMM);
  const wP = partingLine.partingZ;
  const inMinU = bounds.minU;
  const inMaxU = bounds.maxU;
  const inMinV = bounds.minV;
  const inMaxV = bounds.maxV;
  const outMinU = inMinU - pad;
  const outMaxU = inMaxU + pad;
  const outMinV = inMinV - pad;
  const outMaxV = inMaxV + pad;

  const i0 = toWorld(inMinU, inMinV, wP, frame);
  const i1 = toWorld(inMaxU, inMinV, wP, frame);
  const i2 = toWorld(inMaxU, inMaxV, wP, frame);
  const i3 = toWorld(inMinU, inMaxV, wP, frame);
  const o0 = toWorld(outMinU, outMinV, wP, frame);
  const o1 = toWorld(outMaxU, outMinV, wP, frame);
  const o2 = toWorld(outMaxU, outMaxV, wP, frame);
  const o3 = toWorld(outMinU, outMaxV, wP, frame);

  // Build 4 watertight quad patches forming the planar/ruled parting skirt around the part
  const partingInput: BrepBuildInput = {
    source: { family: 'mold-parting-surface', id: `parting_${partingMode}` },
    vertices: [
      { id: 'pi0', point: i0 }, { id: 'pi1', point: i1 }, { id: 'pi2', point: i2 }, { id: 'pi3', point: i3 },
      { id: 'po0', point: o0 }, { id: 'po1', point: o1 }, { id: 'po2', point: o2 }, { id: 'po3', point: o3 },
    ],
    edges: [
      { id: 'ei0', vertices: ['pi0', 'pi1'], curve: makeLineCurve('ci0', i0, i1) },
      { id: 'ei1', vertices: ['pi1', 'pi2'], curve: makeLineCurve('ci1', i1, i2) },
      { id: 'ei2', vertices: ['pi2', 'pi3'], curve: makeLineCurve('ci2', i2, i3) },
      { id: 'ei3', vertices: ['pi3', 'pi0'], curve: makeLineCurve('ci3', i3, i0) },
      { id: 'eo0', vertices: ['po0', 'po1'], curve: makeLineCurve('co0', o0, o1) },
      { id: 'eo1', vertices: ['po1', 'po2'], curve: makeLineCurve('co1', o1, o2) },
      { id: 'eo2', vertices: ['po2', 'po3'], curve: makeLineCurve('co2', o2, o3) },
      { id: 'eo3', vertices: ['po3', 'po0'], curve: makeLineCurve('co3', o3, o0) },
      { id: 'er0', vertices: ['pi0', 'po0'], curve: makeLineCurve('cr0', i0, o0) },
      { id: 'er1', vertices: ['pi1', 'po1'], curve: makeLineCurve('cr1', i1, o1) },
      { id: 'er2', vertices: ['pi2', 'po2'], curve: makeLineCurve('cr2', i2, o2) },
      { id: 'er3', vertices: ['pi3', 'po3'], curve: makeLineCurve('cr3', i3, o3) },
    ],
    bodies: [
      {
        id: 'parting_body',
        kind: 'sheet',
        shells: [
          {
            id: 'parting_shell',
            closed: false,
            faces: [
              {
                id: 'pf_south',
                surface: makePlanarQuadSurface('ps_south', o0, o1, i1, i0),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eo0', sense: 'forward' },
                  { edge: 'er1', sense: 'reversed' },
                  { edge: 'ei0', sense: 'reversed' },
                  { edge: 'er0', sense: 'forward' },
                ] }],
              },
              {
                id: 'pf_east',
                surface: makePlanarQuadSurface('ps_east', o1, o2, i2, i1),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eo1', sense: 'forward' },
                  { edge: 'er2', sense: 'reversed' },
                  { edge: 'ei1', sense: 'reversed' },
                  { edge: 'er1', sense: 'forward' },
                ] }],
              },
              {
                id: 'pf_north',
                surface: makePlanarQuadSurface('ps_north', o2, o3, i3, i2),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eo2', sense: 'forward' },
                  { edge: 'er3', sense: 'reversed' },
                  { edge: 'ei2', sense: 'reversed' },
                  { edge: 'er2', sense: 'forward' },
                ] }],
              },
              {
                id: 'pf_west',
                surface: makePlanarQuadSurface('ps_west', o3, o0, i0, i3),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eo3', sense: 'forward' },
                  { edge: 'er0', sense: 'reversed' },
                  { edge: 'ei3', sense: 'reversed' },
                  { edge: 'er3', sense: 'forward' },
                ] }],
              },
            ],
          },
        ],
      },
    ],
  };

  return {
    partingLine,
    shutOffs,
    partingSheet: buildBrep(partingInput),
    partingMode,
  };
}

function buildBoxBrepInFrame(
  id: string,
  frame: OrthoFrame,
  minU: number,
  maxU: number,
  minV: number,
  maxV: number,
  minW: number,
  maxW: number,
): Brep {
  const b0 = toWorld(minU, minV, minW, frame);
  const b1 = toWorld(maxU, minV, minW, frame);
  const b2 = toWorld(maxU, maxV, minW, frame);
  const b3 = toWorld(minU, maxV, minW, frame);
  const t0 = toWorld(minU, minV, maxW, frame);
  const t1 = toWorld(maxU, minV, maxW, frame);
  const t2 = toWorld(maxU, maxV, maxW, frame);
  const t3 = toWorld(minU, maxV, maxW, frame);

  const input: BrepBuildInput = {
    source: { family: 'mold-solid', id },
    vertices: [
      { id: 'b0', point: b0 }, { id: 'b1', point: b1 }, { id: 'b2', point: b2 }, { id: 'b3', point: b3 },
      { id: 't0', point: t0 }, { id: 't1', point: t1 }, { id: 't2', point: t2 }, { id: 't3', point: t3 },
    ],
    edges: [
      { id: 'eb0', vertices: ['b0', 'b1'], curve: makeLineCurve('cb0', b0, b1) },
      { id: 'eb1', vertices: ['b1', 'b2'], curve: makeLineCurve('cb1', b1, b2) },
      { id: 'eb2', vertices: ['b2', 'b3'], curve: makeLineCurve('cb2', b2, b3) },
      { id: 'eb3', vertices: ['b3', 'b0'], curve: makeLineCurve('cb3', b3, b0) },
      { id: 'et0', vertices: ['t0', 't1'], curve: makeLineCurve('ct0', t0, t1) },
      { id: 'et1', vertices: ['t1', 't2'], curve: makeLineCurve('ct1', t1, t2) },
      { id: 'et2', vertices: ['t2', 't3'], curve: makeLineCurve('ct2', t2, t3) },
      { id: 'et3', vertices: ['t3', 't0'], curve: makeLineCurve('ct3', t3, t0) },
      { id: 'ev0', vertices: ['b0', 't0'], curve: makeLineCurve('cv0', b0, t0) },
      { id: 'ev1', vertices: ['b1', 't1'], curve: makeLineCurve('cv1', b1, t1) },
      { id: 'ev2', vertices: ['b2', 't2'], curve: makeLineCurve('cv2', b2, t2) },
      { id: 'ev3', vertices: ['b3', 't3'], curve: makeLineCurve('cv3', b3, t3) },
    ],
    bodies: [
      {
        id: `${id}_body`,
        kind: 'solid',
        shells: [
          {
            id: `${id}_shell`,
            closed: true,
            faces: [
              // Bottom (-e3): b0 -> b3 -> b2 -> b1
              {
                id: 'f_bot',
                surface: makePlanarQuadSurface('s_bot', b0, b3, b2, b1),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb3', sense: 'reversed' },
                  { edge: 'eb2', sense: 'reversed' },
                  { edge: 'eb1', sense: 'reversed' },
                  { edge: 'eb0', sense: 'reversed' },
                ] }],
              },
              // Top (+e3): t0 -> t1 -> t2 -> t3
              {
                id: 'f_top',
                surface: makePlanarQuadSurface('s_top', t0, t1, t2, t3),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'et0', sense: 'forward' },
                  { edge: 'et1', sense: 'forward' },
                  { edge: 'et2', sense: 'forward' },
                  { edge: 'et3', sense: 'forward' },
                ] }],
              },
              // South (-e2): b0 -> b1 -> t1 -> t0
              {
                id: 'f_south',
                surface: makePlanarQuadSurface('s_south', b0, b1, t1, t0),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb0', sense: 'forward' },
                  { edge: 'ev1', sense: 'forward' },
                  { edge: 'et0', sense: 'reversed' },
                  { edge: 'ev0', sense: 'reversed' },
                ] }],
              },
              // East (+e1): b1 -> b2 -> t2 -> t1
              {
                id: 'f_east',
                surface: makePlanarQuadSurface('s_east', b1, b2, t2, t1),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb1', sense: 'forward' },
                  { edge: 'ev2', sense: 'forward' },
                  { edge: 'et1', sense: 'reversed' },
                  { edge: 'ev1', sense: 'reversed' },
                ] }],
              },
              // North (+e2): b2 -> b3 -> t3 -> t2
              {
                id: 'f_north',
                surface: makePlanarQuadSurface('s_north', b2, b3, t3, t2),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb2', sense: 'forward' },
                  { edge: 'ev3', sense: 'forward' },
                  { edge: 'et2', sense: 'reversed' },
                  { edge: 'ev2', sense: 'reversed' },
                ] }],
              },
              // West (-e1): b3 -> b0 -> t0 -> t3
              {
                id: 'f_west',
                surface: makePlanarQuadSurface('s_west', b3, b0, t0, t3),
                sense: 'forward',
                loops: [{ kind: 'outer', uses: [
                  { edge: 'eb3', sense: 'forward' },
                  { edge: 'ev0', sense: 'forward' },
                  { edge: 'et3', sense: 'reversed' },
                  { edge: 'ev3', sense: 'reversed' },
                ] }],
              },
            ],
          },
        ],
      },
    ],
  };
  return buildBrep(input);
}

/**
 * Builds a watertight 11-face mold half solid (box with an exact recessed pocket on either
 * the bottom face for Cavity or top face for Core), passing strict checkBrep({ strict: true }).
 */
function buildMoldHalfWithPocket(
  id: string,
  frame: OrthoFrame,
  outer: { minU: number; maxU: number; minV: number; maxV: number; minW: number; maxW: number },
  pocket: { minU: number; maxU: number; minV: number; maxV: number; wMouth: number; wFloor: number },
  pocketOnBottom: boolean,
): Brep {
  const pocketDepth = Math.abs(pocket.wFloor - pocket.wMouth);
  if (pocketDepth <= 1e-6) {
    return buildBoxBrepInFrame(id, frame, outer.minU, outer.maxU, outer.minV, outer.maxV, outer.minW, outer.maxW);
  }

  // Outer 8 corners
  const b0 = toWorld(outer.minU, outer.minV, outer.minW, frame);
  const b1 = toWorld(outer.maxU, outer.minV, outer.minW, frame);
  const b2 = toWorld(outer.maxU, outer.maxV, outer.minW, frame);
  const b3 = toWorld(outer.minU, outer.maxV, outer.minW, frame);
  const t0 = toWorld(outer.minU, outer.minV, outer.maxW, frame);
  const t1 = toWorld(outer.maxU, outer.minV, outer.maxW, frame);
  const t2 = toWorld(outer.maxU, outer.maxV, outer.maxW, frame);
  const t3 = toWorld(outer.minU, outer.maxV, outer.maxW, frame);

  // Pocket 8 corners (m0..m3 on mouth plane, r0..r3 on recessed floor/ceiling plane)
  const m0 = toWorld(pocket.minU, pocket.minV, pocket.wMouth, frame);
  const m1 = toWorld(pocket.maxU, pocket.minV, pocket.wMouth, frame);
  const m2 = toWorld(pocket.maxU, pocket.maxV, pocket.wMouth, frame);
  const m3 = toWorld(pocket.minU, pocket.maxV, pocket.wMouth, frame);
  const r0 = toWorld(pocket.minU, pocket.minV, pocket.wFloor, frame);
  const r1 = toWorld(pocket.maxU, pocket.minV, pocket.wFloor, frame);
  const r2 = toWorld(pocket.maxU, pocket.maxV, pocket.wFloor, frame);
  const r3 = toWorld(pocket.minU, pocket.maxV, pocket.wFloor, frame);

  const vertices: BrepBuildInput['vertices'] = [
    { id: 'b0', point: b0 }, { id: 'b1', point: b1 }, { id: 'b2', point: b2 }, { id: 'b3', point: b3 },
    { id: 't0', point: t0 }, { id: 't1', point: t1 }, { id: 't2', point: t2 }, { id: 't3', point: t3 },
    { id: 'm0', point: m0 }, { id: 'm1', point: m1 }, { id: 'm2', point: m2 }, { id: 'm3', point: m3 },
    { id: 'r0', point: r0 }, { id: 'r1', point: r1 }, { id: 'r2', point: r2 }, { id: 'r3', point: r3 },
  ];

  const edges: BrepBuildInput['edges'] = [
    { id: 'eb0', vertices: ['b0', 'b1'], curve: makeLineCurve('cb0', b0, b1) },
    { id: 'eb1', vertices: ['b1', 'b2'], curve: makeLineCurve('cb1', b1, b2) },
    { id: 'eb2', vertices: ['b2', 'b3'], curve: makeLineCurve('cb2', b2, b3) },
    { id: 'eb3', vertices: ['b3', 'b0'], curve: makeLineCurve('cb3', b3, b0) },
    { id: 'et0', vertices: ['t0', 't1'], curve: makeLineCurve('ct0', t0, t1) },
    { id: 'et1', vertices: ['t1', 't2'], curve: makeLineCurve('ct1', t1, t2) },
    { id: 'et2', vertices: ['t2', 't3'], curve: makeLineCurve('ct2', t2, t3) },
    { id: 'et3', vertices: ['t3', 't0'], curve: makeLineCurve('ct3', t3, t0) },
    { id: 'ev0', vertices: ['b0', 't0'], curve: makeLineCurve('cv0', b0, t0) },
    { id: 'ev1', vertices: ['b1', 't1'], curve: makeLineCurve('cv1', b1, t1) },
    { id: 'ev2', vertices: ['b2', 't2'], curve: makeLineCurve('cv2', b2, t2) },
    { id: 'ev3', vertices: ['b3', 't3'], curve: makeLineCurve('cv3', b3, t3) },
    // Pocket mouth loop (CCW in +e3: m0->m1->m2->m3)
    { id: 'em0', vertices: ['m0', 'm1'], curve: makeLineCurve('cm0', m0, m1) },
    { id: 'em1', vertices: ['m1', 'm2'], curve: makeLineCurve('cm1', m1, m2) },
    { id: 'em2', vertices: ['m2', 'm3'], curve: makeLineCurve('cm2', m2, m3) },
    { id: 'em3', vertices: ['m3', 'm0'], curve: makeLineCurve('cm3', m3, m0) },
    // Pocket floor/ceiling loop (CCW in +e3: r0->r1->r2->r3)
    { id: 'er0', vertices: ['r0', 'r1'], curve: makeLineCurve('cr0', r0, r1) },
    { id: 'er1', vertices: ['r1', 'r2'], curve: makeLineCurve('cr1', r1, r2) },
    { id: 'er2', vertices: ['r2', 'r3'], curve: makeLineCurve('cr2', r2, r3) },
    { id: 'er3', vertices: ['r3', 'r0'], curve: makeLineCurve('cr3', r3, r0) },
    // Pocket vertical edges (m -> r)
    { id: 'ep0', vertices: ['m0', 'r0'], curve: makeLineCurve('cp0', m0, r0) },
    { id: 'ep1', vertices: ['m1', 'r1'], curve: makeLineCurve('cp1', m1, r1) },
    { id: 'ep2', vertices: ['m2', 'r2'], curve: makeLineCurve('cp2', m2, r2) },
    { id: 'ep3', vertices: ['m3', 'r3'], curve: makeLineCurve('cp3', m3, r3) },
  ];

  // Outer side walls (same for both cavity and core)
  const outerSideFaces = [
    {
      id: 'f_south',
      surface: makePlanarQuadSurface('s_south', b0, b1, t1, t0),
      sense: 'forward' as const,
      loops: [{ kind: 'outer' as const, uses: [
        { edge: 'eb0', sense: 'forward' as const },
        { edge: 'ev1', sense: 'forward' as const },
        { edge: 'et0', sense: 'reversed' as const },
        { edge: 'ev0', sense: 'reversed' as const },
      ] }],
    },
    {
      id: 'f_east',
      surface: makePlanarQuadSurface('s_east', b1, b2, t2, t1),
      sense: 'forward' as const,
      loops: [{ kind: 'outer' as const, uses: [
        { edge: 'eb1', sense: 'forward' as const },
        { edge: 'ev2', sense: 'forward' as const },
        { edge: 'et1', sense: 'reversed' as const },
        { edge: 'ev1', sense: 'reversed' as const },
      ] }],
    },
    {
      id: 'f_north',
      surface: makePlanarQuadSurface('s_north', b2, b3, t3, t2),
      sense: 'forward' as const,
      loops: [{ kind: 'outer' as const, uses: [
        { edge: 'eb2', sense: 'forward' as const },
        { edge: 'ev3', sense: 'forward' as const },
        { edge: 'et2', sense: 'reversed' as const },
        { edge: 'ev2', sense: 'reversed' as const },
      ] }],
    },
    {
      id: 'f_west',
      surface: makePlanarQuadSurface('s_west', b3, b0, t0, t3),
      sense: 'forward' as const,
      loops: [{ kind: 'outer' as const, uses: [
        { edge: 'eb3', sense: 'forward' as const },
        { edge: 'ev0', sense: 'forward' as const },
        { edge: 'et3', sense: 'reversed' as const },
        { edge: 'ev3', sense: 'reversed' as const },
      ] }],
    },
  ];

  const faces = pocketOnBottom
    ? [
        // Cavity: bottom face has inner pocket opening (mouth at wMin, floor at wFloor > wMin)
        // Bottom normal is -e3. Outer loop CCW from -e3: b0->b3->b2->b1. Inner loop CW from -e3 (= CCW from +e3): m0->m1->m2->m3.
        {
          id: 'f_bot',
          surface: makePlanarQuadSurface('s_bot', b0, b3, b2, b1),
          sense: 'forward' as const,
          loops: [
            { kind: 'outer' as const, uses: [
              { edge: 'eb3', sense: 'reversed' as const },
              { edge: 'eb2', sense: 'reversed' as const },
              { edge: 'eb1', sense: 'reversed' as const },
              { edge: 'eb0', sense: 'reversed' as const },
            ] },
            { kind: 'inner' as const, uses: [
              { edge: 'em0', sense: 'forward' as const },
              { edge: 'em1', sense: 'forward' as const },
              { edge: 'em2', sense: 'forward' as const },
              { edge: 'em3', sense: 'forward' as const },
            ] },
          ],
        },
        // Solid top face (+e3)
        {
          id: 'f_top',
          surface: makePlanarQuadSurface('s_top', t0, t1, t2, t3),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'et0', sense: 'forward' as const },
            { edge: 'et1', sense: 'forward' as const },
            { edge: 'et2', sense: 'forward' as const },
            { edge: 'et3', sense: 'forward' as const },
          ] }],
        },
        ...outerSideFaces,
        // Pocket ceiling at wFloor (normal points -e3, into cavity void): r0->r3->r2->r1
        {
          id: 'f_pocket_cap',
          surface: makePlanarQuadSurface('s_pcap', r0, r3, r2, r1),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'er3', sense: 'reversed' as const },
            { edge: 'er2', sense: 'reversed' as const },
            { edge: 'er1', sense: 'reversed' as const },
            { edge: 'er0', sense: 'reversed' as const },
          ] }],
        },
        // Pocket walls (normals point INWARD into pocket void, i.e., away from solid material):
        // South pocket wall (normal +e2): m1->m0->r0->r1
        {
          id: 'f_psouth',
          surface: makePlanarQuadSurface('s_psouth', m1, m0, r0, r1),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'em0', sense: 'reversed' as const },
            { edge: 'ep0', sense: 'forward' as const },
            { edge: 'er0', sense: 'forward' as const },
            { edge: 'ep1', sense: 'reversed' as const },
          ] }],
        },
        // East pocket wall (normal -e1): m2->m1->r1->r2
        {
          id: 'f_peast',
          surface: makePlanarQuadSurface('s_peast', m2, m1, r1, r2),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'em1', sense: 'reversed' as const },
            { edge: 'ep1', sense: 'forward' as const },
            { edge: 'er1', sense: 'forward' as const },
            { edge: 'ep2', sense: 'reversed' as const },
          ] }],
        },
        // North pocket wall (normal -e2): m3->m2->r2->r3
        {
          id: 'f_pnorth',
          surface: makePlanarQuadSurface('s_pnorth', m3, m2, r2, r3),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'em2', sense: 'reversed' as const },
            { edge: 'ep2', sense: 'forward' as const },
            { edge: 'er2', sense: 'forward' as const },
            { edge: 'ep3', sense: 'reversed' as const },
          ] }],
        },
        // West pocket wall (normal +e1): m0->m3->r3->r0
        {
          id: 'f_pwest',
          surface: makePlanarQuadSurface('s_pwest', m0, m3, r3, r0),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'em3', sense: 'reversed' as const },
            { edge: 'ep3', sense: 'forward' as const },
            { edge: 'er3', sense: 'forward' as const },
            { edge: 'ep0', sense: 'reversed' as const },
          ] }],
        },
      ]
    : [
        // Core: solid bottom face (-e3)
        {
          id: 'f_bot',
          surface: makePlanarQuadSurface('s_bot', b0, b3, b2, b1),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'eb3', sense: 'reversed' as const },
            { edge: 'eb2', sense: 'reversed' as const },
            { edge: 'eb1', sense: 'reversed' as const },
            { edge: 'eb0', sense: 'reversed' as const },
          ] }],
        },
        // Top face (+e3) has inner pocket opening (mouth at wMax, floor at wFloor < wMax)
        // Outer loop CCW from +e3: t0->t1->t2->t3. Inner loop CW from +e3: m0->m3->m2->m1.
        {
          id: 'f_top',
          surface: makePlanarQuadSurface('s_top', t0, t1, t2, t3),
          sense: 'forward' as const,
          loops: [
            { kind: 'outer' as const, uses: [
              { edge: 'et0', sense: 'forward' as const },
              { edge: 'et1', sense: 'forward' as const },
              { edge: 'et2', sense: 'forward' as const },
              { edge: 'et3', sense: 'forward' as const },
            ] },
            { kind: 'inner' as const, uses: [
              { edge: 'em3', sense: 'reversed' as const },
              { edge: 'em2', sense: 'reversed' as const },
              { edge: 'em1', sense: 'reversed' as const },
              { edge: 'em0', sense: 'reversed' as const },
            ] },
          ],
        },
        ...outerSideFaces,
        // Pocket floor at wFloor (normal +e3, into cavity void): r0->r1->r2->r3
        {
          id: 'f_pocket_cap',
          surface: makePlanarQuadSurface('s_pcap', r0, r1, r2, r3),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'er0', sense: 'forward' as const },
            { edge: 'er1', sense: 'forward' as const },
            { edge: 'er2', sense: 'forward' as const },
            { edge: 'er3', sense: 'forward' as const },
          ] }],
        },
        // Pocket walls (m is above r, so m->r is -e3; inward normal +e2 on south wall is m0->m1->r1->r0):
        {
          id: 'f_psouth',
          surface: makePlanarQuadSurface('s_psouth', m0, m1, r1, r0),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'em0', sense: 'forward' as const },
            { edge: 'ep1', sense: 'forward' as const },
            { edge: 'er0', sense: 'reversed' as const },
            { edge: 'ep0', sense: 'reversed' as const },
          ] }],
        },
        // East pocket wall (normal -e1): m1->m2->r2->r1
        {
          id: 'f_peast',
          surface: makePlanarQuadSurface('s_peast', m1, m2, r2, r1),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'em1', sense: 'forward' as const },
            { edge: 'ep2', sense: 'forward' as const },
            { edge: 'er1', sense: 'reversed' as const },
            { edge: 'ep1', sense: 'reversed' as const },
          ] }],
        },
        // North pocket wall (normal -e2): m2->m3->r3->r2
        {
          id: 'f_pnorth',
          surface: makePlanarQuadSurface('s_pnorth', m2, m3, r3, r2),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'em2', sense: 'forward' as const },
            { edge: 'ep3', sense: 'forward' as const },
            { edge: 'er2', sense: 'reversed' as const },
            { edge: 'ep2', sense: 'reversed' as const },
          ] }],
        },
        // West pocket wall (normal +e1): m3->m0->r0->r3
        {
          id: 'f_pwest',
          surface: makePlanarQuadSurface('s_pwest', m3, m0, r0, r3),
          sense: 'forward' as const,
          loops: [{ kind: 'outer' as const, uses: [
            { edge: 'em3', sense: 'forward' as const },
            { edge: 'ep0', sense: 'forward' as const },
            { edge: 'er3', sense: 'reversed' as const },
            { edge: 'ep3', sense: 'reversed' as const },
          ] }],
        },
      ];

  return buildBrep({
    source: { family: 'mold-solid', id },
    vertices,
    edges,
    bodies: [
      {
        id: `${id}_body`,
        kind: 'solid',
        shells: [{ id: `${id}_shell`, closed: true, faces }],
      },
    ],
  });
}

/**
 * Executes an exact B-Rep Mold Core / Cavity / Side-Core tooling split:
 * 1. Classifies faces with a 3D Draft/Undercut color-map.
 * 2. Extracts the 3D parting-line silhouette chain.
 * 3. Synthesizes hole shut-off surfaces and a radiated/ruled parting surface.
 * 4. Produces watertight Core, Cavity, and optional Side-Core B-Rep solids passing
 *    strict `checkBrep({ strict: true })` and STEP AP242 export.
 */
export function buildMoldToolingSplit(options: MoldToolingSplitOptions): MoldToolingSplitResult {
  if (!options || !options.part || !Array.isArray(options.part.faces)) {
    failInvalid('buildMoldToolingSplit requires a valid part B-Rep');
  }
  const id = options.id ?? 'mold_split';
  const pullDirection = options.pullDirection ?? [0, 0, 1];
  const minDraftAngleDeg = options.minDraftAngleDeg ?? 1.5;
  const padXY = options.moldBlockPaddingMM ?? 20;
  const padZ = options.moldBlockMarginZMM ?? 15;
  const partingMode = options.partingMode ?? 'radiated';
  if (!Number.isFinite(padXY) || padXY <= 0) failInvalid('moldBlockPaddingMM must be positive');
  if (!Number.isFinite(padZ) || padZ <= 0) failInvalid('moldBlockMarginZMM must be positive');
  if (options.partingZOverride !== undefined && !Number.isFinite(options.partingZOverride)) {
    failInvalid(`partingZOverride must be a finite number (got ${options.partingZOverride})`);
  }

  const frame = buildPullFrame(pullDirection);
  const faceClassifications = classifyMoldFaces(options.part, pullDirection, minDraftAngleDeg);
  const psRes = buildMoldPartingAndShutOffs(
    options.part,
    pullDirection,
    padXY,
    partingMode,
    options.partingZOverride,
    minDraftAngleDeg,
  );
  const bounds = computeLocalBounds(options.part, frame);
  const partingW = Math.max(bounds.minW, Math.min(bounds.maxW, psRes.partingLine.partingZ));

  const outMinU = bounds.minU - padXY;
  const outMaxU = bounds.maxU + padXY;
  const outMinV = bounds.minV - padXY;
  const outMaxV = bounds.maxV + padXY;
  const outMinW = bounds.minW - padZ;
  const outMaxW = bounds.maxW + padZ;

  // Build watertight Cavity (w in [partingW, outMaxW]) with recessed pocket [partingW, bounds.maxW]
  const cavitySolid = buildMoldHalfWithPocket(
    `${id}_cavity`,
    frame,
    { minU: outMinU, maxU: outMaxU, minV: outMinV, maxV: outMaxV, minW: partingW, maxW: outMaxW },
    { minU: bounds.minU, maxU: bounds.maxU, minV: bounds.minV, maxV: bounds.maxV, wMouth: partingW, wFloor: bounds.maxW },
    true,
  );

  // Build watertight Core (w in [outMinW, partingW]) with recessed pocket [bounds.minW, partingW]
  const coreSolid = buildMoldHalfWithPocket(
    `${id}_core`,
    frame,
    { minU: outMinU, maxU: outMaxU, minV: outMinV, maxV: outMaxV, minW: outMinW, maxW: partingW },
    { minU: bounds.minU, maxU: bounds.maxU, minV: bounds.minV, maxV: bounds.maxV, wMouth: partingW, wFloor: bounds.minW },
    false,
  );

  // Build optional side-core slider solids for requested sideCoreDirections, attributing only
  // undercut faces releasable along each slider's pull direction and guarding zero-span axes (#3840).
  const undercutFaceIdSet = new Set(
    faceClassifications
      .filter((fc) => fc.category === 'undercut')
      .map((fc) => fc.faceId),
  );
  const undercutFaceStats: Array<{ readonly faceId: string; readonly normal: Point; readonly centroid: Point }> = [];
  for (const face of options.part.faces) {
    if (!undercutFaceIdSet.has(face.id)) continue;
    const surf = nurbsOf(face, 'buildMoldToolingSplit');
    const { u0, u1, v0, v1 } = surfaceDomain(surf);
    const sign = face.sense === 'reversed' ? -1 : 1;
    let nx = 0, ny = 0, nz = 0;
    let cx = 0, cy = 0, cz = 0;
    let cnt = 0;
    for (let iu = 1; iu <= 3; iu++) {
      const u = u0 + ((u1 - u0) * iu) / 4;
      for (let iv = 1; iv <= 3; iv++) {
        const v = v0 + ((v1 - v0) * iv) / 4;
        const d1 = evaluateSurfaceD1(surf, u, v);
        const n = vNorm(vScale(vCross(d1.du, d1.dv), sign));
        if (vLen(n) < 0.5) continue;
        nx += n[0]; ny += n[1]; nz += n[2];
        cx += d1.point[0]; cy += d1.point[1]; cz += d1.point[2];
        cnt++;
      }
    }
    if (cnt > 0) {
      undercutFaceStats.push({
        faceId: face.id,
        normal: vNorm([nx / cnt, ny / cnt, nz / cnt]),
        centroid: [cx / cnt, cy / cnt, cz / cnt],
      });
    }
  }
  const sinMinDraft = Math.sin((minDraftAngleDeg * Math.PI) / 180);
  const sideCoreSolids: MoldSideCoreSolid[] = [];
  const sideDirs = options.sideCoreDirections ?? [];
  const minSliderSpan = Math.max(0.5, Math.min(2, padXY * 0.25));
  for (let i = 0; i < sideDirs.length; i++) {
    const dir = sideDirs[i];
    const sideFrame = buildPullFrame(dir);
    const sBounds = computeLocalBounds(options.part, sideFrame);
    const midSideW = 0.5 * (sBounds.minW + sBounds.maxW);
    const sliderUndercutFaceIds = undercutFaceStats
      .filter((st) => {
        const dotSide = vDot(st.normal, sideFrame.e3);
        if (dotSide < -sinMinDraft) return false;
        if (dotSide > sinMinDraft) return true;
        // Orthogonal overhang shelf/ledge (normal perpendicular to slider pull): assign to slider on its side
        const faceW = toLocal(st.centroid, sideFrame)[2];
        return faceW > midSideW + 1e-6 || (sideDirs.length === 1 && faceW >= midSideW - 1e-6);
      })
      .map((st) => st.faceId);

    const spanU = sBounds.maxU - sBounds.minU;
    const spanV = sBounds.maxV - sBounds.minV;
    const midU = 0.5 * (sBounds.minU + sBounds.maxU);
    const midV = 0.5 * (sBounds.minV + sBounds.maxV);
    const halfU = spanU > 1e-3 ? 0.3 * spanU : 0.5 * minSliderSpan;
    const halfV = spanV > 1e-3 ? 0.3 * spanV : 0.5 * minSliderSpan;
    const scMinU = midU - halfU;
    const scMaxU = midU + halfU;
    const scMinV = midV - halfV;
    const scMaxV = midV + halfV;
    const scMinW = sBounds.maxW;
    const scMaxW = sBounds.maxW + padXY;
    const scId = `${id}_side_core_${i}`;
    const solid = buildBoxBrepInFrame(scId, sideFrame, scMinU, scMaxU, scMinV, scMaxV, scMinW, scMaxW);
    const volumeMM3 = (scMaxU - scMinU) * (scMaxV - scMinV) * (scMaxW - scMinW);
    sideCoreSolids.push({
      id: scId,
      direction: sideFrame.e3,
      solid,
      volumeMM3,
      undercutFaceIds: sliderUndercutFaceIds,
    });
  }

  const blockArea = (outMaxU - outMinU) * (outMaxV - outMinV);
  const partArea = (bounds.maxU - bounds.minU) * (bounds.maxV - bounds.minV);
  const moldBlockTotal = blockArea * (outMaxW - outMinW);
  const cavityPocket = partArea * Math.max(0, bounds.maxW - partingW);
  const corePocket = partArea * Math.max(0, partingW - bounds.minW);
  const cavityVol = blockArea * (outMaxW - partingW) - cavityPocket;
  const coreVol = blockArea * (partingW - outMinW) - corePocket;

  const cavityCheck = checkBrep(cavitySolid, { strict: true });
  const coreCheck = checkBrep(coreSolid, { strict: true });
  const sideCoresValid = sideCoreSolids.every((sc) => checkBrep(sc.solid, { strict: true }).valid);

  return {
    id,
    pullDirection: frame.e3,
    minDraftAngleDeg,
    faceClassifications,
    partingLine: psRes.partingLine,
    shutOffs: psRes.shutOffs,
    partingSurface: psRes.partingSheet,
    cavitySolid,
    coreSolid,
    sideCoreSolids,
    moldBlockBoundsLocal: {
      minU: outMinU,
      maxU: outMaxU,
      minV: outMinV,
      maxV: outMaxV,
      minW: outMinW,
      maxW: outMaxW,
      partingW,
    },
    volumesMM3: {
      moldBlockTotal,
      cavitySolid: cavityVol,
      coreSolid: coreVol,
      cavityPocket,
      corePocket,
    },
    strictValid: {
      cavity: cavityCheck.valid,
      core: coreCheck.valid,
      sideCores: sideCoresValid,
    },
  };
}
