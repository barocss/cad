import { projectBrepHiddenLines } from '@barocss/cad/brep';
import { curveDomain, evaluateCurve, type Brep, type BrepProjection, type HiddenLineView } from '@barocss/cad';
import { curvePoints } from './curves.js';
import { preparedMeshFor } from './fill-visibility.js';
import { encodePng } from './png.js';
import { rasterSegment } from './raster.js';
import {
  clipSegmentByPlane,
  clipTriangleByPlane,
  clipTriangleCutSegment,
  computeDistanceTransform,
  drawBadge,
  rasterDepthTestedSegment,
  rasterShadedDepthTriangle,
} from './inspect-raster.js';
import {
  cameraToView,
  PRINCIPAL_VIEW_IDS,
  principalViewsFor,
  VIEW_IDS,
  viewsFor,
  type Orientation,
  type PrincipalViewId,
  type ViewId,
} from './views.js';
import type { ProjectionCamera } from './project.js';

export type InspectionShading = 'none' | 'flat' | 'shaded';
export type InspectionLabelMode = 'faces' | 'edges' | 'both' | 'none';

export interface InspectionFaceMeta {
  readonly name: string;
  readonly aliases?: readonly string[];
}

export interface InspectionMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly faces: readonly InspectionFaceMeta[];
  /** Face index per vertex (matching DisplayMesh.faceOfVertex), or omitted when faceRanges is supplied. */
  readonly faceOfVertex?: ArrayLike<number>;
  /** Explicit triangle index ranges per face (matching tessellateBrep output). */
  readonly faceRanges?: readonly { readonly faceIndex: number; readonly indexOffset: number; readonly indexCount: number }[];
}

export interface InspectionViewInput {
  readonly id: string;
  readonly view: HiddenLineView;
  readonly projection?: BrepProjection;
}

export interface InspectionOptions {
  /** Custom view specs (1–6 views). When omitted, uses camera, sixViews, or standard 4-view sheet. */
  readonly views?: readonly InspectionViewInput[];
  /** Single custom orthographic camera (mutually exclusive with views). */
  readonly camera?: ProjectionCamera;
  /** Render the 6 standard third-angle principal orthographic views in a 3×2 sheet. */
  readonly sixViews?: boolean;
  /** Standard orientation ('y-' default, 'y+' for opposite four-view). */
  readonly orientation?: Orientation;
  /** Optional display view ID remapping (e.g. front->back, right->left for opposite sheets). */
  readonly viewLabels?: Readonly<Record<string, string>>;
  /** Pixel size of each cell. Default: 500 (so 2x2 sheet = 1000x1000). */
  readonly cellSize?: number;
  /** Optional explicit per-cell width in pixels (overrides cellSize horizontally for rectangular views). */
  readonly cellWidth?: number;
  /** Optional explicit per-cell height in pixels (overrides cellSize vertically for rectangular views). */
  readonly cellHeight?: number;
  /** Margin inside each cell in pixels. Default: 28. */
  readonly padding?: number;
  /** Optional viewport fill fraction in `(0, 1]` (overrides padding-based ortho framing for 1:1 WebGPU/CPU parity). */
  readonly fill?: number;
  /** Draw thin dashed hidden lines beneath visible outlines. Default: true. */
  readonly hiddenLines?: boolean;
  /** Face fill mode: 'none' (wireframe), 'flat' (uniform light gray), 'shaded' (normal-based CPU shading). Default: 'flat'. */
  readonly shading?: InspectionShading;
  /** Set-of-Mark label overlay mode. Default: 'faces'. */
  readonly labels?: InspectionLabelMode;
  /** Minimum visible pixels required to place a face Set-of-Mark badge. Default: 60. */
  readonly labelMinPixels?: number;
  /** Minimum projected screen length (px) to place an edge Set-of-Mark badge. Default: 22. */
  readonly edgeLabelMinPixels?: number;
  /** Face names/aliases to highlight in red tint and ring their labels. */
  readonly highlightFaces?: readonly string[];
  /** Edge names to highlight in red stroke and ring their labels. */
  readonly highlightEdges?: readonly string[];
  /** HLR / tessellation curve quality when auto-tessellating B-reps. Default: 12. */
  readonly segmentsPerQuarter?: number;
  /** Draw thin gray separator borders around cells in multi-view layouts. Default: true. */
  readonly frameCells?: boolean;
  /** Optional prefixes for multi-body B-rep edge names. */
  readonly prefixes?: readonly string[];
  /** Optional clipping plane in 3D world space: keeps points with dot(p, normal) <= offset. */
  readonly clipPlane?: { readonly normal: readonly [number, number, number]; readonly offset: number };
}

export interface InspectionViewStats {
  readonly visibleFaces: string[];
  readonly visibleEdges: string[];
  readonly mmPerPx: number;
}

export interface InspectionResult {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Face Set-of-Mark legend: badge number ("1", "2", ...) -> face name. */
  readonly legend: Record<string, string>;
  /** Edge Set-of-Mark legend: badge ("E1", "E2", ...) -> edge name. */
  readonly edgeLegend: Record<string, string>;
  readonly views: Record<string, InspectionViewStats>;
  readonly notes: string[];
}

/** Build InspectionMesh descriptors from native B-reps using the shared WeakMap tessellation cache. */
export function inspectionMeshesFromBreps(
  breps: readonly Brep[],
  segmentsPerQuarter = 12,
  prefixes?: readonly string[],
): InspectionMesh[] {
  return breps.map((brep, bi) => {
    const prefix = prefixes?.[bi] ?? '';
    const { mesh } = preparedMeshFor(brep, segmentsPerQuarter);
    const faceById = new Map(brep.faces.map(f => [f.id, f]));
    const faces: InspectionFaceMeta[] = [];
    const faceRanges: { faceIndex: number; indexOffset: number; indexCount: number }[] = [];
    mesh.faces.forEach((mf, fi) => {
      const bf = faceById.get(mf.faceId);
      const primary = prefix + (bf?.name ?? mf.faceId);
      const aliases = bf?.name && bf.name !== mf.faceId ? [prefix + mf.faceId] : undefined;
      faces.push(aliases ? { name: primary, aliases } : { name: primary });
      faceRanges.push({ faceIndex: fi, indexOffset: mf.indexOffset, indexCount: mf.indexCount });
    });
    return { positions: mesh.positions, indices: mesh.indices, faces, faceRanges };
  });
}

/**
 * Re-entrant Headless AI Visual Oracle renderer.
 * Renders 1–4 orthographic/isometric views with exact HLR edges, optional CPU shading,
 * Set-of-Mark face & edge labels, highlights, clip-plane preview, and structured legend metadata.
 * Zero module-global mutable buffers — safe for concurrent calls in Node/MCP/CI.
 */
export async function renderInspectionSheet(
  meshes: readonly InspectionMesh[],
  breps: readonly Brep[],
  options: InspectionOptions = {},
): Promise<InspectionResult> {
  const cellSize = options.cellSize ?? 500;
  const cellW = options.cellWidth ?? cellSize;
  const cellH = options.cellHeight ?? cellSize;
  const padding = options.padding ?? 28;
  const fill = options.fill;
  const hiddenLines = options.hiddenLines ?? true;
  const shading: InspectionShading = options.shading ?? 'flat';
  const labelMode: InspectionLabelMode = options.labels ?? 'faces';
  const labelMinPixels = options.labelMinPixels ?? 60;
  const edgeLabelMinPixels = options.edgeLabelMinPixels ?? 22;
  const segmentsPerQuarter = options.segmentsPerQuarter ?? 12;
  const frameCells = options.frameCells ?? true;

  if (!Number.isInteger(cellW) || cellW < 64 || cellW > 4096 || !Number.isInteger(cellH) || cellH < 64 || cellH > 4096) {
    throw new Error('cellSize/cellWidth/cellHeight must be integers between 64 and 4096.');
  }
  if (!Number.isFinite(padding) || padding < 0 || padding * 2 >= Math.min(cellW, cellH)) {
    throw new Error('padding must leave a positive drawing area inside each cell.');
  }
  if (fill !== undefined && (!Number.isFinite(fill) || fill <= 0 || fill > 1)) {
    throw new Error('fill must be a finite number in (0, 1].');
  }
  if (!Number.isInteger(segmentsPerQuarter) || segmentsPerQuarter < 1 || segmentsPerQuarter > 256) {
    throw new Error('segmentsPerQuarter must be an integer between 1 and 256.');
  }
  if (!Number.isFinite(labelMinPixels) || labelMinPixels < 0) {
    throw new Error('labelMinPixels must be a non-negative finite number.');
  }
  if (!Number.isFinite(edgeLabelMinPixels) || edgeLabelMinPixels < 0) {
    throw new Error('edgeLabelMinPixels must be a non-negative finite number.');
  }

  let viewSpecs: readonly InspectionViewInput[];
  if (options.views?.length) {
    viewSpecs = options.views;
  } else if (options.camera) {
    viewSpecs = [{ id: 'camera', view: cameraToView(options.camera, 'Inspection camera') }];
  } else if (options.sixViews) {
    const defs = principalViewsFor(options.orientation ?? 'y-');
    viewSpecs = PRINCIPAL_VIEW_IDS.map((id: PrincipalViewId) => ({ id, view: defs[id] }));
  } else {
    const defs = viewsFor(options.orientation ?? 'y-');
    viewSpecs = VIEW_IDS.map((id: ViewId) => ({ id, view: defs[id] }));
  }
  if (!viewSpecs.length || viewSpecs.length > 6) {
    throw new Error('Inspection sheet supports between 1 and 6 views.');
  }

  const cols = viewSpecs.length === 1 ? 1 : viewSpecs.length <= 4 ? 2 : 3;
  const rows = Math.ceil(viewSpecs.length / cols);
  const W = cols * cellW;
  const H = rows * cellH;

  const hotFaces = new Set(options.highlightFaces ?? []);
  const hotEdges = new Set(options.highlightEdges ?? []);

  const faceBase: number[] = [];
  let nFaces = 0;
  for (const m of meshes) {
    faceBase.push(nFaces);
    nFaces += m.faces.length;
  }
  const faceNames: string[] = new Array(nFaces);
  const hotFaceFlags = new Uint8Array(nFaces);
  meshes.forEach((m, bi) => {
    for (let f = 0; f < m.faces.length; f++) {
      const meta = m.faces[f];
      const idx = faceBase[bi] + f;
      faceNames[idx] = meta.name;
      hotFaceFlags[idx] = hotFaces.has(meta.name) || (meta.aliases?.some(a => hotFaces.has(a)) ?? false) ? 1 : 0;
    }
  });

  // Normalize clip plane if supplied.
  let clip: { nx: number; ny: number; nz: number; offset: number } | null = null;
  if (options.clipPlane) {
    const [nx, ny, nz] = options.clipPlane.normal;
    const nl = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(nl) || nl === 0 || !Number.isFinite(options.clipPlane.offset)) {
      throw new Error('clipPlane requires a finite nonzero normal and finite offset.');
    }
    clip = { nx: nx / nl, ny: ny / nl, nz: nz / nl, offset: options.clipPlane.offset / nl };
  }

  // Per-call buffers (strictly re-entrant).
  const img = new Uint8ClampedArray(W * H * 4).fill(255);
  const ids = new Int32Array(cellW * cellH);
  const depth = new Float32Array(cellW * cellH);
  const shadeBuf = shading === 'shaded' ? new Uint8Array(cellW * cellH) : null;
  const dist = new Float32Array(cellW * cellH);

  const faceNumbers = new Map<string, number>();
  const edgeNumbers = new Map<string, number>();
  const outViews: Record<string, InspectionViewStats> = {};

  const labelFaces = labelMode === 'faces' || labelMode === 'both';
  const labelEdges = labelMode === 'edges' || labelMode === 'both';

  viewSpecs.forEach((spec, vi) => {
    const pr =
      spec.projection ??
      projectBrepHiddenLines(breps, spec.view, {
        segmentsPerQuarter,
        ...(options.prefixes ? { prefixes: options.prefixes } : {}),
      });
    const ox = (vi % cols) * cellW;
    const oy = Math.floor(vi / cols) * cellH;

    const spanX = Math.max(1e-9, pr.max[0] - pr.min[0]);
    const spanY = Math.max(1e-9, pr.max[1] - pr.min[1]);
    const scale = fill !== undefined
      ? Math.min((cellW * fill) / spanX, (cellH * fill) / spanY)
      : Math.min((cellW - 2 * padding) / spanX, (cellH - 2 * padding) / spanY);
    const cx = (cellW - spanX * scale) / 2;
    const cy = (cellH - spanY * scale) / 2;
    const X = (u: number) => cx + (u - pr.min[0]) * scale;
    const Y = (v: number) => cellH - cy - (v - pr.min[1]) * scale;
    const mmPerPx = Math.round(1e4 / scale) / 1e4;

    const R = pr.right, U = pr.up, T = pr.toward;
    // Key light direction slightly angled relative to view direction for readable 3D curvature.
    const lx0 = T[0] * 0.8 + U[0] * 0.45 + R[0] * 0.35;
    const ly0 = T[1] * 0.8 + U[1] * 0.45 + R[1] * 0.35;
    const lz0 = T[2] * 0.8 + U[2] * 0.45 + R[2] * 0.35;
    const ll = Math.hypot(lx0, ly0, lz0) || 1;
    const lx = lx0 / ll, ly = ly0 / ll, lz = lz0 / ll;

    ids.fill(-1);
    depth.fill(-Infinity);
    if (shadeBuf) shadeBuf.fill(255);

    const emitTri = (
      p0: readonly [number, number, number],
      p1: readonly [number, number, number],
      p2: readonly [number, number, number],
      faceId: number,
    ) => {
      let sVal = 255;
      if (shadeBuf) {
        const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
        const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const nl = Math.hypot(nx, ny, nz);
        const ndotl = nl > 1e-12 ? Math.abs((nx * lx + ny * ly + nz * lz) / nl) : 0.85;
        sVal = Math.round((0.68 + 0.32 * ndotl) * 255);
      }
      const ax = X(p0[0] * R[0] + p0[1] * R[1] + p0[2] * R[2]);
      const ay = Y(p0[0] * U[0] + p0[1] * U[1] + p0[2] * U[2]);
      const az = p0[0] * T[0] + p0[1] * T[1] + p0[2] * T[2];
      const bx = X(p1[0] * R[0] + p1[1] * R[1] + p1[2] * R[2]);
      const by = Y(p1[0] * U[0] + p1[1] * U[1] + p1[2] * U[2]);
      const bz = p1[0] * T[0] + p1[1] * T[1] + p1[2] * T[2];
      const cxp = X(p2[0] * R[0] + p2[1] * R[1] + p2[2] * R[2]);
      const cyp = Y(p2[0] * U[0] + p2[1] * U[1] + p2[2] * U[2]);
      const cz = p2[0] * T[0] + p2[1] * T[1] + p2[2] * T[2];
      rasterShadedDepthTriangle(ids, depth, shadeBuf, cellW, cellH, ax, ay, az, bx, by, bz, cxp, cyp, cz, faceId, sVal);
    };

    const cutSegments: [[number, number, number], [number, number, number]][] = [];

    if (shading !== 'none' || labelFaces || clip) {
      const r0 = R[0], r1 = R[1], r2 = R[2];
      const u0 = U[0], u1 = U[1], u2 = U[2];
      const t0 = T[0], t1 = T[1], t2 = T[2];
      const minX = pr.min[0], minY = pr.min[1];
      meshes.forEach((m, bi) => {
        const P = m.positions, I = m.indices, base = faceBase[bi];
        if (!clip) {
          const vCount = P.length / 3;
          const proj = new Float64Array(vCount * 3);
          for (let v = 0, o = 0; v < vCount; v++, o += 3) {
            const x = P[o], y = P[o + 1], z = P[o + 2];
            proj[o] = cx + ((x * r0 + y * r1 + z * r2) - minX) * scale;
            proj[o + 1] = cellH - cy - ((x * u0 + y * u1 + z * u2) - minY) * scale;
            proj[o + 2] = x * t0 + y * t1 + z * t2;
          }
          const drawProjectedRange = (start: number, end: number, fixedFace?: number) => {
            for (let t = start; t < end; t += 3) {
              const ia = I[t] * 3, ib = I[t + 1] * 3, ic = I[t + 2] * 3;
              const fid = fixedFace !== undefined ? base + fixedFace : base + (m.faceOfVertex ? m.faceOfVertex[I[t]] : 0);
              let sVal = 255;
              if (shadeBuf) {
                const p0x = P[ia], p0y = P[ia + 1], p0z = P[ia + 2];
                const e1x = P[ib] - p0x, e1y = P[ib + 1] - p0y, e1z = P[ib + 2] - p0z;
                const e2x = P[ic] - p0x, e2y = P[ic + 1] - p0y, e2z = P[ic + 2] - p0z;
                const nx = e1y * e2z - e1z * e2y;
                const ny = e1z * e2x - e1x * e2z;
                const nz = e1x * e2y - e1y * e2x;
                const nl = Math.hypot(nx, ny, nz);
                const ndotl = nl > 1e-12 ? Math.abs((nx * lx + ny * ly + nz * lz) / nl) : 0.85;
                sVal = Math.round((0.68 + 0.32 * ndotl) * 255);
              }
              rasterShadedDepthTriangle(
                ids, depth, shadeBuf, cellW, cellH,
                proj[ia], proj[ia + 1], proj[ia + 2],
                proj[ib], proj[ib + 1], proj[ib + 2],
                proj[ic], proj[ic + 1], proj[ic + 2],
                fid, sVal,
              );
            }
          };
          if (m.faceRanges) {
            for (const fr of m.faceRanges) drawProjectedRange(fr.indexOffset, fr.indexOffset + fr.indexCount, fr.faceIndex);
          } else {
            drawProjectedRange(0, I.length);
          }
          return;
        }
        const drawRange = (start: number, end: number, fixedFace?: number) => {
          for (let t = start; t < end; t += 3) {
            const ia = I[t] * 3, ib = I[t + 1] * 3, ic = I[t + 2] * 3;
            const fid = fixedFace !== undefined ? base + fixedFace : base + (m.faceOfVertex ? m.faceOfVertex[I[t]] : 0);
            const p0: [number, number, number] = [P[ia], P[ia + 1], P[ia + 2]];
            const p1: [number, number, number] = [P[ib], P[ib + 1], P[ib + 2]];
            const p2: [number, number, number] = [P[ic], P[ic + 1], P[ic + 2]];
            for (const tri of clipTriangleByPlane(p0, p1, p2, clip.nx, clip.ny, clip.nz, clip.offset)) {
              emitTri(tri[0], tri[1], tri[2], fid);
            }
            const cutSeg = clipTriangleCutSegment(p0, p1, p2, clip.nx, clip.ny, clip.nz, clip.offset);
            if (cutSeg) cutSegments.push(cutSeg);
          }
        };
        if (m.faceRanges) {
          for (const fr of m.faceRanges) drawRange(fr.indexOffset, fr.indexOffset + fr.indexCount, fr.faceIndex);
        } else {
          drawRange(0, I.length);
        }
      });
    }

    const count = new Float64Array(nFaces);
    if (shading === 'none') {
      for (let k = 0; k < ids.length; k++) {
        const f = ids[k];
        if (f >= 0) count[f]++;
      }
    } else if (shadeBuf) {
      for (let y = 0; y < cellH; y++) {
        const srcRow = y * cellW;
        const dstRow = (oy + y) * W + ox;
        for (let x = 0; x < cellW; x++) {
          const k = srcRow + x;
          const f = ids[k];
          if (f < 0) continue;
          count[f]++;
          const factor = shadeBuf[k] / 255;
          const at = (dstRow + x) * 4;
          if (hotFaceFlags[f]) {
            img[at] = Math.round(255 * factor);
            img[at + 1] = Math.round(205 * factor);
            img[at + 2] = Math.round(205 * factor);
          } else {
            img[at] = Math.round(236 * factor);
            img[at + 1] = Math.round(238 * factor);
            img[at + 2] = Math.round(242 * factor);
          }
        }
      }
    } else {
      for (let y = 0; y < cellH; y++) {
        const srcRow = y * cellW;
        const dstRow = (oy + y) * W + ox;
        for (let x = 0; x < cellW; x++) {
          const f = ids[srcRow + x];
          if (f < 0) continue;
          count[f]++;
          const at = (dstRow + x) * 4;
          if (hotFaceFlags[f]) {
            img[at] = 255;
            img[at + 1] = 205;
            img[at + 2] = 205;
          } else {
            img[at] = 236;
            img[at + 1] = 238;
            img[at + 2] = 242;
          }
        }
      }
    }

    // Draw edges: hidden first (thin, dashed), visible over them.
    const visibleEdges: string[] = [];
    const edgeAnchors: { name: string; x: number; y: number; len: number; hot: boolean }[] = [];

    if (clip) {
      const depthBias = Math.max(0.15, mmPerPx * 2.5);
      const project3 = (p: readonly [number, number, number]): [number, number, number] => [
        X(p[0] * R[0] + p[1] * R[1] + p[2] * R[2]),
        Y(p[0] * U[0] + p[1] * U[1] + p[2] * U[2]),
        p[0] * T[0] + p[1] * T[1] + p[2] * T[2],
      ];
      const curveSteps = Math.max(12, segmentsPerQuarter * 4);
      for (const pass of [false, true]) {
        if (!pass && !hiddenLines) continue;
        breps.forEach((brep, bi) => {
          const prefix = options.prefixes?.[bi] ?? '';
          for (const edge of brep.edges) {
            const edgeName = prefix + (edge.name ?? edge.id);
            const isHotEdge = pass && hotEdges.has(edgeName);
            const [t0, t1] = curveDomain(edge.curve);
            const steps = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2 ? 1 : curveSteps;
            const pts3: [number, number, number][] = [];
            for (let s = 0; s <= steps; s++) {
              const t = s === steps ? t1 : t0 + ((t1 - t0) * s) / steps;
              const p = evaluateCurve(edge.curve, t);
              pts3.push([p[0], p[1], p[2]]);
            }
            let phase = 0;
            let bestLen = 0;
            let bestMidX = 0;
            let bestMidY = 0;
            let hasKept = false;
            for (let k = 0; k + 1 < pts3.length; k++) {
              const clipped = clipSegmentByPlane(pts3[k], pts3[k + 1], clip.nx, clip.ny, clip.nz, clip.offset);
              if (!clipped) continue;
              hasKept = true;
              const a = project3(clipped[0]);
              const b = project3(clipped[1]);
              const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
              if (pass && segLen > bestLen) {
                bestLen = segLen;
                bestMidX = ox + (a[0] + b[0]) * 0.5;
                bestMidY = oy + (a[1] + b[1]) * 0.5;
              }
              phase = pass
                ? rasterDepthTestedSegment(
                  img, W, H, depth, cellW, ox, oy,
                  a[0], a[1], a[2], b[0], b[1], b[2],
                  isHotEdge ? 2.4 : 1.5, isHotEdge ? 210 : 30, 32, isHotEdge ? 32 : 38,
                  0, phase, depthBias, true, cellH,
                )
                : rasterDepthTestedSegment(
                  img, W, H, depth, cellW, ox, oy,
                  a[0], a[1], a[2], b[0], b[1], b[2],
                  0.9, 150, 155, 165, 4, phase, depthBias, false, cellH,
                );
            }
            if (pass && hasKept) {
              if (!visibleEdges.includes(edgeName)) visibleEdges.push(edgeName);
              if (labelEdges && bestLen >= edgeLabelMinPixels) {
                edgeAnchors.push({ name: edgeName, x: bestMidX, y: bestMidY, len: bestLen, hot: isHotEdge });
              }
            }
          }
        });
      }
      // Stroke crisp section-cut boundary contours directly on the clip plane.
      for (const [c0, c1] of cutSegments) {
        const a = project3(c0);
        const b = project3(c1);
        rasterDepthTestedSegment(
          img, W, H, depth, cellW, ox, oy,
          a[0], a[1], a[2], b[0], b[1], b[2],
          1.7, 30, 32, 38, 0, 0, depthBias, true, cellH,
        );
      }
    } else {
      for (const pass of [false, true]) {
        if (!pass && !hiddenLines) continue;
        for (const e of pr.edges) {
          const isHotEdge = pass && hotEdges.has(e.name);
          let bestLen = 0;
          let bestMidX = 0;
          let bestMidY = 0;
          let hasVisible = false;

          for (const piece of e.pieces) {
            if (piece.ink === false || piece.visible !== pass) continue;
            if (pass) hasVisible = true;
            const pts = curvePoints(piece.curve);
            let phase = 0;
            let pieceLen = 0;
            const segLens: number[] = [];
            for (let k = 0; k + 1 < pts.length; k++) {
              const sx0 = ox + X(pts[k][0]), sy0 = oy + Y(pts[k][1]);
              const sx1 = ox + X(pts[k + 1][0]), sy1 = oy + Y(pts[k + 1][1]);
              const segLen = Math.hypot(sx1 - sx0, sy1 - sy0);
              segLens.push(segLen);
              pieceLen += segLen;
              phase = pass
                ? rasterSegment(img, W, H, sx0, sy0, sx1, sy1, isHotEdge ? 2.4 : 1.6, isHotEdge ? 210 : 30, isHotEdge ? 32 : 32, isHotEdge ? 32 : 38, 0, phase)
                : rasterSegment(img, W, H, sx0, sy0, sx1, sy1, 0.9, 150, 155, 165, 4, phase);
            }
            if (pass && !e.faceGuide && pieceLen > bestLen) {
              bestLen = pieceLen;
              let acc = 0;
              const half = pieceLen / 2;
              for (let k = 0; k < segLens.length; k++) {
                if (acc + segLens[k] >= half && segLens[k] > 0) {
                  const frac = (half - acc) / segLens[k];
                  bestMidX = ox + X(pts[k][0] + (pts[k + 1][0] - pts[k][0]) * frac);
                  bestMidY = oy + Y(pts[k][1] + (pts[k + 1][1] - pts[k][1]) * frac);
                  break;
                }
                acc += segLens[k];
              }
            }
          }
          if (pass && hasVisible && !e.faceGuide) {
            if (!visibleEdges.includes(e.name)) visibleEdges.push(e.name);
            if (labelEdges && bestLen >= edgeLabelMinPixels) {
              edgeAnchors.push({ name: e.name, x: bestMidX, y: bestMidY, len: bestLen, hot: isHotEdge });
            }
          }
        }
      }
    }

    // Face Set-of-Mark labels placed at deepest visible interior pixel.
    const visibleFaces: string[] = [];
    if (nFaces > 0) {
      if (labelFaces) computeDistanceTransform(ids, dist, cellW, cellH);
      const deepest = new Float64Array(nFaces).fill(-1);
      const at = new Int32Array(nFaces).fill(-1);
      const mx = new Float64Array(nFaces), my = new Float64Array(nFaces);
      const near = new Float64Array(nFaces).fill(Infinity);
      if (labelFaces) {
        for (let y = 0; y < cellH; y++) {
          const row = y * cellW;
          for (let x = 0; x < cellW; x++) {
            const k = row + x;
            const f = ids[k];
            if (f < 0) continue;
            mx[f] += x;
            my[f] += y;
            if (dist[k] > deepest[f]) deepest[f] = dist[k];
          }
        }
        const cxMean = new Float64Array(nFaces);
        const cyMean = new Float64Array(nFaces);
        const minDist = new Float64Array(nFaces);
        for (let f = 0; f < nFaces; f++) {
          if (count[f] > 0) {
            cxMean[f] = mx[f] / count[f];
            cyMean[f] = my[f] / count[f];
            minDist[f] = 0.85 * deepest[f];
          }
        }
        for (let y = 0; y < cellH; y++) {
          const row = y * cellW;
          for (let x = 0; x < cellW; x++) {
            const k = row + x;
            const f = ids[k];
            if (f < 0 || dist[k] < minDist[f]) continue;
            const dx = x - cxMean[f];
            const dy = y - cyMean[f];
            const d = dx * dx + dy * dy;
            if (d < near[f]) {
              near[f] = d;
              at[f] = k;
            }
          }
        }
      }
      for (let f = 0; f < nFaces; f++) {
        if (count[f] < 1) continue;
        const name = faceNames[f];
        if (!visibleFaces.includes(name)) visibleFaces.push(name);
        if (!labelFaces || count[f] < labelMinPixels || at[f] < 0) continue;
        if (!faceNumbers.has(name)) faceNumbers.set(name, faceNumbers.size + 1);
        const hot = hotFaces.has(name);
        drawBadge(
          img, W, H,
          ox + (at[f] % cellW),
          oy + Math.floor(at[f] / cellW),
          String(faceNumbers.get(name)!),
          hot ? 200 : 40, hot ? 30 : 40, hot ? 30 : 40,
        );
      }
    }

    // Edge Set-of-Mark labels (blue-rimmed E1, E2, ...) with simple screen-space de-overlap.
    if (labelEdges && edgeAnchors.length) {
      const placed: [number, number][] = [];
      for (const anchor of edgeAnchors) {
        if (placed.some(([px, py]) => Math.hypot(px - anchor.x, py - anchor.y) < 22)) continue;
        if (!edgeNumbers.has(anchor.name)) edgeNumbers.set(anchor.name, edgeNumbers.size + 1);
        const tag = `E${edgeNumbers.get(anchor.name)!}`;
        drawBadge(
          img, W, H, anchor.x, anchor.y, tag,
          anchor.hot ? 200 : 30, anchor.hot ? 30 : 90, anchor.hot ? 30 : 190,
          240, 247, 255,
        );
        placed.push([anchor.x, anchor.y]);
      }
    }

    if (frameCells && viewSpecs.length > 1) {
      rasterSegment(img, W, H, ox + 0.5, oy + cellH - 0.5, ox + cellW - 0.5, oy + cellH - 0.5, 1, 200, 200, 205, 0, 0);
      rasterSegment(img, W, H, ox + cellW - 0.5, oy + 0.5, ox + cellW - 0.5, oy + cellH - 0.5, 1, 200, 200, 205, 0, 0);
    }

    const viewKey = options.viewLabels?.[spec.id] ?? spec.id;
    outViews[viewKey] = { visibleFaces, visibleEdges, mmPerPx };
  });

  const png = await encodePng(img, W, H);
  const notes = [
    "edges by the kernel's exact hidden-line projection: solid visible, thin dashed hidden",
    `face fill (${shading}) and labels from display tessellation; faces under ${labelMinPixels} px are listed but not labelled`,
  ];
  if (clip) notes.push('surfaces and 3D edges clipped by inspection clipPlane with section-cut contours');
  if (hotFaces.size) notes.push('highlighted faces filled red, their labels ringed red');
  if (hotEdges.size) notes.push('highlighted edges stroked red, their labels ringed red');

  return {
    png,
    width: W,
    height: H,
    legend: Object.fromEntries([...faceNumbers].map(([name, n]) => [String(n), name])),
    edgeLegend: Object.fromEntries([...edgeNumbers].map(([name, n]) => [`E${n}`, name])),
    views: outViews,
    notes,
  };
}

/** High-level convenience entry point to inspect native B-reps directly with zero external setup. */
export async function inspectBreps(breps: readonly Brep[], options: InspectionOptions = {}): Promise<InspectionResult> {
  if (!breps.length) throw new Error('There is no B-rep to inspect.');
  const meshes = inspectionMeshesFromBreps(breps, options.segmentsPerQuarter ?? 12, options.prefixes);
  return renderInspectionSheet(meshes, breps, options);
}
