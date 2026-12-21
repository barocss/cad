// Unified external MCP & CLI assembly/robot lifecycle registry and standardized refusal codes (#4412).
// Pure TypeScript with zero heavy workspace runtime imports so it can be shared cleanly across CLI/MCP/tests.

export const ASSEMBLY_ROBOT_REFUSAL_CODES = {
  TOOL_UNKNOWN: 'ASSEMBLY_TOOL_UNKNOWN',
  CLI_UNKNOWN_SUBCOMMAND: 'ASSEMBLY_CLI_UNKNOWN_SUBCOMMAND',
  CLI_MISSING_ARG: 'ASSEMBLY_CLI_MISSING_ARG',
  INVALID_PATH: 'ASSEMBLY_INVALID_PATH',
  OCCURRENCE_NOT_FOUND: 'ASSEMBLY_OCCURRENCE_NOT_FOUND',
  DUPLICATE_OCCURRENCE: 'ASSEMBLY_DUPLICATE_OCCURRENCE',
  UNSUPPORTED_MATE_KIND: 'ASSEMBLY_UNSUPPORTED_MATE_KIND',
  MATE_TARGET_NOT_FOUND: 'ASSEMBLY_MATE_TARGET_NOT_FOUND',
  MATE_INVALID_PARAMS: 'ASSEMBLY_MATE_INVALID_PARAMS',
  JOINT_NOT_FOUND: 'ASSEMBLY_JOINT_NOT_FOUND',
  JOINT_OUT_OF_RANGE: 'ASSEMBLY_JOINT_OUT_OF_RANGE',
  IK_UNREACHABLE: 'ASSEMBLY_IK_UNREACHABLE',
  GEOMETRY_EVALUATOR_UNBOUND: 'ASSEMBLY_GEOMETRY_EVALUATOR_UNBOUND',
  KINEMATIC_EVALUATOR_UNBOUND: 'ASSEMBLY_KINEMATIC_EVALUATOR_UNBOUND',
  EXPORT_UNSUPPORTED_FORMAT: 'ASSEMBLY_EXPORT_UNSUPPORTED_FORMAT',
  EXPORT_FAILED: 'ASSEMBLY_EXPORT_FAILED',
} as const;

export const ASSEMBLY_PROBE_STATUSES = ['PASS', 'FAIL', 'NOT_RUN'] as const;

export type AssemblyProbeStatus = (typeof ASSEMBLY_PROBE_STATUSES)[number];

export type AssemblyRobotRefusalCode =
  (typeof ASSEMBLY_ROBOT_REFUSAL_CODES)[keyof typeof ASSEMBLY_ROBOT_REFUSAL_CODES];

export interface AssemblyRobotRefusal {
  readonly code: AssemblyRobotRefusalCode;
  readonly message: string;
  readonly details?: Record<string, unknown>;
  readonly hint?: string;
}

export const ASSEMBLY_MATE_KINDS = [
  'fixed',
  'coincident',
  'concentric',
  'parallel',
  'perpendicular',
  'tangent',
  'distance',
  'angle',
  'revolute',
  'slider',
  'cylindrical',
  'planar',
  'ball',
  'rack_pinion',
  'gear',
  'screw',
] as const;

export type AssemblyMateKind = (typeof ASSEMBLY_MATE_KINDS)[number];

export const ASSEMBLY_EXPORT_FORMATS = [
  'step-ap242',
  'urdf',
  'mjcf',
  'sdf',
  'usd',
] as const;

export type AssemblyExportFormat = (typeof ASSEMBLY_EXPORT_FORMATS)[number];

export const ASSEMBLY_ROBOT_LIFECYCLE_TOOL_NAMES = [
  'assembly_list',
  'assembly_create_occurrence',
  'assembly_add_mate',
  'assembly_set_joint',
  'assembly_joint_reach',
  'assembly_check_interference',
  'assembly_bom',
  'assembly_explode',
  'assembly_export',
] as const;

export type AssemblyRobotLifecycleToolName =
  (typeof ASSEMBLY_ROBOT_LIFECYCLE_TOOL_NAMES)[number];

export interface AssemblyRobotMcpToolDescriptor {
  readonly name: AssemblyRobotLifecycleToolName;
  readonly cliSubcommand: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly required: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;
  };
}

export const ASSEMBLY_ROBOT_LIFECYCLE_TOOLS: readonly AssemblyRobotMcpToolDescriptor[] = [
  {
    name: 'assembly_list',
    cliSubcommand: 'assembly list',
    description: 'List assembly occurrences with optional summary and dof_free_only filters.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        summary: { type: 'boolean', description: 'Return compact occurrence fields only.' },
        dof_free_only: { type: 'boolean', description: 'Return only occurrences with remaining DOF > 0.' },
      },
    },
  },
  {
    name: 'assembly_create_occurrence',
    cliSubcommand: 'assembly add-occurrence',
    description: 'Add a part occurrence at the root or under a hierarchical parent slash path (e.g. "Arm:1").',
    inputSchema: {
      type: 'object',
      required: ['path', 'partId'],
      properties: {
        path: { type: 'string', description: 'Hierarchical slash path such as "Arm:1/Pin:1".' },
        partId: { type: 'string', description: 'Referenced part definition identifier.' },
        grounded: { type: 'boolean', description: 'Whether the occurrence is grounded (0 DOF).' },
        dof: { type: 'number', description: 'Optional initial degrees of freedom (defaults to 0 when grounded, else 6).' },
        position: { type: 'array', description: 'Optional initial [x, y, z] placement in millimeters.' },
        rotationDeg: { type: 'array', description: 'Optional initial [rx, ry, rz] Euler angles in degrees.' },
        linkLengthMm: { type: 'number', description: 'Optional kinematic link length in millimeters.' },
      },
    },
  },
  {
    name: 'assembly_add_mate',
    cliSubcommand: 'assembly add-mate',
    description: 'Add one of the 16 canonical assembly mates/joints between two occurrence slash paths.',
    inputSchema: {
      type: 'object',
      required: ['id', 'kind', 'fromPath', 'toPath'],
      properties: {
        id: { type: 'string', description: 'Unique mate or joint identifier.' },
        kind: { type: 'string', enum: ASSEMBLY_MATE_KINDS, description: 'Canonical mate/joint kind.' },
        fromPath: { type: 'string', description: 'First occurrence slash path.' },
        toPath: { type: 'string', description: 'Second occurrence slash path.' },
        min: { type: 'number', description: 'Optional lower joint limit.' },
        max: { type: 'number', description: 'Optional upper joint limit.' },
        value: { type: 'number', description: 'Optional initial joint or dimension value.' },
      },
    },
  },
  {
    name: 'assembly_set_joint',
    cliSubcommand: 'assembly set-joint',
    description: 'Drive a named joint/mate value within its declared limits.',
    inputSchema: {
      type: 'object',
      required: ['jointId', 'value'],
      properties: {
        jointId: { type: 'string', description: 'Target joint identifier.' },
        value: { type: 'number', description: 'Target joint angle/displacement.' },
      },
    },
  },
  {
    name: 'assembly_joint_reach',
    cliSubcommand: 'assembly joint-reach',
    description: 'Evaluate FK/IK reachability for a target TCP pose or distance.',
    inputSchema: {
      type: 'object',
      required: ['target'],
      properties: {
        target: { type: 'array', description: 'Target [x, y, z] position in millimeters.' },
      },
    },
  },
  {
    name: 'assembly_check_interference',
    cliSubcommand: 'assembly check-interference',
    description: 'Report pairwise interference, clearance, and unchecked pairs.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        minClearanceMm: { type: 'number', description: 'Minimum acceptable clearance in millimeters.' },
      },
    },
  },
  {
    name: 'assembly_bom',
    cliSubcommand: 'assembly bom',
    description: 'Build a deterministic Bill of Materials grouped by partId.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {},
    },
  },
  {
    name: 'assembly_explode',
    cliSubcommand: 'assembly explode',
    description: 'Compute deterministic exploded view offsets for all occurrences.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        factor: { type: 'number', description: 'Explosion scale factor (default 1.0).' },
      },
    },
  },
  {
    name: 'assembly_export',
    cliSubcommand: 'assembly export',
    description: 'Export the assembly/robot model to step-ap242, urdf, mjcf, sdf, or usd.',
    inputSchema: {
      type: 'object',
      required: ['format'],
      properties: {
        format: { type: 'string', enum: ASSEMBLY_EXPORT_FORMATS, description: 'Target export format.' },
      },
    },
  },
];

export const ASSEMBLY_ROBOT_CLI_TO_MCP: Readonly<Record<string, AssemblyRobotLifecycleToolName>> =
  Object.fromEntries(
    ASSEMBLY_ROBOT_LIFECYCLE_TOOLS.map((tool) => [tool.cliSubcommand, tool.name]),
  );

export function createAssemblyRobotRefusal(
  code: AssemblyRobotRefusalCode,
  message: string,
  options?: { details?: Record<string, unknown>; hint?: string },
): AssemblyRobotRefusal {
  return {
    code,
    message,
    ...(options?.details ? { details: options.details } : {}),
    ...(options?.hint ? { hint: options.hint } : {}),
  };
}

export interface AssemblyOccurrenceRecord {
  readonly path: string;
  readonly partId: string;
  readonly grounded: boolean;
  readonly dof: number;
  readonly parentPath: string | null;
  readonly position?: readonly [number, number, number];
  readonly rotationDeg?: readonly [number, number, number];
  readonly linkLengthMm?: number;
}

export interface AssemblyMateRecord {
  readonly id: string;
  readonly kind: AssemblyMateKind;
  readonly fromPath: string;
  readonly toPath: string;
  readonly min?: number;
  readonly max?: number;
  value: number;
}

export interface AssemblyRobotState {
  occurrences: AssemblyOccurrenceRecord[];
  mates: AssemblyMateRecord[];
}

export function createEmptyAssemblyRobotState(): AssemblyRobotState {
  return { occurrences: [], mates: [] };
}

export function normalizeOccurrenceSlashPath(rawPath: unknown):
  | { ok: true; path: string; parentPath: string | null }
  | { ok: false; refusal: AssemblyRobotRefusal } {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    return {
      ok: false,
      refusal: createAssemblyRobotRefusal(
        ASSEMBLY_ROBOT_REFUSAL_CODES.INVALID_PATH,
        'Occurrence path must be a non-empty slash-separated string.',
        { hint: 'Use a path such as "Base:1" or "Arm:1/Pin:1".' },
      ),
    };
  }
  const normalized = rawPath.trim().replace(/^\/+|\/+$/g, '');
  const segments = normalized.split('/');
  if (segments.some((s) => s.length === 0 || s === '.' || s === '..' || s.includes('\\'))) {
    return {
      ok: false,
      refusal: createAssemblyRobotRefusal(
        ASSEMBLY_ROBOT_REFUSAL_CODES.INVALID_PATH,
        `Invalid hierarchical occurrence path: "${rawPath}".`,
        { details: { rawPath }, hint: 'Remove empty, ".", "..", or backslash segments.' },
      ),
    };
  }
  const parentPath = segments.length > 1 ? segments.slice(0, -1).join('/') : null;
  return { ok: true, path: segments.join('/'), parentPath };
}

export function resolveOccurrenceSlashPath(
  state: AssemblyRobotState,
  rawPath: unknown,
):
  | { ok: true; occurrence: AssemblyOccurrenceRecord }
  | { ok: false; refusal: AssemblyRobotRefusal } {
  const parsed = normalizeOccurrenceSlashPath(rawPath);
  if (!parsed.ok) return parsed;
  const occurrence = state.occurrences.find((o) => o.path === parsed.path);
  if (!occurrence) {
    return {
      ok: false,
      refusal: createAssemblyRobotRefusal(
        ASSEMBLY_ROBOT_REFUSAL_CODES.OCCURRENCE_NOT_FOUND,
        `Occurrence not found at path "${parsed.path}".`,
        {
          details: { path: parsed.path },
          hint: 'Run "assembly_list" to inspect available occurrence slash paths.',
        },
      ),
    };
  }
  return { ok: true, occurrence };
}

export function filterAssemblyOccurrences(
  occurrences: readonly AssemblyOccurrenceRecord[],
  options?: { summary?: boolean; dof_free_only?: boolean },
): Array<Partial<AssemblyOccurrenceRecord>> {
  const filtered = options?.dof_free_only
    ? occurrences.filter((occ) => occ.dof > 0)
    : [...occurrences];
  if (options?.summary) {
    return filtered.map((occ) => ({
      path: occ.path,
      partId: occ.partId,
      dof: occ.dof,
    }));
  }
  return filtered.map((occ) => ({ ...occ }));
}

export type AssemblyRobotOutcome<T = Record<string, unknown>> =
  | { readonly ok: true; readonly tool: AssemblyRobotLifecycleToolName; readonly data: T }
  | { readonly ok: false; readonly refusal: AssemblyRobotRefusal };

export interface AssemblyInterferenceProbeReport {
  readonly status?: AssemblyProbeStatus;
  readonly interferences: readonly string[];
  readonly clearances: readonly string[];
  readonly unchecked: readonly string[];
  readonly measuredPairCount?: number;
  readonly totalInterferenceVolumeMm3?: number;
  readonly minMeasuredClearanceMm?: number | null;
  readonly unboundOccurrences?: readonly string[];
}

export interface AssemblyReachProbeReport {
  readonly status?: AssemblyProbeStatus;
  readonly reachable: boolean | null;
  readonly distanceMm: number;
  readonly maxReachMm?: number;
  readonly unboundReason?: string;
}

export interface AssemblyRobotToolDeps {
  readonly exportModel?: (state: AssemblyRobotState, format: AssemblyExportFormat) => string;
  readonly checkInterference?: (
    state: AssemblyRobotState,
    minClearanceMm: number,
  ) => AssemblyInterferenceProbeReport;
  readonly solveReach?: (
    state: AssemblyRobotState,
    target: readonly [number, number, number],
  ) => AssemblyReachProbeReport;
}

function parseOptionalVec3Tuple(raw: unknown): readonly [number, number, number] | undefined {
  if (
    Array.isArray(raw)
    && raw.length === 3
    && raw.every((n) => typeof n === 'number' && Number.isFinite(n))
  ) {
    return [raw[0] as number, raw[1] as number, raw[2] as number];
  }
  return undefined;
}

const MATE_KIND_SET: ReadonlySet<string> = new Set(ASSEMBLY_MATE_KINDS);
const EXPORT_FORMAT_SET: ReadonlySet<string> = new Set(ASSEMBLY_EXPORT_FORMATS);

export function handleAssemblyRobotTool(
  toolName: string,
  rawArgs: Record<string, unknown>,
  state: AssemblyRobotState,
  deps?: AssemblyRobotToolDeps,
): AssemblyRobotOutcome {
  switch (toolName) {
    case 'assembly_list': {
      const summary = rawArgs.summary === true;
      const dofFreeOnly = rawArgs.dof_free_only === true;
      const items = filterAssemblyOccurrences(state.occurrences, {
        summary,
        dof_free_only: dofFreeOnly,
      });
      return {
        ok: true,
        tool: 'assembly_list',
        data: {
          count: items.length,
          summary,
          dof_free_only: dofFreeOnly,
          occurrences: items,
        },
      };
    }

    case 'assembly_create_occurrence': {
      const parsed = normalizeOccurrenceSlashPath(rawArgs.path);
      if (!parsed.ok) return parsed;
      const partId = typeof rawArgs.partId === 'string' ? rawArgs.partId.trim() : '';
      if (!partId) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.CLI_MISSING_ARG,
            'Missing required parameter "partId".',
            { details: { param: 'partId' }, hint: 'Provide a non-empty partId string.' },
          ),
        };
      }
      if (state.occurrences.some((o) => o.path === parsed.path)) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.DUPLICATE_OCCURRENCE,
            `Occurrence already exists at path "${parsed.path}".`,
            { details: { path: parsed.path }, hint: 'Choose a unique occurrence slash path.' },
          ),
        };
      }
      const grounded = rawArgs.grounded === true;
      const dof = typeof rawArgs.dof === 'number' && Number.isFinite(rawArgs.dof) && rawArgs.dof >= 0
        ? Math.floor(rawArgs.dof)
        : grounded
          ? 0
          : 6;
      const position = parseOptionalVec3Tuple(rawArgs.position);
      const rotationDeg = parseOptionalVec3Tuple(rawArgs.rotationDeg);
      const linkLengthMm =
        typeof rawArgs.linkLengthMm === 'number' && Number.isFinite(rawArgs.linkLengthMm) && rawArgs.linkLengthMm >= 0
          ? rawArgs.linkLengthMm
          : undefined;
      const occurrence: AssemblyOccurrenceRecord = {
        path: parsed.path,
        partId,
        grounded,
        dof,
        parentPath: parsed.parentPath,
        ...(position ? { position } : {}),
        ...(rotationDeg ? { rotationDeg } : {}),
        ...(linkLengthMm !== undefined ? { linkLengthMm } : {}),
      };
      state.occurrences.push(occurrence);
      return { ok: true, tool: 'assembly_create_occurrence', data: { occurrence } };
    }

    case 'assembly_add_mate': {
      const id = typeof rawArgs.id === 'string' ? rawArgs.id.trim() : '';
      const kind = typeof rawArgs.kind === 'string' ? rawArgs.kind.trim() : '';
      if (!id) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.CLI_MISSING_ARG,
            'Missing required parameter "id".',
            { details: { param: 'id' } },
          ),
        };
      }
      if (!MATE_KIND_SET.has(kind)) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.UNSUPPORTED_MATE_KIND,
            `Unsupported mate kind "${kind}".`,
            {
              details: { kind, supportedKinds: ASSEMBLY_MATE_KINDS },
              hint: `Use one of: ${ASSEMBLY_MATE_KINDS.join(', ')}.`,
            },
          ),
        };
      }
      const fromRes = resolveOccurrenceSlashPath(state, rawArgs.fromPath);
      if (!fromRes.ok) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.MATE_TARGET_NOT_FOUND,
            `Mate source occurrence not found: ${fromRes.refusal.message}`,
            { details: { fromPath: rawArgs.fromPath }, hint: fromRes.refusal.hint },
          ),
        };
      }
      const toRes = resolveOccurrenceSlashPath(state, rawArgs.toPath);
      if (!toRes.ok) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.MATE_TARGET_NOT_FOUND,
            `Mate target occurrence not found: ${toRes.refusal.message}`,
            { details: { toPath: rawArgs.toPath }, hint: toRes.refusal.hint },
          ),
        };
      }
      const min = typeof rawArgs.min === 'number' && Number.isFinite(rawArgs.min) ? rawArgs.min : undefined;
      const max = typeof rawArgs.max === 'number' && Number.isFinite(rawArgs.max) ? rawArgs.max : undefined;
      if (min !== undefined && max !== undefined && min > max) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.MATE_INVALID_PARAMS,
            `Invalid joint limits: min (${min}) > max (${max}).`,
            { details: { min, max }, hint: 'Ensure min <= max.' },
          ),
        };
      }
      const value = typeof rawArgs.value === 'number' && Number.isFinite(rawArgs.value) ? rawArgs.value : 0;
      const mate: AssemblyMateRecord = {
        id,
        kind: kind as AssemblyMateKind,
        fromPath: fromRes.occurrence.path,
        toPath: toRes.occurrence.path,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        value,
      };
      state.mates.push(mate);
      return { ok: true, tool: 'assembly_add_mate', data: { mate } };
    }

    case 'assembly_set_joint': {
      const jointId = typeof rawArgs.jointId === 'string' ? rawArgs.jointId.trim() : '';
      const value = rawArgs.value;
      const mate = state.mates.find((m) => m.id === jointId);
      if (!mate) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.JOINT_NOT_FOUND,
            `Joint "${jointId}" not found.`,
            { details: { jointId }, hint: 'Verify the joint id created with assembly_add_mate.' },
          ),
        };
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.MATE_INVALID_PARAMS,
            'Joint value must be a finite number.',
            { details: { jointId, value } },
          ),
        };
      }
      if ((mate.min !== undefined && value < mate.min) || (mate.max !== undefined && value > mate.max)) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.JOINT_OUT_OF_RANGE,
            `Joint "${jointId}" value ${value} is outside [${mate.min ?? '-inf'}, ${mate.max ?? '+inf'}].`,
            { details: { jointId, value, min: mate.min, max: mate.max } },
          ),
        };
      }
      mate.value = value;
      return { ok: true, tool: 'assembly_set_joint', data: { jointId, value } };
    }

    case 'assembly_joint_reach': {
      const target = rawArgs.target;
      if (
        !Array.isArray(target)
        || target.length !== 3
        || !target.every((n) => typeof n === 'number' && Number.isFinite(n))
      ) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.MATE_INVALID_PARAMS,
            'Target must be a finite [x, y, z] coordinate tuple.',
            { details: { target } },
          ),
        };
      }
      const vec = target as [number, number, number];
      if (!deps?.solveReach) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.KINEMATIC_EVALUATOR_UNBOUND,
            'Cannot run assembly_joint_reach: no kinematic reachability evaluator is bound (probe status: NOT_RUN).',
            {
              details: {
                status: 'NOT_RUN' satisfies AssemblyProbeStatus,
                gap: 'cannot_measure',
                reason: 'kinematic_evaluator_unbound',
                target: vec,
                occurrenceCount: state.occurrences.length,
                mateCount: state.mates.length,
              },
              hint: 'Bind a kinematic reachability evaluator via createBrepAssemblyRobotToolDeps(...) or pass deps.solveReach.',
            },
          ),
        };
      }
      const result = deps.solveReach(state, vec);
      if (result.status === 'NOT_RUN' || result.reachable === null) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.KINEMATIC_EVALUATOR_UNBOUND,
            result.unboundReason ?? 'Cannot run assembly_joint_reach: kinematic chain geometry is unbound (probe status: NOT_RUN).',
            {
              details: {
                status: 'NOT_RUN' satisfies AssemblyProbeStatus,
                gap: 'cannot_measure',
                reason: result.unboundReason ?? 'kinematic_chain_unbound',
                target: vec,
                distanceMm: result.distanceMm,
                ...(result.maxReachMm !== undefined ? { maxReachMm: result.maxReachMm } : {}),
              },
              hint: 'Bind grounded base and link B-Rep solids (or linkLengthMm) before evaluating TCP reachability.',
            },
          ),
        };
      }
      if (!result.reachable) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.IK_UNREACHABLE,
            `Target [${vec.join(', ')}] is outside kinematic reach.`,
            {
              details: {
                status: 'FAIL' satisfies AssemblyProbeStatus,
                gap: 'failed',
                target: vec,
                distanceMm: result.distanceMm,
                ...(result.maxReachMm !== undefined ? { maxReachMm: result.maxReachMm } : {}),
              },
            },
          ),
        };
      }
      return {
        ok: true,
        tool: 'assembly_joint_reach',
        data: {
          ...result,
          status: 'PASS' satisfies AssemblyProbeStatus,
          target: vec,
          reachable: true,
        },
      };
    }

    case 'assembly_check_interference': {
      const minClearanceMm =
        typeof rawArgs.minClearanceMm === 'number' && Number.isFinite(rawArgs.minClearanceMm)
          ? rawArgs.minClearanceMm
          : 0;
      if (!deps?.checkInterference) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.GEOMETRY_EVALUATOR_UNBOUND,
            'Cannot run assembly_check_interference: no B-Rep geometry evaluator is bound (probe status: NOT_RUN).',
            {
              details: {
                status: 'NOT_RUN' satisfies AssemblyProbeStatus,
                gap: 'cannot_measure',
                reason: 'geometry_evaluator_unbound',
                minClearanceMm,
                occurrenceCount: state.occurrences.length,
              },
              hint: 'Bind a B-Rep geometry evaluator via createBrepAssemblyRobotToolDeps(...) or pass deps.checkInterference.',
            },
          ),
        };
      }
      const report = deps.checkInterference(state, minClearanceMm);
      if ((report.unboundOccurrences?.length ?? 0) > 0) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.GEOMETRY_EVALUATOR_UNBOUND,
            `Cannot run assembly_check_interference: missing B-Rep geometry for ${report.unboundOccurrences!.length} occurrence(s) (probe status: NOT_RUN).`,
            {
              details: {
                status: 'NOT_RUN' satisfies AssemblyProbeStatus,
                gap: 'cannot_measure',
                reason: 'missing_occurrence_brep',
                unboundOccurrences: [...report.unboundOccurrences!],
                minClearanceMm,
                occurrenceCount: state.occurrences.length,
              },
              hint: 'Provide evaluated B-Rep solids for every occurrence path or partId in createBrepAssemblyRobotToolDeps(...).',
            },
          ),
        };
      }
      const status: AssemblyProbeStatus =
        report.interferences.length > 0
          ? 'FAIL'
          : report.status === 'NOT_RUN' || report.unchecked.length > 0 || state.occurrences.length === 0
            ? 'NOT_RUN'
            : 'PASS';
      return {
        ok: true,
        tool: 'assembly_check_interference',
        data: {
          ...report,
          status,
          ...(status === 'NOT_RUN'
            ? { gap: state.occurrences.length === 0 ? 'not_attempted' : 'cannot_measure' }
            : status === 'FAIL'
              ? { gap: 'failed' }
              : {}),
          minClearanceMm,
        },
      };
    }

    case 'assembly_bom': {
      const counts = new Map<string, number>();
      for (const occ of state.occurrences) {
        counts.set(occ.partId, (counts.get(occ.partId) ?? 0) + 1);
      }
      const rows = [...counts.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([partId, quantity]) => ({ partId, quantity }));
      return {
        ok: true,
        tool: 'assembly_bom',
        data: { totalInstances: state.occurrences.length, rows },
      };
    }

    case 'assembly_explode': {
      const factor =
        typeof rawArgs.factor === 'number' && Number.isFinite(rawArgs.factor) && rawArgs.factor >= 0
          ? rawArgs.factor
          : 1;
      const offsets = state.occurrences.map((occ, idx) => ({
        path: occ.path,
        offsetMm: [idx * 20 * factor, 0, 0] as [number, number, number],
      }));
      return { ok: true, tool: 'assembly_explode', data: { factor, offsets } };
    }

    case 'assembly_export': {
      const format = typeof rawArgs.format === 'string' ? rawArgs.format.trim().toLowerCase() : '';
      if (!EXPORT_FORMAT_SET.has(format)) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.EXPORT_UNSUPPORTED_FORMAT,
            `Unsupported assembly/robot export format "${format}".`,
            {
              details: { format, supportedFormats: ASSEMBLY_EXPORT_FORMATS },
              hint: `Use one of: ${ASSEMBLY_EXPORT_FORMATS.join(', ')}.`,
            },
          ),
        };
      }
      try {
        const typedFormat = format as AssemblyExportFormat;
        const payload = deps?.exportModel
          ? deps.exportModel(state, typedFormat)
          : `${typedFormat.toUpperCase()} export (${state.occurrences.length} occurrences, ${state.mates.length} mates)`;
        return {
          ok: true,
          tool: 'assembly_export',
          data: {
            format: typedFormat,
            occurrenceCount: state.occurrences.length,
            mateCount: state.mates.length,
            payload,
          },
        };
      } catch (error) {
        return {
          ok: false,
          refusal: createAssemblyRobotRefusal(
            ASSEMBLY_ROBOT_REFUSAL_CODES.EXPORT_FAILED,
            error instanceof Error ? error.message : String(error),
            { details: { format } },
          ),
        };
      }
    }

    default:
      return {
        ok: false,
        refusal: createAssemblyRobotRefusal(
          ASSEMBLY_ROBOT_REFUSAL_CODES.TOOL_UNKNOWN,
          `Unknown assembly/robot lifecycle tool "${toolName}".`,
          {
            details: { toolName },
            hint: `Use one of: ${ASSEMBLY_ROBOT_LIFECYCLE_TOOL_NAMES.join(', ')}.`,
          },
        ),
      };
  }
}

export function executeAssemblyRobotCli(
  subcommand: string,
  args: Record<string, unknown>,
  state: AssemblyRobotState,
  deps?: AssemblyRobotToolDeps,
): AssemblyRobotOutcome {
  const mappedTool = ASSEMBLY_ROBOT_CLI_TO_MCP[subcommand.trim()];
  if (!mappedTool) {
    return {
      ok: false,
      refusal: createAssemblyRobotRefusal(
        ASSEMBLY_ROBOT_REFUSAL_CODES.CLI_UNKNOWN_SUBCOMMAND,
        `Unknown assembly CLI subcommand "${subcommand}".`,
        {
          details: { subcommand },
          hint: `Use one of: ${Object.keys(ASSEMBLY_ROBOT_CLI_TO_MCP).join(', ')}.`,
        },
      ),
    };
  }
  return handleAssemblyRobotTool(mappedTool, args, state, deps);
}
