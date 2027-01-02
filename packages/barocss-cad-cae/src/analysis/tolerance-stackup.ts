// #1571: 3D Tolerance Stack-Up & Statistical Process Capability Engine
// (Worst-Case, RSS / Modified RSS, 3D Sensitivity Jacobian, Seeded Monte Carlo, Cp/Cpk/Pp/Ppk & DPMO).

import {
  assertFinite,
  assertIntegerRange,
  assertNonNegative,
  assertPositive,
} from '../internal/validation.js';

const MAX_MONTE_CARLO_SAMPLES = 500_000;
const MAX_HISTOGRAM_BINS = 1_000;

export type ToleranceVec3 = readonly [number, number, number];

export type ToleranceDistribution = 'normal' | 'uniform' | 'triangular';

export type GdtToleranceKind =
  | 'linear'
  | 'angular'
  | 'position'
  | 'flatness'
  | 'parallelism'
  | 'perpendicularity'
  | 'runout'
  | 'profile';

export interface ToleranceSpecLimits {
  /** Lower Specification Limit (optional for one-sided upper spec). */
  readonly lsl?: number;
  /** Upper Specification Limit (optional for one-sided lower spec). */
  readonly usl?: number;
  /** Optional nominal target value. */
  readonly target?: number;
}

export interface ToleranceContributor1D {
  readonly id: string;
  readonly name?: string;
  /** Nominal dimension value (mm or rad). */
  readonly nominal: number;
  /** Positive tolerance (+tol >= 0). */
  readonly plusTol: number;
  /** Negative tolerance magnitude (-tol >= 0; e.g. 0.1 means nominal - 0.1). */
  readonly minusTol: number;
  /** Linear loop sensitivity coefficient (default: +1; use -1 for opposing dimensions). */
  readonly sensitivity?: number;
  /** Statistical distribution model (default: 'normal'). */
  readonly distribution?: ToleranceDistribution;
  /** Assumed process capability Cp for normal distribution (default: 1.0 -> 3 sigma = halfTol). */
  readonly processCp?: number;
  /** Optional systematic mean shift from tolerance midpoint. */
  readonly meanShift?: number;
  /** Optional GD&T classification for reporting. */
  readonly gdtKind?: GdtToleranceKind;
}

export interface ToleranceVariable3D {
  readonly id: string;
  readonly name?: string;
  readonly nominal: number;
  readonly plusTol: number;
  readonly minusTol: number;
  readonly distribution?: ToleranceDistribution;
  readonly processCp?: number;
  readonly meanShift?: number;
  readonly gdtKind?: GdtToleranceKind;
}

export interface StackUpOptions {
  readonly spec?: ToleranceSpecLimits;
  /** Number of Monte Carlo trials (default: 10000; set 0 to skip simulation). */
  readonly samples?: number;
  /** Deterministic PRNG seed for reproducible Monte Carlo results (default: 0x51a7c0de). */
  readonly seed?: number;
  /** Bender / Modified RSS inflation factor (default: 1.5). */
  readonly modifiedRssFactor?: number;
  /** Number of histogram bins for Monte Carlo output (default: 20). */
  readonly histogramBins?: number;
  /** Central-difference step for 3D Jacobian sensitivity (default: 1e-5). */
  readonly sensitivityStep?: number;
}

export interface ContributorSensitivityReport {
  readonly id: string;
  readonly name: string;
  readonly gdtKind: GdtToleranceKind;
  readonly nominal: number;
  readonly mean: number;
  readonly halfTol: number;
  readonly sigma: number;
  readonly sensitivity: number;
  readonly worstCaseContribution: number;
  readonly varianceContribution: number;
  /** Percentage of total analytical RSS variance [0..100]. */
  readonly percentContribution: number;
}

export interface ProcessCapabilityReport {
  readonly cp: number | null;
  readonly cpk: number | null;
  readonly cpl: number | null;
  readonly cpu: number | null;
  readonly sigmaLevel: number | null;
  readonly yieldRate: number;
  readonly defectRatePPM: number;
  readonly outOfSpecLowRate: number;
  readonly outOfSpecHighRate: number;
  readonly passesSpec: boolean;
}

export interface HistogramBin {
  readonly min: number;
  readonly max: number;
  readonly count: number;
  readonly frequency: number;
}

export interface MonteCarloReport {
  readonly sampleCount: number;
  readonly seed: number;
  readonly mean: number;
  readonly stdDev: number;
  readonly min: number;
  readonly max: number;
  readonly percentiles: {
    readonly p00135: number;
    readonly p01: number;
    readonly p05: number;
    readonly p50: number;
    readonly p95: number;
    readonly p99: number;
    readonly p99865: number;
  };
  readonly empiricalYieldRate: number;
  readonly empiricalDefectRatePPM: number;
  readonly pp: number | null;
  readonly ppk: number | null;
  readonly histogram: readonly HistogramBin[];
}

export interface ToleranceStackUpResult {
  readonly nominal: number;
  readonly mean: number;
  readonly worstCase: {
    /** Exact linear interval, or only the extrema of evaluated nonlinear poses. */
    readonly coverage: 'exact-linear' | 'sampled-nonlinear';
    readonly min: number;
    readonly max: number;
    readonly halfBand: number;
    /** Null when sampled nonlinear poses show no violation but do not certify the domain. */
    readonly passesSpec: boolean | null;
  };
  readonly rss: {
    readonly sigma: number;
    readonly threeSigmaHalfBand: number;
    readonly min3Sigma: number;
    readonly max3Sigma: number;
    readonly modifiedRssFactor: number;
    readonly modifiedHalfBand: number;
    readonly modifiedMin: number;
    readonly modifiedMax: number;
    readonly capability: ProcessCapabilityReport;
  };
  readonly monteCarlo: MonteCarloReport | null;
  /** Contributors sorted descending by percentContribution (Pareto sensitivity ranking). */
  readonly contributors: readonly ContributorSensitivityReport[];
}

export interface ChainLink3D {
  readonly id: string;
  /** Nominal translation [dx, dy, dz] in local link frame (mm). */
  readonly translation: ToleranceVec3;
  /** Optional symmetric or asymmetric tolerances per axis: [plus, minus] in mm. */
  readonly translationTol?: {
    readonly x?: readonly [number, number];
    readonly y?: readonly [number, number];
    readonly z?: readonly [number, number];
  };
  /** Optional nominal Euler XYZ rotation [rx, ry, rz] in radians. */
  readonly rotationRad?: ToleranceVec3;
  /** Optional angular tolerances per axis: [plus, minus] in radians. */
  readonly rotationTolRad?: {
    readonly x?: readonly [number, number];
    readonly y?: readonly [number, number];
    readonly z?: readonly [number, number];
  };
  readonly distribution?: ToleranceDistribution;
  readonly processCp?: number;
}

export interface ChainStackUp3DInput {
  readonly links: readonly ChainLink3D[];
  /** Optional measurement projection axis (unit vector). If omitted, measures Euclidean 3D distance from origin. */
  readonly measureAxis?: ToleranceVec3;
  /** Optional reference target point; if provided, measures distance/projection from targetPoint to chain tip. */
  readonly referencePoint?: ToleranceVec3;
}

// ---- Math & Statistics Helpers ----

/** High-accuracy erf(x) (Abramowitz & Stegun 7.1.26, max error < 1.5e-7). */
function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  return sign * (1 - poly * Math.exp(-ax * ax));
}

/** Standard normal CDF Phi(z). */
export function normalCdf(z: number): number {
  return 0.5 * (1 + erfApprox(z / Math.SQRT2));
}

/** Deterministic Mulberry32 PRNG returning numbers in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleStandardNormal(rng: () => number): number {
  let u1 = rng();
  while (u1 <= 1e-12) u1 = rng();
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

interface NormalizedVariable {
  readonly id: string;
  readonly name: string;
  readonly gdtKind: GdtToleranceKind;
  readonly nominal: number;
  readonly minVal: number;
  readonly maxVal: number;
  readonly midpoint: number;
  readonly mean: number;
  readonly halfTol: number;
  readonly sigma: number;
  readonly distribution: ToleranceDistribution;
}

function normalizeVariable(v: ToleranceVariable3D): NormalizedVariable {
  assertFinite(v.nominal, `variable "${v.id}".nominal`);
  assertNonNegative(v.plusTol, `variable "${v.id}".plusTol`);
  assertNonNegative(v.minusTol, `variable "${v.id}".minusTol`);
  if (v.meanShift !== undefined) assertFinite(v.meanShift, `variable "${v.id}".meanShift`);
  if (v.processCp !== undefined) assertPositive(v.processCp, `variable "${v.id}".processCp`);
  const plus = Math.max(0, v.plusTol);
  const minus = Math.max(0, v.minusTol);
  const minVal = v.nominal - minus;
  const maxVal = v.nominal + plus;
  const midpoint = 0.5 * (minVal + maxVal);
  const halfTol = 0.5 * (plus + minus);
  const mean = midpoint + (v.meanShift ?? 0);
  const distribution: ToleranceDistribution = v.distribution ?? 'normal';
  const cp = Math.max(1e-6, v.processCp ?? 1.0);

  let sigma: number;
  if (halfTol <= 0) {
    sigma = 0;
  } else if (distribution === 'uniform') {
    sigma = halfTol / Math.sqrt(3);
  } else if (distribution === 'triangular') {
    sigma = halfTol / Math.sqrt(6);
  } else {
    // Normal: halfTol = 3 * Cp * sigma
    sigma = halfTol / (3 * cp);
  }

  return {
    id: v.id,
    name: v.name ?? v.id,
    gdtKind: v.gdtKind ?? 'linear',
    nominal: v.nominal,
    minVal,
    maxVal,
    midpoint,
    mean,
    halfTol,
    sigma,
    distribution,
  };
}

function sampleVariable(v: NormalizedVariable, rng: () => number): number {
  if (v.halfTol <= 0) return v.mean;
  switch (v.distribution) {
    case 'uniform':
      return v.mean + (rng() * 2 - 1) * v.halfTol;
    case 'triangular': {
      // Symmetric triangular distribution over [-halfTol, +halfTol] via sum of two uniforms.
      return v.mean + (rng() + rng() - 1) * v.halfTol;
    }
    case 'normal':
    default:
      return v.mean + sampleStandardNormal(rng) * v.sigma;
  }
}

/**
 * Computes analytical process capability indices (Cp, Cpk, Cpl, Cpu, sigma level, yield, DPMO)
 * for a normal distribution with `mean` and `stdDev` against `spec` limits.
 */
export function computeProcessCapability(
  mean: number,
  stdDev: number,
  spec?: ToleranceSpecLimits,
): ProcessCapabilityReport {
  const hasLsl = spec?.lsl !== undefined && Number.isFinite(spec.lsl);
  const hasUsl = spec?.usl !== undefined && Number.isFinite(spec.usl);
  const lsl = hasLsl ? spec!.lsl! : -Infinity;
  const usl = hasUsl ? spec!.usl! : Infinity;

  if (!hasLsl && !hasUsl) {
    return {
      cp: null,
      cpk: null,
      cpl: null,
      cpu: null,
      sigmaLevel: null,
      yieldRate: 1,
      defectRatePPM: 0,
      outOfSpecLowRate: 0,
      outOfSpecHighRate: 0,
      passesSpec: true,
    };
  }

  if (stdDev <= 1e-15) {
    const lowFail = hasLsl && mean < lsl ? 1 : 0;
    const highFail = hasUsl && mean > usl ? 1 : 0;
    const ok = lowFail === 0 && highFail === 0;
    return {
      cp: hasLsl && hasUsl ? Infinity : null,
      cpk: ok ? Infinity : -Infinity,
      cpl: hasLsl ? (mean >= lsl ? Infinity : -Infinity) : null,
      cpu: hasUsl ? (mean <= usl ? Infinity : -Infinity) : null,
      sigmaLevel: ok ? Infinity : 0,
      yieldRate: ok ? 1 : 0,
      defectRatePPM: ok ? 0 : 1_000_000,
      outOfSpecLowRate: lowFail,
      outOfSpecHighRate: highFail,
      passesSpec: ok,
    };
  }

  const cpl = hasLsl ? (mean - lsl) / (3 * stdDev) : null;
  const cpu = hasUsl ? (usl - mean) / (3 * stdDev) : null;
  const cp = hasLsl && hasUsl ? (usl - lsl) / (6 * stdDev) : null;
  const cpk = cpl !== null && cpu !== null ? Math.min(cpl, cpu) : (cpl ?? cpu);
  const sigmaLevel = cpk !== null ? 3 * cpk : null;

  const outLow = hasLsl ? normalCdf((lsl - mean) / stdDev) : 0;
  const outHigh = hasUsl ? 1 - normalCdf((usl - mean) / stdDev) : 0;
  const defectRate = Math.min(1, Math.max(0, outLow + outHigh));
  const yieldRate = Math.max(0, 1 - defectRate);

  return {
    cp,
    cpk,
    cpl,
    cpu,
    sigmaLevel,
    yieldRate,
    defectRatePPM: defectRate * 1_000_000,
    outOfSpecLowRate: outLow,
    outOfSpecHighRate: outHigh,
    passesSpec: (cpk ?? 0) >= 1.0,
  };
}

function buildMonteCarloReport(
  values: Float64Array,
  seed: number,
  spec: ToleranceSpecLimits | undefined,
  binCount: number,
): MonteCarloReport {
  const n = values.length;
  let sum = 0;
  let minV = Infinity;
  let maxV = -Infinity;
  let oosCount = 0;
  const hasLsl = spec?.lsl !== undefined && Number.isFinite(spec.lsl);
  const hasUsl = spec?.usl !== undefined && Number.isFinite(spec.usl);
  const lsl = hasLsl ? spec!.lsl! : -Infinity;
  const usl = hasUsl ? spec!.usl! : Infinity;

  for (let i = 0; i < n; i++) {
    const v = values[i];
    sum += v;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    if (v < lsl || v > usl) oosCount++;
  }
  const mean = sum / n;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i] - mean;
    varSum += d * d;
  }
  const stdDev = n > 1 ? Math.sqrt(varSum / (n - 1)) : 0;

  const sorted = Float64Array.from(values).sort();
  const pct = (p: number): number => {
    const idx = Math.max(0, Math.min(n - 1, Math.floor(p * (n - 1))));
    return sorted[idx];
  };

  const bins = Math.max(4, Math.floor(binCount));
  const span = maxV - minV;
  const histogram: HistogramBin[] = [];
  if (span <= 1e-15) {
    histogram.push({ min: minV, max: maxV, count: n, frequency: 1 });
  } else {
    const counts = new Int32Array(bins);
    const width = span / bins;
    for (let i = 0; i < n; i++) {
      const b = Math.min(bins - 1, Math.max(0, Math.floor((values[i] - minV) / width)));
      counts[b]++;
    }
    for (let b = 0; b < bins; b++) {
      histogram.push({
        min: minV + b * width,
        max: minV + (b + 1) * width,
        count: counts[b],
        frequency: counts[b] / n,
      });
    }
  }

  const empiricalDefectRate = oosCount / n;
  const cap = computeProcessCapability(mean, stdDev, spec);

  return {
    sampleCount: n,
    seed,
    mean,
    stdDev,
    min: minV,
    max: maxV,
    percentiles: {
      p00135: pct(0.00135),
      p01: pct(0.01),
      p05: pct(0.05),
      p50: pct(0.5),
      p95: pct(0.95),
      p99: pct(0.99),
      p99865: pct(0.99865),
    },
    empiricalYieldRate: 1 - empiricalDefectRate,
    empiricalDefectRatePPM: empiricalDefectRate * 1_000_000,
    pp: cap.cp,
    ppk: cap.cpk,
    histogram,
  };
}

/**
 * Performs a 1D linear tolerance stack-up analysis (Worst-Case, RSS, Modified RSS,
 * Monte Carlo simulation, Cp/Cpk/DPMO, and Pareto variance contributor ranking).
 */
export function analyzeToleranceStackUp1D(
  contributors: readonly ToleranceContributor1D[],
  options: StackUpOptions = {},
): ToleranceStackUpResult {
  const vars = contributors.map(c => {
    const sens = c.sensitivity ?? 1;
    assertFinite(sens, `contributor "${c.id}".sensitivity`);
    return {
      norm: normalizeVariable(c),
      sens,
    };
  });

  let nominal = 0;
  let mean = 0;
  let wcMin = 0;
  let wcMax = 0;
  let totalVar = 0;

  for (const { norm, sens } of vars) {
    nominal += sens * norm.nominal;
    mean += sens * norm.mean;
    const vMin = sens >= 0 ? sens * norm.minVal : sens * norm.maxVal;
    const vMax = sens >= 0 ? sens * norm.maxVal : sens * norm.minVal;
    wcMin += vMin;
    wcMax += vMax;
    totalVar += (sens * norm.sigma) ** 2;
  }

  const sigma = Math.sqrt(totalVar);
  const modFactor = Math.max(1.0, options.modifiedRssFactor ?? 1.5);
  const threeSigmaHalfBand = 3 * sigma;
  const modifiedHalfBand = modFactor * threeSigmaHalfBand;
  const wcHalfBand = 0.5 * (wcMax - wcMin);

  const spec = options.spec;
  if (spec?.lsl !== undefined) assertFinite(spec.lsl, 'options.spec.lsl');
  if (spec?.usl !== undefined) assertFinite(spec.usl, 'options.spec.usl');
  if (spec?.lsl !== undefined && spec?.usl !== undefined && spec.lsl > spec.usl) {
    throw new RangeError(`options.spec.lsl (${spec.lsl}) must not exceed options.spec.usl (${spec.usl})`);
  }
  const hasSpecLimits = spec?.lsl !== undefined || spec?.usl !== undefined;
  const wcPasses: boolean | null = !hasSpecLimits
    ? null
    : (spec?.lsl === undefined || wcMin >= spec.lsl - 1e-12)
      && (spec?.usl === undefined || wcMax <= spec.usl + 1e-12);

  const capability = computeProcessCapability(mean, sigma, spec);

  const sampleCount = options.samples ?? 10_000;
  assertIntegerRange(sampleCount, 'options.samples', 0, MAX_MONTE_CARLO_SAMPLES);
  const histogramBins = options.histogramBins ?? 20;
  assertIntegerRange(histogramBins, 'options.histogramBins', 1, MAX_HISTOGRAM_BINS);
  if (options.modifiedRssFactor !== undefined) assertPositive(options.modifiedRssFactor, 'options.modifiedRssFactor');
  const seed = options.seed ?? 0x51a7c0de;
  let monteCarlo: MonteCarloReport | null = null;
  if (sampleCount > 0) {
    const rng = mulberry32(seed);
    const results = new Float64Array(sampleCount);
    for (let s = 0; s < sampleCount; s++) {
      let acc = 0;
      for (let i = 0; i < vars.length; i++) {
        acc += vars[i].sens * sampleVariable(vars[i].norm, rng);
      }
      results[s] = acc;
    }
    monteCarlo = buildMonteCarloReport(results, seed, spec, histogramBins);
  }

  const reports: ContributorSensitivityReport[] = vars.map(({ norm, sens }) => {
    const varContrib = (sens * norm.sigma) ** 2;
    return {
      id: norm.id,
      name: norm.name,
      gdtKind: norm.gdtKind,
      nominal: norm.nominal,
      mean: norm.mean,
      halfTol: norm.halfTol,
      sigma: norm.sigma,
      sensitivity: sens,
      worstCaseContribution: Math.abs(sens) * norm.halfTol,
      varianceContribution: varContrib,
      percentContribution: totalVar > 1e-30 ? (varContrib / totalVar) * 100 : 0,
    };
  });
  reports.sort((a, b) => b.percentContribution - a.percentContribution || b.worstCaseContribution - a.worstCaseContribution);

  return {
    nominal,
    mean,
    worstCase: {
      coverage: 'exact-linear',
      min: wcMin,
      max: wcMax,
      halfBand: wcHalfBand,
      passesSpec: wcPasses,
    },
    rss: {
      sigma,
      threeSigmaHalfBand,
      min3Sigma: mean - threeSigmaHalfBand,
      max3Sigma: mean + threeSigmaHalfBand,
      modifiedRssFactor: modFactor,
      modifiedHalfBand,
      modifiedMin: mean - modifiedHalfBand,
      modifiedMax: mean + modifiedHalfBand,
      capability,
    },
    monteCarlo,
    contributors: reports,
  };
}

/**
 * Performs a general nonlinear / 3D tolerance stack-up analysis on an arbitrary
 * measurement function `measure(values)` using central-difference Jacobian sensitivities,
 * sensitivity-signed endpoint and in-domain center evaluation, approximate RSS / Modified RSS, and
 * full nonlinear seeded Monte Carlo simulation.
 * @throws {RangeError} If the measurement is non-finite at any evaluated pose.
 */
export function analyzeToleranceStackUp3D(
  variables: readonly ToleranceVariable3D[],
  measure: (values: Readonly<Record<string, number>>) => number,
  options: StackUpOptions = {},
): ToleranceStackUpResult {
  const norms = variables.map(normalizeVariable);
  const nomMap: Record<string, number> = {};
  const meanMap: Record<string, number> = {};
  for (const v of norms) {
    nomMap[v.id] = v.nominal;
    meanMap[v.id] = v.mean;
  }

  // An unavailable measurement is neither a pass nor a fail. Reject the
  // analysis rather than returning a yield based on an incomplete sample.
  const requireFinite = (value: number, stage: string): number => {
    if (!Number.isFinite(value)) {
      throw new RangeError(`3D tolerance stack-up: non-finite measurement at ${stage}`);
    }
    return value;
  };
  const nominal = requireFinite(measure(nomMap), 'nominal pose');
  const meanAtCenter = requireFinite(measure(meanMap), 'mean pose');
  const eps = Math.max(1e-9, options.sensitivityStep ?? 1e-5);

  const sensitivities: number[] = [];
  const nonlinMeanShifts: number[] = [];
  const nonlinVars: number[] = [];
  const workMap: Record<string, number> = { ...meanMap };
  const SQRT_2_OVER_PI = Math.sqrt(2 / Math.PI);
  const HALF_NORMAL_VAR_FACTOR = 1 - 2 / Math.PI;

  for (const v of norms) {
    const base = meanMap[v.id];
    const h = Math.max(eps, v.halfTol * 1e-3);
    workMap[v.id] = base + h;
    const fPlus = requireFinite(measure(workMap), `positive sensitivity probe for "${v.id}"`);
    workMap[v.id] = base - h;
    const fMinus = requireFinite(measure(workMap), `negative sensitivity probe for "${v.id}"`);
    workMap[v.id] = base;
    const s = (fPlus - fMinus) / (2 * h);
    sensitivities.push(s);

    // Detect second-order curvature or V-shaped cusps (e.g. hypot / |x| at stationary points)
    // using the symmetric second-difference dy1 = 0.5*(fPlus + fMinus) - meanAtCenter.
    const dy1 = 0.5 * (fPlus + fMinus) - meanAtCenter;
    const scaleRef = Math.max(1, Math.abs(meanAtCenter), Math.abs(fPlus - fMinus));
    if (v.sigma > 0 && Math.abs(dy1) > 1e-12 * scaleRef) {
      // Distinguish O(h) cusp (ratio ~ 2) from smooth O(h^2) quadratic curvature (ratio ~ 4)
      const h2 = 2 * h;
      workMap[v.id] = base + h2;
      const fPlus2 = requireFinite(measure(workMap), `second-order positive probe for "${v.id}"`);
      workMap[v.id] = base - h2;
      const fMinus2 = requireFinite(measure(workMap), `second-order negative probe for "${v.id}"`);
      workMap[v.id] = base;
      const dy2 = 0.5 * (fPlus2 + fMinus2) - meanAtCenter;
      const ratio = dy2 / dy1;
      if (Number.isFinite(ratio) && ratio > 0 && ratio < 3.0) {
        // Cusp f(base + dx) ≈ f(base) + s*dx + k*|dx| -> half-normal moments
        const k = dy1 / h;
        nonlinMeanShifts.push(k * v.sigma * SQRT_2_OVER_PI);
        nonlinVars.push(k * k * v.sigma * v.sigma * HALF_NORMAL_VAR_FACTOR);
      } else {
        // Smooth curvature f(base + dx) ≈ f(base) + s*dx + 0.5*f''*dx^2 -> second-order Taylor moments
        const f2 = (2 * dy1) / (h * h);
        const shift = 0.5 * f2 * v.sigma * v.sigma;
        nonlinMeanShifts.push(shift);
        nonlinVars.push(2 * shift * shift);
      }
    } else {
      nonlinMeanShifts.push(0);
      nonlinVars.push(0);
    }
  }

  // Sensitivity-signed nonlinear worst-case endpoints
  const wcMinMap: Record<string, number> = {};
  const wcMaxMap: Record<string, number> = {};
  let totalVar = 0;
  let rssMeanShift = 0;
  for (let i = 0; i < norms.length; i++) {
    const v = norms[i];
    const s = sensitivities[i];
    wcMinMap[v.id] = s >= 0 ? v.minVal : v.maxVal;
    wcMaxMap[v.id] = s >= 0 ? v.maxVal : v.minVal;
    totalVar += (s * v.sigma) ** 2 + nonlinVars[i];
    rssMeanShift += nonlinMeanShifts[i];
  }
  const rssMean = meanAtCenter + rssMeanShift;
  const fWcLow = requireFinite(measure(wcMinMap), 'lower tolerance endpoint');
  const fWcHigh = requireFinite(measure(wcMaxMap), 'upper tolerance endpoint');
  // An arbitrary measurement need not be monotonic. The nominal pose is always
  // in-domain; include the process mean only when it also lies in the input box.
  const evaluated = [fWcLow, fWcHigh, nominal];
  if (norms.every(v => v.mean >= v.minVal && v.mean <= v.maxVal)) evaluated.push(meanAtCenter);
  const wcMin = Math.min(...evaluated);
  const wcMax = Math.max(...evaluated);
  const wcHalfBand = 0.5 * (wcMax - wcMin);

  const sigma = Math.sqrt(totalVar);
  const modFactor = Math.max(1.0, options.modifiedRssFactor ?? 1.5);
  const threeSigmaHalfBand = 3 * sigma;
  const modifiedHalfBand = modFactor * threeSigmaHalfBand;

  const spec = options.spec;
  if (spec?.lsl !== undefined) assertFinite(spec.lsl, 'options.spec.lsl');
  if (spec?.usl !== undefined) assertFinite(spec.usl, 'options.spec.usl');
  if (spec?.lsl !== undefined && spec?.usl !== undefined && spec.lsl > spec.usl) {
    throw new RangeError(`options.spec.lsl (${spec.lsl}) must not exceed options.spec.usl (${spec.usl})`);
  }
  const hasSpecLimits = spec?.lsl !== undefined || spec?.usl !== undefined;
  const wcPasses: boolean | null = !hasSpecLimits
    ? null
    : (spec?.lsl === undefined || wcMin >= spec.lsl - 1e-12)
      && (spec?.usl === undefined || wcMax <= spec.usl + 1e-12);

  const capability = computeProcessCapability(rssMean, sigma, spec);

  const sampleCount = options.samples ?? 10_000;
  assertIntegerRange(sampleCount, 'options.samples', 0, MAX_MONTE_CARLO_SAMPLES);
  const histogramBins = options.histogramBins ?? 20;
  assertIntegerRange(histogramBins, 'options.histogramBins', 1, MAX_HISTOGRAM_BINS);
  if (options.modifiedRssFactor !== undefined) assertPositive(options.modifiedRssFactor, 'options.modifiedRssFactor');
  if (options.sensitivityStep !== undefined) assertPositive(options.sensitivityStep, 'options.sensitivityStep');
  const seed = options.seed ?? 0x51a7c0de;
  let monteCarlo: MonteCarloReport | null = null;
  if (sampleCount > 0) {
    const rng = mulberry32(seed);
    const results = new Float64Array(sampleCount);
    const sampleMap: Record<string, number> = {};
    for (let s = 0; s < sampleCount; s++) {
      for (let i = 0; i < norms.length; i++) {
        sampleMap[norms[i].id] = sampleVariable(norms[i], rng);
      }
      const value = measure(sampleMap);
      results[s] = Number.isFinite(value)
        ? value
        : requireFinite(value, `Monte Carlo trial ${s + 1} of ${results.length}`);
    }
    monteCarlo = buildMonteCarloReport(results, seed, spec, histogramBins);
  }

  const reports: ContributorSensitivityReport[] = norms.map((v, i) => {
    const s = sensitivities[i];
    const varContrib = (s * v.sigma) ** 2 + nonlinVars[i];
    return {
      id: v.id,
      name: v.name,
      gdtKind: v.gdtKind,
      nominal: v.nominal,
      mean: v.mean,
      halfTol: v.halfTol,
      sigma: v.sigma,
      sensitivity: s,
      worstCaseContribution: Math.abs(s) * v.halfTol,
      varianceContribution: varContrib,
      percentContribution: totalVar > 1e-30 ? (varContrib / totalVar) * 100 : 0,
    };
  });
  reports.sort((a, b) => b.percentContribution - a.percentContribution || b.worstCaseContribution - a.worstCaseContribution);

  return {
    nominal,
    mean: rssMean,
    worstCase: {
      coverage: 'sampled-nonlinear',
      min: wcMin,
      max: wcMax,
      halfBand: wcHalfBand,
      passesSpec: wcPasses === false ? false : null,
    },
    rss: {
      sigma,
      threeSigmaHalfBand,
      min3Sigma: rssMean - threeSigmaHalfBand,
      max3Sigma: rssMean + threeSigmaHalfBand,
      modifiedRssFactor: modFactor,
      modifiedHalfBand,
      modifiedMin: rssMean - modifiedHalfBand,
      modifiedMax: rssMean + modifiedHalfBand,
      capability,
    },
    monteCarlo,
    contributors: reports,
  };
}

// ---- 3D Rigid Kinematic Chain Stack-Up Helper ----

function mulMat3(a: readonly number[], b: readonly number[]): number[] {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function eulerXyzToMat3(rx: number, ry: number, rz: number): number[] {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cy * cz, cz * sx * sy - cx * sz, cx * cz * sy + sx * sz,
    cy * sz, cx * cz + sx * sy * sz, cx * sy * sz - cz * sx,
    -sy, cy * sx, cx * cy,
  ];
}

/**
 * Evaluates a 3D tolerance chain of rigid links (translations + Euler XYZ rotations),
 * automatically creating tolerance variables for all non-zero linear and angular tolerances
 * and running full 3D Jacobian sensitivity + Monte Carlo stack-up analysis.
 */
export function analyzeKinematicChainStackUp3D(
  input: ChainStackUp3DInput,
  options: StackUpOptions = {},
): ToleranceStackUpResult {
  const variables: ToleranceVariable3D[] = [];
  const axes = ['x', 'y', 'z'] as const;

  for (const link of input.links) {
    const dist = link.distribution ?? 'normal';
    const cp = link.processCp ?? 1.0;
    for (let ai = 0; ai < 3; ai++) {
      const ax = axes[ai];
      const tTol = link.translationTol?.[ax];
      if (tTol && (tTol[0] > 0 || tTol[1] > 0)) {
        variables.push({
          id: `${link.id}.t${ax}`,
          name: `${link.id} translation ${ax.toUpperCase()}`,
          nominal: link.translation[ai],
          plusTol: tTol[0],
          minusTol: tTol[1],
          distribution: dist,
          processCp: cp,
          gdtKind: 'linear',
        });
      }
      const rTol = link.rotationTolRad?.[ax];
      if (rTol && (rTol[0] > 0 || rTol[1] > 0)) {
        variables.push({
          id: `${link.id}.r${ax}`,
          name: `${link.id} rotation ${ax.toUpperCase()}`,
          nominal: link.rotationRad?.[ai] ?? 0,
          plusTol: rTol[0],
          minusTol: rTol[1],
          distribution: dist,
          processCp: cp,
          gdtKind: 'angular',
        });
      }
    }
  }

  let unitAxis: ToleranceVec3 | null = null;
  if (input.measureAxis) {
    const len = Math.hypot(input.measureAxis[0], input.measureAxis[1], input.measureAxis[2]);
    if (len > 1e-12) {
      unitAxis = [input.measureAxis[0] / len, input.measureAxis[1] / len, input.measureAxis[2] / len];
    }
  }
  const refPt: ToleranceVec3 = input.referencePoint ?? [0, 0, 0];

  const measure = (vals: Readonly<Record<string, number>>): number => {
    let px = 0, py = 0, pz = 0;
    let R = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (const link of input.links) {
      const dx = vals[`${link.id}.tx`] ?? link.translation[0];
      const dy = vals[`${link.id}.ty`] ?? link.translation[1];
      const dz = vals[`${link.id}.tz`] ?? link.translation[2];
      // Transform translation by current accumulated frame R
      px += R[0] * dx + R[1] * dy + R[2] * dz;
      py += R[3] * dx + R[4] * dy + R[5] * dz;
      pz += R[6] * dx + R[7] * dy + R[8] * dz;

      const rx = vals[`${link.id}.rx`] ?? link.rotationRad?.[0] ?? 0;
      const ry = vals[`${link.id}.ry`] ?? link.rotationRad?.[1] ?? 0;
      const rz = vals[`${link.id}.rz`] ?? link.rotationRad?.[2] ?? 0;
      if (rx !== 0 || ry !== 0 || rz !== 0) {
        R = mulMat3(R, eulerXyzToMat3(rx, ry, rz));
      }
    }
    const vx = px - refPt[0];
    const vy = py - refPt[1];
    const vz = pz - refPt[2];
    if (unitAxis) {
      return vx * unitAxis[0] + vy * unitAxis[1] + vz * unitAxis[2];
    }
    return Math.hypot(vx, vy, vz);
  };

  return analyzeToleranceStackUp3D(variables, measure, options);
}

// ---- Cost-Optimal Tolerance Allocation (Lagrange Multiplier) & Monte Carlo / Pareto SVG ----

export interface ToleranceAllocationItem extends ToleranceContributor1D {
  /** Relative machining cost weight `c_i` in `Cost = sum(c_i / t_i^2)` (default: 1.0). */
  readonly costWeight?: number;
  readonly minHalfTolMM?: number;
  readonly maxHalfTolMM?: number;
}

export interface AllocatedToleranceItem {
  readonly id: string;
  readonly name: string;
  readonly originalHalfTolMM: number;
  readonly allocatedHalfTolMM: number;
  readonly action: 'tighten' | 'relax' | 'keep';
  readonly costBefore: number;
  readonly costAfter: number;
}

export interface ToleranceAllocationResult {
  readonly targetCpk: number;
  readonly achievedCpk: number;
  readonly totalCostBefore: number;
  readonly totalCostAfter: number;
  readonly costChangePct: number;
  readonly items: readonly AllocatedToleranceItem[];
  readonly allocatedContributors: readonly ToleranceContributor1D[];
}

/**
 * Computes Cost-Optimal Tolerance Allocation via closed-form Lagrange multipliers minimizing
 * `C(t) = sum(c_i / t_i^2)` subject to achieving `targetCpk` within `[spec.lsl, spec.usl]`.
 */
export function optimizeToleranceAllocation(
  items: readonly ToleranceAllocationItem[],
  spec: ToleranceSpecLimits,
  targetCpk = 1.67,
): ToleranceAllocationResult {
  if (items.length === 0) throw new RangeError('optimizeToleranceAllocation requires at least one item');
  if (spec.lsl === undefined || spec.usl === undefined || !(spec.usl > spec.lsl)) {
    throw new RangeError('optimizeToleranceAllocation requires finite lsl < usl');
  }
  if (!(targetCpk > 0 && Number.isFinite(targetCpk))) {
    throw new RangeError('optimizeToleranceAllocation requires positive finite targetCpk');
  }

  const base = analyzeToleranceStackUp1D(items, { spec, samples: 0 });
  const halfMargin = Math.min(base.mean - spec.lsl, spec.usl - base.mean);
  if (halfMargin <= 1e-6) {
    throw new RangeError('Assembly mean lies outside specification limits; recenter nominal first');
  }
  const targetSigma = halfMargin / (3 * targetCpk);
  const targetVar = targetSigma * targetSigma;

  // For Cost = sum(c_i / t_i^2) s.t. sum(a_i * t_i^2) = targetVar where a_i matches normalizeVariable:
  //   uniform: a_i = s_i^2 / 3; triangular: a_i = s_i^2 / 6; normal: a_i = (s_i / (3 * Cp_i))^2.
  // Optimal free t_i^2 = remVar * sqrt(c_i / a_i) / sum_{j free}(sqrt(c_j * a_j)).
  const aCoeffs = items.map(it => {
    const s = Math.abs(it.sensitivity ?? 1);
    const dist: ToleranceDistribution = it.distribution ?? 'normal';
    if (dist === 'uniform') return (s * s) / 3;
    if (dist === 'triangular') return (s * s) / 6;
    const cp = Math.max(1e-6, it.processCp ?? 1.0);
    return (s / (3 * cp)) ** 2;
  });
  const cWeights = items.map(it => Math.max(0.05, it.costWeight ?? 1.0));
  const loBounds = items.map(it => it.minHalfTolMM ?? 0.005);
  const hiBounds = items.map(it => it.maxHalfTolMM ?? 0.5);
  const allocHalfTols = new Array<number>(items.length).fill(0);
  const fixed = new Uint8Array(items.length);

  // Zero-sensitivity contributors cannot affect variance -> relax to maxHalfTolMM
  for (let i = 0; i < items.length; i++) {
    if (aCoeffs[i] <= 1e-18) {
      allocHalfTols[i] = hiBounds[i];
      fixed[i] = 1;
    }
  }

  // Active-set Lagrange iteration until all free variables satisfy [lo, hi]
  for (let iter = 0; iter <= items.length; iter++) {
    let fixedVar = 0;
    let denom = 0;
    let freeCount = 0;
    for (let i = 0; i < items.length; i++) {
      if (fixed[i]) {
        fixedVar += aCoeffs[i] * allocHalfTols[i] * allocHalfTols[i];
      } else {
        denom += Math.sqrt(cWeights[i] * aCoeffs[i]);
        freeCount++;
      }
    }
    if (freeCount === 0 || denom <= 1e-18) break;
    const remVar = targetVar - fixedVar;
    if (remVar <= 1e-18) {
      for (let i = 0; i < items.length; i++) {
        if (!fixed[i]) {
          allocHalfTols[i] = loBounds[i];
          fixed[i] = 1;
        }
      }
      break;
    }
    let anyClamped = false;
    for (let i = 0; i < items.length; i++) {
      if (fixed[i]) continue;
      const rawT = Math.sqrt((remVar * Math.sqrt(cWeights[i] / aCoeffs[i])) / denom);
      if (rawT < loBounds[i]) {
        allocHalfTols[i] = loBounds[i];
        fixed[i] = 1;
        anyClamped = true;
      } else if (rawT > hiBounds[i]) {
        allocHalfTols[i] = hiBounds[i];
        fixed[i] = 1;
        anyClamped = true;
      } else {
        allocHalfTols[i] = rawT;
      }
    }
    if (!anyClamped) break;
  }

  let totalCostBefore = 0;
  let totalCostAfter = 0;
  const resultItems: AllocatedToleranceItem[] = [];
  const allocatedContributors: ToleranceContributor1D[] = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const origT = Math.max(1e-4, 0.5 * (it.plusTol + it.minusTol));
    const newT = +allocHalfTols[i].toFixed(4);
    const cBefore = cWeights[i] / (origT * origT);
    const cAfter = cWeights[i] / (newT * newT);
    totalCostBefore += cBefore;
    totalCostAfter += cAfter;
    const action: AllocatedToleranceItem['action'] =
      newT < origT * 0.97 ? 'tighten' : newT > origT * 1.03 ? 'relax' : 'keep';
    resultItems.push({
      id: it.id,
      name: it.name ?? it.id,
      originalHalfTolMM: +origT.toFixed(4),
      allocatedHalfTolMM: newT,
      action,
      costBefore: +cBefore.toFixed(1),
      costAfter: +cAfter.toFixed(1),
    });
    // Preserve original tolerance midpoint (nominal + deltaMid) so asymmetric bilateral tolerances
    // do not shift the assembly mean outside [lsl, usl].
    const deltaMid = 0.5 * (it.plusTol - it.minusTol);
    if (Math.abs(deltaMid) <= newT + 1e-12) {
      allocatedContributors.push({
        ...it,
        plusTol: Math.max(0, +(newT + deltaMid).toFixed(6)),
        minusTol: Math.max(0, +(newT - deltaMid).toFixed(6)),
      });
    } else {
      allocatedContributors.push({
        ...it,
        nominal: +(it.nominal + deltaMid).toFixed(6),
        plusTol: newT,
        minusTol: newT,
      });
    }
  }

  const after = analyzeToleranceStackUp1D(allocatedContributors, { spec, samples: 0 });
  const costChangePct = totalCostBefore > 1e-9
    ? +(((totalCostAfter - totalCostBefore) / totalCostBefore) * 100).toFixed(1)
    : 0;

  return {
    targetCpk,
    achievedCpk: +(after.rss.capability.cpk ?? 0).toFixed(3),
    totalCostBefore: +totalCostBefore.toFixed(1),
    totalCostAfter: +totalCostAfter.toFixed(1),
    costChangePct,
    items: resultItems,
    allocatedContributors,
  };
}

/**
 * Renders a Monte Carlo Distribution Histogram + LSL/USL Spec Limits + Pareto Contributor SVG.
 */
export function renderToleranceHistogramSvg(
  result: ToleranceStackUpResult,
  spec: ToleranceSpecLimits,
  label = '3D TOLERANCE STACK-UP',
): string {
  const W = 490, H = 225;
  const mc = result.monteCarlo;
  const bins = mc?.histogram ?? [];
  const maxFreq = Math.max(1e-6, ...bins.map(b => b.frequency));

  const chartX = 16, chartY = 36, chartW = 264, chartH = 136;
  const minX = Math.min(spec.lsl ?? result.worstCase.min, mc?.min ?? result.worstCase.min) - 0.02;
  const maxX = Math.max(spec.usl ?? result.worstCase.max, mc?.max ?? result.worstCase.max) + 0.02;
  const spanX = Math.max(1e-6, maxX - minX);
  const mapX = (v: number) => chartX + ((v - minX) / spanX) * chartW;

  const bars = bins.map(b => {
    const x0 = mapX(b.min);
    const x1 = mapX(b.max);
    const bw = Math.max(2, x1 - x0 - 1);
    const bh = (b.frequency / maxFreq) * (chartH - 10);
    const mid = 0.5 * (b.min + b.max);
    const out = (spec.lsl !== undefined && mid < spec.lsl) || (spec.usl !== undefined && mid > spec.usl);
    const fill = out ? '#ef4444' : '#38bdf8';
    return `<rect x="${x0.toFixed(1)}" y="${(chartY + chartH - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1" fill="${fill}" opacity="0.85"/>`;
  }).join('');

  const specLines: string[] = [];
  if (spec.lsl !== undefined) {
    const lx = mapX(spec.lsl);
    specLines.push(
      `<line x1="${lx.toFixed(1)}" y1="${chartY}" x2="${lx.toFixed(1)}" y2="${chartY + chartH}" stroke="#f87171" stroke-width="1.5" stroke-dasharray="4,2"/>`,
      `<text x="${lx.toFixed(1)}" y="${chartY + chartH + 12}" fill="#fca5a5" font-family="monospace" font-size="8" text-anchor="middle">LSL ${spec.lsl}</text>`,
    );
  }
  if (spec.usl !== undefined) {
    const ux = mapX(spec.usl);
    specLines.push(
      `<line x1="${ux.toFixed(1)}" y1="${chartY}" x2="${ux.toFixed(1)}" y2="${chartY + chartH}" stroke="#f87171" stroke-width="1.5" stroke-dasharray="4,2"/>`,
      `<text x="${ux.toFixed(1)}" y="${chartY + chartH + 12}" fill="#fca5a5" font-family="monospace" font-size="8" text-anchor="middle">USL ${spec.usl}</text>`,
    );
  }

  // Right side: Top-4 Pareto contributors
  const paretoX = 296;
  const topContribs = result.contributors.slice(0, 4);
  const paretoRows = topContribs.map((c, idx) => {
    const y = 52 + idx * 32;
    const barLen = Math.max(4, (c.percentContribution / 100) * 172);
    const color = idx === 0 ? '#f59e0b' : idx === 1 ? '#38bdf8' : '#22c55e';
    return [
      `<text x="${paretoX}" y="${y}" fill="#e2e8f0" font-family="monospace" font-size="8.5">${c.name.slice(0, 18)} (${c.percentContribution.toFixed(1)}%)</text>`,
      `<rect x="${paretoX}" y="${y + 4}" width="176" height="9" rx="2" fill="#1e293b"/>`,
      `<rect x="${paretoX}" y="${y + 4}" width="${barLen.toFixed(1)}" height="9" rx="2" fill="${color}"/>`,
    ].join('');
  }).join('');

  const cpk = result.rss.capability.cpk ?? 0;
  const yieldPct = ((mc?.empiricalYieldRate ?? result.rss.capability.yieldRate) * 100).toFixed(3);
  const ppm = Math.round(mc?.empiricalDefectRatePPM ?? result.rss.capability.defectRatePPM);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="14" y="19" fill="#f8fafc" font-family="monospace" font-size="10.5" font-weight="bold">${label} · N=${(mc?.sampleCount ?? 0).toLocaleString()} · Cpk=${cpk.toFixed(2)} · Yield ${yieldPct}%</text>`,
    `<rect x="${chartX}" y="${chartY}" width="${chartW}" height="${chartH}" fill="#111827" stroke="#334155" stroke-width="1"/>`,
    bars,
    ...specLines,
    `<text x="${paretoX}" y="38" fill="#cbd5e1" font-family="monospace" font-size="9" font-weight="bold">PARETO VARIANCE CONTRIBUTION</text>`,
    paretoRows,
    `<text x="14" y="${H - 8}" fill="#94a3b8" font-family="monospace" font-size="8.5">Nom ${result.nominal.toFixed(3)} mm · RSS σ=${result.rss.sigma.toFixed(4)} mm · WC [${result.worstCase.min.toFixed(3)}, ${result.worstCase.max.toFixed(3)}] · ${ppm} PPM</text>`,
    `</svg>`,
  ].join('');
}
