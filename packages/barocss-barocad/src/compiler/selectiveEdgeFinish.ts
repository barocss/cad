import { nowMs } from '../sharedHelpers.js';
/**
 * Connected-component and independent-set wave fallback for semantic edge filters
 * (`edges=concave | convex | top | bottom | vertical | outer | junction | all`)
 * when an all-at-once fillet or chamfer hits a local vertex-blend or narrow-span limit.
 */
import type { ModelNode, Side } from '@barocss/cad-model/doc';
import type { DisplayMesh } from '@barocss/cad-model/engine';
import { recordSkippedBlend } from './blendReporting.js';
import { filterTargetEdges } from './edgeFilterClassification.js';
import type { BarocadEdgeFilter, SliceEvaluatorContext } from './types.js';

type Pt3 = readonly [number, number, number];

const ENDPOINT_MATCH_TOL_SQ = 1e-6; // (1e-3 mm)^2
const MAX_SUBDIVIDE_COMP_EDGES = 64;
const MAX_SINGLE_EDGE_PROBES = 16;
const FALLBACK_TIME_BUDGET_MS = 8_000;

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


/**
 * Certifies constant-radius fillet edges that mathematically cannot fit on their incident faces:
 * when a straight non-boundary edge joins two perpendicular planar faces (|n_a · n_b| <= 0.02),
 * the rolling-ball 90° trim rail on F_a lies at exact distance R along ±n_b (and on F_b at R along ±n_a).
 * By L1 support projection, max_{p,q in F_a} |(p - q) · n_b| <= |nb_x|*dx_a + |nb_y|*dy_a + |nb_z|*dz_a.
 * If this upper bound is strictly below R - 1e-3 mm, the trim rail falls outside the face ([RADIUS_EXCEEDS_FACE]).
 */
export function findCertifiedInfeasiblePerpPlanarFilletEdges(
  mesh: DisplayMesh,
  edgeNames: readonly string[],
  radius: number,
): Set<string> {
  const out = new Set<string>();
  if (!(Number.isFinite(radius) && radius > 1e-3) || edgeNames.length === 0) return out;
  const faces = mesh.faces;
  const edges = mesh.edges;
  const pos = mesh.positions;
  const fov = mesh.faceOfVertex;
  if (!faces?.length || !edges?.length || !pos?.length || !fov?.length) return out;

  const fCount = faces.length;
  const minX = new Float64Array(fCount).fill(Infinity);
  const minY = new Float64Array(fCount).fill(Infinity);
  const minZ = new Float64Array(fCount).fill(Infinity);
  const maxX = new Float64Array(fCount).fill(-Infinity);
  const maxY = new Float64Array(fCount).fill(-Infinity);
  const maxZ = new Float64Array(fCount).fill(-Infinity);

  const vCount = Math.min(Math.floor(pos.length / 3), fov.length);
  for (let v = 0; v < vCount; v++) {
    const fi = fov[v];
    if (fi < 0 || fi >= fCount) continue;
    const x = pos[v * 3];
    const y = pos[v * 3 + 1];
    const z = pos[v * 3 + 2];
    if (x < minX[fi]) minX[fi] = x;
    if (x > maxX[fi]) maxX[fi] = x;
    if (y < minY[fi]) minY[fi] = y;
    if (y > maxY[fi]) maxY[fi] = y;
    if (z < minZ[fi]) minZ[fi] = z;
    if (z > maxZ[fi]) maxZ[fi] = z;
  }

  const wanted = new Set(edgeNames);
  const threshold = radius - 1e-3;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!e || e.boundary || !e.straight || !e.names?.length) continue;
    const primary = e.names[0];
    if (!primary || !wanted.has(primary)) continue;
    const faIdx = e.faces?.[0] ?? -1;
    const fbIdx = e.faces?.[1] ?? -1;
    if (faIdx < 0 || faIdx >= fCount || fbIdx < 0 || fbIdx >= fCount || faIdx === fbIdx) continue;
    const fa = faces[faIdx];
    const fb = faces[fbIdx];
    if (fa?.kind !== 'plane' || fb?.kind !== 'plane' || !fa.normal || !fb.normal) continue;
    const na = fa.normal;
    const nb = fb.normal;
    const dot = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2];
    if (Math.abs(dot) > 0.02) continue;
    const dxA = maxX[faIdx] - minX[faIdx];
    const dyA = maxY[faIdx] - minY[faIdx];
    const dzA = maxZ[faIdx] - minZ[faIdx];
    const dxB = maxX[fbIdx] - minX[fbIdx];
    const dyB = maxY[fbIdx] - minY[fbIdx];
    const dzB = maxZ[fbIdx] - minZ[fbIdx];
    if (!(dxA >= 0 && dxB >= 0)) continue;
    const spanA = Math.abs(nb[0]) * dxA + Math.abs(nb[1]) * dyA + Math.abs(nb[2]) * dzA;
    const spanB = Math.abs(na[0]) * dxB + Math.abs(na[1]) * dyB + Math.abs(na[2]) * dzB;
    if (spanA < threshold || spanB < threshold) {
      for (const nm of e.names) {
        if (wanted.has(nm)) out.add(nm);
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

interface CachedSelectiveFinishPlan {
  readonly winningOriginalBatches: readonly (readonly number[])[];
  readonly skippedCount: number;
  readonly firstSkipError?: string;
}

const SELECTIVE_FINISH_PLAN_LRU = new Map<string, CachedSelectiveFinishPlan>();
const MAX_SELECTIVE_FINISH_PLAN_ENTRIES = 128;
const SINGULAR_INFEASIBLE_EDGE_RE =
  /\[(?:RADIUS_EXCEEDS_FACE|CHAMFER_EXCEEDS_FACE|TANGENT_FACES)\]\s+edge\s+([^\s:]+)(?:\s+on\s+face|:)/i;

function computeSelectivePlanCacheKey(
  mesh: DisplayMesh,
  edgeCount: number,
  edgeFilter: BarocadEdgeFilter,
  sampleNode: ModelNode,
  paramEnv: Readonly<Record<string, number>>,
): string {
  const pos = mesh.positions;
  const minX = mesh.bounds?.min[0] ?? 0;
  const minY = mesh.bounds?.min[1] ?? 0;
  const minZ = mesh.bounds?.min[2] ?? 0;
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  let h1 = 0x811c9dc5;
  let h2 = (0x01000193 ^ pos.length) >>> 0;
  const step = Math.max(3, Math.floor(pos.length / 768) * 3);
  for (let i = 0; i + 2 < pos.length; i += step) {
    const rx = Math.round((pos[i] - minX) * 1e6);
    const ry = Math.round((pos[i + 1] - minY) * 1e6);
    const rz = Math.round((pos[i + 2] - minZ) * 1e6);
    f64[0] = rx;
    h1 = Math.imul(h1 ^ u32[0], 0x01000193);
    f64[0] = ry;
    h1 = Math.imul(h1 ^ u32[0], 0x01000193);
    f64[0] = rz;
    h2 = Math.imul(h2 ^ u32[0], 0x01000193);
  }
  const nodeCopy: Record<string, unknown> = { ...(sampleNode as Record<string, unknown>) };
  delete nodeCopy.parent;
  delete nodeCopy.edges;
  delete nodeCopy.id;
  return `${pos.length}:${mesh.indices.length}:${mesh.edges.length}:${edgeCount}:${edgeFilter}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}:${JSON.stringify(nodeCopy)}:${JSON.stringify(paramEnv)}`;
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
  const planKey = computeSelectivePlanCacheKey(
    initialMesh,
    edgeNames.length,
    edgeFilter,
    makeNode(initialNodeIdx, initialSide, []),
    ctx.paramEnv,
  );
  const cachedPlan = SELECTIVE_FINISH_PLAN_LRU.get(planKey);
  if (cachedPlan) {
    SELECTIVE_FINISH_PLAN_LRU.delete(planKey);
    SELECTIVE_FINISH_PLAN_LRU.set(planKey, cachedPlan);
    if (cachedPlan.winningOriginalBatches.length === 0) {
      return {
        committed: false,
        nodeIdx: initialNodeIdx,
        appliedCount: 0,
        skippedCount: edgeNames.length,
        ...(cachedPlan.firstSkipError ? { firstSkipError: cachedPlan.firstSkipError } : {}),
      };
    }
    let replayIdx = initialNodeIdx;
    let replaySide: Side = initialSide;
    let replayMesh: DisplayMesh = initialMesh;
    let replayApplied = 0;
    let replayOk = true;
    for (const origIdxs of cachedPlan.winningOriginalBatches) {
      const origWaveNames = origIdxs.map((idx) => edgeNames[idx]).filter((n): n is string => Boolean(n));
      const resolved = replayApplied === 0 ? origWaveNames : resolveWaveOnCurrentMesh(origWaveNames, replayMesh, edgeFilter);
      if (resolved.length === 0) {
        replayOk = false;
        break;
      }
      const node = makeNode(replayIdx, replaySide, resolved);
      const probe = ctx.tryExtraNodeSlice(node);
      if (!probe.ok) {
        replayOk = false;
        break;
      }
      replayIdx = ctx.pushNode(node);
      replaySide = 'solid';
      replayApplied += resolved.length;
      replayMesh = probe.body.mesh;
    }
    if (replayOk && replayApplied > 0) {
      return {
        committed: true,
        nodeIdx: replayIdx,
        appliedCount: replayApplied,
        skippedCount: Math.max(0, edgeNames.length - replayApplied),
        ...(cachedPlan.firstSkipError ? { firstSkipError: cachedPlan.firstSkipError } : {}),
      };
    }
  }

  const startMs = nowMs();
  let budgetExceeded = false;
  let curNodeIdx = initialNodeIdx;
  let curSide: Side = initialSide;
  let curMesh: DisplayMesh = initialMesh;
  let appliedCount = 0;
  let skippedCount = 0;
  let firstSkipError: string | undefined;
  const origIndexByName = new Map<string, number>();
  for (let i = 0; i < edgeNames.length; i++) origIndexByName.set(edgeNames[i], i);
  const winningOriginalBatches: number[][] = [];
  const sampleForRadius = makeNode(initialNodeIdx, initialSide, []) as { readonly kind?: string; readonly radius?: unknown; readonly radii?: unknown };
  const constFilletRadius = sampleForRadius.kind === 'fillet' && !sampleForRadius.radii && typeof sampleForRadius.radius === 'number'
    ? sampleForRadius.radius
    : 0;
  const infeasibleEdges = constFilletRadius > 0
    ? findCertifiedInfeasiblePerpPlanarFilletEdges(initialMesh, edgeNames, constFilletRadius)
    : new Set<string>();

  const noteFailure = (errMsg: string): void => {
    if (!firstSkipError && errMsg) firstSkipError = errMsg;
    const m = SINGULAR_INFEASIBLE_EDGE_RE.exec(errMsg);
    if (m && m[1]) infeasibleEdges.add(m[1].trim());
  };

  const commitBatch = (edges: string[], origNamesForPlan?: readonly string[]): boolean => {
    if (edges.length === 0) return false;
    const node = makeNode(curNodeIdx, curSide, edges);
    const probe = ctx.tryExtraNodeSlice(node);
    if (!probe.ok) {
      noteFailure(probe.errorMessage);
      return false;
    }
    curNodeIdx = ctx.pushNode(node);
    curSide = 'solid';
    appliedCount += edges.length;
    curMesh = probe.body.mesh;
    const planNames = origNamesForPlan ?? edges;
    const idxs = planNames.map((nm) => origIndexByName.get(nm)).filter((v): v is number => v !== undefined);
    if (idxs.length === edges.length) winningOriginalBatches.push(idxs);
    return true;
  };

  const endpoints = extractSelectedEdgeEndpoints(initialMesh, edgeNames);
  const adj = buildAdjacency(edgeNames, endpoints);
  const comps = connectedComponents(edgeNames, adj);

  const passingComps: string[][] = [];
  const failingComps: { readonly indices: number[]; readonly names: string[]; readonly error: string }[] = [];

  for (const compIdx of comps) {
    const compNames = compIdx.map((i) => edgeNames[i]);
    const viableCompIndices = compIdx.filter((i) => !infeasibleEdges.has(edgeNames[i]));
    if (viableCompIndices.length === 0) {
      skippedCount += compNames.length;
      continue;
    }
    if (viableCompIndices.length < compNames.length) {
      skippedCount += compNames.length - viableCompIndices.length;
      const viableNames = viableCompIndices.map((i) => edgeNames[i]);
      if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
        budgetExceeded = true;
        skippedCount += viableNames.length;
        continue;
      }
      const probe = ctx.tryExtraNodeSlice(makeNode(curNodeIdx, curSide, viableNames));
      if (probe.ok) {
        passingComps.push(viableNames);
      } else {
        noteFailure(probe.errorMessage);
        failingComps.push({ indices: viableCompIndices, names: viableNames, error: probe.errorMessage });
      }
      continue;
    }
    if (comps.length === 1) {
      failingComps.push({ indices: compIdx, names: compNames, error: '' });
      continue;
    }
    if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
      budgetExceeded = true;
      skippedCount += compNames.length;
      continue;
    }
    const probe = ctx.tryExtraNodeSlice(makeNode(curNodeIdx, curSide, compNames));
    if (probe.ok) {
      passingComps.push(compNames);
    } else {
      noteFailure(probe.errorMessage);
      failingComps.push({ indices: compIdx, names: compNames, error: probe.errorMessage });
    }
  }

  // Phase A: commit all whole passing components (preferably in one compact node).
  if (passingComps.length > 0) {
    const merged = passingComps.flat();
    if (!commitBatch(merged, merged)) {
      for (const compNames of passingComps) {
        if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
          budgetExceeded = true;
          skippedCount += compNames.length;
          continue;
        }
        const resolved = resolveWaveOnCurrentMesh(compNames, curMesh, edgeFilter);
        if (!commitBatch(resolved, compNames)) {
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
      if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) budgetExceeded = true;
      skippedCount += fc.names.length;
      if (!firstSkipError && fc.error) firstSkipError = fc.error;
      continue;
    }

    const rawWaves = colorIndependentWaves(fc.indices, adj).map((idxs) => idxs.map((i) => edgeNames[i]));
    // Probe which color classes pass 100% cleanly on the current body so clean waves run first.
    const probedAtNodeIdx = curNodeIdx;
    const cleanWaves: { readonly orig: string[]; readonly resolved: string[] }[] = [];
    const partialWaves: { readonly orig: string[]; readonly alreadyFailedAtProbedIdx: boolean }[] = [];
    for (const w of rawWaves) {
      if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
        budgetExceeded = true;
        partialWaves.push({ orig: w, alreadyFailedAtProbedIdx: false });
        continue;
      }
      const resolved = resolveWaveOnCurrentMesh(w, curMesh, edgeFilter).filter((nm) => !infeasibleEdges.has(nm));
      if (resolved.length === 0) {
        skippedCount += w.length;
        continue;
      }
      const waveProbe = ctx.tryExtraNodeSlice(makeNode(curNodeIdx, curSide, resolved));
      if (waveProbe.ok) {
        cleanWaves.push({ orig: w, resolved });
      } else {
        noteFailure(waveProbe.errorMessage);
        partialWaves.push({ orig: w, alreadyFailedAtProbedIdx: true });
      }
    }

    for (const cw of cleanWaves) {
      if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
        budgetExceeded = true;
        skippedCount += cw.orig.length;
        continue;
      }
      const resolved = curNodeIdx === probedAtNodeIdx
        ? cw.resolved
        : resolveWaveOnCurrentMesh(cw.orig, curMesh, edgeFilter).filter((nm) => !infeasibleEdges.has(nm));
      if (resolved.length === 0) {
        skippedCount += cw.orig.length;
        continue;
      }
      if (commitBatch(resolved, cw.orig)) {
        skippedCount += Math.max(0, cw.orig.length - resolved.length);
      } else {
        partialWaves.push({ orig: cw.orig, alreadyFailedAtProbedIdx: false });
      }
    }

    for (const pw of partialWaves) {
      const wave = pw.orig;
      if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
        budgetExceeded = true;
        skippedCount += wave.length;
        continue;
      }
      const resolved = resolveWaveOnCurrentMesh(wave, curMesh, edgeFilter).filter((nm) => !infeasibleEdges.has(nm));
      if (resolved.length === 0) {
        skippedCount += wave.length;
        continue;
      }
      if (!(pw.alreadyFailedAtProbedIdx && curNodeIdx === probedAtNodeIdx)) {
        if (commitBatch(resolved, wave)) {
          skippedCount += Math.max(0, wave.length - resolved.length);
          continue;
        }
      }
      // If a non-adjacent wave failed (e.g. one edge has 0.05 mm clearance), isolate passing edges.
      if (resolved.length <= MAX_SINGLE_EDGE_PROBES) {
        const passingEdges: string[] = [];
        let waveSkipped = 0;
        for (const eName of resolved) {
          if (infeasibleEdges.has(eName)) {
            waveSkipped++;
            continue;
          }
          if (nowMs() - startMs > FALLBACK_TIME_BUDGET_MS) {
            budgetExceeded = true;
            waveSkipped++;
            continue;
          }
          const p = ctx.tryExtraNodeSlice(makeNode(curNodeIdx, curSide, [eName]));
          if (p.ok) {
            passingEdges.push(eName);
          } else {
            infeasibleEdges.add(eName);
            noteFailure(p.errorMessage);
            waveSkipped++;
          }
        }
        if (passingEdges.length > 0) {
          if (!commitBatch(passingEdges)) {
            for (const eName of passingEdges) {
              const singleResolved = resolveWaveOnCurrentMesh([eName], curMesh, edgeFilter);
              if (!commitBatch(singleResolved, [eName])) waveSkipped++;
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

  if (!budgetExceeded && (appliedCount === 0 || winningOriginalBatches.reduce((s, b) => s + b.length, 0) === appliedCount)) {
    if (SELECTIVE_FINISH_PLAN_LRU.has(planKey)) SELECTIVE_FINISH_PLAN_LRU.delete(planKey);
    SELECTIVE_FINISH_PLAN_LRU.set(planKey, {
      winningOriginalBatches,
      skippedCount,
      ...(firstSkipError ? { firstSkipError } : {}),
    });
    while (SELECTIVE_FINISH_PLAN_LRU.size > MAX_SELECTIVE_FINISH_PLAN_ENTRIES) {
      const oldest = SELECTIVE_FINISH_PLAN_LRU.keys().next().value;
      if (oldest === undefined) break;
      SELECTIVE_FINISH_PLAN_LRU.delete(oldest);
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

export interface ExecuteEdgeFinishBatchInput {
  readonly ctx: SliceEvaluatorContext;
  readonly lineNo: number;
  readonly op: 'fillet' | 'chamfer';
  readonly targetId: string;
  readonly val: number;
  readonly hasRadii: boolean;
  readonly batchEdges: readonly string[];
  readonly explicitEdgeKeys: boolean;
  readonly isPrecision: boolean;
  readonly isStrictG2: boolean;
  readonly edgeFilter: BarocadEdgeFilter;
  readonly shellThickness: number | undefined;
  readonly mesh: DisplayMesh;
  readonly curNodeIdx: number;
  readonly curSide: Side;
  readonly makeEdgeNode: (parentNodeIdx: number, parentSide: Side, edges: string[]) => ModelNode;
}

export function executeEdgeFinishBatch(
  inp: ExecuteEdgeFinishBatchInput,
): { readonly committed: boolean; readonly nodeIdx: number; readonly side: Side } {
  const {
    ctx, lineNo, op, targetId, val, hasRadii, batchEdges,
    explicitEdgeKeys, isPrecision, isStrictG2, edgeFilter,
    shellThickness, mesh, curNodeIdx, curSide, makeEdgeNode,
  } = inp;
  let activeEdges = [...batchEdges];
  let edgeNode = makeEdgeNode(curNodeIdx, curSide, activeEdges);
  const preInfeasible = (
    !explicitEdgeKeys
    && !isPrecision
    && op === 'fillet'
    && !hasRadii
    && activeEdges.length > 16
  )
    ? findCertifiedInfeasiblePerpPlanarFilletEdges(mesh, activeEdges, val)
    : undefined;
  let tryRes = preInfeasible && preInfeasible.size > 0
    ? (preInfeasible.size === activeEdges.length
        ? ctx.tryExtraNodeSlice(makeEdgeNode(curNodeIdx, curSide, [[...preInfeasible][0]]))
        : ({ ok: false as const, errorMessage: '' }))
    : ctx.tryExtraNodeSlice(edgeNode);
  if (!tryRes.ok && !explicitEdgeKeys && !isPrecision && (edgeFilter === 'all' || edgeFilter === 'outer' || edgeFilter === 'vertical')) {
    let stripped = 0;
    while (!tryRes.ok && /\[TANGENT_FACES\]/i.test(tryRes.errorMessage) && activeEdges.length > 0 && stripped < batchEdges.length) {
      const tm = tryRes.errorMessage.match(/\[TANGENT_FACES\]\s+edge\s+([^\s:]+):/i);
      if (!tm) break;
      const badKey = tm[1].trim();
      const nextEdges = activeEdges.filter((e) => e !== badKey);
      if (nextEdges.length === activeEdges.length) break;
      activeEdges = nextEdges;
      stripped++;
      if (activeEdges.length === 0) break;
      edgeNode = makeEdgeNode(curNodeIdx, curSide, activeEdges);
      tryRes = ctx.tryExtraNodeSlice(edgeNode);
    }
  }
  const efLabel = explicitEdgeKeys ? 'explicit' : edgeFilter;
  if (activeEdges.length === 0) {
    const msg = `edges=${edgeFilter} matched only tangent seam edges`;
    recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter: efLabel, status: 'skipped', appliedCount: 0, skippedCount: batchEdges.length, totalCount: batchEdges.length, reason: msg, shellThickness });
    ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${msg})`);
    return { committed: false, nodeIdx: curNodeIdx, side: curSide };
  }
  if (tryRes.ok) {
    return { committed: true, nodeIdx: ctx.pushNode(edgeNode), side: 'solid' };
  }
  if (isStrictG2) {
    throw new Error(`fillet G2 failed on "${targetId}": ${tryRes.errorMessage}`);
  }
  if (
    !explicitEdgeKeys
    && activeEdges.length > 1
    && !(op === 'fillet' && edgeFilter === 'all' && /\[RADIUS_EXCEEDS_FACE\]/.test(tryRes.errorMessage))
  ) {
    const fallback = applySelectiveEdgeFinishFallback(
      ctx,
      curNodeIdx,
      curSide,
      mesh,
      activeEdges,
      edgeFilter,
      makeEdgeNode,
    );
    if (fallback.committed) {
      if (fallback.skippedCount > 0) {
        const detail = fallback.firstSkipError ?? tryRes.errorMessage;
        const shHint = recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter, status: 'partial', appliedCount: fallback.appliedCount, skippedCount: fallback.skippedCount, totalCount: activeEdges.length, reason: detail, shellThickness });
        ctx.warnings.push(`Line ${lineNo}: partially applied ${op} on "${targetId}" (${fallback.appliedCount}/${activeEdges.length} edges; skipped ${fallback.skippedCount}: ${detail}${shHint})`);
      }
      return { committed: true, nodeIdx: fallback.nodeIdx, side: 'solid' };
    }
    let reasonMsg = tryRes.errorMessage || fallback.firstSkipError || '';
    if (!reasonMsg && preInfeasible && preInfeasible.size > 0) {
      const sampleFail = ctx.tryExtraNodeSlice(makeEdgeNode(curNodeIdx, curSide, [[...preInfeasible][0]]));
      if (!sampleFail.ok) reasonMsg = sampleFail.errorMessage;
    }
    const shHint = recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter, status: 'skipped', appliedCount: 0, skippedCount: activeEdges.length, totalCount: activeEdges.length, reason: reasonMsg, shellThickness });
    ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${reasonMsg}${shHint})`);
    return { committed: false, nodeIdx: curNodeIdx, side: curSide };
  }
  const shHint = recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter: efLabel, status: 'skipped', appliedCount: 0, skippedCount: activeEdges.length, totalCount: activeEdges.length, reason: tryRes.errorMessage, shellThickness });
  ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${tryRes.errorMessage}${shHint})`);
  return { committed: false, nodeIdx: curNodeIdx, side: curSide };
}
