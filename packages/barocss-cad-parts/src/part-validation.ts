// Internal finite/domain parameter validation and rigid wrapper transform helpers shared across @barocss/cad-parts builders.
import type { BrepAffine, Part, Point } from '@barocss/cad/plugin';

export type PartFail = (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never;

/** Assert that every named numeric parameter is a finite number (`!NaN`, `!±Infinity`). */
export function assertFinitePartFields(
  partName: string,
  fields: Readonly<Record<string, number>>,
  fail: PartFail,
): void {
  for (const key of Object.keys(fields)) {
    const value = fields[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      fail('PARAMETER', `${partName} ${key} must be a finite number (got ${String(value)})`);
    }
  }
}

/** Assert that every provided (non-undefined) optional numeric parameter is a finite number. */
export function assertOptionalFinitePartFields(
  partName: string,
  fields: Readonly<Record<string, number | undefined>>,
  fail: PartFail,
): void {
  for (const key of Object.keys(fields)) {
    const value = fields[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      fail('PARAMETER', `${partName} ${key} must be a finite number (got ${String(value)})`);
    }
  }
}

/** Prototype-safe own-property check for standard part lookup tables. */
export function hasOwnKey<T extends object>(record: T, key: PropertyKey): key is keyof T {
  return Object.prototype.hasOwnProperty.call(record, key);
}

const IDENTITY_MATRIX: BrepAffine['matrix'] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function composeAffine3(outer: BrepAffine, inner: BrepAffine): BrepAffine {
  const a = outer.matrix;
  const b = inner.matrix;
  const outerOff = outer.offset ?? [0, 0, 0];
  const innerOff = inner.offset ?? [0, 0, 0];
  const ox = outerOff[0], oy = outerOff[1], oz = outerOff[2];
  const ix = innerOff[0], iy = innerOff[1], iz = innerOff[2];
  const matrix: BrepAffine['matrix'] = [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
  const offset: Point = [
    a[0] * ix + a[1] * iy + a[2] * iz + ox,
    a[3] * ix + a[4] * iy + a[5] * iz + oy,
    a[6] * ix + a[7] * iy + a[8] * iz + oz,
  ];
  return { matrix, offset };
}

export function applyAffinePoint(t: BrepAffine, p: readonly [number, number, number]): Point {
  const m = t.matrix;
  const off = t.offset ?? [0, 0, 0];
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + off[0],
    m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + off[1],
    m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + off[2],
  ];
}

export function applyLinearUnit(m: BrepAffine['matrix'], v: readonly [number, number, number]): Point {
  const x = m[0] * v[0] + m[1] * v[1] + m[2] * v[2];
  const y = m[3] * v[0] + m[4] * v[1] + m[5] * v[2];
  const z = m[6] * v[0] + m[7] * v[1] + m[8] * v[2];
  const len = Math.hypot(x, y, z);
  return len > 0 ? [x / len, y / len, z / len] : [0, 0, 1];
}

function classifyRigidMatrix(m: BrepAffine['matrix']): 'rigid' | 'reflected' | 'scaled' {
  const s0 = m[0] * m[0] + m[3] * m[3] + m[6] * m[6];
  const s1 = m[1] * m[1] + m[4] * m[4] + m[7] * m[7];
  const s2 = m[2] * m[2] + m[5] * m[5] + m[8] * m[8];
  const d01 = m[0] * m[1] + m[3] * m[4] + m[6] * m[7];
  const d02 = m[0] * m[2] + m[3] * m[5] + m[6] * m[8];
  const d12 = m[1] * m[2] + m[4] * m[5] + m[7] * m[8];
  if (
    Math.abs(s0 - 1) > 1e-6 || Math.abs(s1 - 1) > 1e-6 || Math.abs(s2 - 1) > 1e-6
    || Math.abs(d01) > 1e-6 || Math.abs(d02) > 1e-6 || Math.abs(d12) > 1e-6
  ) {
    return 'scaled';
  }
  const det = m[0] * (m[4] * m[8] - m[5] * m[7])
    - m[1] * (m[3] * m[8] - m[5] * m[6])
    + m[2] * (m[3] * m[7] - m[4] * m[6]);
  if (!(det > 0)) return 'reflected';
  return 'rigid';
}

/**
 * Unwrap any chain of rigid `translate` / `rotate` wrapper transforms (`part.moved`) to recover
 * the base mechanical part together with its accumulated world transform `x -> M*x + O`.
 * Non-rigid (scaled) or reflected (mirrored) wrappers are reported cleanly only when `isMatch(base)` holds.
 */
export function unwrapRigidPart(
  part: Part,
  who: string,
  isMatch: (base: Part) => boolean,
  fail: (code: 'INPUT' | 'REFERENCE', message: string) => never,
): { readonly base: Part; readonly affine: BrepAffine; readonly moved: boolean } {
  let cur: Part = part;
  let affine: BrepAffine = { matrix: [...IDENTITY_MATRIX] as BrepAffine['matrix'], offset: [0, 0, 0] };
  let moved = false;
  let badKind: 'reflected' | 'scaled' | null = null;
  const seen = new Set<Part>();
  while (!isMatch(cur) && cur.moved && !seen.has(cur)) {
    seen.add(cur);
    const step = cur.moved;
    const cls = classifyRigidMatrix(step.m);
    if (cls !== 'rigid') badKind = cls;
    affine = composeAffine3(affine, { matrix: step.m, offset: step.o });
    moved = true;
    cur = step.from;
  }
  if (isMatch(cur) && badKind !== null) {
    fail(
      'INPUT',
      badKind === 'reflected'
        ? `${who} has a mirrored wrapper transform; cannot align mechanical parts onto a reflected copy`
        : `${who} has a scaled or non-rigid wrapper transform; cannot align mechanical parts onto a scaled copy`,
    );
  }
  return { base: cur, affine, moved };
}
