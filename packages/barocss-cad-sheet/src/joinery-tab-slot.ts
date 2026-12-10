import type { Point } from '@barocss/cad/internal/part-kernel';
import type { XY } from '@barocss/cad/internal/part-kernel';
import type { Brep, BrepFace } from '@barocss/cad/internal/part-kernel';
import { curve2, curve3 } from '@barocss/cad/internal/part-kernel';
import {
  intersectSegments,
  locateInRegion,
  paramOf,
  segAt,
  segDistance,
  segEnd,
  segStart,
  type CurveRegion2,
  type CurveSegment2,
} from '@barocss/cad/internal/part-kernel';
import { tessellateBrep } from '@barocss/cad/internal/part-kernel';
import { rayHit, triangleBvh } from '@barocss/cad/internal/part-kernel';
import { booleanTolerancesMM, geometryScaleMM } from '@barocss/cad/internal/part-kernel';
import {
  JOINERY_OVERSHOOT,
  add,
  cross,
  dot,
  edgeByName,
  edgeIncidentFaces,
  extrudedPrism,
  faceByName,
  facePoints,
  finalizeJoineryPart,
  len,
  planarOfFace,
  pointInsideMesh,
  scale,
  snapVec,
  straightEdgeEndpoints,
  sub,
  type JoineryFail,
  type JoineryOps,
  type JoineryPart,
} from './joinery.js';

interface TaggedFaceSegment {
  readonly seg: CurveSegment2;
  readonly loopKind: 'outer' | 'inner';
  readonly edgeName: string;
}

interface PlanarFaceBoundary {
  readonly region: CurveRegion2;
  readonly segments: readonly TaggedFaceSegment[];
  readonly boundaryTol: number;
}

function rectDistSq(x: number, y: number, u0: number, u1: number, v0: number, v1: number): number {
  const dx = x < u0 ? u0 - x : x > u1 ? x - u1 : 0;
  const dy = y < v0 ? v0 - y : y > v1 ? y - v1 : 0;
  return dx * dx + dy * dy;
}

function distSqPointToSegment2(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const qx = a[0] + t * dx, qy = a[1] + t * dy;
  return (p[0] - qx) ** 2 + (p[1] - qy) ** 2;
}

function segmentHitsBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): boolean {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, ax - minX) && clip(dx, maxX - ax) && clip(-dy, ay - minY) && clip(dy, maxY - ay) && t0 <= t1;
}

function lineWithinRectTol(
  a: XY,
  b: XY,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  corners: readonly XY[],
  eps: number,
): boolean {
  const ax = a[0], ay = a[1], bx = b[0], by = b[1];
  if (
    Math.max(ax, bx) < u0 - eps || Math.min(ax, bx) > u1 + eps ||
    Math.max(ay, by) < v0 - eps || Math.min(ay, by) > v1 + eps
  ) {
    return false;
  }
  const eps2 = eps * eps;
  if (rectDistSq(ax, ay, u0, u1, v0, v1) <= eps2 || rectDistSq(bx, by, u0, u1, v0, v1) <= eps2) return true;
  if (segmentHitsBox(ax, ay, bx, by, u0, u1, v0, v1)) return true;
  for (let i = 0; i < corners.length; i++) {
    if (distSqPointToSegment2(corners[i], a, b) <= eps2) return true;
  }
  return false;
}

function refineCurveRectDistSq(
  seg: CurveSegment2,
  lo: number,
  hi: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
): number {
  const phiInv = (Math.sqrt(5) - 1) / 2;
  const distSqAt = (t: number): number => {
    const p = segAt(seg, t);
    return rectDistSq(p[0], p[1], u0, u1, v0, v1);
  };
  let a = lo, b = hi;
  let c = b - phiInv * (b - a), d = a + phiInv * (b - a);
  let fc = distSqAt(c), fd = distSqAt(d);
  for (let iter = 0; iter < 24; iter++) {
    if (fc < fd) {
      b = d; d = c; fd = fc; c = b - phiInv * (b - a); fc = distSqAt(c);
    } else {
      a = c; c = d; fc = fd; d = a + phiInv * (b - a); fd = distSqAt(d);
    }
  }
  return Math.min(fc, fd, distSqAt(0.5 * (a + b)));
}

function segmentWithinRectTol(
  seg: CurveSegment2,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  corners: readonly XY[],
  rectEdges: readonly Extract<CurveSegment2, { kind: 'line' }>[],
  eps: number,
): boolean {
  if (seg.kind === 'line') {
    return lineWithinRectTol(seg.a, seg.b, u0, u1, v0, v1, corners, eps);
  }
  const eps2 = eps * eps;
  if (seg.kind === 'arc') {
    if (
      seg.c[0] + seg.r < u0 - eps || seg.c[0] - seg.r > u1 + eps ||
      seg.c[1] + seg.r < v0 - eps || seg.c[1] - seg.r > v1 + eps
    ) {
      return false;
    }
    const p0 = segStart(seg), p1 = segEnd(seg);
    if (rectDistSq(p0[0], p0[1], u0, u1, v0, v1) <= eps2 || rectDistSq(p1[0], p1[1], u0, u1, v0, v1) <= eps2) {
      return true;
    }
    for (let i = 0; i < corners.length; i++) {
      if (segDistance(seg, corners[i]) <= eps) return true;
    }
    for (const [dx, dy] of [[seg.r, 0], [-seg.r, 0], [0, seg.r], [0, -seg.r]] as const) {
      const card: XY = [seg.c[0] + dx, seg.c[1] + dy];
      const u = Math.min(1, Math.max(0, paramOf(seg, card)));
      const q = segAt(seg, u);
      if (rectDistSq(q[0], q[1], u0, u1, v0, v1) <= eps2) return true;
    }
    for (let i = 0; i < rectEdges.length; i++) {
      if (intersectSegments(rectEdges[i], seg, eps).length > 0) return true;
    }
    return false;
  }

  const N = 128;
  const pts: XY[] = new Array(N + 1);
  const d2: number[] = new Array(N + 1);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxChord = 0;
  for (let i = 0; i <= N; i++) {
    const p = segAt(seg, i / N);
    pts[i] = p;
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
    d2[i] = rectDistSq(p[0], p[1], u0, u1, v0, v1);
    if (d2[i] <= eps2) return true;
    if (i > 0) {
      const ch = Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
      if (ch > maxChord) maxChord = ch;
    }
  }
  const pad = eps + 2 * maxChord;
  if (maxX < u0 - pad || minX > u1 + pad || maxY < v0 - pad || minY > v1 + pad) {
    return false;
  }
  for (let i = 0; i < N; i++) {
    if (lineWithinRectTol(pts[i], pts[i + 1], u0, u1, v0, v1, corners, eps)) return true;
  }
  for (let i = 0; i <= N; i++) {
    const prev = i > 0 ? d2[i - 1] : Infinity;
    const next = i < N ? d2[i + 1] : Infinity;
    if (d2[i] <= prev && d2[i] <= next) {
      const lo = Math.max(0, (i - 1) / N);
      const hi = Math.min(1, (i + 1) / N);
      if (refineCurveRectDistSq(seg, lo, hi, u0, u1, v0, v1) <= eps2) return true;
    }
  }
  for (let i = 0; i < rectEdges.length; i++) {
    if (intersectSegments(rectEdges[i], seg, eps, true).length > 0) return true;
  }
  return false;
}

/** Extracts the trimmed 2D loops of planar `faceB` in `(origin, uB, vB, nB)`. */
function extractPlanarFaceBoundary(
  brepB: Brep,
  faceB: BrepFace,
  faceLabel: string,
  origin: Point,
  uB: Point,
  vB: Point,
  nB: Point,
  fail: JoineryFail,
): PlanarFaceBoundary {
  const loopsById = new Map(brepB.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brepB.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brepB.edges.map(e => [e.id, e]));
  const scalePts: Point[] = [origin];
  for (const lid of faceB.loops) {
    const loop = loopsById.get(lid);
    if (!loop) continue;
    for (const cid of loop.coedges) {
      const edge = edgesById.get(coedgesById.get(cid)?.edge ?? '');
      if (edge) scalePts.push(...edge.curve.controlPoints);
    }
  }
  const tols = booleanTolerancesMM(geometryScaleMM(scalePts));
  const planeSurf = { kind: 'plane' as const, o: origin, n: nB, e1: uB, e2: vB };
  const proj2 = (p: Point): XY => {
    const d = sub(p, origin);
    return [dot(d, uB), dot(d, vB)];
  };

  let outer: CurveSegment2[] | null = null;
  const holes: CurveSegment2[][] = [];
  const segments: TaggedFaceSegment[] = [];

  for (const lid of faceB.loops) {
    const loop = loopsById.get(lid);
    if (!loop || loop.coedges.length === 0) {
      fail('GEOMETRY', `plate B face ${faceLabel} has a degenerate boundary loop`);
    }
    const ring: CurveSegment2[] = [];
    for (const cid of loop.coedges) {
      const coedge = coedgesById.get(cid);
      const edge = coedge && edgesById.get(coedge.edge);
      if (!coedge || !edge) {
        fail('GEOMETRY', `plate B face ${faceLabel} has an incomplete boundary loop`);
      }
      const edgeName = edge.name ?? edge.id;
      const curve = edge.curve;
      const fwd = coedge.sense === 'forward';
      if (curve.degree === 1 && curve.controlPoints.length >= 2) {
        const cp = curve.controlPoints;
        const count = cp.length - 1;
        for (let k = 0; k < count; k++) {
          const p0 = fwd ? cp[k] : cp[count - k];
          const p1 = fwd ? cp[k + 1] : cp[count - 1 - k];
          const a = proj2(p0), b = proj2(p1);
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-12) continue;
          const seg: CurveSegment2 = { kind: 'line', a, b };
          ring.push(seg);
          segments.push({ seg, loopKind: loop.kind, edgeName });
        }
      } else {
        const k3 = curve3(curve, fwd);
        const seg = curve2({ surf: planeSurf }, k3, tols.baseTol);
        ring.push(seg);
        segments.push({ seg, loopKind: loop.kind, edgeName });
      }
    }
    if (ring.length === 0) {
      fail('GEOMETRY', `plate B face ${faceLabel} has an empty boundary loop`);
    }
    if (loop.kind === 'outer') {
      if (outer !== null) {
        fail('GEOMETRY', `plate B face ${faceLabel} has multiple outer boundary loops`);
      }
      outer = ring;
    } else {
      holes.push(ring);
    }
  }

  if (!outer) {
    fail('GEOMETRY', `plate B face ${faceLabel} is missing an outer boundary loop`);
  }
  return {
    region: { outer, holes },
    segments,
    boundaryTol: tols.vertexMergeTol,
  };
}

/** Verifies the clearance-expanded slot footprint lies strictly inside the trimmed planar face (away from outer and inner loops). */
function assertSlotInsideFaceBoundary(
  slotNumber: number,
  faceLabel: string,
  slotU0: number,
  slotU1: number,
  slotV0: number,
  slotV1: number,
  boundary: PlanarFaceBoundary,
  fail: JoineryFail,
): void {
  const { region, segments, boundaryTol } = boundary;
  const corners: readonly XY[] = [
    [slotU0, slotV0],
    [slotU1, slotV0],
    [slotU1, slotV1],
    [slotU0, slotV1],
  ];
  const rectEdges: readonly Extract<CurveSegment2, { kind: 'line' }>[] = [
    { kind: 'line', a: corners[0], b: corners[1] },
    { kind: 'line', a: corners[1], b: corners[2] },
    { kind: 'line', a: corners[2], b: corners[3] },
    { kind: 'line', a: corners[3], b: corners[0] },
  ];

  for (let i = 0; i < segments.length; i++) {
    const item = segments[i];
    if (segmentWithinRectTol(item.seg, slotU0, slotU1, slotV0, slotV1, corners, rectEdges, boundaryTol)) {
      if (item.loopKind === 'outer') {
        fail(
          'GEOMETRY',
          `[SLOT_OUTSIDE_FACE] slot ${slotNumber} clearance-expanded footprint touches or crosses the outer boundary (${item.edgeName}) of plate B face ${faceLabel}`,
        );
      }
      fail(
        'GEOMETRY',
        `[SLOT_OUTSIDE_FACE] slot ${slotNumber} clearance-expanded footprint touches or crosses an inner boundary (${item.edgeName}) of plate B face ${faceLabel}`,
      );
    }
  }

  const center: XY = [0.5 * (slotU0 + slotU1), 0.5 * (slotV0 + slotV1)];
  const allInside =
    locateInRegion(center, region, boundaryTol) === 'in' &&
    corners.every(corner => locateInRegion(corner, region, boundaryTol) === 'in');
  if (!allInside) {
    const inOuter = locateInRegion(center, { outer: region.outer, holes: [] }, boundaryTol) === 'in';
    if (inOuter) {
      fail(
        'GEOMETRY',
        `[SLOT_OUTSIDE_FACE] slot ${slotNumber} clearance-expanded footprint lies inside an inner boundary of plate B face ${faceLabel}`,
      );
    }
    fail(
      'GEOMETRY',
      `[SLOT_OUTSIDE_FACE] slot ${slotNumber} clearance-expanded footprint lies outside the outer boundary of plate B face ${faceLabel}`,
    );
  }
}

export interface TabAndSlotInput {
  readonly plateA: JoineryPart;
  readonly edge: string;
  readonly plateB: JoineryPart;
  readonly face: string;
  readonly length: number;
  readonly height: number;
  readonly count?: number;
  readonly pitch?: number;
  readonly edgeOffset: number;
  readonly clearance: number;
  readonly through: boolean;
  readonly slotDepth?: number;
  readonly at: string;
}

/** Executes parametric Tab & Slot joinery across two mating plates, returning `[updatedPlateA, updatedPlateB]`. */
export function executeTabAndSlot(
  input: TabAndSlotInput,
  ops: JoineryOps,
  fail: JoineryFail,
): readonly [JoineryPart, JoineryPart] {
  const { plateA, plateB, length, height, edgeOffset, clearance, through, slotDepth, at } = input;
  const brepA = ops.brepOf(plateA, `${at}_a`);
  const brepB = ops.brepOf(plateB, `${at}_b`);

  const edgeA = edgeByName(brepA, input.edge, fail);
  const [p0, p1] = straightEdgeEndpoints(edgeA, `edge ${input.edge}`, fail);
  const faceB = faceByName(brepB, input.face, fail);
  const planeB = planarOfFace(faceB, `face ${input.face}`, fail);

  const incident = edgeIncidentFaces(brepA, edgeA.id);
  if (incident.length !== 2) fail('GEOMETRY', `edge ${input.edge} must belong cleanly to two planar faces`);
  const g0 = planarOfFace(incident[0].face, incident[0].face.name ?? incident[0].face.id, fail);
  const g1 = planarOfFace(incident[1].face, incident[1].face.name ?? incident[1].face.id, fail);

  // Choose the end-wall face on Plate A whose outward normal opposes Plate B's mating face normal.
  const d0 = dot(g0.n, planeB.n), d1 = dot(g1.n, planeB.n);
  const wallIdx = d0 <= d1 ? 0 : 1;
  const wallFace = incident[wallIdx].face;
  const nWall = snapVec(wallIdx === 0 ? g0.n : g1.n);
  if (!(dot(nWall, planeB.n) < -1e-3)) {
    fail('GEOMETRY', `[PLATES_DO_NOT_MATE] plate A's edge wall (${wallFace.name ?? wallFace.id}) does not face plate B's mating face ${input.face}`);
  }

  const edgeVec = sub(p1, p0);
  const Le = len(edgeVec);
  const u = snapVec(edgeVec);
  const m = nWall;
  let wPerp = snapVec(cross(m, u));

  const wallPts = facePoints(brepA, wallFace.id);
  let wMin = Infinity, wMax = -Infinity;
  for (const pt of wallPts) {
    const w = dot(sub(pt, p0), wPerp);
    if (w < wMin) wMin = w;
    if (w > wMax) wMax = w;
  }
  const T_A = wMax - wMin;
  if (!(T_A > 1e-4)) fail('GEOMETRY', 'plate A edge face has zero thickness');
  // Shift origin onto the w = 0 side of the wall so local w spans [0, T_A].
  if (Math.abs(wMin) > 1e-6 && Math.abs(wMax) <= 1e-6) {
    wPerp = scale(wPerp, -1);
    wMin = -wMax;
    wMax = -wMin;
  }
  const edgeOrigin: Point = add(p0, scale(wPerp, wMin));

  // Verify material lies behind wallFace (-m) and compute a safe anchor depth inside Plate A.
  const meshA = tessellateBrep(brepA, { segmentsPerQuarter: 4 });
  const bvhA = triangleBvh(meshA.positions, meshA.indices);
  const probeMid = add(add(edgeOrigin, scale(u, 0.5 * Le)), scale(wPerp, 0.5 * T_A));
  let anchor = Math.min(Math.max(0.5, 0.25 * T_A), 2.0);
  while (anchor > 0.05 && !pointInsideMesh(meshA, bvhA, add(probeMid, scale(m, -anchor)))) {
    anchor *= 0.5;
  }
  if (!pointInsideMesh(meshA, bvhA, add(probeMid, scale(m, -Math.min(anchor, 0.05))))) {
    // Try flipping wPerp if vertex projection had an off-edge chamfer
    fail('GEOMETRY', `[PLATES_DO_NOT_MATE] cannot verify plate A interior behind edge ${input.edge}`);
  }

  // Verify alignment between edgeOrigin and Plate B's mating plane.
  const dPlane = dot(sub(edgeOrigin, planeB.o), planeB.n);
  if (dPlane > height - 1e-4 || dPlane < -height * 2) {
    fail('GEOMETRY', `[PLATES_DO_NOT_MATE] plate A edge is separated from plate B face by ${dPlane.toFixed(2)} mm (tab height ${height} mm)`);
  }

  // Distribute tabs evenly along [edgeOffset, Le - edgeOffset].
  const usable = Le - 2 * edgeOffset;
  if (usable < length - 1e-6) {
    fail('PARAMETER', `[TABS_DO_NOT_FIT] edge length ${Le.toFixed(2)} mm with edgeOffset ${edgeOffset} mm cannot fit a ${length} mm tab`);
  }

  let starts: number[];
  if (input.count !== undefined && input.pitch === undefined) {
    const count = input.count;
    if (count === 1) {
      starts = [(Le - length) / 2];
    } else {
      if (count * length > usable + 1e-6) {
        fail('PARAMETER', `[TABS_DO_NOT_FIT] ${count} tabs of length ${length} mm exceed usable span ${usable.toFixed(2)} mm`);
      }
      const actualPitch = (usable - length) / (count - 1);
      if (actualPitch <= length + 1e-6) {
        fail('PARAMETER', `[TABS_OVERLAP] spacing ${actualPitch.toFixed(2)} mm leaves no gap between ${length} mm tabs`);
      }
      starts = Array.from({ length: count }, (_, i) => edgeOffset + i * actualPitch);
    }
  } else if (input.count === undefined && input.pitch !== undefined) {
    const pitch = input.pitch;
    if (pitch <= length + 1e-6) {
      fail('PARAMETER', `[TABS_OVERLAP] pitch (${pitch} mm) must exceed tab length (${length} mm)`);
    }
    const count = 1 + Math.floor((usable - length + 1e-6) / pitch);
    if (count < 1) {
      fail('PARAMETER', `[TABS_DO_NOT_FIT] no ${length} mm tab fits inside usable span ${usable.toFixed(2)} mm`);
    }
    const span = (count - 1) * pitch + length;
    const s0 = edgeOffset + (usable - span) / 2;
    starts = Array.from({ length: count }, (_, i) => s0 + i * pitch);
  } else if (input.count !== undefined && input.pitch !== undefined) {
    const { count, pitch } = input;
    if (pitch <= length + 1e-6) {
      fail('PARAMETER', `[TABS_OVERLAP] pitch (${pitch} mm) must exceed tab length (${length} mm)`);
    }
    const span = (count - 1) * pitch + length;
    if (span > usable + 1e-6) {
      fail('PARAMETER', `[TABS_DO_NOT_FIT] ${count} tabs at ${pitch} mm pitch (${span.toFixed(2)} mm) exceed usable span ${usable.toFixed(2)} mm`);
    }
    starts = Array.from({ length: count }, (_, i) => edgeOffset + i * pitch);
  } else {
    const pitch = 2 * length;
    const count = Math.max(1, 1 + Math.floor((usable - length + 1e-6) / pitch));
    const span = (count - 1) * pitch + length;
    const s0 = edgeOffset + (usable - span) / 2;
    starts = Array.from({ length: count }, (_, i) => s0 + i * pitch);
  }

  // Frame on Plate B's face for cutting matching normal-wall slots.
  const nB = snapVec(planeB.n);
  const inB = scale(nB, -1);
  const uProj = sub(u, scale(nB, dot(u, nB)));
  const uB = snapVec(len(uProj) > 1e-6 ? uProj : cross(nB, [0, 0, 1]));
  const vB = snapVec(cross(nB, uB));

  // Phase 1: plan all tab/slot footprints and validate every guard before mutating either solid.
  const plans = starts.map((s0, i) => {
    const s1 = s0 + length;
    const tabPoly: XY[] = [
      [s0, 0],
      [s1, 0],
      [s1, T_A],
      [s0, T_A],
    ];

    // Compute slot shadow on face B across the tab portion that enters Plate B.
    const corners: Point[] = [];
    for (const ss of [s0, s1]) {
      for (const ww of [0, T_A]) {
        for (const mm of [Math.max(0, dPlane), height]) {
          corners.push(add(edgeOrigin, add(scale(u, ss), add(scale(wPerp, ww), scale(m, mm)))));
        }
      }
    }
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity, maxDepth = 0;
    for (const c of corners) {
      const rel = sub(c, planeB.o);
      const uu = dot(rel, uB), vv = dot(rel, vB), dd = dot(rel, inB);
      if (uu < uMin) uMin = uu;
      if (uu > uMax) uMax = uu;
      if (vv < vMin) vMin = vv;
      if (vv > vMax) vMax = vv;
      if (dd > maxDepth) maxDepth = dd;
    }

    const slotU0 = uMin - clearance, slotU1 = uMax + clearance;
    const slotV0 = vMin - clearance, slotV1 = vMax + clearance;
    const slotPoly: XY[] = [
      [slotU0, slotV0],
      [slotU1, slotV0],
      [slotU1, slotV1],
      [slotU0, slotV1],
    ];
    const slotCenter = add(planeB.o, add(scale(uB, 0.5 * (uMin + uMax)), scale(vB, 0.5 * (vMin + vMax))));
    return { i, s0, tabPoly, slotPoly, slotU0, slotU1, slotV0, slotV1, maxDepth, slotCenter };
  });

  // Verify clearance-expanded slot cut footprints leave a strictly positive material web between adjacent slots.
  const SLOT_WEB_TOL = 1e-6;
  const fmtMm = (v: number): number => Number((Math.abs(v) <= 1e-9 ? 0 : v).toFixed(4));
  for (let i = 0; i < plans.length - 1; i++) {
    const a = plans[i], b = plans[i + 1];
    const gapU = Math.max(b.slotU0 - a.slotU1, a.slotU0 - b.slotU1);
    const gapV = Math.max(b.slotV0 - a.slotV1, a.slotV0 - b.slotV1);
    const web = Math.max(gapU, gapV);
    if (web <= SLOT_WEB_TOL) {
      const effectivePitch = b.s0 - a.s0;
      const reportedWeb = Math.abs(web) <= SLOT_WEB_TOL ? 0 : web;
      fail(
        'PARAMETER',
        `[SLOTS_OVERLAP] clearance-expanded slots touch or overlap at pitch ${fmtMm(effectivePitch)} mm (tab length ${fmtMm(length)} mm, clearance ${fmtMm(clearance)} mm, remaining web ${fmtMm(reportedWeb)} mm): reduce tab length or clearance, or increase pitch`,
      );
    }
  }

  const faceBoundary = extractPlanarFaceBoundary(brepB, faceB, input.face, planeB.o, uB, vB, nB, fail);
  for (const plan of plans) {
    assertSlotInsideFaceBoundary(
      plan.i + 1,
      input.face,
      plan.slotU0,
      plan.slotU1,
      plan.slotV0,
      plan.slotV1,
      faceBoundary,
      fail,
    );
  }

  const meshB = tessellateBrep(brepB, { segmentsPerQuarter: 4 });
  const bvhB = triangleBvh(meshB.positions, meshB.indices);

  const slotDepths: number[] = [];
  for (const plan of plans) {
    const entryHit = rayHit(bvhB, add(plan.slotCenter, scale(nB, 0.5)), inB, 1e-4);
    if (!Number.isFinite(entryHit) || Math.abs(entryHit - 0.5) > 0.05) {
      fail('GEOMETRY', `[SLOT_OUTSIDE_FACE] tab ${plan.i + 1} does not land inside plate B face ${input.face}`);
    }
    // Probe local Plate B thickness along inB from just inside the mating face.
    const stepIn = 0.02;
    const backHit = rayHit(bvhB, add(plan.slotCenter, scale(inB, stepIn)), inB, 1e-4);
    if (!Number.isFinite(backHit)) {
      fail('GEOMETRY', `[SLOT_OUTSIDE_FACE] cannot measure plate B thickness beneath slot ${plan.i + 1}`);
    }
    const T_B = stepIn + backHit;

    if (!through) {
      if (slotDepth! >= T_B - 1e-4) {
        fail('PARAMETER', `[SLOT_TOO_DEEP] blind slotDepth (${slotDepth} mm) must be strictly less than plate B thickness (${T_B.toFixed(2)} mm)`);
      }
      if (plan.maxDepth > slotDepth! + 1e-5) {
        fail('PARAMETER', `[TAB_EXCEEDS_SLOT] tab protrusion (${plan.maxDepth.toFixed(2)} mm) exceeds blind slotDepth (${slotDepth} mm)`);
      }
    }
    slotDepths.push(through ? T_B + JOINERY_OVERSHOOT : slotDepth!);
  }

  // Phase 2: apply tab unions and slot differences only after every slot footprint and depth check succeeds.
  let curA = plateA.solid;
  let curB = plateB.solid;
  const z0 = -JOINERY_OVERSHOOT;

  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    const tabTool = extrudedPrism(plan.tabPoly, -anchor, height, edgeOrigin, u, wPerp, m, `${at}_tab${i}`, ops);
    curA = ops.boolean(curA, tabTool, 'union', `${at}_u${i}`);

    const slotTool = extrudedPrism(plan.slotPoly, z0, slotDepths[i], planeB.o, uB, vB, inB, `${at}_slot${i}`, ops);
    curB = ops.boolean(curB, slotTool, 'difference', `${at}_d${i}`);
  }

  return [
    finalizeJoineryPart(curA, plateA, `${at}/0`, ops, fail),
    finalizeJoineryPart(curB, plateB, `${at}/1`, ops, fail),
  ];
}
