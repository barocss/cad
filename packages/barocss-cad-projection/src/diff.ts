import {
  projectBrepHiddenLines,
  type Brep,
  type BrepProjection,
  type HiddenLineView,
} from '@barocss/cad';
import { curvePoints } from './curves.js';
import { inspectionMeshesFromBreps, type InspectionMesh } from './inspect.js';
import { encodePng } from './png.js';
import type { ProjectionCamera } from './project.js';
import { rasterDepthTriangle, rasterSegment } from './raster.js';
import { VIEW_IDS, viewsFor, type Orientation, type ViewId } from './views.js';

export interface VisualDiffOptions {
  /** Single custom orthographic camera; omit for standard 4-view sheet. */
  readonly camera?: ProjectionCamera;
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

function cameraToView(camera: ProjectionCamera): HiddenLineView {
  const tx = camera.position[0] - camera.target[0];
  const ty = camera.position[1] - camera.target[1];
  const tz = camera.position[2] - camera.target[2];
  const d = Math.hypot(tx, ty, tz);
  const ul = Math.hypot(camera.up[0], camera.up[1], camera.up[2]);
  if (!Number.isFinite(d) || d === 0 || !Number.isFinite(ul) || ul === 0) {
    throw new Error('Diff camera position and target must differ, and up must be nonzero.');
  }
  return { toward: [tx / d, ty / d, tz / d], up: [camera.up[0] / ul, camera.up[1] / ul, camera.up[2] / ul] };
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
  const faceNames: string[] = [];
  let base = 0;
  for (const m of meshes) {
    const P = m.positions, I = m.indices;
    for (const f of m.faces) faceNames.push(f.name);
    const drawRange = (start: number, end: number, fixedFace?: number) => {
      for (let t = start; t < end; t += 3) {
        const ia = I[t] * 3, ib = I[t + 1] * 3, ic = I[t + 2] * 3;
        const fid = fixedFace !== undefined ? base + fixedFace : base + (m.faceOfVertex ? m.faceOfVertex[I[t]] : 0);
        rasterDepthTriangle(
          ids, depth, cellSize, cellSize,
          X(P[ia] * R[0] + P[ia + 1] * R[1] + P[ia + 2] * R[2]), Y(P[ia] * U[0] + P[ia + 1] * U[1] + P[ia + 2] * U[2]), P[ia] * T[0] + P[ia + 1] * T[1] + P[ia + 2] * T[2],
          X(P[ib] * R[0] + P[ib + 1] * R[1] + P[ib + 2] * R[2]), Y(P[ib] * U[0] + P[ib + 1] * U[1] + P[ib + 2] * U[2]), P[ib] * T[0] + P[ib + 1] * T[1] + P[ib + 2] * T[2],
          X(P[ic] * R[0] + P[ic + 1] * R[1] + P[ic + 2] * R[2]), Y(P[ic] * U[0] + P[ic + 1] * U[1] + P[ic + 2] * U[2]), P[ic] * T[0] + P[ic + 1] * T[1] + P[ic + 2] * T[2],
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

  const viewSpecs: readonly { id: string; view: HiddenLineView }[] = options.camera
    ? [{ id: 'camera', view: cameraToView(options.camera) }]
    : (() => {
      const defs = viewsFor(options.orientation ?? 'y-');
      return VIEW_IDS.map((id: ViewId) => ({ id, view: defs[id] }));
    })();

  const cols = viewSpecs.length === 1 ? 1 : 2;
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
