import {
  computeAntennaRadiationPattern,
  runFdtdEmiSimulation,
  type AntennaRadiation3DResult,
  type FdtdEmiResult,
} from '@barocss/gpu';

export type Fdtd2dPresetId =
  | 'wifi-245-gasket'
  | 'ble-245-open-slot'
  | 'ism-580-rogers';

export interface Fdtd2dPreset {
  readonly id: Fdtd2dPresetId;
  readonly label: string;
  readonly frequencyGHz: number;
  readonly slotLengthMM: number;
  readonly gasketSplits: number;
  readonly patchLengthMM: number;
  readonly patchWidthMM: number;
  readonly substrateHeightMM: number;
  readonly permittivityEr: number;
}

export const FDTD_2D_PRESETS: readonly Fdtd2dPreset[] = [
  {
    id: 'wifi-245-gasket',
    label: '2.45 GHz Slotted Box + Patch',
    frequencyGHz: 2.45,
    slotLengthMM: 36,
    gasketSplits: 2,
    patchLengthMM: 28.8,
    patchWidthMM: 37.2,
    substrateHeightMM: 1.6,
    permittivityEr: 4.4,
  },
  {
    id: 'ble-245-open-slot',
    label: '2.45 GHz Open Vent (Leakage)',
    frequencyGHz: 2.45,
    slotLengthMM: 52,
    gasketSplits: 0,
    patchLengthMM: 28.8,
    patchWidthMM: 37.2,
    substrateHeightMM: 1.6,
    permittivityEr: 4.4,
  },
  {
    id: 'ism-580-rogers',
    label: '5.8 GHz Rogers RO4003C Patch',
    frequencyGHz: 5.8,
    slotLengthMM: 24,
    gasketSplits: 3,
    patchLengthMM: 13.4,
    patchWidthMM: 17.8,
    substrateHeightMM: 0.81,
    permittivityEr: 3.55,
  },
];

export interface Fdtd2dAntennaInput {
  readonly presetId: Fdtd2dPresetId;
  readonly frequencyGHz: number;
  readonly slotLengthMM: number;
  readonly gasketSplits: number;
  readonly permittivityEr: number;
}

export const FDTD_2D_DEFAULTS: Fdtd2dAntennaInput = {
  presetId: FDTD_2D_PRESETS[0].id,
  frequencyGHz: FDTD_2D_PRESETS[0].frequencyGHz,
  slotLengthMM: FDTD_2D_PRESETS[0].slotLengthMM,
  gasketSplits: FDTD_2D_PRESETS[0].gasketSplits,
  permittivityEr: FDTD_2D_PRESETS[0].permittivityEr,
};

export interface Fdtd2dAntennaSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly fdtd: FdtdEmiResult | null;
  readonly antenna: AntennaRadiation3DResult | null;
  readonly polarSvg: string;
}

export function getFdtd2dPreset(id: Fdtd2dPresetId): Fdtd2dPreset {
  return FDTD_2D_PRESETS.find((p) => p.id === id) ?? FDTD_2D_PRESETS[0];
}

function buildFdtdPolarSvg(
  fdtd: FdtdEmiResult,
  antenna: AntennaRadiation3DResult,
): string {
  const W = 280;
  const H = 124;
  const cx = 68;
  const cy = 66;
  const R = 38;
  const angles = fdtd.azimuthPattern.anglesDeg;
  const gains = fdtd.azimuthPattern.gainDbi;
  const minG = Math.min(...gains, -20);
  const maxG = Math.max(...gains, 1);
  const span = Math.max(1, maxG - minG);

  const pts = angles
    .map((deg, i) => {
      const rad = (deg * Math.PI) / 180;
      const norm = 0.2 + 0.8 * ((gains[i] - minG) / span);
      const r = norm * R;
      return `${(cx + Math.cos(rad) * r).toFixed(1)},${(cy - Math.sin(rad) * r).toFixed(1)}`;
    })
    .join(' ');

  const worst = fdtd.leakageHotspots[0];
  const sevColor =
    worst?.severity === 'critical'
      ? '#ef4444'
      : worst?.severity === 'moderate'
        ? '#f59e0b'
        : '#22c55e';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">2D YEE-FDTD EMI · PATCH PATTERN</text>`,
    `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#334155" stroke-width="1"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${(R * 0.5).toFixed(1)}" fill="none" stroke="#1e293b" stroke-width="1" stroke-dasharray="2 2"/>`,
    pts
      ? `<polygon points="${pts}" fill="#38bdf8" fill-opacity="0.24" stroke="#38bdf8" stroke-width="1.5"/>`
      : '',
    `<circle cx="${cx}" cy="${cy}" r="2" fill="#e2e8f0"/>`,
    `<text x="126" y="42" fill="#38bdf8" font-family="monospace" font-size="8.5" font-weight="700">SE ${fdtd.shieldingEffectivenessDb.toFixed(1)} dB</text>`,
    `<text x="126" y="56" fill="#cbd5e1" font-family="monospace" font-size="7.5">Patch Gain ${antenna.peakGainDbi.toFixed(2)} dBi</text>`,
    `<text x="126" y="70" fill="#94a3b8" font-family="monospace" font-size="7.5">E/H HPBW ${antenna.hpbwEPlaneDeg.toFixed(0)}/${antenna.hpbwHPlaneDeg.toFixed(0)} deg</text>`,
    `<text x="126" y="88" fill="${sevColor}" font-family="monospace" font-size="7.5" font-weight="700">Slot: ${(worst?.severity ?? 'low').toUpperCase()} (${(worst?.wavelengthFraction ?? 0).toFixed(2)}L)</text>`,
    `<text x="126" y="102" fill="#94a3b8" font-family="monospace" font-size="7.5">${fdtd.nx}x${fdtd.ny} Yee · dt=${fdtd.dtPs.toFixed(2)} ps</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateFdtd2dAntennaPanel(
  input: Fdtd2dAntennaInput,
): Fdtd2dAntennaSummary {
  try {
    const preset = getFdtd2dPreset(input.presetId);
    const freqGHz = Math.max(0.5, Math.min(12, input.frequencyGHz));
    const slotLen = Math.max(4, Math.min(70, input.slotLengthMM));
    const splits = Math.max(0, Math.min(8, Math.round(input.gasketSplits)));
    const er = Math.max(1.5, Math.min(12, input.permittivityEr));

    const fdtd = runFdtdEmiSimulation({
      nx: 52,
      ny: 52,
      cellSizeMM: 2.5,
      pmlCells: 8,
      frequencyGHz: freqGHz,
      steps: 96,
      enclosure: {
        centerXMM: 65,
        centerYMM: 65,
        widthMM: 56,
        heightMM: 44,
        wallThicknessMM: 4,
        slots: [
          {
            id: 'vent-east',
            wall: 'east',
            centerOffsetMM: 0,
            lengthMM: slotLen,
            gasketSplits: splits,
          },
        ],
      },
      probeMM: [108, 65],
    });

    const antenna = computeAntennaRadiationPattern(
      {
        lengthMM: preset.patchLengthMM,
        widthMM: preset.patchWidthMM,
        substrateHeightMM: preset.substrateHeightMM,
        permittivityEr: er,
        targetFrequencyGHz: freqGHz,
      },
      13,
      24,
    );

    const polarSvg = buildFdtdPolarSvg(fdtd, antenna);
    return { valid: true, fdtd, antenna, polarSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      fdtd: null,
      antenna: null,
      polarSvg: '',
    };
  }
}
