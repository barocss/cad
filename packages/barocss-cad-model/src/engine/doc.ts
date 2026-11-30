import type { RevolveAxisRef } from './revolveAxis';
import { splitOutputNodesProblem } from './splitOutput';
import type { PocketFloorBinding } from './pocketFloor';
import type { FillFeaturePatternRegion, CurveFeaturePatternPath, ThickenOptions } from '@barocss/cad/api';
import { flattenShopView, resolveShopTree } from './shopRows';
import { refusal } from './refusal';
import { CadNumericPolicy, CadPartLimits } from '@barocss/cad';
import { fontSourceError, type FontSource } from './font/source';
// The studio document: plain data, one node per feature. Every command appends or edits nodes; the
// worker evaluates it on the kernel's B-rep part model (a node is feature `id`, see part.ts and ids.ts).

import type { BoundConstraint3D } from '../frames/sketch3d';
import type { RobotSettings } from '../robot/joints';
import type { BendTable, LoftInput, LoftSectionFrame } from '@barocss/cad';
import type { Brief } from './schema/brief';
import type { QuestionLog } from './schema/questions';
import type { ReferenceSet } from './schema/references';
import type { DraftSet } from './schema/drafts';
import type { Interfaces } from '../team/parts';
import type { EcrLog } from '../team/ecr';
import type { BaselineLog } from '../team/baseline';
import type { BeadOwnership } from '../frames/beadOwnership';
import type { BearingHousingRef } from './bearingContext';
export type { BearingHousingRef } from './bearingContext';

export type Axis = 'x' | 'y' | 'z';
export type Dim = number | { parameter: string };
/** A loft section: a legacy height or an explicit world-mm frame, never both. */
export type LoftSection = { sketch: number } & ({ z: Dim; frame?: never } | { frame: LoftSectionFrame; z?: never });
/** A cam's motion laws (R12c.6a, D160): closed forms, the kernel's. */
export type CamLawName = 'uniform' | 'harmonic' | 'cycloidal' | 'polynomial-345' | 'modified-trapezoid';
/**
 * What a frame follows (FRf, O121; FRf2, O125): a skeleton or a sketch of this document by index, or a placed part's
 * sketch by its stable feature id — `revision` the part's A7 revision when the person linked it (its staleness).
 */
export type FrameFollows = { skeleton: number } | { sketch: number } | { part: string; sketch: string; revision?: string };
/** The local feature a frame follows (a skeleton or sketch of this document), or null for a placed part's sketch. */
export const followsIndex = (f: FrameFollows): number | null => 'part' in f ? null : 'skeleton' in f ? f.skeleton : f.sketch;
/** A member's section (FR1, D123): the kernel's kinds with their dimensions, or a closed sketch by its node. */
export type MemberSection =
  | { kind: 'rect-tube'; width: Dim; height: Dim; wall: Dim; outerRadius: Dim; innerRadius?: Dim }
  | { kind: 'round-tube'; diameter: Dim; wall: Dim }
  | { kind: 'angle'; legX: Dim; legY: Dim; thickness: Dim; rootRadius: Dim; toeRadius: Dim }
  | { kind: 'channel'; height: Dim; width: Dim; web: Dim; flange: Dim; rootRadius: Dim; toeRadius?: Dim; flangeSlope?: Dim }
  | { kind: 'i-beam'; height: Dim; width: Dim; web: Dim; flange: Dim; rootRadius: Dim; toeRadius: Dim; flangeSlope: Dim }
  | { kind: 'tslot'; size: Dim; cells: 1 | 2; openSlots?: number; opening: Dim; lip: Dim; undercut: Dim; depth: Dim; bore: Dim }
  | { kind: 'sketch'; sketch: number }
  /** FRc (O117): a row of the document's section library (`frames.sections`) by its id — resolved before the kernel. */
  | { kind: 'library'; id: string };
/** A section given by its dimensions: what a library row holds (FRc). */
export type InlineSection = Exclude<MemberSection, { kind: 'sketch' } | { kind: 'library' }>;
/** A row of the user's section library (FRc, O117): an id, a name, the section, and where its sizes come from — a source, or flagged as an estimate. */
export interface FrameSectionRow { id: string; name?: string; section: InlineSection; source?: string; estimate?: true }
/**
 * A frame's corners (FR3a, D125; the kernel's `corners`): where exactly two members end at a point, `default` (mitre when
 * left out) finishes them — mitre, butt or none — and `at` sets a point apart (`through`: the member running on at a butt).
 */
/** FRk5 cutter dimensions; offset is mm along cross(through axis, branch inward). */
export type FrameNotch = { kind: 'holesaw'; diameter: Dim; offset?: Dim } | { kind: 'v'; depth: Dim; angle: Dim };
export interface FrameCorners {
  /** Full joint clearance in mm; a per-point zero overrides this default. */
  gap?: Dim;
  default?: 'mitre' | 'butt' | 'none';
  /** Three or more members ending at a point (FR3b, D126): an ordered trim (`order`) or left square (`none`, the default). */
  multi?: 'order' | 'none';
  /** Members ending on another's length (T-joints, FR3b): butted on its face, coped to its envelope, or left (`none`, the default). */
  tee?: 'butt' | 'cope' | 'none';
  at?: { point: number; kind: 'mitre' | 'butt' | 'cope' | 'order' | 'none'; through?: number; trim?: 'face' | 'envelope'; order?: number[]; gap?: Dim; notch?: FrameNotch }[];
}
/** A member's end trimmed to a plane or an earlier body (FR3b, D126; the kernel's `trims`). */
export type FrameTrim = { member: number; end: 'start' | 'end' } & ({ plane: { origin: [number, number, number]; normal: [number, number, number] } } | { body: BodyRef });
/** One member of a frame set apart (FR2, D124): its own section, anchor, offset, roll or mirror. */
export interface FrameOverride { member: number; section?: MemberSection; anchor?: FrameAnchor; offset?: [Dim, Dim]; roll?: number; mirror?: boolean }
export type FrameAnchor = 'centroid' | 'origin' | 'bottom-left' | 'bottom' | 'bottom-right' | 'left' | 'center' | 'right' | 'top-left' | 'top' | 'top-right';
/** `part<k>`: solid k of an imported STEP file that holds several (see the import node's `solids`). */
export type Side = 'solid' | 'negative' | 'positive' | 'instance1' | 'instance2' | 'instance3' | `part${number}`;
export interface BodyRef { node: number; side: Side }
export interface FaceEndExtrudeNode {
  kind: 'face-end-extrude';
  sketch: number;
  target: { body: BodyRef; feature: string; face: string };
}

/** Where a sketch lies (see sketch/plane.ts); none: the XY plane at Z 0. */
/** A stock row (CNC7b): a block's three sides, or a bar's diameter (and the longest length it comes in), with its source (the shop's own, a page …). */
export type StockRow = { id: string; kind: 'block'; size: [number, number, number]; source: string } | { id: string; kind: 'bar'; diameter: number; maxLength?: number; source: string };
/** A frame stock row (FRb, O116): a length bars come in, how many if limited, the section it is (a cut list's section text; unset: any), with its source. */
export interface FrameStockRow { id: string; length: number; count?: number; section?: string; source: string }
export interface RegionExtrudeNode {
  kind: 'region-extrude';
  sketch: number;
  sourceFeature: string;
  plane: DocPlane;
  height: Dim;
  boundary: { side: string; ends: [[number, number], [number, number]] }[];
}
export interface DocPlane { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number] }
/** A standalone solid from a scalar run. Size is em height; tolerance is an explicit chord-error bound. */
export interface TextNode { kind: 'text'; text: string; font: FontSource; size: Dim; height: Dim; tolerance: number; tracking?: Dim; plane?: DocPlane }
/** Bounded +Z cap text modifier. The kernel derives the current top level from the selected parent face. */
export interface TextReliefNode { kind: 'text-relief'; parent: BodyRef; faces: [string]; text: string; font: FontSource; size: Dim; at: [Dim, Dim]; depth: Dim; mode: 'emboss' | 'engrave'; tolerance: number; tracking?: Dim }

function textRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function textDimension(value: unknown, parameters: Readonly<Record<string, number>>): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= CadPartLimits.length ? value : null;
  if (!textRecord(value) || Object.keys(value).length !== 1 || typeof value.parameter !== 'string' || !Object.hasOwn(parameters, value.parameter)) return null;
  const resolved = parameters[value.parameter];
  return typeof resolved === 'number' && Number.isFinite(resolved) && Math.abs(resolved) <= CadPartLimits.length ? resolved : null;
}
function textVector(value: unknown, bound: boolean): value is [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) return false;
  for (let i = 0; i < 3; i++) if (typeof value[i] !== 'number' || !Number.isFinite(value[i]) || bound && Math.abs(value[i]) > CadPartLimits.length) return false;
  return true;
}
function textSourceProblem(input: Record<string, unknown>, label: string): string | null {
  if (typeof input.text !== 'string' || input.text.length > 512 || !input.text.trim()) return `${label}: a nonempty printable scalar run of at most 256 scalars is required.`;
  let count = 0;
  for (const scalar of input.text) {
    const code = scalar.codePointAt(0)!;
    if (++count > 256 || code >= 0xd800 && code <= 0xdfff || code < 0x20 || code >= 0x7f && code <= 0x9f) return `${label}: only 1 to 256 printable Unicode scalars are accepted.`;
  }
  const sourceProblem = fontSourceError(input.font);
  if (sourceProblem) return `${label}: ${sourceProblem}`;
  return null;
}
function textSizingProblem(input: Record<string, unknown>, parameters: Readonly<Record<string, number>>, size: number, label: string): string | null {
  if (typeof input.tolerance !== 'number' || !Number.isFinite(input.tolerance) || input.tolerance < CadNumericPolicy.linearTolerance || input.tolerance > size / 8) return `${label}: tolerance must be at least the CAD linear floor and at most one eighth of the em size.`;
  if (input.tracking !== undefined && textDimension(input.tracking, parameters) === null) return `${label}: tracking must resolve to a finite native length.`;
  return null;
}
/** Current text-node admission only; no missing fields are filled and no source data is rewritten. */
export function textNodeProblem(input: unknown, parameters: Readonly<Record<string, number>>): string | null {
  if (!textRecord(input) || input.kind !== 'text') return 'Text solid: a text recipe object is required.';
  const allowed = new Set(['kind', 'text', 'font', 'size', 'height', 'tolerance', 'tracking', 'plane', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `Text solid: unknown field ${key}.`;
  const sourceProblem = textSourceProblem(input, 'Text solid');
  if (sourceProblem) return sourceProblem;
  const size = textDimension(input.size, parameters), height = textDimension(input.height, parameters);
  if (size === null || size <= 0 || height === null || height <= 0) return 'Text solid: size and height must resolve to positive native lengths.';
  const sizingProblem = textSizingProblem(input, parameters, size, 'Text solid');
  if (sizingProblem) return sizingProblem;
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Text solid: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Text solid: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Text solid: bought must be boolean.';
  if (input.plane !== undefined) {
    const p = input.plane;
    if (!textRecord(p) || Object.keys(p).sort().join(',') !== 'normal,origin,xAxis' || !textVector(p.origin, true) || !textVector(p.normal, false) || !textVector(p.xAxis, false)) return 'Text solid: plane must contain finite origin, normal and xAxis vectors.';
    const n = Math.hypot(...p.normal), x = Math.hypot(...p.xAxis);
    if (!Number.isFinite(n) || !Number.isFinite(x) || n <= 1e-12 || x <= 1e-12) return 'Text solid: plane directions must be nonzero and representable.';
    const product = p.normal[0] / n * (p.xAxis[0] / x) + p.normal[1] / n * (p.xAxis[1] / x) + p.normal[2] / n * (p.xAxis[2] / x);
    if (Math.abs(product) > 1e-9) return 'Text solid: plane xAxis must be perpendicular to its normal.';
  }
  return null;
}
function reliefSignatureProblem(value: unknown): boolean {
  if (!textRecord(value)) return true;
  for (const key of Object.keys(value)) if (key !== 'k' && key !== 'p' && key !== 'd' && key !== 's' && key !== 'r' && key !== 'n') return true;
  if (value.k !== 'plane' || !textVector(value.p, true) || !textVector(value.d, false) || Math.hypot(...value.d) <= 1e-12 || !Number.isFinite(Math.hypot(...value.d))) return true;
  if (typeof value.s !== 'number' || !Number.isFinite(value.s) || value.s < 0) return true;
  if (value.r !== undefined && (typeof value.r !== 'number' || !Number.isFinite(value.r) || value.r < 0)) return true;
  return value.n !== undefined && value.n !== 1;
}
/** Structural admission only. An omitted selected-face signature is refused later at native expansion. */
export function textReliefNodeProblem(input: unknown, parameters: Readonly<Record<string, number>>): string | null {
  if (!textRecord(input) || input.kind !== 'text-relief') return 'Text relief: a text recipe modifier is required.';
  const allowed = new Set(['kind', 'parent', 'faces', 'text', 'font', 'size', 'at', 'depth', 'mode', 'tolerance', 'tracking', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `Text relief: unknown field ${key}.`;
  const sourceProblem = textSourceProblem(input, 'Text relief');
  if (sourceProblem) return sourceProblem;
  const size = textDimension(input.size, parameters), depth = textDimension(input.depth, parameters);
  if (size === null || size <= 0 || depth === null || depth <= 0) return 'Text relief: size and depth must resolve to positive native lengths.';
  const sizingProblem = textSizingProblem(input, parameters, size, 'Text relief');
  if (sizingProblem) return sizingProblem;
  if (!Array.isArray(input.at) || input.at.length !== 2 || textDimension(input.at[0], parameters) === null || textDimension(input.at[1], parameters) === null) return 'Text relief: at must contain two finite native dimensions.';
  const parent = input.parent;
  if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || !Number.isSafeInteger(parent.node) || (parent.node as number) < 0 || typeof parent.side !== 'string' || !/^(solid|negative|positive|instance[123]|part(0|[1-9]\d*))$/.test(parent.side)) return 'Text relief: a valid parent body reference is required.';
  if (!Array.isArray(input.faces) || input.faces.length !== 1 || typeof input.faces[0] !== 'string' || !input.faces[0].trim() || input.faces[0].includes('+') || input.faces[0].includes('\0')) return 'Text relief: exactly one unmerged persistent face name is required.';
  if (input.mode !== 'emboss' && input.mode !== 'engrave') return 'Text relief: mode must be emboss or engrave.';
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Text relief: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Text relief: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Text relief: bought must be boolean.';
  if (input.held !== undefined && typeof input.held !== 'string') return 'Text relief: held must be a string.';
  if (input.rematched !== undefined) {
    if (!textRecord(input.rematched)) return 'Text relief: rematched values must be persistent names.';
    for (const name of Object.values(input.rematched)) if (typeof name !== 'string') return 'Text relief: rematched values must be persistent names.';
  }
  if (input.sigs !== undefined) {
    if (!textRecord(input.sigs)) return 'Text relief: sigs must be a signature record.';
    for (const signature of Object.values(input.sigs)) if (reliefSignatureProblem(signature)) return 'Text relief: face signatures must be individual finite plane signatures.';
  }
  return null;
}
/** One side of a band surface: a body and its kernel edge names, in pick order. */
export interface BandSide { parent: BodyRef; edges: string[] }
export const BAND_MAX_EDGES = 32;
/**
 * Structural admission of a band-surface node (B2): known fields, two earlier visible bodies, bounded edge-name lists with
 * no name on both sides. The kernel proves the chains. Thickening is refused until exact thicken (#2258).
 */
export function bandSurfaceNodeProblem(input: unknown, nodes: readonly ModelNode[], parameters: Readonly<Record<string, number>>): string | null {
  void parameters;
  if (!textRecord(input) || input.kind !== 'band-surface') return 'Band surface: a band-surface node is required.';
  if (input.thickness !== undefined || input.side !== undefined) return 'Band surface: band thickening waits on exact thicken (#2258).';
  const allowed = new Set(['kind', 'version', 'a', 'b', 'flip', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `Band surface: unknown field ${key}.`;
  if (input.version !== 1) return 'Band surface: version must be 1.';
  if (input.flip !== undefined && input.flip !== true) return 'Band surface: flip, when present, must be true.';
  const leaves = leafBodies(nodes), seen = new Set<string>();
  for (const key of ['a', 'b'] as const) {
    const side = input[key], label = `side ${key.toUpperCase()}`;
    if (!textRecord(side) || Object.keys(side).sort().join(',') !== 'edges,parent') return `Band surface: ${label} needs a parent body and edges.`;
    const parent = side.parent;
    if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || !Number.isSafeInteger(parent.node) || (parent.node as number) < 0 || typeof parent.side !== 'string') return `Band surface: ${label} needs a body reference.`;
    if (!leaves.some(l => l.node === parent.node && l.side === parent.side)) return `Band surface: ${label} is not a visible body (feature ${String(parent.node)}).`;
    const edges = side.edges;
    if (!Array.isArray(edges) || edges.length < 1 || edges.length > BAND_MAX_EDGES) return `Band surface: ${label} needs 1 to ${BAND_MAX_EDGES} edge names.`;
    for (const name of edges) {
      if (typeof name !== 'string' || !name.trim() || name.includes('+') || name.includes('\0')) return `Band surface: ${label} needs exact individual edge names.`;
      if (seen.has(name)) return `Band surface: the edge "${name}" is named twice (a name may stand on one side only, once).`;
      seen.add(name);
    }
  }
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Band surface: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Band surface: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Band surface: bought must be boolean.';
  if (input.held !== undefined && typeof input.held !== 'string') return 'Band surface: held must be a string.';
  if (input.rematched !== undefined && (!textRecord(input.rematched) || Object.values(input.rematched).some(x => typeof x !== 'string'))) return 'Band surface: rematched values must be persistent names.';
  if (input.sigs !== undefined && !textRecord(input.sigs)) return 'Band surface: sigs must be a signature record.';
  return null;
}
/** One rectangle on the original +Y wall's first native quarter; outward height must equal the source radius. */
export interface CylindricalWrapNode { kind: 'cylindrical-wrap'; parent: BodyRef; faces: [string]; rectangle: { u: [number, number]; v: [number, number] }; height: Dim }
/** Structural admission; the kernel proves source identity, native margins and fixed radial height. */
export function cylindricalWrapNodeProblem(input: unknown, parameters: Readonly<Record<string, number>>): string | null {
  if (!textRecord(input) || input.kind !== 'cylindrical-wrap') return 'Cylindrical wrap: a rectangle modifier is required.';
  const allowed = new Set(['kind', 'parent', 'faces', 'rectangle', 'height', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `Cylindrical wrap: unknown field ${key}.`;
  const parent = input.parent;
  if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || !Number.isSafeInteger(parent.node) || (parent.node as number) < 0 || parent.side !== 'solid') return 'Cylindrical wrap: one solid parent is required.';
  if (!Array.isArray(input.faces) || input.faces.length !== 1 || typeof input.faces[0] !== 'string' || !input.faces[0].trim() || input.faces[0].includes('+') || input.faces[0].includes('\0')) return 'Cylindrical wrap: one exact individual face name is required.';
  const r = input.rectangle;
  if (!textRecord(r) || Object.keys(r).sort().join(',') !== 'u,v' || !Array.isArray(r.u) || !Array.isArray(r.v) || r.u.length !== 2 || r.v.length !== 2 || [...r.u, ...r.v].some(x => typeof x !== 'number' || !Number.isFinite(x))) return 'Cylindrical wrap: rectangle needs finite native u and v intervals.';
  if (!(0 < r.u[0] && r.u[0] < r.u[1] && r.u[1] < 0.5 && 0 < r.v[0] && r.v[0] < r.v[1] && r.v[1] < 1)) return 'Cylindrical wrap: require 0 < u0 < u1 < 0.5 and 0 < v0 < v1 < 1.';
  const h = textDimension(input.height, parameters);
  if (h === null || h <= 0) return 'Cylindrical wrap: height must resolve to a positive native length equal to the source radius.';
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return 'Cylindrical wrap: the authored feature id is invalid.';
  if (input.suppressed !== undefined && input.suppressed !== true) return 'Cylindrical wrap: suppressed, when present, must be true.';
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return 'Cylindrical wrap: bought must be boolean.';
  if (input.held !== undefined && typeof input.held !== 'string') return 'Cylindrical wrap: held must be a string.';
  if (input.rematched !== undefined && (!textRecord(input.rematched) || Object.values(input.rematched).some(x => typeof x !== 'string'))) return 'Cylindrical wrap: rematched values must be persistent names.';
  if (input.sigs !== undefined) {
    if (!textRecord(input.sigs)) return 'Cylindrical wrap: sigs must be a signature record.';
    for (const sig of Object.values(input.sigs)) if (!textRecord(sig) || Object.keys(sig).some(key => !['k', 'p', 'd', 's', 'r', 'n'].includes(key)) || sig.d !== undefined && !textVector(sig.d, false) || sig.k !== 'curved' || !textVector(sig.p, true) || typeof sig.s !== 'number' || !Number.isFinite(sig.s) || sig.s <= 0 || typeof sig.r !== 'number' || !Number.isFinite(sig.r) || sig.r <= 0 || sig.n !== undefined && sig.n !== 1) return 'Cylindrical wrap: an individual curved-face signature is required.';
  }
  return null;
}
/** Signed offset of one exact face on an existing solid. */
export interface OffsetPlaneRef {
  body: BodyRef;
  feature: string;
  face: string;
  normal: [number, number, number];
  localAnchor: [number, number, number];
  localSupport: number;
}
export type OffsetFaceNode = { kind: 'offset-face'; parent: BodyRef; faces: [string] } &
  ({ distance: number; target?: never } | { target: OffsetPlaneRef; distance?: never });
export type ReplaceFaceNode = { kind: 'replace-face'; parent: BodyRef; faces: [string]; target: OffsetPlaneRef };
export type DeleteFaceNode = { kind: 'delete-face'; parent: BodyRef; faces: [string] };

/** Check the authored recipe before capture or geometry evaluation. */
export function offsetFaceNodeProblem(input: unknown, index: number): string | null {
  return faceEditNodeProblem(input, index, 'offset-face');
}

function faceEditNodeProblem(input: unknown, index: number, kind: 'offset-face' | 'replace-face'): string | null {
  const label = kind === 'offset-face' ? 'Offset face' : 'Replace face';
  if (!textRecord(input) || input.kind !== kind) return kind === 'offset-face'
    ? 'Offset face: an offset recipe is required.' : 'Replace face: a replacement recipe is required.';
  const allowed = new Set(['kind', 'parent', 'faces', 'target', ...(kind === 'offset-face' ? ['distance'] : []), ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) return `${label}: unknown field ${key}.`;
  const parent = input.parent;
  if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || parent.side !== 'solid' ||
      typeof parent.node !== 'number' || !Number.isSafeInteger(parent.node) || parent.node < 0 || parent.node >= index) {
    return `${label}: a preceding solid parent is required.`;
  }
  const face = Array.isArray(input.faces) && input.faces.length === 1 ? input.faces[0] : undefined;
  if (typeof face !== 'string' || !face.trim() || face.includes('+') || face.includes('\0')) return `${label}: one exact individual face name is required.`;
  if (kind === 'replace-face' && !Object.hasOwn(input, 'target')) return 'Replace face: a reference plane is required.';
  if (Object.hasOwn(input, 'target')) {
    const target = input.target;
    if (Object.hasOwn(input, 'distance') || !textRecord(target) ||
        Object.keys(target).sort().join(',') !== 'body,face,feature,localAnchor,localSupport,normal') {
      return `${label}: give one reference plane or one signed distance.`;
    }
    const body = target.body;
    if (!textRecord(body) || Object.keys(body).sort().join(',') !== 'node,side' || body.side !== 'solid' ||
        typeof body.node !== 'number' || !Number.isSafeInteger(body.node) || body.node < 0 || body.node >= index || body.node === parent.node ||
        typeof target.feature !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(target.feature) ||
        typeof target.face !== 'string' || !target.face.trim() || /[+\0]|#\d+$/.test(target.face) ||
        !textVector(target.normal, false) || Math.abs(Math.hypot(...target.normal) - 1) > 1e-8 ||
        !textVector(target.localAnchor, false) || typeof target.localSupport !== 'number' || !Number.isFinite(target.localSupport)) {
      return `${label}: pick one persistent planar face of a different preceding solid.`;
    }
  } else if (typeof input.distance !== 'number' || !Number.isFinite(input.distance) || input.distance === 0 || Math.abs(input.distance) > CadPartLimits.length) {
    return `${label}: distance must be a finite nonzero native length.`;
  }
  if (input.id !== undefined && (typeof input.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(input.id))) return `${label}: the authored feature id is invalid.`;
  if (input.suppressed !== undefined && input.suppressed !== true) return `${label}: suppressed, when present, must be true.`;
  if (input.bought !== undefined && typeof input.bought !== 'boolean') return `${label}: bought must be boolean.`;
  if (input.held !== undefined && typeof input.held !== 'string') return `${label}: held must be a string.`;
  if (input.rematched !== undefined && (!textRecord(input.rematched) || Object.keys(input.rematched).length)) return `${label}: the original face name is required.`;
  if (input.sigs !== undefined) {
    const sigs = input.sigs;
    if (!textRecord(sigs) || Object.keys(sigs).length !== 1 || !Object.hasOwn(sigs, face)) return `${label}: the signature must describe the selected face.`;
    const sig = sigs[face];
    if (!textRecord(sig) || !textVector(sig.p, true) || typeof sig.s !== 'number' || !Number.isFinite(sig.s) || sig.s <= 0
      || sig.n !== undefined && sig.n !== 1) return `${label}: an individual face signature is required.`;
    if (kind === 'offset-face' && input.target === undefined && sig.k === 'curved') {
      if (Object.keys(sig).some(key => !['k', 'p', 'r', 's', 'n'].includes(key)) || typeof sig.r !== 'number'
        || !Number.isFinite(sig.r) || sig.r <= 0) return 'Offset face: a cylindrical wall signature is required.';
    } else if (Object.keys(sig).some(key => !['k', 'p', 'd', 's', 'n'].includes(key)) || sig.k !== 'plane'
      || !textVector(sig.d, false) || Math.abs(Math.hypot(...sig.d) - 1) > 1e-8) {
      return `${label}: an individual planar face signature is required.`;
    }
  }
  return null;
}

function straightPolygonExtrusionPointCount(nodes: readonly unknown[], parent: unknown): number | undefined {
  if (!textRecord(parent) || parent.kind !== 'extrude' || (parent.draft !== undefined && parent.draft !== 0) ||
      !Number.isSafeInteger(parent.sketch) || typeof parent.sketch !== 'number' || parent.sketch < 0) return;
  const sketch = nodes[parent.sketch];
  if (textRecord(sketch) && sketch.kind === 'sketch' && sketch.profile === 'polygon' && Array.isArray(sketch.points))
    return sketch.points.length;
}

/** Authored hexagonal source for the direct wall offset. Native admission checks the evaluated solid. */
export function isStraightHexagonalExtrusion(nodes: readonly unknown[], parent: unknown): boolean {
  return straightPolygonExtrusionPointCount(nodes, parent) === 6;
}

/** Authored polygon source for Replace face. The separate rectangular path handles rectangle sketches. */
export function isStraightPolygonReplacementSource(nodes: readonly unknown[], parent: unknown): boolean {
  const count = straightPolygonExtrusionPointCount(nodes, parent);
  return count !== undefined && count >= 3 && count <= CadPartLimits.points;
}

/** Original uncut polygon stock for a native signed wall offset. */
export function isStraightPolygonOffsetSource(nodes: readonly unknown[], parent: unknown): boolean {
  return textRecord(parent) && parent.cutDepth === undefined && isStraightPolygonReplacementSource(nodes, parent);
}

function precedingSolidIndex(parent: unknown, index: number): number | undefined {
  if (textRecord(parent) && parent.side === 'solid' && typeof parent.node === 'number' &&
      Number.isSafeInteger(parent.node) && parent.node >= 0 && parent.node < index) return parent.node;
}

function precedingSolidParent(node: Record<string, unknown>, index: number): number | undefined {
  return precedingSolidIndex(node.parent, index);
}

function throughHoleStockIndex(nodes: readonly unknown[], index: number): number | undefined {
  const hole = nodes[index];
  if (!textRecord(hole) || hole.kind !== 'hole' || (hole.axis !== undefined && hole.axis !== 'z') ||
      hole.depth !== undefined || hole.pattern !== undefined || hole.countersink !== undefined || hole.csk !== undefined ||
      hole.thread !== undefined) return;
  return precedingSolidParent(hole, index);
}

function throughHoleStockProfile(nodes: readonly unknown[], index: number): unknown {
  const stockIndex = throughHoleStockIndex(nodes, index);
  if (stockIndex === undefined) return;
  const stock = nodes[stockIndex];
  if (!textRecord(stock) || stock.kind !== 'extrude' || (stock.draft !== undefined && stock.draft !== 0) ||
      typeof stock.sketch !== 'number' || !Number.isSafeInteger(stock.sketch) || stock.sketch < 0 || stock.sketch >= stockIndex) return;
  const sketch = nodes[stock.sketch];
  if (textRecord(sketch) && sketch.kind === 'sketch') return sketch.profile;
}

/** Authored rectangular plate with one straight through bore. The kernel verifies its current geometry. */
export function isBoredPlateHole(nodes: readonly unknown[], index: number): boolean {
  return throughHoleStockProfile(nodes, index) === 'rectangle';
}

function isTwoBorePlate(nodes: readonly unknown[], index: number): boolean {
  const stockIndex = throughHoleStockIndex(nodes, index);
  return stockIndex !== undefined && isBoredPlateHole(nodes, stockIndex);
}

/** Authored rectangular plate with one or two straight through bores. The kernel verifies both trims. */
export function isBoredPlateReplacementSource(nodes: readonly unknown[], index: number): boolean {
  return isBoredPlateHole(nodes, index) || isTwoBorePlate(nodes, index);
}

/** Authored cylindrical extrusion with one straight through bore. The kernel verifies both supports. */
export function isAnnularReplacementSource(nodes: readonly unknown[], index: number): boolean {
  return throughHoleStockProfile(nodes, index) === 'circle';
}

/** One original upright coaxial tube; the native annular proof remains the geometry authority. */
export function isAnnularCapOffsetSource(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>> = {}): boolean {
  if (!isAnnularReplacementSource(nodes, index)) return false;
  const stockIndex = throughHoleStockIndex(nodes, index)!, hole = nodes[index], stock = nodes[stockIndex];
  if (!textRecord(hole) || !textRecord(stock) || hole.suppressed || hole.held || stock.suppressed || stock.held
    || stock.cutDepth !== undefined || typeof stock.sketch !== 'number') return false;
  const circle = nodes[stock.sketch], height = textDimension(stock.height, parameters);
  if (!textRecord(circle) || circle.kind !== 'sketch' || circle.profile !== 'circle' || circle.suppressed || circle.held
    || circle.plane !== undefined || circle.on !== undefined || circle.association !== undefined
    || circle.holes !== undefined || circle.regions !== undefined || height === null || height <= 0
    || ![hole, stock, circle].every(source => typeof source.id === 'string'
      && nodes.filter(candidate => textRecord(candidate) && candidate.id === source.id).length === 1)
    || (hole.face !== undefined && hole.face !== `${stock.id}.top`)
    || !Array.isArray(hole.center) || hole.center.length !== 2 || !Array.isArray(circle.center) || circle.center.length !== 2) return false;
  const circleCenter = circle.center;
  return hole.center.every((value, axis) => {
    const bore = textDimension(value, parameters), centre = textDimension(circleCenter[axis], parameters);
    return bore !== null && centre !== null && bore === centre;
  });
}

function isExactCylinderThicken(node: unknown): boolean {
  return textRecord(node) && node.kind === 'thicken' && node.mode === 'exact-cylinder';
}

/** Identify the named axial caps and skins. Kernel evaluation certifies their support and orientation. */
export function exactSemicylinderCapSource(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>) {
  const node = nodes[index];
  if (!textRecord(node) || !isExactCylinderThicken(node) || node.suppressed || node.held !== undefined ||
      typeof node.id !== 'string' || nodes.filter(candidate => textRecord(candidate) && candidate.id === node.id).length !== 1) return;
  const { surface } = node;
  if (!textRecord(surface) || surface.degreeU !== 2 || surface.degreeV !== 1 ||
      !Array.isArray(surface.controlPoints) || surface.controlPoints.length !== 5) return;
  const [first] = surface.controlPoints;
  if (!Array.isArray(first) || first.length !== 2 || !textVector(first[0], false) || !textVector(first[1], false) || first[1][2] === first[0][2]) return;
  const thickness = textDimension(node.thickness, parameters);
  if (thickness === null || thickness <= 0) return;
  const faces = [`${node.id}.v-min`, `${node.id}.v-max`];
  return { id: node.id, thickness, faces, upperFace: faces[first[0][2] < first[1][2] ? 1 : 0],
    skins: [`${node.id}.normal`, `${node.id}.reverse`] };
}

/** Admit the opposite skin or one radial and one upper-cap Offset after exactly one signed edit. */
export function exactSemicylinderSecondOffset(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>, face: string) {
  const node = nodes[index];
  if (!textRecord(node) || node.suppressed || node.held !== undefined || typeof node.distance !== 'number' ||
      offsetFaceNodeProblem(node, index)) return;
  const sourceIndex = precedingSolidParent(node, index);
  if (sourceIndex === undefined) return;
  const source = exactSemicylinderCapSource(nodes, sourceIndex, parameters);
  const [priorFace] = node.faces as [string];
  const signature = textRecord(node.sigs) ? node.sigs[priorFace] : undefined;
  if (!source || !textRecord(signature) || priorFace === face) return;
  const priorKind = signature.k === 'curved' && source.skins.includes(priorFace) ? 'cylinder'
    : signature.k === 'plane' && priorFace === source.upperFace ? 'plane' : undefined;
  const nextKind = source.skins.includes(face) ? 'cylinder' : face === source.upperFace ? 'plane' : undefined;
  if (!priorKind || !nextKind) return;
  return { source, sourceIndex, prior: { face: priorFace, distance: node.distance }, priorKind, nextKind, mixed: priorKind !== nextKind } as const;
}

export function exactSemicylinderCapAfterWall(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>, face: string) {
  const edit = exactSemicylinderSecondOffset(nodes, index, parameters, face);
  return edit?.priorKind === 'cylinder' && edit.nextKind === 'plane' ? edit : undefined;
}

export function exactSemicylinderWallAfterReplacement(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>, face: string) {
  const node = nodes[index];
  if (!textRecord(node) || node.suppressed || node.held !== undefined || faceEditNodeProblem(node, index, 'replace-face')) return;
  const sourceIndex = precedingSolidParent(node, index);
  if (sourceIndex === undefined) return;
  const source = exactSemicylinderCapSource(nodes, sourceIndex, parameters);
  const [priorFace] = node.faces as [string];
  const signature = textRecord(node.sigs) ? node.sigs[priorFace] : undefined;
  if (!source || priorFace !== source.upperFace || !source.skins.includes(face) || !textRecord(signature) || signature.k !== 'plane') return;
  return { source, sourceIndex, prior: node as ReplaceFaceNode };
}

function offsetSourceBase(nodes: readonly unknown[], index: number, includeReplacement = false): number | undefined {
  for (;;) {
    const node = nodes[index];
    if (!textRecord(node) || (node.kind !== 'offset-face' && !(includeReplacement && node.kind === 'replace-face'))) return index;
    const parent = precedingSolidParent(node, index);
    if (parent === undefined) return;
    index = parent;
  }
}

export function isExactCylinderOffsetChain(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index);
  return base !== undefined && base !== index && isExactCylinderThicken(nodes[base]);
}

export function isExactCylinderFaceEditChain(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index, true);
  return base !== undefined && base !== index && isExactCylinderThicken(nodes[base]);
}

/** A distance-only rectangular plate source with one bore. */
export function isBoredCapOffsetSource(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index);
  return base !== undefined && isBoredPlateHole(nodes, base);
}

/** Authored distance-only source with one or two bores. The kernel proves the selected face. */
export function isBoredPlateOffsetSource(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index);
  return base !== undefined && isBoredPlateOffsetBase(nodes, base);
}

function isBoredPlateOffsetBase(nodes: readonly unknown[], index: number): boolean {
  if (isBoredPlateReplacementSource(nodes, index)) return true;
  const node = nodes[index];
  if (!textRecord(node) || node.kind !== 'replace-face') return false;
  const source = precedingSolidParent(node, index);
  return source !== undefined && isBoredPlateReplacementSource(nodes, source);
}

function plainExtrudeSketch(nodes: readonly unknown[], index: number): Record<string, unknown> | undefined {
  const stock = nodes[index];
  if (!textRecord(stock) || stock.kind !== 'extrude' || stock.cutDepth || typeof stock.sketch !== 'number' ||
      !Number.isSafeInteger(stock.sketch) || stock.sketch < 0 || stock.sketch >= index) return;
  const sketch = nodes[stock.sketch];
  if (textRecord(sketch) && sketch.kind === 'sketch') return sketch;
}

function straightExtrudeSketch(nodes: readonly unknown[], index: number): Record<string, unknown> | undefined {
  const stock = nodes[index];
  if (textRecord(stock) && !stock.draft) return plainExtrudeSketch(nodes, index);
}

/** Straight rectangular stock for a box face replacement. The kernel proves the exact solid. */
export function isBoxReplacementSource(nodes: readonly unknown[], index: number): boolean {
  return straightExtrudeSketch(nodes, index)?.profile === 'rectangle';
}
export { isBoxReplacementSource as isBoxWallReplacementSource };

/** Signed native cap offset on an authored box or its own offset chain. */
export function isBoxCapOffsetSource(nodes: readonly unknown[], index: number): boolean {
  const base = offsetSourceBase(nodes, index);
  return base !== undefined && isBoxReplacementSource(nodes, base);
}

export function isCylinderReplacementSource(nodes: readonly unknown[], index: number): boolean {
  return straightExtrudeSketch(nodes, index)?.profile === 'circle';
}

/** Authored rectangular Draft Extrude for face replacement. Native admission verifies its supports. */
export function isDraftedFaceReplacementSource(nodes: readonly unknown[], index: number): boolean {
  const stock = nodes[index];
  return textRecord(stock) && typeof stock.draft === 'number' && Number.isFinite(stock.draft) && stock.draft !== 0 &&
    plainExtrudeSketch(nodes, index)?.profile === 'rectangle';
}
export { isDraftedFaceReplacementSource as isDraftedCapReplacementSource };

/** Identify a rectangular source for bore healing. The kernel proves the selected wall pair. */
export function isBoredPlateHealSource(nodes: readonly unknown[], index: number): boolean {
  if (isBoredPlateReplacementSource(nodes, index) || isBoredCapOffsetSource(nodes, index)) return true;
  const edit = nodes[index];
  if (!textRecord(edit) || (edit.kind !== 'delete-face' && edit.kind !== 'replace-face')) return false;
  const plate = precedingSolidParent(edit, index);
  if (plate === undefined) return false;
  if (edit.kind === 'replace-face') return isBoredPlateReplacementSource(nodes, plate);
  const firstSource = nodes[plate];
  const boredPlate = textRecord(firstSource) && firstSource.kind === 'replace-face' ? precedingSolidParent(firstSource, plate) : plate;
  return boredPlate !== undefined && isTwoBorePlate(nodes, boredPlate);
}

/** Bind a radial bore to its direct circular cutter and both authored stock edits. */
export function exactSemicylinderRadialBoreSource(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>) {
  const cut = nodes[index];
  if (!textRecord(cut) || cut.kind !== 'difference' || cut.suppressed || cut.held !== undefined) return;
  const stockIndex = precedingSolidParent(cut, index), toolIndex = precedingSolidIndex(cut.tool, index);
  if (stockIndex === undefined || toolIndex === undefined || stockIndex === toolIndex) return;
  const stock = nodes[stockIndex], tool = nodes[toolIndex];
  if (!textRecord(stock) || stock.suppressed || stock.held !== undefined ||
      !textRecord(tool) || tool.suppressed || tool.held !== undefined || tool.cutDepth !== undefined || typeof tool.id !== 'string' ||
      nodes.filter(node => textRecord(node) && node.id === tool.id).length !== 1) return;
  const sketch = straightExtrudeSketch(nodes, toolIndex);
  if (sketch?.profile !== 'circle' || sketch.suppressed || sketch.held !== undefined || sketch.plane === undefined ||
      sketch.on !== undefined || sketch.association !== undefined || sketch.holes !== undefined ||
      sketch.regions !== undefined || sketch.sideTags !== undefined) return;
  const prior = precedingSolidParent(stock, stockIndex);
  if (prior === undefined) return;
  const boreFaces = [tool.id + '.side0#1', tool.id + '.side0#2'] as const;
  if (stock.kind === 'replace-face') {
    if (faceEditNodeProblem(stock, stockIndex, 'replace-face')) return;
    const [capFace] = stock.faces as [string];
    const pair = exactSemicylinderCapAfterWall(nodes, prior, parameters, capFace);
    if (pair) return { stockIndex, toolIndex, replacementIndex: stockIndex, wallFace: pair.prior.face, capFace, boreFaces, skins: pair.source.skins };
    return;
  }
  if (offsetFaceNodeProblem(stock, stockIndex) || stock.target !== undefined) return;
  const [wallFace] = stock.faces as [string];
  const pair = exactSemicylinderWallAfterReplacement(nodes, prior, parameters, wallFace);
  if (pair) return { stockIndex, toolIndex, replacementIndex: prior, wallFace, capFace: pair.prior.faces[0], boreFaces, skins: pair.source.skins };
}

export function radialBoreDeleteFaces(nodes: readonly unknown[], index: number, parameters: Readonly<Record<string, number>>) {
  return exactSemicylinderRadialBoreSource(nodes, index, parameters)?.boreFaces;
}

function extrusionSupportNames(stock: unknown, index: number, wallCount = 4) {
  const id = textRecord(stock) && typeof stock.id === 'string' ? stock.id : `n${index}`;
  return { walls: Array.from({ length: wallCount }, (_, side) => `${id}.side${side}`), caps: [`${id}.top`, `${id}.bottom`] };
}

function adjacentWallEdge(walls: readonly string[], ends: readonly string[]): boolean {
  if (ends.length !== 2) return false;
  const [a, b] = ends.map(side => walls.indexOf(side));
  const step = Math.abs(a - b);
  return a >= 0 && b >= 0 && (step === 1 || step === walls.length - 1);
}

function boxCapEdge(walls: readonly string[], caps: readonly string[], ends: readonly string[]): boolean {
  return ends.length === 2 && ends.some(name => walls.includes(name)) && ends.some(name => caps.includes(name));
}

/** Identify a single authored fillet. The kernel proves the current solid and its arc. */
export function isDeleteFaceFilletSource(nodes: readonly unknown[], index: number): boolean {
  const fillet = nodes[index];
  if (!textRecord(fillet) || fillet.kind !== 'fillet' || fillet.radii !== undefined || fillet.section !== undefined ||
      !Array.isArray(fillet.edges) || fillet.edges.length !== 1) return false;
  const stockIndex = precedingSolidParent(fillet, index);
  if (stockIndex === undefined) return false;
  const stock = nodes[stockIndex];
  if (textRecord(stock) && stock.kind === 'union') {
    const left = precedingSolidIndex(stock.left, stockIndex), right = precedingSolidIndex(stock.right, stockIndex);
    return left !== undefined && right !== undefined && left !== right &&
      straightExtrudeSketch(nodes, left)?.profile === 'rectangle' &&
      straightExtrudeSketch(nodes, right)?.profile === 'rectangle';
  }
  const sketch = straightExtrudeSketch(nodes, stockIndex);
  if (sketch?.profile === 'rectangle') {
    const [edge] = fillet.edges;
    if (typeof edge !== 'string') return false;
    const { walls, caps } = extrusionSupportNames(stock, stockIndex), ends = edge.split('|');
    return adjacentWallEdge(walls, ends) || boxCapEdge(walls, caps, ends);
  }
  return sketch?.profile === 'polygon' &&
    Array.isArray(sketch.points) && sketch.points.length === 6;
}

/** The named top of a straight cylindrical boss united with a rectangular plate. */
export function cylindricalBossTopFace(nodes: readonly unknown[], index: number): string | undefined {
  const union = nodes[index];
  if (!textRecord(union) || union.kind !== 'union') return;
  const left = precedingSolidIndex(union.left, index), right = precedingSolidIndex(union.right, index);
  if (left === undefined || right === undefined || left === right) return;
  const boss = isBoxReplacementSource(nodes, left) && isCylinderReplacementSource(nodes, right) ? right
    : isBoxReplacementSource(nodes, right) && isCylinderReplacementSource(nodes, left) ? left : undefined;
  if (boss === undefined) return;
  const node = nodes[boss];
  const id = textRecord(node) && typeof node.id === 'string' ? node.id : `n${boss}`;
  return id + '.top';
}

type PlanarHealRole = 'boss' | 'chamfer';

/** The original planar face of a supported authored Delete face source. */
export function planarDeleteFaceTarget(nodes: readonly unknown[], index: number, selected?: string): { name: string; role: PlanarHealRole } | undefined {
  const bossTop = cylindricalBossTopFace(nodes, index);
  if (bossTop) return { name: bossTop, role: 'boss' };
  const source = nodes[index];
  if (!textRecord(source) || source.kind !== 'delete-face') return chamferDeleteFaceTarget(nodes, index, selected);
  const parent = precedingSolidParent(source, index);
  const removed = Array.isArray(source.faces) && source.faces.length === 1 ? source.faces[0] : undefined;
  if (parent === undefined || !selected || typeof removed !== 'string' || removed === selected) return;
  const previous = chamferDeleteFaceTarget(nodes, parent, removed);
  const remaining = chamferDeleteFaceTarget(nodes, parent, selected);
  if (previous?.name !== removed || remaining?.name !== selected || deleteFaceRecipeProblem(source, nodes, index)) return;
  return remaining;
}

function chamferDeleteFaceTarget(nodes: readonly unknown[], index: number, selected?: string): { name: string; role: 'chamfer' } | undefined {
  const chamfer = nodes[index];
  if (!textRecord(chamfer) || chamfer.kind !== 'chamfer' || !Array.isArray(chamfer.edges) ||
      (chamfer.edges.length !== 1 && chamfer.edges.length !== 2)) return;
  const parent = precedingSolidParent(chamfer, index);
  if (parent === undefined) return;
  const stock = nodes[parent], box = isBoxReplacementSource(nodes, parent);
  const singleSectionCorner = chamfer.edges.length === 1 && straightPolygonExtrusionPointCount(nodes, stock) === 6;
  if (!box && !singleSectionCorner) return;
  const { walls, caps } = extrusionSupportNames(stock, parent, box ? 4 : 6);
  const joined = chamfer.edges.flatMap(edge => typeof edge === 'string' ? [edge.split('|')] : []);
  if (joined.length !== chamfer.edges.length || joined.some(ends => ends.length !== 2)) return;
  const name = (typeof chamfer.id === 'string' ? chamfer.id : `n${index}`) + '.face';
  if (joined.length === 2) {
    if (!joined.every(ends => adjacentWallEdge(walls, ends)) || new Set(joined.flat()).size < 3 ||
        (selected !== name + '#1' && selected !== name + '#2')) return;
    return { name: selected, role: 'chamfer' };
  }
  const [ends] = joined;
  if (!adjacentWallEdge(walls, ends) && !(box && boxCapEdge(walls, caps, ends))) return;
  return { name, role: 'chamfer' };
}

export function planarDeleteFaceDirection(dir: readonly number[], role: PlanarHealRole): boolean {
  return role === 'boss' ? dir[0] === 0 && dir[1] === 0 && dir[2] === 1
    : dir.length === 3 && dir.some(value => value === 0) &&
      dir.filter(value => Math.abs(Math.abs(value) - Math.SQRT1_2) < 1e-8).length === 2;
}

function deleteFaceRecipeProblem(node: Record<string, unknown>, nodes: readonly unknown[], index: number,
  parameters: Readonly<Record<string, number>> = {}): string | null {
  const allowed = new Set(['kind', 'parent', 'faces', ...NODE_EXTRA_FIELDS]);
  for (const key of Object.keys(node)) if (!allowed.has(key)) return `Delete face: unknown field ${key}.`;
  const parent = node.parent;
  if (!textRecord(parent) || Object.keys(parent).sort().join(',') !== 'node,side' || parent.side !== 'solid' ||
      typeof parent.node !== 'number' || !Number.isSafeInteger(parent.node) || parent.node < 0 || parent.node >= index)
    return 'Delete face: a preceding solid is required.';
  const name = Array.isArray(node.faces) && node.faces.length === 1 ? node.faces[0] : undefined;
  if (typeof name !== 'string' || !name.trim() || /[+\0]/.test(name)) return 'Delete face: one exact native face is required.';
  const plane = planarDeleteFaceTarget(nodes, parent.node, name);
  const radialBore = radialBoreDeleteFaces(nodes, parent.node, parameters);
  if (!plane && !radialBore && !isBoredPlateHealSource(nodes, parent.node) && !isDeleteFaceFilletSource(nodes, parent.node))
    return 'Delete face: a supported through bore, cylindrical boss, chamfered box or L-section, or filleted box or L-section is required.';
  if (radialBore && !radialBore.some(member => member === name))
    return 'Delete face: select the original radial bore wall.';
  if (node.rematched !== undefined && (!textRecord(node.rematched) || Object.keys(node.rematched).length))
    return 'Delete face: the original face name is required.';
  const sig = textRecord(node.sigs) && Object.hasOwn(node.sigs, name) && Object.keys(node.sigs).length === 1 ? node.sigs[name] : undefined;
  if (plane) {
    if (name !== plane.name || !textRecord(sig) || Object.keys(sig).sort().join(',') !== 'd,k,p,s' || sig.k !== 'plane' ||
        !textVector(sig.p, false) || !textVector(sig.d, false) || !planarDeleteFaceDirection(sig.d, plane.role) ||
        typeof sig.s !== 'number' || !Number.isFinite(sig.s) || sig.s <= 0)
      return `Delete face: the original ${plane.role === 'boss' ? 'cylindrical boss top' : 'planar chamfer'} needs its stored individual planar signature.`;
    return null;
  }
  if (!textRecord(sig) || Object.keys(sig).sort().join(',') !== 'k,p,r,s' || sig.k !== 'curved' || !textVector(sig.p, false) ||
      typeof sig.r !== 'number' || !Number.isFinite(sig.r) || sig.r <= 0 || typeof sig.s !== 'number' || !Number.isFinite(sig.s) || sig.s <= 0)
    return 'Delete face: the curved face needs its stored individual signature.';
  return null;
}

function pairedElbowOffsetPath(nodes: readonly unknown[], index: number, face: string, end: 'start' | 'end') {
  const sweep = nodes[index];
  if (!textRecord(sweep) || sweep.kind !== 'sweep-curve' || sweep.mode !== 'exact' || sweep.suppressed || sweep.held !== undefined
    || typeof sweep.id !== 'string' || face !== `${sweep.id}.${end}` || !textRecord(sweep.path)
    || sweep.path.degree !== 2 || !Array.isArray(sweep.path.controlPoints)
    || !Number.isSafeInteger(sweep.sketch) || Number(sweep.sketch) < 0 || Number(sweep.sketch) >= index) return;
  const sketch = nodes[Number(sweep.sketch)];
  if (!textRecord(sketch) || sketch.kind !== 'sketch' || !Array.isArray(sketch.holes) || sketch.holes.length !== 2) return;
  return { controlPoints: sweep.path.controlPoints, weights: sweep.path.weights, knots: sweep.path.knots };
}

function isFiveSpanPairedElbowOffsetPath({ controlPoints, weights, knots }: NonNullable<ReturnType<typeof pairedElbowOffsetPath>>): boolean {
  return controlPoints.length === 11 && Array.isArray(weights) && weights.length === 11
    && Array.isArray(knots) && knots.length === 14 && knots.every(Number.isFinite)
    && typeof weights[0] === 'number' && Number.isFinite(weights[0]) && weights[0] > 0
    && weights.every((weight, i) => i === 3 || i === 7 ? typeof weight === 'number' && weight > 0 && weight < weights[0] : weight === weights[0])
    && knots[0] === knots[1] && knots[1] === knots[2] && knots[3] === knots[4] && knots[5] === knots[6]
    && knots[7] === knots[8] && knots[9] === knots[10] && knots[11] === knots[12] && knots[12] === knots[13]
    && knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7] && knots[8] < knots[9] && knots[10] < knots[11];
}

/** Authored bounds for the original outlet recipe. The kernel verifies the native geometry. */
export function isPairedElbowOutletOffsetSource(nodes: readonly unknown[], index: number, face: string): boolean {
  const path = pairedElbowOffsetPath(nodes, index, face, 'end');
  if (!path) return false;
  const { controlPoints, weights } = path;
  const arcLine = controlPoints.length === 5 && Array.isArray(weights) && weights.length === 5
    && typeof weights[0] === 'number' && Number.isFinite(weights[0]) && weights[0] === weights[2] && weights[2] === weights[3] && weights[3] === weights[4]
    && typeof weights[1] === 'number' && weights[1] > 0 && weights[1] < weights[0];
  return controlPoints.length === 7 || arcLine || isFiveSpanPairedElbowOffsetPath(path);
}

/** The saved original annular end recipe. The kernel verifies the rail, cap and native charts. */
export function perpendicularAnnularOffsetEnd(nodes: readonly unknown[], index: number, face: string): 'start' | 'end' | undefined {
  const sweep = nodes[index];
  if (!textRecord(sweep) || sweep.kind !== 'sweep-curve' || sweep.mode !== 'exact' || sweep.suppressed || sweep.held !== undefined
    || typeof sweep.id !== 'string' || !textRecord(sweep.path)
    || !Number.isSafeInteger(sweep.sketch) || Number(sweep.sketch) < 0 || Number(sweep.sketch) >= index) return;
  const end = face === `${sweep.id}.start` ? 'start' : face === `${sweep.id}.end` ? 'end' : undefined;
  if (!end) return;
  const sketch = nodes[Number(sweep.sketch)];
  if (!textRecord(sketch) || sketch.kind !== 'sketch' || sketch.profile !== 'circle' || sketch.suppressed || sketch.held !== undefined
    || !Array.isArray(sketch.holes) || sketch.holes.length !== 1
    || !Array.isArray(sketch.holes[0]) || sketch.holes[0].length !== 1 || !textRecord(sketch.holes[0][0])
    || sketch.holes[0][0].kind !== 'arc') return;
  const { degree, controlPoints, weights, knots } = sweep.path;
  if (degree !== 2 || !Array.isArray(controlPoints) || controlPoints.length !== 9 || !controlPoints.every(point => textVector(point, true))
    || !Array.isArray(weights) || weights.length !== 9 || !Array.isArray(knots) || knots.length !== 12 || !knots.every(Number.isFinite)) return;
  const first = weights[0];
  const valid = Number.isFinite(first) && first > 0 && weights.every((weight, i) => i === 3 || i === 5
    ? Number.isFinite(weight) && weight > 0 && weight < first : weight === first)
    && knots[0] === knots[1] && knots[1] === knots[2] && knots[3] === knots[4] && knots[5] === knots[6]
    && knots[7] === knots[8] && knots[9] === knots[10] && knots[10] === knots[11]
    && knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7] && knots[8] < knots[9];
  return valid ? end : undefined;
}

function isPairedFiveSpanEndPlaneSource(nodes: readonly unknown[], index: number, face: string, end: 'start' | 'end'): boolean {
  const path = pairedElbowOffsetPath(nodes, index, face, end);
  if (!path || !isFiveSpanPairedElbowOffsetPath(path)) return false;
  const sweep = nodes[index], sketch = textRecord(sweep) ? nodes[Number(sweep.sketch)] : undefined;
  return textRecord(sketch) && !sketch.suppressed && sketch.held === undefined;
}

/** The original five-span paired cap recipe used by Offset and Replace face. */
export function isPairedFiveSpanCapPlaneSource(nodes: readonly unknown[], index: number, face: string): boolean {
  return isPairedFiveSpanEndPlaneSource(nodes, index, face, 'start') || isPairedFiveSpanEndPlaneSource(nodes, index, face, 'end');
}

/** Native Sweep families admitted to Offset face with a live reference plane. */
export function sweepOffsetPlaneSource(nodes: readonly unknown[], index: number, face: string):
  'paired' | 'perpendicular-annular-inlet' | 'perpendicular-annular-outlet' | undefined {
  if (isPairedFiveSpanCapPlaneSource(nodes, index, face)) return 'paired';
  const end = perpendicularAnnularOffsetEnd(nodes, index, face);
  if (end === 'start') return 'perpendicular-annular-inlet';
  if (end === 'end') return 'perpendicular-annular-outlet';
}

/** Preserve the outlet-only authority used by the pinned Agent review. */
export function isPairedFiveSpanOutletPlaneSource(nodes: readonly unknown[], index: number, face: string): boolean {
  return isPairedFiveSpanEndPlaneSource(nodes, index, face, 'end');
}

/** Return the original sweep for its untouched cap after one replacement of the opposite cap. */
export function pairedFiveSpanOppositeReplacementSourceIndex(nodes: readonly unknown[], index: number, face: string): number | undefined {
  const prior = nodes[index];
  if (!textRecord(prior) || prior.kind !== 'replace-face' || prior.suppressed || prior.held !== undefined ||
      faceEditNodeProblem(prior, index, 'replace-face')) return;
  const replacement = prior as unknown as ReplaceFaceNode;
  const sourceIndex = replacement.parent.node, source = nodes[sourceIndex];
  if (!textRecord(source) || typeof source.id !== 'string') return;
  const priorEnd = replacement.faces[0] === `${source.id}.start` ? 'start' : 'end';
  const nextEnd = priorEnd === 'start' ? 'end' : 'start';
  if (!isPairedFiveSpanEndPlaneSource(nodes, sourceIndex, replacement.faces[0], priorEnd) ||
      !isPairedFiveSpanEndPlaneSource(nodes, sourceIndex, face, nextEnd)) return;
  return sourceIndex;
}

/** Authored bounds for the original inlet on either supported paired path with two straight ends. */
export function isPairedElbowInletOffsetSource(nodes: readonly unknown[], index: number, face: string): boolean {
  const path = pairedElbowOffsetPath(nodes, index, face, 'start');
  if (!path) return false;
  if (isFiveSpanPairedElbowOffsetPath(path)) return true;
  if (path.controlPoints.length !== 7 || !Array.isArray(path.weights) || path.weights.length !== 7
    || !Array.isArray(path.knots) || path.knots.length !== 10 || !path.knots.every(Number.isFinite)) return false;
  const [weight, , , arc] = path.weights, knots = path.knots;
  return typeof weight === 'number' && Number.isFinite(weight) && typeof arc === 'number' && arc > 0 && arc < weight
    && path.weights.every((value, index) => index === 3 || value === weight)
    && knots[0] === knots[1] && knots[1] === knots[2] && knots[3] === knots[4] && knots[5] === knots[6]
    && knots[7] === knots[8] && knots[8] === knots[9] && knots[2] < knots[3] && knots[4] < knots[5] && knots[6] < knots[7];
}

/** Check raw face-edit recipes in the root model and its placed or pending part definitions. */
export function directFaceDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!textRecord(value) || seen.has(value)) continue;
    seen.add(value);
    const parameters = textRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    const boredPlateOffsets = new Set<number>();
    const boxCapOffsets = new Set<number>();
    if (Array.isArray(value.nodes)) for (const [index, node] of value.nodes.entries()) {
      if (!textRecord(node)) continue;
      if (node.kind === 'delete-face') {
        const problem = deleteFaceRecipeProblem(node, value.nodes, index, parameters);
        if (problem) return problem;
        continue;
      }
      if (node.kind !== 'offset-face' && node.kind !== 'replace-face') continue;
      const label = node.kind === 'offset-face' ? 'Offset face' : 'Replace face';
      const problem = faceEditNodeProblem(node, index, node.kind);
      if (problem) return problem;
      if (node.sigs === undefined) return `${label}: the selected face needs its stored individual signature.`;
      if (node.target !== undefined) {
        const target = node.target as OffsetPlaneRef;
        const source = value.nodes[target.body.node];
        if (!textRecord(source) || source.id !== target.feature ||
            value.nodes.filter(candidate => textRecord(candidate) && candidate.id === target.feature).length !== 1) {
          return `${label}: the reference feature identity is missing, changed or ambiguous.`;
        }
      }
      const parentIndex = (node.parent as BodyRef).node;
      const [face] = node.faces as [string];
      const signature = (node.sigs as Record<string, Sig>)[face];
      if (node.kind === 'replace-face') {
        if (isPairedFiveSpanCapPlaneSource(value.nodes, parentIndex, face) ||
            pairedFiveSpanOppositeReplacementSourceIndex(value.nodes, parentIndex, face) !== undefined) {
          const donor = value.nodes[(node.target as OffsetPlaneRef).body.node];
          if (signature.k !== 'plane' || !textRecord(donor) || donor.suppressed || donor.held !== undefined)
            return 'Replace face: the paired sweep needs its original planar cap and an available reference body.';
          continue;
        }
        if (isExactCylinderThicken(value.nodes[parentIndex]) || isExactCylinderFaceEditChain(value.nodes, parentIndex)) {
          const originalCap = exactSemicylinderCapSource(value.nodes, parentIndex, parameters)?.upperFace === face;
          if (signature.k !== 'plane' || (!originalCap && !exactSemicylinderCapAfterWall(value.nodes, parentIndex, parameters, face)))
            return 'Replace face: pick the original upper cap of an Exact semicylinder, with at most one original wall Offset.';
          continue;
        }
        if (!isBoxReplacementSource(value.nodes, parentIndex) && !isDraftedFaceReplacementSource(value.nodes, parentIndex) &&
            !isStraightPolygonReplacementSource(value.nodes, value.nodes[parentIndex]) && !isBoredPlateReplacementSource(value.nodes, parentIndex) &&
            !isCylinderReplacementSource(value.nodes, parentIndex) && !isAnnularReplacementSource(value.nodes, parentIndex))
          return 'Replace face: select a supported extrusion or a cap with a supported through bore.';
        continue;
      }
      const parent = value.nodes[parentIndex];
      if (!textRecord(parent)) return 'Offset face: a supported solid parent is required.';
      if (parent.kind === 'sweep-curve') {
        if (signature.k !== 'plane' || !(isPairedElbowOutletOffsetSource(value.nodes, parentIndex, face)
          || isPairedElbowInletOffsetSource(value.nodes, parentIndex, face)
          || perpendicularAnnularOffsetEnd(value.nodes, parentIndex, face)))
          return 'Offset face: the Exact Sweep needs a supported original straight end and a signed distance.';
        if (node.target !== undefined) {
          if (!sweepOffsetPlaneSource(value.nodes, parentIndex, face))
            return 'Offset face: To plane needs an admitted original straight Sweep cap.';
          const reference = value.nodes[(node.target as OffsetPlaneRef).body.node];
          if (!textRecord(reference) || reference.suppressed || reference.held !== undefined)
            return 'Offset face: the reference body must remain available and unsuppressed.';
        }
        continue;
      }
      if (isExactCylinderThicken(parent)) {
        const source = exactSemicylinderCapSource(value.nodes, parentIndex, parameters);
        const axial = signature.k === 'plane' && source?.faces.includes(face);
        const radial = signature.k === 'curved' && source?.skins.includes(face);
        if (!axial && !radial)
          return 'Offset face: pick an original axial cap or cylindrical wall of an Exact semicylinder.';
        if (radial && node.target !== undefined) return 'Offset face: an original Exact semicylinder wall needs a signed distance.';
        continue;
      }
      if (isExactCylinderFaceEditChain(value.nodes, parentIndex)) {
        const second = exactSemicylinderSecondOffset(value.nodes, parentIndex, parameters, face);
        const afterReplace = exactSemicylinderWallAfterReplacement(value.nodes, parentIndex, parameters, face);
        const expected = afterReplace || second?.nextKind === 'cylinder' ? 'curved' : 'plane';
        if ((!second && !afterReplace) || signature.k !== expected || node.target !== undefined)
          return 'Offset face: follow one signed Offset of the original Exact semicylinder with the other wall, or pair an original wall with the original upper cap.';
        continue;
      }
      const bore = exactSemicylinderRadialBoreSource(value.nodes, parentIndex, parameters);
      if (bore) {
        if (signature.k !== 'curved' || face !== bore.wallFace || node.target !== undefined)
          return 'Offset face: pick the original outer wall of the radial through-bore semicylinder and give a signed distance.';
        continue;
      }
      if (signature.k === 'curved') {
        if (!isCylinderReplacementSource(value.nodes, parentIndex) && !isBoredPlateHole(value.nodes, parentIndex)
          && !isAnnularReplacementSource(value.nodes, parentIndex))
          return 'Offset face: radial offset needs a straight circular extrusion or one straight through bore in an upright plate or tube.';
        continue;
      }
      if (isAnnularReplacementSource(value.nodes, parentIndex)) {
        if (!isAnnularCapOffsetSource(value.nodes, parentIndex, parameters))
          return 'Offset face: the annular cap needs one original upright coaxial through Hole in a forward circular Extrude.';
        const stock = value.nodes[throughHoleStockIndex(value.nodes, parentIndex)!] as Record<string, unknown>;
        if (node.target !== undefined || (face !== `${stock.id}.top` && face !== `${stock.id}.bottom`))
          return 'Offset face: an original annular cap needs a signed distance.';
        continue;
      }
      const offsetBase = offsetSourceBase(value.nodes, parentIndex);
      if (parent.kind === 'offset-face' && offsetBase !== undefined && isAnnularReplacementSource(value.nodes, offsetBase))
        return 'Offset face: an annular cap offset needs the original Hole parent; chained cap offsets are unsupported.';
      if (boredPlateOffsets.has(parentIndex) || isBoredPlateOffsetBase(value.nodes, parentIndex)) {
        if (node.target !== undefined) return 'Offset face: this through-hole plate face needs a signed distance.';
        boredPlateOffsets.add(index);
        continue;
      }
      if (boxCapOffsets.has(parentIndex) || isBoxReplacementSource(value.nodes, parentIndex)) {
        if (node.target !== undefined) return 'Offset face: this box cap needs a signed distance.';
        boxCapOffsets.add(index);
        continue;
      }
      if (parent.kind === 'draft' || parent.kind === 'offset-face') continue;
      if (parent.kind === 'extrude') {
        if (typeof parent.draft === 'number' && Number.isFinite(parent.draft) && parent.draft !== 0) continue;
        if (isStraightHexagonalExtrusion(value.nodes, parent) || isStraightPolygonOffsetSource(value.nodes, parent)) continue;
      }
      return 'Offset face: the parent must be Draft, a drafted extrusion, a box, a supported straight polygon extrusion, a supported through-hole plate, or a previous face offset.';
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (textRecord(instance)) stack.push(instance.doc);
    if (textRecord(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (textRecord(pending)) stack.push(pending.doc);
  }
  return null;
}
export const offsetFaceDocumentProblem = directFaceDocumentProblem;
/** Validate text recipes in saved part trees without loading fonts or evaluating geometry. */
export function textDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!textRecord(value) || seen.has(value)) continue;
    seen.add(value);
    if (seen.size > 2048) return 'Text solid: the part tree exceeds its fixed document budget.';
    const parameters = textRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    if (Array.isArray(value.nodes)) for (let i = 0; i < value.nodes.length; i++) {
      const node = value.nodes[i];
      if (textRecord(node) && node.kind === 'band-surface') {
        // (Structure only here — the saved document's own bodies are not yet known; its parents must precede it.)
        const { a, b, thickness, side } = node as Record<string, unknown>;
        if (thickness !== undefined || side !== undefined) return 'Band surface: band thickening waits on exact thicken (#2258).';
        for (const s of [a, b]) if (!textRecord(s) || !textRecord(s.parent) || !Number.isSafeInteger(s.parent.node) || (s.parent.node as number) >= i || (s.parent.node as number) < 0 || !Array.isArray(s.edges) || s.edges.length < 1 || s.edges.length > BAND_MAX_EDGES || s.edges.some(e => typeof e !== 'string')) return 'Band surface: both sides need a preceding parent body and 1 to 32 edge names.';
        if (node.version !== 1) return 'Band surface: version must be 1.';
        continue;
      }
      if (!textRecord(node) || node.kind !== 'text' && node.kind !== 'text-relief' && node.kind !== 'cylindrical-wrap') continue;
      const why = node.kind === 'text' ? textNodeProblem(node, parameters) : node.kind === 'cylindrical-wrap' ? cylindricalWrapNodeProblem(node, parameters) : textReliefNodeProblem(node, parameters);
      if (why) return why;
      if ((node.kind === 'text-relief' || node.kind === 'cylindrical-wrap') && (node.parent as BodyRef).node >= i) return `${node.kind === 'cylindrical-wrap' ? 'Cylindrical wrap' : 'Text relief'}: the parent must precede its modifier.`;
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (textRecord(instance)) stack.push(instance.doc);
    if (textRecord(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (textRecord(pending)) stack.push(pending.doc);
  }
  return null;
}
/** Validate the public rectangular cut recipe before command, saved-file or evaluation admission. */
export function rectangularFeaturePatternProblem(node: Record<string, unknown>, nodes: readonly ModelNode[], parameters: Record<string, number>): string | null {
  const allowed = new Set(['kind', 'parent', 'source', 'axis', 'spacing', 'count', 'axis2', 'spacing2', 'count2', ...NODE_EXTRA_FIELDS]);
  if (Object.keys(node).some(key => !allowed.has(key))) return '[VALUE] Rectangular cut pattern contains an unknown field.';
  if (!['x', 'y', 'z'].includes(String(node.axis)) || !['x', 'y', 'z'].includes(String(node.axis2)) || node.axis === node.axis2) return '[VALUE] Rectangular cut pattern needs two different global directions X, Y or Z.';
  const count = node.count, count2 = node.count2;
  if (typeof count !== 'number' || typeof count2 !== 'number' || !Number.isSafeInteger(count) || !Number.isSafeInteger(count2) || count < 1 || count2 < 1 || count > 64 || count2 > 64 || !Number.isSafeInteger(count * count2) || count * count2 > 64) return '[VALUE] Rectangular cut pattern counts must be whole numbers from 1 to 64, with product at most 64 including the original cut.';
  for (const key of ['spacing', 'spacing2']) {
    const dim = node[key], value = typeof dim === 'number' ? dim : textRecord(dim) && typeof dim.parameter === 'string' && Object.keys(dim).length === 1 ? parameters[dim.parameter] : undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 10000) return `[VALUE] Rectangular cut pattern ${key} must be positive and at most 10000.`;
  }
  const parent = node.parent;
  if (!textRecord(parent) || !Number.isInteger(parent.node) || parent.side !== 'solid' || Object.keys(parent).some(key => key !== 'node' && key !== 'side')) return '[BAD_REFERENCE] Rectangular cut pattern needs a solid difference reference.';
  const source = nodes[parent.node as number];
  if (source?.kind !== 'difference' || source.suppressed || !leafBodies(nodes).some(r => r.node === parent.node && r.side === 'solid')) return '[BAD_REFERENCE] Rectangular cut pattern needs a current unsuppressed difference body.';
  const problem = rectangularFeaturePatternSourceProblem(node.source, parent as unknown as BodyRef, nodes);
  if (problem) return problem;
  if (node.source !== undefined && (node.axis === 'z' || node.axis2 === 'z'))
    return '[VALUE] An earlier Rectangular cut pattern source needs both X and Y directions.';
  return null;
}

/** An explicit prototype is an earlier Difference; it is never consumed again. */
export function rectangularFeaturePatternSourceProblem(prototype: unknown, parent: BodyRef, nodes: readonly ModelNode[], label = 'Rectangular cut pattern'): string | null {
  if (prototype !== undefined) {
    const bad = `[BAD_REFERENCE] ${label} source must be an earlier unsuppressed solid Difference in the current target's direct Difference chain.`;
    if (!textRecord(prototype) || !Number.isSafeInteger(prototype.node) || prototype.side !== 'solid'
      || Object.keys(prototype).some(key => key !== 'node' && key !== 'side') || (prototype.node as number) < 0
      || (prototype.node as number) >= parent.node) return bad;
    const sourceIndex = prototype.node as number;
    let at = parent.node;
    while (at >= sourceIndex) {
      const cut = nodes[at];
      if (cut?.kind !== 'difference' || cut.suppressed || cut.held !== undefined
        || !textRecord(cut.parent) || !textRecord(cut.tool)
        || !Number.isSafeInteger(cut.parent.node) || cut.parent.node < 0 || cut.parent.node >= at || cut.parent.side !== 'solid'
        || !Number.isSafeInteger(cut.tool.node) || cut.tool.node < 0 || cut.tool.node >= at || cut.tool.side !== 'solid') return bad;
      const stock = nodes[cut.parent.node], tool = nodes[cut.tool.node];
      if (!textRecord(stock) || stock.suppressed || stock.held !== undefined || !textRecord(tool) || tool.suppressed || tool.held !== undefined) return bad;
      if (at === sourceIndex) return null;
      at = cut.parent.node;
    }
    return bad;
  }
  return null;
}

/** Validate only the explicit-source Linear recipe. Earlier documents keep their existing admission. */
export function priorLinearFeaturePatternProblem(node: Record<string, unknown>, nodes: readonly ModelNode[], parameters: Record<string, number>): string | null {
  const allowed = new Set(['kind', 'parent', 'source', 'axis', 'spacing', 'count', ...NODE_EXTRA_FIELDS]);
  if (Object.keys(node).some(key => !allowed.has(key))) return '[VALUE] Linear cut pattern contains an unknown field.';
  if (node.axis !== 'x' && node.axis !== 'y') return '[VALUE] An earlier Linear cut pattern source needs direction X or Y.';
  if (typeof node.count !== 'number' || !Number.isSafeInteger(node.count) || node.count < 2 || node.count > 64)
    return '[VALUE] Linear cut pattern count must be a whole number from 2 to 64 including the original cut.';
  const dim = node.spacing;
  const spacing = typeof dim === 'number' ? dim : textRecord(dim) && typeof dim.parameter === 'string' && Object.keys(dim).length === 1 ? parameters[dim.parameter] : undefined;
  if (typeof spacing !== 'number' || !Number.isFinite(spacing) || spacing === 0 || Math.abs(spacing) > 10000)
    return '[VALUE] Linear cut pattern spacing must be nonzero with magnitude at most 10000.';
  const parent = node.parent;
  if (!textRecord(parent) || !Number.isSafeInteger(parent.node) || parent.side !== 'solid' || Object.keys(parent).some(key => key !== 'node' && key !== 'side') ||
    !leafBodies(nodes).some(ref => ref.node === parent.node && ref.side === 'solid'))
    return '[BAD_REFERENCE] Linear cut pattern needs a current solid Difference reference.';
  return rectangularFeaturePatternSourceProblem(node.source, parent as unknown as BodyRef, nodes, 'Linear cut pattern');
}

/** Check Rectangular and explicit-source Linear patterns in saved and nested recipes. */
export function rectangularPatternDocumentProblem(input: unknown): string | null {
  const stack: unknown[] = [input], seen = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (!textRecord(value) || seen.has(value)) continue;
    seen.add(value);
    if (seen.size > 2048) return '[VALUE] Rectangular cut pattern part tree exceeds the document budget.';
    const parameters = textRecord(value.parameters) ? value.parameters as Record<string, number> : {};
    if (Array.isArray(value.nodes)) for (let i = 0; i < value.nodes.length; i++) {
      const node = value.nodes[i];
      if (!textRecord(node) || node.suppressed === true) continue;
      const validate = node.kind === 'rectangular-feature-pattern' ? rectangularFeaturePatternProblem
        : node.kind === 'linear-feature-pattern' && node.source !== undefined ? priorLinearFeaturePatternProblem : null;
      if (!validate) continue;
      const why = validate(node, value.nodes.slice(0, i) as ModelNode[], parameters);
      if (why) return why;
    }
    if (Array.isArray(value.instances)) for (const instance of value.instances) if (textRecord(instance)) stack.push(instance.doc);
    if (textRecord(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (textRecord(pending)) stack.push(pending.doc);
  }
  return null;
}
/** A sheet's K (R12.4, D120): one K-factor, or a bend table (the shop's, loaded from a file) giving each bend's. */
export type SheetK = { kFactor: number; bendTable?: undefined } | { bendTable: BendTable; kFactor?: undefined };
export type LoopSegment = { kind: 'line'; start: [Dim, Dim] } | { kind: 'arc'; start: [Dim, Dim]; center: [Dim, Dim]; direction: 'ccw' | 'cw' };
/**
 * The closed outline a polygon / loop profile was drawn from, with its constraints and driving dimensions
 * (see sketch/rules.ts): lengths and radii by segment, tangent joints, arc pairs, kept H/V edges, rules.
 */
export interface SketchOutline {
  points: [number, number][]; bulges?: number[]; lengths?: Record<number, number>; radii?: Record<number, number>; tangents?: number[];
  equalRadii?: [number, number][]; concentric?: [number, number][]; hv?: { h: number[]; v: number[] }; rules?: SketchRule[];
  /** Read-only persistent reference dimensions bound by stable side IDs (never emit solver equations). */
  references?: SketchReferenceDimension[];
  /** Circles dimensioned from the outline (they are also the profile's holes or regions). */
  circles?: { c: [number, number]; r: number }[];
  /** 1D linear circle patterns derived from attached seed circles (#223). */
  patterns?: SketchLinearPattern[];
  /** Monotonic pattern ID counter so deleted pattern IDs are never reused. */
  patternSeq?: number;
  /** A spline outline's fit points and handle directions (degrees; null = automatic), kept while the points still are what it makes. */
  spline?: { fit: [number, number][]; closed: boolean; handles?: (number | null)[] };
  /** An ellipse outline's definition (centre, semi-axes in mm, the first axis's angle in degrees), kept while the points still are what it makes. */
  ellipse?: { center: [number, number]; rx: number; ry: number; angle: number };
}
/** `regions`: more loops of material; `holes`: loops cut from them (straight extrudes only); `outline`: the main loop as drawn and constrained. */
/** `on`: the body the sketch was drawn on (a feature from it joins or cuts that body by default). */
/** A body's own look in the modelling view (see StudioDoc.bodies). */
/** `material`: a material id (the studio's list); without one, the studio's default material. */
/** `faces`: colours of single faces by their persistent names (`n1.top`), over the body's own. */
/** `faces`: per-face colours by face name, with their faces' signatures (`faceSigs`) and re-matched names (`facesWas`, new → old), see engine/references.ts. */
export interface BodyLook { name?: string; color?: string; hidden?: boolean; material?: string; faces?: Record<string, string>; faceSigs?: Record<string, Sig>; facesWas?: Record<string, string> }
/**
 * What one occurrence of a placed part sets of a body's look (PartInstance.looks): its colour, face colours, material and
 * whether it is hidden. A field left out is the definition's (the part's own look), see assembly/looks.ts.
 */
export type InstanceLook = Pick<BodyLook, 'color' | 'faces' | 'material' | 'hidden'>;
/** A solid made by a shape command (Box, Sphere …) with these values: picking it again edits those values. */
/** `nodes`: how many nodes the command added (a sketch and its solid when absent). */
export interface Made { command: string; values: Record<string, number | string>; nodes?: number }
/** `construction`: reference shapes drawn in the sketch (the sketcher's own form), not part of the profile. */
/**
 * `sideTags` (R10a, D86): the sketch's own side ids, one a side of its outer loop, of each region and of each hole (the
 * kernel's `sideTags`): the walls a body makes of it are named `side[<id>]` and keep their names as it is edited.
 * Left out (sketches written before), the walls are named by position (`side<k>`), as they were (D16).
 */
/** One explicit same-document planar face outline and its inward offset. */
export interface PlanarFaceOutlineInsetAssociation {
  kind: 'planar-face-outline-inset'; version: 1; source: BodyRef; sourceFeature: string; face: string; insetMM: number;
}
/**
 * B1: an associative 2D band — the closed hull (a belt, a pulley run) wrapped round ≥ 2 convex construction shapes of the sketch
 * (`construction`), regenerated from them wherever the sketch is evaluated (sketch/band.ts). `sources`: one side id of each source
 * shape (its `ids[0]`), resolved to the one construction shape holding it; `offset` ≥ 0 grows the hull by that much; `width` > 0
 * makes a strip (the hull at `offset` as a hole in the hull at `offset + width`) instead of the filled hull.
 */
export interface SketchBand { version: 1; id: string; sources: string[]; offset?: Dim; width?: Dim }
/** Driving lengths and axis locks for a secondary material loop, in its native side order. */
export interface RegionLengths { sides: string[]; points: [number, number][]; lengths: Record<number, number>; hv: { h: number[]; v: number[] } }
export interface HoleOutline { sides: string[]; outline: Pick<SketchOutline, 'points' | 'bulges' | 'lengths' | 'radii' | 'tangents' | 'hv'> }
type OnPlane = { pocketFloor?: PocketFloorBinding; association?: PlanarFaceOutlineInsetAssociation; plane?: DocPlane; regions?: LoopSegment[][]; regionLengths?: RegionLengths[]; holes?: LoopSegment[][]; holeOutlines?: HoleOutline[]; outline?: SketchOutline; on?: BodyRef; construction?: unknown[]; sideTags?: { outer: string[]; regions?: string[][]; holes?: string[][] } };
export type SketchNode =
  | ({ kind: 'sketch'; profile: 'rectangle'; min: [Dim, Dim]; max: [Dim, Dim] } & OnPlane)
  | ({ kind: 'sketch'; profile: 'circle'; center: [Dim, Dim]; radius: Dim } & OnPlane)
  | ({ kind: 'sketch'; profile: 'polygon'; points: [Dim, Dim][] } & OnPlane)
  | ({ kind: 'sketch'; profile: 'loop'; segments: LoopSegment[]; slot?: { a: [number, number]; b: [number, number]; r: number } } & OnPlane)
  | ({ kind: 'sketch'; profile: 'band'; band: SketchBand } & OnPlane);

/** Numeric authored geometry for the one-line named driving-length contract. */
type NumericSketchValue<T> = T extends Dim ? number : T extends readonly unknown[] ? { [K in keyof T]: NumericSketchValue<T[K]> } : T extends object ? { [K in keyof T]: NumericSketchValue<T[K]> } : T;
export type NumericDrivenSketchSeed = {
  profile: 'loop'; segments: NumericSketchValue<LoopSegment>[];
  outline: Omit<SketchOutline, 'spline' | 'ellipse'>;
  sideTags: NonNullable<Extract<SketchNode, { profile: 'loop' }>['sideTags']>;
  holes?: NumericSketchValue<LoopSegment>[][]; regions?: NumericSketchValue<LoopSegment>[][];
  regionLengths?: RegionLengths[];
  holeOutlines?: HoleOutline[];
  construction?: unknown[];
};
export type DrivenSketchNode = {
  kind: 'driven-sketch'; version: 1; seed: NumericDrivenSketchSeed;
  bindings: [{ kind: 'line-length'; entity: string; value: { parameter: string } }];
  plane?: DocPlane; on?: BodyRef;
} & NodeExtras;

export interface RoundedRectangleInsetNode {
  kind: 'rounded-rectangle-inset';
  version: 1;
  sourceSketch: number;
  sourceFeature: string;
  insetMM: number;
  sideMap: Record<string, string>;
}

/**
 * A feature of the part; `suppressed`: left out of the model for now (see engine/part.ts), kept in its history.
 * `id`: its stable feature id (`n<k>`, see engine/ids.ts): the prefix of its faces' and edges' names.
 * `rematched`: names it stores that an edit renumbered and were matched again by their geometry (new → old,
 * engine/rematch.ts), until the user confirms them. `sigs`: the geometry of the names it stores, by name
 * (engine/references.ts). `held`: why it is suppressed until the user picks a reference it stores again
 * (one opened that could not be told; references.ts).
 */
export interface AlignFace {
  feature: string;
  face: string;
  axis: Axis;
  sign: 1 | -1;
}

export interface AlignNode {
  kind: 'align';
  version: 1;
  parent: BodyRef;
  source: AlignFace;
  target: AlignFace & { body: BodyRef };
  gap: number;
  lineUp: 'touch' | 'centre';
}

export type ModelNode = ModelNodeBase & NodeExtras;
export interface SweepCurvePath { degree: number; knots: number[]; controlPoints: [number, number, number][]; weights: number[] }
/** What the studio keeps on any node besides the feature itself (see the fields above). */
export type NodeExtras = { suppressed?: true; id?: string; rematched?: Record<string, string>; sigs?: Record<string, Sig>; held?: string; /** Bought or made, the person's override (O142: the BOM's default by kind when unset). */ bought?: boolean };
/**
 * Every NodeExtras field, checked at compile time to be all of them: a test sets each and runs every path that
 * rebuilds nodes, so a new field is either carried or fails it (test/fields.test.ts).
 */
export const NODE_EXTRA_FIELDS = ['suppressed', 'id', 'rematched', 'sigs', 'held', 'bought'] as const satisfies readonly (keyof NodeExtras)[];
export const _nodeFieldsComplete: [Exclude<keyof NodeExtras, typeof NODE_EXTRA_FIELDS[number]>] extends [never] ? true : never = true;
type ModelNodeBase = DrivenSketchNode | RoundedRectangleInsetNode | SketchNode | TextNode | TextReliefNode | CylindricalWrapNode | OffsetFaceNode | ReplaceFaceNode | DeleteFaceNode
  /** `draft` (degrees) leans the walls into the material away from the sketch plane. */
  | RegionExtrudeNode
  | { kind: 'extrude'; sketch: number; height: Dim; from?: Dim; draft?: number; made?: Made; cutDepth?: 'through' }
  | FaceEndExtrudeNode
  /** The sketch turned about its X or Y axis (through `origin`, default the sketch origin) towards +Z. */
  | { kind: 'revolve'; sketch: number; axis: 'x' | 'y'; origin?: [Dim, Dim]; angle: number; /** Any direction in the sketch plane (a picked edge), instead of its X or Y. */ dir?: [number, number]; axisRef?: RevolveAxisRef; made?: Made }
  | { kind: 'translate'; parent: BodyRef; offset: [Dim, Dim, Dim]; made?: Made }
  /** About the axis through `pivot` (none: the origin, as parts placed by rotation steps). */
  | { kind: 'rotate'; parent: BodyRef; axis: Axis; angle: number; pivot?: [Dim, Dim, Dim]; made?: Made }
  | { kind: 'mirror'; parent: BodyRef; plane: 'xy' | 'xz' | 'yz'; keep?: boolean; made?: Made }
  /** About `pivot` (none: the origin). */
  | AlignNode
  | { kind: 'scale'; parent: BodyRef; factor: number; pivot?: [Dim, Dim, Dim] }
  | { kind: 'linear-pattern'; parent: BodyRef; axis: Axis; spacing: Dim; count: number }
  | { kind: 'linear-span-pattern'; parent: BodyRef; axis: Axis; span: number; count: number }
  /** Repeat a current difference's cut; spacing keeps the stored dimension reference. */
  | { kind: 'linear-feature-pattern'; parent: BodyRef; source?: BodyRef; axis: Axis; spacing: Dim; count: number }
  | { kind: 'fill-feature-pattern'; parent: BodyRef; source?: BodyRef; region: FillFeaturePatternRegion; anchor: readonly [number, number]; spacing: Dim; count: number; spacing2: Dim; count2: number }
  | { kind: 'curve-feature-pattern'; parent: BodyRef; source?: BodyRef; path: CurveFeaturePatternPath; spacing: Dim; count: number }
  | { kind: 'rectangular-feature-pattern'; parent: BodyRef; source?: BodyRef; axis: Axis; spacing: Dim; count: number; axis2: Axis; spacing2: Dim; count2: number }
  /** About `axis` through `pivot` (default the origin). */
  | { kind: 'circular-pattern'; parent: BodyRef; axis: Axis; angle: number; count: number; pivot?: [Dim, Dim, Dim]; /** Authored Z spread; absent on legacy patterns. */ span?: number }
  | { kind: 'union'; left: BodyRef; right: BodyRef; made?: Made; bossPattern?: true }
  | { kind: 'intersect'; left: BodyRef; right: BodyRef }
  | { kind: 'difference'; parent: BodyRef; tool: BodyRef; made?: Made }
  /** Axis-aligned rectangular rib; the Kernel requires positive overlap and positive added material on one line-only upright solid. */
  | { kind: 'rib'; parent: BodyRef; min: [Dim, Dim, Dim]; max: [Dim, Dim, Dim] }
  /** Rectangular +Z top relief on one straight-sided upright slab; not text or arbitrary-surface embossing. */
  | { kind: 'rectangular-relief'; parent: BodyRef; min: [Dim, Dim]; max: [Dim, Dim]; depth: Dim; mode: 'emboss' | 'engrave' }
  /** Across `axis` = at, or with `normal` across the plane normal·p = at (an oblique cut: x + y = at for [1, 1, 0]). */
  | { kind: 'split'; parent: BodyRef; at: Dim; axis: Axis; normal?: [number, number, number]; outputSide?: 'negative' | 'positive' }
  /** The sketch swept along straight runs and bends (from the sketch plane up +Z). */
  | { kind: 'sweep'; sketch: number; path: ({ kind: 'straight'; length: Dim } | { kind: 'bend'; radius: Dim; angle: number; toward: 'x' | '-x' | 'y' | '-y' })[] }
  /** The sketch's profile swept along a curve (a NURBS path in mm, copied from a direct curve `name`): faceted. */
  | { kind: 'sweep-curve'; sketch: number; name: string; mode?: 'exact' | 'exact-straight'; path: SweepCurvePath; guide?: { name: string; path: SweepCurvePath }; sectionLaw?: Extract<CadPartFeature, { kind: 'sweep-curve' }>['sectionLaw']; frameLaw?: Extract<CadPartFeature, { kind: 'sweep-curve' }>['frameLaw']; routeBundleMember?: { bundleId: string; memberId: string } }
  /** A ruled loft through sketches at increasing heights (each section's edges to the next one's). */
  /** `from`: the sketches the sections were carried over from, when they lay on offset planes (used by the loft). */
  | { kind: 'loft'; sections: LoftSection[]; smooth?: boolean; from?: number[]; /** World-mm seam controls, copied on authoring and passed to the kernel unchanged. */ guide?: LoftInput['guide']; /** Ordered pair of world-mm guide snapshots. */ guides?: LoftInput['guides'] }
  /** A body read from a STEP file (the file's text is kept in the document). */
  /** `solids`: how many solids the file holds when more than one; each is then its own body (side `part<k>`). */
  | { kind: 'import'; name: string; step: string; solids?: number }
  /** A closed triangle mesh (an STL or OBJ file's, scaled to mm from `unit`): welded vertices, three indices a triangle. */
  /**
   * A mesh: its arrays inline (`positions`, `indices`: files from before M1, and small tests), or named by blob
   * (`blob`: the SHA-256 of each array, kept in the blob store and the file's container; engine/blobs.ts).
   */
  | { kind: 'mesh'; name: string; unit: string; positions?: number[]; indices?: number[]; blob?: { positions: string; indices: string }; /** 'facets' (imports from F0 on): mesh regions; absent: one planar face per flat group, as before. */ representation?: 'facets'; /** A mesh in several closed pieces (facets only): each its own body, `b<k>_part<j>`. */ pieces?: number; /** Its repair (M3, D47): a recorded step over the original arrays, which stay. */ repair?: MeshRepairRecord; /** Where it crosses itself (not repaired; Booleans refuse it): how often, and up to 64 places. */ crossings?: { count: number; at: [number, number, number][] }; /** 'infill' (AM7b, O60): a print infill inside an exact body — in the mass and 3MF, left out of STEP. */ role?: 'infill' }
  /**
   * A modelled ISO metric thread: a rod below `seat`, a hex head bolt (`hex`) or a hex nut (`hex.internal`).
   * `form`: helical B-spline faces (`.thread#k`, `.end`, `.seat`, `.head`, `.hex0–5`), written on every new node;
   * left out (nodes saved before 2026-10-18), a faceted helix whose `.facetK` names keep resolving.
   */
  | { kind: 'thread'; diameter: number; pitch: number; center: [number, number]; seat: number; length?: number; hex?: { across: number; height: number; internal?: true }; form?: 'helical' | 'faceted'; made?: Made }
  /** Hollowed to walls `thickness` thick, the named faces removed (none: a closed hollow). */
  | { kind: 'shell'; parent: BodyRef; thickness: Dim; open: string[]; join?: 'sharp' | 'arc'; floorThickness?: number; ceilingThickness?: number }
  | { kind: 'shell-walls'; parent: BodyRef; opening: string | null; secondOpening?: string; thirdOpening?: string; fourthOpening?: string; walls: Record<string, number>; sigs: Record<string, Sig> }
  /** Edges by their persistent B-rep names (they follow the features, so edits keep the selection). */
  | { kind: 'chamfer'; parent: BodyRef; edges: string[]; distance: Dim }
  /**
   * Sheet metal (R12.1, D116; the kernel's `sheet-base` / `sheet-contour`): each carries the sheet's rules — `thickness`,
   * `bendRadius` (the bends' inner radius) and `kFactor` (the neutral layer at R + K·T). A plate from a sketch, T thick
   * (`reverse`: below its plane); or an open `path` in a plane (one skin of the sheet, the material to its `side`) bent
   * at each corner and extruded `width` along the plane's normal.
   */
  | ({ kind: 'sheet-base'; sketch: number; thickness: Dim; bendRadius: Dim; reverse?: boolean } & SheetK)
  | ({ kind: 'sheet-contour'; path: [Dim, Dim][]; plane?: DocPlane; side: 'left' | 'right'; width: Dim; thickness: Dim; bendRadius: Dim } & SheetK)
  /**
   * An edge flange (R12.3, D118; the kernel's `sheet-flange`) on a sheet's straight edge, kept by its persistent name in
   * `edges` (one: the fillet's references, signatures and re-matching serve it as they do a fillet's edges).
   */
  /** A corner relief (R12.3b, D119; the kernel's `sheet-corner-relief`): the corner kept by its edge's name, as a flange's. */
  | { kind: 'sheet-corner-relief'; parent: BodyRef; edges: [string]; shape: 'square' | 'round'; size: Dim }
  | { kind: 'sheet-flange'; parent: BodyRef; edges: [string]; length: Dim; angle?: number; bendRadius?: Dim; measure?: 'outer' | 'inner' | 'tangent'; position?: 'material-inside' | 'material-outside' | 'bend-outside'; offsets?: [Dim, Dim]; relief?: { kind: 'rectangular' | 'obround'; width: Dim; depth: Dim } | { kind: 'none' } }
  /**
   * A structural member (FR1, D123; the kernel's `frame-member`): a `section` square to the line `start` → `end`, extruded
   * its length. Its `anchor` (default the centroid) on the line, the section moved by `offset`, its y along `up` (default
   * +Z) made square to the line, turned `roll` degrees. Sections by kind and their dimensions (none defaulted in the kernel)
   * or a closed sketch (node `sketch`). `estimates`: the section's fields still at a first-try value the studio filled in
   * (a radius, the T-slot's slot sizes) — the body's panel flags them; editing one drops it (D123).
   */
  /**
   * A frame (FR2, D124; the kernel's `frame`): a skeleton of `points` and `segments` (pairs of point indices, from → to),
   * one member along each, each its own body (side `part<k>`; one segment: `solid`). The frame's section and placement hold
   * for every member unless `overrides` sets one apart. `estimates` as a member's.
   */
  /** FRf (O121): a skeleton — points and straight segments several frames follow (`follows`); it makes no body. */
  | { kind: 'skeleton'; points: [Dim, Dim, Dim][]; segments: [number, number][]; name?: string; /** FRg (O122): its 3D constraints (frames/sketch3d.ts), a length's, distance's or angle's value a number or a parameter (O140); its points stored solved. */ constraints?: BoundConstraint3D[] }
  /**
   * `follows` (FRf, O121): the frame's points and segments are a skeleton's, or a sketch's straight edges lifted by its
   * plane, read at every evaluation (its own `points`/`segments` then a copy, not read for geometry).
   */
  | { kind: 'frame'; follows?: FrameFollows; points: [Dim, Dim, Dim][]; segments: ModelFrameSegment[]; bends?: ModelFrameBend[]; section: MemberSection; anchor?: FrameAnchor; offset?: [Dim, Dim]; roll?: number; mirror?: boolean; up?: [number, number, number]; overrides?: FrameOverride[]; corners?: FrameCorners; trims?: FrameTrim[]; estimates?: string[] }
  | { kind: 'frame-member'; section: MemberSection; start: [Dim, Dim, Dim]; end: [Dim, Dim, Dim]; anchor?: FrameAnchor; offset?: [Dim, Dim]; roll?: number; up?: [number, number, number]; estimates?: string[] }
  /** An open surface (copied from a direct surface `name`) thickened into a solid along its normal: faceted. */
  /**
   * An associative ruled band surface (B2): an exact sheet joining the kernel-named edge chain on body `a.parent` to the one
   * on `b.parent`. Both bodies stay bodies (referenced, not consumed). Edge names are the kernel's, in pick order, at
   * most 32 per side; a name may stand on one side only. Its names are strict: the stored signatures only ever refuse
   * or hold, never retarget (references.ts). Thickening waits on exact thicken (#2258), so none is stored.
   */
  | { kind: 'band-surface'; version: 1; a: BandSide; b: BandSide; flip?: true }
  | { kind: 'thicken'; name: string; surface: { degreeU: number; degreeV: number; knotsU: number[]; knotsV: number[]; controlPoints: [number, number, number][][]; weights: number[][] }; thickness: Dim; side?: 'normal' | 'reverse' | 'both'; mode?: ThickenOptions['mode'] }
  /**
   * An involute spur gear (R6a, issue #2167, D53–D54): module, teeth and face width, standing on z `from` about
   * `center`, turned `rotation` degrees; 20°, profile shift x from −0.5 to 1 (R6a.5a, D57). `generator` the version that made it
   * (kept with the document). With `mesh` (R6a.4b, D56) it meshes with an earlier gear (node `mesh.gear`): beside it
   * along `direction` (degrees from +X) at `centerDistance` (default the nominal m(z1 + z2)/2), turned to mesh (plus
   * `phase` degrees) and following its turn by −z1/z2 — its own centre, `from` and rotation then unused. The gear it
   * meshes with is referenced, not consumed (both stay bodies): `usesOf`, not `parentsOf`. `spur-gear@1` (R12b.1a, D130):
   * the root the basic rack generates, its tip radius `toolTipRadius` (default 0.38 m) — spur gears; `@0` the schematic root.
   */
  /**
   * A rack (R6a.5b, D58): its pitch line from `origin` along `angle` degrees, teeth to its left, the back `height`
   * below the line, standing on z `from`; with `mesh` under an earlier spur gear (node `mesh.gear`), its pitch line at
   * `centerDistance` (default r + x m) across `direction` (default −90°: below), slid to mesh (plus `phase` mm) and
   * travelling with the gear's turn. Referenced, not consumed, as a meshing gear's other gear.
   */
  /**
   * A library part (LIB3, D63): ordinary part-model features as the library made them, kept with the document (it
   * opens and evaluates without the library), and where they came from — `library` (id, version, part, variant,
   * values) — to regenerate them when the library is there. `prefix` keeps their ids apart from other library parts';
   * `outputs` are the features whose bodies are the part; `interfaces` its mating frames and faces (LIB2); `warnings`
   * its estimates and caveats, said on the body.
   */
  | { kind: 'library'; name: string; library: CadLibraryOrigin; prefix: string; features: CadPartFeature[]; outputs: string[]; interfaces: CadLibraryInterface[]; warnings: string[];
      /**
       * Added to a body (R6b, D65): turned (degrees about X, then Y, then Z) and moved into place, then united with
       * `addTo` — one step; `on` the face it was put on (its name for re-matching, the point picked) and the
       * context its checks were given (the wall there).
       */
      placement?: { rotation: [number, number, number]; position: [number, number, number] }; addTo?: BodyRef; on?: { face: string; point: [number, number, number] }; context?: Record<string, number>;
      /** Taken from `addTo` instead of united with it (an insert's hole, R6b.2). */
      cut?: boolean }
  | { kind: 'rack'; module: Dim; teeth: number; faceWidth: Dim; height: Dim; thicknessReduction?: Dim; origin: [number, number]; angle?: number; from?: number; mesh?: RackMesh; generator: 'spur-rack@0' | 'spur-rack@1'; rootFillet?: Dim }
  /**
   * An internal (ring) gear (R12b.2a, D132): module (a helical one's normal module, `helixAngle` and `hand` — its
   * pinion's hand), teeth, face width and the rim's outer diameter `rim`; profile shift x2, thickness reduction; standing
   * on z `from` about `center`, turned `rotation` degrees (tooth 1 on +X at 0). A gear meshes inside it by its `mesh`.
   */
  | { kind: 'internal-gear'; module: Dim; helixAngle?: number; hand?: 'right' | 'left'; teeth: number; faceWidth: Dim; rim: Dim; profileShift?: number; thicknessReduction?: Dim; center: [number, number]; from?: number; rotation?: number; generator: 'internal-gear@0' | 'internal-gear@1';
    /** x2 left at the Internal gear command's default 0.5 (D132): its notes say so, as an estimate's would. */
    shiftDefault?: boolean;
    /** `internal-gear@1` (R12b.2b, D133): the pinion-type cutter that cuts its root — teeth, shift, tip radius (the default an estimate). */
    cutter?: { teeth: number; shift?: number; tipRadius?: Dim } }
  /**
   * A straight bevel gear (R12b.3, D134): the spherical involute, standard proportions, spherical ends. Module at the
   * heel, teeth, its mate's teeth and the shaft angle (90° by default) fix its pitch cone; face width along the cone;
   * a bore, a thickness reduction. Its apex at (`center`, `from`), its axis +Z (the teeth above the apex), turned
   * `rotation` degrees; or meshing with another bevel gear by `mesh` — the same apex, its axis at the shaft angle toward
   * `direction`, a space facing the other's tooth plus `phase` degrees. A meshing gear's module, teeth, mate and shaft
   * angle are its driver's (kept in step: the driver's mate is this one).
   */
  | { kind: 'bevel-gear'; module: Dim; teeth: number; mateTeeth: number; shaftAngle?: number; faceWidth: Dim; bore?: Dim; thicknessReduction?: Dim; center: [number, number]; from?: number; rotation?: number; mesh?: BevelMesh; generator: 'bevel-gear@0';
    /**
     * A spiral bevel gear (R12b.4, D135), the ideal conjugate (flagged as an ideal model): mean spiral angle, hand, the
     * circular trace's cutter radius (`cutterEstimate`: the command's default, the mean cone distance — an estimate). A
     * meshing gear's is its driver's, the other hand.
     */
    spiral?: { angle: number; hand: 'right' | 'left'; cutterRadius: Dim; cutterEstimate?: boolean } }
  /**
   * A cylindrical worm (R12b.5, D136), ZI or ZA, meshing with a helical gear (its wheel, at β = the worm's lead angle):
   * starts, length, bore, axial thickness reduction; its axial module, diameter and hand are the wheel's (m_x = m_n /
   * cos β, d1 = z1 m_x / tan β), so it stays in step as the wheel is edited.
   */
  /**
   * A throated (single-enveloping) worm wheel (R12b.6, D137): cut by a hob of its ZA worm's thread — the worm's axial
   * module, starts, reference diameter and hand — its teeth, face width (centred on its mid-plane), bore, the spaces
   * widened by `thicknessReduction`; its axis +Z through `center` from `from`, turned `rotation`.
   */
  | { kind: 'worm-wheel'; module: Dim; starts: number; diameter: Dim; hand: 'right' | 'left'; teeth: number; faceWidth: Dim; bore?: Dim; thicknessReduction?: Dim; center: [number, number]; from?: number; rotation?: number; generator: 'worm-wheel@0' }
  /**
   * A compression spring (R12c.1a, D153): round wire `wire` (d) on a mean coil diameter `diameter`, its active coils,
   * the body's `pitch` or the `freeLength`, its hand and ends (closed and ground by default; a dead coil each end); the
   * shear modulus G (MPa) for the rate — the command prefills steel's, flagged `shearModulusEstimate` until edited —
   * and a working `load` (N). Its axis +Z through `center` from `from`, the wire starting `rotation` degrees from +X.
   * R12c.1b (D154): `type` extension — close-wound unless `pitch`, `hooks` machine-loop or crossover, the user's
   * `initialTension` (N); torsion — `legLengths` along the coil's tangent, E (`youngsModulus`, MPa; steel's prefilled and
   * flagged an estimate) and a working `moment` (N·mm). `ends` is a compression spring's.
   */
  | { kind: 'spring'; type?: 'extension' | 'torsion'; wire: Dim; diameter: Dim; activeCoils: number; pitch?: Dim; freeLength?: Dim; hand: 'right' | 'left'; ends?: 'open' | 'closed' | 'closed-ground'; shearModulus?: number; shearModulusEstimate?: boolean; load?: number;
    hooks?: 'machine-loop' | 'crossover'; initialTension?: number; legLengths?: [number, number]; youngsModulus?: number; youngsModulusEstimate?: boolean; moment?: number; center: [number, number]; from?: number; rotation?: number; generator: 'spring@0' }
  /**
   * A disc cam (R12c.6a, D160): its `follower` roller | flat, `motion` translating (the default; its line `offset` off the
   * centre) or oscillating (`pivotDistance`, a roller's `armLength`, a face's `faceOffset`), the `roller` radius, the
   * `base` circle, the program's `segments` — { angle (degrees), to (the follower's position: mm, or the arm's degrees;
   * omitted, a dwell), law } from 0 round to 0 over 360° — `thickness`, `bore`; `pressureAngleLimit` when the user gives
   * one (else 30° translating, 35° oscillating: rules of thumb, flagged estimates). Its axis +Z through `center` from
   * `from`; the cam turns counter-clockwise, the follower above it at `rotation` 0.
   */
  | { kind: 'cam'; follower: 'roller' | 'flat'; motion?: 'translating' | 'oscillating'; base: number; roller?: number; offset?: number; pivotDistance?: number; armLength?: number; faceOffset?: number;
    segments: { angle: number; to?: number; law?: CamLawName }[]; thickness: number; bore?: number; pressureAngleLimit?: number; center: [number, number]; from?: number; rotation?: number; generator: 'cam@0' }
  /**
   * R12c.6b (D161): drive elements from the user's drive rows (`drives`, by id; none built in). A `sprocket` for a chain
   * row — its tooth form derived (pivot-clearance), the tip Ø and width the user's; a `pulley` for a belt row (timing,
   * V or flat: the row's kind says which); a `belt` (or chain) on two wheels `wheels` (sprocket or pulley nodes of its
   * row: their pitch circles and centres give its path; it refers to them, not built on them); a `coupling`'s envelope,
   * a bought item. Each wheel on its axis +Z through `center` from `from`.
   */
  | { kind: 'sprocket'; row: string; teeth: number; tip: number; width: number; seat?: number; bore?: number; center: [number, number]; from?: number; rotation?: number; generator: 'sprocket@0' }
  | { kind: 'pulley'; row: string; teeth?: number; diameter?: number; grooves?: number; width?: number; crown?: number; bore?: number; center: [number, number]; from?: number; rotation?: number; generator: 'pulley@0' }
  | { kind: 'belt'; row: string; wheels: [number, number]; rounding?: 'whole' | 'even'; generator: 'belt@0' }
  | { kind: 'coupling'; row: string; center: [number, number]; from?: number; rotation?: number; generator: 'coupling@0' }
  /**
   * A shaft (R12c.3a, D156): steps along +Z from `from` through `center` — each a diameter and a length, a fillet at the
   * shoulder after it, an undercut, ring grooves and keyseats — end chamfers and cross holes. Every size is the user's
   * (the command's prefills are estimates, said so in its labels).
   */
  | { kind: 'shaft'; steps: { diameter: Dim; length: Dim; fillet?: number; undercut?: { width: number; depth: number }; grooves?: { diameter: number; width: number; at: number }[]; keyseats?: { width: number; depth: number; length: number; offset: number; ends?: 'square' | 'end-mill' | 'disc'; cutterRadius?: number; angle?: number }[] }[];
      chamfers?: [number, number]; holes?: { diameter: number; at: number; angle?: number }[]; center: [number, number]; from?: number; rotation?: number; generator: 'shaft@0' }
  /**
   * What goes on a shaft (R12c.3b, D157): a parallel key in keyseat `keyseat` of the shaft node `shaft` (its height, the
   * seat's width and length by default), checked against the hub keyway node `hub`; a keyway cut into a body's bore
   * `face`; a retaining ring's envelope in groove `groove`; a pin in cross hole `hole`. Sizes are the user's (the
   * commands' prefills are labelled estimates); they refer to the shaft and the keyway, not built on them.
   */
  /**
   * A rolling bearing (R12c.4, D158): the envelope of the user's catalogue row `row` (an id in `bearings`; none built in)
   * on step `step` of the shaft node `shaft` against the shoulder at the step's `against` end; `housing` a body node whose
   * bore takes it; the seats' fit classes from the document's fit tables. It refers to them, not built on them.
   */
  /**
   * An O-ring gland (R12c.5, D159): its groove cut into a body's `face` — piston (a shaft's outside, sealing on a bore of
   * Ø `seal`), rod (a bore, sealing on a rod of Ø `seal`) or face (a flat face, `depth` deep about `center`) — for the
   * user's ring row `ring` (an id in `orings`; none built in); the groove's bottom (or inner) Ø `diameter`, its `width`,
   * `at` along the face; the seal's and the groove's classes from the fit tables. An `oring` is the ring in a gland node.
   */
  | { kind: 'oring-gland'; parent: BodyRef; face: string; gland: 'piston' | 'rod' | 'face'; ring: string; diameter: number; width: number; at?: number; depth?: number; center?: [number, number, number]; seal?: number; sealClass?: string; grooveClass?: string }
  | { kind: 'oring'; gland: number }
  /**
   * R12c.7 (D162): a connector's opening cut into a flat `face` of its body at `center`, its width turned `rotation`
   * degrees about the face's normal, from the user's connector row `row` (an id in `connectors`; none built in); a
   * `connector-body` is the row's mating body seated in that opening (it refers to it). The command also writes the
   * row's keep-out, in front of the opening, to the part's keep-outs (A6.3).
   */
  | { kind: 'connector-opening'; parent: BodyRef; face: string; row: string; center: [number, number, number]; rotation?: number }
  | { kind: 'connector-body'; opening: number }
  /**
   * FRk1 (D165): a `gusset` in the corner of two members of the frame node `frame` at its skeleton `point` (`members`
   * where more meet; `along` 1 or −1 on a member running through), legs [l1, l2] along their inner faces, `clip` off the
   * corner, `thickness`, `offset` off the members' plane; an `end-cap` over a member's square end or `inset` in its bore.
   * Each refers to the frame (not built on it) and is a body of its own.
   */
  | { kind: 'gusset'; frame: number; point: number; members?: [number, number]; along?: 1 | -1; legs: [number, number]; thickness: number; clip?: number; offset?: number }
  | { kind: 'end-cap'; frame: number; member: number; end: 'start' | 'end'; fit: 'over' | 'inset'; thickness: number }
  | { kind: 'bearing'; row: string; shaft: number; step: number; against: 'start' | 'end'; housing?: number; housingRef?: BearingHousingRef; shaftClass?: string; housingClass?: string }
  | { kind: 'key'; shaft: number; keyseat: number; height: number; width?: number; length?: number; ends?: 'round' | 'square'; hub?: number }
  | { kind: 'keyway'; parent: BodyRef; face: string; width: Dim; depth: Dim; angle?: number }
  | { kind: 'retaining-ring'; shaft: number; groove: number; thickness: number; outerDiameter: number; /** The user's ring row it is checked against (O139); none: an estimate. */ row?: string }
  | { kind: 'pin'; shaft: number; hole: number; diameter?: number; length?: number; fit?: boolean }
  | { kind: 'worm'; starts: number; form: 'ZI' | 'ZA'; length: Dim; bore?: Dim; thicknessReduction?: Dim; mesh: BevelMesh; generator: 'worm@0' }
  | { kind: 'gear';
    /** The module; a helical gear's normal module m_n (R6a.5c: `helixAngle` degrees and `hand`; a meshing gear takes the other's angle, opposite hand). */
    module: Dim; helixAngle?: number; hand?: 'right' | 'left'; teeth: number; faceWidth: Dim; profileShift?: number; bore?: Dim; thicknessReduction?: Dim; center: [number, number]; from?: number; rotation?: number; mesh?: GearMesh; generator: 'spur-gear@0' | 'spur-gear@1'; toolTipRadius?: Dim }
  /**
   * A SubD cage (SD1, D51): quads counter-clockwise from outside, optional infinitely sharp creases (pairs of vertex
   * numbers); the body is its exact limit surface, bicubic B-spline faces `<id>.patch<k>` (a sheet when the cage has a boundary).
   */
  // (`mirror`: the cage is one half, mirrored across that plane through the origin for the body, R8.2, D81.)
  | { kind: 'subd'; name: string; cage: { positions: number[]; faces: number[][]; creases?: [number, number][] }; mirror?: 'x' | 'y' | 'z'; made?: Made }
  /** Direct surfaces (copied, by their names) sewn along their edges into one closed solid; edges `tolerance` mm apart still meet. */
  | { kind: 'sew'; names: string[]; surfaces: { degreeU: number; degreeV: number; knotsU: number[]; knotsV: number[]; controlPoints: [number, number, number][][]; weights: number[][] }[]; tolerance?: number }
  /** Draft on named side faces: angle in degrees, signed principal pull (default +Z), neutral world coordinate in mm (default the body's minimum for positive pull, maximum for negative pull). */
  | { kind: 'draft'; parent: BodyRef; faces: string[]; angle: number; pull?: Axis | '-x' | '-y' | '-z'; neutral?: Dim;
    /** An original straight edge shared by the moving face and its start support. On rotated rectangular stock an omitted pull follows that support. */
    hingeEdge?: string }
  /** Full round (a face fillet) of named flat +Z rectangular tops: each a half cylinder across its width, along `along` (default its longer side). */
  | { kind: 'full-round'; parent: BodyRef; faces: string[]; along?: 'x' | 'y' }
  /** A face fillet of `radius` between two faces that need not touch — two planes, a plane and a cylinder across or along its axis, two parallel cylinders, cones, spheres and tori with planes and cylinders about one axis, faces at any angle by the rolling ball: the round tangent to both, filled at an inside corner, cut at an outside one. */
  | { kind: 'face-fillet'; parent: BodyRef; faces: [string, string]; radius: Dim }
  /** A modelled ISO metric thread on one whole cylindrical face: a shaft's at its diameter, a hole's (its tap drill) at `diameter`, `clearance` (default 0.04 mm) clear of a bolt's; from `end` over `length` (default the face), `relief` short of a shoulder; right hand unless `hand` is left. */
  | { kind: 'face-thread'; parent: BodyRef; face: string; pitch: Dim; diameter?: Dim; length?: Dim; end?: '+' | '-'; relief?: Dim; clearance?: number; hand?: 'left' }
  /** IM7b (O113): a face split along its isocline n·d = 0 for the pull (the kernel's split-face, D149): its pieces `<face>#1` (the + side), `<face>#2` …, or `names`. */
  | { kind: 'split-face'; parent: BodyRef; face: string; pull: [number, number, number]; names?: string[] }
  /** `radii` (R10.5, D100): a varying radius, given at points of the edges; `radius` then the first point's. `atEnd`: the point is a chain end and follows it when earlier features move it. `section` (R10.5b, D103): a conic or G2 section (default a circle). */
  | { kind: 'fillet'; parent: BodyRef; edges: string[]; radius: Dim; radii?: { at: [number, number, number]; radius: Dim; atEnd?: true; fraction?: number }[]; section?: FilletSection }
  /** Along `axis` (default z) through the body; `side` is the face it was picked on (default max). */
  /** A body in several pieces made bodies of their own (`b<i>_part<k>`). */
  | { kind: 'separate'; parent: BodyRef }
  /**
   * A mesh body simplified (R9, D85): to `ratio` of its triangles (or `triangles`), no collapse past `maxError` mm; its
   * faces keep their regions and names, its regions' boundaries and open edges kept as lines (and, with `featureAngle`,
   * edges sharper than it). The kernel's `decimate` feature; its report in the body's notes.
   */
  | { kind: 'decimate'; parent: BodyRef; ratio?: number; triangles?: number; maxError?: number; featureAngle?: number }
  /** `thread`: a tapped hole's cosmetic thread (the hole is its tap drill), e.g. "M6×1"; studio-only. */
  | { kind: 'blind-drill-hole'; parent: BodyRef; center: [Dim, Dim]; radius: Dim; depth: Dim; face: string }
  | { kind: 'hole'; parent: BodyRef; center: [Dim, Dim]; radius: Dim; axis?: Axis; side?: 'min' | 'max'; depth?: Dim; thread?: string; pattern?: HolePattern;
    /** The command that made it with the steps before it (O14: a mount's last hole). */ made?: Made;
    /** The face it goes into, by name (D148): its depth and countersink from that face's plane, not the body's extreme. */ face?: string;
    /** A 90° countersink: its diameter at the face (the kernel cuts it with the hole). */ countersink?: number;
    /** (Older documents: a countersink's diameter for the callout only, its cone the three steps after the hole.) */ csk?: number };

/**
 * Copies of a hole on its face, the first at its centre: `count` in a row `step` apart (in the face's two
 * coordinates), or `count` evenly round `about` (a bolt circle). The kernel gets one hole per copy.
 */
/** A fillet's section between its contacts (R10.5b, D103): a conic of rho in (0, 1), or G2 (tension in (0, 1), default 0.5). */
export type FilletSection = { kind: 'conic'; rho: number } | { kind: 'g2'; tension?: number };
export type HolePattern = { count: number; step: [number, number] } | { count: number; about: [number, number] };
/** The stored centre coordinate order for a hole along each axis. */
export const HOLE_PLANE = { x: ['y', 'z'], y: ['x', 'z'], z: ['x', 'y'] } as const satisfies Record<Axis, readonly [Axis, Axis]>;
/** The centres of a hole's copies (just its centre without a pattern). */
export function holeCentres(center: readonly number[], p?: HolePattern): [number, number][] {
  const c: [number, number] = [Number(center[0]), Number(center[1])], r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  if (!p || p.count <= 1) return [c];
  if ('step' in p) return Array.from({ length: p.count }, (_, j) => [r6(c[0] + p.step[0] * j), r6(c[1] + p.step[1] * j)]);
  const dx = c[0] - p.about[0], dy = c[1] - p.about[1];
  return Array.from({ length: p.count }, (_, j) => { const a = 2 * Math.PI * j / p.count, cs = Math.cos(a), sn = Math.sin(a); return [r6(p.about[0] + dx * cs - dy * sn), r6(p.about[1] + dx * sn + dy * cs)]; });
}

import type { RenderSettings } from './render';
import type { SketchRule } from '../sketch/terms';
import type { SketchLinearPattern } from '../sketch/linearPattern';
import type { SketchReferenceDimension } from '../sketch/referenceDimensions';
import type { DirectGeometry } from './direct';
import type { DrawingSettings } from '../drawing/types';
import { type Mate } from '../assembly/mates';
import { rotationMatrix, rotationSteps } from './placement';
import { flattenAssembly } from './flatten';
import { bodyDocOf, savedInstanceOf } from '../assembly/flexible';
import { cutBase, cutsOf, partBoxOf } from './assemblyCut';
import { bodyKeyFor, featureId, nextSerial, nodeIndexOf as nodeIndexOfLocal, withIds } from './ids';
import type { Sig } from './references';
import type { Requirement } from './schema/spec';
import type { CadLibraryInterface, CadLibraryManifest, CadLibraryOrigin, CadPartFeature, MeshRepairReport, MeshRepairSteps } from '@barocss/cad';
import type { HistoryEntry, Proposal } from './schema/proposals';

/**
 * A mesh's repair as a recorded, reversible step (M3, D47): the steps asked, the arrays they gave (their own blobs:
 * positions, indices, and each triangle's fill patch or −1) and the report. The node's own `blob` stays the import:
 * changed steps are run again from it, and removing the record is the mesh as imported.
 */
export interface MeshRepairRecord { steps: MeshRepairSteps; result: { positions: string; indices: string; fill: string }; report: MeshRepairReport }

/** A drawing's reference underlay (O68): polylines and texts in its plane's coordinates (mm). */
export interface DocUnderlay { id: string; name: string; plane?: DocPlane; draft?: string; hidden?: boolean; polylines: [number, number][][]; texts: { at: [number, number]; text: string; height: number; angle: number }[]; counts: Record<string, number> }
/** Saved print display controls. Omitted values remain omitted; they do not author a build direction. */
export interface PrintPreviewSettings {
  version: 1;
  /** Zero-based layer index, independent of the current display's layer count. */
  layer?: number;
  /** The layer height, mm; absent keeps the existing 0.2 mm estimate. */
  layerHeight?: number;
  supports?: boolean;
  printed?: boolean;
}
/** A fixed-topology route bound to one translated virtual tie, in world millimetres. */
export interface RouteBundleMember {
  id: string;
  curveObjectId: string;
  sourceKey: string;
  geometryId: string;
  handleKey: string;
  sourceRevision: string;
  sourceCanonical: string;
  offsetMM: [number, number, number];
  sweepFeatureId: string;
  profileFeatureId: string;
}
export interface RouteBundle {
  id: string;
  version: 1;
  kind: 'two-open-curves-one-translation-tie';
  frame: 'world-mm';
  tie: { id: string; anchorMM: [number, number, number] };
  members: [RouteBundleMember, RouteBundleMember];
}
export interface StudioDoc {
  format: 'barocss-cad-model';
  /** 4: explicit route bundles; 3: stable body keys (schema 1 and 2 files are refused on read, D365). */
  schema: 3 | 4;
  /** The next feature serial to hand out (`n<nextId>`): ids are never used twice, see engine/ids.ts. */
  nextId?: number;
  units: 'mm';
  parameters: Record<string, number>;
  /**
   * Libraries written for this document (LIB4, D64), by an agent or a person: data, checked on load like any other;
   * an agent's stays marked until a person confirms it (and only then may it be shared with the team).
   */
  /** Conversation file evidence, separate from strict row source/estimate fields. */
  rowSources?: { version: 1; rows: import('./rowSources').RowSupply[] };
  libraries?: { library: CadLibraryManifest; authoredBy: 'agent' | 'person'; confirmed?: boolean }[];
  /** The process the part is made by (R6b.7, D67): a process profile's id (injection, fdm, sla, sls, mjf) — its rules' thresholds. */
  process?: string;
  /** The printer it is printed on (AM1, D72): a printer profile's id — its build volume; its process the part's. */
  printer?: string;
  /** How it lies in the printer (AM3–AM4): the build direction in the part's coordinates (up from the bed), chosen or given. */
  print?: { direction: [number, number, number] };
  /** Print display state (G23), separate from the authored build direction. */
  printPreview?: PrintPreviewSettings;
  /** How it is moulded (IM1, O77; versioned): the pull direction (the mould opens along it), the surface finish (an injection profile's finish id: its least draft) and the halves the person set (IM5). */
  mould?: { version: 1; pull?: [number, number, number]; finish?: string; /** IM5 (O81): the person's halves, by face name — they decide a wall along the pull or a straddling face. */ sides?: Record<string, '+' | '-'> };
  /**
   * How it is machined (CNC7b, O102; versioned): the shop's stock list — loaded by the user, none built in (D121's
   * pattern) — and the allowance per face (mm; unset, an estimate of 1 mm is taken and said).
   */
  machining?: { version: 1; stock?: StockRow[]; allowance?: number };
  /** IM8b (O108): casting's pattern — the faces machined after casting (by name), and the user's own machining allowance (mm a face) and shrinkage (a ratio, mm/mm); unset, the table's. */
  casting?: { version: 1; machined?: string[]; machiningAllowance?: number; shrink?: number; /** IM8c (O109): where the metal comes in (a point on the part, mm), the person's: hot spots are fed from it. */ gate?: [number, number, number] };
  /** FRb (O116): how frames are cut — the shop's stock lengths (loaded by the user, none built in) and the saw's kerf (mm; unset, an estimate is taken and said). */
  /** R12c.2 (D155): fit tables the user loads (none built in), cylindrical faces' classes by face name, declared hole–shaft pairs (engine/fits.ts). */
  fits?: import('./fits').StudioFits;
  /** R12c.4 (D158): the user's bearing catalogue rows (none built in), each citing its source or flagged an estimate. */
  bearings?: { version: 1; rows: import('@barocss/cad').BearingRow[] };
  /** R12c.5 (D159): the user's O-ring rows (none built in), each citing its source or flagged an estimate. */
  orings?: { version: 1; rows: import('@barocss/cad').ORingRow[] };
  /** R12c.6b (D161): the user's drive rows — chains, belts (timing, V, flat) and couplings; none built in, each citing its source or flagged an estimate. */
  drives?: { version: 1; rows: import('@barocss/cad').DriveRow[] };
  /** R12c.7 (D162): the user's connector rows — the opening, the mating body, the keep-out — none built in, each citing its source or flagged an estimate. */
  connectors?: { version: 1; rows: import('@barocss/cad').ConnectorRow[] };
  /** The user's retaining-ring rows (O139): none built in. */
  rings?: { version: 1; rows: import('./rings').StudioRingRow[] };
  /** The person's fastener rows (F9): what a placed fastener is bought as; none built in. */
  fasteners?: { version: 1; rows: import('./fastenerRows').StudioFastenerRow[] };
  /** The person's fastener sizes (O7): how each thread size is drawn and holed, one row per size, from their file. */
  fastenerSizes?: { version: 1; rows: import('./fastenerSizeRows').StudioFastenerSizeRow[] };
  /** The person's casting rules (O7c): die and sand casting's limits and allowance tables, from their file. */
  castingRules?: { version: 1; rows: import('./castingRuleRows').StudioCastingRuleRow[] };
  /** The person's mount rows (O14): how a motor, servo or bearing unit fixes to a face, from their datasheet file. */
  mounts?: { version: 1; rows: import('./mountRows').StudioMountRow[] };
  frames?: { version: 1; stock?: FrameStockRow[]; kerf?: number; /** Shared material accounting, explicitly chosen; no automatic policy migration. */ beadOwnership?: BeadOwnership; /** FRc (O117): the user's section library — none built in (D122); a frame's section may name a row. */ sections?: FrameSectionRow[]; /** FRd1 (O118): the person's welds, by joint id (frames/welds.ts) — kind, size (mm), all round, the bore welded or not (theirs alone), notes; unset, the rule's. */ welds?: { joint: string; kind?: 'fillet' | 'butt'; size?: number; allRound?: boolean; inner?: boolean; notes?: string }[] };
  /** Saved sets of parameter values by name (a configuration applies its set). */
  configurations?: Record<string, Record<string, number>>;
  /** O11: the assembly's inputs, their bindings and its variants (engine/schema/variability; assembly/variability). */
  variability?: import('./schema/variability').Variability;
  /**
   * New revisions of placed parts waiting to be accepted, by part definition (PartInstance.part.id):
   * loaded on purpose, they change no instance until accepted.
   */
  pendingParts?: Record<string, { doc: StudioDoc; rev: string; name: string }>;
  nodes: ModelNode[];
  outputs: Record<string, BodyRef>;
  /** How the part is rendered (the Render workspace); absent until first rendered. */
  render?: RenderSettings;
  /** NURBS curves and surfaces beside the model (imported CAD sources and what tools made of them). */
  direct?: DirectGeometry;
  /** Explicit base-document route bindings; legacy copied sweeps have no field. */
  routeBundles?: RouteBundle[];
  /** Other parts placed beside this one (a simple assembly). */
  instances?: PartInstance[];
  /** The 2D drawing of the part (the Drawing workspace); absent until first drawn. */
  drawing?: DrawingSettings;
  /**
   * Bodies' own names, colours and visibility, by the feature each body was first made by (`b<k>` for its
   * stable id `n<k>`, with `_<side>` for a split's or an import's parts): they stay with a body as features are
   * added to it, and as features before it are deleted or moved.
   */
  bodies?: Record<string, BodyLook>;
  /** Mates placing instances by their faces (see assembly/mates.ts). */
  mates?: Mate[];
  /** Patterns of instances: a seed instance repeated along a line or about an axis (assembly/patterns.ts); the occurrences are regenerated into `instances`. */
  instancePatterns?: InstancePattern[];
  /** Cuts across placed parts, made in the assembly's frame (roadmap 10 ⑤, assembly/cuts.ts): the placed documents carry them, the definitions never do. */
  assemblyCuts?: AssemblyCut[];
  /** Instruction steps over the placed parts (roadmap 10 ⑥, assembly/steps.ts): an ordered explanation of how the assembly goes together. Presentation only: nothing here changes a placement, a mate, a body, the BOM or an export. */
  assemblySteps?: AssemblyStep[];
  /** The assembly read as a robot: its base link, joint limits and ratings (robot/joints.ts, RM1; versioned). */
  robot?: RobotSettings;
  /**
   * Reference underlays from imported drawings (A6.4, O68): a DXF's splines, ellipses, blocks and text as polylines and
   * texts in mm on their plane, to trace over — never geometry; `draft`: the drawing's draft, whose confirmed width scales it.
   */
  underlays?: DocUnderlay[];
  /** The brief (A6.1, O24): purpose, process, material and the rest, each with its basis and the user's words (chat/brief.ts). */
  brief?: Brief;
  /** The clarifying questions asked and their answers (A6.2, O25; chat/questions.ts): at most two batches a brief. */
  questions?: QuestionLog;
  /** Locked reference bodies, datums and keep-outs (A6.3, O26; chat/references.ts): not nodes of the part's tree. */
  references?: ReferenceSet;
  /** Features made from an image or a drawing and their dimensions to confirm (A6.4, O28; chat/drafts.ts). */
  drafts?: DraftSet;
  /** The assembly's contract, the Architect's (A8.2, O34; team/parts.ts): datums, keep-outs, hole patterns, envelopes, budgets. */
  interfaces?: Interfaces;
  /** Engineering change requests to the interfaces, decided by the user (A8.3, O35; team/ecr.ts). */
  ecrs?: EcrLog;
  /** Approval baselines: the BOM and interfaces pinned by content digest, draft → review → approved | rejected by the user, immutable once decided (A8.4b, O39; team/baseline.ts). */
  baselines?: BaselineLog;
  /** The brief as requirements with executable checks (chat/spec.ts). */
  requirements?: Requirement[];
  /** Changes agents proposed without making them, accepted or rejected ones kept (chat/proposals.ts). */
  proposals?: Proposal[];
  /** The design history: prompts, changes, proposals and decisions, compact and under a budget (chat/proposals.ts). */
  history?: HistoryEntry[];
}

/** A copy of another part placed by a rotation (degrees about X, then Y, then Z, through the origin) and a move. */
export interface PartInstance {
  id: string; name: string;
  /** The part as inserted (a sub-assembly keeps its own instances, placed as saved). */
  doc: StudioDoc;
  position: [number, number, number];
  rotation: [number, number, number];
  hidden?: boolean;
  /** Fixed in place: mates never move it. */
  grounded?: boolean;
  /**
   * The part definition it places: instances with the same id share it (a new revision accepted for one
   * is the others' too) at revision `rev`; `source` is the file it came from. Absent: a part of its own.
   */
  part?: { id: string; rev: string; source?: string };
  /**
   * This occurrence's values for its sub-assembly's own joints (assembly/flexible.ts): by joint key (`base~lid`), in the joint
   * tree's units (radians, mm), as offsets from the pose the sub-assembly was saved in. Absent or `{}`: rigid, as saved.
   */
  joints?: Record<string, number>;
  /**
   * This occurrence's own looks (assembly/looks.ts), by the look key of the body in the definition (`b3`, `b3_negative`; a part
   * inside a sub-assembly by its path first: `p2/b3`). A field set here is this occurrence's; one left out is the definition's.
   * Kept when a new revision is accepted (a key the revision no longer has is held, reported, never dropped).
   */
  looks?: Record<string, InstanceLook>;
  /** Set on an occurrence a pattern generated (never on a seed): the pattern's id and the occurrence's index k (the seed is 0). Driven by the seed: no mate moves it. */
  pattern?: { id: string; k: number };
  /** Set only on a part of a POSED sub-assembly (assembly/flexible.ts), never saved: the placement the sub-assembly saved it at, which its assembly cuts are made from. */
  savedPlacement?: { position: [number, number, number]; rotation: [number, number, number] };
}

/**
 * A pattern of instances: the seed repeated `count` times in all (k = 0 is the seed itself, 2 to 64), the occurrences
 * k ≥ 1 not in `skip` generated beside it. Linear: `spacing` mm between neighbours along `dir`. Circular: `angle` degrees
 * between neighbours about the axis `axis` through `origin`. A `circular-fixed` pattern uses the same orbit but
 * copies the seed rotation. The separate saved kind lets older readers refuse the new placement rule.
 * `dir` and `axis` are stored as given and normalised when used.
 */
export type InstancePattern = { id: string; seed: string; count: number; skip?: number[] }
  & ({ kind: 'linear'; dir: [number, number, number]; spacing: number } | { kind: 'circular' | 'circular-fixed'; origin: [number, number, number]; axis: [number, number, number]; angle: number });

/**
 * A cut across placed parts (roadmap 10 ⑤): a circle or rectangle profile centred on `at` (mm, the assembly's frame), cut along
 * `dir` (any length but zero). A number `depth` cuts that many mm one way from the profile plane, along `dir`; `'through'` cuts the whole part
 * along `dir`, both ways from it (the tool is sized from the part's own box, just outside it at each end; a part longer than the kernel's
 * 10,000 mm tool is refused). The rectangle's `w` runs along the profile plane's X, which is
 * the assembly's X for a cut along Z or Y and the assembly's Y for a cut along X. `targets` are the top-level placed parts it cuts, by id.
 * v1: mates read the definition's faces, not the cut part's.
 */
export interface AssemblyCut {
  id: string; name?: string;
  profile: { kind: 'circle'; radius: number } | { kind: 'rectangle'; w: number; d: number };
  at: [number, number, number]; dir: [number, number, number];
  depth: number | 'through';
  targets: string[];
}

/**
 * One instruction step (roadmap 10 ⑥): the top-level occurrences it introduces (`add`, by occurrence id: pattern copies and whole sub-assemblies
 * too; an occurrence is in at most one step), the camera it recommends (`view`: where the eye is, what it looks at, which way is up) and the
 * display-only explode scale (0..2) it is shown at. A step that names a part that is gone is kept and reported; it is never renamed to another part.
 */
export interface AssemblyStep {
  id: string; name: string; note?: string;
  add: string[];
  view?: { eye: [number, number, number]; target: [number, number, number]; up: [number, number, number] };
  explode?: number;
}

/** An instance's part as placed at the origin (a sub-assembly's own instances folded in as features). */
export function placedBase(inst: PartInstance, parent?: StudioDoc): StudioDoc {
  if (inst.doc.nodes.some(n => n.kind === 'sketch' && n.association !== undefined)) throw refusal('BAD_REFERENCE', 'Associative sketch: placed part recipes are not supported.');
  // (A flexible sub-assembly occurrence: its own joint values applied first, assembly/flexible.ts.)
  const resolved = resolveShopTree(bodyDocOf(inst), parent, parent ? inst.id : undefined);
  const flat = flattenAssembly(flattenShopView(resolved));
  const base = prefixDoc(flat, flat.nodes.length), cuts = parent ? cutsOf(inst, parent) : [];
  // (Roadmap 10 ⑤: the assembly's cuts of this occurrence, made in the part's own frame — its definition never changes.)
  return cuts.length ? cutBase(base, savedInstanceOf(inst), cuts, cuts.some(c => c.depth === 'through') ? partBoxOf(base, bodyDocOf(inst)) : null) : base;
}

export function placedDoc(inst: PartInstance, parent?: StudioDoc): StudioDoc {
  // (A sub-assembly: its own instances folded in as features, see assembly/flatten.ts.)
  const base = placedBase(inst, parent);
  let doc = base;
  for (const ref of Object.values(base.outputs)) {
    let at: BodyRef = ref;
    // (Any rotation: the kernel turns about X and Y by quarter turns only, see rotationSteps.)
    rotationSteps(inst.rotation).forEach(({ axis, angle }) => {
      doc = { ...doc, nodes: [...doc.nodes, { kind: 'rotate', parent: at, axis, angle }] };
      at = { node: doc.nodes.length - 1, side: 'solid' };
    });
    if (inst.position.some(v => v !== 0)) {
      doc = { ...doc, nodes: [...doc.nodes, { kind: 'translate', parent: at, offset: [...inst.position] }] };
    }
  }
  return prefixDoc(doc, doc.nodes.length);
}

/**
 * Every StudioDoc field, checked at compile time to be all of them (as NODE_EXTRA_FIELDS for nodes): `carryOver`
 * and the field test go by this list, so a new field is carried through commits or fails the test.
 */
export const STUDIO_DOC_FIELDS = ['format', 'schema', 'nextId', 'units', 'parameters', 'configurations', 'variability', 'pendingParts', 'nodes', 'outputs', 'render', 'direct', 'routeBundles', 'instances', 'drawing', 'bodies', 'mates', 'instancePatterns', 'assemblyCuts', 'assemblySteps', 'robot', 'underlays', 'brief', 'questions', 'references', 'drafts', 'interfaces', 'ecrs', 'baselines', 'requirements', 'proposals', 'history', 'libraries', 'process', 'printer', 'print', 'printPreview', 'mould', 'machining', 'casting', 'frames', 'fits', 'bearings', 'orings', 'rings', 'fasteners', 'fastenerSizes', 'castingRules', 'mounts', 'drives', 'connectors', 'rowSources'] as const satisfies readonly (keyof StudioDoc)[];
export const _docFieldsComplete: [Exclude<keyof StudioDoc, typeof STUDIO_DOC_FIELDS[number]>] extends [never] ? true : never = true;
/** The fields a command makes from the model (the rest are the document's own: looks, render, requirements …). */
const MODEL_FIELDS: ReadonlySet<string> = new Set(['nodes', 'outputs']);
/**
 * A command's result `next`, built on the evaluated document `was`, with every field it left as it found there
 * taken from the document `doc` as it is now (the evaluated one follows model edits only): nothing the document
 * holds is dropped because a command rebuilt it from a copy.
 */
export function carryOver(next: StudioDoc, was: StudioDoc, doc: StudioDoc): StudioDoc {
  // A change built on the document itself is its own newest: what it cleared stays cleared. (Told by its model
  // being the document's very nodes, or by a field it holds that only the document has.)
  if (next.nodes === doc.nodes || STUDIO_DOC_FIELDS.some(k => !MODEL_FIELDS.has(k) && doc[k] !== undefined && doc[k] !== was[k] && next[k] === doc[k])) return next;
  const out: Record<string, unknown> = { ...next };
  for (const k of STUDIO_DOC_FIELDS) if (!MODEL_FIELDS.has(k) && next[k] === was[k] && doc[k] !== was[k]) { if (doc[k] === undefined) delete out[k]; else out[k] = doc[k]; }
  return out as unknown as StudioDoc;
}

export const emptyDoc = (): StudioDoc => ({ format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [], outputs: {}, nextId: 0 });

export const isSketchNode = (node: ModelNode): node is (SketchNode | DrivenSketchNode | RoundedRectangleInsetNode) & NodeExtras =>
  node.kind === 'sketch' || node.kind === 'driven-sketch' || node.kind === 'rounded-rectangle-inset';
export const isSolidNode = (node: ModelNode) => !isSketchNode(node) && node.kind !== 'skeleton';

/** A gear meshing with an earlier one (node `gear`). */
export interface GearMesh { gear: number; direction?: number; centerDistance?: Dim; phase?: number }
/** A bevel gear meshing with another (R12b.3): the gear, the direction about its axis (degrees), the phase. */
export interface BevelMesh { gear: number; direction?: number; phase?: number }
/** A rack meshing with an earlier spur gear (node `gear`); `phase` in mm along the rack. */
export interface RackMesh { gear: number; direction?: number; centerDistance?: Dim; phase?: number }

/**
 * What a node depends on: what it is built on (`parentsOf`), and what it only refers to — a meshing gear's other
 * gear. Deleting and moving features keep to these; a body's own line (its look, its steps) follows `parentsOf`.
 */
export const usesOf = (node: ModelNode, nodes?: readonly ModelNode[]): number[] => node.kind === 'oring' ? [node.gland] : node.kind === 'connector-body' ? [node.opening] : node.kind === 'gusset' || node.kind === 'end-cap' ? [node.frame] : node.kind === 'belt' ? [...node.wheels] : node.kind === 'bearing' ? [node.shaft, ...(node.housing !== undefined ? [node.housing] : [])] : node.kind === 'key' ? [node.shaft, ...(node.hub !== undefined ? [node.hub] : [])] : node.kind === 'retaining-ring' || node.kind === 'pin' ? [node.shaft]
  : (node.kind === 'gear' || node.kind === 'rack' || node.kind === 'bevel-gear' || node.kind === 'worm') && node.mesh ? [node.mesh.gear]
  // (A frame refers to the bodies its members are trimmed to, FR3b: not built on them.)
  : node.kind === 'frame' && node.trims?.some(t => 'body' in t) ? [...parentsOf(node), ...node.trims.flatMap(t => 'body' in t ? [t.body.node] : [])]
  : node.kind === 'revolve' && node.axisRef
    ? [node.sketch, ...(nodes ? nodes.flatMap((_, i) => featureId(nodes, i) === node.axisRef!.sourceFeature ? [i] : []) : [])]
  : node.kind === 'align' ? [node.parent.node, node.target.body.node]
  : (node.kind === 'rectangular-feature-pattern' || node.kind === 'linear-feature-pattern' || node.kind === 'fill-feature-pattern' || node.kind === 'curve-feature-pattern') && node.source
    ? [node.parent.node, node.source.node]
  : node.kind === 'face-end-extrude' ? [node.sketch, node.target.body.node]
  : (node.kind === 'offset-face' || node.kind === 'replace-face') && node.target ? [node.parent.node, node.target.body.node]
  : node.kind === 'extrude' && node.cutDepth === 'through' ? throughCutSources(node, nodes) : parentsOf(node);

function throughCutSources(node: Extract<ModelNode, { kind: 'extrude' }>, nodes?: readonly ModelNode[]): number[] {
  const sketch = nodes?.[node.sketch];
  return sketch?.kind === 'sketch' && sketch.on ? [node.sketch, sketch.on.node] : [node.sketch];
}

export function parentsOf(node: ModelNode): number[] {
  switch (node.kind) {
    case 'driven-sketch': return [];
    case 'rounded-rectangle-inset': return [node.sourceSketch];
    case 'sketch': {
      if (node.association === undefined) return node.pocketFloor && node.on ? [node.on.node] : [];
      const a = node.association;
      if (!a || a.kind !== 'planar-face-outline-inset' || a.version !== 1 || !a.source || !Number.isInteger(a.source.node) || a.source.node < 0 || a.source.side !== 'solid' || Object.keys(a.source).some(k => k !== 'node' && k !== 'side') || typeof a.sourceFeature !== 'string' || !a.sourceFeature || typeof a.face !== 'string' || !a.face || a.face.includes('+') || !Number.isFinite(a.insetMM) || a.insetMM <= 0) throw refusal('BAD_REFERENCE', 'Associative sketch: the stored recipe is malformed.');
      return [a.source.node];
    }
    case 'extrude': case 'region-extrude': case 'face-end-extrude': case 'revolve': case 'sweep': case 'sweep-curve': case 'sheet-base': return [node.sketch];
    case 'loft': return [...node.sections.map(s => s.sketch), ...(node.from ?? [])];
    case 'library': return node.addTo ? [node.addTo.node] : [];
    case 'text': case 'import': case 'mesh': case 'thread': case 'thicken': case 'sew': case 'subd': case 'gear': case 'internal-gear': case 'bevel-gear': case 'worm': case 'worm-wheel': case 'spring': case 'cam': case 'sprocket': case 'pulley': case 'belt': case 'coupling': case 'connector-body': case 'gusset': case 'end-cap': case 'shaft': case 'key': case 'retaining-ring': case 'pin': case 'bearing': case 'oring': case 'rack': case 'sheet-contour': case 'skeleton': return [];
    case 'band-surface': return node.a.parent.node === node.b.parent.node ? [node.a.parent.node] : [node.a.parent.node, node.b.parent.node];
    case 'frame-member': return node.section.kind === 'sketch' ? [node.section.sketch] : [];
    case 'frame': return [...(node.follows && followsIndex(node.follows) !== null ? [followsIndex(node.follows)!] : []), ...[node.section, ...(node.overrides ?? []).map(o => o.section)].flatMap(sec => sec?.kind === 'sketch' ? [sec.sketch] : [])];
    case 'union': case 'intersect': return [node.left.node, node.right.node];
    case 'difference': return [node.parent.node, node.tool.node];
    default: return [node.parent.node];
  }
}

/** Solid nodes that no later solid node consumes: the visible bodies of a model prefix. */
export function leafBodies(nodes: readonly ModelNode[]): BodyRef[] {
  const splitProblem = splitOutputNodesProblem(nodes);
  if (splitProblem) throw refusal('BAD_REFERENCE', splitProblem);
  // Every operation consumes what it acts on (patterns and kept mirrors include the original); a split
  // side is consumed on its own.
  const consumed = new Set<string>();
  nodes.forEach(node => {
    if (node.kind === 'face-end-extrude' || node.kind === 'region-extrude') return; // The target is a reference, not a consumed body.
    // (A library part added to a body consumes it, as a Boolean's first body.)
    if (node.kind === 'library' && node.addTo) { consumed.add(node.addTo.side === 'solid' ? String(node.addTo.node) : `${node.addTo.node}_${node.addTo.side}`); return; }
    if (isSketchNode(node) || node.kind === 'skeleton' || node.kind === 'text' || node.kind === 'extrude' || node.kind === 'revolve' || node.kind === 'sweep' || node.kind === 'loft' || node.kind === 'import' || node.kind === 'mesh' || node.kind === 'subd' || node.kind === 'gear' || node.kind === 'internal-gear' || node.kind === 'bevel-gear' || node.kind === 'worm' || node.kind === 'worm-wheel' || node.kind === 'spring' || node.kind === 'cam' || node.kind === 'sprocket' || node.kind === 'pulley' || node.kind === 'belt' || node.kind === 'coupling' || node.kind === 'connector-body' || node.kind === 'gusset' || node.kind === 'end-cap' || node.kind === 'shaft' || node.kind === 'key' || node.kind === 'retaining-ring' || node.kind === 'pin' || node.kind === 'bearing' || node.kind === 'oring' || node.kind === 'rack' || node.kind === 'library' || node.kind === 'thread' || node.kind === 'sweep-curve' || node.kind === 'thicken' || node.kind === 'band-surface' || node.kind === 'sew' || node.kind === 'sheet-base' || node.kind === 'sheet-contour' || node.kind === 'frame-member' || node.kind === 'frame') return;
    const refs = node.kind === 'union' || node.kind === 'intersect' ? [node.left, node.right] : node.kind === 'difference' ? [node.parent, node.tool] : [node.parent];
    refs.forEach(r => consumed.add(r.side === 'solid' ? String(r.node) : `${r.node}_${r.side}`));
  });
  const refs: BodyRef[] = [];
  nodes.forEach((node, index) => {
    if (!isSolidNode(node) || consumed.has(String(index))) return;
    if (node.kind === 'split') (['negative', 'positive'] as const).forEach(side => { if ((!node.outputSide || node.outputSide === side) && !consumed.has(`${index}_${side}`)) refs.push({ node: index, side }); });
    else if (node.kind === 'import' && (node.solids ?? 1) > 1) Array.from({ length: node.solids! }, (_, k) => `part${k}` as const).forEach(side => { if (!consumed.has(`${index}_${side}`)) refs.push({ node: index, side }); });
    else if (node.kind === 'frame') {
      // (Its members, from the frame's geometry worked out once here — R4 C4: frameSegmentCount and this each worked it out.)
      const indices = frameIndices(nodes, node);
      if (node.bends !== undefined || indices.length > 1) indices.forEach(k => { const side = `part${k}` as const; if (!consumed.has(`${index}_${side}`)) refs.push({ node: index, side }); });
      else refs.push({ node: index, side: 'solid' });
    }
    else if (node.kind === 'mesh' && (node.pieces ?? 1) > 1) Array.from({ length: node.pieces! }, (_, k) => `part${k}` as const).forEach(side => { if (!consumed.has(`${index}_${side}`)) refs.push({ node: index, side }); });
    else refs.push({ node: index, side: 'solid' });
  });
  return refs;
}

/** The document evaluated at a rollback marker: nodes before it, outputs = its leaf bodies. */
export function prefixDoc(doc: StudioDoc, marker: number): StudioDoc {
  // (Every node with its stable id first: a document built or read without them gets them here.)
  doc = withIds(doc);
  const nodes = doc.nodes.slice(0, marker);
  if (nodes.length < doc.nodes.length && (Object.prototype.hasOwnProperty.call(doc, 'routeBundles') || doc.nodes.some(n => Object.prototype.hasOwnProperty.call(n, 'routeBundleMember')))) {
    throw refusal('BAD_REFERENCE', 'Route bundle: rollback to a partial feature history is not supported. Detach the bundle first.');
  }
  const outputs: Record<string, BodyRef> = {};
  leafBodies(nodes).forEach(ref => { outputs[bodyKey(ref, nodes)] = ref; });
  return { ...doc, nodes, outputs };
}

/** A body's key: by the stable id of the node that makes it (engine/ids.ts); without the nodes, by its index. */
export const bodyKey = (ref: BodyRef, nodes?: readonly ModelNode[]) => nodes ? bodyKeyFor(nodes, ref.node, ref.side) : ref.side === 'solid' ? `b${ref.node}` : `b${ref.node}_${ref.side}`;

export function withNode(doc: StudioDoc, node: ModelNode): StudioDoc {
  // (A new feature: the next serial id, unless it brings its own, as an edit's replacement does.)
  const k = nextSerial(doc), fresh = node.id === undefined;
  const next = { ...doc, nodes: [...doc.nodes, fresh ? { ...node, id: `n${k}` } : node], nextId: fresh ? k + 1 : doc.nextId };
  return prefixDoc(next, next.nodes.length);
}

/**
 * A loft's top section from a drawn (numeric) sketch: the same shape, a circle or a rectangle, sized
 * `scale` times the sketch about the centre of its outline's box.
 */
export function loftTop(sketch: SketchNode, shape: 'scaled' | 'circle' | 'rectangle', scale: number): SketchNode {
  // A parameter-bound size has no number here: refused, not turned into NaN (resolve the sketch first).
  if (sketch.profile === 'band') throw refusal('VALUE', 'A loft top needs a plain sketch: a band sketch must be resolved first.');
  if (/"parameter":/.test(JSON.stringify(sketch))) throw refusal('VALUE', 'A loft top needs a sketch with plain sizes: resolve its parameters first.');
  const pts: [number, number][] = sketch.profile === 'rectangle' ? [sketch.min, sketch.max].map(p => p.map(Number) as [number, number])
    : sketch.profile === 'circle' ? [[Number(sketch.center[0]) - Number(sketch.radius), Number(sketch.center[1]) - Number(sketch.radius)], [Number(sketch.center[0]) + Number(sketch.radius), Number(sketch.center[1]) + Number(sketch.radius)]]
      : sketch.profile === 'polygon' ? sketch.points.map(p => p.map(Number) as [number, number]) : sketch.segments.map(g => g.start.map(Number) as [number, number]);
  const lo = [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1]))], hi = [Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
  const c: [number, number] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2], at = (p: readonly Dim[]): [number, number] => [c[0] + (Number(p[0]) - c[0]) * scale, c[1] + (Number(p[1]) - c[1]) * scale];
  // Loft sections share their plane.
  const on = sketch.plane ? { plane: sketch.plane } : {};
  if (shape === 'circle') return { kind: 'sketch', profile: 'circle', center: c, radius: Math.min(hi[0] - lo[0], hi[1] - lo[1]) / 2 * scale, ...on };
  if (shape === 'rectangle') return { kind: 'sketch', profile: 'rectangle', min: at(lo), max: at(hi), ...on };
  switch (sketch.profile) {
    case 'rectangle': return { ...sketch, min: at(sketch.min), max: at(sketch.max) };
    case 'circle': return { ...sketch, center: at(sketch.center), radius: Number(sketch.radius) * scale };
    case 'polygon': return { ...sketch, points: sketch.points.map(at) };
    case 'loop': return { ...sketch, segments: sketch.segments.map(g => g.kind === 'line' ? { ...g, start: at(g.start) } : { ...g, start: at(g.start), center: at(g.center) }) };
  }
}

/** Keep a Cylinder command's height in step with its extrusion. */
export function withExtrusionHeight(node: Extract<ModelNode, { kind: 'extrude' }>, sketch: ModelNode | undefined, height: number): typeof node {
  const { made } = node;
  if (sketch?.kind === 'sketch' && sketch.profile === 'circle' && made?.command === 'cylinder')
    return { ...node, height, made: { ...made, values: { ...made.values, h: height } } };
  return { ...node, height };
}

/**
 * Nodes edited by hand (the feature editor, a feature's own fields): a shape's solid whose sketch or
 * itself changed is no longer what its shape values make, so it stops remembering them.
 */
export function dropStaleMade(before: readonly ModelNode[], after: ModelNode[]): ModelNode[] {
  const same = (i: number) => JSON.stringify(before[i]) === JSON.stringify(after[i]);
  // (A shape of several steps — a bolt's head, shank and their union — is stale when any of them changed.)
  const stale = (n: ModelNode, i: number) => {
    if (!('made' in n) || !n.made) return false;
    const from = i - (n.made.nodes ?? 2) + 1;
    for (let k = Math.max(0, from); k <= i; k++) if (!same(k)) return true;
    return n.kind !== 'union' && 'sketch' in n && !same(n.sketch);
  };
  return after.map((n, i) => 'made' in n && stale(n, i) ? (({ made: _made, ...rest }) => rest as ModelNode)(n as ModelNode & { made?: Made }) : n);
}
/** The internal sketch and extrusion of an explicitly authored Offset History group. */
export function offsetFaceGroup(nodes: readonly ModelNode[], index: number) {
  const operation = nodes[index], sketch = nodes[index - 2], tool = nodes[index - 1];
  if ((operation?.kind !== 'union' && operation?.kind !== 'difference') || operation.made?.command !== 'offset-face'
    || operation.made.nodes !== 3 || sketch?.kind !== 'sketch' || sketch.profile !== 'loop' || !sketch.on
    || tool?.kind !== 'extrude' || tool.sketch !== index - 2) return;
  const { d, face } = operation.made.values ?? {};
  if (typeof d !== 'number' || !Number.isFinite(d) || d === 0 || typeof face !== 'string' || !face || face.includes('+')
    || (operation.kind === 'union') !== (d > 0) || tool.height !== Math.abs(d)
    || (d > 0 ? tool.from !== undefined : tool.from !== d)) return;
  const target = operation.kind === 'union' ? operation.left : operation.parent;
  const operand = operation.kind === 'union' ? operation.right : operation.tool;
  if (target?.side !== 'solid' || target.node < 0 || target.node >= index - 2 || sketch.on.node !== target.node
    || sketch.on.side !== target.side || operand?.node !== index - 1 || operand.side !== 'solid') return;
  return { d, face, target, operation, sketch, tool, start: index - 2 };
}

/** Preserve source cap identity without implying a world-space direction. */
export function offsetFaceEndLabel(face: unknown): string {
  return typeof face === 'string' && /\.top$/.test(face) ? 'Top end' : typeof face === 'string' && /\.bottom$/.test(face) ? 'Bottom end' : '';
}
function offsetFaceLabelSuffix(face: unknown): string { const end = offsetFaceEndLabel(face); return end ? ` · ${end}` : ''; }

/** A shape command's solid by its shape and main sizes: Box 32×32×16, Cylinder Ø16×24, Sphere Ø20 … */
export function shapeLabel(made: Made): string {
  const v = (k: string) => fmt(Number(made.values[k])), d = (k: string) => fmt(Number(made.values[k]) * 2);
  switch (made.command) {
    case 'offset-face': {
      const distance = made.values?.d;
      return typeof distance === 'number' && Number.isFinite(distance)
        ? `Offset face ${distance > 0 ? '+' : ''}${distance} mm${offsetFaceLabelSuffix(made.values.face)}` : 'Offset face';
    }
    case 'box': return `Box ${v('w')}×${v('d')}×${v('h')}`;
    case 'cylinder': return `Cylinder Ø${d('r')}×${v('h')}`;
    case 'sphere': return `Sphere Ø${d('r')}`;
    case 'cone': return Number(made.values.rt) > 0 ? `Frustum Ø${d('r')}–Ø${d('rt')}×${v('h')}` : `Cone Ø${d('r')}×${v('h')}`;
    case 'torus': return `Torus Ø${d('R')}×Ø${d('r')}`;
    case 'tube': return `Tube Ø${d('r')}/Ø${d('ri')}×${v('h')}`;
    case 'wedge': return `Wedge ${v('w')}×${v('d')}×${v('h')}`;
    case 'prism': return `Prism ${v('n')}-sided ${v('s')}×${v('h')}`;
    case 'fastener': {
      const size = String(made.values.size), kind = String(made.values.kind);
      return kind === 'hex-nut' ? `Nut ${size}` : kind === 'washer' ? `Washer ${size}` : `${kind === 'socket-screw' ? 'Cap screw' : kind === 'csk-screw' ? 'Csk screw' : 'Bolt'} ${size}×${String(made.values.length)}`;
    }
    default: return made.command;
  }
}
/** A plane's left side as written: [1, 1, 0] → "X+Y", [1, 0, -0.5] → "X−0.5Z". */
export function planeText(n: readonly number[]): string {
  const out = n.map((c, k) => ({ c: Math.round(c * 1000) / 1000, a: 'XYZ'[k] })).filter(t => t.c !== 0)
    .map((t, j) => `${t.c < 0 ? '−' : j ? '+' : ''}${Math.abs(t.c) === 1 ? '' : Math.abs(t.c)}${t.a}`).join('');
  return out || '0';
}
export function featureLabel(node: ModelNode, index: number, nodes: readonly ModelNode[]): string {
  const n = (v: Dim) => typeof v === 'number' ? fmt(v) : v.parameter;
  if ('made' in node && node.made) return shapeLabel(node.made);
  switch (node.kind) {
    case 'text': return `Text · ${node.text}`;
    case 'cylindrical-wrap': return 'Cylindrical wrap';
    case 'offset-face': return (node.target ? 'Offset face to plane' : `Offset face ${node.distance > 0 ? '+' : ''}${node.distance} mm`) + offsetFaceLabelSuffix(node.faces[0]);
    case 'replace-face': return 'Replace face';
    case 'band-surface': return 'Band surface';
    case 'text-relief': return `${node.mode === 'emboss' ? 'Text emboss' : 'Text engrave'} · ${node.text}`;
    case 'driven-sketch': return 'Sketch · driven outline';
    case 'rounded-rectangle-inset': return 'Sketch · rounded inset';
    case 'sketch': return `Sketch · ${node.profile === 'loop' ? 'outline' : node.profile}`;
    case 'face-end-extrude': return 'Extrude to face';
    case 'region-extrude': return `Extrude region ${n(node.height)}`;
    case 'extrude': {
      if (node.cutDepth === 'through') return 'Extrude · Through all';
      const s = nodes[node.sketch];
      const kind = s && s.kind === 'sketch' && s.profile === 'circle' ? 'Cylinder' : 'Extrude';
      return `${kind} ${n(node.height)}${node.draft ? ` · ${node.draft}°` : ''}`;
    }
    case 'revolve': return `Revolve ${node.angle}°`;
    case 'delete-face': return node.sigs?.[node.faces[0]]?.k === 'plane'
      ? /\.face(?:#[12])?$/.test(node.faces[0]) ? 'Delete face · Heal chamfer' : 'Delete face · Heal boss'
      : node.faces[0].endsWith('.face') ? 'Delete face · Heal fillet' : 'Delete face · Heal through hole';
    case 'blind-drill-hole': return `Blind drill Ø${typeof node.radius === 'number' ? fmt(node.radius * 2) : node.radius.parameter}`;
    case 'hole': return (node.thread ? `Tapped ${node.thread}` : `${node.countersink ? 'Countersunk' : 'Hole'} Ø${typeof node.radius === 'number' ? fmt(node.radius * 2) : node.radius.parameter}`) + (node.pattern && node.pattern.count > 1 ? ` × ${node.pattern.count}` : '');
    case 'chamfer': return `Chamfer ${n(node.distance)}`;
    case 'draft': return node.hingeEdge === undefined ? `Draft ${fmt(node.angle)}° × ${node.faces.length}` : `Pivot face ${fmt(node.angle)}°`;
    case 'full-round': return `Full round × ${node.faces.length}`;
    case 'face-fillet': return `Face fillet ${n(node.radius)}`;
    case 'face-thread': return (node.diameter !== undefined ? `Thread M${n(node.diameter)}×${n(node.pitch)}` : `Thread ×${n(node.pitch)}`) + (node.hand === 'left' ? ' LH' : '');
    case 'thicken': {
      const labels = { sampled: 'Thicken', 'exact-planar': 'Exact planar Thicken', 'exact-cylinder': 'Exact cylinder Thicken' };
      return `${labels[node.mode ?? 'sampled']} ${node.name} ${n(node.thickness)}`;
    }
    case 'sheet-base': return `Sheet plate T${n(node.thickness)}`;
    case 'sheet-flange': return `Flange ${n(node.length)} · ${fmt(node.angle ?? 90)}°`;
    case 'frame-member': return `Member ${sectionLabel(node.section, n)} · ${memberLength(node)}`;
    case 'frame': { const k = frameSegmentCount(nodes, node); return `Frame ${sectionLabel(node.section, n)} · ${k} member${k === 1 ? '' : 's'}${node.follows ? ` · on ${'part' in node.follows ? `${node.follows.part}'s sketch ${node.follows.sketch}` : 'skeleton' in node.follows ? `skeleton ${node.follows.skeleton + 1}` : `sketch ${node.follows.sketch + 1}`}` : ''}`; }
    case 'skeleton': return `Skeleton${node.name ? ` ${node.name}` : ''} · ${node.points.length} points, ${node.segments.length} segments`;
    case 'sheet-corner-relief': return `Corner relief ${node.shape} ${n(node.size)}`;
    case 'sheet-contour': return `Sheet profile T${n(node.thickness)}${node.path.length > 2 ? ` · ${node.path.length - 2} bend${node.path.length > 3 ? 's' : ''}` : ''}`;
    case 'sew': return `Sew ${node.names.length} surfaces`;
    case 'fillet': return (node.radii ? `Fillet R${n(node.radii[0].radius)}→${n(node.radii[node.radii.length - 1].radius)}` : `Fillet R${n(node.radius)}`) + (node.section?.kind === 'conic' ? ` conic ρ${fmt(node.section.rho)}` : node.section?.kind === 'g2' ? ' G2' : '');
    case 'align': return 'Align';
    case 'union': return node.bossPattern ? 'Joined boss pattern' : 'Union';
    case 'intersect': return 'Intersect';
    case 'difference': return 'Subtract';
    case 'rib': {
      const faces = Object.entries(node.sigs ?? {});
      if (faces.length !== 1) return 'Rib';
      const [name, sig] = faces[0], sign = sig?.d?.[2];
      const [x0, y0, z0] = node.min, [x1, y1, z1] = node.max;
      if (sig?.k !== 'plane' || !Number.isFinite(sig.p?.[2]) || (sign !== 1 && sign !== -1)
        || typeof x0 !== 'number' || typeof y0 !== 'number' || typeof z0 !== 'number'
        || typeof x1 !== 'number' || typeof y1 !== 'number' || typeof z1 !== 'number') return 'Rib';
      const height = sign === 1 ? z1 - sig.p[2] : sig.p[2] - z0;
      return `Rib · ${sign === 1 ? 'Top' : 'Bottom'} ${name} · ${fmt(x1 - x0)} × ${fmt(y1 - y0)} × ${fmt(height)} mm`;
    }
    case 'rectangular-relief': return node.mode === 'emboss' ? 'Rectangular emboss' : 'Rectangular engrave';
    case 'translate': return 'Move';
    case 'rotate': return `Rotate ${node.angle}°`;
    case 'mirror': return `${node.keep === false ? 'Reflect' : 'Mirror'} ${node.plane.toUpperCase()}`;
    case 'scale': return `Scale ×${node.factor}`;
    case 'linear-pattern': return `Pattern ×${node.count}`;
    case 'linear-span-pattern': return `Pattern ×${node.count} · span ${n(node.span)}`;
    case 'linear-feature-pattern': return `Cut pattern ×${node.count}`;
    case 'fill-feature-pattern': return `Fill cut pattern ${node.count} × ${node.count2}`;
    case 'curve-feature-pattern': return `Path cut pattern ×${node.count}`;
    case 'rectangular-feature-pattern': return `Cut pattern ${node.count} × ${node.count2}`;
    case 'circular-pattern': return `Circular ×${node.count}`;
    case 'split': return node.normal ? `Split ${planeText(node.normal)} = ${n(node.at)}` : `Split ${node.axis.toUpperCase()}=${n(node.at)}`;
    case 'separate': return 'Separate pieces';
    case 'decimate': return `Simplify mesh ${node.triangles !== undefined ? `to ${node.triangles.toLocaleString('en-US')} triangles` : node.ratio !== undefined ? `to ${+(100 * node.ratio).toPrecision(3)}%` : `within ${fmt(node.maxError ?? 0)} mm`}`;
    case 'shell': return typeof node.thickness === 'number' ? `Shell ${node.thickness} mm` : `Shell ${node.thickness.parameter}`;
    case 'shell-walls': return 'Shell · Per face';
    case 'import': return `Import ${node.name}`;
    case 'mesh': return `Mesh ${node.name}`;
    case 'subd': return `SubD ${node.name} (${node.cage.faces.length} ${node.cage.faces.every(f => f.length === 4) ? 'quads' : 'faces'})`;
    case 'library': return node.name;
    case 'rack': {
      if (!node.mesh) return `Rack m${n(node.module)} × ${node.teeth}`;
      const parent = nodes?.[node.mesh.gear];
      return parent?.kind === 'gear' ? `Rack m${n(parent.module)} × ${node.teeth}`
        : `Rack linked to feature ${node.mesh.gear + 1} × ${node.teeth}`;
    }
    case 'bearing': return `Bearing ${node.row} on step ${node.step}`;
    case 'oring-gland': return `O-ring gland (${node.gland}) for ${node.ring}`;
    case 'oring': return `O-ring in n${node.gland}`;
    case 'connector-opening': return `Connector opening for ${node.row}`;
    case 'connector-body': return `Connector body in n${node.opening}`;
    case 'gusset': return `Gusset ${fmt(node.legs[0])} × ${fmt(node.legs[1])} × ${fmt(node.thickness)} at point ${node.point} of n${node.frame}`;
    case 'end-cap': return `End cap ${node.fit === 'over' ? 'over' : 'in'} member ${node.member + 1}'s ${node.end}, ${fmt(node.thickness)} thick`;
    case 'key': return `Key ${node.width !== undefined ? `${fmt(node.width)} wide, ` : ''}${fmt(node.height)} high${node.length !== undefined ? `, ${fmt(node.length)} long` : ''} in keyseat ${node.keyseat}`;
    case 'keyway': return `Keyway ${n(node.width)} × ${n(node.depth)}`;
    case 'retaining-ring': return `Retaining ring ${fmt(node.thickness)} to Ø${fmt(node.outerDiameter)} in groove ${node.groove}`;
    case 'pin': return `Pin${node.diameter !== undefined ? ` Ø${fmt(node.diameter)}` : ''} in hole ${node.hole}`;
    case 'shaft': { const L = node.steps.reduce((s, x) => s + (typeof x.length === 'number' ? x.length : NaN), 0), d = node.steps.map(x => typeof x.diameter === 'number' ? x.diameter : NaN); return `Shaft ${node.steps.length} step${node.steps.length === 1 ? '' : 's'} Ø${fmt(Math.min(...d))}–Ø${fmt(Math.max(...d))} × ${fmt(L)}${node.steps.some(x => x.keyseats?.length) ? ', keyed' : ''}`; }
    case 'spring': return node.type === 'extension' ? `Extension spring d${n(node.wire)} × Ø${n(node.diameter)}, ${fmt(node.activeCoils)} coils (${node.hooks === 'crossover' ? 'crossover hooks' : 'machine loops'})`
      : node.type === 'torsion' ? `Torsion spring d${n(node.wire)} × Ø${n(node.diameter)}, ${fmt(node.activeCoils)} coils`
      : `${node.ends === 'open' ? 'Open' : node.ends === 'closed' ? 'Closed' : 'Ground'} spring d${n(node.wire)} × Ø${n(node.diameter)}, ${fmt(node.activeCoils)} coils`;
    case 'sprocket': return `Sprocket z${node.teeth} for ${node.row}, tip Ø${fmt(node.tip)}`;
    case 'pulley': return `Pulley for ${node.row}${node.teeth ? ` z${node.teeth}` : node.diameter ? ` Ø${fmt(node.diameter)}` : ''}`;
    case 'belt': return `${node.row} on features ${node.wheels[0] + 1} and ${node.wheels[1] + 1}`;
    case 'coupling': return `Coupling ${node.row}`;
    case 'cam': { const top = Math.max(...node.segments.map(g => g.to ?? 0)), osc = node.motion === 'oscillating'; return `Cam for ${osc ? 'an oscillating' : 'a'} ${node.follower === 'flat' ? 'flat-faced' : 'roller'} follower, base R${fmt(node.base)}, ${osc ? `swing ${fmt(top)}°` : `lift ${fmt(top)}`}`; }
    case 'worm-wheel': return `Throated worm wheel m_x${typeof node.module === 'number' ? fmt(node.module) : node.module.parameter} z${node.teeth}`;
    case 'worm': { const w = wormOf(node, nodes); return `Worm ${node.form} m_x${w ? fmt(+w.mx.toFixed(4)) : '?'} ×${node.starts}${w ? ` Ø${fmt(+w.d1.toFixed(3))}` : ''}`; }
    case 'bevel-gear': { const t = bevelTeeth(node, nodes), spiral = bevelSpiral(node, nodes); return `${spiral ? 'Spiral bevel gear' : 'Bevel gear'} m${typeof node.module === 'number' ? fmt(node.module) : node.module.parameter} z${t.teeth}/${t.mateTeeth}${spiral ? ' (ideal model)' : ''}`; }
    case 'internal-gear': return `${node.helixAngle ? 'Helical internal gear mn' : 'Internal gear m'}${typeof node.module === 'number' ? fmt(node.module) : node.module.parameter} z${node.teeth}`;
    case 'gear': return `${node.helixAngle || (node.mesh && nodes && helical(nodes, node.mesh.gear)) ? 'Helical gear mn' : 'Spur gear m'}${typeof node.module === 'number' ? fmt(node.module) : node.module.parameter} z${node.teeth}`;
    case 'thread': return node.hex?.internal ? `Nut M${fmt(node.diameter)}×${fmt(node.pitch)}` : `${node.hex ? 'Bolt' : 'Threaded rod'} M${fmt(node.diameter)}×${fmt(node.pitch)} × ${fmt(node.length ?? 0)}`;
    case 'loft': {
      const twoRuled = node.sections.length === 2 && !Object.hasOwn(node, 'guide') && !Object.hasOwn(node, 'guides')
        && node.sections.every(section => section !== null && typeof section === 'object' && !Array.isArray(section) && !Object.hasOwn(section, 'frame'));
      return `Loft ${node.sections.length} sections${node.smooth && !twoRuled ? ' · smooth' : ''}`;
    }
    case 'sweep': return `Pipe ${node.path.length === 1 ? '1 step' : `${node.path.length} steps`}`;
    case 'sweep-curve': return `Sweep along ${node.name}`;
  }
  return `Feature ${index + 1}`;
}

export const fmt = (v: number) => Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');

export function rectanglePart(width: number, depth: number, thickness: number): StudioDoc {
  const doc = emptyDoc();
  doc.nodes = [{ kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, depth] }, { kind: 'extrude', sketch: 0, height: thickness }];
  return prefixDoc(doc, 2);
}

export function cylinderPart(radius: number, height: number): StudioDoc {
  const doc = emptyDoc();
  doc.nodes = [{ kind: 'sketch', profile: 'circle', center: [0, 0], radius }, { kind: 'extrude', sketch: 0, height }];
  return prefixDoc(doc, 2);
}

/** A starter part: a 64 × 32 × 8 mm plate with one hole — values the kernel admits today. */
export function starterDoc(): StudioDoc {
  const doc = rectanglePart(64, 32, 8);
  return withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [32, 16], radius: 4 });
}

/** A bevel gear's teeth and its mate's: its own, or — meshing — its driver's the other way round (R12b.3). */
export function bevelTeeth(node: Extract<ModelNode, { kind: 'bevel-gear' }>, nodes?: readonly ModelNode[]): { teeth: number; mateTeeth: number } {
  const d = node.mesh && nodes ? nodes[node.mesh.gear] : undefined;
  return d?.kind === 'bevel-gear' && d !== node ? { teeth: d.mateTeeth, mateTeeth: d.teeth } : { teeth: node.teeth, mateTeeth: node.mateTeeth };
}

/** A worm's axial module, diameter and hand from its wheel (R12b.5): m_x = m_n / cos β, d1 = z1 m_x / tan β; null when the wheel is not a helical gear. */
export function wormOf(node: Extract<ModelNode, { kind: 'worm' }>, nodes?: readonly ModelNode[]): { mx: number; d1: number; hand: 'right' | 'left' } | null {
  const g = nodes?.[node.mesh.gear];
  // (A throated wheel's worm is its hob's, R12b.6.)
  if (g?.kind === 'worm-wheel') return typeof g.module === 'number' && typeof g.diameter === 'number' ? { mx: g.module, d1: g.diameter, hand: g.hand } : null;
  if (g?.kind !== 'gear' || !g.helixAngle || typeof g.module !== 'number') return null;
  const b = g.helixAngle * Math.PI / 180, mx = g.module / Math.cos(b);
  return { mx, d1: node.starts * mx / Math.tan(b), hand: g.hand ?? 'right' };
}

/** A bevel gear's spiral (R12b.4): its own, or — meshing — its driver's of the other hand. None: straight. */
export function bevelSpiral(node: Extract<ModelNode, { kind: 'bevel-gear' }>, nodes?: readonly ModelNode[]): Extract<ModelNode, { kind: 'bevel-gear' }>['spiral'] {
  const d = node.mesh && nodes ? nodes[node.mesh.gear] : undefined;
  if (d?.kind === 'bevel-gear' && d !== node) return d.spiral ? { ...d.spiral, hand: d.spiral.hand === 'right' ? 'left' : 'right' } : undefined;
  return node.spiral;
}

/** Whether gear node `i` is helical: its own helix angle, or that of the gear it meshes with (a ring's own, R12b.2a). */
function helical(nodes: readonly ModelNode[], i: number, guard = 0): boolean {
  const n = nodes[i];
  if (n?.kind === 'internal-gear') return !!n.helixAngle;
  return n?.kind === 'gear' && guard < 64 && (!!n.helixAngle || (!!n.mesh && helical(nodes, n.mesh.gear, guard + 1)));
}

/** A member's section in a feature's label (FR1, D123): `RHS 40×40×3`, `Tube Ø33.7×2.6`, `L 50×30×5`, `C 80×40`, `T-slot 20×40`. */
export function sectionLabel(s: MemberSection, n: (v: Dim) => string): string {
  switch (s.kind) {
    case 'rect-tube': return `RHS ${n(s.width)}×${n(s.height)}×${n(s.wall)}`;
    case 'round-tube': return `Tube Ø${n(s.diameter)}×${n(s.wall)}`;
    case 'angle': return `L ${n(s.legX)}×${n(s.legY)}×${n(s.thickness)}`;
    case 'channel': return `C ${n(s.height)}×${n(s.width)}${s.flangeSlope !== undefined && s.flangeSlope !== 0 ? ` · slope ${n(s.flangeSlope)}` : ''}`;
    case 'i-beam': return `I/H ${n(s.height)}×${n(s.width)}×${n(s.web)}×${n(s.flange)} · slope ${n(s.flangeSlope)}`;
    case 'tslot': return `T-slot ${n(s.size)}${s.cells === 2 ? `×${typeof s.size === 'number' ? fmt(2 * s.size) : '2a'}` : ''}`;
    case 'sketch': return `sketch ${s.sketch + 1}`;
    case 'library': return s.id;
  }
}
/** A member's length, its line's (numbers only; a parametric end reads as such). */
function memberLength(node: Extract<ModelNode, { kind: 'frame-member' }>): string {
  const p = [...node.start, ...node.end];
  if (!p.every(v => typeof v === 'number')) return 'parametric';
  const [a, b, c, d, e, f] = p as number[];
  return `${fmt(Math.hypot(d - a, e - b, f - c))} mm`;
}

/** FRk4: authored segment indices stay stable when two straight runs form one tangent bend. */
export type ModelFrameSegment = [number, number] | { from: number; to: number; through: number } | { from: number; to: number; center: [Dim, Dim, Dim] };
export interface ModelFrameBend { point: number; radius: Dim }
export const frameSegmentEnds = (segment: ModelFrameSegment): [number, number] => Array.isArray(segment) ? segment : [segment.from, segment.to];

type FrameNode = Extract<ModelNode, { kind: 'frame' }>;
/** The refusals of a frame's following geometry. */
export type FrameGeometryCode = 'FRAME_SKELETON_UNKNOWN' | 'FRAME_SKELETON_POINT' | 'FRAME_SKETCH_UNKNOWN' | 'FRAME_SKETCH_CURVED' | 'FRAME_PART_SCOPE' | 'FRAME_PART_UNKNOWN' | 'FRAME_PART_FEATURE_GONE';
/**
 * FRf (O121): a frame's points and segments — its own, or those it follows: a skeleton's, or a sketch's straight edges
 * (a rectangle's four, a polygon's, an outline of lines) lifted by the sketch's plane, its parameters' values read now.
 * A source that is not there, not a skeleton or sketch, curved, or a segment naming no point: refused, typed.
 */
export function frameGeometry(nodes: readonly ModelNode[], node: FrameNode, parameters: Readonly<Record<string, number>> = {}, parts?: readonly PartInstance[] | null): { points: [Dim, Dim, Dim][]; segments: ModelFrameSegment[] } | { code: FrameGeometryCode; error: string } {
  if (!node.follows) return { points: node.points, segments: node.segments };
  if ('part' in node.follows) return partSketchGeometry(node.follows, parts);
  const at = followsIndex(node.follows)!, src = nodes[at];
  if ('skeleton' in node.follows) {
    if (src?.kind !== 'skeleton') return { code: 'FRAME_SKELETON_UNKNOWN', error: `the frame follows feature ${at}, which is ${src ? `a ${src.kind}` : 'not there'}, not a skeleton` };
    const bad = src.segments.findIndex(g => !(g[0] >= 0 && g[0] < src.points.length && g[1] >= 0 && g[1] < src.points.length));
    if (bad >= 0) return { code: 'FRAME_SKELETON_POINT', error: `skeleton ${at}'s segment ${bad} names point ${src.segments[bad].find(p => !(p >= 0 && p < src.points.length))}, which it does not have (${src.points.length} points)` };
    return { points: src.points, segments: src.segments };
  }
  if (src?.kind !== 'sketch') return { code: 'FRAME_SKETCH_UNKNOWN', error: `the frame follows feature ${at}, which is ${src ? `a ${src.kind}` : 'not there'}, not a sketch` };
  return sketchEdges(src, at, parameters);
}
/**
 * FRf2 (O125): a placed part's sketch by its stable id — its straight edges lifted by its plane (the part's parameters)
 * and placed by the instance's rotation and position now. `parts` null: the frame is inside a placed part, which follows
 * its own part's features only (a sibling's would need each part evaluated with its siblings: not built).
 */
function partSketchGeometry(f: { part: string; sketch: string }, parts: readonly PartInstance[] | null | undefined): { points: [Dim, Dim, Dim][]; segments: [number, number][] } | { code: FrameGeometryCode; error: string } {
  if (parts === null) return { code: 'FRAME_PART_SCOPE', error: `a placed part's frame follows only its own part's features, not ${f.part}'s sketch (that needs each part evaluated with its siblings)` };
  const inst = (parts ?? []).find(i => i.id === f.part);
  if (!inst) return { code: 'FRAME_PART_UNKNOWN', error: `the frame follows a sketch of part ${f.part}, which the assembly does not hold (parts: ${(parts ?? []).map(i => i.id).join(', ') || 'none'})` };
  const k = nodeIndexOfLocal(inst.doc.nodes, f.sketch), src = inst.doc.nodes[k];
  if (k < 0) return { code: 'FRAME_PART_FEATURE_GONE', error: `part ${f.part} has no feature ${f.sketch} now (the frame's sketch was deleted or renamed)` };
  if (src.kind !== 'sketch') return { code: 'FRAME_SKETCH_UNKNOWN', error: `part ${f.part}'s feature ${f.sketch} is a ${src.kind}, not a sketch` };
  const g = sketchEdges(src, k, inst.doc.parameters ?? {}); if ('code' in g) return g;
  const R = rotationMatrix(inst.rotation), t = inst.position;
  const points = g.points.map(p => { const q = p as [number, number, number]; return [0, 1, 2].map(r => R[3 * r] * q[0] + R[3 * r + 1] * q[1] + R[3 * r + 2] * q[2] + t[r]) as [number, number, number]; });
  return { points, segments: g.segments };
}
/** A sketch's straight edges lifted by its plane: a rectangle's four, a polygon's, an outline of lines (FRf). */
function sketchEdges(src: Extract<ModelNode, { kind: 'sketch' }>, at: number, parameters: Readonly<Record<string, number>>): { points: [Dim, Dim, Dim][]; segments: [number, number][] } | { code: FrameGeometryCode; error: string } {
  const v = (d: Dim) => typeof d === 'number' ? d : parameters[d.parameter] ?? NaN;
  let uv: [number, number][];
  if (src.profile === 'rectangle') { const [a, b] = [src.min.map(v), src.max.map(v)]; uv = [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]]; }
  else if (src.profile === 'polygon') uv = src.points.map(p => [v(p[0]), v(p[1])]);
  else if (src.profile === 'loop' && src.segments.every(g => g.kind === 'line')) uv = src.segments.map(g => [v(g.start[0]), v(g.start[1])]);
  else return { code: 'FRAME_SKETCH_CURVED', error: `sketch ${at} (${src.profile}) has curved edges: a frame follows straight ones only (a rectangle, a polygon, an outline of lines)` };
  if (uv.some(p => !p.every(Number.isFinite))) return { code: 'FRAME_SKETCH_UNKNOWN', error: `sketch ${at} names a parameter that is not set` };
  const pl = src.plane ?? { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const n = pl.normal, x = pl.xAxis, y: [number, number, number] = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
  const points = uv.map(([a, b]) => [0, 1, 2].map(k => pl.origin[k] + a * x[k] + b * y[k]) as [number, number, number]);
  return { points, segments: points.map((_, k) => [k, (k + 1) % points.length] as [number, number]) };
}
/** How many members a frame has (its geometry's segments; refused, its own copy's). */
export function frameMemberIndices(node: FrameNode, segments: readonly ModelFrameSegment[] = node.segments): number[] {
  const used = new Set<number>(), retained = new Set(segments.map((_, i) => i));
  for (const bend of node.bends ?? []) {
    const incident = segments.flatMap((g, i) => frameSegmentEnds(g).includes(bend.point) ? [i] : []);
    // Invalid data belongs to Kernel's typed refusal; counting must not repair or reinterpret it.
    if (incident.length !== 2 || incident.some(i => used.has(i) || !Array.isArray(segments[i]))) return segments.map((_, i) => i);
    incident.forEach(i => used.add(i)); retained.delete(incident[1]);
  }
  return [...retained].sort((a, b) => a - b);
}
/** A frame's member indices, from its geometry as followed now (default parameters, no placed parts). */
function frameIndices(nodes: readonly ModelNode[], node: FrameNode): number[] { const g = frameGeometry(nodes, node); return frameMemberIndices(node, 'segments' in g ? g.segments : node.segments); }
export function frameSegmentCount(nodes: readonly ModelNode[], node: FrameNode): number { return frameIndices(nodes, node).length; }
