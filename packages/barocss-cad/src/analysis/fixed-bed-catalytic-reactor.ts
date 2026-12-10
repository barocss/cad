/**
 * Fixed-Bed Tubular Catalytic Reactor (PFR/PBR) Kinetics & Diffusion Analyzer.
 *
 * Benchmarks Aspen Plus RPlug / COMSOL Chemical Reaction Engineering / Fogler
 * (Elements of Chemical Reaction Engineering):
 *  - Arrhenius intrinsic catalytic rate constant k(T) = k0 * exp(-Ea / (R * T))
 *  - Spherical / slab Thiele modulus phi and internal pore-diffusion effectiveness eta
 *  - Observable Weisz-Prater criterion C_WP = eta * phi^2 & transport regime diagnosis
 *  - Required catalyst mass W_cat, packed-bed length, adiabatic DeltaT_ad & Ergun DeltaP
 */

export type CatalystPelletGeometry = 'sphere' | 'slab';
export type DiffusionRegime = 'kinetic-limited' | 'transition' | 'pore-diffusion-limited';

export interface CatalyticReactorInput {
  /** Arrhenius pre-exponential factor k0 (m^3 / (kg_cat * s) for 1st-order; generalized for order n). */
  preExponentialK0: number;
  /** Activation energy Ea (kJ/mol). */
  activationEnergyKJPerMol: number;
  /** Reaction temperature T (K). */
  temperatureK: number;
  /** Reaction order n with respect to reactant A (default 1.0, must be > 0). */
  reactionOrder?: number;
  /** Catalyst pellet geometry ('sphere' or 'slab', default 'sphere'). */
  pelletGeometry?: CatalystPelletGeometry;
  /** Pellet radius R_p for sphere, or half-thickness L_p for slab (mm). */
  pelletRadiusMm: number;
  /** Catalyst pellet skeletal/apparent density rho_p (kg/m^3). */
  pelletDensityKgM3: number;
  /** Effective pore diffusivity D_eff (m^2/s). */
  effectiveDiffusivityM2PerS: number;
  /** Inlet molar flow rate of reactant A, F_A0 (mol/s). */
  inletMolarFlowMolPerS: number;
  /** Inlet concentration of reactant A, C_A0 (mol/m^3). */
  inletConcentrationMolM3: number;
  /** Target fractional conversion X in (0, 0.999). */
  targetConversion: number;
  /** Packed-bed void fraction epsilon_bed (default 0.40). */
  bedVoidage?: number;
  /** Reactor tube inner diameter D_tube (m, default 0.1). */
  tubeDiameterM?: number;
  /** Exothermic heat of reaction (-DeltaH_rxn in kJ/mol, positive for exothermic, default 0). */
  heatOfReactionKJPerMol?: number;
  /** Total stream mass flow rate (kg/s, optional for adiabatic DeltaT_ad). */
  totalMassFlowKgPerS?: number;
  /** Fluid mixture specific heat Cp (kJ/(kg*K), default 1.5). */
  fluidCpKJPerKgK?: number;
  /** Fluid density rho_f (kg/m^3, default 1.2) for Ergun pressure drop. */
  fluidDensityKgM3?: number;
  /** Fluid dynamic viscosity mu_f (Pa*s, default 2.0e-5) for Ergun pressure drop. */
  fluidViscosityPaS?: number;
}

export interface CatalyticReactorResult {
  /** Intrinsic Arrhenius rate constant k(T) (m^3/(kg_cat*s) for n=1). */
  intrinsicRateConstant: number;
  /** Thiele modulus phi (sphere: R_p*sqrt(k_v/D_eff); slab: L_p*sqrt(k_v/D_eff)). */
  thieleModulus: number;
  /** Internal effectiveness factor eta in (0, 1]. */
  effectivenessFactor: number;
  /** Observable Weisz-Prater criterion C_WP = eta * phi^2. */
  weiszPraterNumber: number;
  /** Identified mass-transfer / kinetic control regime. */
  diffusionRegime: DiffusionRegime;
  /** Required catalyst mass W_cat (kg) to reach targetConversion. */
  requiredCatalystMassKg: number;
  /** Packed-bed volume V_bed (m^3). */
  bedVolumeM3: number;
  /** Reactor tube length L_bed (m). */
  bedLengthM: number;
  /** Gas/fluid superficial velocity u_s (m/s). */
  superficialVelocityMPerS: number;
  /** Adiabatic temperature rise DeltaT_ad (K) at target conversion. */
  adiabaticTempRiseK: number;
  /** Ergun packed-bed pressure drop DeltaP (kPa). */
  ergunPressureDropKPa: number;
}

const GAS_CONSTANT_KJ_PER_MOL_K = 8.314462618e-3;

/**
 * Computes exact internal pore-diffusion effectiveness factor eta for a catalyst
 * pellet of given Thiele modulus phi.
 */
export function computeThieleEffectiveness(
  phi: number,
  geometry: CatalystPelletGeometry = 'sphere',
): number {
  if (phi < 0) {
    throw new Error('Thiele modulus phi must be non-negative.');
  }
  if (phi < 1e-4) {
    return geometry === 'sphere' ? 1 - (phi * phi) / 15 : 1 - (phi * phi) / 3;
  }
  if (geometry === 'slab') {
    return Math.tanh(phi) / phi;
  }
  // Exact 1st-order spherical pellet: eta = (3 / phi^2) * (phi * coth(phi) - 1)
  if (phi > 50) {
    return (3 / (phi * phi)) * (phi - 1);
  }
  const cothPhi = 1 / Math.tanh(phi);
  return (3 / (phi * phi)) * (phi * cothPhi - 1);
}

/**
 * Analyzes a fixed-bed tubular catalytic PFR/PBR reactor including Arrhenius
 * kinetics, Thiele pore diffusion, Weisz-Prater diagnostics, catalyst sizing,
 * adiabatic temperature rise, and Ergun pressure drop.
 */
export function analyzeFixedBedCatalyticReactor(
  input: CatalyticReactorInput,
): CatalyticReactorResult {
  const n = input.reactionOrder ?? 1.0;
  const geometry: CatalystPelletGeometry = input.pelletGeometry ?? 'sphere';
  const eps = input.bedVoidage ?? 0.4;
  const tubeDiameterM = input.tubeDiameterM ?? 0.1;
  const heatOfReactionKJPerMol = input.heatOfReactionKJPerMol ?? 0;
  const fluidCpKJPerKgK = input.fluidCpKJPerKgK ?? 1.5;
  const fluidDensityKgM3 = input.fluidDensityKgM3 ?? 1.2;
  const fluidViscosityPaS = input.fluidViscosityPaS ?? 2.0e-5;

  if (
    input.preExponentialK0 <= 0 ||
    input.activationEnergyKJPerMol < 0 ||
    input.temperatureK <= 0 ||
    n <= 0 ||
    input.pelletRadiusMm <= 0 ||
    input.pelletDensityKgM3 <= 0 ||
    input.effectiveDiffusivityM2PerS <= 0 ||
    input.inletMolarFlowMolPerS <= 0 ||
    input.inletConcentrationMolM3 <= 0
  ) {
    throw new Error('All kinetic, pellet, and inlet reactor inputs must be positive.');
  }
  if (input.targetConversion <= 0 || input.targetConversion >= 0.999) {
    throw new Error('targetConversion must be in (0, 0.999).');
  }
  if (eps <= 0.1 || eps >= 0.95 || tubeDiameterM <= 0) {
    throw new Error('bedVoidage must be in (0.1, 0.95) and tubeDiameterM must be positive.');
  }

  const intrinsicRateConstant =
    input.preExponentialK0 *
    Math.exp(-input.activationEnergyKJPerMol / (GAS_CONSTANT_KJ_PER_MOL_K * input.temperatureK));

  const pelletLengthM = input.pelletRadiusMm * 1e-3;
  // Volumetric particle rate constant k_v = k * rho_p * C_A0^(n-1) (1/s)
  const kvSurface =
    intrinsicRateConstant *
    input.pelletDensityKgM3 *
    Math.pow(input.inletConcentrationMolM3, n - 1);

  const thieleModulus =
    pelletLengthM *
    Math.sqrt(((n + 1) / 2) * (kvSurface / input.effectiveDiffusivityM2PerS));

  let effectivenessFactor: number;
  if (Math.abs(n - 1) < 1e-9) {
    effectivenessFactor = computeThieleEffectiveness(thieleModulus, geometry);
  } else {
    // Aris generalized modulus for n-th order kinetics
    const phiAris = geometry === 'sphere' ? thieleModulus / 3 : thieleModulus;
    effectivenessFactor = computeThieleEffectiveness(phiAris, 'slab');
  }

  // Observable Weisz-Prater criterion (for sphere: eta * phi^2; for slab: eta * phi^2)
  const weiszPraterNumber = effectivenessFactor * thieleModulus * thieleModulus;

  const diffusionRegime: DiffusionRegime =
    weiszPraterNumber <= 0.3
      ? 'kinetic-limited'
      : weiszPraterNumber < 3.0
        ? 'transition'
        : 'pore-diffusion-limited';

  // Volumetric flow rate v0 = F_A0 / C_A0 (m^3/s)
  const volumetricFlowM3PerS =
    input.inletMolarFlowMolPerS / input.inletConcentrationMolM3;
  const kEff = effectivenessFactor * intrinsicRateConstant;

  let requiredCatalystMassKg: number;
  if (Math.abs(n - 1) < 1e-9) {
    requiredCatalystMassKg =
      (volumetricFlowM3PerS / kEff) * Math.log(1 / (1 - input.targetConversion));
  } else {
    requiredCatalystMassKg =
      ((volumetricFlowM3PerS * Math.pow(input.inletConcentrationMolM3, 1 - n)) /
        (kEff * (n - 1))) *
      (Math.pow(1 - input.targetConversion, 1 - n) - 1);
  }

  const bulkBedDensity = input.pelletDensityKgM3 * (1 - eps);
  const bedVolumeM3 = requiredCatalystMassKg / bulkBedDensity;
  const tubeAreaM2 = (Math.PI * tubeDiameterM * tubeDiameterM) / 4;
  const bedLengthM = bedVolumeM3 / tubeAreaM2;
  const superficialVelocityMPerS = volumetricFlowM3PerS / tubeAreaM2;

  const totalMassFlow =
    input.totalMassFlowKgPerS ?? volumetricFlowM3PerS * fluidDensityKgM3;
  const adiabaticTempRiseK =
    totalMassFlow > 0 && fluidCpKJPerKgK > 0
      ? (heatOfReactionKJPerMol *
          input.inletMolarFlowMolPerS *
          input.targetConversion) /
        (totalMassFlow * fluidCpKJPerKgK)
      : 0;

  // Ergun packed-bed pressure drop (Pa -> kPa) using particle diameter d_p = 2 * R_p
  const dp = 2 * pelletLengthM;
  const viscousTerm =
    (150 * fluidViscosityPaS * superficialVelocityMPerS * (1 - eps) * (1 - eps)) /
    (dp * dp * eps * eps * eps);
  const inertialTerm =
    (1.75 *
      fluidDensityKgM3 *
      superficialVelocityMPerS *
      superficialVelocityMPerS *
      (1 - eps)) /
    (dp * eps * eps * eps);
  const ergunPressureDropKPa = ((viscousTerm + inertialTerm) * bedLengthM) / 1000;

  return {
    intrinsicRateConstant,
    thieleModulus,
    effectivenessFactor,
    weiszPraterNumber,
    diffusionRegime,
    requiredCatalystMassKg,
    bedVolumeM3,
    bedLengthM,
    superficialVelocityMPerS,
    adiabaticTempRiseK,
    ergunPressureDropKPa,
  };
}
