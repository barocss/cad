// Surface -> Create -> Network Surface (#2786):
// Gordon transfinite interpolation NURBS surface S(u,v) = S_u + S_v - S_uv from
// parametric 3x3 freeform curve networks (dome, saddle, twisted panels) with 3D drag handles
// and optional placement on a selected planar face.
import { withNode } from '../doc/graph';
import { networkSurfaceNodeProblem } from '../doc/validate';
import type { ModelNode, StudioDoc } from '../doc/types';
import { refusal } from '../engine/refusal';
import type { Vec3 } from '../engine/mesh';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';

type NetworkNode = Extract<ModelNode, { kind: 'network-surface' }>;

const HINT = 'Gordon transfinite NURBS surface across intersecting U/V curves. Sculpt dome, saddle, and twisted panels with live 3D handles.';

const NETWORK_MODE_OPTIONS = [
  { value: 'smooth', label: 'Smooth (G2 bicubic)' },
  { value: 'ruled', label: 'Ruled (C0 linear)' },
] as const;

const NETWORK_FLIP_OPTIONS = [
  { value: 'no', label: 'Normal (+Z)' },
  { value: 'yes', label: 'Flipped (-Z)' },
] as const;

const NETWORK_DEFAULTS: Values = {
  width: 80,
  depth: 60,
  uCrown: 12,
  vCrown: 8,
  centerHeight: 16,
  twist: 0,
  mode: 'smooth',
  flip: 'no',
};

const NETWORK_FIELDS: readonly Field[] = [
  { key: 'width', label: 'Width (U)', kind: 'mm', min: 2, max: 10000, step: 2 },
  { key: 'depth', label: 'Depth (V)', kind: 'mm', min: 2, max: 10000, step: 2 },
  { key: 'uCrown', label: 'U crown', kind: 'mm', min: -500, max: 500, step: 1 },
  { key: 'vCrown', label: 'V crown', kind: 'mm', min: -500, max: 500, step: 1 },
  { key: 'centerHeight', label: 'Center peak', kind: 'mm', min: -500, max: 500, step: 1 },
  { key: 'twist', label: 'Twist', kind: 'deg', min: -45, max: 45, step: 1 },
  { key: 'mode', label: 'Blending', kind: 'choice', options: [...NETWORK_MODE_OPTIONS] },
  { key: 'flip', label: 'Normal', kind: 'choice', options: [...NETWORK_FLIP_OPTIONS] },
];

const DEFAULT_ORIGIN: Vec3 = [0, 0, 0];
const DEFAULT_X: Vec3 = [1, 0, 0];
const DEFAULT_NORMAL: Vec3 = [0, 0, 1];

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm3(v: Vec3): Vec3 {
  const m = Math.hypot(v[0], v[1], v[2]);
  return m > 1e-12 ? [v[0] / m, v[1] / m, v[2] / m] : [0, 0, 1];
}

function frameFromSelection(ctx: Ctx): { origin: Vec3; xAxis: Vec3; yAxis: Vec3; normal: Vec3 } {
  const { faces } = ctx.selection;
  if (faces.length === 1) {
    const body = ctx.bodies[faces[0].body];
    const mf = body?.mesh.faces[faces[0].face];
    if (mf && mf.kind === 'plane' && mf.normal && mf.centroid) {
      const normal = norm3([mf.normal[0], mf.normal[1], mf.normal[2]]);
      const ref: Vec3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const xAxis = norm3(cross3(ref, normal));
      const yAxis = norm3(cross3(normal, xAxis));
      return {
        origin: [mf.centroid[0], mf.centroid[1], mf.centroid[2]],
        xAxis,
        yAxis,
        normal,
      };
    }
  }
  return { origin: DEFAULT_ORIGIN, xAxis: DEFAULT_X, yAxis: [0, 1, 0], normal: DEFAULT_NORMAL };
}

function addScaled(a: Vec3, b: Vec3, s: number): Vec3 {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

function buildNode(ctx: Ctx, values: Values): NetworkNode {
  const frame = frameFromSelection(ctx);
  const width = Math.max(2, Number(values.width ?? 80));
  const depth = Math.max(2, Number(values.depth ?? 60));
  const uCrown = Number(values.uCrown ?? 12);
  const vCrown = Number(values.vCrown ?? 8);
  const centerHeight = Number(values.centerHeight ?? 16);
  const twist = Math.max(-45, Math.min(45, Number(values.twist ?? 0)));
  const mode = values.mode === 'ruled' ? 'ruled' : 'smooth';
  const flip = values.flip === 'yes';

  const hasCustomFrame =
    frame.origin[0] !== 0 || frame.origin[1] !== 0 || frame.origin[2] !== 0
    || frame.normal[0] !== 0 || frame.normal[1] !== 0 || frame.normal[2] !== 1;

  const node: NetworkNode = {
    kind: 'network-surface',
    version: 1,
    width,
    depth,
    uCrown,
    vCrown,
    centerHeight,
    ...(twist !== 0 ? { twist } : {}),
    ...(hasCustomFrame ? { origin: frame.origin, xAxis: frame.xAxis, normal: frame.normal } : {}),
    mode,
    ...(flip ? { flip: true } : {}),
  };

  const problem = networkSurfaceNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
  if (problem) throw refusal('VALUE', problem);
  return node;
}

export const networkSurfaceCommand: Command = {
  id: 'network-surface',
  label: 'Network surface',
  icon: 'cad-network-surface',
  group: 'create',
  keywords: 'network gordon transfinite surface nurbs freeform boundary saddle dome',
  hint: HINT,
  available: () => ({ ok: true }),
  fields: () => NETWORK_FIELDS,
  defaults: () => ({ ...NETWORK_DEFAULTS }),
  handles: (ctx: Ctx, values: Values): HandleSpec[] => {
    const frame = frameFromSelection(ctx);
    const width = Math.max(2, Number(values.width ?? 80));
    const depth = Math.max(2, Number(values.depth ?? 60));
    const centerHeight = Number(values.centerHeight ?? 16);
    const uCrown = Number(values.uCrown ?? 12);
    const vCrown = Number(values.vCrown ?? 8);
    return [
      {
        key: 'centerHeight',
        at: addScaled(frame.origin, frame.normal, centerHeight),
        dir: frame.normal,
        min: -500,
        max: 500,
        step: 1,
      },
      {
        key: 'width',
        at: addScaled(addScaled(frame.origin, frame.normal, vCrown), frame.xAxis, width * 0.5),
        dir: frame.xAxis,
        min: 2,
        max: 10000,
        scale: 0.5,
        step: 2,
      },
      {
        key: 'depth',
        at: addScaled(addScaled(frame.origin, frame.normal, uCrown), frame.yAxis, depth * 0.5),
        dir: frame.yAxis,
        min: 2,
        max: 10000,
        scale: 0.5,
        step: 2,
      },
    ];
  },
  build: (ctx: Ctx, values: Values): StudioDoc => {
    const node = buildNode(ctx, values);
    return withNode(ctx.doc, node);
  },
};
