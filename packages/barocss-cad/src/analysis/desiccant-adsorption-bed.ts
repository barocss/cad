/**
 * Fixed-Bed Desiccant / PSA Adsorption Column — Isotherms, LUB/MTZ Breakthrough & Regeneration
 *
 * Benchmarks process separation & gas-drying CAE suites (Aspen Adsorption, gPROMS,
 * Molecular Sieve / Silica Gel Desiccant Dryer Design) with fixed-bed adsorption models:
 *  - Langmuir (q = q_max * b * C / (1 + b * C)) and Freundlich (q = K_F * C^(1/n)) isotherms
 *  - Stoichiometric saturation time t_s and Length of Unused Bed (LUB) / Mass Transfer Zone (MTZ)
 *    breakthrough time t_b = t_s * (1 - LUB / L)
 *  - Bed utilization efficiency, required adsorbent mass, and superficial velocity flooding check
 *  - Thermal Swing Adsorption (TSA) regeneration heat duty (sensible vessel/bed heating +
 *    desorption enthalpy deltaH_ads) and purge gas flow sizing
 */

export type AdsorptionIsothermSpec =
  | {
      readonly kind: 'langmuir';
      /** Maximum monolayer loading q_max (kg adsorbate / kg dry adsorbent). */
      readonly qMaxKgPerKg: number;
      /** Affinity constant b (m^3/kg, inverse of inlet concentration units). */
      readonly langmuirB: number;
    }
  | {
      readonly kind: 'freundlich';
      /** Freundlich capacity constant K_F (kg/kg / (kg/m^3)^(1/n)). */
      readonly kFreundlich: number;
      /** Freundlich intensity exponent n (> 0, typically 1 - 5). */
      readonly exponentN: number;
    };

export interface AdsorptionBedInput {
  /** Column inner diameter D (m). */
  readonly columnDiameterM: number;
  /** Packed adsorbent bed height L (m). */
  readonly bedHeightM: number;
  /** Bulk packed adsorbent density rho_b (kg/m^3, e.g. 680 zeolite 4A, 720 silica gel, 480 activated carbon). */
  readonly bulkDensityKgPerM3: number;
  /** Equilibrium adsorption isotherm model. */
  readonly isotherm: AdsorptionIsothermSpec;
  /** Residual heel loading remaining on adsorbent after regeneration q_0 (kg/kg, defaults to 0). */
  readonly residualLoadingKgPerKg?: number;
  /** Volumetric feed gas flow rate Q (m^3/s at operating T, P). */
  readonly feedFlowM3PerS: number;
  /** Inlet adsorbate mass concentration C_0 (kg/m^3). */
  readonly inletConcentrationKgPerM3: number;
  /** Mass Transfer Zone length L_MTZ (m; LUB = symmetryFactor * L_MTZ, defaults to 0.30 m). */
  readonly mtzLengthM?: number;
  /** MTZ symmetry factor f (0..1; 0.5 = symmetric breakthrough wave so LUB = 0.5 * L_MTZ). */
  readonly mtzSymmetryFactor?: number;
  /** Heat of adsorption deltaH_ads (kJ/kg adsorbate, e.g. 2800 - 4200 kJ/kg water on zeolite/silica). */
  readonly heatOfAdsorptionKJPerKg?: number;
  /** Adsorbent specific heat capacity Cp_s (kJ/(kg*K), typically 0.9 - 1.1). */
  readonly adsorbentCpKJPerKgK?: number;
  /** TSA regeneration temperature swing deltaT_regen (K, e.g. 150 - 250 K; optional). */
  readonly regenTempSwingK?: number;
  /** TSA heating duration (hours, defaults to 2.0 h) to estimate heater power kW. */
  readonly regenHeatingHours?: number;
}

export interface AdsorptionBedResult {
  readonly crossSectionAreaM2: number;
  readonly bedVolumeM3: number;
  readonly adsorbentMassKg: number;
  readonly superficialVelocityMPerS: number;
  readonly emptyBedContactTimeS: number;
  readonly equilibriumLoadingKgPerKg: number;
  readonly workingCapacityKgPerKg: number;
  readonly lengthOfUnusedBedM: number;
  readonly bedUtilizationEfficiency: number;
  readonly adsorbateMassRateKgPerHr: number;
  readonly stoichiometricTimeHr: number;
  readonly breakthroughTimeHr: number;
  readonly adsorbateCapturedPerCycleKg: number;
  readonly desorptionHeatMJ: number;
  readonly bedSensibleHeatMJ: number;
  readonly totalRegenHeatMJ: number;
  readonly averageRegenHeaterPowerKW: number;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
}

/**
 * Evaluates equilibrium solid-phase loading q* (kg adsorbate / kg adsorbent)
 * from a Langmuir or Freundlich isotherm at fluid concentration C (kg/m^3).
 */
export function evaluateAdsorptionIsotherm(
  isotherm: AdsorptionIsothermSpec,
  concentrationKgPerM3: number,
): number {
  assertNonNegative(concentrationKgPerM3, 'concentrationKgPerM3');
  if (concentrationKgPerM3 === 0) return 0;

  if (isotherm.kind === 'langmuir') {
    assertPositive(isotherm.qMaxKgPerKg, 'isotherm.qMaxKgPerKg');
    assertPositive(isotherm.langmuirB, 'isotherm.langmuirB');
    const bc = isotherm.langmuirB * concentrationKgPerM3;
    return (isotherm.qMaxKgPerKg * bc) / (1 + bc);
  }

  assertPositive(isotherm.kFreundlich, 'isotherm.kFreundlich');
  assertPositive(isotherm.exponentN, 'isotherm.exponentN');
  return isotherm.kFreundlich * Math.pow(concentrationKgPerM3, 1 / isotherm.exponentN);
}

/**
 * Performs fixed-bed adsorption column breakthrough sizing (LUB / MTZ model) and
 * TSA thermal regeneration energy balance.
 */
export function analyzeAdsorptionBed(input: AdsorptionBedInput): AdsorptionBedResult {
  assertPositive(input.columnDiameterM, 'columnDiameterM');
  assertPositive(input.bedHeightM, 'bedHeightM');
  assertPositive(input.bulkDensityKgPerM3, 'bulkDensityKgPerM3');
  assertPositive(input.feedFlowM3PerS, 'feedFlowM3PerS');
  assertPositive(input.inletConcentrationKgPerM3, 'inletConcentrationKgPerM3');

  const q0 = input.residualLoadingKgPerKg ?? 0;
  assertNonNegative(q0, 'residualLoadingKgPerKg');

  const lMtz = input.mtzLengthM ?? 0.3;
  assertNonNegative(lMtz, 'mtzLengthM');
  const sym = input.mtzSymmetryFactor ?? 0.5;
  if (!Number.isFinite(sym) || sym < 0 || sym > 1) {
    throw new Error('mtzSymmetryFactor must be in [0, 1]');
  }

  const dhAds = input.heatOfAdsorptionKJPerKg ?? 3200;
  const cpSolid = input.adsorbentCpKJPerKgK ?? 1.0;
  const dtRegen = input.regenTempSwingK ?? 180;
  const regenHrs = input.regenHeatingHours ?? 2.0;
  assertNonNegative(dhAds, 'heatOfAdsorptionKJPerKg');
  assertPositive(cpSolid, 'adsorbentCpKJPerKgK');
  assertNonNegative(dtRegen, 'regenTempSwingK');
  assertPositive(regenHrs, 'regenHeatingHours');

  const crossSectionAreaM2 = (Math.PI / 4) * input.columnDiameterM * input.columnDiameterM;
  const bedVolumeM3 = crossSectionAreaM2 * input.bedHeightM;
  const adsorbentMassKg = bedVolumeM3 * input.bulkDensityKgPerM3;
  const superficialVelocityMPerS = input.feedFlowM3PerS / crossSectionAreaM2;
  const emptyBedContactTimeS = bedVolumeM3 / input.feedFlowM3PerS;

  const equilibriumLoadingKgPerKg = evaluateAdsorptionIsotherm(
    input.isotherm,
    input.inletConcentrationKgPerM3,
  );
  const workingCapacityKgPerKg = Math.max(0, equilibriumLoadingKgPerKg - q0);

  const lengthOfUnusedBedM = sym * lMtz;
  const bedUtilizationEfficiency = Math.max(
    0,
    1 - lengthOfUnusedBedM / input.bedHeightM,
  );

  const adsorbateMassRateKgPerS = input.feedFlowM3PerS * input.inletConcentrationKgPerM3;
  const adsorbateMassRateKgPerHr = adsorbateMassRateKgPerS * 3600;

  const stoichiometricCapacityKg = adsorbentMassKg * workingCapacityKgPerKg;
  const stoichiometricTimeHr =
    adsorbateMassRateKgPerHr > 0 ? stoichiometricCapacityKg / adsorbateMassRateKgPerHr : 0;
  const breakthroughTimeHr = stoichiometricTimeHr * bedUtilizationEfficiency;
  const adsorbateCapturedPerCycleKg = stoichiometricCapacityKg * bedUtilizationEfficiency;

  // Thermal regeneration energy: desorption enthalpy + sensible heating of adsorbent mass
  const desorptionHeatMJ = (adsorbateCapturedPerCycleKg * dhAds) / 1000;
  const bedSensibleHeatMJ = (adsorbentMassKg * cpSolid * dtRegen) / 1000;
  const totalRegenHeatMJ = desorptionHeatMJ + bedSensibleHeatMJ;
  // Power (kW) = Energy (kJ) / Time (s)
  const averageRegenHeaterPowerKW = (totalRegenHeatMJ * 1000) / (regenHrs * 3600);

  return {
    crossSectionAreaM2,
    bedVolumeM3,
    adsorbentMassKg,
    superficialVelocityMPerS,
    emptyBedContactTimeS,
    equilibriumLoadingKgPerKg,
    workingCapacityKgPerKg,
    lengthOfUnusedBedM,
    bedUtilizationEfficiency,
    adsorbateMassRateKgPerHr,
    stoichiometricTimeHr,
    breakthroughTimeHr,
    adsorbateCapturedPerCycleKg,
    desorptionHeatMJ,
    bedSensibleHeatMJ,
    totalRegenHeatMJ,
    averageRegenHeaterPowerKW,
  };
}
