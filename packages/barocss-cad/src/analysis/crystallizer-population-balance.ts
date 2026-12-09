/**
 * Industrial MSMPR Continuous Crystallizer Population Balance & Yield Solver
 *
 * Benchmarks commercial chemical/pharmaceutical crystallization CAE suites
 * (Aspen Plus Crystallizer, gPROMS FormulatedProducts, Randolph & Larson
 * Theory of Particulate Processes):
 *  - Mixed-Suspension Mixed-Product-Removal (MSMPR) steady-state population
 *    density distribution n(L) = n^0 * exp(-L / (G * tau))
 *  - Nucleation rate B^0 = n^0 * G, crystal growth rate G, and residence time tau
 *  - Exact analytical distribution moments: total crystal number N_T, total area A_T,
 *    magma suspension density M_T = 6 * k_v * rho_c * n^0 * (G * tau)^4
 *  - Number-mean size L_10 = G*tau, Sauter mean L_32 = 3*G*tau, dominant mass-mode
 *    size L_d = 3*G*tau, and mass-weighted mean size L_43 = 4*G*tau
 *  - Cooling crystallization solute mass balance, crystal production rate, and
 *    cooling jacket heat duty (sensible + heat of crystallization)
 */

export interface MsmprCrystallizerInput {
  /** Active crystallizer slurry volume V (m^3) */
  vesselVolumeM3: number;
  /** Feed / product clear-liquor volumetric flow rate Q (m^3/h) */
  volumetricFlowM3PerHr: number;
  /** Linear crystal growth rate G (um/min) */
  crystalGrowthRateUmPerMin: number;
  /** Crystal solid density rho_c (kg/m^3; e.g. 1580 sucrose, 2160 NaCl, 1770 (NH4)2SO4) */
  crystalDensityKgPerM3: number;
  /** Volumetric shape factor k_v (pi/6 = 0.5236 spheres, 1.0 cubes; defaults to 0.5236) */
  volumeShapeFactorKv?: number;
  /** Surface area shape factor k_a (pi = 3.1416 spheres, 6.0 cubes; defaults to pi) */
  areaShapeFactorKa?: number;
  /** Feed solute concentration C_in (kg solute / m^3 clear liquor) */
  feedConcentrationKgPerM3: number;
  /** Outlet equilibrium / operating mother-liquor concentration C_out (kg / m^3; < C_in) */
  outletConcentrationKgPerM3: number;
  /** Feed solution temperature T_in (C) */
  feedTempC: number;
  /** Operating crystallizer temperature T_out (C; <= T_in for cooling crystallizer) */
  operatingTempC: number;
  /** Slurry density rho_slurry for sensible cooling (kg/m^3; defaults to 1200) */
  slurryDensityKgPerM3?: number;
  /** Slurry specific heat c_p (kJ/(kg*K); defaults to 3.4 kJ/(kg*K)) */
  slurryCpKjPerKgK?: number;
  /** Exothermic heat of crystallization DeltaH_cryst (kJ/kg crystals; positive = exothermic; defaults to 120) */
  heatOfCrystallizationKjPerKg?: number;
  /** Optional target sieve cut size L_cut (um) to compute cumulative oversize mass fraction */
  sieveCutSizeUm?: number;
}

export interface MsmprCrystallizerResult {
  residenceTimeMin: number;
  residenceTimeHr: number;
  /** Crystal magma suspension density M_T = C_in - C_out (kg crystals / m^3 liquor) */
  magmaDensityKgPerM3: number;
  /** Crystal production rate P_cryst (kg/h) */
  crystalProductionRateKgPerHr: number;
  /** Fractional solute recovery yield (C_in - C_out) / C_in */
  soluteRecoveryFraction: number;
  /** Zero-size nuclei population density n^0 (# / (m^3 * m)) */
  nucleiPopulationDensityPerM4: number;
  /** Effective nucleation rate B^0 = n^0 * G (# / (m^3 * s)) */
  nucleationRatePerM3S: number;
  /** Total crystal number concentration N_T = n^0 * G * tau (# / m^3) */
  totalCrystalNumberPerM3: number;
  /** Total crystal surface area per unit volume A_T (m^2 / m^3) */
  totalCrystalSurfaceAreaM2PerM3: number;
  /** Number-mean crystal size L_10 = G * tau (um) */
  numberMeanSizeL10Um: number;
  /** Dominant mass-distribution mode size L_d = 3 * G * tau (um) */
  dominantCrystalSizeLdUm: number;
  /** Sauter surface-volume mean size L_32 = 3 * G * tau (um) */
  sauterMeanSizeL32Um: number;
  /** Mass-weighted mean crystal size L_43 = 4 * G * tau (um) */
  massMeanSizeL43Um: number;
  /** Mass fraction of crystals larger than sieveCutSizeUm (0..1) */
  oversizeMassFraction: number;
  sensibleCoolingDutyKw: number;
  crystallizationHeatDutyKw: number;
  totalCoolingDutyKw: number;
}

/**
 * Exact MSMPR cumulative oversize mass fraction W(> L_cut) for exponential CSD:
 *   x = L_cut / (G * tau)
 *   W(> x) = exp(-x) * (1 + x + x^2/2 + x^3/6)
 */
export function computeMsmprOversizeMassFraction(
  cutSizeUm: number,
  characteristicLengthGTauUm: number,
): number {
  if (cutSizeUm <= 0) return 1.0;
  if (characteristicLengthGTauUm <= 0) {
    throw new Error('Characteristic length G*tau must be > 0');
  }
  const x = cutSizeUm / characteristicLengthGTauUm;
  return Math.exp(-x) * (1 + x + (x * x) / 2 + (x * x * x) / 6);
}

/**
 * Evaluates a steady-state industrial MSMPR continuous cooling crystallizer:
 * population balance moments, nucleation rate, dominant crystal size,
 * oversize sieve yield, and cooling jacket thermal duty.
 */
export function analyzeMsmprCrystallizer(
  input: MsmprCrystallizerInput,
): MsmprCrystallizerResult {
  const {
    vesselVolumeM3: V,
    volumetricFlowM3PerHr: Q,
    crystalGrowthRateUmPerMin: gUmMin,
    crystalDensityKgPerM3: rhoC,
    volumeShapeFactorKv: kv = Math.PI / 6,
    areaShapeFactorKa: ka = Math.PI,
    feedConcentrationKgPerM3: cIn,
    outletConcentrationKgPerM3: cOut,
    feedTempC: tIn,
    operatingTempC: tOut,
    slurryDensityKgPerM3: rhoSlurry = 1200,
    slurryCpKjPerKgK: cpSlurry = 3.4,
    heatOfCrystallizationKjPerKg: dhCryst = 120,
    sieveCutSizeUm,
  } = input;

  if (V <= 0 || Q <= 0 || gUmMin <= 0 || rhoC <= 0 || kv <= 0 || ka <= 0) {
    throw new Error('Vessel volume, flow rate, growth rate, density, and shape factors must be > 0');
  }
  if (cIn <= cOut || cOut < 0) {
    throw new Error('Feed concentration C_in must exceed outlet concentration C_out >= 0');
  }

  const tauHr = V / Q;
  const tauMin = tauHr * 60;
  const tauS = tauHr * 3600;

  // Convert G from um/min to m/s
  const gMPerS = (gUmMin * 1e-6) / 60;
  const gTauM = gMPerS * tauS;
  const gTauUm = gUmMin * tauMin;

  // Mass balance
  const magmaMT = cIn - cOut; // kg / m^3
  const prodKgPerHr = Q * magmaMT;
  const prodKgPerS = prodKgPerHr / 3600;
  const recovery = magmaMT / cIn;

  // MSMPR third-moment relation: M_T = 6 * k_v * rho_c * n^0 * (G * tau)^4
  const n0 = magmaMT / (6 * kv * rhoC * Math.pow(gTauM, 4));
  const b0 = n0 * gMPerS; // # / (m^3 * s)
  const nTotal = n0 * gTauM; // # / m^3
  // Second-moment surface area: A_T = 2 * k_a * n^0 * (G * tau)^3
  const aTotal = 2 * ka * n0 * Math.pow(gTauM, 3);

  const l10 = gTauUm;
  const ld = 3 * gTauUm;
  const l32 = 3 * gTauUm;
  const l43 = 4 * gTauUm;

  const cutUm = sieveCutSizeUm ?? ld;
  const oversizeFrac = computeMsmprOversizeMassFraction(cutUm, gTauUm);

  // Cooling jacket heat duty (kW = kJ/s)
  const mSlurryKgPerS = (Q * rhoSlurry) / 3600;
  const qSensibleKw = mSlurryKgPerS * cpSlurry * Math.max(0, tIn - tOut);
  const qCrystKw = prodKgPerS * Math.max(0, dhCryst);
  const qTotalKw = qSensibleKw + qCrystKw;

  return {
    residenceTimeMin: tauMin,
    residenceTimeHr: tauHr,
    magmaDensityKgPerM3: magmaMT,
    crystalProductionRateKgPerHr: prodKgPerHr,
    soluteRecoveryFraction: recovery,
    nucleiPopulationDensityPerM4: n0,
    nucleationRatePerM3S: b0,
    totalCrystalNumberPerM3: nTotal,
    totalCrystalSurfaceAreaM2PerM3: aTotal,
    numberMeanSizeL10Um: l10,
    dominantCrystalSizeLdUm: ld,
    sauterMeanSizeL32Um: l32,
    massMeanSizeL43Um: l43,
    oversizeMassFraction: oversizeFrac,
    sensibleCoolingDutyKw: qSensibleKw,
    crystallizationHeatDutyKw: qCrystKw,
    totalCoolingDutyKw: qTotalKw,
  };
}
