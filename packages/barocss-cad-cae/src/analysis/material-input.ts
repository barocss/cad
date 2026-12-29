export interface FeaMaterialInputLike {
  readonly id?: string;
  readonly name?: string;
  readonly youngsModulusMPa: number;
  readonly poissonsRatio?: number;
  readonly poissonRatio?: number;
  readonly yieldStrengthMPa?: number;
  readonly densityKgPerM3?: number;
}

export interface NormalizedFeaMaterialInput {
  readonly id?: string;
  readonly name?: string;
  readonly youngsModulusMPa: number;
  readonly poissonsRatio: number;
  readonly poissonRatio: number;
  readonly yieldStrengthMPa?: number;
  readonly densityKgPerM3?: number;
}

export interface FeaBoundaryInputLike<TConstraint, TLoad> {
  readonly constraints?: readonly TConstraint[];
  readonly fixedConstraints?: readonly TConstraint[];
  readonly loads?: readonly TLoad[];
  readonly referenceLoads?: readonly TLoad[];
}

export interface NormalizedFeaBoundaryInput<TConstraint, TLoad> {
  readonly constraints: readonly TConstraint[];
  readonly loads: readonly TLoad[];
}

const RATIO_TOLERANCE = 1e-12;
const FORBIDDEN_OWN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Rejects own prototype-polluting keys (`__proto__`, `constructor`, `prototype`) on plain input objects. */
export function assertNoForbiddenInputKeys(obj: object, context: string): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_OWN_KEYS.has(key)) {
      throw new RangeError(`${context} contains forbidden property key "${key}"`);
    }
  }
}

/**
 * Resolves Poisson's ratio from either `poissonsRatio` or `poissonRatio`,
 * rejecting conflicting values or numbers outside (-1, 0.5).
 */
export function resolvePoissonsRatio(
  input: Pick<FeaMaterialInputLike, 'poissonsRatio' | 'poissonRatio'>,
): number {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError('material input must be an object');
  }
  assertNoForbiddenInputKeys(input, 'material input');
  const plural = input.poissonsRatio;
  const singular = input.poissonRatio;

  if (plural !== undefined && singular !== undefined) {
    if (
      typeof plural !== 'number' ||
      typeof singular !== 'number' ||
      !Number.isFinite(plural) ||
      !Number.isFinite(singular) ||
      Math.abs(plural - singular) > RATIO_TOLERANCE
    ) {
      throw new RangeError(
        `conflicting poissonsRatio (${String(plural)}) and poissonRatio (${String(singular)})`,
      );
    }
  }

  const resolved = plural ?? singular;
  if (typeof resolved !== 'number' || !Number.isFinite(resolved) || !(resolved > -1 && resolved < 0.5)) {
    throw new RangeError(`poissonsRatio/poissonRatio must be finite in (-1, 0.5) (got ${String(resolved)})`);
  }
  return resolved;
}

/**
 * Resolves an optional Poisson's ratio from either `poissonsRatio` or `poissonRatio`,
 * falling back to `defaultValue` when neither field is provided and rejecting conflicting
 * or out-of-range values.
 */
export function resolveOptionalPoissonsRatio(
  input: Pick<FeaMaterialInputLike, 'poissonsRatio' | 'poissonRatio'> | undefined,
  defaultValue: number,
): number {
  if (!Number.isFinite(defaultValue) || !(defaultValue > -1 && defaultValue < 0.5)) {
    throw new RangeError(`default poissonsRatio must be finite in (-1, 0.5) (got ${String(defaultValue)})`);
  }
  if (input === undefined) return defaultValue;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError('material input must be an object');
  }
  assertNoForbiddenInputKeys(input, 'material input');
  if (input.poissonsRatio === undefined && input.poissonRatio === undefined) {
    return defaultValue;
  }
  return resolvePoissonsRatio(input);
}

/**
 * Normalizes an FEA material object so both `poissonsRatio` and `poissonRatio`
 * aliases are validated and exposed consistently.
 */
export function normalizeFeaMaterialInput(input: FeaMaterialInputLike): NormalizedFeaMaterialInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError('material input must be an object');
  }
  assertNoForbiddenInputKeys(input, 'material input');
  if (typeof input.youngsModulusMPa !== 'number' || !Number.isFinite(input.youngsModulusMPa) || !(input.youngsModulusMPa > 0)) {
    throw new RangeError(`youngsModulusMPa must be finite and positive (got ${String(input.youngsModulusMPa)})`);
  }
  if (input.yieldStrengthMPa !== undefined && (typeof input.yieldStrengthMPa !== 'number' || !Number.isFinite(input.yieldStrengthMPa) || !(input.yieldStrengthMPa > 0))) {
    throw new RangeError(`yieldStrengthMPa must be finite and positive (got ${String(input.yieldStrengthMPa)})`);
  }
  if (input.densityKgPerM3 !== undefined && (typeof input.densityKgPerM3 !== 'number' || !Number.isFinite(input.densityKgPerM3) || !(input.densityKgPerM3 > 0))) {
    throw new RangeError(`densityKgPerM3 must be finite and positive (got ${String(input.densityKgPerM3)})`);
  }

  const nu = resolvePoissonsRatio(input);
  return {
    id: input.id,
    name: input.name,
    youngsModulusMPa: input.youngsModulusMPa,
    poissonsRatio: nu,
    poissonRatio: nu,
    yieldStrengthMPa: input.yieldStrengthMPa,
    densityKgPerM3: input.densityKgPerM3,
  };
}

/**
 * Normalizes constraint and load field aliases across structural, modal, and
 * linear buckling FEA APIs (`constraints`/`fixedConstraints`, `loads`/`referenceLoads`).
 */
export function normalizeFeaBoundaryInput<TConstraint, TLoad>(
  input: FeaBoundaryInputLike<TConstraint, TLoad>,
): NormalizedFeaBoundaryInput<TConstraint, TLoad> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError('boundary input must be an object');
  }
  assertNoForbiddenInputKeys(input, 'boundary input');
  if (input.constraints !== undefined && input.fixedConstraints !== undefined) {
    throw new RangeError('provide either constraints or fixedConstraints, not both');
  }
  if (input.loads !== undefined && input.referenceLoads !== undefined) {
    throw new RangeError('provide either loads or referenceLoads, not both');
  }

  const constraints = input.constraints ?? input.fixedConstraints ?? [];
  const loads = input.loads ?? input.referenceLoads ?? [];
  if (!Array.isArray(constraints)) {
    throw new RangeError('constraints/fixedConstraints must be an array');
  }
  if (!Array.isArray(loads)) {
    throw new RangeError('loads/referenceLoads must be an array');
  }
  return { constraints, loads };
}
