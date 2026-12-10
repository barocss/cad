// Shafts (R12c.3a, D156): steps along an axis with shoulder fillets and end chamfers, a keyseat on one step and a ring
// groove on another. Every size is the user's: the prefills (a 6 × 3.5 seat on Ø20, a Ø19 × 1.3 groove on Ø20) are
// estimates for a first try, said so in their labels — key and ring sizes come from the user's own rows (none built in).
import { featureLabel } from '../doc/labels';
import { leafBodies, withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { bodyKeyFor } from '../doc/ids';
import { bearingContextOf, checkBearingHousingRef, type BearingAssemblyContext, type BearingAssemblyInput, type BearingHousingRef } from '../engine/bearingContext';
import { ringRowsFor } from '../engine/rings';
import { refusal, refused } from '../engine/refusal';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';
import type { Vec3 } from '../engine/mesh';

const ok = { ok: true as const };
const MAX = 5;
const n = (v: Values, k: string) => Number(v[k]);
const count = (v: Values | undefined) => Math.max(1, Math.min(MAX, Math.round(Number(v?.n ?? 3)) || 3));
const r1 = (v: number) => Math.round(v * 10) / 10;
const beside = (ctx: Ctx, gap: number) => {
  const right = ctx.bodies.reduce((m, b) => Math.max(m, b.mesh.bounds.max[0]), -Infinity);
  return { x: Number.isFinite(right) ? r1(right + gap) : 0, y: 0, z: 0 };
};
const orthoBasis = (a: readonly number[]): [Vec3, Vec3] => {
  const len = Math.hypot(a[0], a[1], a[2]) || 1;
  const ax = a[0] / len, ay = a[1] / len, az = a[2] / len;
  const ref: Vec3 = Math.abs(ax) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const ux = ay * ref[2] - az * ref[1], uy = az * ref[0] - ax * ref[2], uz = ax * ref[1] - ay * ref[0];
  const ul = Math.hypot(ux, uy, uz) || 1;
  const u: Vec3 = [ux / ul, uy / ul, uz / ul];
  const w: Vec3 = [ay * u[2] - az * u[1], az * u[0] - ax * u[2], ax * u[1] - ay * u[0]];
  return [u, w];
};

const onPositive = (key: string) => (v: Values) => Number(v[key]) > 0;
const SHAFT_FIELDS: readonly Field[] = (() => {
  const steps: Field[] = [];
  for (let i = 1; i <= MAX; i++) {
    const when = (v: Values) => count(v) >= i;
    steps.push(
      { key: `d${i}`, label: `Step ${i} Ø`, kind: 'mm', min: 0.5, when },
      { key: `l${i}`, label: `Step ${i} length`, kind: 'mm', min: 0.5, when },
    );
  }
  return [
    { key: 'n', label: 'Steps', kind: 'count', min: 1, max: MAX }, ...steps,
    { key: 'r', label: 'Shoulder fillets (0: none)', kind: 'mm', min: 0 }, { key: 'c', label: 'End chamfers (0: none)', kind: 'mm', min: 0 },
    { key: 'ks', label: 'Keyseat on step (0: none)', kind: 'count', min: 0, max: MAX },
    { key: 'kb', label: 'Keyseat width (estimate)', kind: 'mm', min: 0.1, when: onPositive('ks') }, { key: 'kt', label: 'Keyseat depth t1 (estimate)', kind: 'mm', min: 0.1, when: onPositive('ks') },
    { key: 'kl', label: 'Keyseat length', kind: 'mm', min: 0.1, when: onPositive('ks') }, { key: 'ko', label: 'Keyseat from the step\'s start', kind: 'mm', min: 0, when: onPositive('ks') },
    { key: 'ke', label: 'Keyseat ends', kind: 'choice', options: [{ value: 'end-mill', label: 'End-milled (rounded)' }, { value: 'square', label: 'Square' }, { value: 'disc', label: 'Disc cutter run-out' }], when: onPositive('ks') },
    { key: 'kr', label: 'Disc cutter radius', kind: 'mm', min: 0.1, when: v => onPositive('ks')(v) && v.ke === 'disc' },
    { key: 'gs', label: 'Ring groove on step (0: none)', kind: 'count', min: 0, max: MAX },
    { key: 'gd', label: 'Groove Ø (estimate)', kind: 'mm', min: 0.1, when: onPositive('gs') }, { key: 'gw', label: 'Groove width (estimate)', kind: 'mm', min: 0.1, when: onPositive('gs') }, { key: 'ga', label: 'Groove from the step\'s start', kind: 'mm', min: 0, when: onPositive('gs') },
    { key: 'hd', label: 'Cross hole Ø (0: none)', kind: 'mm', min: 0 },
    { key: 'hz', label: 'Cross hole at Z', kind: 'mm', min: 0.1, when: onPositive('hd') },
    { key: 'ha', label: 'Cross hole angle', kind: 'deg', min: -360, max: 360, when: onPositive('hd') },
    { key: 'x', label: 'Axis X', kind: 'mm' }, { key: 'y', label: 'Axis Y', kind: 'mm' }, { key: 'z', label: 'At Z', kind: 'mm' },
  ];
})();
const KEYWAY_FIELDS: readonly Field[] = [
  { key: 'b', label: 'Width (estimate)', kind: 'mm', min: 0.1 },
  { key: 't2', label: 'Depth t2 (estimate)', kind: 'mm', min: 0.1 },
  { key: 'angle', label: 'Angle about the bore', kind: 'deg' },
];
const KEYWAY_DEFAULTS: Values = { b: 6, t2: 2.8, angle: 0 };
const PIN_DEFAULTS: Values = { hole: 1, d: 0, L: 0 };
const SHAFT_BASE_DEFAULTS = {
  n: 3, d1: 20, l1: 30, d2: 25, l2: 40, d3: 20, l3: 25, d4: 20, l4: 20, d5: 20, l5: 20,
  r: 0.5, c: 0.5, ks: 1, kb: 6, kt: 3.5, kl: 18, ko: 6, ke: 'end-mill', kr: 8,
  gs: 3, gd: 19, gw: 1.3, ga: 18, hd: 0, hz: 50, ha: 0,
} as const;
const EMPTY_SHAFT_FALLBACK: Extract<ModelNode, { kind: 'shaft' }> = { kind: 'shaft', steps: [], center: [0, 0], generator: 'shaft@0' };
const KEY_ENDS_OPTIONS = [
  { value: 'auto', label: 'The seat\'s (round in an end-milled seat)' },
  { value: 'round', label: 'Round' },
  { value: 'square', label: 'Square' },
] as const;
const NONE_OPTION = { value: 'none', label: 'None' } as const;
const RING_ROW_NONE_OPTION = { value: 'none', label: 'None (an estimate)' } as const;
const BEARING_AGAINST_OPTIONS = [
  { value: 'start', label: 'The step\'s start' },
  { value: 'end', label: 'The step\'s end' },
] as const;
const EMPTY_HOUSING_PATCH: { housing?: number; housingRef?: BearingHousingRef } = {};

const shaftCommand: Command = {
  id: 'shaft', label: 'Shaft', icon: 'cad-shaft', group: 'create', keywords: 'shaft stepped axle turned',
  hint: 'A stepped shaft along Z, revolved exactly: steps of your diameters and lengths, shoulder fillets, end chamfers, a keyseat on one step and a ring groove on another (cut by exact Booleans). The prefilled key and ring sizes are estimates: your own rows give them. Not validated for manufacturing',
  available: () => ok,
  fields: () => SHAFT_FIELDS,
  // (An output shaft: a keyed Ø20 seat for a hub, a Ø25 bearing journal shouldered both ways, a Ø20 end with a ring groove.)
  defaults: ctx => ({ ...SHAFT_BASE_DEFAULTS, ...beside(ctx, 25) }),
  place: (v, [x, y, z]) => ({ ...v, x, y, z }),
  handles: (_, v): HandleSpec[] => {
    const k = count(v), x = n(v, 'x') || 0, y = n(v, 'y') || 0, z0 = n(v, 'z') || 0;
    const out: HandleSpec[] = [{ key: 'x', at: [x, y, z0], dir: [1, 0, 0], pair: { key: 'y', dir: [0, 1, 0] } }];
    let zCur = z0;
    for (let i = 1; i <= k; i++) {
      const d = Math.max(0.5, n(v, `d${i}`) || 20), l = Math.max(0.5, n(v, `l${i}`) || 20);
      out.push(
        { key: `d${i}`, at: [x + d / 2, y, zCur + l / 2], dir: [1, 0, 0], scale: 2, min: 0.5, step: 0.5 },
        { key: `l${i}`, at: [x, y + d / 2, zCur + l], dir: [0, 0, 1], min: 0.5, step: 1 },
      );
      zCur += l;
    }
    return out;
  },
  build: (ctx, v) => {
    const k = count(v), r = n(v, 'r'), c = n(v, 'c'), ks = Math.round(n(v, 'ks')), gs = Math.round(n(v, 'gs'));
    const hd = n(v, 'hd'), hz = n(v, 'hz'), ha = n(v, 'ha');
    const steps = Array.from({ length: k }, (_, i) => {
      const s: { diameter: number; length: number; fillet?: number; grooves?: { diameter: number; width: number; at: number }[]; keyseats?: { width: number; depth: number; length: number; offset: number; ends: 'square' | 'end-mill' | 'disc'; cutterRadius?: number }[] } = { diameter: n(v, `d${i + 1}`), length: n(v, `l${i + 1}`) };
      if (r > 0 && i < k - 1) s.fillet = r;
      if (ks === i + 1) { const ends = v.ke === 'square' || v.ke === 'disc' ? v.ke : 'end-mill'; s.keyseats = [{ width: n(v, 'kb'), depth: n(v, 'kt'), length: n(v, 'kl'), offset: n(v, 'ko'), ends, ...(ends === 'disc' ? { cutterRadius: n(v, 'kr') } : {}) }]; }
      if (gs === i + 1) s.grooves = [{ diameter: n(v, 'gd'), width: n(v, 'gw'), at: n(v, 'ga') }];
      return s;
    });
    const holes = hd > 0 ? [{ diameter: hd, at: hz, ...(ha ? { angle: ha } : {}) }] : undefined;
    return withNode(ctx.doc, { kind: 'shaft', steps, ...(c > 0 ? { chamfers: [c, c] as [number, number] } : {}), ...(holes ? { holes } : {}), center: [n(v, 'x'), n(v, 'y')], ...(n(v, 'z') ? { from: n(v, 'z') } : {}), generator: 'shaft@0' });
  },
};


// ---- R12c.3b (D157): what goes on a shaft ----------------------------------------------------------------------------

/** The one picked body when it is a shaft as made: its node and index. */
function pickedShaft(ctx: Ctx): { node: Extract<ModelNode, { kind: 'shaft' }>; index: number } | null {
  const picked = new Set<number>(ctx.selection.bodies); ctx.selection.faces.forEach(f => picked.add(f.body));
  if (picked.size !== 1) return null;
  const ref = ctx.bodies[[...picked][0]]?.ref, node = ref ? ctx.doc.nodes[ref.node] : undefined;
  return node?.kind === 'shaft' && ref!.side === 'solid' ? { node, index: ref!.node } : null;
}
const seatsOf = (s: Extract<ModelNode, { kind: 'shaft' }>) => s.steps.flatMap(x => x.keyseats ?? []);
/** Each step's ring grooves, in order, with the step's diameter (a ring row's shaft size, O139). */
const groovesOf = (s: Extract<ModelNode, { kind: 'shaft' }>) => s.steps.flatMap(x => (x.grooves ?? []).map(g => ({ ...g, shaftDiameter: Number(x.diameter) })));
const no = (reason: string) => ({ ok: false as const, reason });
const NO_SHAFT_SELECTED = no('Select a shaft (from the Shaft command).');
const NO_SHAFT_KEYSEAT = no('The shaft has no keyseat: give it one (edit the shaft).');
const NO_HUB_BORE = no('Select one bore (a cylindrical hole\'s face) of the hub.');
const NO_RING_GROOVE = no('The shaft has no ring groove: give it one (edit the shaft).');
const NO_CROSS_HOLE = no('The shaft has no cross hole: give it one (edit the shaft).');
const NO_BEARING_ROWS = no('Load your bearing rows first (Library panel, BEARINGS): none is built in.');

const keyCommand: Command = {
  id: 'key', label: 'Key', icon: 'cad-key', group: 'create', keywords: 'key parallel feather',
  hint: 'A parallel key in a keyseat of the selected shaft — its height yours, its width and length the seat\'s unless given — checked against the seat and, with a hub keyway, against its width and the clearance over its top. Not validated for manufacturing',
  available: ctx => { const s = pickedShaft(ctx); return !s ? NO_SHAFT_SELECTED : seatsOf(s.node).length ? ok : NO_SHAFT_KEYSEAT; },
  fields: ctx => {
    const ways = ctx.doc.nodes.map((n, i) => ({ n, i })).filter(x => x.n.kind === 'keyway');
    return [{ key: 'seat', label: 'Keyseat', kind: 'count', min: 1, max: Math.max(1, seatsOf(pickedShaft(ctx)?.node ?? EMPTY_SHAFT_FALLBACK).length) },
      { key: 'h', label: 'Height (estimate)', kind: 'mm', min: 0.1 }, { key: 'b', label: 'Width (0: the seat\'s)', kind: 'mm', min: 0 }, { key: 'l', label: 'Length (0: the seat\'s)', kind: 'mm', min: 0 },
      { key: 'ends', label: 'Ends', kind: 'choice', options: KEY_ENDS_OPTIONS },
      { key: 'hub', label: 'Hub keyway', kind: 'choice', options: [NONE_OPTION, ...ways.map(w => ({ value: String(w.i), label: `n${w.i}: ${featureLabel(w.n, w.i, ctx.doc.nodes)}` }))] }];
  },
  defaults: ctx => { const ways = ctx.doc.nodes.map((n, i) => ({ n, i })).filter(x => x.n.kind === 'keyway'); return { seat: 1, h: 6, b: 0, l: 0, ends: 'auto', hub: ways.length ? String(ways[ways.length - 1].i) : 'none' }; },
  build: (ctx, v) => {
    const s = pickedShaft(ctx)!, b = n(v, 'b'), l = n(v, 'l');
    return withNode(ctx.doc, { kind: 'key', shaft: s.index, keyseat: Math.round(n(v, 'seat')), height: n(v, 'h'), ...(b > 0 ? { width: b } : {}), ...(l > 0 ? { length: l } : {}), ...(v.ends === 'round' || v.ends === 'square' ? { ends: v.ends } : {}), ...(v.hub !== 'none' && v.hub !== undefined ? { hub: Number(v.hub) } : {}) });
  },
};

/** The one picked face when it is a bore (a cylinder whose material lies outside it): its body's ref and name. */
function pickedBore(ctx: Ctx): { ref: NonNullable<Ctx['bodies'][number]['ref']>; name: string; c: Vec3; a: Vec3; r: number } | null {
  if (ctx.selection.faces.length !== 1) return null;
  const f = ctx.selection.faces[0], body = ctx.bodies[f.body], face = body?.mesh.faces[f.face];
  if (!body?.ref || face?.exact?.kind !== 'cylinder') return null;
  const e = face.exact, d = [face.centroid[0] - e.c[0], face.centroid[1] - e.c[1], face.centroid[2] - e.c[2]], along = d[0] * e.a[0] + d[1] * e.a[1] + d[2] * e.a[2], radial = [d[0] - e.a[0] * along, d[1] - e.a[1] * along, d[2] - e.a[2] * along];
  // (A bore's outward normal points to its axis.)
  const isBore = e.out !== undefined ? e.out < 0 : radial[0] * face.normal[0] + radial[1] * face.normal[1] + radial[2] * face.normal[2] < 0;
  // Project face centroid onto cylinder axis so handles sit at the bore's mid-height instead of axis origin.
  const midC: Vec3 = [e.c[0] + e.a[0] * along, e.c[1] + e.a[1] * along, e.c[2] + e.a[2] * along];
  return isBore ? { ref: body.ref, name: face.name, c: midC, a: [e.a[0], e.a[1], e.a[2]], r: e.r } : null;
}
const keywayCommand: Command = {
  id: 'keyway', label: 'Keyway', icon: 'cad-key', group: 'modify', keywords: 'keyway hub broach',
  hint: 'A keyway cut into the selected bore of a hub, through its length: its width and depth t2 from the bore\'s surface are yours (the prefills are estimates); a key in the shaft\'s seat is checked against it',
  available: ctx => pickedBore(ctx) ? ok : NO_HUB_BORE,
  fields: () => KEYWAY_FIELDS,
  defaults: () => KEYWAY_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = pickedBore(ctx);
    if (!p) return [];
    const [u, w] = orthoBasis(p.a);
    const rad = (n(v, 'angle') || 0) * Math.PI / 180;
    const cs = Math.cos(rad), sn = Math.sin(rad);
    const dir: Vec3 = [u[0] * cs + w[0] * sn, u[1] * cs + w[1] * sn, u[2] * cs + w[2] * sn];
    const tan: Vec3 = [-u[0] * sn + w[0] * cs, -u[1] * sn + w[1] * cs, -u[2] * sn + w[2] * cs];
    const t2 = Math.max(0.1, n(v, 't2') || 2.8);
    const arcR = Math.max(p.r + 6, 12);
    const arcFrom: Vec3 = [p.c[0] + u[0] * arcR, p.c[1] + u[1] * arcR, p.c[2] + u[2] * arcR];
    return [
      { key: 't2', at: [p.c[0] + dir[0] * (p.r + t2), p.c[1] + dir[1] * (p.r + t2), p.c[2] + dir[2] * (p.r + t2)], dir, min: 0.1, step: 0.2 },
      { key: 'angle', at: [p.c[0] + dir[0] * arcR, p.c[1] + dir[1] * arcR, p.c[2] + dir[2] * arcR], dir: tan, min: -360, max: 360, step: 5, arc: { centre: p.c, axis: p.a, from: arcFrom } },
    ];
  },
  build: (ctx, v) => { const p = pickedBore(ctx)!; return withNode(ctx.doc, { kind: 'keyway', parent: { node: p.ref.node, side: p.ref.side }, face: p.name, width: n(v, 'b'), depth: n(v, 't2'), ...(n(v, 'angle') ? { angle: n(v, 'angle') } : {}) }); },
};

const ringCommand: Command = {
  id: 'retaining-ring', label: 'Retaining ring', icon: 'cad-key', group: 'create', keywords: 'retaining ring circlip snap ring',
  hint: 'A retaining ring\'s envelope in a groove of the selected shaft — its thickness and outer diameter from your ring\'s row (the prefills are estimates) — checked against the groove\'s width',
  available: ctx => { const s = pickedShaft(ctx); return !s ? NO_SHAFT_SELECTED : groovesOf(s.node).length ? ok : NO_RING_GROOVE; },
  fields: ctx => [{ key: 'groove', label: 'Groove', kind: 'count', min: 1, max: Math.max(1, groovesOf(pickedShaft(ctx)?.node ?? EMPTY_SHAFT_FALLBACK).length) },
    { key: 's', label: 'Thickness (estimate)', kind: 'mm', min: 0.05 }, { key: 'D', label: 'Outer Ø (estimate)', kind: 'mm', min: 0.5 },
    // (O139: the user's ring row it is checked against — none built in; none: an estimate.)
    { key: 'row', label: 'Ring row', kind: 'choice', options: [...(ctx.doc.rings?.rows ?? []).map(r => ({ value: r.id, label: `${r.designation ?? r.id} · Ø${r.shaftDiameter} shaft, groove Ø${r.grooveDiameter} × ${r.grooveWidth}${r.estimate ? ' (estimate)' : ''}` })), RING_ROW_NONE_OPTION] }],
  defaults: ctx => {
    const s = pickedShaft(ctx), g = groovesOf(s?.node ?? EMPTY_SHAFT_FALLBACK)[0];
    // (The row for the first groove's sizes, when the person has one.)
    const row = g && s ? ringRowsFor(ctx.doc, g.shaftDiameter, Number(g.diameter))[0]?.id : undefined;
    return { groove: 1, s: g ? Math.max(0.1, +(g.width - 0.1).toFixed(3)) : 1.2, D: g ? +(g.diameter + 5).toFixed(3) : 24, row: row ?? 'none' };
  },
  handles: (ctx, v): HandleSpec[] => {
    const s = pickedShaft(ctx);
    if (!s) return [];
    const targetIdx = Math.max(1, Math.round(n(v, 'groove') || 1));
    let z = Number(s.node.from ?? 0), seen = 0, gz = z;
    for (const step of s.node.steps) {
      for (const g of step.grooves ?? []) {
        seen++;
        if (seen === targetIdx) gz = z + Number(g.at) + Number(g.width) / 2;
      }
      z += Number(step.length);
    }
    const [cx, cy] = s.node.center, D = Math.max(0.5, n(v, 'D') || 24), thick = Math.max(0.05, n(v, 's') || 1.2);
    return [
      { key: 'D', at: [cx + D / 2, cy, gz], dir: [1, 0, 0], scale: 2, min: 0.5, step: 0.5 },
      { key: 's', at: [cx, cy + D / 2, gz + thick / 2], dir: [0, 0, 1], min: 0.05, step: 0.1 },
    ];
  },
  build: (ctx, v) => withNode(ctx.doc, { kind: 'retaining-ring', shaft: pickedShaft(ctx)!.index, groove: Math.round(n(v, 'groove')), thickness: n(v, 's'), outerDiameter: n(v, 'D'), ...(v.row && v.row !== 'none' ? { row: String(v.row) } : {}) }),
};

const pinCommand: Command = {
  id: 'pin', label: 'Dowel pin', icon: 'cad-key', group: 'create', keywords: 'dowel pin',
  hint: 'A pin in a cross hole of the selected shaft — the hole\'s diameter and the step\'s diameter as its length unless given; flat ends are not trimmed to the shaft surface; its fit on the hole by fit classes (Fit class, Fit pair) from your tables',
  available: ctx => { const s = pickedShaft(ctx); return !s ? NO_SHAFT_SELECTED : s.node.holes?.length ? ok : NO_CROSS_HOLE; },
  fields: ctx => [{ key: 'hole', label: 'Cross hole', kind: 'count', min: 1, max: Math.max(1, pickedShaft(ctx)?.node.holes?.length ?? 1) }, { key: 'd', label: 'Ø (0: the hole\'s)', kind: 'mm', min: 0 }, { key: 'L', label: 'Length (0: shaft step diameter)', kind: 'mm', min: 0 }],
  defaults: () => PIN_DEFAULTS,
  build: (ctx, v) => { const d = n(v, 'd'), L = n(v, 'L'); return withNode(ctx.doc, { kind: 'pin', shaft: pickedShaft(ctx)!.index, hole: Math.round(n(v, 'hole')), ...(d > 0 ? { diameter: d } : {}), ...(L > 0 ? { length: L } : {}) }); },
};

// ---- R12c.4 (D158): a bearing on a shaft's seat ----------------------------------------------------------------------

/** Existing Housing select values: numeric local indices stay compatible; external references are opaque JSON. */
export const bearingHousingValue = (ref: BearingHousingRef): string => `part:${JSON.stringify(ref)}`;
export function bearingHousingPatch(value: string): { housing?: number; housingRef?: BearingHousingRef } {
  if (value === 'none') return EMPTY_HOUSING_PATCH;
  if (value.startsWith('part:')) {
    let ref: unknown; try { ref = JSON.parse(value.slice(5)); } catch { throw refusal('BEARING_HOUSING_REFERENCE', 'invalid Housing choice'); }
    const [why] = checkBearingHousingRef(ref); if (why) throw refused(why); if (!ref) throw refusal('BEARING_HOUSING_REFERENCE', 'invalid Housing choice');
    return { housingRef: ref as BearingHousingRef };
  }
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw refusal('BEARING_HOUSING_REFERENCE', 'invalid local Housing index');
  return { housing: Number(value) };
}
export function bearingHousingOptions(nodes: readonly ModelNode[], assembly?: BearingAssemblyInput, context?: BearingAssemblyContext): { value: string; label: string }[] {
  const own = nodes.flatMap((n, i) => n.kind === 'sketch' || n.kind === 'driven-sketch' ? [] : [{ value: String(i), label: `n${i}: ${featureLabel(n, i, nodes)}` }]);
  const other: { value: string; label: string }[] = [];
  if (assembly || context) {
    const targets = assembly ? [{ id: 'base', name: 'base', doc: assembly.root }, ...(assembly.root.instances ?? []).filter(i => !i.hidden)] : context!.targets.filter(t => !t.hidden).map(t => ({ id: t.part, name: t.part, doc: t.doc }));
    const owner = assembly?.owner ?? context!.owner;
    for (const target of targets) if (target.id !== owner && (target.id === 'base' || !target.doc.instances?.length)) for (const b of leafBodies(target.doc.nodes)) {
      const n = target.doc.nodes[b.node]; if (n.kind === 'mesh') continue;
      const body = bodyKeyFor(target.doc.nodes, b.node, b.side);
      other.push({ value: bearingHousingValue({ part: target.id, body }), label: `${target.name} / ${body}: ${featureLabel(n, b.node, target.doc.nodes)}` });
    }
  }
  return [NONE_OPTION, ...own, ...other];
}

const bearingCommand: Command = {
  id: 'bearing', label: 'Bearing', icon: 'cad-bearing', group: 'create', keywords: 'bearing rolling ball roller',
  hint: 'A rolling bearing\'s envelope from your catalogue rows (none built in) on a step of the selected shaft, against a shoulder: the shoulder checked against the row\'s da and ra, the other side\'s location, an optional housing\'s bore and the seats\' fit classes from your fit tables. Not for structural calculation',
  available: ctx => !ctx.doc.bearings?.rows.length ? NO_BEARING_ROWS : pickedShaft(ctx) ? ok : NO_SHAFT_SELECTED,
  fields: ctx => {
    const rows = ctx.doc.bearings?.rows ?? [], classes = [...new Set((ctx.doc.fits?.tables ?? []).flatMap(t => t.rows.map(r => r.class)))];
    return [{ key: 'row', label: 'Bearing row', kind: 'choice', options: rows.map(r => ({ value: r.id, label: `${r.designation ?? r.id} · Ø${r.bore} × Ø${r.outside} × ${r.width}${r.estimate ? ' (estimate)' : ''}` })) },
      { key: 'step', label: 'On step', kind: 'count', min: 1, max: Math.max(1, pickedShaft(ctx)?.node.steps.length ?? 1) },
      { key: 'against', label: 'Against the shoulder at', kind: 'choice', options: BEARING_AGAINST_OPTIONS },
      { key: 'housing', label: 'Housing', kind: 'choice', options: bearingHousingOptions(ctx.doc.nodes, ctx.bearingAssembly ?? (ctx.doc.instances?.length ? { root: ctx.doc, owner: 'base' } : undefined), bearingContextOf(ctx.doc)).filter(o => o.value !== String(pickedShaft(ctx)?.index)) },
      { key: 'sc', label: 'Shaft seat class', kind: 'choice', options: [NONE_OPTION, ...classes.filter(c => /^[a-z]/.test(c)).map(c => ({ value: c, label: c }))] },
      { key: 'hc', label: 'Housing seat class', kind: 'choice', options: [NONE_OPTION, ...classes.filter(c => /^[A-Z]/.test(c)).map(c => ({ value: c, label: c }))] }];
  },
  defaults: ctx => {
    // (The first row and step whose shoulder holds its bore — preferring shoulders within daMin..daMax — else the first row on step 1 against its end.)
    const s = pickedShaft(ctx)?.node, rows = ctx.doc.bearings?.rows ?? [], d = (x: { diameter: unknown }) => Number(x.diameter);
    let chosen = rows[0], step = 1, against: 'start' | 'end' = 'end';
    const match = (checkShoulderBounds: boolean): boolean => {
      if (!s) return false;
      for (const candidate of rows) {
        for (let k = 0; k < s.steps.length; k++) {
          if (Math.abs(d(s.steps[k]) - candidate.bore) >= 1e-6) continue;
          const fitsShoulder = (shoulder: number) =>
            shoulder > candidate.bore
            && (!checkShoulderBounds || ((candidate.daMin === undefined || shoulder >= candidate.daMin - 1e-6) && (candidate.daMax === undefined || shoulder <= candidate.daMax + 1e-6)));
          if (k > 0 && fitsShoulder(d(s.steps[k - 1]))) { chosen = candidate; step = k + 1; against = 'start'; return true; }
          if (k + 1 < s.steps.length && fitsShoulder(d(s.steps[k + 1]))) { chosen = candidate; step = k + 1; against = 'end'; return true; }
        }
      }
      return false;
    };
    if (!match(true)) match(false);
    return { row: chosen?.id ?? '', step, against, housing: 'none', sc: 'none', hc: 'none' };
  },
  build: (ctx, v) => withNode(ctx.doc, { kind: 'bearing', row: String(v.row), shaft: pickedShaft(ctx)!.index, step: Math.round(n(v, 'step')), against: v.against === 'start' ? 'start' : 'end', ...bearingHousingPatch(String(v.housing ?? 'none')), ...(v.sc !== 'none' && v.sc ? { shaftClass: String(v.sc) } : {}), ...(v.hc !== 'none' && v.hc ? { housingClass: String(v.hc) } : {}) }),
};

export const shaftCommands: Command[] = [shaftCommand, keyCommand, keywayCommand, ringCommand, pinCommand, bearingCommand];
