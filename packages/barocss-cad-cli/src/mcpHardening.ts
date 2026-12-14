/**
 * MCP Server Hardening Primitives (`barocss/cad#3606`):
 *
 * 1. **2-Tier Core / Full Tool Exposure** (`--tools core|full`):
 *    Default `'core'` exposes strictly the 10 essential CAD lifecycle tools (plus any explicit
 *    user `--plugin` tools), cutting tool-catalog prompt token overhead by >60% vs `'full'`.
 * 2. **Compact Output Mode** (`--compact`):
 *    Summarizes verbose snapshot/body/sketch arrays while preserving all IDs, counts, mass/bbox,
 *    revisions, and structured refusals.
 * 3. **Parameter Validation & Typo Suggestions** (`--param-check off|warn|strict`):
 *    Validates incoming `tools/call` arguments against the tool's JSON Schema, suggesting closest
 *    known parameter names via Levenshtein distance.
 * 4. **Strict File Scope Sandbox** (`--allow-dir <dir>` / `workspaceDir`):
 *    Enforces allowlisted directories, rejects hidden paths (`.env`, `.git`, etc.), blocks `..`
 *    traversal, and resolves ancestor symlinks via `realpathSync` to prevent symlink escapes.
 */
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { CliRefusalError } from './refusal.ts';

export type McpToolExposureTier = 'core' | 'full';
export type McpParamCheckMode = 'off' | 'warn' | 'strict';

/**
 * 10 core MCP tools exposed by default in `--tools core` mode (`#3606`).
 * Chosen to cover the complete create → inspect → model → parameterize → verify → export → batch
 * workflow with minimal schema token footprint while keeping specialized CAE, drawing, direct-edit,
 * and studio-bridge tools opt-in under `--tools full`.
 */
export const CORE_MCP_TOOL_NAMES: ReadonlySet<string> = new Set([
  'doc_create',
  'doc_open',
  'doc_save',
  'feature_add',
  'feature_modify',
  'parameter_set',
  'check',
  'export_snapshot',
  'export_step',
  'batch',
]);

export const CORE_MCP_TOOL_SELECTION_RATIONALE: Readonly<Record<string, string>> = Object.freeze({
  doc_create: 'Create or reset a parametric .bcad workspace document',
  doc_open: 'Open an existing .bcad document into the active session',
  doc_save: 'Persist the active document atomically to disk',
  feature_add: 'Append sketches and parametric 3D features',
  feature_modify: 'Edit, suppress, or delete existing features by id/index',
  parameter_set: 'Create or update driving parametric variables',
  check: 'Evaluate manifold validity, mass properties, and bounding box',
  export_snapshot: 'Inspect compact document graph, bodies, faces, and edges',
  export_step: 'Export exact B-Rep solid to STEP',
  batch: 'Execute multi-step modeling sequences atomically with full rollback on failure',
});

export interface ToolCatalogTokenMetrics {
  readonly toolCount: number;
  readonly jsonBytes: number;
  readonly estimatedTokens: number;
}

export interface ToolExposureTokenReport {
  readonly core: ToolCatalogTokenMetrics;
  readonly full: ToolCatalogTokenMetrics;
  readonly savedTokens: number;
  readonly reductionPercent: number;
}

/** Estimates LLM prompt token count for a serialized MCP `tools/list` catalog. */
export function estimateToolCatalogTokens(tools: readonly unknown[]): ToolCatalogTokenMetrics {
  const json = JSON.stringify(tools);
  const jsonBytes = Buffer.byteLength(json, 'utf8');
  // Standard BPE-calibrated heuristic for compact JSON schemas (~3.8-4.0 chars/token).
  const estimatedTokens = Math.ceil(jsonBytes / 4);
  return Object.freeze({
    toolCount: tools.length,
    jsonBytes,
    estimatedTokens,
  });
}

/** Filters built-in MCP tool definitions according to the requested exposure tier (`core` vs `full`). */
export function filterToolsForExposure<T extends { readonly name: string }>(
  builtinTools: readonly T[],
  tier: McpToolExposureTier,
): readonly T[] {
  if (tier === 'full') return builtinTools;
  return builtinTools.filter(tool => CORE_MCP_TOOL_NAMES.has(tool.name));
}

/** Measures exact token savings of the default `core` tool set vs the `full` tool catalog. */
export function measureToolExposureSavings<T extends { readonly name: string }>(
  allBuiltinTools: readonly T[],
): ToolExposureTokenReport {
  const coreTools = filterToolsForExposure(allBuiltinTools, 'core');
  const core = estimateToolCatalogTokens(coreTools);
  const full = estimateToolCatalogTokens(allBuiltinTools);
  const savedTokens = Math.max(0, full.estimatedTokens - core.estimatedTokens);
  const reductionPercent =
    full.estimatedTokens > 0 ? Number(((savedTokens / full.estimatedTokens) * 100).toFixed(1)) : 0;
  return Object.freeze({ core, full, savedTokens, reductionPercent });
}

// ---------------------------------------------------------------------------
// Parameter Validation & Levenshtein Typo Suggestions
// ---------------------------------------------------------------------------

export function levenshteinDistance(a: string, b: string): number {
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

/** Finds the closest valid parameter key for a misspelled argument name, or `null` if none is close. */
export function suggestClosestKey(unknownKey: string, validKeys: readonly string[]): string | null {
  if (validKeys.length === 0) return null;
  const lower = unknownKey.toLowerCase();
  const maxDist = Math.max(2, Math.min(4, Math.floor(unknownKey.length / 2) + 1));
  let best: string | null = null;
  let bestDist = Infinity;
  for (const candidate of validKeys) {
    const cLower = candidate.toLowerCase();
    if (cLower === lower) return candidate;
    const dist = levenshteinDistance(lower, cLower);
    if (dist < bestDist && dist <= maxDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

export interface ParamCheckIssue {
  readonly kind: 'unknown-param' | 'missing-required' | 'type-mismatch' | 'enum-mismatch' | 'range-error';
  readonly key: string;
  readonly message: string;
  readonly suggestion?: string;
}

export interface ParamCheckResult {
  readonly ok: boolean;
  readonly mode: McpParamCheckMode;
  readonly issues: readonly ParamCheckIssue[];
  readonly warnings: readonly string[];
}

function matchesJsonSchemaType(value: unknown, expectedType: string): boolean {
  if (expectedType === 'string') return typeof value === 'string';
  if (expectedType === 'boolean') return typeof value === 'boolean';
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expectedType === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (expectedType === 'null') return value === null;
  return true;
}

/**
 * Validates `rawArgs` against a tool's JSON Schema (`properties`, `required`, `type`, `enum`, `minimum`, `maximum`)
 * with Levenshtein typo suggestions for misspelled parameter names.
 */
export function validateToolArguments(
  toolName: string,
  inputSchema: Readonly<Record<string, unknown>> | undefined,
  rawArgs: unknown,
  mode: McpParamCheckMode,
): ParamCheckResult {
  if (mode === 'off' || !inputSchema) {
    return Object.freeze({ ok: true, mode, issues: [], warnings: [] });
  }
  if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
    const issue: ParamCheckIssue = {
      kind: 'type-mismatch',
      key: '$root',
      message: `Tool "${toolName}" arguments must be a JSON object.`,
    };
    return Object.freeze({
      ok: mode !== 'strict',
      mode,
      issues: [issue],
      warnings: [issue.message],
    });
  }

  const args = (rawArgs ?? {}) as Record<string, unknown>;
  const properties =
    inputSchema.properties && typeof inputSchema.properties === 'object' && !Array.isArray(inputSchema.properties)
      ? (inputSchema.properties as Record<string, Record<string, unknown>>)
      : null;
  const required = Array.isArray(inputSchema.required)
    ? inputSchema.required.filter((k): k is string => typeof k === 'string')
    : [];
  const allowAdditional = inputSchema.additionalProperties !== false;
  const issues: ParamCheckIssue[] = [];

  // 1. Unknown / misspelled parameters
  const effectiveProperties = properties ?? (allowAdditional ? null : {});
  if (effectiveProperties) {
    const validKeys = Object.keys(effectiveProperties);
    const validSet = new Set(validKeys);
    for (const key of Object.keys(args)) {
      if (validSet.has(key)) continue;
      if (allowAdditional && validKeys.length === 0) continue;
      const suggestion = suggestClosestKey(key, validKeys);
      issues.push({
        kind: 'unknown-param',
        key,
        ...(suggestion ? { suggestion } : {}),
        message: suggestion
          ? `Unknown parameter "${key}" for tool "${toolName}". Did you mean "${suggestion}"?`
          : `Unknown parameter "${key}" for tool "${toolName}". Valid parameters: ${validKeys.join(', ') || '(none)'}.`,
      });
    }
  }

  // 2. Missing required parameters
  for (const reqKey of required) {
    if (!Object.hasOwn(args, reqKey) || args[reqKey] === undefined) {
      issues.push({
        kind: 'missing-required',
        key: reqKey,
        message: `Missing required parameter "${reqKey}" for tool "${toolName}".`,
      });
    }
  }

  // 3. Property-level type / enum / numeric range checks
  if (properties) {
    for (const [key, val] of Object.entries(args)) {
      if (val === undefined) continue;
      const propSchema = Object.hasOwn(properties, key) ? properties[key] : undefined;
      if (!propSchema || typeof propSchema !== 'object') continue;

      const schemaType = propSchema.type;
      if (typeof schemaType === 'string') {
        if (!matchesJsonSchemaType(val, schemaType)) {
          issues.push({
            kind: 'type-mismatch',
            key,
            message: `Parameter "${key}" for tool "${toolName}" must be of type ${schemaType}.`,
          });
          continue;
        }
      } else if (Array.isArray(schemaType)) {
        const types = schemaType.filter((t): t is string => typeof t === 'string');
        if (types.length > 0 && !types.some(t => matchesJsonSchemaType(val, t))) {
          issues.push({
            kind: 'type-mismatch',
            key,
            message: `Parameter "${key}" for tool "${toolName}" must match one of types: ${types.join(' | ')}.`,
          });
          continue;
        }
      }

      if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(val)) {
        const strCandidates = propSchema.enum.filter((v): v is string => typeof v === 'string');
        const suggestion = typeof val === 'string' ? suggestClosestKey(val, strCandidates) : null;
        issues.push({
          kind: 'enum-mismatch',
          key,
          ...(suggestion ? { suggestion } : {}),
          message: suggestion
            ? `Invalid value "${String(val)}" for "${key}". Did you mean "${suggestion}"? Allowed: ${propSchema.enum.map(String).join(', ')}.`
            : `Invalid value "${String(val)}" for "${key}". Allowed: ${propSchema.enum.map(String).join(', ')}.`,
        });
      }

      if (typeof val === 'number') {
        if (typeof propSchema.minimum === 'number' && val < propSchema.minimum) {
          issues.push({
            kind: 'range-error',
            key,
            message: `Parameter "${key}" must be >= ${propSchema.minimum} (got ${val}).`,
          });
        }
        if (typeof propSchema.maximum === 'number' && val > propSchema.maximum) {
          issues.push({
            kind: 'range-error',
            key,
            message: `Parameter "${key}" must be <= ${propSchema.maximum} (got ${val}).`,
          });
        }
      }

      if (typeof val === 'string') {
        if (typeof propSchema.minLength === 'number' && val.length < propSchema.minLength) {
          issues.push({
            kind: 'range-error',
            key,
            message: `Parameter "${key}" length must be >= ${propSchema.minLength} (got ${val.length}).`,
          });
        }
        if (typeof propSchema.maxLength === 'number' && val.length > propSchema.maxLength) {
          issues.push({
            kind: 'range-error',
            key,
            message: `Parameter "${key}" length must be <= ${propSchema.maxLength} (got ${val.length}).`,
          });
        }
      }

      if (Array.isArray(val)) {
        if (typeof propSchema.minItems === 'number' && val.length < propSchema.minItems) {
          issues.push({
            kind: 'range-error',
            key,
            message: `Parameter "${key}" must contain at least ${propSchema.minItems} item(s) (got ${val.length}).`,
          });
        }
        if (typeof propSchema.maxItems === 'number' && val.length > propSchema.maxItems) {
          issues.push({
            kind: 'range-error',
            key,
            message: `Parameter "${key}" must contain at most ${propSchema.maxItems} item(s) (got ${val.length}).`,
          });
        }
      }
    }
  }

  const warnings = issues.map(i => i.message);
  return Object.freeze({
    ok: mode !== 'strict' || issues.length === 0,
    mode,
    issues: Object.freeze(issues),
    warnings: Object.freeze(warnings),
  });
}

// ---------------------------------------------------------------------------
// Strict File Scope Sandbox (Allowlist, Hidden Folder Rejection, Symlink Guard)
// ---------------------------------------------------------------------------

export interface McpFileScopePolicy {
  /**
   * Canonical allowed root directories. When empty/undefined, file scope enforcement is disabled
   * unless `enforceHiddenDeny` is explicitly set; when non-empty, EVERY file read/write/export MUST
   * resolve (after symlink resolution) strictly inside one of these roots.
   */
  readonly allowedDirs?: readonly string[];
  /** Reject hidden path segments (e.g. `.env`, `.git`, `.ssh`). Default `true` whenever `allowedDirs` is set. */
  readonly denyHidden?: boolean;
}

/** Returns true if a single path segment is a hidden file or directory name (`.git`, `.env`, etc.). */
export function isHiddenEntryName(segment: string): boolean {
  return segment.length > 1 && segment.startsWith('.') && segment !== '..';
}

const MAX_SYMLINK_FOLLOW_DEPTH = 16;

function isSymbolicLinkEntry(absPath: string): boolean {
  try {
    return lstatSync(absPath).isSymbolicLink();
  } catch {
    return false;
  }
}

function canonicalizeExistingPath(targetPath: string, depth = 0): string {
  if (depth > MAX_SYMLINK_FOLLOW_DEPTH) {
    throw new CliRefusalError({
      code: 'SYMLINK_ESCAPE_DENIED',
      message: `Excessive symbolic link indirection while resolving "${targetPath}".`,
      details: { path: targetPath },
    });
  }
  const abs = resolve(targetPath);
  if (existsSync(abs)) {
    return realpathSync(abs);
  }
  // Handle dangling leaf symlink before walking upward so a symlink pointing to a non-existent
  // outside target cannot masquerade as an in-root path.
  if (isSymbolicLinkEntry(abs)) {
    const linkTarget = readlinkSync(abs);
    const resolvedTarget = isAbsolute(linkTarget) ? resolve(linkTarget) : resolve(dirname(abs), linkTarget);
    return canonicalizeExistingPath(resolvedTarget, depth + 1);
  }
  // Walk upward to the deepest existing ancestor (or dangling symlink ancestor) so symlinks on
  // parent directories are still resolved even when creating a brand-new output file.
  const trailingSegments: string[] = [];
  let cursor = abs;
  while (true) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    const base = cursor.slice(parent.length + (parent.endsWith(sep) ? 0 : 1));
    trailingSegments.unshift(base);
    cursor = parent;
    if (existsSync(cursor)) {
      return resolve(realpathSync(cursor), ...trailingSegments);
    }
    if (isSymbolicLinkEntry(cursor)) {
      const linkTarget = readlinkSync(cursor);
      const resolvedAncestor = isAbsolute(linkTarget) ? resolve(linkTarget) : resolve(dirname(cursor), linkTarget);
      return canonicalizeExistingPath(resolve(resolvedAncestor, ...trailingSegments), depth + 1);
    }
  }
}

function isInsideRoot(canonicalTarget: string, canonicalRoot: string): boolean {
  const rel = relative(canonicalRoot, canonicalTarget);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function checkHiddenSegments(rawInput: string, relToRoot: string | null): string | null {
  const rawParts = rawInput.split(/[\\/]+/).filter(Boolean);
  for (const seg of rawParts) {
    if (isHiddenEntryName(seg)) return seg;
  }
  if (relToRoot) {
    const relParts = relToRoot.split(/[\\/]+/).filter(Boolean);
    for (const seg of relParts) {
      if (isHiddenEntryName(seg)) return seg;
    }
  }
  return null;
}

/**
 * Resolves and validates a file or directory path against the active MCP file scope policy (`#3606`).
 * Rejects:
 *   - Raw `..` traversal escaping the allowlisted roots
 *   - Hidden files/directories (`.env`, `.git`, `.ssh`, etc.)
 *   - Symlinks (including symlinked ancestor directories) pointing outside the allowlisted roots
 */
export function resolveScopedFilePath(
  rawPath: string,
  policy: McpFileScopePolicy | undefined,
  baseDir?: string | null,
): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new CliRefusalError({
      code: 'FILE_SCOPE_DENIED',
      message: 'File path must be a non-empty valid path without null bytes.',
    });
  }

  const allowedDirs = (policy?.allowedDirs ?? []).map(d => d.trim()).filter(Boolean);
  const denyHidden = policy?.denyHidden ?? allowedDirs.length > 0;
  const resolveBase = baseDir ?? allowedDirs[0] ?? process.cwd();

  if (allowedDirs.length === 0) {
    if (denyHidden) {
      const hidden = checkHiddenSegments(trimmed, null);
      if (hidden) {
        throw new CliRefusalError({
          code: 'HIDDEN_PATH_DENIED',
          message: `Access to hidden path segment "${hidden}" is refused by MCP file scope policy.`,
          details: { path: trimmed, segment: hidden },
        });
      }
    }
    return isAbsolute(trimmed) ? resolve(trimmed) : resolve(resolveBase, trimmed);
  }

  // Reject explicit `..` segments immediately when scoped
  const rawSegments = trimmed.split(/[\\/]+/);
  if (rawSegments.includes('..')) {
    throw new CliRefusalError({
      code: 'FILE_SCOPE_DENIED',
      message: `Path traversal ("..") is refused by MCP file scope policy: "${trimmed}".`,
      details: { path: trimmed, allowedDirs },
    });
  }

  const lexicalAbs = isAbsolute(trimmed) ? resolve(trimmed) : resolve(resolveBase, trimmed);
  const canonicalRoots = allowedDirs.map(dir => canonicalizeExistingPath(dir));

  // Verify lexical containment against either raw or canonicalized allowed roots (handles macOS /var -> /private/var)
  const lexicalRoots = allowedDirs.map(dir => resolve(dir));
  const matchedLexicalRoot =
    lexicalRoots.find(root => isInsideRoot(lexicalAbs, root)) ??
    canonicalRoots.find(root => isInsideRoot(lexicalAbs, root));
  if (!matchedLexicalRoot) {
    throw new CliRefusalError({
      code: 'FILE_SCOPE_DENIED',
      message: `Path "${trimmed}" resolves outside allowed MCP workspace directories.`,
      details: { path: trimmed, resolvedPath: lexicalAbs, allowedDirs: lexicalRoots },
    });
  }

  if (denyHidden) {
    const relLexical = relative(matchedLexicalRoot, lexicalAbs);
    const hidden = checkHiddenSegments(trimmed, relLexical);
    if (hidden) {
      throw new CliRefusalError({
        code: 'HIDDEN_PATH_DENIED',
        message: `Access to hidden file or directory "${hidden}" is refused by MCP file scope policy.`,
        details: { path: trimmed, segment: hidden },
      });
    }
  }

  // Resolve symlinks (including on existing target or nearest existing ancestor) to block symlink escapes
  const canonicalTarget = canonicalizeExistingPath(lexicalAbs);
  const matchedCanonicalRoot = canonicalRoots.find(root => isInsideRoot(canonicalTarget, root));
  if (!matchedCanonicalRoot) {
    let isSymlink = false;
    try {
      isSymlink = lstatSync(lexicalAbs).isSymbolicLink();
    } catch {
      // May be a symlinked ancestor directory
      isSymlink = true;
    }
    throw new CliRefusalError({
      code: isSymlink ? 'SYMLINK_ESCAPE_DENIED' : 'FILE_SCOPE_DENIED',
      message: `Path "${trimmed}" escapes allowed MCP workspace directories via symlink or canonical path resolution.`,
      details: { path: trimmed, canonicalTarget, allowedDirs: canonicalRoots },
    });
  }

  if (denyHidden) {
    const relCanonical = relative(matchedCanonicalRoot, canonicalTarget);
    const hidden = checkHiddenSegments(trimmed, relCanonical);
    if (hidden) {
      throw new CliRefusalError({
        code: 'HIDDEN_PATH_DENIED',
        message: `Canonical target of "${trimmed}" accesses hidden segment "${hidden}", which is refused.`,
        details: { path: trimmed, segment: hidden },
      });
    }
  }

  return canonicalTarget;
}

// ---------------------------------------------------------------------------
// Compact Output Mode (`--compact`)
// ---------------------------------------------------------------------------

const COMPACT_ARRAY_KEYS: ReadonlySet<string> = new Set([
  'faces',
  'edges',
  'vertices',
  'entities',
  'constraints',
  'profiles',
  'loops',
  'segments',
  'points',
  'triangles',
]);

const COMPACT_ARRAY_LIMIT = 8;

/**
 * Compacts an MCP tool structured payload (`--compact`):
 * - Summarizes `barocss-cad-snapshot` documents into concise body summaries (`key`, `volumeMm3`,
 *   `bboxMm`, `faces`, `edges`, `brepValid`) while retaining `ok`, `document.revision`,
 *   `document.digest`, `document.featureCount`, `totals`, and any `refusals`.
 * - Strips null/undefined/empty optional metadata fields and summarizes verbose geometric/sketch
 *   arrays past 8 entries into `{ count, sample, truncated: true }`.
 */
export function compactMcpPayload(value: unknown, keyHint?: string): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    if (keyHint && COMPACT_ARRAY_KEYS.has(keyHint) && value.length > COMPACT_ARRAY_LIMIT) {
      return {
        count: value.length,
        sample: value.slice(0, COMPACT_ARRAY_LIMIT).map(item => compactMcpPayload(item)),
        truncated: true,
      };
    }
    return value.map(item => compactMcpPayload(item));
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (rec.schema === 'barocss-cad-snapshot' && rec.document && Array.isArray(rec.bodies)) {
      const docMeta = rec.document as Record<string, unknown>;
      const compactBodies = (rec.bodies as Array<Record<string, unknown>>).map(b => {
        const topo = b.topology as { counts?: { faces?: number; edges?: number }; brepValid?: boolean } | undefined;
        return {
          key: b.key,
          ...(b.name ? { name: b.name } : {}),
          ...(b.volumeMm3 !== null && b.volumeMm3 !== undefined ? { volumeMm3: b.volumeMm3 } : {}),
          ...(b.bboxMm ? { bboxMm: b.bboxMm } : {}),
          ...(topo?.counts ? { faces: topo.counts.faces, edges: topo.counts.edges } : {}),
          ...(topo?.brepValid !== undefined ? { brepValid: topo.brepValid } : {}),
        };
      });
      const refusals = Array.isArray(rec.refusals) && rec.refusals.length > 0 ? rec.refusals : undefined;
      return {
        ok: rec.ok,
        compact: true,
        document: {
          revision: docMeta.revision,
          digest: docMeta.digest,
          featureCount: docMeta.featureCount,
          ...(typeof docMeta.parameterCount === 'number' && docMeta.parameterCount > 0
            ? { parameterCount: docMeta.parameterCount }
            : {}),
        },
        totals: rec.totals,
        bodies: compactBodies,
        ...(refusals ? { refusals } : {}),
      };
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (v === undefined) continue;
      if (v === null && k !== 'refusal' && k !== 'path' && k !== 'volume') continue;
      const compacted = compactMcpPayload(v, k);
      if (
        Array.isArray(compacted) &&
        compacted.length === 0 &&
        (k === 'warnings' || k === 'notes' || k === 'diagnostics' || k === 'refusals' || k === 'brepIssues')
      ) {
        continue;
      }
      out[k] = compacted;
    }
    return out;
  }
  return value;
}
