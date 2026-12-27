import { withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { oneProfile } from './profileCommands';
import { planeOf, profileMiddle } from './profiles';
import { toWorld } from '../sketch/plane';
import type { Command, Field, HandleSpec, Values } from './commands';
import type { BodyResult } from '../engine/evaluate';
import type { DisplayEdge, DisplayMesh } from '../engine/mesh';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import { refusal } from '../engine/refusal';

export const ok = { ok: true as const }, no = (reason: string) => ({ ok: false as const, reason });
/** The sheet's rules as fields: the K-factor's label says its prefill is an estimate. */
const ruleFields: readonly Field[] = [
  { key: 't', label: 'Thickness', kind: 'mm', min: 0.1 }, { key: 'r', label: 'Bend radius (inner)', kind: 'mm', min: 0.1 },
  { key: 'k', label: 'K-factor (0.5: estimate)', kind: 'ratio', min: 0, max: 1, step: 0.01 },
];
const UP_DOWN_NORMAL_OPTIONS = [{ value: 'up', label: 'Up (normal)' }, { value: 'down', label: 'Down (reverse)' }] as const;
const UP_DOWN_OUTWARD_OPTIONS = [{ value: 'up', label: 'Up (outward)' }, { value: 'down', label: 'Down (inward)' }] as const;
const SHEET_PLATE_FIELDS: readonly Field[] = [
  ...ruleFields,
  { key: 'side', label: 'Side', kind: 'choice', options: [{ value: 'up', label: 'Along the normal' }, { value: 'down', label: 'Against it' }] },
];
const SHEET_GUSSET_PROFILE_OPTIONS = [
  { value: 'triangular', label: 'Triangular' },
  { value: 'flat', label: 'Flat back' },
] as const;
const SHEET_GUSSET_STYLE_OPTIONS = [
  { value: 'stamped', label: 'Stamped (hollow back)' },
  { value: 'solid', label: 'Solid rib' },
] as const;
export const SHEET_GUSSET_FIELDS: readonly Field[] = [
  { key: 'profile', label: 'Profile', kind: 'choice', options: SHEET_GUSSET_PROFILE_OPTIONS },
  { key: 'style', label: 'Style', kind: 'choice', options: SHEET_GUSSET_STYLE_OPTIONS },
  { key: 'width', label: 'Width', kind: 'mm', min: 1, step: 0.5 },
  { key: 'leg1', label: 'Leg 1 length', kind: 'mm', min: 2, step: 1 },
  { key: 'leg2', label: 'Leg 2 length', kind: 'mm', min: 2, step: 1 },
  { key: 'count', label: 'Gussets', kind: 'count', min: 1, max: 8 },
  { key: 'spacing', label: 'Spacing', kind: 'mm', min: 4, when: (v: Values) => Number(v.count ?? 1) > 1 },
  { key: 'offset', label: 'Offset along bend', kind: 'mm', step: 1 },
];
export const SHEET_GUSSET_DEFAULTS: Values = {
  profile: 'triangular',
  style: 'stamped',
  width: 7,
  leg1: 10,
  leg2: 10,
  count: 1,
  spacing: 16,
  offset: 0,
};

const SHEET_LOFTED_SHAPE_OPTIONS = [
  { value: 'square-to-round', label: 'Square to round' },
  { value: 'round-to-round', label: 'Round to round (cone)' },
  { value: 'square-to-square', label: 'Square to square (hopper)' },
];
const SHEET_LOFTED_FORMING_OPTIONS = [
  { value: 'bent', label: 'Bent (press-brake)' },
  { value: 'formed', label: 'Formed (smooth roll)' },
];
const SHEET_LOFTED_SIDE_OPTIONS = [
  { value: 'outside', label: 'Outside' },
  { value: 'inside', label: 'Inside' },
  { value: 'midplane', label: 'Midplane' },
];
const SHEET_LOFTED_COMMON_FIELDS: readonly Field[] = [
  { key: 't', label: 'Thickness', kind: 'mm', min: 0.2, max: 20, step: 0.5 },
  { key: 'r', label: 'Bend radius', kind: 'mm', min: 0, max: 50, step: 0.5 },
  { key: 'forming', label: 'Forming', kind: 'choice', options: SHEET_LOFTED_FORMING_OPTIONS },
  { key: 'facets', label: 'Facets / corner', kind: 'count', min: 1, max: 12, when: v => v.forming !== 'formed' },
  { key: 'side', label: 'Thickness side', kind: 'choice', options: SHEET_LOFTED_SIDE_OPTIONS },
  { key: 'seamGap', label: 'Seam gap (0: closed)', kind: 'mm', min: 0, max: 10, step: 0.5 },
  { key: 'k', label: 'K-factor', kind: 'ratio', min: 0, max: 1, step: 0.02 },
];
export const SHEET_LOFTED_SKETCH_FIELDS: Field[] = [...SHEET_LOFTED_COMMON_FIELDS];
export const SHEET_LOFTED_PRESET_FIELDS: Field[] = [
  { key: 'shape', label: 'Transition', kind: 'choice', options: SHEET_LOFTED_SHAPE_OPTIONS },
  { key: 'baseW', label: 'Base width / Ø', kind: 'mm', min: 8, step: 2 },
  { key: 'baseD', label: 'Base depth', kind: 'mm', min: 8, step: 2, when: v => v.shape !== 'round-to-round' },
  { key: 'topD', label: 'Top Ø / width', kind: 'mm', min: 6, step: 2 },
  { key: 'height', label: 'Height', kind: 'mm', min: 4, step: 2 },
  ...SHEET_LOFTED_COMMON_FIELDS,
];
export const SHEET_LOFTED_DEFAULTS: Values = {
  shape: 'square-to-round',
  baseW: 60,
  baseD: 60,
  topD: 36,
  height: 45,
  t: 1.5,
  r: 2,
  forming: 'bent',
  facets: 3,
  side: 'outside',
  seamGap: 1.0,
  k: 0.44,
};
export const SHEET_CONVERT_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Bend radius (inner)', kind: 'mm', min: 0.1, step: 0.5 },
  { key: 'k', label: 'K-factor (0.5: estimate)', kind: 'ratio', min: 0, max: 1, step: 0.01 },
];
const SHEET_PROFILE_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Shape', kind: 'choice', options: [{ value: 'l', label: 'L bracket' }, { value: 'u', label: 'U channel' }, { value: 'z', label: 'Z' }, { value: 'hat', label: 'Hat' }] },
  { key: 'a', label: 'Base (outside)', kind: 'mm', min: 1 }, { key: 'b', label: 'Leg (outside)', kind: 'mm', min: 1 },
  { key: 'c', label: 'Lip', kind: 'mm', min: 1, when: (v: Values) => v.shape === 'z' || v.shape === 'hat' },
  { key: 'angle', label: 'Bend angle', kind: 'deg', min: 1, max: 179, step: 5, when: (v: Values) => v.shape === 'l' },
  { key: 'w', label: 'Width (along Y)', kind: 'mm', min: 1 },
  ...ruleFields,
  { key: 'x', label: 'At X', kind: 'mm' }, { key: 'y', label: 'At Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' },
];
export const RULES = { t: 1.5, r: 1.5, k: 0.5 } as const;
const SHEET_PLATE_DEFAULTS: Values = { ...RULES, side: 'up' };
export const SHEET_FLANGE_DEFAULTS: Values = { length: 20, angle: 90, direction: 'up', position: 'material-inside', measure: 'outer', r: 0, o0: 0, o1: 0, relief: 'rectangular', rw: 0, rd: 0, cornerOverlap: 'none', cornerGap: 0.2, overlapRatio: 0.5 };
export const SHEET_BEAD_DEFAULTS: Values = { width: 8, depth: 2.5, draftAngle: 15, filletRadius: 0.5, endCondition: 'rounded', direction: 'up' };
export const SHEET_PERFORATE_DEFAULTS: Values = { pattern: 'hex', holeSize: 5, slotLength: 10, pitch: 8, pitchY: 0, margin: 2, bendMargin: 4, angle: 0 };
export const SHEET_HEM_DEFAULTS: Values = { hemType: 'open', direction: 'up', length: 8, gap: 2, radius: 2, angle: 220, o0: 0, o1: 0 };
const SHEET_PLATE_NO_SKETCH = no('Finish a sketch first, or pick one sketch (in the viewport or the History).');
export const SHEET_CORNER_NO_EDGE = no('Pick the edge of a sheet plate\u2019s corner (between its two thickness faces).');
export const SHEET_PATH_FLANGE_NO_TARGET = no('Pick connected edges on a sheet body, or pick a finished sketch path.');
export const SHEET_BEAD_NO_FACE = no('Pick one planar skin face of a sheet-metal body (and optionally one sketch path).');
export const SHEET_SKIN_NO_FACE = no('Pick one planar skin face of a sheet-metal body.');
export const SHEET_PERFORATE_NO_FACE = no('Pick one planar skin face of a sheet-metal body (and optionally one closed sketch boundary).');
export const SHEET_CONVERT_NO_FACE = no('Pick one planar skin face of a solid plate to convert to sheet metal.');
export const SHEET_GUSSET_NO_BEND_FACE = no('Pick one cylindrical bend face (inner or outer) of a sheet-metal body.');
export function rulesOf(v: Values): { thickness: number; bendRadius: number; kFactor: number } {
  const thickness = Number(v.t), bendRadius = Number(v.r), kFactor = Number(v.k);
  if (!(thickness > 0) || !(bendRadius > 0)) throw refusal('SHEET_VALUE', 'Give the sheet a thickness and a bend radius above 0.');
  if (!(kFactor >= 0 && kFactor <= 1)) throw refusal('SHEET_VALUE', 'The K-factor lies from 0 (the inner face) to 1 (the outer face); 0.3–0.5 is usual.');
  return { thickness, bendRadius, kFactor };
}

export const sheetPlateCommand: Command = {
  id: 'sheet-plate', label: 'Sheet plate', icon: 'cad-sheet-plate', group: 'create', keywords: 'sheet metal base flange plate blank tab',
  hint: 'A sheet-metal plate from a finished sketch, carrying the sheet’s rules (thickness, bend radius, K-factor; the prefilled values are estimates)',
  available: ctx => oneProfile(ctx) ? ok : SHEET_PLATE_NO_SKETCH,
  fields: () => SHEET_PLATE_FIELDS,
  defaults: () => SHEET_PLATE_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = oneProfile(ctx);
    if (!p) return [];
    const t = Number(v.t);
    if (!Number.isFinite(t)) return [];
    const plane = planeOf(p.node);
    const origin = toWorld(plane, profileMiddle(p.node, ctx.doc.parameters));
    const sign = v.side === 'down' ? -1 : 1;
    const dir: Vec3 = [plane.normal[0] * sign, plane.normal[1] * sign, plane.normal[2] * sign];
    return [{
      key: 't',
      at: add(origin, scale(dir, t)),
      dir,
      min: 0.1,
      step: 0.5,
      flipOnZero: { key: 'side', normal: 'up', flipped: 'down', minAbs: 0.1 },
    }];
  },
  steps: ctx => { const p = oneProfile(ctx); return [{ label: 'Profile', text: p ? `Sketch ${p.index + 1}` : 'pick a finished sketch', done: !!p }]; },
  build: (ctx, v) => {
    const p = oneProfile(ctx); if (!p) throw refusal('SHEET_PICK', 'Pick one finished sketch.');
    return withNode(ctx.doc, { kind: 'sheet-base', sketch: p.index, ...rulesOf(v), ...(v.side === 'down' ? { reverse: true } : {}) });
  },
};

/**
 * The path of a bent profile in its plane (x along X, y up Z), the side its material lies on, and the dimensions it
 * takes to the outside of its bends: an L (its leg turned `angle` from the base), a U, a Z (outside at its first bend,
 * inside at its second) or a hat (the crown's outside).
 */
const cleanCoord = (n: number): number => (Math.abs(n) < 1e-12 ? 0 : Math.round(n * 1e9) / 1e9);

export function profilePath(shape: string, a: number, b: number, c: number, angle: number): { path: [number, number][]; side: 'left' | 'right' } {
  const th = angle * Math.PI / 180;
  switch (shape) {
    case 'u': return { path: [[0, b], [0, 0], [a, 0], [a, b]], side: 'left' };
    case 'z': return { path: [[0, b], [0, 0], [a, 0], [a, -c]], side: 'left' };
    case 'hat': return { path: [[-c, 0], [0, 0], [0, b], [a, b], [a, 0], [a + c, 0]], side: 'right' };
    default: return { path: [[cleanCoord(-b * Math.cos(th)), cleanCoord(b * Math.sin(th))], [0, 0], [a, 0]], side: 'left' };
  }
}

export const sheetProfileCommand: Command = {
  id: 'sheet-profile', label: 'Sheet profile', icon: 'cad-sheet-profile', group: 'create', keywords: 'sheet metal bracket angle channel l u z hat contour bend',
  hint: 'A bent sheet-metal profile — an L bracket, a U channel, a Z or a hat — its bends at the sheet’s radius, standing on the XZ plane',
  available: () => ok,
  fields: () => SHEET_PROFILE_FIELDS,
  defaults: ctx => {
    const right = ctx.bodies.reduce((m, b) => Math.max(m, b.mesh.bounds.max[0]), -Infinity);
    return { shape: 'l', a: 40, b: 30, c: 12, angle: 90, w: 30, ...RULES, x: Number.isFinite(right) ? Math.round(right + 16) : 0, y: 0, z: 0 };
  },
  handles: (_ctx, v): HandleSpec[] => {
    const a = Number(v.a), b = Number(v.b), w = Number(v.w);
    const x = Number(v.x ?? 0), y = Number(v.y ?? 0), z = Number(v.z ?? 0);
    if (![a, b, w, x, y, z].every(Number.isFinite)) return [];
    const midY = y + w / 2;
    const out: HandleSpec[] = [
      { key: 'a', at: [x + a, midY, z], dir: [1, 0, 0], min: 1, step: 1 },
      { key: 'w', at: [x + a / 2, y + w, z], dir: [0, 1, 0], min: 1, step: 1 },
    ];
    if (v.shape === 'l') {
      const ang = Number(v.angle ?? 90);
      const th = (Number.isFinite(ang) ? ang : 90) * Math.PI / 180;
      const tip: Vec3 = [x - b * Math.cos(th), midY, z + b * Math.sin(th)];
      const legDir: Vec3 = [-Math.cos(th), 0, Math.sin(th)];
      out.push({ key: 'b', at: tip, dir: legDir, min: 1, step: 1 });
      const arcFrom: Vec3 = [x - b, midY, z];
      out.push({
        key: 'angle',
        at: arcFrom,
        dir: [0, 1, 0],
        min: 1,
        max: 179,
        step: 5,
        arc: { centre: [x, midY, z], axis: [0, 1, 0], from: arcFrom, worldPlane: true },
      });
    } else {
      out.push({ key: 'b', at: [x, midY, z + b], dir: [0, 0, 1], min: 1, step: 1 });
    }
    return out;
  },
  build: (ctx, v) => {
    const [a, b, c, angle, w, x, y, z] = ['a', 'b', 'c', 'angle', 'w', 'x', 'y', 'z'].map(k => Number(v[k]));
    if (!(a > 0 && b > 0 && w > 0) || ((v.shape === 'z' || v.shape === 'hat') && !(c > 0))) throw refusal('SHEET_VALUE', 'Give the profile a base, a leg, a width (and a lip) above 0.');
    if (v.shape === 'l' && !(angle > 0 && angle < 180)) throw refusal('SHEET_VALUE', 'An L bends between 0 and 180°.');
    const { path, side } = profilePath(String(v.shape), a, b, c, angle);
    // (The plane's normal −Y with its X along X: the profile stands up, extruded from y + w back to y.)
    const node: ModelNode = { kind: 'sheet-contour', path, side, width: w, ...rulesOf(v), plane: { origin: [x, y + w, z], normal: [0, -1, 0], xAxis: [1, 0, 0] } };
    return withNode(ctx.doc, node);
  },
};

/** The one picked edge, on a sheet body (one made by a sheet feature: it has a flat, or the reason it has none). */
export function sheetEdge(ctx: Parameters<Command['available']>[0]) {
  const sel = ctx.selection.edges;
  if (sel.length !== 1) return null;
  const body = ctx.bodies[sel[0].body], edge = body?.mesh.edges[sel[0].edge];
  return body && edge && body.sheet ? { body, edge, T: body.sheet.thickness } : null;
}
export const FLANGE_PICK = 'Pick one straight edge on the skin of a sheet-metal body.';
const FLANGE_CURVED_PICK = 'Flange cannot use a curved edge. Select a straight edge on the skin of the sheet instead.';
export function flangeEdgeProblem(pick: ReturnType<typeof sheetEdge>): string | null {
  if (!pick) return FLANGE_PICK;
  // The exact circular support is native evidence; do not treat an uncertain display edge
  // as unsupported, or narrow the selection contract for Corner relief.
  return !pick.edge.straight && pick.edge.nativeCircle ? FLANGE_CURVED_PICK : null;
}

const POSITIONS = [{ value: 'material-inside', label: 'Material inside' }, { value: 'material-outside', label: 'Material outside' }, { value: 'bend-outside', label: 'Bend outside' }] as const;
const MEASURES = [{ value: 'outer', label: 'Outer sharp' }, { value: 'inner', label: 'Inner sharp' }, { value: 'tangent', label: 'From the bend' }] as const;

export const SHEET_FLANGE_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Length', kind: 'mm', min: 0.1 }, { key: 'angle', label: 'Angle', kind: 'deg', min: 1, max: 179, step: 5 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_NORMAL_OPTIONS },
  { key: 'position', label: 'Position', kind: 'choice', options: POSITIONS }, { key: 'measure', label: 'Length to', kind: 'choice', options: MEASURES },
  { key: 'r', label: 'Bend radius (0: the sheet\u2019s)', kind: 'mm', min: 0 },
  { key: 'o0', label: 'Offset at start', kind: 'mm', min: 0 }, { key: 'o1', label: 'Offset at end', kind: 'mm', min: 0 },
  { key: 'relief', label: 'Relief', kind: 'choice', options: [{ value: 'rectangular', label: 'Rectangular' }, { value: 'obround', label: 'Obround' }, { value: 'none', label: 'None' }], when: (v: Values) => Number(v.o0) > 0 || Number(v.o1) > 0 },
  { key: 'rw', label: 'Relief width (0: T, estimate)', kind: 'mm', min: 0, when: (v: Values) => (Number(v.o0) > 0 || Number(v.o1) > 0) && v.relief !== 'none' },
  { key: 'rd', label: 'Relief depth (0: T, estimate)', kind: 'mm', min: 0, when: (v: Values) => (Number(v.o0) > 0 || Number(v.o1) > 0) && v.relief !== 'none' },
  { key: 'cornerOverlap', label: 'Corner overlap', kind: 'choice', options: [{ value: 'none', label: 'None' }, { value: 'butt', label: 'Butt' }, { value: 'partial', label: 'Partial overlap' }, { value: 'full', label: 'Full overlap' }, { value: 'miter', label: 'Miter' }] },
  { key: 'cornerGap', label: 'Corner gap', kind: 'mm', min: 0.01, when: (v: Values) => v.cornerOverlap !== undefined && v.cornerOverlap !== 'none' },
  { key: 'overlapRatio', label: 'Overlap ratio', kind: 'ratio', min: 0.05, max: 0.95, step: 0.05, when: (v: Values) => v.cornerOverlap === 'partial' },
];
export const SHEET_CORNER_RELIEF_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Shape', kind: 'choice', options: [{ value: 'square', label: 'Square' }, { value: 'round', label: 'Round' }, { value: 'obround', label: 'Obround' }, { value: 'tear', label: 'Tear' }] },
  { key: 'size', label: 'Size (default R + T)', kind: 'mm', min: 0.1 },
];
export const SHEET_PATH_FLANGE_FIELDS: readonly Field[] = [
  { key: 'height', label: 'Flange height', kind: 'mm', min: 0.1 },
  { key: 'angle', label: 'Bend angle', kind: 'deg', min: 1, max: 179, step: 5 },
  { key: 'position', label: 'Position (attached)', kind: 'choice', options: POSITIONS },
  { key: 'measure', label: 'Length to', kind: 'choice', options: MEASURES },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_NORMAL_OPTIONS },
  { key: 'width', label: 'Base width (standalone)', kind: 'mm', min: 0.5 },
  { key: 't', label: 'Thickness (standalone)', kind: 'mm', min: 0.1 },
  { key: 'r', label: 'Bend radius (0: sheet default)', kind: 'mm', min: 0 },
  { key: 'k', label: 'K-factor (standalone)', kind: 'ratio', min: 0, max: 1, step: 0.01 },
  { key: 'side', label: 'Side (standalone)', kind: 'choice', options: [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }] },
];
export const SHEET_BEAD_FIELDS: readonly Field[] = [
  { key: 'width', label: 'Width', kind: 'mm', min: 0.5 },
  { key: 'depth', label: 'Depth', kind: 'mm', min: 0.2 },
  { key: 'draftAngle', label: 'Draft angle', kind: 'deg', min: 0, max: 45, step: 1 },
  { key: 'filletRadius', label: 'Fillet radius', kind: 'mm', min: 0 },
  { key: 'endCondition', label: 'End condition', kind: 'choice', options: [{ value: 'rounded', label: 'Rounded' }, { value: 'lance', label: 'Lance' }, { value: 'flat', label: 'Flat' }] },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_OUTWARD_OPTIONS },
];
export const SHEET_LOUVER_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Length', kind: 'mm', min: 4 },
  { key: 'width', label: 'Width', kind: 'mm', min: 1 },
  { key: 'height', label: 'Height', kind: 'mm', min: 1 },
  { key: 'count', label: 'Louvers', kind: 'count', min: 1, max: 12 },
  { key: 'spacing', label: 'Spacing', kind: 'mm', min: 2, when: (v: Values) => Number(v.count ?? 1) > 1 },
  { key: 'angle', label: 'Angle', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_OUTWARD_OPTIONS },
  { key: 'u', label: 'Centre U', kind: 'mm' },
  { key: 'v', label: 'Centre V', kind: 'mm' },
];
export const SHEET_EXTRUDED_HOLE_FIELDS: readonly Field[] = [
  { key: 'innerDiameter', label: 'Inner diameter', kind: 'mm', min: 1.2, max: 500, step: 0.5 },
  { key: 'height', label: 'Collar height', kind: 'mm', min: 0.5, max: 40, step: 0.5 },
  { key: 'wallThickness', label: 'Wall thickness', kind: 'mm', min: 0.3, max: 20, step: 0.1 },
  { key: 'flare', label: 'Root flare', kind: 'mm', min: 0, max: 10, step: 0.1 },
  { key: 'count', label: 'Collars', kind: 'count', min: 1, max: 12 },
  { key: 'spacing', label: 'Spacing', kind: 'mm', min: 4, when: (v: Values) => Number(v.count ?? 1) > 1 },
  { key: 'angle', label: 'Angle', kind: 'deg', min: -180, max: 180, step: 15, when: (v: Values) => Number(v.count ?? 1) > 1 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_OUTWARD_OPTIONS },
  { key: 'u', label: 'Centre U', kind: 'mm' },
  { key: 'v', label: 'Centre V', kind: 'mm' },
];
export const SHEET_BRIDGE_LANCE_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Bridge length', kind: 'mm', min: 6 },
  { key: 'width', label: 'Strap width', kind: 'mm', min: 1.5 },
  { key: 'height', label: 'Clearance height', kind: 'mm', min: 1 },
  { key: 'legAngle', label: 'Leg angle', kind: 'deg', min: 30, max: 85, step: 5 },
  { key: 'count', label: 'Bridges', kind: 'count', min: 1, max: 12 },
  { key: 'spacing', label: 'Spacing', kind: 'mm', min: 3, when: (v: Values) => Number(v.count ?? 1) > 1 },
  { key: 'angle', label: 'Angle', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_OUTWARD_OPTIONS },
  { key: 'u', label: 'Centre U', kind: 'mm' },
  { key: 'v', label: 'Centre V', kind: 'mm' },
];
const SHEET_DIMPLE_SHAPE_OPTIONS = [
  { value: 'round', label: 'Round' },
  { value: 'rectangle', label: 'Rectangle' },
  { value: 'hex', label: 'Hexagon' },
] as const;
export const SHEET_DIMPLE_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Shape', kind: 'choice', options: SHEET_DIMPLE_SHAPE_OPTIONS },
  { key: 'size', label: 'Diameter / Width', kind: 'mm', min: 4 },
  { key: 'length', label: 'Length', kind: 'mm', min: 4, when: (v: Values) => v.shape === 'rectangle' },
  { key: 'depth', label: 'Depth', kind: 'mm', min: 0.5 },
  { key: 'draftAngle', label: 'Draft angle', kind: 'deg', min: 0, max: 60, step: 5 },
  { key: 'holeDiameter', label: 'Pilot hole Ø (0: closed)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'angle', label: 'Angle', kind: 'deg', min: -180, max: 180, step: 15, when: (v: Values) => v.shape !== 'round' },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_OUTWARD_OPTIONS },
  { key: 'u', label: 'Centre U', kind: 'mm' },
  { key: 'v', label: 'Centre V', kind: 'mm' },
];
export const SHEET_PERFORATE_FIELDS: readonly Field[] = [
  { key: 'pattern', label: 'Pattern', kind: 'choice', options: [{ value: 'hex', label: 'Hexagonal' }, { value: 'round', label: 'Round' }, { value: 'square', label: 'Square' }, { value: 'slotted', label: 'Slotted' }] },
  { key: 'holeSize', label: 'Hole size', kind: 'mm', min: 0.2 },
  { key: 'slotLength', label: 'Slot length', kind: 'mm', min: 0.4, when: (v: Values) => v.pattern === 'slotted' },
  { key: 'pitch', label: 'Pitch', kind: 'mm', min: 0.3 },
  { key: 'pitchY', label: 'Row pitch (0: match Pitch)', kind: 'mm', min: 0 },
  { key: 'margin', label: 'Margin', kind: 'mm', min: 0 },
  { key: 'bendMargin', label: 'Bend clearance', kind: 'mm', min: 0 },
  { key: 'angle', label: 'Angle', kind: 'deg', min: -180, max: 180, step: 15 },
];
export const SHEET_HEM_FIELDS: readonly Field[] = [
  { key: 'hemType', label: 'Hem type', kind: 'choice', options: [
    { value: 'open', label: 'Open (180° + gap)' },
    { value: 'closed', label: 'Closed (flat 180°)' },
    { value: 'teardrop', label: 'Teardrop' },
    { value: 'rolled', label: 'Rolled' },
  ] },
  { key: 'length', label: 'Length', kind: 'mm', min: 0.2, step: 0.5, when: (v: Values) => v.hemType !== 'rolled' },
  { key: 'gap', label: 'Gap', kind: 'mm', min: 0.2, step: 0.5, when: (v: Values) => (v.hemType ?? 'open') === 'open' },
  { key: 'radius', label: 'Roll radius', kind: 'mm', min: 0.5, step: 0.5, when: (v: Values) => v.hemType === 'teardrop' || v.hemType === 'rolled' },
  { key: 'angle', label: 'Roll angle', kind: 'deg', min: 185, max: 270, step: 5, when: (v: Values) => v.hemType === 'teardrop' || v.hemType === 'rolled' },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_NORMAL_OPTIONS },
  { key: 'o0', label: 'Offset at start', kind: 'mm', min: 0 },
  { key: 'o1', label: 'Offset at end', kind: 'mm', min: 0 },
];
export const SHEET_JOG_FIELDS: readonly Field[] = [
  { key: 'offset', label: 'Step offset', kind: 'mm', min: 1, step: 0.5 },
  { key: 'length', label: 'Return length', kind: 'mm', min: 0.5, step: 0.5 },
  { key: 'angle', label: 'Bend angle', kind: 'deg', min: 15, max: 90, step: 5 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_NORMAL_OPTIONS },
  { key: 'o0', label: 'Offset at start', kind: 'mm', min: 0 },
  { key: 'o1', label: 'Offset at end', kind: 'mm', min: 0 },
];
export const SHEET_BEND_FIELDS: readonly Field[] = [
  { key: 'distance', label: 'Bend distance', kind: 'mm', min: 1, step: 1 },
  { key: 'angle', label: 'Bend angle', kind: 'deg', min: 1, max: 175, step: 5 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_NORMAL_OPTIONS },
  { key: 'o0', label: 'Offset at start', kind: 'mm', min: 0 },
  { key: 'o1', label: 'Offset at end', kind: 'mm', min: 0 },
];

export const finite3 = (p: readonly number[] | undefined): p is Vec3 =>
  !!p && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
const unit3 = (v: readonly number[] | undefined): v is Vec3 =>
  finite3(v) && Math.abs(len(v) - 1) <= 1e-6;
export const cleanZero = (v: Vec3): Vec3 => [
  Math.abs(v[0]) < 1e-15 ? 0 : v[0],
  Math.abs(v[1]) < 1e-15 ? 0 : v[1],
  Math.abs(v[2]) < 1e-15 ? 0 : v[2],
];

function faceBehindPlane(mesh: DisplayMesh, faceIndex: number, origin: Vec3, outward: Vec3, tol: number): boolean {
  let count = 0, maxD = -Infinity, minD = Infinity;
  const { positions, faceOfVertex } = mesh;
  for (let v = 0; v < faceOfVertex.length; v++) {
    if (faceOfVertex[v] !== faceIndex) continue;
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    const d = (x - origin[0]) * outward[0] + (y - origin[1]) * outward[1] + (z - origin[2]) * outward[2];
    if (d > maxD) maxD = d;
    if (d < minD) minD = d;
    count++;
  }
  return count > 0 && maxD <= tol && minD < -tol;
}

function hasEdgeBelow(
  mesh: DisplayMesh,
  thicknessFaceIndex: number,
  origin: Vec3,
  u: Vec3,
  span: number,
  skinNormal: Vec3,
  thickness: number,
): boolean {
  const tol = 1e-5 * Math.max(1, thickness, span);
  for (const member of mesh.edges) {
    if (!member.straight || !member.faces.includes(thicknessFaceIndex)) continue;
    if (!finite3(member.a) || !finite3(member.b)) continue;
    const d = sub(member.b, member.a), l = len(d);
    if (!(l > tol) || Math.abs(Math.abs(dot(d, u)) / l - 1) > 1e-6) continue;
    if (Math.abs(dot(sub(member.a, origin), skinNormal) + thickness) > tol) continue;
    if (Math.abs(dot(sub(member.b, origin), skinNormal) + thickness) > tol) continue;
    const s0 = Math.min(dot(sub(member.a, origin), u), dot(sub(member.b, origin), u));
    const s1 = Math.max(dot(sub(member.a, origin), u), dot(sub(member.b, origin), u));
    if (Math.min(s1, span) - Math.max(s0, 0) > tol) return true;
  }
  return false;
}

/**
 * Derive the orthonormal sheet-flange frame `(m, n, w)` strictly from the selected native sheet skin
 * and thickness face of `edge`. Returns `null` when frame evidence is uncertain or unsupported rather
 * than falling back to a world axis.
 */
export function sheetFlangeFrame(body: BodyResult, edge: DisplayEdge) {
  const sheet = body.sheet;
  if (!sheet || !(Number.isFinite(sheet.thickness) && sheet.thickness > 0)
    || !(Number.isFinite(sheet.bendRadius) && sheet.bendRadius > 0)) return null;
  if (!edge.straight || !edge.nativeJoint) return null;
  if (!finite3(edge.a) || !finite3(edge.b)) return null;
  if (edge.faces.length !== 2 || edge.faces[0] === edge.faces[1]) return null;

  const mesh = body.mesh;
  const f0 = mesh.faces[edge.faces[0]], f1 = mesh.faces[edge.faces[1]];
  if (!f0 || !f1 || f0.facet || f1.facet) return null;
  if (f0.exact?.kind !== 'plane' || f1.exact?.kind !== 'plane') return null;
  const p0 = f0.exact, p1 = f1.exact;
  if (!finite3(p0.o) || !unit3(p0.n) || !finite3(p1.o) || !unit3(p1.n)) return null;

  const diff = sub(edge.b, edge.a);
  const span = len(diff);
  const coordScale = Math.max(1, ...edge.a.map(Math.abs), ...edge.b.map(Math.abs), span, sheet.thickness);
  const tol = 1e-6 * coordScale;
  if (!Number.isFinite(span) || !(span > tol)) return null;
  const u = scale(diff, 1 / span);
  if (!unit3(u)) return null;

  for (const plane of [p0, p1]) {
    if (Math.abs(dot(sub(edge.a, plane.o), plane.n)) > tol || Math.abs(dot(sub(edge.b, plane.o), plane.n)) > tol) return null;
  }
  if (Math.abs(dot(p0.n, p1.n)) > 1e-6 || Math.abs(dot(p0.n, u)) > 1e-6 || Math.abs(dot(p1.n, u)) > 1e-6) return null;

  const faces = [f0, f1] as const;
  const planes = [p0, p1] as const;
  const matches: { m: Vec3; n: Vec3 }[] = [];
  for (const [s, k] of [[0, 1], [1, 0]] as const) {
    const skin = faces[s], thicknessFace = faces[k];
    const ns = planes[s].n, me = planes[k].n;
    if (faceBehindPlane(mesh, skin.index, edge.a, me, tol)
      && hasEdgeBelow(mesh, thicknessFace.index, edge.a, u, span, ns, sheet.thickness)) {
      matches.push({ m: me, n: ns });
    }
  }
  if (matches.length !== 1) return null;

  const m = cleanZero(matches[0].m);
  const n = cleanZero(matches[0].n);
  const w = cleanZero(cross(m, n));
  if (!unit3(w) || Math.abs(Math.abs(dot(w, u)) - 1) > 1e-6) return null;

  return {
    a: [...edge.a] as Vec3,
    b: [...edge.b] as Vec3,
    u,
    span,
    m,
    n,
    w,
    thickness: sheet.thickness,
    bendRadius: sheet.bendRadius,
  };
}

/**
 * Viewport handles for `sheet-flange`, oriented strictly to the selected sheet edge's native skin/hinge
 * frame and current signed flange geometry (`length`, `angle`, `position`, `measure`, `r`, `o0`, `o1`).
 */
export function sheetFlangeHandles(body: BodyResult, edge: DisplayEdge, v: Values): HandleSpec[] {
  const frame = sheetFlangeFrame(body, edge);
  if (!frame) return [];

  const lengthVal = Number(v.length);
  const deg = Number(v.angle);
  const ownR = Number(v.r ?? 0);
  const o0 = Number(v.o0 ?? 0);
  const o1 = Number(v.o1 ?? 0);
  if (!Number.isFinite(lengthVal) || !(lengthVal > 0)) return [];
  if (!Number.isFinite(deg) || !(deg > 1e-6 && deg < 180 - 1e-6)) return [];
  if (!Number.isFinite(ownR) || ownR < 0) return [];
  if (!Number.isFinite(o0) || !Number.isFinite(o1) || o0 < 0 || o1 < 0 || o0 + o1 >= frame.span - 1e-6) return [];

  const R = ownR > 0 ? ownR : frame.bendRadius;
  const T = frame.thickness;
  const measure = v.measure === 'inner' || v.measure === 'tangent' ? v.measure : 'outer';
  const position = v.position === 'material-outside' || v.position === 'bend-outside' ? v.position : 'material-inside';

  const th = deg * Math.PI / 180;
  const sin = Math.sin(th), cos = Math.cos(th);
  const ossb = (R + T) * Math.tan(th / 2);
  const issb = R * Math.tan(th / 2);
  const rawStraight = measure === 'outer' ? lengthVal - ossb : measure === 'inner' ? lengthVal - issb : lengthVal;
  const straight = Math.max(0, rawStraight);
  const trim = position === 'material-inside' ? ossb : position === 'material-outside' ? issb : 0;

  const flip = v.direction === 'down';
  const n = flip ? cleanZero(scale(frame.n, -1)) : frame.n;
  const w = flip ? cleanZero(scale(frame.w, -1)) : frame.w;
  const mid = scale(add(frame.a, frame.b), 0.5);
  const baseMid = flip ? add(mid, scale(frame.n, -T)) : mid;
  const hingeMid = cleanZero(o0 === o1 ? baseMid : add(baseMid, scale(frame.u, (o0 - o1) / 2)));

  // Exact flange leg unit direction and tip midpoint in the local (m, n) section frame (matches kernel flangeSection).
  const flangeDir = cleanZero(add(scale(frame.m, cos), scale(n, sin)));
  const xTip = -trim + (R + T / 2) * sin + straight * cos;
  const yTip = R - (R + T / 2) * cos + straight * sin;
  const lengthAt = cleanZero(add(hingeMid, add(scale(frame.m, xTip), scale(n, yTip))));

  // Bend-angle arc in the (m, n) plane about w = cross(m, n): starts at 0° (+m, flat continuation)
  // and sweeps positively through `angle` to `flangeDir(angle)` so dragging matches the signed bend.
  const rad = Math.max(8, Math.min(24, lengthVal * 0.6));
  const arcFrom = cleanZero(add(hingeMid, scale(frame.m, rad)));
  const arcAxis = w;

  if (![lengthAt, flangeDir, hingeMid, arcAxis, arcFrom].every(finite3)) return [];

  return [
    { key: 'length', at: lengthAt, dir: flangeDir, min: 0.1 },
    {
      key: 'angle',
      at: arcFrom,
      dir: arcAxis,
      min: 1,
      max: 179,
      step: 5,
      arc: { centre: hingeMid, axis: arcAxis, from: arcFrom, worldPlane: true },
    },
  ];
}
