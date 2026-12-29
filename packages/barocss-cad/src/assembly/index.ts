// Parametric Assembly Constraint Solver SDK (`@barocss/cad/assembly`, M4.1).
//
// Provides:
// - Ergonomic `createAssembly(name?)` / `Assembly` builder with nested subassemblies & 6 core mechanical mates
// - Deterministic `SE(3)` assembly constraint solver (`solveAssembly`) with kinematic driving & limits
// - Exact interference volume (`checkAssemblyInterference`) & minimum clearance (`measureMinClearance`)
// - Hierarchical BOM (`generateAssemblyBom`: `indented` | `flat` | `per-parent`)
// - Exploded-view transforms (`computeExplodedTransforms`) & STEP AP242 assembly export/import
// - O(1) scoped anchor/face lookup (`createScopedAnchorIndex`, `lookupScopedAnchor`, `lookupScopedFace`)

export {
  Assembly,
  createAssembly,
  flattenAssembly,
  resolveAssemblyOccurrenceId,
  composePoses,
  eulerDegToQuat,
  mat3ToQuat,
  multiplyQuat,
  normalizeRigidTransform,
  poseToMatrix4Tuple,
  quatToMat3,
  type FlattenedAssemblyGraph,
  type FlattenedAssemblyLeaf,
} from './builder.js';

export { solveAssembly } from './solver.js';

export {
  buildBodyTlas,
  queryTlasOverlapPairs,
  checkAssemblyInterference,
  measureMinClearance,
  generateAssemblyBom,
  computeExplodedTransforms,
  exportSolvedAssemblyStep,
  importAssemblyFromStep,
  type BodyTlasNode,
} from './analysis.js';

export {
  UNIFIED_BASE_ID,
  UNIFIED_MATE_KINDS,
  normalizeBaseId,
  toUnifiedMateKind,
  fromUnifiedMateKind,
  buildUnifiedAssemblyGraph,
  solveUnifiedAssembly,
  type SolvedAssemblyState,
  type UnifiedAssemblyGraph,
  type UnifiedAssemblyMateEdge,
  type UnifiedAssemblyNode,
  type UnifiedAssemblySubassemblyNode,
  type UnifiedMateKind,
  type UnifiedMateMetadata,
  type UnifiedSubassemblyMode,
} from './unified-ir.js';

export {
  sweepJointContactLimits,
  type JointContactSweepOptions,
  type JointContactSweepResult,
  type JointContactSweepSample,
} from './contact-sweep.js';

export {
  evaluateCamLiftMm,
  propagateKinematicCouplers,
  type BeltPulleyCouplerSpec,
  type CamFollowerMateSpec,
  type CamMateSpec,
  type CamProfileSpec,
  type CouplerEvaluationRecord,
  type CouplerPropagationResult,
  type GearCouplerSpec,
  type MechanicalCouplerMate,
  type PathMateSpec,
  type RackPinionCouplerSpec,
  type ScrewCouplerSpec,
  type SlotMateSpec,
  type WidthCenterMateSpec,
} from './mechanical-couplers.js';

export {
  definePartAnchor,
  deriveFaceAnchor,
  deriveEdgeAnchor,
  deriveBboxAnchor,
  createScopedAnchorIndex,
  lookupScopedAnchor,
  lookupScopedFace,
  type AnchorMateOrientation,
  type BboxAnchorSide,
  type ClearanceOptions,
  type ClearanceResult3D,
  type DefinePartAnchorInput,
  type DeriveFaceAnchorOptions,
  type PartAnchor3D,
  type PartAnchorKind,
  type ScopedAssemblyAnchorIndex,
} from '../analysis/assembly-anchors.js';

export {
  CadAssemblyDiagnosticCode,
  CadAssemblyError,
} from '../document/cad-assembly.js';

export {
  poseToMatrix4,
  rotateVecByQuat,
  transformDirByPose,
  transformPointByPose,
  type AssemblyConflictSubset,
  type AssemblySolveStatus3D,
  type AssemblySuggestedFix,
  type Quat4,
  type RigidPose3D,
} from '../document/assembly-mate-solver.js';

export {
  type StepAssembly,
  type StepAssemblyDefinition,
  type StepAssemblyImportOptions,
  type StepAssemblyOccurrence,
  type StepPlacement,
  type StepSchema,
} from '../io/step-assembly.js';

export type {
  AngleMateSpec,
  AssemblyBomMode,
  AssemblyBomOptions,
  AssemblyBomReport,
  AssemblyBomRow,
  AssemblyClearancePair,
  AssemblyClearanceSummary,
  AssemblyIntentionalInterference,
  AssemblyIntentionalInterferenceKind,
  AssemblyInterferenceClass,
  AssemblyInterferenceOptions,
  AssemblyInterferencePairDetail,
  AssemblyInterferenceSummary,
  AssemblyUncheckedPair,
  AssemblyLike,
  AssemblyLimitViolation,
  AssemblyMate,
  AssemblyMateInput,
  AssemblyMateKind,
  AssemblyMateTarget,
  AssemblyPartOptions,
  AssemblyPartRecord,
  AssemblySolveOptions,
  AssemblySolveResult,
  AssemblySubassemblyOptions,
  AssemblySubassemblyRecord,
  BallMateSpec,
  CoincidentMateSpec,
  ConcentricMateSpec,
  CylindricalMateSpec,
  DistanceMateInput,
  DistanceMateSpec,
  ExplodedAssemblyResult,
  ExplodedTransformOptions,
  ExportSolvedAssemblyStepOptions,
  FastenedMateSpec,
  LinearSpringDamperMateSpec,
  LockMateSpec,
  Matrix4,
  ResolvedAssemblyBody,
  RevoluteMateSpec,
  RigidMateSpec,
  RigidTransformInput,
  SliderMateSpec,
  TangentMateSpec,
  TorsionalSpringDamperMateSpec,
  UniversalMateSpec,
} from './types.js';

export {
  extractCylindricalHolesFromBrep,
  matchHolePatternForReplicate,
  generateSmartFastenerMates,
  flattenSmartFastenerMates,
  type CylindricalHoleCandidate,
  type HolePatternMatchOptions,
  type SmartFastenerSeedSpec,
  type GeneratedSmartFastenerPlacement,
} from './replicate.js';

export {
  LazyAssemblyBrepStore,
  partitionAssemblyComponents,
  solveAssemblyIncremental,
  type LazyBrepProxyDescriptor,
  type AssemblyConnectedComponent,
  type IncrementalAssemblySolveOptions,
  type IncrementalAssemblySolveReport,
} from './incremental-solver.js';
