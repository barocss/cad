/**
 * ACI 318-19 Section 16.5 Reinforced Concrete Corbel / Bracket Designer.
 *
 * Benchmarks Enercalc / spColumn / ACI 318-19 Sections 16.5, 22.8 & 22.9:
 *  - Corbel geometry check (a_v / d <= 1.0, h_outer >= 0.5*d)
 *  - Shear-friction upper-bound concrete crushing limit Vn_max (Table 22.9.4.4)
 *  - Shear-friction Avf, flexural Af, direct tension An, primary Asc & closed ties Ah
 *  - Concrete bearing plate check phi_b * 0.85 * f'c * A_brg >= Vu
 */

export interface ConcreteCorbelInput {
  /** Corbel width parallel to column face b_w (mm). */
  widthMm: number;
  /** Total corbel depth at column face h (mm). */
  totalDepthAtFaceMm: number;
  /** Effective depth to primary tension reinforcement d (mm). */
  effectiveDepthMm: number;
  /** Corbel depth at outer edge of bearing area h_outer (mm; must be >= 0.5*d). */
  depthAtOuterEdgeMm: number;
  /** Shear span a_v from column face to load centerline (mm; ACI 16.5 requires a_v <= d). */
  shearSpanMm: number;
  /** Concrete compressive strength f'c (MPa, e.g., 35). */
  concreteFcMPa: number;
  /** Reinforcing steel yield strength fy (MPa, e.g., 420 ASTM A615 Gr 60). */
  rebarFyMPa: number;
  /** Factored vertical shear force V_u (kN). */
  factoredShearKN: number;
  /** Factored horizontal tensile force N_uc (kN; ACI 16.5.3.5 enforces >= 0.20*V_u). */
  factoredHorizontalTensionKN?: number;
  /** Shear-friction coefficient mu (default 1.4 monolithic normal-weight concrete). */
  frictionCoeffMu?: number;
  /** Bearing plate contact area A_brg (mm^2). */
  bearingPlateAreaMm2: number;
}

export interface ConcreteCorbelResult {
  /** Shear-span-to-depth ratio a_v / d (must be <= 1.0 for ACI 16.5 corbel method). */
  shearSpanToDepthRatio: number;
  /** Governing factored horizontal tension N_uc >= 0.20 * V_u (kN). */
  designHorizontalTensionKN: number;
  /** Factored bending moment at column face M_u = V_u*a_v + N_uc*(h - d) (kN*m). */
  factoredMomentKNm: number;
  /** ACI 318-19 Table 22.9.4.4 maximum factored shear-friction capacity phi*Vn_max (kN). */
  maxDesignShearCapacityKN: number;
  /** Required shear-friction reinforcement area A_vf (mm^2). */
  shearFrictionSteelMm2: number;
  /** Required flexural tension reinforcement area A_f (mm^2). */
  flexuralSteelMm2: number;
  /** Required direct horizontal tension reinforcement area A_n (mm^2). */
  tensionTieSteelMm2: number;
  /** ACI minimum primary tension reinforcement 0.04 * (f'c / fy) * bw * d (mm^2). */
  minPrimarySteelMm2: number;
  /** Governing primary top tension reinforcement area A_sc (mm^2). */
  requiredPrimarySteelAscMm2: number;
  /** Required closed horizontal stirrups/ties area A_h = 0.5*(A_sc - A_n) (mm^2). */
  requiredClosedTiesAhMm2: number;
  /** Concrete bearing design capacity phi_b * Bn (kN, phi_b = 0.65). */
  bearingCapacityKN: number;
  /** Bearing utilization V_u / (phi_b * Bn). */
  bearingUtilization: number;
  /** True when geometry, shear crushing limit, and bearing checks all pass ACI 318-19. */
  passesAci318Checks: boolean;
}

const PHI_CORBEL = 0.75; // ACI 318-19 Table 21.2.1 (corbels: shear, flexure & tension)
const PHI_BEARING = 0.65;

/**
 * Computes ACI 318-19 Table 22.9.4.4 upper-bound nominal shear-friction
 * concrete crushing capacity Vn_max (kN) for monolithic normal-weight concrete.
 */
export function computeAci318CorbelMaxShearKN(params: {
  widthMm: number;
  effectiveDepthMm: number;
  concreteFcMPa: number;
}): number {
  const { widthMm: bw, effectiveDepthMm: d, concreteFcMPa: fc } = params;
  if (bw <= 0 || d <= 0 || fc <= 0) {
    throw new Error('widthMm, effectiveDepthMm, and concreteFcMPa must be positive.');
  }
  const ac = bw * d;
  const lim1 = 0.2 * fc * ac;
  const lim2 = (3.3 + 0.08 * fc) * ac;
  const lim3 = 11.0 * ac;
  return Math.min(lim1, lim2, lim3) / 1000;
}

/**
 * Designs reinforcement and verifies concrete crushing & bearing limits for an
 * ACI 318-19 Section 16.5 reinforced concrete corbel/bracket.
 */
export function analyzeConcreteCorbelAci318(
  input: ConcreteCorbelInput,
): ConcreteCorbelResult {
  const mu = input.frictionCoeffMu ?? 1.4;
  if (
    input.widthMm <= 0 ||
    input.totalDepthAtFaceMm <= input.effectiveDepthMm ||
    input.effectiveDepthMm <= 0 ||
    input.depthAtOuterEdgeMm <= 0 ||
    input.shearSpanMm <= 0 ||
    input.concreteFcMPa <= 0 ||
    input.rebarFyMPa <= 0 ||
    input.factoredShearKN <= 0 ||
    input.bearingPlateAreaMm2 <= 0 ||
    mu <= 0
  ) {
    throw new Error('Invalid corbel geometry, material strengths, shear load, or bearing area.');
  }

  const bw = input.widthMm;
  const h = input.totalDepthAtFaceMm;
  const d = input.effectiveDepthMm;
  const av = input.shearSpanMm;
  const fc = input.concreteFcMPa;
  const fy = input.rebarFyMPa;

  const shearSpanToDepthRatio = av / d;
  // ACI 318-19 Section 16.5.3.5 minimum horizontal tension Nuc >= 0.20 * Vu
  const designHorizontalTensionKN = Math.max(
    0.2 * input.factoredShearKN,
    input.factoredHorizontalTensionKN ?? 0,
  );

  // Moment at column face Mu = Vu * av + Nuc * (h - d) (N*mm -> kN*m)
  const muNmm =
    input.factoredShearKN * 1000 * av +
    designHorizontalTensionKN * 1000 * (h - d);
  const factoredMomentKNm = muNmm / 1e6;

  // Max concrete shear-friction capacity
  const vnMaxKN = computeAci318CorbelMaxShearKN({
    widthMm: bw,
    effectiveDepthMm: d,
    concreteFcMPa: fc,
  });
  const maxDesignShearCapacityKN = PHI_CORBEL * vnMaxKN;

  // Shear-friction steel Avf and direct tension steel An (mm^2)
  const shearFrictionSteelMm2 =
    (input.factoredShearKN * 1000) / (PHI_CORBEL * mu * fy);
  const tensionTieSteelMm2 =
    (designHorizontalTensionKN * 1000) / (PHI_CORBEL * fy);

  // Flexural steel Af solving phi * Af * fy * (d - Af*fy/(1.7*fc*bw)) = Mu
  const rn = muNmm / (PHI_CORBEL * bw * d * d);
  const disc = 1 - (2 * rn) / (0.85 * fc);
  const flexuralSteelMm2 =
    disc > 0
      ? ((0.85 * fc) / fy) * (1 - Math.sqrt(disc)) * bw * d
      : Infinity;

  const minPrimarySteelMm2 = 0.04 * (fc / fy) * bw * d;
  const requiredPrimarySteelAscMm2 = Math.max(
    flexuralSteelMm2 + tensionTieSteelMm2,
    (2 / 3) * shearFrictionSteelMm2 + tensionTieSteelMm2,
    minPrimarySteelMm2,
  );
  const requiredClosedTiesAhMm2 = Math.max(
    0,
    0.5 * (requiredPrimarySteelAscMm2 - tensionTieSteelMm2),
  );

  // Concrete bearing under bearing plate (ACI 318-19 Section 22.8.3.2)
  const bearingCapacityKN =
    (PHI_BEARING * 0.85 * fc * input.bearingPlateAreaMm2) / 1000;
  const bearingUtilization = input.factoredShearKN / bearingCapacityKN;

  const passesAci318Checks =
    shearSpanToDepthRatio <= 1.0 + 1e-9 &&
    input.depthAtOuterEdgeMm >= 0.5 * d - 1e-6 &&
    input.factoredShearKN <= maxDesignShearCapacityKN + 1e-6 &&
    Number.isFinite(flexuralSteelMm2) &&
    bearingUtilization <= 1.0 + 1e-9;

  return {
    shearSpanToDepthRatio,
    designHorizontalTensionKN,
    factoredMomentKNm,
    maxDesignShearCapacityKN,
    shearFrictionSteelMm2,
    flexuralSteelMm2,
    tensionTieSteelMm2,
    minPrimarySteelMm2,
    requiredPrimarySteelAscMm2,
    requiredClosedTiesAhMm2,
    bearingCapacityKN,
    bearingUtilization,
    passesAci318Checks,
  };
}
