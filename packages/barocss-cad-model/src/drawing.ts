// Curated domain entrypoint (`@barocss/cad-model/drawing`): 2D drawing views, sheets, dimensions, tolerances, tables, welds, and issues.
export * from './drawing/types';
export * from './drawing/breaks';
export * from './drawing/breakPreview';
export * from './drawing/dimensions';
export * from './drawing/project';
export * from './drawing/issues';
export * from './drawing/sheet';
export * from './drawing/views';
export * from './drawing/sheets';
export * from './drawing/standard';
export * from './drawing/scope';
export * from './drawing/detail';
export {
  clipBendLineToFlatPattern,
  flatPatternToProjection,
  flatPatternViewOk,
  formatBendNote,
  readFlatPatternViews,
  resolveFlatPatternForDoc,
  rotateFlatPoint,
  rotateFlatSegment,
  transformFlatPattern,
  unrotateFlatPoint,
  type FlatPatternProjectionResult,
  type FlatPatternRefusalCode,
  type ResolvedFlatBendLine,
  type ResolvedFlatPatternSource,
  type SheetFlatPatternInput,
  type SheetFlatPatternMissing,
} from './drawing/flatPatternView';
export * from './drawing/tolerance';
export * from './drawing/layout';
export { autoDimensions, relayoutAutoDimensionsForScale, retainedDimensions, sectionCutLevels, type AutoDimensionReport } from './drawing/auto';
export * from './drawing/table';
export {
  bendTable,
  bomSource,
  tableContent,
  TABLE_SOURCES,
  DEFAULT_BOM_TABLE_LABELS,
  resolveBomTableLabels,
  type BendTableOptions,
  type BomTableLabels,
  type BomTableLabelOverrides,
  type BomTableSummaryContext,
  type TableSource,
  type TableSourceContext,
} from './drawing/tables';
export {
  familyTableSource,
  csvGeneralTableSource,
  parseCsvToTableContent,
  exportTableContentToCsv,
} from './drawing/familyTable';
export * from './drawing/welds';
export * from './drawing/baseline';
export { minorDiameter, threadMarks, threadCallouts, type DrawingThreadCallout } from './drawing/threads';
export {
  formatManufacturingCalloutLabel,
  resolveManufacturingCallouts,
  projectManufacturingCalloutsTo2D,
  manufacturingCalloutsToStepPmi,
  type ResolvedManufacturingCallout3D,
  type ResolveManufacturingCalloutsResult,
  type DrawingManufacturingCallout,
} from './drawing/manufacturingAnnotations3d';
export { sheetSvg, sheetsSvg } from './io/svg';
export { sheetPdf, sheetsPdf, pdfMissing, type PdfTextMode, type PdfExportOptions } from './io/pdf';
