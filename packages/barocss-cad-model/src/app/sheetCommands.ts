// Sheet metal (R12.1, D116): a plate from a finished sketch, and a bent profile (L, U, Z or hat) standing on the XZ
// plane. Each carries the sheet's rules — thickness, the bends' inner radius and the K-factor. The prefilled rules
// (1.5 mm, R = T, K 0.5) are estimates, not material data (D115): the K-factor's prefill is the sheet's middle, and a
// real air bend's neutral layer lies lower; the body's panel says so.
import { withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { oneProfile } from './profileCommands';
import { planeOf, profileMiddle } from './profiles';
import { toWorld } from '../sketch/plane';
import { refOf } from './bodyRef';
import { faceUVBasis, projectWorldToFaceUV } from './enclosureCommands';
import type { Command, Field, HandleSpec, Values } from './commands';
import type { BodyResult } from '../engine/evaluate';
import type { DisplayEdge, DisplayMesh } from '../engine/mesh';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import { refusal } from '../engine/refusal';

const ok = { ok: true as const }, no = (reason: string) => ({ ok: false as const, reason });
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
const SHEET_GUSSET_FIELDS: readonly Field[] = [
  { key: 'profile', label: 'Profile', kind: 'choice', options: SHEET_GUSSET_PROFILE_OPTIONS },
  { key: 'style', label: 'Style', kind: 'choice', options: SHEET_GUSSET_STYLE_OPTIONS },
  { key: 'width', label: 'Width', kind: 'mm', min: 1, step: 0.5 },
  { key: 'leg1', label: 'Leg 1 length', kind: 'mm', min: 2, step: 1 },
  { key: 'leg2', label: 'Leg 2 length', kind: 'mm', min: 2, step: 1 },
  { key: 'count', label: 'Gussets', kind: 'count', min: 1, max: 8 },
  { key: 'spacing', label: 'Spacing', kind: 'mm', min: 4, when: (v: Values) => Number(v.count ?? 1) > 1 },
  { key: 'offset', label: 'Offset along bend', kind: 'mm', step: 1 },
];
const SHEET_GUSSET_DEFAULTS: Values = {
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
const SHEET_LOFTED_SKETCH_FIELDS: Field[] = [...SHEET_LOFTED_COMMON_FIELDS];
const SHEET_LOFTED_PRESET_FIELDS: Field[] = [
  { key: 'shape', label: 'Transition', kind: 'choice', options: SHEET_LOFTED_SHAPE_OPTIONS },
  { key: 'baseW', label: 'Base width / Ø', kind: 'mm', min: 8, step: 2 },
  { key: 'baseD', label: 'Base depth', kind: 'mm', min: 8, step: 2, when: v => v.shape !== 'round-to-round' },
  { key: 'topD', label: 'Top Ø / width', kind: 'mm', min: 6, step: 2 },
  { key: 'height', label: 'Height', kind: 'mm', min: 4, step: 2 },
  ...SHEET_LOFTED_COMMON_FIELDS,
];
const SHEET_LOFTED_DEFAULTS: Values = {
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
const SHEET_CONVERT_FIELDS: readonly Field[] = [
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
const RULES = { t: 1.5, r: 1.5, k: 0.5 } as const;
const SHEET_PLATE_DEFAULTS: Values = { ...RULES, side: 'up' };
const SHEET_FLANGE_DEFAULTS: Values = { length: 20, angle: 90, direction: 'up', position: 'material-inside', measure: 'outer', r: 0, o0: 0, o1: 0, relief: 'rectangular', rw: 0, rd: 0, cornerOverlap: 'none', cornerGap: 0.2, overlapRatio: 0.5 };
const SHEET_BEAD_DEFAULTS: Values = { width: 8, depth: 2.5, draftAngle: 15, filletRadius: 0.5, endCondition: 'rounded', direction: 'up' };
const SHEET_PERFORATE_DEFAULTS: Values = { pattern: 'hex', holeSize: 5, slotLength: 10, pitch: 8, pitchY: 0, margin: 2, bendMargin: 4, angle: 0 };
const SHEET_HEM_DEFAULTS: Values = { hemType: 'open', direction: 'up', length: 8, gap: 2, radius: 2, angle: 220, o0: 0, o1: 0 };
const SHEET_PLATE_NO_SKETCH = no('Finish a sketch first, or pick one sketch (in the viewport or the History).');
const SHEET_CORNER_NO_EDGE = no('Pick the edge of a sheet plate\u2019s corner (between its two thickness faces).');
const SHEET_PATH_FLANGE_NO_TARGET = no('Pick connected edges on a sheet body, or pick a finished sketch path.');
const SHEET_BEAD_NO_FACE = no('Pick one planar skin face of a sheet-metal body (and optionally one sketch path).');
const SHEET_SKIN_NO_FACE = no('Pick one planar skin face of a sheet-metal body.');
const SHEET_PERFORATE_NO_FACE = no('Pick one planar skin face of a sheet-metal body (and optionally one closed sketch boundary).');
const SHEET_CONVERT_NO_FACE = no('Pick one planar skin face of a solid plate to convert to sheet metal.');
const SHEET_GUSSET_NO_BEND_FACE = no('Pick one cylindrical bend face (inner or outer) of a sheet-metal body.');
function rulesOf(v: Values): { thickness: number; bendRadius: number; kFactor: number } {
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
function sheetEdge(ctx: Parameters<Command['available']>[0]) {
  const sel = ctx.selection.edges;
  if (sel.length !== 1) return null;
  const body = ctx.bodies[sel[0].body], edge = body?.mesh.edges[sel[0].edge];
  return body && edge && body.sheet ? { body, edge, T: body.sheet.thickness } : null;
}
const FLANGE_PICK = 'Pick one straight edge on the skin of a sheet-metal body.';
const FLANGE_CURVED_PICK = 'Flange cannot use a curved edge. Select a straight edge on the skin of the sheet instead.';
function flangeEdgeProblem(pick: ReturnType<typeof sheetEdge>): string | null {
  if (!pick) return FLANGE_PICK;
  // The exact circular support is native evidence; do not treat an uncertain display edge
  // as unsupported, or narrow the selection contract for Corner relief.
  return !pick.edge.straight && pick.edge.nativeCircle ? FLANGE_CURVED_PICK : null;
}

const POSITIONS = [{ value: 'material-inside', label: 'Material inside' }, { value: 'material-outside', label: 'Material outside' }, { value: 'bend-outside', label: 'Bend outside' }] as const;
const MEASURES = [{ value: 'outer', label: 'Outer sharp' }, { value: 'inner', label: 'Inner sharp' }, { value: 'tangent', label: 'From the bend' }] as const;

const SHEET_FLANGE_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Length', kind: 'mm', min: 0.1 }, { key: 'angle', label: 'Angle', kind: 'deg', min: 1, max: 179, step: 5 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_NORMAL_OPTIONS },
  { key: 'position', label: 'Position', kind: 'choice', options: POSITIONS }, { key: 'measure', label: 'Length to', kind: 'choice', options: MEASURES },
  { key: 'r', label: 'Bend radius (0: the sheet\u2019s)', kind: 'mm', min: 0 },
  { key: 'o0', label: 'Offset at start', kind: 'mm', min: 0 }, { key: 'o1', label: 'Offset at end', kind: 'mm', min: 0 },
  { key: 'relief', label: 'Relief', kind: 'choice', options: [{ value: 'rectangular', label: 'Rectangular' }, { value: 'obround', label: 'Obround' }, { value: 'none', label: 'None' }], when: (v: Values) => Number(v.o0) > 0 || Number(v.o1) > 0 },
  { key: 'rw', label: 'Relief width (0: T, estimate)', kind: 'mm', min: 0, when: (v: Values) => (Number(v.o0) > 0 || Number(v.o1) > 0) && v.relief !== 'none' },
  { key: 'rd', label: 'Relief depth (0: T, estimate)', kind: 'mm', min: 0, when: (v: Values) => (Number(v.o0) > 0 || Number(v.o1) > 0) && v.relief !== 'none' },
  { key: 'cornerOverlap', label: 'Corner overlap', kind: 'choice', options: [{ value: 'none', label: 'None' }, { value: 'butt', label: 'Butt' }, { value: 'partial', label: 'Partial overlap' }, { value: 'full', label: 'Full overlap' }] },
  { key: 'cornerGap', label: 'Corner gap', kind: 'mm', min: 0.01, when: (v: Values) => v.cornerOverlap !== undefined && v.cornerOverlap !== 'none' },
  { key: 'overlapRatio', label: 'Overlap ratio', kind: 'ratio', min: 0.05, max: 0.95, step: 0.05, when: (v: Values) => v.cornerOverlap === 'partial' },
];
const SHEET_CORNER_RELIEF_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Shape', kind: 'choice', options: [{ value: 'square', label: 'Square' }, { value: 'round', label: 'Round' }] },
  { key: 'size', label: 'Size (default R + T)', kind: 'mm', min: 0.1 },
];
const SHEET_PATH_FLANGE_FIELDS: readonly Field[] = [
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
const SHEET_BEAD_FIELDS: readonly Field[] = [
  { key: 'width', label: 'Width', kind: 'mm', min: 0.5 },
  { key: 'depth', label: 'Depth', kind: 'mm', min: 0.2 },
  { key: 'draftAngle', label: 'Draft angle', kind: 'deg', min: 0, max: 45, step: 1 },
  { key: 'filletRadius', label: 'Fillet radius', kind: 'mm', min: 0 },
  { key: 'endCondition', label: 'End condition', kind: 'choice', options: [{ value: 'rounded', label: 'Rounded' }, { value: 'lance', label: 'Lance' }, { value: 'flat', label: 'Flat' }] },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_OUTWARD_OPTIONS },
];
const SHEET_LOUVER_FIELDS: readonly Field[] = [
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
const SHEET_EXTRUDED_HOLE_FIELDS: readonly Field[] = [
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
const SHEET_BRIDGE_LANCE_FIELDS: readonly Field[] = [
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
const SHEET_DIMPLE_FIELDS: readonly Field[] = [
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
const SHEET_PERFORATE_FIELDS: readonly Field[] = [
  { key: 'pattern', label: 'Pattern', kind: 'choice', options: [{ value: 'hex', label: 'Hexagonal' }, { value: 'round', label: 'Round' }, { value: 'square', label: 'Square' }, { value: 'slotted', label: 'Slotted' }] },
  { key: 'holeSize', label: 'Hole size', kind: 'mm', min: 0.2 },
  { key: 'slotLength', label: 'Slot length', kind: 'mm', min: 0.4, when: (v: Values) => v.pattern === 'slotted' },
  { key: 'pitch', label: 'Pitch', kind: 'mm', min: 0.3 },
  { key: 'pitchY', label: 'Row pitch (0: match Pitch)', kind: 'mm', min: 0 },
  { key: 'margin', label: 'Margin', kind: 'mm', min: 0 },
  { key: 'bendMargin', label: 'Bend clearance', kind: 'mm', min: 0 },
  { key: 'angle', label: 'Angle', kind: 'deg', min: -180, max: 180, step: 15 },
];
const SHEET_HEM_FIELDS: readonly Field[] = [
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
const SHEET_JOG_FIELDS: readonly Field[] = [
  { key: 'offset', label: 'Step offset', kind: 'mm', min: 1, step: 0.5 },
  { key: 'length', label: 'Return length', kind: 'mm', min: 0.5, step: 0.5 },
  { key: 'angle', label: 'Bend angle', kind: 'deg', min: 15, max: 90, step: 5 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_NORMAL_OPTIONS },
  { key: 'o0', label: 'Offset at start', kind: 'mm', min: 0 },
  { key: 'o1', label: 'Offset at end', kind: 'mm', min: 0 },
];
const SHEET_BEND_FIELDS: readonly Field[] = [
  { key: 'distance', label: 'Bend distance', kind: 'mm', min: 1, step: 1 },
  { key: 'angle', label: 'Bend angle', kind: 'deg', min: 1, max: 175, step: 5 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: UP_DOWN_NORMAL_OPTIONS },
  { key: 'o0', label: 'Offset at start', kind: 'mm', min: 0 },
  { key: 'o1', label: 'Offset at end', kind: 'mm', min: 0 },
];

const finite3 = (p: readonly number[] | undefined): p is Vec3 =>
  !!p && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
const unit3 = (v: readonly number[] | undefined): v is Vec3 =>
  finite3(v) && Math.abs(len(v) - 1) <= 1e-6;
const cleanZero = (v: Vec3): Vec3 => [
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
function sheetFlangeFrame(body: BodyResult, edge: DisplayEdge) {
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
function sheetFlangeHandles(body: BodyResult, edge: DisplayEdge, v: Values): HandleSpec[] {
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

/**
 * An edge flange (R12.3, D118) on a picked straight edge of a sheet's skin: bent up from that skin, its length to the
 * outer virtual sharp by default, the plate trimmed so that sharp lies on the edge (material inside); a part width by
 * offsets from the edge's ends, with a relief cut at each end inside the edge (T wide and T past the bend unless given:
 * estimates).
 */
export const sheetFlangeCommand: Command = {
  id: 'sheet-flange', label: 'Flange', icon: 'cad-sheet-flange', group: 'modify', keywords: 'sheet metal edge flange bend tab lip return',
  hint: 'Bend a flange up from a straight edge of a sheet: its length, angle and position, part width with reliefs at its ends',
  available: ctx => { const problem = flangeEdgeProblem(sheetEdge(ctx)); return problem ? no(problem) : ok; },
  fields: () => SHEET_FLANGE_FIELDS,
  defaults: () => SHEET_FLANGE_DEFAULTS,
  steps: ctx => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    return [{ label: 'Edge', text: problem ?? p?.edge.names[0] ?? FLANGE_PICK, done: !problem }];
  },
  handles: (ctx, v) => {
    const p = sheetEdge(ctx);
    if (!p || flangeEdgeProblem(p)) return [];
    return sheetFlangeHandles(p.body, p.edge, v);
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    if (!p || problem) throw refusal('SHEET_PICK', problem ?? FLANGE_PICK);
    const [length, angle, r, o0, o1, rw, rd] = ['length', 'angle', 'r', 'o0', 'o1', 'rw', 'rd'].map(k => Number(v[k]));
    if (!(length > 0) || !(angle > 0 && angle < 180)) throw refusal('SHEET_VALUE', 'A flange has a length above 0 and bends between 0 and 180°.');
    const rawOverlap = v.cornerOverlap;
    const cornerOverlap = rawOverlap === 'butt' || rawOverlap === 'partial' || rawOverlap === 'full' ? rawOverlap : undefined;
    const cornerGap = Number(v.cornerGap ?? 0.2);
    const overlapRatio = Number(v.overlapRatio ?? 0.5);
    if (cornerOverlap && !(cornerGap > 0)) throw refusal('SHEET_VALUE', 'Give a corner gap above 0 mm.');
    if (cornerOverlap === 'partial' && !(overlapRatio > 0 && overlapRatio < 1)) throw refusal('SHEET_VALUE', 'Give an overlap ratio strictly between 0 and 1.');
    // (Part width: its relief written whole — the kernel defaults none (D119); 0 here is the sheet's T, an estimate.)
    const partWidth = o0 > 0 || o1 > 0, relief = !partWidth ? undefined : v.relief === 'none' ? { kind: 'none' as const } : { kind: v.relief as 'rectangular' | 'obround', width: rw > 0 ? rw : p.T, depth: rd > 0 ? rd : p.T };
    const node: ModelNode = { kind: 'sheet-flange', parent: refOf(p.body), edges: [p.edge.names[0]], length,
      ...(angle !== 90 ? { angle: angle } : {}), ...(r > 0 ? { bendRadius: r } : {}), ...(v.measure !== 'outer' ? { measure: v.measure as 'inner' | 'tangent' } : {}),
      ...(v.position !== 'material-inside' ? { position: v.position as 'material-outside' | 'bend-outside' } : {}), ...(partWidth ? { offsets: [o0, o1] as [number, number] } : {}), ...(relief ? { relief } : {}),
      ...(cornerOverlap ? { cornerOverlap, cornerGap, ...(cornerOverlap === 'partial' ? { overlapRatio } : {}) } : {}),
      ...(v.direction === 'down' ? { flip: true } : {}) };
    return withNode(ctx.doc, node);
  },
};

/**
 * A corner relief (R12.3b, D119): pick the edge of a plate's corner (between its two thickness faces) before flanging its
 * two edges; a square or a round quarter cut off it, its size by default the sheet's R + T — the setback of a square
 * bend, so flanges on both edges, full length, clear each other (a round one needs √2 that).
 */
export const sheetCornerReliefCommand: Command = {
  id: 'sheet-corner-relief', label: 'Corner relief', icon: 'cad-sheet-corner', group: 'modify', keywords: 'sheet metal corner relief notch cut',
  hint: 'Cut a square or round relief off a sheet plate\u2019s corner (pick its corner edge) so the flanges of its two edges clear each other',
  available: ctx => sheetEdge(ctx) ? ok : SHEET_CORNER_NO_EDGE,
  fields: () => SHEET_CORNER_RELIEF_FIELDS,
  defaults: ctx => { const p = sheetEdge(ctx), b = p?.body.sheet; return { shape: 'square', size: b ? +(b.bendRadius + b.thickness).toFixed(6) : 3 }; },
  steps: ctx => { const p = sheetEdge(ctx); return [{ label: 'Corner', text: p ? p.edge.names[0] : 'pick a corner edge of a sheet', done: !!p }]; },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetEdge(ctx);
    const size = Number(v.size);
    if (!p || !Number.isFinite(size) || !(size > 0)) return [];
    const mid = scale(add(p.edge.a, p.edge.b), 0.5);
    const b = p.body.mesh.bounds;
    const center: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const eAxis = unitVec(sub(p.edge.b, p.edge.a));
    const toCenter = sub(center, mid);
    const radial = sub(toCenter, scale(eAxis, dot(toCenter, eAxis)));
    const rLen = len(radial);
    const dir: Vec3 = rLen > 1e-6 ? [radial[0] / rLen, radial[1] / rLen, radial[2] / rLen] : [1, 0, 0];
    return [{
      key: 'size',
      at: cleanZero(add(mid, scale(dir, size))),
      dir: cleanZero(dir),
      min: 0.1,
      step: 0.5,
    }];
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx); if (!p) throw refusal('SHEET_PICK', 'Pick a corner edge of a sheet.');
    const size = Number(v.size); if (!(size > 0)) throw refusal('SHEET_VALUE', 'Give the relief a size above 0.');
    return withNode(ctx.doc, { kind: 'sheet-corner-relief', parent: refOf(p.body), edges: [p.edge.names[0]], shape: v.shape === 'round' ? 'round' : 'square', size });
  },
};

/** Selected connected edges on one sheet body, or null if not an attached edge selection. */
function pathFlangeEdges(ctx: Parameters<Command['available']>[0]) {
  const sel = ctx.selection.edges;
  if (!sel.length) return null;
  const body = ctx.bodies[sel[0].body];
  if (!body?.sheet || sel.some(s => s.body !== sel[0].body)) return null;
  const edges = sel.map(s => body.mesh.edges[s.edge]).filter(Boolean);
  if (edges.length !== sel.length) return null;
  return { body, edges, names: edges.map(e => e.names[0]).filter(Boolean) };
}

/** One selected planar face on a sheet-metal body (plus an optional single sketch path). */
function sheetBeadPick(ctx: Parameters<Command['available']>[0]) {
  const sel = ctx.selection.faces;
  if (sel.length !== 1) return null;
  const body = ctx.bodies[sel[0].body], face = body?.mesh.faces[sel[0].face];
  if (!body?.sheet || !face || face.kind !== 'plane') return null;
  const sketch = oneProfile(ctx);
  return { body, face, faceIndex: sel[0].face, faceName: face.nativePlaneName ?? face.name.split('+')[0], sketch };
}

function defaultBeadPathOnFace(body: BodyResult, faceIndex: number, width: number): [[number, number], [number, number]] {
  const face = body.mesh.faces[faceIndex];
  const n = unitVec(face?.exact?.kind === 'plane' ? face.exact.n : face?.normal ?? [0, 0, 1]);
  const origin: Vec3 = face?.exact?.kind === 'plane' ? face.exact.o : (face?.centroid ?? [0, 0, 0]);
  const seed: Vec3 = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const uAxis = unitVec(sub(seed, scale(n, dot(seed, n))));
  const vAxis = unitVec(cross(n, uAxis));
  const { positions, faceOfVertex } = body.mesh;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < faceOfVertex.length; i++) {
    if (faceOfVertex[i] !== faceIndex) continue;
    const d = sub([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]], origin);
    const u = dot(d, uAxis), v = dot(d, vAxis);
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }
  const midU = (minU + maxU) / 2, midV = (minV + maxV) / 2;
  const span = Math.max(4, Math.min(maxU - minU - width * 1.4, (maxU - minU) * 0.55));
  return [[+(midU - span / 2).toFixed(3), +midV.toFixed(3)], [+(midU + span / 2).toFixed(3), +midV.toFixed(3)]];
}

function unitVec(v: Vec3): Vec3 {
  const l = len(v);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

/**
 * Sheet Metal Path Flange (#1335): sweeps a sheet-metal flange profile along connected lines and tangent arcs —
 * either attached along selected sheet skin edges or standalone from a sketch path.
 */
export const sheetPathFlangeCommand: Command = {
  id: 'sheet-path-flange', label: 'Path flange', icon: 'cad-sheet-path-flange', group: 'modify', keywords: 'sheet metal path flange sweep contour curved rim bead',
  hint: 'Sweep a sheet-metal flange along connected sheet edges (lines and tangent arcs) or a sketch path',
  available: ctx => (pathFlangeEdges(ctx) || oneProfile(ctx)) ? ok : SHEET_PATH_FLANGE_NO_TARGET,
  fields: () => SHEET_PATH_FLANGE_FIELDS,
  defaults: ctx => ({
    height: 18,
    angle: 90,
    position: 'bend-outside',
    measure: 'outer',
    direction: 'up',
    width: 24,
    t: RULES.t,
    r: pathFlangeEdges(ctx) ? 0 : RULES.r,
    k: RULES.k,
    side: 'left',
  }),
  steps: ctx => {
    const ep = pathFlangeEdges(ctx);
    if (ep) return [{ label: 'Edges', text: `${ep.names.length} connected edge${ep.names.length === 1 ? '' : 's'}`, done: true }];
    const sk = oneProfile(ctx);
    return [{ label: 'Path', text: sk ? `Sketch ${sk.index + 1}` : 'pick connected sheet edges or a sketch', done: !!sk }];
  },
  handles: (ctx, v): HandleSpec[] => {
    const height = Number(v.height);
    if (!Number.isFinite(height) || !(height > 0)) return [];
    const sign = v.direction === 'down' ? -1 : 1;
    const ep = pathFlangeEdges(ctx);
    if (ep && ep.edges[0]) {
      const edge = ep.edges[0];
      const mid = scale(add(edge.a, edge.b), 0.5);
      const skin = ep.body.mesh.faces[edge.faces[0]];
      const rawN = skin?.normal ? unitVec(skin.normal) : ([0, 0, 1] as Vec3);
      const dir: Vec3 = cleanZero([rawN[0] * sign, rawN[1] * sign, rawN[2] * sign]);
      return [{
        key: 'height',
        at: cleanZero(add(mid, scale(dir, height))),
        dir,
        min: 0.1,
        step: 1,
      }];
    }
    const sk = oneProfile(ctx);
    if (sk) {
      const dir: Vec3 = [0, 0, sign];
      return [{
        key: 'height',
        at: [0, 0, height * sign],
        dir,
        min: 0.1,
        step: 1,
      }];
    }
    return [];
  },
  build: (ctx, v) => {
    const height = Number(v.height), angle = Number(v.angle), r = Number(v.r);
    if (!(height > 0) || !(angle > 0 && angle < 180)) throw refusal('SHEET_VALUE', 'Give the path flange a positive height and a bend angle between 0 and 180°.');
    const direction = v.direction === 'down' ? 'down' : 'up';
    const ep = pathFlangeEdges(ctx);
    if (ep) {
      if (r < 0) throw refusal('SHEET_VALUE', 'Bend radius cannot be negative.');
      const node: ModelNode = {
        kind: 'sheet-path-flange',
        parent: refOf(ep.body),
        edges: ep.names,
        height,
        ...(angle !== 90 ? { angle } : {}),
        ...(r > 0 ? { bendRadius: r } : {}),
        ...(v.measure && v.measure !== 'outer' ? { measure: v.measure as 'inner' | 'tangent' } : {}),
        ...(v.position && v.position !== 'material-inside' ? { position: v.position as 'material-outside' | 'bend-outside' } : {}),
        ...(direction !== 'up' ? { direction } : {}),
      };
      return withNode(ctx.doc, node);
    }
    const sk = oneProfile(ctx);
    if (!sk) throw refusal('SHEET_PICK', 'Pick connected sheet edges or a finished sketch path.');
    const width = Number(v.width);
    if (!(width > 0)) throw refusal('SHEET_VALUE', 'Give a positive base width for a standalone path flange.');
    const rules = rulesOf({ t: v.t, r: r > 0 ? r : RULES.r, k: v.k });
    const node: ModelNode = {
      kind: 'sheet-path-flange',
      sketch: sk.index,
      width,
      height,
      ...rules,
      side: v.side === 'right' ? 'right' : 'left',
      ...(angle !== 90 ? { angle } : {}),
      ...(direction !== 'up' ? { direction } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Formed Stiffening Bead (#1335): embosses/forms a rib along an open or closed sketch or default path on a planar sheet face
 * with selectable end condition (`rounded`, `lance`, `flat`), draft angle, and fillet radius.
 */
export const sheetBeadCommand: Command = {
  id: 'sheet-bead', label: 'Bead', icon: 'cad-sheet-bead', group: 'modify', keywords: 'sheet metal bead rib stiffener form lance louver emboss',
  hint: 'Form a stiffening bead along a sketch path (or centered across a picked sheet face)',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_BEAD_NO_FACE,
  fields: () => SHEET_BEAD_FIELDS,
  defaults: () => SHEET_BEAD_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const width = Number(v.width), depth = Number(v.depth);
    if (!Number.isFinite(width) || !Number.isFinite(depth)) return [];
    const n = unitVec(p.face.exact?.kind === 'plane' ? p.face.exact.n : p.face.normal);
    const seed: Vec3 = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const uAxis = unitVec(sub(seed, scale(n, dot(seed, n))));
    const vAxis = unitVec(cross(n, uAxis));
    const c: Vec3 = [p.face.centroid[0], p.face.centroid[1], p.face.centroid[2]];
    const sign = v.direction === 'down' ? -1 : 1;
    const depthDir: Vec3 = [n[0] * sign, n[1] * sign, n[2] * sign];
    return [
      {
        key: 'depth',
        at: add(c, scale(depthDir, depth)),
        dir: depthDir,
        min: 0.2,
        step: 0.5,
        flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.2 },
      },
      {
        key: 'width',
        at: add(c, scale(vAxis, width / 2)),
        dir: vAxis,
        scale: 2,
        min: 0.5,
        step: 0.5,
      },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? `${p.faceName}${p.sketch ? ` + Sketch ${p.sketch.index + 1}` : ''}` : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const width = Number(v.width), depth = Number(v.depth), draftAngle = Number(v.draftAngle), filletRadius = Number(v.filletRadius);
    if (!(width > 0) || !(depth > 0) || draftAngle < 0 || draftAngle >= 85 || filletRadius < 0) {
      throw refusal('SHEET_VALUE', 'Give positive bead width and depth, nonnegative fillet radius, and draft angle under 85°.');
    }
    const endCondition = v.endCondition === 'lance' || v.endCondition === 'flat' ? v.endCondition : 'rounded';
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-bead',
      parent: refOf(p.body),
      face: p.faceName,
      ...(p.sketch ? { sketch: p.sketch.index } : { path: defaultBeadPathOnFace(p.body, p.faceIndex, width) }),
      width,
      depth,
      ...(draftAngle > 0 ? { draftAngle } : {}),
      ...(filletRadius > 0 ? { filletRadius } : {}),
      endCondition,
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

function sheetFaceFrame(face: DisplayMesh['faces'][number]) {
  const n = unitVec(face.exact?.kind === 'plane' ? face.exact.n : face.normal);
  const o: Vec3 = face.exact?.kind === 'plane' ? [face.exact.o[0], face.exact.o[1], face.exact.o[2]] : [face.centroid[0], face.centroid[1], face.centroid[2]];
  const seed: Vec3 = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const uAxis = unitVec(sub(seed, scale(n, dot(seed, n))));
  const vAxis = unitVec(cross(n, uAxis));
  const d = sub(face.centroid, o);
  return { origin: o, uAxis, vAxis, normal: n, centerUV: [Math.round(dot(d, uAxis) * 10) / 10, Math.round(dot(d, vAxis) * 10) / 10] as [number, number] };
}

/**
 * Stamped Directional Louver (#2535): forms one or a linear stack of directional ventilation louvers on a planar sheet face.
 */
export const sheetLouverCommand: Command = {
  id: 'sheet-louver', label: 'Louver', icon: 'cad-sheet-louver', group: 'modify', keywords: 'sheet metal louver vent hood stamp form air cooling slot',
  hint: 'Stamp a directional ventilation louver (or stacked array of louvers) on a planar sheet-metal skin face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_SKIN_NO_FACE,
  fields: () => SHEET_LOUVER_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? sheetFaceFrame(p.face).centerUV : [0, 0];
    return {
      length: 24,
      width: 8,
      height: Math.max(4, Math.ceil((T + 2.5) * 2) / 2),
      count: 3,
      spacing: 12,
      angle: 0,
      direction: 'up',
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const length = Number(v.length), width = Number(v.width), height = Number(v.height);
    const u = Number(v.u), vv = Number(v.v);
    if (![length, width, height, u, vv].every(Number.isFinite)) return [];
    const f = sheetFaceFrame(p.face);
    const c = add(f.origin, add(scale(f.uAxis, u), scale(f.vAxis, vv)));
    const sign = v.direction === 'down' ? -1 : 1;
    const hDir: Vec3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
    return [
      { key: 'u', at: c, dir: f.uAxis, pair: { key: 'v', dir: f.vAxis } },
      { key: 'height', at: add(c, scale(hDir, height)), dir: hDir, min: 1, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 1 } },
      { key: 'length', at: add(c, scale(f.uAxis, length / 2)), dir: f.uAxis, scale: 2, min: 4, step: 1 },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const length = Number(v.length), width = Number(v.width), height = Number(v.height);
    const count = Math.round(Number(v.count ?? 1));
    const spacing = Number(v.spacing ?? width + 4);
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(length > 0 && width > 0 && height > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive louver length, width, and height.');
    }
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-louver',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      length,
      width,
      height,
      ...(count > 1 ? { count, spacing } : {}),
      ...(angle !== 0 ? { angle } : {}),
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Stamped Sheet-Metal Bridge Lance (#2760): punches a constant-thickness U-bridge cable-tie / clip loop on a planar sheet face.
 */
/**
 * Stamped Sheet-Metal Extruded Hole / Burring Collar (#2795): draws a flanged cylindrical collar
 * (for M3-M10 tapped screw holes, shaft bushings, or wire pass-throughs) out of a planar sheet face.
 */
export const sheetExtrudedHoleCommand: Command = {
  id: 'sheet-extruded-hole', label: 'Extruded hole', icon: 'cad-sheet-extruded-hole', group: 'modify', keywords: 'sheet metal extruded hole burring collar tapped boss flange sleeve bushing punch form',
  hint: 'Punch and draw a flanged burring collar (or row of collars) out of a planar sheet-metal face for tapping or shaft support',
  available: ctx => sheetBeadPick(ctx) ? ok : no('Pick one planar skin face of a sheet-metal body.'),
  fields: () => SHEET_EXTRUDED_HOLE_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? sheetFaceFrame(p.face).centerUV : [0, 0];
    return {
      innerDiameter: 5,
      height: Math.max(2.5, Math.ceil((T * 2) * 2) / 2),
      wallThickness: Math.max(0.4, Number((T * 0.75).toFixed(2))),
      flare: Number((T * 0.45).toFixed(2)),
      count: 1,
      spacing: 18,
      angle: 0,
      direction: 'up',
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const innerDiameter = Number(v.innerDiameter), height = Number(v.height);
    const u = Number(v.u), vv = Number(v.v);
    if (![innerDiameter, height, u, vv].every(Number.isFinite)) return [];
    const f = sheetFaceFrame(p.face);
    const c = add(f.origin, add(scale(f.uAxis, u), scale(f.vAxis, vv)));
    const sign = v.direction === 'down' ? -1 : 1;
    const hDir: Vec3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
    return [
      { key: 'u', at: c, dir: f.uAxis, pair: { key: 'v', dir: f.vAxis } },
      { key: 'height', at: add(c, scale(hDir, height)), dir: hDir, min: 0.5, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.5 } },
      { key: 'innerDiameter', at: add(add(c, scale(hDir, height)), scale(f.uAxis, innerDiameter / 2)), dir: f.uAxis, scale: 2, min: 1.2, step: 0.5 },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const innerDiameter = Number(v.innerDiameter), height = Number(v.height);
    const wallThickness = v.wallThickness === undefined ? undefined : Number(v.wallThickness);
    const flare = v.flare === undefined ? undefined : Number(v.flare);
    const count = Math.round(Number(v.count ?? 1));
    const spacing = Number(v.spacing ?? innerDiameter + 12);
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(innerDiameter > 0 && height > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive extruded hole inner diameter and collar height.');
    }
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-extruded-hole',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      innerDiameter,
      height,
      ...(wallThickness !== undefined && Number.isFinite(wallThickness) ? { wallThickness } : {}),
      ...(flare !== undefined && Number.isFinite(flare) ? { flare } : {}),
      ...(count > 1 ? { count, spacing } : {}),
      ...(angle !== 0 ? { angle } : {}),
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

export const sheetBridgeLanceCommand: Command = {
  id: 'sheet-bridge-lance', label: 'Bridge lance', icon: 'cad-sheet-bridge-lance', group: 'modify', keywords: 'sheet metal bridge lance cable tie clip strap loop harness anchor form stamp',
  hint: 'Punch a raised U-bridge cable-tie or clip loop (or array of bridges) out of a planar sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_SKIN_NO_FACE,
  fields: () => SHEET_BRIDGE_LANCE_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? sheetFaceFrame(p.face).centerUV : [0, 0];
    return {
      length: 22,
      width: 6,
      height: Math.max(4.5, Math.ceil((T + 3) * 2) / 2),
      legAngle: 60,
      count: 1,
      spacing: 12,
      angle: 0,
      direction: 'up',
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const length = Number(v.length), width = Number(v.width), height = Number(v.height);
    const u = Number(v.u), vv = Number(v.v);
    if (![length, width, height, u, vv].every(Number.isFinite)) return [];
    const f = sheetFaceFrame(p.face);
    const c = add(f.origin, add(scale(f.uAxis, u), scale(f.vAxis, vv)));
    const sign = v.direction === 'down' ? -1 : 1;
    const hDir: Vec3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
    return [
      { key: 'u', at: c, dir: f.uAxis, pair: { key: 'v', dir: f.vAxis } },
      { key: 'height', at: add(c, scale(hDir, height)), dir: hDir, min: 1, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 1 } },
      { key: 'length', at: add(c, scale(f.uAxis, length / 2)), dir: f.uAxis, scale: 2, min: 6, step: 1 },
      { key: 'width', at: add(c, scale(f.vAxis, width / 2)), dir: f.vAxis, scale: 2, min: 1.5, step: 0.5 },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const length = Number(v.length), width = Number(v.width), height = Number(v.height);
    const legAngle = Number(v.legAngle ?? 60);
    const count = Math.round(Number(v.count ?? 1));
    const spacing = Number(v.spacing ?? width + 6);
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(length > 0 && width > 0 && height > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive bridge lance length, width, and height.');
    }
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-bridge-lance',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      length,
      width,
      height,
      ...(legAngle !== 60 ? { legAngle } : {}),
      ...(count > 1 ? { count, spacing } : {}),
      ...(angle !== 0 ? { angle } : {}),
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

const SHEET_KNOCKOUT_NO_FACE = no('Pick one planar skin face of a sheet-metal body.');

const SHEET_CARD_GUIDE_STYLE_OPTIONS = [
  { value: 'lanced', label: 'Lanced bridge rails' },
  { value: 'embossed', label: 'Embossed sealed rails' },
] as const;

const SHEET_CARD_GUIDE_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: SHEET_CARD_GUIDE_STYLE_OPTIONS },
  { key: 'length', label: 'Guide length', kind: 'mm', min: 10, max: 500, step: 2 },
  { key: 'slotWidth', label: 'Card slot width', kind: 'mm', min: 0.8, max: 30, step: 0.2 },
  { key: 'railHeight', label: 'Rail height', kind: 'mm', min: 1, max: 40, step: 0.5 },
  { key: 'railWidth', label: 'Rail width', kind: 'mm', min: 1, max: 20, step: 0.5 },
  { key: 'leadIn', label: 'Entry ramp', kind: 'mm', min: 0, max: 30, step: 0.5 },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'u', label: 'Centre U', kind: 'mm', step: 1 },
  { key: 'v', label: 'Centre V', kind: 'mm', step: 1 },
];

const SHEET_HALF_SHEAR_SHAPE_OPTIONS = [
  { value: 'round', label: 'Round dowel' },
  { value: 'obround', label: 'Obround locator' },
] as const;

const SHEET_HALF_SHEAR_RECESS_OPTIONS = [
  { value: 'yes', label: 'Stamped half-shear (with opposite recess)' },
  { value: 'no', label: 'Solid projection boss (no recess)' },
] as const;

const SHEET_HALF_SHEAR_DIRECTION_OPTIONS = [
  { value: 'up', label: 'Outward (+face normal)' },
  { value: 'down', label: 'Opposite side (−face normal)' },
] as const;

const SHEET_HALF_SHEAR_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Shape', kind: 'choice', options: SHEET_HALF_SHEAR_SHAPE_OPTIONS },
  { key: 'diameter', label: 'Dowel Ø / width', kind: 'mm', min: 1.5, max: 60, step: 0.5 },
  { key: 'slotLength', label: 'Obround length', kind: 'mm', min: 3, max: 120, step: 1, when: v => v.shape === 'obround' },
  { key: 'depth', label: 'Shear depth', kind: 'mm', min: 0.2, max: 10, step: 0.1 },
  { key: 'chamfer', label: 'Tip chamfer', kind: 'mm', min: 0, max: 5, step: 0.1, when: v => v.shape !== 'obround' },
  { key: 'recess', label: 'Opposite recess', kind: 'choice', options: SHEET_HALF_SHEAR_RECESS_OPTIONS },
  { key: 'direction', label: 'Direction', kind: 'choice', options: SHEET_HALF_SHEAR_DIRECTION_OPTIONS },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15, when: v => v.shape === 'obround' },
  { key: 'u', label: 'Centre U', kind: 'mm', step: 1 },
  { key: 'v', label: 'Centre V', kind: 'mm', step: 1 },
];

const SHEET_LANCE_TAB_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Tab length', kind: 'mm', min: 4, max: 120, step: 1 },
  { key: 'width', label: 'Tab width', kind: 'mm', min: 2.5, max: 80, step: 1 },
  { key: 'bendAngle', label: 'Bend angle', kind: 'deg', min: 20, max: 90, step: 5 },
  { key: 'holeDiameter', label: 'Hole Ø (0: solid)', kind: 'mm', min: 0, max: 40, step: 0.5 },
  { key: 'direction', label: 'Direction', kind: 'choice', options: SHEET_HALF_SHEAR_DIRECTION_OPTIONS },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'u', label: 'Centre U', kind: 'mm', step: 1 },
  { key: 'v', label: 'Centre V', kind: 'mm', step: 1 },
];
const SHEET_FLAT_CUT_SHAPE_OPTIONS = [
  { value: 'circle', label: 'Round hole' },
  { value: 'rectangle', label: 'Rectangle cutout' },
  { value: 'slot', label: 'Stadium slot' },
] as const;
const SHEET_FLAT_CUT_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Cut shape', kind: 'choice', options: SHEET_FLAT_CUT_SHAPE_OPTIONS },
  { key: 'diameter', label: 'Diameter', kind: 'mm', min: 2, max: 200, step: 1, when: v => v.shape === 'circle' || !v.shape },
  { key: 'length', label: 'Slot length', kind: 'mm', min: 4, max: 240, step: 1, when: v => v.shape === 'slot' },
  { key: 'width', label: 'Width', kind: 'mm', min: 2, max: 200, step: 1, when: v => v.shape === 'rectangle' || v.shape === 'slot' },
  { key: 'height', label: 'Height', kind: 'mm', min: 2, max: 200, step: 1, when: v => v.shape === 'rectangle' },
  { key: 'angleDeg', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15, when: v => v.shape === 'rectangle' || v.shape === 'slot' },
  { key: 'u', label: 'Flat X', kind: 'mm', step: 0.5 },
  { key: 'v', label: 'Flat Y', kind: 'mm', step: 0.5 },
];
const SHEET_FLAT_CUT_NO_SHEET = no('Select a sheet-metal body or face to cut across its flat pattern and refold.');

const SHEET_KNOCKOUT_FIELDS: readonly Field[] = [
  { key: 'diameter', label: 'Diameter', kind: 'mm', min: 6, step: 1 },
  { key: 'outerDiameter', label: 'Outer Ø (0: single)', kind: 'mm', min: 0, step: 1 },
  { key: 'kerfWidth', label: 'Kerf width', kind: 'mm', min: 0.3, step: 0.1 },
  { key: 'tabCount', label: 'Micro-tabs', kind: 'count', min: 2, max: 4 },
  { key: 'tabWidth', label: 'Tab width', kind: 'mm', min: 0.6, step: 0.2 },
  { key: 'angle', label: 'Tab angle', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'depth', label: 'Depth (0: through)', kind: 'mm', min: 0, step: 0.2 },
  { key: 'u', label: 'Centre U', kind: 'mm' },
  { key: 'v', label: 'Centre V', kind: 'mm' },
];

/**
 * Sheet-Metal Conduit Knock-out (#2790): cuts circular arc kerf slots leaving 2–4 retaining micro-tabs
 * and optional staggered dual-size concentric outer knockout ring.
 */
export const sheetKnockoutCommand: Command = {
  id: 'sheet-knockout', label: 'Knock-out', icon: 'cad-sheet-knockout', group: 'modify',
  keywords: 'sheet metal knockout conduit electrical enclosure punch micro tab concentric pg metric disc',
  hint: 'Cut a circular conduit knock-out with retaining micro-tabs (and optional dual concentric outer ring) on a sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_KNOCKOUT_NO_FACE,
  fields: () => SHEET_KNOCKOUT_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const uv = p ? projectWorldToFaceUV(ctx.pick ?? p.face.centroid, p.face.normal).map(v => Math.round(v * 2) / 2) : [0, 0];
    return {
      diameter: 20,
      outerDiameter: 0,
      kerfWidth: 0.8,
      tabCount: 2,
      tabWidth: 2.5,
      angle: 0,
      depth: 0,
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const diameter = Number(v.diameter), outerDiameter = Number(v.outerDiameter ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (![diameter, outerDiameter, u, vv].every(Number.isFinite)) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(p.face.normal);
    const planeDist = dot(p.face.centroid, nAxis);
    const c: Vec3 = [
      u * uAxis[0] + vv * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + vv * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + vv * vAxis[2] + planeDist * nAxis[2],
    ];
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: uAxis, pair: { key: 'v', dir: vAxis } },
      { key: 'diameter', at: add(c, scale(uAxis, diameter / 2)), dir: uAxis, scale: 2, min: 6, step: 1 },
    ];
    if (outerDiameter > 0) {
      out.push({ key: 'outerDiameter', at: add(c, scale(vAxis, outerDiameter / 2)), dir: vAxis, scale: 2, min: 10, step: 1 });
    }
    return out;
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const diameter = Number(v.diameter);
    const outerDiameter = Number(v.outerDiameter ?? 0);
    const kerfWidth = Number(v.kerfWidth ?? 0.8);
    const tabCount = Math.round(Number(v.tabCount ?? 2));
    const tabWidth = Number(v.tabWidth ?? 2.5);
    const angle = Number(v.angle ?? 0);
    const depth = Number(v.depth ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(diameter > 0 && kerfWidth > 0 && tabWidth > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive knock-out diameter, kerf width, and tab width.');
    }
    const node: ModelNode = {
      kind: 'sheet-knockout',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      diameter,
      ...(outerDiameter > 0 ? { outerDiameter } : {}),
      kerfWidth,
      tabCount,
      tabWidth,
      ...(angle !== 0 ? { angle } : {}),
      ...(depth > 0 ? { depth } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Sheet-Metal Card Guide (#2824): twin parallel raised PCB / slide-panel guide rails (lanced or embossed).
 */
export const sheetCardGuideCommand: Command = {
  id: 'sheet-card-guide', label: 'Card Guide', icon: 'cad-sheet-card-guide', group: 'modify',
  keywords: 'sheet metal card guide pcb rail slide channel lanced embossed chassis forming tool',
  hint: 'Form twin parallel raised PCB / slide-panel card guide rails (lanced bridge or sealed embossed) on a sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_KNOCKOUT_NO_FACE,
  fields: () => SHEET_CARD_GUIDE_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const uv = p ? projectWorldToFaceUV(ctx.pick ?? p.face.centroid, p.face.normal).map(v => Math.round(v * 2) / 2) : [0, 0];
    return {
      style: 'lanced',
      length: 36,
      slotWidth: 2.2,
      railHeight: 5,
      railWidth: 3.5,
      leadIn: 4,
      angle: 0,
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const length = Number(v.length), slotWidth = Number(v.slotWidth), railHeight = Number(v.railHeight);
    const u = Number(v.u), vv = Number(v.v), ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![length, slotWidth, railHeight, u, vv, ang].every(Number.isFinite)) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(p.face.normal);
    const planeDist = dot(p.face.centroid, nAxis);
    const c: Vec3 = [
      u * uAxis[0] + vv * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + vv * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + vv * vAxis[2] + planeDist * nAxis[2],
    ];
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cs + vAxis[0] * sn,
      uAxis[1] * cs + vAxis[1] * sn,
      uAxis[2] * cs + vAxis[2] * sn,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sn + vAxis[0] * cs,
      -uAxis[1] * sn + vAxis[1] * cs,
      -uAxis[2] * sn + vAxis[2] * cs,
    ];
    const railMidY = slotWidth / 2 + Number(v.railWidth ?? 3.5) / 2;
    return [
      { key: 'u', at: c, dir: uAxis, pair: { key: 'v', dir: vAxis } },
      { key: 'length', at: add(c, scale(rotU, length / 2)), dir: rotU, scale: 2, min: 10, step: 2 },
      { key: 'slotWidth', at: add(c, scale(rotV, slotWidth / 2)), dir: rotV, scale: 2, min: 0.8, step: 0.2 },
      { key: 'railHeight', at: add(add(c, scale(rotV, railMidY)), scale(nAxis, railHeight)), dir: nAxis, min: 1, step: 0.5 },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const style = v.style === 'embossed' ? 'embossed' : 'lanced';
    const length = Number(v.length);
    const slotWidth = Number(v.slotWidth);
    const railHeight = Number(v.railHeight);
    const railWidth = Number(v.railWidth ?? 3.5);
    const leadIn = Number(v.leadIn ?? 4);
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(length > 0 && slotWidth > 0 && railHeight > 0 && railWidth > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive card guide length, slot width, rail height, and rail width.');
    }
    const node: ModelNode = {
      kind: 'sheet-card-guide',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      style,
      length,
      slotWidth,
      railHeight,
      railWidth,
      leadIn,
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Sheet-Metal Half-Shear (#2853): stamped round or obround registration dowel with matching opposite-face recess.
 */
export const sheetHalfShearCommand: Command = {
  id: 'sheet-half-shear', label: 'Half-Shear', icon: 'cad-sheet-half-shear', group: 'modify',
  keywords: 'sheet metal half shear locator pin registration dowel dimple projection stamp emboss obround',
  hint: 'Stamp a precision round or obround half-shear locating dowel with matching opposite-face recess on a sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_KNOCKOUT_NO_FACE,
  fields: () => SHEET_HALF_SHEAR_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const t = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? projectWorldToFaceUV(ctx.pick ?? p.face.centroid, p.face.normal).map(v => Math.round(v * 2) / 2) : [0, 0];
    const defaultDepth = Math.max(0.3, Math.round(t * 0.55 * 10) / 10);
    return {
      shape: 'round',
      diameter: 6,
      slotLength: 14,
      depth: defaultDepth,
      chamfer: 0.2,
      recess: 'yes',
      direction: 'up',
      angle: 0,
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const diameter = Number(v.diameter), depth = Number(v.depth);
    const slotLength = Number(v.slotLength ?? diameter * 2);
    const u = Number(v.u), vv = Number(v.v), ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![diameter, depth, slotLength, u, vv, ang].every(Number.isFinite)) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(p.face.normal);
    const planeDist = dot(p.face.centroid, nAxis);
    const c: Vec3 = [
      u * uAxis[0] + vv * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + vv * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + vv * vAxis[2] + planeDist * nAxis[2],
    ];
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cs + vAxis[0] * sn,
      uAxis[1] * cs + vAxis[1] * sn,
      uAxis[2] * cs + vAxis[2] * sn,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sn + vAxis[0] * cs,
      -uAxis[1] * sn + vAxis[1] * cs,
      -uAxis[2] * sn + vAxis[2] * cs,
    ];
    const t = p.body.sheet?.thickness ?? 1.5;
    const up = v.direction !== 'down';
    const dDir: Vec3 = up ? nAxis : [-nAxis[0], -nAxis[1], -nAxis[2]];
    const tipZ = up ? depth : -(t + depth);
    const tipAt = add(c, scale(nAxis, tipZ));
    const maxDepth = v.recess === 'no' ? 10 : Math.max(0.3, Math.floor(t * 0.85 * 20) / 20);
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: uAxis, pair: { key: 'v', dir: vAxis } },
      { key: 'depth', at: tipAt, dir: dDir, min: 0.2, max: maxDepth, step: 0.1, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.2 } },
      { key: 'diameter', at: add(tipAt, scale(rotV, diameter / 2)), dir: rotV, scale: 2, min: 1.5, step: 0.5 },
    ];
    if (v.shape === 'obround') {
      out.push({ key: 'slotLength', at: add(tipAt, scale(rotU, slotLength / 2)), dir: rotU, scale: 2, min: diameter + 1, step: 1 });
    } else {
      const ch = Number(v.chamfer ?? 0);
      out.push({ key: 'chamfer', at: add(tipAt, scale(rotU, Math.max(0.4, diameter / 2 - ch))), dir: [-rotU[0], -rotU[1], -rotU[2]], min: 0, max: Math.max(0.5, diameter * 0.2), step: 0.1 });
    }
    return out;
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const shape = v.shape === 'obround' ? 'obround' : 'round';
    const diameter = Number(v.diameter);
    const slotLength = Number(v.slotLength ?? diameter * 2);
    const depth = Number(v.depth);
    const chamfer = Number(v.chamfer ?? 0);
    const recess = v.recess !== 'no';
    const direction = v.direction === 'down' ? 'down' : 'up';
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(diameter >= 1.5 && depth >= 0.2)) {
      throw refusal('SHEET_VALUE', 'Give valid half-shear diameter (≥ 1.5 mm) and depth (≥ 0.2 mm).');
    }
    const node: ModelNode = {
      kind: 'sheet-half-shear',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      shape,
      diameter,
      ...(shape === 'obround' ? { slotLength } : {}),
      depth,
      ...(shape === 'round' && chamfer > 0 ? { chamfer } : {}),
      recess,
      direction,
      ...(shape === 'obround' && angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Sheet-Metal Lance Tab (#2940): 3-sided sheared U-cut opening with a single-hinged bent retaining / grounding tab.
 */
export const sheetLanceTabCommand: Command = {
  id: 'sheet-lance-tab', label: 'Lance Tab', icon: 'cad-sheet-lance-tab', group: 'modify',
  keywords: 'sheet metal lance tab punch shear bent tab retaining clip wire tie ground lug ear cutout',
  hint: 'Punch a 3-sided lanced U-cut and bend a single-hinged retaining, wire-clip, or grounding tab on a sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_KNOCKOUT_NO_FACE,
  fields: () => SHEET_LANCE_TAB_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const uv = p ? projectWorldToFaceUV(ctx.pick ?? p.face.centroid, p.face.normal).map(v => Math.round(v * 2) / 2) : [0, 0];
    return {
      length: 14,
      width: 10,
      bendAngle: 90,
      holeDiameter: 4,
      direction: 'up',
      angle: 0,
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const length = Number(v.length), width = Number(v.width);
    const bendAngle = Number(v.bendAngle ?? 90);
    const holeDiameter = Number(v.holeDiameter ?? 0);
    const u = Number(v.u), vv = Number(v.v), ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![length, width, bendAngle, holeDiameter, u, vv, ang].every(Number.isFinite)) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(p.face.normal);
    const planeDist = dot(p.face.centroid, nAxis);
    const c: Vec3 = [
      u * uAxis[0] + vv * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + vv * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + vv * vAxis[2] + planeDist * nAxis[2],
    ];
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cs + vAxis[0] * sn,
      uAxis[1] * cs + vAxis[1] * sn,
      uAxis[2] * cs + vAxis[2] * sn,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sn + vAxis[0] * cs,
      -uAxis[1] * sn + vAxis[1] * cs,
      -uAxis[2] * sn + vAxis[2] * cs,
    ];
    const t = p.body.sheet?.thickness ?? 1.5;
    const up = v.direction !== 'down';
    const theta = (Math.min(90, Math.max(20, bendAngle)) * Math.PI) / 180;
    const signZ = up ? 1 : -1;
    const baseZ = up ? 0 : -t;
    const hingeAt = add(add(c, scale(rotU, -length / 2)), scale(nAxis, baseZ));
    const bladeDir: Vec3 = [
      rotU[0] * Math.cos(theta) + nAxis[0] * signZ * Math.sin(theta),
      rotU[1] * Math.cos(theta) + nAxis[1] * signZ * Math.sin(theta),
      rotU[2] * Math.cos(theta) + nAxis[2] * signZ * Math.sin(theta),
    ];
    const tipAt = add(hingeAt, scale(bladeDir, length));
    const midAt = add(hingeAt, scale(bladeDir, length * 0.55));
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: uAxis, pair: { key: 'v', dir: vAxis } },
      { key: 'length', at: tipAt, dir: bladeDir, min: 4, max: 120, step: 1 },
      { key: 'width', at: add(midAt, scale(rotV, width / 2)), dir: rotV, scale: 2, min: 2.5, max: 80, step: 1 },
    ];
    if (holeDiameter > 0) {
      out.push({ key: 'holeDiameter', at: add(midAt, scale(rotV, -holeDiameter / 2)), dir: [-rotV[0], -rotV[1], -rotV[2]], scale: 2, min: 0, max: Math.max(2, Math.min(length, width) - 2), step: 0.5 });
    }
    return out;
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const length = Number(v.length);
    const width = Number(v.width);
    const bendAngle = Number(v.bendAngle ?? 90);
    const holeDiameter = Number(v.holeDiameter ?? 0);
    const direction = v.direction === 'down' ? 'down' : 'up';
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(length >= 4 && width >= 2.5 && bendAngle >= 20 && bendAngle <= 90)) {
      throw refusal('SHEET_VALUE', 'Give valid lance tab length (≥ 4 mm), width (≥ 2.5 mm), and bend angle (20°–90°).');
    }
    const node: ModelNode = {
      kind: 'sheet-lance-tab',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      length,
      width,
      bendAngle,
      ...(holeDiameter > 0 ? { holeDiameter } : {}),
      direction,
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetFlatCutPick(ctx: Parameters<Command['available']>[0]): { body: BodyResult; faceName?: string } | null {
  if (ctx.selection.faces.length === 1) {
    const sel = ctx.selection.faces[0];
    const body = ctx.bodies[sel.body];
    if (body?.sheet) {
      const face = body.mesh.faces[sel.face];
      return { body, faceName: face?.nativePlaneName ?? face?.name.split('+')[0] };
    }
  }
  if (ctx.selection.bodies.length === 1) {
    const body = ctx.bodies[ctx.selection.bodies[0]];
    if (body?.sheet) return { body };
  }
  const sheetBodies = ctx.bodies.filter(b => Boolean(b.sheet));
  if (sheetBodies.length === 1) return { body: sheetBodies[0] };
  return null;
}

function flatCutRefFrame(body: BodyResult): { origin: Vec3; e1: Vec3; e2: Vec3; n: Vec3 } {
  const want = body.flat?.fixedFace?.split('#')[0];
  let best = body.mesh.faces.find(f => f.kind === 'plane' && want && (f.nativePlaneName === want || f.name.split('+')[0].split('#')[0] === want));
  if (!best) best = body.mesh.faces.find(f => f.kind === 'plane');
  const n = unitVec(best?.exact?.kind === 'plane' ? best.exact.n : best?.normal ?? [0, 0, 1]);
  let e1 = sub([1, 0, 0], scale(n, n[0]));
  if (len(e1) < 0.5) e1 = sub([0, 1, 0], scale(n, n[1]));
  e1 = unitVec(e1);
  const e2 = unitVec(cross(n, e1));
  const box = body.mesh.bounds;
  const faceO = best?.exact?.kind === 'plane' ? best.exact.o : (best?.centroid ?? [box.min[0], box.min[1], box.max[2]]);
  const planeD = dot(faceO, n);
  const basePt: Vec3 = [box.min[0], box.min[1], box.min[2]];
  const shiftN = planeD - dot(basePt, n);
  const origin = add(basePt, scale(n, shiftN));
  return { origin, e1, e2, n };
}

/**
 * Simultaneous Sheet-Metal Flat Cut (#2988 / #2213): unfolds the sheet body into flat-pattern coordinates,
 * punches a round, rectangular, or stadium slot opening (including right across bend zones), and refolds to 3D.
 */
export const sheetFlatCutCommand: Command = {
  id: 'sheet-flat-cut', label: 'Flat Cut', icon: 'cad-sheet-flat-cut', group: 'modify',
  keywords: 'sheet metal flat cut unfold refold across bend slot hole cutout simultaneous pattern',
  hint: 'Unfold a bent sheet-metal body, cut a circle, rectangle, or slot across flat faces or bend lines, and refold cleanly into 3D',
  available: ctx => sheetFlatCutPick(ctx) ? ok : SHEET_FLAT_CUT_NO_SHEET,
  fields: () => SHEET_FLAT_CUT_FIELDS,
  defaults: ctx => {
    const p = sheetFlatCutPick(ctx);
    const flat = p?.body.flat;
    let u = 25;
    let vv = 20;
    if (flat && flat.bends.length > 0) {
      const b = flat.bends[0];
      u = Math.round(((b.centre[0][0] + b.centre[1][0]) / 2) * 2) / 2;
      vv = Math.round(((b.centre[0][1] + b.centre[1][1]) / 2) * 2) / 2;
    } else if (flat) {
      u = Math.round(((flat.box.min[0] + flat.box.max[0]) / 2) * 2) / 2;
      vv = Math.round(((flat.box.min[1] + flat.box.max[1]) / 2) * 2) / 2;
    } else if (p) {
      const box = p.body.mesh.bounds;
      u = Math.round(((box.max[0] - box.min[0]) / 2) * 2) / 2;
      vv = Math.round(((box.max[1] - box.min[1]) / 2) * 2) / 2;
    }
    return {
      shape: 'circle',
      diameter: 12,
      length: 18,
      width: 10,
      height: 10,
      angleDeg: 0,
      u,
      v: vv,
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetFlatCutPick(ctx);
    if (!p) return [];
    const u = Number(v.u), vv = Number(v.v);
    const shape = v.shape === 'rectangle' || v.shape === 'slot' ? v.shape : 'circle';
    const diameter = Number(v.diameter ?? 12);
    const length = Number(v.length ?? 18);
    const width = Number(v.width ?? 10);
    const height = Number(v.height ?? 10);
    const ang = (Number(v.angleDeg ?? 0) * Math.PI) / 180;
    if (![u, vv, diameter, length, width, height, ang].every(Number.isFinite)) return [];
    const { origin, e1, e2 } = flatCutRefFrame(p.body);
    const flatMin = p.body.flat?.box.min ?? [0, 0];
    const c = add(add(origin, scale(e1, u - flatMin[0])), scale(e2, vv - flatMin[1]));
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rotU: Vec3 = [
      e1[0] * cs + e2[0] * sn,
      e1[1] * cs + e2[1] * sn,
      e1[2] * cs + e2[2] * sn,
    ];
    const rotV: Vec3 = [
      -e1[0] * sn + e2[0] * cs,
      -e1[1] * sn + e2[1] * cs,
      -e1[2] * sn + e2[2] * cs,
    ];
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: e1, pair: { key: 'v', dir: e2 } },
    ];
    if (shape === 'circle') {
      out.push({ key: 'diameter', at: add(c, scale(e1, diameter / 2)), dir: e1, scale: 2, min: 2, max: 200, step: 1 });
    } else if (shape === 'rectangle') {
      out.push(
        { key: 'width', at: add(c, scale(rotU, width / 2)), dir: rotU, scale: 2, min: 2, max: 200, step: 1 },
        { key: 'height', at: add(c, scale(rotV, height / 2)), dir: rotV, scale: 2, min: 2, max: 200, step: 1 },
      );
    } else {
      out.push(
        { key: 'length', at: add(c, scale(rotU, length / 2)), dir: rotU, scale: 2, min: 4, max: 240, step: 1 },
        { key: 'width', at: add(c, scale(rotV, width / 2)), dir: rotV, scale: 2, min: 2, max: 200, step: 1 },
      );
    }
    return out;
  },
  steps: ctx => {
    const p = sheetFlatCutPick(ctx);
    return [{ label: 'Sheet', text: p ? `${p.body.key}${p.body.flat?.bends.length ? ` (${p.body.flat.bends.length} bend${p.body.flat.bends.length > 1 ? 's' : ''})` : ''}` : 'pick a sheet-metal body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetFlatCutPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Select a sheet-metal body to apply a Flat Cut.');
    const shape = v.shape === 'rectangle' || v.shape === 'slot' ? v.shape : 'circle';
    const u = Number(v.u), vv = Number(v.v);
    const angleDeg = Number(v.angleDeg ?? 0);
    if (!Number.isFinite(u) || !Number.isFinite(vv)) {
      throw refusal('SHEET_VALUE', 'Give finite flat-pattern X/Y coordinates.');
    }
    if (shape === 'circle') {
      const diameter = Number(v.diameter);
      if (!(diameter >= 2)) throw refusal('SHEET_VALUE', 'Flat cut diameter must be at least 2 mm.');
      return withNode(ctx.doc, {
        kind: 'sheet-flat-cut',
        parent: refOf(p.body),
        shape: 'circle',
        center: [u, vv],
        diameter,
      });
    }
    if (shape === 'rectangle') {
      const width = Number(v.width), height = Number(v.height);
      if (!(width >= 2 && height >= 2)) throw refusal('SHEET_VALUE', 'Flat cut rectangle width and height must be at least 2 mm.');
      return withNode(ctx.doc, {
        kind: 'sheet-flat-cut',
        parent: refOf(p.body),
        shape: 'rectangle',
        center: [u, vv],
        width,
        height,
        ...(angleDeg !== 0 ? { angleDeg } : {}),
      });
    }
    const length = Number(v.length), width = Number(v.width);
    if (!(length >= 4 && width >= 2 && length >= width)) {
      throw refusal('SHEET_VALUE', 'Flat cut slot requires length ≥ width ≥ 2 mm and length ≥ 4 mm.');
    }
    return withNode(ctx.doc, {
      kind: 'sheet-flat-cut',
      parent: refOf(p.body),
      shape: 'slot',
      center: [u, vv],
      length,
      width,
      ...(angleDeg !== 0 ? { angleDeg } : {}),
    });
  },
};

/**
 * Stamped Sheet-Metal Dimple / Emboss / Standoff (#2594): presses a round, rectangular, or hex constant-thickness emboss with optional central pilot hole.
 */
export const sheetDimpleCommand: Command = {
  id: 'sheet-dimple', label: 'Dimple', icon: 'cad-sheet-dimple', group: 'modify', keywords: 'sheet metal dimple emboss standoff boss stamp form punch pilot hole',
  hint: 'Stamp a constant-thickness round, rectangular, or hex dimple / emboss (with optional central pilot hole) on a planar sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_SKIN_NO_FACE,
  fields: () => SHEET_DIMPLE_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? sheetFaceFrame(p.face).centerUV : [0, 0];
    return {
      shape: 'round',
      size: 16,
      length: 22,
      depth: Math.max(3, Math.ceil((T + 1.5) * 2) / 2),
      draftAngle: 15,
      holeDiameter: 0,
      angle: 0,
      direction: 'up',
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const size = Number(v.size), depth = Number(v.depth);
    const u = Number(v.u), vv = Number(v.v);
    if (![size, depth, u, vv].every(Number.isFinite)) return [];
    const f = sheetFaceFrame(p.face);
    const c = add(f.origin, add(scale(f.uAxis, u), scale(f.vAxis, vv)));
    const sign = v.direction === 'down' ? -1 : 1;
    const hDir: Vec3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: f.uAxis, pair: { key: 'v', dir: f.vAxis } },
      { key: 'depth', at: add(c, scale(hDir, depth)), dir: hDir, min: 0.5, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.5 } },
      { key: 'size', at: add(c, scale(f.uAxis, size / 2)), dir: f.uAxis, scale: 2, min: 4, step: 1 },
    ];
    if (v.shape === 'rectangle') {
      const length = Number(v.length ?? size);
      if (Number.isFinite(length)) {
        out.push({ key: 'length', at: add(c, scale(f.vAxis, length / 2)), dir: f.vAxis, scale: 2, min: 4, step: 1 });
      }
    }
    return out;
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const shape = v.shape === 'rectangle' || v.shape === 'hex' ? v.shape : 'round';
    const size = Number(v.size);
    const length = shape === 'rectangle' ? Number(v.length ?? size) : undefined;
    const depth = Number(v.depth);
    const draftAngle = Number(v.draftAngle ?? 15);
    const holeDiameter = Number(v.holeDiameter ?? 0);
    const angle = shape !== 'round' ? Number(v.angle ?? 0) : 0;
    const u = Number(v.u), vv = Number(v.v);
    if (!(size > 0 && depth > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive dimple size and depth.');
    }
    if (shape === 'rectangle' && !(length && length > 0)) {
      throw refusal('SHEET_VALUE', 'Give a positive rectangular dimple length.');
    }
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-dimple',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      shape,
      size,
      ...(length !== undefined ? { length } : {}),
      depth,
      ...(draftAngle !== 0 ? { draftAngle } : {}),
      ...(holeDiameter > 0 ? { holeDiameter } : {}),
      ...(angle !== 0 ? { angle } : {}),
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

export const sheetPerforateCommand: Command = {
  id: 'sheet-perforate', label: 'Perforate', icon: 'cad-sheet-perforate', group: 'modify', keywords: 'sheet metal perforate pattern hole hex round square slot vent grille',
  hint: 'Perforate a planar sheet face with a hex, round, square, or slotted pattern strictly inside an optional closed sketch boundary',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_PERFORATE_NO_FACE,
  fields: () => SHEET_PERFORATE_FIELDS,
  defaults: () => SHEET_PERFORATE_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const holeSize = Number(v.holeSize), pitch = Number(v.pitch);
    if (!Number.isFinite(holeSize) || !Number.isFinite(pitch)) return [];
    const n = unitVec(p.face.exact?.kind === 'plane' ? p.face.exact.n : p.face.normal);
    const seed: Vec3 = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const uAxis = unitVec(sub(seed, scale(n, dot(seed, n))));
    const vAxis = unitVec(cross(n, uAxis));
    const c: Vec3 = [p.face.centroid[0], p.face.centroid[1], p.face.centroid[2]];
    return [
      {
        key: 'holeSize',
        at: add(c, scale(uAxis, holeSize / 2)),
        dir: uAxis,
        scale: 2,
        min: 0.2,
        step: 0.5,
      },
      {
        key: 'pitch',
        at: add(c, scale(vAxis, pitch)),
        dir: vAxis,
        min: 0.3,
        step: 0.5,
      },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? `${p.faceName}${p.sketch ? ` + Sketch ${p.sketch.index + 1}` : ''}` : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const pattern = v.pattern === 'round' || v.pattern === 'square' || v.pattern === 'slotted' ? v.pattern : 'hex';
    const holeSize = Number(v.holeSize), slotLength = Number(v.slotLength), pitch = Number(v.pitch), pitchY = Number(v.pitchY ?? 0), margin = Number(v.margin), bendMargin = Number(v.bendMargin), angle = Number(v.angle);
    if (!(holeSize > 0) || !(pitch > 0) || !(pitchY >= 0) || margin < 0 || bendMargin < 0 || !Number.isFinite(angle)) {
      throw refusal('SHEET_VALUE', 'Give positive hole size and pitch, and non-negative row pitch and clearances.');
    }
    if (pattern === 'slotted' && !(slotLength > holeSize)) {
      throw refusal('SHEET_VALUE', 'Slot length must exceed hole size.');
    }
    const node: ModelNode = {
      kind: 'sheet-perforate',
      parent: refOf(p.body),
      face: p.faceName,
      ...(p.sketch ? { boundarySketch: p.sketch.index } : {}),
      pattern,
      holeSize,
      ...(pattern === 'slotted' ? { slotLength } : {}),
      pitch,
      ...(pitchY > 0 ? { pitchY } : {}),
      margin,
      bendMargin,
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetHemHandles(body: BodyResult, edge: DisplayEdge, v: Values): HandleSpec[] {
  const frame = sheetFlangeFrame(body, edge);
  if (!frame || !body.sheet) return [];
  const T = body.sheet.thickness;
  const hemType = String(v.hemType ?? 'open');
  const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
  if (!Number.isFinite(o0) || !Number.isFinite(o1)) return [];
  const flip = v.direction === 'down';
  const n = flip ? cleanZero(scale(frame.n, -1)) : frame.n;
  const mid = scale(add(frame.a, frame.b), 0.5);
  const baseMid = flip ? add(mid, scale(frame.n, -T)) : mid;
  const hingeMid = cleanZero(o0 === o1 ? baseMid : add(baseMid, scale(frame.u, (o0 - o1) / 2)));
  const out: HandleSpec[] = [];
  if (hemType === 'open' || hemType === 'closed') {
    const length = Number(v.length ?? 8);
    const gap = hemType === 'open' ? Number(v.gap ?? 2) : Math.max(0.1, 0.1 * T);
    if (!Number.isFinite(length) || !Number.isFinite(gap)) return [];
    const R = gap / 2;
    const retDir = cleanZero(scale(frame.m, -1));
    const tipAt = cleanZero(add(hingeMid, add(scale(frame.m, -length), scale(n, 2 * R + T / 2))));
    if (finite3(tipAt) && finite3(retDir)) out.push({ key: 'length', at: tipAt, dir: retDir, min: 0.5, step: 0.5 });
    if (hemType === 'open') {
      const gapAt = cleanZero(add(hingeMid, add(scale(frame.m, -length / 2), scale(n, 2 * R + T))));
      if (finite3(gapAt) && finite3(n)) out.push({ key: 'gap', at: gapAt, dir: n, min: 0.2, step: 0.5 });
    }
  } else {
    const radius = Number(v.radius ?? (hemType === 'rolled' ? 2.5 : 2));
    const angle = Number(v.angle ?? (hemType === 'rolled' ? 250 : 220));
    if (!Number.isFinite(radius) || !Number.isFinite(angle)) return [];
    const radAt = cleanZero(add(hingeMid, add(scale(frame.m, radius + T), scale(n, radius))));
    if (finite3(radAt) && finite3(frame.m)) out.push({ key: 'radius', at: radAt, dir: frame.m, min: 0.5, step: 0.5 });
    if (hemType === 'teardrop') {
      const length = Number(v.length ?? 2);
      const th = angle * Math.PI / 180;
      const cos = Math.cos(th), sin = Math.sin(th);
      const legDir = cleanZero(add(scale(frame.m, cos), scale(n, sin)));
      const xTip = (radius + T / 2) * sin + length * cos;
      const yTip = radius - (radius + T / 2) * cos + length * sin;
      const tipAt = cleanZero(add(hingeMid, add(scale(frame.m, xTip), scale(n, yTip))));
      if (Number.isFinite(length) && finite3(tipAt) && finite3(legDir)) {
        out.push({ key: 'length', at: tipAt, dir: legDir, min: 0.2, step: 0.5 });
      }
    }
  }
  return out;
}

const HEM_PICK = 'Pick one straight edge on the skin of a sheet-metal body.';
export const sheetHemCommand: Command = {
  id: 'sheet-hem', label: 'Hem', icon: 'cad-sheet-hem', group: 'modify', keywords: 'sheet metal hem fold rolled teardrop open closed safety edge',
  hint: 'Fold a straight sheet-metal edge back onto itself (Open, Closed, Teardrop, or Rolled) with exact flat-pattern unfolding',
  available: ctx => { const problem = flangeEdgeProblem(sheetEdge(ctx)); return problem ? no(problem) : ok; },
  fields: () => SHEET_HEM_FIELDS,
  defaults: () => SHEET_HEM_DEFAULTS,
  derive: (_ctx, v, changed) => {
    if (!changed.includes('hemType')) return v;
    if (v.hemType === 'teardrop') return { ...v, length: 2, radius: 2, angle: 220 };
    if (v.hemType === 'rolled') return { ...v, radius: 2.5, angle: 250 };
    if (v.hemType === 'open' || v.hemType === 'closed') {
      return { ...v, length: Number(v.length) < 3 ? 8 : v.length };
    }
    return v;
  },
  steps: ctx => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    return [{ label: 'Edge', text: problem ?? p?.edge.names[0] ?? HEM_PICK, done: !problem }];
  },
  handles: (ctx, v) => {
    const p = sheetEdge(ctx);
    if (!p || flangeEdgeProblem(p)) return [];
    return sheetHemHandles(p.body, p.edge, v);
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    if (!p || problem) throw refusal('SHEET_PICK', problem ?? HEM_PICK);
    const hemType = (v.hemType === 'closed' || v.hemType === 'teardrop' || v.hemType === 'rolled' ? v.hemType : 'open') as 'open' | 'closed' | 'teardrop' | 'rolled';
    const length = Number(v.length ?? 8), gap = Number(v.gap ?? 2), radius = Number(v.radius ?? 2), angle = Number(v.angle ?? 220);
    const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
    if (hemType !== 'rolled' && !(length > 0)) throw refusal('SHEET_VALUE', 'Give the hem a length above 0 mm.');
    if (hemType === 'open' && !(gap > 0)) throw refusal('SHEET_VALUE', 'Give an open hem a gap above 0 mm.');
    if ((hemType === 'teardrop' || hemType === 'rolled') && !(radius > 0)) throw refusal('SHEET_VALUE', 'Give the hem a roll radius above 0 mm.');
    if (hemType === 'teardrop' && !(angle >= 185 && angle <= 250)) throw refusal('SHEET_VALUE', 'A teardrop hem bends between 185° and 250°.');
    if (hemType === 'rolled' && !(angle >= 185 && angle <= 270)) throw refusal('SHEET_VALUE', 'A rolled hem bends between 185° and 270°.');
    const partWidth = o0 > 0 || o1 > 0;
    const node: ModelNode = {
      kind: 'sheet-hem',
      parent: refOf(p.body),
      edges: [p.edge.names[0]],
      hemType,
      ...(hemType !== 'rolled' ? { length } : {}),
      ...(hemType === 'open' ? { gap } : {}),
      ...(hemType === 'teardrop' || hemType === 'rolled' ? { radius, angle } : {}),
      ...(partWidth ? { offsets: [o0, o1] as [number, number] } : {}),
      ...(v.direction === 'down' ? { flip: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetJogHandles(body: BodyResult, edge: DisplayEdge, v: Values): HandleSpec[] {
  const frame = sheetFlangeFrame(body, edge);
  if (!frame || !body.sheet) return [];
  const T = body.sheet.thickness;
  const R = body.sheet.bendRadius;
  const offset = Number(v.offset ?? 10);
  const length = Number(v.length ?? 15);
  const angle = Number(v.angle ?? 90);
  const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
  if (!Number.isFinite(offset) || !Number.isFinite(length) || !Number.isFinite(angle) || !Number.isFinite(o0) || !Number.isFinite(o1)) return [];
  const flip = v.direction === 'down';
  const n = flip ? cleanZero(scale(frame.n, -1)) : frame.n;
  const th = Math.max(15, Math.min(90, angle)) * Math.PI / 180;
  const s = Math.sin(th), k = Math.cos(th);
  const minOffset = (2 * R + T) * (1 - k);
  const minAbs = +(minOffset + 0.2).toFixed(2);
  const riser = Math.max(0, (offset - minOffset) / s);
  const xStepEnd = (2 * R + T) * s + riser * k;
  const mid = scale(add(frame.a, frame.b), 0.5);
  const baseMid = flip ? add(mid, scale(frame.n, -T)) : mid;
  const hingeMid = cleanZero(o0 === o1 ? baseMid : add(baseMid, scale(frame.u, (o0 - o1) / 2)));
  const out: HandleSpec[] = [];
  const offsetAt = cleanZero(add(hingeMid, add(scale(frame.m, xStepEnd + length * 0.5), scale(n, offset))));
  if (finite3(offsetAt) && finite3(n)) {
    out.push({ key: 'offset', at: offsetAt, dir: n, min: minAbs, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs } });
  }
  const tipAt = cleanZero(add(hingeMid, add(scale(frame.m, xStepEnd + length), scale(n, offset - T * 0.5))));
  if (finite3(tipAt) && finite3(frame.m)) {
    out.push({ key: 'length', at: tipAt, dir: frame.m, min: 0.5, step: 0.5 });
  }
  return out;
}

const JOG_PICK = 'Pick one straight edge on the skin of a sheet-metal body.';
export const sheetJogCommand: Command = {
  id: 'sheet-jog', label: 'Jog', icon: 'cad-sheet-jog', group: 'modify', keywords: 'sheet metal jog z-bend offset flange step double bend',
  hint: 'Add a two-bend offset step (Z-bend / jog) along a straight sheet-metal edge with exact flat-pattern unfolding',
  available: ctx => { const problem = flangeEdgeProblem(sheetEdge(ctx)); return problem ? no(problem) : ok; },
  fields: () => SHEET_JOG_FIELDS,
  defaults: ctx => {
    const p = sheetEdge(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const R = p?.body.sheet?.bendRadius ?? 2;
    const defaultOffset = Math.max(10, Math.ceil(2 * R + T + 4));
    return { offset: defaultOffset, length: 15, angle: 90, direction: 'up', o0: 0, o1: 0 };
  },
  steps: ctx => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    return [{ label: 'Edge', text: problem ?? p?.edge.names[0] ?? JOG_PICK, done: !problem }];
  },
  handles: (ctx, v) => {
    const p = sheetEdge(ctx);
    if (!p || flangeEdgeProblem(p)) return [];
    return sheetJogHandles(p.body, p.edge, v);
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    if (!p || problem) throw refusal('SHEET_PICK', problem ?? JOG_PICK);
    const offset = Number(v.offset ?? 10), length = Number(v.length ?? 15), angle = Number(v.angle ?? 90);
    const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
    if (!(offset > 0)) throw refusal('SHEET_VALUE', 'Give the jog a step offset above 0 mm.');
    if (!(length > 0)) throw refusal('SHEET_VALUE', 'Give the jog a return flange length above 0 mm.');
    if (!(angle >= 15 && angle <= 90)) throw refusal('SHEET_VALUE', 'A jog bends between 15° and 90°.');
    const partWidth = o0 > 0 || o1 > 0;
    const node: ModelNode = {
      kind: 'sheet-jog',
      parent: refOf(p.body),
      edges: [p.edge.names[0]],
      offset,
      length,
      ...(angle !== 90 ? { angle } : {}),
      ...(partWidth ? { offsets: [o0, o1] as [number, number] } : {}),
      ...(v.direction === 'down' ? { flip: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetBendHandles(body: BodyResult, edge: DisplayEdge, v: Values): HandleSpec[] {
  const frame = sheetFlangeFrame(body, edge);
  if (!frame || !body.sheet) return [];
  const T = body.sheet.thickness;
  const R = body.sheet.bendRadius;
  const K = body.sheet.kFactor ?? 0.44;
  const distance = Number(v.distance ?? 20);
  const angle = Number(v.angle ?? 90);
  const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
  if (!Number.isFinite(distance) || !Number.isFinite(angle) || !Number.isFinite(o0) || !Number.isFinite(o1)) return [];
  const th = Math.max(1, Math.min(175, angle)) * Math.PI / 180;
  const ba = th * (R + K * T);
  const minDist = +(ba + 0.5).toFixed(2);
  const mid = scale(add(frame.a, frame.b), 0.5);
  const hingeMid = cleanZero(o0 === o1 ? mid : add(mid, scale(frame.u, (o0 - o1) / 2)));
  const inward = cleanZero(scale(frame.m, -1));
  const at = cleanZero(add(hingeMid, scale(inward, distance)));
  if (!finite3(at) || !finite3(inward)) return [];
  return [{ key: 'distance', at, dir: inward, min: minDist, step: 1, unit: 'mm' }];
}

const BEND_PICK = 'Pick one straight edge on the skin of a flat sheet-metal plate to fold inward.';
export const sheetBendCommand: Command = {
  id: 'sheet-bend', label: 'Bend', icon: 'cad-sheet-bend', group: 'modify', keywords: 'sheet metal sketched bend fold crease interior plate',
  hint: 'Fold an existing flat sheet-metal plate along an interior bend line offset from a picked edge while preserving the flat blank length',
  available: ctx => { const problem = flangeEdgeProblem(sheetEdge(ctx)); return problem ? no(problem) : ok; },
  fields: () => SHEET_BEND_FIELDS,
  defaults: ctx => {
    const p = sheetEdge(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const R = p?.body.sheet?.bendRadius ?? 2;
    const minNeeded = Math.ceil((Math.PI / 2) * (R + 0.5 * T) + 6);
    return { distance: Math.max(20, minNeeded), angle: 90, direction: 'up', o0: 0, o1: 0 };
  },
  steps: ctx => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    return [{ label: 'Edge', text: problem ?? p?.edge.names[0] ?? BEND_PICK, done: !problem }];
  },
  handles: (ctx, v) => {
    const p = sheetEdge(ctx);
    if (!p || flangeEdgeProblem(p)) return [];
    return sheetBendHandles(p.body, p.edge, v);
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    if (!p || problem) throw refusal('SHEET_PICK', problem ?? BEND_PICK);
    const distance = Number(v.distance ?? 20), angle = Number(v.angle ?? 90);
    const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
    if (!(distance > 0)) throw refusal('SHEET_VALUE', 'Give the bend a distance above 0 mm.');
    if (!(angle >= 1 && angle <= 175)) throw refusal('SHEET_VALUE', 'A sheet bend must be between 1° and 175°.');
    const partWidth = o0 > 0 || o1 > 0;
    const node: ModelNode = {
      kind: 'sheet-bend',
      parent: refOf(p.body),
      edges: [p.edge.names[0]],
      distance,
      ...(angle !== 90 ? { angle } : {}),
      ...(partWidth ? { offsets: [o0, o1] as [number, number] } : {}),
      ...(v.direction === 'down' ? { flip: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetConvertPick(ctx: Parameters<Command['available']>[0]): { body: BodyResult; face: DisplayMesh['faces'][number]; faceName: string; detectedThickness: number | null } | null {
  if (ctx.selection.faces.length !== 1) return null;
  const pick = ctx.selection.faces[0];
  const body = ctx.bodies[pick.body];
  const face = body?.mesh.faces[pick.face];
  if (!body || body.topology?.kind === 'sheet' || body.family === 'point-cloud' || !face || face.kind !== 'plane' || !face.name) return null;
  const n = unitVec(face.exact?.kind === 'plane' ? face.exact.n : face.normal);
  const o: Vec3 = face.exact?.kind === 'plane' ? [face.exact.o[0], face.exact.o[1], face.exact.o[2]] : [face.centroid[0], face.centroid[1], face.centroid[2]];
  let bestSep: number | null = null;
  for (const other of body.mesh.faces) {
    if (other === face || other.kind !== 'plane') continue;
    const on = unitVec(other.exact?.kind === 'plane' ? other.exact.n : other.normal);
    if (dot(on, n) > -0.999) continue;
    const oo: Vec3 = other.exact?.kind === 'plane' ? [other.exact.o[0], other.exact.o[1], other.exact.o[2]] : [other.centroid[0], other.centroid[1], other.centroid[2]];
    const sep = dot(sub(o, oo), n);
    if (sep > 1e-4 && (bestSep === null || sep < bestSep)) {
      bestSep = sep;
    }
  }
  const faceName = face.nativePlaneName ?? face.name.split('+')[0];
  return { body, face, faceName, detectedThickness: bestSep !== null ? Math.round(bestSep * 100) / 100 : null };
}

/**
 * Convert to Sheet Metal (#2612): attaches sheet-metal metadata (auto-detected thickness, bend radius, K-factor)
 * to a planar-plate solid body so Flange, Bend, Hem, Jog, Louver, Dimple, Perforate, and Flat Pattern unlock immediately.
 */
export const sheetConvertCommand: Command = {
  id: 'sheet-convert', label: 'Convert to sheet', icon: 'cad-sheet-convert', group: 'create', keywords: 'sheet metal convert solid plate thickness bend radius k-factor rule',
  hint: 'Convert a planar-plate solid into Sheet Metal (auto-detecting plate thickness) so Flange, Bend, Louver, Dimple, and Flat Pattern work on it',
  available: ctx => sheetConvertPick(ctx) ? ok : SHEET_CONVERT_NO_FACE,
  fields: () => SHEET_CONVERT_FIELDS,
  defaults: ctx => {
    const p = sheetConvertPick(ctx);
    const t = p?.body.sheet?.thickness ?? p?.detectedThickness ?? 1.5;
    return {
      r: p?.body.sheet?.bendRadius ?? Math.min(4, Math.max(0.5, Math.round(t * 2) / 2)),
      k: p?.body.sheet?.kFactor ?? 0.5,
    };
  },
  steps: ctx => {
    const p = sheetConvertPick(ctx);
    const tText = p?.detectedThickness !== null && p?.detectedThickness !== undefined ? ` (T = ${p.detectedThickness} mm)` : '';
    return [{ label: 'Face', text: p ? `${p.faceName}${tText}` : 'pick one planar skin face of a solid plate', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetConvertPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick one planar skin face of a solid plate to convert to sheet metal.');
    const bendRadius = Number(v.r), kFactor = Number(v.k);
    if (!(bendRadius > 0)) throw refusal('SHEET_VALUE', 'Give the sheet a bend radius above 0.');
    if (!(kFactor >= 0 && kFactor <= 1)) throw refusal('SHEET_VALUE', 'The K-factor lies from 0 to 1; 0.3–0.5 is usual.');
    const node: ModelNode = {
      kind: 'sheet-convert',
      parent: refOf(p.body),
      face: p.faceName,
      bendRadius,
      kFactor,
    };
    return withNode(ctx.doc, node);
  },
};

function sheetBendFacePick(ctx: Parameters<Command['available']>[0]) {
  if (ctx.selection.faces.length !== 1) return null;
  const sel = ctx.selection.faces[0];
  const body = ctx.bodies[sel.body];
  const face = body?.mesh.faces[sel.face];
  if (!body?.sheet || !face || (face.kind !== 'curved' && face.exact?.kind !== 'cylinder') || !face.name) return null;
  const rawName = face.name.split('+')[0];
  const axis: Vec3 = face.exact?.kind === 'cylinder'
    ? unitVec([face.exact.a[0], face.exact.a[1], face.exact.a[2]])
    : [0, 0, 1];
  return { body, face, faceName: rawName, axis };
}

/**
 * Stamped Sheet-Metal Bend Gusset (#2652): presses one or more triangular or flat-back stiffening gussets across a sheet-metal bend.
 */
export const sheetGussetCommand: Command = {
  id: 'sheet-gusset', label: 'Bend gusset', icon: 'cad-sheet-gusset', group: 'modify', keywords: 'sheet metal bend gusset rib stiffener reinforce stamp corner brace',
  hint: 'Stamp a triangular or flat-back stiffening gusset across a cylindrical sheet-metal bend',
  available: ctx => sheetBendFacePick(ctx) ? ok : SHEET_GUSSET_NO_BEND_FACE,
  fields: () => SHEET_GUSSET_FIELDS,
  defaults: () => SHEET_GUSSET_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBendFacePick(ctx);
    if (!p) return [];
    const width = Number(v.width), leg1 = Number(v.leg1), offset = Number(v.offset ?? 0);
    if (![width, leg1, offset].every(Number.isFinite)) return [];
    const axis = p.axis;
    const baseC: Vec3 = [p.face.centroid[0], p.face.centroid[1], p.face.centroid[2]];
    const c = add(baseC, scale(axis, offset));
    const n = unitVec([p.face.normal[0], p.face.normal[1], p.face.normal[2]]);
    return [
      { key: 'offset', at: c, dir: axis, step: 1 },
      { key: 'width', at: add(c, scale(axis, width / 2)), dir: axis, scale: 2, min: 1, step: 0.5 },
      { key: 'leg1', at: add(c, scale(n, leg1 / 2)), dir: n, scale: 2, min: 2, step: 1 },
    ];
  },
  steps: ctx => {
    const p = sheetBendFacePick(ctx);
    return [{ label: 'Bend face', text: p ? p.faceName : 'pick one cylindrical bend face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBendFacePick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick one cylindrical bend face of a sheet-metal body.');
    const width = Number(v.width), leg1 = Number(v.leg1), leg2 = Number(v.leg2 ?? leg1);
    const count = Math.round(Number(v.count ?? 1));
    const spacing = Number(v.spacing ?? width + 6);
    const offset = Number(v.offset ?? 0);
    if (!(width > 0.5 && leg1 > 0.5 && leg2 > 0.5)) {
      throw refusal('SHEET_VALUE', 'Give positive gusset width and leg lengths.');
    }
    const profile = v.profile === 'flat' ? 'flat' : 'triangular';
    const stamped = v.style !== 'solid';
    const node: ModelNode = {
      kind: 'sheet-gusset',
      parent: refOf(p.body),
      face: p.faceName,
      width,
      leg1,
      ...(Math.abs(leg2 - leg1) > 1e-6 ? { leg2 } : {}),
      profile,
      stamped,
      ...(count > 1 ? { count, spacing } : {}),
      ...(Math.abs(offset) > 1e-6 ? { offset } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function twoSelectedSketches(ctx: Parameters<Command['available']>[0]): [number, number] | null {
  const sks = ctx.selection.sketches ?? [];
  if (sks.length !== 2) return null;
  const a = sks[0], b = sks[1];
  if (a === b) return null;
  const na = ctx.doc.nodes[a], nb = ctx.doc.nodes[b];
  if (!na || !nb || (na.kind !== 'sketch' && na.kind !== 'driven-sketch') || (nb.kind !== 'sketch' && nb.kind !== 'driven-sketch')) return null;
  return [a, b];
}

/**
 * Sheet-Metal Lofted Flange (#2707): constant-thickness square-to-round / hopper / shroud transition
 * between two selected sketches or via built-in parametric transition presets.
 */
export const sheetLoftedFlangeCommand: Command = {
  id: 'sheet-lofted-flange', label: 'Lofted flange', icon: 'cad-sheet-lofted-flange', group: 'create',
  keywords: 'sheet metal lofted flange bend transition square to round hopper cone funnel shroud',
  hint: 'Build a constant-thickness sheet-metal transition (square-to-round, hopper, or between 2 sketches) with press-brake facets and optional seam gap',
  available: () => ok,
  fields: ctx => (twoSelectedSketches(ctx) ? SHEET_LOFTED_SKETCH_FIELDS : SHEET_LOFTED_PRESET_FIELDS),
  defaults: () => SHEET_LOFTED_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    if (twoSelectedSketches(ctx)) return [];
    const h = Number(v.height ?? 45), bw = Number(v.baseW ?? 60), td = Number(v.topD ?? 36);
    if (![h, bw, td].every(Number.isFinite)) return [];
    return [
      { key: 'height', at: [0, 0, h], dir: [0, 0, 1], min: 4, step: 2 },
      { key: 'baseW', at: [bw / 2, 0, 0], dir: [1, 0, 0], scale: 2, min: 8, step: 2 },
      { key: 'topD', at: [td / 2, 0, h], dir: [1, 0, 0], scale: 2, min: 6, step: 2 },
    ];
  },
  steps: (ctx, v) => {
    const pair = twoSelectedSketches(ctx);
    return pair
      ? [{ label: 'Profiles', text: `2 selected sketches (${v.forming === 'formed' ? 'formed' : 'press-brake bent'})`, done: true }]
      : [{ label: 'Transition', text: `${String(v.shape ?? 'square-to-round').replace(/-/g, ' ')} · H${v.height} · T${v.t} mm`, done: true }];
  },
  build: (ctx, v) => {
    const thickness = Number(v.t), bendRadius = Number(v.r), kFactor = Number(v.k ?? 0.44);
    const seamGap = Math.max(0, Number(v.seamGap ?? 0));
    const forming = v.forming === 'formed' ? 'formed' as const : 'bent' as const;
    const side = v.side === 'inside' || v.side === 'midplane' ? v.side : 'outside' as const;
    const facetsPerQuarter = forming === 'bent' ? Math.max(1, Math.min(12, Math.round(Number(v.facets ?? 3)))) : undefined;
    if (!(thickness > 0 && bendRadius >= 0 && kFactor >= 0 && kFactor <= 1)) {
      throw refusal('SHEET_VALUE', 'Give positive thickness, non-negative bend radius, and K-factor in [0, 1].');
    }
    const pair = twoSelectedSketches(ctx);
    let doc = ctx.doc;
    let sketchA: number, sketchB: number;
    if (pair) {
      [sketchA, sketchB] = pair;
    } else {
      const baseW = Number(v.baseW), baseD = Number(v.baseD ?? baseW), topD = Number(v.topD), height = Number(v.height);
      if (!(baseW >= 4 && baseD >= 4 && topD >= 4 && height >= 2)) {
        throw refusal('SHEET_VALUE', 'Give positive base size, top size, and transition height.');
      }
      const shape = String(v.shape ?? 'square-to-round');
      const skANode: ModelNode = shape === 'round-to-round'
        ? { kind: 'sketch', profile: 'circle', center: [0, 0], radius: baseW / 2, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }
        : { kind: 'sketch', profile: 'rectangle', min: [-baseW / 2, -baseD / 2], max: [baseW / 2, baseD / 2], plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } };
      const skBNode: ModelNode = shape === 'square-to-square'
        ? { kind: 'sketch', profile: 'rectangle', min: [-topD / 2, -topD / 2], max: [topD / 2, topD / 2], plane: { origin: [0, 0, height], normal: [0, 0, 1], xAxis: [1, 0, 0] } }
        : { kind: 'sketch', profile: 'circle', center: [0, 0], radius: topD / 2, plane: { origin: [0, 0, height], normal: [0, 0, 1], xAxis: [1, 0, 0] } };
      sketchA = doc.nodes.length;
      doc = withNode(doc, skANode);
      sketchB = doc.nodes.length;
      doc = withNode(doc, skBNode);
    }
    const node: ModelNode = {
      kind: 'sheet-lofted-flange',
      sketchA,
      sketchB,
      thickness,
      bendRadius,
      kFactor,
      forming,
      ...(facetsPerQuarter !== undefined ? { facetsPerQuarter } : {}),
      side,
      ...(seamGap > 0 ? { seamGap } : {}),
    };
    return withNode(doc, node);
  },
};

export const sheetCommands = [sheetPlateCommand, sheetProfileCommand, sheetConvertCommand, sheetFlangeCommand, sheetBendCommand, sheetHemCommand, sheetJogCommand, sheetPathFlangeCommand, sheetGussetCommand, sheetLoftedFlangeCommand, sheetBeadCommand, sheetLouverCommand, sheetBridgeLanceCommand, sheetExtrudedHoleCommand, sheetKnockoutCommand, sheetCardGuideCommand, sheetHalfShearCommand, sheetLanceTabCommand, sheetFlatCutCommand, sheetDimpleCommand, sheetPerforateCommand, sheetCornerReliefCommand];
