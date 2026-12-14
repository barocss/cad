/**
 * AISC 360-22 Concentrated Load Web Local Yielding, Crippling & Buckling Solver (§J10)
 *
 * Benchmarks RAM Connection, IDEA StatiCa & AISC 360-22 Chapter J:
 * - §J10.2 Web Local Yielding (phi = 1.00, interior vs end bearing)
 * - §J10.3 Web Local Crippling (phi = 0.75, interior vs end bearing with lb/d branch)
 * - §J10.5 Web Compression Buckling under opposed flange compression forces (phi = 0.90)
 * - Governing unreinforced capacity and required transverse bearing stiffener area (§J7/J10)
 */

export type WebLimitStateName = 'web_local_yielding' | 'web_local_crippling' | 'web_compression_buckling';

export interface SteelWebCripplingInput {
  /** Overall section depth d (mm) */
  sectionDepthMm: number;
  /** Web thickness t_w (mm) */
  webThicknessMm: number;
  /** Flange thickness t_f (mm) */
  flangeThicknessMm: number;
  /** Distance from outer face of flange to web toe of fillet k (mm) */
  filletDistanceKMm: number;
  /** Concentrated load bearing length l_b along beam axis (mm) */
  bearingLengthLbMm: number;
  /** Distance from beam end to applied concentrated load edge/center x_end (mm) */
  distanceFromMemberEndMm: number;
  /** Applied factored concentrated load R_u (kN) */
  factoredLoadKn: number;
  /** Web specified minimum yield stress F_yw (MPa, e.g. 345 for ASTM A992) */
  webYieldStrengthMpa: number;
  /** Steel elastic modulus E (MPa, default 200000) */
  elasticModulusMpa?: number;
  /** True when equal & opposite compression forces act on both flanges (triggers §J10.5) */
  opposedFlangeForces?: boolean;
  /** Stiffener plate yield strength F_yst (MPa, defaults to webYieldStrengthMpa) */
  stiffenerYieldStrengthMpa?: number;
}

export interface SteelWebCripplingResult {
  /** Clear distance between fillets h = d - 2*k (mm) */
  clearWebHeightHMm: number;
  /** §J10.2 Factored web local yielding capacity phi*Rn (kN, phi = 1.00) */
  phiRnWebYieldingKn: number;
  /** §J10.3 Factored web local crippling capacity phi*Rn (kN, phi = 0.75) */
  phiRnWebCripplingKn: number;
  /** §J10.5 Factored web compression buckling capacity phi*Rn (kN, phi = 0.90, null if not opposed) */
  phiRnWebBucklingKn: number | null;
  /** Governing unreinforced factored capacity (kN) */
  governingCapacityKn: number;
  /** Governing limit state name */
  governingLimitState: WebLimitStateName;
  /** Unreinforced utilization ratio R_u / phi*R_n,gov */
  utilizationRatio: number;
  /** True when transverse bearing stiffeners are required (R_u > governing capacity) */
  stiffenerRequired: boolean;
  /** Excess factored force to be carried by bearing stiffeners (kN) */
  excessForceForStiffenerKn: number;
  /** Minimum stiffener bearing contact area A_pb per §J7 (mm^2, 0 if not required) */
  requiredStiffenerBearingAreaMm2: number;
  /** Minimum stiffener axial cross-section area for excess load (mm^2, 0 if not required) */
  requiredStiffenerAxialAreaMm2: number;
}

const PHI_WEB_YIELDING = 1.0;
const PHI_WEB_CRIPPLING = 0.75;
const PHI_WEB_BUCKLING = 0.9;
const PHI_BEARING = 0.75;
const PHI_COMPRESSION = 0.9;

/**
 * Evaluates AISC 360-22 Section J10 web local yielding, web local crippling, and
 * web compression buckling for concentrated flange loads on I-shaped members / plate girders.
 */
export function analyzeSteelWebCripplingAisc(
  input: SteelWebCripplingInput
): SteelWebCripplingResult {
  const {
    sectionDepthMm: d,
    webThicknessMm: tw,
    flangeThicknessMm: tf,
    filletDistanceKMm: k,
    bearingLengthLbMm: lb,
    distanceFromMemberEndMm: xEnd,
    factoredLoadKn: ruKn,
    webYieldStrengthMpa: fyw,
    elasticModulusMpa: E = 200000,
    opposedFlangeForces = false,
    stiffenerYieldStrengthMpa: fyst = input.webYieldStrengthMpa,
  } = input;

  if (
    !Number.isFinite(d) || d <= 0
    || !Number.isFinite(tw) || tw <= 0
    || !Number.isFinite(tf) || tf <= 0
    || !Number.isFinite(k) || k < tf
    || !Number.isFinite(lb) || lb <= 0
    || !Number.isFinite(xEnd) || xEnd < 0
    || !Number.isFinite(ruKn) || ruKn < 0
    || !Number.isFinite(fyw) || fyw <= 0
    || !Number.isFinite(E) || E <= 0
    || !Number.isFinite(fyst) || fyst <= 0
  ) {
    throw new RangeError('Section dimensions, bearing length, and material strengths must be valid finite positive values');
  }
  const clearWebHeightHMm = d - 2 * k;
  if (!Number.isFinite(clearWebHeightHMm) || clearWebHeightHMm <= 0) {
    throw new RangeError('Clear web height h = d - 2*k must be strictly positive');
  }

  // 1. AISC 360-22 §J10.2 Web Local Yielding
  const kCoeff = xEnd > d ? 5.0 : 2.5;
  const rnYieldingN = fyw * tw * (kCoeff * k + lb);
  const phiRnWebYieldingKn = (PHI_WEB_YIELDING * rnYieldingN) / 1000;

  // 2. AISC 360-22 §J10.3 Web Local Crippling
  const qf = Math.sqrt((E * fyw * tf) / tw);
  const twOverTf15 = Math.pow(tw / tf, 1.5);
  const lbOverD = lb / d;
  let rnCripplingN: number;
  if (xEnd >= d / 2) {
    rnCripplingN = 0.8 * tw * tw * (1 + 3 * lbOverD * twOverTf15) * qf;
  } else if (lbOverD <= 0.2) {
    rnCripplingN = 0.4 * tw * tw * (1 + 3 * lbOverD * twOverTf15) * qf;
  } else {
    rnCripplingN = 0.4 * tw * tw * (1 + (4 * lbOverD - 0.2) * twOverTf15) * qf;
  }
  const phiRnWebCripplingKn = (PHI_WEB_CRIPPLING * rnCripplingN) / 1000;

  // 3. AISC 360-22 §J10.5 Web Compression Buckling (if opposed flange compression)
  let phiRnWebBucklingKn: number | null = null;
  if (opposedFlangeForces) {
    const endFactor = xEnd < d / 2 ? 0.5 : 1.0;
    const rnBucklingN = endFactor * ((24 * tw * tw * tw * Math.sqrt(E * fyw)) / clearWebHeightHMm);
    phiRnWebBucklingKn = (PHI_WEB_BUCKLING * rnBucklingN) / 1000;
  }

  // Governing limit state
  let governingCapacityKn = phiRnWebYieldingKn;
  let governingLimitState: WebLimitStateName = 'web_local_yielding';
  if (phiRnWebCripplingKn < governingCapacityKn) {
    governingCapacityKn = phiRnWebCripplingKn;
    governingLimitState = 'web_local_crippling';
  }
  if (phiRnWebBucklingKn !== null && phiRnWebBucklingKn < governingCapacityKn) {
    governingCapacityKn = phiRnWebBucklingKn;
    governingLimitState = 'web_compression_buckling';
  }

  const utilizationRatio = ruKn / governingCapacityKn;
  const stiffenerRequired = ruKn > governingCapacityKn;
  const excessForceForStiffenerKn = Math.max(0, ruKn - governingCapacityKn);

  const requiredStiffenerBearingAreaMm2 = stiffenerRequired
    ? (excessForceForStiffenerKn * 1000) / (PHI_BEARING * 1.8 * fyst)
    : 0;
  const requiredStiffenerAxialAreaMm2 = stiffenerRequired
    ? (excessForceForStiffenerKn * 1000) / (PHI_COMPRESSION * fyst)
    : 0;

  return {
    clearWebHeightHMm,
    phiRnWebYieldingKn,
    phiRnWebCripplingKn,
    phiRnWebBucklingKn,
    governingCapacityKn,
    governingLimitState,
    utilizationRatio,
    stiffenerRequired,
    excessForceForStiffenerKn,
    requiredStiffenerBearingAreaMm2,
    requiredStiffenerAxialAreaMm2,
  };
}
