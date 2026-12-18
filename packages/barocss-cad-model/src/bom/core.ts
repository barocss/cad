import { resolveShopTree } from '../engine/shopRows';
import { toPartDocument } from '../engine/part';
// The BOM's synchronous core (O147 B2, split from team/assembly.ts): the BOM agent's view of an assembly — each placed
// part's name, material, mass, library origin and shape fingerprint, and the bought machine elements — and the
// deterministic BOM derived from it. It imports nothing of the chat's tools, so the chat's drawings (chat/drawing.ts)
// read it without a cycle through them.
import type { PartInstance, StudioDoc } from '../doc/types';
import type { BodyResult, EvalResult } from '../engine/evaluate';
import { massBoundOf, massProperties } from '../analysis/analysis';
import { materialIdOf, partMaterial } from '../util/bodyLook';
import { bodyLookOf as lookOf } from '../doc/lookKey';
import { validatePhysicalOverride, type PhysicalProvenance } from '../doc/physicalOverride';
import { elementLines, madeBodies } from '../engine/elements';
import { partCutList } from '../app/cutList';
import { MATERIALS } from '../doc/materials';
import { beadAccounting, combineBeadAccounting, type BeadAccounting } from '../frames/beadAccounting';
import { fastenerRowFor } from '../engine/fastenerRows';
import { r6 } from '../util/round';
import { looksDocOf } from '../assembly/looks';
import { cutDocOf, withCutNodes } from '../assembly/cuts';
import { cutShapeOf } from '../engine/assemblyCut';
import { rootOf } from '../doc/lookKey';
import { refusal } from '../engine/refusal';

// Equal feature text can resolve different local/parent rows. Compare the converted geometry for row-backed parts.
function shapeOf(doc: StudioDoc): string {
  const backed = doc.nodes.some(n => ['bearing', 'oring-gland', 'oring', 'retaining-ring', 'sprocket', 'pulley', 'belt', 'coupling', 'connector-opening'].includes(n.kind) || ((n.kind === 'frame' || n.kind === 'frame-member') && (n.section.kind === 'library' || (n.kind === 'frame' && n.overrides?.some(o => o.section?.kind === 'library')))));
  if (backed) return JSON.stringify(toPartDocument(doc));
  const names = Object.keys(doc.parameters).sort();
  // Authored weld records produce geometry outside doc.nodes. Use only the converted
  // beads, after evaluation: notes, symbol flags and inactive/refused records are not geometry.
  const beads = doc.frames?.welds?.length ? toPartDocument(doc).features.filter(f => f.kind === 'weld-bead') : [];
  const withBeads = (source: string) => beads.length ? JSON.stringify({ source, beads }) : source;
  if (!names.length) return withBeads(JSON.stringify(doc.nodes));
  // Ordinary feature text can also resolve different parameter values. Keep the whole dictionary as source
  // identity, independent of insertion order; this is not a test for general geometric equivalence.
  const parameters: [string, number][] = [];
  for (const name of names) parameters.push([name, doc.parameters[name]]);
  return withBeads(JSON.stringify({ nodes: doc.nodes, parameters }));
}
/**
 * A body's mass from its exact volume and its material's density (O169): its own massG is the default material's.
 * (V · ρ · 1e-3, not app/mass's massGOf V · ρ / 1000: the two round differently, and the BOM keeps its own.)
 */
const exactMass = (doc: StudioDoc, b: BodyResult): number | null => { const m = MATERIALS.find(x => x.id === materialIdOf(doc, b)); return b.volume === null || !m ? b.mass : r6(b.volume * m.density * 1e-3); };
const massOf = (doc: StudioDoc, bodies: readonly BodyResult[]) => (massProperties(doc, bodies) as { mass: number }[]).reduce((s, x) => s + x.mass, 0);
/** O179: a mass found partly from the mesh — its bound (g; null when a tessellated body has none) — or nothing when exact. */
/** O8: how many solids a part comes as, when a body of it is in several (lumps touching or apart): nothing otherwise. */
export const lumpsField = (bodies: readonly BodyResult[]): { lumps?: number } => bodies.some(b => (b.pieces ?? 1) > 1) ? { lumps: bodies.reduce((n, b) => n + (b.pieces ?? 1), 0) } : {};
export const massBoundField = (doc: StudioDoc, bodies: readonly BodyResult[]): { massBound?: number | null } => {
  if (!bodies.some(b => b.volumeBasis)) return {};
  const g = massBoundOf(doc, bodies);
  return { massBound: g === null ? null : r6(g) };
};
/** A placed fastener's bought line (F9): its kind, size and length as placed, and the person's row it is, if one is. */
export interface BomFastener { kind: string; size: string; row: string | null; source: string | null; estimate: boolean; why: string[]; catalogue?: string }
/** The fastener a placed part is (the fastener command's part of its own, its last node made by it), or null. */
function fastenerOfPart(doc: StudioDoc, inst: StudioDoc): BomFastener | null {
  const top = inst.nodes[inst.nodes.length - 1], made = top && 'made' in top ? top.made : undefined;
  if (!made || made.command !== 'fastener') return null;
  const kind = String(made.values.kind), size = String(made.values.size), threaded = kind !== 'hex-nut' && kind !== 'washer', length = threaded ? Number(made.values.length) : undefined;
  const row = fastenerRowFor(doc, kind, size, length), label = `${kind} ${size}${threaded ? ` × ${length}` : ''}`;
  const why = !row ? [`no fastener row for ${label}: what is bought is an estimate`] : row.estimate ? [`its row ${row.id} is an estimate`] : [];
  const catalogue = row && (row.partNumber || row.supplier) ? [row.partNumber, row.supplier].filter(Boolean).join(', ') : undefined;
  return { kind, size: row?.designation ?? label, row: row?.id ?? null, source: row?.source ?? null, estimate: why.length > 0, why, ...(catalogue ? { catalogue } : {}) };
}
export interface BomView {
  beadAccounting?: BeadAccounting;
  /** `massBound` (O179): the part's mass is partly from the mesh — how far it may be off (g), an estimate. */
  parts: { id: string; name: string; material: string | null; mass: number; massBound?: number | null; /** O8: the solids it comes as, when a body is in several. */ lumps?: number; library: string | null; shape: string; fastener?: BomFastener;
    /** Linked/shared component identifier when grouped per (componentId, configurationId) (#3870). */ componentId?: string;
    /** Bound configuration ID for this BOM occurrence (#3870). */ configurationId?: string;
    /** Bound immutable configuration rowId for this BOM occurrence (#3870). */ configurationRowId?: string;
    /** Resolved configuration or occurrence part number (#3870). */ partNumber?: string;
    /** COTS physical mass provenance (`calculated` | `measured` | `vendor_datasheet` | `mixed`, #3877). */ physicalProvenance?: PhysicalProvenance | 'mixed';
    /** Optional vendor datasheet / measurement source note (#3877). */ physicalOverrideSource?: string;
    /** D387: a sub-assembly (a placed part with parts of its own): its mass, bound and material roll up its own bodies and its shown nested parts'. */ assembly?: true;
    /** D387: a nested part's occurrence path (`sub1/p2`, also its id) and the path of the sub-assembly it is in. Top-level parts have neither. */ path?: string; parent?: string }[];
  /** The bought machine elements (O142): in the base part (`part: 'base'`) and in each placed part, one a body. */
  /** FRk1 (D165): the frame's plates made — gussets and end caps — one a body: their thickness, area, volume and material. */
  plates?: { part: string; item: string; kind: 'gusset' | 'end-cap'; thickness: number; area: number; volume: number; material: string | null; mass: number | null }[];
  elements?: { part: string; item: string; kind: string; size: string; row: string | null; source: string | null; estimate: boolean; why: string[]; by: 'override' | 'default'; mass: number | null; catalogue?: string }[];
  /**
   * O165's F10 (O169): an assembly's base part's own made bodies — its frame's members by cut-list row (section, length,
   * material), and any other made body — and the base part's whole mass (Σ volume · density, as a placed part's is).
   */
  base?: { members: { item: number; section: string; length: number; material: string | null; pieces: string[]; mass: number; massBound?: number | null }[]; others: { key: string; name: string; material: string | null; mass: number; massBound?: number | null; lumps?: number }[]; mass: number; massBound?: number | null };
}
import type { Bom, BomLine } from '../doc/domainTypes';
export type { Bom, BomLine } from '../doc/domainTypes';
type BomEvaluate = (doc: StudioDoc) => EvalResult | null;

/** @internal Read a single evaluation per effective document during one BOM calculation. */
export function cacheBomEvaluation(evaluate: BomEvaluate): BomEvaluate {
  const results = new Map<StudioDoc, EvalResult | null>();
  return doc => {
    const previous = results.get(doc);
    if (previous !== undefined) return previous;
    const result = evaluate(doc);
    results.set(doc, result);
    return result;
  };
}

/** @internal Only a successful evaluation supplies a body's contribution, including a valid empty contribution. */
export function bomBodies(result: EvalResult | null, path: string, stage: 'original' | 'cut' = 'original'): BodyResult[] {
  if (result?.ok) return result.bodies;
  const error = result?.error;
  const reason = error ? [error.feature, error.code, error.detail || error.title].filter(Boolean).join(' · ') : 'evaluation returned no result';
  throw refusal('BOM_EVALUATION', `${path} (${stage}): ${reason}`, { path, stage, ...(error ? { error } : {}) });
}

/** The BOM agent's view from evaluations given at once (O147: the chat's drawings build it synchronously).
 * Throws BOM_EVALUATION if an original or cut evaluation needed for the BOM did not succeed.
 */
export function bomViewOf(doc: StudioDoc, evaluate: (doc: StudioDoc) => EvalResult | null): BomView {
  doc = resolveShopTree(doc);
  const read = cacheBomEvaluation(evaluate);
  const baseBodies = bomBodies(read(doc), 'base');
  const parts: BomView['parts'] = [];
  const accounting: { scope: string; accounting?: BeadAccounting }[] = [];
  const inspect = (d: StudioDoc, scope: string) => {
    const e = read(d), beads = beadAccounting(d, e?.ok ? e.bodies : []);
    if (beads && !e?.ok) bomBodies(e, scope);
    accounting.push({ scope, accounting: beads });
    for (const i of d.instances ?? []) inspect(i.doc, `${scope}/${i.id}`);
  };
  inspect(doc, 'base');
  const beads = combineBeadAccounting(accounting);
  // (D387: a sub-assembly rolls its own bodies and its shown nested parts up; each nested part a part of its own, by path.)
  const all: { id: string; doc: StudioDoc; looks: StudioDoc; bodies: BodyResult[]; uncut?: BodyResult[] }[] = [];
  // (Roadmap 10 ①: `host` is the top-level occurrence and `path` the nested part under it: the part's material and mass are read
  // from its document with that occurrence's own looks over it — the very document when none is set.)
  const place = (inst: PartInstance, id: string, parent: string | undefined, container: StudioDoc, host: PartInstance, path: readonly string[]): BomView['parts'][number] => {
    // (Roadmap 10 ⑤: a part the assembly cuts is its definition with the cut taken — its mass, material rows and shape are the cut part's,
    // so two occurrences cut differently are two lines. The cut's bodies keep the definition's keys, so the looks still reach them.)
    const part = cutDocOf(inst, container), cut = part !== inst.doc;
    const scope = `base/${id}`;
    const bodies = bomBodies(read(part), scope, cut ? 'cut' : 'original');
    const uncut = cut ? bomBodies(read(inst.doc), scope) : undefined;
    const looked = cut ? withCutNodes(looksDocOf(host, path), inst, container) : looksDocOf(host, path);
    let own = r6(massOf(looked, bodies));
    let physicalProvenance: PhysicalProvenance | 'mixed' | undefined;
    let physicalOverrideSource: string | undefined;
    if (inst.physicalOverride !== undefined) {
      const ovIssues = validatePhysicalOverride(inst.physicalOverride, `instances.${id}.physicalOverride`);
      if (ovIssues.length > 0) throw refusal(ovIssues[0].code, ovIssues[0].message, { issues: ovIssues });
      own = r6(inst.physicalOverride.massKg * 1000);
      physicalProvenance = inst.physicalOverride.provenance;
      physicalOverrideSource = inst.physicalOverride.sourceNote ?? inst.physicalOverride.documentRef;
    } else {
      const provs = new Set<PhysicalProvenance>();
      for (const b of bodies) {
        const ov = lookOf(looked, b).physicalOverride;
        if (ov) {
          provs.add(ov.provenance);
          if (!physicalOverrideSource) physicalOverrideSource = ov.sourceNote ?? ov.documentRef;
        } else {
          provs.add('calculated');
        }
      }
      if (provs.size === 1) {
        const only = [...provs][0];
        if (only !== 'calculated') physicalProvenance = only;
      } else if (provs.size > 1) {
        physicalProvenance = 'mixed';
      }
    }
    const lib = inst.doc.nodes.find(n => n.kind === 'library') as { library?: { library?: string; version?: string; part?: string; variant?: string } } | undefined, o = lib?.library;
    // (F9: a fastener placed as its own part is bought, its row the person's.)
    // (D387: its rows are the containing sub-assembly's, as when that is opened alone.)
    const fastener = fastenerOfPart(container, inst.doc);
    const nested = inst.doc.instances?.length ? inst.doc.instances.filter(i => !i.hidden) : null;
    // A multi-body part is identical only when the same bodies have the same effective
    // materials. Colour and visibility are display choices, not BOM identity.
    const componentId = inst.linkedDesign?.sourceId;
    const configurationRowId = inst.linkedDesign?.configurationRowId ?? inst.configurationRowId;
    const configurationId = inst.linkedDesign?.configurationId ?? inst.configuration;
    const paramOverrides = inst.linkedDesign?.parameterOverrides ?? inst.parameterOverrides;
    const linkedCfgSig = componentId || configurationRowId || configurationId || paramOverrides
      ? `|cfg:${componentId ?? inst.part?.id ?? ''}:${configurationRowId ?? configurationId ?? ''}:${paramOverrides ? JSON.stringify(Object.entries(paramOverrides).sort(([a], [b]) => a.localeCompare(b))) : ''}`
      : '';
    const overrideSig = (inst.physicalOverride
      ? `|phys:${JSON.stringify(inst.physicalOverride)}`
      : bodies.some(b => lookOf(looked, b).physicalOverride)
        ? `|phys:${JSON.stringify(bodies.map(b => [b.key, lookOf(looked, b).physicalOverride ?? null]))}`
        : '') + linkedCfgSig;
    const geometry = shapeOf(inst.doc) + (cut ? `|cut:${cutShapeOf(inst, container)}` : '') + overrideSig;
    const shape = bodies.length > 1 ? JSON.stringify({ geometry, materials: bodies.map(b => [b.key, materialIdOf(looked, b) ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))) }) : geometry;
    const entry: BomView['parts'][number] = {
      id,
      name: inst.name,
      material: partMaterial(looked, bodies).id,
      mass: own,
      ...massBoundField(looked, bodies),
      ...lumpsField(bodies),
      library: o ? `${o.library}@${o.version}/${o.part}${o.variant ? `:${o.variant}` : ''}` : null,
      shape,
      ...(fastener ? { fastener } : {}),
      ...(componentId ? { componentId } : {}),
      ...(configurationId ? { configurationId } : {}),
      ...(configurationRowId ? { configurationRowId } : {}),
      ...(inst.partNumber ? { partNumber: inst.partNumber } : {}),
      ...(physicalProvenance ? { physicalProvenance } : {}),
      ...(physicalOverrideSource ? { physicalOverrideSource } : {}),
    };
    all.push({ id, doc: part, looks: looked, bodies, uncut });
    if (!inst.doc.instances?.length) { if (parent !== undefined) { entry.path = id; entry.parent = parent; } return entry; }
    const kids = (nested ?? []).map(n => ({ n, part: place(n, `${id}/${n.id}`, id, inst.doc, host, [...path, n.id]) }));
    if (inst.physicalOverride !== undefined) {
      // Instance-level COTS physicalOverride on a sub-assembly supersedes child mass roll-up (matching computeAssemblyPhysicalReport)
      entry.mass = own;
      delete entry.massBound;
    } else {
      const rolled = [entry.massBound, ...kids.map(k => k.part.massBound)].filter(b => b !== undefined);
      entry.mass = r6(own + kids.reduce((t, k) => t + k.part.mass, 0));
      if (rolled.length) entry.massBound = rolled.some(b => b === null) ? null : r6(rolled.reduce((t: number, b) => t + (b as number), 0));
    }
    // (Two sub-assemblies are one line only when their nested parts, and where they sit, agree too.)
    entry.shape = JSON.stringify({ own: entry.shape, parts: kids.map(k => JSON.stringify([k.part.shape, k.part.material, k.n.position, k.n.rotation])).sort() });
    // (Sorted: the order the parts are listed in is not what makes two sub-assemblies alike.)
    entry.assembly = true;
    if (parent !== undefined) { entry.path = id; entry.parent = parent; }
    ordered.set(id, kids.map(k => k.part));
    return entry;
  };
  const ordered = new Map<string, BomView['parts']>();
  const push = (p: BomView['parts'][number]) => { parts.push(p); for (const k of ordered.get(p.id) ?? []) push(k); };
  for (const inst of doc.instances ?? []) push(place(inst, inst.id, undefined, doc, inst, []));
  // (O169, F10: an assembly's base part makes things too — a welded frame's members: its made bodies as lines, its mass
  // in the total. A part with no placed parts is its own one line (bom.ts), so this is only for an assembly.)
  let baseOwn: BomView['base'] | undefined;
  if (doc.instances?.length) {
    const bodies = baseBodies, made = madeBodies(doc.nodes, bodies), list = partCutList(doc, made);
    const members = (list?.rows ?? []).map(r => {
      const pieces = [...r.pieces], first = bodies.find(b => b.key === pieces[0]);
      return { item: r.item, section: r.section, length: r6(r.longPoint), material: first ? materialIdOf(doc, first) ?? null : null, pieces, mass: r6(bodies.filter(b => pieces.includes(b.key)).reduce((t, b) => t + (exactMass(doc, b) ?? 0), 0)), ...massBoundField(doc, bodies.filter(b => pieces.includes(b.key))) };
    });
    // (Masses Σ volume · density by the document's materials (exactMass): a body's own massG is the default material's.)
    const others = made.filter(b => !b.cutPiece && !b.element).map(b => ({ key: b.key, name: b.key, material: materialIdOf(doc, b) ?? null, mass: exactMass(doc, b) ?? 0, ...massBoundField(doc, [b]), ...lumpsField([b]) }));
    if (bodies.length) baseOwn = { members, others, mass: r6(massOf(doc, bodies)), ...massBoundField(doc, bodies) };
  }
  // (O142: the bought elements — the base part's and each placed part's — as their own lines' material.)
  const elements: NonNullable<BomView['elements']> = [], plates: NonNullable<BomView['plates']> = [];
  const take = (part: string, d: StudioDoc, bodies: readonly BodyResult[], looked: StudioDoc = d, uncut?: readonly BodyResult[]) => {
    for (const b of bodies) {
      // (A plate an assembly cut took from has lost its element: it is the uncut plate's by the body's key, its volume and mass the cut one's.)
      const was = b.element ?? uncut?.find(x => x.key === b.key)?.element, e = was && (was.kind === 'gusset' || was.kind === 'end-cap') ? was : null; if (!e || !b.ref) continue;
      const node = d.nodes[b.element ? b.ref.node : rootOf(d.nodes, b.ref.node)]; if (!node || node.bought === true) continue;
      plates.push({ part, item: node.id ?? `n${b.ref.node}`, kind: e.kind, thickness: r6(e.report.thickness), area: r6(e.report.area), volume: r6(b.element || b.volume === null ? e.report.volume : b.volume), material: materialIdOf(looked, b) ?? null, mass: b.mass === null ? null : exactMass(looked, b) });
    }
    // Bought detail masses use the same effective material as their containing part.
    // Preserve unmeasured nulls and element identity/grouping; never mutate evaluation bodies.
    const weighed = bodies.map(b => ({ ...b, mass: b.mass === null ? null : exactMass(looked, b) }));
    for (const l of elementLines(d, weighed)) if (l.bought) elements.push({ part, item: l.item, kind: l.kind, size: l.size, row: l.row?.id ?? null, source: l.row?.source ?? null, estimate: l.estimate, why: l.why, by: l.boughtBy, mass: l.mass === null ? null : r6(l.mass), ...(l.catalogue ? { catalogue: l.catalogue } : {}) });
  };
  take('base', doc, baseBodies);
  for (const a of all) take(a.id, a.doc, a.bodies, a.looks, a.uncut);
  return JSON.parse(JSON.stringify({ parts, ...(beads ? { beadAccounting: beads } : {}), ...(plates.length ? { plates } : {}), ...(elements.length ? { elements } : {}), ...(baseOwn ? { base: baseOwn } : {}) })) as BomView;
}
/** A line's mass bound with one more part's added (O179): null stays unknown; the line is an estimate. */
function withBound(l: BomLine, g: number | null): void {
  l.massBound = l.massBound === null || g === null ? null : r6((l.massBound ?? 0) + g);
  l.estimate = true;
}
/** The deterministic BOM: identical parts (same shape and material) on one line, in first-seen order. */
export function deriveBom(view: BomView): Bom {
  const lines: BomLine[] = [];
  // (D387: top-level parts only at first; a sub-assembly's nested parts follow its line, grouped the same way within it.)
  const top = view.parts.filter(p => p.parent === undefined), kids = new Map<string, BomView['parts']>();
  for (const p of view.parts) if (p.parent !== undefined) (kids.get(p.parent) ?? kids.set(p.parent, []).get(p.parent)!).push(p);
  const group = (list: BomView['parts'], level: number): BomLine[] => {
    const mine: { line: BomLine; occ: BomView['parts'] }[] = [];
    for (const p of list) {
      const m = mine.find(x => x.occ[0].shape === p.shape && x.occ[0].material === p.material), l = m?.line;
      if (m && l) { m.occ.push(p); l.parts.push(p.id); l.qty++; l.mass = r6(l.mass + p.mass); if (p.massBound !== undefined) withBound(l, p.massBound); continue; }
      let line: BomLine;
      const linkedBomFields = {
        ...(p.componentId ? { componentId: p.componentId } : {}),
        ...(p.configurationId ? { configurationId: p.configurationId } : {}),
        ...(p.configurationRowId ? { configurationRowId: p.configurationRowId } : {}),
        ...(p.partNumber ? { partNumber: p.partNumber } : {}),
      };
      if (p.fastener) { const f = p.fastener; line = { item: p.name, parts: [p.id], qty: 1, material: p.material, mass: p.mass, source: f.source, kind: 'fastener', size: f.size, row: f.row, estimate: f.estimate, ...(f.catalogue ? { catalogue: f.catalogue } : {}), ...linkedBomFields, ...(p.physicalProvenance ? { physicalProvenance: p.physicalProvenance } : {}), ...(p.physicalOverrideSource ? { physicalOverrideSource: p.physicalOverrideSource } : {}) }; }
      else line = { item: p.name, parts: [p.id], qty: 1, material: p.material, mass: p.mass, source: p.library, ...(p.massBound !== undefined ? { massBound: p.massBound, estimate: true } : {}), ...(p.lumps ? { lumps: p.lumps } : {}), ...linkedBomFields, ...(p.physicalProvenance ? { physicalProvenance: p.physicalProvenance } : {}), ...(p.physicalOverrideSource ? { physicalOverrideSource: p.physicalOverrideSource } : {}) };
      if (p.assembly) line.assembly = true;
      if (level > 0) { line.level = level; line.parent = p.parent; }
      mine.push({ line, occ: [p] });
    }
    // (Each sub-assembly line's nested lines straight after it: the nested parts of every occurrence it merges, each once.)
    return mine.flatMap(m => {
      if (!m.line.assembly) return [m.line];
      const sub = group(m.occ.flatMap(o => kids.get(o.id) ?? []), level + 1);
      for (const c of sub) if (c.level === level + 1) c.perParent = c.qty / m.occ.length;
      return [m.line, ...sub];
    });
  };
  lines.push(...group(top, 0));
  // (O169, F10: the base part's frame members, a line a cut-list row — section, length, material — then its other made
  // bodies, one line each, before the plates.)
  for (const m of view.base?.members ?? []) lines.push({ item: `${m.section} × ${+m.length.toFixed(3)}`, parts: m.pieces.map(k => `base:${k}`), qty: m.pieces.length, material: m.material, mass: m.mass, source: null, member: { section: m.section, length: m.length }, ...(m.massBound !== undefined ? { massBound: m.massBound, estimate: true } : {}) });
  for (const o of view.base?.others ?? []) lines.push({ item: o.name, parts: [`base:${o.key}`], qty: 1, material: o.material, mass: o.mass, source: null, ...(o.massBound !== undefined ? { massBound: o.massBound, estimate: true } : {}), ...(o.lumps ? { lumps: o.lumps } : {}) });
  // (FRk1: the made plates after the parts, merged by kind, thickness, area and material: four equal gussets one line ×4.)
  for (const p of view.plates ?? []) {
    const id = `${p.part}:${p.item}`, l = lines.find(x => x.plate && x.plate.kind === p.kind && x.plate.thickness === p.thickness && x.plate.area === p.area && x.material === p.material);
    if (l) { l.parts.push(id); l.qty++; l.mass = r6(l.mass + (p.mass ?? 0)); }
    else lines.push({ item: `${p.kind} plate ${+p.thickness.toFixed(3)} mm`, parts: [id], qty: 1, material: p.material, mass: p.mass ?? 0, source: null, size: `${+p.thickness.toFixed(3)} mm plate, ${+p.area.toFixed(3)} mm²`, plate: { kind: p.kind, thickness: p.thickness, area: p.area, volume: p.volume } });
  }
  // (O142: each bought element merged by (kind, size, row): 2 copies of a part with 1 key — one line, ×2.)
  for (const e of view.elements ?? []) {
    const id = `${e.part}:${e.item}`, l = lines.find(x => x.kind === e.kind && x.size === e.size && (x.row ?? null) === e.row);
    if (l) { l.parts.push(id); l.qty++; l.mass = r6(l.mass + (e.mass ?? 0)); l.estimate = l.estimate || e.estimate; l.override = l.override || e.by === 'override'; }
    else lines.push({ item: `${e.kind} ${e.size}`, parts: [id], qty: 1, material: null, mass: e.mass ?? 0, source: e.source, kind: e.kind, size: e.size, row: e.row, estimate: e.estimate, override: e.by === 'override', ...(e.catalogue ? { catalogue: e.catalogue } : {}) });
  }
  // (O179: the total's bound, when any mass in it is partly from the mesh: the parts' and the base part's.)
  const bounded = [...top.map(p => p.massBound), view.base?.massBound].filter(b => b !== undefined);
  const totalBound = bounded.length ? { totalMassBound: bounded.some(b => b === null) ? null : r6(bounded.reduce((t: number, b) => t + (b as number), 0)) } : {};
  return { lines, totalQty: top.length, totalMass: r6(top.reduce((s, p) => s + p.mass, 0) + (view.base?.mass ?? 0)), ...totalBound, ...(view.beadAccounting ? { beadAccounting: view.beadAccounting } : {}), ...(view.elements?.length ? { elementQty: view.elements.length } : {}), ...(view.plates?.length ? { plateQty: view.plates.length } : {}) };
}
