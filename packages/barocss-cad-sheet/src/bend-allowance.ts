export interface BendAllowanceInput {
  /** Material thickness in millimetres (must be > 0). */
  thickness: number;
  /** Inside bend radius in millimetres (must be >= 0). */
  innerRadius: number;
  /** Bend angle in degrees between 0 and 180 (exclusive). */
  angleDeg: number;
  /** Neutral-axis K-factor in [0, 1]. */
  kFactor: number;
}

export interface BendAllowanceResult {
  /** Bend allowance (arc length along the neutral axis) in millimetres. */
  bendAllowance: number;
  /** Outside setback from the virtual sharp apex to each tangent point in millimetres. */
  outsideSetback: number;
  /** Bend deduction (2 * OSSB - BA) in millimetres. */
  bendDeduction: number;
  /** Bend angle converted to radians. */
  angleRad: number;
}

export interface DevelopedFlatLengthInput {
  /** Outer flange leg lengths measured to virtual sharp corners, in millimetres. */
  flangeLengths: readonly number[];
  /** One bend specification per bend connecting adjacent flanges. */
  bends: readonly BendAllowanceInput[];
}

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number greater than 0, received ${value}`);
  }
}

function assertFiniteNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, received ${value}`);
  }
}

function assertBendAngleDeg(angleDeg: number): number {
  if (!Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg >= 180) {
    throw new RangeError(`angleDeg must be a finite number in (0, 180), received ${angleDeg}`);
  }
  return (angleDeg * Math.PI) / 180;
}

function assertKFactor(kFactor: number): void {
  if (!Number.isFinite(kFactor) || kFactor < 0 || kFactor > 1) {
    throw new RangeError(`kFactor must be a finite number in [0, 1], received ${kFactor}`);
  }
}

/**
 * Computes the bend allowance (BA) along the neutral axis:
 *   BA = angleRad * (innerRadius + kFactor * thickness)
 */
export function computeBendAllowance(input: BendAllowanceInput): number {
  assertFinitePositive('thickness', input.thickness);
  assertFiniteNonNegative('innerRadius', input.innerRadius);
  assertKFactor(input.kFactor);
  const angleRad = assertBendAngleDeg(input.angleDeg);
  return angleRad * (input.innerRadius + input.kFactor * input.thickness);
}

/**
 * Computes the outside setback (OSSB) from the virtual sharp apex to the tangent line:
 *   OSSB = tan(angleRad / 2) * (innerRadius + thickness)
 */
export function computeOutsideSetback(
  input: Pick<BendAllowanceInput, 'thickness' | 'innerRadius' | 'angleDeg'>,
): number {
  assertFinitePositive('thickness', input.thickness);
  assertFiniteNonNegative('innerRadius', input.innerRadius);
  const angleRad = assertBendAngleDeg(input.angleDeg);
  return Math.tan(angleRad / 2) * (input.innerRadius + input.thickness);
}

/**
 * Computes the bend deduction (BD) subtracted from the sum of outer flange lengths:
 *   BD = 2 * OSSB - BA
 */
export function computeBendDeduction(input: BendAllowanceInput): number {
  const bendAllowance = computeBendAllowance(input);
  const outsideSetback = computeOutsideSetback(input);
  return 2 * outsideSetback - bendAllowance;
}

/**
 * Computes BA, OSSB, BD, and angleRad together for a single sheet-metal bend.
 */
export function computeBendMetrics(input: BendAllowanceInput): BendAllowanceResult {
  assertFinitePositive('thickness', input.thickness);
  assertFiniteNonNegative('innerRadius', input.innerRadius);
  assertKFactor(input.kFactor);
  const angleRad = assertBendAngleDeg(input.angleDeg);
  const bendAllowance = angleRad * (input.innerRadius + input.kFactor * input.thickness);
  const outsideSetback = Math.tan(angleRad / 2) * (input.innerRadius + input.thickness);
  return {
    bendAllowance,
    outsideSetback,
    bendDeduction: 2 * outsideSetback - bendAllowance,
    angleRad,
  };
}

/**
 * Computes the developed flat length from outer flange dimensions and bend specs:
 *   L_flat = sum(flangeLengths) - sum(bendDeductions)
 */
export function computeDevelopedFlatLength(input: DevelopedFlatLengthInput): number {
  if (input.flangeLengths.length === 0) {
    throw new RangeError('flangeLengths must contain at least one flange length');
  }
  if (input.bends.length !== input.flangeLengths.length - 1) {
    throw new RangeError(
      `bends length (${input.bends.length}) must equal flangeLengths length - 1 (${input.flangeLengths.length - 1})`,
    );
  }
  const metrics = input.bends.map((bend) => computeBendMetrics(bend));
  const eps = 1e-9;
  let totalFlange = 0;
  for (let i = 0; i < input.flangeLengths.length; i++) {
    const length = input.flangeLengths[i];
    assertFinitePositive(`flangeLengths[${i}]`, length);
    const leftSetback = i > 0 ? metrics[i - 1].outsideSetback : 0;
    const rightSetback = i < metrics.length ? metrics[i].outsideSetback : 0;
    const minRequired = leftSetback + rightSetback;
    if (length < minRequired - eps) {
      throw new RangeError(
        `flangeLengths[${i}] (${length}) must be >= required outside setback (${minRequired})`,
      );
    }
    totalFlange += length;
  }
  let totalDeduction = 0;
  for (const m of metrics) {
    totalDeduction += m.bendDeduction;
  }
  const flatLength = totalFlange - totalDeduction;
  if (!Number.isFinite(flatLength) || flatLength <= 0) {
    throw new RangeError(
      `developed flat length must be a finite positive number, received ${flatLength}`,
    );
  }
  return flatLength;
}
