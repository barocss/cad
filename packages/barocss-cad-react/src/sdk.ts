/**
 * `@barocss/cad-react/sdk` — Embeddable React CAD hooks and components.
 */
export {
  useCadDocument,
  useCadSelection,
} from './sdk-hooks.js';
export type {
  CadDocumentEvaluator,
  UseCadDocumentOptions,
  UseCadDocumentResult,
  CadSelectionKind,
  CadSelectionItem,
  UseCadSelectionOptions,
  UseCadSelectionResult,
} from './sdk-hooks.js';
export {
  CadDrawing,
  renderCadDrawingSvg,
  extractDrawingHit,
} from './sdk-drawing.js';
export type {
  CadDrawingEdgeKind,
  CadDrawingEdgeHit,
  CadDrawingItemHit,
  CadDrawingFaceHit,
  CadDrawingHit,
  CadDrawingRenderInput,
  CadDrawingRenderResult,
  CadDrawingProps,
} from './sdk-drawing.js';
export {
  CadViewport,
  snapshotToDisplayMeshes,
} from './sdk-viewport.js';
export type {
  ViewerFactory,
  CadViewportProps,
} from './sdk-viewport.js';
export {
  CadErrorBoundary,
} from './sdk-error-boundary.js';
export type {
  CadErrorBoundaryProps,
} from './sdk-error-boundary.js';
export type {
  ProjectionItem,
  ViewId,
  GeometryProjectionDocument,
} from '@barocss/cad-projection';
