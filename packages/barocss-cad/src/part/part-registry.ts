// Pluggable domain-package operation registry for `evaluateCadPart` (#2821 Stage 2).
//
// Allows domain packages (such as `@barocss/cad-parts`, `@barocss/cad-sheet`, `@barocss/cad-frames`)
// and custom user extensions to register parametric B-rep feature evaluators cleanly without
// modifying `@barocss/cad/src/part/part-model.ts` or introducing circular dependencies.
import type { Brep } from '../brep/brep-core.js';
import type { XY } from '../brep/curved-arrangement.js';
import type { Point } from '../types.js';
import type { CadPartDim, CadPartErrorCode, CadPartPoint2, CadPartPoint3 } from './part-types.js';

/** Public evaluation context passed to registered domain-package part operations. */
export interface PartOperationContext {
  /** Feature ID (`feature.id`). */
  readonly id: string;
  /** Feature lineage / face tag prefix (same as `feature.id`). */
  readonly at: string;
  /** Resolve a parametric `CadPartDim` (number or expression string) to mm. */
  dim(value: CadPartDim, name: string, positive?: boolean): number;
  /** Resolve a 2D parametric point to `[x, y]` in mm. */
  xy(value: CadPartPoint2, name: string): XY;
  /** Resolve a 3D parametric point to `[x, y, z]` in mm. */
  xyz(value: CadPartPoint3, name: string): Point;
  /** Consume and resolve a target solid reference (`featureId` or `featureId/index`) into B-rep(s). */
  targetBreps(refValue: unknown, name: string): readonly Brep[];
  /** Non-consuming read of a referenced solid feature into B-rep(s). */
  referencedBreps(refValue: unknown, name: string): readonly Brep[];
  /** Type guard for plain JS objects. */
  isRecord(value: unknown): value is Record<string, unknown>;
  /** Throw a typed `CadPartError` attributed to this feature. */
  fail(code: CadPartErrorCode, message: string): never;
}

/** Public solid result returned by a registered domain-package part operation. */
export type PartOperationOutput =
  | { readonly kind: 'solid'; readonly brep: Brep }
  | { readonly kind: 'solid'; readonly breps: readonly Brep[] };

/** Two-phase handler: validate inputs & dependencies immediately, then return a thunk producing B-rep output(s). */
export type PartOperationHandler = (
  feature: Readonly<Record<string, unknown>>,
  ctx: PartOperationContext,
) => () => PartOperationOutput;

export interface RegisterPartOperationOptions {
  /** Logical domain owner label (e.g. `'parts'`, `'sheet'`, `'frames'`, `'custom'`). */
  readonly domain?: string;
  /** Allow replacing an existing registration for the same `kind` (default: `false`). */
  readonly replace?: boolean;
}

export interface PartOperationRegistration {
  readonly kind: string;
  readonly domain: string;
  readonly handler: PartOperationHandler;
}

const registry = new Map<string, PartOperationRegistration>();

/**
 * Register a custom or domain-package feature `kind` with `evaluateCadPart`.
 * Returns a disposer function that unregisters the exact handler if still active.
 */
export function registerPartOperation(
  kind: string,
  handler: PartOperationHandler,
  options: RegisterPartOperationOptions = {},
): () => void {
  const trimmed = kind.trim();
  if (!trimmed) {
    throw new RangeError('registerPartOperation: kind must be a non-empty string');
  }
  if (typeof handler !== 'function') {
    throw new TypeError(`registerPartOperation(${trimmed}): handler must be a function`);
  }
  if (registry.has(trimmed) && options.replace !== true) {
    throw new Error(`registerPartOperation: feature kind "${trimmed}" is already registered (pass { replace: true } to override)`);
  }
  const entry: PartOperationRegistration = Object.freeze({
    kind: trimmed,
    domain: options.domain?.trim() || 'custom',
    handler,
  });
  registry.set(trimmed, entry);
  return () => {
    if (registry.get(trimmed) === entry) {
      registry.delete(trimmed);
    }
  };
}

/** Remove a registered feature `kind`. Returns `true` if a handler was removed. */
export function unregisterPartOperation(kind: string): boolean {
  return registry.delete(kind.trim());
}

/** Look up a registered feature `kind`. */
export function getPartOperation(kind: string): PartOperationRegistration | undefined {
  return registry.get(kind);
}

/** Check whether a feature `kind` is currently registered. */
export function hasPartOperation(kind: string): boolean {
  return registry.has(kind);
}

/** List all currently registered domain-package feature handlers sorted by `kind`. */
export function listRegisteredPartOperations(): readonly PartOperationRegistration[] {
  return Object.freeze(
    [...registry.values()].sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)),
  );
}
