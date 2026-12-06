export {
  EngineClient,
  type CadOperationProgress,
  type DrawingAutoFixOptions,
  type DrawingAutoFixReply,
  type DrawingAutoFixResult,
  type EngineClientOptions,
  type WorkerOperationOptions,
  type FaceEndDistanceReply,
  type FootprintReply,
  type InsetRelinkPreview,
  type InsetRelinkReply,
  type LaneReply,
  type MassReply,
  type MidpointPlaneReply,
  type ProposalOverlay,
  type RobotSweepReply,
  type RobotWorkspaceReply,
  type StoredInsetReply,
  type VolumeReply,
} from './client';
export { Lanes } from './lanes';
export { stepMetadata, receiveStepMetadata, type StepMetadata } from './stepMetadata';
export { mouldView, type MouldLoop, type MouldView } from './mouldView';
export { proposalDrawingCallouts, type ProposalCalloutChange, type ProposalCalloutReply } from './proposalDrawingCallouts';
export {
  collectRobotPartMeshes,
  runRobotSweep,
  runRobotWorkspace,
  type RobotLinkBodyMesh,
  type RobotPartMeshes,
  type RobotSweepInput,
  type RobotWorkspaceInput,
} from './robotTasks';
export {
  createAnalysisWorkerRouter,
  type AnalysisLaneHandler,
  type AnalysisLaneLoader,
  type AnalysisLaneModule,
  type AnalysisLaneRegistry,
  type AnalysisWorkerRouter,
} from './analysis.worker';
export {
  createDefaultEnginePort,
  createSyncEnginePort,
  createWorkerEnginePort,
  type CadEnginePort,
  type EngineMassPatch,
} from './port';
export {
  createCadPartEvaluator,
  type CadPartEvaluatorController,
  type CadPartEvaluatorFn,
  type CadPartEvaluatorOptions,
  type CadPartEvaluatorStats,
} from './partEvaluator';
export {
  VariantWorkerPool,
  appendVariantHistory,
  applyCandidateToDoc,
  buildParametricVariantCandidates,
  computeSafeParameterBounds,
  evaluateVariants,
  extractVariantParameters,
  isWithinSafeBounds,
  projectVariantThumbnail,
  type BuildVariantCandidatesOptions,
  type EvaluateVariantsOptions,
  type VariantBaselineMetrics,
  type VariantCandidateInput,
  type VariantCandidateResult,
  type VariantDfmSummary,
  type VariantEvaluationBatch,
  type VariantParameterBounds,
  type VariantParameterEntry,
  type VariantPhysicsSummary,
  type VariantPresetKind,
  type VariantSpecSummary,
  type VariantThumbnail,
  type VariantThumbnailSegment,
} from './variantPool';
