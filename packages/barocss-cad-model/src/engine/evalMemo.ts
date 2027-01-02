function canonicalPlainJson(val: unknown): unknown {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return val;
    if (Math.abs(val) <= 1e-12) return 0;
    const q = Math.round(val * 1e12) / 1e12;
    return Math.abs(q - val) <= 1e-12 ? (Object.is(q, -0) ? 0 : q) : val;
  }
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(canonicalPlainJson);
  const rec = val as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  const out: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = rec[k];
    if (v === undefined) continue;
    if (k === 'made' && v && typeof v === 'object') {
      const cmd = (v as Record<string, unknown>).command;
      if (cmd === 'emboss' || cmd === 'engrave') continue;
    }
    out[k] = canonicalPlainJson(v);
  }
  return out;
}
import { provenanceOfTree, resolveShopTree } from './shopRows';
// PERF3 A3 (D82): an agent's ops evaluate the same parts again — a proposal's ops when it is accepted or rebased, the
// unchanged prefixes a reference check reads after every batch. Kept by what an evaluation reads (evaluatedPart:
// nodes, parameters, outputs, instances), the last few; a refusal or a superseded run is not kept.
//
// The key is the part's JSON with every node's text kept per node object, and long texts and number arrays in it
// replaced by short stand-ins: an imported STEP text by an id (exact: a small map of the texts seen), a mesh's or a
// cage's numbers by their length and a 64-bit digest. Whole JSON cost 69 ms a lookup with a 30 MB STEP import and
// 53 ms with a 200k-triangle inline mesh; a batch looks up about one part per op and per reference.
import type { ModelNode, StudioDoc } from '../doc/types';
import type { EvalResult } from './evaluate';
import { evaluatedPart } from './wireDoc';
import { bearingDependencyKey } from './bearingContext';

export type Evaluate = (doc: StudioDoc, screwWinding?: number) => Promise<EvalResult | null>;
const KEEP = 16;
const memos = new WeakMap<Evaluate, Evaluate>();

/** The evaluation by content for this callback: distinct evaluators do not borrow each other's results. */
export function rememberedEvaluate(evaluate: Evaluate): Evaluate {
  let m = memos.get(evaluate);
  if (!m) {
    // KEEP is per evaluator. Fresh callbacks deliberately share no cached work.
    const kept = new Map<string, Promise<EvalResult | null>>();
    m = (doc: StudioDoc, screwWinding?: number) => evaluateKept(doc, evaluate, kept, screwWinding); memos.set(evaluate, m); memos.set(m, m);
  }
  return m;
}
const LONG_TEXT = 1 << 16, LONG_ARRAY = 1 << 12, TEXTS = 8;
const texts = new Map<string, number>();
let nextText = 1;
function textId(t: string): number {
  let id = texts.get(t);
  if (id === undefined) { id = nextText++; texts.set(t, id); if (texts.size > TEXTS) texts.delete(texts.keys().next().value!); }
  else { texts.delete(t); texts.set(t, id); }
  return id;
}
const digests = new WeakMap<readonly unknown[], string>();
const bits = new Float64Array(1), words = new Uint32Array(bits.buffer);
/** A long number array's stand-in: its length and two 32-bit FNV-1a hashes of its doubles (kept per array). */
function arrayDigest(a: readonly unknown[]): string | null {
  let d = digests.get(a);
  if (d !== undefined) return d;
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ a.length;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]; if (typeof x !== 'number') return null;
    bits[0] = x; h1 = Math.imul(h1 ^ words[0], 0x01000193); h1 = Math.imul(h1 ^ words[1], 0x01000193); h2 = Math.imul(h2 ^ words[1], 0x01000193) ^ (h2 >>> 13); h2 = Math.imul(h2 ^ words[0], 0x01000193);
  }
  d = `\u0000a${a.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`; digests.set(a, d);
  return d;
}
function shortened(_k: string, v: unknown): unknown {
  if (typeof v === 'string') return v.length > LONG_TEXT ? `\u0000t${textId(v)}` : v;
  if (Array.isArray(v) && v.length > LONG_ARRAY) return arrayDigest(v) ?? v;
  return v;
}
const nodeKeys = new WeakMap<ModelNode, string>();
function nodeKey(n: ModelNode): string { let k = nodeKeys.get(n); if (k === undefined) { k = JSON.stringify(canonicalPlainJson(n), shortened); nodeKeys.set(n, k); } return k; }
const nodesKeys = new WeakMap<readonly ModelNode[], string>();
function nodesKey(nodes: readonly ModelNode[]): string {
  let k = nodesKeys.get(nodes);
  if (k === undefined) { k = nodes.map(nodeKey).join('\u0001'); nodesKeys.set(nodes, k); }
  return k;
}
const nodesJsonKeys = new WeakMap<readonly ModelNode[], string>();
function nodesJsonKey(nodes: readonly ModelNode[]): string {
  let k = nodesJsonKeys.get(nodes);
  if (k === undefined) { k = `[${nodes.map(nodeKey).join(',')}]`; nodesJsonKeys.set(nodes, k); }
  return k;
}
const plainJsonKeys = new WeakMap<object, string>();
function plainJson(v: unknown): string | undefined {
  if (v !== null && typeof v === 'object') {
    let k = plainJsonKeys.get(v);
    if (k === undefined) {
      k = JSON.stringify(v);
      if (k !== undefined) plainJsonKeys.set(v, k);
    }
    return k;
  }
  return JSON.stringify(v);
}
const shortJsonKeys = new WeakMap<object, string>();
function shortJson(v: unknown): string | undefined {
  if (v !== null && typeof v === 'object') {
    let k = shortJsonKeys.get(v);
    if (k === undefined) {
      k = JSON.stringify(v, shortened);
      if (k !== undefined) shortJsonKeys.set(v, k);
    }
    return k;
  }
  if (typeof v === 'string') return JSON.stringify(v.length > LONG_TEXT ? `\u0000t${textId(v)}` : v);
  return JSON.stringify(v);
}
const CATALOGUE_KEYS = ['fits', 'bearings', 'orings', 'rings', 'drives', 'connectors', 'fastenerSizes', 'castingRules', 'mounts'] as const;
function cataloguesKey(doc: StudioDoc): string {
  let out = '';
  for (let i = 0; i < CATALOGUE_KEYS.length; i++) {
    const key = CATALOGUE_KEYS[i], v = doc[key];
    if (v === undefined) continue;
    const s = plainJson(v);
    if (s === undefined) continue;
    out += (out ? ',' : '') + `"${key}":${s}`;
  }
  return `{${out}}`;
}
function shortRecordKey(obj: Record<string, unknown>): string {
  let out = '';
  for (const k of Object.keys(obj).sort()) {
    const v = obj[k];
    if (v === undefined) continue;
    const s = shortJson(v);
    if (s === undefined) continue;
    out += (out ? ',' : '') + `${JSON.stringify(k)}:${s}`;
  }
  return `{${out}}`;
}
function shopRowsKey(shopRows: ReturnType<typeof provenanceOfTree>): string {
  const hit = shortJsonKeys.get(shopRows);
  if (hit !== undefined) return hit;
  let out = '[';
  for (let i = 0; i < shopRows.length; i++) {
    if (i > 0) out += ',';
    const e = shopRows[i];
    out += `{"part":${shortJson(e.part)},"rows":${shortJson(e.rows)}}`;
  }
  out += ']';
  shortJsonKeys.set(shopRows, out);
  return out;
}
function instanceKey(inst: NonNullable<StudioDoc['instances']>[number]): string {
  let out = '';
  for (const k of Object.keys(inst)) {
    const v = (inst as unknown as Record<string, unknown>)[k];
    if (v === undefined) continue;
    const s = k === 'doc' && v !== null && typeof v === 'object' ? partKey(v as StudioDoc, false) : shortJson(v);
    if (s === undefined) continue;
    out += (out ? ',' : '') + `${JSON.stringify(k)}:${s}`;
  }
  return `{${out}}`;
}
function partKey(
  part: StudioDoc,
  clearNodes: boolean,
  shopRows?: ReturnType<typeof provenanceOfTree>,
  bearingDependencies?: string,
): string {
  let out = '';
  const append = (k: string, s: string | undefined) => {
    if (s === undefined) return;
    out += (out ? ',' : '') + `${JSON.stringify(k)}:${s}`;
  };
  for (const k of Object.keys(part)) {
    if (k === 'nodes') { append('nodes', clearNodes ? '[]' : nodesJsonKey(part.nodes)); continue; }
    const v = (part as unknown as Record<string, unknown>)[k];
    if (v === undefined) continue;
    if (k === 'frames' && v !== null && typeof v === 'object') append('frames', shortRecordKey(v as Record<string, unknown>));
    else if (k === 'instances' && Array.isArray(v)) append('instances', `[${v.map(instanceKey).join(',')}]`);
    else append(k, shortJson(v));
  }
  if (shopRows !== undefined) append('shopRows', shopRowsKey(shopRows));
  if (bearingDependencies !== undefined) append('bearingDependencies', shortJson(bearingDependencies));
  return `{${out}}`;
}
const contentKeys = new WeakMap<StudioDoc, string>();
/**
 * A part's nodes and parameters as a key, without writing out its long texts and arrays again (face tables, PERF3 B12);
 * with its section library and weld records (a frame's geometry follows both), and the shop rows its commands and
 * readings take (O7: the fastener sizes and casting rules among them — the studio's command context is rebuilt by it).
 */
export function contentKey(doc: StudioDoc): string {
  const hit = contentKeys.get(doc);
  if (hit !== undefined) return hit;
  const resolved = resolveShopTree(doc);
  if (resolved !== doc) {
    const resolvedHit = contentKeys.get(resolved);
    if (resolvedHit !== undefined) { contentKeys.set(doc, resolvedHit); return resolvedHit; }
  }
  const rows = resolved.frames?.sections?.length ? `\u0002${plainJson(resolved.frames.sections)}` : '';
  const welds = resolved.frames?.welds?.length ? `\u0003${plainJson(resolved.frames.welds)}` : '';
  const ownership = resolved.frames?.beadOwnership !== undefined ? `\u0004${plainJson(resolved.frames.beadOwnership)}` : '';
  const driven = resolved.drivenDimensions ? `\u0006${plainJson(resolved.drivenDimensions)}` : '';
  const key = `${nodesKey(resolved.nodes)}\u0002${plainJson(resolved.parameters ?? null)}${rows}${welds}${ownership}${driven}\u0005${cataloguesKey(resolved)}${bearingDependencyKey(resolved) ?? ''}`;
  contentKeys.set(resolved, key);
  if (resolved !== doc) contentKeys.set(doc, key);
  return key;
}
const evaluationKeys = new WeakMap<StudioDoc, string>();
/**
 * Count of leading nodes shared identically by `a` and `b` (0 if parameters differ).
 * Uses the per-node WeakMap `nodeKey` cache so prefix seed selection stays O(min(|a|, |b|)) without re-stringifying.
 */
export function matchingPrefixNodeCount(a: StudioDoc, b: StudioDoc): number {
  if (plainJson(a.parameters ?? null) !== plainJson(b.parameters ?? null)) return 0;
  const len = Math.min(a.nodes.length, b.nodes.length);
  let matched = 0;
  while (matched < len && (a.nodes[matched] === b.nodes[matched] || nodeKey(a.nodes[matched]) === nodeKey(b.nodes[matched]))) {
    matched++;
  }
  return matched;
}
/** What an evaluation of the document reads, as a key. */
export function evaluationKey(doc: StudioDoc): string {
  const hit = evaluationKeys.get(doc);
  if (hit !== undefined) return hit;
  const part = evaluatedPart(doc);
  const key = `${nodesKey(doc.nodes)}\u0002${partKey(part, true, provenanceOfTree(doc), bearingDependencyKey(part))}`;
  evaluationKeys.set(doc, key);
  return key;
}
const geometrySnapshotKeys = new WeakMap<StudioDoc, string>();
/** Geometry-only snapshot key (omits shop-row provenance origin labels that do not affect CadPartSnapshot). */
export function geometrySnapshotKey(doc: StudioDoc): string {
  const hit = geometrySnapshotKeys.get(doc);
  if (hit !== undefined) return hit;
  const part = evaluatedPart(doc);
  const key = `${nodesKey(doc.nodes)}\u0002${partKey(part, true, undefined, bearingDependencyKey(part))}`;
  geometrySnapshotKeys.set(doc, key);
  return key;
}
function evaluateKept(doc: StudioDoc, evaluate: Evaluate, kept: Map<string, Promise<EvalResult | null>>, screwWinding?: number): Promise<EvalResult | null> {
  const modelKey = evaluationKey(doc);
  const key = screwWinding === undefined ? modelKey : `screw-winding:${screwWinding}:${modelKey}`;
  const have = kept.get(key);
  if (have) { kept.delete(key); kept.set(key, have); return have; }
  const result = evaluate(doc, screwWinding);
  kept.set(key, result); if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  void result.then(r => forgetUnless(kept, key, result, !!r?.ok), () => forgetUnless(kept, key, result, false));
  return result;
}
function forgetUnless(kept: Map<string, Promise<EvalResult | null>>, key: string, result: Promise<EvalResult | null>, ok: boolean) { if (!ok && kept.get(key) === result) kept.delete(key); }
