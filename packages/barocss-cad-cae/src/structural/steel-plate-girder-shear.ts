import { assertNonNegative, assertPositive } from '../internal/validation.js';

/**
 * AISC 360 Chapter G Stiffened Steel Plate Girder Tension-Field Shear Buckling
 *
 * Reference formulation (AISC 360-22 Chapter G2.1, G2.2 & G2.3):
 *  - Web plate shear buckling coefficient k_v = 5.34 + 4 / (a/h)^2 for stiffened
 *    panels (or 5.34 unstiffened when a/h > 3.0)
 *  - Shear buckling reduction coefficient C_v2 across yielding, inelastic, and
 *    elastic web buckling regimes
 *  - Post-buckling Tension-Field Action (TFA) nominal shear strength V_n (AISC G2.2)
 *    with mandatory slenderness limit a/h <= min(3.0, (260 / (h/t_w))^2) and
 *    Basler-Rockey flange proportion check (2*A_w / (A_fc + A_ft) <= 2.5)
 *  - Intermediate transverse stiffener minimum moment of inertia I_st check (AISC G2.3)
 */

export interface PlateGirderShearInput {
  /** Clear distance between flanges (web depth) h (mm) */
  webDepthMm: number;
  /** Web plate thickness t_w (mm) */
  webThicknessMm: number;
  /** Clear distance between intermediate transverse stiffeners a (mm; Infinity if unstiffened) */
  stiffenerSpacingMm: number;
  /** Compression flange width b_fc (mm) */
  compFlangeWidthMm: number;
  /** Compression flange thickness t_fc (mm) */
  compFlangeThicknessMm: number;
  /** Tension flange width b_ft (mm; defaults to compFlangeWidthMm) */
  tensFlangeWidthMm?: number;
  /** Tension flange thickness t_ft (mm; defaults to compFlangeThicknessMm) */
  tensFlangeThicknessMm?: number;
  /** Steel specified minimum yield stress F_y (MPa; e.g. 345 MPa ASTM A992/A572-50) */
  yieldStressMpa: number;
  /** Steel Young's modulus E (MPa; defaults to 200000 MPa) */
  elasticModulusMpa?: number;
  /** Whether to include post-buckling Tension-Field Action (interior panels; defaults to true) */
  enableTensionFieldAction?: boolean;
  /** Factored applied shear force V_u (kN) */
  appliedShearVuKn?: number;
  /** LRFD shear resistance factor phi_v (defaults to 0.90 for plate girders) */
  phiShear?: number;
  /** Optional provided transverse stiffener moment of inertia I_st (mm^4) */
  providedStiffenerInertiaMm4?: number;
}

export interface PlateGirderShearResult {
  webAreaAwMm2: number;
  webSlendernessHOverTw: number;
  panelAspectRatioAOverH: number;
  plateBucklingCoeffKv: number;
  shearBucklingCoeffCv2: number;
  plasticShearVpKn: number;
  bucklingOnlyShearVnKn: number;
  tensionFieldEligible: boolean;
  tensionFieldContributionKn: number;
  nominalShearVnKn: number;
  designShearPhiVnKn: number;
  shearUtilization: number;
  requiredStiffenerInertiaIstMinMm4: number;
  passesShearCheck: boolean;
  passesStiffenerCheck: boolean;
  passesAllChecks: boolean;
}

/**
 * AISC 360-22 Section G2.1(b) web plate shear buckling coefficient k_v:
 *   If a/h > 3.0 (unstiffened): k_v = 5.34
 *   Else: k_v = 5.34 + 4 / (a / h)^2
 */
export function computePlateGirderKv(aOverH: number): number {
  if (typeof aOverH !== 'number' || Number.isNaN(aOverH) || aOverH <= 0) {
    throw new RangeError('Panel aspect ratio a/h must be > 0 (or +Infinity for unstiffened web)');
  }
  if (aOverH === Number.POSITIVE_INFINITY || aOverH > 3.0) {
    return 5.34;
  }
  return 5.34 + 4 / (aOverH * aOverH);
}

/**
 * AISC 360-22 Section G2.2(b) web shear buckling coefficient C_v2:
 *   limit1 = 1.10 * sqrt(k_v * E / F_y)
 *   limit2 = 1.37 * sqrt(k_v * E / F_y)
 *   h/tw <= limit1         : C_v2 = 1.0
 *   limit1 < h/tw <= limit2: C_v2 = limit1 / (h/tw)
 *   h/tw > limit2          : C_v2 = 1.51 * k_v * E / ((h/tw)^2 * F_y)
 */
export function computePlateGirderCv2(
  hOverTw: number,
  kv: number,
  fyMpa: number,
  eMpa = 200000,
): number {
  assertPositive(hOverTw, 'hOverTw');
  assertPositive(kv, 'kv');
  assertPositive(fyMpa, 'fyMpa');
  assertPositive(eMpa, 'eMpa');
  const rootTerm = Math.sqrt((kv * eMpa) / fyMpa);
  const lim1 = 1.1 * rootTerm;
  const lim2 = 1.37 * rootTerm;
  if (hOverTw <= lim1) return 1.0;
  if (hOverTw <= lim2) return lim1 / hOverTw;
  return (1.51 * kv * eMpa) / (hOverTw * hOverTw * fyMpa);
}

/**
 * Evaluates AISC 360-22 Chapter G stiffened steel plate girder shear capacity
 * with elastic/inelastic web buckling, Tension-Field Action (TFA), and transverse
 * stiffener moment-of-inertia sizing.
 */
export function analyzePlateGirderShear(
  input: PlateGirderShearInput,
): PlateGirderShearResult {
  const {
    webDepthMm: h,
    webThicknessMm: tw,
    stiffenerSpacingMm: a,
    compFlangeWidthMm: bfc,
    compFlangeThicknessMm: tfc,
    tensFlangeWidthMm: bft = bfc,
    tensFlangeThicknessMm: tft = tfc,
    yieldStressMpa: fy,
    elasticModulusMpa: E = 200000,
    enableTensionFieldAction = true,
    appliedShearVuKn = 0,
    phiShear = 0.9,
    providedStiffenerInertiaMm4,
  } = input;

  assertPositive(h, 'webDepthMm');
  assertPositive(tw, 'webThicknessMm');
  if (typeof a !== 'number' || Number.isNaN(a) || a <= 0) {
    throw new RangeError('stiffenerSpacingMm must be a positive finite number or +Infinity');
  }
  assertPositive(bfc, 'compFlangeWidthMm');
  assertPositive(tfc, 'compFlangeThicknessMm');
  assertPositive(bft, 'tensFlangeWidthMm');
  assertPositive(tft, 'tensFlangeThicknessMm');
  assertPositive(fy, 'yieldStressMpa');
  assertPositive(E, 'elasticModulusMpa');
  assertPositive(phiShear, 'phiShear');
  assertNonNegative(appliedShearVuKn, 'appliedShearVuKn');
  if (providedStiffenerInertiaMm4 !== undefined) {
    assertNonNegative(providedStiffenerInertiaMm4, 'providedStiffenerInertiaMm4');
  }

  const aw = h * tw;
  const afc = bfc * tfc;
  const aft = bft * tft;
  const hOverTw = h / tw;
  const aOverH = a / h;

  const kv = computePlateGirderKv(aOverH);
  const cv2 = computePlateGirderCv2(hOverTw, kv, fy, E);
  const vpKn = (0.6 * fy * aw) / 1000;
  const vnBucklingOnly = vpKn * cv2;

  // AISC 360-22 Section G2.2(a) Tension-Field Action (TFA) eligibility:
  // Permitted only when panel is interior (enableTensionFieldAction) AND a/h <= min(3.0, (260 / (h/tw))^2)
  const maxTfaAspectRatio = Math.min(3.0, Math.pow(260 / hOverTw, 2));
  const tfaEligible = enableTensionFieldAction && aOverH <= maxTfaAspectRatio;
  let vnKn = vnBucklingOnly;
  let tfaContribKn = 0;

  if (tfaEligible && cv2 < 1.0) {
    const geomCheck =
      (2 * aw) / (afc + aft) <= 2.5 &&
      h / bfc <= 6.0 &&
      h / bft <= 6.0;
    const denom = geomCheck
      ? 1.15 * Math.sqrt(1 + aOverH * aOverH)
      : 1.15 * (aOverH + Math.sqrt(1 + aOverH * aOverH));
    const tfaTerm = (1 - cv2) / denom;
    vnKn = vpKn * (cv2 + tfaTerm);
    tfaContribKn = vnKn - vnBucklingOnly;
  }

  const phiVnKn = phiShear * vnKn;
  const shearUtil = appliedShearVuKn > 0 ? appliedShearVuKn / Math.max(1e-9, phiVnKn) : 0;

  // AISC 360-22 Section G2.3 transverse stiffener required inertia I_st1 / I_st2:
  // j = max(0.5, 2.5 / (a/h)^2 - 2)
  // I_st1 = b_st_ref * tw^3 * j  where b_st_ref = min(a, h)
  const jFactor = Number.isFinite(aOverH)
    ? Math.max(0.5, 2.5 / (aOverH * aOverH) - 2)
    : 0;
  const ist1 = Number.isFinite(a) ? Math.min(a, h) * Math.pow(tw, 3) * jFactor : 0;
  // AISC 360-22 Eq. G2-13: I_st2 = (h^4 * rho_st^1.3 / 40) * (F_yw / E)^1.5 (rho_st = 1.0 for matching stiffener yield)
  const ist2 = tfaEligible
    ? (Math.pow(h, 4) / 40) * Math.pow(fy / E, 1.5)
    : 0;
  const istMin =
    !Number.isFinite(a) || aOverH > 3.0
      ? 0
      : tfaEligible && appliedShearVuKn > phiShear * vnBucklingOnly
        ? Math.max(ist1, ist2)
        : ist1;

  const passesShear = shearUtil <= 1.0;
  const passesStiffener =
    providedStiffenerInertiaMm4 === undefined || providedStiffenerInertiaMm4 >= istMin;

  return {
    webAreaAwMm2: aw,
    webSlendernessHOverTw: hOverTw,
    panelAspectRatioAOverH: aOverH,
    plateBucklingCoeffKv: kv,
    shearBucklingCoeffCv2: cv2,
    plasticShearVpKn: vpKn,
    bucklingOnlyShearVnKn: vnBucklingOnly,
    tensionFieldEligible: tfaEligible,
    tensionFieldContributionKn: tfaContribKn,
    nominalShearVnKn: vnKn,
    designShearPhiVnKn: phiVnKn,
    shearUtilization: shearUtil,
    requiredStiffenerInertiaIstMinMm4: istMin,
    passesShearCheck: passesShear,
    passesStiffenerCheck: passesStiffener,
    passesAllChecks: passesShear && passesStiffener,
  };
}
