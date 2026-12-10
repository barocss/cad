/**
 * Nuclear Reactor Shutdown Decay Heat & Spent-Fuel Pool Boil-Off Solver (Way-Wigner)
 *
 * Benchmarks RELAP5, SCALE-ORIGEN & Todreas-Kazimi Nuclear Systems:
 * - Way-Wigner (1948) fission-product decay power P_d(t) after SCRAM
 * - Exact closed-form integrated residual decay heat energy (GJ) over any post-shutdown window
 * - Loss-of-cooling adiabatic pool heat-up rate, exact bisection time-to-boil & boil-off makeup rate
 */

export interface NuclearDecayHeatInput {
  /** Pre-shutdown rated steady reactor thermal power P_0 (MW_th, e.g. 3000) */
  ratedThermalPowerMw: number;
  /** Continuous pre-shutdown operating irradiation duration T_0 (days, e.g. 365) */
  operatingDurationDays: number;
  /** Elapsed time after reactor SCRAM t (seconds, >= 10 s for Way-Wigner validity) */
  timeAfterShutdownSeconds: number;
  /** Coolant / spent-fuel pool water inventory mass M_w (kg, default 500000) */
  poolWaterMassKg?: number;
  /** Initial bulk coolant temperature at loss-of-cooling onset T_init (deg C, default 35) */
  initialPoolTempC?: number;
  /** Saturation boiling temperature T_boil (deg C, default 100 at 1 atm) */
  boilingTempC?: number;
}

export interface NuclearDecayHeatResult {
  /** Instantaneous fission-product decay heat power P_d(t) (MW_th) */
  decayPowerMw: number;
  /** Decay power as percentage of rated pre-shutdown thermal power (%) */
  decayPowerPercentOfRated: number;
  /** Cumulative residual decay energy released from 10 s to t (GJ) */
  cumulativeEnergySinceScramGj: number;
  /** Sensible heat energy required to bring pool water from T_init to T_boil (GJ) */
  energyToReachBoilingGj: number;
  /** Instantaneous adiabatic coolant heat-up rate at time t (deg C / hr) */
  instantaneousHeatupRateCPerHr: number;
  /** Exact time-to-boil under total loss of cooling starting at time t (hours) */
  timeToBoilHours: number;
  /** Steady evaporative boil-off makeup water mass rate at time t (kg/s & m^3/hr) */
  boilOffMakeupRateKgPerS: number;
  boilOffMakeupRateM3PerHr: number;
}

const WATER_CP_KJ_PER_KG_K = 4.186;
const WATER_HFG_KJ_PER_KG = 2257;

/**
 * Computes Way-Wigner fission-product decay thermal power P_d(t) (MW_th)
 * at elapsed time t (seconds) after shutdown following operating duration T_0 (seconds).
 */
export function computeWayWignerDecayPowerMw(
  ratedThermalPowerMw: number,
  operatingSeconds: number,
  shutdownSeconds: number
): number {
  if (ratedThermalPowerMw <= 0 || operatingSeconds <= 0 || shutdownSeconds < 1) {
    throw new Error('Rated power, operating duration, and shutdown time (>= 1 s) must be positive');
  }
  return (
    0.066 *
    ratedThermalPowerMw *
    (Math.pow(shutdownSeconds, -0.2) - Math.pow(shutdownSeconds + operatingSeconds, -0.2))
  );
}

/**
 * Computes exact closed-form integrated Way-Wigner decay heat energy (GJ)
 * released over the post-shutdown interval [t1, t2] (seconds).
 */
export function computeWayWignerIntegratedEnergyGj(
  ratedThermalPowerMw: number,
  operatingSeconds: number,
  tStartSeconds: number,
  tEndSeconds: number
): number {
  if (ratedThermalPowerMw <= 0 || operatingSeconds <= 0 || tStartSeconds < 0 || tEndSeconds < tStartSeconds) {
    throw new Error('Power, operating time, and integration interval [tStart, tEnd] must be valid');
  }
  const antideriv = (t: number): number =>
    1.25 * (Math.pow(t, 0.8) - Math.pow(t + operatingSeconds, 0.8));
  const energyMj = 0.066 * ratedThermalPowerMw * (antideriv(tEndSeconds) - antideriv(tStartSeconds));
  return energyMj / 1000;
}

/**
 * Evaluates nuclear reactor decay heat, cumulative residual energy, and spent-fuel
 * pool loss-of-cooling time-to-boil and boil-off makeup water requirements.
 */
export function analyzeNuclearDecayHeat(
  input: NuclearDecayHeatInput
): NuclearDecayHeatResult {
  const {
    ratedThermalPowerMw: p0,
    operatingDurationDays,
    timeAfterShutdownSeconds: t0,
    poolWaterMassKg: mw = 500000,
    initialPoolTempC: tInit = 35,
    boilingTempC: tBoil = 100,
  } = input;

  if (p0 <= 0 || operatingDurationDays <= 0 || t0 < 10 || mw <= 0 || tBoil <= tInit) {
    throw new Error('Power, operating days, shutdown time (>= 10 s), water mass, and T_boil > T_init must be valid');
  }

  const opSec = operatingDurationDays * 86400;
  const decayPowerMw = computeWayWignerDecayPowerMw(p0, opSec, t0);
  const decayPowerPercentOfRated = (decayPowerMw / p0) * 100;
  const cumulativeEnergySinceScramGj = computeWayWignerIntegratedEnergyGj(p0, opSec, 10, t0);

  const energyToReachBoilingGj = (mw * WATER_CP_KJ_PER_KG_K * (tBoil - tInit)) / 1e6;
  const instantaneousHeatupRateCPerHr = ((decayPowerMw * 1000) / (mw * WATER_CP_KJ_PER_KG_K)) * 3600;

  // Bisection for exact time-to-boil dt such that integral(t0 -> t0 + dt) == energyToReachBoilingGj
  let lo = 0;
  let hi = Math.max(60, (energyToReachBoilingGj * 1000) / Math.max(1e-6, decayPowerMw));
  while (
    computeWayWignerIntegratedEnergyGj(p0, opSec, t0, t0 + hi) < energyToReachBoilingGj &&
    hi < 1e10
  ) {
    hi *= 2;
  }
  for (let i = 0; i < 64; i++) {
    const mid = 0.5 * (lo + hi);
    if (computeWayWignerIntegratedEnergyGj(p0, opSec, t0, t0 + mid) < energyToReachBoilingGj) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const timeToBoilHours = (0.5 * (lo + hi)) / 3600;

  const boilOffMakeupRateKgPerS = (decayPowerMw * 1000) / WATER_HFG_KJ_PER_KG;
  const boilOffMakeupRateM3PerHr = (boilOffMakeupRateKgPerS * 3600) / 958.4; // saturated water density at 100 C

  return {
    decayPowerMw,
    decayPowerPercentOfRated,
    cumulativeEnergySinceScramGj,
    energyToReachBoilingGj,
    instantaneousHeatupRateCPerHr,
    timeToBoilHours,
    boilOffMakeupRateKgPerS,
    boilOffMakeupRateM3PerHr,
  };
}
