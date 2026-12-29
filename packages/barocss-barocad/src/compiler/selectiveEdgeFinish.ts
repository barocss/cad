/**
 * Connected-component and independent-set wave fallback for semantic edge filters
 * (`edges=concave | convex | top | bottom | vertical | outer | junction | all`)
 * when an all-at-once fillet or chamfer hits a local vertex-blend or narrow-span limit.
 */
import type { ModelNode, Side } from '@barocss/cad-model/doc';
import type { DisplayMesh } from '@barocss/cad-model/engine';
import { filterTargetEdges } from './edgeFilterClassification.js';
import type { BarocadEdgeFilter, SliceEvaluatorContext } from './types.js';

type Pt3 = readonly [number, number, number];

const ENDPOINT_MATCH_TOL_SQ = 1e-6; // (1e-3 mm)^2
const MAX_SUBDIVIDE_COMP_EDGES = 64;
const MAX_SINGLE_EDGE_PROBES = 16;
const FALLBACK_TIME_BUDGET_MS = 8_000;

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

function distSq3(a: Pt3, b: Pt3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function canonicalBaseEdgeKey(name: string): string {
  return name
    .split('|')
    .map((part) => part.replace(/#\d+$/, '').trim())
    .sort()
    .join('|');
}

function extractSelectedEdgeEndpoints(mesh: DisplayMesh, edgeNames: readonly string[]): Map<string, readonly Pt3[]> {
  const wanted = new Set(edgeNames);
  const edgeIndexByName = new Map<string, number>();
  const edges = mesh.edges ?? [];
  for (let i = 0; i < edges.length; i++) {
    const primary = edges[i].names?.[0];
    if (primary && wanted.has(primary) && !edgeIndexByName.has(primary)) {
      edgeIndexByName.set(primary, i);
    }
  }
  const wantedIndices = new Set(edgeIndexByName.values());
  const firstPt = new Map<number, Pt3>();
  const lastPt = new Map<number, Pt3>();
  const lines = mesh.edgeLines;
  const segOf = mesh.edgeOfSegment;
  if (!lines || !segOf) return new Map();
  const segCount = Math.min(Math.floor(lines.length / 6), Math.floor(segOf.length / 2));
  for (let s = 0; s < segCount; s++) {
    const eIdx = segOf[s * 2];
    if (!wantedIndices.has(eIdx)) continue;
    const off = s * 6;
    const a: Pt3 = [lines[off], lines[off + 1], lines[off + 2]];
    const b: Pt3 = [lines[off + 3], lines[off + 4], lines[off + 5]];
    if (!firstPt.has(eIdx)) firstPt.set(eIdx, a);
    lastPt.set(eIdx, b);
  }
  const out = new Map<string, readonly Pt3[]>();
  for (const [name, eIdx] of edgeIndexByName) {
    const a = firstPt.get(eIdx);
    const b = lastPt.get(eIdx);
    if (a && b) out.set(name, [a, b]);
  }
  return out;
}

function buildAdjacency(edgeNames: readonly string[], endpoints: ReadonlyMap<string, readonly Pt3[]>): number[][] {
  const n = edgeNames.length;
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const ptsI = endpoints.get(edgeNames[i]);
    if (!ptsI) continue;
    for (let j = i + 1; j < n; j++) {
      const ptsJ = endpoints.get(edgeNames[j]);
      if (!ptsJ) continue;
      let touch = false;
      for (const pi of ptsI) {
        for (const pj of ptsJ) {
          if (distSq3(pi, pj) <= ENDPOINT_MATCH_TOL_SQ) {
            touch = true;
            break;
          }
        }
        if (touch) break;
      }
      if (touch) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }
  return adj;
}

function connectedComponents(edgeNames: readonly string[], adj: readonly (readonly number[])[]): number[][] {
  const n = edgeNames.length;
  const seen = new Uint8Array(n);
  const comps: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (seen[i]) continue;
    const queue = [i];
    seen[i] = 1;
    const comp: number[] = [];
    for (let q = 0; q < queue.length; q++) {
      const u = queue[q];
      comp.push(u);
      for (const v of adj[u]) {
        if (!seen[v]) {
          seen[v] = 1;
          queue.push(v);
        }
      }
    }
    comps.push(comp);
  }
  return comps;
}

/** Greedy vertex-disjoint graph coloring so edges in the same color class share no endpoint. */
function colorIndependentWaves(compIndices: readonly number[], adj: readonly (readonly number[])[]): number[][] {
  const inComp = new Set(compIndices);
  const sorted = [...compIndices].sort((a, b) => adj[b].length - adj[a].length || a - b);
  const colorOf = new Map<number, number>();
  const waves: number[][] = [];
  for (const u of sorted) {
    const used = new Set<number>();
    for (const v of adj[u]) {
      if (inComp.has(v)) {
        const c = colorOf.get(v);
        if (c !== undefined) used.add(c);
      }
    }
    let c = 0;
    while (used.has(c)) c++;
    colorOf.set(u, c);
    while (waves.length <= c) waves.push([]);
    waves[c].push(u);
  }
  return waves;
}

/** Re-resolves original edge names on an updated body mesh (handling `#k` splits after earlier fillets). */
function resolveWaveOnCurrentMesh(
  originalNames: readonly string[],
  curMesh: DisplayMesh,
  edgeFilter: BarocadEdgeFilter,
): string[] {
  const currentMatching = filterTargetEdges(curMesh, edgeFilter);
  const exactSet = new Set(currentMatching);
  const byBase = new Map<string, string[]>();
  for (const name of currentMatching) {
    const base = canonicalBaseEdgeKey(name);
    const list = byBase.get(base);
    if (list) list.push(name);
    else byBase.set(base, [name]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const orig of originalNames) {
    if (exactSet.has(orig)) {
      if (!seen.has(orig)) {
        seen.add(orig);
        out.push(orig);
      }
      continue;
    }
    const base = canonicalBaseEdgeKey(orig);
    const cands = byBase.get(base);
    if (cands && cands.length === 1) {
      const only = cands[0];
      if (!seen.has(only)) {
        seen.add(only);
        out.push(only);
      }
    }
  }
  return out;
}

export interface SelectiveEdgeFinishResult {
  readonly committed: boolean;
  readonly nodeIdx: number;
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly firstSkipError?: string;
}

/**
 * Applies feasible connected components and non-adjacent waves when a semantic-filter
 * fillet/chamfer fails as a single batch, keeping every committed `ModelNode` lossless.
 */
export function applySelectiveEdgeFinishFallback(
  ctx: SliceEvaluatorContext,
  initialNodeIdx: number,
  initialSide: Side,
  initialMesh: DisplayMesh,
  edgeNames: readonly string[],
  edgeFilter: BarocadEdgeFilter,
  makeNode: (parentNodeIdx: number, parentSide: Side, edges: string[]) => ModelNode,
): SelectiveEdgeFinishResult {
  const startMs = nowMs();
  let curNodeIdx = initialNodeIdx;
  let curSide: Side = initialSide;
  let curMesh: DisplayMesh = initialMesh;
  let appliedCount = 0;
  let skippedCount = 0;
  let firstSkipError: string | undefined;

  const commitBatch = (edges: string[]): boolean => {
    if (edges.length === 0) return false;
    const node = makeNode(curNodeIdx, curSide, edges);
    const probe = ctx.tryExtraNodeSlice(node);
    if (!probe.ok) return false;
    curNodeIdx = ctx.pushNode(node);
    curSide = 'solid';
    appliedCount += edges.length;
    curMesh = probe.body.mesh;
    return true;
  };

  const endpoints = extractSelectedEdgeEndpoints(initialMesh, edgeNames);
  const adj = buildAdjacency(edgeNames, endpoints);
  const comps = connectedComponents(edgeNames, adj);

  const passingComps: string[][] = [];
  const failingComps: { readonly indices: number[]; readonly names: string[]; readonly error: string }[] = [];

  for (const compIdx of comps) {
    const compNames = compIdx.map((i) => edgeNames[i]);
    if (comps.length === 1) {
      failingComps.push({ indices: compIdx, names: compNames, error: '' });
      continue;
    }
    if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
      skippedCount += compNames.length;
      continue;
    }
    const probe = ctx.tryExtraNodeSlice(makeNode(curNodeIdx, curSide, compNames));
    if (probe.ok) {
      passingComps.push(compNames);
    } else {
      failingComps.push({ indices: compIdx, names: compNames, error: probe.errorMessage });
    }
  }

  // Phase A: commit all whole passing components (preferably in one compact node).
  if (passingComps.length > 0) {
    const merged = passingComps.flat();
    if (!commitBatch(merged)) {
      for (const compNames of passingComps) {
        if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
          skippedCount += compNames.length;
          continue;
        }
        const resolved = resolveWaveOnCurrentMesh(compNames, curMesh, edgeFilter);
        if (!commitBatch(resolved)) {
          skippedCount += compNames.length;
        } else {
          skippedCount += Math.max(0, compNames.length - resolved.length);
        }
      }
    }
  }

  // Phase B: for failing multi-edge components, decompose into non-adjacent color waves.
  for (const fc of failingComps) {
    if (fc.names.length <= 1 || fc.names.length > MAX_SUBDIVIDE_COMP_EDGES || nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
      skippedCount += fc.names.length;
      if (!firstSkipError && fc.error) firstSkipError = fc.error;
      continue;
    }

    const rawWaves = colorIndependentWaves(fc.indices, adj).map((idxs) => idxs.map((i) => edgeNames[i]));
    // Probe which color classes pass 100% cleanly on the current body so clean waves run first.
    const cleanWaves: string[][] = [];
    const partialWaves: string[][] = [];
    for (const w of rawWaves) {
      if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
        partialWaves.push(w);
        continue;
      }
      const resolved = resolveWaveOnCurrentMesh(w, curMesh, edgeFilter);
      if (resolved.length > 0 && ctx.tryExtraNodeSlice(makeNode(curNodeIdx, curSide, resolved)).ok) {
        cleanWaves.push(w);
      } else {
        partialWaves.push(w);
      }
    }

    const orderedWaves = [...cleanWaves, ...partialWaves];
    for (const wave of orderedWaves) {
      if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
        skippedCount += wave.length;
        continue;
      }
      const resolved = resolveWaveOnCurrentMesh(wave, curMesh, edgeFilter);
      if (resolved.length === 0) {
        skippedCount += wave.length;
        continue;
      }
      if (commitBatch(resolved)) {
        skippedCount += Math.max(0, wave.length - resolved.length);
        continue;
      }
      // If a non-adjacent wave failed (e.g. one edge has 0.05 mm clearance), isolate passing edges.
      if (resolved.length <= MAX_SINGLE_EDGE_PROBES) {
        const passingEdges: string[] = [];
        let waveSkipped = 0;
        for (const eName of resolved) {
          if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
            waveSkipped++;
            continue;
          }
          const p = ctx.tryExtraNodeSlice(makeNode(curNodeIdx, curSide, [eName]));
          if (p.ok) {
            passingEdges.push(eName);
          } else {
            waveSkipped++;
            if (!firstSkipError) firstSkipError = p.errorMessage;
          }
        }
        if (passingEdges.length > 0) {
          if (!commitBatch(passingEdges)) {
            for (const eName of passingEdges) {
              const singleResolved = resolveWaveOnCurrentMesh([eName], curMesh, edgeFilter);
              if (!commitBatch(singleResolved)) waveSkipped++;
            }
          }
        }
        skippedCount += waveSkipped + Math.max(0, wave.length - resolved.length);
      } else {
        skippedCount += wave.length;
        if (!firstSkipError && fc.error) firstSkipError = fc.error;
      }
    }
  }

  return {
    committed: appliedCount > 0,
    nodeIdx: curNodeIdx,
    appliedCount,
    skippedCount,
    ...(firstSkipError ? { firstSkipError } : {}),
  };
}
