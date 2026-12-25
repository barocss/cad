// R7 (the facades): a modelling verb as a document-neutral spec — the agent's v2 command name and its `values`
// (api-conventions.md §12), with the faces or edges it acts on by persistent name, the sketch it is built from, or the
// tool body it combines with. The one part implementation (./part) turns each verb into a spec once; each document's
// backend writes the spec into its own document (§11): cad's into a CadPartDocument, cad-model's through the studio's
// own command, as the agent's run_command does. The body a spec acts on (the part's one body, or the chosen one) is the
// backend's argument beside it.
import { refuse } from './refusal.js';
import { surfaceSnapshot, surfaceSnapshots } from './surface-snapshot.js';
import type { ThinEndCap, ThinExtrudeBooleanOp, ThinExtrudeExtent, ThinWallSide } from '../features/thin-extrude.js';
import type { ThickenMode } from '../part/part-types.js';
import { fillCutSnapshot, type FillFeaturePatternRegion } from '../features/fill-cut-pattern.js';
export type { FillFeaturePatternRegion } from '../features/fill-cut-pattern.js';
import { Sketch, type SketchData } from './sketch.js';
import type { AxisName, EdgeInfo } from './select.js';
import type { RawNurbsPath } from '../features/curve-cut-pattern.js';
export type { RawNurbsPath } from '../features/curve-cut-pattern.js';
import type { RawNurbsSurface } from '../types.js';
import { isFiniteNum } from '../core/kernel-ssot-utils.js';

export type { RawNurbsSurface } from '../types.js';

export type BooleanCommand = 'union' | 'difference' | 'intersect';

/** A value that names one of the part's parameters — the documents' own `{ parameter }` dimension (R7.4d). */
export interface Param { readonly parameter: string }
/** A number, or a parameter by name. */
export type Dim = number | Param;
/** A value bound to a parameter: `box({ w: param('W'), d: 40, h: 10 })`. */
export const param = (name: string): Param => ({ parameter: name });
export const isParam = (v: unknown): v is Param => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as Param).parameter === 'string';
/** Options with every parameter read as its number: what a spec is built from. */
export type Resolved<T> = { [K in keyof T]: Exclude<T[K], Param> };
/** The options given as parameters: each option's name and the parameter it names. */
export type Bound = readonly { readonly option: string; readonly parameter: string }[];

/** A spec, and the options given as parameters (each backend binds them where its document holds a reference). */
export type FeatureSpec = BaseSpec & { readonly bound?: Bound };
type BaseSpec =
  | { readonly command: 'box'; readonly values: { readonly w: number; readonly d: number; readonly h: number; readonly x: number; readonly y: number; readonly z: number } }
  | { readonly command: 'cylinder'; readonly values: { readonly r: number; readonly h: number; readonly x: number; readonly y: number; readonly z: number } }
  | { readonly command: 'sew'; readonly surfaces: readonly RawNurbsSurface[]; readonly values: { readonly tol: number } }
  | { readonly command: 'thicken'; readonly surface: RawNurbsSurface; readonly values: { readonly t: number; readonly side?: 'normal' | 'reverse' | 'both'; readonly mode?: Exclude<ThickenMode, 'sampled'> } }
  | { readonly command: 'extrude'; readonly sketch: SketchData; readonly values: { readonly h: number; readonly draft: number } }
  | {
      readonly command: 'thin-extrude';
      readonly sketch: SketchData;
      readonly values: {
        readonly wallThickness: number;
        readonly wallSide: ThinWallSide;
        readonly endCap: ThinEndCap;
        readonly extent: ThinExtrudeExtent;
        readonly h: number;
        readonly height2?: number;
        readonly from?: number;
        readonly draft?: number;
        readonly draft2?: number;
        readonly op?: ThinExtrudeBooleanOp;
        readonly target?: string;
        readonly toObject?: string | { readonly target: string; readonly faces?: readonly string[] };
      };
    }
  | { readonly command: 'revolve'; readonly sketch: SketchData; readonly values: { readonly axis: 'x' | 'y'; readonly deg: number } }
  | { readonly command: 'hole'; readonly face: string; readonly values: { readonly type: 'through' | 'blind'; readonly d: number; readonly x: number; readonly y: number; readonly depth?: number } }
  | { readonly command: 'fillet'; readonly edges: readonly string[]; readonly values: { readonly radius: number; readonly endRadius?: number; readonly keepTopEdge?: boolean; readonly rollOver?: boolean; readonly overflow?: 'auto' | 'none'; readonly cornerSolution?: 'hollow' | 'raised' } }
  | { readonly command: 'chamfer'; readonly edges: readonly string[]; readonly values: { readonly distance: number; readonly distance2?: number; readonly angle?: number; readonly flip?: boolean; readonly overflow?: 'auto' | 'none' } }
  | { readonly command: 'cylindrical-wrap'; readonly face: string; readonly values: { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number; readonly height: number } }
  | { readonly command: 'shell'; readonly faces: readonly string[]; readonly values: { readonly t: number } }
  | { readonly command: 'draft'; readonly faces: readonly string[]; readonly values: { readonly angle: number; readonly angle2?: number; readonly pull?: AxisName | '-x' | '-y' | '-z'; readonly pullX?: number; readonly pullY?: number; readonly pullZ?: number; readonly neutral?: number; readonly hingeEdge?: string } }
  | { readonly command: 'offset-face'; readonly face: string; readonly values: { readonly distance: number } }
  | { readonly command: BooleanCommand; readonly tool: string; readonly values: Record<string, never> }
  | { readonly command: 'linear-pattern'; readonly values: { readonly axis: AxisName | 'n'; readonly spacing: number; readonly count: number; readonly dx?: number; readonly dy?: number; readonly dz?: number } }
  | { readonly command: 'linear-feature-pattern'; readonly values: { readonly axis: AxisName; readonly spacing: number; readonly count: number } }
  | { readonly command: 'rectangular-feature-pattern'; readonly values: { readonly axis: AxisName; readonly spacing: number; readonly count: number; readonly axis2: AxisName; readonly spacing2: number; readonly count2: number } }
  | { readonly command: 'fill-feature-pattern'; readonly region: FillFeaturePatternRegion; readonly anchor: readonly [number, number]; readonly values: { readonly spacing: number; readonly count: number; readonly spacing2: number; readonly count2: number; readonly margin?: number } }
  | { readonly command: 'curve-feature-pattern'; readonly path: CurveFeaturePatternPath; readonly values: { readonly spacing: number; readonly count: number } }
  | { readonly command: 'circular-pattern'; readonly values: { readonly axis: AxisName | 'n'; readonly count: number; readonly span: number; readonly px: number; readonly py: number; readonly pz?: number; readonly ax?: number; readonly ay?: number; readonly az?: number } }
  | { readonly command: 'move'; readonly values: { readonly x: number; readonly y: number; readonly z: number } }
  | { readonly command: 'mirror'; readonly values: { readonly plane: 'yz' | 'xz' | 'xy'; readonly at: number } }
  | { readonly command: 'scale'; readonly values: { readonly factor: number; readonly px: number; readonly py: number; readonly pz: number } }
  | { readonly command: 'split'; readonly values: { readonly axis: AxisName; readonly at: number } | { readonly axis: 'n'; readonly nx: number; readonly ny: number; readonly nz: number; readonly at: number } }
  | { readonly command: 'rotate'; readonly values: { readonly axis: AxisName; readonly angle: number; readonly px: number; readonly py: number; readonly pz: number } }
  /** P1: a studio command with no kernel feature of the same set (gears with their mesh, springs, fasteners from rows). */
  | { readonly command: StudioCommand; readonly values: Readonly<Record<string, number | string>> };

/** The studio's own commands the facade runs as they are, its values the command's (§12). */
export type StudioCommand = 'gear' | 'gear-mesh' | 'spring' | 'fastener';

/**
 * `box`: the command's values by their own names (§12). Every input is in the conventions' fixed units — lengths in mm,
 * angles in degrees — so no name carries a unit (owner, 2026-10-24).
 */
export interface BoxOptions { w: Dim; d: Dim; h: Dim; x?: Dim; y?: Dim; z?: Dim }
/** One rectangle in the first original native quarter of the unchanged positive-Y cylinder wall. */
export interface CylindricalWrapOptions { u0: number; u1: number; v0: number; v1: number; height: Dim }
/** `cylinder`: radius r and height h, standing on z about (x, y). */
export interface CylinderOptions { r: Dim; h: Dim; x?: Dim; y?: Dim; z?: Dim }
/** `extrude`: the sketch pulled h along its plane's normal; `draft` leans its walls in (0: straight). */
export interface ExtrudeOptions { h: Dim; draft?: Dim }
/** `thinExtrude`: constant-thickness wall extruded from an open or closed sketch curve. */
export interface ThinExtrudeOptions {
  wallThickness: Dim;
  h: Dim;
  height2?: Dim;
  from?: Dim;
  draft?: number;
  draft2?: number;
  wallSide?: ThinWallSide;
  endCap?: ThinEndCap;
  extent?: ThinExtrudeExtent;
  op?: ThinExtrudeBooleanOp;
  target?: string;
  toObject?: string | { readonly target: string; readonly faces?: readonly string[] };
}
/** `revolve`: the sketch turned about its plane's Y axis (or X), `deg` degrees (default 360). */
export interface RevolveOptions { axis?: 'x' | 'y'; deg?: Dim }
/** `hole`: into the face a selector picks; `x`, `y` on that face's plane (a Z face: X and Y), as the command takes them. */
export interface HoleOptions { d: Dim; x: Dim; y: Dim; type?: 'through' | 'blind'; depth?: Dim }
/** `fillet`: on the selected edges; endRadius assigns radii from a to b on one straight open edge or a supported convex 90° circular rim.
 * The rim must join a planar cap to a coaxial cylindrical wall and stop at outward radial planes.
 * Near-equal distinct radii are refused at the existing Studio 1e-9 boundary. Equal numeric radii use the constant path;
 * only a varying endRadius can bind. `keepTopEdge` / `rollOver` opt into cliff rollover past an opposite edge.
 */
export interface FilletOptions { radius: Dim; endRadius?: Dim; keepTopEdge?: boolean; rollOver?: boolean; overflow?: 'auto' | 'none'; cornerSolution?: 'hollow' | 'raised' }
/** `chamfer`: on the edges a selector picks — equal 45° (`distance`), two distances (`distance2`), or distance + bevel angle (`angle` in (0, 90)°). `overflow: 'auto'` consumes narrow adjacent strips/bevels cleanly. */
export interface ChamferOptions { distance: Dim; distance2?: Dim; angle?: number; flip?: boolean; overflow?: 'auto' | 'none' }
/** Total thickness t along du × dv by default. Exact modes accept whole planar quadrilaterals, certified upright single-span circular sectors and two-quarter semicylinders. */
export interface ThickenOptions { t: Dim; side?: 'normal' | 'reverse' | 'both'; mode?: ThickenMode }
/** `sew`: tolerance in mm; omitted or 0 uses the native automatic tolerance. */
export interface SewOptions { tol?: number }
/** `shell`: walls t thick, the faces a selector picks left open (none: a closed hollow). */
export interface ShellOptions { t: Dim }
/** `draft`: taper selected side walls by `angle` degrees along `pull` (default `'z'`). */
export interface DraftOptions {
  angle: Dim;
  angle2?: Dim;
  pull?: AxisName | '-x' | '-y' | '-z' | readonly [number, number, number];
  neutral?: Dim;
  hingeEdge?: string;
}
/** `offsetFace`: move a selected planar face along its outward normal by `distance` mm. */
export interface OffsetFaceOptions { distance: Dim }
/** `linear-pattern`: `count` copies (the original among them) `spacing` apart along an axis, joined into one body. */
export interface LinearPatternOptions { axis?: AxisName; direction?: readonly [number, number, number]; spacing: Dim; count: Dim }
/** Repeat a difference tool on two distinct global axes; each count includes the original cut. */
export interface RectangularFeaturePatternOptions { axis: AxisName; spacing: Dim; count: Dim; axis2: AxisName; spacing2: Dim; count2: Dim }
/** An inline XY region snapshot masks authored reference points; counts include the original cut. */
export interface FillFeaturePatternOptions { region: FillFeaturePatternRegion; anchor: readonly [number, number]; spacing: Dim; count: Dim; spacing2: Dim; count2: Dim; margin?: Dim }
/** Raw authored geometry, a cad-model direct curve's stable object id, or an open 2D sketch node index. */
export type CurveFeaturePatternPath = RawNurbsPath | { readonly objectId: string } | { readonly sketch: number };
/** Fixed-orientation cuts along an open polyline; count includes the original cut (1..64). */
export interface CurveFeaturePatternOptions { path: CurveFeaturePatternPath; spacing: Dim; count: Dim }
/**
 * `circular-pattern`: `count` copies (the original among them) about an axis, joined into one body. About Z they spread
 * over `span` (360, the default: an even full turn) round the axis through (px, py); about X or Y the kernel steps by
 * quarter turns, so the copies are 2 to 4 and no span or axis position is taken.
 */
export interface CircularPatternOptions { axis?: AxisName; axisVector?: readonly [number, number, number]; count: Dim; span?: Dim; px?: Dim; py?: Dim; pz?: Dim }

/** `mirror`: a mirrored copy, joined, across a coordinate plane — yz (across X), xz or xy — through `at` on its axis (0: the origin). */
export interface MirrorOptions { plane: 'yz' | 'xz' | 'xy'; at?: Dim }
/** `scale`: the body scaled uniformly by `factor` about `pivot` (the origin unless given). */
export interface ScaleOptions { factor: Dim; pivot?: readonly [number, number, number] }
/** `split`: the body cut in two across the plane `axis` = at, or with `normal` any plane normal·p = at (x + y = at for [1, 1, 0]: a mitre). */
export type SplitOptions = { axis: AxisName; at: Dim } | { normal: readonly [number, number, number]; at: Dim };

const positive = (name: string, v: number) => { if (!(Number.isFinite(v) && v > 0)) throw refuse('VALUE', `${name} must be a positive number of mm, not ${String(v)}`); return v; };
const finite = (name: string, v: number) => { if (!Number.isFinite(v)) throw refuse('VALUE', `${name} must be a number of mm, not ${String(v)}`); return v; };
const degrees = (name: string, v: number) => { if (!Number.isFinite(v)) throw refuse('VALUE', `${name} must be a number of degrees, not ${String(v)}`); return v; };
const count = (v: number) => { if (!Number.isInteger(v) || v < 2) throw refuse('VALUE', `count must be a whole number of copies, at least 2, not ${String(v)}`); return v; };
const axisName = (v: unknown): AxisName => { if (v !== 'x' && v !== 'y' && v !== 'z') throw refuse('VALUE', `an axis is x, y or z, not ${String(v)}`); return v; };
const tuple3 = (name: string, value: unknown): [number, number, number] => {
  if (!Array.isArray(value) || value.length !== 3) throw refuse('VALUE', `${name} must be [x, y, z]`);
  const component = (k: number): number => {
    const v = value[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw refuse('VALUE', `${name} ${'xyz'[k]} must be a finite number, not ${String(v)}`);
    return v;
  };
  return [component(0), component(1), component(2)];
};
const edgesOf = (edges: readonly string[], verb: string) => { if (!edges.length) throw refuse('SELECTION_EMPTY', `the selector picked no edge to ${verb}`); return edges; };
const sketchData = (s: Sketch) => { if (!(s instanceof Sketch)) throw refuse('VALUE', 'give a finished sketch: sketch(plane)…close(), .rectangle(), .circle() or .polygon()'); return s.data; };

export function boxSpec(o: Resolved<BoxOptions>): FeatureSpec {
  return { command: 'box', values: { w: positive('w', o.w), d: positive('d', o.d), h: positive('h', o.h), x: finite('x', o.x ?? 0), y: finite('y', o.y ?? 0), z: finite('z', o.z ?? 0) } };
}

export function cylinderSpec(o: Resolved<CylinderOptions>): FeatureSpec {
  return { command: 'cylinder', values: { r: positive('r', o.r), h: positive('h', o.h), x: finite('x', o.x ?? 0), y: finite('y', o.y ?? 0), z: finite('z', o.z ?? 0) } };
}

export function extrudeSpec(s: Sketch, o: Resolved<ExtrudeOptions>): FeatureSpec {
  return { command: 'extrude', sketch: sketchData(s), values: { h: positive('h', o.h), draft: degrees('draft', o.draft ?? 0) } };
}

export function thinExtrudeSpec(s: Sketch, o: Resolved<ThinExtrudeOptions>): FeatureSpec {
  const wallSide: ThinWallSide = o.wallSide ?? 'one-side';
  const endCap: ThinEndCap = o.endCap ?? 'miter';
  const extent: ThinExtrudeExtent = o.extent ?? 'blind';
  if (wallSide !== 'one-side' && wallSide !== 'other-side' && wallSide !== 'symmetric') throw refuse('VALUE', `wallSide must be one-side, other-side or symmetric, not ${String(wallSide)}`);
  if (endCap !== 'miter' && endCap !== 'round' && endCap !== 'square') throw refuse('VALUE', `endCap must be miter, round or square, not ${String(endCap)}`);
  if (extent !== 'blind' && extent !== 'symmetric' && extent !== 'two-sided' && extent !== 'to-object') throw refuse('VALUE', `extent must be blind, symmetric, two-sided or to-object, not ${String(extent)}`);
  return {
    command: 'thin-extrude',
    sketch: sketchData(s),
    values: {
      wallThickness: positive('wallThickness', o.wallThickness),
      wallSide,
      endCap,
      extent,
      h: finite('h', o.h),
      ...(o.height2 !== undefined ? { height2: finite('height2', o.height2) } : {}),
      ...(o.from !== undefined ? { from: finite('from', o.from) } : {}),
      ...(o.draft !== undefined ? { draft: degrees('draft', o.draft) } : {}),
      ...(o.draft2 !== undefined ? { draft2: degrees('draft2', o.draft2) } : {}),
      ...(o.op !== undefined ? { op: o.op } : {}),
      ...(o.target !== undefined ? { target: o.target } : {}),
      ...(o.toObject !== undefined ? { toObject: o.toObject } : {}),
    },
  };
}

export function revolveSpec(s: Sketch, o: Resolved<RevolveOptions> = {}): FeatureSpec {
  const axis = o.axis ?? 'y', deg = degrees('deg', o.deg ?? 360);
  if (axis !== 'x' && axis !== 'y') throw refuse('VALUE', `a revolve turns about the sketch's x or y axis, not ${String(axis)}`);
  if (!(deg > 0 && deg <= 360)) throw refuse('VALUE', `deg is more than 0 and at most 360, not ${deg}`);
  return { command: 'revolve', sketch: sketchData(s), values: { axis, deg } };
}

export function holeSpec(face: string, o: Resolved<HoleOptions>): FeatureSpec {
  const requestedType = o.type, type = requestedType === undefined ? (o.depth !== undefined ? 'blind' : 'through') : requestedType;
  if (type !== 'through' && type !== 'blind') throw refuse('VALUE', `a hole's type is through or blind, not ${String(type)}`);
  if (type === 'blind' && o.depth === undefined) throw refuse('VALUE', 'a blind hole needs depth');
  return { command: 'hole', face, values: { type, d: positive('d', o.d), x: finite('x', o.x), y: finite('y', o.y), ...(type === 'blind' ? { depth: positive('depth', o.depth!) } : {}) } };
}

export function filletSpec(edges: readonly string[], o: Resolved<FilletOptions>, picked?: readonly EdgeInfo[], supportsCircular?: (edge: EdgeInfo) => boolean): FeatureSpec {
  const names = edgesOf(edges, 'fillet'), radius = positive('radius', o.radius);
  if (o.keepTopEdge !== undefined && typeof o.keepTopEdge !== 'boolean') throw refuse('VALUE', 'fillet keepTopEdge must be a boolean');
  if (o.rollOver !== undefined && typeof o.rollOver !== 'boolean') throw refuse('VALUE', 'fillet rollOver must be a boolean');
  if (o.overflow !== undefined && o.overflow !== 'auto' && o.overflow !== 'none') throw refuse('VALUE', 'fillet overflow must be "auto" or "none"');
  if (o.cornerSolution !== undefined && o.cornerSolution !== 'hollow' && o.cornerSolution !== 'raised') throw refuse('VALUE', 'fillet cornerSolution must be "hollow" or "raised"');
  const cliff = { ...(o.keepTopEdge ? { keepTopEdge: true } : {}), ...(o.rollOver ? { rollOver: true } : {}), ...(o.overflow === 'auto' ? { overflow: 'auto' as const } : {}), ...(o.cornerSolution ? { cornerSolution: o.cornerSolution } : {}) };
  if (o.endRadius === undefined) return { command: 'fillet', edges: names, values: { radius, ...cliff } };
  const endRadius = finite('endRadius', o.endRadius);
  if (radius < 0.1 || endRadius < 0.1) throw refuse('VALUE', 'explicit fillet endpoint radii must be at least 0.1 mm');
  if (picked?.length !== 1) throw refuse('SELECTION_ONE', 'an endRadius takes exactly one open edge with one name');
  const edge = picked[0];
  if (edge.a.length !== 3 || edge.b.length !== 3 || ![...edge.a, ...edge.b].every(Number.isFinite)
    || edge.a.map(x => Math.round(x * 1e4)).join(',') === edge.b.map(x => Math.round(x * 1e4)).join(',')) throw refuse('VALUE', 'an endRadius takes one open edge with distinct endpoints');
  if (!edge.straight && (names.length !== 1 || !supportsCircular?.(edge)))
    throw refuse('VALUE', 'an endRadius needs a straight open edge or a convex 90° circular rim between radial ends');
  if (names.length !== 1) throw refuse('SELECTION_ONE', 'an endRadius takes exactly one open edge with one name');
  // Preserve the existing Studio command threshold without silently dropping a distinct end radius.
  if (endRadius !== radius && Math.abs(endRadius - radius) <= 1e-9) throw refuse('VALUE', 'distinct fillet endpoint radii must differ by more than 1e-9 mm');
  return { command: 'fillet', edges: names, values: { radius, ...(endRadius !== radius ? { endRadius } : {}), ...cliff } };
}

export function chamferSpec(edges: readonly string[], o: Resolved<ChamferOptions>): FeatureSpec {
  const distance = positive('distance', o.distance);
  if (o.distance2 !== undefined && o.angle !== undefined) throw refuse('VALUE', 'chamfer accepts distance2 or angle, not both');
  const distance2 = o.distance2 !== undefined ? positive('distance2', o.distance2) : undefined;
  let angle: number | undefined;
  if (o.angle !== undefined) {
    angle = finite('angle', o.angle);
    if (!(angle > 0 && angle < 90)) throw refuse('VALUE', 'chamfer angle must be strictly between 0 and 90 degrees');
  }
  if (o.overflow !== undefined && o.overflow !== 'auto' && o.overflow !== 'none') throw refuse('VALUE', 'chamfer overflow must be "auto" or "none"');
  return {
    command: 'chamfer',
    edges: edgesOf(edges, 'chamfer'),
    values: {
      distance,
      ...(distance2 !== undefined ? { distance2 } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(o.flip ? { flip: true } : {}),
      ...(o.overflow === 'auto' ? { overflow: 'auto' as const } : {}),
    },
  };
}

export function cylindricalWrapSpec(face: string, o: Resolved<CylindricalWrapOptions>): FeatureSpec {
  if (![o.u0, o.u1, o.v0, o.v1].every(v => isFiniteNum(v))) throw refuse('VALUE', 'cylindrical wrap bounds must be finite original native UV values');
  if (!(0 < o.u0 && o.u0 < o.u1 && o.u1 < 0.5 && 0 < o.v0 && o.v0 < o.v1 && o.v1 < 1)) throw refuse('VALUE', 'cylindrical wrap needs 0 < u0 < u1 < 0.5 and 0 < v0 < v1 < 1');
  return { command: 'cylindrical-wrap', face, values: { u0: o.u0, u1: o.u1, v0: o.v0, v1: o.v1, height: positive('height', o.height) } };
}

export function shellSpec(open: readonly string[], o: Resolved<ShellOptions>): FeatureSpec {
  return { command: 'shell', faces: open, values: { t: positive('t', o.t) } };
}

export function draftSpec(faces: readonly string[], o: Resolved<DraftOptions>): FeatureSpec {
  if (!faces.length) throw refuse('SELECTION_EMPTY', 'the selector picked no face to draft');
  const angle = degrees('angle', o.angle);
  if (angle === 0 || Math.abs(angle) >= 90) throw refuse('VALUE', `draft angle must be nonzero and within (-90, 90)°, not ${String(o.angle)}`);
  const angle2 = o.angle2 !== undefined ? degrees('angle2', o.angle2) : undefined;
  const pullTuple = Array.isArray(o.pull) ? tuple3('pull', o.pull) : undefined;
  const pullAxis = o.pull === undefined || Array.isArray(o.pull)
    ? undefined
    : (o.pull === 'x' || o.pull === 'y' || o.pull === 'z' || o.pull === '-x' || o.pull === '-y' || o.pull === '-z')
      ? o.pull
      : (() => { throw refuse('VALUE', `draft pull must be x, y, z, -x, -y, -z or [x, y, z], not ${String(o.pull)}`); })();
  const neutral = o.neutral !== undefined ? finite('neutral', o.neutral) : undefined;
  return {
    command: 'draft',
    faces: [...faces],
    values: {
      angle,
      ...(angle2 !== undefined ? { angle2 } : {}),
      ...(pullAxis !== undefined ? { pull: pullAxis } : {}),
      ...(pullTuple !== undefined ? { pullX: pullTuple[0], pullY: pullTuple[1], pullZ: pullTuple[2] } : {}),
      ...(neutral !== undefined ? { neutral } : {}),
      ...(o.hingeEdge !== undefined ? { hingeEdge: o.hingeEdge } : {}),
    },
  };
}

export function offsetFaceSpec(face: string, o: Resolved<OffsetFaceOptions>): FeatureSpec {
  const distance = finite('distance', o.distance);
  if (distance === 0) throw refuse('VALUE', 'offsetFace distance must be nonzero');
  return { command: 'offset-face', face, values: { distance } };
}

/** Capture a whole-surface recipe with its selected geometry mode. */
export function thickenSpec(surface: RawNurbsSurface, o: Resolved<ThickenOptions>): Extract<FeatureSpec, { readonly command: 'thicken' }> {
  const t = positive('t', o.t), { side, mode } = o;
  if (t > 10000) throw refuse('VALUE', 'thicken t must be at most 10000 mm');
  if (side !== undefined && side !== 'normal' && side !== 'reverse' && side !== 'both') throw refuse('VALUE', 'thicken side must be normal, reverse or both');
  if (mode !== undefined && mode !== 'sampled' && mode !== 'exact-planar' && mode !== 'exact-cylinder')
    throw refuse('VALUE', 'thicken mode must be sampled, exact-planar or exact-cylinder');
  return { command: 'thicken', surface: surfaceSnapshot(surface), values: { t, ...(side !== undefined && side !== 'normal' ? { side } : {}),
    ...(mode !== undefined && mode !== 'sampled' ? { mode } : {}) } };
}

/** Copy ordered whole surfaces into one new closed body with the existing native sewing algorithm. */
export function sewSpec(surfaces: readonly RawNurbsSurface[], o: SewOptions = {}): Extract<FeatureSpec, { readonly command: 'sew' }> {
  const tol = o.tol === undefined ? 0 : o.tol;
  if (typeof tol !== 'number' || !Number.isFinite(tol) || tol < 0 || tol > 1) throw refuse('VALUE', 'sew tol must be 0 (automatic) or a positive number at most 1 mm');
  return { command: 'sew', surfaces: surfaceSnapshots(surfaces), values: { tol } };
}

export function booleanSpec(command: BooleanCommand, tool: string): FeatureSpec {
  return { command, tool, values: {} };
}

export function linearPatternSpec(o: Resolved<LinearPatternOptions>): FeatureSpec {
  if (o.direction !== undefined) {
    const [dx, dy, dz] = tuple3('direction', o.direction);
    if (!(Math.hypot(dx, dy, dz) > 1e-9)) throw refuse('VALUE', 'linearPattern direction must not be zero');
    return { command: 'linear-pattern', values: { axis: 'n', dx, dy, dz, spacing: positive('spacing', o.spacing), count: count(o.count) } };
  }
  return { command: 'linear-pattern', values: { axis: axisName(o.axis), spacing: positive('spacing', o.spacing), count: count(o.count) } };
}

export function linearFeaturePatternSpec(o: Resolved<LinearPatternOptions>): FeatureSpec {
  return { command: 'linear-feature-pattern', values: { axis: axisName(o.axis), spacing: positive('spacing', o.spacing), count: count(o.count) } };
}

export function rectangularFeaturePatternSpec(o: Resolved<RectangularFeaturePatternOptions>): FeatureSpec {
  const axis = axisName(o.axis), axis2 = axisName(o.axis2);
  if (axis === axis2) throw refuse('VALUE', 'rectangular feature pattern axes must be distinct');
  if (!Number.isSafeInteger(o.count) || o.count < 1 || !Number.isSafeInteger(o.count2) || o.count2 < 1)
    throw refuse('VALUE', 'rectangular feature pattern counts must be safe whole numbers of at least 1');
  return { command: 'rectangular-feature-pattern', values: { axis, spacing: positive('spacing', o.spacing), count: o.count, axis2, spacing2: positive('spacing2', o.spacing2), count2: o.count2 } };
}

export function fillFeaturePatternSpec(o: Resolved<FillFeaturePatternOptions>): Extract<FeatureSpec, { readonly command: 'fill-feature-pattern' }> {
  const spacing = positive('spacing', o.spacing), spacing2 = positive('spacing2', o.spacing2);
  if (spacing > 10000 || spacing2 > 10000) throw refuse('VALUE', 'fill cut pattern spacing must be at most 10000 mm');
  if (!Number.isSafeInteger(o.count) || o.count < 1 || o.count > 64 || !Number.isSafeInteger(o.count2) || o.count2 < 1 || o.count2 > 64 || o.count * o.count2 > 64) throw refuse('VALUE', 'fill cut pattern needs at most 64 candidate cells, with each count from 1 to 64');
  let margin: number | undefined;
  if (o.margin !== undefined) {
    margin = finite('margin', o.margin);
    if (margin < 0 || margin > 10000) throw refuse('VALUE', 'fill cut pattern margin must be between 0 and 10000 mm');
  }
  const snapshot = fillCutSnapshot(o.region, o.anchor, (_code, message) => { throw refuse('VALUE', message); });
  return { command: 'fill-feature-pattern', ...snapshot, values: { spacing, count: o.count, spacing2, count2: o.count2, ...(margin !== undefined ? { margin } : {}) } };
}

export function curveFeaturePatternSpec(o: Resolved<CurveFeaturePatternOptions>): FeatureSpec {
  const spacing = positive('spacing', o.spacing);
  if (spacing > 10000) throw refuse('VALUE', 'path cut pattern spacing must be at most 10000 mm');
  if (!Number.isSafeInteger(o.count) || o.count < 1 || o.count > 64) throw refuse('VALUE', 'path cut pattern count must be a whole number from 1 to 64, including the original cut');
  return { command: 'curve-feature-pattern', path: o.path, values: { spacing, count: o.count } };
}

export function circularPatternSpec(o: Resolved<CircularPatternOptions>): FeatureSpec {
  const n = count(o.count), span = degrees('span', o.span ?? 360);
  if (n > 36) throw refuse('VALUE', `circularPattern count must be from 2 to 36, not ${n}`);
  if (!(span > 0 && span <= 360)) throw refuse('VALUE', `span is more than 0 and at most 360, not ${span}`);
  const px = finite('px', o.px ?? 0), py = finite('py', o.py ?? 0), pz = o.pz !== undefined ? finite('pz', o.pz) : undefined;
  if (o.axisVector !== undefined) {
    const [ax, ay, az] = tuple3('axisVector', o.axisVector);
    if (!(Math.hypot(ax, ay, az) > 1e-9)) throw refuse('VALUE', 'circularPattern axisVector must not be zero');
    return { command: 'circular-pattern', values: { axis: 'n', ax, ay, az, count: n, span, px, py, ...(pz !== undefined ? { pz } : {}) } };
  }
  const axis = axisName(o.axis ?? 'z');
  return { command: 'circular-pattern', values: { axis, count: n, span, px, py, ...(pz !== undefined ? { pz } : {}) } };
}

export function moveSpec(offset: readonly [number, number, number]): FeatureSpec {
  const [x, y, z] = tuple3('offset', offset);
  return { command: 'move', values: { x, y, z } };
}

/** A turn about an axis through the origin (a Location's). */
export function rotateSpec(axis: AxisName, angle: number): FeatureSpec {
  return { command: 'rotate', values: { axis: axisName(axis), angle: degrees('angle', angle), px: 0, py: 0, pz: 0 } };
}

export function mirrorSpec(o: Resolved<MirrorOptions>): FeatureSpec {
  if (o.plane !== 'yz' && o.plane !== 'xz' && o.plane !== 'xy') throw refuse('VALUE', `a mirror plane is yz, xz or xy, not ${String(o.plane)}`);
  return { command: 'mirror', values: { plane: o.plane, at: finite('at', o.at ?? 0) } };
}

/** A uniform scale about a pivot (the origin unless given, in both cores: the studio's own default, the body's centre, is not taken). */
export function scaleSpec(o: Resolved<ScaleOptions>): FeatureSpec {
  const p = tuple3('pivot', o.pivot === undefined ? [0, 0, 0] : o.pivot);
  if (!(Number.isFinite(o.factor) && o.factor > 0)) throw refuse('VALUE', `factor must be a positive number, not ${String(o.factor)}`);
  return { command: 'scale', values: { factor: o.factor, px: finite('pivot x', p[0]), py: finite('pivot y', p[1]), pz: finite('pivot z', p[2]) } };
}

export function splitSpec(o: Resolved<SplitOptions>): FeatureSpec {
  const at = finite('at', o.at);
  if ('normal' in o) {
    const [nx, ny, nz] = tuple3('normal', o.normal);
    if (!(Math.hypot(nx, ny, nz) > 1e-9)) throw refuse('VALUE', 'a split plane\'s normal must not be zero');
    return { command: 'split', values: { axis: 'n', nx, ny, nz, at } };
  }
  return { command: 'split', values: { axis: axisName(o.axis), at } };
}

/** A studio command's spec: each value a finite number or a string, by the command's own names (its checks are its own). */
export function studioSpec(command: StudioCommand, values: Readonly<Record<string, number | string | undefined>>): FeatureSpec {
  const out: Record<string, number | string> = {};
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) continue;
    if (typeof v === 'number' ? !Number.isFinite(v) : typeof v !== 'string') throw refuse('VALUE', `${command}'s ${k} is a number or a word, not ${String(v)}`);
    out[k] = v;
  }
  return { command, values: out };
}
