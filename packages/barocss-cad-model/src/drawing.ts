// Curated domain entrypoint (`@barocss/cad-model/drawing`): 2D drawing views, sheets, dimensions, tolerances, tables, welds, and issues.
export * from './drawing/types';
export * from './drawing/dimensions';
export * from './drawing/project';
export * from './drawing/issues';
export * from './drawing/sheet';
export * from './drawing/views';
export * from './drawing/sheets';
export * from './drawing/standard';
export * from './drawing/scope';
export * from './drawing/detail';
export * from './drawing/tolerance';
export * from './drawing/layout';
export * from './drawing/table';
export * from './drawing/welds';
export * from './drawing/baseline';
export { sheetSvg, sheetsSvg } from './io/svg';
export { sheetPdf, sheetsPdf, pdfMissing, type PdfTextMode, type PdfExportOptions } from './io/pdf';
