import type { ModelNode } from '../doc/types';
import { withNode } from '../doc/graph';
import { refOf, selectedBodies } from './bodyRef';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';

const OK = { ok: true as const };
const NO_TAB_AND_SLOT_PICK = { ok: false as const, reason: 'Select one straight edge on plate A and one planar mating face on plate B' };
const NO_TAB_AND_SLOT_SAME_BODY = { ok: false as const, reason: 'Pick the tab edge and mating slot face on two different plates' };
const NO_TAB_AND_SLOT_INVALID_GEOM = { ok: false as const, reason: 'Pick a straight edge on plate A and a planar mating face on plate B' };
const NO_FINGER_JOINT_PICK = { ok: false as const, reason: 'Select two crossing plates' };
const NO_DOGBONE_PICK = { ok: false as const, reason: 'Select concave corner edges or pocket faces on one body' };
const SPACING_MODE_OPTIONS = [{ value: 'count', label: 'Count' }, { value: 'pitch', label: 'Pitch' }] as const;
const SLOT_TYPE_OPTIONS = [{ value: 'through', label: 'Through' }, { value: 'blind', label: 'Blind' }] as const;
const FINGER_SIZING_OPTIONS = [{ value: 'count', label: 'Finger count' }, { value: 'width', label: 'Finger width' }] as const;
const START_WITH_OPTIONS = [{ value: 'tab', label: 'Tab' }, { value: 'slot', label: 'Slot' }] as const;
const DOGBONE_STYLE_OPTIONS = [
  { value: 'classic-dogbone', label: 'Classic dogbone' },
  { value: 't-bone', label: 'T-bone' },
  { value: 'minimal', label: 'Minimal' },
] as const;
const DOGBONE_FLUSH_OPTIONS = [{ value: 'auto', label: 'Longer wall' }, { value: 'flip', label: 'Adjacent wall' }] as const;

function tabAndSlotEdgeFace(ctx: Ctx) {
  if (ctx.selection.edges.length !== 1 || ctx.selection.faces.length !== 1) return null;
  const eSel = ctx.selection.edges[0], fSel = ctx.selection.faces[0];
  if (eSel.body === fSel.body) return null;
  const bodyA = ctx.bodies[eSel.body], bodyB = ctx.bodies[fSel.body];
  const edge = bodyA?.mesh.edges[eSel.edge], face = bodyB?.mesh.faces[fSel.face];
  if (!bodyA || !bodyB || !edge?.names.length || !face?.name) return null;
  if (!edge.straight || face.kind !== 'plane') return null;
  const edgeLength = Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1], edge.b[2] - edge.a[2]);
  return { bodyA, bodyB, edge, face, edgeLength };
}

function dogboneTargets(ctx: Ctx) {
  const { edges, faces } = ctx.selection;
  if (!edges.length && !faces.length) return null;
  const bodies = new Set([...edges.map(e => e.body), ...faces.map(f => f.body)]);
  if (bodies.size !== 1) return null;
  const bodyIdx = [...bodies][0];
  const body = ctx.bodies[bodyIdx];
  if (!body) return null;
  const edgeNames = edges.map(e => body.mesh.edges[e.edge]?.names[0]).filter((n): n is string => typeof n === 'string' && n.length > 0);
  const faceNames = faces.map(f => body.mesh.faces[f.face]?.name).filter((n): n is string => typeof n === 'string' && n.length > 0);
  if (!edgeNames.length && !faceNames.length) return null;
  return { body, edgeNames, faceNames };
}

const TAB_AND_SLOT_FIELDS: readonly Field[] = [
  { key: 'length', label: 'Tab length', kind: 'mm', min: 0.5, max: 1000, step: 0.5 },
  { key: 'height', label: 'Tab height', kind: 'mm', min: 0.5, max: 500, step: 0.5 },
  {
    key: 'spacingMode', label: 'Spacing by', kind: 'choice',
    options: SPACING_MODE_OPTIONS,
  },
  { key: 'count', label: 'Tab count', kind: 'count', min: 1, max: 64, step: 1, when: v => (v.spacingMode ?? 'count') === 'count' },
  { key: 'pitch', label: 'Pitch', kind: 'mm', min: 1, max: 1000, step: 1, when: v => v.spacingMode === 'pitch' },
  { key: 'edgeOffset', label: 'Edge offset', kind: 'mm', min: 0, max: 500, step: 0.5 },
  { key: 'clearance', label: 'Slot clearance', kind: 'mm', min: 0, max: 10, step: 0.05 },
  {
    key: 'slotType', label: 'Slot type', kind: 'choice',
    options: SLOT_TYPE_OPTIONS,
  },
  { key: 'slotDepth', label: 'Slot depth', kind: 'mm', min: 0.5, max: 500, step: 0.5, when: v => v.slotType === 'blind' },
];
const FINGER_JOINT_FIELDS: readonly Field[] = [
  {
    key: 'mode', label: 'Sizing', kind: 'choice',
    options: FINGER_SIZING_OPTIONS,
  },
  { key: 'fingerCount', label: 'Finger count', kind: 'count', min: 2, max: 128, step: 1, when: v => (v.mode ?? 'count') === 'count' },
  { key: 'fingerWidth', label: 'Finger width', kind: 'mm', min: 1, max: 500, step: 0.5, when: v => v.mode === 'width' },
  { key: 'clearance', label: 'Kerf clearance', kind: 'mm', min: 0, max: 10, step: 0.05 },
  {
    key: 'startWithTab', label: 'Plate A starts', kind: 'choice',
    options: START_WITH_OPTIONS,
  },
];
const DOGBONE_FIELDS: readonly Field[] = [
  { key: 'bitDiameter', label: 'Bit diameter', kind: 'mm', min: 0.2, max: 200, step: 0.5 },
  {
    key: 'style', label: 'Style', kind: 'choice',
    options: DOGBONE_STYLE_OPTIONS,
  },
  {
    key: 'flip', label: 'Flush wall', kind: 'choice',
    options: DOGBONE_FLUSH_OPTIONS,
    when: v => v.style === 't-bone',
  },
];

const FINGER_JOINT_DEFAULTS: Values = {
  mode: 'count',
  fingerCount: 5,
  fingerWidth: 12,
  clearance: 0.1,
  startWithTab: 'tab',
};
const DOGBONE_DEFAULTS: Values = { bitDiameter: 6, style: 'classic-dogbone', flip: 'auto' };

export const joineryCommands: Command[] = [
  {
    id: 'tab-and-slot',
    label: 'Tab & Slot',
    icon: 'cad-tab-slot',
    group: 'modify',
    keywords: 'sheet metal laser cut tab slot tenon mortise enclosure joinery',
    hint: 'Add evenly spaced tabs on a plate edge and matching slots on a mating face',
    available(ctx) {
      if (ctx.selection.edges.length !== 1 || ctx.selection.faces.length !== 1) {
        return NO_TAB_AND_SLOT_PICK;
      }
      if (ctx.selection.edges[0].body === ctx.selection.faces[0].body) {
        return NO_TAB_AND_SLOT_SAME_BODY;
      }
      const resolved = tabAndSlotEdgeFace(ctx);
      if (!resolved) return NO_TAB_AND_SLOT_INVALID_GEOM;
      return OK;
    },
    fields: () => TAB_AND_SLOT_FIELDS,
    defaults(ctx): Values {
      const hit = tabAndSlotEdgeFace(ctx);
      const Le = hit?.edgeLength || 60;
      const length = Math.max(4, Math.min(20, Math.round((Le * 0.15) * 2) / 2));
      const edgeOffset = Math.max(0, Math.min(15, Math.round((Le * 0.1) * 2) / 2));
      return {
        length,
        height: 4,
        spacingMode: 'count',
        count: 3,
        pitch: Math.max(length + 4, 20),
        edgeOffset,
        clearance: 0.1,
        slotType: 'through',
        slotDepth: 4,
      };
    },
    handles(ctx, values): HandleSpec[] {
      const hit = tabAndSlotEdgeFace(ctx);
      if (!hit || hit.edgeLength <= 1e-6) return [];
      const height = Number(values.height ?? 4);
      const length = Number(values.length ?? 8);
      if (!Number.isFinite(height) || !Number.isFinite(length)) return [];
      const mid: [number, number, number] = [
        (hit.edge.a[0] + hit.edge.b[0]) / 2,
        (hit.edge.a[1] + hit.edge.b[1]) / 2,
        (hit.edge.a[2] + hit.edge.b[2]) / 2,
      ];
      const eDir: [number, number, number] = [
        (hit.edge.b[0] - hit.edge.a[0]) / hit.edgeLength,
        (hit.edge.b[1] - hit.edge.a[1]) / hit.edgeLength,
        (hit.edge.b[2] - hit.edge.a[2]) / hit.edgeLength,
      ];
      const nLen = Math.hypot(hit.face.normal[0], hit.face.normal[1], hit.face.normal[2]) || 1;
      const nDir: [number, number, number] = [
        hit.face.normal[0] / nLen,
        hit.face.normal[1] / nLen,
        hit.face.normal[2] / nLen,
      ];
      return [
        {
          key: 'height',
          at: [mid[0] + nDir[0] * height, mid[1] + nDir[1] * height, mid[2] + nDir[2] * height],
          dir: nDir,
          min: 0.5,
          max: 500,
          step: 0.5,
        },
        {
          key: 'length',
          at: [mid[0] + eDir[0] * (length / 2), mid[1] + eDir[1] * (length / 2), mid[2] + eDir[2] * (length / 2)],
          dir: eDir,
          scale: 2,
          min: 0.5,
          max: 1000,
          step: 0.5,
        },
      ];
    },
    build(ctx, values) {
      const hit = tabAndSlotEdgeFace(ctx)!;
      const spacingMode = values.spacingMode === 'pitch' ? 'pitch' : 'count';
      const slotType = values.slotType === 'blind' ? 'blind' : 'through';
      const node: ModelNode = {
        kind: 'tab-and-slot',
        plateA: refOf(hit.bodyA),
        edges: [hit.edge.names[0]],
        plateB: refOf(hit.bodyB),
        faces: [hit.face.name],
        length: +values.length,
        height: +values.height,
        ...(spacingMode === 'count'
          ? { count: Math.max(1, Math.round(+values.count)) }
          : { pitch: +values.pitch }),
        edgeOffset: +values.edgeOffset,
        clearance: +values.clearance,
        through: slotType !== 'blind',
        ...(slotType === 'blind' ? { slotDepth: +values.slotDepth } : {}),
      };
      return withNode(ctx.doc, node);
    },
  },
  {
    id: 'finger-joint',
    label: 'Finger Joint',
    icon: 'cad-finger-joint',
    group: 'modify',
    keywords: 'box joint finger joint interlock plywood laser cut corner joinery',
    hint: 'Cut interlocking alternating fingers where two planar plates cross',
    available(ctx) {
      const idxs = selectedBodies(ctx.selection);
      return idxs.length === 2 && ctx.bodies[idxs[0]] && ctx.bodies[idxs[1]] ? OK : NO_FINGER_JOINT_PICK;
    },
    fields: () => FINGER_JOINT_FIELDS,
    defaults: () => FINGER_JOINT_DEFAULTS,
    handles(ctx, values): HandleSpec[] {
      const idxs = selectedBodies(ctx.selection);
      if (idxs.length !== 2) return [];
      const b0 = ctx.bodies[idxs[0]], b1 = ctx.bodies[idxs[1]];
      if (!b0 || !b1) return [];
      const mn = [0, 1, 2].map(k => Math.max(b0.mesh.bounds.min[k], b1.mesh.bounds.min[k]));
      const mx = [0, 1, 2].map(k => Math.min(b0.mesh.bounds.max[k], b1.mesh.bounds.max[k]));
      const spans = [0, 1, 2].map(k => Math.max(0, mx[k] - mn[k]));
      const bestAxis = spans[0] >= spans[1] && spans[0] >= spans[2] ? 0 : spans[1] >= spans[2] ? 1 : 2;
      const dir: [number, number, number] = [0, 0, 0];
      dir[bestAxis] = 1;
      const center: [number, number, number] = [
        spans[0] > 0 ? (mn[0] + mx[0]) / 2 : (b0.mesh.bounds.min[0] + b0.mesh.bounds.max[0] + b1.mesh.bounds.min[0] + b1.mesh.bounds.max[0]) / 4,
        spans[1] > 0 ? (mn[1] + mx[1]) / 2 : (b0.mesh.bounds.min[1] + b0.mesh.bounds.max[1] + b1.mesh.bounds.min[1] + b1.mesh.bounds.max[1]) / 4,
        Math.max(b0.mesh.bounds.max[2], b1.mesh.bounds.max[2]),
      ];
      if (values.mode === 'width') {
        const fw = Math.max(1, Number(values.fingerWidth ?? 12));
        return [{
          key: 'fingerWidth',
          at: [center[0] + dir[0] * fw, center[1] + dir[1] * fw, center[2] + dir[2] * fw],
          dir,
          min: 1,
          max: 500,
          step: 0.5,
        }];
      }
      return [{
        key: 'fingerCount',
        at: center,
        dir,
        min: 2,
        max: 128,
        step: 1,
      }];
    },
    build(ctx, values) {
      const [i0, i1] = selectedBodies(ctx.selection);
      const b0 = ctx.bodies[i0], b1 = ctx.bodies[i1];
      const mode = values.mode === 'width' ? 'width' : 'count';
      const node: ModelNode = {
        kind: 'finger-joint',
        plateA: refOf(b0),
        plateB: refOf(b1),
        ...(mode === 'width'
          ? { fingerWidth: +values.fingerWidth }
          : { fingerCount: Math.max(2, Math.round(+values.fingerCount)) }),
        clearance: +values.clearance,
        startWithTab: values.startWithTab !== 'slot',
      };
      return withNode(ctx.doc, node);
    },
  },
  {
    id: 'dogbone',
    label: 'CNC Dogbone',
    icon: 'cad-dogbone',
    group: 'modify',
    keywords: 'cnc router dogbone t-bone minimal corner relief pocket slot overcut',
    hint: 'Cut circular router bit corner reliefs at concave pocket or slot corners',
    available(ctx) {
      return dogboneTargets(ctx) ? OK : NO_DOGBONE_PICK;
    },
    fields: () => DOGBONE_FIELDS,
    defaults: () => DOGBONE_DEFAULTS,
    handles(ctx, values): HandleSpec[] {
      const hit = dogboneTargets(ctx);
      if (!hit) return [];
      const d = Number(values.bitDiameter ?? 6);
      if (!Number.isFinite(d)) return [];
      const eSel = ctx.selection.edges[0];
      const edge = eSel ? ctx.bodies[eSel.body]?.mesh.edges[eSel.edge] : undefined;
      if (edge) {
        const mid: [number, number, number] = [
          (edge.a[0] + edge.b[0]) / 2,
          (edge.a[1] + edge.b[1]) / 2,
          (edge.a[2] + edge.b[2]) / 2,
        ];
        const f0 = edge.faces[0] >= 0 ? hit.body.mesh.faces[edge.faces[0]] : undefined;
        const n = f0 ? f0.normal : [1, 0, 0] as const;
        const nLen = Math.hypot(n[0], n[1], n[2]) || 1;
        const dir: [number, number, number] = [n[0] / nLen, n[1] / nLen, n[2] / nLen];
        return [{
          key: 'bitDiameter',
          at: [mid[0] + dir[0] * (d / 2), mid[1] + dir[1] * (d / 2), mid[2] + dir[2] * (d / 2)],
          dir,
          scale: 2,
          min: 0.2,
          max: 200,
          step: 0.5,
        }];
      }
      const fSel = ctx.selection.faces[0];
      const face = fSel ? ctx.bodies[fSel.body]?.mesh.faces[fSel.face] : undefined;
      if (!face) return [];
      const dir: [number, number, number] = Math.abs(face.normal[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
      return [{
        key: 'bitDiameter',
        at: [face.centroid[0] + dir[0] * (d / 2), face.centroid[1] + dir[1] * (d / 2), face.centroid[2] + dir[2] * (d / 2)],
        dir,
        scale: 2,
        min: 0.2,
        max: 200,
        step: 0.5,
      }];
    },
    build(ctx, values) {
      const hit = dogboneTargets(ctx)!;
      const style = (values.style === 't-bone' || values.style === 'minimal' ? values.style : 'classic-dogbone') as
        'classic-dogbone' | 't-bone' | 'minimal';
      const node: ModelNode = {
        kind: 'dogbone',
        parent: refOf(hit.body),
        ...(hit.edgeNames.length ? { edges: hit.edgeNames } : {}),
        ...(hit.faceNames.length ? { faces: hit.faceNames } : {}),
        bitDiameter: +values.bitDiameter,
        style,
        ...(style === 't-bone' && values.flip === 'flip' ? { flip: true } : {}),
      };
      return withNode(ctx.doc, node);
    },
  },
];
