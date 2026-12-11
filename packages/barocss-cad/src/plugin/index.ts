// Stable public plugin SPI for `@barocss/cad/plugin` (#3362).
//
// Exposes the official extension interface for domain packages (`@barocss/cad-frames`,
// `@barocss/cad-sheet`, `@barocss/cad-parts`, `@barocss/cad-cae`) and third-party plugins:
//   - `definePartOperation` & `PartOperationRegistry` for registering custom `evaluateCadPart` features
//   - `KernelDiagnostic`, `BarocssError`, `KernelError`, and `kernelRefusal` for structured refusals
//   - Low-level B-Rep, analytic, math, feature, and part-runtime extension primitives
import {
  getPartOperation,
  hasPartOperation,
  listRegisteredPartOperations,
  registerPartOperation,
  unregisterPartOperation,
  type PartOperationHandler,
  type PartOperationRegistration,
  type RegisterPartOperationOptions,
} from '../part/part-registry.js';

export {
  BarocssError,
  isKernelDiagnostic,
  kernelDiagnosticOf,
  type KernelDiagnostic,
  type KernelDiagnosticUnit,
  type KernelErrorDetails,
  type Problem,
  type RefusalWhere,
} from '../core/barocss-error.js';

export {
  getPartOperation,
  hasPartOperation,
  listRegisteredPartOperations,
  registerPartOperation,
  unregisterPartOperation,
  type PartOperationContext,
  type PartOperationHandler,
  type PartOperationOutput,
  type PartOperationRegistration,
  type RegisterPartOperationOptions,
} from '../part/part-registry.js';

export * from '../part/part-kernel.js';

/** Declarative descriptor for a custom or domain-package `evaluateCadPart` operation plugin. */
export interface PartOperationDefinition {
  readonly kind: string;
  readonly domain?: string;
  readonly replace?: boolean;
  readonly handler: PartOperationHandler;
}

/** Validated, frozen operation plugin definition with an idempotent `register()` activator. */
export interface DefinedPartOperation extends PartOperationDefinition {
  readonly domain: string;
  readonly register: () => () => void;
}

/**
 * Define a typed, reusable `evaluateCadPart` plugin operation.
 * Call `.register()` on the returned descriptor to attach it to `PartOperationRegistry`
 * (returning a disposer function that unregisters the exact handler).
 */
export function definePartOperation(definition: PartOperationDefinition): DefinedPartOperation {
  const kind = definition.kind.trim();
  if (!kind) {
    throw new RangeError('definePartOperation: kind must be a non-empty string');
  }
  if (typeof definition.handler !== 'function') {
    throw new TypeError(`definePartOperation(${kind}): handler must be a function`);
  }
  const domain = definition.domain?.trim() || 'custom';
  const replace = definition.replace;
  const handler = definition.handler;
  const options: RegisterPartOperationOptions = replace === undefined ? { domain } : { domain, replace };
  return Object.freeze({
    kind,
    domain,
    ...(replace === undefined ? {} : { replace }),
    handler,
    register: () => registerPartOperation(kind, handler, options),
  });
}

/** Stable registry facade for registering, inspecting, and disposing custom CAD part operations. */
export interface PartOperationRegistryApi {
  readonly define: (definition: PartOperationDefinition) => DefinedPartOperation;
  readonly register: (
    kind: string,
    handler: PartOperationHandler,
    options?: RegisterPartOperationOptions,
  ) => () => void;
  readonly unregister: (kind: string) => boolean;
  readonly get: (kind: string) => PartOperationRegistration | undefined;
  readonly has: (kind: string) => boolean;
  readonly list: () => readonly PartOperationRegistration[];
}

export const PartOperationRegistry: PartOperationRegistryApi = Object.freeze({
  define: definePartOperation,
  register: registerPartOperation,
  unregister: unregisterPartOperation,
  get: getPartOperation,
  has: hasPartOperation,
  list: listRegisteredPartOperations,
});
