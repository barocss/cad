import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { isRefusal } from '../engine/refusal';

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

export const EMPTY_WARNINGS: readonly string[] = Object.freeze([]);
export const EMPTY_INDICES: readonly number[] = Object.freeze([]);
export const EMPTY_IDS: readonly string[] = Object.freeze([]);

function round6(x: number): number {
  const r = Math.round(x * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

export function totalSolidVolume(bodies: readonly BodyResult[]): number | null {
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

export function toRefusal(err: unknown, fallbackCode: string): CadCommandRefusal {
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

export const NAMED_PLANES = ['xy', 'top', 'xz', 'front', 'yz', 'side', 'right'] as const;
export const REVERSED_PLANE_SUGGESTIONS: Readonly<Record<string, string>> = {
  yx: 'xy',
  zx: 'xz',
  zy: 'yz',
};

export function parseFinitePlaneVec3(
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
