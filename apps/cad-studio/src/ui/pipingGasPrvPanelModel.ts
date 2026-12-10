import {
  API_526_ORIFICES,
  INDUSTRIAL_GASES,
  selectApi526Orifice,
  sizeControlValveGas,
  sizeGasReliefValveApi520,
  type GasPrvApi520Result,
  type GasValveSizingResult,
  type IndustrialGasId,
} from '@barocss/cad-cae/multiphysics';

export type ValveSubMode = 'liquid-cv' | 'gas-prv';

export const GAS_MEDIA_OPTIONS: readonly {
  readonly id: IndustrialGasId;
  readonly label: string;
}[] = [
  { id: 'air', label: 'Dry Air (γ=1.40)' },
  { id: 'nitrogen', label: 'Nitrogen N₂ (γ=1.40)' },
  { id: 'methane', label: 'Methane CH₄ (γ=1.31)' },
  { id: 'co2', label: 'CO₂ (γ=1.29)' },
  { id: 'argon', label: 'Argon Ar (γ=1.67)' },
  { id: 'oxygen', label: 'Oxygen O₂ (γ=1.40)' },
] as const;

export const GAS_VALVE_BODY_OPTIONS: readonly {
  readonly id: 'globe' | 'ball' | 'butterfly';
  readonly label: string;
  readonly xt: number;
}[] = [
  { id: 'globe', label: 'Globe (xT 0.70)', xt: 0.7 },
  { id: 'ball', label: 'Segmented Ball (xT 0.42)', xt: 0.42 },
  { id: 'butterfly', label: 'Butterfly (xT 0.50)', xt: 0.5 },
] as const;

export interface GasValvePrvInput {
  readonly gasId: IndustrialGasId;
  readonly valveBodyId: 'globe' | 'ball' | 'butterfly';
  readonly flowNm3PerH: number;
  readonly p1BarAbs: number;
  readonly p2BarAbs: number;
  readonly tempC: number;
  readonly prvSetPressureBarG: number;
  readonly prvMassFlowKgPerH: number;
}

export const GAS_VALVE_PRV_DEFAULTS: Readonly<GasValvePrvInput> = {
  gasId: 'nitrogen',
  valveBodyId: 'globe',
  flowNm3PerH: 450,
  p1BarAbs: 10.0,
  p2BarAbs: 4.5,
  tempC: 25,
  prvSetPressureBarG: 12.0,
  prvMassFlowKgPerH: 2800,
};

export interface GasValvePrvEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly gasValve: GasValveSizingResult | null;
  readonly prv: GasPrvApi520Result | null;
  readonly nextLargerOrifice: string | null;
  readonly chartSvg: string;
}

function renderGasPrvSvg(
  gasValve: GasValveSizingResult,
  prv: GasPrvApi520Result,
): string {
  const W = 330;
  const H = 148;
  const x0 = 14;
  const x1 = W - 14;
  const barW = x1 - x0;

  // Top half: Pressure drop ratio x vs choked threshold x_choked
  const xPct = Math.min(1, gasValve.pressureDropRatioX);
  const xcPct = Math.min(1, gasValve.chokedThresholdX);
  const fillColor = gasValve.isChokedSonic ? '#f97316' : '#38bdf8';

  // Bottom half: API 526 Orifice Ladder D..T highlighting selected orifice
  const orifices = API_526_ORIFICES;
  const cellW = barW / orifices.length;
  const ladder = orifices
    .map((o, idx) => {
      const cx = x0 + idx * cellW;
      const isSelected = prv.selectedOrifice === o.letter;
      const fill = isSelected
        ? '#2563eb'
        : o.areaMM2 < prv.requiredAreaMM2
          ? '#1e293b'
          : '#0f2937';
      const stroke = isSelected ? '#60a5fa' : '#334155';
      const textFill = isSelected ? '#f8fafc' : '#94a3b8';
      return [
        `<rect x="${(cx + 1).toFixed(1)}" y="96" width="${(cellW - 2).toFixed(1)}" height="24" rx="2.5" fill="${fill}" stroke="${stroke}" stroke-width="${isSelected ? '1.3' : '0.8'}"/>`,
        `<text x="${(cx + cellW * 0.5).toFixed(1)}" y="112" text-anchor="middle" fill="${textFill}" font-family="monospace" font-size="8.5" font-weight="${isSelected ? 'bold' : 'normal'}">${o.letter}</text>`,
      ].join('');
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="${x0}" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">ISA-75.01 GAS EXPANSION (Y=${gasValve.expansionFactorY.toFixed(3)}) &amp; API 526</text>`,
    // Gas ΔP/P1 bar
    `<text x="${x0}" y="34" fill="#cbd5e1" font-family="monospace" font-size="8.2">x = ΔP/P₁ = ${gasValve.pressureDropRatioX.toFixed(2)}  (Choked xT·Fγ = ${gasValve.chokedThresholdX.toFixed(2)})</text>`,
    `<rect x="${x0}" y="40" width="${barW}" height="12" rx="3" fill="#1e293b"/>`,
    `<rect x="${x0}" y="40" width="${(xPct * barW).toFixed(1)}" height="12" rx="3" fill="${fillColor}"/>`,
    `<line x1="${(x0 + xcPct * barW).toFixed(1)}" y1="37" x2="${(x0 + xcPct * barW).toFixed(1)}" y2="55" stroke="#fbbf24" stroke-width="1.5"/>`,
    `<text x="${x0}" y="66" fill="#94a3b8" font-family="monospace" font-size="8">Regime: ${gasValve.isChokedSonic ? 'MACH-1 SONIC CHOKED' : 'SUBSONIC'} · ${gasValve.flowRateScfm.toFixed(0)} SCFM</text>`,
    // API 526 ladder
    `<text x="${x0}" y="88" fill="#cbd5e1" font-family="monospace" font-size="8.2">API 526 Orifice: ${prv.selectedOrifice} (${prv.requiredAreaMM2.toFixed(0)} / ${prv.selectedOrificeAreaMM2 ?? '—'} mm² · ${prv.orificeUtilizationPct ? prv.orificeUtilizationPct.toFixed(0) : '—'}%)</text>`,
    ladder,
    `<text x="${x0}" y="${H - 6}" fill="#94a3b8" font-family="monospace" font-size="8">PRV ${prv.flowRegime.toUpperCase()} · P₁=${(prv.relievingPressureKPaAbs / 100).toFixed(2)} bar abs · C=${prv.apiConstantC.toFixed(3)}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateGasValveAndPrv(
  input: GasValvePrvInput,
): GasValvePrvEvaluation {
  const gas = INDUSTRIAL_GASES[input.gasId] ?? INDUSTRIAL_GASES.air;
  const body =
    GAS_VALVE_BODY_OPTIONS.find((b) => b.id === input.valveBodyId) ??
    GAS_VALVE_BODY_OPTIONS[0];
  const p1 = Math.max(1.2, input.p1BarAbs);
  const p2 = Math.min(p1 - 0.1, Math.max(0.2, input.p2BarAbs));

  try {
    const gasValve = sizeControlValveGas({
      gas: input.gasId,
      flowRateNm3PerH: Math.max(1, input.flowNm3PerH),
      inletPressureBarAbs: p1,
      outletPressureBarAbs: p2,
      temperatureC: input.tempC,
      pressureDropRatioFactorXt: body.xt,
    });
    const prv = sizeGasReliefValveApi520({
      massFlowKgPerH: Math.max(10, input.prvMassFlowKgPerH),
      setPressureKPaG: Math.max(100, input.prvSetPressureBarG * 100),
      overpressurePct: 10,
      backPressureKPaG: 0,
      relievingTempC: input.tempC,
      molarMassKgPerKmol: gas.molarMassGPerMol,
      specificHeatRatioK: gas.gamma,
    });
    const nextSel = selectApi526Orifice(prv.requiredAreaMM2 * 1.25);
    const chartSvg = renderGasPrvSvg(gasValve, prv);

    return {
      valid: true,
      error: null,
      gasValve,
      prv,
      nextLargerOrifice: nextSel.letter,
      chartSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      gasValve: null,
      prv: null,
      nextLargerOrifice: null,
      chartSvg: '',
    };
  }
}
