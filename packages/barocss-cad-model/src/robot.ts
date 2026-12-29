// Curated domain entrypoint (`@barocss/cad-model/robot`): robot joints, kinematics, dynamics, motion, sweep, workspace, preview, and URDF/MJCF outputs.
export * from './robot/joints';
export * from './robot/fk';
export * from './robot/frames';
export * from './robot/ik';
export * from './robot/inertia';
export * from './robot/dynamics';
export * from './robot/actuators';
export * from './robot/motion';
export * from './robot/sweep';
export * from './robot/workspace';
export * from './robot/preview';
export * from './robot/units';
export * from './robot/reports';
export * from './robot/urdf';
export * from './robot/collisionProxy';
export * from './robot/urdfCheck';
export * from './robot/mjcfCheck';
export type { Motion } from './robot/motion';
export { motionOf } from './robot/motion';
export type { Motion as RigidMotion } from './robot/fk';
export { motionOf as jointMotionOf } from './robot/joints';
export * from './robot/mjcf';
export * from './robot/robotImport';
export * from './robot/parallel';
export * from './robot/parallelInterference';
export * from './robot/parallelSamples';
export * from './robot/cooperativeSequence';
export * from './robot/continuum';
export * from './robot/cellLibrary';
export {
  FORWARD_DYNAMICS_REPORT_SCHEMA,
  FORWARD_DYNAMICS_TOOL_SCHEMA,
  buildForwardDynamicsScene,
  buildForwardDynamicsSceneAsync,
  verifyForwardDynamics,
  verifyForwardDynamicsAsync,
  forwardDynamicsOutcomeMetrics,
  recordForwardDynamicsOutcome,
  runForwardDynamicsVerificationTool,
  type ForwardDynamicsBodyMeta,
  type ForwardDynamicsBodyRole,
  type ForwardDynamicsBodySummary,
  type ForwardDynamicsColliderShape,
  type ForwardDynamicsContactEvent,
  type ForwardDynamicsContactPairSummary,
  type ForwardDynamicsExternalLoad,
  type ForwardDynamicsInitialVelocity,
  type ForwardDynamicsJointDrive,
  type ForwardDynamicsJointMeta,
  type ForwardDynamicsJointReport,
  type ForwardDynamicsJointSample,
  type ForwardDynamicsObstacle,
  type ForwardDynamicsReport,
  type ForwardDynamicsScene,
  type ForwardDynamicsSceneOptions,
  type ForwardDynamicsSolverMode,
  type ForwardDynamicsVerificationOptions,
  type ForwardDynamicsViolation,
  type ForwardDynamicsViolationKind,
  type RecordForwardDynamicsOutcomeInput,
  type RecordForwardDynamicsOutcomeResult,
  type RunForwardDynamicsToolInput,
  type RunForwardDynamicsToolOutput,
} from './analysis/forwardDynamics';
export {
  TRAJECTORY_OPTIMIZATION_REPORT_SCHEMA,
  TRAJECTORY_OPTIMIZATION_TOOL_SCHEMA,
  optimizeRobotTrajectory,
  optimizeRobotTrajectoryAsync,
  saveOptimizedTrajectoryMotion,
  trajectoryOptimizationOutcomeMetrics,
  recordTrajectoryOptimizationOutcome,
  runTrajectoryOptimizationTool,
  type TrajectoryOptimizationObjective,
  type TrajectoryOptimizationWeights,
  type TrajectoryJointConstraint,
  type TrajectoryBaselineJointRate,
  type TrajectoryOptimizationOptions,
  type TrajectoryJointEvaluation,
  type TrajectorySegmentEvaluation,
  type TrajectoryProfileSummary,
  type TrajectoryJointComparison,
  type TrajectoryComparisonSummary,
  type TrajectoryOptimizationReport,
  type RecordTrajectoryOptimizationOutcomeInput,
  type RecordTrajectoryOptimizationOutcomeResult,
  type RunTrajectoryOptimizationToolInput,
  type RunTrajectoryOptimizationToolOutput,
} from './analysis/trajectoryOptimization';
