/**
 * EDLC Supercapacitor (Ultracapacitor) Bank Pulse-Power & Thermal Analyzer.
 *
 * Benchmarks Maxwell Technologies / Skeleton Technologies / IEC 62391:
 *  - Series/parallel bank equivalent capacitance C_bank & DC ESR R_bank
 *  - Stored vs usable electrostatic energy between V_max and V_min
 *  - Constant-current pulse ESR voltage sag, discharge duration, Joule loss & efficiency
 *  - Exact numerical constant-power discharge integration & IEC 62391 peak power rating
 */

export interface SupercapacitorBankInput {
  /** Single cell rated capacitance C_cell (F, e.g., 3000 F). */
  cellCapacitanceF: number;
  /** Single cell DC Equivalent Series Resistance R_cell (mOhm, e.g., 0.29 mOhm). */
  cellEsrMOhm: number;
  /** Single cell maximum rated working voltage V_cell_max (V, e.g., 2.7 or 3.0 V). */
  cellMaxVoltageV: number;
  /** Number of cells connected in series per string N_s. */
  seriesCellCount: number;
  /** Number of parallel strings N_p (default 1). */
  parallelStringCount?: number;
  /** Initial operating bank voltage V_max (V; default N_s * cellMaxVoltageV). */
  initialBankVoltageV?: number;
  /** Minimum inverter/DC-DC converter cutoff voltage V_min (V; default 0.5 * initialBankVoltageV). */
  cutoffBankVoltageV?: number;
  /** Constant-current pulse discharge load current I_pulse (A). */
  pulseCurrentA: number;
  /** Optional constant-power pulse discharge demand P_load (kW). */
  constantPowerLoadKW?: number;
}

export interface SupercapacitorBankResult {
  /** Total cell count N_s * N_p. */
  totalCellCount: number;
  /** Bank equivalent capacitance C_bank = (N_p / N_s) * C_cell (F). */
  bankCapacitanceF: number;
  /** Bank equivalent DC ESR R_bank = (N_s / N_p) * R_cell (mOhm). */
  bankEsrMOhm: number;
  /** Bank RC self-discharge / pulse time constant tau = R_bank * C_bank (s). */
  bankTimeConstantS: number;
  /** Total stored energy 0.5 * C * V_max^2 (Wh). */
  totalStoredEnergyWh: number;
  /** Theoretical usable energy between V_max and V_min (Wh). */
  theoreticalUsableEnergyWh: number;
  /** Energy utilization fraction 1 - (V_min / V_max)^2. */
  energyUtilizationFraction: number;
  /** Immediate resistive ESR voltage sag I_pulse * R_bank at pulse onset (V). */
  initialEsrVoltageSagV: number;
  /** Constant-current discharge pulse duration until terminal voltage reaches V_min (s). */
  constantCurrentDurationS: number;
  /** Net electrical energy delivered to external load during constant-current pulse (Wh). */
  deliveredPulseEnergyWh: number;
  /** Resistive I^2*R Joule heat dissipated inside bank during pulse (Wh). */
  pulseJouleHeatLossWh: number;
  /** Pulse discharge energy efficiency = E_delivered / (E_delivered + E_loss). */
  pulseEfficiency: number;
  /** IEC 62391 matched-impedance maximum theoretical peak power V_max^2 / (4 * R_bank) (kW). */
  matchedPeakPowerKW: number;
  /** Practical 95%-efficiency continuous power capability 0.0475 * V_max^2 / R_bank (kW). */
  highEfficiencyPowerKW: number;
  /** Constant-power discharge duration at constantPowerLoadKW (s; null if omitted). */
  constantPowerDurationS: number | null;
}

/**
 * Computes equivalent bank capacitance (F) and DC ESR (mOhm) for an N_s x N_p
 * supercapacitor array.
 */
export function computeEdlcBankElectricals(params: {
  cellCapacitanceF: number;
  cellEsrMOhm: number;
  seriesCellCount: number;
  parallelStringCount?: number;
}): {
  bankCapacitanceF: number;
  bankEsrMOhm: number;
  bankTimeConstantS: number;
} {
  const {
    cellCapacitanceF: cCell,
    cellEsrMOhm: rCell,
    seriesCellCount: ns,
    parallelStringCount: np = 1,
  } = params;

  if (
    cCell <= 0 ||
    rCell <= 0 ||
    !Number.isInteger(ns) ||
    ns < 1 ||
    !Number.isInteger(np) ||
    np < 1
  ) {
    throw new Error('Cell capacitance, ESR, and integer series/parallel counts must be positive.');
  }

  const bankCapacitanceF = (np / ns) * cCell;
  const bankEsrMOhm = (ns / np) * rCell;
  const bankTimeConstantS = bankCapacitanceF * (bankEsrMOhm * 1e-3);
  return { bankCapacitanceF, bankEsrMOhm, bankTimeConstantS };
}

/**
 * Analyzes an EDLC supercapacitor module/bank for usable energy, ESR sag,
 * constant-current and constant-power pulse duration, efficiency, and peak power.
 */
export function analyzeSupercapacitorBankEdlc(
  input: SupercapacitorBankInput,
): SupercapacitorBankResult {
  const np = input.parallelStringCount ?? 1;
  if (input.cellMaxVoltageV <= 0 || input.pulseCurrentA <= 0) {
    throw new Error('cellMaxVoltageV and pulseCurrentA must be positive.');
  }

  const ratedMaxV = input.seriesCellCount * input.cellMaxVoltageV;
  const vMax = input.initialBankVoltageV ?? ratedMaxV;
  const vMin = input.cutoffBankVoltageV ?? 0.5 * vMax;

  if (vMax <= vMin || vMin < 0 || vMax > ratedMaxV + 1e-6) {
    throw new Error('Require 0 <= cutoffBankVoltageV < initialBankVoltageV <= Ns * cellMaxVoltageV.');
  }

  const elec = computeEdlcBankElectricals({
    cellCapacitanceF: input.cellCapacitanceF,
    cellEsrMOhm: input.cellEsrMOhm,
    seriesCellCount: input.seriesCellCount,
    parallelStringCount: np,
  });

  const cBank = elec.bankCapacitanceF;
  const rBankOhm = elec.bankEsrMOhm * 1e-3;

  const totalStoredEnergyWh = (0.5 * cBank * vMax * vMax) / 3600;
  const theoreticalUsableEnergyWh =
    (0.5 * cBank * (vMax * vMax - vMin * vMin)) / 3600;
  const energyUtilizationFraction = 1 - (vMin / vMax) ** 2;

  // Constant-current pulse discharge: V_term(t) = V_max - I*R - (I/C)*t >= V_min
  const initialEsrVoltageSagV = input.pulseCurrentA * rBankOhm;
  const usableCapSwingV = Math.max(0, vMax - vMin - initialEsrVoltageSagV);
  const constantCurrentDurationS = (cBank * usableCapSwingV) / input.pulseCurrentA;

  const vTermStart = vMax - initialEsrVoltageSagV;
  const deliveredPulseEnergyWh =
    constantCurrentDurationS > 0
      ? (input.pulseCurrentA *
          0.5 *
          (vTermStart + vMin) *
          constantCurrentDurationS) /
        3600
      : 0;
  const pulseJouleHeatLossWh =
    (input.pulseCurrentA *
      input.pulseCurrentA *
      rBankOhm *
      constantCurrentDurationS) /
    3600;
  const totalPulseEnergyWh = deliveredPulseEnergyWh + pulseJouleHeatLossWh;
  const pulseEfficiency =
    totalPulseEnergyWh > 0 ? deliveredPulseEnergyWh / totalPulseEnergyWh : 0;

  const matchedPeakPowerKW = (vMax * vMax) / (4 * rBankOhm * 1000);
  const highEfficiencyPowerKW = (0.05 * 0.95 * vMax * vMax) / (rBankOhm * 1000);

  // Optional constant-power pulse duration via exact closed-form integral over V_c:
  // P = (V_c - I*R)*I => I(V_c) = (V_c - sqrt(V_c^2 - 4*R*P)) / (2*R)
  // Integrate dt = -C / I(V_c) dV_c from V_c = V_max down to V_c_end where V_term = V_min
  let constantPowerDurationS: number | null = null;
  if (input.constantPowerLoadKW !== undefined) {
    if (input.constantPowerLoadKW <= 0) {
      throw new Error('constantPowerLoadKW must be positive.');
    }
    const pW = input.constantPowerLoadKW * 1000;
    // Check if initial voltage can support P_load above V_min and above voltage collapse sqrt(4*R*P)
    const vCollapse = Math.sqrt(4 * rBankOhm * pW);
    const vStartDisc = vMax * vMax - 4 * rBankOhm * pW;
    if (vStartDisc < 0) {
      constantPowerDurationS = 0;
    } else {
      const iAtVMin = pW / Math.max(vMin, 1e-6);
      const vcEndFromVMin = vMin + iAtVMin * rBankOhm;
      const vcEnd = Math.max(vCollapse, vcEndFromVMin);
      if (vcEnd >= vMax) {
        constantPowerDurationS = 0;
      } else {
        const steps = 400;
        const dVc = (vMax - vcEnd) / steps;
        let tSum = 0;
        for (let k = 0; k < steps; k++) {
          const vcMid = vcEnd + (k + 0.5) * dVc;
          const disc = Math.max(0, vcMid * vcMid - 4 * rBankOhm * pW);
          const iMid = (vcMid - Math.sqrt(disc)) / (2 * rBankOhm);
          tSum += (cBank / iMid) * dVc;
        }
        constantPowerDurationS = tSum;
      }
    }
  }

  return {
    totalCellCount: input.seriesCellCount * np,
    bankCapacitanceF: cBank,
    bankEsrMOhm: elec.bankEsrMOhm,
    bankTimeConstantS: elec.bankTimeConstantS,
    totalStoredEnergyWh,
    theoreticalUsableEnergyWh,
    energyUtilizationFraction,
    initialEsrVoltageSagV,
    constantCurrentDurationS,
    deliveredPulseEnergyWh,
    pulseJouleHeatLossWh,
    pulseEfficiency,
    matchedPeakPowerKW,
    highEfficiencyPowerKW,
    constantPowerDurationS,
  };
}
