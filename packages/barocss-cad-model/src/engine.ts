// Curated domain entrypoint (`@barocss/cad-model/engine`): document evaluation, part/mesh outputs, references, direct edits, and refusals.
export {
  INDUSTRIAL_TORTURE_MODELS,
  runIndustrialTortureModel,
  runIndustrialTortureSuite,
  type IndustrialTortureModelResult,
  type IndustrialTortureModelSpec,
  type IndustrialTortureSuiteReport,
} from './engine/industrialTortureSuite';
export { placeBody, placedMassFields } from './engine/placeBody';
export * from './engine/evaluate';
export { placementOf, rotationSteps } from './engine/placement';
export { evaluationKey } from './engine/evalMemo';
export { meshToStl, meshToNamedFaceAsciiStl, lumpStls } from './engine/stl';
export * from './engine/part';
export * from './engine/shellCornerPolicy';
export * from './engine/mesh';
export * from './engine/pointCloud';
export * from './engine/references';
export * from './engine/direct';
export { directOpenProblems } from './engine/directModel';
export { supportsSewTrim } from './engine/sewTrim';
export * from './engine/flatten';
export * from './engine/rematch';
export * from './engine/refusal';
export * from './engine/vec3';
export * from './engine/constructionPlanes';
export {
  defaultSimulationStudy,
  checkSimulationStudy,
  checkDocumentSimulation,
} from './engine/simulationStudy';
export {
  evaluatePlaneAlongPathNode,
  lowerPlaneAlongPathFeature,
  planeAlongPathDocumentProblem,
  planeAlongPathNodeProblem,
  resolvePlaneAlongPathCurve,
  type EvaluatedPlaneAlongPath,
} from './engine/planeAlongPath';
export {
  findParameterUsages,
  buildParameterUsedByIndex,
  usedByIndex,
  filterParametersByQuery,
  evaluateParameterExpressions,
  expressionParameterNames,
  syncParameterDrivenExpressions,
  type ParameterReader,
  type ParameterReaderKind,
  type ParameterUsageReport,
  type ParameterUsedByIndex,
  type ParameterFilterMatch,
} from './engine/parameterUsages';
export {
  PARAMETER_NAME,
  setParameterExpression,
  applyParameterBatch,
} from './engine/parameters';
export {
  isReservedParameterIdentifier,
  validateInlineParameterName,
  evaluateInlineExpression,
  parseInlineParameterInput,
  applyInlineParameterAssignment,
  applyInlineParameterBatch,
  nextDimensionSymbol,
  singleParameterOfDim,
  dimFromExpression,
  type DimensionUnitKind,
  type InlineInputErrorCode,
  type InlineParameterAssignment,
  type InlineInputParseResult,
  type InlineParameterContext,
} from './engine/inlineParameter';
export type { Problem } from './engine/refusal';
export type { Problem as ReferenceProblem } from './engine/references';
export { boundsOf, bodyBounds, nativeBoundsOf, type BoundsBasis, type BoundsWithBasis } from './engine/bounds';
export { revisionOf } from './util/revision';
export {
  MAX_NAMED_SELECTIONS,
  MAX_NAMED_SELECTION_NAME_LENGTH,
  MAX_NAMED_SELECTION_ID_LENGTH,
  checkNamedSelections,
  checkDocumentNamedSelections,
  withNamedSelections,
} from './engine/namedSelections';
export type { NamedBodySelection } from './doc/types';
export { resolveFitMeshSectionSketch } from './engine/part';
export { BOUGHT_BY_DEFAULT } from './engine/elements';
export { BRIEF_FIELDS, type Brief, type BriefKey } from './engine/schema/brief';
export type { FriendlyError } from './engine/errors';
export { finiteBinary64Integer } from './engine/binary64';
export { stepLengthUnit } from './engine/stepUnits';
