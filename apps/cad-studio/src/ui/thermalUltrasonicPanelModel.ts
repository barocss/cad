import {
  analyzeInductionHeating,
  analyzeSteelHardenabilityGrossmann,
  analyzeUltrasonicHorn,
  type InductionHeatingInput,
  type InductionHeatingResult,
  type SteelHardenabilityGrossmannInput,
  type SteelHardenabilityGrossmannResult,
  type UltrasonicHornAlloy,
  type UltrasonicHornInput,
  type UltrasonicHornProfile,
  type UltrasonicHornResult,
} from '@barocss/cad-cae/manufacturing';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type UltrasonicHornPresetId =
  | 'ti-20khz-catenoidal'
  | 'ti-20khz-exponential'
  | 'al-20khz-stepped'
  | 'd2-40khz-micro';

export interface UltrasonicHornPreset {
  readonly id: UltrasonicHornPresetId;
  readonly label: string;
  readonly input: UltrasonicHornInput;
}

export const ULTRASONIC_PROFILE_OPTIONS: readonly {
  readonly value: UltrasonicHornProfile;
  readonly label: string;
}[] = [
  { value: 'catenoidal', label: 'Catenoidal (Balanced)' },
  { value: 'exponential', label: 'Exponential (Smooth)' },
  { value: 'stepped', label: 'Stepped (Max Gain)' },
];

export const ULTRASONIC_ALLOY_OPTIONS: readonly {
  readonly value: UltrasonicHornAlloy;
  readonly label: string;
}[] = [
  { value: 'ti-6al-4v', label: 'Ti-6Al-4V (450 MPa)' },
  { value: 'al-7075', label: 'Al 7075-T6 (160 MPa)' },
  { value: 'steel-d2', label: 'D2 Tool Steel (520 MPa)' },
];

export const ULTRASONIC_HORN_PRESETS: readonly UltrasonicHornPreset[] = [
  {
    id: 'ti-20khz-catenoidal',
    label: '20 kHz Ti-6Al-4V Catenoidal Welder',
    input: {
      profile: 'catenoidal',
      alloy: 'ti-6al-4v',
      frequencyHz: 20_000,
      inputDiameterMm: 50,
      outputDiameterMm: 20,
      inputAmplitudeUm: 14,
      stressConcentrationKt: 1.0,
    },
  },
  {
    id: 'ti-20khz-exponential',
    label: '20 kHz Ti-6Al-4V Exponential Booster',
    input: {
      profile: 'exponential',
      alloy: 'ti-6al-4v',
      frequencyHz: 20_000,
      inputDiameterMm: 48,
      outputDiameterMm: 24,
      inputAmplitudeUm: 16,
      stressConcentrationKt: 1.0,
    },
  },
  {
    id: 'al-20khz-stepped',
    label: '20 kHz Al-7075 Stepped High-Gain',
    input: {
      profile: 'stepped',
      alloy: 'al-7075',
      frequencyHz: 20_000,
      inputDiameterMm: 40,
      outputDiameterMm: 22,
      inputAmplitudeUm: 7,
      stressConcentrationKt: 1.5,
    },
  },
  {
    id: 'd2-40khz-micro',
    label: '40 kHz D2 Steel Micro-Bonding Horn',
    input: {
      profile: 'catenoidal',
      alloy: 'steel-d2',
      frequencyHz: 40_000,
      inputDiameterMm: 28,
      outputDiameterMm: 10,
      inputAmplitudeUm: 5,
      stressConcentrationKt: 1.0,
    },
  },
];

export function getUltrasonicHornPreset(id: UltrasonicHornPresetId): UltrasonicHornPreset {
  return ULTRASONIC_HORN_PRESETS.find(p => p.id === id) ?? ULTRASONIC_HORN_PRESETS[0];
}

export interface HornProfilePoint {
  readonly zMm: number;
  readonly rMm: number;
}

export interface UltrasonicHornEvaluation {
  readonly result: UltrasonicHornResult;
  readonly contour: readonly HornProfilePoint[];
}

export function sampleUltrasonicHornContour(
  input: UltrasonicHornInput,
  result: UltrasonicHornResult,
  samples = 32,
): HornProfilePoint[] {
  const r1 = input.inputDiameterMm * 0.5;
  const r2 = input.outputDiameterMm * 0.5;
  const L = result.resonantLengthMm;
  const N = r1 / r2;

  if (input.profile === 'stepped') {
    const zNode = result.nodalPlaneFromInputMm;
    const filletHalf = Math.min(4, L * 0.04, Math.max(1.2, (r1 - r2) * 0.25));
    const zA = Math.max(2, zNode - filletHalf);
    const zB = Math.min(L - 2, zNode + filletHalf);
    const pts: HornProfilePoint[] = [
      { zMm: 0, rMm: r1 },
      { zMm: zA, rMm: r1 },
    ];
    const filletSteps = 6;
    for (let i = 1; i < filletSteps; i++) {
      const t = i / filletSteps;
      const smooth = 0.5 - 0.5 * Math.cos(Math.PI * t);
      pts.push({
        zMm: zA + (zB - zA) * t,
        rMm: r1 + (r2 - r1) * smooth,
      });
    }
    pts.push({ zMm: zB, rMm: r2 }, { zMm: L, rMm: r2 });
    return pts;
  }

  const pts: HornProfilePoint[] = [];
  const count = Math.max(8, samples);
  const lnN = Math.log(N);
  const gamma = Math.acosh(Math.max(1.0001, N)) / L;

  for (let i = 0; i <= count; i++) {
    const frac = i / count;
    const z = frac * L;
    const r =
      input.profile === 'exponential'
        ? r1 * Math.exp(-(lnN / L) * z)
        : r2 * Math.cosh(gamma * (L - z));
    pts.push({ zMm: z, rMm: r });
  }
  return pts;
}

export function evaluateUltrasonicHornPanel(
  input: UltrasonicHornInput,
): UltrasonicHornEvaluation {
  const result = analyzeUltrasonicHorn(input);
  const contour = sampleUltrasonicHornContour(input, result, 32);
  return { result, contour };
}

/**
 * Builds a watertight 3D revolved StudioDoc for the tuned ultrasonic welding horn
 * (sonotrode) so engineers can inspect, dimension, or export the exact acoustic profile.
 */
export function buildUltrasonicHornStudioDoc(
  input: UltrasonicHornInput,
  result: UltrasonicHornResult,
): StudioDoc {
  const contour = sampleUltrasonicHornContour(input, result, 24);
  const L = Number(result.resonantLengthMm.toFixed(3));
  // Small 1.5 mm axial pilot bore keeps the revolved half-section strictly on x > 0
  // and matches standard transducer stud-mounting relief geometry.
  const rInner = Math.max(0.8, Math.min(2.0, input.outputDiameterMm * 0.12));

  const polygonPoints: [number, number][] = [
    [Number(rInner.toFixed(3)), 0],
    ...contour.map(pt => [Number(pt.rMm.toFixed(3)), Number(pt.zMm.toFixed(3))] as [number, number]),
    [Number(rInner.toFixed(3)), L],
  ];

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: polygonPoints,
  });
  doc = withNode(doc, {
    kind: 'revolve',
    sketch: 0,
    axis: 'y',
    origin: [0, 0],
    angle: 360,
  });
  return {
    ...doc,
    parameters: {
      sonotrodeFrequencyKHz: Number((input.frequencyHz / 1000).toFixed(2)),
      sonotrodeLengthMM: Number(result.resonantLengthMm.toFixed(2)),
      sonotrodeNodalPlaneMM: Number(result.nodalPlaneFromInputMm.toFixed(2)),
      sonotrodeInputDiaMM: input.inputDiameterMm,
      sonotrodeOutputDiaMM: input.outputDiameterMm,
    },
  };
}

// ---------------------------------------------------------------------------
// Electromagnetic Induction Heating Coil & Skin Depth
// ---------------------------------------------------------------------------

export type InductionPresetId =
  | 'forging-4140-billet'
  | 'shaft-4340-case-harden'
  | 'al6061-extrusion-billet';

export interface InductionHeatingPreset {
  readonly id: InductionPresetId;
  readonly label: string;
  readonly input: InductionHeatingInput;
}

export const INDUCTION_HEATING_PRESETS: readonly InductionHeatingPreset[] = [
  {
    id: 'forging-4140-billet',
    label: '4140 Steel Forging Billet (Through-Heat)',
    input: {
      material: {
        name: 'AISI 4140 Hot Steel (above Curie)',
        resistivityOhmM: 1.15e-6,
        relativePermeability: 1.0,
        densityKgPerM3: 7850,
        specificHeatJPerKgK: 650,
        emissivity: 0.78,
      },
      workpieceDiameterMM: 60,
      heatedLengthMM: 180,
      coilInnerDiameterMM: 76,
      frequencyHz: 3_000,
      initialTempC: 25,
      targetTempC: 1150,
      heatingTimeS: 45,
    },
  },
  {
    id: 'shaft-4340-case-harden',
    label: '4340 Drive Shaft (Case-Hardening)',
    input: {
      material: {
        name: 'AISI 4340 Ferromagnetic Steel',
        resistivityOhmM: 5.5e-7,
        relativePermeability: 15,
        densityKgPerM3: 7850,
        specificHeatJPerKgK: 560,
        emissivity: 0.72,
      },
      workpieceDiameterMM: 45,
      heatedLengthMM: 120,
      coilInnerDiameterMM: 55,
      frequencyHz: 30_000,
      initialTempC: 25,
      targetTempC: 880,
      heatingTimeS: 6,
    },
  },
  {
    id: 'al6061-extrusion-billet',
    label: 'Al 6061-T6 Extrusion Billet',
    input: {
      material: {
        name: 'Al 6061 Warm Billet',
        resistivityOhmM: 6.5e-8,
        relativePermeability: 1.0,
        densityKgPerM3: 2700,
        specificHeatJPerKgK: 960,
        emissivity: 0.25,
      },
      workpieceDiameterMM: 80,
      heatedLengthMM: 220,
      coilInnerDiameterMM: 98,
      frequencyHz: 1_000,
      initialTempC: 25,
      targetTempC: 480,
      heatingTimeS: 30,
    },
  },
];

export function getInductionPreset(id: InductionPresetId): InductionHeatingPreset {
  return INDUCTION_HEATING_PRESETS.find(p => p.id === id) ?? INDUCTION_HEATING_PRESETS[0];
}

export function evaluateInductionPanel(input: InductionHeatingInput): InductionHeatingResult {
  return analyzeInductionHeating(input);
}

// ---------------------------------------------------------------------------
// ASTM A255 Grossmann Steel Hardenability & Weldability Carbon Equivalent
// ---------------------------------------------------------------------------

export type JominyPresetId =
  | 'aisi-4140-oil'
  | 'aisi-4340-heavy'
  | 'aisi-1045-water'
  | 'en-s355-weldable';

export interface JominySteelPreset {
  readonly id: JominyPresetId;
  readonly label: string;
  readonly input: SteelHardenabilityGrossmannInput;
}

export const JOMINY_STEEL_PRESETS: readonly JominySteelPreset[] = [
  {
    id: 'aisi-4140-oil',
    label: 'AISI 4140 Cr-Mo Shaft (Agitated Oil)',
    input: {
      carbonPct: 0.40,
      manganesePct: 0.85,
      siliconPct: 0.25,
      nickelPct: 0.0,
      chromiumPct: 0.95,
      molybdenumPct: 0.20,
      astmGrainSize: 7,
      quenchSeverityHPerIn: 0.5,
      barDiameterMm: 50,
    },
  },
  {
    id: 'aisi-4340-heavy',
    label: 'AISI 4340 Ni-Cr-Mo Forging (Still Oil)',
    input: {
      carbonPct: 0.40,
      manganesePct: 0.70,
      siliconPct: 0.25,
      nickelPct: 1.80,
      chromiumPct: 0.80,
      molybdenumPct: 0.25,
      astmGrainSize: 7,
      quenchSeverityHPerIn: 0.35,
      barDiameterMm: 90,
    },
  },
  {
    id: 'aisi-1045-water',
    label: 'AISI 1045 Plain-C Bar (Agitated Water)',
    input: {
      carbonPct: 0.45,
      manganesePct: 0.75,
      siliconPct: 0.20,
      nickelPct: 0.0,
      chromiumPct: 0.0,
      molybdenumPct: 0.0,
      astmGrainSize: 7,
      quenchSeverityHPerIn: 1.5,
      barDiameterMm: 22,
    },
  },
  {
    id: 'en-s355-weldable',
    label: 'EN S355J2 Structural Plate (Weldable)',
    input: {
      carbonPct: 0.18,
      manganesePct: 1.25,
      siliconPct: 0.30,
      nickelPct: 0.0,
      chromiumPct: 0.0,
      molybdenumPct: 0.0,
      astmGrainSize: 8,
      quenchSeverityHPerIn: 1.0,
      barDiameterMm: 20,
    },
  },
];

export function getJominyPreset(id: JominyPresetId): JominySteelPreset {
  return JOMINY_STEEL_PRESETS.find(p => p.id === id) ?? JOMINY_STEEL_PRESETS[0];
}

export function evaluateJominyPanel(
  input: SteelHardenabilityGrossmannInput,
): SteelHardenabilityGrossmannResult {
  return analyzeSteelHardenabilityGrossmann(input);
}
