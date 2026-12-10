import {
  analyzeRandomVibrationMiles,
  computeShockResponseSpectrum,
  sizeShockIsolator,
  type PsdBreakpoint,
  type RandomVibrationMilesInput,
  type RandomVibrationMilesResult,
  type ShockIsolatorInput,
  type ShockIsolatorResult,
  type ShockPulseShape,
  type ShockSrsPointResult,
} from '@barocss/cad-cae/structural';

export type PsdProfilePresetId = 'nasa-gevs' | 'mil-std-810-truck' | 'navmat-p9492';
export type ShockPresetId = 'mil-drop-50g' | 'aerospace-pyro-200g' | 'rail-impact-30g';

export interface PsdProfilePreset {
  readonly id: PsdProfilePresetId;
  readonly label: string;
  readonly profile: readonly PsdBreakpoint[];
  readonly naturalFrequencyHz: number;
  readonly qualityFactorQ: number;
  readonly durationS: number;
  readonly stressPerGMpa: number;
  readonly snReferenceStressMpa: number;
}

export interface ShockPreset {
  readonly id: ShockPresetId;
  readonly label: string;
  readonly input: ShockIsolatorInput;
}

export interface ShockEvalSummary {
  readonly isolator: ShockIsolatorResult;
  readonly srsCurve: readonly ShockSrsPointResult[];
  readonly srsSvg: string;
}

const NASA_GEVS_PSD: readonly PsdBreakpoint[] = [
  { frequencyHz: 20, psdG2PerHz: 0.026 },
  { frequencyHz: 50, psdG2PerHz: 0.16 },
  { frequencyHz: 800, psdG2PerHz: 0.16 },
  { frequencyHz: 2000, psdG2PerHz: 0.026 },
] as const;

const MIL_STD_810_TRUCK_PSD: readonly PsdBreakpoint[] = [
  { frequencyHz: 10, psdG2PerHz: 0.015 },
  { frequencyHz: 40, psdG2PerHz: 0.015 },
  { frequencyHz: 500, psdG2PerHz: 0.00015 },
] as const;

const NAVMAT_P9492_PSD: readonly PsdBreakpoint[] = [
  { frequencyHz: 20, psdG2PerHz: 0.01 },
  { frequencyHz: 80, psdG2PerHz: 0.04 },
  { frequencyHz: 350, psdG2PerHz: 0.04 },
  { frequencyHz: 2000, psdG2PerHz: 0.007 },
] as const;

export const PSD_PROFILE_PRESETS: readonly PsdProfilePreset[] = [
  {
    id: 'nasa-gevs',
    label: 'NASA GEVS Qual (14.1 Grms, 20–2000 Hz)',
    profile: NASA_GEVS_PSD,
    naturalFrequencyHz: 185,
    qualityFactorQ: 12,
    durationS: 180,
    stressPerGMpa: 1.4,
    snReferenceStressMpa: 145,
  },
  {
    id: 'navmat-p9492',
    label: 'NAVMAT P-9492 Avionics (6.06 Grms)',
    profile: NAVMAT_P9492_PSD,
    naturalFrequencyHz: 140,
    qualityFactorQ: 10,
    durationS: 600,
    stressPerGMpa: 1.8,
    snReferenceStressMpa: 130,
  },
  {
    id: 'mil-std-810-truck',
    label: 'MIL-STD-810H Ground Truck (1.04 Grms)',
    profile: MIL_STD_810_TRUCK_PSD,
    naturalFrequencyHz: 45,
    qualityFactorQ: 8,
    durationS: 3600,
    stressPerGMpa: 2.5,
    snReferenceStressMpa: 120,
  },
] as const;

export const SHOCK_PULSE_SHAPE_OPTIONS: readonly { readonly value: ShockPulseShape; readonly label: string }[] = [
  { value: 'half-sine', label: 'Half-Sine Pulse' },
  { value: 'terminal-peak-sawtooth', label: 'Terminal-Peak Sawtooth' },
  { value: 'versed-sine', label: 'Versed-Sine (Haversine)' },
  { value: 'rectangular', label: 'Rectangular Pulse' },
] as const;

export const SHOCK_PRESETS: readonly ShockPreset[] = [
  {
    id: 'mil-drop-50g',
    label: 'MIL-STD-810 50g / 11 ms Half-Sine',
    input: {
      pulse: { shape: 'half-sine', peakAccelG: 50, durationMs: 11 },
      payloadMassKg: 12,
      dampingRatio: 0.12,
      maxTransmittedAccelG: 20,
      availableSwaySpaceMM: 60,
    },
  },
  {
    id: 'aerospace-pyro-200g',
    label: 'Avionics 200g / 2 ms Sawtooth',
    input: {
      pulse: { shape: 'terminal-peak-sawtooth', peakAccelG: 200, durationMs: 2 },
      payloadMassKg: 4.5,
      dampingRatio: 0.1,
      maxTransmittedAccelG: 40,
      availableSwaySpaceMM: 25,
    },
  },
  {
    id: 'rail-impact-30g',
    label: 'Transit Case 30g / 18 ms Versed-Sine',
    input: {
      pulse: { shape: 'versed-sine', peakAccelG: 30, durationMs: 18 },
      payloadMassKg: 28,
      dampingRatio: 0.15,
      maxTransmittedAccelG: 14,
      availableSwaySpaceMM: 65,
    },
  },
] as const;

const SRS_SAMPLE_FREQS_HZ: readonly number[] = [
  5, 8, 12, 18, 25, 35, 50, 75, 110, 160, 240, 360, 550, 800,
] as const;

export function getPsdPreset(id: PsdProfilePresetId): PsdProfilePreset {
  return PSD_PROFILE_PRESETS.find(p => p.id === id) ?? PSD_PROFILE_PRESETS[0];
}

export function getShockPreset(id: ShockPresetId): ShockPreset {
  return SHOCK_PRESETS.find(p => p.id === id) ?? SHOCK_PRESETS[0];
}

export function evaluateRandomVibPanel(input: RandomVibrationMilesInput): RandomVibrationMilesResult {
  return analyzeRandomVibrationMiles(input);
}

export function renderShockSrsSvg(
  curve: readonly ShockSrsPointResult[],
  selectedFnHz: number,
  transmittedPeakG: number,
  limitG: number,
): string {
  const width = 240;
  const height = 100;
  const padL = 28;
  const padR = 10;
  const padT = 12;
  const padB = 18;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const fMin = Math.log10(SRS_SAMPLE_FREQS_HZ[0]);
  const fMax = Math.log10(SRS_SAMPLE_FREQS_HZ[SRS_SAMPLE_FREQS_HZ.length - 1]);
  const maxG = Math.max(limitG * 1.25, ...curve.map(p => p.maximaxAccelG * 1.1));

  const sx = (f: number) =>
    padL + ((Math.log10(Math.max(SRS_SAMPLE_FREQS_HZ[0], f)) - fMin) / (fMax - fMin)) * plotW;
  const sy = (g: number) => padT + plotH - (Math.min(g, maxG) / maxG) * plotH;

  const poly = curve.map(p => `${sx(p.naturalFreqHz).toFixed(1)},${sy(p.maximaxAccelG).toFixed(1)}`).join(' ');
  const limY = sy(limitG);
  const opX = sx(selectedFnHz);
  const opY = sy(transmittedPeakG);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#14171c" rx="4"/>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${limY.toFixed(1)}" x2="${padL + plotW}" y2="${limY.toFixed(1)}" stroke="#f87171" stroke-width="0.9" stroke-dasharray="3,2"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${poly}"/>`,
    `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="3.2" fill="#3b82f6" stroke="#e2e8f0" stroke-width="1"/>`,
    `<text x="${padL + 3}" y="${padT + 8}" fill="#94a3b8" font-size="8" font-family="monospace">SRS Maximax (peak ${maxG.toFixed(0)} g)</text>`,
    `<text x="${padL}" y="${height - 4}" fill="#94a3b8" font-size="8" font-family="monospace">5 Hz</text>`,
    `<text x="${width - padR}" y="${height - 4}" fill="#94a3b8" font-size="8" font-family="monospace" text-anchor="end">800 Hz</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateShockSrsPanel(input: ShockIsolatorInput): ShockEvalSummary {
  const isolator = sizeShockIsolator(input);
  const srsCurve = computeShockResponseSpectrum(
    input.pulse,
    SRS_SAMPLE_FREQS_HZ,
    input.dampingRatio ?? 0.1,
  );
  const srsSvg = renderShockSrsSvg(
    srsCurve,
    isolator.selectedNaturalFreqHz,
    isolator.transmittedPeakAccelG,
    input.maxTransmittedAccelG,
  );
  return { isolator, srsCurve, srsSvg };
}
