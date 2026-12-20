/**
 * `@barocss/cad-react/sdk` — Embeddable React CAD hooks and components.
 */
export {
  useCadDocument,
} from './sdk-hooks.js';
export {
  useCadWorkerDocument,
  useCadSelection,
  workerMeshesToDisplayMeshes,
} from './sdk-worker-hooks.js';
export type {
  CadDocumentEvaluator,
  CadWorkerMeshPayload,
  CadWorkerEvaluatedMeshEntry,
  CadWorkerOmittedBrepOutputLike,
  CadWorkerSnapshotLike,
  CadWorkerEvaluateAndTessellateLikeResult,
  CadWorkerDocumentEvalCallOptions,
  CadWorkerDocumentTessellateCallOptions,
  CadWorkerDocumentResetSessionCallOptions,
  CadWorkerDocumentClient,
  WorkerDisplayMeshesOptions,
  UseCadDocumentOptions,
  UseCadDocumentResult,
  UseCadWorkerDocumentOptions,
  UseCadWorkerDocumentResult,
  CadSelectionKind,
  CadSelectionItem,
  UseCadSelectionOptions,
  UseCadSelectionResult,
} from './sdk-hooks.js';
export {
  useCadParameters,
  useCadSection,
  useCadMeasure,
} from './sdk-controls.js';
export type {
  CadVec3,
  CadParameterDefinition,
  CadParameterEntry,
  UseCadParametersResult,
  CadSectionAxis,
  CadClipPlane,
  UseCadSectionOptions,
  UseCadSectionResult,
  CadMeasureUnit,
  CadMeasurementPoint,
  CadMeasurementResult,
  UseCadMeasureOptions,
  UseCadMeasureResult,
} from './sdk-controls.js';
export {
  useSixDofNavigation,
} from './sdk-six-dof.js';
export type {
  UseSixDofNavigationOptions,
  UseSixDofNavigationResult,
} from './sdk-six-dof.js';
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
export type { BreakViewOptions } from '@barocss/cad-projection/break-view';
export {
  CadViewport,
  resolvePreferredRendererBackend,
  snapshotToDisplayMeshes,
} from './sdk-viewport.js';
export type {
  ViewerFactory,
  ViewerBackendPreference,
  CadViewportStatus,
  CadViewportBackend,
  CadViewportProps,
} from './sdk-viewport.js';
export {
  CAD_EXPORT_FORMATS,
  buildCadExportArtifact,
  triggerCadExportDownload,
  useCadExport,
} from './sdk-export.js';
export type {
  CadExportFormat,
  CadExportInput,
  CadExportOptions,
  CadExportArtifact,
  UseCadExportOptions,
  UseCadExportResult,
} from './sdk-export.js';
export {
  DrawingSheet,
} from './sdk-drawing-sheet.js';
export type {
  DrawingSheetExportFormat,
  DrawingSheetProps,
} from './sdk-drawing-sheet.js';
export {
  CadErrorBoundary,
} from './sdk-error-boundary.js';
export type {
  CadErrorBoundaryProps,
} from './sdk-error-boundary.js';
export {
  CadParameterPanel,
} from './sdk-parameter-panel.js';
export {
  CadEmbed,
} from './sdk-embed.js';
export type {
  CadParameterPanelProps,
} from './sdk-parameter-panel.js';
export type {
  CadEmbedMode,
  CadEmbedDrawingView,
  CadEmbedProps,
} from './sdk-embed.js';
export {
  inferCadParameterUnit,
  deriveCadParameterBounds,
  deriveCadParameterDefinitions,
  extractDslParameters,
  bindDslParameters,
  serializeDslParametersSnippet,
} from './dsl-binding.js';
export type {
  DerivedParameterBounds,
  ExtractedDslParameters,
  BoundDslParametersResult,
  SerializeDslParametersOptions,
} from './dsl-binding.js';
export type {
  ProjectionItem,
  ViewId,
  PrincipalViewId,
  ExtendedViewId,
  DetailRenderSpec,
  GeometryProjectionDocument,
} from '@barocss/cad-projection';
