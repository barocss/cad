/**
 * Multi-Body Dynamics (MBD) engine: symplectic/RK4 rigid-body spring-damper integration,
 * cam-follower Hertz contact + Coulomb friction dynamics, energy balance verification,
 * and Peak-Load Timestep → FEA boundary-load export (#1593).
 */

import { assertFiniteNumber as assertFinite } from '../internal/validation.js';

export type MbdCamLaw = 'harmonic' | 'cycloidal' | 'polynomial-345' | 'modified-trapezoid';
export type MbdIntegratorKind = 'rk4' | 'implicit-trbdf2' | 'auto';
export type MbdResolvedIntegrator = 'rk4' | 'implicit-trbdf2';

export interface MbdCamSegment {
  /** Cam rotation span in degrees (positive; all segments sum to 360°). */
  readonly angleDeg: number;
  /** Target follower lift at the end of this segment in mm (omitted = dwell at previous lift). */
  readonly toLiftMM?: number;
  /** Motion law used across rise/return segments. Default: 'polynomial-345'. */
  readonly law?: MbdCamLaw;
}

export interface MbdCamFollowerInput {
  /** Cam base-circle radius in mm. */
  readonly baseRadiusMM: number;
  /** Follower roller radius in mm (0 for flat-faced follower). Default: 8. */
  readonly rollerRadiusMM?: number;
  /** Translating follower lateral offset in mm. Default: 0. */
  readonly offsetMM?: number;
  /** Cam angular speed in RPM (revolutions per minute). */
  readonly rpm: number;
  /** Translating follower + valve assembly mass in kg. */
  readonly followerMassKg: number;
  /** Return spring stiffness in N/m. */
  readonly springStiffnessNPerM: number;
  /** Return spring installed preload force at zero lift in N. */
  readonly springPreloadN: number;
  /** Viscous guide damping coefficient in N·s/m. Default: 2.0. */
  readonly dampingNsPerM?: number;
  /** Hertzian contact stiffness K_h in N / m^1.5. Default: 8e8. */
  readonly hertzStiffnessNPerM15?: number;
  /** Contact normal damping coefficient in N·s/m. Default: 45. */
  readonly contactDampingNsPerM?: number;
  /** Coulomb sliding/rolling friction coefficient μ at cam-follower interface. Default: 0.04. */
  readonly frictionCoeff?: number;
  /** Gravitational acceleration along -lift axis in m/s² (0 = horizontal). Default: 9.81. */
  readonly gravityMPerS2?: number;
  /** Motion program segments summing to 360°. */
  readonly segments: readonly MbdCamSegment[];
  /** Number of output samples per revolution. Default: 180. */
  readonly outputSamples?: number;
  /** Integration substeps per output sample. Default: 32. */
  readonly substepsPerSample?: number;
  /** Number of cam revolutions to simulate (last revolution reported for steady state). Default: 2. */
  readonly revolutions?: number;
  /** Time integrator: explicit `'rk4'` (default), L-stable `'implicit-trbdf2'`, or `'auto'` (switches to TR-BDF2 in stiff regimes). */
  readonly integrator?: MbdIntegratorKind;
}

export interface MbdCamSample {
  readonly index: number;
  readonly timeS: number;
  readonly angleDeg: number;
  readonly camLiftMM: number;
  readonly followerLiftMM: number;
  readonly followerVelocityMMPerS: number;
  readonly followerAccelMMPerS2: number;
  readonly pressureAngleDeg: number;
  readonly contactForceN: number;
  readonly analyticalContactForceN: number;
  readonly frictionForceN: number;
  readonly springForceN: number;
  readonly camTorqueNm: number;
  readonly jumpSeparationMM: number;
  readonly inContact: boolean;
  readonly kineticEnergyJ: number;
  readonly potentialEnergyJ: number;
}

export interface MbdFeaBoundaryLoad {
  readonly loadId: string;
  readonly kind: 'contact-normal' | 'contact-friction' | 'spring-seat' | 'shaft-torque';
  readonly targetComponent: 'follower' | 'cam' | 'rocker-arm';
  readonly magnitude: number;
  readonly unit: 'N' | 'N·m';
  readonly direction: readonly [number, number, number];
  readonly applicationPointMM: readonly [number, number, number];
}

export interface MbdPeakFeaLoadCase {
  readonly loadCaseId: string;
  readonly peakContactTimeS: number;
  readonly peakContactAngleDeg: number;
  readonly peakContactForceN: number;
  readonly peakFrictionForceN: number;
  readonly peakSpringForceN: number;
  readonly peakCamTorqueNm: number;
  readonly peakCamTorqueAngleDeg: number;
  readonly pressureAngleAtPeakDeg: number;
  readonly followerLiftAtPeakMM: number;
  readonly jumpDetected: boolean;
  readonly maxJumpSeparationMM: number;
  readonly boundaryLoads: readonly MbdFeaBoundaryLoad[];
}

export interface MbdCamFollowerResult {
  readonly rpm: number;
  readonly omegaRadPerS: number;
  readonly cycleDurationS: number;
  readonly samples: readonly MbdCamSample[];
  readonly maxContactForceN: number;
  readonly minContactForceN: number;
  readonly maxCamTorqueNm: number;
  readonly maxPressureAngleDeg: number;
  readonly maxLiftMM: number;
  readonly maxJumpSeparationMM: number;
  readonly jumpOccurred: boolean;
  /** Relative RMS error between Hertz-contact MBD force and closed-form rigid analytical contact force (%). */
  readonly analyticalForceRmsErrorPct: number;
  /** Energy balance drift across the final steady-state cycle relative to peak mechanical energy (%). */
  readonly energyBalanceErrorPct: number;
  readonly peakFeaLoadCase: MbdPeakFeaLoadCase;
  /** Actual time integrator used for the simulation (`'rk4'` or `'implicit-trbdf2'`). */
  readonly integratorUsed: MbdResolvedIntegrator;
  /** Number of adaptive substep halvings performed by the implicit TR-BDF2 solver (`0` for explicit RK4). */
  readonly adaptiveStepHalvings: number;
}

export interface HarmonicOscillatorInput {
  readonly massKg: number;
  readonly stiffnessNPerM: number;
  readonly initialDisplacementM: number;
  readonly initialVelocityMPerS?: number;
  readonly dampingNsPerM?: number;
  readonly durationS: number;
  readonly dtS?: number;
  /** Time integrator: explicit `'rk4'` (default), L-stable `'implicit-trbdf2'`, or `'auto'` (switches to TR-BDF2 when RK4 stability would be exceeded). */
  readonly integrator?: MbdIntegratorKind;
}

export interface HarmonicOscillatorResult {
  readonly finalTimeS: number;
  readonly finalDisplacementM: number;
  readonly finalVelocityMPerS: number;
  readonly initialEnergyJ: number;
  readonly finalEnergyJ: number;
  readonly maxEnergyDriftPct: number;
  readonly steps: number;
  /** Actual time integrator used (`'rk4'` or `'implicit-trbdf2'`). */
  readonly integratorUsed: MbdResolvedIntegrator;
}

const TWO_PI = 2 * Math.PI;
const MOD_TRAP_A = (8 * Math.PI) / (Math.PI + 2);
const MAX_RK4_STEPS = 10_000_000;
const MAX_CAM_TOTAL_SUBSTEPS = 10_000_000;
const MAX_CAM_AUTO_SUBSTEPS = 500_000;
// L-stable 2nd-order TR-BDF2 coefficients (Bank et al. 1985): gamma = 2 - sqrt(2), d = gamma / 2
const TRBDF2_GAMMA = 2 - Math.SQRT2;
const TRBDF2_D = 0.5 * TRBDF2_GAMMA;
const TRBDF2_W1 = 1 / (TRBDF2_GAMMA * (2 - TRBDF2_GAMMA));
const TRBDF2_W0 = 1 - TRBDF2_W1;
const TRBDF2_MAX_NEWTON_ITERS = 24;
const TRBDF2_MAX_HALVING_DEPTH = 8;
const VALID_INTEGRATORS: ReadonlySet<MbdIntegratorKind> = new Set<MbdIntegratorKind>([
  'rk4',
  'implicit-trbdf2',
  'auto',
]);
const VALID_CAM_LAWS: ReadonlySet<MbdCamLaw> = new Set<MbdCamLaw>([
  'harmonic',
  'cycloidal',
  'polynomial-345',
  'modified-trapezoid',
]);

function assertPositiveFinite(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and > 0`);
  }
  return value;
}

function assertNonNegativeFinite(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and >= 0`);
  }
  return value;
}

function assertPositiveInteger(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a finite integer >= 1`);
  }
  return value;
}

function assertIntegratorKind(value: MbdIntegratorKind | undefined): MbdIntegratorKind {
  const kind = value ?? 'rk4';
  if (typeof kind !== 'string' || !VALID_INTEGRATORS.has(kind)) {
    throw new RangeError(`Unsupported MBD integrator: ${String(value)}`);
  }
  return kind;
}

/** Exact complex amplification magnitude |1 + z + z^2/2 + z^3/6 + z^4/24| for classical RK4. */
function rk4AmplificationFactor(zRe: number, zIm: number): number {
  const z2Re = zRe * zRe - zIm * zIm;
  const z2Im = 2 * zRe * zIm;
  const z3Re = z2Re * zRe - z2Im * zIm;
  const z3Im = z2Re * zIm + z2Im * zRe;
  const z4Re = z3Re * zRe - z3Im * zIm;
  const z4Im = z3Re * zIm + z3Im * zRe;
  const rRe = 1 + zRe + z2Re * 0.5 + z3Re / 6 + z4Re / 24;
  const rIm = zIm + z2Im * 0.5 + z3Im / 6 + z4Im / 24;
  return Math.hypot(rRe, rIm);
}

/**
 * Exact maximum stable |lambda|*dt along the ray of damping ratio `zeta >= 0` for classical RK4.
 * Accounts for the underdamped stability indentation around zeta ~ 0.5 (r_max ~ 2.622 < 2.785).
 */
function rk4MaxStableRadius(zeta: number): number {
  if (!Number.isFinite(zeta) || zeta < 0) return 0;
  if (zeta >= 1) return 2.78529;
  const sinTheta = Math.sqrt(Math.max(0, 1 - zeta * zeta));
  let lo = 0;
  let hi = 3.2;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    if (rk4AmplificationFactor(-mid * zeta, mid * sinTheta) <= 1) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Evaluates normalized cam motion law `[f(u), f'(u), f''(u)]` for `u ∈ [0, 1]`.
 */
export function evaluateCamMotionLaw(uRaw: number, law: MbdCamLaw = 'polynomial-345'): readonly [number, number, number] {
  assertFinite(uRaw, 'uRaw');
  if (!VALID_CAM_LAWS.has(law)) {
    throw new RangeError(`Unsupported cam motion law: ${String(law)}`);
  }
  const u = Math.max(0, Math.min(1, uRaw));
  if (law === 'harmonic') {
    const p = Math.PI * u;
    return [
      0.5 * (1 - Math.cos(p)),
      0.5 * Math.PI * Math.sin(p),
      0.5 * Math.PI * Math.PI * Math.cos(p),
    ];
  }
  if (law === 'cycloidal') {
    const p = TWO_PI * u;
    return [
      u - Math.sin(p) / TWO_PI,
      1 - Math.cos(p),
      TWO_PI * Math.sin(p),
    ];
  }
  if (law === 'modified-trapezoid') {
    const A = MOD_TRAP_A;
    const pi = Math.PI;
    const c1 = A / (4 * pi);
    if (u <= 0.125) {
      const a = 4 * pi * u;
      const fpp = A * Math.sin(a);
      const fp = c1 * (1 - Math.cos(a));
      const f = c1 * (u - Math.sin(a) / (4 * pi));
      return [f, fp, fpp];
    }
    const f1 = c1 * (0.125 - 1 / (4 * pi));
    const fp1 = c1;
    if (u <= 0.375) {
      const du = u - 0.125;
      return [f1 + fp1 * du + 0.5 * A * du * du, fp1 + A * du, A];
    }
    const f2 = f1 + fp1 * 0.25 + 0.5 * A * 0.0625;
    const fp2 = fp1 + 0.25 * A;
    if (u <= 0.625) {
      const du = u - 0.375;
      const a = 4 * pi * du;
      const fpp = A * Math.cos(a);
      const fp = fp2 + c1 * Math.sin(a);
      const f = f2 + fp2 * du + (c1 / (4 * pi)) * (1 - Math.cos(a));
      return [f, fp, fpp];
    }
    const f3 = f2 + fp2 * 0.25 + (2 * c1) / (4 * pi);
    const fp3 = fp2;
    if (u <= 0.875) {
      const du = u - 0.625;
      return [f3 + fp3 * du - 0.5 * A * du * du, fp3 - A * du, -A];
    }
    const f4 = f3 + fp3 * 0.25 - 0.5 * A * 0.0625;
    const fp4 = fp3 - 0.25 * A;
    const du = u - 0.875;
    const a = 4 * pi * du;
    const fpp = -A * Math.cos(a);
    const fp = fp4 - c1 * Math.sin(a);
    const f = f4 + fp4 * du - (c1 / (4 * pi)) * (1 - Math.cos(a));
    return [Math.min(1, Math.max(0, f)), Math.max(0, fp), fpp];
  }
  // Default: polynomial-345 (C² continuous at dwell boundaries: zero start/end velocity & accel)
  const u2 = u * u;
  const u3 = u2 * u;
  const u4 = u3 * u;
  const u5 = u4 * u;
  return [
    10 * u3 - 15 * u4 + 6 * u5,
    30 * u2 * (1 - u) * (1 - u),
    60 * u - 180 * u2 + 120 * u3,
  ];
}

interface CompiledSegment {
  readonly startRad: number;
  readonly endRad: number;
  readonly spanRad: number;
  readonly fromM: number;
  readonly toM: number;
  readonly law: MbdCamLaw;
}

function compileCamSegments(segments: readonly MbdCamSegment[]): CompiledSegment[] {
  if (!Array.isArray(segments) || !segments.length) {
    throw new RangeError('MbdCamFollowerInput.segments must contain at least one segment');
  }
  const out: CompiledSegment[] = [];
  let cursorDeg = 0;
  let prevLiftMM = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg || typeof seg !== 'object') {
      throw new RangeError(`segments[${i}] must be a valid segment object`);
    }
    if (typeof seg.angleDeg !== 'number' || !Number.isFinite(seg.angleDeg) || seg.angleDeg <= 0) {
      throw new RangeError(`segments[${i}].angleDeg must be finite and > 0`);
    }
    const nextLiftMM = seg.toLiftMM !== undefined
      ? assertNonNegativeFinite(seg.toLiftMM, `segments[${i}].toLiftMM`)
      : prevLiftMM;
    const law = seg.law ?? 'polynomial-345';
    if (!VALID_CAM_LAWS.has(law)) {
      throw new RangeError(`segments[${i}].law is unsupported: ${String(law)}`);
    }
    const startRad = (cursorDeg * Math.PI) / 180;
    cursorDeg += seg.angleDeg;
    const endRad = (cursorDeg * Math.PI) / 180;
    out.push({
      startRad,
      endRad,
      spanRad: endRad - startRad,
      fromM: prevLiftMM * 1e-3,
      toM: nextLiftMM * 1e-3,
      law,
    });
    prevLiftMM = nextLiftMM;
  }
  if (Math.abs(cursorDeg - 360) > 1e-4) {
    throw new RangeError(`Cam segments must sum to 360°, got ${cursorDeg}°`);
  }
  if (Math.abs(prevLiftMM) > 1e-4) {
    throw new RangeError(
      `Cam profile must be periodic across 360°: final lift (${prevLiftMM} mm) must return to initial lift (0 mm)`,
    );
  }
  return out;
}

/** Evaluates `[liftM, dLift_dTheta (m/rad), d2Lift_dTheta2 (m/rad²)]` at cam angle `thetaRad`. */
export function sampleCamProfileMeters(
  segments: readonly CompiledSegment[],
  thetaRad: number,
): readonly [number, number, number] {
  if (!Array.isArray(segments) || !segments.length) {
    throw new RangeError('segments must contain at least one compiled cam segment');
  }
  assertFinite(thetaRad, 'thetaRad');
  const wrapped = ((thetaRad % TWO_PI) + TWO_PI) % TWO_PI;
  let seg = segments[segments.length - 1];
  for (let i = 0; i < segments.length; i++) {
    if (wrapped < segments[i].endRad || i === segments.length - 1) {
      seg = segments[i];
      break;
    }
  }
  if (
    !seg
    || !Number.isFinite(seg.startRad)
    || !Number.isFinite(seg.endRad)
    || !Number.isFinite(seg.spanRad)
    || seg.spanRad <= 0
    || !Number.isFinite(seg.fromM)
    || !Number.isFinite(seg.toM)
  ) {
    throw new RangeError('Compiled cam segment contains non-finite bounds or non-positive spanRad');
  }
  const delta = seg.toM - seg.fromM;
  if (Math.abs(delta) < 1e-12) {
    return [seg.fromM, 0, 0];
  }
  const u = (wrapped - seg.startRad) / seg.spanRad;
  const [f, fp, fpp] = evaluateCamMotionLaw(u, seg.law);
  return [
    seg.fromM + delta * f,
    (delta * fp) / seg.spanRad,
    (delta * fpp) / (seg.spanRad * seg.spanRad),
  ];
}

/**
 * Integrates an undamped or damped 1-DOF spring-mass oscillator using classical 4th-order
 * Runge-Kutta (`'rk4'`), L-stable 2nd-order implicit TR-BDF2 (`'implicit-trbdf2'`), or `'auto'`
 * (uses `'rk4'` inside its complex stability region and switches to `'implicit-trbdf2'` for stiff systems).
 */
export function simulateHarmonicOscillatorRk4(input: HarmonicOscillatorInput): HarmonicOscillatorResult {
  if (!input || typeof input !== 'object') {
    throw new RangeError('HarmonicOscillatorInput must be an object');
  }
  const m = assertPositiveFinite(input.massKg, 'massKg');
  const k = assertPositiveFinite(input.stiffnessNPerM, 'stiffnessNPerM');
  const c = assertNonNegativeFinite(input.dampingNsPerM ?? 0, 'dampingNsPerM');
  const durationS = assertPositiveFinite(input.durationS, 'durationS');
  const dt = assertPositiveFinite(input.dtS ?? 1e-4, 'dtS');
  const requestedIntegrator = assertIntegratorKind(input.integrator);
  let y = assertFinite(input.initialDisplacementM, 'initialDisplacementM');
  let v = assertFinite(input.initialVelocityMPerS ?? 0, 'initialVelocityMPerS');

  const rawSteps = durationS / dt;
  if (!Number.isFinite(rawSteps) || rawSteps > MAX_RK4_STEPS) {
    throw new RangeError(`Simulation step count (${rawSteps}) exceeds maximum allowed (${MAX_RK4_STEPS})`);
  }
  const steps = Math.max(1, Math.ceil(rawSteps));
  const h = durationS / steps;

  // Check exact classical RK4 complex stability region |R(h*lambda)| <= 1 across all damping ratios,
  // including the underdamped indentation around zeta~0.5 (r_max~2.622) and critically damped Jordan transient (#4510).
  const omegaN = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const spectralRadius = zeta <= 1 ? omegaN : omegaN * (zeta + Math.sqrt(zeta * zeta - 1));
  const rawMaxStable = rk4MaxStableRadius(zeta);
  // Guard critically-damped Jordan block transient amplification near zeta ~ 1.
  const maxStableLambdaH = zeta > 0.85 && zeta < 1.15 ? Math.min(rawMaxStable, 2.55) : rawMaxStable;
  const zRe = zeta <= 1 ? -zeta * omegaN * h : -spectralRadius * h;
  const zIm = zeta <= 1 ? Math.sqrt(Math.max(0, 1 - zeta * zeta)) * omegaN * h : 0;
  const amp = rk4AmplificationFactor(zRe, zIm);
  const rk4Unstable =
    !Number.isFinite(spectralRadius) ||
    !Number.isFinite(amp) ||
    spectralRadius * h > maxStableLambdaH * 0.99 ||
    (c > 0 && amp >= 1 - 1e-4);

  let integratorUsed: MbdResolvedIntegrator;
  if (requestedIntegrator === 'implicit-trbdf2') {
    integratorUsed = 'implicit-trbdf2';
  } else if (requestedIntegrator === 'auto') {
    integratorUsed = rk4Unstable ? 'implicit-trbdf2' : 'rk4';
  } else {
    if (rk4Unstable) {
      throw new RangeError(
        `simulateHarmonicOscillatorRk4: step size dtS=${dt} exceeds RK4 stability limit (|lambda|*dt=${(spectralRadius * h).toPrecision(4)} > ${maxStableLambdaH.toFixed(3)}, |R(z)|=${amp.toPrecision(4)}) for massKg=${m}, stiffnessNPerM=${k}, dampingNsPerM=${c}`,
      );
    }
    integratorUsed = 'rk4';
  }

  const energy = (pos: number, vel: number) => 0.5 * m * vel * vel + 0.5 * k * pos * pos;
  const initialEnergyJ = energy(y, v);
  if (!Number.isFinite(initialEnergyJ)) {
    throw new RangeError('simulateHarmonicOscillatorRk4: initial mechanical energy overflowed to non-finite');
  }
  let maxDrift = 0;

  if (integratorUsed === 'implicit-trbdf2') {
    const alpha = TRBDF2_D * h;
    const kOverM = k / m;
    const cOverM = c / m;
    const j11 = 1 + alpha * cOverM;
    const det = j11 + alpha * alpha * kOverM;
    if (!Number.isFinite(kOverM) || !Number.isFinite(cOverM) || !Number.isFinite(det) || Math.abs(det) <= 1e-18) {
      throw new RangeError(
        `simulateHarmonicOscillatorRk4: singular or overflowing TR-BDF2 Jacobian (det=${det}) for massKg=${m}, stiffnessNPerM=${k}, dampingNsPerM=${c}`,
      );
    }
    const invDet = 1 / det;
    for (let i = 0; i < steps; i++) {
      // Stage 1: Trapezoidal rule from t_n to t_n + gamma*h
      const a0 = -(kOverM * y + cOverM * v);
      const ry1 = y + alpha * v;
      const rv1 = v + alpha * a0;
      const yg = (j11 * ry1 + alpha * rv1) * invDet;
      const vg = (-alpha * kOverM * ry1 + rv1) * invDet;

      // Stage 2: BDF2 from (t_n, t_n + gamma*h) to t_n + h
      const ry2 = TRBDF2_W1 * yg + TRBDF2_W0 * y;
      const rv2 = TRBDF2_W1 * vg + TRBDF2_W0 * v;
      y = (j11 * ry2 + alpha * rv2) * invDet;
      v = (-alpha * kOverM * ry2 + rv2) * invDet;

      if (!Number.isFinite(y) || !Number.isFinite(v)) {
        throw new RangeError(`simulateHarmonicOscillatorRk4: TR-BDF2 numerical divergence (non-finite state) at step ${i + 1}`);
      }

      if (c === 0 && initialEnergyJ > 1e-12) {
        const eNow = energy(y, v);
        if (!Number.isFinite(eNow)) {
          throw new RangeError(`simulateHarmonicOscillatorRk4: mechanical energy overflow at step ${i + 1}`);
        }
        const drift = (Math.abs(eNow - initialEnergyJ) / initialEnergyJ) * 100;
        if (drift > maxDrift) maxDrift = drift;
      }
    }
  } else {
    const accel = (pos: number, vel: number) => (-k * pos - c * vel) / m;

    for (let i = 0; i < steps; i++) {
      const k1y = v;
      const k1v = accel(y, v);
      const k2y = v + 0.5 * h * k1v;
      const k2v = accel(y + 0.5 * h * k1y, v + 0.5 * h * k1v);
      const k3y = v + 0.5 * h * k2v;
      const k3v = accel(y + 0.5 * h * k2y, v + 0.5 * h * k2v);
      const k4y = v + h * k3v;
      const k4v = accel(y + h * k3y, v + h * k3v);

      y += (h / 6) * (k1y + 2 * k2y + 2 * k3y + k4y);
      v += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);

      if (!Number.isFinite(y) || !Number.isFinite(v)) {
        throw new RangeError(`simulateHarmonicOscillatorRk4: numerical divergence (non-finite state) at step ${i + 1}`);
      }

      if (c === 0 && initialEnergyJ > 1e-12) {
        const eNow = energy(y, v);
        if (!Number.isFinite(eNow)) {
          throw new RangeError(`simulateHarmonicOscillatorRk4: mechanical energy overflow at step ${i + 1}`);
        }
        const drift = (Math.abs(eNow - initialEnergyJ) / initialEnergyJ) * 100;
        if (drift > maxDrift) maxDrift = drift;
      }
    }
  }

  const finalEnergyJ = energy(y, v);
  if (!Number.isFinite(finalEnergyJ) || !Number.isFinite(maxDrift)) {
    throw new RangeError('simulateHarmonicOscillatorRk4: final mechanical energy or drift is non-finite');
  }

  return {
    finalTimeS: durationS,
    finalDisplacementM: y,
    finalVelocityMPerS: v,
    initialEnergyJ,
    finalEnergyJ,
    maxEnergyDriftPct: maxDrift,
    steps,
    integratorUsed,
  };
}

interface MbdCamContactParams {
  readonly compiled: readonly CompiledSegment[];
  readonly omega: number;
  readonly offsetM: number;
  readonly dPrimeM: number;
  readonly kHertz: number;
  readonly cContact: number;
  readonly mu: number;
  readonly fPreload: number;
  readonly kSpring: number;
}

interface MbdCamContactEval {
  readonly camLiftM: number;
  readonly camVelMPerS: number;
  readonly camAccMPerS2: number;
  readonly phiRad: number;
  readonly cosPhi: number;
  readonly contactVerticalN: number;
  readonly normalForceN: number;
  readonly frictionForceN: number;
  readonly springForceN: number;
  readonly jumpM: number;
}

function evalMbdCamContact(
  params: MbdCamContactParams,
  theta: number,
  posY: number,
  velY: number,
): MbdCamContactEval {
  const [s, sp, spp] = sampleCamProfileMeters(params.compiled, theta);
  const camVel = sp * params.omega;
  const camAcc = spp * params.omega * params.omega;
  const phiRad = Math.atan2(sp - params.offsetM, params.dPrimeM + s);
  const cosPhi = Math.max(0.25, Math.cos(phiRad));
  const delta = s - posY; // positive = penetration into cam (in contact), negative = jump separation
  let contactVert = 0;
  if (delta > 0) {
    const relVel = camVel - velY;
    contactVert = Math.max(0, params.kHertz * Math.pow(delta, 1.5) + params.cContact * relVel);
  }
  const normalForceN = contactVert / cosPhi;
  const frictionForceN = params.mu * normalForceN;
  const springForceN = Math.max(0, params.fPreload + params.kSpring * posY);
  return {
    camLiftM: s,
    camVelMPerS: camVel,
    camAccMPerS2: camAcc,
    phiRad,
    cosPhi,
    contactVerticalN: contactVert,
    normalForceN,
    frictionForceN,
    springForceN,
    jumpM: delta < 0 ? -delta : 0,
  };
}

function mbdSpringPotentialEnergyJ(kSpring: number, fPreload: number, posY: number): number {
  if (kSpring <= 0) {
    return fPreload * posY;
  }
  const yFree = -fPreload / kSpring;
  if (posY <= yFree) {
    return (-0.5 * fPreload * fPreload) / kSpring;
  }
  return 0.5 * kSpring * posY * posY + fPreload * posY;
}

function mbdHertzPotentialEnergyJ(
  compiled: readonly CompiledSegment[],
  kHertz: number,
  theta: number,
  posY: number,
): number {
  const [s] = sampleCamProfileMeters(compiled, theta);
  const delta = s - posY;
  return delta > 0 ? 0.4 * kHertz * Math.pow(delta, 2.5) : 0;
}

interface CamAccelJacobian {
  readonly c: MbdCamContactEval;
  readonly a: number;
  readonly daDy: number;
  readonly daDv: number;
}

function evalCamAccelAndJacobian(
  params: MbdCamContactParams,
  m: number,
  cGuide: number,
  g: number,
  theta: number,
  posY: number,
  velY: number,
): CamAccelJacobian {
  const c = evalMbdCamContact(params, theta, posY, velY);
  const a = (c.contactVerticalN - c.springForceN - cGuide * velY - m * g) / m;
  const delta = c.camLiftM - posY;
  const contactActive =
    delta > 0 && params.kHertz * Math.pow(delta, 1.5) + params.cContact * (c.camVelMPerS - velY) > 0;
  const dFcDy = contactActive ? -1.5 * params.kHertz * Math.sqrt(delta) : 0;
  const dFcDv = contactActive ? -params.cContact : 0;
  const springActive = params.fPreload + params.kSpring * posY > 0;
  const dFsDy = springActive ? params.kSpring : 0;
  return {
    c,
    a,
    daDy: (dFcDy - dFsDy) / m,
    daDv: (dFcDv - cGuide) / m,
  };
}

interface CamImplicitStageOutcome {
  readonly converged: boolean;
  readonly singular: boolean;
  readonly y: number;
  readonly v: number;
  readonly c: MbdCamContactEval;
}

/**
 * Solves one implicit SDIRK/TR-BDF2 nonlinear stage:
 *   y - alpha * v = ry
 *   v - alpha * a(theta, y, v) = rv
 * using damped Newton-Raphson with analytic 2x2 Jacobian and Armijo backtracking line search.
 */
function solveCamImplicitStage(
  params: MbdCamContactParams,
  m: number,
  cGuide: number,
  g: number,
  theta: number,
  alpha: number,
  ry: number,
  rv: number,
  yInit: number,
  vInit: number,
): CamImplicitStageOutcome {
  let y = yInit;
  let v = vInit;
  let state = evalCamAccelAndJacobian(params, m, cGuide, g, theta, y, v);
  if (!Number.isFinite(state.a) || !Number.isFinite(state.daDy) || !Number.isFinite(state.daDv)) {
    return { converged: false, singular: true, y, v, c: state.c };
  }

  const evalScales = (posY: number, velY: number, st: CamAccelJacobian): readonly [number, number] => {
    const forceVelScale =
      (alpha / m)
      * (Math.abs(st.c.contactVerticalN) + Math.abs(st.c.springForceN) + Math.abs(cGuide * velY) + m * Math.abs(g));
    const scaleY = Math.max(1e-6, Math.abs(posY) + Math.abs(alpha * velY) + Math.abs(st.c.camLiftM));
    const scaleV = Math.max(
      1e-4,
      Math.abs(velY) + Math.abs(alpha * st.a) + Math.abs(st.c.camVelMPerS) + 1e-3 * forceVelScale,
    );
    return [scaleY, scaleV];
  };

  for (let iter = 0; iter < TRBDF2_MAX_NEWTON_ITERS; iter++) {
    const Fy = y - alpha * v - ry;
    const Fv = v - alpha * state.a - rv;
    if (!Number.isFinite(Fy) || !Number.isFinite(Fv)) {
      return { converged: false, singular: true, y, v, c: state.c };
    }
    const [scaleY, scaleV] = evalScales(y, v, state);
    const errNorm = Math.hypot(Fy / scaleY, Fv / scaleV);
    if (!Number.isFinite(errNorm)) {
      return { converged: false, singular: true, y, v, c: state.c };
    }
    if (errNorm <= 1e-10) {
      return { converged: true, singular: false, y, v, c: state.c };
    }

    // 2x2 Jacobian: [[1, -alpha], [-alpha * daDy, 1 - alpha * daDv]]
    const j01 = -alpha;
    const j10 = -alpha * state.daDy;
    const j11 = 1 - alpha * state.daDv;
    const det = j11 - j01 * j10;
    if (!Number.isFinite(det) || Math.abs(det) <= 1e-18) {
      return { converged: false, singular: true, y, v, c: state.c };
    }
    const dy = -(j11 * Fy - j01 * Fv) / det;
    const dv = -(-j10 * Fy + Fv) / det;
    if (!Number.isFinite(dy) || !Number.isFinite(dv)) {
      return { converged: false, singular: true, y, v, c: state.c };
    }
    if (Math.abs(dy) <= 1e-13 * scaleY && Math.abs(dv) <= 1e-12 * scaleV && errNorm <= 1e-7) {
      return { converged: true, singular: false, y, v, c: state.c };
    }

    // Armijo backtracking line search across possible unilateral contact boundary (delta = 0)
    const merit0 = 0.5 * errNorm * errNorm;
    let accepted = false;
    let bestErr = Infinity;
    let bestY = y;
    let bestV = v;
    let bestState = state;
    let lambda = 1.0;
    for (let ls = 0; ls < 8; ls++) {
      const yTry = y + lambda * dy;
      const vTry = v + lambda * dv;
      if (Number.isFinite(yTry) && Number.isFinite(vTry)) {
        const stTry = evalCamAccelAndJacobian(params, m, cGuide, g, theta, yTry, vTry);
        if (Number.isFinite(stTry.a)) {
          const FyTry = yTry - alpha * vTry - ry;
          const FvTry = vTry - alpha * stTry.a - rv;
          const errTry = Math.hypot(FyTry / scaleY, FvTry / scaleV);
          if (Number.isFinite(errTry)) {
            if (errTry < bestErr) {
              bestErr = errTry;
              bestY = yTry;
              bestV = vTry;
              bestState = stTry;
            }
            if (0.5 * errTry * errTry <= (1 - 1e-4 * lambda) * merit0 || errTry <= 1e-10) {
              y = yTry;
              v = vTry;
              state = stTry;
              accepted = true;
              break;
            }
          }
        }
      }
      lambda *= 0.5;
    }

    if (!accepted) {
      // Fallback: if line search straddled the contact boundary delta = 0, try snapping onto the active surface
      if (bestErr < errNorm) {
        y = bestY;
        v = bestV;
        state = bestState;
      } else {
        const yContact = state.c.camLiftM;
        const vContact = (yContact - ry) / alpha;
        if (Number.isFinite(vContact)) {
          const stSnap = evalCamAccelAndJacobian(params, m, cGuide, g, theta, yContact, vContact);
          const errSnap = Math.hypot(
            (yContact - alpha * vContact - ry) / scaleY,
            (vContact - alpha * stSnap.a - rv) / scaleV,
          );
          if (Number.isFinite(errSnap) && errSnap < errNorm) {
            y = yContact;
            v = vContact;
            state = stSnap;
            continue;
          }
        }
        return { converged: false, singular: false, y, v, c: state.c };
      }
    }
  }

  // Final tolerance check after max iterations
  const FyFinal = y - alpha * v - ry;
  const FvFinal = v - alpha * state.a - rv;
  const [scaleY, scaleV] = evalScales(y, v, state);
  const errFinal = Math.hypot(FyFinal / scaleY, FvFinal / scaleV);
  return { converged: Number.isFinite(errFinal) && errFinal <= 1e-9, singular: false, y, v, c: state.c };
}

interface CamTrBdf2StepResult {
  readonly y: number;
  readonly v: number;
  readonly workJ: number;
  readonly guideDissJ: number;
  readonly contactDissJ: number;
  readonly halvings: number;
}

function advanceCamTrBdf2Substep(
  params: MbdCamContactParams,
  m: number,
  cGuide: number,
  g: number,
  t0: number,
  h: number,
  y0: number,
  v0: number,
  recording: boolean,
  depth: number,
): CamTrBdf2StepResult {
  const alpha = TRBDF2_D * h;
  const th0 = params.omega * t0;
  const thG = params.omega * (t0 + TRBDF2_GAMMA * h);
  const th1 = params.omega * (t0 + h);

  const st0 = evalCamAccelAndJacobian(params, m, cGuide, g, th0, y0, v0);
  const [sG, spG] = sampleCamProfileMeters(params.compiled, thG);
  const [s1, sp1] = sampleCamProfileMeters(params.compiled, th1);

  // Stage 1: Trapezoidal step from t0 to t0 + gamma * h
  const ry1 = y0 + alpha * v0;
  const rv1 = v0 + alpha * st0.a;
  // Predictor tracks cam shift when already in contact, else ballistic extrapolation
  const yGuess1 = st0.c.jumpM === 0 ? sG - Math.max(0, st0.c.camLiftM - y0) : y0 + TRBDF2_GAMMA * h * v0;
  const vGuess1 = st0.c.jumpM === 0 ? spG * params.omega : v0 + TRBDF2_GAMMA * h * st0.a;
  const stage1 = solveCamImplicitStage(params, m, cGuide, g, thG, alpha, ry1, rv1, yGuess1, vGuess1);

  if (stage1.singular) {
    throw new RangeError(
      `simulateCamFollowerMbd: singular or non-finite TR-BDF2 Jacobian in stage 1 at t=${t0.toPrecision(6)}`,
    );
  }

  let stage2: CamImplicitStageOutcome | null = null;
  if (stage1.converged) {
    // Stage 2: BDF2 step from (t0, t0 + gamma * h) to t0 + h
    const ry2 = TRBDF2_W1 * stage1.y + TRBDF2_W0 * y0;
    const rv2 = TRBDF2_W1 * stage1.v + TRBDF2_W0 * v0;
    const extrap = (1 - TRBDF2_GAMMA) / TRBDF2_GAMMA;
    const yGuess2 = stage1.c.jumpM === 0 ? s1 - Math.max(0, sG - stage1.y) : stage1.y + extrap * (stage1.y - y0);
    const vGuess2 = stage1.c.jumpM === 0 ? sp1 * params.omega : stage1.v + extrap * (stage1.v - v0);
    stage2 = solveCamImplicitStage(params, m, cGuide, g, th1, alpha, ry2, rv2, yGuess2, vGuess2);
    if (stage2.singular) {
      throw new RangeError(
        `simulateCamFollowerMbd: singular or non-finite TR-BDF2 Jacobian in stage 2 at t=${(t0 + h).toPrecision(6)}`,
      );
    }
  }

  if (!stage1.converged || !stage2 || !stage2.converged || !Number.isFinite(stage2.y) || !Number.isFinite(stage2.v)) {
    if (depth >= TRBDF2_MAX_HALVING_DEPTH) {
      throw new RangeError(
        `simulateCamFollowerMbd: TR-BDF2 Newton solver failed to converge after ${TRBDF2_MAX_HALVING_DEPTH} adaptive step halvings at t=${t0.toPrecision(6)}`,
      );
    }
    const halfH = 0.5 * h;
    const first = advanceCamTrBdf2Substep(params, m, cGuide, g, t0, halfH, y0, v0, recording, depth + 1);
    const second = advanceCamTrBdf2Substep(
      params,
      m,
      cGuide,
      g,
      t0 + halfH,
      halfH,
      first.y,
      first.v,
      recording,
      depth + 1,
    );
    return {
      y: second.y,
      v: second.v,
      workJ: first.workJ + second.workJ,
      guideDissJ: first.guideDissJ + second.guideDissJ,
      contactDissJ: first.contactDissJ + second.contactDissJ,
      halvings: 1 + first.halvings + second.halvings,
    };
  }

  if (!recording) {
    return { y: stage2.y, v: stage2.v, workJ: 0, guideDissJ: 0, contactDissJ: 0, halvings: 0 };
  }

  // Composite 2nd-order trapezoidal work-energy quadrature over [t0, t0 + gamma*h] and [t0 + gamma*h, t0 + h]:
  // Q = 0.5 * h * (gamma * q0 + qG + (1 - gamma) * q1)
  const w0 = st0.c.contactVerticalN * st0.c.camVelMPerS;
  const wG = stage1.c.contactVerticalN * stage1.c.camVelMPerS;
  const w1 = stage2.c.contactVerticalN * stage2.c.camVelMPerS;
  const workJ = 0.5 * h * (TRBDF2_GAMMA * w0 + wG + (1 - TRBDF2_GAMMA) * w1);

  const guideDissJ =
    0.5 * h * cGuide * (TRBDF2_GAMMA * v0 * v0 + stage1.v * stage1.v + (1 - TRBDF2_GAMMA) * stage2.v * stage2.v);

  const stageDiss = (cSt: MbdCamContactEval, vel: number): number => {
    if (cSt.contactVerticalN <= 0 || cSt.jumpM > 0) return 0;
    const rv = cSt.camVelMPerS - vel;
    return Math.max(0, params.cContact * rv * rv);
  };
  const d0 = stageDiss(st0.c, v0);
  const dG = stageDiss(stage1.c, stage1.v);
  const d1 = stageDiss(stage2.c, stage2.v);
  const contactDissJ = 0.5 * h * (TRBDF2_GAMMA * d0 + dG + (1 - TRBDF2_GAMMA) * d1);

  return { y: stage2.y, v: stage2.v, workJ, guideDissJ, contactDissJ, halvings: 0 };
}

/** Solves exact static contact equilibrium K_h * delta^(3/2) = max(0, F_pre - k_s * delta) + m*g at s = 0. */
function solveExactStaticCamIndent(
  kHertz: number,
  kSpring: number,
  fPreload: number,
  m: number,
  g: number,
): number {
  const initForce = fPreload + m * g;
  if (initForce <= 0) return 0;
  let delta = Math.pow(initForce / kHertz, 2 / 3);
  if (!Number.isFinite(delta) || kSpring * delta <= 1e-4 * initForce) {
    return delta;
  }
  for (let i = 0; i < 16; i++) {
    const springF = Math.max(0, fPreload - kSpring * delta);
    const residual = kHertz * Math.pow(delta, 1.5) - springF - m * g;
    if (Math.abs(residual) <= 1e-12 * Math.max(1, initForce)) break;
    const dSpring = fPreload - kSpring * delta > 0 ? -kSpring : 0;
    const deriv = 1.5 * kHertz * Math.sqrt(Math.max(0, delta)) - dSpring;
    if (!Number.isFinite(deriv) || deriv <= 1e-18) break;
    const next = delta - residual / deriv;
    delta = next > 0 ? next : 0.5 * delta;
  }
  return delta;
}

/**
 * Simulates a cam-follower valvetrain MBD system with Hertzian contact stiffness,
 * Coulomb friction, return spring preload & viscous damping, and automatic
 * Peak-Load Timestep → FEA boundary-load extraction (#1593).
 */
export function simulateCamFollowerMbd(input: MbdCamFollowerInput): MbdCamFollowerResult {
  if (!input || typeof input !== 'object') {
    throw new RangeError('MbdCamFollowerInput must be an object');
  }
  const baseRadiusMM = assertPositiveFinite(input.baseRadiusMM, 'baseRadiusMM');
  const rpm = assertPositiveFinite(input.rpm, 'rpm');
  const m = assertPositiveFinite(input.followerMassKg, 'followerMassKg');
  const kSpring = assertNonNegativeFinite(input.springStiffnessNPerM, 'springStiffnessNPerM');
  const fPreload = assertNonNegativeFinite(input.springPreloadN, 'springPreloadN');
  const rollerRadiusMM = assertNonNegativeFinite(input.rollerRadiusMM ?? 8, 'rollerRadiusMM');
  const offsetMM = assertFinite(input.offsetMM ?? 0, 'offsetMM');
  if (Math.abs(offsetMM) >= baseRadiusMM + rollerRadiusMM) {
    throw new RangeError('Math.abs(offsetMM) must be < baseRadiusMM + rollerRadiusMM');
  }
  const cGuide = assertNonNegativeFinite(input.dampingNsPerM ?? 2.0, 'dampingNsPerM');
  const kHertz = assertPositiveFinite(input.hertzStiffnessNPerM15 ?? 8e8, 'hertzStiffnessNPerM15');
  const cContact = assertNonNegativeFinite(input.contactDampingNsPerM ?? 45, 'contactDampingNsPerM');
  const mu = assertNonNegativeFinite(input.frictionCoeff ?? 0.04, 'frictionCoeff');
  const g = assertFinite(input.gravityMPerS2 ?? 9.81, 'gravityMPerS2');

  const rawOutputSamples = assertPositiveInteger(input.outputSamples ?? 180, 'outputSamples');
  const rawSubsteps = assertPositiveInteger(input.substepsPerSample ?? 32, 'substepsPerSample');
  const revolutions = assertPositiveInteger(input.revolutions ?? 2, 'revolutions');
  const requestedIntegrator = assertIntegratorKind(input.integrator);

  const outputSamples = Math.max(36, rawOutputSamples);
  const substeps = Math.max(8, rawSubsteps);
  const totalSteps = revolutions * outputSamples;
  const totalSubsteps = totalSteps * substeps;
  if (!Number.isFinite(totalSubsteps) || totalSubsteps > MAX_CAM_TOTAL_SUBSTEPS) {
    throw new RangeError(
      `Total cam integration substeps (${totalSubsteps}) exceeds maximum allowed (${MAX_CAM_TOTAL_SUBSTEPS})`,
    );
  }

  const compiled = compileCamSegments(input.segments);
  const rollerRadiusM = rollerRadiusMM * 1e-3;
  const baseRadiusM = baseRadiusMM * 1e-3;
  const primeRadiusM = baseRadiusM + rollerRadiusM;
  const offsetM = offsetMM * 1e-3;
  const dPrimeM = Math.sqrt(Math.max(1e-8, primeRadiusM * primeRadiusM - offsetM * offsetM));

  const omega = (rpm * TWO_PI) / 60;
  const cycleDurationS = TWO_PI / omega;
  const dtOut = cycleDurationS / outputSamples;
  if (!Number.isFinite(omega) || omega <= 0 || !Number.isFinite(cycleDurationS) || cycleDurationS <= 0 || !Number.isFinite(dtOut) || dtOut <= 0) {
    throw new RangeError('Derived cam angular velocity and integration time step must be finite and > 0');
  }

  // Estimate linearized Hertzian contact + return-spring + damping spectral radius and either
  // refine substeps into the explicit RK4 stability region or fail fast instead of diverging to NaN (#4277).
  let maxProfileLiftM = 0;
  let maxProfileAccMPerS2 = 0;
  for (let i = 0; i < compiled.length; i++) {
    const seg = compiled[i];
    if (seg.fromM > maxProfileLiftM) maxProfileLiftM = seg.fromM;
    if (seg.toM > maxProfileLiftM) maxProfileLiftM = seg.toM;
    for (let k = 0; k <= 8; k++) {
      const th = seg.startRad + (seg.spanRad * k) / 8;
      const [, , spp] = sampleCamProfileMeters(compiled, th);
      const acc = Math.abs(spp) * omega * omega;
      if (acc > maxProfileAccMPerS2) maxProfileAccMPerS2 = acc;
    }
  }
  const fRefN = Math.max(
    1,
    fPreload + kSpring * maxProfileLiftM + m * Math.abs(g) + m * maxProfileAccMPerS2,
  );
  const kContactLin = 1.5 * Math.pow(kHertz, 2 / 3) * Math.pow(fRefN, 1 / 3);
  const kEff = kSpring + kContactLin;
  const cEff = cGuide + cContact;
  const omegaN = Math.sqrt(kEff / m);
  const zeta = kEff > 0 ? cEff / (2 * Math.sqrt(kEff * m)) : 0;
  const spectralRadius = zeta <= 1 ? omegaN : omegaN * (zeta + Math.sqrt(zeta * zeta - 1));
  const maxStableLambdaDt = rk4MaxStableRadius(zeta);
  let effectiveSubsteps = substeps;
  if (!Number.isFinite(spectralRadius)) {
    throw new RangeError(
      `simulateCamFollowerMbd: non-finite linearized spectral radius for followerMassKg=${m}, springStiffnessNPerM=${kSpring}, hertzStiffnessNPerM15=${kHertz}`,
    );
  }
  let integratorUsed: MbdResolvedIntegrator;
  const rk4NeedsRefine = spectralRadius * (dtOut / effectiveSubsteps) > maxStableLambdaDt * 0.75;
  if (requestedIntegrator === 'implicit-trbdf2') {
    integratorUsed = 'implicit-trbdf2';
  } else if (requestedIntegrator === 'auto') {
    if (!rk4NeedsRefine) {
      integratorUsed = 'rk4';
    } else {
      // Stiff regime: switch directly to L-stable implicit TR-BDF2 instead of blowing up RK4 substeps.
      integratorUsed = 'implicit-trbdf2';
    }
  } else {
    integratorUsed = 'rk4';
    if (rk4NeedsRefine) {
      const neededSubsteps = Math.ceil((spectralRadius * dtOut) / (maxStableLambdaDt * 0.55));
      const neededTotal = totalSteps * neededSubsteps;
      const autoCap = Math.max(totalSubsteps, MAX_CAM_AUTO_SUBSTEPS);
      if (!Number.isFinite(neededTotal) || neededTotal > autoCap || neededTotal > MAX_CAM_TOTAL_SUBSTEPS) {
        throw new RangeError(
          `simulateCamFollowerMbd: system stiffness/damping-to-mass ratio (|lambda|*dt=${(spectralRadius * (dtOut / substeps)).toPrecision(4)} > ${maxStableLambdaDt.toFixed(3)}) exceeds explicit RK4 stability limit (requires ${neededSubsteps} substeps/sample, ${neededTotal} total > ${autoCap})`,
        );
      }
      effectiveSubsteps = neededSubsteps;
    }
  }
  const dt = dtOut / effectiveSubsteps;
  if (!Number.isFinite(dt) || dt <= 0) {
    throw new RangeError('Derived cam integration time step must be finite and > 0');
  }

  // Initial static equilibrium at theta = 0 (s = 0) under preload + gravity
  const initStaticForce = fPreload + m * g;
  const initIndent =
    integratorUsed === 'implicit-trbdf2'
      ? solveExactStaticCamIndent(kHertz, kSpring, fPreload, m, g)
      : initStaticForce > 0
        ? Math.pow(initStaticForce / kHertz, 2 / 3)
        : 0;
  if (!Number.isFinite(initIndent)) {
    throw new RangeError('Initial static contact indentation overflowed finite range');
  }
  let y = -initIndent;
  let v = 0;
  let adaptiveStepHalvings = 0;

  const contactParams: MbdCamContactParams = {
    compiled, omega, offsetM, dPrimeM, kHertz, cContact, mu, fPreload, kSpring,
  };

  const samples: MbdCamSample[] = [];
  let maxContactForceN = 0;
  let minContactForceN = Infinity;
  let maxCamTorqueNm = 0;
  let maxPressureAngleDeg = 0;
  let maxLiftMM = 0;
  let maxJumpSeparationMM = 0;

  let peakContactSample: MbdCamSample | null = null;
  let peakTorqueSample: MbdCamSample | null = null;
  let sqErrSum = 0;
  let sqRefSum = 0;

  // Track work-energy balance over the final revolution
  let startMechEnergyJ = 0;
  let peakMechEnergyJ = 1e-6;
  let camInputWorkJ = 0;
  let guideDissipatedJ = 0;
  let contactDissipatedJ = 0;

  const recordStart = (revolutions - 1) * outputSamples;
  let t = 0;

  for (let outIdx = 0; outIdx < totalSteps; outIdx++) {
    const recording = outIdx >= recordStart;
    if (outIdx === recordStart) {
      const s0 = y;
      const pe0 = mbdSpringPotentialEnergyJ(kSpring, fPreload, s0) + m * g * s0 + mbdHertzPotentialEnergyJ(compiled, kHertz, omega * t, s0);
      const ke0 = 0.5 * m * v * v;
      startMechEnergyJ = ke0 + pe0;
    }

    // Record sample at start of each output step in the final steady-state revolution
    if (recording) {
      const localIdx = outIdx - recordStart;
      const theta = omega * t;
      const angleDeg = (((theta * 180) / Math.PI) % 360 + 360) % 360;
      const c = evalMbdCamContact(contactParams, theta, y, v);
      const aY = (c.contactVerticalN - c.springForceN - cGuide * v - m * g) / m;

      // Exact closed-form rigid-body analytical contact normal force (for benchmark parity check)
      const analyticVert = Math.max(0, m * c.camAccMPerS2 + cGuide * c.camVelMPerS + fPreload + kSpring * c.camLiftM + m * g);
      const analyticalNormalN = analyticVert / c.cosPhi;

      // Cam driving torque: T = F_v * (ds/dtheta) + friction_torque
      const sp = c.camVelMPerS / omega;
      const contactArmM = primeRadiusM + c.camLiftM;
      const camTorqueNm = c.contactVerticalN * sp + c.frictionForceN * contactArmM;

      const ke = 0.5 * m * v * v;
      const pe = mbdSpringPotentialEnergyJ(kSpring, fPreload, y) + m * g * y + mbdHertzPotentialEnergyJ(compiled, kHertz, theta, y);
      if (ke + Math.abs(pe) > peakMechEnergyJ) peakMechEnergyJ = ke + Math.abs(pe);

      const sample: MbdCamSample = {
        index: localIdx,
        timeS: Number((localIdx * dtOut).toFixed(6)),
        angleDeg: Number(angleDeg.toFixed(3)),
        camLiftMM: Number((c.camLiftM * 1e3).toFixed(4)),
        followerLiftMM: Number((y * 1e3).toFixed(4)),
        followerVelocityMMPerS: Number((v * 1e3).toFixed(3)),
        followerAccelMMPerS2: Number((aY * 1e3).toFixed(2)),
        pressureAngleDeg: Number(((c.phiRad * 180) / Math.PI).toFixed(3)),
        contactForceN: Number(c.normalForceN.toFixed(3)),
        analyticalContactForceN: Number(analyticalNormalN.toFixed(3)),
        frictionForceN: Number(c.frictionForceN.toFixed(3)),
        springForceN: Number(c.springForceN.toFixed(3)),
        camTorqueNm: Number(camTorqueNm.toFixed(4)),
        jumpSeparationMM: Number((c.jumpM * 1e3).toFixed(4)),
        inContact: c.jumpM === 0,
        kineticEnergyJ: Number(ke.toFixed(6)),
        potentialEnergyJ: Number(pe.toFixed(6)),
      };
      samples.push(sample);

      if (sample.contactForceN > maxContactForceN) {
        maxContactForceN = sample.contactForceN;
        peakContactSample = sample;
      }
      if (sample.contactForceN < minContactForceN) minContactForceN = sample.contactForceN;
      if (Math.abs(sample.camTorqueNm) > Math.abs(maxCamTorqueNm)) {
        maxCamTorqueNm = sample.camTorqueNm;
        peakTorqueSample = sample;
      }
      if (Math.abs(sample.pressureAngleDeg) > maxPressureAngleDeg) {
        maxPressureAngleDeg = Math.abs(sample.pressureAngleDeg);
      }
      if (sample.camLiftMM > maxLiftMM) maxLiftMM = sample.camLiftMM;
      if (sample.jumpSeparationMM > maxJumpSeparationMM) maxJumpSeparationMM = sample.jumpSeparationMM;

      const diff = c.normalForceN - analyticalNormalN;
      sqErrSum += diff * diff;
      sqRefSum += analyticalNormalN * analyticalNormalN;
    }

    // Advance substeps using either L-stable implicit TR-BDF2 or explicit RK4
    if (integratorUsed === 'implicit-trbdf2') {
      for (let s = 0; s < effectiveSubsteps; s++) {
        const resStep = advanceCamTrBdf2Substep(contactParams, m, cGuide, g, t, dt, y, v, recording, 0);
        y = resStep.y;
        v = resStep.v;
        t += dt;
        adaptiveStepHalvings += resStep.halvings;
        if (recording) {
          camInputWorkJ += resStep.workJ;
          guideDissipatedJ += resStep.guideDissJ;
          contactDissipatedJ += resStep.contactDissJ;
        }
        if (!Number.isFinite(y) || !Number.isFinite(v)) {
          throw new RangeError(
            `simulateCamFollowerMbd: TR-BDF2 numerical divergence (non-finite state) at output step ${outIdx}, substep ${s + 1}`,
          );
        }
      }
    } else {
      for (let s = 0; s < effectiveSubsteps; s++) {
        const th0 = omega * t;
        const thMid = omega * (t + 0.5 * dt);
        const th1 = omega * (t + dt);

        const c1 = evalMbdCamContact(contactParams, th0, y, v);
        const k1y = v;
        const k1v = (c1.contactVerticalN - c1.springForceN - cGuide * v - m * g) / m;

        const y2 = y + 0.5 * dt * k1y;
        const v2 = v + 0.5 * dt * k1v;
        const c2 = evalMbdCamContact(contactParams, thMid, y2, v2);
        const k2y = v2;
        const k2v = (c2.contactVerticalN - c2.springForceN - cGuide * v2 - m * g) / m;

        const y3 = y + 0.5 * dt * k2y;
        const v3 = v + 0.5 * dt * k2v;
        const c3 = evalMbdCamContact(contactParams, thMid, y3, v3);
        const k3y = v3;
        const k3v = (c3.contactVerticalN - c3.springForceN - cGuide * v3 - m * g) / m;

        const y4 = y + dt * k3y;
        const v4 = v + dt * k3v;
        const c4 = evalMbdCamContact(contactParams, th1, y4, v4);
        const k4y = v4;
        const k4v = (c4.contactVerticalN - c4.springForceN - cGuide * v4 - m * g) / m;

        if (recording) {
          const w1 = c1.contactVerticalN * c1.camVelMPerS;
          const w2 = c2.contactVerticalN * c2.camVelMPerS;
          const w3 = c3.contactVerticalN * c3.camVelMPerS;
          const w4 = c4.contactVerticalN * c4.camVelMPerS;
          camInputWorkJ += ((w1 + 2 * w2 + 2 * w3 + w4) / 6) * dt;

          guideDissipatedJ += ((cGuide * (v * v + 2 * v2 * v2 + 2 * v3 * v3 + v4 * v4)) / 6) * dt;

          const stageDiss = (cSt: typeof c1, vel: number): number => {
            if (cSt.contactVerticalN <= 0 || cSt.jumpM > 0) return 0;
            const rv = cSt.camVelMPerS - vel;
            return Math.max(0, cContact * rv * rv);
          };
          const d1 = stageDiss(c1, v);
          const d2 = stageDiss(c2, v2);
          const d3 = stageDiss(c3, v3);
          const d4 = stageDiss(c4, v4);
          contactDissipatedJ += ((d1 + 2 * d2 + 2 * d3 + d4) / 6) * dt;
        }

        y += (dt / 6) * (k1y + 2 * k2y + 2 * k3y + k4y);
        v += (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
        t += dt;
        if (!Number.isFinite(y) || !Number.isFinite(v)) {
          throw new RangeError(
            `simulateCamFollowerMbd: numerical divergence (non-finite state) at output step ${outIdx}, substep ${s + 1}`,
          );
        }
      }
    }
  }

  const endMechEnergyJ =
    0.5 * m * v * v + mbdSpringPotentialEnergyJ(kSpring, fPreload, y) + m * g * y + mbdHertzPotentialEnergyJ(compiled, kHertz, omega * t, y);
  const energyResidualJ = Math.abs(
    (endMechEnergyJ - startMechEnergyJ) - (camInputWorkJ - guideDissipatedJ - contactDissipatedJ),
  );
  const energyBalanceErrorPct = Number(
    ((energyResidualJ / Math.max(1e-4, peakMechEnergyJ + Math.abs(camInputWorkJ) + contactDissipatedJ)) * 100).toFixed(4),
  );
  const analyticalForceRmsErrorPct =
    sqRefSum > 1e-12 ? Number((Math.sqrt(sqErrSum / sqRefSum) * 100).toFixed(4)) : 0;

  const peak = peakContactSample ?? samples[0];
  const peakTq = peakTorqueSample ?? peak;
  const phiRad = (peak.pressureAngleDeg * Math.PI) / 180;
  const dPrimeMM = Math.sqrt(Math.max(0, (baseRadiusMM + rollerRadiusMM) ** 2 - offsetMM ** 2));
  const rollerCenterYMM = dPrimeMM + peak.followerLiftMM;
  // Exact cam-roller contact point under lateral offset: roller center minus rollerRadius along outward cam normal (-sin(phi), cos(phi))
  const contactPointXMM = offsetMM + rollerRadiusMM * Math.sin(phiRad);
  const contactPointYMM = rollerCenterYMM - rollerRadiusMM * Math.cos(phiRad);

  const peakFeaLoadCase: MbdPeakFeaLoadCase = {
    loadCaseId: `mbd-peak-${Math.round(rpm)}rpm`,
    peakContactTimeS: peak.timeS,
    peakContactAngleDeg: peak.angleDeg,
    peakContactForceN: peak.contactForceN,
    peakFrictionForceN: peak.frictionForceN,
    peakSpringForceN: peak.springForceN,
    peakCamTorqueNm: peakTq.camTorqueNm,
    peakCamTorqueAngleDeg: peakTq.angleDeg,
    pressureAngleAtPeakDeg: peak.pressureAngleDeg,
    followerLiftAtPeakMM: peak.followerLiftMM,
    jumpDetected: maxJumpSeparationMM > 1e-3,
    maxJumpSeparationMM: Number(maxJumpSeparationMM.toFixed(4)),
    boundaryLoads: [
      {
        loadId: 'cam-follower-normal',
        kind: 'contact-normal',
        targetComponent: 'follower',
        magnitude: peak.contactForceN,
        unit: 'N',
        direction: [-Math.sin(phiRad), Math.cos(phiRad), 0],
        applicationPointMM: [Number(contactPointXMM.toFixed(3)), Number(contactPointYMM.toFixed(3)), 0],
      },
      {
        loadId: 'cam-follower-friction',
        kind: 'contact-friction',
        targetComponent: 'follower',
        magnitude: peak.frictionForceN,
        unit: 'N',
        direction: [-Math.cos(phiRad), -Math.sin(phiRad), 0],
        applicationPointMM: [Number(contactPointXMM.toFixed(3)), Number(contactPointYMM.toFixed(3)), 0],
      },
      {
        loadId: 'return-spring-seat',
        kind: 'spring-seat',
        targetComponent: 'follower',
        magnitude: peak.springForceN,
        unit: 'N',
        direction: [0, -1, 0],
        applicationPointMM: [offsetMM, Number((rollerCenterYMM + 24).toFixed(3)), 0],
      },
      {
        loadId: 'cam-drive-torque',
        kind: 'shaft-torque',
        targetComponent: 'cam',
        magnitude: peakTq.camTorqueNm,
        unit: 'N·m',
        direction: [0, 0, 1],
        applicationPointMM: [0, 0, 0],
      },
    ],
  };

  return {
    rpm: input.rpm,
    omegaRadPerS: Number(omega.toFixed(4)),
    cycleDurationS: Number(cycleDurationS.toFixed(6)),
    samples,
    maxContactForceN: Number(maxContactForceN.toFixed(3)),
    minContactForceN: Number((Number.isFinite(minContactForceN) ? minContactForceN : 0).toFixed(3)),
    maxCamTorqueNm: Number(maxCamTorqueNm.toFixed(4)),
    maxPressureAngleDeg: Number(maxPressureAngleDeg.toFixed(3)),
    maxLiftMM: Number(maxLiftMM.toFixed(4)),
    maxJumpSeparationMM: Number(maxJumpSeparationMM.toFixed(4)),
    jumpOccurred: maxJumpSeparationMM > 1e-3,
    analyticalForceRmsErrorPct,
    energyBalanceErrorPct,
    peakFeaLoadCase,
    integratorUsed,
    adaptiveStepHalvings,
  };
}
