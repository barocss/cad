import { withNode } from '../doc/graph';
import { isBuiltinFontSource } from '../doc/fontSource';
import type { Dim, DocPlane, ModelNode, StudioDoc, SurfaceEmbossNode } from '../doc/types';
import { surfaceEmbossNodeProblem } from '../engine/surfaceEmboss';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import { refOf } from './bodyRef';
import { pickedSketches } from './profiles';
import { readTextFontValue, textCommand } from './textCommand';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';

type SurfaceEmbossModelNode = Extract<ModelNode, { kind: 'surface-emboss' }>;

const OK = { ok: true as const };
const r1 = (v: number) => Math.round(v * 10) / 10;

function embossTextPlane(face: { normal: readonly [number, number, number]; centroid: readonly [number, number, number] }): DocPlane | undefined {
  const nLen = Math.hypot(face.normal[0], face.normal[1], face.normal[2]);
  if (nLen < 1e-6) return undefined;
  const n: [number, number, number] = [face.normal[0] / nLen, face.normal[1] / nLen, face.normal[2] / nLen];
  if (Math.abs(n[2]) >= 0.7) return undefined;
  // Horizontal right axis along face when viewed from outside: cross([0, 0, 1], n) = [-ny, nx, 0]
  const hx = -n[1], hy = n[0];
  const hLen = Math.hypot(hx, hy);
  if (hLen < 1e-6) return undefined;
  const xAxis: [number, number, number] = [hx / hLen, hy / hLen, 0];
  return { origin: [face.centroid[0], face.centroid[1], face.centroid[2]], normal: n, xAxis };
}

const DEFAULT_EMBOSS_TEXT_PLACEMENT = { size: 6, textX: 0, textY: 0 } as const;

const EMBOSS_IS_TEXT = (v: Values) => v.source === 'text';

const EMBOSS_SOURCE_FIELD: Field = {
  key: 'source',
  label: 'Source',
  kind: 'choice',
  options: [
    { value: 'sketch', label: 'Sketch' },
    { value: 'text', label: 'Text' },
  ],
};

const EMBOSS_TEXT_FIELD: Field = { key: 'text', label: 'Text', kind: 'text', maxLength: 64, when: EMBOSS_IS_TEXT };

const EMBOSS_TEXT_DETAIL_FIELDS: readonly Field[] = [
  { key: 'size', label: 'Text size', kind: 'mm', min: 0.5, max: 1000, when: EMBOSS_IS_TEXT },
  { key: 'tracking', label: 'Tracking', kind: 'mm', min: -50, max: 50, when: EMBOSS_IS_TEXT },
  { key: 'textX', label: 'Origin X', kind: 'mm', min: -10000, max: 10000, when: EMBOSS_IS_TEXT },
  { key: 'textY', label: 'Origin Y', kind: 'mm', min: -10000, max: 10000, when: EMBOSS_IS_TEXT },
  { key: 'tolerance', label: 'Curve tolerance', kind: 'mm', min: 0.001, max: 5, step: 0.01, when: EMBOSS_IS_TEXT },
];

const EMBOSS_TAIL_FIELDS: readonly Field[] = [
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
  { key: 'depth', label: 'Depth', kind: 'mm', min: 0.05, max: 10000, when: v => v.mode !== 'split-face' },
  {
    key: 'projection',
    label: 'Projection',
    kind: 'choice',
    options: [
      { value: 'along-direction', label: 'Along sketch normal / vector' },
      { value: 'closest-point', label: 'Closest surface normal' },
      { value: 'wrap', label: 'Wrap (arc-length equidistant)' },
    ],
  },
  {
    key: 'tangentChain',
    label: 'Tangent chain',
    kind: 'choice',
    options: [
      { value: 'false', label: 'Selected faces only' },
      { value: 'true', label: 'Follow G1 tangent faces' },
    ],
  },
  { key: 'offsetX', label: 'Offset X', kind: 'mm', min: -10000, max: 10000 },
  { key: 'offsetY', label: 'Offset Y', kind: 'mm', min: -10000, max: 10000 },
  { key: 'rotationDeg', label: 'Rotation (deg)', kind: 'deg', min: -360, max: 360 },
  { key: 'dx', label: 'Dir X (0 = auto)', kind: 'mm', min: -1000, max: 1000 },
  { key: 'dy', label: 'Dir Y (0 = auto)', kind: 'mm', min: -1000, max: 1000 },
  { key: 'dz', label: 'Dir Z (0 = auto)', kind: 'mm', min: -1000, max: 1000 },
  { key: 'name', label: 'Name (optional)', kind: 'text', maxLength: 64, optional: true },
];

function defaultEmbossTextPlacement(ctx: Ctx): { size: number; textX: number; textY: number } {
  const pick = ctx.selection.faces[0];
  const body = pick ? ctx.bodies[pick.body] : undefined;
  const face = pick ? body?.mesh.faces[pick.face] : undefined;
  if (!body || !face) return DEFAULT_EMBOSS_TEXT_PLACEMENT;
  const { min, max } = body.mesh.bounds;
  const plane = embossTextPlane(face);
  if (plane) {
    const spanH = Math.max(1, Math.abs(plane.xAxis[0]) * (max[0] - min[0]) + Math.abs(plane.xAxis[1]) * (max[1] - min[1]));
    const spanV = Math.max(1, max[2] - min[2]);
    const size = r1(Math.max(2, Math.min(6, (spanH * 0.7) / 4.6, spanV * 0.45)));
    const estW = size * 4.6;
    return { size, textX: r1(-estW / 2), textY: r1(-size * 0.35) };
  }
  const spanX = Math.max(1, max[0] - min[0]);
  const spanY = Math.max(1, max[1] - min[1]);
  const size = r1(Math.max(2, Math.min(6, (spanX * 0.7) / 4.6, spanY * 0.35)));
  const estW = size * 4.6;
  const textX = r1(min[0] + Math.max(1, (spanX - estW) / 2));
  const textY = r1(min[1] + (spanY >= size + 4 ? Math.max(2, (spanY - size) * 0.18) : Math.max(0.5, (spanY - size) / 2)));
  return { size, textX, textY };
}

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

function fields(ctx: Ctx, includeSource = true): readonly Field[] {
  if (!includeSource) return EMBOSS_TAIL_FIELDS;
  const fontField = textCommand.fields?.(ctx)?.find(f => f.key === 'font');
  return [
    EMBOSS_SOURCE_FIELD,
    EMBOSS_TEXT_FIELD,
    ...(fontField ? [{ ...fontField, when: EMBOSS_IS_TEXT }] : []),
    ...EMBOSS_TEXT_DETAIL_FIELDS,
    ...EMBOSS_TAIL_FIELDS,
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
  if (v === undefined || v === 'along-direction' || v === 'closest-point' || v === 'wrap') {
    return (v ?? 'along-direction') as NonNullable<SurfaceEmbossNode['projection']>;
  }
  throw refusal('VALUE', 'Projection must be along-direction, closest-point, or wrap.');
}

function boolFromValue(v: unknown): boolean {
  return v === true || v === 'true';
}

function optionalPlacementNum(v: unknown, label: string): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = parseNum(v, label);
  return n === 0 ? undefined : n;
}

export const surfaceEmbossCommand: Command = {
  id: 'surface-emboss',
  label: 'Surface emboss',
  icon: 'cad-surface-emboss',
  group: 'modify',
  hint: 'Conformally emboss, deboss, or split curved faces with a closed sketch or text',
  keywords: 'surface emboss deboss split face conformal text letters curve sphere loft subd nurbs',
  available(ctx) {
    const tgt = pickedTargets(ctx);
    if (typeof tgt === 'string') return { ok: false, reason: tgt };
    return OK;
  },
  fields: ctx => fields(ctx, true),
  defaults: ctx => {
    const placed = defaultEmbossTextPlacement(ctx);
    return {
      source: pickedSketches(ctx.doc.nodes, ctx.selection.sketches).length > 0 ? 'sketch' : 'text',
      text: 'BAROCSS',
      font: '',
      size: placed.size,
      tracking: 0,
      textX: placed.textX,
      textY: placed.textY,
      tolerance: 0.05,
      mode: 'emboss',
      depth: 2,
      projection: 'along-direction',
      tangentChain: 'false',
      offsetX: 0,
      offsetY: 0,
      rotationDeg: 0,
      dx: 0,
      dy: 0,
      dz: 0,
      name: '',
    };
  },
  handles(ctx: Ctx, values: Values): HandleSpec[] {
    const pick = ctx.selection.faces[0];
    const face = pick ? ctx.bodies[pick.body]?.mesh.faces[pick.face] : undefined;
    if (!face) return [];
    const out: HandleSpec[] = [];
    if (values.mode !== 'split-face') {
      const depth = Number(values.depth ?? 2);
      if (Number.isFinite(depth)) {
        const dx = Number(values.dx ?? 0), dy = Number(values.dy ?? 0), dz = Number(values.dz ?? 0);
        const customLen = Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz) ? Math.hypot(dx, dy, dz) : 0;
        const rawDir: [number, number, number] = customLen > 1e-6
          ? [dx / customLen, dy / customLen, dz / customLen]
          : [face.normal[0], face.normal[1], face.normal[2]];
        const nLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
        if (nLen >= 1e-6) {
          const sign = values.mode === 'deboss' ? -1 : 1;
          const dir: [number, number, number] = [
            (rawDir[0] / nLen) * sign,
            (rawDir[1] / nLen) * sign,
            (rawDir[2] / nLen) * sign,
          ];
          out.push({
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
          });
        }
      }
    }
    if (values.source === 'text') {
      const tx = Number(values.textX ?? 0), ty = Number(values.textY ?? 0);
      if (Number.isFinite(tx) && Number.isFinite(ty)) {
        const plane = embossTextPlane(face);
        if (plane) {
          const xAx = plane.xAxis;
          const n = plane.normal;
          const yAx: [number, number, number] = [
            n[1] * xAx[2] - n[2] * xAx[1],
            n[2] * xAx[0] - n[0] * xAx[2],
            n[0] * xAx[1] - n[1] * xAx[0],
          ];
          out.push({
            key: 'textX',
            at: [
              plane.origin[0] + xAx[0] * tx + yAx[0] * ty,
              plane.origin[1] + xAx[1] * tx + yAx[1] * ty,
              plane.origin[2] + xAx[2] * tx + yAx[2] * ty,
            ],
            dir: xAx,
            pair: { key: 'textY', dir: yAx },
          });
        } else {
          out.push({
            key: 'textX',
            at: [tx, ty, face.centroid[2]],
            dir: [1, 0, 0],
            pair: { key: 'textY', dir: [0, 1, 0] },
          });
        }
      }
    }
    return out;
  },
  build(ctx: Ctx, values: Values): StudioDoc {
    const tgt = pickedTargets(ctx);
    if (typeof tgt === 'string') throw refusal('VALUE', tgt);

    const body = ctx.bodies[tgt.bodyIndex];
    const mode = modeFromValue(values.mode ?? 'emboss');
    const projection = projectionFromValue(values.projection);
    const tangentChain = boolFromValue(values.tangentChain);
    const offsetX = optionalPlacementNum(values.offsetX, 'Offset X');
    const offsetY = optionalPlacementNum(values.offsetY, 'Offset Y');
    const rotationDeg = optionalPlacementNum(values.rotationDeg, 'Rotation (deg)');
    const depth = mode !== 'split-face' ? parseNum(values.depth ?? 2, 'Depth') : undefined;
    const direction = directionFromValues(values);
    const name = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : undefined;
    const sourceMode = values.source ?? (typeof values.text === 'string' && values.text.trim() ? 'text' : 'sketch');

    let node: SurfaceEmbossModelNode;
    if (sourceMode === 'text') {
      const rawText = typeof values.text === 'string' ? values.text : '';
      if (!rawText.trim()) throw refusal('VALUE', 'Enter text to emboss on the selected face.');
      const font = readTextFontValue(values.font, true);
      if (isBuiltinFontSource(font)) throw refusal('VALUE', 'Choose a prepared TrueType font file.');
      const size = parseNum(values.size ?? 8, 'Text size');
      const tracking = parseNum(values.tracking ?? 0, 'Tracking');
      const tolerance = parseNum(values.tolerance ?? 0.05, 'Curve tolerance');
      const at: [number, number] = [
        parseNum(values.textX ?? 0, 'Origin X'),
        parseNum(values.textY ?? 0, 'Origin Y'),
      ];
      const primaryFace = ctx.selection.faces[0] ? body.mesh.faces[ctx.selection.faces[0].face] : undefined;
      const textPlane = primaryFace ? embossTextPlane(primaryFace) : undefined;
      node = {
        kind: 'surface-emboss',
        parent: refOf(body),
        faces: tgt.faces,
        text: {
          text: rawText,
          font,
          size,
          at,
          ...(textPlane ? { plane: textPlane } : {}),
          ...(tracking !== 0 ? { tracking } : {}),
          tolerance,
        },
        mode,
        ...(depth !== undefined ? { depth } : {}),
        projection,
        ...(tangentChain ? { tangentChain: true } : {}),
        ...(offsetX !== undefined ? { offsetX } : {}),
        ...(offsetY !== undefined ? { offsetY } : {}),
        ...(rotationDeg !== undefined ? { rotationDeg } : {}),
        ...(direction ? { direction } : {}),
        ...(name ? { name } : {}),
      };
    } else {
      const sk = resolveSketchPick(ctx, values);
      if (typeof sk === 'string') throw refusal('VALUE', sk);
      node = {
        kind: 'surface-emboss',
        parent: refOf(body),
        faces: tgt.faces,
        sketch: sk,
        mode,
        ...(depth !== undefined ? { depth } : {}),
        projection,
        ...(tangentChain ? { tangentChain: true } : {}),
        ...(offsetX !== undefined ? { offsetX } : {}),
        ...(offsetY !== undefined ? { offsetY } : {}),
        ...(rotationDeg !== undefined ? { rotationDeg } : {}),
        ...(direction ? { direction } : {}),
        ...(name ? { name } : {}),
      };
    }
    const why = surfaceEmbossNodeProblem(node, ctx.doc.parameters);
    if (why) throw refusal('VALUE', why);
    return captureSignatures(withNode(ctx.doc, node), [body]);
  },
};

const EMBOSS_TEXT_FIELDS: readonly Field[] = [
  { key: 'text', label: 'Text', kind: 'text', maxLength: 64 },
  { key: 'size', label: 'Text size', kind: 'mm', min: 0.5, max: 1000 },
  { key: 'tracking', label: 'Tracking', kind: 'mm', min: -50, max: 50 },
  { key: 'textX', label: 'Origin X', kind: 'mm', min: -10000, max: 10000 },
  { key: 'textY', label: 'Origin Y', kind: 'mm', min: -10000, max: 10000 },
];
const EMPTY_TEXT_FIELDS: readonly Field[] = [];

export function surfaceEmbossEditCommand(index: number, node: SurfaceEmbossModelNode): Command {
  return {
    id: 'edit',
    label: 'Edit Surface emboss',
    icon: 'cad-surface-emboss',
    group: 'modify',
    hint: 'Modify surface emboss mode, depth, or projection settings',
    available: () => OK,
    fields: () => {
      const base = fields({} as Ctx, false);
      const textFields = node.text ? EMBOSS_TEXT_FIELDS : EMPTY_TEXT_FIELDS;
      const combined = [...textFields, ...base];
      if (node.mode === 'split-face' || typeof node.depth === 'object') {
        return combined.filter(f => f.key !== 'depth' || node.mode === 'split-face');
      }
      return combined;
    },
    defaults: () => ({
      ...(node.text
        ? {
            text: node.text.text,
            size: typeof node.text.size === 'number' ? node.text.size : 8,
            tracking: typeof node.text.tracking === 'number' ? node.text.tracking : 0,
            textX: typeof node.text.at?.[0] === 'number' ? node.text.at[0] : 0,
            textY: typeof node.text.at?.[1] === 'number' ? node.text.at[1] : 0,
          }
        : {}),
      mode: node.mode,
      depth: typeof node.depth === 'number' ? node.depth : 2,
      projection: node.projection ?? 'along-direction',
      tangentChain: node.tangentChain ? 'true' : 'false',
      offsetX: node.offsetX ?? 0,
      offsetY: node.offsetY ?? 0,
      rotationDeg: node.rotationDeg ?? 0,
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
      const tangentChain = 'tangentChain' in values ? boolFromValue(values.tangentChain) : Boolean(before.tangentChain);
      const offsetX = 'offsetX' in values ? optionalPlacementNum(values.offsetX, 'Offset X') : before.offsetX;
      const offsetY = 'offsetY' in values ? optionalPlacementNum(values.offsetY, 'Offset Y') : before.offsetY;
      const rotationDeg = 'rotationDeg' in values ? optionalPlacementNum(values.rotationDeg, 'Rotation (deg)') : before.rotationDeg;
      const depth = mode === 'split-face'
        ? undefined
        : values.depth !== undefined
          ? parseNum(values.depth, 'Depth')
          : before.depth ?? 2;
      const direction = ('dx' in values || 'dy' in values || 'dz' in values)
        ? directionFromValues(values)
        : before.direction;
      const name = typeof values.name === 'string' ? (values.name.trim() || undefined) : before.name;
      const updatedText = before.text
        ? {
            ...before.text,
            ...(typeof values.text === 'string' ? { text: values.text } : {}),
            ...(values.size !== undefined ? { size: parseNum(values.size, 'Text size') } : {}),
            ...(values.tracking !== undefined ? { tracking: parseNum(values.tracking, 'Tracking') } : {}),
            ...(values.textX !== undefined || values.textY !== undefined
              ? {
                  at: [
                    values.textX !== undefined ? parseNum(values.textX, 'Origin X') : (before.text.at?.[0] ?? 0),
                    values.textY !== undefined ? parseNum(values.textY, 'Origin Y') : (before.text.at?.[1] ?? 0),
                  ] as [Dim, Dim],
                }
              : {}),
          }
        : undefined;
      const updated: SurfaceEmbossModelNode = {
        ...before,
        ...(updatedText ? { text: updatedText } : {}),
        mode,
        projection,
        ...(depth !== undefined ? { depth } : {}),
        ...(tangentChain ? { tangentChain: true } : {}),
        ...(offsetX !== undefined && offsetX !== 0 ? { offsetX } : {}),
        ...(offsetY !== undefined && offsetY !== 0 ? { offsetY } : {}),
        ...(rotationDeg !== undefined && rotationDeg !== 0 ? { rotationDeg } : {}),
        ...(direction ? { direction } : {}),
        ...(name ? { name } : {}),
      };
      if (mode === 'split-face') delete (updated as { depth?: unknown }).depth;
      if (!tangentChain) delete (updated as { tangentChain?: unknown }).tangentChain;
      if (offsetX === undefined || offsetX === 0) delete (updated as { offsetX?: unknown }).offsetX;
      if (offsetY === undefined || offsetY === 0) delete (updated as { offsetY?: unknown }).offsetY;
      if (rotationDeg === undefined || rotationDeg === 0) delete (updated as { rotationDeg?: unknown }).rotationDeg;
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
