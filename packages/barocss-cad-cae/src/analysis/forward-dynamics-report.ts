export interface ContactSample {
  readonly timeSec: number;
  readonly bodyA: string;
  readonly bodyB: string;
  readonly normalForceN: number;
}

export interface JointTorqueSample {
  readonly timeSec: number;
  readonly jointId: string;
  readonly torqueNm: number;
}

export interface ForwardDynamicsLimits {
  readonly maxContactForceN: number;
  readonly jointTorqueLimitNm: Readonly<Record<string, number>>;
}

export interface ForwardDynamicsVerificationInput {
  readonly samplesDurationSec: number;
  readonly contactSamples: readonly ContactSample[];
  readonly jointTorqueSamples: readonly JointTorqueSample[];
  readonly limits: ForwardDynamicsLimits;
}

export interface ContactEventReport {
  readonly timeSec: number;
  readonly bodyA: string;
  readonly bodyB: string;
  readonly normalForceN: number;
  readonly exceeded: boolean;
}

export interface JointTorqueReport {
  readonly jointId: string;
  readonly sampleCount: number;
  readonly peakTorqueNm: number;
  readonly rmsTorqueNm: number;
  readonly limitNm: number | null;
  readonly utilization: number | null;
  readonly exceeded: boolean;
  readonly exceededAtSec: readonly number[];
}

export interface ForwardDynamicsVerificationReport {
  readonly passed: boolean;
  readonly durationSec: number;
  readonly peakContactForceN: number;
  readonly contactLimitN: number;
  readonly contactExceededCount: number;
  readonly contactEvents: readonly ContactEventReport[];
  readonly jointReports: readonly JointTorqueReport[];
  readonly violationCount: number;
}

function assertFinite(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`);
  }
}

function assertNonNegativeFinite(value: number, label: string): void {
  assertFinite(value, label);
  if (value < 0) {
    throw new RangeError(`${label} must be non-negative`);
  }
}

function assertPositiveFinite(value: number, label: string): void {
  assertFinite(value, label);
  if (value <= 0) {
    throw new RangeError(`${label} must be positive`);
  }
}

/**
 * Evaluates deterministic forward-dynamics contact and joint-torque time series
 * against configured force/torque limits, returning a structured verification report.
 */
export function evaluateForwardDynamicsVerification(
  input: ForwardDynamicsVerificationInput,
): ForwardDynamicsVerificationReport {
  if (!input || typeof input !== 'object') {
    throw new RangeError('forward dynamics input must be an object');
  }
  assertNonNegativeFinite(input.samplesDurationSec, 'samplesDurationSec');

  if (!Array.isArray(input.contactSamples)) {
    throw new RangeError('contactSamples must be an array');
  }
  if (!Array.isArray(input.jointTorqueSamples)) {
    throw new RangeError('jointTorqueSamples must be an array');
  }
  if (!input.limits || typeof input.limits !== 'object') {
    throw new RangeError('limits must be an object');
  }
  assertPositiveFinite(input.limits.maxContactForceN, 'limits.maxContactForceN');

  const contactEvents: ContactEventReport[] = [];
  let peakContactForceN = 0;
  let contactExceededCount = 0;

  for (let i = 0; i < input.contactSamples.length; i += 1) {
    const sample = input.contactSamples[i];
    if (!sample || typeof sample !== 'object') {
      throw new RangeError(`contactSamples[${i}] must be an object`);
    }
    assertNonNegativeFinite(sample.timeSec, `contactSamples[${i}].timeSec`);
    assertNonNegativeFinite(sample.normalForceN, `contactSamples[${i}].normalForceN`);
    if (typeof sample.bodyA !== 'string' || sample.bodyA.length === 0) {
      throw new RangeError(`contactSamples[${i}].bodyA must be a non-empty string`);
    }
    if (typeof sample.bodyB !== 'string' || sample.bodyB.length === 0) {
      throw new RangeError(`contactSamples[${i}].bodyB must be a non-empty string`);
    }

    if (sample.normalForceN > peakContactForceN) {
      peakContactForceN = sample.normalForceN;
    }
    const exceeded = sample.normalForceN > input.limits.maxContactForceN;
    if (exceeded) contactExceededCount += 1;

    contactEvents.push({
      timeSec: sample.timeSec,
      bodyA: sample.bodyA,
      bodyB: sample.bodyB,
      normalForceN: sample.normalForceN,
      exceeded,
    });
  }

  contactEvents.sort((a, b) =>
    a.timeSec !== b.timeSec
      ? a.timeSec - b.timeSec
      : a.bodyA.localeCompare(b.bodyA) || a.bodyB.localeCompare(b.bodyB),
  );

  const grouped = new Map<string, JointTorqueSample[]>();
  for (let i = 0; i < input.jointTorqueSamples.length; i += 1) {
    const sample = input.jointTorqueSamples[i];
    if (!sample || typeof sample !== 'object') {
      throw new RangeError(`jointTorqueSamples[${i}] must be an object`);
    }
    assertNonNegativeFinite(sample.timeSec, `jointTorqueSamples[${i}].timeSec`);
    assertFinite(sample.torqueNm, `jointTorqueSamples[${i}].torqueNm`);
    if (typeof sample.jointId !== 'string' || sample.jointId.length === 0) {
      throw new RangeError(`jointTorqueSamples[${i}].jointId must be a non-empty string`);
    }
    const list = grouped.get(sample.jointId);
    if (list) list.push(sample);
    else grouped.set(sample.jointId, [sample]);
  }

  const jointIds = [...grouped.keys()].sort((a, b) => a.localeCompare(b));
  const jointReports: JointTorqueReport[] = [];
  let jointExceededCount = 0;

  for (const jointId of jointIds) {
    const samples = grouped.get(jointId)!;
    samples.sort((a, b) => a.timeSec - b.timeSec);

    const rawLimit = Object.prototype.hasOwnProperty.call(input.limits.jointTorqueLimitNm, jointId)
      ? input.limits.jointTorqueLimitNm[jointId]
      : undefined;
    if (rawLimit !== undefined) {
      assertPositiveFinite(rawLimit, `limits.jointTorqueLimitNm.${jointId}`);
    }
    const limitNm = rawLimit ?? null;

    let peakTorqueNm = 0;
    let sumSq = 0;
    const exceededAtSec: number[] = [];

    for (const s of samples) {
      const mag = Math.abs(s.torqueNm);
      if (mag > peakTorqueNm) peakTorqueNm = mag;
      sumSq += mag * mag;
      if (limitNm !== null && mag > limitNm) {
        exceededAtSec.push(s.timeSec);
      }
    }

    const rmsTorqueNm = Math.sqrt(sumSq / samples.length);
    const exceeded = exceededAtSec.length > 0;
    if (exceeded) jointExceededCount += 1;

    jointReports.push({
      jointId,
      sampleCount: samples.length,
      peakTorqueNm,
      rmsTorqueNm,
      limitNm,
      utilization: limitNm !== null ? peakTorqueNm / limitNm : null,
      exceeded,
      exceededAtSec,
    });
  }

  const violationCount = contactExceededCount + jointExceededCount;

  return {
    passed: violationCount === 0,
    durationSec: input.samplesDurationSec,
    peakContactForceN,
    contactLimitN: input.limits.maxContactForceN,
    contactExceededCount,
    contactEvents,
    jointReports,
    violationCount,
  };
}
