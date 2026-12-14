/**
 * `@barocss/plugin-vcarve-text` — Parametric equation-driven 3D NURBS surfaces,
 * medial-axis V-carve engraving, and exploded 3D text contours.
 */
export {
  buildEquationSurface3D,
  buildMedialAxisVCarve,
  type EquationSurfaceCoordSystem,
  type EquationSurfaceAngleUnit,
  type EquationSurface3DRequest,
  type EquationSurface3DResult,
  type VCarveSurfaceTarget,
  type MedialAxisVCarveRequest,
  type VCarveMedialNode,
  type VCarveTroughMesh,
  type MedialAxisVCarveResult,
} from './equation-surface-vcarve.js';

export {
  explodeTextContours,
  extrudeExplodedText,
  type ExplodeTextContoursOptions,
  type ExplodedTextComponent,
  type ExplodedTextContoursResult,
  type ExtrudeExplodedTextOptions,
  type ExtrudedExplodedTextResult,
} from './explode-text.js';

export {
  VCARVE_TEXT_PLUGIN_ID,
  VCARVE_TEXT_PLUGIN_VERSION,
  VCARVE_TEXT_ACTION_IDS,
  VCARVE_TEXT_VIEW_IDS,
  createVcarveTextPlugin,
  vcarveTextPlugin,
} from './plugin.js';
