// Orthographic, Section, Detail, Break & Flat-Pattern Drawing Views (`@barocss/cad-drawing/views`).
export * from '@barocss/cad-model/drawing/views';
export * from '@barocss/cad-model/drawing/project';
export * from '@barocss/cad-model/drawing/detail';
export * from '@barocss/cad-model/drawing/breaks';
export * from '@barocss/cad-model/drawing/breakPreview';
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
} from '@barocss/cad-model/drawing/flatPatternView';
