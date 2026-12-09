/**
 * Railway Wheel-Rail Hertzian Contact, Carter Traction Creepage & Nadal Derailment
 *
 * Benchmarks commercial railway multibody dynamics CAE suites (SIMPACK Rail,
 * VAMPIRE, GENSYS, NUCARS, UIC 518 / EN 14363):
 *  - Elliptical Hertzian wheel-rail contact patch semi-axes (a, b), contact area,
 *    maximum normal contact pressure p_0, and maximum subsurface octahedral/von Mises shear
 *  - Carter / Kalker longitudinal creepage traction saturation curve (adhesion vs slip)
 *  - Nadal L/V flange-climb derailment criterion: (L/V)_crit = (tan(delta) - mu) / (1 + mu*tan(delta))
 *  - Wheelset Klingel kinematic hunting wavelength lambda_K = 2*pi*sqrt(r_0 * l_g / gamma_e)
 *    and curving cant deficiency / equilibrium speed
 */

export interface WheelRailContactInput {
  /** Vertical wheel normal load Q (kN; e.g. 80–125 kN for passenger/freight axle) */
  verticalWheelLoadKn: number;
  /** Lateral guiding force Y applied at flange (kN; defaults to 0) */
  lateralForceKn?: number;
  /** Nominal wheel rolling radius R_w1 (mm; e.g. 460 mm passenger, 500 mm freight) */
  wheelRadiusMm: number;
  /** Wheel transverse tread profile radius R_w2 (mm; Infinity for conical tread, negative if concave) */
  wheelProfileRadiusMm?: number;
  /** Rail head transverse crown radius R_r2 (mm; e.g. 300 mm UIC60 / 254 mm 136RE) */
  railCrownRadiusMm: number;
  /** Wheel & rail steel Young's modulus E (MPa; defaults to 210000 MPa) */
  elasticModulusMpa?: number;
  /** Steel Poisson's ratio nu (defaults to 0.28) */
  poissonRatio?: number;
  /** Wheel-rail dry/wet friction coefficient mu (typical 0.15 wet, 0.30–0.40 dry; defaults to 0.32) */
  frictionCoeffMu?: number;
  /** Applied longitudinal creepage xi (dimensionless slip ratio; e.g. 0.002 = 0.2%; defaults to 0.002) */
  longitudinalCreepage?: number;
  /** Flange contact angle delta for Nadal derailment (deg; typical 65–70 deg; defaults to 68 deg) */
  flangeAngleDeg?: number;
  /** Track gauge half-spacing l_g for Klingel hunting wavelength (mm; standard 1435 mm => l_g ≈ 750 mm) */
  halfTrackGaugeMm?: number;
  /** Equivalent wheelset conicity gamma_e (dimensionless; typical 0.05–0.20; defaults to 0.10) */
  equivalentConicity?: number;
}

export interface WheelRailContactResult {
  longitudinalSemiAxisAMm: number;
  lateralSemiAxisBMm: number;
  contactAreaMm2: number;
  maxContactPressureMpa: number;
  meanContactPressureMpa: number;
  maxSubsurfaceShearMpa: number;
  subsurfaceShearDepthMm: number;
  /** Carter longitudinal traction force T_x (kN) */
  carterTractionForceKn: number;
  /** Max available Coulomb adhesion limit mu * Q (kN) */
  maxAdhesionForceKn: number;
  adhesionUtilization: number;
  /** Applied lateral-to-vertical ratio L/V = Y / Q */
  appliedDerailmentRatioLV: number;
  /** Nadal flange-climb critical limit (L/V)_crit */
  nadalLimitLV: number;
  derailmentSafetyFactor: number;
  passesNadalDerailmentCheck: boolean;
  /** Klingel kinematic hunting wavelength lambda_K (m) */
  klingelWavelengthM: number;
}

/**
 * Nadal flange-climb derailment critical L/V ratio:
 *   (L/V)_crit = (tan(delta) - mu) / (1 + mu * tan(delta))
 */
export function computeNadalDerailmentLimit(
  flangeAngleDeg: number,
  frictionCoeffMu: number,
): number {
  if (flangeAngleDeg <= 10 || flangeAngleDeg >= 89 || frictionCoeffMu < 0) {
    throw new Error('Flange angle must be in (10, 89) deg and friction mu >= 0');
  }
  const tanD = Math.tan((flangeAngleDeg * Math.PI) / 180);
  return Math.max(0, (tanD - frictionCoeffMu) / (1 + frictionCoeffMu * tanD));
}

/**
 * Approximate Hertzian elliptical contact coefficients (m, n) via Brewe-Hamrock
 * closed-form fit for curvature ratio alpha = B / A >= 1 (A + B = 0.5*(1/Rx + 1/Ry)).
 */
function hertzEllipticalFactors(rxMm: number, ryMm: number): {
  aFactor: number;
  bFactor: number;
  rEqMm: number;
} {
  // Effective curvature sum: 1/R_eq = 1/Rx + 1/Ry
  const invRx = 1 / Math.max(1e-6, rxMm);
  const invRy = 1 / Math.max(1e-6, ryMm);
  const rEqMm = 1 / (invRx + invRy);
  const rMajor = Math.max(rxMm, ryMm);
  const rMinor = Math.min(rxMm, ryMm);
  const ratio = rMajor / Math.max(1e-6, rMinor);

  // Brewe-Hamrock (1977) elliptical contact approximation (accurate to <2% for 1 <= ratio <= 50)
  const kEllip = 1.0339 * Math.pow(ratio, 0.636); // a/b >= 1
  const eInt = 1.0003 + 0.5968 / ratio;
  const f1 = Math.pow((2 * kEllip * kEllip * eInt) / Math.PI, 1 / 3);
  const f2 = f1 / kEllip;

  // Assign semi-axes along x (longitudinal) and y (lateral)
  if (rxMm >= ryMm) {
    return { aFactor: f1, bFactor: f2, rEqMm };
  }
  return { aFactor: f2, bFactor: f1, rEqMm };
}

/**
 * Evaluates railway wheel-rail Hertzian contact patch stresses, Carter traction
 * creepage force, Nadal flange-climb derailment limit, and Klingel wavelength.
 */
export function analyzeWheelRailContact(
  input: WheelRailContactInput,
): WheelRailContactResult {
  const {
    verticalWheelLoadKn: QKn,
    lateralForceKn: YKn = 0,
    wheelRadiusMm: Rw1,
    wheelProfileRadiusMm: Rw2 = Number.POSITIVE_INFINITY,
    railCrownRadiusMm: Rr2,
    elasticModulusMpa: E = 210000,
    poissonRatio: nu = 0.28,
    frictionCoeffMu: mu = 0.32,
    longitudinalCreepage: xi = 0.002,
    flangeAngleDeg = 68,
    halfTrackGaugeMm: lg = 750,
    equivalentConicity: gammaE = 0.1,
  } = input;

  if (QKn <= 0 || Rw1 <= 0 || Rr2 <= 0 || E <= 0) {
    throw new Error('Wheel load, radii, and elastic modulus must be > 0');
  }

  const QN = QKn * 1000;
  // Principal relative radii of curvature:
  // Longitudinal (x): wheel radius Rw1 on straight rail (Rr1 = inf) => Rx = Rw1
  // Lateral (y): 1/Ry = 1/Rr2 + 1/Rw2 (Rw2 negative for concave worn wheel)
  const rxMm = Rw1;
  const invRy = 1 / Rr2 + (Number.isFinite(Rw2) ? 1 / Rw2 : 0);
  if (invRy <= 1e-9) {
    throw new Error('Wheel tread concavity cannot exceed rail crown curvature for Hertz contact');
  }
  const ryMm = 1 / invRy;

  const { aFactor, bFactor, rEqMm } = hertzEllipticalFactors(rxMm, ryMm);
  // Exact Hertzian scale for identical elastic bodies (1/E* = 2*(1-nu^2)/E):
  // For sphere-on-plane (Rx = Ry = R => R_eq = R/2), a = (3*Q*R_eq*(1-nu^2)/E)^(1/3).
  const hertzScale = Math.pow((3 * QN * rEqMm * (1 - nu * nu)) / E, 1 / 3);
  const aMm = aFactor * hertzScale;
  const bMm = bFactor * hertzScale;
  const areaMm2 = Math.PI * aMm * bMm;

  const pMeanMpa = QN / areaMm2;
  const pMaxMpa = 1.5 * pMeanMpa;
  // Hertzian maximum subsurface shear tau_max ≈ 0.31 * p_0 at depth z ≈ 0.48 * min(a, b)
  const tauMaxMpa = 0.31 * pMaxMpa;
  const zShearMm = 0.48 * Math.min(aMm, bMm);

  // Carter 2D/3D saturation creep law:
  // Critical creepage for full slip xi_c = 2 * mu * a / R_w1 (scaled by 1.5 for 3D ellipse)
  const maxAdhesionKn = mu * QKn;
  const xiAbs = Math.abs(xi);
  const xiSat = Math.max(1e-6, (3 * mu * aMm) / Rw1);
  let carterFrac: number;
  if (xiAbs >= xiSat) {
    carterFrac = 1.0;
  } else {
    const r = xiAbs / xiSat;
    carterFrac = 1 - Math.pow(1 - r, 2);
  }
  const carterTractionKn = Math.sign(xi) * carterFrac * maxAdhesionKn;

  // Nadal flange-climb derailment safety
  const nadalLimit = computeNadalDerailmentLimit(flangeAngleDeg, mu);
  const appliedLV = Math.abs(YKn) / QKn;
  const derailSF = appliedLV > 1e-9 ? nadalLimit / appliedLV : Number.POSITIVE_INFINITY;

  // Klingel kinematic hunting wavelength lambda_K = 2 * pi * sqrt(R_w1 * l_g / gamma_e)
  const klingelM = (2 * Math.PI * Math.sqrt((Rw1 * lg) / Math.max(0.005, gammaE))) / 1000;

  return {
    longitudinalSemiAxisAMm: aMm,
    lateralSemiAxisBMm: bMm,
    contactAreaMm2: areaMm2,
    maxContactPressureMpa: pMaxMpa,
    meanContactPressureMpa: pMeanMpa,
    maxSubsurfaceShearMpa: tauMaxMpa,
    subsurfaceShearDepthMm: zShearMm,
    carterTractionForceKn: carterTractionKn,
    maxAdhesionForceKn: maxAdhesionKn,
    adhesionUtilization: carterFrac,
    appliedDerailmentRatioLV: appliedLV,
    nadalLimitLV: nadalLimit,
    derailmentSafetyFactor: derailSF,
    passesNadalDerailmentCheck: appliedLV <= nadalLimit,
    klingelWavelengthM: klingelM,
  };
}
