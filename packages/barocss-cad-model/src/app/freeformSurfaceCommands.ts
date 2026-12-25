// Interactive commands for #1194 Freeform Surface completion tools:
// surface-patch, ruled-surface, trim-surface, extend-surface, boundary-fill.
import { withNode } from '../doc/graph';
import {
  surfacePatchNodeProblem, surfaceExtrudeNodeProblem, surfaceRevolveNodeProblem, surfaceLoftNodeProblem, surfaceSweepNodeProblem, offsetSurfaceNodeProblem, ruledSurfaceNodeProblem, trimSurfaceNodeProblem,
  extendSurfaceNodeProblem, capSurfaceNodeProblem, reverseSurfaceNodeProblem, unstitchSurfaceNodeProblem, untrimSurfaceNodeProblem, boundaryFillNodeProblem,
} from '../doc/validate';
import type { Axis, BoundaryFillToolNode, ModelNode, SketchNode, StudioDoc, SurfacePatchSide } from '../doc/types';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import { sketchEdgeSelectionMidpoint, type SketchEdgeSource } from '../engine/sketchEdgeExtract';
import type { BodyResult } from '../engine/evaluate';
import { toWorld } from '../sketch/plane';
import { planeOf, profileMiddle } from './profiles';
import { extrudeProfile } from './profileCommands';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';

const OK = { ok: true as const };
const no = (reason: string) => ({ ok: false as const, reason });
const NO_SURFACE_PATCH = no('Select a closed loop of 2 or more edges, a face loop, or a closed 2D sketch to patch.');
const NO_SURFACE_EXTRUDE_MULTI = no('Select one open or closed sketch (or one planar face) for Extrude surface.');
const NO_SURFACE_SKETCH_OR_FACE = no('Finish an open or closed sketch (or pick a planar face) first.');
const NO_SURFACE_REVOLVE_MULTI = no('Select one open or closed sketch for Revolve surface.');
const NO_RAIL_REVOLVE = no('Select two sketches (Shift-click: Profile, then Rail) for Rail revolve.');
const NO_SURFACE_LOFT = no('Select two or more open or closed sketches (Shift-click) for Loft surface.');
const NO_SURFACE_SWEEP = no('Select two sketches (Shift-click: Profile, then Path) for Sweep surface.');
const NO_OFFSET_SURFACE_FACES = no('Select one or more faces on a body to copy or offset as a surface.');
const NO_OFFSET_SURFACE_ONE_BODY = no('Select faces from one body for Offset surface.');
const NO_BODY_UNAVAILABLE = no('Selected body is unavailable.');
const NO_PERSISTENT_FACE_NAMES = no('Selected faces do not carry persistent face names.');
const NO_RULED_SURFACE = no('Select 1 or more edges on a single body for the ruled surface.');
const NO_TRIM_SURFACE = no('Select a sheet body to trim (optionally plus a cutting body).');
const NO_EXTEND_SURFACE = no('Select an open sheet body or its boundary edges.');
const NO_BOUNDARY_FILL = no('Select 1 or more sheets/solids (with a cap plane, or 2+ intersecting bodies) to enclose a solid.');
const NO_SPLIT_FACE_ONE = no('Select one face to split.');
const NO_SPLIT_FACE_STABLE = no('Select one single face with a stable name.');
const NO_CAP_SURFACE = no('Select an open sheet surface body to cap its planar openings.');
const NO_REVERSE_SURFACE = no('Select an open sheet surface body to flip its normal orientation.');
const NO_UNSTITCH_SURFACE = no('Select a solid or multi-face surface body (2+ faces), or pick faces on one body to detach.');
const NO_UNTRIM_SURFACE = no('Select an open sheet surface body, or pick one or more faces to untrim.');

const EMPTY_FIELDS: readonly Field[] = [];
const EMPTY_DEFAULTS: Values = {};
const SURFACE_PATCH_DEFAULTS: Values = { continuity: 'G1', bulge: 0 };
const SURFACE_EXTRUDE_DEFAULTS: Values = { distance: 20, direction: 'one', distance2: 10, draftAngle: 0, flip: 'normal', axis: 'auto' };
const SURFACE_REVOLVE_DEFAULTS: Values = { axis: 'y', axisOffset: 0, direction: 'one', angle: 360, angle2: 90, flip: 'normal' };
const RAIL_REVOLVE_DEFAULTS: Values = { order: 'ab', axis: 'y', axisOffset: 0, scaleMode: 'radial-proportional', capEnds: 'yes', solid: 'yes' };
const RAIL_REVOLVE_TRAILING_FIELDS: readonly Field[] = [
  { key: 'axis', label: 'Axis', kind: 'choice', options: [{ value: 'y', label: 'Sketch Y' }, { value: 'x', label: 'Sketch X' }] },
  { key: 'axisOffset', label: 'Axis offset', kind: 'mm', step: 1 },
  {
    key: 'scaleMode',
    label: 'Scale mode',
    kind: 'choice',
    options: [
      { value: 'radial-proportional', label: 'Radial proportional' },
      { value: 'rigid-offset', label: 'Rigid offset' },
    ],
  },
  {
    key: 'capEnds',
    label: 'Cap ends',
    kind: 'choice',
    options: [
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No (open)' },
    ],
  },
  {
    key: 'solid',
    label: 'Output',
    kind: 'choice',
    options: [
      { value: 'yes', label: 'Solid body' },
      { value: 'no', label: 'Sheet surface' },
    ],
  },
];
const SURFACE_LOFT_DEFAULTS: Values = { smooth: 'smooth', closed: 'open' };
const SURFACE_SWEEP_DEFAULTS: Values = { order: 'ab', orientation: 'perpendicular', twistAngle: 0, endScale: 1 };
const OFFSET_SURFACE_DEFAULTS: Values = { distance: 5, flip: 'normal' };
const RULED_SURFACE_DEFAULTS: Values = { directionMode: 'normal', dx: 0, dy: 0, dz: 1, length: 12, draftAngle: 0, cornerMode: 'miter', flip: 'no' };
const EXTEND_SURFACE_DEFAULTS: Values = { mode: 'linear', distance: 10, side: 'u-max' };
const CAP_SURFACE_DEFAULTS: Values = { mode: 'solid' };
const SURFACE_PATCH_FIELDS: readonly Field[] = [
  { key: 'continuity', label: 'Continuity', kind: 'choice', options: [{ value: 'C0', label: 'C0 position' }, { value: 'G1', label: 'G1 tangent' }] },
  { key: 'bulge', label: 'Bulge', kind: 'number', min: -2, max: 2, step: 0.05 },
];
const SURFACE_EXTRUDE_FIELDS: readonly Field[] = [
  { key: 'distance', label: 'Distance', kind: 'mm', min: 0.1, max: 10000, step: 1 },
  {
    key: 'direction',
    label: 'Extent',
    kind: 'choice',
    options: [
      { value: 'one', label: 'One side' },
      { value: 'symmetric', label: 'Symmetric' },
      { value: 'two', label: 'Two sides' },
    ],
  },
  { key: 'distance2', label: 'Second side', kind: 'mm', min: 0.1, max: 10000, step: 1, when: (v: Values) => v.direction === 'two' },
  { key: 'draftAngle', label: 'Draft angle', kind: 'deg', min: -45, max: 45, step: 1 },
  {
    key: 'flip',
    label: 'Direction',
    kind: 'choice',
    options: [
      { value: 'normal', label: 'Along normal' },
      { value: 'flip', label: 'Flipped' },
    ],
    when: (v: Values) => (v.direction ?? 'one') === 'one',
  },
];
const SURFACE_EXTRUDE_EDGE_AXIS_FIELD: Field = {
  key: 'axis',
  label: 'Extrude axis',
  kind: 'choice',
  options: [
    { value: 'auto', label: 'Auto (face normal)' },
    { value: 'x', label: '+X' },
    { value: 'y', label: '+Y' },
    { value: 'z', label: '+Z' },
  ],
};
const SURFACE_EXTRUDE_EDGE_FIELDS: readonly Field[] = [
  SURFACE_EXTRUDE_EDGE_AXIS_FIELD,
  ...SURFACE_EXTRUDE_FIELDS,
];
const OFFSET_SURFACE_FIELDS: readonly Field[] = [
  { key: 'distance', label: 'Distance', kind: 'mm', min: -1000, max: 1000, step: 0.5 },
  {
    key: 'flip',
    label: 'Direction',
    kind: 'choice',
    options: [
      { value: 'normal', label: 'Outward normal' },
      { value: 'flip', label: 'Flipped (inward)' },
    ],
  },
];
const RULED_SURFACE_FIELDS: readonly Field[] = [
  { key: 'directionMode', label: 'Direction', kind: 'choice', options: [
    { value: 'normal', label: 'Normal' },
    { value: 'tangent', label: 'Tangent' },
    { value: 'direction', label: 'Direction vector' },
  ] },
  { key: 'dx', label: 'Dir X', kind: 'number', step: 0.1, when: v => v.directionMode === 'direction' },
  { key: 'dy', label: 'Dir Y', kind: 'number', step: 0.1, when: v => v.directionMode === 'direction' },
  { key: 'dz', label: 'Dir Z', kind: 'number', step: 0.1, when: v => v.directionMode === 'direction' },
  { key: 'length', label: 'Length', kind: 'mm', min: 0.1 },
  { key: 'draftAngle', label: 'Draft', kind: 'deg', min: -85, max: 85, step: 1 },
  { key: 'cornerMode', label: 'Corners', kind: 'choice', options: [{ value: 'miter', label: 'Miter' }, { value: 'split', label: 'Split' }] },
  { key: 'flip', label: 'Flip direction', kind: 'choice', options: [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }] },
];
const TRIM_SURFACE_FIELDS: readonly Field[] = [
  { key: 'keep', label: 'Keep side', kind: 'choice', options: [
    { value: 'positive', label: 'Positive (+normal)' },
    { value: 'negative', label: 'Negative (-normal)' },
    { value: 'outside', label: 'Outside tool' },
    { value: 'inside', label: 'Inside tool' },
    { value: 'both', label: 'Keep both split regions' },
  ] },
  { key: 'axis', label: 'Plane normal (when 1 body)', kind: 'choice', options: [
    { value: 'z', label: 'Z plane' },
    { value: 'x', label: 'X plane' },
    { value: 'y', label: 'Y plane' },
    { value: 'custom', label: 'Custom vector' },
  ] },
  { key: 'nx', label: 'Normal X', kind: 'number', step: 0.1, when: v => v.axis === 'custom' },
  { key: 'ny', label: 'Normal Y', kind: 'number', step: 0.1, when: v => v.axis === 'custom' },
  { key: 'nz', label: 'Normal Z', kind: 'number', step: 0.1, when: v => v.axis === 'custom' },
  { key: 'offset', label: 'Plane offset', kind: 'mm' },
];
const EXTEND_SURFACE_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Mode', kind: 'choice', options: [{ value: 'natural', label: 'Natural (G2 curved)' }, { value: 'linear', label: 'Linear (G1 tangent)' }] },
  { key: 'distance', label: 'Distance', kind: 'mm', min: 0.1 },
  { key: 'side', label: 'Boundary side (if no edges)', kind: 'choice', options: [
    { value: 'u-max', label: 'U max' }, { value: 'u-min', label: 'U min' },
    { value: 'v-max', label: 'V max' }, { value: 'v-min', label: 'V min' },
  ] },
];
const BOUNDARY_FILL_FIELDS: readonly Field[] = [
  { key: 'select', label: 'Cells', kind: 'choice', options: [
    { value: 'largest', label: 'Largest enclosed cell' },
    { value: 'outer-added', label: 'Added outer cells' },
    { value: 'all', label: 'All enclosed cells' },
  ] },
  { key: 'capPlane', label: 'Cap plane', kind: 'choice', options: [
    { value: 'none', label: 'None (bodies only)' },
    { value: 'z', label: 'Z plane' },
    { value: 'x', label: 'X plane' },
    { value: 'y', label: 'Y plane' },
  ] },
  { key: 'planeOffset', label: 'Plane offset', kind: 'mm', step: 1, when: v => v.capPlane !== 'none' },
  { key: 'consume', label: 'Consume source tools', kind: 'choice', options: [{ value: 'no', label: 'Keep tools' }, { value: 'yes', label: 'Consume tools' }] },
];
const CAP_SURFACE_FIELDS: readonly Field[] = [
  {
    key: 'mode',
    label: 'Result',
    kind: 'choice',
    options: [
      { value: 'solid', label: 'Solid (close volume)' },
      { value: 'sheet', label: 'Sheet (keep surface)' },
    ],
  },
];

function sheetBounds(sheet: BodyResult): { min: [number, number, number]; max: [number, number, number]; center: [number, number, number] } | null {
  const pos = sheet.mesh.positions;
  if (!pos || pos.length < 3) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
  };
}

function collectSidesFromSelection(ctx: Ctx): SurfacePatchSide[] {
  const byBody = new Map<number, Set<string>>();
  for (const e of ctx.selection.edges) {
    const body = ctx.bodies[e.body];
    const edge = body?.mesh.edges[e.edge];
    if (!body || !edge?.names.length) continue;
    let set = byBody.get(e.body);
    if (!set) byBody.set(e.body, set = new Set());
    for (const n of edge.names) set.add(n);
  }
  if (!byBody.size && ctx.selection.faces.length) {
    for (const f of ctx.selection.faces) {
      const body = ctx.bodies[f.body];
      const faceIdx = body?.mesh.faces[f.face]?.index ?? f.face;
      if (!body) continue;
      let set = byBody.get(f.body);
      if (!set) byBody.set(f.body, set = new Set());
      for (const e of body.mesh.edges) {
        if (e.faces[0] === faceIdx || e.faces[1] === faceIdx) {
          for (const n of e.names) set.add(n);
        }
      }
    }
  }
  const sides: SurfacePatchSide[] = [];
  for (const [bi, names] of byBody) {
    const body = ctx.bodies[bi];
    if (!body || !names.size) continue;
    sides.push({ parent: refOf(body), edges: [...names] });
  }
  return sides;
}

function isSheetBody(b: BodyResult | undefined): b is BodyResult {
  return !!b && b.topology?.kind === 'sheet';
}

function selectedBodyList(ctx: Ctx): BodyResult[] {
  const seen = new Set<number>();
  const out: BodyResult[] = [];
  for (const bi of ctx.selection.bodies) {
    if (!seen.has(bi) && ctx.bodies[bi]) { seen.add(bi); out.push(ctx.bodies[bi]); }
  }
  for (const f of ctx.selection.faces) {
    if (!seen.has(f.body) && ctx.bodies[f.body]) { seen.add(f.body); out.push(ctx.bodies[f.body]); }
  }
  for (const e of ctx.selection.edges) {
    if (!seen.has(e.body) && ctx.bodies[e.body]) { seen.add(e.body); out.push(ctx.bodies[e.body]); }
  }
  return out;
}

function selectedClosedSketchForPatch(ctx: Ctx): { index: number; node: SketchNode | Extract<ModelNode, { kind: 'driven-sketch' }> } | null {
  const isClosed2d = (n: ModelNode | undefined): n is SketchNode | Extract<ModelNode, { kind: 'driven-sketch' }> => {
    if (!n || (n.kind !== 'sketch' && n.kind !== 'driven-sketch')) return false;
    if (n.kind === 'sketch' && 'closed' in n && n.closed === false) return false;
    return true;
  };
  const pr = ctx.selection.profileRegions;
  if (pr && typeof pr.sketch === 'number' && isClosed2d(ctx.doc.nodes[pr.sketch])) {
    return { index: pr.sketch, node: ctx.doc.nodes[pr.sketch] as SketchNode | Extract<ModelNode, { kind: 'driven-sketch' }> };
  }
  const sks = ctx.selection.sketches;
  if (sks && sks.length === 1 && isClosed2d(ctx.doc.nodes[sks[0]])) {
    return { index: sks[0], node: ctx.doc.nodes[sks[0]] as SketchNode | Extract<ModelNode, { kind: 'driven-sketch' }> };
  }
  return null;
}

export const surfacePatchCommand: Command = {
  id: 'surface-patch',
  label: 'Surface patch',
  icon: 'cad-surface-patch',
  group: 'create',
  hint: 'Fill a closed 3D edge loop or closed 2D sketch with a C0 or G1 smooth surface patch.',
  keywords: 'patch n-sided fill c0 g1 surface sheet sketch planar',
  available: ctx => {
    const sides = collectSidesFromSelection(ctx);
    if (sides.reduce((s, x) => s + x.edges.length, 0) >= 2) return OK;
    if (selectedClosedSketchForPatch(ctx)) return OK;
    return NO_SURFACE_PATCH;
  },
  fields: () => SURFACE_PATCH_FIELDS,
  defaults: () => SURFACE_PATCH_DEFAULTS,
  handles(ctx, values: Values): HandleSpec[] {
    const bulge = Number(values.bulge ?? 0);
    if (!Number.isFinite(bulge)) return [];
    let cx = 0, cy = 0, cz = 0, count = 0;
    let rawDir: [number, number, number] | null = null;
    for (const eSel of ctx.selection.edges) {
      const body = ctx.bodies[eSel.body];
      const edge = body?.mesh.edges[eSel.edge];
      if (!body || !edge) continue;
      cx += (edge.a[0] + edge.b[0]) * 0.5;
      cy += (edge.a[1] + edge.b[1]) * 0.5;
      cz += (edge.a[2] + edge.b[2]) * 0.5;
      count++;
      if (!rawDir) {
        const adj = edge.faces
          .map(fi => (fi >= 0 ? body.mesh.faces[fi] : undefined))
          .filter((f): f is NonNullable<typeof f> => !!f && Math.hypot(f.normal[0], f.normal[1], f.normal[2]) > 1e-6);
        const bestFace = adj.find(f => f.kind === 'plane') ?? adj[0];
        if (bestFace) rawDir = [bestFace.normal[0], bestFace.normal[1], bestFace.normal[2]];
        else if (edge.nativeCircle) rawDir = [...edge.nativeCircle.normal];
      }
    }
    if (count === 0 && ctx.selection.faces.length) {
      const fSel = ctx.selection.faces[0];
      const face = ctx.bodies[fSel.body]?.mesh.faces[fSel.face];
      if (face) {
        cx = face.centroid[0]; cy = face.centroid[1]; cz = face.centroid[2];
        count = 1;
        if (Math.hypot(face.normal[0], face.normal[1], face.normal[2]) > 1e-6) {
          rawDir = [face.normal[0], face.normal[1], face.normal[2]];
        }
      }
    }
    if (count === 0) return [];
    const c: [number, number, number] = [cx / count, cy / count, cz / count];
    const dirVec = rawDir ?? [0, 0, 1];
    const nLen = Math.hypot(dirVec[0], dirVec[1], dirVec[2]);
    const dir: [number, number, number] = nLen > 1e-6
      ? [dirVec[0] / nLen, dirVec[1] / nLen, dirVec[2] / nLen]
      : [0, 0, 1];
    // 10 mm of mouse drag along the patch normal corresponds to +1.0 bulge.
    const offset = bulge * 10;
    return [{
      key: 'bulge',
      at: [c[0] + dir[0] * offset, c[1] + dir[1] * offset, c[2] + dir[2] * offset],
      dir,
      scale: 0.1,
      min: -2,
      max: 2,
      step: 0.05,
      unit: '',
    }];
  },
  build(ctx, values: Values) {
    const sides = collectSidesFromSelection(ctx);
    const continuity = values.continuity === 'C0' ? 'C0' : 'G1';
    const bulge = Number(values.bulge ?? 0);
    const closedSketch = sides.reduce((s, x) => s + x.edges.length, 0) >= 2 ? null : selectedClosedSketchForPatch(ctx);
    const node: Extract<ModelNode, { kind: 'surface-patch' }> = closedSketch
      ? {
          kind: 'surface-patch',
          version: 1,
          sketch: closedSketch.index,
          continuity,
          ...(bulge !== 0 ? { bulge } : {}),
        }
      : {
          kind: 'surface-patch',
          version: 1,
          sides,
          continuity,
          ...(bulge !== 0 ? { bulge } : {}),
        };
    const problem = surfacePatchNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
    if (problem) throw refusal('VALUE', problem);
    return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
  },
};

function selectedSketchEdges(ctx: Ctx): { index: number; node: SketchNode; indices: number[] } | null {
  const se = ctx.selection.sketchEdges;
  if (!se || !Array.isArray(se.indices) || se.indices.length === 0) return null;
  const node = ctx.doc.nodes[se.sketch];
  if (!node || node.kind !== 'sketch') return null;
  return { index: se.sketch, node, indices: [...se.indices] };
}

function selected3dEdgesForSurfaceExtrude(ctx: Ctx): { side: SurfacePatchSide; body: BodyResult; edgeIndex: number } | null {
  if (ctx.selection.edges.length === 0) return null;
  const sides = collectSidesFromSelection(ctx);
  if (sides.length !== 1 || sides[0].edges.length === 0) return null;
  const eSel = ctx.selection.edges[0];
  const body = ctx.bodies[eSel.body];
  if (!body) return null;
  return { side: sides[0], body, edgeIndex: eSel.edge };
}

function edgeExtrudeDirection(body: BodyResult, edgeIndex: number, axisChoice: unknown): [number, number, number] {
  if (axisChoice === 'x') return [1, 0, 0];
  if (axisChoice === 'y') return [0, 1, 0];
  if (axisChoice === 'z') return [0, 0, 1];
  const edge = body.mesh.edges[edgeIndex] ?? body.mesh.edges[0];
  if (!edge) return [0, 0, 1];
  const validAdj = edge.faces
    .map(fi => (fi >= 0 ? body.mesh.faces[fi] : undefined))
    .filter((f): f is NonNullable<typeof f> => !!f && Math.hypot(f.normal[0], f.normal[1], f.normal[2]) > 1e-6);
  const face = validAdj.find(f => f.kind === 'plane') ?? validAdj[0];
  const raw: [number, number, number] = face
    ? [face.normal[0], face.normal[1], face.normal[2]]
    : edge.nativeCircle
      ? [...edge.nativeCircle.normal]
      : [0, 0, 1];
  const len = Math.hypot(raw[0], raw[1], raw[2]);
  return len > 1e-6 ? [raw[0] / len, raw[1] / len, raw[2] / len] : [0, 0, 1];
}

export const surfaceExtrudeCommand: Command = {
  id: 'surface-extrude',
  label: 'Extrude surface',
  icon: 'cad-surface-extrude',
  group: 'create',
  hint: 'Extrude a closed/open sketch, selected sketch edge(s), planar face boundary, or 3D body edge(s) into an open zero-thickness sheet surface.',
  keywords: 'extrude surface sheet open hollow tube shroud shell wall sketch edge draft symmetric',
  available: ctx => {
    if (selectedSketchEdges(ctx)) return OK;
    if (selected3dEdgesForSurfaceExtrude(ctx)) return OK;
    const p = extrudeProfile(ctx);
    if (p) return OK;
    if ((ctx.selection.sketches?.length ?? 0) > 1) {
      return NO_SURFACE_EXTRUDE_MULTI;
    }
    return NO_SURFACE_SKETCH_OR_FACE;
  },
  steps(ctx) {
    const se = selectedSketchEdges(ctx);
    if (se) {
      return [{
        label: 'Profile',
        text: `Sketch ${se.index + 1} (${se.indices.length} ${se.indices.length === 1 ? 'edge' : 'edges'})`,
        done: true,
      }];
    }
    const e3d = selected3dEdgesForSurfaceExtrude(ctx);
    if (e3d) {
      return [{
        label: 'Edges',
        text: `${e3d.side.edges.length} 3D ${e3d.side.edges.length === 1 ? 'edge' : 'edges'}`,
        done: true,
      }];
    }
    const p = extrudeProfile(ctx);
    return [{
      label: 'Profile',
      text: p ? (p.fresh ? '1 planar face boundary' : `Sketch ${p.index + 1}`) : 'Pick a sketch, sketch edge(s), planar face, or 3D edge(s)',
      done: !!p,
    }];
  },
  fields: ctx => (selected3dEdgesForSurfaceExtrude(ctx) && !selectedSketchEdges(ctx) ? SURFACE_EXTRUDE_EDGE_FIELDS : SURFACE_EXTRUDE_FIELDS),
  defaults: () => SURFACE_EXTRUDE_DEFAULTS,
  handles(ctx, values: Values): HandleSpec[] {
    const dist = Number(values.distance ?? 20);
    if (!Number.isFinite(dist) || !(dist > 0)) return [];
    const mode = values.direction === 'symmetric' || values.direction === 'two' ? values.direction : 'one';
    const se = selectedSketchEdges(ctx);
    const e3d = !se ? selected3dEdgesForSurfaceExtrude(ctx) : null;

    let base: [number, number, number];
    let nx: number, ny: number, nz: number;

    if (e3d) {
      const edge = e3d.body.mesh.edges[e3d.edgeIndex] ?? e3d.body.mesh.edges[0];
      if (!edge) return [];
      base = [(edge.a[0] + edge.b[0]) / 2, (edge.a[1] + edge.b[1]) / 2, (edge.a[2] + edge.b[2]) / 2];
      [nx, ny, nz] = edgeExtrudeDirection(e3d.body, e3d.edgeIndex, values.axis);
    } else {
      const p = se ? { index: se.index, node: se.node, fresh: false } : extrudeProfile(ctx);
      if (!p) return [];
      const plane = planeOf(p.node);
      const nLen = Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]);
      if (nLen <= 1e-6) return [];
      nx = plane.normal[0] / nLen;
      ny = plane.normal[1] / nLen;
      nz = plane.normal[2] / nLen;
      const mid2 = se
        ? sketchEdgeSelectionMidpoint(se.node as SketchEdgeSource, se.indices, ctx.doc.parameters)
        : profileMiddle(p.node);
      base = toWorld(plane, mid2);
    }

    if (mode === 'one') {
      const sign = values.flip === 'flip' ? -1 : 1;
      const dir: [number, number, number] = [nx * sign, ny * sign, nz * sign];
      return [{
        key: 'distance',
        at: [base[0] + dir[0] * dist, base[1] + dir[1] * dist, base[2] + dir[2] * dist],
        dir,
        min: 0.1,
        max: 10000,
        step: 1,
        unit: 'mm',
        flipOnZero: { key: 'flip', normal: 'normal', flipped: 'flip', minAbs: 0.1 },
      }];
    }
    if (mode === 'symmetric') {
      const half = dist / 2;
      return [{
        key: 'distance',
        at: [base[0] + nx * half, base[1] + ny * half, base[2] + nz * half],
        dir: [nx, ny, nz],
        scale: 2,
        min: 0.1,
        max: 10000,
        step: 1,
        unit: 'mm',
      }];
    }
    const dist2 = Number(values.distance2 ?? 10);
    const out: HandleSpec[] = [{
      key: 'distance',
      at: [base[0] + nx * dist, base[1] + ny * dist, base[2] + nz * dist],
      dir: [nx, ny, nz],
      min: 0.1,
      max: 10000,
      step: 1,
      unit: 'mm',
    }];
    if (Number.isFinite(dist2) && dist2 > 0) {
      out.push({
        key: 'distance2',
        at: [base[0] - nx * dist2, base[1] - ny * dist2, base[2] - nz * dist2],
        dir: [-nx, -ny, -nz],
        min: 0.1,
        max: 10000,
        step: 1,
        unit: 'mm',
      });
    }
    return out;
  },
  build(ctx, values: Values) {
    const distance = Number(values.distance ?? 20);
    const direction = values.direction === 'symmetric' || values.direction === 'two' ? values.direction : 'one';
    const distance2 = Number(values.distance2 ?? 10);
    const draftAngle = Number(values.draftAngle ?? 0);
    const flip = direction === 'one' && values.flip === 'flip';

    const se = selectedSketchEdges(ctx);
    if (se) {
      const node: Extract<ModelNode, { kind: 'surface-extrude' }> = {
        kind: 'surface-extrude',
        version: 1,
        sketch: se.index,
        edgeIndices: [...se.indices],
        distance,
        ...(direction !== 'one' ? { direction } : {}),
        ...(direction === 'two' ? { distance2 } : {}),
        ...(draftAngle !== 0 ? { draftAngle } : {}),
        ...(flip ? { flip: true } : {}),
      };
      const problem = surfaceExtrudeNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
      if (problem) throw refusal('VALUE', problem);
      return withNode(ctx.doc, node);
    }

    const e3d = selected3dEdgesForSurfaceExtrude(ctx);
    if (e3d) {
      const axisChoice = values.axis;
      const directionAxis: Axis | undefined = axisChoice === 'x' || axisChoice === 'y' || axisChoice === 'z'
        ? axisChoice
        : undefined;
      const node: Extract<ModelNode, { kind: 'surface-extrude' }> = {
        kind: 'surface-extrude',
        version: 1,
        parent: e3d.side.parent,
        edges: [...e3d.side.edges],
        ...(directionAxis ? { directionAxis } : {}),
        ...(e3d.side.face ? { referenceFace: e3d.side.face } : {}),
        distance,
        ...(direction !== 'one' ? { direction } : {}),
        ...(direction === 'two' ? { distance2 } : {}),
        ...(draftAngle !== 0 ? { draftAngle } : {}),
        ...(flip ? { flip: true } : {}),
      };
      const problem = surfaceExtrudeNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
      if (problem) throw refusal('VALUE', problem);
      return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
    }

    const p = extrudeProfile(ctx);
    if (!p) throw refusal('VALUE', 'Extrude surface: finish a sketch, select sketch edge(s), select a planar face, or pick 3D edge(s) first.');
    const docWithSketch = p.fresh ? withNode(ctx.doc, p.node) : ctx.doc;
    const sketchIndex = p.fresh ? docWithSketch.nodes.length - 1 : p.index;
    const node: Extract<ModelNode, { kind: 'surface-extrude' }> = {
      kind: 'surface-extrude',
      version: 1,
      sketch: sketchIndex,
      distance,
      ...(direction !== 'one' ? { direction } : {}),
      ...(direction === 'two' ? { distance2 } : {}),
      ...(draftAngle !== 0 ? { draftAngle } : {}),
      ...(flip ? { flip: true } : {}),
    };
    const problem = surfaceExtrudeNodeProblem(node, docWithSketch.nodes, docWithSketch.parameters);
    if (problem) throw refusal('VALUE', problem);
    return withNode(docWithSketch, node);
  },
};

export const surfaceRevolveCommand: Command = {
  id: 'surface-revolve',
  label: 'Revolve surface',
  icon: 'cad-surface-revolve',
  group: 'create',
  hint: 'Revolve an open or closed sketch about a sketch axis into a zero-thickness revolved sheet surface.',
  keywords: 'revolve surface lathe turn vase funnel dome shell open hollow torus symmetric',
  available: ctx => {
    const p = extrudeProfile(ctx);
    if (p) return OK;
    if ((ctx.selection.sketches?.length ?? 0) > 1) {
      return NO_SURFACE_REVOLVE_MULTI;
    }
    return NO_SURFACE_SKETCH_OR_FACE;
  },
  steps(ctx) {
    const p = extrudeProfile(ctx);
    return [{
      label: 'Profile',
      text: p ? (p.fresh ? '1 planar face boundary' : `Sketch ${p.index + 1}`) : 'Pick a sketch or planar face',
      done: !!p,
    }];
  },
  fields: (_ctx, values?: Values) => {
    const dir = String(values?.direction ?? 'one');
    const a2 = Number(values?.angle2 ?? 90);
    return [
      { key: 'axis', label: 'Axis', kind: 'choice', options: [{ value: 'y', label: 'Sketch Y' }, { value: 'x', label: 'Sketch X' }] },
      { key: 'axisOffset', label: 'Axis offset', kind: 'mm', step: 1 },
      {
        key: 'direction',
        label: 'Extent',
        kind: 'choice',
        options: [
          { value: 'one', label: 'One side' },
          { value: 'symmetric', label: 'Symmetric' },
          { value: 'two', label: 'Two sides' },
        ],
      },
      {
        key: 'angle',
        label: dir === 'symmetric' ? 'Total angle' : dir === 'two' ? 'Angle 1' : 'Angle',
        kind: 'deg',
        min: 1,
        max: dir === 'two' ? Math.max(1, 360 - (Number.isFinite(a2) ? a2 : 0)) : 360,
        step: 15,
      },
      {
        key: 'angle2',
        label: 'Angle 2',
        kind: 'deg',
        min: 1,
        max: 359,
        step: 15,
        when: (v: Values) => v.direction === 'two',
      },
      {
        key: 'flip',
        label: 'Direction',
        kind: 'choice',
        options: [
          { value: 'normal', label: 'Counter-clockwise' },
          { value: 'flip', label: 'Clockwise (flipped)' },
        ],
        when: (v: Values) => (v.direction ?? 'one') === 'one',
      },
    ];
  },
  defaults: () => SURFACE_REVOLVE_DEFAULTS,
  derive: (_ctx, v, changed) => {
    if (!changed.includes('direction')) return v;
    if (v.direction === 'two' && Number(v.angle) + Number(v.angle2 ?? 90) > 360) {
      return { ...v, angle: 180, angle2: 90 };
    }
    return v;
  },
  handles(ctx, values: Values): HandleSpec[] {
    const p = extrudeProfile(ctx);
    if (!p) return [];
    const plane = planeOf(p.node);
    const axisKey = values.axis === 'x' ? 'x' : 'y';
    const offset = Number(values.axisOffset ?? 0);
    if (!Number.isFinite(offset)) return [];
    const origin2: [number, number] = axisKey === 'y' ? [offset, 0] : [0, offset];
    const dir2: [number, number] = axisKey === 'y' ? [0, 1] : [1, 0];
    const mid2 = profileMiddle(p.node);
    // Project profile midpoint onto the 2D revolve axis to get the arc centre and radial arm
    const dx = mid2[0] - origin2[0], dy = mid2[1] - origin2[1];
    const along = dx * dir2[0] + dy * dir2[1];
    const centre2: [number, number] = [origin2[0] + along * dir2[0], origin2[1] + along * dir2[1]];
    const rx = mid2[0] - centre2[0], ry = mid2[1] - centre2[1];
    const rLen = Math.hypot(rx, ry);
    const armLen = Math.max(8, rLen > 1e-4 ? rLen : 15);
    const perp2: [number, number] = rLen > 1e-4 ? [rx / rLen, ry / rLen] : (axisKey === 'y' ? [1, 0] : [0, 1]);
    const from2: [number, number] = [centre2[0] + perp2[0] * armLen, centre2[1] + perp2[1] * armLen];

    const centre = toWorld(plane, centre2);
    const from = toWorld(plane, from2);
    const axisTip = toWorld(plane, [origin2[0] + dir2[0], origin2[1] + dir2[1]]);
    const axisOriginW = toWorld(plane, origin2);
    const rawAxis: [number, number, number] = [
      axisTip[0] - axisOriginW[0],
      axisTip[1] - axisOriginW[1],
      axisTip[2] - axisOriginW[2],
    ];
    const aLen = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
    if (aLen <= 1e-6) return [];
    const axisDir: [number, number, number] = [rawAxis[0] / aLen, rawAxis[1] / aLen, rawAxis[2] / aLen];

    const mode = values.direction === 'symmetric' || values.direction === 'two' ? values.direction : 'one';
    if (mode === 'one') {
      const sign = values.flip === 'flip' ? -1 : 1;
      const ax: [number, number, number] = [axisDir[0] * sign, axisDir[1] * sign, axisDir[2] * sign];
      return [{
        key: 'angle',
        at: from,
        dir: ax,
        min: 1,
        max: 360,
        step: 15,
        arc: { centre, axis: ax, from, worldPlane: true },
      }];
    }
    if (mode === 'symmetric') {
      return [{
        key: 'angle',
        at: from,
        dir: axisDir,
        scale: 2,
        min: 1,
        max: 360,
        step: 15,
        arc: { centre, axis: axisDir, from, worldPlane: true },
      }];
    }
    const negAx: [number, number, number] = [-axisDir[0], -axisDir[1], -axisDir[2]];
    return [
      {
        key: 'angle',
        at: from,
        dir: axisDir,
        min: 1,
        max: 359,
        step: 15,
        arc: { centre, axis: axisDir, from, worldPlane: true },
      },
      {
        key: 'angle2',
        at: from,
        dir: negAx,
        min: 1,
        max: 359,
        step: 15,
        arc: { centre, axis: negAx, from, worldPlane: true },
      },
    ];
  },
  build(ctx, values: Values) {
    const p = extrudeProfile(ctx);
    if (!p) throw refusal('VALUE', 'Revolve surface: finish a sketch or select a planar face first.');
    const docWithSketch = p.fresh ? withNode(ctx.doc, p.node) : ctx.doc;
    const sketchIndex = p.fresh ? docWithSketch.nodes.length - 1 : p.index;
    const axisKey: 'x' | 'y' = values.axis === 'x' ? 'x' : 'y';
    const offset = Number(values.axisOffset ?? 0);
    const origin: [number, number] = axisKey === 'y' ? [offset, 0] : [0, offset];
    const angle = Number(values.angle ?? 360);
    const direction = values.direction === 'symmetric' || values.direction === 'two' ? values.direction : 'one';
    const angle2 = Number(values.angle2 ?? 90);
    const flip = direction === 'one' && values.flip === 'flip';
    const node: Extract<ModelNode, { kind: 'surface-revolve' }> = {
      kind: 'surface-revolve',
      version: 1,
      sketch: sketchIndex,
      axis: { origin, direction: axisKey },
      angle,
      ...(direction !== 'one' ? { direction } : {}),
      ...(direction === 'two' ? { angle2 } : {}),
      ...(flip ? { flip: true } : {}),
    };
    const problem = surfaceRevolveNodeProblem(node, docWithSketch.nodes, docWithSketch.parameters);
    if (problem) throw refusal('VALUE', problem);
    return withNode(docWithSketch, node);
  },
};

export const railRevolveCommand: Command = {
  id: 'rail-revolve',
  label: 'Rail revolve',
  icon: 'cad-surface-revolve',
  group: 'create',
  hint: 'Revolve a profile sketch around an axis while modulating its radius along a second rail sketch (elliptical domes, faceted/scalloped vases, custom bottles).',
  keywords: 'rail revolve lathe turn profile guide curve elliptical dome vase bottle organic solid surface',
  available: ctx => (surfaceLoftSectionIndices(ctx).length === 2 ? OK : NO_RAIL_REVOLVE),
  steps(ctx) {
    const sks = surfaceLoftSectionIndices(ctx);
    return [
      { label: 'Profile', text: sks.length >= 1 ? `Sketch ${sks[0] + 1}` : 'Select profile sketch', done: sks.length >= 1 },
      { label: 'Rail', text: sks.length === 2 ? `Sketch ${sks[1] + 1}` : 'Shift-click rail sketch', done: sks.length === 2 },
    ];
  },
  fields: ctx => {
    const sks = surfaceLoftSectionIndices(ctx);
    const a = sks[0] !== undefined ? `Sketch ${sks[0] + 1}` : 'First';
    const b = sks[1] !== undefined ? `Sketch ${sks[1] + 1}` : 'Second';
    return [
      {
        key: 'order',
        label: 'Profile along rail',
        kind: 'choice',
        options: [
          { value: 'ab', label: `${a} around ${b}` },
          { value: 'ba', label: `${b} around ${a}` },
        ],
      },
      ...RAIL_REVOLVE_TRAILING_FIELDS,
    ];
  },
  defaults: () => RAIL_REVOLVE_DEFAULTS,
  build(ctx, values: Values) {
    const sks = surfaceLoftSectionIndices(ctx);
    if (sks.length !== 2) throw refusal('VALUE', 'Rail revolve: select exactly two sketches (Profile and Rail).');
    const swapped = values.order === 'ba';
    const profile = swapped ? sks[1] : sks[0];
    const rail = swapped ? sks[0] : sks[1];
    const axisKey: 'x' | 'y' = values.axis === 'x' ? 'x' : 'y';
    const offset = Number(values.axisOffset ?? 0);
    if (!Number.isFinite(offset)) throw refusal('VALUE', 'Rail revolve axis offset must be a finite number.');
    const origin: [number, number] = axisKey === 'y' ? [offset, 0] : [0, offset];
    const scaleMode = values.scaleMode === 'rigid-offset' ? 'rigid-offset' as const : 'radial-proportional' as const;
    const capEnds = values.capEnds !== 'no';
    const solid = values.solid !== 'no';
    const node: Extract<ModelNode, { kind: 'rail-revolve' }> = {
      kind: 'rail-revolve',
      version: 1,
      profile,
      rail,
      axis: { origin, direction: axisKey },
      ...(scaleMode === 'rigid-offset' ? { scaleMode } : {}),
      ...(!capEnds ? { capEnds: false } : {}),
      ...(!solid ? { solid: false } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function surfaceLoftSectionIndices(ctx: Ctx): number[] {
  const picked = ctx.selection.sketches ?? [];
  const validPicked = picked.filter(idx => {
    const n = ctx.doc.nodes[idx];
    return n && (n.kind === 'sketch' || n.kind === 'driven-sketch' || n.kind === 'fit-mesh-section');
  });
  return [...new Set(validPicked)];
}

const SURFACE_LOFT_FIELDS: readonly Field[] = [
  {
    key: 'smooth',
    label: 'Transition',
    kind: 'choice',
    options: [
      { value: 'ruled', label: 'Ruled (linear)' },
      { value: 'smooth', label: 'Smooth (cubic)' },
    ],
  },
  {
    key: 'closed',
    label: 'Closed loop',
    kind: 'choice',
    options: [
      { value: 'open', label: 'Open' },
      { value: 'closed', label: 'Closed ring' },
    ],
  },
];

const SURFACE_SWEEP_TRAILING_FIELDS: readonly Field[] = [
  {
    key: 'orientation',
    label: 'Orientation',
    kind: 'choice',
    options: [
      { value: 'perpendicular', label: 'Perpendicular (follow path)' },
      { value: 'parallel', label: 'Parallel (keep angle)' },
    ],
  },
  { key: 'twistAngle', label: 'Twist angle', kind: 'deg', min: -720, max: 720, step: 15 },
  { key: 'endScale', label: 'End scale', kind: 'ratio', min: 0.1, max: 5, step: 0.1 },
];

const SPLIT_FACE_METHOD_CURVE_FIRST = [
  { value: 'curve', label: 'Projected curve' },
  { value: 'pull', label: 'Parting / pull direction' },
] as const;

const SPLIT_FACE_METHOD_PULL_FIRST = [
  { value: 'pull', label: 'Parting / pull direction' },
  { value: 'curve', label: 'Projected curve' },
] as const;

const SPLIT_FACE_PULL_TRAILING_FIELDS: readonly Field[] = [
  {
    key: 'pullAxis',
    label: 'Pull axis',
    kind: 'choice',
    options: [
      { value: 'z', label: 'Z axis' },
      { value: 'x', label: 'X axis' },
      { value: 'y', label: 'Y axis' },
      { value: 'custom', label: 'Custom vector' },
    ],
    when: v => v.method !== 'curve',
  },
  { key: 'dx', label: 'Pull X', kind: 'mm', min: -100, max: 100, when: v => v.method !== 'curve' && v.pullAxis === 'custom' },
  { key: 'dy', label: 'Pull Y', kind: 'mm', min: -100, max: 100, when: v => v.method !== 'curve' && v.pullAxis === 'custom' },
  { key: 'dz', label: 'Pull Z', kind: 'mm', min: -100, max: 100, when: v => v.method !== 'curve' && v.pullAxis === 'custom' },
];

const SPLIT_FACE_CURVE_FIELDS: readonly Field[] = [
  { key: 'method', label: 'Split by', kind: 'choice', options: SPLIT_FACE_METHOD_CURVE_FIRST },
  ...SPLIT_FACE_PULL_TRAILING_FIELDS,
];

const SPLIT_FACE_PULL_FIELDS: readonly Field[] = [
  { key: 'method', label: 'Split by', kind: 'choice', options: SPLIT_FACE_METHOD_PULL_FIRST },
  ...SPLIT_FACE_PULL_TRAILING_FIELDS,
];

const SPLIT_FACE_CURVE_DEFAULTS: Values = { method: 'curve', pullAxis: 'z', dx: 0, dy: 0, dz: 1 };
const SPLIT_FACE_PULL_DEFAULTS: Values = { method: 'pull', pullAxis: 'z', dx: 0, dy: 0, dz: 1 };
const UNSTITCH_DEFAULTS_SELECTED: Values = { scope: 'selected' };
const UNSTITCH_DEFAULTS_ALL: Values = { scope: 'all' };

export const surfaceLoftCommand: Command = {
  id: 'surface-loft',
  label: 'Loft surface',
  icon: 'cad-surface-loft',
  group: 'create',
  hint: 'Loft an open sheet surface through two or more open or closed sketches (e.g., square-to-circle transitions or multi-rib skins).',
  keywords: 'loft surface skin blend transition multi section open closed duct wing hull',
  available: ctx => {
    const secs = surfaceLoftSectionIndices(ctx);
    return secs.length >= 2
      ? OK
      : NO_SURFACE_LOFT;
  },
  steps(ctx) {
    const secs = surfaceLoftSectionIndices(ctx);
    return [{
      label: 'Sections',
      text: secs.length >= 2 ? `${secs.length} sketches selected` : 'Shift-click 2 or more sketches',
      done: secs.length >= 2,
    }];
  },
  fields: ctx => (surfaceLoftSectionIndices(ctx).length < 3 ? EMPTY_FIELDS : SURFACE_LOFT_FIELDS),
  defaults: () => SURFACE_LOFT_DEFAULTS,
  build(ctx, values: Values) {
    const sections = surfaceLoftSectionIndices(ctx);
    if (sections.length < 2) throw refusal('VALUE', 'Loft surface: select at least two sketches.');
    const smooth = sections.length >= 3 && values.smooth === 'smooth';
    const closed = sections.length >= 3 && values.closed === 'closed';
    const node: Extract<ModelNode, { kind: 'surface-loft' }> = {
      kind: 'surface-loft',
      version: 1,
      sections,
      ...(smooth ? { smooth: true } : {}),
      ...(closed ? { closed: true } : {}),
    };
    const problem = surfaceLoftNodeProblem(node, ctx.doc.nodes);
    if (problem) throw refusal('VALUE', problem);
    return withNode(ctx.doc, node);
  },
};

export const surfaceSweepCommand: Command = {
  id: 'surface-sweep',
  label: 'Sweep surface',
  icon: 'cad-surface-sweep',
  group: 'create',
  hint: 'Sweep an open or closed profile sketch along an open or closed path sketch into an open sheet surface, with optional twist and end taper.',
  keywords: 'sweep surface rail path spine profile pipe duct ribbon twist taper open sheet',
  available: ctx => {
    const sks = surfaceLoftSectionIndices(ctx);
    return sks.length === 2
      ? OK
      : NO_SURFACE_SWEEP;
  },
  steps(ctx) {
    const sks = surfaceLoftSectionIndices(ctx);
    return [
      {
        label: 'Profile',
        text: sks.length >= 1 ? `Sketch ${sks[0] + 1}` : 'Select profile sketch',
        done: sks.length >= 1,
      },
      {
        label: 'Path',
        text: sks.length === 2 ? `Sketch ${sks[1] + 1}` : 'Shift-click path sketch',
        done: sks.length === 2,
      },
    ];
  },
  fields: ctx => {
    const sks = surfaceLoftSectionIndices(ctx);
    const a = sks[0] !== undefined ? `Sketch ${sks[0] + 1}` : 'First';
    const b = sks[1] !== undefined ? `Sketch ${sks[1] + 1}` : 'Second';
    return [
      {
        key: 'order',
        label: 'Profile along path',
        kind: 'choice',
        options: [
          { value: 'ab', label: `${a} along ${b}` },
          { value: 'ba', label: `${b} along ${a}` },
        ],
      },
      ...SURFACE_SWEEP_TRAILING_FIELDS,
    ];
  },
  defaults: () => SURFACE_SWEEP_DEFAULTS,
  build(ctx, values: Values) {
    const sks = surfaceLoftSectionIndices(ctx);
    if (sks.length !== 2) throw refusal('VALUE', 'Sweep surface: select exactly two sketches (Profile and Path).');
    const swapped = values.order === 'ba';
    const profile = swapped ? sks[1] : sks[0];
    const path = swapped ? sks[0] : sks[1];
    const orientation = values.orientation === 'parallel' ? 'parallel' : 'perpendicular';
    const twistAngle = Number(values.twistAngle ?? 0);
    const endScale = Number(values.endScale ?? 1);
    const node: Extract<ModelNode, { kind: 'surface-sweep' }> = {
      kind: 'surface-sweep',
      version: 1,
      profile,
      path,
      ...(orientation !== 'perpendicular' ? { orientation } : {}),
      ...(Number.isFinite(twistAngle) && Math.abs(twistAngle) > 1e-6 ? { twistAngle } : {}),
      ...(Number.isFinite(endScale) && Math.abs(endScale - 1) > 1e-6 ? { endScale } : {}),
    };
    const problem = surfaceSweepNodeProblem(node, ctx.doc.nodes);
    if (problem) throw refusal('VALUE', problem);
    return withNode(ctx.doc, node);
  },
};

export const offsetSurfaceCommand: Command = {
  id: 'offset-surface',
  label: 'Offset surface',
  icon: 'cad-offset-surface',
  group: 'create',
  hint: 'Copy or offset picked faces into an independent open sheet surface (0 mm copies the faces).',
  keywords: 'offset surface copy extract duplicate face sheet shell zero distance',
  available: ctx => {
    if (!ctx.selection.faces.length) {
      return NO_OFFSET_SURFACE_FACES;
    }
    const bodyIndices = new Set(ctx.selection.faces.map(f => f.body));
    if (bodyIndices.size !== 1) {
      return NO_OFFSET_SURFACE_ONE_BODY;
    }
    const bi = ctx.selection.faces[0].body;
    const body = ctx.bodies[bi];
    if (!body) return NO_BODY_UNAVAILABLE;
    const names = ctx.selection.faces
      .map(f => body.mesh.faces[f.face]?.name)
      .filter((n): n is string => typeof n === 'string' && n.length > 0);
    return names.length > 0
      ? OK
      : NO_PERSISTENT_FACE_NAMES;
  },
  steps(ctx) {
    const count = ctx.selection.faces.length;
    return [{
      label: 'Faces',
      text: count === 1 ? '1 face selected' : count > 1 ? `${count} faces selected` : 'Pick one or more faces',
      done: count > 0,
    }];
  },
  fields: () => OFFSET_SURFACE_FIELDS,
  defaults: () => OFFSET_SURFACE_DEFAULTS,
  handles(ctx, values: Values): HandleSpec[] {
    const fSel = ctx.selection.faces[0];
    const face = fSel ? ctx.bodies[fSel.body]?.mesh.faces[fSel.face] : undefined;
    if (!face) return [];
    const nLen = Math.hypot(face.normal[0], face.normal[1], face.normal[2]);
    if (nLen <= 1e-6) return [];
    const sign = values.flip === 'flip' ? -1 : 1;
    const dir: [number, number, number] = [
      (face.normal[0] / nLen) * sign,
      (face.normal[1] / nLen) * sign,
      (face.normal[2] / nLen) * sign,
    ];
    const dist = Number(values.distance ?? 5);
    if (!Number.isFinite(dist)) return [];
    return [{
      key: 'distance',
      at: [
        face.centroid[0] + dir[0] * dist,
        face.centroid[1] + dir[1] * dist,
        face.centroid[2] + dir[2] * dist,
      ],
      dir,
      min: -1000,
      max: 1000,
      step: 0.5,
      unit: 'mm',
    }];
  },
  build(ctx, values: Values) {
    const fSel = ctx.selection.faces[0];
    const body = fSel ? ctx.bodies[fSel.body] : undefined;
    if (!body) throw refusal('VALUE', 'Offset surface: select one or more faces on a body.');
    const faces = [...new Set(
      ctx.selection.faces
        .filter(f => f.body === fSel.body)
        .map(f => body.mesh.faces[f.face]?.name)
        .filter((n): n is string => typeof n === 'string' && n.length > 0),
    )];
    const distance = Number(values.distance ?? 5);
    const flip = values.flip === 'flip';
    const node: Extract<ModelNode, { kind: 'offset-surface' }> = {
      kind: 'offset-surface',
      version: 1,
      parent: refOf(body),
      faces,
      distance,
      ...(flip ? { flip: true } : {}),
    };
    const problem = offsetSurfaceNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
    if (problem) throw refusal('VALUE', problem);
    return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
  },
};

export const ruledSurfaceCommand: Command = {
  id: 'ruled-surface',
  label: 'Ruled surface',
  icon: 'cad-ruled-surface',
  group: 'create',
  hint: 'Sweep straight rulings from an edge chain by length and draft angle.',
  keywords: 'ruled flange skirt draft tangent normal surface sheet',
  available: ctx => {
    const sides = collectSidesFromSelection(ctx);
    return sides.length === 1 && sides[0].edges.length >= 1
      ? OK
      : NO_RULED_SURFACE;
  },
  fields: () => RULED_SURFACE_FIELDS,
  defaults: () => RULED_SURFACE_DEFAULTS,
  handles(ctx, values: Values): HandleSpec[] {
    const length = Number(values.length ?? 12);
    if (!Number.isFinite(length)) return [];
    const eSel = ctx.selection.edges[0];
    const body = eSel ? ctx.bodies[eSel.body] : (ctx.selection.faces[0] ? ctx.bodies[ctx.selection.faces[0].body] : undefined);
    if (!body) return [];
    const edge = eSel ? body.mesh.edges[eSel.edge] : body.mesh.edges[0];
    if (!edge) return [];
    const mid: [number, number, number] = [
      (edge.a[0] + edge.b[0]) / 2,
      (edge.a[1] + edge.b[1]) / 2,
      (edge.a[2] + edge.b[2]) / 2,
    ];
    const explicitFace = ctx.selection.faces.length === 1 && ctx.selection.faces[0].body === eSel?.body
      ? body.mesh.faces[ctx.selection.faces[0].face]
      : undefined;
    const validAdjFaces = edge.faces
      .map(fi => (fi >= 0 ? body.mesh.faces[fi] : undefined))
      .filter((f): f is NonNullable<typeof f> => !!f && Math.hypot(f.normal[0], f.normal[1], f.normal[2]) > 1e-6);
    const face = (explicitFace && Math.hypot(explicitFace.normal[0], explicitFace.normal[1], explicitFace.normal[2]) > 1e-6)
      ? explicitFace
      : (validAdjFaces.find(f => f.kind === 'plane') ?? validAdjFaces[0]);
    let rawDir: [number, number, number] = face
      ? [face.normal[0], face.normal[1], face.normal[2]]
      : edge.nativeCircle
        ? [...edge.nativeCircle.normal]
        : [0, 0, 1];
    if (values.directionMode === 'direction') {
      const dx = Number(values.dx ?? 0), dy = Number(values.dy ?? 0), dz = Number(values.dz ?? 1);
      if (Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz) && Math.hypot(dx, dy, dz) > 1e-6) {
        rawDir = [dx, dy, dz];
      }
    } else if (values.directionMode === 'tangent') {
      const ex = edge.b[0] - edge.a[0], ey = edge.b[1] - edge.a[1], ez = edge.b[2] - edge.a[2];
      if (face && Math.hypot(ex, ey, ez) > 1e-6) {
        const cx = face.normal[1] * ez - face.normal[2] * ey;
        const cy = face.normal[2] * ex - face.normal[0] * ez;
        const cz = face.normal[0] * ey - face.normal[1] * ex;
        if (Math.hypot(cx, cy, cz) > 1e-6) rawDir = [cx, cy, cz];
      } else if (edge.nativeCircle) {
        const rx = mid[0] - edge.nativeCircle.centre[0];
        const ry = mid[1] - edge.nativeCircle.centre[1];
        const rz = mid[2] - edge.nativeCircle.centre[2];
        if (Math.hypot(rx, ry, rz) > 1e-6) rawDir = [rx, ry, rz];
      }
    }
    const nLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
    const unitDir: [number, number, number] = nLen > 1e-6
      ? [rawDir[0] / nLen, rawDir[1] / nLen, rawDir[2] / nLen]
      : [0, 0, 1];
    const sign = values.flip === 'yes' ? -1 : 1;
    const dir: [number, number, number] = [
      unitDir[0] * sign,
      unitDir[1] * sign,
      unitDir[2] * sign,
    ];
    return [{
      key: 'length',
      at: [mid[0] + dir[0] * length, mid[1] + dir[1] * length, mid[2] + dir[2] * length],
      dir,
      min: 0.1,
      step: 1,
      flipOnZero: { key: 'flip', normal: 'no', flipped: 'yes', minAbs: 0.1 },
    }];
  },
  build(ctx, values: Values) {
    const sides = collectSidesFromSelection(ctx);
    if (sides.length !== 1) throw refusal('VALUE', 'Ruled surface: select edges from one body.');
    const faceSel = ctx.selection.faces.length === 1 && ctx.selection.faces[0].body === ctx.selection.edges[0]?.body
      ? ctx.bodies[ctx.selection.faces[0].body]?.mesh.faces[ctx.selection.faces[0].face]?.name
      : undefined;
    const mode = values.directionMode === 'direction'
      ? 'direction' as const
      : values.directionMode === 'tangent'
        ? 'tangent' as const
        : 'normal' as const;
    let direction: [number, number, number] | undefined;
    if (mode === 'direction') {
      const dx = Number(values.dx ?? 0), dy = Number(values.dy ?? 0), dz = Number(values.dz ?? 1);
      if (![dx, dy, dz].every(Number.isFinite) || Math.hypot(dx, dy, dz) <= 1e-9) {
        throw refusal('VALUE', 'Ruled surface: enter a non-zero 3D direction vector.');
      }
      direction = [dx, dy, dz];
    }
    const node: Extract<ModelNode, { kind: 'ruled-surface' }> = {
      kind: 'ruled-surface',
      version: 1,
      parent: sides[0].parent,
      edges: sides[0].edges,
      ...(faceSel ? { referenceFace: faceSel } : {}),
      directionMode: mode,
      ...(direction ? { direction } : {}),
      length: Number(values.length),
      draftAngle: Number(values.draftAngle ?? 0),
      cornerMode: values.cornerMode === 'split' ? 'split' : 'miter',
      ...(values.flip === 'yes' ? { flip: true } : {}),
    };
    const problem = ruledSurfaceNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
    if (problem) throw refusal('VALUE', problem);
    return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
  },
};

export const trimSurfaceCommand: Command = {
  id: 'trim-surface',
  label: 'Trim surface',
  icon: 'cad-trim-surface',
  group: 'modify',
  hint: 'Trim an open sheet body against an intersecting body or cut plane.',
  keywords: 'trim cut split surface sheet plane',
  available: ctx => {
    const bodies = selectedBodyList(ctx);
    return bodies.some(isSheetBody)
      ? OK
      : NO_TRIM_SURFACE;
  },
  fields: () => TRIM_SURFACE_FIELDS,
  defaults: ctx => {
    const sheet = selectedBodyList(ctx).find(isSheetBody);
    const pos = sheet?.mesh.positions;
    if (pos && pos.length >= 3) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const dx = maxX - minX, dy = maxY - minY, dz = maxZ - minZ;
      const axis = dx >= dy && dx >= dz ? 'x' : dy >= dz ? 'y' : 'z';
      const mid = axis === 'x' ? (minX + maxX) / 2 : axis === 'y' ? (minY + maxY) / 2 : (minZ + maxZ) / 2;
      const offset = Math.round(mid * 10) / 10;
      return { keep: 'positive', axis, nx: 1, ny: 0, nz: 1, offset };
    }
    return { keep: 'positive', axis: 'z', nx: 1, ny: 0, nz: 1, offset: 0 };
  },
  handles(ctx, values: Values): HandleSpec[] {
    const bodies = selectedBodyList(ctx);
    const sheet = bodies.find(isSheetBody);
    const toolBody = sheet ? bodies.find(b => b.key !== sheet.key) : undefined;
    if (!sheet || toolBody) return [];
    const bounds = sheetBounds(sheet);
    const center = bounds?.center ?? [0, 0, 0];
    const off = Number(values.offset ?? 0);
    if (!Number.isFinite(off)) return [];
    let dir: [number, number, number];
    let at: [number, number, number];
    if (values.axis === 'custom') {
      const nx = Number(values.nx ?? 0), ny = Number(values.ny ?? 0), nz = Number(values.nz ?? 1);
      const len = Math.hypot(nx, ny, nz);
      if (![nx, ny, nz].every(Number.isFinite) || len <= 1e-9) return [];
      dir = [nx / len, ny / len, nz / len];
      const proj = center[0] * dir[0] + center[1] * dir[1] + center[2] * dir[2];
      at = [
        center[0] + dir[0] * (off - proj),
        center[1] + dir[1] * (off - proj),
        center[2] + dir[2] * (off - proj),
      ];
    } else {
      const ax = values.axis === 'x' ? 'x' : values.axis === 'y' ? 'y' : 'z';
      dir = ax === 'x' ? [1, 0, 0] : ax === 'y' ? [0, 1, 0] : [0, 0, 1];
      at = ax === 'x'
        ? [off, center[1], center[2]]
        : ax === 'y'
          ? [center[0], off, center[2]]
          : [center[0], center[1], off];
    }
    return [{ key: 'offset', at, dir, step: 1 }];
  },
  build(ctx, values: Values) {
    const bodies = selectedBodyList(ctx);
    const sheet = bodies.find(isSheetBody);
    if (!sheet) throw refusal('VALUE', 'Trim surface: select a sheet body.');
    const toolBody = bodies.find(b => b.key !== sheet.key);
    const off = Number(values.offset ?? 0);
    const ax = values.axis;
    let planeTool: { kind: 'plane'; origin: [number, number, number]; normal: [number, number, number] };
    if (ax === 'custom') {
      const nx = Number(values.nx ?? 0), ny = Number(values.ny ?? 0), nz = Number(values.nz ?? 1);
      const len = Math.hypot(nx, ny, nz);
      if (![nx, ny, nz].every(Number.isFinite) || len <= 1e-9) {
        throw refusal('VALUE', 'Trim surface: enter a non-zero custom plane normal vector.');
      }
      const un: [number, number, number] = [nx / len, ny / len, nz / len];
      planeTool = { kind: 'plane', origin: [un[0] * off, un[1] * off, un[2] * off], normal: un };
    } else {
      planeTool = ax === 'x'
        ? { kind: 'plane', origin: [off, 0, 0], normal: [1, 0, 0] }
        : ax === 'y'
          ? { kind: 'plane', origin: [0, off, 0], normal: [0, 1, 0] }
          : { kind: 'plane', origin: [0, 0, off], normal: [0, 0, 1] };
    }
    const keep = values.keep as 'positive' | 'negative' | 'inside' | 'outside' | 'both';
    const node: Extract<ModelNode, { kind: 'trim-surface' }> = {
      kind: 'trim-surface',
      version: 1,
      parent: refOf(sheet),
      tool: toolBody ? { kind: 'body', target: refOf(toolBody) } : planeTool,
      keep: toolBody && (keep === 'positive' || keep === 'negative') ? (keep === 'positive' ? 'outside' : 'inside') : keep,
    };
    const problem = trimSurfaceNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
    if (problem) throw refusal('VALUE', problem);
    return withNode(ctx.doc, node);
  },
};

export const extendSurfaceCommand: Command = {
  id: 'extend-surface',
  label: 'Extend surface',
  icon: 'cad-extend-surface',
  group: 'modify',
  hint: 'Extend open sheet boundaries linearly (G1) or naturally along surface curvature (G2).',
  keywords: 'extend extrapolate natural linear g1 g2 sheet surface',
  available: ctx => {
    const bodies = selectedBodyList(ctx);
    return bodies.some(isSheetBody)
      ? OK
      : NO_EXTEND_SURFACE;
  },
  fields: () => EXTEND_SURFACE_FIELDS,
  defaults: () => EXTEND_SURFACE_DEFAULTS,
  handles(ctx, values: Values): HandleSpec[] {
    const bodies = selectedBodyList(ctx);
    const sheet = bodies.find(isSheetBody);
    if (!sheet) return [];
    const bounds = sheetBounds(sheet);
    if (!bounds) return [];
    const dist = Number(values.distance ?? 10);
    if (!Number.isFinite(dist)) return [];

    let base: [number, number, number];
    let dir: [number, number, number];
    const pickedEdge = ctx.selection.edges.find(e => ctx.bodies[e.body]?.key === sheet.key);
    const edge = pickedEdge ? ctx.bodies[pickedEdge.body].mesh.edges[pickedEdge.edge] : undefined;
    if (edge) {
      base = [
        (edge.a[0] + edge.b[0]) / 2,
        (edge.a[1] + edge.b[1]) / 2,
        (edge.a[2] + edge.b[2]) / 2,
      ];
      const rx = base[0] - bounds.center[0];
      const ry = base[1] - bounds.center[1];
      const rz = base[2] - bounds.center[2];
      const ex = edge.b[0] - edge.a[0];
      const ey = edge.b[1] - edge.a[1];
      const ez = edge.b[2] - edge.a[2];
      const eLen2 = ex * ex + ey * ey + ez * ez;
      let ox = rx, oy = ry, oz = rz;
      if (eLen2 > 1e-12) {
        const proj = (rx * ex + ry * ey + rz * ez) / eLen2;
        ox -= proj * ex;
        oy -= proj * ey;
        oz -= proj * ez;
      }
      const oLen = Math.hypot(ox, oy, oz);
      dir = oLen > 1e-6 ? [ox / oLen, oy / oLen, oz / oLen] : [1, 0, 0];
    } else {
      const side = (values.side === 'u-min' || values.side === 'v-min' || values.side === 'v-max' ? values.side : 'u-max') as 'u-min' | 'u-max' | 'v-min' | 'v-max';
      const exactSide = sheet.mesh.sheetBoundaries?.[side];
      if (exactSide) {
        base = [...exactSide.point];
        dir = [...exactSide.outDir];
      } else if (side === 'u-min') {
        base = [bounds.min[0], bounds.center[1], bounds.center[2]];
        dir = [-1, 0, 0];
      } else if (side === 'v-max') {
        base = [bounds.center[0], bounds.max[1], bounds.center[2]];
        dir = [0, 1, 0];
      } else if (side === 'v-min') {
        base = [bounds.center[0], bounds.min[1], bounds.center[2]];
        dir = [0, -1, 0];
      } else {
        base = [bounds.max[0], bounds.center[1], bounds.center[2]];
        dir = [1, 0, 0];
      }
    }
    return [{
      key: 'distance',
      at: [base[0] + dir[0] * dist, base[1] + dir[1] * dist, base[2] + dir[2] * dist],
      dir,
      min: 0.1,
      step: 1,
    }];
  },
  build(ctx, values: Values) {
    const bodies = selectedBodyList(ctx);
    const sheet = bodies.find(isSheetBody);
    if (!sheet) throw refusal('VALUE', 'Extend surface: select a sheet body.');
    const edgeNames = [...new Set(ctx.selection.edges
      .filter(e => ctx.bodies[e.body]?.key === sheet.key)
      .flatMap(e => ctx.bodies[e.body].mesh.edges[e.edge]?.names ?? []))];
    const side = (values.side ?? 'u-max') as 'u-min' | 'u-max' | 'v-min' | 'v-max';
    const node: Extract<ModelNode, { kind: 'extend-surface' }> = {
      kind: 'extend-surface',
      version: 1,
      parent: refOf(sheet),
      ...(edgeNames.length ? { edges: edgeNames } : { side }),
      distance: Number(values.distance),
      mode: values.mode === 'linear' ? 'linear' : 'natural',
    };
    const problem = extendSurfaceNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
    if (problem) throw refusal('VALUE', problem);
    return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
  },
};

export const boundaryFillCommand: Command = {
  id: 'boundary-fill',
  label: 'Boundary fill',
  icon: 'cad-boundary-fill',
  group: 'combine',
  hint: 'Form a watertight solid from 2 or more intersecting surfaces/solids, or 1+ surfaces closed by a cap plane.',
  keywords: 'boundary fill enclose watertight solid sheet volume plane cap',
  available: ctx => {
    const bodies = selectedBodyList(ctx);
    return bodies.length >= 1
      ? OK
      : NO_BOUNDARY_FILL;
  },
  fields: () => BOUNDARY_FILL_FIELDS,
  defaults: ctx => {
    const bodies = selectedBodyList(ctx);
    const firstBounds = bodies[0] ? sheetBounds(bodies[0]) : null;
    const defaultCap = bodies.length === 1 ? 'z' : 'none';
    const planeOffset = firstBounds ? Math.round(firstBounds.center[2] * 10) / 10 : 0;
    return { select: 'largest', capPlane: defaultCap, planeOffset, consume: 'no' };
  },
  handles(ctx, values: Values): HandleSpec[] {
    const cap = values.capPlane;
    if (cap !== 'x' && cap !== 'y' && cap !== 'z') return [];
    const bodies = selectedBodyList(ctx);
    const center = bodies[0] ? sheetBounds(bodies[0])?.center ?? [0, 0, 0] : [0, 0, 0];
    const off = Number(values.planeOffset ?? 0);
    if (!Number.isFinite(off)) return [];
    const dir: [number, number, number] = cap === 'x' ? [1, 0, 0] : cap === 'y' ? [0, 1, 0] : [0, 0, 1];
    const at: [number, number, number] = cap === 'x'
      ? [off, center[1], center[2]]
      : cap === 'y'
        ? [center[0], off, center[2]]
        : [center[0], center[1], off];
    return [{ key: 'planeOffset', at, dir, step: 1 }];
  },
  build(ctx, values: Values) {
    const bodies = selectedBodyList(ctx);
    const tools: BoundaryFillToolNode[] = bodies.map(b => ({ kind: 'body', target: refOf(b) }));
    const cap = values.capPlane;
    if (cap === 'x' || cap === 'y' || cap === 'z') {
      const off = Number(values.planeOffset ?? 0);
      if (!Number.isFinite(off)) throw refusal('VALUE', 'Boundary fill: enter a finite cap plane offset.');
      const origin: [number, number, number] = cap === 'x' ? [off, 0, 0] : cap === 'y' ? [0, off, 0] : [0, 0, off];
      const normal: [number, number, number] = cap === 'x' ? [1, 0, 0] : cap === 'y' ? [0, 1, 0] : [0, 0, 1];
      tools.push({ kind: 'plane', origin, normal });
    }
    if (tools.length < 2) {
      throw refusal('VALUE', 'Boundary fill requires at least 2 tools: select 2+ bodies or enable a Cap plane.');
    }
    const sel = values.select === 'all' ? 'all' : values.select === 'outer-added' ? 'outer-added' : 'largest';
    const node: Extract<ModelNode, { kind: 'boundary-fill' }> = {
      kind: 'boundary-fill',
      version: 1,
      tools,
      select: sel,
      ...(values.consume === 'yes' ? { consume: true } : {}),
    };
    const problem = boundaryFillNodeProblem(node, ctx.doc.nodes, ctx.doc.parameters);
    if (problem) throw refusal('VALUE', problem);
    return withNode(ctx.doc, node);
  },
};

function latestProjectCurveNode(doc: StudioDoc): number | null {
  for (let i = doc.nodes.length - 1; i >= 0; i--) {
    if (doc.nodes[i]?.kind === 'project-curve' && !doc.nodes[i].suppressed) return i;
  }
  return null;
}

function pullVectorFromValues(values: Values): [number, number, number] {
  if (values.pullAxis === 'x') return [1, 0, 0];
  if (values.pullAxis === 'y') return [0, 1, 0];
  if (values.pullAxis === 'z') return [0, 0, 1];
  const dx = Number(values.dx ?? 0), dy = Number(values.dy ?? 0), dz = Number(values.dz ?? 1);
  const mag = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(mag) || mag < 1e-9) throw refusal('VALUE', 'Custom pull vector must be non-zero.');
  return [dx / mag, dy / mag, dz / mag];
}

export const splitFaceCommand: Command = {
  id: 'split-face',
  label: 'Split face',
  icon: 'cad-split',
  group: 'modify',
  hint: 'Split a selected face along a projected curve or a silhouette/parting pull direction.',
  keywords: 'split face parting line silhouette curve divide surface',
  available: ctx => {
    if (ctx.selection.faces.length !== 1) return NO_SPLIT_FACE_ONE;
    const pick = ctx.selection.faces[0];
    const body = ctx.bodies[pick.body];
    const face = body?.mesh.faces[pick.face];
    if (!body || !face?.name || face.name.includes('+')) return NO_SPLIT_FACE_STABLE;
    return OK;
  },
  fields: ctx => (latestProjectCurveNode(ctx.doc) !== null ? SPLIT_FACE_CURVE_FIELDS : SPLIT_FACE_PULL_FIELDS),
  defaults: ctx => (latestProjectCurveNode(ctx.doc) !== null ? SPLIT_FACE_CURVE_DEFAULTS : SPLIT_FACE_PULL_DEFAULTS),
  build(ctx, values: Values) {
    if (ctx.selection.faces.length !== 1) throw refusal('BAD_REFERENCE', 'Select one face to split.');
    const pick = ctx.selection.faces[0];
    const body = ctx.bodies[pick.body];
    const face = body?.mesh.faces[pick.face];
    if (!body || !face?.name || face.name.includes('+')) throw refusal('BAD_REFERENCE', 'Select one single face with a stable name.');
    const targetFaces = face.nativeFaces?.length
      ? face.nativeFaces.map(member => member.name).filter(name => Boolean(name) && !name.includes('+'))
      : [face.name];
    if (!targetFaces.length) throw refusal('BAD_REFERENCE', 'Select one single face with a stable name.');
    let doc = ctx.doc;
    let parent = refOf(body);
    if (values.method === 'curve') {
      const curveNode = latestProjectCurveNode(ctx.doc);
      if (curveNode === null) throw refusal('BAD_REFERENCE', 'Create a Project curve feature on this face first, or switch Split by to Parting / pull direction.');
      for (const faceName of targetFaces) {
        const node: Extract<ModelNode, { kind: 'split-face' }> = {
          kind: 'split-face',
          parent,
          face: faceName,
          curveNode,
        };
        doc = withNode(doc, node);
        parent = { node: doc.nodes.length - 1, side: 'solid' };
      }
      return captureSignatures(doc, [body]);
    }
    const pull = pullVectorFromValues(values);
    for (const faceName of targetFaces) {
      const node: Extract<ModelNode, { kind: 'split-face' }> = {
        kind: 'split-face',
        parent,
        face: faceName,
        pull,
      };
      doc = withNode(doc, node);
      parent = { node: doc.nodes.length - 1, side: 'solid' };
    }
    return captureSignatures(doc, [body]);
  },
};

export const capSurfaceCommand: Command = {
  id: 'cap-surface',
  label: 'Cap holes',
  icon: 'cad-cap-surface',
  group: 'modify',
  hint: 'Close all planar open boundary loops on an open surface body and convert fully enclosed shells into watertight solids.',
  keywords: 'cap planar holes close openings solid fill ends surface sheet',
  available: ctx => {
    const sheet = selectedBodyList(ctx).find(isSheetBody);
    return sheet
      ? OK
      : NO_CAP_SURFACE;
  },
  steps: ctx => {
    const sheet = selectedBodyList(ctx).find(isSheetBody);
    return [{
      label: 'Surface',
      text: sheet ? `${sheet.key} selected` : 'Pick an open surface body',
      done: Boolean(sheet),
    }];
  },
  fields: () => CAP_SURFACE_FIELDS,
  defaults: () => CAP_SURFACE_DEFAULTS,
  build(ctx, values: Values) {
    const sheet = selectedBodyList(ctx).find(isSheetBody);
    if (!sheet) throw refusal('VALUE', 'Cap holes: select an open surface body first.');
    const mode = values.mode === 'sheet' ? 'sheet' : 'solid';
    const node: Extract<ModelNode, { kind: 'cap-surface' }> = {
      kind: 'cap-surface',
      version: 1,
      parent: refOf(sheet),
      ...(mode === 'sheet' ? { mode } : {}),
    };
    const problem = capSurfaceNodeProblem(node, ctx.doc.nodes);
    if (problem) throw refusal('VALUE', problem);
    return withNode(ctx.doc, node);
  },
};

export const reverseSurfaceCommand: Command = {
  id: 'reverse-surface',
  label: 'Reverse normal',
  icon: 'cad-reverse-surface',
  group: 'modify',
  hint: 'Flip the normal orientation of an open surface body so Thicken, Offset surface, and Trim act on the opposite side.',
  keywords: 'reverse normal flip invert surface orientation sheet face side',
  available: ctx => {
    const sheet = selectedBodyList(ctx).find(isSheetBody);
    return sheet
      ? OK
      : NO_REVERSE_SURFACE;
  },
  steps: ctx => {
    const sheet = selectedBodyList(ctx).find(isSheetBody);
    return [{
      label: 'Surface',
      text: sheet ? `${sheet.key} selected` : 'Pick an open surface body',
      done: Boolean(sheet),
    }];
  },
  fields: () => EMPTY_FIELDS,
  defaults: () => EMPTY_DEFAULTS,
  build(ctx) {
    const sheet = selectedBodyList(ctx).find(isSheetBody);
    if (!sheet) throw refusal('VALUE', 'Reverse normal: select an open surface body first.');
    const node: Extract<ModelNode, { kind: 'reverse-surface' }> = {
      kind: 'reverse-surface',
      version: 1,
      parent: refOf(sheet),
    };
    const problem = reverseSurfaceNodeProblem(node, ctx.doc.nodes);
    if (problem) throw refusal('VALUE', problem);
    return withNode(ctx.doc, node);
  },
};

function unstitchTargetInfo(ctx: Ctx): { body: BodyResult; faceNames: string[] } | null {
  if (ctx.selection.faces.length > 0) {
    const firstBodyIdx = ctx.selection.faces[0].body;
    const sameBody = ctx.selection.faces.every(f => f.body === firstBodyIdx);
    const body = sameBody ? ctx.bodies[firstBodyIdx] : undefined;
    if (body && body.mesh.faces.length >= 2) {
      const names = [...new Set(
        ctx.selection.faces
          .map(p => body.mesh.faces[p.face]?.name)
          .filter((n): n is string => Boolean(n && !n.includes('+'))),
      )];
      return { body, faceNames: names };
    }
  }
  const body = selectedBodyList(ctx).find(b => b.mesh.faces.length >= 2);
  return body ? { body, faceNames: [] } : null;
}

export const unstitchSurfaceCommand: Command = {
  id: 'unstitch-surface',
  label: 'Unstitch surface',
  icon: 'cad-unstitch-surface',
  group: 'modify',
  hint: 'Split a solid or stitched multi-face surface into independent open sheet bodies (or detach selected faces).',
  keywords: 'unstitch explode unjoin split faces sheet surface separate panels',
  available: ctx => {
    const target = unstitchTargetInfo(ctx);
    return target
      ? OK
      : NO_UNSTITCH_SURFACE;
  },
  steps: ctx => {
    const target = unstitchTargetInfo(ctx);
    return [{
      label: 'Target',
      text: target
        ? (target.faceNames.length ? `${target.body.key} (${target.faceNames.length} face${target.faceNames.length === 1 ? '' : 's'} picked)` : `${target.body.key} (${target.body.mesh.faces.length} faces)`)
        : 'Pick a solid or multi-face surface',
      done: Boolean(target),
    }];
  },
  fields: ctx => {
    const target = unstitchTargetInfo(ctx);
    if (!target || !target.faceNames.length) return EMPTY_FIELDS;
    return [
      {
        key: 'scope',
        label: 'Scope',
        kind: 'choice',
        options: [
          { value: 'selected', label: `Selected faces (${target.faceNames.length})` },
          { value: 'all', label: `All faces (${target.body.mesh.faces.length})` },
        ],
      },
    ];
  },
  defaults: ctx => (unstitchTargetInfo(ctx)?.faceNames.length ? UNSTITCH_DEFAULTS_SELECTED : UNSTITCH_DEFAULTS_ALL),
  build(ctx, values: Values) {
    const target = unstitchTargetInfo(ctx);
    if (!target) throw refusal('VALUE', 'Unstitch surface: select a solid or multi-face surface body (2+ faces) first.');
    const useSelected = values.scope === 'selected' && target.faceNames.length > 0 && target.faceNames.length < target.body.mesh.faces.length;
    const pieces = useSelected ? target.faceNames.length + 1 : target.body.mesh.faces.length;
    const node: Extract<ModelNode, { kind: 'unstitch-surface' }> = {
      kind: 'unstitch-surface',
      version: 1,
      parent: refOf(target.body),
      ...(useSelected ? { faces: target.faceNames } : {}),
      ...(pieces > 1 ? { pieces } : {}),
    };
    const problem = unstitchSurfaceNodeProblem(node, ctx.doc.nodes);
    if (problem) throw refusal('VALUE', problem);
    return withNode(ctx.doc, node);
  },
};

const UNTRIM_SURFACE_OK = { ok: true as const };
const UNTRIM_SURFACE_FIELDS: Command['fields'] extends ((...args: never[]) => infer R) | undefined ? R : never = [
  {
    key: 'mode',
    label: 'Mode',
    kind: 'choice',
    options: [
      { value: 'internal', label: 'Internal holes' },
      { value: 'all', label: 'All edges (full surface)' },
    ],
  },
];
const UNTRIM_SURFACE_DEFAULTS: Values = { mode: 'internal' };

function untrimTargetInfo(ctx: Ctx): { body: BodyResult; faceNames: string[]; isSolid: boolean } | null {
  if (ctx.selection.faces.length > 0) {
    const firstBodyIdx = ctx.selection.faces[0].body;
    const sameBody = ctx.selection.faces.every(f => f.body === firstBodyIdx);
    const body = sameBody ? ctx.bodies[firstBodyIdx] : undefined;
    if (body && body.mesh.faces.length >= 1) {
      const names = [...new Set(
        ctx.selection.faces
          .map(p => body.mesh.faces[p.face]?.name)
          .filter((n): n is string => Boolean(n && !n.includes('+'))),
      )];
      if (names.length > 0) return { body, faceNames: names, isSolid: !isSheetBody(body) };
    }
  }
  const sheet = selectedBodyList(ctx).find(isSheetBody);
  return sheet ? { body: sheet, faceNames: [], isSolid: false } : null;
}

export const untrimSurfaceCommand: Command = {
  id: 'untrim-surface',
  label: 'Untrim surface',
  icon: 'cad-untrim-surface',
  group: 'modify',
  hint: 'Remove internal hole trim loops or restore the full underlying untrimmed surface boundary of a surface body or selected face.',
  keywords: 'untrim restore hole heal patch boundary surface sheet trim undo',
  available: ctx => {
    const target = untrimTargetInfo(ctx);
    return target
      ? UNTRIM_SURFACE_OK
      : NO_UNTRIM_SURFACE;
  },
  steps: ctx => {
    const target = untrimTargetInfo(ctx);
    return [{
      label: 'Target',
      text: target
        ? (target.faceNames.length ? `${target.body.key} (${target.faceNames.length} face${target.faceNames.length === 1 ? '' : 's'} picked)` : `${target.body.key} (${target.body.mesh.faces.length} face${target.body.mesh.faces.length === 1 ? '' : 's'})`)
        : 'Pick an open surface body or face',
      done: Boolean(target),
    }];
  },
  fields: () => UNTRIM_SURFACE_FIELDS,
  defaults: () => UNTRIM_SURFACE_DEFAULTS,
  build(ctx, values: Values) {
    const target = untrimTargetInfo(ctx);
    if (!target) throw refusal('VALUE', 'Untrim surface: select an open sheet surface body or pick face(s) first.');
    const mode = values.mode === 'all' ? 'all' as const : 'internal' as const;
    const node: Extract<ModelNode, { kind: 'untrim-surface' }> = {
      kind: 'untrim-surface',
      version: 1,
      parent: refOf(target.body),
      ...(target.faceNames.length ? { faces: target.faceNames } : {}),
      mode,
      ...(target.isSolid ? { keepParent: true } : {}),
    };
    const problem = untrimSurfaceNodeProblem(node, ctx.doc.nodes);
    if (problem) throw refusal('VALUE', problem);
    return withNode(ctx.doc, node);
  },
};
