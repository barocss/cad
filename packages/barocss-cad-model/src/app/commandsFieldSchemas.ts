import type { ModelNode, StudioDoc } from '../doc/types';
import { withNode } from '../doc/graph';
import { refOf } from './bodyRef';
import { refusal } from '../engine/refusal';
import { type Ctx, type Values, type Field, no } from './commandsTypesAndContext';
import { FULL_ROUND_ALONG, threadFaceOf, THREAD_CLEARANCE } from './commandsFaceAndBlendBuilders';

export const BOX_FIELDS: readonly Field[] = [
  { key: 'w', label: 'Width X', kind: 'mm', min: 1 }, { key: 'd', label: 'Depth Y', kind: 'mm', min: 1 }, { key: 'h', label: 'Height Z', kind: 'mm', min: 1 },
  { key: 'x', label: 'At X', kind: 'mm' }, { key: 'y', label: 'At Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' },
];
export const CYLINDER_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Radius', kind: 'mm', min: 0.5 }, { key: 'h', label: 'Height', kind: 'mm', min: 1 },
  { key: 'x', label: 'Centre X', kind: 'mm' }, { key: 'y', label: 'Centre Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' },
];
export const FACE_FILLET_FIELDS: readonly Field[] = [{ key: 'r', label: 'Radius', kind: 'mm', min: 0.1 }];
export const FULL_ROUND_FIELDS: readonly Field[] = [
  { key: 'along', label: 'Along', kind: 'choice', options: FULL_ROUND_ALONG.map(a => ({ value: a, label: a === 'auto' ? 'Longer side' : a.toUpperCase() })) },
];
export const DECIMATE_FIELDS: readonly Field[] = [
  { key: 'target', label: 'Target', kind: 'choice', options: [{ value: 'ratio', label: 'Keep %' }, { value: 'triangles', label: 'Target triangles' }] },
  { key: 'keep', label: 'Keep %', kind: 'count', min: 1, max: 99, when: v => v.target !== 'triangles' },
  { key: 'triangles', label: 'Target triangles', kind: 'count', min: 4, when: v => v.target === 'triangles' },
  { key: 'maxError', label: 'Max error (0: none)', kind: 'mm', min: 0 },
  { key: 'crease', label: 'Crease angle (0: regions only)', kind: 'deg', min: 0, max: 180 },
];
export const CONVERT_MESH_TO_CAD_FIELDS: readonly Field[] = [
  { key: 'planarAngle', label: 'Planar angle', kind: 'deg', min: 0.5, max: 15 },
  { key: 'smoothAngle', label: 'Smooth angle', kind: 'deg', min: 10, max: 85 },
  { key: 'keepUnrecognizedFacets', label: 'Unrecognized regions', kind: 'choice', options: [{ value: 'keep', label: 'Preserve facets' }, { value: 'planar', label: 'Triangulate planar' }] },
];
export const FIT_MESH_SECTION_FIELDS: readonly Field[] = [
  { key: 'plane', label: 'Plane', kind: 'choice', options: [{ value: 'xy', label: 'XY (Z axis)' }, { value: 'xz', label: 'XZ (Y axis)' }, { value: 'yz', label: 'YZ (X axis)' }] },
  { key: 'offset', label: 'Offset', kind: 'mm' },
];
export const SCALE_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Scale type', kind: 'choice', options: [{ value: 'uniform', label: 'Uniform' }, { value: 'non-uniform', label: 'Non-uniform (X / Y / Z)' }] },
  { key: 'factor', label: 'Factor', kind: 'ratio', min: 0, max: 1000, when: v => v.mode !== 'non-uniform' },
  { key: 'sx', label: 'Scale X', kind: 'ratio', min: 0, max: 1000, when: v => v.mode === 'non-uniform' },
  { key: 'sy', label: 'Scale Y', kind: 'ratio', min: 0, max: 1000, when: v => v.mode === 'non-uniform' },
  { key: 'sz', label: 'Scale Z', kind: 'ratio', min: 0, max: 1000, when: v => v.mode === 'non-uniform' },
  { key: 'px', label: 'Pivot X', kind: 'mm' }, { key: 'py', label: 'Pivot Y', kind: 'mm' }, { key: 'pz', label: 'Pivot Z', kind: 'mm' },
];
export const DUPLICATE_FIELDS: readonly Field[] = [
  { key: 'dx', label: 'Offset X', kind: 'mm' }, { key: 'dy', label: 'Offset Y', kind: 'mm' }, { key: 'dz', label: 'Offset Z', kind: 'mm' },
];
export const SPLIT_FIELDS: readonly Field[] = [
  { key: 'toolKind', label: 'Split tool', kind: 'choice', options: [{ value: 'plane', label: 'Plane' }, { value: 'sketch', label: 'Sketch curve' }, { value: 'surface', label: 'Surface' }] },
  { key: 'axis', label: 'Normal', kind: 'choice', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }, { value: 'n', label: 'Any direction' }], when: v => !v.toolKind || v.toolKind === 'plane' },
  { key: 'nx', label: 'Normal X', kind: 'number', when: v => (!v.toolKind || v.toolKind === 'plane') && v.axis === 'n' },
  { key: 'ny', label: 'Normal Y', kind: 'number', when: v => (!v.toolKind || v.toolKind === 'plane') && v.axis === 'n' },
  { key: 'nz', label: 'Normal Z', kind: 'number', when: v => (!v.toolKind || v.toolKind === 'plane') && v.axis === 'n' },
  { key: 'at', label: 'At', kind: 'mm', when: v => !v.toolKind || v.toolKind === 'plane' },
  { key: 'toolSketch', label: 'Sketch index', kind: 'number', when: v => v.toolKind === 'sketch' },
  { key: 'toolSurface', label: 'Surface body', kind: 'text', maxLength: 128, optional: true, when: v => v.toolKind === 'surface' },
  { key: 'outputSide', label: 'Output side', kind: 'choice', options: [{ value: 'both', label: 'Both' }, { value: 'negative', label: 'Negative' }, { value: 'positive', label: 'Positive' }] },
];
export const HOLLOW_FIELDS: readonly Field[] = [
  { key: 't', label: 'Wall', kind: 'mm' }, { key: 'h', label: 'Voxel', kind: 'mm' }, { key: 'drain', label: 'Drain Ø', kind: 'mm' },
];
export const LATTICE_FIELDS: readonly Field[] = [
  { key: 'kind', label: 'TPMS type', kind: 'choice', options: [
    { value: 'gyroid', label: 'Gyroid' },
    { value: 'schwarz-p', label: 'Schwarz-P' },
    { value: 'schwarz-d', label: 'Diamond (Schwarz-D)' },
    { value: 'lidinoid', label: 'Lidinoid' },
  ] },
  { key: 'cell', label: 'Cell', kind: 'mm' },
  { key: 'thickness', label: 'Band k', kind: 'number' },
  { key: 'h', label: 'Voxel', kind: 'mm' },
];

export const FACE_FILLET_DEFAULTS: Values = { r: 2 };
export const FULL_ROUND_DEFAULTS: Values = { along: 'auto' };
export const CHAMFER_DEFAULTS: Values = Object.freeze({ profile: 'equal', distance: 2, distance2: 4, angle: 30, flip: 'no', tangentPropagation: 'yes', overflow: 'none' });
export const FILLET_DEFAULTS: Values = Object.freeze({ radius: 3, endRadius: 0, stationMode: 'ends', stationAt: 50, stationRadius: 3, station2At: 75, station2Radius: 3, shape: 'circular', rho: 0.5, tension: 0.5, tangentPropagation: 'yes', rollOver: 'no', keepTopEdge: 'no', overflow: 'none', cornerSolution: 'hollow' });
export const CONVERT_MESH_TO_CAD_DEFAULTS: Values = { planarAngle: 2.5, smoothAngle: 42, keepUnrecognizedFacets: 'keep' };
export const LINEAR_FEATURE_PATTERN_DEFAULTS: Values = { axis: 'x', spacing: 20, count: 3 };
export const RECT_FEATURE_PATTERN_DEFAULTS: Values = { axis: 'x', spacing: 16, count: 3, axis2: 'y', spacing2: 16, count2: 2 };
export const HOLLOW_DEFAULTS: Values = { t: 2, h: 0.5, drain: 4 };
export const LATTICE_DEFAULTS: Values = { kind: 'gyroid', cell: 8, thickness: 0.6, h: 0.5 };
export const FACE_THREAD_FALLBACK_DEFAULTS: Values = { pitch: 1, d: 6, len: 0, end: '+', relief: 1, clear: THREAD_CLEARANCE, hand: 'right', flankAngle: 60, startOffset: 0, toleranceClass: '' };
const FACE_KNURL_PATTERN_OPTIONS = [
  { value: 'diamond', label: 'Diamond (RGE)' },
  { value: 'straight', label: 'Straight (RAA)' },
  { value: 'diagonal-right', label: 'Diagonal R (RBL)' },
  { value: 'diagonal-left', label: 'Diagonal L (RBR)' },
] as const;
const FACE_KNURL_MODE_OPTIONS = [
  { value: 'raised', label: 'Raised (proud)' },
  { value: 'cut', label: 'Cut (flush OD)' },
] as const;
const FACE_KNURL_END_OPTIONS = [
  { value: '+', label: 'The + end' },
  { value: '-', label: 'The − end' },
] as const;
export const FACE_KNURL_FIELDS: readonly Field[] = [
  { key: 'pattern', label: 'Pattern', kind: 'choice', options: FACE_KNURL_PATTERN_OPTIONS },
  { key: 'mode', label: 'Mode', kind: 'choice', options: FACE_KNURL_MODE_OPTIONS },
  { key: 'count', label: 'Teeth', kind: 'count', min: 8, max: 64 },
  { key: 'depth', label: 'Depth', kind: 'mm', min: 0.15, max: 3, step: 0.1 },
  { key: 'helixAngle', label: 'Helix angle', kind: 'deg', min: 15, max: 45, step: 5, when: (v: Values) => v.pattern !== 'straight' },
  { key: 'len', label: 'Length (0: auto)', kind: 'mm', min: 0, step: 1 },
  { key: 'startOffset', label: 'Start offset', kind: 'mm', min: 0, step: 0.5 },
  { key: 'end', label: 'From', kind: 'choice', options: FACE_KNURL_END_OPTIONS },
];
export const FACE_KNURL_DEFAULTS: Values = {
  pattern: 'diamond',
  mode: 'raised',
  count: 24,
  depth: 0.6,
  helixAngle: 30,
  len: 0,
  startOffset: 1,
  end: '+',
};

export function knurlFaceOf(ctx: Ctx) {
  const t = threadFaceOf(ctx);
  if (typeof t === 'string') return 'Pick one external cylindrical face (shaft, knob, or grip ring) to knurl.';
  if (!t.external) return 'Knurling requires an external cylindrical face, not an internal hole.';
  return t;
}

export function buildFaceKnurl(ctx: Ctx, v: Values): StudioDoc {
  const t = knurlFaceOf(ctx);
  if (typeof t === 'string') throw refusal('VALUE', t);
  const pattern = (v.pattern === 'straight' || v.pattern === 'diagonal-right' || v.pattern === 'diagonal-left' ? v.pattern : 'diamond') as 'diamond' | 'straight' | 'diagonal-right' | 'diagonal-left';
  const mode = v.mode === 'cut' ? 'cut' as const : 'raised' as const;
  const count = Math.max(8, Math.min(64, Math.round(Number(v.count ?? 24))));
  const depth = Number(v.depth ?? 0.6);
  const helixAngle = Math.max(15, Math.min(45, Number(v.helixAngle ?? 30)));
  const len = Number(v.len ?? 0);
  const startOffset = Math.max(0, Number(v.startOffset ?? 1));
  const end = v.end === '-' ? '-' as const : '+' as const;
  if (!(depth > 0)) throw refusal('VALUE', 'Give a positive knurl depth.');
  const node: ModelNode = {
    kind: 'face-knurl',
    parent: refOf(t.body),
    face: t.face,
    pattern,
    mode,
    count,
    depth,
    ...(pattern !== 'straight' && helixAngle !== 30 ? { helixAngle } : {}),
    ...(len > 0 ? { length: len } : {}),
    ...(startOffset !== 1 ? { startOffset } : {}),
    ...(end === '-' ? { end } : {}),
  };
  return withNode(ctx.doc, node);
}
const FACE_DOME_SHAPE_OPTIONS = [
  { value: 'elliptical', label: 'Elliptical' },
  { value: 'spherical', label: 'Spherical' },
];
const FACE_DOME_DIRECTION_OPTIONS = [
  { value: 'convex', label: 'Convex (dome)' },
  { value: 'concave', label: 'Concave (dish)' },
];
const FACE_DOME_STYLE_OPTIONS = [
  { value: 'continuous', label: 'Smooth' },
  { value: 'faceted', label: 'Faceted' },
];
export const FACE_DOME_FIELDS: Field[] = [
  { key: 'height', label: 'Height', kind: 'mm', min: 0.2, step: 0.5 },
  { key: 'shape', label: 'Profile', kind: 'choice', options: FACE_DOME_SHAPE_OPTIONS },
  { key: 'direction', label: 'Direction', kind: 'choice', options: FACE_DOME_DIRECTION_OPTIONS },
  { key: 'inset', label: 'Rim inset', kind: 'mm', min: 0, step: 0.5 },
  { key: 'style', label: 'Style', kind: 'choice', options: FACE_DOME_STYLE_OPTIONS },
];
export const FACE_DOME_DEFAULTS: Values = { height: 5, shape: 'elliptical', direction: 'convex', inset: 0, style: 'continuous' };
const CRUSH_RIB_PROFILE_OPTIONS = [
  { value: 'pointed', label: 'Pointed (triangular)' },
  { value: 'flat', label: 'Flat (trapezoidal)' },
] as const;
const CRUSH_RIB_END_OPTIONS = [
  { value: '+', label: 'The + end' },
  { value: '-', label: 'The − end' },
] as const;
export const CRUSH_RIB_FIELDS: readonly Field[] = [
  { key: 'profile', label: 'Profile', kind: 'choice', options: CRUSH_RIB_PROFILE_OPTIONS },
  { key: 'count', label: 'Ribs', kind: 'count', min: 3, max: 12 },
  { key: 'height', label: 'Protrusion', kind: 'mm', min: 0.1, max: 5, step: 0.1 },
  { key: 'width', label: 'Base width', kind: 'mm', min: 0.3, max: 10, step: 0.1 },
  { key: 'leadIn', label: 'Lead-in chamfer', kind: 'mm', min: 0, max: 10, step: 0.2 },
  { key: 'len', label: 'Length (0: auto)', kind: 'mm', min: 0, step: 1 },
  { key: 'startOffset', label: 'Start offset', kind: 'mm', min: 0, step: 0.5 },
  { key: 'angle', label: 'Angle', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'end', label: 'Entry end', kind: 'choice', options: CRUSH_RIB_END_OPTIONS },
];
export const CRUSH_RIB_DEFAULTS: Values = {
  profile: 'pointed',
  count: 3,
  height: 0.5,
  width: 1.2,
  leadIn: 1.2,
  len: 0,
  startOffset: 0.5,
  angle: 0,
  end: '+',
};

export function crushRibFaceOf(ctx: Ctx) {
  const t = threadFaceOf(ctx);
  if (typeof t === 'string') return 'Pick one internal cylindrical bore face (boss hole or bearing pocket) for crush ribs.';
  if (t.external) return 'Crush ribs require an internal cylindrical bore face, not an external shaft.';
  return t;
}

export function buildCrushRib(ctx: Ctx, v: Values): StudioDoc {
  const t = crushRibFaceOf(ctx);
  if (typeof t === 'string') throw refusal('VALUE', t);
  const profile = v.profile === 'flat' ? 'flat' as const : 'pointed' as const;
  const count = Math.max(3, Math.min(12, Math.round(Number(v.count ?? 3))));
  const height = Number(v.height ?? 0.5);
  const width = Number(v.width ?? 1.2);
  const leadIn = Math.max(0, Number(v.leadIn ?? 1.2));
  const len = Number(v.len ?? 0);
  const startOffset = Math.max(0, Number(v.startOffset ?? 0.5));
  const angle = Number(v.angle ?? 0);
  const end = v.end === '-' ? '-' as const : '+' as const;
  if (!(height > 0 && width > 0)) throw refusal('VALUE', 'Give positive crush rib protrusion and base width.');
  const node: ModelNode = {
    kind: 'crush-rib',
    parent: refOf(t.body),
    face: t.face,
    count,
    profile,
    height,
    width,
    leadIn,
    ...(len > 0 ? { length: len } : {}),
    ...(startOffset !== 0.5 ? { startOffset } : {}),
    ...(angle !== 0 ? { angle } : {}),
    ...(end === '-' ? { end } : {}),
  };
  return withNode(ctx.doc, node);
}

export const HOLE_TYPE_BASE_OPTIONS = [
  { value: 'through', label: 'Through' },
  { value: 'blind', label: 'To a depth' },
  { value: 'counterbore', label: 'Counterbored' },
  { value: 'countersink', label: 'Countersunk' },
  { value: 'tapped', label: 'Tapped' },
];
export const HOLE_TYPE_WITH_DRILL_OPTIONS = [
  { value: 'through', label: 'Through' },
  { value: 'blind', label: 'To a depth' },
  { value: 'blind-drill', label: 'Blind with drill point' },
  { value: 'counterbore', label: 'Counterbored' },
  { value: 'countersink', label: 'Countersunk' },
  { value: 'tapped', label: 'Tapped' },
];
export const HOLE_TEND_OPTIONS = [{ value: 'through', label: 'Through' }, { value: 'blind', label: 'To a depth' }];
export const HOLE_PAT_OPTIONS = [{ value: 'one', label: 'One hole' }, { value: 'row', label: 'In a row' }, { value: 'circle', label: 'On a circle' }];

const THREAD_HAND_OPTIONS = [{ value: 'right', label: 'Right' }, { value: 'left', label: 'Left' }];
const THREAD_END_OPTIONS = [{ value: '+', label: 'The + end' }, { value: '-', label: 'The − end' }];
const FACE_THREAD_COMMON_FIELDS: readonly Field[] = [
  { key: 'hand', label: 'Hand', kind: 'choice', options: THREAD_HAND_OPTIONS },
  { key: 'len', label: 'Length (0: whole face)', kind: 'mm', min: 0 },
  { key: 'end', label: 'From', kind: 'choice', options: THREAD_END_OPTIONS },
  { key: 'startOffset', label: 'Lead-in offset', kind: 'mm', min: 0, step: 0.5 },
  { key: 'flankAngle', label: 'Flank angle (60° ISO, 90° print)', kind: 'deg', min: 30, max: 120, step: 5 },
  { key: 'toleranceClass', label: 'ISO class (e.g. 6g, 6H)', kind: 'text', maxLength: 16, optional: true },
];
export const FACE_THREAD_EXTERNAL_FIELDS: Field[] = [
  { key: 'pitch', label: 'Pitch', kind: 'mm', min: 0.2, step: 0.05 },
  ...FACE_THREAD_COMMON_FIELDS,
  { key: 'relief', label: 'Relief groove', kind: 'mm', min: 0 },
];
export const FACE_THREAD_INTERNAL_FIELDS: Field[] = [
  { key: 'pitch', label: 'Pitch', kind: 'mm', min: 0.2, step: 0.05 },
  { key: 'd', label: 'Nominal Ø', kind: 'mm', min: 1 },
  { key: 'clear', label: 'Clearance on a bolt', kind: 'mm', min: 0, step: 0.01 },
  ...FACE_THREAD_COMMON_FIELDS,
];

const CHAMFER_PROFILE_OPTIONS = [
  { value: 'equal', label: 'Equal (45°)' },
  { value: 'two-distance', label: 'Two distances' },
  { value: 'distance-angle', label: 'Distance & angle' },
];
const CHAMFER_FLIP_OPTIONS = [{ value: 'no', label: 'Default' }, { value: 'yes', label: 'Flipped' }];
const CHAMFER_STD_FIELDS: Field[] = [
  { key: 'profile', label: 'Type', kind: 'choice', options: CHAMFER_PROFILE_OPTIONS },
  { key: 'distance', label: 'Distance', kind: 'mm', min: 0 },
  { key: 'distance2', label: 'Distance 2', kind: 'mm', min: 0, when: v => v.profile === 'two-distance' },
  { key: 'angle', label: 'Angle', kind: 'deg', min: 0, max: 90, when: v => v.profile === 'distance-angle' },
  { key: 'flip', label: 'Direction', kind: 'choice', options: CHAMFER_FLIP_OPTIONS, when: v => v.profile === 'two-distance' || v.profile === 'distance-angle' },
];
const TANGENT_PROPAGATION_OPTIONS = Object.freeze([
  { value: 'yes', label: 'On' },
  { value: 'no', label: 'Off' },
]);
export const EDGE_TANGENT_PROPAGATION_FIELD: Field = Object.freeze({
  key: 'tangentPropagation',
  label: 'Tangent propagation',
  kind: 'choice',
  options: TANGENT_PROPAGATION_OPTIONS,
});
const EDGE_OVERFLOW_OPTIONS = Object.freeze([
  { value: 'none', label: 'Strict' },
  { value: 'auto', label: 'Auto consume' },
]);
const CHAMFER_STD_FIELDS_OVERFLOW: Field = { key: 'overflow', label: 'Face overflow', kind: 'choice', options: EDGE_OVERFLOW_OPTIONS };
export const CHAMFER_EQUAL_FIELDS: readonly Field[] = Object.freeze([...CHAMFER_STD_FIELDS, EDGE_TANGENT_PROPAGATION_FIELD, CHAMFER_STD_FIELDS_OVERFLOW]);
export const CHAMFER_TWO_DIST_FIELDS: readonly Field[] = Object.freeze([
  CHAMFER_STD_FIELDS[0],
  { key: 'distance', label: 'Distance 1', kind: 'mm', min: 0 },
  ...CHAMFER_STD_FIELDS.slice(2),
  EDGE_TANGENT_PROPAGATION_FIELD,
  CHAMFER_STD_FIELDS_OVERFLOW,
]);

export const FILLET_STATION_MODE_OPTIONS = [
  { value: 'ends', label: 'Ends' },
  { value: 'interior', label: 'Ends and interior' },
  { value: 'two-interior', label: 'Ends and two interior points' },
];
const FILLET_SHAPE_OPTIONS = [
  { value: 'circular', label: 'Circular' },
  { value: 'conic', label: 'Conic' },
  { value: 'g2', label: 'Curvature (G2)' },
];
const FILLET_ROLLOVER_OPTIONS = [{ value: 'no', label: 'Strict' }, { value: 'yes', label: 'Roll over step' }];
const FILLET_KEEP_TOP_OPTIONS = [{ value: 'no', label: 'Off' }, { value: 'yes', label: 'Keep edge' }];
export const FILLET_CORNER_SOLUTION_OPTIONS = Object.freeze([
  { value: 'hollow', label: 'Hollow' },
  { value: 'raised', label: 'Raised' },
]);
export const FILLET_TAIL_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Section', kind: 'choice', options: FILLET_SHAPE_OPTIONS },
  { key: 'rho', label: 'Rho', kind: 'ratio', min: 0, max: 1, step: 0.05, when: v => v.shape === 'conic' },
  { key: 'tension', label: 'Tension', kind: 'ratio', min: 0, max: 1, step: 0.05, when: v => v.shape === 'g2' },
  EDGE_TANGENT_PROPAGATION_FIELD,
  { key: 'rollOver', label: 'Step roll-over', kind: 'choice', options: FILLET_ROLLOVER_OPTIONS },
  { key: 'keepTopEdge', label: 'Keep top edge', kind: 'choice', options: FILLET_KEEP_TOP_OPTIONS },
  { key: 'overflow', label: 'Face overflow', kind: 'choice', options: EDGE_OVERFLOW_OPTIONS },
  { key: 'cornerSolution', label: 'Corner solution', kind: 'choice', options: FILLET_CORNER_SOLUTION_OPTIONS },
];
export const FILLET_SIMPLE_FIELDS: Field[] = [
  { key: 'radius', label: 'Radius', kind: 'mm', min: 0.1 },
  { key: 'endRadius', label: 'End radius (0: same)', kind: 'mm', min: 0 },
  ...FILLET_TAIL_FIELDS,
];

const MIRROR_PLANE_OPTIONS = [
  { value: 'yz', label: 'YZ (across X)' },
  { value: 'xz', label: 'XZ (across Y)' },
  { value: 'xy', label: 'XY (across Z)' },
];
const MIRROR_SOLID_PLANE_OPTIONS = [
  ...MIRROR_PLANE_OPTIONS,
  { value: 'n', label: 'Any direction' },
];
const MIRROR_PLANE_MODE_OPTIONS = [
  { value: 'fixed', label: 'Fixed snapshot' },
  { value: 'associative', label: 'Follow face / plane' },
];
export const MIRROR_SOLID_FIELDS: Field[] = [
  { key: 'plane', label: 'Plane', kind: 'choice', options: MIRROR_SOLID_PLANE_OPTIONS },
  { key: 'nx', label: 'Normal X', kind: 'number', when: v => v.plane === 'n' },
  { key: 'ny', label: 'Normal Y', kind: 'number', when: v => v.plane === 'n' },
  { key: 'nz', label: 'Normal Z', kind: 'number', when: v => v.plane === 'n' },
  { key: 'at', label: 'Plane at', kind: 'mm', when: v => v.planeMode !== 'associative' },
  { key: 'planeMode', label: 'Plane link', kind: 'choice', options: MIRROR_PLANE_MODE_OPTIONS, when: v => Boolean(v.planeFace || v.planeRef !== undefined) },
  { key: 'result', label: 'Result', kind: 'choice', options: [
    { value: 'combined', label: 'Original and reflection' },
    { value: 'separate', label: 'Separate bodies' },
    { value: 'reflected', label: 'Reflected body only' },
  ] },
];
export const MIRROR_SHEET_FIELDS: Field[] = [
  { key: 'plane', label: 'Plane', kind: 'choice', options: MIRROR_PLANE_OPTIONS },
  { key: 'at', label: 'Plane at', kind: 'mm' },
  { key: 'result', label: 'Result', kind: 'choice', options: [
    { value: 'combined', label: 'Original and reflection' },
    { value: 'reflected', label: 'Reflected body only' },
  ] },
];
const SPLIT_BED_CONNECTOR_OPTIONS = [
  { value: 'dowel', label: 'Dowel (a separate pin)' },
  { value: 'plug', label: 'Plug (a pin on one piece)' },
];
export const SPLIT_BED_TAIL_FIELDS: readonly Field[] = [
  { key: 'connector', label: 'Connector', kind: 'choice', options: SPLIT_BED_CONNECTOR_OPTIONS },
  { key: 'd', label: 'Pin Ø', kind: 'mm' },
  { key: 'length', label: 'Pin length', kind: 'mm' },
  { key: 'count', label: 'Per cut', kind: 'count', min: 1, max: 8 },
  { key: 'fit', label: 'Fit (radial)', kind: 'mm' },
  { key: 'wall', label: 'Wall round a bore', kind: 'mm' },
];

export const NO_MESH_BODY = no('Select one mesh body (an imported STL, OBJ or scan).');
export const NO_SLICE_BODY = no('Select one mesh or solid body to slice.');
export const NO_SCALE_BODY = no('Select one solid or mesh body to scale.');
export const NO_MIRROR_BODY = no('Select one solid or mesh body to mirror.');
export const NO_COPY_BODY = no('Select one solid or mesh body to copy.');
export const NO_HOLLOW_SELECT = no('Select one solid body to hollow for printing.');
export const NO_HOLLOW_EMPTY = no('There is no body to hollow.');
export const NO_LATTICE_MULTI = no('The part has several bodies: the lattice fills one hollowed body.');
export const NO_LATTICE_EMPTY = no('There is no body to fill.');
export const NO_LATTICE_NOT_HOLLOW = no('Hollow the part for printing first: the lattice fills its closed shell.');
export const NO_SPLIT_BED_SELECT = no('Select one solid body to split for the print bed.');
export const NO_SPLIT_BED_EMPTY = no('There is no body to split.');
export const NO_INTERFERENCE = no('Interference needs two or more bodies.');
export const NO_ASSEMBLY_CUT = no('Assembly cut needs placed parts: add a part to the assembly first.');
export const NO_SUBD_BODY = no('Pick a SubD body (its cage is edited).');
export const NO_HOLE_NO_FACE = no('Select the flat face where the hole goes in.');
export const NO_HOLE_MULTI_FACE = no('Leave only one flat face selected where the hole goes in.');
export const NO_HOLE_SHEET = no('Select a flat face on a solid body: open surfaces cannot be drilled.');
export const NO_HOLE_NOT_FLAT = no('Could not resolve a valid drilling frame on the selected face. Select a flat or smooth curved solid face.');
export const NO_HOLE_TILTED = no('Could not resolve a valid drilling frame on the selected tilted face. Select a flat or smooth curved solid face.');
export const NO_CHAMFER_EDGES = no('Select edges, a face, or a single solid body to chamfer (Shift-click for more edges).');
export const NO_CHAMFER_SHEET = no('Select edges on a solid body: open surfaces cannot be chamfered (use Thicken first).');
export const NO_FILLET_EDGES = no('Select edges, a face, or a single solid body to round (Shift-click for more edges).');
export const NO_FILLET_SHEET = no('Select edges on a solid body: open surfaces cannot be filleted (use Thicken first).');
export const NO_SPLIT_BODY = no('Select one solid or mesh body to split.');
export const NO_SPLIT_SHEET = no('Select a solid or mesh body to split: use Trim for open surfaces.');
export const SPLIT_PLANE_PICK_ERROR = { error: 'Pick an original planar face normal to X, Y or Z. For a tilted plane, choose Any direction and enter its Normal X/Y/Z and At values.' } as const;
export const NO_BOOLEAN_UNION_BODIES = no('Select two or more bodies (Shift-click to add).');
export const NO_BOOLEAN_PAIR_BODIES = no('Select two bodies (Shift-click the second).');
export const NO_BOOLEAN_SHEET = no('Select solid bodies to combine: open surfaces cannot use solid booleans (use Sew or Thicken first).');
export const NO_INTERSECT_OVERLAP = no('Move the two bodies so they overlap in 3D before running Intersect.');
export const NO_UNION_DISJOINT = no('Move the bodies so they touch or overlap in 3D before running Union.');
export const NO_SUBTRACT_KEEP_TOOL_BODIES = no('Select two bodies (Shift-click the cutter body second).');
