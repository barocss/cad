import type { Statement, StatementArg, ValueExpr } from './ast.js';

export interface StaticLintIssue {
  readonly kind: 'invalid_option_value';
  readonly command?: string;
  readonly key?: string;
  readonly allowedValues?: readonly string[];
  readonly line: number;
  readonly col: number;
  readonly message: string;
}

export const EXTRA_COMMAND_ENUMS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  cutaway: {
    plane: ['x', 'y', 'z', 'xy', 'xz', 'yz'],
    keep: ['positive', 'negative'],
  },
};

export const KNOWN_NON_SPEC_MODELING_VERBS: ReadonlySet<string> = new Set([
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

export const KNOWN_SKETCH_EXTRA_VERBS: ReadonlySet<string> = new Set([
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

export const BODY_CREATING_VERBS: ReadonlySet<string> = new Set([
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

export function mergedEnumsFor(
  lowerCmd: string,
  specEnums?: Readonly<Record<string, readonly string[]>>,
): Readonly<Record<string, readonly string[]>> | undefined {
  const extra = EXTRA_COMMAND_ENUMS[lowerCmd];
  if (!extra) return specEnums;
  if (!specEnums) return extra;
  return { ...specEnums, ...extra };
}

export function findNonFiniteLiteral(expr: ValueExpr): string | null {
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

export function hasEmptyParensExpr(expr: ValueExpr): boolean {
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

export function validateStaticOptionValues(
  stmt: Statement,
  args: readonly StatementArg[],
  ctx: 'modeling' | 'sketch',
  out: { push(issue: StaticLintIssue): void },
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
