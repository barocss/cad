// Formal minimal Service Provider Interface (`@barocss/cad/spi`).
//
// Exposes the official, forward-compatible plugin & extension contract without
// leaking internal low-level B-Rep/part-kernel helpers:
//   - `defineCadPlugin` (v2) & `defineCadPluginV3` / `CadPluginHostV3` (v3)
//   - `definePartOperation` & `PartOperationRegistry`
//   - Catalog provider SPIs (parts, profiles, sheet bend tables, DFM rule packs)
//   - Shadow kernel op harness & worker realm isolation primitives
//   - Structured diagnostics & refusal errors (`BarocssError`, `KernelError`, `kernelRefusal`)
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
  KernelError,
  isFrom,
  isKernelDiagnostic,
  kernelDiagnosticOf,
  kernelRefusal,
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

/** Declarative descriptor for a custom or domain-package `evaluateCadPart` operation plugin. */
export interface PartOperationDefinition {
  readonly kind: string;
  readonly domain?: string;
  readonly replace?: boolean;
  /** Whether host UI surfaces should display this operation (default: `true`; set `false` for MCP/headless-only operations). */
  readonly hostUi?: boolean;
  readonly handler: PartOperationHandler;
}

/** Validated, frozen operation plugin definition with an idempotent `register()` activator. */
export interface DefinedPartOperation extends PartOperationDefinition {
  readonly domain: string;
  readonly hostUi: boolean;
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
  if (definition.hostUi !== undefined && typeof definition.hostUi !== 'boolean') {
    throw new TypeError(`definePartOperation(${kind}): hostUi must be a boolean`);
  }
  const domain = definition.domain?.trim() || 'custom';
  const replace = definition.replace;
  const hostUi = definition.hostUi ?? true;
  const handler = definition.handler;
  const options: RegisterPartOperationOptions = replace === undefined
    ? { domain, hostUi }
    : { domain, replace, hostUi };
  return Object.freeze({
    kind,
    domain,
    hostUi,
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

export {
  getDfmRulePack,
  getPartCatalogProvider,
  getProfileCatalogProvider,
  getSheetBendTableProvider,
  listDfmRulePacks,
  listPartCatalogProviders,
  listProfileCatalogProviders,
  listSheetBendTableProviders,
  registerDfmRulePack,
  registerPartCatalogProvider,
  registerProfileCatalogProvider,
  registerSheetBendTableProvider,
  unregisterDfmRulePack,
  unregisterPartCatalogProvider,
  unregisterProfileCatalogProvider,
  unregisterSheetBendTableProvider,
  type CatalogRegistrationOptions,
  type DfmRulePack,
  type DfmRulePackFinding,
  type DfmRulePackInput,
  type DfmRulePackSeverity,
  type PartCatalogProvider,
  type PartCatalogResolvedItem,
  type PartCatalogSearchFilters,
  type PartCatalogSummary,
  type PartCatalogVariant,
  type ProfileCatalogFilter,
  type ProfileCatalogItem,
  type ProfileCatalogProvider,
  type SheetBendAllowanceResult,
  type SheetBendQuery,
  type SheetBendTableProvider,
} from '../plugin/catalogs.js';

export {
  CadPluginRegistry,
  PLUGIN_SPI_VERSION,
  defineCadPlugin,
  pluginParamsToJsonSchema,
  validatePluginParams,
  type CadPluginDefinition,
  type CadPluginManifest,
  type CadPluginOperationDefinition,
  type CadPluginRegistryApi,
  type CadPluginStudioUi,
  type CadPluginTarget,
  type DefinedCadPlugin,
  type DefinedCadPluginOperation,
  type PluginAngleParamSchema,
  type PluginBooleanParamSchema,
  type PluginEnumParamSchema,
  type PluginGizmoAnchor,
  type PluginGizmoAxis,
  type PluginGizmoKind,
  type PluginGizmoSpec,
  type PluginIntegerParamSchema,
  type PluginJsonSchema,
  type PluginLengthParamSchema,
  type PluginMcpSpec,
  type PluginMcpToolSchema,
  type PluginNumberParamSchema,
  type PluginParamSchema,
  type PluginParamValidationResult,
  type PluginParamsRecord,
  type PluginPermission,
  type PluginSelectionEntity,
  type PluginSelectionParamSchema,
  type PluginStringParamSchema,
  type PluginUiSpec,
  type StudioBridgeCapability,
  type StudioUiSlot,
} from '../plugin/v2.js';

export {
  CadPluginHostV3,
  PLUGIN_SPI_V3_VERSION,
  defineCadPluginV3,
  strictestPluginChannel,
  type CadPluginChannel,
  type CadPluginHostV3Options,
  type CadPluginV3,
  type CadPluginV3Contributions,
  type FeatureNodeCategory,
  type FeatureNodeNamedRefSpec,
  type FeatureNodeSpec,
  type LazyViewSlot,
  type LazyViewSpec,
  type SelectionActionContext,
  type SelectionActionSpec,
  type SelectionEntityKindV3,
} from '../plugin/v3.js';

export {
  GlobalKernelOpShadowHarness,
  KernelOpShadowHarness,
  type KernelOpExecutionMode,
  type KernelOpKind,
  type KernelOpSpec,
  type RescueValidationContext,
  type RescueValidationPolicy,
  type RescueValidationResult,
  type RescueVolumeChangeExpectation,
  type ShadowBaselineError,
  type ShadowCandidateSummary,
  type ShadowDiffReport,
  type ShadowDiffVerdict,
  type ShadowHarnessOptions,
  type ShadowPromotionDecision,
  type ShadowPromotionPolicy,
  type ShadowRunOptions,
  type ShadowRunOutcome,
} from '../plugin/shadow-harness.js';

export {
  runShadowBoolean,
  runShadowCarve,
  runShadowFillet,
  type ShadowBooleanInput,
  type ShadowCarveInput,
  type ShadowFilletInput,
  type ShadowRouteCallOptions,
} from '../plugin/shadow-routing.js';

export {
  PLUGIN_STATIC_SCAN_DISCLAIMER,
  PLUGIN_STATIC_SCAN_MODE,
  PLUGIN_WORKER_PROTOCOL_VERSION,
  PLUGIN_WORKER_SHADOWED_GLOBALS,
  createPluginCapabilityEnforcer,
  createWorkerRealmHardeningPrelude,
  extractAllowedFetchOrigins,
  parseSriSha384,
  validateSriSha384,
  type CapabilityAuditEntry,
  type PluginCapabilityEnforcer,
  type PluginWorkerCapabilityRequest,
  type PluginWorkerCapabilityResponse,
  type PluginWorkerChildMessage,
  type PluginWorkerDisposeRequest,
  type PluginWorkerErrorResponse,
  type PluginWorkerHostMessage,
  type PluginWorkerInitRequest,
  type PluginWorkerInvokeOperationRequest,
  type PluginWorkerOperationResultResponse,
  type PluginWorkerReadyResponse,
  type SriValidationResult,
  type WorkerRealmHardeningOptions,
} from '../plugin/worker-isolation.js';
