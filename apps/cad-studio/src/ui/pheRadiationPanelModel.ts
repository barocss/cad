import {
  analyzePlateHeatExchanger,
  solveGrayEnclosureRadiosity,
  viewFactorCoaxialDisks,
  viewFactorParallelRectangles,
  type ChevronAngleDeg,
  type GrayEnclosureRadiosityResult,
  type PlateHeatExchangerInput,
  type PlateHeatExchangerResult,
} from '@barocss/cad-cae/multiphysics';

// ---------------------------------------------------------------------------
// Chevron Plate-and-Frame Heat Exchanger (PHE)
// ---------------------------------------------------------------------------

export type PhePresetId = 'district-water-60deg' | 'oil-cooler-45deg' | 'glycol-chiller-30deg';

export interface PhePreset {
  readonly id: PhePresetId;
  readonly label: string;
  readonly input: PlateHeatExchangerInput;
}

export const PHE_CHEVRON_OPTIONS: readonly {
  readonly value: ChevronAngleDeg;
  readonly label: string;
}[] = [
  { value: 60, label: '60° Hard Thermal (High U)' },
  { value: 45, label: '45° Mixed Chevron (Balanced)' },
  { value: 30, label: '30° Soft Hydraulic (Low ΔP)' },
];

export const PHE_PRESETS: readonly PhePreset[] = [
  {
    id: 'district-water-60deg',
    label: 'District Heating Water-to-Water (60° SS316L)',
    input: {
      plateWidthM: 0.45,
      plateLengthM: 1.1,
      channelSpacingMM: 3.0,
      plateThicknessMM: 0.6,
      plateThermalConductivityWPerMK: 16.0,
      chevronAngleDeg: 60,
      activePlateCount: 60,
      passesPerSide: 1,
      hotStream: {
        massFlowKgPerS: 8.5,
        inletTempC: 85,
        outletTempC: 55,
        densityKgPerM3: 978,
        specificHeatJPerKgK: 4188,
        viscosityPaS: 4.0e-4,
        thermalConductivityWPerMK: 0.66,
      },
      coldStream: {
        massFlowKgPerS: 9.0,
        inletTempC: 35,
        densityKgPerM3: 988,
        specificHeatJPerKgK: 4180,
        viscosityPaS: 5.5e-4,
        thermalConductivityWPerMK: 0.64,
      },
    },
  },
  {
    id: 'oil-cooler-45deg',
    label: 'Hydraulic Oil-to-Water Cooler (45° Mixed)',
    input: {
      plateWidthM: 0.35,
      plateLengthM: 0.85,
      channelSpacingMM: 4.0,
      plateThicknessMM: 0.6,
      plateThermalConductivityWPerMK: 16.0,
      chevronAngleDeg: 45,
      activePlateCount: 48,
      passesPerSide: 1,
      hotStream: {
        massFlowKgPerS: 4.0,
        inletTempC: 70,
        outletTempC: 48,
        densityKgPerM3: 860,
        specificHeatJPerKgK: 2050,
        viscosityPaS: 1.8e-2,
        thermalConductivityWPerMK: 0.14,
      },
      coldStream: {
        massFlowKgPerS: 5.5,
        inletTempC: 25,
        densityKgPerM3: 995,
        specificHeatJPerKgK: 4182,
        viscosityPaS: 8.0e-4,
        thermalConductivityWPerMK: 0.61,
      },
    },
  },
  {
    id: 'glycol-chiller-30deg',
    label: 'Titanium Seawater / Glycol Chiller (30°)',
    input: {
      plateWidthM: 0.50,
      plateLengthM: 1.25,
      channelSpacingMM: 3.5,
      plateThicknessMM: 0.5,
      plateThermalConductivityWPerMK: 21.9,
      chevronAngleDeg: 30,
      activePlateCount: 70,
      passesPerSide: 1,
      hotStream: {
        massFlowKgPerS: 10.0,
        inletTempC: 28,
        outletTempC: 16,
        densityKgPerM3: 1035,
        specificHeatJPerKgK: 3650,
        viscosityPaS: 2.2e-3,
        thermalConductivityWPerMK: 0.45,
      },
      coldStream: {
        massFlowKgPerS: 12.0,
        inletTempC: 10,
        densityKgPerM3: 1025,
        specificHeatJPerKgK: 3990,
        viscosityPaS: 1.3e-3,
        thermalConductivityWPerMK: 0.59,
      },
    },
  },
];

export function getPhePreset(id: PhePresetId): PhePreset {
  return PHE_PRESETS.find(p => p.id === id) ?? PHE_PRESETS[0];
}

export function evaluatePhePanel(input: PlateHeatExchangerInput): PlateHeatExchangerResult {
  return analyzePlateHeatExchanger(input);
}

// ---------------------------------------------------------------------------
// Hottel/Howell Radiation View Factors & 3-Surface Gray Diffuse Enclosure
// ---------------------------------------------------------------------------

export type RadGeometryKind = 'parallel-plates' | 'coaxial-disks';

export interface RadiationEnclosureInput {
  readonly geometry: RadGeometryKind;
  /** Width/diameter characteristic size D (m). */
  readonly sizeM: number;
  /** Separation distance L (m). */
  readonly distanceM: number;
  /** Hot emitter temperature T1 (K). */
  readonly hotTempK: number;
  /** Cold receiver temperature T2 (K). */
  readonly coldTempK: number;
  /** Hot emitter emissivity eps1 (0..1). */
  readonly hotEmissivity: number;
  /** Cold receiver emissivity eps2 (0..1). */
  readonly coldEmissivity: number;
}

export type RadPresetId = 'vacuum-furnace-plates' | 'wafer-rtp-disks' | 'cryo-shield-disks';

export interface RadPreset {
  readonly id: RadPresetId;
  readonly label: string;
  readonly input: RadiationEnclosureInput;
}

export const RAD_PRESETS: readonly RadPreset[] = [
  {
    id: 'vacuum-furnace-plates',
    label: 'Vacuum Heat-Treat Furnace (Parallel Plates)',
    input: {
      geometry: 'parallel-plates',
      sizeM: 0.6,
      distanceM: 0.35,
      hotTempK: 1173,
      coldTempK: 473,
      hotEmissivity: 0.85,
      coldEmissivity: 0.65,
    },
  },
  {
    id: 'wafer-rtp-disks',
    label: '300 mm Wafer RTP Chamber (Coaxial Disks)',
    input: {
      geometry: 'coaxial-disks',
      sizeM: 0.3,
      distanceM: 0.12,
      hotTempK: 1050,
      coldTempK: 550,
      hotEmissivity: 0.9,
      coldEmissivity: 0.7,
    },
  },
  {
    id: 'cryo-shield-disks',
    label: 'Cryogenic MLI Radiation Shield (Low-ε Disks)',
    input: {
      geometry: 'coaxial-disks',
      sizeM: 0.5,
      distanceM: 0.08,
      hotTempK: 300,
      coldTempK: 77,
      hotEmissivity: 0.08,
      coldEmissivity: 0.05,
    },
  },
];

export function getRadPreset(id: RadPresetId): RadPreset {
  return RAD_PRESETS.find(p => p.id === id) ?? RAD_PRESETS[0];
}

export interface RadiationEnclosureEvaluation {
  readonly viewFactorF12: number;
  readonly radiosity: GrayEnclosureRadiosityResult;
  readonly hotHeatRateW: number;
  readonly reradiatingWallTempK: number;
}

export function evaluateRadiationEnclosurePanel(
  input: RadiationEnclosureInput,
): RadiationEnclosureEvaluation {
  const D = Math.max(0.02, input.sizeM);
  const L = Math.max(0.01, input.distanceM);

  let a1: number;
  let a3: number;
  let f12: number;

  if (input.geometry === 'parallel-plates') {
    a1 = D * D;
    a3 = 4 * D * L;
    f12 = viewFactorParallelRectangles(D, D, L);
  } else {
    const r = D * 0.5;
    a1 = Math.PI * r * r;
    a3 = Math.PI * D * L;
    f12 = viewFactorCoaxialDisks(r, r, L);
  }

  const f13 = Math.max(0, 1 - f12);
  const f31 = (a1 / a3) * f13;
  const f32 = f31;
  const f33 = Math.max(0, 1 - f31 - f32);

  const radiosity = solveGrayEnclosureRadiosity(
    [
      { id: 'hot', areaM2: a1, emissivity: input.hotEmissivity, temperatureK: input.hotTempK },
      { id: 'cold', areaM2: a1, emissivity: input.coldEmissivity, temperatureK: input.coldTempK },
      { id: 'wall', areaM2: a3, emissivity: 0.5, netHeatRateW: 0 },
    ],
    [
      [0, f12, f13],
      [f12, 0, f13],
      [f31, f32, f33],
    ],
  );

  return {
    viewFactorF12: f12,
    radiosity,
    hotHeatRateW: radiosity.surfaces[0].netHeatRateW,
    reradiatingWallTempK: radiosity.surfaces[2].temperatureK,
  };
}
