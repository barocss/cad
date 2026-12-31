/**
 * Shared procedural material layer barrel (`materials/`).
 *
 * Single source of truth consumed by both `core/` (`shaders/surface.ts`) and
 * `photoreal/` (`shaders/path-trace.ts`). Must not import `photoreal/` or `extras/`.
 */
export { materialLayerWGSL, rasterMaterialLayerWGSL } from '../shaders/material-layer.js';
