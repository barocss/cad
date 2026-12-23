// Planar Four-Bar Linkage & Offset Slider-Crank Mechanism
// Kinematic & Quasi-Static Force/Torque Solver (Grashof Classification, Vector-Loop Position,
// Velocity, Acceleration, Coupler Curves, Transmission Angle & Instantaneous Crank Torque).
//
// Reference formulation: Norton, Design of Machinery (Analytical Vector-Loop Kinematics).

export type GrashofClassKind =
  | 'crank-rocker'
  | 'double-crank'
  | 'grashof-double-rocker'
  | 'rocker-crank'
  | 'change-point'
  | 'non-grashof-triple-rocker'
  | 'invalid';

export interface GrashofClassificationResult {
  readonly kind: GrashofClassKind;
  readonly isValidAssembly: boolean;
  readonly isGrashof: boolean;
  /** True if input link L2 can perform a full 360-degree continuous revolution. */
  readonly inputFullRotation: boolean;
  readonly shortestMM: number;
  readonly longestMM: number;
}

/**
 * Classifies a planar four-bar linkage (L1 ground, L2 input crank, L3 coupler, L4 output rocker)
 * according to Grashof's law.
 */
export function classifyGrashofFourBar(
  groundL1MM: number,
  crankL2MM: number,
  couplerL3MM: number,
  rockerL4MM: number,
): GrashofClassificationResult {
  const links = [groundL1MM, crankL2MM, couplerL3MM, rockerL4MM];
  if (links.some(v => !Number.isFinite(v) || !(v > 0))) {
    return { kind: 'invalid', isValidAssembly: false, isGrashof: false, inputFullRotation: false, shortestMM: 0, longestMM: 0 };
  }
  const sorted = [...links].sort((a, b) => a - b);
  const [S, P, Q, L] = sorted;
  if (L >= S + P + Q - 1e-9) {
    return { kind: 'invalid', isValidAssembly: false, isGrashof: false, inputFullRotation: false, shortestMM: S, longestMM: L };
  }

  const diff = S + L - (P + Q);
  if (Math.abs(diff) <= 1e-9) {
    return {
      kind: 'change-point',
      isValidAssembly: true,
      isGrashof: true,
      inputFullRotation: Math.abs(crankL2MM - S) <= 1e-9 || Math.abs(groundL1MM - S) <= 1e-9,
      shortestMM: S,
      longestMM: L,
    };
  }
  if (diff > 0) {
    return {
      kind: 'non-grashof-triple-rocker',
      isValidAssembly: true,
      isGrashof: false,
      inputFullRotation: false,
      shortestMM: S,
      longestMM: L,
    };
  }

  // Strictly Grashof (S + L < P + Q)
  if (crankL2MM === S) {
    return { kind: 'crank-rocker', isValidAssembly: true, isGrashof: true, inputFullRotation: true, shortestMM: S, longestMM: L };
  }
  if (groundL1MM === S) {
    return { kind: 'double-crank', isValidAssembly: true, isGrashof: true, inputFullRotation: true, shortestMM: S, longestMM: L };
  }
  if (couplerL3MM === S) {
    return { kind: 'grashof-double-rocker', isValidAssembly: true, isGrashof: true, inputFullRotation: false, shortestMM: S, longestMM: L };
  }
  return { kind: 'rocker-crank', isValidAssembly: true, isGrashof: true, inputFullRotation: false, shortestMM: S, longestMM: L };
}

export interface FourBarLinkageSpec {
  readonly groundL1MM: number;
  readonly crankL2MM: number;
  readonly couplerL3MM: number;
  readonly rockerL4MM: number;
  /** Input crank angles theta2 in degrees to evaluate. */
  readonly crankAnglesDeg: readonly number[];
  /** Constant input angular velocity omega2 in rad/s (default: 1.0 rad/s). */
  readonly omega2RadPerS?: number;
  /** Constant input angular acceleration alpha2 in rad/s^2 (default: 0). */
  readonly alpha2RadPerS2?: number;
  /** Assembly mode: 'open' (elbow up, default) or 'crossed' (elbow down). */
  readonly circuit?: 'open' | 'crossed';
  /** Optional coupler tracer point P in polar coordinates [radiusFromA_MM, angleFromLink3Deg]. */
  readonly couplerPoint?: { readonly radiusMM: number; readonly angleDeg: number };
}

export interface FourBarPoseResult {
  readonly theta2Deg: number;
  readonly assembled: boolean;
  readonly theta3Deg: number;
  readonly theta4Deg: number;
  /** Transmission angle mu in [0, 90] deg between coupler and rocker (good design: >= 40 deg). */
  readonly transmissionAngleDeg: number;
  /** Joint coordinates [x, y] in mm. */
  readonly jointA: readonly [number, number];
  readonly jointB: readonly [number, number];
  readonly couplerPointP: readonly [number, number];
  /** Angular velocities (rad/s) and accelerations (rad/s^2) of coupler & rocker. */
  readonly omega3RadPerS: number;
  readonly omega4RadPerS: number;
  readonly alpha3RadPerS2: number;
  readonly alpha4RadPerS2: number;
  /** Linear velocity (mm/s) and acceleration (mm/s^2) of coupler tracer point P. */
  readonly couplerVelocityMMPerS: readonly [number, number];
  readonly couplerAccelerationMMPerS2: readonly [number, number];
}

export interface FourBarKinematicsResult {
  readonly grashof: GrashofClassificationResult;
  readonly poses: readonly FourBarPoseResult[];
  readonly minTransmissionAngleDeg: number;
  readonly maxTransmissionAngleDeg: number;
  readonly rockerSweepDeg: number;
  readonly passesTransmissionGuideline40Deg: boolean;
}

/**
 * Solves exact closed-form vector-loop position, velocity, acceleration, coupler trajectory,
 * and transmission angle across a sequence of input crank angles for a planar four-bar linkage.
 */
export function solveFourBarKinematics(spec: FourBarLinkageSpec): FourBarKinematicsResult {
  const { groundL1MM: L1, crankL2MM: L2, couplerL3MM: L3, rockerL4MM: L4 } = spec;
  if (![L1, L2, L3, L4].every(v => Number.isFinite(v) && v > 0)) {
    throw new RangeError('solveFourBarKinematics: link lengths L1..L4 must be finite and positive');
  }
  const grashof = classifyGrashofFourBar(L1, L2, L3, L4);
  if (!grashof.isValidAssembly) {
    throw new RangeError('Four-bar link lengths violate triangle inequality and cannot assemble.');
  }

  const w2 = spec.omega2RadPerS ?? 1.0;
  const a2 = spec.alpha2RadPerS2 ?? 0;
  if (spec.circuit !== undefined && spec.circuit !== 'open' && spec.circuit !== 'crossed') {
    throw new RangeError(`solveFourBarKinematics: circuit must be 'open' or 'crossed'`);
  }
  const sign = spec.circuit === 'crossed' ? -1 : 1; // +1 = B above chord A->O4 (open)
  const rp = spec.couplerPoint?.radiusMM ?? L3 * 0.5;
  const deltaP = ((spec.couplerPoint?.angleDeg ?? 0) * Math.PI) / 180;
  if (!Number.isFinite(w2) || !Number.isFinite(a2) || !Number.isFinite(rp) || !Number.isFinite(deltaP)) {
    throw new RangeError('solveFourBarKinematics: omega2, alpha2, and couplerPoint must be finite');
  }
  for (let i = 0; i < spec.crankAnglesDeg.length; i++) {
    if (!Number.isFinite(spec.crankAnglesDeg[i])) {
      throw new RangeError(`solveFourBarKinematics: crankAnglesDeg[${i}] must be finite (got ${String(spec.crankAnglesDeg[i])})`);
    }
  }

  const poses: FourBarPoseResult[] = [];
  let minMu = Infinity;
  let maxMu = -Infinity;

  // Unwrap theta4Deg continuously across assembled poses (including across toggle dead-zones crossing +-180 deg)
  let prevRawTh4: number | null = null;
  let curUnwrappedTh4 = 0;
  let minUnwrappedTh4 = Infinity;
  let maxUnwrappedTh4 = -Infinity;

  for (const th2Deg of spec.crankAnglesDeg) {
    const th2 = (th2Deg * Math.PI) / 180;
    const ax = L2 * Math.cos(th2);
    const ay = L2 * Math.sin(th2);

    // Distance from joint A to ground pivot O4 = (L1, 0)
    const dx = L1 - ax;
    const dy = -ay;
    const d = Math.hypot(dx, dy);

    if (d > L3 + L4 + 1e-9 || d < Math.abs(L3 - L4) - 1e-9 || d < 1e-12) {
      poses.push({
        theta2Deg: th2Deg,
        assembled: false,
        theta3Deg: NaN,
        theta4Deg: NaN,
        transmissionAngleDeg: NaN,
        jointA: [ax, ay],
        jointB: [NaN, NaN],
        couplerPointP: [NaN, NaN],
        omega3RadPerS: NaN,
        omega4RadPerS: NaN,
        alpha3RadPerS2: NaN,
        alpha4RadPerS2: NaN,
        couplerVelocityMMPerS: [NaN, NaN],
        couplerAccelerationMMPerS2: [NaN, NaN],
      });
      continue;
    }

    // Exact circle-circle intersection for joint B
    const aChord = (L3 * L3 - L4 * L4 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, L3 * L3 - aChord * aChord));
    const ux = dx / d;
    const uy = dy / d;
    const bx = ax + aChord * ux - sign * h * uy;
    const by = ay + aChord * uy + sign * h * ux;

    const th3 = Math.atan2(by - ay, bx - ax);
    const th4 = Math.atan2(by, bx - L1);
    const th3Deg = (th3 * 180) / Math.PI;
    const th4Deg = (th4 * 180) / Math.PI;

    // Transmission angle mu in [0, 90] deg
    const cosGamma = Math.max(-1, Math.min(1, (L3 * L3 + L4 * L4 - d * d) / (2 * L3 * L4)));
    const gammaDeg = (Math.acos(cosGamma) * 180) / Math.PI;
    const muDeg = Math.min(gammaDeg, 180 - gammaDeg);

    if (muDeg < minMu) minMu = muDeg;
    if (muDeg > maxMu) maxMu = muDeg;

    if (prevRawTh4 === null) {
      curUnwrappedTh4 = th4Deg;
      minUnwrappedTh4 = curUnwrappedTh4;
      maxUnwrappedTh4 = curUnwrappedTh4;
    } else {
      let deltaTh4 = th4Deg - prevRawTh4;
      while (deltaTh4 > 180) deltaTh4 -= 360;
      while (deltaTh4 < -180) deltaTh4 += 360;
      curUnwrappedTh4 += deltaTh4;
      if (curUnwrappedTh4 < minUnwrappedTh4) minUnwrappedTh4 = curUnwrappedTh4;
      if (curUnwrappedTh4 > maxUnwrappedTh4) maxUnwrappedTh4 = curUnwrappedTh4;
    }
    prevRawTh4 = th4Deg;

    // Analytical velocities (Norton Eq. 6.18)
    const sin34 = Math.sin(th3 - th4);
    const w3 = Math.abs(sin34) > 1e-12 ? (L2 * w2 * Math.sin(th4 - th2)) / (L3 * sin34) : 0;
    const w4 = Math.abs(sin34) > 1e-12 ? (L2 * w2 * Math.sin(th3 - th2)) / (L4 * sin34) : 0;

    // Analytical accelerations (2x2 linear vector-loop system)
    const Rx = L2 * a2 * Math.sin(th2) + L2 * w2 * w2 * Math.cos(th2) +
      L3 * w3 * w3 * Math.cos(th3) - L4 * w4 * w4 * Math.cos(th4);
    const Ry = -L2 * a2 * Math.cos(th2) + L2 * w2 * w2 * Math.sin(th2) +
      L3 * w3 * w3 * Math.sin(th3) - L4 * w4 * w4 * Math.sin(th4);
    const detA = L3 * L4 * sin34;
    const a3 = Math.abs(detA) > 1e-12 ? (-Rx * L4 * Math.cos(th4) - Ry * L4 * Math.sin(th4)) / detA : 0;
    const a4 = Math.abs(detA) > 1e-12 ? (-L3 * Math.sin(th3) * Ry - L3 * Math.cos(th3) * Rx) / detA : 0;

    // Coupler tracer point P = A + rp * e^{i*(th3 + deltaP)}
    const psi = th3 + deltaP;
    const cosP = Math.cos(psi);
    const sinP = Math.sin(psi);
    const px = ax + rp * cosP;
    const py = ay + rp * sinP;

    const vpx = -L2 * w2 * Math.sin(th2) - rp * w3 * sinP;
    const vpy = L2 * w2 * Math.cos(th2) + rp * w3 * cosP;
    const apx = -L2 * a2 * Math.sin(th2) - L2 * w2 * w2 * Math.cos(th2) -
      rp * a3 * sinP - rp * w3 * w3 * cosP;
    const apy = L2 * a2 * Math.cos(th2) - L2 * w2 * w2 * Math.sin(th2) +
      rp * a3 * cosP - rp * w3 * w3 * sinP;

    poses.push({
      theta2Deg: th2Deg,
      assembled: true,
      theta3Deg: th3Deg,
      theta4Deg: th4Deg,
      transmissionAngleDeg: muDeg,
      jointA: [ax, ay],
      jointB: [bx, by],
      couplerPointP: [px, py],
      omega3RadPerS: w3,
      omega4RadPerS: w4,
      alpha3RadPerS2: a3,
      alpha4RadPerS2: a4,
      couplerVelocityMMPerS: [vpx, vpy],
      couplerAccelerationMMPerS2: [apx, apy],
    });
  }

  const rockerSweepDeg = Number.isFinite(minUnwrappedTh4)
    ? Math.min(360, maxUnwrappedTh4 - minUnwrappedTh4)
    : 0;

  return {
    grashof,
    poses,
    minTransmissionAngleDeg: Number.isFinite(minMu) ? minMu : 0,
    maxTransmissionAngleDeg: Number.isFinite(maxMu) ? maxMu : 0,
    rockerSweepDeg,
    passesTransmissionGuideline40Deg: Number.isFinite(minMu) && minMu >= 40,
  };
}

export interface SliderCrankSpec {
  /** Crank throw radius r in mm. */
  readonly crankRadiusMM: number;
  /** Connecting rod center-to-center length l in mm (> r + |offsetMM|). */
  readonly conRodLengthMM: number;
  /** Optional slider line-of-action Y offset e in mm (default: 0 = inline). */
  readonly offsetMM?: number;
  /** Crank angles in degrees from +X axis (0 = inline TDC when offsetMM === 0; exact dead-centers are tdcAngleDeg / bdcAngleDeg). */
  readonly crankAnglesDeg: readonly number[];
  /** Crank rotational speed in RPM (default: 1000 RPM). */
  readonly crankRpm?: number;
  /** Optional constant axial piston/gas force resisting +X motion (N, e.g. +5000 N cylinder pressure pushing toward -X). */
  readonly pistonForceN?: number;
}

export interface SliderCrankPoseResult {
  readonly crankAngleDeg: number;
  /** Connecting rod obliquity angle phi in degrees. */
  readonly conRodAngleDeg: number;
  /** Piston/slider pin X position from crank center (mm). */
  readonly sliderPositionMM: number;
  /** Slider linear velocity (m/s) and acceleration (m/s^2). */
  readonly sliderVelocityMPerS: number;
  readonly sliderAccelerationMPerS2: number;
  /** Connecting rod axial compressive force (N) and cylinder wall side thrust (N). */
  readonly conRodForceN: number;
  readonly wallSideThrustN: number;
  /** Instantaneous crank output torque produced by pistonForceN (N*m). */
  readonly crankTorqueNm: number;
}

export interface SliderCrankKinematicsResult {
  readonly strokeMM: number;
  /** Exact crank angle (deg) of Top Dead Center (maximum slider extension, zero piston speed). */
  readonly tdcAngleDeg: number;
  /** Exact crank angle (deg) of Bottom Dead Center (minimum slider extension, zero piston speed). */
  readonly bdcAngleDeg: number;
  readonly crankOmegaRadPerS: number;
  readonly poses: readonly SliderCrankPoseResult[];
  readonly maxSliderSpeedMPerS: number;
  readonly maxSliderAccelerationMPerS2: number;
  readonly peakCrankTorqueNm: number;
  readonly maxConRodAngleDeg: number;
}

/**
 * Solves exact inline or offset reciprocating slider-crank position, velocity, acceleration,
 * connecting-rod force, cylinder wall side thrust, and instantaneous crank torque.
 */
export function solveSliderCrankKinematics(spec: SliderCrankSpec): SliderCrankKinematicsResult {
  const r = spec.crankRadiusMM;
  const l = spec.conRodLengthMM;
  const e = spec.offsetMM ?? 0;
  const rpm = spec.crankRpm ?? 1000;
  const Fp = spec.pistonForceN ?? 0;

  if (![r, l, e, rpm, Fp].every(Number.isFinite)) {
    throw new RangeError(
      'solveSliderCrankKinematics: crankRadiusMM, conRodLengthMM, offsetMM, crankRpm, and pistonForceN must be finite numbers.',
    );
  }
  if (!(r > 0) || !(l > r + Math.abs(e))) {
    throw new RangeError('SliderCrankSpec requires crankRadiusMM > 0 and conRodLengthMM > crankRadiusMM + |offsetMM|.');
  }
  for (let i = 0; i < spec.crankAnglesDeg.length; i++) {
    if (!Number.isFinite(spec.crankAnglesDeg[i])) {
      throw new RangeError(
        `solveSliderCrankKinematics: crankAnglesDeg[${i}] must be finite (got ${String(spec.crankAnglesDeg[i])}).`,
      );
    }
  }

  const omega = (2 * Math.PI * rpm) / 60;

  // Exact stroke and true dead-center crank angles for inline or offset slider-crank:
  const strokeMM = Math.sqrt((l + r) * (l + r) - e * e) - Math.sqrt((l - r) * (l - r) - e * e);
  const tdcAngleDeg = (Math.asin(e / (l + r)) * 180) / Math.PI;
  const bdcAngleDeg = 180 + (Math.asin(e / (l - r)) * 180) / Math.PI;

  const poses: SliderCrankPoseResult[] = [];
  let maxSpeed = 0;
  let maxAccel = 0;
  let peakTorque = 0;
  let maxPhiDeg = 0;

  for (const deg of spec.crankAnglesDeg) {
    const th = (deg * Math.PI) / 180;
    const sinTh = Math.sin(th);
    const cosTh = Math.cos(th);

    const sinPhi = (r * sinTh - e) / l;
    const phi = Math.asin(Math.max(-1, Math.min(1, sinPhi)));
    const cosPhi = Math.cos(phi);
    const phiDeg = (phi * 180) / Math.PI;

    // Exact position (mm), velocity (mm/s -> m/s), acceleration (mm/s^2 -> m/s^2)
    const xMM = r * cosTh + l * cosPhi;
    const phiDot = (r * omega * cosTh) / (l * cosPhi);
    const xDotMM = -r * omega * sinTh - l * phiDot * sinPhi;
    const phiDDot = (-r * omega * omega * sinTh + l * phiDot * phiDot * sinPhi) / (l * cosPhi);
    const xDDotMM = -r * omega * omega * cosTh - l * phiDDot * sinPhi - l * phiDot * phiDot * cosPhi;

    const vMPerS = xDotMM * 1e-3;
    const aMPerS2 = xDDotMM * 1e-3;

    // Quasi-static piston pressure force Fp pushing toward -X (expansion stroke -> positive CCW torque for sin(th+phi) > 0)
    const conRodForceN = Fp / cosPhi;
    const wallSideThrustN = Fp * Math.tan(phi);
    // Exact virtual work: P_piston = Fp * (-xDot) = T * omega => T = Fp * r * sin(th + phi) / cos(phi)
    const crankTorqueNm = (Fp * r * Math.sin(th + phi)) / (cosPhi * 1000);

    if (Math.abs(vMPerS) > maxSpeed) maxSpeed = Math.abs(vMPerS);
    if (Math.abs(aMPerS2) > maxAccel) maxAccel = Math.abs(aMPerS2);
    if (Math.abs(crankTorqueNm) > peakTorque) peakTorque = Math.abs(crankTorqueNm);
    if (Math.abs(phiDeg) > maxPhiDeg) maxPhiDeg = Math.abs(phiDeg);

    poses.push({
      crankAngleDeg: deg,
      conRodAngleDeg: phiDeg,
      sliderPositionMM: xMM,
      sliderVelocityMPerS: vMPerS,
      sliderAccelerationMPerS2: aMPerS2,
      conRodForceN,
      wallSideThrustN,
      crankTorqueNm,
    });
  }

  return {
    strokeMM,
    tdcAngleDeg,
    bdcAngleDeg,
    crankOmegaRadPerS: omega,
    poses,
    maxSliderSpeedMPerS: maxSpeed,
    maxSliderAccelerationMPerS2: maxAccel,
    peakCrankTorqueNm: peakTorque,
    maxConRodAngleDeg: maxPhiDeg,
  };
}
