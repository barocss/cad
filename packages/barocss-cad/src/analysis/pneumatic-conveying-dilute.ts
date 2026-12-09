/**
 * Dilute-Phase Pneumatic Conveying Pipeline Sizing — Saltation Velocity & Pressure Drop
 *
 * Benchmarks bulk-solids pneumatic conveying CAE tools (Coperion, Pneumatic Conveying
 * Consultants, Aspen Plus Solids) with classical Rizk & Mills dilute-phase formulations:
 *  - Solids loading ratio mu_s = m_dot_s / m_dot_g
 *  - Rizk (1973) saltation velocity v_salt check to prevent horizontal pipe settling/plugging
 *  - Particle slip velocity ratio v_p / v_g and gas + solids pressure drop breakdown:
 *    acceleration loss, horizontal gas & solids friction, vertical elevation head,
 *    and 90-degree bend re-acceleration losses
 *  - Polytropic / isentropic Roots rotary-lobe blower shaft power sizing
 */

export interface PneumaticConveyingInput {
  /** Pipe inner diameter D (mm). */
  readonly pipeInnerDiameterMM: number;
  /** Total horizontal pipe run length L_h (m). */
  readonly horizontalLengthM: number;
  /** Total vertical lift height L_v (m, >= 0). */
  readonly verticalLiftM: number;
  /** Number of 90-degree long-radius elbows/bends. */
  readonly bendCount90Deg: number;
  /** Target solid mass conveying rate m_dot_s (kg/s). */
  readonly solidsMassRateKgPerS: number;
  /** Conveying gas mass flow rate m_dot_g (kg/s). */
  readonly gasMassRateKgPerS: number;
  /** Solid particle true density rho_p (kg/m^3). */
  readonly particleDensityKgPerM3: number;
  /** Mean particle diameter d_p (mm, e.g. 0.05 - 5.0 mm). */
  readonly particleDiameterMM: number;
  /** Conveying gas density at mean line conditions rho_g (kg/m^3, defaults to 1.25 kg/m^3 air). */
  readonly gasDensityKgPerM3?: number;
  /** Gas dynamic viscosity mu_g (Pa*s, defaults to 1.81e-5 Pa*s). */
  readonly gasViscosityPaS?: number;
  /** Solids-to-wall sliding friction factor lambda_s (defaults to 0.005 for dilute phase). */
  readonly solidsFrictionFactor?: number;
  /** Bend loss factor B_bend per 90-deg bend (defaults to 0.50 for long-radius R/D >= 6). */
  readonly bendLossFactor?: number;
  /** Gas specific heat ratio gamma for blower power (defaults to 1.4 for air). */
  readonly gasGamma?: number;
  /** Blower inlet absolute pressure P_1 (Pa, defaults to 101325 Pa). */
  readonly inletPressurePa?: number;
  /** Blower isentropic efficiency (defaults to 0.65 for Roots lobe blower). */
  readonly blowerEfficiency?: number;
  /** Gravity acceleration g (m/s^2, defaults to 9.80665). */
  readonly gravityMPerS2?: number;
}

export interface PneumaticConveyingResult {
  readonly pipeAreaM2: number;
  readonly gasVelocityMPerS: number;
  readonly particleVelocityMPerS: number;
  readonly solidsLoadingRatio: number;
  readonly saltationVelocityMPerS: number;
  readonly velocityMarginOverSaltation: number;
  readonly safeDilutePhaseFlow: boolean;
  readonly gasReynoldsNumber: number;
  readonly gasFrictionFactorDarcy: number;
  readonly accelerationLossKPa: number;
  readonly gasFrictionLossKPa: number;
  readonly solidsFrictionLossKPa: number;
  readonly verticalElevationLossKPa: number;
  readonly bendLossKPa: number;
  readonly totalPressureDropKPa: number;
  readonly requiredBlowerPowerKW: number;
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
 * Rizk (1973) saltation velocity v_salt (m/s) for horizontal dilute-phase pneumatic conveying:
 * mu_s = (1 / 10^delta) * (v_salt / sqrt(g * D))^chi
 * where delta = 1.44 * d_p(mm) + 1.96 and chi = 1.1 * d_p(mm) + 2.5.
 */
export function computeRizkSaltationVelocity(
  pipeDiameterM: number,
  particleDiameterMM: number,
  solidsLoadingRatio: number,
  gravityMPerS2 = 9.80665,
): number {
  assertPositive(pipeDiameterM, 'pipeDiameterM');
  assertPositive(particleDiameterMM, 'particleDiameterMM');
  assertPositive(solidsLoadingRatio, 'solidsLoadingRatio');

  const dpClamped = Math.min(5.0, Math.max(0.05, particleDiameterMM));
  const delta = 1.44 * dpClamped + 1.96;
  const chi = 1.1 * dpClamped + 2.5;
  const froudeSalt = Math.pow(solidsLoadingRatio * Math.pow(10, delta), 1 / chi);
  return froudeSalt * Math.sqrt(gravityMPerS2 * pipeDiameterM);
}

/**
 * Evaluates dilute-phase pneumatic conveying saltation safety, component-by-component
 * pressure drop breakdown, and Roots blower compression power.
 */
export function analyzeDilutePneumaticConveying(
  input: PneumaticConveyingInput,
): PneumaticConveyingResult {
  assertPositive(input.pipeInnerDiameterMM, 'pipeInnerDiameterMM');
  assertNonNegative(input.horizontalLengthM, 'horizontalLengthM');
  assertNonNegative(input.verticalLiftM, 'verticalLiftM');
  if (!Number.isInteger(input.bendCount90Deg) || input.bendCount90Deg < 0) {
    throw new Error('bendCount90Deg must be a non-negative integer');
  }
  assertPositive(input.solidsMassRateKgPerS, 'solidsMassRateKgPerS');
  assertPositive(input.gasMassRateKgPerS, 'gasMassRateKgPerS');
  assertPositive(input.particleDensityKgPerM3, 'particleDensityKgPerM3');
  assertPositive(input.particleDiameterMM, 'particleDiameterMM');

  const rhoG = input.gasDensityKgPerM3 ?? 1.25;
  const muG = input.gasViscosityPaS ?? 1.81e-5;
  const lambdaS = input.solidsFrictionFactor ?? 0.005;
  const bendFactor = input.bendLossFactor ?? 0.5;
  const gamma = input.gasGamma ?? 1.4;
  const p1 = input.inletPressurePa ?? 101325;
  const etaBlower = input.blowerEfficiency ?? 0.65;
  const g = input.gravityMPerS2 ?? 9.80665;

  assertPositive(rhoG, 'gasDensityKgPerM3');
  assertPositive(muG, 'gasViscosityPaS');
  assertNonNegative(lambdaS, 'solidsFrictionFactor');
  assertNonNegative(bendFactor, 'bendLossFactor');
  assertPositive(p1, 'inletPressurePa');
  if (etaBlower <= 0 || etaBlower > 1) throw new Error('blowerEfficiency must be in (0, 1]');

  const D = input.pipeInnerDiameterMM * 1e-3;
  const pipeAreaM2 = (Math.PI / 4) * D * D;
  const qGasM3PerS = input.gasMassRateKgPerS / rhoG;
  const gasVelocityMPerS = qGasM3PerS / pipeAreaM2;

  const solidsLoadingRatio = input.solidsMassRateKgPerS / input.gasMassRateKgPerS;
  const saltationVelocityMPerS = computeRizkSaltationVelocity(
    D,
    input.particleDiameterMM,
    solidsLoadingRatio,
    g,
  );
  const velocityMarginOverSaltation = gasVelocityMPerS / saltationVelocityMPerS;
  // Standard industrial dilute-phase practice requires v_g >= 1.20 * v_salt and SLR <= 15
  const safeDilutePhaseFlow = velocityMarginOverSaltation >= 1.2 && solidsLoadingRatio <= 15;

  // Slip velocity approximation (Hinkle): v_p / v_g = 1 - 0.0638 * d_p(mm)^0.3 * rho_p^0.5 / 10
  // Bounded physically to [0.55, 0.92]
  const slipRatio = Math.min(
    0.92,
    Math.max(
      0.55,
      1 - 0.0045 * Math.pow(input.particleDiameterMM, 0.3) * Math.sqrt(input.particleDensityKgPerM3),
    ),
  );
  const particleVelocityMPerS = gasVelocityMPerS * slipRatio;

  // Gas Darcy friction factor (Blasius / Haaland smooth steel pipe epsilon = 0.045 mm)
  const re = (rhoG * gasVelocityMPerS * D) / muG;
  const relRough = 0.000045 / D;
  const invSqrtF = -1.8 * Math.log10(Math.pow(relRough / 3.7, 1.11) + 6.9 / Math.max(4000, re));
  const fDarcy = 1 / (invSqrtF * invSqrtF);

  const dynHeadG = 0.5 * rhoG * gasVelocityMPerS * gasVelocityMPerS;
  const totalLenM = input.horizontalLengthM + input.verticalLiftM;

  // 1. Initial gas + solids acceleration loss from rest at feeder
  const dpAccelPa = dynHeadG + (input.solidsMassRateKgPerS * particleVelocityMPerS) / pipeAreaM2;

  // 2. Clean gas pipe wall friction over full length
  const dpGasFricPa = fDarcy * (totalLenM / D) * dynHeadG;

  // 3. Dilute-phase solids-wall friction: lambda_s * mu_s * (L / D) * (0.5 * rho_g * v_g^2)
  const dpSolidsFricPa = lambdaS * solidsLoadingRatio * (totalLenM / D) * dynHeadG;

  // 4. Vertical lift elevation head for suspended gas + solids column
  const solidsBulkDispersedRho = input.solidsMassRateKgPerS / (pipeAreaM2 * particleVelocityMPerS);
  const dpElevPa = (rhoG + solidsBulkDispersedRho) * g * input.verticalLiftM;

  // 5. 90-degree bend pressure drop (gas + solids re-acceleration): N_b * B_bend * (1 + mu_s) * dynHeadG
  const dpBendPa = input.bendCount90Deg * bendFactor * (1 + solidsLoadingRatio) * dynHeadG;

  const totalPressureDropPa = dpAccelPa + dpGasFricPa + dpSolidsFricPa + dpElevPa + dpBendPa;

  // Adiabatic isentropic blower compression power:
  // W = (gamma / (gamma - 1)) * P1 * Q1 * ((P2 / P1)^((gamma - 1)/gamma) - 1) / eta_blower
  const p2 = p1 + totalPressureDropPa;
  const qInletM3PerS = input.gasMassRateKgPerS / 1.2; // standard atmospheric intake density ~1.2 kg/m^3
  const expTerm = (gamma - 1) / gamma;
  const blowerPowerW =
    ((gamma / (gamma - 1)) * p1 * qInletM3PerS * (Math.pow(p2 / p1, expTerm) - 1)) / etaBlower;

  return {
    pipeAreaM2,
    gasVelocityMPerS,
    particleVelocityMPerS,
    solidsLoadingRatio,
    saltationVelocityMPerS,
    velocityMarginOverSaltation,
    safeDilutePhaseFlow,
    gasReynoldsNumber: re,
    gasFrictionFactorDarcy: fDarcy,
    accelerationLossKPa: dpAccelPa / 1000,
    gasFrictionLossKPa: dpGasFricPa / 1000,
    solidsFrictionLossKPa: dpSolidsFricPa / 1000,
    verticalElevationLossKPa: dpElevPa / 1000,
    bendLossKPa: dpBendPa / 1000,
    totalPressureDropKPa: totalPressureDropPa / 1000,
    requiredBlowerPowerKW: blowerPowerW / 1000,
  };
}
