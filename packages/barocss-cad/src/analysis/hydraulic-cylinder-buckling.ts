/**
 * Wave 36 Item 3 (#2475): Hydraulic Cylinder Force, Speed & Rod Buckling Solver.
 *
 * Implements NFPA T3.6.7 / Parker Hannifin / Bosch Rexroth hydraulic actuator engineering:
 *   - Cap-end push force, rod-end pull force & regenerative extend force
 *   - Extend, retract & regenerative velocities and stroke cycle times
 *   - Euler-Johnson piston-rod column buckling with mounting K-factors & NFPA stop-tube sizing
 *   - End-of-stroke cushion deceleration pressure estimation
 */

export type CylinderMountingStyle =
  | 'fixed-fixed'
  | 'fixed-pinned'
  | 'pinned-pinned'
  | 'fixed-free';

export interface HydraulicCylinderInput {
  /** Cylinder bore diameter D (mm, > 0). */
  readonly boreDiameterMM: number;
  /** Piston rod diameter d (mm, 0 < d < D). */
  readonly rodDiameterMM: number;
  /** Cylinder working stroke S (mm, > 0). */
  readonly strokeMM: number;
  /** Hydraulic supply pressure P (bar, > 0). */
  readonly supplyPressureBar: number;
  /** Optional exhaust backpressure (bar, default 0). */
  readonly backPressureBar?: number;
  /** Hydraulic pump flow rate Q (L/min, > 0). */
  readonly pumpFlowLPerMin: number;
  readonly mountingStyle: CylinderMountingStyle;
  /** Mechanical seal efficiency (0.5..1, default 0.95). */
  readonly mechanicalEfficiency?: number;
  /** Rod material Young's modulus E (MPa, default 207000 steel). */
  readonly rodYoungsModulusMPa?: number;
  /** Rod material yield strength sigma_y (MPa, default 520 hardened 1045). */
  readonly rodYieldStrengthMPa?: number;
  /** Retracted dead length between mounts (mm, default 2 * boreDiameterMM). */
  readonly retractedDeadLengthMM?: number;
  /** Stop-tube length installed inside cylinder (mm, default 0). */
  readonly stopTubeLengthMM?: number;
  /** Optional moving load mass (kg) & cushion stroke (mm) for end-cushion pressure check. */
  readonly movingMassKg?: number;
  readonly cushionLengthMM?: number;
}

export interface HydraulicCylinderResult {
  readonly capAreaMM2: number;
  readonly rodAreaMM2: number;
  readonly annulusAreaMM2: number;
  readonly areaRatio: number;
  readonly pushForceN: number;
  readonly pullForceN: number;
  readonly regenerativePushForceN: number;
  readonly extendSpeedMPerS: number;
  readonly retractSpeedMPerS: number;
  readonly regenerativeExtendSpeedMPerS: number;
  readonly extendTimeSec: number;
  readonly retractTimeSec: number;
  readonly hydraulicPowerKW: number;
  readonly effectiveBucklingLengthMM: number;
  readonly rodSlendernessRatio: number;
  readonly bucklingRegime: 'euler' | 'johnson';
  readonly criticalBucklingLoadN: number;
  readonly bucklingSafetyFactor: number;
  readonly passesNfpaBuckling: boolean;
  readonly recommendedStopTubeMM: number;
  readonly cushionDecelPressureBar: number | null;
}

const K_FACTOR: Readonly<Record<CylinderMountingStyle, number>> = {
  'fixed-fixed': 0.5,
  'fixed-pinned': 0.7,
  'pinned-pinned': 1.0,
  'fixed-free': 2.0,
};

export function evaluateHydraulicCylinder(
  input: HydraulicCylinderInput,
): HydraulicCylinderResult {
  const D = input.boreDiameterMM;
  const d = input.rodDiameterMM;
  const S = input.strokeMM;
  const pBar = input.supplyPressureBar;
  const pBackBar = input.backPressureBar ?? 0;
  const qLpm = input.pumpFlowLPerMin;

  if (D <= 0 || d <= 0 || d >= D || S <= 0) {
    throw new Error('boreDiameterMM > rodDiameterMM > 0 and strokeMM > 0 required');
  }
  if (pBar <= 0 || pBackBar < 0 || qLpm <= 0) {
    throw new Error('supplyPressureBar and pumpFlowLPerMin must be positive; backPressureBar >= 0');
  }
  const etaM = input.mechanicalEfficiency ?? 0.95;
  const E = input.rodYoungsModulusMPa ?? 207000;
  const sy = input.rodYieldStrengthMPa ?? 520;
  const deadL = input.retractedDeadLengthMM ?? 2 * D;
  const stopTube = input.stopTubeLengthMM ?? 0;

  if (etaM <= 0 || etaM > 1 || E <= 0 || sy <= 0 || deadL < 0 || stopTube < 0) {
    throw new Error('Invalid material, efficiency, or length parameters');
  }

  const capAreaMM2 = (Math.PI * D * D) / 4;
  const rodAreaMM2 = (Math.PI * d * d) / 4;
  const annulusAreaMM2 = capAreaMM2 - rodAreaMM2;
  const areaRatio = capAreaMM2 / annulusAreaMM2;

  // 1 bar = 0.1 MPa = 0.1 N/mm^2
  const pMPa = pBar * 0.1;
  const pBackMPa = pBackBar * 0.1;

  const pushForceN = Math.max(0, etaM * (pMPa * capAreaMM2 - pBackMPa * annulusAreaMM2));
  const pullForceN = Math.max(0, etaM * (pMPa * annulusAreaMM2 - pBackMPa * capAreaMM2));
  const regenerativePushForceN = etaM * pMPa * rodAreaMM2;

  const qM3PerS = qLpm / 60000;
  const extendSpeedMPerS = qM3PerS / (capAreaMM2 * 1e-6);
  const retractSpeedMPerS = qM3PerS / (annulusAreaMM2 * 1e-6);
  const regenerativeExtendSpeedMPerS = qM3PerS / (rodAreaMM2 * 1e-6);

  const sM = S * 1e-3;
  const extendTimeSec = sM / extendSpeedMPerS;
  const retractTimeSec = sM / retractSpeedMPerS;
  const hydraulicPowerKW = (pBar * qLpm) / 600;

  // Euler-Johnson rod column buckling
  const kMount = K_FACTOR[input.mountingStyle];
  const extendedPinLengthMM = deadL + S + stopTube;
  const effectiveBucklingLengthMM = kMount * extendedPinLengthMM;
  const gyradiusMM = d / 4;
  const rodSlendernessRatio = effectiveBucklingLengthMM / gyradiusMM;
  const transitionCc = Math.sqrt((2 * Math.PI * Math.PI * E) / sy);

  let bucklingRegime: 'euler' | 'johnson';
  let criticalBucklingLoadN: number;
  if (rodSlendernessRatio >= transitionCc) {
    bucklingRegime = 'euler';
    const iRodMM4 = (Math.PI * Math.pow(d, 4)) / 64;
    criticalBucklingLoadN =
      (Math.PI * Math.PI * E * iRodMM4) / (effectiveBucklingLengthMM * effectiveBucklingLengthMM);
  } else {
    bucklingRegime = 'johnson';
    criticalBucklingLoadN =
      rodAreaMM2 * sy * (1 - (sy * rodSlendernessRatio * rodSlendernessRatio) / (4 * Math.PI * Math.PI * E));
  }

  const bucklingSafetyFactor = pushForceN > 0 ? criticalBucklingLoadN / pushForceN : Infinity;
  // NFPA standard industrial rod buckling safety factor >= 3.5
  const passesNfpaBuckling = bucklingSafetyFactor >= 3.5;
  // NFPA stop-tube rule: add 25.4 mm per 254 mm of effective buckling length above 1016 mm (40 in)
  const recommendedStopTubeMM =
    effectiveBucklingLengthMM > 1016
      ? Math.ceil((effectiveBucklingLengthMM - 1016) / 254) * 25.4
      : 0;

  let cushionDecelPressureBar: number | null = null;
  if (input.movingMassKg !== undefined && input.cushionLengthMM !== undefined) {
    if (input.movingMassKg < 0 || input.cushionLengthMM <= 0) {
      throw new Error('movingMassKg >= 0 and cushionLengthMM > 0 required for cushion calculation');
    }
    const decel = (extendSpeedMPerS * extendSpeedMPerS) / (2 * input.cushionLengthMM * 1e-3);
    const fDecelN = input.movingMassKg * decel + pushForceN;
    cushionDecelPressureBar = (fDecelN / annulusAreaMM2) * 10; // MPa -> bar
  }

  return {
    capAreaMM2,
    rodAreaMM2,
    annulusAreaMM2,
    areaRatio,
    pushForceN,
    pullForceN,
    regenerativePushForceN,
    extendSpeedMPerS,
    retractSpeedMPerS,
    regenerativeExtendSpeedMPerS,
    extendTimeSec,
    retractTimeSec,
    hydraulicPowerKW,
    effectiveBucklingLengthMM,
    rodSlendernessRatio,
    bucklingRegime,
    criticalBucklingLoadN,
    bucklingSafetyFactor,
    passesNfpaBuckling,
    recommendedStopTubeMM,
    cushionDecelPressureBar,
  };
}
