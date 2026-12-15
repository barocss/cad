import { withNode } from '../doc/graph';
import type { DirectMoveEdgeNode } from '../doc/nodeTypes';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import type { Command, Ctx, Field, HandleSpec } from './commands';
import { refOf } from './bodyRef';

const SELECT_REASON = 'Select one or more edges on a solid body to move, slide, or tilt.';

function selectedEdges(ctx: Ctx) {
  const { edges, faces, bodies, sketches, vertices, profileRegions } = ctx.selection;
  if (!edges.length || faces.length || bodies.length || sketches?.length || vertices?.length
    || profileRegions || ctx.direct?.length) return null;
  const bodyIdx = edges[0].body;
  if (edges.some(pick => pick.body !== bodyIdx)) return null;
  const body = ctx.bodies[bodyIdx];
  if (!body || body.family === 'faceted' || body.family === 'point-cloud' || body.family === 'sheet') return null;
  const names: string[] = [];
  const displayEdges: typeof body.mesh.edges = [];
  for (const pick of edges) {
    const ed = body.mesh.edges[pick.edge];
    if (!ed) return null;
    const raw = ed.names.find(n => n && n.includes('|') && !n.includes('+')) ?? ed.names.find(n => n && !n.includes('+'));
    if (!raw || !raw.includes('|')) return null;
    if (!names.includes(raw)) {
      names.push(raw);
      displayEdges.push(ed);
    }
  }
  return names.length ? { body, names, displayEdges } : null;
}

function edgeFrame(body: Ctx['bodies'][number], edge: Ctx['bodies'][number]['mesh']['edges'][number]) {
  const mid: [number, number, number] = [
    0.5 * (edge.a[0] + edge.b[0]),
    0.5 * (edge.a[1] + edge.b[1]),
    0.5 * (edge.a[2] + edge.b[2]),
  ];
  const dx = edge.b[0] - edge.a[0], dy = edge.b[1] - edge.a[1], dz = edge.b[2] - edge.a[2];
  const dLen = Math.hypot(dx, dy, dz) || 1;
  const tangent: [number, number, number] = [dx / dLen, dy / dLen, dz / dLen];

  const normals = edge.faces
    .map(fi => body.mesh.faces[fi]?.normal)
    .filter((n): n is [number, number, number] => !!n);
  let nx = 0, ny = 0, nz = 0;
  for (const n of normals) { nx += n[0]; ny += n[1]; nz += n[2]; }
  const nLen = Math.hypot(nx, ny, nz);
  const normal: [number, number, number] = nLen > 1e-6
    ? [nx / nLen, ny / nLen, nz / nLen]
    : [0, 0, 1];

  // In-plane direction perpendicular to edge tangent inside the primary adjacent face (slide axis).
  const n0 = normals[0] ?? normal;
  let sx = n0[1] * tangent[2] - n0[2] * tangent[1];
  let sy = n0[2] * tangent[0] - n0[0] * tangent[2];
  let sz = n0[0] * tangent[1] - n0[1] * tangent[0];
  const sLen = Math.hypot(sx, sy, sz);
  if (sLen > 1e-6) {
    sx /= sLen; sy /= sLen; sz /= sLen;
  } else {
    sx = 1; sy = 0; sz = 0;
  }
  const slideDir: [number, number, number] = [sx, sy, sz];
  return { mid, tangent, normal, slideDir };
}

const OK = { ok: true as const };
const NO_SELECTION = { ok: false as const, reason: SELECT_REASON };

const DIRECT_MOVE_EDGE_MODE_OPTIONS = [
  { value: 'translate', label: 'Translate' },
  { value: 'slide', label: 'Slide' },
  { value: 'tilt', label: 'Tilt' },
] as const;

const DIRECT_MOVE_EDGE_PROPAGATION_OPTIONS = [
  { value: 'none', label: 'Selected edges only' },
  { value: 'tangent-chain', label: 'Tangent chain' },
  { value: 'face-loop', label: 'Face loop' },
] as const;

const DIRECT_MOVE_EDGE_REBLEND_OPTIONS = [
  { value: 'no', label: 'Off' },
  { value: 'yes', label: 'Auto-reblend fillets/chamfers' },
] as const;

const DIRECT_MOVE_EDGE_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Mode', kind: 'choice', options: DIRECT_MOVE_EDGE_MODE_OPTIONS },
  { key: 'dx', label: 'Offset X', kind: 'mm', step: 1, when: v => !v.mode || v.mode === 'translate' },
  { key: 'dy', label: 'Offset Y', kind: 'mm', step: 1, when: v => !v.mode || v.mode === 'translate' },
  { key: 'dz', label: 'Offset Z', kind: 'mm', step: 1, when: v => !v.mode || v.mode === 'translate' },
  { key: 'distance', label: 'Slide distance', kind: 'mm', step: 1, when: v => v.mode === 'slide' },
  { key: 'angle', label: 'Tilt angle', kind: 'deg', min: -85, max: 85, step: 1, when: v => v.mode === 'tilt' },
  { key: 'propagation', label: 'Propagation', kind: 'choice', options: DIRECT_MOVE_EDGE_PROPAGATION_OPTIONS },
  { key: 'autoReblend', label: 'Auto-reblend', kind: 'choice', options: DIRECT_MOVE_EDGE_REBLEND_OPTIONS },
];

export const directMoveEdgeCommand: Command = {
  id: 'direct-move-edge',
  label: 'Move edge',
  icon: 'cad-offset-face',
  group: 'modify',
  hint: 'Directly translate, slide, or tilt selected edges (including Split Line edges) on a solid body.',
  keywords: 'move edge direct edit slide tilt ridge roof split line deform translate drag',
  available: ctx => selectedEdges(ctx) ? OK : NO_SELECTION,
  fields: () => DIRECT_MOVE_EDGE_FIELDS,
  defaults: ctx => {
    const picked = selectedEdges(ctx);
    const frame = picked ? edgeFrame(picked.body, picked.displayEdges[0]) : null;
    const n = frame?.normal ?? [0, 0, 1];
    const r = (x: number) => Math.abs(x) < 1e-4 ? 0 : +x.toFixed(2);
    return {
      mode: 'translate',
      dx: r(n[0] * 5),
      dy: r(n[1] * 5),
      dz: r(n[2] * 5),
      distance: 5,
      angle: 15,
      propagation: 'none',
      autoReblend: 'no',
    };
  },
  steps: ctx => {
    const picked = selectedEdges(ctx);
    return [{
      label: 'Edges',
      text: picked ? picked.names.join(', ') : 'Pick one or more edges on a solid body',
      done: !!picked,
    }];
  },
  handles: (ctx, v): HandleSpec[] => {
    const picked = selectedEdges(ctx);
    if (!picked) return [];
    const { mid, tangent, normal, slideDir } = edgeFrame(picked.body, picked.displayEdges[0]);
    if (v.mode === 'slide') {
      const d = Number(v.distance ?? 0);
      return [{
        key: 'distance',
        at: [mid[0] + slideDir[0] * d, mid[1] + slideDir[1] * d, mid[2] + slideDir[2] * d],
        dir: slideDir,
        step: 1,
      }];
    }
    if (v.mode === 'tilt') {
      const { min, max } = picked.body.mesh.bounds;
      const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      const rad = Math.max(8, Math.min(24, span * 0.35));
      const from: [number, number, number] = [
        mid[0] + normal[0] * rad,
        mid[1] + normal[1] * rad,
        mid[2] + normal[2] * rad,
      ];
      return [{ key: 'angle', at: from, dir: tangent, min: -85, max: 85, step: 1, arc: { centre: mid, axis: tangent, from } }];
    }
    const dx = Number(v.dx ?? 0), dy = Number(v.dy ?? 0), dz = Number(v.dz ?? 0);
    const at: [number, number, number] = [mid[0] + dx, mid[1] + dy, mid[2] + dz];
    return [
      { key: 'dx', at, dir: [1, 0, 0], step: 1 },
      { key: 'dy', at, dir: [0, 1, 0], step: 1 },
      { key: 'dz', at, dir: [0, 0, 1], step: 1 },
    ];
  },
  build: (ctx, v) => {
    const picked = selectedEdges(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', SELECT_REASON);
    const propagation: DirectMoveEdgeNode['propagation'] = v.propagation === 'tangent-chain'
      ? 'tangent-chain'
      : v.propagation === 'face-loop'
        ? 'face-loop'
        : undefined;
    const autoReblend = v.autoReblend === 'yes' ? true : undefined;
    const common = {
      parent: refOf(picked.body),
      edges: picked.names,
      ...(propagation ? { propagation } : {}),
      ...(autoReblend ? { autoReblend: true } : {}),
    };

    if (v.mode === 'slide') {
      const distance = Number(v.distance);
      if (!Number.isFinite(distance) || distance === 0) {
        throw refusal('VALUE', 'Move edge slide requires a finite nonzero distance in mm.');
      }
      const { slideDir } = edgeFrame(picked.body, picked.displayEdges[0]);
      const node: DirectMoveEdgeNode = {
        kind: 'direct-move-edge',
        ...common,
        mode: 'slide',
        distance,
        along: slideDir,
      };
      return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
    }

    if (v.mode === 'tilt') {
      const angle = Number(v.angle);
      if (!Number.isFinite(angle) || angle === 0) {
        throw refusal('VALUE', 'Move edge tilt requires a finite nonzero angle in degrees.');
      }
      const node: DirectMoveEdgeNode = {
        kind: 'direct-move-edge',
        ...common,
        mode: 'tilt',
        angle,
      };
      return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
    }

    const offset: [number, number, number] = [Number(v.dx ?? 0), Number(v.dy ?? 0), Number(v.dz ?? 0)];
    if (offset.some(x => !Number.isFinite(x)) || Math.hypot(...offset) <= 1e-12) {
      throw refusal('VALUE', 'Move edge translate requires a finite nonzero [dx, dy, dz] offset.');
    }
    const node: DirectMoveEdgeNode = {
      kind: 'direct-move-edge',
      ...common,
      mode: 'translate',
      offset,
    };
    return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
  },
};
