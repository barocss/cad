// #1593: Multi-Body Dynamics (MBD) — Contact Friction, Spring-Damper & Peak Dynamic Load FEA Handoff

import {
  assertAllFiniteFields,
  assertNonNegative,
  assertPositive,
} from '../internal/validation.js';

const MAX_MBD_STEPS = 500_000;
const TRBDF2_GAMMA = 2 - Math.SQRT2;
const TRBDF2_D = TRBDF2_GAMMA / 2;
const TRBDF2_A = 1 / (TRBDF2_GAMMA * (2 - TRBDF2_GAMMA));
const TRBDF2_B = ((1 - TRBDF2_GAMMA) * (1 - TRBDF2_GAMMA)) / (TRBDF2_GAMMA * (2 - TRBDF2_GAMMA));
const FRICTION_REG_V = 1e-3;

export type MbdSpringIntegratorKind = 'rk4' | 'implicit-trbdf2' | 'auto';
export type MbdResolvedSpringIntegrator = 'rk4' | 'implicit-trbdf2';

export interface MbdSpringDamperBody {
  readonly id: string;
  readonly massKg: number;
  readonly initialPosM: number;
  readonly initialVelMPerS: number;
  readonly stiffnessNPerM: number;
  readonly dampingNPerMPerS: number;
  /** Coulomb kinetic friction coefficient against ground plane. */
  readonly frictionMu: number;
  /** Optional external harmonic force amplitude (N) and frequency (Hz). */
  readonly driveForceN?: number;
  readonly driveFreqHz?: number;
}

export interface MbdTimeSample {
  readonly timeS: number;
  readonly positionM: number;
  readonly velocityMPerS: number;
  readonly contactForceN: number;
  readonly springForceN: number;
}

export interface MbdSimulationResult {
  readonly bodyId: string;
  readonly samples: readonly MbdTimeSample[];
  readonly peakDynamicForceN: number;
  readonly peakDisplacementM: number;
  readonly integratorUsed: MbdResolvedSpringIntegrator;
  readonly substepHalvings: number;
  readonly feaLoadCaseHandoff: {
    readonly loadName: string;
    readonly peakForceN: number;
    readonly occurredAtTimeS: number;
  };
}

function solveImplicitStage(
  rhsX: number,
  rhsV: number,
  t: number,
  h: number,
  x0: number,
  v0: number,
  mass: number,
  stiffness: number,
  damping: number,
  maxFrictionN: number,
  driveForceN: number,
  driveFreqHz: number,
): { x: number; v: number; ok: boolean } {
  const fDrive = driveForceN * Math.sin(2 * Math.PI * driveFreqHz * t);
  const invM = 1 / Math.max(1e-9, mass);
  let x = x0;
  let v = v0;
  for (let iter = 0; iter < 12; iter++) {
    const tv = Math.tanh(v / FRICTION_REG_V);
    const sech2 = 1 - tv * tv;
    const fTotal = -stiffness * x - damping * v + fDrive - maxFrictionN * tv;
    const a = fTotal * invM;
    const rx = x - h * v - rhsX;
    const rv = v - h * a - rhsV;
    if (Math.abs(rx) <= 1e-12 * Math.max(1, Math.abs(x)) && Math.abs(rv) <= 1e-10 * Math.max(1, Math.abs(v))) {
      return { x, v, ok: Number.isFinite(x) && Number.isFinite(v) };
    }
    // Analytic 2x2 Jacobian of [rx, rv] w.r.t. [x, v]:
    // [[1, -h], [h*k/m, 1 + h*(c + maxF*sech^2/vReg)/m]]
    const j11 = 1;
    const j12 = -h;
    const j21 = h * stiffness * invM;
    const j22 = 1 + h * (damping + (maxFrictionN * sech2) / FRICTION_REG_V) * invM;
    const det = j11 * j22 - j12 * j21;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return { x, v, ok: false };
    const dx = (-rx * j22 + rv * j12) / det;
    const dv = (-j11 * rv + j21 * rx) / det;
    x += dx;
    v += dv;
    if (!Number.isFinite(x) || !Number.isFinite(v)) return { x, v, ok: false };
  }
  return { x, v, ok: false };
}

function stepTrBdf21Dof(
  t: number,
  h: number,
  x: number,
  v: number,
  mass: number,
  stiffness: number,
  damping: number,
  maxFrictionN: number,
  driveForceN: number,
  driveFreqHz: number,
  depth = 0,
): { x: number; v: number; halvings: number } {
  const fDrive0 = driveForceN * Math.sin(2 * Math.PI * driveFreqHz * t);
  const invM = 1 / Math.max(1e-9, mass);
  const a0 = (-stiffness * x - damping * v + fDrive0 - maxFrictionN * Math.tanh(v / FRICTION_REG_V)) * invM;
  const hD = TRBDF2_D * h;
  const s1 = solveImplicitStage(
    x + hD * v,
    v + hD * a0,
    t + TRBDF2_GAMMA * h,
    hD,
    x + TRBDF2_GAMMA * h * v,
    v + TRBDF2_GAMMA * h * a0,
    mass,
    stiffness,
    damping,
    maxFrictionN,
    driveForceN,
    driveFreqHz,
  );
  if (s1.ok) {
    // Bank et al. (1985) BDF2 implicit diagonal coeff: (1 - gamma)/(2 - gamma) === gamma/2 === TRBDF2_D
    const hW = TRBDF2_D * h;
    const s2 = solveImplicitStage(
      TRBDF2_A * s1.x - TRBDF2_B * x,
      TRBDF2_A * s1.v - TRBDF2_B * v,
      t + h,
      hW,
      s1.x + (1 - TRBDF2_GAMMA) * h * s1.v,
      s1.v,
      mass,
      stiffness,
      damping,
      maxFrictionN,
      driveForceN,
      driveFreqHz,
    );
    if (s2.ok) return { x: s2.x, v: s2.v, halvings: 0 };
  }
  if (depth >= 8) {
    throw new RangeError(`MBD TR-BDF2 failed to converge at t=${t}s after 8 substep halvings`);
  }
  const half = 0.5 * h;
  const first = stepTrBdf21Dof(t, half, x, v, mass, stiffness, damping, maxFrictionN, driveForceN, driveFreqHz, depth + 1);
  const second = stepTrBdf21Dof(t + half, half, first.x, first.v, mass, stiffness, damping, maxFrictionN, driveForceN, driveFreqHz, depth + 1);
  return { x: second.x, v: second.v, halvings: 1 + first.halvings + second.halvings };
}

/**
 * Integrates a 1-DOF nonlinear Multi-Body Dynamics spring-damper-friction system with explicit
 * RK4 (default), L-stable 2nd-order implicit TR-BDF2, or `'auto'` (switches to TR-BDF2 in stiff regimes)
 * and extracts the peak dynamic reaction force for automatic structural FEA load handoff.
 */
export function simulateMbdSpringFriction(
  body: MbdSpringDamperBody,
  options: {
    readonly durationS?: number;
    readonly dtS?: number;
    readonly gravityMPerS2?: number;
    readonly integrator?: MbdSpringIntegratorKind;
  } = {},
): MbdSimulationResult {
  const { integrator = 'rk4', ...numericOptions } = options;
  if (integrator !== 'rk4' && integrator !== 'implicit-trbdf2' && integrator !== 'auto') {
    throw new RangeError(`Unsupported MBD integrator: ${String(integrator)}`);
  }
  assertAllFiniteFields(body, 'simulateMbdSpringFriction.body');
  assertAllFiniteFields(numericOptions, 'simulateMbdSpringFriction.options');
  assertPositive(body.massKg, 'body.massKg');
  assertNonNegative(body.stiffnessNPerM, 'body.stiffnessNPerM');
  assertNonNegative(body.dampingNPerMPerS, 'body.dampingNPerMPerS');
  assertNonNegative(body.frictionMu, 'body.frictionMu');
  const duration = numericOptions.durationS ?? 1.0;
  const dt = numericOptions.dtS ?? 0.002;
  const g = numericOptions.gravityMPerS2 ?? 9.81;
  assertPositive(duration, 'options.durationS');
  assertPositive(dt, 'options.dtS');
  assertNonNegative(g, 'options.gravityMPerS2');
  const steps = Math.max(1, Math.floor(duration / dt));
  if (steps > MAX_MBD_STEPS) {
    throw new RangeError(`MBD step count (${steps}) exceeds safe limit (${MAX_MBD_STEPS})`);
  }

  // Explicit RK4 linear stability guard for m*x'' + c*x' + k*x = 0 (#4516):
  // underdamped complex eigenvalues require |lambda|*dt = omega_n*dt <= 2*sqrt(2);
  // overdamped negative real eigenvalues require |lambda_max|*dt <= 2.785.
  const omegaN = Math.sqrt(body.stiffnessNPerM / body.massKg);
  const gamma = body.dampingNPerMPerS / (2 * body.massKg);
  let rk4StiffReason: string | null = null;
  if (gamma <= omegaN) {
    const stepRatio = omegaN * dt;
    if (stepRatio > 2 * Math.SQRT2) {
      rk4StiffReason = `MBD RK4 step dtS=${dt} exceeds stability limit for omega_n=${omegaN.toPrecision(4)} rad/s (omega_n*dt=${stepRatio.toPrecision(4)} > 2*sqrt(2)); reduce options.dtS`;
    }
  } else {
    const lambdaMax = gamma + Math.sqrt(gamma * gamma - omegaN * omegaN);
    const stepRatio = lambdaMax * dt;
    if (stepRatio > 2.785) {
      rk4StiffReason = `MBD RK4 step dtS=${dt} exceeds overdamped stability limit (|lambda_max|*dt=${stepRatio.toPrecision(4)} > 2.785); reduce options.dtS`;
    }
  }
  const integratorUsed: MbdResolvedSpringIntegrator =
    integrator === 'implicit-trbdf2' || (integrator === 'auto' && rk4StiffReason !== null)
      ? 'implicit-trbdf2'
      : 'rk4';
  if (integratorUsed === 'rk4' && rk4StiffReason !== null) {
    throw new RangeError(rk4StiffReason);
  }

  const normalN = body.massKg * g;
  const maxFrictionN = body.frictionMu * normalN;
  const driveForceN = body.driveForceN ?? 0;
  const driveFreqHz = body.driveFreqHz ?? 0;

  const accel = (t: number, x: number, v: number): { a: number; fSpring: number; fDamp: number; fContact: number } => {
    const fSpring = -body.stiffnessNPerM * x;
    const fDamp = -body.dampingNPerMPerS * v;
    const fDrive = driveForceN * Math.sin(2 * Math.PI * driveFreqHz * t);
    // Smooth regularized Coulomb friction to avoid chatter at v=0
    const fContact = -maxFrictionN * Math.tanh(v / FRICTION_REG_V);
    return { a: (fSpring + fDamp + fDrive + fContact) / Math.max(1e-9, body.massKg), fSpring, fDamp, fContact };
  };

  let x = body.initialPosM;
  let v = body.initialVelMPerS;
  const samples: MbdTimeSample[] = [];
  let peakForceN = 0;
  let peakForceTimeS = 0;
  let peakDisp = Math.abs(x);
  let substepHalvings = 0;

  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    const cur = accel(t, x, v);
    const totalReaction = Math.abs(cur.fSpring + cur.fDamp + cur.fContact);
    if (!Number.isFinite(x) || !Number.isFinite(v) || !Number.isFinite(cur.a) || !Number.isFinite(totalReaction)) {
      throw new RangeError(`MBD ${integratorUsed} integration diverged to non-finite state at step ${i} (t=${t}s); reduce options.dtS`);
    }
    if (totalReaction > peakForceN) {
      peakForceN = totalReaction;
      peakForceTimeS = t;
    }
    if (Math.abs(x) > peakDisp) peakDisp = Math.abs(x);
    if (i % 10 === 0 || i === steps) {
      samples.push({
        timeS: Math.round(t * 1e4) / 1e4,
        positionM: Math.round(x * 1e6) / 1e6,
        velocityMPerS: Math.round(v * 1e6) / 1e6,
        contactForceN: Math.round(cur.fContact * 1e3) / 1e3,
        springForceN: Math.round(cur.fSpring * 1e3) / 1e3,
      });
    }

    if (i === steps) break;
    if (integratorUsed === 'implicit-trbdf2') {
      const next = stepTrBdf21Dof(
        t,
        dt,
        x,
        v,
        body.massKg,
        body.stiffnessNPerM,
        body.dampingNPerMPerS,
        maxFrictionN,
        driveForceN,
        driveFreqHz,
      );
      x = next.x;
      v = next.v;
      substepHalvings += next.halvings;
    } else {
      // RK4 step
      const k1x = v;
      const k1v = cur.a;
      const k2x = v + 0.5 * dt * k1v;
      const k2v = accel(t + 0.5 * dt, x + 0.5 * dt * k1x, k2x).a;
      const k3x = v + 0.5 * dt * k2v;
      const k3v = accel(t + 0.5 * dt, x + 0.5 * dt * k2x, k3x).a;
      const k4x = v + dt * k3v;
      const k4v = accel(t + dt, x + dt * k3x, k4x).a;
      x += (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
      v += (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
    }
  }

  return {
    bodyId: body.id,
    samples,
    peakDynamicForceN: Math.round(peakForceN * 1e3) / 1e3,
    peakDisplacementM: Math.round(peakDisp * 1e6) / 1e6,
    integratorUsed,
    substepHalvings,
    feaLoadCaseHandoff: {
      loadName: `MBD_PEAK_${body.id}`,
      peakForceN: Math.round(peakForceN * 1e3) / 1e3,
      occurredAtTimeS: Math.round(peakForceTimeS * 1e4) / 1e4,
    },
  };
}
