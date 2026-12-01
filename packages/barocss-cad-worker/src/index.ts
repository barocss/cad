export {
  EngineClient,
  type DrawingAutoFixOptions,
  type DrawingAutoFixReply,
  type DrawingAutoFixResult,
  type EngineClientOptions,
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
