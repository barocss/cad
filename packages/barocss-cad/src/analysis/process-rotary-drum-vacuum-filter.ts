/**
 * Process Solid-Liquid Separation Rotary Drum Vacuum Filter Sizing Solver
 *
 * Benchmarks Aspen Plus, Larox & McCabe-Smith-Harriott (Cake Filtration):
 * - Ruth constant-pressure cake filtration with filter medium resistance R_m & specific cake resistance alpha
 * - Drum submergence fraction psi, rotation speed N (rpm), cycle filtration time t_f
 * - Specific filtrate flux, formed cake thickness & dischargeability check (>= 5 mm)
 * - Required total drum filter area A and dry solids production rate (kg/h)
 */

export interface RotaryDrumVacuumFilterInput {
  /** Applied vacuum filtration pressure differential Delta_P (Pa, e.g. 60000 Pa = 0.6 bar) */
  vacuumPressureDropPa: number;
  /** Filtrate dynamic viscosity mu (Pa*s, e.g. 0.001 for water at 20 C) */
  filtrateViscosityPaS: number;
  /** Specific cake resistance alpha (m/kg, e.g. 5e10) */
  specificCakeResistanceMPerKg: number;
  /** Filter cloth / medium resistance R_m (1/m, default 2e10) */
  mediumResistancePerM?: number;
  /** Mass of dry cake solids deposited per unit volume of filtrate c (kg/m^3, e.g. 120) */
  solidsPerFiltrateKgPerM3: number;
  /** Fractional drum circumferential submergence psi (0.05 .. 0.65, default 0.35) */
  submergenceFraction?: number;
  /** Drum rotational speed N (rpm, e.g. 0.5 rpm) */
  drumSpeedRpm: number;
  /** Wet/dry cake bulk density on drum rho_cake (kg/m^3, default 1100) */
  cakeDryBulkDensityKgPerM3?: number;
  /** Target continuous filtrate volumetric throughput Q_target (m^3/h, default 20) */
  targetFiltrateRateM3PerHr?: number;
  /** Minimum cake thickness required for reliable doctor-blade discharge (mm, default 5.0) */
  minDischargeCakeThicknessMm?: number;
}

export interface RotaryDrumVacuumFilterResult {
  /** Total drum revolution cycle time t_c (s) & active submerged filtration time t_f (s) */
  cycleTimeS: number;
  filtrationTimeS: number;
  /** Filtrate volume collected per unit area per revolution v_cycle (m^3/m^2) */
  filtratePerAreaPerCycleM3PerM2: number;
  /** Continuous specific filtrate flux q_f (m^3 / (m^2 * h)) */
  specificFiltrateFluxM3PerM2Hr: number;
  /** Continuous specific dry solids filtration yield Y_s (kg / (m^2 * h)) */
  specificDrySolidsYieldKgPerM2Hr: number;
  /** Formed filter cake thickness at end of submergence zone (mm) */
  formedCakeThicknessMm: number;
  /** True when formedCakeThicknessMm >= minDischargeCakeThicknessMm */
  isCakeDischargeable: boolean;
  /** Required total drum filter surface area A_req (m^2) for targetFiltrateRateM3PerHr */
  requiredDrumAreaM2: number;
  /** Total dry cake solids recovered at target filtrate rate (kg/h) */
  totalDrySolidsRateKgPerHr: number;
}

/**
 * Sizes a continuous rotary drum vacuum filter via Ruth constant-pressure filtration theory
 * for filtrate throughput, cake thickness, dry solids yield, and required drum surface area.
 */
export function analyzeRotaryDrumVacuumFilter(
  input: RotaryDrumVacuumFilterInput
): RotaryDrumVacuumFilterResult {
  const {
    vacuumPressureDropPa: dP,
    filtrateViscosityPaS: mu,
    specificCakeResistanceMPerKg: alpha,
    mediumResistancePerM: rm = 2e10,
    solidsPerFiltrateKgPerM3: c,
    submergenceFraction: psi = 0.35,
    drumSpeedRpm: rpm,
    cakeDryBulkDensityKgPerM3: rhoCake = 1100,
    targetFiltrateRateM3PerHr: qTarget = 20,
    minDischargeCakeThicknessMm: minCakeMm = 5.0,
  } = input;

  if (
    dP <= 0 ||
    mu <= 0 ||
    alpha <= 0 ||
    rm < 0 ||
    c <= 0 ||
    psi <= 0 ||
    psi >= 0.85 ||
    rpm <= 0 ||
    rhoCake <= 0 ||
    qTarget <= 0 ||
    minCakeMm < 0
  ) {
    throw new Error('Vacuum pressure, viscosity, cake resistance, solids concentration, submergence, and rpm must be valid');
  }

  const cycleTimeS = 60 / rpm;
  const filtrationTimeS = psi * cycleTimeS;

  // Solve Ruth constant-pressure quadratic: (k_c / 2) * v^2 + k_m * v - t_f = 0
  const kc = (mu * alpha * c) / dP; // s / m^2
  const km = (mu * rm) / dP; // s / m
  const filtratePerAreaPerCycleM3PerM2 = (-km + Math.sqrt(km * km + 2 * kc * filtrationTimeS)) / kc;

  const specificFiltrateFluxM3PerM2S = filtratePerAreaPerCycleM3PerM2 / cycleTimeS;
  const specificFiltrateFluxM3PerM2Hr = specificFiltrateFluxM3PerM2S * 3600;
  const specificDrySolidsYieldKgPerM2Hr = specificFiltrateFluxM3PerM2Hr * c;

  const formedCakeThicknessMm = ((filtratePerAreaPerCycleM3PerM2 * c) / rhoCake) * 1000;
  const isCakeDischargeable = formedCakeThicknessMm + 1e-9 >= minCakeMm;

  const requiredDrumAreaM2 = qTarget / specificFiltrateFluxM3PerM2Hr;
  const totalDrySolidsRateKgPerHr = qTarget * c;

  return {
    cycleTimeS,
    filtrationTimeS,
    filtratePerAreaPerCycleM3PerM2,
    specificFiltrateFluxM3PerM2Hr,
    specificDrySolidsYieldKgPerM2Hr,
    formedCakeThicknessMm,
    isCakeDischargeable,
    requiredDrumAreaM2,
    totalDrySolidsRateKgPerHr,
  };
}
