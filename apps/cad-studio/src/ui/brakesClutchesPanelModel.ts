import {
  analyzeBandBrakeCapstan,
  analyzeFrictionPlateClutch,
  analyzeInternalDrumBrake,
  analyzeWormGearDrive,
  type BandBrakeCapstanInput,
  type BandBrakeCapstanResult,
  type ClutchPressureModel,
  type FrictionPlateClutchInput,
  type FrictionPlateClutchResult,
  type InternalDrumBrakeInput,
  type InternalDrumBrakeResult,
  type WormGearDriveResult,
  type WormGearDriveSpec,
  type WormWheelBronzeKind,
} from '@barocss/cad-cae/mechanical';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

// ---------------------------------------------------------------------------
// Multi-Disc & Cone Friction Clutch (Shigley Ch. 16)
// ---------------------------------------------------------------------------

export type ClutchPresetId =
  | 'auto-single-plate'
  | 'moto-wet-multiplate'
  | 'marine-cone-clutch';

export interface ClutchPreset {
  readonly id: ClutchPresetId;
  readonly label: string;
  readonly input: FrictionPlateClutchInput;
}

export const CLUTCH_MODEL_OPTIONS: readonly {
  readonly value: ClutchPressureModel;
  readonly label: string;
}[] = [
  { value: 'uniform-wear', label: 'Uniform Wear (Run-In)' },
  { value: 'uniform-pressure', label: 'Uniform Pressure (New)' },
];

export const CLUTCH_PRESETS: readonly ClutchPreset[] = [
  {
    id: 'auto-single-plate',
    label: 'Automotive Single-Plate Dry Clutch (N=2)',
    input: {
      outerRadiusM: 0.12,
      innerRadiusM: 0.075,
      frictionCoeff: 0.35,
      frictionSurfaceCount: 2,
      semiConeAngleDeg: 90,
      model: 'uniform-wear',
      axialClampForceN: 6500,
      engagementDeltaRpm: 1800,
      reflectedInertiaKgM2: 0.25,
      absorbingMassKg: 4.5,
    },
  },
  {
    id: 'moto-wet-multiplate',
    label: 'Powersports Wet Multi-Plate Clutch (N=10)',
    input: {
      outerRadiusM: 0.072,
      innerRadiusM: 0.052,
      frictionCoeff: 0.12,
      frictionSurfaceCount: 10,
      semiConeAngleDeg: 90,
      model: 'uniform-wear',
      axialClampForceN: 1800,
      engagementDeltaRpm: 3500,
      reflectedInertiaKgM2: 0.08,
      absorbingMassKg: 1.8,
    },
  },
  {
    id: 'marine-cone-clutch',
    label: 'Marine Synchro Cone Clutch (α=14°)',
    input: {
      outerRadiusM: 0.095,
      innerRadiusM: 0.07,
      frictionCoeff: 0.22,
      frictionSurfaceCount: 1,
      semiConeAngleDeg: 14,
      model: 'uniform-wear',
      axialClampForceN: 2400,
      engagementDeltaRpm: 900,
      reflectedInertiaKgM2: 0.35,
      absorbingMassKg: 3.5,
    },
  },
];

export function getClutchPreset(id: ClutchPresetId): ClutchPreset {
  return CLUTCH_PRESETS.find(p => p.id === id) ?? CLUTCH_PRESETS[0];
}

export function evaluateClutchPanel(
  input: FrictionPlateClutchInput,
): FrictionPlateClutchResult {
  return analyzeFrictionPlateClutch(input);
}

// ---------------------------------------------------------------------------
// Band Brake / Capstan & Internal Expanding Drum Brake
// ---------------------------------------------------------------------------

export type BrakePresetId =
  | 'hoist-band-brake'
  | 'capstan-winch-3turn'
  | 'dual-shoe-drum';

export interface BrakePreset {
  readonly id: BrakePresetId;
  readonly label: string;
  readonly mode: 'band' | 'drum';
  readonly bandInput: BandBrakeCapstanInput;
  readonly drumInput: InternalDrumBrakeInput;
}

const DEFAULT_DRUM_INPUT: InternalDrumBrakeInput = {
  drumRadiusM: 0.14,
  shoeWidthM: 0.045,
  pivotDistanceM: 0.11,
  actuationArmM: 0.20,
  liningStartDeg: 15,
  liningEndDeg: 125,
  frictionCoeff: 0.35,
  maxLiningPressureMpa: 1.2,
  dualShoeSymmetric: true,
};

const DEFAULT_BAND_INPUT: BandBrakeCapstanInput = {
  drumRadiusM: 0.20,
  bandWidthM: 0.06,
  wrapAngleDeg: 270,
  frictionCoeff: 0.30,
  targetTorqueNm: 900,
  leverArmSlackM: 0.12,
  leverArmTightM: 0.0,
  leverActuationArmM: 0.50,
  initialRpm: 600,
  inertiaKgM2: 12,
};

export const BRAKE_PRESETS: readonly BrakePreset[] = [
  {
    id: 'hoist-band-brake',
    label: 'Crane Hoist Band Brake (270° Wrap)',
    mode: 'band',
    bandInput: DEFAULT_BAND_INPUT,
    drumInput: DEFAULT_DRUM_INPUT,
  },
  {
    id: 'capstan-winch-3turn',
    label: 'Marine Capstan Winch (2.5-Turn Rope)',
    mode: 'band',
    bandInput: {
      drumRadiusM: 0.15,
      bandWidthM: 0.032,
      wrapAngleDeg: 900,
      frictionCoeff: 0.22,
      slackTensionN: 180,
      initialRpm: 45,
      inertiaKgM2: 20,
    },
    drumInput: DEFAULT_DRUM_INPUT,
  },
  {
    id: 'dual-shoe-drum',
    label: 'Leading/Trailing Internal Drum Brake',
    mode: 'drum',
    bandInput: DEFAULT_BAND_INPUT,
    drumInput: DEFAULT_DRUM_INPUT,
  },
];

export function getBrakePreset(id: BrakePresetId): BrakePreset {
  return BRAKE_PRESETS.find(p => p.id === id) ?? BRAKE_PRESETS[0];
}

export function evaluateBandBrakePanel(input: BandBrakeCapstanInput): BandBrakeCapstanResult {
  return analyzeBandBrakeCapstan(input);
}

export function evaluateDrumBrakePanel(input: InternalDrumBrakeInput): InternalDrumBrakeResult {
  return analyzeInternalDrumBrake(input);
}

// ---------------------------------------------------------------------------
// AGMA 6034 Worm Gear Power Rating, Self-Locking & 3D Meshing B-Rep
// ---------------------------------------------------------------------------

export type WormGearPresetId =
  | 'conveyor-30-1-selflock'
  | 'indexer-15-1-2start'
  | 'hoist-40-1-heavy';

export interface WormGearPreset {
  readonly id: WormGearPresetId;
  readonly label: string;
  readonly spec: WormGearDriveSpec;
}

export const WORM_BRONZE_OPTIONS: readonly {
  readonly value: WormWheelBronzeKind;
  readonly label: string;
}[] = [
  { value: 'centrifugally-cast-bronze', label: 'Centrifugally Cast (Cs 1050)' },
  { value: 'chill-cast-bronze', label: 'Chill Cast Bronze (Cs 950)' },
  { value: 'sand-cast-bronze', label: 'Sand Cast Bronze (Cs 720)' },
];

export const WORM_GEAR_PRESETS: readonly WormGearPreset[] = [
  {
    id: 'conveyor-30-1-selflock',
    label: '30:1 Self-Locking Conveyor Drive (z1=1)',
    spec: {
      axialModuleMM: 3,
      wormStarts: 1,
      wheelTeeth: 30,
      wormPitchDiameterMM: 36,
      inputPowerKW: 1.5,
      wormSpeedRPM: 1450,
      bronzeMaterial: 'chill-cast-bronze',
      hasCoolingFan: true,
    },
  },
  {
    id: 'indexer-15-1-2start',
    label: '15:1 High-Eff 2-Start Indexer (z1=2)',
    spec: {
      axialModuleMM: 2.5,
      wormStarts: 2,
      wheelTeeth: 30,
      wormPitchDiameterMM: 32,
      inputPowerKW: 2.2,
      wormSpeedRPM: 1750,
      bronzeMaterial: 'centrifugally-cast-bronze',
      hasCoolingFan: true,
    },
  },
  {
    id: 'hoist-40-1-heavy',
    label: '40:1 Heavy Gate Actuator (z1=1)',
    spec: {
      axialModuleMM: 4,
      wormStarts: 1,
      wheelTeeth: 40,
      wormPitchDiameterMM: 48,
      inputPowerKW: 2.5,
      wormSpeedRPM: 1200,
      bronzeMaterial: 'centrifugally-cast-bronze',
      hasCoolingFan: true,
    },
  },
];

export function getWormGearPreset(id: WormGearPresetId): WormGearPreset {
  return WORM_GEAR_PRESETS.find(p => p.id === id) ?? WORM_GEAR_PRESETS[0];
}

export function evaluateWormGearPanel(spec: WormGearDriveSpec): WormGearDriveResult {
  return analyzeWormGearDrive(spec);
}

/**
 * Builds a live 3D meshing Worm + Worm-Wheel StudioDoc driven by the AGMA 6034 parameters.
 */
export function buildWormGearMeshStudioDoc(spec: WormGearDriveSpec): StudioDoc {
  const m = Math.max(1, spec.axialModuleMM);
  const z1 = Math.max(1, Math.min(4, Math.round(spec.wormStarts)));
  const z2 = Math.max(16, Math.min(60, Math.round(spec.wheelTeeth)));
  const d1 = Math.max(m * 8, spec.wormPitchDiameterMM);
  // Keep throated wheel face width safely inside the worm throat torus (<= 0.45 * d1)
  const faceW = Math.max(8, Math.min(Math.round(spec.wheelFaceWidthMM ?? 0.45 * d1), Math.floor(0.45 * d1)));
  const wheelPitchD = m * z2;
  const wheelBore = Math.max(6, Math.min(Math.round(wheelPitchD * 0.25), Math.round(wheelPitchD - 4 * m)));
  const wormBore = Math.max(5, Math.round(d1 * 0.32));
  const wormLength = Math.max(30, Math.round(d1 * 1.9));

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'worm-wheel',
    module: m,
    starts: z1,
    diameter: d1,
    hand: 'right',
    teeth: z2,
    faceWidth: faceW,
    bore: wheelBore,
    center: [0, 0],
    generator: 'worm-wheel@0',
  });
  doc = withNode(doc, {
    kind: 'worm',
    starts: z1,
    form: 'ZA',
    length: wormLength,
    bore: wormBore,
    mesh: { gear: 0 },
    generator: 'worm@0',
  });
  return {
    ...doc,
    parameters: {
      wormModuleMM: m,
      wormStarts: z1,
      wheelTeeth: z2,
      wormPitchDiaMM: d1,
      centerDistanceMM: Number((0.5 * (d1 + wheelPitchD)).toFixed(2)),
    },
  };
}
