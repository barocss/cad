/**
 * Polymer Viscoelasticity Williams-Landel-Ferry (WLF) & Standard Linear Solid (Zener) Solver
 *
 * Benchmarks Autodesk Moldflow, Ansys Polyflow & Ferry (Viscoelastic Properties of Polymers):
 * - WLF Time-Temperature Superposition horizontal shift factor a_T
 * - Standard Linear Solid (Zener) time-domain stress relaxation E(t) & creep compliance J(t)
 * - Dynamic Mechanical Analysis (DMA) storage modulus E'(omega), loss modulus E''(omega),
 *   complex modulus |E*|, damping tan(delta), and peak damping frequency
 */

export interface PolymerViscoelasticWlfInput {
  /** Equilibrium rubbery modulus E_inf (MPa, > 0) */
  rubberyModulusMpa: number;
  /** Glassy instantaneous modulus E_0 (MPa, strictly > rubberyModulusMpa) */
  glassyModulusMpa: number;
  /** Relaxation time tau_ref at reference temperature T_ref (s, > 0) */
  referenceRelaxationTimeS: number;
  /** WLF reference temperature T_ref (deg C, typically T_g) */
  referenceTempC: number;
  /** Operating polymer temperature T (deg C, must satisfy T > T_ref - C2) */
  operatingTempC: number;
  /** WLF empirical constants C_1 (default 17.44) and C_2 (K, default 51.6) */
  wlfC1?: number;
  wlfC2K?: number;
  /** Time instant t for stress relaxation E(t) & creep compliance J(t) (s, >= 0) */
  evaluationTimeS: number;
  /** Cyclic DMA excitation frequency f (Hz, > 0) */
  dmaFrequencyHz: number;
}

export interface PolymerViscoelasticWlfResult {
  /** WLF horizontal time-temperature shift factor a_T (dimensionless) and log10(a_T) */
  log10ShiftFactor: number;
  wlfShiftFactorAt: number;
  /** Temperature-shifted relaxation time tau(T) = a_T * tau_ref (s) & retardation time tau_eps (s) */
  shiftedRelaxationTimeS: number;
  shiftedRetardationTimeS: number;
  /** Stress relaxation modulus E(t, T) (MPa) and creep compliance J(t, T) (1/MPa) */
  relaxationModulusMpa: number;
  creepCompliancePerMpa: number;
  /** DMA angular frequency omega (rad/s) */
  angularFrequencyRadPerS: number;
  /** DMA storage modulus E'(omega), loss modulus E''(omega), and complex |E*| (MPa) */
  storageModulusMpa: number;
  lossModulusMpa: number;
  complexModulusMpa: number;
  /** Mechanical damping loss tangent tan(delta) = E'' / E' and phase lag delta (deg) */
  lossTangentTanDelta: number;
  phaseLagDeg: number;
  /** Maximum possible loss tangent tan(delta)_max and its peak DMA frequency f_peak (Hz) */
  peakLossTangent: number;
  peakDampingFrequencyHz: number;
}

/**
 * Computes the WLF time-temperature superposition shift factor a_T = 10^(-C1*(T-Tref)/(C2+(T-Tref))).
 */
export function computeWlfShiftFactor(
  operatingTempC: number,
  referenceTempC: number,
  wlfC1 = 17.44,
  wlfC2K = 51.6
): { log10At: number; aT: number } {
  const dT = operatingTempC - referenceTempC;
  if (wlfC1 <= 0 || wlfC2K <= 0 || wlfC2K + dT <= 0.5) {
    throw new Error('WLF parameters require C1 > 0, C2 > 0, and T > T_ref - C2 + 0.5 K');
  }
  const rawLog10At = (-wlfC1 * dT) / (wlfC2K + dT);
  const log10At = rawLog10At === 0 ? 0 : rawLog10At;
  return { log10At, aT: Math.pow(10, log10At) };
}

/**
 * Evaluates polymer viscoelastic relaxation, creep compliance, and DMA dynamic moduli
 * using WLF time-temperature superposition coupled with the Zener Standard Linear Solid model.
 */
export function analyzePolymerViscoelasticWlf(
  input: PolymerViscoelasticWlfInput
): PolymerViscoelasticWlfResult {
  const {
    rubberyModulusMpa: eInf,
    glassyModulusMpa: e0,
    referenceRelaxationTimeS: tauRef,
    referenceTempC: tRef,
    operatingTempC: tOp,
    wlfC1 = 17.44,
    wlfC2K = 51.6,
    evaluationTimeS: tEval,
    dmaFrequencyHz: fHz,
  } = input;

  if (eInf <= 0 || e0 <= eInf || tauRef <= 0 || tEval < 0 || fHz <= 0) {
    throw new Error('Moduli (E_0 > E_inf > 0), relaxation time, time >= 0, and frequency > 0 must be valid');
  }

  const { log10At, aT } = computeWlfShiftFactor(tOp, tRef, wlfC1, wlfC2K);
  const e1 = e0 - eInf;
  const shiftedRelaxationTimeS = tauRef * aT;
  const shiftedRetardationTimeS = shiftedRelaxationTimeS * (e0 / eInf);

  // Time-domain relaxation modulus E(t) & exact Zener creep compliance J(t)
  const relaxationModulusMpa = eInf + e1 * Math.exp(-tEval / shiftedRelaxationTimeS);
  const creepCompliancePerMpa =
    1 / eInf - (1 / eInf - 1 / e0) * Math.exp(-tEval / shiftedRetardationTimeS);

  // Frequency-domain DMA properties at omega = 2 * pi * f
  const omega = 2 * Math.PI * fHz;
  const wt = omega * shiftedRelaxationTimeS;
  const denom = 1 + wt * wt;

  const storageModulusMpa = eInf + (e1 * wt * wt) / denom;
  const lossModulusMpa = (e1 * wt) / denom;
  const complexModulusMpa = Math.hypot(storageModulusMpa, lossModulusMpa);
  const lossTangentTanDelta = lossModulusMpa / storageModulusMpa;
  const phaseLagDeg = (Math.atan(lossTangentTanDelta) * 180) / Math.PI;

  // Analytical peak damping frequency for Zener solid
  const omegaPeak = Math.sqrt(eInf / e0) / shiftedRelaxationTimeS;
  const peakDampingFrequencyHz = omegaPeak / (2 * Math.PI);
  const peakLossTangent = e1 / (2 * Math.sqrt(eInf * e0));

  return {
    log10ShiftFactor: log10At,
    wlfShiftFactorAt: aT,
    shiftedRelaxationTimeS,
    shiftedRetardationTimeS,
    relaxationModulusMpa,
    creepCompliancePerMpa,
    angularFrequencyRadPerS: omega,
    storageModulusMpa,
    lossModulusMpa,
    complexModulusMpa,
    lossTangentTanDelta,
    phaseLagDeg,
    peakLossTangent,
    peakDampingFrequencyHz,
  };
}
