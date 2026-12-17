// Robot MCP tool surface, export bundle hashing, and typed refusal mapping (#3718).
// Mirrors the read, validation, pose-preview, and export tools from @barocss/cad-model chat/robot.ts
// without pulling heavy kernel runtime modules into lightweight CLI/MCP checks.
import { createHash } from 'node:crypto';

export const ROBOT_MCP_REPORT_SCHEMA = 'barocss-robot-mcp-report' as const;
export const ROBOT_MCP_REPORT_VERSION = '1.0' as const;

export const ROBOT_MCP_TOOL_NAMES = [
  'get_joints',
  'forward_kinematics',
  'link_inertia',
  'gravity_torques',
  'motion_torques',
  'check_path',
  'export_urdf',
  'export_mjcf',
  'set_pose',
] as const;

export type RobotMcpToolName = (typeof ROBOT_MCP_TOOL_NAMES)[number];
export type RobotMcpToolCategory = 'read' | 'export' | 'preview';

export const ROBOT_MCP_REFUSAL_CODES = {
  UNKNOWN_TOOL: 'ROBOT_UNKNOWN_TOOL',
  INVALID_INPUT: 'ROBOT_INVALID_INPUT',
  UNAVAILABLE: 'ROBOT_UNAVAILABLE',
  JOINT_UNKNOWN: 'JOINT_UNKNOWN',
  JOINT_LIMIT: 'JOINT_LIMIT',
  JOINT_MIMIC: 'JOINT_MIMIC',
  NO_CLOSURE: 'NO_CLOSURE',
  DEAD_POINT: 'DEAD_POINT',
  LOOP_PASSIVE: 'LOOP_PASSIVE',
  CAM_UNSUPPORTED: 'CAM_UNSUPPORTED',
  MOTION_UNSUPPORTED: 'MOTION_UNSUPPORTED',
  LIMITS_BAD: 'LIMITS_BAD',
  LIMITS_MISSING: 'LIMITS_MISSING',
  INERTIA: 'INERTIA',
  NO_HULL: 'NO_HULL',
  MOTION_UNKNOWN: 'MOTION_UNKNOWN',
} as const;

export type RobotMcpRefusalCode =
  (typeof ROBOT_MCP_REFUSAL_CODES)[keyof typeof ROBOT_MCP_REFUSAL_CODES];

export interface RobotMcpRefusal {
  readonly code: RobotMcpRefusalCode | string;
  readonly message: string;
  readonly hint?: string;
}

export interface RobotMcpToolDescriptor {
  readonly name: RobotMcpToolName;
  readonly category: RobotMcpToolCategory;
  readonly description: string;
  readonly input_schema: {
    readonly type: 'object';
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
    readonly additionalProperties: false;
  };
}

export const ROBOT_MCP_TOOLS: readonly RobotMcpToolDescriptor[] = Object.freeze([
  {
    name: 'get_joints',
    category: 'read',
    description:
      'Returns the robot joint tree from the base link: links, joints, loops, gear couplings, typed problems, and export notes.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'forward_kinematics',
    category: 'read',
    description:
      'Evaluates link placements (position mm, rotation deg) for given joint values (deg for turning, mm for sliding). Read-only.',
    input_schema: {
      type: 'object',
      properties: {
        values: { type: 'object', additionalProperties: { type: 'number' } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'link_inertia',
    category: 'read',
    description:
      'Computes per-link mass (g), centre of mass (mm), and inertia tensor (g·mm²) in each link frame (MMGS). Read-only.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'gravity_torques',
    category: 'read',
    description:
      'Computes static gravity torques (N·mm) or forces (N) at a given pose. Read-only.',
    input_schema: {
      type: 'object',
      properties: {
        values: { type: 'object', additionalProperties: { type: 'number' } },
        g: { type: 'array', items: { type: 'number' } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'motion_torques',
    category: 'read',
    description:
      'Computes peak and RMS inverse-dynamics torques for a trapezoid or s-curve joint move. Read-only.',
    input_schema: {
      type: 'object',
      properties: {
        from: { type: 'object', additionalProperties: { type: 'number' } },
        to: { type: 'object', additionalProperties: { type: 'number' } },
        profile: { type: 'string', enum: ['trapezoid', 's-curve'] },
        limits: {
          type: 'object',
          properties: {
            velocity: { type: 'number' },
            acceleration: { type: 'number' },
            jerk: { type: 'number' },
          },
        },
        joint_limits: { type: 'object', additionalProperties: { type: 'object' } },
      },
      required: ['to', 'profile'],
      additionalProperties: false,
    },
  },
  {
    name: 'check_path',
    category: 'read',
    description:
      'Checks a stored robot motion for link collisions along its timing using conservative advancement. Read-only.',
    input_schema: {
      type: 'object',
      properties: { motion: { type: 'string' } },
      required: ['motion'],
      additionalProperties: false,
    },
  },
  {
    name: 'export_urdf',
    category: 'export',
    description:
      'Exports the robot as URDF (SI) with mesh file list, structural check issues, notes, and SHA-256 content hashes.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        leave_out: { type: 'array', items: { type: 'string', enum: ['cam'] } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'export_mjcf',
    category: 'export',
    description:
      'Exports the robot as a MuJoCo MJCF model with mesh file list, structural check issues, notes, and SHA-256 content hashes.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        leave_out: { type: 'array', items: { type: 'string', enum: ['cam'] } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_pose',
    category: 'preview',
    description:
      'Previews the robot at joint values (deg/mm) with limit, mimic, and closed-loop validation. Does not mutate the stored document.',
    input_schema: {
      type: 'object',
      properties: {
        values: { type: 'object', additionalProperties: { type: 'number' } },
      },
      required: ['values'],
      additionalProperties: false,
    },
  },
]);

export interface RobotToolExecutionSuccess {
  readonly content: unknown;
  readonly changed: boolean;
  readonly summary: string;
}

export type RobotToolExecutionResult =
  | RobotToolExecutionSuccess
  | { readonly error: string };

export interface RobotMcpToolDeps {
  runRobotTool: (
    name: RobotMcpToolName,
    args: Record<string, unknown>,
  ) => Promise<RobotToolExecutionResult> | RobotToolExecutionResult;
}

export interface RobotExportFileHash {
  readonly path: string;
  readonly bytes: number;
  readonly sha256?: string;
}

export type RobotMcpOutcome =
  | {
      readonly schema: typeof ROBOT_MCP_REPORT_SCHEMA;
      readonly version: typeof ROBOT_MCP_REPORT_VERSION;
      readonly ok: true;
      readonly tool: RobotMcpToolName;
      readonly category: RobotMcpToolCategory;
      readonly content: unknown;
      readonly changed: boolean;
      readonly summary: string;
      readonly exportHashes?: {
        readonly xmlSha256: string;
        readonly files: readonly RobotExportFileHash[];
      };
    }
  | {
      readonly schema: typeof ROBOT_MCP_REPORT_SCHEMA;
      readonly version: typeof ROBOT_MCP_REPORT_VERSION;
      readonly ok: false;
      readonly tool: string;
      readonly refusal: RobotMcpRefusal;
    };

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function isFiniteNumericRecord(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.values(v as Record<string, unknown>).every(
    (x) => typeof x === 'number' && Number.isFinite(x),
  );
}

function parseRefusal(rawError: string): RobotMcpRefusal {
  const bracketMatch = /\[([A-Z][A-Z0-9_]+)\]/.exec(rawError);
  if (bracketMatch) {
    return { code: bracketMatch[1], message: rawError };
  }
  return { code: ROBOT_MCP_REFUSAL_CODES.UNAVAILABLE, message: rawError };
}

function fail(tool: string, refusal: RobotMcpRefusal): RobotMcpOutcome {
  return {
    schema: ROBOT_MCP_REPORT_SCHEMA,
    version: ROBOT_MCP_REPORT_VERSION,
    ok: false,
    tool,
    refusal,
  };
}

function validateArgs(
  tool: RobotMcpToolDescriptor,
  args: Record<string, unknown>,
): RobotMcpRefusal | null {
  const required = tool.input_schema.required ?? [];
  for (const key of required) {
    if (args[key] === undefined) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${tool.name}: missing required parameter "${key}"`,
      };
    }
  }
  const extra = Object.keys(args).filter((k) => !(k in tool.input_schema.properties));
  if (extra.length > 0) {
    return {
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: `${tool.name}: unexpected parameter(s) ${extra.join(', ')}`,
    };
  }
  for (const key of ['values', 'from', 'to'] as const) {
    if (args[key] !== undefined && !isFiniteNumericRecord(args[key])) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${tool.name}: "${key}" must be an object mapping joint keys to finite numbers`,
      };
    }
  }
  if (tool.name === 'check_path' && (typeof args.motion !== 'string' || !args.motion.trim())) {
    return {
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: 'check_path: "motion" must be a non-empty string',
    };
  }
  if (tool.name === 'motion_torques' && args.profile !== 'trapezoid' && args.profile !== 's-curve') {
    return {
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: 'motion_torques: "profile" must be "trapezoid" or "s-curve"',
    };
  }
  if (args.g !== undefined) {
    if (
      !Array.isArray(args.g) ||
      args.g.length !== 3 ||
      args.g.some((x) => typeof x !== 'number' || !Number.isFinite(x))
    ) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${tool.name}: "g" must be [x, y, z] finite numbers in mm/s²`,
      };
    }
  }
  return null;
}

function buildExportHashes(
  tool: RobotMcpToolName,
  content: unknown,
): { readonly xmlSha256: string; readonly files: readonly RobotExportFileHash[] } | undefined {
  if (tool !== 'export_urdf' && tool !== 'export_mjcf') return undefined;
  if (!content || typeof content !== 'object') return undefined;
  const rec = content as Record<string, unknown>;
  const xml = tool === 'export_urdf' ? rec.urdf : rec.mjcf;
  if (typeof xml !== 'string') return undefined;
  const rawFiles = Array.isArray(rec.files) ? rec.files : [];
  const files: RobotExportFileHash[] = rawFiles
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
    .map((f) => {
      const path = typeof f.path === 'string' ? f.path : '';
      const bytes = typeof f.bytes === 'number' && Number.isFinite(f.bytes) ? f.bytes : 0;
      const data = f.data;
      if (data instanceof Uint8Array || typeof data === 'string') {
        return { path, bytes: typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength, sha256: sha256Hex(data) };
      }
      return { path, bytes };
    });
  return { xmlSha256: sha256Hex(xml), files };
}

export async function handleRobotMcpTool(
  name: string,
  args: Record<string, unknown> | undefined,
  deps: RobotMcpToolDeps,
): Promise<RobotMcpOutcome> {
  const tool = ROBOT_MCP_TOOLS.find((t) => t.name === name);
  if (!tool) {
    return fail(name, {
      code: ROBOT_MCP_REFUSAL_CODES.UNKNOWN_TOOL,
      message: `Unknown robot MCP tool: "${name}"`,
      hint: `Available tools: ${ROBOT_MCP_TOOL_NAMES.join(', ')}`,
    });
  }
  const safeArgs = args ?? {};
  const invalid = validateArgs(tool, safeArgs);
  if (invalid) return fail(name, invalid);

  const res = await deps.runRobotTool(tool.name, safeArgs);
  if ('error' in res) {
    return fail(name, parseRefusal(res.error));
  }
  const exportHashes = buildExportHashes(tool.name, res.content);
  return {
    schema: ROBOT_MCP_REPORT_SCHEMA,
    version: ROBOT_MCP_REPORT_VERSION,
    ok: true,
    tool: tool.name,
    category: tool.category,
    content: res.content,
    changed: res.changed,
    summary: res.summary,
    ...(exportHashes ? { exportHashes } : {}),
  };
}
