// Pluggable domain-package operation registry for `evaluateCadPart` (#2821 Stage 2).
//
// Allows domain packages (such as `@barocss/cad-parts`, `@barocss/cad-sheet`, `@barocss/cad-frames`)
// and custom user extensions to register parametric B-rep feature evaluators cleanly without
// modifying `@barocss/cad/src/part/part-model.ts` or introducing circular dependencies.
import type { Brep } from '../brep/brep-core.js';
import type { XY } from '../brep/curved-arrangement.js';
import type { Point } from '../types.js';
import type { BeadJointRef } from './part-frame-types.js';
import type { FlatPattern, FlatPatternOptions } from './part-sheet-types.js';
import type { CadPartError } from './part-runtime.js';
import type { CadPartDim, CadPartErrorCode, CadPartFeature, CadPartPoint2, CadPartPoint3 } from './part-types.js';
import type { Part, PartHelpers, Result, Tools } from './part-model.js';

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
  /** Whether host UI surfaces should advertise this operation (default: `true`; set `false` for MCP/headless-only ops). */
  readonly hostUi?: boolean;
}

export interface PartOperationRegistration {
  readonly kind: string;
  readonly domain: string;
  readonly hostUi: boolean;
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
  if (options.hostUi !== undefined && typeof options.hostUi !== 'boolean') {
    throw new TypeError(`registerPartOperation(${trimmed}): hostUi must be a boolean`);
  }
  if (registry.has(trimmed) && options.replace !== true) {
    throw new Error(`registerPartOperation: feature kind "${trimmed}" is already registered (pass { replace: true } to override)`);
  }
  const entry: PartOperationRegistration = Object.freeze({
    kind: trimmed,
    domain: options.domain?.trim() || 'custom',
    hostUi: options.hostUi ?? true,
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

// ---- Official sibling-package kernel operation hooks (#2821 Phase 2) ----

/** Internal two-phase evaluator registered by official sibling domain packages (`@barocss/cad-frames`, `@barocss/cad-sheet`, `@barocss/cad-parts`). */
export type KernelPartOperationHandler = (
  f: CadPartFeature & Record<string, unknown>,
  t: Tools,
  helpers: PartHelpers,
) => () => Result;

export type EndpointBeadFeature = Extract<CadPartFeature, { kind: 'weld-bead' }> & { readonly on: BeadJointRef };

export interface FrameEndpointBeadHooks {
  readonly isEndpointBead: (f: CadPartFeature) => f is EndpointBeadFeature;
  readonly endpointContext: (features: readonly CadPartFeature[], frame: string, parameters: Readonly<Record<string, number>>) => unknown;
  readonly planEndpointBeads: (features: readonly CadPartFeature[], byMember: ReadonlyMap<number, Part>, frame: string, parameters: Readonly<Record<string, number>>) => Map<string, Result | CadPartError>;
}

export interface SheetFlatPatternProvider {
  readonly flatPattern: (brep: Brep, options: FlatPatternOptions) => FlatPattern;
  readonly isFlatPatternError: (cause: unknown) => cause is Error & { readonly code: string };
}

const kernelRegistry = new Map<string, KernelPartOperationHandler>();
let frameEndpointBeadHooks: FrameEndpointBeadHooks | undefined;
let sheetFlatPatternProvider: SheetFlatPatternProvider | undefined;

/** Register an official domain package's internal part-operation dispatcher for a list of feature kinds. */
export function registerKernelPartOperation(
  kinds: readonly string[],
  handler: KernelPartOperationHandler,
): void {
  for (const kind of kinds) {
    kernelRegistry.set(kind, handler);
  }
}

/** Look up a registered official domain package's kernel part-operation dispatcher. */
export function getKernelPartOperation(kind: string): KernelPartOperationHandler | undefined {
  return kernelRegistry.get(kind);
}

/** Register frame endpoint weld-bead planning hooks from `@barocss/cad-frames`. */
export function registerFrameEndpointBeadHooks(hooks: FrameEndpointBeadHooks): void {
  frameEndpointBeadHooks = hooks;
}

/** Retrieve registered frame endpoint weld-bead planning hooks (undefined when `@barocss/cad-frames` is not registered). */
export function getFrameEndpointBeadHooks(): FrameEndpointBeadHooks | undefined {
  return frameEndpointBeadHooks;
}

/** Register sheet-metal flat-pattern unfolding hooks from `@barocss/cad-sheet`. */
export function registerSheetFlatPatternProvider(provider: SheetFlatPatternProvider): void {
  sheetFlatPatternProvider = provider;
}

/** Retrieve registered sheet-metal flat-pattern provider (undefined when `@barocss/cad-sheet` is not registered). */
export function getSheetFlatPatternProvider(): SheetFlatPatternProvider | undefined {
  return sheetFlatPatternProvider;
}
