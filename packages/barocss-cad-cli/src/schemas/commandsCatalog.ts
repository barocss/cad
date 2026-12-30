import { commands, type Command, type Ctx, type Field } from '@barocss/cad-model/app/commands';
import {
  CHAT_COMMANDS,
  COMMAND_DOCS,
  TOOLS,
  TOOLS_V2,
  annotationsOf,
  coreToolJsonSchemas,
  outputSchemaOf,
  type JsonSchema,
  type ToolAnnotations,
} from '@barocss/cad-agent/schemas';
import { cadCommandRegistry, type CadCommandMetadata } from '@barocss/cad-model/commands/commandRegistry';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import type { StructuredMcpToolSpec } from './shared.ts';

function fieldToSchema(field: Field, docText?: string): Record<string, unknown> {
  const base: Record<string, unknown> = {
    'x-label': field.label,
    'x-kind': field.kind,
    ...(docText ? { description: docText } : {}),
  };
  if (field.kind === 'choice') {
    return {
      type: 'string',
      enum: field.options.map(o => o.value),
      'x-options': field.options,
      ...base,
    };
  }
  if (field.kind === 'text' || field.kind === 'file') {
    return {
      type: 'string',
      maxLength: field.maxLength,
      ...(field.kind === 'file' ? { 'x-accept': field.accept } : {}),
      ...base,
    };
  }
  return {
    type: field.kind === 'count' ? 'integer' : 'number',
    ...(field.min !== undefined ? { minimum: field.min } : {}),
    ...(field.max !== undefined ? { maximum: field.max } : {}),
    ...(field.step !== undefined ? { 'x-step': field.step } : {}),
    ...(field.kind === 'mm' || field.kind === 'deg' ? { 'x-unit': field.kind } : {}),
    ...base,
  };
}

function commandSchemaEntry(cmd: Command, ctx: Ctx) {
  let defaults: Record<string, unknown> = {};
  let fields: readonly Field[] = [];
  try {
    defaults = cmd.defaults ? { ...cmd.defaults(ctx) } : {};
  } catch {
    defaults = {};
  }
  try {
    fields = cmd.fields ? cmd.fields(ctx, defaults as Record<string, number | string>) : [];
  } catch {
    fields = [];
  }

  const docs = COMMAND_DOCS[cmd.id];
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    properties[field.key] = fieldToSchema(field, docs?.values[field.key]);
  }
  if (docs?.values) {
    for (const [k, desc] of Object.entries(docs.values)) {
      if (!Object.hasOwn(properties, k)) {
        properties[k] = { type: ['number', 'string', 'boolean'], description: desc };
      }
    }
  }

  return {
    id: cmd.id,
    label: cmd.label,
    group: cmd.group,
    kind: cmd.action ? 'ui-action' : 'modeling',
    chatSupported: CHAT_COMMANDS.includes(cmd.id),
    ...(cmd.hint ? { hint: cmd.hint } : {}),
    ...(docs?.selection ? { selectionRequirement: docs.selection } : {}),
    ...(Object.keys(defaults).length ? { defaults } : {}),
    inputSchema: {
      type: 'object',
      properties,
      additionalProperties: true,
    },
  };
}

export interface CommandSchemasCatalog {
  schema: 'barocss-cad-commands-schemas';
  version: 1;
  jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema';
  modelingCommands: ReturnType<typeof commandSchemaEntry>[];
  agentGroups: Array<{
    name: string;
    description: string;
    actions: string[];
    inputSchema: Record<string, unknown>;
    annotations: ToolAnnotations;
  }>;
  agentActions: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    outputSchema?: JsonSchema;
    annotations: ToolAnnotations;
  }>;
  coreZodSchemas: ReturnType<typeof coreToolJsonSchemas>;
  registeredCommands: readonly CadCommandMetadata[];
  mcpStructuredTools: readonly StructuredMcpToolSpec[];
  cliCommands: readonly Record<string, unknown>[];
}

/** Builds machine-readable JSON Schemas for all modeling, assembly, inspection, and MCP commands. */
export function buildCommandsSchemasWithTools(
  structuredTools: readonly StructuredMcpToolSpec[],
  filter?: { group?: string; id?: string },
): CommandSchemasCatalog {
  const emptyCtx: Ctx = {
    doc: emptyDoc(),
    bodies: [],
    selection: { faces: [], edges: [], bodies: [] },
  };

  let modelingCommands = commands.map(cmd => commandSchemaEntry(cmd, emptyCtx));
  let agentGroups = TOOLS_V2.map(tool => ({
    name: tool.name,
    description: tool.description,
    actions: Object.keys(((tool.input_schema as Record<string, unknown>).properties as Record<string, { enum?: string[] }> | undefined)?.action?.enum ? {} : {}),
    actionEnum: ((tool.input_schema as Record<string, unknown>).properties as Record<string, { enum?: string[] }> | undefined)?.action?.enum ?? [],
    inputSchema: tool.input_schema,
    annotations: annotationsOf(tool.name),
  })).map(({ actionEnum, ...rest }) => ({ ...rest, actions: actionEnum }));

  let agentActions = TOOLS.map(tool => {
    const out = outputSchemaOf(tool.name);
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.input_schema,
      ...(out ? { outputSchema: out } : {}),
      annotations: annotationsOf(tool.name),
    };
  });

  let mcpStructuredTools: readonly StructuredMcpToolSpec[] = structuredTools;

  if (filter?.group) {
    const g = filter.group.toLowerCase();
    modelingCommands = modelingCommands.filter(c => c.group.toLowerCase() === g);
    agentGroups = agentGroups.filter(gr => gr.name.toLowerCase() === g);
    if (g !== 'mcp') {
      mcpStructuredTools = [];
    }
  }
  if (filter?.id) {
    const target = filter.id;
    modelingCommands = modelingCommands.filter(c => c.id === target);
    agentGroups = agentGroups.filter(gr => gr.name === target || gr.actions.includes(target));
    agentActions = agentActions.filter(a => a.name === target);
    mcpStructuredTools = mcpStructuredTools.filter(t => t.name === target);
  }

  const cliCommands = [
    {
      name: 'check',
      usage: 'barocss-cad check <file.bcad> [--strict] [--design-rules] [--design-rules-config <rules.json>] [--tolerance-stack <mm>]',
      description: 'Strict B-rep validity, drawing, assembly solve/interference, specification requirement, optional deterministic assembly design-rules (disassembly/interlock, DOF/over-constraint, tolerance interference, fastener access, state carryover), and 5-state evidence check.',
      exitCodes: { 0: 'All checks passed', 1: 'Refused / B-rep / drawing / assembly / design-rules error / strict NOT_RUN', 2: 'Usage error', 3: 'Hard requirement failed' },
    },
    {
      name: 'compare-bodies',
      usage: 'barocss-cad compare-bodies <fileA.bcad|step> <fileB.bcad|step> [--body-a <key>] [--body-b <key>] [--tolerance <mm>] [--spacing <mm>] [--max-points <n>] [--no-boolean-volume] [--out <path>]',
      description: 'Surface-sampling 3D B-Rep body comparison with bidirectional deviation metrics, connected onlyInA/onlyInB regions, and honest boolean volume provenance.',
    },
    {
      name: 'mesh-check',
      usage: 'barocss-cad mesh-check <file.stl|obj> [--unit mm|cm|m|in] [--strict] [--out <report.json>]',
      description: 'Diagnose an external STL or OBJ triangle mesh file for topological and hygiene defects with CI/agent exit-code gating.',
      exitCodes: { 0: 'Mesh passed inspection', 1: 'Mesh defects found or invalid file', 2: 'Usage error' },
    },
    {
      name: 'mesh-repair',
      usage: 'barocss-cad mesh-repair <file.stl|obj> --out <repaired.stl|obj> [--unit mm|cm|m|in] [--strict] [--no-weld] [--no-degenerate] [--no-fins] [--no-orient] [--no-fill] [--no-floaters]',
      description: 'Repair an external STL or OBJ mesh file into a separate output file and re-diagnose post-repair defects.',
      exitCodes: { 0: 'Repaired mesh passed re-diagnosis', 1: 'Unrepairable/remaining defects or refusal', 2: 'Usage error' },
    },
    {
      name: 'mesh-quad-gate',
      usage: 'barocss-cad mesh-quad-gate <file.stl|obj> [--unit mm|cm|m|in] [--auto-repair] [--out <quad.obj>] [--weld-distance <mm>] [--max-dihedral-deg <deg>]',
      description: 'Run the pre-quad-conversion mesh quality gate with blocking vs warning defect separation, optional non-destructive auto-repair + re-diagnosis, and quad conversion quality metrics.',
      exitCodes: { 0: 'Gate passed and quad conversion completed', 1: 'Blocked by mesh defects or refusal', 2: 'Usage error' },
    },
    {
      name: 'pcb',
      usage: 'barocss-cad pcb <import|fit-check|diff> <args...> [--out <path>]',
      description: 'Import KiCad .kicad_pcb boards into StudioDoc, run enclosure fit checks with untested separation, and diff PCB revisions.',
      exitCodes: { 0: 'PCB command completed', 1: 'Refusal or fit failure', 2: 'Usage error' },
    },
    {
      name: 'ticket',
      usage: 'barocss-cad ticket <issue|list|get|template|start|collect|verdict|overdue|expire|cancel> <file.bcad> [options]',
      description: 'Issue safety-checked physical operator tickets pinned to design revisions, collect human measurements (CLI flags or JSON file), and evaluate deterministic verdicts and unified traces.',
      exitCodes: { 0: 'Ticket operation succeeded (or verdict passed)', 1: 'Safety refusal, invalid transition, failed/out-of-tolerance verdict, or error', 2: 'Usage error' },
    },
    {
      name: 'assembly',
      usage: 'barocss-cad assembly <list|check-interference|joint-reach|bom|explode|export> <doc.bcad> [--min-clearance <mm>] [--target <x,y,z>] [--format <fmt>] [--strict] [--out <path>]',
      description: 'Evaluate B-Rep assembly occurrences, 3-state interference/clearance (PASS/FAIL/NOT_RUN), kinematic reach, BOM, and STEP AP242/robot exports.',
      exitCodes: { 0: 'Assembly probe completed without failure', 1: 'Refusal, unbound evaluator, interference FAIL, or strict NOT_RUN', 2: 'Usage error' },
    },
    {
      name: 'robot-sequence',
      usage: 'barocss-cad robot-sequence <declare|verify> <doc.bcad> [--sequence <seq.json>] [--sequence-id <id>] [--workcell <workcell.json>] [--samples <n>] [--out <path>]',
      description: 'Declare and kinematically verify multi-robot cooperative task sequences with rigid grasp tracking, sync checks, and swept mesh interference verdicts.',
      exitCodes: { 0: 'Sequence declared or verified PASS', 1: 'Sequence verification FAIL or refusal', 2: 'Usage error' },
    },
    {
      name: 'continuum',
      usage: 'barocss-cad continuum <fk|ik|interference|export> <doc.bcad|json> [--tensions <json>] [--displacements <json>] [--spool-angles <json>] [--target <x,y,z>] [--rotation <rx,ry,rz>] [--obstacles <json>] [--format urdf|mjcf|sdf|usd]',
      description: 'Query tendon-driven or flexure continuum mechanism FK, IK, bent-pose self/environment interference, or honest simulation export (MJCF/URDF/SDF/USD).',
      exitCodes: { 0: 'Continuum query succeeded within limits (or clear)', 1: 'Limit violation, interference detected, unreachable IK, or invalid spec', 2: 'Usage error' },
    },
    {
      name: 'export',
      usage: 'barocss-cad export <file.bcad> --format step|stl|glb|svg|dxf|pdf --out <path>',
      description: 'Export evaluated part, assembly, or drawing to deterministic file formats.',
    },
    {
      name: 'export-snapshot',
      usage: 'barocss-cad export-snapshot <file.bcad>',
      description: 'Emit deterministic typed JSON geometry snapshot with per-body volume, area, bbox, topology, hashes, and refusals.',
    },
    {
      name: 'export-script',
      usage: 'barocss-cad export-script <file.bcad> [--format json|js|cli] [--out <path>] [--no-commands]',
      description: 'Export parameters, sketches, features, materials, and assembly hierarchy into a deterministic replayable script.',
    },
    {
      name: 'replay-script',
      usage: 'barocss-cad replay-script <script.json|script.js|-> [-o <out.bcad>] [--doc <base.bcad>] [--step <out.step>] [--stl <out.stl>] [--check] [--dry-run]',
      description: 'Replay a JSON timeline or JS script from scratch with Safe Save round-trip verification.',
    },
    {
      name: 'commands',
      usage: 'barocss-cad commands --schemas [--group <group>] [--id <id>]',
      description: 'Output machine-readable JSON Schema definitions for all CAD modeling, assembly, inspection, and MCP commands.',
    },
    {
      name: 'mcp',
      usage: 'barocss-cad mcp [--structured] [--doc <file.bcad>] [--workspace <dir>] [--bridge-url <url>]',
      description: 'Run stdio JSON-RPC 2.0 MCP server with typed schemas, workspace listing, live Studio selection, and deterministic refusals.',
    },
    {
      name: 'init',
      usage: 'barocss-cad init [--client claude|codex|all] [--scope user|project] [--workspace <dir>] [--doc <file.bcad>] [--dry-run]',
      description: 'Install the official barocss-cad SKILL.md and idempotently register the local stdio MCP server for Claude Code and/or OpenAI Codex.',
    },
    {
      name: 'studio',
      usage: 'barocss-cad studio [file.bcad|workspaceDir] [--port <n>] [--host <addr>] [--static-dir <dist>]',
      description: 'Start the standalone bi-directional SSE Live CAD Studio bridge for instant MCP-to-Studio reload and viewport selection sync.',
    },
  ];

  return {
    schema: 'barocss-cad-commands-schemas',
    version: 1,
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    modelingCommands,
    agentGroups,
    agentActions,
    coreZodSchemas: coreToolJsonSchemas({ stripSchemaHeader: true }),
    registeredCommands: cadCommandRegistry.list(),
    mcpStructuredTools,
    cliCommands,
  };
}
