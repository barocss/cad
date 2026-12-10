import {
  SHIELD_METAL_PRESETS,
  analyzeEnclosureShielding,
  evaluateMicrostripLine,
  evaluateStripline,
  type EmiFieldMode,
  type EnclosureShieldingResult,
  type ShieldMetalPresetId,
  type TransmissionLineResult,
} from '@barocss/cad-cae/multiphysics';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface RfLinePreset {
  readonly id: string;
  readonly label: string;
  readonly topology: 'microstrip' | 'stripline';
  readonly traceWidthMM: number;
  readonly dielectricMM: number;
  readonly relativePermittivity: number;
  readonly lossTangent: number;
  readonly frequencyGHz: number;
}

export interface EmiEnclosurePreset {
  readonly id: string;
  readonly label: string;
  readonly metal: ShieldMetalPresetId;
  readonly fieldMode: EmiFieldMode;
  readonly frequencyMHz: number;
  readonly wallThicknessMM: number;
  readonly slotLengthMM: number;
  readonly slotCount: number;
  readonly ventApertureMM: number;
  readonly ventDepthMM: number;
  readonly targetSeDb: number;
}

export const RF_TOPOLOGY_OPTIONS: readonly SelectOption<'microstrip' | 'stripline'>[] = [
  { value: 'microstrip', label: 'Outer-Layer Microstrip (Hammerstad-Jensen)' },
  { value: 'stripline', label: 'Inner-Layer Symmetric Stripline' },
];

export const RF_LINE_PRESETS: readonly RfLinePreset[] = [
  {
    id: 'fr4-50ohm-microstrip',
    label: '50 Ω FR-4 Microstrip (4-Layer · 1 GHz)',
    topology: 'microstrip',
    traceWidthMM: 0.36,
    dielectricMM: 0.2,
    relativePermittivity: 4.3,
    lossTangent: 0.02,
    frequencyGHz: 1.0,
  },
  {
    id: 'rogers-24ghz-radar',
    label: '50 Ω Rogers 4350B Radar (24 GHz)',
    topology: 'microstrip',
    traceWidthMM: 0.54,
    dielectricMM: 0.254,
    relativePermittivity: 3.48,
    lossTangent: 0.0037,
    frequencyGHz: 24.0,
  },
  {
    id: 'inner-stripline-10ghz',
    label: '50 Ω High-Speed Stripline (10 GHz)',
    topology: 'stripline',
    traceWidthMM: 0.17,
    dielectricMM: 0.45,
    relativePermittivity: 3.8,
    lossTangent: 0.009,
    frequencyGHz: 10.0,
  },
];

export const EMI_METAL_OPTIONS: readonly SelectOption<ShieldMetalPresetId>[] = [
  { value: 'aluminum', label: 'Aluminum 6061 Chassis' },
  { value: 'copper', label: 'Annealed Copper Enclosure' },
  { value: 'mild-steel', label: 'Mild Steel (μr = 300)' },
  { value: 'stainless-304', label: 'Stainless 304 Sheet' },
  { value: 'mu-metal', label: 'Mu-Metal Low-Freq Magnetic' },
];

export const EMI_FIELD_OPTIONS: readonly SelectOption<EmiFieldMode>[] = [
  { value: 'plane-wave', label: 'Far-Field Plane Wave (377 Ω)' },
  { value: 'near-electric', label: 'Near-Field Electric (High-Z)' },
  { value: 'near-magnetic', label: 'Near-Field Magnetic (Low-Z)' },
];

export const EMI_ENCLOSURE_PRESETS: readonly EmiEnclosurePreset[] = [
  {
    id: 'avionics-al-box',
    label: 'Avionics Al Box (1 GHz · 12 mm Seam + Honeycomb)',
    metal: 'aluminum',
    fieldMode: 'plane-wave',
    frequencyMHz: 1000,
    wallThicknessMM: 2.0,
    slotLengthMM: 12,
    slotCount: 2,
    ventApertureMM: 3.2,
    ventDepthMM: 12.7,
    targetSeDb: 20,
  },
  {
    id: 'ev-inverter-steel',
    label: 'EV Inverter Housing (100 MHz · 25 mm Gasket Seam)',
    metal: 'mild-steel',
    fieldMode: 'near-magnetic',
    frequencyMHz: 100,
    wallThicknessMM: 1.5,
    slotLengthMM: 25,
    slotCount: 1,
    ventApertureMM: 4.0,
    ventDepthMM: 16.0,
    targetSeDb: 30,
  },
  {
    id: 'rf-shield-can',
    label: 'PCB Copper Shield Can (5.8 GHz · 6 mm Slot)',
    metal: 'copper',
    fieldMode: 'plane-wave',
    frequencyMHz: 5800,
    wallThicknessMM: 0.3,
    slotLengthMM: 6,
    slotCount: 1,
    ventApertureMM: 2.0,
    ventDepthMM: 6.0,
    targetSeDb: 12,
  },
];

export const EMI_MECHANISM_LABELS: Readonly<
  Record<EnclosureShieldingResult['governingMechanism'], string>
> = {
  'solid-wall': 'Solid Wall',
  'slot-aperture': 'Slot Seam',
  'waveguide-vent': 'Vent Array',
};

export function runRfTransmissionLineCalc(input: {
  readonly topology: 'microstrip' | 'stripline';
  readonly traceWidthMM: number;
  readonly dielectricMM: number;
  readonly relativePermittivity: number;
  readonly lossTangent: number;
  readonly frequencyGHz: number;
}): TransmissionLineResult {
  if (input.topology === 'stripline') {
    return evaluateStripline({
      traceWidthMM: Math.max(0.05, input.traceWidthMM),
      planeSeparationMM: Math.max(0.1, input.dielectricMM),
      relativePermittivity: Math.max(1.0, input.relativePermittivity),
      lossTangent: Math.max(0, input.lossTangent),
      frequencyGHz: Math.max(0.05, input.frequencyGHz),
    });
  }
  return evaluateMicrostripLine({
    traceWidthMM: Math.max(0.05, input.traceWidthMM),
    substrateHeightMM: Math.max(0.05, input.dielectricMM),
    relativePermittivity: Math.max(1.0, input.relativePermittivity),
    lossTangent: Math.max(0, input.lossTangent),
    frequencyGHz: Math.max(0.05, input.frequencyGHz),
  });
}

export function runEmiEnclosureShieldingCalc(input: {
  readonly metal: ShieldMetalPresetId;
  readonly fieldMode: EmiFieldMode;
  readonly frequencyMHz: number;
  readonly wallThicknessMM: number;
  readonly slotLengthMM: number;
  readonly slotCount: number;
  readonly ventApertureMM: number;
  readonly ventDepthMM: number;
  readonly targetSeDb: number;
}): EnclosureShieldingResult {
  return analyzeEnclosureShielding({
    solidWall: {
      material: SHIELD_METAL_PRESETS[input.metal],
      frequencyHz: Math.max(1e3, input.frequencyMHz * 1e6),
      thicknessMM: Math.max(0.05, input.wallThicknessMM),
      fieldMode: input.fieldMode,
      sourceDistanceM: input.fieldMode === 'plane-wave' ? undefined : 0.1,
    },
    slots:
      input.slotLengthMM > 0
        ? [{ maxLengthMM: input.slotLengthMM, count: Math.max(1, Math.round(input.slotCount)) }]
        : undefined,
    waveguideVents:
      input.ventApertureMM > 0 && input.ventDepthMM > 0
        ? [
            {
              cellShape: 'hexagonal',
              cellApertureMM: input.ventApertureMM,
              cellDepthMM: input.ventDepthMM,
              cellCount: 36,
            },
          ]
        : undefined,
    targetShieldingDB: Math.max(0, input.targetSeDb),
  });
}
