import { withNode } from '../doc/graph';
import type { ModelNode, StudioDoc, SurfaceEmbossNode } from '../doc/types';
import { surfaceEmbossNodeProblem } from '../engine/surfaceEmboss';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import { refOf } from './bodyRef';
import { pickedSketches } from './profiles';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';

type SurfaceEmbossModelNode = Extract<ModelNode, { kind: 'surface-emboss' }>;

const OK = { ok: true as const };

function parseNum(v: unknown, label: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw refusal('VALUE', `${label} must be a finite number.`);
  return n;
}

function pickedTargets(ctx: Ctx): { bodyIndex: number; faces: string[] } | string {
  const picks = ctx.selection.faces;
  if (!picks.length) return 'Pick one or more target faces on a solid body.';
  const bodyIndex = picks[0].body;
  const body = ctx.bodies[bodyIndex];
  if (!body) return 'Selected face body is not evaluated.';
  const faces: string[] = [];
  for (const p of picks) {
    if (p.body !== bodyIndex) return 'Select target faces from a single body.';
    const f = body.mesh.faces[p.face];
    if (!f || !f.name) return 'Selected face has no stable name.';
    for (const part of f.name.split('+')) {
      if (part && !faces.includes(part)) faces.push(part);
    }
  }
  return { bodyIndex, faces };
}

function resolveSketchPick(ctx: Ctx, values: Values): number | string {
  if (values.sketch !== undefined && values.sketch !== '' && Number.isInteger(Number(values.sketch))) {
    const idx = Number(values.sketch);
    if (idx >= 0 && ctx.doc.nodes[idx]?.kind === 'sketch') return idx;
  }
  const picked = pickedSketches(ctx.doc.nodes, ctx.selection.sketches);
  if (picked.length > 0) return picked[0];
  for (let i = ctx.doc.nodes.length - 1; i >= 0; i--) {
    if (ctx.doc.nodes[i]?.kind === 'sketch' && !ctx.doc.nodes[i].suppressed) return i;
  }
  return 'Finish a closed 2D sketch first or select one in the History / viewport.';
}

function fields(_ctx: Ctx): Field[] {
  return [
    {
      key: 'mode',
      label: 'Mode',
      kind: 'choice',
      options: [
        { value: 'emboss', label: 'Emboss' },
        { value: 'deboss', label: 'Deboss' },
        { value: 'split-face', label: 'Split face' },
      ],
    },
    { key: 'depth', label: 'Depth', kind: 'mm', min: 0.05, max: 10000 },
    {
      key: 'projection',
      label: 'Projection',
      kind: 'choice',
      options: [
        { value: 'along-direction', label: 'Along sketch normal / vector' },
        { value: 'closest-point', label: 'Closest surface normal' },
      ],
    },
    { key: 'dx', label: 'Dir X (0 = auto)', kind: 'mm', min: -1000, max: 1000 },
    { key: 'dy', label: 'Dir Y (0 = auto)', kind: 'mm', min: -1000, max: 1000 },
    { key: 'dz', label: 'Dir Z (0 = auto)', kind: 'mm', min: -1000, max: 1000 },
    { key: 'name', label: 'Name (optional)', kind: 'text', maxLength: 64, optional: true },
  ];
}

function directionFromValues(values: Values): [number, number, number] | undefined {
  const dx = Number(values.dx ?? 0), dy = Number(values.dy ?? 0), dz = Number(values.dz ?? 0);
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
    throw refusal('VALUE', 'Direction components must be finite numbers.');
  }
  const l = Math.hypot(dx, dy, dz);
  return l > 1e-9 ? [dx, dy, dz] : undefined;
}

function modeFromValue(v: unknown): SurfaceEmbossNode['mode'] {
  if (v === 'deboss' || v === 'split-face' || v === 'emboss') return v;
  throw refusal('VALUE', 'Mode must be emboss, deboss, or split-face.');
}

function projectionFromValue(v: unknown): NonNullable<SurfaceEmbossNode['projection']> {
  if (v === undefined || v === 'along-direction' || v === 'closest-point') return (v ?? 'along-direction') as NonNullable<SurfaceEmbossNode['projection']>;
  throw refusal('VALUE', 'Projection must be along-direction or closest-point.');
}

export const surfaceEmbossCommand: Command = {
  id: 'surface-emboss',
  label: 'Surface emboss',
  icon: 'cad-surface-emboss',
  group: 'modify',
  hint: 'Conformally emboss, deboss, or split curved faces with a closed sketch or outline',
  keywords: 'surface emboss deboss split face conformal curve sphere loft subd nurbs',
  available(ctx) {
    const tgt = pickedTargets(ctx);
    if (typeof tgt === 'string') return { ok: false, reason: tgt };
    const sk = resolveSketchPick(ctx, {});
    if (typeof sk === 'string') return { ok: false, reason: sk };
    return OK;
  },
  fields,
  defaults: () => ({ mode: 'emboss', depth: 2, projection: 'along-direction', dx: 0, dy: 0, dz: 0, name: '' }),
  handles(ctx: Ctx, values: Values): HandleSpec[] {
    if (values.mode === 'split-face') return [];
    const pick = ctx.selection.faces[0];
    const face = pick ? ctx.bodies[pick.body]?.mesh.faces[pick.face] : undefined;
    if (!face) return [];
    const depth = Number(values.depth ?? 2);
    if (!Number.isFinite(depth)) return [];
    const dx = Number(values.dx ?? 0), dy = Number(values.dy ?? 0), dz = Number(values.dz ?? 0);
    const customLen = Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz) ? Math.hypot(dx, dy, dz) : 0;
    const rawDir: [number, number, number] = customLen > 1e-6
      ? [dx / customLen, dy / customLen, dz / customLen]
      : [face.normal[0], face.normal[1], face.normal[2]];
    const nLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
    if (nLen < 1e-6) return [];
    const sign = values.mode === 'deboss' ? -1 : 1;
    const dir: [number, number, number] = [
      (rawDir[0] / nLen) * sign,
      (rawDir[1] / nLen) * sign,
      (rawDir[2] / nLen) * sign,
    ];
    return [{
      key: 'depth',
      at: [
        face.centroid[0] + dir[0] * depth,
        face.centroid[1] + dir[1] * depth,
        face.centroid[2] + dir[2] * depth,
      ],
      dir,
      min: 0.05,
      max: 10000,
      step: 0.5,
      flipOnZero: { key: 'mode', normal: 'emboss', flipped: 'deboss', minAbs: 0.05 },
    }];
  },
  build(ctx: Ctx, values: Values): StudioDoc {
    const tgt = pickedTargets(ctx);
    if (typeof tgt === 'string') throw refusal('VALUE', tgt);
    const sk = resolveSketchPick(ctx, values);
    if (typeof sk === 'string') throw refusal('VALUE', sk);

    const body = ctx.bodies[tgt.bodyIndex];
    const mode = modeFromValue(values.mode ?? 'emboss');
    const projection = projectionFromValue(values.projection);
    const depth = mode !== 'split-face' ? parseNum(values.depth ?? 2, 'Depth') : undefined;
    const direction = directionFromValues(values);
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : undefined;

    const node: SurfaceEmbossModelNode = {
      kind: 'surface-emboss',
      parent: refOf(body),
      faces: tgt.faces,
      sketch: sk,
      mode,
      ...(depth !== undefined ? { depth } : {}),
      projection,
      ...(direction ? { direction } : {}),
      ...(name ? { name } : {}),
    };
    const why = surfaceEmbossNodeProblem(node, ctx.doc.parameters);
    if (why) throw refusal('VALUE', why);
    return captureSignatures(withNode(ctx.doc, node), [body]);
  },
};

export function surfaceEmbossEditCommand(index: number, node: SurfaceEmbossModelNode): Command {
  return {
    id: 'edit',
    label: 'Edit Surface emboss',
    icon: 'cad-surface-emboss',
    group: 'modify',
    hint: 'Modify surface emboss mode, depth, or projection settings',
    available: () => OK,
    fields: () => {
      const base = fields({} as Ctx);
      if (node.mode === 'split-face' || typeof node.depth === 'object') {
        return base.filter(f => f.key !== 'depth' || node.mode === 'split-face');
      }
      return base;
    },
    defaults: () => ({
      mode: node.mode,
      depth: typeof node.depth === 'number' ? node.depth : 2,
      projection: node.projection ?? 'along-direction',
      dx: node.direction?.[0] ?? 0,
      dy: node.direction?.[1] ?? 0,
      dz: node.direction?.[2] ?? 0,
      name: node.name ?? '',
    }),
    build(ctx: Ctx, values: Values): StudioDoc {
      const before = ctx.doc.nodes[index];
      if (!before || before.kind !== 'surface-emboss') {
        throw refusal('BAD_REFERENCE', 'Surface emboss feature moved. Reselect it.');
      }
      const mode = modeFromValue(values.mode ?? before.mode);
      const projection = projectionFromValue(values.projection ?? before.projection);
      const depth = mode === 'split-face'
        ? undefined
        : values.depth !== undefined
          ? parseNum(values.depth, 'Depth')
          : before.depth ?? 2;
      const direction = ('dx' in values || 'dy' in values || 'dz' in values)
        ? directionFromValues(values)
        : before.direction;
      const name = typeof values.name === 'string' ? (values.name.trim() || undefined) : before.name;
      const updated: SurfaceEmbossModelNode = {
        ...before,
        mode,
        projection,
        ...(depth !== undefined ? { depth } : {}),
        ...(direction ? { direction } : {}),
        ...(name ? { name } : {}),
      };
      if (mode === 'split-face') delete (updated as { depth?: unknown }).depth;
      if (!direction) delete (updated as { direction?: unknown }).direction;
      if (!name) delete (updated as { name?: unknown }).name;
      const why = surfaceEmbossNodeProblem(updated, ctx.doc.parameters);
      if (why) throw refusal('VALUE', why);
      const nodes = [...ctx.doc.nodes];
      nodes[index] = updated;
      return { ...ctx.doc, nodes };
    },
  };
}
