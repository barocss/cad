import { cross3, dot3, normalize3 } from './parseHelpers.js';
import type { SliceBody } from './types.js';

export const SHEET_DIR_VECTORS: Readonly<Record<string, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

export const SHEET_CORNER_SIGNS: Readonly<Record<string, readonly [number, number]>> = {
  front_left: [1, 1],
  front_right: [1, -1],
  back_left: [-1, 1],
  back_right: [-1, -1],
};

export interface SheetFrame {
  readonly normal: readonly [number, number, number];
  readonly uAxis: readonly [number, number, number];
  readonly vAxis: readonly [number, number, number];
  readonly centerU: number;
  readonly centerV: number;
}

const NON_CORNER_FACE_RE = /\.(?:tip|trim|louver\d*|boss\d*|rib\d*|vent\d*|hole\d*|cut\d*|emboss\d*|engrave\d*|snap\d*)(?:\.|$)/;
const isLegFace = (n: string): boolean => /\.leg\.(?:outer|inner)$/.test(n);
const isMiterFace = (n: string): boolean => /\.miter$/.test(n);
const isCutSideFace = (n: string): boolean => /\.f\d+[lb]cut\.side\d+$/.test(n);
const isTrimFace = (n: string): boolean => /\.trim\./.test(n);
const isTipFace = (n: string): boolean => /\.tip$/.test(n);
const isCapEndFace = (n: string): boolean => /\.(?:start|end)$/.test(n);
const isPlateSideFace = (n: string): boolean => /\.side\d+$/.test(n) && !isCutSideFace(n) && !isTrimFace(n);
const isPlateTopFace = (n: string): boolean => /\.top$/.test(n) && !isCutSideFace(n) && !isTrimFace(n);
const isPlateBottomFace = (n: string): boolean => /\.bottom$/.test(n) && !isCutSideFace(n) && !isTrimFace(n);

function faceMeshArea(body: SliceBody, faceIdx: number): number {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  const idx = body.mesh.indices;
  let area = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t];
    if (fids[a] !== faceIdx) continue;
    const b = idx[t + 1];
    const c = idx[t + 2];
    const abx = pos[b * 3] - pos[a * 3];
    const aby = pos[b * 3 + 1] - pos[a * 3 + 1];
    const abz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const acx = pos[c * 3] - pos[a * 3];
    const acy = pos[c * 3 + 1] - pos[a * 3 + 1];
    const acz = pos[c * 3 + 2] - pos[a * 3 + 2];
    area += 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
  }
  return area;
}

/** Resolves the base sheet skin normal, deterministic in-plane basis (uAxis, vAxis), and bbox center projection. */
export function resolveSheetFrame(body: SliceBody): SheetFrame {
  let topNormal: readonly [number, number, number] | undefined;
  let bestTopArea = -1;
  let fallbackNormal: readonly [number, number, number] | undefined;
  let bestAnyArea = -1;
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const f = body.mesh.faces[i];
    if (f.kind !== 'plane' || !f.normal) continue;
    const area = faceMeshArea(body, i);
    const baseName = (f.name ?? '').split('#')[0];
    if (isPlateTopFace(baseName) && area > bestTopArea) {
      bestTopArea = area;
      topNormal = f.normal;
    }
    if (area > bestAnyArea) {
      bestAnyArea = area;
      fallbackNormal = f.normal;
    }
  }
  const chosen = topNormal ?? fallbackNormal ?? [0, 0, 1];
  const n = normalize3([chosen[0], chosen[1], chosen[2]]);

  let seedU: readonly [number, number, number];
  let seedV: readonly [number, number, number];
  let axisAligned = true;
  if (Math.abs(n[2]) > 0.99) {
    seedU = [1, 0, 0];
    seedV = [0, 1, 0];
  } else if (Math.abs(n[1]) > 0.99) {
    seedU = [1, 0, 0];
    seedV = [0, 0, 1];
  } else if (Math.abs(n[0]) > 0.99) {
    seedU = [0, 1, 0];
    seedV = [0, 0, 1];
  } else {
    axisAligned = false;
    const rawSeed: [number, number, number] = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const nds = dot3(rawSeed, n);
    seedU = normalize3([rawSeed[0] - n[0] * nds, rawSeed[1] - n[1] * nds, rawSeed[2] - n[2] * nds]);
    seedV = normalize3(cross3(n, seedU));
  }

  // Derive uAxis from the plate's own perpendicular side/90°-leg face normals so arbitrary in-plane yaw
  // (e.g. rot=[0,0,30], rot=[30,45,60]) stays locked before and after flanges remove individual sides.
  let bestU: readonly [number, number, number] | undefined;
  let bestAbsU = -1;
  let bestTie = -Infinity;
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const f = body.mesh.faces[i];
    if (f.kind !== 'plane' || !f.normal) continue;
    const baseName = (f.name ?? '').split('#')[0];
    if (!isPlateSideFace(baseName) && !isLegFace(baseName)) continue;
    const fn = f.normal;
    const nd = dot3(fn, n);
    if (Math.abs(nd) > 0.1) continue;
    const p: [number, number, number] = [fn[0] - n[0] * nd, fn[1] - n[1] * nd, fn[2] - n[2] * nd];
    const pLen = Math.hypot(p[0], p[1], p[2]);
    if (pLen < 1e-6) continue;
    let cand: readonly [number, number, number] = [p[0] / pLen, p[1] / pLen, p[2] / pLen];
    if (dot3(cand, seedU) < 0) cand = [-cand[0], -cand[1], -cand[2]];
    const absU = dot3(cand, seedU);
    const vCand = normalize3(cross3(n, cand));
    const tie = dot3(vCand, seedV);
    if (absU > bestAbsU + 1e-6 || (Math.abs(absU - bestAbsU) <= 1e-6 && tie > bestTie)) {
      bestAbsU = absU;
      bestTie = tie;
      bestU = cand;
    }
  }
  const uAxis = bestU ?? seedU;
  let vAxis = normalize3(cross3(n, uAxis));
  if (axisAligned && dot3(vAxis, seedV) < 0) {
    vAxis = [-vAxis[0], -vAxis[1], -vAxis[2]];
  }

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const pos = body.mesh.positions;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const p: readonly [number, number, number] = [pos[i], pos[i + 1], pos[i + 2]];
    const pu = dot3(p, uAxis);
    const pv = dot3(p, vAxis);
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
  }
  const centerU = Number.isFinite(minU) && Number.isFinite(maxU) ? 0.5 * (minU + maxU) : 0;
  const centerV = Number.isFinite(minV) && Number.isFinite(maxV) ? 0.5 * (minV + maxV) : 0;
  return { normal: n, uAxis, vAxis, centerU, centerV };
}

/** Maps front/back/left/right onto the sheet frame's own orthonormal (uAxis, vAxis) basis. */
export function resolveSheetEdgeDirVec(lower: string, frame: SheetFrame): readonly [number, number, number] | undefined {
  switch (lower) {
    case 'front':
      return frame.uAxis;
    case 'back':
      return [-frame.uAxis[0], -frame.uAxis[1], -frame.uAxis[2]];
    case 'left':
      return frame.vAxis;
    case 'right':
      return [-frame.vAxis[0], -frame.vAxis[1], -frame.vAxis[2]];
    default:
      return SHEET_DIR_VECTORS[lower];
  }
}

/** Picks the best straight sheet edge for semantic tokens ("top" | "front" | "back" | "left" | "right"). */
export function pickSemanticSheetEdge(
  body: SliceBody,
  edges: readonly SliceBody['mesh']['edges'][number][],
  lower: string,
): SliceBody['mesh']['edges'][number] | undefined {
  const frame = resolveSheetFrame(body);
  if (lower === 'top') {
    const topAxis: readonly [number, number, number] = [0, 0, 1];
    let bestEdge: SliceBody['mesh']['edges'][number] | undefined;
    let bestH = -Infinity;
    let bestSkin = -1;
    let bestLen = -1;
    for (const e of edges) {
      const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
      if (len < 1e-4) continue;
      const dir: readonly [number, number, number] = [(e.b[0] - e.a[0]) / len, (e.b[1] - e.a[1]) / len, (e.b[2] - e.a[2]) / len];
      if (Math.abs(dot3(dir, topAxis)) > 0.1) continue;
      const mid: readonly [number, number, number] = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
      const h = dot3(mid, topAxis);
      const f0 = body.mesh.faces[e.faces[0]];
      const f1 = body.mesh.faces[e.faces[1]];
      const skinBonus =
        (f0?.normal && dot3(f0.normal, frame.normal) > 0.95) || (f1?.normal && dot3(f1.normal, frame.normal) > 0.95)
          ? 1
          : 0;
      if (
        h > bestH + 0.05
        || (Math.abs(h - bestH) <= 0.05 && (skinBonus > bestSkin || (skinBonus === bestSkin && len > bestLen)))
      ) {
        bestH = h;
        bestSkin = skinBonus;
        bestLen = len;
        bestEdge = e;
      }
    }
    return bestEdge;
  }

  const dirVec = resolveSheetEdgeDirVec(lower, frame);
  if (!dirVec) return undefined;

  let bestEdge: SliceBody['mesh']['edges'][number] | undefined;
  let bestPriority = -2;
  let bestScore = -Infinity;
  for (const e of edges) {
    const f0 = body.mesh.faces[e.faces[0]];
    const f1 = body.mesh.faces[e.faces[1]];
    if (!f0?.normal || !f1?.normal) continue;
    const d0 = dot3(f0.normal, dirVec);
    const d1 = dot3(f1.normal, dirVec);
    if (Math.max(d0, d1) < 0.95) continue;
    const side = d0 >= d1 ? f0 : f1;
    const other = d0 >= d1 ? f1 : f0;
    const sideBase = (side.name ?? '').split('#')[0];
    const otherBase = (other.name ?? '').split('#')[0];
    const isOtherTop = dot3(other.normal!, frame.normal) > 0.95;
    const isOtherBottom = dot3(other.normal!, frame.normal) < -0.95;
    const isInternalCutOrTrim =
      isCutSideFace(sideBase) || isTrimFace(sideBase) || isCutSideFace(otherBase) || isTrimFace(otherBase);
    // Strictly prefer base-plate perimeter edges over bent flange .tip rims, and .tip rims over internal cut/trim seams.
    let priority = 0;
    if (isPlateSideFace(sideBase) && isPlateTopFace(otherBase) && isOtherTop) priority = 4;
    else if (isPlateSideFace(sideBase) && isPlateBottomFace(otherBase) && isOtherBottom) priority = 3;
    else if (!isInternalCutOrTrim && !isTipFace(sideBase) && !isTipFace(otherBase) && !isLegFace(sideBase) && isOtherTop) priority = 2;
    else if (!isInternalCutOrTrim && !isTipFace(sideBase) && !isTipFace(otherBase) && isOtherTop) priority = 1;
    else if (isInternalCutOrTrim) priority = -1;
    const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
    const midProj = dot3([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2], dirVec);
    const score = (isOtherTop ? 1e4 : isOtherBottom ? -1e4 : 0) + len * 100 + midProj;
    if (priority > bestPriority || (priority === bestPriority && score > bestScore)) {
      bestPriority = priority;
      bestScore = score;
      bestEdge = e;
    }
  }
  return bestEdge;
}

function sheetCornerEdgeTier(
  e: SliceBody['mesh']['edges'][number],
  f0: SliceBody['mesh']['faces'][number] | undefined,
  f1: SliceBody['mesh']['faces'][number] | undefined,
  sheetT: number | undefined,
): number | null {
  const f0Name = f0?.name;
  const f1Name = f1?.name;
  if (!f0Name || !f1Name) return null;
  const a = f0Name.split('#')[0];
  const b = f1Name.split('#')[0];
  if (NON_CORNER_FACE_RE.test(a) || NON_CORNER_FACE_RE.test(b)) return null;
  const dx = e.b[0] - e.a[0];
  const dy = e.b[1] - e.a[1];
  const dz = e.b[2] - e.a[2];
  const len = Math.hypot(dx, dy, dz);
  const edgeDir: readonly [number, number, number] = len > 1e-9 ? [dx / len, dy / len, dz / len] : [0, 0, 1];
  const isOrthogonalPlanar = Boolean(
    f0?.normal
    && f1?.normal
    && Math.abs(dot3(f0.normal, f1.normal)) <= 1e-3
    && Math.abs(dot3(f0.normal, edgeDir)) <= 1e-3
    && Math.abs(dot3(f1.normal, edgeDir)) <= 1e-3,
  );
  const isThicknessLen = sheetT === undefined || Math.abs(len - sheetT) <= 1e-2 * Math.max(1, sheetT);
  if (
    (isLegFace(a) && (isMiterFace(b) || isCutSideFace(b) || isLegFace(b)))
    || (isLegFace(b) && (isMiterFace(a) || isCutSideFace(a) || isLegFace(a)))
  ) {
    return /\.leg\.outer$/.test(a) || /\.leg\.outer$/.test(b) ? 0 : 1;
  }
  if (isPlateSideFace(a) && isPlateSideFace(b) && isOrthogonalPlanar && isThicknessLen) return 2;
  if (
    ((isPlateSideFace(a) && isCapEndFace(b)) || (isPlateSideFace(b) && isCapEndFace(a)))
    && isOrthogonalPlanar
    && isThicknessLen
  ) {
    return 3;
  }
  if ((isPlateSideFace(a) && isLegFace(b)) || (isPlateSideFace(b) && isLegFace(a))) return 4;
  return null;
}

export interface RankedSheetCornerCandidate {
  readonly name: string;
  readonly tier: number;
  readonly hasHash: number;
  readonly score: number;
}

/** Ranks straight thickness-direction sheet corner edges on arbitrary xy/xz/yz/tilted sheet planes. */
export function rankSheetCornerEdgeCandidates(
  body: SliceBody,
  sheetT: number | undefined,
  signs?: readonly [number, number],
  maxTier = 3,
): RankedSheetCornerCandidate[] {
  const frame = resolveSheetFrame(body);
  const edges = body.mesh.edges.filter((e) => e.straight && e.names && e.names.length > 0 && e.faces.length >= 2);
  const out: RankedSheetCornerCandidate[] = [];
  for (const e of edges) {
    const dx = e.b[0] - e.a[0];
    const dy = e.b[1] - e.a[1];
    const dz = e.b[2] - e.a[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) continue;
    const edgeDir: readonly [number, number, number] = [dx / len, dy / len, dz / len];
    if (Math.abs(dot3(edgeDir, frame.normal)) < 0.95) continue;
    const tier = sheetCornerEdgeTier(e, body.mesh.faces[e.faces[0]], body.mesh.faces[e.faces[1]], sheetT);
    if (tier === null || tier > maxTier) continue;
    const mid: readonly [number, number, number] = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
    const pu = dot3(mid, frame.uAxis) - frame.centerU;
    const pv = dot3(mid, frame.vAxis) - frame.centerV;
    // Never spill across the sheet into another quadrant when an explicit semantic corner is requested.
    if (signs && !(pu * signs[0] > 0 && pv * signs[1] > 0)) continue;
    const name = e.names![0];
    const hasHash = name.includes('#') ? 1 : 0;
    const score = signs ? pu * signs[0] + pv * signs[1] : 0;
    out.push({ name, tier, hasHash, score });
  }
  if (!signs) {
    out.sort((a, b) => a.tier - b.tier || a.hasHash - b.hasHash);
    return out;
  }
  if (out.length === 0) return out;
  const maxScore = Math.max(...out.map((c) => c.score));
  const clusterTol = Math.max(0.5, 2 * (sheetT ?? 2));
  const clustered = out.filter((c) => maxScore - c.score <= clusterTol);
  clustered.sort((a, b) => a.tier - b.tier || a.hasHash - b.hasHash || b.score - a.score);
  return clustered;
}
