import {
  scalePumpAffinity,
  solvePumpOperatingPoint,
  type PumpAffinityResult,
  type PumpOperatingPointResult,
} from '@barocss/cad-cae/multiphysics';

export type PumpArrangementId = 'single' | 'parallel-2' | 'series-2';

export interface PumpCurvePreset {
  readonly id: 'chilled-water' | 'booster-multistage' | 'process-transfer';
  readonly label: string;
  readonly shutoffHeadM: number;
  readonly linearCoeff: number;
  readonly quadCoeff: number;
  readonly systemStaticHeadM: number;
  readonly systemResistanceCoeff: number;
  readonly baseRpm: number;
  readonly baseImpellerMm: number;
  readonly basePowerKw: number;
  readonly baseNpshReqM: number;
}

export const PUMP_CURVE_PRESETS: readonly PumpCurvePreset[] = [
  {
    id: 'chilled-water',
    label: 'Chilled-Water Loop (H0 42 m)',
    shutoffHeadM: 42,
    linearCoeff: 120,
    quadCoeff: 95000,
    systemStaticHeadM: 12,
    systemResistanceCoeff: 140000,
    baseRpm: 1750,
    baseImpellerMm: 220,
    basePowerKw: 7.5,
    baseNpshReqM: 2.8,
  },
  {
    id: 'booster-multistage',
    label: 'High-Head Booster (H0 68 m)',
    shutoffHeadM: 68,
    linearCoeff: 180,
    quadCoeff: 220000,
    systemStaticHeadM: 28,
    systemResistanceCoeff: 190000,
    baseRpm: 2950,
    baseImpellerMm: 185,
    basePowerKw: 11.0,
    baseNpshReqM: 3.4,
  },
  {
    id: 'process-transfer',
    label: 'Process Transfer Pump (H0 28 m)',
    shutoffHeadM: 28,
    linearCoeff: 80,
    quadCoeff: 48000,
    systemStaticHeadM: 6,
    systemResistanceCoeff: 75000,
    baseRpm: 1450,
    baseImpellerMm: 250,
    basePowerKw: 5.5,
    baseNpshReqM: 2.2,
  },
] as const;

export const PUMP_ARRANGEMENT_OPTIONS: readonly {
  readonly id: PumpArrangementId;
  readonly label: string;
  readonly parallelCount: number;
  readonly seriesCount: number;
}[] = [
  { id: 'single', label: '1× Single', parallelCount: 1, seriesCount: 1 },
  { id: 'parallel-2', label: '2× Parallel', parallelCount: 2, seriesCount: 1 },
  { id: 'series-2', label: '2× Series', parallelCount: 1, seriesCount: 2 },
] as const;

export interface PumpOperatingInput {
  readonly presetId: PumpCurvePreset['id'];
  readonly arrangement: PumpArrangementId;
  readonly speedScalePct: number;
  readonly impellerTrimPct: number;
}

export const PUMP_OPERATING_DEFAULTS: Readonly<PumpOperatingInput> = {
  presetId: 'chilled-water',
  arrangement: 'parallel-2',
  speedScalePct: 100,
  impellerTrimPct: 100,
};

export interface PumpOperatingEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly operating: PumpOperatingPointResult | null;
  readonly affinity: PumpAffinityResult | null;
  readonly totalFlowM3PerH: number;
  readonly curveSvg: string;
}

function renderPumpCurveSvg(
  preset: PumpCurvePreset,
  nPar: number,
  nSer: number,
  scaleFactor: number,
  op: PumpOperatingPointResult,
): string {
  const W = 330;
  const H = 148;
  const x0 = 36;
  const x1 = W - 14;
  const y0 = 24;
  const y1 = H - 26;
  const plotW = x1 - x0;
  const plotH = y1 - y0;

  const h0Scaled = preset.shutoffHeadM * scaleFactor * scaleFactor;
  const aScaled = preset.linearCoeff * scaleFactor;
  const bScaled = preset.quadCoeff;

  const qMaxSingle = Math.sqrt(Math.max(1e-6, h0Scaled / bScaled));
  const qMax = Math.max(op.totalFlowRateM3s * 1.45, qMaxSingle * nPar * 1.05, 0.01);
  const hMax = Math.max(nSer * h0Scaled * 1.1, op.operatingHeadM * 1.25, 20);

  const pumpPts: string[] = [];
  const sysPts: string[] = [];
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    const q = (i / steps) * qMax;
    const qp = q / nPar;
    const hp = Math.max(0, nSer * (h0Scaled - aScaled * qp - bScaled * qp * qp));
    const hs = Math.min(
      hMax,
      preset.systemStaticHeadM + preset.systemResistanceCoeff * q * q,
    );
    const sx = x0 + (q / qMax) * plotW;
    pumpPts.push(`${sx.toFixed(1)},${(y1 - (hp / hMax) * plotH).toFixed(1)}`);
    sysPts.push(`${sx.toFixed(1)},${(y1 - (hs / hMax) * plotH).toFixed(1)}`);
  }

  const opX = x0 + (op.totalFlowRateM3s / qMax) * plotW;
  const opY = y1 - (op.operatingHeadM / hMax) * plotH;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="10" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">PUMP H–Q CURVE · ${nPar > 1 ? '2× PARALLEL' : nSer > 1 ? '2× SERIES' : '1× SINGLE'}</text>`,
    `<line x1="${x0}" y1="${y0}" x2="${x0}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    `<polyline points="${pumpPts.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>`,
    `<polyline points="${sysPts.join(' ')}" fill="none" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="4,2"/>`,
    op.feasible
      ? `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="4" fill="#22c55e" stroke="#f8fafc" stroke-width="1.2"/>`
      : '',
    `<text x="${x0 - 4}" y="${y0 + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">${hMax.toFixed(0)}m</text>`,
    `<text x="${x0 - 4}" y="${y1}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">0</text>`,
    `<text x="${x0}" y="${y1 + 11}" fill="#94a3b8" font-family="monospace" font-size="8">0</text>`,
    `<text x="${x1}" y="${y1 + 11}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">${(qMax * 3600).toFixed(0)} m³/h</text>`,
    `<text x="10" y="${H - 5}" fill="#cbd5e1" font-family="monospace" font-size="8">Q*=${(op.totalFlowRateM3s * 3600).toFixed(1)} m³/h · H*=${op.operatingHeadM.toFixed(1)} m · Cyan: Pump · Amber: System</text>`,
    `</svg>`,
  ].join('');
}

export function evaluatePumpOperating(
  input: PumpOperatingInput,
): PumpOperatingEvaluation {
  const preset =
    PUMP_CURVE_PRESETS.find((p) => p.id === input.presetId) ??
    PUMP_CURVE_PRESETS[0];
  const arr =
    PUMP_ARRANGEMENT_OPTIONS.find((a) => a.id === input.arrangement) ??
    PUMP_ARRANGEMENT_OPTIONS[0];
  const speedRatio = Math.max(0.5, Math.min(1.3, input.speedScalePct / 100));
  const trimRatio = Math.max(0.75, Math.min(1.05, input.impellerTrimPct / 100));
  const combined = speedRatio * trimRatio;

  try {
    const operating = solvePumpOperatingPoint({
      shutoffHeadM: preset.shutoffHeadM * combined * combined,
      linearCoeff: preset.linearCoeff * combined,
      quadCoeff: preset.quadCoeff,
      systemStaticHeadM: preset.systemStaticHeadM,
      systemResistanceCoeff: preset.systemResistanceCoeff,
      parallelCount: arr.parallelCount,
      seriesCount: arr.seriesCount,
    });

    const affinity = scalePumpAffinity({
      flowRateM3s: Math.max(1e-4, operating.perPumpFlowRateM3s / Math.max(0.1, combined)),
      headM: Math.max(0.5, operating.perPumpHeadM / Math.max(0.05, combined * combined)),
      shaftPowerKw: preset.basePowerKw,
      npshRequiredM: preset.baseNpshReqM,
      speed1Rpm: preset.baseRpm,
      speed2Rpm: preset.baseRpm * speedRatio,
      diameter1Mm: preset.baseImpellerMm,
      diameter2Mm: preset.baseImpellerMm * trimRatio,
    });

    const curveSvg = renderPumpCurveSvg(
      preset,
      arr.parallelCount,
      arr.seriesCount,
      combined,
      operating,
    );

    return {
      valid: true,
      error: null,
      operating,
      affinity,
      totalFlowM3PerH: operating.totalFlowRateM3s * 3600,
      curveSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      operating: null,
      affinity: null,
      totalFlowM3PerH: 0,
      curveSvg: '',
    };
  }
}
