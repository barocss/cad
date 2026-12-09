/**
 * IEC 61660 DC Microgrid, Substation & Battery Bank Short-Circuit Fault Solver
 *
 * Benchmarks commercial DC electrical protection suites (ETAP DC Short-Circuit,
 * DIgSILENT PowerFactory IEC 61660, SKM Power*Tools DC, IEEE Std 946):
 *  - Stationary lead-acid / Li-ion battery bank short-circuit current i_pB, I_kB
 *  - DC bus smoothing / DC-link capacitor bank discharge peak i_pC & rise time t_pC
 *  - Three-phase rectifier / converter fault contribution i_pD, I_kD
 *  - Total bolted-fault peak current i_p, quasi-steady fault current I_k,
 *    loop L/R time constant tau_1, and let-through thermal energy I^2*t
 *  - DC circuit breaker / fuse interrupting rating compliance check
 */

export interface DcBatteryBranchInput {
  /** Nominal open-circuit DC bus voltage E_B (V; e.g. 125 V, 250 V, 480 V, 750 V) */
  openCircuitVoltageV: number;
  /** Battery bank internal resistance R_B (Ohm; cells + intercell links) */
  internalResistanceOhm: number;
  /** Battery bank internal inductance L_B (mH; defaults to 0.05 mH) */
  internalInductanceMh?: number;
  /** Cable & busbar resistance from battery to fault point R_c (Ohm) */
  cableResistanceOhm: number;
  /** Cable & busbar inductance from battery to fault point L_c (mH) */
  cableInductanceMh: number;
}

export interface DcCapacitorBankInput {
  /** Pre-fault DC bus voltage U_C (V) */
  voltageV: number;
  /** Total DC-link capacitance C (mF / millifarads) */
  capacitanceMf: number;
  /** Equivalent series resistance + feeder resistance R_C (Ohm) */
  seriesResistanceOhm: number;
  /** Circuit loop inductance L_C (mH) */
  loopInductanceMh: number;
}

export interface DcRectifierBranchInput {
  /** AC-side equivalent source voltage / DC no-load voltage U_D (V) */
  dcVoltageV: number;
  /** Converter + feeder equivalent resistance R_D (Ohm) */
  resistanceOhm: number;
  /** Converter + feeder equivalent inductance L_D (mH) */
  inductanceMh: number;
  /** Quasi-steady current-limit clamp factor (e.g. 1.5 * I_rated; optional) */
  currentLimitA?: number;
}

export interface DcShortCircuitInput {
  /** Optional battery bank fault source */
  battery?: DcBatteryBranchInput;
  /** Optional DC-link capacitor bank fault source */
  capacitor?: DcCapacitorBankInput;
  /** Optional rectifier / DC converter fault source */
  rectifier?: DcRectifierBranchInput;
  /** Fault clearing time t_clear for thermal I^2*t let-through (ms; defaults to 20 ms) */
  clearingTimeMs?: number;
  /** Protective DC breaker / fuse rated interrupting current (kA; optional) */
  breakerInterruptingKa?: number;
  /** Protective DC breaker rated max loop time constant L/R (ms; defaults to 15 ms) */
  breakerRatedTimeConstantMs?: number;
}

export interface DcBranchFaultResult {
  source: 'battery' | 'capacitor' | 'rectifier';
  peakCurrentKa: number;
  quasiSteadyCurrentKa: number;
  timeToPeakMs: number;
  decayTimeConstantMs: number;
}

export interface DcShortCircuitResult {
  branches: DcBranchFaultResult[];
  /** Total prospective peak short-circuit current i_p (kA) */
  totalPeakCurrentKa: number;
  /** Total quasi-steady short-circuit current I_k (kA) */
  totalQuasiSteadyCurrentKa: number;
  /** Governing inductive loop L/R time constant tau (ms) */
  governingTimeConstantMs: number;
  /** Estimated thermal let-through energy I^2*t over clearingTimeMs (kA^2*s) */
  letThroughEnergyKa2S: number;
  /** Breaker interrupting duty utilization (0..inf) */
  breakerUtilization: number;
  passesBreakerInterruptingCheck: boolean;
  passesTimeConstantCheck: boolean;
  passesAllChecks: boolean;
}

/**
 * IEC 61660-1 Battery fault contribution:
 *   R_tot = R_B + R_c (for peak, IEC uses 0.9*R_B + R_c; quasi-steady uses R_B + R_c)
 *   I_kB = E_B / (R_B + R_c)
 *   i_pB = E_B / (0.9 * R_B + R_c)  (with IEC 61660 battery transient overshoot factor)
 *   tau_1 = L_tot / R_tot, t_pB = 3 * tau_1 (typically 10–30 ms)
 */
export function computeBatteryDcFault(b: DcBatteryBranchInput): DcBranchFaultResult {
  if (b.openCircuitVoltageV <= 0 || b.internalResistanceOhm <= 0 || b.cableResistanceOhm < 0) {
    throw new Error('Battery voltage and internal resistance must be > 0');
  }
  const lB = (b.internalInductanceMh ?? 0.05) * 1e-3;
  const lC = Math.max(0, b.cableInductanceMh) * 1e-3;
  const lTot = Math.max(1e-7, lB + lC);

  const rPeak = 0.9 * b.internalResistanceOhm + b.cableResistanceOhm;
  const rSteady = b.internalResistanceOhm + b.cableResistanceOhm;
  // IEC 61660 peak current uses 1.05 * E_B for fully charged float state
  const ipA = (1.05 * b.openCircuitVoltageV) / rPeak;
  const ikA = (0.95 * b.openCircuitVoltageV) / rSteady;

  const tauS = lTot / rPeak;
  const tpMs = Math.max(0.5, 3 * tauS * 1000);

  return {
    source: 'battery',
    peakCurrentKa: ipA / 1000,
    quasiSteadyCurrentKa: ikA / 1000,
    timeToPeakMs: tpMs,
    decayTimeConstantMs: (lTot / rSteady) * 1000,
  };
}

/**
 * IEC 61660-1 DC-link capacitor bank RLC discharge peak current:
 *   omega_0 = 1 / sqrt(L*C), delta = R / (2*L)
 *   Underdamped (delta < omega_0):
 *     omega_d = sqrt(omega_0^2 - delta^2)
 *     t_p = atan(omega_d / delta) / omega_d
 *     i_p = (U_C / (omega_d * L)) * exp(-delta * t_p) * sin(omega_d * t_p)
 *   Overdamped (delta >= omega_0):
 *     beta = sqrt(delta^2 - omega_0^2)
 *     t_p = ln((delta + beta)/(delta - beta)) / (2 * beta)
 *   Quasi-steady capacitor current I_kC = 0 A.
 */
export function computeCapacitorDcFault(c: DcCapacitorBankInput): DcBranchFaultResult {
  if (c.voltageV <= 0 || c.capacitanceMf <= 0 || c.seriesResistanceOhm <= 0 || c.loopInductanceMh <= 0) {
    throw new Error('Capacitor voltage, capacitance, resistance, and inductance must be > 0');
  }
  const C = c.capacitanceMf * 1e-3;
  const L = c.loopInductanceMh * 1e-3;
  const R = c.seriesResistanceOhm;

  const delta = R / (2 * L);
  const omega0Sq = 1 / (L * C);
  let tpS: number;
  let ipA: number;

  if (delta * delta < omega0Sq) {
    const omegaD = Math.sqrt(omega0Sq - delta * delta);
    tpS = Math.atan2(omegaD, delta) / omegaD;
    ipA = (c.voltageV / (omegaD * L)) * Math.exp(-delta * tpS) * Math.sin(omegaD * tpS);
  } else if (Math.abs(delta * delta - omega0Sq) < 1e-9) {
    tpS = 1 / delta;
    ipA = (c.voltageV / L) * tpS * Math.exp(-1);
  } else {
    const beta = Math.sqrt(delta * delta - omega0Sq);
    tpS = Math.log((delta + beta) / Math.max(1e-12, delta - beta)) / (2 * beta);
    ipA = (c.voltageV / (beta * L)) * Math.exp(-delta * tpS) * Math.sinh(beta * tpS);
  }

  return {
    source: 'capacitor',
    peakCurrentKa: ipA / 1000,
    quasiSteadyCurrentKa: 0,
    timeToPeakMs: tpS * 1000,
    decayTimeConstantMs: (1 / Math.max(1e-9, delta)) * 1000,
  };
}

/**
 * Evaluates a DC microgrid / substation bolted short-circuit per IEC 61660,
 * aggregating battery, DC-link capacitor, and rectifier fault sources and
 * verifying DC circuit breaker interrupting capacity and L/R time constant.
 */
export function analyzeDcShortCircuit(input: DcShortCircuitInput): DcShortCircuitResult {
  const branches: DcBranchFaultResult[] = [];
  if (input.battery) {
    branches.push(computeBatteryDcFault(input.battery));
  }
  if (input.capacitor) {
    branches.push(computeCapacitorDcFault(input.capacitor));
  }
  if (input.rectifier) {
    const r = input.rectifier;
    if (r.dcVoltageV <= 0 || r.resistanceOhm <= 0 || r.inductanceMh <= 0) {
      throw new Error('Rectifier voltage, resistance, and inductance must be > 0');
    }
    const L = r.inductanceMh * 1e-3;
    const rawIk = r.dcVoltageV / r.resistanceOhm;
    const ikA = r.currentLimitA !== undefined ? Math.min(rawIk, r.currentLimitA) : rawIk;
    // IEC 61660 rectifier peak overshoot factor ~1.15–1.35 depending on L/R
    const tauMs = (L / r.resistanceOhm) * 1000;
    const kPeak = Math.min(1.4, 1.1 + 0.015 * tauMs);
    branches.push({
      source: 'rectifier',
      peakCurrentKa: (ikA * kPeak) / 1000,
      quasiSteadyCurrentKa: ikA / 1000,
      timeToPeakMs: Math.max(2.0, 0.5 * tauMs),
      decayTimeConstantMs: tauMs,
    });
  }

  if (branches.length === 0) {
    throw new Error('At least one DC fault source (battery, capacitor, or rectifier) is required');
  }

  const totalPeakKa = branches.reduce((s, b) => s + b.peakCurrentKa, 0);
  const totalSteadyKa = branches.reduce((s, b) => s + b.quasiSteadyCurrentKa, 0);
  // Sustained loop time constant weighted by quasi-steady sources (or max branch if cap-only)
  const steadyBranches = branches.filter((b) => b.quasiSteadyCurrentKa > 0);
  const governingTauMs =
    steadyBranches.length > 0
      ? steadyBranches.reduce((s, b) => s + b.decayTimeConstantMs * b.quasiSteadyCurrentKa, 0) /
        totalSteadyKa
      : Math.max(...branches.map((b) => b.decayTimeConstantMs));

  const tClearS = (input.clearingTimeMs ?? 20) / 1000;
  // Conservative thermal let-through energy I^2*t
  const iRmsEffKa = Math.max(totalSteadyKa, 0.55 * totalPeakKa);
  const letThroughKa2S = iRmsEffKa * iRmsEffKa * tClearS;

  const breakerKa = input.breakerInterruptingKa ?? Number.POSITIVE_INFINITY;
  const breakerTauMs = input.breakerRatedTimeConstantMs ?? 15;
  const breakerUtil = Number.isFinite(breakerKa) ? totalPeakKa / breakerKa : 0;
  const passesBreaker = totalPeakKa <= breakerKa;
  const passesTau = governingTauMs <= breakerTauMs;

  return {
    branches,
    totalPeakCurrentKa: totalPeakKa,
    totalQuasiSteadyCurrentKa: totalSteadyKa,
    governingTimeConstantMs: governingTauMs,
    letThroughEnergyKa2S: letThroughKa2S,
    breakerUtilization: breakerUtil,
    passesBreakerInterruptingCheck: passesBreaker,
    passesTimeConstantCheck: passesTau,
    passesAllChecks: passesBreaker && passesTau,
  };
}
