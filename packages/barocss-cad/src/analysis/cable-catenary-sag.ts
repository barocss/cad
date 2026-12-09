/**
 * Wave 34 Item 2 (#2462): Overhead & Mooring Catenary Cable Statics.
 *
 * Implements exact hyperbolic catenary statics (y = a * cosh(x / a)) for suspended cables:
 *   - Combined bare conductor weight, radial ice accretion, and transverse wind drag resultant load
 *   - Direct solve from horizontal tension H OR inverse solve from target midspan sag s
 *   - Exact midspan sag, parabolic approximation comparison, exact arc length L, support slope angle,
 *     vertical tower reaction V_sup, maximum support tension T_max, and breaking-load safety factor
 */

const G0 = 9.80665;
const ICE_DENSITY_KG_M3 = 917;
const RAD2DEG = 180 / Math.PI;

export interface CableCatenaryInput {
  /** Horizontal span between equal-elevation supports S (m, > 0). */
  readonly spanM: number;
  /** Bare cable unit mass per length (kg/m, > 0). */
  readonly cableMassKgPerM: number;
  /** Cable outer diameter d (mm, > 0; used for ice & wind loading). */
  readonly cableDiameterMM: number;
  /**
   * Either specify horizontal tension H (N) OR target midspan sag (m).
   * Exactly one of horizontalTensionN or targetSagM must be provided.
   */
  readonly horizontalTensionN?: number;
  readonly targetSagM?: number;
  /** Optional radial ice accretion thickness (mm, default 0). */
  readonly radialIceThicknessMM?: number;
  /** Optional transverse wind speed (m/s, default 0). */
  readonly windSpeedMPerS?: number;
  /** Air density (kg/m^3, default 1.225). */
  readonly airDensityKgM3?: number;
  /** Cable aerodynamic drag coefficient C_d (default 1.1). */
  readonly dragCoefficient?: number;
  /** Optional rated breaking strength (N) for tension safety factor. */
  readonly ratedBreakingLoadN?: number;
}

export interface CableCatenaryResult {
  readonly bareWeightNPerM: number;
  readonly iceWeightNPerM: number;
  readonly windLoadNPerM: number;
  readonly resultantLoadNPerM: number;
  readonly catenaryParameterA_M: number;
  readonly horizontalTensionN: number;
  readonly verticalSupportReactionN: number;
  readonly maxSupportTensionN: number;
  readonly exactSagM: number;
  readonly parabolicSagM: number;
  readonly sagOverSpanPct: number;
  readonly parabolicErrorPct: number;
  readonly arcLengthM: number;
  readonly slackLengthM: number;
  readonly supportAngleDeg: number;
  readonly breakingSafetyFactor: number | null;
}

function solveCatenaryParameterFromSag(spanM: number, targetSagM: number): number {
  const halfS = spanM / 2;
  // f(a) = a * (cosh(halfS / a) - 1) decreases monotonically from +inf (a->0+) to 0 (a->+inf)
  let lo = 1e-4 * halfS;
  let hi = Math.max(halfS * 2, (spanM * spanM) / (4 * targetSagM));
  while (hi * (Math.cosh(halfS / hi) - 1) > targetSagM) {
    hi *= 2;
  }
  while (lo * (Math.cosh(halfS / lo) - 1) < targetSagM) {
    lo *= 0.5;
  }
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    const sMid = mid * (Math.cosh(halfS / mid) - 1);
    if (sMid > targetSagM) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export function evaluateCableCatenary(input: CableCatenaryInput): CableCatenaryResult {
  if (input.spanM <= 0 || input.cableMassKgPerM <= 0 || input.cableDiameterMM <= 0) {
    throw new Error('spanM, cableMassKgPerM, and cableDiameterMM must be positive');
  }
  const hasH = input.horizontalTensionN !== undefined;
  const hasS = input.targetSagM !== undefined;
  if (hasH === hasS) {
    throw new Error('Specify exactly one of horizontalTensionN or targetSagM');
  }

  const tIce = input.radialIceThicknessMM ?? 0;
  const vWind = input.windSpeedMPerS ?? 0;
  const rhoAir = input.airDensityKgM3 ?? 1.225;
  const cd = input.dragCoefficient ?? 1.1;
  if (tIce < 0 || vWind < 0) throw new Error('radialIceThicknessMM and windSpeedMPerS must be >= 0');

  const bareWeightNPerM = input.cableMassKgPerM * G0;
  const iceAreaM2 = Math.PI * tIce * (input.cableDiameterMM + tIce) * 1e-6;
  const iceWeightNPerM = ICE_DENSITY_KG_M3 * G0 * iceAreaM2;

  const effectiveDiamM = (input.cableDiameterMM + 2 * tIce) * 1e-3;
  const windLoadNPerM = 0.5 * rhoAir * cd * vWind * vWind * effectiveDiamM;
  const resultantLoadNPerM = Math.hypot(bareWeightNPerM + iceWeightNPerM, windLoadNPerM);

  let a: number;
  let horizontalTensionN: number;
  if (hasH) {
    if (input.horizontalTensionN! <= 0) throw new Error('horizontalTensionN must be positive');
    horizontalTensionN = input.horizontalTensionN!;
    a = horizontalTensionN / resultantLoadNPerM;
  } else {
    if (input.targetSagM! <= 0) throw new Error('targetSagM must be positive');
    a = solveCatenaryParameterFromSag(input.spanM, input.targetSagM!);
    horizontalTensionN = a * resultantLoadNPerM;
  }

  const halfRatio = input.spanM / (2 * a);
  if (halfRatio > 50) {
    throw new Error('Catenary span-to-parameter ratio is too large (cable slack exceeds numerical bounds)');
  }

  const exactSagM = a * (Math.cosh(halfRatio) - 1);
  const parabolicSagM = (resultantLoadNPerM * input.spanM * input.spanM) / (8 * horizontalTensionN);
  const parabolicErrorPct =
    exactSagM > 0 ? (Math.abs(exactSagM - parabolicSagM) / exactSagM) * 100 : 0;

  const arcLengthM = 2 * a * Math.sinh(halfRatio);
  const slackLengthM = arcLengthM - input.spanM;
  const verticalSupportReactionN = horizontalTensionN * Math.sinh(halfRatio);
  const maxSupportTensionN = horizontalTensionN * Math.cosh(halfRatio);
  const supportAngleDeg = Math.atan(Math.sinh(halfRatio)) * RAD2DEG;

  const breakingSafetyFactor =
    input.ratedBreakingLoadN !== undefined && input.ratedBreakingLoadN > 0
      ? input.ratedBreakingLoadN / maxSupportTensionN
      : null;

  return {
    bareWeightNPerM,
    iceWeightNPerM,
    windLoadNPerM,
    resultantLoadNPerM,
    catenaryParameterA_M: a,
    horizontalTensionN,
    verticalSupportReactionN,
    maxSupportTensionN,
    exactSagM,
    parabolicSagM,
    sagOverSpanPct: (exactSagM / input.spanM) * 100,
    parabolicErrorPct,
    arcLengthM,
    slackLengthM,
    supportAngleDeg,
    breakingSafetyFactor,
  };
}
