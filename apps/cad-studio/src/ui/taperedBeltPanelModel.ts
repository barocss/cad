import {
  analyzeBeltDrive,
  analyzePowerScrew,
  evaluatePairedTaperedRollerBearings,
  type BeltDriveKind,
  type BeltDriveResult,
  type BeltDriveSpec,
  type PairedTaperedBearingInput,
  type PairedTaperedBearingResult,
  type PowerScrewResult,
  type PowerScrewSpec,
  type TaperedBearingArrangement,
} from '@barocss/cad-cae/mechanical';

// ---------------------------------------------------------------------------
// ISO 281 Paired Tapered Roller Bearing System (O / X Arrangement)
// ---------------------------------------------------------------------------

export type TaperedPresetId = 'pinion-back-to-back-o' | 'wheel-hub-face-to-face-x';

export interface TaperedBearingPreset {
  readonly id: TaperedPresetId;
  readonly label: string;
  readonly input: PairedTaperedBearingInput;
}

export const TAPERED_ARRANGEMENT_OPTIONS: readonly {
  readonly value: TaperedBearingArrangement;
  readonly label: string;
}[] = [
  { value: 'back-to-back-O', label: 'Back-to-Back (O · Wide Spread)' },
  { value: 'face-to-face-X', label: 'Face-to-Face (X · Compact)' },
];

export const TAPERED_BEARING_PRESETS: readonly TaperedBearingPreset[] = [
  {
    id: 'pinion-back-to-back-o',
    label: 'Bevel Pinion Shaft Pair (32210 O-Config)',
    input: {
      arrangement: 'back-to-back-O',
      bearingA: {
        dynamicRatingC_N: 84_000,
        staticRatingC0_N: 106_000,
        factorE: 0.42,
        factorY: 1.43,
        radialLoadN: 9_500,
        pressureCenterOffsetMM: 19,
      },
      bearingB: {
        dynamicRatingC_N: 84_000,
        staticRatingC0_N: 106_000,
        factorE: 0.42,
        factorY: 1.43,
        radialLoadN: 6_500,
        pressureCenterOffsetMM: 19,
      },
      externalAxialLoadN: 3_200,
      speedRpm: 1500,
      centerSpacingMM: 120,
      reliability: 0.9,
      lifeModificationFactor: 1.0,
    },
  },
  {
    id: 'wheel-hub-face-to-face-x',
    label: 'Heavy Wheel Hub Pair (30212 X-Config)',
    input: {
      arrangement: 'face-to-face-X',
      bearingA: {
        dynamicRatingC_N: 102_000,
        staticRatingC0_N: 125_000,
        factorE: 0.40,
        factorY: 1.48,
        radialLoadN: 14_000,
        pressureCenterOffsetMM: 22,
      },
      bearingB: {
        dynamicRatingC_N: 102_000,
        staticRatingC0_N: 125_000,
        factorE: 0.40,
        factorY: 1.48,
        radialLoadN: 11_000,
        pressureCenterOffsetMM: 22,
      },
      externalAxialLoadN: 4_500,
      speedRpm: 600,
      centerSpacingMM: 140,
      reliability: 0.95,
      lifeModificationFactor: 1.0,
    },
  },
];

export function getTaperedPreset(id: TaperedPresetId): TaperedBearingPreset {
  return TAPERED_BEARING_PRESETS.find(p => p.id === id) ?? TAPERED_BEARING_PRESETS[0];
}

export function evaluateTaperedBearingPanel(
  input: PairedTaperedBearingInput,
): PairedTaperedBearingResult {
  return evaluatePairedTaperedRollerBearings(input);
}

// ---------------------------------------------------------------------------
// V-Belt / Flat-Belt Traction & Ballscrew Buckling Power Transmission
// ---------------------------------------------------------------------------

export type BeltPresetId = 'compressor-3x-vbelt' | 'spindle-flat-belt';

export interface BeltPowerPreset {
  readonly id: BeltPresetId;
  readonly label: string;
  readonly belt: BeltDriveSpec;
  readonly ballscrew: PowerScrewSpec;
}

export const BELT_KIND_OPTIONS: readonly {
  readonly value: BeltDriveKind;
  readonly label: string;
}[] = [
  { value: 'v-belt', label: 'V-Belt (36° Wedge Groove)' },
  { value: 'flat', label: 'Flat Belt (High-Speed)' },
];

export const BELT_POWER_PRESETS: readonly BeltPowerPreset[] = [
  {
    id: 'compressor-3x-vbelt',
    label: '15 kW Compressor 3× SPB V-Belt + 3210 Ballscrew',
    belt: {
      beltKind: 'v-belt',
      driverDiameterMM: 160,
      drivenDiameterMM: 320,
      centerDistanceMM: 560,
      driverRpm: 1470,
      transmittedPowerW: 15_000,
      frictionMu: 0.30,
      grooveAngleDeg: 36,
      beltMassPerMeterKg: 0.19,
      beltCount: 3,
      initialTensionPerBeltN: 520,
      allowableTensionPerBeltN: 1200,
    },
    ballscrew: {
      profile: 'ballscrew',
      majorDiameterMM: 32,
      pitchMM: 10,
      starts: 1,
      axialLoadN: 12_000,
      threadFrictionMu: 0.008,
      collarFrictionMu: 0.004,
      unsupportedLengthMM: 900,
      endCondition: 'fixed-pinned',
      rpm: 1200,
    },
  },
  {
    id: 'spindle-flat-belt',
    label: '4 kW High-Speed Flat Belt + Tr24×5 Leadscrew',
    belt: {
      beltKind: 'flat',
      driverDiameterMM: 90,
      drivenDiameterMM: 135,
      centerDistanceMM: 320,
      driverRpm: 3600,
      transmittedPowerW: 4_000,
      frictionMu: 0.38,
      beltMassPerMeterKg: 0.12,
      beltCount: 1,
      initialTensionPerBeltN: 420,
      allowableTensionPerBeltN: 900,
    },
    ballscrew: {
      profile: 'trapezoidal',
      majorDiameterMM: 24,
      pitchMM: 5,
      starts: 1,
      axialLoadN: 8_000,
      threadFrictionMu: 0.14,
      collarFrictionMu: 0.08,
      unsupportedLengthMM: 650,
      endCondition: 'fixed-pinned',
      rpm: 300,
    },
  },
];

export function getBeltPreset(id: BeltPresetId): BeltPowerPreset {
  return BELT_POWER_PRESETS.find(p => p.id === id) ?? BELT_POWER_PRESETS[0];
}

export interface BeltBallscrewEvaluation {
  readonly belt: BeltDriveResult;
  readonly ballscrew: PowerScrewResult;
}

export function evaluateBeltBallscrewPanel(
  belt: BeltDriveSpec,
  ballscrew: PowerScrewSpec,
): BeltBallscrewEvaluation {
  return {
    belt: analyzeBeltDrive(belt),
    ballscrew: analyzePowerScrew(ballscrew),
  };
}
