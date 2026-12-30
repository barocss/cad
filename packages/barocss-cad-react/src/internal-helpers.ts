// Internal shared helpers for @barocss/cad-react (not part of the public SDK surface).
import type { AssemblyVec3 } from './assembly-dsl.js';

export function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

export function isFiniteVec3(v: unknown): v is AssemblyVec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}
