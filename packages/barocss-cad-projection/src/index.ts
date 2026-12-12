export { compactFillPolygons } from './compact-fills.js';
export type { ProjectedFill } from './fill-visibility.js';
export type { FaceGuideStyle } from './face-guide-strokes.js';
export { rasterSegment, rasterDepthTriangle, rasterFillPolygons, rasterFillMeshes, type ProjectedRasterFillMesh, type ProjectedRasterFillFace } from './raster.js';
export {
  VIEW_IDS,
  PRINCIPAL_VIEW_IDS,
  VIEWS,
  viewsFor,
  principalViewsFor,
  ORIENTATIONS,
  AXONOMETRIC_VIEW_IDS,
  EXTENDED_VIEW_IDS,
  dimetricView,
  trimetricView,
  allViewsFor,
  isExtendedViewId,
  viewProjectionMatrix,
  cameraToView,
  type CameraViewInput,
  type Orientation,
  type ViewId,
  type PrincipalViewId,
  type AxonometricViewId,
  type ExtendedViewId,
  type ViewProjectionMatrix,
} from './views.js';
export {
  BREAK_LINE_EDGE_PREFIX,
  isBreakLineEdge,
  clipCurveToAxisSlab,
  clipRingToAxisSlab,
  applyBreakView,
  applyBreakViewToDocument,
  type BreakOrientation,
  type BreakLineStyle,
  type BreakGap,
  type BreakViewOptions,
  type AppliedBreakBand,
  type BreakProjectionResult,
  type BrokenProjectionView,
} from './break-view.js';
export {
  clipSegmentToDisk,
  clipSegmentToRect,
  clipCurveToRegion,
  clipRingToRect,
  clipProjectionToRegion,
  createDetailView,
  detailRegionBounds,
  formatDetailScaleLabel,
  isRectDetailRegion,
  validateDetailRegion,
  type DetailShape,
  type DetailCircleRegion,
  type DetailRectRegion,
  type DetailRegion,
  type DetailViewOptions,
  type DetailViewResult,
} from './detail.js';
export { curvePoints } from './curves.js';
export { encodePng } from './png.js';
export type { Brep, BrepProjection, HiddenLineView, ProjectedCurve } from '@barocss/cad';
export { projectBreps, projectFourViews, projectSixViews } from './project.js';
export type { FillMode, MultiViewMode, ProjectionCamera, ProjectionOptions, ProjectionDiagnostic, ProjectionDocument, ProjectionView, ProjectionFillSelection, FillSelectionReceipt } from './project.js';
export { projectGeometry, projectGeometryFourViews, projectGeometrySixViews, ProjectionSceneError } from './scene.js';
export type { ProjectionItem, ProjectionTrimLoop, SceneProjectionOptions, ProjectionCoverage, ProjectionCoverageView, GeometryProjectionDocument, SceneFillSelection } from './scene-types.js';
export { projectionGeometryFromDirect, projectDirectGeometry, projectionGeometryFromModel, projectModel, ProjectionSourceError } from './direct.js';
export type { ProjectionDirectData, ProjectionDirectObject, ProjectionSourceIssue } from './direct.js';
export { explodedTextProjectionItems, projectExplodedText } from './text-curves.js';
export type { ExplodedTextProjectionItemsOptions, ExplodedTextProjectionItemsResult, ProjectExplodedTextResult } from './text-curves.js';
export { inspectBreps, inspectionMeshesFromBreps, renderInspectionSheet } from './inspect.js';
export type { InspectionFaceMeta, InspectionLabelMode, InspectionMesh, InspectionOptions, InspectionResult, InspectionShading, InspectionViewInput, InspectionViewStats } from './inspect.js';
export { renderVisualDiff } from './diff.js';
export type { VisualDiffOptions, VisualDiffResult, VisualDiffViewSummary } from './diff.js';
export { explodeBreps, explodeProjectionItems } from './explode.js';
export type { ExplodeOptions, ExplodedBrepsResult } from './explode.js';
export { curveSvg, renderSvg, renderDrawingSheetSvg, renderPng, type DetailRenderSpec, type DrawingSheetSvgOptions, type RenderOptions } from './render.js';
export {
  PDF_WRITER_VERSION,
  DEFAULT_DIMENSION_TEXT_HEIGHT_MM,
  DEFAULT_FRACTIONAL_INCH_DENOMINATOR,
  MIN_DIMENSION_TEXT_HEIGHT_MM,
  MAX_DIMENSION_TEXT_HEIGHT_MM,
  GRAMS_PER_POUND,
  ISO_128_HATCH_PRESETS,
  MM_PER_INCH,
  SHEET_SIZES_MM,
  STANDARD_SCALES,
  DEFAULT_SHEET_VIEW_LABELS,
  computeSheetLayout,
  convertLengthFromMm,
  detectAutoCenterlines,
  detectSilhouetteExtrema,
  drawingPmiFromStepSemanticReport,
  formatBomRowCells,
  formatDimensionLength,
  formatDisplayLength,
  formatDisplayMass,
  formatFractionalInches,
  formatScaleLabel,
  generateSectionHatchSegments,
  layoutDrawingBalloons,
  overallHeightDimensionForProjection,
  parseDrawingScale,
  partitionTitleBlockCustomFields,
  projectionSymbolGeometry,
  resolveDimensionTextHeightMm,
  resolveFractionalInchDenominator,
  resolveLinearDrawingDimension,
  resolveSheetSizeMm,
  renderPdf,
  renderPdfBytes,
  type CustomSheetSize,
  type DrawingBalloon,
  type DrawingBomRow,
  type DrawingCenterline,
  type DrawingDetailView,
  type DrawingDimension,
  type DrawingDimensionFormat,
  type DrawingDisplayUnit,
  type DrawingGdtKind,
  type DrawingPmiAnnotation,
  type DrawingProjectionAngle,
  type DrawingSectionHatch,
  type DrawingSheetInput,
  type DrawingTitleBlock,
  type DrawingTitleBlockCustomField,
  type DrawingTitleBlockFieldToggles,
  type FractionalInchDenominator,
  type HatchStrokeSegment,
  type PdfRenderOptions,
  type PdfRenderResult,
  type PdfRenderStats,
  type ResolvedDrawingBalloon,
  type ResolvedLinearDimension,
  type SectionHatchMaterial,
  type SectionHatchPatternSpec,
  type SheetDetailPlacement,
  type SheetDimensionsMm,
  type SheetLayout,
  type SheetLayoutOptions,
  type SheetOrientation,
  type SheetRect,
  type SheetSize,
  type SheetSizeName,
  type SheetViewPlacement,
  type SilhouetteExtremaReport,
  type SilhouetteExtremum,
  type StepSemanticPmiLike,
} from './pdf.js';
export {
  DXF_DRAWING_EXPORTER_VERSION,
  DRAWING_DXF_LAYER_NAMES,
  DRAWING_DXF_LAYERS,
  DRAWING_DXF_LINETYPES,
  buildDrawingDxfDocument,
  exportDrawingDxf,
  type DrawingDxfLayerName,
  type DxfDrawingExportOptions,
  type DxfDrawingExportResult,
  type DxfDrawingMode,
} from './dxf.js';
