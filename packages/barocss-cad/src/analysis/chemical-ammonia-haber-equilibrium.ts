/**
 * Haber-Bosch High-Pressure Ammonia Synthesis Equilibrium Solver (Gillespie-Beattie)
 *
 * Benchmarks Aspen Plus RGibbs & Nielsen Ammonia Catalysis and Manufacture:
 * - Gillespie-Beattie (1930) equilibrium constant K_a(T) for 0.5 N2 + 1.5 H2 <=> NH3
 * - High-pressure real-gas fugacity ratio K_phi(T, P) & pressure-corrected K_p
 * - Exact bisection solver for equilibrium conversion, outlet mole fractions & NH3 yield
 * - Catalytic bed approach to equilibrium & exothermic adiabatic temperature rise
 */

export interface HaberAmmoniaEquilibriumInput {
  /** Converter operating temperature T (deg C, typically 300..580 C) */
  temperatureC: number;
  /** Synthesis loop operating total pressure P (bar, typically 80..350 bar) */
  pressureBar: number;
  /** Feed molar H2 / N2 ratio (default 3.0 stoichiometric) */
  feedH2ToN2Ratio?: number;
  /** Inlet inert gas (Ar + CH4) mole fraction y_I (default 0.0) */
  inletInertsMoleFraction?: number;
  /** Inlet recycled uncondensed NH3 mole fraction y_NH3,0 (default 0.0) */
  inletAmmoniaMoleFraction?: number;
  /** Converter kinetic approach fraction toward thermodynamic equilibrium (0 < eff <= 1, default 0.85) */
  equilibriumApproachFraction?: number;
}

export interface HaberAmmoniaEquilibriumResult {
  /** Absolute operating temperature T (K) & pressure (atm) */
  temperatureK: number;
  pressureAtm: number;
  /** Gillespie-Beattie ideal-gas activity equilibrium constant K_a (1/atm) */
  equilibriumConstantKa: number;
  /** Real-gas high-pressure fugacity coefficient ratio K_phi */
  fugacityRatioKphi: number;
  /** Pressure-corrected equilibrium constant K_p = K_a / K_phi (1/atm) */
  effectiveKp: number;
  /** Equilibrium fractional conversion of limiting reactant (N2 when H2/N2 >= 3) */
  equilibriumLimitingConversion: number;
  /** Equilibrium outlet gas mole fractions (N2, H2, NH3, Inerts) */
  equilibriumOutletMoleFractions: {
    n2: number;
    h2: number;
    nh3: number;
    inerts: number;
  };
  /** Actual converter outlet ammonia mole fraction at specified approach efficiency */
  actualOutletNh3MoleFraction: number;
  /** Net ammonia formed per mole of total synthesis feed (mol NH3 / mol feed) */
  netAmmoniaFormedPerMolFeed: number;
  /** Exothermic standard enthalpy of formation at T (kJ / mol NH3, negative) */
  reactionEnthalpyKjPerMolNh3: number;
  /** Approximate adiabatic converter bed temperature rise Delta_T_ad (K) */
  adiabaticTempRiseK: number;
}

/**
 * Evaluates the Gillespie-Beattie (1930) equilibrium constant K_a(T) and real-gas
 * high-pressure fugacity ratio K_phi(T, P) for 0.5 N2 + 1.5 H2 <=> NH3.
 */
export function computeGillespieBeattieConstants(
  temperatureK: number,
  pressureAtm: number
): { ka: number; kPhi: number; kp: number } {
  if (temperatureK <= 200 || pressureAtm <= 0) {
    throw new Error('Temperature must be > 200 K and pressure must be > 0 atm');
  }
  const log10Ka =
    -2.691122 * Math.log10(temperatureK) -
    5.519265e-5 * temperatureK +
    1.848863e-7 * temperatureK * temperatureK +
    2001.6 / temperatureK +
    2.6899;
  const ka = Math.pow(10, log10Ka);
  const kPhi = Math.exp((-0.91 * pressureAtm) / temperatureK);
  const kp = ka / kPhi;
  return { ka, kPhi, kp };
}

/**
 * Solves Haber-Bosch high-pressure ammonia synthesis equilibrium composition,
 * conversion, and catalytic converter adiabatic temperature rise.
 */
export function analyzeHaberAmmoniaEquilibrium(
  input: HaberAmmoniaEquilibriumInput
): HaberAmmoniaEquilibriumResult {
  const {
    temperatureC,
    pressureBar,
    feedH2ToN2Ratio: rH2N2 = 3.0,
    inletInertsMoleFraction: yI0 = 0,
    inletAmmoniaMoleFraction: yNh30 = 0,
    equilibriumApproachFraction: approach = 0.85,
  } = input;

  if (temperatureC < 100 || temperatureC > 850 || pressureBar <= 0 || rH2N2 <= 0) {
    throw new Error('Temperature (100..850 C), pressure (> 0 bar), and H2/N2 ratio (> 0) must be valid');
  }
  if (yI0 < 0 || yNh30 < 0 || yI0 + yNh30 >= 0.95) {
    throw new Error('Inlet inerts + NH3 mole fractions must be >= 0 and sum to < 0.95');
  }
  if (approach <= 0 || approach > 1) {
    throw new Error('Equilibrium approach fraction must lie in (0, 1]');
  }

  const temperatureK = temperatureC + 273.15;
  const pressureAtm = pressureBar / 1.01325;
  const { ka, kPhi, kp } = computeGillespieBeattieConstants(temperatureK, pressureAtm);
  const kpP = kp * pressureAtm;

  // Basis: 1.0 mol total synthesis gas feed
  const syngasFrac = 1 - yI0 - yNh30;
  const nN20 = syngasFrac / (1 + rH2N2);
  const nH20 = syngasFrac - nN20;
  const xiMax = Math.min(nN20, nH20 / 3);

  const evalReactionQuotient = (xi: number): number => {
    const nN2 = nN20 - xi;
    const nH2 = nH20 - 3 * xi;
    const nNh3 = yNh30 + 2 * xi;
    const nTot = 1 - 2 * xi;
    const yN2 = nN2 / nTot;
    const yH2 = nH2 / nTot;
    const yNh3 = nNh3 / nTot;
    return yNh3 / (Math.sqrt(yN2) * Math.pow(yH2, 1.5));
  };

  // Bisection on extent of N2 conversion xi in [0, xiMax)
  let xiEq = 0;
  if (evalReactionQuotient(0) < kpP) {
    let lo = 0;
    let hi = xiMax * (1 - 1e-12);
    for (let i = 0; i < 80; i++) {
      const mid = 0.5 * (lo + hi);
      if (evalReactionQuotient(mid) < kpP) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    xiEq = 0.5 * (lo + hi);
  }

  const nTotEq = 1 - 2 * xiEq;
  const equilibriumOutletMoleFractions = {
    n2: (nN20 - xiEq) / nTotEq,
    h2: (nH20 - 3 * xiEq) / nTotEq,
    nh3: (yNh30 + 2 * xiEq) / nTotEq,
    inerts: yI0 / nTotEq,
  };
  const equilibriumLimitingConversion = xiMax > 0 ? xiEq / xiMax : 0;

  const xiAct = xiEq * approach;
  const nTotAct = 1 - 2 * xiAct;
  const actualOutletNh3MoleFraction = (yNh30 + 2 * xiAct) / nTotAct;
  const netAmmoniaFormedPerMolFeed = 2 * xiAct;

  // Temperature-dependent reaction enthalpy (Nielsen: ~-46.1 kJ/mol at 298 K, ~-52.5 kJ/mol at 723 K)
  const reactionEnthalpyKjPerMolNh3 = -46.1 - 0.015 * (temperatureK - 298.15);
  // Typical synthesis gas mixture molar heat capacity ~ 32 J/(mol*K) at 450 C
  const cpMixJPerMolK = 32.0;
  const adiabaticTempRiseK =
    (-reactionEnthalpyKjPerMolNh3 * 1000 * netAmmoniaFormedPerMolFeed) / (nTotAct * cpMixJPerMolK);

  return {
    temperatureK,
    pressureAtm,
    equilibriumConstantKa: ka,
    fugacityRatioKphi: kPhi,
    effectiveKp: kp,
    equilibriumLimitingConversion,
    equilibriumOutletMoleFractions,
    actualOutletNh3MoleFraction,
    netAmmoniaFormedPerMolFeed,
    reactionEnthalpyKjPerMolNh3,
    adiabaticTempRiseK,
  };
}
