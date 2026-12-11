// Align, Distribute, Center Between Faces & Snap Move/Copy:
// - 1:1 Face Align / Drop-to-Floor: put a planar (cardinal or arbitrary/oblique), cylindrical, or conical face
//   onto another body's face (flush or coplanar) with optional in-plane spin (`spinDeg`) and signed `gap`
//   (positive clearance or negative embed), or drop a body onto the floor.
// - Multi-Body Align (2+ bodies or placed assembly instances): align along X, Y or Z to min, center or max,
//   referenced to the first selected anchor or the collective selection bounds.
// - Multi-Body Distribute (3+ bodies or placed assembly instances): keep the two outer bodies/instances fixed
//   and evenly space the interior ones by equal center-to-center spacing or equal clear gaps.
// - Center Part Between Two Faces: pick two opposing planar faces (on a frame/housing or two wall bodies)
//   to center a body or placed assembly instance symmetrically at the exact midpoint plane between them.
// - Point-to-Point & Edge-to-Edge Snap Move/Copy: translate or duplicate a source body so a picked vertex or
//   edge midpoint/endpoint lands on one or multiple target vertices/edges, with optional axis lock.
import { CadPartLimits } from '@barocss/cad';
import { withNode } from '../doc/graph';
import { bodyKeyFor, featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import { isConstructionPlaneNode, type AlignFace, type AlignOrientation, type Axis, type BodyRef, type ModelNode, type PartInstance, type StudioDoc } from '../doc/types';
import { boundsOf } from '../engine/bounds';
import { evaluatePlaced, type BodyResult } from '../engine/evaluate';
import type { DisplayMesh } from '../engine/mesh';
import { hostOf } from '../engine/occurrences';
import { placedBase, placedDoc } from '../engine/placedDoc';
import { placementOf } from '../engine/placement';
import { constructionPlaneIndices } from '../engine/constructionPlanes';
import { refusal } from '../engine/refusal';
import { add, cross, dot, len, scale, sub, unit } from '../engine/vec3';
import { applyMat3, axisAngle, DEG, IDENTITY_MAT3, matMul, rotationMatrixToSteps, type Mat3 } from '../util/rotation';
import { refOf, selectedBodies } from './bodyRef';
import type { Command, Ctx, EdgeSel, Field, Values, VertexSel } from './commands';
import { roundFaceAxis } from './measure';
import type { Vec3 as V3 } from '../doc/refTypes';
import { r6 } from '../util/round';

type AlignMode = 'min' | 'center' | 'max';
type AlignReference = 'anchor' | 'bounds';
type DistributeMode = 'centers' | 'gaps';
type FaceKind = 'plane' | 'cylinder' | 'cone';
export type EdgeAnchor = 'midpoint' | 'start' | 'end';
export type SnapMoveMode = 'move' | 'copy';
export type SnapAxisLock = 'none' | 'x' | 'y' | 'z' | 'xy' | 'xz' | 'yz';
export interface SnapTargetSpec {
  kind: 'vertex' | 'edge';
  body: number;
  point: V3;
  edge?: number;
  label: string;
}
export type TurnStep = { axis: Axis; angle: number };
export type ArbitraryTurn =
  | 'none'
  | { axis: 0 | 1 | 2; deg: number }
  | { axis: V3; deg: number; quat: [number, number, number, number]; matrix: Mat3; steps: TurnStep[] };

const ok = { ok: true as const }, no = (reason: string) => ({ ok: false as const, reason });
const cleanCoord = (x: number) => Math.round(x * 1e9) / 1e9 || 0;
const CLEAR_GAP_TOL = 1e-6;
const AXIS_INDEX: Readonly<Record<Axis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };
const AXES: readonly Axis[] = ['x', 'y', 'z'];
const ALIGN_EDGE_LABELS: Readonly<Record<Axis, { min: string; max: string }>> = {
  x: { min: 'Min (Left)', max: 'Max (Right)' },
  y: { min: 'Min (Front)', max: 'Max (Back)' },
  z: { min: 'Min (Bottom)', max: 'Max (Top)' },
};

function cleanDeg(deg: number): number {
  const nearest = Math.round(deg);
  const v = Math.abs(deg - nearest) < 1e-12 ? nearest : deg;
  return Math.abs(v) < 1e-12 ? 0 : v;
}

/** v turned right-handed about coordinate axis k by deg (multiples of 90° come out exact). */
export function turnAbout(v: readonly number[], k: 0 | 1 | 2, deg: number): V3 {
  const a = deg * Math.PI / 180, c = Math.round(Math.cos(a) * 1e12) / 1e12, s = Math.round(Math.sin(a) * 1e12) / 1e12, i = (k + 1) % 3, j = (k + 2) % 3, out = [...v] as V3;
  out[i] = v[i] * c - v[j] * s; out[j] = v[i] * s + v[j] * c;
  return out;
}

/**
 * The minimal 3D rotation that makes unit direction `from` point along `to`:
 * - `'none'` when already aligned,
 * - `{ axis: 0 | 1 | 2, deg: ±90 | 180 }` when both directions are cardinal (±X, ±Y, ±Z),
 * - `{ axis, deg, quat, matrix, steps }` (minimal quaternion/axis-angle + kernel rotate steps) for arbitrary 3D directions,
 * - `null` only for zero-length or non-finite inputs.
 */
export function turnOnto(from: readonly number[], to: readonly number[]): ArbitraryTurn | null {
  if (from.length < 3 || to.length < 3 || !from.slice(0, 3).every(Number.isFinite) || !to.slice(0, 3).every(Number.isFinite)) {
    return null;
  }
  const lf = len([from[0], from[1], from[2]]), lt = len([to[0], to[1], to[2]]);
  if (lf < 1e-12 || lt < 1e-12) return null;
  const u = unit([from[0], from[1], from[2]]), v = unit([to[0], to[1], to[2]]);
  const axial = (w: readonly number[]) => w.filter(x => Math.abs(x) > 1e-12).length === 1
    && w.every(x => Math.abs(x) <= 1e-12 || Math.abs(Math.abs(x) - 1) <= 1e-12);
  if (axial(u) && axial(v)) {
    const c = dot(u, v);
    if (c > 0.5) return 'none';
    if (c < -0.5) return { axis: [0, 1, 2].find(k => Math.abs(u[k]) < 0.5) as 0 | 1 | 2, deg: 180 };
    const ax = cross(u, v), k = [0, 1, 2].find(i => Math.abs(ax[i]) > 0.5) as 0 | 1 | 2;
    return { axis: k, deg: ax[k] > 0 ? 90 : -90 };
  }
  const rawCr = cross(u, v), s = len(rawCr);
  const c = Math.max(-1, Math.min(1, dot(u, v)));
  if (s <= 1e-12) {
    if (c >= 0) return 'none';
    const ref: V3 = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const axis = unit(cross(u, ref));
    const matrix = axisAngle(axis, Math.PI);
    return {
      axis,
      deg: 180,
      quat: [axis[0], axis[1], axis[2], 0],
      matrix,
      steps: rotationMatrixToSteps(matrix),
    };
  }
  // Remove roundoff drift along `u` so near-180° Rodrigues matrices do not amplify `axis · u`.
  const orthoCr = sub(rawCr, scale(u, dot(rawCr, u)));
  const orthoLen = len(orthoCr);
  const axis: V3 = orthoLen > 1e-15
    ? [orthoCr[0] / orthoLen, orthoCr[1] / orthoLen, orthoCr[2] / orthoLen]
    : [rawCr[0] / s, rawCr[1] / s, rawCr[2] / s];
  const rad = Math.atan2(s, c);
  const half = rad / 2, sh = Math.sin(half);
  const matrix = axisAngle(axis, rad);
  return {
    axis,
    deg: cleanDeg(rad / DEG),
    quat: [axis[0] * sh, axis[1] * sh, axis[2] * sh, Math.cos(half)],
    matrix,
    steps: rotationMatrixToSteps(matrix),
  };
}

/** 3x3 rotation matrix corresponding to an `ArbitraryTurn`. */
export function turnMatrix(turn: ArbitraryTurn): Mat3 {
  if (turn === 'none') return IDENTITY_MAT3;
  if (typeof turn.axis === 'number') {
    const axisVec: V3 = turn.axis === 0 ? [1, 0, 0] : turn.axis === 1 ? [0, 1, 0] : [0, 0, 1];
    return axisAngle(axisVec, turn.deg * DEG);
  }
  return turn.matrix;
}

/** Rotate vector `v` by an `ArbitraryTurn`. */
export function applyTurn(v: readonly number[], turn: ArbitraryTurn): V3 {
  if (turn === 'none') return [v[0], v[1], v[2]];
  if (typeof turn.axis === 'number') return turnAbout(v, turn.axis, turn.deg);
  return applyMat3(turn.matrix, v);
}

/**
 * Compose minimal alignment rotation (`fromDir` -> `toDir`) with an in-plane spin (`spinDeg` about `spinAxis`),
 * returning the combined rotation matrix and minimal sequential kernel rotate steps.
 */
export function composeAlignRotation(
  fromDir: readonly number[],
  toDir: readonly number[],
  spinAxis: readonly number[],
  spinDeg: number,
): { matrix: Mat3; steps: TurnStep[] } | null {
  const base = turnOnto(fromDir, toDir);
  if (base === null) return null;
  const baseMat = turnMatrix(base);
  const normalizedSpin = ((spinDeg % 360) + 360) % 360;
  const hasSpin = Math.abs(normalizedSpin) > 1e-9 && Math.abs(normalizedSpin - 360) > 1e-9;
  if (!hasSpin) {
    if (base === 'none') return { matrix: IDENTITY_MAT3, steps: [] };
    if (typeof base.axis === 'number') {
      return { matrix: baseMat, steps: [{ axis: AXES[base.axis], angle: base.deg }] };
    }
    return { matrix: base.matrix, steps: base.steps };
  }
  const spinLen = len([spinAxis[0], spinAxis[1], spinAxis[2]]);
  if (spinLen < 1e-12) return null;
  const spinMat = axisAngle(unit([spinAxis[0], spinAxis[1], spinAxis[2]]), spinDeg * DEG);
  const totalMat = matMul(spinMat, baseMat);
  return { matrix: totalMat, steps: rotationMatrixToSteps(totalMat) };
}

export function alignFaceBinding(ctx: Pick<Ctx, 'doc' | 'bodies'>, pick: { body: number; face: number }): AlignFace | null {
  const body = ctx.bodies[pick.body], face = body?.mesh.faces[pick.face];
  if (!body?.ref || body.ref.side !== 'solid' || !face?.nativeAlignFace || !face.nativePlaneName) return null;
  return { feature: featureId(ctx.doc.nodes, body.ref.node), face: face.nativePlaneName, ...face.nativeAlignFace };
}

interface BodyTarget {
  kind: 'body';
  id: string;
  label: string;
  body: BodyResult;
}

interface InstanceTarget {
  kind: 'instance';
  id: string;
  label: string;
  instance: PartInstance;
}

type MultiTarget = BodyTarget | InstanceTarget;
type MultiTargetSelection =
  | { kind: 'body'; items: BodyTarget[] }
  | { kind: 'instance'; items: InstanceTarget[] }
  | { error: string };

interface FaceDatum {
  body: BodyResult;
  index: number;
  faceIndex: number;
  kind: FaceKind;
  dir: V3;
  point: V3;
  name: string;
}

function projectToPlane(point: readonly number[], planeOrigin: readonly number[], planeNormal: V3): V3 {
  const p: V3 = [point[0], point[1], point[2]];
  const o: V3 = [planeOrigin[0], planeOrigin[1], planeOrigin[2]];
  return sub(p, scale(planeNormal, dot(sub(p, o), planeNormal)));
}

function projectToLine(point: readonly number[], lineOrigin: readonly number[], lineDir: V3): V3 {
  const p: V3 = [point[0], point[1], point[2]];
  const o: V3 = [lineOrigin[0], lineOrigin[1], lineOrigin[2]];
  return add(o, scale(lineDir, dot(sub(p, o), lineDir)));
}

function extractFaceDatum(body: BodyResult | undefined, bodyIndex: number, faceIndex: number): FaceDatum | null {
  const f = body?.mesh.faces[faceIndex];
  if (!body || !f) return null;
  const name = f.name.split('+')[0];
  if (f.exact?.kind === 'plane') {
    const dir = unit(f.exact.n);
    return { body, index: bodyIndex, faceIndex, kind: 'plane', dir, point: projectToPlane(f.centroid, f.exact.o, dir), name };
  }
  if (f.kind === 'plane') {
    const dir = unit(f.normal);
    return { body, index: bodyIndex, faceIndex, kind: 'plane', dir, point: [...f.centroid] as V3, name };
  }
  if (f.exact?.kind === 'cylinder') {
    const dir = unit(f.exact.a);
    return { body, index: bodyIndex, faceIndex, kind: 'cylinder', dir, point: projectToLine(f.centroid, f.exact.c, dir), name };
  }
  if (f.revolutionAxis) {
    const dir = unit(f.revolutionAxis.a);
    return { body, index: bodyIndex, faceIndex, kind: 'cone', dir, point: projectToLine(f.centroid, f.revolutionAxis.c, dir), name };
  }
  const roundAxis = roundFaceAxis(body.mesh, faceIndex);
  if (roundAxis) {
    const dir = unit(roundAxis.dir);
    return { body, index: bodyIndex, faceIndex, kind: 'cylinder', dir, point: projectToLine(f.centroid, roundAxis.point, dir), name };
  }
  return null;
}

function hasLinkedHousing(doc: StudioDoc): boolean {
  return doc.nodes.some(n => n.kind === 'bearing' && !n.suppressed && n.housingRef !== undefined)
    || !!doc.instances?.some(i => hasLinkedHousing(i.doc));
}

function uniqueInstanceIds(ids: readonly string[] | undefined): string[] {
  if (!ids?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function findTopLevelStaticInstance(doc: StudioDoc, id: string, label: string): { instance: PartInstance } | { error: string } {
  const instances = doc.instances ?? [];
  const matches = instances.filter(i => i.id === id);
  if (id.includes('/') || matches.length !== 1) return { error: 'Select existing top-level placed parts only.' };
  const instance = matches[0];
  if (instance.hidden) return { error: `${instance.name} is hidden. Show it before ${label}.` };
  if (instance.savedPlacement) return { error: `Posed occurrences cannot be ${label} in this editor.` };
  if (instance.doc.instances?.length || instance.doc.robot || instance.joints || doc.robot) {
    return { error: `${label} supports ordinary static parts, not sub-assemblies or jointed assemblies.` };
  }
  return { instance };
}

function multiSelection(ctx: Ctx, minCount: number): MultiTargetSelection | null {
  const bodyIndices = selectedBodies(ctx.selection);
  const instanceIds = uniqueInstanceIds(ctx.instanceSelection);
  if (bodyIndices.length && instanceIds.length) {
    return { error: 'Select either bodies or placed assembly parts, not both.' };
  }
  // Two faces picked on two distinct bodies belong to 1:1 Face Align, not Multi-Body Align.
  if (ctx.selection.faces.length === 2 && !ctx.selection.bodies.length && !ctx.selection.edges.length
    && !ctx.selection.vertices?.length && ctx.selection.faces[0].body !== ctx.selection.faces[1].body) {
    return null;
  }
  if (bodyIndices.length >= minCount) {
    const items: BodyTarget[] = [];
    for (const index of bodyIndices) {
      const body = ctx.bodies[index];
      if (!body) return { error: 'Select current bodies to align or distribute.' };
      items.push({ kind: 'body', id: body.key, label: ctx.doc.bodies?.[body.key]?.name || body.key, body });
    }
    return { kind: 'body', items };
  }
  if (instanceIds.length >= minCount) {
    const items: InstanceTarget[] = [];
    for (const id of instanceIds) {
      const found = findTopLevelStaticInstance(ctx.doc, id, 'aligned or distributed');
      if ('error' in found) return found;
      items.push({ kind: 'instance', id, label: found.instance.name || id, instance: found.instance });
    }
    return { kind: 'instance', items };
  }
  return null;
}

function resolveInstanceBodiesForPlacement(ctx: Ctx, instance: PartInstance, label: string): readonly BodyResult[] {
  const cached = ctx.instanceBodies?.get(instance.id);
  if (cached?.length) return cached;
  if (ctx.selectedInstance?.id === instance.id && ctx.selectedInstance.bodies.length) return ctx.selectedInstance.bodies;
  const placed = ctx.placedInstances?.find(p => p.id === instance.id);
  if (placed?.bodies.length) return placed.bodies;
  const evaluated = evaluatePlaced(placedDoc(instance, ctx.doc), placedBase(instance, ctx.doc), placementOf(instance), 0, 1);
  if (!evaluated.ok || !evaluated.bodies.length) {
    throw refusal('ALIGN_PICK', `Could not read geometry bounds for ${label}.`);
  }
  return evaluated.bodies;
}

function resolveBounds(ctx: Ctx, target: MultiTarget): { min: V3; max: V3 } {
  if (target.kind === 'body') {
    const { min, max } = target.body.mesh.bounds;
    return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
  }
  const bodies = resolveInstanceBodiesForPlacement(ctx, target.instance, target.label);
  const { min, max } = boundsOf(bodies);
  return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
}

function assertMovableInstance(doc: StudioDoc, instance: PartInstance, label: string): void {
  if (hasLinkedHousing(doc)) {
    throw refusal('ALIGN_PICK', `${label}: linked bearing housings require individual placement review first.`);
  }
  if (instance.grounded) {
    throw refusal('ALIGN_PICK', `${label}: ${instance.name} is fixed in place. Unfix it or keep it as the fixed anchor/end.`);
  }
  if (instance.pattern || doc.instancePatterns?.some(p => p.seed === instance.id)) {
    throw refusal('ALIGN_PICK', `${label}: ${instance.name} belongs to a pattern. Move its seed separately or edit the pattern.`);
  }
  if (doc.mates?.some(m => hostOf(m.a.part) === instance.id || hostOf(m.b.part) === instance.id)) {
    throw refusal('PART_MATED', `${label}: ${instance.name} is connected by a mate. Constrained parts are positioned by mates.`);
  }
  if (doc.assemblyCuts?.some(c => c.targets.some(t => hostOf(t) === instance.id))) {
    throw refusal('ALIGN_PICK', `${label}: ${instance.name} has an assembly cut. Move cut targets separately.`);
  }
}

function validateMovableInstance(doc: StudioDoc, instance: PartInstance, axis: 0 | 1 | 2, delta: number, label: string): [number, number, number] {
  assertMovableInstance(doc, instance, label);
  const next: [number, number, number] = [...instance.position];
  next[axis] = r6(instance.position[axis] + delta);
  if (!next.every(Number.isFinite)) {
    throw refusal('VALUE', `${label}: the requested position is outside the finite coordinate range.`);
  }
  return next;
}

function validateMovableInstance3D(doc: StudioDoc, instance: PartInstance, delta: V3, label: string): [number, number, number] {
  assertMovableInstance(doc, instance, label);
  const next: [number, number, number] = [
    cleanCoord(instance.position[0] + delta[0]),
    cleanCoord(instance.position[1] + delta[1]),
    cleanCoord(instance.position[2] + delta[2]),
  ];
  if (!next.every(x => Number.isFinite(x) && Math.abs(x) <= CadPartLimits.length)) {
    throw refusal('VALUE', `${label}: the requested position exceeds the finite ±${CadPartLimits.length} mm coordinate limit.`);
  }
  return next;
}

function parseAxis(raw: unknown, label: string): Axis {
  if (raw === 'x' || raw === 'y' || raw === 'z') return raw;
  throw refusal('VALUE', `${label}: choose axis x, y, or z.`);
}

function parseAlignMode(raw: unknown): AlignMode {
  if (raw === 'min' || raw === 'center' || raw === 'max') return raw;
  throw refusal('VALUE', 'Align: choose mode min, center, or max.');
}

function parseAlignReference(raw: unknown): AlignReference {
  if (raw === 'anchor' || raw === 'bounds') return raw;
  throw refusal('VALUE', 'Align: choose reference anchor or bounds.');
}

function parseDistributeMode(raw: unknown): DistributeMode {
  if (raw === 'centers' || raw === 'gaps') return raw;
  throw refusal('VALUE', 'Distribute: choose mode centers or gaps.');
}

function parseOrientation(raw: unknown, fallback: AlignOrientation): AlignOrientation {
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'flush' || raw === 'coplanar') return raw;
  throw refusal('VALUE', 'Align: choose orientation flush or coplanar.');
}

function axisCoord(bounds: { min: V3; max: V3 }, k: 0 | 1 | 2, mode: AlignMode): number {
  if (mode === 'min') return bounds.min[k];
  if (mode === 'max') return bounds.max[k];
  return (bounds.min[k] + bounds.max[k]) / 2;
}

function applyAxisDeltas(
  ctx: Ctx,
  selection: Extract<MultiTargetSelection, { kind: 'body' | 'instance' }>,
  axis: Axis,
  deltas: ReadonlyMap<string, number>,
  label: string,
  noChangeMessage: string,
): StudioDoc {
  const k = AXIS_INDEX[axis];
  const anyMove = [...deltas.values()].some(d => Math.abs(d) > 1e-6);
  if (!anyMove) throw refusal('NO_CHANGE', noChangeMessage);
  if (selection.kind === 'body') {
    let doc = ctx.doc;
    for (const item of selection.items) {
      const d = r6(deltas.get(item.id) ?? 0);
      if (Math.abs(d) <= 1e-6) continue;
      const offset: V3 = [0, 0, 0];
      offset[k] = d;
      doc = withNode(doc, { kind: 'translate', parent: refOf(item.body), offset });
    }
    return doc;
  }
  const nextPositions = new Map<string, [number, number, number]>();
  for (const item of selection.items) {
    const d = r6(deltas.get(item.id) ?? 0);
    if (Math.abs(d) <= 1e-6) continue;
    nextPositions.set(item.id, validateMovableInstance(ctx.doc, item.instance, k, d, label));
  }
  if (!nextPositions.size) throw refusal('NO_CHANGE', noChangeMessage);
  return {
    ...ctx.doc,
    instances: (ctx.doc.instances ?? []).map(inst => {
      const position = nextPositions.get(inst.id);
      return position ? { ...inst, position } : inst;
    }),
  };
}

function buildMultiAlign(ctx: Ctx, selection: Extract<MultiTargetSelection, { kind: 'body' | 'instance' }>, v: Values): StudioDoc {
  const axis = parseAxis(v.axis ?? 'x', 'Align');
  const mode = parseAlignMode(v.mode ?? 'min');
  const reference = parseAlignReference(v.reference ?? 'anchor');
  const k = AXIS_INDEX[axis];
  const bounded = selection.items.map(item => ({ item, bounds: resolveBounds(ctx, item) }));
  let targetCoord: number;
  if (reference === 'anchor') {
    targetCoord = axisCoord(bounded[0].bounds, k, mode);
  } else {
    const lo = Math.min(...bounded.map(b => b.bounds.min[k]));
    const hi = Math.max(...bounded.map(b => b.bounds.max[k]));
    targetCoord = mode === 'min' ? lo : mode === 'max' ? hi : (lo + hi) / 2;
  }
  const deltas = new Map<string, number>();
  for (const { item, bounds } of bounded) {
    const d = r6(targetCoord - axisCoord(bounds, k, mode));
    deltas.set(item.id, Math.abs(d) <= 1e-6 ? 0 : d);
  }
  const noun = selection.kind === 'instance' ? 'parts' : 'bodies';
  return applyAxisDeltas(ctx, selection, axis, deltas, 'Align', `The selected ${noun} are already aligned.`);
}

function buildDistribute(ctx: Ctx, selection: Extract<MultiTargetSelection, { kind: 'body' | 'instance' }>, v: Values): StudioDoc {
  const axis = parseAxis(v.axis ?? 'x', 'Distribute');
  const mode = parseDistributeMode(v.mode ?? 'gaps');
  const k = AXIS_INDEX[axis];
  const bounded = selection.items.map((item, order) => ({ item, order, bounds: resolveBounds(ctx, item) }));
  const sorted = [...bounded].sort((a, b) => {
    const ca = (a.bounds.min[k] + a.bounds.max[k]) / 2;
    const cb = (b.bounds.min[k] + b.bounds.max[k]) / 2;
    if (Math.abs(ca - cb) > 1e-9) return ca - cb;
    if (Math.abs(a.bounds.min[k] - b.bounds.min[k]) > 1e-9) return a.bounds.min[k] - b.bounds.min[k];
    if (Math.abs(a.bounds.max[k] - b.bounds.max[k]) > 1e-9) return a.bounds.max[k] - b.bounds.max[k];
    return a.order - b.order;
  });
  const n = sorted.length;
  const deltas = new Map<string, number>();
  deltas.set(sorted[0].item.id, 0);
  deltas.set(sorted[n - 1].item.id, 0);
  const noun = selection.kind === 'instance' ? 'parts' : 'bodies';
  if (mode === 'centers') {
    const firstCenter = (sorted[0].bounds.min[k] + sorted[0].bounds.max[k]) / 2;
    const lastCenter = (sorted[n - 1].bounds.min[k] + sorted[n - 1].bounds.max[k]) / 2;
    const step = (lastCenter - firstCenter) / (n - 1);
    for (let j = 1; j < n - 1; j++) {
      const currentCenter = (sorted[j].bounds.min[k] + sorted[j].bounds.max[k]) / 2;
      const d = r6(firstCenter + j * step - currentCenter);
      deltas.set(sorted[j].item.id, Math.abs(d) <= 1e-6 ? 0 : d);
    }
  } else {
    const avail = sorted[n - 1].bounds.min[k] - sorted[0].bounds.max[k];
    let midSpan = 0;
    for (let j = 1; j < n - 1; j++) midSpan += sorted[j].bounds.max[k] - sorted[j].bounds.min[k];
    if (avail + CLEAR_GAP_TOL < midSpan) {
      const sameRounded = r6(avail) === r6(midSpan);
      const availText = sameRounded ? cleanCoord(avail) : r6(avail);
      const reqText = sameRounded ? cleanCoord(midSpan) : r6(midSpan);
      throw refusal(
        'NO_ROOM',
        `Not enough room along ${axis.toUpperCase()} for equal clear gaps: ${availText} mm available span vs. ${reqText} mm required for the interior ${noun}. Move the outer ends farther apart or use Equal centers.`,
      );
    }
    const rawGap = (avail - midSpan) / (n - 1);
    const gap = rawGap < 0 ? 0 : rawGap;
    let cursor = sorted[0].bounds.max[k];
    for (let j = 1; j < n - 1; j++) {
      const targetMin = cursor + gap;
      const d = r6(targetMin - sorted[j].bounds.min[k]);
      deltas.set(sorted[j].item.id, Math.abs(d) <= 1e-6 ? 0 : d);
      cursor = targetMin + (sorted[j].bounds.max[k] - sorted[j].bounds.min[k]);
    }
  }
  return applyAxisDeltas(ctx, selection, axis, deltas, 'Distribute', `The selected ${noun} are already evenly distributed.`);
}

function sourceFacePair(ctx: Ctx): { source: FaceDatum; target: FaceDatum | null } | null {
  if (ctx.instanceSelection?.length) return null;
  const { faces, edges, bodies, vertices } = ctx.selection;
  if (edges.length || bodies.length || vertices?.length) return null;
  if (faces.length === 1) {
    const src = extractFaceDatum(ctx.bodies[faces[0].body], faces[0].body, faces[0].face);
    return src ? { source: src, target: null } : null;
  }
  if (faces.length === 2 && faces[0].body !== faces[1].body) {
    const src = extractFaceDatum(ctx.bodies[faces[0].body], faces[0].body, faces[0].face);
    const dst = extractFaceDatum(ctx.bodies[faces[1].body], faces[1].body, faces[1].face);
    return src && dst ? { source: src, target: dst } : null;
  }
  return null;
}

function source(ctx: Ctx): FaceDatum | null {
  return sourceFacePair(ctx)?.source ?? null;
}

const wholeBody = (ctx: Ctx) => !ctx.instanceSelection?.length && ctx.selection.bodies.length === 1 && !ctx.selection.faces.length && !ctx.selection.edges.length && !ctx.selection.vertices?.length ? ctx.bodies[ctx.selection.bodies[0]] : undefined;

const targetDatum = (v: Values): { dir: V3; point: V3; kind: FaceKind } | null => {
  if (v.target !== 'face' || v.tnx === undefined || v.tny === undefined || v.tnz === undefined
    || v.tcx === undefined || v.tcy === undefined || v.tcz === undefined) return null;
  const dir: V3 = [Number(v.tnx), Number(v.tny), Number(v.tnz)];
  const point: V3 = [Number(v.tcx), Number(v.tcy), Number(v.tcz)];
  if (!dir.every(Number.isFinite) || !point.every(Number.isFinite) || len(dir) < 1e-12) return null;
  const kind: FaceKind = v.tkind === 'cylinder' || v.tkind === 'cone' ? v.tkind : 'plane';
  return { dir: unit(dir), point, kind };
};

export function awaitingAlignTarget(values: Values): boolean {
  return values.target === 'face' && !targetDatum(values);
}

const ALIGN_AXIS_OPTIONS = [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }];
const ALIGN_REF_OPTIONS = [{ value: 'anchor', label: 'First selected (anchor)' }, { value: 'bounds', label: 'Selection bounds' }];
const MULTI_ALIGN_FIELDS_BY_AXIS: Readonly<Record<Axis, Field[]>> = {
  x: [
    { key: 'axis', label: 'Axis', kind: 'choice', options: ALIGN_AXIS_OPTIONS },
    { key: 'mode', label: 'Align to', kind: 'choice', options: [{ value: 'min', label: ALIGN_EDGE_LABELS.x.min }, { value: 'center', label: 'Center' }, { value: 'max', label: ALIGN_EDGE_LABELS.x.max }] },
    { key: 'reference', label: 'Reference', kind: 'choice', options: ALIGN_REF_OPTIONS },
  ],
  y: [
    { key: 'axis', label: 'Axis', kind: 'choice', options: ALIGN_AXIS_OPTIONS },
    { key: 'mode', label: 'Align to', kind: 'choice', options: [{ value: 'min', label: ALIGN_EDGE_LABELS.y.min }, { value: 'center', label: 'Center' }, { value: 'max', label: ALIGN_EDGE_LABELS.y.max }] },
    { key: 'reference', label: 'Reference', kind: 'choice', options: ALIGN_REF_OPTIONS },
  ],
  z: [
    { key: 'axis', label: 'Axis', kind: 'choice', options: ALIGN_AXIS_OPTIONS },
    { key: 'mode', label: 'Align to', kind: 'choice', options: [{ value: 'min', label: ALIGN_EDGE_LABELS.z.min }, { value: 'center', label: 'Center' }, { value: 'max', label: ALIGN_EDGE_LABELS.z.max }] },
    { key: 'reference', label: 'Reference', kind: 'choice', options: ALIGN_REF_OPTIONS },
  ],
};
const ALIGN_TARGET_FLOOR_ONLY = [{ value: 'floor', label: 'The floor (Z 0)' }];
const ALIGN_TARGET_FACE_FLOOR = [{ value: 'face', label: 'A face' }, { value: 'floor', label: 'The floor (Z 0)' }];
const ALIGN_TARGET_ALL = [{ value: 'face', label: 'A face' }, { value: 'plane', label: 'Construction plane' }, { value: 'floor', label: 'The floor (Z 0)' }];
const ALIGN_ORIENT_AXIAL_OPTIONS = [{ value: 'coplanar', label: 'Same axis' }, { value: 'flush', label: 'Opposing axis' }];
const ALIGN_ORIENT_PLANAR_OPTIONS = [{ value: 'flush', label: 'Flush (opposing)' }, { value: 'coplanar', label: 'Coplanar (same side)' }];

function multiAlignFields(values?: Values): Field[] {
  const axis: Axis = values?.axis === 'y' || values?.axis === 'z' ? values.axis : 'x';
  return MULTI_ALIGN_FIELDS_BY_AXIS[axis];
}

function targetValuesFromDatum(datum: FaceDatum): Values {
  return {
    target: 'face',
    tnx: datum.dir[0],
    tny: datum.dir[1],
    tnz: datum.dir[2],
    tcx: datum.point[0],
    tcy: datum.point[1],
    tcz: datum.point[2],
    tkind: datum.kind,
    tname: datum.name,
    targetBody: datum.index,
    targetFace: datum.faceIndex,
  };
}

const ALIGN_NO_TARGET = no('Select two or more bodies/parts to align, pick a planar, cylindrical, or conical face to mate, or select one body to drop on the floor.');
const DISTRIBUTE_NEED_THREE = no('Select three or more bodies or placed parts to distribute.');
const DISTRIBUTE_MISSING_STEPS = [{ label: 'Bodies', text: 'select three or more bodies or parts', done: false }] as const;
const SNAP_MOVE_NO_TARGET = no('Pick a source vertex or edge (or Shift-pick source and target vertices/edges across bodies) to snap move or copy.');
const SNAP_MOVE_FALLBACK_DEFAULTS: Values = { mode: 'move', sourceAnchor: 'midpoint', targetAnchor: 'midpoint', axisLock: 'none' };

export const alignCommand: Command = {
  id: 'align', label: 'Align', icon: 'cad-align', group: 'modify', shortcut: 'A',
  keywords: 'place on put mate snap floor ground drop touch stack flush coplanar spin rotate oblique cylinder cone concentric multi align min center max left right front back top bottom anchor bounds plane construction',
  hint: 'Align 2+ bodies/parts along X/Y/Z, mate planar/oblique/cylindrical/conical faces or construction planes with spin and gap, or drop a body on the floor',
  available: ctx => {
    const multi = multiSelection(ctx, 2);
    if (multi) return 'error' in multi ? no(multi.error) : ok;
    return source(ctx) || wholeBody(ctx) ? ok : ALIGN_NO_TARGET;
  },
  fields: (ctx, values) => {
    const multi = multiSelection(ctx, 2);
    if (multi && !('error' in multi)) return multiAlignFields(values);
    const s = source(ctx);
    const planes = constructionPlaneIndices(ctx.doc.nodes);
    const axialTarget = s !== null && s.kind !== 'plane' && (values?.tkind === 'cylinder' || values?.tkind === 'cone');
    return [
      {
        key: 'target', label: 'Onto', kind: 'choice',
        options: s
          ? (s.kind === 'plane' && planes.length ? ALIGN_TARGET_ALL : ALIGN_TARGET_FACE_FLOOR)
          : ALIGN_TARGET_FLOOR_ONLY,
      },
      {
        key: 'planeIndex', label: 'Plane', kind: 'choice',
        options: planes.map(i => ({ value: String(i), label: featureLabel(ctx.doc.nodes[i], i, ctx.doc.nodes) })),
        when: v => v.target === 'plane',
      },
      {
        key: 'orientation',
        label: 'Orientation',
        kind: 'choice',
        options: axialTarget ? ALIGN_ORIENT_AXIAL_OPTIONS : ALIGN_ORIENT_PLANAR_OPTIONS,
        when: v => v.target === 'face',
      },
      {
        key: 'align',
        label: 'Line up',
        kind: 'choice',
        options: axialTarget
          ? [{ value: 'touch', label: 'Coaxial only' }, { value: 'centre', label: 'Coaxial, middles lined up' }]
          : [{ value: 'touch', label: 'Touch only' }, { value: 'centre', label: 'Touch, middles lined up' }],
        when: v => v.target === 'face' || v.target === 'plane',
      },
      { key: 'spinDeg', label: 'Spin', kind: 'deg', min: -360, max: 360, step: 15, when: v => !!s && (v.target === 'face' || v.target === 'floor') },
      { key: 'gap', label: 'Gap', kind: 'mm', min: -CadPartLimits.length, max: CadPartLimits.length },
    ];
  },
  defaults: (ctx): Values => {
    const multi = multiSelection(ctx, 2);
    if (multi && !('error' in multi)) return { axis: 'x', mode: 'min', reference: 'anchor' };
    const planes = constructionPlaneIndices(ctx.doc.nodes);
    const planeDefault = planes.length ? String(planes[planes.length - 1]) : '';
    const pair = sourceFacePair(ctx);
    if (pair?.target) {
      const bothAxial = pair.source.kind !== 'plane' && pair.target.kind !== 'plane';
      return {
        ...targetValuesFromDatum(pair.target),
        planeIndex: planeDefault,
        orientation: bothAxial ? 'coplanar' : 'flush',
        align: 'centre',
        spinDeg: 0,
        gap: 0,
      };
    }
    return {
      target: pair?.source ? 'face' : 'floor',
      planeIndex: planeDefault,
      orientation: pair?.source && pair.source.kind !== 'plane' ? 'coplanar' : 'flush',
      align: 'centre',
      spinDeg: 0,
      gap: 0,
    };
  },
  steps: (ctx, v) => {
    const multi = multiSelection(ctx, 2);
    if (multi && !('error' in multi)) {
      const noun = multi.kind === 'instance' ? 'Parts' : 'Bodies';
      const refText = v.reference === 'bounds' ? 'selection bounds' : `anchor ${multi.items[0].label}`;
      return [{ label: noun, text: `${multi.items.length} selected · ${refText}`, done: true }];
    }
    const s = source(ctx), b = wholeBody(ctx);
    const kindWord = s?.kind === 'cylinder' ? 'cylinder' : s?.kind === 'cone' ? 'cone' : 'face';
    return [
      { label: 'Move', text: s ? `${kindWord} ${s.name}` : b ? 'the body (its lowest point)' : 'pick a face or a body', done: !!(s || b) },
      ...(awaitingAlignTarget(v) ? [{ label: 'Target', text: 'click a planar, cylindrical, or conical face of another body', done: false }] : []),
    ];
  },
  onPick: (ctx, v, hit) => {
    const s = source(ctx); if (!s || !hit.face) return null;
    if (hit.face.body === s.index) return { error: 'Pick a face of another body to put it on.' };
    const datum = extractFaceDatum(ctx.bodies[hit.face.body], hit.face.body, hit.face.face);
    if (!datum) return { error: 'Pick a planar, cylindrical, or conical face to align onto.' };
    const bothAxial = s.kind !== 'plane' && datum.kind !== 'plane';
    const orientation = v.orientation === 'flush' || v.orientation === 'coplanar'
      ? (v.targetFace === undefined ? (bothAxial ? 'coplanar' : 'flush') : v.orientation)
      : (bothAxial ? 'coplanar' : 'flush');
    const next: Values = { ...v, ...targetValuesFromDatum(datum), orientation };
    return next;
  },
  build: (ctx, v) => {
    const multi = multiSelection(ctx, 2);
    if (multi) {
      if ('error' in multi) throw refusal('ALIGN_PICK', multi.error);
      return buildMultiAlign(ctx, multi, v);
    }
    const s = source(ctx), body = s?.body ?? wholeBody(ctx); if (!body) throw refusal('ALIGN_PICK', 'Pick the face of the body to move.');
    const gap = Number(v.gap ?? 0);
    if (!Number.isFinite(gap) || Math.abs(gap) > CadPartLimits.length) {
      throw refusal('VALUE', `Align: enter a Gap from −${CadPartLimits.length} to ${CadPartLimits.length} mm.`);
    }
    const spinDeg = Number(v.spinDeg ?? 0);
    if (!Number.isFinite(spinDeg) || Math.abs(spinDeg) > 360) {
      throw refusal('VALUE', 'Align: enter a Spin angle from −360° to 360°.');
    }
    const targetPick = { body: Number(v.targetBody), face: Number(v.targetFace) };
    const t = v.target === 'floor' && s
      ? { dir: [0, 0, 1] as V3, point: [s.point[0], s.point[1], 0] as V3, kind: 'plane' as FaceKind }
      : targetDatum(v);
    const defaultOrientation: AlignOrientation = s && t && s.kind !== 'plane' && t.kind !== 'plane' ? 'coplanar' : 'flush';
    const orientation = parseOrientation(v.orientation, defaultOrientation);
    const sourceBinding = s && s.kind === 'plane' ? alignFaceBinding(ctx, ctx.selection.faces[0]) : null;
    if (v.target === 'plane') {
      const planeIdx = Number(v.planeIndex);
      if (!sourceBinding) throw refusal('ALIGN_PICK', 'Select a named flat face on a solid to align onto the construction plane.');
      const targetPlane = ctx.doc.nodes[planeIdx];
      if (!Number.isInteger(planeIdx) || !targetPlane || !isConstructionPlaneNode(targetPlane) || targetPlane.suppressed) {
        throw refusal('ALIGN_PICK', 'Choose an active construction plane.');
      }
      return withNode(ctx.doc, {
        kind: 'align',
        version: 1,
        parent: refOf(body),
        source: sourceBinding,
        target: { plane: planeIdx },
        gap,
        lineUp: v.align === 'centre' ? 'centre' : 'touch',
      });
    }
    const targetBinding = v.target === 'face' && t?.kind === 'plane' && Number.isInteger(targetPick.body) && Number.isInteger(targetPick.face)
      ? alignFaceBinding(ctx, targetPick)
      : null;
    if (sourceBinding && targetBinding && targetPick.body !== s?.index && !ctx.doc.instances?.length) {
      return withNode(ctx.doc, {
        kind: 'align',
        version: 1,
        parent: refOf(body),
        source: sourceBinding,
        target: { ...targetBinding, body: refOf(ctx.bodies[targetPick.body]) },
        gap,
        lineUp: v.align === 'centre' ? 'centre' : 'touch',
        ...(orientation !== 'flush' ? { orientation } : {}),
        ...(Math.abs(spinDeg) > 1e-9 ? { spinDeg } : {}),
      });
    }
    const { min, max } = body.mesh.bounds, pivot = [0, 1, 2].map(k => cleanCoord((min[k] + max[k]) / 2)) as V3;
    let parent = refOf(body), doc = ctx.doc, delta: V3;
    if (!s) {
      // Whole body down (or up) onto the floor (with signed gap).
      delta = [0, 0, cleanCoord(gap - min[2])];
    } else {
      if (!t) throw refusal('ALIGN_PICK', 'Click a planar, cylindrical, or conical face of another body to align onto (or choose the floor).');
      const want: V3 = orientation === 'coplanar' ? t.dir : [-t.dir[0], -t.dir[1], -t.dir[2]];
      const composed = composeAlignRotation(s.dir, want, t.dir, spinDeg);
      if (!composed) throw refusal('ALIGN_TURN', 'The picked faces have invalid normal or axis directions.');
      let c = s.point;
      for (const step of composed.steps) {
        doc = withNode(doc, { kind: 'rotate', parent, axis: step.axis, angle: step.angle, pivot } as ModelNode);
        parent = { node: doc.nodes.length - 1, side: 'solid' };
      }
      if (composed.steps.length) {
        c = add(applyMat3(composed.matrix, sub(s.point, pivot)), pivot);
      }
      const n = t.dir;
      const diff = sub(t.point, c);
      if (s.kind !== 'plane' && t.kind !== 'plane' && v.target === 'face') {
        // Coaxial / concentric alignment between cylindrical/conical faces.
        if (v.align === 'centre') {
          delta = add(diff, scale(n, gap)).map(cleanCoord) as V3;
        } else {
          const perp = sub(diff, scale(n, dot(diff, n)));
          delta = add(perp, scale(n, gap)).map(cleanCoord) as V3;
        }
      } else if (v.align === 'centre' && v.target === 'face') {
        delta = add(diff, scale(n, gap)).map(cleanCoord) as V3;
      } else {
        const along = dot(diff, n) + gap;
        delta = scale(n, along).map(cleanCoord) as V3;
      }
    }
    if (doc === ctx.doc && delta.every(x => Math.abs(x) <= 1e-6)) throw refusal('NO_CHANGE', 'It is already there.');
    return delta.every(x => Math.abs(x) <= 1e-9) ? doc : withNode(doc, { kind: 'translate', parent, offset: delta });
  },
};

const DISTRIBUTE_FIELDS: readonly Field[] = [
  { key: 'axis', label: 'Axis', kind: 'choice', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }] },
  { key: 'mode', label: 'Spacing', kind: 'choice', options: [{ value: 'gaps', label: 'Equal gaps' }, { value: 'centers', label: 'Equal centers' }] },
];
const DISTRIBUTE_DEFAULTS: Values = { axis: 'x', mode: 'gaps' };
const SNAP_MOVE_FIELDS: readonly Field[] = [
  {
    key: 'mode',
    label: 'Mode',
    kind: 'choice',
    options: [{ value: 'move', label: 'Move (1:1)' }, { value: 'copy', label: 'Copy to targets' }],
  },
  {
    key: 'sourceAnchor',
    label: 'Source point',
    kind: 'choice',
    options: [{ value: 'midpoint', label: 'Midpoint' }, { value: 'start', label: 'Start vertex' }, { value: 'end', label: 'End vertex' }],
    when: v => v.skind === 'edge',
  },
  {
    key: 'targetAnchor',
    label: 'Target point',
    kind: 'choice',
    options: [{ value: 'midpoint', label: 'Midpoint' }, { value: 'start', label: 'Start vertex' }, { value: 'end', label: 'End vertex' }],
    when: v => v.tkind === 'edge' || parseSnapTargets(v.targets).some(t => t.kind === 'edge'),
  },
  {
    key: 'axisLock',
    label: 'Axis lock',
    kind: 'choice',
    options: [
      { value: 'none', label: 'Free (XYZ)' },
      { value: 'x', label: 'X only' },
      { value: 'y', label: 'Y only' },
      { value: 'z', label: 'Z only' },
      { value: 'xy', label: 'XY plane' },
      { value: 'xz', label: 'XZ plane' },
      { value: 'yz', label: 'YZ plane' },
    ],
  },
];
const CENTER_BETWEEN_FACES_FIELDS: readonly Field[] = [
  {
    key: 'lineUp',
    label: 'Line up',
    kind: 'choice',
    options: [
      { value: 'plane', label: 'Midpoint plane only' },
      { value: 'center', label: 'Midpoint & face center' },
    ],
  },
];

export const distributeCommand: Command = {
  id: 'distribute', label: 'Distribute', icon: 'cad-distribute', group: 'modify',
  keywords: 'distribute space spacing evenly equal gap gaps center centers spread layout array multi align',
  hint: 'Evenly distribute 3+ bodies or placed parts along X, Y or Z by centers or clear gaps (outer two stay fixed)',
  available: ctx => {
    const multi = multiSelection(ctx, 3);
    if (!multi) return DISTRIBUTE_NEED_THREE;
    return 'error' in multi ? no(multi.error) : ok;
  },
  fields: () => DISTRIBUTE_FIELDS,
  defaults: () => DISTRIBUTE_DEFAULTS,
  steps: (ctx) => {
    const multi = multiSelection(ctx, 3);
    if (!multi || 'error' in multi) return [...DISTRIBUTE_MISSING_STEPS];
    const noun = multi.kind === 'instance' ? 'Parts' : 'Bodies';
    return [{ label: noun, text: `${multi.items.length} selected · outer two stay fixed`, done: true }];
  },
  build: (ctx, v) => {
    const multi = multiSelection(ctx, 3);
    if (!multi) throw refusal('ALIGN_PICK', 'Select three or more bodies or placed parts to distribute.');
    if ('error' in multi) throw refusal('ALIGN_PICK', multi.error);
    return buildDistribute(ctx, multi, v);
  },
};

// --- Point-to-Point & Edge-to-Edge Snap Move ---

/** Compute an edge's midpoint, start, or end point in world mm (handles straight edges, arcs, and circles). */
export function edgeAnchorPoint(mesh: DisplayMesh, edgeIndex: number, anchor: EdgeAnchor = 'midpoint'): V3 | null {
  const e = mesh.edges[edgeIndex];
  if (!e) return null;
  if (anchor === 'start') return [e.a[0], e.a[1], e.a[2]];
  if (anchor === 'end') return [e.b[0], e.b[1], e.b[2]];
  if (e.straight) return [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
  if (e.nativeCircle && len(sub(e.a, e.b)) < 1e-6) {
    return [e.nativeCircle.centre[0], e.nativeCircle.centre[1], e.nativeCircle.centre[2]];
  }
  const segs: [V3, V3][] = [];
  let total = 0;
  for (let s = 0; 2 * s < mesh.edgeOfSegment.length; s++) {
    if (mesh.edgeOfSegment[2 * s] !== edgeIndex) continue;
    const o = 6 * s;
    const p: V3 = [mesh.edgeLines[o], mesh.edgeLines[o + 1], mesh.edgeLines[o + 2]];
    const q: V3 = [mesh.edgeLines[o + 3], mesh.edgeLines[o + 4], mesh.edgeLines[o + 5]];
    segs.push([p, q]);
    total += len(sub(q, p));
  }
  if (segs.length && total > 1e-12) {
    let remain = total / 2;
    for (const [p, q] of segs) {
      const segLen = len(sub(q, p));
      if (remain <= segLen || segLen === 0) {
        const t = segLen > 0 ? Math.max(0, Math.min(1, remain / segLen)) : 0;
        return add(p, scale(sub(q, p), t));
      }
      remain -= segLen;
    }
  }
  return [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
}

type SnapEndpoint =
  | { kind: 'vertex'; body: number; point: V3; label: string }
  | { kind: 'edge'; body: number; edge: number; point: V3; label: string };

function parseEdgeAnchor(raw: unknown, fallback: EdgeAnchor = 'midpoint'): EdgeAnchor {
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'midpoint' || raw === 'start' || raw === 'end') return raw;
  throw refusal('VALUE', 'Snap Move: choose anchor midpoint, start, or end.');
}

function parseAxisLock(raw: unknown): SnapAxisLock {
  if (raw === undefined || raw === '') return 'none';
  if (raw === 'none' || raw === 'x' || raw === 'y' || raw === 'z' || raw === 'xy' || raw === 'xz' || raw === 'yz') return raw;
  throw refusal('VALUE', 'Snap Move: choose axis lock none, x, y, z, xy, xz, or yz.');
}

function parseSnapMoveMode(raw: unknown): SnapMoveMode {
  if (raw === undefined || raw === '') return 'move';
  if (raw === 'move' || raw === 'copy') return raw;
  throw refusal('VALUE', 'Snap Move: choose mode move or copy.');
}

function parseCenterLineUp(raw: unknown): 'plane' | 'center' {
  if (raw === undefined || raw === '') return 'plane';
  if (raw === 'plane' || raw === 'center') return raw;
  throw refusal('VALUE', 'Center Between Faces: choose line up plane or center.');
}

function fmtPt(p: readonly number[]): string {
  return `(${p.map(x => Math.round(x * 100) / 100).join(', ')})`;
}

function edgeEndpoint(ctx: Ctx, sel: EdgeSel, anchor: EdgeAnchor): SnapEndpoint | null {
  const body = ctx.bodies[sel.body];
  if (!body) return null;
  const pt = edgeAnchorPoint(body.mesh, sel.edge, anchor);
  if (!pt) return null;
  const name = body.mesh.edges[sel.edge]?.names[0] ?? `edge ${sel.edge}`;
  return { kind: 'edge', body: sel.body, edge: sel.edge, point: pt, label: `${name} (${anchor})` };
}

function vertexEndpoint(ctx: Ctx, sel: VertexSel): SnapEndpoint | null {
  if (!ctx.bodies[sel.body] || !sel.at.every(Number.isFinite)) return null;
  const pt: V3 = [sel.at[0], sel.at[1], sel.at[2]];
  return { kind: 'vertex', body: sel.body, point: pt, label: `vertex ${fmtPt(pt)}` };
}

function snapSelection(ctx: Ctx, sourceAnchor: EdgeAnchor = 'midpoint', targetAnchor: EdgeAnchor = 'midpoint'): { source: SnapEndpoint; targets: SnapEndpoint[] } | null {
  if (ctx.instanceSelection?.length) return null;
  const { faces, edges, bodies, vertices } = ctx.selection;
  if (faces.length || bodies.length) return null;
  const verts = vertices ?? [];
  if (!verts.length && !edges.length) return null;

  if (edges.length === 1 && verts.length >= 2) {
    const s = edgeEndpoint(ctx, edges[0], sourceAnchor);
    if (!s || verts.some(v => v.body === edges[0].body)) return null;
    const targets = verts.map(v => vertexEndpoint(ctx, v));
    return targets.every((t): t is SnapEndpoint => t !== null) ? { source: s, targets } : null;
  }

  if (verts.length >= 1) {
    const s = vertexEndpoint(ctx, verts[0]);
    if (!s) return null;
    const remVerts = verts.slice(1);
    const remEdges = edges;
    if (!remVerts.length && !remEdges.length) return { source: s, targets: [] };
    if (remVerts.some(v => v.body === s.body) || remEdges.some(e => e.body === s.body)) return null;
    const targets: SnapEndpoint[] = [];
    for (const v of remVerts) {
      const ep = vertexEndpoint(ctx, v);
      if (!ep) return null;
      targets.push(ep);
    }
    for (const e of remEdges) {
      const ep = edgeEndpoint(ctx, e, targetAnchor);
      if (!ep) return null;
      targets.push(ep);
    }
    return { source: s, targets };
  }

  const s = edgeEndpoint(ctx, edges[0], sourceAnchor);
  if (!s) return null;
  const remEdges = edges.slice(1);
  if (!remEdges.length) return { source: s, targets: [] };
  if (remEdges.some(e => e.body === s.body)) return null;
  const targets: SnapEndpoint[] = [];
  for (const e of remEdges) {
    const ep = edgeEndpoint(ctx, e, targetAnchor);
    if (!ep) return null;
    targets.push(ep);
  }
  return { source: s, targets };
}

function endpointToSpec(endpoint: SnapEndpoint): SnapTargetSpec {
  return endpoint.kind === 'edge'
    ? { kind: 'edge', body: endpoint.body, edge: endpoint.edge, point: [...endpoint.point], label: endpoint.label }
    : { kind: 'vertex', body: endpoint.body, point: [...endpoint.point], label: endpoint.label };
}

function parseSnapTargets(raw: unknown): SnapTargetSpec[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SnapTargetSpec[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const kind = obj.kind === 'edge' ? 'edge' : obj.kind === 'vertex' ? 'vertex' : null;
      const body = Number(obj.body);
      const pt = Array.isArray(obj.point) && obj.point.length === 3 ? obj.point.map(Number) : null;
      if (!kind || !Number.isInteger(body) || body < 0 || !pt || !pt.every(Number.isFinite)) continue;
      const edge = obj.edge !== undefined ? Number(obj.edge) : undefined;
      if (kind === 'edge' && (edge === undefined || !Number.isInteger(edge) || edge < 0)) continue;
      const label = typeof obj.label === 'string' && obj.label ? obj.label : fmtPt(pt);
      out.push({ kind, body, point: [pt[0], pt[1], pt[2]], ...(edge !== undefined ? { edge } : {}), label });
    }
    return out;
  } catch {
    return [];
  }
}

function syncTargetValues(targets: readonly SnapTargetSpec[]): Values {
  const last = targets[targets.length - 1];
  if (!last) {
    return {
      targets: '',
      tkind: '',
      tlabel: '',
    };
  }
  return {
    targets: JSON.stringify(targets),
    tkind: last.kind,
    tx: last.point[0],
    ty: last.point[1],
    tz: last.point[2],
    targetBody: last.body,
    ...(last.kind === 'edge' && last.edge !== undefined ? { targetEdge: last.edge } : {}),
    tlabel: targets.length > 1 ? `${targets.length} targets (last: ${last.label})` : last.label,
  };
}

function legacySingleTarget(v: Values): SnapTargetSpec | null {
  if (v.tx === undefined || v.ty === undefined || v.tz === undefined) return null;
  const pt: V3 = [Number(v.tx), Number(v.ty), Number(v.tz)];
  if (!pt.every(Number.isFinite)) return null;
  const kind = v.tkind === 'edge' ? 'edge' : 'vertex';
  const body = v.targetBody !== undefined ? Number(v.targetBody) : -1;
  const edge = kind === 'edge' && v.targetEdge !== undefined ? Number(v.targetEdge) : undefined;
  const label = typeof v.tlabel === 'string' && v.tlabel ? v.tlabel : fmtPt(pt);
  return { kind, body, point: pt, ...(edge !== undefined ? { edge } : {}), label };
}

export function snapTargetEndpoints(ctx: Ctx, values: Values): SnapTargetSpec[] {
  const targetAnchor = values.targetAnchor === 'start' || values.targetAnchor === 'end' ? values.targetAnchor : 'midpoint';
  const list = parseSnapTargets(values.targets);
  const raw = list.length ? list : (() => { const one = legacySingleTarget(values); return one ? [one] : []; })();
  return raw.map(t => {
    if (t.kind === 'edge' && t.edge !== undefined && t.body >= 0) {
      const targetBody = ctx.bodies[t.body];
      const pt = targetBody ? edgeAnchorPoint(targetBody.mesh, t.edge, targetAnchor) : null;
      if (pt) {
        const name = targetBody.mesh.edges[t.edge]?.names[0] ?? `edge ${t.edge}`;
        return { ...t, point: pt, label: `${name} (${targetAnchor})` };
      }
    }
    return t;
  });
}

function sameSnapTarget(a: SnapTargetSpec, b: SnapTargetSpec): boolean {
  if (a.kind !== b.kind || a.body !== b.body) return false;
  if (a.kind === 'edge' && b.kind === 'edge') return a.edge === b.edge;
  return len(sub(a.point, b.point)) <= 1e-6;
}

export function awaitingSnapTarget(values: Values): boolean {
  if (parseSnapTargets(values.targets).length > 0) return false;
  return values.tx === undefined || values.ty === undefined || values.tz === undefined;
}

function applyAxisLock(raw: V3, lock: SnapAxisLock): V3 {
  switch (lock) {
    case 'x': return [raw[0], 0, 0];
    case 'y': return [0, raw[1], 0];
    case 'z': return [0, 0, raw[2]];
    case 'xy': return [raw[0], raw[1], 0];
    case 'xz': return [raw[0], 0, raw[2]];
    case 'yz': return [0, raw[1], raw[2]];
    default: return raw;
  }
}

export type BodyDuplicator = (doc: StudioDoc, body: BodyRef, offset: [number, number, number]) => { doc: StudioDoc; top: number };
let bodyDuplicator: BodyDuplicator | null = null;
export function bindSnapCopyDuplicator(fn: BodyDuplicator): void {
  bodyDuplicator = fn;
}

export const snapMoveCommand: Command = {
  id: 'snap-move', label: 'Snap Move / Copy', icon: 'cad-snap', group: 'modify',
  keywords: 'snap move copy multi point vertex edge midpoint endpoint align lock axis x y z xy xz yz translate',
  hint: 'Snap a vertex or edge on one body to one target (Move) or multiple targets (Copy), with optional axis lock',
  available: ctx => snapSelection(ctx) ? ok : SNAP_MOVE_NO_TARGET,
  fields: () => SNAP_MOVE_FIELDS,
  defaults: (ctx): Values => {
    const pair = snapSelection(ctx, 'midpoint', 'midpoint');
    if (!pair) return SNAP_MOVE_FALLBACK_DEFAULTS;
    const specs = pair.targets.map(endpointToSpec);
    return {
      mode: specs.length >= 2 ? 'copy' : 'move',
      sourceAnchor: 'midpoint',
      targetAnchor: 'midpoint',
      axisLock: 'none',
      skind: pair.source.kind,
      sx: pair.source.point[0],
      sy: pair.source.point[1],
      sz: pair.source.point[2],
      ...syncTargetValues(specs),
    };
  },
  derive: (ctx, values, changed) => {
    const next = { ...values };
    const sourceAnchor = values.sourceAnchor === 'start' || values.sourceAnchor === 'end' ? values.sourceAnchor : 'midpoint';
    const targetAnchor = values.targetAnchor === 'start' || values.targetAnchor === 'end' ? values.targetAnchor : 'midpoint';
    const pair = snapSelection(ctx, sourceAnchor, targetAnchor);
    if (changed.includes('sourceAnchor') && pair) {
      next.skind = pair.source.kind;
      next.sx = pair.source.point[0];
      next.sy = pair.source.point[1];
      next.sz = pair.source.point[2];
    }
    if (changed.includes('targetAnchor') || changed.includes('mode')) {
      let current = snapTargetEndpoints(ctx, next);
      if (changed.includes('mode') && next.mode === 'move' && current.length > 1) {
        current = [current[current.length - 1]];
      }
      if (current.length) Object.assign(next, syncTargetValues(current));
    }
    return next;
  },
  steps: (ctx, v) => {
    const sourceAnchor = v.sourceAnchor === 'start' || v.sourceAnchor === 'end' ? v.sourceAnchor : 'midpoint';
    const targetAnchor = v.targetAnchor === 'start' || v.targetAnchor === 'end' ? v.targetAnchor : 'midpoint';
    const pair = snapSelection(ctx, sourceAnchor, targetAnchor);
    const copy = v.mode === 'copy';
    const targets = snapTargetEndpoints(ctx, v);
    const last = targets[targets.length - 1];
    return [
      { label: 'From', text: pair ? pair.source.label : 'pick a vertex or edge', done: !!pair },
      !targets.length
        ? { label: copy ? 'Targets' : 'To', text: copy ? 'click vertices or edges to place copies at each point' : 'click a target vertex or edge on another body (Shift-click for multi-copy)', done: false }
        : {
          label: copy ? `Targets (${targets.length})` : 'To',
          text: copy ? `${targets.length} target${targets.length === 1 ? '' : 's'} — click more to add, or Apply` : last.label,
          done: true,
        },
    ];
  },
  onPick: (ctx, v, hit): Values | { error: string } | null => {
    const sourceAnchor = v.sourceAnchor === 'start' || v.sourceAnchor === 'end' ? v.sourceAnchor : 'midpoint';
    const targetAnchor = v.targetAnchor === 'start' || v.targetAnchor === 'end' ? v.targetAnchor : 'midpoint';
    const pair = snapSelection(ctx, sourceAnchor, targetAnchor);
    if (!pair) return null;
    const copyMode = v.mode === 'copy' || !!hit.additive;
    let dst: SnapEndpoint | null = null;
    if (hit.vertex) {
      if (!copyMode && hit.vertex.body === pair.source.body) {
        return { error: 'Pick a vertex or edge on another body (or switch to Copy mode).' };
      }
      dst = vertexEndpoint(ctx, hit.vertex);
      if (!dst) return ERR_SNAP_VALID_VERTEX;
    } else if (hit.edge) {
      if (!copyMode && hit.edge.body === pair.source.body) {
        return ERR_SNAP_PICK_OTHER_BODY;
      }
      dst = edgeEndpoint(ctx, hit.edge, targetAnchor);
      if (!dst) return ERR_SNAP_VALID_EDGE;
    } else {
      return ERR_SNAP_CLICK_TARGET;
    }
    const spec = endpointToSpec(dst);
    if (copyMode) {
      const prevTargets = parseSnapTargets(v.targets);
      const base = prevTargets.length ? prevTargets : (() => { const one = legacySingleTarget(v); return one ? [one] : []; })();
      if (len(sub(spec.point, pair.source.point)) <= 1e-6 && spec.body === pair.source.body) {
        return ERR_SNAP_SAME_POINT;
      }
      const nextTargets = base.some(existing => sameSnapTarget(existing, spec)) ? base : [...base, spec];
      return { ...v, mode: 'copy', ...syncTargetValues(nextTargets) };
    }
    return { ...v, mode: 'move', ...syncTargetValues([spec]) };
  },
  build: (ctx, v) => {
    const mode = parseSnapMoveMode(v.mode);
    const sourceAnchor = parseEdgeAnchor(v.sourceAnchor, 'midpoint');
    const targetAnchor = parseEdgeAnchor(v.targetAnchor, 'midpoint');
    const axisLock = parseAxisLock(v.axisLock);
    const pair = snapSelection(ctx, sourceAnchor, targetAnchor);
    if (!pair) throw refusal('ALIGN_PICK', 'Snap Move: pick a source vertex or edge on a body to move or copy.');
    const srcBody = ctx.bodies[pair.source.body];
    if (!srcBody) throw refusal('ALIGN_PICK', 'Snap Move: the source body is no longer available.');
    const srcPt = pair.source.point;
    const targets = snapTargetEndpoints(ctx, v);
    const effective = targets.length ? targets : pair.targets.map(endpointToSpec);

    if (mode === 'copy') {
      if (!effective.length) throw refusal('ALIGN_PICK', 'Snap Copy: pick at least one target vertex or edge.');
      const deltas: V3[] = effective.map(target => {
        const raw: V3 = [target.point[0] - srcPt[0], target.point[1] - srcPt[1], target.point[2] - srcPt[2]];
        const delta = applyAxisLock(raw, axisLock).map(cleanCoord) as V3;
        if (!delta.every(x => Number.isFinite(x) && Math.abs(x) <= CadPartLimits.length)) {
          throw refusal('VALUE', `Snap Copy: offset exceeds the ±${CadPartLimits.length} mm coordinate limit.`);
        }
        return delta;
      });
      const nonZero = deltas.filter(d => d.some(x => Math.abs(x) > 1e-6));
      if (!nonZero.length) {
        throw refusal('NO_CHANGE', 'Every selected target is already aligned with the source point along the unlocked axes.');
      }
      if (!bodyDuplicator) {
        throw refusal('BAD_REFERENCE', 'Snap Copy requires command initialization via commands.ts.');
      }
      const srcRef = refOf(srcBody);
      const srcAppearance = ctx.doc.render?.appearances?.[srcBody.key];
      let doc = ctx.doc;
      for (const delta of nonZero) {
        const res = bodyDuplicator(doc, srcRef, delta);
        doc = res.doc;
        if (srcAppearance && doc.render) {
          const copyKey = bodyKeyFor(doc.nodes, res.top, 'solid');
          doc = {
            ...doc,
            render: {
              ...doc.render,
              appearances: { ...doc.render.appearances, [copyKey]: srcAppearance },
            },
          };
        }
      }
      return doc;
    }

    const single = effective[effective.length - 1];
    if (!single) throw refusal('ALIGN_PICK', 'Snap Move: click a target vertex or edge on another body.');
    if (single.body === pair.source.body) throw refusal('ALIGN_PICK', 'Snap Move: pick a target on a different body.');
    const raw: V3 = [single.point[0] - srcPt[0], single.point[1] - srcPt[1], single.point[2] - srcPt[2]];
    const delta = applyAxisLock(raw, axisLock).map(cleanCoord) as V3;
    if (!delta.every(x => Number.isFinite(x) && Math.abs(x) <= CadPartLimits.length)) {
      throw refusal('VALUE', `Snap Move: offset exceeds the ±${CadPartLimits.length} mm coordinate limit.`);
    }
    if (delta.every(x => Math.abs(x) <= 1e-6)) {
      throw refusal('NO_CHANGE', 'The selected points are already aligned along the unlocked axes.');
    }
    return withNode(ctx.doc, { kind: 'translate', parent: refOf(srcBody), offset: delta });
  },
};

type CenterTarget =
  | { kind: 'body'; index: number; body: BodyResult; bodies: [BodyResult]; label: string }
  | { kind: 'instance'; id: string; instance: PartInstance; bodies: readonly BodyResult[]; label: string };

type CenterFaceRef =
  | { kind: 'body'; body: number; face: number; datum: FaceDatum }
  | { kind: 'instance'; instanceId: string; body: number; face: number; datum: FaceDatum };

function resolveCenterTargetFromValues(ctx: Ctx, v: Values): CenterTarget | null {
  if (v.targetKind === 'instance' && typeof v.targetInstance === 'string' && v.targetInstance) {
    const found = findTopLevelStaticInstance(ctx.doc, v.targetInstance, 'centered');
    if ('error' in found) throw refusal('ALIGN_PICK', found.error);
    const label = found.instance.name || found.instance.id;
    const bodies = resolveInstanceBodiesForPlacement(ctx, found.instance, label);
    return { kind: 'instance', id: found.instance.id, instance: found.instance, bodies, label };
  }
  if (v.targetKind === 'body' && v.targetBody !== undefined && v.targetBody !== '') {
    const index = Number(v.targetBody);
    const body = Number.isInteger(index) ? ctx.bodies[index] : undefined;
    if (!body) return null;
    return { kind: 'body', index, body, bodies: [body], label: ctx.doc.bodies?.[body.key]?.name || body.key };
  }
  const bodyIndices = uniqueBodyIndices(ctx.selection.bodies);
  const instIds = uniqueInstanceIds(ctx.instanceSelection);
  if (bodyIndices.length === 1 && !instIds.length) {
    const body = ctx.bodies[bodyIndices[0]];
    if (!body) return null;
    return { kind: 'body', index: bodyIndices[0], body, bodies: [body], label: ctx.doc.bodies?.[body.key]?.name || body.key };
  }
  if (instIds.length === 1 && !bodyIndices.length) {
    const found = findTopLevelStaticInstance(ctx.doc, instIds[0], 'centered');
    if ('error' in found) throw refusal('ALIGN_PICK', found.error);
    const label = found.instance.name || found.instance.id;
    const bodies = resolveInstanceBodiesForPlacement(ctx, found.instance, label);
    return { kind: 'instance', id: found.instance.id, instance: found.instance, bodies, label };
  }
  return null;
}

function resolveCenterFaceRef(ctx: Ctx, v: Values, slot: 1 | 2): CenterFaceRef | null {
  const kindKey = slot === 1 ? 'ref1Kind' : 'ref2Kind';
  const instKey = slot === 1 ? 'inst1' : 'inst2';
  const bodyKey = slot === 1 ? 'b1' : 'b2';
  const faceKey = slot === 1 ? 'f1' : 'f2';
  const bRaw = v[bodyKey], fRaw = v[faceKey];
  if (bRaw === undefined || bRaw === '' || fRaw === undefined || fRaw === '') return null;
  const b = Number(bRaw), f = Number(fRaw);
  if (!Number.isInteger(b) || b < 0 || !Number.isInteger(f) || f < 0) return null;
  if (v[kindKey] === 'instance' && typeof v[instKey] === 'string' && v[instKey]) {
    const instId = String(v[instKey]);
    const inst = (ctx.doc.instances ?? []).find(i => i.id === instId);
    if (!inst) return null;
    const instBodies = resolveInstanceBodiesForPlacement(ctx, inst, inst.name || instId);
    const datum = extractFaceDatum(instBodies[b], b, f);
    return datum ? { kind: 'instance', instanceId: instId, body: b, face: f, datum } : null;
  }
  const datum = extractFaceDatum(ctx.bodies[b], b, f);
  return datum ? { kind: 'body', body: b, face: f, datum } : null;
}

function sameCenterFaceRef(a: CenterFaceRef, b: CenterFaceRef): boolean {
  if (a.kind !== b.kind || a.body !== b.body || a.face !== b.face) return false;
  return a.kind === 'body' ? true : b.kind === 'instance' && a.instanceId === b.instanceId;
}

function refHitsTarget(ref: CenterFaceRef, target: CenterTarget | null): boolean {
  if (!target) return false;
  if (target.kind === 'body' && ref.kind === 'body') return ref.body === target.index;
  if (target.kind === 'instance' && ref.kind === 'instance') return ref.instanceId === target.id;
  return false;
}

const ERR_SNAP_PICK_OTHER_BODY = { error: 'Pick a vertex or edge on another body (or switch to Copy mode).' } as const;
const ERR_SNAP_VALID_VERTEX = { error: 'Pick a valid vertex.' } as const;
const ERR_SNAP_VALID_EDGE = { error: 'Pick a valid edge.' } as const;
const ERR_SNAP_CLICK_TARGET = { error: 'Click a vertex or edge to snap to.' } as const;
const ERR_SNAP_SAME_POINT = { error: 'Pick a target point different from the source point.' } as const;
const ERR_CENTER_PLANAR_FACES = { error: 'Center Between Faces requires two planar faces.' } as const;
const ERR_CENTER_OPPOSING_PLANES = { error: 'Select two opposing parallel planar faces.' } as const;
const ERR_CENTER_COPLANAR = { error: 'The two selected faces lie on the same plane with zero separation.' } as const;
const ERR_CENTER_TARGET_DISTINCT = { error: 'Pick a target part distinct from the two reference faces.' } as const;
const ERR_CENTER_BODY_DISTINCT = { error: 'Pick a target body distinct from the two reference faces.' } as const;
const ERR_CENTER_CLICK_TARGET = { error: 'Click the body or placed part to center.' } as const;
const ERR_CENTER_CLICK_FACE = { error: 'Click a planar face on a frame, housing, or wall.' } as const;
const ERR_CENTER_FACE_ON_TARGET = { error: 'Reference face cannot belong to the part being centered.' } as const;
const ERR_CENTER_FACE_DUPLICATE = { error: 'Pick a second opposing face different from Face 1.' } as const;
const DEFAULT_CENTER_VALUES: Values = { lineUp: 'plane' };

function opposingPlanesProblem(d1: FaceDatum, d2: FaceDatum): { u: V3; dMid: number } | { error: string } {
  if (d1.kind !== 'plane' || d2.kind !== 'plane') {
    return ERR_CENTER_PLANAR_FACES;
  }
  if (dot(d1.dir, d2.dir) >= -(1 - 1e-4)) {
    return ERR_CENTER_OPPOSING_PLANES;
  }
  const diff = sub(d1.dir, d2.dir);
  if (len(diff) < 1e-6) return ERR_CENTER_OPPOSING_PLANES;
  const u = unit(diff);
  const p1 = dot(d1.point, u), p2 = dot(d2.point, u);
  if (Math.abs(p2 - p1) <= 1e-6) {
    return ERR_CENTER_COPLANAR;
  }
  return { u, dMid: (p1 + p2) / 2 };
}

function projectedMinMaxAlong(bodies: readonly BodyResult[], axis: V3): { min: number; max: number } | null {
  let min = Infinity, max = -Infinity;
  for (const body of bodies) {
    const pos = body.mesh.positions;
    if (pos.length >= 3) {
      for (let i = 0; i < pos.length; i += 3) {
        const d = pos[i] * axis[0] + pos[i + 1] * axis[1] + pos[i + 2] * axis[2];
        if (d < min) min = d;
        if (d > max) max = d;
      }
    } else {
      const { min: bmin, max: bmax } = body.mesh.bounds;
      for (const x of [bmin[0], bmax[0]]) {
        for (const y of [bmin[1], bmax[1]]) {
          for (const z of [bmin[2], bmax[2]]) {
            const d = x * axis[0] + y * axis[1] + z * axis[2];
            if (d < min) min = d;
            if (d > max) max = d;
          }
        }
      }
    }
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

function orthonormalBasisFromNormal(u: V3): [V3, V3] {
  const ref: V3 = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const t1 = unit(cross(u, ref));
  const t2 = unit(cross(u, t1));
  return [t1, t2];
}

function computeCenterDelta(
  targetBodies: readonly BodyResult[],
  d1: FaceDatum,
  d2: FaceDatum,
  lineUp: 'plane' | 'center',
): V3 {
  const plane = opposingPlanesProblem(d1, d2);
  if ('error' in plane) throw refusal('ALIGN_PICK', plane.error);
  const { u, dMid } = plane;
  const spanU = projectedMinMaxAlong(targetBodies, u);
  if (!spanU) throw refusal('ALIGN_PICK', 'Center Between Faces: target geometry has no vertices.');
  const partMidU = (spanU.min + spanU.max) / 2;
  const shiftU = dMid - partMidU;
  if (lineUp === 'plane') {
    return scale(u, shiftU).map(cleanCoord) as V3;
  }
  const [t1, t2] = orthonormalBasisFromNormal(u);
  const spanT1 = projectedMinMaxAlong(targetBodies, t1)!;
  const spanT2 = projectedMinMaxAlong(targetBodies, t2)!;
  const faceMid = scale(add(d1.point, d2.point), 0.5);
  const shiftT1 = dot(faceMid, t1) - (spanT1.min + spanT1.max) / 2;
  const shiftT2 = dot(faceMid, t2) - (spanT2.min + spanT2.max) / 2;
  return add(scale(u, shiftU), add(scale(t1, shiftT1), scale(t2, shiftT2))).map(cleanCoord) as V3;
}

function centerTargetValues(target: CenterTarget): Values {
  return target.kind === 'instance'
    ? { targetKind: 'instance', targetInstance: target.id, targetLabel: target.label }
    : { targetKind: 'body', targetBody: target.index, targetLabel: target.label };
}

function centerFaceValues(slot: 1 | 2, ref: CenterFaceRef): Values {
  const name = ref.datum.name || `face ${ref.face}`;
  if (slot === 1) {
    return {
      ref1Kind: ref.kind,
      b1: ref.body,
      f1: ref.face,
      ...(ref.kind === 'instance' ? { inst1: ref.instanceId } : {}),
      ref1Name: name,
    };
  }
  return {
    ref2Kind: ref.kind,
    b2: ref.body,
    f2: ref.face,
    ...(ref.kind === 'instance' ? { inst2: ref.instanceId } : {}),
    ref2Name: name,
  };
}

export function awaitingCenterTarget(values: Values): boolean {
  const hasTarget = (values.targetKind === 'body' && values.targetBody !== undefined && values.targetBody !== '')
    || (values.targetKind === 'instance' && typeof values.targetInstance === 'string' && values.targetInstance !== '');
  const hasFace1 = values.b1 !== undefined && values.b1 !== '' && values.f1 !== undefined && values.f1 !== '';
  const hasFace2 = values.b2 !== undefined && values.b2 !== '' && values.f2 !== undefined && values.f2 !== '';
  return !hasTarget || !hasFace1 || !hasFace2;
}

function uniqueBodyIndices(indices: readonly number[] | undefined): number[] {
  if (!indices?.length) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const idx of indices) {
    if (seen.has(idx)) continue;
    seen.add(idx);
    out.push(idx);
  }
  return out;
}

function initialCenterSelection(ctx: Ctx): { target: CenterTarget | null; face1: CenterFaceRef | null; face2: CenterFaceRef | null; error?: string } {
  const bodyIndices = uniqueBodyIndices(ctx.selection.bodies);
  const instIds = uniqueInstanceIds(ctx.instanceSelection);
  if (bodyIndices.length && instIds.length) {
    return { target: null, face1: null, face2: null, error: 'Select either a body or a placed assembly part, not both.' };
  }
  if (ctx.selection.edges.length || ctx.selection.vertices?.length) {
    return { target: null, face1: null, face2: null, error: 'Center Between Faces works with a selected body/part or two opposing planar faces.' };
  }
  let target: CenterTarget | null = null;
  if (bodyIndices.length === 1) {
    const body = ctx.bodies[bodyIndices[0]];
    if (!body) return { target: null, face1: null, face2: null, error: 'Select a valid body to center.' };
    target = { kind: 'body', index: bodyIndices[0], body, bodies: [body], label: ctx.doc.bodies?.[body.key]?.name || body.key };
  } else if (bodyIndices.length > 1) {
    return { target: null, face1: null, face2: null, error: 'Select one body or one placed part to center between two faces.' };
  } else if (instIds.length === 1) {
    const found = findTopLevelStaticInstance(ctx.doc, instIds[0], 'centered');
    if ('error' in found) return { target: null, face1: null, face2: null, error: found.error };
    const label = found.instance.name || found.instance.id;
    const bodies = resolveInstanceBodiesForPlacement(ctx, found.instance, label);
    target = { kind: 'instance', id: found.instance.id, instance: found.instance, bodies, label };
  } else if (instIds.length > 1) {
    return { target: null, face1: null, face2: null, error: 'Select one body or one placed part to center between two faces.' };
  }

  const candidateFaces: CenterFaceRef[] = [];
  for (const sel of ctx.selection.faces) {
    const datum = extractFaceDatum(ctx.bodies[sel.body], sel.body, sel.face);
    if (!datum) return { target: null, face1: null, face2: null, error: 'Selected reference face is no longer available.' };
    const ref: CenterFaceRef = { kind: 'body', body: sel.body, face: sel.face, datum };
    if (refHitsTarget(ref, target)) continue;
    candidateFaces.push(ref);
  }
  if (!target && candidateFaces.length < 2) {
    return { target: null, face1: null, face2: null, error: 'Select one body/part to center, or pick two opposing planar faces first.' };
  }
  if (candidateFaces.length > 2) {
    return { target: null, face1: null, face2: null, error: 'Pick at most two opposing reference faces.' };
  }
  const face1 = candidateFaces[0] ?? null;
  const face2 = candidateFaces[1] ?? null;
  if (face1 && face1.datum.kind !== 'plane') {
    return { target: null, face1: null, face2: null, error: 'Center Between Faces requires planar reference faces.' };
  }
  if (face1 && face2) {
    const check = opposingPlanesProblem(face1.datum, face2.datum);
    if ('error' in check) return { target: null, face1: null, face2: null, error: check.error };
  }
  return { target, face1, face2 };
}

export const centerBetweenFacesCommand: Command = {
  id: 'center-between-faces',
  label: 'Center Between Faces',
  icon: 'cad-center',
  group: 'modify',
  keywords: 'center middle midpoint symmetric between two faces frame housing wall align',
  hint: 'Center a body or placed part onto the exact midpoint plane between two opposing planar faces',
  available: ctx => {
    try {
      const init = initialCenterSelection(ctx);
      return init.error ? no(init.error) : ok;
    } catch (err) {
      return no(err instanceof Error ? err.message : String(err));
    }
  },
  fields: () => CENTER_BETWEEN_FACES_FIELDS,
  defaults: (ctx): Values => {
    try {
      const init = initialCenterSelection(ctx);
      return {
        lineUp: 'plane',
        ...(init.target ? centerTargetValues(init.target) : {}),
        ...(init.face1 ? centerFaceValues(1, init.face1) : {}),
        ...(init.face2 ? centerFaceValues(2, init.face2) : {}),
      };
    } catch {
      return DEFAULT_CENTER_VALUES;
    }
  },
  steps: (ctx, v) => {
    let target: CenterTarget | null = null;
    let face1: CenterFaceRef | null = null;
    let face2: CenterFaceRef | null = null;
    try { target = resolveCenterTargetFromValues(ctx, v); } catch { target = null; }
    try { face1 = resolveCenterFaceRef(ctx, v, 1); } catch { face1 = null; }
    try { face2 = resolveCenterFaceRef(ctx, v, 2); } catch { face2 = null; }
    return [
      { label: 'Part', text: target ? target.label : 'click the body or placed part to center', done: !!target },
      { label: 'Face 1', text: face1 ? face1.datum.name : 'click the first opposing planar face', done: !!face1 },
      { label: 'Face 2', text: face2 ? face2.datum.name : 'click the opposing parallel planar face', done: !!face2 },
    ];
  },
  onPick: (ctx, v, hit): Values | { error: string } | null => {
    let target: CenterTarget | null = null;
    try { target = resolveCenterTargetFromValues(ctx, v); } catch (err) { return { error: err instanceof Error ? err.message : String(err) }; }
    const face1 = resolveCenterFaceRef(ctx, v, 1);
    const face2 = resolveCenterFaceRef(ctx, v, 2);

    if (!target) {
      if (hit.instance) {
        const found = findTopLevelStaticInstance(ctx.doc, hit.instance, 'centered');
        if ('error' in found) return { error: found.error };
        const label = found.instance.name || found.instance.id;
        let bodies: readonly BodyResult[];
        try { bodies = resolveInstanceBodiesForPlacement(ctx, found.instance, label); }
        catch (err) { return { error: err instanceof Error ? err.message : String(err) }; }
        const cand: CenterTarget = { kind: 'instance', id: found.instance.id, instance: found.instance, bodies, label };
        if ((face1 && refHitsTarget(face1, cand)) || (face2 && refHitsTarget(face2, cand))) {
          return ERR_CENTER_TARGET_DISTINCT;
        }
        return { ...v, ...centerTargetValues(cand) };
      }
      const bIdx = hit.face?.body ?? hit.edge?.body ?? hit.vertex?.body;
      if (bIdx === undefined || !ctx.bodies[bIdx]) return ERR_CENTER_CLICK_TARGET;
      const body = ctx.bodies[bIdx];
      const cand: CenterTarget = { kind: 'body', index: bIdx, body, bodies: [body], label: ctx.doc.bodies?.[body.key]?.name || body.key };
      if ((face1 && refHitsTarget(face1, cand)) || (face2 && refHitsTarget(face2, cand))) {
        return ERR_CENTER_BODY_DISTINCT;
      }
      return { ...v, ...centerTargetValues(cand) };
    }

    let pickedRef: CenterFaceRef | null = null;
    if (hit.instance && hit.instanceFace) {
      const inst = (ctx.doc.instances ?? []).find(i => i.id === hit.instance);
      if (inst) {
        try {
          const instBodies = resolveInstanceBodiesForPlacement(ctx, inst, inst.name || inst.id);
          const datum = extractFaceDatum(instBodies[hit.instanceFace.body], hit.instanceFace.body, hit.instanceFace.face);
          if (datum) pickedRef = { kind: 'instance', instanceId: inst.id, body: hit.instanceFace.body, face: hit.instanceFace.face, datum };
        } catch {
          pickedRef = null;
        }
      }
    } else if (hit.face) {
      const datum = extractFaceDatum(ctx.bodies[hit.face.body], hit.face.body, hit.face.face);
      if (datum) pickedRef = { kind: 'body', body: hit.face.body, face: hit.face.face, datum };
    }
    if (!pickedRef) return ERR_CENTER_CLICK_FACE;
    if (refHitsTarget(pickedRef, target)) {
      return ERR_CENTER_FACE_ON_TARGET;
    }
    if (pickedRef.datum.kind !== 'plane') {
      return ERR_CENTER_PLANAR_FACES;
    }
    if (!face1) {
      return { ...v, ...centerFaceValues(1, pickedRef) };
    }
    if (sameCenterFaceRef(face1, pickedRef)) {
      return ERR_CENTER_FACE_DUPLICATE;
    }
    const check = opposingPlanesProblem(face1.datum, pickedRef.datum);
    if ('error' in check) return { error: check.error };
    return { ...v, ...centerFaceValues(2, pickedRef) };
  },
  build: (ctx, v) => {
    const lineUp = parseCenterLineUp(v.lineUp);
    const target = resolveCenterTargetFromValues(ctx, v);
    if (!target) throw refusal('ALIGN_PICK', 'Center Between Faces: select one body or placed part to center.');
    const face1 = resolveCenterFaceRef(ctx, v, 1);
    const face2 = resolveCenterFaceRef(ctx, v, 2);
    if (!face1 || !face2) throw refusal('ALIGN_PICK', 'Center Between Faces: pick two opposing planar reference faces.');
    if (sameCenterFaceRef(face1, face2)) throw refusal('ALIGN_PICK', 'Center Between Faces: pick two distinct opposing planar faces.');
    if (refHitsTarget(face1, target) || refHitsTarget(face2, target)) {
      throw refusal('ALIGN_PICK', 'Center Between Faces: reference faces cannot belong to the part being centered.');
    }
    const delta = computeCenterDelta(target.bodies, face1.datum, face2.datum, lineUp);
    if (!delta.every(x => Number.isFinite(x) && Math.abs(x) <= CadPartLimits.length)) {
      throw refusal('VALUE', `Center Between Faces: required offset exceeds the ±${CadPartLimits.length} mm coordinate limit.`);
    }
    if (delta.every(x => Math.abs(x) <= 1e-9)) {
      throw refusal('NO_CHANGE', 'The selected part is already centered between the two faces.');
    }
    if (target.kind === 'body') {
      return withNode(ctx.doc, { kind: 'translate', parent: refOf(target.body), offset: delta });
    }
    const nextPos = validateMovableInstance3D(ctx.doc, target.instance, delta, 'Center Between Faces');
    return {
      ...ctx.doc,
      instances: (ctx.doc.instances ?? []).map(inst => inst.id === target.id ? { ...inst, position: nextPos } : inst),
    };
  },
};
