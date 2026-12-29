// Public entrypoint for `@barocss/cad-sheet` (#2821 Phase 2).

export {
  bendAllowance,
  outsideSetback,
  bendDeduction,
  contourFlangeSection,
  sheetMetalError,
  isSheetMetalError,
  bendTableProblem,
  lookupBend,
  rowKFactor,
  DIN_6935_ROLL_RATIO_THRESHOLD,
  classifyBendDin6935,
  din6935EffectiveKFactor,
  resolvePressBrakeUnfoldRule,
  sheetBendTable,
  type Din6935KFactorOptions,
  type CornerOverlapMode,
  type SheetPerforationPattern,
  type SheetUnfoldMethod,
  type SheetBendClassification,
  type SheetJogMeasure,
  type SheetJogPosition,
  type PressBrakeUnfoldSpec,
  type ResolvedPressBrakeRule,
  type SheetBendTableEntry,
  type SheetPerforationReport,
  type SheetReport,
  type SheetBendReport,
  type SheetCurvedBendReport,
  type SheetFormFeature,
  type SheetFormSegment,
  type ContourSection,
  type ContourBend,
  type BendTable,
  type BendTableRow,
  type BendTableSource,
  type BendTableUse,
} from './sheet-metal.js';

export {
  flatPattern,
  flatPatternDxf,
  flatPatternError,
  includedBendAngle,
  isFlatPatternError,
  type FlatPattern,
  type FlatLoop,
  type FlatSegment,
  type FlatBend,
  type FlatFormFeature,
  type FlatPatternOptions,
  type FlatPatternErrorCode,
  type FlatPatternDxfProfile,
  type FlatPatternDxfOptions,
} from './sheet-flat.js';

export { flatPatternOf } from '@barocss/cad/plugin';

export type { DogboneStyle } from './joinery-dogbone.js';

export {
  recommendedCornerReliefSize,
  generateCornerRelief,
  applyCornerReliefsToLoop,
  nestSheetParts2D,
  lookupMaterialKFactor,
  simulateBendSequence,
  exportNestedSheetDxf,
  exportNestedSheetSvg,
  type XY2D,
  type CornerReliefStyle,
  type CornerReliefSpec,
  type CornerReliefGeometry,
  type NestPart2D,
  type NestSheetSpec,
  type NestedPartPlacement,
  type NestedSheetSummary,
  type NestResult2D,
  type SheetMaterialGrade,
  type BendProcessKind,
  type MaterialKFactorResult,
  type EnclosureFlangeSide,
  type BendSequenceFlange,
  type PressBrakeToolingSpec,
  type BendSequenceStepResult,
  type BendSequenceSimulationResult,
} from './sheet-nesting-relief.js';

export {
  CAD_SHEET_OPERATION_KINDS,
  CAD_JOINERY_OPERATION_KINDS,
  registerCadSheetOperations,
} from './registry.js';
export { cadSheetPluginV3 } from './plugin-v3.js';

export {
  buildSheetConvert,
  buildSheetRecognize,
  measureSheetBody,
  recognizeSheetBends,
  type MeasuredSheetBend,
  type SheetBodyMeasurement,
  type SheetConvertInput,
  type SheetConvertResult,
  type SheetRecognizeInput,
  type SheetRecognizeNewRuleSpec,
  type SheetRecognizeResult,
} from './sheet-convert.js';

export {
  resolveJogStepHeight,
  sheetJogOnFace,
  sheetSegmentedFlange,
  type ResolvedFlangeSegment,
  type SheetJogOnFaceInput,
  type SheetSegmentedFlangeInput,
} from './sheet-advanced-flange-jog.js';

export {
  buildSheetBendTree,
  mapFlatPointToFolded,
  mapFoldedPointToFlat,
  applyFlatCutToFoldedSheet,
  type SheetBendTreeNode,
  type SheetBendTree,
  type FoldedSheetLocation,
  type SheetFlatCutSpec,
  type FlatCutRefoldResult,
} from './sheet-simultaneous.js';

export {
  computeSpringbackRatio,
  computeBendSpringback,
  type SpringbackInput,
  type SpringbackResult,
} from './bend-springback.js';
