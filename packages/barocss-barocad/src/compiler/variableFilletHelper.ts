/**
 * Variable-radius `fillet <targetId> r1=<e> r2=<e> [edges=...]` parsing,
 * open-chain endpoint extraction, and decompiler formatting helpers.
 */
import type { DisplayEdge, DisplayMesh } from '@barocss/cad-model/engine';
import { evalLengthExpr } from './parseHelpers.js';

export type FilletRadiusSpec =
  | { readonly mode: 'uniform'; readonly radius: number }
  | { readonly mode: 'variable'; readonly r1: number; readonly r2: number; readonly radius: number };

export interface FilletRadiusStation {
  readonly at: [number, number, number];
  readonly radius: number;
  readonly atEnd: true;
}

export interface VariableFilletBatch {
  readonly edges: string[];
  readonly radii: FilletRadiusStation[];
}

export type VariableFilletBatchResult =
  | { readonly ok: true; readonly batches: VariableFilletBatch[] }
  | { readonly ok: false; readonly reason: string };

const ENDPOINT_WELD_TOL_MM = 1e-5;
const ENDPOINT_WELD_TOL_SQ = ENDPOINT_WELD_TOL_MM * ENDPOINT_WELD_TOL_MM;

function filletEndpointDistSq3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Strictly parses fillet radius arguments (`r=`/`radius=` OR paired `r1=`/`r2=`).
 * Rejects conflicting (`r` + `r1`/`r2`), half-specified (`r1` without `r2` or vice versa),
 * missing, non-finite, zero, or negative radius expressions.
 */
export function parseFilletRadiusSpec(
  kv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, number>>,
): FilletRadiusSpec {
  const hasUniform = kv.r !== undefined || kv.radius !== undefined;
  const hasR1 = kv.r1 !== undefined;
  const hasR2 = kv.r2 !== undefined;

  if (hasUniform && (hasR1 || hasR2)) {
    throw new Error('fillet cannot combine r=/radius= with variable-radius r1=/r2=');
  }
  if (hasR1 !== hasR2) {
    throw new Error('fillet variable radius requires both r1= and r2=');
  }
  if (hasR1 && hasR2) {
    const r1 = evalLengthExpr(kv.r1, env, 'fillet r1');
    const r2 = evalLengthExpr(kv.r2, env, 'fillet r2');
    if (!Number.isFinite(r1) || r1 <= 0) {
      throw new Error(`fillet requires positive finite r1 (got "${kv.r1}")`);
    }
    if (!Number.isFinite(r2) || r2 <= 0) {
      throw new Error(`fillet requires positive finite r2 (got "${kv.r2}")`);
    }
    return { mode: 'variable', r1, r2, radius: r1 };
  }
  const r = evalLengthExpr(kv.r ?? kv.radius ?? '', env, 'fillet r');
  if (!Number.isFinite(r) || r <= 0) {
    throw new Error('fillet requires positive r');
  }
  return { mode: 'uniform', radius: r };
}

function findOrAddCluster(
  clusterPts: [number, number, number][],
  pt: readonly [number, number, number],
): number {
  for (let i = 0; i < clusterPts.length; i++) {
    if (filletEndpointDistSq3(clusterPts[i], pt) <= ENDPOINT_WELD_TOL_SQ) return i;
  }
  clusterPts.push([pt[0], pt[1], pt[2]]);
  return clusterPts.length - 1;
}

/**
 * Resolves `edgeNames` against `mesh.edges`, partitions connected edge components
 * using exact Euclidean distance matching (never single-cell coordinate hashing),
 * and extracts the ordered `[start, end]` points for each open chain component.
 */
export function buildVariableFilletBatches(
  mesh: DisplayMesh,
  edgeNames: readonly string[],
  r1: number,
  r2: number,
): VariableFilletBatchResult {
  const wanted = new Set(edgeNames);
  const matched: DisplayEdge[] = [];
  for (const edge of mesh.edges) {
    if (edge.names.some((name) => wanted.has(name))) {
      matched.push(edge);
    }
  }
  if (matched.length === 0) {
    return { ok: false, reason: 'variable-radius fillet matched 0 display edges on target body' };
  }

  // Build vertex clusters across matched edge endpoints using exact pairwise Euclidean distance.
  const clusterPts: [number, number, number][] = [];
  const edgeVerts: [number, number][] = matched.map((edge) => [
    findOrAddCluster(clusterPts, edge.a),
    findOrAddCluster(clusterPts, edge.b),
  ]);

  // Group matched edges into connected components by shared vertex cluster.
  const adj = new Map<number, number[]>();
  for (let ei = 0; ei < edgeVerts.length; ei++) {
    const [va, vb] = edgeVerts[ei];
    let listA = adj.get(va);
    if (!listA) { listA = []; adj.set(va, listA); }
    listA.push(ei);
    if (vb !== va) {
      let listB = adj.get(vb);
      if (!listB) { listB = []; adj.set(vb, listB); }
      listB.push(ei);
    }
  }

  const visitedEdges = new Uint8Array(matched.length);
  const batches: VariableFilletBatch[] = [];

  for (let startEdge = 0; startEdge < matched.length; startEdge++) {
    if (visitedEdges[startEdge]) continue;
    const compEdges: number[] = [];
    const compVerts = new Map<number, number>();
    const stack: number[] = [startEdge];
    visitedEdges[startEdge] = 1;

    while (stack.length > 0) {
      const ei = stack.pop()!;
      compEdges.push(ei);
      const [va, vb] = edgeVerts[ei];
      compVerts.set(va, (compVerts.get(va) ?? 0) + 1);
      compVerts.set(vb, (compVerts.get(vb) ?? 0) + 1);
      if (va === vb) {
        return {
          ok: false,
          reason: 'variable-radius fillet r1=/r2= requires an open edge or chain (closed loop edges have no distinct endpoints)',
        };
      }
      for (const nextEi of adj.get(va) ?? []) {
        if (!visitedEdges[nextEi]) { visitedEdges[nextEi] = 1; stack.push(nextEi); }
      }
      for (const nextEi of adj.get(vb) ?? []) {
        if (!visitedEdges[nextEi]) { visitedEdges[nextEi] = 1; stack.push(nextEi); }
      }
    }

    const looseVerts: number[] = [];
    for (const [vid, deg] of compVerts) {
      if (deg === 1) {
        looseVerts.push(vid);
      } else if (deg > 2) {
        return {
          ok: false,
          reason: 'variable-radius fillet r1=/r2= requires non-branching open edge chains (found junction vertex with degree > 2)',
        };
      }
    }
    if (looseVerts.length !== 2) {
      return {
        ok: false,
        reason: 'variable-radius fillet r1=/r2= requires an open edge or chain with exactly two distinct endpoints',
      };
    }

    // Preserve deterministic start-to-end ordering matching the first matched edge's `a` endpoint.
    const firstPt = matched[compEdges[0]].a;
    const p0 = clusterPts[looseVerts[0]];
    const p1 = clusterPts[looseVerts[1]];
    const [endA, endB] = filletEndpointDistSq3(p0, firstPt) <= filletEndpointDistSq3(p1, firstPt) ? [p0, p1] : [p1, p0];

    const names: string[] = [];
    const seenName = new Set<string>();
    for (const ei of compEdges) {
      for (const name of matched[ei].names) {
        if (wanted.has(name) && !seenName.has(name)) {
          seenName.add(name);
          names.push(name);
        }
      }
    }

    batches.push({
      edges: names,
      radii: [
        { at: [endA[0], endA[1], endA[2]], radius: r1, atEnd: true },
        { at: [endB[0], endB[1], endB[2]], radius: r2, atEnd: true },
      ],
    });
  }

  return { ok: true, batches };
}

/**
 * Formats the radius clause for a decompiled `fillet` node, preserving
 * variable-radius `r1=<n> r2=<n>` endpoints instead of collapsing to `r=`.
 */
export function formatDecompiledFilletRadius(
  radii: readonly { readonly radius: unknown }[] | undefined,
  radius: unknown,
  numDimFn: (dim: never, params: Record<string, number>, fallback?: number) => number,
  params: Record<string, number>,
  fmtNumFn: (v: number) => string,
): string {
  if (Array.isArray(radii) && radii.length === 2) {
    const r1 = numDimFn(radii[0].radius as never, params, 1);
    const r2 = numDimFn(radii[1].radius as never, params, 1);
    return `r1=${fmtNumFn(r1)} r2=${fmtNumFn(r2)}`;
  }
  const r = numDimFn(radius as never, params, 1);
  return `r=${fmtNumFn(r)}`;
}
