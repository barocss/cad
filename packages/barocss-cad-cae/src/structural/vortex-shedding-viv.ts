// Vortex-Induced Vibration (VIV) & Strouhal Vortex-Shedding Analyzer (ASME PTC 19.3 TW / Blevins / Eurocode EN 1991-1-4)

export type VivLockInStatus = 'safe' | 'inline-lockin-risk' | 'crossflow-lockin-risk';

export interface VortexSheddingVivInput {
  /** Cylinder outer diameter D in meters. */
  readonly diameterM: number;
  /** Exposed span length L in flow in meters. */
  readonly exposedLengthM: number;
  /** Fundamental structural natural frequency f_n in Hz. */
  readonly naturalFrequencyHz: number;
  /** Structural mass per unit length m_s in kg/m (dry mass excluding fluid added mass). */
  readonly structuralMassPerLengthKgM: number;
  /** Structural damping ratio zeta (default 0.005 steel structure; ~0.002 machined thermowell). */
  readonly dampingRatio?: number;
  /** Free-stream fluid velocity U in m/s. */
  readonly flowVelocityMs: number;
  /** Fluid density rho in kg/m^3 (default 1.225 kg/m^3 air, 998.2 water). */
  readonly fluidDensityKgM3: number;
  /** Fluid dynamic viscosity mu in Pa*s (default 1.81e-5 Pa*s air). */
  readonly dynamicViscosityPaS?: number;
  /** Strouhal number St (default 0.20 subcritical circular cylinder). */
  readonly strouhalNumber?: number;
  /** Steady drag coefficient C_D (default 1.2 subcritical circular cylinder). */
  readonly dragCoeff?: number;
  /** Added-mass coefficient C_a for displaced fluid (default 1.0 circular cylinder). */
  readonly addedMassCoeff?: number;
}

export interface VortexSheddingVivResult {
  readonly reynoldsNumber: number;
  readonly sheddingFrequencyHz: number;
  readonly frequencyRatioFsOverFn: number;
  readonly reducedVelocityUr: number;
  readonly effectiveMassPerLengthKgM: number;
  readonly scrutonNumber: number;
  readonly steadyDragForcePerLengthNM: number;
  readonly totalSteadyDragForceN: number;
  readonly resonantCrossFlowAmplitudeOverD: number;
  readonly resonantCrossFlowAmplitudeMm: number;
  readonly lockInStatus: VivLockInStatus;
  readonly asmeFrequencySafe: boolean;
}

// In the 4*pi Scruton convention Sc = 4*pi*m_eff*zeta / (rho * D^2) = 2*pi * N_s:
//  - In-line VIV suppression requires Sc >= 10.0 (King 1977 / EN 1991-1-4, corresponding to N_s >= 1.6)
//  - Upper-branch cross-flow synchronization (4 <= U_r <= 10) persists when Sc < 16.0 (N_s < 2.55)
const INLINE_SCRUTON_SUPPRESSION = 10.0;
const CROSSFLOW_UPPER_BRANCH_SCRUTON_SUPPRESSION = 16.0;

/**
 * Evaluates vortex-induced vibration (VIV) of a circular cylinder (thermowell, mast, riser, pipe)
 * in cross-flow per Blevins & ASME PTC 19.3 TW: Strouhal shedding frequency, reduced velocity,
 * Scruton mass-damping stability parameter, Griffin resonant amplitude, and lock-in safety.
 */
export function analyzeVortexSheddingViv(
  input: VortexSheddingVivInput,
): VortexSheddingVivResult {
  const D = input.diameterM;
  const L = input.exposedLengthM;
  const fn = input.naturalFrequencyHz;
  const U = input.flowVelocityMs;
  const rho = input.fluidDensityKgM3;
  const ms = input.structuralMassPerLengthKgM;

  if (
    !Number.isFinite(D) || D <= 0
    || !Number.isFinite(L) || L <= 0
    || !Number.isFinite(fn) || fn <= 0
    || !Number.isFinite(U) || U <= 0
    || !Number.isFinite(rho) || rho <= 0
    || !Number.isFinite(ms) || ms <= 0
  ) {
    throw new RangeError('Diameter, length, naturalFrequencyHz, flowVelocityMs, fluidDensityKgM3, and mass must be positive finite numbers.');
  }

  const zeta = input.dampingRatio ?? 0.005;
  const mu = input.dynamicViscosityPaS ?? 1.81e-5;
  const st = input.strouhalNumber ?? 0.2;
  const cd = input.dragCoeff ?? 1.2;
  const ca = input.addedMassCoeff ?? 1.0;

  if (
    !Number.isFinite(zeta) || zeta <= 0
    || !Number.isFinite(mu) || mu <= 0
    || !Number.isFinite(st) || st <= 0
  ) {
    throw new RangeError('dampingRatio, dynamicViscosityPaS, and strouhalNumber must be positive finite numbers.');
  }
  if (!Number.isFinite(cd) || cd < 0 || !Number.isFinite(ca) || ca < 0) {
    throw new RangeError('dragCoeff and addedMassCoeff must be finite non-negative numbers.');
  }

  const reynoldsNumber = (rho * U * D) / mu;
  const sheddingFrequencyHz = (st * U) / D;
  const frequencyRatioFsOverFn = sheddingFrequencyHz / fn;
  const reducedVelocityUr = U / (fn * D);

  const addedMassPerLength = ca * rho * (Math.PI * D * D) / 4;
  const effectiveMassPerLengthKgM = input.structuralMassPerLengthKgM + addedMassPerLength;

  // Scruton number Sc = 4*pi*m_eff*zeta / (rho * D^2)
  const scrutonNumber = (4 * Math.PI * effectiveMassPerLengthKgM * zeta) / (rho * D * D);

  const steadyDragForcePerLengthNM = 0.5 * rho * U * U * D * cd;
  const totalSteadyDragForceN = steadyDragForcePerLengthNM * L;

  // Blevins / Griffin cross-flow lock-in peak amplitude ratio A_y / D
  const sg = 2 * Math.PI * st * st * scrutonNumber;
  const resonantCrossFlowAmplitudeOverD = 1.29 / Math.pow(1 + 0.43 * sg, 3.35);
  const resonantCrossFlowAmplitudeMm = resonantCrossFlowAmplitudeOverD * D * 1000;

  let lockInStatus: VivLockInStatus = 'safe';
  if (
    frequencyRatioFsOverFn >= 0.8 ||
    (reducedVelocityUr >= 4.0 &&
      reducedVelocityUr <= 10.0 &&
      scrutonNumber < CROSSFLOW_UPPER_BRANCH_SCRUTON_SUPPRESSION)
  ) {
    // Operating in or above fundamental cross-flow resonance (f_s/f_n >= 0.8) either locks in directly
    // or requires traversing the full cross-flow resonance band during flow ramp-up (ASME PTC 19.3 TW Section 6-4).
    lockInStatus = 'crossflow-lockin-risk';
  } else if (
    frequencyRatioFsOverFn >= 0.4 &&
    frequencyRatioFsOverFn < 0.8 &&
    scrutonNumber < INLINE_SCRUTON_SUPPRESSION
  ) {
    lockInStatus = 'inline-lockin-risk';
  }

  // ASME PTC 19.3 TW frequency criterion: stay below fundamental cross-flow resonance (f_s/f_n < 0.8)
  // and below in-line resonance (f_s/f_n < 0.4) unless Scruton damping suppresses in-line lock-in.
  const asmeFrequencySafe =
    lockInStatus === 'safe' &&
    frequencyRatioFsOverFn < 0.8 &&
    (frequencyRatioFsOverFn < 0.4 || scrutonNumber >= INLINE_SCRUTON_SUPPRESSION);

  return {
    reynoldsNumber,
    sheddingFrequencyHz,
    frequencyRatioFsOverFn,
    reducedVelocityUr,
    effectiveMassPerLengthKgM,
    scrutonNumber,
    steadyDragForcePerLengthNM,
    totalSteadyDragForceN,
    resonantCrossFlowAmplitudeOverD,
    resonantCrossFlowAmplitudeMm,
    lockInStatus,
    asmeFrequencySafe,
  };
}
