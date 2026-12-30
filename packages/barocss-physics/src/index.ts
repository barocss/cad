export * from './types.js';
export { createPhysicsWorld } from './world.js';

export { createUprightCapsuleQuery } from './capsule-query.js';
export type { CapsuleQueryBoxV1, CapsuleQuerySceneV1, CapsuleSweepInputV1, CapsuleSweepHitV1, UprightCapsuleQuery } from './capsule-query.js';

export { createUprightCapsuleController } from './character-controller.js';
export type { CapsuleControllerConfigV1, CapsuleControllerStepV1, CapsuleControllerStateV1, CapsuleControllerSupportV1, CapsuleControllerAssistV1, UprightCapsuleController } from './character-controller.js';

export { buildContactStopBvh, getCachedContactStopBvh, minDistanceBetweenBvhs, querySweptContact } from './contact-stop.js';
export type { BvhDistanceResult, ContactStopBvh, ContactStopMesh, SweptContactHit, SweptContactQueryInput, Vec3Tuple } from './contact-stop.js';
export {
  evaluateCamMotionLaw,
  sampleCamProfileMeters,
  simulateHarmonicOscillatorRk4,
  simulateCamFollowerMbd,
} from './engineering/mbd-solver.js';
export type {
  MbdCamLaw,
  MbdIntegratorKind,
  MbdResolvedIntegrator,
  MbdCamSegment,
  MbdCamFollowerInput,
  MbdCamSample,
  MbdFeaBoundaryLoad,
  MbdPeakFeaLoadCase,
  MbdCamFollowerResult,
  HarmonicOscillatorInput,
  HarmonicOscillatorResult,
} from './engineering/mbd-solver.js';
export {
  solveMultiDofRigidContact,
  simulateSeesawDieMultiDof,
} from './engineering/multi-dof-contact-solver.js';
export type {
  MultiDofPunchDriveMode,
  MultiDofPunchSpec,
  MultiDofRockerSpec,
  MultiDofDieSpec,
  MultiDofRigidContactInput,
  MultiDofBodyPoseState,
  MultiDofMotionFrame,
  MultiDofContactInterval,
  MultiDofDynamicsEventKind,
  MultiDofDynamicsEvent,
  MultiDofFeaLoadVector,
  MultiDofFeaLoadCaseHandoff,
  MultiDofRigidContactResult,
  SeesawDieMultiDofOptions,
} from './engineering/multi-dof-contact-solver.js';

export {
  CLOTH_MAX_COLLIDERS,
  CLOTH_MAX_PROXY_VERTICES,
  CLOTH_MAX_PROXY_TRIANGLES,
  compileClothColliders,
  projectClothCollider,
  measureClothColliderDiagnostic,
} from './cloth/colliders.js';
export type {
  ClothColliderInput,
  ClothColliderDiagnostic,
  CompiledClothCollider,
} from './cloth/colliders.js';

export {
  CLOTH_LIMITS,
  createRectClothMesh,
  createPinnedSheetSphereInput,
  createGeneralClothSimulation,
  simulateGeneralCloth,
  recordGeneralClothReplay,
  verifyGeneralClothReplay,
} from './cloth/general.js';
export type {
  GeneralClothConstraintInput,
  GeneralClothMeshInput,
  GeneralClothMaterial,
  GeneralClothPin,
  GeneralClothSimulationOptions,
  GeneralClothInput,
  GeneralClothDiagnostics,
  GeneralClothState,
  GeneralClothSimulation,
  GeneralClothReplayRecording,
  GeneralClothReplayVerification,
  RectClothMeshOptions,
  RectClothMeshResult,
} from './cloth/general.js';
