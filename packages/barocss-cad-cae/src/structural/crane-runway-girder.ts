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

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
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
  const wheelLoadWithImpactKN = input.maxStaticWheelLoadKN * (1 + impact);

  // Lateral force per ASCE 7 / AISC DG7: 20% of (lifted load + trolley weight),
  // distributed equally among all bridge wheels (2 * wheelsOnGirder across both runway rails -> 50% on one girder)
  const totalLateralForceKN = 0.20 * (input.ratedCapacityKN + input.trolleyWeightKN);
  const lateralForcePerWheelKN = totalLateralForceKN / (2 * wheelsOnGirder);

  // Longitudinal braking/tractive force: 10% of max static wheel loads on girder
  const longitudinalTractiveForceKN = 0.10 * wheelsOnGirder * input.maxStaticWheelLoadKN;

  // Vertical bending moment (2-wheel moving truck; conservative Eddy's theorem)
  const vertMom = computeTwoWheelMaxMoment(input.spanM, wheelLoadWithImpactKN, input.wheelSpacingM);
  const maxLiveMomentXKNM = vertMom.maxMomentKNM;
  const deadLoadMomentXKNM = (wDl * input.spanM * input.spanM) / 8;
  // Combine live moment at critical wheel position with dead load moment at same position
  const xCrit = vertMom.criticalWheelPosM;
  const deadAtCritKNM = 0.5 * wDl * xCrit * (input.spanM - xCrit);
  const totalMomentXKNM = maxLiveMomentXKNM + deadAtCritKNM;

  // Maximum end reaction / shear: place first wheel directly over support, second at distance a
  const liveShearKN =
    input.wheelSpacingM < input.spanM
      ? wheelLoadWithImpactKN * (1 + (input.spanM - input.wheelSpacingM) / input.spanM)
      : wheelLoadWithImpactKN;
  const maxSupportShearKN = liveShearKN + 0.5 * wDl * input.spanM;

  // Lateral bending moment carried by top flange (no vertical impact applied to lateral force)
  const latMom = computeTwoWheelMaxMoment(input.spanM, lateralForcePerWheelKN, input.wheelSpacingM);
  const maxLateralMomentYKNM = latMom.maxMomentKNM;

  // Bending stresses: M [kN*m] * 1e6 = N*mm; / S [mm^3] = MPa
  const bendingStressXMPa = (totalMomentXKNM * 1e6) / input.sectionModulusSxMM3;
  const bendingStressYMPa = (maxLateralMomentYKNM * 1e6) / input.topFlangeModulusSyMM3;

  // ASD allowable bending stress 0.66 * Fy (compact section) -> biaxial interaction
  const allowableStressMPa = 0.66 * Fy;
  const biaxialInteractionRatio =
    bendingStressXMPa / allowableStressMPa + bendingStressYMPa / allowableStressMPa;

  // Serviceability deflections (unfactored static wheel loads — no impact per AISC DG7)
  const verticalDeflectionMM = computeTwoWheelMaxDeflectionMM(
    input.spanM,
    input.maxStaticWheelLoadKN,
    input.wheelSpacingM,
    E,
    input.momentOfInertiaIxMM4,
  );
  const horizontalDeflectionMM = computeTwoWheelMaxDeflectionMM(
    input.spanM,
    lateralForcePerWheelKN,
    input.wheelSpacingM,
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
