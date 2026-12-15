// File-only representation. The last record is the root. Each occurrence or pending revision
// keeps its complete metadata and replaces only its doc with an earlier table index.
import type { StudioDoc } from '../doc/types';
import { assemblyDocumentCountProblem } from '../doc/validateHelpers';
import { canonical } from '../util/revision';

const FORMAT = 'barocss-cad-assembly';
const MAX_PLACEMENTS = 16_384;
const MAX_DEPTH = 64;
// Several existing consumers walk the expanded tree. Bound their logical input as well as the table.
const MAX_EXPANDED_CHARS = 128 * 1024 * 1024;
type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

function mapLinks(doc: Row, link: (child: unknown) => unknown): Row {
  const copy = { ...doc };
  function mapSlot(slot: unknown) {
    if (!record(slot)) throw new Error('Invalid assembly placement.');
    return { ...slot, doc: link(slot.doc) };
  }
  if (doc.instances !== undefined) {
    if (!Array.isArray(doc.instances) || doc.instances.length > MAX_PLACEMENTS) throw new Error('Invalid assembly placement count.');
    copy.instances = doc.instances.map(mapSlot);
  }
  if (doc.pendingParts !== undefined) {
    if (!record(doc.pendingParts)) throw new Error('Invalid pending assembly definitions.');
    copy.pendingParts = Object.fromEntries(Object.entries(doc.pendingParts).map(([id, part]) => [id, mapSlot(part)]));
  }
  if (doc.linkedDesigns !== undefined) {
    if (!record(doc.linkedDesigns)) throw new Error('Invalid linked design definitions.');
    copy.linkedDesigns = Object.fromEntries(Object.entries(doc.linkedDesigns).map(([id, def]) => [id, mapSlot(def)]));
  }
  return copy;
}

/** An inline document stays inline unless two stored part documents are JSON-equivalent. */
export function storeAssembly(doc: StudioDoc): unknown {
  if (!doc.instances?.length && !doc.pendingParts && !doc.linkedDesigns) return doc;
  const rows: Row[] = [];
  const byContent = new Map<string, number>();
  const byIdentity = new WeakMap<object, number>();
  const visiting = new Set<object>();
  let repeated = false;
  let slots = 0;
  function store(value: unknown): number {
    if (!record(value)) throw new Error('Invalid assembly definition.');
    const known = byIdentity.get(value);
    if (known !== undefined) { repeated = true; return known; }
    if (visiting.has(value) || visiting.size >= MAX_DEPTH) throw new Error('Cyclic or too deeply nested assembly.');
    visiting.add(value);
    const row = mapLinks(value, child => {
      if (++slots > MAX_PLACEMENTS) throw new Error('Assembly placement limit exceeded.');
      return store(child);
    });
    visiting.delete(value);
    // Compare the full serialized values, including geometry and revision-specific fields.
    const key = canonical(JSON.parse(JSON.stringify(row)));
    let index = byContent.get(key);
    if (index === undefined) {
      const problem = assemblyDocumentCountProblem(rows.length + 1);
      if (problem) throw new Error(problem);
      index = rows.length;
      rows.push(row);
      byContent.set(key, index);
    } else repeated = true;
    byIdentity.set(value, index);
    return index;
  }
  store(doc);
  if (!repeated) return doc;
  const stored = { format: FORMAT, version: 1, documents: rows };
  // Reject excessive expansion before any pre-save checks visit each placement.
  loadAssembly(stored);
  return stored;
}

/** Admit the table before passing the reconstructed document to ordinary Studio validation. */
export function loadAssembly(value: unknown): unknown {
  if (!record(value) || value.format !== FORMAT) return value;
  if (value.version !== 1) throw new Error('Unsupported shared assembly file version.');
  const rows = value.documents;
  if (!Array.isArray(rows) || !rows.length) throw new Error('Missing assembly definitions.');
  const problem = assemblyDocumentCountProblem(rows.length);
  if (problem) throw new Error(problem);
  const definitions: { doc: Row; depth: number; placements: number; chars: number }[] = [];
  const referenced = new Set<number>();
  let slots = 0;
  for (const row of rows) {
    if (!record(row) || row.format !== 'barocss-cad-model' || !Array.isArray(row.nodes)) throw new Error('Invalid assembly definition.');
    let depth = 1, placements = 0, chars = JSON.stringify(row).length;
    const doc = mapLinks(row, index => {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= definitions.length) throw new Error('Invalid assembly definition reference.');
      referenced.add(index);
      const child = definitions[index];
      depth = Math.max(depth, child.depth + 1);
      placements += 1 + child.placements;
      chars += child.chars;
      if (++slots > MAX_PLACEMENTS || placements > MAX_PLACEMENTS) throw new Error('Assembly placement limit exceeded.');
      if (depth > MAX_DEPTH) throw new Error('Assembly nesting limit exceeded.');
      return child.doc;
    });
    if (chars > MAX_EXPANDED_CHARS) throw new Error('Expanded assembly document size limit exceeded.');
    definitions.push({ doc, depth, placements, chars });
  }
  if (referenced.size !== rows.length - 1) throw new Error('Unreferenced assembly definition.');
  return definitions[definitions.length - 1].doc;
}
