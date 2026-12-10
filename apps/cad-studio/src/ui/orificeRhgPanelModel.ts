import {
  computeReaderHarrisGallagherC,
  type OrificeTappingType,
} from '@barocss/cad-cae/multiphysics';

export interface OrificeRhgInput {
  readonly pipeInnerDiaMM: number;
  readonly reynoldsD: number;
  readonly highlightBeta: number;
  readonly tappingType: OrificeTappingType;
}

export const ORIFICE_RHG_DEFAULTS: Readonly<OrificeRhgInput> = {
  pipeInnerDiaMM: 100,
  reynoldsD: 120000,
  highlightBeta: 0.55,
  tappingType: 'flange',
};

export const ORIFICE_RHG_TAPPING_LABELS: readonly {
  readonly id: OrificeTappingType;
  readonly label: string;
}[] = [
  { id: 'flange', label: 'Flange Taps' },
  { id: 'corner', label: 'Corner Taps' },
  { id: 'd_and_d2', label: 'D & D/2 Taps' },
] as const;

export interface OrificeRhgEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly cFlange: number;
  readonly cCorner: number;
  readonly cDD2: number;
  readonly activeC: number;
  readonly curveSvg: string;
}

function renderRhgSvg(
  pipeMM: number,
  reD: number,
  betaHi: number,
  activeTap: OrificeTappingType,
  activeC: number,
): string {
  const W = 330;
  const H = 148;
  const x0 = 38;
  const x1 = W - 14;
  const y0 = 24;
  const y1 = H - 26;
  const plotW = x1 - x0;
  const plotH = y1 - y0;

  const bMin = 0.2;
  const bMax = 0.75;
  const cMin = 0.59;
  const cMax = 0.635;

  const buildCurve = (tap: OrificeTappingType) => {
    const pts: string[] = [];
    for (let i = 0; i <= 22; i++) {
      const b = bMin + (i / 22) * (bMax - bMin);
      const c = computeReaderHarrisGallagherC(b, reD, pipeMM, tap);
      const sx = x0 + ((b - bMin) / (bMax - bMin)) * plotW;
      const sy = y1 - ((Math.min(cMax, Math.max(cMin, c)) - cMin) / (cMax - cMin)) * plotH;
      pts.push(`${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    return pts.join(' ');
  };

  const hx = x0 + ((Math.min(bMax, Math.max(bMin, betaHi)) - bMin) / (bMax - bMin)) * plotW;
  const hy = y1 - ((Math.min(cMax, Math.max(cMin, activeC)) - cMin) / (cMax - cMin)) * plotH;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="10" y="15" fill="#f8fafc" font-family="monospace" font-size="9.2" font-weight="bold">ISO 5167-2 RHG C(β) · D=${pipeMM}mm · Re=${(reD / 1e3).toFixed(0)}k</text>`,
    `<line x1="${x0}" y1="${y0}" x2="${x0}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    `<polyline points="${buildCurve('flange')}" fill="none" stroke="#38bdf8" stroke-width="${activeTap === 'flange' ? '2.2' : '1.2'}"/>`,
    `<polyline points="${buildCurve('corner')}" fill="none" stroke="#22c55e" stroke-width="${activeTap === 'corner' ? '2.2' : '1.2'}" stroke-dasharray="4,2"/>`,
    `<polyline points="${buildCurve('d_and_d2')}" fill="none" stroke="#f59e0b" stroke-width="${activeTap === 'd_and_d2' ? '2.2' : '1.2'}" stroke-dasharray="2,2"/>`,
    `<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="4" fill="#f8fafc" stroke="#2563eb" stroke-width="1.5"/>`,
    `<text x="${x0 - 4}" y="${y0 + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7.5">${cMax.toFixed(3)}</text>`,
    `<text x="${x0 - 4}" y="${y1}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="7.5">${cMin.toFixed(3)}</text>`,
    `<text x="${x0}" y="${y1 + 11}" fill="#94a3b8" font-family="monospace" font-size="8">β=0.20</text>`,
    `<text x="${x1}" y="${y1 + 11}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">β=0.75</text>`,
    `<text x="10" y="${H - 5}" fill="#cbd5e1" font-family="monospace" font-size="8">Cyan: Flange · Green: Corner · Amber: D&amp;D/2 · C=${activeC.toFixed(4)}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateOrificeRhgCurve(
  input: OrificeRhgInput,
): OrificeRhgEvaluation {
  const pipeMM = Math.max(25, Math.min(1000, input.pipeInnerDiaMM));
  const reD = Math.max(5000, Math.min(1e7, input.reynoldsD));
  const beta = Math.max(0.2, Math.min(0.75, input.highlightBeta));

  try {
    const cFlange = computeReaderHarrisGallagherC(beta, reD, pipeMM, 'flange');
    const cCorner = computeReaderHarrisGallagherC(beta, reD, pipeMM, 'corner');
    const cDD2 = computeReaderHarrisGallagherC(beta, reD, pipeMM, 'd_and_d2');
    const activeC =
      input.tappingType === 'corner'
        ? cCorner
        : input.tappingType === 'd_and_d2'
          ? cDD2
          : cFlange;

    return {
      valid: true,
      error: null,
      cFlange,
      cCorner,
      cDD2,
      activeC,
      curveSvg: renderRhgSvg(pipeMM, reD, beta, input.tappingType, activeC),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      cFlange: 0,
      cCorner: 0,
      cDD2: 0,
      activeC: 0,
      curveSvg: '',
    };
  }
}
