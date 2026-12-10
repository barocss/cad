import {
  analyzeAsmeBoltedFlange,
  analyzeBondedElastomerPad,
  analyzeHydrostaticThrustBearing,
  type AsmeBoltedFlangeResult,
  type AsmeBoltedFlangeSpec,
  type AsmeGasketMaterialId,
  type BondedElastomerPadInput,
  type BondedElastomerPadResult,
  type HydrostaticCompensatorType,
  type HydrostaticThrustBearingInput,
  type HydrostaticThrustBearingResult,
} from '@barocss/cad-cae/mechanical';
import {
  analyzeGasSpringCurve,
  analyzeIso6358PneumaticFlow,
  type GasSpringInput,
  type GasSpringResult,
  type Iso6358FlowInput,
  type Iso6358FlowResult,
} from '@barocss/cad-cae/multiphysics';

// ---------------------------------------------------------------------------
// Gent-Lindley Bonded Elastomer Vibration Mount
// ---------------------------------------------------------------------------

export type ElastomerPresetId =
  | 'compressor-circular-mount'
  | 'bridge-laminated-pad'
  | 'annular-motor-isolator';

export interface ElastomerPreset {
  readonly id: ElastomerPresetId;
  readonly label: string;
  readonly input: BondedElastomerPadInput;
}

export const ELASTOMER_PRESETS: readonly ElastomerPreset[] = [
  {
    id: 'compressor-circular-mount',
    label: 'Chiller Compressor Mount (Ø80×24 mm, 55A)',
    input: {
      geometry: { shape: 'circular', diameterMm: 80 },
      layerThicknessMm: 24,
      layerCount: 1,
      shoreA: 55,
      staticAxialLoadN: 2400,
      staticShearLoadN: 450,
    },
  },
  {
    id: 'bridge-laminated-pad',
    label: 'Steel-Shimmed Laminated Pad (3×10 mm, 60A)',
    input: {
      geometry: { shape: 'rectangular', lengthMm: 140, widthMm: 100 },
      layerThicknessMm: 10,
      layerCount: 3,
      shoreA: 60,
      staticAxialLoadN: 18_000,
      staticShearLoadN: 2_000,
    },
  },
  {
    id: 'annular-motor-isolator',
    label: 'Annular Servo Isolator Ring (Ø64/24, 50A)',
    input: {
      geometry: { shape: 'annular', outerDiameterMm: 64, innerDiameterMm: 24 },
      layerThicknessMm: 16,
      layerCount: 1,
      shoreA: 50,
      staticAxialLoadN: 900,
      staticShearLoadN: 200,
    },
  },
];

export function getElastomerPreset(id: ElastomerPresetId): ElastomerPreset {
  return ELASTOMER_PRESETS.find(p => p.id === id) ?? ELASTOMER_PRESETS[0];
}

export function evaluateElastomerPanel(
  input: BondedElastomerPadInput,
): BondedElastomerPadResult {
  return analyzeBondedElastomerPad(input);
}

// ---------------------------------------------------------------------------
// ASME BPVC Sec. VIII Div. 1 App. 2 Bolted Flange & Gasket Joint
// ---------------------------------------------------------------------------

export type FlangeGasketPresetId =
  | 'dn150-spiral-graphite'
  | 'dn100-ptfe-chemical'
  | 'dn200-rtj-high-p';

export interface FlangeGasketPreset {
  readonly id: FlangeGasketPresetId;
  readonly label: string;
  readonly spec: AsmeBoltedFlangeSpec;
}

export const ASME_GASKET_OPTIONS: readonly {
  readonly value: AsmeGasketMaterialId;
  readonly label: string;
}[] = [
  { value: 'spiral-wound-graphite', label: 'Spiral-Wound Graphite (m=3.0, y=69)' },
  { value: 'compressed-fiber', label: 'Compressed Fiber (m=2.75, y=25.5)' },
  { value: 'ptfe-solid', label: 'Solid PTFE Flat (m=2.0, y=11)' },
  { value: 'epdm-elastomer', label: 'EPDM 75A Elastomer (m=1.0, y=1.4)' },
  { value: 'ring-joint-metallic', label: 'Metallic RTJ (m=5.5, y=124)' },
];

export const FLANGE_GASKET_PRESETS: readonly FlangeGasketPreset[] = [
  {
    id: 'dn150-spiral-graphite',
    label: 'DN150 Class 300 Spiral-Wound Steam Flange',
    spec: {
      gasket: 'spiral-wound-graphite',
      gasketInnerDiameterMM: 182.6,
      gasketOuterDiameterMM: 215.9,
      boltCircleDiameterMM: 269.9,
      boltCount: 12,
      boltNominalDiameterMM: 20,
      designPressureMPa: 4.0,
      boltAllowableAmbientMPa: 172,
      boltAllowableOperatingMPa: 165,
    },
  },
  {
    id: 'dn100-ptfe-chemical',
    label: 'DN100 Class 150 PTFE Chemical Flange',
    spec: {
      gasket: 'ptfe-solid',
      gasketInnerDiameterMM: 114.3,
      gasketOuterDiameterMM: 157.2,
      boltCircleDiameterMM: 190.5,
      boltCount: 8,
      boltNominalDiameterMM: 16,
      designPressureMPa: 1.6,
      boltAllowableAmbientMPa: 172,
    },
  },
  {
    id: 'dn200-rtj-high-p',
    label: 'DN200 Class 600 Metallic RTJ Vessel Flange',
    spec: {
      gasket: 'ring-joint-metallic',
      gasketInnerDiameterMM: 263,
      gasketOuterDiameterMM: 275,
      boltCircleDiameterMM: 349.2,
      boltCount: 12,
      boltNominalDiameterMM: 33,
      designPressureMPa: 9.0,
      boltAllowableAmbientMPa: 172,
      boltAllowableOperatingMPa: 160,
    },
  },
];

export function getFlangeGasketPreset(id: FlangeGasketPresetId): FlangeGasketPreset {
  return FLANGE_GASKET_PRESETS.find(p => p.id === id) ?? FLANGE_GASKET_PRESETS[0];
}

export function evaluateFlangeGasketPanel(spec: AsmeBoltedFlangeSpec): AsmeBoltedFlangeResult {
  return analyzeAsmeBoltedFlange(spec);
}

// ---------------------------------------------------------------------------
// Hydrostatic Externally Pressurized Thrust Pad Bearing
// ---------------------------------------------------------------------------

export type HydrostaticPresetId =
  | 'vtl-rotary-table-capillary'
  | 'precision-grinder-orifice'
  | 'telescope-mount-constflow';

export interface HydrostaticPreset {
  readonly id: HydrostaticPresetId;
  readonly label: string;
  readonly input: HydrostaticThrustBearingInput;
}

export const HYDROSTATIC_COMP_OPTIONS: readonly {
  readonly value: HydrostaticCompensatorType;
  readonly label: string;
}[] = [
  { value: 'capillary', label: 'Capillary Tube (β=0.50)' },
  { value: 'orifice', label: 'Orifice Restrictor (β=0.67)' },
  { value: 'constant-flow', label: 'Constant-Flow Pump' },
];

export const HYDROSTATIC_PRESETS: readonly HydrostaticPreset[] = [
  {
    id: 'vtl-rotary-table-capillary',
    label: 'VTL Heavy Rotary Table Pad (Capillary)',
    input: {
      outerRadiusM: 0.12,
      recessRadiusM: 0.065,
      filmThicknessM: 45e-6,
      supplyPressurePa: 4.0e6,
      viscosityPaS: 0.032,
      speedRpm: 120,
      compensator: 'capillary',
    },
  },
  {
    id: 'precision-grinder-orifice',
    label: 'High-Stiffness Grinder Spindle Pad (Orifice)',
    input: {
      outerRadiusM: 0.06,
      recessRadiusM: 0.035,
      filmThicknessM: 25e-6,
      supplyPressurePa: 6.0e6,
      viscosityPaS: 0.015,
      speedRpm: 1200,
      compensator: 'orifice',
    },
  },
  {
    id: 'telescope-mount-constflow',
    label: 'Zero-Stiction Telescope Azimuth Pad',
    input: {
      outerRadiusM: 0.18,
      recessRadiusM: 0.11,
      filmThicknessM: 60e-6,
      supplyPressurePa: 3.0e6,
      viscosityPaS: 0.045,
      speedRpm: 1,
      compensator: 'constant-flow',
    },
  },
];

export function getHydrostaticPreset(id: HydrostaticPresetId): HydrostaticPreset {
  return HYDROSTATIC_PRESETS.find(p => p.id === id) ?? HYDROSTATIC_PRESETS[0];
}

export function evaluateHydrostaticPanel(
  input: HydrostaticThrustBearingInput,
): HydrostaticThrustBearingResult {
  return analyzeHydrostaticThrustBearing(input);
}

// ---------------------------------------------------------------------------
// Nitrogen Gas-Spring Force Curve & ISO 6358 Pneumatic Choked Flow
// ---------------------------------------------------------------------------

export type GasSpringPresetId =
  | 'hatch-lift-400n'
  | 'die-cushion-nitrogen'
  | 'enclosure-lid-compact';

export interface GasSpringPreset {
  readonly id: GasSpringPresetId;
  readonly label: string;
  readonly gasSpring: GasSpringInput;
  readonly valve: Iso6358FlowInput;
}

export const GAS_SPRING_PRESETS: readonly GasSpringPreset[] = [
  {
    id: 'hatch-lift-400n',
    label: 'Machine Hatch Lift Strut (Ø10 Rod, 200 mm)',
    gasSpring: {
      rodDiameterMm: 10,
      strokeMm: 200,
      deadGasVolumeCm3: 55,
      chargePressureBarAbs: 55,
      operatingTempC: 20,
      polytropicIndex: 1.05,
      sealFrictionN: 18,
      sampleIntervals: 12,
    },
    valve: {
      upstreamPressurePa: 600_000,
      downstreamPressurePa: 101_325,
      sonicConductanceM3sPa: 2.5e-8,
      criticalPressureRatio: 0.38,
    },
  },
  {
    id: 'die-cushion-nitrogen',
    label: 'Stamping Die N₂ Cylinder (Ø25 Rod, 80 mm)',
    gasSpring: {
      rodDiameterMm: 25,
      strokeMm: 80,
      deadGasVolumeCm3: 110,
      chargePressureBarAbs: 120,
      operatingTempC: 45,
      polytropicIndex: 1.32,
      sealFrictionN: 65,
      sampleIntervals: 12,
    },
    valve: {
      upstreamPressurePa: 800_000,
      downstreamPressurePa: 550_000,
      sonicConductanceM3sPa: 6.0e-8,
      criticalPressureRatio: 0.42,
    },
  },
  {
    id: 'enclosure-lid-compact',
    label: 'Compact Hood Damper Strut (Ø8 Rod, 120 mm)',
    gasSpring: {
      rodDiameterMm: 8,
      strokeMm: 120,
      deadGasVolumeCm3: 28,
      chargePressureBarAbs: 42,
      operatingTempC: 20,
      polytropicIndex: 1.0,
      sealFrictionN: 12,
      sampleIntervals: 12,
    },
    valve: {
      upstreamPressurePa: 500_000,
      downstreamPressurePa: 101_325,
      sonicConductanceM3sPa: 1.2e-8,
      criticalPressureRatio: 0.35,
    },
  },
];

export function getGasSpringPreset(id: GasSpringPresetId): GasSpringPreset {
  return GAS_SPRING_PRESETS.find(p => p.id === id) ?? GAS_SPRING_PRESETS[0];
}

export interface GasSpringPneumaticEvaluation {
  readonly gasSpring: GasSpringResult;
  readonly valve: Iso6358FlowResult;
}

export function evaluateGasSpringPanel(
  gasSpring: GasSpringInput,
  valve: Iso6358FlowInput,
): GasSpringPneumaticEvaluation {
  return {
    gasSpring: analyzeGasSpringCurve(gasSpring),
    valve: analyzeIso6358PneumaticFlow(valve),
  };
}
