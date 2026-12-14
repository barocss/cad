// Wave 15 Item 2 (#2343): ASME TEMA Heat Exchanger LMTD & Effectiveness-NTU (e-NTU)
// Rating & Sizing Engine.
//
// Benchmarks ANSYS Thermal / HTRI / Incropera & DeWitt Ch. 11 / Bowman-Mueller-Nagle (1940).

import { assertAllFiniteFields } from '../internal/validation.js';

export type HeatExchangerArrangement =
  | 'counter-flow'
  | 'parallel-flow'
  | 'shell-tube-1-2'
  | 'crossflow-unmixed'
  | 'phase-change';

export interface HeatExchangerLmtdSpec {
  readonly arrangement: 'counter-flow' | 'parallel-flow' | 'shell-tube-1-2' | 'phase-change';
  readonly hotInletTempC: number;
  readonly hotOutletTempC: number;
  readonly coldInletTempC: number;
  readonly coldOutletTempC: number;
  /** Required heat transfer rate Q in Watts. */
  readonly heatDutyW: number;
  /** Clean overall heat transfer coefficient U_clean in W/(m^2*K). */
  readonly overallUValueWPerM2K: number;
  /** Optional combined fouling thermal resistance R_f in (m^2*K)/W (default: 0). */
  readonly foulingFactorM2KPerW?: number;
}

export interface HeatExchangerLmtdResult {
  readonly arrangement: HeatExchangerLmtdSpec['arrangement'];
  readonly deltaT1C: number;
  readonly deltaT2C: number;
  /** Uncorrected counter/parallel log-mean temperature difference in K (or C). */
  readonly lmtdK: number;
  /** LMTD configuration correction factor F in (0, 1] (1.0 for counter/parallel/phase-change). */
  readonly correctionFactorF: number;
  /** True if configuration satisfies TEMA design rule F >= 0.75 without temperature cross. */
  readonly meetsTemaFactorRule: boolean;
  /** Effective dirty overall heat transfer coefficient U_dirty in W/(m^2*K). */
  readonly effectiveUValueWPerM2K: number;
  /** Required heat transfer surface area A = Q / (U_dirty * F * LMTD) in m^2. */
  readonly requiredAreaM2: number;
  /** Clean required area (without fouling) in m^2 and over-surface fouling margin %. */
  readonly cleanAreaM2: number;
  readonly foulingOverSurfacePercent: number;
}

function computeLmtd(dt1: number, dt2: number): number {
  if (!(dt1 > 0) || !(dt2 > 0)) {
    throw new Error('Thermodynamic temperature cross detected: terminal temperature differences must be strictly positive.');
  }
  if (Math.abs(dt1 - dt2) / Math.max(dt1, dt2) < 1e-6) {
    return 0.5 * (dt1 + dt2);
  }
  return (dt1 - dt2) / Math.log(dt1 / dt2);
}

/**
 * Evaluates heat exchanger sizing via the Log Mean Temperature Difference (LMTD) method,
 * including exact Bowman-Mueller-Nagle 1-2 shell-and-tube F-factor and fouling over-surface margin.
 */
export function analyzeHeatExchangerLmtd(
  spec: HeatExchangerLmtdSpec,
): HeatExchangerLmtdResult {
  assertAllFiniteFields(spec, 'analyzeHeatExchangerLmtd');
  const {
    arrangement,
    hotInletTempC: thi,
    hotOutletTempC: tho,
    coldInletTempC: tci,
    coldOutletTempC: tco,
    heatDutyW: Q,
    overallUValueWPerM2K: uClean,
  } = spec;
  const rf = spec.foulingFactorM2KPerW ?? 0;

  if (!(Q > 0) || !(uClean > 0) || rf < 0) {
    throw new Error('HeatExchangerLmtdSpec requires positive heatDutyW, overallUValueWPerM2K, and foulingFactor >= 0.');
  }
  if (thi <= tci) {
    throw new Error('hotInletTempC must exceed coldInletTempC.');
  }

  let dt1: number;
  let dt2: number;
  if (arrangement === 'parallel-flow') {
    dt1 = thi - tci;
    dt2 = tho - tco;
  } else {
    // Counter-flow, shell-tube-1-2, and phase-change use counter-flow reference LMTD
    dt1 = thi - tco;
    dt2 = tho - tci;
  }
  const lmtdK = computeLmtd(dt1, dt2);

  let F = 1.0;
  if (arrangement === 'shell-tube-1-2') {
    const P = (tco - tci) / (thi - tci);
    const dTc = tco - tci;
    const dTh = thi - tho;
    if (dTc > 1e-9 && dTh > 1e-9) {
      const R = dTh / dTc;
      const S = Math.sqrt(R * R + 1);
      const numArg = 2 - P * (R + 1 - S);
      const denArg = 2 - P * (R + 1 + S);
      if (denArg <= 1e-12 || numArg <= 1e-12 || 1 - P <= 1e-12 || 1 - P * R <= 1e-12) {
        throw new Error('Shell-and-tube 1-2 pass temperature cross exceeds physical limit (F undefined; add more shell passes).');
      }
      if (Math.abs(R - 1) < 1e-6) {
        F = (Math.SQRT2 * P) / ((1 - P) * Math.log(numArg / denArg));
      } else {
        F = (S * Math.log((1 - P) / (1 - P * R))) / ((R - 1) * Math.log(numArg / denArg));
      }
    }
  }

  const uDirty = 1 / (1 / uClean + rf);
  const cleanAreaM2 = Q / (uClean * F * lmtdK);
  const requiredAreaM2 = Q / (uDirty * F * lmtdK);
  const foulingOverSurfacePercent = ((requiredAreaM2 - cleanAreaM2) / cleanAreaM2) * 100;

  return {
    arrangement,
    deltaT1C: dt1,
    deltaT2C: dt2,
    lmtdK,
    correctionFactorF: F,
    meetsTemaFactorRule: F >= 0.75 - 1e-9,
    effectiveUValueWPerM2K: uDirty,
    requiredAreaM2,
    cleanAreaM2,
    foulingOverSurfacePercent,
  };
}

// ---------------------------------------------------------------------------
// Effectiveness-NTU (e-NTU) Forward Rating Solver
// ---------------------------------------------------------------------------

export interface HeatExchangerNtuSpec {
  readonly arrangement: HeatExchangerArrangement;
  readonly hotInletTempC: number;
  readonly coldInletTempC: number;
  /** Hot stream heat capacity rate C_h = m_dot_h * cp_h in W/K. */
  readonly hotCapacityRateWPerK: number;
  /** Cold stream heat capacity rate C_c = m_dot_c * cp_c in W/K. */
  readonly coldCapacityRateWPerK: number;
  /** Clean overall heat transfer coefficient U in W/(m^2*K). */
  readonly overallUValueWPerM2K: number;
  /** Actual heat transfer surface area A in m^2. */
  readonly surfaceAreaM2: number;
  /** Optional combined fouling resistance R_f in (m^2*K)/W (default: 0). */
  readonly foulingFactorM2KPerW?: number;
}

export interface HeatExchangerNtuResult {
  readonly arrangement: HeatExchangerArrangement;
  readonly cMinWPerK: number;
  readonly cMaxWPerK: number;
  readonly capacityRatioCr: number;
  readonly ntu: number;
  /** Thermal effectiveness epsilon = Q / Q_max in [0, 1]. */
  readonly effectiveness: number;
  readonly maxPossibleHeatDutyW: number;
  readonly actualHeatDutyW: number;
  readonly hotOutletTempC: number;
  readonly coldOutletTempC: number;
  readonly effectiveUValueWPerM2K: number;
}

/**
 * Evaluates heat exchanger forward thermal performance via the effectiveness-NTU (e-NTU) method,
 * predicting actual heat duty and both stream outlet temperatures from known geometry U*A.
 */
export function analyzeHeatExchangerNtu(
  spec: HeatExchangerNtuSpec,
): HeatExchangerNtuResult {
  assertAllFiniteFields(spec, 'analyzeHeatExchangerNtu');
  const {
    arrangement,
    hotInletTempC: thi,
    coldInletTempC: tci,
    hotCapacityRateWPerK: Ch,
    coldCapacityRateWPerK: Cc,
    overallUValueWPerM2K: uClean,
    surfaceAreaM2: A,
  } = spec;
  const rf = spec.foulingFactorM2KPerW ?? 0;

  if (!(Ch > 0) || !(Cc > 0) || !(uClean > 0) || !(A > 0) || rf < 0) {
    throw new Error('HeatExchangerNtuSpec requires positive capacity rates, U-value, surfaceAreaM2, and foulingFactor >= 0.');
  }
  if (thi <= tci) {
    throw new Error('hotInletTempC must exceed coldInletTempC.');
  }

  const cMin = Math.min(Ch, Cc);
  const cMax = Math.max(Ch, Cc);
  const Cr = arrangement === 'phase-change' ? 0 : cMin / cMax;
  const uDirty = 1 / (1 / uClean + rf);
  const ntu = (uDirty * A) / cMin;

  let eps: number;
  if (arrangement === 'phase-change' || Cr < 1e-9) {
    eps = 1 - Math.exp(-ntu);
  } else if (arrangement === 'parallel-flow') {
    eps = (1 - Math.exp(-ntu * (1 + Cr))) / (1 + Cr);
  } else if (arrangement === 'counter-flow') {
    if (Math.abs(1 - Cr) < 1e-6) {
      eps = ntu / (1 + ntu);
    } else {
      const e = Math.exp(-ntu * (1 - Cr));
      eps = (1 - e) / (1 - Cr * e);
    }
  } else if (arrangement === 'shell-tube-1-2') {
    const s = Math.sqrt(1 + Cr * Cr);
    const e1 = Math.exp(-ntu * s);
    eps = 2 / (1 + Cr + s * ((1 + e1) / (1 - e1)));
  } else {
    // crossflow-unmixed (Incropera Eq. 11.32)
    eps = 1 - Math.exp((Math.pow(ntu, 0.22) / Cr) * (Math.exp(-Cr * Math.pow(ntu, 0.78)) - 1));
  }

  const qMax = cMin * (thi - tci);
  const qAct = eps * qMax;
  const tho = thi - qAct / Ch;
  const tco = tci + qAct / Cc;

  return {
    arrangement,
    cMinWPerK: cMin,
    cMaxWPerK: cMax,
    capacityRatioCr: Cr,
    ntu,
    effectiveness: eps,
    maxPossibleHeatDutyW: qMax,
    actualHeatDutyW: qAct,
    hotOutletTempC: tho,
    coldOutletTempC: tco,
    effectiveUValueWPerM2K: uDirty,
  };
}
