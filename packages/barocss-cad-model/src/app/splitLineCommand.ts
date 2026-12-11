// Solid/Surface Split Line command (#2994 / #2230): splits faces cleanly by an intersection plane
// (with interactive 3D drag handle), a mold silhouette parting direction, or a projected sketch.
import { withNode } from '../doc/graph';
import type { SplitLineNode } from '../doc/nodeTypes';
import type { BodyResult } from '../engine/evaluate';
import { refusal } from '../engine/refusal';
import type { Vec3 } from '../engine/vec3';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, HandleSpec } from './commands';
import { oneProfile } from './profileCommands';

const OK = { ok: true as const };
const NO_FACE = { ok: false as const, reason: 'Select one or more faces on a solid body to split with a Split Line.' };

const SPLIT_LINE_MODE_OPTIONS = [
  { value: 'intersection', label: 'Plane intersection' },
  { value: 'silhouette', label: 'Silhouette parting line' },
  { value: 'projection', label: 'Sketch projection' },
] as const;

const SPLIT_LINE_AXIS_OPTIONS = [
  { value: 'x', label: 'X axis' },
  { value: 'y', label: 'Y axis' },
  { value: 'z', label: 'Z axis' },
] as const;

const SPLIT_LINE_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Split mode', kind: 'choice', options: SPLIT_LINE_MODE_OPTIONS },
  { key: 'planeAxis', label: 'Cut plane axis', kind: 'choice', options: SPLIT_LINE_AXIS_OPTIONS, when: v => v.mode === 'intersection' || !v.mode },
  { key: 'planeOffset', label: 'Plane position', kind: 'mm', step: 1, when: v => v.mode === 'intersection' || !v.mode },
  { key: 'pullAxis', label: 'Pull direction', kind: 'choice', options: SPLIT_LINE_AXIS_OPTIONS, when: v => v.mode === 'silhouette' || v.mode === 'projection' },
];

function splitLineTarget(ctx: Ctx): { body: BodyResult; faceIndices: number[]; faceNames: string[]; sketch: number | null } | null {
  const selFaces = ctx.selection.faces;
  if (!selFaces.length) return null;
  const bodyIds = new Set(selFaces.map(f => f.body));
  if (bodyIds.size !== 1) return null;
  const [bodyIdx] = bodyIds;
  const body = ctx.bodies[bodyIdx];
  if (!body || body.family === 'point-cloud') return null;
  const faceIndices: number[] = [];
  const faceNames: string[] = [];
  for (const s of selFaces) {
    const face = body.mesh.faces[s.face];
    if (!face) continue;
    const expanded = face.nativeFaces?.length
      ? face.nativeFaces.map(nf => nf.name)
      : [face.nativePlaneName ?? face.name.split('+')[0]];
    let added = false;
    for (const name of expanded) {
      if (name && !faceNames.includes(name)) {
        faceNames.push(name);
        added = true;
      }
    }
    if (added) faceIndices.push(s.face);
  }
  if (!faceNames.length) return null;
  return { body, faceIndices, faceNames, sketch: oneProfile(ctx)?.index ?? null };
}

function defaultPlaneAxis(body: BodyResult, faceIndex: number): 'x' | 'y' | 'z' {
  const face = body.mesh.faces[faceIndex];
  const n = face?.normal ?? [0, 0, 1];
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  // Pick a cutting plane orthogonal to the face's dominant normal so it cleanly slices the face
  if (az >= ax && az >= ay) return 'x';
  if (ax >= ay && ax >= az) return 'y';
  return 'x';
}

function axisUnit(axis: 'x' | 'y' | 'z'): Vec3 {
  if (axis === 'x') return [1, 0, 0];
  if (axis === 'y') return [0, 1, 0];
  return [0, 0, 1];
}

export const splitLineCommand: Command = {
  id: 'split-line',
  label: 'Split Line',
  icon: 'cad-split-line',
  group: 'modify',
  keywords: 'split line parting silhouette projection intersection face divide draft mold fea load',
  hint: 'Divide selected faces along a cutting plane, a mold silhouette parting line, or a projected sketch for draft, FEA loads, or decals',
  available: ctx => splitLineTarget(ctx) ? OK : NO_FACE,
  fields: () => SPLIT_LINE_FIELDS,
  defaults: ctx => {
    const p = splitLineTarget(ctx);
    const firstFace = p ? p.body.mesh.faces[p.faceIndices[0]] : undefined;
    const isCurved = firstFace !== undefined && firstFace.kind !== 'plane';
    const planeAxis = p ? defaultPlaneAxis(p.body, p.faceIndices[0]) : 'x';
    const centroid = firstFace?.centroid ?? [0, 0, 0];
    const rawOff = planeAxis === 'x' ? centroid[0] : planeAxis === 'y' ? centroid[1] : centroid[2];
    const planeOffset = Math.round(rawOff * 2) / 2;
    const mode = p?.sketch !== null && p?.sketch !== undefined
      ? 'projection'
      : isCurved
        ? 'silhouette'
        : 'intersection';
    const pullAxis: 'x' | 'y' | 'z' = firstFace?.exact?.kind === 'cylinder'
      ? (Math.abs(firstFace.exact.a[2]) > 0.7 ? 'x' : 'z')
      : 'z';
    return {
      mode,
      planeAxis,
      planeOffset,
      pullAxis,
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = splitLineTarget(ctx);
    if (!p) return [];
    const mode = v.mode === 'silhouette' || v.mode === 'projection' ? v.mode : 'intersection';
    if (mode !== 'intersection') return [];
    const ax = v.planeAxis === 'y' || v.planeAxis === 'z' ? v.planeAxis : 'x';
    const off = Number(v.planeOffset ?? 0);
    if (!Number.isFinite(off)) return [];
    const face = p.body.mesh.faces[p.faceIndices[0]];
    const c = face?.centroid ?? [0, 0, 0];
    const at: Vec3 = ax === 'x' ? [off, c[1], c[2]] : ax === 'y' ? [c[0], off, c[2]] : [c[0], c[1], off];
    return [{ key: 'planeOffset', at, dir: axisUnit(ax), step: 1 }];
  },
  steps: ctx => {
    const p = splitLineTarget(ctx);
    return [{
      label: 'Faces',
      text: p ? `${p.faceNames.length} face${p.faceNames.length > 1 ? 's' : ''} on ${p.body.key}` : 'pick one or more faces',
      done: !!p,
    }];
  },
  build: (ctx, v) => {
    const p = splitLineTarget(ctx);
    if (!p) throw refusal('NO_REFERENCE', 'Select one or more faces on a solid body for Split Line.');
    const mode = v.mode === 'silhouette' || v.mode === 'projection' ? v.mode : 'intersection';
    const pullAxis = v.pullAxis === 'x' || v.pullAxis === 'y' ? v.pullAxis : 'z';
    if (mode === 'silhouette') {
      const node: SplitLineNode = {
        kind: 'split-line',
        parent: refOf(p.body),
        faces: p.faceNames,
        mode: 'silhouette',
        pullAxis,
      };
      return withNode(ctx.doc, node);
    }
    if (mode === 'projection') {
      const sketchIdx = p.sketch ?? ctx.doc.nodes.findIndex(n => n.kind === 'sketch');
      if (sketchIdx < 0) throw refusal('NO_REFERENCE', 'Split Line projection mode requires a sketch in the document.');
      const node: SplitLineNode = {
        kind: 'split-line',
        parent: refOf(p.body),
        faces: p.faceNames,
        mode: 'projection',
        sketch: sketchIdx,
        pullAxis,
      };
      return withNode(ctx.doc, node);
    }
    const planeAxis = v.planeAxis === 'y' || v.planeAxis === 'z' ? v.planeAxis : 'x';
    const planeOffset = Number(v.planeOffset ?? 0);
    if (!Number.isFinite(planeOffset)) throw refusal('VALUE', 'Split Line plane position must be a finite number.');
    const node: SplitLineNode = {
      kind: 'split-line',
      parent: refOf(p.body),
      faces: p.faceNames,
      mode: 'intersection',
      planeAxis,
      planeOffset,
    };
    return withNode(ctx.doc, node);
  },
};
