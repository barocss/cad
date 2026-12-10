import {
  analyzeBearingLifeIso281,
  analyzeBoltedJoint,
  analyzeGearPairAgma,
  type AgmaGearMaterialId,
  type AgmaGearPairResult,
  type BoltedJointResult,
  type Iso281BearingLifeResult,
  type Iso281BearingType,
  type IsoBoltPropertyClass,
  type IsoMetricThreadSize,
} from '@barocss/cad-cae/mechanical';
import {
  analyzeHeatSinkFinArray,
  optimizeHeatSinkFinCount,
  type HeatSinkFinArrayResult,
  type HeatSinkFinOptimizationResult,
  type HeatSinkMaterialId,
} from '@barocss/cad-cae/multiphysics';

export interface CalcOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface ClampedMaterialPreset {
  readonly id: string;
  readonly label: string;
  readonly elasticModulusMPa: number;
  readonly bearingLimitMPa: number;
}

export const BOLT_THREAD_OPTIONS: readonly IsoMetricThreadSize[] = [
  'M3',
  'M4',
  'M5',
  'M6',
  'M8',
  'M10',
  'M12',
  'M16',
  'M20',
] as const;

export const BOLT_CLASS_OPTIONS: readonly IsoBoltPropertyClass[] = [
  '4.6',
  '5.8',
  '8.8',
  '9.8',
  '10.9',
  '12.9',
] as const;

export const CLAMPED_MATERIAL_PRESETS: readonly ClampedMaterialPreset[] = [
  { id: 'al6061', label: 'Aluminum 6061 (69 GPa)', elasticModulusMPa: 69_000, bearingLimitMPa: 276 },
  { id: 'steel', label: 'Carbon Steel (207 GPa)', elasticModulusMPa: 207_000, bearingLimitMPa: 450 },
  { id: 'cast-iron', label: 'Cast Iron (110 GPa)', elasticModulusMPa: 110_000, bearingLimitMPa: 350 },
  { id: 'titanium', label: 'Titanium Ti-6Al-4V (114 GPa)', elasticModulusMPa: 114_000, bearingLimitMPa: 880 },
] as const;

export const HEATSINK_MATERIAL_OPTIONS: readonly CalcOption<HeatSinkMaterialId>[] = [
  { value: 'aluminum-6063', label: 'Al 6063-T5 (200 W/m·K)' },
  { value: 'aluminum-6061', label: 'Al 6061-T6 (167 W/m·K)' },
  { value: 'copper-c110', label: 'Copper C110 (390 W/m·K)' },
  { value: 'magnesium-az91d', label: 'Magnesium AZ91D (72 W/m·K)' },
] as const;

export const CONVECTION_MODE_OPTIONS: readonly CalcOption<'natural' | 'forced'>[] = [
  { value: 'forced', label: 'Forced Airflow' },
  { value: 'natural', label: 'Natural Convection' },
] as const;

export const AGMA_GEAR_MATERIAL_OPTIONS: readonly CalcOption<AgmaGearMaterialId>[] = [
  { value: 'through-hardened-steel-350hb', label: 'Steel 350 HB (Through-Hard.)' },
  { value: 'carburized-steel-grade1', label: 'Carburized Steel (Grade 1)' },
  { value: 'carburized-steel-grade2', label: 'Carburized Steel (Grade 2)' },
  { value: 'nitrided-alloy-steel', label: 'Nitrided Alloy Steel' },
  { value: 'through-hardened-steel-250hb', label: 'Steel 250 HB' },
  { value: 'ductile-iron-100-70-03', label: 'Ductile Iron 100-70-03' },
  { value: 'phosphor-bronze', label: 'Phosphor Bronze' },
  { value: 'acetal-pom', label: 'Acetal / POM Polymer' },
] as const;

export interface Iso281BearingPreset {
  readonly id: string;
  readonly label: string;
  readonly bearingType: Iso281BearingType;
  readonly dynamicC_kN: number;
  readonly staticC0_kN: number;
  readonly defaultFrN: number;
  readonly defaultFaN: number;
  readonly defaultRpm: number;
}

export const ISO281_BEARING_TYPE_OPTIONS: readonly CalcOption<Iso281BearingType>[] = [
  { value: 'deep-groove-ball', label: 'Deep-Groove Ball (p = 3.0)' },
  { value: 'angular-contact-ball', label: 'Angular-Contact Ball (p = 3.0)' },
  { value: 'cylindrical-roller', label: 'Cylindrical Roller (p = 10/3)' },
  { value: 'tapered-roller', label: 'Tapered Roller (p = 10/3)' },
  { value: 'spherical-roller', label: 'Spherical Roller (p = 10/3)' },
] as const;

export const ISO281_BEARING_PRESETS: readonly Iso281BearingPreset[] = [
  {
    id: '6205',
    label: '6205 Deep-Groove (25×52×15)',
    bearingType: 'deep-groove-ball',
    dynamicC_kN: 14.8,
    staticC0_kN: 7.8,
    defaultFrN: 1800,
    defaultFaN: 350,
    defaultRpm: 1500,
  },
  {
    id: '6208',
    label: '6208 Deep-Groove (40×80×18)',
    bearingType: 'deep-groove-ball',
    dynamicC_kN: 30.7,
    staticC0_kN: 19.0,
    defaultFrN: 3600,
    defaultFaN: 800,
    defaultRpm: 1200,
  },
  {
    id: '7206B',
    label: '7206B Angular-Contact (30×62×16)',
    bearingType: 'angular-contact-ball',
    dynamicC_kN: 22.5,
    staticC0_kN: 14.6,
    defaultFrN: 2400,
    defaultFaN: 1600,
    defaultRpm: 2400,
  },
  {
    id: 'NU206',
    label: 'NU206 Cylindrical Roller (30×62×16)',
    bearingType: 'cylindrical-roller',
    dynamicC_kN: 44.0,
    staticC0_kN: 36.5,
    defaultFrN: 5200,
    defaultFaN: 0,
    defaultRpm: 1800,
  },
  {
    id: '30206',
    label: '30206 Tapered Roller (30×62×17.25)',
    bearingType: 'tapered-roller',
    dynamicC_kN: 43.0,
    staticC0_kN: 44.0,
    defaultFrN: 4500,
    defaultFaN: 2200,
    defaultRpm: 1200,
  },
] as const;

export const ISO281_RELIABILITY_OPTIONS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 0.9, label: '90% (L10, a1 = 1.00)' },
  { value: 0.95, label: '95% (L5, a1 = 0.64)' },
  { value: 0.98, label: '98% (L2, a1 = 0.37)' },
  { value: 0.99, label: '99% (L1, a1 = 0.25)' },
] as const;

export interface Iso281BearingCalcInput {
  readonly bearingType: Iso281BearingType;
  readonly dynamicC_kN: number;
  readonly staticC0_kN: number;
  readonly radialLoadN: number;
  readonly axialLoadN: number;
  readonly rpm: number;
  readonly reliability: number;
  readonly aIso: number;
}

export interface AgmaGearCalcInput {
  readonly normalModuleMM: number;
  readonly pinionTeeth: number;
  readonly gearTeeth: number;
  readonly faceWidthMM: number;
  readonly helixAngleDeg: number;
  readonly pinionRpm: number;
  readonly transmittedPowerW: number;
  readonly material: AgmaGearMaterialId;
}

export interface BoltedJointCalcInput {
  readonly thread: IsoMetricThreadSize;
  readonly propertyClass: IsoBoltPropertyClass;
  readonly materialPresetId: string;
  readonly plateThicknessMM: number;
  readonly axialLoadN: number;
  readonly shearLoadN: number;
  readonly jointType: 'reusable' | 'permanent';
}

export interface HeatSinkCalcInput {
  readonly material: HeatSinkMaterialId;
  readonly baseWidthMM: number;
  readonly baseLengthMM: number;
  readonly baseThicknessMM: number;
  readonly finHeightMM: number;
  readonly finThicknessMM: number;
  readonly finCount: number;
  readonly convectionMode: 'natural' | 'forced';
  readonly airVelocityMPerS: number;
  readonly heatLoadW: number;
  readonly ambientTempC: number;
}

/** Run VDI 2230 / Shigley bolted joint analysis for two clamped plates of equal thickness. */
export function runBoltedJointCalculation(input: BoltedJointCalcInput): BoltedJointResult {
  const mat =
    CLAMPED_MATERIAL_PRESETS.find((m) => m.id === input.materialPresetId) ??
    CLAMPED_MATERIAL_PRESETS[0];
  const halfT = Math.max(1, input.plateThicknessMM / 2);
  return analyzeBoltedJoint({
    thread: input.thread,
    propertyClass: input.propertyClass,
    jointType: input.jointType,
    layers: [
      {
        name: 'Top Plate',
        thicknessMM: halfT,
        elasticModulusMPa: mat.elasticModulusMPa,
        bearingLimitMPa: mat.bearingLimitMPa,
      },
      {
        name: 'Bottom Plate',
        thicknessMM: halfT,
        elasticModulusMPa: mat.elasticModulusMPa,
        bearingLimitMPa: mat.bearingLimitMPa,
      },
    ],
    externalAxialLoadMaxN: Math.max(0, input.axialLoadN),
    transverseShearLoadN: Math.max(0, input.shearLoadN),
  });
}

/** Analyze a plate-fin heatsink array at the specified fin count. */
export function runHeatSinkCalculation(input: HeatSinkCalcInput): HeatSinkFinArrayResult {
  return analyzeHeatSinkFinArray({
    finKind: 'plate',
    baseWidthMM: Math.max(10, input.baseWidthMM),
    baseLengthMM: Math.max(10, input.baseLengthMM),
    baseThicknessMM: Math.max(1, input.baseThicknessMM),
    finHeightMM: Math.max(2, input.finHeightMM),
    finThicknessMM: Math.max(0.5, input.finThicknessMM),
    finCount: Math.max(2, Math.round(input.finCount)),
    material: input.material,
    convectionMode: input.convectionMode,
    ...(input.convectionMode === 'forced'
      ? { airVelocityMPerS: Math.max(0.2, input.airVelocityMPerS) }
      : {}),
    heatLoadW: Math.max(0.5, input.heatLoadW),
    ambientTempC: input.ambientTempC,
  });
}

/** Optimize heatsink fin count to minimize thermal resistance R_theta_SA. */
export function runHeatSinkOptimization(input: HeatSinkCalcInput): HeatSinkFinOptimizationResult {
  return optimizeHeatSinkFinCount({
    baseWidthMM: Math.max(10, input.baseWidthMM),
    baseLengthMM: Math.max(10, input.baseLengthMM),
    baseThicknessMM: Math.max(1, input.baseThicknessMM),
    finHeightMM: Math.max(2, input.finHeightMM),
    finThicknessMM: Math.max(0.5, input.finThicknessMM),
    material: input.material,
    convectionMode: input.convectionMode,
    ...(input.convectionMode === 'forced'
      ? { airVelocityMPerS: Math.max(0.2, input.airVelocityMPerS) }
      : {}),
    heatLoadW: Math.max(0.5, input.heatLoadW),
    ambientTempC: input.ambientTempC,
  });
}

/** Build a Cobalt-themed SVG chart plotting Thermal Resistance R_th (K/W) vs Fin Count. */
export function buildHeatSinkSweepSvg(opt: HeatSinkFinOptimizationResult): string {
  const pts = opt.sweep;
  const w = 260;
  const h = 108;
  const padL = 36;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  if (pts.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"></svg>`;
  }

  const minX = pts[0].finCount;
  const maxX = pts[pts.length - 1].finCount;
  const rs = pts.map((p) => p.thermalResistanceSA_CPerW);
  const minY = Math.min(...rs);
  const maxY = Math.max(...rs);
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1e-4, maxY - minY);

  const px = (x: number) => padL + ((x - minX) / spanX) * plotW;
  const py = (y: number) => padT + (1 - (y - minY) / spanY) * plotH;

  const polyline = pts
    .map((p) => `${px(p.finCount).toFixed(1)},${py(p.thermalResistanceSA_CPerW).toFixed(1)}`)
    .join(' ');
  const optX = px(opt.optimalFinCount).toFixed(1);
  const optY = py(opt.optimalResult.thermalResistanceSA_CPerW).toFixed(1);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" rx="4" fill="#141820" />`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${h - padB}" stroke="#2d3646" stroke-width="1" />`,
    `<line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="#2d3646" stroke-width="1" />`,
    `<line x1="${optX}" y1="${padT}" x2="${optX}" y2="${h - padB}" stroke="#34d399" stroke-width="1" stroke-dasharray="3 2" />`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${polyline}" />`,
    `<circle cx="${optX}" cy="${optY}" r="3.4" fill="#34d399" />`,
    `<text x="${padL - 4}" y="${padT + 4}" text-anchor="end" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${maxY.toFixed(2)}</text>`,
    `<text x="${padL - 4}" y="${h - padB}" text-anchor="end" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${minY.toFixed(2)}</text>`,
    `<text x="${padL}" y="${h - 6}" text-anchor="start" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${minX} fins</text>`,
    `<text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">Opt ${opt.optimalFinCount} fins (K/W)</text>`,
    `</svg>`,
  ].join('');
}

/** Run AGMA 2001-D04 spur/helical gear pair bending & pitting rating calculation. */
export function runAgmaGearCalculation(input: AgmaGearCalcInput): AgmaGearPairResult {
  return analyzeGearPairAgma({
    normalModuleMM: Math.max(0.5, input.normalModuleMM),
    pinionTeeth: Math.max(10, Math.round(input.pinionTeeth)),
    gearTeeth: Math.max(12, Math.round(input.gearTeeth)),
    faceWidthMM: Math.max(3, input.faceWidthMM),
    helixAngleDeg: Math.max(0, Math.min(35, input.helixAngleDeg)),
    pinionRpm: Math.max(10, input.pinionRpm),
    transmittedPowerW: Math.max(10, input.transmittedPowerW),
    pinionMaterial: input.material,
    gearMaterial: input.material,
  });
}

/** Run ISO 281:2007 rolling-element bearing basic (L10/L10h) and modified (Lna/Lnah) life calculation. */
export function runIso281BearingCalculation(input: Iso281BearingCalcInput): Iso281BearingLifeResult {
  return analyzeBearingLifeIso281({
    bearingType: input.bearingType,
    dynamicLoadRatingC_N: Math.max(100, input.dynamicC_kN * 1000),
    staticLoadRatingC0_N: Math.max(100, input.staticC0_kN * 1000),
    radialLoadN: Math.max(1, input.radialLoadN),
    axialLoadN: Math.max(0, input.axialLoadN),
    rpm: Math.max(1, input.rpm),
    reliability: Math.min(0.999, Math.max(0.9, input.reliability)),
    lifeModificationFactorAiso: Math.max(0.1, Math.min(50, input.aIso)),
  });
}

/** Format bearing operating hours compactly for inspector metric cards. */
export function formatBearingHours(hours: number): string {
  if (!Number.isFinite(hours)) return '∞';
  if (hours >= 100_000) return `${(hours / 1000).toFixed(0)}k h`;
  if (hours >= 10_000) return `${(hours / 1000).toFixed(1)}k h`;
  return `${Math.round(hours).toLocaleString('en-US')} h`;
}

/** Format safety factor cleanly (handles Infinity for zero-load cases). */
export function formatSafetyFactor(sf: number): string {
  if (!Number.isFinite(sf)) return '∞';
  return `${sf.toFixed(2)}×`;
}
