// #1593: Multi-Body Dynamics (MBD) — Contact Friction, Spring-Damper & Peak Dynamic Load FEA Handoff

import {
  assertAllFiniteFields,
  assertNonNegative,
  assertPositive,
} from '../internal/validation.js';

const MAX_MBD_STEPS = 500_000;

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
  readonly feaLoadCaseHandoff: {
    readonly loadName: string;
    readonly peakForceN: number;
    readonly occurredAtTimeS: number;
  };
}

/**
 * Integrates a 1-DOF nonlinear Multi-Body Dynamics spring-damper-friction system with RK4
 * and extracts the peak dynamic reaction force for automatic structural FEA load handoff.
 */
export function simulateMbdSpringFriction(
  body: MbdSpringDamperBody,
  options: { readonly durationS?: number; readonly dtS?: number; readonly gravityMPerS2?: number } = {},
): MbdSimulationResult {
  assertAllFiniteFields(body, 'simulateMbdSpringFriction.body');
  assertAllFiniteFields(options, 'simulateMbdSpringFriction.options');
  assertPositive(body.massKg, 'body.massKg');
  assertNonNegative(body.stiffnessNPerM, 'body.stiffnessNPerM');
  assertNonNegative(body.dampingNPerMPerS, 'body.dampingNPerMPerS');
  assertNonNegative(body.frictionMu, 'body.frictionMu');
  const duration = options.durationS ?? 1.0;
  const dt = options.dtS ?? 0.002;
  const g = options.gravityMPerS2 ?? 9.81;
  assertPositive(duration, 'options.durationS');
  assertPositive(dt, 'options.dtS');
  assertNonNegative(g, 'options.gravityMPerS2');
  const steps = Math.max(1, Math.floor(duration / dt));
  if (steps > MAX_MBD_STEPS) {
    throw new RangeError(`MBD step count (${steps}) exceeds safe limit (${MAX_MBD_STEPS})`);
  }
  const normalN = body.massKg * g;
  const maxFrictionN = body.frictionMu * normalN;

  const accel = (t: number, x: number, v: number): { a: number; fSpring: number; fContact: number } => {
    const fSpring = -body.stiffnessNPerM * x;
    const fDamp = -body.dampingNPerMPerS * v;
    const fDrive = (body.driveForceN ?? 0) * Math.sin(2 * Math.PI * (body.driveFreqHz ?? 0) * t);
    // Smooth regularized Coulomb friction to avoid chatter at v=0
    const fContact = -maxFrictionN * Math.tanh(v / 1e-3);
    return { a: (fSpring + fDamp + fDrive + fContact) / Math.max(1e-9, body.massKg), fSpring, fContact };
  };

  let x = body.initialPosM;
  let v = body.initialVelMPerS;
  const samples: MbdTimeSample[] = [];
  let peakForceN = 0;
  let peakForceTimeS = 0;
  let peakDisp = Math.abs(x);

  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    const cur = accel(t, x, v);
    const totalReaction = Math.abs(cur.fSpring + cur.fContact);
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

  return {
    bodyId: body.id,
    samples,
    peakDynamicForceN: Math.round(peakForceN * 1e3) / 1e3,
    peakDisplacementM: Math.round(peakDisp * 1e6) / 1e6,
    feaLoadCaseHandoff: {
      loadName: `MBD_PEAK_${body.id}`,
      peakForceN: Math.round(peakForceN * 1e3) / 1e3,
      occurredAtTimeS: Math.round(peakForceTimeS * 1e4) / 1e4,
    },
  };
}
