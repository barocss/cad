import {
  analyzeFractureAndParisGrowth,
  evaluateVariableAmplitudeFatigue,
  type FractureCrackGeometryKind,
  type FractureParisGrowthResult,
  type MeanStressCorrectionKind,
  type VariableAmplitudeFatigueResult,
} from '@barocss/cad-cae/structural';

export interface FatigueAlloyPreset {
  readonly id: string;
  readonly label: string;
  readonly ultimateStrengthMPa: number;
  readonly basquinStrengthCoeffMPa: number;
  readonly basquinExponentB: number;
  readonly enduranceLimitMPa: number;
  readonly fractureToughnessMPaSqrtM: number;
  readonly parisC_MPerCycle: number;
  readonly parisExponentM: number;
  readonly thresholdDeltaK_MPaSqrtM: number;
}

export interface LoadSpectrumPreset {
  readonly id: string;
  readonly label: string;
  readonly stressHistoryMPa: readonly number[];
}

export const FATIGUE_ALLOY_PRESETS: readonly FatigueAlloyPreset[] = [
  {
    id: 'al-6061-t6',
    label: 'Aluminum 6061-T6',
    ultimateStrengthMPa: 310,
    basquinStrengthCoeffMPa: 620,
    basquinExponentB: -0.095,
    enduranceLimitMPa: 96,
    fractureToughnessMPaSqrtM: 29,
    parisC_MPerCycle: 1.5e-11,
    parisExponentM: 3.3,
    thresholdDeltaK_MPaSqrtM: 3.0,
  },
  {
    id: 'steel-4140',
    label: 'Alloy Steel 4140 QT',
    ultimateStrengthMPa: 1020,
    basquinStrengthCoeffMPa: 1550,
    basquinExponentB: -0.085,
    enduranceLimitMPa: 420,
    fractureToughnessMPaSqrtM: 85,
    parisC_MPerCycle: 6.9e-12,
    parisExponentM: 3.0,
    thresholdDeltaK_MPaSqrtM: 5.5,
  },
  {
    id: 'ti-6al-4v',
    label: 'Titanium Ti-6Al-4V',
    ultimateStrengthMPa: 950,
    basquinStrengthCoeffMPa: 1480,
    basquinExponentB: -0.09,
    enduranceLimitMPa: 450,
    fractureToughnessMPaSqrtM: 75,
    parisC_MPerCycle: 1.0e-11,
    parisExponentM: 3.1,
    thresholdDeltaK_MPaSqrtM: 4.5,
  },
] as const;

export const LOAD_SPECTRUM_PRESETS: readonly LoadSpectrumPreset[] = [
  {
    id: 'gust-overload',
    label: 'Aero Gust + Overload',
    stressHistoryMPa: [20, 145, 40, 185, 10, 130, 55, 165, 25, 110, 35, 195, 15],
  },
  {
    id: 'vibratory-block',
    label: 'Machinery Vibratory',
    stressHistoryMPa: [-40, 110, -25, 135, -50, 95, -15, 150, -30, 120, -45, 105],
  },
  {
    id: 'automotive-chassis',
    label: 'Chassis Bump Spectrum',
    stressHistoryMPa: [0, 120, 30, 210, -10, 155, 45, 140, 15, 175, 20, 95, 0],
  },
] as const;

export const CRACK_GEOMETRY_OPTIONS: readonly {
  readonly value: FractureCrackGeometryKind;
  readonly label: string;
}[] = [
  { value: 'single-edge-crack', label: 'Single-Edge Crack' },
  { value: 'semi-elliptical-surface', label: 'Semi-Elliptical Surface' },
  { value: 'finite-center-crack', label: 'Finite Center Crack' },
  { value: 'infinite-center-crack', label: 'Infinite Center Crack' },
] as const;

export const MEAN_STRESS_OPTIONS: readonly {
  readonly value: MeanStressCorrectionKind;
  readonly label: string;
}[] = [
  { value: 'goodman', label: 'Modified Goodman' },
  { value: 'gerber', label: 'Gerber Parabolic' },
  { value: 'morrow', label: 'Morrow Mean' },
  { value: 'none', label: 'None (S-N Raw)' },
] as const;

export interface FatigueFractureInput {
  readonly alloyId: string;
  readonly spectrumId: string;
  readonly scaleFactor: number;
  readonly meanStressCorrection: MeanStressCorrectionKind;
  readonly crackGeometry: FractureCrackGeometryKind;
  readonly initialCrackMM: number;
  readonly plateWidthMM: number;
  readonly cyclicMaxStressMPa: number;
}

export interface FatigueFractureReport {
  readonly alloy: FatigueAlloyPreset;
  readonly fatigue: VariableAmplitudeFatigueResult;
  readonly fracture: FractureParisGrowthResult;
}

/** Run ASTM E1049 Rainflow Fatigue + Paris Law Crack-Growth Fracture analysis. */
export function runFatigueAndFractureAnalysis(input: FatigueFractureInput): FatigueFractureReport {
  const alloy = FATIGUE_ALLOY_PRESETS.find((a) => a.id === input.alloyId) ?? FATIGUE_ALLOY_PRESETS[0];
  const spectrum =
    LOAD_SPECTRUM_PRESETS.find((s) => s.id === input.spectrumId) ?? LOAD_SPECTRUM_PRESETS[0];
  const scale = Math.max(0.2, input.scaleFactor);
  const scaledHistory = spectrum.stressHistoryMPa.map((v) => v * scale);

  const fatigue = evaluateVariableAmplitudeFatigue({
    stressHistoryMPa: scaledHistory,
    ultimateStrengthMPa: alloy.ultimateStrengthMPa,
    basquinStrengthCoeffMPa: alloy.basquinStrengthCoeffMPa,
    basquinExponentB: alloy.basquinExponentB,
    enduranceLimitMPa: alloy.enduranceLimitMPa,
    meanStressCorrection: input.meanStressCorrection,
  });

  const fracture = analyzeFractureAndParisGrowth({
    crackGeometry: input.crackGeometry,
    initialCrackLengthMM: Math.max(0.05, input.initialCrackMM),
    plateWidthMM: Math.max(5, input.plateWidthMM),
    maxStressMPa: Math.max(5, input.cyclicMaxStressMPa),
    minStressMPa: 0,
    fractureToughnessMPaSqrtM: alloy.fractureToughnessMPaSqrtM,
    parisC_MPerCycle: alloy.parisC_MPerCycle,
    parisExponentM: alloy.parisExponentM,
    thresholdDeltaK_MPaSqrtM: alloy.thresholdDeltaK_MPaSqrtM,
  });

  return { alloy, fatigue, fracture };
}

/** Render a Cobalt SVG Paris crack-growth curve a(N) from a0 to critical crack length a_c. */
export function buildParisCrackGrowthSvg(fracture: FractureParisGrowthResult): string {
  const pts = fracture.growthCurve;
  const w = 260;
  const h = 108;
  const padL = 36;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  if (pts.length < 2 || fracture.crackArrestedBelowThreshold || fracture.immediateFracture) {
    const note = fracture.immediateFracture
      ? 'Immediate unstable fracture (KI >= KIc)'
      : 'Crack arrested below ΔK_th';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect x="0" y="0" width="${w}" height="${h}" rx="4" fill="#141820" /><text x="${w / 2}" y="${h / 2 + 3}" text-anchor="middle" fill="#94a3b8" font-size="10" font-family="ui-monospace,monospace">${note}</text></svg>`;
  }

  const maxN = Math.max(1, pts[pts.length - 1].cycles);
  const minA = pts[0].crackLengthMM;
  const maxA = Math.max(minA + 0.1, fracture.criticalCrackLengthMM, pts[pts.length - 1].crackLengthMM);

  const px = (n: number) => padL + (n / maxN) * plotW;
  const py = (a: number) => padT + (1 - (a - minA) / (maxA - minA)) * plotH;

  const polyline = pts.map((p) => `${px(p.cycles).toFixed(1)},${py(p.crackLengthMM).toFixed(1)}`).join(' ');
  const critY = py(fracture.criticalCrackLengthMM).toFixed(1);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" rx="4" fill="#141820" />`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${h - padB}" stroke="#2d3646" stroke-width="1" />`,
    `<line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="#2d3646" stroke-width="1" />`,
    `<line x1="${padL}" y1="${critY}" x2="${w - padR}" y2="${critY}" stroke="#f87171" stroke-width="1" stroke-dasharray="3 2" />`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${polyline}" />`,
    `<text x="${padL - 4}" y="${padT + 4}" text-anchor="end" fill="#f87171" font-size="8.5" font-family="ui-monospace,monospace">ac ${maxA.toFixed(1)}</text>`,
    `<text x="${padL - 4}" y="${h - padB}" text-anchor="end" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${minA.toFixed(1)} mm</text>`,
    `<text x="${padL}" y="${h - 6}" text-anchor="start" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">0 cyc</text>`,
    `<text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${formatCycleCount(maxN)} cyc</text>`,
    `</svg>`,
  ].join('');
}

/** Format large cycle counts concisely (`∞`, `1.2e6`, `42.5k`, `850`). */
export function formatCycleCount(n: number): string {
  if (!Number.isFinite(n)) return '∞ (Safe)';
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}
