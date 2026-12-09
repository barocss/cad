/**
 * TMS 402 / ACI 530 Reinforced Concrete Masonry Unit (CMU) Wall Design (Strength Design)
 *
 * Benchmarks commercial structural masonry CAE tools (RISA-3D, Enercalc, Tekla TEDDS,
 * Masonry Designer's Guide) with codified TMS 402 Chapter 9 strength design formulations:
 *  - Solidly grouted & partially grouted CMU wall equivalent section properties (t_eff, r_g)
 *  - Nominal & factored axial compression strength phi*P_n with TMS 402 slenderness reduction
 *    for both h/r <= 99 (parabolic [1 - (h/(140r))^2]) and h/r > 99 (Euler (70r/h)^2)
 *  - Out-of-plane factored flexural moment capacity phi*M_n (Whitney rectangular stress block
 *    0.80 * f'_m * a, vertical reinforcing steel A_s, and axial-load flexural enhancement)
 *  - Out-of-plane shear strength check phi*V_n = phi * 0.316 * sqrt(f'_m) * b * d (SI)
 *  - P-delta second-order slender wall moment magnification & combined axial/flexure compliance
 */

export interface MasonryWallInput {
  /** Actual CMU wall thickness t (mm; e.g. 194 mm for nominal 8-in CMU, 295 mm for 12-in CMU). */
  readonly actualThicknessMM: number;
  /** Clear unsupported wall height h (m). */
  readonly clearHeightM: number;
  /** Specified masonry compressive strength f'_m (MPa; typically 10.3 - 20.7 MPa / 1500 - 3000 psi). */
  readonly masonryStrengthFmMPa: number;
  /** Vertical reinforcing steel yield strength f_y (MPa; typically 420 MPa / Grade 60). */
  readonly rebarYieldFyMPa?: number;
  /** Vertical reinforcing bar cross-sectional area per bar A_b (mm^2; e.g. 200 mm^2 for #5 / D16). */
  readonly verticalBarAreaMM2: number;
  /** Horizontal spacing of vertical reinforcing bars s_v (mm; e.g. 406 mm, 813 mm, 1219 mm). */
  readonly verticalBarSpacingMM: number;
  /** Effective depth d from compression face to vertical rebar centerline (mm; defaults to t/2 centered). */
  readonly effectiveDepthDMM?: number;
  /** Solidly grouted flag (true = 100% solid grouted; false = partially grouted with face-shell ratio). */
  readonly solidlyGrouted?: boolean;
  /** Effective net bedded area ratio for partially grouted walls (0.35..1.0, defaults to 0.55 if not solid). */
  readonly netAreaRatio?: number;
  /** Factored axial compressive load per meter of wall length P_u (kN/m). */
  readonly factoredAxialLoadKNPerM: number;
  /** Factored uniform out-of-plane wind/seismic pressure w_u (kPa). */
  readonly factoredLateralPressureKPa: number;
  /** Optional axial load eccentricity e_u at wall top (mm, defaults to 0). */
  readonly axialEccentricityMM?: number;
}

export interface MasonryWallResult {
  readonly effectiveAreaMM2PerM: number;
  readonly radiusOfGyrationMM: number;
  readonly slendernessHOverR: number;
  readonly slendernessReductionFactor: number;
  readonly steelAreaPerMeterMM2: number;
  readonly reinforcementRatioRho: number;
  /** Factored pure axial compression capacity phi*P_n (kN/m). */
  readonly factoredAxialCapacityKNPerM: number;
  /** First-order factored mid-height out-of-plane moment M_u1 (kN*m/m). */
  readonly firstOrderMomentKNMPerM: number;
  /** P-delta magnified out-of-plane moment M_u (kN*m/m). */
  readonly magnifiedMomentKNMPerM: number;
  /** Stress block depth a (mm) under combined P_u + A_s*f_y. */
  readonly stressBlockDepthAMM: number;
  /** Factored out-of-plane flexural capacity phi*M_n (kN*m/m). */
  readonly factoredMomentCapacityKNMPerM: number;
  /** Factored out-of-plane base shear demand V_u (kN/m). */
  readonly factoredShearDemandKNPerM: number;
  /** Factored out-of-plane masonry shear capacity phi*V_n (kN/m). */
  readonly factoredShearCapacityKNPerM: number;
  readonly axialUtilization: number;
  readonly flexureUtilization: number;
  readonly shearUtilization: number;
  readonly compliant: boolean;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
}

/**
 * Computes TMS 402 Section 9.3.4.1.1 axial compression slenderness reduction factor R_s
 * from wall height-to-radius-of-gyration ratio h/r.
 */
export function computeTms402SlendernessFactor(hOverR: number): number {
  assertNonNegative(hOverR, 'hOverR');
  if (hOverR <= 99) {
    const ratio = hOverR / 140;
    return Math.max(0, 1 - ratio * ratio);
  }
  const ratio = 70 / hOverR;
  return ratio * ratio;
}

/**
 * Performs TMS 402 Strength Design verification of a reinforced CMU masonry wall
 * subjected to combined axial compression and out-of-plane lateral wind/seismic load.
 */
export function analyzeMasonryWallTms402(input: MasonryWallInput): MasonryWallResult {
  assertPositive(input.actualThicknessMM, 'actualThicknessMM');
  assertPositive(input.clearHeightM, 'clearHeightM');
  assertPositive(input.masonryStrengthFmMPa, 'masonryStrengthFmMPa');
  assertPositive(input.verticalBarAreaMM2, 'verticalBarAreaMM2');
  assertPositive(input.verticalBarSpacingMM, 'verticalBarSpacingMM');
  assertNonNegative(input.factoredAxialLoadKNPerM, 'factoredAxialLoadKNPerM');
  assertNonNegative(input.factoredLateralPressureKPa, 'factoredLateralPressureKPa');

  const t = input.actualThicknessMM;
  const hMM = input.clearHeightM * 1000;
  const fm = input.masonryStrengthFmMPa;
  const fy = input.rebarYieldFyMPa ?? 420;
  assertPositive(fy, 'rebarYieldFyMPa');

  const d = input.effectiveDepthDMM ?? 0.5 * t;
  if (d <= 0 || d >= t) {
    throw new Error('effectiveDepthDMM must be strictly within (0, actualThicknessMM)');
  }
  const solid = input.solidlyGrouted ?? true;
  const netRatio = solid ? 1.0 : (input.netAreaRatio ?? 0.55);
  if (netRatio <= 0.2 || netRatio > 1.0) {
    throw new Error('netAreaRatio must be in (0.2, 1.0]');
  }
  const eccMM = input.axialEccentricityMM ?? 0;
  assertNonNegative(eccMM, 'axialEccentricityMM');

  const bUnitMM = 1000; // per 1.0 m wall strip
  const effectiveAreaMM2PerM = bUnitMM * t * netRatio;
  // Radius of gyration: t / sqrt(12) for solid rectangular wall; slightly larger (~0.34*t) for hollow face shells
  const radiusOfGyrationMM = solid ? t / Math.sqrt(12) : 0.34 * t;
  const slendernessHOverR = hMM / radiusOfGyrationMM;
  const slendernessReductionFactor = computeTms402SlendernessFactor(slendernessHOverR);

  // TMS 402 Eq. 9-11 / 9-12: phi = 0.90 for flexure/axial, P_n = 0.80 * (0.80 * f'_m * (A_n - A_st) + f_y * A_st) * R_s
  // For unrestrained vertical bars without lateral ties, ignore rebar compression contribution per TMS 402 9.3.4.1.1:
  const phiFlexAxial = 0.9;
  const pnNPerM = 0.8 * (0.8 * fm * effectiveAreaMM2PerM) * slendernessReductionFactor;
  const factoredAxialCapacityKNPerM = (phiFlexAxial * pnNPerM) / 1000;

  // Vertical reinforcing steel per 1 m strip
  const steelAreaPerMeterMM2 = input.verticalBarAreaMM2 * (bUnitMM / input.verticalBarSpacingMM);
  const reinforcementRatioRho = steelAreaPerMeterMM2 / (bUnitMM * d);

  // First-order out-of-plane mid-height bending moment: M_u1 = w_u * h^2 / 8 + P_u * e_u / 2
  const firstOrderMomentKNMPerM =
    (input.factoredLateralPressureKPa * input.clearHeightM * input.clearHeightM) / 8 +
    (input.factoredAxialLoadKNPerM * (eccMM / 1000)) / 2;

  // P-delta second-order magnification via critical Euler buckling load P_cr = pi^2 * E_m * I_cr / h^2
  // TMS 402: E_m = 900 * f'_m (for concrete masonry), cracked moment of inertia I_cr ≈ 0.35 * I_g
  const emMPa = 900 * fm;
  const igMM4PerM = ((bUnitMM * Math.pow(t, 3)) / 12) * netRatio;
  const icrMM4PerM = 0.35 * igMM4PerM;
  const pCrKNPerM = ((Math.PI * Math.PI * emMPa * icrMM4PerM) / (hMM * hMM)) / 1000;
  const pDeltaAmp =
    input.factoredAxialLoadKNPerM > 0
      ? 1 / Math.max(0.25, 1 - input.factoredAxialLoadKNPerM / (0.75 * pCrKNPerM))
      : 1.0;
  const magnifiedMomentKNMPerM = firstOrderMomentKNMPerM * pDeltaAmp;

  // TMS 402 Whitney rectangular stress block (gamma = 0.80 * f'_m, beta1 = 0.80)
  // Equilibrium: C = 0.80 * f'_m * b * a = A_s * f_y + P_u (axial load enhances flexural tension capacity!)
  const puNPerM = input.factoredAxialLoadKNPerM * 1000;
  const totalTensionEquivN = steelAreaPerMeterMM2 * fy + puNPerM;
  const stressBlockDepthAMM = Math.min(
    0.8 * d,
    totalTensionEquivN / (0.8 * fm * bUnitMM),
  );
  // Nominal moment capacity about centerline of axial load (d for centered bars = t/2):
  // M_n = (A_s * f_y + P_u) * (d - a / 2)
  const mnNMMPerM = totalTensionEquivN * (d - 0.5 * stressBlockDepthAMM);
  const factoredMomentCapacityKNMPerM = (phiFlexAxial * mnNMMPerM) / 1e6;

  // Out-of-plane shear demand and TMS 402 nominal masonry shear capacity (phi_v = 0.80)
  // SI conversion of TMS 402 3.8*sqrt(f'_m psi) -> 0.316 * sqrt(f'_m MPa) * b * d
  const phiShear = 0.8;
  const factoredShearDemandKNPerM = 0.5 * input.factoredLateralPressureKPa * input.clearHeightM;
  const vnNPerM = 0.316 * Math.sqrt(fm) * bUnitMM * d * (solid ? 1.0 : netRatio);
  const factoredShearCapacityKNPerM = (phiShear * vnNPerM) / 1000;

  const axialUtilization =
    factoredAxialCapacityKNPerM > 0
      ? input.factoredAxialLoadKNPerM / factoredAxialCapacityKNPerM
      : 0;
  const flexureUtilization =
    factoredMomentCapacityKNMPerM > 0
      ? magnifiedMomentKNMPerM / factoredMomentCapacityKNMPerM
      : 0;
  const shearUtilization =
    factoredShearCapacityKNPerM > 0
      ? factoredShearDemandKNPerM / factoredShearCapacityKNPerM
      : 0;

  const compliant =
    axialUtilization <= 1.0 + 1e-9 &&
    flexureUtilization <= 1.0 + 1e-9 &&
    shearUtilization <= 1.0 + 1e-9;

  return {
    effectiveAreaMM2PerM,
    radiusOfGyrationMM,
    slendernessHOverR,
    slendernessReductionFactor,
    steelAreaPerMeterMM2,
    reinforcementRatioRho,
    factoredAxialCapacityKNPerM,
    firstOrderMomentKNMPerM,
    magnifiedMomentKNMPerM,
    stressBlockDepthAMM,
    factoredMomentCapacityKNMPerM,
    factoredShearDemandKNPerM,
    factoredShearCapacityKNPerM,
    axialUtilization,
    flexureUtilization,
    shearUtilization,
    compliant,
  };
}
