// Curated @barocss/cad-cae/multiphysics barrel (#2782).

// Consolidated CAD/CAE Bundle: multiphysics
export {
  HEATSINK_MATERIALS,
  solveThermalResistanceNetwork,
  analyzeHeatSinkFinArray,
  optimizeHeatSinkFinCount,
  type ThermalNetworkNodeSpec,
  type ThermalNetworkBranchSpec,
  type ThermalNetworkSpec,
  type ThermalNetworkNodeResult,
  type ThermalNetworkBranchResult,
  type ThermalNetworkResult,
  type HeatSinkMaterialId,
  type HeatSinkMaterialSpec,
  type HeatSinkFinArraySpec,
  type HeatSinkFinArrayResult,
  type HeatSinkFinOptimizationResult,
} from './multiphysics/thermal-heatsink.js';
export {
  INDUSTRIAL_GASES,
  sizeControlValveLiquid,
  sizeControlValveGas,
  analyzeHydraulicCylinder,
  type IndustrialGasId,
  type IndustrialGasSpec,
  type LiquidValveSizingSpec,
  type LiquidValveSizingResult,
  type GasValveSizingSpec,
  type GasValveSizingResult,
  type CylinderMountingStyle,
  type HydraulicCylinderSpec,
  type HydraulicCylinderResult,
} from './multiphysics/fluid-actuators.js';
export {
  analyzeHeatExchangerLmtd,
  analyzeHeatExchangerNtu,
  type HeatExchangerArrangement,
  type HeatExchangerLmtdSpec,
  type HeatExchangerLmtdResult,
  type HeatExchangerNtuSpec,
  type HeatExchangerNtuResult,
} from './multiphysics/heat-exchanger-ntu.js';
export {
  analyzeDuctBranchPressureLoss,
  solveFanSystemOperatingPoint,
  applyFanAffinityLaws,
  type DuctSectionSpec,
  type DuctBranchPressureSpec,
  type DuctBranchPressureResult,
  type FanCurvePoint,
  type FanSystemOperatingSpec,
  type FanSystemOperatingResult,
  type FanAffinitySpec,
  type FanAffinityResult,
} from './multiphysics/hvac-fan-system.js';
export {
  generateNaca4Airfoil,
  analyzeFiniteWingAero,
  type AeroPoint2D,
  type Naca4AirfoilSpec,
  type Naca4AirfoilResult,
  type FiniteWingAeroSpec,
  type FiniteWingAeroResult,
} from './multiphysics/aero-airfoil-drag.js';
export {
  PIPE_ALLOY_MATERIALS,
  analyzeThermalPipeExpansion,
  type PipeAlloyId,
  type PipeAlloyMaterial,
  type ThermalPipeExpansionSpec,
  type ThermalPipeExpansionResult,
} from './multiphysics/pipe-thermal-expansion.js';
export {
  analyzePcbTraceAmpacity,
  analyzeBusbarAmpacity,
  type PcbTraceAmpacitySpec,
  type PcbTraceAmpacityResult,
  type BusbarConductorId,
  type BusbarAmpacitySpec,
  type BusbarAmpacityResult,
} from './multiphysics/pcb-busbar-ampacity.js';
export {
  analyzeCentrifugalPumpSystem,
  scalePumpAffinity,
  solvePumpOperatingPoint,
  type PumpImpellerClass,
  type PumpPipeBranchInput,
  type CentrifugalPumpSystemInput,
  type PumpPipeBranchLoss,
  type CentrifugalPumpSystemResult,
  type PumpAffinityInput,
  type PumpAffinityResult,
  type PumpOperatingPointInput,
  type PumpOperatingPointResult,
} from './multiphysics/centrifugal-pump-npsh.js';
export {
  analyzeBatteryPackThermal,
  type BatteryCellChemistry,
  type BatteryPackThermalInput,
  type BatteryPackThermalResult,
} from './multiphysics/battery-pack-thermal.js';
export {
  analyzeSolenoidActuator,
  analyzeVoiceCoilActuator,
  type SolenoidActuatorInput,
  type SolenoidActuatorResult,
  type VoiceCoilActuatorInput,
  type VoiceCoilActuatorResult,
} from './multiphysics/electromagnetic-actuator.js';
export {
  analyzeHelmholtzResonator,
  analyzeQuarterWaveStub,
  analyzeExpansionChamberMuffler,
  type NeckEndCondition,
  type FrequencyTlPoint,
  type HelmholtzResonatorInput,
  type HelmholtzResonatorResult,
  type QuarterWaveStubInput,
  type QuarterWaveStubResult,
  type ExpansionChamberInput,
  type ExpansionChamberResult,
} from './multiphysics/acoustic-muffler.js';
export {
  analyzeIso6358PneumaticFlow,
  analyzePneumaticTankBlowdown,
  analyzeGasSpringCurve,
  type PneumaticFlowRegime,
  type Iso6358FlowInput,
  type Iso6358FlowResult,
  type PneumaticTankBlowdownInput,
  type PneumaticTankBlowdownResult,
  type GasSpringInput,
  type GasSpringStrokePoint,
  type GasSpringResult,
} from './multiphysics/pneumatic-gas-spring.js';
export {
  analyzeHydraulicAccumulator,
  analyzeWaterHammerSurge,
  type HydraulicAccumulatorInput,
  type HydraulicAccumulatorResult,
  type WaterHammerRegime,
  type WaterHammerSurgeInput,
  type WaterHammerSurgeResult,
} from './multiphysics/hydraulic-accumulator-surge.js';
export {
  saturationVaporPressurePa,
  analyzeMoistAirState,
  mixMoistAirStreams,
  analyzeCoolingCoilPsychrometrics,
  type MoistAirStateInput,
  type MoistAirStateResult,
  type MoistAirMixStream,
  type MoistAirMixResult,
  type CoolingCoilPsychrometricsInput,
  type CoolingCoilPsychrometricsResult,
} from './multiphysics/psychrometrics-moist-air.js';
export {
  viewFactorParallelRectangles,
  viewFactorPerpendicularRectangles,
  viewFactorCoaxialDisks,
  solveGrayEnclosureRadiosity,
  type GrayEnclosureSurfaceInput,
  type GrayEnclosureSurfaceResult,
  type GrayEnclosureRadiosityResult,
} from './multiphysics/radiation-view-factors.js';
export {
  analyzeVacuumTubeConductance,
  analyzeVacuumChamberPumpdown,
  type VacuumFlowRegime,
  type VacuumTubeConductanceInput,
  type VacuumTubeConductanceResult,
  type VacuumChamberPumpdownInput,
  type VacuumChamberPumpdownResult,
} from './multiphysics/vacuum-conductance.js';
export {
  extractTecParameters,
  evaluateTecOperatingPoint,
  solveCoupledTecHeatsink,
  type TecDatasheetSpec,
  type TecModuleParameters,
  type TecOperatingInput,
  type TecOperatingResult,
  type CoupledTecHeatsinkInput,
  type CoupledTecHeatsinkResult,
} from './multiphysics/thermoelectric-peltier.js';
export {
  getHeatPipeFluidProperties,
  evaluateHeatPipeThermal,
  type HeatPipeFluid,
  type HeatPipeWickType,
  type HeatPipeLimitName,
  type HeatPipeFluidProperties,
  type HeatPipeInput,
  type HeatPipeAnalysisResult,
} from './multiphysics/heat-pipe-thermal.js';
export {
  evaluateInductionMotorSteinmetz,
  type InductionMotorInput,
  type InductionMotorResult,
} from './multiphysics/induction-motor-steinmetz.js';
export {
  API_526_ORIFICES,
  selectApi526Orifice,
  sizeGasReliefValveApi520,
  sizeLiquidReliefValveApi520,
  type Api526OrificeLetter,
  type Api526OrificeEntry,
  type GasPrvApi520Input,
  type GasPrvApi520Result,
  type LiquidPrvApi520Input,
  type LiquidPrvApi520Result,
} from './multiphysics/pressure-relief-valve-api520.js';
export {
  evaluateMicrostripLine,
  evaluateStripline,
  type MicrostripLineInput,
  type StriplineInput,
  type TransmissionLineResult,
} from './multiphysics/rf-microstrip-transmission.js';
export {
  SHIELD_METAL_PRESETS,
  analyzeSolidEmiShield,
  computeSlotApertureSeDB,
  computeWaveguideVentSeDB,
  analyzeEnclosureShielding,
  type EmiFieldMode,
  type ShieldMetalPresetId,
  type ShieldMaterialSpec,
  type SolidShieldInput,
  type SolidShieldResult,
  type ApertureSlotSpec,
  type WaveguideVentSpec,
  type EnclosureShieldingInput,
  type EnclosureShieldingResult,
} from './multiphysics/electromagnetic-shielding-se.js';
export {
  evaluateThinFilmStack,
  buildBraggMirrorStack,
  sweepThinFilmSpectrum,
  type OpticalPolarization,
  type ThinFilmLayerSpec,
  type ThinFilmStackInput,
  type ThinFilmPointResult,
  type ThinFilmSpectrumResult,
} from './multiphysics/optical-thin-film-tmm.js';
export {
  analyzePlateHeatExchanger,
  type ChevronAngleDeg,
  type PheFluidStreamSpec,
  type PlateHeatExchangerInput,
  type PheSideHydraulics,
  type PlateHeatExchangerResult,
} from './multiphysics/plate-frame-heat-exchanger.js';
export {
  computeSystemAbcdMatrix,
  analyzeOpticalLensAbcd,
  type OpticalSurfaceInput,
  type OpticalLensAbcdInput,
  type AbcdMatrix2x2,
  type OpticalLensAbcdResult,
} from './multiphysics/optical-lens-paraxial-abcd.js';
export {
  computePiezoStackProperties,
  analyzePiezoelectricStackActuator,
  type PiezoStackInput,
  type PiezoStackResult,
} from './multiphysics/piezoelectric-actuator-stack.js';
export {
  computeReaderHarrisGallagherC,
  analyzeOrificePlateIso5167,
  type OrificeTappingType,
  type OrificeFluidPhase,
  type OrificePlateIso5167Input,
  type OrificePlateIso5167Result,
} from './multiphysics/fluid-orifice-plate-iso5167.js';
export {
  analyzeMosfetSwitchingThermal,
  type MosfetSwitchingThermalInput,
  type MosfetSwitchingThermalResult,
} from './multiphysics/semiconductor-mosfet-switching-loss.js';
export {
  analyzeBusbarShortCircuitIec60865,
  type BusbarMaterial,
  type BusbarSectionType,
  type BusbarSupportType,
  type BusbarShortCircuitIecInput,
  type BusbarShortCircuitIecResult,
} from './multiphysics/electrical-busbar-short-circuit-iec60865.js';
export {
  evaluateThetaBetaM,
  computePrandtlMeyerAngleDeg,
  solvePrandtlMeyerExpansion,
  analyzeSupersonicObliqueShock,
  type ObliqueShockInput,
  type ObliqueShockResult,
  type PrandtlMeyerExpansionResult,
} from './multiphysics/aerospace-supersonic-oblique-shock.js';
