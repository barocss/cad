import { splitNormalProblem } from './splitPlaneInput';
import { eligibleFillPatternRegions, fillFeaturePatternProblem, fillRegionSnapshot } from '../engine/fillFeaturePattern';
import { appendMirrorRecipe, mirrorRecipeValues } from './mirrorRecipe';
import { bodyPatternCommands } from './bodyPatternCommands';
import { splitOutputSide } from '../engine/splitOutput';
import { blindDrillPointHeight, parseThreadToleranceClass } from '@barocss/cad';
import type { FillFeaturePatternRegion } from '@barocss/cad/api';
import { curveFeaturePatternProblem, eligibleCurvePatternPaths, type CurveFeaturePatternPath } from '../engine/curveFeaturePattern';
// Commands are driven by the current selection. Each one says whether it applies (and why not),
// which fields its HUD shows, and how it changes the document.
import { profileCommands, type ExtrudeJoinEvidence } from './profileCommands';
import { deleteFaceCommand } from './deleteFaceCommand';
import { defeatureCommand } from './defeatureCommand';
import { splitLineCommand } from './splitLineCommand';
import { replaceFaceCommand } from './replaceFaceCommand';
import { pivotFaceCommand } from './pivotFaceCommand';
import { transformFaceCommand } from './transformFaceCommand';
import { directMoveEdgeCommand } from './directMoveEdgeCommand';
import { removeHistoryCommand } from './removeHistoryCommand';
import { rotateCommand } from './rotateCommand';
import { moveCommand } from './moveCommand';
import { sheetCommands } from './sheetCommands';
import { joineryCommands } from './joineryCommands';
import { frameCommands } from './frameCommands';
import { primitives, puck } from './primitives';
import { fitCommands } from './fitCommands';
import { shaftCommands } from './shaftCommands';
import { glandCommands } from './glandCommands';
import { driveCommands } from './driveCommands';
import { connectorCommands } from './connectorCommands';
import { weldmentCommands } from './weldmentCommands';
import { sewCommand } from './sewCommand';
import type { SewSnapshot } from '../engine/sew';
import { thickenCommand } from './thickenCommand';
import type { ThickenSnapshot } from '../engine/thicken';
import { textCommand } from './textCommand';
import { explodeTextCommand } from './explodeTextCommand';
import { cylindricalWrapCommand } from './cylindricalWrapCommand';
import { bandSurfaceCommand } from './bandSurfaceCommand';
import { blendSurfaceCommand } from './blendSurfaceCommand';
import { networkSurfaceCommand } from './networkSurfaceCommand';
import { projectCurveCommand } from './projectCurveCommand';
import { surfaceEmbossCommand } from './surfaceEmbossCommand';
import { convertToSubdCommand } from './subdConvertCommand';
import { cellGridCommand } from './cellGridCommand';
import {
  surfacePatchCommand,
  surfaceExtrudeCommand,
  surfaceRevolveCommand,
  railRevolveCommand,
  surfaceLoftCommand,
  surfaceSweepCommand,
  offsetSurfaceCommand,
  ruledSurfaceCommand,
  trimSurfaceCommand,
  extendSurfaceCommand,
  capSurfaceCommand,
  reverseSurfaceCommand,
  unstitchSurfaceCommand,
  untrimSurfaceCommand,
  boundaryFillCommand,
  splitFaceCommand,
} from './freeformSurfaceCommands';
import { textReliefCommand } from './textReliefCommand';
import { profileReliefCommand } from './profileReliefCommand';
import { alignCommand, bindSnapCopyDuplicator, centerBetweenFacesCommand, distributeCommand, snapMoveCommand } from './alignCommand';
import { selectEdgeLoopCommand, selectBoundaryEdgesCommand, selectSharpEdgesCommand, invertSelectionCommand } from './selectionTools';
import { placeOnFaceCommand } from './placeOnFaceCommand';
import { planeAlongPathCommand } from './planeAlongPathCommand';
import { extendedConstructionPlaneCommands } from './constructionPlaneCommands';
import { fastenerCommand } from './fasteners';
import { mountCommand } from './mounts';
import { fastenerSizesOf, NO_SIZES, noSizeRow } from '../engine/fastenerSizeRows';
import { duplicateBody } from '../chat/features';
import { HOLE_PLANE, type Axis, type BodyRef, type FilletSection, type HolePattern, type ModelNode, type StudioDoc } from '../doc/types';
import { leafBodies, withNode } from '../doc/graph';
import { planeText } from '../doc/labels';
import { isFeaturePatternTargetKind, rectangularFeaturePatternSourceProblem } from '../doc/validate';
import { evaluateDoc, type BodyResult, type ProjectedCurveResult } from '../engine/evaluate';
import { circularFilletPair, closedCircularFilletPair } from './circularFilletPair';
import { closedFilletDragLimit } from '../engine/nativeFilletTorus';
import { shellCommand } from './shellCommand';
import { ATTACHED_RIB } from './attachedRibCommand';
import { enclosureCommands } from './enclosureCommands';
import type { BearingAssemblyInput } from '../engine/bearingContext';
import type { DisplayEdge } from '../engine/mesh';
import { centreOf, oneBody, refOf, selectedBodies } from './bodyRef';
import { ELLIPSE_SIDE_EDGE_REFUSAL, ellipseSideEdge } from '../sketch/ellipse';
import { roundFaceAxis } from './measure';
import { clampThinWallEdgeSize, qualifyDraftFaces, smartHoleCenter2D, thinWallThicknessOf } from './commandQualification';
import { planBedSplit } from '../print/splitBed';
import { planHollow } from '../print/hollow';
import { isHollowed, planLattice, type TpmsKind } from '../print/lattice';
import { allPrinterProfiles, printerProfile, processProfile, type PrinterProfile } from '../doc/materials';
import { featureId } from '../doc/ids';
import { coded, refusal } from '../engine/refusal';
import { mirrorReplacementPlane } from '../engine/mirrorReplacement';
import {
  decodeDraftPullValue,
  draftBodyEnd,
  draftAngle2,
  draftInputs,
  draftNeutral,
  draftNeutralDefault,
  draftNeutralStep,
  draftPulls,
  draftPullUnit,
  encodeDraftPullVector,
  originalCylinderDraftSelection,
  type DraftPullValue,
  type DraftPullVector,
} from './draftInputs';
import { splitPlaneHandle } from './splitPlaneHandle';
import { holeCircleCentreProblem, holeRowSpacingProblem } from './holePatternInput';
import type { Vec3 as V3 } from '../doc/refTypes';

export interface FaceSel { body: number; face: number }
export interface EdgeSel { body: number; edge: number }
export interface VertexSel { body: number; at: [number, number, number] }
/** `sketches`: finished sketches picked as profiles (node indices; see app/profiles.ts). */
/** `vertices`: corners picked (ends of edges), by body and position. */
export interface Selection { faces: FaceSel[]; edges: EdgeSel[]; bodies: number[]; sketches?: number[]; profileRegions?: { sketch: number; indices: number[] }; sketchEdges?: { sketch: number; indices: number[] }; vertices?: VertexSel[] }
/** `direct`: the direct curves and surfaces picked (their ids). */
/** placedPartCount overrides the evaluated document for assembly-only availability after metadata-only edits. */
export interface Ctx { rectangularCutSource?: BodyRef; splitSourceBounds?: { doc: StudioDoc; index: number; bounds: { min: [number, number, number]; max: [number, number, number] }; isCurrent(): boolean }; placedPartCount?: number; splitPlanePick?: FaceSel; rotateVertex?: VertexSel; moveVertices?: readonly [VertexSel, VertexSel]; viewportEndFace?: true; extrudeJoin?: ExtrudeJoinEvidence; extrudeJoinLooks?: Pick<StudioDoc, 'bodies'> & { nameOf?(body: BodyResult): string }; sewSnapshot?: SewSnapshot; thickenSnapshot?: ThickenSnapshot; fillPatternRegion?: FillFeaturePatternRegion; fillPatternAnchor?: readonly [number, number]; curvePatternPath?: CurveFeaturePatternPath; selectedInstance?: { id: string; name: string; bodies: readonly BodyResult[] }; placedInstances?: readonly { id: string; bodies: readonly BodyResult[] }[]; doc: StudioDoc; bodies: BodyResult[]; projectedCurves?: ProjectedCurveResult[]; selection: Selection; instanceSelection?: readonly string[]; instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>; pick?: [number, number, number]; holeSnapStep?: number; direct?: string[]; bearingAssembly?: BearingAssemblyInput; printers?: readonly PrinterProfile[] }

export type Values = Record<string, number | string>;
/** `when`: shown (and required) only for these values. */
export type Field = (
  | { key: string; label: string; kind: 'mm' | 'count' | 'deg' | 'ratio' | 'number'; min?: number; max?: number; step?: number }
  | { key: string; label: string; kind: 'text'; maxLength: number; optional?: boolean }
  | { key: string; label: string; kind: 'file'; accept: string; maxLength: number; filename(value: number | string): string | null }
  | { key: string; label: string; kind: 'choice'; options: readonly { value: string; label: string }[]; /** Why there is nothing to choose, when the options are none (O7: no rows loaded). */ empty?: string;
      /** Why a value is none of them, when that has a typed refusal of its own (O14: no such row). */ unknown?: (value: string) => string }
) & { when?: (values: Values) => boolean };
export const shownFields = (fields: readonly Field[], values: Values) => fields.filter(f => !f.when || f.when(values));

export interface Command {
  id: string; label: string; icon: string; shortcut?: string; group: 'create' | 'modify' | 'pattern' | 'combine' | 'inspect';
  keywords?: string;
  /** One line on what it does (the rail's tooltip). */
  hint?: string;
  available(ctx: Ctx): { ok: true } | { ok: false; reason: string };
  /** Its fields (`values`: the current ones, when they decide what is offered). */
  fields?(ctx: Ctx, values?: Values): readonly Field[];
  defaults?(ctx: Ctx): Values;
  build?(ctx: Ctx, values: Values): StudioDoc;
  /** Commands without a build run a UI action (sketch mode, measure, select, …). */
  action?: 'sketch' | 'measure' | 'interference' | 'cage' | 'assembly-cut' | 'select';
  /** Arrows in the viewport that drag one of the values (see viewport/gizmo.ts FeatureHandle). */
  handles?(ctx: Ctx, values: Values): HandleSpec[];
  /** A face, edge, or vertex clicked in the viewport while it runs (e.g., revolve axis, align face, snap target): new values, or why it cannot be used. */
  onPick?(ctx: Ctx, values: Values, hit: { face: FaceSel | null; edge: EdgeSel | null; vertex?: VertexSel | null; additive?: boolean; instance?: string; instanceFace?: FaceSel | null }): Values | { error: string } | null;
  /** What it works on, shown at the top of its HUD: each pick done or still to make. */
  steps?(ctx: Ctx, values: Values): readonly { label: string; text: string; done: boolean }[];
  /**
   * A new shape placed with the pointer before it is sized: the values that stand it at `point` (on the
   * ground or an upward face). Starting it puts it under the pointer; a click (or a drop from the rail) sets it.
   * `hole`: placed at a round hole's rim (its diameter, depth and whether it runs through).
   */
  place?(values: Values, point: [number, number, number], normal?: [number, number, number], hole?: PlacedHole): Values;
  /** Values that follow others (a move's Δ and the position it lands at): `changed` are the keys just set; `previous` is supplied by patchValues before the patch. */
  derive?(ctx: Ctx, values: Values, changed: readonly string[], previous?: Values): Values;
}

/** The values after `patch`, with the ones that follow them recomputed. */
export function patchValues(cmd: Command, ctx: Ctx, values: Values, patch: Values): Values {
  const next = { ...values, ...patch };
  return cmd.derive ? cmd.derive(ctx, next, Object.keys(patch), values) : next;
}
/**
 * The values a caller gave all at once (the agent's run_command, the facade's verbs), each kept as given; the others
 * recomputed from them (O20). patchValues takes a patch as the studio sets it, one value (or a placement) at a
 * time, where a derived value may follow it; given together, a derived value must never replace a given one — a
 * split's given `at` was moved to the body's middle because its `axis` was given too.
 */
export function givenValues(cmd: Command, ctx: Ctx, values: Values, given: Values): Values {
  return { ...patchValues(cmd, ctx, values, given), ...given };
}
/**
 * A value dragged in the viewport: an arrow at `at` along `dir`; the value becomes start + mm × `scale`
 * (default 1), in steps of `step` (default 1), held between `min` and `max`.
 */
export interface HandleSpec {
  key: string; at: [number, number, number]; dir: [number, number, number]; scale?: number; step?: number; min?: number; max?: number;
  /** Offset a straight arrow across its projected axis so nearby arrows remain distinct. */
  screenOffset?: number;
  /** An angle handle: an arc about `axis` through `centre` from `from` (then `at` and `dir` are unused). */
  arc?: { centre: [number, number, number]; axis: [number, number, number]; from: [number, number, number];
    /** Measure this opt-in angle in its actual world plane, rather than its screen image. */
    worldPlane?: true };
  /** What its readout counts in (default mm; an arc's degrees). */
  unit?: string;
  /** A puck that drags `key` along `dir` and `pair.key` along `pair.dir` at once (a centre on a face). */
  pair?: { key: string; dir: [number, number, number] };
  /** When dragged across zero, flip a companion choice field (e.g. Extrude join ↔ cut) while keeping the scalar positive. */
  flipOnZero?: { key: string; normal: string; flipped: string; minAbs?: number };
}

export { centreOf, refOf, selectedBodies };
export { cornerOf } from './moveCommand';

/**
 * A selection carried onto newly evaluated bodies: each face, edge and body to the one of the same body
 * key and persistent name (dropped when it is gone). Picked sketches are document nodes and stay.
 */
export function carrySelection(sel: Selection, from: readonly BodyResult[], to: readonly BodyResult[]): Selection {
  if (from === to) return sel;
  const index = new Map(to.map((b, i) => [b.key, i]));
  // (A body that became another — a hole added to it — is found by the names it still carries.)
  const faces = sel.faces.flatMap(f => {
    const b = from[f.body], face = b?.mesh.faces[f.face]; if (!face) return [];
    const names = face.name.split('+'), same = (g: { name: string }) => g.name.split('+').some(n => names.includes(n)), i = index.get(b.key);
    const at = i !== undefined ? [i] : to.flatMap((t, k) => t.mesh.faces.some(same) ? [k] : []);
    if (at.length !== 1) return [];
    const hit = to[at[0]].mesh.faces.find(same);
    return hit ? [{ body: at[0], face: hit.index }] : [];
  });
  const edges = sel.edges.flatMap(e => {
    const b = from[e.body], edge = b?.mesh.edges[e.edge]; if (!edge) return [];
    const same = (g: { names: string[] }) => g.names.some(n => edge.names.includes(n)), i = index.get(b.key);
    const at = i !== undefined ? [i] : to.flatMap((t, k) => t.mesh.edges.some(same) ? [k] : []);
    if (at.length !== 1) return [];
    const hit = to[at[0]].mesh.edges.find(same);
    return hit ? [{ body: at[0], edge: hit.index }] : [];
  });
  const bodies = sel.bodies.flatMap(k => { const i = from[k] ? index.get(from[k].key) : undefined; return i === undefined ? [] : [i]; });
  const out: Selection = { faces, edges, bodies, ...(sel.sketches ? { sketches: sel.sketches } : {}) };
  return JSON.stringify(out) === JSON.stringify(sel) ? sel : out;
}


const ok = { ok: true } as const;

function singlePrintTargetBody(ctx: Ctx): BodyResult | null {
  if (ctx.bodies.length === 1) return ctx.bodies[0];
  const picked = selectedBodies(ctx.selection);
  return picked.length === 1 ? ctx.bodies[picked[0]] ?? null : null;
}
const no = (reason: string) => ({ ok: false as const, reason });
const r1 = (v: number) => Math.round(v);

/** A feature pattern follows the active cut, hole, union boss, or detail producer, never an older body or direct geometry. */
function linearCutProblem(ctx: Ctx) {
  if (ctx.direct?.length) return refusal('DIRECT_PICK', 'Select one solid feature result, not a direct curve or surface.');
  const body = oneBody(ctx);
  if (!body) return refusal('ONE_BODY', 'Select one feature result to repeat.');
  const parent = refOf(body), node = ctx.doc.nodes[parent.node];
  if (parent.side !== 'solid' || !node || !isFeaturePatternTargetKind(node.kind) || node.suppressed || !leafBodies(ctx.doc.nodes).some(r => r.node === parent.node && r.side === parent.side))
    return refusal('BAD_REFERENCE', 'Select the current result of an unsuppressed cut, hole, union boss, or detail feature.');
  return null;
}

function rectangularCutSource(ctx: Ctx, parent: BodyRef): BodyRef | undefined {
  const source = ctx.rectangularCutSource;
  return source && source.node === parent.node && source.side === parent.side
    && Object.keys(source).sort().join(',') === 'node,side' ? undefined : source;
}

function priorRectangularCutProblem(ctx: Ctx, label: string) {
  const current = linearCutProblem(ctx); if (current) return current;
  const parent = refOf(oneBody(ctx)!);
  const source = rectangularCutSource(ctx, parent);
  const why = rectangularFeaturePatternSourceProblem(source, parent, ctx.doc.nodes, label);
  return why ? coded('BAD_REFERENCE', why) : null;
}

/** The hole axis and entry side of a face normal along ±X, ±Y or ±Z. */
function holeAxis(n: readonly number[]): { axis: Axis; side: 'min' | 'max' } | null {
  const k = [0, 1, 2].find(i => Math.abs(Math.abs(n[i]) - 1) < 1e-6);
  return k === undefined ? null : { axis: (['x', 'y', 'z'] as const)[k], side: n[k] > 0 ? 'max' : 'min' };
}
/** The axis a mirror plane is across. */
const MIRROR_AXIS: Record<string, 0 | 1 | 2> = { yz: 0, xz: 1, xy: 2 };
/** The selected edges, when they all belong to one body. */
const unit3 = (v: readonly number[]): [number, number, number] => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/**
 * A fillet or chamfer's size as an arrow out of the corner of the first picked edge, along the bisector
 * away from the body: it sits the size out from the edge's middle and follows the pointer (out: larger).
 * It stops at the largest size the two faces allow: the round (or the cut) meets each face r / tan(φ/2)
 * (a chamfer: d) from the edge, φ the angle between the faces inside the body, and must stay on it.
 */
function edgeHandle(ctx: Ctx, key: string, size: number, kind: 'fillet' | 'chamfer', useNativeRim = false): HandleSpec[] {
  const sel = edgesOfOneBody(ctx); if (!sel?.edges.length) return [];
  const mesh = sel.body.mesh, normals = (e: DisplayEdge) => e.faces.map(f => mesh.faces[f]?.normal).filter((x): x is [number, number, number] => !!x);
  // The largest size each edge takes: what its two faces leave either side of it (the smallest over the edges).
  const limit = (e: DisplayEdge) => {
    const n = normals(e); if (n.length !== 2) return Infinity;
    const half = (Math.PI - Math.acos(Math.max(-1, Math.min(1, n[0][0] * n[1][0] + n[0][1] * n[1][1] + n[0][2] * n[1][2])))) / 2;
    const mid = [0, 1, 2].map(k => (e.a[k] + e.b[k]) / 2), along = unit3([e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]]);
    // How far each face reaches away from the edge (across it, in the face).
    const reach = e.faces.map((f, k) => {
      const nn = n[k], t = unit3([along[1] * nn[2] - along[2] * nn[1], along[2] * nn[0] - along[0] * nn[2], along[0] * nn[1] - along[1] * nn[0]]);
      let far = 0, near = 0;
      for (let v = 0; v < mesh.faceOfVertex.length; v++) if (mesh.faceOfVertex[v] === f) {
        const d = (mesh.positions[v * 3] - mid[0]) * t[0] + (mesh.positions[v * 3 + 1] - mid[1]) * t[1] + (mesh.positions[v * 3 + 2] - mid[2]) * t[2];
        far = Math.max(far, d); near = Math.min(near, d);
      }
      return Math.max(far, -near);
    });
    const room = Math.min(...reach);
    return kind === 'fillet' ? room * Math.tan(half) : room;
  };
  const e = sel.edges[0], n = normals(e); if (n.length !== 2) return [];
  const usePickedRim = useNativeRim && ctx.selection.edges.length === sel.edges.length && !ctx.selection.faces.length;
  const closedPair = usePickedRim ? closedCircularFilletPair(sel.edges) : undefined;
  const pairLimit = closedPair ? closedFilletDragLimit(closedPair.top.circle.radius, closedPair.top.circle.centre[2] - closedPair.bottom.circle.centre[2]) : Infinity;
  const max = Math.min(pairLimit, ...sel.edges.map(limit));
  const rim = usePickedRim
    ? sel.edges.length === 1 ? e.nativeFilletRim : (closedPair ?? circularFilletPair(sel.edges))?.top.frame
    : undefined;
  const out = rim?.direction ?? unit3([n[0][0] + n[1][0], n[0][1] + n[1][1], n[0][2] + n[1][2]]);
  const mid = rim?.midpoint ?? [0, 1, 2].map(k => (e.a[k] + e.b[k]) / 2);
  const at = [0, 1, 2].map(k => mid[k] + out[k] * Math.max(0, size)) as [number, number, number];
  return [{ key, at, dir: out, min: 0.1, step: 0.5, ...(max > 0.1 && Number.isFinite(max) ? { max: Math.floor(max / 0.5) * 0.5 } : {}) }];
}

/** Shortest characteristic edge span (mm) across display edges for body-wide default radius/distance clamping. */
function displayEdgeSpan(e: DisplayEdge): number {
  let span = typeof e.nativeLength === 'number' && Number.isFinite(e.nativeLength) && e.nativeLength > 0
    ? e.nativeLength
    : Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
  if (e.nativeCircle && Number.isFinite(e.nativeCircle.radius) && e.nativeCircle.radius > 0) {
    const diameter = e.nativeCircle.radius * 2;
    span = span > 0 ? Math.min(span, diameter) : diameter;
  }
  return span;
}

/**
 * Clamp default fillet radius / chamfer distance safely when launched from a single body
 * using both `thinWallThicknessOf` and the shortest edge span (`minEdgeLen * 0.25`, floor `0.5 mm`).
 */
function clampBodyWideEdgeSize(
  defaultSize: number,
  edges: readonly DisplayEdge[],
  wallThickness: number | null,
): number {
  const thinClamped = clampThinWallEdgeSize(defaultSize, wallThickness);
  let minEdgeLen = Infinity;
  for (let i = 0; i < edges.length; i++) {
    const span = displayEdgeSpan(edges[i]);
    if (Number.isFinite(span) && span > 1e-6 && span < minEdgeLen) {
      minEdgeLen = span;
    }
  }
  if (!Number.isFinite(minEdgeLen)) return thinClamped;
  const edgeCap = Math.max(0.5, Math.round(minEdgeLen * 0.25 * 10) / 10);
  return Math.min(thinClamped, edgeCap);
}

/** All sharp, filletable solid edges of one body (excludes open sheet boundaries, same-face seams, and tangent joints). */
function sharpEdgesOfBody(body: BodyResult): DisplayEdge[] {
  const { edges, faces } = body.mesh;
  const out: DisplayEdge[] = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!e || e.boundary || !e.names.length) continue;
    const [fa, fb] = e.faces;
    if (fa < 0 || fb < 0 || fa === fb) continue;
    const faceA = faces[fa];
    const faceB = faces[fb];
    if (!faceA || !faceB) continue;
    if (faceA.name && faceA.name === faceB.name) continue;
    if (faceA.kind === 'plane' && faceB.kind === 'plane') {
      const lenA = Math.hypot(faceA.normal[0], faceA.normal[1], faceA.normal[2]);
      const lenB = Math.hypot(faceB.normal[0], faceB.normal[1], faceB.normal[2]);
      if (lenA > 1e-9 && lenB > 1e-9) {
        const cos = (
          faceA.normal[0] * faceB.normal[0] +
          faceA.normal[1] * faceB.normal[1] +
          faceA.normal[2] * faceB.normal[2]
        ) / (lenA * lenB);
        if (Math.abs(cos) > 0.999) continue;
      }
    }
    out.push(e);
  }
  return out;
}

/** The edges a fillet or chamfer works on: picked edges, every edge round picked faces, or all sharp edges of one picked body. */
function edgesOfOneBody(ctx: Ctx): { body: BodyResult; edges: DisplayEdge[]; fromBody?: true } | null {
  const { edges: sel, faces, bodies } = ctx.selection;
  if (sel.length) {
    if (sel.some(e => e.body !== sel[0].body)) return null;
    const body = ctx.bodies[sel[0].body];
    return { body, edges: sel.map(e => body.mesh.edges[e.edge]) };
  }
  if (faces.length) {
    if (faces.some(f => f.body !== faces[0].body)) return null;
    const body = ctx.bodies[faces[0].body], picked = new Set(faces.map(f => f.face));
    const edges = body?.mesh.edges.filter(e => picked.has(e.faces[0]) || picked.has(e.faces[1])) ?? [];
    return edges.length ? { body, edges } : null;
  }
  if (bodies.length === 1) {
    const body = ctx.bodies[bodies[0]];
    if (!body || body.family === 'faceted' || body.topology?.kind === 'sheet') return null;
    const edges = sharpEdgesOfBody(body);
    return edges.length ? { body, edges, fromBody: true } : null;
  }
  return null;
}

/** The refusal for picked edges that bound a side face made from an ellipse outline (null: none do). */
function ellipseSideRefusal(ctx: Ctx, edges: readonly DisplayEdge[]): string | null {
  return edges.some(e => e.names.some(n => ellipseSideEdge(ctx.doc.nodes, n))) ? ELLIPSE_SIDE_EDGE_REFUSAL : null;
}

/**
 * The two ends of the picked edges' chain — the endpoints only one of them has — the one nearer the first edge's start
 * first; null where they close a loop or branch.
 */
function chainEnds(edges: readonly DisplayEdge[]): [V3, V3] | null {
  const key = (p: readonly number[]) => p.map(x => Math.round(x * 1e4)).join(','), count = new Map<string, { p: V3; n: number }>();
  for (const e of edges) for (const p of [e.a, e.b]) { const k = key(p), c = count.get(k); if (c) c.n++; else count.set(k, { p: [p[0], p[1], p[2]], n: 1 }); }
  const loose = [...count.values()].filter(c => c.n === 1).map(c => c.p);
  if (loose.length !== 2 || [...count.values()].some(c => c.n > 2)) return null;
  const a = edges[0].a, d = (p: V3) => Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
  return d(loose[0]) <= d(loose[1]) ? [loose[0], loose[1]] : [loose[1], loose[0]];
}

/** The Fillet HUD's section (R10.5b, D103): none for a circle. */
function sectionOf(v: Values): FilletSection | undefined {
  if (v.shape === 'conic') return { kind: 'conic', rho: Number(v.rho) };
  if (v.shape === 'g2') return { kind: 'g2', tension: Number(v.tension) };
  return undefined;
}

const edgeSteps = (ctx: Ctx) => {
  const sel = edgesOfOneBody(ctx), n = sel?.edges.length ?? 0, faces = ctx.selection.edges.length ? 0 : ctx.selection.faces.length;
  const suffix = faces ? ` round the picked face${faces === 1 ? '' : 's'}` : sel?.fromBody ? ' on the picked body' : '';
  return [{ label: 'Edges', text: !n ? 'pick edges, a face, or a body' : `${n} edge${n === 1 ? '' : 's'}${suffix}`, done: n > 0 }];
};

export interface PlacedHole { d: number; depth: number; through: boolean }
/** Which way a placed shape stands (`up`: +z as built, or ±x, ±y, −z out of a side or lower face). */
const upOf = (n: readonly number[]) => { const k = [0, 1, 2].reduce((b, i) => Math.abs(n[i]) > Math.abs(n[b]) ? i : b, 2); return (n[k] < 0 ? '-' : '+') + 'xyz'[k]; };
/** The turn that takes the shape's +Z onto `up` (a quarter or half turn about X or Y), or null for +Z. */
const TURNS: Record<string, { axis: 'x' | 'y'; deg: number } | null> = { '+z': null, '-z': { axis: 'x', deg: 180 }, '+x': { axis: 'y', deg: 90 }, '-x': { axis: 'y', deg: -90 }, '+y': { axis: 'x', deg: -90 }, '-y': { axis: 'x', deg: 90 } };
function turnPoint(p: readonly number[], pivot: readonly number[], t: { axis: 'x' | 'y'; deg: number }): V3 {
  const k = t.axis === 'x' ? 0 : 1, i = (k + 1) % 3, j = (k + 2) % 3, a = t.deg * Math.PI / 180, c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a));
  const d = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]], out = [...d] as V3;
  out[i] = d[i] * c - d[j] * s; out[j] = d[i] * s + d[j] * c;
  return [out[0] + pivot[0], out[1] + pivot[1], out[2] + pivot[2]];
}
/**
 * A shape that stands out of the face it is placed on: on a side or lower face it is turned (about its base,
 * the point it was placed at) so its +Z points out of the face; its arrows turn with it and its puck slides
 * it across that face.
 */
function oriented(cmd: Command): Command {
  const base = (ctx: Ctx, v: Values): V3 => { const p = cmd.handles?.(ctx, { ...v, up: '+z' }).find(h => h.pair); return p ? [...p.at] as V3 : [Number(v.x), Number(v.y), Number(v.z)]; };
  return {
    ...cmd,
    place: (v, point, normal, hole) => ({ ...cmd.place!(v, point, normal, hole), up: normal ? upOf(normal) : '+z' }),
    build: (ctx, v) => {
      const doc = cmd.build!(ctx, v), t = TURNS[String(v.up ?? '+z')];
      if (!t) return doc;
      // Every body it makes turns (a bolt's nut and washer too); the last node's, the one remembered, last.
      const last = doc.nodes.length - 1, made = leafBodies(doc.nodes).filter(r => r.node >= ctx.doc.nodes.length && r.side === 'solid').map(r => r.node).sort((a, b) => (a === last ? 1 : 0) - (b === last ? 1 : 0));
      return made.reduce((d, node) => withNode(d, { kind: 'rotate', parent: { node, side: 'solid' }, axis: t.axis, angle: t.deg, pivot: base(ctx, v) }), doc);
    },
    handles: cmd.handles && ((ctx, v) => {
      const hs = cmd.handles!(ctx, v), up = String(v.up ?? '+z'), t = TURNS[up]; if (!t) return hs;
      const pivot = base(ctx, v), k = 'xyz'.indexOf(up[1]), [a, b] = [0, 1, 2].filter(i => i !== k), unitOf = (i: number): V3 => { const d: V3 = [0, 0, 0]; d[i] = 1; return d; };
      const turn = (p: readonly number[]) => turnPoint(p, pivot, t), turnDir = (d: readonly number[]) => turnPoint([pivot[0] + d[0], pivot[1] + d[1], pivot[2] + d[2]], pivot, t).map((x, i) => Math.round((x - pivot[i]) * 1e9) / 1e9) as V3;
      return hs.map(h => h.pair
        // The puck slides the base across the face (the values of the two axes in it).
        ? { ...h, at: pivot, key: 'xyz'[a], dir: unitOf(a), pair: { key: 'xyz'[b], dir: unitOf(b) } }
        : { ...h, at: turn(h.at), dir: turnDir(h.dir), ...(h.arc ? { arc: { ...h.arc, centre: turn(h.arc.centre), axis: turnDir(h.arc.axis), from: turn(h.arc.from) } } : {}) });
    }),
  };
}

/** A shape command whose solid remembers how it was made (its values), so picking it edits them again. */
function remembered(cmd: Command): Command {
  const build = cmd.build!;
  return { ...cmd, build: (ctx, v) => {
    const d = build(ctx, v), last = d.nodes[d.nodes.length - 1], added = d.nodes.length - ctx.doc.nodes.length;
    return last && (last.kind === 'extrude' || last.kind === 'revolve' || last.kind === 'union' || last.kind === 'rotate' || last.kind === 'thread') && added > 0
      ? { ...d, nodes: [...d.nodes.slice(0, -1), { ...last, made: { command: cmd.id, values: { ...v }, ...(added !== 2 ? { nodes: added } : {}) } }] } : d;
  } };
}

/** A split's normal from its values, or null when it is zero (or not a number). */
function splitNormal(v: Values): [number, number, number] | null {
  const n = [Number(v.nx), Number(v.ny), Number(v.nz)] as [number, number, number];
  return splitNormalProblem(n) || !(Math.hypot(...n) > 1e-9) ? null : n;
}

function splitPlaneOfPick(ctx: Ctx, pick: FaceSel | undefined): Values | null {
  if (!pick) return null;
  const face = ctx.bodies[pick.body]?.mesh.faces[pick.face];
  if (!face?.nativePlaneName || !face.nativeAxisPlane || face.facet) return null;
  return { ...face.nativeAxisPlane, planeFace: face.nativePlaneName };
}

/** Infer a tilted pull direction when selected planar faces are perpendicular to a non-cardinal axis. */
function draftFaceAxis(f: BodyResult['mesh']['faces'][number] | undefined): readonly [number, number, number] | undefined {
  if (!f || f.kind !== 'curved') return undefined;
  return f.exact?.kind === 'cylinder' ? f.exact.a : f.rulingAxis;
}

function faceSquareToPull(f: BodyResult['mesh']['faces'][number] | undefined, u: readonly [number, number, number]): boolean {
  if (!f) return false;
  if (f.kind === 'plane') return Math.abs(f.normal[0] * u[0] + f.normal[1] * u[1] + f.normal[2] * u[2]) <= 1e-6;
  const a = draftFaceAxis(f);
  if (!a) return false;
  const cx = a[1] * u[2] - a[2] * u[1], cy = a[2] * u[0] - a[0] * u[2], cz = a[0] * u[1] - a[1] * u[0];
  return Math.hypot(cx, cy, cz) <= 1e-6;
}

function isNonCardinalUnit(u: readonly [number, number, number]): boolean {
  return Math.max(Math.abs(u[0]), Math.abs(u[1]), Math.abs(u[2])) < 1 - 1e-6;
}

function inferredTiltedPull(ctx: Ctx): DraftPullVector | undefined {
  const picks = ctx.selection.faces;
  if (!picks.length || picks.some(f => f.body !== picks[0].body)) return undefined;
  if (new Set(picks.map(f => f.face)).size !== picks.length) return undefined;
  const body = ctx.bodies[picks[0].body];
  if (!body || body.topology?.kind === 'sheet') return undefined;
  const faces = picks.map(f => body.mesh.faces[f.face]);
  if (faces.some(f => !f)) return undefined;
  const perpToAll = (u: readonly [number, number, number]) => isNonCardinalUnit(u) && faces.every(f => faceSquareToPull(f, u));
  // Check the originating sketch's tilted plane normal first.
  const top = refOf(body).node;
  const node = ctx.doc.nodes[top];
  if (node?.kind === 'extrude') {
    const sk = ctx.doc.nodes[node.sketch];
    if (sk?.kind === 'sketch' && sk.plane) {
      const n = sk.plane.normal, mag = Math.hypot(n[0], n[1], n[2]);
      if (mag > 1e-12) {
        const u: [number, number, number] = [n[0] / mag, n[1] / mag, n[2] / mag];
        if (perpToAll(u)) return u;
      }
    }
  }
  // Check any selected ruled/cylindrical curved face axis (uniquely defines pull line for curved walls).
  for (const f of faces) {
    const axis = draftFaceAxis(f);
    if (!axis) continue;
    const k = Math.abs(axis[2]) >= Math.abs(axis[1]) && Math.abs(axis[2]) >= Math.abs(axis[0]) ? 2 : Math.abs(axis[1]) >= Math.abs(axis[0]) ? 1 : 0;
    const u: [number, number, number] = axis[k] < 0 ? [-axis[0], -axis[1], -axis[2]] : [axis[0], axis[1], axis[2]];
    if (perpToAll(u)) return u;
  }
  // Otherwise derive a shared pull from two non-parallel picked planar faces.
  for (let i = 0; i < faces.length; i++) {
    if (faces[i].kind !== 'plane') continue;
    for (let j = i + 1; j < faces.length; j++) {
      if (faces[j].kind !== 'plane') continue;
      const a = faces[i].normal, b = faces[j].normal;
      const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
      const mag = Math.hypot(cx, cy, cz);
      if (mag <= 1e-6) continue;
      let u: [number, number, number] = [cx / mag, cy / mag, cz / mag];
      const k = Math.abs(u[2]) >= Math.abs(u[1]) && Math.abs(u[2]) >= Math.abs(u[0]) ? 2 : Math.abs(u[1]) >= Math.abs(u[0]) ? 1 : 0;
      if (u[k] < 0) u = [-u[0], -u[1], -u[2]];
      if (perpToAll(u)) return u;
    }
  }
  return undefined;
}

/** The side faces picked for a draft (one body, flat or ruled/curved side walls, square to pull), and the extrusion they all are the sides of, if so. */
function draftOf(ctx: Ctx, pull: DraftPullValue = 'z', legacy = true, strictChain = false): { body: BodyResult; faces: string[]; extrude: number | null } | string {
  const picks = ctx.selection.faces; if (!picks.length) return 'Pick side faces of one body to draft (Shift-click for more).';
  if (picks.some(f => f.body !== picks[0].body)) return 'Pick faces of one body.';
  if (new Set(picks.map(f => f.face)).size !== picks.length) return 'Pick each side face once.';
  const body = ctx.bodies[picks[0].body]; if (!body) return 'Pick side faces of one body to draft (Shift-click for more).';
  if (body.topology?.kind === 'sheet') return 'Select side faces on a solid body: open surfaces cannot be drafted (use Thicken first).';
  if (typeof pull === 'string') {
    const cylinder = originalCylinderDraftSelection(ctx, pull);
    if (cylinder) return { body, faces: cylinder.faces, extrude: null };
    const topNode = ctx.doc.nodes[refOf(body).node];
    if (topNode?.kind === 'extrude' && topNode.sketch !== undefined) {
      const sk = ctx.doc.nodes[topNode.sketch];
      if (sk?.kind === 'sketch' && sk.plane && sk.profile === 'circle' && sk.holes?.length === 1 && picks.length === 1) {
        return 'Select both the outer cylindrical wall and bore wall together for annular tube Draft.';
      }
    }
  }
  const faces = picks.map(f => body.mesh.faces[f.face]);
  if (typeof pull !== 'string') {
    const u = draftPullUnit(pull);
    if (faces.some(f => !faceSquareToPull(f, u))) {
      return 'A draft takes flat side faces, square to the pull direction.';
    }
    const qualified = qualifyDraftFaces(ctx.doc, body, faces as BodyResult['mesh']['faces'], u, strictChain);
    if (!qualified.ok) return qualified.reason;
    return { body, faces: qualified.faces, extrude: null };
  }
  const axis = 'xyz'.indexOf(pull.slice(-1));
  const cardinalU: [number, number, number] = axis === 0 ? [1, 0, 0] : axis === 1 ? [0, 1, 0] : [0, 0, 1];
  if (faces.some(f => !faceSquareToPull(f, cardinalU))) return `A draft takes flat side faces, square to ${pull.toUpperCase()} (the pull).`;
  const qualified = qualifyDraftFaces(ctx.doc, body, faces as BodyResult['mesh']['faces'], cardinalU, strictChain);
  if (!qualified.ok) return qualified.reason;
  const names = qualified.faces;
  // Every side of the extrusion that is the body (nothing after it): that extrusion's own draft.
  const top = refOf(body).node, ex = ctx.doc.nodes[top], sides = body.mesh.faces.filter(f => new RegExp(`^${featureId(ctx.doc.nodes, top)}\\.side(\\d+|\\[[A-Za-z0-9_-]+\\])$`).test(f.name)).map(f => f.name);
  if (legacy && ex?.kind === 'extrude' && !ex.draft && sides.length && sides.length === names.length && sides.every(n => names.includes(n))) return { body, faces: names, extrude: top };
  return { body, faces: names, extrude: null };
}

const draftEnds = new WeakMap<StudioDoc, Map<string, number | undefined>>();
function selectedDraftEnd(ctx: Ctx, pull: DraftPullValue): number | undefined {
  if (typeof pull === 'string') {
    const cylinder = originalCylinderDraftSelection(ctx, pull);
    if (cylinder) return cylinder.end;
  }
  const body = ctx.bodies[ctx.selection.faces[0]?.body];
  if (!body) return undefined;
  const pullKey = typeof pull === 'string' ? pull : pull.join(',');
  const key = body.key + '/' + pullKey, entries = draftEnds.get(ctx.doc) ?? new Map<string, number | undefined>();
  if (!entries.has(key)) entries.set(key, draftBodyEnd(ctx.doc, body.key, pull));
  draftEnds.set(ctx.doc, entries);
  return entries.get(key);
}

function selectedDraftMid(ctx: Ctx, pull: DraftPullValue): number | undefined {
  const body = ctx.bodies[ctx.selection.faces[0]?.body];
  if (!body) return undefined;
  const { min, max } = body.mesh.bounds;
  if (typeof pull === 'string') {
    const axis = 'xyz'.indexOf(pull.slice(-1));
    if (axis < 0) return undefined;
    return Math.round(((min[axis] + max[axis]) / 2) * 1000) / 1000;
  }
  const u = draftPullUnit(pull);
  const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  return Math.round((c[0] * u[0] + c[1] * u[1] + c[2] * u[2]) * 1000) / 1000;
}

/** The real draft builder shared by the legacy Z command and explicit public draft options. */
export function buildDraft(ctx: Ctx, v: Values): StudioDoc {
  const pull = v.pull === undefined ? 'z' : decodeDraftPullValue(v.pull);
  if (!pull) throw refusal('VALUE', 'Draft pull is x, y, z, -x, -y, -z, or a nonzero [dx, dy, dz] vector.');
  const hasNeutral = v.neutral !== undefined, neutral = hasNeutral ? Number(v.neutral) : undefined;
  if (hasNeutral && (!Number.isFinite(neutral) || Math.abs(neutral!) > 10000)) throw refusal('VALUE', 'Draft neutral must be a finite coordinate within ±10000 mm.');
  const hasAngle2 = v.angle2 !== undefined;
  const angle2 = hasAngle2 ? Number(v.angle2) : undefined;
  if (hasAngle2 && !(Number.isFinite(angle2) && angle2 !== 0 && Math.abs(angle2!) < 45)) {
    throw refusal('DRAFT_ANGLE', 'Second draft angle is not 0 and below 45° in size.');
  }
  const d = draftOf(ctx, pull, v.pull === undefined && !hasNeutral && !hasAngle2); if (typeof d === 'string') throw refusal('DRAFT_PICK', d);
  const deg = Number(v.deg); if (!(Number.isFinite(deg) && deg !== 0 && Math.abs(deg) < 45)) throw refusal('DRAFT_ANGLE', 'A draft angle is not 0 and below 45° in size.');
  if (d.extrude !== null && !hasAngle2) return { ...ctx.doc, nodes: ctx.doc.nodes.map((n, i) => i === d.extrude && n.kind === 'extrude' ? { ...n, draft: deg } : n) };
  const storedPull: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | [number, number, number] =
    typeof pull === 'string' ? pull : [pull[0], pull[1], pull[2]];
  return withNode(ctx.doc, { kind: 'draft', parent: refOf(d.body), faces: d.faces, angle: deg,
    ...(hasAngle2 ? { angle2: angle2! } : {}),
    ...(v.pull !== undefined ? { pull: storedPull } : {}), ...(hasNeutral ? { neutral: neutral! } : {}) });
}

/** The two faces picked for a face fillet (one body): two flat ones not parallel, or any with a curved one (the kernel takes them or says why not). By name, or why not. */
function faceFilletOf(ctx: Ctx): { body: BodyResult; faces: [string, string] } | string {
  const picks = ctx.selection.faces; if (picks.length !== 2) return 'Pick two faces of one body to round between (Shift-click the second): two flat ones, or a flat one and a round one.';
  if (picks[0].body !== picks[1].body) return 'Pick faces of one body.';
  const body = ctx.bodies[picks[0].body], f = picks.map(p => body?.mesh.faces[p.face]);
  if (!body || f.some(x => !x)) return 'Pick two faces of one body to round between.';
  if (body.topology?.kind === 'sheet') return 'Pick two faces on a solid body: open surfaces cannot be face-filleted (use Thicken first).';
  const [a, b] = f as NonNullable<typeof f[number]>[], crossOf = (u: readonly number[], w: readonly number[]) => Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
  if (a.kind === 'plane' && b.kind === 'plane') {
    if (crossOf(a.normal, b.normal) < 1e-6) return 'The two faces are parallel: their planes never meet (a full round takes a top between two sides).';
  }
  // (Curved faces at any angle are the kernel's to take — by a section extruded or revolved, else the rolling ball — or
  // to refuse with the reason.)
  const name = (x: typeof a) => x.name.split('+')[0].split('#')[0];
  if (name(a) === name(b)) return 'Pick two different faces.';
  return { body, faces: [name(a), name(b)] };
}

/** A face fillet node of the two picked faces at radius `r`. */
export function buildFaceFillet(ctx: Ctx, v: Values): StudioDoc {
  const d = faceFilletOf(ctx); if (typeof d === 'string') throw refusal('FACE_FILLET_PICK', d);
  const r = Number(v.r); if (!(Number.isFinite(r) && r > 0)) throw refusal('VALUE', 'A face fillet\'s radius is a positive length.');
  return withNode(ctx.doc, { kind: 'face-fillet', parent: refOf(d.body), faces: d.faces, radius: r });
}

/** The flat +Z tops picked for a full round (one body), by name, or why not. */
function fullRoundOf(ctx: Ctx): { body: BodyResult; faces: string[] } | string {
  const picks = ctx.selection.faces; if (!picks.length) return 'Pick the flat top face of a rib or wall (Shift-click for more).';
  if (picks.some(f => f.body !== picks[0].body)) return 'Pick faces of one body.';
  const body = ctx.bodies[picks[0].body], faces = picks.map(f => body?.mesh.faces[f.face]);
  if (!body) return 'Pick the flat top face of a rib or wall (Shift-click for more).';
  if (body.topology?.kind === 'sheet') return 'Pick flat top faces on a solid body: open surfaces cannot be full-rounded (use Thicken first).';
  if (faces.some(f => !f || f.kind !== 'plane' || Math.abs(f.normal[2] - 1) > 1e-6)) return 'A full round takes flat top faces, facing up (+Z).';
  return { body, faces: faces.flatMap(f => f!.name.split('+')) };
}
const FULL_ROUND_ALONG = ['auto', 'x', 'y'] as const;

/** A full round node of the picked tops; `along` auto leaves the axis to each face's longer side. */
export function buildFullRound(ctx: Ctx, v: Values): StudioDoc {
  const along = v.along === undefined ? 'auto' : v.along;
  if (along !== 'auto' && along !== 'x' && along !== 'y') throw refusal('VALUE', 'Full round along is auto, x or y.');
  const d = fullRoundOf(ctx); if (typeof d === 'string') throw refusal('FULL_ROUND_PICK', d);
  return withNode(ctx.doc, { kind: 'full-round', parent: refOf(d.body), faces: d.faces, ...(along !== 'auto' ? { along } : {}) });
}

/** The one round face picked for a thread, by name: a shaft's (external) or a hole's, its radius; or why not. */
function threadFaceOf(ctx: Ctx): { body: BodyResult; face: string; radius: number; external: boolean } | string {
  const picks = ctx.selection.faces; if (picks.length !== 1) return 'Pick one round face: a shaft, or a hole (its tap drill).';
  const body = ctx.bodies[picks[0].body], f = body?.mesh.faces[picks[0].face];
  if (body?.topology?.kind === 'sheet') return 'Pick a round face on a solid body: open surfaces cannot be threaded (use Thicken first).';
  const axis = body && f ? roundFaceAxis(body.mesh, picks[0].face) : null;
  if (!body || !f || f.kind !== 'curved' || !f.radius || !axis) return 'A thread goes on a round face: a shaft, or a hole (its tap drill).';
  // Outward (a shaft) when the face's normals point away from its axis: summed over its vertices. (A whole round face's
  // centroid lies on its axis and its mean normal is next to nothing: read from those, a tube's bore and its outside
  // were told apart by rounding, the bore offered a shaft's relief groove and the outside a hole's clearance.)
  const m = body.mesh, P = m.positions, N = m.normals; let out = 0;
  for (let v = 0; v < m.faceOfVertex.length; v++) {
    if (m.faceOfVertex[v] !== picks[0].face) continue;
    const off = [0, 1, 2].map(k => P[3 * v + k] - axis.point[k]), along = off[0] * axis.dir[0] + off[1] * axis.dir[1] + off[2] * axis.dir[2];
    out += [0, 1, 2].reduce((acc, k) => acc + (off[k] - along * axis.dir[k]) * N[3 * v + k], 0);
  }
  return { body, face: f.name.split('+')[0].split('#')[0], radius: f.radius, external: out > 0 };
}
/** The size row nearest a thread on a face (a shaft: its diameter; a hole: its tap drill), from the person's rows. */
function threadSizeOf(ctx: Ctx, t: { radius: number; external: boolean }) {
  const rows = Object.values(fastenerSizesOf(ctx.doc)), D = 2 * t.radius, near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, b);
  return t.external ? rows.find(s => near(s.d, D)) : rows.find(s => s.tap !== undefined && near(s.tap, D)) ?? rows.filter(s => s.d > D).sort((a, b) => a.d - b.d)[0];
}

/** A tapped hole's clearance on a bolt's thread, as a modelled nut's (mm). */
const THREAD_CLEARANCE = 0.04;

/** A face-thread node of the picked round face (a hole's needs its nominal diameter `d`); `len` 0 is the whole face. */
export function buildFaceThread(ctx: Ctx, v: Values): StudioDoc {
  const t = threadFaceOf(ctx); if (typeof t === 'string') throw refusal('THREAD_PICK', t);
  const pitch = Number(v.pitch), d = Number(v.d), length = Number(v.len ?? 0), relief = v.relief === undefined ? undefined : Number(v.relief), clear = v.clear === undefined ? THREAD_CLEARANCE : Number(v.clear), end = v.end === '-' ? '-' : '+', hand = v.hand === undefined ? 'right' : v.hand;
  const flankAngle = v.flankAngle === undefined ? undefined : Number(v.flankAngle);
  const startOffset = v.startOffset === undefined ? undefined : Number(v.startOffset);
  let toleranceClass: string | undefined;
  if (v.toleranceClass !== undefined && String(v.toleranceClass).trim() !== '') {
    const raw = String(v.toleranceClass).trim();
    if (!parseThreadToleranceClass(raw)) throw refusal('VALUE', `[THREAD_TOLERANCE_CLASS] invalid ISO metric tolerance class "${raw}"`);
    toleranceClass = raw;
  }
  if (!(Number.isFinite(pitch) && pitch > 0)) throw refusal('VALUE', 'A thread\'s pitch is a positive length.');
  if (!t.external && !(Number.isFinite(d) && d > 0)) throw refusal('VALUE', 'A thread in a hole needs its nominal diameter.');
  if (hand !== 'right' && hand !== 'left') throw refusal('VALUE', 'A thread\'s hand is right or left.');
  if (!(Number.isFinite(length) && length >= 0) || (relief !== undefined && !(Number.isFinite(relief) && relief >= 0)) || !(Number.isFinite(clear) && clear >= 0)) throw refusal('VALUE', 'A thread\'s length, relief and clearance are not negative.');
  if (flankAngle !== undefined && !(Number.isFinite(flankAngle) && flankAngle > 0 && flankAngle < 180)) throw refusal('VALUE', '[THREAD_FLANK_ANGLE] flankAngle must lie strictly between 0° and 180°.');
  if (startOffset !== undefined && !(Number.isFinite(startOffset) && startOffset >= 0)) throw refusal('VALUE', '[THREAD_START_OFFSET] startOffset must be non-negative.');
  return withNode(ctx.doc, {
    kind: 'face-thread', parent: refOf(t.body), face: t.face, pitch,
    ...(!t.external || (Number.isFinite(d) && Math.abs(d - 2 * t.radius) > 1e-9 * Math.max(1, d)) ? { diameter: d } : {}),
    ...(length > 0 ? { length } : {}),
    ...(end === '-' ? { end } : {}),
    ...(t.external && relief !== undefined && relief !== pitch ? { relief } : {}),
    ...((!t.external && clear !== THREAD_CLEARANCE) || (t.external && v.clear !== undefined) ? { clearance: clear } : {}),
    ...(hand === 'left' ? { hand: 'left' as const } : {}),
    ...(flankAngle !== undefined && Math.abs(flankAngle - 60) > 1e-9 ? { flankAngle } : {}),
    ...(toleranceClass !== undefined ? { toleranceClass } : {}),
    ...(startOffset !== undefined && startOffset > 0 ? { startOffset } : {}),
  });
}

/** One planar face on a solid body picked for a dome (raised pillow or concave dish), or why not. */
function domeFaceOf(ctx: Ctx): { body: BodyResult; face: string; centroid: V3; normal: V3 } | string {
  const picks = ctx.selection.faces;
  if (picks.length !== 1) return 'Pick one flat face on a solid body to raise a dome or dish.';
  const body = ctx.bodies[picks[0].body];
  const f = body?.mesh.faces[picks[0].face];
  if (!body || !f) return 'Pick one flat face on a solid body to raise a dome or dish.';
  if (body.topology?.kind === 'sheet') return 'Pick a flat face on a solid body: open surfaces cannot be domed (use Thicken first).';
  if (body.family === 'point-cloud' || body.family === 'faceted') return 'Dome works on exact solid B-Rep faces, not mesh or point-cloud bodies.';
  if (f.kind !== 'plane') return 'Dome requires a flat (planar) face.';
  const faceName = f.name.split('+')[0].split('#')[0];
  return { body, face: faceName, centroid: f.centroid, normal: f.normal };
}

/** Build a `face-dome` node on the picked planar face. */
export function buildFaceDome(ctx: Ctx, v: Values): StudioDoc {
  const d = domeFaceOf(ctx);
  if (typeof d === 'string') throw refusal('FACE_DOME_PICK', d);
  const height = Number(v.height);
  if (!(Number.isFinite(height) && height > 0)) throw refusal('VALUE', 'Dome height must be a positive length.');
  const inset = v.inset === undefined ? 0 : Number(v.inset);
  if (!(Number.isFinite(inset) && inset >= 0)) throw refusal('VALUE', 'Dome rim inset cannot be negative.');
  const shape = v.shape === 'spherical' ? 'spherical' : 'elliptical';
  const direction = v.direction === 'concave' ? 'concave' : 'convex';
  const continuous = v.style === 'faceted' ? false : true;
  return withNode(ctx.doc, {
    kind: 'face-dome',
    parent: refOf(d.body),
    face: d.face,
    height,
    ...(shape !== 'elliptical' ? { shape } : {}),
    ...(direction !== 'convex' ? { direction } : {}),
    ...(inset > 0 ? { inset } : {}),
    ...(!continuous ? { continuous: false } : {}),
  });
}

function boundsOverlap3D(a: BodyResult['mesh']['bounds'], b: BodyResult['mesh']['bounds']): boolean {
  for (let k = 0; k < 3; k++) {
    if (a.max[k] <= b.min[k] + 1e-6 || b.max[k] <= a.min[k] + 1e-6) return false;
  }
  return true;
}

function boundsTouchOrOverlap3D(a: BodyResult['mesh']['bounds'], b: BodyResult['mesh']['bounds']): boolean {
  for (let k = 0; k < 3; k++) {
    if (a.max[k] < b.min[k] - 1e-4 || b.max[k] < a.min[k] - 1e-4) return false;
  }
  return true;
}

function areBodyBoundsConnected(bodies: readonly BodyResult[]): boolean {
  if (bodies.length <= 1) return true;
  const visited = new Uint8Array(bodies.length);
  const queue = [0];
  visited[0] = 1;
  let seen = 1;
  while (queue.length) {
    const cur = queue.shift()!;
    for (let j = 0; j < bodies.length; j++) {
      if (visited[j]) continue;
      if (boundsTouchOrOverlap3D(bodies[cur].mesh.bounds, bodies[j].mesh.bounds)) {
        visited[j] = 1;
        seen++;
        queue.push(j);
      }
    }
  }
  return seen === bodies.length;
}

function oneModelBody(ctx: Ctx) {
  const b = oneBody(ctx);
  return b && b.family !== 'point-cloud' ? b : null;
}

const BOX_FIELDS: readonly Field[] = [
  { key: 'w', label: 'Width X', kind: 'mm', min: 1 }, { key: 'd', label: 'Depth Y', kind: 'mm', min: 1 }, { key: 'h', label: 'Height Z', kind: 'mm', min: 1 },
  { key: 'x', label: 'At X', kind: 'mm' }, { key: 'y', label: 'At Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' },
];
const CYLINDER_FIELDS: readonly Field[] = [
  { key: 'r', label: 'Radius', kind: 'mm', min: 0.5 }, { key: 'h', label: 'Height', kind: 'mm', min: 1 },
  { key: 'x', label: 'Centre X', kind: 'mm' }, { key: 'y', label: 'Centre Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' },
];
const FACE_FILLET_FIELDS: readonly Field[] = [{ key: 'r', label: 'Radius', kind: 'mm', min: 0.1 }];
const FULL_ROUND_FIELDS: readonly Field[] = [
  { key: 'along', label: 'Along', kind: 'choice', options: FULL_ROUND_ALONG.map(a => ({ value: a, label: a === 'auto' ? 'Longer side' : a.toUpperCase() })) },
];
const DECIMATE_FIELDS: readonly Field[] = [
  { key: 'target', label: 'Target', kind: 'choice', options: [{ value: 'ratio', label: 'Keep %' }, { value: 'triangles', label: 'Target triangles' }] },
  { key: 'keep', label: 'Keep %', kind: 'count', min: 1, max: 99, when: v => v.target !== 'triangles' },
  { key: 'triangles', label: 'Target triangles', kind: 'count', min: 4, when: v => v.target === 'triangles' },
  { key: 'maxError', label: 'Max error (0: none)', kind: 'mm', min: 0 },
  { key: 'crease', label: 'Crease angle (0: regions only)', kind: 'deg', min: 0, max: 180 },
];
const CONVERT_MESH_TO_CAD_FIELDS: readonly Field[] = [
  { key: 'planarAngle', label: 'Planar angle', kind: 'deg', min: 0.5, max: 15 },
  { key: 'smoothAngle', label: 'Smooth angle', kind: 'deg', min: 10, max: 85 },
  { key: 'keepUnrecognizedFacets', label: 'Unrecognized regions', kind: 'choice', options: [{ value: 'keep', label: 'Preserve facets' }, { value: 'planar', label: 'Triangulate planar' }] },
];
const FIT_MESH_SECTION_FIELDS: readonly Field[] = [
  { key: 'plane', label: 'Plane', kind: 'choice', options: [{ value: 'xy', label: 'XY (Z axis)' }, { value: 'xz', label: 'XZ (Y axis)' }, { value: 'yz', label: 'YZ (X axis)' }] },
  { key: 'offset', label: 'Offset', kind: 'mm' },
];
const SCALE_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Scale type', kind: 'choice', options: [{ value: 'uniform', label: 'Uniform' }, { value: 'non-uniform', label: 'Non-uniform (X / Y / Z)' }] },
  { key: 'factor', label: 'Factor', kind: 'ratio', min: 0, max: 1000, when: v => v.mode !== 'non-uniform' },
  { key: 'sx', label: 'Scale X', kind: 'ratio', min: 0, max: 1000, when: v => v.mode === 'non-uniform' },
  { key: 'sy', label: 'Scale Y', kind: 'ratio', min: 0, max: 1000, when: v => v.mode === 'non-uniform' },
  { key: 'sz', label: 'Scale Z', kind: 'ratio', min: 0, max: 1000, when: v => v.mode === 'non-uniform' },
  { key: 'px', label: 'Pivot X', kind: 'mm' }, { key: 'py', label: 'Pivot Y', kind: 'mm' }, { key: 'pz', label: 'Pivot Z', kind: 'mm' },
];
const DUPLICATE_FIELDS: readonly Field[] = [
  { key: 'dx', label: 'Offset X', kind: 'mm' }, { key: 'dy', label: 'Offset Y', kind: 'mm' }, { key: 'dz', label: 'Offset Z', kind: 'mm' },
];
const SPLIT_FIELDS: readonly Field[] = [
  { key: 'axis', label: 'Normal', kind: 'choice', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }, { value: 'n', label: 'Any direction' }] },
  { key: 'nx', label: 'Normal X', kind: 'number', when: v => v.axis === 'n' }, { key: 'ny', label: 'Normal Y', kind: 'number', when: v => v.axis === 'n' }, { key: 'nz', label: 'Normal Z', kind: 'number', when: v => v.axis === 'n' },
  { key: 'at', label: 'At', kind: 'mm' },
  { key: 'outputSide', label: 'Output side', kind: 'choice', options: [{ value: 'both', label: 'Both' }, { value: 'negative', label: 'Negative' }, { value: 'positive', label: 'Positive' }] },
];
const HOLLOW_FIELDS: readonly Field[] = [
  { key: 't', label: 'Wall', kind: 'mm' }, { key: 'h', label: 'Voxel', kind: 'mm' }, { key: 'drain', label: 'Drain Ø', kind: 'mm' },
];
const LATTICE_FIELDS: readonly Field[] = [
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

const FACE_FILLET_DEFAULTS: Values = { r: 2 };
const FULL_ROUND_DEFAULTS: Values = { along: 'auto' };
const CHAMFER_DEFAULTS: Values = Object.freeze({ profile: 'equal', distance: 2, distance2: 4, angle: 30, flip: 'no', overflow: 'none' });
const FILLET_DEFAULTS: Values = Object.freeze({ radius: 3, endRadius: 0, stationMode: 'ends', stationAt: 50, stationRadius: 3, station2At: 75, station2Radius: 3, shape: 'circular', rho: 0.5, tension: 0.5, rollOver: 'no', keepTopEdge: 'no', overflow: 'none' });
const CONVERT_MESH_TO_CAD_DEFAULTS: Values = { planarAngle: 2.5, smoothAngle: 42, keepUnrecognizedFacets: 'keep' };
const LINEAR_FEATURE_PATTERN_DEFAULTS: Values = { axis: 'x', spacing: 20, count: 3 };
const RECT_FEATURE_PATTERN_DEFAULTS: Values = { axis: 'x', spacing: 16, count: 3, axis2: 'y', spacing2: 16, count2: 2 };
const HOLLOW_DEFAULTS: Values = { t: 2, h: 0.5, drain: 4 };
const LATTICE_DEFAULTS: Values = { kind: 'gyroid', cell: 8, thickness: 0.6, h: 0.5 };
const FACE_THREAD_FALLBACK_DEFAULTS: Values = { pitch: 1, d: 6, len: 0, end: '+', relief: 1, clear: THREAD_CLEARANCE, hand: 'right', flankAngle: 60, startOffset: 0, toleranceClass: '' };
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
const FACE_KNURL_FIELDS: readonly Field[] = [
  { key: 'pattern', label: 'Pattern', kind: 'choice', options: FACE_KNURL_PATTERN_OPTIONS },
  { key: 'mode', label: 'Mode', kind: 'choice', options: FACE_KNURL_MODE_OPTIONS },
  { key: 'count', label: 'Teeth', kind: 'count', min: 8, max: 64 },
  { key: 'depth', label: 'Depth', kind: 'mm', min: 0.15, max: 3, step: 0.1 },
  { key: 'helixAngle', label: 'Helix angle', kind: 'deg', min: 15, max: 45, step: 5, when: (v: Values) => v.pattern !== 'straight' },
  { key: 'len', label: 'Length (0: auto)', kind: 'mm', min: 0, step: 1 },
  { key: 'startOffset', label: 'Start offset', kind: 'mm', min: 0, step: 0.5 },
  { key: 'end', label: 'From', kind: 'choice', options: FACE_KNURL_END_OPTIONS },
];
const FACE_KNURL_DEFAULTS: Values = {
  pattern: 'diamond',
  mode: 'raised',
  count: 24,
  depth: 0.6,
  helixAngle: 30,
  len: 0,
  startOffset: 1,
  end: '+',
};

function knurlFaceOf(ctx: Ctx) {
  const t = threadFaceOf(ctx);
  if (typeof t === 'string') return 'Pick one external cylindrical face (shaft, knob, or grip ring) to knurl.';
  if (!t.external) return 'Knurling requires an external cylindrical face, not an internal hole.';
  return t;
}

function buildFaceKnurl(ctx: Ctx, v: Values): StudioDoc {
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
const FACE_DOME_FIELDS: Field[] = [
  { key: 'height', label: 'Height', kind: 'mm', min: 0.2, step: 0.5 },
  { key: 'shape', label: 'Profile', kind: 'choice', options: FACE_DOME_SHAPE_OPTIONS },
  { key: 'direction', label: 'Direction', kind: 'choice', options: FACE_DOME_DIRECTION_OPTIONS },
  { key: 'inset', label: 'Rim inset', kind: 'mm', min: 0, step: 0.5 },
  { key: 'style', label: 'Style', kind: 'choice', options: FACE_DOME_STYLE_OPTIONS },
];
const FACE_DOME_DEFAULTS: Values = { height: 5, shape: 'elliptical', direction: 'convex', inset: 0, style: 'continuous' };
const CRUSH_RIB_PROFILE_OPTIONS = [
  { value: 'pointed', label: 'Pointed (triangular)' },
  { value: 'flat', label: 'Flat (trapezoidal)' },
] as const;
const CRUSH_RIB_END_OPTIONS = [
  { value: '+', label: 'The + end' },
  { value: '-', label: 'The − end' },
] as const;
const CRUSH_RIB_FIELDS: readonly Field[] = [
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
const CRUSH_RIB_DEFAULTS: Values = {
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

function crushRibFaceOf(ctx: Ctx) {
  const t = threadFaceOf(ctx);
  if (typeof t === 'string') return 'Pick one internal cylindrical bore face (boss hole or bearing pocket) for crush ribs.';
  if (t.external) return 'Crush ribs require an internal cylindrical bore face, not an external shaft.';
  return t;
}

function buildCrushRib(ctx: Ctx, v: Values): StudioDoc {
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

const HOLE_TYPE_BASE_OPTIONS = [
  { value: 'through', label: 'Through' },
  { value: 'blind', label: 'To a depth' },
  { value: 'counterbore', label: 'Counterbored' },
  { value: 'countersink', label: 'Countersunk' },
  { value: 'tapped', label: 'Tapped' },
];
const HOLE_TYPE_WITH_DRILL_OPTIONS = [
  { value: 'through', label: 'Through' },
  { value: 'blind', label: 'To a depth' },
  { value: 'blind-drill', label: 'Blind with drill point' },
  { value: 'counterbore', label: 'Counterbored' },
  { value: 'countersink', label: 'Countersunk' },
  { value: 'tapped', label: 'Tapped' },
];
const HOLE_TEND_OPTIONS = [{ value: 'through', label: 'Through' }, { value: 'blind', label: 'To a depth' }];
const HOLE_PAT_OPTIONS = [{ value: 'one', label: 'One hole' }, { value: 'row', label: 'In a row' }, { value: 'circle', label: 'On a circle' }];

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
const FACE_THREAD_EXTERNAL_FIELDS: Field[] = [
  { key: 'pitch', label: 'Pitch', kind: 'mm', min: 0.2, step: 0.05 },
  ...FACE_THREAD_COMMON_FIELDS,
  { key: 'relief', label: 'Relief groove', kind: 'mm', min: 0 },
];
const FACE_THREAD_INTERNAL_FIELDS: Field[] = [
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
const EDGE_OVERFLOW_OPTIONS = Object.freeze([
  { value: 'none', label: 'Strict' },
  { value: 'auto', label: 'Auto consume' },
]);
const CHAMFER_STD_FIELDS_OVERFLOW: Field = { key: 'overflow', label: 'Face overflow', kind: 'choice', options: EDGE_OVERFLOW_OPTIONS };
const CHAMFER_EQUAL_FIELDS: readonly Field[] = Object.freeze([...CHAMFER_STD_FIELDS, CHAMFER_STD_FIELDS_OVERFLOW]);
const CHAMFER_TWO_DIST_FIELDS: readonly Field[] = Object.freeze([
  CHAMFER_STD_FIELDS[0],
  { key: 'distance', label: 'Distance 1', kind: 'mm', min: 0 },
  ...CHAMFER_STD_FIELDS.slice(2),
  CHAMFER_STD_FIELDS_OVERFLOW,
]);

const FILLET_STATION_MODE_OPTIONS = [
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
const FILLET_TAIL_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Section', kind: 'choice', options: FILLET_SHAPE_OPTIONS },
  { key: 'rho', label: 'Rho', kind: 'ratio', min: 0, max: 1, step: 0.05, when: v => v.shape === 'conic' },
  { key: 'tension', label: 'Tension', kind: 'ratio', min: 0, max: 1, step: 0.05, when: v => v.shape === 'g2' },
  { key: 'rollOver', label: 'Step roll-over', kind: 'choice', options: FILLET_ROLLOVER_OPTIONS },
  { key: 'keepTopEdge', label: 'Keep top edge', kind: 'choice', options: FILLET_KEEP_TOP_OPTIONS },
  { key: 'overflow', label: 'Face overflow', kind: 'choice', options: EDGE_OVERFLOW_OPTIONS },
];
const FILLET_SIMPLE_FIELDS: Field[] = [
  { key: 'radius', label: 'Radius', kind: 'mm', min: 0.1 },
  { key: 'endRadius', label: 'End radius (0: same)', kind: 'mm', min: 0 },
  ...FILLET_TAIL_FIELDS,
];

const MIRROR_PLANE_OPTIONS = [
  { value: 'yz', label: 'YZ (across X)' },
  { value: 'xz', label: 'XZ (across Y)' },
  { value: 'xy', label: 'XY (across Z)' },
];
const MIRROR_SOLID_FIELDS: Field[] = [
  { key: 'plane', label: 'Plane', kind: 'choice', options: MIRROR_PLANE_OPTIONS },
  { key: 'at', label: 'Plane at', kind: 'mm' },
  { key: 'result', label: 'Result', kind: 'choice', options: [
    { value: 'combined', label: 'Original and reflection' },
    { value: 'separate', label: 'Separate bodies' },
    { value: 'reflected', label: 'Reflected body only' },
  ] },
];
const MIRROR_SHEET_FIELDS: Field[] = [
  MIRROR_SOLID_FIELDS[0],
  MIRROR_SOLID_FIELDS[1],
  { key: 'result', label: 'Result', kind: 'choice', options: [
    { value: 'combined', label: 'Original and reflection' },
    { value: 'reflected', label: 'Reflected body only' },
  ] },
];
const SPLIT_BED_CONNECTOR_OPTIONS = [
  { value: 'dowel', label: 'Dowel (a separate pin)' },
  { value: 'plug', label: 'Plug (a pin on one piece)' },
];
const SPLIT_BED_TAIL_FIELDS: readonly Field[] = [
  { key: 'connector', label: 'Connector', kind: 'choice', options: SPLIT_BED_CONNECTOR_OPTIONS },
  { key: 'd', label: 'Pin Ø', kind: 'mm' },
  { key: 'length', label: 'Pin length', kind: 'mm' },
  { key: 'count', label: 'Per cut', kind: 'count', min: 1, max: 8 },
  { key: 'fit', label: 'Fit (radial)', kind: 'mm' },
  { key: 'wall', label: 'Wall round a bore', kind: 'mm' },
];

const NO_MESH_BODY = no('Select one mesh body (an imported STL, OBJ or scan).');
const NO_SLICE_BODY = no('Select one mesh or solid body to slice.');
const NO_SCALE_BODY = no('Select one solid or mesh body to scale.');
const NO_MIRROR_BODY = no('Select one solid or mesh body to mirror.');
const NO_COPY_BODY = no('Select one solid or mesh body to copy.');
const NO_HOLLOW_SELECT = no('Select one solid body to hollow for printing.');
const NO_HOLLOW_EMPTY = no('There is no body to hollow.');
const NO_LATTICE_MULTI = no('The part has several bodies: the lattice fills one hollowed body.');
const NO_LATTICE_EMPTY = no('There is no body to fill.');
const NO_LATTICE_NOT_HOLLOW = no('Hollow the part for printing first: the lattice fills its closed shell.');
const NO_SPLIT_BED_SELECT = no('Select one solid body to split for the print bed.');
const NO_SPLIT_BED_EMPTY = no('There is no body to split.');
const NO_INTERFERENCE = no('Interference needs two or more bodies.');
const NO_ASSEMBLY_CUT = no('Assembly cut needs placed parts: add a part to the assembly first.');
const NO_SUBD_BODY = no('Pick a SubD body (its cage is edited).');
const NO_HOLE_NO_FACE = no('Select the flat face where the hole goes in.');
const NO_HOLE_MULTI_FACE = no('Leave only one flat face selected where the hole goes in.');
const NO_HOLE_SHEET = no('Select a flat face on a solid body: open surfaces cannot be drilled.');
const NO_HOLE_NOT_FLAT = no('The selected face is not flat. Select a flat face facing ±X, ±Y or ±Z instead.');
const NO_HOLE_TILTED = no('The selected flat face is tilted. Select a flat face facing ±X, ±Y or ±Z instead.');
const NO_CHAMFER_EDGES = no('Select edges, a face, or a single solid body to chamfer (Shift-click for more edges).');
const NO_CHAMFER_SHEET = no('Select edges on a solid body: open surfaces cannot be chamfered (use Thicken first).');
const NO_FILLET_EDGES = no('Select edges, a face, or a single solid body to round (Shift-click for more edges).');
const NO_FILLET_SHEET = no('Select edges on a solid body: open surfaces cannot be filleted (use Thicken first).');
const NO_SPLIT_BODY = no('Select one solid or mesh body to split.');
const NO_SPLIT_SHEET = no('Select a solid or mesh body to split: use Trim for open surfaces.');
const SPLIT_PLANE_PICK_ERROR = { error: 'Pick an original planar face normal to X, Y or Z. For a tilted plane, choose Any direction and enter its Normal X/Y/Z and At values.' } as const;
const NO_BOOLEAN_UNION_BODIES = no('Select two or more bodies (Shift-click to add).');
const NO_BOOLEAN_PAIR_BODIES = no('Select two bodies (Shift-click the second).');
const NO_BOOLEAN_SHEET = no('Select solid bodies to combine: open surfaces cannot use solid booleans (use Sew or Thicken first).');
const NO_INTERSECT_OVERLAP = no('Move the two bodies so they overlap in 3D before running Intersect.');
const NO_UNION_DISJOINT = no('Move the bodies so they touch or overlap in 3D before running Union.');
const NO_SUBTRACT_KEEP_TOOL_BODIES = no('Select two bodies (Shift-click the cutter body second).');

const allCommands: Command[] = [
  {
    id: 'sketch', label: 'Sketch', icon: 'cad-sketch', hint: 'Draw a profile on a plane or a flat face', shortcut: 'S', group: 'create', keywords: 'profile draw rectangle circle polygon',
    available: () => ok, action: 'sketch',
  },
  ...profileCommands,
  deleteFaceCommand,
  defeatureCommand,
  splitLineCommand,
  replaceFaceCommand,
  pivotFaceCommand,
  ...sheetCommands,
  ...joineryCommands,
  ...frameCommands,
  ...fitCommands,
  ...shaftCommands,
  ...glandCommands,
  ...driveCommands,
  ...connectorCommands,
  ...weldmentCommands,
  textCommand,
  explodeTextCommand,
  thickenCommand,
  sewCommand,
  textReliefCommand,
  profileReliefCommand,
  cylindricalWrapCommand,
  bandSurfaceCommand,
  blendSurfaceCommand,
  networkSurfaceCommand,
  projectCurveCommand,
  surfaceEmbossCommand,
  surfacePatchCommand,
  surfaceExtrudeCommand,
  surfaceRevolveCommand,
  railRevolveCommand,
  surfaceLoftCommand,
  surfaceSweepCommand,
  offsetSurfaceCommand,
  ruledSurfaceCommand,
  trimSurfaceCommand,
  extendSurfaceCommand,
  capSurfaceCommand,
  reverseSurfaceCommand,
  unstitchSurfaceCommand,
  untrimSurfaceCommand,
  boundaryFillCommand,
  convertToSubdCommand,
  splitFaceCommand,
  {
    id: 'box', label: 'Box', icon: 'cad-box', hint: 'A block by width, depth and height', shortcut: 'B', group: 'create', keywords: 'cube block plate',
    available: () => ok,
    fields: () => BOX_FIELDS,
    defaults: ctx => {
      const top = ctx.selection.faces[0] && ctx.bodies[ctx.selection.faces[0].body]?.mesh.faces[ctx.selection.faces[0].face];
      if (top && top.normal[2] > 0.99) return { w: 16, d: 16, h: 16, x: r1(top.centroid[0] - 8), y: r1(top.centroid[1] - 8), z: r1(top.centroid[2]) };
      const right = ctx.bodies.reduce((m, b) => Math.max(m, b.mesh.bounds.max[0]), -Infinity);
      return { w: 32, d: 32, h: 16, x: Number.isFinite(right) ? r1(right + 16) : 0, y: 0, z: 0 };
    },
    // Centred on the pointer.
    place: (v, [px, py, pz]) => ({ ...v, x: r1(px - Number(v.w) / 2), y: r1(py - Number(v.d) / 2), z: pz }),
    // A puck under it to slide it; width, depth and height: an arrow on the +X, +Y and +Z faces.
    handles: (_, v) => {
      const [w, d, h, x, y, z] = ['w', 'd', 'h', 'x', 'y', 'z'].map(k => Number(v[k]));
      return [puck([x + w / 2, y + d / 2, z]), { key: 'w', at: [x + w, y + d / 2, z + h / 2], dir: [1, 0, 0], min: 1 }, { key: 'd', at: [x + w / 2, y + d, z + h / 2], dir: [0, 1, 0], min: 1 }, { key: 'h', at: [x + w / 2, y + d / 2, z + h], dir: [0, 0, 1], min: 1 }];
    },
    build: (ctx, v) => {
      const x = Number(v.x), y = Number(v.y), z = Number(v.z);
      const doc = withNode(ctx.doc, { kind: 'sketch', profile: 'rectangle', min: [x, y], max: [x + Number(v.w), y + Number(v.d)] });
      return withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: Number(v.h), ...(z ? { from: z } : {}) });
    },
  },
  {
    id: 'cylinder', label: 'Cylinder', icon: 'cad-cylinder', hint: 'A round bar by radius and height', shortcut: 'Y', group: 'create', keywords: 'rod shaft round boss',
    available: () => ok,
    fields: () => CYLINDER_FIELDS,
    defaults: ctx => {
      const right = ctx.bodies.reduce((m, b) => Math.max(m, b.mesh.bounds.max[0]), -Infinity);
      return { r: 8, h: 24, x: Number.isFinite(right) ? r1(right + 24) : 0, y: 16, z: 0 };
    },
    place: (v, [x, y, z]) => ({ ...v, x, y, z }),
    handles: (_, v) => { const [r, h, x, y, z] = ['r', 'h', 'x', 'y', 'z'].map(k => Number(v[k])); return [puck([x, y, z]), { key: 'r', at: [x + r, y, z + h / 2], dir: [1, 0, 0], min: 0.5, step: 0.5 }, { key: 'h', at: [x, y, z + h], dir: [0, 0, 1], min: 1 }]; },
    build: (ctx, v) => {
      const doc = withNode(ctx.doc, { kind: 'sketch', profile: 'circle', center: [Number(v.x), Number(v.y)], radius: Number(v.r) });
      return withNode(doc, { kind: 'extrude', sketch: doc.nodes.length - 1, height: Number(v.h), ...(Number(v.z) ? { from: Number(v.z) } : {}) });
    },
  },
  ...primitives,
  fastenerCommand,
  mountCommand,
  {
    id: 'hole', label: 'Hole', icon: 'cad-hole', hint: 'A round hole into a flat face: through, to a depth, counterbored, countersunk or tapped', shortcut: 'H', group: 'create', keywords: 'drill bore through side cross counterbore blind countersink countersunk csk tapped thread tap',
    available: ctx => {
      if (ctx.selection.faces.length === 0) return NO_HOLE_NO_FACE;
      if (ctx.selection.faces.length > 1) return NO_HOLE_MULTI_FACE;
      const f = ctx.selection.faces[0], body = ctx.bodies[f.body], face = body.mesh.faces[f.face];
      if (body.topology?.kind === 'sheet') return NO_HOLE_SHEET;
      if (face.kind !== 'plane') return NO_HOLE_NOT_FLAT;
      if (!holeAxis(face.normal)) return NO_HOLE_TILTED;
      return ok;
    },
    fields: ctx => {
      const f = ctx.selection.faces[0], { axis, side } = holeAxis(ctx.bodies[f.body].mesh.faces[f.face].normal)!, [a, b] = HOLE_PLANE[axis];
      return [{ key: 'type', label: 'Type', kind: 'choice', options: axis === 'z' && side === 'max' ? HOLE_TYPE_WITH_DRILL_OPTIONS : HOLE_TYPE_BASE_OPTIONS },
        { key: 'd', label: 'Diameter', kind: 'mm', min: 0.5 },
        { key: 'thread', label: 'Thread', kind: 'choice', options: Object.entries(fastenerSizesOf(ctx.doc)).map(([m, s]) => ({ value: m, label: `${m} × ${s.pitch} (drill Ø${s.tap})` })), empty: NO_SIZES, when: v => v.type === 'tapped' },
        { key: 'tend', label: 'Ends', kind: 'choice', options: HOLE_TEND_OPTIONS, when: v => v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink' },
        { key: 'depth', label: 'Depth', kind: 'mm', min: 0.5, when: v => v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind') },
        { key: 'drillDepth', label: 'Cylindrical depth', kind: 'mm', min: 0.5, when: v => v.type === 'blind-drill' },
        { key: 'pointAngle', label: 'Drill point angle', kind: 'deg', min: 60, max: 170, step: 1, when: v => v.type === 'blind-drill' },
        { key: 'csd', label: 'Countersink Ø', kind: 'mm', min: 1, when: v => v.type === 'countersink' },
        { key: 'csa', label: 'Countersink angle', kind: 'deg', min: 30, max: 150, step: 1, when: v => v.type === 'countersink' },
        { key: 'pat', label: 'Copies', kind: 'choice', options: HOLE_PAT_OPTIONS, when: v => v.type !== 'blind-drill' },
        { key: 'pn', label: 'Count', kind: 'count', min: 2, max: 64, when: v => v.type !== 'blind-drill' && v.pat !== 'one' && v.pat !== undefined },
        { key: 'pa', label: 'Step ' + a.toUpperCase(), kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'row' }, { key: 'pb', label: 'Step ' + b.toUpperCase(), kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'row' },
        { key: 'qa', label: 'Circle centre ' + a.toUpperCase(), kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'circle' }, { key: 'qb', label: 'Circle centre ' + b.toUpperCase(), kind: 'mm', when: v => v.type !== 'blind-drill' && v.pat === 'circle' },
        { key: 'cd', label: 'Counterbore Ø', kind: 'mm', min: 1, when: v => v.type === 'counterbore' }, { key: 'ch', label: 'Counterbore depth', kind: 'mm', min: 0.5, when: v => v.type === 'counterbore' },
        { key: 'x', label: 'Centre ' + a.toUpperCase(), kind: 'mm' }, { key: 'y', label: 'Centre ' + b.toUpperCase(), kind: 'mm' }];
    },
    defaults: ctx => {
      const f = ctx.selection.faces[0]; const body = ctx.bodies[f.body]; const face = body.mesh.faces[f.face];
      const [a, b] = HOLE_PLANE[holeAxis(face.normal)!.axis].map(k => 'xyz'.indexOf(k));
      const [px, py] = ctx.pick ? [ctx.pick[a], ctx.pick[b]] : smartHoleCenter2D(body.mesh, f.face, a, b);
      const snap = ctx.pick && typeof ctx.holeSnapStep === 'number' && Number.isFinite(ctx.holeSnapStep) && ctx.holeSnapStep >= 0
        ? ctx.holeSnapStep : 1;
      const coordinate = (value: number) => snap === 0 ? value : Math.round(value / snap) * snap;
      // (A bolt circle about the face's middle, a row along its first axis.)
      return { type: 'through', d: 8, depth: 6, drillDepth: 6, pointAngle: 118, cd: 14, ch: 4, csd: 16, csa: 90, thread: 'M6', tend: 'through', x: coordinate(px), y: coordinate(py), pat: 'one', pn: 4, pa: 10, pb: 0, qa: r1(face.centroid[a]), qb: r1(face.centroid[b]) };
    },
    // Tapped: the diameter is the thread's tap drill.
    derive: (ctx, v, changed) => {
      if (v.type === 'blind-drill' && changed.includes('type')) return { ...v, pat: 'one' };
      const size = fastenerSizesOf(ctx.doc)[String(v.thread)];
      return v.type === 'tapped' && (changed.includes('thread') || changed.includes('type')) && size ? { ...v, d: size.tap } : v;
    },
    steps: (ctx, v) => {
      const pick = ctx.selection.faces[0], face = ctx.bodies[pick.body].mesh.faces[pick.face];
      const size = fastenerSizesOf(ctx.doc)[String(v.thread)];
      const radius = Number(v.d) / 2, drillDepth = Number(v.drillDepth), pointAngle = v.pointAngle === undefined ? 118 : Number(v.pointAngle);
      const validPoint = Number.isFinite(pointAngle) && pointAngle >= 60 && pointAngle <= 170;
      const totalDepth = v.type === 'blind-drill' && radius > 0 && drillDepth > 0 && Number.isFinite(radius) && Number.isFinite(drillDepth) && validPoint
        ? drillDepth + blindDrillPointHeight(radius, pointAngle) : NaN;
      const details = v.type === 'blind-drill' && Number.isFinite(totalDepth) && totalDepth > 0
        ? [{ label: 'Total depth', text: `${totalDepth.toFixed(3)} mm including the ${pointAngle}° point`, done: true }]
        : v.type === 'tapped' && !size ? [{ label: 'Thread', text: noSizeRow(String(v.thread)), done: false }]
        : v.type === 'tapped' && size ? [{ label: 'Thread', text: `${v.thread}×${size.pitch} right-hand, internal, cosmetic — drilled Ø${v.d}${Number(v.d) !== size.tap ? ` (the tap drill is Ø${size.tap})` : ''}`, done: Number(v.d) === size.tap }]
        : v.type === 'counterbore' ? [{ label: 'Counterbore', text: `Ø${v.cd} × ${v.ch} deep on a Ø${v.d}${v.tend === 'blind' ? ` × ${v.depth} deep` : ' through'} hole`, done: Number(v.cd) > Number(v.d) && (v.tend !== 'blind' || Number(v.depth) > Number(v.ch)) }]
        : v.type === 'countersink' ? (() => {
          const csa = v.csa === undefined ? 90 : Number(v.csa);
          const validAngle = Number.isFinite(csa) && csa > 0 && csa < 180;
          const cskDepth = validAngle ? (Number(v.csd) - Number(v.d)) / (2 * Math.tan((csa * Math.PI) / 360)) : Infinity;
          return [{ label: 'Countersink', text: `Ø${v.csd} × ${validAngle ? csa : '?'}° on a Ø${v.d}${v.tend === 'blind' ? ` × ${v.depth} deep` : ''} hole`, done: validAngle && Number(v.csd) > Number(v.d) && (v.tend !== 'blind' || Number(v.depth) > cskDepth) }];
        })() : [];
      return [{ label: 'Entry face', text: face.name.split('+')[0], done: true }, ...details];
    },
    // The centre (a puck that slides it on the face) and the diameter, at the rim along the face's first axis.
    handles: (ctx, v) => {
      const f = ctx.selection.faces[0], face = ctx.bodies[f.body].mesh.faces[f.face], h = holeAxis(face.normal); if (!h) return [];
      const [a, b] = HOLE_PLANE[h.axis].map(k => 'xyz'.indexOf(k)), at: [number, number, number] = [...face.centroid] as [number, number, number], dir: [number, number, number] = [0, 0, 0];
      at[a] = Number(v.x) + Number(v.d) / 2; at[b] = Number(v.y); dir[a] = 1;
      const centre: [number, number, number] = [...at], dir2: [number, number, number] = [0, 0, 0]; centre[a] = Number(v.x); dir2[b] = 1;
      const out: HandleSpec[] = [{ key: 'x', at: centre, dir: [...dir], pair: { key: 'y', dir: dir2 } }, { key: 'd', at, dir, scale: 2, min: 0.5, step: 0.5 }];
      // Depths: arrows down the bore from the face (deeper is further in); the counterbore's size on its rim, the other way.
      const k = 'xyz'.indexOf(h.axis), down: [number, number, number] = [0, 0, 0]; down[k] = h.side === 'max' ? -1 : 1;
      const deep = (key: string, by: number, off: number): HandleSpec => { const p: [number, number, number] = [...centre]; p[k] += down[k] * by; p[a] += off; return { key, at: p, dir: [...down], min: 0.5, step: 0.5 }; };
      if (v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind')) out.push(deep('depth', Number(v.depth), 0));
      if (v.type === 'blind-drill') out.push(deep('drillDepth', Number(v.drillDepth), 0));
      if (v.type === 'countersink') { const rim: [number, number, number] = [...centre]; rim[a] -= Number(v.csd) / 2; out.push({ key: 'csd', at: rim, dir: [-dir[0], -dir[1], -dir[2]], scale: 2, min: 1, step: 0.5 }); }
      if (v.type === 'counterbore') {
        const rim: [number, number, number] = [...centre]; rim[a] -= Number(v.cd) / 2;
        out.push({ key: 'cd', at: rim, dir: [-dir[0], -dir[1], -dir[2]], scale: 2, min: 1, step: 0.5 }, deep('ch', Number(v.ch), -(Number(v.cd) + Number(v.d)) / 4));
      }
      return out;
    },
    build: (ctx, v) => {
      const f = ctx.selection.faces[0], body = ctx.bodies[f.body], picked = body.mesh.faces[f.face], { axis, side } = holeAxis(picked.normal)!;
      // Through by default; the side, and the picked face by name (D148: depths and countersinks from its plane, wherever it
      // sits in the body — a boss's top inside a shell), are kept so a later depth edit drills in from that face. A
      // counterbore is a second, wider hole to its depth on the same centre.
      const verifyHole = (nextDoc: typeof ctx.doc, holeNodeIndex: number): typeof ctx.doc => {
        const evaluated = evaluateDoc(nextDoc, 0);
        if (evaluated.ok) {
          const hit = evaluated.bodies.find(b => refOf(b).node === holeNodeIndex);
          if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
            throw refusal('HOLE_SIZE', 'The hole removes the entire solid body: reduce the hole diameter so solid material remains.');
          }
          const sourcePieces = body.pieces ?? 1;
          if ((hit.pieces ?? 1) > sourcePieces) {
            throw refusal('HOLE_SIZE', `The hole diameter splits the solid into ${hit.pieces} disconnected pieces: reduce the diameter or use Split / Extrude Cut to create separate bodies.`);
          }
        }
        return nextDoc;
      };
      const at = { center: [Number(v.x), Number(v.y)] as [number, number], ...(axis === 'z' ? {} : { axis }), ...(side === 'min' ? { side } : {}), face: picked.name.split('+')[0] };
      if (v.type === 'blind-drill') {
        if (axis !== 'z' || side !== 'max') throw refusal('VALUE', 'Select a flat +Z top face.');
        if (v.pat !== undefined && v.pat !== 'one') throw refusal('VALUE', 'A blind drill point supports one hole.');
        const pointAngle = v.pointAngle === undefined ? 118 : Number(v.pointAngle);
        if (!Number.isFinite(pointAngle) || pointAngle < 60 || pointAngle > 170) {
          throw refusal('VALUE', 'Drill point angle must be between 60° and 170°.');
        }
        const drillDoc = withNode(ctx.doc, { kind: 'blind-drill-hole', parent: refOf(body), center: at.center, radius: Number(v.d) / 2, depth: Number(v.drillDepth), face: at.face, ...(pointAngle !== 118 ? { pointAngle } : {}) });
        return verifyHole(drillDoc, drillDoc.nodes.length - 1);
      }
      if (v.type === 'counterbore' && !(Number(v.cd) > Number(v.d))) throw refusal('HOLE_SIZE', 'The counterbore must be wider than the hole.');
      if (v.type === 'countersink' && !(Number(v.csd) > Number(v.d))) throw refusal('HOLE_SIZE', 'The countersink must be wider than the hole.');
      const csa = v.csa === undefined ? 90 : Number(v.csa);
      if (v.type === 'countersink' && !(Number.isFinite(csa) && csa > 0 && csa < 180)) throw refusal('HOLE_SIZE', 'The countersink angle must be strictly between 0° and 180°.');
      const cskDepth = v.type === 'countersink' ? (Number(v.csd) - Number(v.d)) / (2 * Math.tan((csa * Math.PI) / 360)) : 0;
      if (v.type === 'tapped' && !fastenerSizesOf(ctx.doc)[String(v.thread)]) throw coded('FASTENER_SIZE_ROW', noSizeRow(String(v.thread)));
      const tapped = v.type === 'tapped' && fastenerSizesOf(ctx.doc)[String(v.thread)], blind = v.type === 'blind' || ((v.type === 'tapped' || v.type === 'counterbore' || v.type === 'countersink') && v.tend === 'blind');
      if (v.type === 'counterbore' && blind && !(Number(v.depth) > Number(v.ch))) throw refusal('HOLE_SIZE', 'The hole depth must be greater than the counterbore depth.');
      if (v.type === 'countersink' && blind && !(Number(v.depth) > cskDepth)) throw refusal('HOLE_SIZE', `The hole depth must be greater than the ${csa}° countersink depth.`);
      // Copies on the face: a row or a bolt circle (each a hole of the kernel's, one step in the history).
      const count = Number(v.pn);
      if (v.pat !== 'one' && v.pat !== undefined && !(Number.isInteger(count) && count >= 2 && count <= 64)) throw refusal('HOLE_PATTERN', 'Count must be a whole number from 2 to 64. Choose One hole for a single hole.');
      const pattern: HolePattern | undefined = v.pat === 'row' ? { count, step: [Number(v.pa), Number(v.pb)] } : v.pat === 'circle' ? { count, about: [Number(v.qa), Number(v.qb)] } : undefined;
      const rowProblem = pattern && 'step' in pattern && holeRowSpacingProblem(pattern.step, Number(v.d));
      if (rowProblem) throw refusal('HOLE_PATTERN', rowProblem);
      const circleProblem = pattern && 'about' in pattern && holeCircleCentreProblem([Number(v.x), Number(v.y)], pattern.about);
      if (circleProblem) throw refusal('HOLE_PATTERN', circleProblem);
      const pat = pattern ? { pattern } : {};
      const doc = withNode(ctx.doc, { kind: 'hole', parent: refOf(body), radius: Number(v.d) / 2, ...at, ...(blind ? { depth: Number(v.depth) } : {}), ...(tapped ? { thread: `${v.thread}×${tapped.pitch}` } : {}), ...(v.type === 'countersink' ? { countersink: Number(v.csd), ...(csa !== 90 ? { countersinkAngle: csa } : {}) } : {}), ...pat });
      if (v.type === 'counterbore') {
        const cbDoc = withNode(doc, { kind: 'hole', parent: { node: doc.nodes.length - 1, side: 'solid' }, radius: Number(v.cd) / 2, depth: Number(v.ch), ...at, ...pat });
        return verifyHole(cbDoc, cbDoc.nodes.length - 1);
      }
      return verifyHole(doc, doc.nodes.length - 1);
    },
  },
  {
    id: 'draft', label: 'Draft', icon: 'cad-draft', hint: 'Taper the picked side faces for a pull along an axis (+Z unless you choose another): each turns about the body\'s end facing away from the pull (every side of an extrusion, pulled along +Z: its own draft)', group: 'modify', keywords: 'taper draft angle mould mold release pull',
    // (A face square to some pull axis or tilted plane normal can be drafted; +Z keeps the extrusion's own draft and legacy node.)
    available: ctx => {
      const d = draftOf(ctx, 'z', true, true);
      if (typeof d !== 'string') return ok;
      if (draftPulls.some(p => typeof draftOf(ctx, p, false, true) !== 'string')) return ok;
      const tilted = inferredTiltedPull(ctx);
      if (tilted !== undefined && typeof draftOf(ctx, tilted, false, true) !== 'string') return ok;
      return no(d);
    },
    fields: ctx => {
      const cardinal = draftPulls.some(p => typeof draftOf(ctx, p, false) !== 'string');
      return draftInputs(cardinal ? undefined : inferredTiltedPull(ctx));
    },
    defaults: ctx => {
      const cardinal = draftPulls.find(p => typeof draftOf(ctx, p, false) !== 'string');
      if (cardinal) return { sides: 'one', deg: 5, deg2: 5, pull: cardinal, neutralMode: 'auto' };
      const tilted = inferredTiltedPull(ctx);
      return { sides: 'one', deg: 5, deg2: 5, pull: tilted ? encodeDraftPullVector(tilted) : 'z', neutralMode: 'auto' };
    },
    derive: (ctx, values, changed) => draftNeutralDefault(values, changed, pull => selectedDraftEnd(ctx, pull), pull => selectedDraftMid(ctx, pull)),
    steps: (ctx, v) => {
      const pull = decodeDraftPullValue(v.pull) ?? 'z';
      const twoSided = (v.sides ?? 'one') !== 'one';
      const d = draftOf(ctx, pull, pull === 'z' && v.neutralMode !== 'fixed' && !twoSided);
      if (typeof d === 'string') return [{ label: 'Faces', text: d, done: false }];
      if (d.extrude !== null && !twoSided) return [{ label: 'Faces', text: "Every side of the extrusion", done: true }];
      return [{ label: 'Faces', text: d.faces.join(', '), done: true }, draftNeutralStep(v, axis => selectedDraftEnd(ctx, axis))];
    },
    handles: (ctx, v) => {
      const pull = decodeDraftPullValue(v.pull) ?? 'z', twoSided = (v.sides ?? 'one') !== 'one';
      const d = draftOf(ctx, pull, pull === 'z' && v.neutralMode !== 'fixed' && !twoSided);
      if (typeof d === 'string') return [];
      const pick = ctx.selection.faces[0], face = pick ? d.body.mesh.faces[pick.face] : undefined;
      if (!face) return [];
      const at: [number, number, number] = [face.centroid[0], face.centroid[1], face.centroid[2]];
      const n = face.normal ?? [1, 0, 0];
      return [{ key: 'deg', at, dir: [n[0], n[1], n[2]], scale: 0.5, step: 1, min: -45, max: 45, unit: '°' }];
    },
    build: (ctx, v) => {
      const pull = decodeDraftPullValue(v.pull) ?? 'z', neutral = draftNeutral(v), angle2 = draftAngle2(v);
      const pullValue: string = typeof pull === 'string' ? pull : encodeDraftPullVector(pull);
      return buildDraft(ctx, {
        deg: v.deg,
        ...(angle2 !== undefined ? { angle2 } : {}),
        ...(pull !== 'z' ? { pull: pullValue } : {}),
        ...(neutral !== undefined ? { neutral } : {}),
      });
    },
  },
  {
    id: 'face-fillet', label: 'Face fillet', icon: 'cad-face-fillet', hint: 'Round between two picked faces that need not touch — two flat ones, a flat one and a round one across or along its axis (a boss on a plate, a rim, a hole\'s edge, a tube on a plate), two parallel round ones, cones, spheres and tori about one axis (a tapered boss, a countersink, a ball on a stem, a dome, a bead), or round faces at an angle (a pipe tee, a tilted pin or hole, by the rolling ball): a chamfer, step or groove between them is replaced by one round tangent to both (at each corner they make)', group: 'modify', keywords: 'face fillet blend round corner between faces',
    available: ctx => { const d = faceFilletOf(ctx); return typeof d === 'string' ? no(d) : ok; },
    fields: () => FACE_FILLET_FIELDS,
    defaults: () => FACE_FILLET_DEFAULTS,
    handles: (ctx, v) => {
      const d = faceFilletOf(ctx); if (typeof d === 'string') return [];
      const [p0, p1] = ctx.selection.faces;
      const f0 = d.body.mesh.faces[p0.face], f1 = d.body.mesh.faces[p1.face];
      if (!f0 || !f1) return [];
      const mid: V3 = [
        (f0.centroid[0] + f1.centroid[0]) / 2,
        (f0.centroid[1] + f1.centroid[1]) / 2,
        (f0.centroid[2] + f1.centroid[2]) / 2,
      ];
      const nx = f0.normal[0] + f1.normal[0], ny = f0.normal[1] + f1.normal[1], nz = f0.normal[2] + f1.normal[2];
      const nLen = Math.hypot(nx, ny, nz);
      const dir: V3 = nLen > 1e-4 ? [nx / nLen, ny / nLen, nz / nLen] : [0, 0, 1];
      const r = Math.max(0.1, Number(v.r) || 2);
      return [{ key: 'r', at: [mid[0] + dir[0] * r, mid[1] + dir[1] * r, mid[2] + dir[2] * r], dir, min: 0.1, step: 0.5 }];
    },
    steps: ctx => { const d = faceFilletOf(ctx); return typeof d === 'string' ? [{ label: 'Faces', text: d, done: false }] : [{ label: 'Faces', text: `${d.faces[0]} and ${d.faces[1]}: the round tangent to both, filled at an inside corner, cut at an outside one`, done: true }]; },
    build: buildFaceFillet,
  },
  {
    id: 'face-thread', label: 'Thread', icon: 'cad-thread', hint: 'Cut a modelled ISO metric thread (right or left hand) on a picked round face: a shaft at its diameter, a hole (its tap drill) at the nominal size, 0.04 mm clear of a bolt like a modelled nut; a relief groove where a shaft\'s thread stops at a shoulder', group: 'modify', keywords: 'thread screw tap tapped helix modelled real external internal',
    available: ctx => { const t = threadFaceOf(ctx); return typeof t === 'string' ? no(t) : ok; },
    fields: ctx => {
      const t = threadFaceOf(ctx);
      return typeof t !== 'string' && t.external ? FACE_THREAD_EXTERNAL_FIELDS : FACE_THREAD_INTERNAL_FIELDS;
    },
    defaults: ctx => {
      const t = threadFaceOf(ctx); if (typeof t === 'string') return FACE_THREAD_FALLBACK_DEFAULTS;
      // The person's size row when one fits; else a 1 mm pitch, and a hole's nominal its drill plus a pitch (d − P ≈ the tap drill).
      const s = threadSizeOf(ctx, t), pitch = s?.pitch ?? 1;
      return { pitch, d: t.external ? 2 * t.radius : s?.d ?? +(2 * t.radius + pitch).toFixed(3), len: 0, end: '+', relief: pitch, hand: 'right', flankAngle: 60, startOffset: 0, toleranceClass: '', ...(t.external ? {} : { clear: THREAD_CLEARANCE }) };
    },
    handles: (ctx, v) => {
      const t = threadFaceOf(ctx); if (typeof t === 'string') return [];
      const pick = ctx.selection.faces[0];
      const ax = roundFaceAxis(t.body.mesh, pick.face);
      if (!ax) return [];
      const m = t.body.mesh, P = m.positions;
      let tMin = Infinity, tMax = -Infinity;
      for (let i = 0; i < m.faceOfVertex.length; i++) {
        if (m.faceOfVertex[i] !== pick.face) continue;
        const s = (P[3 * i] - ax.point[0]) * ax.dir[0] + (P[3 * i + 1] - ax.point[1]) * ax.dir[1] + (P[3 * i + 2] - ax.point[2]) * ax.dir[2];
        if (s < tMin) tMin = s;
        if (s > tMax) tMax = s;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return [];
      const fromPlus = v.end !== '-';
      const rawLen = Number(v.len ?? 0);
      const faceSpan = Math.max(0, tMax - tMin);
      const shownLen = Number.isFinite(rawLen) && rawLen > 0 ? Math.min(rawLen, faceSpan) : faceSpan;
      const sAt = fromPlus ? tMax - shownLen : tMin + shownLen;
      const dir: V3 = fromPlus ? [-ax.dir[0], -ax.dir[1], -ax.dir[2]] : [ax.dir[0], ax.dir[1], ax.dir[2]];
      const ref: V3 = Math.abs(ax.dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const rx = ref[1] * ax.dir[2] - ref[2] * ax.dir[1];
      const ry = ref[2] * ax.dir[0] - ref[0] * ax.dir[2];
      const rz = ref[0] * ax.dir[1] - ref[1] * ax.dir[0];
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const at: V3 = [
        ax.point[0] + ax.dir[0] * sAt + (rx / rLen) * t.radius,
        ax.point[1] + ax.dir[1] * sAt + (ry / rLen) * t.radius,
        ax.point[2] + ax.dir[2] * sAt + (rz / rLen) * t.radius,
      ];
      return [{ key: 'len', at, dir, min: 0, max: faceSpan > 0 ? r1(faceSpan) : undefined, step: 0.5 }];
    },
    steps: (ctx, v) => { const t = threadFaceOf(ctx); if (typeof t === 'string') return [{ label: 'Face', text: t, done: false }];
      const d = t.external ? 2 * t.radius : Number(v.d), s = threadSizeOf(ctx, t);
      return [{ label: 'Face', text: `${t.external ? 'a shaft' : 'a hole'} Ø${+(2 * t.radius).toFixed(3)}`, done: true },
        { label: 'Thread', text: `M${+d.toFixed(3)}×${v.pitch} ${v.hand === 'left' ? 'left' : 'right'}-hand, ${t.external ? 'external' : `internal, ${v.clear ?? THREAD_CLEARANCE} mm clear of a bolt`}, modelled: ISO 68-1 basic profile as helical B-spline faces${s && Math.abs(s.pitch - Number(v.pitch)) > 1e-9 ? ` (the size row says ×${s.pitch})` : !s ? ' (no size row: the pitch is yours)' : ''}`, done: true }]; },
    build: buildFaceThread,
  },
  {
    id: 'face-dome',
    label: 'Dome',
    icon: 'cad-dome',
    hint: 'Raise a smooth elliptical or spherical dome (or cut a concave dish) on a picked planar face with optional rim inset',
    group: 'modify',
    keywords: 'dome dish pillow cap crown convex concave spherical elliptical face',
    available: ctx => { const d = domeFaceOf(ctx); return typeof d === 'string' ? no(d) : ok; },
    fields: () => FACE_DOME_FIELDS,
    defaults: () => FACE_DOME_DEFAULTS,
    handles: (ctx, v) => {
      const d = domeFaceOf(ctx);
      if (typeof d === 'string') return [];
      const sign = v.direction === 'concave' ? -1 : 1;
      const h = Math.max(0.2, Number(v.height) || 5);
      const dir: V3 = [d.normal[0] * sign, d.normal[1] * sign, d.normal[2] * sign];
      const at: V3 = [
        d.centroid[0] + dir[0] * h,
        d.centroid[1] + dir[1] * h,
        d.centroid[2] + dir[2] * h,
      ];
      return [{
        key: 'height',
        at,
        dir,
        min: 0.2,
        step: 0.5,
        flipOnZero: { key: 'direction', normal: 'convex', flipped: 'concave', minAbs: 0.5 },
      }];
    },
    steps: (ctx, v) => {
      const d = domeFaceOf(ctx);
      if (typeof d === 'string') return [{ label: 'Face', text: d, done: false }];
      const dirLabel = v.direction === 'concave' ? 'concave dish' : 'convex dome';
      const shapeLabel = v.shape === 'spherical' ? 'spherical' : 'elliptical';
      const insetVal = Number(v.inset ?? 0);
      return [
        { label: 'Face', text: `${d.face} (planar face)`, done: true },
        { label: 'Dome', text: `${shapeLabel} ${dirLabel}, height ${v.height} mm${insetVal > 0 ? `, rim inset ${insetVal} mm` : ''}`, done: true },
      ];
    },
    build: buildFaceDome,
  },
  {
    id: 'crush-rib', label: 'Crush rib', icon: 'cad-crush-rib',
    hint: 'Add 3–12 equally spaced press-fit retention crush ribs (with entry lead-in ramps) inside a picked cylindrical bore',
    group: 'modify', keywords: 'crush rib plastic press fit bore boss pin bearing retention interference mold',
    available: ctx => { const t = crushRibFaceOf(ctx); return typeof t === 'string' ? no(t) : ok; },
    fields: () => CRUSH_RIB_FIELDS,
    defaults: () => ({ ...CRUSH_RIB_DEFAULTS }),
    handles: (ctx, v) => {
      const t = crushRibFaceOf(ctx); if (typeof t === 'string') return [];
      const pick = ctx.selection.faces[0];
      const ax = roundFaceAxis(t.body.mesh, pick.face);
      if (!ax) return [];
      const m = t.body.mesh, P = m.positions;
      let tMin = Infinity, tMax = -Infinity;
      for (let i = 0; i < m.faceOfVertex.length; i++) {
        if (m.faceOfVertex[i] !== pick.face) continue;
        const s = (P[3 * i] - ax.point[0]) * ax.dir[0] + (P[3 * i + 1] - ax.point[1]) * ax.dir[1] + (P[3 * i + 2] - ax.point[2]) * ax.dir[2];
        if (s < tMin) tMin = s;
        if (s > tMax) tMax = s;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return [];
      const fromPlus = v.end !== '-';
      const faceSpan = Math.max(0, tMax - tMin);
      const rawLen = Number(v.len ?? 0);
      const startOff = Math.max(0, Number(v.startOffset ?? 0.5));
      const shownLen = Number.isFinite(rawLen) && rawLen > 0 ? Math.min(rawLen, Math.max(0, faceSpan - startOff)) : Math.max(0, faceSpan - startOff);
      const sAt = fromPlus ? tMax - startOff - shownLen : tMin + startOff + shownLen;
      const dir: V3 = fromPlus ? [-ax.dir[0], -ax.dir[1], -ax.dir[2]] : [ax.dir[0], ax.dir[1], ax.dir[2]];
      const ref: V3 = Math.abs(ax.dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const rx = ref[1] * ax.dir[2] - ref[2] * ax.dir[1];
      const ry = ref[2] * ax.dir[0] - ref[0] * ax.dir[2];
      const rz = ref[0] * ax.dir[1] - ref[1] * ax.dir[0];
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const er: V3 = [rx / rLen, ry / rLen, rz / rLen];
      const h = Number(v.height ?? 0.5);
      const midS = (tMin + tMax) * 0.5;
      const atLen: V3 = [
        ax.point[0] + ax.dir[0] * sAt + er[0] * (t.radius - h),
        ax.point[1] + ax.dir[1] * sAt + er[1] * (t.radius - h),
        ax.point[2] + ax.dir[2] * sAt + er[2] * (t.radius - h),
      ];
      const atH: V3 = [
        ax.point[0] + ax.dir[0] * midS + er[0] * (t.radius - h),
        ax.point[1] + ax.dir[1] * midS + er[1] * (t.radius - h),
        ax.point[2] + ax.dir[2] * midS + er[2] * (t.radius - h),
      ];
      return [
        { key: 'height', at: atH, dir: [-er[0], -er[1], -er[2]], min: 0.1, max: r1(t.radius * 0.45), step: 0.1 },
        { key: 'len', at: atLen, dir, min: 0, max: faceSpan > 0 ? r1(faceSpan) : undefined, step: 0.5 },
      ];
    },
    steps: (ctx, v) => {
      const t = crushRibFaceOf(ctx);
      if (typeof t === 'string') return [{ label: 'Bore', text: t, done: false }];
      const h = Number(v.height ?? 0.5);
      const effId = Math.max(0, 2 * (t.radius - h));
      return [
        { label: 'Bore', text: `Internal bore Ø${+(2 * t.radius).toFixed(2)} mm`, done: true },
        { label: 'Crush ribs', text: `${v.count ?? 3} × ${v.profile === 'flat' ? 'flat' : 'pointed'} · effective pin Ø${+effId.toFixed(2)} mm`, done: true },
      ];
    },
    build: buildCrushRib,
  },
  {
    id: 'face-knurl', label: 'Knurl', icon: 'cad-knurl',
    hint: 'Machine a DIN 82 diamond, straight, or diagonal helical knurling pattern on a picked external cylindrical face',
    group: 'modify', keywords: 'knurl knurling diamond straight diagonal grip texture knob thumbscrew din 82',
    available: ctx => { const t = knurlFaceOf(ctx); return typeof t === 'string' ? no(t) : ok; },
    fields: () => FACE_KNURL_FIELDS,
    defaults: () => ({ ...FACE_KNURL_DEFAULTS }),
    handles: (ctx, v) => {
      const t = knurlFaceOf(ctx); if (typeof t === 'string') return [];
      const pick = ctx.selection.faces[0];
      const ax = roundFaceAxis(t.body.mesh, pick.face);
      if (!ax) return [];
      const m = t.body.mesh, P = m.positions;
      let tMin = Infinity, tMax = -Infinity;
      for (let i = 0; i < m.faceOfVertex.length; i++) {
        if (m.faceOfVertex[i] !== pick.face) continue;
        const s = (P[3 * i] - ax.point[0]) * ax.dir[0] + (P[3 * i + 1] - ax.point[1]) * ax.dir[1] + (P[3 * i + 2] - ax.point[2]) * ax.dir[2];
        if (s < tMin) tMin = s;
        if (s > tMax) tMax = s;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return [];
      const fromPlus = v.end !== '-';
      const faceSpan = Math.max(0, tMax - tMin);
      const rawLen = Number(v.len ?? 0);
      const startOff = Math.max(0, Number(v.startOffset ?? 1));
      const shownLen = Number.isFinite(rawLen) && rawLen > 0 ? Math.min(rawLen, Math.max(0, faceSpan - startOff)) : Math.max(0, faceSpan - 2 * startOff);
      const sAt = fromPlus ? tMax - startOff - shownLen : tMin + startOff + shownLen;
      const dir: V3 = fromPlus ? [-ax.dir[0], -ax.dir[1], -ax.dir[2]] : [ax.dir[0], ax.dir[1], ax.dir[2]];
      const ref: V3 = Math.abs(ax.dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const rx = ref[1] * ax.dir[2] - ref[2] * ax.dir[1];
      const ry = ref[2] * ax.dir[0] - ref[0] * ax.dir[2];
      const rz = ref[0] * ax.dir[1] - ref[1] * ax.dir[0];
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const at: V3 = [
        ax.point[0] + ax.dir[0] * sAt + (rx / rLen) * t.radius,
        ax.point[1] + ax.dir[1] * sAt + (ry / rLen) * t.radius,
        ax.point[2] + ax.dir[2] * sAt + (rz / rLen) * t.radius,
      ];
      return [{ key: 'len', at, dir, min: 0, max: faceSpan > 0 ? r1(faceSpan) : undefined, step: 0.5 }];
    },
    steps: (ctx, v) => {
      const t = knurlFaceOf(ctx);
      if (typeof t === 'string') return [{ label: 'Face', text: t, done: false }];
      return [
        { label: 'Face', text: `External cylinder Ø${+(2 * t.radius).toFixed(2)} mm`, done: true },
        { label: 'Knurl', text: `${String(v.pattern ?? 'diamond')} · ${v.count ?? 24} teeth · ${v.depth ?? 0.6} mm (${v.mode === 'cut' ? 'cut' : 'raised'})`, done: true },
      ];
    },
    build: buildFaceKnurl,
  },
  {
    id: 'full-round', label: 'Full round', icon: 'cad-full-round', hint: 'Round the picked flat top of a rib or wall side to side: one half cylinder, its radius half the width', group: 'modify', keywords: 'face fillet round top rib',
    available: ctx => { const d = fullRoundOf(ctx); return typeof d === 'string' ? no(d) : ok; },
    fields: () => FULL_ROUND_FIELDS,
    defaults: () => FULL_ROUND_DEFAULTS,
    steps: ctx => { const d = fullRoundOf(ctx); return typeof d === 'string' ? [{ label: 'Faces', text: d, done: false }] : [{ label: 'Faces', text: `${d.faces.length} top face${d.faces.length === 1 ? '' : 's'}, each rounded across its width`, done: true }]; },
    build: buildFullRound,
  },
  {
    id: 'chamfer', label: 'Chamfer', icon: 'cad-chamfer', hint: 'Bevel the picked edges — equal 45°, two distances, or distance & angle (a picked face: all its edges)', shortcut: 'C', group: 'modify', keywords: 'bevel edge chamfer asymmetric distance angle',
    available: ctx => {
      const sel = edgesOfOneBody(ctx);
      if (!sel) return NO_CHAMFER_EDGES;
      if (sel.body.topology?.kind === 'sheet') return NO_CHAMFER_SHEET;
      const why = ellipseSideRefusal(ctx, sel.edges); return why ? no(why) : ok;
    },
    fields: (_ctx, values) => (values?.profile === 'two-distance' ? CHAMFER_TWO_DIST_FIELDS : CHAMFER_EQUAL_FIELDS),
    defaults: ctx => {
      const sel = edgesOfOneBody(ctx);
      if (!sel) return CHAMFER_DEFAULTS;
      const t = thinWallThicknessOf(ctx.doc, refOf(sel.body));
      const d = sel.fromBody
        ? clampBodyWideEdgeSize(Number(CHAMFER_DEFAULTS.distance), sel.edges, t)
        : clampThinWallEdgeSize(Number(CHAMFER_DEFAULTS.distance), t);
      if (d === Number(CHAMFER_DEFAULTS.distance)) return CHAMFER_DEFAULTS;
      const rawD2 = t !== null ? Math.round(t * 0.45 * 10) / 10 : d;
      const d2 = t !== null
        ? Math.min(Number(CHAMFER_DEFAULTS.distance2), rawD2 >= d && 2 * rawD2 < t ? rawD2 : d)
        : Math.min(Number(CHAMFER_DEFAULTS.distance2), d);
      return { ...CHAMFER_DEFAULTS, distance: d, distance2: d2 };
    },
    steps: edgeSteps,
    handles: (ctx, v) => edgeHandle(ctx, 'distance', Number(v.distance), 'chamfer'),
    build: (ctx, v) => {
      const { body, edges } = edgesOfOneBody(ctx)!, why = ellipseSideRefusal(ctx, edges);
      if (body.topology?.kind === 'sheet') throw refusal('VALUE', 'Select edges on a solid body: open surfaces cannot be chamfered (use Thicken first).');
      if (why) throw refusal('VALUE', why);
      const profile = v.profile === 'two-distance' || v.profile === 'distance-angle' ? v.profile : 'equal';
      const distance = Number(v.distance);
      if (!(Number.isFinite(distance) && distance > 0)) throw refusal('VALUE', 'Chamfer distance must be greater than 0 mm.');
      const overflow = v.overflow === 'auto' ? ({ overflow: 'auto' as const }) : {};
      if (profile === 'two-distance') {
        const distance2 = Number(v.distance2);
        if (!(Number.isFinite(distance2) && distance2 > 0)) throw refusal('VALUE', 'Chamfer distance 2 must be greater than 0 mm.');
        return withNode(ctx.doc, { kind: 'chamfer', parent: refOf(body), edges: edges.flatMap(e => e.names), distance, distance2, ...(v.flip === 'yes' ? { flip: true } : {}), ...overflow });
      }
      if (profile === 'distance-angle') {
        const angle = Number(v.angle);
        if (!(Number.isFinite(angle) && angle > 0 && angle < 90)) throw refusal('VALUE', 'Chamfer angle must be strictly between 0° and 90°.');
        return withNode(ctx.doc, { kind: 'chamfer', parent: refOf(body), edges: edges.flatMap(e => e.names), distance, angle, ...(v.flip === 'yes' ? { flip: true } : {}), ...overflow });
      }
      return withNode(ctx.doc, { kind: 'chamfer', parent: refOf(body), edges: edges.flatMap(e => e.names), distance, ...overflow });
    },
  },
  {
    id: 'fillet', label: 'Fillet', icon: 'cad-fillet', hint: 'Round the picked edges (a picked face: all its edges)', shortcut: 'Shift F', group: 'modify', keywords: 'round edge blend',
    available: ctx => {
      const sel = edgesOfOneBody(ctx);
      if (!sel) return NO_FILLET_EDGES;
      if (sel.body.topology?.kind === 'sheet') return NO_FILLET_SHEET;
      const why = ellipseSideRefusal(ctx, sel.edges); return why ? no(why) : ok;
    },
    fields: (ctx, values) => {
      const picked = ctx.selection.edges[0];
      const edge = picked && ctx.bodies[picked.body]?.mesh.edges[picked.edge];
      const supportsStation = ctx.selection.edges.length === 1 && (edge?.nativeLine || edge?.nativeFinishLine);
      const hasInterior = (v: Values) => v.stationMode === 'interior' || v.stationMode === 'two-interior';
      if (!supportsStation && !(values && hasInterior(values))) return FILLET_SIMPLE_FIELDS;
      const two = values?.stationMode === 'two-interior';
      return [
        FILLET_SIMPLE_FIELDS[0],
        FILLET_SIMPLE_FIELDS[1],
        { key: 'stationMode', label: 'Radius controls', kind: 'choice' as const,
          options: FILLET_STATION_MODE_OPTIONS,
          when: (v: Values) => !!supportsStation || hasInterior(v) },
        { key: 'stationAt', label: two ? 'Interior 1 position (%)' : 'Interior position (%)', kind: 'number' as const, min: 0, max: 100,
          when: hasInterior },
        { key: 'stationRadius', label: two ? 'Interior 1 radius' : 'Interior radius', kind: 'mm' as const, min: 0.1,
          when: hasInterior },
        { key: 'station2At', label: 'Interior 2 position (%)', kind: 'number' as const, min: 0, max: 100,
          when: (v: Values) => v.stationMode === 'two-interior' },
        { key: 'station2Radius', label: 'Interior 2 radius', kind: 'mm' as const, min: 0.1,
          when: (v: Values) => v.stationMode === 'two-interior' },
        ...FILLET_TAIL_FIELDS,
      ];
    },
    defaults: ctx => {
      const sel = edgesOfOneBody(ctx);
      if (!sel) return FILLET_DEFAULTS;
      const t = thinWallThicknessOf(ctx.doc, refOf(sel.body));
      const r = sel.fromBody
        ? clampBodyWideEdgeSize(Number(FILLET_DEFAULTS.radius), sel.edges, t)
        : clampThinWallEdgeSize(Number(FILLET_DEFAULTS.radius), t);
      if (r === Number(FILLET_DEFAULTS.radius)) return FILLET_DEFAULTS;
      return { ...FILLET_DEFAULTS, radius: r, stationRadius: r, station2Radius: r };
    },
    steps: edgeSteps,
    handles: (ctx, v) => edgeHandle(ctx, 'radius', Number(v.radius), 'fillet',
      Number(v.endRadius ?? 0) === 0 && (!v.stationMode || v.stationMode === 'ends') && (!v.shape || v.shape === 'circular')),
    build: (ctx, v) => {
      const { body, edges } = edgesOfOneBody(ctx)!, why = ellipseSideRefusal(ctx, edges);
      if (body.topology?.kind === 'sheet') throw refusal('VALUE', 'Select edges on a solid body: open surfaces cannot be filleted (use Thicken first).');
      if (why) throw refusal('VALUE', why);
      const r = Number(v.radius), endRadius = Number(v.endRadius ?? 0), r1 = endRadius || 0, names = edges.flatMap(e => e.names);
      if (!Number.isFinite(endRadius) || endRadius < 0)
        throw refusal('VALUE', 'Set an end radius of 0 or greater. Use 0 for the same radius.');
      const section = sectionOf(v), shaped = section ? { section } : {};
      const keepTopEdge = (v as Record<string, unknown>).keepTopEdge === true || v.keepTopEdge === 'yes';
      const rollOver = (v as Record<string, unknown>).rollOver === true || v.rollOver === 'yes';
      const overflow = v.overflow === 'auto' ? 'auto' as const : undefined;
      const cliff = { ...(keepTopEdge ? { keepTopEdge: true } : {}), ...(rollOver ? { rollOver: true } : {}), ...(overflow ? { overflow } : {}) };
      if (v.stationMode === 'interior' || v.stationMode === 'two-interior') {
        const [edge] = edges;
        if (ctx.selection.edges.length !== 1 || edges.length !== 1 || names.length !== 1 || !(edge.nativeLine || edge.nativeFinishLine))
          throw refusal('FILLET_CHAIN', 'An interior radius needs one original straight edge.');
        const controls = [{ fraction: Number(v.stationAt) / 100, radius: Number(v.stationRadius) }];
        if (v.stationMode === 'two-interior')
          controls.push({ fraction: Number(v.station2At) / 100, radius: Number(v.station2Radius) });
        if (controls.some(({ fraction }) => !(fraction > 1e-9 && fraction < 1 - 1e-9)))
          throw refusal('VALUE', 'Set each interior position above 0% and below 100%.');
        if (controls.length === 2 && controls[1].fraction - controls[0].fraction <= 1e-9)
          throw refusal('VALUE', 'Set interior position 2 after interior position 1.');
        if (controls.some(({ radius }) => !(Number.isFinite(radius) && radius > 0)) || !Number.isFinite(endRadius) || endRadius < 0)
          throw refusal('VALUE', 'Set positive interior radii and a nonnegative end radius.');
        const a: V3 = [...edge.a], b: V3 = [...edge.b];
        const stations = controls.map(control => ({ ...control, at: a.map((x, i) => x + (b[i] - x) * control.fraction) as V3 }));
        return withNode(ctx.doc, { kind: 'fillet', parent: refOf(body), edges: names, radius: r, radii: [
          { at: a, radius: r, atEnd: true }, ...stations, { at: b, radius: r1 || r, atEnd: true },
        ], ...shaped, ...cliff });
      }
      // (An end radius: the radius varies along the picked chain from its start to its end, R10.5, D100.)
      if (r1 > 0) {
        const ends = chainEnds(edges);
        if (!ends) throw refusal('FILLET_CHAIN', 'A varying radius needs the picked edges to form one open chain: its two ends take the two radii.');
        return withNode(ctx.doc, { kind: 'fillet', parent: refOf(body), edges: names, radius: r, radii: [{ at: ends[0], radius: r, atEnd: true }, { at: ends[1], radius: r1, atEnd: true }], ...shaped, ...cliff });
      }
      return withNode(ctx.doc, { kind: 'fillet', parent: refOf(body), edges: names, radius: r, ...shaped, ...cliff });
    },
  },
  // (R9, D85: a mesh body simplified; its faces keep their regions and names, its report in the body's notes.)
  {
    id: 'decimate', label: 'Simplify mesh', icon: 'cad-decimate', hint: 'Fewer triangles on a mesh body (an STL, a scan): target a keep percentage or exact triangle count while keeping region boundaries and open edges', group: 'modify', keywords: 'decimate reduce simplify triangles polygons lod mesh scan stl qem',
    available: ctx => { const b = selectedBodies(ctx.selection); return b.length === 1 && ctx.bodies[b[0]]?.family === 'faceted' ? ok : NO_MESH_BODY; },
    fields: () => DECIMATE_FIELDS,
    defaults: ctx => {
      const b = selectedBodies(ctx.selection);
      const tris = b.length === 1 && ctx.bodies[b[0]] ? Math.floor(ctx.bodies[b[0]].mesh.indices.length / 3) : 400;
      return { target: 'ratio', keep: 25, triangles: Math.max(4, Math.round(tris * 0.25)), maxError: 0, crease: 0 };
    },
    build: (ctx, v) => {
      const body = ctx.bodies[selectedBodies(ctx.selection)[0]], maxError = Number(v.maxError), crease = Number(v.crease);
      if (v.target === 'triangles') {
        const triangles = Math.round(Number(v.triangles));
        if (!(Number.isFinite(triangles) && triangles >= 4)) throw refusal('DECIMATE_KEEP', 'Target triangle count must be at least 4.');
        return withNode(ctx.doc, { kind: 'decimate', parent: refOf(body), triangles, ...(maxError > 0 ? { maxError } : {}), ...(crease > 0 ? { featureAngle: crease } : {}) });
      }
      const keep = Math.round(Number(v.keep));
      if (!(keep >= 1 && keep <= 99)) throw refusal('DECIMATE_KEEP', 'Keep between 1 and 99% of the triangles.');
      return withNode(ctx.doc, { kind: 'decimate', parent: refOf(body), ratio: keep / 100, ...(maxError > 0 ? { maxError } : {}), ...(crease > 0 ? { featureAngle: crease } : {}) });
    },
  },
  {
    id: 'convert-mesh-to-cad', label: 'Convert to B-Rep', icon: 'cad-solid', hint: 'Recognize planar, cylindrical, conical, and spherical faces from a mesh body into a watertight editable B-rep solid exportable to STEP', group: 'modify', keywords: 'convert mesh to cad brep stl reverse engineer analytic cylinder plane step',
    available: ctx => { const b = selectedBodies(ctx.selection); return b.length === 1 && ctx.bodies[b[0]]?.family === 'faceted' ? ok : NO_MESH_BODY; },
    fields: () => CONVERT_MESH_TO_CAD_FIELDS,
    defaults: () => CONVERT_MESH_TO_CAD_DEFAULTS,
    build: (ctx, v) => {
      const body = ctx.bodies[selectedBodies(ctx.selection)[0]];
      const planarAngle = Number(v.planarAngle);
      const smoothAngle = Number(v.smoothAngle);
      return withNode(ctx.doc, {
        kind: 'convert-mesh-to-cad',
        parent: refOf(body),
        ...(Number.isFinite(planarAngle) && planarAngle > 0 ? { planarAngle } : {}),
        ...(Number.isFinite(smoothAngle) && smoothAngle > 0 ? { smoothAngle } : {}),
        keepUnrecognizedFacets: v.keepUnrecognizedFacets !== 'planar',
      });
    },
  },
  {
    id: 'fit-mesh-section', label: 'Fit section curves', icon: 'cad-sketch', hint: 'Slice a mesh body with a plane and fit closed 2D lines, circular arcs, and circles ready for Extrude or Revolve', group: 'create', keywords: 'fit curves mesh section slice stl sketch profile extrude revolve',
    available: ctx => { const b = selectedBodies(ctx.selection); const body = ctx.bodies[b[0]]; return b.length === 1 && Boolean(body) && body.family !== 'point-cloud' ? ok : NO_SLICE_BODY; },
    fields: () => FIT_MESH_SECTION_FIELDS,
    defaults: ctx => {
      const b = ctx.bodies[selectedBodies(ctx.selection)[0]];
      const cz = b ? Math.round(((b.mesh.bounds.min[2] + b.mesh.bounds.max[2]) * 0.5) * 100) / 100 : 0;
      return { plane: 'xy', offset: cz };
    },
    build: (ctx, v) => {
      const body = ctx.bodies[selectedBodies(ctx.selection)[0]];
      const pl = v.plane === 'xz' || v.plane === 'yz' ? v.plane : 'xy';
      return withNode(ctx.doc, {
        kind: 'fit-mesh-section',
        target: refOf(body),
        plane: pl,
        offset: Number(v.offset) || 0,
      });
    },
  },
  shellCommand,
  // Sketch a profile beside the axis; finishing it offers the revolve (about the sketch's Y axis by default).
  // Sketch the bottom section; finishing it lofts it to a top section above.
  // Sketch a section; finishing it sweeps it along a run, a bend and a run.
  moveCommand,
  rotateCommand,
  {
    id: 'scale', label: 'Scale', icon: 'cad-scale', hint: 'Grow or shrink a body uniformly or per axis (X / Y / Z) about a pivot', group: 'modify', keywords: 'resize enlarge shrink factor nonuniform stretch',
    available: ctx => oneModelBody(ctx) ? ok : NO_SCALE_BODY,
    fields: () => SCALE_FIELDS,
    defaults: ctx => { const c = centreOf(oneBody(ctx)); return { mode: 'uniform', factor: 1, sx: 1, sy: 1, sz: 1, px: c[0], py: c[1], pz: c[2] }; },
    handles: (ctx, v) => {
      if (v.mode !== 'non-uniform') return [];
      const b = oneBody(ctx); if (!b) return [];
      const { min, max } = b.mesh.bounds;
      const p: [number, number, number] = [Number(v.px), Number(v.py), Number(v.pz)];
      const factors = [Number(v.sx), Number(v.sy), Number(v.sz)];
      const keys = ['sx', 'sy', 'sz'] as const;
      const dirs: [number, number, number][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      const out: HandleSpec[] = [];
      for (let k = 0; k < 3; k++) {
        const half = Math.max(1, (max[k] - min[k]) / 2);
        const at: [number, number, number] = [...p];
        at[k] = p[k] + half * (Number.isFinite(factors[k]) && factors[k] > 0 ? factors[k] : 1);
        out.push({ key: keys[k], at, dir: dirs[k], scale: 1 / half, min: 0.05, max: 1000, step: 0.05, unit: '×' });
      }
      return out;
    },
    build: (ctx, v) => {
      const pivot: [number, number, number] = [Number(v.px), Number(v.py), Number(v.pz)];
      if (v.mode === 'non-uniform') {
        const sx = Number(v.sx), sy = Number(v.sy), sz = Number(v.sz);
        for (const [label, val] of [['Scale X', sx], ['Scale Y', sy], ['Scale Z', sz]] as const) {
          if (!Number.isFinite(val) || val <= 0 || val > 1000) {
            throw refusal('VALUE', `${label} must be a positive number at most 1000.`);
          }
        }
        return withNode(ctx.doc, { kind: 'scale', parent: refOf(oneBody(ctx)!), factor: 1, scaleX: sx, scaleY: sy, scaleZ: sz, pivot });
      }
      return withNode(ctx.doc, { kind: 'scale', parent: refOf(oneBody(ctx)!), factor: Number(v.factor), pivot });
    },
  },
  alignCommand,
  distributeCommand,
  centerBetweenFacesCommand,
  snapMoveCommand,
  placeOnFaceCommand,
  {
    id: 'mirror', label: 'Mirror', icon: 'cad-mirror', hint: 'A mirrored copy across a plane: click a flat face for its plane, or drag the arrow', shortcut: 'M', group: 'pattern', keywords: 'symmetry reflect',
    available: ctx => oneModelBody(ctx) ? ok : NO_MIRROR_BODY,
    fields: ctx => (oneBody(ctx)?.sheet ? MIRROR_SHEET_FIELDS : MIRROR_SOLID_FIELDS),
    // Across its own +X face by default: the copy lands beside it, touching.
    defaults: ctx => {
      const b = oneBody(ctx);
      return { plane: 'yz', at: b ? r1(b.mesh.bounds.max[0]) : 0, result: 'combined' };
    },
    derive: (ctx, v, changed) => {
      if (changed.includes('plane') || changed.includes('at')) v = { ...v, planeFace: '' };
      const b = oneBody(ctx);
      if (!b || !changed.includes('plane')) return v;
      return { ...v, at: r1(b.mesh.bounds.max[MIRROR_AXIS[String(v.plane)]]) };
    },
    steps: (ctx, v) => [...(v.pickPlane === 'yes'
      ? [{ label: 'Pick plane', text: 'Click an original planar face normal to X, Y or Z. Cancel plane pick restores the previous preview.', done: false },
        ...(v.planeFace ? [{ label: 'Previous face', text: String(v.planeFace), done: false }] : [])]
      : v.planeFace ? [{ label: 'Plane face', text: String(v.planeFace), done: true },
        { label: 'Fixed plane', text: 'Uses this face’s current plane position. Later face changes do not move the mirror plane.', done: true }] : []),
      ...(oneBody(ctx)?.sheet ? [{ label: 'Flat pattern', text: v.result === 'reflected'
        ? `${mirrorReplacementPlane} Flat-pattern availability depends on the evaluated result.`
        : 'Original and reflection creates a solid result without a sheet-metal flat pattern.', done: false }] : []),
    ],
    onPick: (ctx, v, hit) => {
      const face = hit.face && ctx.bodies[hit.face.body]?.mesh.faces[hit.face.face];
      if (!face?.nativePlaneName || !face.nativeAxisPlane) return { error: 'Pick an original planar face normal to X, Y or Z.' };
      const { axis, at } = face.nativeAxisPlane;
      const values: Values = { ...v, plane: { x: 'yz', y: 'xz', z: 'xy' }[axis], at, planeFace: face.nativePlaneName };
      return values;
    },
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const k = MIRROR_AXIS[String(v.plane)], at = centreOf(b), dir: [number, number, number] = [0, 0, 0]; dir[k] = 1; at[k] = Number(v.at);
      return [{ key: 'at', at, dir, step: 0.5 }];
    },
    // The kernel mirrors across planes through the origin: a plane elsewhere is reached by a move there and back.
    build: (ctx, v) => {
      const selected = oneBody(ctx)!;
      const body = refOf(selected);
      if (v.result === 'separate') {
        if (selected.sheet) throw refusal('SHEET_PICK', 'Select a non-sheet body for Separate bodies.');
        const { plane, at } = mirrorRecipeValues(v);
        const axis = { yz: 0, xz: 1, xy: 2 }[plane];
        const shift = (d: number): [number, number, number] => { const o: [number, number, number] = [0, 0, 0]; o[axis] = d; return o; };
        if (at === 0) {
          return duplicateBody(ctx.doc, body, copy => ({ kind: 'mirror', parent: copy, plane, keep: false })).doc;
        }
        const dup = duplicateBody(ctx.doc, body, shift(-at));
        const mirrored = withNode(dup.doc, { kind: 'mirror', parent: { node: dup.top, side: 'solid' }, plane, keep: false });
        return withNode(mirrored, { kind: 'translate', parent: { node: mirrored.nodes.length - 1, side: 'solid' }, offset: shift(at) });
      }
      if (v.result === 'reflected') {
        const { plane, at } = mirrorRecipeValues(v);
        if (selected.sheet) {
          if (at !== 0) throw refusal('SHEET_VALUE', mirrorReplacementPlane);
          return withNode(ctx.doc, { kind: 'mirror', parent: body, plane, keep: false });
        }
        return appendMirrorRecipe(ctx.doc, body, v, false, false);
      }
      return appendMirrorRecipe(ctx.doc, body, v, !selected.sheet);
    },
  },
  {
    id: 'duplicate', label: 'Duplicate', icon: 'cad-duplicate', hint: 'A copy of a body as a body of its own (⌘D): slide it with the puck or the arrow', group: 'pattern', keywords: 'copy clone paste duplicate',
    available: ctx => oneModelBody(ctx) ? ok : NO_COPY_BODY,
    fields: () => DUPLICATE_FIELDS,
    defaults: ctx => { const b = oneBody(ctx); return { dx: b ? r1(b.mesh.bounds.max[0] - b.mesh.bounds.min[0] + 10) : 20, dy: 0, dz: 0 }; },
    // Where the copy stands: a puck under it, an arrow up.
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const c = centreOf(b), [dx, dy, dz] = ['dx', 'dy', 'dz'].map(k => Number(v[k])), base: [number, number, number] = [c[0] + dx, c[1] + dy, b.mesh.bounds.min[2] + dz];
      return [{ key: 'dx', at: base, dir: [1, 0, 0], pair: { key: 'dy', dir: [0, 1, 0] } }, { key: 'dz', at: [base[0], base[1], b.mesh.bounds.max[2] + dz], dir: [0, 0, 1] }];
    },
    build: (ctx, v) => duplicateBody(ctx.doc, refOf(oneBody(ctx)!), [Number(v.dx), Number(v.dy), Number(v.dz)]).doc,
  },
  {
    id: 'linear-feature-pattern', label: 'Linear cut pattern', icon: 'cad-pattern-linear', hint: 'Repeat the cut along an axis', group: 'pattern', keywords: 'feature cut repeat subtract',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Linear cut pattern'); return why ? no(why.message) : ok; },
    fields: ctx => {
      const body = oneBody(ctx), earlier = body && rectangularCutSource(ctx, refOf(body));
      const options = [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }];
      if (!earlier) options.push({ value: 'z', label: 'Z' });
      return [{ key: 'axis', label: 'Direction', kind: 'choice', options },
        { key: 'spacing', label: 'Spacing', kind: 'mm', min: earlier ? -10000 : 0, max: 10000 },
        { key: 'count', label: 'Count', kind: 'count', min: 2, max: 64 }];
    },
    defaults: () => LINEAR_FEATURE_PATTERN_DEFAULTS,
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const dir: V3 = v.axis === 'y' ? [0, 1, 0] : v.axis === 'z' ? [0, 0, 1] : [1, 0, 0];
      const sp = Number(v.spacing ?? 20);
      const c = centreOf(b);
      const earlier = rectangularCutSource(ctx, refOf(b));
      return [{
        key: 'spacing',
        at: [c[0] + dir[0] * sp, c[1] + dir[1] * sp, b.mesh.bounds.max[2] + dir[2] * sp],
        dir,
        min: earlier ? -10000 : 1,
        max: 10000,
        step: 1,
      }];
    },
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Linear cut pattern'); if (why) throw why;
      const parent = refOf(oneBody(ctx)!), source = rectangularCutSource(ctx, parent);
      const axis = v.axis, spacing = Number(v.spacing), count = Number(v.count);
      if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw refusal('VALUE', 'Direction must be X, Y or Z.');
      if (source && axis === 'z') throw refusal('VALUE', 'An earlier Linear cut pattern source needs direction X or Y.');
      if (!Number.isFinite(spacing) || spacing === 0 || Math.abs(spacing) > 10000 || !source && spacing < 0)
        throw refusal('VALUE', source ? 'Spacing must be nonzero with magnitude at most 10000 mm.' : 'Spacing must be positive and at most 10000 mm.');
      if (!Number.isInteger(count) || count < 2 || count > 64) throw refusal('VALUE', 'Count must be a whole number from 2 to 64, including the original cut.');
      return withNode(ctx.doc, { kind: 'linear-feature-pattern', parent, ...(source ? { source: { ...source } } : {}), axis, spacing, count });
    },
  },
  {
    id: 'fill-feature-pattern', label: 'Fill cut pattern', icon: 'cad-pattern-linear', hint: 'Capture a straight world XY mask with at most 16 total vertices. Later sketch edits do not change it. The original cut stays; added reference points inside or on holes are skipped. Cuts may cross boundaries.', group: 'pattern', keywords: 'fill region feature cut repeat subtract',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Fill cut pattern'); return why ? no(why.message) : ok; },
    fields: ctx => [...(ctx.fillPatternRegion ? [] : [{ key: 'region', label: 'Region snapshot', kind: 'choice' as const, options: eligibleFillPatternRegions(ctx.doc), empty: 'Add a closed straight world XY sketch with at most 16 outer and hole vertices in total.' }]),
      { key: 'anchorX', label: 'Reference X', kind: 'number', min: -10000, max: 10000 }, { key: 'anchorY', label: 'Reference Y', kind: 'number', min: -10000, max: 10000 },
      { key: 'spacing', label: 'X spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count', label: 'Columns', kind: 'count', min: 1, max: 64 },
      { key: 'spacing2', label: 'Y spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count2', label: 'Rows', kind: 'count', min: 1, max: 64 }],
    defaults: ctx => ({ region: eligibleFillPatternRegions(ctx.doc)[0]?.value ?? '', anchorX: ctx.fillPatternAnchor?.[0] ?? 0, anchorY: ctx.fillPatternAnchor?.[1] ?? 0, spacing: 12, count: 4, spacing2: 10, count2: 3 }),
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const ax = Number(v.anchorX ?? 0), ay = Number(v.anchorY ?? 0);
      const s1 = Number(v.spacing ?? 12), s2 = Number(v.spacing2 ?? 10);
      const zTop = b.mesh.bounds.max[2];
      return [
        { key: 'anchorX', at: [ax, ay, zTop], dir: [1, 0, 0], pair: { key: 'anchorY', dir: [0, 1, 0] }, step: 1 },
        { key: 'spacing', at: [ax + s1, ay, zTop], dir: [1, 0, 0], min: 1, max: 10000, step: 1 },
        { key: 'spacing2', at: [ax, ay + s2, zTop], dir: [0, 1, 0], min: 1, max: 10000, step: 1 },
      ];
    },
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Fill cut pattern'); if (why) throw why;
      if (!ctx.fillPatternRegion && (typeof v.region !== 'string' || !/^(0|[1-9][0-9]*)$/.test(v.region))) throw refusal('VALUE', 'Select a region snapshot.');
      const parent = refOf(oneBody(ctx)!), source = rectangularCutSource(ctx, parent);
      const node = { kind: 'fill-feature-pattern' as const, parent, ...(source ? { source } : {}),
        region: ctx.fillPatternRegion ?? fillRegionSnapshot(ctx.doc, Number(v.region)), anchor: ctx.fillPatternAnchor ?? [Number(v.anchorX), Number(v.anchorY)] as const,
        spacing: Number(v.spacing), count: Number(v.count), spacing2: Number(v.spacing2), count2: Number(v.count2) };
      const problem = fillFeaturePatternProblem(node, ctx.doc.nodes, ctx.doc.parameters);
      if (problem) throw coded(problem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', problem);
      return withNode(ctx.doc, structuredClone(node));
    },
  },
  {
    id: 'curve-feature-pattern', label: 'Path cut pattern', icon: 'cad-pattern-linear', hint: 'Repeat a cut on an open polyline or one planar quadratic span with fixed orientation', group: 'pattern', keywords: 'curve path feature cut repeat subtract',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Path cut pattern'); return why ? no(why.message) : ok; },
    fields: ctx => [...(ctx.curvePatternPath ? [] : [{ key: 'path', label: 'Path', kind: 'choice' as const, options: eligibleCurvePatternPaths(ctx.doc), empty: 'Add an open polyline, straight quadratic path, or one planar quadratic span.' }]),
      { key: 'spacing', label: 'Spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count', label: 'Count', kind: 'count', min: 1, max: 64 }],
    defaults: ctx => ({ path: eligibleCurvePatternPaths(ctx.doc)[0]?.value ?? '', spacing: 8, count: 3 }),
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Path cut pattern'); if (why) throw why;
      if (!ctx.curvePatternPath && (typeof v.path !== 'string' || !v.path.trim())) {
        throw refusal('VALUE', 'Path cut pattern: draw or select an open polyline or planar quadratic curve first.');
      }
      const parent = refOf(oneBody(ctx)!), source = rectangularCutSource(ctx, parent);
      const node = { kind: 'curve-feature-pattern' as const, parent, ...(source ? { source } : {}),
        path: ctx.curvePatternPath ?? { objectId: String(v.path) }, spacing: Number(v.spacing), count: Number(v.count) };
      const problem = curveFeaturePatternProblem(node, ctx.doc.nodes, ctx.doc.parameters, ctx.doc);
      if (problem) throw coded(problem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', problem);
      return withNode(ctx.doc, structuredClone(node));
    },
  },
  {
    id: 'rectangular-feature-pattern', label: 'Rectangular cut pattern', icon: 'cad-pattern-linear', hint: 'Repeat the cut along two global axes', group: 'pattern', keywords: 'feature cut repeat subtract',
    available: ctx => { const why = priorRectangularCutProblem(ctx, 'Rectangular cut pattern'); return why ? no(why.message) : ok; },
    fields: ctx => {
      const body = oneBody(ctx), earlier = body && rectangularCutSource(ctx, refOf(body));
      const options = [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }];
      if (!earlier) options.push({ value: 'z', label: 'Z' });
      return [
        { key: 'axis', label: 'First direction', kind: 'choice', options },
        { key: 'spacing', label: 'First spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count', label: 'First count', kind: 'count', min: 1, max: 64 },
        { key: 'axis2', label: 'Second direction', kind: 'choice', options },
        { key: 'spacing2', label: 'Second spacing', kind: 'mm', min: 0, max: 10000 }, { key: 'count2', label: 'Second count', kind: 'count', min: 1, max: 64 },
      ];
    },
    defaults: () => RECT_FEATURE_PATTERN_DEFAULTS,
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const axisDir = (a: unknown): V3 => a === 'y' ? [0, 1, 0] : a === 'z' ? [0, 0, 1] : [1, 0, 0];
      const d1 = axisDir(v.axis), d2 = axisDir(v.axis2);
      const s1 = Number(v.spacing ?? 16), s2 = Number(v.spacing2 ?? 16);
      const c = centreOf(b), zTop = b.mesh.bounds.max[2];
      return [
        { key: 'spacing', at: [c[0] + d1[0] * s1, c[1] + d1[1] * s1, zTop + d1[2] * s1], dir: d1, min: 1, max: 10000, step: 1 },
        { key: 'spacing2', at: [c[0] + d2[0] * s2, c[1] + d2[1] * s2, zTop + d2[2] * s2], dir: d2, min: 1, max: 10000, step: 1 },
      ];
    },
    build: (ctx, v) => {
      const why = priorRectangularCutProblem(ctx, 'Rectangular cut pattern'); if (why) throw why;
      const axis = v.axis, spacing = Number(v.spacing), count = Number(v.count);
      const axis2 = v.axis2, spacing2 = Number(v.spacing2), count2 = Number(v.count2);
      if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw refusal('VALUE', 'Direction must be X, Y or Z.');
      if (!Number.isFinite(spacing) || spacing <= 0 || spacing > 10000) throw refusal('VALUE', 'Spacing must be positive and at most 10000 mm.');
      if (!Number.isInteger(count) || count < 1 || count > 64) throw refusal('VALUE', 'Count must be a whole number from 1 to 64, including the original cut.');
      if (axis2 !== 'x' && axis2 !== 'y' && axis2 !== 'z' || axis === axis2) throw refusal('VALUE', 'Select two different global directions X, Y or Z.');
      if (!Number.isFinite(spacing2) || spacing2 <= 0 || spacing2 > 10000) throw refusal('VALUE', 'Second spacing must be positive and at most 10000 mm.');
      if (!Number.isInteger(count2) || count2 < 1 || count2 > 64 || !Number.isSafeInteger(count * count2) || count * count2 > 64) throw refusal('VALUE', 'Each count must be from 1 to 64, and their product must be at most 64, including the original cut.');
      const parent = refOf(oneBody(ctx)!), source = rectangularCutSource(ctx, parent);
      if (source && (axis === 'z' || axis2 === 'z')) throw refusal('VALUE', 'An earlier Rectangular cut pattern source needs both X and Y directions.');
      return withNode(ctx.doc, { kind: 'rectangular-feature-pattern', parent, ...(source ? { source: { ...source } } : {}), axis, spacing, count, axis2, spacing2, count2 });
    },
  },
  ...bodyPatternCommands,
  {
    id: 'split', label: 'Split', icon: 'cad-split', hint: 'Cut a body in two along a plane: across X, Y or Z, or any plane (a mitre: normal 1, 1, 0)', group: 'modify', keywords: 'cut plane divide mitre miter oblique tilted angled diagonal',
    available: ctx => {
      const body = oneModelBody(ctx);
      if (!body) return NO_SPLIT_BODY;
      if (body.topology?.kind === 'sheet') return NO_SPLIT_SHEET;
      return ok;
    },
    fields: () => SPLIT_FIELDS,
    defaults: ctx => {
      const b = oneBody(ctx);
      return { axis: 'x', nx: 1, ny: 1, nz: 0, outputSide: 'both', at: b ? r1((b.mesh.bounds.min[0] + b.mesh.bounds.max[0]) / 2) : 0,
        ...splitPlaneOfPick(ctx, ctx.splitPlanePick) };
    },
    onPick: (ctx, v, hit) => {
      const plane = splitPlaneOfPick(ctx, hit.face ?? undefined);
      return plane ? { ...v, ...plane } : SPLIT_PLANE_PICK_ERROR;
    },
    // A manual normal starts the plane through the body's middle: at = n·centre.
    derive: (ctx, v, changed) => {
      if (changed.includes('at') || changed.some(k => ['axis', 'nx', 'ny', 'nz'].includes(k))) v = { ...v, planeFace: '' };
      const b = oneBody(ctx); if (!b || !changed.some(k => ['axis', 'nx', 'ny', 'nz'].includes(k))) return v;
      if (v.axis === 'n') { const c = centreOf(b), n = splitNormal(v); return n ? { ...v, at: r1(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) } : v; }
      const k = 'xyz'.indexOf(String(v.axis)); return { ...v, at: r1((b.mesh.bounds.min[k] + b.mesh.bounds.max[k]) / 2) };
    },
    // The cutting plane: an arrow through the body's middle along the normal, held inside the body.
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      if (v.axis === 'n') {
        const normal = splitNormal(v);
        return normal ? splitPlaneHandle(b.mesh.bounds, normal, Number(v.at)) : [];
      }
      const k = 'xyz'.indexOf(String(v.axis)), at = centreOf(b), dir: [number, number, number] = [0, 0, 0]; dir[k] = 1; at[k] = Number(v.at);
      return [{ key: 'at', at, dir, min: Math.ceil((b.mesh.bounds.min[k] + 0.5) * 2) / 2, max: Math.floor((b.mesh.bounds.max[k] - 0.5) * 2) / 2, step: 0.5 }];
    },
    steps: (_ctx, v) => [
      ...(v.axis === 'n' ? (splitNormal(v) ? [{ label: 'Plane', text: `${planeText(splitNormal(v)!)} = ${Number(v.at)}`, done: true }] : [])
        : typeof v.planeFace === 'string' && v.planeFace ? [{ label: 'Plane face', text: v.planeFace, done: true }] : []),
      { label: 'Output side', text: 'Negative and Positive follow the plane normal; reversing it swaps sides. Restore Both in History before adding later features if you need both sides.', done: true },
    ],
    build: (ctx, v) => {
      const body = oneBody(ctx);
      if (!body || body.topology?.kind === 'sheet') throw refusal('ONE_BODY', 'Select a solid or mesh body to split: use Trim for open surfaces.');
      const side = splitOutputSide(v.outputSide), output = side ? { outputSide: side } : {};
      if (v.axis !== 'n') return withNode(ctx.doc, { kind: 'split', parent: refOf(body), axis: v.axis as Axis, at: Number(v.at), ...output });
      const n = splitNormal(v); if (!n) throw refusal('SPLIT_PLANE', 'Give the plane a direction: its normal must not be zero.');
      return withNode(ctx.doc, { kind: 'split', parent: refOf(body), axis: 'x', normal: n, at: Number(v.at), ...output });
    },
  },
  {
    // AM7a (O53, O56): a part hollowed for printing — the kernel's exact closed shell, else an SDF voxel cavity — drained from the bottom.
    id: 'hollow', label: 'Hollow for printing', icon: 'cad-shell', hint: 'Hollow a solid part to a wall thickness, its outside kept exact, with a drain hole into each cavity', group: 'modify', keywords: 'print hollow shell wall cavity drain resin save material voxel sdf',
    available: ctx => singlePrintTargetBody(ctx) ? ok : (ctx.bodies.length ? NO_HOLLOW_SELECT : NO_HOLLOW_EMPTY),
    fields: () => HOLLOW_FIELDS,
    defaults: () => HOLLOW_DEFAULTS,
    handles: (ctx, v) => {
      const target = singlePrintTargetBody(ctx);
      if (!target) return [];
      const { min, max } = target.mesh.bounds;
      const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
      const drain = Number(v.drain ?? 0);
      return [
        { key: 't', at: [cx, cy, max[2]], dir: [0, 0, -1], min: 0.2, step: 0.5 },
        ...(Number.isFinite(drain) && drain >= 0
          ? [{ key: 'drain', at: [cx + drain / 2, cy, min[2]] as V3, dir: [1, 0, 0] as V3, scale: 2, min: 0, step: 0.5 }]
          : []),
      ];
    },
    build: (ctx, v) => {
      const target = singlePrintTargetBody(ctx);
      if (!target) throw refusal('ONE_BODY', 'Select one solid body to hollow for printing.');
      return planHollow(ctx.doc, [target], { t: Number(v.t), h: Number(v.h), drain: Number(v.drain) }).doc;
    },
  },
  {
    // AM7b (O57): a gyroid lattice inside a part hollowed for printing — a separate mesh body, the shell's B-rep exact, drains for each empty region.
    id: 'lattice', label: 'Fill with a lattice', icon: 'cad-shell', hint: 'Fill a hollowed part with a TPMS lattice (Gyroid, Schwarz-P, Diamond, or Lidinoid): a separate mesh body inside the exact wall, with a drain into each empty region', group: 'modify', keywords: 'print lattice infill gyroid schwarz diamond lidinoid tpms hollow cavity strength light weight',
    available: ctx => ctx.bodies.length !== 1 ? (ctx.bodies.length ? NO_LATTICE_MULTI : NO_LATTICE_EMPTY) : isHollowed(ctx.doc) ? ok : NO_LATTICE_NOT_HOLLOW,
    fields: () => LATTICE_FIELDS,
    defaults: () => LATTICE_DEFAULTS,
    handles: (ctx, v) => {
      const target = ctx.bodies[0];
      const cell = Number(v.cell);
      if (!target || !Number.isFinite(cell)) return [];
      const { min, max } = target.mesh.bounds;
      const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
      return [{ key: 'cell', at: [cx + cell, cy, max[2]], dir: [1, 0, 0], min: 2, step: 1 }];
    },
    build: (ctx, v) => planLattice(ctx.doc, ctx.bodies, {
      kind: (v.kind === 'schwarz-p' || v.kind === 'schwarz-d' || v.kind === 'lidinoid' ? v.kind : 'gyroid') as TpmsKind,
      cell: Number(v.cell),
      k: Number(v.thickness),
      h: Number(v.h),
    }).doc,
  },
  {
    // AM6 (O51): a part too big for the printer's bed, cut into the fewest even pieces that fit, with dowels or plugs.
    id: 'split-bed', label: 'Split to fit the bed', icon: 'cad-split', hint: 'Cut a part too big for the printer into pieces that fit, joined by dowels or plugs at the printing fit', group: 'modify', keywords: 'print bed build volume too big pieces dowel plug pin connector join large',
    available: ctx => singlePrintTargetBody(ctx) ? ok : (ctx.bodies.length ? NO_SPLIT_BED_SELECT : NO_SPLIT_BED_EMPTY),
    fields: ctx => {
      const printers = allPrinterProfiles(ctx.printers);
      return [
        { key: 'printer', label: 'Printer', kind: 'choice', options: printers.map(p => ({ value: p.id, label: `${p.label} (${p.buildVolume.join('×')})` })) },
        ...SPLIT_BED_TAIL_FIELDS,
      ];
    },
    defaults: ctx => {
      const printers = allPrinterProfiles(ctx.printers);
      const target = singlePrintTargetBody(ctx);
      let ext: [number, number, number] | null = null;
      if (target) {
        const { min, max } = target.mesh.bounds;
        ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
      }
      let chosen = printerProfile(ctx.doc.printer, ctx.printers);
      if (!chosen) {
        if (ext) {
          chosen = printers.find(p => ext[0] > p.buildVolume[0] + 1e-6 || ext[1] > p.buildVolume[1] + 1e-6 || ext[2] > p.buildVolume[2] + 1e-6);
        }
        chosen ??= printers[0];
      }
      const fit = processProfile(ctx.doc.process ?? chosen?.process)?.thresholds.fitGap?.value ?? 0.3;
      let d = 6;
      let wall = 2;
      let length = 20;
      if (ext) {
        const minDim = Math.min(ext[0], ext[1], ext[2]);
        const maxDim = Math.max(ext[0], ext[1], ext[2]);
        if (minDim > 0 && minDim < 12) {
          wall = Math.max(0.8, Math.min(2, Math.floor((minDim * 0.14) * 2) / 2));
          const maxD = minDim - 2 * (wall + fit) - 1;
          d = Math.max(1.5, Math.min(6, Math.floor(maxD * 2) / 2));
        }
        if (maxDim > 0 && maxDim < 50) {
          length = Math.max(4, Math.min(20, Math.floor(maxDim * 0.4)));
        }
      }
      return {
        printer: chosen?.id ?? '',
        connector: 'dowel',
        d,
        length,
        count: 2,
        fit,
        wall,
      };
    },
    handles: (ctx, v) => {
      const target = singlePrintTargetBody(ctx);
      if (!target) return [];
      const { min, max } = target.mesh.bounds;
      const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
      const length = Number(v.length), d = Number(v.d);
      return [
        ...(Number.isFinite(length) ? [{ key: 'length', at: [cx, cy, max[2] + length] as V3, dir: [0, 0, 1] as V3, min: 2, step: 1 }] : []),
        ...(Number.isFinite(d) ? [{ key: 'd', at: [cx + d / 2, cy, max[2]] as V3, dir: [1, 0, 0] as V3, scale: 2, min: 1, step: 0.5 }] : []),
      ];
    },
    build: (ctx, v) => {
      const target = singlePrintTargetBody(ctx);
      if (!target) throw refusal('ONE_BODY', 'Select one solid body to split for the print bed.');
      const printerId = typeof v.printer === 'string' && v.printer.trim() ? v.printer.trim() : ctx.doc.printer;
      const profile = printerProfile(printerId, ctx.printers);
      const docForSplit = printerId && printerId !== ctx.doc.printer
        ? { ...ctx.doc, printer: printerId, ...(profile?.process && !ctx.doc.process ? { process: profile.process } : {}) }
        : ctx.doc;
      return planBedSplit(docForSplit, [target], { connector: v.connector === 'plug' ? 'plug' : 'dowel', d: Number(v.d), length: Number(v.length), count: Number(v.count), fit: Number(v.fit), wall: Number(v.wall) }, { printers: ctx.printers }).doc;
    },
  },
  ...(['union', 'difference', 'intersect'] as const).map((kind): Command => ({
    id: kind, label: kind === 'union' ? 'Union' : kind === 'difference' ? 'Subtract' : 'Intersect',
    icon: kind === 'union' ? 'cad-union' : kind === 'difference' ? 'cad-subtract' : 'cad-intersect',
    hint: kind === 'union' ? 'Join two or more bodies into one' : kind === 'difference' ? 'Cut the second body out of the first' : 'Keep only where two bodies overlap',
    shortcut: kind === 'union' ? 'U' : kind === 'difference' ? 'D' : 'I', group: 'combine', keywords: 'boolean combine merge cut',
    available: ctx => {
      const picked = selectedBodies(ctx.selection);
      if (kind === 'union' ? picked.length < 2 : picked.length !== 2) {
        return kind === 'union' ? NO_BOOLEAN_UNION_BODIES : NO_BOOLEAN_PAIR_BODIES;
      }
      if (picked.some(i => ctx.bodies[i]?.topology?.kind === 'sheet')) {
        return NO_BOOLEAN_SHEET;
      }
      if (kind === 'union') {
        const pickedBodies = picked.map(i => ctx.bodies[i]).filter((b): b is BodyResult => Boolean(b));
        if (pickedBodies.length === picked.length && !areBodyBoundsConnected(pickedBodies)) {
          return NO_UNION_DISJOINT;
        }
      }
      if (kind === 'intersect') {
        const a = ctx.bodies[picked[0]], b = ctx.bodies[picked[1]];
        if (a && b && !boundsOverlap3D(a.mesh.bounds, b.mesh.bounds)) {
          return NO_INTERSECT_OVERLAP;
        }
      }
      return ok;
    },
    ...(kind === 'intersect' ? {
      steps: (ctx: Ctx) => {
        const picked = selectedBodies(ctx.selection);
        if (picked.length !== 2) return [{ label: 'Bodies', text: 'Select two solid bodies that overlap in 3D.', done: false }];
        const a = ctx.bodies[picked[0]], b = ctx.bodies[picked[1]];
        if (a?.topology?.kind === 'sheet' || b?.topology?.kind === 'sheet') {
          return [{ label: 'Bodies', text: 'Select solid bodies (open surfaces cannot use solid Intersect).', done: false }];
        }
        if (a && b && !boundsOverlap3D(a.mesh.bounds, b.mesh.bounds)) {
          return [{ label: 'Bodies', text: 'The two bodies do not overlap in 3D — move them into overlap first.', done: false }];
        }
        return [{ label: 'Bodies', text: a && b ? `${a.key} ∩ ${b.key}` : 'Two bodies selected', done: true }];
      },
    } : {}),
    build: (ctx, v) => {
      const picked = selectedBodies(ctx.selection);
      if (kind === 'union' ? picked.length < 2 : picked.length !== 2) {
        throw refusal('VALUE', kind === 'union' ? 'Select two or more solid bodies before running Union.' : 'Select two solid bodies before running this boolean operation.');
      }
      if (picked.some(i => ctx.bodies[i]?.topology?.kind === 'sheet')) {
        throw refusal('VALUE', 'Select solid bodies to combine: open surfaces cannot use solid booleans (use Sew or Thicken first).');
      }
      const pickedBodies = picked.map(i => ctx.bodies[i]).filter((b): b is BodyResult => Boolean(b));
      if (kind === 'union' && pickedBodies.length === picked.length && !areBodyBoundsConnected(pickedBodies)) {
        throw refusal('VALUE', 'The selected bodies do not touch or overlap in 3D: Union requires touching or overlapping solids (keep them separate or move them into contact first).');
      }
      const refs = picked.map(i => refOf(ctx.bodies[i]));
      if (kind === 'union' && refs.length > 2) {
        let doc = ctx.doc;
        let acc = refs[0];
        for (let idx = 1; idx < refs.length; idx++) {
          const nextIndex = doc.nodes.length;
          doc = withNode(doc, { kind: 'union', left: acc, right: refs[idx] });
          acc = { node: nextIndex, side: 'solid' };
        }
        const lastIndex = doc.nodes.length - 1;
        const evaluated = evaluateDoc(doc, 0);
        const merged = evaluated.ok ? evaluated.bodies.find(body => refOf(body).node === lastIndex) : undefined;
        if (merged && (merged.pieces ?? 1) > 1) {
          throw refusal('VALUE', `The selected bodies do not form a single connected solid (${merged.pieces} separate pieces): move them so their faces or volumes overlap before running Union.`);
        }
        return doc;
      }
      if (kind === 'intersect') {
        const bodyA = ctx.bodies[picked[0]], bodyB = ctx.bodies[picked[1]];
        if (bodyA && bodyB && !boundsOverlap3D(bodyA.mesh.bounds, bodyB.mesh.bounds)) {
          throw refusal('VALUE', 'The two bodies do not overlap in 3D: Intersect would delete both bodies. Move them so their volumes overlap first.');
        }
      }
      if (kind === 'difference') {
        const bodyA = ctx.bodies[picked[0]], bodyB = ctx.bodies[picked[1]];
        const rawOff = v?.offset === undefined || v?.offset === '' ? 0 : Number(v.offset);
        const pad = Number.isFinite(rawOff) && rawOff > 0 ? rawOff : 0;
        const paddedTool = bodyB && pad > 0
          ? {
              min: [bodyB.mesh.bounds.min[0] - pad, bodyB.mesh.bounds.min[1] - pad, bodyB.mesh.bounds.min[2] - pad] as [number, number, number],
              max: [bodyB.mesh.bounds.max[0] + pad, bodyB.mesh.bounds.max[1] + pad, bodyB.mesh.bounds.max[2] + pad] as [number, number, number],
            }
          : bodyB?.mesh.bounds;
        if (bodyA && paddedTool && !boundsOverlap3D(bodyA.mesh.bounds, paddedTool)) {
          throw refusal('VALUE', 'The tool body does not overlap the target body in 3D: Subtract would remove the tool body without cutting. Move them so their volumes overlap first.');
        }
      }
      const [a, b] = refs;
      const rawKeep: unknown = v?.keepTool;
      const keepTool = kind !== 'union' && (rawKeep === true || rawKeep === 'yes' || rawKeep === 'keep');
      const node: ModelNode = kind === 'difference'
        ? { kind, parent: a, tool: b, ...(keepTool ? { keepTool: true } : {}) }
        : kind === 'intersect'
          ? { kind, left: a, right: b, ...(keepTool ? { keepTool: true } : {}) }
          : { kind, left: a, right: b };
      const nextIndex = ctx.doc.nodes.length;
      const nextDoc = withNode(ctx.doc, node);
      if (kind === 'union') {
        const evaluated = evaluateDoc(nextDoc, 0);
        const merged = evaluated.ok ? evaluated.bodies.find(body => refOf(body).node === nextIndex) : undefined;
        if (merged && (merged.pieces ?? 1) > 1) {
          throw refusal('VALUE', `The selected bodies do not form a single connected solid (${merged.pieces} separate pieces): move them so their faces or volumes overlap before running Union.`);
        }
      }
      if (kind === 'intersect') {
        const evaluated = evaluateDoc(nextDoc, 0);
        if (!evaluated.ok) {
          throw refusal('VALUE', evaluated.error.hint ? `${evaluated.error.title}: ${evaluated.error.hint}` : evaluated.error.title || 'Intersect failed: the two bodies do not have a valid 3D overlap.');
        }
        const hit = evaluated.bodies.find(body => refOf(body).node === nextIndex);
        if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
          throw refusal('VALUE', 'The two bodies have no 3D overlap: Intersect would delete both bodies. Move them so their volumes overlap first.');
        }
      }
      if (kind === 'difference') {
        const targetVol = ctx.bodies[picked[0]]?.volume;
        if (typeof targetVol === 'number' && targetVol > 1e-9) {
          const evaluated = evaluateDoc(nextDoc, 0);
          if (evaluated.ok) {
            const hit = evaluated.bodies.find(body => refOf(body).node === nextIndex);
            if (hit && typeof hit.volume === 'number' && Math.abs(hit.volume - targetVol) <= 1e-6 * Math.max(1, targetVol)) {
              throw refusal('VALUE', 'The tool body does not overlap the target body in 3D: Subtract would remove the tool body without cutting. Move them so their volumes overlap first.');
            }
          }
        }
      }
      return nextDoc;
    },
  })),
  {
    id: 'subtract-keep-tool',
    label: 'Subtract (keep tool)',
    icon: 'cad-subtract',
    hint: 'Cut the second body out of the first while keeping the tool body in the part',
    group: 'combine',
    keywords: 'boolean subtract cut keep tool cutter cavity mold',
    available: ctx => {
      const picked = selectedBodies(ctx.selection);
      if (picked.length !== 2) return NO_SUBTRACT_KEEP_TOOL_BODIES;
      if (picked.some(i => ctx.bodies[i]?.topology?.kind === 'sheet')) {
        return NO_BOOLEAN_SHEET;
      }
      return ok;
    },
    build: ctx => {
      const picked = selectedBodies(ctx.selection);
      if (picked.length !== 2) throw refusal('VALUE', 'Select two solid bodies: target first, cutter second.');
      if (picked.some(i => ctx.bodies[i]?.topology?.kind === 'sheet')) {
        throw refusal('VALUE', 'Select solid bodies to combine: open surfaces cannot use solid booleans (use Sew or Thicken first).');
      }
      const [a, b] = picked.map(i => refOf(ctx.bodies[i]));
      return withNode(ctx.doc, { kind: 'difference', parent: a, tool: b, keepTool: true });
    },
  },
  { id: 'interference', label: 'Interference', icon: 'cad-interference', hint: 'Where bodies overlap, and by how much (the picked bodies, or all of them)', group: 'inspect', keywords: 'clash collision overlap check',
    available: ctx => (ctx.bodies.length + (ctx.placedPartCount ?? ctx.doc.instances?.length ?? 0)) > 1 ? ok : NO_INTERFERENCE, action: 'interference' },
  // (Roadmap 10 ⑤: a hole or pocket across placed parts, made in the assembly; the HUD is the studio's, the cut the model's, assembly/cuts.ts.)
  { id: 'assembly-cut', label: 'Assembly cut', icon: 'cad-hole', hint: 'A hole or pocket across placed parts, cut in the assembly: each part keeps its own definition', group: 'modify', keywords: 'cut hole pocket through across parts assembly occurrence',
    available: ctx => (ctx.placedPartCount ?? ctx.doc.instances?.length ?? 0) > 0 ? ok : NO_ASSEMBLY_CUT, action: 'assembly-cut' },
  // (R8.2, D81: the picked SubD body's cage, or the part's only SubD.)
  { id: 'subd-edit', label: 'Edit cage', icon: 'cad-subd', hint: 'Edit a SubD body\u2019s cage: pick vertices, edges or faces; move, extrude, insert loops, bridge, fill, weld, crease, mirror', group: 'modify', keywords: 'subd subdivision cage edit vertex edge face loop extrude crease mirror',
    available: ctx => subdNodeOf(ctx) !== null ? ok : NO_SUBD_BODY, action: 'cage' },
  { id: 'measure', label: 'Measure', icon: 'cad-measure', hint: 'Distances, angles and sizes between picked faces and edges', shortcut: 'Shift M', group: 'inspect', keywords: 'distance dimension', available: () => ok, action: 'measure' },
  selectEdgeLoopCommand,
  selectBoundaryEdgesCommand,
  selectSharpEdgesCommand,
  invertSelectionCommand,
  ATTACHED_RIB,
  ...enclosureCommands,
  cellGridCommand,
  planeAlongPathCommand,
  ...extendedConstructionPlaneCommands,
  transformFaceCommand,
  directMoveEdgeCommand,
  removeHistoryCommand,
];
/** The subd node the picked body comes from (its own output), or the part's only one; null when neither. */
export function subdNodeOf(ctx: Ctx): number | null {
  const picked = [...ctx.selection.bodies, ...ctx.selection.faces.map(f => f.body), ...ctx.selection.edges.map(e => e.body)].map(i => ctx.bodies[i]).filter(Boolean);
  for (const b of picked) { const n = refOf(b).node; if (ctx.doc.nodes[n]?.kind === 'subd') return n; }
  const all = ctx.doc.nodes.flatMap((n, i) => n.kind === 'subd' ? [i] : []);
  return all.length === 1 ? all[0] : null;
}
bindSnapCopyDuplicator(duplicateBody);
export const commands: Command[] = allCommands.map(c => c.place && c.build ? remembered(oriented(c)) : c);

export const commandById = (id: string) => commands.find(c => c.id === id);
