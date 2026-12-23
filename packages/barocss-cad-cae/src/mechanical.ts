// Curated @barocss/cad-cae/mechanical barrel (#2779).

// Consolidated CAD/CAE Bundle: mechanical
export {
  ISO_METRIC_COARSE_THREADS,
  ISO_BOLT_PROPERTY_CLASSES,
  computeConicalFrustumStiffness,
  analyzeBoltedJoint,
  analyzeBoltGroupEccentricShear,
  type IsoMetricThreadSize,
  type IsoBoltPropertyClass,
  type IsoMetricThreadSpec,
  type IsoBoltPropertyClassSpec,
  type ClampedMemberLayer,
  type BoltedJointSpec,
  type BoltedJointResult,
  type BoltGroupMemberSpec,
  type EccentricBoltGroupSpec,
  type BoltGroupMemberResult,
  type EccentricBoltGroupResult,
} from './mechanical/bolted-joint.js';
export {
  AGMA_GEAR_MATERIALS,
  analyzeGearPairAgma,
  analyzeBearingLifeIso281,
  type AgmaGearMaterialId,
  type AgmaGearMaterialSpec,
  type AgmaEnclosureClass,
  type AgmaGearPairSpec,
  type AgmaGearPairResult,
  type Iso281BearingType,
  type BearingDutyStage,
  type Iso281BearingLifeSpec,
  type Iso281BearingLifeResult,
} from './mechanical/drivetrain-rating.js';
export {
  SHAFT_MATERIALS,
  analyzeSteppedShaft,
  type ShaftMaterialId,
  type ShaftSurfaceFinish,
  type ShaftMaterialSpec,
  type SteppedShaftSegmentSpec,
  type SteppedShaftLoadSpec,
  type SteppedShaftAnalysisSpec,
  type ShaftStationResult,
  type SteppedShaftAnalysisResult,
} from './mechanical/shaft-analysis.js';
export {
  AWS_WELD_ELECTRODES,
  buildBoxWeldPattern,
  buildCChannelWeldPattern,
  buildParallelWeldPattern,
  analyzeFilletWeldGroup,
  type AwsWeldElectrodeId,
  type AwsWeldElectrodeSpec,
  type WeldLineSegmentSpec,
  type FilletWeldGroupSpec,
  type WeldSegmentStressResult,
  type FilletWeldGroupResult,
} from './mechanical/weld-group-sizing.js';
export {
  analyzeInterferenceShrinkFit,
  analyzePressureVessel,
  type PressFitMaterialSpec,
  type InterferenceShrinkFitSpec,
  type InterferenceShrinkFitResult,
  type PressureVesselGeometryKind,
  type PressureVesselSpec,
  type PressureVesselResult,
} from './mechanical/press-fit-vessel.js';
export {
  analyzePowerScrew,
  analyzeBeltDrive,
  type PowerScrewProfileKind,
  type ColumnEndCondition,
  type PowerScrewSpec,
  type PowerScrewResult,
  type BeltDriveKind,
  type BeltDriveSpec,
  type BeltDriveResult,
} from './mechanical/power-transmission.js';
export {
  computeFeatureVirtualCondition,
  evaluateTruePositionPattern,
  allocateFastenerPositionTolerance,
  type GdtFeatureKind,
  type GdtMaterialModifier,
  type GdtFeatureSizeSpec,
  type GdtVirtualConditionResult,
  type MeasuredPatternFeature,
  type TruePositionPatternSpec,
  type TruePositionFeatureResult,
  type TruePositionPatternResult,
  type FastenerToleranceAllocationSpec,
  type FastenerToleranceAllocationResult,
} from './mechanical/gdt-evaluator.js';
export {
  POLYMER_SNAP_MATERIALS,
  analyzeCantileverSnapFit,
  analyzeAnnularSnapFit,
  type PolymerSnapMaterialId,
  type PolymerSnapMaterialSpec,
  type CantileverSnapFitSpec,
  type CantileverSnapFitResult,
  type AnnularSnapFitSpec,
  type AnnularSnapFitResult,
} from './mechanical/snap-fit-mechanics.js';
export {
  analyzeHertzianContact,
  analyzeClutchBrakeThermal,
  type HertzianContactGeometryKind,
  type HertzMaterialSpec,
  type HertzianContactSpec,
  type HertzianContactResult,
  type ClutchWearAssumption,
  type ClutchBrakeThermalSpec,
  type ClutchBrakeThermalResult,
} from './mechanical/contact-tribology.js';
export {
  analyzeBellevilleDiscSpring,
  analyzeHelicalTorsionSpring,
  type BellevilleRegimeKind,
  type BellevilleDiscSpringSpec,
  type BellevilleCurvePoint,
  type BellevilleDiscSpringResult,
  type HelicalTorsionSpringSpec,
  type HelicalTorsionSpringResult,
} from './mechanical/specialty-springs.js';
export {
  classifyGrashofFourBar,
  solveFourBarKinematics,
  solveSliderCrankKinematics,
  type GrashofClassKind,
  type GrashofClassificationResult,
  type FourBarLinkageSpec,
  type FourBarPoseResult,
  type FourBarKinematicsResult,
  type SliderCrankSpec,
  type SliderCrankPoseResult,
  type SliderCrankKinematicsResult,
} from './mechanical/linkage-kinematics.js';
export {
  analyzePlanetaryGearStage,
  enumeratePlanetaryToothSolutions,
  type PlanetaryInversionMode,
  type PlanetaryGearStageSpec,
  type PlanetaryGearStageResult,
  type PlanetaryToothSearchOptions,
  type PlanetaryToothCandidate,
} from './mechanical/planetary-gear-train.js';
export {
  DIN_6885_PARALLEL_KEYS,
  lookupDin6885Key,
  analyzeParallelKeyJoint,
  analyzeInvoluteSplineJoint,
  analyzeCrossPinShearJoint,
  type Din6885KeyRow,
  type ParallelKeyJointSpec,
  type ParallelKeyJointResult,
  type InvoluteSplineJointSpec,
  type InvoluteSplineJointResult,
  type CrossPinShearJointSpec,
  type CrossPinShearJointResult,
} from './mechanical/key-spline-joint.js';
export {
  ASME_GASKET_MATERIALS,
  analyzeAsmeBoltedFlange,
  type AsmeGasketMaterialId,
  type AsmeGasketMaterial,
  type AsmeBoltedFlangeSpec,
  type AsmeBoltedFlangeResult,
} from './mechanical/flange-gasket-joint.js';
export {
  analyzeBallScrewAxis,
  type BallScrewEndSupport,
  type BallScrewAxisSpec,
  type BallScrewAxisResult,
} from './mechanical/ball-screw-linear-axis.js';
export {
  ISO_VG_LUBRICANT_OILS,
  evaluateOilDynamicViscosityPaSec,
  analyzeJournalBearingHydrodynamic,
  type IsoVgOilGrade,
  type LubricantOilSpec,
  type JournalBearingHydrodynamicSpec,
  type JournalBearingHydrodynamicResult,
} from './mechanical/journal-bearing-hydrodynamic.js';
export {
  computeAgma6034WormFriction,
  analyzeWormGearDrive,
  type WormWheelBronzeKind,
  type WormGearDriveSpec,
  type WormGearDriveResult,
} from './mechanical/worm-gear-rating.js';
export {
  analyzeRotatingAnnularDisk,
  type RotatingDiskSpec,
  type RotatingDiskRadialSample,
  type RotatingDiskResult,
} from './mechanical/rotating-disk-flywheel.js';
export {
  analyzeWireRopeHoist,
  analyzeHoistDrumCapacity,
  type WireRopeConstruction,
  type CraneDutyGroup,
  type WireRopeHoistInput,
  type WireRopeHoistResult,
  type HoistDrumCapacityInput,
  type HoistDrumCapacityResult,
} from './mechanical/wire-rope-hoist.js';
export {
  analyzeBandBrakeCapstan,
  analyzeInternalDrumBrake,
  type BandBrakeCapstanInput,
  type BandBrakeCapstanResult,
  type InternalDrumBrakeInput,
  type InternalDrumBrakeResult,
} from './mechanical/brake-capstan-mechanics.js';
export {
  analyzeFrictionPlateClutch,
  analyzeCentrifugalClutch,
  type ClutchPressureModel,
  type FrictionPlateClutchInput,
  type FrictionPlateClutchResult,
  type CentrifugalClutchInput,
  type CentrifugalClutchResult,
} from './mechanical/clutch-mechanics.js';
export {
  analyzeHydrostaticThrustBearing,
  type HydrostaticCompensatorType,
  type HydrostaticThrustBearingInput,
  type HydrostaticThrustBearingResult,
} from './mechanical/hydrostatic-bearing.js';
export {
  shoreAToElastomerModuli,
  analyzeBondedElastomerPad,
  analyzeRubberBushingStiffness,
  type ElastomerModuliResult,
  type ElastomerPadGeometry,
  type BondedElastomerPadInput,
  type BondedElastomerPadResult,
  type RubberBushingInput,
  type RubberBushingResult,
} from './mechanical/elastomer-mount-stiffness.js';
export {
  analyzeCycloidalDrive,
  type CycloidalDriveInput,
  type CycloidalDriveResult,
} from './mechanical/cycloidal-drive.js';
export {
  analyzeHarmonicStrainWaveGear,
  type HarmonicGearInput,
  type HarmonicGearResult,
} from './mechanical/harmonic-strain-wave-gear.js';
export {
  analyzeMagneticCoupling,
  type ContainmentShroudMaterial,
  type MagneticCouplingInput,
  type MagneticCouplingResult,
} from './mechanical/magnetic-coupling.js';
export {
  analyzeMechanicalFaceSeal,
  type MechanicalFaceSealInput,
  type MechanicalFaceSealResult,
} from './mechanical/mechanical-face-seal.js';
export {
  analyzePowerScrewDrive,
  analyzeExternalGenevaWheel,
  type PowerScrewThreadForm,
  type PowerScrewDriveInput,
  type PowerScrewDriveResult,
  type ExternalGenevaWheelInput,
  type ExternalGenevaWheelResult,
} from './mechanical/power-screw-geneva.js';
export {
  iso281ReliabilityFactor,
  evaluatePairedTaperedRollerBearings,
  type TaperedBearingArrangement,
  type TaperedBearingSpec,
  type PairedTaperedBearingInput,
  type SingleTaperedBearingResult,
  type PairedTaperedBearingResult,
} from './mechanical/tapered-roller-bearing.js';
export {
  evaluateCardanJoint,
  evaluateDoubleCardanDriveline,
  type CardanJointInput,
  type CardanJointResult,
  type DoubleCardanDrivelineInput,
  type DoubleCardanDrivelineResult,
} from './mechanical/universal-joint-cardan.js';
export {
  analyzeAdhesiveLapJoint,
  type AdhesiveLapJointKind,
  type AdherendSpec,
  type AdhesiveLayerSpec,
  type AdhesiveLapJointInput,
  type AdhesiveStressStation,
  type AdhesiveLapJointResult,
} from './mechanical/adhesive-bonded-joint.js';
export {
  buildDhTransform4x4,
  analyzeRobotManipulator,
  type RobotJointKind,
  type DhJointParam,
  type RobotManipulatorInput,
  type RobotManipulatorResult,
} from './mechanical/industrial-robot-manipulator.js';
export {
  computeAmbLinearizedStiffness,
  analyzeActiveMagneticBearing,
  type ActiveMagneticBearingInput,
  type ActiveMagneticBearingResult,
} from './mechanical/magnetic-bearing-active-amb.js';
export {
  solveMultiDofRigidContact,
  simulateSeesawDieMultiDof,
  type MultiDofPunchDriveMode,
  type MultiDofPunchSpec,
  type MultiDofRockerSpec,
  type MultiDofDieSpec,
  type MultiDofRigidContactInput,
  type MultiDofBodyPoseState,
  type MultiDofMotionFrame,
  type MultiDofContactInterval,
  type MultiDofDynamicsEventKind,
  type MultiDofDynamicsEvent,
  type MultiDofRigidContactResult,
  type SeesawDieMultiDofOptions,
} from './mechanical/multi-dof-contact.js';
