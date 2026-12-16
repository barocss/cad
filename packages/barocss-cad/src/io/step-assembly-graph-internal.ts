// Internal Part 21 assembly graph resolver shared by step-import.ts and step-assembly.ts.
import type { Point } from '../types.js';

export type StepSchema = 'AP214' | 'AP242';

/** A rigid placement in 3D space: x' = matrix · x + offset (matrix is row-major 3×3 right-handed orthonormal). */
export interface StepPlacement {
  readonly matrix: readonly [number, number, number, number, number, number, number, number, number];
  readonly offset: readonly [number, number, number];
}

export const STEP_IDENTITY_PLACEMENT: StepPlacement = Object.freeze({
  matrix: Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1] as const),
  offset: Object.freeze([0, 0, 0] as const),
});

export interface StepFrameLike {
  readonly o: Point;
  readonly x: Point;
  readonly y: Point;
  readonly z: Point;
}

export interface StepEntityLike {
  readonly type: string;
  readonly args: readonly unknown[];
  readonly parts?: readonly { readonly type: string; readonly args: readonly unknown[] }[];
}

export interface ResolvedAssemblyOccurrence {
  readonly id: string;
  readonly name: string;
  readonly childKey: number;
  readonly placement: StepPlacement;
  readonly referenceDesignator?: string;
}

export interface ResolvedAssemblyNode {
  readonly key: number;
  readonly id: string;
  readonly name: string;
  readonly revision?: string;
  readonly solidRefs: readonly number[];
  readonly meshRefs: readonly number[];
  readonly occurrences: readonly ResolvedAssemblyOccurrence[];
}

export interface ResolvedAssemblyGraph {
  readonly rootKey: number;
  readonly nodes: ReadonlyMap<number, ResolvedAssemblyNode>;
  readonly order: readonly number[];
}

const cleanZero = (x: number): number => (Object.is(x, -0) ? 0 : x);

/** Compose parent and child rigid placements: world(p) = parent(child(p)). */
export function composeStepPlacement(parent: StepPlacement, child: StepPlacement): StepPlacement {
  const a = parent.matrix, b = child.matrix;
  const m: [number, number, number, number, number, number, number, number, number] = [
    cleanZero(a[0] * b[0] + a[1] * b[3] + a[2] * b[6]),
    cleanZero(a[0] * b[1] + a[1] * b[4] + a[2] * b[7]),
    cleanZero(a[0] * b[2] + a[1] * b[5] + a[2] * b[8]),
    cleanZero(a[3] * b[0] + a[4] * b[3] + a[5] * b[6]),
    cleanZero(a[3] * b[1] + a[4] * b[4] + a[5] * b[7]),
    cleanZero(a[3] * b[2] + a[4] * b[5] + a[5] * b[8]),
    cleanZero(a[6] * b[0] + a[7] * b[3] + a[8] * b[6]),
    cleanZero(a[6] * b[1] + a[7] * b[4] + a[8] * b[7]),
    cleanZero(a[6] * b[2] + a[7] * b[5] + a[8] * b[8]),
  ];
  const c = child.offset, p = parent.offset;
  const offset: [number, number, number] = [
    cleanZero(a[0] * c[0] + a[1] * c[1] + a[2] * c[2] + p[0]),
    cleanZero(a[3] * c[0] + a[4] * c[1] + a[5] * c[2] + p[1]),
    cleanZero(a[6] * c[0] + a[7] * c[1] + a[8] * c[2] + p[2]),
  ];
  return { matrix: m, offset };
}

/** Exact rigid transform mapping points from `from` frame to `to` frame: p' = R2·R1^T·p + (o2 - R2·R1^T·o1). */
export function transformFromFrames(from: StepFrameLike, to: StepFrameLike): StepPlacement {
  const m: [number, number, number, number, number, number, number, number, number] = [
    cleanZero(to.x[0] * from.x[0] + to.y[0] * from.y[0] + to.z[0] * from.z[0]),
    cleanZero(to.x[0] * from.x[1] + to.y[0] * from.y[1] + to.z[0] * from.z[1]),
    cleanZero(to.x[0] * from.x[2] + to.y[0] * from.y[2] + to.z[0] * from.z[2]),
    cleanZero(to.x[1] * from.x[0] + to.y[1] * from.y[0] + to.z[1] * from.z[0]),
    cleanZero(to.x[1] * from.x[1] + to.y[1] * from.y[1] + to.z[1] * from.z[1]),
    cleanZero(to.x[1] * from.x[2] + to.y[1] * from.y[2] + to.z[1] * from.z[2]),
    cleanZero(to.x[2] * from.x[0] + to.y[2] * from.y[0] + to.z[2] * from.z[0]),
    cleanZero(to.x[2] * from.x[1] + to.y[2] * from.y[1] + to.z[2] * from.z[1]),
    cleanZero(to.x[2] * from.x[2] + to.y[2] * from.y[2] + to.z[2] * from.z[2]),
  ];
  const o1 = from.o, o2 = to.o;
  const offset: [number, number, number] = [
    cleanZero(o2[0] - (m[0] * o1[0] + m[1] * o1[1] + m[2] * o1[2])),
    cleanZero(o2[1] - (m[3] * o1[0] + m[4] * o1[1] + m[5] * o1[2])),
    cleanZero(o2[2] - (m[6] * o1[0] + m[7] * o1[1] + m[8] * o1[2])),
  ];
  return { matrix: m, offset };
}

/** Read the declared STEP schema from the HEADER section (`AP214` or `AP242`). */
export function readStepSchema(source: string): StepSchema {
  // Strip block comments outside quoted strings before scanning HEADER.
  const headerEnd = source.indexOf('DATA;');
  const head = headerEnd >= 0 ? source.slice(0, headerEnd) : source;
  const clean = head.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const match = /FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/i.exec(clean);
  if (match && /^AP242_/i.test(match[1])) return 'AP242';
  return 'AP214';
}

/** Pattern matching opaque auto-generated STEP NAUO occurrence names/serial IDs (#30948). */
const OPAQUE_NAUO_NAME_RE =
  /^(?:#?\d+(?:[._-]\d+)*|NAUO[-_ ]?\d+|(?:occ|occurrence|inst|instance|id)[-_ ]?\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;

function isOpaqueNauoName(candidate: string): boolean {
  const trimmed = candidate.trim();
  return trimmed.length === 0 || OPAQUE_NAUO_NAME_RE.test(trimmed);
}

/** Fast check whether parsed DATA entities contain assembly structure. */
export function hasStepAssemblyStructure(data: ReadonlyMap<number, StepEntityLike>): boolean {
  for (const e of data.values()) {
    if (e.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE' || e.type === 'MAPPED_ITEM') return true;
  }
  return false;
}

const refOf = (v: unknown): number | undefined =>
  v !== null && typeof v === 'object' && 'ref' in v && typeof (v as { ref: unknown }).ref === 'number'
    ? (v as { ref: number }).ref
    : undefined;

const strOf = (v: unknown): string => (typeof v === 'string' ? v : '');

function isRepType(type: string): boolean {
  return type === 'SHAPE_REPRESENTATION' || type.endsWith('_SHAPE_REPRESENTATION') || type === 'REPRESENTATION';
}

function repItems(entity: StepEntityLike | undefined): readonly unknown[] {
  if (!entity) return [];
  const rep = entity.parts?.find(p => isRepType(p.type)) ?? (isRepType(entity.type) ? entity : undefined);
  return rep && Array.isArray(rep.args[1]) ? rep.args[1] : [];
}

function extractRelWithTransform(entity: StepEntityLike | undefined): { rep1: number; rep2: number; transformRef: number } | null {
  if (!entity) return null;
  if (entity.type === 'COMPLEX' && entity.parts) {
    const rr = entity.parts.find(p => p.type === 'REPRESENTATION_RELATIONSHIP');
    const rrwt = entity.parts.find(p => p.type === 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION');
    if (!rr || !rrwt) return null;
    const rep1 = refOf(rr.args[2]), rep2 = refOf(rr.args[3]), transformRef = refOf(rrwt.args[0]);
    if (rep1 === undefined || rep2 === undefined || transformRef === undefined) return null;
    return { rep1, rep2, transformRef };
  }
  if (entity.type === 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION') {
    const rep1 = refOf(entity.args[2]), rep2 = refOf(entity.args[3]), transformRef = refOf(entity.args[4]);
    if (rep1 === undefined || rep2 === undefined || transformRef === undefined) return null;
    return { rep1, rep2, transformRef };
  }
  return null;
}

function extractPlainRepRel(entity: StepEntityLike | undefined): [number, number] | null {
  if (!entity) return null;
  if (entity.type === 'COMPLEX' && entity.parts) {
    if (entity.parts.some(p => p.type === 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION')) return null;
    const rr = entity.parts.find(p => p.type === 'REPRESENTATION_RELATIONSHIP' || p.type === 'SHAPE_REPRESENTATION_RELATIONSHIP');
    if (!rr) return null;
    const rep1 = refOf(rr.args[2]), rep2 = refOf(rr.args[3]);
    return rep1 !== undefined && rep2 !== undefined ? [rep1, rep2] : null;
  }
  if (entity.type === 'SHAPE_REPRESENTATION_RELATIONSHIP' || entity.type === 'REPRESENTATION_RELATIONSHIP') {
    const rep1 = refOf(entity.args[2]), rep2 = refOf(entity.args[3]);
    return rep1 !== undefined && rep2 !== undefined ? [rep1, rep2] : null;
  }
  return null;
}

/** Resolve the full Part 21 product/occurrence/transform DAG from parsed DATA entities. */
export function resolveStepAssemblyGraph(
  data: ReadonlyMap<number, StepEntityLike>,
  frameOf: (v: unknown) => StepFrameLike,
  refuse: (detail: string) => never,
): ResolvedAssemblyGraph {
  // 1. Collect all PRODUCT_DEFINITION records.
  interface MutableNode {
    key: number;
    rawId: string;
    name: string;
    revision?: string;
    ownReps: Set<number>;
    solidRefs: number[];
    meshRefs: number[];
    occurrences: ResolvedAssemblyOccurrence[];
  }
  const nodes = new Map<number, MutableNode>();
  const pdOrder: number[] = [];

  for (const [n, e] of data) {
    if (e.type !== 'PRODUCT_DEFINITION') continue;
    const formRef = refOf(e.args[2]);
    const form = formRef !== undefined ? data.get(formRef) : undefined;
    const prodRef = form ? refOf(form.args[2]) : undefined;
    const prod = prodRef !== undefined ? data.get(prodRef) : undefined;
    const prodId = prod ? strOf(prod.args[0]) : '';
    const prodName = prod ? strOf(prod.args[1]) : '';
    const rev = form ? strOf(form.args[0]) : '';
    const rawId = prodId || prodName || `product_${n}`;
    const name = prodName || prodId || rawId;
    nodes.set(n, {
      key: n,
      rawId,
      name,
      ...(rev ? { revision: rev } : {}),
      ownReps: new Set(),
      solidRefs: [],
      meshRefs: [],
      occurrences: [],
    });
    pdOrder.push(n);
  }

  // 2. Link PRODUCT_DEFINITION_SHAPE -> SHAPE_DEFINITION_REPRESENTATION -> ownReps.
  const pdsToDef = new Map<number, number>();
  for (const [n, e] of data) {
    if (e.type !== 'PRODUCT_DEFINITION_SHAPE') continue;
    const defRef = refOf(e.args[2]);
    if (defRef !== undefined) pdsToDef.set(n, defRef);
  }
  for (const e of data.values()) {
    if (e.type !== 'SHAPE_DEFINITION_REPRESENTATION') continue;
    const pdsRef = refOf(e.args[0]), repRef = refOf(e.args[1]);
    if (pdsRef === undefined || repRef === undefined) continue;
    const defRef = pdsToDef.get(pdsRef);
    if (defRef === undefined) continue;
    const node = nodes.get(defRef);
    if (node) node.ownReps.add(repRef);
  }

  // 3. Index CONTEXT_DEPENDENT_SHAPE_REPRESENTATION -> NAUO mapping.
  const cdsrByNauo = new Map<number, { rep1: number; rep2: number; transformRef: number }>();
  const cdsrRelRefs = new Set<number>();
  for (const e of data.values()) {
    if (e.type !== 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION') continue;
    const relRef = refOf(e.args[0]), pdsRef = refOf(e.args[1]);
    if (relRef === undefined || pdsRef === undefined) continue;
    cdsrRelRefs.add(relRef);
    const nauoRef = pdsToDef.get(pdsRef);
    if (nauoRef === undefined) continue;
    const rel = extractRelWithTransform(data.get(relRef));
    if (rel) cdsrByNauo.set(nauoRef, rel);
  }

  // 4. Propagate plain (untransformed, non-CDSR) SHAPE_REPRESENTATION_RELATIONSHIP links to owning PRODUCT_DEFINITIONs.
  const plainAdj = new Map<number, number[]>();
  for (const [n, e] of data) {
    if (cdsrRelRefs.has(n)) continue;
    const pair = extractPlainRepRel(e);
    if (!pair) continue;
    const [a, b] = pair;
    let la = plainAdj.get(a); if (!la) { la = []; plainAdj.set(a, la); } la.push(b);
    let lb = plainAdj.get(b); if (!lb) { lb = []; plainAdj.set(b, lb); } lb.push(a);
  }
  // Map every rep directly owned by a PRODUCT_DEFINITION so plain links only attach unowned companion reps
  // (like own ADVANCED_BREP_SHAPE_REPRESENTATION or TESSELLATED_SHAPE_REPRESENTATION) and never cross between products.
  const directOwner = new Map<number, number>();
  for (const node of nodes.values()) for (const r of node.ownReps) directOwner.set(r, node.key);
  for (const node of nodes.values()) {
    const queue = [...node.ownReps];
    while (queue.length) {
      const cur = queue.pop()!;
      for (const next of plainAdj.get(cur) ?? []) {
        if (node.ownReps.has(next)) continue;
        const owner = directOwner.get(next);
        if (owner !== undefined && owner !== node.key) continue;
        node.ownReps.add(next);
        queue.push(next);
      }
    }
  }

  // Build rep -> owner lookup and collect own solid/mesh refs per PRODUCT_DEFINITION.
  const repOwner = new Map<number, number>();
  for (const node of nodes.values()) {
    const seenSolid = new Set<number>(), seenMesh = new Set<number>();
    for (const r of node.ownReps) {
      if (!repOwner.has(r)) repOwner.set(r, node.key);
      for (const item of repItems(data.get(r))) {
        const ref = refOf(item);
        if (ref === undefined) continue;
        const target = data.get(ref);
        if (!target) continue;
        if (target.type === 'MANIFOLD_SOLID_BREP' || target.type === 'BREP_WITH_VOIDS' || target.type === 'SHELL_BASED_SURFACE_MODEL') {
          if (!seenSolid.has(ref)) { seenSolid.add(ref); node.solidRefs.push(ref); }
        } else if (target.type === 'TESSELLATED_SOLID' || target.type === 'TESSELLATED_SHELL') {
          if (!seenMesh.has(ref)) { seenMesh.add(ref); node.meshRefs.push(ref); }
        }
      }
    }
  }

  // 5. Collect NEXT_ASSEMBLY_USAGE_OCCURRENCE edges in exact Part 21 file order.
  const childCount = new Map<number, number>();
  const nauoPairs = new Set<string>();
  for (const [n, e] of data) {
    if (e.type !== 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') continue;
    const parentRef = refOf(e.args[3]), childRef = refOf(e.args[4]);
    if (parentRef === undefined || childRef === undefined) refuse(`NEXT_ASSEMBLY_USAGE_OCCURRENCE #${n} requires relating and related product definitions`);
    const parent = nodes.get(parentRef), child = nodes.get(childRef);
    if (!parent || !child) refuse(`NEXT_ASSEMBLY_USAGE_OCCURRENCE #${n} references an unknown PRODUCT_DEFINITION`);
    const rawOccId = strOf(e.args[0]), rawOccName = strOf(e.args[1]);
    const id = rawOccId || rawOccName || `occ_${n}`;
    const name = !isOpaqueNauoName(rawOccName)
      ? rawOccName
      : !isOpaqueNauoName(child.name)
        ? child.name
        : rawOccName || rawOccId || id;
    const refDes = strOf(e.args[5]) || undefined;

    let placement: StepPlacement = STEP_IDENTITY_PLACEMENT;
    const cdsr = cdsrByNauo.get(n);
    if (cdsr) {
      const idt = data.get(cdsr.transformRef);
      if (!idt || idt.type !== 'ITEM_DEFINED_TRANSFORMATION') refuse(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION for #${n} requires ITEM_DEFINED_TRANSFORMATION`);
      const item1 = idt.args[2], item2 = idt.args[3];
      const f1 = frameOf(item1), f2 = frameOf(item2);
      const rep1IsChild = child.ownReps.has(cdsr.rep1) && parent.ownReps.has(cdsr.rep2);
      const rep1IsParent = parent.ownReps.has(cdsr.rep1) && child.ownReps.has(cdsr.rep2);
      let fromFrame = f1, toFrame = f2;
      if (rep1IsParent && !rep1IsChild) {
        fromFrame = f2; toFrame = f1;
      } else if (!rep1IsChild && !rep1IsParent) {
        // Fallback: check which representation directly lists transform_item_1.
        const ref1 = refOf(item1);
        const inParent = ref1 !== undefined && [...parent.ownReps].some(r => repItems(data.get(r)).some(it => refOf(it) === ref1));
        const inChild = ref1 !== undefined && [...child.ownReps].some(r => repItems(data.get(r)).some(it => refOf(it) === ref1));
        if (inParent && !inChild) { fromFrame = f2; toFrame = f1; }
      }
      placement = transformFromFrames(fromFrame, toFrame);
    }

    parent.occurrences.push({ id, name, childKey: childRef, placement, ...(refDes ? { referenceDesignator: refDes } : {}) });
    childCount.set(childRef, (childCount.get(childRef) ?? 0) + 1);
    nauoPairs.add(`${parentRef}->${childRef}`);
  }

  // 6. Also handle MAPPED_ITEM -> REPRESENTATION_MAP occurrences (when not already represented via NAUO).
  let syntheticKey = -1;
  const syntheticRepNode = new Map<number, number>();
  const ensureRepNode = (repRef: number): number => {
    const existing = repOwner.get(repRef) ?? syntheticRepNode.get(repRef);
    if (existing !== undefined) return existing;
    const key = syntheticKey--;
    const rep = data.get(repRef);
    const label = rep && typeof rep.args[0] === 'string' && rep.args[0] ? rep.args[0] : `rep_${repRef}`;
    const solidRefs: number[] = [], meshRefs: number[] = [];
    for (const item of repItems(rep)) {
      const ref = refOf(item);
      if (ref === undefined) continue;
      const target = data.get(ref);
      if (!target) continue;
      if (target.type === 'MANIFOLD_SOLID_BREP' || target.type === 'BREP_WITH_VOIDS' || target.type === 'SHELL_BASED_SURFACE_MODEL') solidRefs.push(ref);
      else if (target.type === 'TESSELLATED_SOLID' || target.type === 'TESSELLATED_SHELL') meshRefs.push(ref);
    }
    nodes.set(key, { key, rawId: label, name: label, ownReps: new Set([repRef]), solidRefs, meshRefs, occurrences: [] });
    pdOrder.push(key);
    syntheticRepNode.set(repRef, key);
    repOwner.set(repRef, key);
    return key;
  };

  for (const node of [...nodes.values()]) {
    for (const r of node.ownReps) {
      for (const item of repItems(data.get(r))) {
        const miRef = refOf(item);
        if (miRef === undefined) continue;
        const mi = data.get(miRef);
        if (!mi || mi.type !== 'MAPPED_ITEM') continue;
        const mapRef = refOf(mi.args[1]);
        const repMap = mapRef !== undefined ? data.get(mapRef) : undefined;
        if (!repMap || repMap.type !== 'REPRESENTATION_MAP') refuse(`MAPPED_ITEM #${miRef} requires REPRESENTATION_MAP`);
        const mappedRepRef = refOf(repMap.args[1]);
        if (mappedRepRef === undefined) refuse(`REPRESENTATION_MAP #${mapRef} is missing mapped_representation`);
        const childKey = ensureRepNode(mappedRepRef);
        if (nauoPairs.has(`${node.key}->${childKey}`)) continue;
        const fromFrame = frameOf(repMap.args[0]);
        const toFrame = frameOf(mi.args[2]);
        const placement = transformFromFrames(fromFrame, toFrame);
        const label = strOf(mi.args[0]) || `mapped_${miRef}`;
        node.occurrences.push({ id: label, name: label, childKey, placement });
        childCount.set(childKey, (childCount.get(childKey) ?? 0) + 1);
      }
    }
  }

  // 7. Determine root(s) and check for cycles.
  const activeKeys = pdOrder.filter(k => {
    const node = nodes.get(k)!;
    return node.occurrences.length > 0 || node.solidRefs.length > 0 || node.meshRefs.length > 0 || (childCount.get(k) ?? 0) > 0;
  });
  const roots = activeKeys.filter(k => (childCount.get(k) ?? 0) === 0);
  if (!roots.length) {
    if (activeKeys.length > 0) refuse('cyclic assembly occurrence graph (no root product definition)');
    refuse('no product definitions with geometry or occurrences in the STEP assembly');
  }

  let rootKey: number;
  if (roots.length === 1) {
    rootKey = roots[0];
  } else {
    rootKey = syntheticKey--;
    nodes.set(rootKey, {
      key: rootKey,
      rawId: 'assembly',
      name: 'assembly',
      ownReps: new Set(),
      solidRefs: [],
      meshRefs: [],
      occurrences: roots.map((k, idx) => {
        const child = nodes.get(k)!;
        return { id: child.rawId || `root_${idx}`, name: child.name, childKey: k, placement: STEP_IDENTITY_PLACEMENT };
      }),
    });
    pdOrder.unshift(rootKey);
  }

  // Iterative 3-color DFS cycle check + reachable set from rootKey (#4523).
  const state = new Map<number, 1 | 2>();
  const reachable = new Set<number>();
  const rootNode = nodes.get(rootKey);
  if (!rootNode) refuse(`missing assembly node ${rootKey}`);
  state.set(rootKey, 1);
  const stack: Array<{ key: number; occurrences: readonly ResolvedAssemblyOccurrence[]; index: number }> = [
    { key: rootKey, occurrences: rootNode!.occurrences, index: 0 },
  ];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    let pushed = false;
    while (frame.index < frame.occurrences.length) {
      const childKey = frame.occurrences[frame.index++].childKey;
      const s = state.get(childKey);
      if (s === 1) refuse('cyclic assembly occurrence graph');
      if (s === 2) continue;
      const childNode = nodes.get(childKey);
      if (!childNode) refuse(`missing assembly node ${childKey}`);
      state.set(childKey, 1);
      stack.push({ key: childKey, occurrences: childNode!.occurrences, index: 0 });
      pushed = true;
      break;
    }
    if (!pushed) {
      state.set(frame.key, 2);
      reachable.add(frame.key);
      stack.pop();
    }
  }

  // Assign deterministic unique definition ids preserving PRODUCT.id whenever unique.
  const order = pdOrder.filter(k => reachable.has(k));
  const usedIds = new Map<string, number>();
  const out = new Map<number, ResolvedAssemblyNode>();
  for (const k of order) {
    const node = nodes.get(k)!;
    const count = (usedIds.get(node.rawId) ?? 0) + 1;
    usedIds.set(node.rawId, count);
    const id = count === 1 ? node.rawId : `${node.rawId}#${count}`;
    out.set(k, {
      key: k,
      id,
      name: node.name,
      ...(node.revision !== undefined ? { revision: node.revision } : {}),
      solidRefs: node.solidRefs,
      meshRefs: node.meshRefs,
      occurrences: node.occurrences,
    });
  }
  return { rootKey, nodes: out, order };
}
