// A7's revisions (moved here from team/team.ts unchanged, FRf2 O125): the canonical JSON of a document's revision
// fields and its 64-bit FNV-1a, for staleness — free of imports so the model (frames/, a frame following a placed
// part's sketch) pins a part's revision without the team's runner.

/** Minimal structural view of a placed part instance for revision/digest hashing (keeps `util/` below `engine/`). */
export interface RevisionInstanceLike {
  readonly id: string;
  readonly name?: string;
  readonly doc: RevisionDocLike;
  readonly position?: unknown;
  readonly rotation?: unknown;
  readonly hidden?: boolean;
}
/** Minimal structural view of a StudioDoc for revision/digest hashing (keeps `util/` below `engine/`). */
export interface RevisionDocLike {
  readonly nodes: readonly unknown[];
  readonly frames?: {
    readonly sections?: readonly unknown[];
    readonly welds?: readonly unknown[];
    readonly beadOwnership?: unknown;
  };
  readonly instances?: readonly RevisionInstanceLike[];
}

const canonicalNumber = (x: number): string => (Number.isFinite(x) ? (x === 0 ? '0' : String(x)) : 'null');

/** The canonical JSON of a value: object keys sorted, so equal documents give equal text. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (ArrayBuffer.isView(v)) {
    if (v instanceof DataView) return '{}';
    const arr = v as unknown as ArrayLike<number | bigint>;
    const parts = new Array<string>(arr.length);
    for (let i = 0; i < arr.length; i++) {
      const x = arr[i];
      parts[i] = typeof x === 'number' ? canonicalNumber(x) : String(x);
    }
    return `[${parts.join(',')}]`;
  }
  if (Array.isArray(v)) {
    const parts = new Array<string>(v.length);
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      if (typeof x === 'number') parts[i] = canonicalNumber(x);
      else if (x === null || typeof x !== 'object') parts[i] = JSON.stringify(x) ?? 'null';
      else parts[i] = canonical(x);
    }
    return `[${parts.join(',')}]`;
  }
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}
/** Authored inputs read by part conversion and evaluation (engine/part.ts and engine/evaluate.ts). */
const MODEL_FIELDS = ['nodes', 'parameters', 'parameterExpressions', 'drivenDimensions', 'outputs', 'fits', 'bearings', 'orings', 'rings', 'drives', 'connectors'] as const;
/** Geometry and evaluated domain rows, recursively for placed parts; no body looks or workflow records. */
export function modelContent<T extends RevisionDocLike>(doc: T): Record<string, unknown> {
  const raw = doc as unknown as Record<string, unknown>;
  return { ...Object.fromEntries(MODEL_FIELDS.map(k => [k, raw[k]])),
    frames: { sections: doc.frames?.sections ?? [], welds: doc.frames?.welds ?? [], beadOwnership: doc.frames?.beadOwnership },
    instances: (doc.instances ?? []).map(i => ({ id: i.id, name: i.name, model: modelContent(i.doc), position: i.position, rotation: i.rotation, hidden: !!i.hidden })),
  };
}
/** What a revision covers: every model input plus the authored contracts a patch may depend on. */
const REVISION_FIELDS = [...MODEL_FIELDS, 'frames', 'bodies', 'requirements', 'brief', 'references', 'process', 'printer', 'print', 'mould', 'machining', 'casting', 'drafts', 'interfaces', 'instances', 'fastenerSizes', 'castingRules', 'mounts'] as const;
/** The canonical JSON of what a revision covers: equal exactly when the states a patch depends on are equal. */
/** The fields a revision reads, as a value. */
export const revisionContent = <T extends RevisionDocLike>(doc: T) => Object.fromEntries(REVISION_FIELDS.map(k => [k, (doc as unknown as Record<string, unknown>)[k]]));
export const canonicalOf = <T extends RevisionDocLike>(doc: T) => canonical(revisionContent(doc));
/**
 * The document's revision: a 64-bit FNV-1a (two 32-bit lanes) of its canonical JSON, 16 hex digits — **for staleness,
 * not integrity**: equal hashes are confirmed by comparing the canonical JSON before a patch is applied (`integrate`'s
 * `bases`), so a collision cannot apply a patch to another state.
 */
export function revisionOf<T extends RevisionDocLike>(doc: T): string { return fnv64(canonicalOf(doc)); }
/** A text's 64-bit FNV-1a (two 32-bit lanes), 16 hex digits: the revision's hash, over any text (CG6's content keys). */
export function fnv64(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0x050c5d1f;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0; h2 ^= c; h2 = Math.imul(h2, 0x01000193) >>> 0; h2 = (h2 ^ (h1 >>> 7)) >>> 0; }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** The revision after `rev`: A → B … Z → AA, 01 → 02, 1 → 2; none → A. */
export function nextRevision(rev: string | undefined): string {
  if (!rev || rev === '-') return 'A';
  if (/^\d+$/.test(rev)) return String(Number(rev) + 1).padStart(rev.length, '0');
  if (/^[A-Z]+$/.test(rev)) {
    const n = [...rev].reduce((t, c) => t * 26 + c.charCodeAt(0) - 64, 0) + 1;
    let s = '', k = n;
    while (k > 0) { const r = (k - 1) % 26; s = String.fromCharCode(65 + r) + s; k = Math.floor((k - 1) / 26); }
    return s;
  }
  return rev + '.1';
}
