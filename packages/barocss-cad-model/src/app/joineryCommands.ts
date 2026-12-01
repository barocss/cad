import type { ModelNode } from '../doc/types';
import { withNode } from '../doc/graph';
import { refOf, selectedBodies } from './bodyRef';
import type { Command, Ctx, Field, Values } from './commands';

const TAB_AND_SLOT_HELP = 'Select one straight edge on plate A and one planar mating face on plate B';
const FINGER_JOINT_HELP = 'Select two crossing plates';
const DOGBONE_HELP = 'Select concave corner edges or pocket faces on one body';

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
        return { ok: false, reason: TAB_AND_SLOT_HELP };
      }
      if (ctx.selection.edges[0].body === ctx.selection.faces[0].body) {
        return { ok: false, reason: 'Pick the tab edge and mating slot face on two different plates' };
      }
      const resolved = tabAndSlotEdgeFace(ctx);
      if (!resolved) return { ok: false, reason: 'Pick a straight edge on plate A and a planar mating face on plate B' };
      return { ok: true };
    },
    fields(): Field[] {
      return [
        { key: 'length', label: 'Tab length', kind: 'mm', min: 0.5, max: 1000, step: 0.5 },
        { key: 'height', label: 'Tab height', kind: 'mm', min: 0.5, max: 500, step: 0.5 },
        {
          key: 'spacingMode', label: 'Spacing by', kind: 'choice',
          options: [{ value: 'count', label: 'Count' }, { value: 'pitch', label: 'Pitch' }],
        },
        { key: 'count', label: 'Tab count', kind: 'count', min: 1, max: 64, step: 1, when: v => (v.spacingMode ?? 'count') === 'count' },
        { key: 'pitch', label: 'Pitch', kind: 'mm', min: 1, max: 1000, step: 1, when: v => v.spacingMode === 'pitch' },
        { key: 'edgeOffset', label: 'Edge offset', kind: 'mm', min: 0, max: 500, step: 0.5 },
        { key: 'clearance', label: 'Slot clearance', kind: 'mm', min: 0, max: 10, step: 0.05 },
        {
          key: 'slotType', label: 'Slot type', kind: 'choice',
          options: [{ value: 'through', label: 'Through' }, { value: 'blind', label: 'Blind' }],
        },
        { key: 'slotDepth', label: 'Slot depth', kind: 'mm', min: 0.5, max: 500, step: 0.5, when: v => v.slotType === 'blind' },
      ];
    },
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
      return idxs.length === 2 && ctx.bodies[idxs[0]] && ctx.bodies[idxs[1]] ? { ok: true } : { ok: false, reason: FINGER_JOINT_HELP };
    },
    fields(): Field[] {
      return [
        {
          key: 'mode', label: 'Sizing', kind: 'choice',
          options: [{ value: 'count', label: 'Finger count' }, { value: 'width', label: 'Finger width' }],
        },
        { key: 'fingerCount', label: 'Finger count', kind: 'count', min: 2, max: 128, step: 1, when: v => (v.mode ?? 'count') === 'count' },
        { key: 'fingerWidth', label: 'Finger width', kind: 'mm', min: 1, max: 500, step: 0.5, when: v => v.mode === 'width' },
        { key: 'clearance', label: 'Kerf clearance', kind: 'mm', min: 0, max: 10, step: 0.05 },
        {
          key: 'startWithTab', label: 'Plate A starts', kind: 'choice',
          options: [{ value: 'tab', label: 'Tab' }, { value: 'slot', label: 'Slot' }],
        },
      ];
    },
    defaults(): Values {
      return {
        mode: 'count',
        fingerCount: 5,
        fingerWidth: 12,
        clearance: 0.1,
        startWithTab: 'tab',
      };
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
      return dogboneTargets(ctx) ? { ok: true } : { ok: false, reason: DOGBONE_HELP };
    },
    fields(): Field[] {
      return [
        { key: 'bitDiameter', label: 'Bit diameter', kind: 'mm', min: 0.2, max: 200, step: 0.5 },
        {
          key: 'style', label: 'Style', kind: 'choice',
          options: [
            { value: 'classic-dogbone', label: 'Classic dogbone' },
            { value: 't-bone', label: 'T-bone' },
            { value: 'minimal', label: 'Minimal' },
          ],
        },
        {
          key: 'flip', label: 'Flush wall', kind: 'choice',
          options: [{ value: 'auto', label: 'Longer wall' }, { value: 'flip', label: 'Adjacent wall' }],
          when: v => v.style === 't-bone',
        },
      ];
    },
    defaults(): Values {
      return { bitDiameter: 6, style: 'classic-dogbone', flip: 'auto' };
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
