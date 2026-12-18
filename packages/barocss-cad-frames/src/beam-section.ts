export interface BeamSectionProperties {
  /** Cross-sectional area in mm^2. */
  areaMm2: number;
  /** Second moment of area about the strong horizontal axis (x-x) in mm^4. */
  momentOfInertiaXMm4: number;
  /** Elastic section modulus about the strong horizontal axis (x-x) in mm^3. */
  sectionModulusXMm3: number;
  /** Radius of gyration about the strong horizontal axis (x-x) in mm. */
  radiusOfGyrationXMm: number;
}

export interface SimplySupportedDeflectionInput {
  /** Total applied load in Newtons (point load P or total uniform load W = q * L). */
  loadN: number;
  /** Clear span length between supports in millimetres (must be > 0). */
  spanMm: number;
  /** Young's modulus E in MPa (N/mm^2, must be > 0). */
  youngsModulusMPa: number;
  /** Second moment of area I in mm^4 (must be > 0). */
  momentOfInertiaMm4: number;
  /** Loading pattern: centered point load or uniformly distributed load. */
  loadType: 'center-point' | 'uniform';
}

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number greater than 0, received ${value}`);
  }
}

function buildSection(areaMm2: number, momentOfInertiaXMm4: number, halfHeightMm: number): BeamSectionProperties {
  return {
    areaMm2,
    momentOfInertiaXMm4,
    sectionModulusXMm3: momentOfInertiaXMm4 / halfHeightMm,
    radiusOfGyrationXMm: Math.sqrt(momentOfInertiaXMm4 / areaMm2),
  };
}

/**
 * Computes strong-axis section properties for a solid rectangular cross-section.
 */
export function computeRectangularSection(widthMm: number, heightMm: number): BeamSectionProperties {
  assertFinitePositive('widthMm', widthMm);
  assertFinitePositive('heightMm', heightMm);
  const area = widthMm * heightMm;
  const inertia = (widthMm * heightMm ** 3) / 12;
  return buildSection(area, inertia, heightMm / 2);
}

/**
 * Computes strong-axis section properties for a hollow rectangular/square tube (RHS/SHS).
 */
export function computeHollowRectSection(
  outerWidthMm: number,
  outerHeightMm: number,
  wallThicknessMm: number,
): BeamSectionProperties {
  assertFinitePositive('outerWidthMm', outerWidthMm);
  assertFinitePositive('outerHeightMm', outerHeightMm);
  assertFinitePositive('wallThicknessMm', wallThicknessMm);
  const innerWidth = outerWidthMm - 2 * wallThicknessMm;
  const innerHeight = outerHeightMm - 2 * wallThicknessMm;
  if (innerWidth <= 0 || innerHeight <= 0) {
    throw new RangeError(
      `wallThicknessMm (${wallThicknessMm}) must be less than half of outerWidthMm (${outerWidthMm}) and outerHeightMm (${outerHeightMm})`,
    );
  }
  const area = outerWidthMm * outerHeightMm - innerWidth * innerHeight;
  const inertia =
    (outerWidthMm * outerHeightMm ** 3 - innerWidth * innerHeight ** 3) / 12;
  return buildSection(area, inertia, outerHeightMm / 2);
}

/**
 * Computes section properties for a solid circular bar cross-section.
 */
export function computeCircularSection(diameterMm: number): BeamSectionProperties {
  assertFinitePositive('diameterMm', diameterMm);
  const area = (Math.PI / 4) * diameterMm ** 2;
  const inertia = (Math.PI / 64) * diameterMm ** 4;
  return buildSection(area, inertia, diameterMm / 2);
}

/**
 * Computes section properties for a hollow circular tube / pipe (CHS).
 */
export function computeHollowCircularSection(
  outerDiameterMm: number,
  wallThicknessMm: number,
): BeamSectionProperties {
  assertFinitePositive('outerDiameterMm', outerDiameterMm);
  assertFinitePositive('wallThicknessMm', wallThicknessMm);
  const innerDiameter = outerDiameterMm - 2 * wallThicknessMm;
  if (innerDiameter <= 0) {
    throw new RangeError(
      `wallThicknessMm (${wallThicknessMm}) must be less than half of outerDiameterMm (${outerDiameterMm})`,
    );
  }
  const area = (Math.PI / 4) * (outerDiameterMm ** 2 - innerDiameter ** 2);
  const inertia = (Math.PI / 64) * (outerDiameterMm ** 4 - innerDiameter ** 4);
  return buildSection(area, inertia, outerDiameterMm / 2);
}

/**
 * Computes Euler-Bernoulli midspan deflection in mm for a simply supported beam.
 * - `center-point`: delta = P * L^3 / (48 * E * I)
 * - `uniform`:      delta = 5 * W * L^3 / (384 * E * I), where W is total distributed load
 */
export function computeSimplySupportedDeflection(input: SimplySupportedDeflectionInput): number {
  assertFinitePositive('loadN', input.loadN);
  assertFinitePositive('spanMm', input.spanMm);
  assertFinitePositive('youngsModulusMPa', input.youngsModulusMPa);
  assertFinitePositive('momentOfInertiaMm4', input.momentOfInertiaMm4);
  const denom = input.youngsModulusMPa * input.momentOfInertiaMm4;
  const cubed = input.spanMm ** 3;
  if (input.loadType === 'center-point') {
    return (input.loadN * cubed) / (48 * denom);
  }
  if (input.loadType === 'uniform') {
    return (5 * input.loadN * cubed) / (384 * denom);
  }
  throw new RangeError(`Unsupported loadType: ${String(input.loadType)}`);
}
