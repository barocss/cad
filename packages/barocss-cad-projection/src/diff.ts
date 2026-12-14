import { projectBrepHiddenLines } from '@barocss/cad/brep';
import type { Brep, BrepProjection, HiddenLineView } from '@barocss/cad';
import { curvePoints } from './curves.js';
import { inspectionMeshesFromBreps, type InspectionMesh, type InspectionViewInput } from './inspect.js';
import { encodePng } from './png.js';
import type { ProjectionCamera } from './project.js';
import { rasterDepthTriangle, rasterSegment } from './raster.js';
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

export interface VisualDiffOptions {
  /** Custom view specs (1–6 views). When omitted, uses camera, sixViews, or standard 4-view sheet. */
  readonly views?: readonly InspectionViewInput[];
  /** Single custom orthographic camera; omit for standard 4-view or 6-view sheet. */
  readonly camera?: ProjectionCamera;
  /** Render the 6 standard third-angle principal orthographic views in a 3×2 diff sheet. */
  readonly sixViews?: boolean;
  /** Standard orientation ('y-' default). */
  readonly orientation?: Orientation;
  /** Pixel size per cell. Default: 500. */
  readonly cellSize?: number;
  /** Margin inside each cell in pixels. Default: 28. */
  readonly padding?: number;
  /** Tessellation/HLR curve quality. Default: 12. */
  readonly segmentsPerQuarter?: number;
  /** Depth difference threshold (mm) to classify a pixel as modified depth. Default: 0.01. */
  readonly depthTolerance?: number;
  /** Include dashed hidden edges of the 'after' model. Default: false. */
  readonly hiddenLines?: boolean;
  /** Optional body prefixes for before/after face & edge attribution. */
  readonly beforePrefixes?: readonly string[];
  readonly afterPrefixes?: readonly string[];
}

export interface VisualDiffViewSummary {
  readonly changedPixelRatio: number;
  readonly addedPixels: number;
  readonly removedPixels: number;
  readonly modifiedDepthPixels: number;
  readonly unchangedPixels: number;
  readonly addedFaces: string[];
  readonly removedFaces: string[];
}

export interface VisualDiffResult {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly changedPixelRatio: number;
  readonly addedPixels: number;
  readonly removedPixels: number;
  readonly modifiedDepthPixels: number;
  readonly unchangedPixels: number;
  readonly addedFaces: string[];
  readonly removedFaces: string[];
  readonly views: Record<string, VisualDiffViewSummary>;
}

function rasterMeshIntoCell(
  meshes: readonly InspectionMesh[],
  pr: Pick<BrepProjection, 'right' | 'up' | 'toward'>,
  X: (u: number) => number,
  Y: (v: number) => number,
  ids: Int32Array,
  depth: Float32Array,
  cellSize: number,
): string[] {
  ids.fill(-1);
  depth.fill(-Infinity);
  const R = pr.right, U = pr.up, T = pr.toward;
  const r0 = R[0], r1 = R[1], r2 = R[2];
  const u0 = U[0], u1 = U[1], u2 = U[2];
  const t0 = T[0], t1 = T[1], t2 = T[2];
  const faceNames: string[] = [];
  let base = 0;
  for (const m of meshes) {
    const P = m.positions, I = m.indices;
    for (const f of m.faces) faceNames.push(f.name);
    const vCount = P.length / 3;
    const proj = new Float64Array(vCount * 3);
    for (let v = 0, o = 0; v < vCount; v++, o += 3) {
      const x = P[o], y = P[o + 1], z = P[o + 2];
      proj[o] = X(x * r0 + y * r1 + z * r2);
      proj[o + 1] = Y(x * u0 + y * u1 + z * u2);
      proj[o + 2] = x * t0 + y * t1 + z * t2;
    }
    const drawRange = (start: number, end: number, fixedFace?: number) => {
      for (let t = start; t < end; t += 3) {
        const ia = I[t] * 3, ib = I[t + 1] * 3, ic = I[t + 2] * 3;
        const fid = fixedFace !== undefined ? base + fixedFace : base + (m.faceOfVertex ? m.faceOfVertex[I[t]] : 0);
        rasterDepthTriangle(
          ids, depth, cellSize, cellSize,
          proj[ia], proj[ia + 1], proj[ia + 2],
          proj[ib], proj[ib + 1], proj[ib + 2],
          proj[ic], proj[ic + 1], proj[ic + 2],
          fid, true,
        );
      }
    };
    if (m.faceRanges) {
      for (const fr of m.faceRanges) drawRange(fr.indexOffset, fr.indexOffset + fr.indexCount, fr.faceIndex);
    } else {
      drawRange(0, I.length);
    }
    base += m.faces.length;
  }
  return faceNames;
}

/**
 * Deterministic Before/After Visual Diff renderer for AI self-verification.
 * Aligns both states in a shared camera bounding box and color-codes added (green),
 * removed (red), depth-changed (saturated green/red), and unchanged (light gray) regions.
 */
export async function renderVisualDiff(
  beforeBreps: readonly Brep[],
  afterBreps: readonly Brep[],
  options: VisualDiffOptions = {},
): Promise<VisualDiffResult> {
  if (!beforeBreps.length && !afterBreps.length) {
    throw new Error('At least one before or after B-rep is required for visual diff.');
  }
  const cellSize = options.cellSize ?? 500;
  const padding = options.padding ?? 28;
  const segmentsPerQuarter = options.segmentsPerQuarter ?? 12;
  const depthTolerance = options.depthTolerance ?? 0.01;
  const hiddenLines = options.hiddenLines ?? false;

  if (!Number.isInteger(cellSize) || cellSize < 64 || cellSize > 4096) {
    throw new Error('cellSize must be an integer between 64 and 4096.');
  }
  if (!Number.isFinite(padding) || padding < 0 || padding * 2 >= cellSize) {
    throw new Error('padding must leave a positive drawing area inside each cell.');
  }
  if (!Number.isInteger(segmentsPerQuarter) || segmentsPerQuarter < 1 || segmentsPerQuarter > 256) {
    throw new Error('segmentsPerQuarter must be an integer between 1 and 256.');
  }
  if (!Number.isFinite(depthTolerance) || depthTolerance < 0) {
    throw new Error('depthTolerance must be a non-negative finite number.');
  }

  let viewSpecs: readonly { id: string; view: HiddenLineView }[];
  if (options.views?.length) {
    viewSpecs = options.views;
  } else if (options.camera) {
    viewSpecs = [{ id: 'camera', view: cameraToView(options.camera, 'Diff camera') }];
  } else if (options.sixViews) {
    const defs = principalViewsFor(options.orientation ?? 'y-');
    viewSpecs = PRINCIPAL_VIEW_IDS.map((id: PrincipalViewId) => ({ id, view: defs[id] }));
  } else {
    const defs = viewsFor(options.orientation ?? 'y-');
    viewSpecs = VIEW_IDS.map((id: ViewId) => ({ id, view: defs[id] }));
  }
  if (!viewSpecs.length || viewSpecs.length > 6) {
    throw new Error('Visual diff supports between 1 and 6 views.');
  }

  const cols = viewSpecs.length === 1 ? 1 : viewSpecs.length <= 4 ? 2 : 3;
  const rows = Math.ceil(viewSpecs.length / cols);
  const W = cols * cellSize;
  const H = rows * cellSize;

  const beforeMeshes = inspectionMeshesFromBreps(beforeBreps, segmentsPerQuarter, options.beforePrefixes);
  const afterMeshes = inspectionMeshesFromBreps(afterBreps, segmentsPerQuarter, options.afterPrefixes);

  const img = new Uint8ClampedArray(W * H * 4).fill(255);
  const bIds = new Int32Array(cellSize * cellSize);
  const bDepth = new Float32Array(cellSize * cellSize);
  const aIds = new Int32Array(cellSize * cellSize);
  const aDepth = new Float32Array(cellSize * cellSize);

  let totalAdded = 0, totalRemoved = 0, totalModified = 0, totalUnchanged = 0;
  const allBeforeFaces = new Set<string>();
  const allAfterFaces = new Set<string>();
  const viewsOut: Record<string, VisualDiffViewSummary> = {};

  viewSpecs.forEach((spec, vi) => {
    const prBefore = beforeBreps.length
      ? projectBrepHiddenLines(beforeBreps, spec.view, { segmentsPerQuarter, ...(options.beforePrefixes ? { prefixes: options.beforePrefixes } : {}) })
      : null;
    const prAfter = afterBreps.length
      ? projectBrepHiddenLines(afterBreps, spec.view, { segmentsPerQuarter, ...(options.afterPrefixes ? { prefixes: options.afterPrefixes } : {}) })
      : null;
    const basis = prAfter ?? prBefore!;
    const minX = Math.min(prBefore ? prBefore.min[0] : Infinity, prAfter ? prAfter.min[0] : Infinity);
    const minY = Math.min(prBefore ? prBefore.min[1] : Infinity, prAfter ? prAfter.min[1] : Infinity);
    const maxX = Math.max(prBefore ? prBefore.max[0] : -Infinity, prAfter ? prAfter.max[0] : -Infinity);
    const maxY = Math.max(prBefore ? prBefore.max[1] : -Infinity, prAfter ? prAfter.max[1] : -Infinity);

    const spanX = Math.max(1e-9, maxX - minX);
    const spanY = Math.max(1e-9, maxY - minY);
    const scale = Math.min((cellSize - 2 * padding) / spanX, (cellSize - 2 * padding) / spanY);
    const cx = padding + (cellSize - 2 * padding - spanX * scale) / 2;
    const cy = padding + (cellSize - 2 * padding - spanY * scale) / 2;
    const X = (u: number) => cx + (u - minX) * scale;
    const Y = (v: number) => cellSize - cy - (v - minY) * scale;
    const ox = (vi % cols) * cellSize;
    const oy = Math.floor(vi / cols) * cellSize;

    const bFaceNames = rasterMeshIntoCell(beforeMeshes, basis, X, Y, bIds, bDepth, cellSize);
    const aFaceNames = rasterMeshIntoCell(afterMeshes, basis, X, Y, aIds, aDepth, cellSize);

    let added = 0, removed = 0, modified = 0, unchanged = 0;
    const visBefore = new Set<string>();
    const visAfter = new Set<string>();

    for (let y = 0; y < cellSize; y++) {
      const row = y * cellSize;
      const dstRow = (oy + y) * W + ox;
      for (let x = 0; x < cellSize; x++) {
        const k = row + x;
        const bf = bIds[k], af = aIds[k];
        if (bf >= 0) {
          visBefore.add(bFaceNames[bf]);
          allBeforeFaces.add(bFaceNames[bf]);
        }
        if (af >= 0) {
          visAfter.add(aFaceNames[af]);
          allAfterFaces.add(aFaceNames[af]);
        }
        if (bf < 0 && af < 0) continue;
        const at = (dstRow + x) * 4;
        if (bf < 0 && af >= 0) {
          added++;
          img[at] = 167; img[at + 1] = 243; img[at + 2] = 208;
        } else if (bf >= 0 && af < 0) {
          removed++;
          img[at] = 254; img[at + 1] = 202; img[at + 2] = 202;
        } else {
          const dz = aDepth[k] - bDepth[k];
          if (Math.abs(dz) > depthTolerance) {
            modified++;
            if (dz > 0) {
              img[at] = 110; img[at + 1] = 231; img[at + 2] = 183;
            } else {
              img[at] = 252; img[at + 1] = 165; img[at + 2] = 165;
            }
          } else {
            unchanged++;
            img[at] = 236; img[at + 1] = 238; img[at + 2] = 242;
          }
        }
      }
    }

    // Draw faint dashed before-edges underneath and crisp after-edges on top.
    if (prBefore) {
      for (const e of prBefore.edges) {
        for (const piece of e.pieces) {
          if (piece.ink === false || !piece.visible) continue;
          const pts = curvePoints(piece.curve);
          let phase = 0;
          for (let k = 0; k + 1 < pts.length; k++) {
            phase = rasterSegment(img, W, H, ox + X(pts[k][0]), oy + Y(pts[k][1]), ox + X(pts[k + 1][0]), oy + Y(pts[k + 1][1]), 0.8, 190, 120, 120, 3, phase);
          }
        }
      }
    }
    if (prAfter) {
      for (const pass of [false, true]) {
        if (!pass && !hiddenLines) continue;
        for (const e of prAfter.edges) {
          for (const piece of e.pieces) {
            if (piece.ink === false || piece.visible !== pass) continue;
            const pts = curvePoints(piece.curve);
            let phase = 0;
            for (let k = 0; k + 1 < pts.length; k++) {
              phase = pass
                ? rasterSegment(img, W, H, ox + X(pts[k][0]), oy + Y(pts[k][1]), ox + X(pts[k + 1][0]), oy + Y(pts[k + 1][1]), 1.6, 30, 32, 38, 0, phase)
                : rasterSegment(img, W, H, ox + X(pts[k][0]), oy + Y(pts[k][1]), ox + X(pts[k + 1][0]), oy + Y(pts[k + 1][1]), 0.9, 150, 155, 165, 4, phase);
            }
          }
        }
      }
    }

    if (viewSpecs.length > 1) {
      rasterSegment(img, W, H, ox + 0.5, oy + cellSize - 0.5, ox + cellSize - 0.5, oy + cellSize - 0.5, 1, 200, 200, 205, 0, 0);
      rasterSegment(img, W, H, ox + cellSize - 0.5, oy + 0.5, ox + cellSize - 0.5, oy + cellSize - 0.5, 1, 200, 200, 205, 0, 0);
    }

    const covered = added + removed + modified + unchanged;
    const changed = added + removed + modified;
    totalAdded += added;
    totalRemoved += removed;
    totalModified += modified;
    totalUnchanged += unchanged;

    viewsOut[spec.id] = {
      changedPixelRatio: covered > 0 ? changed / covered : 0,
      addedPixels: added,
      removedPixels: removed,
      modifiedDepthPixels: modified,
      unchangedPixels: unchanged,
      addedFaces: [...visAfter].filter(f => !visBefore.has(f)).sort(),
      removedFaces: [...visBefore].filter(f => !visAfter.has(f)).sort(),
    };
  });

  const totalCovered = totalAdded + totalRemoved + totalModified + totalUnchanged;
  const totalChanged = totalAdded + totalRemoved + totalModified;
  return {
    png: await encodePng(img, W, H),
    width: W,
    height: H,
    changedPixelRatio: totalCovered > 0 ? totalChanged / totalCovered : 0,
    addedPixels: totalAdded,
    removedPixels: totalRemoved,
    modifiedDepthPixels: totalModified,
    unchangedPixels: totalUnchanged,
    addedFaces: [...allAfterFaces].filter(f => !allBeforeFaces.has(f)).sort(),
    removedFaces: [...allBeforeFaces].filter(f => !allAfterFaces.has(f)).sort(),
    views: viewsOut,
  };
}
