// #2417 Wave 27 Item 1: Planar 4-Bar Linkage (Grashof/Transmission Angle) & Offset Slider-Crank Kinematics

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export type GrashofClass =
  | 'crank-rocker'
  | 'double-crank'
  | 'grashof-double-rocker'
  | 'change-point'
  | 'non-grashof-triple-rocker';

export type LinkageAssemblyMode = 'open' | 'crossed';

export interface FourBarLinkageInput {
  /** Fixed ground link length L1 (distance between pivots O2 and O4). */
  readonly groundLength: number;
  /** Input link length L2 (crank). */
  readonly crankLength: number;
  /** Coupler link length L3. */
  readonly couplerLength: number;
  /** Output link length L4 (rocker). */
  readonly rockerLength: number;
  /** Input crank angle theta2 in degrees measured CCW from O2->O4 ground line. */
  readonly crankAngleDeg: number;
  /** Input crank angular velocity omega2 in rad/s (default 1.0 rad/s). */
  readonly crankOmegaRadS?: number;
  /** Geometric assembly branch ('open' or 'crossed', default 'open'). */
  readonly assemblyMode?: LinkageAssemblyMode;
  /** Optional coupler point distance from crank pin A. */
  readonly couplerPointRadius?: number;
  /** Optional coupler point angle offset in degrees CCW from coupler line A->B. */
  readonly couplerPointAngleDeg?: number;
}

export interface FourBarLinkageResult {
  readonly isGrashof: boolean;
  readonly grashofClass: GrashofClass;
  readonly assemblableAtAngle: boolean;
  readonly pinA: readonly [number, number];
  readonly pinB: readonly [number, number] | null;
  readonly couplerPoint: readonly [number, number] | null;
  readonly couplerAngleDeg: number | null;
  readonly rockerAngleDeg: number | null;
  readonly couplerOmegaRadS: number | null;
  readonly rockerOmegaRadS: number | null;
  readonly transmissionAngleDeg: number | null;
  readonly minTransmissionAngleDeg: number | null;
  readonly maxTransmissionAngleDeg: number | null;
  readonly transmissionAngleGood: boolean;
}

export interface OffsetSliderCrankInput {
  /** Crank radius r. */
  readonly crankRadius: number;
  /** Connecting rod length l (must exceed crankRadius + |offset| for full rotation). */
  readonly connectingRodLength: number;
  /** Perpendicular slider line offset e from crank center (+ above ground line, default 0). */
  readonly sliderOffset?: number;
  /** Crank angle theta2 in degrees CCW from +X slider axis. */
  readonly crankAngleDeg: number;
  /** Crank angular velocity omega2 in rad/s (default 1.0 rad/s). */
  readonly crankOmegaRadS?: number;
}

export interface OffsetSliderCrankResult {
  readonly fullRotationCapable: boolean;
  readonly strokeLength: number;
  readonly quickReturnTimeRatio: number;
  readonly connectingRodAngleDeg: number;
  readonly connectingRodOmegaRadS: number;
  readonly pistonPosition: number;
  readonly pistonVelocity: number;
  readonly pistonAcceleration: number;
  readonly maxRodObliquityDeg: number;
}

function classifyGrashof(l1: number, l2: number, l3: number, l4: number): {
  isGrashof: boolean;
  grashofClass: GrashofClass;
} {
  const sorted = [l1, l2, l3, l4].sort((a, b) => a - b);
  const s = sorted[0];
  const p = sorted[1];
  const q = sorted[2];
  const l = sorted[3];
  const diff = s + l - (p + q);
  if (Math.abs(diff) <= 1e-9 * (p + q)) {
    return { isGrashof: true, grashofClass: 'change-point' };
  }
  if (diff > 0) {
    return { isGrashof: false, grashofClass: 'non-grashof-triple-rocker' };
  }
  if (Math.abs(l1 - s) <= 1e-9) {
    return { isGrashof: true, grashofClass: 'double-crank' };
  }
  if (Math.abs(l2 - s) <= 1e-9 || Math.abs(l4 - s) <= 1e-9) {
    return { isGrashof: true, grashofClass: 'crank-rocker' };
  }
  return { isGrashof: true, grashofClass: 'grashof-double-rocker' };
}

/**
 * Solves planar 4-bar linkage Grashof classification, closed-form vector-loop position,
 * coupler & rocker angular velocities, coupler point coordinates, and transmission angle limits.
 */
export function analyzeFourBarLinkage(
  input: FourBarLinkageInput,
): FourBarLinkageResult {
  const { groundLength: l1, crankLength: l2, couplerLength: l3, rockerLength: l4 } = input;
  if (l1 <= 0 || l2 <= 0 || l3 <= 0 || l4 <= 0) {
    throw new Error('All four link lengths must be positive.');
  }
  const { isGrashof, grashofClass } = classifyGrashof(l1, l2, l3, l4);
  const th2 = input.crankAngleDeg * DEG_TO_RAD;
  const omega2 = input.crankOmegaRadS ?? 1.0;
  const mode: LinkageAssemblyMode = input.assemblyMode ?? 'open';

  const ax = l2 * Math.cos(th2);
  const ay = l2 * Math.sin(th2);
  const pinA: [number, number] = [ax, ay];

  // Extreme transmission angles for full-crank mechanisms (at theta2 = 0 and 180 deg)
  let minTransmissionAngleDeg: number | null = null;
  let maxTransmissionAngleDeg: number | null = null;
  if (grashofClass === 'crank-rocker' || grashofClass === 'double-crank') {
    const dMin = Math.abs(l1 - l2);
    const dMax = l1 + l2;
    const cosMuMin = (l3 * l3 + l4 * l4 - dMin * dMin) / (2 * l3 * l4);
    const cosMuMax = (l3 * l3 + l4 * l4 - dMax * dMax) / (2 * l3 * l4);
    if (Math.abs(cosMuMin) <= 1 + 1e-9 && Math.abs(cosMuMax) <= 1 + 1e-9) {
      const a1 = Math.acos(Math.max(-1, Math.min(1, cosMuMin))) * RAD_TO_DEG;
      const a2 = Math.acos(Math.max(-1, Math.min(1, cosMuMax))) * RAD_TO_DEG;
      minTransmissionAngleDeg = Math.min(a1, a2);
      maxTransmissionAngleDeg = Math.max(a1, a2);
    }
  }

  // Distance from pin A to fixed ground pivot O4 = (l1, 0)
  const dx = l1 - ax;
  const dy = -ay;
  const d = Math.hypot(dx, dy);

  if (d < Math.abs(l3 - l4) - 1e-9 || d > l3 + l4 + 1e-9 || d < 1e-12) {
    return {
      isGrashof,
      grashofClass,
      assemblableAtAngle: false,
      pinA,
      pinB: null,
      couplerPoint: null,
      couplerAngleDeg: null,
      rockerAngleDeg: null,
      couplerOmegaRadS: null,
      rockerOmegaRadS: null,
      transmissionAngleDeg: null,
      minTransmissionAngleDeg,
      maxTransmissionAngleDeg,
      transmissionAngleGood: false,
    };
  }

  // Circle-circle intersection of (A, l3) and (O4, l4)
  const aDist = (l3 * l3 - l4 * l4 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l3 * l3 - aDist * aDist));
  const ux = dx / d;
  const uy = dy / d;
  // Open branch keeps B above A->O4 line (+perp), crossed keeps below (-perp)
  const sign = mode === 'open' ? 1 : -1;
  const bx = ax + aDist * ux - sign * h * uy;
  const by = ay + aDist * uy + sign * h * ux;
  const pinB: [number, number] = [bx, by];

  const th3 = Math.atan2(by - ay, bx - ax);
  const th4 = Math.atan2(by, bx - l1);

  const cosMu = Math.max(-1, Math.min(1, (l3 * l3 + l4 * l4 - d * d) / (2 * l3 * l4)));
  const transmissionAngleDeg = Math.acos(cosMu) * RAD_TO_DEG;

  const sinDiff = Math.sin(th3 - th4);
  const couplerOmegaRadS =
    Math.abs(sinDiff) > 1e-9 ? (l2 * omega2 * Math.sin(th4 - th2)) / (l3 * sinDiff) : 0;
  const rockerOmegaRadS =
    Math.abs(sinDiff) > 1e-9 ? (l2 * omega2 * Math.sin(th2 - th3)) / (l4 * -sinDiff) : 0;

  let couplerPoint: [number, number] | null = null;
  if (input.couplerPointRadius !== undefined) {
    const rp = input.couplerPointRadius;
    const phiP = th3 + (input.couplerPointAngleDeg ?? 0) * DEG_TO_RAD;
    couplerPoint = [ax + rp * Math.cos(phiP), ay + rp * Math.sin(phiP)];
  }

  const worstDev =
    minTransmissionAngleDeg !== null && maxTransmissionAngleDeg !== null
      ? Math.min(minTransmissionAngleDeg, 180 - maxTransmissionAngleDeg)
      : Math.min(transmissionAngleDeg, 180 - transmissionAngleDeg);

  return {
    isGrashof,
    grashofClass,
    assemblableAtAngle: true,
    pinA,
    pinB,
    couplerPoint,
    couplerAngleDeg: th3 * RAD_TO_DEG,
    rockerAngleDeg: th4 * RAD_TO_DEG,
    couplerOmegaRadS,
    rockerOmegaRadS,
    transmissionAngleDeg,
    minTransmissionAngleDeg,
    maxTransmissionAngleDeg,
    transmissionAngleGood: worstDev >= 40,
  };
}

/**
 * Analyzes an inline or offset planar slider-crank mechanism: full-rotation capability,
 * stroke length, quick-return time ratio, and exact piston position, velocity, and acceleration.
 */
export function analyzeOffsetSliderCrank(
  input: OffsetSliderCrankInput,
): OffsetSliderCrankResult {
  const r = input.crankRadius;
  const l = input.connectingRodLength;
  const e = input.sliderOffset ?? 0;
  if (r <= 0 || l <= 0) throw new Error('crankRadius and connectingRodLength must be positive.');
  const fullRotationCapable = l > r + Math.abs(e);
  if (!fullRotationCapable) {
    throw new Error('Require connectingRodLength > crankRadius + |sliderOffset| for full crank rotation.');
  }

  const th2 = input.crankAngleDeg * DEG_TO_RAD;
  const w2 = input.crankOmegaRadS ?? 1.0;

  // y_B = e = r*sin(th2) + l*sin(th3) => sin(th3) = (e - r*sin(th2)) / l
  const sinTh3 = (e - r * Math.sin(th2)) / l;
  const th3 = Math.asin(Math.max(-1, Math.min(1, sinTh3)));
  const cosTh3 = Math.cos(th3);

  const pistonPosition = r * Math.cos(th2) + l * cosTh3;
  // Differentiating y: r*w2*cos(th2) + l*w3*cos(th3) = 0
  const w3 = -(r * w2 * Math.cos(th2)) / (l * cosTh3);
  const pistonVelocity = -r * w2 * Math.sin(th2) - l * w3 * sinTh3;

  // Second derivative of y: -r*w2^2*sin(th2) + l*a3*cos(th3) - l*w3^2*sin(th3) = 0
  const a3 = (r * w2 * w2 * Math.sin(th2) + l * w3 * w3 * sinTh3) / (l * cosTh3);
  const pistonAcceleration =
    -r * w2 * w2 * Math.cos(th2) - l * a3 * sinTh3 - l * w3 * w3 * cosTh3;

  const xMax = Math.sqrt((l + r) * (l + r) - e * e);
  const xMin = Math.sqrt((l - r) * (l - r) - e * e);
  const strokeLength = xMax - xMin;

  // Quick-return angle imbalance alpha = asin(e/(l-r)) - asin(e/(l+r))
  const alphaQrRad = Math.asin(e / (l - r)) - Math.asin(e / (l + r));
  const quickReturnTimeRatio = (Math.PI + Math.abs(alphaQrRad)) / (Math.PI - Math.abs(alphaQrRad));
  const maxRodObliquityDeg = Math.asin((r + Math.abs(e)) / l) * RAD_TO_DEG;

  return {
    fullRotationCapable,
    strokeLength,
    quickReturnTimeRatio,
    connectingRodAngleDeg: th3 * RAD_TO_DEG,
    connectingRodOmegaRadS: w3,
    pistonPosition,
    pistonVelocity,
    pistonAcceleration,
    maxRodObliquityDeg,
  };
}
