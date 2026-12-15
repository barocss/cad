/**
 * Unified Command Registry — "Everything is a Command" (`barocss/cad#3604`).
 *
 * Single source of truth for CAD command IDs, JSON Schema 2020-12 parameter definitions,
 * strict parameter validation with Levenshtein typo suggestions (`operaton → operation`,
 * `raduis → radius`), execution handlers, and deterministic reference documentation generation.
 *
 * Studio UI actions, MCP tools, CLI subcommands (`run-script`), and JSON command scripts
 * all invoke the exact same registered handlers through `cadCommandRegistry`.
 */
import { meshConvert } from '@barocss/cad';
import {
  executeDeleteFaceHealAction,
  executeInverseEditAction,
  executePromoteAction,
  type PromoteActionInput,
} from '../app/vefbAgentActions';
import { refOf } from '../doc/bodyRef';
import { withNode } from '../doc/graph';
import { isLocalOnlyPart, validateDocumentFrameIsolation } from '../doc/frameIsolation';
import { addContactPair, enableContactSets, listContactSets } from '../assembly/contactSets';
import { featureId } from '../doc/ids';
import type {
  BodyRef,
  DocPlane,
  ModelNode,
  SketchNode,
  StudioDoc,
  SweepCurvePath,
} from '../doc/types';
import { emptyDoc } from '../engine/doc';
import { applyDesignForm } from '../engine/designForms';
import { applyInlineParamDefinition, parseInlineParamDefinition } from '../engine/inlineParameter';
import {
  evaluateDoc,
  exportStudioStep,
  stlFor,
  type BodyResult,
} from '../engine/evaluate';
import { isRefusal } from '../engine/refusal';
import { revisionOf } from '../util/revision';

export type CadCommandSideEffects = 'none' | 'doc' | 'io';

export type CadCommandCategory =
  | 'document'
  | 'sketch'
  | 'solid'
  | 'modify'
  | 'direct'
  | 'carve'
  | 'mesh'
  | 'assembly'
  | 'export';

export interface CadCommandJsonSchemaProperty {
  readonly type: string | readonly string[];
  readonly description?: string;
  readonly enum?: readonly unknown[];
  readonly items?: Readonly<Record<string, unknown>>;
  readonly properties?: Readonly<Record<string, CadCommandJsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly default?: unknown;
}

export interface CadCommandJsonSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, CadCommandJsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

export interface CadCommandValidationIssue {
  readonly kind: 'unknown-param' | 'missing-required' | 'type-mismatch' | 'enum-mismatch' | 'range-error';
  readonly key: string;
  readonly message: string;
  readonly suggestion?: string;
}

export interface CadCommandValidationResult {
  readonly ok: boolean;
  readonly issues: readonly CadCommandValidationIssue[];
  readonly warnings: readonly string[];
}

export interface CadCommandRefusal {
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface CadCommandArtifact {
  readonly format: 'step' | 'stl';
  readonly out?: string;
  readonly text?: string;
  readonly bytesBase64?: string;
  readonly bytes: number;
  readonly sha256?: string;
  readonly name?: string;
}

export interface CadCommandContext {
  readonly doc: StudioDoc;
  readonly onArtifact?: (artifact: CadCommandArtifact) => void;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type CadCommandExecutionResult =
  | {
      readonly ok: true;
      readonly commandId: string;
      readonly doc: StudioDoc;
      readonly historyDelta: number;
      readonly addedNodeIndices: readonly number[];
      readonly addedFeatureIds: readonly string[];
      readonly bodyCount: number;
      readonly volumeMm3: number | null;
      readonly revisionBefore: string;
      readonly revisionAfter: string;
      readonly artifact?: CadCommandArtifact;
      readonly receipt?: Readonly<Record<string, unknown>>;
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly commandId: string;
      readonly doc: StudioDoc;
      readonly refusal: CadCommandRefusal;
      readonly warnings: readonly string[];
    };

export interface CadCommandDefinition {
  readonly id: string;
  readonly category: CadCommandCategory;
  readonly description: string;
  readonly sideEffects: CadCommandSideEffects;
  readonly inputSchema: CadCommandJsonSchema;
  readonly execute: (
    ctx: CadCommandContext,
    params: Readonly<Record<string, unknown>>,
  ) => CadCommandExecutionResult;
}

export interface CadCommandMetadata {
  readonly id: string;
  readonly category: CadCommandCategory;
  readonly description: string;
  readonly sideEffects: CadCommandSideEffects;
  readonly inputSchema: CadCommandJsonSchema;
}

const EMPTY_WARNINGS: readonly string[] = Object.freeze([]);
const EMPTY_INDICES: readonly number[] = Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);

function round6(x: number): number {
  const r = Math.round(x * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function totalSolidVolume(bodies: readonly BodyResult[]): number | null {
  let sum = 0;
  let found = false;
  for (const b of bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume)) {
      sum += b.volume;
      found = true;
    }
  }
  return found ? round6(sum) : null;
}

function toRefusal(err: unknown, fallbackCode: string): CadCommandRefusal {
  if (isRefusal(err)) {
    return {
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details as Readonly<Record<string, unknown>> } : {}),
    };
  }
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; diagnosticCode?: unknown; message?: unknown; summary?: unknown; details?: unknown };
    const message = typeof rec.message === 'string'
      ? rec.message
      : typeof rec.summary === 'string'
        ? rec.summary
        : String(err);
    const code = typeof rec.diagnosticCode === 'string' && rec.diagnosticCode.length > 0
      ? rec.diagnosticCode
      : typeof rec.code === 'string' && rec.code.length > 0
        ? rec.code
        : fallbackCode;
    return {
      code,
      message,
      ...(rec.details && typeof rec.details === 'object'
        ? { details: rec.details as Readonly<Record<string, unknown>> }
        : {}),
    };
  }
  return { code: fallbackCode, message: String(err) };
}

/** Compute Levenshtein edit distance for parameter & command typo suggestions. */
export function commandLevenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

/** Suggest the closest known key for a misspelled parameter or command ID, or `null` if none is close. */
export function suggestClosestIdentifier(
  unknownKey: string,
  candidates: readonly string[],
): string | null {
  if (candidates.length === 0) return null;
  const lower = unknownKey.toLowerCase();
  const maxDist = Math.max(2, Math.min(4, Math.floor(unknownKey.length / 2) + 1));
  let best: string | null = null;
  let bestDist = Infinity;
  for (const candidate of candidates) {
    const cLower = candidate.toLowerCase();
    if (cLower === lower) return candidate;
    const dist = commandLevenshteinDistance(lower, cLower);
    if (dist < bestDist && dist <= maxDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function matchesSchemaType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'null':
      return value === null;
    default:
      return true;
  }
}

function validateArrayItems(
  commandId: string,
  parentKey: string,
  arr: readonly unknown[],
  itemSchema: Readonly<Record<string, unknown>>,
  issues: CadCommandValidationIssue[],
): void {
  const rawType = itemSchema.type;
  const itemTypes = typeof rawType === 'string'
    ? [rawType]
    : Array.isArray(rawType)
      ? rawType.filter((t): t is string => typeof t === 'string')
      : [];
  const itemEnum = Array.isArray(itemSchema.enum) ? itemSchema.enum : null;
  const nestedItems =
    itemSchema.items && typeof itemSchema.items === 'object' && !Array.isArray(itemSchema.items)
      ? (itemSchema.items as Readonly<Record<string, unknown>>)
      : null;

  for (let i = 0; i < arr.length; i++) {
    const elem = arr[i];
    const elemKey = `${parentKey}[${i}]`;
    if (itemTypes.length > 0 && !itemTypes.some(t => matchesSchemaType(elem, t))) {
      issues.push({
        kind: 'type-mismatch',
        key: elemKey,
        message: `Parameter "${elemKey}" for command "${commandId}" must be of type ${itemTypes.join(' | ')}.`,
      });
      continue;
    }
    if (itemEnum && !itemEnum.includes(elem)) {
      const strEnums = itemEnum.filter((v): v is string => typeof v === 'string');
      const suggestion = typeof elem === 'string' ? suggestClosestIdentifier(elem, strEnums) : null;
      issues.push({
        kind: 'enum-mismatch',
        key: elemKey,
        ...(suggestion ? { suggestion } : {}),
        message: suggestion
          ? `Invalid value "${String(elem)}" for "${elemKey}" in command "${commandId}". Did you mean "${suggestion}"?`
          : `Invalid value "${String(elem)}" for "${elemKey}" in command "${commandId}". Allowed: ${itemEnum.map(String).join(', ')}.`,
      });
    }
    if (typeof elem === 'number') {
      if (typeof itemSchema.minimum === 'number' && elem < itemSchema.minimum) {
        issues.push({
          kind: 'range-error',
          key: elemKey,
          message: `Parameter "${elemKey}" must be >= ${itemSchema.minimum} (got ${elem}).`,
        });
      }
      if (typeof itemSchema.exclusiveMinimum === 'number' && elem <= itemSchema.exclusiveMinimum) {
        issues.push({
          kind: 'range-error',
          key: elemKey,
          message: `Parameter "${elemKey}" must be > ${itemSchema.exclusiveMinimum} (got ${elem}).`,
        });
      }
      if (typeof itemSchema.maximum === 'number' && elem > itemSchema.maximum) {
        issues.push({
          kind: 'range-error',
          key: elemKey,
          message: `Parameter "${elemKey}" must be <= ${itemSchema.maximum} (got ${elem}).`,
        });
      }
    }
    if (typeof elem === 'string') {
      if (typeof itemSchema.minLength === 'number' && elem.length < itemSchema.minLength) {
        issues.push({
          kind: 'range-error',
          key: elemKey,
          message: `Parameter "${elemKey}" length must be >= ${itemSchema.minLength}.`,
        });
      }
      if (typeof itemSchema.maxLength === 'number' && elem.length > itemSchema.maxLength) {
        issues.push({
          kind: 'range-error',
          key: elemKey,
          message: `Parameter "${elemKey}" length must be <= ${itemSchema.maxLength}.`,
        });
      }
    }
    if (Array.isArray(elem)) {
      if (typeof itemSchema.minItems === 'number' && elem.length < itemSchema.minItems) {
        issues.push({
          kind: 'range-error',
          key: elemKey,
          message: `Parameter "${elemKey}" must contain at least ${itemSchema.minItems} item(s).`,
        });
      }
      if (typeof itemSchema.maxItems === 'number' && elem.length > itemSchema.maxItems) {
        issues.push({
          kind: 'range-error',
          key: elemKey,
          message: `Parameter "${elemKey}" must contain at most ${itemSchema.maxItems} item(s).`,
        });
      }
      if (nestedItems) {
        validateArrayItems(commandId, elemKey, elem, nestedItems, issues);
      }
    }
  }
}

/** Validate command parameters strictly against a command's JSON Schema, emitting typo suggestions. */
export function validateCommandParams(
  commandId: string,
  schema: CadCommandJsonSchema,
  rawParams: unknown,
): CadCommandValidationResult {
  if (
    rawParams !== undefined &&
    (typeof rawParams !== 'object' || rawParams === null || Array.isArray(rawParams))
  ) {
    const issue: CadCommandValidationIssue = {
      kind: 'type-mismatch',
      key: '$root',
      message: `Command "${commandId}" params must be a JSON object.`,
    };
    return Object.freeze({ ok: false, issues: Object.freeze([issue]), warnings: Object.freeze([issue.message]) });
  }

  const params = (rawParams ?? {}) as Record<string, unknown>;
  const validKeys = Object.keys(schema.properties);
  const validSet = new Set(validKeys);
  const issues: CadCommandValidationIssue[] = [];

  // 1. Unknown / misspelled parameters (`additionalProperties: false`)
  for (const key of Object.keys(params)) {
    if (params[key] === undefined) continue;
    if (validSet.has(key)) continue;
    const suggestion = suggestClosestIdentifier(key, validKeys);
    issues.push({
      kind: 'unknown-param',
      key,
      ...(suggestion ? { suggestion } : {}),
      message: suggestion
        ? `Unknown parameter "${key}" for command "${commandId}". Did you mean "${suggestion}"?`
        : `Unknown parameter "${key}" for command "${commandId}". Valid parameters: ${validKeys.join(', ') || '(none)'}.`,
    });
  }

  // 2. Required parameters
  for (const reqKey of schema.required ?? []) {
    if (!(reqKey in params) || params[reqKey] === undefined) {
      issues.push({
        kind: 'missing-required',
        key: reqKey,
        message: `Missing required parameter "${reqKey}" for command "${commandId}".`,
      });
    }
  }

  // 3. Property-level type / enum / numeric & length bounds
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined) continue;
    const prop = schema.properties[key];
    if (!prop) continue;

    const types = Array.isArray(prop.type) ? prop.type : [prop.type];
    if (!types.some(t => matchesSchemaType(val, t))) {
      issues.push({
        kind: 'type-mismatch',
        key,
        message: `Parameter "${key}" for command "${commandId}" must be of type ${types.join(' | ')}.`,
      });
      continue;
    }

    if (Array.isArray(prop.enum) && !prop.enum.includes(val)) {
      const strEnums = prop.enum.filter((v): v is string => typeof v === 'string');
      const suggestion = typeof val === 'string' ? suggestClosestIdentifier(val, strEnums) : null;
      issues.push({
        kind: 'enum-mismatch',
        key,
        ...(suggestion ? { suggestion } : {}),
        message: suggestion
          ? `Invalid value "${String(val)}" for "${key}" in command "${commandId}". Did you mean "${suggestion}"?`
          : `Invalid value "${String(val)}" for "${key}" in command "${commandId}". Allowed: ${prop.enum.map(String).join(', ')}.`,
      });
    }

    if (typeof val === 'number') {
      if (typeof prop.minimum === 'number' && val < prop.minimum) {
        issues.push({
          kind: 'range-error',
          key,
          message: `Parameter "${key}" must be >= ${prop.minimum} (got ${val}).`,
        });
      }
      if (typeof prop.exclusiveMinimum === 'number' && val <= prop.exclusiveMinimum) {
        issues.push({
          kind: 'range-error',
          key,
          message: `Parameter "${key}" must be > ${prop.exclusiveMinimum} (got ${val}).`,
        });
      }
      if (typeof prop.maximum === 'number' && val > prop.maximum) {
        issues.push({
          kind: 'range-error',
          key,
          message: `Parameter "${key}" must be <= ${prop.maximum} (got ${val}).`,
        });
      }
    }

    if (typeof val === 'string') {
      if (typeof prop.minLength === 'number' && val.length < prop.minLength) {
        issues.push({
          kind: 'range-error',
          key,
          message: `Parameter "${key}" length must be >= ${prop.minLength}.`,
        });
      }
      if (typeof prop.maxLength === 'number' && val.length > prop.maxLength) {
        issues.push({
          kind: 'range-error',
          key,
          message: `Parameter "${key}" length must be <= ${prop.maxLength}.`,
        });
      }
    }

    if (Array.isArray(val)) {
      if (typeof prop.minItems === 'number' && val.length < prop.minItems) {
        issues.push({
          kind: 'range-error',
          key,
          message: `Parameter "${key}" must contain at least ${prop.minItems} item(s).`,
        });
      }
      if (typeof prop.maxItems === 'number' && val.length > prop.maxItems) {
        issues.push({
          kind: 'range-error',
          key,
          message: `Parameter "${key}" must contain at most ${prop.maxItems} item(s).`,
        });
      }
      if (prop.items && typeof prop.items === 'object' && !Array.isArray(prop.items)) {
        validateArrayItems(commandId, key, val, prop.items, issues);
      }
    }
  }

  return Object.freeze({
    ok: issues.length === 0,
    issues: Object.freeze(issues),
    warnings: Object.freeze(issues.map(i => i.message)),
  });
}

/**
 * Single-source-of-truth command registry (`#3604`).
 */
export class CadCommandRegistry {
  private readonly commands = new Map<string, CadCommandDefinition>();

  register(def: CadCommandDefinition, options?: { readonly replace?: boolean }): () => void {
    const id = def.id.trim();
    if (!id) throw new RangeError('CadCommandRegistry.register: command id must be non-empty.');
    if (this.commands.has(id) && !options?.replace) {
      throw new RangeError(`CadCommandRegistry.register: command "${id}" is already registered.`);
    }
    const frozen: CadCommandDefinition = Object.freeze({ ...def, id });
    this.commands.set(id, frozen);
    return () => {
      if (this.commands.get(id) === frozen) {
        this.commands.delete(id);
      }
    };
  }

  get(id: string): CadCommandDefinition | undefined {
    return this.commands.get(id);
  }

  has(id: string): boolean {
    return this.commands.has(id);
  }

  list(): readonly CadCommandMetadata[] {
    return [...this.commands.values()]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(({ id, category, description, sideEffects, inputSchema }) =>
        Object.freeze({ id, category, description, sideEffects, inputSchema }),
      );
  }

  listByCategory(category: CadCommandCategory): readonly CadCommandMetadata[] {
    return this.list().filter(c => c.category === category);
  }

  validateParams(commandId: string, params: unknown): CadCommandValidationResult {
    const cmd = this.commands.get(commandId);
    if (!cmd) {
      const suggestion = suggestClosestIdentifier(commandId, [...this.commands.keys()]);
      const message = suggestion
        ? `Unknown command "${commandId}". Did you mean "${suggestion}"?`
        : `Unknown command "${commandId}".`;
      const issue: CadCommandValidationIssue = {
        kind: 'unknown-param',
        key: '$command',
        message,
        ...(suggestion ? { suggestion } : {}),
      };
      return Object.freeze({
        ok: false,
        issues: Object.freeze([issue]),
        warnings: Object.freeze([message]),
      });
    }
    return validateCommandParams(commandId, cmd.inputSchema, params);
  }

  execute(
    ctx: CadCommandContext,
    commandId: string,
    rawParams: unknown = {},
  ): CadCommandExecutionResult {
    const cmd = this.commands.get(commandId);
    if (!cmd) {
      const suggestion = suggestClosestIdentifier(commandId, [...this.commands.keys()]);
      return {
        ok: false,
        commandId,
        doc: ctx.doc,
        refusal: {
          code: 'UNKNOWN_COMMAND',
          message: suggestion
            ? `Unknown command "${commandId}". Did you mean "${suggestion}"?`
            : `Unknown command "${commandId}".`,
          details: { commandId, ...(suggestion ? { suggestion } : {}) },
        },
        warnings: EMPTY_WARNINGS,
      };
    }

    const validation = validateCommandParams(commandId, cmd.inputSchema, rawParams);
    if (!validation.ok) {
      return {
        ok: false,
        commandId,
        doc: ctx.doc,
        refusal: {
          code: 'INVALID_PARAMS',
          message: validation.warnings.join(' '),
          details: { commandId, issues: validation.issues },
        },
        warnings: EMPTY_WARNINGS,
      };
    }

    const params = (rawParams ?? {}) as Readonly<Record<string, unknown>>;
    try {
      const result = cmd.execute(ctx, params);
      if (result.ok && result.artifact && ctx.onArtifact) {
        ctx.onArtifact(result.artifact);
      }
      return result;
    } catch (err) {
      return {
        ok: false,
        commandId,
        doc: ctx.doc,
        refusal: toRefusal(err, 'COMMAND_EXECUTION_FAILED'),
        warnings: EMPTY_WARNINGS,
      };
    }
  }

  toJsonSchemaCatalog(): readonly CadCommandMetadata[] {
    return this.list();
  }
}

// ---------------------------------------------------------------------------
// Internal Execution Helpers for Built-In Core Commands
// ---------------------------------------------------------------------------

const NAMED_PLANES = ['xy', 'top', 'xz', 'front', 'yz', 'side', 'right'] as const;
const REVERSED_PLANE_SUGGESTIONS: Readonly<Record<string, string>> = {
  yx: 'xy',
  zx: 'xz',
  zy: 'yz',
};

function parseFinitePlaneVec3(
  raw: unknown,
  field: 'origin' | 'normal' | 'xAxis',
): [number, number, number] | CadCommandRefusal {
  if (!Array.isArray(raw) || raw.length !== 3) {
    return {
      code: 'INVALID_PARAMS',
      message: `Invalid plane.${field}: expected a 3-element numeric vector [x, y, z].`,
      details: { param: `plane.${field}` },
    };
  }
  const [x, y, z] = raw;
  if (
    typeof x !== 'number' || !Number.isFinite(x)
    || typeof y !== 'number' || !Number.isFinite(y)
    || typeof z !== 'number' || !Number.isFinite(z)
  ) {
    return {
      code: 'INVALID_PARAMS',
      message: `Invalid plane.${field}: all coordinates must be finite numbers.`,
      details: { param: `plane.${field}` },
    };
  }
  return [x, y, z];
}

function resolvePlaneParam(
  raw: unknown,
  doc?: StudioDoc,
):
  | { readonly ok: true; readonly plane: DocPlane | undefined }
  | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (raw === undefined) return { ok: true, plane: undefined };
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (/^(?:world|root|assembly):/.test(normalized)) {
      if (isLocalOnlyPart(doc)) {
        return {
          ok: false,
          refusal: {
            code: 'PART_ISOLATED_EXTERNAL_REF',
            message: `[PART_ISOLATED_EXTERNAL_REF] Isolated part (local-only): direct reference to world base plane "${raw}" is forbidden. Use local datum planes (local:xy, local:yz, local:zx), an assembly mate, or an explicit publishedElements input instead.`,
            details: { param: 'plane', value: raw },
          },
        };
      }
      const suffix = normalized.slice(normalized.indexOf(':') + 1);
      if (suffix === 'xy' || suffix === 'top') return { ok: true, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], frame: 'world' } };
      if (suffix === 'xz' || suffix === 'zx' || suffix === 'front') return { ok: true, plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0], frame: 'world' } };
      if (suffix === 'yz' || suffix === 'side' || suffix === 'right') return { ok: true, plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0], frame: 'world' } };
    }
    switch (normalized) {
      case 'xy':
      case 'top':
      case 'local:xy':
        return { ok: true, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } };
      case 'xz':
      case 'front':
      case 'local:xz':
        return { ok: true, plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } };
      case 'local:zx':
        return { ok: true, plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] } };
      case 'yz':
      case 'side':
      case 'right':
      case 'local:yz':
        return { ok: true, plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } };
      default: {
        const suggestion =
          REVERSED_PLANE_SUGGESTIONS[normalized]
          ?? suggestClosestIdentifier(normalized, NAMED_PLANES);
        return {
          ok: false,
          refusal: {
            code: 'INVALID_PARAMS',
            message: suggestion
              ? `Invalid plane "${raw}". Did you mean "${suggestion}"? Valid named planes: ${NAMED_PLANES.join(', ')}.`
              : `Invalid plane "${raw}". Valid named planes: ${NAMED_PLANES.join(', ')}, or an explicit { origin, normal, xAxis } object.`,
            details: { param: 'plane', value: raw, ...(suggestion ? { suggestion } : {}) },
          },
        };
      }
    }
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const p = raw as { origin?: unknown; normal?: unknown; xAxis?: unknown; frame?: unknown };
    if (p.frame !== undefined && p.frame !== 'local' && p.frame !== 'world') {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_PARAMS',
          message: `Invalid plane.frame: expected "local" or "world", got ${JSON.stringify(p.frame)}.`,
          details: { param: 'plane.frame', value: p.frame },
        },
      };
    }
    if (p.frame === 'world' && isLocalOnlyPart(doc)) {
      return {
        ok: false,
        refusal: {
          code: 'PART_ISOLATED_EXTERNAL_REF',
          message: '[PART_ISOLATED_EXTERNAL_REF] Isolated part (local-only): direct reference to world coordinate frame is forbidden. Use local datum planes (local:xy, local:yz, local:zx), an assembly mate, or an explicit publishedElements input instead.',
          details: { param: 'plane.frame', value: 'world' },
        },
      };
    }
    const origin = parseFinitePlaneVec3(p.origin, 'origin');
    if (!Array.isArray(origin)) return { ok: false, refusal: origin };
    const normal = parseFinitePlaneVec3(p.normal, 'normal');
    if (!Array.isArray(normal)) return { ok: false, refusal: normal };
    const xAxis = parseFinitePlaneVec3(p.xAxis, 'xAxis');
    if (!Array.isArray(xAxis)) return { ok: false, refusal: xAxis };

    const nLen = Math.hypot(normal[0], normal[1], normal[2]);
    const xLen = Math.hypot(xAxis[0], xAxis[1], xAxis[2]);
    if (nLen <= 1e-12 || xLen <= 1e-12) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_PARAMS',
          message: 'Invalid plane: normal and xAxis must be non-zero vectors.',
          details: { param: 'plane' },
        },
      };
    }
    const cx = normal[1] * xAxis[2] - normal[2] * xAxis[1];
    const cy = normal[2] * xAxis[0] - normal[0] * xAxis[2];
    const cz = normal[0] * xAxis[1] - normal[1] * xAxis[0];
    if (Math.hypot(cx, cy, cz) <= 1e-9 * nLen * xLen) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_PARAMS',
          message: 'Invalid plane: normal and xAxis must not be collinear.',
          details: { param: 'plane' },
        },
      };
    }
    return { ok: true, plane: { origin, normal, xAxis, ...(p.frame !== undefined ? { frame: p.frame } : {}) } };
  }
  return {
    ok: false,
    refusal: {
      code: 'INVALID_PARAMS',
      message: `Invalid plane parameter: expected a named plane (${NAMED_PLANES.join(', ')}) or { origin, normal, xAxis }.`,
      details: { param: 'plane' },
    },
  };
}

type TerminationBoundaryParam =
  | { plane: 'xy' | 'xz' | 'yz' | DocPlane }
  | { planeRef: number }
  | { constructPoint: number | { node: number; point?: number } | [number, number, number] };

type HoleFarSeatParam =
  | 'same'
  | { type: 'counterbore'; diameter: number; depth: number }
  | { type: 'countersink'; diameter: number; angle?: number };

type HolePatternParam =
  | { count: number; step: [number, number] }
  | { count: number; about: [number, number] };

function parseTerminationBoundaryParam(
  raw: unknown,
  paramName: string,
  nodeCount: number,
): { readonly ok: true; readonly boundary: TerminationBoundaryParam } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}\` must be a boundary object ({ plane, planeRef, or constructPoint }).` },
    };
  }
  const obj = raw as Record<string, unknown>;
  if ('plane' in obj && obj.plane !== undefined) {
    if (typeof obj.plane === 'string') {
      const lower = obj.plane.trim().toLowerCase();
      if (lower === 'xy' || lower === 'xz' || lower === 'yz') {
        return { ok: true, boundary: { plane: lower } };
      }
    }
    const resolved = resolvePlaneParam(obj.plane);
    if (!resolved.ok || !resolved.plane) {
      return {
        ok: false,
        refusal: resolved.ok
          ? { code: 'INVALID_PARAMS', message: `\`${paramName}.plane\` must be "xy", "xz", "yz", or { origin, normal, xAxis }.` }
          : resolved.refusal,
      };
    }
    return { ok: true, boundary: { plane: resolved.plane } };
  }
  if ('planeRef' in obj && obj.planeRef !== undefined) {
    if (typeof obj.planeRef !== 'number' || !Number.isInteger(obj.planeRef) || obj.planeRef < 0 || obj.planeRef >= nodeCount) {
      return {
        ok: false,
        refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.planeRef\` must be a valid node index in [0, ${Math.max(0, nodeCount - 1)}].` },
      };
    }
    return { ok: true, boundary: { planeRef: obj.planeRef } };
  }
  if ('constructPoint' in obj && obj.constructPoint !== undefined) {
    const cp = obj.constructPoint;
    if (typeof cp === 'number') {
      if (!Number.isInteger(cp) || cp < 0 || cp >= nodeCount) {
        return {
          ok: false,
          refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.constructPoint\` node index out of range.` },
        };
      }
      return { ok: true, boundary: { constructPoint: cp } };
    }
    if (Array.isArray(cp)) {
      if (cp.length !== 3 || !cp.every(v => typeof v === 'number' && Number.isFinite(v))) {
        return {
          ok: false,
          refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.constructPoint\` must be a finite [x, y, z] triple.` },
        };
      }
      return { ok: true, boundary: { constructPoint: [cp[0], cp[1], cp[2]] } };
    }
    if (cp && typeof cp === 'object' && !Array.isArray(cp)) {
      const rec = cp as { node?: unknown; point?: unknown };
      if (typeof rec.node !== 'number' || !Number.isInteger(rec.node) || rec.node < 0 || rec.node >= nodeCount) {
        return {
          ok: false,
          refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.constructPoint.node\` must be a valid node index.` },
        };
      }
      if (rec.point !== undefined && (typeof rec.point !== 'number' || !Number.isInteger(rec.point) || rec.point < 0)) {
        return {
          ok: false,
          refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.constructPoint.point\` must be a non-negative integer.` },
        };
      }
      return {
        ok: true,
        boundary: {
          constructPoint: {
            node: rec.node,
            ...(rec.point !== undefined ? { point: rec.point as number } : {}),
          },
        },
      };
    }
  }
  return {
    ok: false,
    refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}\` must specify one of \`plane\`, \`planeRef\`, or \`constructPoint\`.` },
  };
}

function parseExtrudeToParam(
  raw: unknown,
  nodeCount: number,
):
  | { readonly ok: true; readonly to: 'next' | TerminationBoundaryParam | { target: BodyRef; faces?: string[] } }
  | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (raw === 'next') return { ok: true, to: 'next' };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if ('targetNode' in obj || 'target' in obj) {
      const rawNode = typeof obj.targetNode === 'number'
        ? obj.targetNode
        : (obj.target && typeof obj.target === 'object' && !Array.isArray(obj.target)
          ? (obj.target as { node?: unknown }).node
          : undefined);
      if (typeof rawNode !== 'number' || !Number.isInteger(rawNode) || rawNode < 0 || rawNode >= nodeCount) {
        return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`to.targetNode` must be a valid solid node index.' } };
      }
      let faces: string[] | undefined;
      if (obj.faces !== undefined) {
        if (!Array.isArray(obj.faces) || !obj.faces.every(f => typeof f === 'string' && f.trim().length > 0)) {
          return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`to.faces` must be an array of non-empty face names.' } };
        }
        faces = [...obj.faces];
      }
      return {
        ok: true,
        to: {
          target: { node: rawNode, side: 'solid' },
          ...(faces ? { faces } : {}),
        },
      };
    }
  }
  const parsed = parseTerminationBoundaryParam(raw, 'to', nodeCount);
  if (!parsed.ok) return parsed;
  return { ok: true, to: parsed.boundary };
}

function parseHoleCounterboreParam(
  raw: unknown,
  paramName: string,
): { readonly ok: true; readonly value: { diameter: number; depth: number } } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}\` must be { diameter, depth }.` } };
  }
  const obj = raw as { diameter?: unknown; depth?: unknown };
  if (
    typeof obj.diameter !== 'number' || !Number.isFinite(obj.diameter) || obj.diameter <= 0
    || typeof obj.depth !== 'number' || !Number.isFinite(obj.depth) || obj.depth <= 0
  ) {
    return {
      ok: false,
      refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}\` requires positive finite \`diameter\` and \`depth\`.` },
    };
  }
  return { ok: true, value: { diameter: obj.diameter, depth: obj.depth } };
}

function parseHoleFarSeatParam(
  raw: unknown,
): { readonly ok: true; readonly value: HoleFarSeatParam } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (raw === 'same') return { ok: true, value: 'same' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      refusal: { code: 'INVALID_PARAMS', message: '`far` must be "same", { type: "counterbore", diameter, depth }, or { type: "countersink", diameter, angle? }.' },
    };
  }
  const obj = raw as { type?: unknown; diameter?: unknown; depth?: unknown; angle?: unknown };
  if (obj.type === 'counterbore') {
    const cb = parseHoleCounterboreParam(obj, 'far');
    if (!cb.ok) return cb;
    return { ok: true, value: { type: 'counterbore', diameter: cb.value.diameter, depth: cb.value.depth } };
  }
  if (obj.type === 'countersink') {
    if (typeof obj.diameter !== 'number' || !Number.isFinite(obj.diameter) || obj.diameter <= 0) {
      return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`far.diameter` must be a positive finite number.' } };
    }
    if (obj.angle !== undefined && (typeof obj.angle !== 'number' || !Number.isFinite(obj.angle) || obj.angle <= 0 || obj.angle >= 180)) {
      return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`far.angle` must be a finite angle in (0, 180) degrees.' } };
    }
    return {
      ok: true,
      value: {
        type: 'countersink',
        diameter: obj.diameter,
        ...(obj.angle !== undefined ? { angle: obj.angle as number } : {}),
      },
    };
  }
  return {
    ok: false,
    refusal: { code: 'INVALID_PARAMS', message: '`far.type` must be "counterbore" or "countersink".' },
  };
}

function parseHolePatternParam(
  raw: unknown,
): { readonly ok: true; readonly value: HolePatternParam } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`pattern` must be { count, step } or { count, about }.' } };
  }
  const obj = raw as { count?: unknown; step?: unknown; about?: unknown };
  if (typeof obj.count !== 'number' || !Number.isInteger(obj.count) || obj.count < 1) {
    return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`pattern.count` must be an integer >= 1.' } };
  }
  if (Array.isArray(obj.step) && obj.step.length === 2 && obj.step.every(v => typeof v === 'number' && Number.isFinite(v))) {
    return { ok: true, value: { count: obj.count, step: [obj.step[0], obj.step[1]] } };
  }
  if (Array.isArray(obj.about) && obj.about.length === 2 && obj.about.every(v => typeof v === 'number' && Number.isFinite(v))) {
    return { ok: true, value: { count: obj.count, about: [obj.about[0], obj.about[1]] } };
  }
  return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`pattern` requires finite 2D `step` or `about` vector.' } };
}

function lastSolidBodyRef(doc: StudioDoc, targetNode?: unknown): BodyRef | null {
  if (typeof targetNode === 'number' && Number.isInteger(targetNode) && targetNode >= 0 && targetNode < doc.nodes.length) {
    return { node: targetNode, side: 'solid' };
  }
  const ev = evaluateDoc(doc, 0, 8, false);
  if (!ev.ok || ev.bodies.length === 0) return null;
  const solid = [...ev.bodies].reverse().find(b => b.ref?.side === 'solid') ?? ev.bodies[ev.bodies.length - 1];
  return solid?.ref ?? null;
}

function finalizeDocMutation(
  commandId: string,
  prevDoc: StudioDoc,
  nextDoc: StudioDoc,
  receipt?: Readonly<Record<string, unknown>>,
  warnings: readonly string[] = EMPTY_WARNINGS,
): CadCommandExecutionResult {
  const [frameFinding] = validateDocumentFrameIsolation(nextDoc);
  if (frameFinding) {
    return {
      ok: false,
      commandId,
      doc: prevDoc,
      refusal: {
        code: frameFinding.code,
        message: frameFinding.message,
        details: {
          commandId,
          ...(frameFinding.partId ? { partId: frameFinding.partId } : {}),
          ...(frameFinding.featureId ? { featureId: frameFinding.featureId } : {}),
          ...(frameFinding.reference ? { reference: frameFinding.reference } : {}),
        },
      },
      warnings: EMPTY_WARNINGS,
    };
  }
  const ev = evaluateDoc(nextDoc, 0, 8, false);
  if (!ev.ok) {
    return {
      ok: false,
      commandId,
      doc: prevDoc,
      refusal: toRefusal(ev.error, 'EVAL_FAILED'),
      warnings: EMPTY_WARNINGS,
    };
  }
  const addedNodeIndices: number[] = [];
  const addedFeatureIds: string[] = [];
  for (let i = prevDoc.nodes.length; i < nextDoc.nodes.length; i++) {
    addedNodeIndices.push(i);
    addedFeatureIds.push(featureId(nextDoc.nodes, i));
  }
  return {
    ok: true,
    commandId,
    doc: nextDoc,
    historyDelta: nextDoc.nodes.length - prevDoc.nodes.length,
    addedNodeIndices,
    addedFeatureIds,
    bodyCount: ev.bodies.length,
    volumeMm3: totalSolidVolume(ev.bodies),
    revisionBefore: revisionOf(prevDoc),
    revisionAfter: revisionOf(nextDoc),
    ...(receipt ? { receipt } : {}),
    warnings,
  };
}

function resolveSketchIndex(doc: StudioDoc, raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    if (raw >= 0 && raw < doc.nodes.length && doc.nodes[raw].kind === 'sketch') return raw;
    return null;
  }
  // Default to most recently added sketch
  for (let i = doc.nodes.length - 1; i >= 0; i--) {
    if (doc.nodes[i].kind === 'sketch') return i;
  }
  return null;
}

function applyBooleanOperation(
  prevDoc: StudioDoc,
  docWithTool: StudioDoc,
  toolIndex: number,
  operation: unknown,
  targetNode: unknown,
): StudioDoc | CadCommandRefusal {
  if (!operation || operation === 'new') return docWithTool;
  const parentRef = lastSolidBodyRef(prevDoc, targetNode);
  if (!parentRef) {
    return {
      code: 'NO_BODY',
      message: `Operation "${String(operation)}" requires an existing solid target body.`,
    };
  }
  const toolRef: BodyRef = { node: toolIndex, side: 'solid' };
  if (operation === 'union') {
    return withNode(docWithTool, { kind: 'union', left: parentRef, right: toolRef });
  }
  if (operation === 'difference') {
    return withNode(docWithTool, { kind: 'difference', parent: parentRef, tool: toolRef });
  }
  if (operation === 'intersect') {
    const intersectIndex = docWithTool.nodes.length;
    const nextDoc = withNode(docWithTool, { kind: 'intersect', left: parentRef, right: toolRef });
    const evaluated = evaluateDoc(nextDoc, 0, 8, false);
    if (evaluated.ok) {
      const hit = evaluated.bodies.find(body => refOf(body).node === intersectIndex);
      if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
        return {
          code: 'VALUE',
          message: 'The new geometry has no 3D overlap with the target body: Intersect would delete the body. Move the profile into overlap or choose another operation.',
        };
      }
    }
    return nextDoc;
  }
  return docWithTool;
}

function fnv1aHex(bytes: Uint8Array): string {
  // Deterministic non-cryptographic digest fallback (browser/edge-safe, zero node:crypto import).
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[i] ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

// ---------------------------------------------------------------------------
// Register Default Built-In Command Set
// ---------------------------------------------------------------------------

/** Registers the full core CAD command set into a `CadCommandRegistry` instance. */
export function registerBuiltInCadCommands(registry: CadCommandRegistry): void {
  // 1. doc.new
  registry.register({
    id: 'doc.new',
    category: 'document',
    description: 'Create or reset an empty parametric CAD document.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        units: { type: 'string', enum: ['mm'], description: 'Length units (default "mm").' },
        parameters: { type: 'object', description: 'Optional initial named numeric parameter map.' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const next = emptyDoc();
      if (params.parameters && typeof params.parameters === 'object' && !Array.isArray(params.parameters)) {
        for (const [k, v] of Object.entries(params.parameters as Record<string, unknown>)) {
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            return {
              ok: false,
              commandId: 'doc.new',
              doc: ctx.doc,
              refusal: { code: 'VALUE', message: `Parameter "${k}" must be a finite number.` },
              warnings: EMPTY_WARNINGS,
            };
          }
          next.parameters[k] = v;
        }
      }
      return {
        ok: true,
        commandId: 'doc.new',
        doc: next,
        historyDelta: next.nodes.length - ctx.doc.nodes.length,
        addedNodeIndices: EMPTY_INDICES,
        addedFeatureIds: EMPTY_IDS,
        bodyCount: 0,
        volumeMm3: null,
        revisionBefore: revisionOf(ctx.doc),
        revisionAfter: revisionOf(next),
        warnings: EMPTY_WARNINGS,
      };
    },
  });

  // 2. doc.set_parameter
  registry.register({
    id: 'doc.set_parameter',
    category: 'document',
    description: 'Create or update a named numeric parameter, or evaluate an inline parameter definition (`name = expr`).',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Parameter identifier (required unless `input` is provided).' },
        value: { type: 'number', description: 'Finite numeric parameter value (required unless `input` is provided).' },
        input: { type: 'string', minLength: 1, description: 'Optional inline assignment expression (e.g. "wall = 2.5 mm" or "inner_w = width - wall * 2").' },
        ownedParameterName: { type: 'string', description: 'Optional owned parameter name to rename in place when using `input` (e.g. "d7").' },
        allowExistingUserParam: { type: 'boolean', description: 'Whether `input` may overwrite an existing unrelated user parameter (default false).' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      if (typeof params.input === 'string' && params.input.trim().length > 0) {
        const parsed = parseInlineParamDefinition(params.input, {
          doc: ctx.doc,
          unitKind: 'auto',
          ownedParameterName: typeof params.ownedParameterName === 'string' ? params.ownedParameterName : null,
          allowExistingUserParam: params.allowExistingUserParam === true,
        });
        if (parsed.kind === 'error') {
          return {
            ok: false,
            commandId: 'doc.set_parameter',
            doc: ctx.doc,
            refusal: { code: parsed.code, message: parsed.error },
            warnings: EMPTY_WARNINGS,
          };
        }
        if (parsed.kind !== 'assign') {
          return {
            ok: false,
            commandId: 'doc.set_parameter',
            doc: ctx.doc,
            refusal: {
              code: 'SYNTAX',
              message: `doc.set_parameter input must be an inline assignment of the form "<name> = <expression>" (got ${JSON.stringify(params.input)}).`,
            },
            warnings: EMPTY_WARNINGS,
          };
        }
        const prevValue = ctx.doc.parameters[parsed.renameFrom ?? parsed.name] ?? null;
        const nextDoc = applyInlineParamDefinition(ctx.doc, parsed);
        return finalizeDocMutation('doc.set_parameter', ctx.doc, nextDoc, {
          name: parsed.name,
          action: parsed.action,
          ...(parsed.renameFrom ? { renamedFrom: parsed.renameFrom } : {}),
          previousValue: prevValue,
          value: nextDoc.parameters[parsed.name],
          expr: parsed.expr,
          inferredUnit: parsed.inferredUnit,
        });
      }
      if (typeof params.name !== 'string' || !params.name.trim() || typeof params.value !== 'number' || !Number.isFinite(params.value)) {
        return {
          ok: false,
          commandId: 'doc.set_parameter',
          doc: ctx.doc,
          refusal: {
            code: 'INVALID_PARAMS',
            message: 'doc.set_parameter requires either `{ name, value }` or `{ input: "<name> = <expr>" }`.',
          },
          warnings: EMPTY_WARNINGS,
        };
      }
      const name = params.name.trim();
      const value = params.value;
      const nextDoc: StudioDoc = {
        ...ctx.doc,
        parameters: { ...ctx.doc.parameters, [name]: value },
      };
      return finalizeDocMutation('doc.set_parameter', ctx.doc, nextDoc, {
        name,
        previousValue: ctx.doc.parameters[name] ?? null,
        value,
      });
    },
  });

  // 2b. doc.apply_design_form
  registry.register({
    id: 'doc.apply_design_form',
    category: 'document',
    description: 'Validate and batch-apply values to an embedded declarative JSON design form (parameters, configurations, or plugin feature fields).',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        formId: { type: 'string', minLength: 1, description: 'Embedded design form ID in `doc.designForms`.' },
        values: { type: 'object', description: 'Field values map keyed by design form field ID.' },
        feature: { type: ['integer', 'string'], description: 'Optional target feature index or stable ID for plugin-feature forms.' },
        validateTopology: { type: 'boolean', description: 'Validate TopoKey selection fields against evaluated topology (default true).' },
      },
      required: ['formId', 'values'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const formId = (params.formId as string).trim();
      const values = params.values as Readonly<Record<string, unknown>>;
      const feature = typeof params.feature === 'number' || typeof params.feature === 'string'
        ? params.feature
        : undefined;
      const applied = applyDesignForm(ctx.doc, formId, values, {
        ...(feature !== undefined ? { feature } : {}),
        ...(typeof params.validateTopology === 'boolean' ? { validateTopology: params.validateTopology } : {}),
      });
      if (!applied.ok) {
        return {
          ok: false,
          commandId: 'doc.apply_design_form',
          doc: ctx.doc,
          refusal: {
            code: applied.code,
            message: applied.message,
            details: { formId, issues: applied.issues },
          },
          warnings: EMPTY_WARNINGS,
        };
      }
      return finalizeDocMutation('doc.apply_design_form', ctx.doc, applied.doc, {
        formId: applied.formId,
        appliedFields: applied.appliedFields,
        changedParameters: applied.changedParameters,
        ...(applied.activeConfigurationId ? { activeConfigurationId: applied.activeConfigurationId } : {}),
        ...(applied.updatedFeatureId ? { updatedFeatureId: applied.updatedFeatureId } : {}),
      });
    },
  });

  // 3. sketch.rectangle
  registry.register({
    id: 'sketch.rectangle',
    category: 'sketch',
    description: 'Create a 2D rectangular sketch profile on XY/XZ/YZ or an explicit plane.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        min: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Lower-left corner [u, v] in mm.' },
        max: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Upper-right corner [u, v] in mm.' },
        plane: { type: ['string', 'object'], description: 'Named plane ("xy"|"xz"|"yz"|"top"|"front"|"side") or {origin, normal, xAxis}.' },
      },
      required: ['min', 'max'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const min = params.min as [number, number];
      const max = params.max as [number, number];
      if (!(max[0] > min[0] && max[1] > min[1])) {
        return {
          ok: false,
          commandId: 'sketch.rectangle',
          doc: ctx.doc,
          refusal: { code: 'VALUE', message: 'sketch.rectangle requires max[0] > min[0] and max[1] > min[1].' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const planeRes = resolvePlaneParam(params.plane, ctx.doc);
      if (!planeRes.ok) {
        return {
          ok: false,
          commandId: 'sketch.rectangle',
          doc: ctx.doc,
          refusal: planeRes.refusal,
          warnings: EMPTY_WARNINGS,
        };
      }
      const plane = planeRes.plane;
      const node: SketchNode = {
        kind: 'sketch',
        profile: 'rectangle',
        min: [min[0], min[1]],
        max: [max[0], max[1]],
        ...(plane ? { plane } : {}),
      };
      const nextDoc = withNode(ctx.doc, node);
      return finalizeDocMutation('sketch.rectangle', ctx.doc, nextDoc);
    },
  });

  // 4. sketch.circle
  registry.register({
    id: 'sketch.circle',
    category: 'sketch',
    description: 'Create a 2D circular sketch profile on XY/XZ/YZ or an explicit plane.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        center: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Center [u, v] in mm.' },
        radius: { type: 'number', exclusiveMinimum: 0, description: 'Circle radius in mm.' },
        plane: { type: ['string', 'object'], description: 'Named plane or explicit {origin, normal, xAxis}.' },
      },
      required: ['center', 'radius'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const center = params.center as [number, number];
      const radius = params.radius as number;
      const planeRes = resolvePlaneParam(params.plane, ctx.doc);
      if (!planeRes.ok) {
        return {
          ok: false,
          commandId: 'sketch.circle',
          doc: ctx.doc,
          refusal: planeRes.refusal,
          warnings: EMPTY_WARNINGS,
        };
      }
      const plane = planeRes.plane;
      const node: SketchNode = {
        kind: 'sketch',
        profile: 'circle',
        center: [center[0], center[1]],
        radius,
        ...(plane ? { plane } : {}),
      };
      const nextDoc = withNode(ctx.doc, node);
      return finalizeDocMutation('sketch.circle', ctx.doc, nextDoc);
    },
  });

  // 5. sketch.polygon
  registry.register({
    id: 'sketch.polygon',
    category: 'sketch',
    description: 'Create a closed 2D polygonal sketch profile.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        points: { type: 'array', minItems: 3, items: { type: 'array' }, description: 'Ordered 2D vertices [[u, v], ...].' },
        plane: { type: ['string', 'object'], description: 'Named plane or explicit {origin, normal, xAxis}.' },
      },
      required: ['points'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const rawPoints = params.points as Array<[number, number]>;
      const points: [number, number][] = [];
      for (const pt of rawPoints) {
        if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
          return {
            ok: false,
            commandId: 'sketch.polygon',
            doc: ctx.doc,
            refusal: { code: 'VALUE', message: 'sketch.polygon points must be finite [u, v] pairs.' },
            warnings: EMPTY_WARNINGS,
          };
        }
        points.push([pt[0], pt[1]]);
      }
      const planeRes = resolvePlaneParam(params.plane, ctx.doc);
      if (!planeRes.ok) {
        return {
          ok: false,
          commandId: 'sketch.polygon',
          doc: ctx.doc,
          refusal: planeRes.refusal,
          warnings: EMPTY_WARNINGS,
        };
      }
      const plane = planeRes.plane;
      const node: SketchNode = {
        kind: 'sketch',
        profile: 'polygon',
        points,
        ...(plane ? { plane } : {}),
      };
      const nextDoc = withNode(ctx.doc, node);
      return finalizeDocMutation('sketch.polygon', ctx.doc, nextDoc);
    },
  });

  // 6. extrude
  registry.register({
    id: 'extrude',
    category: 'solid',
    description: 'Extrude a closed 2D sketch into a solid body with optional termination boundaries and boolean operation.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        sketch: { type: 'integer', minimum: 0, description: 'Sketch node index (defaults to latest sketch).' },
        height: { type: 'number', exclusiveMinimum: 0, description: 'Extrusion distance in mm (required unless `to` is provided).' },
        from: { type: 'number', description: 'Optional start offset distance along sketch normal in mm.' },
        fromObject: { type: 'object', description: 'Optional start termination boundary ({ plane, planeRef, or constructPoint }).' },
        to: { type: ['string', 'object'], description: 'Optional end termination ("next", { plane }, { planeRef }, { constructPoint }, or { targetNode, faces? }).' },
        direction: { type: 'integer', enum: [1, -1], description: 'Explicit extrusion direction sign along sketch normal (1 or -1).' },
        op: { type: 'string', enum: ['new', 'join', 'cut', 'intersect'], description: 'Native extrude boolean mode ("new", "join", "cut", or "intersect").' },
        operation: { type: 'string', enum: ['new', 'union', 'difference', 'intersect'], description: 'Boolean operation with target body (default "new").' },
        targetNode: { type: 'integer', minimum: 0, description: 'Optional target solid node index for boolean or termination operations.' },
        symmetric: { type: 'boolean', description: 'Extrude symmetrically on both sides of the sketch plane.' },
        flip: { type: 'boolean', description: 'Flip extrusion direction along -normal.' },
        draft: { type: 'number', description: 'Optional draft angle in degrees.' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const sketchIndex = resolveSketchIndex(ctx.doc, params.sketch);
      if (sketchIndex === null) {
        return {
          ok: false,
          commandId: 'extrude',
          doc: ctx.doc,
          refusal: { code: 'NO_SKETCH', message: 'extrude requires a valid sketch node index.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      if (params.height === undefined && params.to === undefined) {
        return {
          ok: false,
          commandId: 'extrude',
          doc: ctx.doc,
          refusal: { code: 'INVALID_PARAMS', message: 'extrude requires either `height` or `to` termination.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      if (params.op !== undefined && params.operation !== undefined) {
        return {
          ok: false,
          commandId: 'extrude',
          doc: ctx.doc,
          refusal: { code: 'INVALID_PARAMS', message: 'extrude accepts either `op` or `operation`, not both.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      let fromObject: TerminationBoundaryParam | undefined;
      if (params.fromObject !== undefined) {
        const parsedFrom = parseTerminationBoundaryParam(params.fromObject, 'fromObject', ctx.doc.nodes.length);
        if (!parsedFrom.ok) {
          return { ok: false, commandId: 'extrude', doc: ctx.doc, refusal: parsedFrom.refusal, warnings: EMPTY_WARNINGS };
        }
        fromObject = parsedFrom.boundary;
      }
      let to: 'next' | TerminationBoundaryParam | { target: BodyRef; faces?: string[] } | undefined;
      if (params.to !== undefined) {
        const parsedTo = parseExtrudeToParam(params.to, ctx.doc.nodes.length);
        if (!parsedTo.ok) {
          return { ok: false, commandId: 'extrude', doc: ctx.doc, refusal: parsedTo.refusal, warnings: EMPTY_WARNINGS };
        }
        to = parsedTo.to;
      }
      const nativeOp = params.op as 'new' | 'join' | 'cut' | 'intersect' | undefined;
      let nativeTarget: BodyRef | undefined;
      if (nativeOp !== undefined || (to !== undefined && params.operation === undefined && params.targetNode !== undefined)) {
        if (params.targetNode !== undefined) {
          const ref = lastSolidBodyRef(ctx.doc, params.targetNode);
          if (!ref) {
            return {
              ok: false,
              commandId: 'extrude',
              doc: ctx.doc,
              refusal: { code: 'NO_BODY', message: 'extrude `targetNode` must reference an existing solid body.' },
              warnings: EMPTY_WARNINGS,
            };
          }
          nativeTarget = ref;
        } else if (nativeOp && nativeOp !== 'new') {
          const ref = lastSolidBodyRef(ctx.doc);
          if (!ref) {
            return {
              ok: false,
              commandId: 'extrude',
              doc: ctx.doc,
              refusal: { code: 'NO_BODY', message: `extrude op "${nativeOp}" requires an existing solid target body.` },
              warnings: EMPTY_WARNINGS,
            };
          }
          nativeTarget = ref;
        }
      }
      const toolIndex = ctx.doc.nodes.length;
      const extNode = {
        kind: 'extrude',
        sketch: sketchIndex,
        ...(typeof params.height === 'number' ? { height: params.height } : {}),
        ...(typeof params.from === 'number' ? { from: params.from } : {}),
        ...(fromObject !== undefined ? { fromObject } : {}),
        ...(to !== undefined ? { to } : {}),
        ...(params.direction === 1 || params.direction === -1 ? { direction: params.direction } : {}),
        ...(nativeOp !== undefined ? { op: nativeOp } : {}),
        ...(nativeTarget !== undefined ? { target: nativeTarget } : {}),
        ...(params.symmetric === true ? { symmetric: true } : {}),
        ...(params.flip === true ? { flip: true } : {}),
        ...(typeof params.draft === 'number' ? { draft: params.draft } : {}),
      } as Extract<ModelNode, { kind: 'extrude' }>;
      const withExt = withNode(ctx.doc, extNode);
      if (nativeOp === 'intersect') {
        const evaluated = evaluateDoc(withExt, 0, 8, false);
        if (evaluated.ok) {
          const hit = evaluated.bodies.find(body => refOf(body).node === toolIndex);
          if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
            return {
              ok: false,
              commandId: 'extrude',
              doc: ctx.doc,
              refusal: {
                code: 'VALUE',
                message: 'The extruded profile has no 3D overlap with the target body: Intersect would delete the body. Move the profile into overlap or choose another operation.',
                details: { commandId: 'extrude', op: 'intersect', emptyResult: true },
              },
              warnings: EMPTY_WARNINGS,
            };
          }
        }
      }
      const combined = nativeOp !== undefined
        ? withExt
        : applyBooleanOperation(ctx.doc, withExt, toolIndex, params.operation, params.targetNode);
      if ('code' in combined) {
        return { ok: false, commandId: 'extrude', doc: ctx.doc, refusal: combined, warnings: EMPTY_WARNINGS };
      }
      return finalizeDocMutation('extrude', ctx.doc, combined);
    },
  });

  // 7. revolve
  registry.register({
    id: 'revolve',
    category: 'solid',
    description: 'Revolve a closed 2D sketch around an axis in sketch space with optional termination boundaries.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        sketch: { type: 'integer', minimum: 0, description: 'Sketch node index (defaults to latest sketch).' },
        axis: { type: 'string', enum: ['x', 'y'], description: 'Sketch axis ("x" | "y", default "y").' },
        angle: { type: 'number', exclusiveMinimum: 0, maximum: 360, description: 'Revolve sweep angle in degrees (defaults to 360 when `to` is omitted).' },
        angle2: { type: 'number', exclusiveMinimum: 0, maximum: 360, description: 'Optional second-side sweep angle in degrees when direction is "two-sided".' },
        direction: { type: ['string', 'integer'], enum: ['one-side', 'symmetric', 'two-sided', 1, -1], description: 'Optional sweep direction mode or sign (1 | -1).' },
        origin: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Optional 2D axis origin [u, v] in mm.' },
        fromObject: { type: 'object', description: 'Optional start termination boundary ({ plane, planeRef, or constructPoint }).' },
        to: { type: 'object', description: 'Optional end termination boundary ({ plane, planeRef, or constructPoint }).' },
        operation: { type: 'string', enum: ['new', 'union', 'difference', 'intersect'], description: 'Boolean operation with target body (default "new").' },
        targetNode: { type: 'integer', minimum: 0, description: 'Optional target solid node index.' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const sketchIndex = resolveSketchIndex(ctx.doc, params.sketch);
      if (sketchIndex === null) {
        return {
          ok: false,
          commandId: 'revolve',
          doc: ctx.doc,
          refusal: { code: 'NO_SKETCH', message: 'revolve requires a valid sketch node index.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      let fromObject: TerminationBoundaryParam | undefined;
      if (params.fromObject !== undefined) {
        const parsedFrom = parseTerminationBoundaryParam(params.fromObject, 'fromObject', ctx.doc.nodes.length);
        if (!parsedFrom.ok) {
          return { ok: false, commandId: 'revolve', doc: ctx.doc, refusal: parsedFrom.refusal, warnings: EMPTY_WARNINGS };
        }
        fromObject = parsedFrom.boundary;
      }
      let to: TerminationBoundaryParam | undefined;
      if (params.to !== undefined) {
        const parsedTo = parseTerminationBoundaryParam(params.to, 'to', ctx.doc.nodes.length);
        if (!parsedTo.ok) {
          return { ok: false, commandId: 'revolve', doc: ctx.doc, refusal: parsedTo.refusal, warnings: EMPTY_WARNINGS };
        }
        to = parsedTo.boundary;
      }
      const toolIndex = ctx.doc.nodes.length;
      const angle = typeof params.angle === 'number' ? params.angle : (to !== undefined ? undefined : 360);
      const revNode: Extract<ModelNode, { kind: 'revolve' }> = {
        kind: 'revolve',
        sketch: sketchIndex,
        axis: (params.axis === 'x' ? 'x' : 'y'),
        ...(angle !== undefined ? { angle } : {}),
        ...(typeof params.angle2 === 'number' ? { angle2: params.angle2 } : {}),
        ...(params.direction !== undefined ? { direction: params.direction as 'one-side' | 'symmetric' | 'two-sided' | 1 | -1 } : {}),
        ...(Array.isArray(params.origin)
          ? { origin: [Number(params.origin[0]), Number(params.origin[1])] as [number, number] }
          : {}),
        ...(fromObject !== undefined ? { fromObject } : {}),
        ...(to !== undefined ? { to } : {}),
      };
      const withRev = withNode(ctx.doc, revNode);
      const combined = applyBooleanOperation(ctx.doc, withRev, toolIndex, params.operation, params.targetNode);
      if ('code' in combined) {
        return { ok: false, commandId: 'revolve', doc: ctx.doc, refusal: combined, warnings: EMPTY_WARNINGS };
      }
      return finalizeDocMutation('revolve', ctx.doc, combined);
    },
  });

  // 7b. rail_revolve
  registry.register({
    id: 'rail_revolve',
    category: 'solid',
    description: 'Revolve a side profile sketch around an axis while modulating radial distance along a base rail sketch (ellipse, polygon, or freeform curve).',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        profile: { type: 'integer', minimum: 0, description: 'Side profile sketch node index.' },
        rail: { type: 'integer', minimum: 0, description: 'Base rail trajectory sketch node index.' },
        axis: {
          type: 'object',
          description: 'Optional axis `{ origin: [u, v] | [x, y, z], direction: "x" | "y" | [dx, dy] | [dx, dy, dz] }` (defaults to profile sketch Y axis).',
        },
        scaleMode: { type: 'string', enum: ['radial-proportional', 'rigid-offset'], description: 'Radial modulation mode (default "radial-proportional").' },
        referenceRadius: { type: 'number', exclusiveMinimum: 0, description: 'Optional baseline reference radius R0 in mm.' },
        capEnds: { type: 'boolean', description: 'Cap open ends when creating a closed solid (default true).' },
        solid: { type: 'boolean', description: 'Return a closed solid when true (default), or an open surface body when false.' },
        operation: { type: 'string', enum: ['new', 'union', 'difference', 'intersect'], description: 'Boolean operation with target body (default "new").' },
        targetNode: { type: 'integer', minimum: 0, description: 'Optional target solid node index.' },
      },
      required: ['profile', 'rail'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const profileIdx = typeof params.profile === 'number' && Number.isInteger(params.profile) ? params.profile : -1;
      const railIdx = typeof params.rail === 'number' && Number.isInteger(params.rail) ? params.rail : -1;
      const profileNode = ctx.doc.nodes[profileIdx];
      const railNode = ctx.doc.nodes[railIdx];
      if (!profileNode || profileNode.kind !== 'sketch') {
        return {
          ok: false,
          commandId: 'rail_revolve',
          doc: ctx.doc,
          refusal: { code: 'NO_SKETCH', message: 'rail_revolve requires a valid profile sketch node index.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      if (!railNode || railNode.kind !== 'sketch') {
        return {
          ok: false,
          commandId: 'rail_revolve',
          doc: ctx.doc,
          refusal: { code: 'NO_SKETCH', message: 'rail_revolve requires a valid rail sketch node index.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const toolIndex = ctx.doc.nodes.length;
      const rawAxis = params.axis as { origin?: unknown; direction?: unknown } | undefined;
      let parsedAxis: Extract<ModelNode, { kind: 'rail-revolve' }>['axis'];
      if (rawAxis !== undefined) {
        if (!rawAxis || typeof rawAxis !== 'object' || Array.isArray(rawAxis)) {
          return {
            ok: false,
            commandId: 'rail_revolve',
            doc: ctx.doc,
            refusal: { code: 'VALUE', message: 'rail_revolve axis must be an object with 2D or 3D origin and direction.' },
            warnings: EMPTY_WARNINGS,
          };
        }
        const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
        if (Array.isArray(rawAxis.origin) && rawAxis.origin.length === 3 && Array.isArray(rawAxis.direction) && rawAxis.direction.length === 3) {
          if (!rawAxis.origin.every(isFiniteNum)) {
            return {
              ok: false,
              commandId: 'rail_revolve',
              doc: ctx.doc,
              refusal: { code: 'VALUE', message: 'rail_revolve 3D axis.origin must be a finite [x, y, z] numeric tuple.' },
              warnings: EMPTY_WARNINGS,
            };
          }
          if (!rawAxis.direction.every(isFiniteNum)) {
            return {
              ok: false,
              commandId: 'rail_revolve',
              doc: ctx.doc,
              refusal: { code: 'VALUE', message: 'rail_revolve 3D axis.direction must be a finite [dx, dy, dz] numeric tuple.' },
              warnings: EMPTY_WARNINGS,
            };
          }
          const [dx, dy, dz] = rawAxis.direction as [number, number, number];
          if (Math.hypot(dx, dy, dz) <= 1e-12) {
            return {
              ok: false,
              commandId: 'rail_revolve',
              doc: ctx.doc,
              refusal: { code: 'VALUE', message: 'rail_revolve 3D axis.direction must be a non-zero finite vector.' },
              warnings: EMPTY_WARNINGS,
            };
          }
          const [ox, oy, oz] = rawAxis.origin as [number, number, number];
          parsedAxis = {
            origin: [ox, oy, oz],
            direction: [dx, dy, dz],
          };
        } else if (Array.isArray(rawAxis.origin) && rawAxis.origin.length === 2) {
          if (!rawAxis.origin.every(isFiniteNum)) {
            return {
              ok: false,
              commandId: 'rail_revolve',
              doc: ctx.doc,
              refusal: { code: 'VALUE', message: 'rail_revolve 2D axis.origin must be a finite [u, v] numeric tuple.' },
              warnings: EMPTY_WARNINGS,
            };
          }
          let dir: 'x' | 'y' | [number, number];
          if (rawAxis.direction === 'x' || rawAxis.direction === 'y') {
            dir = rawAxis.direction;
          } else if (rawAxis.direction === undefined) {
            dir = 'y';
          } else if (
            Array.isArray(rawAxis.direction)
            && rawAxis.direction.length === 2
            && rawAxis.direction.every(isFiniteNum)
            && Math.hypot(rawAxis.direction[0], rawAxis.direction[1]) > 1e-12
          ) {
            dir = [rawAxis.direction[0], rawAxis.direction[1]];
          } else {
            return {
              ok: false,
              commandId: 'rail_revolve',
              doc: ctx.doc,
              refusal: { code: 'VALUE', message: 'rail_revolve axis.direction must be "x", "y", or a non-zero finite [dx, dy].' },
              warnings: EMPTY_WARNINGS,
            };
          }
          const [ou, ov] = rawAxis.origin as [number, number];
          parsedAxis = {
            origin: [ou, ov],
            direction: dir,
          };
        } else {
          return {
            ok: false,
            commandId: 'rail_revolve',
            doc: ctx.doc,
            refusal: { code: 'VALUE', message: 'rail_revolve axis must have 2D { origin: [u, v], direction } or 3D { origin: [x, y, z], direction: [dx, dy, dz] }.' },
            warnings: EMPTY_WARNINGS,
          };
        }
      }
      const rrNode: Extract<ModelNode, { kind: 'rail-revolve' }> = {
        kind: 'rail-revolve',
        version: 1,
        profile: profileIdx,
        rail: railIdx,
        ...(parsedAxis ? { axis: parsedAxis } : {}),
        ...(params.scaleMode === 'rigid-offset' ? { scaleMode: 'rigid-offset' as const } : {}),
        ...(typeof params.referenceRadius === 'number' && Number.isFinite(params.referenceRadius)
          ? { referenceRadius: params.referenceRadius }
          : {}),
        ...(params.capEnds === false ? { capEnds: false } : {}),
        ...(params.solid === false ? { solid: false } : {}),
      };
      const withRR = withNode(ctx.doc, rrNode);
      const combined = applyBooleanOperation(ctx.doc, withRR, toolIndex, params.operation, params.targetNode);
      if ('code' in combined) {
        return { ok: false, commandId: 'rail_revolve', doc: ctx.doc, refusal: combined, warnings: EMPTY_WARNINGS };
      }
      return finalizeDocMutation('rail_revolve', ctx.doc, combined);
    },
  });

  // 8. sweep
  registry.register({
    id: 'sweep',
    category: 'solid',
    description: 'Sweep a closed 2D profile sketch along a NURBS curve path (`sweep-curve`).',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        sketch: { type: 'integer', minimum: 0, description: 'Profile sketch node index.' },
        path: { type: 'object', description: 'NURBS path `{ degree, knots, controlPoints, weights }`.' },
        name: { type: 'string', description: 'Optional path label.' },
        mode: { type: 'string', enum: ['exact', 'exact-straight'], description: 'Exact sweep mode.' },
      },
      required: ['sketch', 'path'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const sketchIndex = resolveSketchIndex(ctx.doc, params.sketch);
      if (sketchIndex === null) {
        return {
          ok: false,
          commandId: 'sweep',
          doc: ctx.doc,
          refusal: { code: 'NO_SKETCH', message: 'sweep requires a valid profile sketch node index.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const nextDoc = withNode(ctx.doc, {
        kind: 'sweep-curve',
        sketch: sketchIndex,
        name: typeof params.name === 'string' && params.name.trim() ? params.name.trim() : 'sweep-path',
        path: params.path as SweepCurvePath,
        ...(params.mode === 'exact' || params.mode === 'exact-straight' ? { mode: params.mode } : {}),
      });
      return finalizeDocMutation('sweep', ctx.doc, nextDoc);
    },
  });

  // 9. carve
  registry.register({
    id: 'carve',
    category: 'carve',
    description: 'Carve 2–3 directional silhouette sketches into one watertight B-Rep solid.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        viewSketches: { type: 'array', items: { type: 'integer' }, minItems: 2, description: 'Existing 2–3 sketch node indices.' },
        views: { type: 'array', items: { type: 'object' }, minItems: 2, description: 'Inline 2–3 silhouette view specifications.' },
        autoAlignCenters: { type: 'boolean', description: 'Auto-align silhouette view centers along shared axes.' },
        extrusionMarginMM: { type: 'number', exclusiveMinimum: 0, description: 'Symmetric extrusion margin in mm.' },
        softFilletRadius: { type: 'number', exclusiveMinimum: 0, description: 'Optional Soft Carve ridge fillet radius in mm.' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const receipt = executePromoteAction(ctx.doc, {
        mode: 'silhouettes-to-carve',
        ...(Array.isArray(params.viewSketches) ? { viewSketches: params.viewSketches as number[] } : {}),
        ...(Array.isArray(params.views) ? { views: params.views as PromoteActionInput['views'] } : {}),
        ...(params.autoAlignCenters === true ? { autoAlignCenters: true } : {}),
        ...(typeof params.extrusionMarginMM === 'number' ? { extrusionMarginMM: params.extrusionMarginMM } : {}),
        ...(typeof params.softFilletRadius === 'number' ? { softFilletRadius: params.softFilletRadius } : {}),
      });
      if (!receipt.ok) {
        return {
          ok: false,
          commandId: 'carve',
          doc: ctx.doc,
          refusal: receipt.refusal ?? { code: 'CARVE_FAILED', message: 'Carve failed.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      return {
        ok: true,
        commandId: 'carve',
        doc: receipt.doc,
        historyDelta: receipt.historyDelta,
        addedNodeIndices: receipt.addedNodeIndices,
        addedFeatureIds: receipt.addedFeatureIds,
        bodyCount: receipt.bodyCount,
        volumeMm3: receipt.volumeAfterMm3,
        revisionBefore: revisionOf(ctx.doc),
        revisionAfter: revisionOf(receipt.doc),
        receipt: { mode: receipt.mode, details: receipt.details },
        warnings: receipt.warnings,
      };
    },
  });

  // 10. fillet
  registry.register({
    id: 'fillet',
    category: 'modify',
    description: 'Apply a constant-radius edge fillet to one or more solid edges.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        edges: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Target edge names (e.g. ["n1.side0|n1.top"]).' },
        radius: { type: 'number', exclusiveMinimum: 0, description: 'Fillet radius in mm (required unless edgeRadii is given).' },
        edgeRadii: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 1, description: 'Optional 1:1 per-edge radii in mm matching edges.' },
        continuity: { type: 'string', enum: ['tangent', 'g1', 'curvature', 'g2'], description: 'Cross-section continuity mode.' },
        corner: { type: 'string', enum: ['ball', 'g2'], description: 'Corner treatment at 3+ edge vertices.' },
        setback: { type: 'number', exclusiveMinimum: 0, description: 'Uniform corner setback distance in mm (defaults to 1.5 * radius for corner: "g2").' },
        targetNode: { type: 'integer', minimum: 0, description: 'Optional target solid node index.' },
        overflow: { type: 'string', enum: ['auto', 'none'], description: 'Overflow rollover behavior.' },
      },
      required: ['edges'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const parent = lastSolidBodyRef(ctx.doc, params.targetNode);
      if (!parent) {
        return {
          ok: false,
          commandId: 'fillet',
          doc: ctx.doc,
          refusal: { code: 'NO_BODY', message: 'fillet requires an existing solid body.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const edges = [...(params.edges as string[])];
      const edgeRadii = Array.isArray(params.edgeRadii) ? [...(params.edgeRadii as number[])] : undefined;
      if (params.radius === undefined && !edgeRadii) {
        return {
          ok: false,
          commandId: 'fillet',
          doc: ctx.doc,
          refusal: { code: 'INVALID_PARAMS', message: 'fillet requires either radius or edgeRadii.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      if (edgeRadii && edgeRadii.length !== edges.length) {
        return {
          ok: false,
          commandId: 'fillet',
          doc: ctx.doc,
          refusal: { code: 'EDGE_RADII_LENGTH_MISMATCH', message: `edgeRadii length (${edgeRadii.length}) must match edges length (${edges.length}).` },
          warnings: EMPTY_WARNINGS,
        };
      }
      const nextDoc = withNode(ctx.doc, {
        kind: 'fillet',
        parent,
        edges,
        ...(edgeRadii ? { edgeRadii } : { radius: params.radius as number }),
        ...(params.continuity === 'tangent' || params.continuity === 'g1' || params.continuity === 'curvature' || params.continuity === 'g2' ? { continuity: params.continuity } : {}),
        ...(params.corner === 'ball' || params.corner === 'g2' ? { corner: params.corner } : {}),
        ...(typeof params.setback === 'number' ? { setback: params.setback } : {}),
        ...(params.overflow === 'auto' || params.overflow === 'none' ? { overflow: params.overflow } : {}),
      });
      return finalizeDocMutation('fillet', ctx.doc, nextDoc);
    },
  });

  // 11. chamfer
  registry.register({
    id: 'chamfer',
    category: 'modify',
    description: 'Apply an edge chamfer to one or more solid edges.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        edges: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Target edge names.' },
        distance: { type: 'number', exclusiveMinimum: 0, description: 'Primary chamfer setback in mm.' },
        distance2: { type: 'number', exclusiveMinimum: 0, description: 'Optional second asymmetric setback in mm.' },
        angle: { type: 'number', exclusiveMinimum: 0, maximum: 89.9, description: 'Optional chamfer angle in degrees.' },
        targetNode: { type: 'integer', minimum: 0, description: 'Optional target solid node index.' },
        overflow: { type: 'string', enum: ['auto', 'none'], description: 'Overflow handling mode.' },
      },
      required: ['edges', 'distance'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const parent = lastSolidBodyRef(ctx.doc, params.targetNode);
      if (!parent) {
        return {
          ok: false,
          commandId: 'chamfer',
          doc: ctx.doc,
          refusal: { code: 'NO_BODY', message: 'chamfer requires an existing solid body.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const nextDoc = withNode(ctx.doc, {
        kind: 'chamfer',
        parent,
        edges: [...(params.edges as string[])],
        distance: params.distance as number,
        ...(typeof params.distance2 === 'number' ? { distance2: params.distance2 } : {}),
        ...(typeof params.angle === 'number' ? { angle: params.angle } : {}),
        ...(params.overflow === 'auto' || params.overflow === 'none' ? { overflow: params.overflow } : {}),
      });
      return finalizeDocMutation('chamfer', ctx.doc, nextDoc);
    },
  });

  // 12. hole
  registry.register({
    id: 'hole',
    category: 'modify',
    description: 'Cut a through or blind circular hole (with optional counterbore, countersink, pattern, termination, and far-side seat) into an existing solid body.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        center: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Hole center [a, b] in mm.' },
        radius: { type: 'number', exclusiveMinimum: 0, description: 'Hole radius in mm.' },
        depth: { type: 'number', exclusiveMinimum: 0, description: 'Optional blind depth in mm (omit for through hole).' },
        axis: { type: 'string', enum: ['x', 'y', 'z'], description: 'Hole axis (default "z").' },
        side: { type: 'string', enum: ['min', 'max'], description: 'Entry side along axis (default "max").' },
        counterbore: { type: 'object', description: 'Optional near-side counterbore { diameter, depth } in mm.' },
        countersink: { type: 'number', exclusiveMinimum: 0, description: 'Optional near-side countersink diameter in mm.' },
        countersinkAngle: { type: 'number', exclusiveMinimum: 0, maximum: 179.9, description: 'Optional near-side countersink angle in degrees.' },
        pattern: { type: 'object', description: 'Optional linear ({ count, step: [dx, dy] }) or circular ({ count, about: [cx, cy] }) hole pattern.' },
        fromObject: { type: 'object', description: 'Optional start termination boundary ({ plane, planeRef, or constructPoint }).' },
        to: { type: ['string', 'object'], description: 'Optional end termination ("through", { plane }, { planeRef }, or { constructPoint }).' },
        far: { type: ['string', 'object'], description: 'Optional far-side exit seat for through holes ("same", { type: "counterbore", diameter, depth }, or { type: "countersink", diameter, angle? }).' },
        targetNode: { type: 'integer', minimum: 0, description: 'Optional target solid node index.' },
      },
      required: ['center', 'radius'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const parent = lastSolidBodyRef(ctx.doc, params.targetNode);
      if (!parent) {
        return {
          ok: false,
          commandId: 'hole',
          doc: ctx.doc,
          refusal: { code: 'NO_BODY', message: 'hole requires an existing solid body.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      let counterbore: { diameter: number; depth: number } | undefined;
      if (params.counterbore !== undefined) {
        const parsed = parseHoleCounterboreParam(params.counterbore, 'counterbore');
        if (!parsed.ok) {
          return { ok: false, commandId: 'hole', doc: ctx.doc, refusal: parsed.refusal, warnings: EMPTY_WARNINGS };
        }
        counterbore = parsed.value;
      }
      let pattern: HolePatternParam | undefined;
      if (params.pattern !== undefined) {
        const parsed = parseHolePatternParam(params.pattern);
        if (!parsed.ok) {
          return { ok: false, commandId: 'hole', doc: ctx.doc, refusal: parsed.refusal, warnings: EMPTY_WARNINGS };
        }
        pattern = parsed.value;
      }
      let fromObject: TerminationBoundaryParam | undefined;
      if (params.fromObject !== undefined) {
        const parsed = parseTerminationBoundaryParam(params.fromObject, 'fromObject', ctx.doc.nodes.length);
        if (!parsed.ok) {
          return { ok: false, commandId: 'hole', doc: ctx.doc, refusal: parsed.refusal, warnings: EMPTY_WARNINGS };
        }
        fromObject = parsed.boundary;
      }
      let to: 'through' | TerminationBoundaryParam | undefined;
      if (params.to !== undefined) {
        if (params.to === 'through') {
          to = 'through';
        } else {
          const parsed = parseTerminationBoundaryParam(params.to, 'to', ctx.doc.nodes.length);
          if (!parsed.ok) {
            return { ok: false, commandId: 'hole', doc: ctx.doc, refusal: parsed.refusal, warnings: EMPTY_WARNINGS };
          }
          to = parsed.boundary;
        }
      }
      let far: HoleFarSeatParam | undefined;
      if (params.far !== undefined) {
        const parsed = parseHoleFarSeatParam(params.far);
        if (!parsed.ok) {
          return { ok: false, commandId: 'hole', doc: ctx.doc, refusal: parsed.refusal, warnings: EMPTY_WARNINGS };
        }
        far = parsed.value;
      }
      const center = params.center as [number, number];
      const holeIndex = ctx.doc.nodes.length;
      const nextDoc = withNode(ctx.doc, {
        kind: 'hole',
        parent,
        center: [center[0], center[1]],
        radius: params.radius as number,
        ...(typeof params.depth === 'number' ? { depth: params.depth } : {}),
        ...(params.axis === 'x' || params.axis === 'y' || params.axis === 'z' ? { axis: params.axis } : {}),
        ...(params.side === 'min' || params.side === 'max' ? { side: params.side } : {}),
        ...(counterbore !== undefined ? { counterbore } : {}),
        ...(typeof params.countersink === 'number' ? { countersink: params.countersink } : {}),
        ...(typeof params.countersinkAngle === 'number' ? { countersinkAngle: params.countersinkAngle } : {}),
        ...(pattern !== undefined ? { pattern } : {}),
        ...(fromObject !== undefined ? { fromObject } : {}),
        ...(to !== undefined ? { to } : {}),
        ...(far !== undefined ? { far } : {}),
      });
      const holeEval = evaluateDoc(nextDoc, 0, 8, false);
      if (holeEval.ok) {
        const hit = holeEval.bodies.find(b => refOf(b).node === holeIndex);
        if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
          return {
            ok: false,
            commandId: 'hole',
            doc: ctx.doc,
            refusal: {
              code: 'HOLE_SIZE',
              message: 'The hole removes the entire solid body: reduce the hole diameter so solid material remains.',
              details: { commandId: 'hole', emptyResult: true },
            },
            warnings: EMPTY_WARNINGS,
          };
        }
        const beforeEval = evaluateDoc(ctx.doc, 0, 8, false);
        const sourcePieces = beforeEval.ok ? (beforeEval.bodies.find(b => refOf(b).node === parent.node)?.pieces ?? 1) : 1;
        if ((hit.pieces ?? 1) > sourcePieces) {
          return {
            ok: false,
            commandId: 'hole',
            doc: ctx.doc,
            refusal: {
              code: 'HOLE_SIZE',
              message: `The hole diameter splits the solid into ${hit.pieces} disconnected pieces: reduce the diameter or use Split / Extrude Cut to create separate bodies.`,
              details: { commandId: 'hole', pieces: hit.pieces },
            },
            warnings: EMPTY_WARNINGS,
          };
        }
      }
      return finalizeDocMutation('hole', ctx.doc, nextDoc);
    },
  });

  // 13. boolean
  registry.register({
    id: 'boolean',
    category: 'modify',
    description: 'Combine two solid bodies via union, difference, or intersect.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['union', 'difference', 'intersect'], description: 'Boolean operation.' },
        targetNode: { type: 'integer', minimum: 0, description: 'Target/left solid node index.' },
        toolNode: { type: 'integer', minimum: 0, description: 'Tool/right solid node index.' },
        keepTool: { type: 'boolean', description: 'Preserve tool body after difference/intersect.' },
        offset: { type: 'number', description: 'Signed clearance offset in mm for difference (> 0 expands tool outward, < 0 shrinks for press-fit).' },
        offsetFaces: { type: 'string', enum: ['all', 'selected'], description: 'Faces on tool body to offset when offset is set.' },
        facesToOffset: { type: 'array', items: { type: 'string' }, description: 'Tool face names to offset when offsetFaces is "selected".' },
        offsetEdges: { type: 'string', enum: ['sharp', 'round'], description: 'Edge treatment between two offset faces.' },
        roundRadius: { type: 'number', exclusiveMinimum: 0, description: 'Fillet radius in mm when offsetEdges is "round" (defaults to |offset|).' },
      },
      required: ['operation', 'targetNode', 'toolNode'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const left: BodyRef = { node: params.targetNode as number, side: 'solid' };
      const right: BodyRef = { node: params.toolNode as number, side: 'solid' };
      const op = params.operation as 'union' | 'difference' | 'intersect';
      const nextIndex = ctx.doc.nodes.length;
      const nextDoc = op === 'union'
        ? withNode(ctx.doc, { kind: 'union', left, right })
        : op === 'intersect'
          ? withNode(ctx.doc, { kind: 'intersect', left, right, ...(params.keepTool === true ? { keepTool: true } : {}) })
          : withNode(ctx.doc, {
              kind: 'difference',
              parent: left,
              tool: right,
              ...(params.keepTool === true ? { keepTool: true } : {}),
              ...(typeof params.offset === 'number' ? { offset: params.offset } : {}),
              ...(params.offsetFaces === 'all' || params.offsetFaces === 'selected' ? { offsetFaces: params.offsetFaces } : {}),
              ...(Array.isArray(params.facesToOffset) ? { facesToOffset: params.facesToOffset as string[] } : {}),
              ...(params.offsetEdges === 'sharp' || params.offsetEdges === 'round' ? { offsetEdges: params.offsetEdges } : {}),
              ...(typeof params.roundRadius === 'number' ? { roundRadius: params.roundRadius } : {}),
            });
      if (op === 'union') {
        const evaluated = evaluateDoc(nextDoc, 0, 8, false);
        const merged = evaluated.ok ? evaluated.bodies.find(body => refOf(body).node === nextIndex) : undefined;
        if (merged && (merged.pieces ?? 1) > 1) {
          return {
            ok: false,
            commandId: 'boolean',
            doc: ctx.doc,
            refusal: {
              code: 'VALUE',
              message: `The selected bodies do not form a single connected solid (${merged.pieces} separate pieces): move them so their faces or volumes overlap before running Union.`,
              details: { commandId: 'boolean', pieces: merged.pieces },
            },
            warnings: EMPTY_WARNINGS,
          };
        }
      }
      if (op === 'intersect') {
        const evaluated = evaluateDoc(nextDoc, 0, 8, false);
        if (evaluated.ok) {
          const hit = evaluated.bodies.find(body => refOf(body).node === nextIndex);
          if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
            return {
              ok: false,
              commandId: 'boolean',
              doc: ctx.doc,
              refusal: {
                code: 'VALUE',
                message: 'The two bodies have no 3D overlap: Intersect would delete both bodies. Move them so their volumes overlap first.',
                details: { commandId: 'boolean', operation: 'intersect', emptyResult: true },
              },
              warnings: EMPTY_WARNINGS,
            };
          }
        }
      }
      if (op === 'difference') {
        const beforeEv = evaluateDoc(ctx.doc, 0, 8, false);
        const targetBody = beforeEv.ok ? beforeEv.bodies.find(body => refOf(body).node === left.node) : undefined;
        const targetVol = targetBody?.volume;
        if (typeof targetVol === 'number' && targetVol > 1e-9) {
          const evaluated = evaluateDoc(nextDoc, 0, 8, false);
          if (evaluated.ok) {
            const hit = evaluated.bodies.find(body => refOf(body).node === nextIndex);
            if (hit && typeof hit.volume === 'number' && Math.abs(hit.volume - targetVol) <= 1e-6 * Math.max(1, targetVol)) {
              return {
                ok: false,
                commandId: 'boolean',
                doc: ctx.doc,
                refusal: {
                  code: 'VALUE',
                  message: 'The tool body does not overlap the target body in 3D: Subtract would remove the tool body without cutting. Move them so their volumes overlap first.',
                  details: { commandId: 'boolean', operation: 'difference', emptyCut: true },
                },
                warnings: EMPTY_WARNINGS,
              };
            }
          }
        }
      }
      return finalizeDocMutation('boolean', ctx.doc, nextDoc);
    },
  });

  // 14. promote (delegates directly to #3594 executePromoteAction)
  registry.register({
    id: 'promote',
    category: 'direct',
    description: 'Promote V-E-F-B entities: edge-to-pipe, face-to-extrude, face-to-revolve, or silhouettes-to-carve.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['edge-to-pipe', 'face-to-extrude', 'face-to-revolve', 'silhouettes-to-carve'], description: 'Promotion mode.' },
        edge: { type: 'string', description: 'Source edge name (edge-to-pipe).' },
        face: { type: 'string', description: 'Source planar face name (face-to-extrude, face-to-revolve).' },
        radius: { type: 'number', exclusiveMinimum: 0, description: 'Pipe radius in mm.' },
        distance: { type: 'number', description: 'Extrude distance in mm.' },
        symmetric: { type: 'boolean', description: 'Symmetric extrude.' },
        angle: { type: 'number', exclusiveMinimum: 0, maximum: 360, description: 'Revolve angle in degrees.' },
        axis: { type: 'string', enum: ['x', 'y'], description: 'Sketch revolve axis.' },
        axisOrigin: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Explicit 2D revolve axis origin.' },
        axisOffsetMm: { type: 'number', minimum: 0, description: 'Auto-axis outward offset in mm.' },
        booleanOp: { type: 'string', enum: ['new', 'union', 'difference'], description: 'Optional boolean with parent solid.' },
        viewSketches: { type: 'array', items: { type: 'integer' }, minItems: 2, description: 'Existing sketch indices for carve.' },
        views: { type: 'array', items: { type: 'object' }, minItems: 2, description: 'Inline silhouette views for carve.' },
        autoAlignCenters: { type: 'boolean', description: 'Auto-align silhouette centers.' },
        softFilletRadius: { type: 'number', exclusiveMinimum: 0, description: 'Soft carve ridge fillet radius.' },
        dryRun: { type: 'boolean', description: 'Preview diff without mutating document.' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const receipt = executePromoteAction(ctx.doc, params as unknown as PromoteActionInput);
      if (!receipt.ok) {
        return {
          ok: false,
          commandId: 'promote',
          doc: ctx.doc,
          refusal: receipt.refusal ?? { code: 'PROMOTE_FAILED', message: 'Promote failed.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const { doc: nextDoc, ...publicReceipt } = receipt;
      return {
        ok: true,
        commandId: 'promote',
        doc: nextDoc,
        historyDelta: receipt.historyDelta,
        addedNodeIndices: receipt.addedNodeIndices,
        addedFeatureIds: receipt.addedFeatureIds,
        bodyCount: receipt.bodyCount,
        volumeMm3: receipt.volumeAfterMm3,
        revisionBefore: revisionOf(ctx.doc),
        revisionAfter: revisionOf(nextDoc),
        receipt: publicReceipt,
        warnings: receipt.warnings,
      };
    },
  });

  // 15. inverse_edit (delegates directly to #3594 executeInverseEditAction)
  registry.register({
    id: 'inverse_edit',
    category: 'direct',
    description: 'Direct-to-parametric inverse/reverse edit via InverseEditResolver (Class 1/2/3).',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        face: { type: 'string', description: 'Target face name.' },
        edge: { type: 'string', description: 'Target edge name.' },
        delta: { type: 'number', description: 'Signed outward delta (mm or deg).' },
        value: { type: 'number', description: 'Absolute target value.' },
        unit: { type: 'string', enum: ['mm', 'deg'], description: 'Optional unit override.' },
        includeDirectAlternative: { type: 'boolean', description: 'Emit Class 2 multi-candidate alternatives.' },
        candidateId: { type: 'string', description: 'Explicit Class 2 candidate id.' },
        dryRun: { type: 'boolean', description: 'Preview receipt & diff without mutating document.' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const receipt = executeInverseEditAction(ctx.doc, params);
      if (!receipt.ok) {
        return {
          ok: false,
          commandId: 'inverse_edit',
          doc: ctx.doc,
          refusal: receipt.refusal ?? { code: 'INVERSE_EDIT_FAILED', message: 'Inverse edit failed.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const { doc: nextDoc, ...publicReceipt } = receipt;
      return {
        ok: true,
        commandId: 'inverse_edit',
        doc: nextDoc,
        historyDelta: receipt.historyDelta,
        addedNodeIndices: receipt.diff?.addedNodes.map(n => n.index) ?? EMPTY_INDICES,
        addedFeatureIds: receipt.diff?.addedNodes.map(n => n.id) ?? EMPTY_IDS,
        bodyCount: receipt.bodyCount,
        volumeMm3: receipt.volumeAfterMm3,
        revisionBefore: revisionOf(ctx.doc),
        revisionAfter: revisionOf(nextDoc),
        receipt: publicReceipt,
        warnings: receipt.warnings,
      };
    },
  });

  // 16. delete_face_heal (delegates directly to #3594 + #3619 executeDeleteFaceHealAction)
  registry.register({
    id: 'delete_face_heal',
    category: 'direct',
    description: 'Remove solid faces and analytically heal surrounding faces via deleteFacesAndHeal.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        faces: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'One or more face names to delete and heal.' },
        expandCoaxial: { type: 'boolean', description: 'Automatically expand cylindrical face selection to coaxial twins.' },
        dryRun: { type: 'boolean', description: 'Preview receipt & diff without mutating document.' },
      },
      required: ['faces'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const receipt = executeDeleteFaceHealAction(ctx.doc, {
        faces: params.faces as string[],
        ...(typeof params.expandCoaxial === 'boolean' ? { expandCoaxial: params.expandCoaxial } : {}),
        ...(params.dryRun === true ? { dryRun: true } : {}),
      });
      if (!receipt.ok) {
        return {
          ok: false,
          commandId: 'delete_face_heal',
          doc: ctx.doc,
          refusal: receipt.refusal ?? { code: 'DELETE_FACE_HEAL_FAILED', message: 'Delete face heal failed.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const { doc: nextDoc, ...publicReceipt } = receipt;
      return {
        ok: true,
        commandId: 'delete_face_heal',
        doc: nextDoc,
        historyDelta: receipt.historyDelta,
        addedNodeIndices: receipt.addedNodeIndex !== null ? [receipt.addedNodeIndex] : EMPTY_INDICES,
        addedFeatureIds: receipt.addedFeatureId !== null ? [receipt.addedFeatureId] : EMPTY_IDS,
        bodyCount: receipt.bodyCount,
        volumeMm3: receipt.volumeAfterMm3,
        revisionBefore: revisionOf(ctx.doc),
        revisionAfter: revisionOf(nextDoc),
        receipt: publicReceipt,
        warnings: receipt.warnings,
      };
    },
  });

  // 17. mesh.convert (delegates directly to #3608 meshConvert)
  registry.register({
    id: 'mesh.convert',
    category: 'mesh',
    description: 'Convert a watertight triangle mesh into an analytic B-Rep base-feature solid.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        positions: { type: 'array', items: { type: 'number' }, minItems: 9, description: 'Flat vertex xyz array (length multiple of 3).' },
        indices: { type: 'array', items: { type: 'integer' }, minItems: 12, description: 'Flat triangle index array (length multiple of 3).' },
        name: { type: 'string', description: 'Optional base-feature name.' },
        planarAngleDeg: { type: 'number', exclusiveMinimum: 0, maximum: 90, description: 'Planar face segmentation angle threshold in degrees.' },
        smoothAngleDeg: { type: 'number', exclusiveMinimum: 0, maximum: 90, description: 'Smooth analytic segmentation angle threshold in degrees.' },
      },
      required: ['positions', 'indices'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const positions = new Float32Array(params.positions as number[]);
      const indices = new Uint32Array(params.indices as number[]);
      const report = meshConvert(
        { positions, indices },
        {
          ...(typeof params.planarAngleDeg === 'number' ? { planarAngleDeg: params.planarAngleDeg } : {}),
          ...(typeof params.smoothAngleDeg === 'number' ? { smoothAngleDeg: params.smoothAngleDeg } : {}),
        },
      );
      if (!report.ok || !report.brep) {
        return {
          ok: false,
          commandId: 'mesh.convert',
          doc: ctx.doc,
          refusal: toRefusal(report.diagnostic ?? 'mesh.convert failed.', 'MESH_CONVERT_FAILED'),
          warnings: report.warnings,
        };
      }
      const nextDoc = withNode(ctx.doc, {
        kind: 'base-feature',
        name: typeof params.name === 'string' && params.name.trim() ? params.name.trim() : 'converted-mesh',
        brep: report.brep,
        units: 'mm',
      });
      return finalizeDocMutation(
        'mesh.convert',
        ctx.doc,
        nextDoc,
        {
          recognizedFaces: report.recognizedFaces,
          unrecognizedTriangleCount: report.unrecognizedTriangleCount,
          volumeMeshMm3: report.volumeMeshMm3,
          volumeBrepMm3: report.volumeBrepMm3,
          volumeRelError: report.volumeRelError,
          maxFitResidualMm: report.maxFitResidualMm,
        },
        report.warnings,
      );
    },
  });

  // 18. export.step
  registry.register({
    id: 'export.step',
    category: 'export',
    description: 'Export the active document solid(s) to deterministic ISO 10303-21 STEP.',
    sideEffects: 'io',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'STEP product name (default "part").' },
        schema: { type: 'string', enum: ['ap214', 'ap242'], description: 'STEP schema (default "ap214").' },
        out: { type: 'string', description: 'Optional destination file path for CLI/MCP script runners.' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const name = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : 'part';
      const schema = params.schema === 'ap242' ? 'AP242' : 'AP214';
      const step = exportStudioStep(ctx.doc, {
        name,
        schema,
        timestamp: '1970-01-01T00:00:00',
      });
      const bytes = new TextEncoder().encode(step.text);
      const artifact: CadCommandArtifact = {
        format: 'step',
        ...(typeof params.out === 'string' && params.out.trim() ? { out: params.out.trim() } : {}),
        text: step.text,
        bytes: bytes.byteLength,
        sha256: fnv1aHex(bytes),
        name,
      };
      const ev = evaluateDoc(ctx.doc, 0, 8, false);
      const bodies = ev.ok ? ev.bodies : [];
      return {
        ok: true,
        commandId: 'export.step',
        doc: ctx.doc,
        historyDelta: 0,
        addedNodeIndices: EMPTY_INDICES,
        addedFeatureIds: EMPTY_IDS,
        bodyCount: bodies.length,
        volumeMm3: totalSolidVolume(bodies),
        revisionBefore: revisionOf(ctx.doc),
        revisionAfter: revisionOf(ctx.doc),
        artifact,
        receipt: {
          format: 'step',
          name,
          schema,
          bytes: artifact.bytes,
          ...(artifact.out ? { out: artifact.out } : {}),
          ...(step.omitted ? { omitted: step.omitted } : {}),
        },
        warnings: step.omitted ?? EMPTY_WARNINGS,
      };
    },
  });

  // 19. export.stl
  registry.register({
    id: 'export.stl',
    category: 'export',
    description: 'Export the active solid body to STL mesh bytes.',
    sideEffects: 'io',
    inputSchema: {
      type: 'object',
      properties: {
        bodyKey: { type: 'string', description: 'Optional body key (defaults to last solid body).' },
        format: { type: 'string', enum: ['binary', 'ascii'], description: 'STL format (default "binary").' },
        out: { type: 'string', description: 'Optional destination file path for CLI/MCP script runners.' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const ev = evaluateDoc(ctx.doc, 0, 8, false);
      if (!ev.ok || ev.bodies.length === 0) {
        return {
          ok: false,
          commandId: 'export.stl',
          doc: ctx.doc,
          refusal: { code: 'NO_BODY', message: 'export.stl requires at least one evaluated solid body.' },
          warnings: EMPTY_WARNINGS,
        };
      }
      const key = typeof params.bodyKey === 'string' && params.bodyKey.trim()
        ? params.bodyKey.trim()
        : ev.bodies[ev.bodies.length - 1].key;
      const bytes = stlFor(ctx.doc, key, {
        format: params.format === 'ascii' ? 'ascii-named-faces' : 'binary',
      });
      if (!bytes) {
        return {
          ok: false,
          commandId: 'export.stl',
          doc: ctx.doc,
          refusal: { code: 'EXPORT_STL_FAILED', message: `export.stl: could not tessellate body "${key}".` },
          warnings: EMPTY_WARNINGS,
        };
      }
      const artifact: CadCommandArtifact = {
        format: 'stl',
        ...(typeof params.out === 'string' && params.out.trim() ? { out: params.out.trim() } : {}),
        bytesBase64: encodeBase64(bytes),
        bytes: bytes.byteLength,
        sha256: fnv1aHex(bytes),
        name: key,
      };
      return {
        ok: true,
        commandId: 'export.stl',
        doc: ctx.doc,
        historyDelta: 0,
        addedNodeIndices: EMPTY_INDICES,
        addedFeatureIds: EMPTY_IDS,
        bodyCount: ev.bodies.length,
        volumeMm3: totalSolidVolume(ev.bodies),
        revisionBefore: revisionOf(ctx.doc),
        revisionAfter: revisionOf(ctx.doc),
        artifact,
        receipt: {
          format: 'stl',
          bodyKey: key,
          bytes: artifact.bytes,
          ...(artifact.out ? { out: artifact.out } : {}),
        },
        warnings: EMPTY_WARNINGS,
      };
    },
  });

  // 20. contact.enable_sets
  registry.register({
    id: 'contact.enable_sets',
    category: 'assembly',
    description: 'Enable or configure assembly Contact Sets (physical contact-stop enforcement mode, clearance, friction).',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'Enable (true) or disable (false) physical contact sets (default true).' },
        allComponents: { type: 'boolean', description: 'When true, every unordered pair of distinct non-hidden assembly occurrences participates.' },
        clearanceMm: { type: 'number', minimum: 0, description: 'Optional minimum Euclidean clearance margin in mm (>= 0).' },
        frictionCoefficient: { type: 'number', minimum: 0, description: 'Optional Coulomb friction coefficient mu (>= 0) for reaction forces.' },
      },
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const res = enableContactSets(ctx.doc, {
        ...(typeof params.enabled === 'boolean' ? { enabled: params.enabled } : {}),
        ...(typeof params.allComponents === 'boolean' ? { allComponents: params.allComponents } : {}),
        ...(typeof params.clearanceMm === 'number' ? { clearanceMm: params.clearanceMm } : {}),
        ...(typeof params.frictionCoefficient === 'number' ? { frictionCoefficient: params.frictionCoefficient } : {}),
      });
      if (!res.ok) {
        return {
          ok: false,
          commandId: 'contact.enable_sets',
          doc: ctx.doc,
          refusal: { code: res.code, message: res.message },
          warnings: EMPTY_WARNINGS,
        };
      }
      return finalizeDocMutation('contact.enable_sets', ctx.doc, res.doc, { ...res.summary });
    },
  });

  // 21. contact.add_pair
  registry.register({
    id: 'contact.add_pair',
    category: 'assembly',
    description: 'Add an unordered physical contact pair [occurrenceA, occurrenceB] to the document contact sets.',
    sideEffects: 'doc',
    inputSchema: {
      type: 'object',
      properties: {
        occurrenceA: { type: 'string', minLength: 1, description: 'First assembly occurrence ID (or "base").' },
        occurrenceB: { type: 'string', minLength: 1, description: 'Second distinct assembly occurrence ID.' },
      },
      required: ['occurrenceA', 'occurrenceB'],
      additionalProperties: false,
    },
    execute: (ctx, params) => {
      const res = addContactPair(ctx.doc, String(params.occurrenceA ?? ''), String(params.occurrenceB ?? ''));
      if (!res.ok) {
        return {
          ok: false,
          commandId: 'contact.add_pair',
          doc: ctx.doc,
          refusal: { code: res.code, message: res.message },
          warnings: EMPTY_WARNINGS,
        };
      }
      return finalizeDocMutation('contact.add_pair', ctx.doc, res.doc, {
        pair: res.pair,
        added: res.added === true,
        ...res.summary,
      });
    },
  });

  // 22. contact.list
  registry.register({
    id: 'contact.list',
    category: 'assembly',
    description: 'Inspect active assembly Contact Sets configuration, explicit pairs, and resolved active contact pairs.',
    sideEffects: 'none',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    execute: (ctx) => {
      const summary = listContactSets(ctx.doc);
      const rev = revisionOf(ctx.doc);
      return {
        ok: true,
        commandId: 'contact.list',
        doc: ctx.doc,
        historyDelta: 0,
        addedNodeIndices: EMPTY_INDICES,
        addedFeatureIds: EMPTY_IDS,
        bodyCount: 0,
        volumeMm3: null,
        revisionBefore: rev,
        revisionAfter: rev,
        receipt: { ...summary },
        warnings: EMPTY_WARNINGS,
      };
    },
  });
}

/** Create a fresh `CadCommandRegistry` preloaded with all built-in CAD commands. */
export function createDefaultCadCommandRegistry(): CadCommandRegistry {
  const reg = new CadCommandRegistry();
  registerBuiltInCadCommands(reg);
  return reg;
}

/** Shared singleton `CadCommandRegistry` used across Studio UI, MCP, CLI, and JSON scripts. */
export const cadCommandRegistry: CadCommandRegistry = createDefaultCadCommandRegistry();
