import { commands, type Command, type Ctx, type Field } from '@barocss/cad-model/app/commands';
import { annotationsOf, outputSchemaOf, type JsonSchema, type ToolAnnotations } from '@barocss/cad-model/chat/contract';
import { CHAT_COMMANDS, COMMAND_DOCS } from '@barocss/cad-model/chat/part/features';
import { TOOLS } from '@barocss/cad-model/chat/toolDefinitions';
import { TOOLS_V2 } from '@barocss/cad-model/chat/toolset';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { coreToolJsonSchemas } from '@barocss/cad-model/schema/tools';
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
        command: { type: 'string', description: 'Modeling command id from commands --schemas (e.g. box, cylinder, sphere, extrude, thin-extrude, fillet, chamfer, hole, shell).' },
        values: { type: 'object', description: 'Named command field values.' },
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
    description: 'Export the active document (or given .bcad path) as deterministic ISO 10303-21 STEP.',
    inputSchema: {
      type: 'object',
      properties: {
        out: { type: 'string', description: 'Optional output .step file path. If omitted, STEP text is returned inline.' },
        path: { type: 'string', description: 'Optional .bcad input path (defaults to active document).' },
        name: { type: 'string' },
        includeContent: { type: 'boolean', description: 'Include full STEP text in response when out is provided (default: false).' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      format: { type: 'string', const: 'step' },
      out: { type: ['string', 'null'] },
      bytes: { type: 'integer' },
      sha256: { type: 'string' },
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
        out: { type: 'string', description: 'Optional path to save the rendered PNG file.' },
        highlight: { type: 'array', items: { type: 'string' } },
        labels: { type: 'string', enum: ['none', 'faces', 'edges', 'both'] },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      imageSha256: { type: 'string' },
      image: { type: 'string' },
      out: { type: ['string', 'null'] },
      views: { type: 'object' },
      notes: { type: 'array', items: { type: 'string' } },
    }, ['imageSha256', 'views']),
    annotations: { title: 'Render Headless PNG Preview', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
        out: { type: 'string', description: 'Optional path to write the generated script text atomically.' },
        preferCommands: { type: 'boolean', description: 'Collapse untouched primitive/feature macros into command calls when exact AST match is verified (default: true).' },
        includeComments: { type: 'boolean', description: 'Include descriptive header comments in js/cli output (default: true).' },
        outDocPath: { type: 'string', description: 'Default output .bcad path embedded in cli shell script format.' },
      },
      additionalProperties: false,
    },
    outputSchema: wrapOutput({
      format: { type: 'string', enum: ['json', 'js', 'cli'] },
      sha256: { type: 'string' },
      out: { type: ['string', 'null'] },
      metadata: { type: 'object' },
      script: { type: 'object' },
      text: { type: 'string' },
    }, ['format', 'sha256', 'metadata', 'script', 'text']),
    annotations: { title: 'Export Timeline Script', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    annotations: { title: 'Compare Picture Silhouette Diff', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
      passed: { type: 'boolean' },
      heatmapSvg: { type: 'string' },
    }, ['bodyKey', 'material', 'converged', 'maxVonMisesMPa', 'minSafetyFactor', 'maxDisplacementMM', 'passed']),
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
      passed: { type: 'boolean' },
    }, ['bodyKey', 'material', 'mode', 'converged', 'minTempC', 'maxTempC', 'meanTempC', 'passed']),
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
      usage: 'barocss-cad check <file.bcad>',
      description: 'Strict B-rep validity, drawing, assembly solve/interference, and specification requirement check.',
      exitCodes: { 0: 'All checks passed', 1: 'Refused / B-rep / drawing / assembly error', 2: 'Usage error', 3: 'Hard requirement failed' },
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
    mcpStructuredTools,
    cliCommands,
  };
}
