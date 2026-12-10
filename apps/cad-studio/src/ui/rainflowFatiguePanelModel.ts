import {
  rainflowCountCycles,
  type RainflowCountResult,
} from '@barocss/cad-cae/structural';

export type RainflowSpectrumPresetId =
  | 'automotive-suspension'
  | 'aerospace-gust'
  | 'wind-turbine-blade';

export interface RainflowSpectrumPreset {
  readonly id: RainflowSpectrumPresetId;
  readonly label: string;
  readonly baseHistoryMPa: readonly number[];
  readonly basquinC_MPa: number;
  readonly basquinB: number;
  readonly enduranceLimitMPa: number;
}

export const RAINFLOW_SPECTRUM_PRESETS: readonly RainflowSpectrumPreset[] = [
  {
    id: 'automotive-suspension',
    label: 'Auto Suspension Block (Al 6061)',
    baseHistoryMPa: [0, 145, -60, 110, -25, 195, -90, 85, -15, 165, -75, 120, -40, 210, -110, 60, 0],
    basquinC_MPa: 620,
    basquinB: -0.095,
    enduranceLimitMPa: 65,
  },
  {
    id: 'aerospace-gust',
    label: 'Wing Spar Gust Load (Al 7075)',
    baseHistoryMPa: [40, 240, 65, 195, 95, 290, 30, 180, 110, 260, 50, 210, 80, 275, 45, 160, 40],
    basquinC_MPa: 950,
    basquinB: -0.088,
    enduranceLimitMPa: 95,
  },
  {
    id: 'wind-turbine-blade',
    label: 'Shaft Torque Reversal (4140)',
    baseHistoryMPa: [0, 310, -240, 180, -150, 360, -290, 220, -190, 330, -260, 140, -120, 280, -220, 0],
    basquinC_MPa: 1450,
    basquinB: -0.082,
    enduranceLimitMPa: 185,
  },
];

export interface RainflowFatigueInput {
  readonly presetId: RainflowSpectrumPresetId;
  readonly loadScale: number;
  readonly meanOffsetMPa: number;
  readonly enduranceLimitMPa: number;
}

export const RAINFLOW_FATIGUE_DEFAULTS: RainflowFatigueInput = {
  presetId: RAINFLOW_SPECTRUM_PRESETS[0].id,
  loadScale: 1.0,
  meanOffsetMPa: 0,
  enduranceLimitMPa: RAINFLOW_SPECTRUM_PRESETS[0].enduranceLimitMPa,
};

export interface RainflowFatigueSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly rainflow: RainflowCountResult | null;
  readonly minerDamagePerBlock: number;
  readonly blocksToFailure: number;
  readonly damagingCycleCount: number;
  readonly spectrumSvg: string;
}

export function getRainflowSpectrumPreset(
  id: RainflowSpectrumPresetId,
): RainflowSpectrumPreset {
  return (
    RAINFLOW_SPECTRUM_PRESETS.find((p) => p.id === id) ??
    RAINFLOW_SPECTRUM_PRESETS[0]
  );
}

function buildRainflowSvg(
  signal: readonly number[],
  rf: RainflowCountResult,
  damagePerBlock: number,
): string {
  const W = 280;
  const H = 128;
  const maxAbs = Math.max(...signal.map((v) => Math.abs(v)), 10);
  const waveTop = 24;
  const waveH = 42;
  const midY = waveTop + waveH * 0.5;

  const wavePts = signal
    .map((v, i) => {
      const x = 12 + (i / Math.max(1, signal.length - 1)) * 144;
      const y = midY - (v / maxAbs) * (waveH * 0.45);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  // 5-bin range histogram on right
  const bins = [0, 0, 0, 0, 0];
  const maxR = Math.max(rf.maxRange, 1);
  for (const c of rf.cycles) {
    const idx = Math.min(4, Math.floor((c.range / maxR) * 5));
    bins[idx] += c.count;
  }
  const maxBin = Math.max(...bins, 1);
  const barsSvg = bins
    .map((cnt, i) => {
      const bw = 14;
      const x = 172 + i * 19;
      const bh = (cnt / maxBin) * 48;
      const y = 84 - bh;
      const fill = i >= 3 ? '#f59e0b' : '#38bdf8';
      return `<rect x="${x}" y="${y.toFixed(1)}" width="${bw}" height="${Math.max(2, bh).toFixed(1)}" rx="1.5" fill="${fill}"/>`;
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.5" font-weight="700">ASTM E1049 RAINFLOW · HISTOGRAM</text>`,
    `<line x1="12" y1="${midY.toFixed(1)}" x2="156" y2="${midY.toFixed(1)}" stroke="#334155" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<polyline points="${wavePts}" fill="none" stroke="#38bdf8" stroke-width="1.5"/>`,
    `<line x1="168" y1="84" x2="268" y2="84" stroke="#334155" stroke-width="1"/>`,
    barsSvg,
    `<text x="12" y="96" fill="#94a3b8" font-family="monospace" font-size="7.5">Max dS ${rf.maxRange.toFixed(0)} MPa · ${rf.turningPoints.length} pts</text>`,
    `<text x="172" y="96" fill="#94a3b8" font-family="monospace" font-size="7.5">Range Bins</text>`,
    `<text x="10" y="116" fill="#22c55e" font-family="monospace" font-size="7.5">Full ${rf.fullCycleCount} · Half ${rf.halfCycleCount} · Miner D=${damagePerBlock.toExponential(2)}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateRainflowFatiguePanel(
  input: RainflowFatigueInput,
): RainflowFatigueSummary {
  try {
    const preset = getRainflowSpectrumPreset(input.presetId);
    const scale = Math.max(0.2, Math.min(3.0, input.loadScale));
    const offset = Math.max(-200, Math.min(200, input.meanOffsetMPa));
    const se = Math.max(10, input.enduranceLimitMPa);

    const signal = preset.baseHistoryMPa.map((v) => v * scale + offset);
    const rf = rainflowCountCycles(signal);

    let damage = 0;
    let damagingCycleCount = 0;
    for (const c of rf.cycles) {
      if (c.amplitude <= se) continue;
      damagingCycleCount += c.count;
      const ratio = c.amplitude / preset.basquinC_MPa;
      const nFail = Math.max(1, 0.5 * Math.pow(ratio, 1 / preset.basquinB));
      damage += c.count / nFail;
    }

    const blocksToFailure = damage > 0 ? 1 / damage : Infinity;
    const spectrumSvg = buildRainflowSvg(signal, rf, damage);
    return {
      valid: true,
      rainflow: rf,
      minerDamagePerBlock: damage,
      blocksToFailure,
      damagingCycleCount,
      spectrumSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      rainflow: null,
      minerDamagePerBlock: 0,
      blocksToFailure: Infinity,
      damagingCycleCount: 0,
      spectrumSvg: '',
    };
  }
}
