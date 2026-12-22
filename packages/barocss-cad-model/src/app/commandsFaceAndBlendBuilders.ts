import { splitNormalProblem } from './splitPlaneInput';
import { parseThreadToleranceClass } from '@barocss/cad';
import { fastenerSizesOf } from '../engine/fastenerSizeRows';
import type { Axis, FilletSection, StudioDoc } from '../doc/types';
import { leafBodies, withNode } from '../doc/graph';
import { isEarlierHoleOrBossFeaturePatternSource, isFeaturePatternTargetKind, rectangularFeaturePatternSourceProblem, resolveRaisedBossSourceNodeIndex } from '../doc/validate';
import type { BodyResult } from '../engine/evaluate';
import { circularFilletPair, closedCircularFilletPair } from './circularFilletPair';
import { closedFilletDragLimit } from '../engine/nativeFilletTorus';
import type { DisplayEdge } from '../engine/mesh';
import { oneBody, refOf } from './bodyRef';
import { ELLIPSE_SIDE_EDGE_REFUSAL, ellipseSideEdge } from '../sketch/ellipse';
import { roundFaceAxis } from './measure';
import { clampThinWallEdgeSize, qualifyDraftFaces } from './commandQualification';
import { featureId, nodeIndexOf } from '../doc/ids';
import { coded, refusal } from '../engine/refusal';
import { decodeDraftPullValue, draftBodyEnd, draftPullUnit, originalCylinderDraftSelection, type DraftPullValue, type DraftPullVector } from './draftInputs';
import type { Vec3 as V3 } from '../doc/refTypes';
import { type FaceSel, type Ctx, type Values, type Command, type HandleSpec, ok, rectangularCutSource } from './commandsTypesAndContext';

/** Resolve an earlier hole or raised-boss source from `ctx.rectangularCutSource` or a picked 3D face/edge on the active body. */
export function resolvedFeaturePatternSource(ctx: Ctx, parent: typeof refOf extends (b: BodyResult) => infer R ? R : never, allowEarlierHole = false) {
  const explicit = rectangularCutSource(ctx, parent);
  if (explicit) {
    if (!allowEarlierHole) return explicit;
    if (isEarlierHoleOrBossFeaturePatternSource(explicit, parent, ctx.doc.nodes)) return explicit;
    const mapped = resolveRaisedBossSourceNodeIndex(explicit.node, parent, ctx.doc.nodes);
    if (mapped !== null) {
      return mapped < parent.node ? { node: mapped, side: 'solid' as const } : undefined;
    }
    return explicit;
  }
  if (!allowEarlierHole) return undefined;
  const sel = ctx.selection;
  const face = sel.faces.length === 1 && !sel.edges.length ? ctx.bodies[sel.faces[0].body]?.mesh.faces[sel.faces[0].face] : undefined;
  const edge = sel.edges.length === 1 && !sel.faces.length ? ctx.bodies[sel.edges[0].body]?.mesh.edges[sel.edges[0].edge] : undefined;
  const names = face ? face.name.split('+') : edge ? edge.names.flatMap(n => n.split('|')) : [];
  const owners = names.flatMap(n => {
    const m = /^(n\d+)\./.exec(n);
    const idx = m ? nodeIndexOf(ctx.doc.nodes, m[1]) : -1;
    return idx >= 0 ? [idx] : [];
  });
  if (!owners.length) return undefined;
  const owner = Math.max(...owners);
  if (owner < parent.node) {
    const candidate = { node: owner, side: 'solid' as const };
    if (isEarlierHoleOrBossFeaturePatternSource(candidate, parent, ctx.doc.nodes)) return candidate;
  }
  const bossUnion = resolveRaisedBossSourceNodeIndex(owner, parent, ctx.doc.nodes);
  if (bossUnion !== null && bossUnion < parent.node) {
    const candidate = { node: bossUnion, side: 'solid' as const };
    if (isEarlierHoleOrBossFeaturePatternSource(candidate, parent, ctx.doc.nodes)) return candidate;
  }
  return undefined;
}

/** A feature pattern follows the active cut, hole, union boss, or detail producer (or an earlier picked hole or boss), never an older body or direct geometry. */
function linearCutProblem(ctx: Ctx, allowEarlierHole = false) {
  if (ctx.direct?.length) return refusal('DIRECT_PICK', 'Select one solid feature result, not a direct curve or surface.');
  const body = oneBody(ctx);
  if (!body) return refusal('ONE_BODY', 'Select one feature result to repeat.');
  const parent = refOf(body), node = ctx.doc.nodes[parent.node];
  const source = resolvedFeaturePatternSource(ctx, parent, allowEarlierHole);
  if (source && allowEarlierHole && isEarlierHoleOrBossFeaturePatternSource(source, parent, ctx.doc.nodes)) {
    return null;
  }
  if (parent.side !== 'solid' || !node || !isFeaturePatternTargetKind(node.kind) || node.suppressed || !leafBodies(ctx.doc.nodes).some(r => r.node === parent.node && r.side === parent.side))
    return refusal('BAD_REFERENCE', 'Select the current result of an unsuppressed cut, hole, union boss, or detail feature.');
  return null;
}

export function priorRectangularCutProblem(ctx: Ctx, label: string, allowEarlierHole = false) {
  const current = linearCutProblem(ctx, allowEarlierHole); if (current) return current;
  const parent = refOf(oneBody(ctx)!);
  const source = resolvedFeaturePatternSource(ctx, parent, allowEarlierHole);
  const why = rectangularFeaturePatternSourceProblem(source, parent, ctx.doc.nodes, label, allowEarlierHole);
  return why ? coded('BAD_REFERENCE', why) : null;
}

/** The hole axis and entry side of a face normal along ±X, ±Y or ±Z. */
export function holeAxis(n: readonly number[]): { axis: Axis; side: 'min' | 'max' } | null {
  const k = [0, 1, 2].find(i => Math.abs(Math.abs(n[i]) - 1) < 1e-6);
  return k === undefined ? null : { axis: (['x', 'y', 'z'] as const)[k], side: n[k] > 0 ? 'max' : 'min' };
}
/** The axis a mirror plane is across. */
export const MIRROR_AXIS: Record<string, 0 | 1 | 2> = { yz: 0, xz: 1, xy: 2 };
/** The selected edges, when they all belong to one body. */
const unit3 = (v: readonly number[]): [number, number, number] => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/**
 * A fillet or chamfer's size as an arrow out of the corner of the first picked edge, along the bisector
 * away from the body: it sits the size out from the edge's middle and follows the pointer (out: larger).
 * It stops at the largest size the two faces allow: the round (or the cut) meets each face r / tan(φ/2)
 * (a chamfer: d) from the edge, φ the angle between the faces inside the body, and must stay on it.
 */
export function edgeHandle(ctx: Ctx, key: string, size: number, kind: 'fillet' | 'chamfer', useNativeRim = false): HandleSpec[] {
  const sel = edgesOfOneBody(ctx); if (!sel?.edges.length) return [];
  const mesh = sel.body.mesh, normals = (e: DisplayEdge) => e.faces.map(f => mesh.faces[f]?.normal).filter((x): x is [number, number, number] => !!x);
  // The largest size each edge takes: what its two faces leave either side of it (the smallest over the edges).
  const limit = (e: DisplayEdge) => {
    const n = normals(e); if (n.length !== 2) return Infinity;
    const half = (Math.PI - Math.acos(Math.max(-1, Math.min(1, n[0][0] * n[1][0] + n[0][1] * n[1][1] + n[0][2] * n[1][2])))) / 2;
    const mid = [0, 1, 2].map(k => (e.a[k] + e.b[k]) / 2), along = unit3([e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]]);
    // How far each face reaches away from the edge (across it, in the face).
    const reach = e.faces.map((f, k) => {
      const nn = n[k], t = unit3([along[1] * nn[2] - along[2] * nn[1], along[2] * nn[0] - along[0] * nn[2], along[0] * nn[1] - along[1] * nn[0]]);
      let far = 0, near = 0;
      for (let v = 0; v < mesh.faceOfVertex.length; v++) if (mesh.faceOfVertex[v] === f) {
        const d = (mesh.positions[v * 3] - mid[0]) * t[0] + (mesh.positions[v * 3 + 1] - mid[1]) * t[1] + (mesh.positions[v * 3 + 2] - mid[2]) * t[2];
        far = Math.max(far, d); near = Math.min(near, d);
      }
      return Math.max(far, -near);
    });
    const room = Math.min(...reach);
    return kind === 'fillet' ? room * Math.tan(half) : room;
  };
  const e = sel.edges[0], n = normals(e); if (n.length !== 2) return [];
  const usePickedRim = useNativeRim && ctx.selection.edges.length === sel.edges.length && !ctx.selection.faces.length;
  const closedPair = usePickedRim ? closedCircularFilletPair(sel.edges) : undefined;
  const pairLimit = closedPair ? closedFilletDragLimit(closedPair.top.circle.radius, closedPair.top.circle.centre[2] - closedPair.bottom.circle.centre[2]) : Infinity;
  const max = Math.min(pairLimit, ...sel.edges.map(limit));
  const rim = usePickedRim
    ? sel.edges.length === 1 ? e.nativeFilletRim : (closedPair ?? circularFilletPair(sel.edges))?.top.frame
    : undefined;
  const out = rim?.direction ?? unit3([n[0][0] + n[1][0], n[0][1] + n[1][1], n[0][2] + n[1][2]]);
  const mid = rim?.midpoint ?? [0, 1, 2].map(k => (e.a[k] + e.b[k]) / 2);
  const at = [0, 1, 2].map(k => mid[k] + out[k] * Math.max(0, size)) as [number, number, number];
  return [{ key, at, dir: out, min: 0.1, step: 0.5, ...(max > 0.1 && Number.isFinite(max) ? { max: Math.floor(max / 0.5) * 0.5 } : {}) }];
}

/** Shortest characteristic edge span (mm) across display edges for body-wide default radius/distance clamping. */
function displayEdgeSpan(e: DisplayEdge): number {
  let span = typeof e.nativeLength === 'number' && Number.isFinite(e.nativeLength) && e.nativeLength > 0
    ? e.nativeLength
    : Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
  if (e.nativeCircle && Number.isFinite(e.nativeCircle.radius) && e.nativeCircle.radius > 0) {
    const diameter = e.nativeCircle.radius * 2;
    span = span > 0 ? Math.min(span, diameter) : diameter;
  }
  return span;
}

/**
 * Clamp default fillet radius / chamfer distance safely when launched from a single body
 * using both `thinWallThicknessOf` and the shortest edge span (`minEdgeLen * 0.25`, floor `0.5 mm`).
 */
export function clampBodyWideEdgeSize(
  defaultSize: number,
  edges: readonly DisplayEdge[],
  wallThickness: number | null,
): number {
  const thinClamped = clampThinWallEdgeSize(defaultSize, wallThickness);
  let minEdgeLen = Infinity;
  for (let i = 0; i < edges.length; i++) {
    const span = displayEdgeSpan(edges[i]);
    if (Number.isFinite(span) && span > 1e-6 && span < minEdgeLen) {
      minEdgeLen = span;
    }
  }
  if (!Number.isFinite(minEdgeLen)) return thinClamped;
  const edgeCap = Math.max(0.5, Math.round(minEdgeLen * 0.25 * 10) / 10);
  return Math.min(thinClamped, edgeCap);
}

/** All sharp, filletable solid edges of one body (excludes open sheet boundaries, same-face seams, and tangent joints). */
function sharpEdgesOfBody(body: BodyResult): DisplayEdge[] {
  const { edges, faces } = body.mesh;
  const out: DisplayEdge[] = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!e || e.boundary || !e.names.length) continue;
    const [fa, fb] = e.faces;
    if (fa < 0 || fb < 0 || fa === fb) continue;
    const faceA = faces[fa];
    const faceB = faces[fb];
    if (!faceA || !faceB) continue;
    if (faceA.name && faceA.name === faceB.name) continue;
    if (faceA.kind === 'plane' && faceB.kind === 'plane') {
      const lenA = Math.hypot(faceA.normal[0], faceA.normal[1], faceA.normal[2]);
      const lenB = Math.hypot(faceB.normal[0], faceB.normal[1], faceB.normal[2]);
      if (lenA > 1e-9 && lenB > 1e-9) {
        const cos = (
          faceA.normal[0] * faceB.normal[0] +
          faceA.normal[1] * faceB.normal[1] +
          faceA.normal[2] * faceB.normal[2]
        ) / (lenA * lenB);
        if (Math.abs(cos) > 0.999) continue;
      }
    }
    out.push(e);
  }
  return out;
}

/** The edges a fillet or chamfer works on: picked edges, every edge round picked faces, or all sharp edges of one picked body. */
export function edgesOfOneBody(ctx: Ctx): { body: BodyResult; edges: DisplayEdge[]; fromBody?: true } | null {
  const { edges: sel, faces, bodies } = ctx.selection;
  if (sel.length) {
    if (sel.some(e => e.body !== sel[0].body)) return null;
    const body = ctx.bodies[sel[0].body];
    return { body, edges: sel.map(e => body.mesh.edges[e.edge]) };
  }
  if (faces.length) {
    if (faces.some(f => f.body !== faces[0].body)) return null;
    const body = ctx.bodies[faces[0].body], picked = new Set(faces.map(f => f.face));
    const edges = body?.mesh.edges.filter(e => picked.has(e.faces[0]) || picked.has(e.faces[1])) ?? [];
    return edges.length ? { body, edges } : null;
  }
  if (bodies.length === 1) {
    const body = ctx.bodies[bodies[0]];
    if (!body || body.family === 'faceted' || body.topology?.kind === 'sheet') return null;
    const edges = sharpEdgesOfBody(body);
    return edges.length ? { body, edges, fromBody: true } : null;
  }
  return null;
}

/** The refusal for picked edges that bound a side face made from an ellipse outline (null: none do). */
export function ellipseSideRefusal(ctx: Ctx, edges: readonly DisplayEdge[]): string | null {
  return edges.some(e => e.names.some(n => ellipseSideEdge(ctx.doc.nodes, n))) ? ELLIPSE_SIDE_EDGE_REFUSAL : null;
}

/**
 * The two ends of the picked edges' chain — the endpoints only one of them has — the one nearer the first edge's start
 * first; null where they close a loop or branch.
 */
export function chainEnds(edges: readonly DisplayEdge[]): [V3, V3] | null {
  const key = (p: readonly number[]) => p.map(x => Math.round(x * 1e4)).join(','), count = new Map<string, { p: V3; n: number }>();
  for (const e of edges) for (const p of [e.a, e.b]) { const k = key(p), c = count.get(k); if (c) c.n++; else count.set(k, { p: [p[0], p[1], p[2]], n: 1 }); }
  const loose = [...count.values()].filter(c => c.n === 1).map(c => c.p);
  if (loose.length !== 2 || [...count.values()].some(c => c.n > 2)) return null;
  const a = edges[0].a, d = (p: V3) => Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
  return d(loose[0]) <= d(loose[1]) ? [loose[0], loose[1]] : [loose[1], loose[0]];
}

/** The Fillet HUD's section (R10.5b, D103): none for a circle. */
export function sectionOf(v: Values): FilletSection | undefined {
  if (v.shape === 'conic') return { kind: 'conic', rho: Number(v.rho) };
  if (v.shape === 'g2') return { kind: 'g2', tension: Number(v.tension) };
  return undefined;
}

export const edgeSteps = (ctx: Ctx) => {
  const sel = edgesOfOneBody(ctx), n = sel?.edges.length ?? 0, faces = ctx.selection.edges.length ? 0 : ctx.selection.faces.length;
  const suffix = faces ? ` round the picked face${faces === 1 ? '' : 's'}` : sel?.fromBody ? ' on the picked body' : '';
  return [{ label: 'Edges', text: !n ? 'pick edges, a face, or a body' : `${n} edge${n === 1 ? '' : 's'}${suffix}`, done: n > 0 }];
};
/** Which way a placed shape stands (`up`: +z as built, or ±x, ±y, −z out of a side or lower face). */
const upOf = (n: readonly number[]) => { const k = [0, 1, 2].reduce((b, i) => Math.abs(n[i]) > Math.abs(n[b]) ? i : b, 2); return (n[k] < 0 ? '-' : '+') + 'xyz'[k]; };
/** The turn that takes the shape's +Z onto `up` (a quarter or half turn about X or Y), or null for +Z. */
const TURNS: Record<string, { axis: 'x' | 'y'; deg: number } | null> = { '+z': null, '-z': { axis: 'x', deg: 180 }, '+x': { axis: 'y', deg: 90 }, '-x': { axis: 'y', deg: -90 }, '+y': { axis: 'x', deg: -90 }, '-y': { axis: 'x', deg: 90 } };
function turnPoint(p: readonly number[], pivot: readonly number[], t: { axis: 'x' | 'y'; deg: number }): V3 {
  const k = t.axis === 'x' ? 0 : 1, i = (k + 1) % 3, j = (k + 2) % 3, a = t.deg * Math.PI / 180, c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a));
  const d = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]], out = [...d] as V3;
  out[i] = d[i] * c - d[j] * s; out[j] = d[i] * s + d[j] * c;
  return [out[0] + pivot[0], out[1] + pivot[1], out[2] + pivot[2]];
}
/**
 * A shape that stands out of the face it is placed on: on a side or lower face it is turned (about its base,
 * the point it was placed at) so its +Z points out of the face; its arrows turn with it and its puck slides
 * it across that face.
 */
export function oriented(cmd: Command): Command {
  const base = (ctx: Ctx, v: Values): V3 => { const p = cmd.handles?.(ctx, { ...v, up: '+z' }).find(h => h.pair); return p ? [...p.at] as V3 : [Number(v.x), Number(v.y), Number(v.z)]; };
  return {
    ...cmd,
    place: (v, point, normal, hole) => ({ ...cmd.place!(v, point, normal, hole), up: normal ? upOf(normal) : '+z' }),
    build: (ctx, v) => {
      const doc = cmd.build!(ctx, v), t = TURNS[String(v.up ?? '+z')];
      if (!t) return doc;
      // Every body it makes turns (a bolt's nut and washer too); the last node's, the one remembered, last.
      const last = doc.nodes.length - 1, made = leafBodies(doc.nodes).filter(r => r.node >= ctx.doc.nodes.length && r.side === 'solid').map(r => r.node).sort((a, b) => (a === last ? 1 : 0) - (b === last ? 1 : 0));
      return made.reduce((d, node) => withNode(d, { kind: 'rotate', parent: { node, side: 'solid' }, axis: t.axis, angle: t.deg, pivot: base(ctx, v) }), doc);
    },
    handles: cmd.handles && ((ctx, v) => {
      const hs = cmd.handles!(ctx, v), up = String(v.up ?? '+z'), t = TURNS[up]; if (!t) return hs;
      const pivot = base(ctx, v), k = 'xyz'.indexOf(up[1]), [a, b] = [0, 1, 2].filter(i => i !== k), unitOf = (i: number): V3 => { const d: V3 = [0, 0, 0]; d[i] = 1; return d; };
      const turn = (p: readonly number[]) => turnPoint(p, pivot, t), turnDir = (d: readonly number[]) => turnPoint([pivot[0] + d[0], pivot[1] + d[1], pivot[2] + d[2]], pivot, t).map((x, i) => Math.round((x - pivot[i]) * 1e9) / 1e9) as V3;
      return hs.map(h => h.pair
        // The puck slides the base across the face (the values of the two axes in it).
        ? { ...h, at: pivot, key: 'xyz'[a], dir: unitOf(a), pair: { key: 'xyz'[b], dir: unitOf(b) } }
        : { ...h, at: turn(h.at), dir: turnDir(h.dir), ...(h.arc ? { arc: { ...h.arc, centre: turn(h.arc.centre), axis: turnDir(h.arc.axis), from: turn(h.arc.from) } } : {}) });
    }),
  };
}

/** A shape command whose solid remembers how it was made (its values), so picking it edits them again. */
export function remembered(cmd: Command): Command {
  const build = cmd.build!;
  return { ...cmd, build: (ctx, v) => {
    const d = build(ctx, v), last = d.nodes[d.nodes.length - 1], added = d.nodes.length - ctx.doc.nodes.length;
    return last && (last.kind === 'extrude' || last.kind === 'revolve' || last.kind === 'union' || last.kind === 'rotate' || last.kind === 'thread') && added > 0
      ? { ...d, nodes: [...d.nodes.slice(0, -1), { ...last, made: { command: cmd.id, values: { ...v }, ...(added !== 2 ? { nodes: added } : {}) } }] } : d;
  } };
}

/** A split's normal from its values, or null when it is zero (or not a number). */
export function splitNormal(v: Values): [number, number, number] | null {
  const n = [Number(v.nx), Number(v.ny), Number(v.nz)] as [number, number, number];
  return splitNormalProblem(n) || !(Math.hypot(...n) > 1e-9) ? null : n;
}

export function splitPlaneOfPick(ctx: Ctx, pick: FaceSel | undefined): Values | null {
  if (!pick) return null;
  const face = ctx.bodies[pick.body]?.mesh.faces[pick.face];
  if (!face?.nativePlaneName || !face.nativeAxisPlane || face.facet) return null;
  return { ...face.nativeAxisPlane, planeFace: face.nativePlaneName };
}

/** Infer a tilted pull direction when selected planar faces are perpendicular to a non-cardinal axis. */
function draftFaceAxis(f: BodyResult['mesh']['faces'][number] | undefined): readonly [number, number, number] | undefined {
  if (!f || f.kind !== 'curved') return undefined;
  return f.exact?.kind === 'cylinder' ? f.exact.a : f.rulingAxis;
}

function faceSquareToPull(f: BodyResult['mesh']['faces'][number] | undefined, u: readonly [number, number, number]): boolean {
  if (!f) return false;
  if (f.kind === 'plane') return Math.abs(f.normal[0] * u[0] + f.normal[1] * u[1] + f.normal[2] * u[2]) <= 1e-6;
  const a = draftFaceAxis(f);
  if (!a) return false;
  const cx = a[1] * u[2] - a[2] * u[1], cy = a[2] * u[0] - a[0] * u[2], cz = a[0] * u[1] - a[1] * u[0];
  return Math.hypot(cx, cy, cz) <= 1e-6;
}

function isNonCardinalUnit(u: readonly [number, number, number]): boolean {
  return Math.max(Math.abs(u[0]), Math.abs(u[1]), Math.abs(u[2])) < 1 - 1e-6;
}

export function inferredTiltedPull(ctx: Ctx): DraftPullVector | undefined {
  const picks = ctx.selection.faces;
  if (!picks.length || picks.some(f => f.body !== picks[0].body)) return undefined;
  if (new Set(picks.map(f => f.face)).size !== picks.length) return undefined;
  const body = ctx.bodies[picks[0].body];
  if (!body || body.topology?.kind === 'sheet') return undefined;
  const faces = picks.map(f => body.mesh.faces[f.face]);
  if (faces.some(f => !f)) return undefined;
  const perpToAll = (u: readonly [number, number, number]) => isNonCardinalUnit(u) && faces.every(f => faceSquareToPull(f, u));
  // Check the originating sketch's tilted plane normal first.
  const top = refOf(body).node;
  const node = ctx.doc.nodes[top];
  if (node?.kind === 'extrude') {
    const sk = ctx.doc.nodes[node.sketch];
    if (sk?.kind === 'sketch' && sk.plane) {
      const n = sk.plane.normal, mag = Math.hypot(n[0], n[1], n[2]);
      if (mag > 1e-12) {
        const u: [number, number, number] = [n[0] / mag, n[1] / mag, n[2] / mag];
        if (perpToAll(u)) return u;
      }
    }
  }
  // Check any selected ruled/cylindrical curved face axis (uniquely defines pull line for curved walls).
  for (const f of faces) {
    const axis = draftFaceAxis(f);
    if (!axis) continue;
    const k = Math.abs(axis[2]) >= Math.abs(axis[1]) && Math.abs(axis[2]) >= Math.abs(axis[0]) ? 2 : Math.abs(axis[1]) >= Math.abs(axis[0]) ? 1 : 0;
    const u: [number, number, number] = axis[k] < 0 ? [-axis[0], -axis[1], -axis[2]] : [axis[0], axis[1], axis[2]];
    if (perpToAll(u)) return u;
  }
  // Otherwise derive a shared pull from two non-parallel picked planar faces.
  for (let i = 0; i < faces.length; i++) {
    if (faces[i].kind !== 'plane') continue;
    for (let j = i + 1; j < faces.length; j++) {
      if (faces[j].kind !== 'plane') continue;
      const a = faces[i].normal, b = faces[j].normal;
      const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
      const mag = Math.hypot(cx, cy, cz);
      if (mag <= 1e-6) continue;
      let u: [number, number, number] = [cx / mag, cy / mag, cz / mag];
      const k = Math.abs(u[2]) >= Math.abs(u[1]) && Math.abs(u[2]) >= Math.abs(u[0]) ? 2 : Math.abs(u[1]) >= Math.abs(u[0]) ? 1 : 0;
      if (u[k] < 0) u = [-u[0], -u[1], -u[2]];
      if (perpToAll(u)) return u;
    }
  }
  return undefined;
}

/** The side faces picked for a draft (one body, flat or ruled/curved side walls, square to pull), and the extrusion they all are the sides of, if so. */
export function draftOf(ctx: Ctx, pull: DraftPullValue = 'z', legacy = true, strictChain = false): { body: BodyResult; faces: string[]; extrude: number | null } | string {
  const picks = ctx.selection.faces; if (!picks.length) return 'Pick side faces of one body to draft (Shift-click for more).';
  if (picks.some(f => f.body !== picks[0].body)) return 'Pick faces of one body.';
  if (new Set(picks.map(f => f.face)).size !== picks.length) return 'Pick each side face once.';
  const body = ctx.bodies[picks[0].body]; if (!body) return 'Pick side faces of one body to draft (Shift-click for more).';
  if (body.topology?.kind === 'sheet') return 'Select side faces on a solid body: open surfaces cannot be drafted (use Thicken first).';
  if (typeof pull === 'string') {
    const cylinder = originalCylinderDraftSelection(ctx, pull);
    if (cylinder) return { body, faces: cylinder.faces, extrude: null };
    const topNode = ctx.doc.nodes[refOf(body).node];
    if (topNode?.kind === 'extrude' && topNode.sketch !== undefined) {
      const sk = ctx.doc.nodes[topNode.sketch];
      if (sk?.kind === 'sketch' && sk.plane && sk.profile === 'circle' && sk.holes?.length === 1 && picks.length === 1) {
        return 'Select both the outer cylindrical wall and bore wall together for annular tube Draft.';
      }
    }
  }
  const faces = picks.map(f => body.mesh.faces[f.face]);
  if (typeof pull !== 'string') {
    const u = draftPullUnit(pull);
    if (faces.some(f => !faceSquareToPull(f, u))) {
      return 'A draft takes flat side faces, square to the pull direction.';
    }
    const qualified = qualifyDraftFaces(ctx.doc, body, faces as BodyResult['mesh']['faces'], u, strictChain);
    if (!qualified.ok) return qualified.reason;
    return { body, faces: qualified.faces, extrude: null };
  }
  const axis = 'xyz'.indexOf(pull.slice(-1));
  const cardinalU: [number, number, number] = axis === 0 ? [1, 0, 0] : axis === 1 ? [0, 1, 0] : [0, 0, 1];
  if (faces.some(f => !faceSquareToPull(f, cardinalU))) return `A draft takes flat side faces, square to ${pull.toUpperCase()} (the pull).`;
  const qualified = qualifyDraftFaces(ctx.doc, body, faces as BodyResult['mesh']['faces'], cardinalU, strictChain);
  if (!qualified.ok) return qualified.reason;
  const names = qualified.faces;
  // Every side of the extrusion that is the body (nothing after it): that extrusion's own draft.
  const top = refOf(body).node, ex = ctx.doc.nodes[top], sides = body.mesh.faces.filter(f => new RegExp(`^${featureId(ctx.doc.nodes, top)}\\.side(\\d+|\\[[A-Za-z0-9_-]+\\])$`).test(f.name)).map(f => f.name);
  if (legacy && ex?.kind === 'extrude' && !ex.draft && sides.length && sides.length === names.length && sides.every(n => names.includes(n))) return { body, faces: names, extrude: top };
  return { body, faces: names, extrude: null };
}

const draftEnds = new WeakMap<StudioDoc, Map<string, number | undefined>>();
export function selectedDraftEnd(ctx: Ctx, pull: DraftPullValue): number | undefined {
  if (typeof pull === 'string') {
    const cylinder = originalCylinderDraftSelection(ctx, pull);
    if (cylinder) return cylinder.end;
  }
  const body = ctx.bodies[ctx.selection.faces[0]?.body];
  if (!body) return undefined;
  const pullKey = typeof pull === 'string' ? pull : pull.join(',');
  const key = body.key + '/' + pullKey, entries = draftEnds.get(ctx.doc) ?? new Map<string, number | undefined>();
  if (!entries.has(key)) entries.set(key, draftBodyEnd(ctx.doc, body.key, pull));
  draftEnds.set(ctx.doc, entries);
  return entries.get(key);
}

export function selectedDraftMid(ctx: Ctx, pull: DraftPullValue): number | undefined {
  const body = ctx.bodies[ctx.selection.faces[0]?.body];
  if (!body) return undefined;
  const { min, max } = body.mesh.bounds;
  if (typeof pull === 'string') {
    const axis = 'xyz'.indexOf(pull.slice(-1));
    if (axis < 0) return undefined;
    return Math.round(((min[axis] + max[axis]) / 2) * 1000) / 1000;
  }
  const u = draftPullUnit(pull);
  const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  return Math.round((c[0] * u[0] + c[1] * u[1] + c[2] * u[2]) * 1000) / 1000;
}

/** The real draft builder shared by the legacy Z command and explicit public draft options. */
export function buildDraft(ctx: Ctx, v: Values): StudioDoc {
  const pull = v.pull === undefined ? 'z' : decodeDraftPullValue(v.pull);
  if (!pull) throw refusal('VALUE', 'Draft pull is x, y, z, -x, -y, -z, or a nonzero [dx, dy, dz] vector.');
  const hasNeutral = v.neutral !== undefined, neutral = hasNeutral ? Number(v.neutral) : undefined;
  if (hasNeutral && (!Number.isFinite(neutral) || Math.abs(neutral!) > 10000)) throw refusal('VALUE', 'Draft neutral must be a finite coordinate within ±10000 mm.');
  const hasAngle2 = v.angle2 !== undefined;
  const angle2 = hasAngle2 ? Number(v.angle2) : undefined;
  if (hasAngle2 && !(Number.isFinite(angle2) && angle2 !== 0 && Math.abs(angle2!) < 45)) {
    throw refusal('DRAFT_ANGLE', 'Second draft angle is not 0 and below 45° in size.');
  }
  const d = draftOf(ctx, pull, v.pull === undefined && !hasNeutral && !hasAngle2); if (typeof d === 'string') throw refusal('DRAFT_PICK', d);
  const deg = Number(v.deg); if (!(Number.isFinite(deg) && deg !== 0 && Math.abs(deg) < 45)) throw refusal('DRAFT_ANGLE', 'A draft angle is not 0 and below 45° in size.');
  if (d.extrude !== null && !hasAngle2) return { ...ctx.doc, nodes: ctx.doc.nodes.map((n, i) => i === d.extrude && n.kind === 'extrude' ? { ...n, draft: deg } : n) };
  const storedPull: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | [number, number, number] =
    typeof pull === 'string' ? pull : [pull[0], pull[1], pull[2]];
  return withNode(ctx.doc, { kind: 'draft', parent: refOf(d.body), faces: d.faces, angle: deg,
    ...(hasAngle2 ? { angle2: angle2! } : {}),
    ...(v.pull !== undefined ? { pull: storedPull } : {}), ...(hasNeutral ? { neutral: neutral! } : {}) });
}

/** The two faces picked for a face fillet (one body): two flat ones not parallel, or any with a curved one (the kernel takes them or says why not). By name, or why not. */
export function faceFilletOf(ctx: Ctx): { body: BodyResult; faces: [string, string] } | string {
  const picks = ctx.selection.faces; if (picks.length !== 2) return 'Pick two faces of one body to round between (Shift-click the second): two flat ones, or a flat one and a round one.';
  if (picks[0].body !== picks[1].body) return 'Pick faces of one body.';
  const body = ctx.bodies[picks[0].body], f = picks.map(p => body?.mesh.faces[p.face]);
  if (!body || f.some(x => !x)) return 'Pick two faces of one body to round between.';
  if (body.topology?.kind === 'sheet') return 'Pick two faces on a solid body: open surfaces cannot be face-filleted (use Thicken first).';
  const [a, b] = f as NonNullable<typeof f[number]>[], crossOf = (u: readonly number[], w: readonly number[]) => Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
  if (a.kind === 'plane' && b.kind === 'plane') {
    if (crossOf(a.normal, b.normal) < 1e-6) return 'The two faces are parallel: their planes never meet (a full round takes a top between two sides).';
  }
  // (Curved faces at any angle are the kernel's to take — by a section extruded or revolved, else the rolling ball — or
  // to refuse with the reason.)
  const name = (x: typeof a) => x.name.split('+')[0].split('#')[0];
  if (name(a) === name(b)) return 'Pick two different faces.';
  return { body, faces: [name(a), name(b)] };
}

/** A face fillet node of the two picked faces at radius `r`. */
export function buildFaceFillet(ctx: Ctx, v: Values): StudioDoc {
  const d = faceFilletOf(ctx); if (typeof d === 'string') throw refusal('FACE_FILLET_PICK', d);
  const r = Number(v.r); if (!(Number.isFinite(r) && r > 0)) throw refusal('VALUE', 'A face fillet\'s radius is a positive length.');
  return withNode(ctx.doc, { kind: 'face-fillet', parent: refOf(d.body), faces: d.faces, radius: r });
}

/** The flat +Z tops picked for a full round (one body), by name, or why not. */
export function fullRoundOf(ctx: Ctx): { body: BodyResult; faces: string[] } | string {
  const picks = ctx.selection.faces; if (!picks.length) return 'Pick the flat top face of a rib or wall (Shift-click for more).';
  if (picks.some(f => f.body !== picks[0].body)) return 'Pick faces of one body.';
  const body = ctx.bodies[picks[0].body], faces = picks.map(f => body?.mesh.faces[f.face]);
  if (!body) return 'Pick the flat top face of a rib or wall (Shift-click for more).';
  if (body.topology?.kind === 'sheet') return 'Pick flat top faces on a solid body: open surfaces cannot be full-rounded (use Thicken first).';
  if (faces.some(f => !f || f.kind !== 'plane' || Math.abs(f.normal[2] - 1) > 1e-6)) return 'A full round takes flat top faces, facing up (+Z).';
  return { body, faces: faces.flatMap(f => f!.name.split('+')) };
}
export const FULL_ROUND_ALONG = ['auto', 'x', 'y'] as const;

/** A full round node of the picked tops; `along` auto leaves the axis to each face's longer side. */
export function buildFullRound(ctx: Ctx, v: Values): StudioDoc {
  const along = v.along === undefined ? 'auto' : v.along;
  if (along !== 'auto' && along !== 'x' && along !== 'y') throw refusal('VALUE', 'Full round along is auto, x or y.');
  const d = fullRoundOf(ctx); if (typeof d === 'string') throw refusal('FULL_ROUND_PICK', d);
  return withNode(ctx.doc, { kind: 'full-round', parent: refOf(d.body), faces: d.faces, ...(along !== 'auto' ? { along } : {}) });
}

/** The one round face picked for a thread, by name: a shaft's (external) or a hole's, its radius; or why not. */
export function threadFaceOf(ctx: Ctx): { body: BodyResult; face: string; radius: number; external: boolean } | string {
  const picks = ctx.selection.faces; if (picks.length !== 1) return 'Pick one round face: a shaft, or a hole (its tap drill).';
  const body = ctx.bodies[picks[0].body], f = body?.mesh.faces[picks[0].face];
  if (body?.topology?.kind === 'sheet') return 'Pick a round face on a solid body: open surfaces cannot be threaded (use Thicken first).';
  const axis = body && f ? roundFaceAxis(body.mesh, picks[0].face) : null;
  if (!body || !f || f.kind !== 'curved' || !f.radius || !axis) return 'A thread goes on a round face: a shaft, or a hole (its tap drill).';
  // Outward (a shaft) when the face's normals point away from its axis: summed over its vertices. (A whole round face's
  // centroid lies on its axis and its mean normal is next to nothing: read from those, a tube's bore and its outside
  // were told apart by rounding, the bore offered a shaft's relief groove and the outside a hole's clearance.)
  const m = body.mesh, P = m.positions, N = m.normals; let out = 0;
  for (let v = 0; v < m.faceOfVertex.length; v++) {
    if (m.faceOfVertex[v] !== picks[0].face) continue;
    const off = [0, 1, 2].map(k => P[3 * v + k] - axis.point[k]), along = off[0] * axis.dir[0] + off[1] * axis.dir[1] + off[2] * axis.dir[2];
    out += [0, 1, 2].reduce((acc, k) => acc + (off[k] - along * axis.dir[k]) * N[3 * v + k], 0);
  }
  return { body, face: f.name.split('+')[0].split('#')[0], radius: f.radius, external: out > 0 };
}
/** The size row nearest a thread on a face (a shaft: its diameter; a hole: its tap drill), from the person's rows. */
export function threadSizeOf(ctx: Ctx, t: { radius: number; external: boolean }) {
  const rows = Object.values(fastenerSizesOf(ctx.doc)), D = 2 * t.radius, near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, b);
  return t.external ? rows.find(s => near(s.d, D)) : rows.find(s => s.tap !== undefined && near(s.tap, D)) ?? rows.filter(s => s.d > D).sort((a, b) => a.d - b.d)[0];
}

/** A tapped hole's clearance on a bolt's thread, as a modelled nut's (mm). */
export const THREAD_CLEARANCE = 0.04;

/** A face-thread node of the picked round face (a hole's needs its nominal diameter `d`); `len` 0 is the whole face. */
export function buildFaceThread(ctx: Ctx, v: Values): StudioDoc {
  const t = threadFaceOf(ctx); if (typeof t === 'string') throw refusal('THREAD_PICK', t);
  const pitch = Number(v.pitch), d = Number(v.d), length = Number(v.len ?? 0), relief = v.relief === undefined ? undefined : Number(v.relief), clear = v.clear === undefined ? THREAD_CLEARANCE : Number(v.clear), end = v.end === '-' ? '-' : '+', hand = v.hand === undefined ? 'right' : v.hand;
  const flankAngle = v.flankAngle === undefined ? undefined : Number(v.flankAngle);
  const startOffset = v.startOffset === undefined ? undefined : Number(v.startOffset);
  let toleranceClass: string | undefined;
  if (v.toleranceClass !== undefined && String(v.toleranceClass).trim() !== '') {
    const raw = String(v.toleranceClass).trim();
    if (!parseThreadToleranceClass(raw)) throw refusal('VALUE', `[THREAD_TOLERANCE_CLASS] invalid ISO metric tolerance class "${raw}"`);
    toleranceClass = raw;
  }
  if (!(Number.isFinite(pitch) && pitch > 0)) throw refusal('VALUE', 'A thread\'s pitch is a positive length.');
  if (!t.external && !(Number.isFinite(d) && d > 0)) throw refusal('VALUE', 'A thread in a hole needs its nominal diameter.');
  if (hand !== 'right' && hand !== 'left') throw refusal('VALUE', 'A thread\'s hand is right or left.');
  if (!(Number.isFinite(length) && length >= 0) || (relief !== undefined && !(Number.isFinite(relief) && relief >= 0)) || !(Number.isFinite(clear) && clear >= 0)) throw refusal('VALUE', 'A thread\'s length, relief and clearance are not negative.');
  if (flankAngle !== undefined && !(Number.isFinite(flankAngle) && flankAngle > 0 && flankAngle < 180)) throw refusal('VALUE', '[THREAD_FLANK_ANGLE] flankAngle must lie strictly between 0° and 180°.');
  if (startOffset !== undefined && !(Number.isFinite(startOffset) && startOffset >= 0)) throw refusal('VALUE', '[THREAD_START_OFFSET] startOffset must be non-negative.');
  return withNode(ctx.doc, {
    kind: 'face-thread', parent: refOf(t.body), face: t.face, pitch,
    ...(!t.external || (Number.isFinite(d) && Math.abs(d - 2 * t.radius) > 1e-9 * Math.max(1, d)) ? { diameter: d } : {}),
    ...(length > 0 ? { length } : {}),
    ...(end === '-' ? { end } : {}),
    ...(t.external && relief !== undefined && relief !== pitch ? { relief } : {}),
    ...((!t.external && clear !== THREAD_CLEARANCE) || (t.external && v.clear !== undefined) ? { clearance: clear } : {}),
    ...(hand === 'left' ? { hand: 'left' as const } : {}),
    ...(flankAngle !== undefined && Math.abs(flankAngle - 60) > 1e-9 ? { flankAngle } : {}),
    ...(toleranceClass !== undefined ? { toleranceClass } : {}),
    ...(startOffset !== undefined && startOffset > 0 ? { startOffset } : {}),
  });
}

/** One planar face on a solid body picked for a dome (raised pillow or concave dish), or why not. */
export function domeFaceOf(ctx: Ctx): { body: BodyResult; face: string; centroid: V3; normal: V3 } | string {
  const picks = ctx.selection.faces;
  if (picks.length !== 1) return 'Pick one flat face on a solid body to raise a dome or dish.';
  const body = ctx.bodies[picks[0].body];
  const f = body?.mesh.faces[picks[0].face];
  if (!body || !f) return 'Pick one flat face on a solid body to raise a dome or dish.';
  if (body.topology?.kind === 'sheet') return 'Pick a flat face on a solid body: open surfaces cannot be domed (use Thicken first).';
  if (body.family === 'point-cloud' || body.family === 'faceted') return 'Dome works on exact solid B-Rep faces, not mesh or point-cloud bodies.';
  if (f.kind !== 'plane') return 'Dome requires a flat (planar) face.';
  const faceName = f.name.split('+')[0].split('#')[0];
  return { body, face: faceName, centroid: f.centroid, normal: f.normal };
}

/** Build a `face-dome` node on the picked planar face. */
export function buildFaceDome(ctx: Ctx, v: Values): StudioDoc {
  const d = domeFaceOf(ctx);
  if (typeof d === 'string') throw refusal('FACE_DOME_PICK', d);
  const height = Number(v.height);
  if (!(Number.isFinite(height) && height > 0)) throw refusal('VALUE', 'Dome height must be a positive length.');
  const inset = v.inset === undefined ? 0 : Number(v.inset);
  if (!(Number.isFinite(inset) && inset >= 0)) throw refusal('VALUE', 'Dome rim inset cannot be negative.');
  const shape = v.shape === 'spherical' ? 'spherical' : 'elliptical';
  const direction = v.direction === 'concave' ? 'concave' : 'convex';
  const continuous = v.style === 'faceted' ? false : true;
  return withNode(ctx.doc, {
    kind: 'face-dome',
    parent: refOf(d.body),
    face: d.face,
    height,
    ...(shape !== 'elliptical' ? { shape } : {}),
    ...(direction !== 'convex' ? { direction } : {}),
    ...(inset > 0 ? { inset } : {}),
    ...(!continuous ? { continuous: false } : {}),
  });
}

export function boundsOverlap3D(a: BodyResult['mesh']['bounds'], b: BodyResult['mesh']['bounds']): boolean {
  for (let k = 0; k < 3; k++) {
    if (a.max[k] <= b.min[k] + 1e-6 || b.max[k] <= a.min[k] + 1e-6) return false;
  }
  return true;
}

function boundsTouchOrOverlap3D(a: BodyResult['mesh']['bounds'], b: BodyResult['mesh']['bounds']): boolean {
  for (let k = 0; k < 3; k++) {
    if (a.max[k] < b.min[k] - 1e-4 || b.max[k] < a.min[k] - 1e-4) return false;
  }
  return true;
}

export function areBodyBoundsConnected(bodies: readonly BodyResult[]): boolean {
  if (bodies.length <= 1) return true;
  const visited = new Uint8Array(bodies.length);
  const queue = [0];
  visited[0] = 1;
  let seen = 1;
  while (queue.length) {
    const cur = queue.shift()!;
    for (let j = 0; j < bodies.length; j++) {
      if (visited[j]) continue;
      if (boundsTouchOrOverlap3D(bodies[cur].mesh.bounds, bodies[j].mesh.bounds)) {
        visited[j] = 1;
        seen++;
        queue.push(j);
      }
    }
  }
  return seen === bodies.length;
}

export function oneModelBody(ctx: Ctx) {
  const b = oneBody(ctx);
  return b && b.family !== 'point-cloud' ? b : null;
}
