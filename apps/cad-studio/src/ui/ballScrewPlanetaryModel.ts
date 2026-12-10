import {
  analyzeBallScrewAxis,
  analyzePlanetaryGearStage,
  type BallScrewAxisResult,
  type BallScrewEndSupport,
  type PlanetaryGearStageResult,
  type PlanetaryInversionMode,
} from '@barocss/cad-cae/mechanical';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface BallScrewPreset {
  readonly id: string;
  readonly label: string;
  readonly screwNominalDiameterMM: number;
  readonly leadMM: number;
  readonly unsupportedLengthMM: number;
  readonly endSupport: BallScrewEndSupport;
  readonly dynamicLoadRatingCaN: number;
  readonly movingMassKg: number;
  readonly externalAxialForceN: number;
  readonly maxLinearSpeedMMPerSec: number;
  readonly axisOrientation: 'horizontal' | 'vertical';
  readonly motorRotorInertiaKgM2: number;
}

export interface PlanetaryPreset {
  readonly id: string;
  readonly label: string;
  readonly moduleMM: number;
  readonly sunTeeth: number;
  readonly planetTeeth: number;
  readonly ringTeeth: number;
  readonly planetCount: number;
  readonly mode: PlanetaryInversionMode;
  readonly inputRpm: number;
  readonly inputTorqueNm: number;
}

export const BALL_SCREW_SUPPORT_OPTIONS: readonly SelectOption<BallScrewEndSupport>[] = [
  { value: 'fixed-supported', label: 'Fixed–Supported (CNC Standard)' },
  { value: 'fixed-fixed', label: 'Fixed–Fixed (High-Speed Tensioned)' },
  { value: 'supported-supported', label: 'Supported–Supported' },
  { value: 'fixed-free', label: 'Fixed–Free (Cantilever)' },
];

export const BALL_SCREW_PRESETS: readonly BallScrewPreset[] = [
  {
    id: 'cnc-x-axis-2510',
    label: 'CNC Mill X-Axis (Ø25×10 · 800 mm)',
    screwNominalDiameterMM: 25,
    leadMM: 10,
    unsupportedLengthMM: 800,
    endSupport: 'fixed-supported',
    dynamicLoadRatingCaN: 22500,
    movingMassKg: 85,
    externalAxialForceN: 1800,
    maxLinearSpeedMMPerSec: 400,
    axisOrientation: 'horizontal',
    motorRotorInertiaKgM2: 0.00018,
  },
  {
    id: 'z-axis-vertical-3205',
    label: 'Vertical Z-Head (Ø32×5 · 550 mm)',
    screwNominalDiameterMM: 32,
    leadMM: 5,
    unsupportedLengthMM: 550,
    endSupport: 'fixed-fixed',
    dynamicLoadRatingCaN: 28000,
    movingMassKg: 120,
    externalAxialForceN: 2400,
    maxLinearSpeedMMPerSec: 200,
    axisOrientation: 'vertical',
    motorRotorInertiaKgM2: 0.00032,
  },
  {
    id: 'gantry-rapid-2020',
    label: 'High-Speed Pick & Place (Ø20×20 · 1000 mm)',
    screwNominalDiameterMM: 20,
    leadMM: 20,
    unsupportedLengthMM: 1000,
    endSupport: 'fixed-fixed',
    dynamicLoadRatingCaN: 14500,
    movingMassKg: 25,
    externalAxialForceN: 400,
    maxLinearSpeedMMPerSec: 900,
    axisOrientation: 'horizontal',
    motorRotorInertiaKgM2: 0.00012,
  },
];

export const PLANETARY_MODE_OPTIONS: readonly SelectOption<PlanetaryInversionMode>[] = [
  { value: 'ring-fixed-sun-in', label: 'Ring Fixed · Sun In → Carrier Out' },
  { value: 'sun-fixed-ring-in', label: 'Sun Fixed · Ring In → Carrier Out' },
  { value: 'carrier-fixed-sun-in', label: 'Carrier Fixed · Sun In → Ring Out (Rev)' },
  { value: 'ring-fixed-carrier-in', label: 'Ring Fixed · Carrier In → Sun Out (Step-Up)' },
];

export const PLANETARY_PRESETS: readonly PlanetaryPreset[] = [
  {
    id: 'servo-5to1',
    label: 'Servo Reducer 5:1 (Zs18 / Zp27 / Zr72 · 3P)',
    moduleMM: 1.5,
    sunTeeth: 18,
    planetTeeth: 27,
    ringTeeth: 72,
    planetCount: 3,
    mode: 'ring-fixed-sun-in',
    inputRpm: 3000,
    inputTorqueNm: 18,
  },
  {
    id: 'hub-drive-4to1',
    label: 'EV Wheel Hub 4:1 (Zs24 / Zp24 / Zr72 · 4P)',
    moduleMM: 2.0,
    sunTeeth: 24,
    planetTeeth: 24,
    ringTeeth: 72,
    planetCount: 4,
    mode: 'ring-fixed-sun-in',
    inputRpm: 4500,
    inputTorqueNm: 85,
  },
  {
    id: 'star-reverser',
    label: 'Star Reverser -3:1 (Zs21 / Zp21 / Zr63 · 3P)',
    moduleMM: 2.0,
    sunTeeth: 21,
    planetTeeth: 21,
    ringTeeth: 63,
    planetCount: 3,
    mode: 'carrier-fixed-sun-in',
    inputRpm: 1800,
    inputTorqueNm: 40,
  },
];

export interface BallScrewCalcInput {
  readonly screwNominalDiameterMM: number;
  readonly leadMM: number;
  readonly unsupportedLengthMM: number;
  readonly endSupport: BallScrewEndSupport;
  readonly dynamicLoadRatingCaN: number;
  readonly movingMassKg: number;
  readonly externalAxialForceN: number;
  readonly maxLinearSpeedMMPerSec: number;
  readonly axisOrientation: 'horizontal' | 'vertical';
  readonly motorRotorInertiaKgM2: number;
}

export function runBallScrewCalc(input: BallScrewCalcInput): BallScrewAxisResult {
  return analyzeBallScrewAxis({
    screwNominalDiameterMM: Math.max(8, input.screwNominalDiameterMM),
    leadMM: Math.max(1, input.leadMM),
    unsupportedLengthMM: Math.max(50, input.unsupportedLengthMM),
    endSupport: input.endSupport,
    dynamicLoadRatingCaN: Math.max(1000, input.dynamicLoadRatingCaN),
    movingMassKg: Math.max(1, input.movingMassKg),
    externalAxialForceN: Math.max(0, input.externalAxialForceN),
    maxLinearSpeedMMPerSec: Math.max(10, input.maxLinearSpeedMMPerSec),
    axisOrientation: input.axisOrientation,
    motorRotorInertiaKgM2: Math.max(1e-6, input.motorRotorInertiaKgM2),
  });
}

export interface PlanetaryCalcInput {
  readonly moduleMM: number;
  readonly sunTeeth: number;
  readonly planetTeeth: number;
  readonly ringTeeth: number;
  readonly planetCount: number;
  readonly mode: PlanetaryInversionMode;
  readonly inputRpm: number;
  readonly inputTorqueNm: number;
}

export function runPlanetaryGearCalc(input: PlanetaryCalcInput): PlanetaryGearStageResult {
  return analyzePlanetaryGearStage({
    moduleMM: Math.max(0.5, input.moduleMM),
    sunTeeth: Math.max(10, Math.round(input.sunTeeth)),
    planetTeeth: Math.max(10, Math.round(input.planetTeeth)),
    ringTeeth: Math.max(30, Math.round(input.ringTeeth)),
    planetCount: Math.max(1, Math.round(input.planetCount)),
    mode: input.mode,
    inputRpm: Math.max(1, input.inputRpm),
    inputTorqueNm: Math.max(0.5, input.inputTorqueNm),
  });
}

export function formatLifeHours(hours: number): string {
  if (!Number.isFinite(hours) || hours >= 1e6) return '>1M h';
  if (hours >= 1e3) return `${(hours / 1000).toFixed(1)}k h`;
  return `${hours.toFixed(0)} h`;
}
