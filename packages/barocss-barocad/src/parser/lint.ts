/**
 * Fast, kernel-free static & semantic linter powered by the BaroCAD recursive-descent
 * AST (`parse`), `BAROCAD_COMMAND_SPECS` (181 commands + enum value schemas), and
 * `BAROCAD_SUBCOMMAND_KEYS` (46 sub-block/directive allowlists).
 */
import {
  buildCommandKeySet,
  getCommandSpec,
  getSubcommandKeySet,
} from '../compiler/commandSpec.js';
import { ParseError, type Program, type Statement, type StatementArg, type ValueExpr } from './ast.js';
import { LexError } from './lexer.js';
import { parse, registerRecoveryAstValidator } from './parse.js';

export type LintIssueKind =
  | 'lex_error'
  | 'parse_error'
  | 'unknown_command'
  | 'unknown_option'
  | 'missing_required_option'
  | 'invalid_option_value'
  | 'duplicate_declaration'
  | 'unknown_reference';

export interface LintIssue {
  readonly kind: LintIssueKind;
  readonly command?: string;
  readonly key?: string;
  readonly allowedValues?: readonly string[];
  readonly line: number;
  readonly col: number;
  readonly message: string;
}

export interface LintOptions {
  /**
   * When `true`, strictly flags undeclared `place <tpl>` and `extrude`/`revolve`/`sheet`
   * `from <sketch>` references even in single-statement snippets with zero declarations.
   * When omitted, reference checks run automatically whenever the script declares at least
   * one matching template or sketch (0 false positives on isolated single-line snippets).
   */
  readonly checkReferences?: boolean;
}

export interface LintResult {
  readonly ok: boolean;
  readonly issues: readonly LintIssue[];
}

export type LintBlockContext =
  | 'modeling'
  | 'sketch'
  | 'render'
  | 'tour'
  | 'tour_step'
  | 'study'
  | 'variant';

export interface StatementSchemaContext {
  readonly displayCmd: string;
  readonly allowed: ReadonlySet<string>;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly enums?: Readonly<Record<string, readonly string[]>>;
  readonly argsToCheck: readonly StatementArg[];
  readonly required?: readonly string[];
}

interface SemanticScope {
  readonly templates: ReadonlySet<string>;
  readonly topSketches: ReadonlySet<string>;
  readonly localSketches: Set<string>;
  readonly params: Set<string>;
  readonly bodies: Set<string>;
  readonly strictRefs: boolean;
}

const PARAM_ENUMS: Readonly<Record<string, readonly string[]>> = {
  type: ['length', 'angle', 'mass', 'count', 'ratio'],
  unit: ['mm', 'cm', 'm', 'in', 'deg', 'rad', 'g', 'kg'],
};

const EXTRA_COMMAND_ENUMS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  cutaway: {
    plane: ['x', 'y', 'z', 'xy', 'xz', 'yz'],
    keep: ['positive', 'negative'],
  },
};

const KNOWN_NON_SPEC_MODELING_VERBS: ReadonlySet<string> = new Set([
  'version',
  'param',
  'let',
  'fn',
  'include',
  'import',
  'part',
  'subassembly',
  'sketch',
  'datum',
  'offset_plane',
  'anchor',
  'repeat',
  'with',
  'render',
  'tour',
  'study',
  'variant',
  'check',
  'union',
  'subtract',
  'intersect',
  'cut',
  'move',
  'pattern',
  'decal',
  'edge_set',
]);

const KNOWN_SKETCH_EXTRA_VERBS: ReadonlySet<string> = new Set([
  'hole_pattern',
  'region',
  'close',
  'seg',
  'constrain',
  'annulus',
  'construction',
  'horizontal',
  'vertical',
  'equal',
  'equal_length',
  'equal_radius',
  'parallel',
  'perpendicular',
  'tangent',
  'coincident',
  'concentric',
  'midpoint',
  'symmetric',
  'distance',
  'length',
  'radius',
  'angle',
  'fix',
  'point_on_line',
  'point_on_circle',
]);

const STRICT_NUMERIC_KEYS: ReadonlySet<string> = new Set([
  'r',
  'radius',
  'h',
  'height',
  'd',
  'depth',
  't',
  'thickness',
  'w',
  'width',
  'od',
  'id',
  'r1',
  'r2',
  'r_out',
  'r_in',
  'rx',
  'ry',
  'len',
  'length',
  'angle',
  'pitch',
  'spacing',
  'count',
  'factor',
  'offset',
  'draft',
  'corner_r',
  'coils',
  'wire',
  'teeth',
  'module',
  'bore',
]);

const POSITIVE_NUMERIC_KEYS_BY_CMD: Readonly<Record<string, ReadonlySet<string>>> = {
  cylinder: new Set(['r', 'radius', 'h', 'height', 'd']),
  sphere: new Set(['r', 'radius', 'd']),
  cone: new Set(['h', 'height']),
  torus: new Set(['R', 'r', 'radius']),
  tube: new Set(['od', 'r_out', 'h', 'height']),
  pipe: new Set(['od', 'r_out', 'r']),
  subd_cylinder: new Set(['r', 'h']),
  subd_sphere: new Set(['r']),
  subd_torus: new Set(['R', 'r']),
  subd_tube: new Set(['r_out', 'h']),
  fillet: new Set(['r', 'radius']),
  chamfer: new Set(['d', 'size']),
  face_fillet: new Set(['r', 'radius']),
  shell: new Set(['t', 'thickness']),
  extrude: new Set(['depth']),
  thin_extrude: new Set(['depth', 't']),
  scale: new Set(['factor']),
};

const POSITIVE_SKETCH_KEYS_BY_CMD: Readonly<Record<string, ReadonlySet<string>>> = {
  rect: new Set(['w', 'width', 'h', 'height']),
  circle: new Set(['r', 'radius', 'd']),
  slot: new Set(['w', 'width', 'h', 'height']),
  ellipse: new Set(['rx', 'ry', 'a', 'b']),
  ngon: new Set(['r', 'radius', 'd']),
};

const FACE_LOCAL_AT_COMMANDS: ReadonlySet<string> = new Set([
  'boss',
  'hole',
  'rib',
  'vent',
  'snap_fit',
  'connector_opening',
  'panel_cutout',
  'keyhole_slot',
  'captive_nut_slot',
  'cable_grommet',
  'oring_gland',
  'sheet_dimple',
  'sheet_extruded_hole',
  'sheet_knockout',
  'sheet_lance_tab',
  'sheet_bridge_lance',
  'sheet_perforate',
  'sheet_bead',
  'emboss',
  'engrave',
  'decal',
  'louver',
  'living_hinge',
  'crush_rib',
]);

const BODY_CREATING_VERBS: ReadonlySet<string> = new Set([
  'box',
  'cylinder',
  'sphere',
  'cone',
  'torus',
  'tube',
  'extrude',
  'revolve',
  'loft',
  'sweep',
  'thin_extrude',
  'sheet',
  'frame',
  'tslot',
  'pipe',
  'dome',
  'strut',
  'helix',
  'bellows',
  'arc_collar',
  'bolt',
  'nut',
  'bearing',
  'gear',
  'internal_gear',
  'bevel_gear',
  'worm',
  'worm_wheel',
  'rack',
  'shaft',
  'spring',
  'pulley',
  'sprocket',
  'belt',
  'coupling',
  'cam',
  'pin',
  'retaining_ring',
  'wing_nut',
  'pillow_block',
  't_slot_nut',
  'shaft_collar',
  'eye_bolt',
  'handwheel',
  'geneva_wheel',
  'ratchet_wheel',
  'lobed_knob',
  'pipe_flange',
  'clamp_ring',
  'clevis_fork',
  'rod_end',
  'turnbuckle',
  'bellcrank',
  'elbow_fitting',
  'hex_fitting',
  'rubber_foot',
  'toggle_switch',
  'panel_socket',
  'control_knob',
  'connector_body',
  'surface_extrude',
  'surface_revolve',
  'surface_loft',
  'surface_sweep',
  'surface_patch',
  'network_surface',
  'blend_surface',
  'ruled_surface',
  'sew',
  'boundary_fill',
  'subd_box',
  'subd_cylinder',
  'subd_sphere',
  'subd_torus',
  'subd_tube',
  'subd_cage',
  'clone',
  'mirror',
  'pattern',
  'hollow_fill',
  'gusset',
  'end_cap',
  'frame_base_plate',
  'frame_clamp',
  'frame_lug',
  'frame_splice',
  'frame_corner_bracket',
  'sheet_lofted_flange',
  'sheet_path_flange',
]);

const SKETCH_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
  rect: 'sketch:rect',
  circle: 'sketch:circle',
  slot: 'sketch:slot',
  ellipse: 'sketch:ellipse',
  ngon: 'sketch:ngon',
  polygon: 'sketch:polygon',
  spline: 'sketch:spline',
  path: 'sketch:path',
  move: 'sketch:move_line',
  line: 'sketch:move_line',
  arc: 'sketch:arc',
  bezier: 'sketch:bezier',
  conic: 'sketch:conic',
  offset: 'sketch:offset',
  mirror: 'sketch:mirror',
  equation_curve: 'sketch:equation_curve',
  pt: 'sketch:pt',
  circ: 'sketch:circ',
  smooth_corners: 'sketch:smooth_corners',
  fillet: 'sketch:fillet_corners',
  chamfer: 'sketch:chamfer_corners',
  text: 'sketch:text',
  svg_path: 'sketch:svg_path',
  project: 'sketch:project',
};

const SKETCH_SUBCMD_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'sketch:circle': { radius: 'r', d: 'r' },
  'sketch:rect': { width: 'w', height: 'h' },
  'sketch:slot': { width: 'w', height: 'h' },
  'sketch:ellipse': { a: 'rx', b: 'ry' },
  'sketch:ngon': { radius: 'r', d: 'r' },
  'sketch:arc': { radius: 'r' },
  'sketch:offset': { distance: 'd' },
  'sketch:circ_hole_pat': { radius: 'r', d: 'r' },
  'sketch:circ': { radius: 'r', d: 'r' },
  'sketch:smooth_corners': { radius: 'r' },
  'sketch:fillet_corners': { radius: 'r' },
  'sketch:project': { radius: 'r' },
};

const SKETCH_SHAPE_WRAPPERS: ReadonlySet<string> = new Set([
  'hole',
  'union_2d',
  'subtract_2d',
]);

const RENDER_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
  camera: 'render:camera',
  section: 'render:section',
  isolate: 'render:isolate',
  turntable: 'render:turntable',
  output: 'render:output',
};

const TOUR_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
  view: 'tour:view',
  camera: 'tour:camera',
  section: 'tour:section',
  isolate: 'tour:isolate',
  callout: 'tour:callout',
};

const SKETCH_CONSUMER_VERBS: ReadonlySet<string> = new Set([
  'extrude',
  'revolve',
  'sheet',
]);

export function extractStaticEnumValue(expr: ValueExpr): string | null {
  switch (expr.kind) {
    case 'ident':
      return expr.name;
    case 'string':
      return expr.value;
    case 'bool':
      return expr.value ? 'true' : 'false';
    case 'number':
      return expr.raw;
    case 'expr':
      return expr.raw.trim();
    default:
      return null;
  }
}

function checkEnumValue(
  stmt: Statement,
  arg: Extract<StatementArg, { kind: 'kv' }>,
  allowed: readonly string[],
  out: LintIssue[],
): void {
  const rawVal = extractStaticEnumValue(arg.value);
  if (rawVal === null) return;
  const lower = rawVal.trim().toLowerCase();
  const matched = allowed.some((v) => v.toLowerCase() === lower);
  if (!matched) {
    out.push({
      kind: 'invalid_option_value',
      command: stmt.command,
      key: arg.key,
      allowedValues: allowed,
      line: arg.line,
      col: arg.col,
      message: `Invalid value "${rawVal}" for "${arg.key}=" on "${stmt.command}" (expected ${allowed.join(' | ')})`,
    });
  }
}

function validateArgsAgainstKeySet(
  stmt: Statement,
  args: readonly StatementArg[],
  allowed: ReadonlySet<string>,
  displayCmd: string,
  out: LintIssue[],
  enums?: Readonly<Record<string, readonly string[]>>,
): void {
  for (const arg of args) {
    if (arg.kind !== 'kv') continue;
    if (!allowed.has(arg.key)) {
      out.push({
        kind: 'unknown_option',
        command: displayCmd,
        key: arg.key,
        line: arg.line,
        col: arg.col,
        message: `Unknown option "${arg.key}=" on "${displayCmd}"`,
      });
      continue;
    }
    if (enums && Object.prototype.hasOwnProperty.call(enums, arg.key)) {
      checkEnumValue(stmt, arg, enums[arg.key], out);
    }
  }
}

function mergedEnumsFor(
  lowerCmd: string,
  specEnums?: Readonly<Record<string, readonly string[]>>,
): Readonly<Record<string, readonly string[]>> | undefined {
  const extra = EXTRA_COMMAND_ENUMS[lowerCmd];
  if (!extra) return specEnums;
  if (!specEnums) return extra;
  return { ...specEnums, ...extra };
}

function findNonFiniteLiteral(expr: ValueExpr): string | null {
  switch (expr.kind) {
    case 'ident':
      return /^(?:NaN|Infinity|Inf)$/i.test(expr.name) ? expr.name : null;
    case 'expr': {
      const m = /\b(NaN|Infinity|Inf)\b/i.exec(expr.raw);
      return m ? m[1] : null;
    }
    case 'array':
      for (const item of expr.items) {
        const hit = findNonFiniteLiteral(item);
        if (hit !== null) return hit;
      }
      return null;
    case 'call':
      for (const a of expr.args) {
        const hit = findNonFiniteLiteral(a);
        if (hit !== null) return hit;
      }
      return null;
    case 'range':
      return findNonFiniteLiteral(expr.min) ?? findNonFiniteLiteral(expr.max);
    default:
      return null;
  }
}

function hasEmptyParensExpr(expr: ValueExpr): boolean {
  switch (expr.kind) {
    case 'expr':
      return /\(\s*\)/.test(expr.raw);
    case 'array':
      return expr.items.some(hasEmptyParensExpr);
    case 'range':
      return hasEmptyParensExpr(expr.min) || hasEmptyParensExpr(expr.max);
    default:
      return false;
  }
}

function validateStaticOptionValues(
  stmt: Statement,
  args: readonly StatementArg[],
  ctx: 'modeling' | 'sketch',
  out: LintIssue[],
): void {
  const lowerCmd = stmt.command.toLowerCase();
  const positiveKeys = ctx === 'sketch'
    ? POSITIVE_SKETCH_KEYS_BY_CMD[lowerCmd]
    : POSITIVE_NUMERIC_KEYS_BY_CMD[lowerCmd];

  for (const arg of args) {
    if (arg.kind !== 'kv') continue;
    const val = arg.value;

    if (hasEmptyParensExpr(val)) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: arg.key,
        line: val.line,
        col: val.col,
        message: `Empty parenthesized expression "()" in "${arg.key}=" on "${stmt.command}"`,
      });
      continue;
    }

    const nonFinite = findNonFiniteLiteral(val);
    if (nonFinite !== null) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: arg.key,
        line: val.line,
        col: val.col,
        message: `Non-finite value "${nonFinite}" for "${arg.key}=" on "${stmt.command}"`,
      });
      continue;
    }

    if (STRICT_NUMERIC_KEYS.has(arg.key) && val.kind === 'string') {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: arg.key,
        line: val.line,
        col: val.col,
        message: `Expected numeric value for "${arg.key}=" on "${stmt.command}", got string "${val.value}"`,
      });
      continue;
    }

    if (ctx === 'modeling' && (lowerCmd === 'box' || lowerCmd === 'subd_box') && arg.key === 'size') {
      if (val.kind === 'string') {
        out.push({
          kind: 'invalid_option_value',
          command: stmt.command,
          key: arg.key,
          line: val.line,
          col: val.col,
          message: `Expected [w, d, h] vector for "size=" on "${stmt.command}", got string "${val.value}"`,
        });
        continue;
      }
      if (val.kind === 'array') {
        if (val.items.length !== 3) {
          out.push({
            kind: 'invalid_option_value',
            command: stmt.command,
            key: arg.key,
            line: val.line,
            col: val.col,
            message: `Expected 3 components in "size=" on "${stmt.command}", got ${val.items.length}`,
          });
          continue;
        }
        const nonPos = val.items.find((item) => item.kind === 'number' && item.value <= 0);
        if (nonPos) {
          out.push({
            kind: 'invalid_option_value',
            command: stmt.command,
            key: arg.key,
            line: nonPos.line,
            col: nonPos.col,
            message: `${stmt.command} requires positive size=[w,d,h]`,
          });
          continue;
        }
      }
    }

    if (ctx === 'modeling' && arg.key === 'rot' && val.kind === 'array' && val.items.length !== 3) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: arg.key,
        line: val.line,
        col: val.col,
        message: `Expected 3 components in "rot=" on "${stmt.command}", got ${val.items.length}`,
      });
      continue;
    }

    if (
      ctx === 'modeling' &&
      arg.key === 'at' &&
      val.kind === 'array' &&
      !(val.items.length > 0 && val.items[0].kind === 'array') &&
      !FACE_LOCAL_AT_COMMANDS.has(lowerCmd) &&
      val.items.length !== 3
    ) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: arg.key,
        line: val.line,
        col: val.col,
        message: `Expected 3 components in "at=" on "${stmt.command}", got ${val.items.length}`,
      });
      continue;
    }

    if (positiveKeys && positiveKeys.has(arg.key) && val.kind === 'number' && val.value <= 0) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: arg.key,
        line: val.line,
        col: val.col,
        message: `${stmt.command} requires positive ${arg.key}`,
      });
    }
  }
}

/**
 * Validates a parsed AST `Statement` against `BAROCAD_COMMAND_SPECS` (if a spec
 * is registered for `stmt.command`), flagging unrecognized commands, unknown keys,
 * missing required keys, `CommandSpec.enums` allowed values, and static option errors.
 */
export function validateStatement(stmt: Statement): LintIssue[] {
  const lowerCmd = stmt.command.toLowerCase();
  const spec = getCommandSpec(lowerCmd);
  if (!spec) {
    if (KNOWN_NON_SPEC_MODELING_VERBS.has(lowerCmd)) return [];
    return [{
      kind: 'unknown_command',
      command: stmt.command,
      line: stmt.line,
      col: stmt.col,
      message: `Unrecognized command "${stmt.command}"`,
    }];
  }

  const issues: LintIssue[] = [];
  const allowed = buildCommandKeySet(spec);
  const enums = mergedEnumsFor(lowerCmd, spec.enums);
  const presentCanonical = new Set<string>();

  for (const arg of stmt.args) {
    if (arg.kind !== 'kv') continue;
    if (!allowed.has(arg.key)) {
      issues.push({
        kind: 'unknown_option',
        command: stmt.command,
        key: arg.key,
        line: arg.line,
        col: arg.col,
        message: `Unknown option "${arg.key}=" on "${stmt.command}"`,
      });
      continue;
    }
    const canonical = spec.aliases && Object.prototype.hasOwnProperty.call(spec.aliases, arg.key)
      ? spec.aliases[arg.key]
      : arg.key;
    presentCanonical.add(canonical);
    if (enums && Object.prototype.hasOwnProperty.call(enums, canonical)) {
      checkEnumValue(stmt, arg, enums[canonical], issues);
    }
  }

  // `from <sketch>` / `from [<s1>, <s2>]` positional keyword satisfies a required `from` key if ever declared
  if (stmt.positional.some((p) => p.kind === 'ident' && p.name === 'from')) {
    presentCanonical.add('from');
  }

  if (spec.required) {
    for (const req of spec.required) {
      if (!presentCanonical.has(req)) {
        issues.push({
          kind: 'missing_required_option',
          command: stmt.command,
          key: req,
          line: stmt.line,
          col: stmt.col,
          message: `Missing required option "${req}=" on "${stmt.command}"`,
        });
      }
    }
  }

  validateStaticOptionValues(stmt, stmt.args, 'modeling', issues);

  return issues;
}

function resolveSketchSchemaContext(stmt: Statement): StatementSchemaContext | null {
  const lowerCmd = stmt.command.toLowerCase();

  if (lowerCmd === 'hole_pattern') {
    const modePos = stmt.positional[0];
    if (modePos?.kind !== 'ident') return null;
    const modeLower = modePos.name.toLowerCase();
    const patKey =
      modeLower === 'circular'
        ? 'sketch:circ_hole_pat'
        : modeLower === 'linear'
          ? 'sketch:lin_hole_pat'
          : undefined;
    if (!patKey) return null;
    const patAllowed = getSubcommandKeySet(patKey);
    if (!patAllowed) return null;

    const merged = new Set<string>(patAllowed);
    let foundShape = false;
    for (let i = 1; i < stmt.positional.length; i++) {
      const p = stmt.positional[i];
      if (p.kind === 'ident') {
        const shapeSpecKey = SKETCH_SUBCMD_SPEC_KEY[p.name.toLowerCase()];
        const shapeSet = shapeSpecKey ? getSubcommandKeySet(shapeSpecKey) : undefined;
        if (shapeSet) {
          foundShape = true;
          for (const k of shapeSet) merged.add(k);
        }
      }
    }
    if (!foundShape) return null;
    return {
      displayCmd: stmt.command,
      allowed: merged,
      argsToCheck: stmt.args,
    };
  }

  if (SKETCH_SHAPE_WRAPPERS.has(lowerCmd)) {
    const inner = stmt.positional[0];
    if (inner?.kind === 'ident') {
      const innerSpecKey = SKETCH_SUBCMD_SPEC_KEY[inner.name.toLowerCase()];
      const innerSet = innerSpecKey ? getSubcommandKeySet(innerSpecKey) : undefined;
      if (innerSet) {
        const innerAliases = innerSpecKey ? SKETCH_SUBCMD_ALIASES[innerSpecKey] : undefined;
        return {
          displayCmd: `${stmt.command} ${inner.name}`,
          allowed: innerSet,
          ...(innerAliases ? { aliases: innerAliases } : {}),
          argsToCheck: stmt.args,
        };
      }
    }
    return null;
  }

  const specKey = SKETCH_SUBCMD_SPEC_KEY[lowerCmd];
  if (!specKey) return null;
  const allowed = getSubcommandKeySet(specKey);
  if (!allowed) return null;
  const aliases = SKETCH_SUBCMD_ALIASES[specKey];
  return {
    displayCmd: stmt.command,
    allowed,
    ...(aliases ? { aliases } : {}),
    argsToCheck: stmt.args,
  };
}

function resolveModelingSubcommandSchemaContext(stmt: Statement): StatementSchemaContext | 'handled_no_schema' | null {
  const lowerCmd = stmt.command.toLowerCase();

  if (lowerCmd === 'sketch') {
    const allowed = getSubcommandKeySet('sketch:header');
    return allowed ? { displayCmd: stmt.command, allowed, argsToCheck: stmt.args } : 'handled_no_schema';
  }
  if (lowerCmd === 'part') {
    const allowed = getSubcommandKeySet('template:part');
    return allowed ? { displayCmd: stmt.command, allowed, argsToCheck: stmt.args } : 'handled_no_schema';
  }
  if (lowerCmd === 'subassembly') {
    const allowed = getSubcommandKeySet('template:subassembly');
    return allowed ? { displayCmd: stmt.command, allowed, argsToCheck: stmt.args } : 'handled_no_schema';
  }
  if (lowerCmd === 'param') {
    const allowed = getSubcommandKeySet('param:options');
    const optionArgs = stmt.args.length > 0 && stmt.args[0].kind === 'kv' ? stmt.args.slice(1) : stmt.args;
    return allowed
      ? { displayCmd: stmt.command, allowed, enums: PARAM_ENUMS, argsToCheck: optionArgs }
      : 'handled_no_schema';
  }
  if (lowerCmd === 'pattern') {
    const mode = stmt.positional.find(
      (p): p is Extract<ValueExpr, { kind: 'ident' }> =>
        p.kind === 'ident' && (p.name.toLowerCase() === 'linear' || p.name.toLowerCase() === 'circular'),
    );
    if (mode) {
      const key = mode.name.toLowerCase() === 'linear' ? 'pattern:linear' : 'pattern:circular';
      const allowed = getSubcommandKeySet(key);
      return allowed
        ? { displayCmd: `pattern ${mode.name.toLowerCase()}`, allowed, argsToCheck: stmt.args }
        : 'handled_no_schema';
    }
    return 'handled_no_schema';
  }
  if (lowerCmd === 'cut' && Object.prototype.hasOwnProperty.call(stmt.kv, 'import')) {
    const allowed = getSubcommandKeySet('cut:import');
    return allowed ? { displayCmd: 'cut import', allowed, argsToCheck: stmt.args } : 'handled_no_schema';
  }
  return null;
}

/**
 * Resolves the active option-key allowlist, alias map, and enum schemas for a
 * parsed statement inside `ctx`. Shared by `lintScript` and `repairScript` so
 * linting and auto-repair never drift.
 */
export function resolveStatementSchemaContext(
  stmt: Statement,
  ctx: LintBlockContext,
): StatementSchemaContext | null {
  const lowerCmd = stmt.command.toLowerCase();

  if (ctx === 'modeling') {
    const subCtx = resolveModelingSubcommandSchemaContext(stmt);
    if (subCtx === 'handled_no_schema') return null;
    if (subCtx) return subCtx;
    const spec = getCommandSpec(lowerCmd);
    if (!spec) return null;
    return {
      displayCmd: stmt.command,
      allowed: buildCommandKeySet(spec),
      aliases: spec.aliases,
      enums: mergedEnumsFor(lowerCmd, spec.enums),
      required: spec.required,
      argsToCheck: stmt.args,
    };
  }
  if (ctx === 'sketch') return resolveSketchSchemaContext(stmt);
  if (ctx === 'render') {
    const specKey = RENDER_SUBCMD_SPEC_KEY[lowerCmd];
    const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
    return allowed ? { displayCmd: `render:${lowerCmd}`, allowed, argsToCheck: stmt.args } : null;
  }
  if (ctx === 'tour_step') {
    const specKey = TOUR_SUBCMD_SPEC_KEY[lowerCmd];
    const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
    return allowed ? { displayCmd: `tour:${lowerCmd}`, allowed, argsToCheck: stmt.args } : null;
  }
  if (ctx === 'study') {
    if (lowerCmd !== 'load') return null;
    const allowed = getSubcommandKeySet('study:load');
    return allowed ? { displayCmd: 'study:load', allowed, argsToCheck: stmt.args } : null;
  }
  if (ctx === 'variant') {
    if (lowerCmd !== 'param') return null;
    const allowed = getSubcommandKeySet('param:options');
    const optionArgs = stmt.args.length > 0 && stmt.args[0].kind === 'kv' ? stmt.args.slice(1) : stmt.args;
    return allowed
      ? { displayCmd: stmt.command, allowed, enums: PARAM_ENUMS, argsToCheck: optionArgs }
      : null;
  }
  return null;
}

function validateSketchSubStatement(stmt: Statement, out: LintIssue[]): void {
  const lowerCmd = stmt.command.toLowerCase();
  const isKnownSketch =
    Object.prototype.hasOwnProperty.call(SKETCH_SUBCMD_SPEC_KEY, lowerCmd) ||
    SKETCH_SHAPE_WRAPPERS.has(lowerCmd) ||
    KNOWN_SKETCH_EXTRA_VERBS.has(lowerCmd);
  if (!isKnownSketch) {
    out.push({
      kind: 'unknown_command',
      command: stmt.command,
      line: stmt.line,
      col: stmt.col,
      message: `Unknown sketch primitive "${stmt.command}"`,
    });
    return;
  }
  const schemaCtx = resolveSketchSchemaContext(stmt);
  if (schemaCtx) {
    validateArgsAgainstKeySet(stmt, schemaCtx.argsToCheck, schemaCtx.allowed, schemaCtx.displayCmd, out, schemaCtx.enums);
    validateStaticOptionValues(stmt, schemaCtx.argsToCheck, 'sketch', out);
  }
}

function validateModelingSubcommandHeader(stmt: Statement, out: LintIssue[]): boolean {
  const schemaCtx = resolveModelingSubcommandSchemaContext(stmt);
  if (schemaCtx === null) return false;
  if (schemaCtx !== 'handled_no_schema') {
    validateArgsAgainstKeySet(stmt, schemaCtx.argsToCheck, schemaCtx.allowed, schemaCtx.displayCmd, out, schemaCtx.enums);
    validateStaticOptionValues(stmt, schemaCtx.argsToCheck, 'modeling', out);
  }
  return true;
}

function registerAsOutputBody(stmt: Statement, scope: SemanticScope): void {
  const asIdx = stmt.positional.findIndex((p) => p.kind === 'ident' && p.name.toLowerCase() === 'as');
  const outArg = asIdx >= 0 ? stmt.positional[asIdx + 1] : undefined;
  if (outArg?.kind === 'ident') {
    scope.bodies.add(outArg.name);
    if (stmt.command.toLowerCase() === 'split') {
      scope.bodies.add(`${outArg.name}_pos`);
      scope.bodies.add(`${outArg.name}_neg`);
    }
  } else if (stmt.command.toLowerCase() === 'split' && stmt.positional[0]?.kind === 'ident') {
    const base = stmt.positional[0].name;
    scope.bodies.add(`${base}_pos`);
    scope.bodies.add(`${base}_neg`);
  }
}

function checkParamDeclaration(stmt: Statement, scope: SemanticScope, out: LintIssue[]): void {
  const first = stmt.args[0];
  let paramName: string | undefined;
  let paramLine = stmt.line;
  let paramCol = stmt.col;
  if (first?.kind === 'kv') {
    paramName = first.key;
    paramLine = first.line;
    paramCol = first.col;
    if (hasEmptyParensExpr(first.value)) {
      out.push({
        kind: 'invalid_option_value',
        command: stmt.command,
        key: first.key,
        line: first.value.line,
        col: first.value.col,
        message: `Empty parenthesized expression "()" in parameter "${first.key}"`,
      });
    } else {
      const nonFinite = findNonFiniteLiteral(first.value);
      if (nonFinite !== null) {
        out.push({
          kind: 'invalid_option_value',
          command: stmt.command,
          key: first.key,
          line: first.value.line,
          col: first.value.col,
          message: `Non-finite value "${nonFinite}" in parameter "${first.key}"`,
        });
      }
    }
  } else if (stmt.positional[0]?.kind === 'ident') {
    paramName = stmt.positional[0].name;
    paramLine = stmt.positional[0].line;
    paramCol = stmt.positional[0].col;
  }
  if (!paramName) return;
  if (scope.params.has(paramName)) {
    out.push({
      kind: 'duplicate_declaration',
      command: stmt.command,
      line: paramLine,
      col: paramCol,
      message: `Duplicate parameter "${paramName}"`,
    });
  } else {
    scope.params.add(paramName);
  }
}

function checkModelingSemanticRefs(
  stmt: Statement,
  scope: SemanticScope,
  out: LintIssue[],
): void {
  const lowerCmd = stmt.command.toLowerCase();

  if (lowerCmd === 'param') {
    checkParamDeclaration(stmt, scope, out);
    return;
  }

  if (lowerCmd === 'sketch' && stmt.positional[0]?.kind === 'ident') {
    scope.localSketches.add(stmt.positional[0].name);
    return;
  }

  if (lowerCmd === 'place' && stmt.positional[0]?.kind === 'ident') {
    const tplName = stmt.positional[0].name;
    if ((scope.strictRefs || scope.templates.size > 0) && !scope.templates.has(tplName)) {
      out.push({
        kind: 'unknown_reference',
        command: stmt.command,
        line: stmt.positional[0].line,
        col: stmt.positional[0].col,
        message: `Unknown template "${tplName}" in "${stmt.command}"`,
      });
    }
    registerAsOutputBody(stmt, scope);
    scope.bodies.add(tplName);
    return;
  }

  if (lowerCmd === 'union' || lowerCmd === 'subtract' || lowerCmd === 'intersect') {
    const opA = stmt.positional[0];
    const opB = stmt.positional[1];
    if (opA?.kind === 'ident' && !scope.bodies.has(opA.name)) {
      out.push({
        kind: 'unknown_reference',
        command: stmt.command,
        line: opA.line,
        col: opA.col,
        message: `Unknown body "${opA.name}" in "${stmt.command}"`,
      });
    }
    if (opB?.kind === 'ident' && !scope.bodies.has(opB.name)) {
      out.push({
        kind: 'unknown_reference',
        command: stmt.command,
        line: opB.line,
        col: opB.col,
        message: `Unknown body "${opB.name}" in "${stmt.command}"`,
      });
    }
    registerAsOutputBody(stmt, scope);
    return;
  }

  if (BODY_CREATING_VERBS.has(lowerCmd) && stmt.positional[0]?.kind === 'ident') {
    const bodyArg = stmt.positional[0];
    const bodyId = bodyArg.name;
    let isSelfMirror = false;
    if (lowerCmd === 'mirror') {
      const targetPos = stmt.positional[1]?.kind === 'ident' && stmt.positional[1].name.toLowerCase() === 'from'
        ? stmt.positional[2]
        : stmt.positional[1];
      isSelfMirror = targetPos?.kind === 'ident' && targetPos.name === bodyId;
    }
    if (!isSelfMirror && scope.bodies.has(bodyId)) {
      out.push({
        kind: 'duplicate_declaration',
        command: stmt.command,
        line: bodyArg.line,
        col: bodyArg.col,
        message: `Duplicate body identifier "${bodyId}" in the same scope`,
      });
    } else {
      scope.bodies.add(bodyId);
      if (lowerCmd === 'pattern') {
        const cnt = stmt.kv.count;
        if (cnt?.kind === 'number' && Number.isInteger(cnt.value) && cnt.value > 0 && cnt.value <= 256) {
          for (let k = 1; k <= cnt.value; k++) scope.bodies.add(`${bodyId}_${k}`);
        }
      }
    }
  } else {
    registerAsOutputBody(stmt, scope);
  }

  if (SKETCH_CONSUMER_VERBS.has(lowerCmd)) {
    const fromIdx = stmt.positional.findIndex((p) => p.kind === 'ident' && p.name.toLowerCase() === 'from');
    const skArg = fromIdx >= 0 ? stmt.positional[fromIdx + 1] : undefined;
    if (skArg?.kind === 'ident') {
      const skName = skArg.name;
      const hasAnySketch = scope.localSketches.size > 0 || scope.topSketches.size > 0;
      if (
        (scope.strictRefs || hasAnySketch) &&
        !scope.localSketches.has(skName) &&
        !scope.topSketches.has(skName)
      ) {
        out.push({
          kind: 'unknown_reference',
          command: stmt.command,
          line: skArg.line,
          col: skArg.col,
          message: `Unknown sketch "${skName}" in "${stmt.command}"`,
        });
      }
    }
  }
}

export function childContextForBlock(parentCtx: LintBlockContext, lowerCmd: string): LintBlockContext {
  if (parentCtx === 'sketch') return 'sketch';
  if (parentCtx === 'render') return 'render';
  if (parentCtx === 'study') return 'study';
  if (parentCtx === 'variant') return 'variant';
  if (parentCtx === 'tour') return lowerCmd === 'step' ? 'tour_step' : 'tour';
  if (parentCtx === 'tour_step') return 'tour_step';
  if (lowerCmd === 'sketch' || lowerCmd === 'hole' || lowerCmd === 'region') return 'sketch';
  if (lowerCmd === 'render') return 'render';
  if (lowerCmd === 'tour') return 'tour';
  if (lowerCmd === 'study') return 'study';
  if (lowerCmd === 'variant') return 'variant';
  return 'modeling';
}

function collectBlockIssues(
  statements: readonly Statement[],
  out: LintIssue[],
  ctx: LintBlockContext,
  scope: SemanticScope,
): void {
  for (const stmt of statements) {
    if (stmt.parseError !== undefined) {
      if (stmt.body) {
        const lowerCmd = stmt.command.toLowerCase();
        const nextCtx = childContextForBlock(ctx, lowerCmd);
        const childScope: SemanticScope =
          lowerCmd === 'part' || lowerCmd === 'subassembly'
            ? { ...scope, localSketches: new Set<string>(), bodies: new Set<string>() }
            : lowerCmd === 'variant'
              ? { ...scope, params: new Set<string>() }
              : scope;
        collectBlockIssues(stmt.body, out, nextCtx, childScope);
      }
      continue;
    }

    const lowerCmd = stmt.command.toLowerCase();

    if (ctx === 'modeling') {
      checkModelingSemanticRefs(stmt, scope, out);
      if (!validateModelingSubcommandHeader(stmt, out)) {
        const stmtIssues = validateStatement(stmt);
        for (const issue of stmtIssues) out.push(issue);
      }
    } else if (ctx === 'sketch') {
      validateSketchSubStatement(stmt, out);
    } else if (ctx === 'render') {
      const specKey = RENDER_SUBCMD_SPEC_KEY[lowerCmd];
      const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
      if (allowed) validateArgsAgainstKeySet(stmt, stmt.args, allowed, `render:${lowerCmd}`, out);
    } else if (ctx === 'tour_step') {
      const specKey = TOUR_SUBCMD_SPEC_KEY[lowerCmd];
      const allowed = specKey ? getSubcommandKeySet(specKey) : undefined;
      if (allowed) validateArgsAgainstKeySet(stmt, stmt.args, allowed, `tour:${lowerCmd}`, out);
    } else if (ctx === 'study') {
      if (lowerCmd === 'load') {
        const allowed = getSubcommandKeySet('study:load');
        if (allowed) validateArgsAgainstKeySet(stmt, stmt.args, allowed, 'study:load', out);
      }
    } else if (ctx === 'variant') {
      if (lowerCmd === 'param') {
        checkParamDeclaration(stmt, scope, out);
        const allowed = getSubcommandKeySet('param:options');
        const optionArgs = stmt.args.length > 0 && stmt.args[0].kind === 'kv' ? stmt.args.slice(1) : stmt.args;
        if (allowed) validateArgsAgainstKeySet(stmt, optionArgs, allowed, stmt.command, out, PARAM_ENUMS);
      }
    }

    if (stmt.body) {
      const nextCtx = childContextForBlock(ctx, lowerCmd);
      const childScope: SemanticScope =
        lowerCmd === 'part' || lowerCmd === 'subassembly'
          ? { ...scope, localSketches: new Set<string>(), bodies: new Set<string>() }
          : lowerCmd === 'variant'
            ? { ...scope, params: new Set<string>() }
            : scope;
      collectBlockIssues(stmt.body, out, nextCtx, childScope);
    }
  }
}

function collectTopLevelDeclarations(
  statements: readonly Statement[],
  out: LintIssue[],
): { readonly templates: Set<string>; readonly topSketches: Set<string> } {
  const templates = new Set<string>();
  const topSketches = new Set<string>();
  let seenRender = false;

  for (const stmt of statements) {
    if (stmt.parseError !== undefined) continue;
    const lowerCmd = stmt.command.toLowerCase();
    if (lowerCmd === 'render' && stmt.hasBlockColon && stmt.args.length === 0) {
      if (seenRender) {
        out.push({
          kind: 'duplicate_declaration',
          command: stmt.command,
          line: stmt.line,
          col: stmt.col,
          message: 'Duplicate render: block (only one render: block is allowed per script)',
        });
      }
      seenRender = true;
    } else if ((lowerCmd === 'part' || lowerCmd === 'subassembly') && stmt.hasBlockColon && stmt.positional[0]?.kind === 'ident') {
      const name = stmt.positional[0].name;
      if (templates.has(name)) {
        out.push({
          kind: 'duplicate_declaration',
          command: stmt.command,
          line: stmt.line,
          col: stmt.col,
          message: `Duplicate template name "${name}"`,
        });
      } else {
        templates.add(name);
      }
    } else if (lowerCmd === 'sketch' && stmt.positional[0]?.kind === 'ident') {
      topSketches.add(stmt.positional[0].name);
    }
  }

  return { templates, topSketches };
}

/**
 * Statically validates a pre-parsed `Program` AST without re-lexing or invoking
 * the B-Rep kernel. Shared by `lintScript` and `parseWithRecovery` (#6733).
 */
export function lintProgram(program: Program, options?: LintOptions): LintResult {
  const issues: LintIssue[] = [];
  const { templates, topSketches } = collectTopLevelDeclarations(program.statements, issues);
  const scope: SemanticScope = {
    templates,
    topSketches,
    localSketches: new Set<string>(),
    params: new Set<string>(),
    bodies: new Set<string>(),
    strictRefs: options?.checkReferences === true,
  };
  collectBlockIssues(program.statements, issues, 'modeling', scope);
  return { ok: issues.length === 0, issues };
}

/**
 * Parses and statically validates a BaroCAD script against `BAROCAD_COMMAND_SPECS`,
 * `BAROCAD_SUBCOMMAND_KEYS`, `CommandSpec.enums`, and top-level/scoped declarations
 * without invoking the B-Rep kernel.
 */
export function lintScript(source: string, options?: LintOptions): LintResult {
  try {
    const program = parse(source);
    return lintProgram(program, options);
  } catch (err) {
    if (err instanceof LexError) {
      return {
        ok: false,
        issues: [{ kind: 'lex_error', line: err.line, col: err.col, message: err.message }],
      };
    }
    if (err instanceof ParseError) {
      return {
        ok: false,
        issues: [{ kind: 'parse_error', line: err.line, col: err.col, message: err.message }],
      };
    }
    throw err;
  }
}

registerRecoveryAstValidator((program) => lintProgram(program).issues);
