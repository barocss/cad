/**
 * Steam Methane Reforming (SMR) + Water-Gas Shift (WGS) Coupled Equilibrium Solver
 *
 * Benchmarks Aspen HYSYS, Linde Engineering & Xu-Froment SMR Thermodynamics:
 * - Reaction 1 (SMR): CH4 + H2O <-> CO + 3 H2  (Delta_H_298 = +206.1 kJ/mol)
 * - Reaction 2 (WGS): CO + H2O <-> CO2 + H2   (Delta_H_298 = -41.1 kJ/mol)
 * - Exact closed-form WGS quadratic inner solve + monotonic bisection for CH4 conversion
 * - Dry/wet syngas composition, H2/CO molar ratio, Boudouard carbon-activity coking check,
 *   and endothermic reformer heat duty
 */

export interface SteamMethaneReformingInput {
  /** Reformer outlet equilibrium temperature T (K, e.g. 1073 K = 800 C) */
  temperatureK: number;
  /** Reformer operating total pressure P (bar abs, e.g. 25 bar) */
  pressureBar: number;
  /** Molar steam-to-carbon feed ratio S/C = n_H2O,in / n_CH4,in (typically 2.5 .. 4.0) */
  steamToCarbonRatio: number;
  /** Methane molar feed rate F_CH4 (mol/s, default 1.0) */
  methaneFeedRateMolPerS?: number;
  /** Optional inert (N2) molar ratio per mol CH4 feed (default 0) */
  inertToCarbonRatio?: number;
}

export interface SteamMethaneReformingResult {
  /** Equilibrium constants Kp1 (bar^2) for SMR and Kp2 (dimensionless) for WGS */
  kpSmrBar2: number;
  kpWgs: number;
  /** Equilibrium fractional CH4 conversion X_CH4 (0..1) */
  methaneConversion: number;
  /** Molar WGS extent y_WGS (mol CO2 formed per mol CH4 feed) */
  wgsExtentPerMolCh4: number;
  /** Wet outlet molar flow rates (mol/s) */
  outletFlowMolPerS: {
    ch4: number;
    h2o: number;
    co: number;
    co2: number;
    h2: number;
    inert: number;
    total: number;
  };
  /** Dry syngas mole fractions (water-free basis) */
  dryMoleFractions: {
    ch4: number;
    co: number;
    co2: number;
    h2: number;
    inert: number;
  };
  /** Syngas H2 / CO molar ratio */
  h2ToCoRatio: number;
  /** Hydrogen yield (mol H2 produced per mol CH4 fed) */
  h2YieldPerMolCh4: number;
  /** Boudouard carbon activity a_C = Kp_boud * p_CO^2 / p_CO2 (< 1 avoids solid carbon coking) */
  boudouardCarbonActivity: number;
  /** True when a_C < 1 and S/C >= 2.0 (safe from Boudouard carbon deposition) */
  isCokingSafe: boolean;
  /** Net standard reaction enthalpy duty Q_rxn (kW, positive = endothermic heat input required) */
  netEndothermicDutyKw: number;
}

const DELTA_H_SMR_KJ_PER_MOL = 206.1;
const DELTA_H_WGS_KJ_PER_MOL = -41.1;

/**
 * Computes equilibrium constants Kp1 (bar^2) for SMR, Kp2 for WGS,
 * and Kp_boud (bar^-1) for Boudouard 2 CO <-> CO2 + C(s) at temperature T (K).
 */
export function computeSmrEquilibriumConstants(temperatureK: number): {
  kpSmrBar2: number;
  kpWgs: number;
  kpBoudouardPerBar: number;
} {
  if (temperatureK <= 300 || temperatureK > 2500) {
    throw new Error('Reformer temperature must be between 300 K and 2500 K');
  }
  const kpSmrBar2 = Math.exp(30.114 - 26830 / temperatureK);
  const kpWgs = Math.exp(-4.3536 + 4400 / temperatureK);
  const kpBoudouardPerBar = Math.exp(-21.0 + 20700 / temperatureK);
  return { kpSmrBar2, kpWgs, kpBoudouardPerBar };
}

function solveWgsExtent(x: number, steamRatio: number, kpWgs: number): number {
  const bPos = kpWgs * steamRatio + 3 * x;
  const ac4 = 4 * (kpWgs - 1) * kpWgs * x * (steamRatio - x);
  const disc = Math.max(0, bPos * bPos - ac4);
  return (2 * kpWgs * x * (steamRatio - x)) / (bPos + Math.sqrt(disc));
}

/**
 * Solves coupled Steam Methane Reforming (SMR) and Water-Gas Shift (WGS) chemical equilibrium,
 * syngas composition, Boudouard carbon-deposition risk, and reformer heat duty.
 */
export function analyzeSteamMethaneReforming(
  input: SteamMethaneReformingInput
): SteamMethaneReformingResult {
  const {
    temperatureK: T,
    pressureBar: P,
    steamToCarbonRatio: S,
    methaneFeedRateMolPerS: fCh4 = 1.0,
    inertToCarbonRatio: nInert = 0,
  } = input;

  if (P <= 0 || S <= 0 || fCh4 <= 0 || nInert < 0) {
    throw new Error('Pressure, steam-to-carbon ratio, and feed rate must be positive');
  }

  const { kpSmrBar2, kpWgs, kpBoudouardPerBar } = computeSmrEquilibriumConstants(T);
  const lnKp1 = Math.log(kpSmrBar2);

  // Maximum stoichiometric CH4 conversion is min(1, S)
  const xMax = Math.min(1, S);
  let lo = 1e-9 * xMax;
  let hi = (1 - 1e-9) * xMax;

  const evalLnResidual = (x: number): number => {
    const y = solveWgsExtent(x, S, kpWgs);
    const nCh4 = Math.max(1e-15, 1 - x);
    const nH2o = Math.max(1e-15, S - x - y);
    const nCo = Math.max(1e-15, x - y);
    const nH2 = Math.max(1e-15, 3 * x + y);
    const nTot = 1 + S + nInert + 2 * x;
    const q1 = (nCo * Math.pow(nH2, 3) * P * P) / (nCh4 * nH2o * nTot * nTot);
    return Math.log(q1) - lnKp1;
  };

  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (evalLnResidual(mid) < 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const x = 0.5 * (lo + hi);
  const y = solveWgsExtent(x, S, kpWgs);

  const nCh4Out = 1 - x;
  const nH2oOut = S - x - y;
  const nCoOut = x - y;
  const nCo2Out = y;
  const nH2Out = 3 * x + y;
  const nTotOut = 1 + S + nInert + 2 * x;
  const nDryOut = nCh4Out + nCoOut + nCo2Out + nH2Out + nInert;

  const pCoBar = (nCoOut / nTotOut) * P;
  const pCo2Bar = Math.max(1e-12, (nCo2Out / nTotOut) * P);
  const boudouardCarbonActivity = (kpBoudouardPerBar * pCoBar * pCoBar) / pCo2Bar;
  const isCokingSafe = boudouardCarbonActivity < 1.0 && S >= 2.0;

  const netEndothermicDutyKw = fCh4 * (x * DELTA_H_SMR_KJ_PER_MOL + y * DELTA_H_WGS_KJ_PER_MOL);

  return {
    kpSmrBar2,
    kpWgs,
    methaneConversion: x,
    wgsExtentPerMolCh4: y,
    outletFlowMolPerS: {
      ch4: fCh4 * nCh4Out,
      h2o: fCh4 * nH2oOut,
      co: fCh4 * nCoOut,
      co2: fCh4 * nCo2Out,
      h2: fCh4 * nH2Out,
      inert: fCh4 * nInert,
      total: fCh4 * nTotOut,
    },
    dryMoleFractions: {
      ch4: nCh4Out / nDryOut,
      co: nCoOut / nDryOut,
      co2: nCo2Out / nDryOut,
      h2: nH2Out / nDryOut,
      inert: nInert / nDryOut,
    },
    h2ToCoRatio: nH2Out / Math.max(1e-12, nCoOut),
    h2YieldPerMolCh4: nH2Out,
    boudouardCarbonActivity,
    isCokingSafe,
    netEndothermicDutyKw,
  };
}
