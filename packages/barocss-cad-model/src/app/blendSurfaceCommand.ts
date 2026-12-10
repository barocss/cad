// Surface -> Create -> Blend Surface (#2678):
// Smooth G0 (Position), G1 (Tangent / cubic Bézier), or G2 (Curvature / quintic Bézier) NURBS transition
// surface bridging two edge chains on one or two bodies, matching adjacent face tangents & normal curvatures
// with independent Bulge 1 / Bulge 2 controls and interactive 3D drag handles.
import { blendSurfaceNodeProblem } from '../doc/validate';
import { BAND_MAX_EDGES, type BandSide, type ModelNode, type StudioDoc } from '../doc/types';
import { prefixDoc, withNode } from '../doc/graph';
import { bodyKeyFor } from '../doc/ids';
import { captureSignatures } from '../engine/references';
import { refusal } from '../engine/refusal';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import type { DisplayEdge, Vec3 } from '../engine/mesh';
import { refOf } from './bodyRef';
import { edgeChain } from './edgeChain';
import type { Command, Ctx, EdgeSel, FaceSel, Field, HandleSpec, Values } from './commands';

type BlendNode = Extract<ModelNode, { kind: 'blend-surface' }>;
type BlendContinuity = 'g0' | 'g1' | 'g2';

const HINT = 'Smooth G1 tangent or G2 curvature NURBS surface bridging two edge chains on one or two bodies. Select two edges (or pick Side A, then click Side B).';

const BLEND_CONTINUITY_OPTIONS = [
  { value: 'g1', label: 'G1 Tangent' },
  { value: 'g2', label: 'G2 Curvature' },
  { value: 'g0', label: 'G0 Position' },
] as const;

const BLEND_YES_NO_OPTIONS = [
  { value: 'no', label: 'No' },
  { value: 'yes', label: 'Yes' },
] as const;

const BLEND_CHAIN_OPTIONS = [
  { value: 'tangent', label: 'Tangent chain' },
  { value: 'single', label: 'Single edge' },
] as const;

const BLEND_REPICK_OPTIONS = [
  { value: 'keep', label: 'Keep' },
  { value: 'a', label: 'Side A (click)' },
  { value: 'b', label: 'Side B (click)' },
] as const;

const BLEND_CREATE_FIELDS: Field[] = [
  { key: 'continuity', label: 'Continuity', kind: 'choice', options: [...BLEND_CONTINUITY_OPTIONS] },
  { key: 'bulge1', label: 'Bulge A', kind: 'number', min: 0.1, max: 3, step: 0.1, when: v => v.continuity !== 'g0' },
  { key: 'bulge2', label: 'Bulge B', kind: 'number', min: 0.1, max: 3, step: 0.1, when: v => v.continuity !== 'g0' },
  { key: 'flipA', label: 'Flip tangent A', kind: 'choice', options: [...BLEND_YES_NO_OPTIONS], when: v => v.continuity !== 'g0' },
  { key: 'flipB', label: 'Flip tangent B', kind: 'choice', options: [...BLEND_YES_NO_OPTIONS], when: v => v.continuity !== 'g0' },
  { key: 'reverse', label: 'Reverse pairing', kind: 'choice', options: [...BLEND_YES_NO_OPTIONS] },
  { key: 'chain', label: 'Pick mode', kind: 'choice', options: [...BLEND_CHAIN_OPTIONS] },
];

const BLEND_EDIT_FIELDS: Field[] = [
  { key: 'continuity', label: 'Continuity', kind: 'choice', options: [...BLEND_CONTINUITY_OPTIONS] },
  { key: 'bulge1', label: 'Bulge A', kind: 'number', min: 0.1, max: 3, step: 0.1, when: v => v.continuity !== 'g0' },
  { key: 'bulge2', label: 'Bulge B', kind: 'number', min: 0.1, max: 3, step: 0.1, when: v => v.continuity !== 'g0' },
  { key: 'flipA', label: 'Flip tangent A', kind: 'choice', options: [...BLEND_YES_NO_OPTIONS], when: v => v.continuity !== 'g0' },
  { key: 'flipB', label: 'Flip tangent B', kind: 'choice', options: [...BLEND_YES_NO_OPTIONS], when: v => v.continuity !== 'g0' },
  { key: 'reverse', label: 'Reverse pairing', kind: 'choice', options: [...BLEND_YES_NO_OPTIONS] },
  { key: 'repick', label: 'Re-pick', kind: 'choice', options: [...BLEND_REPICK_OPTIONS] },
  { key: 'chain', label: 'Pick mode', kind: 'choice', options: [...BLEND_CHAIN_OPTIONS] },
];

const sideOf = (value: number | string | undefined): BandSide | null => {
  if (typeof value !== 'string' || !value) return null;
  try {
    const x = JSON.parse(value) as BandSide;
    return x && x.parent && Array.isArray(x.edges)
      ? { parent: { node: x.parent.node, side: x.parent.side }, edges: x.edges.filter(n => typeof n === 'string') }
      : null;
  } catch {
    return null;
  }
};

const text = (side: BandSide): string => JSON.stringify({ parent: side.parent, edges: side.edges });
const bodyOf = (ctx: Ctx, side: BandSide): BodyResult | undefined =>
  ctx.bodies.find(b => b.key === bodyKeyFor(ctx.doc.nodes, side.parent.node, side.parent.side));
const edgesNamed = (body: BodyResult, names: readonly string[]): DisplayEdge[] =>
  body.mesh.edges.filter(e => e.names.some(n => names.includes(n)));
const ptKey = (p: Vec3) => p.map(x => Math.round(x * 1e4)).join(',');

function closure(edges: readonly DisplayEdge[]): 'open' | 'closed' {
  const count = new Map<string, number>();
  for (const e of edges) for (const p of [e.a, e.b]) count.set(ptKey(p), (count.get(ptKey(p)) ?? 0) + 1);
  return edges.length > 0 && [...count.values()].every(n => n === 2) ? 'closed' : 'open';
}

const names = (edges: readonly DisplayEdge[]): string[] => [...new Set(edges.flatMap(e => e.names))];

function faceEdges(body: BodyResult, face: number): DisplayEdge[] | string {
  const edges = body.mesh.edges.filter(e => e.faces[0] === face || e.faces[1] === face);
  if (!edges.length) return 'That face has no edges to use.';
  const parent = new Map<string, string>();
  const find = (k: string): string => { let r = k; while ((parent.get(r) ?? r) !== r) r = parent.get(r)!; parent.set(k, r); return r; };
  for (const e of edges) {
    const a = ptKey(e.a), b = ptKey(e.b);
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    parent.set(find(a), find(b));
  }
  if (new Set([...parent.keys()].map(find)).size > 1) return 'That face has several loops of edges: pick the edges of the one you mean.';
  return edges;
}

/** Extract either 1 side (Side A) or 2 sides (Side A + Side B) from initial selection. */
function initialSidesFromSelection(ctx: Ctx): { a: BandSide; b: BandSide | null } | string {
  const { edges, faces } = ctx.selection;
  if (ctx.selection.sketches?.length || (ctx.selection.bodies.length && !edges.length && !faces.length)) {
    return 'Pick the first edge chain (or select 2 edges across bodies to blend immediately).';
  }
  if (edges.length && faces.length) return 'Pick edges or faces, not both.';

  if (faces.length) {
    if (faces.length === 1) {
      const body = ctx.bodies[faces[0].body];
      if (!body) return 'Pick edges or a face on a body.';
      const f = faceEdges(body, body.mesh.faces[faces[0].face]?.index ?? faces[0].face);
      if (typeof f === 'string') return f;
      const n = names(f);
      if (!n.length || n.length > BAND_MAX_EDGES) return `A chain needs 1 to ${BAND_MAX_EDGES} named edges.`;
      return { a: { parent: refOf(body), edges: n }, b: null };
    }
    if (faces.length === 2) {
      const b0 = ctx.bodies[faces[0].body], b1 = ctx.bodies[faces[1].body];
      if (!b0 || !b1) return 'Pick faces on valid bodies.';
      const f0 = faceEdges(b0, b0.mesh.faces[faces[0].face]?.index ?? faces[0].face);
      const f1 = faceEdges(b1, b1.mesh.faces[faces[1].face]?.index ?? faces[1].face);
      if (typeof f0 === 'string') return f0;
      if (typeof f1 === 'string') return f1;
      const n0 = names(f0), n1 = names(f1);
      if (!n0.length || !n1.length) return 'Pick faces with named edges.';
      if (n0.some(e => n1.includes(e))) return 'Pick two separate faces that do not share an edge.';
      return { a: { parent: refOf(b0), edges: n0 }, b: { parent: refOf(b1), edges: n1 } };
    }
    return 'Pick 1 or 2 faces (or edge chains) to blend.';
  }

  if (!edges.length) return 'Pick the first edge chain (or select 2 edges to blend immediately).';

  const byBody = new Map<number, DisplayEdge[]>();
  for (const es of edges) {
    const body = ctx.bodies[es.body];
    const de = body?.mesh.edges[es.edge];
    if (!body || !de) continue;
    const list = byBody.get(es.body);
    if (list) list.push(de);
    else byBody.set(es.body, [de]);
  }
  const bodyIds = [...byBody.keys()];
  if (bodyIds.length === 2) {
    const b0 = ctx.bodies[bodyIds[0]], b1 = ctx.bodies[bodyIds[1]];
    const n0 = names(byBody.get(bodyIds[0])!), n1 = names(byBody.get(bodyIds[1])!);
    if (!n0.length || !n1.length) return 'Pick edges with names.';
    if (n0.length > BAND_MAX_EDGES || n1.length > BAND_MAX_EDGES) return `A chain has at most ${BAND_MAX_EDGES} edges.`;
    return { a: { parent: refOf(b0), edges: n0 }, b: { parent: refOf(b1), edges: n1 } };
  }
  if (bodyIds.length === 1) {
    const body = ctx.bodies[bodyIds[0]];
    const list = byBody.get(bodyIds[0])!;
    // If exactly 2 disconnected edges on the same body are selected, auto-pair them as Side A & Side B!
    if (list.length === 2) {
      const shareEndpoint = [list[0].a, list[0].b].some(p => [list[1].a, list[1].b].some(q => ptKey(p) === ptKey(q)));
      if (!shareEndpoint) {
        const n0 = names([list[0]]), n1 = names([list[1]]);
        if (n0.length && n1.length && !n0.some(e => n1.includes(e))) {
          return { a: { parent: refOf(body), edges: n0 }, b: { parent: refOf(body), edges: n1 } };
        }
      }
    }
    const n = names(list);
    if (!n.length) return 'Pick edges with names.';
    if (n.length > BAND_MAX_EDGES) return `A chain has at most ${BAND_MAX_EDGES} edges.`;
    return { a: { parent: refOf(body), edges: n }, b: null };
  }
  return 'Pick edges on 1 or 2 bodies to blend.';
}

function sideText(ctx: Ctx, side: BandSide | null, what: string): { label: string; text: string; done: boolean } {
  if (!side || !side.edges.length) {
    return { label: what, text: what === 'Side A' ? 'pick edges or a face' : 'click the second edge chain or face', done: false };
  }
  const body = bodyOf(ctx, side), list = body ? edgesNamed(body, side.edges) : [];
  return {
    label: what,
    text: `${side.edges.length} edge${side.edges.length === 1 ? '' : 's'} on ${body ? body.key : `feature ${side.parent.node}`}${list.length ? ` (${closure(list)})` : ''}`,
    done: true,
  };
}

function pickInto(
  ctx: Ctx,
  v: Values,
  which: 'a' | 'b',
  hit: { face: FaceSel | null; edge: EdgeSel | null },
  other: BandSide | null,
  tooLate?: (b: BodyResult) => string | null,
): Values | { error: string } | null {
  let body: BodyResult | undefined, list: DisplayEdge[] = [];
  if (hit.edge) {
    body = ctx.bodies[hit.edge.body];
    const e = body?.mesh.edges[hit.edge.edge];
    if (!body || !e) return null;
    const single = v.chain === 'single';
    list = (single ? [e.index] : edgeChain(body.mesh, e.index)).flatMap(i => body!.mesh.edges[i] ? [body!.mesh.edges[i]] : []);
  } else if (hit.face) {
    body = ctx.bodies[hit.face.body];
    if (!body) return null;
    const f = faceEdges(body, body.mesh.faces[hit.face.face]?.index ?? hit.face.face);
    if (typeof f === 'string') return { error: f };
    list = f;
  } else return null;

  const late = tooLate?.(body);
  if (late) return { error: late };
  const parent = refOf(body), add = names(list), held = sideOf(v[which]);
  if (other && add.some(n => other.edges.includes(n))) {
    return { error: `That edge is already on side ${which === 'a' ? 'B' : 'A'}: pick a separate edge.` };
  }
  const same = held && held.parent.node === parent.node && held.parent.side === parent.side;
  let edges: string[];
  if (!same) edges = add;
  else if (add.every(n => held.edges.includes(n))) edges = held.edges.filter(n => !add.includes(n));
  else edges = [...held.edges, ...add.filter(n => !held.edges.includes(n))];
  if (edges.length > BAND_MAX_EDGES) return { error: `A chain has at most ${BAND_MAX_EDGES} edges.` };
  return { ...v, [which]: edges.length ? text({ parent, edges }) : '' };
}

function sideCenter(ctx: Ctx, side: BandSide | null): Vec3 | null {
  if (!side) return null;
  const body = bodyOf(ctx, side);
  if (!body) return null;
  const edges = edgesNamed(body, side.edges);
  if (!edges.length) return null;
  let x = 0, y = 0, z = 0;
  for (const e of edges) {
    x += (e.a[0] + e.b[0]) * 0.5;
    y += (e.a[1] + e.b[1]) * 0.5;
    z += (e.a[2] + e.b[2]) * 0.5;
  }
  return [x / edges.length, y / edges.length, z / edges.length];
}

function blendHandles(ctx: Ctx, values: Values): HandleSpec[] {
  if (values.continuity === 'g0') return [];
  const a = sideOf(values.a), b = sideOf(values.b);
  const cA = sideCenter(ctx, a);
  const cB = sideCenter(ctx, b);
  if (!cA || !cB) return [];
  const dx = cB[0] - cA[0], dy = cB[1] - cA[1], dz = cB[2] - cA[2];
  const chord = Math.hypot(dx, dy, dz);
  if (!(chord > 1e-4)) return [];
  const dirA: Vec3 = [dx / chord, dy / chord, dz / chord];
  const dirB: Vec3 = [-dirA[0], -dirA[1], -dirA[2]];
  const b1 = Number(values.bulge1 ?? 1);
  const b2 = Number(values.bulge2 ?? 1);
  const span = Math.max(2, chord * 0.28);
  const out: HandleSpec[] = [];
  if (Number.isFinite(b1)) {
    out.push({
      key: 'bulge1',
      at: [cA[0] + dirA[0] * span * b1, cA[1] + dirA[1] * span * b1, cA[2] + dirA[2] * span * b1],
      dir: dirA,
      scale: 1 / span,
      min: 0.1,
      max: 3,
      step: 0.1,
    });
  }
  if (Number.isFinite(b2)) {
    out.push({
      key: 'bulge2',
      at: [cB[0] + dirB[0] * span * b2, cB[1] + dirB[1] * span * b2, cB[2] + dirB[2] * span * b2],
      dir: dirB,
      scale: 1 / span,
      min: 0.1,
      max: 3,
      step: 0.1,
    });
  }
  return out;
}

function continuityOf(raw: unknown): BlendContinuity {
  return raw === 'g0' || raw === 'g2' ? raw : 'g1';
}

function nodeOf(values: Values): BlendNode {
  const a = sideOf(values.a), b = sideOf(values.b);
  if (!a?.edges.length || !b?.edges.length) throw refusal('VALUE', 'Blend surface: pick Side A and Side B.');
  const continuity = continuityOf(values.continuity);
  const bulge1 = Number(values.bulge1 ?? 1);
  const bulge2 = Number(values.bulge2 ?? 1);
  if (!Number.isFinite(bulge1) || bulge1 < 0.05 || bulge1 > 4) throw refusal('VALUE', 'Blend surface: Bulge A must be between 0.05 and 4.');
  if (!Number.isFinite(bulge2) || bulge2 < 0.05 || bulge2 > 4) throw refusal('VALUE', 'Blend surface: Bulge B must be between 0.05 and 4.');
  return {
    kind: 'blend-surface',
    version: 1,
    a: { parent: { ...a.parent }, edges: [...a.edges] },
    b: { parent: { ...b.parent }, edges: [...b.edges] },
    continuity,
    ...(continuity !== 'g0' && bulge1 !== 1 ? { bulge1 } : {}),
    ...(continuity !== 'g0' && bulge2 !== 1 ? { bulge2 } : {}),
    ...(continuity !== 'g0' && values.flipA === 'yes' ? { flipA: true as const } : {}),
    ...(continuity !== 'g0' && values.flipB === 'yes' ? { flipB: true as const } : {}),
    ...(values.reverse === 'yes' ? { reverse: true as const } : {}),
  };
}

function checked(node: BlendNode, nodes: readonly ModelNode[], doc: StudioDoc): BlendNode {
  const why = blendSurfaceNodeProblem(node, nodes, doc.parameters);
  if (why) throw refusal('VALUE', why);
  return node;
}

const steps = (ctx: Ctx, v: Values) => {
  const a = sideOf(v.a), b = sideOf(v.b);
  const cont = continuityOf(v.continuity).toUpperCase();
  return [
    sideText(ctx, a, 'Side A'),
    sideText(ctx, b, 'Side B'),
    { label: 'Blend', text: `${cont} · Bulge ${v.bulge1 ?? 1} / ${v.bulge2 ?? 1}`, done: Boolean(a?.edges.length && b?.edges.length) },
  ];
};

const BLEND_OK = { ok: true as const };
const BLEND_CHANGED = { ok: false as const, reason: 'The blend surface changed. Select it again.' };

export const blendSurfaceCommand: Command = {
  id: 'blend-surface',
  label: 'Blend surface',
  icon: 'cad-blend-surface',
  group: 'create',
  hint: HINT,
  keywords: 'blend surface bridge tangent curvature g1 g2 smooth transition fillet skin',
  available: ctx => {
    const s = initialSidesFromSelection(ctx);
    return typeof s === 'string' ? { ok: false, reason: s } : BLEND_OK;
  },
  fields: () => BLEND_CREATE_FIELDS,
  defaults: ctx => {
    const s = initialSidesFromSelection(ctx);
    return {
      a: typeof s === 'string' ? '' : text(s.a),
      b: typeof s === 'string' || !s.b ? '' : text(s.b),
      continuity: 'g1',
      bulge1: 1,
      bulge2: 1,
      flipA: 'no',
      flipB: 'no',
      reverse: 'no',
      chain: 'single',
    };
  },
  steps,
  handles: blendHandles,
  onPick: (ctx, v, hit) => pickInto(ctx, v, 'b', hit, sideOf(v.a)),
  build(ctx, values) {
    const node = checked(nodeOf(values), ctx.doc.nodes, ctx.doc);
    return captureSignatures(withNode(ctx.doc, node), ctx.bodies);
  },
};

/** Edit of a stored blend surface: continuity, bulge 1/2, flips, reverse, and re-pick sides. */
export class BlendSurfaceEdit implements Command {
  readonly id = 'edit';
  readonly label = 'Edit Blend surface';
  readonly icon = 'cad-blend-surface';
  readonly group = 'modify';
  readonly hint = HINT;
  constructor(private readonly index: number, private readonly authoredId: string | undefined) {}
  private node(ctx: Ctx): BlendNode {
    const node = ctx.doc.nodes[this.index];
    if (!node || node.kind !== 'blend-surface' || node.id !== this.authoredId) {
      throw refusal('BAD_REFERENCE', 'The blend surface changed. Select it again.');
    }
    return node;
  }
  available(ctx: Ctx): { ok: true } | { ok: false; reason: string } {
    try { this.node(ctx); return BLEND_OK; } catch { return BLEND_CHANGED; }
  }
  fields(): Field[] { return BLEND_EDIT_FIELDS; }
  defaults(ctx: Ctx): Values {
    const n = this.node(ctx);
    return {
      a: text(n.a),
      b: text(n.b),
      continuity: n.continuity ?? 'g1',
      bulge1: n.bulge1 ?? 1,
      bulge2: n.bulge2 ?? 1,
      flipA: n.flipA ? 'yes' : 'no',
      flipB: n.flipB ? 'yes' : 'no',
      reverse: n.reverse ? 'yes' : 'no',
      repick: 'keep',
      chain: 'single',
    };
  }
  derive(ctx: Ctx, values: Values, changed: readonly string[]): Values {
    if (!changed.includes('repick')) return values;
    const n = this.node(ctx);
    return { ...values, a: values.repick === 'a' ? '' : text(n.a), b: values.repick === 'b' ? '' : text(n.b) };
  }
  steps(ctx: Ctx, v: Values) { return steps(ctx, v); }
  handles(ctx: Ctx, v: Values) { return blendHandles(ctx, v); }
  onPick(ctx: Ctx, v: Values, hit: { face: FaceSel | null; edge: EdgeSel | null }): Values | { error: string } | null {
    if (v.repick !== 'a' && v.repick !== 'b') return null;
    const which = v.repick;
    const late = (b: BodyResult) => {
      const r = refOf(b);
      return r.node >= this.index ? `Roll back to feature ${this.index - 1} to re-pick on this body: it was made at or after the blend.` : null;
    };
    return pickInto(ctx, v, which, hit, sideOf(which === 'a' ? v.b : v.a), late);
  }
  build(ctx: Ctx, values: Values): StudioDoc {
    const before = this.node(ctx);
    const next = checked(nodeOf(values), ctx.doc.nodes.slice(0, this.index), ctx.doc);
    const same = (x: BandSide, y: BandSide) => JSON.stringify(x) === JSON.stringify(y);
    const kept = new Set([...(same(next.a, before.a) ? next.a.edges : []), ...(same(next.b, before.b) ? next.b.edges : [])]);
    const node: BlendNode = { ...before, ...next, ...(before.id !== undefined ? { id: before.id } : {}) };
    if (next.bulge1 === undefined) delete node.bulge1;
    if (next.bulge2 === undefined) delete node.bulge2;
    if (!next.flipA) delete node.flipA;
    if (!next.flipB) delete node.flipB;
    if (!next.reverse) delete node.reverse;
    if (before.sigs) {
      const sigs = Object.fromEntries(Object.entries(before.sigs).filter(([name]) => kept.has(name)));
      if (Object.keys(sigs).length) node.sigs = sigs;
      else delete node.sigs;
    }
    if (before.rematched) delete node.rematched;
    if (before.held !== undefined) { delete node.held; delete node.suppressed; }
    const nodes = [...ctx.doc.nodes];
    nodes[this.index] = node;
    const doc = { ...ctx.doc, nodes };
    let bodies = ctx.bodies;
    if (![next.a.parent, next.b.parent].every(p => bodies.some(x => x.key === bodyKeyFor(nodes, p.node, p.side)))) {
      const r = evaluateDoc(prefixDoc(doc, this.index), 0);
      if (r.ok) bodies = r.bodies;
    }
    return captureSignatures(doc, bodies);
  }
}

export function blendSurfaceEditCommand(index: number, node: BlendNode): Command {
  return new BlendSurfaceEdit(index, node.id);
}
