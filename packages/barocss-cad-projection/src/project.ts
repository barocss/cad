import { projectBrepHiddenLines } from '@barocss/cad/brep';
import type { Brep, BrepProjection, HiddenLineOptions, HiddenLineView } from '@barocss/cad';
import { FillVisibilityError, preparedMeshFor, projectFillVisibility, type ProjectedFill } from './fill-visibility.js';
import type { ProjectedRasterFillMesh } from './raster.js';
import { resolveFillSelections, type FillSelectionReceipt, type ProjectionFillSelection, type ResolvedFillSelections } from './fill-selection.js';
export type { FillSelectionReceipt, ProjectionFillSelection } from './fill-selection.js';
import { allViewsFor, isExtendedViewId, PRINCIPAL_VIEW_IDS, principalViewsFor, VIEW_IDS, viewsFor, type ExtendedViewId, type Orientation } from './views.js';
export type FillMode = 'vector' | 'raster';
export interface ProjectionCamera {
  /** Orthographic viewing direction is position - target. Distance does not set zoom. */
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  up: readonly [number, number, number];
}
export interface ProjectionOptions extends HiddenLineOptions {
  /** Select one standard/axonometric/custom view. Omit for a single isometric view. */
  view?: ExtendedViewId | HiddenLineView;
  /** A custom orthographic camera. Cannot be combined with view. */
  camera?: ProjectionCamera;
  orientation?: Orientation;
  /** Optional opaque body/face colors. Empty or omitted preserves the original projection document. */
  fills?: readonly ProjectionFillSelection[];
  /** Fill computation mode: 'vector' (default, exact 2D polygon clipping for SVG/PNG) or 'raster' (O(T) Z-buffer meshes for fast PNG). */
  fillMode?: FillMode;
  /** Optional higher curve tessellation for curved-boundary face fills, independent of HLR segmentsPerQuarter. */
  fillSegmentsPerQuarter?: number;
  /** Automatically scale tessellation quality down on large multi-body assemblies (100+ parts) when segmentsPerQuarter is omitted. Default: false. */
  adaptiveQuality?: boolean;
}
export interface ProjectionDiagnostic { code: string; view?: string; edge?: string; item?: string; message: string }
export interface ProjectionView {
  id: string;
  projection: BrepProjection;
  fills?: readonly ProjectedFill[];
  /** Populated when fillMode is 'raster' to allow O(T) Z-buffer PNG rendering without 2D vector clipping. */
  rasterFills?: readonly ProjectedRasterFillMesh[];
}
export interface ProjectionDocument {
  /** Visibility uses sampled kernel occluders; exact SVG arcs do not imply exact visibility. */
  notes?: readonly string[];
  views: readonly ProjectionView[];
  fillSelections?: readonly FillSelectionReceipt[];
  diagnostics: readonly ProjectionDiagnostic[];
}
/** Project one orthographic view. The default is isometric; the renderer auto-fits model bounds. */
export function projectBreps(breps: readonly Brep[], options: ProjectionOptions = {}): ProjectionDocument {
  if (!breps.length && !options.curves?.length) throw new Error('There is no B-rep to project.');
  return projectSceneInputs(breps, options);
}
export type MultiViewMode = 'single' | 'four' | 'six';
/** Internal scene entry point also permits deliberate empty/hidden-only input. */
export function projectSceneInputs(
  breps: readonly Brep[],
  options: ProjectionOptions = {},
  mode: boolean | MultiViewMode = 'single',
  preparedFills?: ResolvedFillSelections,
): ProjectionDocument {
  const layoutMode: MultiViewMode = mode === true ? 'four' : mode === false ? 'single' : mode;
  if (layoutMode === 'four') {
    if (options.view !== undefined || options.camera !== undefined) throw new Error('Four-view projection does not accept a single view or camera.');
    const defs = viewsFor(options.orientation);
    return projectSelected(breps, VIEW_IDS.map(id => ({ id, view: defs[id] })), options, preparedFills);
  }
  if (layoutMode === 'six') {
    if (options.view !== undefined || options.camera !== undefined) throw new Error('Six-view projection does not accept a single view or camera.');
    const defs = principalViewsFor(options.orientation);
    return projectSelected(breps, PRINCIPAL_VIEW_IDS.map(id => ({ id, view: defs[id] })), options, preparedFills);
  }
  if (options.camera !== undefined && options.view !== undefined) throw new Error('Choose camera or view, not both.');
  if (options.camera !== undefined) {
    const camera = options.camera;
    if (!camera || !validVector(camera.position) || !validVector(camera.target) || !validVector(camera.up)) throw new Error('Camera position, target, and up must be finite three-component vectors.');
    const toward: [number, number, number] = [camera.position[0] - camera.target[0], camera.position[1] - camera.target[1], camera.position[2] - camera.target[2]];
    const distance = Math.hypot(...toward), upLength = Math.hypot(...camera.up);
    if (!Number.isFinite(distance) || distance === 0 || !Number.isFinite(upLength) || upLength === 0) throw new Error('Camera position and target must differ, and up must be nonzero.');
    const direction: [number, number, number] = [toward[0] / distance, toward[1] / distance, toward[2] / distance];
    const up: [number, number, number] = [camera.up[0] / upLength, camera.up[1] / upLength, camera.up[2] / upLength];
    return projectSelected(breps, [{ id: 'camera', view: { toward: direction, up } }], options, preparedFills);
  }
  const id = options.view ?? 'iso';
  if (typeof id === 'string' && !isExtendedViewId(id)) {
    throw new Error(`Unknown projection view "${id}". Expected front, back, top, bottom, right, left, iso, dimetric, trimetric, or a custom HiddenLineView.`);
  }
  const selected = typeof id === 'string' ? { id, view: allViewsFor(options.orientation)[id] } : { id: 'custom', view: id };
  return projectSelected(breps, [selected], options, preparedFills);
}
/** Explicit four-view inspection sheet: front, top, right, and isometric. */
export function projectFourViews(breps: readonly Brep[], options: Omit<ProjectionOptions, 'view' | 'camera'> = {}): ProjectionDocument {
  if (!breps.length && !options.curves?.length) throw new Error('There is no B-rep to project.');
  return projectSceneInputs(breps, options, 'four');
}
/** Standard six-view orthographic inspection sheet: front, back, top, bottom, right, and left. */
export function projectSixViews(breps: readonly Brep[], options: Omit<ProjectionOptions, 'view' | 'camera'> = {}): ProjectionDocument {
  if (!breps.length && !options.curves?.length) throw new Error('There is no B-rep to project.');
  return projectSceneInputs(breps, options, 'six');
}
function validVector(value: unknown): value is readonly [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n));
}
function resolveAdaptiveSegments(breps: readonly Brep[]): number {
  const bodies = breps.length;
  let faces = 0;
  for (const b of breps) faces += b.faces.length;
  if (bodies > 150 || faces > 2500) return 4;
  if (bodies > 60 || faces > 1200) return 6;
  if (bodies > 16 || faces > 300) return 8;
  return 12;
}
const ADAPTIVE_FILL_FALLBACK_QUALITIES: readonly number[] = [8, 6, 4, 2];

function projectVectorFillsWithFallback(
  breps: readonly Brep[],
  projection: BrepProjection,
  faceColors: readonly ReadonlyMap<string, string>[],
  initialQuality: number,
  allowFallback: boolean,
  viewId: string,
  diagnostics: ProjectionDiagnostic[],
): readonly ProjectedFill[] {
  try {
    return projectFillVisibility(breps, projection, faceColors, { segmentsPerQuarter: initialQuality }).fills;
  } catch (cause) {
    if (!allowFallback || !(cause instanceof FillVisibilityError) || cause.code !== 'BUDGET') throw cause;
    let lastError: unknown = cause;
    for (const quality of ADAPTIVE_FILL_FALLBACK_QUALITIES) {
      if (quality >= initialQuality) continue;
      try {
        const fills = projectFillVisibility(breps, projection, faceColors, { segmentsPerQuarter: quality }).fills;
        diagnostics.push({
          code: 'FILL_QUALITY_ADAPTED',
          view: viewId,
          message: `Vector fill tessellation stepped down from segmentsPerQuarter=${initialQuality} to ${quality} to stay within the polygon visibility budget.`,
        });
        return fills;
      } catch (retryCause) {
        if (!(retryCause instanceof FillVisibilityError) || retryCause.code !== 'BUDGET') throw retryCause;
        lastError = retryCause;
      }
    }
    throw lastError;
  }
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

interface SphereProjectionRecord {
  readonly idx: number;
  readonly center: readonly [number, number, number];
  readonly radius: number;
  readonly cu: number;
  readonly cv: number;
  readonly cDepth: number;
}

interface FaceProjectionBounds {
  readonly sphereIdx: number;
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
  readonly maxDepth: number;
}

function samplePiecePoints(curve: BrepProjection['edges'][number]['pieces'][number]['curve']): readonly (readonly [number, number])[] {
  if (curve.kind === 'line') return [curve.a, curve.b];
  if (curve.kind === 'polyline') return curve.points;
  const { center, u, v, t0, t1 } = curve;
  const pts: [number, number][] = [];
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    pts.push([
      center[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t),
      center[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t),
    ]);
  }
  return pts;
}

function mergeContiguousVisiblePolylines(
  pieces: BrepProjection['edges'][number]['pieces'],
): BrepProjection['edges'][number]['pieces'] {
  if (pieces.length <= 1) return pieces;
  const out: BrepProjection['edges'][number]['pieces'][number][] = [];
  for (const piece of pieces) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.visible &&
      piece.visible &&
      prev.ink === piece.ink &&
      prev.curve.kind === 'polyline' &&
      piece.curve.kind === 'polyline' &&
      prev.curve.points.length > 0 &&
      piece.curve.points.length > 0
    ) {
      const aEnd = prev.curve.points[prev.curve.points.length - 1];
      const bStart = piece.curve.points[0];
      if (Math.hypot(aEnd[0] - bStart[0], aEnd[1] - bStart[1]) <= 1e-2) {
        const mergedPts: (readonly [number, number])[] = [...prev.curve.points];
        for (let i = 1; i < piece.curve.points.length; i++) {
          const pt = piece.curve.points[i];
          const tail = mergedPts[mergedPts.length - 1];
          if (Math.hypot(pt[0] - tail[0], pt[1] - tail[1]) > 1e-7) mergedPts.push(pt);
        }
        out[out.length - 1] = { ...prev, curve: { kind: 'polyline', points: mergedPts } };
        continue;
      }
    }
    out.push(piece);
  }
  return out;
}

/**
 * Hardens 2D silhouette projection on analytic spherical faces and domes (#30807):
 * 1. Promotes dome/sphere silhouette pieces that were falsely marked `visible: false` by
 *    co-spherical sibling face grazing self-occlusion whenever no non-co-spherical face
 *    in the scene lies in front of the sphere silhouette plane within the piece's 2D bounds,
 *    merging contiguous visible silhouette polylines cleanly through the apex.
 * 2. Eliminates tiny polyline chord sag on analytic spherical faces by snapping projection
 *    `min`/`max` bounds to exact `center ± radius` within chord tolerance.
 */
function hardenSphericalSilhouettes(breps: readonly Brep[], projection: BrepProjection): BrepProjection {
  const spheres: SphereProjectionRecord[] = [];
  const findOrAddSphere = (center: readonly [number, number, number], radius: number): number => {
    for (const s of spheres) {
      if (
        Math.abs(s.radius - radius) <= 1e-4 &&
        Math.hypot(s.center[0] - center[0], s.center[1] - center[1], s.center[2] - center[2]) <= 1e-4
      ) {
        return s.idx;
      }
    }
    const idx = spheres.length;
    spheres.push({
      idx,
      center,
      radius,
      cu: dot3(center, projection.right),
      cv: dot3(center, projection.up),
      cDepth: dot3(center, projection.toward),
    });
    return idx;
  };

  for (const brep of breps) {
    for (const face of brep.faces) {
      if (face.analytic?.kind === 'sphere' && Number.isFinite(face.analytic.radius) && face.analytic.radius > 0) {
        findOrAddSphere(face.analytic.center, face.analytic.radius);
      }
    }
  }
  if (spheres.length === 0) return projection;

  // Build conservative projected bounds for all faces only if any silhouette has a hidden piece
  const hasHiddenSilhouette = projection.edges.some(
    edge => edge.kind === 'silhouette' && edge.pieces.some(p => !p.visible),
  );

  let edges = projection.edges;
  let edgesChanged = false;

  if (hasHiddenSilhouette) {
    const faceBounds: FaceProjectionBounds[] = [];
    for (const brep of breps) {
      for (const face of brep.faces) {
        const sphereIdx =
          face.analytic?.kind === 'sphere' && Number.isFinite(face.analytic.radius) && face.analytic.radius > 0
            ? findOrAddSphere(face.analytic.center, face.analytic.radius)
            : -1;
        let minU = Infinity;
        let maxU = -Infinity;
        let minV = Infinity;
        let maxV = -Infinity;
        let maxDepth = -Infinity;
        const addPt = (x: number, y: number, z: number) => {
          const u = x * projection.right[0] + y * projection.right[1] + z * projection.right[2];
          const v = x * projection.up[0] + y * projection.up[1] + z * projection.up[2];
          const d = x * projection.toward[0] + y * projection.toward[1] + z * projection.toward[2];
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
          if (d > maxDepth) maxDepth = d;
        };
        if (face.surface.kind === 'facets') {
          const pos = face.surface.positions;
          for (let i = 0; i + 2 < pos.length; i += 3) addPt(pos[i], pos[i + 1], pos[i + 2]);
        } else {
          for (const row of face.surface.controlPoints) {
            for (const pt of row) addPt(pt[0], pt[1], pt[2]);
          }
        }
        if (face.analytic?.kind === 'sphere' && sphereIdx >= 0) {
          const s = spheres[sphereIdx];
          minU = Math.min(minU, s.cu - s.radius);
          maxU = Math.max(maxU, s.cu + s.radius);
          minV = Math.min(minV, s.cv - s.radius);
          maxV = Math.max(maxV, s.cv + s.radius);
          maxDepth = Math.max(maxDepth, s.cDepth + s.radius);
        }
        if (minU <= maxU && minV <= maxV) {
          faceBounds.push({ sphereIdx, minU, maxU, minV, maxV, maxDepth });
        }
      }
    }

    const updatedEdges = projection.edges.map(edge => {
      if (edge.kind !== 'silhouette' || !edge.pieces.some(p => !p.visible)) return edge;
      let piecePromoted = false;
      const nextPieces = edge.pieces.map(piece => {
        if (piece.visible) return piece;
        const pts = samplePiecePoints(piece.curve);
        if (pts.length === 0) return piece;
        const matchedSphere = spheres.find(s => {
          const radialTol = Math.max(0.15, s.radius * 0.015);
          return pts.every(([x, y]) => Math.abs(Math.hypot(x - s.cu, y - s.cv) - s.radius) <= radialTol);
        });
        if (!matchedSphere) return piece;

        let pMinU = Infinity;
        let pMaxU = -Infinity;
        let pMinV = Infinity;
        let pMaxV = -Infinity;
        for (const [x, y] of pts) {
          if (x < pMinU) pMinU = x;
          if (x > pMaxU) pMaxU = x;
          if (y < pMinV) pMinV = y;
          if (y > pMaxV) pMaxV = y;
        }
        const canBeOccluded = faceBounds.some(
          fb =>
            fb.sphereIdx !== matchedSphere.idx &&
            fb.maxDepth > matchedSphere.cDepth + 1e-4 &&
            fb.maxU >= pMinU - 1e-3 &&
            fb.minU <= pMaxU + 1e-3 &&
            fb.maxV >= pMinV - 1e-3 &&
            fb.minV <= pMaxV + 1e-3,
        );
        if (canBeOccluded) return piece;
        piecePromoted = true;
        return { ...piece, visible: true };
      });
      if (!piecePromoted) return edge;
      edgesChanged = true;
      return { ...edge, pieces: mergeContiguousVisiblePolylines(nextPieces) };
    });
    if (edgesChanged) edges = updatedEdges;
  }

  let minX = projection.min[0];
  let minY = projection.min[1];
  let maxX = projection.max[0];
  let maxY = projection.max[1];
  let boundsChanged = false;

  for (const s of spheres) {
    const chordTol = Math.max(0.05, s.radius * 0.02);
    const candMinX = s.cu - s.radius;
    const candMaxX = s.cu + s.radius;
    const candMinY = s.cv - s.radius;
    const candMaxY = s.cv + s.radius;

    if (minX > candMinX && minX - candMinX <= chordTol) { minX = candMinX; boundsChanged = true; }
    if (maxX < candMaxX && candMaxX - maxX <= chordTol) { maxX = candMaxX; boundsChanged = true; }
    if (minY > candMinY && minY - candMinY <= chordTol) { minY = candMinY; boundsChanged = true; }
    if (maxY < candMaxY && candMaxY - maxY <= chordTol) { maxY = candMaxY; boundsChanged = true; }
  }
  if (!edgesChanged && !boundsChanged) return projection;
  return { ...projection, edges, min: [minX, minY], max: [maxX, maxY] };
}

function projectSelected(breps: readonly Brep[], selected: readonly { id: string; view: HiddenLineView }[], options: ProjectionOptions, preparedFills?: ResolvedFillSelections): ProjectionDocument {
  if (options.segmentsPerQuarter !== undefined && (!Number.isInteger(options.segmentsPerQuarter) || options.segmentsPerQuarter < 1)) throw new Error('segmentsPerQuarter must be a positive integer.');
  if (options.fillSegmentsPerQuarter !== undefined && (!Number.isInteger(options.fillSegmentsPerQuarter) || options.fillSegmentsPerQuarter < 1 || options.fillSegmentsPerQuarter > 128)) throw new Error('fillSegmentsPerQuarter must be an integer from 1 to 128.');
  const fillMode = options.fillMode ?? 'vector';
  if (fillMode !== 'vector' && fillMode !== 'raster') throw new Error('fillMode must be "vector" or "raster".');
  const effectiveSegments = options.segmentsPerQuarter ?? (options.adaptiveQuality ? resolveAdaptiveSegments(breps) : undefined);
  const kernelOptions: ProjectionOptions = effectiveSegments !== undefined ? { ...options, segmentsPerQuarter: effectiveSegments } : options;
  const resolvedFills = preparedFills ?? resolveFillSelections(breps, options.fills);
  const fillQuality = options.fillSegmentsPerQuarter ?? effectiveSegments ?? 12;
  const rasterFills = resolvedFills && fillMode === 'raster'
    ? breps.map((brep, bodyIndex): ProjectedRasterFillMesh => {
      const { mesh } = preparedMeshFor(brep, fillQuality);
      return { positions: mesh.positions, indices: mesh.indices, faces: mesh.faces, faceColors: resolvedFills.faceColors[bodyIndex] };
    })
    : undefined;
  const diagnostics: ProjectionDiagnostic[] = [];
  const views = selected.map(({ id, view }) => {
    if (!view || !validVector(view.toward) || !validVector(view.up) || !Number.isFinite(Math.hypot(...view.toward)) || Math.hypot(...view.toward) === 0 || !Number.isFinite(Math.hypot(...view.up)) || Math.hypot(...view.up) === 0) throw new Error('A view needs finite, nonzero toward and up directions.');
    const projection = hardenSphericalSilhouettes(breps, projectBrepHiddenLines(breps, view, kernelOptions));
    for (const edge of projection.edges) if (edge.pieces.some(p => p.curve.kind === 'polyline')) diagnostics.push({ code: 'POLYLINE_APPROXIMATION', view: id, edge: edge.name, message: 'The kernel supplies sampled polyline geometry for this edge or silhouette.' });
    if (!resolvedFills) return { id, projection };
    if (rasterFills) return { id, projection, rasterFills };
    return {
      id,
      projection,
      fills: projectVectorFillsWithFallback(
        breps,
        projection,
        resolvedFills.faceColors,
        fillQuality,
        options.fillSegmentsPerQuarter === undefined,
        id,
        diagnostics,
      ),
    };
  });
  const notes = ['Visibility is computed by the kernel from tessellated faces and sampled curve probes.', 'Non-circular curves and general silhouettes can use tessellation-derived geometry.', 'SVG preserves analytic kernel arcs; PNG uses sampled arc strokes.'];
  if (resolvedFills) {
    notes.push(fillMode === 'raster'
      ? 'Opaque fills use direct Z-buffer mesh rasterization for fast PNG output.'
      : 'Opaque fills are clipped vectors from tessellated surface geometry and retain its approximation limits.');
  }
  return { views, diagnostics, notes, ...(resolvedFills ? { fillSelections: resolvedFills.receipts } : {}) };
}
