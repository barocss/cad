import {
  analyzePolymerViscoelasticWlf,
  analyzeWireDrawingSachs,
  type PolymerViscoelasticWlfInput,
  type PolymerViscoelasticWlfResult,
  type WireDrawingSachsInput,
  type WireDrawingSachsResult,
} from '@barocss/cad-cae/manufacturing';

// ---------------------------------------------------------------------------
// Metal Forming Axisymmetric Wire Drawing (Sachs Slab + Optimal Die Angle)
// ---------------------------------------------------------------------------

export type WireDrawingPresetId = 'copper-magnet-wire' | 'high-carbon-spring-wire' | 'al-ec-conductor';

export interface WireDrawingPreset {
  readonly id: WireDrawingPresetId;
  readonly label: string;
  readonly input: WireDrawingSachsInput;
}

export const WIRE_DRAWING_PRESETS: readonly WireDrawingPreset[] = [
  {
    id: 'copper-magnet-wire',
    label: 'EC Copper Magnet Wire (Ø3.2 → 2.6 mm)',
    input: {
      entryDiameterMm: 3.2,
      exitDiameterMm: 2.6,
      dieSemiAngleDeg: 8,
      frictionCoeffMu: 0.06,
      meanFlowStressMpa: 260,
      exitYieldStrengthMpa: 310,
      backTensionStressMpa: 15,
      exitWireSpeedMPerS: 12,
    },
  },
  {
    id: 'high-carbon-spring-wire',
    label: 'High-Carbon Music Spring Wire (Ø5.5 → 4.6 mm)',
    input: {
      entryDiameterMm: 5.5,
      exitDiameterMm: 4.6,
      dieSemiAngleDeg: 7,
      frictionCoeffMu: 0.05,
      meanFlowStressMpa: 920,
      exitYieldStrengthMpa: 1080,
      backTensionStressMpa: 40,
      exitWireSpeedMPerS: 6,
    },
  },
  {
    id: 'al-ec-conductor',
    label: '1350-H19 Aluminum Conductor (Ø9.5 → 7.8 mm)',
    input: {
      entryDiameterMm: 9.5,
      exitDiameterMm: 7.8,
      dieSemiAngleDeg: 9,
      frictionCoeffMu: 0.07,
      meanFlowStressMpa: 135,
      exitYieldStrengthMpa: 165,
      backTensionStressMpa: 10,
      exitWireSpeedMPerS: 15,
    },
  },
];

export function getWireDrawingPreset(id: WireDrawingPresetId): WireDrawingPreset {
  return WIRE_DRAWING_PRESETS.find(p => p.id === id) ?? WIRE_DRAWING_PRESETS[0];
}

export function evaluateWireDrawingPanel(input: WireDrawingSachsInput): WireDrawingSachsResult {
  return analyzeWireDrawingSachs(input);
}

// ---------------------------------------------------------------------------
// Polymer Viscoelasticity WLF Time-Temperature Superposition & Zener DMA
// ---------------------------------------------------------------------------

export type PolymerWlfPresetId = 'pmma-optical-lens' | 'epdm-damper-rubber' | 'polycarbonate-housing';

export interface PolymerWlfPreset {
  readonly id: PolymerWlfPresetId;
  readonly label: string;
  readonly input: PolymerViscoelasticWlfInput;
}

export const POLYMER_WLF_PRESETS: readonly PolymerWlfPreset[] = [
  {
    id: 'pmma-optical-lens',
    label: 'PMMA Optical Polymer (Tg=105 °C)',
    input: {
      rubberyModulusMpa: 12,
      glassyModulusMpa: 3100,
      referenceRelaxationTimeS: 10,
      referenceTempC: 105,
      operatingTempC: 118,
      wlfC1: 17.44,
      wlfC2K: 51.6,
      evaluationTimeS: 1.0,
      dmaFrequencyHz: 10,
    },
  },
  {
    id: 'epdm-damper-rubber',
    label: 'EPDM Vibration Damper (Tg=-50 °C)',
    input: {
      rubberyModulusMpa: 4.5,
      glassyModulusMpa: 1800,
      referenceRelaxationTimeS: 50,
      referenceTempC: -50,
      operatingTempC: -32,
      wlfC1: 17.44,
      wlfC2K: 51.6,
      evaluationTimeS: 0.5,
      dmaFrequencyHz: 50,
    },
  },
  {
    id: 'polycarbonate-housing',
    label: 'Polycarbonate Structural Creep (Tg=147 °C)',
    input: {
      rubberyModulusMpa: 18,
      glassyModulusMpa: 2350,
      referenceRelaxationTimeS: 20,
      referenceTempC: 147,
      operatingTempC: 155,
      wlfC1: 17.44,
      wlfC2K: 51.6,
      evaluationTimeS: 5.0,
      dmaFrequencyHz: 1,
    },
  },
];

export function getPolymerWlfPreset(id: PolymerWlfPresetId): PolymerWlfPreset {
  return POLYMER_WLF_PRESETS.find(p => p.id === id) ?? POLYMER_WLF_PRESETS[0];
}

export function evaluatePolymerWlfPanel(
  input: PolymerViscoelasticWlfInput,
): PolymerViscoelasticWlfResult {
  return analyzePolymerViscoelasticWlf(input);
}
