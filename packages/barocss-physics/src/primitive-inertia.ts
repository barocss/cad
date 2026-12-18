export interface PrincipalInertia {
  readonly ixx: number;
  readonly iyy: number;
  readonly izz: number;
}

export interface SymmetricInertiaTensor extends PrincipalInertia {
  readonly ixy: number;
  readonly iyz: number;
  readonly izx: number;
}

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

function assertFiniteNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, received ${value}`);
  }
}

function assertFinite(name: string, value: number): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${value}`);
  }
}

/**
 * Principal moments of inertia about the center of mass of a solid axis-aligned box.
 */
export function computeBoxInertia(
  massKg: number,
  widthX: number,
  heightY: number,
  depthZ: number,
): PrincipalInertia {
  assertFinitePositive('massKg', massKg);
  assertFinitePositive('widthX', widthX);
  assertFinitePositive('heightY', heightY);
  assertFinitePositive('depthZ', depthZ);
  const k = massKg / 12;
  return {
    ixx: k * (heightY ** 2 + depthZ ** 2),
    iyy: k * (widthX ** 2 + depthZ ** 2),
    izz: k * (widthX ** 2 + heightY ** 2),
  };
}

/**
 * Principal moments of inertia of a solid right circular cylinder aligned with the Z axis.
 */
export function computeSolidCylinderInertia(
  massKg: number,
  radius: number,
  heightZ: number,
): PrincipalInertia {
  assertFinitePositive('massKg', massKg);
  assertFinitePositive('radius', radius);
  assertFinitePositive('heightZ', heightZ);
  const ir = (massKg * (3 * radius ** 2 + heightZ ** 2)) / 12;
  const iz = 0.5 * massKg * radius ** 2;
  return { ixx: ir, iyy: ir, izz: iz };
}

/**
 * Principal moments of inertia of a hollow circular cylinder aligned with the Z axis.
 */
export function computeHollowCylinderInertia(
  massKg: number,
  outerRadius: number,
  innerRadius: number,
  heightZ: number,
): PrincipalInertia {
  assertFinitePositive('massKg', massKg);
  assertFinitePositive('outerRadius', outerRadius);
  assertFiniteNonNegative('innerRadius', innerRadius);
  assertFinitePositive('heightZ', heightZ);
  if (innerRadius >= outerRadius) {
    throw new RangeError(
      `innerRadius (${innerRadius}) must be strictly less than outerRadius (${outerRadius})`,
    );
  }
  const r2Sum = outerRadius ** 2 + innerRadius ** 2;
  const ir = (massKg * (3 * r2Sum + heightZ ** 2)) / 12;
  const iz = 0.5 * massKg * r2Sum;
  return { ixx: ir, iyy: ir, izz: iz };
}

/**
 * Principal moments of inertia of a solid sphere about its center of mass.
 */
export function computeSolidSphereInertia(massKg: number, radius: number): PrincipalInertia {
  assertFinitePositive('massKg', massKg);
  assertFinitePositive('radius', radius);
  const i = 0.4 * massKg * radius ** 2;
  return { ixx: i, iyy: i, izz: i };
}

/**
 * Applies the 3D parallel-axis theorem (Steiner's theorem) to shift an inertia tensor
 * from a body's center of mass to a point offset by `[dx, dy, dz]`.
 */
export function applyParallelAxisShift(
  inertia: SymmetricInertiaTensor,
  massKg: number,
  offset: readonly [number, number, number],
): SymmetricInertiaTensor {
  assertFinitePositive('massKg', massKg);
  assertFinite('inertia.ixx', inertia.ixx);
  assertFinite('inertia.iyy', inertia.iyy);
  assertFinite('inertia.izz', inertia.izz);
  assertFinite('inertia.ixy', inertia.ixy);
  assertFinite('inertia.iyz', inertia.iyz);
  assertFinite('inertia.izx', inertia.izx);
  const [dx, dy, dz] = offset;
  assertFinite('offset[0]', dx);
  assertFinite('offset[1]', dy);
  assertFinite('offset[2]', dz);
  return {
    ixx: inertia.ixx + massKg * (dy ** 2 + dz ** 2),
    iyy: inertia.iyy + massKg * (dx ** 2 + dz ** 2),
    izz: inertia.izz + massKg * (dx ** 2 + dy ** 2),
    ixy: inertia.ixy - massKg * dx * dy,
    iyz: inertia.iyz - massKg * dy * dz,
    izx: inertia.izx - massKg * dz * dx,
  };
}
