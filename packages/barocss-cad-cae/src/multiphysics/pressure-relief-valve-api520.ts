import { assertAllFiniteFields, assertNonNegative } from '../internal/validation.js';

/**
 * Wave 35 Item 1 (#2467): API 520 / API 526 Pressure Relief Valve (PSV) Orifice Sizing.
 *
 * Implements API 520 Part I (10th Edition) and API 526 standard orifice selection:
 *   - Gas/vapor critical (choked) & subcritical relief area sizing (C(k), F_2, K_d, K_b, K_c)
 *   - Liquid relief area sizing with iterative Reynolds & API 520 viscosity correction K_v
 *   - Automatic API 526 orifice letter selection (D through T) & orifice utilization
 */

const R_UNIVERSAL = 8314.4626; // J / (kmol·K)

export type Api526OrificeLetter =
  | 'D'
  | 'E'
  | 'F'
  | 'G'
  | 'H'
  | 'J'
  | 'K'
  | 'L'
  | 'M'
  | 'N'
  | 'P'
  | 'Q'
  | 'R'
  | 'T';

export interface Api526OrificeEntry {
  readonly letter: Api526OrificeLetter;
  /** Standard effective discharge area (mm^2). */
  readonly areaMM2: number;
}

export const API_526_ORIFICES: readonly Api526OrificeEntry[] = [
  { letter: 'D', areaMM2: 71 },
  { letter: 'E', areaMM2: 126 },
  { letter: 'F', areaMM2: 198 },
  { letter: 'G', areaMM2: 325 },
  { letter: 'H', areaMM2: 506 },
  { letter: 'J', areaMM2: 830 },
  { letter: 'K', areaMM2: 1186 },
  { letter: 'L', areaMM2: 1841 },
  { letter: 'M', areaMM2: 2323 },
  { letter: 'N', areaMM2: 2800 },
  { letter: 'P', areaMM2: 4116 },
  { letter: 'Q', areaMM2: 7129 },
  { letter: 'R', areaMM2: 10323 },
  { letter: 'T', areaMM2: 16774 },
];

export interface GasPrvApi520Input {
  /** Required relieving mass flow rate W (kg/h, > 0). */
  readonly massFlowKgPerH: number;
  /** Valve set pressure P_set (kPa gauge, > 0). */
  readonly setPressureKPaG: number;
  /** Allowable overpressure accumulation (%, default 10 for normal, 21 for fire). */
  readonly overpressurePct?: number;
  /** Superimposed + built-up backpressure P_2 (kPa gauge, default 0). */
  readonly backPressureKPaG?: number;
  /** Atmospheric pressure (kPa abs, default 101.325). */
  readonly atmosphericPressureKPa?: number;
  /** Relieving gas temperature T_1 (C). */
  readonly relievingTempC: number;
  /** Gas molecular weight M (kg/kmol, e.g. 28.97 air, 16.04 methane). */
  readonly molarMassKgPerKmol: number;
  /** Specific heat ratio k = c_p / c_v (> 1). */
  readonly specificHeatRatioK: number;
  /** Compressibility factor Z (default 1.0). */
  readonly compressibilityZ?: number;
  /** Effective discharge coefficient K_d (default 0.975 for gas/vapor). */
  readonly dischargeCoeffKd?: number;
  /** Backpressure capacity correction K_b (default 1.0 for balanced bellows / low backpressure). */
  readonly backPressureCoeffKb?: number;
  /** Combination rupture-disk correction K_c (default 1.0; 0.9 with upstream rupture disk). */
  readonly combinationCoeffKc?: number;
}

export interface GasPrvApi520Result {
  readonly relievingPressureKPaAbs: number;
  readonly backPressureKPaAbs: number;
  readonly criticalPressureRatio: number;
  readonly flowRegime: 'critical' | 'subcritical';
  readonly apiConstantC: number;
  readonly subcriticalFactorF2: number | null;
  readonly requiredAreaMM2: number;
  readonly selectedOrifice: Api526OrificeLetter | 'exceeds-T';
  readonly selectedOrificeAreaMM2: number | null;
  readonly orificeUtilizationPct: number | null;
}

export interface LiquidPrvApi520Input {
  /** Required relieving volumetric flow Q (L/min, > 0). */
  readonly volumetricFlowLPerMin: number;
  /** Valve set pressure P_set (kPa gauge, > 0). */
  readonly setPressureKPaG: number;
  /** Allowable overpressure accumulation (%, default 10). */
  readonly overpressurePct?: number;
  /** Backpressure P_2 (kPa gauge, default 0). */
  readonly backPressureKPaG?: number;
  /** Liquid specific gravity relative to water at 15.6 C (G > 0). */
  readonly specificGravity: number;
  /** Liquid dynamic viscosity at relieving temperature (cP, default 1.0). */
  readonly viscosityCp?: number;
  /** Effective discharge coefficient K_d (default 0.65 for certified liquid PRV). */
  readonly dischargeCoeffKd?: number;
  /** Backpressure correction K_w (default 1.0). */
  readonly backPressureCoeffKw?: number;
  /** Combination rupture-disk correction K_c (default 1.0). */
  readonly combinationCoeffKc?: number;
}

export interface LiquidPrvApi520Result {
  readonly relievingPressureKPaG: number;
  readonly differentialPressureKPa: number;
  readonly reynoldsNumber: number;
  readonly viscosityCorrectionKv: number;
  readonly requiredAreaMM2: number;
  readonly selectedOrifice: Api526OrificeLetter | 'exceeds-T';
  readonly selectedOrificeAreaMM2: number | null;
  readonly orificeUtilizationPct: number | null;
}

export function selectApi526Orifice(requiredAreaMM2: number): {
  readonly letter: Api526OrificeLetter | 'exceeds-T';
  readonly areaMM2: number | null;
  readonly utilizationPct: number | null;
} {
  assertNonNegative(requiredAreaMM2, 'requiredAreaMM2');
  for (const entry of API_526_ORIFICES) {
    if (entry.areaMM2 >= requiredAreaMM2) {
      return {
        letter: entry.letter,
        areaMM2: entry.areaMM2,
        utilizationPct: (requiredAreaMM2 / entry.areaMM2) * 100,
      };
    }
  }
  return { letter: 'exceeds-T', areaMM2: null, utilizationPct: null };
}

export function sizeGasReliefValveApi520(input: GasPrvApi520Input): GasPrvApi520Result {
  assertAllFiniteFields(input, 'sizeGasReliefValveApi520');
  if (input.massFlowKgPerH <= 0 || input.setPressureKPaG <= 0) {
    throw new Error('massFlowKgPerH and setPressureKPaG must be positive');
  }
  if (input.molarMassKgPerKmol <= 0 || input.specificHeatRatioK <= 1) {
    throw new Error('molarMassKgPerKmol must be positive and specificHeatRatioK > 1');
  }
  const overPct = input.overpressurePct ?? 10;
  const pBackG = input.backPressureKPaG ?? 0;
  const pAtm = input.atmosphericPressureKPa ?? 101.325;
  const Z = input.compressibilityZ ?? 1.0;
  const kd = input.dischargeCoeffKd ?? 0.975;
  const kb = input.backPressureCoeffKb ?? 1.0;
  const kc = input.combinationCoeffKc ?? 1.0;
  const tK = input.relievingTempC + 273.15;

  if (tK <= 0 || Z <= 0 || kd <= 0 || kb <= 0 || kc <= 0) {
    throw new Error('relievingTempK, Z, and valve coefficients must be positive');
  }

  const p1Abs = input.setPressureKPaG * (1 + overPct / 100) + pAtm;
  const p2Abs = pBackG + pAtm;
  if (p2Abs >= p1Abs) {
    throw new Error('backPressure must be strictly less than relieving pressure');
  }

  const k = input.specificHeatRatioK;
  const criticalPressureRatio = Math.pow(2 / (k + 1), k / (k - 1));
  const r = p2Abs / p1Abs;
  const flowRegime: 'critical' | 'subcritical' = r <= criticalPressureRatio ? 'critical' : 'subcritical';

  // Exact SI API 520 C constant: (3.6 / sqrt(R_u)) * sqrt(k * (2/(k+1))^((k+1)/(k-1)))
  const kTerm = Math.sqrt(k * Math.pow(2 / (k + 1), (k + 1) / (k - 1)));
  const apiConstantC = (3.6 / Math.sqrt(R_UNIVERSAL)) * kTerm;

  let requiredAreaMM2: number;
  let subcriticalFactorF2: number | null = null;
  if (flowRegime === 'critical') {
    requiredAreaMM2 =
      (input.massFlowKgPerH / (apiConstantC * kd * p1Abs * kb * kc)) *
      Math.sqrt((tK * Z) / input.molarMassKgPerKmol);
  } else {
    const f2 = Math.sqrt(
      (k / (k - 1)) * Math.pow(r, 2 / k) * ((1 - Math.pow(r, (k - 1) / k)) / (1 - r)),
    );
    subcriticalFactorF2 = f2;
    const rho1 = (p1Abs * 1000 * input.molarMassKgPerKmol) / (Z * R_UNIVERSAL * tK);
    const mDotKgPerS = input.massFlowKgPerH / 3600;
    const dPPa = (p1Abs - p2Abs) * 1000;
    const areaM2 = mDotKgPerS / (kd * kc * f2 * Math.sqrt(2 * rho1 * dPPa));
    requiredAreaMM2 = areaM2 * 1e6;
  }

  const sel = selectApi526Orifice(requiredAreaMM2);
  return {
    relievingPressureKPaAbs: p1Abs,
    backPressureKPaAbs: p2Abs,
    criticalPressureRatio,
    flowRegime,
    apiConstantC,
    subcriticalFactorF2,
    requiredAreaMM2,
    selectedOrifice: sel.letter,
    selectedOrificeAreaMM2: sel.areaMM2,
    orificeUtilizationPct: sel.utilizationPct,
  };
}

export function sizeLiquidReliefValveApi520(input: LiquidPrvApi520Input): LiquidPrvApi520Result {
  assertAllFiniteFields(input, 'sizeLiquidReliefValveApi520');
  if (input.volumetricFlowLPerMin <= 0 || input.setPressureKPaG <= 0 || input.specificGravity <= 0) {
    throw new Error('volumetricFlowLPerMin, setPressureKPaG, and specificGravity must be positive');
  }
  const overPct = input.overpressurePct ?? 10;
  const pBackG = input.backPressureKPaG ?? 0;
  const muCp = input.viscosityCp ?? 1.0;
  const kd = input.dischargeCoeffKd ?? 0.65;
  const kw = input.backPressureCoeffKw ?? 1.0;
  const kc = input.combinationCoeffKc ?? 1.0;

  if (muCp <= 0 || kd <= 0 || kw <= 0 || kc <= 0) {
    throw new Error('viscosityCp and valve coefficients must be positive');
  }

  const p1G = input.setPressureKPaG * (1 + overPct / 100);
  const dPKPa = p1G - pBackG;
  if (dPKPa <= 0) {
    throw new Error('relieving pressure must exceed backpressure');
  }

  const rho = input.specificGravity * 1000; // kg/m^3
  const qM3PerS = input.volumetricFlowLPerMin / 60000;
  const muPaS = muCp * 1e-3;

  // Non-viscous baseline area (m^2)
  const baseAreaM2 = qM3PerS / (kd * kw * kc * Math.sqrt((2 * dPKPa * 1000) / rho));

  // Iterate API 520 viscosity correction factor K_v
  let kv = 1.0;
  let re = 1e6;
  let areaM2 = baseAreaM2;
  for (let iter = 0; iter < 12; iter++) {
    areaM2 = baseAreaM2 / kv;
    const dEq = Math.sqrt((4 * areaM2) / Math.PI);
    const vel = qM3PerS / areaM2;
    re = (rho * vel * dEq) / muPaS;
    const kvNew =
      re < 100000
        ? Math.min(1.0, 1 / (0.9935 + 2.878 / Math.sqrt(Math.max(re, 1)) + 342.75 / Math.pow(Math.max(re, 1), 1.5)))
        : 1.0;
    if (Math.abs(kvNew - kv) < 1e-6) {
      kv = kvNew;
      break;
    }
    kv = kvNew;
  }

  const requiredAreaMM2 = (baseAreaM2 / kv) * 1e6;
  const sel = selectApi526Orifice(requiredAreaMM2);

  return {
    relievingPressureKPaG: p1G,
    differentialPressureKPa: dPKPa,
    reynoldsNumber: re,
    viscosityCorrectionKv: kv,
    requiredAreaMM2,
    selectedOrifice: sel.letter,
    selectedOrificeAreaMM2: sel.areaMM2,
    orificeUtilizationPct: sel.utilizationPct,
  };
}
