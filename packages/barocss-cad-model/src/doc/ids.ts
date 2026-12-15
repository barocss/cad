// Stable feature ids (A1): every node carries `id`, `n<k>` with k a serial the document hands out once and
// never again (`StudioDoc.nextId`). The kernel feature is that id, so a face is `n3.top` for as long as the
// feature that made it lives: deleting, moving or inserting other features renames nothing. A document built
// by appending numbers its features as they come (node i is `n<i>`), so its names read as they always did; a
// node without an id (an older file, a hand-built document) is given one by `withIds`.
import type { ConfigurationDesignTable, ConfigurationRow, ModelNode, StudioDoc } from './types';

/** A node's feature id (its `id`; one without reads as its index, `n<i>`). */
export const featureId = (nodes: readonly ModelNode[], index: number): string => nodes[index]?.id ?? `n${index}`;

const serial = (id: string | undefined): number => { const m = /^n(\d+)$/.exec(id ?? ''); return m ? Number(m[1]) : -1; };

/** The next serial a document hands out: past every id it has, and never below what it handed out before. */
export function nextSerial(doc: Pick<StudioDoc, 'nodes' | 'nextId'>): number {
  let next = Math.max(doc.nextId ?? 0, doc.nodes.length);
  for (const n of doc.nodes) next = Math.max(next, serial(n.id) + 1);
  return next;
}

/**
 * The document with an id on every node (the same object when each has one). A node without one takes `n<i>`
 * (its index) when no node has it and it was never handed out (i ≥ `nextId`), so a document built by appending
 * — or an older file — reads as it always did; otherwise the next serial. `nextId` is kept past every id.
 */
export function withIds<T extends Pick<StudioDoc, 'nodes' | 'nextId'>>(doc: T): T {
  let missing = false;
  for (const n of doc.nodes) if (n.id === undefined) { missing = true; break; }
  if (!missing) { const next0 = nextSerial(doc); return doc.nextId === next0 ? doc : { ...doc, nextId: next0 }; }
  const used = new Set(doc.nodes.flatMap(n => n.id === undefined ? [] : [n.id])), floor = doc.nextId ?? 0;
  let next = floor; for (const id of used) next = Math.max(next, serial(id) + 1);
  const nodes = doc.nodes.map((n, i) => {
    if (n.id !== undefined) return n;
    let id = `n${i}`;
    if (i < floor || used.has(id)) { while (used.has(`n${next}`)) next++; id = `n${next++}`; }
    used.add(id);
    return { ...n, id };
  });
  return { ...doc, nodes, nextId: nextSerial({ nodes, nextId: next }) };
}

const indexCache = new WeakMap<readonly ModelNode[], Map<string, number>>();
const TEXT_INTERNAL = /^(.+)_g(0|[1-9]\d*)_c(0|[1-9]\d*)_(sketch|extrude|union)$/;
function textOwner(id: string): string | null { return TEXT_INTERNAL.exec(id)?.[1] ?? null; }
function textInternalOwner(node: ModelNode, id: string): boolean {
  return node.kind === 'text' || ((node.kind === 'text-relief' || node.kind === 'surface-emboss') && TEXT_INTERNAL.exec(id)?.[4] === 'sketch');
}

/** The authored node of an exact id, a patterned hole, or a strictly formed text component id. */
export function nodeIndexOf(nodes: readonly ModelNode[], id: string): number {
  let map = indexCache.get(nodes);
  if (!map) { map = new Map(nodes.map((_, i) => [featureId(nodes, i), i])); indexCache.set(nodes, map); }
  const direct = map.get(id) ?? map.get(id.replace(/_p\d+$/, ''));
  if (direct !== undefined) return direct;
  const owner = textOwner(id), index = owner === null ? undefined : map.get(owner);
  return index !== undefined && textInternalOwner(nodes[index], id) ? index : -1;
}

/**
 * The feature ids a persistent name is made from: a face `n3.top#2`, an edge `n2.side0|n1.top`, a mesh face's
 * merged names `n1.top+n2.cap`. (Not a mate's origin plane `origin:xy`: it has no `.`.)
 */
export function featureIdsOf(name: string): string[] {
  const out: string[] = [];
  for (const part of name.split(/[|+]/)) { const dot = part.indexOf('.'); if (dot > 0) out.push(part.slice(0, dot)); }
  return out;
}
/** The node indices a persistent name comes from (those still in `nodes`). */
export function nodesOfName(nodes: readonly ModelNode[], name: string): number[] {
  return featureIdsOf(name).map(id => nodeIndexOf(nodes, id)).filter(i => i >= 0);
}
/** A persistent name with its feature ids replaced (`rename` returns the new id, or the same). */
export function renameFeatureIds(name: string, rename: (id: string) => string): string {
  return name.split(/([|+])/).map(part => {
    const dot = part.indexOf('.');
    const head = dot > 0 ? rename(part.slice(0, dot)) + part.slice(dot) : part;
    return head.replace(/@([A-Za-z][A-Za-z0-9]*)_/g, (_, scope: string) => `@${rename(scope)}_`);
  }).join('');
}
/** Existing names retain their meaning; generated text ownership additionally needs the actual node context. */
export function fromFeature(name: string, id: string, nodes?: readonly ModelNode[]): boolean {
  for (const feature of featureIdsOf(name)) {
    if (feature === id || feature.replace(/_p\d+$/, '') === id) return true;
    if (!nodes || textOwner(feature) !== id) continue;
    const owner = nodeIndexOf(nodes, id);
    if (owner >= 0 && textInternalOwner(nodes[owner], feature) && nodeIndexOf(nodes, feature) === owner) return true;
  }
  return false;
}
/** Whether a face (by its name) is a cut face of a split with serial `from` or later (a section's splits). */
export function cutAfter(name: string, from: number): boolean {
  for (const part of name.split('+')) { const m = /^n(\d+)\.cut/.exec(part); if (m && Number(m[1]) >= from) return true; }
  return false;
}

// Body keys (A1.1b): a body is keyed by the serial of the feature that produced it, `b<k>` for node `n<k>`
// (`b<k>_<side>` for a split's halves, `b<k>_part<j>` for an import's or a separation's solids), so looks,
// materials and animation tracks stay with it as features come and go. A document built by appending has
// node i = n<i>, so its keys read as they always did.
/** The serial of a feature id `n<k>` (−1 for anything else). */
export const serialOf = (id: string): number => serial(id);
/** The key of the body node `index` makes (`side`: 'solid', or a split's or an import's part). */
export const bodyKeyFor = (nodes: readonly ModelNode[], index: number, side = 'solid'): string => {
  // (An assembly cut's difference is its body again: the key the part's body has, so a cut does not rename it.)
  const cut = nodes[index];
  if (isAssemblyCut(cut) && side === 'solid') return bodyKeyFor(nodes, cut.parent.node, cut.parent.side);
  const k = serial(featureId(nodes, index)), at = k >= 0 ? `b${k}` : `b${featureId(nodes, index)}`;
  return side === 'solid' ? at : `${at}_${side}`;
};
/** The node and side a body key names (null when no node has it). */
export function bodyNodeOf(nodes: readonly ModelNode[], key: string): { node: number; side: string } | null {
  const m = /^b(\d+)(?:_(.+))?$/.exec(key); if (!m) return null;
  let node = nodeIndexOf(nodes, `n${m[1]}`), side = m[2] ?? 'solid';
  if (node < 0) return null;
  // (Through the assembly cuts made of it, the last one: the body as it stands.)
  for (let j = node + 1; j < nodes.length; j++) { const c = nodes[j]; if (isAssemblyCut(c) && c.parent.node === node && c.parent.side === side) { node = j; side = 'solid'; } }
  return { node, side };
}
/** A difference an assembly cut made (engine/assemblyCut.ts): it stands for the body it cuts. */
export const isAssemblyCut = (n: ModelNode | undefined): n is Extract<ModelNode, { kind: 'difference' }> => n?.kind === 'difference' && n.made?.command === 'assembly-cut';

// Persistent, never-reused configuration row IDs (#3872): every configuration row carries an immutable `rowId`
// (`cfg_<k>`) handed out monotonically from `ConfigurationDesignTable.nextRowId` and never recycled after deletion
// (`retiredRowIds`). Drawing views, family tables, and assembly occurrence bindings reference `rowId` so renaming
// a configuration row never breaks downstream links.
const CFG_ROW_ID_RE = /^cfg_([1-9]\d*)$/;

/** Extracts the numeric serial of a canonical configuration `rowId` (`cfg_<k>`), or `0` for custom IDs. */
export function configurationRowSerialOf(rowId: string | undefined): number {
  const m = CFG_ROW_ID_RE.exec(rowId ?? '');
  return m ? Number(m[1]) : 0;
}

/** Next monotonic configuration row serial past every existing and retired `rowId` in the table. */
export function nextConfigurationRowSerial(table: Pick<ConfigurationDesignTable, 'rows' | 'nextRowId' | 'retiredRowIds'>): number {
  let next = Number.isInteger(table.nextRowId) && (table.nextRowId ?? 0) >= 1 ? table.nextRowId! : 1;
  for (const row of table.rows) {
    next = Math.max(next, configurationRowSerialOf(row.rowId) + 1);
  }
  if (table.retiredRowIds) {
    for (const rid of table.retiredRowIds) {
      next = Math.max(next, configurationRowSerialOf(rid) + 1);
    }
  }
  return next;
}

/** Allocates one fresh, never-reused immutable `rowId` (`cfg_<k>`) and its successor `nextRowId`. */
export function allocateConfigurationRowId(
  table: Pick<ConfigurationDesignTable, 'rows' | 'nextRowId' | 'retiredRowIds'>,
): { readonly rowId: string; readonly nextRowId: number } {
  const used = new Set<string>();
  for (const r of table.rows) if (r.rowId) used.add(r.rowId);
  if (table.retiredRowIds) for (const rid of table.retiredRowIds) used.add(rid);
  let seq = nextConfigurationRowSerial(table);
  while (used.has(`cfg_${seq}`)) seq++;
  return { rowId: `cfg_${seq}`, nextRowId: seq + 1 };
}

/**
 * Deterministically assigns immutable `rowId` values (`cfg_<k>`) to any rows lacking one, while advancing
 * `nextRowId` past all existing and retired IDs. Returns the identical table object when already normalized.
 */
export function withConfigurationRowIds(table: ConfigurationDesignTable): ConfigurationDesignTable {
  let missing = false;
  for (const row of table.rows) {
    if (typeof row.rowId !== 'string' || !row.rowId.trim()) {
      missing = true;
      break;
    }
  }
  const next0 = nextConfigurationRowSerial(table);
  if (!missing) {
    return table.nextRowId === next0 ? table : { ...table, nextRowId: next0 };
  }
  const used = new Set<string>();
  for (const r of table.rows) if (typeof r.rowId === 'string' && r.rowId.trim()) used.add(r.rowId.trim());
  if (table.retiredRowIds) for (const rid of table.retiredRowIds) if (typeof rid === 'string' && rid.trim()) used.add(rid.trim());
  let seq = next0;
  const rows: ConfigurationRow[] = table.rows.map((row) => {
    if (typeof row.rowId === 'string' && row.rowId.trim()) return row;
    while (used.has(`cfg_${seq}`)) seq++;
    const rowId = `cfg_${seq++}`;
    used.add(rowId);
    return { ...row, rowId };
  });
  const finalNext = Math.max(seq, nextConfigurationRowSerial({ rows, nextRowId: seq, retiredRowIds: table.retiredRowIds }));
  return { ...table, nextRowId: finalNext, rows };
}

/**
 * Applies `withConfigurationRowIds` across `doc.designTable` and recursively across `doc.instances[].doc`.
 * Returns the identical document reference when nothing changed.
 */
export function withConfigurationRowIdsOnDoc<T extends Pick<StudioDoc, 'designTable' | 'instances'>>(doc: T): T {
  let changed = false;
  let nextDesignTable = doc.designTable;
  if (doc.designTable) {
    const normalized = withConfigurationRowIds(doc.designTable);
    if (normalized !== doc.designTable) {
      nextDesignTable = normalized;
      changed = true;
    }
  }
  let nextInstances = doc.instances;
  if (doc.instances && doc.instances.length > 0) {
    let instChanged = false;
    const mapped = doc.instances.map((inst) => {
      const nextChild = withConfigurationRowIdsOnDoc(inst.doc);
      if (nextChild === inst.doc) return inst;
      instChanged = true;
      return { ...inst, doc: nextChild };
    });
    if (instChanged) {
      nextInstances = mapped;
      changed = true;
    }
  }
  if (!changed) return doc;
  return {
    ...doc,
    ...(nextDesignTable ? { designTable: nextDesignTable } : {}),
    ...(nextInstances ? { instances: nextInstances } : {}),
  };
}
