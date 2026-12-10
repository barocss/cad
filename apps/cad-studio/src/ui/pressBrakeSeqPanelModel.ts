import {
  lookupMaterialKFactor,
  simulateBendSequence,
  type BendProcessKind,
  type BendSequenceFlange,
  type BendSequenceSimulationResult,
  type MaterialKFactorResult,
  type PressBrakeToolingSpec,
  type SheetMaterialGrade,
} from '@barocss/cad-sheet';

export type BrakePresetId = 'deep-electronics-box' | 'narrow-u-channel' | 'flanged-chassis';
export type BendOrderPresetId = 'long-first' | 'short-first' | 'auto-recommended';

export interface BrakeEnclosurePreset {
  readonly id: BrakePresetId;
  readonly label: string;
  readonly summary: string;
  readonly material: SheetMaterialGrade;
  readonly process: BendProcessKind;
  readonly thicknessMM: number;
  readonly bendRadiusMM: number;
  readonly bendAngleDeg: number;
  readonly baseWidthMM: number;
  readonly baseDepthMM: number;
  readonly flanges: readonly BendSequenceFlange[];
  readonly tooling: PressBrakeToolingSpec;
}

export interface PressBrakeEvalInput {
  readonly presetId: BrakePresetId;
  readonly orderId: BendOrderPresetId;
  readonly material: SheetMaterialGrade;
  readonly process: BendProcessKind;
  readonly thicknessMM: number;
  readonly bendRadiusMM: number;
  readonly bendAngleDeg: number;
  readonly punchHeightMM: number;
  readonly punchBodyWidthMM: number;
  readonly gooseneckReliefMM: number;
}

export interface PressBrakeEvalResult {
  readonly kLookup: MaterialKFactorResult;
  readonly simulation: BendSequenceSimulationResult;
  readonly activeOrder: readonly string[];
  readonly preset: BrakeEnclosurePreset;
}

export const SHEET_MATERIAL_GRADE_OPTIONS: readonly {
  readonly value: SheetMaterialGrade;
  readonly label: string;
}[] = [
  { value: 'aluminum-5052', label: 'Al 5052-H32 (Formable)' },
  { value: 'aluminum-6061', label: 'Al 6061-T6 (Structural)' },
  { value: 'mild-steel-crs', label: 'Mild Steel CRS (1008/1018)' },
  { value: 'stainless-304', label: 'Stainless 304 (Austenitic)' },
  { value: 'copper-c110', label: 'Copper C110 (Bus/Shield)' },
];

export const BEND_PROCESS_OPTIONS: readonly {
  readonly value: BendProcessKind;
  readonly label: string;
}[] = [
  { value: 'air-bending', label: 'Air Bending (V-Die)' },
  { value: 'bottoming', label: 'Bottoming' },
  { value: 'coining', label: 'Coining (High Tonnage)' },
];

export const BEND_ORDER_OPTIONS: readonly {
  readonly value: BendOrderPresetId;
  readonly label: string;
}[] = [
  { value: 'short-first', label: 'Short Sides First (L/R → F/B)' },
  { value: 'long-first', label: 'Long Sides First (F/B → L/R)' },
  { value: 'auto-recommended', label: 'Auto Recommended Order' },
];

export const BRAKE_ENCLOSURE_PRESETS: readonly BrakeEnclosurePreset[] = [
  {
    id: 'deep-electronics-box',
    label: 'Electronics Box (140×80 · 42 mm Wall)',
    summary: '4-wall IP54 enclosure checking gooseneck throat clearance vs return lips',
    material: 'aluminum-5052',
    process: 'air-bending',
    thicknessMM: 1.5,
    bendRadiusMM: 2.0,
    bendAngleDeg: 90,
    baseWidthMM: 140,
    baseDepthMM: 80,
    flanges: [
      { id: 'front', side: 'front', heightMM: 42, angleDeg: 90, returnLipMM: 12 },
      { id: 'back', side: 'back', heightMM: 42, angleDeg: 90, returnLipMM: 12 },
      { id: 'left', side: 'left', heightMM: 42, angleDeg: 90 },
      { id: 'right', side: 'right', heightMM: 42, angleDeg: 90 },
    ],
    tooling: {
      punchHeightMM: 110,
      punchBodyWidthMM: 52,
      gooseneckReliefMM: 18,
      dieOpeningMM: 12,
    },
  },
  {
    id: 'narrow-u-channel',
    label: 'Tight Rail Channel (180×48 · Deep Lips)',
    summary: 'Narrow steel chassis where straight punches trap inside opposing return lips',
    material: 'mild-steel-crs',
    process: 'air-bending',
    thicknessMM: 2.0,
    bendRadiusMM: 2.5,
    bendAngleDeg: 90,
    baseWidthMM: 180,
    baseDepthMM: 48,
    flanges: [
      { id: 'front', side: 'front', heightMM: 38, angleDeg: 90, returnLipMM: 14 },
      { id: 'back', side: 'back', heightMM: 38, angleDeg: 90, returnLipMM: 14 },
      { id: 'left', side: 'left', heightMM: 35, angleDeg: 90 },
      { id: 'right', side: 'right', heightMM: 35, angleDeg: 90 },
    ],
    tooling: {
      punchHeightMM: 95,
      punchBodyWidthMM: 45,
      gooseneckReliefMM: 12,
      dieOpeningMM: 16,
    },
  },
  {
    id: 'flanged-chassis',
    label: 'Stainless Rack Tray (220×160 · 55 mm)',
    summary: 'Heavy 304 stainless 1U/2U chassis bent with bottoming tooling',
    material: 'stainless-304',
    process: 'bottoming',
    thicknessMM: 1.6,
    bendRadiusMM: 2.4,
    bendAngleDeg: 90,
    baseWidthMM: 220,
    baseDepthMM: 160,
    flanges: [
      { id: 'front', side: 'front', heightMM: 55, angleDeg: 90, returnLipMM: 15 },
      { id: 'back', side: 'back', heightMM: 55, angleDeg: 90, returnLipMM: 15 },
      { id: 'left', side: 'left', heightMM: 55, angleDeg: 90 },
      { id: 'right', side: 'right', heightMM: 55, angleDeg: 90 },
    ],
    tooling: {
      punchHeightMM: 125,
      punchBodyWidthMM: 56,
      gooseneckReliefMM: 22,
      dieOpeningMM: 14,
    },
  },
];

const SHORT_FIRST_ORDER: readonly string[] = ['left', 'right', 'front', 'back'];
const LONG_FIRST_ORDER: readonly string[] = ['front', 'back', 'left', 'right'];

export function getBrakePreset(id: BrakePresetId): BrakeEnclosurePreset {
  return BRAKE_ENCLOSURE_PRESETS.find((p) => p.id === id) ?? BRAKE_ENCLOSURE_PRESETS[0];
}

export function evaluatePressBrakePanel(input: PressBrakeEvalInput): PressBrakeEvalResult {
  const preset = getBrakePreset(input.presetId);
  const kLookup = lookupMaterialKFactor(
    input.material,
    Math.max(0.2, input.thicknessMM),
    Math.max(0, input.bendRadiusMM),
    Math.max(15, Math.min(165, input.bendAngleDeg)),
    input.process,
  );

  const tooling: PressBrakeToolingSpec = {
    punchHeightMM: Math.max(30, input.punchHeightMM),
    punchBodyWidthMM: Math.max(10, input.punchBodyWidthMM),
    gooseneckReliefMM: Math.max(0, input.gooseneckReliefMM),
    dieOpeningMM: preset.tooling.dieOpeningMM,
  };

  const enclosure = {
    baseWidthMM: preset.baseWidthMM,
    baseDepthMM: preset.baseDepthMM,
    flanges: preset.flanges,
  };

  const initialOrder = input.orderId === 'long-first' ? LONG_FIRST_ORDER : SHORT_FIRST_ORDER;
  const firstRun = simulateBendSequence(enclosure, initialOrder, tooling);
  if (input.orderId === 'auto-recommended') {
    const recRun = simulateBendSequence(enclosure, firstRun.recommendedOrder, tooling);
    return {
      kLookup,
      simulation: recRun,
      activeOrder: firstRun.recommendedOrder,
      preset,
    };
  }

  return {
    kLookup,
    simulation: firstRun,
    activeOrder: initialOrder,
    preset,
  };
}
