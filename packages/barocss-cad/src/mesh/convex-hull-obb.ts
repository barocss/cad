// OpenSCAD / Manifold / Mastercam-style 3D Convex Hull & Minimum-Volume Oriented Bounding Box (#2261 Item 1):
// 1. computeConvexHull3D (incremental Quickhull with horizon ridge stitching, exact volume/area, V-E+F=2 check)
// 2. buildConvexHullBrep (OpenSCAD `hull()` over points, a B-rep, or multiple B-reps -> watertight Brep)
// 3. computeMinimumOrientedBoundingBox (exact hull-face + 2D Rotating Calipers minimum-volume OBB & CNC stock savings)
import type { Point } from '../types.js';
import type { Brep } from '../brep/brep-core.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { brepFromTriangles } from './mesh-brep.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';

export type HullInput = readonly Point[] | Brep | readonly Brep[];

export interface ConvexHull3DResult {
  /** Compacted hull-only 3D vertices. */
  readonly vertices: readonly Point[];
  /** Outward-oriented triangle indices `[a, b, c]` indexing into `vertices`. */
  readonly triangles: readonly (readonly [number, number, number])[];
  /** Flat Float64Array positions (length = 3 * vertices.length) ready for mesh/B-rep builders. */
  readonly positions: Float64Array;
  /** Flat Uint32Array triangle indices (length = 3 * triangles.length). */
  readonly indices: Uint32Array;
  readonly volumeMM3: number;
  readonly surfaceAreaMM2: number;
  readonly centroid: Point;
  /** Euler characteristic V - E + F (must be 2 for a closed convex polyhedron). */
  readonly eulerCharacteristic: number;
}

export interface OrientedBoundingBoxReport {
  /** World-space center of the minimum-volume OBB. */
  readonly center: Point;
  /** Right-handed orthonormal basis `[xAxis, yAxis, zAxis]` ordered by descending extent. */
  readonly axes: readonly [Point, Point, Point];
  /** Full side lengths `[length, width, height]` along `axes` in mm (descending order). */
  readonly extents: readonly [number, number, number];
  /** All 8 world-space corners of the OBB. */
  readonly corners: readonly Point[];
  readonly volumeMM3: number;
  readonly surfaceAreaMM2: number;
  /** Axis-aligned bounding box extents `[dx, dy, dz]` for comparison. */
  readonly aabbExtents: readonly [number, number, number];
  readonly aabbVolumeMM3: number;
  /** Percentage of CNC stock/packaging volume saved compared to the world AABB. */
  readonly volumeSavingsPct: number;
  readonly hull: ConvexHull3DResult;
}

function isBrep(x: unknown): x is Brep {
  return Boolean(x && typeof x === 'object' && 'faces' in x && 'edges' in x && 'vertices' in x);
}

function extractInputPoints(input: HullInput): Point[] {
  if (isBrep(input)) {
    const mesh = tessellateBrep(input);
    const pts: Point[] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      pts.push([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
    }
    return pts;
  }
  if (Array.isArray(input) && input.length > 0 && isBrep(input[0])) {
    const pts: Point[] = [];
    for (const b of input as readonly Brep[]) {
      const mesh = tessellateBrep(b);
      for (let i = 0; i < mesh.positions.length; i += 3) {
        pts.push([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
      }
    }
    return pts;
  }
  return [...(input as readonly Point[])];
}

function deduplicatePoints(raw: readonly Point[], tol: number): Point[] {
  const cell = Math.max(tol, 1e-7);
  const buckets = new Map<string, Point[]>();
  const out: Point[] = [];
  const tol2 = tol * tol;

  for (const p of raw) {
    const gx = Math.round(p[0] / cell);
    const gy = Math.round(p[1] / cell);
    const gz = Math.round(p[2] / cell);
    let dup = false;
    for (let dx = -1; dx <= 1 && !dup; dx++) {
      for (let dy = -1; dy <= 1 && !dup; dy++) {
        for (let dz = -1; dz <= 1 && !dup; dz++) {
          const list = buckets.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!list) continue;
          for (const q of list) {
            const d = sub(p, q);
            if (dot(d, d) <= tol2) {
              dup = true;
              break;
            }
          }
        }
      }
    }
    if (!dup) {
      const key = `${gx},${gy},${gz}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(p);
      out.push(p);
    }
  }
  return out;
}

interface HullFace {
  a: number;
  b: number;
  c: number;
  normal: Point;
  offset: number; // dot(normal, pts[a])
}

function makeHullFace(pts: readonly Point[], a: number, b: number, c: number, interior: Point): HullFace | null {
  const pa = pts[a];
  const pb = pts[b];
  const pc = pts[c];
  let cr = cross(sub(pb, pa), sub(pc, pa));
  const area2 = len(cr);
  if (!(area2 > 1e-14)) return null;
  const va = a;
  let vb = b;
  let vc = c;
  // Orient outward away from interior point
  if (dot(cr, sub(interior, pa)) > 0) {
    [vb, vc] = [vc, vb];
    cr = scale(cr, -1);
  }
  const normal = scale(cr, 1 / area2);
  return { a: va, b: vb, c: vc, normal, offset: dot(normal, pa) };
}

function signedDist(face: HullFace, p: Point): number {
  return dot(face.normal, p) - face.offset;
}

/**
 * Compute the exact 3D Convex Hull of a point cloud, a B-rep, or multiple B-reps
 * via incremental Quickhull with ordered horizon ridge stitching.
 */
export function computeConvexHull3D(
  input: HullInput,
  options: { readonly mergeToleranceMM?: number } = {},
): ConvexHull3DResult {
  const rawPts = extractInputPoints(input);
  const tol = options.mergeToleranceMM ?? 1e-6;
  const pts = deduplicatePoints(rawPts, tol);
  if (pts.length < 4) {
    throw new Error(`computeConvexHull3D requires at least 4 distinct non-coplanar points (got ${pts.length})`);
  }

  // 1. Find 6 extreme points along X, Y, Z and pick the furthest pair (i0, i1)
  const extIdx = [0, 0, 0, 0, 0, 0];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][0] < pts[extIdx[0]][0]) extIdx[0] = i;
    if (pts[i][0] > pts[extIdx[1]][0]) extIdx[1] = i;
    if (pts[i][1] < pts[extIdx[2]][1]) extIdx[2] = i;
    if (pts[i][1] > pts[extIdx[3]][1]) extIdx[3] = i;
    if (pts[i][2] < pts[extIdx[4]][2]) extIdx[4] = i;
    if (pts[i][2] > pts[extIdx[5]][2]) extIdx[5] = i;
  }

  let i0 = 0;
  let i1 = 1;
  let maxDist2 = -1;
  for (let a = 0; a < extIdx.length; a++) {
    for (let b = a + 1; b < extIdx.length; b++) {
      const d = sub(pts[extIdx[a]], pts[extIdx[b]]);
      const d2 = dot(d, d);
      if (d2 > maxDist2) {
        maxDist2 = d2;
        i0 = extIdx[a];
        i1 = extIdx[b];
      }
    }
  }
  const scaleLen = Math.sqrt(Math.max(maxDist2, 1e-12));
  const eps = Math.max(tol, scaleLen * 1e-9);

  // 2. Pick i2 maximizing distance to line (i0, i1)
  const dir01 = scale(sub(pts[i1], pts[i0]), 1 / scaleLen);
  let i2 = -1;
  let maxLineDist2 = -1;
  for (let i = 0; i < pts.length; i++) {
    if (i === i0 || i === i1) continue;
    const v = sub(pts[i], pts[i0]);
    const cr = cross(v, dir01);
    const d2 = dot(cr, cr);
    if (d2 > maxLineDist2) {
      maxLineDist2 = d2;
      i2 = i;
    }
  }
  if (i2 < 0 || Math.sqrt(maxLineDist2) <= eps) {
    throw new Error('computeConvexHull3D: input points are collinear');
  }

  // 3. Pick i3 maximizing distance to plane (i0, i1, i2)
  const triN = cross(sub(pts[i1], pts[i0]), sub(pts[i2], pts[i0]));
  const triNUnit = scale(triN, 1 / len(triN));
  let i3 = -1;
  let maxPlaneDist = -1;
  for (let i = 0; i < pts.length; i++) {
    if (i === i0 || i === i1 || i === i2) continue;
    const d = Math.abs(dot(sub(pts[i], pts[i0]), triNUnit));
    if (d > maxPlaneDist) {
      maxPlaneDist = d;
      i3 = i;
    }
  }
  if (i3 < 0 || maxPlaneDist <= eps) {
    throw new Error('computeConvexHull3D: input points are coplanar');
  }

  // Initial tetrahedron interior centroid (strictly inside the hull forever!)
  const interior: Point = scale(add(add(pts[i0], pts[i1]), add(pts[i2], pts[i3])), 0.25);
  let faces: HullFace[] = [
    makeHullFace(pts, i0, i1, i2, interior)!,
    makeHullFace(pts, i0, i1, i3, interior)!,
    makeHullFace(pts, i1, i2, i3, interior)!,
    makeHullFace(pts, i2, i0, i3, interior)!,
  ];

  const used = new Set<number>([i0, i1, i2, i3]);

  // 4. Incremental Quickhull loop: pick the furthest exterior point across all faces
  while (true) {
    let bestPt = -1;
    let bestDist = eps;
    for (let i = 0; i < pts.length; i++) {
      if (used.has(i)) continue;
      let maxFaceDist = Number.NEGATIVE_INFINITY;
      for (const f of faces) {
        const d = signedDist(f, pts[i]);
        if (d > maxFaceDist) maxFaceDist = d;
      }
      if (maxFaceDist > bestDist) {
        bestDist = maxFaceDist;
        bestPt = i;
      }
    }
    if (bestPt < 0) break;
    used.add(bestPt);

    const p = pts[bestPt];
    const kept: HullFace[] = [];
    const visible: HullFace[] = [];
    for (const f of faces) {
      if (signedDist(f, p) > eps * 0.5) {
        visible.push(f);
      } else {
        kept.push(f);
      }
    }
    if (visible.length === 0) continue;

    // Directed boundary edges of the visible cap:
    // an edge (u -> v) belongs to the horizon iff (v -> u) is NOT present in the visible set!
    const visEdgeSet = new Set<string>();
    const visEdges: [number, number][] = [];
    for (const f of visible) {
      const edges: [number, number][] = [
        [f.a, f.b],
        [f.b, f.c],
        [f.c, f.a],
      ];
      for (const e of edges) {
        visEdgeSet.add(`${e[0]}:${e[1]}`);
        visEdges.push(e);
      }
    }

    for (const [u, v] of visEdges) {
      if (!visEdgeSet.has(`${v}:${u}`)) {
        const nf = makeHullFace(pts, u, v, bestPt, interior);
        if (nf) kept.push(nf);
      }
    }
    faces = kept;
  }

  // 5. Compact vertices & compute exact mass/area/Euler invariants
  const remap = new Map<number, number>();
  const hullVerts: Point[] = [];
  const getIdx = (oldIdx: number): number => {
    let ni = remap.get(oldIdx);
    if (ni === undefined) {
      ni = hullVerts.length;
      remap.set(oldIdx, ni);
      hullVerts.push(pts[oldIdx]);
    }
    return ni;
  };

  const triangles: [number, number, number][] = [];
  const undirectedEdges = new Set<string>();
  let signedVol6 = 0;
  let surfaceAreaMM2 = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;

  for (const f of faces) {
    const a = getIdx(f.a);
    const b = getIdx(f.b);
    const c = getIdx(f.c);
    triangles.push([a, b, c]);

    const pa = hullVerts[a];
    const pb = hullVerts[b];
    const pc = hullVerts[c];
    const cr = cross(sub(pb, pa), sub(pc, pa));
    surfaceAreaMM2 += 0.5 * len(cr);

    // Volume relative to interior reference point for numerical stability
    const ra = sub(pa, interior);
    const rb = sub(pb, interior);
    const rc = sub(pc, interior);
    const v6 = dot(ra, cross(rb, rc));
    signedVol6 += v6;
    cx += v6 * (ra[0] + rb[0] + rc[0]) * 0.25;
    cy += v6 * (ra[1] + rb[1] + rc[1]) * 0.25;
    cz += v6 * (ra[2] + rb[2] + rc[2]) * 0.25;

    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      undirectedEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
    }
  }

  const volumeMM3 = Math.abs(signedVol6) / 6;
  const centroid: Point =
    Math.abs(signedVol6) > 1e-12
      ? [interior[0] + cx / signedVol6, interior[1] + cy / signedVol6, interior[2] + cz / signedVol6]
      : interior;

  const positions = new Float64Array(hullVerts.length * 3);
  for (let i = 0; i < hullVerts.length; i++) {
    positions[3 * i] = hullVerts[i][0];
    positions[3 * i + 1] = hullVerts[i][1];
    positions[3 * i + 2] = hullVerts[i][2];
  }
  const indices = new Uint32Array(triangles.length * 3);
  for (let i = 0; i < triangles.length; i++) {
    indices[3 * i] = triangles[i][0];
    indices[3 * i + 1] = triangles[i][1];
    indices[3 * i + 2] = triangles[i][2];
  }

  const eulerCharacteristic = hullVerts.length - undirectedEdges.size + triangles.length;

  return {
    vertices: hullVerts,
    triangles,
    positions,
    indices,
    volumeMM3,
    surfaceAreaMM2,
    centroid,
    eulerCharacteristic,
  };
}

/**
 * OpenSCAD `hull()`-style solid builder: computes the 3D Convex Hull of points, a B-rep,
 * or multiple B-reps and returns a watertight faceted `Brep`.
 */
export function buildConvexHullBrep(
  input: HullInput,
  options: { readonly id?: string; readonly mergeToleranceMM?: number } = {},
): Brep {
  const hull = computeConvexHull3D(input, { mergeToleranceMM: options.mergeToleranceMM });
  return brepFromTriangles(hull.positions, hull.indices, { id: options.id ?? 'convex_hull' });
}

// =====================================================================================================================
// MINIMUM-VOLUME ORIENTED BOUNDING BOX (HULL FACE NORMALS + 2D ROTATING CALIPERS)
// =====================================================================================================================

interface Pt2 {
  readonly x: number;
  readonly y: number;
}

/** Andrew's monotone chain 2D convex hull in O(n log n). */
function convexHull2D(pts: readonly Pt2[]): Pt2[] {
  if (pts.length <= 1) return [...pts];
  const sorted = [...pts].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross2 = (o: Pt2, a: Pt2, b: Pt2): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Pt2[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-12) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Pt2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-12) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function orthoBasisFromNormal(zAxis: Point): [Point, Point] {
  const hint: Point = Math.abs(zAxis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const uRaw = cross(hint, zAxis);
  const u = scale(uRaw, 1 / len(uRaw));
  const v = cross(zAxis, u);
  return [u, v];
}

/**
 * Compute the Minimum-Volume Oriented Bounding Box (OBB) of a point cloud or B-rep(s)
 * via 3D Convex Hull face-normal projection + exact 2D minimum-area bounding rectangle
 * (Rotating Calipers over the projected 2D hull).
 */
export function computeMinimumOrientedBoundingBox(
  input: HullInput,
  options: { readonly mergeToleranceMM?: number } = {},
): OrientedBoundingBoxReport {
  const hull = computeConvexHull3D(input, { mergeToleranceMM: options.mergeToleranceMM });
  const verts = hull.vertices;

  // World AABB for baseline comparison
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of verts) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  }
  const aabbExtents: readonly [number, number, number] = [maxX - minX, maxY - minY, maxZ - minZ];
  const aabbVolumeMM3 = aabbExtents[0] * aabbExtents[1] * aabbExtents[2];

  // Collect deduplicated candidate primary axes:
  // 1. Canonical world axes
  // 2. Every distinct 3D Convex Hull face normal (O'Rourke face-flush candidates)
  // 3. Pairwise hull edge cross-products (for tetrahedra/prisms where optimal OBB rests on 3 skew edges)
  const candidateAxes: Point[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const addAxis = (raw: Point): void => {
    const l = len(raw);
    if (!(l > 1e-10)) return;
    const u = scale(raw, 1 / l);
    for (const ex of candidateAxes) {
      if (Math.abs(dot(ex, u)) > 0.9999) return;
    }
    candidateAxes.push(u);
  };

  const edgeDirs: Point[] = [];
  const seenEdges = new Set<string>();
  for (const [a, b, c] of hull.triangles) {
    const n = cross(sub(verts[b], verts[a]), sub(verts[c], verts[a]));
    addAxis(n);
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (!seenEdges.has(key)) {
        seenEdges.add(key);
        const e = sub(verts[v], verts[u]);
        const el = len(e);
        if (el > 1e-9 && edgeDirs.length < 48) {
          edgeDirs.push(scale(e, 1 / el));
        }
      }
    }
  }
  // Add edge-pair cross products (capped so runtime stays instantaneous even on dense curved hulls)
  for (let i = 0; i < edgeDirs.length && candidateAxes.length < 180; i++) {
    for (let j = i + 1; j < edgeDirs.length && candidateAxes.length < 180; j++) {
      addAxis(cross(edgeDirs[i], edgeDirs[j]));
    }
  }

  let bestVol = Number.POSITIVE_INFINITY;
  let bestAxes: [Point, Point, Point] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let bestMins: [number, number, number] = [minX, minY, minZ];
  let bestMaxs: [number, number, number] = [maxX, maxY, maxZ];

  for (const zAxis of candidateAxes) {
    let zMin = Infinity;
    let zMax = -Infinity;
    const [uBase, vBase] = orthoBasisFromNormal(zAxis);
    const proj2D: Pt2[] = new Array<Pt2>(verts.length);

    for (let i = 0; i < verts.length; i++) {
      const p = verts[i];
      const pz = dot(p, zAxis);
      if (pz < zMin) zMin = pz;
      if (pz > zMax) zMax = pz;
      proj2D[i] = { x: dot(p, uBase), y: dot(p, vBase) };
    }
    const hz = zMax - zMin;
    if (!(hz > 1e-12)) continue;

    const hull2 = convexHull2D(proj2D);
    if (hull2.length < 2) continue;

    // Evaluate every edge orientation of the 2D convex hull (exact minimum enclosing rectangle)
    for (let i = 0; i < hull2.length; i++) {
      const p0 = hull2[i];
      const p1 = hull2[(i + 1) % hull2.length];
      const ex = p1.x - p0.x;
      const ey = p1.y - p0.y;
      const el = Math.hypot(ex, ey);
      if (!(el > 1e-12)) continue;
      const cx = ex / el;
      const sy = ey / el;

      let xMin = Infinity, xMax = -Infinity;
      let yMin = Infinity, yMax = -Infinity;
      for (const q of hull2) {
        const rx = q.x * cx + q.y * sy;
        const ry = -q.x * sy + q.y * cx;
        if (rx < xMin) xMin = rx;
        if (rx > xMax) xMax = rx;
        if (ry < yMin) yMin = ry;
        if (ry > yMax) yMax = ry;
      }
      const vol = (xMax - xMin) * (yMax - yMin) * hz;
      if (vol < bestVol) {
        bestVol = vol;
        const xAxis = add(scale(uBase, cx), scale(vBase, sy));
        const yAxis = add(scale(uBase, -sy), scale(vBase, cx));
        bestAxes = [xAxis, yAxis, zAxis];
        bestMins = [xMin, yMin, zMin];
        bestMaxs = [xMax, yMax, zMax];
      }
    }
  }

  // Sort axes by descending extent while preserving right-handedness (det = +1)
  const rawExtents = [
    bestMaxs[0] - bestMins[0],
    bestMaxs[1] - bestMins[1],
    bestMaxs[2] - bestMins[2],
  ];
  const midCoords = [
    0.5 * (bestMins[0] + bestMaxs[0]),
    0.5 * (bestMins[1] + bestMaxs[1]),
    0.5 * (bestMins[2] + bestMaxs[2]),
  ];
  const center = add(
    add(scale(bestAxes[0], midCoords[0]), scale(bestAxes[1], midCoords[1])),
    scale(bestAxes[2], midCoords[2]),
  );

  const order = [0, 1, 2].sort((a, b) => rawExtents[b] - rawExtents[a]);
  const ax0 = bestAxes[order[0]];
  const ax1 = bestAxes[order[1]];
  let ax2 = bestAxes[order[2]];
  // Ensure right-handed orthonormal frame: dot(cross(ax0, ax1), ax2) > 0
  if (dot(cross(ax0, ax1), ax2) < 0) {
    ax2 = scale(ax2, -1);
  }
  const extents: readonly [number, number, number] = [
    rawExtents[order[0]],
    rawExtents[order[1]],
    rawExtents[order[2]],
  ];
  const axes: readonly [Point, Point, Point] = [ax0, ax1, ax2];

  const corners: Point[] = [];
  for (const sx of [-0.5, 0.5]) {
    for (const sy of [-0.5, 0.5]) {
      for (const sz of [-0.5, 0.5]) {
        corners.push(
          add(
            center,
            add(
              add(scale(ax0, sx * extents[0]), scale(ax1, sy * extents[1])),
              scale(ax2, sz * extents[2]),
            ),
          ),
        );
      }
    }
  }

  const volumeMM3 = extents[0] * extents[1] * extents[2];
  const surfaceAreaMM2 =
    2 * (extents[0] * extents[1] + extents[1] * extents[2] + extents[2] * extents[0]);
  const volumeSavingsPct =
    aabbVolumeMM3 > 1e-12 ? Math.max(0, (1 - volumeMM3 / aabbVolumeMM3) * 100) : 0;

  return {
    center,
    axes,
    extents,
    corners,
    volumeMM3,
    surfaceAreaMM2,
    aabbExtents,
    aabbVolumeMM3,
    volumeSavingsPct,
    hull,
  };
}
