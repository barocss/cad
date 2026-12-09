/**
 * Wave 32 Item 4 (#2449): Gas Turbine Brayton Cycle & Turbojet Propulsion Thermodynamics.
 *
 * Implements Cengel & Boles Ch. 9 / Mattingly Elements of Propulsion:
 *   - Real simple & regenerative Brayton gas-turbine power cycles with compressor/turbine efficiencies,
 *     combustor pressure drop, thermal efficiency, back-work ratio, optimal max-work pressure ratio
 *   - Single-spool turbojet engine station solver: ram diffuser, compressor, burner fuel-air ratio,
 *     work-matched turbine, nozzle exit velocity, specific thrust, TSFC & overall efficiency
 */

export interface BraytonCycleInput {
  /** Compressor inlet ambient temperature T_1 (K, e.g. 300 K). */
  readonly ambientTempK: number;
  /** Compressor inlet ambient pressure P_1 (kPa, default 101.325). */
  readonly ambientPressureKPa?: number;
  /** Compressor pressure ratio r_p = P_2 / P_1 (> 1). */
  readonly pressureRatio: number;
  /** Turbine inlet temperature T_3 (K, > T_1). */
  readonly turbineInletTempK: number;
  /** Compressor isentropic efficiency eta_c (0.5..1, default 0.85). */
  readonly compressorEfficiency?: number;
  /** Turbine isentropic efficiency eta_t (0.5..1, default 0.88). */
  readonly turbineEfficiency?: number;
  /** Exhaust recuperator / regenerator effectiveness (0..0.95, default 0 = simple cycle). */
  readonly regeneratorEffectiveness?: number;
  /** Fractional combustor pressure drop (0..0.15, default 0). */
  readonly combustorPressureDropFrac?: number;
  /** Air mass flow rate (kg/s, default 1.0). */
  readonly massFlowKgPerS?: number;
  /** Specific heat ratio gamma (default 1.4). */
  readonly gamma?: number;
  /** Specific heat at constant pressure c_p (kJ/(kg·K), default 1.005). */
  readonly cpKJPerKgK?: number;
}

export interface BraytonCycleResult {
  readonly compressorOutletTempK: number;
  readonly combustorInletTempK: number;
  readonly turbineOutletTempK: number;
  readonly regenerationActive: boolean;
  readonly compressorWorkKJPerKg: number;
  readonly turbineWorkKJPerKg: number;
  readonly netSpecificWorkKJPerKg: number;
  readonly heatInputKJPerKg: number;
  readonly netPowerKW: number;
  readonly thermalEfficiency: number;
  readonly idealBraytonEfficiency: number;
  readonly carnotEfficiency: number;
  readonly backWorkRatio: number;
  readonly optimalWorkPressureRatio: number;
}

export interface TurbojetInput {
  /** Ambient static temperature T_0 (K, e.g. 216.65 K at 11 km cruise). */
  readonly ambientTempK: number;
  /** Flight Mach number M_0 (>= 0). */
  readonly flightMach: number;
  /** Compressor pressure ratio pi_c (> 1). */
  readonly compressorPressureRatio: number;
  /** Combustor exit / turbine inlet total temperature T_t4 (K). */
  readonly turbineInletTempK: number;
  /** Compressor isentropic efficiency (default 0.86). */
  readonly compressorEfficiency?: number;
  /** Turbine isentropic efficiency (default 0.90). */
  readonly turbineEfficiency?: number;
  /** Exhaust nozzle isentropic efficiency (default 0.96). */
  readonly nozzleEfficiency?: number;
  /** Fuel lower heating value Q_R (kJ/kg, default 43000 for Jet-A). */
  readonly fuelHeatingValueKJPerKg?: number;
  /** Core air mass flow rate (kg/s, default 1.0). */
  readonly airMassFlowKgPerS?: number;
  /** Specific heat ratio gamma (default 1.4). */
  readonly gamma?: number;
  /** Specific heat c_p (kJ/(kg·K), default 1.005). */
  readonly cpKJPerKgK?: number;
}

export interface TurbojetResult {
  readonly flightVelocityMPerS: number;
  readonly diffuserExitTempK: number;
  readonly compressorExitTempK: number;
  readonly turbineExitTempK: number;
  readonly nozzleExitVelocityMPerS: number;
  readonly fuelAirRatio: number;
  readonly specificThrustNsPerKg: number;
  readonly totalThrustN: number;
  readonly tsfcGPerKNs: number;
  readonly propulsiveEfficiency: number;
  readonly thermalEfficiency: number;
  readonly overallEfficiency: number;
}

export function evaluateBraytonPowerCycle(input: BraytonCycleInput): BraytonCycleResult {
  const t1 = input.ambientTempK;
  const rp = input.pressureRatio;
  const t3 = input.turbineInletTempK;
  const etaC = input.compressorEfficiency ?? 0.85;
  const etaT = input.turbineEfficiency ?? 0.88;
  const epsReg = input.regeneratorEffectiveness ?? 0;
  const dpComb = input.combustorPressureDropFrac ?? 0;
  const mDot = input.massFlowKgPerS ?? 1.0;
  const gamma = input.gamma ?? 1.4;
  const cp = input.cpKJPerKgK ?? 1.005;

  if (t1 <= 0 || t3 <= t1) throw new Error('turbineInletTempK must exceed positive ambientTempK');
  if (rp <= 1) throw new Error('pressureRatio must be > 1');
  if (etaC <= 0 || etaC > 1 || etaT <= 0 || etaT > 1) {
    throw new Error('compressorEfficiency and turbineEfficiency must be in (0, 1]');
  }
  if (epsReg < 0 || epsReg > 1) throw new Error('regeneratorEffectiveness must be in [0, 1]');
  if (dpComb < 0 || dpComb >= 0.5) throw new Error('combustorPressureDropFrac must be in [0, 0.5)');
  if (mDot <= 0) throw new Error('massFlowKgPerS must be positive');

  const exp = (gamma - 1) / gamma;
  const t2s = t1 * Math.pow(rp, exp);
  const t2 = t1 + (t2s - t1) / etaC;

  const rpTurb = rp * (1 - dpComb);
  const t4s = t3 * Math.pow(rpTurb, -exp);
  const t4 = t3 - etaT * (t3 - t4s);

  const regenerationActive = epsReg > 0 && t4 > t2;
  const t5 = regenerationActive ? t2 + epsReg * (t4 - t2) : t2;

  const compressorWorkKJPerKg = cp * (t2 - t1);
  const turbineWorkKJPerKg = cp * (t3 - t4);
  const netSpecificWorkKJPerKg = turbineWorkKJPerKg - compressorWorkKJPerKg;
  const heatInputKJPerKg = cp * (t3 - t5);

  const thermalEfficiency = heatInputKJPerKg > 0 ? netSpecificWorkKJPerKg / heatInputKJPerKg : 0;
  const idealBraytonEfficiency = 1 - Math.pow(rp, -exp);
  const carnotEfficiency = 1 - t1 / t3;
  const backWorkRatio = turbineWorkKJPerKg > 0 ? compressorWorkKJPerKg / turbineWorkKJPerKg : Infinity;
  const optimalWorkPressureRatio = Math.pow(
    Math.max(1, (etaC * etaT * t3) / t1),
    1 / (2 * exp),
  );

  return {
    compressorOutletTempK: t2,
    combustorInletTempK: t5,
    turbineOutletTempK: t4,
    regenerationActive,
    compressorWorkKJPerKg,
    turbineWorkKJPerKg,
    netSpecificWorkKJPerKg,
    heatInputKJPerKg,
    netPowerKW: mDot * netSpecificWorkKJPerKg,
    thermalEfficiency,
    idealBraytonEfficiency,
    carnotEfficiency,
    backWorkRatio,
    optimalWorkPressureRatio,
  };
}

export function evaluateTurbojetPropulsion(input: TurbojetInput): TurbojetResult {
  const t0 = input.ambientTempK;
  const m0 = input.flightMach;
  const piC = input.compressorPressureRatio;
  const tt4 = input.turbineInletTempK;
  const etaC = input.compressorEfficiency ?? 0.86;
  const etaT = input.turbineEfficiency ?? 0.9;
  const etaN = input.nozzleEfficiency ?? 0.96;
  const qr = input.fuelHeatingValueKJPerKg ?? 43000;
  const mDot = input.airMassFlowKgPerS ?? 1.0;
  const gamma = input.gamma ?? 1.4;
  const cp = input.cpKJPerKgK ?? 1.005;

  if (t0 <= 0 || tt4 <= t0) throw new Error('turbineInletTempK must exceed positive ambientTempK');
  if (m0 < 0) throw new Error('flightMach must be >= 0');
  if (piC <= 1) throw new Error('compressorPressureRatio must be > 1');
  if (mDot <= 0) throw new Error('airMassFlowKgPerS must be positive');

  const R = (cp * 1000 * (gamma - 1)) / gamma; // J/(kg·K)
  const exp = (gamma - 1) / gamma;
  const a0 = Math.sqrt(gamma * R * t0);
  const v0 = m0 * a0;

  // 0 -> 2: Ideal ram diffuser stagnation
  const tauR = 1 + 0.5 * (gamma - 1) * m0 * m0;
  const piR = Math.pow(tauR, gamma / (gamma - 1));
  const tt2 = t0 * tauR;

  // 2 -> 3: Compressor
  const tt3s = tt2 * Math.pow(piC, exp);
  const tt3 = tt2 + (tt3s - tt2) / etaC;

  // 3 -> 4: Combustor energy balance -> fuel-air ratio f
  if (tt4 <= tt3) {
    throw new Error('turbineInletTempK must exceed compressor exit total temperature');
  }
  const fuelAirRatio = (cp * (tt4 - tt3)) / (qr - cp * tt4);

  // 4 -> 5: Work-matched turbine driving compressor
  const tt5 = tt4 - (tt3 - tt2) / (1 + fuelAirRatio);
  const tt5s = tt4 - (tt4 - tt5) / etaT;
  if (tt5s <= 0) throw new Error('Turbine cannot drive compressor at this pressure ratio and TIT');
  const piT = Math.pow(tt5s / tt4, gamma / (gamma - 1));

  // 5 -> 9: Nozzle expansion back to ambient P_0
  const npr = piR * piC * piT;
  if (npr <= 1) throw new Error('Nozzle pressure ratio <= 1; no positive expansion');
  const t9s = tt5 * Math.pow(npr, -exp);
  const deltaHNozzleJ = etaN * cp * 1000 * (tt5 - t9s);
  const v9 = Math.sqrt(Math.max(0, 2 * deltaHNozzleJ));

  const specificThrustNsPerKg = (1 + fuelAirRatio) * v9 - v0;
  const totalThrustN = mDot * specificThrustNsPerKg;
  const tsfcGPerKNs =
    specificThrustNsPerKg > 0 ? (fuelAirRatio / specificThrustNsPerKg) * 1e6 : Infinity;

  const deltaKE = 0.5 * ((1 + fuelAirRatio) * v9 * v9 - v0 * v0);
  const qFuelJ = fuelAirRatio * qr * 1000;
  const thermalEfficiency = qFuelJ > 0 ? deltaKE / qFuelJ : 0;
  const propulsiveEfficiency =
    deltaKE > 0 && v0 > 0 ? (specificThrustNsPerKg * v0) / deltaKE : 0;
  const overallEfficiency = thermalEfficiency * propulsiveEfficiency;

  return {
    flightVelocityMPerS: v0,
    diffuserExitTempK: tt2,
    compressorExitTempK: tt3,
    turbineExitTempK: tt5,
    nozzleExitVelocityMPerS: v9,
    fuelAirRatio,
    specificThrustNsPerKg,
    totalThrustN,
    tsfcGPerKNs,
    propulsiveEfficiency,
    thermalEfficiency,
    overallEfficiency,
  };
}
