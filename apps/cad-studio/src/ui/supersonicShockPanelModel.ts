import {
  analyzeSupersonicObliqueShock,
  evaluateThetaBetaM,
  solvePrandtlMeyerExpansion,
  type ObliqueShockInput,
  type ObliqueShockResult,
  type PrandtlMeyerExpansionResult,
} from '@barocss/cad-cae/multiphysics';

export type ObliqueShockPresetId = 'mach2-inlet-ramp' | 'mach3-scramjet-wedge' | 'mach15-bow-detached';
export type ExpansionPresetId = 'mach2-nozzle-turn' | 'mach3-diamond-wing' | 'mach15-afterbody';

export interface ObliqueShockPreset {
  readonly id: ObliqueShockPresetId;
  readonly label: string;
  readonly input: ObliqueShockInput;
}

export interface ExpansionPreset {
  readonly id: ExpansionPresetId;
  readonly label: string;
  readonly upstreamMach: number;
  readonly turnAngleDeg: number;
  readonly gamma: number;
}

export interface ObliqueShockEvalSummary {
  readonly result: ObliqueShockResult;
  readonly thetaBetaSvg: string;
}

export const OBLIQUE_SHOCK_PRESETS: readonly ObliqueShockPreset[] = [
  {
    id: 'mach2-inlet-ramp',
    label: 'Mach 2.2 Supersonic Inlet Ramp (12°)',
    input: { upstreamMach: 2.2, deflectionAngleDeg: 12, gamma: 1.4 },
  },
  {
    id: 'mach3-scramjet-wedge',
    label: 'Mach 3.5 Hypersonic Intake Wedge (18°)',
    input: { upstreamMach: 3.5, deflectionAngleDeg: 18, gamma: 1.4 },
  },
  {
    id: 'mach15-bow-detached',
    label: 'Mach 1.5 Blunt Wedge — Detached Bow (16°)',
    input: { upstreamMach: 1.5, deflectionAngleDeg: 16, gamma: 1.4 },
  },
] as const;

export const EXPANSION_PRESETS: readonly ExpansionPreset[] = [
  {
    id: 'mach2-nozzle-turn',
    label: 'Mach 2.0 Nozzle Expansion Corner (15°)',
    upstreamMach: 2.0,
    turnAngleDeg: 15,
    gamma: 1.4,
  },
  {
    id: 'mach3-diamond-wing',
    label: 'Mach 3.0 Diamond Airfoil Shoulder (10°)',
    upstreamMach: 3.0,
    turnAngleDeg: 10,
    gamma: 1.4,
  },
  {
    id: 'mach15-afterbody',
    label: 'Mach 1.5 Boat-Tail Afterbody (12°)',
    upstreamMach: 1.5,
    turnAngleDeg: 12,
    gamma: 1.4,
  },
] as const;

export function getObliqueShockPreset(id: ObliqueShockPresetId): ObliqueShockPreset {
  return OBLIQUE_SHOCK_PRESETS.find(p => p.id === id) ?? OBLIQUE_SHOCK_PRESETS[0];
}

export function getExpansionPreset(id: ExpansionPresetId): ExpansionPreset {
  return EXPANSION_PRESETS.find(p => p.id === id) ?? EXPANSION_PRESETS[0];
}

export function renderThetaBetaMSvg(result: ObliqueShockResult, gamma = 1.4): string {
  const width = 240;
  const height = 100;
  const padL = 28;
  const padR = 10;
  const padT = 12;
  const padB = 18;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxTheta = Math.max(45, result.maxDeflectionAngleDeg * 1.15, result.deflectionAngleDeg * 1.1);
  const sx = (thetaDeg: number) => padL + (Math.min(maxTheta, Math.max(0, thetaDeg)) / maxTheta) * plotW;
  const sy = (betaDeg: number) => padT + plotH - (Math.min(90, Math.max(0, betaDeg)) / 90) * plotH;

  const muRad = Math.asin(1 / result.upstreamMach);
  const steps = 40;
  const curvePts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const betaRad = muRad + ((Math.PI / 2 - muRad) * i) / steps;
    const thDeg = (evaluateThetaBetaM(result.upstreamMach, betaRad, gamma) * 180) / Math.PI;
    const bDeg = (betaRad * 180) / Math.PI;
    curvePts.push(`${sx(thDeg).toFixed(1)},${sy(bDeg).toFixed(1)}`);
  }

  const thX = sx(result.deflectionAngleDeg);
  const dotMarkup =
    !result.isShockDetached && result.weakShockAngleDeg !== null
      ? `<circle cx="${thX.toFixed(1)}" cy="${sy(result.weakShockAngleDeg).toFixed(1)}" r="3.2" fill="#3b82f6" stroke="#e2e8f0" stroke-width="1"/>`
      : '';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#14171c" rx="4"/>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`,
    `<line x1="${thX.toFixed(1)}" y1="${padT}" x2="${thX.toFixed(1)}" y2="${padT + plotH}" stroke="${result.isShockDetached ? '#f87171' : '#475569'}" stroke-width="0.9" stroke-dasharray="2,2"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.8" points="${curvePts.join(' ')}"/>`,
    dotMarkup,
    `<text x="${padL + 3}" y="${padT + 8}" fill="#94a3b8" font-size="8" font-family="monospace">θ-β-M (M₁=${result.upstreamMach.toFixed(1)} · θ_max ${result.maxDeflectionAngleDeg.toFixed(1)}°)</text>`,
    `<text x="${padL}" y="${height - 4}" fill="#94a3b8" font-size="8" font-family="monospace">0°</text>`,
    `<text x="${width - padR}" y="${height - 4}" fill="#94a3b8" font-size="8" font-family="monospace" text-anchor="end">${maxTheta.toFixed(0)}°</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateObliqueShockPanel(input: ObliqueShockInput): ObliqueShockEvalSummary {
  const result = analyzeSupersonicObliqueShock(input);
  return {
    result,
    thetaBetaSvg: renderThetaBetaMSvg(result, input.gamma ?? 1.4),
  };
}

export function evaluatePrandtlMeyerPanel(
  upstreamMach: number,
  turnAngleDeg: number,
  gamma = 1.4,
): PrandtlMeyerExpansionResult {
  return solvePrandtlMeyerExpansion(upstreamMach, turnAngleDeg, gamma);
}
