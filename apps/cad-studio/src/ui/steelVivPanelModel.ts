import {
  analyzeAiscBoltBearing,
  analyzeAiscFilletWeld,
  analyzeAluminumColumnAdm,
  analyzeBoltedPryingAisc,
  analyzeVortexSheddingViv,
  type AiscBoltBearingInput,
  type AiscBoltBearingResult,
  type AiscFilletWeldInput,
  type AiscFilletWeldResult,
  type AluminumColumnAdmInput,
  type AluminumColumnAdmResult,
  type AluminumStructuralAlloy,
  type AluminumWeldCondition,
  type BoltedPryingAiscInput,
  type BoltedPryingAiscResult,
  type VortexSheddingVivInput,
  type VortexSheddingVivResult,
} from '@barocss/cad-cae/structural';

// ---------------------------------------------------------------------------
// AISC 360-22 Bolted Shear Bearing & Directional Fillet Weld
// ---------------------------------------------------------------------------

export type AiscConnPresetId = 'shear-tab-a572' | 'brace-gusset-heavy' | 'transverse-fillet-bracket';

export interface AiscConnPreset {
  readonly id: AiscConnPresetId;
  readonly label: string;
  readonly bearing: AiscBoltBearingInput;
  readonly weld: AiscFilletWeldInput;
}

export const AISC_CONN_PRESETS: readonly AiscConnPreset[] = [
  {
    id: 'shear-tab-a572',
    label: 'A572-50 Beam Shear Tab (4×M20 + 8 mm Weld)',
    bearing: {
      boltDiameterMm: 20,
      plateThicknessMm: 10,
      plateFuMpa: 450,
      edgeDistanceMm: 35,
      boltSpacingMm: 75,
      edgeBoltCount: 1,
      interiorBoltCount: 3,
      factoredDemandKn: 280,
    },
    weld: {
      weldLegMm: 8,
      weldLengthMm: 460,
      electrodeFexxMpa: 480,
      loadAngleDeg: 0,
      factoredDemandKn: 280,
    },
  },
  {
    id: 'brace-gusset-heavy',
    label: 'Heavy Diagonal Brace Gusset (6×M24 + 12 mm)',
    bearing: {
      boltDiameterMm: 24,
      plateThicknessMm: 16,
      plateFuMpa: 450,
      edgeDistanceMm: 45,
      boltSpacingMm: 80,
      edgeBoltCount: 2,
      interiorBoltCount: 4,
      factoredDemandKn: 820,
    },
    weld: {
      weldLegMm: 12,
      weldLengthMm: 700,
      electrodeFexxMpa: 480,
      loadAngleDeg: 45,
      factoredDemandKn: 820,
    },
  },
  {
    id: 'transverse-fillet-bracket',
    label: 'Transverse 90° Fillet Crane Bracket (A36)',
    bearing: {
      boltDiameterMm: 16,
      plateThicknessMm: 12,
      plateFuMpa: 400,
      edgeDistanceMm: 30,
      boltSpacingMm: 60,
      edgeBoltCount: 2,
      interiorBoltCount: 2,
      factoredDemandKn: 240,
    },
    weld: {
      weldLegMm: 8,
      weldLengthMm: 280,
      electrodeFexxMpa: 480,
      loadAngleDeg: 90,
      factoredDemandKn: 240,
    },
  },
];

export function getAiscConnPreset(id: AiscConnPresetId): AiscConnPreset {
  return AISC_CONN_PRESETS.find(p => p.id === id) ?? AISC_CONN_PRESETS[0];
}

export interface AiscConnEvaluation {
  readonly bearing: AiscBoltBearingResult;
  readonly weld: AiscFilletWeldResult;
}

export function evaluateAiscConnPanel(
  bearing: AiscBoltBearingInput,
  weld: AiscFilletWeldInput,
): AiscConnEvaluation {
  return {
    bearing: analyzeAiscBoltBearing(bearing),
    weld: analyzeAiscFilletWeld(weld),
  };
}

// ---------------------------------------------------------------------------
// AISC Manual Part 9 Thornton Bolted T-Stub Prying Action
// ---------------------------------------------------------------------------

export type PryingPresetId = 'wt-hanger-m24' | 'stiff-flange-no-prying' | 'thin-flange-hinge';

export interface PryingPreset {
  readonly id: PryingPresetId;
  readonly label: string;
  readonly input: BoltedPryingAiscInput;
}

export const PRYING_PRESETS: readonly PryingPreset[] = [
  {
    id: 'wt-hanger-m24',
    label: 'WT205 Hanger T-Stub (M24 10.9, tf=22 mm)',
    input: {
      factoredTensionPerBoltKn: 145,
      boltDesignTensionCapacityKn: 220,
      flangeThicknessMm: 22,
      flangeTensileStrengthFuMpa: 450,
      tributaryLengthPerBoltMm: 95,
      boltDiameterMm: 24,
      boltToStemDistanceBMm: 44,
      boltToEdgeDistanceAMm: 42,
    },
  },
  {
    id: 'stiff-flange-no-prying',
    label: 'Thick End-Plate Moment Stub (tf=34 mm)',
    input: {
      factoredTensionPerBoltKn: 180,
      boltDesignTensionCapacityKn: 220,
      flangeThicknessMm: 34,
      flangeTensileStrengthFuMpa: 450,
      tributaryLengthPerBoltMm: 95,
      boltDiameterMm: 24,
      boltToStemDistanceBMm: 42,
      boltToEdgeDistanceAMm: 40,
    },
  },
  {
    id: 'thin-flange-hinge',
    label: 'Light Angle Tension Clip (tf=14 mm)',
    input: {
      factoredTensionPerBoltKn: 55,
      boltDesignTensionCapacityKn: 165,
      flangeThicknessMm: 14,
      flangeTensileStrengthFuMpa: 400,
      tributaryLengthPerBoltMm: 85,
      boltDiameterMm: 20,
      boltToStemDistanceBMm: 42,
      boltToEdgeDistanceAMm: 38,
    },
  },
];

export function getPryingPreset(id: PryingPresetId): PryingPreset {
  return PRYING_PRESETS.find(p => p.id === id) ?? PRYING_PRESETS[0];
}

export function evaluatePryingPanel(input: BoltedPryingAiscInput): BoltedPryingAiscResult {
  return analyzeBoltedPryingAisc(input);
}

// ---------------------------------------------------------------------------
// Aluminum Association ADM Structural Column & Weld HAZ
// ---------------------------------------------------------------------------

export type AlColumnPresetId = '6061-extrusion-unwelded' | '6061-welded-haz' | '5083-marine-strut';

export interface AlColumnPreset {
  readonly id: AlColumnPresetId;
  readonly label: string;
  readonly input: AluminumColumnAdmInput;
}

export const AL_ALLOY_OPTIONS: readonly {
  readonly value: AluminumStructuralAlloy;
  readonly label: string;
}[] = [
  { value: '6061-T6', label: '6061-T6 (Fcy 240 / HAZ 105 MPa)' },
  { value: '5083-H116', label: '5083-H116 Marine (215 / HAZ 165)' },
  { value: '6063-T6', label: '6063-T6 Arch (170 / HAZ 55 MPa)' },
];

export const AL_WELD_OPTIONS: readonly {
  readonly value: AluminumWeldCondition;
  readonly label: string;
}[] = [
  { value: 'unwelded', label: 'Unwelded (Full Temper)' },
  { value: 'welded_ends_only', label: 'Welded Ends Only' },
  { value: 'welded_interior_or_full', label: 'Welded Interior / Full HAZ' },
];

export const AL_COLUMN_PRESETS: readonly AlColumnPreset[] = [
  {
    id: '6061-extrusion-unwelded',
    label: '6061-T6 Robotic Gantry Column (Unwelded)',
    input: {
      alloy: '6061-T6',
      grossAreaMm2: 2400,
      radiusOfGyrationMm: 38,
      unbracedLengthM: 2.8,
      effectiveLengthFactorK: 1.0,
      weldCondition: 'unwelded',
      factoredAxialLoadKn: 210,
    },
  },
  {
    id: '6061-welded-haz',
    label: '6061-T6 TIG-Welded Frame Post (HAZ Derate)',
    input: {
      alloy: '6061-T6',
      grossAreaMm2: 2400,
      radiusOfGyrationMm: 38,
      unbracedLengthM: 2.4,
      effectiveLengthFactorK: 1.0,
      weldCondition: 'welded_interior_or_full',
      factoredAxialLoadKn: 140,
    },
  },
  {
    id: '5083-marine-strut',
    label: '5083-H116 Offshore Helideck Strut (Welded)',
    input: {
      alloy: '5083-H116',
      grossAreaMm2: 3200,
      radiusOfGyrationMm: 46,
      unbracedLengthM: 3.5,
      effectiveLengthFactorK: 1.0,
      weldCondition: 'welded_interior_or_full',
      factoredAxialLoadKn: 240,
    },
  },
];

export function getAlColumnPreset(id: AlColumnPresetId): AlColumnPreset {
  return AL_COLUMN_PRESETS.find(p => p.id === id) ?? AL_COLUMN_PRESETS[0];
}

export function evaluateAlColumnPanel(
  input: AluminumColumnAdmInput,
): AluminumColumnAdmResult {
  return analyzeAluminumColumnAdm(input);
}

// ---------------------------------------------------------------------------
// ASME PTC 19.3 / Blevins Vortex-Induced Vibration (VIV)
// ---------------------------------------------------------------------------

export type VivPresetId = 'thermowell-steam' | 'offshore-riser-current' | 'chimney-stack-wind';

export interface VivPreset {
  readonly id: VivPresetId;
  readonly label: string;
  readonly input: VortexSheddingVivInput;
}

export const VIV_PRESETS: readonly VivPreset[] = [
  {
    id: 'thermowell-steam',
    label: 'ASME PTC 19.3 Steam Pipe Thermowell',
    input: {
      diameterM: 0.022,
      exposedLengthM: 0.22,
      naturalFrequencyHz: 320,
      structuralMassPerLengthKgM: 2.6,
      dampingRatio: 0.0025,
      flowVelocityMs: 18,
      fluidDensityKgM3: 15,
      dynamicViscosityPaS: 1.6e-5,
    },
  },
  {
    id: 'offshore-riser-current',
    label: 'Subsea Steel Riser in Ocean Current',
    input: {
      diameterM: 0.273,
      exposedLengthM: 18,
      naturalFrequencyHz: 1.4,
      structuralMassPerLengthKgM: 120,
      dampingRatio: 0.008,
      flowVelocityMs: 1.8,
      fluidDensityKgM3: 1025,
      dynamicViscosityPaS: 1.1e-3,
    },
  },
  {
    id: 'chimney-stack-wind',
    label: 'Industrial Steel Exhaust Stack (25 m/s Wind)',
    input: {
      diameterM: 1.4,
      exposedLengthM: 28,
      naturalFrequencyHz: 2.8,
      structuralMassPerLengthKgM: 420,
      dampingRatio: 0.006,
      flowVelocityMs: 25,
      fluidDensityKgM3: 1.225,
      dynamicViscosityPaS: 1.81e-5,
    },
  },
];

export function getVivPreset(id: VivPresetId): VivPreset {
  return VIV_PRESETS.find(p => p.id === id) ?? VIV_PRESETS[0];
}

export function evaluateVivPanel(input: VortexSheddingVivInput): VortexSheddingVivResult {
  return analyzeVortexSheddingViv(input);
}
