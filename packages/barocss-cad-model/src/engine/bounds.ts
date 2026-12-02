// The box round several bodies' display meshes (R4 B1: the loops each module wrote, gathered). No bodies: min at
// +Infinity and max at −Infinity, as every loop started.
import type { Vec3 } from './vec3';

type Bounded = {
  readonly mesh: { readonly bounds: { readonly min: readonly number[]; readonly max: readonly number[] } };
  readonly nativeBounds?: { readonly min: readonly number[]; readonly max: readonly number[] };
  readonly boundsBasis?: 'native' | 'display mesh';
};

export type BoundsBasis = 'native' | 'display mesh';
export interface BoundsWithBasis { min: Vec3; max: Vec3; basis: BoundsBasis }

const pairedMeshBounds = new WeakMap<object, { readonly min: readonly number[]; readonly max: readonly number[] }>();

/** Record the mesh-to-native-bounds pairing when `evaluate` or `meshSnapshot` constructs a body. */
export function pairNativeBounds(mesh: object, nativeBounds: { readonly min: readonly number[]; readonly max: readonly number[] }): void {
  pairedMeshBounds.set(mesh, nativeBounds);
}

function asVec3(v: readonly number[]): Vec3 {
  return [v[0], v[1], v[2]];
}

function isConsistentNativeBounds(
  nativeBounds: { readonly min: readonly number[]; readonly max: readonly number[] },
  meshBounds: { readonly min: readonly number[]; readonly max: readonly number[] },
): boolean {
  for (let k = 0; k < 3; k++) {
    const nbMin = nativeBounds.min[k], nbMax = nativeBounds.max[k];
    const mbMin = meshBounds.min[k], mbMax = meshBounds.max[k];
    if (!Number.isFinite(nbMin) || !Number.isFinite(nbMax) || nbMin > nbMax) return false;
    if (Number.isFinite(mbMin) && Number.isFinite(mbMax) && mbMin <= mbMax) {
      const nSpan = nbMax - nbMin, mSpan = mbMax - mbMin;
      const tol = 1e-2 * Math.max(1, nSpan);
      if (mbMin < nbMin - tol || mbMax > nbMax + tol) return false;
      if (nSpan > 1e-6 && mSpan > 0 && mSpan < 0.05 * nSpan) return false;
    }
  }
  return true;
}

/** Prefer native enclosing B-rep bounds when available and consistent with the paired display mesh. */
export function bodyBounds(body: Bounded): BoundsWithBasis {
  const nb = body.nativeBounds;
  if (nb && body.boundsBasis !== 'display mesh') {
    if (pairedMeshBounds.get(body.mesh) === nb || isConsistentNativeBounds(nb, body.mesh.bounds)) {
      return { min: asVec3(nb.min), max: asVec3(nb.max), basis: 'native' };
    }
  }
  return { min: asVec3(body.mesh.bounds.min), max: asVec3(body.mesh.bounds.max), basis: 'display mesh' };
}

/** Union of several bodies' bounds, preserving `'native'` basis only when every body has native bounds. */
export function nativeBoundsOf(bodies: readonly Bounded[]): BoundsWithBasis {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let allNative = bodies.length > 0;
  for (const b of bodies) {
    const bb = bodyBounds(b);
    if (bb.basis !== 'native') allNative = false;
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], bb.min[k]);
      max[k] = Math.max(max[k], bb.max[k]);
    }
  }
  return { min, max, basis: allNative ? 'native' : 'display mesh' };
}

/** The union of the bodies' mesh bounds. */
export function boundsOf(bodies: readonly Bounded[]): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.mesh.bounds.min[k]); max[k] = Math.max(max[k], b.mesh.bounds.max[k]); }
  return { min, max };
}
