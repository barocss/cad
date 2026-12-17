// Typed, serializable CAM job data model and MCP tool surface (#3743).
// Wraps @barocss/cad-cae/cam pipeline (#3741) and G-code release gate (#3742/#3751)
// so agents can build, update, serialize, validate, and emit deterministic CAM jobs via MCP.

import {
  buildCamJobFromFeatures,
  type CamPipelineFeatureInput,
  type CamPipelineFeatureKind,
  type CamPipelineJob,
  type CamPipelineSkippedFeature,
  type CamPipelineValidationSummary,
} from './cam-pipeline.js';
import {
  CamGCodeReleaseGateError,
  emitGatedGCode,
  type CamGCodePolicyBypassInput,
  type CamGCodeReleaseArtifact,
  type CamGCodeReleaseMode,
} from './gcode-release-gate.js';
import type { CamCoolantMode, CamPostDialect } from './post-processor.js';
import type { CamCutParams, CamToolSpec, CamZMapSpec } from './cam-toolpath.js';

export const CAM_JOB_SPEC_SCHEMA = 'barocss-cam-job-spec-v1' as const;
export const CAM_JOB_MCP_REPORT_SCHEMA = 'barocss-cam-job-mcp-report' as const;
export const CAM_JOB_MCP_REPORT_VERSION = '1.0' as const;

export const CAM_JOB_MCP_TOOL_NAMES = [
  'cam_job_create',
  'cam_job_add_operation',
  'cam_job_update_operation',
  'cam_job_generate_toolpaths',
  'cam_job_emit_gcode',
] as const;

export type CamJobMcpToolName = (typeof CAM_JOB_MCP_TOOL_NAMES)[number];

export const CAM_JOB_MCP_REFUSAL_CODES = {
  UNKNOWN_TOOL: 'CAM_UNKNOWN_TOOL',
  INVALID_JOB_SPEC: 'CAM_INVALID_JOB_SPEC',
  OPERATION_NOT_FOUND: 'CAM_OPERATION_NOT_FOUND',
  DUPLICATE_OPERATION: 'CAM_DUPLICATE_OPERATION',
  NO_OPERATIONS: 'CAM_NO_OPERATIONS',
  GCODE_RELEASE_BLOCKED: 'CAM_GCODE_RELEASE_BLOCKED',
  EXECUTION_ERROR: 'CAM_EXECUTION_ERROR',
} as const;

export type CamJobMcpRefusalCode =
  (typeof CAM_JOB_MCP_REFUSAL_CODES)[keyof typeof CAM_JOB_MCP_REFUSAL_CODES];

export interface CamJobMcpRefusal {
  readonly code: CamJobMcpRefusalCode;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export interface CamJobMcpToolDescriptor {
  readonly name: CamJobMcpToolName;
  readonly profile: 'manufacturing';
  readonly dataExport: 'offline';
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Record<string, unknown>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
}

export const CAM_JOB_MCP_TOOLS: readonly CamJobMcpToolDescriptor[] = Object.freeze([
  {
    name: 'cam_job_create',
    profile: 'manufacturing',
    dataExport: 'offline',
    description:
      'Create a validated, serializable typed CAM job specification (stock, setup, tools, cut parameters, coolant, post dialect, and operations).',
    inputSchema: {
      type: 'object',
      properties: {
        jobName: { type: 'string' },
        setup: { type: 'string' },
        stock: { type: 'object' },
        millTool: { type: 'object' },
        drillTool: { type: 'object' },
        params: { type: 'object' },
        coolant: { type: 'string', enum: ['off', 'flood', 'mist', 'both'] },
        postDialect: { type: 'string', enum: ['fanuc', 'grbl', 'linuxcnc'] },
        operations: { type: 'array' },
      },
      required: ['jobName', 'millTool', 'params'],
      additionalProperties: false,
    },
  },
  {
    name: 'cam_job_add_operation',
    profile: 'manufacturing',
    dataExport: 'offline',
    description:
      'Immutably append a machining operation (pocket, hole, slot, step, or profile) to an existing CAM job specification.',
    inputSchema: {
      type: 'object',
      properties: {
        job: { type: 'object' },
        operation: { type: 'object' },
      },
      required: ['job', 'operation'],
      additionalProperties: false,
    },
  },
  {
    name: 'cam_job_update_operation',
    profile: 'manufacturing',
    dataExport: 'offline',
    description:
      'Immutably update an existing machining operation by featureId within a CAM job specification.',
    inputSchema: {
      type: 'object',
      properties: {
        job: { type: 'object' },
        featureId: { type: 'string' },
        patch: { type: 'object' },
      },
      required: ['job', 'featureId', 'patch'],
      additionalProperties: false,
    },
  },
  {
    name: 'cam_job_generate_toolpaths',
    profile: 'manufacturing',
    dataExport: 'offline',
    description:
      'Generate deterministic toolpaths from a CAM job specification, returning operations, skipped features with refusal codes, clearance validation, and jobHash.',
    inputSchema: {
      type: 'object',
      properties: {
        job: { type: 'object' },
        simulateZMap: { type: 'boolean' },
      },
      required: ['job'],
      additionalProperties: false,
    },
  },
  {
    name: 'cam_job_emit_gcode',
    profile: 'manufacturing',
    dataExport: 'offline',
    description:
      'Emit preview or release-gated G-code for a CAM job specification using the CNC safety release gate. Refuses release emission if verification fails without an explicit bypass.',
    inputSchema: {
      type: 'object',
      properties: {
        job: { type: 'object' },
        mode: { type: 'string', enum: ['preview', 'release'] },
        bypass: { type: 'object' },
      },
      required: ['job'],
      additionalProperties: false,
    },
  },
]);

export interface CamJobOperationSpec extends CamPipelineFeatureInput {
  readonly kind: CamPipelineFeatureKind;
  readonly coolant?: CamCoolantMode;
}

export interface CamJobSpec {
  readonly schema: typeof CAM_JOB_SPEC_SCHEMA;
  readonly jobName: string;
  readonly setup: string;
  readonly stock?: CamZMapSpec;
  readonly millTool: CamToolSpec;
  readonly drillTool?: CamToolSpec;
  readonly params: CamCutParams;
  readonly coolant: CamCoolantMode;
  readonly postDialect: CamPostDialect;
  readonly operations: readonly CamJobOperationSpec[];
}

export interface CamJobCreateInput {
  readonly jobName: string;
  readonly setup?: string;
  readonly stock?: CamZMapSpec;
  readonly millTool: CamToolSpec;
  readonly drillTool?: CamToolSpec;
  readonly params: CamCutParams;
  readonly coolant?: CamCoolantMode;
  readonly postDialect?: CamPostDialect;
  readonly operations?: readonly CamJobOperationSpec[];
}

export interface CamJobToolpathReport {
  readonly job: CamPipelineJob;
  readonly jobHash: string;
  readonly operationCount: number;
  readonly skipped: readonly CamPipelineSkippedFeature[];
  readonly validation: CamPipelineValidationSummary;
}

export interface CamJobGCodeReport {
  readonly jobHash: string;
  readonly artifact: CamGCodeReleaseArtifact;
  readonly skipped: readonly CamPipelineSkippedFeature[];
}

export type CamJobMcpReport =
  | {
      readonly schema: typeof CAM_JOB_MCP_REPORT_SCHEMA;
      readonly version: typeof CAM_JOB_MCP_REPORT_VERSION;
      readonly ok: true;
      readonly tool: CamJobMcpToolName;
      readonly profile: 'manufacturing';
      readonly dataExport: 'offline';
      readonly result: CamJobSpec | CamJobToolpathReport | CamJobGCodeReport;
    }
  | {
      readonly schema: typeof CAM_JOB_MCP_REPORT_SCHEMA;
      readonly version: typeof CAM_JOB_MCP_REPORT_VERSION;
      readonly ok: false;
      readonly tool: string;
      readonly refusal: CamJobMcpRefusal;
    };

const VALID_FEATURE_KINDS = new Set<CamPipelineFeatureKind>([
  'pocket',
  'hole',
  'slot',
  'step',
  'profile',
]);
const VALID_COOLANTS = new Set<CamCoolantMode>(['off', 'flood', 'mist', 'both']);
const VALID_DIALECTS = new Set<CamPostDialect>(['fanuc', 'grbl', 'linuxcnc']);

function isFinitePositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function validateTool(tool: unknown, label: string): string | null {
  if (!tool || typeof tool !== 'object' || Array.isArray(tool)) {
    return `${label} must be an object`;
  }
  const t = tool as Record<string, unknown>;
  if (typeof t.kind !== 'string' || !t.kind.trim()) {
    return `${label}.kind must be a non-empty string`;
  }
  if (!isFinitePositive(t.diameterMM)) {
    return `${label}.diameterMM must be a finite positive number`;
  }
  return null;
}

function validateCutParams(params: unknown): string | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return 'params must be an object';
  }
  const p = params as Record<string, unknown>;
  if (!isFinitePositive(p.spindleRpm)) return 'params.spindleRpm must be finite and > 0';
  if (!isFinitePositive(p.feedRateMMPerMin)) return 'params.feedRateMMPerMin must be finite and > 0';
  if (!isFiniteNumber(p.safeZMM)) return 'params.safeZMM must be a finite number';
  if (!isFinitePositive(p.stepdownMM)) return 'params.stepdownMM must be finite and > 0';
  return null;
}

function validateOperation(op: unknown, idx: number): string | null {
  if (!op || typeof op !== 'object' || Array.isArray(op)) {
    return `operations[${idx}] must be an object`;
  }
  const o = op as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id.trim()) {
    return `operations[${idx}].id must be a non-empty string`;
  }
  if (typeof o.kind !== 'string' || !VALID_FEATURE_KINDS.has(o.kind as CamPipelineFeatureKind)) {
    return `operations[${idx}].kind must be one of pocket, hole, slot, step, profile`;
  }
  if (!isFiniteNumber(o.topZMM) || !isFiniteNumber(o.bottomZMM)) {
    return `operations[${idx}] topZMM and bottomZMM must be finite numbers`;
  }
  if (o.coolant !== undefined && !VALID_COOLANTS.has(o.coolant as CamCoolantMode)) {
    return `operations[${idx}].coolant must be one of off, flood, mist, both`;
  }
  return null;
}

export function validateCamJobSpec(spec: unknown): string | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return 'job spec must be an object';
  }
  const s = spec as Record<string, unknown>;
  if (s.schema !== undefined && s.schema !== CAM_JOB_SPEC_SCHEMA) {
    return `unsupported schema "${String(s.schema)}", expected "${CAM_JOB_SPEC_SCHEMA}"`;
  }
  if (typeof s.jobName !== 'string' || !s.jobName.trim()) {
    return 'jobName must be a non-empty string';
  }
  if (s.setup !== undefined && (typeof s.setup !== 'string' || !s.setup.trim())) {
    return 'setup must be a non-empty string';
  }
  const millErr = validateTool(s.millTool, 'millTool');
  if (millErr) return millErr;
  if (s.drillTool !== undefined) {
    const drillErr = validateTool(s.drillTool, 'drillTool');
    if (drillErr) return drillErr;
  }
  const paramsErr = validateCutParams(s.params);
  if (paramsErr) return paramsErr;
  if (s.coolant !== undefined && !VALID_COOLANTS.has(s.coolant as CamCoolantMode)) {
    return 'coolant must be one of off, flood, mist, both';
  }
  if (s.postDialect !== undefined && !VALID_DIALECTS.has(s.postDialect as CamPostDialect)) {
    return 'postDialect must be one of fanuc, grbl, linuxcnc';
  }
  if (s.operations !== undefined) {
    if (!Array.isArray(s.operations)) return 'operations must be an array';
    const seen = new Set<string>();
    for (let i = 0; i < s.operations.length; i++) {
      const opErr = validateOperation(s.operations[i], i);
      if (opErr) return opErr;
      const id = (s.operations[i] as CamJobOperationSpec).id;
      if (seen.has(id)) return `duplicate operation id "${id}"`;
      seen.add(id);
    }
  }
  return null;
}

export function createCamJobSpec(input: CamJobCreateInput): CamJobSpec {
  const err = validateCamJobSpec(input);
  if (err) throw new RangeError(`createCamJobSpec: ${err}`);
  const setup = input.setup?.trim() || 'Setup1';
  const operations: CamJobOperationSpec[] = (input.operations ?? []).map((op) => ({
    ...op,
    setup: op.setup || setup,
  }));
  return {
    schema: CAM_JOB_SPEC_SCHEMA,
    jobName: input.jobName.trim(),
    setup,
    ...(input.stock ? { stock: { ...input.stock } } : {}),
    millTool: { ...input.millTool },
    ...(input.drillTool ? { drillTool: { ...input.drillTool } } : {}),
    params: { ...input.params },
    coolant: input.coolant ?? 'flood',
    postDialect: input.postDialect ?? 'grbl',
    operations,
  };
}

export function addCamJobOperation(
  spec: CamJobSpec,
  operation: CamJobOperationSpec,
): CamJobSpec {
  if (spec.operations.some((op) => op.id === operation.id)) {
    throw new RangeError(`duplicate operation id "${operation.id}"`);
  }
  const opErr = validateOperation(operation, spec.operations.length);
  if (opErr) throw new RangeError(opErr);
  return {
    ...spec,
    operations: [
      ...spec.operations,
      { ...operation, setup: operation.setup || spec.setup },
    ],
  };
}

export function updateCamJobOperation(
  spec: CamJobSpec,
  featureId: string,
  patch: Partial<Omit<CamJobOperationSpec, 'id'>>,
): CamJobSpec {
  const idx = spec.operations.findIndex((op) => op.id === featureId);
  if (idx < 0) {
    throw new RangeError(`operation "${featureId}" not found`);
  }
  const updated: CamJobOperationSpec = {
    ...spec.operations[idx],
    ...patch,
    id: featureId,
  };
  const opErr = validateOperation(updated, idx);
  if (opErr) throw new RangeError(opErr);
  const nextOps = spec.operations.slice();
  nextOps[idx] = updated;
  return { ...spec, operations: nextOps };
}

export function serializeCamJobSpec(spec: CamJobSpec): string {
  const err = validateCamJobSpec(spec);
  if (err) throw new RangeError(`serializeCamJobSpec: ${err}`);
  return JSON.stringify(spec, null, 2);
}

export function parseCamJobSpec(json: string): CamJobSpec {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new RangeError(`parseCamJobSpec: invalid JSON (${String(e)})`);
  }
  const err = validateCamJobSpec(parsed);
  if (err) throw new RangeError(`parseCamJobSpec: ${err}`);
  return createCamJobSpec(parsed as CamJobCreateInput);
}

export function runCamJobSpec(
  spec: CamJobSpec,
  options?: { readonly simulateZMap?: boolean },
): CamJobToolpathReport {
  const err = validateCamJobSpec(spec);
  if (err) throw new RangeError(`runCamJobSpec: ${err}`);
  const job = buildCamJobFromFeatures({
    jobName: spec.jobName,
    stock: spec.stock,
    features: spec.operations,
    millTool: spec.millTool,
    drillTool: spec.drillTool,
    params: spec.params,
    simulateZMap: options?.simulateZMap ?? Boolean(spec.stock),
  });
  return {
    job,
    jobHash: job.jobHash,
    operationCount: job.operations.length,
    skipped: job.skipped,
    validation: job.validation,
  };
}

export function emitCamJobGCode(
  spec: CamJobSpec,
  options?: {
    readonly mode?: CamGCodeReleaseMode;
    readonly bypass?: CamGCodePolicyBypassInput;
  },
): CamJobGCodeReport {
  const report = runCamJobSpec(spec);
  const toolpaths = report.job.operations.map((entry) => entry.toolpath);
  const artifact = emitGatedGCode(toolpaths, {
    dialect: spec.postDialect,
    coolant: spec.coolant,
    mode: options?.mode ?? 'preview',
    ...(options?.bypass ? { bypass: options.bypass } : {}),
    verification: spec.stock
      ? {
          stock: spec.stock,
          clearance: {
            safeZMM: spec.params.safeZMM,
          },
        }
      : {
          clearance: {
            safeZMM: spec.params.safeZMM,
          },
        },
  });
  return {
    jobHash: report.jobHash,
    artifact,
    skipped: report.skipped,
  };
}

function fail(tool: string, refusal: CamJobMcpRefusal): CamJobMcpReport {
  return {
    schema: CAM_JOB_MCP_REPORT_SCHEMA,
    version: CAM_JOB_MCP_REPORT_VERSION,
    ok: false,
    tool,
    refusal,
  };
}

function ok(
  tool: CamJobMcpToolName,
  result: CamJobSpec | CamJobToolpathReport | CamJobGCodeReport,
): CamJobMcpReport {
  return {
    schema: CAM_JOB_MCP_REPORT_SCHEMA,
    version: CAM_JOB_MCP_REPORT_VERSION,
    ok: true,
    tool,
    profile: 'manufacturing',
    dataExport: 'offline',
    result,
  };
}

export function handleCamJobMcpTool(
  name: string,
  args: Record<string, unknown> | undefined,
): CamJobMcpReport {
  if (!CAM_JOB_MCP_TOOL_NAMES.includes(name as CamJobMcpToolName)) {
    return fail(name, {
      code: CAM_JOB_MCP_REFUSAL_CODES.UNKNOWN_TOOL,
      message: `Unknown CAM job MCP tool: "${name}"`,
    });
  }
  const safeArgs = args ?? {};
  try {
    if (name === 'cam_job_create') {
      const spec = createCamJobSpec(safeArgs as unknown as CamJobCreateInput);
      return ok('cam_job_create', spec);
    }
    if (name === 'cam_job_add_operation') {
      const job = createCamJobSpec(safeArgs.job as CamJobCreateInput);
      const op = safeArgs.operation as CamJobOperationSpec;
      if (job.operations.some((existing) => existing.id === op?.id)) {
        return fail(name, {
          code: CAM_JOB_MCP_REFUSAL_CODES.DUPLICATE_OPERATION,
          message: `Duplicate operation id "${String(op?.id)}"`,
        });
      }
      return ok('cam_job_add_operation', addCamJobOperation(job, op));
    }
    if (name === 'cam_job_update_operation') {
      const job = createCamJobSpec(safeArgs.job as CamJobCreateInput);
      const featureId = String(safeArgs.featureId ?? '');
      if (!job.operations.some((existing) => existing.id === featureId)) {
        return fail(name, {
          code: CAM_JOB_MCP_REFUSAL_CODES.OPERATION_NOT_FOUND,
          message: `Operation "${featureId}" not found`,
        });
      }
      return ok(
        'cam_job_update_operation',
        updateCamJobOperation(
          job,
          featureId,
          (safeArgs.patch ?? {}) as Partial<Omit<CamJobOperationSpec, 'id'>>,
        ),
      );
    }
    if (name === 'cam_job_generate_toolpaths') {
      const job = createCamJobSpec(safeArgs.job as CamJobCreateInput);
      return ok(
        'cam_job_generate_toolpaths',
        runCamJobSpec(job, {
          simulateZMap:
            typeof safeArgs.simulateZMap === 'boolean' ? safeArgs.simulateZMap : undefined,
        }),
      );
    }
    if (name === 'cam_job_emit_gcode') {
      const job = createCamJobSpec(safeArgs.job as CamJobCreateInput);
      if (job.operations.length === 0) {
        return fail(name, {
          code: CAM_JOB_MCP_REFUSAL_CODES.NO_OPERATIONS,
          message: 'Cannot emit G-code for a CAM job with zero operations',
        });
      }
      const mode: CamGCodeReleaseMode =
        safeArgs.mode === 'release' ? 'release' : 'preview';
      const bypass =
        safeArgs.bypass && typeof safeArgs.bypass === 'object'
          ? (safeArgs.bypass as CamGCodePolicyBypassInput)
          : undefined;
      return ok('cam_job_emit_gcode', emitCamJobGCode(job, { mode, bypass }));
    }
  } catch (err) {
    if (err instanceof CamGCodeReleaseGateError) {
      return fail(name, {
        code: CAM_JOB_MCP_REFUSAL_CODES.GCODE_RELEASE_BLOCKED,
        message: err.message,
      });
    }
    if (err instanceof RangeError) {
      return fail(name, {
        code: CAM_JOB_MCP_REFUSAL_CODES.INVALID_JOB_SPEC,
        message: err.message,
      });
    }
    return fail(name, {
      code: CAM_JOB_MCP_REFUSAL_CODES.EXECUTION_ERROR,
      message: err instanceof Error ? err.message : String(err),
    });
  }
  return fail(name, {
    code: CAM_JOB_MCP_REFUSAL_CODES.UNKNOWN_TOOL,
    message: `Unhandled CAM job MCP tool: "${name}"`,
  });
}
