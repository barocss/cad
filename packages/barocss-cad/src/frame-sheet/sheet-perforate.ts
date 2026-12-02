import { faceGeometry } from '../brep/analytic-boolean.js';
import { type AnalyticSurfaceDescriptor } from '../brep/analytic-descriptor.js';
import { lineCurve, type Brep, type BrepFace, type BrepVertex } from '../brep/brep-core.js';
import { pointInPolygon, regionArea, sampleRing, type CurveRegion2, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import { baseName } from '../brep/polyhedral-boolean.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { dot, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Surface } from '../types.js';
import type { SheetPerforationPattern, SheetPerforationReport, SheetReport } from './sheet-metal.js';
import {
  applyBrepSurgery,
  arcCurve3D,
  orientLoopUses,
  planeSurfaceForPoints,
  ruledArcCylinderSurface,
  resolveSheetSkinPair,
  to2D,
  to3D,
  VertexPool,
  type Frame3D,
} from './sheet-path-utils.js';

export type PerforateFail = (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY' | 'REFERENCE' | 'CAPABILITY', msg: string) => never;

export interface SheetPerforateInput {
  readonly id: string;
  readonly targetBrep: Brep;
  readonly targetSheet: SheetReport;
  readonly faceName: string;
  readonly boundaryRegions?: readonly CurveRegion2[];
  readonly boundaryFrame?: Frame3D;
  readonly pattern: SheetPerforationPattern;
  readonly holeSize: number;
  readonly slotLength?: number;
  readonly pitch: number;
  readonly pitchY?: number;
  readonly margin: number;
  readonly bendMargin?: number;
  readonly angleDeg: number;
  readonly fail: PerforateFail;
}

export interface SheetPerforateResult {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly holeCount: number;
}

type HoleShape =
  | { readonly kind: 'round'; readonly center: XY; readonly radius: number; readonly pts: readonly XY[] }
  | { readonly kind: 'square'; readonly center: XY; readonly half: number; readonly angleRad: number; readonly corners: readonly XY[]; readonly pts: readonly XY[] }
  | { readonly kind: 'hex'; readonly center: XY; readonly circumR: number; readonly angleRad: number; readonly corners: readonly XY[]; readonly pts: readonly XY[] }
  | {
      readonly kind: 'slotted';
      readonly center: XY;
      readonly cPos: XY;
      readonly cNeg: XY;
      readonly radius: number;
      readonly uAxis: XY;
      readonly vAxis: XY;
      readonly corners: readonly [XY, XY, XY, XY];
      readonly pts: readonly XY[];
    };

interface Loop2DData {
  readonly poly: XY[];
  readonly segs: readonly { readonly a: XY; readonly b: XY }[];
}

function pointSegDist(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function distToSegs(p: XY, segs: readonly { readonly a: XY; readonly b: XY }[]): number {
  let best = Infinity;
  for (const s of segs) {
    const d = pointSegDist(p, s.a, s.b);
    if (d < best) best = d;
  }
  return best;
}

function pointToHoleSignedDist(p: XY, hole: HoleShape): number {
  if (hole.kind === 'round') {
    return Math.hypot(p[0] - hole.center[0], p[1] - hole.center[1]) - hole.radius;
  }
  if (hole.kind === 'slotted') {
    return pointSegDist(p, hole.cNeg, hole.cPos) - hole.radius;
  }
  const corners = hole.corners;
  const inside = pointInPolygon(p, corners);
  let best = Infinity;
  for (let i = 0; i < corners.length; i++) {
    const d = pointSegDist(p, corners[i], corners[(i + 1) % corners.length]);
    if (d < best) best = d;
  }
  return inside ? -best : best;
}

function extractFaceLoopsAndBends(
  brep: Brep,
  face: BrepFace,
  frame: Frame3D,
  bendFaceNames: ReadonlySet<string>,
): {
  readonly outer: Loop2DData;
  readonly holes: readonly Loop2DData[];
  readonly allSegs: readonly { readonly a: XY; readonly b: XY }[];
  readonly bendSegs: readonly { readonly a: XY; readonly b: XY }[];
} {
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const loopToFace = new Map(brep.loops.map(l => [l.id, brep.faces.find(f => f.id === l.face)!]));
  const edgeToFaces = new Map<string, BrepFace[]>();
  for (const ce of brep.coedges) {
    const f = loopToFace.get(ce.loop);
    if (!f) continue;
    const arr = edgeToFaces.get(ce.edge) ?? [];
    if (!arr.some(x => x.id === f.id)) arr.push(f);
    edgeToFaces.set(ce.edge, arr);
  }

  const bendSegs: { a: XY; b: XY }[] = [];
  const allSegs: { a: XY; b: XY }[] = [];

  const isBendEdge = (edgeId: string): boolean => {
    const owners = edgeToFaces.get(edgeId) ?? [];
    for (const owner of owners) {
      if (owner.id === face.id) continue;
      const bn = baseName(owner.name ?? owner.id);
      if (bendFaceNames.has(bn)) return true;
      const g = faceGeometry(owner);
      if (g.kind === 'cylinder' && Math.abs(dot(g.a, frame.normal)) < 1e-3) return true;
      if (g.kind === 'plane' && dot(g.n, frame.normal) > 0.999) return true;
    }
    return false;
  };

  const sampleLoop = (loopId: string): Loop2DData => {
    const l = loops.get(loopId)!;
    const poly: XY[] = [];
    const segs: { a: XY; b: XY }[] = [];
    for (const cid of l.coedges) {
      const ce = coedges.get(cid)!;
      const edge = edges.get(ce.edge)!;
      const [t0, t1] = curveDomain(edge.curve);
      const isLine = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2;
      const steps = isLine ? 1 : 24;
      let prev = to2D(frame, evaluateCurve(edge.curve, ce.sense === 'forward' ? t0 : t1));
      const bend = isBendEdge(edge.id);
      for (let k = 1; k <= steps; k++) {
        const u = ce.sense === 'forward' ? t0 + ((t1 - t0) * k) / steps : t1 - ((t1 - t0) * k) / steps;
        const curr = to2D(frame, evaluateCurve(edge.curve, u));
        poly.push(prev);
        const seg = { a: prev, b: curr };
        segs.push(seg);
        allSegs.push(seg);
        if (bend) bendSegs.push(seg);
        prev = curr;
      }
    }
    return { poly, segs };
  };

  const outerId = face.loops.find(id => loops.get(id)?.kind === 'outer');
  if (!outerId) {
    return { outer: { poly: [], segs: [] }, holes: [], allSegs: [], bendSegs: [] };
  }
  const outer = sampleLoop(outerId);
  const holes = face.loops.filter(id => loops.get(id)?.kind === 'inner').map(sampleLoop);
  return { outer, holes, allSegs, bendSegs };
}

function insideLoopData(pt: XY, outer: Loop2DData, holes: readonly Loop2DData[]): boolean {
  if (!pointInPolygon(pt, outer.poly)) return false;
  for (const h of holes) {
    if (pointInPolygon(pt, h.poly)) return false;
  }
  return true;
}

function mapCurveRegionsToFrame(
  regions: readonly CurveRegion2[],
  srcFrame: Frame3D,
  dstFrame: Frame3D,
): {
  readonly polygons: readonly { readonly outer: Loop2DData; readonly holes: readonly Loop2DData[] }[];
  readonly allSegs: readonly { readonly a: XY; readonly b: XY }[];
  readonly allSamplePts: readonly XY[];
  readonly totalArea: number;
} {
  const flipped = dot(srcFrame.normal, dstFrame.normal) < 0;
  const ringToLoopData = (ring: readonly CurveSegment2[]): Loop2DData => {
    const ptsSrc = sampleRing(ring, Math.PI / 24);
    const ptsDst = ptsSrc.map(p => to2D(dstFrame, to3D(srcFrame, p, 0)));
    if (flipped) ptsDst.reverse();
    const segs: { a: XY; b: XY }[] = [];
    for (let i = 0; i < ptsDst.length; i++) {
      segs.push({ a: ptsDst[i], b: ptsDst[(i + 1) % ptsDst.length] });
    }
    return { poly: ptsDst, segs };
  };

  const allSegs: { a: XY; b: XY }[] = [];
  const allSamplePts: XY[] = [];
  const polygons: { outer: Loop2DData; holes: Loop2DData[] }[] = [];
  let totalArea = 0;

  for (const reg of regions) {
    totalArea += Math.abs(regionArea(reg));
    const outer = ringToLoopData(reg.outer);
    const holes = reg.holes.map(ringToLoopData);
    polygons.push({ outer, holes });
    allSegs.push(...outer.segs);
    allSamplePts.push(...outer.poly);
    for (const h of holes) {
      allSegs.push(...h.segs);
      allSamplePts.push(...h.poly);
    }
  }
  return { polygons, allSegs, allSamplePts, totalArea };
}

/**
 * Perforate a planar sheet-metal face strictly inside the sheet face and optional closed sketch/profile boundary
 * with margin and bend-zone clearances, inserting exact B-rep hole walls cleanly in one atomic surgery.
 */
export function buildSheetPerforate(input: SheetPerforateInput): SheetPerforateResult {
  const {
    id,
    targetBrep,
    targetSheet,
    faceName,
    boundaryRegions,
    boundaryFrame,
    pattern,
    holeSize,
    slotLength: rawSlotLength,
    pitch,
    pitchY: rawPitchY,
    margin,
    bendMargin: rawBendMargin,
    angleDeg,
    fail,
  } = input;

  if (pattern !== 'hex' && pattern !== 'round' && pattern !== 'square' && pattern !== 'slotted') {
    fail('INPUT', 'perforation pattern must be hex, round, square, or slotted');
  }
  if (!(holeSize > 0) || !Number.isFinite(holeSize)) {
    fail('PARAMETER', 'perforation holeSize must be finite and greater than 0 mm');
  }
  if (!(pitch > 0) || !Number.isFinite(pitch)) {
    fail('PARAMETER', 'perforation pitch must be finite and greater than 0 mm');
  }
  if (rawPitchY !== undefined && (!(rawPitchY > 0) || !Number.isFinite(rawPitchY))) {
    fail('PARAMETER', 'perforation pitchY must be finite and greater than 0 mm');
  }
  if (!(margin >= 0) || !Number.isFinite(margin)) {
    fail('PARAMETER', 'perforation margin must be finite and >= 0 mm');
  }
  const bendMargin = rawBendMargin ?? margin;
  if (!(bendMargin >= 0) || !Number.isFinite(bendMargin)) {
    fail('PARAMETER', 'perforation bendMargin must be finite and >= 0 mm');
  }
  if (!Number.isFinite(angleDeg)) {
    fail('PARAMETER', 'perforation angle must be a finite number of degrees');
  }

  let slotLength = rawSlotLength;
  if (pattern === 'slotted') {
    if (rawSlotLength === undefined) {
      slotLength = holeSize * 2;
    } else if (!(rawSlotLength > holeSize) || !Number.isFinite(rawSlotLength)) {
      fail('PARAMETER', `slotted perforation slotLength (${rawSlotLength} mm) must be strictly greater than holeSize (${holeSize} mm)`);
    }
  }

  // Validate pitch maintains positive solid web between adjacent holes.
  const minWeb = 1e-3;
  const effectivePitchY = rawPitchY ?? (pattern === 'hex' ? (pitch * Math.sqrt(3)) / 2 : pitch);
  if (pattern === 'round' || pattern === 'square') {
    if (pitch <= holeSize + minWeb || effectivePitchY <= holeSize + minWeb) {
      fail('PARAMETER', `[PERFORATE_PITCH_TOO_SMALL] pitch (${pitch} mm) must exceed holeSize (${holeSize} mm) to maintain positive solid material between holes`);
    }
  } else if (pattern === 'slotted') {
    if (pitch <= slotLength! + minWeb || effectivePitchY <= holeSize + minWeb) {
      fail('PARAMETER', `[PERFORATE_PITCH_TOO_SMALL] pitch (${pitch} × ${effectivePitchY} mm) must exceed slotted dimensions (${slotLength} × ${holeSize} mm)`);
    }
  } else if (pattern === 'hex') {
    // Pointy-top hexagon: across-flats = holeSize along 0°, 60°, 120° axes.
    const rowClear = pitch - holeSize;
    const minNeighborDist = Math.hypot(pitch / 2, effectivePitchY);
    if (rowClear <= minWeb || minNeighborDist <= holeSize + minWeb || effectivePitchY <= holeSize * (Math.sqrt(3) / 2) + minWeb) {
      fail('PARAMETER', `[PERFORATE_PITCH_TOO_SMALL] hex pitch (${pitch} mm) must exceed holeSize (${holeSize} mm) to preserve positive honeycomb web`);
    }
  }

  const T = targetSheet.thickness;
  const { face: fTop, opposite: fBot, frame: fFrame } = resolveSheetSkinPair(targetBrep, faceName, T, fail);

  const bendFaceNames = new Set<string>();
  for (const b of targetSheet.bends) {
    bendFaceNames.add(baseName(b.inner));
    bendFaceNames.add(baseName(b.outer));
  }

  const topLoops = extractFaceLoopsAndBends(targetBrep, fTop, fFrame, bendFaceNames);
  const botLoops = extractFaceLoopsAndBends(targetBrep, fBot, fFrame, bendFaceNames);
  if (!topLoops.outer.poly.length || !botLoops.outer.poly.length) {
    fail('GEOMETRY', `[PERFORATE_INVALID_BOUNDARY] face ${faceName} does not have closed outer loops`);
  }

  // Validate optional sketch / profile boundary cleanly.
  let activePolys: readonly { readonly outer: Loop2DData; readonly holes: readonly Loop2DData[] }[] | null = null;
  let boundarySegs: readonly { readonly a: XY; readonly b: XY }[] = [];

  if (boundaryRegions !== undefined) {
    const bFrame = boundaryFrame ?? fFrame;
    if (Math.abs(dot(bFrame.normal, fFrame.normal)) < 1 - 1e-4) {
      fail('GEOMETRY', `[PERFORATE_INVALID_BOUNDARY] perforation boundary plane must be parallel to face ${faceName}`);
    }
    if (!boundaryRegions.length) {
      fail('GEOMETRY', '[PERFORATE_INVALID_BOUNDARY] perforation boundary sketch has no closed regions');
    }
    const mapped = mapCurveRegionsToFrame(boundaryRegions, bFrame, fFrame);
    if (!(mapped.totalArea > 1e-4)) {
      fail('GEOMETRY', '[PERFORATE_INVALID_BOUNDARY] perforation boundary area is degenerate');
    }
    // Verify boundary perimeter itself lies inside both top and bottom sheet skin faces (no overhanging notches).
    const faceBoundaryTol = 0.05;
    for (const pt of mapped.allSamplePts) {
      if (
        !insideLoopData(pt, topLoops.outer, topLoops.holes)
        || !insideLoopData(pt, botLoops.outer, botLoops.holes)
        || distToSegs(pt, topLoops.allSegs) < faceBoundaryTol - 1e-6
        || distToSegs(pt, botLoops.allSegs) < faceBoundaryTol - 1e-6
      ) {
        fail('GEOMETRY', `[PERFORATE_BOUNDARY_OFF_FACE] perforation boundary extends outside ${faceName} or across its edges/holes`);
      }
    }
    activePolys = mapped.polygons;
    boundarySegs = mapped.allSegs;
  }

  // Compute search bounding box in face 2D frame around the active region.
  const bboxPts = boundarySegs.length ? boundarySegs.flatMap(s => [s.a, s.b]) : topLoops.outer.poly;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of bboxPts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const center0: XY = [(minX + maxX) / 2, (minY + maxY) / 2];
  const angleRad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(angleRad), sinA = Math.sin(angleRad);
  const uAxis: XY = [cosA, sinA];
  const vAxis: XY = [-sinA, cosA];

  // Rotate bounding box corners into aligned lattice coordinates (u, v) centered at center0.
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]] as const) {
    const dx = p[0] - center0[0], dy = p[1] - center0[1];
    const u = dx * cosA + dy * sinA;
    const v = -dx * sinA + dy * cosA;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const rowStep = effectivePitchY;
  const colStep = pitch;
  const maxCols = Math.ceil((maxU - minU) / colStep) + 2;
  const maxRows = Math.ceil((maxV - minV) / rowStep) + 2;
  if (maxCols * maxRows > 25000) {
    fail('PARAMETER', `[PERFORATE_PITCH_TOO_SMALL] grid density (${maxCols}×${maxRows}) exceeds perforation budget`);
  }

  const iLo = Math.floor(minU / colStep) - 1;
  const iHi = Math.ceil(maxU / colStep) + 1;
  const jLo = Math.floor(minV / rowStep) - 1;
  const jHi = Math.ceil(maxV / rowStep) + 1;

  const sketchClear = Math.max(margin, 0.05);
  const faceClear = Math.max(margin, 0.05);
  const oppClear = 0.05;
  const bendClear = Math.max(bendMargin, 0.05);
  const allBendSegs = [...topLoops.bendSegs, ...botLoops.bendSegs];
  const boundaryVerts = boundarySegs.map(s => s.a);
  const topVerts = topLoops.allSegs.map(s => s.a);
  const botVerts = botLoops.allSegs.map(s => s.a);
  const bendVerts = allBendSegs.flatMap(s => [s.a, s.b]);

  const makeCandidate = (cx: number, cy: number): HoleShape => {
    if (pattern === 'round') {
      const r = holeSize / 2;
      const pts: XY[] = [];
      for (let k = 0; k < 24; k++) {
        const a = (2 * Math.PI * k) / 24;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
      return { kind: 'round', center: [cx, cy], radius: r, pts };
    }
    if (pattern === 'square') {
      const half = holeSize / 2;
      const localCorners: [number, number][] = [[-half, -half], [half, -half], [half, half], [-half, half]];
      const corners = localCorners.map(([lu, lv]): XY => [
        cx + lu * cosA - lv * sinA,
        cy + lu * sinA + lv * cosA,
      ]);
      const pts: XY[] = [];
      for (let i = 0; i < 4; i++) {
        const a = corners[i], b = corners[(i + 1) % 4];
        pts.push(a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      }
      return { kind: 'square', center: [cx, cy], half, angleRad, corners, pts };
    }
    if (pattern === 'hex') {
      const circumR = holeSize / Math.sqrt(3);
      // Pointy-top: vertices start at angle 30° so flat edge normals align at 0°, 60°, 120°...
      const corners: XY[] = [];
      for (let k = 0; k < 6; k++) {
        const a = angleRad + Math.PI / 6 + (k * Math.PI) / 3;
        corners.push([cx + circumR * Math.cos(a), cy + circumR * Math.sin(a)]);
      }
      const pts: XY[] = [];
      for (let i = 0; i < 6; i++) {
        const a = corners[i], b = corners[(i + 1) % 6];
        pts.push(a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      }
      return { kind: 'hex', center: [cx, cy], circumR, angleRad, corners, pts };
    }
    const r = holeSize / 2;
    const halfSpan = (slotLength! - holeSize) / 2;
    const cPos: XY = [cx + halfSpan * uAxis[0], cy + halfSpan * uAxis[1]];
    const cNeg: XY = [cx - halfSpan * uAxis[0], cy - halfSpan * uAxis[1]];
    const p0: XY = [cPos[0] - r * vAxis[0], cPos[1] - r * vAxis[1]];
    const p1: XY = [cPos[0] + r * vAxis[0], cPos[1] + r * vAxis[1]];
    const p2: XY = [cNeg[0] + r * vAxis[0], cNeg[1] + r * vAxis[1]];
    const p3: XY = [cNeg[0] - r * vAxis[0], cNeg[1] - r * vAxis[1]];
    const pts: XY[] = [];
    for (let k = 0; k <= 8; k++) {
      const a = angleRad - Math.PI / 2 + (Math.PI * k) / 8;
      pts.push([cPos[0] + r * Math.cos(a), cPos[1] + r * Math.sin(a)]);
    }
    pts.push([(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2]);
    for (let k = 0; k <= 8; k++) {
      const a = angleRad + Math.PI / 2 + (Math.PI * k) / 8;
      pts.push([cNeg[0] + r * Math.cos(a), cNeg[1] + r * Math.sin(a)]);
    }
    pts.push([(p3[0] + p0[0]) / 2, (p3[1] + p0[1]) / 2]);
    return { kind: 'slotted', center: [cx, cy], cPos, cNeg, radius: r, uAxis, vAxis, corners: [p0, p1, p2, p3], pts };
  };

  const holeMaxRadius = pattern === 'round'
    ? holeSize / 2
    : pattern === 'square'
      ? (holeSize * Math.SQRT2) / 2
      : pattern === 'hex'
        ? holeSize / Math.sqrt(3)
        : slotLength! / 2;

  const isHoleAccepted = (hole: HoleShape): boolean => {
    const samplesToTest = [hole.center, ...hole.pts];
    for (const pt of samplesToTest) {
      if (activePolys) {
        if (!activePolys.some(poly => insideLoopData(pt, poly.outer, poly.holes))) return false;
        if (distToSegs(pt, boundarySegs) < sketchClear - 1e-5) return false;
      }
      if (!insideLoopData(pt, topLoops.outer, topLoops.holes)) return false;
      if (!insideLoopData(pt, botLoops.outer, botLoops.holes)) return false;
      if (distToSegs(pt, topLoops.allSegs) < faceClear - 1e-5) return false;
      if (distToSegs(pt, botLoops.allSegs) < oppClear - 1e-5) return false;
      if (allBendSegs.length && distToSegs(pt, allBendSegs) < bendClear - 1e-5) return false;
    }
    // Reciprocal vertex clearance checks prevent concave fingers/notches entering a hole between perimeter samples.
    const rLimitS = holeMaxRadius + sketchClear;
    for (const v of boundaryVerts) {
      if (Math.abs(v[0] - hole.center[0]) > rLimitS || Math.abs(v[1] - hole.center[1]) > rLimitS) continue;
      if (pointToHoleSignedDist(v, hole) < sketchClear - 1e-5) return false;
    }
    const rLimitF = holeMaxRadius + faceClear;
    for (const v of topVerts) {
      if (Math.abs(v[0] - hole.center[0]) > rLimitF || Math.abs(v[1] - hole.center[1]) > rLimitF) continue;
      if (pointToHoleSignedDist(v, hole) < faceClear - 1e-5) return false;
    }
    const rLimitB = holeMaxRadius + oppClear;
    for (const v of botVerts) {
      if (Math.abs(v[0] - hole.center[0]) > rLimitB || Math.abs(v[1] - hole.center[1]) > rLimitB) continue;
      if (pointToHoleSignedDist(v, hole) < oppClear - 1e-5) return false;
    }
    const rLimitBend = holeMaxRadius + bendClear;
    for (const v of bendVerts) {
      if (Math.abs(v[0] - hole.center[0]) > rLimitBend || Math.abs(v[1] - hole.center[1]) > rLimitBend) continue;
      if (pointToHoleSignedDist(v, hole) < bendClear - 1e-5) return false;
    }
    return true;
  };

  const accepted: HoleShape[] = [];
  for (let j = jLo; j <= jHi; j++) {
    const stagger = pattern === 'hex' && (Math.abs(j) % 2 === 1) ? 0.5 * colStep : 0;
    const v = j * rowStep;
    for (let i = iLo; i <= iHi; i++) {
      const u = i * colStep + stagger;
      const cx = center0[0] + u * cosA - v * sinA;
      const cy = center0[1] + u * sinA + v * cosA;
      if (
        cx + holeMaxRadius < minX
        || cx - holeMaxRadius > maxX
        || cy + holeMaxRadius < minY
        || cy - holeMaxRadius > maxY
      ) {
        continue;
      }
      const cand = makeCandidate(cx, cy);
      if (isHoleAccepted(cand)) {
        accepted.push(cand);
        if (accepted.length > 2500) {
          fail('PARAMETER', '[PERFORATE_PITCH_TOO_SMALL] perforation pattern exceeds 2500 holes');
        }
      }
    }
  }

  if (!accepted.length) {
    fail('GEOMETRY', '[PERFORATE_NO_HOLES] no whole perforation holes fit inside the specified boundary, margin, and bend clearances');
  }

  // Build atomic B-rep surgery adding all hole inner loops + vertical wall faces at once.
  const vPool = new VertexPool(`${id}_perf`);
  const newEdges: { readonly id: string; readonly name?: string; readonly curve: Curve; readonly vertices: readonly [string, string] }[] = [];
  const edgeCurves = new Map<string, Curve>(targetBrep.edges.map(e => [e.id, e.curve]));
  const addedFaces: {
    readonly id: string;
    readonly name?: string;
    readonly surface: Surface;
    readonly sense: 'forward' | 'reversed';
    readonly analytic?: AnalyticSurfaceDescriptor;
    readonly loops: readonly { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] }[];
  }[] = [];
  const topHoleUses: { readonly edge: string; readonly sense: 'forward' | 'reversed' }[][] = [];
  const botHoleUses: { readonly edge: string; readonly sense: 'forward' | 'reversed' }[][] = [];

  const addEdge = (eid: string, curve: Curve, v0: string, v1: string): string => {
    newEdges.push({ id: eid, curve, vertices: [v0, v1] });
    edgeCurves.set(eid, curve);
    return eid;
  };
  const nTop = fFrame.normal;
  const nBot = scale(fFrame.normal, -1);

  const pushArcHoleWall = (params: {
    readonly faceId: string;
    readonly surfId: string;
    readonly tag: string;
    readonly p0: XY;
    readonly p1: XY;
    readonly arcCenter: XY;
    readonly r: number;
    readonly uVec2D: XY;
    readonly vVec2D: XY;
    readonly v0t: string;
    readonly v1t: string;
    readonly v0b: string;
    readonly v1b: string;
    readonly etId: string;
    readonly ebId: string;
    readonly es0Id: string;
    readonly es1Id: string;
  }) => {
    const { faceId, surfId, tag, p0, p1, arcCenter, r, uVec2D, vVec2D, v0t, v1t, v0b, v1b, etId, ebId, es0Id, es1Id } = params;
    void p0; void p1;
    const cTop3 = to3D(fFrame, arcCenter, 0);
    const cBot3 = to3D(fFrame, arcCenter, -T);
    const u3 = unit(sub(to3D(fFrame, addXY(arcCenter, uVec2D), 0), cTop3));
    const v3 = unit(sub(to3D(fFrame, addXY(arcCenter, vVec2D), 0), cTop3));
    const ct = arcCurve3D(etId, cTop3, u3, v3, r, Math.PI);
    const cb = arcCurve3D(ebId, cBot3, u3, v3, r, Math.PI);
    addEdge(etId, ct, v0t, v1t);
    addEdge(ebId, cb, v0b, v1b);
    const cyl = ruledArcCylinderSurface(surfId, ct, cb, cTop3, nTop, r, -1);
    addedFaces.push({
      id: faceId,
      name: tag,
      surface: cyl.surface,
      sense: cyl.sense,
      analytic: cyl.analytic,
      loops: [{
        kind: 'outer',
        uses: [
          { edge: etId, sense: 'forward' },
          { edge: es1Id, sense: 'forward' },
          { edge: ebId, sense: 'reversed' },
          { edge: es0Id, sense: 'reversed' },
        ],
      }],
    });
  };

  for (let k = 0; k < accepted.length; k++) {
    const hole = accepted[k];
    const hTag = `${id}.hole${k}`;
    const eidPrefix = `${id}_h${k}`;

    if (hole.kind === 'round') {
      const { center, radius: r } = hole;
      const p0: XY = [center[0] + r, center[1]];
      const p1: XY = [center[0] - r, center[1]];
      const v0t = vPool.getOrAdd(to3D(fFrame, p0, 0)), v1t = vPool.getOrAdd(to3D(fFrame, p1, 0));
      const v0b = vPool.getOrAdd(to3D(fFrame, p0, -T)), v1b = vPool.getOrAdd(to3D(fFrame, p1, -T));
      const es0 = addEdge(`${eidPrefix}_s0`, lineCurve(`${eidPrefix}_s0`, to3D(fFrame, p0, 0), to3D(fFrame, p0, -T)), v0t, v0b);
      const es1 = addEdge(`${eidPrefix}_s1`, lineCurve(`${eidPrefix}_s1`, to3D(fFrame, p1, 0), to3D(fFrame, p1, -T)), v1t, v1b);
      const et0 = `${eidPrefix}_t0`, et1 = `${eidPrefix}_t1`;
      const eb0 = `${eidPrefix}_b0`, eb1 = `${eidPrefix}_b1`;
      pushArcHoleWall({
        faceId: `${eidPrefix}_w0`,
        surfId: `${eidPrefix}_surf0`,
        tag: `${hTag}.half0`,
        p0, p1,
        arcCenter: center,
        r,
        uVec2D: [1, 0],
        vVec2D: [0, 1],
        v0t, v1t, v0b, v1b,
        etId: et0, ebId: eb0,
        es0Id: es0, es1Id: es1,
      });
      pushArcHoleWall({
        faceId: `${eidPrefix}_w1`,
        surfId: `${eidPrefix}_surf1`,
        tag: `${hTag}.half1`,
        p0: p1, p1: p0,
        arcCenter: center,
        r,
        uVec2D: [-1, 0],
        vVec2D: [0, -1],
        v0t: v1t, v1t: v0t, v0b: v1b, v1b: v0b,
        etId: et1, ebId: eb1,
        es0Id: es1, es1Id: es0,
      });
      topHoleUses.push(orientLoopUses([{ edge: et0, sense: 'forward' }, { edge: et1, sense: 'forward' }], edgeCurves, nTop, true));
      botHoleUses.push(orientLoopUses([{ edge: eb0, sense: 'forward' }, { edge: eb1, sense: 'forward' }], edgeCurves, nBot, true));
      continue;
    }

    if (hole.kind === 'slotted') {
      const [p0, p1, p2, p3] = hole.corners;
      const pts2 = [p0, p1, p2, p3];
      const vt = pts2.map(p => vPool.getOrAdd(to3D(fFrame, p, 0)));
      const vb = pts2.map(p => vPool.getOrAdd(to3D(fFrame, p, -T)));
      const es = pts2.map((p, idx) => addEdge(`${eidPrefix}_s${idx}`, lineCurve(`${eidPrefix}_s${idx}`, to3D(fFrame, p, 0), to3D(fFrame, p, -T)), vt[idx], vb[idx]));

      const et0 = `${eidPrefix}_t0`, eb0 = `${eidPrefix}_b0`;
      pushArcHoleWall({
        faceId: `${eidPrefix}_w0`,
        surfId: `${eidPrefix}_surf0`,
        tag: `${hTag}.arc0`,
        p0, p1,
        arcCenter: hole.cPos,
        r: hole.radius,
        uVec2D: [-hole.vAxis[0], -hole.vAxis[1]],
        vVec2D: hole.uAxis,
        v0t: vt[0], v1t: vt[1], v0b: vb[0], v1b: vb[1],
        etId: et0, ebId: eb0,
        es0Id: es[0], es1Id: es[1],
      });

      const et1 = addEdge(`${eidPrefix}_t1`, lineCurve(`${eidPrefix}_t1`, to3D(fFrame, p1, 0), to3D(fFrame, p2, 0)), vt[1], vt[2]);
      const eb1 = addEdge(`${eidPrefix}_b1`, lineCurve(`${eidPrefix}_b1`, to3D(fFrame, p1, -T), to3D(fFrame, p2, -T)), vb[1], vb[2]);
      const nSide1 = unit(sub(to3D(fFrame, [p1[0] - hole.vAxis[0], p1[1] - hole.vAxis[1]], 0), to3D(fFrame, p1, 0)));
      const pl1 = planeSurfaceForPoints(`${eidPrefix}_p1`, [to3D(fFrame, p1, 0), to3D(fFrame, p2, 0), to3D(fFrame, p2, -T), to3D(fFrame, p1, -T)], nSide1);
      addedFaces.push({
        id: `${eidPrefix}_w1`,
        name: `${hTag}.side1`,
        surface: pl1.surface,
        sense: pl1.sense,
        analytic: pl1.analytic,
        loops: [{ kind: 'outer', uses: orientLoopUses([{ edge: et1, sense: 'forward' }, { edge: es[2], sense: 'forward' }, { edge: eb1, sense: 'reversed' }, { edge: es[1], sense: 'reversed' }], edgeCurves, nSide1) }],
      });

      const et2 = `${eidPrefix}_t2`, eb2 = `${eidPrefix}_b2`;
      pushArcHoleWall({
        faceId: `${eidPrefix}_w2`,
        surfId: `${eidPrefix}_surf2`,
        tag: `${hTag}.arc1`,
        p0: p2, p1: p3,
        arcCenter: hole.cNeg,
        r: hole.radius,
        uVec2D: hole.vAxis,
        vVec2D: [-hole.uAxis[0], -hole.uAxis[1]],
        v0t: vt[2], v1t: vt[3], v0b: vb[2], v1b: vb[3],
        etId: et2, ebId: eb2,
        es0Id: es[2], es1Id: es[3],
      });

      const et3 = addEdge(`${eidPrefix}_t3`, lineCurve(`${eidPrefix}_t3`, to3D(fFrame, p3, 0), to3D(fFrame, p0, 0)), vt[3], vt[0]);
      const eb3 = addEdge(`${eidPrefix}_b3`, lineCurve(`${eidPrefix}_b3`, to3D(fFrame, p3, -T), to3D(fFrame, p0, -T)), vb[3], vb[0]);
      const nSide3 = unit(sub(to3D(fFrame, [p3[0] + hole.vAxis[0], p3[1] + hole.vAxis[1]], 0), to3D(fFrame, p3, 0)));
      const pl3 = planeSurfaceForPoints(`${eidPrefix}_p3`, [to3D(fFrame, p3, 0), to3D(fFrame, p0, 0), to3D(fFrame, p0, -T), to3D(fFrame, p3, -T)], nSide3);
      addedFaces.push({
        id: `${eidPrefix}_w3`,
        name: `${hTag}.side3`,
        surface: pl3.surface,
        sense: pl3.sense,
        analytic: pl3.analytic,
        loops: [{ kind: 'outer', uses: orientLoopUses([{ edge: et3, sense: 'forward' }, { edge: es[0], sense: 'forward' }, { edge: eb3, sense: 'reversed' }, { edge: es[3], sense: 'reversed' }], edgeCurves, nSide3) }],
      });

      topHoleUses.push(orientLoopUses([{ edge: et0, sense: 'forward' }, { edge: et1, sense: 'forward' }, { edge: et2, sense: 'forward' }, { edge: et3, sense: 'forward' }], edgeCurves, nTop, true));
      botHoleUses.push(orientLoopUses([{ edge: eb0, sense: 'forward' }, { edge: eb1, sense: 'forward' }, { edge: eb2, sense: 'forward' }, { edge: eb3, sense: 'forward' }], edgeCurves, nBot, true));
      continue;
    }

    // Polygon holes ('square' | 'hex'): planar side wall per edge.
    const poly = hole.corners;
    const m = poly.length;
    const vt = poly.map(p => vPool.getOrAdd(to3D(fFrame, p, 0)));
    const vb = poly.map(p => vPool.getOrAdd(to3D(fFrame, p, -T)));
    const es = poly.map((p, idx) => addEdge(`${eidPrefix}_s${idx}`, lineCurve(`${eidPrefix}_s${idx}`, to3D(fFrame, p, 0), to3D(fFrame, p, -T)), vt[idx], vb[idx]));
    const ets: string[] = [];
    const ebs: string[] = [];
    for (let idx = 0; idx < m; idx++) {
      const next = (idx + 1) % m;
      const a2 = poly[idx], b2 = poly[next];
      const dx = b2[0] - a2[0], dy = b2[1] - a2[1];
      const lSeg = Math.hypot(dx, dy);
      // Poly is CCW in 2D -> inward hole wall normal (toward hole center = outward from solid!) is left normal (-dy, dx).
      const in2D: XY = [-dy / lSeg, dx / lSeg];
      const nWall = unit(sub(to3D(fFrame, addXY(a2, in2D), 0), to3D(fFrame, a2, 0)));
      const et = addEdge(`${eidPrefix}_t${idx}`, lineCurve(`${eidPrefix}_t${idx}`, to3D(fFrame, a2, 0), to3D(fFrame, b2, 0)), vt[idx], vt[next]);
      const eb = addEdge(`${eidPrefix}_b${idx}`, lineCurve(`${eidPrefix}_b${idx}`, to3D(fFrame, a2, -T), to3D(fFrame, b2, -T)), vb[idx], vb[next]);
      ets.push(et);
      ebs.push(eb);
      const pl = planeSurfaceForPoints(`${eidPrefix}_p${idx}`, [to3D(fFrame, a2, 0), to3D(fFrame, b2, 0), to3D(fFrame, b2, -T), to3D(fFrame, a2, -T)], nWall);
      addedFaces.push({
        id: `${eidPrefix}_w${idx}`,
        name: `${hTag}.side${idx}`,
        surface: pl.surface,
        sense: pl.sense,
        analytic: pl.analytic,
        loops: [{
          kind: 'outer',
          uses: orientLoopUses([
            { edge: et, sense: 'forward' },
            { edge: es[next], sense: 'forward' },
            { edge: eb, sense: 'reversed' },
            { edge: es[idx], sense: 'reversed' },
          ], edgeCurves, nWall),
        }],
      });
    }
    topHoleUses.push(orientLoopUses(ets.map(e => ({ edge: e, sense: 'forward' as const })), edgeCurves, nTop, true));
    botHoleUses.push(orientLoopUses(ebs.map(e => ({ edge: e, sense: 'forward' as const })), edgeCurves, nBot, true));
  }

  const addedHoles = new Map<string, readonly (readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[])[]>([
    [fTop.id, topHoleUses],
    [fBot.id, botHoleUses],
  ]);

  const outBrep = applyBrepSurgery({
    baseBrep: targetBrep,
    addedHoles,
    addedFaces,
    newVertices: vPool.vertices as BrepVertex[],
    newEdges: newEdges as { id: string; name?: string; curve: Curve; vertices: readonly [string, string]; tolerance?: number }[],
    source: targetBrep.source,
  });

  const perfReport: SheetPerforationReport = {
    id,
    face: faceName,
    pattern,
    holeCount: accepted.length,
    holeSize,
    ...(slotLength !== undefined ? { slotLength } : {}),
    pitch,
    ...(rawPitchY !== undefined ? { pitchY: rawPitchY } : {}),
    margin,
    bendMargin,
    angleDeg,
  };

  return {
    brep: outBrep,
    sheet: {
      ...targetSheet,
      perforations: [...(targetSheet.perforations ?? []), perfReport],
    },
    holeCount: accepted.length,
  };
}

function addXY(a: XY, b: XY): XY {
  return [a[0] + b[0], a[1] + b[1]];
}
