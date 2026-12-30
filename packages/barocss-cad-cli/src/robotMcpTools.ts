// Robot MCP tool surface, export bundle hashing, recursive input safety guards, and typed refusal mapping (#3718).
// Mirrors all 15 robot tools from @barocss/cad-model chat/robot.ts without pulling heavy kernel runtime modules
// into lightweight CLI/MCP checks.
import { createHash } from 'node:crypto';
import { isPlainRecord as isPlainObject } from './pathGuard.ts';

export const ROBOT_MCP_REPORT_SCHEMA = 'barocss-robot-mcp-report' as const;
export const ROBOT_MCP_REPORT_VERSION = '1.0' as const;

export const ROBOT_COLLISION_MODES_CLI = [
  'box',
  'convex_hull',
  'multi_convex',
  'exact_mesh',
] as const;
export type RobotCollisionModeCli = (typeof ROBOT_COLLISION_MODES_CLI)[number];

export const ROBOT_MCP_TOOL_NAMES = [
  'get_joints',
  'set_joints',
  'set_frames',
  'forward_kinematics',
  'link_inertia',
  'export_urdf',
  'export_mjcf',
  'sweep_path',
  'gravity_torques',
  'motion_torques',
  'size_actuators',
  'set_pose',
  'set_waypoint',
  'check_path',
  'play_motion',
] as const;

export type RobotMcpToolName = (typeof ROBOT_MCP_TOOL_NAMES)[number];
export type RobotMcpToolCategory = 'read' | 'export' | 'preview' | 'write';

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
  FRAME_NAME: 'FRAME_NAME',
  FRAME_POSE: 'FRAME_POSE',
  FRAME_LINK_MISSING: 'FRAME_LINK_MISSING',
  NO_LINK: 'NO_LINK',
  NO_JOINTS: 'NO_JOINTS',
  NO_FRAME: 'NO_FRAME',
  BAD_VALUES: 'BAD_VALUES',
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
    name: 'set_joints',
    category: 'write',
    description:
      'Sets the robot base link ("base" or a part id) and joint limits/ratings ({lower, upper, effort, velocity} or null to clear). Mutates the session document.',
    input_schema: {
      type: 'object',
      properties: {
        base: { type: 'string' },
        joints: { type: 'object', additionalProperties: { type: ['object', 'null'] } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_frames',
    category: 'write',
    description:
      'Adds, replaces (by name), or removes (null) robot tool/sensor frames on links (position mm, rotation deg, kind tool|sensor). Mutates the session document.',
    input_schema: {
      type: 'object',
      properties: {
        frames: { type: 'object', additionalProperties: { type: ['object', 'null'] } },
      },
      required: ['frames'],
      additionalProperties: false,
    },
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
    name: 'export_urdf',
    category: 'export',
    description:
      'Exports the robot as URDF (SI) with mesh file bundle, structural check issues, notes, and SHA-256 content hashes.',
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
      'Exports the robot as a MuJoCo MJCF model with mesh file bundle, structural check issues, notes, and SHA-256 content hashes.',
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
    name: 'sweep_path',
    category: 'read',
    description:
      'Certifies a straight joint-space move from "from" to "to" for link-to-link collisions via conservative advancement. Read-only.',
    input_schema: {
      type: 'object',
      properties: {
        from: { type: 'object', additionalProperties: { type: 'number' } },
        to: { type: 'object', additionalProperties: { type: 'number' } },
      },
      required: ['to'],
      additionalProperties: false,
    },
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
    name: 'size_actuators',
    category: 'read',
    description:
      'Sizes motor and reducer combinations per turning joint over a repeated move cycle with dwell, thermal/speed/inertia/L10 checks. Read-only.',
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
        dwell: { type: 'number' },
        serviceLife: { type: 'number' },
        inertia_ratio_max: { type: 'number' },
        stopDeceleration: { type: 'number' },
        coupled: { type: 'boolean' },
        motors: { type: 'array', items: { type: 'object' } },
        reducers: { type: 'array', items: { type: 'object' } },
        only_given: { type: 'boolean' },
      },
      required: ['to', 'profile'],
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
  {
    name: 'set_waypoint',
    category: 'write',
    description:
      'Records, updates, or removes waypoints and motion limits on a named robot motion stored in the document. Mutates the session document.',
    input_schema: {
      type: 'object',
      properties: {
        motion: { type: 'string' },
        values: { type: 'object', additionalProperties: { type: 'number' } },
        at: { type: 'integer' },
        remove: { type: 'integer' },
        limits: { type: 'object', additionalProperties: { type: 'object' } },
      },
      required: ['motion'],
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
    name: 'play_motion',
    category: 'read',
    description:
      'Samples a stored robot motion evenly over its duration (default 30 samples, range 2–200), returning joint values and link placements. Read-only.',
    input_schema: {
      type: 'object',
      properties: {
        motion: { type: 'string' },
        samples: { type: 'integer' },
      },
      required: ['motion'],
      additionalProperties: false,
    },
  },
]);

export interface RobotExportBinaryFile {
  readonly path: string;
  readonly data: Uint8Array | string;
}

export interface RobotToolExecutionSuccess {
  readonly content: unknown;
  readonly changed: boolean;
  readonly summary: string;
  readonly exportFiles?: readonly RobotExportBinaryFile[];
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

export interface RobotExportHashes {
  readonly xmlSha256: string;
  readonly bundleSha256: string;
  readonly files: readonly RobotExportFileHash[];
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
      readonly exportHashes?: RobotExportHashes;
    }
  | {
      readonly schema: typeof ROBOT_MCP_REPORT_SCHEMA;
      readonly version: typeof ROBOT_MCP_REPORT_VERSION;
      readonly ok: false;
      readonly tool: string;
      readonly refusal: RobotMcpRefusal;
    };

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ARG_DEPTH = 32;

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function isFiniteNumericRecord(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  return Object.values(v).every((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * Recursively rejects prototype-polluting own keys (`__proto__`, `constructor`, `prototype`),
 * non-finite numbers (`NaN`, `±Infinity`), circular structures, and excessive nesting depth.
 */
export function validateRobotInputSafety(
  value: unknown,
  toolName: string,
  path = 'arguments',
  depth = 0,
  seen = new WeakSet<object>(),
): RobotMcpRefusal | null {
  if (depth > MAX_ARG_DEPTH) {
    return {
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: `${toolName}: "${path}" exceeds maximum nesting depth (${MAX_ARG_DEPTH}).`,
    };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${toolName}: "${path}" must be a finite number (got ${String(value)}).`,
      };
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  if (seen.has(value)) {
    return {
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: `${toolName}: "${path}" contains a circular reference.`,
    };
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const err = validateRobotInputSafety(value[i], toolName, `${path}[${i}]`, depth + 1, seen);
        if (err) return err;
      }
      return null;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        return {
          code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
          message: `${toolName}: forbidden prototype-polluting key "${key}" in "${path}".`,
        };
      }
      const err = validateRobotInputSafety(
        (value as Record<string, unknown>)[key],
        toolName,
        `${path}.${key}`,
        depth + 1,
        seen,
      );
      if (err) return err;
    }
    return null;
  } finally {
    seen.delete(value);
  }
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
  const safetyErr = validateRobotInputSafety(args, tool.name);
  if (safetyErr) return safetyErr;

  const required = tool.input_schema.required ?? [];
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${tool.name}: missing required parameter "${key}"`,
      };
    }
  }
  const extra = Object.keys(args).filter((k) => !Object.prototype.hasOwnProperty.call(tool.input_schema.properties, k));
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
  if (
    (tool.name === 'check_path' || tool.name === 'play_motion' || tool.name === 'set_waypoint') &&
    (typeof args.motion !== 'string' || !args.motion.trim())
  ) {
    return {
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: `${tool.name}: "motion" must be a non-empty string`,
    };
  }
  if (tool.name === 'play_motion' && args.samples !== undefined) {
    if (typeof args.samples !== 'number' || !Number.isInteger(args.samples) || args.samples < 2 || args.samples > 200) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'play_motion: "samples" must be an integer between 2 and 200',
      };
    }
  }
  if (tool.name === 'set_waypoint') {
    for (const f of ['at', 'remove'] as const) {
      if (args[f] !== undefined && (typeof args[f] !== 'number' || !Number.isInteger(args[f]))) {
        return {
          code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
          message: `set_waypoint: "${f}" must be an integer`,
        };
      }
    }
    if (args.limits !== undefined && !isPlainObject(args.limits)) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'set_waypoint: "limits" must be an object mapping joint keys or "default" to limit objects',
      };
    }
  }
  if (tool.name === 'set_joints') {
    if (args.base !== undefined && (typeof args.base !== 'string' || !args.base.trim())) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'set_joints: "base" must be a non-empty string',
      };
    }
    if (args.joints !== undefined && !isPlainObject(args.joints)) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'set_joints: "joints" must be an object mapping joint keys to settings or null',
      };
    }
  }
  if (tool.name === 'set_frames') {
    if (!isPlainObject(args.frames) || Object.keys(args.frames).length === 0) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'set_frames: "frames" must be a non-empty object mapping frame names to definitions or null',
      };
    }
  }
  if (
    (tool.name === 'motion_torques' || tool.name === 'size_actuators') &&
    args.profile !== 'trapezoid' &&
    args.profile !== 's-curve'
  ) {
    return {
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: `${tool.name}: "profile" must be "trapezoid" or "s-curve"`,
    };
  }
  if (tool.name === 'size_actuators') {
    if (args.dwell !== undefined && (typeof args.dwell !== 'number' || !Number.isFinite(args.dwell) || args.dwell < 0)) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: 'size_actuators: "dwell" must be a finite number >= 0',
      };
    }
    for (const f of ['serviceLife', 'inertia_ratio_max', 'stopDeceleration'] as const) {
      const v = args[f];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0))) {
        return {
          code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
          message: `size_actuators: "${f}" must be a finite number > 0`,
        };
      }
    }
    for (const f of ['coupled', 'only_given'] as const) {
      if (args[f] !== undefined && typeof args[f] !== 'boolean') {
        return {
          code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
          message: `size_actuators: "${f}" must be a boolean`,
        };
      }
    }
    for (const f of ['motors', 'reducers'] as const) {
      const v = args[f];
      if (v !== undefined && (!Array.isArray(v) || v.some((entry) => !isPlainObject(entry)))) {
        return {
          code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
          message: `size_actuators: "${f}" must be an array of objects`,
        };
      }
    }
  }
  if (tool.name === 'export_urdf' || tool.name === 'export_mjcf') {
    if (args.name !== undefined && (typeof args.name !== 'string' || !args.name.trim())) {
      return {
        code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
        message: `${tool.name}: "name" must be a non-empty string`,
      };
    }
    if (args.leave_out !== undefined) {
      if (!Array.isArray(args.leave_out) || args.leave_out.some((x) => x !== 'cam')) {
        return {
          code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
          message: `${tool.name}: "leave_out" must be an array containing only "cam"`,
        };
      }
    }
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
  exportFiles?: readonly RobotExportBinaryFile[],
): RobotExportHashes | undefined {
  if (tool !== 'export_urdf' && tool !== 'export_mjcf') return undefined;
  if (!isPlainObject(content)) return undefined;
  const xml = tool === 'export_urdf' ? content.urdf : content.mjcf;
  if (typeof xml !== 'string') return undefined;
  const xmlSha256 = sha256Hex(xml);

  let files: RobotExportFileHash[];
  if (Array.isArray(exportFiles)) {
    files = exportFiles.map((f) => ({
      path: f.path,
      bytes: typeof f.data === 'string' ? Buffer.byteLength(f.data) : f.data.byteLength,
      sha256: sha256Hex(f.data),
    }));
  } else {
    const rawFiles = Array.isArray(content.files) ? content.files : [];
    files = rawFiles
      .filter((f): f is Record<string, unknown> => isPlainObject(f))
      .map((f) => {
        const path = typeof f.path === 'string' ? f.path : '';
        const bytes = typeof f.bytes === 'number' && Number.isFinite(f.bytes) ? f.bytes : 0;
        const data = f.data;
        if (data instanceof Uint8Array || typeof data === 'string') {
          return {
            path,
            bytes: typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength,
            sha256: sha256Hex(data),
          };
        }
        return { path, bytes };
      });
  }

  const canonicalManifest = JSON.stringify({
    xmlSha256,
    files: [...files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((f) => ({ path: f.path, bytes: f.bytes, ...(f.sha256 ? { sha256: f.sha256 } : {}) })),
  });
  return { xmlSha256, bundleSha256: sha256Hex(canonicalManifest), files };
}

export async function handleRobotMcpTool(
  name: string,
  args: unknown,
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
  if (args !== undefined && !isPlainObject(args)) {
    return fail(name, {
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: `${tool.name}: arguments must be a JSON object`,
    });
  }
  const safeArgs = args ?? {};
  const invalid = validateArgs(tool, safeArgs);
  if (invalid) return fail(name, invalid);

  const res = await deps.runRobotTool(tool.name, safeArgs);
  if ('error' in res) {
    return fail(name, parseRefusal(res.error));
  }
  const exportHashes = buildExportHashes(tool.name, res.content, res.exportFiles);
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
