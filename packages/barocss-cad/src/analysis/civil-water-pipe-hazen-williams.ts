/**
 * Municipal Water Supply Hazen-Williams Series & Parallel Pipe Hydraulics Solver
 *
 * Benchmarks EPANET, Bentley WaterGEMS & AWWA M31 Fire-Flow Distribution:
 * - SI Hazen-Williams friction head loss h_f = 10.67 * L * Q^1.852 / (C^1.852 * D^4.8704)
 * - Series & parallel multi-pipe hydraulic equivalence, flow splitting & equivalent diameter D_eq
 * - Downstream Hydraulic Grade Line (HGL), residual gauge pressure vs AWWA 140 kPa (20 psi) fire-flow floor
 * - Required booster pump head & wire-to-water electrical power when residual pressure is deficient
 */

export type PipeArrangementMode = 'series' | 'parallel';

export interface HazenWilliamsPipeSegment {
  name: string;
  /** Pipe length L (m) */
  lengthM: number;
  /** Internal pipe diameter D (mm) */
  diameterMm: number;
  /** Hazen-Williams roughness coefficient C (e.g. 130 ductile iron, 150 HDPE/PVC) */
  hazenWilliamsC: number;
}

export interface HazenWilliamsNetworkInput {
  /** Pipe segments connected in 'series' or 'parallel' */
  arrangement: PipeArrangementMode;
  pipes: readonly HazenWilliamsPipeSegment[];
  /** Total volumetric water discharge Q (L/s) */
  totalFlowRateLPerS: number;
  /** Upstream reservoir/source Hydraulic Grade Line elevation HGL_up (m) */
  upstreamHglM: number;
  /** Downstream demand node ground elevation z_down (m) */
  downstreamElevationM: number;
  /** Minimum allowable residual gauge pressure at demand node (kPa, default 140 kPa = 20 psi fire-flow) */
  minResidualPressureKpa?: number;
  /** Booster pump overall wire-to-water efficiency if boosting needed (default 0.72) */
  pumpEfficiency?: number;
}

export interface HazenWilliamsPipeBranchResult {
  name: string;
  flowRateLPerS: number;
  velocityMPerS: number;
  headLossM: number;
  hydraulicGradientMPerKm: number;
}

export interface HazenWilliamsNetworkResult {
  arrangement: PipeArrangementMode;
  /** Total head loss across the series or parallel pipe assembly (m) */
  totalHeadLossM: number;
  /** Downstream Hydraulic Grade Line HGL_down (m) & residual gauge pressure (kPa) */
  downstreamHglM: number;
  downstreamResidualPressureKpa: number;
  /** True when downstreamResidualPressureKpa >= minResidualPressureKpa */
  meetsResidualPressure: boolean;
  /** Maximum pipe flow velocity across all segments (m/s) */
  maxVelocityMPerS: number;
  /** Equivalent single-pipe diameter D_eq (mm) at reference C=130 & total/average length */
  equivalentDiameterAtC130Mm: number;
  /** Additional booster pump head (m) & electrical power (kW) required if residual pressure is low */
  requiredBoosterHeadM: number;
  requiredBoosterPowerKw: number;
  /** Per-segment flow, velocity, and head-loss breakdown */
  branches: HazenWilliamsPipeBranchResult[];
}

const WATER_GAMMA_KN_PER_M3 = 9.80665;

/**
 * Computes SI Hazen-Williams friction head loss h_f (m) for a single pipe.
 */
export function computeHazenWilliamsHeadLossM(
  flowRateM3PerS: number,
  lengthM: number,
  diameterM: number,
  cCoeff: number
): number {
  if (flowRateM3PerS < 0 || lengthM <= 0 || diameterM <= 0 || cCoeff <= 0) {
    throw new Error('Flow rate >= 0, positive length, diameter, and Hazen-Williams C are required');
  }
  if (flowRateM3PerS === 0) return 0;
  return (
    (10.67 * lengthM * Math.pow(flowRateM3PerS, 1.852)) /
    (Math.pow(cCoeff, 1.852) * Math.pow(diameterM, 4.8704))
  );
}

/**
 * Analyzes series or parallel municipal water pipe assemblies via Hazen-Williams hydraulics,
 * verifying AWWA residual fire-flow pressure and sizing booster pumping if required.
 */
export function analyzeHazenWilliamsPipeNetwork(
  input: HazenWilliamsNetworkInput
): HazenWilliamsNetworkResult {
  const {
    arrangement,
    pipes,
    totalFlowRateLPerS: qTotalLs,
    upstreamHglM,
    downstreamElevationM,
    minResidualPressureKpa: pMinKpa = 140,
    pumpEfficiency: etaPump = 0.72,
  } = input;

  if (pipes.length === 0 || qTotalLs <= 0 || pMinKpa < 0 || etaPump <= 0 || etaPump > 1) {
    throw new Error('At least 1 pipe, positive flow rate, non-negative min pressure, and valid pump efficiency are required');
  }

  for (const p of pipes) {
    if (p.lengthM <= 0 || p.diameterMm <= 0 || p.hazenWilliamsC <= 0) {
      throw new Error(`Pipe "${p.name}" must have positive length, diameter, and Hazen-Williams C`);
    }
  }

  const qTotalM3s = qTotalLs / 1000;
  let totalHeadLossM = 0;
  let refLengthM = 0;
  const branches: HazenWilliamsPipeBranchResult[] = [];

  if (arrangement === 'series') {
    for (const p of pipes) {
      const dM = p.diameterMm / 1000;
      const hf = computeHazenWilliamsHeadLossM(qTotalM3s, p.lengthM, dM, p.hazenWilliamsC);
      const area = (Math.PI * dM * dM) / 4;
      const v = qTotalM3s / area;
      totalHeadLossM += hf;
      refLengthM += p.lengthM;
      branches.push({
        name: p.name,
        flowRateLPerS: qTotalLs,
        velocityMPerS: v,
        headLossM: hf,
        hydraulicGradientMPerKm: (hf / p.lengthM) * 1000,
      });
    }
  } else {
    // Parallel branches share identical head loss h_f: Q_i = K_i * h_f^(1/1.852)
    // where K_i = C_i * D_i^(4.8704/1.852) / (10.67 * L_i)^(1/1.852)
    const expInv = 1 / 1.852;
    const conductances = pipes.map((p) => {
      const dM = p.diameterMm / 1000;
      return (p.hazenWilliamsC * Math.pow(dM, 4.8704 * expInv)) / Math.pow(10.67 * p.lengthM, expInv);
    });
    const kSum = conductances.reduce((a, b) => a + b, 0);
    totalHeadLossM = Math.pow(qTotalM3s / kSum, 1.852);
    refLengthM = pipes.reduce((a, p) => a + p.lengthM, 0) / pipes.length;

    for (let i = 0; i < pipes.length; i++) {
      const p = pipes[i];
      const dM = p.diameterMm / 1000;
      const qBranchM3s = qTotalM3s * (conductances[i] / kSum);
      const area = (Math.PI * dM * dM) / 4;
      branches.push({
        name: p.name,
        flowRateLPerS: qBranchM3s * 1000,
        velocityMPerS: qBranchM3s / area,
        headLossM: totalHeadLossM,
        hydraulicGradientMPerKm: (totalHeadLossM / p.lengthM) * 1000,
      });
    }
  }

  const maxVelocityMPerS = Math.max(...branches.map((b) => b.velocityMPerS));
  const downstreamHglM = upstreamHglM - totalHeadLossM;
  const downstreamPressureHeadM = downstreamHglM - downstreamElevationM;
  const downstreamResidualPressureKpa = downstreamPressureHeadM * WATER_GAMMA_KN_PER_M3;
  const meetsResidualPressure = downstreamResidualPressureKpa + 1e-9 >= pMinKpa;

  // Equivalent single pipe diameter at C = 130 & refLengthM giving identical totalHeadLossM
  const eqDiamM = Math.pow(
    (10.67 * refLengthM * Math.pow(qTotalM3s, 1.852)) / (Math.pow(130, 1.852) * totalHeadLossM),
    1 / 4.8704
  );
  const equivalentDiameterAtC130Mm = eqDiamM * 1000;

  const minHeadM = pMinKpa / WATER_GAMMA_KN_PER_M3;
  const requiredBoosterHeadM = Math.max(0, minHeadM - downstreamPressureHeadM);
  const requiredBoosterPowerKw =
    (WATER_GAMMA_KN_PER_M3 * qTotalM3s * requiredBoosterHeadM) / etaPump;

  return {
    arrangement,
    totalHeadLossM,
    downstreamHglM,
    downstreamResidualPressureKpa,
    meetsResidualPressure,
    maxVelocityMPerS,
    equivalentDiameterAtC130Mm,
    requiredBoosterHeadM,
    requiredBoosterPowerKw,
    branches,
  };
}
