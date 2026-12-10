// Curated @barocss/cad-cae/manufacturing barrel (#2781).

// Consolidated CAD/CAE Bundle: manufacturing
export {
  LCA_MATERIALS,
  LCA_GRID_INTENSITY,
  LCA_TRANSPORT_FACTORS,
  extractBrepManufacturingProfile,
  analyzeBrepSustainabilityLca,
  compareEcoDesignAlternatives,
  type LcaMaterialId,
  type LcaManufacturingRegion,
  type LcaTransportMode,
  type LcaMaterialProfile,
  type LcaGridProfile,
  type LcaTransportProfile,
  type BrepManufacturingProfile,
  type LcaTransportLeg,
  type LcaUsePhaseSpec,
  type LcaEndOfLifeSpec,
  type BrepSustainabilityLcaOptions,
  type LcaImpactVector,
  type BrepSustainabilityLcaResult,
  type EcoDesignAlternative,
  type EcoDesignAlternativeSummary,
  type EcoDesignComparisonReport,
} from './manufacturing/sustainability-lca.js';
export {
  MACHINING_WORKPIECE_MATERIALS,
  analyzeMillingCuttingPhysics,
  computeChatterStabilityLobes,
  type MachiningMaterialId,
  type MachiningWorkpieceMaterialSpec,
  type MillingCuttingPhysicsSpec,
  type MillingCuttingPhysicsResult,
  type ChatterStabilityLobeSpec,
  type ChatterStabilityPoint,
  type ChatterStabilityLobeResult,
} from './manufacturing/machining-physics.js';
export {
  SHEET_FORMING_MATERIALS,
  analyzeSheetBendSpringback,
  analyzeDeepDrawingCup,
  type SheetFormingMaterialId,
  type SheetFormingMaterial,
  type SheetBendSpringbackSpec,
  type SheetBendSpringbackResult,
  type DeepDrawingCupSpec,
  type DeepDrawStage,
  type DeepDrawingCupResult,
} from './manufacturing/sheet-metal-forming.js';
export {
  LPBF_METAL_ALLOYS,
  analyzeLpbfProcessWindow,
  analyzeMeshOverhangAndSupports,
  rankBuildOrientations,
  type LpbfMetalAlloyId,
  type LpbfMetalAlloySpec,
  type LpbfProcessWindowSpec,
  type LpbfProcessWindowResult,
  type BuildVec3,
  type MeshOverhangOptions,
  type MeshOverhangResult,
  type RankedBuildOrientation,
} from './manufacturing/additive-lpbf-dfam.js';
export {
  TURNING_WORKPIECE_MATERIALS,
  analyzeTurningOperation,
  type TurningWorkpieceMaterialId,
  type TurningWorkpieceMaterial,
  type TurningEconomicsParameters,
  type TurningOperationSpec,
  type TurningOperationResult,
} from './manufacturing/turning-economics.js';
export {
  analyzeCastingSolidificationAndRiser,
  analyzeCastingGatingFill,
  type CastingAlloyPreset,
  type RiserConfiguration,
  type GatingMode,
  type CastingSolidificationRiserInput,
  type CastingSolidificationRiserResult,
  type CastingGatingFillInput,
  type CastingGatingFillResult,
} from './manufacturing/casting-solidification.js';
export {
  analyzeUltrasonicHorn,
  type UltrasonicHornProfile,
  type UltrasonicHornAlloy,
  type UltrasonicHornInput,
  type UltrasonicHornResult,
} from './manufacturing/ultrasonic-horn.js';
export {
  evaluateWireEdmPass,
  evaluateDieSinkerEdm,
  type EdmWorkpieceMaterial,
  type WireEdmPassInput,
  type WireEdmPassResult,
  type DieSinkerEdmInput,
  type DieSinkerEdmResult,
} from './manufacturing/edm-wire-die-sinking.js';
export {
  NDT_ACOUSTIC_MATERIALS,
  evaluateUltrasonicNdtProbe,
  type NdtAcousticMaterial,
  type NdtMaterialSpec,
  type UltrasonicNdtInput,
  type FlawLocationResult,
  type UltrasonicNdtResult,
} from './manufacturing/ultrasonic-ndt-inspection.js';
export {
  evaluateLaserCuttingOptics,
  type LaserCuttingMaterial,
  type LaserCuttingOpticsInput,
  type LaserCuttingOpticsResult,
} from './manufacturing/laser-cutting-optics.js';
export {
  computeTemperatureShiftedK,
  analyzePolymerExtrusionDie,
  type ExtrusionDieGeometry,
  type PolymerMeltMaterialSpec,
  type ExtrusionDieInput,
  type ExtrusionDieResult,
} from './manufacturing/extrusion-polymer-rheology.js';
export {
  computeInductionSkinDepthMM,
  analyzeInductionHeating,
  type InductionWorkpieceMaterial,
  type InductionHeatingInput,
  type InductionHeatingResult,
} from './manufacturing/induction-heating-coil.js';
export {
  analyzeSteelHardenabilityGrossmann,
  type SteelHardenabilityGrossmannInput,
  type SteelHardenabilityGrossmannResult,
} from './manufacturing/metallurgy-hardenability-grossmann.js';
export {
  computeWlfShiftFactor,
  analyzePolymerViscoelasticWlf,
  type PolymerViscoelasticWlfInput,
  type PolymerViscoelasticWlfResult,
} from './manufacturing/materials-polymer-viscoelastic-wlf.js';
export {
  analyzeWireDrawingSachs,
  type WireDrawingSachsInput,
  type WireDrawingSachsResult,
} from './manufacturing/manufacturing-wire-drawing-sachs.js';
