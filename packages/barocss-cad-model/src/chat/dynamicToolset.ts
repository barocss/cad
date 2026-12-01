// Context-scoped dynamic tool schema binding (#916):
// Exposes exact parameter JSON Schemas directly for the active workspace mode's core frequent actions
// (eliminating `describe` round-trips), while keeping long-tail actions callable via compact group
// wrappers + `describe` within the 15k-char tool contract budget.
import type { StudioDoc } from '../engine/doc';
import type { ToolDefinition } from './api';
import type { JsonSchema } from './contract';
import { GROUPS, V1_OF, v1Call, v2Text } from './groups';
import { TOOLS } from './tools';

export type WorkspaceMode = 'model' | 'sketch' | 'drawing' | 'assembly';

export const WORKSPACE_MODES: readonly WorkspaceMode[] = ['model', 'sketch', 'drawing', 'assembly'] as const;

/** Tool definition character budget enforced across every workspace mode. */
export const DYNAMIC_TOOL_BUDGET_CHARS = 15_000;

/** Separator between group and action for directly bound dynamic tools (valid across Anthropic/Gemini/OpenAI). */
export const DIRECT_TOOL_SEPARATOR = '__';

/**
 * Core frequent `group.action` entries per workspace mode, ordered by priority.
 * Higher-priority actions are bound directly with full parameter JSON Schemas first;
 * if a tighter custom budget is requested, lower-priority entries fall back to their group wrapper + `describe`.
 */
export const MODE_CORE_ACTIONS: Readonly<Record<WorkspaceMode, readonly string[]>> = {
  model: [
    'model.run',
    'features.edit',
    'features.command',
    'features.parameters',
    'features.delete',
    'query.summary',
    'query.measure',
    'query.stability',
    'query.edit_fields',
    'query.render',
    'proposals.propose',
    'proposals.accept',
    'requirements.check',
  ],
  sketch: [
    'features.add',
    'features.edit',
    'features.command',
    'features.parameters',
    'query.summary',
    'query.edit_fields',
    'query.measure',
    'query.inspect',
    'requirements.drawing',
    'proposals.propose',
  ],
  drawing: [
    'drawing.dimensions',
    'drawing.issues',
    'drawing.stack',
    'drawing.tolerances',
    'drawing.auto',
    'drawing.fix',
    'drawing.accept',
    'proposals.propose',
    'proposals.list',
    'query.summary',
    'query.render',
  ],
  assembly: [
    'assembly.get',
    'assembly.add_part',
    'assembly.place',
    'assembly.add_mate',
    'assembly.edit_mate',
    'assembly.delete_mate',
    'assembly.delete_part',
    'assembly.snap',
    'assembly.motion_clearance',
    'proposals.propose',
    'proposals.accept',
    'proposals.list',
    'query.interference',
    'query.stability',
    'query.summary',
  ],
};

export interface DynamicToolsetOptions {
  /** Active workspace mode; if omitted, inferred from `doc` or defaults to `'model'`. */
  mode?: WorkspaceMode;
  /** Optional document used to infer workspace mode when `mode` is not explicitly provided. */
  doc?: StudioDoc;
  /** Maximum serialized JSON character budget for the returned `tools` list (default: 15,000). */
  budgetChars?: number;
}

export interface DynamicToolset {
  readonly mode: WorkspaceMode;
  readonly tools: ToolDefinition[];
  /** `group.action` identifiers bound directly with full parameter JSON Schemas (no `describe` needed). */
  readonly directActions: string[];
  /** `group.action` identifiers remaining behind compact group wrappers + `describe`. */
  readonly deferredActions: string[];
  /** Map from direct tool name (`features__edit`) to its canonical `group.action` (`features.edit`). */
  readonly directToolMap: Readonly<Record<string, string>>;
  /** Serialized character length of `tools`. */
  readonly chars: number;
  readonly budgetChars: number;
  /** Concise prompt addendum describing the active mode's directly bound tools. */
  readonly promptAddendum: string;
}

export interface ResolvedDynamicToolCall {
  readonly group: string;
  readonly action: string;
  readonly v1Name: string;
  /** Arguments formatted as a canonical v2 group call (`{ action, ...params }`). */
  readonly v2Args: Record<string, unknown>;
  /** Arguments formatted as the underlying v1 handler call (without `action`). */
  readonly v1Args: Record<string, unknown>;
  /** True when the caller invoked a directly bound `<group>__<action>` tool. */
  readonly isDirect: boolean;
}

const HANDLER_MAP = new Map<string, ToolDefinition>(TOOLS.map(t => [t.name, t]));

/** Returns true if a string is a valid workspace mode. */
export function isWorkspaceMode(value: unknown): value is WorkspaceMode {
  return value === 'model' || value === 'sketch' || value === 'drawing' || value === 'assembly';
}

/**
 * Infers the most relevant workspace mode from a StudioDoc when the caller does not specify one explicitly.
 */
export function inferWorkspaceMode(doc?: StudioDoc, explicit?: WorkspaceMode): WorkspaceMode {
  if (explicit && isWorkspaceMode(explicit)) return explicit;
  if (!doc) return 'model';
  if ((doc.instances?.length ?? 0) > 0 || (doc.mates?.length ?? 0) > 0) return 'assembly';
  const drawing = doc.drawing;
  if (drawing && ((drawing.dimensions?.length ?? 0) > 0 || (drawing.sheets?.length ?? 0) > 0)) return 'drawing';
  const last = doc.nodes.at(-1);
  if (last?.kind === 'sketch' && doc.nodes.length > 0) return 'sketch';
  return 'model';
}

/** Canonical direct tool name for a `group.action` pair (`model.run` keeps `model`; others become `group__action`). */
export function directToolName(group: string, action: string): string {
  return group === 'model' && action === 'run' ? 'model' : `${group}${DIRECT_TOOL_SEPARATOR}${action}`;
}

/**
 * Compacts a JSON Schema for token-efficient direct binding while preserving every structural
 * constraint (`type`, `properties`, `required`, `enum`, `const`, `items`, `anyOf`, `oneOf`,
 * `additionalProperties`, `pattern`, `minimum`, `maximum`, `minItems`, `maxItems`, `minLength`).
 * Verbose property prose descriptions are trimmed or omitted when `stripDescriptions` is true.
 */
function compactSchema(schema: unknown, stripDescriptions: boolean): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return {};
  const src = schema as JsonSchema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'description') {
      if (!stripDescriptions && typeof v === 'string') {
        const clean = v2Text(v).trim();
        if (clean.length <= 72) out.description = clean;
      }
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] = compactSchema(pv, stripDescriptions);
      }
      out.properties = props;
      continue;
    }
    if (k === 'items' && v && typeof v === 'object' && !Array.isArray(v)) {
      out.items = compactSchema(v, stripDescriptions);
      continue;
    }
    if ((k === 'anyOf' || k === 'oneOf') && Array.isArray(v)) {
      out[k] = v.map(item => compactSchema(item, stripDescriptions));
      continue;
    }
    if (k === 'additionalProperties' && v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = compactSchema(v, stripDescriptions);
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** Concise one-line description for a directly bound action tool. */
function directActionDescription(group: string, action: string, handler: ToolDefinition): string {
  const hint = GROUPS[group]?.actions[action]?.[1] ?? '';
  const firstSentence = v2Text(handler.description).split(/(?<=\.)\s+/)[0] ?? '';
  const concise = firstSentence.length <= 120 ? firstSentence : `${firstSentence.slice(0, 117)}...`;
  if (hint && concise.length + hint.length <= 160) return `${concise} (${hint})`;
  return concise || `${group}.${action}`;
}

function buildDirectTool(group: string, action: string, stripSchemaDescriptions: boolean): ToolDefinition | null {
  const entry = GROUPS[group]?.actions[action];
  if (!entry) return null;
  const handler = HANDLER_MAP.get(entry[0]);
  if (!handler) return null;
  return {
    name: directToolName(group, action),
    description: directActionDescription(group, action, handler),
    input_schema: compactSchema(handler.input_schema, stripSchemaDescriptions),
  };
}

function buildGroupWrapperTool(group: string, remainingActions: string[]): ToolDefinition {
  if (group === 'describe') {
    return {
      name: 'describe',
      description: 'Inspect schema/docs for deferred actions, commands, or feature kinds.',
      input_schema: {
        type: 'object',
        properties: {
          tool: { type: 'string' },
          action: { type: 'string' },
          command: { type: 'string' },
          feature: { type: 'string' },
        },
        additionalProperties: false,
      },
    };
  }
  if (group === 'model') {
    const handler = HANDLER_MAP.get('run_script')!;
    return {
      name: 'model',
      description: 'Run CAD script (source, dryRun?).',
      input_schema: compactSchema(handler.input_schema, true),
    };
  }
  const g = GROUPS[group];
  return {
    name: group,
    description: `${g.title} long-tail actions (use describe for schema): ${remainingActions.join(', ')}.`,
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: remainingActions } },
      required: ['action'],
    },
  };
}

function assembleToolset(
  mode: WorkspaceMode,
  directList: readonly string[],
  stripSchemaDescriptions: boolean,
): { tools: ToolDefinition[]; directActions: string[]; deferredActions: string[]; directToolMap: Record<string, string> } {
  const directSet = new Set(directList);
  const tools: ToolDefinition[] = [];
  const directActions: string[] = [];
  const deferredActions: string[] = [];
  const directToolMap: Record<string, string> = {};

  // 1. Add directly bound core action tools in priority order.
  for (const key of directList) {
    const [group, action] = key.split('.');
    const def = buildDirectTool(group, action, stripSchemaDescriptions);
    if (!def) continue;
    tools.push(def);
    directActions.push(key);
    directToolMap[def.name] = key;
  }

  // 2. Add compact group wrappers for every group that still has deferred (long-tail) actions, plus `describe`.
  const directNames = new Set(tools.map(t => t.name));
  for (const group of Object.keys(GROUPS)) {
    if (group === 'describe') {
      tools.push(buildGroupWrapperTool('describe', []));
      continue;
    }
    if (group === 'model') {
      if (!directNames.has('model')) {
        tools.push(buildGroupWrapperTool('model', ['run']));
        deferredActions.push('model.run');
      }
      continue;
    }
    const remaining = Object.keys(GROUPS[group].actions).filter(a => !directSet.has(`${group}.${a}`));
    if (remaining.length > 0) {
      tools.push(buildGroupWrapperTool(group, remaining));
      for (const a of remaining) deferredActions.push(`${group}.${a}`);
    }
  }

  return { tools, directActions, deferredActions, directToolMap };
}

/**
 * Builds a context-scoped dynamic toolset for the active workspace mode.
 * Core frequent actions for the active mode receive direct JSON Schema bindings (no `describe` round-trip),
 * while long-tail actions remain accessible via compact group wrappers + `describe`, strictly within `budgetChars`.
 */
export function buildDynamicToolset(options: DynamicToolsetOptions = {}): DynamicToolset {
  const mode = inferWorkspaceMode(options.doc, options.mode);
  const budgetChars = options.budgetChars ?? DYNAMIC_TOOL_BUDGET_CHARS;
  const candidates = [...MODE_CORE_ACTIONS[mode]];

  // First try keeping short property descriptions; if over budget, strip nested property descriptions.
  let chosen = assembleToolset(mode, candidates, false);
  let chars = JSON.stringify(chosen.tools).length;
  if (chars > budgetChars) {
    chosen = assembleToolset(mode, candidates, true);
    chars = JSON.stringify(chosen.tools).length;
  }

  // If still over budget (e.g., caller passed a tight custom budget), drop lowest-priority direct bindings gracefully.
  while (chars > budgetChars && candidates.length > 0) {
    candidates.pop();
    chosen = assembleToolset(mode, candidates, true);
    chars = JSON.stringify(chosen.tools).length;
  }

  const directNamesList = Object.keys(chosen.directToolMap).join(', ');
  const promptAddendum =
    `[Dynamic tool schemas active for "${mode}" mode: ${directNamesList} already expose their exact parameter schemas and can be called directly without calling describe first. Use group tools + describe only for long-tail actions.]`;

  return {
    mode,
    tools: chosen.tools,
    directActions: chosen.directActions,
    deferredActions: chosen.deferredActions,
    directToolMap: chosen.directToolMap,
    chars,
    budgetChars,
    promptAddendum,
  };
}

/**
 * Resolves a tool call made against either a dynamic direct tool (`features__edit`) or a standard
 * v2 group tool (`features` with `{ action: 'edit', ... }`) into canonical `(group, action, v1Name, v2Args, v1Args)`.
 * Returns `null` for `describe` or unrecognized tool names.
 */
export function resolveDynamicToolCall(name: string, input: unknown): ResolvedDynamicToolCall | null {
  const raw = input && typeof input === 'object' && !Array.isArray(input)
    ? { ...(input as Record<string, unknown>) }
    : {};

  const sep = name.indexOf(DIRECT_TOOL_SEPARATOR);
  if (sep > 0) {
    const group = name.slice(0, sep);
    const action = name.slice(sep + DIRECT_TOOL_SEPARATOR.length);
    const v1Name = V1_OF.get(`${group}.${action}`);
    if (!v1Name) return null;
    const v1Args = { ...raw };
    delete v1Args.action;
    return {
      group,
      action,
      v1Name,
      v2Args: { ...v1Args, action },
      v1Args,
      isDirect: true,
    };
  }

  if (name === 'describe' || !(name in GROUPS)) return null;
  const resolved = v1Call(name, raw);
  if (!resolved || 'error' in resolved) return null;
  const g = GROUPS[name];
  const actions = Object.keys(g.actions);
  const action = raw.action === undefined && actions.length === 1 ? actions[0] : String(raw.action);
  return {
    group: name,
    action,
    v1Name: resolved.name,
    v2Args: { ...resolved.args, action },
    v1Args: resolved.args,
    isDirect: name === 'model',
  };
}
