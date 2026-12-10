// Curated @barocss/cad-cae/structural barrel (#2780).

// Consolidated CAD/CAE Bundle: structural
export {
  solveSpaceFrame3D,
  beamSectionRectangle,
  beamSectionHollowTube,
  beamSectionHollowBox,
  type BeamSectionProperties,
  type FrameMaterialSpec,
  type FrameSupportConstraint,
  type FrameNodeInput,
  type FrameMemberInput,
  type SpaceFrameInput,
  type SolvedFrameNode,
  type SolvedFrameMember,
  type SpaceFrameSolution,
} from './structural/space-frame-dsm.js';
export {
  rainflowCountCycles,
  evaluateVariableAmplitudeFatigue,
  analyzeFractureAndParisGrowth,
  type RainflowCycle,
  type RainflowCountResult,
  type MeanStressCorrectionKind,
  type VariableAmplitudeFatigueSpec,
  type VariableAmplitudeFatigueResult,
  type FractureCrackGeometryKind,
  type FractureParisGrowthSpec,
  type FractureParisGrowthResult,
} from './structural/fracture-fatigue.js';
export {
  analyzeFlatPlateBending,
  analyzeCurvedBeamWinklerBach,
  type PlateSupportKind,
  type CircularPlateSpec,
  type RectangularPlateSpec,
  type FlatPlateSpec,
  type FlatPlateResult,
  type CurvedBeamSectionSpec,
  type CurvedBeamWinklerBachSpec,
  type CurvedBeamWinklerBachResult,
} from './structural/plates-curved-beams.js';
export {
  ISO_21940_BALANCE_GRADES,
  computeIso21940PermissibleUnbalance,
  solveTwoPlaneRotorBalancing,
  analyzeVibrationIsolation,
  sizeVibrationIsolatorMounts,
  type Iso21940BalanceGrade,
  type Iso21940GradeEntry,
  type Iso21940UnbalanceSpec,
  type Iso21940UnbalanceResult,
  type PolarPhasor,
  type RotorBalanceWeight,
  type TwoPlaneBalancingInput,
  type TwoPlaneBalancingResult,
  type VibrationIsolationSpec,
  type VibrationIsolationResult,
  type IsolatorSizingSpec,
  type IsolatorSizingResult,
} from './structural/vibration-balancing.js';
export {
  analyzeStressTensor3D,
  decodeStrainGaugeRosette,
  type StressTensor3D,
  type FailureMaterialLimits,
  type StressTensor3DResult,
  type StrainRosetteKind,
  type StrainRosetteSpec,
  type StrainRosetteResult,
} from './structural/stress-tensor-rosette.js';
export {
  analyzeSingleCellBredtTorsion,
  analyzeMultiCellBredtTorsion,
  analyzeOpenSectionShearCenter,
  type ThinWallPoint2D,
  type SingleCellBredtSpec,
  type SingleCellWallResult,
  type SingleCellBredtResult,
  type MultiCellDefinition,
  type MultiCellWallDefinition,
  type MultiCellBredtSpec,
  type MultiCellWallStressResult,
  type MultiCellBredtResult,
  type OpenThinSectionSpec,
  type OpenThinSectionResult,
} from './structural/thin-walled-torsion.js';
export {
  SANDWICH_CORE_MATERIALS,
  analyzeSandwichPanelBending,
  type SandwichCoreMaterialId,
  type SandwichCoreMaterial,
  type SandwichLoadingKind,
  type SandwichPanelBendingSpec,
  type SandwichPanelBendingResult,
} from './structural/sandwich-panel-mechanics.js';
export {
  analyzeEccentricColumnSecant,
  analyzeLateralTorsionalBuckling,
  type EccentricColumnSecantSpec,
  type EccentricColumnSecantResult,
  type LateralTorsionalBucklingSpec,
  type LateralTorsionalBucklingResult,
} from './structural/column-buckling-secant.js';
export {
  analyzeAiscBoltBearing,
  analyzeAiscBlockShear,
  analyzeAiscFilletWeld,
  analyzeColumnBasePlateAisc,
  type AiscBoltBearingInput,
  type AiscBoltBearingResult,
  type AiscBlockShearInput,
  type AiscBlockShearResult,
  type AiscFilletWeldInput,
  type AiscFilletWeldResult,
  type AiscColumnBasePlateInput,
  type AiscColumnBasePlateResult,
} from './structural/steel-connection-aisc.js';
export {
  analyzeVortexSheddingViv,
  type VivLockInStatus,
  type VortexSheddingVivInput,
  type VortexSheddingVivResult,
} from './structural/vortex-shedding-viv.js';
export {
  analyzeCopvFilamentWinding,
  type CopvFilamentWindingInput,
  type CopvFilamentWindingResult,
} from './structural/copv-filament-winding.js';
export {
  integratePsdProfileGrms,
  interpolatePsdLogLog,
  analyzeRandomVibrationMiles,
  type PsdBreakpoint,
  type PsdProfileSummary,
  type RandomVibrationMilesInput,
  type RandomVibrationMilesResult,
} from './structural/random-vibration-miles.js';
export {
  evaluateShockSrsPoint,
  computeShockResponseSpectrum,
  sizeShockIsolator,
  type ShockPulseShape,
  type ShockPulseSpec,
  type ShockSrsPointResult,
  type ShockIsolatorInput,
  type ShockIsolatorResult,
} from './structural/shock-response-spectrum.js';
export {
  computeLaminaReducedQ,
  computeTransformedQbar,
  analyzeCompositeLaminateClt,
  type Matrix3x3,
  type Vec3Tuple,
  type OrthotropicLaminaMaterial,
  type LaminatePlySpec,
  type LaminateLoadSpec,
  type PlyStressAndFailureReport,
  type LaminateCltResult,
} from './structural/composite-laminate-clt.js';
export {
  computeTwoWheelMaxMoment,
  computeTwoWheelMaxDeflectionMM,
  analyzeCraneRunwayGirder,
  type CraneServiceClass,
  type CraneRunwayGirderInput,
  type CraneRunwayGirderResult,
} from './structural/crane-runway-girder.js';
export {
  computeWinterEffectiveWidth,
  computeEdgeStiffenedFlangeK,
  analyzeColdFormedSteelCSection,
  type ColdFormedSteelGrade,
  type ColdFormedCSectionInput,
  type WinterEffectiveWidthResult,
  type ColdFormedCSectionResult,
} from './structural/steel-cold-formed-aisis100.js';
export {
  computePlateGirderKv,
  computePlateGirderCv2,
  analyzePlateGirderShear,
  type PlateGirderShearInput,
  type PlateGirderShearResult,
} from './structural/steel-plate-girder-shear.js';
export {
  analyzeSteelWebCripplingAisc,
  type WebLimitStateName,
  type SteelWebCripplingInput,
  type SteelWebCripplingResult,
} from './structural/steel-plate-girder-web-crippling.js';
export {
  analyzeBoltedPryingAisc,
  type PryingGoverningLimitState,
  type BoltedPryingAiscInput,
  type BoltedPryingAiscResult,
} from './structural/structural-steel-bolted-prying-aisc.js';
export {
  analyzeAluminumColumnAdm,
  type AluminumStructuralAlloy,
  type AluminumWeldCondition,
  type AluminumColumnRegime,
  type AluminumColumnAdmInput,
  type AluminumColumnAdmResult,
} from './structural/structural-aluminum-column-aa-adm.js';
