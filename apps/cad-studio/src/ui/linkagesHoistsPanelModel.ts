import {
  analyzeExternalGenevaWheel,
  analyzePowerScrewDrive,
  analyzeWireRopeHoist,
  evaluateCardanJoint,
  evaluateDoubleCardanDriveline,
  solveFourBarKinematics,
  type CardanJointInput,
  type CardanJointResult,
  type CraneDutyGroup,
  type DoubleCardanDrivelineInput,
  type DoubleCardanDrivelineResult,
  type ExternalGenevaWheelInput,
  type ExternalGenevaWheelResult,
  type FourBarKinematicsResult,
  type FourBarLinkageSpec,
  type PowerScrewDriveInput,
  type PowerScrewDriveResult,
  type PowerScrewThreadForm,
  type WireRopeConstruction,
  type WireRopeHoistInput,
  type WireRopeHoistResult,
} from '@barocss/cad-cae/mechanical';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

// ---------------------------------------------------------------------------
// Grashof 4-Bar Linkage Kinematics & Coupler Curve
// ---------------------------------------------------------------------------

export type FourBarPresetId = 'wiper-crank-rocker' | 'chebyshev-straight' | 'drag-link-double';

export interface FourBarPreset {
  readonly id: FourBarPresetId;
  readonly label: string;
  readonly spec: FourBarLinkageSpec;
}

export const FOUR_BAR_SAMPLE_ANGLES: readonly number[] = Array.from({ length: 37 }, (_, i) => i * 10);

export const FOUR_BAR_PRESETS: readonly FourBarPreset[] = [
  {
    id: 'wiper-crank-rocker',
    label: 'Windshield Wiper Crank-Rocker',
    spec: {
      groundL1MM: 120,
      crankL2MM: 40,
      couplerL3MM: 110,
      rockerL4MM: 90,
      crankAnglesDeg: FOUR_BAR_SAMPLE_ANGLES,
      omega2RadPerS: 6.0,
      couplerPoint: { radiusMM: 65, angleDeg: 25 },
    },
  },
  {
    id: 'chebyshev-straight',
    label: 'Hoecken Straight-Line Crank-Rocker',
    spec: {
      groundL1MM: 100,
      crankL2MM: 40,
      couplerL3MM: 100,
      rockerL4MM: 100,
      crankAnglesDeg: FOUR_BAR_SAMPLE_ANGLES,
      omega2RadPerS: 4.0,
      couplerPoint: { radiusMM: 180, angleDeg: 0 },
    },
  },
  {
    id: 'drag-link-double',
    label: 'Quick-Return Drag-Link (Double-Crank)',
    spec: {
      groundL1MM: 45,
      crankL2MM: 90,
      couplerL3MM: 110,
      rockerL4MM: 95,
      crankAnglesDeg: FOUR_BAR_SAMPLE_ANGLES,
      omega2RadPerS: 5.0,
      couplerPoint: { radiusMM: 55, angleDeg: 20 },
    },
  },
];

export function getFourBarPreset(id: FourBarPresetId): FourBarPreset {
  return FOUR_BAR_PRESETS.find(p => p.id === id) ?? FOUR_BAR_PRESETS[0];
}

export function evaluateFourBarPanel(spec: FourBarLinkageSpec): FourBarKinematicsResult {
  return solveFourBarKinematics(spec);
}

// ---------------------------------------------------------------------------
// Cardan Universal Joint & Double-Cardan Driveline
// ---------------------------------------------------------------------------

export type CardanPresetId =
  | 'rwd-phased-z-drive'
  | 'pto-steep-single'
  | 'misphased-yoke-fault';

export interface CardanPreset {
  readonly id: CardanPresetId;
  readonly label: string;
  readonly single: CardanJointInput;
  readonly driveline: DoubleCardanDrivelineInput;
}

export const CARDAN_PRESETS: readonly CardanPreset[] = [
  {
    id: 'rwd-phased-z-drive',
    label: 'RWD Properly Phased Z-Driveline (β=6°)',
    single: {
      jointAngleDeg: 6,
      inputSpeedRpm: 3600,
      inputTorqueNm: 420,
      shaftAngleDeg: 0,
    },
    driveline: {
      joint1AngleDeg: 6,
      joint2AngleDeg: 6,
      yokePhaseErrorDeg: 0,
      shaftOuterDiameterMM: 76.2,
      shaftInnerDiameterMM: 71.0,
      shaftLengthMM: 1350,
      operatingRpm: 3600,
    },
  },
  {
    id: 'pto-steep-single',
    label: 'Agricultural PTO Steep Joint (β=20°)',
    single: {
      jointAngleDeg: 20,
      inputSpeedRpm: 540,
      inputTorqueNm: 680,
      shaftAngleDeg: 0,
    },
    driveline: {
      joint1AngleDeg: 20,
      joint2AngleDeg: 18,
      yokePhaseErrorDeg: 0,
      shaftOuterDiameterMM: 55,
      shaftInnerDiameterMM: 45,
      shaftLengthMM: 950,
      operatingRpm: 540,
    },
  },
  {
    id: 'misphased-yoke-fault',
    label: 'Misphased Yoke Diagnostic (Δψ=30°)',
    single: {
      jointAngleDeg: 10,
      inputSpeedRpm: 2400,
      inputTorqueNm: 300,
      shaftAngleDeg: 0,
    },
    driveline: {
      joint1AngleDeg: 10,
      joint2AngleDeg: 10,
      yokePhaseErrorDeg: 30,
      shaftOuterDiameterMM: 70,
      shaftInnerDiameterMM: 64,
      shaftLengthMM: 1200,
      operatingRpm: 2400,
    },
  },
];

export function getCardanPreset(id: CardanPresetId): CardanPreset {
  return CARDAN_PRESETS.find(p => p.id === id) ?? CARDAN_PRESETS[0];
}

export interface CardanEvaluation {
  readonly single: CardanJointResult;
  readonly driveline: DoubleCardanDrivelineResult;
}

export function evaluateCardanPanel(
  single: CardanJointInput,
  driveline: DoubleCardanDrivelineInput,
): CardanEvaluation {
  return {
    single: evaluateCardanJoint(single),
    driveline: evaluateDoubleCardanDriveline(driveline),
  };
}

// ---------------------------------------------------------------------------
// Power Screw (Acme / Trapezoidal) & External Geneva Drive (3D Wheel B-Rep)
// ---------------------------------------------------------------------------

export type ScrewGenevaPresetId = 'acme-jack-geneva6' | 'trapezoidal-press-geneva4' | 'fast-indexer-geneva8';

export interface ScrewGenevaPreset {
  readonly id: ScrewGenevaPresetId;
  readonly label: string;
  readonly screw: PowerScrewDriveInput;
  readonly geneva: ExternalGenevaWheelInput;
}

export const SCREW_FORM_OPTIONS: readonly {
  readonly value: PowerScrewThreadForm;
  readonly label: string;
}[] = [
  { value: 'trapezoidal', label: 'ISO Trapezoidal (30°)' },
  { value: 'acme', label: 'Acme (29°)' },
  { value: 'square', label: 'Square Thread (0°)' },
];

export const SCREW_GENEVA_PRESETS: readonly ScrewGenevaPreset[] = [
  {
    id: 'acme-jack-geneva6',
    label: 'Tr32×6 Jack Screw + 6-Slot Geneva Indexer',
    screw: {
      threadForm: 'trapezoidal',
      majorDiameterMm: 32,
      pitchMm: 6,
      starts: 1,
      axialLoadN: 25_000,
      threadFrictionCoeff: 0.14,
      collarFrictionCoeff: 0.08,
    },
    geneva: {
      slotCount: 6,
      crankRadiusMm: 45,
      driverSpeedRpm: 60,
      drivenInertiaKgM2: 0.015,
    },
  },
  {
    id: 'trapezoidal-press-geneva4',
    label: 'Acme 40×8 Press Screw + 4-Slot Geneva',
    screw: {
      threadForm: 'acme',
      majorDiameterMm: 40,
      pitchMm: 8,
      starts: 1,
      axialLoadN: 45_000,
      threadFrictionCoeff: 0.15,
      collarFrictionCoeff: 0.01,
    },
    geneva: {
      slotCount: 4,
      crankRadiusMm: 50,
      driverSpeedRpm: 45,
      drivenInertiaKgM2: 0.025,
    },
  },
  {
    id: 'fast-indexer-geneva8',
    label: '2-Start Square Leadscrew + 8-Slot Geneva',
    screw: {
      threadForm: 'square',
      majorDiameterMm: 24,
      pitchMm: 5,
      starts: 2,
      axialLoadN: 8_000,
      threadFrictionCoeff: 0.12,
      collarFrictionCoeff: 0.008,
    },
    geneva: {
      slotCount: 8,
      crankRadiusMm: 38,
      driverSpeedRpm: 90,
      drivenInertiaKgM2: 0.008,
    },
  },
];

export function getScrewGenevaPreset(id: ScrewGenevaPresetId): ScrewGenevaPreset {
  return SCREW_GENEVA_PRESETS.find(p => p.id === id) ?? SCREW_GENEVA_PRESETS[0];
}

export interface ScrewGenevaEvaluation {
  readonly screw: PowerScrewDriveResult;
  readonly geneva: ExternalGenevaWheelResult;
}

export function evaluateScrewGenevaPanel(
  screw: PowerScrewDriveInput,
  geneva: ExternalGenevaWheelInput,
): ScrewGenevaEvaluation {
  return {
    screw: analyzePowerScrewDrive(screw),
    geneva: analyzeExternalGenevaWheel(geneva),
  };
}

/**
 * Builds a live 3D External Geneva Indexing Wheel StudioDoc synced to the Geneva
 * kinematics center distance and slot count.
 */
export function buildGenevaWheelStudioDoc(
  geneva: ExternalGenevaWheelInput,
  result: ExternalGenevaWheelResult,
): StudioDoc {
  const slots = Math.max(4, Math.min(12, Math.round(geneva.slotCount)));
  const centerDist = Number(result.centerDistanceMm.toFixed(2));
  const pinDia = Number(Math.max(4, Math.min(14, centerDist * 0.1)).toFixed(2));
  const thickness = Number(Math.max(6, Math.min(18, centerDist * 0.14)).toFixed(2));
  const boreDia = Number(Math.max(8, Math.min(26, centerDist * 0.22)).toFixed(2));

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'geneva-wheel',
    slotCount: slots,
    centerDistance: centerDist,
    pinDiameter: pinDia,
    slotClearance: 0.25,
    thickness,
    boreDiameter: boreDia,
    center: [0, 0],
  });
  return {
    ...doc,
    parameters: {
      genevaSlots: slots,
      genevaCenterDistMM: centerDist,
      genevaCrankRadiusMM: geneva.crankRadiusMm,
      genevaPinDiaMM: pinDia,
    },
  };
}

// ---------------------------------------------------------------------------
// ISO 4308 Wire-Rope Hoist & Sheave Bending Fatigue
// ---------------------------------------------------------------------------

export type HoistPresetId = 'overhead-5t-m5' | 'dockside-12t-m6' | 'workshop-2t-m3';

export interface HoistPreset {
  readonly id: HoistPresetId;
  readonly label: string;
  readonly input: WireRopeHoistInput;
}

export const ROPE_CONSTRUCTION_OPTIONS: readonly {
  readonly value: WireRopeConstruction;
  readonly label: string;
}[] = [
  { value: '6x19', label: '6×19 Standard Hoist' },
  { value: '6x37', label: '6×37 Extra Flexible' },
  { value: '8x19', label: '8×19 Elevator / Flexible' },
  { value: '6x7', label: '6×7 Coarse Haulage' },
];

export const CRANE_DUTY_OPTIONS: readonly {
  readonly value: CraneDutyGroup;
  readonly label: string;
}[] = [
  { value: 'M3', label: 'M3 Light Duty (Zp 3.55)' },
  { value: 'M5', label: 'M5 Medium Industrial (Zp 4.5)' },
  { value: 'M6', label: 'M6 Heavy Cycle (Zp 5.6)' },
  { value: 'M7', label: 'M7 Severe Mill (Zp 7.1)' },
];

export const HOIST_PRESETS: readonly HoistPreset[] = [
  {
    id: 'overhead-5t-m5',
    label: '5-Tonne Overhead Crane (4-Part M5)',
    input: {
      ropeDiameterMm: 14,
      construction: '6x37',
      loadMassKg: 5000,
      partsOfLine: 4,
      sheavePitchDiameterMm: 315,
      drumPitchDiameterMm: 280,
      dutyGroup: 'M5',
      hookSpeedMs: 0.16,
    },
  },
  {
    id: 'dockside-12t-m6',
    label: '12-Tonne Container Hoist (4-Part M6)',
    input: {
      ropeDiameterMm: 22,
      construction: '6x37',
      loadMassKg: 12000,
      partsOfLine: 4,
      sheavePitchDiameterMm: 520,
      drumPitchDiameterMm: 460,
      dutyGroup: 'M6',
      hookSpeedMs: 0.25,
    },
  },
  {
    id: 'workshop-2t-m3',
    label: '2-Tonne Workshop Monorail (2-Part M3)',
    input: {
      ropeDiameterMm: 10,
      construction: '6x19',
      loadMassKg: 2000,
      partsOfLine: 2,
      sheavePitchDiameterMm: 200,
      drumPitchDiameterMm: 180,
      dutyGroup: 'M3',
      hookSpeedMs: 0.12,
    },
  },
];

export function getHoistPreset(id: HoistPresetId): HoistPreset {
  return HOIST_PRESETS.find(p => p.id === id) ?? HOIST_PRESETS[0];
}

export function evaluateHoistPanel(input: WireRopeHoistInput): WireRopeHoistResult {
  return analyzeWireRopeHoist(input);
}
