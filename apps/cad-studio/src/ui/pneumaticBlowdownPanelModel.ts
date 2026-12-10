import {
  analyzeIso6358PneumaticFlow,
  analyzePneumaticTankBlowdown,
  type Iso6358FlowResult,
  type PneumaticTankBlowdownResult,
} from '@barocss/cad-cae/multiphysics';

export type PneumaticPresetId = 'air-receiver' | 'emergency-dump' | 'n2-buffer';

export interface PneumaticBlowdownPreset {
  readonly id: PneumaticPresetId;
  readonly label: string;
  readonly tankVolumeL: number;
  readonly initialPressureBarAbs: number;
  readonly finalPressureBarAbs: number;
  readonly conductanceLsBar: number;
  readonly criticalRatioB: number;
  readonly polytropicIndex: number;
  readonly initialTempC: number;
}

export const PNEUMATIC_BLOWDOWN_PRESETS: readonly PneumaticBlowdownPreset[] = [
  {
    id: 'air-receiver',
    label: '50 L Air Receiver (8→2 bar)',
    tankVolumeL: 50,
    initialPressureBarAbs: 8.0,
    finalPressureBarAbs: 2.0,
    conductanceLsBar: 4.5,
    criticalRatioB: 0.38,
    polytropicIndex: 1.25,
    initialTempC: 22,
  },
  {
    id: 'emergency-dump',
    label: '15 L E-Stop Dump (10→1.2 bar)',
    tankVolumeL: 15,
    initialPressureBarAbs: 10.0,
    finalPressureBarAbs: 1.2,
    conductanceLsBar: 8.0,
    criticalRatioB: 0.45,
    polytropicIndex: 1.4,
    initialTempC: 25,
  },
  {
    id: 'n2-buffer',
    label: '100 L N2 Buffer (6→1.5 bar)',
    tankVolumeL: 100,
    initialPressureBarAbs: 6.0,
    finalPressureBarAbs: 1.5,
    conductanceLsBar: 3.2,
    criticalRatioB: 0.35,
    polytropicIndex: 1.0,
    initialTempC: 20,
  },
] as const;

export const PNEUMATIC_BLOWDOWN_DEFAULTS: Readonly<PneumaticBlowdownInput> = {
  presetId: 'air-receiver',
  tankVolumeL: 50,
  initialPressureBarAbs: 8.0,
  finalPressureBarAbs: 2.0,
  conductanceLsBar: 4.5,
  criticalRatioB: 0.38,
  polytropicIndex: 1.25,
  initialTempC: 22,
};

export interface PneumaticBlowdownInput {
  readonly presetId: PneumaticPresetId;
  readonly tankVolumeL: number;
  readonly initialPressureBarAbs: number;
  readonly finalPressureBarAbs: number;
  readonly conductanceLsBar: number;
  readonly criticalRatioB: number;
  readonly polytropicIndex: number;
  readonly initialTempC: number;
}

export interface PneumaticBlowdownEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly blowdown: PneumaticTankBlowdownResult | null;
  readonly peakFlow: Iso6358FlowResult | null;
  readonly criticalPressureBarAbs: number;
  readonly chokedFractionPct: number;
  readonly curveSvg: string;
}

const ATM_BAR = 1.01325;

export function getPneumaticBlowdownPreset(
  id: PneumaticPresetId,
): PneumaticBlowdownPreset {
  return (
    PNEUMATIC_BLOWDOWN_PRESETS.find((p) => p.id === id) ??
    PNEUMATIC_BLOWDOWN_PRESETS[0]
  );
}

function renderBlowdownSvg(
  input: PneumaticBlowdownInput,
  blowdown: PneumaticTankBlowdownResult,
  pCritBar: number,
): string {
  const W = 330;
  const H = 152;
  const x0 = 38;
  const x1 = W - 16;
  const y0 = 24;
  const y1 = H - 28;
  const plotW = x1 - x0;
  const plotH = y1 - y0;

  const pMax = Math.max(input.initialPressureBarAbs * 1.05, 2.5);
  const tMax = Math.max(blowdown.blowdownTimeS, 0.05);
  const steps = 20;
  const pPts: string[] = [];
  const tPts: string[] = [];

  const n = input.polytropicIndex;
  const tInitK = input.initialTempC + 273.15;
  const minTempC = Math.min(blowdown.finalTempC, input.initialTempC) - 8;
  const maxTempC = Math.max(blowdown.finalTempC, input.initialTempC) + 8;

  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const pBar =
      input.initialPressureBarAbs -
      frac * (input.initialPressureBarAbs - input.finalPressureBarAbs);
    let tSec = 0;
    if (i > 0) {
      const sub = analyzePneumaticTankBlowdown({
        tankVolumeM3: input.tankVolumeL / 1000,
        initialPressurePa: input.initialPressureBarAbs * 1e5,
        finalPressurePa: pBar * 1e5,
        sonicConductanceM3sPa: input.conductanceLsBar * 1e-8,
        criticalPressureRatio: input.criticalRatioB,
        initialTempC: input.initialTempC,
        polytropicIndex: n,
        integrationSteps: 48,
      });
      tSec = sub.blowdownTimeS;
    }
    const sx = x0 + (tSec / tMax) * plotW;
    const syP = y1 - (pBar / pMax) * plotH;
    pPts.push(`${sx.toFixed(1)},${syP.toFixed(1)}`);

    const tC =
      tInitK * Math.pow(pBar / input.initialPressureBarAbs, (n - 1) / n) -
      273.15;
    const syT =
      y1 - ((tC - minTempC) / Math.max(1, maxTempC - minTempC)) * plotH;
    tPts.push(`${sx.toFixed(1)},${syT.toFixed(1)}`);
  }

  const chokedX = x0 + (blowdown.chokedPhaseTimeS / tMax) * plotW;
  const critY = y1 - Math.min(1, pCritBar / pMax) * plotH;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="10" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">ISO 6358 BLOWDOWN · P(t) &amp; T(t) · n=${n.toFixed(2)}</text>`,
    // Choked region shading
    blowdown.chokedPhaseTimeS > 0.001
      ? `<rect x="${x0}" y="${y0}" width="${Math.max(0, chokedX - x0).toFixed(1)}" height="${plotH}" fill="#38bdf8" opacity="0.10"/>`
      : '',
    // Axes
    `<line x1="${x0}" y1="${y0}" x2="${x0}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    // Critical pressure dashed line
    pCritBar < pMax
      ? `<line x1="${x0}" y1="${critY.toFixed(1)}" x2="${x1}" y2="${critY.toFixed(1)}" stroke="#f59e0b" stroke-width="1" stroke-dasharray="3,2"/>` +
        `<text x="${x1 - 2}" y="${(critY - 3).toFixed(1)}" text-anchor="end" fill="#fbbf24" font-family="monospace" font-size="8">P_crit ${pCritBar.toFixed(2)} bar</text>`
      : '',
    // Pressure curve
    `<polyline points="${pPts.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>`,
    // Temperature curve
    `<polyline points="${tPts.join(' ')}" fill="none" stroke="#f97316" stroke-width="1.4" stroke-dasharray="4,2"/>`,
    // Y-axis ticks
    `<text x="${x0 - 4}" y="${y0 + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">${pMax.toFixed(0)}b</text>`,
    `<text x="${x0 - 4}" y="${y1}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">0</text>`,
    // X-axis ticks
    `<text x="${x0}" y="${y1 + 11}" fill="#94a3b8" font-family="monospace" font-size="8">0s</text>`,
    `<text x="${x1}" y="${y1 + 11}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">${tMax.toFixed(2)}s</text>`,
    // Legend footer
    `<text x="10" y="${H - 5}" fill="#cbd5e1" font-family="monospace" font-size="8">Cyan: P(t) · Orange: T(t) (${blowdown.finalTempC.toFixed(0)}°C) · Choked ${blowdown.chokedPhaseTimeS.toFixed(2)}s</text>`,
    `</svg>`,
  ].join('');
}

export function evaluatePneumaticBlowdown(
  input: PneumaticBlowdownInput,
): PneumaticBlowdownEvaluation {
  const volM3 = Math.max(0.0005, input.tankVolumeL / 1000);
  const p1Bar = Math.max(ATM_BAR + 0.5, input.initialPressureBarAbs);
  const p2Bar = Math.min(p1Bar - 0.15, Math.max(ATM_BAR + 0.05, input.finalPressureBarAbs));
  const cVal = Math.max(0.05, input.conductanceLsBar) * 1e-8;
  const bVal = Math.min(0.85, Math.max(0.1, input.criticalRatioB));
  const nVal = Math.min(1.66, Math.max(1.0, input.polytropicIndex));

  try {
    const blowdown = analyzePneumaticTankBlowdown({
      tankVolumeM3: volM3,
      initialPressurePa: p1Bar * 1e5,
      finalPressurePa: p2Bar * 1e5,
      sonicConductanceM3sPa: cVal,
      criticalPressureRatio: bVal,
      initialTempC: input.initialTempC,
      polytropicIndex: nVal,
      integrationSteps: 160,
    });
    const peakFlow = analyzeIso6358PneumaticFlow({
      upstreamPressurePa: p1Bar * 1e5,
      downstreamPressurePa: ATM_BAR * 1e5,
      sonicConductanceM3sPa: cVal,
      criticalPressureRatio: bVal,
      upstreamTempC: input.initialTempC,
    });
    const criticalPressureBarAbs = ATM_BAR / bVal;
    const chokedFractionPct =
      blowdown.blowdownTimeS > 1e-9
        ? (blowdown.chokedPhaseTimeS / blowdown.blowdownTimeS) * 100
        : 0;
    const curveSvg = renderBlowdownSvg(
      {
        ...input,
        initialPressureBarAbs: p1Bar,
        finalPressureBarAbs: p2Bar,
        criticalRatioB: bVal,
        polytropicIndex: nVal,
      },
      blowdown,
      criticalPressureBarAbs,
    );

    return {
      valid: true,
      error: null,
      blowdown,
      peakFlow,
      criticalPressureBarAbs,
      chokedFractionPct,
      curveSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      blowdown: null,
      peakFlow: null,
      criticalPressureBarAbs: ATM_BAR / bVal,
      chokedFractionPct: 0,
      curveSvg: '',
    };
  }
}
