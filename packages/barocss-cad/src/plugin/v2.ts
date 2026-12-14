/**
 * Declarative `@barocss/cad/plugin` v2 Contract (`defineCadPlugin`, `CadPluginRegistry`).
 *
 * Extends v1 `definePartOperation` with 100% backwards compatibility:
 * - `CadPluginManifest` (id, SemVer version, sdkRange, permissions, integrity)
 * - Declarative `PluginParamSchema` (`length` | `angle` | `integer` | `number` | `boolean` | `enum` | `string` | `selection`, optional `gizmo`)
 * - `PluginUiSpec` (Studio Ribbon + Inspector metadata) & `PluginMcpSpec` (zero-glue CLI MCP tool schema generation)
 * - Atomic `defineCadPlugin().register()` / idempotent disposer with rollback on partial failure
 *
 * 100% pure TypeScript with zero `node:*` imports (browser/Worker/Edge/Node-safe).
 */
import {
  getPartOperation,
  registerPartOperation,
  type PartOperationHandler,
  type RegisterPartOperationOptions,
} from '../part/part-registry.js';
import {
  registerDfmRulePack,
  registerPartCatalogProvider,
  registerProfileCatalogProvider,
  registerSheetBendTableProvider,
  type DfmRulePack,
  type PartCatalogProvider,
  type ProfileCatalogProvider,
  type SheetBendTableProvider,
} from './catalogs.js';

export const PLUGIN_SPI_VERSION = 2 as const;

export type PluginPermission =
  | 'brep:read'
  | 'brep:write'
  | 'catalog:read'
  | 'dfm:evaluate'
  | 'drawing:template'
  | `catalog:fetch:${string}`;

export type PluginGizmoKind = 'linear' | 'radial' | 'angular' | 'offset';
export type PluginGizmoAxis = 'x' | 'y' | 'z' | 'normal' | 'tangent';
export type PluginGizmoAnchor = 'origin' | 'selection-centroid' | 'selection-midpoint';

export interface PluginGizmoSpec {
  readonly kind: PluginGizmoKind;
  readonly axis?: PluginGizmoAxis;
  readonly anchor?: PluginGizmoAnchor;
  readonly scale?: number;
}

interface PluginParamBase {
  readonly label?: string;
  readonly description?: string;
  readonly required?: boolean;
}

export interface PluginLengthParamSchema extends PluginParamBase {
  readonly kind: 'length';
  readonly defaultMm: number;
  readonly minMm?: number;
  readonly maxMm?: number;
  readonly stepMm?: number;
  readonly gizmo?: PluginGizmoSpec;
}

export interface PluginAngleParamSchema extends PluginParamBase {
  readonly kind: 'angle';
  readonly defaultDeg: number;
  readonly minDeg?: number;
  readonly maxDeg?: number;
  readonly stepDeg?: number;
  readonly gizmo?: PluginGizmoSpec;
}

export interface PluginIntegerParamSchema extends PluginParamBase {
  readonly kind: 'integer';
  readonly default: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly gizmo?: PluginGizmoSpec;
}

export interface PluginNumberParamSchema extends PluginParamBase {
  readonly kind: 'number';
  readonly default: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly gizmo?: PluginGizmoSpec;
}

export interface PluginBooleanParamSchema extends PluginParamBase {
  readonly kind: 'boolean';
  readonly default: boolean;
}

export interface PluginEnumParamSchema extends PluginParamBase {
  readonly kind: 'enum';
  readonly options: readonly string[];
  readonly default: string;
}

export interface PluginStringParamSchema extends PluginParamBase {
  readonly kind: 'string';
  readonly default: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
}

export type PluginSelectionEntity = 'face' | 'edge' | 'body' | 'vertex' | 'sketch';

export interface PluginSelectionParamSchema extends PluginParamBase {
  readonly kind: 'selection';
  readonly entity: PluginSelectionEntity;
  readonly minCount?: number;
  readonly maxCount?: number;
}

export type PluginParamSchema =
  | PluginLengthParamSchema
  | PluginAngleParamSchema
  | PluginIntegerParamSchema
  | PluginNumberParamSchema
  | PluginBooleanParamSchema
  | PluginEnumParamSchema
  | PluginStringParamSchema
  | PluginSelectionParamSchema;

export type PluginParamsRecord = Readonly<Record<string, PluginParamSchema>>;

export interface PluginUiSpec {
  readonly label: string;
  readonly ribbonTab?: string;
  readonly ribbonGroup?: string;
  readonly icon?: string;
  readonly shortcut?: string;
  readonly category?: string;
  readonly description?: string;
  readonly hostUi?: boolean;
}

export interface PluginMcpSpec {
  readonly toolName: string;
  readonly description: string;
  readonly readOnly?: boolean;
  readonly idempotent?: boolean;
}

export type CadPluginTarget = 'universal' | 'studio';

export type StudioUiSlot = 'right-drawer' | 'bottom-panel' | 'modal';

export type StudioBridgeCapability =
  | 'selection:read'
  | 'mesh:import'
  | 'feature:insert'
  | 'document:export';

export interface CadPluginStudioUi {
  readonly panelId: string;
  readonly title: string;
  readonly slot: StudioUiSlot;
  readonly capabilities: readonly StudioBridgeCapability[];
  readonly iframeEntry?: string;
}

export interface CadPluginManifest {
  readonly spiVersion?: 2;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly sdkRange?: string;
  readonly description?: string;
  readonly author?: string;
  readonly license?: string;
  readonly permissions?: readonly PluginPermission[];
  readonly integrity?: string;
  readonly target?: CadPluginTarget;
  readonly studioUi?: CadPluginStudioUi;
}

export interface CadPluginOperationDefinition {
  readonly kind: string;
  readonly domain?: string;
  readonly replace?: boolean;
  readonly hostUi?: boolean;
  readonly params?: PluginParamsRecord;
  readonly ui?: PluginUiSpec;
  readonly mcp?: PluginMcpSpec;
  readonly handler: PartOperationHandler;
}

export interface DefinedCadPluginOperation extends CadPluginOperationDefinition {
  readonly domain: string;
  readonly hostUi: boolean;
  readonly params: PluginParamsRecord;
  readonly register: () => () => void;
}

export interface CadPluginDefinition {
  readonly manifest: CadPluginManifest;
  readonly operations?: readonly CadPluginOperationDefinition[];
  readonly partCatalogs?: readonly PartCatalogProvider[];
  readonly profileCatalogs?: readonly ProfileCatalogProvider[];
  readonly sheetBendTables?: readonly SheetBendTableProvider[];
  readonly dfmRulePacks?: readonly DfmRulePack[];
}

export interface PluginJsonSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly required: readonly string[];
  readonly additionalProperties: false;
}

export interface PluginMcpToolSchema {
  readonly pluginId: string;
  readonly operationKind: string;
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly idempotent: boolean;
  readonly inputSchema: PluginJsonSchema;
}

export type PluginParamValidationResult =
  | { readonly ok: true; readonly values: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly errors: readonly string[] };

export interface DefinedCadPlugin {
  readonly manifest: Readonly<
    CadPluginManifest & {
      readonly spiVersion: 2;
      readonly target: CadPluginTarget;
    }
  >;
  readonly operations: readonly DefinedCadPluginOperation[];
  readonly partCatalogs: readonly PartCatalogProvider[];
  readonly profileCatalogs: readonly ProfileCatalogProvider[];
  readonly sheetBendTables: readonly SheetBendTableProvider[];
  readonly dfmRulePacks: readonly DfmRulePack[];
  /** Atomically register all operations & catalog providers; returns an idempotent disposer. */
  readonly register: (options?: { readonly replace?: boolean }) => () => void;
  /** Validate and apply defaults to raw parameters for a declared operation kind. */
  readonly validateParams: (
    kind: string,
    rawParams?: Readonly<Record<string, unknown>>,
  ) => PluginParamValidationResult;
  /** Generate JSON Schema 2020-12 tool definitions for MCP auto-discovery. */
  readonly toMcpToolSchemas: () => readonly PluginMcpToolSchema[];
}

// ── Frozen Validation Constants ──

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MCP_TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const EMPTY_PARAMS: PluginParamsRecord = Object.freeze({});
const EMPTY_PERMISSIONS: readonly PluginPermission[] = Object.freeze([]);
const VALID_PARAM_KINDS: ReadonlySet<string> = new Set([
  'length',
  'angle',
  'integer',
  'number',
  'boolean',
  'enum',
  'string',
  'selection',
]);
const VALID_SELECTION_ENTITIES: ReadonlySet<string> = new Set([
  'face',
  'edge',
  'body',
  'vertex',
  'sketch',
]);
const VALID_PLUGIN_TARGETS: ReadonlySet<string> = new Set<CadPluginTarget>([
  'universal',
  'studio',
]);
const VALID_STUDIO_UI_SLOTS: ReadonlySet<string> = new Set<StudioUiSlot>([
  'right-drawer',
  'bottom-panel',
  'modal',
]);
const VALID_STUDIO_BRIDGE_CAPABILITIES: ReadonlySet<string> = new Set<StudioBridgeCapability>([
  'selection:read',
  'mesh:import',
  'feature:insert',
  'document:export',
]);
const STUDIO_PANEL_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const UNSAFE_IFRAME_SCHEME_RE = /^\s*(?:javascript|data|vbscript):/i;

function normalizeStudioUi(id: string, raw: CadPluginStudioUi): CadPluginStudioUi {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError(`defineCadPlugin(${id}): manifest.studioUi must be an object`);
  }
  const panelId = typeof raw.panelId === 'string' ? raw.panelId.trim() : '';
  if (!panelId || !STUDIO_PANEL_ID_RE.test(panelId)) {
    throw new RangeError(
      `defineCadPlugin(${id}): manifest.studioUi.panelId must match ${STUDIO_PANEL_ID_RE.source}, got "${String(raw.panelId)}"`,
    );
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) {
    throw new RangeError(`defineCadPlugin(${id}): manifest.studioUi.title must be non-empty`);
  }
  if (typeof raw.slot !== 'string' || !VALID_STUDIO_UI_SLOTS.has(raw.slot)) {
    throw new RangeError(
      `defineCadPlugin(${id}): manifest.studioUi.slot must be one of [right-drawer, bottom-panel, modal], got "${String(raw.slot)}"`,
    );
  }
  if (!Array.isArray(raw.capabilities)) {
    throw new TypeError(`defineCadPlugin(${id}): manifest.studioUi.capabilities must be an array`);
  }
  for (const cap of raw.capabilities) {
    if (typeof cap !== 'string' || !VALID_STUDIO_BRIDGE_CAPABILITIES.has(cap)) {
      throw new RangeError(
        `defineCadPlugin(${id}): unsupported manifest.studioUi.capabilities entry "${String(cap)}"`,
      );
    }
  }
  let iframeEntry: string | undefined;
  if (raw.iframeEntry !== undefined) {
    if (typeof raw.iframeEntry !== 'string' || !raw.iframeEntry.trim()) {
      throw new RangeError(
        `defineCadPlugin(${id}): manifest.studioUi.iframeEntry must be a non-empty string`,
      );
    }
    iframeEntry = raw.iframeEntry.trim();
    if (UNSAFE_IFRAME_SCHEME_RE.test(iframeEntry)) {
      throw new RangeError(
        `defineCadPlugin(${id}): manifest.studioUi.iframeEntry uses a disallowed URI scheme`,
      );
    }
  }
  return Object.freeze({
    panelId,
    title,
    slot: raw.slot,
    capabilities: Object.freeze([...raw.capabilities]),
    ...(iframeEntry !== undefined ? { iframeEntry } : {}),
  });
}

// ── Validation & Schema Helpers ──

const MAX_PARAM_PATTERN_LENGTH = 128;

/**
 * Heuristic check rejecting nested-quantifier regex patterns prone to catastrophic backtracking (ReDoS),
 * e.g. `(a+)+`, `([a-z]+)*`, `(a{1,5})+`, `(?:a+){2,}`, `(a+b*)+`.
 */
function hasNestedQuantifierPattern(pattern: string): boolean {
  let inClass = false;
  let escaped = false;
  const groupStack: boolean[] = [];

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      continue;
    }
    if (ch === '(') {
      groupStack.push(false);
      continue;
    }
    if (ch === ')') {
      const hadQuantifierInside = groupStack.pop() ?? false;
      const next = pattern[i + 1];
      const groupQuantified = next === '+' || next === '*' || next === '{';
      if (hadQuantifierInside && groupQuantified) {
        return true;
      }
      if ((hadQuantifierInside || groupQuantified) && groupStack.length > 0) {
        groupStack[groupStack.length - 1] = true;
      }
      continue;
    }
    if (ch === '+' || ch === '*' || ch === '{' || ch === '|') {
      if (ch !== '|') {
        const prev = pattern[i - 1];
        if (prev === '+' || prev === '*' || prev === '?' || prev === '}') {
          return true;
        }
      }
      if (groupStack.length > 0) {
        groupStack[groupStack.length - 1] = true;
      }
    }
  }
  return false;
}

function validateParamSchema(opKind: string, paramName: string, schema: PluginParamSchema): void {
  if (!schema || typeof schema !== 'object' || !VALID_PARAM_KINDS.has(schema.kind)) {
    throw new TypeError(
      `defineCadPlugin(${opKind}.${paramName}): unsupported param kind "${String((schema as { kind?: unknown })?.kind)}"`,
    );
  }
  switch (schema.kind) {
    case 'length':
      if (!Number.isFinite(schema.defaultMm)) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): defaultMm must be finite`);
      }
      if (schema.minMm !== undefined && schema.maxMm !== undefined && schema.minMm > schema.maxMm) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): minMm > maxMm`);
      }
      break;
    case 'angle':
      if (!Number.isFinite(schema.defaultDeg)) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): defaultDeg must be finite`);
      }
      if (schema.minDeg !== undefined && schema.maxDeg !== undefined && schema.minDeg > schema.maxDeg) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): minDeg > maxDeg`);
      }
      break;
    case 'integer':
      if (!Number.isInteger(schema.default)) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): default must be an integer`);
      }
      if (schema.min !== undefined && schema.max !== undefined && schema.min > schema.max) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): min > max`);
      }
      break;
    case 'number':
      if (!Number.isFinite(schema.default)) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): default must be finite`);
      }
      if (schema.min !== undefined && schema.max !== undefined && schema.min > schema.max) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): min > max`);
      }
      break;
    case 'boolean':
      if (typeof schema.default !== 'boolean') {
        throw new TypeError(`defineCadPlugin(${opKind}.${paramName}): default must be a boolean`);
      }
      break;
    case 'enum':
      if (!Array.isArray(schema.options) || schema.options.length === 0) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): enum options must be non-empty`);
      }
      if (!schema.options.includes(schema.default)) {
        throw new RangeError(
          `defineCadPlugin(${opKind}.${paramName}): default "${schema.default}" is not in options`,
        );
      }
      break;
    case 'string':
      if (typeof schema.default !== 'string') {
        throw new TypeError(`defineCadPlugin(${opKind}.${paramName}): default must be a string`);
      }
      if (schema.pattern !== undefined) {
        if (typeof schema.pattern !== 'string' || schema.pattern.length === 0) {
          throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): pattern must be a non-empty string`);
        }
        if (schema.pattern.length > MAX_PARAM_PATTERN_LENGTH) {
          throw new RangeError(
            `defineCadPlugin(${opKind}.${paramName}): pattern exceeds maximum length of ${MAX_PARAM_PATTERN_LENGTH} characters`,
          );
        }
        if (hasNestedQuantifierPattern(schema.pattern)) {
          throw new RangeError(
            `defineCadPlugin(${opKind}.${paramName}): pattern contains nested quantifiers disallowed for ReDoS safety`,
          );
        }
        try {
          new RegExp(schema.pattern);
        } catch (err) {
          throw new RangeError(
            `defineCadPlugin(${opKind}.${paramName}): invalid RegExp pattern "${schema.pattern}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      break;
    case 'selection':
      if (!VALID_SELECTION_ENTITIES.has(schema.entity)) {
        throw new RangeError(
          `defineCadPlugin(${opKind}.${paramName}): unsupported selection entity "${String(schema.entity)}"`,
        );
      }
      if (
        schema.minCount !== undefined &&
        schema.maxCount !== undefined &&
        schema.minCount > schema.maxCount
      ) {
        throw new RangeError(`defineCadPlugin(${opKind}.${paramName}): minCount > maxCount`);
      }
      break;
  }
}

/** Convert a plugin's declarative `PluginParamsRecord` into a JSON Schema 2020-12 object. */
export function pluginParamsToJsonSchema(params: PluginParamsRecord): PluginJsonSchema {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];

  for (const [name, schema] of Object.entries(params)) {
    const desc = schema.description ?? schema.label;
    switch (schema.kind) {
      case 'length':
        properties[name] = {
          type: 'number',
          default: schema.defaultMm,
          ...(schema.minMm !== undefined ? { minimum: schema.minMm } : {}),
          ...(schema.maxMm !== undefined ? { maximum: schema.maxMm } : {}),
          ...(desc ? { description: `${desc} (mm)` } : { description: 'Length in mm' }),
        };
        break;
      case 'angle':
        properties[name] = {
          type: 'number',
          default: schema.defaultDeg,
          ...(schema.minDeg !== undefined ? { minimum: schema.minDeg } : {}),
          ...(schema.maxDeg !== undefined ? { maximum: schema.maxDeg } : {}),
          ...(desc ? { description: `${desc} (deg)` } : { description: 'Angle in degrees' }),
        };
        break;
      case 'integer':
        properties[name] = {
          type: 'integer',
          default: schema.default,
          ...(schema.min !== undefined ? { minimum: schema.min } : {}),
          ...(schema.max !== undefined ? { maximum: schema.max } : {}),
          ...(desc ? { description: desc } : {}),
        };
        break;
      case 'number':
        properties[name] = {
          type: 'number',
          default: schema.default,
          ...(schema.min !== undefined ? { minimum: schema.min } : {}),
          ...(schema.max !== undefined ? { maximum: schema.max } : {}),
          ...(desc ? { description: schema.unit ? `${desc} (${schema.unit})` : desc } : {}),
        };
        break;
      case 'boolean':
        properties[name] = {
          type: 'boolean',
          default: schema.default,
          ...(desc ? { description: desc } : {}),
        };
        break;
      case 'enum':
        properties[name] = {
          type: 'string',
          enum: [...schema.options],
          default: schema.default,
          ...(desc ? { description: desc } : {}),
        };
        break;
      case 'string':
        properties[name] = {
          type: 'string',
          default: schema.default,
          ...(schema.minLength !== undefined ? { minLength: schema.minLength } : {}),
          ...(schema.maxLength !== undefined ? { maxLength: schema.maxLength } : {}),
          ...(schema.pattern !== undefined ? { pattern: schema.pattern } : {}),
          ...(desc ? { description: desc } : {}),
        };
        break;
      case 'selection':
        properties[name] = {
          type: 'array',
          items: { type: 'string' },
          ...(schema.minCount !== undefined ? { minItems: schema.minCount } : {}),
          ...(schema.maxCount !== undefined ? { maxItems: schema.maxCount } : {}),
          description: desc ?? `Selected ${schema.entity} references`,
        };
        break;
    }
    if (schema.required) {
      required.push(name);
    }
  }

  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
}

/** Validate and normalize raw parameter values against a `PluginParamsRecord`. */
export function validatePluginParams(
  params: PluginParamsRecord,
  rawParams: Readonly<Record<string, unknown>> = {},
): PluginParamValidationResult {
  const errors: string[] = [];
  const values: Record<string, unknown> = {};

  for (const key of Object.keys(rawParams)) {
    if (
      rawParams[key] !== undefined &&
      !Object.prototype.hasOwnProperty.call(params, key)
    ) {
      errors.push(`unknown parameter "${key}"`);
    }
  }

  for (const [name, schema] of Object.entries(params)) {
    const hasOwn = Object.prototype.hasOwnProperty.call(rawParams, name) && rawParams[name] !== undefined;
    const raw = rawParams[name];

    if (!hasOwn) {
      if (schema.required && schema.kind === 'selection') {
        errors.push(`${name}: required ${schema.entity} selection is missing`);
        continue;
      }
      switch (schema.kind) {
        case 'length':
          values[name] = schema.defaultMm;
          break;
        case 'angle':
          values[name] = schema.defaultDeg;
          break;
        case 'integer':
        case 'number':
        case 'boolean':
        case 'enum':
        case 'string':
          values[name] = schema.default;
          break;
        case 'selection':
          values[name] = [];
          break;
      }
      continue;
    }

    switch (schema.kind) {
      case 'length':
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          errors.push(`${name}: must be a finite length in mm`);
        } else {
          if (schema.minMm !== undefined && raw < schema.minMm) {
            errors.push(`${name}: ${raw} mm is below minMm (${schema.minMm} mm)`);
          }
          if (schema.maxMm !== undefined && raw > schema.maxMm) {
            errors.push(`${name}: ${raw} mm exceeds maxMm (${schema.maxMm} mm)`);
          }
          values[name] = raw;
        }
        break;
      case 'angle':
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          errors.push(`${name}: must be a finite angle in degrees`);
        } else {
          if (schema.minDeg !== undefined && raw < schema.minDeg) {
            errors.push(`${name}: ${raw} deg is below minDeg (${schema.minDeg} deg)`);
          }
          if (schema.maxDeg !== undefined && raw > schema.maxDeg) {
            errors.push(`${name}: ${raw} deg exceeds maxDeg (${schema.maxDeg} deg)`);
          }
          values[name] = raw;
        }
        break;
      case 'integer':
        if (typeof raw !== 'number' || !Number.isInteger(raw)) {
          errors.push(`${name}: must be an integer`);
        } else {
          if (schema.min !== undefined && raw < schema.min) {
            errors.push(`${name}: ${raw} is below min (${schema.min})`);
          }
          if (schema.max !== undefined && raw > schema.max) {
            errors.push(`${name}: ${raw} exceeds max (${schema.max})`);
          }
          values[name] = raw;
        }
        break;
      case 'number':
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          errors.push(`${name}: must be a finite number`);
        } else {
          if (schema.min !== undefined && raw < schema.min) {
            errors.push(`${name}: ${raw} is below min (${schema.min})`);
          }
          if (schema.max !== undefined && raw > schema.max) {
            errors.push(`${name}: ${raw} exceeds max (${schema.max})`);
          }
          values[name] = raw;
        }
        break;
      case 'boolean':
        if (typeof raw !== 'boolean') {
          errors.push(`${name}: must be a boolean`);
        } else {
          values[name] = raw;
        }
        break;
      case 'enum':
        if (typeof raw !== 'string' || !schema.options.includes(raw)) {
          errors.push(`${name}: must be one of [${schema.options.join(', ')}]`);
        } else {
          values[name] = raw;
        }
        break;
      case 'string':
        if (typeof raw !== 'string') {
          errors.push(`${name}: must be a string`);
        } else {
          if (schema.minLength !== undefined && raw.length < schema.minLength) {
            errors.push(`${name}: length ${raw.length} is below minLength (${schema.minLength})`);
          }
          if (schema.maxLength !== undefined && raw.length > schema.maxLength) {
            errors.push(`${name}: length ${raw.length} exceeds maxLength (${schema.maxLength})`);
          }
          if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(raw)) {
            errors.push(`${name}: does not match pattern ${schema.pattern}`);
          }
          values[name] = raw;
        }
        break;
      case 'selection': {
        const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : null;
        if (!list || !list.every((item) => typeof item === 'string' && item.length > 0)) {
          errors.push(`${name}: must be a string or string[] of ${schema.entity} references`);
        } else {
          if (schema.minCount !== undefined && list.length < schema.minCount) {
            errors.push(`${name}: requires at least ${schema.minCount} ${schema.entity} reference(s)`);
          }
          if (schema.maxCount !== undefined && list.length > schema.maxCount) {
            errors.push(`${name}: allows at most ${schema.maxCount} ${schema.entity} reference(s)`);
          }
          values[name] = [...list];
        }
        break;
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, values };
}

// ── CadPluginRegistry ──

const registeredPlugins = new Map<string, {
  readonly plugin: DefinedCadPlugin;
  readonly dispose: () => void;
}>();

export interface CadPluginRegistryApi {
  readonly register: (
    plugin: DefinedCadPlugin,
    options?: { readonly replace?: boolean },
  ) => () => void;
  readonly unregister: (pluginId: string) => boolean;
  readonly get: (pluginId: string) => DefinedCadPlugin | undefined;
  readonly has: (pluginId: string) => boolean;
  readonly list: () => readonly DefinedCadPlugin[];
  readonly listOperations: () => readonly DefinedCadPluginOperation[];
  readonly listMcpToolSchemas: () => readonly PluginMcpToolSchema[];
}

function registerPluginInternal(
  plugin: DefinedCadPlugin,
  options?: { readonly replace?: boolean },
): () => void {
  const id = plugin.manifest.id;
  const existing = registeredPlugins.get(id);
  if (existing) {
    if (!options?.replace) {
      throw new RangeError(
        `CadPluginRegistry: plugin "${id}" is already registered (pass { replace: true } to override)`,
      );
    }
    existing.dispose();
  }

  const disposers: Array<() => void> = [];
  const replaceOpt = options?.replace ? { replace: true } : undefined;
  try {
    for (const op of plugin.operations) {
      const existingOp = getPartOperation(op.kind);
      if (existingOp && existingOp.domain !== id && existingOp.domain !== op.domain) {
        throw new RangeError(
          `CadPluginRegistry(${id}): cannot overwrite operation "${op.kind}" owned by "${existingOp.domain}"`,
        );
      }
      const sameOwnerReplace = Boolean(existingOp && (existingOp.domain === id || existingOp.domain === op.domain));
      const regOpts: RegisterPartOperationOptions = {
        domain: op.domain,
        ownerId: id,
        hostUi: op.hostUi,
        ...(sameOwnerReplace ? { replace: true } : {}),
      };
      disposers.push(registerPartOperation(op.kind, op.handler, regOpts));
    }
    for (const cat of plugin.partCatalogs) {
      disposers.push(registerPartCatalogProvider(cat, replaceOpt));
    }
    for (const prof of plugin.profileCatalogs) {
      disposers.push(registerProfileCatalogProvider(prof, replaceOpt));
    }
    for (const bend of plugin.sheetBendTables) {
      disposers.push(registerSheetBendTableProvider(bend, replaceOpt));
    }
    for (const pack of plugin.dfmRulePacks) {
      disposers.push(registerDfmRulePack(pack, replaceOpt));
    }
  } catch (err) {
    for (let i = disposers.length - 1; i >= 0; i--) {
      disposers[i]();
    }
    throw err;
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (let i = disposers.length - 1; i >= 0; i--) {
      disposers[i]();
    }
    const cur = registeredPlugins.get(id);
    if (cur && cur.plugin === plugin) {
      registeredPlugins.delete(id);
    }
  };

  registeredPlugins.set(id, { plugin, dispose });
  return dispose;
}

export const CadPluginRegistry: CadPluginRegistryApi = Object.freeze({
  register: registerPluginInternal,
  unregister(pluginId: string): boolean {
    const entry = registeredPlugins.get(pluginId);
    if (!entry) return false;
    entry.dispose();
    return true;
  },
  get(pluginId: string): DefinedCadPlugin | undefined {
    return registeredPlugins.get(pluginId)?.plugin;
  },
  has(pluginId: string): boolean {
    return registeredPlugins.has(pluginId);
  },
  list(): readonly DefinedCadPlugin[] {
    return Array.from(registeredPlugins.values(), (entry) => entry.plugin);
  },
  listOperations(): readonly DefinedCadPluginOperation[] {
    const out: DefinedCadPluginOperation[] = [];
    for (const entry of registeredPlugins.values()) {
      for (const op of entry.plugin.operations) {
        out.push(op);
      }
    }
    return out;
  },
  listMcpToolSchemas(): readonly PluginMcpToolSchema[] {
    const out: PluginMcpToolSchema[] = [];
    for (const entry of registeredPlugins.values()) {
      for (const schema of entry.plugin.toMcpToolSchemas()) {
        out.push(schema);
      }
    }
    return out;
  },
});

// ── defineCadPlugin() ──

/**
 * Define a validated, frozen `@barocss/cad/plugin` v2 plugin combining custom `evaluateCadPart`
 * operations (with declarative parameter, UI, gizmo, and MCP tool schemas) and optional external
 * part/profile/sheet-bend catalogs or DFM rule packs.
 */
export function defineCadPlugin(definition: CadPluginDefinition): DefinedCadPlugin {
  if (!definition || typeof definition !== 'object') {
    throw new TypeError('defineCadPlugin: definition must be an object');
  }
  const m = definition.manifest;
  if (!m || typeof m !== 'object') {
    throw new TypeError('defineCadPlugin: manifest is required');
  }
  const id = typeof m.id === 'string' ? m.id.trim() : '';
  if (!id || !PLUGIN_ID_RE.test(id)) {
    throw new RangeError(
      `defineCadPlugin: manifest.id must match ${PLUGIN_ID_RE.source}, got "${String(m.id)}"`,
    );
  }
  const name = typeof m.name === 'string' ? m.name.trim() : '';
  if (!name) {
    throw new RangeError(`defineCadPlugin(${id}): manifest.name must be non-empty`);
  }
  const version = typeof m.version === 'string' ? m.version.trim() : '';
  if (!version || !SEMVER_RE.test(version)) {
    throw new RangeError(
      `defineCadPlugin(${id}): manifest.version must be valid SemVer, got "${String(m.version)}"`,
    );
  }
  if (m.spiVersion !== undefined && m.spiVersion !== PLUGIN_SPI_VERSION) {
    throw new RangeError(
      `defineCadPlugin(${id}): unsupported spiVersion ${String(m.spiVersion)} (expected 2)`,
    );
  }
  const target: CadPluginTarget = m.target ?? 'universal';
  if (typeof target !== 'string' || !VALID_PLUGIN_TARGETS.has(target)) {
    throw new RangeError(
      `defineCadPlugin(${id}): manifest.target must be "universal" or "studio", got "${String(m.target)}"`,
    );
  }
  const studioUi = m.studioUi !== undefined ? normalizeStudioUi(id, m.studioUi) : undefined;

  const manifest: Readonly<
    CadPluginManifest & {
      readonly spiVersion: 2;
      readonly target: CadPluginTarget;
    }
  > = Object.freeze({
    ...m,
    spiVersion: PLUGIN_SPI_VERSION,
    id,
    name,
    version,
    target,
    permissions: m.permissions ? Object.freeze([...m.permissions]) : EMPTY_PERMISSIONS,
    ...(studioUi !== undefined ? { studioUi } : {}),
  });

  const opSeen = new Set<string>();
  const operations: DefinedCadPluginOperation[] = [];
  for (const rawOp of definition.operations ?? []) {
    const kind = typeof rawOp.kind === 'string' ? rawOp.kind.trim() : '';
    if (!kind) {
      throw new RangeError(`defineCadPlugin(${id}): operation kind must be non-empty`);
    }
    if (opSeen.has(kind)) {
      throw new RangeError(`defineCadPlugin(${id}): duplicate operation kind "${kind}"`);
    }
    opSeen.add(kind);
    if (typeof rawOp.handler !== 'function') {
      throw new TypeError(`defineCadPlugin(${id}.${kind}): handler must be a function`);
    }
    if (rawOp.mcp) {
      if (!MCP_TOOL_NAME_RE.test(rawOp.mcp.toolName)) {
        throw new RangeError(
          `defineCadPlugin(${id}.${kind}): mcp.toolName "${rawOp.mcp.toolName}" must match ${MCP_TOOL_NAME_RE.source}`,
        );
      }
      if (!rawOp.mcp.description?.trim()) {
        throw new RangeError(
          `defineCadPlugin(${id}.${kind}): mcp.description must be non-empty`,
        );
      }
    }
    const params: PluginParamsRecord = rawOp.params
      ? Object.freeze({ ...rawOp.params })
      : EMPTY_PARAMS;
    for (const [paramName, schema] of Object.entries(params)) {
      validateParamSchema(kind, paramName, schema);
    }

    const domain = rawOp.domain?.trim() || id;
    const hostUi = rawOp.ui?.hostUi ?? rawOp.hostUi ?? true;
    const replace = rawOp.replace;
    const handler = rawOp.handler;

    operations.push(
      Object.freeze({
        kind,
        domain,
        hostUi,
        ...(replace === undefined ? {} : { replace }),
        params,
        ...(rawOp.ui ? { ui: Object.freeze({ ...rawOp.ui }) } : {}),
        ...(rawOp.mcp ? { mcp: Object.freeze({ ...rawOp.mcp }) } : {}),
        handler,
        register: () => {
          const existingOp = getPartOperation(kind);
          if (existingOp && existingOp.domain !== domain && existingOp.domain !== id) {
            throw new RangeError(
              `defineCadPlugin(${id}): cannot overwrite operation "${kind}" owned by "${existingOp.domain}"`,
            );
          }
          const safeOpts: RegisterPartOperationOptions = {
            domain,
            ownerId: id,
            hostUi,
            ...(existingOp ? { replace: true } : {}),
          };
          return registerPartOperation(kind, handler, safeOpts);
        },
      }),
    );
  }

  const frozenOperations = Object.freeze(operations);
  const partCatalogs = Object.freeze([...(definition.partCatalogs ?? [])]);
  const profileCatalogs = Object.freeze([...(definition.profileCatalogs ?? [])]);
  const sheetBendTables = Object.freeze([...(definition.sheetBendTables ?? [])]);
  const dfmRulePacks = Object.freeze([...(definition.dfmRulePacks ?? [])]);

  const opByKind = new Map(frozenOperations.map((op) => [op.kind, op]));

  const plugin: DefinedCadPlugin = Object.freeze<DefinedCadPlugin>({
    manifest,
    operations: frozenOperations,
    partCatalogs,
    profileCatalogs,
    sheetBendTables,
    dfmRulePacks,
    register(options?: { readonly replace?: boolean }) {
      return registerPluginInternal(plugin, options);
    },
    validateParams(
      kind: string,
      rawParams?: Readonly<Record<string, unknown>>,
    ): PluginParamValidationResult {
      const op = opByKind.get(kind);
      if (!op) {
        return { ok: false, errors: [`Unknown operation kind "${kind}" in plugin "${id}"`] };
      }
      return validatePluginParams(op.params, rawParams);
    },
    toMcpToolSchemas() {
      const schemas: PluginMcpToolSchema[] = [];
      for (const op of frozenOperations) {
        if (!op.mcp) continue;
        schemas.push({
          pluginId: id,
          operationKind: op.kind,
          name: op.mcp.toolName,
          description: op.mcp.description,
          readOnly: op.mcp.readOnly ?? false,
          idempotent: op.mcp.idempotent ?? true,
          inputSchema: pluginParamsToJsonSchema(op.params),
        });
      }
      return schemas;
    },
  });

  return plugin;
}
