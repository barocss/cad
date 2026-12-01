// Serializable B-Rep Topology Lineage (TNP v2, issue #912).
//
// Records operation-level face and edge evolution (`retained | modified | split | generated | deleted`)
// directly in plain JSON on `Brep.lineage` and `CadPartOutput.lineage` across Boolean, Split, Fillet,
// Chamfer, Shell, and Pattern operations, and provides deterministic forward/backward lineage queries
// for downstream topological reference resolution.
import type { Brep, BrepEdge, BrepFace } from './brep-core.js';
import type { Point } from '../types.js';

export type BrepLineageRelation = 'retained' | 'modified' | 'split' | 'generated' | 'deleted';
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

const VALID_RELATIONS = new Set<string>(['retained', 'modified', 'split', 'generated', 'deleted']);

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
  readonly prefixTables: readonly BrepLineageTable[];
}
const lineageTableMeta = new WeakMap<BrepLineageTable, LineageTableMeta>();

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
      if (lastMeta.prefixTables[i] !== nonEmpty[i]) { prefixMatches = false; break; }
    }
    if (prefixMatches) return last;
  }

  // Fast path 3: first table is already deduplicated — copy it directly and only hash entries whose opIds overlap.
  const first = nonEmpty[0];
  const m0 = lineageTableMeta.get(first);
  if (m0 && m0.entryCount === first.entries.length) {
    const entries: BrepLineageEntry[] = first.entries.slice();
    const seenOpIds = new Set<string>(m0.opIds);
    let seenKeys: Set<string> | null = null;
    const hashedOpIds = new Set<string>();
    const ensureOpIdHashed = (opId: string) => {
      if (hashedOpIds.has(opId)) return;
      hashedOpIds.add(opId);
      if (!seenKeys) seenKeys = new Set<string>();
      for (let i = 0; i < entries.length; i++) {
        if (entries[i].opId === opId) seenKeys.add(entryDedupeKey(entries[i]));
      }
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
          for (const op of overlapOps) ensureOpIdHashed(op);
          for (let i = 0; i < tbl.entries.length; i++) {
            const entry = tbl.entries[i];
            if (overlapOps.has(entry.opId)) {
              const key = entryDedupeKey(entry);
              if (seenKeys!.has(key)) continue;
              seenKeys!.add(key);
            }
            entries.push(entry);
          }
          for (const op of mt.opIds) seenOpIds.add(op);
        }
      } else {
        // Untracked table: dedupe within itself (and against prior entries only if an opId overlaps).
        const localKeys = new Set<string>();
        const newOps = new Set<string>();
        for (let i = 0; i < tbl.entries.length; i++) {
          const entry = tbl.entries[i];
          const opId = entry.opId;
          const key = entryDedupeKey(entry);
          if (seenOpIds.has(opId)) {
            ensureOpIdHashed(opId);
            if (seenKeys!.has(key)) continue;
            seenKeys!.add(key);
          } else {
            if (localKeys.has(key)) continue;
            localKeys.add(key);
            newOps.add(opId);
          }
          entries.push(entry);
        }
        for (const op of newOps) seenOpIds.add(op);
      }
    }
    const result: BrepLineageTable = { version: 1, entries };
    lineageTableMeta.set(result, {
      opIds: seenOpIds,
      entryCount: entries.length,
      prefixTables: nonEmpty.slice(0, nonEmpty.length - 1),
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
    prefixTables: nonEmpty.length > 1 ? nonEmpty.slice(0, nonEmpty.length - 1) : [],
  });
  return result;
}

function withLineage(brep: Brep, lineage: BrepLineageTable): Brep {
  if (!Object.isFrozen(brep)) {
    (brep as { lineage?: BrepLineageTable }).lineage = lineage;
    return brep;
  }
  return { ...brep, lineage };
}

/** Returns `brep` with `entries` appended after `priorTables`, preserving unfrozen `Brep` identity for WeakMap caches. */
export function appendLineage(
  brep: Brep,
  entries: readonly BrepLineageEntry[],
  ...priorTables: readonly (BrepLineageTable | undefined)[]
): Brep {
  const nextTable: BrepLineageTable | undefined = entries.length ? { version: 1, entries } : undefined;
  const merged = mergeLineageTables(...priorTables, nextTable);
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

interface FaceFingerprint {
  readonly key: string;
  readonly id: string;
  readonly base: string;
  readonly loopCount: number;
  readonly edgeCount: number;
  readonly centroid: Point;
  readonly tolerance: number;
  readonly q: number;
  readonly brep: Brep;
  readonly faceIndex: number;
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

const brepFingerprintCache = new WeakMap<Brep, { readonly faces: readonly FaceFingerprint[]; readonly edges: readonly EdgeFingerprint[] }>();

function fingerprintBrep(brep: Brep): {
  readonly faces: readonly FaceFingerprint[];
  readonly edges: readonly EdgeFingerprint[];
} {
  const cached = brepFingerprintCache.get(brep);
  if (cached) return cached;
  const vertices = new Map<string, Point>();
  let maxTol = 1e-6;
  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    vertices.set(v.id, v.point);
    if (v.tolerance > maxTol) maxTol = v.tolerance;
  }
  const loops = new Map<string, Brep['loops'][number]>();
  for (let i = 0; i < brep.loops.length; i++) loops.set(brep.loops[i].id, brep.loops[i]);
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
    }
  }
  const q = Math.max(1e-5, maxTol * 20);
  const faces: FaceFingerprint[] = new Array(brep.faces.length);
  for (let i = 0; i < brep.faces.length; i++) {
    const f: BrepFace = brep.faces[i];
    const key = faceKeyById.get(f.id)!;
    let edgeCount = 0, ptCount = 0;
    let cx = 0, cy = 0, cz = 0;
    for (let li = 0; li < f.loops.length; li++) {
      const loop = loops.get(f.loops[li]);
      if (!loop) continue;
      const coIds = loop.coedges;
      edgeCount += coIds.length;
      for (let ci = 0; ci < coIds.length; ci++) {
        const v0 = coedgeV0.get(coIds[ci]);
        if (v0 !== undefined) {
          cx += v0[0]; cy += v0[1]; cz += v0[2];
          ptCount++;
        }
      }
    }
    const n = ptCount || 1;
    faces[i] = {
      key,
      id: f.id,
      base: stripPieceSuffix(key),
      loopCount: f.loops.length,
      edgeCount,
      centroid: [cx / n, cy / n, cz / n],
      tolerance: maxTol,
      q,
      brep,
      faceIndex: i,
    };
  }
  const edges: EdgeFingerprint[] = new Array(edgeCountTotal);
  for (let i = 0; i < edgeCountTotal; i++) {
    const e = brep.edges[i];
    const key = entityIdOf(e);
    const p0 = edgeV0[i] ?? (e.curve.controlPoints[0] as Point);
    const p1 = vertices.get(e.vertices[1]) ?? (e.curve.controlPoints[e.curve.controlPoints.length - 1] as Point);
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
    edges[i] = { key, id: e.id, base: stripPieceSuffix(key), faces: adjList, p0, p1, tolerance: Math.max(maxTol, e.tolerance) };
  }
  const fp = { faces, edges };
  brepFingerprintCache.set(brep, fp);
  return fp;
}

function faceVertexPoints(fp: FaceFingerprint): readonly Point[] {
  if (fp.vertexPoints !== undefined) return fp.vertexPoints;
  const brep = fp.brep;
  const f = brep.faces[fp.faceIndex];
  const vertices = new Map<string, Point>();
  for (let i = 0; i < brep.vertices.length; i++) vertices.set(brep.vertices[i].id, brep.vertices[i].point);
  const loops = new Map<string, Brep['loops'][number]>();
  for (let i = 0; i < brep.loops.length; i++) loops.set(brep.loops[i].id, brep.loops[i]);
  const coedges = new Map<string, Brep['coedges'][number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedges.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeMap = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeMap.set(brep.edges[i].id, brep.edges[i]);
  const pts: Point[] = [];
  for (let li = 0; li < f.loops.length; li++) {
    const loop = loops.get(f.loops[li]);
    if (!loop) continue;
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const ce = coedges.get(loop.coedges[ci]);
      const edge = ce ? edgeMap.get(ce.edge) : undefined;
      if (!ce || !edge) continue;
      const v0 = vertices.get(ce.sense === 'reversed' ? edge.vertices[1] : edge.vertices[0]);
      if (v0) pts.push(v0);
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

function faceUnchanged(a: FaceFingerprint, b: FaceFingerprint): boolean {
  if (a.loopCount !== b.loopCount || a.edgeCount !== b.edgeCount) return false;
  const tol = Math.max(1e-5, a.tolerance * 20, b.tolerance * 20);
  if (!samePoint(a.centroid, b.centroid, tol)) return false;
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
  const { opId, opKind, inputs, output, pieceFaceOrigins, generatedSourceEdges, pattern } = options;
  const entries: BrepLineageEntry[] = [];

  // Index all input faces and edges.
  const inFaceByKey = new Map<string, FaceFingerprint>();
  const inFacesByBase = new Map<string, FaceFingerprint[]>();
  const inEdgeByKey = new Map<string, EdgeFingerprint>();
  const inEdgesByBase = new Map<string, EdgeFingerprint[]>();
  const inEdgesByFacePair = new Map<string, EdgeFingerprint[]>();

  for (let bi = 0; bi < inputs.length; bi++) {
    const fp = fingerprintBrep(inputs[bi]);
    for (let i = 0; i < fp.faces.length; i++) {
      const f = fp.faces[i];
      if (inFaceByKey.has(f.key)) continue;
      inFaceByKey.set(f.key, f);
      let list = inFacesByBase.get(f.base);
      if (!list) { list = []; inFacesByBase.set(f.base, list); }
      list.push(f);
    }
    for (let i = 0; i < fp.edges.length; i++) {
      const e = fp.edges[i];
      const isNew = !inEdgeByKey.has(e.key);
      if (isNew) {
        inEdgeByKey.set(e.key, e);
        let blist = inEdgesByBase.get(e.base);
        if (!blist) { blist = []; inEdgesByBase.set(e.base, blist); }
        blist.push(e);
      }
      if (e.faces.length === 2) {
        const pairKey = `${e.faces[0]}\0${e.faces[1]}`;
        let plist = inEdgesByFacePair.get(pairKey);
        if (!plist) { plist = []; inEdgesByFacePair.set(pairKey, plist); }
        let dup = false;
        if (!isNew) {
          for (let j = 0; j < plist.length; j++) if (plist[j].key === e.key) { dup = true; break; }
        }
        if (!dup) plist.push(e);
      }
    }
  }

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
        const seed = inFaceByKey.get(stripped.base) ?? inFacesByBase.get(stripped.base)?.[0];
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
        const sameBase = inFacesByBase.get(outF.base);
        if (sameBase && sameBase.length === 1) {
          srcs = [sameBase[0].key];
        } else if (sameBase && sameBase.length > 1) {
          // Pick closest geometric carrier among same-base input faces.
          let best = sameBase[0];
          let bestDist = Infinity;
          for (let j = 0; j < sameBase.length; j++) {
            const c = sameBase[j];
            const d = Math.hypot(c.centroid[0] - outF.centroid[0], c.centroid[1] - outF.centroid[1], c.centroid[2] - outF.centroid[2]);
            if (d < bestDist) { bestDist = d; best = c; }
          }
          srcs = [best.key];
        }
      }
    }

    if (srcs && srcs.length > 0) {
      outFaceSources.set(outF.key, srcs);
      for (let s = 0; s < srcs.length; s++) {
        const srcKey = srcs[s];
        let list = faceTargetsBySrc.get(srcKey);
        if (!list) { list = []; faceTargetsBySrc.set(srcKey, list); }
        list.push(outF);
      }
    } else {
      generatedFaces.push(outF.key);
    }
  }

  for (const [srcKey, inF] of inFaceByKey) {
    const targets = faceTargetsBySrc.get(srcKey);
    if (!targets || targets.length === 0) {
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [srcKey], relation: 'deleted', targetEntityIds: [] });
    } else if (targets.length === 1) {
      const dst = targets[0];
      const relation: BrepLineageRelation = dst.key === srcKey && faceUnchanged(inF, dst) ? 'retained' : 'modified';
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [srcKey], relation, targetEntityIds: [dst.key] });
    } else {
      const ids = targets.map(t => t.key);
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [srcKey], relation: 'split', targetEntityIds: ids });
    }
  }

  if (patternFaceCopies.length > 0) {
    const copiesBySrc = new Map<string, string[]>();
    for (let i = 0; i < patternFaceCopies.length; i++) {
      const { src, dst } = patternFaceCopies[i];
      let list = copiesBySrc.get(src);
      if (!list) { list = []; copiesBySrc.set(src, list); }
      list.push(dst);
    }
    for (const [src, dsts] of copiesBySrc) {
      entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: [src], relation: 'generated', targetEntityIds: dsts });
    }
  }

  if (generatedFaces.length > 0) {
    const sources = generatedSourceEdges?.length ? [...generatedSourceEdges] : [];
    entries.push({ opId, entityKind: 'face', opKind, sourceEntityIds: sources, relation: 'generated', targetEntityIds: generatedFaces });
  }

  // ---- Edge lineage ----
  const edgeTargetsBySrc = new Map<string, EdgeFingerprint[]>();
  const patternEdgeCopies: { readonly src: string; readonly dst: string }[] = [];
  const generatedEdges: string[] = [];

  for (let i = 0; i < outFp.edges.length; i++) {
    const outE = outFp.edges[i];

    if (pattern) {
      const stripped = stripPatternSuffix(outE.key);
      if (stripped.patterned) {
        const seed = inEdgeByKey.get(stripped.base) ?? inEdgesByBase.get(stripped.base)?.[0];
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
          // Disambiguate multiple edges between the same two faces by midpoint proximity.
          const omx = (outE.p0[0] + outE.p1[0]) / 2, omy = (outE.p0[1] + outE.p1[1]) / 2, omz = (outE.p0[2] + outE.p1[2]) / 2;
          let best = candidates[0], bestDist = Infinity;
          for (let c = 0; c < candidates.length; c++) {
            const cand = candidates[c];
            const cmx = (cand.p0[0] + cand.p1[0]) / 2, cmy = (cand.p0[1] + cand.p1[1]) / 2, cmz = (cand.p0[2] + cand.p1[2]) / 2;
            const d = Math.hypot(cmx - omx, cmy - omy, cmz - omz);
            if (d < bestDist) { bestDist = d; best = cand; }
          }
          matchedSrc = best;
        }
      }
    }

    // 3. Fallback to base-name match (e.g. edge split into #1, #2).
    if (!matchedSrc) {
      const byBase = inEdgesByBase.get(outE.base);
      if (byBase && byBase.length === 1) matchedSrc = byBase[0];
    }

    if (matchedSrc) {
      let list = edgeTargetsBySrc.get(matchedSrc.key);
      if (!list) { list = []; edgeTargetsBySrc.set(matchedSrc.key, list); }
      list.push(outE);
    } else {
      generatedEdges.push(outE.key);
    }
  }

  for (const [srcKey, inE] of inEdgeByKey) {
    const targets = edgeTargetsBySrc.get(srcKey);
    if (!targets || targets.length === 0) {
      entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [srcKey], relation: 'deleted', targetEntityIds: [] });
    } else if (targets.length === 1) {
      const dst = targets[0];
      const tol = Math.max(1e-5, inE.tolerance * 20, dst.tolerance * 20);
      const relation: BrepLineageRelation = dst.key === srcKey && sameEndpoints(inE.p0, inE.p1, dst.p0, dst.p1, tol) ? 'retained' : 'modified';
      entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [srcKey], relation, targetEntityIds: [dst.key] });
    } else {
      const ids = targets.map(t => t.key);
      entries.push({ opId, entityKind: 'edge', opKind, sourceEntityIds: [srcKey], relation: 'split', targetEntityIds: ids });
    }
  }

  if (patternEdgeCopies.length > 0) {
    const copiesBySrc = new Map<string, string[]>();
    for (let i = 0; i < patternEdgeCopies.length; i++) {
      const { src, dst } = patternEdgeCopies[i];
      let list = copiesBySrc.get(src);
      if (!list) { list = []; copiesBySrc.set(src, list); }
      list.push(dst);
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
export function attachBooleanLineage(
  result: Brep,
  a: Brep,
  b: Brep,
  opId: string,
  opKind: string,
  pieceFaceOrigins?: ReadonlyMap<string, readonly string[]>,
): Brep {
  const normalizedKind = opKind === 'intersection' ? 'intersect' : opKind;
  const entries = deriveOperationLineage({ opId, opKind: normalizedKind, inputs: [a, b], output: result, pieceFaceOrigins });
  return appendLineage(result, entries, a.lineage, b.lineage);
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
  readonly status: 'untracked' | 'retained' | 'modified' | 'split' | 'deleted';
  readonly targets: readonly string[];
  readonly ops: readonly string[];
}

/**
 * Traces `entityId` forward chronologically through a `BrepLineageTable` across chained operations.
 * Follows `retained`, `modified`, `split`, and `deleted` transitions; `generated` entries do not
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

export interface CrossEditLineageResolution {
  readonly status: 'unique' | 'split' | 'deleted' | 'untracked';
  readonly targets: readonly string[];
  readonly roots: readonly string[];
}

/**
 * Resolves `entityId` from a pre-edit body's lineage (`beforeLineage`) to a post-edit body's
 * lineage (`afterLineage`):
 * 1. Traces `entityId` backward in `beforeLineage` to its root ancestor(s) (stripping `#1`/`#2` split
 *    artefacts from earlier operations).
 * 2. Traces those root ancestor(s) forward through `afterLineage` to find all surviving descendants.
 */
export function resolveEntityAcrossLineage(
  beforeLineage: BrepLineageTable | undefined,
  afterLineage: BrepLineageTable | undefined,
  entityId: string,
  kind?: BrepLineageEntityKind,
): CrossEditLineageResolution {
  if (!afterLineage?.entries.length) return { status: 'untracked', targets: [], roots: [entityId] };
  const roots = ancestorsOfEntity(beforeLineage, entityId, kind);
  const surviving = new Set<string>();
  let anyTracked = false;
  let anyDeleted = false;
  for (let i = 0; i < roots.length; i++) {
    const traced = traceEntityLineage(afterLineage, roots[i], kind);
    if (traced.status === 'untracked') continue;
    anyTracked = true;
    if (traced.status === 'deleted') anyDeleted = true;
    for (let t = 0; t < traced.targets.length; t++) surviving.add(traced.targets[t]);
  }
  if (!anyTracked) {
    // Also try tracing entityId directly in afterLineage (e.g. when entityId was created before afterLineage's first op).
    const direct = traceEntityLineage(afterLineage, entityId, kind);
    if (direct.status === 'untracked') return { status: 'untracked', targets: [], roots };
    if (direct.status === 'deleted') return { status: 'deleted', targets: [], roots };
    return { status: direct.targets.length === 1 ? 'unique' : 'split', targets: direct.targets, roots };
  }
  const targets = [...surviving];
  if (targets.length === 0) return { status: anyDeleted ? 'deleted' : 'untracked', targets: [], roots };
  return { status: targets.length === 1 ? 'unique' : 'split', targets, roots };
}

/** Feature kinds in CadPartDocument that record operation-level topology lineage. */
export const LINEAGE_PART_FEATURE_KINDS: ReadonlySet<string> = new Set([
  'union', 'difference', 'intersect', 'hole', 'blind-drill-hole',
  'split', 'split-face',
  'fillet', 'chamfer', 'face-fillet', 'full-round',
  'shell', 'shell-walls',
  'mounting-boss', 'lip-groove', 'snap-fit', 'vent',
  'linear-pattern', 'circular-pattern', 'linear-feature-pattern', 'rectangular-feature-pattern', 'fill-feature-pattern', 'curve-feature-pattern', 'curve-body-pattern',
]);

export const PATTERN_PART_FEATURE_KINDS: ReadonlySet<string> = new Set([
  'linear-pattern', 'circular-pattern', 'linear-feature-pattern', 'rectangular-feature-pattern', 'fill-feature-pattern', 'curve-feature-pattern', 'curve-body-pattern',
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

