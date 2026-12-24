// #2398 Wave 24 Item 2: Cycloidal Pin-Wheel Speed Reducer (Epitrochoid Profile & Multi-Roller Contact)

import { assertAllFiniteFields, assertIntegerRange, assertPositive } from '../internal/validation.js';

const MAX_CYCLOIDAL_LOBES = 1_000;
const MAX_CYCLOIDAL_SAMPLES = 10_000;

export interface CycloidalDriveInput {
  /** Number of cycloidal disc lobes z1 (equals reduction ratio i = z1; ring pin count z2 = z1 + 1). */
  readonly lobeCount: number;
  /** Ring pin-circle pitch radius R_p in mm. */
  readonly pinCircleRadiusMm: number;
  /** Eccentric crank offset e in mm. */
  readonly eccentricityMm: number;
  /** Fixed housing pin roller radius r_r in mm. */
  readonly pinRollerRadiusMm: number;
  /** Axial thickness b of a single cycloidal disc in mm. */
  readonly discThicknessMm: number;
  /** Output torque T_out transmitted by this disc in N*m. */
  readonly outputTorqueNm: number;
  /** Number of boundary profile sample points per revolution (default 360). */
  readonly profileSampleCount?: number;
  /** Steel Young's modulus E in MPa (default 207000 MPa). */
  readonly elasticModulusMpa?: number;
  /** Poisson's ratio nu (default 0.3). */
  readonly poissonRatio?: number;
}

export interface CycloidalDriveResult {
  readonly reductionRatio: number;
  readonly ringPinCount: number;
  /** Shortening / epitrochoid ratio K1 = e * z2 / Rp (must be < 1). */
  readonly shorteningRatioK1: number;
  readonly minConvexCurvatureRadiusMm: number;
  readonly undercutFree: boolean;
  readonly activePinCount: number;
  readonly maxPinContactForceN: number;
  readonly maxHertzContactStressMpa: number;
  readonly maxPressureAngleDeg: number;
  readonly discOuterRadiusMm: number;
  readonly discRootRadiusMm: number;
  readonly profilePointsMm: readonly (readonly [number, number])[];
}

/**
 * Generates an exact equidistant curtate epitrochoid cycloidal disc profile and evaluates
 * undercut/cusp safety, simultaneous multi-roller torque load sharing (Malhotra), and
 * peak Hertzian line-contact stress.
 */
export function analyzeCycloidalDrive(
  input: CycloidalDriveInput,
): CycloidalDriveResult {
  assertAllFiniteFields(input, 'analyzeCycloidalDrive');
  const z1 = Math.round(input.lobeCount);
  const Rp = input.pinCircleRadiusMm;
  const e = input.eccentricityMm;
  const rr = input.pinRollerRadiusMm;
  const b = input.discThicknessMm;

  assertIntegerRange(z1, 'lobeCount', 3, MAX_CYCLOIDAL_LOBES);
  if (Rp <= 0 || e <= 0 || rr <= 0 || b <= 0 || input.outputTorqueNm < 0) {
    throw new Error('Pin circle radius, eccentricity, roller radius, and thickness must be positive.');
  }
  const z2 = z1 + 1;
  const K1 = (e * z2) / Rp;
  const samples = Math.max(72, Math.round(input.profileSampleCount ?? 360));
  assertIntegerRange(samples, 'profileSampleCount', 72, MAX_CYCLOIDAL_SAMPLES);
  const E = input.elasticModulusMpa ?? 207_000;
  const nu = input.poissonRatio ?? 0.3;
  assertPositive(E, 'elasticModulusMpa');
  if (nu <= -1 || nu >= 0.5) {
    throw new RangeError(`poissonRatio must be in (-1, 0.5) (got ${nu}).`);
  }

  const profilePointsMm: [number, number][] = [];
  for (let i = 0; i < samples; i++) {
    const th = (2 * Math.PI * i) / samples;
    const phi = z1 * th;

    // Contact pressure angle psi(theta)
    const psi = Math.atan2(Math.sin(phi), 1 / K1 - Math.cos(phi));

    // Exact equidistant curtate epitrochoid point (outward normal angle is th - psi for base Rp*cos(th) - e*cos(z2*th))
    const x = Rp * Math.cos(th) - rr * Math.cos(th - psi) - e * Math.cos(z2 * th);
    const y = Rp * Math.sin(th) - rr * Math.sin(th - psi) - e * Math.sin(z2 * th);
    profilePointsMm.push([x, y]);
  }

  // Evaluate aliasing-free lobe invariants over a single symmetric half-lobe phi in [0, pi]
  // plus exact closed-form Litvin extrema so high reduction ratios (z1 up to 1000) never alias (#5281).
  let minConvexRadius = Infinity;
  let maxRadius = 0;
  let minRadius = Infinity;

  const evalBaseConvexRhoAtCosPhi = (u: number): void => {
    const speedSq = Rp * Rp * Math.max(0, 1 + K1 * K1 - 2 * K1 * u);
    const cross = Rp * Rp * (1 + K1 * K1 * z2 - K1 * (1 + z2) * u);
    if (cross > 1e-12 && speedSq > 0) {
      const rhoBase = Math.pow(speedSq, 1.5) / cross;
      if (rhoBase < minConvexRadius) {
        minConvexRadius = rhoBase;
      }
    }
  };

  // Exact closed-form Litvin critical point for minimum convex base curvature radius
  const uStar = (2 - z2 + K1 * K1 * (2 * z2 - 1)) / (K1 * (z2 + 1));
  if (uStar >= -1 && uStar <= 1) {
    evalBaseConvexRhoAtCosPhi(uStar);
  }
  evalBaseConvexRhoAtCosPhi(1);
  evalBaseConvexRhoAtCosPhi(-1);

  const HALF_LOBE_SCAN_STEPS = 720;
  for (let i = 0; i <= HALF_LOBE_SCAN_STEPS; i++) {
    const phi = (Math.PI * i) / HALF_LOBE_SCAN_STEPS;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    const psi = Math.atan2(sinPhi, 1 / K1 - cosPhi);

    // Radius in rotating frame (independent of theta, depends only on lobe phase phi = z1 * theta)
    const xRot = Rp - rr * Math.cos(psi) - e * cosPhi;
    const yRot = rr * Math.sin(psi) - e * sinPhi;
    const r = Math.hypot(xRot, yRot);
    if (r > maxRadius) maxRadius = r;
    if (r < minRadius) minRadius = r;

    evalBaseConvexRhoAtCosPhi(cosPhi);
  }

  // Exact closed-form maximum contact pressure angle: psi_max = asin(K1) for K1 < 1
  const maxPressureAngleRad =
    K1 < 1 ? Math.asin(K1) : K1 === 1 ? Math.PI / 2 : Math.PI;

  const undercutFree = K1 < 1.0 && minConvexRadius > rr;

  // Simultaneous multi-roller load sharing across active half of z2 pins (Malhotra model):
  // Instantaneous torque arm of pin k at angle phi_k = 2*pi*k/z2 is l_k = Rp * sin(psi_k)
  // Wait: exact lever arm from disc center to contact normal line is:
  // l_k = e * z1 * sin(phi_k) / sqrt(1 + K1^2 - 2*K1*cos(phi_k))
  const armsMm: number[] = [];
  let sumArmSqMm2 = 0;
  let maxArmMm = 0;
  for (let k = 0; k < z2; k++) {
    const phi = (2 * Math.PI * k) / z2;
    const sinPhi = Math.sin(phi);
    if (sinPhi > 1e-9) {
      const denom = Math.sqrt(Math.max(1e-12, 1 + K1 * K1 - 2 * K1 * Math.cos(phi)));
      const arm = (e * z1 * sinPhi) / denom;
      armsMm.push(arm);
      sumArmSqMm2 += arm * arm;
      if (arm > maxArmMm) maxArmMm = arm;
    }
  }

  const torqueNmm = input.outputTorqueNm * 1000;
  const maxPinContactForceN = sumArmSqMm2 > 0 ? (torqueNmm * maxArmMm) / sumArmSqMm2 : 0;

  // Hertzian line-contact stress at worst-case convex flank curvature (R_disc = max(rr*0.2, minConvexRadius - rr))
  const eStar = E / (2 * (1 - nu * nu));
  const rhoDisc = Math.max(rr * 0.25, minConvexRadius - rr);
  const invReq = 1 / rr + 1 / rhoDisc;
  const maxHertzContactStressMpa =
    maxPinContactForceN > 0
      ? Math.sqrt((maxPinContactForceN * eStar * invReq) / (Math.PI * b))
      : 0;

  return {
    reductionRatio: z1,
    ringPinCount: z2,
    shorteningRatioK1: K1,
    minConvexCurvatureRadiusMm: minConvexRadius,
    undercutFree,
    activePinCount: armsMm.length,
    maxPinContactForceN,
    maxHertzContactStressMpa,
    maxPressureAngleDeg: (maxPressureAngleRad * 180) / Math.PI,
    discOuterRadiusMm: maxRadius,
    discRootRadiusMm: minRadius,
    profilePointsMm,
  };
}
