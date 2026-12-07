// Public file-exchange subpath (`@barocss/cad/io`): STEP, IGES, STL, and DXF readers and writers.
export {
  exportStep, importStep, importStepWithReport, inspectStepFlatnessPmi, inspectStepPresentationLosses, verifyAp242FlatnessPmi,
  STEP_SUPPORTED_PMI_TYPES, MESH_PLANAR_LIMIT, MESH_PLANAR_TRIANGLES, stepMeshes,
  stepProductNameHasLoss, stepTessellatedChars, stepValidationProperties, compareValidationProperties,
  exportStepAssembly, importStepAssembly, importStepAssemblyAsync, isStepAssembly, composeStepPlacement, STEP_IDENTITY_PLACEMENT,
  type StepExportOptions, type StepImportOptions, type StepPatchSplitProfile, type StepPatchSplitEntry, type StepPatchSplitReport, type StepOffsetApproximationEntry, type StepPresentationLossEntry, type StepPresentationLossSummary, type StepValidationProperties, type ValidationCheck,
  type StepFlatnessPmiSpec, type StepFlatnessPmiRecord, type StepUnsupportedPmiEntry, type StepInvalidFlatnessPmiEntry, type StepPmiInspectionReport, type ExpectedFlatnessPmiBinding, type Ap242FlatnessVerificationResult,
  type StepPlacement, type StepSchema, type StepAssemblyOccurrence, type StepAssemblyDefinition,
  type StepAssembly, type StepAssemblyInput, type StepAssemblyExportOptions, type StepAssemblyImportOptions,
} from './step.js';
export { stepGeometryRecipeKey } from './step-import.js';
export { exportIGES, type IGESObjectReport, type IGESExportReport } from './iges.js';
export { importIGES, validateIGESImport, IGESImportError, IGESImportDiagnosticCode } from './iges-import.js';
export type { IGESImportOptions, IGESImportEntity, IGESImportReport, IGESImportResult } from './iges-import.js';
export {
  encodeBinaryStl,
  encodeAsciiStl,
  encodeNamedFaceAsciiStl,
  sanitizeStlSolidName,
  transformStlPositions,
  type AsciiStlFaceGroup,
  type AsciiStlOptions,
} from './stl.js';
export { stlToStep, type StlToStepOptions } from './stl-to-step.js';
export { writeDxf, dxfNumber, dxfText, dxfHatchLines, dxfWriteError, isDxfWriteError, DXF_WRITER_VERSION } from './dxf-writer.js';
export type {
  DxfDocument, DxfEntity, DxfLayer, DxfLinetype, DxfTextStyle, DxfBlock,
  DxfHatchLoop, DxfHatchFill, DxfDimensionGeometry, DxfVersion, DxfUnits, DxfXY,
  DxfWriteOptions, DxfWriteReport, DxfWriteResult, DxfWriteErrorCode,
} from './dxf-writer.js';
export {
  PointCloudImportError,
  unitScaleToMM,
  detectPointCloudFormat,
  parsePlyPointCloud,
  parseXyzPointCloud,
  parsePtsPointCloud,
  parseE57PointCloud,
  encodeBinaryE57,
  readPointCloud,
  indexPointCloud,
  type PointCloudFormat,
  type PointCloudUnit,
  type PointCloudImportErrorCode,
  type PointCloudParsed,
  type ParsePointCloudOptions,
} from './point-cloud.js';
export {
  importKicadPcb,
  importKicadPcbAsync,
  parseKicadPcbRaw,
  parseKicadSexpr,
  parseVrmlModel,
  canonicalizeKicadLayerName,
  expandKicadTextVariables,
  type KicadBoardSide,
  type KicadTitleBlock,
  type KicadLayerDef,
  type KicadStackupLayer,
  type KicadPoint2,
  type KicadGraphicShape,
  type KicadTrackSegment,
  type KicadVia,
  type KicadZone,
  type KicadPad,
  type KicadFootprintModel,
  type KicadFootprint,
  type KicadEmbeddedFile,
  type KicadPcbRaw,
  type KicadLoopSegment,
  type KicadBoardProfileRegion,
  type KicadPcbHole,
  type KicadLayerOverlayData,
  type KicadComponent3D,
  type KicadDrillSelectionOptions,
  type KicadPcbImportOptions,
  type KicadPcbImportResult,
  type VrmlParseOptions,
  type VrmlTriangleMesh,
  type KicadSexprList,
  type KicadSexprNode,
} from './kicad-pcb.js';
export {
  reverseEngineerMeshToCad,
  extractLoftSectionsFromMesh,
  runHybridReverseEngineeringSuite,
  type HybridMeshSource,
  type PrecisionFeatureOp,
  type HybridReverseEngineeringOptions,
  type HybridReverseEngineeringReport,
  type HybridReverseEngineeringResult,
  type MultiSliceSectionExtraction,
  type HybridReverseEngineeringScenarioResult,
  type HybridReverseEngineeringSuiteReport,
} from './hybrid-reverse-engineering.js';
