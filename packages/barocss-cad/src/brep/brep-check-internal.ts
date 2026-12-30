// B-rep topology and strict geometry validator (`checkBrep`, `checkBrepStrict`, `checkBrepWithFrozenScope`).
// Non-strict callers (`assertValidBrep`, `checkBrepTopology`) live in `brep-check-topology.ts` so
// export/projection bundles do not pull `brep-check-geometry.ts`, `brep-check-pinch.ts`, or `brep-check-frozen.ts`.
import { strictGeometry } from './brep-check-geometry.js';
import { tryCheckBrepFrozenFastPath } from './brep-check-frozen.js';
import {
  assertValidBrep,
  checkBrepTopologyInternal,
  type CheckBrepOptions,
} from './brep-check-topology.js';
import type { BooleanCertifiedFrozenScope, Brep, BrepCheckReport } from './brep-types-internal.js';

export { assertValidBrep, type CheckBrepOptions };

export function checkBrep(brep: Brep, options: CheckBrepOptions = {}): BrepCheckReport {
  return checkBrepTopologyInternal(brep, options, undefined, options.strict ? strictGeometry : undefined);
}

/**
 * Internal B-rep validator with optional certified-frozen scope for `analytic-boolean` (#5148).
 * Global topology (IDs, names, backpointers, loop continuity, 2-manifold edge uses, single-disc
 * vertex links, shell connectivity, and Euler–Poincaré) always runs over 100% of the B-rep;
 * `frozenScope` only skips redundant per-face surface/boundary/winding re-validation on faces
 * carried verbatim from an already-certified Boolean solid operand.
 */
export function checkBrepWithFrozenScope(
  brep: Brep,
  options: CheckBrepOptions = {},
  frozenScope?: BooleanCertifiedFrozenScope,
): BrepCheckReport {
  if (frozenScope !== undefined && !options.strict) {
    const fast = tryCheckBrepFrozenFastPath(brep, options, frozenScope);
    if (fast !== null) return fast;
  }
  return checkBrepTopologyInternal(brep, options, frozenScope, options.strict ? strictGeometry : undefined);
}

/** Run `checkBrep(brep, { strict: true })`. */
export const checkBrepStrict = (brep: Brep): BrepCheckReport => checkBrep(brep, { strict: true });
