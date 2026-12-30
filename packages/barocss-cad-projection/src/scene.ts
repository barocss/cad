import { fillColor, resolveFillSelections } from './fill-selection.js';
import { DEFAULT_PROJECTION_FILL_BACKEND } from './project.js';
import {
  ProjectionSceneError,
  projectGeometryFourViewsWireframe,
  projectGeometryWireframe,
  projectSceneCore,
  type SceneFillAdapter,
} from './scene-core.js';
import type { GeometryProjectionDocument, ProjectionItem, SceneProjectionOptions } from './scene-types.js';

export {
  ProjectionSceneError,
  projectGeometryWireframe,
  projectGeometryFourViewsWireframe,
};
export type { GeometryProjectionDocument, ProjectionCoverage, ProjectionItem, SceneProjectionOptions } from './scene-types.js';

const DEFAULT_SCENE_FILL_ADAPTER: SceneFillAdapter = /*#__PURE__*/ Object.freeze({
  fillColor,
  resolveFillSelections,
  fillBackend: DEFAULT_PROJECTION_FILL_BACKEND,
});

/** Project native B-reps, free NURBS curves, UV-trimmed surfaces, and triangle meshes together. */
export function projectGeometry(items: readonly ProjectionItem[], options: SceneProjectionOptions = {}): GeometryProjectionDocument {
  return projectSceneCore(items, options, 'single', DEFAULT_SCENE_FILL_ADAPTER);
}
/** Explicit four-view version of the same mixed scene and shared kernel occlusion path. */
export function projectGeometryFourViews(items: readonly ProjectionItem[], options: Omit<SceneProjectionOptions, 'view' | 'camera'> = {}): GeometryProjectionDocument {
  return projectSceneCore(items, options, 'four', DEFAULT_SCENE_FILL_ADAPTER);
}
/** Explicit six-view orthographic version (front, back, top, bottom, right, left) of the same mixed scene. */
export function projectGeometrySixViews(items: readonly ProjectionItem[], options: Omit<SceneProjectionOptions, 'view' | 'camera'> = {}): GeometryProjectionDocument {
  return projectSceneCore(items, options, 'six', DEFAULT_SCENE_FILL_ADAPTER);
}
