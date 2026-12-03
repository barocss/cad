import { withNode } from '../doc/graph';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import type { Command, Ctx } from './commands';
import { refOf } from './bodyRef';

const SELECT_REASON = 'Select one or more faces of one solid body to transform.';

function selectedFaceNames(ctx: Ctx) {
  const { faces, edges, bodies, sketches, vertices, profileRegions } = ctx.selection;
  if (!faces.length || edges.length || bodies.length || sketches?.length || vertices?.length
    || profileRegions || ctx.direct?.length) return null;
  const bodyIdx = faces[0].body;
  if (faces.some(pick => pick.body !== bodyIdx)) return null;
  const body = ctx.bodies[bodyIdx];
  if (!body || body.family === 'faceted') return null;
  const names: string[] = [];
  for (const pick of faces) {
    const face = body.mesh.faces[pick.face];
    if (!face) return null;
    const raw = face.nativePlaneName ?? face.nativeFaces?.[0]?.name ?? face.name.split('+')[0];
    if (!raw || raw.includes('+')) return null;
    if (!names.includes(raw)) names.push(raw);
  }
  return names.length ? { body, names } : null;
}

export const transformFaceCommand: Command = {
  id: 'transform-face',
  label: 'Transform face',
  icon: 'cad-offset-face',
  group: 'modify',
  hint: 'Move or rotate selected faces, or offset two adjacent planes along their normals.',
  keywords: 'transform face move rotate tilt slant offset direct edit',
  available: ctx => selectedFaceNames(ctx) ? { ok: true } : { ok: false, reason: SELECT_REASON },
  fields: () => [
    { key: 'mode', label: 'Mode', kind: 'choice', options: [{ value: 'translate', label: 'Translate' }, { value: 'rotate', label: 'Rotate' }, { value: 'normal-offset', label: 'Normal offset' }] },
    { key: 'distance', label: 'Normal distance', kind: 'mm', step: 1, when: v => v.mode === 'normal-offset' },
    { key: 'dx', label: 'Offset X', kind: 'mm', step: 1, when: v => v.mode === 'translate' },
    { key: 'dy', label: 'Offset Y', kind: 'mm', step: 1, when: v => v.mode === 'translate' },
    { key: 'dz', label: 'Offset Z', kind: 'mm', step: 1, when: v => v.mode === 'translate' },
    { key: 'px', label: 'Pivot X', kind: 'mm', step: 1, when: v => v.mode === 'rotate' },
    { key: 'py', label: 'Pivot Y', kind: 'mm', step: 1, when: v => v.mode === 'rotate' },
    { key: 'pz', label: 'Pivot Z', kind: 'mm', step: 1, when: v => v.mode === 'rotate' },
    { key: 'ax', label: 'Axis X', kind: 'number', step: 0.1, when: v => v.mode === 'rotate' },
    { key: 'ay', label: 'Axis Y', kind: 'number', step: 0.1, when: v => v.mode === 'rotate' },
    { key: 'az', label: 'Axis Z', kind: 'number', step: 0.1, when: v => v.mode === 'rotate' },
    { key: 'angle', label: 'Angle', kind: 'deg', step: 1, when: v => v.mode === 'rotate' },
  ],
  defaults: ctx => {
    const picked = selectedFaceNames(ctx);
    const first = picked ? picked.body.mesh.faces[ctx.selection.faces[0].face]?.centroid : undefined;
    return {
      mode: 'translate',
      distance: 2,
      dx: 0, dy: 0, dz: 5,
      px: first ? +first[0].toFixed(3) : 0,
      py: first ? +first[1].toFixed(3) : 0,
      pz: first ? +first[2].toFixed(3) : 0,
      ax: 0, ay: 1, az: 0,
      angle: 15,
    };
  },
  steps: ctx => {
    const picked = selectedFaceNames(ctx);
    return picked ? [{ label: 'Faces', text: picked.names.join(', '), done: true }] : [];
  },
  build: (ctx, v) => {
    const picked = selectedFaceNames(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', SELECT_REASON);
    if (v.mode === 'normal-offset') {
      const targets = ctx.selection.faces.map(pick => picked.body.mesh.faces[pick.face]);
      const parent = picked.body.ref;
      if (!parent || parent.side !== 'solid') throw refusal('BAD_REFERENCE', 'Select two planes owned by one solid.');
      const owners = ctx.bodies.filter(body => {
        const ref = refOf(body);
        return ref.node === parent.node && ref.side === parent.side;
      });
      if (targets.length !== 2 || picked.names.length !== 2 || targets.some(face => face.facet || face.exact?.kind !== 'plane' || face.nativePlaneName !== face.name || face.name.includes('+'))
        || owners.length !== 1) {
        throw refusal('BAD_REFERENCE', 'Select two individually named planar faces on one solid.');
      }
      const distance = Number(v.distance);
      if (!Number.isFinite(distance) || distance === 0) throw refusal('VALUE', 'Enter a finite nonzero normal distance.');
      return captureSignatures(withNode(ctx.doc, { kind: 'transform-face', parent, faces: picked.names, mode: 'normal-offset', distance }), ctx.bodies);
    }
    const mode = v.mode === 'rotate' ? 'rotate' : 'translate';
    if (mode === 'translate') {
      const offset: [number, number, number] = [Number(v.dx ?? 0), Number(v.dy ?? 0), Number(v.dz ?? 0)];
      if (offset.some(x => !Number.isFinite(x))) throw refusal('VALUE', 'Transform face offset must be three finite numbers.');
      return captureSignatures(withNode(ctx.doc, {
        kind: 'transform-face',
        parent: refOf(picked.body),
        faces: picked.names,
        mode: 'translate',
        offset,
      }), ctx.bodies);
    }
    const pivot: [number, number, number] = [Number(v.px ?? 0), Number(v.py ?? 0), Number(v.pz ?? 0)];
    const axis: [number, number, number] = [Number(v.ax ?? 0), Number(v.ay ?? 0), Number(v.az ?? 1)];
    const angle = Number(v.angle);
    if (pivot.some(x => !Number.isFinite(x)) || axis.some(x => !Number.isFinite(x)) || Math.hypot(...axis) <= 1e-12 || !Number.isFinite(angle)) {
      throw refusal('VALUE', 'Transform face rotate needs finite pivot, nonzero axis, and finite angle.');
    }
    return captureSignatures(withNode(ctx.doc, {
      kind: 'transform-face',
      parent: refOf(picked.body),
      faces: picked.names,
      mode: 'rotate',
      pivot,
      axis,
      angle,
    }), ctx.bodies);
  },
};
