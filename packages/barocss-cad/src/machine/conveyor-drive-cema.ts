// #2394 Wave 23 Item 2: CEMA Belt Conveyor Effective Tension, Wrap Drive, Idler Sag & Power Sizing

const GRAVITY = 9.80665;
const DEG_TO_RAD = Math.PI / 180;

export interface BeltConveyorCemaInput {
  /** Horizontal projected conveyor length L in meters. */
  readonly horizontalLengthM: number;
  /** Vertical lift H in meters (+ inclined lift, - regenerative decline). */
  readonly verticalLiftM: number;
  /** Belt linear speed V in m/s. */
  readonly beltSpeedMs: number;
  /** Bulk material throughput Q in metric tonnes per hour (t/h). */
  readonly throughputTph: number;
  /** Belt mass per unit length m_b in kg/m. */
  readonly beltMassKgPerM: number;
  /** Rotating idler equivalent mass per unit length (carry + return) in kg/m (default 18 kg/m). */
  readonly idlerRotatingMassKgPerM?: number;
  /** CEMA combined rolling/flexing friction factor f (default 0.025). */
  readonly frictionFactor?: number;
  /** CEMA terminal/flex length offset L0 in meters (default 45 m). */
  readonly cemaLengthOffsetM?: number;
  /** Additional accessory drag force (scrapers, skirtboards, plows) in N (default 0). */
  readonly accessoryDragN?: number;
  /** Drive pulley belt wrap angle theta in degrees (default 210 deg snubbed drive). */
  readonly driveWrapAngleDeg?: number;
  /** Drive pulley lagging-to-belt friction coefficient mu (default 0.35 rubber lagged). */
  readonly drivePulleyFrictionCoeff?: number;
  /** Carry-side idler spacing S_i in meters (default 1.2 m). */
  readonly carryIdlerSpacingM?: number;
  /** Maximum permissible carry-side belt sag percentage (default 2.0%). */
  readonly maxSagPercent?: number;
  /** Gearbox + coupling + drive efficiency (default 0.88). */
  readonly driveEfficiency?: number;
  /** Optional belt width in mm and belt rated tension in N/mm for strength utilization check. */
  readonly beltWidthMm?: number;
  readonly beltRatedTensionNPerMm?: number;
}

export interface BeltConveyorCemaResult {
  readonly materialMassKgPerM: number;
  readonly frictionTensionN: number;
  readonly liftTensionN: number;
  readonly effectiveTensionTeN: number;
  readonly isRegenerative: boolean;
  readonly wrapFactorCw: number;
  readonly minSlackTensionDriveN: number;
  readonly minTensionForSagN: number;
  readonly slackSideTensionT2N: number;
  readonly tightSideTensionT1N: number;
  readonly gravityTakeupMassKg: number;
  readonly actualMaxSagPercent: number;
  readonly beltPowerKw: number;
  readonly requiredMotorPowerKw: number;
  readonly beltStrengthUtilization: number | null;
  readonly beltStrengthPass: boolean;
}

/**
 * Evaluates a bulk-handling belt conveyor per CEMA methodology:
 * horizontal friction & lift effective tension Te, Euler-Eytelwein lagged drive pulley
 * wrap factor Cw, catenary sag minimum tension, gravity take-up counterweight, and motor power.
 */
export function analyzeBeltConveyorCema(
  input: BeltConveyorCemaInput,
): BeltConveyorCemaResult {
  if (input.horizontalLengthM <= 0 || input.beltSpeedMs <= 0 || input.beltMassKgPerM <= 0) {
    throw new Error('horizontalLengthM, beltSpeedMs, and beltMassKgPerM must be positive.');
  }
  if (input.throughputTph < 0) throw new Error('throughputTph must be non-negative.');

  const mIdler = input.idlerRotatingMassKgPerM ?? 18;
  const f = input.frictionFactor ?? 0.025;
  const l0 = input.cemaLengthOffsetM ?? 45;
  const tAcc = input.accessoryDragN ?? 0;
  const wrapDeg = input.driveWrapAngleDeg ?? 210;
  const muDrive = input.drivePulleyFrictionCoeff ?? 0.35;
  const idlerSpacing = input.carryIdlerSpacingM ?? 1.2;
  const maxSagPct = input.maxSagPercent ?? 2.0;
  const etaDrive = input.driveEfficiency ?? 0.88;

  if (f <= 0 || muDrive <= 0 || wrapDeg <= 0 || idlerSpacing <= 0 || maxSagPct <= 0 || etaDrive <= 0 || etaDrive > 1) {
    throw new Error('Invalid friction, wrap angle, idler spacing, sag limit, or efficiency.');
  }

  // Material load per meter: Q [t/h] * 1000 [kg/t] / (3600 [s/h] * V [m/s])
  const materialMassKgPerM = (input.throughputTph * 1000) / (3600 * input.beltSpeedMs);

  const lEff = input.horizontalLengthM + l0;
  const frictionTensionN =
    f * lEff * GRAVITY * (mIdler + 2 * input.beltMassKgPerM + materialMassKgPerM);
  const liftTensionN = input.verticalLiftM * GRAVITY * materialMassKgPerM;
  const effectiveTensionTeN = frictionTensionN + liftTensionN + tAcc;
  const isRegenerative = effectiveTensionTeN < 0;

  const wrapRad = wrapDeg * DEG_TO_RAD;
  const wrapFactorCw = 1 / (Math.exp(muDrive * wrapRad) - 1);
  const minSlackTensionDriveN = wrapFactorCw * Math.abs(effectiveTensionTeN);

  // Carry-side catenary sag limit: T_0 = g*(m_b + m_m)*S_i / (8 * sag_frac)
  const minTensionForSagN =
    (GRAVITY * (input.beltMassKgPerM + materialMassKgPerM) * idlerSpacing) /
    (8 * (maxSagPct / 100));

  const slackSideTensionT2N = Math.max(minSlackTensionDriveN, minTensionForSagN);
  const tightSideTensionT1N = slackSideTensionT2N + Math.abs(effectiveTensionTeN);

  // Vertical gravity take-up suspended on two belt falls: M_tu = 2 * T2 / g
  const gravityTakeupMassKg = (2 * slackSideTensionT2N) / GRAVITY;

  const actualMaxSagPercent =
    ((GRAVITY * (input.beltMassKgPerM + materialMassKgPerM) * idlerSpacing) /
      (8 * slackSideTensionT2N)) *
    100;

  const beltPowerKw = (effectiveTensionTeN * input.beltSpeedMs) / 1000;
  const requiredMotorPowerKw =
    beltPowerKw >= 0 ? beltPowerKw / etaDrive : beltPowerKw * etaDrive;

  let beltStrengthUtilization: number | null = null;
  let beltStrengthPass = true;
  if (input.beltWidthMm !== undefined && input.beltRatedTensionNPerMm !== undefined) {
    const ratedTotalN = input.beltWidthMm * input.beltRatedTensionNPerMm;
    beltStrengthUtilization = ratedTotalN > 0 ? tightSideTensionT1N / ratedTotalN : Infinity;
    beltStrengthPass = beltStrengthUtilization <= 1.0;
  }

  return {
    materialMassKgPerM,
    frictionTensionN,
    liftTensionN,
    effectiveTensionTeN,
    isRegenerative,
    wrapFactorCw,
    minSlackTensionDriveN,
    minTensionForSagN,
    slackSideTensionT2N,
    tightSideTensionT1N,
    gravityTakeupMassKg,
    actualMaxSagPercent,
    beltPowerKw,
    requiredMotorPowerKw,
    beltStrengthUtilization,
    beltStrengthPass,
  };
}
