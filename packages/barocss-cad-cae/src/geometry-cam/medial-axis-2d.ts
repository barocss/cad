// Wave 11 Item 4 (#2313): 2D Polygon Medial Axis / Maximal Inscribed-Circle Skeleton Extractor
// (Bowyer-Watson Delaunay Dual Voronoi with Chazal-Lieutier Object-Angle Hair Pruning).
//
// Benchmarks Rhino/Grasshopper Medial Axis, Fusion 360 V-Carve Centerline Spines,
// and CGAL 2D Straight Skeleton / Pole-of-Inaccessibility thickness analysis.

export type MedialXY2 = readonly [number, number];

export interface MedialAxis2DOptions {
  /** Boundary edge subdivision spacing in mm (auto-derived from polygon size if omitted). */
  readonly sampleSpacingMM?: number;
  /**
   * Minimum object-angle threshold (degrees) between boundary contact vectors for pruning
   * discretization hairs along smooth/straight walls (default: 22 deg; 0 disables pruning).
   */
  readonly minObjectAngleDeg?: number;
  /** Minimum inscribed radius threshold to keep a medial vertex (default: 1e-4). */
  readonly minRadiusMM?: number;
}

export interface MedialAxisNode {
  readonly id: number;
  readonly position: MedialXY2;
  /** Exact maximal inscribed circle radius r(p) to the original polygon boundary (mm). */
  readonly radiusMM: number;
  /** Exact local wall/section thickness = 2 * radiusMM (mm). */
  readonly localThicknessMM: number;
  readonly degree: number;
  readonly kind: 'leaf' | 'interior' | 'junction';
}

export interface MedialAxisEdge {
  readonly from: number;
  readonly to: number;
  readonly lengthMM: number;
}

export interface MedialAxisBranch {
  readonly nodeIds: readonly number[];
  readonly points: readonly MedialXY2[];
  readonly radiiMM: readonly number[];
  readonly closed: boolean;
  readonly arcLengthMM: number;
  readonly minRadiusMM: number;
  readonly maxRadiusMM: number;
}

export interface MedialAxis2DResult {
  readonly nodes: readonly MedialAxisNode[];
  readonly edges: readonly MedialAxisEdge[];
  readonly branches: readonly MedialAxisBranch[];
  /** Maximal inscribed circle (Pole of Inaccessibility) inside the polygon. */
  readonly maxInscribedCircle: {
    readonly center: MedialXY2;
    readonly radiusMM: number;
  };
  readonly totalSkeletonLengthMM: number;
  readonly minLocalThicknessMM: number;
  readonly maxLocalThicknessMM: number;
  readonly meanLocalThicknessMM: number;
  readonly junctionCount: number;
  readonly leafCount: number;
}

interface SamplePt {
  readonly x: number;
  readonly y: number;
  /** Original polygon boundary segment index this sample belongs to. */
  readonly segId: number;
}

interface DelTri {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly cx: number;
  readonly cy: number;
  readonly r2: number;
}

function pointInRing(px: number, py: number, ring: readonly MedialXY2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonWithHoles(
  px: number,
  py: number,
  outer: readonly MedialXY2[],
  holes: readonly (readonly MedialXY2[])[],
): boolean {
  if (!pointInRing(px, py, outer)) return false;
  for (const h of holes) {
    if (pointInRing(px, py, h)) return false;
  }
  return true;
}

function distToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 <= 1e-24) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return (px - qx) * (px - qx) + (py - qy) * (py - qy);
}

function exactDistanceToBoundary(
  px: number,
  py: number,
  allSegments: ReadonlyArray<readonly [number, number, number, number]>,
): number {
  let minD2 = Infinity;
  for (const [ax, ay, bx, by] of allSegments) {
    const d2 = distToSegmentSq(px, py, ax, ay, bx, by);
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

function makeDelTri(pts: readonly SamplePt[], a: number, b: number, c: number): DelTri | null {
  const pa = pts[a], pb = pts[b], pc = pts[c];
  const ax = pa.x, ay = pa.y;
  const bx = pb.x, by = pb.y;
  const cx = pc.x, cy = pc.y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-18) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r2 = (ux - ax) * (ux - ax) + (uy - ay) * (uy - ay);
  return { a, b, c, cx: ux, cy: uy, r2 };
}

/**
 * Exact Bowyer-Watson 2D Delaunay triangulation.
 */
function delaunayTriangulate2D(inputPts: readonly SamplePt[]): DelTri[] {
  const n = inputPts.length;
  if (n < 3) return [];

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of inputPts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const span = Math.max(1, maxX - minX, maxY - minY);
  const midX = 0.5 * (minX + maxX);
  const midY = 0.5 * (minY + maxY);

  // Append 3 super-triangle vertices
  const pts: SamplePt[] = [
    ...inputPts,
    { x: midX - 20 * span, y: midY - 10 * span, segId: -1 },
    { x: midX + 20 * span, y: midY - 10 * span, segId: -1 },
    { x: midX, y: midY + 25 * span, segId: -1 },
  ];
  const superStart = n;
  const rootTri = makeDelTri(pts, superStart, superStart + 1, superStart + 2);
  if (!rootTri) return [];

  let tris: DelTri[] = [rootTri];

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const bad: DelTri[] = [];
    const good: DelTri[] = [];

    for (const t of tris) {
      const dx = p.x - t.cx;
      const dy = p.y - t.cy;
      if (dx * dx + dy * dy <= t.r2 + 1e-12) bad.push(t);
      else good.push(t);
    }

    // Find polygonal hole boundary of bad triangles (edges appearing only once among bad tris)
    const edgeCount = new Map<string, [number, number, number]>();
    for (const t of bad) {
      for (const [u, v] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as const) {
        const key = u < v ? `${u}_${v}` : `${v}_${u}`;
        const rec = edgeCount.get(key);
        if (rec) rec[2]++;
        else edgeCount.set(key, [u, v, 1]);
      }
    }

    for (const [u, v, cnt] of edgeCount.values()) {
      if (cnt === 1) {
        const nt = makeDelTri(pts, u, v, i);
        if (nt) good.push(nt);
      }
    }
    tris = good;
  }

  return tris.filter(t => t.a < superStart && t.b < superStart && t.c < superStart);
}

/**
 * Computes the 2D Medial Axis (Voronoi centerline skeleton & maximal inscribed-circle field)
 * of an arbitrary non-convex 2D polygon with optional interior holes.
 */
export function computePolygonMedialAxis2D(
  outerLoop: readonly MedialXY2[],
  holes: readonly (readonly MedialXY2[])[] = [],
  options: MedialAxis2DOptions = {},
): MedialAxis2DResult {
  if (outerLoop.length < 3) {
    throw new Error('computePolygonMedialAxis2D requires an outerLoop with at least 3 vertices.');
  }

  // Collect all boundary segments and compute characteristic size
  const allLoops: readonly (readonly MedialXY2[])[] = [outerLoop, ...holes];
  const allSegments: Array<readonly [number, number, number, number]> = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let minEdgeLen = Infinity;

  for (const loop of allLoops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len <= 1e-12) continue;
      if (len < minEdgeLen) minEdgeLen = len;
      if (a[0] < minX) minX = a[0];
      if (a[0] > maxX) maxX = a[0];
      if (a[1] < minY) minY = a[1];
      if (a[1] > maxY) maxY = a[1];
      allSegments.push([a[0], a[1], b[0], b[1]]);
    }
  }
  const MAX_MEDIAL_AXIS_SAMPLES = 20_000;
  const bboxDiag = Math.hypot(maxX - minX, maxY - minY);
  const spacing = options.sampleSpacingMM ?? Math.max(bboxDiag / 65, Math.min(minEdgeLen / 3, bboxDiag / 30));
  if (!Number.isFinite(spacing) || spacing <= 0) {
    throw new RangeError(`sampleSpacingMM must be a positive finite number (got ${spacing})`);
  }
  let estimatedSamples = 0;
  for (const loop of allLoops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len <= 1e-12) continue;
      estimatedSamples += Math.max(2, Math.ceil(len / spacing));
      if (estimatedSamples > MAX_MEDIAL_AXIS_SAMPLES) {
        throw new RangeError(
          `computePolygonMedialAxis2D sample count (${estimatedSamples}) exceeds safe limit (${MAX_MEDIAL_AXIS_SAMPLES}) for sampleSpacingMM=${spacing}`,
        );
      }
    }
  }
  const minAngleRad = ((options.minObjectAngleDeg ?? 22) * Math.PI) / 180;
  const minRadius = options.minRadiusMM ?? 1e-4;

  // Densify boundary loops into sample points with deterministic tiny jitter to break 4-point cocircularity
  const samples: SamplePt[] = [];
  let segId = 0;
  for (const loop of allLoops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len <= 1e-12) continue;
      const nSub = Math.max(2, Math.ceil(len / spacing));
      for (let k = 0; k < nSub; k++) {
        const u = k / nSub;
        // Deterministic micro-perturbation (~1e-7 * bboxDiag) breaks cocircular grid ties cleanly
        const seed = samples.length + 1;
        const jx = Math.sin(seed * 12.9898) * 1e-7 * bboxDiag;
        const jy = Math.cos(seed * 78.233) * 1e-7 * bboxDiag;
        samples.push({
          x: a[0] + u * (b[0] - a[0]) + jx,
          y: a[1] + u * (b[1] - a[1]) + jy,
          segId,
        });
      }
      segId++;
    }
  }

  // Run Bowyer-Watson Delaunay triangulation
  const tris = delaunayTriangulate2D(samples);

  // Filter Delaunay triangles whose circumcenter is strictly inside the polygon and passes object-angle pruning
  const triToNode = new Int32Array(tris.length).fill(-1);
  const rawNodes: Array<{ readonly x: number; readonly y: number; readonly r: number }> = [];

  for (let ti = 0; ti < tris.length; ti++) {
    const t = tris[ti];
    if (!pointInPolygonWithHoles(t.cx, t.cy, outerLoop, holes)) continue;

    // Object-angle pruning: compute max separation angle among vectors from circumcenter to triangle's 3 vertices
    const verts = [samples[t.a], samples[t.b], samples[t.c]];
    let maxObjAngle = 0;
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        const v1x = verts[i].x - t.cx, v1y = verts[i].y - t.cy;
        const v2x = verts[j].x - t.cx, v2y = verts[j].y - t.cy;
        const l1 = Math.hypot(v1x, v1y);
        const l2 = Math.hypot(v2x, v2y);
        if (l1 > 1e-12 && l2 > 1e-12) {
          const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
          const ang = Math.acos(cosA);
          if (ang > maxObjAngle) maxObjAngle = ang;
        }
      }
    }
    // Also reject triangles whose 3 vertices all lie on the exact same straight polygon edge
    const sameSeg = verts[0].segId === verts[1].segId && verts[1].segId === verts[2].segId;
    if (sameSeg || maxObjAngle < minAngleRad) continue;

    const exactR = exactDistanceToBoundary(t.cx, t.cy, allSegments);
    if (exactR < minRadius) continue;

    triToNode[ti] = rawNodes.length;
    rawNodes.push({ x: t.cx, y: t.cy, r: exactR });
  }

  // Connect adjacent interior Delaunay triangles via Voronoi dual edges
  const edgeToTris = new Map<string, number[]>();
  for (let ti = 0; ti < tris.length; ti++) {
    if (triToNode[ti] === -1) continue;
    const t = tris[ti];
    for (const [u, v] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as const) {
      const k = u < v ? `${u}_${v}` : `${v}_${u}`;
      const arr = edgeToTris.get(k);
      if (arr) arr.push(ti);
      else edgeToTris.set(k, [ti]);
    }
  }

  const adjList: number[][] = Array.from({ length: rawNodes.length }, () => []);
  const edges: MedialAxisEdge[] = [];
  const seenEdge = new Set<string>();
  let totalSkeletonLengthMM = 0;

  for (const incident of edgeToTris.values()) {
    if (incident.length !== 2) continue;
    const nA = triToNode[incident[0]];
    const nB = triToNode[incident[1]];
    if (nA === -1 || nB === -1 || nA === nB) continue;
    const key = nA < nB ? `${nA}_${nB}` : `${nB}_${nA}`;
    if (seenEdge.has(key)) continue;

    const pA = rawNodes[nA], pB = rawNodes[nB];
    const midX = 0.5 * (pA.x + pB.x);
    const midY = 0.5 * (pA.y + pB.y);
    if (!pointInPolygonWithHoles(midX, midY, outerLoop, holes)) continue;

    seenEdge.add(key);
    const len = Math.hypot(pB.x - pA.x, pB.y - pA.y);
    adjList[nA].push(nB);
    adjList[nB].push(nA);
    edges.push({ from: nA, to: nB, lengthMM: len });
    totalSkeletonLengthMM += len;
  }

  // Build final MedialAxisNode list & statistics
  const nodes: MedialAxisNode[] = [];
  let maxCircleR = -1;
  let maxCircleCenter: MedialXY2 = [0, 0];
  let minThick = Infinity;
  let maxThick = 0;
  let sumThick = 0;
  let junctionCount = 0;
  let leafCount = 0;

  for (let i = 0; i < rawNodes.length; i++) {
    const rn = rawNodes[i];
    const deg = adjList[i].length;
    const kind: MedialAxisNode['kind'] = deg <= 1 ? 'leaf' : deg === 2 ? 'interior' : 'junction';
    if (kind === 'junction') junctionCount++;
    if (kind === 'leaf') leafCount++;
    const thick = 2 * rn.r;
    if (thick < minThick) minThick = thick;
    if (thick > maxThick) maxThick = thick;
    sumThick += thick;
    if (rn.r > maxCircleR) {
      maxCircleR = rn.r;
      maxCircleCenter = [rn.x, rn.y];
    }
    nodes.push({
      id: i,
      position: [rn.x, rn.y],
      radiusMM: rn.r,
      localThicknessMM: thick,
      degree: deg,
      kind,
    });
  }

  // Chain edges into clean topological skeleton branches (junction/leaf -> junction/leaf, plus closed loops around holes)
  const visitedEdge = new Set<string>();
  const eKey = (u: number, v: number) => (u < v ? `${u}_${v}` : `${v}_${u}`);
  const branches: MedialAxisBranch[] = [];

  const pushBranch = (chain: number[], closed: boolean) => {
    const pts = chain.map(id => nodes[id].position);
    const radii = chain.map(id => nodes[id].radiusMM);
    let arcLen = 0;
    for (let k = 1; k < pts.length; k++) {
      arcLen += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    }
    branches.push({
      nodeIds: chain,
      points: pts,
      radiiMM: radii,
      closed,
      arcLengthMM: arcLen,
      minRadiusMM: Math.min(...radii),
      maxRadiusMM: Math.max(...radii),
    });
  };

  // Pass 1: Trace all open branches starting from non-degree-2 nodes (leaves & junctions)
  for (let u = 0; u < nodes.length; u++) {
    if (adjList[u].length === 2) continue;
    for (const v0 of adjList[u]) {
      if (visitedEdge.has(eKey(u, v0))) continue;
      visitedEdge.add(eKey(u, v0));
      const chain: number[] = [u, v0];
      let prev = u;
      let cur = v0;
      while (adjList[cur].length === 2) {
        const next = adjList[cur][0] === prev ? adjList[cur][1] : adjList[cur][0];
        if (visitedEdge.has(eKey(cur, next))) break;
        visitedEdge.add(eKey(cur, next));
        chain.push(next);
        prev = cur;
        cur = next;
      }
      pushBranch(chain, chain.length >= 3 && chain[0] === chain[chain.length - 1]);
    }
  }

  // Pass 2: Trace any remaining pure degree-2 closed cycles (e.g. annular ring around an interior hole!)
  for (const e of edges) {
    if (visitedEdge.has(eKey(e.from, e.to))) continue;
    visitedEdge.add(eKey(e.from, e.to));
    const chain: number[] = [e.from, e.to];
    let prev = e.from;
    let cur = e.to;
    while (cur !== e.from && adjList[cur].length === 2) {
      const next = adjList[cur][0] === prev ? adjList[cur][1] : adjList[cur][0];
      if (visitedEdge.has(eKey(cur, next))) break;
      visitedEdge.add(eKey(cur, next));
      chain.push(next);
      prev = cur;
      cur = next;
    }
    pushBranch(chain, chain.length >= 3 && chain[0] === chain[chain.length - 1]);
  }

  return {
    nodes,
    edges,
    branches,
    maxInscribedCircle: {
      center: maxCircleCenter,
      radiusMM: Math.max(0, maxCircleR),
    },
    totalSkeletonLengthMM,
    minLocalThicknessMM: Number.isFinite(minThick) ? minThick : 0,
    maxLocalThicknessMM: maxThick,
    meanLocalThicknessMM: nodes.length > 0 ? sumThick / nodes.length : 0,
    junctionCount,
    leafCount,
  };
}
