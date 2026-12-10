import {
  evaluateTecOperatingPoint,
  extractTecParameters,
  viewFactorPerpendicularRectangles,
  type TecOperatingResult,
} from '@barocss/cad-cae/multiphysics';

export interface RadTecCurveInput {
  readonly commonEdgeMM: number;
  readonly plate1LenMM: number;
  readonly plate2LenMM: number;
  readonly tecCurrentA: number;
  readonly coldTempC: number;
  readonly hotTempC: number;
}

export const RAD_TEC_CURVE_DEFAULTS: Readonly<RadTecCurveInput> = {
  commonEdgeMM: 80,
  plate1LenMM: 60,
  plate2LenMM: 50,
  tecCurrentA: 3.5,
  coldTempC: 10,
  hotTempC: 45,
};

export interface RadTecCurveEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly viewFactorF12: number;
  readonly tecOp: TecOperatingResult | null;
  readonly curveSvg: string;
}

const STANDARD_TEC_12706 = {
  iMaxA: 6.0,
  vMaxV: 15.4,
  deltaTMaxK: 68,
  hotSideRefTempC: 27,
} as const;

function renderTecCurveSvg(
  tecOp: TecOperatingResult,
  currentA: number,
  coldC: number,
  hotC: number,
  f12: number,
): string {
  const params = extractTecParameters(STANDARD_TEC_12706);
  const W = 330;
  const H = 148;
  const x0 = 34;
  const x1 = W - 14;
  const y0 = 24;
  const y1 = H - 26;
  const plotW = x1 - x0;
  const plotH = y1 - y0;

  const iMax = STANDARD_TEC_12706.iMaxA;
  const qMaxPlot = Math.max(20, tecOp.maxCoolingPowerAtDeltaTW * 1.25, 35);
  const qPts: string[] = [];
  const copPts: string[] = [];
  const steps = 24;
  for (let i = 1; i <= steps; i++) {
    const cur = (i / steps) * iMax;
    const pt = evaluateTecOperatingPoint({
      params,
      currentA: cur,
      coldSideTempC: coldC,
      hotSideTempC: hotC,
    });
    const sx = x0 + (cur / iMax) * plotW;
    const syQ = y1 - (Math.max(0, pt.coolingPowerW) / qMaxPlot) * plotH;
    const syCop = y1 - (Math.min(3, Math.max(0, pt.cop)) / 3) * plotH;
    qPts.push(`${sx.toFixed(1)},${syQ.toFixed(1)}`);
    copPts.push(`${sx.toFixed(1)},${syCop.toFixed(1)}`);
  }

  const opX = x0 + (Math.min(iMax, currentA) / iMax) * plotW;
  const opY = y1 - (Math.max(0, tecOp.coolingPowerW) / qMaxPlot) * plotH;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="10" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">TEC Qc(I) &amp; COP(I) · ΔT=${tecOp.deltaTK.toFixed(0)}K · F12=${f12.toFixed(3)}</text>`,
    `<line x1="${x0}" y1="${y0}" x2="${x0}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    `<polyline points="${qPts.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2"/>`,
    `<polyline points="${copPts.join(' ')}" fill="none" stroke="#f59e0b" stroke-width="1.4" stroke-dasharray="4,2"/>`,
    `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="4" fill="#22c55e" stroke="#f8fafc" stroke-width="1.2"/>`,
    `<text x="${x0 - 4}" y="${y0 + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">${qMaxPlot.toFixed(0)}W</text>`,
    `<text x="${x0 - 4}" y="${y1}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">0</text>`,
    `<text x="${x0}" y="${y1 + 11}" fill="#94a3b8" font-family="monospace" font-size="8">0A</text>`,
    `<text x="${x1}" y="${y1 + 11}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">${iMax.toFixed(0)}A</text>`,
    `<text x="10" y="${H - 5}" fill="#cbd5e1" font-family="monospace" font-size="8">Cyan: Qc (${tecOp.coolingPowerW.toFixed(1)}W) · Amber: COP (${tecOp.cop.toFixed(2)}) · Iopt ${tecOp.optimalCopCurrentA.toFixed(1)}A</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateRadTecCurve(
  input: RadTecCurveInput,
): RadTecCurveEvaluation {
  try {
    const viewFactorF12 = viewFactorPerpendicularRectangles(
      Math.max(1, input.commonEdgeMM),
      Math.max(1, input.plate1LenMM),
      Math.max(1, input.plate2LenMM),
    );
    const params = extractTecParameters(STANDARD_TEC_12706);
    const cur = Math.max(0.1, Math.min(6.0, input.tecCurrentA));
    const tecOp = evaluateTecOperatingPoint({
      params,
      currentA: cur,
      coldSideTempC: input.coldTempC,
      hotSideTempC: Math.max(input.coldTempC + 1, input.hotTempC),
    });
    const curveSvg = renderTecCurveSvg(
      tecOp,
      cur,
      input.coldTempC,
      Math.max(input.coldTempC + 1, input.hotTempC),
      viewFactorF12,
    );
    return {
      valid: true,
      error: null,
      viewFactorF12,
      tecOp,
      curveSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      viewFactorF12: 0,
      tecOp: null,
      curveSvg: '',
    };
  }
}
