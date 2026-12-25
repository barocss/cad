import { withNode } from '../doc/graph';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import type { Command, Ctx, Field } from './commands';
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

function detectedCylinder(ctx: Ctx, picked: { body: Ctx['bodies'][number]; names: string[] }) {
  const faces = ctx.selection.faces.map(p => picked.body.mesh.faces[p.face]).filter(Boolean);
  if (!faces.length) return null;
  let first: { c: [number, number, number]; a: [number, number, number]; r: number; out?: 1 | -1 } | null = null;
  for (const face of faces) {
    if (face.exact?.kind === 'cylinder') {
      if (!first) {
        first = {
          c: [...face.exact.c] as [number, number, number],
          a: [...face.exact.a] as [number, number, number],
          r: face.exact.r,
          out: face.exact.out,
        };
      }
      continue;
    }
    return null;
  }
  return first;
}

function isPartialCylinderSelection(ctx: Ctx, picked: { body: Ctx['bodies'][number]; names: string[] }): boolean {
  if (ctx.selection.faces.length >= picked.body.mesh.faces.length) return false;
  return ctx.selection.faces.some(p => picked.body.mesh.faces[p.face]?.exact?.kind === 'cylinder');
}

const OK = { ok: true as const };
const NO_SELECTION = { ok: false as const, reason: SELECT_REASON };
const TRANSFORM_FACE_MODE_OPTIONS = [
  { value: 'translate', label: 'Translate' },
  { value: 'rotate', label: 'Rotate' },
  { value: 'normal-offset', label: 'Normal offset' },
  { value: 'resize-cylinder', label: 'Resize cylinder' },
] as const;
const TRANSFORM_FACE_CYLINDER_MODE_OPTIONS = [
  { value: 'translate', label: 'Translate' },
  { value: 'resize-cylinder', label: 'Resize cylinder' },
] as const;
const TRANSFORM_FACE_SHARED_FIELDS: readonly Field[] = [
  { key: 'distance', label: 'Normal distance', kind: 'mm', step: 1, when: v => v.mode === 'normal-offset' },
  { key: 'radius', label: 'New radius', kind: 'mm', min: 0.1, step: 0.5, when: v => v.mode === 'resize-cylinder' },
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
];
const TRANSFORM_FACE_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Mode', kind: 'choice', options: TRANSFORM_FACE_MODE_OPTIONS },
  ...TRANSFORM_FACE_SHARED_FIELDS,
];
const TRANSFORM_FACE_CYLINDER_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Mode', kind: 'choice', options: TRANSFORM_FACE_CYLINDER_MODE_OPTIONS },
  ...TRANSFORM_FACE_SHARED_FIELDS,
];

export const transformFaceCommand: Command = {
  id: 'transform-face',
  label: 'Transform face',
  icon: 'cad-offset-face',
  group: 'modify',
  hint: 'Move or rotate selected faces, offset two adjacent planes, or directly resize a cylindrical hole or boss.',
  keywords: 'transform face move rotate tilt slant offset resize cylinder hole boss radius direct edit',
  available: ctx => selectedFaceNames(ctx) ? OK : NO_SELECTION,
  fields: ctx => {
    const picked = selectedFaceNames(ctx);
    return picked && isPartialCylinderSelection(ctx, picked) ? TRANSFORM_FACE_CYLINDER_FIELDS : TRANSFORM_FACE_FIELDS;
  },
  defaults: ctx => {
    const picked = selectedFaceNames(ctx);
    const first = picked ? picked.body.mesh.faces[ctx.selection.faces[0].face]?.centroid : undefined;
    const cyl = picked ? detectedCylinder(ctx, picked) : null;
    return {
      mode: cyl ? 'resize-cylinder' : 'translate',
      distance: 2,
      radius: cyl ? +cyl.r.toFixed(3) : 5,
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
  handles: (ctx, v) => {
    const picked = selectedFaceNames(ctx);
    if (!picked) return [];
    const faces = ctx.selection.faces.map(p => picked.body.mesh.faces[p.face]).filter(Boolean);
    if (!faces.length) return [];
    const c: [number, number, number] = [0, 0, 0];
    const nSum: [number, number, number] = [0, 0, 0];
    for (const f of faces) {
      c[0] += f.centroid[0]; c[1] += f.centroid[1]; c[2] += f.centroid[2];
      nSum[0] += f.normal[0]; nSum[1] += f.normal[1]; nSum[2] += f.normal[2];
    }
    c[0] /= faces.length; c[1] /= faces.length; c[2] /= faces.length;
    const nLen = Math.hypot(nSum[0], nSum[1], nSum[2]);
    const n: [number, number, number] = nLen > 1e-9
      ? [nSum[0] / nLen, nSum[1] / nLen, nSum[2] / nLen]
      : [...faces[0].normal] as [number, number, number];
    if (v.mode === 'normal-offset') {
      const d = Number(v.distance ?? 0);
      return [{ key: 'distance', at: [c[0] + n[0] * d, c[1] + n[1] * d, c[2] + n[2] * d], dir: n }];
    }
    if (v.mode === 'resize-cylinder') {
      const cyl = detectedCylinder(ctx, picked);
      const r = Number(v.radius ?? cyl?.r ?? 5);
      if (cyl) {
        const aLen = Math.hypot(cyl.a[0], cyl.a[1], cyl.a[2]) || 1;
        const a: [number, number, number] = [cyl.a[0] / aLen, cyl.a[1] / aLen, cyl.a[2] / aLen];
        const dc: [number, number, number] = [c[0] - cyl.c[0], c[1] - cyl.c[1], c[2] - cyl.c[2]];
        const axial = dc[0] * a[0] + dc[1] * a[1] + dc[2] * a[2];
        const axisPt: [number, number, number] = [
          cyl.c[0] + a[0] * axial,
          cyl.c[1] + a[1] * axial,
          cyl.c[2] + a[2] * axial,
        ];
        let rx = c[0] - axisPt[0], ry = c[1] - axisPt[1], rz = c[2] - axisPt[2];
        let rLen = Math.hypot(rx, ry, rz);
        if (rLen <= 1e-6) {
          const ref: [number, number, number] = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
          rx = a[1] * ref[2] - a[2] * ref[1];
          ry = a[2] * ref[0] - a[0] * ref[2];
          rz = a[0] * ref[1] - a[1] * ref[0];
          rLen = Math.hypot(rx, ry, rz) || 1;
        }
        const radial: [number, number, number] = [rx / rLen, ry / rLen, rz / rLen];
        return [{
          key: 'radius',
          at: [axisPt[0] + radial[0] * r, axisPt[1] + radial[1] * r, axisPt[2] + radial[2] * r],
          dir: radial,
          min: 0.1,
          step: 0.5,
        }];
      }
      return [{ key: 'radius', at: c, dir: n, min: 0.1, step: 0.5 }];
    }
    if (v.mode === 'rotate') {
      if (isPartialCylinderSelection(ctx, picked)) return [];
      const centre: [number, number, number] = [Number(v.px ?? c[0]), Number(v.py ?? c[1]), Number(v.pz ?? c[2])];
      const rawA: [number, number, number] = [Number(v.ax ?? 0), Number(v.ay ?? 1), Number(v.az ?? 0)];
      const aLen = Math.hypot(rawA[0], rawA[1], rawA[2]);
      if (aLen <= 1e-9) return [];
      const axis: [number, number, number] = [rawA[0] / aLen, rawA[1] / aLen, rawA[2] / aLen];
      const dotNA = n[0] * axis[0] + n[1] * axis[1] + n[2] * axis[2];
      let rx = n[0] - dotNA * axis[0], ry = n[1] - dotNA * axis[1], rz = n[2] - dotNA * axis[2];
      let rLen = Math.hypot(rx, ry, rz);
      if (rLen <= 1e-6) {
        const ref: [number, number, number] = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        rx = axis[1] * ref[2] - axis[2] * ref[1];
        ry = axis[2] * ref[0] - axis[0] * ref[2];
        rz = axis[0] * ref[1] - axis[1] * ref[0];
        rLen = Math.hypot(rx, ry, rz) || 1;
      }
      const { min, max } = picked.body.mesh.bounds;
      const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      const rad = Math.max(8, Math.min(24, span * 0.35));
      const from: [number, number, number] = [
        centre[0] + (rx / rLen) * rad,
        centre[1] + (ry / rLen) * rad,
        centre[2] + (rz / rLen) * rad,
      ];
      return [{ key: 'angle', at: from, dir: axis, min: -180, max: 180, step: 1, arc: { centre, axis, from } }];
    }
    const dx = Number(v.dx ?? 0), dy = Number(v.dy ?? 0), dz = Number(v.dz ?? 0);
    const at: [number, number, number] = [c[0] + dx, c[1] + dy, c[2] + dz];
    return [
      { key: 'dx', at, dir: [1, 0, 0] },
      { key: 'dy', at, dir: [0, 1, 0] },
      { key: 'dz', at, dir: [0, 0, 1] },
    ];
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
    if (v.mode === 'resize-cylinder') {
      const radius = Number(v.radius);
      if (!Number.isFinite(radius) || radius <= 0) throw refusal('VALUE', 'Transform face resize-cylinder needs a positive radius in mm.');
      return captureSignatures(withNode(ctx.doc, {
        kind: 'transform-face',
        parent: refOf(picked.body),
        faces: picked.names,
        mode: 'resize-cylinder',
        radius,
      }), ctx.bodies);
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
    if (mode === 'rotate' && isPartialCylinderSelection(ctx, picked)) {
      throw refusal('BAD_REFERENCE', 'Rotating an individual cylindrical face (such as a hole bore) is not supported; use Resize cylinder or Translate, or select all faces of the solid.');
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
