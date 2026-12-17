// Typed, serializable CAM job schema, immutable operation builder, deterministic hashing,
// validation refusals, and MCP tool adapter for agent workflows.
// Uses @barocss/cad-model canonical SHA-256 digests so identical inputs always yield identical hashes.

import { digestOf, sha256Text } from '../util/digest';

export const CAM_JOB_SCHEMA = 'barocss-cam-job' as const;
export const CAM_JOB_VERSION = 1 as const;
export const CAM_JOB_MCP_PROFILE = 'manufacturing' as const;

export const CAM_JOB_MCP_TOOL_NAMES = [
  'cam_create_job',
  'cam_add_operation',
  'cam_validate_job',
  'cam_emit_gcode',
] as const;
export type CamJobMcpToolName = (typeof CAM_JOB_MCP_TOOL_NAMES)[number];

export const CAM_JOB_REFUSAL_CODES = [
  'INVALID_STOCK',
  'INVALID_TOOL',
  'INVALID_OPERATION',
  'UNKNOWN_TOOL',
  'TOOL_WIDER_THAN_POCKET',
  'DRILL_DIAMETER_MISMATCH',
  'STEPDOWN_EXCEEDS_TOOL',
  'RELEASE_GATE_BLOCKED',
  'UNKNOWN_MCP_TOOL',
  'INVALID_JOB_JSON',
] as const;
export type CamJobRefusalCode = (typeof CAM_JOB_REFUSAL_CODES)[number];

export type CamJobOperationKind = 'pocket' | 'drill' | 'profile';
export type CamJobCoolant = 'none' | 'flood' | 'mist';
export type CamJobReleaseMode = 'preview-only' | 'gated-release';
export type CamJobToolKind = 'flat-endmill' | 'ball-endmill' | 'drill';

export interface CamJobStock {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly topZMM: number;
  readonly bottomZMM: number;
}

export interface CamJobTool {
  readonly id: string;
  readonly number: number;
  readonly kind: CamJobToolKind;
  readonly diameterMM: number;
  readonly flutes: number;
}

export interface CamJobOperation {
  readonly id: string;
  readonly kind: CamJobOperationKind;
  readonly featureRef: string;
  readonly toolId: string;
  readonly topZMM: number;
  readonly bottomZMM: number;
  readonly stepdownMM: number;
  readonly safeZMM: number;
  readonly feedRateMMPerMin: number;
  readonly spindleRpm: number;
  readonly coolant: CamJobCoolant;
  readonly widthMM?: number;
  readonly diameterMM?: number;
  readonly center?: readonly [number, number];
}

export interface CamJobSpec {
  readonly schema: typeof CAM_JOB_SCHEMA;
  readonly version: typeof CAM_JOB_VERSION;
  readonly jobId: string;
  readonly name: string;
  readonly setup: string;
  readonly postProcessor: string;
  readonly releaseMode: CamJobReleaseMode;
  readonly stock: CamJobStock;
  readonly tools: readonly CamJobTool[];
  readonly operations: readonly CamJobOperation[];
}

export interface CamJobRefusal {
  readonly code: CamJobRefusalCode;
  readonly operationId?: string;
  readonly featureRef?: string;
  readonly message: string;
  readonly fix: string;
}

export interface CamJobValidationReport {
  readonly ok: boolean;
  readonly inputHash: string;
  readonly skippedFeatures: readonly string[];
  readonly refusals: readonly CamJobRefusal[];
  readonly estimatedPasses: number;
}

export interface CamJobGcodeResult {
  readonly ok: boolean;
  readonly inputHash: string;
  readonly releaseMode: CamJobReleaseMode;
  readonly refusals: readonly CamJobRefusal[];
  readonly skippedFeatures: readonly string[];
  readonly gcode?: string;
  readonly gcodeHash?: string;
}

export interface CamJobMcpToolDefinition {
  readonly name: CamJobMcpToolName;
  readonly profile: typeof CAM_JOB_MCP_PROFILE;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export const CAM_JOB_MCP_TOOLS: readonly CamJobMcpToolDefinition[] = [
  {
    name: 'cam_create_job',
    profile: CAM_JOB_MCP_PROFILE,
    description: 'Create an immutable, serializable CAM job with stock, tools, setup, and post-processor selection.',
    inputSchema: {
      type: 'object',
      required: ['jobId', 'name', 'stock', 'tools'],
      properties: {
        jobId: { type: 'string' },
        name: { type: 'string' },
        setup: { type: 'string' },
        postProcessor: { type: 'string' },
        releaseMode: { type: 'string', enum: ['preview-only', 'gated-release'] },
        stock: { type: 'object' },
        tools: { type: 'array' },
        operations: { type: 'array' },
      },
    },
  },
  {
    name: 'cam_add_operation',
    profile: CAM_JOB_MCP_PROFILE,
    description: 'Return a new CAM job with a typed pocket, drill, or profile operation appended.',
    inputSchema: {
      type: 'object',
      required: ['job', 'operation'],
      properties: {
        job: { type: 'object' },
        operation: { type: 'object' },
      },
    },
  },
  {
    name: 'cam_validate_job',
    profile: CAM_JOB_MCP_PROFILE,
    description: 'Validate stock, tools, and every operation in a CAM job, returning structured refusals and skipped features.',
    inputSchema: {
      type: 'object',
      required: ['job'],
      properties: {
        job: { type: 'object' },
      },
    },
  },
  {
    name: 'cam_emit_gcode',
    profile: CAM_JOB_MCP_PROFILE,
    description: 'Emit deterministic G-code preview lines and SHA-256 hash when the job validates and passes the release gate.',
    inputSchema: {
      type: 'object',
      required: ['job'],
      properties: {
        job: { type: 'object' },
      },
    },
  },
];

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function round3(v: number): string {
  return (Math.round(v * 1000) / 1000).toFixed(3);
}

function validateStock(stock: CamJobStock): CamJobRefusal | null {
  if (
    !stock ||
    !isFiniteNumber(stock.minX) ||
    !isFiniteNumber(stock.minY) ||
    !isFiniteNumber(stock.maxX) ||
    !isFiniteNumber(stock.maxY) ||
    !isFiniteNumber(stock.topZMM) ||
    !isFiniteNumber(stock.bottomZMM)
  ) {
    return {
      code: 'INVALID_STOCK',
      message: 'Stock bounds must all be finite numbers.',
      fix: 'Provide finite minX, minY, maxX, maxY, topZMM, and bottomZMM values.',
    };
  }
  if (!(stock.maxX > stock.minX && stock.maxY > stock.minY && stock.topZMM > stock.bottomZMM)) {
    return {
      code: 'INVALID_STOCK',
      message: 'Stock dimensions must be strictly positive along X, Y, and Z.',
      fix: 'Ensure maxX > minX, maxY > minY, and topZMM > bottomZMM.',
    };
  }
  return null;
}

function validateTool(tool: CamJobTool): CamJobRefusal | null {
  if (
    !tool ||
    typeof tool.id !== 'string' ||
    !tool.id.trim() ||
    !Number.isInteger(tool.number) ||
    tool.number < 1 ||
    !isFiniteNumber(tool.diameterMM) ||
    tool.diameterMM <= 0 ||
    !Number.isInteger(tool.flutes) ||
    tool.flutes < 1
  ) {
    return {
      code: 'INVALID_TOOL',
      message: `Tool "${tool?.id ?? '(unnamed)'}" has invalid id, number, diameterMM, or flutes.`,
      fix: 'Provide a non-empty id, positive integer tool number and flute count, and diameterMM > 0.',
    };
  }
  return null;
}

export interface CreateCamJobInput {
  readonly jobId: string;
  readonly name: string;
  readonly setup?: string;
  readonly postProcessor?: string;
  readonly releaseMode?: CamJobReleaseMode;
  readonly stock: CamJobStock;
  readonly tools: readonly CamJobTool[];
  readonly operations?: readonly CamJobOperation[];
}

export function createCamJob(input: CreateCamJobInput): CamJobSpec {
  const jobId = input.jobId.trim();
  const name = input.name.trim();
  if (!jobId || !name) {
    throw new Error('[INVALID_OPERATION] jobId and name must be non-empty strings.');
  }
  const stockRefusal = validateStock(input.stock);
  if (stockRefusal) {
    throw new Error(`[${stockRefusal.code}] ${stockRefusal.message}`);
  }
  for (const tool of input.tools) {
    const toolRefusal = validateTool(tool);
    if (toolRefusal) {
      throw new Error(`[${toolRefusal.code}] ${toolRefusal.message}`);
    }
  }
  return {
    schema: CAM_JOB_SCHEMA,
    version: CAM_JOB_VERSION,
    jobId,
    name,
    setup: (input.setup ?? '+Z').trim() || '+Z',
    postProcessor: (input.postProcessor ?? 'grbl-iso').trim() || 'grbl-iso',
    releaseMode: input.releaseMode ?? 'preview-only',
    stock: { ...input.stock },
    tools: input.tools.map(t => ({ ...t })),
    operations: (input.operations ?? []).map(op => ({
      ...op,
      ...(op.center ? { center: [op.center[0], op.center[1]] as const } : {}),
    })),
  };
}

/** Immutable operation chaining helper: returns a new CamJobSpec without mutating the input job. */
export function addCamJobOperation(job: CamJobSpec, operation: CamJobOperation): CamJobSpec {
  return {
    ...job,
    operations: [
      ...job.operations,
      {
        ...operation,
        ...(operation.center ? { center: [operation.center[0], operation.center[1]] as const } : {}),
      },
    ],
  };
}

/** Canonical deterministic SHA-256 hash of a CamJobSpec. */
export function camJobInputHash(job: CamJobSpec): string {
  return digestOf(job);
}

export function serializeCamJob(job: CamJobSpec): string {
  return JSON.stringify(job);
}

export function parseCamJob(json: string): { ok: true; job: CamJobSpec } | { ok: false; refusal: CamJobRefusal } {
  try {
    const parsed = JSON.parse(json) as Partial<CamJobSpec>;
    if (!parsed || parsed.schema !== CAM_JOB_SCHEMA || parsed.version !== CAM_JOB_VERSION) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_JOB_JSON',
          message: `Expected schema "${CAM_JOB_SCHEMA}" version ${CAM_JOB_VERSION}.`,
          fix: 'Pass a JSON payload produced by serializeCamJob().',
        },
      };
    }
    if (!parsed.jobId || !parsed.name || !parsed.stock || !Array.isArray(parsed.tools) || !Array.isArray(parsed.operations)) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_JOB_JSON',
          message: 'Serialized CAM job is missing required fields.',
          fix: 'Include jobId, name, stock, tools, and operations.',
        },
      };
    }
    const job = createCamJob({
      jobId: parsed.jobId,
      name: parsed.name,
      setup: parsed.setup,
      postProcessor: parsed.postProcessor,
      releaseMode: parsed.releaseMode,
      stock: parsed.stock,
      tools: parsed.tools,
      operations: parsed.operations,
    });
    return { ok: true, job };
  } catch (err) {
    return {
      ok: false,
      refusal: {
        code: 'INVALID_JOB_JSON',
        message: err instanceof Error ? err.message : String(err),
        fix: 'Provide valid serialized CAM job JSON.',
      },
    };
  }
}

export function validateCamJob(job: CamJobSpec): CamJobValidationReport {
  const inputHash = camJobInputHash(job);
  const refusals: CamJobRefusal[] = [];
  const skippedFeatures: string[] = [];
  const toolById = new Map<string, CamJobTool>();

  const stockRefusal = validateStock(job.stock);
  if (stockRefusal) refusals.push(stockRefusal);

  for (const tool of job.tools) {
    const toolRefusal = validateTool(tool);
    if (toolRefusal) {
      refusals.push(toolRefusal);
    } else {
      toolById.set(tool.id, tool);
    }
  }

  let estimatedPasses = 0;
  for (const op of job.operations) {
    const tool = toolById.get(op.toolId);
    if (!tool) {
      skippedFeatures.push(op.featureRef);
      refusals.push({
        code: 'UNKNOWN_TOOL',
        operationId: op.id,
        featureRef: op.featureRef,
        message: `Operation "${op.id}" references unknown tool "${op.toolId}".`,
        fix: 'Add the tool to job.tools or select an existing toolId.',
      });
      continue;
    }

    if (
      !isFiniteNumber(op.topZMM) ||
      !isFiniteNumber(op.bottomZMM) ||
      !isFiniteNumber(op.stepdownMM) ||
      !isFiniteNumber(op.safeZMM) ||
      !isFiniteNumber(op.feedRateMMPerMin) ||
      !isFiniteNumber(op.spindleRpm) ||
      !(op.bottomZMM < op.topZMM) ||
      !(op.safeZMM > op.topZMM) ||
      !(op.stepdownMM > 0) ||
      !(op.feedRateMMPerMin > 0) ||
      !(op.spindleRpm > 0)
    ) {
      skippedFeatures.push(op.featureRef);
      refusals.push({
        code: 'INVALID_OPERATION',
        operationId: op.id,
        featureRef: op.featureRef,
        message: `Operation "${op.id}" has invalid depth, clearance, feed, or spindle values.`,
        fix: 'Ensure bottomZMM < topZMM < safeZMM and positive finite stepdownMM, feedRateMMPerMin, and spindleRpm.',
      });
      continue;
    }

    if (op.stepdownMM > tool.diameterMM) {
      skippedFeatures.push(op.featureRef);
      refusals.push({
        code: 'STEPDOWN_EXCEEDS_TOOL',
        operationId: op.id,
        featureRef: op.featureRef,
        message: `Stepdown (${op.stepdownMM} mm) exceeds tool diameter (${tool.diameterMM} mm) on "${op.id}".`,
        fix: 'Reduce stepdownMM to at most 1.0x tool diameter (typically 0.5x).',
      });
      continue;
    }

    if (op.kind === 'pocket' && op.widthMM !== undefined) {
      if (!isFiniteNumber(op.widthMM) || op.widthMM <= 0 || tool.diameterMM >= op.widthMM) {
        skippedFeatures.push(op.featureRef);
        refusals.push({
          code: 'TOOL_WIDER_THAN_POCKET',
          operationId: op.id,
          featureRef: op.featureRef,
          message: `Tool diameter (${tool.diameterMM} mm) cannot fit inside pocket width (${op.widthMM} mm) on "${op.id}".`,
          fix: 'Select a smaller-diameter endmill strictly narrower than widthMM.',
        });
        continue;
      }
    }

    if (op.kind === 'drill' && op.diameterMM !== undefined) {
      if (!isFiniteNumber(op.diameterMM) || op.diameterMM <= 0 || Math.abs(tool.diameterMM - op.diameterMM) > 0.05) {
        skippedFeatures.push(op.featureRef);
        refusals.push({
          code: 'DRILL_DIAMETER_MISMATCH',
          operationId: op.id,
          featureRef: op.featureRef,
          message: `Tool diameter (${tool.diameterMM} mm) does not match hole diameter (${op.diameterMM} mm) on "${op.id}".`,
          fix: 'Select a drill matching the hole diameter within 0.05 mm.',
        });
        continue;
      }
    }

    estimatedPasses += Math.max(1, Math.ceil((op.topZMM - op.bottomZMM) / op.stepdownMM));
  }

  return {
    ok: refusals.length === 0,
    inputHash,
    skippedFeatures,
    refusals,
    estimatedPasses,
  };
}

/**
 * Emit deterministic G-code program lines and content hash for a validated job.
 * Respects the release gate: refuses emission when releaseMode is `preview-only`.
 */
export function emitCamJobGcode(job: CamJobSpec): CamJobGcodeResult {
  const validation = validateCamJob(job);
  if (!validation.ok) {
    return {
      ok: false,
      inputHash: validation.inputHash,
      releaseMode: job.releaseMode,
      refusals: validation.refusals,
      skippedFeatures: validation.skippedFeatures,
    };
  }
  if (job.releaseMode === 'preview-only') {
    return {
      ok: false,
      inputHash: validation.inputHash,
      releaseMode: job.releaseMode,
      skippedFeatures: validation.skippedFeatures,
      refusals: [
        {
          code: 'RELEASE_GATE_BLOCKED',
          message: 'G-code emission is blocked while releaseMode is "preview-only".',
          fix: 'Complete validation review and switch releaseMode to "gated-release" to emit G-code.',
        },
      ],
    };
  }

  const toolById = new Map(job.tools.map(t => [t.id, t]));
  const lines: string[] = [
    `(JOB ${job.jobId} - ${job.name})`,
    `(POST ${job.postProcessor} | SETUP ${job.setup})`,
    `(INPUT_HASH ${validation.inputHash})`,
    'G90 G21 G17',
  ];

  for (const op of job.operations) {
    const tool = toolById.get(op.toolId)!;
    lines.push(`(OP ${op.id} | ${op.kind.toUpperCase()} | ${op.featureRef})`);
    lines.push(`T${tool.number} M6`);
    lines.push(`S${Math.round(op.spindleRpm)} M3`);
    if (op.coolant === 'flood') lines.push('M8');
    else if (op.coolant === 'mist') lines.push('M7');
    lines.push(`G0 Z${round3(op.safeZMM)}`);

    const cx = op.center ? op.center[0] : (job.stock.minX + job.stock.maxX) * 0.5;
    const cy = op.center ? op.center[1] : (job.stock.minY + job.stock.maxY) * 0.5;
    lines.push(`G0 X${round3(cx)} Y${round3(cy)}`);

    const passes = Math.max(1, Math.ceil((op.topZMM - op.bottomZMM) / op.stepdownMM));
    for (let i = 1; i <= passes; i++) {
      const z = Math.max(op.bottomZMM, op.topZMM - i * op.stepdownMM);
      lines.push(`G1 Z${round3(z)} F${round3(op.feedRateMMPerMin)}`);
      if (op.kind === 'pocket' || op.kind === 'profile') {
        const span = Math.max(1, ((op.widthMM ?? tool.diameterMM * 2) - tool.diameterMM) * 0.5);
        lines.push(`G1 X${round3(cx + span)} Y${round3(cy)} F${round3(op.feedRateMMPerMin)}`);
        lines.push(`G1 X${round3(cx)} Y${round3(cy)}`);
      }
    }
    lines.push(`G0 Z${round3(op.safeZMM)}`);
    if (op.coolant !== 'none') lines.push('M9');
  }

  lines.push('M5');
  lines.push('M30');
  const gcode = lines.join('\n') + '\n';
  return {
    ok: true,
    inputHash: validation.inputHash,
    releaseMode: job.releaseMode,
    refusals: [],
    skippedFeatures: [],
    gcode,
    gcodeHash: sha256Text(gcode),
  };
}

export type CamJobMcpResponse =
  | { readonly ok: true; readonly tool: CamJobMcpToolName; readonly data: unknown }
  | { readonly ok: false; readonly tool: string; readonly refusals: readonly CamJobRefusal[] };

export function handleCamJobMcpTool(name: string, input: Record<string, unknown>): CamJobMcpResponse {
  try {
    switch (name) {
      case 'cam_create_job': {
        const job = createCamJob(input as unknown as CreateCamJobInput);
        return { ok: true, tool: name, data: { job, inputHash: camJobInputHash(job) } };
      }
      case 'cam_add_operation': {
        const job = addCamJobOperation(input.job as CamJobSpec, input.operation as CamJobOperation);
        return { ok: true, tool: name, data: { job, inputHash: camJobInputHash(job) } };
      }
      case 'cam_validate_job': {
        const report = validateCamJob(input.job as CamJobSpec);
        return { ok: report.ok, tool: name, data: report } as CamJobMcpResponse;
      }
      case 'cam_emit_gcode': {
        const result = emitCamJobGcode(input.job as CamJobSpec);
        if (!result.ok) {
          return { ok: false, tool: name, refusals: result.refusals };
        }
        return { ok: true, tool: name, data: result };
      }
      default:
        return {
          ok: false,
          tool: name,
          refusals: [
            {
              code: 'UNKNOWN_MCP_TOOL',
              message: `Unknown CAM job MCP tool "${name}".`,
              fix: `Use one of: ${CAM_JOB_MCP_TOOL_NAMES.join(', ')}.`,
            },
          ],
        };
    }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const match = /^\[([A-Z0-9_]+)\]\s*(.*)$/.exec(raw);
    const code = (match && (CAM_JOB_REFUSAL_CODES as readonly string[]).includes(match[1])
      ? match[1]
      : 'INVALID_OPERATION') as CamJobRefusalCode;
    return {
      ok: false,
      tool: name,
      refusals: [
        {
          code,
          message: match ? match[2] : raw,
          fix: 'Verify job stock, tools, and operation parameters and retry.',
        },
      ],
    };
  }
}
