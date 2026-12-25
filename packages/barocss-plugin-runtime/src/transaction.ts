/**
 * Atomic Scratch Transaction & Single-Undo Adoption for Sandboxed WASM Plugins (#3873).
 *
 * Bridges `@barocss/cad/plugin`'s sandboxed WASM runtime onto `StudioDoc` and `CommandStack`:
 * - Clones `StudioDoc` into an isolated scratch copy before running guest WASM code.
 * - Exposes the unified CAD command surface (`commands.run`) gated by approved `commandGroups`
 *   and `allowedDirs` (never introducing a separate privileged plugin model API).
 * - Poisons and discards the scratch session on any denied host call, budget trap, or new
 *   evaluation failure across added/modified non-suppressed features.
 * - Adopts the validated scratch document in **one single atomic Undo step** via `pushSnapshot`.
 */
import { WasmPluginError } from './wasm-bytecode.js';
import {
  defaultCommandGroupOf,
  executeWasmPlugin,
  type WasmHostCommandResult,
  type WasmPluginApprovalStore,
  type WasmPluginExecutionResult,
} from './wasm-sandbox.js';
import {
  currentDoc,
  isBuiltinNodeKind,
  pushSnapshot,
  type CommandStackState,
  type ModelNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { evaluateDoc, type EvalResult } from '@barocss/cad-model/engine';

export interface WasmPluginTransactionOptions {
  /** Optional safe file reader for approved `file:read` commands (already containment-checked against `allowedDirs`). */
  readonly readAllowedFile?: (relativePath: string) => string;
  /** Optional custom command-group classifier (defaults to `defaultCommandGroupOf`). */
  readonly commandGroupOf?: (command: string) => string | null;
  /** Optional Undo step label override. */
  readonly undoLabel?: string;
  /** Optional `memory.grow` OOM policy (`'trap'` default, or `'return_neg1'` for spec `-1` allocator probes). */
  readonly memoryGrowPolicy?: 'trap' | 'return_neg1';
}

export interface WasmPluginTransactionRequest {
  readonly pluginId: string;
  readonly entryId: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly archiveBytes: Uint8Array;
}

export interface WasmPluginTransactionSuccess {
  readonly ok: true;
  readonly adopted: true;
  readonly doc: StudioDoc;
  readonly stack?: CommandStackState<StudioDoc>;
  readonly execution: WasmPluginExecutionResult;
  readonly evaluation: Extract<EvalResult, { ok: true }>;
  readonly addedNodes: number;
  readonly modifiedNodes: number;
  readonly bodyCount: number;
}

export interface WasmPluginTransactionFailure {
  readonly ok: false;
  readonly adopted: false;
  readonly doc: StudioDoc;
  readonly stack?: CommandStackState<StudioDoc>;
  readonly error: WasmPluginError;
}

export type WasmPluginTransactionResult =
  | WasmPluginTransactionSuccess
  | WasmPluginTransactionFailure;

function cloneDocForScratch(doc: StudioDoc): StudioDoc {
  return JSON.parse(JSON.stringify(doc)) as StudioDoc;
}

function nextFeatureId(doc: StudioDoc): string {
  const existingIds = new Set(
    doc.nodes.map(node => node.id).filter((id): id is string => typeof id === 'string'),
  );
  let n = typeof doc.nextId === 'number' && Number.isInteger(doc.nextId) && doc.nextId > 0
    ? doc.nextId
    : doc.nodes.length + 1;
  while (existingIds.has(`n${n}`)) n++;
  doc.nextId = n + 1;
  return `n${n}`;
}

function asFiniteNumber(v: unknown, fallback?: number): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (fallback !== undefined) return fallback;
  return null;
}

const FORBIDDEN_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SKETCH_NODE_KINDS: ReadonlySet<string> = new Set([
  'sketch',
  'driven-sketch',
  'rounded-rectangle-inset',
  'skeleton',
]);

const BOOLEAN_NODE_KINDS: ReadonlySet<string> = new Set([
  'union',
  'difference',
  'intersect',
]);

function requiredGroupForNodeKind(kind: string): string | null {
  if (!isBuiltinNodeKind(kind)) return null;
  if (SKETCH_NODE_KINDS.has(kind)) return 'sketch';
  if (BOOLEAN_NODE_KINDS.has(kind)) return 'boolean';
  return 'feature';
}

function hasForbiddenKeys(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth > 32) return true;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasForbiddenKeys(item, depth + 1)) return true;
    }
    return false;
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_PROP_KEYS.has(key)) return true;
    if (hasForbiddenKeys(obj[key], depth + 1)) return true;
  }
  return false;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

/**
 * Executes a single unified host command against the isolated scratch `StudioDoc`.
 */
function applyScratchCommand(
  scratch: StudioDoc,
  command: string,
  args: Readonly<Record<string, unknown>>,
  options: WasmPluginTransactionOptions,
  modifiedIndices: Set<number>,
  grantedCommandGroups: ReadonlySet<string>,
): WasmHostCommandResult {
  if (hasForbiddenKeys(args)) {
    return {
      ok: false,
      refusal: { code: 'VALUE', message: `${command} arguments contain forbidden prototype key.` },
    };
  }

  switch (command) {
    case 'set_param': {
      const name = asString(args.name);
      const value = asFiniteNumber(args.value);
      if (!name || value === null || FORBIDDEN_PROP_KEYS.has(name)) {
        return { ok: false, refusal: { code: 'VALUE', message: 'set_param requires a safe `name` (string) and finite `value` (number).' } };
      }
      scratch.parameters = { ...scratch.parameters, [name]: value };
      return { ok: true, data: { name, value } };
    }

    case 'delete_param': {
      const name = asString(args.name);
      if (!name || FORBIDDEN_PROP_KEYS.has(name)) {
        return { ok: false, refusal: { code: 'VALUE', message: 'delete_param requires a safe `name` (string).' } };
      }
      const next = { ...scratch.parameters };
      delete next[name];
      scratch.parameters = next;
      return { ok: true, data: { deleted: name } };
    }

    case 'get_params': {
      return { ok: true, data: { parameters: { ...scratch.parameters } } };
    }

    case 'list_nodes': {
      return {
        ok: true,
        data: {
          count: scratch.nodes.length,
          nodes: scratch.nodes.map((n, index) => ({
            index,
            id: n.id ?? null,
            kind: n.kind,
            name: (n as { name?: string }).name ?? null,
            suppressed: Boolean(n.suppressed),
          })),
        },
      };
    }

    case 'inspect_bodies': {
      const ev = evaluateDoc(scratch, 0, 8, false);
      if (!ev.ok) {
        return { ok: false, refusal: { code: 'EVALUATION_FAILED', message: ev.error.title || ev.error.detail } };
      }
      return {
        ok: true,
        data: {
          bodyCount: ev.bodies.length,
          bodies: ev.bodies.map(b => ({ key: b.key, volumeMm3: b.volume })),
        },
      };
    }

    case 'add_sketch': {
      const rawShape = args.shape && typeof args.shape === 'object' && !Array.isArray(args.shape)
        ? (args.shape as Record<string, unknown>)
        : null;
      const profile = asString(args.profile) ?? (rawShape ? asString(rawShape.kind ?? rawShape.profile) : null);
      if (!profile) {
        return { ok: false, refusal: { code: 'VALUE', message: 'add_sketch requires `profile` (e.g. "rectangle" | "circle") or `shape.kind`.' } };
      }
      const id = nextFeatureId(scratch);
      const node: Record<string, unknown> = {
        ...(rawShape ?? {}),
        ...args,
        id,
        kind: 'sketch',
        profile,
      };
      delete node.shape;
      if (node.plane === 'xy') delete node.plane; // XY is default StudioDoc plane
      const index = scratch.nodes.length;
      scratch.nodes.push(node as unknown as ModelNode);
      modifiedIndices.add(index);
      return { ok: true, data: { index, id, kind: 'sketch' } };
    }

    case 'add_extrude': {
      const sketchIdx = args.sketch;
      const height = args.height ?? args.depth;
      if (typeof sketchIdx !== 'number' || !Number.isInteger(sketchIdx) || sketchIdx < 0 || sketchIdx >= scratch.nodes.length) {
        return { ok: false, refusal: { code: 'VALUE', message: 'add_extrude requires a valid integer `sketch` node index.' } };
      }
      if (height === undefined || height === null) {
        return { ok: false, refusal: { code: 'VALUE', message: 'add_extrude requires `height` (or `depth`).' } };
      }
      const id = nextFeatureId(scratch);
      const op = typeof args.op === 'string' ? args.op : 'new';
      const node: Record<string, unknown> = {
        id,
        kind: 'extrude',
        sketch: sketchIdx,
        height,
        op,
        ...(args.from !== undefined ? { from: args.from } : {}),
        ...(args.symmetric === true ? { symmetric: true } : {}),
        ...(args.target !== undefined ? { target: args.target } : {}),
        ...(asString(args.name) ? { name: asString(args.name) } : {}),
      };
      const index = scratch.nodes.length;
      scratch.nodes.push(node as unknown as ModelNode);
      modifiedIndices.add(index);
      return { ok: true, data: { index, id, kind: 'extrude' } };
    }

    case 'add_fillet':
    case 'add_chamfer': {
      const kind = command === 'add_fillet' ? 'fillet' : 'chamfer';
      const sizeKey = kind === 'fillet' ? 'radius' : 'distance';
      const size = args[sizeKey] ?? args.radius ?? args.distance;
      if (args.target === undefined || size === undefined) {
        return { ok: false, refusal: { code: 'VALUE', message: `${command} requires \`target\` and \`${sizeKey}\`.` } };
      }
      const id = nextFeatureId(scratch);
      const node: Record<string, unknown> = {
        id,
        kind,
        target: args.target,
        [sizeKey]: size,
        ...(Array.isArray(args.edges) ? { edges: args.edges } : {}),
        ...(asString(args.name) ? { name: asString(args.name) } : {}),
      };
      const index = scratch.nodes.length;
      scratch.nodes.push(node as unknown as ModelNode);
      modifiedIndices.add(index);
      return { ok: true, data: { index, id, kind } };
    }

    case 'add_translate': {
      const by = args.by;
      if (args.target === undefined || !Array.isArray(by) || by.length !== 3) {
        return { ok: false, refusal: { code: 'VALUE', message: 'add_translate requires `target` and `by` ([x, y, z]).' } };
      }
      const id = nextFeatureId(scratch);
      const node: Record<string, unknown> = {
        id,
        kind: 'translate',
        target: args.target,
        by,
        ...(asString(args.name) ? { name: asString(args.name) } : {}),
      };
      const index = scratch.nodes.length;
      scratch.nodes.push(node as unknown as ModelNode);
      modifiedIndices.add(index);
      return { ok: true, data: { index, id, kind: 'translate' } };
    }

    case 'add_rotate': {
      if (args.target === undefined || args.axis === undefined || args.angle === undefined) {
        return { ok: false, refusal: { code: 'VALUE', message: 'add_rotate requires `target`, `axis`, and `angle`.' } };
      }
      const id = nextFeatureId(scratch);
      const node: Record<string, unknown> = {
        id,
        kind: 'rotate',
        target: args.target,
        axis: args.axis,
        angle: args.angle,
        ...(asString(args.name) ? { name: asString(args.name) } : {}),
      };
      const index = scratch.nodes.length;
      scratch.nodes.push(node as unknown as ModelNode);
      modifiedIndices.add(index);
      return { ok: true, data: { index, id, kind: 'rotate' } };
    }

    case 'add_union':
    case 'add_difference':
    case 'add_intersect': {
      const kind = command.slice('add_'.length);
      if (args.a === undefined || args.b === undefined) {
        return { ok: false, refusal: { code: 'VALUE', message: `${command} requires \`a\` and \`b\` body references.` } };
      }
      const id = nextFeatureId(scratch);
      const node: Record<string, unknown> = {
        id,
        kind,
        a: args.a,
        b: args.b,
        ...(asString(args.name) ? { name: asString(args.name) } : {}),
      };
      const index = scratch.nodes.length;
      scratch.nodes.push(node as unknown as ModelNode);
      modifiedIndices.add(index);
      return { ok: true, data: { index, id, kind } };
    }

    case 'add_node': {
      const rawNode = args.node;
      if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
        return { ok: false, refusal: { code: 'VALUE', message: 'add_node requires a `node` object with a `kind`.' } };
      }
      const rec = rawNode as Record<string, unknown>;
      if (typeof rec.kind !== 'string' || !rec.kind || rec.kind !== rec.kind.trim()) {
        return { ok: false, refusal: { code: 'VALUE', message: 'add_node `node.kind` must be a non-empty canonical string.' } };
      }
      const requiredGroup = requiredGroupForNodeKind(rec.kind);
      if (!requiredGroup) {
        return {
          ok: false,
          refusal: { code: 'VALUE', message: `add_node does not allow unsupported node kind "${rec.kind}".` },
        };
      }
      if (!grantedCommandGroups.has(requiredGroup)) {
        return {
          ok: false,
          refusal: {
            code: 'MISSING_PERMISSION',
            message: `add_node for kind "${rec.kind}" requires permission group "${requiredGroup}".`,
          },
        };
      }
      const id = nextFeatureId(scratch);
      const index = scratch.nodes.length;
      scratch.nodes.push({ ...rec, id, kind: rec.kind } as unknown as ModelNode);
      modifiedIndices.add(index);
      return { ok: true, data: { index, id, kind: rec.kind } };
    }

    case 'update_node': {
      const idx = args.index;
      const patch = args.patch;
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= scratch.nodes.length) {
        return { ok: false, refusal: { code: 'VALUE', message: 'update_node requires a valid node `index`.' } };
      }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, refusal: { code: 'VALUE', message: 'update_node requires a `patch` object.' } };
      }
      const patchObj = patch as Record<string, unknown>;
      const existing = scratch.nodes[idx] as unknown as Record<string, unknown>;
      const existingKind = typeof existing.kind === 'string' ? existing.kind : '';
      const requiredGroup = requiredGroupForNodeKind(existingKind);
      if (!requiredGroup) {
        return {
          ok: false,
          refusal: { code: 'VALUE', message: `update_node cannot modify unsupported node kind "${existingKind}".` },
        };
      }
      if (!grantedCommandGroups.has(requiredGroup)) {
        return {
          ok: false,
          refusal: {
            code: 'MISSING_PERMISSION',
            message: `update_node on kind "${existingKind}" requires permission group "${requiredGroup}".`,
          },
        };
      }
      if ('kind' in patchObj && patchObj.kind !== existingKind) {
        return {
          ok: false,
          refusal: {
            code: 'VALUE',
            message: `update_node cannot change node kind from "${existingKind}" to "${String(patchObj.kind)}".`,
          },
        };
      }
      scratch.nodes[idx] = { ...existing, ...patchObj, id: existing.id, kind: existingKind } as unknown as ModelNode;
      modifiedIndices.add(idx);
      return { ok: true, data: { index: idx, id: existing.id ?? null } };
    }

    case 'suppress_node': {
      const idx = args.index;
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= scratch.nodes.length) {
        return { ok: false, refusal: { code: 'VALUE', message: 'suppress_node requires a valid node `index`.' } };
      }
      const existing = scratch.nodes[idx] as unknown as Record<string, unknown>;
      const existingKind = typeof existing.kind === 'string' ? existing.kind : '';
      const requiredGroup = requiredGroupForNodeKind(existingKind);
      if (!requiredGroup) {
        return {
          ok: false,
          refusal: { code: 'VALUE', message: `suppress_node cannot modify unsupported node kind "${existingKind}".` },
        };
      }
      if (!grantedCommandGroups.has(requiredGroup)) {
        return {
          ok: false,
          refusal: {
            code: 'MISSING_PERMISSION',
            message: `suppress_node on kind "${existingKind}" requires permission group "${requiredGroup}".`,
          },
        };
      }
      const suppressed = args.suppressed !== false;
      scratch.nodes[idx] = { ...existing, suppressed } as unknown as ModelNode;
      modifiedIndices.add(idx);
      return { ok: true, data: { index: idx, suppressed } };
    }

    case 'read_file': {
      const targetPath = asString(args.path);
      if (!targetPath) {
        return { ok: false, refusal: { code: 'VALUE', message: 'read_file requires a relative `path` string.' } };
      }
      if (!options.readAllowedFile) {
        return { ok: false, refusal: { code: 'PATH_DENIED', message: 'Host has no file reader configured for plugin file:read.' } };
      }
      try {
        const content = options.readAllowedFile(targetPath);
        return { ok: true, data: { path: targetPath, content } };
      } catch (err) {
        return {
          ok: false,
          refusal: { code: 'PATH_DENIED', message: err instanceof Error ? err.message : String(err) },
        };
      }
    }

    default:
      return { ok: false, refusal: { code: 'UNKNOWN_COMMAND', message: `Unsupported plugin command "${command}".` } };
  }
}

/**
 * Executes an approved WASM plugin in an isolated scratch copy of `doc` (or `CommandStackState`),
 * verifies zero poisoned host calls and clean evaluation of all added/modified non-suppressed
 * features, and adopts the result as a **single atomic Undo step**.
 */
export async function runWasmPluginTransaction(
  docOrStack: StudioDoc | CommandStackState<StudioDoc>,
  store: WasmPluginApprovalStore,
  request: WasmPluginTransactionRequest,
  options: WasmPluginTransactionOptions = {},
): Promise<WasmPluginTransactionResult> {
  const isStack = 'present' in docOrStack && 'past' in docOrStack && 'future' in docOrStack;
  const originalStack = isStack ? docOrStack : undefined;
  const originalDoc: StudioDoc = isStack ? currentDoc(docOrStack) : docOrStack;

  const originalNodeCount = originalDoc.nodes.length;
  const scratchDoc = cloneDocForScratch(originalDoc);
  const modifiedIndices = new Set<number>();

  let execution: WasmPluginExecutionResult;
  try {
    execution = await executeWasmPlugin(store, {
      pluginId: request.pluginId,
      entryId: request.entryId,
      ...(request.input ? { input: request.input } : {}),
      archiveBytes: request.archiveBytes,
      commandGroupOf: options.commandGroupOf ?? defaultCommandGroupOf,
      ...(options.memoryGrowPolicy ? { memoryGrowPolicy: options.memoryGrowPolicy } : {}),
      runCommand: (command, args, context) =>
        applyScratchCommand(
          scratchDoc,
          command,
          args,
          options,
          modifiedIndices,
          context?.grantedCommandGroups ?? new Set<string>(),
        ),
    });
  } catch (err) {
    const pluginErr = err instanceof WasmPluginError
      ? err
      : new WasmPluginError('wasm_trap', err instanceof Error ? err.message : String(err));
    return Object.freeze({
      ok: false,
      adopted: false,
      doc: originalDoc,
      ...(originalStack ? { stack: originalStack } : {}),
      error: pluginErr,
    });
  }

  // Post-execution evaluation gate: every added/modified non-suppressed feature must evaluate cleanly!
  const touchedNonSuppressed = Array.from(modifiedIndices).filter(idx => !scratchDoc.nodes[idx]?.suppressed);
  const evalResult = evaluateDoc(scratchDoc, 0, 8, false);
  if (!evalResult.ok) {
    const failedErr = new WasmPluginError(
      'evaluation_failed',
      `Sandboxed WASM plugin produced invalid geometry/features (${evalResult.error.title || evalResult.error.detail}); scratch transaction rolled back without modifying document.`,
      {
        pluginId: request.pluginId,
        entryId: request.entryId,
        featureError: evalResult.error,
        touchedNonSuppressedCount: touchedNonSuppressed.length,
      },
    );
    return Object.freeze({
      ok: false,
      adopted: false,
      doc: originalDoc,
      ...(originalStack ? { stack: originalStack } : {}),
      error: failedErr,
    });
  }

  const addedNodes = Math.max(0, scratchDoc.nodes.length - originalNodeCount);
  const modifiedNodes = Array.from(modifiedIndices).filter(idx => idx < originalNodeCount).length;

  let nextStack: CommandStackState<StudioDoc> | undefined;
  if (originalStack) {
    const record = store.get(request.pluginId);
    const label = options.undoLabel ?? `WASM Plugin: ${record?.name ?? request.pluginId} (${request.entryId})`;
    nextStack = pushSnapshot(originalStack, scratchDoc, label, {
      pluginId: request.pluginId,
      entryId: request.entryId,
      approvalHash: execution.approvalHash,
      archiveHash: execution.archiveHash,
      addedNodes,
      modifiedNodes,
      commandCalls: execution.metrics.commandCalls,
    });
  }

  return Object.freeze({
    ok: true,
    adopted: true,
    doc: scratchDoc,
    ...(nextStack ? { stack: nextStack } : {}),
    execution,
    evaluation: evalResult,
    addedNodes,
    modifiedNodes,
    bodyCount: evalResult.bodies.length,
  });
}
