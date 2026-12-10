import { projectBrepHiddenLines, type Brep, type BrepProjection, type HiddenLineOptions, type HiddenLineView } from '@barocss/cad';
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
    const projection = projectBrepHiddenLines(breps, view, kernelOptions);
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
