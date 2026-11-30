import { projectBrepHiddenLines, type Brep, type BrepProjection, type HiddenLineOptions, type HiddenLineView } from '@barocss/cad';
import { projectFillVisibility, type ProjectedFill } from './fill-visibility.js';
import { resolveFillSelections, type FillSelectionReceipt, type ProjectionFillSelection, type ResolvedFillSelections } from './fill-selection.js';
export type { FillSelectionReceipt, ProjectionFillSelection } from './fill-selection.js';
import { VIEW_IDS, viewsFor, type Orientation, type ViewId } from './views.js';
export interface ProjectionCamera {
  /** Orthographic viewing direction is position - target. Distance does not set zoom. */
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  up: readonly [number, number, number];
}
export interface ProjectionOptions extends HiddenLineOptions {
  /** Select one standard/custom view. Omit for a single isometric view. */
  view?: ViewId | HiddenLineView;
  /** A custom orthographic camera. Cannot be combined with view. */
  camera?: ProjectionCamera;
  orientation?: Orientation;
  /** Optional opaque body/face colors. Empty or omitted preserves the original projection document. */
  fills?: readonly ProjectionFillSelection[];
  /** Optional higher curve tessellation for curved-boundary face fills, independent of HLR segmentsPerQuarter. */
  fillSegmentsPerQuarter?: number;
}
export interface ProjectionDiagnostic { code: string; view?: string; edge?: string; item?: string; message: string }
export interface ProjectionView { id: string; projection: BrepProjection; fills?: readonly ProjectedFill[] }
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
/** Internal scene entry point also permits deliberate empty/hidden-only input. */
export function projectSceneInputs(breps: readonly Brep[], options: ProjectionOptions = {}, four = false, preparedFills?: ResolvedFillSelections): ProjectionDocument {
  if (four) {
    if (options.view !== undefined || options.camera !== undefined) throw new Error('Four-view projection does not accept a single view or camera.');
    const defs = viewsFor(options.orientation);
    return projectSelected(breps, VIEW_IDS.map(id => ({ id, view: defs[id] })), options, preparedFills);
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
  const selected = typeof id === 'string' ? { id, view: viewsFor(options.orientation)[id] } : { id: 'custom', view: id };
  return projectSelected(breps, [selected], options, preparedFills);
}
/** Explicit four-view inspection sheet: front, top, right, and isometric. */
export function projectFourViews(breps: readonly Brep[], options: Omit<ProjectionOptions, 'view' | 'camera'> = {}): ProjectionDocument {
  if (!breps.length && !options.curves?.length) throw new Error('There is no B-rep to project.');
  return projectSceneInputs(breps, options, true);
}
function validVector(value: unknown): value is readonly [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n));
}
function projectSelected(breps: readonly Brep[], selected: readonly { id: string; view: HiddenLineView }[], options: ProjectionOptions, preparedFills?: ResolvedFillSelections): ProjectionDocument {
  if (options.segmentsPerQuarter !== undefined && (!Number.isInteger(options.segmentsPerQuarter) || options.segmentsPerQuarter < 1)) throw new Error('segmentsPerQuarter must be a positive integer.');
  if (options.fillSegmentsPerQuarter !== undefined && (!Number.isInteger(options.fillSegmentsPerQuarter) || options.fillSegmentsPerQuarter < 1 || options.fillSegmentsPerQuarter > 128)) throw new Error('fillSegmentsPerQuarter must be an integer from 1 to 128.');
  const resolvedFills = preparedFills ?? resolveFillSelections(breps, options.fills);
  const diagnostics: ProjectionDiagnostic[] = [];
  const views = selected.map(({ id, view }) => {
    if (!view || !validVector(view.toward) || !validVector(view.up) || !Number.isFinite(Math.hypot(...view.toward)) || Math.hypot(...view.toward) === 0 || !Number.isFinite(Math.hypot(...view.up)) || Math.hypot(...view.up) === 0) throw new Error('A view needs finite, nonzero toward and up directions.');
    const projection = projectBrepHiddenLines(breps, view, options);
    for (const edge of projection.edges) if (edge.pieces.some(p => p.curve.kind === 'polyline')) diagnostics.push({ code: 'POLYLINE_APPROXIMATION', view: id, edge: edge.name, message: 'The kernel supplies sampled polyline geometry for this edge or silhouette.' });
    return resolvedFills ? { id, projection, fills: projectFillVisibility(breps, projection, resolvedFills.faceColors, { segmentsPerQuarter: options.fillSegmentsPerQuarter ?? options.segmentsPerQuarter }).fills } : { id, projection };
  });
  const notes = ['Visibility is computed by the kernel from tessellated faces and sampled curve probes.', 'Non-circular curves and general silhouettes can use tessellation-derived geometry.', 'SVG preserves analytic kernel arcs; PNG uses sampled arc strokes.'];
  if (resolvedFills) notes.push('Opaque fills are clipped vectors from tessellated surface geometry and retain its approximation limits.');
  return { views, diagnostics, notes, ...(resolvedFills ? { fillSelections: resolvedFills.receipts } : {}) };
}
