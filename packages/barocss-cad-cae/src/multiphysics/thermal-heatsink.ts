// Wave 10 Item 4 (#2304): Steady-State Thermal Resistance Network Solver &
// Extruded Plate-Fin / Pin-Fin Heat-Sink Convection & Fin-Count Optimizer.
//
// Benchmarks Incropera/DeWitt Heat Transfer & Bar-Cohen/Rohsenow fin-array correlations.

import { assertAllFiniteFields, assertIntegerRange, assertOwnKey } from '../internal/validation.js';

const MAX_HEATSINK_FINS = 2_000;
// (Elenbaas / Bar-Cohen-Rohsenow natural convection, Teertstra forced convection, Zukauskas pin-fin).

export interface ThermalNetworkNodeSpec {
  readonly id: string;
  /** Applied internal heat dissipation Q in Watts (default: 0). */
  readonly heatLoadW?: number;
  /** Optional fixed Dirichlet temperature boundary in degC (e.g. ambient air or cold plate). */
  readonly fixedTempC?: number;
  /** Optional maximum allowable operating temperature in degC (e.g. IC Tj_max = 105 C). */
  readonly maxAllowedTempC?: number;
}

export interface ThermalNetworkBranchSpec {
  readonly id?: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  /** Thermal resistance R_theta in degC/W (> 0). */
  readonly resistanceCPerW: number;
}

export interface ThermalNetworkSpec {
  readonly nodes: readonly ThermalNetworkNodeSpec[];
  readonly branches: readonly ThermalNetworkBranchSpec[];
}

export interface ThermalNetworkNodeResult {
  readonly id: string;
  readonly temperatureC: number;
  readonly appliedHeatLoadW: number;
  /** Net heat absorbed by fixed boundary (negative = heat leaving network into sink). */
  readonly boundaryHeatFlowW: number;
  readonly maxAllowedTempC?: number;
  readonly thermalMarginC?: number;
  readonly passesLimit: boolean;
}

export interface ThermalNetworkBranchResult {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly resistanceCPerW: number;
  /** Heat flow from `fromNodeId` to `toNodeId` in Watts (positive when T_from > T_to). */
  readonly heatFlowW: number;
  readonly deltaTC: number;
}

export interface ThermalNetworkResult {
  readonly nodes: readonly ThermalNetworkNodeResult[];
  readonly branches: readonly ThermalNetworkBranchResult[];
  readonly totalAppliedHeatW: number;
  readonly totalBoundarySinkW: number;
  /** Global energy balance residual |Q_in + Q_boundary| in Watts (should be ~0). */
  readonly energyBalanceResidualW: number;
  readonly maxTemperatureC: number;
  readonly hottestNodeId: string;
  readonly passesAllThermalLimits: boolean;
}

function solveDenseLinear(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);
  for (let k = 0; k < n; k++) {
    let pivot = k;
    let maxV = Math.abs(M[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(M[i * n + k]);
      if (v > maxV) {
        maxV = v;
        pivot = i;
      }
    }
    if (maxV < 1e-18) {
      throw new Error('Thermal resistance network matrix is singular (check for floating disconnected nodes without a fixedTempC reference).');
    }
    if (pivot !== k) {
      for (let j = k; j < n; j++) {
        const tmp = M[k * n + j];
        M[k * n + j] = M[pivot * n + j];
        M[pivot * n + j] = tmp;
      }
      const tmpR = rhs[k];
      rhs[k] = rhs[pivot];
      rhs[pivot] = tmpR;
    }
    const diag = M[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = M[i * n + k] / diag;
      if (Math.abs(f) < 1e-18) continue;
      for (let j = k + 1; j < n; j++) M[i * n + j] -= f * M[k * n + j];
      rhs[i] -= f * rhs[k];
    }
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = rhs[i];
    for (let j = i + 1; j < n; j++) s -= M[i * n + j] * x[j];
    x[i] = s / M[i * n + i];
  }
  return x;
}

/**
 * Solves an arbitrary steady-state multi-node thermal resistance network (G * T = Q).
 */
export function solveThermalResistanceNetwork(spec: ThermalNetworkSpec): ThermalNetworkResult {
  assertAllFiniteFields(spec, 'solveThermalResistanceNetwork');
  const n = spec.nodes.length;
  if (n === 0) throw new Error('ThermalNetworkSpec requires at least one node.');

  const idxById = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    if (idxById.has(spec.nodes[i].id)) {
      throw new Error(`Duplicate thermal node id '${spec.nodes[i].id}'.`);
    }
    idxById.set(spec.nodes[i].id, i);
  }

  const G = new Float64Array(n * n);
  for (const br of spec.branches) {
    const i = idxById.get(br.fromNodeId);
    const j = idxById.get(br.toNodeId);
    if (i === undefined || j === undefined) {
      throw new Error(`Thermal branch references unknown node '${br.fromNodeId}' or '${br.toNodeId}'.`);
    }
    if (!(br.resistanceCPerW > 0)) {
      throw new Error(`Thermal branch resistance must be positive (got ${br.resistanceCPerW}).`);
    }
    const g = 1 / br.resistanceCPerW;
    G[i * n + i] += g;
    G[j * n + j] += g;
    G[i * n + j] -= g;
    G[j * n + i] -= g;
  }

  const GOrig = new Float64Array(G);
  const Q = new Float64Array(n);
  let totalAppliedHeatW = 0;

  for (let i = 0; i < n; i++) {
    const q = spec.nodes[i].heatLoadW ?? 0;
    Q[i] = q;
    if (spec.nodes[i].fixedTempC === undefined) totalAppliedHeatW += q;
  }

  // Enforce Dirichlet fixed-temperature boundaries
  let hasFixed = false;
  for (let i = 0; i < n; i++) {
    const tFix = spec.nodes[i].fixedTempC;
    if (tFix !== undefined) {
      hasFixed = true;
      for (let j = 0; j < n; j++) {
        G[i * n + j] = 0;
      }
      G[i * n + i] = 1;
      Q[i] = tFix;
    }
  }
  if (!hasFixed) {
    throw new Error('Thermal network requires at least one fixedTempC reference boundary node.');
  }

  const T = solveDenseLinear(G, Q, n);

  const nodeResults: ThermalNetworkNodeResult[] = [];
  let totalBoundarySinkW = 0;
  let maxTemperatureC = -Infinity;
  let hottestNodeId = spec.nodes[0].id;
  let passesAllThermalLimits = true;

  for (let i = 0; i < n; i++) {
    const nd = spec.nodes[i];
    const temp = T[i];
    let gt = 0;
    for (let j = 0; j < n; j++) gt += GOrig[i * n + j] * T[j];
    const boundaryHeatFlowW = nd.fixedTempC !== undefined ? gt : 0;
    if (nd.fixedTempC !== undefined) totalBoundarySinkW += boundaryHeatFlowW;

    const margin = nd.maxAllowedTempC !== undefined ? nd.maxAllowedTempC - temp : undefined;
    const passes = margin === undefined || margin >= -1e-9;
    if (!passes) passesAllThermalLimits = false;

    if (temp > maxTemperatureC) {
      maxTemperatureC = temp;
      hottestNodeId = nd.id;
    }

    nodeResults.push({
      id: nd.id,
      temperatureC: temp,
      appliedHeatLoadW: nd.heatLoadW ?? 0,
      boundaryHeatFlowW,
      maxAllowedTempC: nd.maxAllowedTempC,
      thermalMarginC: margin,
      passesLimit: passes,
    });
  }

  const branchResults: ThermalNetworkBranchResult[] = spec.branches.map((br, idx) => {
    const i = idxById.get(br.fromNodeId)!;
    const j = idxById.get(br.toNodeId)!;
    const deltaTC = T[i] - T[j];
    return {
      id: br.id ?? `branch_${idx + 1}`,
      fromNodeId: br.fromNodeId,
      toNodeId: br.toNodeId,
      resistanceCPerW: br.resistanceCPerW,
      heatFlowW: deltaTC / br.resistanceCPerW,
      deltaTC,
    };
  });

  return {
    nodes: nodeResults,
    branches: branchResults,
    totalAppliedHeatW,
    totalBoundarySinkW,
    energyBalanceResidualW: Math.abs(totalAppliedHeatW + totalBoundarySinkW),
    maxTemperatureC,
    hottestNodeId,
    passesAllThermalLimits,
  };
}

export type HeatSinkMaterialId = 'aluminum-6063' | 'aluminum-6061' | 'copper-c110' | 'magnesium-az91d';

export interface HeatSinkMaterialSpec {
  readonly id: string;
  readonly name: string;
  /** Thermal conductivity k in W/(m*K). */
  readonly conductivityWPerMK: number;
  /** Density in kg/m^3. */
  readonly densityKgPerM3: number;
}

export const HEATSINK_MATERIALS: Readonly<Record<HeatSinkMaterialId, HeatSinkMaterialSpec>> = {
  'aluminum-6063': {
    id: 'aluminum-6063',
    name: 'Extruded Aluminum 6063-T5',
    conductivityWPerMK: 200,
    densityKgPerM3: 2700,
  },
  'aluminum-6061': {
    id: 'aluminum-6061',
    name: 'Aluminum 6061-T6',
    conductivityWPerMK: 167,
    densityKgPerM3: 2700,
  },
  'copper-c110': {
    id: 'copper-c110',
    name: 'Electrolytic Copper C11000',
    conductivityWPerMK: 390,
    densityKgPerM3: 8940,
  },
  'magnesium-az91d': {
    id: 'magnesium-az91d',
    name: 'Die-Cast Magnesium AZ91D',
    conductivityWPerMK: 72,
    densityKgPerM3: 1810,
  },
};

export interface HeatSinkFinArraySpec {
  readonly finKind: 'plate' | 'pin';
  /** Base width W perpendicular to airflow (mm). */
  readonly baseWidthMM: number;
  /** Base length L parallel to airflow / vertical height in natural convection (mm). */
  readonly baseLengthMM: number;
  /** Base plate thickness tb (mm). */
  readonly baseThicknessMM: number;
  /** Fin height H protruding above base plate (mm). */
  readonly finHeightMM: number;
  /** Plate-fin parameters (required when finKind === 'plate'). */
  readonly finCount?: number;
  readonly finThicknessMM?: number;
  /** Circular pin-fin parameters (required when finKind === 'pin'). */
  readonly pinRows?: number;
  readonly pinCols?: number;
  readonly pinDiameterMM?: number;
  /** Material ID or custom thermal properties (default: 'aluminum-6063'). */
  readonly material?: HeatSinkMaterialId | HeatSinkMaterialSpec;
  /** Convection regime ('natural' vertical buoyancy or 'forced' airflow). */
  readonly convectionMode: 'natural' | 'forced';
  /** Approach airflow velocity in m/s (required for 'forced' convection). */
  readonly airVelocityMPerS?: number;
  /** Heat load Q applied to the heat sink base in Watts. */
  readonly heatLoadW: number;
  /** Ambient air temperature in degC (default: 25). */
  readonly ambientTempC?: number;
  /** Optional thermal resistance from IC junction to heatsink base R_theta_JB (degC/W). */
  readonly junctionToBaseResistanceCPerW?: number;
}

export interface HeatSinkFinArrayResult {
  readonly finKind: 'plate' | 'pin';
  readonly finCount: number;
  /** Clear inter-fin channel spacing s in mm. */
  readonly finSpacingMM: number;
  /** Average convective heat transfer coefficient h in W/(m^2*K). */
  readonly convectionCoeffWPerM2K: number;
  /** Dimensionless Nusselt number based on channel spacing / pin diameter. */
  readonly nusseltNumber: number;
  /** Single-fin conduction efficiency eta_f = tanh(m*Lc) / (m*Lc) in (0, 1]. */
  readonly finEfficiency: number;
  /** Overall extended-surface efficiency eta_o in (0, 1]. */
  readonly overallSurfaceEfficiency: number;
  /** Total exposed convective surface area (fins + exposed base) in mm^2. */
  readonly totalSurfaceAreaMM2: number;
  /** Base plate conduction thermal resistance R_base (degC/W). */
  readonly baseConductionResistanceCPerW: number;
  /** Convective fin-array thermal resistance R_conv (degC/W). */
  readonly convectiveResistanceCPerW: number;
  /** Total sink-to-ambient thermal resistance R_theta_SA = R_base + R_conv (degC/W). */
  readonly thermalResistanceSA_CPerW: number;
  /** Steady-state base temperature T_base (degC). */
  readonly baseTempC: number;
  /** Steady-state junction temperature T_junction (degC, equals baseTempC if R_JB omitted). */
  readonly junctionTempC: number;
  /** Solid heat-sink mass in kg. */
  readonly massKg: number;
}

export interface HeatSinkFinOptimizationResult {
  readonly optimalFinCount: number;
  readonly optimalResult: HeatSinkFinArrayResult;
  readonly sweep: readonly {
    readonly finCount: number;
    readonly finSpacingMM: number;
    readonly thermalResistanceSA_CPerW: number;
    readonly baseTempC: number;
    readonly massKg: number;
  }[];
}

function resolveHeatSinkMaterial(m?: HeatSinkMaterialId | HeatSinkMaterialSpec): HeatSinkMaterialSpec {
  if (!m) return HEATSINK_MATERIALS['aluminum-6063'];
  return typeof m === 'string' ? assertOwnKey(HEATSINK_MATERIALS, m, 'material') : m;
}

/**
 * Air thermophysical properties at film temperature T_film (degC, 1 atm).
 */
function airPropertiesAt(tempC: number): {
  readonly k: number;
  readonly nu: number;
  readonly alpha: number;
  readonly pr: number;
  readonly beta: number;
} {
  const T = Math.max(0, Math.min(200, tempC));
  const TK = T + 273.15;
  // Linearized textbook dry-air fits accurate within <1.5% over 0..150 C
  const k = 0.0241 + 7.5e-5 * T;           // W/(m*K)
  const nu = (13.3 + 0.095 * T) * 1e-6;    // m^2/s
  const pr = 0.713 - 0.00018 * T;
  const alpha = nu / pr;                   // m^2/s
  const beta = 1 / TK;                     // 1/K
  return { k, nu, alpha, pr, beta };
}

/**
 * Analyzes an extruded plate-fin or circular pin-fin heat sink under natural or forced
 * air convection, computing Nusselt number, fin efficiency, R_theta_SA, temperatures, and mass.
 */
export function analyzeHeatSinkFinArray(spec: HeatSinkFinArraySpec): HeatSinkFinArrayResult {
  assertAllFiniteFields(spec, 'analyzeHeatSinkFinArray');
  const W = spec.baseWidthMM * 1e-3;
  const L = spec.baseLengthMM * 1e-3;
  const tb = spec.baseThicknessMM * 1e-3;
  const H = spec.finHeightMM * 1e-3;
  if (!(W > 0) || !(L > 0) || !(tb > 0) || !(H > 0)) {
    throw new Error('HeatSinkFinArraySpec requires positive baseWidthMM, baseLengthMM, baseThicknessMM, and finHeightMM.');
  }

  const mat = resolveHeatSinkMaterial(spec.material);
  const kSolid = mat.conductivityWPerMK;
  const tAmb = spec.ambientTempC ?? 25;
  const Q = Math.max(0, spec.heatLoadW);

  let finCount: number;
  let spacingM: number;
  let areaFinsM2: number;
  let areaExposedBaseM2: number;
  let finVolM3: number;
  let mCoeffFromH: (h: number) => number;
  let Lc: number;

  if (spec.finKind === 'plate') {
    finCount = Math.max(2, Math.round(spec.finCount ?? 10));
    const tf = (spec.finThicknessMM ?? 1.5) * 1e-3;
    if (!(tf > 0) || finCount * tf >= W) {
      throw new Error('Plate fins exceed baseWidthMM (finCount * finThicknessMM must be < baseWidthMM).');
    }
    spacingM = (W - finCount * tf) / (finCount - 1);
    Lc = H + tf * 0.5;
    // Wetted area of all plate fins (both sides + tip)
    areaFinsM2 = finCount * (2 * H * L + tf * L);
    areaExposedBaseM2 = Math.max(0, (W - finCount * tf) * L);
    finVolM3 = finCount * tf * H * L;
    mCoeffFromH = h => Math.sqrt((2 * h) / (kSolid * tf));
  } else {
    const rows = Math.max(2, Math.round(spec.pinRows ?? 6));
    const cols = Math.max(2, Math.round(spec.pinCols ?? 6));
    const Dp = (spec.pinDiameterMM ?? 3.0) * 1e-3;
    if (!(Dp > 0) || cols * Dp >= W || rows * Dp >= L) {
      throw new Error('Pin fin array exceeds baseWidthMM or baseLengthMM.');
    }
    finCount = rows * cols;
    const sW = (W - cols * Dp) / (cols - 1);
    const sL = (L - rows * Dp) / (rows - 1);
    spacingM = Math.min(sW, sL);
    Lc = H + Dp * 0.25;
    areaFinsM2 = finCount * (Math.PI * Dp * H + 0.25 * Math.PI * Dp * Dp);
    areaExposedBaseM2 = Math.max(0, W * L - finCount * 0.25 * Math.PI * Dp * Dp);
    finVolM3 = finCount * 0.25 * Math.PI * Dp * Dp * H;
    mCoeffFromH = h => Math.sqrt((4 * h) / (kSolid * Dp));
  }

  const areaTotalM2 = areaFinsM2 + areaExposedBaseM2;
  const rBase = tb / (kSolid * W * L);
  const massKg = (W * L * tb + finVolM3) * mat.densityKgPerM3;

  // Iterate film temperature (4 iterations converges natural convection buoyancy to <1e-4 C)
  let deltaT = Math.max(10, Q * 1.5);
  let hConv = 10;
  let Nu = 1;
  let etaF = 1;
  let etaO = 1;
  let rConv = 1;

  const iters = spec.convectionMode === 'natural' ? 6 : 2;
  for (let it = 0; it < iters; it++) {
    const air = airPropertiesAt(tAmb + 0.5 * deltaT);
    if (spec.convectionMode === 'natural') {
      // Bar-Cohen & Rohsenow / Elenbaas vertical channel correlation
      const g = 9.80665;
      const dTEff = Math.max(0.5, deltaT);
      const RaS = (g * air.beta * dTEff * Math.pow(spacingM, 4)) / (air.nu * air.alpha * L);
      Nu = Math.pow(576 / (RaS * RaS) + 2.873 / Math.sqrt(RaS), -0.5);
      hConv = (Nu * air.k) / spacingM;
    } else {
      const U = Math.max(0.05, spec.airVelocityMPerS ?? 2.0);
      if (spec.finKind === 'plate') {
        // Teertstra et al. (2000) forced convection parallel-plate developing channel correlation
        const ReStar = ((U * spacingM) / air.nu) * (spacingM / L);
        const term1 = Math.pow((ReStar * air.pr) / 2, -3);
        const term2 = Math.pow(
          0.664 * Math.sqrt(ReStar) * Math.pow(air.pr, 1 / 3) * Math.sqrt(1 + 3.65 / Math.sqrt(ReStar)),
          -3,
        );
        Nu = Math.pow(term1 + term2, -1 / 3);
        hConv = (Nu * air.k) / spacingM;
      } else {
        // Zukauskas in-line pin-fin bank correlation (based on max gap velocity)
        const Dp = (spec.pinDiameterMM ?? 3.0) * 1e-3;
        const cols = Math.max(2, Math.round(spec.pinCols ?? 6));
        const pitchW = W / cols;
        const uMax = U * (pitchW / Math.max(1e-4, pitchW - Dp));
        const ReD = (uMax * Dp) / air.nu;
        Nu = 0.27 * Math.pow(ReD, 0.63) * Math.pow(air.pr, 0.36);
        hConv = (Nu * air.k) / Dp;
      }
    }

    const m = mCoeffFromH(hConv);
    const mLc = m * Lc;
    etaF = mLc > 1e-6 ? Math.tanh(mLc) / mLc : 1.0;
    etaO = 1 - (areaFinsM2 / areaTotalM2) * (1 - etaF);
    rConv = 1 / Math.max(1e-9, etaO * hConv * areaTotalM2);
    deltaT = Q * rConv;
  }

  const thermalResistanceSA = rBase + rConv;
  const baseTempC = tAmb + Q * thermalResistanceSA;
  const junctionTempC = baseTempC + Q * (spec.junctionToBaseResistanceCPerW ?? 0);

  return {
    finKind: spec.finKind,
    finCount,
    finSpacingMM: spacingM * 1000,
    convectionCoeffWPerM2K: hConv,
    nusseltNumber: Nu,
    finEfficiency: etaF,
    overallSurfaceEfficiency: etaO,
    totalSurfaceAreaMM2: areaTotalM2 * 1e6,
    baseConductionResistanceCPerW: rBase,
    convectiveResistanceCPerW: rConv,
    thermalResistanceSA_CPerW: thermalResistanceSA,
    baseTempC,
    junctionTempC,
    massKg,
  };
}

/**
 * Sweeps extruded plate-fin counts to find the thermally optimal fin count minimizing
 * sink-to-ambient thermal resistance R_theta_SA (balancing boundary-layer choking vs surface area).
 */
export function optimizeHeatSinkFinCount(
  spec: Omit<HeatSinkFinArraySpec, 'finKind' | 'finCount'>,
  options: {
    readonly minFins?: number;
    readonly maxFins?: number;
    readonly minFinGapMM?: number;
  } = {},
): HeatSinkFinOptimizationResult {
  assertAllFiniteFields(spec, 'optimizeHeatSinkFinCount.spec');
  assertAllFiniteFields(options, 'optimizeHeatSinkFinCount.options');
  const tf = spec.finThicknessMM ?? 1.5;
  const minGap = Math.max(0.5, options.minFinGapMM ?? 1.5);
  const maxGeomFins = Math.floor((spec.baseWidthMM + minGap) / (tf + minGap));
  const lo = Math.max(2, Math.round(options.minFins ?? 3));
  const hi = Math.max(lo, Math.min(Math.round(options.maxFins ?? maxGeomFins), maxGeomFins));
  assertIntegerRange(hi, 'maxFins', 2, MAX_HEATSINK_FINS);

  const sweep: Array<{
    readonly finCount: number;
    readonly finSpacingMM: number;
    readonly thermalResistanceSA_CPerW: number;
    readonly baseTempC: number;
    readonly massKg: number;
  }> = [];

  let bestResult: HeatSinkFinArrayResult | null = null;
  let bestCount = lo;

  for (let n = lo; n <= hi; n++) {
    const res = analyzeHeatSinkFinArray({ ...spec, finKind: 'plate', finCount: n });
    sweep.push({
      finCount: n,
      finSpacingMM: res.finSpacingMM,
      thermalResistanceSA_CPerW: res.thermalResistanceSA_CPerW,
      baseTempC: res.baseTempC,
      massKg: res.massKg,
    });
    if (!bestResult || res.thermalResistanceSA_CPerW < bestResult.thermalResistanceSA_CPerW) {
      bestResult = res;
      bestCount = n;
    }
  }

  return {
    optimalFinCount: bestCount,
    optimalResult: bestResult!,
    sweep,
  };
}
