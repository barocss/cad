import { assertPositive } from '../internal/validation.js';
/**
 * AISC Design Guide 7 / CMAA Overhead Bridge Crane Runway Girder Analysis
 *
 * Benchmarks industrial structural steel CAE suites (STAAD.Pro, Tekla Structural Designer,
 * AISC Design Guide 7) for simply supported overhead crane runway girders:
 *  - Exact Eddy's influence-line theorem for moving two-wheel crane trolley/bridge loads
 *    (maximum vertical bending moment M_x,max and exact critical wheel placement)
 *  - Maximum end support vertical shear V_max with crane vertical impact factor (10% - 25%)
 *  - Lateral cab/pendant trolley side-thrust (AISC/ASCE 7: 20% of lifted load + trolley weight)
 *    and longitudinal crane bumper/braking tractive force (10% of max wheel loads)
 *  - Biaxial bending stress interaction (f_bx / F_bx + f_by / F_by) with top-flange lateral sharing
 *  - Vertical deflection ratio (L/600, L/800, L/1000) and horizontal deflection ratio (L/400) checks
 */

export type CraneServiceClass = 'pendant-light' | 'cab-standard' | 'heavy-steel-mill';

export interface CraneRunwayGirderInput {
  /** Simply supported girder span length L (m). */
  readonly spanM: number;
  /** Maximum unfactored static vertical load per crane wheel P_w (kN). */
  readonly maxStaticWheelLoadKN: number;
  /** Center-to-center spacing between adjacent crane bridge wheels a (m). */
  readonly wheelSpacingM: number;
  /** Rated lifted hoist capacity (kN). */
  readonly ratedCapacityKN: number;
  /** Trolley + hoist dead weight (kN). */
  readonly trolleyWeightKN: number;
  /** Total number of bridge wheels on the runway girder (2 or 4; defaults to 2 per end truck). */
  readonly wheelsOnGirder?: 2 | 4;
  /** Crane service class (sets default vertical impact & vertical deflection limit). */
  readonly serviceClass?: CraneServiceClass;
  /** Optional vertical impact factor override (e.g. 0.25 for cab-operated, 0.10 for pendant). */
  readonly verticalImpactFactor?: number;
  /** Girder + rail self-weight distributed load w_dl (kN/m, defaults to 0). */
  readonly girderSelfWeightKNPerM?: number;
  /** Strong-axis moment of inertia I_x (mm^4). */
  readonly momentOfInertiaIxMM4: number;
  /** Strong-axis section modulus S_x (mm^3). */
  readonly sectionModulusSxMM3: number;
  /** Top-flange (plus cap channel if present) weak-axis moment of inertia I_y,top (mm^4). */
  readonly topFlangeInertiaIyMM4: number;
  /** Top-flange weak-axis section modulus S_y,top (mm^3). */
  readonly topFlangeModulusSyMM3: number;
  /** Steel Young's modulus E (MPa, defaults to 200,000 MPa). */
  readonly elasticModulusMPa?: number;
  /** Steel yield strength F_y (MPa, defaults to 345 MPa / A992). */
  readonly yieldStrengthMPa?: number;
}

export interface CraneRunwayGirderResult {
  readonly verticalImpactFactor: number;
  readonly wheelLoadWithImpactKN: number;
  /** Lateral horizontal force per wheel H_L (kN) from 20% of (lifted load + trolley). */
  readonly lateralForcePerWheelKN: number;
  /** Longitudinal braking/tractive force along runway rail (kN). */
  readonly longitudinalTractiveForceKN: number;
  /** Maximum live-load vertical bending moment (including impact) M_x,live (kN*m). */
  readonly maxLiveMomentXKNM: number;
  /** Dead-load midspan moment M_x,dl (kN*m). */
  readonly deadLoadMomentXKNM: number;
  /** Governing total strong-axis moment M_x,total (kN*m). */
  readonly totalMomentXKNM: number;
  /** Distance from left support to critical wheel producing max bending moment (m). */
  readonly criticalWheelPositionM: number;
  /** Maximum vertical support reaction / shear (live with impact + dead, kN). */
  readonly maxSupportShearKN: number;
  /** Maximum weak-axis lateral bending moment on top flange M_y (kN*m). */
  readonly maxLateralMomentYKNM: number;
  /** Strong-axis bending stress f_bx (MPa). */
  readonly bendingStressXMPa: number;
  /** Top-flange weak-axis bending stress f_by (MPa). */
  readonly bendingStressYMPa: number;
  /** Combined ASD biaxial stress interaction ratio (<= 1.0 passing against 0.66*Fy). */
  readonly biaxialInteractionRatio: number;
  /** Maximum unfactored live-load vertical deflection (mm). */
  readonly verticalDeflectionMM: number;
  /** Achieved vertical deflection span ratio L / delta_v (e.g. 850 means L/850). */
  readonly verticalDeflectionSpanRatio: number;
  /** Required vertical deflection denominator (600, 800, or 1000). */
  readonly requiredVerticalSpanRatio: number;
  /** Maximum lateral top-flange horizontal deflection (mm). */
  readonly horizontalDeflectionMM: number;
  /** Achieved horizontal deflection span ratio L / delta_h (required >= 400). */
  readonly horizontalDeflectionSpanRatio: number;
  readonly stressAcceptable: boolean;
  readonly verticalDeflectionAcceptable: boolean;
  readonly horizontalDeflectionAcceptable: boolean;
  readonly overallCompliant: boolean;
}

/**
 * Exact Eddy's theorem maximum bending moment for two equal moving point loads P separated by
 * spacing a on a simply supported span L (plus single-load fallback when a >= 0.5858*L).
 */
export function computeTwoWheelMaxMoment(
  spanM: number,
  wheelLoadKN: number,
  wheelSpacingM: number,
): { readonly maxMomentKNM: number; readonly criticalWheelPosM: number; readonly bothWheelsOnSpan: boolean } {
  assertPositive(spanM, 'spanM');
  assertPositive(wheelLoadKN, 'wheelLoadKN');
  assertPositive(wheelSpacingM, 'wheelSpacingM');

  // Single wheel centered at L/2: M_1 = P * L / 4
  const mSingle = (wheelLoadKN * spanM) / 4;

  // Two equal wheels spaced by a: resultant R = 2P lies at a/2 from each wheel.
  // Eddy's theorem: place center of span halfway between resultant and one wheel ->
  // critical wheel sits at x = L/2 - a/4 from left support (if second wheel at x + a <= L, i.e., a <= 2L/3).
  // M_2 = (P / (2 * L)) * (L - a/2)^2. M_2 > M_1 whenever a < (2 - sqrt(2)) * L ≈ 0.585786 * L.
  const thresholdA = (2 - Math.SQRT2) * spanM;
  if (wheelSpacingM < thresholdA) {
    const mTwo = (wheelLoadKN / (2 * spanM)) * Math.pow(spanM - wheelSpacingM / 2, 2);
    return {
      maxMomentKNM: mTwo,
      criticalWheelPosM: spanM / 2 - wheelSpacingM / 4,
      bothWheelsOnSpan: true,
    };
  }
  return {
    maxMomentKNM: mSingle,
    criticalWheelPosM: spanM / 2,
    bothWheelsOnSpan: false,
  };
}

/**
 * Exact midspan/peak elastic deflection of a simply supported beam under symmetric or
 * two-wheel moving loads (evaluates exact closed-form superposition for 2 equal point loads
 * placed symmetrically about midspan at x1 = (L - a)/2 and x2 = (L + a)/2, or 1 load at L/2).
 */
export function computeTwoWheelMaxDeflectionMM(
  spanM: number,
  wheelLoadKN: number,
  wheelSpacingM: number,
  elasticModulusMPa: number,
  inertiaMM4: number,
): number {
  const L = spanM * 1000; // mm
  const a = wheelSpacingM * 1000; // mm
  const P = wheelLoadKN * 1000; // N
  const EI = elasticModulusMPa * inertiaMM4; // N*mm^2

  // Single centered load deflection: P*L^3 / (48*E*I)
  const deflSingle = (P * Math.pow(L, 3)) / (48 * EI);
  if (a >= L) {
    return deflSingle;
  }
  // Two equal loads symmetric at distance c = (L - a)/2 from each support:
  // delta_mid = P * c * (3*L^2 - 4*c^2) / (24 * E * I)
  const c = 0.5 * (L - a);
  const deflTwo = (P * c * (3 * L * L - 4 * c * c)) / (24 * EI);
  return Math.max(deflSingle, deflTwo);
}

function buildWheelOffsets(wheelsOnGirder: 2 | 4, wheelSpacingM: number): readonly number[] {
  if (wheelsOnGirder === 2) return [0, wheelSpacingM];
  return [0, wheelSpacingM, 2 * wheelSpacingM, 3 * wheelSpacingM];
}

/**
 * Exact combined live + dead maximum bending moment for N equal moving point loads at
 * fixed relative offsets `offsets` plus uniform dead load `deadLoadKNPerM` on span `spanM`.
 * Maximizes M_live(x_k; s) + M_dead(x_k) in closed form across all on-span wheel subsets
 * and target wheels, bounded below by the empty midspan dead-load moment w_dl * L^2 / 8.
 */
function computeMultiWheelMaxCombinedMoment(
  spanM: number,
  wheelLoadKN: number,
  offsets: readonly number[],
  deadLoadKNPerM: number,
): { readonly totalMomentKNM: number; readonly criticalWheelPosM: number } {
  const n = offsets.length;
  let bestTotalMoment = (deadLoadKNPerM * spanM * spanM) / 8;
  let bestCritPos = spanM / 2;

  const evalCombinedAt = (shift: number, targetIdx: number): number => {
    const xTarget = shift + offsets[targetIdx];
    if (!(xTarget > 0 && xTarget < spanM)) return 0;
    let mLive = 0;
    for (let j = 0; j < n; j++) {
      const xj = shift + offsets[j];
      if (xj <= 0 || xj >= spanM) continue;
      mLive += xj <= xTarget
        ? wheelLoadKN * xj * (spanM - xTarget) / spanM
        : wheelLoadKN * xTarget * (spanM - xj) / spanM;
    }
    const mDead = 0.5 * deadLoadKNPerM * xTarget * (spanM - xTarget);
    return mLive + mDead;
  };

  for (let start = 0; start < n; start++) {
    for (let end = start; end < n; end++) {
      const baseSpan = offsets[end] - offsets[start];
      if (baseSpan > spanM + 1e-12) continue;
      const count = end - start + 1;
      let sumRel = 0;
      for (let j = start; j <= end; j++) sumRel += offsets[j] - offsets[start];
      const dBar = sumRel / count;
      const sLo = Math.max(
        -offsets[start],
        end + 1 < n ? spanM - offsets[end + 1] : Number.NEGATIVE_INFINITY,
      );
      const sHi = Math.min(
        spanM - offsets[end],
        start > 0 ? -offsets[start - 1] : Number.POSITIVE_INFINITY,
      );
      if (sLo > sHi + 1e-12) continue;

      const coeffLive = (count * wheelLoadKN) / spanM;
      const denom = 2 * coeffLive + deadLoadKNPerM;

      for (let k = start; k <= end; k++) {
        const dk = offsets[k] - offsets[start];
        // Exact stationary point of M_live(x_k) + M_dead(x_k):
        // d/dx_k [ -(coeffLive + w/2) * x_k^2 + (coeffLive*(L + dk - dBar) + w*L/2) * x_k ] = 0
        const xOpt =
          denom > 0
            ? (coeffLive * (spanM + dk - dBar) + 0.5 * deadLoadKNPerM * spanM) / denom
            : 0.5 * spanM;
        const sOpt = xOpt - offsets[k];
        const candidates = [
          Math.max(sLo, Math.min(sHi, sOpt)),
          sLo,
          sHi,
        ];
        for (const s of candidates) {
          const mom = evalCombinedAt(s, k);
          if (mom > bestTotalMoment + 1e-12) {
            bestTotalMoment = mom;
            bestCritPos = s + offsets[k];
          }
        }
      }
    }
  }
  return { totalMomentKNM: bestTotalMoment, criticalWheelPosM: bestCritPos };
}

/**
 * Exact Eddy's influence-line maximum bending moment for N equal moving point loads at
 * fixed relative offsets `offsets` on a simply supported span `spanM`.
 */
function computeMultiWheelMaxMoment(
  spanM: number,
  wheelLoadKN: number,
  offsets: readonly number[],
): { readonly maxMomentKNM: number; readonly criticalWheelPosM: number } {
  const { totalMomentKNM, criticalWheelPosM } = computeMultiWheelMaxCombinedMoment(
    spanM,
    wheelLoadKN,
    offsets,
    0,
  );
  return { maxMomentKNM: totalMomentKNM, criticalWheelPosM };
}

/**
 * Exact maximum end support reaction / shear for N equal moving point loads on span `spanM`.
 */
function computeMultiWheelMaxShearKN(
  spanM: number,
  wheelLoadKN: number,
  offsets: readonly number[],
): number {
  let maxShear = 0;
  for (let start = 0; start < offsets.length; start++) {
    let shear = 0;
    for (let j = start; j < offsets.length; j++) {
      const x = offsets[j] - offsets[start];
      if (x >= 0 && x < spanM) {
        shear += wheelLoadKN * (1 - x / spanM);
      }
    }
    if (shear > maxShear) maxShear = shear;
  }
  return maxShear;
}

/**
 * Exact Euler-Bernoulli superposition peak elastic deflection (mm) for N equal moving point loads
 * placed symmetrically about midspan across every contiguous on-span wheel subset.
 */
function computeMultiWheelMaxDeflectionMM(
  spanM: number,
  wheelLoadKN: number,
  offsets: readonly number[],
  elasticModulusMPa: number,
  inertiaMM4: number,
): number {
  const L = spanM * 1000;
  const P = wheelLoadKN * 1000;
  const EI = elasticModulusMPa * inertiaMM4;
  const xMid = 0.5 * L;
  let maxDefl = 0;

  for (let m = 1; m <= offsets.length; m++) {
    const subSpanMM = (offsets[m - 1] - offsets[0]) * 1000;
    if (subSpanMM > L + 1e-9) continue;
    const shiftMM = 0.5 * (L - subSpanMM);
    let defl = 0;
    for (let j = 0; j < m; j++) {
      const aPos = shiftMM + (offsets[j] - offsets[0]) * 1000;
      if (aPos <= 0 || aPos >= L) continue;
      const bPos = L - aPos;
      if (xMid <= aPos) {
        defl += (P * bPos * xMid * (L * L - bPos * bPos - xMid * xMid)) / (6 * L * EI);
      } else {
        defl += (P * aPos * (L - xMid) * (L * L - aPos * aPos - (L - xMid) * (L - xMid))) / (6 * L * EI);
      }
    }
    if (defl > maxDefl) maxDefl = defl;
  }
  return maxDefl;
}

/**
 * Performs AISC Design Guide 7 / CMAA structural check of a simply supported
 * overhead bridge crane runway girder under vertical, lateral, and longitudinal crane loads.
 */
export function analyzeCraneRunwayGirder(
  input: CraneRunwayGirderInput,
): CraneRunwayGirderResult {
  assertPositive(input.spanM, 'spanM');
  assertPositive(input.maxStaticWheelLoadKN, 'maxStaticWheelLoadKN');
  assertPositive(input.wheelSpacingM, 'wheelSpacingM');
  assertPositive(input.ratedCapacityKN, 'ratedCapacityKN');
  assertPositive(input.trolleyWeightKN, 'trolleyWeightKN');
  assertPositive(input.momentOfInertiaIxMM4, 'momentOfInertiaIxMM4');
  assertPositive(input.sectionModulusSxMM3, 'sectionModulusSxMM3');
  assertPositive(input.topFlangeInertiaIyMM4, 'topFlangeInertiaIyMM4');
  assertPositive(input.topFlangeModulusSyMM3, 'topFlangeModulusSyMM3');

  const service = input.serviceClass ?? 'cab-standard';
  const defaultImpact =
    service === 'pendant-light' ? 0.10 : service === 'heavy-steel-mill' ? 0.25 : 0.25;
  const requiredVerticalSpanRatio =
    service === 'pendant-light' ? 600 : service === 'heavy-steel-mill' ? 1000 : 800;

  const impact = input.verticalImpactFactor ?? defaultImpact;
  if (!Number.isFinite(impact) || impact < 0 || impact > 1) {
    throw new Error('verticalImpactFactor must be in [0, 1]');
  }

  const wDl = input.girderSelfWeightKNPerM ?? 0;
  if (!Number.isFinite(wDl) || wDl < 0) {
    throw new Error('girderSelfWeightKNPerM must be non-negative');
  }
  const E = input.elasticModulusMPa ?? 200000;
  const Fy = input.yieldStrengthMPa ?? 345;
  assertPositive(E, 'elasticModulusMPa');
  assertPositive(Fy, 'yieldStrengthMPa');

  const wheelsOnGirder = input.wheelsOnGirder ?? 2;
  if (wheelsOnGirder !== 2 && wheelsOnGirder !== 4) {
    throw new Error(`wheelsOnGirder must be 2 or 4 (got ${String(wheelsOnGirder)})`);
  }
  const wheelOffsets = buildWheelOffsets(wheelsOnGirder, input.wheelSpacingM);
  const wheelLoadWithImpactKN = input.maxStaticWheelLoadKN * (1 + impact);

  // Lateral force per ASCE 7 / AISC DG7: 20% of (lifted load + trolley weight),
  // distributed equally among all bridge wheels (2 * wheelsOnGirder across both runway rails -> 50% on one girder)
  const totalLateralForceKN = 0.20 * (input.ratedCapacityKN + input.trolleyWeightKN);
  const lateralForcePerWheelKN = totalLateralForceKN / (2 * wheelsOnGirder);

  // Longitudinal braking/tractive force: 10% of max static wheel loads on girder
  const longitudinalTractiveForceKN = 0.10 * wheelsOnGirder * input.maxStaticWheelLoadKN;

  // Vertical bending moment (exact N-wheel Eddy's influence-line envelope for 2 or 4 wheels)
  const vertMom = wheelsOnGirder === 2
    ? computeTwoWheelMaxMoment(input.spanM, wheelLoadWithImpactKN, input.wheelSpacingM)
    : computeMultiWheelMaxMoment(input.spanM, wheelLoadWithImpactKN, wheelOffsets);
  const maxLiveMomentXKNM = vertMom.maxMomentKNM;
  const deadLoadMomentXKNM = (wDl * input.spanM * input.spanM) / 8;
  // Maximize combined M_live(x) + M_dead(x) across all valid wheel positions (never < deadLoadMomentXKNM)
  const combinedMom = computeMultiWheelMaxCombinedMoment(
    input.spanM,
    wheelLoadWithImpactKN,
    wheelOffsets,
    wDl,
  );
  const xCrit = combinedMom.criticalWheelPosM;
  const totalMomentXKNM = combinedMom.totalMomentKNM;

  // Maximum end reaction / shear across all on-span wheels
  const liveShearKN = computeMultiWheelMaxShearKN(input.spanM, wheelLoadWithImpactKN, wheelOffsets);
  const maxSupportShearKN = liveShearKN + 0.5 * wDl * input.spanM;

  // Lateral bending moment carried by top flange (no vertical impact applied to lateral force)
  const latMom = wheelsOnGirder === 2
    ? computeTwoWheelMaxMoment(input.spanM, lateralForcePerWheelKN, input.wheelSpacingM)
    : computeMultiWheelMaxMoment(input.spanM, lateralForcePerWheelKN, wheelOffsets);
  const maxLateralMomentYKNM = latMom.maxMomentKNM;

  // Bending stresses: M [kN*m] * 1e6 = N*mm; / S [mm^3] = MPa
  const bendingStressXMPa = (totalMomentXKNM * 1e6) / input.sectionModulusSxMM3;
  const bendingStressYMPa = (maxLateralMomentYKNM * 1e6) / input.topFlangeModulusSyMM3;

  // ASD allowable bending stress 0.66 * Fy (compact section) -> biaxial interaction
  const allowableStressMPa = 0.66 * Fy;
  const biaxialInteractionRatio =
    bendingStressXMPa / allowableStressMPa + bendingStressYMPa / allowableStressMPa;

  // Serviceability deflections (unfactored static wheel loads — no impact per AISC DG7)
  const verticalDeflectionMM = wheelsOnGirder === 2
    ? computeTwoWheelMaxDeflectionMM(
        input.spanM,
        input.maxStaticWheelLoadKN,
        input.wheelSpacingM,
        E,
        input.momentOfInertiaIxMM4,
      )
    : computeMultiWheelMaxDeflectionMM(
        input.spanM,
        input.maxStaticWheelLoadKN,
        wheelOffsets,
        E,
        input.momentOfInertiaIxMM4,
      );
  const horizontalDeflectionMM = wheelsOnGirder === 2
    ? computeTwoWheelMaxDeflectionMM(
        input.spanM,
        lateralForcePerWheelKN,
        input.wheelSpacingM,
        E,
        input.topFlangeInertiaIyMM4,
      )
    : computeMultiWheelMaxDeflectionMM(
        input.spanM,
        lateralForcePerWheelKN,
        wheelOffsets,
        E,
        input.topFlangeInertiaIyMM4,
      );

  const spanMM = input.spanM * 1000;
  const verticalDeflectionSpanRatio = verticalDeflectionMM > 0 ? spanMM / verticalDeflectionMM : Number.POSITIVE_INFINITY;
  const horizontalDeflectionSpanRatio =
    horizontalDeflectionMM > 0 ? spanMM / horizontalDeflectionMM : Number.POSITIVE_INFINITY;

  const stressAcceptable = biaxialInteractionRatio <= 1.0 + 1e-9;
  const verticalDeflectionAcceptable = verticalDeflectionSpanRatio >= requiredVerticalSpanRatio - 1e-9;
  const horizontalDeflectionAcceptable = horizontalDeflectionSpanRatio >= 400 - 1e-9;

  return {
    verticalImpactFactor: impact,
    wheelLoadWithImpactKN,
    lateralForcePerWheelKN,
    longitudinalTractiveForceKN,
    maxLiveMomentXKNM,
    deadLoadMomentXKNM,
    totalMomentXKNM,
    criticalWheelPositionM: xCrit,
    maxSupportShearKN,
    maxLateralMomentYKNM,
    bendingStressXMPa,
    bendingStressYMPa,
    biaxialInteractionRatio,
    verticalDeflectionMM,
    verticalDeflectionSpanRatio,
    requiredVerticalSpanRatio,
    horizontalDeflectionMM,
    horizontalDeflectionSpanRatio,
    stressAcceptable,
    verticalDeflectionAcceptable,
    horizontalDeflectionAcceptable,
    overallCompliant:
      stressAcceptable && verticalDeflectionAcceptable && horizontalDeflectionAcceptable,
  };
}
