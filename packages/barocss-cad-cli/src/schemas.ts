import { commands, type Command, type Ctx, type Field } from '@barocss/cad-model/app/commands';
import { annotationsOf, outputSchemaOf, type JsonSchema, type ToolAnnotations } from '@barocss/cad-agent/schemas';
import { CHAT_COMMANDS, COMMAND_DOCS } from '@barocss/cad-agent/schemas';
import { TOOLS } from '@barocss/cad-agent/schemas';
import { TOOLS_V2 } from '@barocss/cad-agent/schemas';
import { cadCommandRegistry, type CadCommandMetadata } from '@barocss/cad-model/commands/commandRegistry';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { coreToolJsonSchemas } from '@barocss/cad-agent/schemas';
import { DOMAIN_SKILL_TOPICS } from './skills.ts';

export interface StructuredMcpToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
}

const DISK_META_SCHEMA: JsonSchema = Object.freeze({
  type: 'object',
  properties: {
    path: { type: 'string' },
    sizeBytes: { type: 'integer', minimum: 0 },
    mtimeMs: { type: 'number' },
  },
  required: ['path', 'sizeBytes', 'mtimeMs'],
  additionalProperties: false,
});

const REFUSAL_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    code: { type: 'string' },
    message: { type: 'string' },
    hint: { type: 'string' },
    details: { type: 'object' },
  },
  required: ['code', 'message'],
  additionalProperties: true,
};

const wrapOutput = (properties: Record<string, JsonSchema>, required: string[] = []): Record<string, unknown> => ({
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    ...properties,
    refusal: REFUSAL_SCHEMA,
  },
  required: ['ok', ...required],
  additionalProperties: true,
});

/** Tool catalog for `barocss-cad mcp --structured` with strict JSON `inputSchema` and `outputSchema`. */
export const STRUCTURED_MCP_TOOLS: readonly StructuredMcpToolSpec[] = [
  {
    name: 'doc_create',
    title: 'Create CAD Document',
    description: 'Create a new empty .bcad parametric document in session memory and optionally write it to disk.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad destination path to save immediately and bind to the session.' },
        units: { type: 'string', enum: ['mm'], description: 'Document length units (default: mm).' },
        overwrite: { type: 'boolean', description: 'Overwrite an existing file at path if true (default: false).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      path: { type: ['string', 'null'] },
      units: { type: 'string', enum: ['mm', 'inch'] },
      revision: { type: 'string' },
      digest: { type: 'string' },
      featureCount: { type: 'integer' },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
    }, ['units', 'revision', 'digest', 'featureCount']),
    annotations: { title: 'Create CAD Document', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'doc_open',
    title: 'Open CAD Document',
    description: 'Open an existing .bcad or JSON Studio document from disk and bind it to the session.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, description: 'Path to an existing .bcad or .json file.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      path: { type: 'string' },
      units: { type: 'string', enum: ['mm', 'inch'] },
      revision: { type: 'string' },
      digest: { type: 'string' },
      featureCount: { type: 'integer' },
      parameterCount: { type: 'integer' },
      instanceCount: { type: 'integer' },
      notes: { type: 'array', items: { type: 'string' } },
      sdkVersion: { type: 'string' },
      disk: DISK_META_SCHEMA,
    }, ['path', 'units', 'revision', 'digest', 'featureCount']),
    annotations: { title: 'Open CAD Document', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'doc_save',
    title: 'Save CAD Document',
    description: 'Atomically persist the current session document to a .bcad file on disk.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional destination .bcad path (defaults to current bound document path).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      path: { type: 'string' },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      revision: { type: 'string' },
      digest: { type: 'string' },
      safeSave: { type: 'object' },
    }, ['path', 'bytes', 'sha256', 'revision', 'digest']),
    annotations: { title: 'Save CAD Document', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'feature_add',
    title: 'Add CAD Feature or Run Command',
    description: 'Add one or more parametric features via a Studio modeling command (`command` + `values`) or raw feature nodes (`feature` / `features`). Refuses invalid geometry atomically.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Modeling command id from commands --schemas (e.g. box, cylinder, sphere, extrude, thin-extrude, surface-extrude, fillet, chamfer, hole, shell).' },
        values: { type: 'object', description: 'Named command field values (e.g. fillet/chamfer supports overflow: "auto" | "none" to consume narrow adjacent bevels/fillets; surface-extrude & thin-extrude support edgeIndices for selective 2D sketch edge extrude).' },
        selection: {
          type: 'object',
          properties: {
            faces: { type: 'array', items: { type: 'string' } },
            edges: { type: 'array', items: { type: 'string' } },
            bodies: { type: 'array', items: { type: 'string' } },
            sketches: { type: 'array', items: { type: 'integer' } },
          },
          additionalProperties: false,
        },
        faces: { type: 'array', items: { type: 'string' } },
        edges: { type: 'array', items: { type: 'string' } },
        bodies: { type: 'array', items: { type: 'string' } },
        point: { type: 'array', items: { type: 'number' } },
        feature: { type: 'object', description: 'Single feature node definition (`{ kind, ... }`).' },
        features: { type: 'array', items: { type: 'object' }, description: 'Ordered array of feature node definitions.' },
        part: { type: 'string', description: 'Optional instance id (default: base part).' },
        expectedRevision: { type: 'string', description: 'Optional 16-hex-char document revision (or placed part revision when `part` is set). Refuses stale edits atomically across `command`, `feature`, and `features`.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      featureCount: { type: 'integer' },
      bodyKeys: { type: 'array', items: { type: 'string' } },
      result: { type: 'object' },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'featureCount', 'result']),
    annotations: { title: 'Add CAD Feature or Run Command', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'feature_modify',
    title: 'Modify CAD Feature',
    description: 'Edit an existing feature by index or id (dimensions, replacement node, or Box extent preservation) and re-evaluate strictly.',
    inputSchema: {
      type: 'object',
      properties: {
        feature: { oneOf: [{ type: 'integer', minimum: 0 }, { type: 'string' }], description: '0-based node index or stable feature id (e.g. n0).' },
        values: { type: 'object', description: 'Updated dimension/property map keyed by edit field name.' },
        node: { type: 'object', description: 'Replacement feature node definition.' },
        retainBoxCommand: { type: 'boolean' },
        part: { type: 'string' },
        expectedRevision: { type: 'string', description: 'Optional 16-hex-char document revision (or placed part revision when `part` is set). Refuses stale edits atomically.' },
      },
      required: ['feature'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      result: { type: 'object' },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'result']),
    annotations: { title: 'Modify CAD Feature', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'parameter_set',
    title: 'Set Parametric Variables',
    description: 'Add, update, rename, bind, or remove named driving parameters and rebuild the model atomically.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Shorthand parameter name when setting a single variable.' },
        value: { type: 'number', description: 'Shorthand numeric value for `name` (added if missing, updated if present).' },
        inline: {
          oneOf: [{ type: 'string', minLength: 1 }, { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 }],
          description: 'Inline parameter definition(s) of the form "name = expression" (e.g. "wall = 2.5 mm", "inner_w = width - wall * 2").',
        },
        ownedParameterName: { type: 'string', description: 'Optional owned parameter name to rename in place when using `inline` (e.g. "d7").' },
        add: { type: 'object', additionalProperties: { type: 'number' } },
        set: { type: 'object', additionalProperties: { type: 'number' } },
        rename: { type: 'object', additionalProperties: { type: 'string' } },
        bind: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              feature: { oneOf: [{ type: 'integer', minimum: 0 }, { type: 'string' }] },
              value: { type: 'string' },
              parameter: { type: 'string' },
            },
            required: ['feature', 'value', 'parameter'],
            additionalProperties: false,
          },
        },
        remove: { type: 'array', items: { type: 'string' } },
        part: { type: 'string' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      parameters: { type: 'object' },
      result: { type: 'object' },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'parameters', 'result']),
    annotations: { title: 'Set Parametric Variables', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'check',
    title: 'Run Strict CAD Check',
    description: 'Run strict B-rep validity, drawing diagnostics, assembly solve/interference, and requirement checks.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current active session document).' },
        strict: { type: 'boolean', description: 'Strict gate mode: fail non-zero if any evidence check has status NOT_RUN (default: false).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      exitCode: { type: 'integer', enum: [0, 1, 3] },
      revision: { type: 'string' },
      digest: { type: 'string' },
      evaluation: { type: 'object' },
      brep: { type: 'object' },
      drawing: { type: 'object' },
      assembly: { type: 'object' },
      requirements: { type: 'object' },
      evidence: { type: 'object' },
      mcpEnvelope: { type: 'object' },
      refusals: { type: 'array', items: REFUSAL_SCHEMA },
    }, ['exitCode', 'revision', 'digest', 'brep', 'drawing', 'assembly', 'requirements']),
    annotations: { title: 'Run Strict CAD Check', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'export_snapshot',
    title: 'Export Deterministic Geometry Snapshot',
    description: 'Return a deterministic typed JSON snapshot per body: volume, surface area, bounding box, topology counts, SHA-256 hashes, and refusals.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current active session document).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      document: { type: 'object' },
      totals: { type: 'object' },
      bodies: { type: 'array', items: { type: 'object' } },
      refusals: { type: 'array', items: REFUSAL_SCHEMA },
      snapshotSha256: { type: 'string' },
      sdkVersion: { type: 'string' },
      disk: DISK_META_SCHEMA,
    }, ['document', 'totals', 'bodies', 'snapshotSha256']),
    annotations: { title: 'Export Deterministic Geometry Snapshot', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'export_step',
    title: 'Export STEP',
    description: 'Export the active document (or given .bcad path) as deterministic ISO 10303-21 STEP with immediate re-import self cross-validation (enabled by default).',
    inputSchema: {
      type: 'object',
      properties: {
        out: { type: 'string', description: 'Optional output .step file path. If omitted, STEP text is returned inline.' },
        path: { type: 'string', description: 'Optional .bcad input path (defaults to active document).' },
        name: { type: 'string' },
        includeContent: { type: 'boolean', description: 'Include full STEP text in response when out is provided (default: false).' },
        verify: { type: 'boolean', description: 'Re-import exported STEP and compare solid count, volume, surface area, centroid, and bbox against source geometry (default: true).' },
        verifyMode: { type: 'string', enum: ['refuse', 'warn'], description: 'When verification detects a tolerance breach: "refuse" returns structured refusal (default), "warn" returns status="warning".' },
        verifyTolerances: {
          type: 'object',
          description: 'Optional custom verification tolerances.',
          properties: {
            volumeRelTol: { type: 'number' },
            volumeAbsTolMm3: { type: 'number' },
            surfaceAreaRelTol: { type: 'number' },
            surfaceAreaAbsTolMm2: { type: 'number' },
            centroidAbsTolMm: { type: 'number' },
            bboxAbsTolMm: { type: 'number' },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      format: { type: 'string', const: 'step' },
      out: { type: ['string', 'null'] },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      sourceRevision: { type: 'string' },
      verification: { type: 'object' },
      determinism: { type: 'object' },
      content: { type: 'string' },
      scope: { type: 'object' },
    }, ['format', 'bytes', 'sha256']),
    annotations: { title: 'Export STEP', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'import_step',
    title: 'Import STEP into Session',
    description: 'Import an AP214/AP203 STEP file or raw STEP text into the active session document for round-trip inspection.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to .step/.stp file.' },
        content: { type: 'string', description: 'Raw ISO-10303-21 STEP text.' },
        name: { type: 'string', description: 'Imported body label (default: step-import).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      bodyKeys: { type: 'array', items: { type: 'string' } },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'bodyKeys']),
    annotations: { title: 'Import STEP into Session', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'export_stl',
    title: 'Export Binary STL',
    description: 'Export the active document (or given .bcad path) to binary STL.',
    inputSchema: {
      type: 'object',
      properties: {
        out: { type: 'string', description: 'Optional output .stl file path. If omitted, base64 STL bytes are returned.' },
        path: { type: 'string', description: 'Optional .bcad input path.' },
        body: { type: 'string', description: 'Optional specific body key.' },
        meshValidationMode: { type: 'string', enum: ['refuse', 'warn', 'off'], description: 'Post-tessellation mesh validation policy for STL (default: "refuse").' },
        includeBase64: { type: 'boolean', description: 'Include base64 payload even when out is written (default: false).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      format: { type: 'string', const: 'stl' },
      out: { type: ['string', 'null'] },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      triangles: { type: 'integer' },
      meshValidation: { type: 'object' },
      determinism: { type: 'object' },
      base64: { type: 'string' },
    }, ['format', 'bytes', 'sha256', 'triangles']),
    annotations: { title: 'Export Binary STL', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'export_asset',
    title: 'Export GLB / SVG / DXF / PDF / STEP / STL',
    description: 'Export the active document (or given .bcad path) to STEP, STL, GLB, SVG, DXF, or PDF at `out`.',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['step', 'stl', 'glb', 'svg', 'dxf', 'pdf'] },
        out: { type: 'string', minLength: 1 },
        path: { type: 'string' },
        body: { type: 'string' },
        sheet: { type: 'integer', minimum: 1 },
        name: { type: 'string' },
        meshValidationMode: { type: 'string', enum: ['refuse', 'warn', 'off'], description: 'Post-tessellation mesh validation policy for stl (default: "refuse") and glb (default: "warn").' },
        breakView: {
          type: 'object',
          description: 'Optional ISO/ASME break view for svg/dxf/pdf exports (supports curved edges, vertical/horizontal gaps, zigzag/curved/straight break lines).',
          properties: {
            orientation: { type: 'string', enum: ['vertical', 'horizontal'] },
            start: { type: 'number' },
            end: { type: 'number' },
            gap: { type: 'number', minimum: 0 },
            breaks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  start: { type: 'number' },
                  end: { type: 'number' },
                  gap: { type: 'number', minimum: 0 },
                },
                required: ['start', 'end'],
                additionalProperties: false,
              },
            },
            style: { type: 'string', enum: ['zigzag', 'curved', 'straight'] },
            viewId: { type: 'string' },
            overhang: { type: 'number', minimum: 0 },
            amplitude: { type: 'number', minimum: 0 },
            showBreakLines: { type: 'boolean' },
          },
          additionalProperties: false,
        },
      },
      required: ['format', 'out'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      format: { type: 'string' },
      out: { type: 'string' },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      metadata: { type: 'object' },
    }, ['format', 'out', 'bytes', 'sha256']),
    annotations: { title: 'Export Asset', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'export_drawing',
    title: 'Export 2D Engineering Drawing (SVG / PDF / DXF) with Break View',
    description: 'Project the active document (or given .bcad path) to a deterministic 2D SVG, Vector PDF 1.4, or Layered AC1015 DXF drawing with optional curved-edge ISO/ASME Break View (`breakView`).',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['svg', 'pdf', 'dxf'] },
        out: { type: 'string', minLength: 1 },
        path: { type: 'string' },
        body: { type: 'string' },
        name: { type: 'string' },
        view: { type: 'string', enum: ['front', 'back', 'top', 'bottom', 'right', 'left', 'iso'] },
        fourViews: { type: 'boolean' },
        sheetSize: { type: 'string', enum: ['A4', 'A3', 'A2', 'A1', 'A0', 'ANSI-A', 'ANSI-B', 'ANSI-C', 'ANSI-D'] },
        orientation: { type: 'string', enum: ['landscape', 'portrait'] },
        hiddenLines: { type: 'boolean' },
        breakView: {
          type: 'object',
          description: 'Optional ISO/ASME break view removing uniform span(s) along X ("vertical") or Y ("horizontal") with exact curved-edge clipping.',
          properties: {
            orientation: { type: 'string', enum: ['vertical', 'horizontal'] },
            start: { type: 'number' },
            end: { type: 'number' },
            gap: { type: 'number', minimum: 0 },
            breaks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  start: { type: 'number' },
                  end: { type: 'number' },
                  gap: { type: 'number', minimum: 0 },
                },
                required: ['start', 'end'],
                additionalProperties: false,
              },
            },
            style: { type: 'string', enum: ['zigzag', 'curved', 'straight'] },
            viewId: { type: 'string' },
            overhang: { type: 'number', minimum: 0 },
            amplitude: { type: 'number', minimum: 0 },
            showBreakLines: { type: 'boolean' },
          },
          additionalProperties: false,
        },
      },
      required: ['format', 'out'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      format: { type: 'string' },
      out: { type: 'string' },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      metadata: { type: 'object' },
    }, ['format', 'out', 'bytes', 'sha256']),
    annotations: { title: 'Export Drawing', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'commands_schemas',
    title: 'Introspect CAD Command JSON Schemas',
    description: 'Return machine-readable JSON Schemas for modeling, assembly, drawing, inspection, and MCP commands.',
    inputSchema: {
      type: 'object',
      properties: {
        group: { type: 'string', description: 'Optional group filter (e.g. create, modify, pattern, combine, inspect, mcp).' },
        id: { type: 'string', description: 'Optional specific command or tool id filter.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      modelingCommands: { type: 'array', items: { type: 'object' } },
      agentActions: { type: 'array', items: { type: 'object' } },
      mcpStructuredTools: { type: 'array', items: { type: 'object' } },
    }, ['modelingCommands', 'agentActions', 'mcpStructuredTools']),
    annotations: { title: 'Introspect CAD Command JSON Schemas', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'render_preview',
    title: 'Render Headless 4-View PNG Preview',
    description: 'Render orthographic four-view PNG preview of the current geometry without a GPU/browser.',
    inputSchema: {
      type: 'object',
      properties: {
        out: { type: 'string', description: 'Optional path to save the rendered PNG file. When provided, inline base64 image is omitted unless includeInline: true.' },
        includeInline: { type: 'boolean', description: 'Also return inline base64 image payload when writing to `out` (default: false).' },
        highlight: { type: 'array', items: { type: 'string' } },
        labels: { type: 'string', enum: ['none', 'faces', 'edges', 'both'] },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      imageSha256: { type: 'string' },
      image: { type: 'string' },
      bytes: { type: 'integer' },
      out: { type: ['string', 'null'] },
      views: { type: 'object' },
      notes: { type: 'array', items: { type: 'string' } },
    }, ['imageSha256', 'views']),
    annotations: { title: 'Render Headless PNG Preview', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'export_script',
    title: 'Export Timeline as Replayable Script',
    description: 'Deterministically export the document parameters, sketches, features, materials, and assembly hierarchy into a replayable JSON, JS, or CLI script.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional path to a .bcad file (defaults to active session document).' },
        format: { type: 'string', enum: ['json', 'js', 'cli'], description: 'Output script format (default: json).' },
        out: { type: 'string', description: 'Optional path to write the generated script text atomically. When provided, inline `text`/`script` are omitted unless includeInline: true.' },
        includeInline: { type: 'boolean', description: 'Also return inline `script` and `text` when writing to `out` (default: false).' },
        preferCommands: { type: 'boolean', description: 'Collapse untouched primitive/feature macros into command calls when exact AST match is verified (default: true).' },
        includeComments: { type: 'boolean', description: 'Include descriptive header comments in js/cli output (default: true).' },
        outDocPath: { type: 'string', description: 'Default output .bcad path embedded in cli shell script format.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      format: { type: 'string', enum: ['json', 'js', 'cli'] },
      sha256: { type: 'string' },
      bytes: { type: 'integer' },
      out: { type: ['string', 'null'] },
      metadata: { type: 'object' },
      script: { type: 'object' },
      text: { type: 'string' },
    }, ['format', 'sha256', 'metadata']),
    annotations: { title: 'Export Timeline Script', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'replay_script',
    title: 'Replay Timeline Script',
    description: 'Replay a deterministic JSON timeline script or JS build script from scratch and optionally commit or inspect the resulting document.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { oneOf: [{ type: 'string' }, { type: 'object' }], description: 'Inline JS script, JSON string, or TimelineScriptDocument object.' },
        path: { type: 'string', description: 'Optional file path to a .json or .js script on disk.' },
        format: { type: 'string', enum: ['json', 'js'], description: 'Optional format override; auto-detected when omitted.' },
        basePath: { type: 'string', description: 'Optional base .bcad path to start from instead of an empty document.' },
        savePath: { type: 'string', description: 'Optional destination .bcad path to validate via Safe Save and write.' },
        dryRun: { type: 'boolean', description: 'When true, execute against a disposable copy without modifying session state or writing disk.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      dryRun: { type: 'boolean' },
      stepsExecuted: { type: 'integer' },
      revision: { type: 'string' },
      digest: { type: 'string' },
      featureCount: { type: 'integer' },
      instanceCount: { type: 'integer' },
      mateCount: { type: 'integer' },
      parameterCount: { type: 'integer' },
      partIdMap: { type: 'object' },
      featureIdMaps: { type: 'object' },
      savedPath: { type: ['string', 'null'] },
    }, ['stepsExecuted', 'revision', 'digest', 'featureCount']),
    annotations: { title: 'Replay Timeline Script', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'compare_picture',
    title: 'Compare Model Silhouette Against Reference Image',
    description:
      'Render an unbadged orthogonal/isometric/camera model silhouette, extract the reference silhouette with ambiguity guards and provenance (or an explicit alpha/backgroundColor/mask override), align the selected 2D silhouettes, and compute IoU, Chamfer & Hausdorff edge distances, bbox fit, and optional diff PNG. Metrics evaluate selected 2D silhouette overlap only and are not dimensional proof of photo-derived CAD geometry.',
    inputSchema: {
      type: 'object',
      properties: {
        referencePath: { type: 'string', description: 'Path to reference PNG or JPEG image on disk.' },
        referenceImage: { type: 'string', description: 'Base64-encoded PNG/JPEG image or data:image/...;base64,... URI.' },
        path: { type: 'string', description: 'Optional .bcad file path (defaults to active session document).' },
        view: {
          type: 'string',
          enum: ['front', 'top', 'right', 'isometric', 'back', 'left', 'opposite-isometric', 'sheet'],
          description: 'Model projection view to render (default: isometric).',
        },
        camera: {
          type: 'object',
          properties: {
            position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            target: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            up: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
          },
          required: ['position'],
          additionalProperties: false,
          description: 'Optional custom orthographic camera (overrides view).',
        },
        size: { type: 'integer', minimum: 64, maximum: 2048, description: 'Square render cell size in pixels (default: 500).' },
        padding: { type: 'integer', minimum: 0, maximum: 512, description: 'Cell margin in pixels (default: 28).' },
        hiddenLines: { type: 'boolean', description: 'Include dashed hidden interior edges when rendering (default: false).' },
        alignMode: { type: 'string', enum: ['bbox-fit', 'pixel'], description: 'Alignment mode: aspect-preserving centered bbox-fit (default) or raw pixel resize.' },
        threshold: { type: 'number', minimum: 0, maximum: 255, description: 'Foreground RGB distance threshold against background (default: 18).' },
        segmentationMode: {
          type: 'string',
          enum: ['auto', 'alpha', 'color', 'mask'],
          description: 'Foreground segmentation override: "auto" (default: confirmed alpha or unambiguous border color; refuses ambiguous tight-crops), "alpha" (preserve alpha>=128 foreground even when perimeter is majority opaque), "color" (RGB distance against backgroundColor or border median), or "mask" (use caller-supplied binary mask).',
        },
        backgroundColor: {
          type: 'array',
          items: { type: 'number', minimum: 0, maximum: 255 },
          minItems: 3,
          maxItems: 3,
          description: 'Optional explicit [r, g, b] background color (0..255) overriding border-median estimation in color segmentation.',
        },
        mask: {
          oneOf: [
            {
              type: 'array',
              items: {
                oneOf: [
                  { type: 'integer', enum: [0, 1] },
                  { type: 'boolean' },
                ],
              },
            },
            {
              type: 'object',
              properties: {
                width: { type: 'integer', minimum: 1 },
                height: { type: 'integer', minimum: 1 },
                encoding: { type: 'string', enum: ['rle', 'array', 'rows', 'base64', 'base64-1bpp'] },
                data: {
                  type: 'array',
                  items: {
                    oneOf: [
                      { type: 'integer', enum: [0, 1] },
                      { type: 'boolean' },
                    ],
                  },
                },
                rle: {
                  type: 'array',
                  items: {
                    type: 'array',
                    items: { type: 'integer', minimum: 0 },
                    minItems: 2,
                    maxItems: 2,
                  },
                },
                rows: {
                  type: 'array',
                  items: { type: 'string', minLength: 1 },
                },
                base64: { type: 'string', minLength: 1 },
              },
              additionalProperties: true,
            },
          ],
          description: 'Optional explicit pre-alignment binary foreground mask override matching reference image dimensions (flat 0/1 array or { width, height, rle | data | rows | base64 }).',
        },
        diffOut: { type: 'string', description: 'Optional output PNG file path for visual overlay diff (red=model-only, blue=reference-only, gray=overlap).' },
        includeDiffImage: { type: 'boolean', description: 'Include base64-encoded diff PNG bytes in diffImage (default: false).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      view: { type: 'string' },
      alignMode: { type: 'string', enum: ['bbox-fit', 'pixel'] },
      silhouetteFraming: {
        type: 'object',
        properties: {
          kind: { type: 'string', const: 'selected-silhouette-comparison' },
          notDimensionalProof: { type: 'boolean', const: true },
          alignMode: { type: 'string', enum: ['bbox-fit', 'pixel'] },
          summary: { type: 'string' },
        },
        required: ['kind', 'notDimensionalProof', 'alignMode', 'summary'],
      },
      segmentation: {
        type: 'object',
        properties: {
          requestedMode: { type: 'string', enum: ['auto', 'alpha', 'color', 'mask'] },
          mode: { type: 'string', enum: ['alpha', 'color', 'mask'] },
          method: { type: 'string' },
          overrideApplied: { type: 'boolean' },
          background: { type: 'object' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          confidenceScore: { type: 'number' },
          ambiguityFlags: { type: 'array', items: { type: 'string' } },
          notes: { type: 'array', items: { type: 'string' } },
          rawForegroundPixels: { type: 'integer' },
          rawForegroundRatio: { type: 'number' },
          rawBbox: { type: 'object' },
          alignedForegroundPixels: { type: 'integer' },
          alignedForegroundRatio: { type: 'number' },
          alignedBbox: { type: 'object' },
          alignmentPixelScaleRatio: { type: 'number' },
        },
        required: [
          'requestedMode',
          'mode',
          'method',
          'overrideApplied',
          'background',
          'confidence',
          'confidenceScore',
          'ambiguityFlags',
          'rawForegroundPixels',
          'alignedForegroundPixels',
        ],
      },
      rendered: { type: 'object' },
      reference: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: ['png', 'jpeg'] },
          width: { type: 'integer' },
          height: { type: 'integer' },
          foregroundPixels: { type: 'integer' },
          foregroundRatio: { type: 'number' },
          bbox: { type: 'object' },
          preAlignmentMask: { type: 'object' },
          alignedForegroundPixels: { type: 'integer' },
          alignedForegroundRatio: { type: 'number' },
          alignedEdgePixels: { type: 'integer' },
          alignedBbox: { type: 'object' },
        },
      },
      metrics: {
        type: 'object',
        description: 'Comparison metrics over the selected and aligned 2D silhouettes only (not dimensional proof of photo-derived CAD geometry).',
        properties: {
          silhouetteIoU: { type: 'number', description: 'IoU of the selected and aligned 2D silhouettes only (not dimensional proof of CAD geometry).' },
          silhouetteOverlap: { type: 'number' },
          silhouettePrecision: { type: 'number' },
          silhouetteRecall: { type: 'number' },
          intersectionPixels: { type: 'integer' },
          unionPixels: { type: 'integer' },
          renderedOnlyPixels: { type: 'integer' },
          referenceOnlyPixels: { type: 'integer' },
          bboxMatchRatio: { type: 'number' },
          aspectRatioMatch: { type: 'number' },
          rawBboxIoU: { type: 'number' },
          alignedBboxIoU: { type: 'number' },
          edgeChamferDistancePx: { type: 'number' },
          edgeHausdorffDistancePx: { type: 'number' },
          edge95HausdorffDistancePx: { type: 'number' },
          normalizedEdgeChamfer: { type: 'number' },
          normalizedEdgeHausdorff: { type: 'number' },
        },
      },
      diffImageSha256: { type: 'string' },
      diffOut: { type: 'string' },
      diffImage: { type: 'string' },
    }, ['view', 'alignMode', 'silhouetteFraming', 'segmentation', 'rendered', 'reference', 'metrics']),
    annotations: { title: 'Compare Picture Silhouette Diff', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'workspace_list',
    title: 'List Workspace CAD Documents',
    description:
      'List .bcad documents in the active MCP workspace directory (or a specified directory) and report the currently active document path.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Optional directory to list (defaults to active MCP workspace or current document directory).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      workspaceDir: { type: ['string', 'null'] },
      activeDocPath: { type: ['string', 'null'] },
      files: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            path: { type: 'string' },
            sizeBytes: { type: 'integer' },
            mtimeMs: { type: 'number' },
            active: { type: 'boolean' },
          },
        },
      },
    }, ['workspaceDir', 'activeDocPath', 'files']),
    annotations: { title: 'List Workspace CAD Documents', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'studio_selection',
    title: 'Read Live CAD Studio Selection',
    description:
      'Read the faces, edges, bodies, instances, and direct-modeling items currently selected by the user in a live CAD Studio 3D viewport via the bi-directional MCP bridge.',
    inputSchema: {
      type: 'object',
      properties: {
        bridgeUrl: { type: 'string', description: 'Optional Studio bridge base URL (e.g. http://127.0.0.1:52024).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      source: { type: 'string', enum: ['bridge-http', 'sidecar', 'none'] },
      selection: {
        type: ['object', 'null'],
        properties: {
          fileName: { type: ['string', 'null'] },
          bodies: { type: 'array', items: { type: 'integer' } },
          faces: { type: 'array', items: { type: 'string' } },
          edges: { type: 'array', items: { type: 'string' } },
          instances: { type: 'array', items: { type: 'string' } },
          direct: { type: 'array', items: { type: 'string' } },
          updatedAt: { type: 'string' },
        },
      },
    }, ['source', 'selection']),
    annotations: { title: 'Read Live CAD Studio Selection', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'analyze_fea',
    title: 'Run 3D Linear Static FEA',
    description:
      'Voxelize the active solid B-rep body into a 3D Hex8 FEA mesh and run linear static structural analysis (von Mises stress, displacement, Factor of Safety, and optional SVG stress heatmap).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current active session document).' },
        body: { type: 'string', description: 'Optional solid body key or name (defaults to first solid body).' },
        material: { type: 'string', description: 'Material preset id (e.g. aluminum-6061, steel-a36, titanium-6al4v, abs, pla). Default: aluminum-6061.' },
        voxelSizeMM: { type: 'number', exclusiveMinimum: 0.1, description: 'Optional target Hex8 voxel edge length in mm (auto-sized when omitted).' },
        fixedFace: { type: 'string', enum: ['-x', '+x', '-y', '+y', '-z', '+z'], description: 'Bounding plane side with fixed zero-displacement constraint (default: -x).' },
        loadFace: { type: 'string', enum: ['-x', '+x', '-y', '+y', '-z', '+z'], description: 'Bounding plane side where loadForceN is distributed (default: +x).' },
        loadForceN: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Total applied force vector [Fx, Fy, Fz] in Newtons (default: [0, 0, -100]).' },
        gravityMPerS2: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Optional gravity acceleration vector [gx, gy, gz] in m/s^2.' },
        targetSafetyFactor: { type: 'number', exclusiveMinimum: 0, description: 'Minimum required Factor of Safety for PASS verdict (default: 1.5).' },
        includeHeatmapSvg: { type: 'boolean', description: 'Include deterministic SVG von Mises stress heatmap string in response (default: false).' },
        checkConvergence: { type: 'boolean', description: 'Run multi-resolution voxel mesh convergence sweep and report discretization error deltas & warnings (default: false).' },
        convergenceThresholdPct: { type: 'number', exclusiveMinimum: 0, maximum: 100, description: 'Maximum acceptable relative % change between coarse and fine meshes (default: 5).' },
        refinementFactor: { type: 'number', minimum: 0.35, maximum: 0.95, description: 'Voxel edge length multiplier per refinement level (default: 0.7).' },
        levels: { type: 'integer', enum: [2, 3], description: 'Number of mesh refinement levels (2 = direct comparison, 3 = includes Richardson extrapolation; default: 2).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string', const: 'barocss-cae-fea' },
      version: { type: 'integer', const: 1 },
      bodyKey: { type: 'string' },
      material: { type: 'string' },
      voxelSizeMM: { type: 'number' },
      elementCount: { type: 'integer' },
      nodeCount: { type: 'integer' },
      dofCount: { type: 'integer' },
      converged: { type: 'boolean' },
      iterations: { type: 'integer' },
      relativeResidual: { type: 'number' },
      maxVonMisesMPa: { type: 'number' },
      yieldStrengthMPa: { type: 'number' },
      minSafetyFactor: { type: 'number' },
      targetSafetyFactor: { type: 'number' },
      maxDisplacementMM: { type: 'number' },
      strainEnergyNMM: { type: 'number' },
      fixedFace: { type: 'string' },
      loadFace: { type: 'string' },
      totalAppliedForceN: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
      safetyStatus: { type: 'string', enum: ['pass', 'fail', 'unconverged'] },
      passed: { type: 'boolean' },
      meshConverged: { type: 'boolean' },
      recommendedVoxelSizeMM: { type: ['number', 'null'] },
      warnings: { type: 'array', items: { type: 'string' } },
      meshConvergence: { type: 'object' },
      heatmapSvg: { type: 'string' },
    }, ['bodyKey', 'material', 'converged', 'maxVonMisesMPa', 'minSafetyFactor', 'maxDisplacementMM', 'safetyStatus', 'passed']),
    annotations: { title: 'Run 3D Linear Static FEA', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'analyze_thermal',
    title: 'Run 3D Thermal Conduction Analysis',
    description:
      'Run steady-state or transient 3D thermal conduction analysis over the active solid body bounding envelope (min/max/mean temperature, thermal gradient, peak heat flux).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current active session document).' },
        body: { type: 'string', description: 'Optional solid body key or name (defaults to first solid body).' },
        material: { type: 'string', description: 'Thermal material id (e.g. aluminum-6061, copper, steel-304, abs). Default: aluminum-6061.' },
        resolution: { type: 'array', items: { type: 'integer', minimum: 2, maximum: 32 }, minItems: 3, maxItems: 3, description: 'Grid resolution [nx, ny, nz] (default: [10, 8, 8]).' },
        mode: { type: 'string', enum: ['steady', 'transient'], description: 'Solve mode (default: steady).' },
        boundaries: { type: 'object', description: 'Map of face (-x, +x, -y, +y, -z, +z) to thermal boundary condition ({ kind: fixed|heat-flux|convection, ... }).' },
        volumetricHeatWPerM3: { type: 'number', description: 'Optional uniform volumetric heat generation in W/m^3.' },
        initialTempC: { type: 'number', description: 'Initial uniform temperature in deg C (default: 25).' },
        durationSec: { type: 'number', exclusiveMinimum: 0, description: 'Transient duration in seconds (default: 1.0).' },
        maxAllowedTempC: { type: 'number', description: 'Optional maximum allowable temperature in deg C for PASS/FAIL check.' },
        checkConvergence: { type: 'boolean', description: 'Run multi-resolution grid refinement sweep and report max-temperature discretization error deltas & warnings (default: false).' },
        convergenceThresholdPct: { type: 'number', exclusiveMinimum: 0, maximum: 100, description: 'Maximum acceptable relative % change between coarse and fine thermal grids (default: 5).' },
        refinementFactor: { type: 'number', minimum: 1.1, maximum: 3.0, description: 'Grid resolution multiplier per refinement level (default: 1.5).' },
        levels: { type: 'integer', enum: [2, 3], description: 'Number of grid refinement levels (2 = direct comparison, 3 = includes Richardson extrapolation; default: 2).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string', const: 'barocss-cae-thermal' },
      version: { type: 'integer', const: 1 },
      bodyKey: { type: 'string' },
      material: { type: 'string' },
      mode: { type: 'string', enum: ['steady', 'transient'] },
      resolution: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
      converged: { type: 'boolean' },
      iterations: { type: 'integer' },
      maxResidualC: { type: 'number' },
      simulatedTimeSec: { type: 'number' },
      minTempC: { type: 'number' },
      maxTempC: { type: 'number' },
      meanTempC: { type: 'number' },
      deltaTempC: { type: 'number' },
      maxHeatFluxWPerM2: { type: 'number' },
      totalHeatGenerationW: { type: 'number' },
      maxAllowedTempC: { type: ['number', 'null'] },
      thermalStatus: { type: 'string', enum: ['pass', 'fail', 'unconverged'] },
      passed: { type: 'boolean' },
      meshConverged: { type: 'boolean' },
      recommendedResolution: { type: ['array', 'null'], items: { type: 'integer' } },
      warnings: { type: 'array', items: { type: 'string' } },
      meshConvergence: { type: 'object' },
    }, ['bodyKey', 'material', 'mode', 'converged', 'minTempC', 'maxTempC', 'meanTempC', 'thermalStatus', 'passed']),
    annotations: { title: 'Run 3D Thermal Conduction Analysis', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'analyze_dfm',
    title: 'Run DFM Manufacturability Audit',
    description:
      'Audit the active solid B-rep body for manufacturability: thin-wall thickness field, CNC machinability (hole L/D, pocket depth, sharp corners, setups), mold draft & undercuts, pass/fail, and actionable recommendations.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current active session document).' },
        body: { type: 'string', description: 'Optional solid body key or name (defaults to first solid body).' },
        minWallMM: { type: 'number', exclusiveMinimum: 0, description: 'Minimum wall thickness threshold in mm (default: 1.5).' },
        maxWallMM: { type: 'number', exclusiveMinimum: 0, description: 'Optional maximum wall thickness threshold in mm.' },
        minToolRadiusMM: { type: 'number', exclusiveMinimum: 0, description: 'Minimum CNC endmill radius in mm (default: 1.5).' },
        maxHoleAspectRatio: { type: 'number', exclusiveMinimum: 0, description: 'Maximum hole depth/diameter aspect ratio (default: 5.0).' },
        maxPocketDepthRatio: { type: 'number', exclusiveMinimum: 0, description: 'Maximum pocket depth/width ratio (default: 4.0).' },
        minDraftAngleDeg: { type: 'number', minimum: 0, description: 'Minimum mold draft angle in degrees (default: 1.5).' },
        pullDirection: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Mold pull axis vector [x, y, z] (default: [0, 0, 1]).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string', const: 'barocss-cae-dfm' },
      version: { type: 'integer', const: 1 },
      bodyKey: { type: 'string' },
      passed: { type: 'boolean' },
      wallThickness: { type: 'object' },
      cncMachinability: { type: 'object' },
      moldDraftAndUndercut: { type: 'object' },
      recommendations: { type: 'array', items: { type: 'string' } },
    }, ['bodyKey', 'passed', 'wallThickness', 'cncMachinability', 'moldDraftAndUndercut', 'recommendations']),
    annotations: { title: 'Run DFM Manufacturability Audit', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'analyze_tolerance',
    title: 'Run 1D Tolerance Stack-Up Analysis',
    description:
      'Compute worst-case, RSS (3-sigma), Monte Carlo yield, and Cp/Cpk process capability for a 1D tolerance loop with per-contributor variance sensitivity shares.',
    inputSchema: {
      type: 'object',
      properties: {
        contributors: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1 },
              name: { type: 'string' },
              nominal: { type: 'number' },
              plusTol: { type: 'number', minimum: 0 },
              minusTol: { type: 'number', minimum: 0 },
              sensitivity: { type: 'number' },
              distribution: { type: 'string', enum: ['normal', 'uniform', 'triangular', 'skewed'] },
              processCp: { type: 'number', exclusiveMinimum: 0 },
              meanShift: { type: 'number' },
            },
            required: ['id', 'nominal', 'plusTol', 'minusTol'],
            additionalProperties: false,
          },
          description: 'Ordered list of 1D tolerance contributors in the loop.',
        },
        spec: {
          type: 'object',
          properties: {
            lsl: { type: 'number' },
            usl: { type: 'number' },
            target: { type: 'number' },
          },
          additionalProperties: false,
          description: 'Optional lower/upper specification limits and nominal target.',
        },
        targetCpk: { type: 'number', exclusiveMinimum: 0, description: 'Minimum required Cpk for PASS verdict when spec limits are provided (default: 1.33).' },
        monteCarloSamples: { type: 'integer', minimum: 100, maximum: 200000, description: 'Optional Monte Carlo sample count.' },
        seed: { type: 'integer', description: 'Deterministic PRNG seed for Monte Carlo sampling.' },
      },
      required: ['contributors'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string', const: 'barocss-cae-tolerance' },
      version: { type: 'integer', const: 1 },
      nominal: { type: 'number' },
      mean: { type: 'number' },
      worstCase: { type: 'object' },
      rss: { type: 'object' },
      capability: { type: 'object' },
      contributors: { type: 'array', items: { type: 'object' } },
      targetCpk: { type: 'number' },
      passed: { type: 'boolean' },
    }, ['nominal', 'mean', 'worstCase', 'rss', 'capability', 'contributors', 'passed']),
    annotations: { title: 'Run 1D Tolerance Stack-Up Analysis', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'move_edge',
    title: 'Direct Edge Manipulation (Move / Slide / Tilt / Fillet / Chamfer)',
    description:
      'Commit a unified human/AI direct edge manipulation (`direct-move-edge` history node) via the kernel edge-drag classifier and directMoveEdges engine. Supports automatic intent classification from dragVector or explicit mode (`translate`, `slide`, `tilt`, `fillet`, `chamfer`), edge propagation (`none`, `tangent-chain`, `face-loop`), G2 fillets, and `autoReblend` for adjacent blends.',
    inputSchema: {
      type: 'object',
      properties: {
        edge: { type: 'string', minLength: 1, description: 'Single persistent edge name (e.g., "n1.side0|n1.top").' },
        edges: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, description: 'One or more persistent edge names.' },
        dragVector: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Optional 3D drag vector [dx, dy, dz] used to auto-classify intent (fillet/chamfer/slide-face/tilt-face) and orient slide/translate drags.' },
        mode: { type: 'string', enum: ['translate', 'slide', 'tilt', 'fillet', 'chamfer'], description: 'Explicit direct edge manipulation mode.' },
        intent: { type: 'string', enum: ['fillet', 'chamfer', 'slide-face', 'tilt-face'], description: 'Explicit drag-classifier intent override.' },
        amount: { type: 'number', description: 'Scalar fillet radius (mm), chamfer/slide distance (mm), or tilt angle (deg).' },
        offset: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'World translation vector [dx, dy, dz] in mm (for mode="translate").' },
        distance: { type: 'number', description: 'Signed slide distance or positive chamfer leg distance (mm).' },
        distanceMM: { type: 'number', description: 'Alias for distance (mm).' },
        distance2: { type: 'number', exclusiveMinimum: 0, description: 'Optional asymmetric second chamfer leg distance (mm).' },
        distance2MM: { type: 'number', exclusiveMinimum: 0, description: 'Alias for distance2 (mm).' },
        angle: { type: 'number', description: 'Tilt angle in degrees (for mode="tilt").' },
        angleDeg: { type: 'number', description: 'Alias for angle (degrees).' },
        radius: { type: 'number', exclusiveMinimum: 0, description: 'Fillet radius in mm (for mode="fillet").' },
        radiusMM: { type: 'number', exclusiveMinimum: 0, description: 'Alias for radius (mm).' },
        targetFace: { type: 'string', minLength: 1, description: 'Optional adjacent face name to move/slide/tilt.' },
        along: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Optional slide direction vector [dx, dy, dz] (for mode="slide").' },
        pivot: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Optional hinge pivot [x, y, z] in mm (for mode="tilt").' },
        axis: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Optional hinge axis [dx, dy, dz] (for mode="tilt").' },
        propagation: { type: 'string', enum: ['none', 'tangent-chain', 'face-loop'], description: 'Edge selection propagation mode.' },
        autoReblend: { type: 'boolean', description: 'Unblend and reblend adjacent G1/G2 fillets and chamfers touching moved faces.' },
        shape: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['g2'] },
            tension: { type: 'number', exclusiveMinimum: 0 },
          },
          required: ['kind'],
          additionalProperties: false,
          description: 'Optional G2 curvature-continuous fillet cross-section.',
        },
        preferChamfer: { type: 'boolean', description: 'When classifying inward bisector dragVector, prefer chamfer over fillet.' },
        clamp: { type: 'boolean', description: 'Clamp slide distance to maxSafeDistance instead of refusing.' },
        body: {
          type: 'object',
          properties: { node: { type: 'integer', minimum: 0 }, side: { type: 'string', minLength: 1 } },
          required: ['node'],
          additionalProperties: false,
          description: 'Optional target body reference (side defaults to "solid").',
        },
        part: { type: 'string', description: 'Optional part instance id (defaults to "base").' },
        expectedRevision: { type: 'string', description: 'Optional optimistic-concurrency 16-hex document/part revision.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      nodeIndex: { type: 'integer' },
      featureId: { type: 'string' },
      mode: { type: 'string' },
      intent: { type: 'string' },
      amount: { type: 'number' },
      classification: { type: 'object' },
      bodyCount: { type: 'integer' },
      volume: { type: ['number', 'null'] },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'nodeIndex', 'featureId', 'mode', 'intent', 'amount', 'bodyCount']),
    annotations: { title: 'Direct Edge Manipulation', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'move_face',
    title: 'Direct Face Push/Pull or Translation',
    description:
      'Commit a direct planar face push/pull (`distance` along face normal → `offset-face`) or a 3D face translation (`offset: [dx, dy, dz]` → `transform-face`) as a single undoable history node.',
    inputSchema: {
      type: 'object',
      properties: {
        faces: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, description: 'One or more persistent face names (e.g., ["n1.top"]).' },
        distance: { type: 'number', description: 'Signed push/pull distance along the face normal in mm (single planar face).' },
        offset: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'World translation vector [dx, dy, dz] in mm.' },
        body: {
          type: 'object',
          properties: { node: { type: 'integer', minimum: 0 }, side: { type: 'string', minLength: 1 } },
          required: ['node'],
          additionalProperties: false,
        },
        part: { type: 'string', description: 'Optional part instance id (defaults to "base").' },
        expectedRevision: { type: 'string', description: 'Optional optimistic-concurrency 16-hex document/part revision.' },
      },
      required: ['faces'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      nodeIndex: { type: 'integer' },
      featureId: { type: 'string' },
      nodeKind: { type: 'string' },
      amount: { type: 'number' },
      bodyCount: { type: 'integer' },
      volume: { type: ['number', 'null'] },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'nodeIndex', 'featureId', 'nodeKind', 'amount', 'bodyCount']),
    annotations: { title: 'Direct Face Push/Pull or Translation', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'resize_cylinder',
    title: 'Direct Cylindrical Face Resize',
    description:
      'Resize a cylindrical hole or boss face directly to a new exact radius (`transform-face` resize-cylinder) as one undoable history node.',
    inputSchema: {
      type: 'object',
      properties: {
        faces: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, description: 'Cylindrical face name(s) (e.g., ["n2.side0#1", "n2.side0#2"]).' },
        radius: { type: 'number', exclusiveMinimum: 0, description: 'Target cylinder radius in mm.' },
        body: {
          type: 'object',
          properties: { node: { type: 'integer', minimum: 0 }, side: { type: 'string', minLength: 1 } },
          required: ['node'],
          additionalProperties: false,
        },
        part: { type: 'string', description: 'Optional part instance id (defaults to "base").' },
        expectedRevision: { type: 'string', description: 'Optional optimistic-concurrency 16-hex document/part revision.' },
      },
      required: ['faces', 'radius'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      nodeIndex: { type: 'integer' },
      featureId: { type: 'string' },
      radius: { type: 'number' },
      bodyCount: { type: 'integer' },
      volume: { type: ['number', 'null'] },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'nodeIndex', 'featureId', 'radius', 'bodyCount']),
    annotations: { title: 'Direct Cylindrical Face Resize', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'inspect_entity_provenance',
    title: 'Inspect 3D Face/Edge Upstream Feature Provenance (Instant3D)',
    description:
      'Trace any 3D persistent face or edge back to its upstream parametric feature(s) (sketch, extrude, hole, fillet, chamfer, shell, revolve, offset-face, transform-face, direct-move-edge) and editable dimensions/parameter bindings. Optionally previews drag classification when edge + dragVector are supplied.',
    inputSchema: {
      type: 'object',
      properties: {
        face: { type: 'string', minLength: 1, description: 'Persistent face name (e.g., "n1.top", "n1.side1", "n2.side0#1").' },
        edge: { type: 'string', minLength: 1, description: 'Persistent edge name (e.g., "n1.side0|n1.top").' },
        dragVector: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Optional 3D drag vector to preview kernel edge-drag classification.' },
        preferChamfer: { type: 'boolean', description: 'Prefer chamfer over fillet in optional drag classification preview.' },
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current active session document).' },
        part: { type: 'string', description: 'Optional part instance id (defaults to "base").' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      entity: { type: 'object' },
      sources: { type: 'array', items: { type: 'object' } },
      parameters: { type: 'array', items: { type: 'object' } },
      editable: { type: 'boolean' },
      reason: { type: 'string' },
      dragClassification: { type: 'object' },
    }, ['revision', 'entity', 'sources', 'parameters', 'editable']),
    annotations: { title: 'Inspect Entity Provenance (Instant3D)', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'edit_upstream_feature',
    title: 'Instant3D In-Place Upstream Parametric Edit',
    description:
      'Edit an upstream feature parameter (or bound document parameter) IN PLACE from a 3D face/edge reference or inspected target — never appends an extra history node. Ideal for Instant3D-style resizing of extrude height, sketch walls/circles, holes, fillets, chamfers, shells, or direct-edit nodes.',
    inputSchema: {
      type: 'object',
      properties: {
        face: { type: 'string', minLength: 1, description: 'Persistent face name to reverse-lookup and edit in place.' },
        edge: { type: 'string', minLength: 1, description: 'Persistent edge name to reverse-lookup and edit in place.' },
        parameterKey: { type: 'string', minLength: 1, description: 'Optional parameter key when an entity exposes multiple editable parameters (e.g., "height", "max.x", "radius").' },
        nodeIndex: { type: 'integer', minimum: 0, description: 'Optional direct upstream node index (paired with path) from inspect_entity_provenance.' },
        path: { type: 'array', items: { type: ['string', 'integer'] }, minItems: 1, description: 'Optional property path inside nodeIndex (e.g., ["height"] or ["max", 0]).' },
        value: { type: 'number', description: 'New absolute numeric value for the target parameter.' },
        delta: { type: 'number', description: 'Signed numeric delta added to the current parameter value.' },
        part: { type: 'string', description: 'Optional part instance id (defaults to "base").' },
        expectedRevision: { type: 'string', description: 'Optional optimistic-concurrency 16-hex document/part revision.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      nodeCount: { type: 'integer' },
      target: { type: 'string', enum: ['node', 'parameter'] },
      parameterName: { type: 'string' },
      parameter: { type: 'object' },
      previous: { type: 'number' },
      next: { type: 'number' },
      bodyCount: { type: 'integer' },
      volume: { type: ['number', 'null'] },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'nodeCount', 'target', 'parameter', 'previous', 'next', 'bodyCount']),
    annotations: { title: 'Instant3D In-Place Upstream Edit', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'skill_reference',
    title: 'Load Domain CAD Skill Reference',
    description: 'List modular BaroCSS CAD engineering skill topics or load a focused domain skill guide (modeling, sketching, sheet-metal, assemblies, drawings, fea-cae, dfm-printing, tolerances, exchange, checking).',
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          enum: ['index', ...DOMAIN_SKILL_TOPICS],
          description: 'Optional domain skill topic to retrieve. Omit or pass "index" to list all topics and the master overview.',
        },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      mode: { type: 'string', enum: ['index', 'topic'] },
      skills: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            topic: { type: 'string' },
            title: { type: 'string' },
            summary: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
          },
          required: ['topic', 'title', 'summary', 'tags'],
        },
      },
      indexMarkdown: { type: 'string' },
      topic: { type: 'string' },
      title: { type: 'string' },
      summary: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      markdown: { type: 'string' },
    }, ['mode']),
    annotations: { title: 'Load Domain CAD Skill Reference', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'batch',
    title: 'Atomic Multi-Step Batch',
    description: 'Execute an ordered list of MCP tool steps atomically inside one transaction. If any step fails, the document and disk state are rolled back completely to their exact pre-batch state.',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 64,
          description: 'Ordered sequence of tool invocations to apply atomically.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Optional caller-supplied step label.' },
              tool: { type: 'string', description: 'Target MCP tool name (nested batch calls are refused).' },
              arguments: { type: 'object', description: 'Tool arguments object.' },
            },
            required: ['tool'],
            additionalProperties: false,
          },
        },
        expectedRevision: {
          type: 'string',
          description: 'Optional optimistic-concurrency 16-hex document revision required before starting the batch.',
        },
      },
      required: ['steps'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      committed: { type: 'boolean' },
      rolledBack: { type: 'boolean' },
      totalSteps: { type: 'integer' },
      completedCount: { type: 'integer' },
      failedStepIndex: { type: ['integer', 'null'] },
      failedTool: { type: ['string', 'null'] },
      revisionBefore: { type: 'string' },
      revisionAfter: { type: 'string' },
      steps: { type: 'array', items: { type: 'object' } },
    }, ['committed', 'totalSteps', 'completedCount', 'revisionBefore', 'revisionAfter', 'steps']),
    annotations: { title: 'Atomic Multi-Step Batch', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'promote_entity',
    title: 'Promote V-E-F-B Entity (Pipe / Extrude / Revolve / Carve)',
    description:
      'Typed V-E-F-B promotion action: promote an analytic edge to a swept pipe (edge-to-pipe), promote a planar face to extrude (face-to-extrude) or revolve (face-to-revolve), or carve 2–3 directional silhouettes into a solid (silhouettes-to-carve). Supports dryRun: true diff preview.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['edge-to-pipe', 'face-to-extrude', 'face-to-revolve', 'silhouettes-to-carve'],
          description: 'Promotion target mode.',
        },
        edge: { type: 'string', description: 'Source edge name (required for edge-to-pipe).' },
        face: { type: 'string', description: 'Source planar face name (required for face-to-extrude and face-to-revolve).' },
        radius: { type: 'number', minimum: 1e-6, description: 'Pipe radius in mm (edge-to-pipe).' },
        distance: { type: 'number', description: 'Extrude distance in mm (face-to-extrude).' },
        symmetric: { type: 'boolean', description: 'Extrude symmetrically on both sides of the face plane.' },
        angle: { type: 'number', minimum: 1e-6, maximum: 360, description: 'Revolve angle in degrees (face-to-revolve, default 360).' },
        axis: { type: 'string', enum: ['x', 'y'], description: 'Sketch-plane revolve axis (default y).' },
        axisOrigin: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Optional 2D [u, v] revolve axis origin in promoted face sketch space.' },
        axisOffsetMm: { type: 'number', minimum: 0, description: 'Outward axis clearance from face bounding edge in mm (default 0).' },
        body: {
          type: 'object',
          properties: { node: { type: 'integer', minimum: 0 }, side: { type: 'string' } },
          required: ['node'],
          additionalProperties: false,
        },
        booleanOp: { type: 'string', enum: ['new', 'union', 'difference'], description: 'Boolean combination with parent body (default new).' },
        viewSketches: { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 2, description: 'Existing 2–3 sketch node indices for silhouettes-to-carve.' },
        views: { type: 'array', items: { type: 'object' }, minItems: 2, description: 'Inline 2–3 directional silhouette definitions for silhouettes-to-carve.' },
        autoAlignCenters: { type: 'boolean', description: 'Auto-align silhouette view centers along shared 3D axes.' },
        extrusionMarginMM: { type: 'number', minimum: 1e-6, description: 'Extra symmetric extrusion margin in mm for carve views.' },
        softFilletRadius: { type: 'number', minimum: 1e-6, description: 'Optional Soft Carve ridge fillet radius in mm.' },
        dryRun: { type: 'boolean', description: 'Validate and return full receipt + diff preview without mutating the document.' },
        part: { type: 'string', description: 'Optional assembly instance id (default "base").' },
        expectedRevision: { type: 'string', description: 'Optional 16-hex revision pin.' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      action: { type: 'string' },
      mode: { type: 'string' },
      dryRun: { type: 'boolean' },
      revision: { type: 'string' },
      digest: { type: 'string' },
      historyDelta: { type: 'integer' },
      addedNodeIndices: { type: 'array', items: { type: 'integer' } },
      addedFeatureIds: { type: 'array', items: { type: 'string' } },
      bodyCount: { type: 'integer' },
      volumeBeforeMm3: { type: ['number', 'null'] },
      volumeAfterMm3: { type: ['number', 'null'] },
      volumeDeltaMm3: { type: ['number', 'null'] },
      diff: { type: ['object', 'null'] },
      warnings: { type: 'array', items: { type: 'string' } },
      details: { type: 'object' },
      savedPath: { type: ['string', 'null'] },
    }, ['action', 'mode', 'dryRun', 'historyDelta', 'addedNodeIndices', 'addedFeatureIds', 'bodyCount', 'warnings']),
    annotations: { title: 'Promote V-E-F-B Entity', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'inverse_edit',
    title: 'Inverse / Reverse Direct-to-Parametric Edit',
    description:
      'Route a direct face or edge delta through InverseEditResolver (Class 1 +0 parametric inverse, Class 2 multi-candidate intent, Class 3 direct fallback) and return a verifiable receipt {class, targetParameter, historyDelta, beforeValue, afterValue, warnings}. Supports dryRun: true diff preview.',
    inputSchema: {
      type: 'object',
      properties: {
        face: { type: 'string', description: 'Target face name (mutually exclusive with edge).' },
        edge: { type: 'string', description: 'Target edge name (mutually exclusive with face).' },
        delta: { type: 'number', description: 'Signed outward normal/radial/angular delta (mm or deg).' },
        value: { type: 'number', description: 'Optional absolute target parameter value (overrides delta).' },
        unit: { type: 'string', enum: ['mm', 'deg'], description: 'Optional unit override.' },
        body: {
          type: 'object',
          properties: { node: { type: 'integer', minimum: 0 }, side: { type: 'string' } },
          required: ['node'],
          additionalProperties: false,
        },
        includeDirectAlternative: { type: 'boolean', description: 'Emit Class 2 multi-candidate resolution with direct-offset alternative.' },
        candidateId: { type: 'string', description: 'Optional candidate id from Class 2 multi-candidate preview to apply.' },
        dryRun: { type: 'boolean', description: 'Compute classification, targetParameter, and diff preview without mutating the document.' },
        part: { type: 'string', description: 'Optional assembly instance id (default "base").' },
        expectedRevision: { type: 'string', description: 'Optional 16-hex revision pin.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      action: { type: 'string' },
      dryRun: { type: 'boolean' },
      revision: { type: 'string' },
      digest: { type: 'string' },
      class: { type: ['string', 'null'] },
      selectedCandidateId: { type: ['string', 'null'] },
      targetParameter: { type: ['string', 'null'] },
      targetFeatureId: { type: ['string', 'null'] },
      targetNodeIndex: { type: ['integer', 'null'] },
      historyDelta: { type: 'integer' },
      beforeValue: { type: ['number', 'null'] },
      afterValue: { type: ['number', 'null'] },
      unit: { type: ['string', 'null'] },
      reason: { type: ['string', 'null'] },
      reasonKey: { type: ['string', 'null'] },
      candidates: { type: 'array', items: { type: 'object' } },
      bodyCount: { type: 'integer' },
      volumeBeforeMm3: { type: ['number', 'null'] },
      volumeAfterMm3: { type: ['number', 'null'] },
      volumeDeltaMm3: { type: ['number', 'null'] },
      diff: { type: ['object', 'null'] },
      warnings: { type: 'array', items: { type: 'string' } },
      savedPath: { type: ['string', 'null'] },
    }, ['action', 'dryRun', 'class', 'targetParameter', 'historyDelta', 'beforeValue', 'afterValue', 'warnings']),
    annotations: { title: 'Inverse / Reverse Parametric Edit', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'delete_face_heal',
    title: 'Delete Face & Analytic Heal',
    description:
      'Remove one or more solid faces (holes, pockets, bosses, fillets, chamfers, bevels) and analytically heal surrounding faces via deleteFacesAndHeal, returning a verifiable receipt {healedFaceCount, volumeDeltaMm3, warnings}. Supports dryRun: true diff preview.',
    inputSchema: {
      type: 'object',
      properties: {
        faces: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, description: 'One or more face names to delete and heal.' },
        body: {
          type: 'object',
          properties: { node: { type: 'integer', minimum: 0 }, side: { type: 'string' } },
          required: ['node'],
          additionalProperties: false,
        },
        expandCoaxial: { type: 'boolean', description: 'Automatically expand cylindrical face selection to coaxial twin faces (default true).' },
        dryRun: { type: 'boolean', description: 'Validate healing and compute volume/face diff preview without mutating the document.' },
        part: { type: 'string', description: 'Optional assembly instance id (default "base").' },
        expectedRevision: { type: 'string', description: 'Optional 16-hex revision pin.' },
      },
      required: ['faces'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      action: { type: 'string' },
      dryRun: { type: 'boolean' },
      revision: { type: 'string' },
      digest: { type: 'string' },
      healedFaceCount: { type: 'integer' },
      removedFaceNames: { type: 'array', items: { type: 'string' } },
      faceCountBefore: { type: ['integer', 'null'] },
      faceCountAfter: { type: ['integer', 'null'] },
      historyDelta: { type: 'integer' },
      addedNodeIndex: { type: ['integer', 'null'] },
      addedFeatureId: { type: ['string', 'null'] },
      bodyCount: { type: 'integer' },
      volumeBeforeMm3: { type: ['number', 'null'] },
      volumeAfterMm3: { type: ['number', 'null'] },
      volumeDeltaMm3: { type: ['number', 'null'] },
      diff: { type: ['object', 'null'] },
      warnings: { type: 'array', items: { type: 'string' } },
      savedPath: { type: ['string', 'null'] },
    }, ['action', 'dryRun', 'healedFaceCount', 'volumeDeltaMm3', 'warnings']),
    annotations: { title: 'Delete Face & Analytic Heal', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'list_registered_commands',
    title: 'List Unified CAD Command Registry',
    description:
      'List all commands registered in the single-source-of-truth CadCommandRegistry (ID, category, sideEffects, description, and strict JSON inputSchema).',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['document', 'sketch', 'solid', 'modify', 'direct', 'carve', 'mesh', 'export'],
          description: 'Optional category filter.',
        },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      commandCount: { type: 'integer' },
      commands: { type: 'array', items: { type: 'object' } },
    }, ['commandCount', 'commands']),
    annotations: { title: 'List Unified CAD Command Registry', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'run_command_script',
    title: 'Execute JSON Command Script via Unified Registry',
    description:
      'Execute a declarative JSON Command Script ({ schemaVersion: 1, commands: [{ id, params, label? }] }) through the unified CadCommandRegistry with strict schema validation, typo suggestions, artifact emission (STEP/STL), and full atomic rollback on failure.',
    inputSchema: {
      type: 'object',
      properties: {
        script: {
          type: 'object',
          description: 'Command script object ({ schemaVersion: 1, commands: [{ id, params, label? }] }).',
        },
        dryRun: { type: 'boolean', description: 'Validate and run all steps returning receipts without mutating the active session document.' },
        part: { type: 'string', description: 'Optional assembly instance id (default "base").' },
        expectedRevision: { type: 'string', description: 'Optional 16-hex revision pin.' },
      },
      required: ['script'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      dryRun: { type: 'boolean' },
      rolledBack: { type: 'boolean' },
      totalSteps: { type: 'integer' },
      completedSteps: { type: 'integer' },
      revisionBefore: { type: 'string' },
      revisionAfter: { type: 'string' },
      digest: { type: 'string' },
      bodyCount: { type: 'integer' },
      volumeMm3: { type: ['number', 'null'] },
      wrote: { type: 'array', items: { type: 'string' } },
      steps: { type: 'array', items: { type: 'object' } },
      savedPath: { type: ['string', 'null'] },
    }, ['dryRun', 'rolledBack', 'totalSteps', 'completedSteps', 'revisionBefore', 'revisionAfter', 'steps']),
    annotations: { title: 'Execute JSON Command Script', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'export_command_script',
    title: 'Export Timeline as JSON Command Script',
    description:
      'Reverse-export the active parametric CAD document timeline into a reproducible JSON Command Script (schemaVersion: 1) for CadCommandRegistry replay.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to active session document).' },
        name: { type: 'string', description: 'Optional script title.' },
        out: { type: 'string', description: 'Optional destination file path to write JSON atomically (omits inline script unless includeInline: true).' },
        includeInline: { type: 'boolean', description: 'Also return inline script payload when writing to `out` (default false).' },
        includeExportStep: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            out: { type: 'string' },
            schema: { type: 'string', enum: ['ap214', 'ap242'] },
          },
          additionalProperties: false,
          description: 'Optional trailing export.step command to include in the exported script.',
        },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string' },
      schemaVersion: { type: 'integer' },
      commandCount: { type: 'integer' },
      bytes: { type: 'integer' },
      out: { type: ['string', 'null'] },
      unsupportedNodes: { type: 'array', items: { type: 'object' } },
      warnings: { type: 'array', items: { type: 'string' } },
      script: { type: 'object' },
    }, ['schema', 'schemaVersion', 'commandCount', 'bytes', 'unsupportedNodes', 'warnings']),
    annotations: { title: 'Export Timeline as JSON Command Script', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'render_job_start',
    title: 'Start Async Headless Render Job',
    description:
      'Start a persistent asynchronous headless PNG render job for the active document. Returns a jobId immediately that remains queryable across sessions and explicitly reports headless CPU fallback backend capabilities.',
    inputSchema: {
      type: 'object',
      properties: {
        labels: { type: 'string', enum: ['none', 'faces', 'edges', 'both'], description: 'Set-of-Mark annotation mode (default "faces").' },
        highlight: { type: 'array', items: { type: 'string' }, description: 'Optional face/edge names to highlight.' },
        part: { type: 'string', description: 'Optional assembly instance id (default "base").' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      jobId: { type: 'string' },
      status: { type: 'string', enum: ['queued', 'running', 'completed', 'cancelled', 'failed'] },
      progress: { type: 'number' },
      backend: { type: 'string' },
      fallbackActive: { type: 'boolean' },
      rendererCapability: { type: 'object' },
      docRevision: { type: 'string' },
      createdAt: { type: 'string' },
    }, ['jobId', 'status', 'progress', 'backend', 'fallbackActive', 'rendererCapability', 'docRevision']),
    annotations: { title: 'Start Async Headless Render Job', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'render_job_status',
    title: 'Query Persistent Render Job Status',
    description:
      'Query status, progress, elapsed time, and headless renderer capability metadata of a persistent render job by jobId (works across sessions). Pass waitMs to await completion cleanly.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', minLength: 1, description: 'Render job identifier returned by render_job_start.' },
        waitMs: { type: 'number', minimum: 0, maximum: 30000, description: 'Optional milliseconds to await completion (0 = immediate status read).' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      jobId: { type: 'string' },
      status: { type: 'string', enum: ['queued', 'running', 'completed', 'cancelled', 'failed'] },
      progress: { type: 'number' },
      backend: { type: 'string' },
      fallbackActive: { type: 'boolean' },
      rendererCapability: { type: 'object' },
      docRevision: { type: 'string' },
      elapsedMs: { type: ['number', 'null'] },
      bytes: { type: ['integer', 'null'] },
      sha256: { type: ['string', 'null'] },
      error: { type: ['object', 'null'] },
    }, ['jobId', 'status', 'progress', 'backend', 'fallbackActive']),
    annotations: { title: 'Query Persistent Render Job Status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'render_job_cancel',
    title: 'Cancel Async Render Job',
    description: 'Cancel a queued or running asynchronous render job by jobId.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', minLength: 1, description: 'Render job identifier.' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      jobId: { type: 'string' },
      status: { type: 'string', enum: ['queued', 'running', 'completed', 'cancelled', 'failed'] },
      backend: { type: 'string' },
      fallbackActive: { type: 'boolean' },
    }, ['jobId', 'status', 'backend', 'fallbackActive']),
    annotations: { title: 'Cancel Async Render Job', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'render_job_export',
    title: 'Export Completed Render Job PNG',
    description:
      'Export the rendered PNG artifact of a completed render job. When `out` is provided, writes atomically inside the scoped workspace and omits large inline base64 unless `includeInline: true`.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', minLength: 1, description: 'Completed render job identifier.' },
        out: { type: 'string', description: 'Optional scoped PNG destination path.' },
        includeInline: { type: 'boolean', description: 'Also include inline base64 `image` when writing to `out` (default false).' },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      jobId: { type: 'string' },
      status: { type: 'string' },
      backend: { type: 'string' },
      fallbackActive: { type: 'boolean' },
      out: { type: ['string', 'null'] },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      views: { type: ['object', 'null'] },
      legend: { type: ['object', 'null'] },
      notes: { type: 'array', items: { type: 'string' } },
      image: { type: 'string' },
    }, ['jobId', 'status', 'backend', 'fallbackActive', 'out', 'bytes', 'sha256']),
    annotations: { title: 'Export Completed Render Job PNG', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'view_pick',
    title: 'Ray-Pick 3D Solid Face (TopoKey)',
    description:
      'Cast a world-space ray ({origin, direction}) or normalized (u, v) camera ray (preset view or custom camera) against the evaluated 3D solid(s), returning exact hit coordinates, surface normal, depth, faceName, and TopoKey v2 identifier.',
    inputSchema: {
      type: 'object',
      properties: {
        origin: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'World-space ray origin [x, y, z] in mm.' },
        direction: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'World-space ray direction [dx, dy, dz].' },
        view: { type: 'string', enum: ['front', 'back', 'top', 'bottom', 'right', 'left', 'iso', 'iso-opposite'], description: 'Preset orthographic camera view (default "iso" when origin/direction omitted).' },
        camera: {
          type: 'object',
          properties: {
            origin: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            target: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            up: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            fovDeg: { type: 'number', minimum: 2, maximum: 178 },
            aspect: { type: 'number', minimum: 0.01 },
          },
          required: ['origin', 'target'],
          additionalProperties: false,
        },
        u: { type: 'number', minimum: 0, maximum: 1, description: 'Normalized horizontal viewport coordinate [0, 1] (default 0.5).' },
        v: { type: 'number', minimum: 0, maximum: 1, description: 'Normalized vertical viewport coordinate [0, 1] (default 0.5).' },
        bodyIndex: { type: 'integer', minimum: 0, description: 'Optional 0-based body filter.' },
        part: { type: 'string', description: 'Optional assembly instance id (default "base").' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      hit: { type: 'boolean' },
      bodyIndex: { type: ['integer', 'null'] },
      bodyKey: { type: ['string', 'null'] },
      bodyRef: { type: ['object', 'null'] },
      faceIndex: { type: ['integer', 'null'] },
      faceName: { type: ['string', 'null'] },
      nativeFaceName: { type: ['string', 'null'] },
      topoKey: { type: ['string', 'null'] },
      topoKeySignature: { type: ['object', 'null'] },
      pointMm: { type: ['array', 'null'] },
      normal: { type: ['array', 'null'] },
      depthMm: { type: ['number', 'null'] },
      surfaceType: { type: ['string', 'null'] },
      faceAreaMm2: { type: ['number', 'null'] },
      faceRadiusMm: { type: ['number', 'null'] },
      ray: { type: 'object' },
    }, ['hit', 'bodyIndex', 'faceName', 'topoKey', 'pointMm', 'normal', 'depthMm', 'surfaceType']),
    annotations: { title: 'Ray-Pick 3D Solid Face (TopoKey)', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'inspect_design_forms',
    title: 'Inspect Declarative Design Forms',
    description: 'Return all embedded declarative JSON design forms (`designForms`) in the active document (or given .bcad path) along with prefilled values, constraints, and `visibleWhen` visibility.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current active session document).' },
        formId: { type: 'string', description: 'Optional single design form ID filter.' },
        feature: { oneOf: [{ type: 'integer', minimum: 0 }, { type: 'string' }], description: 'Optional target feature index or id for plugin-feature prefill.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      count: { type: 'integer' },
      forms: { type: 'array', items: { type: 'object' } },
    }, ['revision', 'digest', 'count', 'forms']),
    annotations: { title: 'Inspect Declarative Design Forms', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'apply_design_form',
    title: 'Validate and Apply Declarative Design Form',
    description: 'Validate candidate field values against an embedded design form (`min`/`max`/`step`/`enum`/`selection`/`visibleWhen`) and batch-apply them atomically with full B-Rep rebuild verification.',
    inputSchema: {
      type: 'object',
      properties: {
        formId: { type: 'string', minLength: 1, description: 'Target design form ID in `doc.designForms`.' },
        values: { type: 'object', description: 'Field values keyed by design form field ID (partial edits preserve untouched prefilled values & TopoKey selections).' },
        feature: { oneOf: [{ type: 'integer', minimum: 0 }, { type: 'string' }], description: 'Optional target feature index or stable ID for plugin-feature re-edit.' },
        validateTopology: { type: 'boolean', description: 'Validate TopoKey selection fields against evaluated document topology (default true).' },
      },
      required: ['formId', 'values'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      formId: { type: 'string' },
      revision: { type: 'string' },
      digest: { type: 'string' },
      appliedFields: { type: 'array', items: { type: 'string' } },
      changedParameters: { type: 'object' },
      parameters: { type: 'object' },
      values: { type: 'object' },
      visibility: { type: 'object' },
      bodyCount: { type: 'integer' },
      savedPath: { type: ['string', 'null'] },
    }, ['formId', 'revision', 'digest', 'appliedFields', 'parameters']),
    annotations: { title: 'Validate and Apply Declarative Design Form', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'export_variants',
    title: 'Batch Export Configuration Variants',
    description: 'Iterate all or filtered configuration rows in the document design table, export each variant to one or more formats (`step`, `stl`, `3mf`, `dxf`, `pdf`, `glb`, `svg`) using a filename template (`{design}_{configName}_{rowId}.{ext}`), and emit deterministic `manifest.json` and `variants.csv` reports.',
    inputSchema: {
      type: 'object',
      properties: {
        outDir: { type: 'string', minLength: 1, description: 'Output directory (scoped inside workspace) for exported variant files, manifest.json, and variants.csv.' },
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current session document).' },
        formats: {
          type: 'array',
          items: { type: 'string', enum: ['step', 'stl', '3mf', 'dxf', 'pdf', 'glb', 'svg'] },
          minItems: 1,
          description: 'Formats to export per variant (default: ["step"]).',
        },
        rowIds: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          description: 'Optional list of configuration rowId, id, or name selectors.',
        },
        filter: { type: 'string', description: 'Optional case-insensitive substring filter over rowId, id, name, and partNumber.' },
        template: { type: 'string', description: 'Filename template (default: "{design}_{configName}_{rowId}.{ext}").' },
        design: { type: 'string', description: 'Design name token for `{design}` interpolation.' },
        failFast: { type: 'boolean', description: 'Abort remaining variants on first failure (default false).' },
        verify: { type: 'boolean', description: 'Enable STEP self cross-validation (default true).' },
        verifyMode: { type: 'string', enum: ['refuse', 'warn'], description: 'STEP verification mismatch policy (default "refuse").' },
        quality: { type: 'integer', minimum: 1, maximum: 64, description: 'Tessellation quality for evaluation (default 8).' },
      },
      required: ['outDir'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string' },
      version: { type: 'integer' },
      design: { type: 'string' },
      formats: { type: 'array', items: { type: 'string' } },
      template: { type: 'string' },
      outDir: { type: 'string' },
      manifestPath: { type: 'string' },
      csvPath: { type: 'string' },
      totalCount: { type: 'integer' },
      passedCount: { type: 'integer' },
      failedCount: { type: 'integer' },
      allPassed: { type: 'boolean' },
      variants: { type: 'array', items: { type: 'object' } },
    }, ['schema', 'version', 'design', 'formats', 'totalCount', 'passedCount', 'failedCount', 'allPassed', 'variants']),
    annotations: { title: 'Batch Export Configuration Variants', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'get_physical_overrides',
    title: 'Inspect Physical & Collision Overrides and Assembly Mass Report',
    description: 'Lists COTS body/instance physicalOverride and collisionOverride records on the document, and optionally computes the Steiner parallel-axis assembly mass/CoM/inertia report with calculated-vs-overridden provenance ratios (#3877).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current session document).' },
        includeReport: { type: 'boolean', description: 'Compute evaluated Steiner parallel-axis assembly physical report (default true).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      overrides: { type: 'array', items: { type: 'object' } },
      report: { type: 'object' },
    }, ['overrides']),
    annotations: { title: 'Inspect Physical & Collision Overrides', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'set_physical_override',
    title: 'Set or Clear Body/Instance Physical or Collision Override',
    description: 'Sets or clears a validated COTS physicalOverride (massKg, centerOfMassLocal, SPD/triangle-inequality-checked inertiaTensorLocal, provenance) and/or visual-separated collisionOverride (enabled, mode, customBodyKey, marginMm) on a body or assembly instance (#3877).',
    inputSchema: {
      type: 'object',
      properties: {
        targetKind: { type: 'string', enum: ['body', 'instance'], description: 'Whether the target is a body key in doc.bodies or an assembly PartInstance ID.' },
        targetId: { type: 'string', minLength: 1, description: 'Body look key (e.g. "b0") or assembly instance ID.' },
        physicalOverride: {
          type: 'object',
          description: 'COTS physical property override; pass null (or clearPhysical: true) to clear.',
          properties: {
            massKg: { type: 'number', exclusiveMinimum: 0 },
            centerOfMassLocal: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            inertiaTensorLocal: {
              oneOf: [
                { type: 'array', items: { type: 'number' }, minItems: 6, maxItems: 6 },
                {
                  type: 'object',
                  properties: {
                    moments: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
                    axes: { type: 'array', items: { type: 'number' }, minItems: 9, maxItems: 9 },
                  },
                  required: ['moments'],
                  additionalProperties: false,
                },
              ],
            },
            provenance: { type: 'string', enum: ['calculated', 'measured', 'vendor_datasheet'] },
            sourceNote: { type: 'string', maxLength: 240 },
            documentRef: { type: 'string', maxLength: 240 },
          },
          required: ['massKg', 'provenance'],
          additionalProperties: false,
        },
        collisionOverride: {
          type: 'object',
          description: 'Visual-separated collision proxy override; pass null (or clearCollision: true) to clear.',
          properties: {
            enabled: { type: 'boolean' },
            mode: { type: 'string', enum: ['exact_mesh', 'convex_hull', 'box', 'cylinder', 'sphere', 'custom_body'] },
            customBodyKey: { type: 'string', minLength: 1 },
            marginMm: { type: 'number', minimum: 0 },
            note: { type: 'string', maxLength: 240 },
          },
          required: ['enabled'],
          additionalProperties: false,
        },
        clearPhysical: { type: 'boolean', description: 'When true, removes physicalOverride from target.' },
        clearCollision: { type: 'boolean', description: 'When true, removes collisionOverride from target.' },
      },
      required: ['targetKind', 'targetId'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      targetKind: { type: 'string' },
      targetId: { type: 'string' },
      revision: { type: 'string' },
      digest: { type: 'string' },
      overrides: { type: 'array', items: { type: 'object' } },
      savedPath: { type: ['string', 'null'] },
    }, ['targetKind', 'targetId', 'revision', 'digest', 'overrides']),
    annotations: { title: 'Set or Clear Physical/Collision Override', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'contact.enable_sets',
    title: 'Enable or Configure Assembly Contact Sets',
    description: 'Enable or configure physical Contact Sets on the active assembly document (`enabled`, `allComponents`, `clearanceMm`, `frictionCoefficient`).',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'Enable (true) or disable (false) physical contact sets (default true).' },
        allComponents: { type: 'boolean', description: 'When true, all unordered pairs of distinct non-hidden occurrences participate.' },
        clearanceMm: { type: 'number', minimum: 0, description: 'Optional minimum Euclidean clearance margin in mm (>= 0).' },
        frictionCoefficient: { type: 'number', minimum: 0, description: 'Optional Coulomb friction coefficient mu (>= 0).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      enabled: { type: 'boolean' },
      allComponents: { type: 'boolean' },
      pairs: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      resolvedPairs: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      clearanceMm: { type: 'number' },
      frictionCoefficient: { type: 'number' },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'enabled', 'allComponents', 'pairs', 'resolvedPairs']),
    annotations: { title: 'Enable or Configure Assembly Contact Sets', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'contact.add_pair',
    title: 'Add Assembly Contact Pair',
    description: 'Add an unordered physical contact pair `[occurrenceA, occurrenceB]` to the active document Contact Sets.',
    inputSchema: {
      type: 'object',
      properties: {
        occurrenceA: { type: 'string', minLength: 1, description: 'First assembly occurrence ID (or "base").' },
        occurrenceB: { type: 'string', minLength: 1, description: 'Second distinct assembly occurrence ID.' },
      },
      required: ['occurrenceA', 'occurrenceB'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      pair: { type: 'array', items: { type: 'string' } },
      added: { type: 'boolean' },
      enabled: { type: 'boolean' },
      allComponents: { type: 'boolean' },
      pairs: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      resolvedPairs: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      savedPath: { type: ['string', 'null'] },
    }, ['revision', 'digest', 'pair', 'added', 'pairs', 'resolvedPairs']),
    annotations: { title: 'Add Assembly Contact Pair', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'contact.list',
    title: 'List Assembly Contact Sets',
    description: 'Inspect configured and active resolved physical contact pairs on the active assembly document.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional .bcad file path (defaults to current active session document).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      revision: { type: 'string' },
      digest: { type: 'string' },
      enabled: { type: 'boolean' },
      allComponents: { type: 'boolean' },
      pairs: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      resolvedPairs: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
      clearanceMm: { type: 'number' },
      frictionCoefficient: { type: 'number' },
    }, ['revision', 'digest', 'enabled', 'allComponents', 'pairs', 'resolvedPairs']),
    annotations: { title: 'List Assembly Contact Sets', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'insert_linked_design',
    title: 'Insert Linked Sub-Assembly or Part Occurrence with Configuration Binding',
    description: 'Inserts a linked external part/sub-assembly (.bcad file in workspace or inline StudioDoc, or existing registered sourceId) as a new occurrence with independent per-occurrence configurationId/configurationRowId and parameterOverrides (#3870).',
    inputSchema: {
      type: 'object',
      properties: {
        sourcePath: { type: 'string', minLength: 1, description: 'Workspace-scoped path to external .bcad file.' },
        doc: { type: 'object', description: 'Optional inline StudioDoc (alternative to sourcePath or already-registered sourceId).' },
        sourceId: { type: 'string', minLength: 1, description: 'Optional stable linked design ID (reuses registered design if present).' },
        name: { type: 'string', minLength: 1 },
        rev: { type: 'string', minLength: 1 },
        configurationRowId: { type: 'string', minLength: 1 },
        configurationId: { type: 'string', minLength: 1 },
        parameterOverrides: { type: 'object', additionalProperties: { type: 'number' } },
        position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
        rotation: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
        grounded: { type: 'boolean' },
        frameIsolation: { type: 'string', enum: ['shared', 'local-only'] },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      occurrenceId: { type: 'string' },
      sourceId: { type: 'string' },
      sourceDigest: { type: 'string' },
      configurationRowId: { type: 'string' },
      configurationId: { type: 'string' },
      partNumber: { type: 'string' },
      problems: { type: 'array', items: { type: 'object' } },
      revision: { type: 'string' },
      digest: { type: 'string' },
      savedPath: { type: ['string', 'null'] },
    }, ['occurrenceId', 'sourceId', 'sourceDigest', 'problems', 'revision', 'digest']),
    annotations: { title: 'Insert Linked Design Occurrence', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'set_occurrence_configuration',
    title: 'Set Per-Occurrence Configuration Row & Parameter Overrides',
    description: 'Rebinds an assembly occurrence (and its derived pattern/mirror copies) to a different configurationRowId/configurationId and/or explicit parameterOverrides from its canonical linked design without cumulative drift (#3870).',
    inputSchema: {
      type: 'object',
      properties: {
        occurrenceId: { type: 'string', minLength: 1 },
        configurationRowId: { type: ['string', 'null'] },
        configurationId: { type: ['string', 'null'] },
        parameterOverrides: {
          oneOf: [
            { type: 'null' },
            { type: 'object', additionalProperties: { type: 'number' } },
          ],
        },
      },
      required: ['occurrenceId'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      occurrenceId: { type: 'string' },
      configurationRowId: { type: 'string' },
      configurationId: { type: 'string' },
      partNumber: { type: 'string' },
      problems: { type: 'array', items: { type: 'object' } },
      revision: { type: 'string' },
      digest: { type: 'string' },
      savedPath: { type: ['string', 'null'] },
    }, ['occurrenceId', 'problems', 'revision', 'digest']),
    annotations: { title: 'Set Occurrence Configuration', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'relink_occurrence',
    title: 'Timeline-Safe Single-Occurrence Relink with Downstream Diagnostics',
    description: 'Safely replaces a single occurrence (and its own derived pattern/mirror copies, leaving siblings untouched) with another external .bcad file or inline StudioDoc while preserving timeline order, retargeting mates/patterns/mirrors/cuts, and returning structured relinkDiagnostics (#3870).',
    inputSchema: {
      type: 'object',
      properties: {
        occurrenceId: { type: 'string', minLength: 1 },
        sourcePath: { type: 'string', minLength: 1, description: 'Workspace-scoped path to replacement .bcad file.' },
        doc: { type: 'object', description: 'Optional inline replacement StudioDoc (alternative to sourcePath).' },
        sourceId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        rev: { type: 'string', minLength: 1 },
        configurationRowId: { type: ['string', 'null'] },
        configurationId: { type: ['string', 'null'] },
        parameterOverrides: {
          oneOf: [
            { type: 'null' },
            { type: 'object', additionalProperties: { type: 'number' } },
          ],
        },
      },
      required: ['occurrenceId'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      occurrenceId: { type: 'string' },
      oldSourceId: { type: 'string' },
      newSourceId: { type: 'string' },
      timelineOrderPreserved: { type: 'boolean' },
      retargetedCounts: { type: 'object' },
      relinkDiagnostics: { type: 'array', items: { type: 'object' } },
      problems: { type: 'array', items: { type: 'object' } },
      revision: { type: 'string' },
      digest: { type: 'string' },
      savedPath: { type: ['string', 'null'] },
    }, ['occurrenceId', 'newSourceId', 'timelineOrderPreserved', 'retargetedCounts', 'relinkDiagnostics', 'problems', 'revision', 'digest']),
    annotations: { title: 'Relink Occurrence', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'refresh_linked_designs',
    title: 'Batch Refresh Linked External Designs Across All Configuration Occurrences',
    description: 'Refreshes one or more linked designs from updated workspace .bcad files or inline StudioDocs, re-instantiating every bound configuration occurrence and rematching TopoKey-based mates (#3870).',
    inputSchema: {
      type: 'object',
      properties: {
        sources: {
          type: 'array',
          description: 'Optional list of updated linked design sources. When omitted, reloads all linkedDesigns that specify a sourcePath from workspace.',
          items: {
            type: 'object',
            properties: {
              sourceId: { type: 'string', minLength: 1 },
              sourcePath: { type: 'string', minLength: 1 },
              doc: { type: 'object' },
              name: { type: 'string', minLength: 1 },
              rev: { type: 'string', minLength: 1 },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      refreshedDesignIds: { type: 'array', items: { type: 'string' } },
      updatedOccurrences: { type: 'array', items: { type: 'string' } },
      relinkDiagnostics: { type: 'array', items: { type: 'object' } },
      problems: { type: 'array', items: { type: 'object' } },
      revision: { type: 'string' },
      digest: { type: 'string' },
      savedPath: { type: ['string', 'null'] },
    }, ['refreshedDesignIds', 'updatedOccurrences', 'relinkDiagnostics', 'problems', 'revision', 'digest']),
    annotations: { title: 'Refresh Linked Designs', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'save_with_cache',
    title: 'Save Document with Trusted Geometry Cache Mode',
    description: 'Save the active document (or target .bcad) using explicit cache mode (`embedded` | `store` | `none`) and optional deterministic ZIP or BCADPACK container format (#3869).',
    inputSchema: {
      type: 'object',
      properties: {
        out: { type: 'string', minLength: 1, description: 'Destination .bcad file path (defaults to active session docPath).' },
        cache: { type: 'string', enum: ['embedded', 'store', 'none'], description: 'Cache persistence mode: embedded (in file), store (local content-addressed store only), or none.' },
        cacheDir: { type: 'string', description: 'Optional local content-addressed store directory when cache="store".' },
        containerFormat: { type: 'string', enum: ['bcadpack', 'zip'], description: 'Output container format (default: bcadpack).' },
        buildCommitSha: { type: 'string', description: 'Optional build commit SHA bound into the trust key.' },
      },
      required: ['cache'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      out: { type: 'string' },
      fileSha256: { type: 'string' },
      bytes: { type: 'integer' },
      cacheMode: { type: 'string' },
      containerFormat: { type: 'string' },
      cachedBodyCount: { type: 'integer' },
      adoptable: { type: 'boolean' },
      trustKey: { type: 'object' },
      pluginEntries: { type: 'array', items: { type: 'object' } },
    }, ['out', 'fileSha256', 'bytes', 'cacheMode', 'containerFormat', 'trustKey']),
    annotations: { title: 'Save Document with Trusted Cache Mode', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'inspect_trusted_cache',
    title: 'Inspect Trusted Geometry Cache & Plugin Namespaces',
    description: 'Open a .bcad file (JSON, BCADPACK, or ZIP) using embedded -> local store -> cold rebuild lookup and report cache adoption status, evaluated/reused features, STEP reparse count, and preserved plugins/<plugin-id>/ entries (#3869).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, description: 'Path to .bcad file to inspect.' },
        cacheDir: { type: 'string', description: 'Optional local content-addressed cache store directory.' },
        buildCommitSha: { type: 'string', description: 'Optional expected build commit SHA.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      path: { type: 'string' },
      adopted: { type: 'boolean' },
      cacheSource: { type: 'string' },
      fallbackReason: { type: 'string' },
      evaluatedFeatures: { type: 'array', items: { type: 'string' } },
      reusedFeatures: { type: 'array', items: { type: 'string' } },
      stepReparsedCount: { type: 'integer' },
      outputCount: { type: 'integer' },
      trustKey: { type: 'object' },
      pluginEntries: { type: 'array', items: { type: 'object' } },
    }, ['path', 'adopted', 'cacheSource', 'evaluatedFeatures', 'reusedFeatures', 'stepReparsedCount', 'trustKey']),
    annotations: { title: 'Inspect Trusted Geometry Cache', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'plugin_namespace_data',
    title: 'Read/Write Isolated Plugin Namespace Payload',
    description: 'List, get, set, or delete opaque byte payloads under plugins/<plugin-id>/<relativePath> on the active document without polluting core document JSON schema (#3869).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'set', 'delete'], description: 'Operation to perform.' },
        pluginId: { type: 'string', description: 'Plugin namespace identifier (required for get/set/delete; optional filter for list).' },
        relativePath: { type: 'string', description: 'POSIX relative path inside plugins/<pluginId>/ (required for get/set/delete).' },
        text: { type: 'string', description: 'UTF-8 string payload for action="set".' },
        base64: { type: 'string', description: 'Base64-encoded binary payload for action="set".' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      action: { type: 'string' },
      entries: { type: 'array', items: { type: 'object' } },
      entry: { type: 'object' },
      revision: { type: 'string' },
      savedPath: { type: ['string', 'null'] },
    }, ['action']),
    annotations: { title: 'Isolated Plugin Namespace Data', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'plugin_inspect',
    title: 'Inspect Sandboxed WASM Plugin Archive (No Code Execution)',
    description: 'Read bounded bytes from a WASM plugin .zip archive or directory without compiling or executing code, returning manifest, requested permissions/budgets, declarative UI slots, approvalHash, and archiveHash (#3873).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-scoped path to plugin .zip archive or plugin directory.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      pluginId: { type: 'string' },
      pluginVersion: { type: 'string' },
      name: { type: 'string' },
      approvalHash: { type: 'string' },
      archiveHash: { type: 'string' },
      requestedPermissions: { type: 'object' },
      requestedBudget: { type: 'object' },
      uiSlots: { type: 'object' },
      wasmSummary: { type: 'object' },
    }, ['pluginId', 'approvalHash', 'archiveHash']),
    annotations: { title: 'Inspect Sandboxed WASM Plugin', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'plugin_install',
    title: 'Install or Dry-Run Sandboxed WASM Plugin with Content-Hash Approval',
    description: 'Dry-run inspect or install a WASM plugin into the session approval store. Omitting explicit approvalHash + archiveHash installs in permission-0 unapproved state; mismatched hashes are refused (#3873).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-scoped path to plugin .zip archive or plugin directory.' },
        dryRun: { type: 'boolean', description: 'When true, inspect and return hashes without installing.' },
        dry_run: { type: 'boolean', description: 'Snake-case alias for dryRun.' },
        approvalHash: { type: 'string', description: 'Explicitly approved SHA-256 hash of manifest + WASM module.' },
        archiveHash: { type: 'string', description: 'Explicitly approved SHA-256 hash of full plugin archive.' },
        grantedCommandGroups: { type: 'array', items: { type: 'string' }, description: 'Optional narrower subset of manifest commandGroups to grant.' },
        grantedDirs: { type: 'array', items: { type: 'string' }, description: 'Optional narrower subset of manifest allowedDirs to grant.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      dryRun: { type: 'boolean' },
      installed: { type: 'boolean' },
      approved: { type: 'boolean' },
      pluginId: { type: 'string' },
      approvalHash: { type: 'string' },
      archiveHash: { type: 'string' },
      grantedCommandGroups: { type: 'array', items: { type: 'string' } },
      uiSlots: { type: 'object' },
    }, ['dryRun', 'installed', 'approved', 'pluginId', 'approvalHash', 'archiveHash']),
    annotations: { title: 'Install Sandboxed WASM Plugin', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'plugin_run',
    title: 'Execute Approved Sandboxed WASM Plugin in Atomic Scratch Session',
    description: 'Re-verify runtime archive/approval hashes, execute a declared entry in a fresh sandboxed WASM instance with fuel/memory/stack caps on a scratch copy of the session document, validate all added/modified features, and adopt in one atomic Undo step (#3873).',
    inputSchema: {
      type: 'object',
      properties: {
        pluginId: { type: 'string', description: 'Installed and approved plugin identifier.' },
        entryId: { type: 'string', description: 'Declared manifest entry id to invoke.' },
        input: { type: 'object', description: 'JSON input matching entry inputSchema.' },
        path: { type: 'string', description: 'Optional override archive/dir path (still verified against approved content hashes).' },
      },
      required: ['pluginId', 'entryId'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      pluginId: { type: 'string' },
      entryId: { type: 'string' },
      adopted: { type: 'boolean' },
      addedNodes: { type: 'integer' },
      modifiedNodes: { type: 'integer' },
      bodyCount: { type: 'integer' },
      undoDepth: { type: 'integer' },
      output: {},
      metrics: { type: 'object' },
      revision: { type: 'string' },
      savedPath: { type: ['string', 'null'] },
    }, ['pluginId', 'entryId', 'adopted', 'revision']),
    annotations: { title: 'Run Sandboxed WASM Plugin', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'compare_bodies',
    title: 'Compare Two 3D B-Rep Bodies (Surface Sampling & Deviation Regions)',
    description:
      'Compare two 3D B-Rep bodies (.bcad, .step/.stp, or active session document) using bidirectional surface-sampling nearest distance over a tolerance/4 tessellation, group deviating samples into connected onlyInA/onlyInB regions with source face IDs, and attach exact boolean-measured region volumes without fabricating estimates on boolean failure or open shells.',
    inputSchema: {
      type: 'object',
      properties: {
        pathA: { type: 'string', description: 'Path to body A (.bcad, .step, or .stp). Omit to use active session document.' },
        pathB: { type: 'string', description: 'Path to body B (.bcad, .step, or .stp). Omit to use active session document (requires bodyA/bodyB or pathA).' },
        bodyA: { type: 'string', description: 'Optional body key/id or 0-based index selector within source A.' },
        bodyB: { type: 'string', description: 'Optional body key/id or 0-based index selector within source B.' },
        tolerance: { type: 'number', exclusiveMinimum: 0, maximum: 1000000, description: 'Deviation tolerance in mm (default: 0.01).' },
        spacing: { type: 'number', exclusiveMinimum: 0, maximum: 1000000, description: 'Target uniform surface sample spacing in mm on large triangles (default: 0.5).' },
        maxPoints: { type: 'integer', minimum: 64, maximum: 8000000, description: 'Maximum total surface sample points across both bodies combined (default: 8000000).' },
        segmentsPerQuarter: { type: 'integer', minimum: 2, maximum: 256, description: 'Optional explicit override for curved tessellation segmentsPerQuarter.' },
        measureRegionVolume: { type: 'boolean', description: 'Attempt exact analytic boolean subtraction for per-region volume/CoM (default: true; never fabricates estimates on failure).' },
        clusterRadiusFactor: { type: 'number', minimum: 1, maximum: 20, description: 'Clustering radius multiplier relative to effective sampling spacing (default: 2.25).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string' },
      version: { type: 'integer' },
      identical: { type: 'boolean' },
      verdict: { type: 'string' },
      toleranceMM: { type: 'number' },
      sourceA: { type: 'object' },
      sourceB: { type: 'object' },
      a: { type: 'object' },
      b: { type: 'object' },
      difference: { type: 'object' },
      maxDeviationMM: { type: 'number' },
      meanDeviationMM: { type: 'number' },
      maxDeviationAtoBMM: { type: 'number' },
      maxDeviationBtoAMM: { type: 'number' },
      meanDeviationAtoBMM: { type: 'number' },
      meanDeviationBtoAMM: { type: 'number' },
      sampling: { type: 'object' },
      onlyInA: { type: 'array', items: { type: 'object' } },
      onlyInB: { type: 'array', items: { type: 'object' } },
      warnings: { type: 'array', items: { type: 'string' } },
    }, ['identical', 'verdict', 'toleranceMM', 'a', 'b', 'difference', 'maxDeviationMM', 'meanDeviationMM', 'sampling', 'onlyInA', 'onlyInB', 'warnings']),
    annotations: { title: 'Compare 3D Bodies', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'mesh_check',
    title: 'Diagnose External Triangle Mesh File (.stl / .obj)',
    description:
      'Inspect an external STL or OBJ triangle mesh file for holes, non-manifold edges, inconsistent winding, fins, floaters, degenerate/duplicate triangles, and self-intersections, separating repairable defects from unrepairable defects requiring human review.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, description: 'Path to the input .stl or .obj mesh file.' },
        unit: { type: 'string', enum: ['mm', 'cm', 'm', 'in'], description: 'Source file unit scaled to mm (default: "mm").' },
        strict: { type: 'boolean', description: 'When true, fail `passed` on any hygiene defect (degenerate, duplicates, floaters) in addition to topological defects (default: false).' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string' },
      version: { type: 'integer' },
      path: { type: 'string' },
      format: { type: 'string', enum: ['stl', 'obj'] },
      unit: { type: 'string' },
      strict: { type: 'boolean' },
      sizeMM: { type: 'array', items: { type: 'number' } },
      diagnosis: { type: 'object' },
      defects: { type: 'object' },
      repairableDefectCount: { type: 'integer' },
      unrepairableDefectCount: { type: 'integer' },
      totalDefectCount: { type: 'integer' },
      unrepairableDefects: { type: 'array', items: { type: 'string' } },
      needsHumanReview: { type: 'boolean' },
      passed: { type: 'boolean' },
    }, ['path', 'format', 'unit', 'strict', 'diagnosis', 'defects', 'repairableDefectCount', 'unrepairableDefectCount', 'totalDefectCount', 'passed']),
    annotations: { title: 'Diagnose Mesh File', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'mesh_repair',
    title: 'Repair External Triangle Mesh File (.stl / .obj) & Re-Diagnose',
    description:
      'Repair an external STL or OBJ mesh file (weld, degenerate/duplicate removal, fin pruning, winding orientation, Liepa hole filling, floater removal), write the repaired mesh to a separate output file without modifying the source file, and return post-repair re-diagnosis counts.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, description: 'Path to the input .stl or .obj mesh file.' },
        out: { type: 'string', minLength: 1, description: 'Distinct output path (.stl or .obj) for the repaired mesh; never overwrites `path`.' },
        unit: { type: 'string', enum: ['mm', 'cm', 'm', 'in'], description: 'Source file unit scaled to mm (default: "mm").' },
        strict: { type: 'boolean', description: 'Evaluate `passed` under strict zero-defect mode on the post-repair re-diagnosis (default: false).' },
        steps: {
          type: 'object',
          description: 'Optional repair stage overrides (defaults to all stages enabled).',
          properties: {
            weld: { type: 'boolean' },
            degenerate: { type: 'boolean' },
            fins: { type: 'boolean' },
            orient: { type: 'boolean' },
            fill: {
              oneOf: [
                { type: 'boolean' },
                {
                  type: 'object',
                  properties: {
                    skip: { type: 'array', items: { type: 'integer', minimum: 0 } },
                    coarseness: { type: 'number', exclusiveMinimum: 0 },
                  },
                  additionalProperties: false,
                },
              ],
            },
            floaters: {
              oneOf: [
                { type: 'boolean', enum: [false] },
                {
                  type: 'object',
                  properties: {
                    minFraction: { type: 'number', minimum: 0, maximum: 1 },
                  },
                  required: ['minFraction'],
                  additionalProperties: false,
                },
              ],
            },
            weldDistance: { type: 'number', exclusiveMinimum: 0 },
          },
          additionalProperties: false,
        },
      },
      required: ['path', 'out'],
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      schema: { type: 'string' },
      version: { type: 'integer' },
      inputPath: { type: 'string' },
      out: { type: 'string' },
      format: { type: 'string', enum: ['stl', 'obj'] },
      unit: { type: 'string' },
      strict: { type: 'boolean' },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      steps: { type: 'object' },
      before: { type: 'object' },
      repairReport: { type: 'object' },
      after: { type: 'object' },
      repairableDefectsRemaining: { type: 'integer' },
      unrepairableDefectsRemaining: { type: 'integer' },
      unrepairableDefects: { type: 'array', items: { type: 'string' } },
      needsHumanReview: { type: 'boolean' },
      passed: { type: 'boolean' },
    }, ['inputPath', 'out', 'format', 'bytes', 'sha256', 'before', 'repairReport', 'after', 'repairableDefectsRemaining', 'unrepairableDefectsRemaining', 'passed']),
    annotations: { title: 'Repair Mesh File', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'pcb_import',
    title: 'Import KiCad PCB',
    description: 'Import a KiCad .kicad_pcb file text or disk path into a StudioDoc PCB state with standardized refusal codes.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Raw .kicad_pcb file content (provide `source` or `path`).' },
        path: { type: 'string', description: 'Path to a .kicad_pcb file on disk (provide `source` or `path`).' },
        name: { type: 'string', description: 'Optional display name for the imported PCB document.' },
        out: { type: 'string', description: 'Optional output .bcad / .json path to write the imported StudioDoc.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      path: { type: ['string', 'null'] },
      out: { type: ['string', 'null'] },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
      doc: { type: 'object' },
      summary: { type: 'object' },
    }, ['doc', 'summary']),
    annotations: { title: 'Import KiCad PCB', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'pcb_fit_check',
    title: 'Check PCB Enclosure Fit',
    description: 'Check PCB-to-enclosure fit and separate numeric pass/fail checks from untested items.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'object', description: 'StudioDoc containing PCB data and enclosure geometry (or pass `docPath`).' },
        docPath: { type: 'string', description: 'Optional path to a .bcad / .json StudioDoc file on disk.' },
        fitSpec: { type: 'object', description: 'PcbEnclosureFitSpec JSON specification (or pass `fitSpecPath`).' },
        fitSpecPath: { type: 'string', description: 'Optional path to a PcbEnclosureFitSpec JSON file on disk.' },
        manifest: { type: 'object', description: 'Optional PcbStepManifest JSON object for populated component verification.' },
        manifestPath: { type: 'string', description: 'Optional path to a PcbStepManifest JSON file on disk.' },
        rootBodies: { type: 'array', items: { type: 'object' }, description: 'Optional evaluated root BodyResult list.' },
        evaluateBodies: { type: 'boolean', description: 'When true, evaluate root and instance B-Rep bodies from `doc` before checking fit.' },
        out: { type: 'string', description: 'Optional output JSON path to write the fit report.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      status: { type: 'string', enum: ['pass', 'fail', 'untested'] },
      report: { type: 'object' },
      counts: { type: 'object' },
      untested: { type: 'object' },
      out: { type: ['string', 'null'] },
    }, ['status', 'report', 'counts', 'untested']),
    annotations: { title: 'Check PCB Enclosure Fit', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'pcb_revision_diff',
    title: 'Diff PCB Revisions',
    description: 'Compare two PCB StudioDoc revisions and report board, hole, and component deltas.',
    inputSchema: {
      type: 'object',
      properties: {
        currentDoc: { type: 'object', description: 'Baseline StudioDoc (or pass `currentPath`).' },
        currentPath: { type: 'string', description: 'Optional path to baseline .bcad / .json StudioDoc.' },
        candidateDoc: { type: 'object', description: 'Candidate StudioDoc revision (or pass `candidatePath`).' },
        candidatePath: { type: 'string', description: 'Optional path to candidate .bcad / .json StudioDoc.' },
        currentRevision: { type: 'string', description: 'Optional baseline revision label.' },
        candidateRevision: { type: 'string', description: 'Optional candidate revision label.' },
        toleranceMM: { type: 'number', description: 'Optional geometric comparison tolerance in mm.' },
        out: { type: 'string', description: 'Optional output JSON path to write the diff report.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      report: { type: 'object' },
      summary: { type: 'object' },
      out: { type: ['string', 'null'] },
    }, ['report', 'summary']),
    annotations: { title: 'Diff PCB Revisions', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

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
export function buildCommandsSchemas(filter?: { group?: string; id?: string }): CommandSchemasCatalog {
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

  let mcpStructuredTools: readonly StructuredMcpToolSpec[] = STRUCTURED_MCP_TOOLS;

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
      usage: 'barocss-cad check <file.bcad> [--strict]',
      description: 'Strict B-rep validity, drawing, assembly solve/interference, specification requirement, and 5-state evidence check.',
      exitCodes: { 0: 'All checks passed', 1: 'Refused / B-rep / drawing / assembly error / strict NOT_RUN', 2: 'Usage error', 3: 'Hard requirement failed' },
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
      name: 'pcb',
      usage: 'barocss-cad pcb <import|fit-check|diff> <args...> [--out <path>]',
      description: 'Import KiCad .kicad_pcb boards into StudioDoc, run enclosure fit checks with untested separation, and diff PCB revisions.',
      exitCodes: { 0: 'PCB command completed', 1: 'Refusal or fit failure', 2: 'Usage error' },
    },
    {
      name: 'assembly',
      usage: 'barocss-cad assembly <list|check-interference|joint-reach|bom|explode|export> <doc.bcad> [--min-clearance <mm>] [--target <x,y,z>] [--format <fmt>] [--strict] [--out <path>]',
      description: 'Evaluate B-Rep assembly occurrences, 3-state interference/clearance (PASS/FAIL/NOT_RUN), kinematic reach, BOM, and STEP AP242/robot exports.',
      exitCodes: { 0: 'Assembly probe completed without failure', 1: 'Refusal, unbound evaluator, interference FAIL, or strict NOT_RUN', 2: 'Usage error' },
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
