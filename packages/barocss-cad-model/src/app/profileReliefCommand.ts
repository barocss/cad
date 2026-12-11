// Profile relief command: emboss or engrave 1..64 closed line-only sketches onto a flat +Z top face.
import { withNode } from '../doc/graph';
import { featureLabel } from '../doc/labels';
import { profileReliefNodeProblem } from '../doc/validate';
import type { ModelNode } from '../doc/types';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import { refOf } from './bodyRef';
import { pickedSketches } from './profiles';
import type { Command, Ctx, Field, Values } from './commands';

type ProfileReliefModelNode = Extract<ModelNode, { kind: 'profile-relief' }>;
const OK = { ok: true as const };

function pickedTopFace(ctx: Ctx) {
  const picks = ctx.selection.faces;
  if (picks.length !== 1 || ctx.selection.edges.length) return 'Pick one flat top face facing +Z.';
  const body = ctx.bodies[picks[0].body], face = body?.mesh.faces[picks[0].face];
  if (!body || !face || face.kind !== 'plane' || Math.abs(face.normal[0]) > 1e-6 || Math.abs(face.normal[1]) > 1e-6 || Math.abs(face.normal[2] - 1) > 1e-6) {
    return 'Pick one flat top face facing +Z.';
  }
  const raw = face.nativePlaneName ?? (face.name.includes('+') ? undefined : face.name);
  if (!raw || raw.includes('+')) return 'Pick one uniquely named top face.';
  return { body, face: raw, meshFace: face };
}

function availableSketchOptions(ctx: Ctx): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [];
  for (let i = 0; i < ctx.doc.nodes.length; i++) {
    const n = ctx.doc.nodes[i];
    if ((n.kind === 'sketch' || n.kind === 'driven-sketch') && !n.suppressed) {
      options.push({ value: String(i), label: `${i + 1}. ${featureLabel(n, i, ctx.doc.nodes)}` });
    }
  }
  return options;
}

function resolveSketchIndices(ctx: Ctx, values: Values): number[] | string {
  const picked = pickedSketches(ctx.doc.nodes, ctx.selection.sketches);
  if (picked.length > 0) return picked;
  if (values.sketch !== undefined && values.sketch !== '') {
    const idx = Number(values.sketch);
    const n = Number.isInteger(idx) ? ctx.doc.nodes[idx] : undefined;
    if (n && (n.kind === 'sketch' || n.kind === 'driven-sketch') && !n.suppressed) return [idx];
  }
  for (let i = ctx.doc.nodes.length - 1; i >= 0; i--) {
    const n = ctx.doc.nodes[i];
    if ((n.kind === 'sketch' || n.kind === 'driven-sketch') && !n.suppressed) return [i];
  }
  return 'Finish or select at least one closed 2D sketch for the relief profile.';
}

export const profileReliefCommand: Command = {
  id: 'profile-relief',
  label: 'Profile relief',
  icon: 'cad-profile-relief',
  group: 'modify',
  hint: 'Emboss or engrave closed line-only sketches onto a flat +Z top face',
  keywords: 'profile relief emboss engrave sketch pocket pad',
  available: ctx => {
    const top = pickedTopFace(ctx);
    if (typeof top === 'string') return { ok: false, reason: top };
    const picked = pickedSketches(ctx.doc.nodes, ctx.selection.sketches);
    if (picked.length > 0) return OK;
    return availableSketchOptions(ctx).length > 0
      ? OK
      : { ok: false, reason: 'Finish or select at least one closed 2D sketch first.' };
  },
  fields: ctx => {
    const picked = pickedSketches(ctx.doc.nodes, ctx.selection.sketches);
    const sketchOptions = availableSketchOptions(ctx);
    const out: Field[] = [];
    if (!picked.length && sketchOptions.length) {
      out.push({ key: 'sketch', label: 'Profile sketch', kind: 'choice', options: sketchOptions });
    }
    out.push(
      {
        key: 'mode',
        label: 'Operation',
        kind: 'choice',
        options: [{ value: 'emboss', label: 'Emboss' }, { value: 'engrave', label: 'Engrave' }],
      },
      { key: 'depth', label: 'Depth', kind: 'mm', min: 0.01, max: 10000 },
      { key: 'clearance', label: 'Edge clearance', kind: 'mm', min: 0, max: 1000 },
    );
    return out;
  },
  defaults: ctx => {
    const options = availableSketchOptions(ctx);
    return {
      ...(options.length ? { sketch: options[options.length - 1].value } : {}),
      mode: 'emboss',
      depth: 2,
      clearance: 0,
    };
  },
  handles: (ctx, values) => {
    const top = pickedTopFace(ctx);
    if (typeof top === 'string') return [];
    const [cx, cy, z] = top.meshFace.centroid;
    const depth = Number(values.depth) || 0;
    const sign = values.mode === 'engrave' ? -1 : 1;
    return [{ key: 'depth', at: [cx, cy, z + sign * depth], dir: [0, 0, sign], min: 0.05 }];
  },
  build: (ctx, values) => {
    const top = pickedTopFace(ctx);
    if (typeof top === 'string') throw refusal('BAD_REFERENCE', top);
    const sketches = resolveSketchIndices(ctx, values);
    if (typeof sketches === 'string') throw refusal('BAD_REFERENCE', sketches);
    const depth = Number(values.depth);
    const clearance = Number(values.clearance ?? 0);
    const mode: ProfileReliefModelNode['mode'] = values.mode === 'engrave' ? 'engrave' : values.mode === 'emboss' ? 'emboss' : (() => { throw refusal('VALUE', 'Operation must be emboss or engrave.'); })();
    const node: ProfileReliefModelNode = {
      kind: 'profile-relief',
      parent: refOf(top.body),
      faces: [top.face],
      sketches,
      depth,
      mode,
      ...(Number.isFinite(clearance) && clearance > 0 ? { clearance } : {}),
    };
    const problem = profileReliefNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
    if (problem) throw refusal('VALUE', problem);
    return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
  },
};
