import { assertAllFiniteFields } from '../internal/validation.js';

/**
 * Power Electronics SiC MOSFET / IGBT Half-Bridge Switching & Electro-Thermal Loss Solver
 *
 * Benchmarks PLECS, Infineon IPOSIM & Wolfspeed SpeedFit semiconductor thermal analysis:
 * - Closed-form electro-thermal coupled R_DS(on)(T_j) conduction loss & thermal-runaway check
 * - Scaled turn-on/turn-off switching losses, body-diode reverse recovery & gate-drive power
 * - Steady-state junction & case temperatures (T_j, T_c) and max allowable heatsink R_th,SA
 */

export interface MosfetSwitchingThermalInput {
  /** DC link bus voltage V_dc (V, e.g. 800 V) */
  dcBusVoltageV: number;
  /** RMS drain-source current through MOSFET channel I_rms (A) */
  rmsSwitchCurrentA: number;
  /** Average switched load current during commutation I_sw (A) */
  switchingCurrentA: number;
  /** PWM switching frequency f_sw (kHz, e.g. 20 kHz) */
  switchingFrequencyKhz: number;
  /** On-state drain-source resistance at 25 C R_DS(on),25 (mOhm) */
  rdsOn25CMOhm: number;
  /** Positive temperature coefficient of R_DS(on) alpha_R (1/C, default 0.005 for SiC, 0.008 Si) */
  rdsOnTempCoeffPerC?: number;
  /** Datasheet turn-on energy E_on,ref at (V_ref, I_ref) (mJ) */
  eOnRefMj: number;
  /** Datasheet turn-off energy E_off,ref at (V_ref, I_ref) (mJ) */
  eOffRefMj: number;
  /** Datasheet reference switching test voltage V_ref (V) */
  refTestVoltageV: number;
  /** Datasheet reference switching test current I_ref (A) */
  refTestCurrentA: number;
  /** Body-diode reverse recovery charge Q_rr (nC, default 150) */
  reverseRecoveryChargeNc?: number;
  /** Total gate charge Q_g (nC, default 120) */
  totalGateChargeNc?: number;
  /** Total gate-drive voltage swing Delta_V_gs (V, e.g. -4 to +18 V = 22 V; default 20) */
  gateDriveVoltageSwingV?: number;
  /** Junction-to-case thermal resistance R_th,JC (C/W) */
  rThetaJcCPerW: number;
  /** Case-to-heatsink TIM thermal resistance R_th,CS (C/W) */
  rThetaCsCPerW: number;
  /** Heatsink-to-ambient thermal resistance R_th,SA (C/W) */
  rThetaSaCPerW: number;
  /** Ambient cooling air/coolant temperature T_a (C, default 45) */
  ambientTempC?: number;
  /** Maximum rated semiconductor junction temperature T_j,max (C, default 175) */
  maxJunctionTempC?: number;
}

export interface MosfetSwitchingThermalResult {
  /** Total junction-to-ambient thermal resistance R_th,JA (C/W) */
  totalRThetaJaCPerW: number;
  /** Dimensionless electro-thermal feedback loop gain g_th = I_rms^2 * R_25 * alpha_R * R_th,JA */
  thermalFeedbackGain: number;
  /** True when positive thermal feedback causes unbounded runaway (g_th >= 1) */
  thermalRunaway: boolean;
  /** Coupled steady-state junction temperature T_j (C, Infinity if runaway) */
  junctionTempC: number;
  /** Steady-state package case temperature T_c (C) */
  caseTempC: number;
  /** Steady-state heatsink surface temperature T_s (C) */
  heatsinkTempC: number;
  /** Effective R_DS(on) evaluated at steady-state T_j (mOhm) */
  effectiveRdsOnMOhm: number;
  /** Temperature-coupled conduction power loss P_cond (W) */
  conductionLossW: number;
  /** Turn-on + turn-off switching power loss P_sw (W) */
  switchingLossW: number;
  /** Reverse recovery switching loss P_rr (W) */
  reverseRecoveryLossW: number;
  /** Gate driver switching power loss P_gate (W) */
  gateDriveLossW: number;
  /** Total thermal dissipation inside semiconductor die P_die = P_cond + P_sw + P_rr (W) */
  totalDieThermalLossW: number;
  /** Thermal margin T_j,max - T_j (C) */
  junctionTempMarginC: number;
  /** True when thermal runaway is avoided and T_j <= T_j,max */
  withinThermalLimit: boolean;
  /** Maximum allowable heatsink R_th,SA to keep T_j <= T_j,max (C/W, clamped >= 0; 0 when passive heatsink alone cannot keep T_j <= T_j,max) */
  maxAllowableHeatsinkRThetaSaCPerW: number;
  /** True when passive heatsink cooling can achieve T_j <= T_j,max (raw R_th,SA,max >= 0 and no thermal runaway) */
  heatsinkCoolingFeasible: boolean;
  /** Diagnostic reason when passive heatsink cooling alone is physically infeasible (R_th,JC + R_th,CS alone exceeds T_j,max) */
  coolingDiagnostic?: string;
}

/**
 * Computes exact temperature-coupled SiC MOSFET / IGBT conduction, switching, reverse-recovery,
 * and gate-drive power losses along with steady-state junction temperature and heatsink margin.
 */
export function analyzeMosfetSwitchingThermal(
  input: MosfetSwitchingThermalInput
): MosfetSwitchingThermalResult {
  assertAllFiniteFields(input, 'analyzeMosfetSwitchingThermal');
  const {
    dcBusVoltageV: vdc,
    rmsSwitchCurrentA: irms,
    switchingCurrentA: isw,
    switchingFrequencyKhz: fKhz,
    rdsOn25CMOhm: r25MOhm,
    rdsOnTempCoeffPerC: alphaR = 0.005,
    eOnRefMj,
    eOffRefMj,
    refTestVoltageV: vRef,
    refTestCurrentA: iRef,
    reverseRecoveryChargeNc: qrrNc = 150,
    totalGateChargeNc: qgNc = 120,
    gateDriveVoltageSwingV: dvGs = 20,
    rThetaJcCPerW: rJc,
    rThetaCsCPerW: rCs,
    rThetaSaCPerW: rSa,
    ambientTempC: tAmb = 45,
    maxJunctionTempC: tjMax = 175,
  } = input;

  if (
    vdc <= 0 ||
    irms < 0 ||
    isw < 0 ||
    fKhz <= 0 ||
    r25MOhm <= 0 ||
    alphaR < 0 ||
    eOnRefMj < 0 ||
    eOffRefMj < 0 ||
    vRef <= 0 ||
    iRef <= 0 ||
    rJc < 0 ||
    rCs < 0 ||
    rSa < 0 ||
    qrrNc < 0 ||
    qgNc < 0 ||
    dvGs < 0 ||
    tjMax <= tAmb
  ) {
    throw new RangeError('Electrical, switching, thermal resistance, and temperature parameters must be valid (tjMax > tAmb, non-negative charges/resistances)');
  }

  const fHz = fKhz * 1000;
  const r25Ohm = r25MOhm * 1e-3;
  const pCond25W = irms * irms * r25Ohm;

  const switchingLossW =
    (eOnRefMj + eOffRefMj) * 1e-3 * (vdc / vRef) * (isw / iRef) * fHz;
  const reverseRecoveryLossW = qrrNc * 1e-9 * vdc * fHz;
  const gateDriveLossW = qgNc * 1e-9 * dvGs * fHz;
  const fixedDieLossW = switchingLossW + reverseRecoveryLossW;

  const totalRThetaJaCPerW = rJc + rCs + rSa;
  const thermalFeedbackGain = pCond25W * alphaR * totalRThetaJaCPerW;
  const thermalRunaway = thermalFeedbackGain >= 1.0;

  let junctionTempC = Infinity;
  let caseTempC = Infinity;
  let heatsinkTempC = Infinity;
  let effectiveRdsOnMOhm = Infinity;
  let conductionLossW = Infinity;
  let totalDieThermalLossW = Infinity;

  if (!thermalRunaway) {
    junctionTempC =
      (tAmb + totalRThetaJaCPerW * (fixedDieLossW + pCond25W * (1 - 25 * alphaR))) /
      (1 - thermalFeedbackGain);
    const rScale = 1 + alphaR * (junctionTempC - 25);
    effectiveRdsOnMOhm = r25MOhm * rScale;
    conductionLossW = pCond25W * rScale;
    totalDieThermalLossW = conductionLossW + fixedDieLossW;
    caseTempC = junctionTempC - totalDieThermalLossW * rJc;
    heatsinkTempC = caseTempC - totalDieThermalLossW * rCs;
  }

  const junctionTempMarginC = tjMax - junctionTempC;
  const withinThermalLimit = !thermalRunaway && junctionTempC <= tjMax;

  // Max heatsink R_th,SA evaluated at T_j = T_j,max
  const pDieAtTjMax = fixedDieLossW + pCond25W * (1 + alphaR * (tjMax - 25));
  const rawMaxSinkRSa =
    pDieAtTjMax > 1e-12 ? (tjMax - tAmb) / pDieAtTjMax - rJc - rCs : Infinity;
  const heatsinkCoolingFeasible = !thermalRunaway && rawMaxSinkRSa >= 0;
  const maxAllowableHeatsinkRThetaSaCPerW = Math.max(0, rawMaxSinkRSa);
  const coolingDiagnostic = rawMaxSinkRSa < 0
    ? `Passive heatsink cooling infeasible: internal thermal resistance (R_jc + R_cs = ${(rJc + rCs).toFixed(3)} K/W) alone exceeds T_j,max (${tjMax} C) at ${pDieAtTjMax.toFixed(1)} W die dissipation (required R_th,SA = ${rawMaxSinkRSa.toFixed(3)} K/W < 0).`
    : undefined;

  return {
    totalRThetaJaCPerW,
    thermalFeedbackGain,
    thermalRunaway,
    junctionTempC,
    caseTempC,
    heatsinkTempC,
    effectiveRdsOnMOhm,
    conductionLossW,
    switchingLossW,
    reverseRecoveryLossW,
    gateDriveLossW,
    totalDieThermalLossW,
    junctionTempMarginC,
    withinThermalLimit,
    maxAllowableHeatsinkRThetaSaCPerW,
    heatsinkCoolingFeasible,
    ...(coolingDiagnostic !== undefined ? { coolingDiagnostic } : {}),
  };
}
