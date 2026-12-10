// Sigmetrix Cetol 6σ / Siemens NX VSA / SolidWorks TolAnalyst (#2261 Item 2):
// Parametric 3D Statistical Tolerance Stack-Up & Process Capability Engine over live StudioDoc B-reps:
// - Exact B-rep Jacobian sensitivities (central finite differences)
// - Worst-Case (linearized + live B-rep corner verification), RSS, Benderized RSS
// - Deterministic Quasi-Monte Carlo (Halton low-discrepancy sequence + exact inverse CDFs)
// - Variance Contribution Pareto ranking + Cp / Cpk / PPM / Yield% process capability metrics
import type { StudioDoc } from '../doc/types';
import { boundsOf } from './bounds';
import { evaluateDoc, type BodyResult, type EvalResult } from './evaluate';
import { syncParameterDrivenExpressions } from './parameterUsages';

const DEFAULT_DENSITY_G_PER_CM3 = 2.7;

export type ToleranceDistributionKind = 'normal' | 'uniform' | 'triangular';

export interface ToleranceInputSpec {
  readonly parameter: string;
  /** Upper tolerance deviation (+tol >= 0). */
  readonly plusTol: number;
  /** Lower tolerance deviation magnitude (-tol >= 0; parameter spans [nom - minusTol, nom + plusTol]). */
  readonly minusTol: number;
  /** Statistical distribution shape (default 'normal'). */
  readonly distribution?: ToleranceDistributionKind;
  /** Number of standard deviations per half-tolerance for 'normal' (default 3.0 => Cp=1.0). */
  readonly processSigma?: number;
}

export type VsaMetricKind =
  | 'volume'
  | 'surfaceArea'
  | 'mass'
  | 'cgX'
  | 'cgY'
  | 'cgZ'
  | 'bboxX'
  | 'bboxY'
  | 'bboxZ'
  | 'custom';

export interface VsaResponseSpec {
  readonly kind: VsaMetricKind;
  readonly bodyKey?: string;
  readonly densityGPerCm3?: number;
  readonly evaluate?: (evalResult: Extract<EvalResult, { ok: true }>) => number;
}

export interface VsaSpecificationLimits {
  readonly lsl?: number;
  readonly usl?: number;
}

export interface ParametricToleranceOptions {
  readonly tolerances: readonly ToleranceInputSpec[];
  readonly response: VsaResponseSpec;
  readonly limits?: VsaSpecificationLimits;
  /** Bender factor for Benderized RSS (default 1.5). */
  readonly benderFactor?: number;
  /** Number of deterministic Halton Quasi-Monte Carlo live B-rep evaluations (default 64; set 0 to skip QMC). */
  readonly monteCarloSamples?: number;
  readonly quality?: number;
}

export interface ToleranceContributor {
  readonly parameter: string;
  readonly nominal: number;
  readonly mean: number;
  readonly halfTolerance: number;
  readonly sigma: number;
  readonly distribution: ToleranceDistributionKind;
  /** Exact B-rep Jacobian sensitivity dY / dp_i. */
  readonly sensitivity: number;
  /** Linear worst-case contribution |S_i| * h_i. */
  readonly worstCaseContribution: number;
  /** Percentage of total worst-case stack-up. */
  readonly worstCaseContributionPct: number;
  /** Variance contribution (S_i * sigma_i)^2. */
  readonly varianceContribution: number;
  /** Percentage of total RSS variance (Cetol 6σ / NX VSA Pareto driver metric). */
  readonly varianceContributionPct: number;
}

export interface ProcessCapabilitySummary {
  readonly lsl: number | null;
  readonly usl: number | null;
  readonly cp: number | null;
  readonly cpk: number | null;
  readonly defectPpm: number;
  readonly yieldPct: number;
  readonly sigmaLevel: number;
}

export interface QuasiMonteCarloSummary {
  readonly sampleCount: number;
  readonly validCount: number;
  readonly failedCount: number;
  readonly mean: number;
  readonly stdDev: number;
  readonly min: number;
  readonly max: number;
  readonly outOfSpecCount: number;
  readonly empiricalYieldPct: number;
}

export interface ParametricToleranceReport {
  readonly nominalResponse: number;
  readonly meanResponse: number;
  readonly worstCaseMin: number;
  readonly worstCaseMax: number;
  readonly worstCaseHalfBand: number;
  /** Direct live B-rep verification at the exact worst-case min/max parameter corners. */
  readonly verifiedWorstCaseMin: number | null;
  readonly verifiedWorstCaseMax: number | null;
  readonly rssSigma: number;
  readonly rss3SigmaHalfBand: number;
  readonly rssMin3Sigma: number;
  readonly rssMax3Sigma: number;
  readonly benderHalfBand: number;
  readonly contributors: readonly ToleranceContributor[];
  readonly capability: ProcessCapabilitySummary | null;
  readonly monteCarlo: QuasiMonteCarloSummary | null;
}

let vsaEvalSeq = 1;

function withParamOverrides(doc: StudioDoc, overrides: Readonly<Record<string, number>>): StudioDoc {
  return syncParameterDrivenExpressions({
    ...doc,
    parameters: {
      ...doc.parameters,
      ...overrides,
    },
  });
}

function measureVsaResponse(
  doc: StudioDoc,
  spec: VsaResponseSpec,
  quality: number,
): { readonly ok: boolean; readonly value: number; readonly error?: string } {
  const res = evaluateDoc(doc, vsaEvalSeq++, quality, false);
  if (!res.ok) return { ok: false, value: Number.NaN, error: res.error.detail || res.error.title };
  if (spec.kind === 'custom') {
    if (!spec.evaluate) return { ok: false, value: Number.NaN, error: 'custom VSA response requires evaluate()' };
    const val = spec.evaluate(res);
    return Number.isFinite(val)
      ? { ok: true, value: val }
      : { ok: false, value: Number.NaN, error: 'custom VSA response returned non-finite value' };
  }
  const bodies: readonly BodyResult[] = spec.bodyKey
    ? res.bodies.filter((b) => b.key === spec.bodyKey)
    : res.bodies.filter((b) => b.family !== 'point-cloud');
  if (bodies.length === 0) return { ok: false, value: Number.NaN, error: 'no target bodies found' };

  const density = spec.densityGPerCm3 ?? DEFAULT_DENSITY_G_PER_CM3;
  switch (spec.kind) {
    case 'volume': {
      let s = 0;
      for (const b of bodies) {
        if (b.volume === null || !Number.isFinite(b.volume)) return { ok: false, value: Number.NaN };
        s += b.volume;
      }
      return { ok: true, value: s };
    }
    case 'surfaceArea': {
      let s = 0;
      for (const b of bodies) {
        if (b.area === undefined || !Number.isFinite(b.area)) return { ok: false, value: Number.NaN };
        s += b.area;
      }
      return { ok: true, value: s };
    }
    case 'mass': {
      let v = 0;
      for (const b of bodies) {
        if (b.volume === null || !Number.isFinite(b.volume)) return { ok: false, value: Number.NaN };
        v += b.volume;
      }
      return { ok: true, value: (v / 1000) * density };
    }
    case 'cgX':
    case 'cgY':
    case 'cgZ': {
      const axis = spec.kind === 'cgX' ? 0 : spec.kind === 'cgY' ? 1 : 2;
      let vSum = 0;
      let wSum = 0;
      for (const b of bodies) {
        if (b.volume === null || !b.centroid) return { ok: false, value: Number.NaN };
        vSum += b.volume;
        wSum += b.volume * b.centroid[axis];
      }
      return Math.abs(vSum) > 1e-12 ? { ok: true, value: wSum / vSum } : { ok: false, value: Number.NaN };
    }
    case 'bboxX':
    case 'bboxY':
    case 'bboxZ': {
      const box = boundsOf(bodies);
      if (!box) return { ok: false, value: Number.NaN };
      const axis = spec.kind === 'bboxX' ? 0 : spec.kind === 'bboxY' ? 1 : 2;
      return { ok: true, value: box.max[axis] - box.min[axis] };
    }
  }
}

// =====================================================================================================================
// SPECIAL FUNCTIONS: NORMAL CDF, ACKLAM INVERSE NORMAL CDF, AND HALTON QUASI-RANDOM SEQUENCE
// =====================================================================================================================

/** Abramowitz & Stegun 7.1.26 erf(x) accurate to 1.5e-7, used for standard normal CDF Phi(z). */
function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t);
  const erfVal = 1 - poly * Math.exp(-x * x);
  return 0.5 * (1 + sign * erfVal);
}

/** Peter Acklam's rational approximation for standard normal inverse CDF Phi^-1(p) (accuracy < 1.15e-9). */
function inverseNormalCdf(pRaw: number): number {
  const p = Math.max(1e-12, Math.min(1 - 1e-12, pRaw));
  const a1 = -3.969683028665376e1;
  const a2 = 2.209460984245205e2;
  const a3 = -2.759285104469687e2;
  const a4 = 1.38357751867269e2;
  const a5 = -3.066479806614716e1;
  const a6 = 2.506628277459239;

  const b1 = -5.447609879822406e1;
  const b2 = 1.615858368580409e2;
  const b3 = -1.556989798598866e2;
  const b4 = 6.680131188771972e1;
  const b5 = -1.328068155288572e1;

  const c1 = -7.784894002430293e-3;
  const c2 = -3.223964580411365e-1;
  const c3 = -2.400758277161838;
  const c4 = -2.549732539343734;
  const c5 = 4.374664141464968;
  const c6 = 2.938163982698783;

  const d1 = 7.784695709041462e-3;
  const d2 = 3.224671290700398e-1;
  const d3 = 2.445134137142996;
  const d4 = 3.754408661907416;

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) /
      (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
    ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
}

const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97];

function haltonRadicalInverse(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

function sampleFromDistribution(
  u: number,
  mean: number,
  halfBand: number,
  sigma: number,
  dist: ToleranceDistributionKind,
): number {
  if (dist === 'uniform') {
    return mean + (2 * u - 1) * halfBand;
  }
  if (dist === 'triangular') {
    const offset = u < 0.5 ? Math.sqrt(2 * u) - 1 : 1 - Math.sqrt(2 * (1 - u));
    return mean + offset * halfBand;
  }
  // Truncated/normal draw via exact Acklam inverse CDF
  return mean + inverseNormalCdf(u) * sigma;
}

function computeCapability(
  mean: number,
  sigma: number,
  limits: VsaSpecificationLimits,
): ProcessCapabilitySummary {
  const lsl = limits.lsl ?? null;
  const usl = limits.usl ?? null;
  if (!(sigma > 1e-15)) {
    const inside = (lsl === null || mean >= lsl) && (usl === null || mean <= usl);
    return {
      lsl,
      usl,
      cp: lsl !== null && usl !== null ? Number.POSITIVE_INFINITY : null,
      cpk: inside ? Number.POSITIVE_INFINITY : 0,
      defectPpm: inside ? 0 : 1_000_000,
      yieldPct: inside ? 100 : 0,
      sigmaLevel: inside ? Number.POSITIVE_INFINITY : 0,
    };
  }

  const cp = lsl !== null && usl !== null ? (usl - lsl) / (6 * sigma) : null;
  const cpu = usl !== null ? (usl - mean) / (3 * sigma) : null;
  const cpl = lsl !== null ? (mean - lsl) / (3 * sigma) : null;
  const cpk =
    cpu !== null && cpl !== null ? Math.min(cpu, cpl) : cpu ?? cpl;

  const pLow = lsl !== null ? normalCdf((lsl - mean) / sigma) : 0;
  const pHigh = usl !== null ? 1 - normalCdf((usl - mean) / sigma) : 0;
  const defectProb = Math.max(0, Math.min(1, pLow + pHigh));
  const defectPpm = defectProb * 1_000_000;
  const yieldPct = (1 - defectProb) * 100;
  const sigmaLevel = cpk !== null ? 3 * cpk : 0;

  return { lsl, usl, cp, cpk, defectPpm, yieldPct, sigmaLevel };
}

/**
 * Cetol 6σ / Siemens NX VSA Parametric 3D Statistical Tolerance Stack-Up Analysis:
 * Evaluates live B-rep sensitivities, Worst-Case (with live corner verification), RSS,
 * Benderized RSS, deterministic Halton Quasi-Monte Carlo, Variance Contribution Pareto,
 * and Cp/Cpk/PPM process capability over a parametric StudioDoc.
 */
export function runParametricToleranceAnalysis(
  doc: StudioDoc,
  options: ParametricToleranceOptions,
): ParametricToleranceReport {
  const { tolerances, response, limits } = options;
  if (tolerances.length === 0) {
    throw new Error('runParametricToleranceAnalysis requires at least one tolerance input');
  }
  const quality = options.quality ?? 8;
  const benderFactor = options.benderFactor ?? 1.5;
  const mcSamples = Math.max(0, Math.floor(options.monteCarloSamples ?? 64));

  // 1. Nominal live B-rep evaluation
  const nomRes = measureVsaResponse(doc, response, quality);
  if (!nomRes.ok) {
    throw new Error(`nominal StudioDoc evaluation failed: ${nomRes.error ?? 'unknown error'}`);
  }
  const nominalResponse = nomRes.value;

  // 2. Per-parameter exact central finite-difference B-rep Jacobian sensitivities
  interface RawContrib {
    readonly parameter: string;
    readonly nominal: number;
    readonly mean: number;
    readonly halfTolerance: number;
    readonly sigma: number;
    readonly distribution: ToleranceDistributionKind;
    readonly sensitivity: number;
    readonly wc: number;
    readonly variance: number;
  }

  const rawContribs: RawContrib[] = [];
  for (const t of tolerances) {
    const nom = doc.parameters[t.parameter];
    if (nom === undefined || !Number.isFinite(nom)) {
      throw new Error(`toleranced parameter "${t.parameter}" is not defined in doc.parameters`);
    }
    if (t.plusTol < 0 || t.minusTol < 0 || t.plusTol + t.minusTol <= 0) {
      throw new Error(`parameter "${t.parameter}" requires non-negative tolerances with positive span`);
    }
    const dist: ToleranceDistributionKind = t.distribution ?? 'normal';
    const lo = nom - t.minusTol;
    const hi = nom + t.plusTol;
    const mean = 0.5 * (lo + hi);
    const halfTolerance = 0.5 * (hi - lo);
    const processSigma = t.processSigma ?? 3.0;
    const sigma =
      dist === 'uniform'
        ? halfTolerance / Math.sqrt(3)
        : dist === 'triangular'
          ? halfTolerance / Math.sqrt(6)
          : halfTolerance / processSigma;

    const delta = Math.max(1e-4, Math.min(halfTolerance * 0.5, Math.abs(nom) * 1e-3 + 1e-3));
    const up = measureVsaResponse(withParamOverrides(doc, { [t.parameter]: nom + delta }), response, quality);
    const dn = measureVsaResponse(withParamOverrides(doc, { [t.parameter]: nom - delta }), response, quality);

    let sensitivity: number;
    if (up.ok && dn.ok) {
      sensitivity = (up.value - dn.value) / (2 * delta);
    } else if (up.ok) {
      sensitivity = (up.value - nominalResponse) / delta;
    } else if (dn.ok) {
      sensitivity = (nominalResponse - dn.value) / delta;
    } else {
      throw new Error(`failed to evaluate B-rep sensitivity for parameter "${t.parameter}"`);
    }

    const wc = Math.abs(sensitivity) * halfTolerance;
    const variance = (sensitivity * sigma) * (sensitivity * sigma);
    rawContribs.push({
      parameter: t.parameter,
      nominal: nom,
      mean,
      halfTolerance,
      sigma,
      distribution: dist,
      sensitivity,
      wc,
      variance,
    });
  }

  // 3. Linearized mean, Worst-Case, RSS, Benderized RSS, and Pareto contributor ranking
  let meanShift = 0;
  let totalWc = 0;
  let totalVariance = 0;
  for (const c of rawContribs) {
    meanShift += c.sensitivity * (c.mean - c.nominal);
    totalWc += c.wc;
    totalVariance += c.variance;
  }

  const meanResponse = nominalResponse + meanShift;
  const worstCaseMin = meanResponse - totalWc;
  const worstCaseMax = meanResponse + totalWc;
  const rssSigma = Math.sqrt(totalVariance);
  const rss3SigmaHalfBand = 3 * rssSigma;
  const benderHalfBand = benderFactor * rss3SigmaHalfBand;

  const contributors: ToleranceContributor[] = rawContribs
    .map((c) => ({
      parameter: c.parameter,
      nominal: c.nominal,
      mean: c.mean,
      halfTolerance: c.halfTolerance,
      sigma: c.sigma,
      distribution: c.distribution,
      sensitivity: c.sensitivity,
      worstCaseContribution: c.wc,
      worstCaseContributionPct: totalWc > 1e-15 ? (c.wc / totalWc) * 100 : 0,
      varianceContribution: c.variance,
      varianceContributionPct: totalVariance > 1e-15 ? (c.variance / totalVariance) * 100 : 0,
    }))
    .sort((a, b) => b.varianceContributionPct - a.varianceContributionPct);

  // 4. Direct live B-rep verification at the exact worst-case min/max parameter corners
  const wcMinParams: Record<string, number> = {};
  const wcMaxParams: Record<string, number> = {};
  for (const c of rawContribs) {
    const sign = c.sensitivity >= 0 ? 1 : -1;
    wcMinParams[c.parameter] = c.mean - sign * c.halfTolerance;
    wcMaxParams[c.parameter] = c.mean + sign * c.halfTolerance;
  }
  const verMin = measureVsaResponse(withParamOverrides(doc, wcMinParams), response, quality);
  const verMax = measureVsaResponse(withParamOverrides(doc, wcMaxParams), response, quality);

  // 5. Process capability (Cp / Cpk / PPM / Yield%)
  const capability =
    limits && (limits.lsl !== undefined || limits.usl !== undefined)
      ? computeCapability(meanResponse, rssSigma, limits)
      : null;

  // 6. Deterministic Halton Quasi-Monte Carlo live B-rep simulation
  let monteCarlo: QuasiMonteCarloSummary | null = null;
  if (mcSamples > 0) {
    const vals: number[] = [];
    let failedCount = 0;
    let outOfSpecCount = 0;
    for (let s = 1; s <= mcSamples; s++) {
      const overrides: Record<string, number> = {};
      for (let d = 0; d < rawContribs.length; d++) {
        const c = rawContribs[d];
        const prime = PRIMES[d % PRIMES.length];
        // Offset index to avoid origin clustering in higher dimensions
        const u = haltonRadicalInverse(s + 17 * d, prime);
        overrides[c.parameter] = sampleFromDistribution(u, c.mean, c.halfTolerance, c.sigma, c.distribution);
      }
      const ev = measureVsaResponse(withParamOverrides(doc, overrides), response, quality);
      if (!ev.ok) {
        failedCount++;
        continue;
      }
      vals.push(ev.value);
      if (limits) {
        if (
          (limits.lsl !== undefined && ev.value < limits.lsl) ||
          (limits.usl !== undefined && ev.value > limits.usl)
        ) {
          outOfSpecCount++;
        }
      }
    }
    const validCount = vals.length;
    const mcMean = validCount > 0 ? vals.reduce((a, b) => a + b, 0) / validCount : Number.NaN;
    const mcVar =
      validCount > 1
        ? vals.reduce((acc, v) => acc + (v - mcMean) * (v - mcMean), 0) / (validCount - 1)
        : 0;
    const mcMin = validCount > 0 ? Math.min(...vals) : Number.NaN;
    const mcMax = validCount > 0 ? Math.max(...vals) : Number.NaN;
    monteCarlo = {
      sampleCount: mcSamples,
      validCount,
      failedCount,
      mean: mcMean,
      stdDev: Math.sqrt(mcVar),
      min: mcMin,
      max: mcMax,
      outOfSpecCount,
      empiricalYieldPct: validCount > 0 ? ((validCount - outOfSpecCount) / validCount) * 100 : 0,
    };
  }

  return {
    nominalResponse,
    meanResponse,
    worstCaseMin,
    worstCaseMax,
    worstCaseHalfBand: totalWc,
    verifiedWorstCaseMin: verMin.ok ? verMin.value : null,
    verifiedWorstCaseMax: verMax.ok ? verMax.value : null,
    rssSigma,
    rss3SigmaHalfBand,
    rssMin3Sigma: meanResponse - rss3SigmaHalfBand,
    rssMax3Sigma: meanResponse + rss3SigmaHalfBand,
    benderHalfBand,
    contributors,
    capability,
    monteCarlo,
  };
}
