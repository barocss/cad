export { checkAssemblyStability } from './engineering/stability.js';
export { checkMotionClearance } from './engineering/clearance.js';
export { simulateDropSettle } from './engineering/drop-settle.js';
export {
  evaluateCamMotionLaw,
  sampleCamProfileMeters,
  simulateHarmonicOscillatorRk4,
  simulateCamFollowerMbd,
} from './engineering/mbd-solver.js';
export type {
  MbdCamLaw,
  MbdCamSegment,
  MbdCamFollowerInput,
  MbdCamSample,
  MbdFeaBoundaryLoad,
  MbdPeakFeaLoadCase,
  MbdCamFollowerResult,
  HarmonicOscillatorInput,
  HarmonicOscillatorResult,
} from './engineering/mbd-solver.js';
export { buildContactStopBvh, getCachedContactStopBvh, minDistanceBetweenBvhs, querySweptContact } from './contact-stop.js';
export type {
  BvhDistanceResult,
  ContactStopBvh,
  ContactStopMesh,
  SweptContactHit,
  SweptContactQueryInput,
} from './contact-stop.js';
export type {
  Vec2,
  EngineeringPose,
  DatumPlane,
  BrepMassOptions,
  DirectStabilityBodyInput,
  BrepStabilityBodyInput,
  StabilityBodyInput,
  AssemblyStabilityInput,
  StabilityBodySummary,
  StabilityTippingEdge,
  AssemblyStabilityResult,
  ClearanceMeshFace,
  ClearanceGeometry,
  ClearancePartInput,
  MotionStepSample,
  MotionClearanceInput,
  MotionCollisionDetail,
  MotionClearanceStepSummary,
  MotionClearanceResult,
  DropSettlePartInput,
  DropSettleInput,
  DropSettleResult,
} from './engineering/types.js';
