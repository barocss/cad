// Align, Distribute & Snap Move:
// - 1:1 Face Align / Drop-to-Floor: put a planar (cardinal or arbitrary/oblique), cylindrical, or conical face
//   onto another body's face (flush or coplanar) with optional in-plane spin (`spinDeg`) and signed `gap`
//   (positive clearance or negative embed), or drop a body onto the floor.
// - Multi-Body Align (2+ bodies or placed assembly instances): align along X, Y or Z to min, center or max,
//   referenced to the first selected anchor or the collective selection bounds.
// - Multi-Body Distribute (3+ bodies or placed assembly instances): keep the two outer bodies/instances fixed
//   and evenly space the interior ones by equal center-to-center spacing or equal clear gaps.
// - Point-to-Point & Edge-to-Edge Snap Move: translate a source body so a picked vertex or edge midpoint/endpoint
//   lands directly on a target vertex or edge midpoint/endpoint, with optional axis lock (X/Y/Z/XY/XZ/YZ).
import { CadPartLimits } from '@barocss/cad';
import { withNode } from '../doc/graph';
import { featureId } from '../doc/ids';
import { featureLabel } from '../doc/labels';
import type { AlignFace, AlignOrientation, Axis, ModelNode, PartInstance, StudioDoc } from '../doc/types';
import { boundsOf } from '../engine/bounds';
import { evaluatePlaced, type BodyResult } from '../engine/evaluate';
import type { DisplayMesh } from '../engine/mesh';
import { hostOf } from '../engine/occurrences';
import { placedBase, placedDoc } from '../engine/placedDoc';
import { placementOf } from '../engine/placement';
import { constructionPlaneIndices } from '../engine/planeAlongPath';
import { refusal } from '../engine/refusal';
import { add, cross, dot, len, scale, sub, unit } from '../engine/vec3';
import { applyMat3, axisAngle, DEG, IDENTITY_MAT3, matMul, rotationMatrixToSteps, type Mat3 } from '../util/rotation';
import { refOf, selectedBodies } from './bodyRef';
import type { Command, Ctx, EdgeSel, FaceSel, Field, Values, VertexSel } from './commands';
import { roundFaceAxis } from './measure';

type V3 = [number, number, number];
type AlignMode = 'min' | 'center' | 'max';
type AlignReference = 'anchor' | 'bounds';
type DistributeMode = 'centers' | 'gaps';
type FaceKind = 'plane' | 'cylinder' | 'cone';
export type EdgeAnchor = 'midpoint' | 'start' | 'end';
export type SnapAxisLock = 'none' | 'x' | 'y' | 'z' | 'xy' | 'xz' | 'yz';
export type TurnStep = { axis: Axis; angle: number };
export type ArbitraryTurn =
  | 'none'
  | { axis: 0 | 1 | 2; deg: number }
  | { axis: V3; deg: number; quat: [number, number, number, number]; matrix: Mat3; steps: TurnStep[] };

const ok = { ok: true as const }, no = (reason: string) => ({ ok: false as const, reason });
const r6 = (x: number) => Math.round(x * 1e6) / 1e6 || 0;
const AXIS_INDEX: Readonly<Record<Axis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };
const AXES: readonly Axis[] = ['x', 'y', 'z'];
const ALIGN_EDGE_LABELS: Readonly<Record<Axis, { min: string; max: string }>> = {
  x: { min: 'Min (Left)', max: 'Max (Right)' },
  y: { min: 'Min (Front)', max: 'Max (Back)' },
  z: { min: 'Min (Bottom)', max: 'Max (Top)' },
};

function cleanDeg(deg: number): number {
  const nearest = Math.round(deg);
  const v = Math.abs(deg - nearest) < 1e-7 ? nearest : deg;
  return Math.abs(v) < 1e-9 ? 0 : v;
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
  const axial = (v: readonly number[]) => v.slice(0, 3).filter(x => Math.abs(x) > 1e-6).length === 1
    && v.slice(0, 3).every(x => Math.abs(x) < 1e-6 || Math.abs(Math.abs(x) - 1) < 1e-6);
  if (axial(from) && axial(to)) {
    const c = dot(from, to);
    if (c > 0.5) return 'none';
    if (c < -0.5) return { axis: [0, 1, 2].find(k => Math.abs(from[k]) < 0.5) as 0 | 1 | 2, deg: 180 };
    const ax = cross(from, to), k = [0, 1, 2].find(i => Math.abs(ax[i]) > 0.5) as 0 | 1 | 2;
    return { axis: k, deg: ax[k] > 0 ? 90 : -90 };
  }
  const u = unit([from[0], from[1], from[2]]), v = unit([to[0], to[1], to[2]]);
  const c = Math.max(-1, Math.min(1, dot(u, v)));
  if (c >= 1 - 1e-9) return 'none';
  if (c <= -1 + 1e-9) {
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
  const cr = cross(u, v), s = len(cr);
  const axis: V3 = [cr[0] / s, cr[1] / s, cr[2] / s];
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
    const instances = ctx.doc.instances ?? [];
    const items: InstanceTarget[] = [];
    for (const id of instanceIds) {
      const matches = instances.filter(i => i.id === id);
      if (id.includes('/') || matches.length !== 1) return { error: 'Select existing top-level placed parts only.' };
      const instance = matches[0];
      if (instance.hidden) return { error: `${instance.name} is hidden. Show it before aligning or distributing.` };
      if (instance.savedPlacement) return { error: 'Posed occurrences cannot be aligned or distributed in this editor.' };
      if (instance.doc.instances?.length || instance.doc.robot || instance.joints || ctx.doc.robot) {
        return { error: 'Multi-part align and distribute support ordinary static parts, not sub-assemblies or jointed assemblies.' };
      }
      items.push({ kind: 'instance', id, label: instance.name || id, instance });
    }
    return { kind: 'instance', items };
  }
  return null;
}

function resolveBounds(ctx: Ctx, target: MultiTarget): { min: V3; max: V3 } {
  if (target.kind === 'body') {
    const { min, max } = target.body.mesh.bounds;
    return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
  }
  const cached = ctx.instanceBodies?.get(target.id);
  if (cached?.length) {
    const { min, max } = boundsOf(cached);
    return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
  }
  const evaluated = evaluatePlaced(placedDoc(target.instance, ctx.doc), placedBase(target.instance, ctx.doc), placementOf(target.instance), 0, 1);
  if (!evaluated.ok || !evaluated.bodies.length) {
    throw refusal('ALIGN_PICK', `Could not read geometry bounds for ${target.label}.`);
  }
  const { min, max } = boundsOf(evaluated.bodies);
  return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
}

function validateMovableInstance(doc: StudioDoc, instance: PartInstance, axis: 0 | 1 | 2, delta: number, label: string): [number, number, number] {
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
  const next: [number, number, number] = [...instance.position];
  next[axis] = r6(instance.position[axis] + delta);
  if (!next.every(Number.isFinite)) {
    throw refusal('VALUE', `${label}: the requested position is outside the finite coordinate range.`);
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
    const gap = (avail - midSpan) / (n - 1);
    let cursor = sorted[0].bounds.max[k];
    for (let j = 1; j < n - 1; j++) {
      const targetMin = cursor + gap;
      const d = r6(targetMin - sorted[j].bounds.min[k]);
      deltas.set(sorted[j].item.id, Math.abs(d) <= 1e-6 ? 0 : d);
      cursor = targetMin + (sorted[j].bounds.max[k] - sorted[j].bounds.min[k]);
    }
  }
  const noun = selection.kind === 'instance' ? 'parts' : 'bodies';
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

function multiAlignFields(values?: Values): Field[] {
  const axis: Axis = values?.axis === 'y' || values?.axis === 'z' ? values.axis : 'x';
  const labels = ALIGN_EDGE_LABELS[axis];
  return [
    { key: 'axis', label: 'Axis', kind: 'choice', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }] },
    { key: 'mode', label: 'Align to', kind: 'choice', options: [{ value: 'min', label: labels.min }, { value: 'center', label: 'Center' }, { value: 'max', label: labels.max }] },
    { key: 'reference', label: 'Reference', kind: 'choice', options: [{ value: 'anchor', label: 'First selected (anchor)' }, { value: 'bounds', label: 'Selection bounds' }] },
  ];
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

export const alignCommand: Command = {
  id: 'align', label: 'Align', icon: 'cad-align', group: 'modify', shortcut: 'A',
  keywords: 'place on put mate snap floor ground drop touch stack flush coplanar spin rotate oblique cylinder cone concentric multi align min center max left right front back top bottom anchor bounds plane construction',
  hint: 'Align 2+ bodies/parts along X/Y/Z, mate planar/oblique/cylindrical/conical faces or construction planes with spin and gap, or drop a body on the floor',
  available: ctx => {
    const multi = multiSelection(ctx, 2);
    if (multi) return 'error' in multi ? no(multi.error) : ok;
    return source(ctx) || wholeBody(ctx) ? ok : no('Select two or more bodies/parts to align, pick a planar, cylindrical, or conical face to mate, or select one body to drop on the floor.');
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
        options: [
          ...(s ? [{ value: 'face', label: 'A face' }] : []),
          ...(s && s.kind === 'plane' && planes.length ? [{ value: 'plane', label: 'Construction plane' }] : []),
          { value: 'floor', label: 'The floor (Z 0)' },
        ],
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
        options: axialTarget
          ? [{ value: 'coplanar', label: 'Same axis' }, { value: 'flush', label: 'Opposing axis' }]
          : [{ value: 'flush', label: 'Flush (opposing)' }, { value: 'coplanar', label: 'Coplanar (same side)' }],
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
      if (!Number.isInteger(planeIdx) || ctx.doc.nodes[planeIdx]?.kind !== 'plane-along-path' || ctx.doc.nodes[planeIdx]?.suppressed) {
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
    const { min, max } = body.mesh.bounds, pivot = [0, 1, 2].map(k => r6((min[k] + max[k]) / 2)) as V3;
    let parent = refOf(body), doc = ctx.doc, delta: V3;
    if (!s) {
      // Whole body down (or up) onto the floor (with signed gap).
      delta = [0, 0, r6(gap - min[2])];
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
          delta = add(diff, scale(n, gap)).map(r6) as V3;
        } else {
          const perp = sub(diff, scale(n, dot(diff, n)));
          delta = add(perp, scale(n, gap)).map(r6) as V3;
        }
      } else if (v.align === 'centre' && v.target === 'face') {
        delta = add(diff, scale(n, gap)).map(r6) as V3;
      } else {
        const along = dot(diff, n) + gap;
        delta = scale(n, along).map(r6) as V3;
      }
    }
    if (delta.every(x => Math.abs(x) <= 1e-6) && doc === ctx.doc) throw refusal('NO_CHANGE', 'It is already there.');
    return delta.every(x => Math.abs(x) <= 1e-6) ? doc : withNode(doc, { kind: 'translate', parent, offset: delta });
  },
};

export const distributeCommand: Command = {
  id: 'distribute', label: 'Distribute', icon: 'cad-distribute', group: 'modify',
  keywords: 'distribute space spacing evenly equal gap gaps center centers spread layout array multi align',
  hint: 'Evenly distribute 3+ bodies or placed parts along X, Y or Z by centers or clear gaps (outer two stay fixed)',
  available: ctx => {
    const multi = multiSelection(ctx, 3);
    if (!multi) return no('Select three or more bodies or placed parts to distribute.');
    return 'error' in multi ? no(multi.error) : ok;
  },
  fields: () => [
    { key: 'axis', label: 'Axis', kind: 'choice', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }] },
    { key: 'mode', label: 'Spacing', kind: 'choice', options: [{ value: 'gaps', label: 'Equal gaps' }, { value: 'centers', label: 'Equal centers' }] },
  ],
  defaults: () => ({ axis: 'x', mode: 'gaps' }),
  steps: (ctx) => {
    const multi = multiSelection(ctx, 3);
    if (!multi || 'error' in multi) return [{ label: 'Bodies', text: 'select three or more bodies or parts', done: false }];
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

function snapSelection(ctx: Ctx, sourceAnchor: EdgeAnchor = 'midpoint', targetAnchor: EdgeAnchor = 'midpoint'): { source: SnapEndpoint; target: SnapEndpoint | null } | null {
  if (ctx.instanceSelection?.length) return null;
  const { faces, edges, bodies, vertices } = ctx.selection;
  if (faces.length || bodies.length) return null;
  const verts = vertices ?? [];
  if (verts.length === 2 && !edges.length) {
    if (verts[0].body === verts[1].body) return null;
    const s = vertexEndpoint(ctx, verts[0]), t = vertexEndpoint(ctx, verts[1]);
    return s && t ? { source: s, target: t } : null;
  }
  if (edges.length === 2 && !verts.length) {
    if (edges[0].body === edges[1].body) return null;
    const s = edgeEndpoint(ctx, edges[0], sourceAnchor), t = edgeEndpoint(ctx, edges[1], targetAnchor);
    return s && t ? { source: s, target: t } : null;
  }
  if (verts.length === 1 && edges.length === 1) {
    if (verts[0].body === edges[0].body) return null;
    const s = vertexEndpoint(ctx, verts[0]), t = edgeEndpoint(ctx, edges[0], targetAnchor);
    return s && t ? { source: s, target: t } : null;
  }
  if (verts.length === 1 && !edges.length) {
    const s = vertexEndpoint(ctx, verts[0]);
    return s ? { source: s, target: null } : null;
  }
  if (edges.length === 1 && !verts.length) {
    const s = edgeEndpoint(ctx, edges[0], sourceAnchor);
    return s ? { source: s, target: null } : null;
  }
  return null;
}

export function awaitingSnapTarget(values: Values): boolean {
  return values.tx === undefined || values.ty === undefined || values.tz === undefined;
}

function snapTargetValues(endpoint: SnapEndpoint): Values {
  return {
    tkind: endpoint.kind,
    tx: endpoint.point[0],
    ty: endpoint.point[1],
    tz: endpoint.point[2],
    targetBody: endpoint.body,
    ...(endpoint.kind === 'edge' ? { targetEdge: endpoint.edge } : {}),
    tlabel: endpoint.label,
  };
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

export const snapMoveCommand: Command = {
  id: 'snap-move', label: 'Snap Move', icon: 'cad-snap', group: 'modify',
  keywords: 'snap move point vertex edge midpoint endpoint align lock axis x y z xy xz yz translate',
  hint: 'Snap a vertex or edge midpoint on one body to a target vertex or edge midpoint (with optional axis lock)',
  available: ctx => snapSelection(ctx)
    ? ok
    : no('Pick a source vertex or edge (or Shift-pick source and target vertices/edges on two bodies) to snap move.'),
  fields: () => [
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
      when: v => v.tkind === 'edge',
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
  ],
  defaults: (ctx): Values => {
    const pair = snapSelection(ctx, 'midpoint', 'midpoint');
    if (!pair) return { sourceAnchor: 'midpoint', targetAnchor: 'midpoint', axisLock: 'none' };
    return {
      sourceAnchor: 'midpoint',
      targetAnchor: 'midpoint',
      axisLock: 'none',
      skind: pair.source.kind,
      sx: pair.source.point[0],
      sy: pair.source.point[1],
      sz: pair.source.point[2],
      ...(pair.target ? snapTargetValues(pair.target) : {}),
    };
  },
  derive: (ctx, values, changed) => {
    if (!changed.includes('sourceAnchor') && !changed.includes('targetAnchor')) return values;
    const next = { ...values };
    const sourceAnchor = values.sourceAnchor === 'start' || values.sourceAnchor === 'end' ? values.sourceAnchor : 'midpoint';
    const targetAnchor = values.targetAnchor === 'start' || values.targetAnchor === 'end' ? values.targetAnchor : 'midpoint';
    const pair = snapSelection(ctx, sourceAnchor, targetAnchor);
    if (pair) {
      next.skind = pair.source.kind;
      next.sx = pair.source.point[0];
      next.sy = pair.source.point[1];
      next.sz = pair.source.point[2];
    }
    if (next.tkind === 'edge' && next.targetBody !== undefined && next.targetEdge !== undefined) {
      const targetBody = ctx.bodies[Number(next.targetBody)];
      const pt = targetBody ? edgeAnchorPoint(targetBody.mesh, Number(next.targetEdge), targetAnchor) : null;
      if (pt) {
        next.tx = pt[0];
        next.ty = pt[1];
        next.tz = pt[2];
      }
    }
    return next;
  },
  steps: (ctx, v) => {
    const sourceAnchor = v.sourceAnchor === 'start' || v.sourceAnchor === 'end' ? v.sourceAnchor : 'midpoint';
    const targetAnchor = v.targetAnchor === 'start' || v.targetAnchor === 'end' ? v.targetAnchor : 'midpoint';
    const pair = snapSelection(ctx, sourceAnchor, targetAnchor);
    return [
      { label: 'From', text: pair ? pair.source.label : 'pick a vertex or edge', done: !!pair },
      awaitingSnapTarget(v)
        ? { label: 'To', text: 'click a target vertex or edge on another body', done: false }
        : { label: 'To', text: typeof v.tlabel === 'string' && v.tlabel ? v.tlabel : fmtPt([Number(v.tx), Number(v.ty), Number(v.tz)]), done: true },
    ];
  },
  onPick: (ctx, v, hit) => {
    const sourceAnchor = v.sourceAnchor === 'start' || v.sourceAnchor === 'end' ? v.sourceAnchor : 'midpoint';
    const targetAnchor = v.targetAnchor === 'start' || v.targetAnchor === 'end' ? v.targetAnchor : 'midpoint';
    const pair = snapSelection(ctx, sourceAnchor, targetAnchor);
    if (!pair) return null;
    if (hit.vertex) {
      if (hit.vertex.body === pair.source.body) return { error: 'Pick a vertex or edge on another body to snap to.' };
      const dst = vertexEndpoint(ctx, hit.vertex);
      if (!dst) return { error: 'Pick a valid vertex on another body.' };
      const next: Values = { ...v, ...snapTargetValues(dst) };
      return next;
    }
    if (hit.edge) {
      if (hit.edge.body === pair.source.body) return { error: 'Pick a vertex or edge on another body to snap to.' };
      const dst = edgeEndpoint(ctx, hit.edge, targetAnchor);
      if (!dst) return { error: 'Pick a valid edge on another body.' };
      const next: Values = { ...v, ...snapTargetValues(dst) };
      return next;
    }
    return { error: 'Click a vertex or edge on another body to snap to.' };
  },
  build: (ctx, v) => {
    const sourceAnchor = parseEdgeAnchor(v.sourceAnchor, 'midpoint');
    const targetAnchor = parseEdgeAnchor(v.targetAnchor, 'midpoint');
    const axisLock = parseAxisLock(v.axisLock);
    const pair = snapSelection(ctx, sourceAnchor, targetAnchor);
    if (!pair) throw refusal('ALIGN_PICK', 'Snap Move: pick a source vertex or edge on a body to move.');
    const srcBody = ctx.bodies[pair.source.body];
    if (!srcBody) throw refusal('ALIGN_PICK', 'Snap Move: the source body is no longer available.');
    const srcPt = pair.source.point;
    let dstPt: V3 | null = null;
    if (v.tkind === 'edge' && v.targetBody !== undefined && v.targetEdge !== undefined) {
      const targetBodyIdx = Number(v.targetBody), targetEdgeIdx = Number(v.targetEdge);
      if (targetBodyIdx === pair.source.body) throw refusal('ALIGN_PICK', 'Snap Move: pick a target on a different body.');
      const targetBody = ctx.bodies[targetBodyIdx];
      dstPt = targetBody ? edgeAnchorPoint(targetBody.mesh, targetEdgeIdx, targetAnchor) : null;
    } else if (v.tx !== undefined && v.ty !== undefined && v.tz !== undefined) {
      const candidate: V3 = [Number(v.tx), Number(v.ty), Number(v.tz)];
      if (candidate.every(Number.isFinite)) dstPt = candidate;
    } else if (pair.target) {
      dstPt = pair.target.point;
    }
    if (!dstPt) throw refusal('ALIGN_PICK', 'Snap Move: click a target vertex or edge on another body.');
    const raw: V3 = [dstPt[0] - srcPt[0], dstPt[1] - srcPt[1], dstPt[2] - srcPt[2]];
    const delta = applyAxisLock(raw, axisLock).map(r6) as V3;
    if (!delta.every(x => Number.isFinite(x) && Math.abs(x) <= CadPartLimits.length)) {
      throw refusal('VALUE', `Snap Move: offset exceeds the ±${CadPartLimits.length} mm coordinate limit.`);
    }
    if (delta.every(x => Math.abs(x) <= 1e-6)) {
      throw refusal('NO_CHANGE', 'The selected points are already aligned along the unlocked axes.');
    }
    return withNode(ctx.doc, { kind: 'translate', parent: refOf(srcBody), offset: delta });
  },
};
