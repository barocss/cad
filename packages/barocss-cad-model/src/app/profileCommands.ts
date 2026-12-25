import { CadNumericPolicy, CadPartLimits } from '@barocss/cad';
import { revolveAxisReference } from '../engine/revolveAxis';
import { bodyKeyFor, featureId } from '../doc/ids';
import { captureSignatures } from '../engine/references';
import { evaluateDoc, type BodyResult, type VolumeEvaluation } from '../engine/evaluate';
// The commands that make a solid from finished sketches, each on its own as CAD tools have them: Extrude
// (a picked profile pulled along its normal), Revolve (turned about a sketch axis), Pipe (carried along
// runs and bends) and Loft (through two or more picked sections). A profile drawn on a body's face joins
// that body by default; Operation can make a new body or cut it instead.
import { exactSemicylinderCapSource, exactSemicylinderRadialBoreSource, exactSemicylinderSecondOffset, exactSemicylinderWallAfterReplacement, isExactCylinderFaceEditChain, isAnnularReplacementSource, isBoredPlateHole, isBoredPlateOffsetSource, isBoxCapOffsetSource, isCylinderReplacementSource, sweepOffsetPlaneSource, isStraightHexagonalExtrusion, isStraightPolygonOffsetSource } from '../doc/validateFaceEdits';
import { featureLabel, offsetFaceEndLabel } from '../doc/labels';
import { prefixDoc, withNode } from '../doc/graph';
import type { BodyRef, LoopSegment, ModelNode, SketchNode, StudioDoc, SweepCurvePath } from '../doc/types';
import type { Vec3 } from '../engine/mesh';
import { toLocal, toWorld } from '../sketch/plane';
import { boundParameters, framedLoftSections, loftSections, pickedSketches, planeOf, profileMiddle, sampleLoop, twoGuideLoftSections } from './profiles';
import { resolveSelectionLoftSections } from './faceLoft';
import { copyLoftGuide } from './loftGuides';
import { ruledTurnCommand, smoothScrewCommand, smoothTurnCommand } from './ruledTurnCommand';
import { faceProfile } from './faceProfile';
import { nativeExtrudeFace } from './nativeExtrudeFace';
import { resolveDirectOffsetFace, resolveNativeOffsetFace, validateNativeOffsetDistance, validateNativeOffsetResult } from './nativeOffsetFace';
import { parseProjectedCurveDisplayId, type ProjectedCurveResult } from '../engine/projectCurve';
import { directNow } from '../engine/directModule';
import type { Command, Ctx, Field, Values } from './commands';

// (Only types from commands.ts: it lists these commands, so a value import would be a cycle.)
import { refOf } from './bodyRef';
import { lookKey, rootOf } from './lookKey';
import { refusal } from '../engine/refusal';
import { sketchEdgeSelectionMidpoint, type SketchEdgeSource } from '../engine/sketchEdgeExtract';
import { captureExtrudeRegion } from '../engine/regionExtrude';
import { extractSketchRegionNode } from '../engine/regionExtrude';
import { isFaceEndExtrudeSketch } from '../engine/faceEndExtrude';
import { currentPocketSketch, resolveFitMeshSectionSketch } from '../engine/part';
import { throughCutPlane, throughCutSide } from '../engine/throughCut';
import { extrudeEndFaceTarget, extrudeEndFaceValues } from './extrudeEndFacePick';
import { captureOffsetPlane, offsetFields, offsetPlaneStep, pickOffsetPlane, resetOffsetPlane } from './offsetPlanePick';

import { resolveSketchPlaneRef } from './resolveSketchPlaneRef';
import { resolveDrivenSketch } from '../sketch/driven';
import { mainShape, resolveSketchDims } from '../sketch/reopen';
import { offsetShapes } from '../sketch/offset';
import { loopOf, shapeNode } from '../sketch/loops';

const ok = { ok: true as const }, no = (reason: string) => ({ ok: false as const, reason });
const NEED_PROFILE_NO = no('Finish a sketch first, or pick one sketch (in the viewport or the History).');

/** The sketch a single-profile command works on, or why there is none. */
export function oneProfile(ctx: Ctx): { index: number; node: SketchNode } | null {
  const sketchSelection = ctx.selection.sketches?.length
    ? ctx.selection.sketches
    : ctx.selection.profileRegions !== undefined
      ? [ctx.selection.profileRegions.sketch]
      : undefined;
  const [i, ...rest] = pickedSketches(ctx.doc.nodes, sketchSelection);
  if (i === undefined || rest.length) return null;
  const raw = ctx.doc.nodes[i];
  try {
    const resolved = raw.kind === 'fit-mesh-section'
      ? resolveFitMeshSectionSketch(ctx.doc, i)
      : raw.kind === 'sketch' && raw.pocketFloor
        ? currentPocketSketch(ctx.doc, i)
        : raw.kind === 'driven-sketch'
          ? resolveDrivenSketch(raw, ctx.doc.parameters)
          : raw as SketchNode;
    return { index: i, node: resolveSketchPlaneRef(ctx.doc, resolved) };
  }
  catch { return null; }
}
const needProfile = (ctx: Ctx) => oneProfile(ctx) ? ok : NEED_PROFILE_NO;
const faceSketches = new WeakMap<object, Map<number, SketchNode | null>>();
function faceSketchForPick(ctx: Ctx, bodyIndex: number, faceIndex: number): SketchNode | null | undefined {
  const body = ctx.bodies[bodyIndex]; if (!body) return undefined;
  let byFace = faceSketches.get(body.mesh); if (!byFace) faceSketches.set(body.mesh, byFace = new Map());
  if (!byFace.has(faceIndex)) { const node = faceProfile(body.mesh, faceIndex); byFace.set(faceIndex, node && { ...node, on: refOf(body) }); }
  return byFace.get(faceIndex);
}
/** One face picked on its own (no sketch picked): its outline as a profile drawn on its body, or null for a curved face. */
function faceSketch(ctx: Ctx): SketchNode | null | undefined {
  const { faces, edges, sketches } = ctx.selection;
  if (sketches?.length || edges.length || faces.length !== 1) return undefined;
  return faceSketchForPick(ctx, faces[0].body, faces[0].face);
}
/** Two or more planar faces picked together for simultaneous multi-face extrude, or null if any picked face is curved/unsupported. */
function multiFaceSketches(ctx: Ctx): readonly { readonly bodyIndex: number; readonly faceIndex: number; readonly node: SketchNode }[] | null | undefined {
  const { faces, edges, sketches } = ctx.selection;
  if (sketches?.length || edges.length || faces.length < 2) return undefined;
  const seen = new Set<string>();
  const out: { readonly bodyIndex: number; readonly faceIndex: number; readonly node: SketchNode }[] = [];
  for (const pick of faces) {
    const key = `${pick.body}:${pick.face}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const body = ctx.bodies[pick.body];
    if (!body || body.topology?.kind === 'sheet') return null;
    const node = faceSketchForPick(ctx, pick.body, pick.face);
    if (!node) return null;
    out.push({ bodyIndex: pick.body, faceIndex: pick.face, node });
  }
  return out.length >= 2 ? out : undefined;
}
/** Extrude's profile: a picked face (its sketch added as a node when built), else the picked or newest sketch. */
export function extrudeProfile(ctx: Ctx): { index: number; node: SketchNode; fresh: boolean } | null {
  const face = faceSketch(ctx);
  if (face) return { index: ctx.doc.nodes.length, node: face, fresh: true };
  if (face === null) return null;
  const p = oneProfile(ctx); return p && { ...p, fresh: false };
}
/** The solid body the sketch was drawn on, while it is still a body of the part (open surface sheets cannot be solid-boolean targets). */
function baseOf(ctx: Ctx, node: SketchNode): { ref: BodyRef; index: number } | null {
  if (!node.on) return null;
  const index = ctx.bodies.findIndex(b => { const r = refOf(b); return r.node === node.on!.node && r.side === node.on!.side; });
  if (index < 0 || ctx.bodies[index]?.topology?.kind === 'sheet') return null;
  return { ref: node.on, index };
}

interface PlaneBounds {
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
  readonly minW: number;
  readonly maxW: number;
}

function planeAxes(node: SketchNode): {
  readonly origin: Vec3;
  readonly xAxis: Vec3;
  readonly yAxis: Vec3;
  readonly normal: Vec3;
} {
  const p = planeOf(node);
  const n = p.normal, x = p.xAxis;
  const y: Vec3 = [
    n[1] * x[2] - n[2] * x[1],
    n[2] * x[0] - n[0] * x[2],
    n[0] * x[1] - n[1] * x[0],
  ];
  return { origin: p.origin, xAxis: x, yAxis: y, normal: n };
}

function pushSampledLoopWithArcExtrema(loop: readonly LoopSegment[], pts: [number, number][]): void {
  if (!loop.length) return;
  pts.push(...sampleLoop(loop));
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const seg = loop[i];
    if (seg.kind === 'arc') {
      const a: [number, number] = [Number(seg.start[0]), Number(seg.start[1])];
      const next = loop[(i + 1) % n];
      const b: [number, number] = [Number(next.start[0]), Number(next.start[1])];
      pts.push(...arcInteriorExtrema(seg, a, b));
    }
  }
}

function sketchBounds2D(
  node: SketchNode,
  params?: Readonly<Record<string, number>>,
): { readonly minU: number; readonly maxU: number; readonly minV: number; readonly maxV: number } | null {
  try {
    const resolved = resolveSketchDims(node, params ?? {});
    const pts: [number, number][] = [];
    const outer = loopOf(resolved, params);
    pushSampledLoopWithArcExtrema(outer, pts);
    if (resolved.regions?.length) {
      for (const region of resolved.regions) {
        pushSampledLoopWithArcExtrema(region, pts);
      }
    }
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const [u, v] of pts) {
      if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    return Number.isFinite(minU) && Number.isFinite(maxU) && Number.isFinite(minV) && Number.isFinite(maxV)
      ? { minU, maxU, minV, maxV }
      : null;
  } catch {
    return null;
  }
}

function projectBoundsToPlane(
  bounds: { readonly min: Vec3; readonly max: Vec3 },
  axes: ReturnType<typeof planeAxes>,
): PlaneBounds {
  const { min, max } = bounds, { origin: o, xAxis: x, yAxis: y, normal: n } = axes;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity, minW = Infinity, maxW = -Infinity;
  for (let i = 0; i < 8; i++) {
    const dx = (i & 1 ? max[0] : min[0]) - o[0];
    const dy = (i & 2 ? max[1] : min[1]) - o[1];
    const dz = (i & 4 ? max[2] : min[2]) - o[2];
    const u = dx * x[0] + dy * x[1] + dz * x[2];
    const v = dx * y[0] + dy * y[1] + dz * y[2];
    const w = dx * n[0] + dy * n[1] + dz * n[2];
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
    if (w < minW) minW = w; if (w > maxW) maxW = w;
  }
  return { minU, maxU, minV, maxV, minW, maxW };
}

/**
 * Finds the best existing visible solid body whose footprint overlaps an unanchored sketch (`!node.on`),
 * enabling Extrude Operation (`Join / New / Cut`) whenever a sketch overlaps an existing solid (#4171).
 * Never runs for face-anchored sketches (`node.on` is authoritative, preserving sheet-face `#1990` behavior).
 */
function overlappingSolidOf(ctx: Ctx, node: SketchNode): { ref: BodyRef; index: number } | null {
  if (node.on || !ctx.bodies.length) return null;
  const sk = sketchBounds2D(node, ctx.doc.parameters);
  if (!sk) return null;
  const axes = planeAxes(node);
  const looks = (ctx.extrudeJoinLooks ?? ctx.doc).bodies;
  const tol = 1e-4;
  let best: { ref: BodyRef; index: number; containsPlane: boolean; distW: number } | null = null;
  for (let i = 0; i < ctx.bodies.length; i++) {
    const body = ctx.bodies[i];
    const ref = body.ref;
    if (!ref || body.topology?.kind === 'sheet' || body.band || body.role) continue;
    if (looks?.[lookKey(ctx.doc.nodes, body)]?.hidden) continue;
    const bb = projectBoundsToPlane(body.mesh.bounds, axes);
    if (bb.maxU < sk.minU - tol || bb.minU > sk.maxU + tol || bb.maxV < sk.minV - tol || bb.minV > sk.maxV + tol) continue;
    const containsPlane = bb.minW <= tol && bb.maxW >= -tol;
    const distW = containsPlane ? 0 : Math.min(Math.abs(bb.minW), Math.abs(bb.maxW));
    if (
      !best
      || (containsPlane && !best.containsPlane)
      || (containsPlane === best.containsPlane && (distW < best.distW - 1e-6 || (Math.abs(distW - best.distW) <= 1e-6 && i > best.index)))
    ) {
      best = { ref, index: i, containsPlane, distW };
    }
  }
  return best ? { ref: best.ref, index: best.index } : null;
}

/**
 * Returns `true` when `p` is a user-drawn sketch (`!p.fresh`) anchored on a planar face of `base`
 * whose 2D footprint sits strictly inside that host face — the classic pocket intent where `Cut`
 * should be the default Extrude Operation (#4172).
 */
function isFacePocketSketch(
  ctx: Ctx,
  p: { readonly node: SketchNode; readonly fresh: boolean },
  base: { readonly ref: BodyRef; readonly index: number },
): boolean {
  if (p.fresh) return false;
  if (p.node.pocketFloor) return true;
  const body = ctx.bodies[base.index];
  if (!body) return false;
  const axes = planeAxes(p.node);
  const { origin: o, xAxis: x, yAxis: y, normal: n } = axes;
  const coplanarFaces = new Set<number>();
  for (const face of body.mesh.faces) {
    if (face.kind !== 'plane') continue;
    const nd = face.normal[0] * n[0] + face.normal[1] * n[1] + face.normal[2] * n[2];
    if (nd < 0.999) continue;
    const dist = (face.centroid[0] - o[0]) * n[0] + (face.centroid[1] - o[1]) * n[1] + (face.centroid[2] - o[2]) * n[2];
    if (Math.abs(dist) <= 1e-3) coplanarFaces.add(face.index);
  }
  if (!coplanarFaces.size) return false;
  const sk = sketchBounds2D(p.node, ctx.doc.parameters);
  if (!sk) return false;
  let fMinU = Infinity, fMaxU = -Infinity, fMinV = Infinity, fMaxV = -Infinity;
  const pos = body.mesh.positions, fov = body.mesh.faceOfVertex;
  for (let vi = 0; vi < fov.length; vi++) {
    if (!coplanarFaces.has(Math.round(fov[vi]))) continue;
    const dx = pos[vi * 3] - o[0], dy = pos[vi * 3 + 1] - o[1], dz = pos[vi * 3 + 2] - o[2];
    const u = dx * x[0] + dy * x[1] + dz * x[2];
    const v = dx * y[0] + dy * y[1] + dz * y[2];
    if (u < fMinU) fMinU = u; if (u > fMaxU) fMaxU = u;
    if (v < fMinV) fMinV = v; if (v > fMaxV) fMaxV = v;
  }
  if (!Number.isFinite(fMinU) || !Number.isFinite(fMaxU) || !Number.isFinite(fMinV) || !Number.isFinite(fMaxV)) return false;
  const tol = 1e-3;
  if (sk.minU < fMinU - tol || sk.maxU > fMaxU + tol || sk.minV < fMinV - tol || sk.maxV > fMaxV + tol) return false;
  const skArea = (sk.maxU - sk.minU) * (sk.maxV - sk.minV);
  const faceArea = (fMaxU - fMinU) * (fMaxV - fMinV);
  return skArea > 1e-6 && skArea < faceArea - 1e-3;
}

/** Sign along `plane.normal` (`-1` or `+1`) that cuts INTO `target` (anchored faces always cut in `-normal`). */
function extrudeCutSign(
  ctx: Ctx,
  node: SketchNode,
  target: { readonly ref: BodyRef; readonly index: number } | null,
  isExplicitBase: boolean,
): 1 | -1 {
  if (isExplicitBase || !target) return -1;
  const body = ctx.bodies[target.index];
  if (!body) return -1;
  const bb = projectBoundsToPlane(body.mesh.bounds, planeAxes(node));
  const posSpan = Math.max(0, bb.maxW);
  const negSpan = Math.max(0, -bb.minW);
  return posSpan >= negSpan - 1e-6 ? 1 : -1;
}
const OP_CHOICE_OPTIONS = [
  { value: 'join', label: 'Join to body' },
  { value: 'new', label: 'New body' },
  { value: 'cut', label: 'Cut from body' },
] as const;
const OP_FIELD: Field = { key: 'op', label: 'Operation', kind: 'choice', options: OP_CHOICE_OPTIONS };
const OP_FIELDS_WITH_BASE: readonly Field[] = [OP_FIELD];
const REVOLVE_OP_CHOICE_OPTIONS = [
  ...OP_CHOICE_OPTIONS,
  { value: 'intersect', label: 'Intersect with body' },
] as const;
const REVOLVE_OP_FIELDS_WITH_BASE: readonly Field[] = [
  { key: 'op', label: 'Operation', kind: 'choice', options: REVOLVE_OP_CHOICE_OPTIONS },
];
const EMPTY_FIELDS: readonly Field[] = [];
const opFields = (base: boolean): readonly Field[] => (base ? OP_FIELDS_WITH_BASE : EMPTY_FIELDS);
const revolveOpFields = (base: boolean): readonly Field[] => (base ? REVOLVE_OP_FIELDS_WITH_BASE : EMPTY_FIELDS);
const DIRECTION_OPTIONS = [
  { value: 'one-side', label: 'One side' },
  { value: 'symmetric', label: 'Symmetric' },
  { value: 'two-sided', label: 'Two-sided' },
] as const;
const DISTANCE_DEPTH_OPTION = { value: 'distance', label: 'Distance' } as const;
const EXTRUDE_DEPTH_THROUGH_OPTIONS = [DISTANCE_DEPTH_OPTION, { value: 'through', label: 'Through all' }] as const;
const EXTRUDE_DEPTH_TO_FACE_OPTIONS = [DISTANCE_DEPTH_OPTION, { value: 'to-face', label: 'To face' }] as const;
const REVOLVE_AXIS_OPTIONS = [
  { value: 'y', label: 'Sketch Y' },
  { value: 'x', label: 'Sketch X' },
] as const;
const REVOLVE_AXIS_WITH_EDGE_OPTIONS = [
  ...REVOLVE_AXIS_OPTIONS,
  { value: 'edge', label: 'Picked edge' },
] as const;
const REVOLVE_AXIS_FIELD: Field = { key: 'axis', label: 'Axis', kind: 'choice', options: REVOLVE_AXIS_OPTIONS };
const REVOLVE_AXIS_WITH_EDGE_FIELD: Field = { key: 'axis', label: 'Axis', kind: 'choice', options: REVOLVE_AXIS_WITH_EDGE_OPTIONS };
const REVOLVE_AXIS_OFFSET_FIELD: Field = { key: 'axisOffset', label: 'Axis offset', kind: 'mm', step: 1, when: vals => vals.axis !== 'edge' };
const REVOLVE_DIRECTION_FIELD: Field = { key: 'direction', label: 'Direction', kind: 'choice', options: DIRECTION_OPTIONS };
const PIPE_TOWARD_OPTIONS = [
  { value: 'x', label: '+X' },
  { value: '-x', label: '−X' },
  { value: 'y', label: '+Y' },
  { value: '-y', label: '−Y' },
] as const;
const PIPE_CORE_FIELDS: readonly Field[] = [
  { key: 'h', label: 'First run', kind: 'mm', min: 0.1 },
  { key: 'h2', label: 'Second run', kind: 'mm', min: 0.1 },
  { key: 'bend', label: 'Bend radius', kind: 'mm', min: 0.1 },
  { key: 'bendAngle', label: 'Bend angle', kind: 'deg', min: 0, max: 180, step: 15 },
  { key: 'toward', label: 'Bends toward', kind: 'choice', options: PIPE_TOWARD_OPTIONS },
  { key: 'wall', label: 'Wall thickness (0: solid)', kind: 'mm', min: 0 },
];
const PIPE_BASE_FIELDS: readonly Field[] = [...PIPE_CORE_FIELDS, OP_FIELD];
const PIPE_DEFAULTS: Values = { h: 8, h2: 8, bend: 20, bendAngle: 90, toward: 'x', wall: 0 };
const PIPE_BASE_DEFAULTS: Values = { ...PIPE_DEFAULTS, op: 'join' };
const THIN_EXTRUDE_WALL_THICKNESS_FIELD: Field = { key: 'wallThickness', label: 'Thickness', kind: 'mm', min: 0.05 };
const THIN_EXTRUDE_WALL_SIDE_FIELD: Field = {
  key: 'wallSide',
  label: 'Side',
  kind: 'choice',
  options: [
    { value: 'one-side', label: 'One side' },
    { value: 'other-side', label: 'Other side' },
    { value: 'symmetric', label: 'Symmetric' },
  ],
};
const THIN_EXTRUDE_END_CAP_FIELD: Field = {
  key: 'endCap',
  label: 'End cap',
  kind: 'choice',
  options: [
    { value: 'miter', label: 'Miter' },
    { value: 'round', label: 'Round' },
    { value: 'square', label: 'Square' },
  ],
};
const THIN_EXTRUDE_EXTENT_OPTIONS = [
  { value: 'blind', label: 'Distance' },
  { value: 'symmetric', label: 'Symmetric' },
  { value: 'two-sided', label: 'Two sides' },
] as const;
const THIN_EXTRUDE_EXTENT_TO_OBJECT_OPTIONS = [
  ...THIN_EXTRUDE_EXTENT_OPTIONS,
  { value: 'to-object', label: 'To object' },
] as const;
const THIN_EXTRUDE_EXTENT_FIELD: Field = { key: 'extent', label: 'Extent', kind: 'choice', options: THIN_EXTRUDE_EXTENT_OPTIONS };
const THIN_EXTRUDE_EXTENT_TO_OBJECT_FIELD: Field = { key: 'extent', label: 'Extent', kind: 'choice', options: THIN_EXTRUDE_EXTENT_TO_OBJECT_OPTIONS };
const THIN_EXTRUDE_H_FIELD: Field = { key: 'h', label: 'Distance', kind: 'mm', min: 0.1, when: v => v.extent !== 'to-object' };
const THIN_EXTRUDE_H1_FIELD: Field = { key: 'h', label: 'Distance 1', kind: 'mm', min: 0.1, when: v => v.extent !== 'to-object' };
const THIN_EXTRUDE_TRAILING_FIELDS: readonly Field[] = [
  { key: 'height2', label: 'Distance 2', kind: 'mm', min: 0, when: v => v.extent === 'two-sided' },
  { key: 'from', label: 'Start offset', kind: 'mm', min: -10000 },
  { key: 'draft', label: 'Draft', kind: 'deg', min: -60, max: 60, step: 1 },
  { key: 'draft2', label: 'Draft 2', kind: 'deg', min: -60, max: 60, step: 1, when: v => v.extent === 'two-sided' },
];
const THIN_EXTRUDE_OP_FIELD: Field = {
  key: 'op',
  label: 'Operation',
  kind: 'choice',
  options: [
    { value: 'new', label: 'New body' },
    { value: 'join', label: 'Join' },
    { value: 'cut', label: 'Cut' },
    { value: 'intersect', label: 'Intersect' },
  ],
};
const isOpenSketch = (n: SketchNode): boolean => ((n.profile === 'polygon' || n.profile === 'loop') && n.closed === false) || n.profile === 'curve';
const TEXT_SKETCH_REASON = 'This sketch contains unexploded text: run Explode text first to turn it into profile curves.';
const NO_TEXT_SKETCH = no(TEXT_SKETCH_REASON);
const EXTRUDE_OPEN_SKETCH_NO = no('This sketch is open: use Thin extrude for constant-thickness walls from open curves.');
const EXTRUDE_MULTI_SKETCH_NO = no('Select one finished sketch to extrude.');
const EXTRUDE_CURVED_FACE_NO = no('Pick a flat face: a curved one has no plane to pull along.');
const EXTRUDE_NO_PROFILE_NO = no('Pick a flat face or a finished sketch (in the viewport or the History).');
const OFFSET_FACE_UNSUPPORTED_NO = no('Pick a supported planar face, cylinder wall or through-bore wall.');
const OFFSET_FACE_BORE_WALL_NO = no('Pick the original outer wall of the radial through-bore semicylinder.');
const OFFSET_FACE_SEMICYLINDER_NO = no('Pick an original axial cap or cylindrical wall of an Exact semicylinder.');
const OFFSET_FACE_PAIR_NO = no('Pick the other original wall, or pair an original wall with the upper cap.');
const REVOLVE_OPEN_SKETCH_NO = no('This sketch is open: close the loop to revolve, or use Thin extrude for open curves.');
const REVOLVE_MULTI_SKETCH_NO = no('Select one finished sketch to revolve.');
const REVOLVE_CURVED_FACE_NO = no('Pick a flat face: a curved one has no plane to revolve.');
const REVOLVE_NO_PROFILE_NO = no('Pick a flat face or a finished sketch (in the viewport or the History).');
const PIPE_OPEN_SKETCH_NO = no('This sketch is open: close the loop for a pipe cross-section, or use Thin extrude for open curves.');
const LOFT_NEED_TWO_NO = no('Pick two or more solid flat faces or finished sketches (Shift-click).');
const SWEEP_SUPPRESSED_PROFILE_NO = no('Choose a current finished sketch as the profile.');
const THIN_EXTRUDE_HOLES_NO = no('Thin extrude operates on open chains or closed outer loops without holes.');
const THIN_EXTRUDE_MULTI_SKETCH_NO = no('Select one open or closed sketch for Thin extrude.');
const THIN_EXTRUDE_NO_PROFILE_NO = no('Finish an open or closed sketch (or pick a direct curve) first.');
/** The new solid (the last node) joined to, cut from, or intersected with the base body as Operation says. */
function combine(doc: StudioDoc, base: BodyRef | null, op: unknown, preview?: boolean): StudioDoc {
  const tool = { node: doc.nodes.length - 1, side: 'solid' as const };
  if (base && op === 'join') {
    const nextDoc = withNode(doc, { kind: 'union', left: base, right: tool });
    if (preview) return nextDoc;
    const unionIndex = nextDoc.nodes.length - 1;
    const evaluated = evaluateDoc(nextDoc, 0);
    const merged = evaluated.ok ? evaluated.bodies.find(body => refOf(body).node === unionIndex) : undefined;
    if (merged && (merged.pieces ?? 1) > 1) {
      const before = evaluateDoc(doc, 0);
      const baseBody = before.ok ? before.bodies.find(body => refOf(body).node === base.node && refOf(body).side === base.side) : undefined;
      if ((merged.pieces ?? 1) > (baseBody?.pieces ?? 1)) {
        throw refusal('VALUE', `Join does not touch or overlap the target body (${merged.pieces} separate pieces): move the profile into contact or choose New body.`);
      }
    }
    return nextDoc;
  }
  if (base && op === 'cut') return withNode(doc, { kind: 'difference', parent: base, tool });
  if (base && op === 'intersect') {
    const nextDoc = withNode(doc, { kind: 'intersect', left: base, right: tool });
    if (preview) return nextDoc;
    const intersectIndex = nextDoc.nodes.length - 1;
    const evaluated = evaluateDoc(nextDoc, 0);
    if (!evaluated.ok) {
      throw refusal('VALUE', evaluated.error.hint ? `${evaluated.error.title}: ${evaluated.error.hint}` : evaluated.error.title || 'Intersect failed: the new geometry does not have a valid 3D overlap with the target body.');
    }
    const hit = evaluated.bodies.find(body => refOf(body).node === intersectIndex);
    if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
      throw refusal('VALUE', 'Intersect produced an empty result: the new geometry has no 3D overlap with the target body. Move the profile into overlap or choose another operation.');
    }
    return nextDoc;
  }
  return doc;
}
/** How deep a cut must go to leave the target body on the far side along `cutSign * normal`, and a millimetre more. */
function throughDepth(
  ctx: Ctx,
  node: SketchNode,
  target: { readonly ref: BodyRef; readonly index: number } | null = baseOf(ctx, node),
  cutSign: 1 | -1 = -1,
): number {
  if (!target) return 0;
  const { min, max } = ctx.bodies[target.index].mesh.bounds, p = planeOf(node), n = p.normal, o = p.origin;
  let deepest = 0;
  for (let i = 0; i < 8; i++) {
    const c = [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]];
    const proj = (c[0] - o[0]) * n[0] + (c[1] - o[1]) * n[1] + (c[2] - o[2]) * n[2];
    deepest = Math.max(deepest, cutSign * proj);
  }
  return Math.ceil(deepest) + 1;
}

/** Historical one-sided cuts remain available when the persistent rule cannot prove the stock extent. */
function persistThroughCut(ctx: Ctx, sketch: SketchNode, draft: number): boolean {
  const base = baseOf(ctx, sketch);
  if (!base || base.ref.side !== 'solid' || draft || sketch.association || !throughCutPlane(sketch.plane)) return false;
  const target = ctx.bodies[base.index];
  if (target.family !== 'upright' || target.pieces) return false;
  const { origin, normal } = planeOf(sketch), { min, max } = target.mesh.bounds;
  const closest = normal[2] === 1 ? max[2] : min[2];
  return throughCutSide((origin[2] - closest) * normal[2]);
}

function canExtrudeToFace(ctx: Ctx, p: ReturnType<typeof extrudeProfile>): boolean {
  return ctx.viewportEndFace === true && !!p && !p.fresh && isFaceEndExtrudeSketch(p.node)
    && ctx.bodies.some(body => body.ref?.side === 'solid' && body.family !== 'faceted' && !body.band && !body.role);
}

const fixedExtrudeDepth = (v: Values) => v.depth !== 'to-face' && !(v.op === 'cut' && v.depth === 'through');

const regionValues = (v: Values): number[] | null => {
  if (v.region === undefined || v.region === 'all') return null;
  if (Array.isArray(v.region)) {
    const parsed = v.region.map(x => (/^(0|[1-9]\d*)$/.test(String(x)) ? Number(x) : NaN));
    if (parsed.some(n => !Number.isSafeInteger(n))) return [NaN];
    const unique = [...new Set(parsed)].sort((a, b) => a - b);
    return unique.length ? unique : null;
  }
  const raw = String(v.region).trim();
  if (raw.includes(',')) {
    const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
    const parsed = parts.map(s => (/^(0|[1-9]\d*)$/.test(s) ? Number(s) : NaN));
    if (!parsed.length || parsed.some(n => !Number.isSafeInteger(n))) return [NaN];
    return [...new Set(parsed)].sort((a, b) => a - b);
  }
  return /^(0|[1-9]\d*)$/.test(raw) ? [Number(raw)] : [NaN];
};

const regionValue = (v: Values) => {
  const list = regionValues(v);
  if (list === null) return null;
  return list.length === 1 ? list[0] : NaN;
};

const isLegacySingleRegion = (v: Values) => {
  const list = regionValues(v);
  return list !== null && list.length === 1;
};

const hasRegionExtrude = (ctx: Ctx, sketch: number) => ctx.doc.nodes.some(node => node.kind === 'region-extrude' && node.sketch === sketch);

function independentExtrudeJoinProfile(ctx: Ctx) {
  const p = extrudeProfile(ctx);
  if (!p || p.fresh || ctx.selection.profileRegions?.indices.length) return null;
  const sketch = ctx.doc.nodes[p.index];
  if (sketch !== p.node || sketch.held || !isFaceEndExtrudeSketch(sketch) || sketch.profile !== 'rectangle' || sketch.pocketFloor
    || (sketch.plane && sketch.plane.normal[2] !== 1) || sketch.holeOutlines?.length || sketch.regionLengths?.length) return null;
  return p;
}

export function isIndependentExtrudeJoinProfile(ctx: Ctx): boolean {
  return independentExtrudeJoinProfile(ctx) !== null;
}

type ExtrudeJoinScope = {
  readonly owner: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly looks: StudioDoc['bodies'];
  readonly sketch: SketchNode;
  readonly sketchIndex: number;
  readonly target: BodyResult;
  readonly targetRef: BodyRef;
  readonly targetKey: string;
  readonly height: number;
};
export type ExtrudeJoinProbe = ExtrudeJoinScope & { readonly doc: StudioDoc; readonly outputKey: string };
export type ExtrudeJoinEvidence = ExtrudeJoinScope & { readonly volume: number };

function extrudeJoinScope(ctx: Ctx, v: Values): ExtrudeJoinScope | null {
  const profile = independentExtrudeJoinProfile(ctx), height = Number(v.h);
  if (!profile || (v.depth !== undefined && v.depth !== 'distance') || regionValue(v) !== null || v.draft === '' || Number(v.draft ?? 0) !== 0
    || !Number.isFinite(height) || height <= CadNumericPolicy.linearTolerance || height > CadPartLimits.length) return null;
  const [target] = ctx.bodies, targetRef = target?.ref;
  const looks = (ctx.extrudeJoinLooks ?? ctx.doc).bodies;
  if (ctx.bodies.length !== 1 || targetRef?.side !== 'solid' || target.family !== 'upright' || target.pieces
    || target.topology?.kind !== 'solid' || target.topology.bodyCount !== 1 || target.band || target.role
    || looks?.[lookKey(ctx.doc.nodes, target)]?.hidden) return null;
  const node = ctx.doc.nodes[targetRef.node], output = ctx.doc.outputs[target.key];
  if (!node || node.suppressed || node.held || bodyKeyFor(ctx.doc.nodes, targetRef.node) !== target.key
    || output?.node !== targetRef.node || output.side !== targetRef.side) return null;
  return { owner: ctx.doc, bodies: ctx.bodies, looks, sketch: profile.node, sketchIndex: profile.index, target, targetRef, targetKey: target.key, height };
}

/** Create a transient native intersection against the same tool that New would build. */
export function prepareExtrudeJoin(ctx: Ctx, v: Values): ExtrudeJoinProbe | null {
  const scope = extrudeJoinScope(ctx, v);
  if (!scope || v.op === 'cut' || v.op === 'join') return null;
  try {
    const separate = extrudeCommand.build!(ctx, { ...v, op: 'new' });
    const doc = withNode(separate, { kind: 'intersect', left: scope.targetRef, right: { node: separate.nodes.length - 1, side: 'solid' } });
    return { ...scope, doc, outputKey: bodyKeyFor(doc.nodes, doc.nodes.length - 1) };
  } catch {
    return null;
  }
}

// The same minimum positive volume (mm³) as the Studio interference check.
const minimumExtrudeJoinVolume = 1e-6;

/** A supported single output must report positive native intersection volume. */
export function resolveExtrudeJoin(probe: ExtrudeJoinProbe, reply: VolumeEvaluation | { ok: false }): ExtrudeJoinEvidence | null {
  if (!reply.ok || reply.emptyIntersection || reply.volumes.length !== 1) return null;
  const [{ key, volume }] = reply.volumes;
  if (key !== probe.outputKey || volume === null || !Number.isFinite(volume) || volume <= minimumExtrudeJoinVolume) return null;
  const { owner, bodies, looks, sketch, sketchIndex, target, targetRef, targetKey, height } = probe;
  return { owner, bodies, looks, sketch, sketchIndex, target, targetRef, targetKey, height, volume };
}

export function currentExtrudeJoin(ctx: Ctx, v: Values): ExtrudeJoinEvidence | null {
  const evidence = ctx.extrudeJoin;
  if (!evidence || evidence.owner !== ctx.doc || evidence.bodies !== ctx.bodies) return null;
  const current = extrudeJoinScope(ctx, v);
  return current && evidence.looks === current.looks && evidence.sketch === current.sketch && evidence.sketchIndex === current.sketchIndex
    && evidence.target === current.target && evidence.targetKey === current.targetKey && evidence.height === current.height ? evidence : null;
}

function explicitExtrudeJoin(op: Values[string] | undefined): op is string {
  return typeof op === 'string' && op.startsWith('join:');
}

function canUseLegacyExtrudeJoin(ctx: Ctx, v?: Values): boolean {
  if (!ctx.extrudeJoinLooks || !isIndependentExtrudeJoinProfile(ctx)) return false;
  const probeValues: Values = v ?? { direction: 'one-side', h: 8, draft: 0, depth: 'distance' };
  const scope = extrudeJoinScope(ctx, probeValues);
  if (!scope) return false;
  const sk = sketchBounds2D(scope.sketch, ctx.doc.parameters);
  if (!sk) return false;
  const { min, max } = scope.target.mesh.bounds;
  const ox = scope.sketch.plane?.origin[0] ?? 0;
  const oy = scope.sketch.plane?.origin[1] ?? 0;
  const oz = scope.sketch.plane?.origin[2] ?? 0;
  if (ox + sk.maxU <= min[0] + 1e-6 || ox + sk.minU >= max[0] - 1e-6 || oy + sk.maxV <= min[1] + 1e-6 || oy + sk.minV >= max[1] - 1e-6) {
    return false;
  }
  return oz < max[2] - 1e-6 && oz + scope.height > min[2] + 1e-6;
}

function independentExtrudeJoinFields(ctx: Ctx, v: Values | undefined): Field[] {
  const selected = v?.op;
  const pinned = explicitExtrudeJoin(selected);
  const evidence = v && currentExtrudeJoin(ctx, v);
  if (!pinned && !evidence && !canUseLegacyExtrudeJoin(ctx, v)) return [];
  const options = [{ value: 'new', label: 'New body' }];
  if (evidence) {
    const { nodes } = ctx.doc, root = rootOf(nodes, evidence.targetRef.node);
    const name = ctx.extrudeJoinLooks?.nameOf?.(evidence.target) ?? evidence.looks?.[lookKey(nodes, evidence.target)]?.name
      ?? featureLabel(nodes[root], root, nodes);
    options.push({ value: `join:${evidence.targetKey}`, label: `Join to ${name}` });
  }
  if (pinned && !options.some(option => option.value === selected)) options.push({ value: selected, label: 'Selected body unavailable' });
  return [{ key: 'op', label: 'Operation', kind: 'choice', options, when: values => values.depth !== 'to-face' || explicitExtrudeJoin(values.op) }];
}

const supportsExtrudeDirection = (v: Values) => v.depth !== 'to-face' && !(v.op === 'cut' && v.depth === 'through') && !isLegacySingleRegion(v);

export const extrudeCommand: Command = {
  id: 'extrude', label: 'Extrude', icon: 'cad-extrude', shortcut: 'E', group: 'create', keywords: 'pull push pad boss cut pocket press symmetric midplane',
  hint: 'Pull a flat face or a finished sketch along its normal (one side, symmetric, or two-sided): drag the arrow or type the distance',
  available: ctx => {
    const p = extrudeProfile(ctx);
    if (p) {
      if (p.node.profile === 'text') return NO_TEXT_SKETCH;
      if (isOpenSketch(p.node)) return EXTRUDE_OPEN_SKETCH_NO;
      return ok;
    }
    const multi = multiFaceSketches(ctx);
    if (multi && multi.length >= 2) return ok;
    if (multi === null) return EXTRUDE_CURVED_FACE_NO;
    if ((ctx.selection.sketches?.length ?? 0) > 1) return EXTRUDE_MULTI_SKETCH_NO;
    if (faceSketch(ctx) === null) return EXTRUDE_CURVED_FACE_NO;
    return EXTRUDE_NO_PROFILE_NO;
  },
  fields: (ctx, values) => {
    const multi = multiFaceSketches(ctx);
    const p = multi ? null : extrudeProfile(ctx);
    const baseObj = p ? baseOf(ctx, p.node) : null;
    const base = !!baseObj || Boolean(multi && multi.length >= 2);
    const legacyJoin = !base ? independentExtrudeJoinFields(ctx, values) : [];
    const inferredTarget = !base && legacyJoin.length === 0 && p ? overlappingSolidOf(ctx, p.node) : null;
    const hasOp = base || !!inferredTarget;
    const allowNegativeDistance = (!values?.direction || values.direction === 'one-side') && values?.op !== 'cut';
    const fields: Field[] = [
      { key: 'direction', label: 'Direction', kind: 'choice', options: DIRECTION_OPTIONS, when: supportsExtrudeDirection },
      { key: 'h', label: 'Distance', kind: 'mm', ...(allowNegativeDistance ? {} : { min: 0.1 }), when: fixedExtrudeDepth },
      { key: 'h2', label: 'Distance 2', kind: 'mm', min: 0.1, when: v => supportsExtrudeDirection(v) && v.direction === 'two-sided' },
      { key: 'from', label: 'Start offset', kind: 'mm', step: 1, when: supportsExtrudeDirection },
      { key: 'draft', label: 'Draft', kind: 'deg', min: -60, max: 60, step: 1, when: v => v.depth !== 'to-face' && !isLegacySingleRegion(v) },
      ...opFields(hasOp).map(field => ({ ...field, when: (v: Values) => v.depth !== 'to-face' && !isLegacySingleRegion(v) })),
      ...legacyJoin,
    ];
    if (p && !p.fresh && p.node.regions?.length) {
      const picked = ctx.selection.profileRegions;
      const pickedMulti = picked?.sketch === p.index && picked.indices.length > 1
        ? [...new Set(picked.indices.filter(i => Number.isSafeInteger(i) && i >= 0))].sort((a, b) => a - b)
        : null;
      const valueMulti = values ? regionValues(values) : null;
      const multi = valueMulti && valueMulti.length > 1 && valueMulti.every(Number.isSafeInteger)
        ? valueMulti
        : pickedMulti && pickedMulti.length > 1
          ? pickedMulti
          : null;
      fields.unshift({ key: 'region', label: 'Region', kind: 'choice',
        options: [
          ...(hasRegionExtrude(ctx, p.index) ? [{ value: '', label: 'Choose a region' }] : []),
          { value: 'all', label: 'All regions' },
          ...(multi ? [{ value: multi.join(','), label: `Selected regions (${multi.map(i => i + 1).join(', ')})` }] : []),
          ...Array.from({ length: p.node.regions.length + 1 }, (_, i) => ({ value: String(i), label: `Region ${i + 1}` }))] });
    }
    if (base || (inferredTarget && values?.op === 'cut')) {
      fields.push({ key: 'depth', label: 'Depth', kind: 'choice', options: EXTRUDE_DEPTH_THROUGH_OPTIONS, when: v => v.op === 'cut' && !isLegacySingleRegion(v) });
    } else if (canExtrudeToFace(ctx, p) && !explicitExtrudeJoin(values?.op)) {
      fields.push({ key: 'depth', label: 'Depth', kind: 'choice', options: EXTRUDE_DEPTH_TO_FACE_OPTIONS });
    }
    return fields;
  },
  defaults: (ctx): Values => {
    const multi = multiFaceSketches(ctx);
    if (multi && multi.length >= 2) {
      return { direction: 'one-side', h: 8, h2: 4, from: 0, draft: 0, op: 'join', depth: 'distance' };
    }
    const p = extrudeProfile(ctx), picked = ctx.selection.profileRegions;
    const pickedIndices = p && picked?.sketch === p.index && picked.indices.length
      ? [...new Set(picked.indices.filter(i => Number.isSafeInteger(i) && i >= 0))].sort((a, b) => a - b)
      : [];
    const region = pickedIndices.length > 1
      ? pickedIndices.join(',')
      : pickedIndices.length === 1
        ? String(pickedIndices[0])
        : p && hasRegionExtrude(ctx, p.index) ? '' : 'all';
    const baseObj = p ? baseOf(ctx, p.node) : null;
    const legacyJoinActive = !baseObj && (canUseLegacyExtrudeJoin(ctx) || Boolean(ctx.extrudeJoin));
    const inferredTarget = !baseObj && !legacyJoinActive && p ? overlappingSolidOf(ctx, p.node) : null;
    const opDefaults: Values = baseObj
      ? { op: isFacePocketSketch(ctx, p!, baseObj) ? 'cut' : 'join', depth: 'distance' }
      : inferredTarget
        ? { op: 'new', depth: 'distance' }
        : legacyJoinActive || (!ctx.extrudeJoinLooks && isIndependentExtrudeJoinProfile(ctx))
          ? { op: 'new' }
          : {};
    return { direction: 'one-side', h: 8, h2: 4, from: 0, draft: 0, ...(p && !p.fresh && p.node.regions?.length ? { region } : {}), ...(canExtrudeToFace(ctx, p) ? { depth: 'distance' } : {}),
      ...opDefaults };
  },
  derive: (_ctx, v, changed) => {
    const regionChanged = changed.includes('region');
    if (!regionChanged && (!changed.includes('depth') || (v.endBody === undefined && v.endFace === undefined))) return v;
    const next = { ...v };
    if (regionChanged && regionValues(next) !== null && next.depth !== undefined) next.depth = 'distance';
    delete next.endBody;
    delete next.endFace;
    return next;
  },
  steps: (ctx, v) => {
    const multi = multiFaceSketches(ctx);
    if (multi && multi.length >= 2) {
      return [{ label: 'Profile', text: `${multi.length} picked faces`, done: true }];
    }
    const p = extrudeProfile(ctx);
    let text = 'pick a flat face or a finished sketch';
    if (p?.fresh) text = 'the picked face';
    else if (p) {
      text = `Sketch ${p.index + 1}`;
      const selected = regionValues(v);
      if (selected && selected.length > 1 && selected.every(Number.isSafeInteger)) text += ` · Regions ${selected.map(i => i + 1).join(', ')}`;
      else if (selected && selected.length === 1 && Number.isSafeInteger(selected[0])) text += ` · Region ${selected[0] + 1}`;
      else if (selected !== null) text += ' · Choose a region';
      else if (p.node.regions?.length) text += ` · all ${p.node.regions.length + 1} regions`;
    }
    const steps = [{ label: 'Profile', text, done: !!p }];
    if (p && v.op === 'cut' && v.depth === 'through' && !persistThroughCut(ctx, p.node, Number(v.draft))) {
      steps.push({ label: 'Depth', text: 'Fixed at this depth after Apply', done: false });
    }
    if (v.depth === 'to-face') {
      const target = extrudeEndFaceTarget(ctx, v);
      steps.push({ label: 'End face', text: target?.face ?? 'Pick an opposing parallel planar face', done: !!target });
    }
    return steps;
  },
  onPick: (ctx, v, hit) => {
    if (v.depth !== 'to-face' || !canExtrudeToFace(ctx, extrudeProfile(ctx))) return null;
    const next = hit.face && extrudeEndFaceValues(ctx, v, hit.face);
    return next ?? { error: 'Pick one original planar face of a current solid.' };
  },
  build: (ctx, v) => {
    const multi = multiFaceSketches(ctx);
    if (multi && multi.length >= 2) {
      const cut = v.op === 'cut', through = cut && v.depth === 'through';
      const height = Number(v.h), draft = Number(v.draft);
      const from = v.from === undefined ? 0 : Number(v.from);
      if (!Number.isFinite(from)) throw refusal('VALUE', 'Start offset must be a finite number.');
      if (!through && (!Number.isFinite(height) || Math.abs(height) <= 1e-6)) {
        throw refusal('VALUE', 'Extrude Distance must be a non-zero number.');
      }
      if (cut && !through && height <= 0) throw refusal('VALUE', 'Cut Distance must be greater than 0 mm.');
      const direction = !through && v.direction !== undefined ? String(v.direction) : 'one-side';
      if (direction !== 'one-side' && direction !== 'symmetric' && direction !== 'two-sided') {
        throw refusal('VALUE', 'Extrude Direction must be one-side, symmetric, or two-sided.');
      }
      let extrudeHeight = height;
      let extrudeFrom = from;
      if (direction === 'symmetric') {
        if (!Number.isFinite(height) || height <= 0) throw refusal('VALUE', 'Symmetric Extrude Distance must be greater than 0 mm.');
        extrudeFrom = from - height / 2;
      } else if (direction === 'two-sided') {
        const h2 = v.h2 === undefined ? 4 : Number(v.h2);
        if (!Number.isFinite(height) || height <= 0) throw refusal('VALUE', 'Two-sided Extrude Distance must be greater than 0 mm.');
        if (!Number.isFinite(h2) || h2 <= 0) throw refusal('VALUE', 'Two-sided Extrude Distance 2 must be greater than 0 mm.');
        extrudeFrom = from - h2;
        extrudeHeight = height + h2;
      }
      let doc = ctx.doc;
      const currentRefByBody = new Map<number, BodyRef>();
      for (const entry of multi) {
        if (!currentRefByBody.has(entry.bodyIndex)) {
          const body = ctx.bodies[entry.bodyIndex];
          if (body) currentRefByBody.set(entry.bodyIndex, refOf(body));
        }
      }
      for (const entry of multi) {
        const sketchIdx = doc.nodes.length;
        doc = withNode(doc, entry.node);
        const currentBase = currentRefByBody.get(entry.bodyIndex) ?? null;
        const faceHeight = through && currentBase
          ? throughDepth(ctx, entry.node, { ref: currentBase, index: entry.bodyIndex }, -1)
          : height;
        let node: ModelNode;
        if (cut) {
          if (direction === 'symmetric' || direction === 'two-sided') {
            node = { kind: 'extrude', sketch: sketchIdx, height: extrudeHeight, ...(extrudeFrom ? { from: extrudeFrom } : {}), ...(draft ? { draft } : {}) };
          } else {
            node = draft
              ? { kind: 'extrude', sketch: sketchIdx, height: -faceHeight, ...(from ? { from: -from } : {}), draft }
              : { kind: 'extrude', sketch: sketchIdx, height: faceHeight, from: -from - faceHeight };
          }
        } else {
          node = { kind: 'extrude', sketch: sketchIdx, height: extrudeHeight, ...(extrudeFrom ? { from: extrudeFrom } : {}), ...(draft ? { draft } : {}) };
        }
        doc = withNode(doc, node);
        if (currentBase && (v.op === 'join' || v.op === 'cut' || v.op === 'intersect')) {
          doc = combine(doc, currentBase, v.op, ctx.preview);
          currentRefByBody.set(entry.bodyIndex, { node: doc.nodes.length - 1, side: 'solid' });
        }
      }
      return doc;
    }
    const join = explicitExtrudeJoin(v.op) ? currentExtrudeJoin(ctx, v) : null;
    if (explicitExtrudeJoin(v.op) && (!join || v.op !== `join:${join.targetKey}`)) {
      throw refusal('BAD_REFERENCE', 'The selected body needs a verified overlap at this distance. Choose New body or restore the overlap.');
    }
    const p0 = extrudeProfile(ctx);
    const picked = ctx.selection.profileRegions;
    let selectedRegions = regionValues(v);
    if (selectedRegions === null && v.region === undefined && p0 && !p0.fresh && picked?.sketch === p0.index && picked.indices.length > 1) {
      selectedRegions = [...new Set(picked.indices.filter(i => Number.isSafeInteger(i) && i >= 0))].sort((a, b) => a - b);
    }
    if (selectedRegions !== null && selectedRegions.some(r => !Number.isSafeInteger(r))) {
      throw refusal('BAD_REFERENCE', 'Select one or more valid regions of a finished sketch.');
    }
    if (selectedRegions !== null && selectedRegions.length === 1) {
      const region = selectedRegions[0];
      if (!p0 || p0.fresh) throw refusal('BAD_REFERENCE', 'Select one region of a finished sketch.');
      const wantsAdvancedOp = (v.op !== undefined && v.op !== 'new') || Number(v.draft) !== 0 || (v.from !== undefined && Number(v.from) !== 0) || (v.direction !== undefined && v.direction !== 'one-side');
      if (!wantsAdvancedOp) {
        try {
          return withNode(ctx.doc, captureExtrudeRegion(ctx.doc.nodes, p0.index, region, ctx.doc.parameters, Number(v.h)));
        } catch {
          // Non-rectangle or untagged single region: fall through to atomic `extrude` with `region`.
        }
      }
    }
    if (v.depth === 'to-face') {
      const profile = extrudeProfile(ctx);
      if (!profile || !canExtrudeToFace(ctx, profile) || (v.op !== undefined && v.op !== 'new')) throw refusal('VALUE', 'Extrude to face needs a supported finished profile and a new body.');
      const target = extrudeEndFaceTarget(ctx, v);
      if (!target) throw refusal('BAD_REFERENCE', 'Pick one original planar face of a current solid.');
      return withNode(ctx.doc, { kind: 'face-end-extrude', sketch: profile.index, target });
    }
    const selected = extrudeProfile(ctx)!, p = selected.fresh ? { ...selected, node: nativeExtrudeFace(ctx, selected.node) } : selected;
    const cut = v.op === 'cut', through = cut && v.depth === 'through';
    const base = baseOf(ctx, p.node);
    const target = base ?? overlappingSolidOf(ctx, p.node);
    const cutSign = extrudeCutSign(ctx, p.node, target, !!base);
    const targetPlaneBounds = through && !base && target
      ? projectBoundsToPlane(ctx.bodies[target.index].mesh.bounds, planeAxes(p.node))
      : null;
    const midplaneThrough = !!targetPlaneBounds && targetPlaneBounds.minW < -1e-4 && targetPlaneBounds.maxW > 1e-4;
    const height = through ? throughDepth(ctx, p.node, target, cutSign) : Number(v.h), draft = Number(v.draft);
    const from = v.from === undefined ? 0 : Number(v.from);
    if (!Number.isFinite(from)) throw refusal('VALUE', 'Start offset must be a finite number.');
    if (cut && (!Number.isFinite(height) || height <= 0)) throw refusal('VALUE', 'Cut Distance must be greater than 0 mm.');
    const direction = !through && v.direction !== undefined ? String(v.direction) : 'one-side';
    if (direction !== 'one-side' && direction !== 'symmetric' && direction !== 'two-sided') {
      throw refusal('VALUE', 'Extrude Direction must be one-side, symmetric, or two-sided.');
    }
    let extrudeHeight = height;
    let extrudeFrom = from;
    if (direction === 'symmetric') {
      if (!Number.isFinite(height) || height <= 0) throw refusal('VALUE', 'Symmetric Extrude Distance must be greater than 0 mm.');
      extrudeFrom = from - height / 2;
    } else if (direction === 'two-sided') {
      const h2 = v.h2 === undefined ? 4 : Number(v.h2);
      if (!Number.isFinite(height) || height <= 0) throw refusal('VALUE', 'Two-sided Extrude Distance must be greater than 0 mm.');
      if (!Number.isFinite(h2) || h2 <= 0) throw refusal('VALUE', 'Two-sided Extrude Distance 2 must be greater than 0 mm.');
      extrudeFrom = from - h2;
      extrudeHeight = height + h2;
    }
    const persistentThrough = through && !!base && persistThroughCut(ctx, p.node, draft);
    const doc = p.fresh ? withNode(ctx.doc, p.node) : ctx.doc;
    const regionFields = selectedRegions !== null
      ? (selectedRegions.length === 1 ? { region: selectedRegions[0] } : { regions: selectedRegions })
      : {};
    const targetRef = join?.targetRef ?? target?.ref ?? null;
    const resolvedOp: 'join' | 'cut' | 'intersect' | undefined = join
      ? 'join'
      : v.op === 'join' || v.op === 'cut' || v.op === 'intersect'
        ? v.op
        : undefined;
    const atomicBoolFields = selectedRegions !== null && targetRef && resolvedOp
      ? { op: resolvedOp, target: targetRef }
      : {};
    // A cut goes into the target body (down from a host face, along `cutSign * normal`, or symmetrically/through-both-sides).
    let node: ModelNode;
    if (cut) {
      if (midplaneThrough && targetPlaneBounds) {
        const lo = Math.floor(targetPlaneBounds.minW) - 1, hi = Math.ceil(targetPlaneBounds.maxW) + 1;
        node = { kind: 'extrude', sketch: p.index, ...regionFields, height: hi - lo, from: lo, ...(draft ? { draft } : {}), ...atomicBoolFields };
      } else if (direction === 'symmetric' || direction === 'two-sided') {
        node = { kind: 'extrude', sketch: p.index, ...regionFields, height: extrudeHeight, ...(extrudeFrom ? { from: extrudeFrom } : {}), ...(draft ? { draft } : {}), ...atomicBoolFields };
      } else if (cutSign > 0) {
        node = { kind: 'extrude', sketch: p.index, ...regionFields, height, ...(from ? { from } : {}), ...(draft ? { draft } : {}), ...atomicBoolFields };
      } else {
        node = draft
          ? { kind: 'extrude', sketch: p.index, ...regionFields, height: -height, ...(from ? { from: -from } : {}), draft, ...atomicBoolFields }
          : { kind: 'extrude', sketch: p.index, ...regionFields, height, from: -from - height, ...(persistentThrough ? { cutDepth: 'through' } : {}), ...atomicBoolFields };
      }
    } else {
      node = { kind: 'extrude', sketch: p.index, ...regionFields, height: extrudeHeight, ...(extrudeFrom ? { from: extrudeFrom } : {}), ...(draft ? { draft } : {}), ...atomicBoolFields };
    }
    if (selectedRegions !== null) {
      return withNode(doc, node);
    }
    return combine(withNode(doc, node), targetRef, join ? 'join' : v.op, ctx.preview);
  },
  // The distance: an arrow from the profile's middle along the normal (into the body for a cut).
  handles: (ctx, v) => {
    if (!fixedExtrudeDepth(v)) return [];
    const multi = multiFaceSketches(ctx);
    if (multi && multi.length >= 2) {
      const primary = multi[0].node;
      const h = Number(v.h);
      let c: Vec3;
      try {
        c = toWorld(planeOf(primary), profileMiddle(primary, ctx.doc.parameters));
      } catch { return []; }
      const n = planeOf(primary).normal;
      const sign = v.op === 'cut' ? -1 : 1;
      const from = Number.isFinite(Number(v.from)) ? Number(v.from) : 0;
      if (v.direction === 'symmetric') {
        const tip = from + h / 2;
        return [{ key: 'h', at: [c[0] + n[0] * tip, c[1] + n[1] * tip, c[2] + n[2] * tip], dir: [n[0] || 0, n[1] || 0, n[2] || 0], scale: 2, min: 0.1 }];
      }
      if (v.direction === 'two-sided') {
        const h2 = v.h2 === undefined ? 4 : Number(v.h2);
        const tip1 = from + h, tip2 = from - h2;
        return [
          { key: 'h', at: [c[0] + n[0] * tip1, c[1] + n[1] * tip1, c[2] + n[2] * tip1], dir: [n[0] || 0, n[1] || 0, n[2] || 0], min: 0.1 },
          { key: 'h2', at: [c[0] + n[0] * tip2, c[1] + n[1] * tip2, c[2] + n[2] * tip2], dir: [(-n[0]) || 0, (-n[1]) || 0, (-n[2]) || 0], min: 0.1 },
        ];
      }
      const tipDist = sign * from + sign * h;
      const canFlip = (v.op === 'join' || v.op === 'cut') && from === 0;
      return [{
        key: 'h',
        at: [c[0] + n[0] * tipDist, c[1] + n[1] * tipDist, c[2] + n[2] * tipDist],
        dir: [(n[0] * sign) || 0, (n[1] * sign) || 0, (n[2] * sign) || 0],
        min: canFlip || v.op !== 'cut' ? -10000 : 0.1,
        ...(canFlip ? { flipOnZero: { key: 'op', normal: String(v.op), flipped: v.op === 'cut' ? 'join' : 'cut', minAbs: 0.1 } } : {}),
      }];
    }
    const p = extrudeProfile(ctx); if (!p) return [];
    const selectedRegions = regionValues(v), h = Number(v.h);
    const singleLegacy = isLegacySingleRegion(v);
    let profile = p.node, c: Vec3;
    try {
      if (selectedRegions !== null && selectedRegions.length > 0 && Number.isSafeInteger(selectedRegions[0])) {
        profile = extractSketchRegionNode(ctx.doc.nodes[p.index], p.node, selectedRegions[0], ctx.doc.parameters);
      }
      c = toWorld(planeOf(profile), profileMiddle(profile, ctx.doc.parameters));
    } catch { return []; }
    const n = planeOf(profile).normal;
    const base = baseOf(ctx, p.node);
    const target = base ?? overlappingSolidOf(ctx, p.node);
    const cutSign = extrudeCutSign(ctx, p.node, target, !!base);
    const sign = !singleLegacy && v.op === 'cut' ? cutSign : 1;
    const from = !singleLegacy && Number.isFinite(Number(v.from)) ? Number(v.from) : 0;
    if (!singleLegacy && v.direction === 'symmetric') {
      const tip = from + h / 2;
      return [{
        key: 'h',
        at: [c[0] + n[0] * tip, c[1] + n[1] * tip, c[2] + n[2] * tip],
        dir: [n[0] || 0, n[1] || 0, n[2] || 0],
        scale: 2,
        min: 0.1,
      }];
    }
    if (!singleLegacy && v.direction === 'two-sided') {
      const h2 = v.h2 === undefined ? 4 : Number(v.h2);
      const tip1 = from + h, tip2 = from - h2;
      return [
        {
          key: 'h',
          at: [c[0] + n[0] * tip1, c[1] + n[1] * tip1, c[2] + n[2] * tip1],
          dir: [n[0] || 0, n[1] || 0, n[2] || 0],
          min: 0.1,
        },
        {
          key: 'h2',
          at: [c[0] + n[0] * tip2, c[1] + n[1] * tip2, c[2] + n[2] * tip2],
          dir: [(-n[0]) || 0, (-n[1]) || 0, (-n[2]) || 0],
          min: 0.1,
        },
      ];
    }
    const tipDist = sign * from + sign * h;
    const canFlip = !singleLegacy && !!target && (v.op === 'join' || v.op === 'cut') && from === 0;
    return [{
      key: 'h',
      at: [c[0] + n[0] * tipDist, c[1] + n[1] * tipDist, c[2] + n[2] * tipDist],
      dir: [(n[0] * sign) || 0, (n[1] * sign) || 0, (n[2] * sign) || 0],
      min: canFlip || v.op !== 'cut' ? -10000 : 0.1,
      ...(canFlip ? { flipOnZero: { key: 'op', normal: String(v.op), flipped: v.op === 'cut' ? 'join' : 'cut', minAbs: 0.1 } } : {}),
    }];
  },
};

/** Build the exact shared composition, optionally retaining the IDs of an existing history step. */
export function buildNativeOffsetFace(ctx: Ctx, distance: number, ids?: readonly string[]): StudioDoc {
  const profile = resolveNativeOffsetFace(ctx);
  validateNativeOffsetDistance(profile, distance);
  const doc = withNode(ctx.doc, structuredClone(profile.sketch)), index = doc.nodes.length - 1;
  let candidate = extrudeCommand.build!({ ...ctx, doc, selection: { sketches: [index], faces: [], edges: [], bodies: [] }, direct: [] },
    { h: Math.abs(distance), draft: 0, op: distance > 0 ? 'join' : 'cut', depth: 'distance' });
  if (ids) {
    const base = ctx.doc.nodes.length;
    const nodes = candidate.nodes.map((node, i) => i < base ? node : { ...node, id: ids[i - base] });
    candidate = prefixDoc({ ...candidate, nodes, nextId: ctx.doc.nextId }, nodes.length);
  }
  validateNativeOffsetResult(ctx, candidate, profile, distance);
  return candidate;
}

/** The direct recipe uses a signed modeling distance and never emits an unchanged feature. */
export function checkDirectOffsetDistance(distance: number): void {
  if (!Number.isFinite(distance) || distance === 0 || Math.abs(distance) > CadNumericPolicy.coordinateAbs)
    throw refusal('VALUE', 'Offset face needs a nonzero signed distance within ±10000 mm.');
}

function offsetPlaneAvailable(ctx: Ctx): boolean {
  const pick = ctx.selection.faces[0], body = pick && ctx.bodies[pick.body], ref = body?.ref;
  const node = ref && ctx.doc.nodes[ref.node], face = body?.mesh.faces[pick.face];
  if (!node || !face?.exact || ref.side !== 'solid' || isExactCylinderFaceEditChain(ctx.doc.nodes, ref.node)) return false;
  if (node.kind === 'thicken' && node.mode === 'exact-cylinder')
    return face.exact.kind === 'plane' && !!exactSemicylinderCapSource(ctx.doc.nodes, ref.node, ctx.doc.parameters)?.faces.includes(face.name);
  if (node.kind === 'sweep-curve')
    return face.exact.kind === 'plane' && !!sweepOffsetPlaneSource(ctx.doc.nodes, ref.node, face.name);
  return node.kind === 'draft' || (node.kind === 'offset-face' && !isBoredPlateOffsetSource(ctx.doc.nodes, ref.node) &&
    !isBoxCapOffsetSource(ctx.doc.nodes, ref.node)) || (node.kind === 'extrude' &&
    (!!node.draft || (face.nativeAxisPlane?.axis !== 'z' &&
      (isStraightHexagonalExtrusion(ctx.doc.nodes, node) || isStraightPolygonOffsetSource(ctx.doc.nodes, node)))));
}

/** Display the selected original face and its outward world normal, not the signed movement. */
export function offsetFaceDescription(ctx: Ctx, fallback = ''): string {
  const pick = ctx.selection.faces.length === 1 ? ctx.selection.faces[0] : undefined;
  const face = pick && ctx.bodies[pick.body]?.mesh.faces[pick.face];
  if (!face) return fallback;
  if (face.exact?.kind === 'cylinder') return face.nativeBoreDiameter !== undefined ? 'Cylindrical bore · Radial' : 'Cylindrical wall · Radial';
  const end = offsetFaceEndLabel(face.name), normal = face.normal;
  const axis = normal.findIndex((n, i) => Math.abs(Math.abs(n) - 1) < 1e-9 && normal.every((v, j) => i === j || Math.abs(v) < 1e-9));
  const direction = axis >= 0 ? `${normal[axis] > 0 ? '+' : '−'}${'XYZ'[axis]}` : `[${normal.map(n => Number(n.toFixed(6))).join(', ')}]`;
  return `${end ? end + ' · ' : ''}${face.name} · Outward ${direction}`;
}

function isBaseFeatureOffsetChain(nodes: readonly { kind?: string; parent?: { node: number } }[], index: number): boolean {
  let cursor = nodes[index];
  const seen = new Set<number>();
  let idx = index;
  while (cursor?.kind === 'offset-face' && cursor.parent && !seen.has(idx)) {
    seen.add(idx);
    idx = cursor.parent.node;
    cursor = nodes[idx];
  }
  return cursor?.kind === 'base-feature';
}

function isDerivedOffsetChain(nodes: readonly { kind?: string; parent?: { node: number } }[], index: number): boolean {
  let cursor = nodes[index];
  const seen = new Set<number>();
  let idx = index;
  while (cursor?.kind === 'offset-face' && cursor.parent && !seen.has(idx)) {
    seen.add(idx);
    idx = cursor.parent.node;
    cursor = nodes[idx];
  }
  return cursor?.kind === 'split-line' || cursor?.kind === 'split-face' || cursor?.kind === 'split' || cursor?.kind === 'shell';
}

/** Move an admitted native face along its signed normal. */
export const offsetFaceCommand: Command = {
  id: 'offset-face', label: 'Offset face', icon: 'cad-extrude', group: 'modify', keywords: 'move face push pull offset direct edit press',
  hint: 'Move a supported planar face, cylinder wall or through-bore wall. Drag or enter a signed distance.',
  available: ctx => {
    const selection = ctx.selection;
    if (selection.faces.length !== 1 || selection.edges.length || selection.bodies.length || selection.sketches?.length || selection.vertices?.length || ctx.direct?.length) return OFFSET_FACE_UNSUPPORTED_NO;
    const picked = selection.faces[0], body = ctx.bodies[picked.body], face = body?.mesh.faces[picked.face];
    if (!Number.isInteger(picked.body) || !Number.isInteger(picked.face) || !body || !face || face.facet || !face.name) return OFFSET_FACE_UNSUPPORTED_NO;
    const ref = body.ref, source = ref && ctx.doc.nodes[ref.node];
    const bore = ref?.side === 'solid' && exactSemicylinderRadialBoreSource(ctx.doc.nodes, ref.node, ctx.doc.parameters);
    let exactWall = !!bore && face.name === bore.wallFace && face.exact?.kind === 'cylinder';
    if (bore && !exactWall) return OFFSET_FACE_BORE_WALL_NO;
    if (source?.kind === 'thicken' && source.mode === 'exact-cylinder') {
      const caps = ref?.side === 'solid' && exactSemicylinderCapSource(ctx.doc.nodes, ref.node, ctx.doc.parameters);
      const exact = face.exact;
      exactWall = !!caps && exact?.kind === 'cylinder' && caps.skins.includes(face.name);
      const axial = caps && exact?.kind === 'plane' && caps.faces.includes(face.name);
      if (!exactWall && !axial) return OFFSET_FACE_SEMICYLINDER_NO;
    }
    if (ref && isExactCylinderFaceEditChain(ctx.doc.nodes, ref.node)) {
      const second = exactSemicylinderSecondOffset(ctx.doc.nodes, ref.node, ctx.doc.parameters, face.name);
      const replaced = exactSemicylinderWallAfterReplacement(ctx.doc.nodes, ref.node, ctx.doc.parameters, face.name);
      const expected = replaced ? 'cylinder' : second?.nextKind;
      if (ref.side !== 'solid' || !expected || face.exact?.kind !== expected)
        return OFFSET_FACE_PAIR_NO;
      exactWall = expected === 'cylinder';
    }
    const baseFeatureBacked = ref?.side === 'solid' && isBaseFeatureOffsetChain(ctx.doc.nodes, ref.node);
    const derivedBacked = ref?.side === 'solid' && isDerivedOffsetChain(ctx.doc.nodes, ref.node);
    const cylinder = face.exact?.kind === 'cylinder' && body.ref?.side === 'solid'
      && (exactWall || isCylinderReplacementSource(ctx.doc.nodes, body.ref.node) || isBoredPlateHole(ctx.doc.nodes, body.ref.node)
        || isAnnularReplacementSource(ctx.doc.nodes, body.ref.node) || baseFeatureBacked || derivedBacked);
    if (!cylinder && face.kind !== 'plane' && face.exact?.kind !== 'plane') return OFFSET_FACE_UNSUPPORTED_NO;
    let matches = 0;
    for (const candidate of ctx.bodies) if (candidate.key === body.key) matches++;
    if (matches !== 1) return OFFSET_FACE_UNSUPPORTED_NO;
    try {
      if (resolveDirectOffsetFace(ctx)) return ok;
      resolveNativeOffsetFace(ctx);
      return ok;
    } catch (error) {
      const msg = error instanceof Error ? error.message.replace(/^\[[A-Z0-9_]+\]\s*/, '') : OFFSET_FACE_UNSUPPORTED_NO.reason;
      return no(msg || OFFSET_FACE_UNSUPPORTED_NO.reason);
    }
  },
  fields: ctx => offsetFields(offsetPlaneAvailable(ctx)),
  defaults: ctx => {
    const pick = ctx.selection.faces[0], ref = pick && ctx.bodies[pick.body]?.ref;
    const bore = ref && exactSemicylinderRadialBoreSource(ctx.doc.nodes, ref.node, ctx.doc.parameters);
    return { d: bore ? 1 : 2, ...(offsetPlaneAvailable(ctx) ? { offsetMode: 'distance' } : {}) };
  },
  derive: resetOffsetPlane,
  steps: (ctx, v) => [{ label: 'Face', text: offsetFaceDescription(ctx), done: true }, ...(v.offsetMode === 'to-plane' ? [offsetPlaneStep(v)] : [{ label: 'Move', text: Number(v.d) > 0 ? `${v.d} mm out (material added)` : Number(v.d) < 0 ? `${-Number(v.d)} mm in (material taken off)` : 'give it a distance (out +, in −)', done: Number(v.d) !== 0 }])],
  onPick: (ctx, values, hit) => {
    const pick = ctx.selection.faces[0];
    return pickOffsetPlane(ctx, values, hit.face, pick && ctx.bodies[pick.body]?.ref, ctx.doc.nodes.length);
  },
  build: (ctx, v) => {
    const d = Number(v.d), direct = resolveDirectOffsetFace(ctx);
    if (v.offsetMode === 'to-plane') {
      if (!direct?.allowsPlane) throw refusal('VALUE', 'Offset face: the selected face does not support moving to a reference plane.');
      const target = captureOffsetPlane(ctx, v, direct.parent, ctx.doc.nodes.length);
      return captureSignatures(withNode(ctx.doc, { kind: 'offset-face', parent: direct.parent, faces: [direct.face], target }), ctx.bodies);
    }
    if (direct) {
      checkDirectOffsetDistance(d);
      const candidate = withNode(ctx.doc, { kind: 'offset-face', parent: direct.parent, faces: [direct.face], distance: d,
        ...(direct.signature ? { sigs: { [direct.face]: direct.signature } } : {}) });
      return captureSignatures(candidate, ctx.bodies);
    }
    const candidate = buildNativeOffsetFace(ctx, d);
    const selected = ctx.selection.faces[0], face = ctx.bodies[selected.body].mesh.faces[selected.face].name;
    const terminal = candidate.nodes.at(-1);
    if (terminal?.kind !== 'union' && terminal?.kind !== 'difference') throw refusal('FACE_DISTANCE', 'The accepted Offset has no terminal operation.');
    return { ...candidate, nodes: [...candidate.nodes.slice(0, -1),
      { ...terminal, made: { command: 'offset-face', nodes: 3, values: { d, face } } }] };
  },
  handles: (ctx, values) => {
    if (values.offsetMode === 'to-plane') return [];
    try {
      const direct = resolveDirectOffsetFace(ctx);
      if (direct) return [{ key: 'd', at: direct.anchor, dir: direct.normal, step: 0.5 }];
      const profile = resolveNativeOffsetFace(ctx), plane = planeOf(profile.sketch), c = toWorld(plane, profileMiddle(profile.sketch, ctx.doc.parameters));
      return [{ key: 'd', at: [...c] as [number, number, number], dir: [...plane.normal] as [number, number, number], step: 0.5 }];
    } catch { return []; }
  },
};

/** A revolve's axis in the sketch's plane coordinates: through `o` along `d` (unit). */
export function revolveAxis(v: Values): { o: [number, number]; d: [number, number] } {
  if (v.axis === 'edge') { const d: [number, number] = [Number(v.dx), Number(v.dy)], l = Math.hypot(d[0], d[1]) || 1; return { o: [Number(v.ox), Number(v.oy)], d: [d[0] / l, d[1] / l] }; }
  const offset = Number(v.axisOffset) || 0;
  return v.axis === 'x' ? { o: [0, offset], d: [1, 0] } : { o: [offset, 0], d: [0, 1] };
}
export function pickedRevolveAxisReference(doc: StudioDoc, sketch: number, values: Values, before = doc.nodes.length) {
  if (values.axis !== 'edge' || typeof values.sourceFeature !== 'string' || typeof values.edgeName !== 'string') return;
  const source = doc.nodes.findIndex((_, i) => featureId(doc.nodes, i) === values.sourceFeature);
  return source >= 0 && source < before ? revolveAxisReference(doc, source, sketch, values.edgeName) : undefined;
}

function revolveSweepAxis(centre: Vec3, from: Vec3, axis: Vec3, planeNormal: Vec3): Vec3 {
  const rx = from[0] - centre[0], ry = from[1] - centre[1], rz = from[2] - centre[2];
  const cx = axis[1] * rz - axis[2] * ry;
  const cy = axis[2] * rx - axis[0] * rz;
  const cz = axis[0] * ry - axis[1] * rx;
  return cx * planeNormal[0] + cy * planeNormal[1] + cz * planeNormal[2] >= 0
    ? axis
    : [-axis[0], -axis[1], -axis[2]];
}

function rotatePointAboutAxis(point: Vec3, centre: Vec3, axis: Vec3, deg: number): Vec3 {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const kx = axis[0] / l, ky = axis[1] / l, kz = axis[2] / l;
  const vx = point[0] - centre[0], vy = point[1] - centre[1], vz = point[2] - centre[2];
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const d = vx * kx + vy * ky + vz * kz;
  return [
    centre[0] + vx * c + (ky * vz - kz * vy) * s + kx * d * (1 - c),
    centre[1] + vy * c + (kz * vx - kx * vz) * s + ky * d * (1 - c),
    centre[2] + vz * c + (kx * vy - ky * vx) * s + kz * d * (1 - c),
  ];
}

const CARDINAL_ANGLES = [0, Math.PI / 2, Math.PI, -Math.PI / 2] as const;

/** Exact interior cardinal extrema points of an arc segment (excluding endpoints). */
function arcInteriorExtrema(
  seg: Extract<LoopSegment, { kind: 'arc' }>,
  a: readonly [number, number],
  b: readonly [number, number],
): [number, number][] {
  const cx = Number(seg.center[0]), cy = Number(seg.center[1]);
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  if (!(r > 1e-12)) return [];
  const a0 = Math.atan2(a[1] - cy, a[0] - cx);
  let sweep = Math.atan2(b[1] - cy, b[0] - cx) - a0;
  if (seg.direction === 'ccw') {
    while (sweep <= 1e-12) sweep += 2 * Math.PI;
  } else {
    while (sweep >= -1e-12) sweep -= 2 * Math.PI;
  }
  const out: [number, number][] = [];
  for (const ang of CARDINAL_ANGLES) {
    let delta = ang - a0;
    if (seg.direction === 'ccw') {
      while (delta < 0) delta += 2 * Math.PI;
      while (delta >= 2 * Math.PI) delta -= 2 * Math.PI;
      if (delta > 1e-7 && delta < sweep - 1e-7) {
        out.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
      }
    } else {
      while (delta > 0) delta -= 2 * Math.PI;
      while (delta <= -2 * Math.PI) delta += 2 * Math.PI;
      if (delta < -1e-7 && delta > sweep + 1e-7) {
        out.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
      }
    }
  }
  return out;
}

/** Check whether `coord === bound` is a clean straight hinge edge with zero single-vertex pinches or interior contacts. */
function cleanAxialBoundary(
  outer: readonly LoopSegment[],
  holes: readonly (readonly LoopSegment[])[],
  coord: 0 | 1,
  bound: number,
  tol: number,
): number | null {
  const n = outer.length;
  if (n < 2) return null;
  const starts: [number, number][] = outer.map(s => [Number(s.start[0]), Number(s.start[1])]);
  const isAxial = new Array<boolean>(n).fill(false);
  let axisValue: number | null = null;
  for (let i = 0; i < n; i++) {
    const seg = outer[i], a = starts[i], b = starts[(i + 1) % n];
    if (
      seg.kind === 'line'
      && Math.abs(a[coord] - bound) <= tol
      && Math.abs(b[coord] - bound) <= tol
      && Math.hypot(b[0] - a[0], b[1] - a[1]) > tol
    ) {
      isAxial[i] = true;
      if (axisValue === null) axisValue = a[coord];
      else if (Math.abs(a[coord] - axisValue) > 1e-9 || Math.abs(b[coord] - axisValue) > 1e-9) return null;
    }
  }
  if (axisValue === null) return null;
  // Every vertex on the candidate axis must belong to an axial straight segment (prevents 360° point pinches).
  for (let i = 0; i < n; i++) {
    if (Math.abs(starts[i][coord] - axisValue) <= tol && !isAxial[i] && !isAxial[(i + n - 1) % n]) {
      return null;
    }
  }
  // No non-axial curve interior may touch or cross the candidate axis.
  for (let i = 0; i < n; i++) {
    if (isAxial[i]) continue;
    const seg = outer[i], a = starts[i], b = starts[(i + 1) % n];
    if (seg.kind === 'arc') {
      for (const pt of arcInteriorExtrema(seg, a, b)) {
        if (Math.abs(pt[coord] - axisValue) <= tol) return null;
      }
    } else if (seg.kind === 'nurbs') {
      const pts = sampleLoop([seg]);
      for (let k = 1; k < pts.length; k++) {
        if (Math.abs(pts[k][coord] - axisValue) <= tol) return null;
      }
    }
  }
  // No hole loop may touch the candidate axis.
  for (const hole of holes) {
    for (const pt of sampleLoop(hole)) {
      if (Math.abs(pt[coord] - axisValue) <= tol) return null;
    }
  }
  return axisValue || 0;
}

/**
 * Compute a safe non-self-intersecting default Revolve axis for a freshly extracted planar face:
 * prefers a clean straight outer boundary edge as a hinge (x = minX, x = maxX, y = minY, y = maxY),
 * falling back strictly outside `minX` for curved/circular/pinched faces.
 */
function safeFaceRevolveAxis(
  node: SketchNode,
  params?: Readonly<Record<string, number>>,
): { axis: 'x' | 'y'; axisOffset: number } {
  try {
    const outer = loopOf(node, params);
    if (!outer.length) return { axis: 'y', axisOffset: 0 };
    const pts = sampleLoop(outer);
    const n = outer.length;
    for (let i = 0; i < n; i++) {
      const seg = outer[i];
      if (seg.kind === 'arc') {
        const a: [number, number] = [Number(seg.start[0]), Number(seg.start[1])];
        const next = outer[(i + 1) % n];
        const b: [number, number] = [Number(next.start[0]), Number(next.start[1])];
        pts.push(...arcInteriorExtrema(seg, a, b));
      }
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
      return { axis: 'y', axisOffset: 0 };
    }
    const holes = node.holes ?? [];
    const tol = 1e-6;
    const leftX = cleanAxialBoundary(outer, holes, 0, minX, tol);
    if (leftX !== null) return { axis: 'y', axisOffset: leftX };
    const rightX = cleanAxialBoundary(outer, holes, 0, maxX, tol);
    if (rightX !== null) return { axis: 'y', axisOffset: rightX };
    const bottomY = cleanAxialBoundary(outer, holes, 1, minY, tol);
    if (bottomY !== null) return { axis: 'x', axisOffset: bottomY };
    const topY = cleanAxialBoundary(outer, holes, 1, maxY, tol);
    if (topY !== null) return { axis: 'x', axisOffset: topY };
    const spanX = Math.max(maxX - minX, 1);
    const pad = Math.max(1, Math.round(spanX * 0.25 * 10) / 10);
    return { axis: 'y', axisOffset: Math.round((minX - pad) * 1e4) / 1e4 || 0 };
  } catch {
    return { axis: 'y', axisOffset: 0 };
  }
}

function inferredRevolveTarget(
  ctx: Ctx,
  node: SketchNode,
  v?: Values,
  rawSource?: ModelNode,
): { ref: BodyRef; index: number } | null {
  if (node.on || !ctx.bodies.length) return null;
  const selectedRegions = node.regions?.length && v ? regionValues(v) : null;
  let activeNode = node;
  if (selectedRegions !== null && selectedRegions.length === 1 && Number.isSafeInteger(selectedRegions[0])) {
    try {
      activeNode = extractSketchRegionNode(rawSource, node, selectedRegions[0], ctx.doc.parameters);
    } catch {
      return null;
    }
  }
  const direct = overlappingSolidOf(ctx, activeNode);
  try {
    const resolved = resolveSketchDims(activeNode, ctx.doc.parameters);
    const pts2d: [number, number][] = [];
    pushSampledLoopWithArcExtrema(loopOf(resolved, ctx.doc.parameters), pts2d);
    if (resolved.regions?.length) {
      for (const reg of resolved.regions) pushSampledLoopWithArcExtrema(reg, pts2d);
    }
    if (!pts2d.length) return direct;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const [u, pv] of pts2d) {
      if (!Number.isFinite(u) || !Number.isFinite(pv)) continue;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (pv < minV) minV = pv;
      if (pv > maxV) maxV = pv;
    }
    if (!Number.isFinite(minU) || !Number.isFinite(maxU) || !Number.isFinite(minV) || !Number.isFinite(maxV)) return direct;
    const plane = planeOf(activeNode);
    const ax = revolveAxis(v ?? { axis: 'y', axisOffset: 0 });
    const centre = toWorld(plane, ax.o);
    const tip = toWorld(plane, [ax.o[0] + ax.d[0], ax.o[1] + ax.d[1]]);
    const worldAxis: Vec3 = [tip[0] - centre[0], tip[1] - centre[1], tip[2] - centre[2]];
    const cornersWorld: Vec3[] = [
      toWorld(plane, [minU, minV]),
      toWorld(plane, [maxU, minV]),
      toWorld(plane, [maxU, maxV]),
      toWorld(plane, [minU, maxV]),
      toWorld(plane, [(minU + maxU) * 0.5, (minV + maxV) * 0.5]),
    ];
    const deg = v && Number.isFinite(Number(v.deg)) ? Math.min(360, Math.max(0, Number(v.deg))) : 360;
    const deg2 = v && Number.isFinite(Number(v.deg2)) ? Math.min(360, Math.max(0, Number(v.deg2))) : 90;
    const dir = String(v?.direction ?? 'one-side');
    const angles: number[] = [];
    if (!v || deg >= 360) {
      for (let k = 0; k < 24; k++) angles.push(k * 15);
    } else if (dir === 'symmetric') {
      const steps = 16;
      for (let k = 0; k <= steps; k++) angles.push(-deg * 0.5 + (deg * k) / steps);
    } else if (dir === 'two-sided') {
      const span = Math.min(360, deg + deg2);
      const steps = 16;
      for (let k = 0; k <= steps; k++) {
        angles.push(-deg2 + (span * k) / steps);
        angles.push(-deg + (span * k) / steps);
      }
    } else {
      const steps = 16;
      for (let k = 0; k <= steps; k++) {
        const a = (deg * k) / steps;
        angles.push(a, -a);
      }
    }
    let rMin0 = Infinity, rMin1 = Infinity, rMin2 = Infinity;
    let rMax0 = -Infinity, rMax1 = -Infinity, rMax2 = -Infinity;
    for (const cw of cornersWorld) {
      for (const ang of angles) {
        const p = rotatePointAboutAxis(cw, centre, worldAxis, ang);
        if (p[0] < rMin0) rMin0 = p[0]; if (p[0] > rMax0) rMax0 = p[0];
        if (p[1] < rMin1) rMin1 = p[1]; if (p[1] > rMax1) rMax1 = p[1];
        if (p[2] < rMin2) rMin2 = p[2]; if (p[2] > rMax2) rMax2 = p[2];
      }
    }
    const looks = (ctx.extrudeJoinLooks ?? ctx.doc).bodies;
    const tol = 1e-4;
    let best: { ref: BodyRef; index: number; isDirect: boolean; overlapScore: number } | null = null;
    for (let i = 0; i < ctx.bodies.length; i++) {
      const body = ctx.bodies[i];
      const ref = body.ref;
      if (!ref || body.topology?.kind === 'sheet' || body.band || body.role) continue;
      if (looks?.[lookKey(ctx.doc.nodes, body)]?.hidden) continue;
      const { min, max } = body.mesh.bounds;
      if (max[0] < rMin0 - tol || min[0] > rMax0 + tol || max[1] < rMin1 - tol || min[1] > rMax1 + tol || max[2] < rMin2 - tol || min[2] > rMax2 + tol) {
        continue;
      }
      const ox = Math.max(0, Math.min(max[0], rMax0) - Math.max(min[0], rMin0));
      const oy = Math.max(0, Math.min(max[1], rMax1) - Math.max(min[1], rMin1));
      const oz = Math.max(0, Math.min(max[2], rMax2) - Math.max(min[2], rMin2));
      const overlapScore = ox * oy * oz;
      const isDirect = direct?.index === i;
      if (
        !best
        || (isDirect && !best.isDirect)
        || (isDirect === best.isDirect && (overlapScore > best.overlapScore + 1e-6 || (Math.abs(overlapScore - best.overlapScore) <= 1e-6 && i > best.index)))
      ) {
        best = { ref, index: i, isDirect, overlapScore };
      }
    }
    return best ? { ref: best.ref, index: best.index } : direct;
  } catch {
    return direct;
  }
}

export const revolveCommand: Command = {
  id: 'revolve', label: 'Revolve', icon: 'cad-revolve', group: 'create', keywords: 'lathe turn torus ring symmetric two-sided',
  hint: 'Turn a flat face or a finished sketch about an axis (one side, symmetric, or two-sided): a sketch axis or a straight edge you click',
  available: ctx => {
    const p = extrudeProfile(ctx);
    if (p) {
      if (p.node.profile === 'text') return NO_TEXT_SKETCH;
      if (isOpenSketch(p.node)) return REVOLVE_OPEN_SKETCH_NO;
      return ok;
    }
    if ((ctx.selection.sketches?.length ?? 0) > 1) return REVOLVE_MULTI_SKETCH_NO;
    if (faceSketch(ctx) === null) return REVOLVE_CURVED_FACE_NO;
    return REVOLVE_NO_PROFILE_NO;
  },
  fields: (ctx, v?: Values) => {
    const p = extrudeProfile(ctx);
    const dir = String(v?.direction ?? 'one-side');
    const deg1 = Number(v?.deg ?? 360), deg2 = Number(v?.deg2 ?? 90);
    const hasOp = !!(p && (baseOf(ctx, p.node) || inferredRevolveTarget(ctx, p.node, v, ctx.doc.nodes[p.index])));
    const fields: Field[] = [
      v?.dx !== undefined ? REVOLVE_AXIS_WITH_EDGE_FIELD : REVOLVE_AXIS_FIELD,
      REVOLVE_AXIS_OFFSET_FIELD,
      REVOLVE_DIRECTION_FIELD,
      {
        key: 'deg',
        label: dir === 'symmetric' ? 'Total angle' : dir === 'two-sided' ? 'Angle 1' : 'Angle',
        kind: 'deg',
        min: 1,
        max: dir === 'two-sided' ? Math.max(1, 360 - (Number.isFinite(deg2) ? deg2 : 0)) : 360,
        step: 15,
      },
      {
        key: 'deg2',
        label: 'Angle 2',
        kind: 'deg',
        min: 1,
        max: Math.max(1, 360 - (Number.isFinite(deg1) ? deg1 : 0)),
        step: 15,
        when: vals => vals.direction === 'two-sided',
      },
      ...revolveOpFields(hasOp),
    ];
    if (p && !p.fresh && p.node.regions?.length) {
      const picked = ctx.selection.profileRegions;
      const pickedMulti = picked?.sketch === p.index && picked.indices.length > 1
        ? [...new Set(picked.indices.filter(i => Number.isSafeInteger(i) && i >= 0))].sort((a, b) => a - b)
        : null;
      const valueMulti = v ? regionValues(v) : null;
      const multi = valueMulti && valueMulti.length > 1 && valueMulti.every(Number.isSafeInteger)
        ? valueMulti
        : pickedMulti && pickedMulti.length > 1
          ? pickedMulti
          : null;
      fields.unshift({
        key: 'region',
        label: 'Region',
        kind: 'choice',
        options: [
          { value: 'all', label: 'All regions' },
          ...(multi ? [{ value: multi.join(','), label: `Selected regions (${multi.map(i => i + 1).join(', ')})` }] : []),
          ...Array.from({ length: p.node.regions.length + 1 }, (_, i) => ({ value: String(i), label: `Region ${i + 1}` })),
        ],
      });
    }
    return fields;
  },
  defaults: ctx => {
    const p = extrudeProfile(ctx), picked = ctx.selection.profileRegions;
    const pickedIndices = p && picked?.sketch === p.index && picked.indices.length
      ? [...new Set(picked.indices.filter(i => Number.isSafeInteger(i) && i >= 0))].sort((a, b) => a - b)
      : [];
    const region = pickedIndices.length > 1
      ? pickedIndices.join(',')
      : pickedIndices.length === 1
        ? String(pickedIndices[0])
        : 'all';
    const regionDefaults: Values = p && !p.fresh && p.node.regions?.length ? { region } : {};
    const baseObj = p ? baseOf(ctx, p.node) : null;
    if (p?.fresh) {
      const safe = safeFaceRevolveAxis(p.node, ctx.doc.parameters);
      return { axis: safe.axis, axisOffset: safe.axisOffset, direction: 'one-side', deg: 90, deg2: 90, ...(baseObj ? { op: 'join' } : {}) };
    }
    const baseDefaults: Values = { axis: 'y', axisOffset: 0, direction: 'one-side', deg: 360, deg2: 90, ...regionDefaults };
    const hasOp = !!baseObj || !!(p && inferredRevolveTarget(ctx, p.node, baseDefaults, ctx.doc.nodes[p.index]));
    return { ...baseDefaults, ...(hasOp ? { op: 'new' } : {}) };
  },
  derive: (_ctx, v, changed) => {
    if (!changed.includes('direction')) return v;
    const dir = String(v.direction ?? 'one-side');
    const deg = Number(v.deg ?? 360);
    const deg2 = Number(v.deg2 ?? 90);
    if (dir === 'symmetric' && deg >= 360) {
      return { ...v, deg: 180 };
    }
    if (dir === 'two-sided') {
      if (deg >= 360) return { ...v, deg: 120, deg2: 60 };
      if (deg + deg2 > 360) {
        const nextDeg2 = Math.max(1, Math.min(deg2, 360 - deg));
        return { ...v, deg2: nextDeg2 };
      }
    }
    return v;
  },
  steps: (ctx, v) => {
    const p = extrudeProfile(ctx);
    let profileText = 'pick a flat face or a finished sketch';
    if (p?.fresh) profileText = 'the picked face';
    else if (p) {
      profileText = `Sketch ${p.index + 1}`;
      if (p.node.regions?.length) {
        const selected = regionValues(v);
        if (selected && selected.length > 1 && selected.every(Number.isSafeInteger)) profileText += ` · Regions ${selected.map(i => i + 1).join(', ')}`;
        else if (selected && selected.length === 1 && Number.isSafeInteger(selected[0])) profileText += ` · Region ${selected[0] + 1}`;
        else if (selected !== null) profileText += ' · Choose a region';
        else profileText += ` · all ${p.node.regions.length + 1} regions`;
      }
    }
    return [{ label: 'Profile', text: profileText, done: !!p },
      { label: 'Axis', text: v.axis === 'edge' ? `edge ${String(v.edgeName ?? '')} · ${v.sourceFeature ? 'linked' : 'fixed'}` : `sketch ${String(v.axis).toUpperCase()} — or click a straight edge in the sketch plane`, done: true }];
  },
  // A straight edge in the sketch's plane becomes the axis.
  onPick: (ctx, v, hit) => {
    const p = extrudeProfile(ctx); if (!p || !hit.edge) return null;
    const e = ctx.bodies[hit.edge.body]?.mesh.edges[hit.edge.edge]; if (!e) return null;
    if (!e.straight) return { error: 'Pick a straight edge for the axis.' };
    const plane = planeOf(p.node), off = (q: readonly number[]) => (q[0] - plane.origin[0]) * plane.normal[0] + (q[1] - plane.origin[1]) * plane.normal[1] + (q[2] - plane.origin[2]) * plane.normal[2];
    if (Math.abs(off(e.a)) > 1e-6 || Math.abs(off(e.b)) > 1e-6) return { error: 'The axis must lie in the sketch’s plane: pick an edge on it.' };
    const a = toLocal(plane, [...e.a] as [number, number, number]), b = toLocal(plane, [...e.b] as [number, number, number]), r = (x: number) => Math.round(x * 1e6) / 1e6;
    const next: Values = { ...v, axis: 'edge', ox: r(a[0]), oy: r(a[1]), dx: r(b[0] - a[0]), dy: r(b[1] - a[1]), edgeName: e.names[0] ?? '' };
    const source = ctx.bodies[hit.edge.body].ref;
    const docForLink = p.fresh ? withNode(ctx.doc, p.node) : ctx.doc;
    const link = e.nativeLine && e.names.length === 1 && source?.side === 'solid'
      ? revolveAxisReference(docForLink, source.node, p.index, e.names[0]) : undefined;
    delete next.sourceFeature;
    if (link && (a[0] === b[0] || a[1] === b[1]) && [e.a, e.b].every(pt => Math.abs(off(pt)) <= CadNumericPolicy.linearTolerance)) {
      Object.assign(next, { sourceFeature: link.sourceFeature, ox: a[0], oy: a[1], dx: b[0] - a[0], dy: b[1] - a[1] });
    }
    return next;
  },
  build: (ctx, v) => {
    const p = extrudeProfile(ctx)!, ax = revolveAxis(v);
    const hasOffset = v.axis !== 'edge' && (ax.o[0] !== 0 || ax.o[1] !== 0);
    const dir = v.direction === 'symmetric' || v.direction === 'two-sided' ? v.direction : undefined;
    const deg = Number(v.deg), deg2 = Number(v.deg2 ?? 0);
    if (dir === 'two-sided' && !(deg > 0 && deg2 > 0 && deg + deg2 <= 360)) {
      throw refusal('VALUE', 'Two-sided Revolve angles must each be > 0° and total at most 360°.');
    }
    const dirFields = dir === 'symmetric'
      ? { direction: 'symmetric' as const }
      : dir === 'two-sided'
        ? { direction: 'two-sided' as const, angle2: deg2 }
        : {};
    const makeRevolveNode = (
      currentDoc: StudioDoc,
      sketchIdx: number,
      extra?: { readonly regions?: readonly number[]; readonly op?: 'new' | 'join' | 'cut' | 'intersect'; readonly target?: BodyRef },
    ): ModelNode => {
      const revNode: ModelNode = v.axis === 'edge'
        ? { kind: 'revolve', sketch: sketchIdx, ...(extra ?? {}), axis: 'x', origin: ax.o, dir: ax.d, angle: deg, ...dirFields }
        : { kind: 'revolve', sketch: sketchIdx, ...(extra ?? {}), axis: v.axis === 'x' ? 'x' : 'y', ...(hasOffset ? { origin: ax.o } : {}), angle: deg, ...dirFields };
      if (revNode.kind === 'revolve' && v.axis === 'edge' && typeof v.sourceFeature === 'string' && typeof v.edgeName === 'string') {
        const link = pickedRevolveAxisReference(currentDoc, sketchIdx, v);
        if (!link) throw refusal('BAD_REFERENCE', 'The linked Revolve axis is unavailable.');
        revNode.axisRef = link;
      }
      return revNode;
    };
    const rawSource = ctx.doc.nodes[p.index];
    const targetRef = baseOf(ctx, p.node)?.ref ?? inferredRevolveTarget(ctx, p.node, v, rawSource)?.ref ?? null;
    if (!p.fresh && p.node.regions?.length) {
      const picked = ctx.selection.profileRegions;
      let selectedRegions = regionValues(v);
      if (selectedRegions === null && v.region === undefined && picked?.sketch === p.index && picked.indices.length > 1) {
        selectedRegions = [...new Set(picked.indices.filter(i => Number.isSafeInteger(i) && i >= 0))].sort((a, b) => a - b);
      }
      if (selectedRegions !== null) {
        if (selectedRegions.some(r => !Number.isSafeInteger(r))) {
          throw refusal('BAD_REFERENCE', 'Select one or more valid regions of a finished sketch.');
        }
        if (selectedRegions.length > 1) {
          const op = v.op === 'join' || v.op === 'cut' || v.op === 'intersect' ? v.op : undefined;
          const node = makeRevolveNode(ctx.doc, p.index, {
            regions: selectedRegions,
            ...(op && targetRef ? { op, target: targetRef } : {}),
          });
          return withNode(ctx.doc, node);
        }
        const singleNode = extractSketchRegionNode(rawSource, p.node, selectedRegions[0], ctx.doc.parameters);
        let doc = withNode(ctx.doc, singleNode);
        const sketchIdx = doc.nodes.length - 1;
        doc = withNode(doc, makeRevolveNode(doc, sketchIdx));
        return combine(doc, targetRef, v.op, ctx.preview);
      }
      const totalRegions = p.node.regions.length + 1;
      let doc = ctx.doc;
      const revRefs: BodyRef[] = [];
      for (let r = 0; r < totalRegions; r++) {
        const singleNode = extractSketchRegionNode(rawSource, p.node, r, ctx.doc.parameters);
        doc = withNode(doc, singleNode);
        const sketchIdx = doc.nodes.length - 1;
        doc = withNode(doc, makeRevolveNode(doc, sketchIdx));
        revRefs.push({ node: doc.nodes.length - 1, side: 'solid' });
      }
      if (!targetRef || v.op === undefined || v.op === 'new') {
        return doc;
      }
      if (v.op === 'cut') {
        let currentTarget = targetRef;
        for (const tool of revRefs) {
          doc = withNode(doc, { kind: 'difference', parent: currentTarget, tool });
          currentTarget = { node: doc.nodes.length - 1, side: 'solid' };
        }
        return doc;
      }
      let combinedTool = revRefs[0];
      for (let r = 1; r < revRefs.length; r++) {
        doc = withNode(doc, { kind: 'union', left: combinedTool, right: revRefs[r] });
        combinedTool = { node: doc.nodes.length - 1, side: 'solid' };
      }
      return combine(doc, targetRef, v.op, ctx.preview);
    }
    const doc = p.fresh ? withNode(ctx.doc, p.node) : ctx.doc;
    const node = makeRevolveNode(doc, p.index);
    return combine(withNode(doc, node), targetRef, v.op, ctx.preview);
  },
  // The angle: an arc about the axis, from the profile's middle; plus an offset handle when using Sketch X/Y.
  handles: (ctx, v) => {
    const p = extrudeProfile(ctx); if (!p) return [];
    let activeProfile = p.node;
    if (!p.fresh && p.node.regions?.length) {
      const selectedRegions = regionValues(v);
      if (selectedRegions !== null && selectedRegions.length > 0 && Number.isSafeInteger(selectedRegions[0])) {
        try {
          activeProfile = extractSketchRegionNode(ctx.doc.nodes[p.index], p.node, selectedRegions[0], ctx.doc.parameters);
        } catch {
          return [];
        }
      }
    }
    const plane = planeOf(activeProfile), ax = revolveAxis(v);
    let m: [number, number]; try { m = profileMiddle(activeProfile, ctx.doc.parameters); } catch { return []; }
    const t = (m[0] - ax.o[0]) * ax.d[0] + (m[1] - ax.o[1]) * ax.d[1], foot: [number, number] = [ax.o[0] + ax.d[0] * t, ax.o[1] + ax.d[1] * t];
    const centre = toWorld(plane, foot), from = toWorld(plane, m), tip = toWorld(plane, [foot[0] + ax.d[0], foot[1] + ax.d[1]]);
    const axis: [number, number, number] = [tip[0] - centre[0], tip[1] - centre[1], tip[2] - centre[2]];
    const out: ReturnType<NonNullable<Command['handles']>> = [];
    if (v.axis !== 'edge') {
      const offsetDirLocal: [number, number] = v.axis === 'x' ? [0, 1] : [1, 0];
      const offsetTip = toWorld(plane, [foot[0] + offsetDirLocal[0], foot[1] + offsetDirLocal[1]]);
      const offsetDir: [number, number, number] = [offsetTip[0] - centre[0], offsetTip[1] - centre[1], offsetTip[2] - centre[2]];
      out.push({ key: 'axisOffset', at: centre, dir: offsetDir, step: 1 });
    }
    if (Math.hypot(from[0] - centre[0], from[1] - centre[1], from[2] - centre[2]) >= 1e-6) {
      const dir = String(v.direction ?? 'one-side');
      if (dir === 'symmetric') {
        const sweepAxis = revolveSweepAxis(centre, from, axis, plane.normal);
        const deg = Number(v.deg ?? 180);
        const symFrom = rotatePointAboutAxis(from, centre, sweepAxis, -deg / 2);
        out.push({ key: 'deg', at: symFrom, dir: sweepAxis, scale: 2, min: 1, max: 360, step: 15, arc: { centre, axis: sweepAxis, from: symFrom } });
      } else if (dir === 'two-sided') {
        const sweepAxis = revolveSweepAxis(centre, from, axis, plane.normal);
        const oppAxis: Vec3 = [-sweepAxis[0], -sweepAxis[1], -sweepAxis[2]];
        const deg = Number(v.deg ?? 120), deg2 = Number(v.deg2 ?? 60);
        out.push({ key: 'deg', at: from, dir: sweepAxis, min: 1, max: Math.max(1, 360 - (Number.isFinite(deg2) ? deg2 : 0)), step: 15, arc: { centre, axis: sweepAxis, from } });
        out.push({ key: 'deg2', at: from, dir: oppAxis, min: 1, max: Math.max(1, 360 - (Number.isFinite(deg) ? deg : 0)), step: 15, arc: { centre, axis: oppAxis, from } });
      } else {
        out.push({ key: 'deg', at: from, dir: axis, min: 1, max: 360, step: 15, arc: { centre, axis, from } });
      }
    }
    return out;
  },
};

function hollowPipeSketch(source: SketchNode, wall: number, parameters: Readonly<Record<string, number>> = {}): SketchNode {
  if (source.holes?.length) {
    throw refusal('VALUE', 'Pipe Wall thickness requires a single-loop sketch without existing holes.');
  }
  if (source.regions?.length) {
    throw refusal('VALUE', 'Pipe Wall thickness requires a single-loop sketch without multiple regions.');
  }
  const resolved = resolveSketchDims(source, parameters);
  const outer = mainShape(resolved);
  if (!outer) {
    throw refusal('VALUE', 'Pipe Wall thickness could not offset this sketch profile.');
  }
  const offset = offsetShapes(outer, { distance: wall, side: 'in', cornerStyle: 'miter', instances: 1 });
  if (!offset.ok || !offset.shapes.length) {
    throw refusal('VALUE', `Pipe Wall thickness (${wall} mm): ${offset.ok ? 'inner profile collapsed.' : offset.error}`);
  }
  const innerNode = shapeNode(offset.shapes[0], parameters);
  if (!innerNode) {
    throw refusal('VALUE', 'Pipe Wall thickness produced an invalid inner hole profile.');
  }
  const holeLoop = loopOf(innerNode, parameters);
  if (!holeLoop.length) {
    throw refusal('VALUE', 'Pipe Wall thickness produced an empty inner hole loop.');
  }
  const clone = structuredClone(resolved) as SketchNode & Record<string, unknown>;
  delete clone.id;
  delete clone.made;
  delete clone.sideTags;
  delete clone.outline;
  delete clone.holeOutlines;
  delete clone.regionLengths;
  delete clone.regions;
  delete clone.offsets;
  delete clone.offsetSeq;
  delete clone.construction;
  delete clone.references;
  delete clone.texts;
  delete clone.association;
  delete clone.pocketFloor;
  delete clone.on;
  clone.holes = [holeLoop];
  return clone;
}

export const pipeCommand: Command = {
  id: 'pipe', label: 'Pipe', icon: 'cad-sweep', group: 'create', keywords: 'sweep tube bend path rail handle hollow',
  hint: 'Carry a finished sketch along a run, a bend and a run (optional hollow wall thickness)',
  available: ctx => {
    const p = oneProfile(ctx);
    if (!p) return needProfile(ctx);
    if (p.node.profile === 'text') return NO_TEXT_SKETCH;
    if (isOpenSketch(p.node)) return PIPE_OPEN_SKETCH_NO;
    return ok;
  },
  fields: ctx => { const p = oneProfile(ctx); return p && baseOf(ctx, p.node) ? PIPE_BASE_FIELDS : PIPE_CORE_FIELDS; },
  defaults: ctx => { const p = oneProfile(ctx); return p && baseOf(ctx, p.node) ? PIPE_BASE_DEFAULTS : PIPE_DEFAULTS; },
  handles: (ctx, v) => {
    const p = oneProfile(ctx); if (!p) return [];
    let c: Vec3;
    try { c = toWorld(planeOf(p.node), profileMiddle(p.node, ctx.doc.parameters)); } catch { return []; }
    const plane = planeOf(p.node), n = plane.normal, h = Number(v.h) || 0, h2 = v.h2 === undefined ? h : (Number(v.h2) || 0), bend = Math.max(0.5, Number(v.bend) || 0);
    const bendAngle = Number(v.bendAngle) || 0;
    const xAx = plane.xAxis, yAx: Vec3 = [n[1] * xAx[2] - n[2] * xAx[1], n[2] * xAx[0] - n[0] * xAx[2], n[0] * xAx[1] - n[1] * xAx[0]];
    const towardDir: Vec3 = v.toward === '-x' ? [-xAx[0], -xAx[1], -xAx[2]] : v.toward === 'y' ? yAx : v.toward === '-y' ? [-yAx[0], -yAx[1], -yAx[2]] : xAx;
    const runTip: [number, number, number] = [c[0] + n[0] * h, c[1] + n[1] * h, c[2] + n[2] * h];
    const bendCenter: [number, number, number] = [runTip[0] + towardDir[0] * bend, runTip[1] + towardDir[1] * bend, runTip[2] + towardDir[2] * bend];
    // Axis `n × towardDir` sweeps `runTip - bendCenter` (-towardDir * bend) upward toward +n by +bendAngle.
    const bendAxis: [number, number, number] = [
      n[1] * towardDir[2] - n[2] * towardDir[1],
      n[2] * towardDir[0] - n[0] * towardDir[2],
      n[0] * towardDir[1] - n[1] * towardDir[0],
    ];
    const halfRad = (Math.max(15, bendAngle) / 2) * Math.PI / 180;
    const outDir: [number, number, number] = [
      -towardDir[0] * Math.cos(halfRad) + n[0] * Math.sin(halfRad),
      -towardDir[1] * Math.cos(halfRad) + n[1] * Math.sin(halfRad),
      -towardDir[2] * Math.cos(halfRad) + n[2] * Math.sin(halfRad),
    ];
    const bendHandleAt: [number, number, number] = [
      bendCenter[0] + outDir[0] * bend,
      bendCenter[1] + outDir[1] * bend,
      bendCenter[2] + outDir[2] * bend,
    ];
    const endRad = bendAngle * Math.PI / 180;
    const endAt: [number, number, number] = [
      bendCenter[0] + (-towardDir[0] * Math.cos(endRad) + n[0] * Math.sin(endRad)) * bend,
      bendCenter[1] + (-towardDir[1] * Math.cos(endRad) + n[1] * Math.sin(endRad)) * bend,
      bendCenter[2] + (-towardDir[2] * Math.cos(endRad) + n[2] * Math.sin(endRad)) * bend,
    ];
    const endTan: [number, number, number] = [
      towardDir[0] * Math.sin(endRad) + n[0] * Math.cos(endRad),
      towardDir[1] * Math.sin(endRad) + n[1] * Math.cos(endRad),
      towardDir[2] * Math.sin(endRad) + n[2] * Math.cos(endRad),
    ];
    const run2Tip: [number, number, number] = [
      endAt[0] + endTan[0] * h2,
      endAt[1] + endTan[1] * h2,
      endAt[2] + endTan[2] * h2,
    ];
    return [
      { key: 'h', at: runTip, dir: [n[0], n[1], n[2]], min: 0.1 },
      { key: 'h2', at: run2Tip, dir: endTan, min: 0.1 },
      { key: 'bend', at: bendHandleAt, dir: outDir, min: 0.1 },
      { key: 'bendAngle', at: endAt, dir: endTan, min: 0, max: 180, step: 5, arc: { centre: bendCenter, axis: bendAxis, from: runTip } },
    ];
  },
  build: (ctx, v) => {
    const p = oneProfile(ctx)!, run1 = Number(v.h), run2 = v.h2 === undefined ? run1 : Number(v.h2);
    const wall = v.wall === undefined ? 0 : Number(v.wall);
    if (!Number.isFinite(wall) || wall < 0) {
      throw refusal('VALUE', 'Pipe Wall thickness must be 0 (solid) or a positive distance in mm.');
    }
    let doc = ctx.doc;
    let sketchIndex = p.index;
    if (wall > 0) {
      const hollowSketch = hollowPipeSketch(p.node, wall, ctx.doc.parameters);
      doc = withNode(doc, hollowSketch);
      sketchIndex = doc.nodes.length - 1;
    }
    return combine(withNode(doc, { kind: 'sweep', sketch: sketchIndex, path: [{ kind: 'straight', length: run1 }, { kind: 'bend', radius: Number(v.bend), angle: Number(v.bendAngle), toward: v.toward as 'x' }, { kind: 'straight', length: run2 }] }), baseOf(ctx, p.node)?.ref ?? null, v.op, ctx.preview);
  },
};

/** A section helper's result, or its refusal (a sketch bound to a missing parameter) as the helpers' own `{ error }`. */
// (The "[CODE] " prefix is for the agent's text; the person's reason reads without it.)
function attempt<T>(f: () => T): T | { error: string } { try { return f(); } catch (e) { return { error: (e instanceof Error ? e.message : String(e)).replace(/^\[\w+\] /, '') }; } }

/** The step saying a bound sketch's sizes are copied at today's parameter values, or none. */
function boundStep(ctx: Ctx): { label: string; text: string; done: boolean }[] {
  const bound = boundParameters(ctx.doc.nodes, ctx.selection.sketches ?? [], ctx.doc.parameters);
  return bound.length ? [{ label: 'Sizes', text: `Copied at ${bound.map(([name, value]) => `${name} = ${value}`).join(', ')}: later parameter changes do not update this loft.`, done: true }] : [];
}

function loftSourceNodes(ctx: Ctx): readonly ModelNode[] {
  const picked = ctx.selection.sketches ?? [];
  return ctx.doc.nodes.map((node, index) => {
    if (node.kind !== 'sketch' || !picked.includes(index)) return node;
    if (node.pocketFloor) {
      const placed = { ...currentPocketSketch(ctx.doc, index) };
      delete placed.pocketFloor;
      return resolveSketchPlaneRef(ctx.doc, placed);
    }
    return resolveSketchPlaneRef(ctx.doc, node);
  });
}

function loftGuideField(ctx: Ctx, second = false): Field {
  const eligible = (id: string) => {
    const copy = copyLoftGuide(ctx.doc, id);
    if (!copy.ok) return copy;
    return second && copy.guide.kind !== 'quadratic-bezier'
      ? { ok: false as const, reason: 'Choose a quadratic Bézier curve for the second guide.' }
      : copy;
  };
  return {
    key: second ? 'guideB' : 'guide', label: second ? 'Second guide (copied)' : 'Guide (copied)', kind: 'choice',
    options: [{ value: '', label: 'None' }, ...(ctx.doc.direct?.objects ?? []).flatMap(object => {
      const copy = eligible(object.id);
      return copy.ok ? [{ value: object.id, label: object.hidden ? `${copy.name} (hidden)` : copy.name }] : [];
    })],
    unknown: value => { const copy = eligible(value); return copy.ok ? 'Choose an available guide or None.' : copy.reason; },
  };
}

const LOFT_SMOOTH_FIELD: Field = { key: 'smooth', label: 'Smooth (through the middle sections)', kind: 'choice', options: [{ value: 'no', label: 'Ruled' }, { value: 'yes', label: 'Smooth' }] };
const LOFT_FACE_SMOOTH_FIELDS: readonly Field[] = [LOFT_SMOOTH_FIELD];
const LOFT_EMPTY_FIELDS: readonly Field[] = [];
const LOFT_DEFAULTS = { smooth: 'no', guide: '', guideB: '' } as const;

export const loftCommand: Command = {
  id: 'loft', label: 'Loft', icon: 'cad-loft', group: 'create', keywords: 'taper transition blend sections ruled',
  hint: 'A solid through two or more solid flat faces or sketches on planes (Shift-click to pick them)',
  available: ctx => {
    if (ctx.selection.faces.length) {
      const s = attempt(() => resolveSelectionLoftSections(ctx, loftSourceNodes(ctx), ctx.doc.parameters)!);
      return 'error' in s ? no(s.error) : ok;
    }
    const picked = ctx.selection.sketches ?? [];
    if (picked.length < 2) return LOFT_NEED_TWO_NO;
    const s = attempt(() => loftSections(loftSourceNodes(ctx), picked, ctx.doc.parameters));
    return 'error' in s ? no(s.error) : ok;
  },
  fields: (ctx, values) => {
    const faceCount = ctx.selection.faces.length;
    const sketchCount = ctx.selection.sketches?.length ?? 0;
    if (faceCount > 0) {
      return faceCount + sketchCount >= 3 ? LOFT_FACE_SMOOTH_FIELDS : LOFT_EMPTY_FIELDS;
    }
    return [loftGuideField(ctx),
      ...([2, 3].includes(sketchCount) ? [loftGuideField(ctx, true)] : []),
      ...(!values?.guide && !values?.guideB && sketchCount >= 3 ? LOFT_FACE_SMOOTH_FIELDS : LOFT_EMPTY_FIELDS)];
  },
  defaults: () => LOFT_DEFAULTS,
  steps: (ctx, values) => {
    if (ctx.selection.faces.length) {
      const resolved = attempt(() => resolveSelectionLoftSections(ctx, loftSourceNodes(ctx), ctx.doc.parameters)!);
      if ('error' in resolved) {
        return [{ label: 'Sections', text: resolved.error, done: false }];
      }
      const order = resolved.sections.map(sec => sec.label);
      const modeText = resolved.mode === 'framed'
        ? `Ruled · ${order.length} angled sections`
        : `${order.length >= 3 && values.smooth === 'yes' ? 'Smooth' : 'Ruled'} · ${order.length} sections`;
      return [
        ...boundStep(ctx),
        { label: 'Sections', text: order.join(' → ') + (resolved.mode === 'z' ? ' (station order)' : ' (picked order)'), done: true },
        { label: 'Mode', text: modeText, done: order.length >= 2 },
      ];
    }
    if (values.guideB) {
      const picked = ctx.selection.sketches ?? [];
      const sections = attempt(() => twoGuideLoftSections(loftSourceNodes(ctx), picked, ctx.doc.parameters));
      const first = typeof values.guide === 'string' && values.guide ? copyLoftGuide(ctx.doc, values.guide) : null;
      const second = typeof values.guideB === 'string' ? copyLoftGuide(ctx.doc, values.guideB) : null;
      const pair = first?.ok && second?.ok && first.guide.kind === 'quadratic-bezier' && second.guide.kind === 'quadratic-bezier' && values.guide !== values.guideB;
      return [...boundStep(ctx),
        { label: 'Sections', text: 'error' in sections ? sections.error : sections.sections.map(section => `Sketch ${section.source + 1}`).join(' → ') + ' (height order)', done: !('error' in sections) },
        { label: 'Guides', text: pair ? `${first.name} → ${second.name} (copied)` : 'Choose two different quadratic Bézier curves in section corner order.', done: !!pair },
      ];
    }
    if (values.guide !== undefined && values.guide !== '') {
      const guide = typeof values.guide === 'string' ? copyLoftGuide(ctx.doc, values.guide) : { ok: false as const, reason: 'Choose an available guide or None.' };
      const general = guide.ok && guide.guide.kind === 'nurbs';
      const sections = attempt(() => general ? loftSections(loftSourceNodes(ctx), ctx.selection.sketches ?? [], ctx.doc.parameters) : framedLoftSections(loftSourceNodes(ctx), ctx.selection.sketches ?? [], ctx.doc.parameters));
      return [
        ...boundStep(ctx),
        { label: 'Sections', text: 'error' in sections ? sections.error : sections.sections.map(section => `Sketch ${section.source + 1}`).join(' → ') + (general ? ' (height order)' : ' (picked order)'), done: !('error' in sections) },
        { label: 'Guide', text: guide.ok ? `${guide.name}. Copied world-mm values; later curve edits do not update this loft.${general ? ' The guide must pass through a vertex of each section.' : ''}` : guide.reason, done: guide.ok },
      ];
    }
    const sections = attempt(() => loftSections(loftSourceNodes(ctx), ctx.selection.sketches ?? [], ctx.doc.parameters));
    const order = 'error' in sections ? [] : sections.sections.map(section => `Sketch ${section.source + 1}`);
    return [
      ...boundStep(ctx),
      { label: 'Sections', text: 'error' in sections ? sections.error : order.join(' → ') + ' (height order)', done: !('error' in sections) },
      { label: 'Mode', text: `${order.length >= 3 && values.smooth === 'yes' ? 'Smooth' : 'Ruled'} · ${order.length} sections`, done: order.length >= 2 },
      { label: 'Guide', text: 'None. Use the existing section heights.', done: true },
      ...(ctx.doc.direct?.objects ?? []).flatMap((object, index) => { const guide = copyLoftGuide(ctx.doc, object.id); return guide.ok ? [] : [{ label: `Unavailable guide ${index + 1}`, text: `${object.name}: ${guide.reason}`, done: false }]; }),
    ];
  },
  build: (ctx, v) => {
    if (ctx.selection.faces.length) {
      const s = resolveSelectionLoftSections(ctx, loftSourceNodes(ctx), ctx.doc.parameters)!;
      if ('error' in s) throw refusal('LOFT_SECTIONS', s.error);
      let doc = ctx.doc;
      const at: number[] = [];
      for (const sec of s.sections) { doc = withNode(doc, sec.node); at.push(doc.nodes.length - 1); }
      return withNode(doc, {
        kind: 'loft',
        sections: s.mode === 'framed'
          ? s.sections.map((sec, k) => ({ sketch: at[k], frame: sec.frame }))
          : s.sections.map((sec, k) => ({ sketch: at[k], z: sec.z })),
        ...(s.from.length ? { from: s.from } : {}),
        ...(s.mode === 'z' && v.smooth === 'yes' && s.sections.length > 2 ? { smooth: true } : {}),
      });
    }
    if (v.guideB !== undefined && v.guideB !== '') {
      const picked = ctx.selection.sketches ?? [];
      if ((picked.length !== 2 && picked.length !== 3) || v.smooth === 'yes')
        throw refusal('LOFT_SECTIONS', 'A two-guide loft needs two or three ruled sections.');
      if (typeof v.guide !== 'string' || !v.guide || typeof v.guideB !== 'string' || v.guide === v.guideB)
        throw refusal('DIRECT_PICK', 'Choose two different quadratic Bézier guides.');
      const first = copyLoftGuide(ctx.doc, v.guide), second = copyLoftGuide(ctx.doc, v.guideB);
      if (!first.ok) throw refusal('DIRECT_PICK', first.reason);
      if (!second.ok) throw refusal('DIRECT_PICK', second.reason);
      if (first.guide.kind !== 'quadratic-bezier' || second.guide.kind !== 'quadratic-bezier')
        throw refusal('DIRECT_PICK', 'Both guides must be quadratic Bézier curves.');
      const sections = twoGuideLoftSections(loftSourceNodes(ctx), picked, ctx.doc.parameters);
      if ('error' in sections) throw refusal('LOFT_SECTIONS', sections.error);
      let doc = ctx.doc;
      const at: number[] = [];
      for (const section of sections.sections) { doc = withNode(doc, section.node); at.push(doc.nodes.length - 1); }
      return withNode(doc, {
        kind: 'loft', sections: sections.sections.map((section, index) => 'frame' in section
          ? { sketch: at[index], frame: section.frame } : { sketch: at[index], z: section.z }),
        from: sections.sections.map(section => section.source), guides: [first.guide, second.guide],
      });
    }
    if (v.guide !== undefined && v.guide !== '') {
      if (typeof v.guide !== 'string') throw refusal('DIRECT_PICK', 'Choose an available guide or None.');
      const guide = copyLoftGuide(ctx.doc, v.guide);
      if (!guide.ok) throw refusal('DIRECT_PICK', guide.reason);
      if (guide.guide.kind === 'nurbs') {
        const sections = loftSections(loftSourceNodes(ctx), ctx.selection.sketches ?? [], ctx.doc.parameters);
        if ('error' in sections) throw refusal('LOFT_SECTIONS', sections.error);
        let doc = ctx.doc; const at: number[] = [];
        for (const section of sections.sections) { doc = withNode(doc, section.node); at.push(doc.nodes.length - 1); }
        return withNode(doc, { kind: 'loft', sections: sections.sections.map((section, index) => ({ sketch: at[index], z: section.z })), from: sections.sections.map(section => section.source), guide: guide.guide });
      }
      const sections = framedLoftSections(loftSourceNodes(ctx), ctx.selection.sketches ?? [], ctx.doc.parameters);
      if ('error' in sections) throw refusal('LOFT_SECTIONS', sections.error);
      let doc = ctx.doc; const at: number[] = [];
      for (const section of sections.sections) { doc = withNode(doc, section.node); at.push(doc.nodes.length - 1); }
      return withNode(doc, { kind: 'loft', sections: sections.sections.map((section, index) => ({ sketch: at[index], frame: section.frame })), from: sections.sections.map(section => section.source), guide: guide.guide });
    }
    const s = loftSections(loftSourceNodes(ctx), ctx.selection.sketches ?? [], ctx.doc.parameters);
    if ('error' in s) throw refusal('LOFT_SECTIONS', s.error);
    // Each section on the first one's plane (the picked sketches stay as they are, used by the loft).
    let doc = ctx.doc; const at: number[] = [];
    for (const sec of s.sections) { doc = withNode(doc, sec.node); at.push(doc.nodes.length - 1); }
    return withNode(doc, { kind: 'loft', sections: s.sections.map((sec, k) => ({ sketch: at[k], z: sec.z })), from: s.sections.map(sec => sec.source), ...(v.smooth === 'yes' && s.sections.length > 2 ? { smooth: true } : {}) });
  },
};

/** The one direct or projected curve picked, as a path (its NURBS data), or why there is none. */
export function sweepPath(
  doc: Pick<StudioDoc, 'direct'>,
  ids: readonly string[],
  projectedCurves?: readonly ProjectedCurveResult[],
): { name: string; path: SweepCurvePath; pathNode?: number; pathPiece?: number } | string {
  if (ids.length === 1 && projectedCurves?.length) {
    const parsed = parseProjectedCurveDisplayId(ids[0]);
    if (parsed) {
      const entry = projectedCurves.find(c => c.id === parsed.featureId);
      const curve = entry?.curves[parsed.pieceIndex];
      if (entry && curve) {
        return {
          name: entry.curves.length > 1 ? `${entry.name} #${parsed.pieceIndex + 1}` : entry.name,
          path: {
            degree: curve.degree,
            knots: [...curve.knots],
            controlPoints: curve.controlPoints.map(p => [p[0], p[1], p[2]] as [number, number, number]),
            weights: [...curve.weights],
          },
          ...(entry.node >= 0 ? { pathNode: entry.node, ...(parsed.pieceIndex > 0 ? { pathPiece: parsed.pieceIndex } : {}) } : {}),
        };
      }
    }
  }
  const d = doc.direct;
  if (ids.length !== 1 || !d) return 'Pick one curve as the path (in the Browser, under Curves and surfaces): draw it in a sketch and Make curves, project a curve onto a surface, or take a model edge as a curve.';
  const objects = d.objects.filter(object => object.id === ids[0]);
  if (objects.length !== 1 || objects[0].hidden) return 'Pick one visible and unambiguous curve for the path.';
  const [o] = objects;
  // (The direct tools load with the document's direct geometry; a moment after it opens they are there.)
  const direct = directNow(); if (!direct) return 'The curve tools are still loading: try again in a moment.';
  let g;
  try { g = direct.geometryOf(d, o); }
  catch { return 'The selected path could not be read. Pick another curve.'; }
  if (g.kind !== 'curve') return 'The path must be a curve, not a surface.';
  return { name: o.name, path: { degree: g.degree, knots: [...g.knots], controlPoints: g.controlPoints.map(p => [p[0], p[1], p[2]] as [number, number, number]), weights: [...g.weights] } };
}

const pickedPath = (ctx: Ctx) => sweepPath(ctx.doc, ctx.direct ?? [], ctx.projectedCurves);

export const SWEEP_CURVE = 'sweep-curve';

export const sweepFrameOptions = [{ value: 'automatic', label: 'Automatic' },
  { value: 'frenet', label: 'Frenet' }, { value: 'fixed', label: 'Fixed direction' }, { value: 'binormal', label: 'Binormal' }];
export const sweepFixedAxes = [
  { key: 'sweepFixedX', label: 'Direction X' },
  { key: 'sweepFixedY', label: 'Direction Y' },
  { key: 'sweepFixedZ', label: 'Direction Z' },
] as const;
export const defaultSweepDirection: Vec3 = [0, 0, 1];

export const sweepMidpointTwist = { key: 'sweepTwist', label: 'Midpoint twist', kind: 'deg', min: -180, max: 180 } as const;
export const sweepMidpointScale = { key: 'sweepScale', label: 'Midpoint scale', kind: 'ratio', min: 0 } as const;

const sweepRepresentations = [
  { value: 'faceted', label: 'Faceted' },
  { value: 'exact', label: 'Exact circular arc' },
  { value: 'exact-straight', label: 'Exact straight path' },
];

type SweepRail = { degree: number; controlPoints: readonly unknown[]; knots: readonly number[]; weights: readonly number[] };

export function closedCubic(path: SweepRail): boolean {
  const first = path.controlPoints[0], last = path.controlPoints.at(-1);
  return path.degree === 3 && Array.isArray(first) && Array.isArray(last) && first.length === 3 && last.length === 3
    && first.every((x, i) => Number.isFinite(x) && x === last[i]);
}

export function sweepGuideChoices(doc: Pick<StudioDoc, 'direct'>, rail: SweepRail, exclude?: string) {
  if (!closedCubic(rail)) return [];
  return doc.direct?.objects.flatMap(({ id, hidden }) => {
    if (hidden || id === exclude) return [];
    const copy = sweepPath(doc, [id]);
    return typeof copy !== 'string' && closedCubic(copy.path) && copy.path.knots.length === rail.knots.length
      && copy.path.knots.every((t, i) => t === rail.knots[i])
      ? [{ value: id, label: copy.name, guide: copy }] : [];
  }) ?? [];
}

/** Identify the authored span layout. The kernel checks closure, tangents and clearance. */
export function racetrackPathPattern({ degree, controlPoints, knots, weights }: SweepRail): boolean {
  const first = weights[0];
  if (degree !== 2 || controlPoints.length !== 13 || weights.length !== 13 || knots.length !== 16 || !(first > 0)
    || ![3, 5, 7, 9, 11].every(i => knots[i] === knots[i + 1])
    || !weights.every((weight, i) => weight > 0 && (i % 2 === 0 ? weight === first : weight <= first))) return false;
  const straight = [0, 1, 2, 3, 4, 5].filter(i => weights[2 * i + 1] === first);
  return straight.length === 2 && straight[1] - straight[0] === 3;
}

export function sweepRepresentationLabel(mode: unknown, path?: SweepRail): string {
  // Label the authored span patterns. The kernel checks the geometry.
  if (mode === 'exact' && path && path.degree >= 3 && path.degree <= 5) {
    return closedCubic(path) ? 'Fitted closed path' : 'Fitted open path';
  }
  if (mode === 'exact' && path?.degree === 2) {
    const { controlPoints, knots, weights } = path, first = weights[0];
    if (racetrackPathPattern(path)) return 'Exact closed racetrack';
    if (controlPoints.length === 11 && weights.length === 11 && knots.length === 14 && first > 0
      && knots[3] === knots[4] && knots[5] === knots[6] && knots[7] === knots[8] && knots[9] === knots[10]
      && weights.every((weight, i) => i === 3 || i === 7 ? weight > 0 && weight < first : weight === first))
      return 'Exact line–arc–line–arc–line';
    if (controlPoints.length === 9 && weights.length === 9 && knots.length === 12
      && knots[3] === knots[4] && knots[5] === knots[6] && knots[7] === knots[8]) {
      if (first > 0 && weights.every((weight, i) => i === 3 || i === 5 ? weight > 0 && weight < first : weight === first))
        return 'Exact line–arc–arc–line';
      if (weights.every((weight, i) => i % 4 === 3 ? weight > 0 && weight < first : weight === first) && first > 0)
        return 'Exact line–arc–line–arc';
      if (weights.every((weight, i) => i % 2 === 0 ? weight === first : weight > 0 && weight < first))
        return 'Exact closed circle';
    }
    if (controlPoints.length === 7 && weights.length === 7 && knots.length === 10
      && knots[3] === knots[4] && knots[5] === knots[6]
      && weights[2] === first && weights[4] === first && weights[6] === first) {
      if (weights[1] === first && weights[3] < first && weights[5] === first)
        return 'Exact line–arc–line';
      if (weights[1] > 0 && weights[1] < first && weights[3] > 0 && weights[3] < first && weights[5] === first)
        return 'Exact arc–arc–line';
      if (weights[1] === first && weights[3] > 0 && weights[3] < first && weights[5] > 0 && weights[5] < first)
        return 'Exact line–arc–arc';
      if (weights[1] > 0 && weights[1] < first && weights[3] === first && weights[5] > 0 && weights[5] < first)
        return 'Exact arc–line–arc';
    }
    if (controlPoints.length === 5 && weights.length === 5 && knots.length === 8 && knots[3] === knots[4]
      && weights[2] === first && weights[4] === first) {
      if (weights[1] === first) return 'Exact line and arc';
      if (weights[1] > 0 && weights[1] < first) {
        if (weights[3] === first) return 'Exact arc and line';
        if (weights[3] > 0 && weights[3] < first) return 'Exact two-arc path';
      }
    }
  }
  return sweepRepresentations.find(item => item.value === mode)?.label ?? sweepRepresentations[0].label;
}

/** Describe stored path geometry, not its provenance or the output solid format. */
export function sweepPathGeometryLabel(path: { degree: number; controlPoints: readonly unknown[] }): string {
  if (path.degree === 1) return path.controlPoints.length === 2 ? 'Line' : 'Polyline';
  return `Degree ${path.degree} NURBS`;
}

function exactSweepMode(value: Values[string] | undefined) {
  return value === 'exact' || value === 'exact-straight' ? value : undefined;
}

/** Resolve one replacement without changing the other input in the captured command context. */
export function retargetSweep(ctx: Ctx, input: { profile: number } | { path: string }): Ctx | { error: string } {
  if ('profile' in input) {
    const node = ctx.doc.nodes[input.profile];
    if (!node || node.suppressed || (node.kind !== 'sketch' && node.kind !== 'driven-sketch'))
      return { error: 'Choose a current finished sketch as the profile.' };
    const next = { ...ctx, selection: { faces: [], edges: [], bodies: [], sketches: [input.profile] } };
    return oneProfile(next) ? next : { error: 'That sketch cannot supply the profile.' };
  }
  const direct = [input.path], path = sweepPath(ctx.doc, direct);
  return typeof path === 'string' ? { error: path } : { ...ctx, direct };
}

export const sweepCurveCommand: Command = {
  id: SWEEP_CURVE, label: 'Sweep', icon: 'cad-sweep', group: 'create', keywords: 'sweep path rail curve along tube wire spring pipe route',
  hint: 'Carry a finished sketch along a selected curve',
  available: ctx => {
    const profile = oneProfile(ctx);
    if (!profile) return needProfile(ctx);
    if (ctx.doc.nodes[profile.index].suppressed) return SWEEP_SUPPRESSED_PROFILE_NO;
    const path = pickedPath(ctx);
    return typeof path === 'string' ? no(path) : ok;
  },
  fields: (ctx, values) => {
    const p = oneProfile(ctx), rail = pickedPath(ctx);
    const options = typeof rail === 'string' ? sweepRepresentations :
      sweepRepresentations.map(item => ({ ...item, label: sweepRepresentationLabel(item.value, rail.path) }));
    const closed = values?.representation === 'exact' && typeof rail !== 'string' && closedCubic(rail.path);
    const guides = closed ? sweepGuideChoices(ctx.doc, rail.path, ctx.direct?.[0]) : [];
    const guideField: Field[] = guides.length ? [{ key: 'guide', label: 'Section guide', kind: 'choice',
      options: [{ value: '', label: 'Automatic' }, ...guides.map(({ value, label }) => ({ value, label }))],
      when: v => v.sweepFrame === 'automatic' }] : [];
    const directionFields: Field[] = closed ? sweepFixedAxes.map(axis => ({ ...axis, kind: 'number',
      when: v => v.sweepFrame === 'fixed' })) : [];
    const frameFields: Field[] = closed ? [{ key: 'sweepFrame', label: 'Section frame', kind: 'choice', options: sweepFrameOptions }] : [];
    return [{ key: 'representation', label: 'Representation', kind: 'choice', options }, ...frameFields, ...guideField, ...directionFields,
      ...(closed ? [sweepMidpointTwist, sweepMidpointScale] : []),
      ...opFields(!!(p && baseOf(ctx, p.node) && !exactSweepMode(values?.representation)))];
  },
  defaults: (ctx): Values => {
    const p = oneProfile(ctx);
    return { representation: 'faceted', guide: '', sweepFrame: 'automatic', sweepFixedX: defaultSweepDirection[0], sweepFixedY: defaultSweepDirection[1],
      sweepFixedZ: defaultSweepDirection[2], sweepTwist: 0, sweepScale: 1, ...(p && baseOf(ctx, p.node) ? { op: 'new' } : {}) };
  },
  derive: (_ctx, values, changed) => {
    if (changed.includes('sweepFrame') && values.sweepFrame !== 'automatic') return { ...values, guide: '' };
    return changed.includes('representation') ? { ...values, op: 'new' } : values;
  },
  steps: (ctx, values) => {
    const profile = oneProfile(ctx), path = pickedPath(ctx);
    return [
      { label: 'Profile', text: profile ? `Sketch ${profile.index + 1}` : 'Pick a finished sketch', done: !!profile },
      { label: 'Path', text: typeof path === 'string' ? path : `${path.name} · ${sweepPathGeometryLabel(path.path)}`, done: typeof path !== 'string' },
      { label: 'Solid', text: sweepRepresentationLabel(values.representation, typeof path === 'string' ? undefined : path.path), done: true },
    ];
  },
  build: (ctx, v) => {
    const p = oneProfile(ctx), path = pickedPath(ctx);
    if (!p || ctx.doc.nodes[p.index].suppressed) throw refusal('BAD_REFERENCE', 'Choose a current finished sketch as the profile.');
    if (typeof path === 'string') throw refusal('SWEEP_PATH', path);
    const mode = exactSweepMode(v.representation);
    if (mode) {
      if (v.op === 'join' || v.op === 'cut') throw refusal('VALUE', 'Exact Sweep creates a new body.');
      const closed = mode === 'exact' && closedCubic(path.path);
      const frameLaw: Extract<ModelNode, { kind: 'sweep-curve' }>['frameLaw'] = closed && (v.sweepFrame === 'frenet' || v.sweepFrame === 'binormal') ? v.sweepFrame
        : closed && v.sweepFrame === 'fixed' ? { kind: 'fixed', direction: [Number(v.sweepFixedX), Number(v.sweepFixedY), Number(v.sweepFixedZ)] }
        : undefined;
      if (frameLaw && v.guide) throw refusal('VALUE', 'Choose a section frame or a section guide.');
      const guide = closed && v.guide
        ? sweepGuideChoices(ctx.doc, path.path, ctx.direct?.[0]).find(item => item.value === v.guide)?.guide : undefined;
      if (closed && v.guide && !guide)
        throw refusal('VALUE', 'Choose a visible closed cubic guide with the same knots as the rail.');
      const sectionLaw = closed ? { twist: Number(v.sweepTwist ?? 0), scale: Number(v.sweepScale ?? 1) } : undefined;
      return withNode(ctx.doc, { kind: 'sweep-curve', sketch: p.index, name: path.name, path: path.path,
        ...(path.pathNode !== undefined ? { pathNode: path.pathNode, ...(path.pathPiece !== undefined ? { pathPiece: path.pathPiece } : {}) } : {}),
        mode, ...(guide ? { guide } : {}), ...(sectionLaw ? { sectionLaw } : {}), ...(frameLaw ? { frameLaw } : {}) });
    }
    return combine(withNode(ctx.doc, { kind: 'sweep-curve', sketch: p.index, name: path.name, path: path.path,
      ...(path.pathNode !== undefined ? { pathNode: path.pathNode, ...(path.pathPiece !== undefined ? { pathPiece: path.pathPiece } : {}) } : {}) }), baseOf(ctx, p.node)?.ref ?? null, v.op, ctx.preview);
  },
};

function thinDirectCurves(ctx: Ctx) {
  const d = ctx.doc.direct;
  const direct = directNow();
  if (!ctx.direct?.length || ctx.selection.sketches?.length || !d || !direct) return null;
  const out: { degree: number; knots: number[]; controlPoints: [number, number, number][]; weights: number[] }[] = [];
  for (const id of ctx.direct) {
    const o = d.objects.find(obj => obj.id === id);
    if (!o) return null;
    try {
      const g = direct.geometryOf(d, o);
      if (g.kind !== 'curve') return null;
      out.push({
        degree: g.degree,
        knots: [...g.knots],
        controlPoints: g.controlPoints.map(p => [p[0], p[1], p[2]] as [number, number, number]),
        weights: [...g.weights],
      });
    } catch { return null; }
  }
  return out;
}

function isSolidThinTarget(body: BodyResult | undefined): body is BodyResult {
  return !!body && body.topology?.kind !== 'sheet' && !body.band && !body.role;
}

function thinTargetRef(ctx: Ctx, p: ReturnType<typeof extrudeProfile>, v: Values): BodyRef | null {
  if (typeof v.target === 'string' && v.target) {
    const hit = ctx.bodies.find(b => b.key === v.target);
    if (isSolidThinTarget(hit)) return refOf(hit);
  }
  const base = p ? baseOf(ctx, p.node)?.ref ?? null : null;
  if (base) return base;
  const pickedBody = ctx.selection.bodies[0] !== undefined ? ctx.bodies[ctx.selection.bodies[0]] : undefined;
  const pickedFaceBody = ctx.selection.faces[0] !== undefined ? ctx.bodies[ctx.selection.faces[0].body] : undefined;
  const picked = isSolidThinTarget(pickedBody) ? pickedBody
    : isSolidThinTarget(pickedFaceBody) ? pickedFaceBody
      : ctx.bodies.find(isSolidThinTarget);
  return picked ? refOf(picked) : null;
}

function thinSketchEdges(ctx: Ctx): { index: number; node: SketchNode; indices: number[] } | null {
  const se = ctx.selection.sketchEdges;
  if (!se || !Array.isArray(se.indices) || se.indices.length === 0) return null;
  const node = ctx.doc.nodes[se.sketch];
  if (!node || node.kind !== 'sketch') return null;
  return { index: se.sketch, node, indices: [...se.indices] };
}

export const thinExtrudeCommand: Command = {
  id: 'thin-extrude',
  label: 'Thin extrude',
  icon: 'cad-thin-extrude',
  group: 'create',
  keywords: 'thin wall rib flange shell offset open closed extrude edge',
  hint: 'Extrude a constant-thickness wall from open/closed sketch curves or selected sketch edge(s)',
  available: ctx => {
    if (thinSketchEdges(ctx)) return ok;
    const p = extrudeProfile(ctx);
    const direct = thinDirectCurves(ctx);
    if (p) {
      if (p.node.holes?.length) return THIN_EXTRUDE_HOLES_NO;
      return ok;
    }
    if (direct?.length) return ok;
    if ((ctx.selection.sketches?.length ?? 0) > 1) return THIN_EXTRUDE_MULTI_SKETCH_NO;
    return THIN_EXTRUDE_NO_PROFILE_NO;
  },
  fields: (ctx, values) => {
    const se = thinSketchEdges(ctx);
    const p = se ? { index: se.index, node: se.node, fresh: false } : extrudeProfile(ctx);
    const direct = thinDirectCurves(ctx);
    const isOpen = !!se || !!direct?.length || (!!p && (isOpenSketch(p.node) || p.node.profile === 'curve'));
    const hasBodies = ctx.bodies.some(isSolidThinTarget);
    const fields: Field[] = [
      THIN_EXTRUDE_WALL_THICKNESS_FIELD,
      THIN_EXTRUDE_WALL_SIDE_FIELD,
      ...(isOpen ? [THIN_EXTRUDE_END_CAP_FIELD] : []),
      hasBodies ? THIN_EXTRUDE_EXTENT_TO_OBJECT_FIELD : THIN_EXTRUDE_EXTENT_FIELD,
      values?.extent === 'two-sided' ? THIN_EXTRUDE_H1_FIELD : THIN_EXTRUDE_H_FIELD,
      ...THIN_EXTRUDE_TRAILING_FIELDS,
      ...(hasBodies ? [THIN_EXTRUDE_OP_FIELD] : []),
    ];
    return fields;
  },
  defaults: ctx => {
    const se = thinSketchEdges(ctx);
    const p = se ? { index: se.index, node: se.node, fresh: false } : extrudeProfile(ctx);
    const base = p ? baseOf(ctx, p.node) : null;
    return {
      wallThickness: 2,
      wallSide: 'one-side',
      endCap: 'miter',
      extent: 'blind',
      h: 10,
      height2: 5,
      from: 0,
      draft: 0,
      draft2: 0,
      op: base ? 'join' : 'new',
    };
  },
  derive: (_ctx, v, changed) => {
    if (!changed.includes('extent') || v.extent === 'to-object') return v;
    const next = { ...v };
    delete next.endBody;
    delete next.endFace;
    return next;
  },
  onPick: (ctx, v) => {
    if (v.extent !== 'to-object') return null;
    const facePatch = ctx.selection.faces.length === 1 ? extrudeEndFaceValues(ctx, v, ctx.selection.faces[0]) : null;
    if (facePatch) return facePatch;
    if (ctx.selection.bodies.length === 1) {
      const body = ctx.bodies[ctx.selection.bodies[0]];
      if (body && body.ref?.side === 'solid') return { endBody: body.key, endFace: '' };
    }
    return null;
  },
  steps: (ctx, v) => {
    const se = thinSketchEdges(ctx);
    const p = se ? { index: se.index, node: se.node, fresh: false } : extrudeProfile(ctx);
    const direct = thinDirectCurves(ctx);
    const steps = [{
      label: 'Profile',
      text: se
        ? `Sketch ${se.index + 1} (${se.indices.length} ${se.indices.length === 1 ? 'edge' : 'edges'})`
        : direct?.length ? `${direct.length} curve(s)` : p?.fresh ? 'the picked face' : p ? `Sketch ${p.index + 1}${isOpenSketch(p.node) ? ' (open)' : ''}` : 'pick an open/closed sketch, sketch edge(s), or curve',
      done: !!p || !!direct?.length,
    }];
    if (v.extent === 'to-object') {
      const target = extrudeEndFaceTarget(ctx, v);
      const bodyKey = typeof v.endBody === 'string' && v.endBody ? v.endBody : '';
      steps.push({ label: 'To object', text: target?.face ?? (bodyKey || 'Pick a target face or body'), done: !!target || !!bodyKey });
    }
    return steps;
  },
  build: (ctx, v) => {
    const se = thinSketchEdges(ctx);
    const direct = !se ? thinDirectCurves(ctx) : null;
    const raw = se ? { index: se.index, node: se.node, fresh: false } : extrudeProfile(ctx);
    if (!raw && !direct?.length) throw refusal('VALUE', 'Thin extrude needs a sketch, sketch edge(s), or curve.');
    const p = raw ? (raw.fresh ? { ...raw, node: nativeExtrudeFace(ctx, raw.node) } : raw) : null;
    const doc = p?.fresh ? withNode(ctx.doc, p.node) : ctx.doc;

    const wallThickness = Number(v.wallThickness);
    if (!Number.isFinite(wallThickness) || wallThickness <= 0) throw refusal('VALUE', 'Wall Thickness must be greater than 0 mm.');
    const wallSide = (v.wallSide === 'other-side' || v.wallSide === 'symmetric' ? v.wallSide : 'one-side') as 'one-side' | 'other-side' | 'symmetric';
    const endCap = (v.endCap === 'round' || v.endCap === 'square' ? v.endCap : 'miter') as 'miter' | 'round' | 'square';
    const extent = (v.extent === 'symmetric' || v.extent === 'two-sided' || v.extent === 'to-object' ? v.extent : 'blind') as 'blind' | 'symmetric' | 'two-sided' | 'to-object';
    const from = Number(v.from ?? 0);
    const draft = Number(v.draft ?? 0);
    const draft2 = Number(v.draft2 ?? draft);
    const base = p ? baseOf(ctx, p.node) : null;
    const op = (v.op === 'join' || v.op === 'cut' || v.op === 'intersect' ? v.op : 'new') as 'new' | 'join' | 'cut' | 'intersect';

    let height: number | undefined;
    let height2: number | undefined;
    let toObjOut: { kind: 'body'; target: BodyRef; faces?: string[] } | undefined;

    if (extent === 'to-object') {
      const faceTarget = extrudeEndFaceTarget(ctx, v);
      if (faceTarget) {
        toObjOut = { kind: 'body', target: faceTarget.body, faces: [faceTarget.face] };
      } else if (typeof v.endBody === 'string' && v.endBody) {
        const body = ctx.bodies.find(b => b.key === v.endBody);
        if (!body) throw refusal('BAD_REFERENCE', 'Pick a target face or body for To object.');
        toObjOut = { kind: 'body', target: refOf(body) };
      } else {
        throw refusal('BAD_REFERENCE', 'Pick a target face or body for To object.');
      }
    } else if (extent === 'two-sided') {
      height = Number(v.h ?? 0);
      height2 = Number(v.height2 ?? 0);
      if (!Number.isFinite(height) || !Number.isFinite(height2) || height < 0 || height2 < 0 || !(height + height2 > 0)) {
        throw refusal('VALUE', 'Two-sided distances must be non-negative with a positive total.');
      }
    } else {
      const rawH = Number(v.h ?? 0);
      if (!Number.isFinite(rawH) || rawH === 0) throw refusal('VALUE', 'Extrude Distance must be nonzero.');
      // When cutting into a face the sketch lies on along blind extent, extrude inward along negative normal.
      height = op === 'cut' && base && extent === 'blind' ? -Math.abs(rawH) : rawH;
    }

    const node: ModelNode = {
      kind: 'thin-extrude',
      ...(p ? { sketch: p.index } : { curves: direct! }),
      ...(se ? { edgeIndices: [...se.indices] } : {}),
      wallThickness,
      wallSide,
      endCap,
      extent,
      ...(height !== undefined ? { height } : {}),
      ...(height2 !== undefined ? { height2 } : {}),
      ...(from !== 0 ? { from } : {}),
      ...(draft !== 0 ? { draft } : {}),
      ...(extent === 'two-sided' && draft2 !== draft ? { draft2 } : {}),
      ...(toObjOut ? { toObject: toObjOut } : {}),
    };
    const targetRef = op !== 'new' ? thinTargetRef(ctx, p, v) : null;
    if (op !== 'new' && !targetRef) throw refusal('VALUE', `Thin extrude '${op}' needs a target solid body.`);
    return combine(withNode(doc, node), targetRef, op, ctx.preview);
  },
  handles: (ctx, v) => {
    if (v.extent === 'to-object') return [];
    const se = thinSketchEdges(ctx);
    const p = se ? { index: se.index, node: se.node, fresh: false } : extrudeProfile(ctx);
    if (!p) return [];
    try {
      const n = planeOf(p.node).normal;
      const mid2 = se
        ? sketchEdgeSelectionMidpoint(se.node as SketchEdgeSource, se.indices, ctx.doc.parameters)
        : profileMiddle(p.node, ctx.doc.parameters);
      const midPt = toWorld(planeOf(p.node), mid2);
      const h = Number(v.h ?? 10);
      const from = Number(v.from ?? 0);
      const base = baseOf(ctx, p.node);
      const sign = v.op === 'cut' && base && (v.extent ?? 'blind') === 'blind' ? -1 : 1;
      const halfSym = v.extent === 'symmetric' ? 0.5 : 1;
      const tip = from + sign * h * halfSym;
      return [{ key: 'h', at: [midPt[0] + n[0] * tip, midPt[1] + n[1] * tip, midPt[2] + n[2] * tip], dir: [n[0] * sign, n[1] * sign, n[2] * sign], min: 0.1 }];
    } catch { return []; }
  },
};

export const profileCommands = [extrudeCommand, thinExtrudeCommand, offsetFaceCommand, revolveCommand, pipeCommand, sweepCurveCommand, loftCommand, smoothTurnCommand, ruledTurnCommand, smoothScrewCommand];
