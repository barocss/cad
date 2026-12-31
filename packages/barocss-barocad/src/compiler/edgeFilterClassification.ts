/**
 * Semantic edge filter classification for `.barocad` `fillet` and `chamfer`:
 * - Geometric bounds filters: `all | top | bottom | vertical | outer`
 * - Topological boolean-seam filter: `junction` (`nA.*|nB.*` with distinct node IDs `nA !== nB`)
 * - SE(3)-invariant dihedral sign filters: `concave | convex` (with `1°` tangent deadzone)
 */
import type { DisplayEdge, DisplayMesh } from '@barocss/cad-model/engine';
import type { BarocadEdgeFilter } from './types.js';

type Vec3 = readonly [number, number, number];

export const EDGE_FILTER_CANDIDATES: readonly BarocadEdgeFilter[] = [
  'all',
  'top',
  'bottom',
  'vertical',
  'outer',
  'front',
  'back',
  'left',
  'right',
  'junction',
  'concave',
  'convex',
  'horizontal',
];

const DIR_FILTER_AXIS: Readonly<Partial<Record<BarocadEdgeFilter, readonly [0 | 1 | 2, 1 | -1]>>> = {
  top: [2, 1],
  bottom: [2, -1],
  front: [0, 1],
  back: [0, -1],
  left: [1, 1],
  right: [1, -1],
};

export type EdgeDihedralClass = 'convex' | 'concave' | 'smooth';

const DIHEDRAL_DEADZONE_DEG = 2.0;
const SIGNED_DOT_EPS = 1e-6;
const MAX_DIHEDRAL_SAMPLES = 24;

/** True when a persistent B-Rep edge name joins at least two distinct `n<id>.` feature nodes. */
export function isJunctionEdgeName(edgeName: string): boolean {
  const nodeIds = new Set<string>();
  for (const part of edgeName.split('|')) {
    const m = part.trim().match(/^n(\d+)\./);
    if (m) nodeIds.add(m[1]);
  }
  return nodeIds.size >= 2;
}

interface TriData {
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly ia: number;
  readonly ib: number;
  readonly ic: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

function unitVec3(x: number, y: number, z: number): Vec3 | null {
  const len = Math.hypot(x, y, z);
  return len > 1e-9 ? [x / len, y / len, z / len] : null;
}

function distPointSegSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const denom = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (denom > 1e-18) {
    t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / denom;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dy * dy + dz * dz;
}

export function buildFaceTriangles(mesh: DisplayMesh): Map<number, TriData[]> {
  const map = new Map<number, TriData[]>();
  const pos = mesh.positions;
  const idx = mesh.indices;
  const fov = mesh.faceOfVertex;
  const triCount = Math.floor(idx.length / 3);
  for (let t = 0; t < triCount; t++) {
    const ia = idx[t * 3];
    const ib = idx[t * 3 + 1];
    const ic = idx[t * 3 + 2];
    const fa = fov[ia];
    if (fa < 0 || fa !== fov[ib] || fa !== fov[ic]) continue;
    const ax = pos[ia * 3], ay = pos[ia * 3 + 1], az = pos[ia * 3 + 2];
    const bx = pos[ib * 3], by = pos[ib * 3 + 1], bz = pos[ib * 3 + 2];
    const cx = pos[ic * 3], cy = pos[ic * 3 + 1], cz = pos[ic * 3 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz <= 1e-18) continue;
    let list = map.get(fa);
    if (!list) {
      list = [];
      map.set(fa, list);
    }
    list.push({ ax, ay, az, bx, by, bz, cx, cy, cz, ia, ib, ic, nx, ny, nz });
  }
  return map;
}

interface SegmentFaceSample {
  readonly normal: Vec3;
  readonly intoFace: Vec3;
}

function sampleFaceAtSegment(
  mesh: DisplayMesh,
  tris: readonly TriData[] | undefined,
  p0: Vec3,
  p1: Vec3,
  segDir: Vec3,
  tolSq: number,
  fallbackTolSq: number,
): SegmentFaceSample | null {
  if (!tris || tris.length === 0) return null;
  const mx = 0.5 * (p0[0] + p1[0]);
  const my = 0.5 * (p0[1] + p1[1]);
  const mz = 0.5 * (p0[2] + p1[2]);

  const evalTri = (
    tri: TriData,
    v0Idx: number,
    v1Idx: number,
    qx: number,
    qy: number,
    qz: number,
  ): SegmentFaceSample | null => {
    const dx = qx - mx;
    const dy = qy - my;
    const dz = qz - mz;
    const proj = dx * segDir[0] + dy * segDir[1] + dz * segDir[2];
    const intoFace = unitVec3(dx - segDir[0] * proj, dy - segDir[1] * proj, dz - segDir[2] * proj);
    if (!intoFace) return null;

    const geoNormal = unitVec3(tri.nx, tri.ny, tri.nz);
    if (!geoNormal) return null;
    const nArr = mesh.normals;
    let normal: Vec3 = geoNormal;
    if (nArr && (v0Idx + 1) * 3 <= nArr.length && (v1Idx + 1) * 3 <= nArr.length) {
      const avg = unitVec3(
        nArr[v0Idx * 3] + nArr[v1Idx * 3],
        nArr[v0Idx * 3 + 1] + nArr[v1Idx * 3 + 1],
        nArr[v0Idx * 3 + 2] + nArr[v1Idx * 3 + 2],
      );
      if (avg && avg[0] * geoNormal[0] + avg[1] * geoNormal[1] + avg[2] * geoNormal[2] > 0.25) {
        normal = avg;
      }
    }
    return { normal, intoFace };
  };

  let bestTri: TriData | null = null;
  let bestOppX = 0, bestOppY = 0, bestOppZ = 0;
  let bestV0 = 0, bestV1 = 0;
  let bestScore = Infinity;

  // Exact vertex-pair match against the 3 edges of each face triangle.
  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    const verts: readonly [number, number, number, number][] = [
      [tri.ax, tri.ay, tri.az, tri.ia],
      [tri.bx, tri.by, tri.bz, tri.ib],
      [tri.cx, tri.cy, tri.cz, tri.ic],
    ];
    for (let e = 0; e < 3; e++) {
      const a = verts[e];
      const b = verts[(e + 1) % 3];
      const q = verts[(e + 2) % 3];
      const d00 = (a[0] - p0[0]) ** 2 + (a[1] - p0[1]) ** 2 + (a[2] - p0[2]) ** 2;
      const d11 = (b[0] - p1[0]) ** 2 + (b[1] - p1[1]) ** 2 + (b[2] - p1[2]) ** 2;
      const sFwd = Math.max(d00, d11);
      if (sFwd <= tolSq && sFwd < bestScore) {
        bestScore = sFwd;
        bestTri = tri;
        bestV0 = a[3]; bestV1 = b[3];
        bestOppX = q[0]; bestOppY = q[1]; bestOppZ = q[2];
      }
      const d01 = (a[0] - p1[0]) ** 2 + (a[1] - p1[1]) ** 2 + (a[2] - p1[2]) ** 2;
      const d10 = (b[0] - p0[0]) ** 2 + (b[1] - p0[1]) ** 2 + (b[2] - p0[2]) ** 2;
      const sRev = Math.max(d01, d10);
      if (sRev <= tolSq && sRev < bestScore) {
        bestScore = sRev;
        bestTri = tri;
        bestV0 = a[3]; bestV1 = b[3];
        bestOppX = q[0]; bestOppY = q[1]; bestOppZ = q[2];
      }
    }
  }
  if (bestTri) {
    return evalTri(bestTri, bestV0, bestV1, bestOppX, bestOppY, bestOppZ);
  }

  // Fallback for T-junction or subdivided edge segments: nearest triangle edge containing midpoint `m`.
  bestScore = fallbackTolSq;
  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    const verts: readonly [number, number, number, number][] = [
      [tri.ax, tri.ay, tri.az, tri.ia],
      [tri.bx, tri.by, tri.bz, tri.ib],
      [tri.cx, tri.cy, tri.cz, tri.ic],
    ];
    for (let e = 0; e < 3; e++) {
      const a = verts[e];
      const b = verts[(e + 1) % 3];
      const q = verts[(e + 2) % 3];
      const dSq = distPointSegSq(mx, my, mz, a[0], a[1], a[2], b[0], b[1], b[2]);
      if (dSq <= bestScore) {
        bestScore = dSq;
        bestTri = tri;
        bestV0 = a[3]; bestV1 = b[3];
        bestOppX = q[0]; bestOppY = q[1]; bestOppZ = q[2];
      }
    }
  }
  if (!bestTri) return null;
  return evalTri(bestTri, bestV0, bestV1, bestOppX, bestOppY, bestOppZ);
}

/**
 * Classifies a display edge as `'convex'`, `'concave'`, or `'smooth'` (deadzone `<= 1°` or mixed)
 * using outward face normals and interior edge-bisector vectors (`SE(3)`-invariant).
 */
export function classifyEdgeDihedral(
  mesh: DisplayMesh,
  edge: DisplayEdge,
  trisByFace: ReadonlyMap<number, readonly TriData[]>,
  segmentsByEdge: ReadonlyMap<number, readonly [Vec3, Vec3][]>,
  tol: number,
): EdgeDihedralClass {
  if (edge.boundary || !edge.faces || edge.faces.length < 2) return 'smooth';
  const [fa, fb] = edge.faces;
  if (fa < 0 || fb < 0 || fa === fb) return 'smooth';
  const rawSegs = segmentsByEdge.get(edge.index);
  const segs: readonly [Vec3, Vec3][] = rawSegs && rawSegs.length > 0
    ? rawSegs
    : [[edge.a, edge.b]];
  const sampleCount = Math.min(segs.length, MAX_DIHEDRAL_SAMPLES);
  const tolSq = tol * tol;

  let convexVotes = 0;
  let concaveVotes = 0;
  for (let i = 0; i < sampleCount; i++) {
    const segIdx = sampleCount === segs.length
      ? i
      : Math.min(segs.length - 1, Math.round((i * (segs.length - 1)) / Math.max(1, sampleCount - 1)));
    const [p0, p1] = segs[segIdx];
    const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    if (segLen <= 1e-9) continue;
    const segDir: Vec3 = [(p1[0] - p0[0]) / segLen, (p1[1] - p0[1]) / segLen, (p1[2] - p0[2]) / segLen];
    const fallbackTol = Math.max(tol * 4, segLen * 0.01);
    const fbSq = fallbackTol * fallbackTol;
    const sa = sampleFaceAtSegment(mesh, trisByFace.get(fa), p0, p1, segDir, tolSq, fbSq);
    const sb = sampleFaceAtSegment(mesh, trisByFace.get(fb), p0, p1, segDir, tolSq, fbSq);
    if (!sa || !sb) continue;
    const cosAng = Math.max(-1, Math.min(1,
      sa.normal[0] * sb.normal[0] + sa.normal[1] * sb.normal[1] + sa.normal[2] * sb.normal[2],
    ));
    const dihedralDeg = Math.acos(cosAng) * (180 / Math.PI);
    if (dihedralDeg <= DIHEDRAL_DEADZONE_DEG) continue;
    // Each face points into its own interior; positive projection onto the neighbor's outward normal => concave valley.
    const signedSum =
      sa.normal[0] * sb.intoFace[0] + sa.normal[1] * sb.intoFace[1] + sa.normal[2] * sb.intoFace[2]
      + sb.normal[0] * sa.intoFace[0] + sb.normal[1] * sa.intoFace[1] + sb.normal[2] * sa.intoFace[2];
    if (signedSum > SIGNED_DOT_EPS) concaveVotes++;
    else if (signedSum < -SIGNED_DOT_EPS) convexVotes++;
  }
  if (concaveVotes > 0 && convexVotes === 0) return 'concave';
  if (convexVotes > 0 && concaveVotes === 0) return 'convex';
  return 'smooth';
}

export function collectEdgeSegments(mesh: DisplayMesh): Map<number, [Vec3, Vec3][]> {
  const segsByEdge = new Map<number, [Vec3, Vec3][]>();
  const lines = mesh.edgeLines;
  const segOf = mesh.edgeOfSegment;
  const segCount = Math.min(Math.floor(lines.length / 6), Math.floor(segOf.length / 2));
  for (let s = 0; s < segCount; s++) {
    const eIdx = segOf[s * 2];
    let arr = segsByEdge.get(eIdx);
    if (!arr) {
      arr = [];
      segsByEdge.set(eIdx, arr);
    }
    const off = s * 6;
    arr.push([
      [lines[off], lines[off + 1], lines[off + 2]],
      [lines[off + 3], lines[off + 4], lines[off + 5]],
    ]);
  }
  return segsByEdge;
}

export function filterTargetEdges(mesh: DisplayMesh, filter: BarocadEdgeFilter): string[] {
  const edges = mesh.edges ?? [];
  if (edges.length === 0) return [];
  if (filter === 'all') {
    const { min, max } = mesh.bounds;
    const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const dihedralTol = Math.max(1e-4, Math.min(1e-2, diag * 1e-5));
    const trisByFace = buildFaceTriangles(mesh);
    const segsByEdge = collectEdgeSegments(mesh);
    const nonSmooth: string[] = [];
    const fallbackAll: string[] = [];
    for (const e of edges) {
      const name = e.names?.[0];
      if (!name) continue;
      if (!fallbackAll.includes(name)) fallbackAll.push(name);
      if (e.faces && e.faces.length >= 2 && classifyEdgeDihedral(mesh, e, trisByFace, segsByEdge, dihedralTol) === 'smooth') {
        continue;
      }
      if (!nonSmooth.includes(name)) nonSmooth.push(name);
    }
    return nonSmooth.length > 0 ? nonSmooth : fallbackAll;
  }
  if (filter === 'junction') {
    const out: string[] = [];
    for (const e of edges) {
      const name = e.names?.[0];
      if (!name) continue;
      if (e.names.some(isJunctionEdgeName) && !out.includes(name)) out.push(name);
    }
    return out;
  }
  if (filter === 'horizontal') {
    const { min, max } = mesh.bounds;
    const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const dihedralTol = Math.max(1e-4, Math.min(1e-2, diag * 1e-5));
    const trisByFace = buildFaceTriangles(mesh);
    const segsByEdge = collectEdgeSegments(mesh);
    const out: string[] = [];
    for (const e of edges) {
      const name = e.names?.[0];
      if (!name) continue;
      const rawSegs = segsByEdge.get(e.index);
      const segs: readonly [Vec3, Vec3][] = rawSegs && rawSegs.length > 0 ? rawSegs : [[e.a, e.b]];
      let hasLen = false;
      let allHoriz = true;
      for (const [p0, p1] of segs) {
        const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        if (len <= 1e-9) continue;
        hasLen = true;
        if (Math.abs(p1[2] - p0[2]) / len > 1e-3) {
          allHoriz = false;
          break;
        }
      }
      if (!hasLen || !allHoriz) continue;
      if (e.faces && e.faces.length >= 2 && classifyEdgeDihedral(mesh, e, trisByFace, segsByEdge, dihedralTol) === 'smooth') {
        continue;
      }
      if (!out.includes(name)) out.push(name);
    }
    return out;
  }
  if (filter === 'concave' || filter === 'convex') {
    const { min, max } = mesh.bounds;
    const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const tol = Math.max(1e-4, Math.min(1e-2, diag * 1e-5));
    const trisByFace = buildFaceTriangles(mesh);
    const segsByEdge = collectEdgeSegments(mesh);
    const out: string[] = [];
    for (const e of edges) {
      const name = e.names?.[0];
      if (!name) continue;
      if (classifyEdgeDihedral(mesh, e, trisByFace, segsByEdge, tol) === filter && !out.includes(name)) {
        out.push(name);
      }
    }
    return out;
  }

  const tol = 1e-3;
  const { min, max } = mesh.bounds;
  const minX = min[0];
  const maxX = max[0];
  const minY = min[1];
  const maxY = max[1];
  const minZ = min[2];
  const maxZ = max[2];

  let curvedPointsByEdge: Map<number, Vec3[]> | null = null;
  const getCurvedPoints = (edgeIndex: number): readonly Vec3[] => {
    if (!curvedPointsByEdge) {
      curvedPointsByEdge = new Map();
      const lines = mesh.edgeLines;
      const segOf = mesh.edgeOfSegment;
      const segCount = Math.min(Math.floor(lines.length / 6), Math.floor(segOf.length / 2));
      for (let s = 0; s < segCount; s++) {
        const eIdx = segOf[s * 2];
        let arr = curvedPointsByEdge.get(eIdx);
        if (!arr) {
          arr = [];
          curvedPointsByEdge.set(eIdx, arr);
        }
        const off = s * 6;
        arr.push([lines[off], lines[off + 1], lines[off + 2]]);
        arr.push([lines[off + 3], lines[off + 4], lines[off + 5]]);
      }
    }
    return curvedPointsByEdge.get(edgeIndex) ?? [];
  };

  const onOuterXY = (p: Vec3): boolean =>
    Math.abs(p[0] - minX) <= tol ||
    Math.abs(p[0] - maxX) <= tol ||
    Math.abs(p[1] - minY) <= tol ||
    Math.abs(p[1] - maxY) <= tol;

  const collectPlanarCapFaces = (
    trisByFace: ReadonlyMap<number, TriData[]>,
    axisIdx: 0 | 1 | 2,
    sign: 1 | -1,
    planarityTol: number,
  ): {
    readonly planarFaces: { readonly faceIdx: number; readonly normal: Vec3; readonly centroid: Vec3; readonly align: number }[];
    readonly hasAlignedExtremeFace: boolean;
  } => {
    const planarFaces: { readonly faceIdx: number; readonly normal: Vec3; readonly centroid: Vec3; readonly align: number }[] = [];
    let hasAlignedExtremeFace = false;
    const extremeCoord = sign > 0 ? max[axisIdx] : min[axisIdx];
    for (const [faceIdx, tris] of trisByFace) {
      let snx = 0, sny = 0, snz = 0;
      let areaSum = 0;
      let cx = 0, cy = 0, cz = 0;
      for (const t of tris) {
        const a2 = Math.hypot(t.nx, t.ny, t.nz);
        if (a2 <= 1e-12) continue;
        snx += t.nx; sny += t.ny; snz += t.nz;
        areaSum += a2;
        cx += a2 * (t.ax + t.bx + t.cx) / 3;
        cy += a2 * (t.ay + t.by + t.cy) / 3;
        cz += a2 * (t.az + t.bz + t.cz) / 3;
      }
      if (!(areaSum > 1e-12)) continue;
      const n = unitVec3(snx, sny, snz);
      if (!n) continue;
      const c: Vec3 = [cx / areaSum, cy / areaSum, cz / areaSum];
      let isPlanar = true;
      for (const t of tris) {
        const tn = unitVec3(t.nx, t.ny, t.nz);
        if (!tn || tn[0] * n[0] + tn[1] * n[1] + tn[2] * n[2] < 0.998) {
          isPlanar = false;
          break;
        }
        const da = Math.abs((t.ax - c[0]) * n[0] + (t.ay - c[1]) * n[1] + (t.az - c[2]) * n[2]);
        const db = Math.abs((t.bx - c[0]) * n[0] + (t.by - c[1]) * n[1] + (t.bz - c[2]) * n[2]);
        const dc = Math.abs((t.cx - c[0]) * n[0] + (t.cy - c[1]) * n[1] + (t.cz - c[2]) * n[2]);
        if (da > planarityTol || db > planarityTol || dc > planarityTol) {
          isPlanar = false;
          break;
        }
      }
      if (!isPlanar) continue;
      const align = sign * n[axisIdx];
      if (align >= 0.999 && (sign > 0 ? c[axisIdx] >= extremeCoord - tol : c[axisIdx] <= extremeCoord + tol)) {
        hasAlignedExtremeFace = true;
      }
      if (align > 0.35) {
        planarFaces.push({ faceIdx, normal: n, centroid: c, align });
      }
    }
    return { planarFaces, hasAlignedExtremeFace };
  };

  const dirAxis = DIR_FILTER_AXIS[filter];
  if (dirAxis) {
    const [axisIdx, sign] = dirAxis;
    const trisByFace = buildFaceTriangles(mesh);
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    const planarityTol = Math.max(1e-3, diag * 1e-4);
    const { planarFaces, hasAlignedExtremeFace } = collectPlanarCapFaces(trisByFace, axisIdx, sign, planarityTol);

    if (!hasAlignedExtremeFace && planarFaces.length > 0) {
      // Rotated/tilted body: pick the planar cap face most aligned with the target axis direction
      // (breaking ties within 0.02 by extreme centroid coordinate) plus coplanar sibling faces (#5934, #6118).
      let best = planarFaces[0];
      for (let i = 1; i < planarFaces.length; i++) {
        const cand = planarFaces[i];
        if (cand.align > best.align + 0.02) {
          best = cand;
        } else if (Math.abs(cand.align - best.align) <= 0.02 && sign * cand.centroid[axisIdx] > sign * best.centroid[axisIdx]) {
          best = cand;
        }
      }
      const chosenFaces = new Set<number>();
      for (const pf of planarFaces) {
        const nDot = pf.normal[0] * best.normal[0] + pf.normal[1] * best.normal[1] + pf.normal[2] * best.normal[2];
        const planeDelta = Math.abs(
          (pf.centroid[0] - best.centroid[0]) * best.normal[0]
          + (pf.centroid[1] - best.centroid[1]) * best.normal[1]
          + (pf.centroid[2] - best.centroid[2]) * best.normal[2],
        );
        if (nDot >= 1 - 1e-3 && planeDelta <= Math.max(1e-2, planarityTol)) {
          chosenFaces.add(pf.faceIdx);
        }
      }
      const outTilted: string[] = [];
      for (const e of edges) {
        const name = e.names?.[0];
        if (!name || !e.faces?.length) continue;
        if (e.faces.some((fi) => chosenFaces.has(fi)) && !outTilted.includes(name)) {
          outTilted.push(name);
        }
      }
      if (outTilted.length > 0) return outTilted;
    }
  }

  const out: string[] = [];
  let outerTrisByFace: Map<number, TriData[]> | null = null;
  let outerSegsByEdge: Map<number, [Vec3, Vec3][]> | null = null;
  let outerDihedralTol = 0;
  for (const e of edges) {
    const name = e.names?.[0];
    if (!name) continue;
    const a = e.a;
    const b = e.b;
    let match = false;
    if (dirAxis) {
      const [axisIdx, sign] = dirAxis;
      const onExt = sign > 0
        ? (v: number) => v >= max[axisIdx] - tol
        : (v: number) => v <= min[axisIdx] + tol;
      if (onExt(a[axisIdx]) && onExt(b[axisIdx])) {
        if (e.straight) {
          match = true;
        } else {
          const pts = getCurvedPoints(e.index);
          match = pts.length === 0 || pts.every((p) => onExt(p[axisIdx]));
        }
      }
    } else if (filter === 'vertical') {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      match = len > 1e-6 && Math.abs(dz) / len >= 0.985;
      if (match && e.faces && e.faces.length >= 2) {
        if (!outerTrisByFace || !outerSegsByEdge) {
          const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
          outerDihedralTol = Math.max(1e-4, Math.min(1e-2, diag * 1e-5));
          outerTrisByFace = buildFaceTriangles(mesh);
          outerSegsByEdge = collectEdgeSegments(mesh);
        }
        if (classifyEdgeDihedral(mesh, e, outerTrisByFace, outerSegsByEdge, outerDihedralTol) === 'smooth') {
          match = false;
        }
      }
    } else if (filter === 'outer') {
      if (e.straight) {
        const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        match = onOuterXY(a) && onOuterXY(b) && onOuterXY(mid);
      } else {
        if (onOuterXY(a) || onOuterXY(b)) {
          match = true;
        } else {
          const pts = getCurvedPoints(e.index);
          match = pts.some(onOuterXY);
        }
      }
      if (match && e.faces && e.faces.length >= 2) {
        if (!outerTrisByFace || !outerSegsByEdge) {
          const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
          outerDihedralTol = Math.max(1e-4, Math.min(1e-2, diag * 1e-5));
          outerTrisByFace = buildFaceTriangles(mesh);
          outerSegsByEdge = collectEdgeSegments(mesh);
        }
        if (classifyEdgeDihedral(mesh, e, outerTrisByFace, outerSegsByEdge, outerDihedralTol) === 'smooth') {
          match = false;
        }
      }
    }
    if (match && !out.includes(name)) out.push(name);
  }
  // Fallback for rotated/tilted bodies (#5872): when `edges=vertical` matches 0 world-Z edges,
  // align against the body's most +Z-aligned planar cap normal so rotated boxes/prisms select their 4 side edges.
  if (out.length === 0 && filter === 'vertical') {
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    const planarityTol = Math.max(1e-3, diag * 1e-4);
    const dihedralTol = Math.max(1e-4, Math.min(1e-2, diag * 1e-5));
    const trisByFace = outerTrisByFace ?? buildFaceTriangles(mesh);
    const { planarFaces } = collectPlanarCapFaces(trisByFace, 2, 1, planarityTol);
    if (planarFaces.length > 0) {
      let best = planarFaces[0];
      for (let i = 1; i < planarFaces.length; i++) {
        const cand = planarFaces[i];
        if (cand.align > best.align + 0.02 || (Math.abs(cand.align - best.align) <= 0.02 && cand.centroid[2] > best.centroid[2])) {
          best = cand;
        }
      }
      const up = best.normal;
      const segsByEdge = outerSegsByEdge ?? collectEdgeSegments(mesh);
      for (const e of edges) {
        const name = e.names?.[0];
        if (!name || !e.straight) continue;
        const dx = e.b[0] - e.a[0];
        const dy = e.b[1] - e.a[1];
        const dz = e.b[2] - e.a[2];
        const len = Math.hypot(dx, dy, dz);
        if (!(len > 1e-6)) continue;
        if (Math.abs(dx * up[0] + dy * up[1] + dz * up[2]) / len < 0.985) continue;
        if (e.faces && e.faces.length >= 2 && classifyEdgeDihedral(mesh, e, trisByFace, segsByEdge, dihedralTol) === 'smooth') {
          continue;
        }
        if (!out.includes(name)) out.push(name);
      }
    }
  }
  // Fallback for curved/arched tops & bottoms (#5967, #5872) and tilted cap faces where no single
  // horizontal planar face sits entirely at maxZ/minZ: select non-smooth boundary rim edges of
  // upward/downward-facing extreme faces reaching maxZ/minZ without picking opposite-extreme edges.
  if (out.length === 0 && dirAxis) {
    const [axisIdx, sign] = dirAxis;
    const isPos = sign > 0;
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    const dihedralTol = Math.max(1e-4, Math.min(1e-2, diag * 1e-5));
    const trisByFace = outerTrisByFace ?? buildFaceTriangles(mesh);
    const segsByEdge = outerSegsByEdge ?? collectEdgeSegments(mesh);
    const extremeFaces = new Set<number>();
    for (const [fIdx, tris] of trisByFace) {
      let nx = 0, ny = 0, nz = 0;
      let fMinC = Infinity;
      let fMaxC = -Infinity;
      for (let i = 0; i < tris.length; i++) {
        const t = tris[i];
        nx += t.nx;
        ny += t.ny;
        nz += t.nz;
        const ca = axisIdx === 0 ? t.ax : axisIdx === 1 ? t.ay : t.az;
        const cb = axisIdx === 0 ? t.bx : axisIdx === 1 ? t.by : t.bz;
        const cc = axisIdx === 0 ? t.cx : axisIdx === 1 ? t.cy : t.cz;
        if (ca < fMinC) fMinC = ca;
        if (cb < fMinC) fMinC = cb;
        if (cc < fMinC) fMinC = cc;
        if (ca > fMaxC) fMaxC = ca;
        if (cb > fMaxC) fMaxC = cb;
        if (cc > fMaxC) fMaxC = cc;
      }
      const nUnit = unitVec3(nx, ny, nz);
      if (!nUnit) continue;
      if (isPos ? (fMaxC >= max[axisIdx] - tol && nUnit[axisIdx] > 0.35) : (fMinC <= min[axisIdx] + tol && nUnit[axisIdx] < -0.35)) {
        extremeFaces.add(fIdx);
      }
    }
    if (extremeFaces.size > 0) {
      const rimCandidates: { readonly name: string; readonly horizCurved: boolean; readonly sloped: boolean }[] = [];
      for (const e of edges) {
        const name = e.names?.[0];
        if (!name || !e.faces || !e.faces.some((f) => extremeFaces.has(f))) continue;
        if (e.faces.length >= 2 && classifyEdgeDihedral(mesh, e, trisByFace, segsByEdge, dihedralTol) === 'smooth') {
          continue;
        }
        let eMinC = Math.min(e.a[axisIdx], e.b[axisIdx]);
        let eMaxC = Math.max(e.a[axisIdx], e.b[axisIdx]);
        if (!e.straight) {
          for (const p of getCurvedPoints(e.index)) {
            if (p[axisIdx] < eMinC) eMinC = p[axisIdx];
            if (p[axisIdx] > eMaxC) eMaxC = p[axisIdx];
          }
        }
        if (isPos ? eMaxC <= min[axisIdx] + tol : eMinC >= max[axisIdx] - tol) continue;
        const flat = eMaxC - eMinC <= tol;
        rimCandidates.push({ name, horizCurved: !e.straight && flat, sloped: !flat });
      }
      // On partial-revolve domes/cones (#5872), prefer flat curved shoulder/rim edges over sloped meridian cut edges
      // terminating at the revolution apex while preserving arched extrusion rims (#5967, which have no horizCurved rim).
      const hasHorizCurved = rimCandidates.some((c) => c.horizCurved);
      const hasSloped = rimCandidates.some((c) => c.sloped);
      const chosen = hasHorizCurved && hasSloped ? rimCandidates.filter((c) => c.horizCurved) : rimCandidates;
      for (const c of chosen) {
        if (!out.includes(c.name)) out.push(c.name);
      }
    }
  }
  // #5915 Fallback for axial primitives (e.g. `cylinder axis=x|y`, `cone axis=x|y`, XZ/YZ extrusions):
  // when world-Z `top`/`bottom` matches 0 edges, match semantic `.top`/`.bottom` B-Rep cap edges (and if
  // caps were renamed, fall back to closed non-straight cap loops lying strictly on Y or X extrema).
  if (out.length === 0 && (filter === 'top' || filter === 'bottom')) {
    const capRe = filter === 'top'
      ? /(?:^|\|)[^|]*\.top(?:#\d+)?(?:\||$)/
      : /(?:^|\|)[^|]*\.bottom(?:#\d+)?(?:\||$)/;
    for (const e of edges) {
      const name = e.names?.[0];
      if (!name) continue;
      if (e.names.some((nm) => capRe.test(nm)) && !out.includes(name)) {
        out.push(name);
      }
    }
    if (out.length === 0) {
      const tryAxisCap = (axisIdx: 0 | 1, targetCoord: number): boolean => {
        const matched: string[] = [];
        for (const e of edges) {
          const name = e.names?.[0];
          if (!name || e.straight) continue;
          if (Math.abs(e.a[axisIdx] - targetCoord) <= tol && Math.abs(e.b[axisIdx] - targetCoord) <= tol) {
            const pts = getCurvedPoints(e.index);
            if (pts.length === 0 || pts.every((p) => Math.abs(p[axisIdx] - targetCoord) <= tol)) {
              if (!matched.includes(name)) matched.push(name);
            }
          }
        }
        if (matched.length > 0) {
          for (const m of matched) out.push(m);
          return true;
        }
        return false;
      };
      if (!tryAxisCap(1, filter === 'top' ? maxY : minY)) {
        tryAxisCap(0, filter === 'top' ? maxX : minX);
      }
    }
  }
  return out;
}
