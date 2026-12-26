// Serializable B-Rep Topology Lineage (TNP v2, issue #912).
//
// Records operation-level face and edge evolution (`retained | modified | split | generated | deleted`)
// directly in plain JSON on `Brep.lineage` and `CadPartOutput.lineage` across Boolean, Split, Fillet,
// Chamfer, Shell, and Pattern operations, and provides deterministic forward/backward lineage queries
// for downstream topological reference resolution.
import type { Brep, BrepFace } from './brep-core.js';
import type { Curve, Point } from '../types.js';
import { curveDomain, curveEvaluator } from '../core/math.js';
import { clamp, midpoint3, dot, clone3 } from '../core/vec3.js';

import { appendToMapArray, addToMapSet } from '../core/kernel-ssot-utils.js';

import {
  cachedBrepEntityMaps,
  getBooleanCertifiedFrozenScope,
  getPreindexedBrepTopology,
  isForward,
  type BooleanCertifiedFrozenScope,
} from './brep-types-internal.js';

export type BrepLineageRelation = 'retained' | 'modified' | 'split' | 'merged' | 'generated' | 'deleted';
export type BrepLineageEntityKind = 'face' | 'edge';

export interface BrepLineageEntry {
  readonly opId: string;
  readonly sourceEntityIds: readonly string[];
  readonly relation: BrepLineageRelation;
  readonly targetEntityIds: readonly string[];
  readonly entityKind?: BrepLineageEntityKind;
  readonly opKind?: string;
}

export interface BrepLineageTable {
  readonly version: 1;
  readonly entries: readonly BrepLineageEntry[];
}

const VALID_RELATIONS = new Set<string>(['retained', 'modified', 'split', 'merged', 'generated', 'deleted']);

const entityIdOf = (entity: { readonly id: string; readonly name?: string }): string => entity.name ?? entity.id;

/** Strips a `#k` split-piece suffix from a persistent name. */
export const stripPieceSuffix = (name: string): string => {
  const hash = name.lastIndexOf('#');
  if (hash < 0 || hash === name.length - 1) return name;
  for (let i = hash + 1; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c < 48 || c > 57) return name;
  }
  return name.slice(0, hash);
};

/** Strips a pattern instance suffix (`@1`, `@1,2`, `@m`) from a persistent name segment. */
function stripPatternSuffixFromAtom(atom: string): { readonly base: string; readonly patterned: boolean } {
  const withoutPiece = stripPieceSuffix(atom);
  const idx = withoutPiece.lastIndexOf('@');
  if (idx <= 0) return { base: atom, patterned: false };
  return { base: withoutPiece.slice(0, idx), patterned: true };
}

/** Strips pattern suffixes from either a face name or a `faceA|faceB` edge name. */
function stripPatternSuffix(name: string): { readonly base: string; readonly patterned: boolean } {
  const withoutPiece = stripPieceSuffix(name);
  if (!withoutPiece.includes('|')) return stripPatternSuffixFromAtom(name);
  const parts = withoutPiece.split('|');
  let patterned = false;
  const bases: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const stripped = stripPatternSuffixFromAtom(parts[i]);
    if (stripped.patterned) patterned = true;
    bases.push(stripped.base);
  }
  bases.sort();
  return { base: bases.join('|'), patterned };
}

/** Validates structural well-formedness of a serializable lineage table; returns null when valid. */
export function validateLineageTable(table: BrepLineageTable): string | null {
  if (!table || typeof table !== 'object') return 'lineage must be an object';
  if (table.version !== 1) return `lineage version must be 1, got ${String((table as { version?: unknown }).version)}`;
  if (!Array.isArray(table.entries)) return 'lineage.entries must be an array';
  for (let i = 0; i < table.entries.length; i++) {
    const e = table.entries[i];
    if (!e || typeof e !== 'object') return `lineage.entries[${i}] must be an object`;
    if (typeof e.opId !== 'string' || !e.opId) return `lineage.entries[${i}].opId must be a non-empty string`;
    if (!VALID_RELATIONS.has(e.relation)) return `lineage.entries[${i}].relation is invalid`;
    if (!Array.isArray(e.sourceEntityIds) || !e.sourceEntityIds.every((x: unknown) => typeof x === 'string')) return `lineage.entries[${i}].sourceEntityIds must be string[]`;
    if (!Array.isArray(e.targetEntityIds) || !e.targetEntityIds.every((x: unknown) => typeof x === 'string')) return `lineage.entries[${i}].targetEntityIds must be string[]`;
    if (e.entityKind !== undefined && e.entityKind !== 'face' && e.entityKind !== 'edge') return `lineage.entries[${i}].entityKind must be face or edge`;
  }
  return null;
}

function entryDedupeKey(e: BrepLineageEntry): string {
  return `${e.opId}|${e.entityKind ?? ''}|${e.relation}|${e.sourceEntityIds.join(',')}|${e.targetEntityIds.join(',')}`;
}

interface LineageTableMeta {
  readonly opIds: ReadonlySet<string>;
  readonly entryCount: number;
  readonly prefixTables: readonly WeakRef<BrepLineageTable>[];
  keysByOpId?: Map<string, Set<string>>;
  compactedAtLength?: number;
  seenFaces?: Set<string>;
  seenEdges?: Set<string>;
  seenOther?: Set<string>;
  seenConsumed?: boolean;
}
const lineageTableMeta = new WeakMap<BrepLineageTable, LineageTableMeta>();
const fullyTrackedLineageBreps = new WeakSet<Brep>();

function isIdentityRetainedEntry(e: BrepLineageEntry): boolean {
  return (
    e.relation === 'retained'
    && e.sourceEntityIds.length === 1
    && e.targetEntityIds.length === 1
    && e.sourceEntityIds[0] === e.targetEntityIds[0]
  );
}

function recordEntryInSeenSets(
  e: BrepLineageEntry,
  seenFaces: Set<string>,
  seenEdges: Set<string>,
  seenOther: Set<string>,
): void {
  const seen = e.entityKind === 'face' ? seenFaces : e.entityKind === 'edge' ? seenEdges : seenOther;
  if (isIdentityRetainedEntry(e)) {
    seen.add(e.sourceEntityIds[0]);
    return;
  }
  for (let s = 0; s < e.sourceEntityIds.length; s++) seen.add(e.sourceEntityIds[s]);
  for (let t = 0; t < e.targetEntityIds.length; t++) seen.add(e.targetEntityIds[t]);
}

function getOrBuildOpIdKeySet(table: BrepLineageTable, meta: LineageTableMeta, opId: string): Set<string> {
  if (!meta.keysByOpId) meta.keysByOpId = new Map<string, Set<string>>();
  let set = meta.keysByOpId.get(opId);
  if (!set) {
    set = new Set<string>();
    const entries = table.entries;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].opId === opId) set.add(entryDedupeKey(entries[i]));
    }
    meta.keysByOpId.set(opId, set);
  }
  return set;
}

/** Merges lineage tables chronologically, deduplicating identical entries from shared DAG ancestors. */
export function mergeLineageTables(...tables: readonly (BrepLineageTable | undefined)[]): BrepLineageTable | undefined {
  const nonEmpty: BrepLineageTable[] = [];
  for (let t = 0; t < tables.length; t++) {
    const table = tables[t];
    if (table?.entries.length) nonEmpty.push(table);
  }
  if (nonEmpty.length === 0) return undefined;

  // Fast path 1: single already-deduplicated table.
  if (nonEmpty.length === 1) {
    const only = nonEmpty[0];
    const m0 = lineageTableMeta.get(only);
    if (m0 && m0.entryCount === only.entries.length) return only;
  }

  // Fast path 2: last table was already constructed from the exact preceding prefix tables in order.
  const last = nonEmpty[nonEmpty.length - 1];
  const lastMeta = lineageTableMeta.get(last);
  if (lastMeta && lastMeta.entryCount === last.entries.length && lastMeta.prefixTables.length === nonEmpty.length - 1) {
    let prefixMatches = true;
    for (let i = 0; i < lastMeta.prefixTables.length; i++) {
      if (lastMeta.prefixTables[i].deref() !== nonEmpty[i]) { prefixMatches = false; break; }
    }
    if (prefixMatches) return last;
  }

  // Fast path 3: first table is already deduplicated — copy it directly and reuse cached per-opId key sets (#5148).
  const first = nonEmpty[0];
  const m0 = lineageTableMeta.get(first);
  if (m0 && m0.entryCount === first.entries.length) {
    const entries: BrepLineageEntry[] = first.entries.slice();
    const seenOpIds = new Set<string>(m0.opIds);
    const nextKeysByOpId = new Map<string, Set<string>>();
    if (m0.keysByOpId) {
      for (const [k, v] of m0.keysByOpId) nextKeysByOpId.set(k, v);
    }
    const ownedOpSets = new Set<string>();
    const ensureMutableOpSet = (opId: string): Set<string> => {
      let existing = nextKeysByOpId.get(opId);
      if (!existing) {
        existing = new Set<string>(getOrBuildOpIdKeySet(first, m0, opId));
        nextKeysByOpId.set(opId, existing);
        ownedOpSets.add(opId);
        return existing;
      }
      if (!ownedOpSets.has(opId)) {
        existing = new Set<string>(existing);
        nextKeysByOpId.set(opId, existing);
        ownedOpSets.add(opId);
      }
      return existing;
    };
    for (let t = 1; t < nonEmpty.length; t++) {
      const tbl = nonEmpty[t];
      const mt = lineageTableMeta.get(tbl);
      const tDeduped = !!(mt && mt.entryCount === tbl.entries.length);
      if (tDeduped) {
        let overlapOps: Set<string> | null = null;
        for (const op of mt.opIds) {
          if (seenOpIds.has(op)) {
            if (!overlapOps) overlapOps = new Set<string>();
            overlapOps.add(op);
          }
        }
        if (!overlapOps) {
          for (let i = 0; i < tbl.entries.length; i++) entries.push(tbl.entries[i]);
          for (const op of mt.opIds) seenOpIds.add(op);
        } else {
          for (let i = 0; i < tbl.entries.length; i++) {
            const entry = tbl.entries[i];
            if (overlapOps.has(entry.opId)) {
              const opSet = ensureMutableOpSet(entry.opId);
              const key = entryDedupeKey(entry);
              if (opSet.has(key)) continue;
              opSet.add(key);
            }
            entries.push(entry);
          }
          for (const op of mt.opIds) seenOpIds.add(op);
        }
      } else {
        // Untracked table: dedupe within itself (and against prior entries only if an opId overlaps).
        const newOps = new Set<string>();
        for (let i = 0; i < tbl.entries.length; i++) {
          const entry = tbl.entries[i];
          const opId = entry.opId;
          const key = entryDedupeKey(entry);
          if (seenOpIds.has(opId)) {
            const opSet = ensureMutableOpSet(opId);
            if (opSet.has(key)) continue;
            opSet.add(key);
          } else {
            let localSet = nextKeysByOpId.get(opId);
            if (!localSet) {
              localSet = new Set<string>();
              nextKeysByOpId.set(opId, localSet);
              ownedOpSets.add(opId);
            }
            if (localSet.has(key)) continue;
            localSet.add(key);
            newOps.add(opId);
          }
          entries.push(entry);
        }
        for (const op of newOps) seenOpIds.add(op);
      }
    }
    const prevLen = first.entries.length;
    let seenFaces: Set<string> | undefined;
    let seenEdges: Set<string> | undefined;
    let seenOther: Set<string> | undefined;
    if (m0.seenFaces && m0.seenEdges && m0.seenOther) {
      // Linear chain fast path (#5148): transfer ownership of seen sets in O(1) without cloning 3,000+ strings.
      // Clearing `m0.seen*` guarantees any second DAG branch on `first` rebuilds its own independent snapshot.
      seenFaces = m0.seenFaces;
      seenEdges = m0.seenEdges;
      seenOther = m0.seenOther;
      m0.seenFaces = undefined;
      m0.seenEdges = undefined;
      m0.seenOther = undefined;
      for (let i = prevLen; i < entries.length; i++) {
        recordEntryInSeenSets(entries[i], seenFaces, seenEdges, seenOther);
      }
    }
    const result: BrepLineageTable = { version: 1, entries };
    lineageTableMeta.set(result, {
      opIds: seenOpIds,
      entryCount: entries.length,
      prefixTables: nonEmpty.slice(0, nonEmpty.length - 1).map(t => new WeakRef(t)),
      ...(nextKeysByOpId.size > 0 ? { keysByOpId: nextKeysByOpId } : {}),
      ...(m0.compactedAtLength !== undefined ? { compactedAtLength: m0.compactedAtLength } : {}),
      ...(seenFaces ? { seenFaces, seenEdges, seenOther } : {}),
    });
    return result;
  }

  // Fallback: full deduplication when the first table was not produced by mergeLineageTables.
  const entries: BrepLineageEntry[] = [];
  const seen = new Set<string>();
  const opIds = new Set<string>();
  for (let t = 0; t < nonEmpty.length; t++) {
    const table = nonEmpty[t];
    for (let i = 0; i < table.entries.length; i++) {
      const entry = table.entries[i];
      const key = entryDedupeKey(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      opIds.add(entry.opId);
      entries.push(entry);
    }
  }
  const result: BrepLineageTable = { version: 1, entries };
  lineageTableMeta.set(result, {
    opIds,
    entryCount: entries.length,
    prefixTables: nonEmpty.length > 1 ? nonEmpty.slice(0, nonEmpty.length - 1).map(t => new WeakRef(t)) : [],
  });
  return result;
}

function withLineage(brep: Brep, lineage: BrepLineageTable): Brep {
  if (!Object.isFrozen(brep)) {
    (brep as { lineage?: BrepLineageTable }).lineage = lineage;
    return brep;
  }
  const next: Brep = { ...brep, lineage };
  const fp = brepFingerprintCache.get(brep);
  if (fp) brepFingerprintCache.set(next, fp);
  return next;
}

/** Returns `brep` with `entries` appended after `priorTables`, preserving unfrozen `Brep` identity for WeakMap caches. */
const AUTO_COMPACT_LINEAGE_THRESHOLD = 1024;

export function appendLineage(
  brep: Brep,
  entries: readonly BrepLineageEntry[],
  ...priorTables: readonly (BrepLineageTable | undefined)[]
): Brep {
  let effectivePriors = priorTables;
  let effectiveEntries = entries;
  if (priorTables.length > 0 && priorTables[0] && priorTables[0].entries.length >= AUTO_COMPACT_LINEAGE_THRESHOLD) {
    let p0 = priorTables[0];
    let p0Meta = lineageTableMeta.get(p0);
    if (!p0Meta?.seenFaces || !p0Meta.seenEdges || !p0Meta.seenOther) {
      p0 = compactLineageTable(p0);
      p0Meta = lineageTableMeta.get(p0);
      if (p0 !== priorTables[0]) {
        const copy = priorTables.slice();
        copy[0] = p0;
        effectivePriors = copy;
      }
    }
    if (p0Meta?.seenFaces && p0Meta.seenEdges && p0Meta.seenOther && entries.length > 0) {
      const sf = p0Meta.seenFaces, se = p0Meta.seenEdges, so = p0Meta.seenOther;
      const filtered: BrepLineageEntry[] = [];
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (isIdentityRetainedEntry(e)) {
          const seen = e.entityKind === 'face' ? sf : e.entityKind === 'edge' ? se : so;
          if (seen.has(e.sourceEntityIds[0])) continue;
        }
        filtered.push(e);
      }
      effectiveEntries = filtered;
    }
  }
  const nextTable: BrepLineageTable | undefined = effectiveEntries.length ? { version: 1, entries: effectiveEntries } : undefined;
  if (nextTable) {
    const opIds = new Set<string>();
    let allDistinct = true;
    // Fast check: deriveOperationLineage emits unique entries for a single opId; register meta if single-op.
    const firstOp = effectiveEntries[0].opId;
    opIds.add(firstOp);
    for (let i = 1; i < effectiveEntries.length; i++) {
      if (effectiveEntries[i].opId !== firstOp) { allDistinct = false; break; }
    }
    if (allDistinct) {
      lineageTableMeta.set(nextTable, { opIds, entryCount: effectiveEntries.length, prefixTables: [] });
    }
  }
  let merged = mergeLineageTables(...effectivePriors, nextTable);
  const mergedMeta = merged ? lineageTableMeta.get(merged) : undefined;
  if (merged && merged.entries.length > AUTO_COMPACT_LINEAGE_THRESHOLD && !mergedMeta?.seenFaces) {
    merged = compactLineageTable(merged);
  }
  return merged ? withLineage(brep, merged) : brep;
}

/** Renames entity ids in a lineage table when a B-rep is cloned/renamed (e.g. transformBrep). */
export function renameLineageTable(
  lineage: BrepLineageTable | undefined,
  rename: ((name: string) => string) | string,
): BrepLineageTable | undefined {
  if (!lineage?.entries.length) return lineage;
  const mapName = (n: string): string => (typeof rename === 'string' ? n + rename : rename(n));
  const entries: BrepLineageEntry[] = [];
  for (let i = 0; i < lineage.entries.length; i++) {
    const e = lineage.entries[i];
    entries.push({
      opId: e.opId,
      sourceEntityIds: e.sourceEntityIds.map(mapName),
      relation: e.relation,
      targetEntityIds: e.targetEntityIds.map(mapName),
      entityKind: e.entityKind,
      opKind: e.opKind,
    });
  }
  return { version: 1, entries };
}

interface BrepTopologyIndex {
  readonly brep: Brep;
  readonly loops: ReadonlyMap<string, Brep['loops'][number]>;
  readonly coedgeV0: ReadonlyMap<string, Point>;
  readonly coedgeById: ReadonlyMap<string, Brep['coedges'][number]>;
  readonly edgeIndex: ReadonlyMap<string, number>;
}

interface BrepFingerprint {
  readonly faces: readonly FaceFingerprint[];
  readonly edges: readonly EdgeFingerprint[];
  readonly faceByKey: ReadonlyMap<string, FaceFingerprint>;
  readonly edgeByKey: ReadonlyMap<string, EdgeFingerprint>;
  readonly topology: BrepTopologyIndex;
}

interface FaceFingerprint {
  readonly key: string;
  readonly id: string;
  readonly base: string;
  readonly loopCount: number;
  readonly edgeCount: number;
  readonly tolerance: number;
  readonly q: number;
  readonly faceLoops: readonly string[];
  readonly topology: BrepTopologyIndex;
  _centroid?: Point;
  vertexHash?: string;
  vertexPoints?: readonly Point[];
}

interface EdgeFingerprint {
  readonly key: string;
  readonly id: string;
  readonly base: string;
  readonly faces: readonly string[];
  readonly p0: Point;
  readonly p1: Point;
  readonly tolerance: number;
}

function quantizeCoord(v: number, q: number): number {
  const r = Math.round(v / q);
  return r === 0 ? 0 : r;
}

function samePoint(a: Point, b: Point, tol: number): boolean {
  const dx = a[0] - b[0];
  if (Math.abs(dx) > tol) return false;
  const dy = a[1] - b[1];
  if (Math.abs(dy) > tol) return false;
  const dz = a[2] - b[2];
  if (Math.abs(dz) > tol) return false;
  return Math.hypot(dx, dy, dz) <= tol;
}

function sameEndpoints(a0: Point, a1: Point, b0: Point, b1: Point, tol: number): boolean {
  return (samePoint(a0, b0, tol) && samePoint(a1, b1, tol)) || (samePoint(a0, b1, tol) && samePoint(a1, b0, tol));
}

const brepFingerprintCache = new WeakMap<Brep, BrepFingerprint>();
const curveSamples8Cache = new WeakMap<Curve, readonly Point[]>();

function sampledCurvePoints8(curve: Curve): readonly Point[] {
  const pts = curveSamples8Cache.get(curve);
  if (pts) return pts;
  const [t0, t1] = curveDomain(curve);
  const ev = curveEvaluator(curve);
  const arr: Point[] = new Array(9);
  for (let s = 0; s <= 8; s++) arr[s] = ev(t0 + (t1 - t0) * (s / 8));
  curveSamples8Cache.set(curve, arr);
  return arr;
}

function faceCentroid(fp: FaceFingerprint): Point {
  if (fp._centroid !== undefined) return fp._centroid;
  const { brep, loops, coedgeV0, coedgeById, edgeIndex } = fp.topology;
  const faceLoops = fp.faceLoops;
  let ptCount = 0;
  let vxSum = 0, vySum = 0, vzSum = 0;
  const loopPolys: { readonly kind: 'outer' | 'inner'; readonly poly: Point[] }[] = [];
  for (let li = 0; li < faceLoops.length; li++) {
    const loop = loops.get(faceLoops[li]);
    if (!loop) continue;
    const coIds = loop.coedges;
    const poly: Point[] = [];
    for (let ci = 0; ci < coIds.length; ci++) {
      const coId = coIds[ci];
      const v0 = coedgeV0.get(coId);
      if (v0 !== undefined) {
        vxSum += v0[0]; vySum += v0[1]; vzSum += v0[2];
        ptCount++;
      }
      const co = coedgeById.get(coId);
      const ei = co !== undefined ? edgeIndex.get(co.edge) : undefined;
      if (co !== undefined && ei !== undefined) {
        const edge = brep.edges[ei];
        if (edge.curve.degree === 1 && edge.curve.controlPoints.length === 2) {
          if (v0 !== undefined) poly.push(v0);
        } else {
          const samples = sampledCurvePoints8(edge.curve);
          if (isForward(co)) {
            for (let s = 0; s < 8; s++) poly.push(samples[s]);
          } else {
            for (let s = 0; s < 8; s++) poly.push(samples[8 - s]);
          }
        }
      } else if (v0 !== undefined) {
        poly.push(v0);
      }
    }
    if (poly.length >= 3) {
      loopPolys.push({ kind: loop.kind, poly });
    }
  }
  const n = ptCount || 1;
  let centroid: Point = [vxSum / n, vySum / n, vzSum / n];
  if (loopPolys.length > 0) {
    // Newell's normal on outer loop to detect planar faces cleanly without surface descriptor overhead.
    const outer = loopPolys[0].poly;
    let nx = 0, ny = 0, nz = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = 0; k < outer.length; k++) {
      const c = outer[k], nxt = outer[(k + 1) % outer.length];
      nx += (c[1] - nxt[1]) * (c[2] + nxt[2]);
      ny += (c[2] - nxt[2]) * (c[0] + nxt[0]);
      nz += (c[0] - nxt[0]) * (c[1] + nxt[1]);
      if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0];
      if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1];
      if (c[2] < minZ) minZ = c[2]; if (c[2] > maxZ) maxZ = c[2];
    }
    const nLen = Math.hypot(nx, ny, nz);
    const diag = Math.max(1, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
    let computed = false;
    if (nLen > 1e-12) {
      const nux = nx / nLen, nuy = ny / nLen, nuz = nz / nLen;
      const ref = outer[0];
      const flatTol = 1e-4 * diag;
      let isPlanar = true;
      for (let k = 1; k < outer.length; k++) {
        const p = outer[k];
        const off = (p[0] - ref[0]) * nux + (p[1] - ref[1]) * nuy + (p[2] - ref[2]) * nuz;
        if (Math.abs(off) > flatTol) { isPlanar = false; break; }
      }
      if (isPlanar) {
        // Exact Signed Green's Theorem over outer (+) and inner hole (-) loops (#5016).
        const sx = Math.abs(nuz) < 0.9 ? 0 : 1, sy = 0, sz = Math.abs(nuz) < 0.9 ? 1 : 0;
        let ux = sy * nuz - sz * nuy, uy = sz * nux - sx * nuz, uz = sx * nuy - sy * nux;
        const uLen = Math.hypot(ux, uy, uz) || 1;
        ux /= uLen; uy /= uLen; uz /= uLen;
        const vx = nuy * uz - nuz * uy, vy = nuz * ux - nux * uz, vz = nux * uy - nuy * ux;
        let totalSignedA = 0, cx2 = 0, cy2 = 0;
        for (let li = 0; li < loopPolys.length; li++) {
          const lp = loopPolys[li];
          const pts = lp.poly;
          let a2 = 0, mx = 0, my = 0;
          for (let k = 0; k < pts.length; k++) {
            const p0 = pts[k], p1 = pts[(k + 1) % pts.length];
            const d0x = p0[0] - ref[0], d0y = p0[1] - ref[1], d0z = p0[2] - ref[2];
            const d1x = p1[0] - ref[0], d1y = p1[1] - ref[1], d1z = p1[2] - ref[2];
            const x0 = d0x * ux + d0y * uy + d0z * uz;
            const y0 = d0x * vx + d0y * vy + d0z * vz;
            const x1 = d1x * ux + d1y * uy + d1z * uz;
            const y1 = d1x * vx + d1y * vy + d1z * vz;
            const cr = x0 * y1 - x1 * y0;
            a2 += cr;
            mx += (x0 + x1) * cr;
            my += (y0 + y1) * cr;
          }
          const sgn = lp.kind === 'inner' ? -Math.sign(a2 || 1) : Math.sign(a2 || 1);
          totalSignedA += 0.5 * a2 * sgn;
          cx2 += (mx / 6) * sgn;
          cy2 += (my / 6) * sgn;
        }
        if (Math.abs(totalSignedA) > 1e-9) {
          const uc = cx2 / totalSignedA, vc = cy2 / totalSignedA;
          centroid = [
            ref[0] + ux * uc + vx * vc,
            ref[1] + uy * uc + vy * vc,
            ref[2] + uz * uc + vz * vc,
          ];
          computed = true;
        }
      }
    }
    if (!computed) {
      // Curved faces: arc-length-weighted boundary centroid (robust against clustered small-feature vertices).
      let sx = 0, sy = 0, sz = 0, wSum = 0;
      for (let li = 0; li < loopPolys.length; li++) {
        const pts = loopPolys[li].poly;
        for (let k = 0; k < pts.length; k++) {
          const a = pts[k], b = pts[(k + 1) % pts.length];
          const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
          sx += 0.5 * (a[0] + b[0]) * segLen;
          sy += 0.5 * (a[1] + b[1]) * segLen;
          sz += 0.5 * (a[2] + b[2]) * segLen;
          wSum += segLen;
        }
      }
      if (wSum > 1e-9) centroid = [sx / wSum, sy / wSum, sz / wSum];
    }
  }
  fp._centroid = centroid;
  return centroid;
}

function fingerprintBrep(brep: Brep): BrepFingerprint {
  const cached = brepFingerprintCache.get(brep);
  if (cached) return cached;
  const cm = cachedBrepEntityMaps(brep);
  const loops = cm.loops;
  const coedgeById = cm.coedges;
  let maxTol = 1e-6;
  const vertices = new Map<string, Point>();
  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    vertices.set(v.id, v.point);
    if (v.tolerance > maxTol) maxTol = v.tolerance;
  }
  const edgeCountTotal = brep.edges.length;
  const edgeIndex = new Map<string, number>();
  const edgeV0: (Point | undefined)[] = new Array(edgeCountTotal);
  const edgeV1: (Point | undefined)[] = new Array(edgeCountTotal);
  for (let i = 0; i < edgeCountTotal; i++) {
    const e = brep.edges[i];
    edgeIndex.set(e.id, i);
    edgeV0[i] = vertices.get(e.vertices[0]);
    edgeV1[i] = vertices.get(e.vertices[1]);
    if (e.tolerance > maxTol) maxTol = e.tolerance;
  }
  const faceKeyById = new Map<string, string>();
  for (let i = 0; i < brep.faces.length; i++) {
    const f = brep.faces[i];
    faceKeyById.set(f.id, entityIdOf(f));
  }
  const edgeFace0: (string | undefined)[] = new Array(edgeCountTotal);
  const edgeFace1: (string | undefined)[] = new Array(edgeCountTotal);
  let edgeFaceExtra: Map<number, string[]> | null = null;
  const coedgeV0 = new Map<string, Point>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const c = brep.coedges[i];
    const ei = edgeIndex.get(c.edge);
    if (ei !== undefined) {
      const p0 = c.sense === 'reversed' ? edgeV1[ei] : edgeV0[ei];
      if (p0 !== undefined) coedgeV0.set(c.id, p0);
      else if (coedgeV0.has(c.id)) coedgeV0.delete(c.id);
      const loop = loops.get(c.loop);
      if (loop) {
        const fk = faceKeyById.get(loop.face);
        if (fk) {
          const f0 = edgeFace0[ei];
          if (f0 === undefined) {
            edgeFace0[ei] = fk;
          } else if (f0 !== fk) {
            const f1 = edgeFace1[ei];
            if (f1 === undefined) {
              edgeFace1[ei] = fk;
            } else if (f1 !== fk) {
              if (!edgeFaceExtra) edgeFaceExtra = new Map<number, string[]>();
              let extra = edgeFaceExtra.get(ei);
              if (!extra) { extra = []; edgeFaceExtra.set(ei, extra); }
              if (!extra.includes(fk)) extra.push(fk);
            }
          }
        }
      }
    } else if (coedgeV0.has(c.id)) {
      coedgeV0.delete(c.id);
    }
  }
  const topology: BrepTopologyIndex = { brep, loops, coedgeV0, coedgeById, edgeIndex };
  const q = Math.max(1e-5, maxTol * 20);
  const faces: FaceFingerprint[] = new Array(brep.faces.length);
  const faceByKey = new Map<string, FaceFingerprint>();
  for (let i = 0; i < brep.faces.length; i++) {
    const f: BrepFace = brep.faces[i];
    const key = faceKeyById.get(f.id)!;
    let edgeCount = 0;
    for (let li = 0; li < f.loops.length; li++) {
      const loop = loops.get(f.loops[li]);
      if (loop) edgeCount += loop.coedges.length;
    }
    const ffp: FaceFingerprint = {
      key,
      id: f.id,
      base: key.indexOf('#') < 0 ? key : stripPieceSuffix(key),
      loopCount: f.loops.length,
      edgeCount,
      tolerance: maxTol,
      q,
      faceLoops: f.loops,
      topology,
    };
    faces[i] = ffp;
    if (!faceByKey.has(key)) faceByKey.set(key, ffp);
  }
  const edges: EdgeFingerprint[] = new Array(edgeCountTotal);
  const edgeByKey = new Map<string, EdgeFingerprint>();
  for (let i = 0; i < edgeCountTotal; i++) {
    const e = brep.edges[i];
    const key = entityIdOf(e);
    const p0 = edgeV0[i] ?? (e.curve.controlPoints[0] as Point);
    const p1 = edgeV1[i] ?? (e.curve.controlPoints[e.curve.controlPoints.length - 1] as Point);
    const f0 = edgeFace0[i];
    let adjList: string[];
    if (f0 === undefined) {
      adjList = [];
    } else {
      const f1 = edgeFace1[i];
      if (f1 === undefined) {
        adjList = [f0];
      } else {
        const extra = edgeFaceExtra?.get(i);
        if (!extra) {
          adjList = f0 <= f1 ? [f0, f1] : [f1, f0];
        } else {
          adjList = [f0, f1];
          for (let k = 0; k < extra.length; k++) adjList.push(extra[k]);
          adjList.sort();
        }
      }
    }
    const efp: EdgeFingerprint = {
      key,
      id: e.id,
      base: key.indexOf('#') < 0 ? key : stripPieceSuffix(key),
      faces: adjList,
      p0,
      p1,
      tolerance: Math.max(maxTol, e.tolerance),
    };
    edges[i] = efp;
    if (!edgeByKey.has(key)) edgeByKey.set(key, efp);
  }
  const fp: BrepFingerprint = { faces, edges, faceByKey, edgeByKey, topology };
  brepFingerprintCache.set(brep, fp);
  return fp;
}

function faceVertexPoints(fp: FaceFingerprint): readonly Point[] {
  if (fp.vertexPoints !== undefined) return fp.vertexPoints;
  const { loops, coedgeV0 } = fp.topology;
  const faceLoops = fp.faceLoops;
  const pts: Point[] = [];
  for (let li = 0; li < faceLoops.length; li++) {
    const loop = loops.get(faceLoops[li]);
    if (!loop) continue;
    const coIds = loop.coedges;
    for (let ci = 0; ci < coIds.length; ci++) {
      const v0 = coedgeV0.get(coIds[ci]);
      if (v0 !== undefined) pts.push(v0);
    }
  }
  fp.vertexPoints = pts;
  return pts;
}

function faceVertexHash(fp: FaceFingerprint): string {
  if (fp.vertexHash !== undefined) return fp.vertexHash;
  const pts = faceVertexPoints(fp);
  const q = fp.q;
  const hashes = pts.map(v0 => `${quantizeCoord(v0[0], q)},${quantizeCoord(v0[1], q)},${quantizeCoord(v0[2], q)}`);
  hashes.sort();
  const hash = hashes.join(';');
  fp.vertexHash = hash;
  return hash;
}

function faceSameCurveReferences(a: FaceFingerprint, b: FaceFingerprint): boolean {
  const loopsA = a.faceLoops, loopsB = b.faceLoops;
  if (loopsA.length !== loopsB.length) return false;
  const topA = a.topology, topB = b.topology;
  const edgesA = topA.brep.edges, edgesB = topB.brep.edges;
  for (let li = 0; li < loopsA.length; li++) {
    const la = topA.loops.get(loopsA[li]);
    const lb = topB.loops.get(loopsB[li]);
    if (!la || !lb || la.kind !== lb.kind || la.coedges.length !== lb.coedges.length) return false;
    const caIds = la.coedges, cbIds = lb.coedges;
    for (let ci = 0; ci < caIds.length; ci++) {
      const ca = topA.coedgeById.get(caIds[ci]);
      const cb = topB.coedgeById.get(cbIds[ci]);
      if (!ca || !cb || ca.sense !== cb.sense) return false;
      const eia = topA.edgeIndex.get(ca.edge);
      const eib = topB.edgeIndex.get(cb.edge);
      if (eia === undefined || eib === undefined) return false;
      const curA = edgesA[eia].curve, curB = edgesB[eib].curve;
      if (
        curA !== curB &&
        !(
          curA.degree === curB.degree &&
          curA.controlPoints === curB.controlPoints &&
          curA.knots === curB.knots &&
          curA.weights === curB.weights
        )
      ) return false;
    }
  }
  return true;
}

function faceUnchanged(a: FaceFingerprint, b: FaceFingerprint): boolean {
  if (a.loopCount !== b.loopCount || a.edgeCount !== b.edgeCount) return false;
  if (faceSameCurveReferences(a, b)) return true;
  const tol = Math.max(1e-5, a.tolerance * 20, b.tolerance * 20);
  if (!samePoint(faceCentroid(a), faceCentroid(b), tol)) return false;
  const ptsA = faceVertexPoints(a), ptsB = faceVertexPoints(b);
  if (ptsA.length !== ptsB.length) return false;
  if (ptsA.length <= 32) {
    const used = new Uint8Array(ptsB.length);
    for (let i = 0; i < ptsA.length; i++) {
      let matched = false;
      for (let j = 0; j < ptsB.length; j++) {
        if (!used[j] && samePoint(ptsA[i], ptsB[j], tol)) { used[j] = 1; matched = true; break; }
      }
      if (!matched) return false;
    }
    return true;
  }
  return faceVertexHash(a) === faceVertexHash(b);
}

export interface DeriveOperationLineageOptions {
  readonly opId: string;
  readonly opKind: string;
  readonly inputs: readonly Brep[];
  readonly output: Brep;
  /** Optional exact mapping from output face `id` -> source input face entity ids (used by Boolean stitch). */
  readonly pieceFaceOrigins?: ReadonlyMap<string, readonly string[]>;
  /** Optional explicit source edges that generated new blend/chamfer faces (used by Fillet/Chamfer). */
  readonly generatedSourceEdges?: readonly string[];
  /** True for pattern operations that clone input entities with `@...` suffixes. */
  readonly pattern?: boolean;
}

/**
 * Derives serializable face and edge lineage entries for a single modeling operation from its input
 * B-rep(s) and output B-rep. Uses exact piece origin maps when supplied by the kernel operation,
 * falling back to persistent name & face-adjacency provenance for upright/composite operations.
 */
export function deriveOperationLineage(options: DeriveOperationLineageOptions): readonly BrepLineageEntry[] {
  return deriveOperationLineageInternal(options);
}

function deriveOperationLineageInternal(
  options: DeriveOperationLineageOptions,
  elideSeen?: { readonly seenFaces: ReadonlySet<string>; readonly seenEdges: ReadonlySet<string> },
): readonly BrepLineageEntry[] {
  const { opId, opKind, inputs, output, pieceFaceOrigins, generatedSourceEdges, pattern } = options;
  const entries: BrepLineageEntry[] = [];

  // Index all input faces and edges (reusing cached faceByKey/edgeByKey directly for single/dominant input #5148).
  const inputFps: BrepFingerprint[] = new Array(inputs.length);
  for (let bi = 0; bi < inputs.length; bi++) inputFps[bi] = fingerprintBrep(inputs[bi]);
  let inFaceByKey: ReadonlyMap<string, FaceFingerprint>;
  let inEdgeByKey: ReadonlyMap<string, EdgeFingerprint>;
  if (inputFps.length === 1) {
    inFaceByKey = inputFps[0].faceByKey;
    inEdgeByKey = inputFps[0].edgeByKey;
  } else if (inputFps.length === 2 && inputFps[1].faces.length <= 16 && inputFps[1].edges.length <= 48) {
    // Fast 2-operand Boolean lookup without copying 3,000+ entries from inputs[0]'s cached maps!
    const f0 = inputFps[0].faceByKey, f1 = inputFps[1].faceByKey;
    const e0 = inputFps[0].edgeByKey, e1 = inputFps[1].edgeByKey;
    let mergedF: Map<string, FaceFingerprint> | null = null;
    for (const [k, v] of f1) {
      if (!f0.has(k)) {
        if (!mergedF) mergedF = new Map(f0);
        mergedF.set(k, v);
      }
    }
    inFaceByKey = mergedF ?? f0;
    let mergedE: Map<string, EdgeFingerprint> | null = null;
    for (const [k, v] of e1) {
      if (!e0.has(k)) {
        if (!mergedE) mergedE = new Map(e0);
        mergedE.set(k, v);
      }
    }
    inEdgeByKey = mergedE ?? e0;
  } else {
    const mf = new Map<string, FaceFingerprint>();
    const me = new Map<string, EdgeFingerprint>();
    for (let bi = 0; bi < inputFps.length; bi++) {
      const fp = inputFps[bi];
      for (let i = 0; i < fp.faces.length; i++) {
        const f = fp.faces[i];
        if (!mf.has(f.key)) mf.set(f.key, f);
      }
      for (let i = 0; i < fp.edges.length; i++) {
        const e = fp.edges[i];
        if (!me.has(e.key)) me.set(e.key, e);
      }
    }
    inFaceByKey = mf;
    inEdgeByKey = me;
  }
  let _inFacesByBase: Map<string, FaceFingerprint[]> | null = null;
  const getInFacesByBase = (): Map<string, FaceFingerprint[]> => {
    if (!_inFacesByBase) {
      _inFacesByBase = new Map<string, FaceFingerprint[]>();
      for (const f of inFaceByKey.values()) appendToMapArray(_inFacesByBase, f.base, f);
    }
    return _inFacesByBase;
  };
  let _inEdgesByBase: Map<string, EdgeFingerprint[]> | null = null;
  const getInEdgesByBase = (): Map<string, EdgeFingerprint[]> => {
    if (!_inEdgesByBase) {
      _inEdgesByBase = new Map<string, EdgeFingerprint[]>();
      for (const e of inEdgeByKey.values()) appendToMapArray(_inEdgesByBase, e.base, e);
    }
    return _inEdgesByBase;
  };
  let _inEdgesByFacePair: Map<string, EdgeFingerprint[]> | null = null;
  const getInEdgesByFacePair = (): Map<string, EdgeFingerprint[]> => {
    if (!_inEdgesByFacePair) {
      _inEdgesByFacePair = new Map<string, EdgeFingerprint[]>();
      const seenKeys = new Set<string>();
      for (let bi = 0; bi < inputFps.length; bi++) {
        const edges = inputFps[bi].edges;
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          const isNew = !seenKeys.has(e.key);
          if (isNew) seenKeys.add(e.key);
          if (e.faces.length === 2) {
            const pairKey = `${e.faces[0]}\0${e.faces[1]}`;
            let plist = _inEdgesByFacePair.get(pairKey);
            if (!plist) { plist = []; _inEdgesByFacePair.set(pairKey, plist); }
            let dup = false;
            if (!isNew) {
              for (let j = 0; j < plist.length; j++) if (plist[j].key === e.key) { dup = true; break; }
            }
            if (!dup) plist.push(e);
          }
        }
      }
    }
    return _inEdgesByFacePair;
  };

  // Scale-invariant bounding boxes for disambiguating same-base multi-face / multi-edge ties (#1544), computed lazily.
  let inBoxCache: ReturnType<typeof brepBoundingBoxOfMany> | undefined;
  let outBoxCache: ReturnType<typeof brepBoundingBox> | undefined;
  const getInBox = () => (inBoxCache ??= brepBoundingBoxOfMany(inputs));
  const getOutBox = () => (outBoxCache ??= brepBoundingBox(output));
  const outFp = fingerprintBrep(output);

  // ---- Face lineage ----
  // Map output face key -> source input face keys (for direct evolution, not pattern copies).
  const outFaceSources = new Map<string, readonly string[]>();
  const faceTargetsBySrc = new Map<string, FaceFingerprint[]>();
  const patternFaceCopies: { readonly src: string; readonly dst: string }[] = [];
  const generatedFaces: string[] = [];

  for (let i = 0; i < outFp.faces.length; i++) {
    const outF = outFp.faces[i];
    const exactOrigins = pieceFaceOrigins?.get(outF.id);
    let srcs: string[] | null = null;

    if (exactOrigins && exactOrigins.length > 0) {
      const known = exactOrigins.filter(id => inFaceByKey.has(id));
      if (known.length > 0) srcs = Array.from(new Set(known));
    }

    if (!srcs && pattern) {
      const stripped = stripPatternSuffix(outF.key);
      if (stripped.patterned) {
        const seed = inFaceByKey.get(stripped.base) ?? getInFacesByBase().get(stripped.base)?.[0];
        if (seed) {
          patternFaceCopies.push({ src: seed.key, dst: outF.key });
          outFaceSources.set(outF.key, [seed.key]);
          continue;
        }
      }
    }

    if (!srcs) {
      if (inFaceByKey.has(outF.key)) {
        srcs = [outF.key];
      } else if (inFaceByKey.has(outF.base)) {
        srcs = [outF.base];
      } else {
        const sameBase = getInFacesByBase().get(outF.base);
        if (sameBase && sameBase.length === 1) {
          srcs = [sameBase[0].key];
        } else if (sameBase && sameBase.length > 1) {
          // Pick closest scale-invariant carrier among same-base input faces (relative bbox + normal cosine).
          const inBox = getInBox();
          const outBox = getOutBox();
          const outRel = normalizePointInBox(faceCentroid(outF), outBox);
          const outNorm = newellNormalOfFace(outF);
          let best = sameBase[0];
          let bestCost = Infinity;
          for (let j = 0; j < sameBase.length; j++) {
            const c = sameBase[j];
            const cRel = normalizePointInBox(faceCentroid(c), inBox);
            const relDist = Math.hypot(cRel[0] - outRel[0], cRel[1] - outRel[1], cRel[2] - outRel[2]);
            const cNorm = newellNormalOfFace(c);
            const normPen = outNorm && cNorm ? 0.5 * (1 - clamp(dot(outNorm, cNorm), -1, 1)) : 0;
            const cost = relDist + normPen;
            if (cost < bestCost) { bestCost = cost; best = c; }
          }
          srcs = [best.key];
        }
      }
    }

    if (srcs && srcs.length > 0) {
      outFaceSources.set(outF.key, srcs);
      for (let s = 0; s < srcs.length; s++) {
        const srcKey = srcs[s];
        appendToMapArray(faceTargetsBySrc, srcKey, outF);
      }
    } else {
      generatedFaces.push(outF.key);
    }
  }

  // Detect many-to-one face merges (e.g. coplanar merge / healing where multiple source faces combine into one target face).
  const mergedSrcKeys = new Set<string>();
  for (const [dstKey, srcs] of outFaceSources) {
    if (srcs.length < 2) continue;
    let allExclusiveToDst = true;
    for (let s = 0; s < srcs.length; s++) {
      const targets = faceTargetsBySrc.get(srcs[s]);
      if (!targets || targets.length !== 1 || targets[0].key !== dstKey) {
        allExclusiveToDst = false;
        break;
      }
    }
    if (allExclusiveToDst) {
      for (let s = 0; s < srcs.length; s++) mergedSrcKeys.add(srcs[s]);
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: srcs.slice(), relation: 'merged', targetEntityIds: [dstKey] });
    }
  }

  for (const [srcKey, inF] of inFaceByKey) {
    if (mergedSrcKeys.has(srcKey)) continue;
    const targets = faceTargetsBySrc.get(srcKey);
    if (!targets || targets.length === 0) {
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [srcKey], relation: 'deleted', targetEntityIds: [] });
    } else if (targets.length === 1) {
      const dst = targets[0];
      const relation: BrepLineageRelation = dst.key === srcKey && faceUnchanged(inF, dst) ? 'retained' : 'modified';
      if (relation === 'retained' && dst.key === srcKey && elideSeen?.seenFaces.has(srcKey)) continue;
      const single = dst.key === srcKey ? [srcKey] : undefined;
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: single ?? [srcKey], relation, targetEntityIds: single ?? [dst.key] });
    } else {
      const ids = targets.map(t => t.key);
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [srcKey], relation: 'split', targetEntityIds: ids });
    }
  }

  if (patternFaceCopies.length > 0) {
    const copiesBySrc = new Map<string, string[]>();
    for (let i = 0; i < patternFaceCopies.length; i++) {
      const { src, dst } = patternFaceCopies[i];
      appendToMapArray(copiesBySrc, src, dst);
    }
    for (const [src, dsts] of copiesBySrc) {
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [src], relation: 'generated', targetEntityIds: dsts });
    }
  }

  if (generatedFaces.length > 0) {
    const sources = generatedSourceEdges?.length ? [...generatedSourceEdges] : [];
    entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: sources, relation: 'generated', targetEntityIds: generatedFaces });
  }

  // ---- Edge lineage (zero-array single-target fast path #5148) ----
  const edgeFirstTarget = new Map<string, EdgeFingerprint>();
  let edgeExtraTargets: Map<string, EdgeFingerprint[]> | null = null;
  const patternEdgeCopies: { readonly src: string; readonly dst: string }[] = [];
  const generatedEdges: string[] = [];

  for (let i = 0; i < outFp.edges.length; i++) {
    const outE = outFp.edges[i];

    if (pattern) {
      const stripped = stripPatternSuffix(outE.key);
      if (stripped.patterned) {
        const seed = inEdgeByKey.get(stripped.base) ?? getInEdgesByBase().get(stripped.base)?.[0];
        if (seed) {
          patternEdgeCopies.push({ src: seed.key, dst: outE.key });
          continue;
        }
      }
    }

    let matchedSrc: EdgeFingerprint | undefined;

    // 1. Exact edge key match when adjacent face ancestry is compatible.
    const exact = inEdgeByKey.get(outE.key);
    if (exact) {
      matchedSrc = exact;
    }

    // 2. Match via adjacent faces' lineage ancestry.
    if (!matchedSrc && outE.faces.length === 2) {
      const s0 = outFaceSources.get(outE.faces[0]);
      const s1 = outFaceSources.get(outE.faces[1]);
      if (s0 && s1) {
        const inEdgesByFacePair = getInEdgesByFacePair();
        let candidates: readonly EdgeFingerprint[] | undefined;
        if (s0.length === 1 && s1.length === 1) {
          const fA = s0[0], fB = s1[0];
          candidates = inEdgesByFacePair.get(fA <= fB ? `${fA}\0${fB}` : `${fB}\0${fA}`);
        } else {
          const collected: EdgeFingerprint[] = [];
          for (let a = 0; a < s0.length; a++) {
            for (let b = 0; b < s1.length; b++) {
              const fA = s0[a], fB = s1[b];
              const pairKey = fA <= fB ? `${fA}\0${fB}` : `${fB}\0${fA}`;
              const found = inEdgesByFacePair.get(pairKey);
              if (found) {
                for (let k = 0; k < found.length; k++) {
                  if (!collected.includes(found[k])) collected.push(found[k]);
                }
              }
            }
          }
          candidates = collected;
        }
        if (candidates && candidates.length === 1) {
          matchedSrc = candidates[0];
        } else if (candidates && candidates.length > 1) {
          // Disambiguate multiple edges between the same two faces by scale-invariant relative midpoint proximity (#1544).
          const inBox = getInBox();
          const outBox = getOutBox();
          const outMid: Point = midpoint3(outE.p0, outE.p1);
          const outRel = normalizePointInBox(outMid, outBox);
          let best = candidates[0], bestDist = Infinity;
          for (let c = 0; c < candidates.length; c++) {
            const cand = candidates[c];
            const candMid: Point = midpoint3(cand.p0, cand.p1);
            const candRel = normalizePointInBox(candMid, inBox);
            const d = Math.hypot(candRel[0] - outRel[0], candRel[1] - outRel[1], candRel[2] - outRel[2]);
            if (d < bestDist) { bestDist = d; best = cand; }
          }
          matchedSrc = best;
        }
      }
    }

    // 3. Fallback to base-name match (e.g. edge split into #1, #2).
    if (!matchedSrc) {
      const byBase = getInEdgesByBase().get(outE.base);
      if (byBase && byBase.length === 1) matchedSrc = byBase[0];
    }

    if (matchedSrc) {
      const prev = edgeFirstTarget.get(matchedSrc.key);
      if (!prev) {
        edgeFirstTarget.set(matchedSrc.key, outE);
      } else {
        if (!edgeExtraTargets) edgeExtraTargets = new Map<string, EdgeFingerprint[]>();
        let list = edgeExtraTargets.get(matchedSrc.key);
        if (!list) { list = [prev]; edgeExtraTargets.set(matchedSrc.key, list); }
        list.push(outE);
      }
    } else {
      generatedEdges.push(outE.key);
    }
  }

  for (const [srcKey, inE] of inEdgeByKey) {
    const firstDst = edgeFirstTarget.get(srcKey);
    if (!firstDst) {
      entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [srcKey], relation: 'deleted', targetEntityIds: [] });
    } else {
      const multi = edgeExtraTargets?.get(srcKey);
      if (!multi) {
        const tol = Math.max(1e-5, inE.tolerance * 20, firstDst.tolerance * 20);
        const relation: BrepLineageRelation = firstDst.key === srcKey && sameEndpoints(inE.p0, inE.p1, firstDst.p0, firstDst.p1, tol) ? 'retained' : 'modified';
        if (relation === 'retained' && firstDst.key === srcKey && elideSeen?.seenEdges.has(srcKey)) continue;
        const single = firstDst.key === srcKey ? [srcKey] : undefined;
        entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: single ?? [srcKey], relation, targetEntityIds: single ?? [firstDst.key] });
      } else {
        const ids = multi.map(t => t.key);
        entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [srcKey], relation: 'split', targetEntityIds: ids });
      }
    }
  }

  if (patternEdgeCopies.length > 0) {
    const copiesBySrc = new Map<string, string[]>();
    for (let i = 0; i < patternEdgeCopies.length; i++) {
      const { src, dst } = patternEdgeCopies[i];
      appendToMapArray(copiesBySrc, src, dst);
    }
    for (const [src, dsts] of copiesBySrc) {
      entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [src], relation: 'generated', targetEntityIds: dsts });
    }
  }

  if (generatedEdges.length > 0) {
    entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [], relation: 'generated', targetEntityIds: generatedEdges });
  }

  return entries;
}

/**
 * Converts an analytic-boolean face-source receipt into an exact `pieceFaceOrigins` map keyed by
 * output face id -> input face entity id(s) (`face.name ?? face.id`).
 */
export function pieceFaceOriginsFromTrace(
  a: Brep,
  b: Brep,
  faceSources: ReadonlyMap<string, { readonly complete: boolean; readonly sources: readonly { readonly operand: 0 | 1; readonly faceId: string }[] }>,
): ReadonlyMap<string, readonly string[]> {
  const aNames = new Map<string, string>();
  for (let i = 0; i < a.faces.length; i++) aNames.set(a.faces[i].id, entityIdOf(a.faces[i]));
  const bNames = new Map<string, string>();
  for (let i = 0; i < b.faces.length; i++) bNames.set(b.faces[i].id, entityIdOf(b.faces[i]));
  const out = new Map<string, readonly string[]>();
  for (const [outFaceId, set] of faceSources) {
    if (!set.complete) continue;
    const origins: string[] = [];
    for (let i = 0; i < set.sources.length; i++) {
      const s = set.sources[i];
      const name = s.operand === 0 ? aNames.get(s.faceId) : bNames.get(s.faceId);
      if (name && !origins.includes(name)) origins.push(name);
    }
    if (origins.length > 0) out.set(outFaceId, origins);
  }
  return out;
}

/**
 * Thin hook for analytic/polyhedral Booleans: attaches serialized lineage for `opId` onto `result`,
 * preserving any upstream lineage tables from `a` and `b`.
 */
type RawBooleanFaceSources = ReadonlyMap<
  string,
  { readonly complete: boolean; readonly sources: readonly { readonly operand: 0 | 1; readonly faceId: string }[] }
>;

function collectFaceCoedgeStartPoints(
  brep: Brep,
  face: BrepFace,
  faceIdx?: number,
): { readonly pts: readonly Point[]; readonly maxTol: number } {
  const preRaw = faceIdx !== undefined && faceIdx >= 0 ? getPreindexedBrepTopology(brep) : undefined;
  const pre = preRaw?.allBackpointersAndLoopsValid && brep.faces[faceIdx!] === face ? preRaw : undefined;
  if (pre && faceIdx !== undefined) {
    const ls = pre.fLoopStart[faceIdx], ll = pre.fLoopLen[faceIdx];
    const pts: Point[] = [];
    let maxTol = 1e-6;
    const bCoedges = brep.coedges, bEdges = brep.edges, bVerts = brep.vertices;
    for (let k = 0; k < ll; k++) {
      const lIdx = ls + k, cs = pre.lCoedgeStart[lIdx], cl = pre.lCoedgeLen[lIdx];
      for (let ci = 0; ci < cl; ci++) {
        const ce = bCoedges[cs + ci], ei = pre.cEdgeIdx[cs + ci], e = bEdges[ei];
        if (e.tolerance > maxTol) maxTol = e.tolerance;
        const vi = ce.sense === 'reversed' ? pre.eV1Idx[ei] : pre.eV0Idx[ei];
        const v = bVerts[vi];
        if (v.tolerance > maxTol) maxTol = v.tolerance;
        pts.push(v.point);
      }
    }
    return { pts, maxTol };
  }
  const cm = cachedBrepEntityMaps(brep);
  const pts: Point[] = [];
  let maxTol = 1e-6;
  for (let li = 0; li < face.loops.length; li++) {
    const lp = cm.loops.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = cm.coedges.get(lp.coedges[ci]);
      const e = ce ? cm.edges.get(ce.edge) : undefined;
      if (!ce || !e) continue;
      if (e.tolerance > maxTol) maxTol = e.tolerance;
      const vid = ce.sense === 'reversed' ? e.vertices[1] : e.vertices[0];
      const v = cm.vertices.get(vid);
      if (v) {
        if (v.tolerance > maxTol) maxTol = v.tolerance;
        pts.push(v.point);
      }
    }
  }
  return { pts, maxTol };
}

/**
 * Sound classification of same-key 1-target face evolution without full-solid fingerprinting:
 * returns `'retained'` if curve refs are shared, `'modified'` if loop/coedge counts or <=32 vertex
 * multiset clearly differ, or `null` when subtle same-vertex curved geometry requires `faceCentroid`.
 */
function classifySingleFaceEvolutionFast(
  a: Brep,
  fa: BrepFace,
  faIdx: number | undefined,
  b: Brep,
  fb: BrepFace,
  fbIdx: number | undefined,
): 'retained' | 'modified' | null {
  if (fa.loops.length !== fb.loops.length) return 'modified';
  if (faceLoopsShareExactCurveRefs(a, fa, faIdx, b, fb, fbIdx)) return 'retained';
  const pa = collectFaceCoedgeStartPoints(a, fa, faIdx);
  const pb = collectFaceCoedgeStartPoints(b, fb, fbIdx);
  if (pa.pts.length !== pb.pts.length) return 'modified';
  if (pa.pts.length <= 32) {
    const tol = Math.max(1e-5, pa.maxTol * 20, pb.maxTol * 20);
    const used = new Uint8Array(pb.pts.length);
    for (let i = 0; i < pa.pts.length; i++) {
      let matched = false;
      for (let j = 0; j < pb.pts.length; j++) {
        if (!used[j] && samePoint(pa.pts[i], pb.pts[j], tol)) {
          used[j] = 1;
          matched = true;
          break;
        }
      }
      if (!matched) return 'modified';
    }
  }
  return null;
}
function faceLoopsShareExactCurveRefs(
  a: Brep,
  fa: BrepFace,
  faIdx: number | undefined,
  b: Brep,
  fb: BrepFace,
  fbIdx: number | undefined,
): boolean {
  const nLoops = fa.loops.length;
  if (nLoops !== fb.loops.length) return false;
  const preARaw = faIdx !== undefined && faIdx >= 0 ? getPreindexedBrepTopology(a) : undefined;
  const preBRaw = fbIdx !== undefined && fbIdx >= 0 ? getPreindexedBrepTopology(b) : undefined;
  const preA = preARaw?.allBackpointersAndLoopsValid && a.faces[faIdx!] === fa ? preARaw : undefined;
  const preB = preBRaw?.allBackpointersAndLoopsValid && b.faces[fbIdx!] === fb ? preBRaw : undefined;
  const cmA = preA ? null : cachedBrepEntityMaps(a);
  const cmB = preB ? null : cachedBrepEntityMaps(b);
  const lsA = preA ? preA.fLoopStart[faIdx!] : 0;
  const lsB = preB ? preB.fLoopStart[fbIdx!] : 0;
  if (preA && preA.fLoopLen[faIdx!] !== nLoops) return false;
  if (preB && preB.fLoopLen[fbIdx!] !== nLoops) return false;
  for (let li = 0; li < nLoops; li++) {
    const la = preA ? a.loops[lsA + li] : cmA!.loops.get(fa.loops[li]);
    const lb = preB ? b.loops[lsB + li] : cmB!.loops.get(fb.loops[li]);
    if (!la || !lb || la.kind !== lb.kind) return false;
    const clA = preA ? preA.lCoedgeLen[lsA + li] : la.coedges.length;
    const clB = preB ? preB.lCoedgeLen[lsB + li] : lb.coedges.length;
    if (clA !== clB) return false;
    const csA = preA ? preA.lCoedgeStart[lsA + li] : 0;
    const csB = preB ? preB.lCoedgeStart[lsB + li] : 0;
    for (let ci = 0; ci < clA; ci++) {
      const ca = preA ? a.coedges[csA + ci] : cmA!.coedges.get(la.coedges[ci]);
      const cb = preB ? b.coedges[csB + ci] : cmB!.coedges.get(lb.coedges[ci]);
      if (!ca || !cb || ca.sense !== cb.sense) return false;
      const ea = preA ? a.edges[preA.cEdgeIdx[csA + ci]] : cmA!.edges.get(ca.edge);
      const eb = preB ? b.edges[preB.cEdgeIdx[csB + ci]] : cmB!.edges.get(cb.edge);
      if (!ea || !eb) return false;
      if (
        ea.curve.degree !== eb.curve.degree ||
        ea.curve.controlPoints !== eb.curve.controlPoints ||
        ea.curve.knots !== eb.curve.knots ||
        ea.curve.weights !== eb.curve.weights
      ) {
        return false;
      }
    }
  }
  return true;
}

function fastBrepVertexBounds(brep: Brep): { readonly min: Point; readonly max: Point } {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < brep.vertices.length; i++) {
    const p = brep.vertices[i].point;
    if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
    if (p[2] < z0) z0 = p[2]; if (p[2] > z1) z1 = p[2];
  }
  return x0 <= x1 ? { min: [x0, y0, z0], max: [x1, y1, z1] } : { min: [0, 0, 0], max: [0, 0, 0] };
}

function fastUnionBounds(
  a: { readonly min: Point; readonly max: Point },
  b: { readonly min: Point; readonly max: Point },
): { readonly min: Point; readonly max: Point } {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

function isBrepFullyTrackedBySeenSets(
  brep: Brep,
  seenFaces: ReadonlySet<string>,
  seenEdges: ReadonlySet<string>,
): boolean {
  for (let i = 0; i < brep.faces.length; i++) {
    const n = brep.faces[i].name;
    if (!n || !seenFaces.has(n)) return false;
  }
  for (let i = 0; i < brep.edges.length; i++) {
    const n = brep.edges[i].name;
    if (!n || !seenEdges.has(n)) return false;
  }
  return true;
}

/**
 * Sound O(|dirty|) incremental Boolean lineage derivation when `result` carries a
 * `BooleanCertifiedFrozenScope` with pre-extracted `activeFaces/Edges` and `elideSeen`
 * is active (#5148). Zero loops over frozen faces/edges; bails out (`return null` -> full
 * `deriveOperationLineageInternal`) on any split/ambiguous/non-isolated boundary interaction.
 */
function tryDeriveCertifiedIncrementalBooleanLineage(
  result: Brep,
  a: Brep,
  b: Brep,
  opId: string,
  opKind: string,
  pieceFaceOrigins: ReadonlyMap<string, readonly string[]> | undefined,
  getRawFaceSources: (() => RawBooleanFaceSources | undefined) | undefined,
  scope: BooleanCertifiedFrozenScope,
  elideSeen: { readonly seenFaces: ReadonlySet<string>; readonly seenEdges: ReadonlySet<string> },
  aFullyTracked: boolean,
  bFullyTracked: boolean,
): readonly BrepLineageEntry[] | null {
  if (scope.hasFrozenA && (!aFullyTracked || !scope.activeFacesA || !scope.activeEdgesA)) return null;
  if (scope.hasFrozenB && (!bFullyTracked || !scope.activeFacesB || !scope.activeEdgesB)) return null;
  if (!scope.hasFrozenA && !scope.hasFrozenB) return null;

  const dirtyOutFaces: BrepFace[] = new Array(scope.dirtyFaceIndices.length);
  const dirtyOutFaceIdxByFace = new Map<BrepFace, number>();
  for (let i = 0; i < scope.dirtyFaceIndices.length; i++) {
    const fi = scope.dirtyFaceIndices[i], f = result.faces[fi];
    dirtyOutFaces[i] = f;
    dirtyOutFaceIdxByFace.set(f, fi);
  }
  const dirtyOutEdges: Brep['edges'][number][] = new Array(scope.dirtyEdgeIndices.length);
  const dirtyOutEdgeIdxByEdge = new Map<Brep['edges'][number], number>();
  for (let i = 0; i < scope.dirtyEdgeIndices.length; i++) {
    const ei = scope.dirtyEdgeIndices[i], e = result.edges[ei];
    dirtyOutEdges[i] = e;
    dirtyOutEdgeIdxByEdge.set(e, ei);
  }

  const rawActiveFacesA = scope.hasFrozenA ? scope.activeFacesA! : a.faces;
  const rawActiveFaceIdxA = scope.hasFrozenA ? scope.activeFaceIndicesA : undefined;
  const rawActiveFacesB = scope.hasFrozenB ? scope.activeFacesB! : b.faces;
  const rawActiveFaceIdxB = scope.hasFrozenB ? scope.activeFaceIndicesB : undefined;
  const activeInFaces = new Map<string, { readonly brep: Brep; readonly face: BrepFace; readonly faceIdx?: number }>();
  const activeInFaceBases = new Set<string>();
  const activeFaceKeyByIdA = new Map<string, string>();
  const activeFaceKeyByIdB = new Map<string, string>();
  for (let i = 0; i < rawActiveFacesA.length; i++) {
    const f = rawActiveFacesA[i], key = entityIdOf(f);
    activeFaceKeyByIdA.set(f.id, key);
    if (!activeInFaces.has(key)) {
      activeInFaces.set(key, { brep: a, face: f, faceIdx: rawActiveFaceIdxA ? rawActiveFaceIdxA[i] : i });
      activeInFaceBases.add(key.indexOf('#') < 0 ? key : stripPieceSuffix(key));
    }
  }
  for (let i = 0; i < rawActiveFacesB.length; i++) {
    const f = rawActiveFacesB[i], key = entityIdOf(f);
    activeFaceKeyByIdB.set(f.id, key);
    if (!activeInFaces.has(key)) {
      activeInFaces.set(key, { brep: b, face: f, faceIdx: rawActiveFaceIdxB ? rawActiveFaceIdxB[i] : i });
      activeInFaceBases.add(key.indexOf('#') < 0 ? key : stripPieceSuffix(key));
    }
  }

  const cmA = cachedBrepEntityMaps(a);
  const cmB = cachedBrepEntityMaps(b);
  const dirtyFaceOrigins = new Map<string, readonly string[]>();
  let lazyRawSources: RawBooleanFaceSources | undefined | null = null;
  for (let i = 0; i < dirtyOutFaces.length; i++) {
    const f = dirtyOutFaces[i];
    const key = entityIdOf(f);
    const base = key.indexOf('#') < 0 ? key : stripPieceSuffix(key);
    // If a dirty output face collides with an already-seen frozen face name/base NOT in activeInFaces, bail out.
    if (!activeInFaces.has(key) && !activeInFaceBases.has(base) && (elideSeen.seenFaces.has(key) || elideSeen.seenFaces.has(base))) {
      return null;
    }
    let origins: readonly string[] | undefined = pieceFaceOrigins?.get(f.id);
    if (!origins) {
      let srcEntries: readonly { readonly operand: 0 | 1; readonly faceId: string }[] | null | undefined;
      if (scope.dirtyFaceSources) {
        srcEntries = scope.dirtyFaceSources[i];
      } else if (getRawFaceSources) {
        if (lazyRawSources === null) lazyRawSources = getRawFaceSources();
        const set = lazyRawSources?.get(f.id);
        srcEntries = set?.complete ? set.sources : null;
      }
      if (srcEntries) {
        const list: string[] = [];
        for (let si = 0; si < srcEntries.length; si++) {
          const s = srcEntries[si];
          // If a dirty piece merged with a frozen face outside activeInFaces, `nm` won't be in `activeFaceKeyByIdA/B` -> bail out!
          const nm = s.operand === 0 ? activeFaceKeyByIdA.get(s.faceId) : activeFaceKeyByIdB.get(s.faceId);
          if (!nm) return null;
          if (!list.includes(nm)) list.push(nm);
        }
        if (list.length > 0) origins = list;
      }
    }
    if (origins) {
      for (let oi = 0; oi < origins.length; oi++) {
        if (!activeInFaces.has(origins[oi])) return null;
      }
      dirtyFaceOrigins.set(f.id, origins);
    }
  }

  const outFaceSources = new Map<string, readonly string[]>();
  const faceTargetsBySrc = new Map<string, BrepFace[]>();
  const generatedFaces: string[] = [];
  for (let i = 0; i < dirtyOutFaces.length; i++) {
    const outF = dirtyOutFaces[i];
    const outKey = entityIdOf(outF);
    const outBase = outKey.indexOf('#') < 0 ? outKey : stripPieceSuffix(outKey);
    let srcs: string[] | null = null;
    const exact = dirtyFaceOrigins.get(outF.id);
    if (exact && exact.length > 0) {
      const known = exact.filter(id => activeInFaces.has(id));
      if (known.length > 0) srcs = Array.from(new Set(known));
    }
    if (!srcs) {
      if (activeInFaces.has(outKey)) srcs = [outKey];
      else if (activeInFaces.has(outBase)) srcs = [outBase];
      else {
        let uniqueMatch: string | null = null;
        for (const k of activeInFaces.keys()) {
          const kb = k.indexOf('#') < 0 ? k : stripPieceSuffix(k);
          if (kb === outBase) {
            if (uniqueMatch !== null) return null;
            uniqueMatch = k;
          }
        }
        if (uniqueMatch !== null) srcs = [uniqueMatch];
      }
    }
    if (srcs && srcs.length > 0) {
      outFaceSources.set(outKey, srcs);
      for (let s = 0; s < srcs.length; s++) appendToMapArray(faceTargetsBySrc, srcs[s], outF);
    } else {
      generatedFaces.push(outKey);
    }
  }

  const entries: BrepLineageEntry[] = [];
  const mergedSrcKeys = new Set<string>();
  for (const [dstKey, srcs] of outFaceSources) {
    if (srcs.length < 2) continue;
    let allExclusive = true;
    for (let s = 0; s < srcs.length; s++) {
      const targets = faceTargetsBySrc.get(srcs[s]);
      if (!targets || targets.length !== 1 || entityIdOf(targets[0]) !== dstKey) {
        allExclusive = false;
        break;
      }
    }
    if (allExclusive) {
      for (let s = 0; s < srcs.length; s++) mergedSrcKeys.add(srcs[s]);
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: srcs.slice(), relation: 'merged', targetEntityIds: [dstKey] });
    }
  }

  for (const [srcKey, inRec] of activeInFaces) {
    if (mergedSrcKeys.has(srcKey)) continue;
    const targets = faceTargetsBySrc.get(srcKey);
    if (!targets || targets.length === 0) {
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [srcKey], relation: 'deleted', targetEntityIds: [] });
    } else if (targets.length === 1) {
      const dst = targets[0], dstKey = entityIdOf(dst);
      let relation: BrepLineageRelation;
      if (dstKey !== srcKey) {
        relation = 'modified';
      } else {
        const fastRel = classifySingleFaceEvolutionFast(
          inRec.brep,
          inRec.face,
          inRec.faceIdx,
          result,
          dst,
          dirtyOutFaceIdxByFace.get(dst),
        );
        if (!fastRel) return null;
        relation = fastRel;
      }
      if (relation === 'retained' && dstKey === srcKey && elideSeen.seenFaces.has(srcKey)) continue;
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [srcKey], relation, targetEntityIds: [dstKey] });
    } else {
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [srcKey], relation: 'split', targetEntityIds: targets.map(entityIdOf) });
    }
  }
  if (generatedFaces.length > 0) {
    entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [], relation: 'generated', targetEntityIds: generatedFaces });
  }

  // ---- O(|dirty|) Edge lineage ----
  interface ActiveEdgeRec {
    readonly key: string;
    readonly base: string;
    readonly brep: Brep;
    readonly edge: Brep['edges'][number];
    readonly p0: Point;
    readonly p1: Point;
    readonly adjFaces: readonly string[];
  }
  const activeInEdges = new Map<string, ActiveEdgeRec>();
  const activeInEdgesByBase = new Map<string, ActiveEdgeRec[]>();
  const activeInEdgesByFacePair = new Map<string, ActiveEdgeRec[]>();

  const registerActiveOperandEdges = (
    owner: Brep,
    cm: ReturnType<typeof cachedBrepEntityMaps>,
    rawActive: readonly Brep['edges'][number][],
    rawActiveIndices: readonly number[] | undefined,
  ): void => {
    if (rawActive.length === 0) return;
    const preInRaw = getPreindexedBrepTopology(owner);
    const preIn = preInRaw?.allBackpointersAndLoopsValid ? preInRaw : undefined;
    let adjByEdgeId: Map<string, string[]> | null = null;
    for (let i = 0; i < rawActive.length; i++) {
      const e = rawActive[i];
      const ei = rawActiveIndices ? rawActiveIndices[i] : i;
      const key = entityIdOf(e);
      const base = key.indexOf('#') < 0 ? key : stripPieceSuffix(key);
      let adj: string[] | undefined;
      if (e.name) {
        const bar = base.indexOf('|');
        if (bar > 0 && base.indexOf('|', bar + 1) < 0) {
          const f0 = base.slice(0, bar), f1 = base.slice(bar + 1);
          adj = f0 <= f1 ? [f0, f1] : [f1, f0];
        }
      }
      if (!adj) {
        if (!adjByEdgeId) {
          adjByEdgeId = new Map<string, string[]>();
          const activeIds = new Set(rawActive.map(x => x.id));
          if (preIn) {
            for (let ci = 0; ci < owner.coedges.length; ci++) {
              const c = owner.coedges[ci];
              if (!activeIds.has(c.edge)) continue;
              const fc = owner.faces[preIn.cFaceIdx[ci]];
              const fk = entityIdOf(fc);
              let list = adjByEdgeId.get(c.edge);
              if (!list) { list = [fk]; adjByEdgeId.set(c.edge, list); }
              else if (!list.includes(fk)) list.push(fk);
            }
          } else {
            for (let ci = 0; ci < owner.coedges.length; ci++) {
              const c = owner.coedges[ci];
              if (!activeIds.has(c.edge)) continue;
              const lp = cm.loops.get(c.loop);
              const fc = lp ? cm.faces.get(lp.face) : undefined;
              if (!fc) continue;
              const fk = entityIdOf(fc);
              let list = adjByEdgeId.get(c.edge);
              if (!list) { list = [fk]; adjByEdgeId.set(c.edge, list); }
              else if (!list.includes(fk)) list.push(fk);
            }
          }
          for (const list of adjByEdgeId.values()) list.sort();
        }
        adj = adjByEdgeId.get(e.id) ?? [];
      }
      let p0: Point, p1: Point;
      if (preIn && owner.edges[ei] === e) {
        p0 = owner.vertices[preIn.eV0Idx[ei]].point;
        p1 = owner.vertices[preIn.eV1Idx[ei]].point;
      } else {
        p0 = cm.vertices.get(e.vertices[0])?.point ?? (e.curve.controlPoints[0] as Point);
        p1 = cm.vertices.get(e.vertices[1])?.point ?? (e.curve.controlPoints[e.curve.controlPoints.length - 1] as Point);
      }
      const rec: ActiveEdgeRec = { key, base, brep: owner, edge: e, p0, p1, adjFaces: adj };
      const isNew = !activeInEdges.has(key);
      if (isNew) {
        activeInEdges.set(key, rec);
        appendToMapArray(activeInEdgesByBase, base, rec);
      }
      if (adj.length === 2) {
        const pairKey = `${adj[0]}\0${adj[1]}`;
        let plist = activeInEdgesByFacePair.get(pairKey);
        if (!plist) { plist = []; activeInEdgesByFacePair.set(pairKey, plist); }
        if (isNew || !plist.some(x => x.key === key)) plist.push(rec);
      }
    }
  };

  registerActiveOperandEdges(a, cmA, scope.hasFrozenA ? scope.activeEdgesA! : a.edges, scope.hasFrozenA ? scope.activeEdgeIndicesA : undefined);
  registerActiveOperandEdges(b, cmB, scope.hasFrozenB ? scope.activeEdgesB! : b.edges, scope.hasFrozenB ? scope.activeEdgeIndicesB : undefined);

  for (let i = 0; i < dirtyOutEdges.length; i++) {
    const key = entityIdOf(dirtyOutEdges[i]);
    const base = key.indexOf('#') < 0 ? key : stripPieceSuffix(key);
    if (!activeInEdges.has(key) && !activeInEdgesByBase.has(base) && (elideSeen.seenEdges.has(key) || elideSeen.seenEdges.has(base))) {
      return null;
    }
  }

  let inBoxCache: { readonly min: Point; readonly max: Point } | null = null;
  let outBoxCache: { readonly min: Point; readonly max: Point } | null = null;
  const getInBox = () => (inBoxCache ??= fastUnionBounds(fastBrepVertexBounds(a), fastBrepVertexBounds(b)));
  const getOutBox = () => (outBoxCache ??= fastBrepVertexBounds(result));
  const preOutRaw = getPreindexedBrepTopology(result);
  const preOut = preOutRaw?.allBackpointersAndLoopsValid ? preOutRaw : undefined;
  let cmOutLazy: ReturnType<typeof cachedBrepEntityMaps> | null = null;
  const outEdgeEndpoints = (e: Brep['edges'][number]): readonly [Point, Point] => {
    if (preOut) {
      const ei = dirtyOutEdgeIdxByEdge.get(e);
      if (ei !== undefined && result.edges[ei] === e) {
        return [result.vertices[preOut.eV0Idx[ei]].point, result.vertices[preOut.eV1Idx[ei]].point];
      }
    }
    cmOutLazy ??= cachedBrepEntityMaps(result);
    const p0 = cmOutLazy.vertices.get(e.vertices[0])?.point ?? (e.curve.controlPoints[0] as Point);
    const p1 = cmOutLazy.vertices.get(e.vertices[1])?.point ?? (e.curve.controlPoints[e.curve.controlPoints.length - 1] as Point);
    return [p0, p1];
  };

  const resolveOutFaceSources = (faceKey: string): readonly string[] | undefined => {
    const dirtySrc = outFaceSources.get(faceKey);
    if (dirtySrc) return dirtySrc;
    if (!activeInFaces.has(faceKey) && elideSeen.seenFaces.has(faceKey)) return [faceKey];
    return undefined;
  };

  const edgeTargetsBySrc = new Map<string, Brep['edges'][number][]>();
  const generatedEdges: string[] = [];
  for (let i = 0; i < dirtyOutEdges.length; i++) {
    const outE = dirtyOutEdges[i];
    const key = entityIdOf(outE);
    const base = key.indexOf('#') < 0 ? key : stripPieceSuffix(key);
    let matched: ActiveEdgeRec | undefined = activeInEdges.get(key);
    if (!matched && outE.name) {
      const bar = base.indexOf('|');
      if (bar <= 0 || base.indexOf('|', bar + 1) >= 0) return null;
      const f0 = base.slice(0, bar), f1 = base.slice(bar + 1);
      if (f0 !== f1) {
        const s0 = resolveOutFaceSources(f0), s1 = resolveOutFaceSources(f1);
        if (s0 && s1) {
          let candidates: readonly ActiveEdgeRec[] | undefined;
          if (s0.length === 1 && s1.length === 1) {
            const fa = s0[0], fb = s1[0];
            candidates = activeInEdgesByFacePair.get(fa <= fb ? `${fa}\0${fb}` : `${fb}\0${fa}`);
          } else {
            const collected: ActiveEdgeRec[] = [];
            for (let ia = 0; ia < s0.length; ia++) {
              for (let ib = 0; ib < s1.length; ib++) {
                const fa = s0[ia], fb = s1[ib];
                const found = activeInEdgesByFacePair.get(fa <= fb ? `${fa}\0${fb}` : `${fb}\0${fa}`);
                if (found) for (let k = 0; k < found.length; k++) if (!collected.includes(found[k])) collected.push(found[k]);
              }
            }
            candidates = collected;
          }
          if (candidates && candidates.length === 1) {
            matched = candidates[0];
          } else if (candidates && candidates.length > 1) {
            const inBox = getInBox(), outBox = getOutBox();
            const [op0, op1] = outEdgeEndpoints(outE);
            const outRel = normalizePointInBox(midpoint3(op0, op1), outBox);
            let best = candidates[0], bestDist = Infinity;
            for (let c = 0; c < candidates.length; c++) {
              const cand = candidates[c];
              const candRel = normalizePointInBox(midpoint3(cand.p0, cand.p1), inBox);
              const d = Math.hypot(candRel[0] - outRel[0], candRel[1] - outRel[1], candRel[2] - outRel[2]);
              if (d < bestDist) { bestDist = d; best = cand; }
            }
            matched = best;
          }
        }
      }
    } else if (!matched && !outE.name) {
      return null;
    }
    if (!matched) {
      const byBase = activeInEdgesByBase.get(base);
      if (byBase && byBase.length === 1) matched = byBase[0];
    }
    if (matched) {
      appendToMapArray(edgeTargetsBySrc, matched.key, outE);
    } else {
      generatedEdges.push(key);
    }
  }

  for (const [srcKey, inRec] of activeInEdges) {
    const targets = edgeTargetsBySrc.get(srcKey);
    if (!targets || targets.length === 0) {
      entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [srcKey], relation: 'deleted', targetEntityIds: [] });
    } else if (targets.length === 1) {
      const dst = targets[0], dstKey = entityIdOf(dst);
      const [b0, b1] = outEdgeEndpoints(dst);
      const tol = Math.max(1e-5, inRec.edge.tolerance * 20, dst.tolerance * 20);
      const relation: BrepLineageRelation = dstKey === srcKey && sameEndpoints(inRec.p0, inRec.p1, b0, b1, tol) ? 'retained' : 'modified';
      if (relation === 'retained' && dstKey === srcKey && elideSeen.seenEdges.has(srcKey)) continue;
      entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [srcKey], relation, targetEntityIds: [dstKey] });
    } else {
      entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [srcKey], relation: 'split', targetEntityIds: targets.map(entityIdOf) });
    }
  }
  if (generatedEdges.length > 0) {
    entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [], relation: 'generated', targetEntityIds: generatedEdges });
  }
  return entries;
}

export function attachBooleanLineage(
  result: Brep,
  a: Brep,
  b: Brep,
  opId: string,
  opKind: string,
  pieceFaceOrigins?: ReadonlyMap<string, readonly string[]>,
  rawFaceSources?: RawBooleanFaceSources | (() => RawBooleanFaceSources | undefined),
): Brep {
  const resolveRawFaceSources =
    typeof rawFaceSources === 'function' ? rawFaceSources : rawFaceSources ? () => rawFaceSources : undefined;
  const normalizedKind = opKind === 'intersection' ? 'intersect' : opKind;
  let aLin = a.lineage;
  let elideSeen: { readonly seenFaces: ReadonlySet<string>; readonly seenEdges: ReadonlySet<string> } | undefined;
  let aFullyTracked = false;
  if (aLin && aLin.entries.length >= AUTO_COMPACT_LINEAGE_THRESHOLD) {
    let aMeta = lineageTableMeta.get(aLin);
    if (!aMeta?.seenFaces || !aMeta.seenEdges || !aMeta.seenOther) {
      aLin = compactLineageTable(aLin);
      aMeta = lineageTableMeta.get(aLin);
    }
    if (aMeta?.seenFaces && aMeta.seenEdges) {
      elideSeen = { seenFaces: aMeta.seenFaces, seenEdges: aMeta.seenEdges };
      if (fullyTrackedLineageBreps.has(a)) {
        aFullyTracked = true;
      } else if (isBrepFullyTrackedBySeenSets(a, aMeta.seenFaces, aMeta.seenEdges)) {
        fullyTrackedLineageBreps.add(a);
        aFullyTracked = true;
      }
    }
  }
  const scope = elideSeen ? getBooleanCertifiedFrozenScope(result) : undefined;
  let bFullyTracked = false;
  if (scope?.hasFrozenB && elideSeen) {
    bFullyTracked = isBrepFullyTrackedBySeenSets(b, elideSeen.seenFaces, elideSeen.seenEdges);
  }
  const incremental = scope && elideSeen
    ? tryDeriveCertifiedIncrementalBooleanLineage(
        result,
        a,
        b,
        opId,
        normalizedKind,
        pieceFaceOrigins,
        resolveRawFaceSources,
        scope,
        elideSeen,
        aFullyTracked,
        bFullyTracked,
      )
    : null;
  let entries = incremental;
  if (!entries) {
    const resolvedSources = resolveRawFaceSources ? resolveRawFaceSources() : undefined;
    entries = deriveOperationLineageInternal(
      {
        opId,
        opKind: normalizedKind,
        inputs: [a, b],
        output: result,
        pieceFaceOrigins: pieceFaceOrigins ?? (resolvedSources ? pieceFaceOriginsFromTrace(a, b, resolvedSources) : undefined),
      },
      elideSeen,
    );
  }
  const out = appendLineage(result, entries, aLin, b.lineage);
  if (incremental !== null && out.lineage) {
    const outMeta = lineageTableMeta.get(out.lineage);
    if (outMeta?.seenFaces && outMeta.seenEdges) {
      let dirtyNamed = true;
      for (let i = 0; i < scope!.dirtyFaceIndices.length; i++) {
        const nm = out.faces[scope!.dirtyFaceIndices[i]].name;
        if (!nm || !outMeta.seenFaces.has(nm)) { dirtyNamed = false; break; }
      }
      if (dirtyNamed) {
        for (let i = 0; i < scope!.dirtyEdgeIndices.length; i++) {
          const nm = out.edges[scope!.dirtyEdgeIndices[i]].name;
          if (!nm || !outMeta.seenEdges.has(nm)) { dirtyNamed = false; break; }
        }
      }
      if (dirtyNamed) fullyTrackedLineageBreps.add(out);
    }
  }
  return out;
}

/**
 * Thin hook for unary/multi-input modeling operations (Split, Fillet, Chamfer, Shell, Pattern, Split-Face):
 * attaches serialized lineage for `opId` onto `output`, preserving upstream lineage tables from `inputs`.
 */
export function attachOperationLineage(
  output: Brep,
  inputs: readonly Brep[],
  opId: string,
  opKind: string,
  extra: { readonly generatedSourceEdges?: readonly string[]; readonly pattern?: boolean } = {},
): Brep {
  const priors: (BrepLineageTable | undefined)[] = [];
  for (let i = 0; i < inputs.length; i++) priors.push(inputs[i].lineage);
  const outLineage = output.lineage;
  if (outLineage?.entries.length) {
    const meta = lineageTableMeta.get(outLineage);
    if (!meta || meta.entryCount !== outLineage.entries.length || meta.opIds.has(opId)) {
      const list = outLineage.entries;
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].opId === opId && list[i].opKind === opKind) {
          const merged = mergeLineageTables(...priors, outLineage);
          return merged ? withLineage(output, merged) : output;
        }
      }
    }
  }
  const entries = deriveOperationLineage({
    opId,
    opKind,
    inputs,
    output,
    generatedSourceEdges: extra.generatedSourceEdges,
    pattern: extra.pattern,
  });
  // Drop internal helper-boolean entries emitted for the same opId (e.g. rolling-ball tool booleans,
  // shell slab intersections, split half-box intersections) so the authoritative op-level entries own opId.
  if (output.lineage?.entries.length) {
    const internalPrefix = `${opId}_`;
    const kept = output.lineage.entries.filter(e => e.opId !== opId && !e.opId.startsWith(internalPrefix));
    if (kept.length > 0) priors.push({ version: 1, entries: kept });
  }
  return appendLineage(output, entries, ...priors);
}

export interface LineageTraceResult {
  readonly status: 'untracked' | 'retained' | 'modified' | 'split' | 'merged' | 'deleted';
  readonly targets: readonly string[];
  readonly ops: readonly string[];
}

/**
 * Traces `entityId` forward chronologically through a `BrepLineageTable` across chained operations.
 * Follows `retained`, `modified`, `split`, `merged`, and `deleted` transitions; `generated` entries do not
 * replace surviving source identities (e.g. patterned copies `@1` do not hijack the seed entity).
 */
export function traceEntityLineage(
  lineage: BrepLineageTable | undefined,
  entityId: string,
  kind?: BrepLineageEntityKind,
): LineageTraceResult {
  if (!lineage?.entries.length) return { status: 'untracked', targets: [], ops: [] };
  let active = new Set<string>([entityId]);
  let touched = false;
  let everModified = false;
  let everSplit = false;
  let everMerged = false;
  const ops: string[] = [];

  // Process entries grouped by operation step (consecutive entries with the same opId) so a
  // multi-entity op applies atomically to the active set.
  let i = 0;
  while (i < lineage.entries.length) {
    const opId = lineage.entries[i].opId;
    const next = new Set<string>(active);
    let stepTouched = false;
    while (i < lineage.entries.length && lineage.entries[i].opId === opId) {
      const e = lineage.entries[i++];
      if (kind !== undefined && e.entityKind !== undefined && e.entityKind !== kind) continue;
      if (e.relation === 'generated') continue;
      let matched = false;
      for (let s = 0; s < e.sourceEntityIds.length; s++) {
        if (active.has(e.sourceEntityIds[s])) { matched = true; break; }
      }
      if (!matched) continue;
      stepTouched = true;
      touched = true;
      for (let s = 0; s < e.sourceEntityIds.length; s++) next.delete(e.sourceEntityIds[s]);
      if (e.relation === 'deleted') continue;
      if (e.relation === 'modified') everModified = true;
      if (e.relation === 'split') everSplit = true;
      if (e.relation === 'merged') { everMerged = true; everModified = true; }
      for (let t = 0; t < e.targetEntityIds.length; t++) next.add(e.targetEntityIds[t]);
    }
    if (stepTouched) {
      ops.push(opId);
      active = next;
    }
  }

  if (!touched) return { status: 'untracked', targets: [], ops: [] };
  const targets = [...active];
  if (targets.length === 0) return { status: 'deleted', targets: [], ops };
  if (targets.length > 1 || everSplit) return { status: targets.length > 1 ? 'split' : 'modified', targets, ops };
  if (everMerged) return { status: 'merged', targets, ops };
  return { status: everModified || targets[0] !== entityId ? 'modified' : 'retained', targets, ops };
}

/**
 * Walks backward through `lineage` to find the root ancestor entity id(s) that produced `entityId`.
 * Returns `[entityId]` when `entityId` has no recorded upstream ancestors.
 */
export function ancestorsOfEntity(
  lineage: BrepLineageTable | undefined,
  entityId: string,
  kind?: BrepLineageEntityKind,
): readonly string[] {
  if (!lineage?.entries.length) return [entityId];
  let current = new Set<string>([entityId]);

  let i = lineage.entries.length - 1;
  while (i >= 0) {
    const opId = lineage.entries[i].opId;
    const prev = new Set<string>(current);
    while (i >= 0 && lineage.entries[i].opId === opId) {
      const e = lineage.entries[i--];
      if (kind !== undefined && e.entityKind !== undefined && e.entityKind !== kind) continue;
      if (e.relation === 'deleted' || e.sourceEntityIds.length === 0) continue;
      let matched = false;
      for (let t = 0; t < e.targetEntityIds.length; t++) {
        if (current.has(e.targetEntityIds[t])) { matched = true; break; }
      }
      if (!matched) continue;
      for (let t = 0; t < e.targetEntityIds.length; t++) prev.delete(e.targetEntityIds[t]);
      for (let s = 0; s < e.sourceEntityIds.length; s++) prev.add(e.sourceEntityIds[s]);
    }
    current = prev;
  }

  return current.size ? [...current] : [entityId];
}

export interface RemapCandidate {
  readonly entityId: string;
  readonly score: number;
  readonly reason: 'exact-lineage' | 'merged-target' | 'split-piece' | 'scale-invariant-geometry' | 'adjacency-match';
  readonly distanceMM: number;
  readonly relativeDistance: number;
  readonly normalSimilarity: number;
  readonly adjacencyOverlap: number;
}

export interface CrossEditRecoveryContext {
  readonly beforeBrep: Brep;
  readonly afterBrep: Brep;
  readonly signature?: BrepEntitySignature;
  readonly maxCandidates?: number;
}

export interface CrossEditLineageResolution {
  readonly status: 'unique' | 'split' | 'deleted' | 'untracked';
  readonly targets: readonly string[];
  readonly roots: readonly string[];
  /** Scored geometric/topological recovery candidates when `recoveryContext` is supplied (#1544, #1538). */
  readonly remapCandidates?: readonly RemapCandidate[];
}

/**
 * Resolves `entityId` from a pre-edit body's lineage (`beforeLineage`) to a post-edit body's
 * lineage (`afterLineage`):
 * 1. Traces `entityId` backward in `beforeLineage` to its root ancestor(s) (stripping `#1`/`#2` split
 *    artefacts from earlier operations).
 * 2. Traces those root ancestor(s) forward through `afterLineage` to find all surviving descendants.
 * 3. When `recoveryContext` is provided, computes scored `remapCandidates` for UI/agent recovery (#1538/#1544).
 */
export function resolveEntityAcrossLineage(
  beforeLineage: BrepLineageTable | undefined,
  afterLineage: BrepLineageTable | undefined,
  entityId: string,
  kind?: BrepLineageEntityKind,
  recoveryContext?: CrossEditRecoveryContext,
): CrossEditLineageResolution {
  const withCandidates = (base: CrossEditLineageResolution, anyMerged = false): CrossEditLineageResolution => {
    if (!recoveryContext) return base;
    const entityKind: BrepLineageEntityKind = kind ?? (recoveryContext.signature?.kind === 'edge' ? 'edge' : 'face');
    const maxCandidates = recoveryContext.maxCandidates ?? 5;
    const candidates = computeRemapCandidates(
      recoveryContext.beforeBrep,
      recoveryContext.afterBrep,
      entityId,
      entityKind,
      base,
      anyMerged,
      recoveryContext.signature,
      maxCandidates,
    );
    return { ...base, remapCandidates: candidates };
  };

  if (!afterLineage?.entries.length) return withCandidates({ status: 'untracked', targets: [], roots: [entityId] });
  const roots = ancestorsOfEntity(beforeLineage, entityId, kind);
  const surviving = new Set<string>();
  let anyTracked = false;
  let anyDeleted = false;
  let anyMerged = false;
  for (let i = 0; i < roots.length; i++) {
    const traced = traceEntityLineage(afterLineage, roots[i], kind);
    if (traced.status === 'untracked') continue;
    anyTracked = true;
    if (traced.status === 'deleted') anyDeleted = true;
    if (traced.status === 'merged') anyMerged = true;
    for (let t = 0; t < traced.targets.length; t++) surviving.add(traced.targets[t]);
  }
  if (!anyTracked) {
    // Also try tracing entityId directly in afterLineage (e.g. when entityId was created before afterLineage's first op).
    const direct = traceEntityLineage(afterLineage, entityId, kind);
    if (direct.status !== 'untracked') {
      if (direct.status === 'deleted') return withCandidates({ status: 'deleted', targets: [], roots });
      return withCandidates(
        { status: direct.targets.length === 1 ? 'unique' : 'split', targets: direct.targets, roots },
        direct.status === 'merged',
      );
    }
    // Check merge alias resolution for absorbed face ids or composite `<faceA>|<faceB>` edge ids whose
    // bounding face(s) were absorbed by a coplanar/coaxial face merge. Resolve the canonical alias WITHOUT
    // pre-filtering by liveKeys so subsequent split/delete steps on the canonical target are still traced (#3673).
    const afterIdx = recoveryContext ? getBrepLineageIndex(recoveryContext.afterBrep) : undefined;
    const liveKeys = afterIdx
      ? (kind === 'edge' ? afterIdx.edgeKeys : afterIdx.faceKeys)
      : undefined;
    const aliased = resolveMergedEntityAliasInternal(afterLineage, entityId, kind ?? 'face', liveKeys, false);
    if (aliased) {
      let aliasedTrace = traceEntityLineage(afterLineage, aliased, kind);
      if (aliasedTrace.status === 'untracked' && kind === 'edge') {
        const parts = splitCompositeEdgeKey(aliased);
        if (parts) {
          const swapped = `${parts.faceB}|${parts.faceA}${parts.suffix}`;
          if (swapped !== aliased) aliasedTrace = traceEntityLineage(afterLineage, swapped, kind);
        }
      }
      if (aliasedTrace.status !== 'untracked') {
        if (aliasedTrace.status === 'deleted') return withCandidates({ status: 'deleted', targets: [], roots });
        return withCandidates(
          { status: aliasedTrace.targets.length === 1 ? 'unique' : 'split', targets: aliasedTrace.targets, roots },
          true,
        );
      }
      if (!liveKeys || liveKeys.has(aliased)) {
        return withCandidates({ status: 'unique', targets: [aliased], roots }, true);
      }
    }
    return withCandidates({ status: 'untracked', targets: [], roots });
  }
  const targets = [...surviving];
  if (targets.length === 0) return withCandidates({ status: anyDeleted ? 'deleted' : 'untracked', targets: [], roots });
  return withCandidates({ status: targets.length === 1 ? 'unique' : 'split', targets, roots }, anyMerged);
}

/** Feature kinds in CadPartDocument that record operation-level topology lineage. */
export const LINEAGE_PART_FEATURE_KINDS: ReadonlySet<string> = new Set([
  'extrude', 'revolve', 'sweep', 'loft', 'draft', 'mirror', 'delete-face', 'move-face', 'defeature',
  'union', 'difference', 'intersect', 'hole', 'blind-drill-hole',
  'split', 'split-face', 'split-line',
  'fillet', 'chamfer', 'face-fillet', 'full-round', 'face-thread',
  'shell', 'shell-walls',
  'mounting-boss', 'lip-groove', 'snap-fit', 'snap-groove', 'keyhole-slot', 'captive-nut-slot', 'panel-cutout', 'cable-grommet', 'vent', 'plastic-rest', 'living-hinge', 'cell-grid', 'frame-base-plate', 'frame-lug', 'frame-clamp', 'frame-splice', 'sheet-knockout', 'sheet-card-guide', 'sheet-half-shear', 'sheet-lance-tab', 'sheet-flat-cut', 'pipe-flange', 'lobed-knob', 'ratchet-wheel', 'geneva-wheel', 'handwheel', 'eye-bolt', 'shaft-collar', 'bellcrank', 't-slot-nut', 'clevis-fork', 'turnbuckle', 'jaw-coupling', 'pillow-block', 'frame-corner-bracket', 'wing-nut', 'rod-end',
  'linear-pattern', 'circular-pattern', 'linear-feature-pattern', 'circular-feature-pattern', 'rectangular-feature-pattern', 'fill-feature-pattern', 'curve-feature-pattern', 'curve-body-pattern',
]);

/**
 * Records stable sketch segment provenance (`sketchSegmentId -> generated side face id(s)`) onto
 * `output.lineage` so downstream faces and split descendants can trace back to their originating
 * sketch segment (#1544).
 */
export function attachSketchSegmentLineage(
  output: Brep,
  opId: string,
  opKind: string,
  sketchSegmentFaces: ReadonlyMap<string, readonly string[]> | Readonly<Record<string, string | readonly string[]>>,
): Brep {
  const entries: BrepLineageEntry[] = [];
  const pushPair = (segId: string, faceIds: readonly string[]) => {
    const clean = faceIds.filter(Boolean);
    if (!segId || !clean.length) return;
    entries.push({
      opId,
      entityKind: 'face',
      opKind,
      sourceEntityIds: [segId],
      relation: 'generated',
      targetEntityIds: clean,
    });
  };
  if (sketchSegmentFaces instanceof Map) {
    for (const [segId, faces] of sketchSegmentFaces) pushPair(segId, faces);
  } else {
    for (const [segId, faces] of Object.entries(sketchSegmentFaces)) {
      pushPair(segId, typeof faces === 'string' ? [faces] : faces);
    }
  }
  if (!entries.length) return output;
  return appendLineage(output, entries, output.lineage);
}

export const PATTERN_PART_FEATURE_KINDS: ReadonlySet<string> = new Set([
  'linear-pattern', 'circular-pattern', 'linear-feature-pattern', 'circular-feature-pattern', 'rectangular-feature-pattern', 'fill-feature-pattern', 'curve-feature-pattern', 'curve-body-pattern',
]);

export interface PartLineageSpec<P> {
  readonly opId: string;
  readonly opKind: string;
  readonly inputs: readonly P[];
  readonly generatedSourceEdges?: readonly string[];
  readonly pattern?: boolean;
}

export interface LineageAwarePart<P> {
  readonly brep?: Brep;
  readonly moved?: { readonly from: P };
  readonly lineageOp?: PartLineageSpec<P>;
}

/**
 * Materializes and attaches chained serializable lineage onto `raw` for a part-model `Part`
 * without mutating upstream `input.brep` caches.
 */
export function resolvePartBrepLineage<P extends LineageAwarePart<P>>(
  part: P,
  raw: Brep,
  id: string,
  materializeInput: (input: P, tempId: string) => Brep,
): Brep {
  if (part.lineageOp) {
    const op = part.lineageOp;
    const inputBreps: Brep[] = [];
    for (let i = 0; i < op.inputs.length; i++) {
      const inp = op.inputs[i];
      const inpRaw = inp.brep ?? materializeInput(inp, `${id}_src${i}`);
      const inpBrep = inp.brep ? inpRaw : resolvePartBrepLineage(inp, inpRaw, `${id}_src${i}`, materializeInput);
      inputBreps.push(inpBrep);
    }
    return attachOperationLineage(raw, inputBreps, op.opId, op.opKind, {
      generatedSourceEdges: op.generatedSourceEdges,
      pattern: op.pattern,
    });
  }
  if (part.moved && !raw.lineage) {
    const from = part.moved.from;
    const fromRaw = from.brep ?? materializeInput(from, `${id}_from`);
    const fromBrep = from.brep ? fromRaw : resolvePartBrepLineage(from, fromRaw, `${id}_from`, materializeInput);
    if (fromBrep.lineage) return withLineage(raw, fromBrep.lineage);
  }
  return raw;
}

// ---- TNP v3 (#1544): Geometric-signature split disambiguation, vertex resolution & lineage compaction ----

export interface BrepFaceSignature {
  readonly kind: 'face';
  readonly entityId: string;
  readonly centroid: Point;
  /** Scale-invariant centroid normalized into [0, 1]^3 of the owning body AABB (#1544). */
  readonly relativeCentroid?: Point;
  readonly normal?: Point;
  /** Analytic or surface family kind (e.g. 'plane', 'cylinder', 'sphere', 'facet') (#1544). */
  readonly surfaceKind?: string;
  readonly loopCount: number;
  readonly edgeCount: number;
  readonly adjacentFaces: readonly string[];
}

export interface BrepEdgeSignature {
  readonly kind: 'edge';
  readonly entityId: string;
  readonly midpoint: Point;
  /** Scale-invariant midpoint normalized into [0, 1]^3 of the owning body AABB (#1544). */
  readonly relativeMidpoint?: Point;
  readonly direction?: Point;
  readonly length: number;
  readonly adjacentFaces: readonly string[];
}

export interface BrepVertexSignature {
  readonly kind: 'vertex';
  readonly entityId: string;
  readonly point: Point;
  readonly incidentFaces: readonly string[];
  readonly incidentEdges: readonly string[];
}

export type BrepEntitySignature = BrepFaceSignature | BrepEdgeSignature | BrepVertexSignature;

export interface TnpV3Candidate {
  readonly entityId: string;
  readonly score: number;
  readonly distanceMM: number;
  readonly adjacencyOverlap: number;
}

export interface TnpV3Resolution {
  readonly status: 'unique' | 'disambiguated' | 'recovered' | 'ambiguous' | 'deleted' | 'missing';
  readonly target: string | null;
  readonly targets: readonly string[];
  readonly confidence: number;
  readonly method: 'lineage' | 'lineage+geometry' | 'geometry-fallback' | 'vertex-topology' | 'none';
  readonly roots: readonly string[];
  readonly candidates: readonly TnpV3Candidate[];
}

export interface TnpV3ResolveOptions {
  readonly kind?: 'face' | 'edge' | 'vertex';
  readonly signature?: BrepEntitySignature;
  readonly scaleMM?: number;
  readonly minConfidence?: number;
  readonly margin?: number;
  /** Optional owning body ID to scope candidate entity lookups in O(1) (#30749). */
  readonly bodyId?: string;
}

function newellNormalOfFace(fp: FaceFingerprint): Point | undefined {
  if (!fp.faceLoops.length) return undefined;
  const loop = fp.topology.loops.get(fp.faceLoops[0]);
  if (!loop || loop.coedges.length < 3) return undefined;
  const pts: Point[] = [];
  for (let i = 0; i < loop.coedges.length; i++) {
    const p = fp.topology.coedgeV0.get(loop.coedges[i]);
    if (p) pts.push(p);
  }
  if (pts.length < 3) return undefined;
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const l = Math.hypot(nx, ny, nz);
  return l > 1e-12 ? [nx / l, ny / l, nz / l] : undefined;
}

interface BrepBox3 {
  readonly min: Point;
  readonly max: Point;
}

function brepBoundingBox(brep: Brep): BrepBox3 {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < brep.vertices.length; i++) {
    const p = brep.vertices[i].point;
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
  }
  if (!Number.isFinite(minX)) return { min: [0, 0, 0], max: [1, 1, 1] };
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function brepBoundingBoxOfMany(breps: readonly Brep[]): BrepBox3 {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let b = 0; b < breps.length; b++) {
    const verts = breps[b].vertices;
    for (let i = 0; i < verts.length; i++) {
      const p = verts[i].point;
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
  }
  if (!Number.isFinite(minX)) return { min: [0, 0, 0], max: [1, 1, 1] };
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function normalizePointInBox(p: Point, box: BrepBox3): Point {
  const dx = box.max[0] - box.min[0];
  const dy = box.max[1] - box.min[1];
  const dz = box.max[2] - box.min[2];
  return [
    dx > 1e-12 ? (p[0] - box.min[0]) / dx : 0.5,
    dy > 1e-12 ? (p[1] - box.min[1]) / dy : 0.5,
    dz > 1e-12 ? (p[2] - box.min[2]) / dz : 0.5,
  ];
}

function brepModelScaleMM(brep: Brep): number {
  const box = brepBoundingBox(brep);
  return Math.max(1, 0.25 * Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]));
}

function jaccardOverlap(expected: ReadonlySet<string>, actual: readonly string[]): number {
  if (expected.size === 0 && actual.length === 0) return 1;
  if (expected.size === 0 || actual.length === 0) return 0;
  let hits = 0;
  const actualSet = new Set<string>();
  for (let i = 0; i < actual.length; i++) {
    const a = actual[i];
    actualSet.add(a);
    if (expected.has(a) || expected.has(stripPieceSuffix(a))) hits++;
  }
  const union = expected.size + actualSet.size - hits;
  return union > 0 ? hits / union : 0;
}

interface CachedLineageLookupIndex {
  readonly fp: ReturnType<typeof fingerprintBrep>;
  readonly box: BrepBox3;
  readonly fpFaceByKey: Map<string, FaceFingerprint>;
  readonly fpFaceById: Map<string, FaceFingerprint>;
  readonly rawFaceById: Map<string, Brep['faces'][number]>;
  readonly fpEdgeByKey: Map<string, EdgeFingerprint>;
  readonly fpEdgeById: Map<string, EdgeFingerprint>;
  readonly adjacentFacesByFaceKey: Map<string, readonly string[]>;
  readonly vertexById: Map<string, Brep['vertices'][number]>;
  readonly incidentByVertexId: Map<string, { readonly edges: readonly string[]; readonly faces: readonly string[] }>;
  readonly faceKeys: Set<string>;
  readonly edgeKeys: Set<string>;
  readonly faceKeysByBodyId: Map<string, readonly string[]>;
  readonly edgeKeysByBodyId: Map<string, readonly string[]>;
}

const brepLineageIndexCache = new WeakMap<Brep, CachedLineageLookupIndex>();

function getBrepLineageIndex(brep: Brep): CachedLineageLookupIndex {
  const cached = brepLineageIndexCache.get(brep);
  if (cached) return cached;
  const fp = fingerprintBrep(brep);
  const box = brepBoundingBox(brep);
  const fpFaceByKey = new Map<string, FaceFingerprint>();
  const fpFaceById = new Map<string, FaceFingerprint>();
  const faceKeys = new Set<string>();
  for (let i = 0; i < fp.faces.length; i++) {
    const f = fp.faces[i];
    if (!fpFaceByKey.has(f.key)) fpFaceByKey.set(f.key, f);
    if (!fpFaceById.has(f.id)) fpFaceById.set(f.id, f);
    faceKeys.add(f.key);
  }
  const rawFaceById = new Map<string, Brep['faces'][number]>();
  const shellToBody = new Map<string, string>();
  for (let bi = 0; bi < brep.bodies.length; bi++) {
    const b = brep.bodies[bi];
    for (let si = 0; si < b.shells.length; si++) shellToBody.set(b.shells[si], b.id);
  }
  const faceIdToBodyId = new Map<string, string>();
  const faceKeysByBodyId = new Map<string, string[]>();
  for (let i = 0; i < brep.faces.length; i++) {
    const rf = brep.faces[i];
    rawFaceById.set(rf.id, rf);
    const bodyId = shellToBody.get(rf.shell);
    if (bodyId) faceIdToBodyId.set(rf.id, bodyId);
    const ffp = fpFaceById.get(rf.id);
    if (bodyId && ffp) {
      appendToMapArray(faceKeysByBodyId, bodyId, ffp.key);
    }
  }
  // Map edge.id -> bodyIds via exact topological IDs (edge -> coedge/loop -> face.id -> shell -> body)
  // so multi-body B-Reps with duplicate face keys (e.g. two bodies sharing "top") never collide (#3673).
  const loopIdToBodyId = new Map<string, string>();
  for (let i = 0; i < brep.loops.length; i++) {
    const loop = brep.loops[i];
    const bodyId = faceIdToBodyId.get(loop.face);
    if (bodyId) loopIdToBodyId.set(loop.id, bodyId);
  }
  const edgeIdToBodyIds = new Map<string, Set<string>>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const c = brep.coedges[i];
    const bodyId = loopIdToBodyId.get(c.loop);
    if (!bodyId) continue;
    addToMapSet(edgeIdToBodyIds, c.edge, bodyId);
  }
  const fpEdgeByKey = new Map<string, EdgeFingerprint>();
  const fpEdgeById = new Map<string, EdgeFingerprint>();
  const edgeKeys = new Set<string>();
  const adjSets = new Map<string, Set<string>>();
  const edgeKeysByBodyId = new Map<string, string[]>();
  for (let i = 0; i < fp.edges.length; i++) {
    const e = fp.edges[i];
    if (!fpEdgeByKey.has(e.key)) fpEdgeByKey.set(e.key, e);
    if (!fpEdgeById.has(e.id)) fpEdgeById.set(e.id, e);
    edgeKeys.add(e.key);
    const ef = e.faces;
    for (let j = 0; j < ef.length; j++) {
      let s = adjSets.get(ef[j]);
      if (!s) { s = new Set(); adjSets.set(ef[j], s); }
      for (let k = 0; k < ef.length; k++) if (k !== j) s.add(ef[k]);
    }
    const bodyIds = edgeIdToBodyIds.get(e.id);
    if (bodyIds) {
      for (const bodyId of bodyIds) {
        appendToMapArray(edgeKeysByBodyId, bodyId, e.key);
      }
    }
  }
  const adjacentFacesByFaceKey = new Map<string, readonly string[]>();
  for (const [fk, set] of adjSets) adjacentFacesByFaceKey.set(fk, Array.from(set).sort());
  const vertexById = new Map<string, Brep['vertices'][number]>();
  for (let i = 0; i < brep.vertices.length; i++) vertexById.set(brep.vertices[i].id, brep.vertices[i]);
  const vEdges = new Map<string, string[]>();
  const vFaces = new Map<string, Set<string>>();
  for (let i = 0; i < brep.edges.length; i++) {
    const e = brep.edges[i];
    const efp = fp.edges[i];
    if (!efp) continue;
    for (let vi = 0; vi < 2; vi++) {
      const vid = e.vertices[vi];
      if (vi === 1 && vid === e.vertices[0]) continue;
      appendToMapArray(vEdges, vid, efp.key);
      let fs = vFaces.get(vid);
      if (!fs) { fs = new Set(); vFaces.set(vid, fs); }
      for (let j = 0; j < efp.faces.length; j++) fs.add(efp.faces[j]);
    }
  }
  const incidentByVertexId = new Map<string, { readonly edges: readonly string[]; readonly faces: readonly string[] }>();
  for (const [vid, el] of vEdges) {
    el.sort();
    incidentByVertexId.set(vid, { edges: el, faces: Array.from(vFaces.get(vid) ?? []).sort() });
  }
  const index: CachedLineageLookupIndex = {
    fp, box, fpFaceByKey, fpFaceById, rawFaceById, fpEdgeByKey, fpEdgeById,
    adjacentFacesByFaceKey, vertexById, incidentByVertexId, faceKeys, edgeKeys,
    faceKeysByBodyId, edgeKeysByBodyId,
  };
  brepLineageIndexCache.set(brep, index);
  return index;
}

/** Captures a serializable geometric + topological signature for a face, edge, or vertex in `brep` (O(1) via WeakMap index). */
export function captureEntitySignature(
  brep: Brep,
  entityId: string,
  kind: 'face' | 'edge' | 'vertex',
): BrepEntitySignature | null {
  const idx = getBrepLineageIndex(brep);
  const { box } = idx;
  if (kind === 'face') {
    const face = idx.fpFaceByKey.get(entityId) ?? idx.fpFaceById.get(entityId);
    if (!face) return null;
    const rawFace = idx.rawFaceById.get(face.id);
    const surfaceKind = rawFace?.analytic?.kind ?? (rawFace?.surface && 'kind' in rawFace.surface ? String(rawFace.surface.kind) : undefined);
    const normal = newellNormalOfFace(face);
    const fc = faceCentroid(face);
    const centroid: Point = clone3(fc);
    return {
      kind: 'face',
      entityId: face.key,
      centroid,
      relativeCentroid: normalizePointInBox(centroid, box),
      ...(normal ? { normal } : {}),
      ...(surfaceKind ? { surfaceKind } : {}),
      loopCount: face.loopCount,
      edgeCount: face.edgeCount,
      adjacentFaces: [...(idx.adjacentFacesByFaceKey.get(face.key) ?? [])],
    };
  }
  if (kind === 'edge') {
    const edge = idx.fpEdgeByKey.get(entityId) ?? idx.fpEdgeById.get(entityId);
    if (!edge) return null;
    const dx = edge.p1[0] - edge.p0[0], dy = edge.p1[1] - edge.p0[1], dz = edge.p1[2] - edge.p0[2];
    const length = Math.hypot(dx, dy, dz);
    const direction: Point | undefined = length > 1e-12 ? [dx / length, dy / length, dz / length] : undefined;
    const midpoint: Point = midpoint3(edge.p0, edge.p1);
    return {
      kind: 'edge',
      entityId: edge.key,
      midpoint,
      relativeMidpoint: normalizePointInBox(midpoint, box),
      ...(direction ? { direction } : {}),
      length,
      adjacentFaces: [...edge.faces],
    };
  }
  const vertex = idx.vertexById.get(entityId);
  if (!vertex) return null;
  const inc = idx.incidentByVertexId.get(vertex.id);
  return {
    kind: 'vertex',
    entityId: vertex.id,
    point: [vertex.point[0], vertex.point[1], vertex.point[2]],
    incidentFaces: inc ? [...inc.faces] : [],
    incidentEdges: inc ? [...inc.edges] : [],
  };
}

/**
 * Resolves a face, edge, or vertex reference from `beforeBrep` to `afterBrep` using TNP v3:
 * 1. Exact lineage resolution when unambiguous (`unique`).
 * 2. Multi-signal geometric + topological disambiguation when a face/edge splits into multiple pieces (`disambiguated` / `ambiguous`).
 * 3. Bounded geometric + topological fallback when lineage is broken or deleted (`recovered` / `deleted` / `missing`).
 * 4. Incident-face + proximity matching for vertices across topology regeneration (`vertex-topology`).
 */
export function resolveEntityV3(
  beforeBrep: Brep,
  afterBrep: Brep,
  entityId: string,
  options: TnpV3ResolveOptions = {},
): TnpV3Resolution {
  const kind = options.kind ?? options.signature?.kind ?? 'face';
  const scale = Math.max(1e-3, options.scaleMM ?? brepModelScaleMM(afterBrep));
  const minConfidence = options.minConfidence ?? 0.55;
  const margin = options.margin ?? 0.06;

  const mapExpectedFaces = (faces: readonly string[]): Set<string> => {
    const out = new Set<string>();
    for (let i = 0; i < faces.length; i++) {
      const res = resolveEntityAcrossLineage(beforeBrep.lineage, afterBrep.lineage, faces[i], 'face');
      if (res.targets.length > 0) {
        for (let j = 0; j < res.targets.length; j++) out.add(res.targets[j]);
      } else {
        out.add(faces[i]);
        out.add(stripPieceSuffix(faces[i]));
      }
    }
    return out;
  };

  if (kind === 'vertex') {
    const sig = (options.signature?.kind === 'vertex' ? options.signature : captureEntitySignature(beforeBrep, entityId, 'vertex')) as BrepVertexSignature | null;
    if (!sig) return { status: 'missing', target: null, targets: [], confidence: 0, method: 'none', roots: [entityId], candidates: [] };
    const expectedFaces = mapExpectedFaces(sig.incidentFaces);
    const candidates: TnpV3Candidate[] = [];
    for (let i = 0; i < afterBrep.vertices.length; i++) {
      const v = afterBrep.vertices[i];
      const vSig = captureEntitySignature(afterBrep, v.id, 'vertex') as BrepVertexSignature | null;
      if (!vSig) continue;
      const dist = Math.hypot(v.point[0] - sig.point[0], v.point[1] - sig.point[1], v.point[2] - sig.point[2]);
      const prox = Math.exp(-dist / scale);
      const adj = jaccardOverlap(expectedFaces, vSig.incidentFaces);
      const score = 0.55 * adj + 0.45 * prox;
      candidates.push({ entityId: v.id, score, distanceMM: dist, adjacencyOverlap: adj });
    }
    candidates.sort((a, b) => b.score - a.score || a.distanceMM - b.distanceMM || a.entityId.localeCompare(b.entityId));
    if (candidates.length === 0) return { status: 'missing', target: null, targets: [], confidence: 0, method: 'none', roots: [entityId], candidates: [] };
    const best = candidates[0], second = candidates[1];
    if (best.score >= minConfidence && (!second || best.score - second.score >= margin)) {
      const status = best.score >= 0.98 ? 'unique' : 'disambiguated';
      return { status, target: best.entityId, targets: [best.entityId], confidence: best.score, method: 'vertex-topology', roots: [entityId], candidates: candidates.slice(0, 5) };
    }
    return { status: 'ambiguous', target: null, targets: candidates.slice(0, 5).map(c => c.entityId), confidence: best.score, method: 'vertex-topology', roots: [entityId], candidates: candidates.slice(0, 5) };
  }

  const afterIdx = getBrepLineageIndex(afterBrep);
  const afterFp = afterIdx.fp;
  const scopedList = options.bodyId !== undefined
    ? (kind === 'face' ? afterIdx.faceKeysByBodyId.get(options.bodyId) : afterIdx.edgeKeysByBodyId.get(options.bodyId)) ?? []
    : null;
  const afterKeys = scopedList !== null ? new Set<string>(scopedList) : (kind === 'face' ? afterIdx.faceKeys : afterIdx.edgeKeys);
  const lineageRes = resolveEntityAcrossLineage(beforeBrep.lineage, afterBrep.lineage, entityId, kind);
  const existingTargets = lineageRes.targets.filter(t => afterKeys.has(t));

  if (lineageRes.status === 'unique' && existingTargets.length === 1) {
    return {
      status: 'unique',
      target: existingTargets[0],
      targets: existingTargets,
      confidence: 1,
      method: 'lineage',
      roots: lineageRes.roots,
      candidates: [{ entityId: existingTargets[0], score: 1, distanceMM: 0, adjacencyOverlap: 1 }],
    };
  }

  const sig = (options.signature?.kind === kind ? options.signature : captureEntitySignature(beforeBrep, entityId, kind));
  const scorePool = (pool: readonly string[]): TnpV3Candidate[] => {
    if (!sig || sig.kind === 'vertex') return pool.map(id => ({ entityId: id, score: 0, distanceMM: Infinity, adjacencyOverlap: 0 }));
    const expectedAdj = mapExpectedFaces(sig.adjacentFaces);
    const out: TnpV3Candidate[] = [];
    for (let i = 0; i < pool.length; i++) {
      const candId = pool[i];
      const cSig = captureEntitySignature(afterBrep, candId, kind);
      if (!cSig) continue;
      if (sig.kind === 'face' && cSig.kind === 'face') {
        const dist = Math.hypot(cSig.centroid[0] - sig.centroid[0], cSig.centroid[1] - sig.centroid[1], cSig.centroid[2] - sig.centroid[2]);
        const absProx = Math.exp(-dist / scale);
        const relDist = sig.relativeCentroid && cSig.relativeCentroid
          ? Math.hypot(cSig.relativeCentroid[0] - sig.relativeCentroid[0], cSig.relativeCentroid[1] - sig.relativeCentroid[1], cSig.relativeCentroid[2] - sig.relativeCentroid[2])
          : dist / scale;
        const relProx = Math.exp(-relDist / 0.35);
        // Scale-invariant proximity: use max(absolute, bbox-relative) so large resizes/translations remain invariant.
        const prox = Math.max(absProx, relProx);
        const normalSim = sig.normal && cSig.normal
          ? Math.max(0, dot(sig.normal, cSig.normal))
          : 0.5;
        const kindBonus = sig.surfaceKind && cSig.surfaceKind ? (sig.surfaceKind === cSig.surfaceKind ? 1 : 0) : 0.5;
        const adj = jaccardOverlap(expectedAdj, cSig.adjacentFaces);
        const topoSim = 1 / (1 + Math.abs(cSig.loopCount - sig.loopCount) + 0.25 * Math.abs(cSig.edgeCount - sig.edgeCount));
        const score = 0.40 * prox + 0.25 * normalSim + 0.15 * adj + 0.10 * kindBonus + 0.10 * topoSim;
        out.push({ entityId: candId, score, distanceMM: dist, adjacencyOverlap: adj });
      } else if (sig.kind === 'edge' && cSig.kind === 'edge') {
        const dist = Math.hypot(cSig.midpoint[0] - sig.midpoint[0], cSig.midpoint[1] - sig.midpoint[1], cSig.midpoint[2] - sig.midpoint[2]);
        const absProx = Math.exp(-dist / scale);
        const relDist = sig.relativeMidpoint && cSig.relativeMidpoint
          ? Math.hypot(cSig.relativeMidpoint[0] - sig.relativeMidpoint[0], cSig.relativeMidpoint[1] - sig.relativeMidpoint[1], cSig.relativeMidpoint[2] - sig.relativeMidpoint[2])
          : dist / scale;
        const relProx = Math.exp(-relDist / 0.35);
        const prox = Math.max(absProx, relProx);
        const dirSim = sig.direction && cSig.direction
          ? Math.abs(dot(sig.direction, cSig.direction))
          : 0.5;
        const adj = jaccardOverlap(expectedAdj, cSig.adjacentFaces);
        const maxLen = Math.max(sig.length, cSig.length, 1e-6);
        const lenSim = Math.min(sig.length, cSig.length) / maxLen;
        const score = 0.42 * prox + 0.25 * dirSim + 0.23 * adj + 0.10 * lenSim;
        out.push({ entityId: candId, score, distanceMM: dist, adjacencyOverlap: adj });
      }
    }
    out.sort((a, b) => b.score - a.score || a.distanceMM - b.distanceMM || a.entityId.localeCompare(b.entityId));
    return out;
  };

  if (existingTargets.length > 1) {
    const neighborhoodWin = disambiguateSplitByNeighborhood(
      beforeBrep,
      afterBrep,
      entityId,
      existingTargets,
      kind,
      sig && sig.kind !== 'vertex' ? sig.adjacentFaces : undefined,
    );
    const candidates = scorePool(existingTargets);
    if (neighborhoodWin) {
      const winnerCand = candidates.find(c => c.entityId === neighborhoodWin.match);
      const confidence = Math.max(minConfidence, winnerCand?.score ?? 0, 0.5 + 0.5 * neighborhoodWin.overlap);
      const ordered = winnerCand
        ? [winnerCand, ...candidates.filter(c => c.entityId !== neighborhoodWin.match)]
        : candidates;
      return {
        status: 'disambiguated',
        target: neighborhoodWin.match,
        targets: [neighborhoodWin.match],
        confidence: Math.min(1, confidence),
        method: 'lineage+geometry',
        roots: lineageRes.roots,
        candidates: ordered,
      };
    }
    const best = candidates[0], second = candidates[1];
    if (best && best.score >= minConfidence && (!second || best.score - second.score >= margin)) {
      return {
        status: 'disambiguated',
        target: best.entityId,
        targets: [best.entityId],
        confidence: best.score,
        method: 'lineage+geometry',
        roots: lineageRes.roots,
        candidates,
      };
    }
    return {
      status: 'ambiguous',
      target: null,
      targets: candidates.map(c => c.entityId),
      confidence: best?.score ?? 0,
      method: 'lineage+geometry',
      roots: lineageRes.roots,
      candidates,
    };
  }

  // Fallback: lineage broken/untracked or deleted — try strict geometric+topological recovery.
  if (sig) {
    const allPool = scopedList !== null ? scopedList : (kind === 'face' ? afterFp.faces.map(f => f.key) : afterFp.edges.map(e => e.key));
    const candidates = scorePool(allPool);
    const best = candidates[0], second = candidates[1];
    const recoveryMin = Math.max(0.75, minConfidence);
    if (best && best.score >= recoveryMin && (!second || best.score - second.score >= margin)) {
      return {
        status: 'recovered',
        target: best.entityId,
        targets: [best.entityId],
        confidence: best.score,
        method: 'geometry-fallback',
        roots: lineageRes.roots,
        candidates: candidates.slice(0, 5),
      };
    }
    return {
      status: lineageRes.status === 'deleted' ? 'deleted' : 'missing',
      target: null,
      targets: [],
      confidence: best?.score ?? 0,
      method: 'none',
      roots: lineageRes.roots,
      candidates: candidates.slice(0, 5),
    };
  }

  return {
    status: lineageRes.status === 'deleted' ? 'deleted' : 'missing',
    target: null,
    targets: [],
    confidence: 0,
    method: 'none',
    roots: lineageRes.roots,
    candidates: [],
  };
}

function computeRemapCandidates(
  beforeBrep: Brep,
  afterBrep: Brep,
  entityId: string,
  kind: BrepLineageEntityKind,
  resolution: CrossEditLineageResolution,
  anyMerged: boolean,
  explicitSig: BrepEntitySignature | undefined,
  maxCandidates: number,
): RemapCandidate[] {
  const afterIdx = getBrepLineageIndex(afterBrep);
  const afterFp = afterIdx.fp;
  const afterKeys = kind === 'face' ? afterIdx.faceKeys : afterIdx.edgeKeys;
  const liveTargets = resolution.targets.filter(t => afterKeys.has(t));
  const sig = explicitSig?.kind === kind ? explicitSig : captureEntitySignature(beforeBrep, entityId, kind);

  if (resolution.status === 'unique' && liveTargets.length === 1) {
    return [{
      entityId: liveTargets[0],
      score: 1,
      reason: anyMerged ? 'merged-target' : 'exact-lineage',
      distanceMM: 0,
      relativeDistance: 0,
      normalSimilarity: 1,
      adjacencyOverlap: 1,
    }];
  }

  const pool = liveTargets.length > 0
    ? liveTargets
    : (kind === 'face' ? afterFp.faces.map(f => f.key) : afterFp.edges.map(e => e.key));
  if (!sig || sig.kind === 'vertex') {
    return pool.slice(0, maxCandidates).map(id => ({
      entityId: id,
      score: liveTargets.includes(id) ? 0.5 : 0,
      reason: liveTargets.length > 1 ? 'split-piece' : 'scale-invariant-geometry',
      distanceMM: Infinity,
      relativeDistance: Infinity,
      normalSimilarity: 0.5,
      adjacencyOverlap: 0,
    }));
  }

  const scale = Math.max(1e-3, brepModelScaleMM(afterBrep));
  const expectedAdj = new Set<string>();
  for (let i = 0; i < sig.adjacentFaces.length; i++) {
    const f = sig.adjacentFaces[i];
    const r = resolveEntityAcrossLineage(beforeBrep.lineage, afterBrep.lineage, f, 'face');
    if (r.targets.length > 0) for (const t of r.targets) expectedAdj.add(t);
    else { expectedAdj.add(f); expectedAdj.add(stripPieceSuffix(f)); }
  }

  const out: RemapCandidate[] = [];
  for (let i = 0; i < pool.length; i++) {
    const candId = pool[i];
    const cSig = captureEntitySignature(afterBrep, candId, kind);
    if (!cSig || cSig.kind !== sig.kind) continue;
    let dist = 0, relDist = 0, normSim = 0.5, adj = 0, score = 0;
    if (sig.kind === 'face' && cSig.kind === 'face') {
      dist = Math.hypot(cSig.centroid[0] - sig.centroid[0], cSig.centroid[1] - sig.centroid[1], cSig.centroid[2] - sig.centroid[2]);
      relDist = sig.relativeCentroid && cSig.relativeCentroid
        ? Math.hypot(cSig.relativeCentroid[0] - sig.relativeCentroid[0], cSig.relativeCentroid[1] - sig.relativeCentroid[1], cSig.relativeCentroid[2] - sig.relativeCentroid[2])
        : dist / scale;
      const absProx = Math.exp(-dist / scale);
      const relProx = Math.exp(-relDist / 0.35);
      const prox = Math.max(absProx, relProx);
      normSim = sig.normal && cSig.normal
        ? Math.max(0, dot(sig.normal, cSig.normal))
        : 0.5;
      const kindBonus = sig.surfaceKind && cSig.surfaceKind ? (sig.surfaceKind === cSig.surfaceKind ? 1 : 0) : 0.5;
      adj = jaccardOverlap(expectedAdj, cSig.adjacentFaces);
      const topoSim = 1 / (1 + Math.abs(cSig.loopCount - sig.loopCount) + 0.25 * Math.abs(cSig.edgeCount - sig.edgeCount));
      score = 0.40 * prox + 0.25 * normSim + 0.15 * adj + 0.10 * kindBonus + 0.10 * topoSim;
    } else if (sig.kind === 'edge' && cSig.kind === 'edge') {
      dist = Math.hypot(cSig.midpoint[0] - sig.midpoint[0], cSig.midpoint[1] - sig.midpoint[1], cSig.midpoint[2] - sig.midpoint[2]);
      relDist = sig.relativeMidpoint && cSig.relativeMidpoint
        ? Math.hypot(cSig.relativeMidpoint[0] - sig.relativeMidpoint[0], cSig.relativeMidpoint[1] - sig.relativeMidpoint[1], cSig.relativeMidpoint[2] - sig.relativeMidpoint[2])
        : dist / scale;
      const absProx = Math.exp(-dist / scale);
      const relProx = Math.exp(-relDist / 0.35);
      const prox = Math.max(absProx, relProx);
      normSim = sig.direction && cSig.direction
        ? Math.abs(dot(sig.direction, cSig.direction))
        : 0.5;
      adj = jaccardOverlap(expectedAdj, cSig.adjacentFaces);
      const maxLen = Math.max(sig.length, cSig.length, 1e-6);
      const lenSim = Math.min(sig.length, cSig.length) / maxLen;
      score = 0.42 * prox + 0.25 * normSim + 0.23 * adj + 0.10 * lenSim;
    }
    const reason: RemapCandidate['reason'] = liveTargets.length > 1
      ? 'split-piece'
      : adj >= 0.75 && relDist > 0.35
        ? 'adjacency-match'
        : 'scale-invariant-geometry';
    out.push({ entityId: candId, score, reason, distanceMM: dist, relativeDistance: relDist, normalSimilarity: normSim, adjacencyOverlap: adj });
  }
  out.sort((a, b) => b.score - a.score || a.relativeDistance - b.relativeDistance || a.entityId.localeCompare(b.entityId));
  return out.slice(0, maxCandidates);
}

/**
 * Compacts a `BrepLineageTable` by eliding redundant identity `retained` entries once an entity is
 * already recorded in the table, preserving `traceEntityLineage` and `ancestorsOfEntity` results.
 */
export function compactLineageTable(table: BrepLineageTable): BrepLineageTable {
  if (!table.entries.length) return table;
  const seenFaces = new Set<string>();
  const seenEdges = new Set<string>();
  const seenOther = new Set<string>();
  const compacted: BrepLineageEntry[] = [];
  for (let i = 0; i < table.entries.length; i++) {
    const e = table.entries[i];
    const seen = e.entityKind === 'face' ? seenFaces : e.entityKind === 'edge' ? seenEdges : seenOther;
    const isIdentityRetained =
      e.relation === 'retained'
      && e.sourceEntityIds.length === 1
      && e.targetEntityIds.length === 1
      && e.sourceEntityIds[0] === e.targetEntityIds[0];
    if (isIdentityRetained) {
      const id = e.sourceEntityIds[0];
      if (seen.has(id)) continue;
      seen.add(id);
      compacted.push(e);
      continue;
    }
    for (let s = 0; s < e.sourceEntityIds.length; s++) seen.add(e.sourceEntityIds[s]);
    for (let t = 0; t < e.targetEntityIds.length; t++) seen.add(e.targetEntityIds[t]);
    compacted.push(e);
  }
  const out: BrepLineageTable = compacted.length === table.entries.length ? table : { version: 1, entries: compacted };
  const prevMeta = lineageTableMeta.get(table);
  if (out !== table) {
    const opIds = new Set<string>();
    const keptKeysByOpId = prevMeta?.keysByOpId ? new Map<string, Set<string>>() : undefined;
    for (let i = 0; i < compacted.length; i++) {
      const e = compacted[i];
      opIds.add(e.opId);
      if (keptKeysByOpId && prevMeta!.keysByOpId!.has(e.opId)) {
        let s = keptKeysByOpId.get(e.opId);
        if (!s) { s = new Set<string>(); keptKeysByOpId.set(e.opId, s); }
        s.add(entryDedupeKey(e));
      }
    }
    lineageTableMeta.set(out, {
      opIds,
      entryCount: compacted.length,
      prefixTables: [],
      compactedAtLength: compacted.length,
      seenFaces,
      seenEdges,
      seenOther,
      ...(keptKeysByOpId && keptKeysByOpId.size > 0 ? { keysByOpId: keptKeysByOpId } : {}),
    });
  } else if (prevMeta) {
    prevMeta.compactedAtLength = out.entries.length;
    prevMeta.seenFaces = seenFaces;
    prevMeta.seenEdges = seenEdges;
    prevMeta.seenOther = seenOther;
  } else {
    const opIds = new Set<string>();
    for (let i = 0; i < out.entries.length; i++) opIds.add(out.entries[i].opId);
    lineageTableMeta.set(out, {
      opIds,
      entryCount: out.entries.length,
      prefixTables: [],
      compactedAtLength: out.entries.length,
      seenFaces,
      seenEdges,
      seenOther,
    });
  }
  return out;
}

// ---- Merge Alias Table & Split Face Neighborhood Qualification (#2173 Part 1) ----

export interface BrepMergeAliasTable {
  /** Maps each absorbed face id -> its transitive canonical surviving face id. */
  readonly faceAliases: ReadonlyMap<string, string>;
  /** Maps each canonical surviving face id -> sorted unique list of all member face ids (absorbed + canonical). */
  readonly canonicalGroups: ReadonlyMap<string, readonly string[]>;
}

const EMPTY_MERGE_ALIAS_TABLE: BrepMergeAliasTable = {
  faceAliases: new Map(),
  canonicalGroups: new Map(),
};

const mergeAliasCache = new WeakMap<BrepLineageTable, BrepMergeAliasTable>();

/**
 * Builds a transitive face merge alias table from `'merged'` face entries in `lineage`.
 * If `fC` merged into `fB` and `fB` later merged into `fA`, both `fC` and `fB` resolve to `fA`.
 */
export function buildMergeAliasTable(lineage: BrepLineageTable | undefined): BrepMergeAliasTable {
  if (!lineage?.entries.length) return EMPTY_MERGE_ALIAS_TABLE;
  const cached = mergeAliasCache.get(lineage);
  if (cached) return cached;

  const direct = new Map<string, string>();
  const touchedCanonicals = new Set<string>();
  for (let i = 0; i < lineage.entries.length; i++) {
    const e = lineage.entries[i];
    if (e.relation !== 'merged') continue;
    if (e.entityKind !== undefined && e.entityKind !== 'face') continue;
    if (e.targetEntityIds.length !== 1 || e.sourceEntityIds.length < 2) continue;
    const target = e.targetEntityIds[0];
    touchedCanonicals.add(target);
    for (let s = 0; s < e.sourceEntityIds.length; s++) {
      const src = e.sourceEntityIds[s];
      if (src && src !== target) direct.set(src, target);
    }
  }

  if (direct.size === 0) {
    mergeAliasCache.set(lineage, EMPTY_MERGE_ALIAS_TABLE);
    return EMPTY_MERGE_ALIAS_TABLE;
  }

  const resolveChain = (id: string): string => {
    let cur = id;
    const visited = new Set<string>([cur]);
    while (direct.has(cur)) {
      const next = direct.get(cur)!;
      if (visited.has(next)) break;
      visited.add(next);
      cur = next;
    }
    return cur;
  };

  const faceAliases = new Map<string, string>();
  const groupSets = new Map<string, Set<string>>();
  for (const src of direct.keys()) {
    const canonical = resolveChain(src);
    if (canonical === src) continue;
    faceAliases.set(src, canonical);
    let members = groupSets.get(canonical);
    if (!members) {
      members = new Set<string>([canonical]);
      groupSets.set(canonical, members);
    }
    members.add(src);
  }
  for (const target of touchedCanonicals) {
    const canonical = resolveChain(target);
    let members = groupSets.get(canonical);
    if (!members) {
      members = new Set<string>([canonical]);
      groupSets.set(canonical, members);
    }
    members.add(target);
  }

  const canonicalGroups = new Map<string, readonly string[]>();
  for (const [canonical, members] of groupSets) {
    canonicalGroups.set(canonical, [...members].sort());
  }

  const table: BrepMergeAliasTable = { faceAliases, canonicalGroups };
  mergeAliasCache.set(lineage, table);
  return table;
}

/**
 * Resolves `faceId` through `aliases` to its canonical surviving face id.
 * Returns `faceId` unchanged if neither `faceId` nor its piece base was absorbed.
 */
export function resolveFaceAlias(aliases: BrepMergeAliasTable, faceId: string): string {
  const direct = aliases.faceAliases.get(faceId);
  if (direct !== undefined) return direct;
  const base = stripPieceSuffix(faceId);
  if (base !== faceId) {
    const baseDirect = aliases.faceAliases.get(base);
    if (baseDirect !== undefined) return baseDirect;
  }
  return faceId;
}

function splitCompositeEdgeKey(
  edgeId: string,
  aliases?: BrepMergeAliasTable,
): { readonly faceA: string; readonly faceB: string; readonly suffix: string } | null {
  const sep = edgeId.indexOf('|');
  if (sep <= 0 || sep >= edgeId.length - 1) return null;
  if (edgeId.indexOf('|', sep + 1) !== -1) return null;
  const faceA = edgeId.slice(0, sep);
  const rawFaceB = edgeId.slice(sep + 1);
  // Check full rawFaceB (including trailing `#\d+`, e.g. `faceB#2`) against merge aliases BEFORE
  // stripping `#\d+` as an edge-duplicate suffix, so split-face compound edges resolve cleanly (#3673).
  if (aliases && (aliases.faceAliases.has(rawFaceB) || aliases.canonicalGroups.has(rawFaceB))) {
    return {
      faceA,
      faceB: rawFaceB,
      suffix: '',
    };
  }
  const suffixMatch = /(#\d+)$/.exec(rawFaceB);
  const suffix = suffixMatch ? suffixMatch[1] : '';
  const faceB = suffix ? rawFaceB.slice(0, -suffix.length) : rawFaceB;
  if (!faceB) return null;
  return {
    faceA,
    faceB,
    suffix,
  };
}

/**
 * Resolves a composite `<faceA>|<faceB>(#k)` edge name when one or both adjacent faces were absorbed
 * by a face merge. When `liveEdgeKeys` is supplied, prefers an exact live match in canonical or original order.
 */
export function resolveEdgeAlias(
  aliases: BrepMergeAliasTable,
  edgeId: string,
  liveEdgeKeys?: ReadonlySet<string>,
): string {
  if (aliases.faceAliases.size === 0) return edgeId;
  const parts = splitCompositeEdgeKey(edgeId, aliases);
  if (!parts) return edgeId;
  const canonA = resolveFaceAlias(aliases, parts.faceA);
  const canonB = resolveFaceAlias(aliases, parts.faceB);
  if (canonA === parts.faceA && canonB === parts.faceB) return edgeId;
  if (canonA === canonB) return edgeId;

  const [lo, hi] = canonA <= canonB ? [canonA, canonB] : [canonB, canonA];
  const baseCanonical = `${lo}|${hi}`;
  const withSuffix = `${baseCanonical}${parts.suffix}`;

  if (liveEdgeKeys) {
    const ordered: string[] = [];
    if (parts.suffix) {
      ordered.push(withSuffix, `${hi}|${lo}${parts.suffix}`);
    }
    ordered.push(baseCanonical, `${hi}|${lo}`);
    for (let i = 0; i < ordered.length; i++) {
      if (liveEdgeKeys.has(ordered[i])) return ordered[i];
    }
    const prefixLo = `${baseCanonical}#`;
    const prefixHi = `${hi}|${lo}#`;
    let singleMatch: string | null = null;
    for (const live of liveEdgeKeys) {
      if (live.startsWith(prefixLo) || live.startsWith(prefixHi)) {
        if (singleMatch !== null) return withSuffix;
        singleMatch = live;
      }
    }
    if (singleMatch !== null) return singleMatch;
  }

  return withSuffix;
}

function resolveMergedEntityAliasInternal(
  lineage: BrepLineageTable | undefined,
  entityId: string,
  kind: BrepLineageEntityKind,
  liveKeys: ReadonlySet<string> | undefined,
  requireLive: boolean,
): string | null {
  const aliases = buildMergeAliasTable(lineage);
  if (aliases.faceAliases.size === 0) return null;
  const resolved = kind === 'edge'
    ? resolveEdgeAlias(aliases, entityId, liveKeys)
    : resolveFaceAlias(aliases, entityId);
  if (resolved === entityId) return null;
  if (requireLive && liveKeys && !liveKeys.has(resolved)) return null;
  return resolved;
}

/**
 * Resolves a face or composite edge id through a `BrepLineageTable`'s merge alias table.
 * Returns the canonical target id when an alias rewrite applies (and exists in `liveKeys` if supplied),
 * or `null` when no merge alias applies.
 */
export function resolveMergedEntityAlias(
  lineage: BrepLineageTable | undefined,
  entityId: string,
  kind: BrepLineageEntityKind,
  liveKeys?: ReadonlySet<string>,
): string | null {
  return resolveMergedEntityAliasInternal(lineage, entityId, kind, liveKeys, true);
}

export interface SplitFaceNeighborhood {
  readonly entityId: string;
  readonly baseId: string;
  /** Canonical sorted unique adjacent face ids bounding this face piece. */
  readonly adjacentFaces: readonly string[];
  /** Deterministic neighborhood-qualified face id (`<base>#[<adj1>,<adj2>,...]`). */
  readonly qualifiedId: string;
}

export interface SplitNeighborhoodDisambiguation {
  readonly match: string;
  readonly overlap: number;
  readonly margin: number;
  readonly matchedNeighbors: readonly string[];
}

/**
 * Formats a deterministic neighborhood-qualified split face identifier (`<base>#[<adj1>,<adj2>,...]`)
 * so split pieces carry their bounding adjacent-face context independent of numeric `#1/#2` ordering.
 */
export function formatSplitQualifiedFaceId(faceId: string, adjacentFaces: readonly string[]): string {
  const base = stripPieceSuffix(faceId);
  const unique = [...new Set(adjacentFaces.filter(a => a && a !== faceId && stripPieceSuffix(a) !== base))].sort();
  return unique.length > 0 ? `${base}#[${unique.join(',')}]` : faceId;
}

const splitFaceNeighborhoodCache = new WeakMap<
  Brep,
  { readonly lineage: BrepLineageTable | undefined; readonly map: ReadonlyMap<string, SplitFaceNeighborhood> }
>();

/**
 * Computes canonical adjacent-face neighborhoods and deterministic qualified IDs for every face in `brep`
 * (reuses cached `getBrepLineageIndex(brep)` adjacency & WeakMap cache, #3673).
 */
export function qualifySplitFaceNeighborhoods(brep: Brep): ReadonlyMap<string, SplitFaceNeighborhood> {
  const cached = splitFaceNeighborhoodCache.get(brep);
  if (cached && cached.lineage === brep.lineage) return cached.map;
  const idx = getBrepLineageIndex(brep);
  const aliases = buildMergeAliasTable(brep.lineage);
  const out = new Map<string, SplitFaceNeighborhood>();
  for (let i = 0; i < idx.fp.faces.length; i++) {
    const f = idx.fp.faces[i];
    const rawAdj = idx.adjacentFacesByFaceKey.get(f.key) ?? [];
    const fBase = stripPieceSuffix(f.key);
    const canonAdj = new Set<string>();
    for (let j = 0; j < rawAdj.length; j++) {
      const canonB = resolveFaceAlias(aliases, rawAdj[j]);
      if (canonB !== f.key && stripPieceSuffix(canonB) !== fBase) {
        canonAdj.add(canonB);
      }
    }
    const adjacentFaces = [...canonAdj].sort();
    out.set(f.key, {
      entityId: f.key,
      baseId: f.base,
      adjacentFaces,
      qualifiedId: formatSplitQualifiedFaceId(f.key, adjacentFaces),
    });
  }
  splitFaceNeighborhoodCache.set(brep, { lineage: brep.lineage, map: out });
  return out;
}

/**
 * Disambiguates split descendant `candidates` of `entityId` by comparing each candidate's discriminating
 * adjacent-face neighborhood against `entityId`'s mapped neighborhood from `beforeBrep`.
 * Returns `null` when neighborhoods tie or fail to separate cleanly by `minMargin` (default 0.15).
 */
export function disambiguateSplitByNeighborhood(
  beforeBrep: Brep,
  afterBrep: Brep,
  entityId: string,
  candidates: readonly string[],
  kind: 'face' | 'edge' = 'face',
  expectedAdjacentFaces?: readonly string[],
  minMargin = 0.15,
): SplitNeighborhoodDisambiguation | null {
  if (candidates.length === 0) return null;
  const srcAdj = expectedAdjacentFaces
    ?? (() => {
      const sig = captureEntitySignature(beforeBrep, entityId, kind);
      return sig && sig.kind !== 'vertex' ? sig.adjacentFaces : undefined;
    })();
  if (!srcAdj?.length) return null;

  const afterAliases = buildMergeAliasTable(afterBrep.lineage);
  const excludedBases = new Set<string>([stripPieceSuffix(entityId)]);
  for (const r of ancestorsOfEntity(beforeBrep.lineage, entityId, kind)) {
    excludedBases.add(stripPieceSuffix(r));
  }
  for (let i = 0; i < candidates.length; i++) {
    excludedBases.add(stripPieceSuffix(candidates[i]));
  }

  const expected = new Set<string>();
  const addExpected = (faceId: string) => {
    const canon = resolveFaceAlias(afterAliases, faceId);
    const base = stripPieceSuffix(canon);
    if (!canon || excludedBases.has(base)) return;
    expected.add(canon);
    expected.add(base);
  };

  for (let i = 0; i < srcAdj.length; i++) {
    const adj = srcAdj[i];
    const mapped = resolveEntityAcrossLineage(beforeBrep.lineage, afterBrep.lineage, adj, 'face');
    if (mapped.targets.length > 0) {
      for (let t = 0; t < mapped.targets.length; t++) addExpected(mapped.targets[t]);
    } else {
      addExpected(adj);
    }
  }
  if (expected.size === 0) return null;

  const afterNeighborhoods = kind === 'face' ? qualifySplitFaceNeighborhoods(afterBrep) : null;
  const scored: { readonly id: string; readonly overlap: number; readonly matched: string[] }[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const candId = candidates[i];
    let rawAdj: readonly string[];
    if (kind === 'face') {
      rawAdj = afterNeighborhoods?.get(candId)?.adjacentFaces ?? [];
    } else {
      const cSig = captureEntitySignature(afterBrep, candId, 'edge');
      rawAdj = cSig && cSig.kind === 'edge' ? cSig.adjacentFaces : [];
    }
    const candBaseSet = new Set<string>();
    const matched: string[] = [];
    for (let j = 0; j < rawAdj.length; j++) {
      const canon = resolveFaceAlias(afterAliases, rawAdj[j]);
      const base = stripPieceSuffix(canon);
      if (!canon || excludedBases.has(base)) continue;
      if (candBaseSet.has(base)) continue;
      candBaseSet.add(base);
      if (expected.has(canon) || expected.has(base)) matched.push(canon);
    }
    // Count expected unique bases for symmetrical Jaccard overlap.
    const expectedBases = new Set<string>();
    for (const e of expected) expectedBases.add(stripPieceSuffix(e));
    const union = expectedBases.size + candBaseSet.size - matched.length;
    const overlap = union > 0 ? matched.length / union : 0;
    scored.push({ id: candId, overlap, matched: matched.sort() });
  }

  scored.sort((a, b) => b.overlap - a.overlap || b.matched.length - a.matched.length || a.id.localeCompare(b.id));
  const best = scored[0];
  const second = scored[1];
  if (!best || best.overlap <= 0) return null;
  const margin = second ? best.overlap - second.overlap : best.overlap;
  if (second && margin < minMargin) return null;
  return {
    match: best.id,
    overlap: best.overlap,
    margin,
    matchedNeighbors: best.matched,
  };
}

