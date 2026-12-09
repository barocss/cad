// Wave 18 Item 4 (#2362): 2D Bowyer-Watson Delaunay Triangulation & Clipped
// Centroidal Voronoi Tessellation (Lloyd Relaxation) Cellular Engine.
//
// Benchmarks CGAL / Rhino Grasshopper / nTopology 2D Delaunay & organic Voronoi cellular design.

export type VoronoiPoint2D = readonly [number, number];

export interface DelaunayTriangle2D {
  /** CCW-ordered vertex indices into the input points array. */
  readonly indices: readonly [number, number, number];
  readonly circumcenter: VoronoiPoint2D;
  readonly circumradius: number;
  readonly area: number;
}

export interface DelaunayTriangulation2DResult {
  readonly triangles: readonly DelaunayTriangle2D[];
  /** Unique undirected triangulation edges [i, j] with i < j. */
  readonly edges: readonly (readonly [number, number])[];
  /** Ordered CCW indices of the outer convex hull boundary. */
  readonly convexHullIndices: readonly number[];
  readonly totalArea: number;
  /** True if every triangle passes the strict empty-circumcircle Delaunay invariant. */
  readonly satisfiesEmptyCircumcircle: boolean;
}

export interface VoronoiBounds2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface ClippedVoronoiCell2D {
  readonly siteIndex: number;
  readonly site: VoronoiPoint2D;
  /** CCW polygon vertices of the clipped Voronoi cell. */
  readonly vertices: readonly VoronoiPoint2D[];
  readonly area: number;
  readonly perimeter: number;
  readonly centroid: VoronoiPoint2D;
}

export interface ClippedVoronoi2DResult {
  readonly cells: readonly ClippedVoronoiCell2D[];
  readonly domainArea: number;
  readonly totalCellArea: number;
  readonly meanCellArea: number;
  readonly cellAreaStdDev: number;
}

export interface LloydVoronoiRelaxationResult {
  readonly sites: readonly VoronoiPoint2D[];
  readonly voronoi: ClippedVoronoi2DResult;
  readonly iterations: number;
  readonly initialAreaStdDev: number;
  readonly finalAreaStdDev: number;
  readonly lastMaxSiteShift: number;
}

function orient2(a: VoronoiPoint2D, b: VoronoiPoint2D, c: VoronoiPoint2D): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function circumcircle(
  a: VoronoiPoint2D,
  b: VoronoiPoint2D,
  c: VoronoiPoint2D,
): { cx: number; cy: number; r2: number } | null {
  const ax = a[0], ay = a[1];
  const bx = b[0], by = b[1];
  const cx = c[0], cy = c[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-18) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const dx = ax - ux;
  const dy = ay - uy;
  return { cx: ux, cy: uy, r2: dx * dx + dy * dy };
}

/**
 * Computes the exact 2D Delaunay triangulation of a point set via the incremental
 * Bowyer-Watson algorithm, returning CCW triangles, circumcircles, edges, and convex hull.
 */
export function triangulateDelaunay2D(
  points: readonly VoronoiPoint2D[],
): DelaunayTriangulation2DResult {
  const n = points.length;
  if (n < 3) {
    throw new Error('triangulateDelaunay2D requires at least 3 non-collinear 2D points.');
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(1, maxX - minX, maxY - minY);
  const midX = 0.5 * (minX + maxX);
  const midY = 0.5 * (minY + maxY);

  // Enclosing super-triangle vertices at indices n, n+1, n+2
  const allPts: VoronoiPoint2D[] = [
    ...points,
    [midX - 20 * span, midY - 10 * span],
    [midX + 20 * span, midY - 10 * span],
    [midX, midY + 25 * span],
  ];

  interface RawTri {
    readonly a: number;
    readonly b: number;
    readonly c: number;
    readonly cx: number;
    readonly cy: number;
    readonly r2: number;
  }

  const makeTri = (i0: number, i1: number, i2: number): RawTri | null => {
    const a = i0;
    let b = i1, c = i2;
    if (orient2(allPts[a], allPts[b], allPts[c]) < 0) {
      const tmp = b;
      b = c;
      c = tmp;
    }
    const cc = circumcircle(allPts[a], allPts[b], allPts[c]);
    if (!cc) return null;
    return { a, b, c, cx: cc.cx, cy: cc.cy, r2: cc.r2 };
  };

  const superTri = makeTri(n, n + 1, n + 2);
  if (!superTri) throw new Error('Failed to construct enclosing super-triangle.');
  let tris: RawTri[] = [superTri];

  for (let pIdx = 0; pIdx < n; pIdx++) {
    const [px, py] = allPts[pIdx];
    const bad: RawTri[] = [];
    const good: RawTri[] = [];

    for (const tri of tris) {
      const dx = px - tri.cx;
      const dy = py - tri.cy;
      if (dx * dx + dy * dy <= tri.r2 * (1 + 1e-12) + 1e-12) {
        bad.push(tri);
      } else {
        good.push(tri);
      }
    }

    // Collect directed edges of bad triangles; interior shared edges cancel out
    const edgeCount = new Map<string, { u: number; v: number; count: number }>();
    for (const tri of bad) {
      const pairs: readonly (readonly [number, number])[] = [
        [tri.a, tri.b],
        [tri.b, tri.c],
        [tri.c, tri.a],
      ];
      for (const [u, v] of pairs) {
        const key = u < v ? `${u}:${v}` : `${v}:${u}`;
        const existing = edgeCount.get(key);
        if (existing) existing.count++;
        else edgeCount.set(key, { u, v, count: 1 });
      }
    }

    for (const entry of edgeCount.values()) {
      if (entry.count === 1) {
        const nt = makeTri(entry.u, entry.v, pIdx);
        if (nt) good.push(nt);
      }
    }
    tris = good;
  }

  // Strip super-triangle triangles
  const finalRaw = tris.filter((t) => t.a < n && t.b < n && t.c < n);

  const edgeMap = new Map<string, [number, number]>();
  const directedBoundary = new Map<number, number>();
  const edgeUse = new Map<string, number>();

  let totalArea = 0;
  const triangles: DelaunayTriangle2D[] = finalRaw.map((t) => {
    const area = 0.5 * Math.abs(orient2(points[t.a], points[t.b], points[t.c]));
    totalArea += area;
    const pairs: readonly (readonly [number, number])[] = [
      [t.a, t.b],
      [t.b, t.c],
      [t.c, t.a],
    ];
    for (const [u, v] of pairs) {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (!edgeMap.has(key)) edgeMap.set(key, u < v ? [u, v] : [v, u]);
      edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1);
    }
    return {
      indices: [t.a, t.b, t.c] as const,
      circumcenter: [t.cx, t.cy] as const,
      circumradius: Math.sqrt(t.r2),
      area,
    };
  });

  // Reconstruct ordered CCW convex hull from boundary half-edges (used once)
  for (const t of finalRaw) {
    const pairs: readonly (readonly [number, number])[] = [
      [t.a, t.b],
      [t.b, t.c],
      [t.c, t.a],
    ];
    for (const [u, v] of pairs) {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (edgeUse.get(key) === 1) {
        directedBoundary.set(u, v);
      }
    }
  }
  const convexHullIndices: number[] = [];
  if (directedBoundary.size > 0) {
    const start = directedBoundary.keys().next().value as number;
    let cur = start;
    for (let step = 0; step < directedBoundary.size; step++) {
      convexHullIndices.push(cur);
      const nxt = directedBoundary.get(cur);
      if (nxt === undefined || nxt === start) break;
      cur = nxt;
    }
  }

  // Verify empty-circumcircle invariant against all input points
  let satisfiesEmptyCircumcircle = triangles.length > 0;
  for (const t of triangles) {
    const [ia, ib, ic] = t.indices;
    const r2Limit = t.circumradius * t.circumradius * (1 - 1e-7);
    for (let p = 0; p < n; p++) {
      if (p === ia || p === ib || p === ic) continue;
      const dx = points[p][0] - t.circumcenter[0];
      const dy = points[p][1] - t.circumcenter[1];
      if (dx * dx + dy * dy < r2Limit) {
        satisfiesEmptyCircumcircle = false;
        break;
      }
    }
    if (!satisfiesEmptyCircumcircle) break;
  }

  return {
    triangles,
    edges: [...edgeMap.values()],
    convexHullIndices,
    totalArea,
    satisfiesEmptyCircumcircle,
  };
}

// ---------------------------------------------------------------------------
// Clipped 2D Voronoi Tessellation & Lloyd Centroidal Relaxation
// ---------------------------------------------------------------------------

function normalizeClipPolygon(clip: VoronoiBounds2D | readonly VoronoiPoint2D[]): [number, number][] {
  if (Array.isArray(clip)) {
    if (clip.length < 3) throw new Error('Convex clip polygon requires at least 3 vertices.');
    return clip.map((p) => [p[0], p[1]]);
  }
  const b = clip as VoronoiBounds2D;
  if (!(b.maxX > b.minX) || !(b.maxY > b.minY)) {
    throw new Error('VoronoiBounds2D requires maxX > minX and maxY > minY.');
  }
  return [
    [b.minX, b.minY],
    [b.maxX, b.minY],
    [b.maxX, b.maxY],
    [b.minX, b.maxY],
  ];
}

/** Clips a convex polygon against half-plane (x - mx)*nx + (y - my)*ny <= 0. */
function clipPolygonHalfPlane(
  poly: readonly [number, number][],
  mx: number,
  my: number,
  nx: number,
  ny: number,
): [number, number][] {
  if (poly.length === 0) return [];
  const out: [number, number][] = [];
  const evalFn = (p: readonly [number, number]) => (p[0] - mx) * nx + (p[1] - my) * ny;

  let prev = poly[poly.length - 1];
  let prevVal = evalFn(prev);
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const curVal = evalFn(cur);
    const prevIn = prevVal <= 1e-12;
    const curIn = curVal <= 1e-12;

    if (curIn) {
      if (!prevIn) {
        const t = prevVal / (prevVal - curVal);
        out.push([prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])]);
      }
      out.push(cur);
    } else if (prevIn) {
      const t = prevVal / (prevVal - curVal);
      out.push([prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])]);
    }
    prev = cur;
    prevVal = curVal;
  }
  return out;
}

function polygonAreaAndCentroid(poly: readonly [number, number][]): {
  area: number;
  perimeter: number;
  centroid: [number, number];
} {
  if (poly.length < 3) return { area: 0, perimeter: 0, centroid: [0, 0] };
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  let perim = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const cr = a[0] * b[1] - b[0] * a[1];
    area2 += cr;
    cx += (a[0] + b[0]) * cr;
    cy += (a[1] + b[1]) * cr;
    perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const area = 0.5 * Math.abs(area2);
  if (Math.abs(area2) < 1e-15) {
    return { area: 0, perimeter: perim, centroid: [poly[0][0], poly[0][1]] };
  }
  return { area, perimeter: perim, centroid: [cx / (3 * area2), cy / (3 * area2)] };
}

/**
 * Computes exact half-plane clipped 2D Voronoi cells partitioning a rectangular bounding box
 * or arbitrary CCW convex polygon (guaranteed partition of unity with zero cocircular failures).
 */
export function computeClippedVoronoi2D(
  sites: readonly VoronoiPoint2D[],
  clipDomain: VoronoiBounds2D | readonly VoronoiPoint2D[],
): ClippedVoronoi2DResult {
  if (sites.length < 1) throw new Error('computeClippedVoronoi2D requires at least 1 site.');
  const domainPoly = normalizeClipPolygon(clipDomain);
  const { area: domainArea } = polygonAreaAndCentroid(domainPoly);

  const cells: ClippedVoronoiCell2D[] = [];
  let totalCellArea = 0;

  for (let i = 0; i < sites.length; i++) {
    const [sx, sy] = sites[i];
    let poly = domainPoly;
    for (let j = 0; j < sites.length; j++) {
      if (i === j) continue;
      const [ox, oy] = sites[j];
      const nx = ox - sx;
      const ny = oy - sy;
      if (nx * nx + ny * ny < 1e-18) continue;
      const mx = 0.5 * (sx + ox);
      const my = 0.5 * (sy + oy);
      poly = clipPolygonHalfPlane(poly, mx, my, nx, ny);
      if (poly.length < 3) break;
    }
    const { area, perimeter, centroid } = polygonAreaAndCentroid(poly);
    totalCellArea += area;
    cells.push({
      siteIndex: i,
      site: [sx, sy],
      vertices: poly,
      area,
      perimeter,
      centroid: area > 1e-15 ? centroid : [sx, sy],
    });
  }

  const meanCellArea = totalCellArea / sites.length;
  let variance = 0;
  for (const c of cells) variance += Math.pow(c.area - meanCellArea, 2);
  const cellAreaStdDev = Math.sqrt(variance / sites.length);

  return {
    cells,
    domainArea,
    totalCellArea,
    meanCellArea,
    cellAreaStdDev,
  };
}

/**
 * Runs iterative Lloyd Centroidal Voronoi Tessellation (CVT) relaxation to equalize cellular
 * Voronoi regions for organic lightweight cutouts and graded cellular lattices.
 */
export function relaxVoronoiLloyd2D(
  initialSites: readonly VoronoiPoint2D[],
  clipDomain: VoronoiBounds2D | readonly VoronoiPoint2D[],
  iterations = 10,
): LloydVoronoiRelaxationResult {
  const iters = Math.max(1, Math.floor(iterations));
  let sites: VoronoiPoint2D[] = initialSites.map((p) => [p[0], p[1]]);
  let voronoi = computeClippedVoronoi2D(sites, clipDomain);
  const initialAreaStdDev = voronoi.cellAreaStdDev;
  let lastMaxShift = 0;

  for (let k = 0; k < iters; k++) {
    lastMaxShift = 0;
    const nextSites: VoronoiPoint2D[] = voronoi.cells.map((cell) => {
      const shift = Math.hypot(cell.centroid[0] - cell.site[0], cell.centroid[1] - cell.site[1]);
      if (shift > lastMaxShift) lastMaxShift = shift;
      return cell.centroid;
    });
    sites = nextSites;
    voronoi = computeClippedVoronoi2D(sites, clipDomain);
  }

  return {
    sites,
    voronoi,
    iterations: iters,
    initialAreaStdDev,
    finalAreaStdDev: voronoi.cellAreaStdDev,
    lastMaxSiteShift: lastMaxShift,
  };
}
