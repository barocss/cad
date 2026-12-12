// Pure-TS Midsurface Analysis & Flat-Wall T / X / L Joint Detection (#24556, #3363):
// Detects opposing thin-wall planar face pairs (grouping split coplanar faces across junctions),
// certifies solid-interior occupancy via exact Möller-Trumbore ray parity (rejecting air gaps),
// computes mid-plane geometry & thickness, and classifies 3D wall intersections into L, T, and X joints
// with exact 3D joint line segments. Zero node:* imports.
import { faceGeometry, tessellateBrep } from '@barocss/cad/brep';
import type { Brep, BrepFace, Vec3 } from '@barocss/cad';

export type MidsurfaceJointKind = 'L' | 'T' | 'X';

export interface MidsurfaceAnalysisOptions {
  /** Minimum detectable wall thickness in mm (default: 0.1). */
  readonly minThicknessMm?: number;
  /** Maximum detectable wall thickness in mm (default: 25). */
  readonly maxThicknessMm?: number;
  /** Angular tolerance for parallel / anti-parallel wall normals in degrees (default: 2.0). */
  readonly normalToleranceDeg?: number;
  /** Coplanar face merging offset tolerance in mm (default: 0.05). */
  readonly coplanarToleranceMm?: number;
  /** Minimum 2D overlap ratio relative to the smaller opposing sheet area (default: 0.15). */
  readonly minOverlapRatio?: number;
  /** Minimum 3D joint line length in mm (default: 1.0). */
  readonly minJointLengthMm?: number;
  /** Extra reach tolerance in mm when clipping mid-planes to meet at outer wall faces (default: 0.25). */
  readonly junctionToleranceMm?: number;
}

export interface MidsurfaceBounds2D {
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
}

export interface MidsurfaceWall {
  readonly id: string;
  readonly planeOrigin: Vec3;
  readonly normal: Vec3;
  readonly uAxis: Vec3;
  readonly vAxis: Vec3;
  readonly thicknessMm: number;
  readonly areaMm2: number;
  readonly bounds2D: MidsurfaceBounds2D;
  /** Four 3D corners of the mid-plane rectangle in CCW order. */
  readonly corners3D: readonly [Vec3, Vec3, Vec3, Vec3];
  /** Planar face IDs/names on the +normal side of the thin wall. */
  readonly faceIdsA: readonly string[];
  /** Planar face IDs/names on the -normal side of the thin wall. */
  readonly faceIdsB: readonly string[];
}

export interface MidsurfaceJoint {
  readonly id: string;
  readonly kind: MidsurfaceJointKind;
  readonly start: Vec3;
  readonly end: Vec3;
  readonly lengthMm: number;
  readonly direction: Vec3;
  /** Dihedral angle between the intersecting mid-planes in degrees (0, 90]. */
  readonly angleDeg: number;
  readonly wallIds: readonly [string, string];
  /** For T-joints: ID of the continuous through-wall. */
  readonly throughWallId?: string;
  /** For T-joints: ID of the terminating branch wall. */
  readonly branchWallId?: string;
}

export interface MidsurfaceAnalysisSummary {
  readonly wallCount: number;
  readonly jointCount: number;
  readonly lJointCount: number;
  readonly tJointCount: number;
  readonly xJointCount: number;
  readonly minThicknessMm: number;
  readonly maxThicknessMm: number;
  readonly meanThicknessMm: number;
  readonly totalMidsurfaceAreaMm2: number;
}

export interface MidsurfaceAnalysisResult {
  readonly walls: readonly MidsurfaceWall[];
  readonly joints: readonly MidsurfaceJoint[];
  readonly summary: MidsurfaceAnalysisSummary;
}

interface PlanarFacePatch {
  readonly faceId: string;
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly offset: number;
  readonly points3D: readonly Vec3[];
}

interface CoplanarSheet {
  readonly id: number;
  readonly normal: Vec3;
  readonly offset: number;
  readonly origin: Vec3;
  readonly uAxis: Vec3;
  readonly vAxis: Vec3;
  readonly faceIds: readonly string[];
  readonly bounds2D: MidsurfaceBounds2D;
  readonly areaMm2: number;
}

const DEFAULT_MIN_THICKNESS_MM = 0.1;
const DEFAULT_MAX_THICKNESS_MM = 25;
const DEFAULT_NORMAL_TOL_DEG = 2.0;
const DEFAULT_COPLANAR_TOL_MM = 0.05;
const DEFAULT_MIN_OVERLAP_RATIO = 0.15;
const DEFAULT_MIN_JOINT_LENGTH_MM = 1.0;
const DEFAULT_JUNCTION_TOL_MM = 0.25;
const RAY_DIR_PRIMARY: Vec3 = Object.freeze([0.5773502691896258, 0.5773502691896258, 0.5773502691896258]) as Vec3;
const RAY_DIR_SECONDARY: Vec3 = Object.freeze([-0.2672612419124244, 0.8017837257372732, 0.5345224838248488]) as Vec3;
const RAY_DIR_TERTIARY: Vec3 = Object.freeze([0.7071067811865475, -0.5, 0.5]) as Vec3;
const PROBE_RAY_DIRS: readonly Vec3[] = Object.freeze([RAY_DIR_PRIMARY, RAY_DIR_SECONDARY, RAY_DIR_TERTIARY]);

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function len3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function unit3(a: Vec3): Vec3 {
  const l = len3(a);
  if (l < 1e-15) return [0, 0, 1];
  return [a[0] / l, a[1] / l, a[2] / l];
}

function basisFromNormal(n: Vec3): { readonly uAxis: Vec3; readonly vAxis: Vec3 } {
  const ref: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const uAxis = unit3(cross3(ref, n));
  const vAxis = unit3(cross3(n, uAxis));
  return { uAxis, vAxis };
}

function extractFaceVertices3D(brep: Brep, face: BrepFace): Vec3[] {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v]));

  const pts: Vec3[] = [];
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    for (const ceId of loop.coedges) {
      const ce = coedgeById.get(ceId);
      if (!ce) continue;
      const edge = edgeById.get(ce.edge);
      if (!edge) continue;
      const v0 = vertexById.get(edge.vertices[0]);
      const v1 = vertexById.get(edge.vertices[1]);
      if (v0) pts.push([v0.point[0], v0.point[1], v0.point[2]]);
      if (v1) pts.push([v1.point[0], v1.point[1], v1.point[2]]);
      // Include curve control points for curved planar boundary edges so 2D extent is exact
      if (edge.curve && edge.curve.controlPoints.length > 2) {
        for (const cp of edge.curve.controlPoints) {
          pts.push([cp[0], cp[1], cp[2]]);
        }
      }
    }
  }
  return pts;
}

function boundsOfProjected(points: readonly Vec3[], origin: Vec3, uAxis: Vec3, vAxis: Vec3): MidsurfaceBounds2D {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of points) {
    const d = sub3(p, origin);
    const u = dot3(d, uAxis);
    const v = dot3(d, vAxis);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  if (!Number.isFinite(minU)) return { minU: 0, maxU: 0, minV: 0, maxV: 0 };
  return { minU, maxU, minV, maxV };
}

/** Exact Möller-Trumbore ray-triangle parity test for solid-interior certification. */
function isPointInsideMesh(
  point: Vec3,
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): boolean {
  const triCount = Math.floor(indices.length / 3);
  if (triCount === 0) return false;
  let insideVotes = 0;

  for (const dir of PROBE_RAY_DIRS) {
    let hits = 0;
    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3] * 3;
      const i1 = indices[t * 3 + 1] * 3;
      const i2 = indices[t * 3 + 2] * 3;

      const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
      const e1x = positions[i1] - ax, e1y = positions[i1 + 1] - ay, e1z = positions[i1 + 2] - az;
      const e2x = positions[i2] - ax, e2y = positions[i2 + 1] - ay, e2z = positions[i2 + 2] - az;

      const px = dir[1] * e2z - dir[2] * e2y;
      const py = dir[2] * e2x - dir[0] * e2z;
      const pz = dir[0] * e2y - dir[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      const invDet = 1 / det;

      const tx = point[0] - ax, ty = point[1] - ay, tz = point[2] - az;
      const u = (tx * px + ty * py + tz * pz) * invDet;
      if (u < -1e-9 || u > 1 + 1e-9) continue;

      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;

      const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
      if (dist > 1e-7) hits++;
    }
    if ((hits & 1) === 1) insideVotes++;
  }
  return insideVotes >= 2;
}

/** Clip parametric line `P0 + s * dir` against 2D bounding box `[minU..maxU] x [minV..maxV]` in a wall's plane. */
function clipLineToWallBounds(
  p0: Vec3,
  dir: Vec3,
  wall: MidsurfaceWall,
  expandMm: number,
): readonly [number, number] | null {
  const rel = sub3(p0, wall.planeOrigin);
  const u0 = dot3(rel, wall.uAxis);
  const v0 = dot3(rel, wall.vAxis);
  const du = dot3(dir, wall.uAxis);
  const dv = dot3(dir, wall.vAxis);

  const uMin = wall.bounds2D.minU - expandMm;
  const uMax = wall.bounds2D.maxU + expandMm;
  const vMin = wall.bounds2D.minV - expandMm;
  const vMax = wall.bounds2D.maxV + expandMm;

  let tMin = -Infinity;
  let tMax = Infinity;

  const clipAxis = (o: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-12) {
      return o >= lo - 1e-9 && o <= hi + 1e-9;
    }
    let a = (lo - o) / d;
    let b = (hi - o) / d;
    if (a > b) {
      const tmp = a;
      a = b;
      b = tmp;
    }
    if (a > tMin) tMin = a;
    if (b < tMax) tMax = b;
    return tMin <= tMax + 1e-9;
  };

  if (!clipAxis(u0, du, uMin, uMax)) return null;
  if (!clipAxis(v0, dv, vMin, vMax)) return null;
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) return null;
  return [tMin, tMax];
}

/** Measure signed transverse extent of a wall relative to an intersection line passing through `p0` along `dir`. */
function wallTransverseReach(
  wall: MidsurfaceWall,
  p0: Vec3,
  dir: Vec3,
): { readonly negReach: number; readonly posReach: number } {
  // Vector inside wall's plane, perpendicular to the joint line
  const perp = unit3(cross3(dir, wall.normal));
  let minP = Infinity;
  let maxP = -Infinity;
  for (const corner of wall.corners3D) {
    const signed = dot3(sub3(corner, p0), perp);
    if (signed < minP) minP = signed;
    if (signed > maxP) maxP = signed;
  }
  return {
    negReach: Math.max(0, -minP),
    posReach: Math.max(0, maxP),
  };
}

/**
 * Performs read-only midsurface analysis on a B-rep solid:
 * - Groups split coplanar planar faces across junctions
 * - Detects opposing thin-wall face pairs with exact solid-interior occupancy verification
 * - Extracts mid-plane geometry, thickness, and area
 * - Computes exact 3D joint line segments and classifies wall intersections into L, T, and X joints.
 */
export function analyzeMidsurface(
  brep: Brep,
  options: MidsurfaceAnalysisOptions = {},
): MidsurfaceAnalysisResult {
  const minThicknessMm = options.minThicknessMm ?? DEFAULT_MIN_THICKNESS_MM;
  const maxThicknessMm = options.maxThicknessMm ?? DEFAULT_MAX_THICKNESS_MM;
  const normalTolRad = ((options.normalToleranceDeg ?? DEFAULT_NORMAL_TOL_DEG) * Math.PI) / 180;
  const cosNormalTol = Math.cos(normalTolRad);
  const coplanarTolMm = options.coplanarToleranceMm ?? DEFAULT_COPLANAR_TOL_MM;
  const minOverlapRatio = options.minOverlapRatio ?? DEFAULT_MIN_OVERLAP_RATIO;
  const minJointLengthMm = options.minJointLengthMm ?? DEFAULT_MIN_JOINT_LENGTH_MM;
  const junctionTolMm = options.junctionToleranceMm ?? DEFAULT_JUNCTION_TOL_MM;

  // 1. Collect all planar faces with exact geometry and 3D boundary vertices
  const patches: PlanarFacePatch[] = [];
  for (const face of brep.faces) {
    const g = faceGeometry(face);
    if (g.kind !== 'plane') continue;
    const pts = extractFaceVertices3D(brep, face);
    if (pts.length < 3) continue;
    const n = unit3([g.n[0], g.n[1], g.n[2]]);
    const o: Vec3 = [g.o[0], g.o[1], g.o[2]];
    patches.push({
      faceId: face.name ?? face.id,
      origin: o,
      normal: n,
      offset: dot3(n, o),
      points3D: pts,
    });
  }

  // 2. Group coplanar faces (same outward normal + same plane offset) so split faces on T/X junctions merge
  const groups: PlanarFacePatch[][] = [];
  for (const p of patches) {
    let placed = false;
    for (const grp of groups) {
      const ref = grp[0];
      if (dot3(ref.normal, p.normal) >= cosNormalTol && Math.abs(ref.offset - p.offset) <= coplanarTolMm) {
        grp.push(p);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push([p]);
  }

  const sheets: CoplanarSheet[] = groups.map((grp, idx) => {
    const n = grp[0].normal;
    const offset = grp.reduce((s, p) => s + p.offset, 0) / grp.length;
    const origin = scale3(n, offset);
    const { uAxis, vAxis } = basisFromNormal(n);
    const allPts: Vec3[] = [];
    const faceIds: string[] = [];
    for (const p of grp) {
      faceIds.push(p.faceId);
      for (const pt of p.points3D) allPts.push(pt);
    }
    const bounds2D = boundsOfProjected(allPts, origin, uAxis, vAxis);
    const areaMm2 = Math.max(0, bounds2D.maxU - bounds2D.minU) * Math.max(0, bounds2D.maxV - bounds2D.minV);
    return {
      id: idx,
      normal: n,
      offset,
      origin,
      uAxis,
      vAxis,
      faceIds: faceIds.sort(),
      bounds2D,
      areaMm2,
    };
  });

  // Tessellate B-rep once for exact solid-interior occupancy certification
  const mesh = tessellateBrep(brep);

  // 3. Pair opposing thin-wall coplanar sheets
  interface CandidateWallPair {
    readonly a: CoplanarSheet;
    readonly b: CoplanarSheet;
    readonly thickness: number;
    readonly overlapBounds: MidsurfaceBounds2D;
    readonly overlapArea: number;
    readonly midOrigin: Vec3;
    readonly uAxis: Vec3;
    readonly vAxis: Vec3;
  }

  const candidates: CandidateWallPair[] = [];
  for (let i = 0; i < sheets.length; i++) {
    const a = sheets[i];
    if (a.areaMm2 < 1e-3) continue;
    for (let j = i + 1; j < sheets.length; j++) {
      const b = sheets[j];
      if (b.areaMm2 < 1e-3) continue;
      // Outward normals must be anti-parallel
      if (dot3(a.normal, b.normal) > -cosNormalTol) continue;

      // Signed thickness moving inward along -a.normal from A to B
      const thickness = dot3(sub3(a.origin, b.origin), a.normal);
      if (thickness < minThicknessMm || thickness > maxThicknessMm) continue;

      // Project B's 4 bbox corners into A's (uAxis, vAxis) frame
      const bCorners3D: Vec3[] = [
        add3(add3(b.origin, scale3(b.uAxis, b.bounds2D.minU)), scale3(b.vAxis, b.bounds2D.minV)),
        add3(add3(b.origin, scale3(b.uAxis, b.bounds2D.maxU)), scale3(b.vAxis, b.bounds2D.minV)),
        add3(add3(b.origin, scale3(b.uAxis, b.bounds2D.maxU)), scale3(b.vAxis, b.bounds2D.maxV)),
        add3(add3(b.origin, scale3(b.uAxis, b.bounds2D.minU)), scale3(b.vAxis, b.bounds2D.maxV)),
      ];
      const bInA = boundsOfProjected(bCorners3D, a.origin, a.uAxis, a.vAxis);
      const minU = Math.max(a.bounds2D.minU, bInA.minU);
      const maxU = Math.min(a.bounds2D.maxU, bInA.maxU);
      const minV = Math.max(a.bounds2D.minV, bInA.minV);
      const maxV = Math.min(a.bounds2D.maxV, bInA.maxV);
      if (maxU <= minU + 1e-4 || maxV <= minV + 1e-4) continue;

      const overlapArea = (maxU - minU) * (maxV - minV);
      const refArea = Math.min(a.areaMm2, b.areaMm2);
      if (overlapArea / Math.max(1e-9, refArea) < minOverlapRatio) continue;

      // Verify solid-interior occupancy at a 3x3 sample grid on the mid-plane (rejects open air channels!)
      const midOrigin = sub3(a.origin, scale3(a.normal, 0.5 * thickness));
      let insideHits = 0;
      const sampleFracs = [0.2, 0.5, 0.8];
      for (const fu of sampleFracs) {
        for (const fv of sampleFracs) {
          const su = minU + fu * (maxU - minU);
          const sv = minV + fv * (maxV - minV);
          const probe = add3(add3(midOrigin, scale3(a.uAxis, su)), scale3(a.vAxis, sv));
          if (isPointInsideMesh(probe, mesh.positions, mesh.indices)) insideHits++;
        }
      }
      if (insideHits < 3) continue;

      candidates.push({
        a,
        b,
        thickness,
        overlapBounds: { minU, maxU, minV, maxV },
        overlapArea,
        midOrigin,
        uAxis: a.uAxis,
        vAxis: a.vAxis,
      });
    }
  }

  // Greedily pick thinnest / highest-overlap non-conflicting sheet pairs
  candidates.sort((p, q) => {
    if (Math.abs(p.thickness - q.thickness) > 1e-3) return p.thickness - q.thickness;
    return q.overlapArea - p.overlapArea;
  });

  const usedSheets = new Set<number>();
  const walls: MidsurfaceWall[] = [];
  for (const cand of candidates) {
    if (usedSheets.has(cand.a.id) || usedSheets.has(cand.b.id)) continue;
    usedSheets.add(cand.a.id);
    usedSheets.add(cand.b.id);

    const { minU, maxU, minV, maxV } = cand.overlapBounds;
    const cornerAt = (u: number, v: number): Vec3 =>
      add3(add3(cand.midOrigin, scale3(cand.uAxis, u)), scale3(cand.vAxis, v));
    const corners3D: readonly [Vec3, Vec3, Vec3, Vec3] = [
      cornerAt(minU, minV),
      cornerAt(maxU, minV),
      cornerAt(maxU, maxV),
      cornerAt(minU, maxV),
    ];

    walls.push({
      id: `wall_${walls.length + 1}`,
      planeOrigin: cand.midOrigin,
      normal: cand.a.normal,
      uAxis: cand.uAxis,
      vAxis: cand.vAxis,
      thicknessMm: Number(cand.thickness.toFixed(6)),
      areaMm2: Number(cand.overlapArea.toFixed(4)),
      bounds2D: cand.overlapBounds,
      corners3D,
      faceIdsA: cand.a.faceIds,
      faceIdsB: cand.b.faceIds,
    });
  }

  // 4. Compute exact 3D mid-plane intersections & classify L / T / X wall joints
  const joints: MidsurfaceJoint[] = [];
  for (let i = 0; i < walls.length; i++) {
    const w1 = walls[i];
    for (let j = i + 1; j < walls.length; j++) {
      const w2 = walls[j];
      const cosAng = dot3(w1.normal, w2.normal);
      if (Math.abs(cosAng) >= cosNormalTol) continue; // parallel walls do not form a crease joint

      const rawDir = cross3(w1.normal, w2.normal);
      const dirLen = len3(rawDir);
      if (dirLen < 1e-9) continue;
      // Canonicalize direction sign for deterministic output
      let dir = scale3(rawDir, 1 / dirLen);
      if (
        dir[0] < -1e-9 ||
        (Math.abs(dir[0]) <= 1e-9 && dir[1] < -1e-9) ||
        (Math.abs(dir[0]) <= 1e-9 && Math.abs(dir[1]) <= 1e-9 && dir[2] < 0)
      ) {
        dir = scale3(dir, -1);
      }

      // Exact point on the intersection line of planes dot(n1, x) = d1 and dot(n2, x) = d2
      const d1 = dot3(w1.normal, w1.planeOrigin);
      const d2 = dot3(w2.normal, w2.planeOrigin);
      const denom = 1 - cosAng * cosAng;
      const c1 = (d1 - d2 * cosAng) / denom;
      const c2 = (d2 - d1 * cosAng) / denom;
      const p0 = add3(scale3(w1.normal, c1), scale3(w2.normal, c2));

      // Clip line to both walls (expanded by half opposing thickness + junctionTol so flush L/T corners meet)
      const clip1 = clipLineToWallBounds(p0, dir, w1, 0.5 * w2.thicknessMm + junctionTolMm);
      if (!clip1) continue;
      const clip2 = clipLineToWallBounds(p0, dir, w2, 0.5 * w1.thicknessMm + junctionTolMm);
      if (!clip2) continue;

      const sStart = Math.max(clip1[0], clip2[0]);
      const sEnd = Math.min(clip1[1], clip2[1]);
      const segLen = sEnd - sStart;
      if (segLen < minJointLengthMm) continue;

      const start = add3(p0, scale3(dir, sStart));
      const end = add3(p0, scale3(dir, sEnd));
      const mid = add3(p0, scale3(dir, 0.5 * (sStart + sEnd)));

      // Confirm the two walls actually touch/intersect at the joint midpoint (reject distant walls whose extended planes cross in space!)
      const r1 = wallTransverseReach(w1, p0, dir);
      const r2 = wallTransverseReach(w2, p0, dir);
      const w1ReachTol = 0.5 * w2.thicknessMm + junctionTolMm;
      const w2ReachTol = 0.5 * w1.thicknessMm + junctionTolMm;
      // Check midpoint lies within each wall's expanded rectangle
      const rel1 = sub3(mid, w1.planeOrigin);
      const u1 = dot3(rel1, w1.uAxis), v1 = dot3(rel1, w1.vAxis);
      const in1 =
        u1 >= w1.bounds2D.minU - w1ReachTol && u1 <= w1.bounds2D.maxU + w1ReachTol &&
        v1 >= w1.bounds2D.minV - w1ReachTol && v1 <= w1.bounds2D.maxV + w1ReachTol;
      const rel2 = sub3(mid, w2.planeOrigin);
      const u2 = dot3(rel2, w2.uAxis), v2 = dot3(rel2, w2.vAxis);
      const in2 =
        u2 >= w2.bounds2D.minU - w2ReachTol && u2 <= w2.bounds2D.maxU + w2ReachTol &&
        v2 >= w2.bounds2D.minV - w2ReachTol && v2 <= w2.bounds2D.maxV + w2ReachTol;
      if (!in1 || !in2) continue;

      // Classify exact L / T / X topology based on whether each wall continues past the joint on both sides
      const crossThresh1 = 0.65 * w2.thicknessMm + junctionTolMm;
      const crossThresh2 = 0.65 * w1.thicknessMm + junctionTolMm;
      const w1PassesThrough = r1.negReach > crossThresh1 && r1.posReach > crossThresh1;
      const w2PassesThrough = r2.negReach > crossThresh2 && r2.posReach > crossThresh2;

      let kind: MidsurfaceJointKind;
      let throughWallId: string | undefined;
      let branchWallId: string | undefined;
      if (w1PassesThrough && w2PassesThrough) {
        kind = 'X';
      } else if (w1PassesThrough) {
        kind = 'T';
        throughWallId = w1.id;
        branchWallId = w2.id;
      } else if (w2PassesThrough) {
        kind = 'T';
        throughWallId = w2.id;
        branchWallId = w1.id;
      } else {
        kind = 'L';
      }

      const angleDeg = Number(((Math.acos(Math.min(1, Math.abs(cosAng))) * 180) / Math.PI).toFixed(4));
      joints.push({
        id: `joint_${joints.length + 1}`,
        kind,
        start,
        end,
        lengthMm: Number(segLen.toFixed(6)),
        direction: dir,
        angleDeg: angleDeg === 0 ? 90 : Number((90 - angleDeg < 1e-4 ? 90 : Math.min(90, 90 - Math.abs(90 - (Math.acos(Math.min(1, Math.abs(cosAng))) * 180) / Math.PI))).toFixed(4)),
        wallIds: [w1.id, w2.id],
        ...(throughWallId ? { throughWallId, branchWallId } : {}),
      });
    }
  }

  // Re-compute exact clean acute/right dihedral angle between mid-planes: acos(|dot(n1,n2)|) in degrees -> wait:
  // If n1=(0,0,1) and n2=(1,0,0), |dot|=0, acos(0)=90 deg! That's already exact!
  const cleanedJoints: MidsurfaceJoint[] = joints.map(jt => {
    const w1 = walls.find(w => w.id === jt.wallIds[0])!;
    const w2 = walls.find(w => w.id === jt.wallIds[1])!;
    const deg = (Math.acos(Math.min(1, Math.abs(dot3(w1.normal, w2.normal)))) * 180) / Math.PI;
    return {
      ...jt,
      angleDeg: Number(deg.toFixed(4)),
    };
  });

  const thicknesses = walls.map(w => w.thicknessMm);
  const totalArea = walls.reduce((s, w) => s + w.areaMm2, 0);
  const summary: MidsurfaceAnalysisSummary = {
    wallCount: walls.length,
    jointCount: cleanedJoints.length,
    lJointCount: cleanedJoints.filter(j => j.kind === 'L').length,
    tJointCount: cleanedJoints.filter(j => j.kind === 'T').length,
    xJointCount: cleanedJoints.filter(j => j.kind === 'X').length,
    minThicknessMm: thicknesses.length ? Math.min(...thicknesses) : 0,
    maxThicknessMm: thicknesses.length ? Math.max(...thicknesses) : 0,
    meanThicknessMm: thicknesses.length ? thicknesses.reduce((a, b) => a + b, 0) / thicknesses.length : 0,
    totalMidsurfaceAreaMm2: Number(totalArea.toFixed(4)),
  };

  return {
    walls,
    joints: cleanedJoints,
    summary,
  };
}
