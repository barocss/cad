import {
  analyticalShellEigenfrequencyHz,
  runLbmThermalCfdSimulation,
  solveMotorHousingModalAnalysis,
  traceLbmStreamlinesRk4,
  type LbmStreamline,
  type LbmThermalCfdResult,
  type MotorHousingModalResult,
  type MotorHousingModalSpec,
} from '@barocss/gpu';

export type LbmShellPresetId = 'ev-inverter' | 'servo-stator' | 'compact-blower';

export interface LbmShellPreset {
  readonly id: LbmShellPresetId;
  readonly label: string;
  readonly inletVelocityMPerS: number;
  readonly heatLoadW: number;
  readonly finCount: number;
  readonly seedCount: number;
  readonly shellRadiusMM: number;
  readonly shellWallMM: number;
  readonly ribMultiplier: number;
}

export const LBM_SHELL_PRESETS: readonly LbmShellPreset[] = [
  {
    id: 'ev-inverter',
    label: 'EV Inverter Duct + Stator',
    inletVelocityMPerS: 2.8,
    heatLoadW: 42,
    finCount: 6,
    seedCount: 10,
    shellRadiusMM: 85,
    shellWallMM: 6.5,
    ribMultiplier: 1.0,
  },
  {
    id: 'servo-stator',
    label: 'Ribbed Servo Housing',
    inletVelocityMPerS: 3.6,
    heatLoadW: 55,
    finCount: 8,
    seedCount: 12,
    shellRadiusMM: 64,
    shellWallMM: 5.0,
    ribMultiplier: 1.65,
  },
  {
    id: 'compact-blower',
    label: 'Compact Blower Shroud',
    inletVelocityMPerS: 1.8,
    heatLoadW: 24,
    finCount: 4,
    seedCount: 8,
    shellRadiusMM: 110,
    shellWallMM: 4.5,
    ribMultiplier: 1.25,
  },
];

export interface LbmShellInput {
  readonly presetId: LbmShellPresetId;
  readonly inletVelocityMPerS: number;
  readonly heatLoadW: number;
  readonly seedCount: number;
  readonly shellWallMM: number;
  readonly ribMultiplier: number;
}

export const LBM_SHELL_DEFAULTS: LbmShellInput = {
  presetId: LBM_SHELL_PRESETS[0].id,
  inletVelocityMPerS: LBM_SHELL_PRESETS[0].inletVelocityMPerS,
  heatLoadW: LBM_SHELL_PRESETS[0].heatLoadW,
  seedCount: LBM_SHELL_PRESETS[0].seedCount,
  shellWallMM: LBM_SHELL_PRESETS[0].shellWallMM,
  ribMultiplier: LBM_SHELL_PRESETS[0].ribMultiplier,
};

export interface ShellModeAnalyticalRow {
  readonly m: number;
  readonly n: number;
  readonly freqHz: number;
}

export interface LbmShellSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly cfd: LbmThermalCfdResult | null;
  readonly rk4Lines: readonly LbmStreamline[];
  readonly modal: MotorHousingModalResult | null;
  readonly analyticalModes: readonly ShellModeAnalyticalRow[];
  readonly combinedSvg: string;
}

export function getLbmShellPreset(id: LbmShellPresetId): LbmShellPreset {
  return LBM_SHELL_PRESETS.find((p) => p.id === id) ?? LBM_SHELL_PRESETS[0];
}

function buildLbmShellSvg(
  cfd: LbmThermalCfdResult,
  lines: readonly LbmStreamline[],
  modes: readonly ShellModeAnalyticalRow[],
): string {
  const W = 280;
  const H = 132;
  const ductX = 12;
  const ductY = 22;
  const ductW = 148;
  const ductH = 74;

  const streamlineEls = lines
    .map((ln) => {
      if (ln.points.length < 2) return '';
      const pts = ln.points
        .map(
          (p) =>
            `${(ductX + p.xNorm * ductW).toFixed(1)},${(ductY + (1 - p.yNorm) * ductH).toFixed(1)}`,
        )
        .join(' ');
      const endT = ln.points[ln.points.length - 1]?.tempC ?? 25;
      const stroke = endT > 45 ? '#ef4444' : endT > 34 ? '#f59e0b' : '#38bdf8';
      return `<polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="1.2" stroke-opacity="0.88"/>`;
    })
    .join('');

  const maxHz = Math.max(100, ...modes.map((m) => m.freqHz));
  const barEls = modes
    .map((m, idx) => {
      const y = 26 + idx * 18;
      const bw = Math.max(6, (m.freqHz / maxHz) * 74);
      return [
        `<text x="172" y="${y + 8}" fill="#cbd5e1" font-family="monospace" font-size="7.2">(${m.m},${m.n})</text>`,
        `<rect x="196" y="${y}" width="${bw.toFixed(1)}" height="10" rx="2" fill="#22c55e" fill-opacity="0.78"/>`,
        `<text x="${(200 + bw).toFixed(1)}" y="${y + 8}" fill="#e2e8f0" font-family="monospace" font-size="7">${Math.round(m.freqHz)}</text>`,
      ].join('');
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="12" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.2" font-weight="700">LBM RK4 STREAMLINES</text>`,
    `<text x="172" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.2" font-weight="700">SHELL f(m,n) Hz</text>`,
    `<rect x="${ductX}" y="${ductY}" width="${ductW}" height="${ductH}" fill="#1e293b" stroke="#334155" stroke-width="1" rx="3"/>`,
    streamlineEls,
    barEls,
    `<text x="12" y="110" fill="#cbd5e1" font-family="monospace" font-size="7.5">Tj ${cfd.junctionTempC.toFixed(1)}C · dP ${cfd.pressureDropPa.toFixed(1)} Pa · ${lines.length} RK4 traces</text>`,
    `<text x="12" y="123" fill="#94a3b8" font-family="monospace" font-size="7.2">Rth ${cfd.thermalResistanceCPerW.toFixed(2)} C/W · Donnell-Mushtari Shell Modes</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateLbmShellPanel(input: LbmShellInput): LbmShellSummary {
  try {
    const preset = getLbmShellPreset(input.presetId);
    const cfd = runLbmThermalCfdSimulation({
      nx: 48,
      ny: 24,
      steps: 85,
      finCount: preset.finCount,
      inletVelocityMPerS: Math.max(0.4, Math.min(12, input.inletVelocityMPerS)),
      heatLoadW: Math.max(5, Math.min(200, input.heatLoadW)),
    });

    const seeds = Math.max(4, Math.min(20, Math.round(input.seedCount)));
    const rk4Lines = traceLbmStreamlinesRk4(
      cfd.uxMPerS,
      cfd.uyMPerS,
      cfd.tempC,
      cfd.solidMask,
      cfd.nx,
      cfd.ny,
      seeds,
      110,
    );

    const shellSpec: Required<MotorHousingModalSpec> = {
      radiusMM: preset.shellRadiusMM,
      lengthMM: 180,
      wallThicknessMM: Math.max(2, Math.min(20, input.shellWallMM)),
      youngsModulusGPa: 69,
      poissonRatio: 0.33,
      densityKgM3: 2700,
      ribStiffnessMultiplier: Math.max(0.8, Math.min(4.0, input.ribMultiplier)),
      modeCount: 4,
      dampingRatio: 0.015,
    };

    const modal = solveMotorHousingModalAnalysis(shellSpec);
    const wavePairs: readonly (readonly [number, number])[] = [
      [1, 2],
      [1, 3],
      [1, 4],
      [2, 3],
    ];
    const analyticalModes: ShellModeAnalyticalRow[] = wavePairs.map(([m, n]) => ({
      m,
      n,
      freqHz: analyticalShellEigenfrequencyHz(shellSpec, m, n),
    }));

    const combinedSvg = buildLbmShellSvg(cfd, rk4Lines, analyticalModes);
    return {
      valid: true,
      cfd,
      rk4Lines,
      modal,
      analyticalModes,
      combinedSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      cfd: null,
      rk4Lines: [],
      modal: null,
      analyticalModes: [],
      combinedSvg: '',
    };
  }
}
