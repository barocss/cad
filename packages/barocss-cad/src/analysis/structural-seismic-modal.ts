/**
 * Wave 30 Item 2 (#2435): ASCE 7 Seismic Base Shear & Multi-Mode SRSS / CQC Combination.
 *
 * Implements ASCE 7-22 Ch. 12 Equivalent Lateral Force (ELF) and Chopra Dynamics of Structures:
 *   - Seismic response coefficient C_s (plateau, 1/T, 1/T^2, and code minimum bounds)
 *   - Base shear V = C_s * W and vertical story force distribution F_x = C_vx * V
 *   - Cumulative story shears and base overturning moment M_OT
 *   - Rayleigh quotient fundamental period T_R
 *   - ABSSUM, SRSS, and Der Kiureghian (1981) CQC cross-modal seismic response combination
 */

const G0 = 9.80665;

export interface SeismicStoryInput {
  readonly label?: string;
  /** Story height above base (m, strictly positive). */
  readonly elevationM: number;
  /** Seismic dead weight assigned to story (kN, strictly positive). */
  readonly weightKN: number;
}

export interface Asce7ElfInput {
  /** Design spectral acceleration parameter at short periods S_DS (g). */
  readonly sds: number;
  /** Design spectral acceleration parameter at 1-second period S_D1 (g). */
  readonly sd1: number;
  /** Long-period transition period T_L (s, default 8.0). */
  readonly longPeriodTlSec?: number;
  /** Response modification coefficient R (e.g. 3..8). */
  readonly responseModFactorR: number;
  /** Seismic importance factor I_e (default 1.0). */
  readonly importanceFactorIe?: number;
  /** Fundamental structural period T (s). */
  readonly fundamentalPeriodSec: number;
  /** Stories (ordered bottom-to-top or arbitrary; sorted internally by elevation). */
  readonly stories: readonly SeismicStoryInput[];
}

export interface SeismicStoryForceResult {
  readonly label: string;
  readonly elevationM: number;
  readonly weightKN: number;
  readonly distributionFactorCvx: number;
  readonly lateralForceKN: number;
  readonly cumulativeShearKN: number;
}

export interface Asce7ElfResult {
  readonly totalWeightKN: number;
  readonly seismicResponseCoeffCs: number;
  readonly baseShearKN: number;
  readonly verticalExponentK: number;
  readonly baseOverturningMomentKNM: number;
  readonly storyForces: readonly SeismicStoryForceResult[];
}

export interface RayleighStoryPoint {
  /** Story weight (kN). */
  readonly weightKN: number;
  /** Elastic lateral deflection under lateral force (m). */
  readonly deflectionM: number;
  /** Optional applied lateral force (kN, defaults to weightKN). */
  readonly lateralForceKN?: number;
}

export interface RayleighPeriodResult {
  readonly fundamentalPeriodSec: number;
  readonly fundamentalFrequencyHz: number;
  readonly circularFrequencyRadPerS: number;
}

export interface ModalResponseEntry {
  /** Natural modal frequency f_i (Hz, > 0). */
  readonly frequencyHz: number;
  /** Modal damping ratio zeta_i (0 < zeta < 1, e.g. 0.05). */
  readonly dampingRatio: number;
  /** Signed modal peak response r_i (e.g. shear, moment, or displacement). */
  readonly response: number;
}

export interface ModalCombinationResult {
  readonly abssum: number;
  readonly srss: number;
  readonly cqc: number;
  readonly maxOffDiagonalCorrelation: number;
  readonly correlationMatrix: readonly (readonly number[])[];
}

export function evaluateAsce7EquivalentLateralForce(input: Asce7ElfInput): Asce7ElfResult {
  if (input.sds < 0 || input.sd1 < 0) throw new Error('sds and sd1 must be >= 0');
  if (input.responseModFactorR <= 0) throw new Error('responseModFactorR must be positive');
  if (input.fundamentalPeriodSec <= 0) throw new Error('fundamentalPeriodSec must be positive');
  const tl = input.longPeriodTlSec ?? 8.0;
  const ie = input.importanceFactorIe ?? 1.0;
  if (tl <= 0 || ie <= 0) throw new Error('longPeriodTlSec and importanceFactorIe must be positive');
  if (input.stories.length === 0) throw new Error('stories must contain at least one story');

  const sorted = [...input.stories]
    .map((s, idx) => {
      if (s.elevationM <= 0 || s.weightKN <= 0) {
        throw new Error(`story ${idx}: elevationM and weightKN must be positive`);
      }
      return {
        label: s.label ?? `Level ${idx + 1}`,
        elevationM: s.elevationM,
        weightKN: s.weightKN,
      };
    })
    .sort((a, b) => a.elevationM - b.elevationM);

  const T = input.fundamentalPeriodSec;
  const rOverIe = input.responseModFactorR / ie;
  const csBase = input.sds / rOverIe;
  const csMax =
    T <= tl ? input.sd1 / (T * rOverIe) : (input.sd1 * tl) / (T * T * rOverIe);
  const csMin = Math.max(0.044 * input.sds * ie, 0.01);
  const seismicResponseCoeffCs = Math.max(csMin, Math.min(csBase, csMax));

  const totalWeightKN = sorted.reduce((acc, s) => acc + s.weightKN, 0);
  const baseShearKN = seismicResponseCoeffCs * totalWeightKN;

  // Vertical distribution exponent k (ASCE 7 §12.8.3)
  const verticalExponentK = T <= 0.5 ? 1.0 : T >= 2.5 ? 2.0 : 1.0 + 0.5 * (T - 0.5);

  const weightedHeights = sorted.map((s) => s.weightKN * Math.pow(s.elevationM, verticalExponentK));
  const sumWhk = weightedHeights.reduce((a, b) => a + b, 0);

  const forces = sorted.map((s, i) => {
    const cvx = weightedHeights[i]! / sumWhk;
    return {
      ...s,
      distributionFactorCvx: cvx,
      lateralForceKN: cvx * baseShearKN,
    };
  });

  // Cumulative shear from top down
  const cumShear = new Array<number>(forces.length).fill(0);
  let running = 0;
  for (let i = forces.length - 1; i >= 0; i--) {
    running += forces[i]!.lateralForceKN;
    cumShear[i] = running;
  }

  const storyForces: SeismicStoryForceResult[] = forces.map((f, i) => ({
    label: f.label,
    elevationM: f.elevationM,
    weightKN: f.weightKN,
    distributionFactorCvx: f.distributionFactorCvx,
    lateralForceKN: f.lateralForceKN,
    cumulativeShearKN: cumShear[i]!,
  }));

  const baseOverturningMomentKNM = storyForces.reduce(
    (acc, s) => acc + s.lateralForceKN * s.elevationM,
    0,
  );

  return {
    totalWeightKN,
    seismicResponseCoeffCs,
    baseShearKN,
    verticalExponentK,
    baseOverturningMomentKNM,
    storyForces,
  };
}

export function computeRayleighPeriod(
  points: readonly RayleighStoryPoint[],
): RayleighPeriodResult {
  if (points.length === 0) throw new Error('points must not be empty');
  let num = 0;
  let den = 0;
  for (const p of points) {
    if (p.weightKN <= 0 || p.deflectionM < 0) {
      throw new Error('weightKN must be positive and deflectionM >= 0');
    }
    const f = p.lateralForceKN ?? p.weightKN;
    num += p.weightKN * p.deflectionM * p.deflectionM;
    den += f * p.deflectionM;
  }
  if (den <= 0 || num <= 0) {
    throw new Error('deflections and forces must produce positive Rayleigh quotient');
  }
  const fundamentalPeriodSec = 2 * Math.PI * Math.sqrt(num / (G0 * den));
  const fundamentalFrequencyHz = 1 / fundamentalPeriodSec;
  const circularFrequencyRadPerS = 2 * Math.PI * fundamentalFrequencyHz;
  return {
    fundamentalPeriodSec,
    fundamentalFrequencyHz,
    circularFrequencyRadPerS,
  };
}

/** Der Kiureghian (1981) cross-modal correlation coefficient rho_ij. */
export function cqcCorrelationCoefficient(
  freqI: number,
  freqJ: number,
  zetaI: number,
  zetaJ: number,
): number {
  if (freqI <= 0 || freqJ <= 0) throw new Error('frequencies must be positive');
  if (zetaI <= 0 || zetaI >= 1 || zetaJ <= 0 || zetaJ >= 1) {
    throw new Error('damping ratios must be in (0, 1)');
  }
  const beta = freqJ / freqI;
  const num =
    8 * Math.sqrt(zetaI * zetaJ) * (zetaI + beta * zetaJ) * Math.pow(beta, 1.5);
  const oneMinusB2 = 1 - beta * beta;
  const den =
    oneMinusB2 * oneMinusB2 +
    4 * zetaI * zetaJ * beta * (1 + beta * beta) +
    4 * (zetaI * zetaI + zetaJ * zetaJ) * beta * beta;
  return num / den;
}

export function combineModalResponses(
  modes: readonly ModalResponseEntry[],
): ModalCombinationResult {
  if (modes.length === 0) throw new Error('modes must not be empty');
  const n = modes.length;
  let abssum = 0;
  let sumSq = 0;
  for (const m of modes) {
    abssum += Math.abs(m.response);
    sumSq += m.response * m.response;
  }
  const srss = Math.sqrt(sumSq);

  const matrix: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  let cqcSum = 0;
  let maxOffDiag = 0;
  for (let i = 0; i < n; i++) {
    const mi = modes[i]!;
    for (let j = 0; j < n; j++) {
      const mj = modes[j]!;
      const rho =
        i === j
          ? 1
          : cqcCorrelationCoefficient(mi.frequencyHz, mj.frequencyHz, mi.dampingRatio, mj.dampingRatio);
      matrix[i]![j] = rho;
      if (i !== j && rho > maxOffDiag) maxOffDiag = rho;
      cqcSum += rho * mi.response * mj.response;
    }
  }
  const cqc = Math.sqrt(Math.max(0, cqcSum));

  return {
    abssum,
    srss,
    cqc,
    maxOffDiagonalCorrelation: maxOffDiag,
    correlationMatrix: matrix,
  };
}
