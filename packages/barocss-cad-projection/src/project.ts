import type { Brep } from '@barocss/cad';
import { FillVisibilityError, preparedMeshFor, projectFillVisibility, type ProjectedFill } from './fill-visibility.js';
import type { ProjectedRasterFillMesh } from './raster.js';
import { resolveFillSelections, type FillSelectionReceipt, type ProjectionFillSelection, type ResolvedFillSelections } from './fill-selection.js';
import {
  projectSceneInputsCore,
  type FillMode,
  type MultiViewMode,
  type ProjectionCamera,
  type ProjectionDiagnostic,
  type ProjectionDocument,
  type ProjectionFillBackend,
  type ProjectionOptions,
  type ProjectionView,
} from './project-core.js';

export type {
  FillMode,
  FillSelectionReceipt,
  MultiViewMode,
  ProjectionCamera,
  ProjectionDiagnostic,
  ProjectionDocument,
  ProjectionFillSelection,
  ProjectionOptions,
  ProjectionView,
};

const ADAPTIVE_FILL_FALLBACK_QUALITIES: readonly number[] = /*#__PURE__*/ Object.freeze([8, 6, 4, 2]);

function projectVectorFillsWithFallback(
  breps: readonly Brep[],
  projection: ProjectionView['projection'],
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

export const DEFAULT_PROJECTION_FILL_BACKEND: ProjectionFillBackend = /*#__PURE__*/ Object.freeze({
  resolveSelections: resolveFillSelections,
  prepareRasterFills(breps: readonly Brep[], resolvedFills: ResolvedFillSelections, fillQuality: number): readonly ProjectedRasterFillMesh[] {
    return breps.map((brep, bodyIndex): ProjectedRasterFillMesh => {
      const { mesh } = preparedMeshFor(brep, fillQuality);
      return { positions: mesh.positions, indices: mesh.indices, faces: mesh.faces, faceColors: resolvedFills.faceColors[bodyIndex] };
    });
  },
  projectVectorFills: projectVectorFillsWithFallback,
});

/** Project one orthographic view. The default is isometric; the renderer auto-fits model bounds. */
export function projectBreps(breps: readonly Brep[], options: ProjectionOptions = {}): ProjectionDocument {
  if (!breps.length && !options.curves?.length) throw new Error('There is no B-rep to project.');
  return projectSceneInputs(breps, options);
}

/** Internal scene entry point also permits deliberate empty/hidden-only input. */
export function projectSceneInputs(
  breps: readonly Brep[],
  options: ProjectionOptions = {},
  mode: boolean | MultiViewMode = 'single',
  preparedFills?: ResolvedFillSelections,
): ProjectionDocument {
  return projectSceneInputsCore(breps, options, mode, preparedFills, DEFAULT_PROJECTION_FILL_BACKEND);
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
