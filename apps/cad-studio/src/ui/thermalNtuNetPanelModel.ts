import {
  analyzeHeatExchangerNtu,
  solveThermalResistanceNetwork,
  type HeatExchangerArrangement,
  type HeatExchangerNtuResult,
  type ThermalNetworkResult,
} from '@barocss/cad-cae/multiphysics';

export type ThermalNtuMode = 'rth-network' | 'hx-ntu';

export const THERMAL_NET_PRESETS: readonly {
  readonly id: 'igbt-coldplate' | 'dual-soc-module' | 'led-bar-chassis';
  readonly label: string;
  readonly loadAW: number;
  readonly loadBW: number;
  readonly timR: number;
  readonly sinkR: number;
  readonly ambientC: number;
}[] = [
  {
    id: 'igbt-coldplate',
    label: 'EV IGBT Inverter + Cold Plate',
    loadAW: 65,
    loadBW: 45,
    timR: 0.28,
    sinkR: 0.35,
    ambientC: 40,
  },
  {
    id: 'dual-soc-module',
    label: 'Dual AI SoC + Shared Vapor Chamber',
    loadAW: 35,
    loadBW: 30,
    timR: 0.45,
    sinkR: 0.55,
    ambientC: 30,
  },
  {
    id: 'led-bar-chassis',
    label: 'High-Bay LED Array + Extruded Housing',
    loadAW: 22,
    loadBW: 22,
    timR: 0.6,
    sinkR: 0.9,
    ambientC: 25,
  },
];

export const HX_NTU_ARRANGEMENTS: readonly {
  readonly value: HeatExchangerArrangement;
  readonly label: string;
}[] = [
  { value: 'counter-flow', label: 'Counter-Flow' },
  { value: 'parallel-flow', label: 'Parallel-Flow' },
  { value: 'shell-tube-1-2', label: '1-2 Shell & Tube' },
  { value: 'crossflow-unmixed', label: 'Crossflow Unmixed' },
  { value: 'phase-change', label: 'Condenser / Evap.' },
];

export interface ThermalNetInput {
  readonly presetId: 'igbt-coldplate' | 'dual-soc-module' | 'led-bar-chassis';
  readonly loadAW: number;
  readonly loadBW: number;
  readonly timR: number;
  readonly sinkR: number;
  readonly ambientC: number;
}

export const THERMAL_NET_DEFAULTS: ThermalNetInput = {
  presetId: 'igbt-coldplate',
  loadAW: 65,
  loadBW: 45,
  timR: 0.28,
  sinkR: 0.35,
  ambientC: 40,
};

export interface HxNtuInput {
  readonly arrangement: HeatExchangerArrangement;
  readonly hotInC: number;
  readonly coldInC: number;
  readonly hotCapWPerK: number;
  readonly coldCapWPerK: number;
  readonly uValueWPerM2K: number;
  readonly areaM2: number;
}

export const HX_NTU_DEFAULTS: HxNtuInput = {
  arrangement: 'counter-flow',
  hotInC: 92,
  coldInC: 24,
  hotCapWPerK: 2400,
  coldCapWPerK: 3200,
  uValueWPerM2K: 850,
  areaM2: 4.5,
};

export interface ThermalNetEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly result: ThermalNetworkResult | null;
  readonly networkSvg: string;
}

export interface HxNtuEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly result: HeatExchangerNtuResult | null;
  readonly curveSvg: string;
}

export function evaluateThermalNet(
  input: ThermalNetInput,
): ThermalNetEvalResult {
  const qA = Math.max(1, Math.min(500, input.loadAW));
  const qB = Math.max(1, Math.min(500, input.loadBW));
  const rTim = Math.max(0.05, Math.min(5, input.timR));
  const rSink = Math.max(0.05, Math.min(5, input.sinkR));
  const tAmb = Math.max(-20, Math.min(95, input.ambientC));

  try {
    const result = solveThermalResistanceNetwork({
      nodes: [
        { id: 'DIE_A', heatLoadW: qA, maxAllowedTempC: 125 },
        { id: 'DIE_B', heatLoadW: qB, maxAllowedTempC: 125 },
        { id: 'SPREADER', heatLoadW: 0, maxAllowedTempC: 105 },
        { id: 'AMBIENT', fixedTempC: tAmb },
      ],
      branches: [
        { id: 'tim_a', fromNodeId: 'DIE_A', toNodeId: 'SPREADER', resistanceCPerW: rTim },
        { id: 'tim_b', fromNodeId: 'DIE_B', toNodeId: 'SPREADER', resistanceCPerW: rTim * 1.1 },
        { id: 'cross', fromNodeId: 'DIE_A', toNodeId: 'DIE_B', resistanceCPerW: 3.5 },
        { id: 'sink', fromNodeId: 'SPREADER', toNodeId: 'AMBIENT', resistanceCPerW: rSink },
      ],
    });

    const map = new Map(result.nodes.map((n) => [n.id, n]));
    const nA = map.get('DIE_A')!;
    const nB = map.get('DIE_B')!;
    const nS = map.get('SPREADER')!;
    const n0 = map.get('AMBIENT')!;
    const col = (ok: boolean) => (ok ? '#22c55e' : '#ef4444');

    const networkSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 148">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">THERMAL RESISTANCE NETWORK · ${(qA + qB).toFixed(0)}W</text>`,
      `<line x1="64" y1="48" x2="152" y2="74" stroke="#38bdf8" stroke-width="2"/>`,
      `<line x1="64" y1="100" x2="152" y2="74" stroke="#38bdf8" stroke-width="2"/>`,
      `<line x1="168" y1="74" x2="254" y2="74" stroke="#f59e0b" stroke-width="2.5"/>`,
      `<rect x="14" y="34" width="56" height="28" rx="4" fill="#1e293b" stroke="${col(nA.passesLimit)}" stroke-width="1.5"/>`,
      `<text x="42" y="46" fill="#e2e8f0" font-family="monospace" font-size="8" text-anchor="middle">DIE_A</text>`,
      `<text x="42" y="57" fill="${col(nA.passesLimit)}" font-family="monospace" font-size="8.5" font-weight="bold" text-anchor="middle">${nA.temperatureC.toFixed(1)}°C</text>`,
      `<rect x="14" y="86" width="56" height="28" rx="4" fill="#1e293b" stroke="${col(nB.passesLimit)}" stroke-width="1.5"/>`,
      `<text x="42" y="98" fill="#e2e8f0" font-family="monospace" font-size="8" text-anchor="middle">DIE_B</text>`,
      `<text x="42" y="109" fill="${col(nB.passesLimit)}" font-family="monospace" font-size="8.5" font-weight="bold" text-anchor="middle">${nB.temperatureC.toFixed(1)}°C</text>`,
      `<rect x="130" y="60" width="60" height="28" rx="4" fill="#1e293b" stroke="${col(nS.passesLimit)}" stroke-width="1.5"/>`,
      `<text x="160" y="72" fill="#e2e8f0" font-family="monospace" font-size="8" text-anchor="middle">SPREAD</text>`,
      `<text x="160" y="83" fill="${col(nS.passesLimit)}" font-family="monospace" font-size="8.5" font-weight="bold" text-anchor="middle">${nS.temperatureC.toFixed(1)}°C</text>`,
      `<rect x="248" y="60" width="58" height="28" rx="4" fill="#172554" stroke="#38bdf8" stroke-width="1.5"/>`,
      `<text x="277" y="72" fill="#cbd5e1" font-family="monospace" font-size="8" text-anchor="middle">SINK</text>`,
      `<text x="277" y="83" fill="#38bdf8" font-family="monospace" font-size="8.5" font-weight="bold" text-anchor="middle">${n0.temperatureC.toFixed(1)}°C</text>`,
      `<text x="12" y="138" fill="#94a3b8" font-family="monospace" font-size="8.5">Hottest: ${result.hottestNodeId} (${result.maxTemperatureC.toFixed(1)}°C) · Balance Err ${result.energyBalanceResidualW.toExponential(1)}W</text>`,
      `</svg>`,
    ].join('');

    return { valid: true, error: null, result, networkSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      result: null,
      networkSvg: '',
    };
  }
}

export function evaluateHxNtu(input: HxNtuInput): HxNtuEvalResult {
  const thi = Math.max(20, Math.min(350, input.hotInC));
  const tci = Math.max(-20, Math.min(thi - 2, input.coldInC));
  const ch = Math.max(50, Math.min(50_000, input.hotCapWPerK));
  const cc = Math.max(50, Math.min(50_000, input.coldCapWPerK));
  const u = Math.max(10, Math.min(10_000, input.uValueWPerM2K));
  const area = Math.max(0.1, Math.min(100, input.areaM2));

  try {
    const result = analyzeHeatExchangerNtu({
      arrangement: input.arrangement,
      hotInletTempC: thi,
      coldInletTempC: tci,
      hotCapacityRateWPerK: ch,
      coldCapacityRateWPerK: cc,
      overallUValueWPerM2K: u,
      surfaceAreaM2: area,
    });

    // Build ε-NTU curve across NTU in [0.1 .. max(4, ntu*1.3)]
    const maxNtu = Math.max(4, result.ntu * 1.25);
    const pts: string[] = [];
    for (let i = 0; i <= 20; i++) {
      const ntuI = (maxNtu * i) / 20;
      const aI = Math.max(0.01, (ntuI * result.cMinWPerK) / u);
      const rI = analyzeHeatExchangerNtu({
        arrangement: input.arrangement,
        hotInletTempC: thi,
        coldInletTempC: tci,
        hotCapacityRateWPerK: ch,
        coldCapacityRateWPerK: cc,
        overallUValueWPerM2K: u,
        surfaceAreaM2: aI,
      });
      const x = 28 + (ntuI / maxNtu) * 272;
      const y = 122 - rI.effectiveness * 88;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const opX = 28 + (result.ntu / maxNtu) * 272;
    const opY = 122 - result.effectiveness * 88;

    const curveSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 148">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">ε-NTU CURVE · Cr=${result.capacityRatioCr.toFixed(2)} · ε=${(result.effectiveness * 100).toFixed(1)}%</text>`,
      `<rect x="28" y="30" width="272" height="92" fill="#111827" stroke="#334155" stroke-width="1"/>`,
      `<polyline points="${pts.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2"/>`,
      `<circle cx="${opX.toFixed(1)}" cy="${opY.toFixed(1)}" r="4.5" fill="#22c55e" stroke="#f8fafc" stroke-width="1.2"/>`,
      `<text x="12" y="139" fill="#94a3b8" font-family="monospace" font-size="8.5">NTU=${result.ntu.toFixed(2)} · Q=${(result.actualHeatDutyW / 1000).toFixed(1)} kW · Th,o=${result.hotOutletTempC.toFixed(1)}°C · Tc,o=${result.coldOutletTempC.toFixed(1)}°C</text>`,
      `</svg>`,
    ].join('');

    return { valid: true, error: null, result, curveSvg };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      result: null,
      curveSvg: '',
    };
  }
}
