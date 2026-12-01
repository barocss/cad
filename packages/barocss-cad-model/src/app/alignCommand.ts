// Align & Distribute:
// - 1:1 Face Align / Drop-to-Floor: put a body's face on another body's face (or a body down on the floor).
// - Multi-Body Align (2+ bodies or placed assembly instances): align along X, Y or Z to min, center or max,
//   referenced to the first selected anchor or the collective selection bounds.
// - Multi-Body Distribute (3+ bodies or placed assembly instances): keep the two outer bodies/instances fixed
//   and evenly space the interior ones by equal center-to-center spacing or equal clear gaps.
import { withNode } from '../doc/graph';
import type { AlignFace, Axis, ModelNode, PartInstance, StudioDoc } from '../doc/types';
import { evaluatePlaced, type BodyResult } from '../engine/evaluate';
import { boundsOf } from '../engine/bounds';
import { hostOf } from '../engine/occurrences';
import { placedBase, placedDoc } from '../engine/placedDoc';
import { placementOf } from '../engine/placement';
import type { Command, Ctx, Field, Values } from './commands';
import { dot, cross } from '../engine/vec3';

type V3 = [number, number, number];
type AlignMode = 'min' | 'center' | 'max';
type AlignReference = 'anchor' | 'bounds';
type DistributeMode = 'centers' | 'gaps';
const ok = { ok: true as const }, no = (reason: string) => ({ ok: false as const, reason });
const r6 = (x: number) => Math.round(x * 1e6) / 1e6 || 0;
const AXIS_INDEX: Readonly<Record<Axis, 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };
const ALIGN_EDGE_LABELS: Readonly<Record<Axis, { min: string; max: string }>> = {
  x: { min: 'Min (Left)', max: 'Max (Right)' },
  y: { min: 'Min (Front)', max: 'Max (Back)' },
  z: { min: 'Min (Bottom)', max: 'Max (Top)' },
};
import { refOf, selectedBodies } from './bodyRef';
import { featureId } from '../doc/ids';
import { refusal } from '../engine/refusal';
import { CadPartLimits } from '@barocss/cad';

/** v turned right-handed about coordinate axis k by deg (multiples of 90° come out exact). */
export function turnAbout(v: readonly number[], k: 0 | 1 | 2, deg: number): V3 {
  const a = deg * Math.PI / 180, c = Math.round(Math.cos(a) * 1e12) / 1e12, s = Math.round(Math.sin(a) * 1e12) / 1e12, i = (k + 1) % 3, j = (k + 2) % 3, out = [...v] as V3;
  out[i] = v[i] * c - v[j] * s; out[j] = v[i] * s + v[j] * c;
  return out;
}
/**
 * The turn that makes unit normal `from` point along `to` (both along X, Y or Z): none, a quarter turn
 * about the axis square to both, or a half turn about one square to `from`. Null for other directions.
 */
export function turnOnto(from: readonly number[], to: readonly number[]): { axis: 0 | 1 | 2; deg: number } | null | 'none' {
  const axial = (v: readonly number[]) => v.filter(x => Math.abs(x) > 1e-6).length === 1 && v.every(x => Math.abs(x) < 1e-6 || Math.abs(Math.abs(x) - 1) < 1e-6);
  if (!axial(from) || !axial(to)) return null;
  const c = dot(from, to);
  if (c > 0.5) return 'none';
  if (c < -0.5) return { axis: [0, 1, 2].find(k => Math.abs(from[k]) < 0.5) as 0 | 1 | 2, deg: 180 };
  const ax = cross(from, to), k = [0, 1, 2].find(i => Math.abs(ax[i]) > 0.5) as 0 | 1 | 2;
  return { axis: k, deg: ax[k] > 0 ? 90 : -90 };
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

function source(ctx: Ctx): { body: BodyResult; index: number; normal: V3; centroid: V3; name: string } | null {
  if (ctx.instanceSelection?.length) return null;
  const { faces, edges } = ctx.selection;
  if (faces.length !== 1 || edges.length || selectedBodies(ctx.selection).length > 1) return null;
  const body = ctx.bodies[faces[0].body], f = body?.mesh.faces[faces[0].face];
  return f && f.kind === 'plane' ? { body, index: faces[0].body, normal: [...f.normal] as V3, centroid: [...f.centroid] as V3, name: f.name.split('+')[0] } : null;
}
const wholeBody = (ctx: Ctx) => !ctx.instanceSelection?.length && ctx.selection.bodies.length === 1 && !ctx.selection.faces.length && !ctx.selection.edges.length ? ctx.bodies[ctx.selection.bodies[0]] : undefined;
const target = (v: Values): { normal: V3; centroid: V3 } | null =>
  v.target === 'face' && v.tnx !== undefined ? { normal: [Number(v.tnx), Number(v.tny), Number(v.tnz)], centroid: [Number(v.tcx), Number(v.tcy), Number(v.tcz)] } : null;

export function awaitingAlignTarget(values: Values): boolean {
  return values.target === 'face' && !target(values);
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

export const alignCommand: Command = {
  id: 'align', label: 'Align', icon: 'cad-align', group: 'modify', shortcut: 'A',
  keywords: 'place on put mate snap floor ground drop touch stack flush multi align min center max left right front back top bottom anchor bounds',
  hint: 'Align 2+ bodies/parts along X, Y or Z (min/center/max), put a face onto another face, or drop a body on the floor',
  available: ctx => {
    const multi = multiSelection(ctx, 2);
    if (multi) return 'error' in multi ? no(multi.error) : ok;
    return source(ctx) || wholeBody(ctx) ? ok : no('Select two or more bodies/parts to align, pick a flat face to mate, or select one body to drop on the floor.');
  },
  fields: (ctx, values) => {
    const multi = multiSelection(ctx, 2);
    if (multi && !('error' in multi)) return multiAlignFields(values);
    return [
      { key: 'target', label: 'Onto', kind: 'choice', options: [...(source(ctx) ? [{ value: 'face', label: 'A face' }] : []), { value: 'floor', label: 'The floor (Z 0)' }] },
      { key: 'align', label: 'Line up', kind: 'choice', options: [{ value: 'touch', label: 'Touch only' }, { value: 'centre', label: 'Touch, middles lined up' }], when: v => v.target === 'face' },
      { key: 'gap', label: 'Gap', kind: 'mm', min: 0, max: CadPartLimits.length },
    ];
  },
  defaults: (ctx): Values => {
    const multi = multiSelection(ctx, 2);
    if (multi && !('error' in multi)) return { axis: 'x', mode: 'min', reference: 'anchor' };
    return { target: source(ctx) ? 'face' : 'floor', align: 'centre', gap: 0 };
  },
  steps: (ctx, v) => {
    const multi = multiSelection(ctx, 2);
    if (multi && !('error' in multi)) {
      const noun = multi.kind === 'instance' ? 'Parts' : 'Bodies';
      const refText = v.reference === 'bounds' ? 'selection bounds' : `anchor ${multi.items[0].label}`;
      return [{ label: noun, text: `${multi.items.length} selected · ${refText}`, done: true }];
    }
    const s = source(ctx), b = wholeBody(ctx);
    return [{ label: 'Move', text: s ? `face ${s.name}` : b ? 'the body (its lowest point)' : 'pick a face or a body', done: !!(s || b) },
      ...(awaitingAlignTarget(v) ? [{ label: 'Target', text: 'click a flat face of another body', done: false }] : [])];
  },
  onPick: (ctx, v, hit) => {
    const s = source(ctx); if (!s || !hit.face) return null;
    if (hit.face.body === s.index) return { error: 'Pick a face of another body to put it on.' };
    const f = ctx.bodies[hit.face.body]?.mesh.faces[hit.face.face]; if (!f) return null;
    if (f.kind !== 'plane') return { error: 'Pick a flat face to put it on.' };
    const next: Values = { ...v, target: 'face', tnx: f.normal[0], tny: f.normal[1], tnz: f.normal[2], tcx: f.centroid[0], tcy: f.centroid[1], tcz: f.centroid[2], tname: f.name.split('+')[0], targetBody: hit.face.body, targetFace: hit.face.face };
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
    if (!Number.isFinite(gap) || gap < 0 || gap > CadPartLimits.length)
      throw refusal('VALUE', `Align: enter a Gap from 0 to ${CadPartLimits.length} mm.`);
    const targetPick = { body: Number(v.targetBody), face: Number(v.targetFace) };
    const sourceBinding = s && alignFaceBinding(ctx, ctx.selection.faces[0]);
    const targetBinding = v.target === 'face' && alignFaceBinding(ctx, targetPick);
    if (sourceBinding && targetBinding && targetPick.body !== s?.index && !ctx.doc.instances?.length) {
      return withNode(ctx.doc, { kind: 'align', version: 1, parent: refOf(body), source: sourceBinding,
        target: { ...targetBinding, body: refOf(ctx.bodies[targetPick.body]) }, gap, lineUp: v.align === 'centre' ? 'centre' : 'touch' });
    }
    const { min, max } = body.mesh.bounds, pivot = [0, 1, 2].map(k => r6((min[k] + max[k]) / 2)) as V3;
    let parent = refOf(body), doc = ctx.doc, delta: V3;
    if (!s) {
      // The whole body down (or up) onto the floor.
      delta = [0, 0, r6(gap - min[2])];
    } else {
      const t = v.target === 'floor' ? { normal: [0, 0, 1] as V3, centroid: [s.centroid[0], s.centroid[1], 0] as V3 } : target(v);
      if (!t) throw refusal('ALIGN_PICK', 'Click the flat face of another body to put it on (or choose the floor).');
      const want: V3 = [-t.normal[0], -t.normal[1], -t.normal[2]], turn = turnOnto(s.normal, want);
      if (turn === null) throw refusal('ALIGN_TURN', 'The faces must face along X, Y or Z for the body to be turned onto it: turn it first (Rotate).');
      let c = s.centroid;
      if (turn !== 'none') {
        doc = withNode(doc, { kind: 'rotate', parent, axis: 'xyz'[turn.axis] as Axis, angle: turn.deg, pivot } as ModelNode);
        parent = { node: doc.nodes.length - 1, side: 'solid' };
        c = turnAbout([c[0] - pivot[0], c[1] - pivot[1], c[2] - pivot[2]], turn.axis, turn.deg).map((x, k) => x + pivot[k]) as V3;
      }
      const n = t.normal, along = dot([t.centroid[0] - c[0], t.centroid[1] - c[1], t.centroid[2] - c[2]], n) + gap;
      delta = v.align === 'centre' && v.target === 'face'
        ? [0, 1, 2].map(k => r6(t.centroid[k] - c[k] + n[k] * gap)) as V3
        : [0, 1, 2].map(k => r6(n[k] * along)) as V3;
    }
    if (delta.every(x => x === 0) && doc === ctx.doc) throw refusal('NO_CHANGE', 'It is already there.');
    return delta.every(x => x === 0) ? doc : withNode(doc, { kind: 'translate', parent, offset: delta });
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
