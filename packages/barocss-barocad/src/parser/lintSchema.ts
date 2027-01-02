/**
 * Shared static schema tables, command allowlists, and option-key/enum validation
 * helpers for BaroCAD DSL (`lintScript`, `parseWithRecovery`, `repairScript`).
 */
import {
  BAROCAD_COMMAND_SPECS,
  buildCommandKeySet,
  getCommandSpec,
  getSubcommandKeySet,
} from '../compiler/commandSpec.js';
import { WITH_BLOCK_MODIFIER_COMMANDS } from '../compiler/withBlockHelper.js';
import type { Statement, StatementArg, ValueExpr } from './ast.js';

export type LintIssueKind =
  | 'lex_error'
  | 'parse_error'
  | 'unknown_command'
  | 'unknown_option'
  | 'missing_required_option'
  | 'invalid_option_value'
  | 'duplicate_declaration'
  | 'unknown_reference'
  | 'invalid_expression';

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
   * When `true`, strictly flags undeclared references (`place <tpl>`, `extrude`/`revolve`/`sheet`
   * `from <sketch>`, `material=`, body targets/boolean operands, `variant` `param`, variables)
   * even in single-statement snippets with zero declarations.
   * When omitted, reference checks run automatically whenever the script declares at least
   * one matching declaration (0 false positives on isolated single-line snippets).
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
  | 'variant'
  | 'subassembly'
  | 'repeat'
  | 'with';

export interface StatementSchemaContext {
  readonly displayCmd: string;
  readonly allowed: ReadonlySet<string>;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly enums?: Readonly<Record<string, readonly string[]>>;
  readonly argsToCheck: readonly StatementArg[];
  readonly required?: readonly string[];
}

export const PARAM_ENUMS: Readonly<Record<string, readonly string[]>> = {
  type: ['length', 'angle', 'mass', 'count', 'ratio'],
  unit: ['mm', 'cm', 'm', 'in', 'deg', 'rad', 'g', 'kg'],
};

const STRUCTURAL_AND_EXTRA_MODELING_COMMANDS: readonly string[] = [
  'version',
  'param',
  'let',
  'fn',
  'check',
  'datum',
  'sketch',
  'part',
  'subassembly',
  'render',
  'study',
  'tour',
  'variant',
  'repeat',
  'with',
  'union',
  'subtract',
  'intersect',
  'cut',
  'pattern',
  'move',
  'annulus',
];

export const KNOWN_MODELING_COMMANDS: ReadonlySet<string> = new Set([
  ...Object.keys(BAROCAD_COMMAND_SPECS),
  ...STRUCTURAL_AND_EXTRA_MODELING_COMMANDS,
]);

export const KNOWN_SKETCH_COMMANDS: ReadonlySet<string> = new Set([
  'rect',
  'circle',
  'slot',
  'ellipse',
  'ngon',
  'polygon',
  'spline',
  'path',
  'move',
  'line',
  'arc',
  'bezier',
  'conic',
  'close',
  'pt',
  'seg',
  'circ',
  'constrain',
  'hole',
  'hole_pattern',
  'region',
  'offset',
  'mirror',
  'equation_curve',
  'smooth_corners',
  'fillet',
  'chamfer',
  'project',
  'union_2d',
  'subtract_2d',
  'text',
  'svg_path',
]);

export const KNOWN_SKETCH_WRAPPED_SHAPES: ReadonlySet<string> = new Set([
  'rect',
  'circle',
  'slot',
  'ellipse',
  'ngon',
  'polygon',
  'spline',
]);

export const KNOWN_VARIANT_COMMANDS: ReadonlySet<string> = new Set([
  'param',
  'suppress',
  'override',
]);

export const KNOWN_STUDY_COMMANDS: ReadonlySet<string> = new Set([
  'material',
  'fix',
  'load',
]);

export const KNOWN_SUBASSEMBLY_COMMANDS: ReadonlySet<string> = new Set([
  'place',
  'repeat',
  'mate',
  'anchor',
]);

export const KNOWN_REPEAT_COMMANDS: ReadonlySet<string> = new Set([
  'place',
  'repeat',
]);

export const KNOWN_WITH_COMMANDS: ReadonlySet<string> = WITH_BLOCK_MODIFIER_COMMANDS;

export const SKETCH_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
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

export const SKETCH_SUBCMD_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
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

export const SKETCH_SHAPE_WRAPPERS: ReadonlySet<string> = new Set([
  'hole',
  'union_2d',
  'subtract_2d',
]);

export const RENDER_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
  camera: 'render:camera',
  section: 'render:section',
  isolate: 'render:isolate',
  turntable: 'render:turntable',
  output: 'render:output',
};

export const TOUR_SUBCMD_SPEC_KEY: Readonly<Record<string, string>> = {
  view: 'tour:view',
  camera: 'tour:camera',
  section: 'tour:section',
  isolate: 'tour:isolate',
  callout: 'tour:callout',
};

export const SKETCH_CONSUMER_VERBS: ReadonlySet<string> = new Set([
  'extrude',
  'revolve',
  'sheet',
  'thin_extrude',
  'surface_patch',
  'surface_extrude',
  'surface_revolve',
]);

/** Commands that create a new named body whose ID is `stmt.positional[0]`. */
export const BODY_CREATING_COMMANDS: ReadonlySet<string> = new Set([
  'box', 'cylinder', 'sphere', 'cone', 'torus', 'tube', 'annulus', 'dome', 'arc_collar',
  'extrude', 'revolve', 'loft', 'sweep', 'strut', 'bellows',
  'hollow_fill', 'connector_body',
  'gear', 'rack', 'internal_gear', 'bevel_gear', 'worm_wheel', 'worm', 'cam',
  'sprocket', 'pulley', 'belt', 'coupling', 'spring', 'shaft', 'bearing', 'bolt', 'nut',
  'clevis_fork', 'rod_end', 'bellcrank', 'turnbuckle', 'pipe_flange', 'lobed_knob',
  'ratchet_wheel', 'geneva_wheel', 'handwheel', 'eye_bolt', 'shaft_collar', 't_slot_nut',
  'pillow_block', 'wing_nut', 'retaining_ring', 'pin', 'oring', 'hex_fitting',
  'elbow_fitting', 'clamp_ring', 'control_knob', 'toggle_switch', 'rubber_foot',
  'panel_socket', 'pipe', 'flex_pipe', 'helix',
  'frame', 'tslot', 'gusset', 'end_cap', 'frame_base_plate', 'frame_corner_bracket',
  'weld_bead', 'frame_clamp', 'frame_lug', 'frame_splice',
  'sheet', 'sheet_lofted_flange', 'sheet_path_flange',
  'thin_extrude', 'surface_patch', 'surface_extrude', 'surface_revolve', 'surface_loft',
  'surface_sweep', 'sew', 'blend_surface', 'network_surface', 'ruled_surface',
  'boundary_fill', 'rail_revolve',
  'subd_box', 'subd_cylinder', 'subd_sphere', 'subd_torus', 'subd_tube', 'subd_cage',
  'clone', 'mirror',
]);

/** Single-target body modifier commands whose target body ID is `stmt.positional[0]` (unless `from` is used). */
export const SINGLE_TARGET_MODIFIER_COMMANDS: ReadonlySet<string> = new Set([
  'fillet', 'chamfer', 'scale', 'defeature', 'split_line', 'split',
  'offset_face', 'delete_face', 'split_face', 'paint_face', 'transform', 'move', 'draft',
  'emboss', 'engrave', 'scale_ticks',
  'hole', 'shell', 'boss', 'rib', 'snap_fit', 'lip_groove', 'vent', 'cable_grommet',
  'living_hinge', 'connector_opening', 'panel_cutout', 'keyhole_slot',
  'captive_nut_slot', 'crush_rib', 'dogbone',
  'keyway', 'oring_gland', 'thread',
  'sheet_convert', 'flange', 'hem', 'louver', 'corner_relief',
  'sheet_dimple', 'sheet_bead', 'sheet_knockout', 'sheet_perforate',
  'sheet_jog', 'sheet_gusset', 'sheet_extruded_hole', 'sheet_lance_tab', 'sheet_bridge_lance',
  'thicken', 'cap', 'offset_surface', 'trim_surface', 'extend_surface', 'replace_face',
  'untrim_surface', 'unstitch_surface', 'reverse_surface', 'face_dome', 'face_fillet',
  'full_round', 'transform_face', 'cylindrical_wrap', 'face_knurl', 'face_thread',
  'surface_emboss',
  'subd_extrude', 'subd_crease', 'subd_scale', 'subd_move',
  'linear_feature_pattern', 'rectangular_feature_pattern', 'circular_feature_pattern',
  'curve_feature_pattern', 'fill_feature_pattern', 'curve_body_pattern',
]);

export const TWO_TARGET_BOOLEAN_COMMANDS: ReadonlySet<string> = new Set([
  'union',
  'subtract',
  'intersect',
]);

export const TWO_TARGET_PAIR_MODIFIERS: ReadonlySet<string> = new Set([
  'finger_joint',
  'tab_and_slot',
]);

/** Commands where `at=` is strictly a 3D point `[x, y, z]` (or anchor ref / 3-list var). */
export const VEC3_AT_COMMANDS: ReadonlySet<string> = new Set([
  'box', 'cylinder', 'sphere', 'cone', 'torus', 'tube', 'annulus', 'dome', 'arc_collar',
  'extrude', 'revolve', 'loft', 'sweep', 'clone', 'mirror', 'transform', 'move', 'pattern',
  'sketch', 'part', 'subassembly', 'place', 'anchor', 'callout', 'mate', 'import',
  'gear', 'rack', 'internal_gear', 'bevel_gear', 'worm_wheel', 'worm', 'cam',
  'sprocket', 'pulley', 'belt', 'coupling', 'spring', 'shaft', 'bearing', 'bolt', 'nut',
  'clevis_fork', 'rod_end', 'bellcrank', 'turnbuckle', 'pipe_flange', 'lobed_knob',
  'ratchet_wheel', 'geneva_wheel', 'handwheel', 'eye_bolt', 'shaft_collar', 't_slot_nut',
  'pillow_block', 'wing_nut', 'retaining_ring', 'pin', 'oring', 'hex_fitting',
  'elbow_fitting', 'clamp_ring', 'control_knob', 'toggle_switch', 'rubber_foot',
  'panel_socket', 'pipe', 'flex_pipe', 'helix', 'bellows', 'frame', 'tslot', 'sheet',
  'subd_box', 'subd_cylinder', 'subd_sphere', 'subd_torus', 'subd_tube', 'subd_cage',
  'thin_extrude', 'surface_patch', 'surface_extrude', 'surface_revolve', 'surface_loft',
  'surface_sweep', 'sew', 'blend_surface', 'network_surface', 'ruled_surface',
  'boundary_fill', 'rail_revolve', 'connector_body', 'hollow_fill',
]);

/** Commands where `rot=` is strictly a 3D Euler angle vector `[rx, ry, rz]`. */
export const VEC3_ROT_COMMANDS: ReadonlySet<string> = new Set([
  ...VEC3_AT_COMMANDS,
  'cut',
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

export function checkEnumValue(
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

export function validateArgsAgainstKeySet(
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

/**
 * Validates a parsed AST `Statement` against `BAROCAD_COMMAND_SPECS` (if a spec
 * is registered for `stmt.command`), checking unknown keys, missing required keys,
 * and `CommandSpec.enums` allowed values while honoring `spec.aliases`.
 */
export function validateStatement(stmt: Statement): LintIssue[] {
  const spec = getCommandSpec(stmt.command.toLowerCase());
  if (!spec) return [];

  const issues: LintIssue[] = [];
  const allowed = buildCommandKeySet(spec);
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
    if (spec.enums && Object.prototype.hasOwnProperty.call(spec.enums, canonical)) {
      checkEnumValue(stmt, arg, spec.enums[canonical], issues);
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

  return issues;
}

export function resolveSketchSchemaContext(stmt: Statement): StatementSchemaContext | null {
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

export function resolveModelingSubcommandSchemaContext(
  stmt: Statement,
): StatementSchemaContext | 'handled_no_schema' | null {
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

  if (ctx === 'modeling' || ctx === 'with' || ctx === 'subassembly' || ctx === 'repeat') {
    if (ctx === 'modeling') {
      const subCtx = resolveModelingSubcommandSchemaContext(stmt);
      if (subCtx === 'handled_no_schema') return null;
      if (subCtx) return subCtx;
    }
    const spec = getCommandSpec(lowerCmd);
    if (!spec) return null;
    return {
      displayCmd: stmt.command,
      allowed: buildCommandKeySet(spec),
      aliases: spec.aliases,
      enums: spec.enums,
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

export function childContextForBlock(parentCtx: LintBlockContext, lowerCmd: string): LintBlockContext {
  if (parentCtx === 'sketch') return 'sketch';
  if (parentCtx === 'render') return 'render';
  if (parentCtx === 'study') return 'study';
  if (parentCtx === 'variant') return 'variant';
  if (parentCtx === 'tour') return lowerCmd === 'step' ? 'tour_step' : 'tour';
  if (parentCtx === 'tour_step') return 'tour_step';
  if (parentCtx === 'repeat') return 'repeat';
  if (parentCtx === 'subassembly') return lowerCmd === 'repeat' ? 'repeat' : 'subassembly';
  if (parentCtx === 'with') return 'with';
  if (lowerCmd === 'sketch' || lowerCmd === 'hole' || lowerCmd === 'region') return 'sketch';
  if (lowerCmd === 'render') return 'render';
  if (lowerCmd === 'tour') return 'tour';
  if (lowerCmd === 'study') return 'study';
  if (lowerCmd === 'variant') return 'variant';
  if (lowerCmd === 'subassembly') return 'subassembly';
  if (lowerCmd === 'repeat') return 'repeat';
  if (lowerCmd === 'with') return 'with';
  return 'modeling';
}
