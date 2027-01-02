import type { DocPlane, ModelNode } from '@barocss/cad-model/doc';
import {
  faceCentroidOfMesh,
  resolvePlanarSemanticFace,
  unquoteStr,
  WAVE7C_DIR_VECTORS,
} from './enclosureJoineryBuilders.js';
import { clamp, dot3 } from './parseHelpers.js';
import { SHEET_DIR_VECTORS } from './sheetEdgeFrame.js';
import { buildFilletedOpenPathLoopNode, buildRoundedPolygonFromPoints } from './sketchBuilders.js';
import { SHELL_OPEN_DIRS, type SketchRecord, type SliceBody } from './types.js';

type SheetPathSegment = NonNullable<Extract<ModelNode, { kind: 'sheet-path-flange' }>['segments']>[number];

const XY_PLANE: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

function unitVec3(v: readonly [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function planeOriginOfFace(
  body: SliceBody,
  faceIdx: number,
): [number, number, number] {
  const f = body.mesh.faces[faceIdx];
  if (f.exact?.kind === 'plane') {
    return [f.exact.o[0], f.exact.o[1], f.exact.o[2]];
  }
  return f.centroid
    ? [f.centroid[0], f.centroid[1], f.centroid[2]]
    : faceCentroidOfMesh(body, faceIdx);
}

function planeNormalOfFace(
  body: SliceBody,
  faceIdx: number,
): [number, number, number] | null {
  const f = body.mesh.faces[faceIdx];
  if (f.kind !== 'plane') return null;
  if (f.exact?.kind === 'plane') return unitVec3(f.exact.n);
  if (f.normal) return unitVec3(f.normal);
  return null;
}

function faceBasis2D(
  n: readonly [number, number, number],
): { readonly uAxis: [number, number, number]; readonly vAxis: [number, number, number] } {
  const seed: [number, number, number] = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const sDotN = dot3(seed, n);
  const uAxis = unitVec3([
    seed[0] - n[0] * sDotN,
    seed[1] - n[1] * sDotN,
    seed[2] - n[2] * sDotN,
  ]);
  const vAxis: [number, number, number] = [
    n[1] * uAxis[2] - n[2] * uAxis[1],
    n[2] * uAxis[0] - n[0] * uAxis[2],
    n[0] * uAxis[1] - n[1] * uAxis[0],
  ];
  return { uAxis, vAxis };
}

type Tri2D = readonly [readonly [number, number], readonly [number, number], readonly [number, number]];

function extractFaceMesh2D(
  body: SliceBody,
  faceIdx: number,
  origin: readonly [number, number, number],
  uAxis: readonly [number, number, number],
  vAxis: readonly [number, number, number],
): {
  readonly pts: readonly (readonly [number, number])[];
  readonly tris: readonly Tri2D[];
  readonly uMin: number;
  readonly uMax: number;
  readonly vMin: number;
  readonly vMax: number;
} {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  const idx = body.mesh.indices;
  const projOf = (v: number): [number, number] => {
    const rx = pos[v * 3] - origin[0];
    const ry = pos[v * 3 + 1] - origin[1];
    const rz = pos[v * 3 + 2] - origin[2];
    return [dot3([rx, ry, rz], uAxis), dot3([rx, ry, rz], vAxis)];
  };
  const pts: [number, number][] = [];
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (let v = 0; v < fids.length; v++) {
    if (fids[v] !== faceIdx) continue;
    const p = projOf(v);
    pts.push(p);
    if (p[0] < uMin) uMin = p[0];
    if (p[0] > uMax) uMax = p[0];
    if (p[1] < vMin) vMin = p[1];
    if (p[1] > vMax) vMax = p[1];
  }
  const tris: Tri2D[] = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t];
    if (fids[a] !== faceIdx) continue;
    const b = idx[t + 1];
    const c = idx[t + 2];
    if (fids[b] !== faceIdx || fids[c] !== faceIdx) continue;
    tris.push([projOf(a), projOf(b), projOf(c)]);
  }
  return { pts, tris, uMin, uMax, vMin, vMax };
}

function minOrientedExtent2D(pts: readonly (readonly [number, number])[]): number {
  if (pts.length < 3) return 0;
  let mu = 0;
  let mv = 0;
  for (const p of pts) {
    mu += p[0];
    mv += p[1];
  }
  mu /= pts.length;
  mv /= pts.length;
  let cuu = 0;
  let cuv = 0;
  let cvv = 0;
  for (const p of pts) {
    const du = p[0] - mu;
    const dv = p[1] - mv;
    cuu += du * du;
    cuv += du * dv;
    cvv += dv * dv;
  }
  const phi = 0.5 * Math.atan2(2 * cuv, cuu - cvv);
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  let min1 = Infinity;
  let max1 = -Infinity;
  let min2 = Infinity;
  let max2 = -Infinity;
  for (const p of pts) {
    const a = p[0] * c + p[1] * s;
    const b = -p[0] * s + p[1] * c;
    if (a < min1) min1 = a;
    if (a > max1) max1 = a;
    if (b < min2) min2 = b;
    if (b > max2) max2 = b;
  }
  return Math.min(max1 - min1, max2 - min2);
}

function pointInTri2D(p: readonly [number, number], tri: Tri2D, tol = 1e-3): boolean {
  const [a, b, c] = tri;
  const v0x = c[0] - a[0];
  const v0y = c[1] - a[1];
  const v1x = b[0] - a[0];
  const v1y = b[1] - a[1];
  const v2x = p[0] - a[0];
  const v2y = p[1] - a[1];
  const d00 = v0x * v0x + v0y * v0y;
  const d01 = v0x * v1x + v0y * v1y;
  const d11 = v1x * v1x + v1y * v1y;
  const denom = d00 * d11 - d01 * d01;
  if (Math.abs(denom) <= 1e-12) return false;
  const d20 = v2x * v0x + v2y * v0y;
  const d21 = v2x * v1x + v2y * v1y;
  const u = (d11 * d20 - d01 * d21) / denom;
  const v = (d00 * d21 - d01 * d20) / denom;
  return u >= -tol && v >= -tol && u + v <= 1 + tol;
}

function trianglesOverlapInPlane(trisA: readonly Tri2D[], trisB: readonly Tri2D[]): boolean {
  for (const ta of trisA) {
    const ca: [number, number] = [
      (ta[0][0] + ta[1][0] + ta[2][0]) / 3,
      (ta[0][1] + ta[1][1] + ta[2][1]) / 3,
    ];
    for (const tb of trisB) {
      if (pointInTri2D(ca, tb)) return true;
    }
  }
  for (const tb of trisB) {
    const cb: [number, number] = [
      (tb[0][0] + tb[1][0] + tb[2][0]) / 3,
      (tb[0][1] + tb[1][1] + tb[2][1]) / 3,
    ];
    for (const ta of trisA) {
      if (pointInTri2D(cb, ta)) return true;
    }
  }
  return false;
}

/**
 * Returns true when planar face `faceIdx` is a genuine sheet skin face:
 * (1) its rotation-invariant minimum in-plane extent exceeds sheet thickness `T * 1.15`, and
 * (2) it has an opposing anti-parallel planar face separated by `T` along its normal
 *     whose 2D projection overlaps this face's triangulation (rejecting coplanar thin edge strips).
 */
export function isSheetSkinFace(body: SliceBody, faceIdx: number): boolean {
  const T = body.sheet?.thickness;
  if (T === undefined || !Number.isFinite(T) || !(T > 0)) return false;
  const n = planeNormalOfFace(body, faceIdx);
  if (!n) return false;
  const o = planeOriginOfFace(body, faceIdx);
  const { uAxis, vAxis } = faceBasis2D(n);
  const meshA = extractFaceMesh2D(body, faceIdx, o, uAxis, vAxis);
  if (meshA.tris.length === 0) return false;
  if (minOrientedExtent2D(meshA.pts) <= T * 1.15) return false;
  const tol = Math.max(1e-2, 1e-3 * T);
  for (let j = 0; j < body.mesh.faces.length; j++) {
    if (j === faceIdx) continue;
    const gn = planeNormalOfFace(body, j);
    if (!gn) continue;
    if (dot3(n, gn) > -0.999) continue;
    const go = planeOriginOfFace(body, j);
    const sep = dot3([o[0] - go[0], o[1] - go[1], o[2] - go[2]], n);
    if (Math.abs(sep - T) > tol) continue;
    const meshB = extractFaceMesh2D(body, j, o, uAxis, vAxis);
    if (meshB.tris.length === 0) continue;
    if (meshA.uMax < meshB.uMin - 1e-2 || meshB.uMax < meshA.uMin - 1e-2) continue;
    if (meshA.vMax < meshB.vMin - 1e-2 || meshB.vMax < meshA.vMin - 1e-2) continue;
    if (trianglesOverlapInPlane(meshA.tris, meshB.tris)) return true;
  }
  return false;
}

/**
 * Deterministic comparator for planar semantic face candidates:
 * compares parallel/coplanar faces by signed normal-projected plane offset with
 * `b.area - a.area` tie-break so rotated coplanar fragments never beat a larger skin face.
 */
export function comparePlanarFaceCandidates(
  a: { readonly normal: readonly [number, number, number]; readonly centroid: readonly [number, number, number]; readonly proj: number; readonly area: number },
  b: { readonly normal: readonly [number, number, number]; readonly centroid: readonly [number, number, number]; readonly proj: number; readonly area: number },
  preferInner: boolean,
): number {
  if (dot3(a.normal, b.normal) > 0.999) {
    const normalDiff = dot3(
      [a.centroid[0] - b.centroid[0], a.centroid[1] - b.centroid[1], a.centroid[2] - b.centroid[2]],
      a.normal,
    );
    if (Math.abs(normalDiff) <= 1e-2) return b.area - a.area;
    return preferInner ? normalDiff : -normalDiff;
  }
  const dp = preferInner ? a.proj - b.proj : b.proj - a.proj;
  if (Math.abs(dp) > 1e-3) return dp;
  return b.area - a.area;
}

/**
 * Computes the face centroid in the kernel's `resolveSheetSkinPair` `(u, v)` frame
 * (origin at `face.exact.o`, `uAxis` from `seed = |n.x| < 0.85 ? +X : +Y`, `vAxis = n x uAxis`).
 */
export function sheetFaceCenterUV(body: SliceBody, faceIdx: number): [number, number] {
  const f = body.mesh.faces[faceIdx];
  const n = planeNormalOfFace(body, faceIdx) ?? [0, 0, 1];
  const c: [number, number, number] = f.centroid
    ? [f.centroid[0], f.centroid[1], f.centroid[2]]
    : faceCentroidOfMesh(body, faceIdx);
  const o = planeOriginOfFace(body, faceIdx);
  const { uAxis, vAxis } = faceBasis2D(n);
  const rel: [number, number, number] = [c[0] - o[0], c[1] - o[1], c[2] - o[2]];
  return [dot3(rel, uAxis), dot3(rel, vAxis)];
}

/** Projects the sheet face's local plane origin `face.exact.o` into its own `(uAxis, vAxis)` coordinates. */
export function sheetFaceOriginUV(body: SliceBody, faceIdx: number): [number, number] {
  const n = planeNormalOfFace(body, faceIdx) ?? [0, 0, 1];
  const o = planeOriginOfFace(body, faceIdx);
  const { uAxis, vAxis } = faceBasis2D(n);
  return [dot3(o, uAxis), dot3(o, vAxis)];
}

/**
 * Comparator for verified opposing-skin sheet faces (#6507, #6471, #6475):
 * prioritizes larger primary web skin area over small elevated hem lips or jog steps,
 * falling back to `comparePlanarFaceCandidates` when areas match (or when `preferInner` is true).
 */
export function compareSheetSkinFaceCandidates(
  a: { readonly normal: readonly [number, number, number]; readonly centroid: readonly [number, number, number]; readonly proj: number; readonly area: number },
  b: { readonly normal: readonly [number, number, number]; readonly centroid: readonly [number, number, number]; readonly proj: number; readonly area: number },
  preferInner: boolean,
): number {
  if (!preferInner && Math.abs(b.area - a.area) > Math.max(1e-2, 1e-3 * Math.max(a.area, b.area))) {
    return b.area - a.area;
  }
  return comparePlanarFaceCandidates(a, b, preferInner);
}

function enclosureFrameOfFace(
  body: SliceBody,
  faceIdx: number,
): {
  readonly origin: [number, number, number];
  readonly uAxis: [number, number, number];
  readonly vAxis: [number, number, number];
} {
  const n = planeNormalOfFace(body, faceIdx) ?? [0, 0, 1];
  const o = planeOriginOfFace(body, faceIdx);
  const k = [0, 1, 2].find((i) => Math.abs(Math.abs(n[i]) - 1) <= 1e-9);
  if (k !== undefined) {
    return {
      origin: [k === 0 ? o[0] : 0, k === 1 ? o[1] : 0, k === 2 ? o[2] : 0],
      uAxis: k === 0 ? [0, 1, 0] : [1, 0, 0],
      vAxis: k === 2 ? [0, 1, 0] : [0, 0, 1],
    };
  }
  const h = Math.hypot(n[0], n[1]);
  const uAxis: [number, number, number] = h > 1e-9 ? unitVec3([-n[1] / h, n[0] / h, 0]) : [1, 0, 0];
  const vAxis: [number, number, number] = [
    n[1] * uAxis[2] - n[2] * uAxis[1],
    n[2] * uAxis[0] - n[0] * uAxis[2],
    n[0] * uAxis[1] - n[1] * uAxis[0],
  ];
  const d = dot3(o, n);
  return {
    origin: [n[0] * d, n[1] * d, n[2] * d],
    uAxis,
    vAxis,
  };
}

/**
 * Computes the face centroid in the kernel's `resolveEnclosureFaceFrame` `(u, v)` frame
 * (used by `sheet-knockout`, `sheet-lance-tab`, `sheet-card-guide`, `sheet-half-shear`).
 */
export function enclosureFaceCenterUV(body: SliceBody, faceIdx: number): [number, number] {
  const f = body.mesh.faces[faceIdx];
  const c: [number, number, number] = f.centroid
    ? [f.centroid[0], f.centroid[1], f.centroid[2]]
    : faceCentroidOfMesh(body, faceIdx);
  const enc = enclosureFrameOfFace(body, faceIdx);
  const rel: [number, number, number] = [c[0] - enc.origin[0], c[1] - enc.origin[1], c[2] - enc.origin[2]];
  return [dot3(rel, enc.uAxis), dot3(rel, enc.vAxis)];
}

/**
 * Exact 3D-mediated bijection from local sheet-skin `(u, v)` (`resolveSheetSkinPair`, origin `face.exact.o`)
 * to kernel enclosure-face `(u, v)` (`resolveEnclosureFaceFrame`, #6538).
 */
export function sheetSkinUVToEnclosureUV(
  body: SliceBody,
  faceIdx: number,
  uv: readonly [number, number],
): [number, number] {
  const n = planeNormalOfFace(body, faceIdx) ?? [0, 0, 1];
  const o = planeOriginOfFace(body, faceIdx);
  const skin = faceBasis2D(n);
  const p: [number, number, number] = [
    o[0] + skin.uAxis[0] * uv[0] + skin.vAxis[0] * uv[1],
    o[1] + skin.uAxis[1] * uv[0] + skin.vAxis[1] * uv[1],
    o[2] + skin.uAxis[2] * uv[0] + skin.vAxis[2] * uv[1],
  ];
  const enc = enclosureFrameOfFace(body, faceIdx);
  const rel: [number, number, number] = [p[0] - enc.origin[0], p[1] - enc.origin[1], p[2] - enc.origin[2]];
  return [dot3(rel, enc.uAxis), dot3(rel, enc.vAxis)];
}

/**
 * Exact inverse of `sheetSkinUVToEnclosureUV` for lossless decompiler emission (#6538).
 */
export function enclosureUVToSheetSkinUV(
  body: SliceBody,
  faceIdx: number,
  euv: readonly [number, number],
): [number, number] {
  const n = planeNormalOfFace(body, faceIdx) ?? [0, 0, 1];
  const o = planeOriginOfFace(body, faceIdx);
  const enc = enclosureFrameOfFace(body, faceIdx);
  const p: [number, number, number] = [
    enc.origin[0] + enc.uAxis[0] * euv[0] + enc.vAxis[0] * euv[1],
    enc.origin[1] + enc.uAxis[1] * euv[0] + enc.vAxis[1] * euv[1],
    enc.origin[2] + enc.uAxis[2] * euv[0] + enc.vAxis[2] * euv[1],
  ];
  const skin = faceBasis2D(n);
  const rel: [number, number, number] = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  return [dot3(rel, skin.uAxis), dot3(rel, skin.vAxis)];
}

/**
 * Generates deterministic interior sheet-skin `(u, v)` candidates ranked by boundary/cutout clearance
 * so auto-centered forming features (`at=` omitted) avoid central louver/cutout openings (#6471).
 */
const sfhVertIdOf = (uniqueVerts: (readonly [number, number])[], p: readonly [number, number]): number => {
  for (let vi = 0; vi < uniqueVerts.length; vi++) {
    const q = uniqueVerts[vi];
    if ((p[0] - q[0]) * (p[0] - q[0]) + (p[1] - q[1]) * (p[1] - q[1]) <= 1e-10) return vi;
  }
  uniqueVerts.push(p);
  return uniqueVerts.length - 1;
};

const sfhClearanceOf = (boundarySegs: readonly { a: readonly [number, number]; b: readonly [number, number] }[], pt: readonly [number, number]): number => {
  let best = Infinity;
  for (const seg of boundarySegs) {
    const dx = seg.b[0] - seg.a[0], dy = seg.b[1] - seg.a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-12 ? clamp(((pt[0] - seg.a[0]) * dx + (pt[1] - seg.a[1]) * dy) / l2, 0, 1) : 0;
    const d = Math.hypot(pt[0] - (seg.a[0] + t * dx), pt[1] - (seg.a[1] + t * dy));
    if (d < best) best = d;
  }
  return best;
};

export function sheetFaceCandidateInteriorUVs(
  body: SliceBody,
  faceIdx: number,
  centerUV: readonly [number, number],
): [number, number][] {
  const n = planeNormalOfFace(body, faceIdx);
  if (!n) return [];
  const o = planeOriginOfFace(body, faceIdx);
  const { uAxis, vAxis } = faceBasis2D(n);
  const mesh = extractFaceMesh2D(body, faceIdx, o, uAxis, vAxis);
  if (mesh.tris.length === 0 || !(mesh.uMax > mesh.uMin && mesh.vMax > mesh.vMin)) return [];

  // Identify boundary segments of `faceIdx`'s 2D triangulation via Euclidean distance welding (zero cell-boundary splits).
  const uniqueVerts: (readonly [number, number])[] = [];
  const edgeCounts = new Map<string, { a: readonly [number, number]; b: readonly [number, number]; count: number }>();
  for (const [a, b, c] of mesh.tris) {
    const va = sfhVertIdOf(uniqueVerts, a), vb = sfhVertIdOf(uniqueVerts, b), vc = sfhVertIdOf(uniqueVerts, c);
    for (const [i0, i1, p0, p1] of [[va, vb, a, b], [vb, vc, b, c], [vc, va, c, a]] as const) {
      if (i0 === i1) continue;
      const ek = i0 < i1 ? `${i0}:${i1}` : `${i1}:${i0}`;
      const prev = edgeCounts.get(ek);
      if (prev) prev.count += 1;
      else edgeCounts.set(ek, { a: p0, b: p1, count: 1 });
    }
  }
  const boundarySegs = [...edgeCounts.values()].filter((e) => e.count === 1);
  if (boundarySegs.length === 0) return [];

  const rawPts: [number, number][] = [];
  const gridN = 9;
  for (let iu = 1; iu <= gridN; iu++) {
    const u = mesh.uMin + ((mesh.uMax - mesh.uMin) * iu) / (gridN + 1);
    for (let iv = 1; iv <= gridN; iv++) {
      const v = mesh.vMin + ((mesh.vMax - mesh.vMin) * iv) / (gridN + 1);
      rawPts.push([u, v]);
    }
  }
  for (const [a, b, c] of mesh.tris) {
    rawPts.push([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3]);
  }

  const scored: { uv: [number, number]; clearance: number; centerDist: number }[] = [];
  for (const uv of rawPts) {
    if (!mesh.tris.some((tri) => pointInTri2D(uv, tri, 1e-5))) continue;
    const clearance = sfhClearanceOf(boundarySegs, uv);
    if (!(clearance > 0.5)) continue;
    const centerDist = Math.hypot(uv[0] - centerUV[0], uv[1] - centerUV[1]);
    if (centerDist <= 1e-3) continue;
    scored.push({ uv, clearance, centerDist });
  }
  scored.sort((a, b) => (b.clearance - a.clearance) || (a.centerDist - b.centerDist));
  return scored.slice(0, 24).map((s) => s.uv);
}

/**
 * Resolves a planar semantic face (`top`, `bottom`, `front`, ...) on a sheet body,
 * preferring verified opposing-skin sheet faces over thin flange tip/edge thickness faces.
 */
export function resolveSheetSkinSemanticFace(
  body: SliceBody,
  rawFace: string,
  targetId: string,
  construct: string,
): {
  readonly name: string;
  readonly faceIdx: number;
  readonly centroid: [number, number, number];
  readonly normal?: [number, number, number];
  readonly centerUV: [number, number];
  readonly originUV: [number, number];
  readonly enclosureCenterUV: [number, number];
} {
  const cleaned = unquoteStr(rawFace);
  const lower = cleaned.toLowerCase();
  const dirVec = WAVE7C_DIR_VECTORS[lower] ?? SHELL_OPEN_DIRS[lower] ?? SHEET_DIR_VECTORS[lower];
  if (dirVec) {
    const preferInner = lower === 'floor';
    interface FaceCand {
      readonly idx: number;
      readonly name: string;
      readonly centroid: [number, number, number];
      readonly normal: [number, number, number];
      readonly proj: number;
      readonly area: number;
      readonly isSkin: boolean;
      readonly isSyntheticOrMerged: boolean;
    }
    const allCands: FaceCand[] = [];
    for (let i = 0; i < body.mesh.faces.length; i++) {
      const f = body.mesh.faces[i];
      if (!f.name || f.kind !== 'plane' || !f.normal) continue;
      if (dot3(f.normal, dirVec) < 0.85) continue;
      const c: [number, number, number] = f.centroid
        ? [f.centroid[0], f.centroid[1], f.centroid[2]]
        : faceCentroidOfMesh(body, i);
      allCands.push({
        idx: i,
        name: f.name,
        centroid: c,
        normal: [f.normal[0], f.normal[1], f.normal[2]],
        proj: dot3(c, dirVec),
        area: f.area ?? 0,
        isSkin: isSheetSkinFace(body, i),
        isSyntheticOrMerged: f.isSynthetic ?? ((f.isMergedDisplayFace ?? f.name.includes('+')) || /\.(?:out|in)\.crest(?:\.|$)/i.test(f.name)),
      });
    }
    if (allCands.length === 0) {
      throw new Error(`${construct} could not find a planar "${lower}" face on "${targetId}"`);
    }
    // #6444/#6448: preserve #5851 opposing-skin priority first, then exclude synthetic/merged
    // faces via structured `isSynthetic` metadata (with legacy fallback).
    const skinCands = allCands.filter((c) => c.isSkin);
    const primary = skinCands.length > 0 ? skinCands : allCands;
    const baseCands = primary.filter((c) => !c.isSyntheticOrMerged);
    const pool = baseCands.length > 0 ? baseCands : primary;
    pool.sort((a, b) =>
      skinCands.length > 0
        ? compareSheetSkinFaceCandidates(a, b, preferInner)
        : comparePlanarFaceCandidates(a, b, preferInner),
    );
    const best = pool[0];
    return {
      name: best.name,
      faceIdx: best.idx,
      centroid: best.centroid,
      normal: best.normal,
      centerUV: sheetFaceCenterUV(body, best.idx),
      originUV: sheetFaceOriginUV(body, best.idx),
      enclosureCenterUV: enclosureFaceCenterUV(body, best.idx),
    };
  }

  const resolved = resolvePlanarSemanticFace(body, rawFace, targetId, construct);
  const idx = body.mesh.faces.findIndex((f) => f.name === resolved.name);
  return {
    ...resolved,
    faceIdx: idx >= 0 ? idx : 0,
    centerUV: idx >= 0 ? sheetFaceCenterUV(body, idx) : [0, 0],
    originUV: idx >= 0 ? sheetFaceOriginUV(body, idx) : [0, 0],
    enclosureCenterUV: idx >= 0 ? enclosureFaceCenterUV(body, idx) : [0, 0],
  };
}

function loopSketchToPathSegments(
  skNode: Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }>,
): SheetPathSegment[] {
  const closed = skNode.closed !== false;
  const segs = skNode.segments;
  const out: SheetPathSegment[] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind !== 'line' && seg.kind !== 'arc') {
      throw new Error('sheet_path_flange supports line and circular-arc path segments');
    }
    const start: [number, number] = [Number(seg.start[0]), Number(seg.start[1])];
    let end: [number, number];
    if (seg.end) {
      end = [Number(seg.end[0]), Number(seg.end[1])];
    } else if (i + 1 < segs.length) {
      end = [Number(segs[i + 1].start[0]), Number(segs[i + 1].start[1])];
    } else if (closed) {
      end = [Number(segs[0].start[0]), Number(segs[0].start[1])];
    } else if (skNode.end) {
      end = [Number(skNode.end[0]), Number(skNode.end[1])];
    } else {
      throw new Error('sheet_path_flange open loop sketch is missing an endpoint');
    }
    if (seg.kind === 'line') {
      out.push({ kind: 'line', start, end });
    } else {
      out.push({
        kind: 'arc',
        start,
        end,
        center: [Number(seg.center[0]), Number(seg.center[1])],
        direction: seg.direction,
      });
    }
  }
  return out;
}

function maxWebWidthForArcSegments(
  segments: readonly SheetPathSegment[],
  side: 'left' | 'right',
  refU: number,
): number {
  const flangeSide: 'left' | 'right' = side === 'left' ? 'right' : 'left';
  let maxWeb = Infinity;
  for (const seg of segments) {
    if (seg.kind !== 'arc') continue;
    const sx = Number(seg.start[0]);
    const sy = Number(seg.start[1]);
    const cx = Number(seg.center[0]);
    const cy = Number(seg.center[1]);
    const r = Math.hypot(sx - cx, sy - cy);
    if (!(r > 1e-4)) continue;
    const a0 = Math.atan2(sy - cy, sx - cx);
    const sign = seg.direction === 'ccw' ? 1 : -1;
    const t0: [number, number] = [-Math.sin(a0) * sign, Math.cos(a0) * sign];
    const w0: [number, number] = flangeSide === 'right' ? [t0[1], -t0[0]] : [-t0[1], t0[0]];
    const e0: [number, number] = [(sx - cx) / r, (sy - cy) / r];
    const radialSign = w0[0] * e0[0] + w0[1] * e0[1] >= 0 ? 1 : -1;
    if (radialSign > 0) {
      const cap = r + refU - 1.0;
      if (cap < maxWeb) maxWeb = cap;
    }
  }
  return maxWeb;
}

function analyzeOpenPolylineCorners(
  pts: readonly [number, number][],
): {
  readonly hasTurns: boolean;
  readonly turns: readonly number[];
  readonly maxFeasibleR: number;
} {
  const n = pts.length;
  if (n < 3) return { hasTurns: false, turns: [], maxFeasibleR: Infinity };
  const segLens: number[] = new Array(n - 1);
  const segDirs: [number, number][] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const d = Math.hypot(dx, dy);
    if (!(d > 1e-6)) {
      throw new Error(`sheet_path_flange path requires distinct consecutive vertices (segment ${i})`);
    }
    segLens[i] = d;
    segDirs[i] = [dx / d, dy / d];
  }
  const turns: number[] = new Array(n).fill(0);
  let hasTurns = false;
  for (let i = 1; i <= n - 2; i++) {
    const uIn = segDirs[i - 1];
    const uOut = segDirs[i];
    const crossZ = uIn[0] * uOut[1] - uIn[1] * uOut[0];
    const dotXY = clamp(uIn[0] * uOut[0] + uIn[1] * uOut[1], -1, 1);
    const signedTurn = Math.atan2(crossZ, dotXY);
    if (Math.abs(signedTurn) > 1e-4) {
      turns[i] = signedTurn;
      hasTurns = true;
    }
  }
  if (!hasTurns) return { hasTurns: false, turns, maxFeasibleR: Infinity };
  let maxFeasibleR = Infinity;
  for (let i = 0; i < n - 1; i++) {
    const tA = Math.tan(Math.abs(turns[i]) / 2);
    const tB = Math.tan(Math.abs(turns[i + 1]) / 2);
    const denom = tA + tB;
    if (denom > 1e-9) {
      const lim = (segLens[i] - 0.5) / denom;
      if (lim < maxFeasibleR) maxFeasibleR = lim;
    }
  }
  return { hasTurns, turns, maxFeasibleR };
}

function computeProfileMaxOutwardU(
  thickness: number,
  bendRadius: number,
  angleDeg: number,
  straightLeg: number,
): number {
  const theta = (angleDeg * Math.PI) / 180;
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const pIn1U = bendRadius * sinT;
  const pOut1U = (bendRadius + thickness) * sinT;
  const pIn2U = pIn1U + straightLeg * cosT;
  const pOut2U = pOut1U + straightLeg * cosT;
  return Math.max(0, pIn1U, pOut1U, pIn2U, pOut2U);
}

function computeFilletedClosedPolylineSegments(
  rawPts: readonly [number, number][],
  pathPlane: DocPlane | undefined,
  userCornerR: number | undefined,
  params: {
    readonly thickness: number;
    readonly bendRadius: number;
    readonly effAngle: number;
    readonly effSide: 'left' | 'right';
    readonly resolvedLength: number;
    readonly lenOffset: number;
    readonly refU: number;
    readonly initialWidth: number | undefined;
    readonly pickDefaultWidth: (segments?: readonly SheetPathSegment[], maxCornerCapR?: number) => number;
  },
): { segments: SheetPathSegment[]; resolvedWidth: number | undefined } {
  const dedup: [number, number][] = rawPts.map(([x, y]) => [x, y]);
  if (
    dedup.length >= 4 &&
    Math.hypot(dedup[dedup.length - 1][0] - dedup[0][0], dedup[dedup.length - 1][1] - dedup[0][1]) <= 1e-6
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) {
    throw new Error('sheet_path_flange closed path requires at least 3 distinct vertices');
  }
  const pts2: [number, number][] = [];
  for (let i = 0; i < dedup.length; i++) {
    const prev = dedup[(i - 1 + dedup.length) % dedup.length];
    const cur = dedup[i];
    const next = dedup[(i + 1) % dedup.length];
    const dx1 = cur[0] - prev[0];
    const dy1 = cur[1] - prev[1];
    const dx2 = next[0] - cur[0];
    const dy2 = next[1] - cur[1];
    const l1 = Math.hypot(dx1, dy1);
    const l2 = Math.hypot(dx2, dy2);
    if (!(l1 > 1e-6) || !(l2 > 1e-6)) {
      throw new Error(`sheet_path_flange path requires distinct consecutive vertices (segment ${i})`);
    }
    const crossZ = (dx1 * dy2 - dy1 * dx2) / (l1 * l2);
    const dotXY = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
    if (Math.abs(crossZ) <= 1e-6 && dotXY > 0) continue;
    pts2.push(cur);
  }
  const m = pts2.length;
  if (m < 3) {
    throw new Error('sheet_path_flange closed path must enclose non-zero area');
  }
  const segLens: number[] = new Array(m);
  const segDirs: [number, number][] = new Array(m);
  for (let i = 0; i < m; i++) {
    const p0 = pts2[i];
    const p1 = pts2[(i + 1) % m];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const d = Math.hypot(dx, dy);
    if (!(d > 1e-6)) {
      throw new Error(`sheet_path_flange path requires distinct consecutive vertices (segment ${i})`);
    }
    segLens[i] = d;
    segDirs[i] = [dx / d, dy / d];
  }
  const turns: number[] = new Array(m).fill(0);
  for (let i = 0; i < m; i++) {
    const uIn = segDirs[(i - 1 + m) % m];
    const uOut = segDirs[i];
    const crossZ = uIn[0] * uOut[1] - uIn[1] * uOut[0];
    const dotXY = clamp(uIn[0] * uOut[0] + uIn[1] * uOut[1], -1, 1);
    turns[i] = Math.atan2(crossZ, dotXY);
  }
  let maxFeasibleR = Infinity;
  for (let i = 0; i < m; i++) {
    const tA = Math.tan(Math.abs(turns[i]) / 2);
    const tB = Math.tan(Math.abs(turns[(i + 1) % m]) / 2);
    const denom = tA + tB;
    if (denom > 1e-9) {
      const lim = (segLens[i] - 0.5) / denom;
      if (lim < maxFeasibleR) maxFeasibleR = lim;
    }
  }
  let nextWidth = params.initialWidth;
  let effCornerR: number;
  if (userCornerR !== undefined) {
    effCornerR = userCornerR;
  } else {
    const straightLeg = Math.max(1, params.resolvedLength - params.lenOffset);
    const maxU = computeProfileMaxOutwardU(params.thickness, params.bendRadius, params.effAngle, straightLeg);
    const widthForClearance = nextWidth ?? params.pickDefaultWidth(undefined, maxFeasibleR);
    if (nextWidth === undefined) nextWidth = widthForClearance;
    const minU = params.refU - widthForClearance;
    let neededR = params.bendRadius;
    for (const turn of turns) {
      if (Math.abs(turn) <= 1e-4) continue;
      const radialSign = turn > 0
        ? (params.effSide === 'left' ? 1 : -1)
        : (params.effSide === 'left' ? -1 : 1);
      const req = radialSign > 0 ? Math.max(0, -minU) + 1.0 : Math.max(0, maxU) + 1.0;
      if (req > neededR) neededR = req;
    }
    effCornerR = neededR <= maxFeasibleR
      ? neededR
      : maxFeasibleR > 0.5
        ? Math.max(Math.min(params.bendRadius, maxFeasibleR), Math.min(neededR, maxFeasibleR))
        : params.bendRadius;
  }
  const loopNode = buildRoundedPolygonFromPoints(pts2, effCornerR, pathPlane ?? XY_PLANE);
  const outSegs = loopSketchToPathSegments(loopNode);
  if (nextWidth === undefined) nextWidth = params.pickDefaultWidth(outSegs);
  return { segments: outSegs, resolvedWidth: nextWidth };
}

export interface SheetPathFlangeBuildInput {
  readonly skRec?: SketchRecord;
  readonly inlinePath?: readonly [number, number][];
  readonly closed?: boolean;
  readonly explicitCornerR?: number;
  readonly width?: number;
  readonly length?: number;
  readonly thickness: number;
  readonly bendRadius: number;
  readonly kFactor: number;
  readonly angle?: number;
  readonly side?: 'left' | 'right';
  readonly direction?: 'up' | 'down';
  readonly measure?: 'outer' | 'inner' | 'tangent';
  readonly position?: 'material-inside' | 'material-outside' | 'bend-outside';
  readonly pushSketchNode: (node: ModelNode) => number;
}

/**
 * Resolves `sheet_path_flange` sketch/inline path geometry and defaulted `width`/`length`
 * so documented `from=<sketch>` (including `path ... corner_r=`), inline `path=[...]`,
 * and single-dimension `width=` or `len=` invocations produce valid G1 segments.
 */
export function buildSheetPathFlangeNode(input: SheetPathFlangeBuildInput): ModelNode {
  const {
    skRec,
    inlinePath,
    closed,
    explicitCornerR,
    thickness,
    bendRadius,
    kFactor,
    angle,
    side,
    direction,
    measure,
    position,
    pushSketchNode,
  } = input;

  const effAngle = angle ?? 90;
  const effMeasure = measure ?? 'outer';
  const effPosition = position ?? 'material-inside';
  const effSide = side ?? 'left';
  const theta = (effAngle * Math.PI) / 180;
  const tanHalf = Math.tan(theta / 2);
  const ossb = (bendRadius + thickness) * tanHalf;
  const issb = bendRadius * tanHalf;
  const setback = effPosition === 'material-inside' ? ossb : effPosition === 'material-outside' ? issb : 0;
  const refU = effPosition === 'bend-outside' ? 0 : setback;
  const lenOffset = effMeasure === 'tangent' ? 0 : effMeasure === 'outer' ? ossb : issb;
  const minValidWidth = refU + Math.max(thickness, 2);
  const minValidLen = lenOffset + Math.max(thickness, 2);

  let resolvedLength = input.length;
  let resolvedWidth = input.width;
  if (resolvedLength === undefined && resolvedWidth !== undefined) {
    resolvedLength = Math.max(resolvedWidth, minValidLen);
  }
  if (resolvedLength === undefined && resolvedWidth === undefined) {
    const baseDefault = Math.max(thickness * 6, minValidWidth, minValidLen);
    resolvedLength = baseDefault;
  }

  const pickDefaultWidth = (segments?: readonly SheetPathSegment[], maxCornerCapR?: number): number => {
    const desired = Math.max(resolvedLength!, minValidWidth);
    let cap = Infinity;
    if (segments) {
      cap = Math.min(cap, maxWebWidthForArcSegments(segments, effSide, refU));
    }
    if (maxCornerCapR !== undefined && Number.isFinite(maxCornerCapR)) {
      cap = Math.min(cap, maxCornerCapR + refU - 1.0);
    }
    if (Number.isFinite(cap) && cap >= refU + 0.5) {
      return Math.min(desired, cap);
    }
    return desired;
  };

  let sketchIdx: number | undefined;
  let segments: SheetPathSegment[] | undefined;
  let path: [number, number][] | undefined;
  let plane: DocPlane | undefined;
  let resolvedClosed = closed;

  const resolveOpenPolyline = (
    rawPts: readonly [number, number][],
    pathPlane: DocPlane | undefined,
    cornerRFromSketch?: number,
  ): void => {
    const rawInfo = analyzeOpenPolylineCorners(rawPts);
    const pts2: [number, number][] = [rawPts[0]];
    for (let i = 1; i < rawPts.length - 1; i++) {
      const prev = pts2[pts2.length - 1];
      const cur = rawPts[i];
      const next = rawPts[i + 1];
      const dx1 = cur[0] - prev[0];
      const dy1 = cur[1] - prev[1];
      const dx2 = next[0] - cur[0];
      const dy2 = next[1] - cur[1];
      const l1 = Math.hypot(dx1, dy1);
      const l2 = Math.hypot(dx2, dy2);
      const crossZ = (dx1 * dy2 - dy1 * dx2) / (l1 * l2);
      const dotXY = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
      if (Math.abs(crossZ) <= 1e-6 && dotXY > 0) continue;
      pts2.push(cur);
    }
    if (rawPts.length >= 2) pts2.push(rawPts[rawPts.length - 1]);
    const info = pts2.length === rawPts.length ? rawInfo : analyzeOpenPolylineCorners(pts2);
    if (!info.hasTurns) {
      if (resolvedWidth === undefined) resolvedWidth = pickDefaultWidth();
      if (pathPlane) {
        segments = [];
        for (let i = 0; i < pts2.length - 1; i++) {
          segments.push({ kind: 'line', start: pts2[i], end: pts2[i + 1] });
        }
        plane = pathPlane;
        resolvedClosed = false;
      } else {
        path = pts2.map((p) => [p[0], p[1]]);
      }
      return;
    }

    const userCornerR = explicitCornerR ?? cornerRFromSketch;
    let effCornerR: number;
    if (userCornerR !== undefined) {
      effCornerR = userCornerR;
    } else {
      const straightLeg = Math.max(1, resolvedLength! - lenOffset);
      const maxU = computeProfileMaxOutwardU(thickness, bendRadius, effAngle, straightLeg);
      const widthForClearance = resolvedWidth ?? pickDefaultWidth(undefined, info.maxFeasibleR);
      if (resolvedWidth === undefined) resolvedWidth = widthForClearance;
      const minU = refU - widthForClearance;
      let neededR = bendRadius;
      for (const turn of info.turns) {
        if (Math.abs(turn) <= 1e-4) continue;
        const radialSign = turn > 0
          ? (effSide === 'left' ? 1 : -1)
          : (effSide === 'left' ? -1 : 1);
        const req = radialSign > 0 ? Math.max(0, -minU) + 1.0 : Math.max(0, maxU) + 1.0;
        if (req > neededR) neededR = req;
      }
      effCornerR = neededR <= info.maxFeasibleR
        ? neededR
        : info.maxFeasibleR > 0.5
          ? Math.max(Math.min(bendRadius, info.maxFeasibleR), Math.min(neededR, info.maxFeasibleR))
          : bendRadius;
    }
    const loopNode = buildFilletedOpenPathLoopNode(pts2, effCornerR, pathPlane ?? XY_PLANE);
    segments = loopSketchToPathSegments(loopNode);
    if (resolvedWidth === undefined) resolvedWidth = pickDefaultWidth(segments);
    if (pathPlane) plane = pathPlane;
    resolvedClosed = false;
  };

  if (skRec) {
    const pNode = skRec.profileNode;
    if (pNode.profile === 'polygon' && (pNode.closed === false || skRec.isPath)) {
      if (skRec.pathPoints3D) {
        const o = skRec.plane.origin;
        const n = skRec.plane.normal;
        for (const p of skRec.pathPoints3D) {
          const d = dot3([p[0] - Number(o[0]), p[1] - Number(o[1]), p[2] - Number(o[2])], n);
          if (!Number.isFinite(d) || Math.abs(d) > 1e-4) {
            throw new Error('sheet_path_flange path sketch must lie on the sketch plane');
          }
        }
      }
      const pts2 = pNode.points.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
      resolveOpenPolyline(pts2, skRec.plane, skRec.pathCornerR);
    } else if (pNode.profile === 'loop' && pNode.closed === false) {
      const rawSegs = loopSketchToPathSegments(pNode);
      if (rawSegs.length >= 1 && rawSegs.every((s) => s.kind === 'line')) {
        const pts2: [number, number][] = [
          [Number(rawSegs[0].start[0]), Number(rawSegs[0].start[1])],
          ...rawSegs.map((s) => { const e = s.end ?? s.start; return [Number(e[0]), Number(e[1])] as [number, number]; }),
        ];
        resolveOpenPolyline(pts2, skRec.plane, skRec.pathCornerR);
      } else {
        segments = rawSegs;
        if (resolvedWidth === undefined) resolvedWidth = pickDefaultWidth(segments);
        plane = skRec.plane;
        resolvedClosed = false;
      }
    } else if (pNode.profile === 'rectangle') {
      const x0 = Number(pNode.min[0]), y0 = Number(pNode.min[1]);
      const x1 = Number(pNode.max[0]), y1 = Number(pNode.max[1]);
      {
      const closedRes = computeFilletedClosedPolylineSegments([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], skRec.plane, explicitCornerR ?? skRec.pathCornerR, {
        thickness, bendRadius, effAngle, effSide, resolvedLength: resolvedLength!, lenOffset, refU, initialWidth: resolvedWidth, pickDefaultWidth,
      });
      segments = closedRes.segments;
      resolvedWidth = closedRes.resolvedWidth;
      if (skRec.plane) plane = skRec.plane;
      resolvedClosed = true;
    }
    } else if (pNode.profile === 'polygon') {
      const pts2 = pNode.points.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
      {
      const closedRes = computeFilletedClosedPolylineSegments(pts2, skRec.plane, explicitCornerR ?? skRec.pathCornerR, {
        thickness, bendRadius, effAngle, effSide, resolvedLength: resolvedLength!, lenOffset, refU, initialWidth: resolvedWidth, pickDefaultWidth,
      });
      segments = closedRes.segments;
      resolvedWidth = closedRes.resolvedWidth;
      if (skRec.plane) plane = skRec.plane;
      resolvedClosed = true;
    }
    } else if (pNode.profile === 'loop' && pNode.segments.length >= 3 && pNode.segments.every((s) => s.kind === 'line')) {
      const pts2 = pNode.segments.map((s) => [Number(s.start[0]), Number(s.start[1])] as [number, number]);
      {
      const closedRes = computeFilletedClosedPolylineSegments(pts2, skRec.plane, explicitCornerR ?? skRec.pathCornerR, {
        thickness, bendRadius, effAngle, effSide, resolvedLength: resolvedLength!, lenOffset, refU, initialWidth: resolvedWidth, pickDefaultWidth,
      });
      segments = closedRes.segments;
      resolvedWidth = closedRes.resolvedWidth;
      if (skRec.plane) plane = skRec.plane;
      resolvedClosed = true;
    }
    } else {
      if (pNode.profile === 'loop') {
        const loopSegs = loopSketchToPathSegments(pNode);
        if (resolvedWidth === undefined) resolvedWidth = pickDefaultWidth(loopSegs);
      } else if (pNode.profile === 'circle') {
        const cr = Number(pNode.radius);
        if (resolvedWidth === undefined) {
          resolvedWidth = pickDefaultWidth(undefined, Number.isFinite(cr) ? cr : undefined);
        }
      } else if (resolvedWidth === undefined) {
        resolvedWidth = pickDefaultWidth();
      }
      sketchIdx = pushSketchNode(pNode);
    }
  } else if (inlinePath) {
    if (closed === true) {
      const closedRes = computeFilletedClosedPolylineSegments(inlinePath, undefined, explicitCornerR, {
        thickness, bendRadius, effAngle, effSide, resolvedLength: resolvedLength!, lenOffset, refU, initialWidth: resolvedWidth, pickDefaultWidth,
      });
      segments = closedRes.segments;
      resolvedWidth = closedRes.resolvedWidth;
      resolvedClosed = true;
    } else {
      resolveOpenPolyline(inlinePath, undefined, undefined);
    }
  }

  return {
    kind: 'sheet-path-flange',
    ...(sketchIdx !== undefined ? { sketch: sketchIdx } : {}),
    ...(segments ? { segments } : {}),
    ...(path ? { path } : {}),
    ...(plane ? { plane } : {}),
    ...(resolvedClosed !== undefined ? { closed: resolvedClosed } : {}),
    ...(side !== undefined ? { side } : {}),
    ...(direction !== undefined ? { direction } : {}),
    width: resolvedWidth!,
    length: resolvedLength!,
    ...(angle !== undefined ? { angle } : {}),
    thickness,
    bendRadius,
    kFactor,
    ...(measure !== undefined ? { measure } : {}),
    ...(position !== undefined ? { position } : {}),
  };
}
