// Weldment plates (FRk1, D165): a gusset in the corner of two picked members of one frame, an end cap over (or a plug
// in) a picked member's square end. The kernel places each by the members as built and refuses what does not fit
// (GUSSET_FIT, CAP_END). Legs, clip and thickness are the user's: the palette's values are a first try, no data.
import { frameGeometry, withNode } from '../doc/graph';
import type { FrameBasePlateNode, FrameClampNode, FrameLugNode, FrameSpliceNode } from '../doc/nodeTypes';
import { dimNumber, type Dim, type ModelNode } from '../doc/types';
import { dot } from '../engine/vec3';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';
import { faceUVBasis, faceUVBounds, projectWorldToFaceUV, selectedPlanarFace } from './enclosureCommands';
import { refusal } from '../engine/refusal';
import type { Vec3 as V3 } from '../doc/refTypes';

const ok = { ok: true as const };
const no = (reason: string, code?: string) => (code ? { ok: false as const, reason, code } : { ok: false as const, reason });
type PickError = { readonly code: string; readonly reason: string };
const pickErr = (code: string, reason: string): PickError => ({ code, reason });
const isPickError = (x: unknown): x is PickError => typeof x === 'object' && x !== null && 'code' in x && 'reason' in x;
type FrameNode = Extract<ModelNode, { kind: 'frame' }>;

/** A picked body's frame and member: the frame node, its index, the member (its side `part<k>`, or the one member). */
function memberOf(ctx: Ctx, body: number): { node: FrameNode; index: number; member: number } | null {
  const ref = ctx.bodies[body]?.ref, node = ref ? ctx.doc.nodes[ref.node] : undefined;
  if (!ref || node?.kind !== 'frame') return null;
  return { node, index: ref.node, member: ref.side === 'solid' ? 0 : ref.side.startsWith('part') ? Number(ref.side.slice(4)) : -1 };
}
const picked = (ctx: Ctx) => [...new Set([...ctx.selection.bodies, ...ctx.selection.faces.map(f => f.body)])];
/** The frame's points as numbers and its segments (a frame following a skeleton or a sketch: its geometry now). */
function skeletonOf(ctx: Ctx, node: FrameNode): { points: V3[]; segments: [number, number][] } | null {
  const g = frameGeometry(ctx.doc.nodes, node, ctx.doc.parameters, ctx.doc.instances);
  if ('code' in g || node.bends?.length || g.segments.some(segment => !Array.isArray(segment))) return null;
  const n = (d: Dim) => dimNumber(d, ctx.doc.parameters);
  return { points: g.points.map(p => p.map(n) as V3), segments: g.segments as [number, number][] };
}
const same = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-6;
/**
 * Where two members of a frame meet: the skeleton point both end at, or where one ends on the other's length (a T; `pass`
 * the member running through). Null where they do not meet.
 */
function jointOf(ctx: Ctx, node: FrameNode, a: number, b: number): { point: number; pass?: number } | null {
  const sk = skeletonOf(ctx, node), sa = sk?.segments[a], sb = sk?.segments[b];
  if (!sk || !sa || !sb) return null;
  for (const i of sa) for (const j of sb) if (i === j || same(sk.points[i], sk.points[j])) return { point: i };
  for (const [end, other, k] of [[sa, sb, b], [sb, sa, a]] as const) for (const i of end) {
    const p = sk.points[i], s = sk.points[other[0]], e = sk.points[other[1]], u = [e[0] - s[0], e[1] - s[1], e[2] - s[2]], L = Math.hypot(...u);
    const t = ((p[0] - s[0]) * u[0] + (p[1] - s[1]) * u[1] + (p[2] - s[2]) * u[2]) / L;
    if (t > 1e-6 && t < L - 1e-6 && same(p, [s[0] + u[0] * t / L, s[1] + u[1] * t / L, s[2] + u[2] * t / L])) return { point: i, pass: k };
  }
  return null;
}
/** The two picked members of one frame and where they meet, or why not. */
function gussetPick(ctx: Ctx): { node: FrameNode; index: number; members: [number, number]; point: number; pass?: number } | PickError {
  const bodies = picked(ctx);
  if (bodies.length !== 2) return pickErr('GUSSET_PICK_COUNT', 'Pick the two members of a frame the gusset joins.');
  const [a, b] = bodies.map(i => memberOf(ctx, i));
  if (!a || !b || a.member < 0 || b.member < 0) return pickErr('GUSSET_PICK_MEMBER', 'Pick two members of a frame.');
  if (a.index !== b.index) return pickErr('GUSSET_PICK_SAME_FRAME', 'Pick two members of the same frame.');
  if (!skeletonOf(ctx, a.node)) return pickErr('GUSSET_PICK_STRAIGHT', 'Gussets on curved or bent frame paths are not supported. Pick straight frame members.');
  const j = jointOf(ctx, a.node, a.member, b.member);
  if (!j) return pickErr('GUSSET_PICK_JOINT', 'Those two members do not meet: pick two that share a corner, or one ending on the other.');
  return { node: a.node, index: a.index, members: [a.member, b.member], ...j };
}
const GUSSET_BASE_FIELDS: readonly Field[] = [
  { key: 'l1', label: 'Leg along the first member', kind: 'mm', min: 0.1 }, { key: 'l2', label: 'Leg along the second member', kind: 'mm', min: 0.1 },
  { key: 't', label: 'Thickness', kind: 'mm', min: 0.1 }, { key: 'clip', label: 'Corner clip (0: none)', kind: 'mm', min: 0 }, { key: 'offset', label: 'Off the members\' plane', kind: 'mm' },
];
const GUSSET_TEE_FIELDS: readonly Field[] = [
  ...GUSSET_BASE_FIELDS,
  { key: 'along', label: 'Along the member running through', kind: 'choice', options: [{ value: '1', label: 'Its own direction' }, { value: '-1', label: 'The other way' }] },
];
const GUSSET_DEFAULTS: Values = { l1: 100, l2: 100, t: 5, clip: 10, offset: 0, along: '1' };
const END_CAP_FIELDS: readonly Field[] = [
  { key: 'end', label: 'End', kind: 'choice', options: [{ value: 'end', label: 'Its end' }, { value: 'start', label: 'Its start' }] },
  { key: 'fit', label: 'Fit', kind: 'choice', options: [{ value: 'over', label: 'Over the end' }, { value: 'inset', label: 'In the bore (a plug)' }] },
  { key: 't', label: 'Thickness', kind: 'mm', min: 0.1 },
];
const END_CAP_DEFAULTS: Values = { end: 'end', fit: 'over', t: 4 };

const gussetCommand: Command = {
  id: 'gusset', label: 'Gusset', icon: 'cad-gusset', group: 'modify', keywords: 'gusset',
  hint: 'A triangular plate in the corner of the two picked frame members, on their flat inner faces from where those meet: its legs along each, the corner clipped for the weld, its thickness; centred on the members or moved off. Its seams go to the weld list',
  available: ctx => { const p = gussetPick(ctx); return isPickError(p) ? no(p.reason, p.code) : ok; },
  fields: ctx => {
    const p = gussetPick(ctx), tee = !isPickError(p) && p.pass !== undefined;
    return tee ? GUSSET_TEE_FIELDS : GUSSET_BASE_FIELDS;
  },
  defaults: () => GUSSET_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = gussetPick(ctx);
    if (isPickError(p)) return [];
    const sk = skeletonOf(ctx, p.node);
    if (!sk) return [];
    const origin = sk.points[p.point];
    const l1 = Number(v.l1), l2 = Number(v.l2), t = Number(v.t);
    if (!origin || ![l1, l2, t].every(Number.isFinite)) return [];
    const memberDir = (memberIdx: number): V3 | null => {
      const seg = sk.segments[memberIdx];
      if (!seg) return null;
      const a = sk.points[seg[0]], b = sk.points[seg[1]];
      if (!a || !b) return null;
      let vx = b[0] - a[0], vy = b[1] - a[1], vz = b[2] - a[2];
      const len = Math.hypot(vx, vy, vz);
      if (len < 1e-6) return null;
      if (p.pass === memberIdx) {
        const sign = Number(v.along) < 0 ? -1 : 1;
        vx *= sign; vy *= sign; vz *= sign;
      } else if (same(b, origin)) {
        vx = -vx; vy = -vy; vz = -vz;
      }
      return [vx / len, vy / len, vz / len];
    };
    const d1 = memberDir(p.members[0]), d2 = memberDir(p.members[1]);
    if (!d1 || !d2) return [];
    const out: HandleSpec[] = [
      { key: 'l1', at: [origin[0] + d1[0] * l1, origin[1] + d1[1] * l1, origin[2] + d1[2] * l1], dir: d1, min: 0.1, step: 5 },
      { key: 'l2', at: [origin[0] + d2[0] * l2, origin[1] + d2[1] * l2, origin[2] + d2[2] * l2], dir: d2, min: 0.1, step: 5 },
    ];
    const nx = d1[1] * d2[2] - d1[2] * d2[1];
    const ny = d1[2] * d2[0] - d1[0] * d2[2];
    const nz = d1[0] * d2[1] - d1[1] * d2[0];
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-6) {
      const n: V3 = [nx / nLen, ny / nLen, nz / nLen];
      const off = Number(v.offset) || 0;
      const center: V3 = [
        origin[0] + d1[0] * (l1 * 0.35) + d2[0] * (l2 * 0.35) + n[0] * (off + t / 2),
        origin[1] + d1[1] * (l1 * 0.35) + d2[1] * (l2 * 0.35) + n[1] * (off + t / 2),
        origin[2] + d1[2] * (l1 * 0.35) + d2[2] * (l2 * 0.35) + n[2] * (off + t / 2),
      ];
      out.push({ key: 't', at: center, dir: n, scale: 2, min: 0.1, step: 0.5 });
    }
    return out;
  },
  build: (ctx, v) => {
    const p = gussetPick(ctx);
    if (isPickError(p)) throw refusal('GUSSET_PICK', p.reason);
    const clip = Number(v.clip) || 0, offset = Number(v.offset) || 0;
    return withNode(ctx.doc, { kind: 'gusset', frame: p.index, point: p.point, members: p.members, ...(p.pass !== undefined ? { along: Number(v.along) < 0 ? -1 : 1 } : {}), legs: [Number(v.l1), Number(v.l2)], thickness: Number(v.t), ...(clip ? { clip } : {}), ...(offset ? { offset } : {}) });
  },
};
/** The one picked member, or why not. */
function capPick(ctx: Ctx): { index: number; member: number } | PickError {
  const bodies = picked(ctx), m = bodies.length === 1 ? memberOf(ctx, bodies[0]) : null;
  return m && m.member >= 0 ? { index: m.index, member: m.member } : pickErr('CAP_PICK_MEMBER', 'Pick one frame member for the cap.');
}
const endCapCommand: Command = {
  id: 'end-cap', label: 'End cap', icon: 'cad-end-cap', group: 'modify', keywords: 'cap plug',
  hint: 'A plate over the picked frame member\'s square end (its outline) or a plug in its bore, of the thickness given. Its seam goes to the weld list; a mitred, butted or coped end takes none',
  available: ctx => { const p = capPick(ctx); return isPickError(p) ? no(p.reason, p.code) : ok; },
  fields: () => END_CAP_FIELDS,
  defaults: () => END_CAP_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = capPick(ctx);
    if (isPickError(p)) return [];
    const t = Number(v.t ?? 4);
    if (!Number.isFinite(t)) return [];
    const bodyIdx = picked(ctx)[0];
    const body = ctx.bodies[bodyIdx];
    const node = ctx.doc.nodes[p.index];
    if (!body || node?.kind !== 'frame') return [];
    const sk = skeletonOf(ctx, node);
    const seg = sk?.segments[p.member];
    if (!sk || !seg) return [];
    const p0 = sk.points[seg[0]], p1 = sk.points[seg[1]];
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return [];
    const isStart = v.end === 'start';
    const base = isStart ? p0 : p1;
    const sign = (isStart ? -1 : 1) * (v.fit === 'inset' ? -1 : 1);
    const dir: [number, number, number] = [(dx / len) * sign, (dy / len) * sign, (dz / len) * sign];
    return [{
      key: 't',
      at: [base[0] + dir[0] * t, base[1] + dir[1] * t, base[2] + dir[2] * t],
      dir,
      min: 0.1,
      step: 0.5,
    }];
  },
  build: (ctx, v) => {
    const p = capPick(ctx);
    if (isPickError(p)) throw refusal('CAP_PICK', p.reason);
    return withNode(ctx.doc, { kind: 'end-cap', frame: p.index, member: p.member, end: v.end === 'start' ? 'start' : 'end', fit: v.fit === 'inset' ? 'inset' : 'over', thickness: Number(v.t) });
  },
};
/** The one picked member or gusset for a fillet weld bead, or why not. */
function beadPick(ctx: Ctx): { frame: number; member: number; end: 'start' | 'end' } | { frame: number; gusset: number } | PickError {
  const bodies = picked(ctx);
  if (bodies.length !== 1) return pickErr('BEAD_PICK_TARGET', 'Pick one frame member or gusset to weld.');
  const body = ctx.bodies[bodies[0]], ref = body?.ref, node = ref ? ctx.doc.nodes[ref.node] : undefined;
  if (node?.kind === 'gusset') return { frame: node.frame, gusset: ref!.node };
  if (node?.kind === 'end-cap') return pickErr('BEAD_PICK_END_CAP', 'End caps sit flush and take a corner weld; pick a frame member or gusset.');
  const m = memberOf(ctx, bodies[0]);
  if (!m || m.member < 0) return pickErr('BEAD_PICK_TARGET', 'Pick one frame member or gusset to weld.');
  const pickedStart = ctx.selection.faces.some(f => f.body === bodies[0] && /(?:^|\.)start(?:\.|$)/.test(body?.mesh.faces[f.face]?.name ?? ''));
  return { frame: m.index, member: m.member, end: pickedStart ? 'start' : 'end' };
}
const weldBeadCommand: Command = {
  id: 'weld-bead', label: 'Weld bead', icon: 'cad-weld-bead', group: 'modify', keywords: 'weld bead fillet seam frame gusset',
  hint: 'Add a fillet weld bead on a frame member end (square joint) or along a gusset\'s seams',
  available: ctx => { const p = beadPick(ctx); return isPickError(p) ? no(p.reason, p.code) : ok; },
  fields: ctx => {
    const p = beadPick(ctx);
    const leg: Field = { key: 'leg', label: 'Leg size', kind: 'mm', min: 0.1 };
    if (!isPickError(p) && 'gusset' in p) return [leg];
    return [
      { key: 'end', label: 'End', kind: 'choice', options: [{ value: 'end', label: 'Its end' }, { value: 'start', label: 'Its start' }] },
      leg,
      { key: 'inner', label: 'Inner bore fillet', kind: 'choice', options: [{ value: 'no', label: 'Outer only' }, { value: 'yes', label: 'Include inner bore' }] },
    ];
  },
  defaults: (ctx): Record<string, string | number> => {
    const p = beadPick(ctx);
    return !isPickError(p) && 'gusset' in p ? { leg: 3 } : { end: isPickError(p) ? 'end' : p.end, leg: 3, inner: 'no' };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = beadPick(ctx);
    if (isPickError(p)) return [];
    const leg = Number(v.leg ?? 3);
    if (!Number.isFinite(leg)) return [];
    const bodyIdx = picked(ctx)[0];
    const body = ctx.bodies[bodyIdx];
    if (!body) return [];
    if ('gusset' in p) {
      const b = body.mesh.bounds;
      const c: [number, number, number] = [
        (b.min[0] + b.max[0]) / 2,
        (b.min[1] + b.max[1]) / 2,
        (b.min[2] + b.max[2]) / 2,
      ];
      return [{ key: 'leg', at: [c[0], c[1], c[2] + leg], dir: [0, 0, 1], min: 0.1, step: 0.5 }];
    }
    const node = ctx.doc.nodes[p.frame];
    if (node?.kind !== 'frame') return [];
    const sk = skeletonOf(ctx, node);
    const seg = sk?.segments[p.member];
    if (!sk || !seg) return [];
    const p0 = sk.points[seg[0]], p1 = sk.points[seg[1]];
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return [];
    const isStart = v.end === 'start';
    const base = isStart ? p0 : p1;
    const sign = isStart ? 1 : -1;
    const dir: [number, number, number] = [(dx / len) * sign, (dy / len) * sign, (dz / len) * sign];
    return [{
      key: 'leg',
      at: [base[0] + dir[0] * leg, base[1] + dir[1] * leg, base[2] + dir[2] * leg],
      dir,
      min: 0.1,
      step: 0.5,
    }];
  },
  build: (ctx, v) => {
    const p = beadPick(ctx);
    if (isPickError(p)) throw refusal('BAD_REFERENCE', p.reason);
    const leg = Number(v.leg);
    if (!Number.isFinite(leg) || leg <= 0) throw refusal('VALUE', 'Weld bead leg size must be a positive number.');
    if ('gusset' in p) return withNode(ctx.doc, { kind: 'weld-bead', frame: p.frame, on: { gusset: p.gusset }, leg });
    return withNode(ctx.doc, { kind: 'weld-bead', frame: p.frame, on: { member: p.member, end: v.end === 'start' ? 'start' : 'end' }, leg, ...(v.inner === 'yes' ? { inner: true } : {}) });
  },
};
const FRAME_BASE_PLATE_NO_FACE = no('Select one planar member end or column face to place the base plate on.');
const FRAME_BASE_PLATE_BOLT_OPTIONS = [
  { value: '4-bolt', label: '4-bolt corner' },
  { value: '2-bolt', label: '2-bolt flange' },
  { value: 'none', label: 'Blank (no holes)' },
] as const;
const FRAME_BASE_PLATE_JOIN_OPTIONS = [
  { value: 'separate', label: 'Separate weldment plate' },
  { value: 'join', label: 'Union with member' },
] as const;
const FRAME_BASE_PLATE_FIELDS: readonly Field[] = [
  { key: 'width', label: 'Plate width', kind: 'mm', min: 4 },
  { key: 'length', label: 'Plate length', kind: 'mm', min: 4 },
  { key: 'thickness', label: 'Thickness', kind: 'mm', min: 0.5 },
  { key: 'cornerRadius', label: 'Corner radius', kind: 'mm', min: 0 },
  { key: 'boltPattern', label: 'Bolt pattern', kind: 'choice', options: FRAME_BASE_PLATE_BOLT_OPTIONS },
  { key: 'boltHoleDiameter', label: 'Bolt hole Ø', kind: 'mm', min: 1, when: v => v.boltPattern !== 'none' },
  { key: 'boltMargin', label: 'Edge margin', kind: 'mm', min: 1, when: v => v.boltPattern !== 'none' },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'result', label: 'Result', kind: 'choice', options: FRAME_BASE_PLATE_JOIN_OPTIONS },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

const rHalf = (v: number) => Math.round(v * 2) / 2;

export const frameBasePlateCommand: Command = {
  id: 'frame-base-plate',
  label: 'Base Plate',
  icon: 'cad-frame-base-plate',
  group: 'create',
  keywords: 'frame base plate foot mounting flange weldment bolt anchor column post structural',
  hint: 'Add a bolted structural mounting base plate flush against a frame member or column end face',
  available: ctx => selectedPlanarFace(ctx) ? ok : FRAME_BASE_PLATE_NO_FACE,
  defaults: (ctx): Values => {
    const pickedFace = selectedPlanarFace(ctx);
    const bounds = pickedFace ? faceUVBounds(pickedFace) : null;
    const centroidUV = pickedFace ? projectWorldToFaceUV(pickedFace.face.centroid, pickedFace.face.normal) : [0, 0];
    const defW = bounds ? Math.max(60, Math.min(200, rHalf(bounds.spanU + 40))) : 90;
    const defL = bounds ? Math.max(60, Math.min(200, rHalf(bounds.spanV + 40))) : 90;
    return {
      width: defW,
      length: defL,
      thickness: 8,
      cornerRadius: 6,
      boltPattern: '4-bolt',
      boltHoleDiameter: 10,
      boltMargin: 12,
      angle: 0,
      result: 'separate',
      x: rHalf(centroidUV[0]),
      y: rHalf(centroidUV[1]),
    };
  },
  fields: () => FRAME_BASE_PLATE_FIELDS,
  steps: ctx => {
    const pickedFace = selectedPlanarFace(ctx);
    return pickedFace ? [{ label: 'Face', text: pickedFace.faceName, done: true }] : [];
  },
  handles: (ctx, v): HandleSpec[] => {
    const pickedFace = selectedPlanarFace(ctx);
    if (!pickedFace) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(pickedFace.face.normal);
    const u = Number(v.x), w = Number(v.y), t = Number(v.thickness), pw = Number(v.width), pl = Number(v.length);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, t, pw, pl, ang].every(Number.isFinite)) return [];
    const planeDist = dot(pickedFace.face.centroid, nAxis);
    const base: V3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: V3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: V3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    const midZ = t * 0.5;
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'thickness',
        at: [base[0] + nAxis[0] * t, base[1] + nAxis[1] * t, base[2] + nAxis[2] * t],
        dir: nAxis,
        min: 0.5,
      },
      {
        key: 'width',
        at: [
          base[0] + rotU[0] * (pw / 2) + nAxis[0] * midZ,
          base[1] + rotU[1] * (pw / 2) + nAxis[1] * midZ,
          base[2] + rotU[2] * (pw / 2) + nAxis[2] * midZ,
        ],
        dir: rotU,
        min: 4,
        scale: 2,
      },
      {
        key: 'length',
        at: [
          base[0] + rotV[0] * (pl / 2) + nAxis[0] * midZ,
          base[1] + rotV[1] * (pl / 2) + nAxis[1] * midZ,
          base[2] + rotV[2] * (pl / 2) + nAxis[2] * midZ,
        ],
        dir: rotV,
        min: 4,
        scale: 2,
      },
    ];
  },
  build: (ctx, v) => {
    const pickedFace = selectedPlanarFace(ctx);
    if (!pickedFace) throw refusal('BAD_REFERENCE', 'Select one planar member end or column face to place the base plate on.');
    const width = Number(v.width);
    const length = Number(v.length);
    const thickness = Number(v.thickness);
    const cornerRadius = Number(v.cornerRadius ?? 0);
    const boltPattern = v.boltPattern === '2-bolt' || v.boltPattern === 'none' ? v.boltPattern : '4-bolt';
    const boltHoleDiameter = Number(v.boltHoleDiameter ?? 10);
    const boltMargin = Number(v.boltMargin ?? 12);
    const angle = Number(v.angle ?? 0);
    const join = v.result === 'join';
    const x = Number(v.x), y = Number(v.y);
    const node: FrameBasePlateNode = {
      kind: 'frame-base-plate',
      parent: refOf(pickedFace.body),
      face: pickedFace.faceName,
      center: [x, y],
      width,
      length,
      thickness,
      ...(cornerRadius > 0 ? { cornerRadius } : {}),
      boltPattern,
      ...(boltPattern !== 'none' ? { boltHoleDiameter, boltMargin } : {}),
      ...(angle !== 0 ? { angle } : {}),
      ...(join ? { join: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

const FRAME_LUG_NO_FACE = no('Select one planar member or frame face to place the mounting lug on.');
const FRAME_LUG_STYLE_OPTIONS = [
  { value: 'single', label: 'Single lifting lug' },
  { value: 'clevis', label: 'Twin clevis bracket' },
] as const;
const FRAME_LUG_JOIN_OPTIONS = [
  { value: 'separate', label: 'Separate weldment lug' },
  { value: 'join', label: 'Union with member' },
] as const;
const FRAME_LUG_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: FRAME_LUG_STYLE_OPTIONS },
  { key: 'width', label: 'Lug width', kind: 'mm', min: 6 },
  { key: 'height', label: 'Pin reach', kind: 'mm', min: 4 },
  { key: 'thickness', label: 'Ear thickness', kind: 'mm', min: 1 },
  { key: 'holeDiameter', label: 'Pin hole Ø', kind: 'mm', min: 1 },
  { key: 'clevisGap', label: 'Clevis gap', kind: 'mm', min: 2, when: v => v.style === 'clevis' },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'result', label: 'Result', kind: 'choice', options: FRAME_LUG_JOIN_OPTIONS },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

export const frameLugCommand: Command = {
  id: 'frame-lug',
  label: 'Mounting Lug',
  icon: 'cad-frame-lug',
  group: 'create',
  keywords: 'frame mounting lug lifting ear clevis bracket tab pin shackle weldment structural',
  hint: 'Add a welded single lifting lug or twin-ear clevis mounting bracket with coaxial pin bore on a planar face',
  available: ctx => selectedPlanarFace(ctx) ? ok : FRAME_LUG_NO_FACE,
  defaults: (ctx): Values => {
    const pickedFace = selectedPlanarFace(ctx);
    const centroidUV = pickedFace ? projectWorldToFaceUV(ctx.pick ?? pickedFace.face.centroid, pickedFace.face.normal) : [0, 0];
    return {
      style: 'single',
      width: 24,
      height: 20,
      thickness: 6,
      holeDiameter: 10,
      clevisGap: 14,
      angle: 0,
      result: 'separate',
      x: rHalf(centroidUV[0]),
      y: rHalf(centroidUV[1]),
    };
  },
  fields: () => FRAME_LUG_FIELDS,
  steps: ctx => {
    const pickedFace = selectedPlanarFace(ctx);
    return pickedFace ? [{ label: 'Face', text: pickedFace.faceName, done: true }] : [];
  },
  handles: (ctx, v): HandleSpec[] => {
    const pickedFace = selectedPlanarFace(ctx);
    if (!pickedFace) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(pickedFace.face.normal);
    const u = Number(v.x), w = Number(v.y), wid = Number(v.width), hgt = Number(v.height), dia = Number(v.holeDiameter);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, wid, hgt, dia, ang].every(Number.isFinite)) return [];
    const planeDist = dot(pickedFace.face.centroid, nAxis);
    const base: V3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: V3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const pinCenter: V3 = [
      base[0] + nAxis[0] * hgt,
      base[1] + nAxis[1] * hgt,
      base[2] + nAxis[2] * hgt,
    ];
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      { key: 'height', at: pinCenter, dir: nAxis, min: 4 },
      {
        key: 'width',
        at: [
          base[0] + rotU[0] * (wid / 2) + nAxis[0] * (hgt * 0.5),
          base[1] + rotU[1] * (wid / 2) + nAxis[1] * (hgt * 0.5),
          base[2] + rotU[2] * (wid / 2) + nAxis[2] * (hgt * 0.5),
        ],
        dir: rotU,
        min: 6,
        scale: 2,
      },
      {
        key: 'holeDiameter',
        at: [
          pinCenter[0] - rotU[0] * (dia / 2),
          pinCenter[1] - rotU[1] * (dia / 2),
          pinCenter[2] - rotU[2] * (dia / 2),
        ],
        dir: [-rotU[0], -rotU[1], -rotU[2]],
        min: 1,
        scale: 2,
      },
    ];
  },
  build: (ctx, v) => {
    const pickedFace = selectedPlanarFace(ctx);
    if (!pickedFace) throw refusal('BAD_REFERENCE', 'Select one planar member or frame face to place the mounting lug on.');
    const style = v.style === 'clevis' ? 'clevis' : 'single';
    const width = Number(v.width);
    const height = Number(v.height);
    const thickness = Number(v.thickness);
    const holeDiameter = Number(v.holeDiameter);
    const clevisGap = Number(v.clevisGap ?? 14);
    const angle = Number(v.angle ?? 0);
    const join = v.result === 'join';
    const x = Number(v.x), y = Number(v.y);
    const node: FrameLugNode = {
      kind: 'frame-lug',
      parent: refOf(pickedFace.body),
      face: pickedFace.faceName,
      center: [x, y],
      style,
      width,
      height,
      thickness,
      holeDiameter,
      ...(style === 'clevis' ? { clevisGap } : {}),
      ...(angle !== 0 ? { angle } : {}),
      ...(join ? { join: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

const FRAME_CLAMP_NO_FACE = no('Select one planar face on a member, tube wall, or mounting plate.');
const FRAME_CLAMP_STYLE_OPTIONS = [
  { value: 'u-strap', label: 'Two-bolt U-strap' },
  { value: 'p-clip', label: 'Single-ear P-clip' },
] as const;
const FRAME_CLAMP_JOIN_OPTIONS = [
  { value: 'separate', label: 'Separate clamp' },
  { value: 'join', label: 'Join to body' },
] as const;
const FRAME_CLAMP_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: FRAME_CLAMP_STYLE_OPTIONS },
  { key: 'tubeDiameter', label: 'Tube OD', kind: 'mm', min: 6 },
  { key: 'bandWidth', label: 'Band width', kind: 'mm', min: 4 },
  { key: 'thickness', label: 'Strap thickness', kind: 'mm', min: 1, step: 0.5 },
  { key: 'earLength', label: 'Ear length', kind: 'mm', min: 4 },
  { key: 'boltHoleDiameter', label: 'Bolt hole Ø (0: none)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'standoff', label: 'Standoff height', kind: 'mm', min: 0 },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'result', label: 'Result', kind: 'choice', options: FRAME_CLAMP_JOIN_OPTIONS },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

export const frameClampCommand: Command = {
  id: 'frame-clamp',
  label: 'Tube Clamp',
  icon: 'cad-frame-clamp',
  group: 'create',
  keywords: 'frame tube clamp pipe saddle u-strap p-clip conduit bracket bolt collar weldment structural',
  hint: 'Add a bolted U-strap or single-ear P-clip tube saddle clamp on a planar face',
  available: ctx => selectedPlanarFace(ctx) ? ok : FRAME_CLAMP_NO_FACE,
  defaults: (ctx): Values => {
    const pickedFace = selectedPlanarFace(ctx);
    const centroidUV = pickedFace ? projectWorldToFaceUV(ctx.pick ?? pickedFace.face.centroid, pickedFace.face.normal) : [0, 0];
    return {
      style: 'u-strap',
      tubeDiameter: 20,
      bandWidth: 16,
      thickness: 3,
      earLength: 14,
      boltHoleDiameter: 5.5,
      standoff: 0,
      angle: 0,
      result: 'separate',
      x: rHalf(centroidUV[0]),
      y: rHalf(centroidUV[1]),
    };
  },
  fields: () => FRAME_CLAMP_FIELDS,
  steps: ctx => {
    const pickedFace = selectedPlanarFace(ctx);
    return pickedFace ? [{ label: 'Face', text: pickedFace.faceName, done: true }] : [];
  },
  handles: (ctx, v): HandleSpec[] => {
    const pickedFace = selectedPlanarFace(ctx);
    if (!pickedFace) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(pickedFace.face.normal);
    const u = Number(v.x), w = Number(v.y);
    const tubeD = Number(v.tubeDiameter), bw = Number(v.bandWidth), thk = Number(v.thickness);
    const ear = Number(v.earLength), stand = Number(v.standoff ?? 0);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, tubeD, bw, thk, ear, stand, ang].every(Number.isFinite)) return [];
    const planeDist = dot(pickedFace.face.centroid, nAxis);
    const base: V3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: V3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: V3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    const rOut = tubeD / 2 + thk;
    const crownZ = tubeD + stand + thk;
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'tubeDiameter',
        at: [base[0] + nAxis[0] * crownZ, base[1] + nAxis[1] * crownZ, base[2] + nAxis[2] * crownZ],
        dir: nAxis,
        min: 6,
      },
      {
        key: 'bandWidth',
        at: [
          base[0] + rotV[0] * (bw / 2) + nAxis[0] * (crownZ * 0.65),
          base[1] + rotV[1] * (bw / 2) + nAxis[1] * (crownZ * 0.65),
          base[2] + rotV[2] * (bw / 2) + nAxis[2] * (crownZ * 0.65),
        ],
        dir: rotV,
        min: 4,
        scale: 2,
      },
      {
        key: 'earLength',
        at: [
          base[0] + rotU[0] * (rOut + ear) + nAxis[0] * (thk / 2),
          base[1] + rotU[1] * (rOut + ear) + nAxis[1] * (thk / 2),
          base[2] + rotU[2] * (rOut + ear) + nAxis[2] * (thk / 2),
        ],
        dir: rotU,
        min: 4,
      },
    ];
  },
  build: (ctx, v) => {
    const pickedFace = selectedPlanarFace(ctx);
    if (!pickedFace) throw refusal('BAD_REFERENCE', 'Select one planar member or frame face to place the tube clamp on.');
    const style = v.style === 'p-clip' ? 'p-clip' : 'u-strap';
    const tubeDiameter = Number(v.tubeDiameter);
    const bandWidth = Number(v.bandWidth);
    const thickness = Number(v.thickness);
    const earLength = Number(v.earLength);
    const boltHoleDiameter = Number(v.boltHoleDiameter ?? 5.5);
    const standoff = Number(v.standoff ?? 0);
    const angle = Number(v.angle ?? 0);
    const join = v.result === 'join';
    const x = Number(v.x), y = Number(v.y);
    const node: FrameClampNode = {
      kind: 'frame-clamp',
      parent: refOf(pickedFace.body),
      face: pickedFace.faceName,
      center: [x, y],
      style,
      tubeDiameter,
      bandWidth,
      thickness,
      earLength,
      ...(boltHoleDiameter > 0 ? { boltHoleDiameter } : { boltHoleDiameter: 0 }),
      ...(standoff > 0 ? { standoff } : {}),
      ...(angle !== 0 ? { angle } : {}),
      ...(join ? { join: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

const FRAME_SPLICE_NO_FACE = no('Select one planar member or frame face to place the bolted splice plate on.');
const FRAME_SPLICE_ROWS_OPTIONS = [
  { value: '2', label: '2 rows (double)' },
  { value: '1', label: '1 row (single)' },
] as const;
const FRAME_SPLICE_JOIN_OPTIONS = [
  { value: 'separate', label: 'Separate bolted plate' },
  { value: 'join', label: 'Union with member' },
] as const;
const FRAME_SPLICE_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Plate length', kind: 'mm', min: 16 },
  { key: 'width', label: 'Plate width', kind: 'mm', min: 8 },
  { key: 'thickness', label: 'Thickness', kind: 'mm', min: 1 },
  { key: 'chamfer', label: 'Corner chamfer', kind: 'mm', min: 0 },
  { key: 'boltDiameter', label: 'Bolt hole Ø', kind: 'mm', min: 1 },
  { key: 'boltsPerSide', label: 'Bolts / side', kind: 'count', min: 1, max: 4 },
  { key: 'boltRows', label: 'Bolt rows', kind: 'choice', options: FRAME_SPLICE_ROWS_OPTIONS },
  { key: 'seamSpan', label: 'Seam span', kind: 'mm', min: 4 },
  { key: 'boltPitch', label: 'Bolt pitch', kind: 'mm', min: 4, when: v => Number(v.boltsPerSide ?? 2) > 1 },
  { key: 'rowGauge', label: 'Row gauge', kind: 'mm', min: 4, when: v => String(v.boltRows ?? '2') === '2' },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'result', label: 'Result', kind: 'choice', options: FRAME_SPLICE_JOIN_OPTIONS },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

export const frameSpliceCommand: Command = {
  id: 'frame-splice',
  label: 'Splice Plate',
  icon: 'cad-frame-splice',
  group: 'create',
  keywords: 'frame splice plate fish plate bolted joint connector beam column weldment structural',
  hint: 'Add a bolted structural splice / fish plate with symmetric two-sided bolt hole arrays flush on a frame member face',
  available: ctx => selectedPlanarFace(ctx) ? ok : FRAME_SPLICE_NO_FACE,
  defaults: (ctx): Values => {
    const pickedFace = selectedPlanarFace(ctx);
    const bounds = pickedFace ? faceUVBounds(pickedFace) : null;
    const centroidUV = pickedFace ? projectWorldToFaceUV(ctx.pick ?? pickedFace.face.centroid, pickedFace.face.normal) : [0, 0];
    const spanU = bounds ? bounds.spanU : 140;
    const spanV = bounds ? bounds.spanV : 50;
    const landscape = spanU >= spanV;
    const longSpan = Math.max(spanU, spanV);
    const shortSpan = Math.min(spanU, spanV);
    const defW = Math.max(24, Math.min(80, rHalf(shortSpan > 0 ? Math.min(shortSpan, 44) : 44)));
    const defL = Math.max(60, Math.min(180, rHalf(longSpan > 0 ? Math.min(longSpan * 0.85, 120) : 120)));
    const rows = defW >= 34 ? '2' : '1';
    const defGauge = Math.max(14, rHalf(defW * 0.55));
    const defSeam = Math.max(20, rHalf(Math.min(32, defL * 0.28)));
    const defPitch = Math.max(16, rHalf(Math.min(24, (defL - defSeam - 20) / 2)));
    const defPerSide = defL >= 88 ? 2 : 1;
    return {
      length: defL,
      width: defW,
      thickness: 6,
      chamfer: 4,
      boltDiameter: 8.4,
      boltsPerSide: defPerSide,
      boltRows: rows,
      seamSpan: defSeam,
      boltPitch: defPitch,
      rowGauge: defGauge,
      angle: landscape ? 0 : 90,
      result: 'separate',
      x: rHalf(centroidUV[0]),
      y: rHalf(centroidUV[1]),
    };
  },
  fields: () => FRAME_SPLICE_FIELDS,
  steps: ctx => {
    const pickedFace = selectedPlanarFace(ctx);
    return pickedFace ? [{ label: 'Face', text: pickedFace.faceName, done: true }] : [];
  },
  handles: (ctx, v): HandleSpec[] => {
    const pickedFace = selectedPlanarFace(ctx);
    if (!pickedFace) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(pickedFace.face.normal);
    const u = Number(v.x), w = Number(v.y), len = Number(v.length), wid = Number(v.width), thk = Number(v.thickness);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, len, wid, thk, ang].every(Number.isFinite)) return [];
    const planeDist = dot(pickedFace.face.centroid, nAxis);
    const base: V3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: V3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: V3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      { key: 'thickness', at: [base[0] + nAxis[0] * thk, base[1] + nAxis[1] * thk, base[2] + nAxis[2] * thk], dir: nAxis, min: 1 },
      {
        key: 'length',
        at: [
          base[0] + rotU[0] * (len / 2) + nAxis[0] * thk,
          base[1] + rotU[1] * (len / 2) + nAxis[1] * thk,
          base[2] + rotU[2] * (len / 2) + nAxis[2] * thk,
        ],
        dir: rotU,
        min: 16,
        scale: 2,
      },
      {
        key: 'width',
        at: [
          base[0] + rotV[0] * (wid / 2) + nAxis[0] * thk,
          base[1] + rotV[1] * (wid / 2) + nAxis[1] * thk,
          base[2] + rotV[2] * (wid / 2) + nAxis[2] * thk,
        ],
        dir: rotV,
        min: 8,
        scale: 2,
      },
    ];
  },
  build: (ctx, v) => {
    const pickedFace = selectedPlanarFace(ctx);
    if (!pickedFace) throw refusal('BAD_REFERENCE', 'Select one planar frame member face to place the bolted splice plate on.');
    const length = Number(v.length);
    const width = Number(v.width);
    const thickness = Number(v.thickness);
    const chamfer = Number(v.chamfer ?? 4);
    const boltDiameter = Number(v.boltDiameter);
    const boltsPerSide = Math.max(1, Math.min(4, Math.round(Number(v.boltsPerSide ?? 2))));
    const boltRows: 1 | 2 = String(v.boltRows) === '1' ? 1 : 2;
    const seamSpan = Number(v.seamSpan ?? 32);
    const boltPitch = Number(v.boltPitch ?? 24);
    const rowGauge = Number(v.rowGauge ?? 24);
    const angle = Number(v.angle ?? 0);
    const join = v.result === 'join';
    const x = Number(v.x), y = Number(v.y);
    const node: FrameSpliceNode = {
      kind: 'frame-splice',
      parent: refOf(pickedFace.body),
      face: pickedFace.faceName,
      center: [x, y],
      length,
      width,
      thickness,
      ...(chamfer !== 4 ? { chamfer } : {}),
      boltDiameter,
      ...(boltsPerSide !== 2 ? { boltsPerSide } : {}),
      ...(boltRows !== 2 ? { boltRows } : {}),
      ...(seamSpan !== 32 ? { seamSpan } : {}),
      ...(boltsPerSide > 1 && boltPitch !== 24 ? { boltPitch } : {}),
      ...(boltRows === 2 && rowGauge !== 24 ? { rowGauge } : {}),
      ...(angle !== 0 ? { angle } : {}),
      ...(join ? { join: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const weldmentCommands: Command[] = [gussetCommand, endCapCommand, frameBasePlateCommand, frameLugCommand, frameClampCommand, frameSpliceCommand, weldBeadCommand];
