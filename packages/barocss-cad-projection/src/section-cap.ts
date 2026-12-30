/**
 * Watertight half-space mesh clipping with solid multi-loop section capping and
 * per-vertex `faceOfVertex` preservation for CPU section cutaway rendering.
 */

export interface SectionClipPlaneInput {
  /** Half-space inward normal: points with `dot(normal, p) >= offset` are kept. */
  readonly normal: readonly [number, number, number];
  /** Signed plane offset along `normal`. */
  readonly offset: number;
  /** Optional face index assigned to generated section cap vertices (defaults to `maxExistingFace + 1`). */
  readonly capFaceIndex?: number;
}

export interface SectionClippableMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly normals?: ArrayLike<number> | null;
  readonly faceOfVertex?: ArrayLike<number> | null;
  readonly edgeLines?: ArrayLike<number> | null;
}

export interface SectionCapGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly boundaryLines: Float32Array;
  readonly loopCount: number;
  readonly triangleCount: number;
}

export interface SectionClippedMeshResult {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly normals?: Float32Array;
  readonly faceOfVertex: Int32Array;
  readonly edgeLines?: Float32Array;
  readonly capFaceIndex: number;
  readonly cap: SectionCapGeometry;
}

interface ClipVert {
  p: [number, number, number];
  n: [number, number, number] | null;
  f: number;
}

interface Pt2 {
  u: number;
  v: number;
}

interface RawSeg2D {
  readonly au: number;
  readonly av: number;
  readonly bu: number;
  readonly bv: number;
}

interface WeldedGraph2D {
  readonly points: Pt2[];
  readonly edges: { a: number; b: number; count: number }[];
  readonly unbalanced: number;
  readonly tol: number;
}

/**
 * Order-independent transitive 9-neighbor spatial welder using Disjoint-Set Union-Find.
 * Unlike greedy nearest-neighbor insertion, identical coordinates always map to the same
 * cluster regardless of triangle emission order or closely spaced micro-facets (e.g. small
 * revolved axis pinholes sliced by a section plane).
 */
function weldCutSegments2D(rawSegs: readonly RawSeg2D[], tol: number): WeldedGraph2D {
  const m = rawSegs.length;
  if (m === 0) return { points: [], edges: [], unbalanced: 0, tol };
  const safeTol = Number.isFinite(tol) && tol > 1e-12 ? tol : 1e-6;
  const invCell = 1 / safeTol;
  const tolSq = safeTol * safeTol;
  const nEndpoints = m * 2;
  const eu = new Float64Array(nEndpoints);
  const ev = new Float64Array(nEndpoints);
  const parent = new Int32Array(nEndpoints);
  for (let i = 0; i < m; i++) {
    const s = rawSegs[i];
    const ia = i * 2;
    const ib = ia + 1;
    eu[ia] = s.au;
    ev[ia] = s.av;
    eu[ib] = s.bu;
    ev[ib] = s.bv;
    parent[ia] = ia;
    parent[ib] = ib;
  }

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };

  // 9-neighbor spatial grid to find every pair of endpoints within `safeTol`.
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < nEndpoints; i++) {
    const u = eu[i];
    const v = ev[i];
    const cx = Math.floor(u * invCell);
    const cy = Math.floor(v * invCell);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = buckets.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const j = list[k];
          const du = eu[j] - u;
          const dv = ev[j] - v;
          if (du * du + dv * dv <= tolSq) {
            union(i, j);
          }
        }
      }
    }
    const key = `${cx},${cy}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
    }
    bucket.push(i);
  }

  // Assign canonical cluster IDs and cluster centroids.
  const rootToCluster = new Map<number, number>();
  const sumU: number[] = [];
  const sumV: number[] = [];
  const counts: number[] = [];
  const clusterOf = new Int32Array(nEndpoints);
  for (let i = 0; i < nEndpoints; i++) {
    const r = find(i);
    let cid = rootToCluster.get(r);
    if (cid === undefined) {
      cid = sumU.length;
      rootToCluster.set(r, cid);
      sumU.push(0);
      sumV.push(0);
      counts.push(0);
    }
    sumU[cid] += eu[i];
    sumV[cid] += ev[i];
    counts[cid] += 1;
    clusterOf[i] = cid;
  }
  const points: Pt2[] = new Array<Pt2>(sumU.length);
  for (let cid = 0; cid < sumU.length; cid++) {
    const inv = 1 / counts[cid];
    points[cid] = { u: sumU[cid] * inv, v: sumV[cid] * inv };
  }

  // Cancel opposite coincident edges (e.g. from dropped coplanar faces) and count degree imbalance.
  const edgeCounts = new Map<string, { a: number; b: number; count: number }>();
  for (let i = 0; i < m; i++) {
    const a = clusterOf[i * 2];
    const b = clusterOf[i * 2 + 1];
    if (a === b) continue;
    const revKey = `${b}->${a}`;
    const rev = edgeCounts.get(revKey);
    if (rev && rev.count > 0) {
      rev.count--;
      if (rev.count === 0) edgeCounts.delete(revKey);
      continue;
    }
    const key = `${a}->${b}`;
    const cur = edgeCounts.get(key);
    if (cur) cur.count++;
    else edgeCounts.set(key, { a, b, count: 1 });
  }

  const outDeg = new Int32Array(points.length);
  const inDeg = new Int32Array(points.length);
  const edges: { a: number; b: number; count: number }[] = [];
  for (const e of edgeCounts.values()) {
    edges.push(e);
    outDeg[e.a] += e.count;
    inDeg[e.b] += e.count;
  }
  let unbalanced = 0;
  for (let i = 0; i < points.length; i++) {
    unbalanced += Math.abs(outDeg[i] - inDeg[i]);
  }
  return { points, edges, unbalanced, tol: safeTol };
}

function normalize3(x: number, y: number, z: number, fallback: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (len > 1e-12) return [x / len, y / len, z / len];
  const fl = Math.hypot(fallback[0], fallback[1], fallback[2]);
  if (fl > 1e-12) return [fallback[0] / fl, fallback[1] / fl, fallback[2] / fl];
  return [0, 0, 1];
}

function buildPlaneBasis(capN: readonly [number, number, number]): {
  u: [number, number, number];
  v: [number, number, number];
} {
  // Choose a right-handed basis (u, v) on the cut plane such that cross(u, v) === capN.
  const ref: [number, number, number] = Math.abs(capN[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const ux = ref[1] * capN[2] - ref[2] * capN[1];
  const uy = ref[2] * capN[0] - ref[0] * capN[2];
  const uz = ref[0] * capN[1] - ref[1] * capN[0];
  const u = normalize3(ux, uy, uz, [1, 0, 0]);
  const vx = capN[1] * u[2] - capN[2] * u[1];
  const vy = capN[2] * u[0] - capN[0] * u[2];
  const vz = capN[0] * u[1] - capN[1] * u[0];
  const v = normalize3(vx, vy, vz, [0, 1, 0]);
  return { u, v };
}

function signedArea2D(loop: readonly Pt2[]): number {
  let sum = 0;
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    sum += a.u * b.v - b.u * a.v;
  }
  return sum * 0.5;
}

function cleanLoop2D(pts: readonly Pt2[], tolSq: number): Pt2[] {
  const dedup: Pt2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (dedup.length > 0) {
      const prev = dedup[dedup.length - 1];
      const du = p.u - prev.u;
      const dv = p.v - prev.v;
      if (du * du + dv * dv <= tolSq) continue;
    }
    dedup.push(p);
  }
  while (dedup.length > 1) {
    const a = dedup[0];
    const b = dedup[dedup.length - 1];
    const du = a.u - b.u;
    const dv = a.v - b.v;
    if (du * du + dv * dv <= tolSq) dedup.pop();
    else break;
  }
  if (dedup.length < 3) return [];

  // Remove strictly collinear intermediate vertices to prevent zero-area ear-clipping degeneracies.
  const cleaned: Pt2[] = [];
  const n = dedup.length;
  for (let i = 0; i < n; i++) {
    const prev = dedup[(i - 1 + n) % n];
    const curr = dedup[i];
    const next = dedup[(i + 1) % n];
    const ax = curr.u - prev.u;
    const ay = curr.v - prev.v;
    const bx = next.u - curr.u;
    const by = next.v - curr.v;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la <= 1e-12 || lb <= 1e-12) continue;
    const cross = Math.abs(ax * by - ay * bx);
    const dot = ax * bx + ay * by;
    if (cross <= 1e-9 * la * lb && dot > 0) continue;
    cleaned.push(curr);
  }
  return cleaned.length >= 3 ? cleaned : dedup;
}

function pointInPolygon2D(p: Pt2, poly: readonly Pt2[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const intersects = (a.v > p.v) !== (b.v > p.v)
      && p.u < ((b.u - a.u) * (p.v - a.v)) / (b.v - a.v) + a.u;
    if (intersects) inside = !inside;
  }
  return inside;
}

function cross2(a: Pt2, b: Pt2, c: Pt2): number {
  return (b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u);
}

function pointInTri2D(p: Pt2, a: Pt2, b: Pt2, c: Pt2, eps: number): boolean {
  const c1 = cross2(a, b, p);
  const c2 = cross2(b, c, p);
  const c3 = cross2(c, a, p);
  return c1 >= -eps && c2 >= -eps && c3 >= -eps;
}

/** Connects a CW hole into a CCW outer ring via Eberly's rightmost visible bridge. */
function bridgeHoleIntoOuter(outer: Pt2[], hole: readonly Pt2[]): Pt2[] {
  const hn = hole.length;
  let rightIdx = 0;
  for (let i = 1; i < hn; i++) {
    if (hole[i].u > hole[rightIdx].u || (hole[i].u === hole[rightIdx].u && hole[i].v > hole[rightIdx].v)) {
      rightIdx = i;
    }
  }
  const m = hole[rightIdx];

  // Cast +U ray from M against outer edges to locate closest right-side intersection I.
  const on = outer.length;
  let bestT = Infinity;
  let bestEdge = -1;
  let bestPt: Pt2 | null = null;
  for (let i = 0; i < on; i++) {
    const a = outer[i];
    const b = outer[(i + 1) % on];
    if (a.u < m.u - 1e-12 && b.u < m.u - 1e-12) continue;
    const minV = Math.min(a.v, b.v);
    const maxV = Math.max(a.v, b.v);
    if (m.v < minV - 1e-12 || m.v > maxV + 1e-12) continue;
    const dv = b.v - a.v;
    if (Math.abs(dv) <= 1e-12) {
      if (Math.abs(a.v - m.v) <= 1e-9) {
        const candU = Math.min(a.u, b.u);
        if (candU >= m.u - 1e-12 && candU - m.u < bestT) {
          bestT = candU - m.u;
          bestEdge = i;
          bestPt = { u: candU, v: m.v };
        }
      }
      continue;
    }
    const frac = (m.v - a.v) / dv;
    if (frac < -1e-9 || frac > 1 + 1e-9) continue;
    const hitU = a.u + (b.u - a.u) * frac;
    if (hitU >= m.u - 1e-12 && hitU - m.u < bestT) {
      bestT = hitU - m.u;
      bestEdge = i;
      bestPt = { u: hitU, v: m.v };
    }
  }

  let bridgeIdx = 0;
  if (bestEdge >= 0 && bestPt) {
    const aIdx = bestEdge;
    const bIdx = (bestEdge + 1) % on;
    const pIdx = outer[aIdx].u >= outer[bIdx].u ? aIdx : bIdx;
    const p = outer[pIdx];
    bridgeIdx = pIdx;

    // Check if any reflex outer vertex lies inside triangle (M, I, P); pick smallest angle to +U.
    const triArea = cross2(m, bestPt, p);
    if (Math.abs(triArea) > 1e-12) {
      const tA = m;
      const tB = triArea > 0 ? bestPt : p;
      const tC = triArea > 0 ? p : bestPt;
      let bestCos = -Infinity;
      let bestDistSq = Infinity;
      let foundReflex = false;
      for (let i = 0; i < on; i++) {
        if (i === pIdx) continue;
        const prev = outer[(i - 1 + on) % on];
        const curr = outer[i];
        const next = outer[(i + 1) % on];
        if (cross2(prev, curr, next) >= -1e-12) continue; // Only reflex vertices can obstruct visibility.
        if (!pointInTri2D(curr, tA, tB, tC, 1e-9)) continue;
        const du = curr.u - m.u;
        const dv = curr.v - m.v;
        const d2 = du * du + dv * dv;
        if (d2 <= 1e-14) continue;
        const cosAng = du / Math.sqrt(d2);
        if (cosAng > bestCos + 1e-9 || (Math.abs(cosAng - bestCos) <= 1e-9 && d2 < bestDistSq)) {
          bestCos = cosAng;
          bestDistSq = d2;
          bridgeIdx = i;
          foundReflex = true;
        }
      }
      if (!foundReflex) bridgeIdx = pIdx;
    }
  } else {
    // Fallback: nearest outer vertex to M.
    let bestD2 = Infinity;
    for (let i = 0; i < on; i++) {
      const du = outer[i].u - m.u;
      const dv = outer[i].v - m.v;
      const d2 = du * du + dv * dv;
      if (d2 < bestD2) {
        bestD2 = d2;
        bridgeIdx = i;
      }
    }
  }

  const merged: Pt2[] = [];
  for (let i = 0; i <= bridgeIdx; i++) merged.push(outer[i]);
  for (let k = 0; k < hn; k++) merged.push(hole[(rightIdx + k) % hn]);
  merged.push(hole[rightIdx]);
  merged.push(outer[bridgeIdx]);
  for (let i = bridgeIdx + 1; i < on; i++) merged.push(outer[i]);
  return merged;
}

/** Robust ear-clipping triangulator for a simple CCW 2D polygon (including bridged holes). */
function triangulateSimpleCCW(poly: readonly Pt2[]): [number, number, number][] {
  const n = poly.length;
  if (n < 3) return [];
  const idxList: number[] = [];
  for (let i = 0; i < n; i++) idxList.push(i);
  const tris: [number, number, number][] = [];
  const eps = 1e-10;
  let guard = n * n + 16;

  while (idxList.length > 3 && guard-- > 0) {
    const m = idxList.length;
    let clipped = false;
    for (let i = 0; i < m; i++) {
      const iPrev = idxList[(i - 1 + m) % m];
      const iCurr = idxList[i];
      const iNext = idxList[(i + 1) % m];
      const a = poly[iPrev];
      const b = poly[iCurr];
      const c = poly[iNext];
      const area2 = cross2(a, b, c);
      if (area2 <= eps) continue;

      let contains = false;
      for (let j = 0; j < m; j++) {
        const iv = idxList[j];
        if (iv === iPrev || iv === iCurr || iv === iNext) continue;
        const p = poly[iv];
        // Ignore bridge-duplicate vertices coinciding with ear corners.
        if (
          (Math.abs(p.u - a.u) <= 1e-10 && Math.abs(p.v - a.v) <= 1e-10) ||
          (Math.abs(p.u - b.u) <= 1e-10 && Math.abs(p.v - b.v) <= 1e-10) ||
          (Math.abs(p.u - c.u) <= 1e-10 && Math.abs(p.v - c.v) <= 1e-10)
        ) {
          continue;
        }
        if (pointInTri2D(p, a, b, c, 1e-10)) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      tris.push([iPrev, iCurr, iNext]);
      idxList.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      // Relax slightly for nearly collinear bridge vertices so we still finish cleanly.
      let bestI = -1;
      let bestArea = -Infinity;
      for (let i = 0; i < m; i++) {
        const a = poly[idxList[(i - 1 + m) % m]];
        const b = poly[idxList[i]];
        const c = poly[idxList[(i + 1) % m]];
        const area2 = cross2(a, b, c);
        if (area2 > bestArea) {
          bestArea = area2;
          bestI = i;
        }
      }
      if (bestI < 0 || bestArea <= -1e-6) break;
      const iPrev = idxList[(bestI - 1 + m) % m];
      const iCurr = idxList[bestI];
      const iNext = idxList[(bestI + 1) % m];
      if (bestArea > 1e-12) tris.push([iPrev, iCurr, iNext]);
      idxList.splice(bestI, 1);
    }
  }
  if (idxList.length === 3) {
    const a = poly[idxList[0]];
    const b = poly[idxList[1]];
    const c = poly[idxList[2]];
    if (cross2(a, b, c) > 1e-12) {
      tris.push([idxList[0], idxList[1], idxList[2]]);
    }
  }
  return tris;
}

function chainDirectedLoops2D(
  graph: WeldedGraph2D,
  maxGapTol: number,
): Pt2[][] {
  const pts = graph.points;
  const adj = new Map<number, number[]>();
  const outDeg = new Int32Array(pts.length);
  const inDeg = new Int32Array(pts.length);
  let totalEdges = 0;
  for (let i = 0; i < graph.edges.length; i++) {
    const e = graph.edges[i];
    outDeg[e.a] += e.count;
    inDeg[e.b] += e.count;
    totalEdges += e.count;
    let list = adj.get(e.a);
    if (!list) {
      list = [];
      adj.set(e.a, list);
    }
    for (let c = 0; c < e.count; c++) list.push(e.b);
  }

  const loops: Pt2[][] = [];
  const openChains: number[][] = [];

  const popNext = (curr: number, prev: number): number => {
    const list = adj.get(curr);
    if (!list || list.length === 0) return -1;
    if (list.length === 1 || prev < 0) {
      return list.pop()!;
    }
    // Choose sharpest left turn at multi-valence junction to prevent self-crossing figure-8s.
    const pPrev = pts[prev];
    const pCurr = pts[curr];
    const inAng = Math.atan2(pCurr.v - pPrev.v, pCurr.u - pPrev.u);
    let bestIdx = 0;
    let bestTurn = Infinity;
    for (let i = 0; i < list.length; i++) {
      const pNext = pts[list[i]];
      const outAng = Math.atan2(pNext.v - pCurr.v, pNext.u - pCurr.u);
      let turn = outAng - inAng;
      while (turn <= -Math.PI) turn += Math.PI * 2;
      while (turn > Math.PI) turn -= Math.PI * 2;
      const score = Math.PI - turn;
      if (score < bestTurn) {
        bestTurn = score;
        bestIdx = i;
      }
    }
    const chosen = list[bestIdx];
    list.splice(bestIdx, 1);
    return chosen;
  };

  const traceFrom = (start: number): void => {
    const chain: number[] = [start];
    const visitedPos = new Map<number, number>([[start, 0]]);
    let curr = start;
    let prev = -1;
    let guard = totalEdges + 8;
    while (guard-- > 0) {
      const next = popNext(curr, prev);
      if (next < 0) {
        if (chain.length >= 2) openChains.push(chain);
        break;
      }
      const loopAt = visitedPos.get(next);
      if (loopAt !== undefined) {
        const closed = chain.slice(loopAt);
        if (closed.length >= 3) {
          loops.push(closed.map((id) => pts[id]));
        }
        // Preserve any prefix before the cycle so open-chain stitching does not lose segments.
        if (loopAt >= 1) {
          openChains.push(chain.slice(0, loopAt + 1));
        }
        break;
      }
      visitedPos.set(next, chain.length);
      chain.push(next);
      prev = curr;
      curr = next;
    }
  };

  // Trace from open source vertices (outDeg > inDeg) first so maximal open chains stay intact.
  for (let v = 0; v < pts.length; v++) {
    while (outDeg[v] > inDeg[v] && (adj.get(v)?.length ?? 0) > 0) {
      outDeg[v]--;
      traceFrom(v);
    }
  }
  for (const start of adj.keys()) {
    while ((adj.get(start)?.length ?? 0) > 0) {
      traceFrom(start);
    }
  }

  // Fallback for slightly non-watertight meshes: stitch open chains across micro-gaps.
  if (openChains.length > 0 && maxGapTol > 0) {
    const maxGapSq = maxGapTol * maxGapTol;
    const active = openChains.slice();
    let stitchGuard = active.length * active.length + 16;
    while (active.length > 0 && stitchGuard-- > 0) {
      let bestI = -1;
      let bestJ = -1;
      let bestD2 = maxGapSq;
      for (let i = 0; i < active.length; i++) {
        const endPt = pts[active[i][active[i].length - 1]];
        for (let j = 0; j < active.length; j++) {
          if (i === j && active[i].length < 3) continue;
          const startPt = pts[active[j][0]];
          const du = endPt.u - startPt.u;
          const dv = endPt.v - startPt.v;
          const d2 = du * du + dv * dv;
          if (d2 <= bestD2) {
            bestD2 = d2;
            bestI = i;
            bestJ = j;
          }
        }
      }
      if (bestI < 0) break;
      if (bestI === bestJ) {
        const closed = active[bestI];
        active.splice(bestI, 1);
        if (closed.length >= 3) loops.push(closed.map((id) => pts[id]));
      } else {
        const merged = active[bestI].concat(active[bestJ]);
        if (bestI < bestJ) {
          active[bestI] = merged;
          active.splice(bestJ, 1);
        } else {
          active[bestJ] = merged;
          active.splice(bestI, 1);
        }
      }
    }
  }
  return loops;
}

/**
 * Clips a triangle mesh against `dot(plane.normal, p) >= plane.offset`, preserves every
 * vertex's original `faceOfVertex` mapping, and triangulates watertight solid section cap
 * polygons (including non-convex profiles and inner holes) facing `-plane.normal`.
 */
export function clipMeshWithSectionCap(
  mesh: SectionClippableMesh,
  plane: SectionClipPlaneInput,
): SectionClippedMeshResult {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const nrm = mesh.normals && mesh.normals.length === pos.length ? mesh.normals : null;
  const fov = mesh.faceOfVertex && mesh.faceOfVertex.length * 3 >= pos.length ? mesh.faceOfVertex : null;

  const emptyCap: SectionCapGeometry = {
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    indices: new Uint32Array(0),
    boundaryLines: new Float32Array(0),
    loopCount: 0,
    triangleCount: 0,
  };

  const nLen = Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]);
  if (!pos || !idx || idx.length < 3 || !Number.isFinite(nLen) || nLen <= 1e-12 || !Number.isFinite(plane.offset)) {
    const vCount = Math.floor((pos?.length ?? 0) / 3);
    const keptFov = new Int32Array(vCount);
    if (fov) {
      for (let i = 0; i < vCount; i++) keptFov[i] = Math.round(fov[i]);
    }
    return {
      positions: new Float32Array(pos ? Array.from(pos) : []),
      indices: new Uint32Array(idx ? Array.from(idx) : []),
      ...(nrm ? { normals: new Float32Array(Array.from(nrm)) } : {}),
      faceOfVertex: keptFov,
      ...(mesh.edgeLines ? { edgeLines: new Float32Array(Array.from(mesh.edgeLines)) } : {}),
      capFaceIndex: plane.capFaceIndex ?? 1,
      cap: emptyCap,
    };
  }

  const nx = plane.normal[0] / nLen;
  const ny = plane.normal[1] / nLen;
  const nz = plane.normal[2] / nLen;
  const off = plane.offset / nLen;
  const capN: [number, number, number] = [-nx, -ny, -nz];

  // Track max existing face index and scene scale for tolerance calibration.
  let maxFaceId = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const vTotal = Math.floor(pos.length / 3);
  for (let v = 0; v < vTotal; v++) {
    const px = pos[v * 3];
    const py = pos[v * 3 + 1];
    const pz = pos[v * 3 + 2];
    if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    if (fov) {
      const f = Math.round(fov[v]);
      if (f > maxFaceId) maxFaceId = f;
    }
  }
  const diag = Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) : 10;
  const capFaceIndex = plane.capFaceIndex ?? (maxFaceId + 1);

  const outPos: number[] = [];
  const outNrm: number[] | null = nrm ? [] : null;
  const outFov: number[] = [];
  const outIdx: number[] = [];

  const distOf = (vi: number): number => pos[vi * 3] * nx + pos[vi * 3 + 1] * ny + pos[vi * 3 + 2] * nz - off;
  const readV = (vi: number): ClipVert => ({
    p: [pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]],
    n: nrm ? [nrm[vi * 3], nrm[vi * 3 + 1], nrm[vi * 3 + 2]] : null,
    f: fov ? Math.round(fov[vi]) : 0,
  });
  const lerpV = (a: ClipVert, b: ClipVert, t: number, triFaceId: number): ClipVert => ({
    p: [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t],
    n: a.n && b.n
      ? normalize3(
          a.n[0] + (b.n[0] - a.n[0]) * t,
          a.n[1] + (b.n[1] - a.n[1]) * t,
          a.n[2] + (b.n[2] - a.n[2]) * t,
          a.n,
        )
      : null,
    f: triFaceId,
  });
  const samePos = (u: ClipVert, v: ClipVert): boolean => {
    const dx = u.p[0] - v.p[0];
    const dy = u.p[1] - v.p[1];
    const dz = u.p[2] - v.p[2];
    return dx * dx + dy * dy + dz * dz <= 1e-14;
  };
  const pushV = (v: ClipVert): number => {
    const k = outPos.length / 3;
    outPos.push(v.p[0], v.p[1], v.p[2]);
    if (outNrm && v.n) outNrm.push(v.n[0], v.n[1], v.n[2]);
    outFov.push(v.f);
    return k;
  };

  // Basis on cut plane: P(u, v) = planeOrigin + u * U + v * V, with cross(U, V) === capN.
  const planeOrigX = nx * off;
  const planeOrigY = ny * off;
  const planeOrigZ = nz * off;
  const { u: basisU, v: basisV } = buildPlaneBasis(capN);
  const projectTo2D = (p: readonly [number, number, number]): [number, number] => {
    const rx = p[0] - planeOrigX;
    const ry = p[1] - planeOrigY;
    const rz = p[2] - planeOrigZ;
    return [
      rx * basisU[0] + ry * basisU[1] + rz * basisU[2],
      rx * basisV[0] + ry * basisV[1] + rz * basisV[2],
    ];
  };

  const rawCutSegs: RawSeg2D[] = [];
  const pushRawCutSeg = (au: number, av: number, bu: number, bv: number): void => {
    const du = bu - au;
    const dv = bv - av;
    if (du * du + dv * dv > 1e-16) {
      rawCutSegs.push({ au, av, bu, bv });
    }
  };

  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t];
    const i1 = idx[t + 1];
    const i2 = idx[t + 2];
    const v0 = readV(i0);
    const v1 = readV(i1);
    const v2 = readV(i2);
    const triFaceId = v0.f;
    const d0 = distOf(i0);
    const d1 = distOf(i1);
    const d2 = distOf(i2);
    const verts = [
      { v: v0, d: d0 },
      { v: v1, d: d1 },
      { v: v2, d: d2 },
    ];

    // 1. Half-space clipping of original mesh triangles (preserving faceOfVertex!).
    // Drop coplanar triangles lying directly on the cut plane whose outward normal points into the
    // kept half-space (i.e. bottom faces of removed upper overhangs/parts), while keeping coplanar
    // faces of kept solids facing `capN` (e.g. a box top or lower stepped shelf flush with the cut plane).
    const isCoplanar = Math.abs(d0) <= 1e-6 && Math.abs(d1) <= 1e-6 && Math.abs(d2) <= 1e-6;
    let dropCoplanar = false;
    if (isCoplanar) {
      const e1x = v1.p[0] - v0.p[0], e1y = v1.p[1] - v0.p[1], e1z = v1.p[2] - v0.p[2];
      const e2x = v2.p[0] - v0.p[0], e2y = v2.p[1] - v0.p[1], e2z = v2.p[2] - v0.p[2];
      const fnx = e1y * e2z - e1z * e2y;
      const fny = e1z * e2x - e1x * e2z;
      const fnz = e1x * e2y - e1y * e2x;
      if (fnx * nx + fny * ny + fnz * nz > 0) {
        dropCoplanar = true;
        // Feed CW boundary edges of the dropped coplanar face into `rawCutEdges`: by boundary
        // cancellation (`∂² = 0`), interior diagonals cancel and outer edges exactly cancel
        // the CCW crossing segments emitted by removed upper side walls touching the cut plane!
        const [u0, v0p] = projectTo2D(v0.p);
        const [u1, v1p] = projectTo2D(v1.p);
        const [u2, v2p] = projectTo2D(v2.p);
        pushRawCutSeg(u0, v0p, u1, v1p);
        pushRawCutSeg(u1, v1p, u2, v2p);
        pushRawCutSeg(u2, v2p, u0, v0p);
      }
    }
    const poly: ClipVert[] = [];
    const pushPoly = (v: ClipVert): void => {
      if (poly.length === 0 || !samePos(poly[poly.length - 1], v)) poly.push(v);
    };
    if (!dropCoplanar) {
      for (let e = 0; e < 3; e++) {
        const a = verts[e];
        const b = verts[(e + 1) % 3];
        const aIn = a.d >= -1e-6;
        const bIn = b.d >= -1e-6;
        if (aIn) pushPoly(a.v);
        if (aIn !== bIn) {
          const denom = a.d - b.d;
          const frac = Math.abs(denom) > 1e-12 ? a.d / denom : 0.5;
          pushPoly(lerpV(a.v, b.v, Math.max(0, Math.min(1, frac)), triFaceId));
        }
      }
    }
    while (poly.length > 1 && samePos(poly[0], poly[poly.length - 1])) {
      poly.pop();
    }
    if (poly.length >= 3) {
      let k0 = -1;
      const p0 = poly[0].p;
      for (let k = 1; k + 1 < poly.length; k++) {
        const p1 = poly[k].p;
        const p2 = poly[k + 1].p;
        const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
        const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
        const cx = e1y * e2z - e1z * e2y;
        const cy = e1z * e2x - e1x * e2z;
        const cz = e1x * e2y - e1y * e2x;
        if (cx * cx + cy * cy + cz * cz <= 1e-12) continue;
        if (k0 < 0) k0 = pushV(poly[0]);
        outIdx.push(k0, pushV(poly[k]), pushV(poly[k + 1]));
      }
    }

    // 2. Strict half-space crossing extraction (`d >= 0` vs `d < 0`) for watertight section cap loops.
    // Directed segment (pEnter -> pExit) always has the solid interior strictly to its LEFT when viewed from capN!
    const s0 = d0 >= 0;
    const s1 = d1 >= 0;
    const s2 = d2 >= 0;
    const inCount = (s0 ? 1 : 0) + (s1 ? 1 : 0) + (s2 ? 1 : 0);
    if (inCount === 1 || inCount === 2) {
      let pEnter: [number, number, number] | null = null;
      let pExit: [number, number, number] | null = null;
      const flags = [s0, s1, s2];
      for (let e = 0; e < 3; e++) {
        const aIn = flags[e];
        const bIn = flags[(e + 1) % 3];
        if (aIn === bIn) continue;
        const a = verts[e];
        const b = verts[(e + 1) % 3];
        const denom = a.d - b.d;
        const frac = Math.abs(denom) > 1e-15 ? Math.max(0, Math.min(1, a.d / denom)) : 0.5;
        const hit: [number, number, number] = [
          a.v.p[0] + (b.v.p[0] - a.v.p[0]) * frac,
          a.v.p[1] + (b.v.p[1] - a.v.p[1]) * frac,
          a.v.p[2] + (b.v.p[2] - a.v.p[2]) * frac,
        ];
        if (!aIn && bIn) pEnter = hit;
        else if (aIn && !bIn) pExit = hit;
      }
      if (pEnter && pExit) {
        const dx = pExit[0] - pEnter[0];
        const dy = pExit[1] - pEnter[1];
        const dz = pExit[2] - pEnter[2];
        if (dx * dx + dy * dy + dz * dz > 1e-16) {
          const [u0, v0p] = projectTo2D(pEnter);
          const [u1, v1p] = projectTo2D(pExit);
          pushRawCutSeg(u0, v0p, u1, v1p);
        }
      }
    }
  }

  // 3. Weld raw 2D cut segments with tight-first transitive 9-neighbor Union-Find, chain directed
  //    loops (with micro-gap stitching fallback), classify outer CCW vs hole CW, bridge & ear-clip.
  const tolCandidates = [
    Math.max(1e-7, diag * 1e-7),
    Math.max(1e-6, diag * 1e-6),
    Math.max(1e-5, diag * 1e-5),
    Math.max(1e-4, diag * 1e-4),
  ];
  let bestGraph = weldCutSegments2D(rawCutSegs, tolCandidates[0]);
  if (bestGraph.unbalanced > 0) {
    for (let ti = 1; ti < tolCandidates.length; ti++) {
      const cand = weldCutSegments2D(rawCutSegs, tolCandidates[ti]);
      if (cand.edges.length > 0 && cand.unbalanced < bestGraph.unbalanced) {
        bestGraph = cand;
        if (bestGraph.unbalanced === 0) break;
      }
    }
  }
  const weldTol = bestGraph.tol;
  const maxGapTol = Math.max(1e-2, diag * 5e-3);
  const rawLoops = chainDirectedLoops2D(bestGraph, maxGapTol);
  const tolSq = weldTol * weldTol;
  const areaEps = Math.max(1e-8, diag * diag * 1e-10);
  const cleanedLoops: { pts: Pt2[]; area: number }[] = [];
  for (let i = 0; i < rawLoops.length; i++) {
    const cleaned = cleanLoop2D(rawLoops[i], tolSq);
    if (cleaned.length < 3) continue;
    const area = signedArea2D(cleaned);
    if (Math.abs(area) <= areaEps) continue;
    cleanedLoops.push({ pts: cleaned, area });
  }

  // Classify outer shells vs holes unconditionally by even-odd nesting parity so upright,
  // globally inverted, and mixed-winding hollow meshes all orient outer shells CCW and holes CW.
  const loopDepths: number[] = new Array<number>(cleanedLoops.length).fill(0);
  for (let i = 0; i < cleanedLoops.length; i++) {
    let depthNest = 0;
    const sample = cleanedLoops[i].pts[0];
    const absAreaI = Math.abs(cleanedLoops[i].area);
    for (let j = 0; j < cleanedLoops.length; j++) {
      if (i === j) continue;
      if (Math.abs(cleanedLoops[j].area) > absAreaI && pointInPolygon2D(sample, cleanedLoops[j].pts)) {
        depthNest++;
      }
    }
    loopDepths[i] = depthNest;
    const wantCCW = (depthNest & 1) === 0;
    if (wantCCW && cleanedLoops[i].area < 0) {
      cleanedLoops[i].pts.reverse();
      cleanedLoops[i].area = -cleanedLoops[i].area;
    } else if (!wantCCW && cleanedLoops[i].area > 0) {
      cleanedLoops[i].pts.reverse();
      cleanedLoops[i].area = -cleanedLoops[i].area;
    }
  }

  const outers: { pts: Pt2[]; area: number; depth: number }[] = [];
  const holes: { pts: Pt2[]; area: number; depth: number }[] = [];
  for (let i = 0; i < cleanedLoops.length; i++) {
    if ((loopDepths[i] & 1) === 0) {
      outers.push({ pts: cleanedLoops[i].pts, area: cleanedLoops[i].area, depth: loopDepths[i] });
    } else {
      holes.push({ pts: cleanedLoops[i].pts, area: cleanedLoops[i].area, depth: loopDepths[i] });
    }
  }

  // Assign each CW hole (depth 2k+1) to its immediate enclosing CCW outer loop (depth 2k).
  const outerHoles: Pt2[][][] = outers.map(() => []);
  for (let hi = 0; hi < holes.length; hi++) {
    const hole = holes[hi];
    const probe = hole.pts[0];
    const targetDepth = hole.depth - 1;
    let bestOuter = -1;
    let bestArea = Infinity;
    for (let oi = 0; oi < outers.length; oi++) {
      if (outers[oi].depth !== targetDepth) continue;
      if (outers[oi].area <= Math.abs(hole.area)) continue;
      if (outers[oi].area < bestArea && pointInPolygon2D(probe, outers[oi].pts)) {
        bestArea = outers[oi].area;
        bestOuter = oi;
      }
    }
    if (bestOuter >= 0) {
      outerHoles[bestOuter].push(hole.pts);
    }
  }

  const capPos: number[] = [];
  const capNrm: number[] = [];
  const capIdx: number[] = [];
  const capBoundaryLines: number[] = [];

  for (let i = 0; i < cleanedLoops.length; i++) {
    const pts = cleanedLoops[i].pts;
    const nPts = pts.length;
    for (let k = 0; k < nPts; k++) {
      const a = pts[k];
      const b = pts[(k + 1) % nPts];
      capBoundaryLines.push(
        planeOrigX + a.u * basisU[0] + a.v * basisV[0],
        planeOrigY + a.u * basisU[1] + a.v * basisV[1],
        planeOrigZ + a.u * basisU[2] + a.v * basisV[2],
        planeOrigX + b.u * basisU[0] + b.v * basisV[0],
        planeOrigY + b.u * basisU[1] + b.v * basisV[1],
        planeOrigZ + b.u * basisU[2] + b.v * basisV[2],
      );
    }
  }

  for (let oi = 0; oi < outers.length; oi++) {
    let ring = outers[oi].pts.slice();
    const myHoles = outerHoles[oi];
    if (myHoles.length > 0) {
      // Sort holes by rightmost vertex descending (standard Eberly bridging order).
      const maxUOf = (h: readonly Pt2[]): number => {
        let mu = -Infinity;
        for (let k = 0; k < h.length; k++) if (h[k].u > mu) mu = h[k].u;
        return mu;
      };
      myHoles.sort((a, b) => maxUOf(b) - maxUOf(a));
      for (let hi = 0; hi < myHoles.length; hi++) {
        ring = bridgeHoleIntoOuter(ring, myHoles[hi]);
      }
    }
    const tris = triangulateSimpleCCW(ring);
    if (tris.length === 0) continue;

    const baseVert = capPos.length / 3;
    for (let vi = 0; vi < ring.length; vi++) {
      const pt = ring[vi];
      capPos.push(
        planeOrigX + pt.u * basisU[0] + pt.v * basisV[0],
        planeOrigY + pt.u * basisU[1] + pt.v * basisV[1],
        planeOrigZ + pt.u * basisU[2] + pt.v * basisV[2],
      );
      capNrm.push(capN[0], capN[1], capN[2]);
    }
    for (let ti = 0; ti < tris.length; ti++) {
      const [a, b, c] = tris[ti];
      capIdx.push(baseVert + a, baseVert + b, baseVert + c);
    }
  }

  // Clip existing edge lines & append cut-plane boundary lines.
  const clippedLines: number[] = [];
  if (mesh.edgeLines && mesh.edgeLines.length >= 6) {
    for (let e = 0; e + 5 < mesh.edgeLines.length; e += 6) {
      const ax = mesh.edgeLines[e], ay = mesh.edgeLines[e + 1], az = mesh.edgeLines[e + 2];
      const bx = mesh.edgeLines[e + 3], by = mesh.edgeLines[e + 4], bz = mesh.edgeLines[e + 5];
      const da = ax * nx + ay * ny + az * nz - off;
      const db = bx * nx + by * ny + bz * nz - off;
      if (da < -1e-6 && db < -1e-6) continue;
      if (da >= -1e-6 && db >= -1e-6) {
        clippedLines.push(ax, ay, az, bx, by, bz);
        continue;
      }
      const frac = Math.max(0, Math.min(1, da / (da - db)));
      const mx = ax + (bx - ax) * frac;
      const my = ay + (by - ay) * frac;
      const mz = az + (bz - az) * frac;
      if (da >= -1e-6) clippedLines.push(ax, ay, az, mx, my, mz);
      else clippedLines.push(mx, my, mz, bx, by, bz);
    }
  }
  for (let i = 0; i < capBoundaryLines.length; i++) {
    clippedLines.push(capBoundaryLines[i]);
  }

  const capResult: SectionCapGeometry = {
    positions: new Float32Array(capPos),
    normals: new Float32Array(capNrm),
    indices: new Uint32Array(capIdx),
    boundaryLines: new Float32Array(capBoundaryLines),
    loopCount: cleanedLoops.length,
    triangleCount: capIdx.length / 3,
  };

  return {
    positions: new Float32Array(outPos),
    indices: new Uint32Array(outIdx),
    ...(outNrm ? { normals: new Float32Array(outNrm) } : {}),
    faceOfVertex: new Int32Array(outFov),
    ...(mesh.edgeLines || capBoundaryLines.length > 0 ? { edgeLines: new Float32Array(clippedLines) } : {}),
    capFaceIndex,
    cap: capResult,
  };
}
