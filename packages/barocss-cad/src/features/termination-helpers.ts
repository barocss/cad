// Analytic termination helpers for Extrude (To Next / Construction Plane & Point),
// Revolve (Axis-Containing Plane / Off-Axis Point), and Hole (Plane/Point From/To & Far-Side Seat).
import { buildBrep, checkBrep, type Brep, type BrepBuildInput, type BrepFace } from '../brep/brep-core.js';
import { faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { tessellateBrep, type BrepMesh } from '../brep/brep-tessellate.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import { buildProfileLoop, type ProfileLoop, type ProfileSegment, type ProfileSegmentInput } from '../brep/profile-loop-core.js';
import { evaluateNurbs2, nurbs2Domain } from '../nurbs/curves/nurbs-subcurve-2d.js';
import { prismaticFromProfile, brepFromPrismatic, type PrismaticSolid } from './prismatic-solid.js';
import { draftedExtrusion } from './drafted-extrusion.js';
import { revolveProfile } from './revolve.js';
import { extractPlanarSupport, resolveBrepFacesByNames } from './construction-planes.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Point, XY } from '../types.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';

export interface TerminationFrame {
  readonly o: Point;
  readonly m: readonly [number, number, number, number, number, number, number, number, number];
}

export type TerminationSolid =
  | { readonly kind: 'upright'; readonly solid: PrismaticSolid }
  | { readonly kind: 'brep'; readonly brep: Brep };

export interface TerminationPart {
  readonly solid: TerminationSolid;
}

export type TerminationErrorCode = 'INPUT' | 'REFERENCE' | 'PARAMETER' | 'SELECTION' | 'GEOMETRY' | 'CAPABILITY';
type Frame = TerminationFrame;
type Solid = TerminationSolid;
type Part = TerminationPart;

export type OriginPlaneName = 'xy' | 'xz' | 'yz';

export interface ResolvedPlane {
  readonly point: Point;
  readonly normal: Point;
  readonly xAxis?: Point;
}

export type ExtrudeFromSpec =
  | { readonly kind: 'plane'; readonly plane: ResolvedPlane }
  | { readonly kind: 'point'; readonly point: Point };

export type ExtrudeToSpec =
  | { readonly kind: 'next' }
  | { readonly kind: 'plane'; readonly plane: ResolvedPlane }
  | { readonly kind: 'point'; readonly point: Point }
  | { readonly kind: 'object'; readonly part: TerminationPart; readonly faces?: readonly string[] };

export type RevolveBoundarySpec =
  | { readonly kind: 'plane'; readonly plane: ResolvedPlane }
  | { readonly kind: 'point'; readonly point: Point };

export type HoleBoundarySpec =
  | { readonly kind: 'plane'; readonly plane: ResolvedPlane }
  | { readonly kind: 'point'; readonly point: Point };

export type HoleSeatSpec =
  | { readonly type: 'counterbore'; readonly diameter: number; readonly depth: number }
  | { readonly type: 'countersink'; readonly diameter: number; readonly angle: number };

export interface TerminationOps {
  readonly boolean: (a: TerminationSolid, b: TerminationSolid, op: 'union' | 'difference' | 'intersection', id: string) => TerminationSolid;
  readonly brepOf: (part: TerminationPart, id: string) => Brep;
  readonly volumeOfSolid: (solid: TerminationSolid) => number;
  readonly empty: (solid: TerminationSolid) => boolean;
}

export type FailFn = (code: TerminationErrorCode, detail: string, diagnostic?: KernelDiagnostic) => never;

export interface ActiveSolidCandidate {
  readonly id: string;
  readonly partIndex: number;
  readonly part: TerminationPart;
}

export interface RayBrepHit {
  readonly t: number;
  readonly point: Point;
  readonly normal: Point;
  readonly faceId: string;
  readonly faceName?: string;
  readonly entering: boolean;
}

const IDENTITY_FRAME: Frame = {
  o: [0, 0, 0],
  m: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};

export function resolveOriginPlane(name: OriginPlaneName): ResolvedPlane {
  if (name === 'xy') return { point: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  if (name === 'xz') return { point: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] };
  return { point: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
}

function frameAxes(frame: Frame | undefined): { o: Point; x: Point; y: Point; z: Point; m: Frame['m'] } {
  const f = frame ?? IDENTITY_FRAME;
  const m = f.m;
  return {
    o: f.o,
    x: [m[0], m[3], m[6]],
    y: [m[1], m[4], m[7]],
    z: [m[2], m[5], m[8]],
    m,
  };
}

function worldToLocalPoint(p: Point, frame: Frame | undefined): Point {
  if (!frame) return [p[0], p[1], p[2]];
  const { o, x, y, z } = frameAxes(frame);
  const d = sub(p, o);
  return [dot(d, x), dot(d, y), dot(d, z)];
}

function worldToLocalVector(v: Point, frame: Frame | undefined): Point {
  if (!frame) return [v[0], v[1], v[2]];
  const { x, y, z } = frameAxes(frame);
  return [dot(v, x), dot(v, y), dot(v, z)];
}

function localToWorldPoint(p: Point, frame: Frame | undefined): Point {
  if (!frame) return [p[0], p[1], p[2]];
  const { o, x, y, z } = frameAxes(frame);
  return [
    o[0] + p[0] * x[0] + p[1] * y[0] + p[2] * z[0],
    o[1] + p[0] * x[1] + p[1] * y[1] + p[2] * z[1],
    o[2] + p[0] * x[2] + p[1] * y[2] + p[2] * z[2],
  ];
}

function orthoBasisFromNormal(normal: Point): { u: Point; v: Point; n: Point } {
  const n = unit(normal);
  const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit(cross(ref, n));
  const v = unit(cross(n, u));
  return { u, v, n };
}

function brepBounds(brep: Brep): { min: Point; max: Point } {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const take = (p: readonly number[]) => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  };
  for (const v of brep.vertices) take(v.point);
  for (const e of brep.edges) for (const cp of e.curve.controlPoints) take(cp);
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

// ---- Hybrid Analytic + Trim-Loop Ray–B-Rep Intersection -----------------------------------------

interface CachedFaceData {
  readonly face: BrepFace;
  readonly geom: FaceGeometry;
  readonly indexOffset: number;
  readonly indexCount: number;
  readonly min: Point;
  readonly max: Point;
}

interface CachedRayBrep {
  readonly mesh: BrepMesh;
  readonly faces: readonly CachedFaceData[];
  readonly min: Point;
  readonly max: Point;
}

const rayBrepCache = new WeakMap<Brep, CachedRayBrep>();

function getCachedRayBrep(brep: Brep): CachedRayBrep {
  const existing = rayBrepCache.get(brep);
  if (existing) return existing;
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const faceMap = new Map(brep.faces.map(f => [f.id, f]));
  const faces: CachedFaceData[] = [];
  let gMinX = Infinity, gMinY = Infinity, gMinZ = Infinity;
  let gMaxX = -Infinity, gMaxY = -Infinity, gMaxZ = -Infinity;
  const pos = mesh.positions;
  const idx = mesh.indices;

  for (const mf of mesh.faces) {
    const face = faceMap.get(mf.faceId);
    if (!face || mf.indexCount < 3) continue;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const end = mf.indexOffset + mf.indexCount;
    for (let i = mf.indexOffset; i < end; i++) {
      const vi = idx[i] * 3;
      const x = pos[vi], y = pos[vi + 1], z = pos[vi + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    if (minX < gMinX) gMinX = minX;
    if (minY < gMinY) gMinY = minY;
    if (minZ < gMinZ) gMinZ = minZ;
    if (maxX > gMaxX) gMaxX = maxX;
    if (maxY > gMaxY) gMaxY = maxY;
    if (maxZ > gMaxZ) gMaxZ = maxZ;
    faces.push({
      face,
      geom: faceGeometry(face),
      indexOffset: mf.indexOffset,
      indexCount: mf.indexCount,
      min: [minX - 1e-4, minY - 1e-4, minZ - 1e-4],
      max: [maxX + 1e-4, maxY + 1e-4, maxZ + 1e-4],
    });
  }

  const cached: CachedRayBrep = {
    mesh,
    faces,
    min: [gMinX - 1e-4, gMinY - 1e-4, gMinZ - 1e-4],
    max: [gMaxX + 1e-4, gMaxY + 1e-4, gMaxZ + 1e-4],
  };
  rayBrepCache.set(brep, cached);
  return cached;
}

function rayHitsAabb(origin: Point, invDir: Point, min: Point, max: Point, tMinBound: number): boolean {
  let tMin = tMinBound;
  let tMax = Infinity;
  for (let i = 0; i < 3; i++) {
    const o = origin[i];
    const inv = invDir[i];
    if (!Number.isFinite(inv)) {
      if (o < min[i] || o > max[i]) return false;
      continue;
    }
    let t1 = (min[i] - o) * inv;
    let t2 = (max[i] - o) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  return true;
}

function refineHitAnalytically(
  origin: Point,
  dir: Point,
  triT: number,
  triNormal: Point,
  face: BrepFace,
  geom: FaceGeometry,
): { t: number; normal: Point } {
  if (geom.kind === 'plane') {
    const denom = dot(dir, geom.n);
    if (Math.abs(denom) > 1e-9) {
      const t = dot(sub(geom.o, origin), geom.n) / denom;
      if (Number.isFinite(t) && Math.abs(t - triT) < 1.0) {
        return { t, normal: geom.n };
      }
    }
    return { t: triT, normal: geom.n };
  }
  if (geom.kind === 'cylinder') {
    const a = geom.a;
    const oc = sub(origin, geom.c);
    const dPerp = sub(dir, scale(a, dot(dir, a)));
    const ocPerp = sub(oc, scale(a, dot(oc, a)));
    const A = dot(dPerp, dPerp);
    if (A > 1e-12) {
      const B = 2 * dot(dPerp, ocPerp);
      const C = dot(ocPerp, ocPerp) - geom.r * geom.r;
      const disc = B * B - 4 * A * C;
      if (disc >= -1e-9) {
        const s = Math.sqrt(Math.max(0, disc));
        const r1 = (-B - s) / (2 * A);
        const r2 = (-B + s) / (2 * A);
        const bestT = Math.abs(r1 - triT) <= Math.abs(r2 - triT) ? r1 : r2;
        if (Math.abs(bestT - triT) < Math.max(0.5, 0.25 * geom.r)) {
          const hitPt = add(origin, scale(dir, bestT));
          const rel = sub(hitPt, geom.c);
          const radial = sub(rel, scale(a, dot(rel, a)));
          const rLen = len(radial);
          if (rLen > 1e-12) {
            return { t: bestT, normal: scale(radial, geom.out / rLen) };
          }
        }
      }
    }
  }
  if (face.analytic?.kind === 'sphere') {
    const { center, radius, outward } = face.analytic;
    const oc = sub(origin, center);
    const B = 2 * dot(dir, oc);
    const C = dot(oc, oc) - radius * radius;
    const disc = B * B - 4 * C;
    if (disc >= -1e-9) {
      const s = Math.sqrt(Math.max(0, disc));
      const r1 = (-B - s) / 2;
      const r2 = (-B + s) / 2;
      const bestT = Math.abs(r1 - triT) <= Math.abs(r2 - triT) ? r1 : r2;
      if (Math.abs(bestT - triT) < Math.max(0.5, 0.25 * radius)) {
        const hitPt = add(origin, scale(dir, bestT));
        const radial = sub(hitPt, center);
        const rLen = len(radial);
        if (rLen > 1e-12) {
          return { t: bestT, normal: scale(radial, outward / rLen) };
        }
      }
    }
  }
  return { t: triT, normal: triNormal };
}

/** Cast a ray `origin + t * dir` (unit `dir`) against a B-Rep, returning exact analytic-refined hits for `t >= tMin`. */
export function castRayAgainstBrep(brep: Brep, origin: Point, dir: Point, tMin = -Infinity): RayBrepHit[] {
  const cached = getCachedRayBrep(brep);
  const uDir = unit(dir);
  const invDir: Point = [
    Math.abs(uDir[0]) > 1e-15 ? 1 / uDir[0] : Infinity,
    Math.abs(uDir[1]) > 1e-15 ? 1 / uDir[1] : Infinity,
    Math.abs(uDir[2]) > 1e-15 ? 1 / uDir[2] : Infinity,
  ];
  if (!rayHitsAabb(origin, invDir, cached.min, cached.max, tMin)) return [];

  const pos = cached.mesh.positions;
  const idx = cached.mesh.indices;
  const rawHits: RayBrepHit[] = [];

  for (const cf of cached.faces) {
    if (!rayHitsAabb(origin, invDir, cf.min, cf.max, tMin)) continue;
    const end = cf.indexOffset + cf.indexCount;
    for (let i = cf.indexOffset; i < end; i += 3) {
      const i0 = idx[i] * 3, i1 = idx[i + 1] * 3, i2 = idx[i + 2] * 3;
      const v0x = pos[i0], v0y = pos[i0 + 1], v0z = pos[i0 + 2];
      const e1x = pos[i1] - v0x, e1y = pos[i1 + 1] - v0y, e1z = pos[i1 + 2] - v0z;
      const e2x = pos[i2] - v0x, e2y = pos[i2 + 1] - v0y, e2z = pos[i2 + 2] - v0z;

      const hx = uDir[1] * e2z - uDir[2] * e2y;
      const hy = uDir[2] * e2x - uDir[0] * e2z;
      const hz = uDir[0] * e2y - uDir[1] * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (Math.abs(det) < 1e-12) continue;

      const invDet = 1 / det;
      const sx = origin[0] - v0x, sy = origin[1] - v0y, sz = origin[2] - v0z;
      const u = invDet * (sx * hx + sy * hy + sz * hz);
      if (u < -1e-7 || u > 1 + 1e-7) continue;

      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = invDet * (uDir[0] * qx + uDir[1] * qy + uDir[2] * qz);
      if (v < -1e-7 || u + v > 1 + 1e-7) continue;

      const triT = invDet * (e2x * qx + e2y * qy + e2z * qz);
      if (triT < tMin - 1e-4) continue;

      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-12) continue;
      const triNormal: Point = [nx / nLen, ny / nLen, nz / nLen];

      const refined = refineHitAnalytically(origin, uDir, triT, triNormal, cf.face, cf.geom);
      if (refined.t < tMin) continue;
      const dDotN = dot(uDir, refined.normal);
      if (Math.abs(dDotN) < 1e-9) continue;

      rawHits.push({
        t: refined.t,
        point: add(origin, scale(uDir, refined.t)),
        normal: refined.normal,
        faceId: cf.face.id,
        ...(cf.face.name ? { faceName: cf.face.name } : {}),
        entering: dDotN < 0,
      });
    }
  }

  rawHits.sort((a, b) => a.t - b.t);
  const deduped: RayBrepHit[] = [];
  for (const hit of rawHits) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(hit.t - prev.t) < 1e-4 && hit.entering === prev.entering) continue;
    deduped.push(hit);
  }
  return deduped;
}

const PARITY_RAYS: readonly Point[] = [
  unit([0.371390676, 0.557086015, 0.742781353]),
  unit([-0.6841229, 0.27364916, 0.6768104]),
  unit([0.196116135, -0.78446454, 0.588348405]),
];

/** Exact 3-ray majority parity test for whether `point` lies strictly inside `brep`. */
export function isPointInsideBrep(point: Point, brep: Brep): boolean {
  const cached = getCachedRayBrep(brep);
  if (
    point[0] < cached.min[0] || point[0] > cached.max[0]
    || point[1] < cached.min[1] || point[1] > cached.max[1]
    || point[2] < cached.min[2] || point[2] > cached.max[2]
  ) {
    return false;
  }
  let insideVotes = 0;
  for (const rayDir of PARITY_RAYS) {
    const hits = castRayAgainstBrep(brep, point, rayDir, 1e-7);
    if (hits.length % 2 === 1) insideVotes++;
  }
  return insideVotes >= 2;
}

// ---- Connected Component Split & Analytic Half-Space Clipping -----------------------------------

export function splitConnectedBrepComponents(brep: Brep, prefix: string): Brep[] {
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const ceById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vtxById = new Map(brep.vertices.map(v => [v.id, v]));

  const facesByEdge = new Map<string, string[]>();
  for (const face of brep.faces) {
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = ceById.get(cid);
        if (!ce) continue;
        const list = facesByEdge.get(ce.edge) ?? [];
        list.push(face.id);
        facesByEdge.set(ce.edge, list);
      }
    }
  }

  const visitedFaces = new Set<string>();
  const out: Brep[] = [];
  let compIdx = 0;

  for (const seed of brep.faces) {
    if (visitedFaces.has(seed.id)) continue;
    const queue = [seed.id];
    visitedFaces.add(seed.id);
    const compFaceIds: string[] = [];

    while (queue.length) {
      const fid = queue.shift()!;
      compFaceIds.push(fid);
      const f = faceById.get(fid)!;
      for (const lid of f.loops) {
        const loop = loopById.get(lid);
        if (!loop) continue;
        for (const cid of loop.coedges) {
          const ce = ceById.get(cid);
          if (!ce) continue;
          for (const adj of facesByEdge.get(ce.edge) ?? []) {
            if (!visitedFaces.has(adj)) {
              visitedFaces.add(adj);
              queue.push(adj);
            }
          }
        }
      }
    }

    const usedEdges = new Map<string, string>();
    const usedVerts = new Map<string, string>();
    const vertices: BrepBuildInput['vertices'][number][] = [];
    const edges: BrepBuildInput['edges'][number][] = [];

    const ensureVert = (vid: string): string => {
      const hit = usedVerts.get(vid);
      if (hit) return hit;
      const v = vtxById.get(vid)!;
      const nextId = `${prefix}_c${compIdx}_v${vertices.length}`;
      usedVerts.set(vid, nextId);
      vertices.push({ id: nextId, point: [...v.point] as Point, tolerance: v.tolerance });
      return nextId;
    };
    const ensureEdge = (eid: string): string => {
      const hit = usedEdges.get(eid);
      if (hit) return hit;
      const e = edgeById.get(eid)!;
      const nextId = `${prefix}_c${compIdx}_e${edges.length}`;
      usedEdges.set(eid, nextId);
      edges.push({
        id: nextId,
        curve: {
          ...e.curve,
          controlPoints: e.curve.controlPoints.map(p => [...p] as Point),
          weights: [...e.curve.weights],
          knots: [...e.curve.knots],
        },
        vertices: [ensureVert(e.vertices[0]), ensureVert(e.vertices[1])],
        tolerance: e.tolerance,
        ...(e.name ? { name: e.name } : {}),
      });
      return nextId;
    };

    const faces = compFaceIds.map((fid, fi) => {
      const f = faceById.get(fid)!;
      return {
        id: `${prefix}_c${compIdx}_f${fi}`,
        surface: f.surface,
        sense: f.sense,
        ...(f.name ? { name: f.name } : {}),
        ...(f.analytic ? { analytic: f.analytic } : {}),
        loops: f.loops.map(lid => {
          const loop = loopById.get(lid)!;
          return {
            kind: loop.kind,
            uses: loop.coedges.map(cid => {
              const ce = ceById.get(cid)!;
              return { edge: ensureEdge(ce.edge), sense: ce.sense, pcurve: ce.pcurve ?? null };
            }),
          };
        }),
      };
    });

    out.push(buildBrep({
      source: brep.source,
      vertices,
      edges,
      bodies: [{
        id: `${prefix}_b${compIdx}`,
        kind: 'solid',
        shells: [{ id: `${prefix}_s${compIdx}`, closed: true, faces }],
      }],
    }));
    compIdx++;
  }

  return out;
}

/** Build an exact analytic half-space box whose planar boundary lies on `(point, normal)` and extends along `keepNormal`. */
export function buildPlaneHalfSpaceSolid(
  point: Point,
  keepNormal: Point,
  boundsBox: { readonly min: Point; readonly max: Point },
  tag: string,
): Solid {
  const { u, v, n } = orthoBasisFromNormal(keepNormal);
  const cx = 0.5 * (boundsBox.min[0] + boundsBox.max[0]);
  const cy = 0.5 * (boundsBox.min[1] + boundsBox.max[1]);
  const cz = 0.5 * (boundsBox.min[2] + boundsBox.max[2]);
  const diag = Math.max(
    10,
    Math.hypot(
      boundsBox.max[0] - boundsBox.min[0],
      boundsBox.max[1] - boundsBox.min[1],
      boundsBox.max[2] - boundsBox.min[2],
    ),
  );
  const dPlane = dot(sub([cx, cy, cz], point), n);
  const onPlane = sub([cx, cy, cz], scale(n, dPlane));
  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let maxW = 0;
  for (const x of [boundsBox.min[0], boundsBox.max[0]]) {
    for (const y of [boundsBox.min[1], boundsBox.max[1]]) {
      for (const z of [boundsBox.min[2], boundsBox.max[2]]) {
        const rel = sub([x, y, z], onPlane);
        const uu = dot(rel, u);
        const vv = dot(rel, v);
        const ww = dot(rel, n);
        if (uu < minU) minU = uu;
        if (uu > maxU) maxU = uu;
        if (vv < minV) minV = vv;
        if (vv > maxV) maxV = vv;
        if (ww > maxW) maxW = ww;
      }
    }
  }
  const margin = Math.max(20, diag * 0.5);
  const rect: ProfileSegmentInput[] = [
    { kind: 'line', start: [minU - margin, minV - margin] },
    { kind: 'line', start: [maxU + margin, minV - margin] },
    { kind: 'line', start: [maxU + margin, maxV + margin] },
    { kind: 'line', start: [minU - margin, maxV + margin] },
  ];
  const depth = Math.max(margin, maxW + margin);
  const prism = prismaticFromProfile({ outer: rect, from: 0, height: depth, tag });
  const raw = brepFromPrismatic(prism, { id: tag });
  const matrix: BrepAffine['matrix'] = [
    u[0], v[0], n[0],
    u[1], v[1], n[1],
    u[2], v[2], n[2],
  ];
  return { kind: 'brep', brep: transformBrep(raw, { matrix, offset: onPlane }) };
}

// ---- 2D Profile Sampling (Exact Boundary-Inset + Interior Grid) ---------------------------------

function sampleSegmentPolygon(seg: ProfileSegment): XY[] {
  if (seg.kind === 'line') return [seg.start];
  if (seg.kind === 'arc') {
    const steps = Math.max(8, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 8)));
    const pts: XY[] = [];
    for (let i = 0; i < steps; i++) {
      const a = seg.startAngle + (seg.sweep * i) / steps;
      pts.push([seg.center[0] + seg.radius * Math.cos(a), seg.center[1] + seg.radius * Math.sin(a)]);
    }
    return pts;
  }
  const [u0, u1] = nurbs2Domain(seg);
  const steps = 16;
  const pts: XY[] = [];
  for (let i = 0; i < steps; i++) {
    const p = evaluateNurbs2(seg, u0 + ((u1 - u0) * i) / steps);
    pts.push([p[0], p[1]]);
  }
  return pts;
}

function loopToPolygon(loop: ProfileLoop): XY[] {
  const poly: XY[] = [];
  for (const seg of loop.segments) {
    const pts = sampleSegmentPolygon(seg);
    for (const p of pts) poly.push(p);
  }
  return poly;
}

function pointInPolygon2D(pt: XY, poly: readonly XY[]): boolean {
  let inside = false;
  const x = pt[0], y = pt[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInRegion2D(pt: XY, outerPoly: readonly XY[], holePolys: readonly (readonly XY[])[]): boolean {
  if (!pointInPolygon2D(pt, outerPoly)) return false;
  for (const hp of holePolys) {
    if (pointInPolygon2D(pt, hp)) return false;
  }
  return true;
}

function sampleRegionPoints2D(outer: readonly ProfileSegmentInput[], holes: readonly (readonly ProfileSegmentInput[])[]): {
  readonly samples: XY[];
  readonly bounds: { readonly min: XY; readonly max: XY };
} {
  const outerLoop = buildProfileLoop(outer, { maximumSegments: 1024 });
  const holeLoops = holes.map(h => buildProfileLoop(h, { maximumSegments: 1024 }));
  const outerPoly = loopToPolygon(outerLoop);
  const holePolys = holeLoops.map(loopToPolygon);
  const { min, max } = outerLoop.bounds;
  const span = Math.max(1e-3, Math.min(max[0] - min[0], max[1] - min[1]));
  const inset = Math.min(5e-3, span * 1e-3);
  const samples: XY[] = [];
  const pushIfInside = (pt: XY) => {
    if (pointInRegion2D(pt, outerPoly, holePolys)) samples.push(pt);
  };

  // Centroid
  pushIfInside(outerLoop.centroid);

  // Boundary-inset samples along every outer segment (catches even tiny corner/edge overhangs)
  for (const seg of outerLoop.segments) {
    if (seg.kind === 'line') {
      const dx = seg.end[0] - seg.start[0];
      const dy = seg.end[1] - seg.start[1];
      const segLen = Math.hypot(dx, dy);
      if (segLen < 1e-9) continue;
      // CCW loop: inward normal is (-dy, dx) / segLen
      const nx = -dy / segLen, ny = dx / segLen;
      for (const f of [0.02, 0.25, 0.5, 0.75, 0.98]) {
        const bx = seg.start[0] + dx * f;
        const by = seg.start[1] + dy * f;
        pushIfInside([bx + nx * inset, by + ny * inset]);
      }
      // Corner bisector fallback toward centroid
      const vx = outerLoop.centroid[0] - seg.start[0];
      const vy = outerLoop.centroid[1] - seg.start[1];
      const vl = Math.hypot(vx, vy);
      if (vl > 1e-9) pushIfInside([seg.start[0] + (vx / vl) * inset, seg.start[1] + (vy / vl) * inset]);
    } else if (seg.kind === 'arc') {
      const count = Math.max(8, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 8)));
      const inwardSign = seg.sweep > 0 ? -1 : 1;
      for (let i = 0; i <= count; i++) {
        const frac = i === 0 ? 0.02 : i === count ? 0.98 : i / count;
        const a = seg.startAngle + seg.sweep * frac;
        const rIn = Math.max(1e-6, seg.radius + inwardSign * inset);
        pushIfInside([seg.center[0] + rIn * Math.cos(a), seg.center[1] + rIn * Math.sin(a)]);
      }
    } else {
      const [u0, u1] = nurbs2Domain(seg);
      for (const f of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        const p = evaluateNurbs2(seg, u0 + (u1 - u0) * f);
        const vx = outerLoop.centroid[0] - p[0];
        const vy = outerLoop.centroid[1] - p[1];
        const vl = Math.hypot(vx, vy);
        if (vl > 1e-9) pushIfInside([p[0] + (vx / vl) * inset, p[1] + (vy / vl) * inset]);
      }
    }
  }

  // Uniform interior grid (captures multi-face steps and curved profiles across full footprint)
  const gridN = 6;
  for (let gx = 1; gx < gridN; gx++) {
    for (let gy = 1; gy < gridN; gy++) {
      const px = min[0] + ((max[0] - min[0]) * gx) / gridN;
      const py = min[1] + ((max[1] - min[1]) * gy) / gridN;
      pushIfInside([px, py]);
    }
  }

  if (samples.length === 0) {
    // Fallback: midpoint of bounding box if centroid/inset missed due to concave shape
    for (let gx = 1; gx < 12; gx++) {
      for (let gy = 1; gy < 12; gy++) {
        const px = min[0] + ((max[0] - min[0]) * gx) / 12;
        const py = min[1] + ((max[1] - min[1]) * gy) / 12;
        pushIfInside([px, py]);
      }
    }
  }

  return { samples, bounds: outerLoop.bounds };
}

interface ExtrudeSideTags {
  readonly outer: readonly string[];
  readonly regions?: readonly (readonly string[])[];
  readonly holes?: readonly (readonly string[])[];
}

function partitionRegionsWithHoles(
  outer: readonly ProfileSegmentInput[],
  regions: readonly (readonly ProfileSegmentInput[])[] | undefined,
  holes: readonly (readonly ProfileSegmentInput[])[] | undefined,
  sideTags?: ExtrudeSideTags,
): {
  readonly outer: readonly ProfileSegmentInput[];
  readonly holes: readonly (readonly ProfileSegmentInput[])[];
  readonly sideTags?: { readonly outer: readonly string[]; readonly holes?: readonly (readonly string[])[] };
}[] {
  const outers: (readonly ProfileSegmentInput[])[] = [outer, ...(regions ?? [])];
  const outerTagLists: (readonly string[] | undefined)[] = sideTags
    ? [sideTags.outer, ...(sideTags.regions ?? [])]
    : outers.map(() => undefined);
  if (!holes?.length) {
    return outers.map((o, i) => ({
      outer: o,
      holes: [],
      ...(outerTagLists[i] ? { sideTags: { outer: outerTagLists[i]! } } : {}),
    }));
  }
  if (outers.length === 1) {
    return [{
      outer,
      holes,
      ...(sideTags ? { sideTags: { outer: sideTags.outer, ...(sideTags.holes ? { holes: sideTags.holes } : {}) } } : {}),
    }];
  }
  const outerPolys = outers.map(o => loopToPolygon(buildProfileLoop(o, { maximumSegments: 1024 })));
  const buckets: (readonly ProfileSegmentInput[])[][] = outers.map(() => []);
  const tagBuckets: (readonly string[])[][] = outers.map(() => []);
  for (let hIdx = 0; hIdx < holes.length; hIdx++) {
    const h = holes[hIdx];
    const hl = buildProfileLoop(h, { maximumSegments: 1024 });
    const testPt = hl.centroid;
    const ownerIdx = outerPolys.findIndex(poly => pointInPolygon2D(testPt, poly));
    const idx = ownerIdx >= 0 ? ownerIdx : 0;
    buckets[idx].push(h);
    const ht = sideTags?.holes?.[hIdx];
    if (ht) tagBuckets[idx].push(ht);
  }
  return outers.map((o, i) => ({
    outer: o,
    holes: buckets[i],
    ...(outerTagLists[i]
      ? { sideTags: { outer: outerTagLists[i]!, ...(tagBuckets[i].length === buckets[i].length && tagBuckets[i].length > 0 ? { holes: tagBuckets[i] } : {}) } }
      : {}),
  }));
}

function buildExtrudedRegionSolid(
  outer: readonly ProfileSegmentInput[],
  holes: readonly (readonly ProfileSegmentInput[])[],
  frame: Frame | undefined,
  w0: number,
  w1: number,
  draft: number,
  tag: string,
  sideTags?: { readonly outer: readonly string[]; readonly holes?: readonly (readonly string[])[] },
): Solid {
  const from = Math.min(w0, w1);
  const height = Math.abs(w1 - w0);
  if (draft === 0) {
    const prism = prismaticFromProfile({
      outer,
      ...(holes.length ? { holes } : {}),
      ...(sideTags ? { sideTags } : {}),
      from,
      height,
      tag,
    });
    if (!frame) return { kind: 'upright', solid: prism };
    const raw = brepFromPrismatic(prism, { id: tag });
    return { kind: 'brep', brep: transformBrep(raw, { matrix: frame.m, offset: frame.o }) };
  }
  const drafted = draftedExtrusion({
    profile: outer,
    ...(holes.length ? { holes } : {}),
    ...(sideTags ? { sideTags: sideTags.outer, ...(sideTags.holes?.length ? { holeTags: sideTags.holes } : {}) } : {}),
    z0: 0,
    z1: height,
    draft,
    tag,
    id: tag,
  });
  const flipZ = w1 < w0 ? -1 : 1;
  const localPlaced = transformBrep(drafted, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, flipZ],
    offset: [0, 0, w0],
  });
  if (!frame) return { kind: 'brep', brep: localPlaced };
  return { kind: 'brep', brep: transformBrep(localPlaced, { matrix: frame.m, offset: frame.o }) };
}

function buildSafeDraftedRegion(
  outer: readonly ProfileSegmentInput[],
  holes: readonly (readonly ProfileSegmentInput[])[],
  frame: Frame | undefined,
  wStart: number,
  dirSign: 1 | -1,
  minReqHeight: number,
  desiredHeight: number,
  draft: number,
  tag: string,
  sideTags?: { readonly outer: readonly string[]; readonly holes?: readonly (readonly string[])[] },
): { readonly solid: Solid; readonly actualHeight: number } {
  if (draft === 0) {
    return {
      solid: buildExtrudedRegionSolid(outer, holes, frame, wStart, wStart + dirSign * desiredHeight, 0, tag, sideTags),
      actualHeight: desiredHeight,
    };
  }
  const reachesRequestedHeight = (solid: Solid, h: number): boolean => {
    if (solid.kind !== 'brep') return true;
    let maxRel = -Infinity;
    for (const v of solid.brep.vertices) {
      const rel = (worldToLocalPoint(v.point, frame)[2] - wStart) * dirSign;
      if (rel > maxRel) maxRel = rel;
    }
    return Math.abs(maxRel - h) <= 1e-3;
  };

  const candidates: number[] = [];
  const pushUnique = (h: number) => {
    if (!(h > 1e-4) || !Number.isFinite(h)) return;
    if (!candidates.some(c => Math.abs(c - h) < 1e-5)) candidates.push(h);
  };
  pushUnique(desiredHeight);
  if (desiredHeight > minReqHeight + 1e-4) {
    const extra = desiredHeight - minReqHeight;
    for (const frac of [0.5, 0.25, 0.1]) {
      pushUnique(minReqHeight + extra * frac);
    }
    for (const absPad of [2.0, 0.5, 0.15, 0.05]) {
      if (minReqHeight + absPad < desiredHeight) pushUnique(minReqHeight + absPad);
    }
  }
  let lastErr: unknown;
  for (const h of candidates) {
    try {
      const solid = buildExtrudedRegionSolid(outer, holes, frame, wStart, wStart + dirSign * h, draft, tag, sideTags);
      if (reachesRequestedHeight(solid, h)) {
        return { solid, actualHeight: h };
      }
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr !== undefined) throw lastErr;
  const hFinal = Math.max(1e-3, minReqHeight + 0.05);
  return {
    solid: buildExtrudedRegionSolid(outer, holes, frame, wStart, wStart + dirSign * hFinal, draft, tag, sideTags),
    actualHeight: hFinal,
  };
}

// ---- 1. Extrude With Termination (`To Next`, Construction Plane/Point `To` & `From`) -----------

export interface SolveExtrudeWithTerminationInput {
  readonly at: string;
  readonly outer: readonly ProfileSegmentInput[];
  readonly regions?: readonly (readonly ProfileSegmentInput[])[];
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  readonly sideTags?: ExtrudeSideTags;
  readonly frame?: Frame;
  readonly draft: number;
  readonly from: number;
  readonly height?: number;
  readonly direction?: 1 | -1;
  readonly fromObject?: ExtrudeFromSpec;
  readonly to?: ExtrudeToSpec;
  readonly op: 'new' | 'join' | 'cut' | 'intersect';
  readonly targetParts?: readonly Part[];
  readonly activeSolids: readonly ActiveSolidCandidate[];
  readonly consumeActive?: (id: string, partIndex: number) => void;
  readonly ops: TerminationOps;
  readonly fail: FailFn;
}

interface LocalPlaneEval {
  readonly flat: boolean;
  readonly worldPoint: Point;
  readonly worldNormal: Point; // oriented so dot(worldNormal, sketchZ) > 0
  readonly evalW: (u: number, v: number) => number;
}

function buildLocalPlaneEval(
  plane: ResolvedPlane,
  frame: Frame | undefined,
  zOffset: number,
  role: string,
  fail: FailFn,
): LocalPlaneEval {
  const nWorldRaw = unit(plane.normal);
  const nLocalRaw = worldToLocalVector(nWorldRaw, frame);
  if (Math.abs(nLocalRaw[2]) <= 1e-6) {
    fail('GEOMETRY', `[EXTRUDE_PLANE_PARALLEL] ${role} plane is parallel to the extrude direction`);
  }
  const sign = nLocalRaw[2] >= 0 ? 1 : -1;
  const nLocal: Point = [nLocalRaw[0] * sign, nLocalRaw[1] * sign, nLocalRaw[2] * sign];
  const worldNormal: Point = scale(nWorldRaw, sign);
  const { z } = frameAxes(frame);
  const worldPoint: Point = add(plane.point, scale(z, zOffset));
  const pLocal = worldToLocalPoint(worldPoint, frame);
  const rhs = dot(pLocal, nLocal);
  const flat = Math.hypot(nLocal[0], nLocal[1]) <= 1e-7;
  return {
    flat,
    worldPoint,
    worldNormal,
    evalW: (u: number, v: number) => (rhs - nLocal[0] * u - nLocal[1] * v) / nLocal[2],
  };
}

function evalStartSpec(
  fromObject: ExtrudeFromSpec | undefined,
  from: number,
  frame: Frame | undefined,
  fail: FailFn,
): LocalPlaneEval {
  const { z } = frameAxes(frame);
  if (!fromObject) {
    const worldPoint = localToWorldPoint([0, 0, from], frame);
    return { flat: true, worldPoint, worldNormal: z, evalW: () => from };
  }
  if (fromObject.kind === 'point') {
    const pLocal = worldToLocalPoint(fromObject.point, frame);
    const w0 = pLocal[2] + from;
    return { flat: true, worldPoint: localToWorldPoint([0, 0, w0], frame), worldNormal: z, evalW: () => w0 };
  }
  return buildLocalPlaneEval(fromObject.plane, frame, from, 'Start', fail);
}

function sampleExtents(
  evalPlane: LocalPlaneEval,
  samples: readonly XY[],
  bounds: { readonly min: XY; readonly max: XY },
): { minW: number; maxW: number } {
  let minW = Infinity;
  let maxW = -Infinity;
  const take = (u: number, v: number) => {
    const w = evalPlane.evalW(u, v);
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
  };
  for (const [u, v] of samples) take(u, v);
  take(bounds.min[0], bounds.min[1]);
  take(bounds.max[0], bounds.min[1]);
  take(bounds.max[0], bounds.max[1]);
  take(bounds.min[0], bounds.max[1]);
  return { minW, maxW };
}

function validateBrepStrict(solid: Solid, ops: TerminationOps, id: string, label: string, fail: FailFn): Solid {
  if (ops.empty(solid)) fail('GEOMETRY', `${label} produced an empty solid`);
  const brep = solid.kind === 'brep' ? solid.brep : ops.brepOf({ solid }, id);
  const report = checkBrep(brep, { strict: true });
  if (!report.valid) {
    fail('GEOMETRY', `${label} produced an invalid solid: ${report.issues[0] ?? 'checkBrep failed'}`);
  }
  return solid;
}

export function solveExtrudeWithTermination(input: SolveExtrudeWithTerminationInput): Part[] {
  const {
    at, outer, regions, holes, sideTags, frame, draft, from, height, direction,
    fromObject, to, op, targetParts, activeSolids, consumeActive, ops, fail,
  } = input;

  const regionDefs = partitionRegionsWithHoles(outer, regions, holes, sideTags);
  const startEval = evalStartSpec(fromObject, from, frame, fail);
  const { z: sketchZ } = frameAxes(frame);

  // Case 1: Plane / Point termination (or fromObject + blind height)
  if (!to || to.kind === 'plane' || to.kind === 'point' || (to.kind === 'object' && to.faces?.length)) {
    let resolvedEndPlane: LocalPlaneEval | null = null;
    let fallbackToObjectBody: Part | null = null;

    if (!to) {
      if (height === undefined || height === 0) return fail('PARAMETER', 'height must not be zero');
      const hVal: number = height;
      if (startEval.flat) {
        const w0 = startEval.evalW(0, 0);
        const w1 = w0 + hVal;
        resolvedEndPlane = {
          flat: true,
          worldPoint: localToWorldPoint([0, 0, w1], frame),
          worldNormal: sketchZ,
          evalW: () => w1,
        };
      } else {
        // Shift tilted start plane along sketch normal by `height`
        resolvedEndPlane = buildLocalPlaneEval(
          { point: startEval.worldPoint, normal: startEval.worldNormal },
          frame,
          hVal,
          'End',
          fail,
        );
      }
    } else if (to.kind === 'point') {
      const pLocal = worldToLocalPoint(to.point, frame);
      const wEnd = pLocal[2];
      resolvedEndPlane = {
        flat: true,
        worldPoint: localToWorldPoint([0, 0, wEnd], frame),
        worldNormal: sketchZ,
        evalW: () => wEnd,
      };
    } else if (to.kind === 'plane') {
      resolvedEndPlane = buildLocalPlaneEval(to.plane, frame, 0, 'Termination', fail);
    } else if (to.kind === 'object' && to.faces?.length) {
      const tBrep = ops.brepOf(to.part, `${at}_toObj`);
      let matchedFaces: BrepFace[];
      try {
        matchedFaces = resolveBrepFacesByNames(tBrep, to.faces, 'Termination face');
      } catch (err) {
        return fail('REFERENCE', err instanceof Error ? err.message : `Termination face reference could not be resolved`);
      }
      const allPlanar = matchedFaces.every(f => f.analytic?.kind === 'plane' || faceGeometry(f).kind === 'plane');
      if (allPlanar) {
        const sup = extractPlanarSupport(tBrep, to.faces);
        resolvedEndPlane = buildLocalPlaneEval(
          { point: sup.origin, normal: sup.normal },
          frame,
          0,
          'Termination face',
          fail,
        );
      } else {
        fallbackToObjectBody = to.part;
      }
    }

    if (resolvedEndPlane && !fallbackToObjectBody) {
      const regionSolids: Solid[] = [];
      for (let rIdx = 0; rIdx < regionDefs.length; rIdx++) {
        const reg = regionDefs[rIdx];
        const { samples, bounds } = sampleRegionPoints2D(reg.outer, reg.holes);
        const sExt = sampleExtents(startEval, samples, bounds);
        const eExt = sampleExtents(resolvedEndPlane, samples, bounds);

        // Check for tilted-plane crossing before inferring direction
        if (!startEval.flat || !resolvedEndPlane.flat) {
          let hasPos = false;
          let hasNeg = false;
          for (const [u, v] of samples) {
            const dw = resolvedEndPlane.evalW(u, v) - startEval.evalW(u, v);
            if (dw > 1e-6) hasPos = true;
            else if (dw < -1e-6) hasNeg = true;
          }
          if (hasPos && hasNeg) {
            fail('GEOMETRY', '[EXTRUDE_PLANE_CROSSES_START] Termination plane crosses the start plane inside the profile');
          }
        }

        let dirSign: 1 | -1;
        if (direction !== undefined) {
          dirSign = direction;
        } else if (!to && height !== undefined) {
          dirSign = height >= 0 ? 1 : -1;
        } else {
          const midDelta = 0.5 * (eExt.minW + eExt.maxW) - 0.5 * (sExt.minW + sExt.maxW);
          if (Math.abs(midDelta) <= 1e-6) {
            fail('PARAMETER', '[EXTRUDE_ZERO_EXTENT] Termination target lies on the start plane');
          }
          dirSign = midDelta > 0 ? 1 : -1;
        }

        // Verify start & end planes do not cross inside the profile
        for (const [u, v] of samples) {
          const dw = dirSign * (resolvedEndPlane.evalW(u, v) - startEval.evalW(u, v));
          if (dw <= 1e-6) {
            fail('GEOMETRY', '[EXTRUDE_PLANE_CROSSES_START] Termination plane crosses or lies on the start plane inside the profile');
          }
        }
        // Also check corners of loop bounds if tilted
        if (!startEval.flat || !resolvedEndPlane.flat) {
          const minDelta = dirSign > 0
            ? Math.min(...samples.map(([u, v]) => resolvedEndPlane!.evalW(u, v) - startEval.evalW(u, v)))
            : Math.min(...samples.map(([u, v]) => startEval.evalW(u, v) - resolvedEndPlane!.evalW(u, v)));
          if (minDelta <= 1e-6) {
            fail('GEOMETRY', '[EXTRUDE_PLANE_CROSSES_START] Termination plane crosses the start plane inside the profile');
          }
        }

        const rTag = regionDefs.length === 1 ? at : `${at}_r${rIdx}`;
        let solid: Solid;
        if (startEval.flat && resolvedEndPlane.flat) {
          const w0 = startEval.evalW(0, 0);
          const w1 = resolvedEndPlane.evalW(0, 0);
          solid = buildExtrudedRegionSolid(reg.outer, reg.holes, frame, w0, w1, draft, rTag, reg.sideTags);
        } else {
          const span = Math.max(10, Math.abs(eExt.maxW - sExt.minW), Math.abs(sExt.maxW - eExt.minW));
          const pad = Math.max(20, span * 0.5);
          const backPad = startEval.flat
            ? 0
            : draft === 0
              ? pad
              : Math.max(0.5, Math.min(4.0, (sExt.maxW - sExt.minW) * Math.abs(Math.tan((draft * Math.PI) / 180)) + 0.5));
          const wStart = startEval.flat
            ? startEval.evalW(0, 0)
            : (dirSign > 0 ? sExt.minW - backPad : sExt.maxW + backPad);
          const endDirReach = resolvedEndPlane.flat
            ? (resolvedEndPlane.evalW(0, 0) - wStart) * dirSign
            : dirSign > 0
              ? eExt.maxW - wStart
              : wStart - eExt.minW;
          let fwdPad = 0;
          if (!resolvedEndPlane.flat) {
            if (draft === 0) {
              fwdPad = pad;
            } else {
              const nEndLocal = worldToLocalVector(resolvedEndPlane.worldNormal, frame);
              const slope = Math.hypot(nEndLocal[0], nEndLocal[1]) / Math.max(1e-6, Math.abs(nEndLocal[2]));
              const tanDraft = Math.abs(Math.tan((draft * Math.PI) / 180));
              const tiltGrowth = (endDirReach * tanDraft * slope) / Math.max(0.15, 1 - tanDraft * slope);
              fwdPad = Math.max(2.0, Math.min(pad, tiltGrowth * 2 + 2.0));
            }
          }
          const built = buildSafeDraftedRegion(
            reg.outer,
            reg.holes,
            frame,
            wStart,
            dirSign,
            endDirReach,
            endDirReach + fwdPad,
            draft,
            `${rTag}_raw`,
            reg.sideTags,
          );
          solid = built.solid;
          const rawBrep = ops.brepOf({ solid }, `${rTag}_raw`);
          const box = brepBounds(rawBrep);
          if (!startEval.flat) {
            // Start plane: keep the +dirSign side of startEval
            const startKeepNormal = scale(startEval.worldNormal, dirSign);
            const startHalf = buildPlaneHalfSpaceSolid(startEval.worldPoint, startKeepNormal, box, `${rTag}_hs_start`);
            solid = ops.boolean(solid, startHalf, 'intersection', resolvedEndPlane.flat ? rTag : `${rTag}_clip_start`);
          }
          if (!resolvedEndPlane.flat) {
            // End plane: keep the -dirSign side of resolvedEndPlane
            const endKeepNormal = scale(resolvedEndPlane.worldNormal, -dirSign);
            const endHalf = buildPlaneHalfSpaceSolid(resolvedEndPlane.worldPoint, endKeepNormal, box, `${rTag}_hs_end`);
            solid = ops.boolean(solid, endHalf, 'intersection', rTag);
          }
        }
        validateBrepStrict(solid, ops, rTag, 'Extrude termination', fail);
        regionSolids.push(solid);
      }

      return applyExtrudeBooleanOp(regionSolids, op, targetParts, at, ops, fail);
    }
  }

  // Case 2: Extrude `To Next` (or curved/body `To Object`)
  const dirSign: 1 | -1 = direction ?? (height !== undefined && height < 0 ? -1 : 1);
  const rayDir = scale(sketchZ, dirSign);

  const candidates: ActiveSolidCandidate[] = to && to.kind === 'object'
    ? [{ id: '__to_object__', partIndex: 0, part: to.part }]
    : targetParts?.length
      ? targetParts.map((part, idx) => ({ id: `__target_${idx}__`, partIndex: idx, part }))
      : [...activeSolids];

  if (candidates.length === 0) {
    fail('SELECTION', '[EXTRUDE_TO_NEXT_MISS] Extrude To Next found no existing solid body to terminate against');
  }

  const candidateBreps = candidates.map((c, idx) => ({
    candidate: c,
    brep: ops.brepOf(c.part, `${at}_cand_${idx}`),
  }));

  const probeEps = 1e-3;
  const producedSolids: Solid[] = [];
  const touchedCandidateIndices = new Set<number>();

  for (let rIdx = 0; rIdx < regionDefs.length; rIdx++) {
    const reg = regionDefs[rIdx];
    const { samples, bounds } = sampleRegionPoints2D(reg.outer, reg.holes);
    const sExt = sampleExtents(startEval, samples, bounds);
    const rTag = regionDefs.length === 1 ? at : `${at}_r${rIdx}`;

    // Classify every sample point along rayDir
    let insideCount = 0;
    let outsideCount = 0;
    const hostIndicesForInside = new Set<number>();
    let hitCount = 0;
    let missCount = 0;
    let maxFirstHitT = 0;
    let maxExitT = 0;
    let minNextEnterT = Infinity;
    let minBackClearance = Infinity;
    const hitCandidateIndices = new Set<number>();
    const probePoints: Point[] = [];

    for (const [u, v] of samples) {
      const wStart = startEval.evalW(u, v);
      const startPt = localToWorldPoint([u, v, wStart], frame);
      const probePt = add(startPt, scale(rayDir, probeEps));
      probePoints.push(probePt);

      let insideAny = -1;
      for (let ci = 0; ci < candidateBreps.length; ci++) {
        if (isPointInsideBrep(probePt, candidateBreps[ci].brep)) {
          insideAny = ci;
          break;
        }
      }
      if (insideAny >= 0) {
        insideCount++;
        hostIndicesForInside.add(insideAny);
        // Check backward clearance behind startPt (so cut prism can clear coplanar entry face without hitting material behind)
        const backHits = castRayAgainstBrep(candidateBreps[insideAny].brep, startPt, scale(rayDir, -1), 1e-4);
        const startInsideBehind = isPointInsideBrep(add(startPt, scale(rayDir, -probeEps)), candidateBreps[insideAny].brep);
        if (startInsideBehind) {
          minBackClearance = 0;
        } else if (backHits.length > 0) {
          if (backHits[0].t < minBackClearance) minBackClearance = backHits[0].t;
        }
        // Trace forward hits inside this host body to find first exit and next re-entry
        const fwdHits = castRayAgainstBrep(candidateBreps[insideAny].brep, startPt, rayDir, 1e-5);
        const firstExit = fwdHits.find(h => !h.entering);
        if (!firstExit) {
          return fail('GEOMETRY', '[EXTRUDE_TO_NEXT_MISS] Cut To Next ray could not locate an exit face on the target body');
        }
        if (firstExit.t > maxExitT) maxExitT = firstExit.t;
        const nextEnter = fwdHits.find(h => h.entering && h.t > firstExit.t + 1e-4);
        if (nextEnter && nextEnter.t < minNextEnterT) minNextEnterT = nextEnter.t;
      } else {
        outsideCount++;
        let bestT = Infinity;
        let bestCi = -1;
        for (let ci = 0; ci < candidateBreps.length; ci++) {
          const fwdHits = castRayAgainstBrep(candidateBreps[ci].brep, startPt, rayDir, 1e-5);
          if (fwdHits.length > 0 && fwdHits[0].t < bestT) {
            bestT = fwdHits[0].t;
            bestCi = ci;
          }
        }
        if (bestCi >= 0) {
          hitCount++;
          hitCandidateIndices.add(bestCi);
          if (bestT > maxFirstHitT) maxFirstHitT = bestT;
        } else {
          missCount++;
        }
      }
    }

    // Explicit refusal #3: profile starts straddling inside & outside a solid
    if (insideCount > 0 && outsideCount > 0) {
      fail('GEOMETRY', '[EXTRUDE_TO_NEXT_STRADDLE] Extrude To Next profile starts partially inside and partially outside a solid body');
    }

    // Explicit refusal #4: Cut To Next starting outside any solid
    if (op === 'cut' && insideCount === 0) {
      fail('GEOMETRY', '[EXTRUDE_TO_NEXT_CUT_OUTSIDE] Cut To Next profile must start inside (or on an entry face of) a solid body');
    }

    if (insideCount > 0) {
      // Starting inside solid(s): Cut To Next (or New/Join to first exit face)
      for (const ci of hostIndicesForInside) touchedCandidateIndices.add(ci);
      const hostList = [...hostIndicesForInside].map(ci => candidateBreps[ci]);
      const hostSolid: Solid = hostList.slice(1).reduce<Solid>(
        (acc, item) => ops.boolean(acc, item.candidate.part.solid, 'union', `${rTag}_host_u`),
        hostList[0].candidate.part.solid,
      );

      if (op === 'cut') {
        // If there is clean air gap between deepest Wall #1 exit and closest Wall #2 re-entry,
        // extend the cutter slightly into the air gap so the exit boolean has zero coplanar degeneracy
        // while guaranteeing Wall #2 is untouched.
        const airGap = minNextEnterT - maxExitT;
        if (airGap > 0.05) {
          const exitPad = Number.isFinite(airGap) ? Math.min(1.0, 0.25 * airGap) : 1.0;
          const startPad = draft === 0 && minBackClearance > 0.02
            ? Math.min(0.5, Number.isFinite(minBackClearance) ? 0.25 * minBackClearance : 0.5)
            : 0;
          let cutter: Solid;
          if (startEval.flat) {
            const w0 = startEval.evalW(0, 0);
            const wStartPadded = w0 - dirSign * startPad;
            const built = buildSafeDraftedRegion(
              reg.outer,
              reg.holes,
              frame,
              wStartPadded,
              dirSign,
              startPad + maxExitT,
              startPad + maxExitT + exitPad,
              draft,
              `${rTag}_cut`,
              reg.sideTags,
            );
            cutter = built.solid;
          } else {
            const pad = Math.max(20, maxExitT * 0.5);
            const backPad = draft === 0 ? pad : Math.max(0.5, Math.min(4.0, (sExt.maxW - sExt.minW) * Math.abs(Math.tan((draft * Math.PI) / 180)) + 0.5));
            const wStart0 = dirSign > 0 ? sExt.minW - backPad : sExt.maxW + backPad;
            const startSpan = sExt.maxW - sExt.minW;
            const minReq = backPad + startSpan + maxExitT + exitPad;
            const built = buildSafeDraftedRegion(
              reg.outer,
              reg.holes,
              frame,
              wStart0,
              dirSign,
              minReq,
              minReq + (draft === 0 ? pad : 2.0),
              draft,
              `${rTag}_cut_raw`,
              reg.sideTags,
            );
            cutter = built.solid;
            const rawBox = brepBounds(ops.brepOf({ solid: cutter }, `${rTag}_cut_raw`));
            const startKeepNormal = scale(startEval.worldNormal, dirSign);
            const startPtShifted = add(startEval.worldPoint, scale(rayDir, -startPad));
            const startHalf = buildPlaneHalfSpaceSolid(startPtShifted, startKeepNormal, rawBox, `${rTag}_cut_hs0`);
            const endPtShifted = add(startEval.worldPoint, scale(rayDir, maxExitT + exitPad));
            const endHalf = buildPlaneHalfSpaceSolid(endPtShifted, scale(startKeepNormal, -1), rawBox, `${rTag}_cut_hs1`);
            cutter = ops.boolean(ops.boolean(cutter, startHalf, 'intersection', `${rTag}_cut_c0`), endHalf, 'intersection', `${rTag}_cut`);
          }
          producedSolids.push(cutter);
        } else {
          // Overlapping exit & Wall #2 elevations (e.g., steeply sloped cavity):
          // isolate exact first-wall solid plug via connected components of (P_long ∩ B_host).
          const pad = Math.max(20, 0.5 * maxExitT);
          const backPad = startEval.flat ? 0 : (draft === 0 ? pad : Math.max(0.5, Math.min(4.0, (sExt.maxW - sExt.minW) * Math.abs(Math.tan((draft * Math.PI) / 180)) + 0.5)));
          const wStart0 = startEval.flat
            ? startEval.evalW(0, 0)
            : (dirSign > 0 ? sExt.minW - backPad : sExt.maxW + backPad);
          const minReq = backPad + (sExt.maxW - sExt.minW) + maxExitT;
          let pLong = buildSafeDraftedRegion(reg.outer, reg.holes, frame, wStart0, dirSign, minReq, minReq + pad, draft, `${rTag}_long`, reg.sideTags).solid;
          if (!startEval.flat) {
            const rawBox = brepBounds(ops.brepOf({ solid: pLong }, `${rTag}_long`));
            const startKeepNormal = scale(startEval.worldNormal, dirSign);
            const startHalf = buildPlaneHalfSpaceSolid(startEval.worldPoint, startKeepNormal, rawBox, `${rTag}_hs0`);
            pLong = ops.boolean(pLong, startHalf, 'intersection', `${rTag}_long_c`);
          }
          const intersected = ops.boolean(pLong, hostSolid, 'intersection', `${rTag}_plug`);
          const comps = splitConnectedBrepComponents(ops.brepOf({ solid: intersected }, `${rTag}_plug`), `${rTag}_pc`);
          const kept = comps.filter(comp => probePoints.some(pt => isPointInsideBrep(pt, comp)));
          if (!kept.length) {
            fail('GEOMETRY', '[EXTRUDE_TO_NEXT_MISS] Cut To Next failed to isolate the first-wall intersection volume');
          }
          const plugSolid = kept.slice(1).reduce<Solid>(
            (acc, b, i) => ops.boolean(acc, { kind: 'brep', brep: b }, 'union', `${rTag}_plug_u${i}`),
            { kind: 'brep', brep: kept[0] },
          );
          producedSolids.push(plugSolid);
        }
      } else {
        // op === 'new' | 'join' starting inside solid: clip to first exit plug
        const pad = Math.max(20, 0.5 * maxExitT);
        const backPad = startEval.flat ? 0 : (draft === 0 ? pad : Math.max(0.5, Math.min(4.0, (sExt.maxW - sExt.minW) * Math.abs(Math.tan((draft * Math.PI) / 180)) + 0.5)));
        const wStart0 = startEval.flat
          ? startEval.evalW(0, 0)
          : (dirSign > 0 ? sExt.minW - backPad : sExt.maxW + backPad);
        const minReq = backPad + (sExt.maxW - sExt.minW) + maxExitT;
        let pLong = buildSafeDraftedRegion(reg.outer, reg.holes, frame, wStart0, dirSign, minReq, minReq + pad, draft, `${rTag}_long`, reg.sideTags).solid;
        if (!startEval.flat) {
          const rawBox = brepBounds(ops.brepOf({ solid: pLong }, `${rTag}_long`));
          const startKeepNormal = scale(startEval.worldNormal, dirSign);
          const startHalf = buildPlaneHalfSpaceSolid(startEval.worldPoint, startKeepNormal, rawBox, `${rTag}_hs0`);
          pLong = ops.boolean(pLong, startHalf, 'intersection', `${rTag}_long_c`);
        }
        const intersected = ops.boolean(pLong, hostSolid, 'intersection', `${rTag}_plug`);
        const comps = splitConnectedBrepComponents(ops.brepOf({ solid: intersected }, `${rTag}_plug`), `${rTag}_pc`);
        const kept = comps.filter(comp => probePoints.some(pt => isPointInsideBrep(pt, comp)));
        if (!kept.length) fail('GEOMETRY', '[EXTRUDE_TO_NEXT_MISS] Extrude To Next failed to isolate first exit volume');
        const plugSolid = kept.slice(1).reduce<Solid>(
          (acc, b, i) => ops.boolean(acc, { kind: 'brep', brep: b }, 'union', `${rTag}_plug_u${i}`),
          { kind: 'brep', brep: kept[0] },
        );
        validateBrepStrict(plugSolid, ops, rTag, 'Extrude To Next', fail);
        producedSolids.push(plugSolid);
      }
    } else {
      // Starting outside all candidate solids (normal Join/New To Next)
      // Explicit refusal #1: complete miss
      if (hitCount === 0) {
        fail('SELECTION', '[EXTRUDE_TO_NEXT_MISS] Extrude To Next profile misses all target solid bodies');
      }
      // Explicit refusal #2: partial overhang / partial miss
      if (missCount > 0) {
        fail('GEOMETRY', '[EXTRUDE_TO_NEXT_PARTIAL_MISS] Part of the Extrude To Next profile overhangs or misses the target solid');
      }

      for (const ci of hitCandidateIndices) touchedCandidateIndices.add(ci);
      const hitList = [...hitCandidateIndices].map(ci => candidateBreps[ci]);
      const hitUnion: Solid = hitList.slice(1).reduce<Solid>(
        (acc, item, i) => ops.boolean(acc, item.candidate.part.solid, 'union', `${rTag}_hit_u${i}`),
        hitList[0].candidate.part.solid,
      );

      // Compute conservative far distance strictly past all hit bodies along rayDir
      let hitMaxW = -Infinity;
      for (const h of hitList) {
        const hb = brepBounds(h.brep);
        for (const x of [hb.min[0], hb.max[0]]) {
          for (const y of [hb.min[1], hb.max[1]]) {
            for (const z of [hb.min[2], hb.max[2]]) {
              const w = worldToLocalPoint([x, y, z], frame)[2] * dirSign;
              if (w > hitMaxW) hitMaxW = w;
            }
          }
        }
      }
      const startMinDirW = dirSign > 0 ? sExt.minW : -sExt.maxW;
      const startMaxDirW = dirSign > 0 ? sExt.maxW : -sExt.minW;
      const farMargin = Math.max(25, 0.5 * Math.max(maxFirstHitT, hitMaxW - startMinDirW));
      const desiredFarDir = Math.max(startMaxDirW + maxFirstHitT, hitMaxW) + farMargin;

      let pLong: Solid;
      let wFarDir: number;
      if (startEval.flat) {
        const w0 = startEval.evalW(0, 0);
        const w0Dir = w0 * dirSign;
        const minReq = Math.max(0.5, maxFirstHitT + 0.25);
        const built = buildSafeDraftedRegion(
          reg.outer,
          reg.holes,
          frame,
          w0,
          dirSign,
          minReq,
          Math.max(minReq, desiredFarDir - w0Dir),
          draft,
          `${rTag}_long`,
          reg.sideTags,
        );
        pLong = built.solid;
        wFarDir = w0Dir + built.actualHeight;
      } else {
        const pad = Math.max(20, maxFirstHitT * 0.5);
        const backPad = draft === 0
          ? pad
          : Math.max(0.5, Math.min(4.0, (sExt.maxW - sExt.minW) * Math.abs(Math.tan((draft * Math.PI) / 180)) + 0.5));
        const wBack = (dirSign > 0 ? sExt.minW - backPad : sExt.maxW + backPad);
        const wBackDir = wBack * dirSign;
        const minReq = Math.max(0.5, (startMaxDirW - wBackDir) + maxFirstHitT + 0.25);
        const built = buildSafeDraftedRegion(
          reg.outer,
          reg.holes,
          frame,
          wBack,
          dirSign,
          minReq,
          Math.max(minReq, desiredFarDir - wBackDir),
          draft,
          `${rTag}_long`,
          reg.sideTags,
        );
        pLong = built.solid;
        wFarDir = wBackDir + built.actualHeight;
        const rawBox = brepBounds(ops.brepOf({ solid: pLong }, `${rTag}_long`));
        const startKeepNormal = scale(startEval.worldNormal, dirSign);
        const startHalf = buildPlaneHalfSpaceSolid(startEval.worldPoint, startKeepNormal, rawBox, `${rTag}_hs0`);
        pLong = ops.boolean(pLong, startHalf, 'intersection', `${rTag}_long_c`);
      }

      // Exact analytic trim: P_long \ B_hit splits cleanly at the first encountered face(s)
      const diffSolid = ops.boolean(pLong, hitUnion, 'difference', `${rTag}_diff`);
      if (ops.empty(diffSolid)) {
        fail('GEOMETRY', '[EXTRUDE_TO_NEXT_STRADDLE] Extrude To Next produced no material before hitting the target');
      }
      const diffBrep = ops.brepOf({ solid: diffSolid }, `${rTag}_diff`);
      const components = splitConnectedBrepComponents(diffBrep, `${rTag}_comp`);

      const kept: Brep[] = [];
      for (const comp of components) {
        // Keep component if it contains the start probe points
        const touchesStart = probePoints.some(pt => isPointInsideBrep(pt, comp));
        if (!touchesStart) continue;
        // Safety verification: if a kept component reaches wFar, part of the profile bypassed the solid!
        let reachesFar = false;
        for (const v of comp.vertices) {
          const wDir = worldToLocalPoint(v.point, frame)[2] * dirSign;
          if (wDir >= wFarDir - 1e-2) {
            reachesFar = true;
            break;
          }
        }
        if (reachesFar) {
          fail('GEOMETRY', '[EXTRUDE_TO_NEXT_PARTIAL_MISS] Part of the Extrude To Next profile bypassed the target solid boundary');
        }
        kept.push(comp);
      }

      if (!kept.length) {
        fail('GEOMETRY', '[EXTRUDE_TO_NEXT_MISS] Extrude To Next could not retain a valid start-connected volume');
      }

      const trimmed = kept.slice(1).reduce<Solid>(
        (acc, b, i) => ops.boolean(acc, { kind: 'brep', brep: b }, 'union', `${rTag}_keep_u${i}`),
        { kind: 'brep', brep: kept[0] },
      );
      validateBrepStrict(trimmed, ops, rTag, 'Extrude To Next', fail);
      producedSolids.push(trimmed);
    }
  }

  // Determine boolean target bodies when op !== 'new'
  let effectiveTargets: readonly Part[] | undefined = targetParts;
  if (op !== 'new' && (!effectiveTargets || effectiveTargets.length === 0)) {
    const autoList = [...touchedCandidateIndices].map(ci => candidateBreps[ci].candidate);
    if (!autoList.length) {
      fail('REFERENCE', `extrude with op '${op}' requires a target solid`);
    }
    if (consumeActive) {
      for (const c of autoList) {
        if (!c.id.startsWith('__')) consumeActive(c.id, c.partIndex);
      }
    }
    effectiveTargets = autoList.map(c => c.part);
  }

  return applyExtrudeBooleanOp(producedSolids, op, effectiveTargets, at, ops, fail);
}

function applyExtrudeBooleanOp(
  regionSolids: readonly Solid[],
  op: 'new' | 'join' | 'cut' | 'intersect',
  targetParts: readonly Part[] | undefined,
  at: string,
  ops: TerminationOps,
  fail: FailFn,
): Part[] {
  if (op === 'new' || !targetParts?.length) {
    if (regionSolids.length === 1) return [{ solid: regionSolids[0] }];
    const merged = regionSolids.slice(1).reduce<Solid>(
      (acc, s, i) => ops.boolean(acc, s, 'union', `${at}_reg_u${i}`),
      regionSolids[0],
    );
    return [{ solid: merged }];
  }

  const combinedTool = regionSolids.slice(1).reduce<Solid>(
    (acc, s, i) => ops.boolean(acc, s, 'union', `${at}_tool_u${i}`),
    regionSolids[0],
  );

  if (op === 'join') {
    const base = targetParts.slice(1).reduce<Solid>(
      (acc, p, i) => ops.boolean(acc, p.solid, 'union', `${at}_base_u${i}`),
      targetParts[0].solid,
    );
    const out = ops.boolean(base, combinedTool, 'union', at);
    validateBrepStrict(out, ops, at, 'Extrude join', fail);
    return [{ solid: out }];
  }

  const boolOp = op === 'cut' ? 'difference' : 'intersection';
  const outParts: Part[] = [];
  for (let i = 0; i < targetParts.length; i++) {
    const base = targetParts[i].solid;
    const out = ops.boolean(base, combinedTool, boolOp, targetParts.length === 1 ? at : `${at}_${i}`);
    validateBrepStrict(out, ops, at, `Extrude ${op}`, fail);
    outParts.push({ solid: out });
  }
  return outParts;
}

// ---- 2. Revolve Construction Plane & Point Termination ------------------------------------------

export interface ResolveRevolveTerminationInput {
  readonly profile: readonly ProfileSegmentInput[];
  readonly axisOrigin: XY;
  readonly axisDirection: XY;
  readonly frame?: Frame;
  readonly fromObject?: RevolveBoundarySpec;
  readonly to?: RevolveBoundarySpec;
  readonly explicitAngle?: number;
  readonly explicitStartAngle?: number;
  readonly direction?: 1 | -1;
  readonly fail: FailFn;
}

function wrapRadians2Pi(rad: number): number {
  const twoPi = 2 * Math.PI;
  let r = rad % twoPi;
  if (r < 0) r += twoPi;
  return r;
}

export function resolveRevolveTerminationAngles(input: ResolveRevolveTerminationInput): {
  readonly startAngle: number;
  readonly angle: number;
} {
  const { profile, axisOrigin, axisDirection, frame, fromObject, to, explicitAngle, explicitStartAngle, direction, fail } = input;
  const dl = Math.hypot(axisDirection[0], axisDirection[1]);
  if (!(dl > 1e-12)) fail('INPUT', 'revolve axis direction must be non-zero');
  const d: Point = [axisDirection[0] / dl, axisDirection[1] / dl, 0];
  const s: Point = [-d[1], d[0], 0];
  const A0: Point = [axisOrigin[0], axisOrigin[1], 0];

  // Match brep/revolve.ts exact profile side convention (ρ > 0 along S, turning toward +Z)
  const loop = buildProfileLoop(profile, { maximumSegments: 1024 });
  let side = 0;
  for (const seg of loop.segments) {
    const pts: XY[] = seg.kind === 'arc'
      ? [seg.start, seg.end, [seg.center[0] + seg.radius * Math.cos(seg.startAngle + seg.sweep * 0.5), seg.center[1] + seg.radius * Math.sin(seg.startAngle + seg.sweep * 0.5)]]
      : [seg.start, seg.end];
    for (const p of pts) {
      const rho = dot(sub([p[0], p[1], 0], A0), s);
      if (Math.abs(rho) > 1e-7) {
        side = Math.sign(rho);
        break;
      }
    }
    if (side !== 0) break;
  }
  if (side === 0) fail('GEOMETRY', 'revolve profile lies on the axis');
  const S: Point = side > 0 ? s : scale(s, -1);
  const D: Point = side > 0 ? d : scale(d, -1);

  const resolveBoundaryCandidates = (spec: RevolveBoundarySpec, role: string): number[] => {
    if (spec.kind === 'point') {
      const q = worldToLocalPoint(spec.point, frame);
      const qS = dot(sub(q, A0), S);
      const qZ = q[2];
      if (Math.hypot(qS, qZ) <= 1e-6) {
        fail('GEOMETRY', `[REVOLVE_POINT_ON_AXIS] ${role} construction point lies on the revolve axis`);
      }
      return [Math.atan2(qZ, qS)];
    }
    // Plane must contain the revolve axis (A0, D)
    const p0 = worldToLocalPoint(spec.plane.point, frame);
    const n = unit(worldToLocalVector(spec.plane.normal, frame));
    const axisPerpErr = Math.abs(dot(D, n));
    const axisDistErr = Math.abs(dot(sub(A0, p0), n));
    if (axisPerpErr > 1e-6 || axisDistErr > 1e-5) {
      fail('GEOMETRY', `[REVOLVE_PLANE_NOT_CONTAINING_AXIS] ${role} plane does not contain the revolve axis`);
    }
    // If plane's origin point itself lies off-axis, it selects one specific half-plane cleanly.
    const p0S = dot(sub(p0, A0), S);
    const p0Z = p0[2];
    if (Math.hypot(p0S, p0Z) > 1e-5) {
      return [Math.atan2(p0Z, p0S)];
    }
    const nS = dot(n, S);
    const nZ = n[2];
    return [Math.atan2(nS, -nZ), Math.atan2(-nS, nZ)];
  };

  const dirSign: 1 | -1 = direction ?? 1;

  // Start angle
  let startRad: number;
  if (fromObject) {
    const startCands = resolveBoundaryCandidates(fromObject, 'Start');
    if (startCands.length === 1) {
      startRad = startCands[0];
    } else {
      // Pick the half-plane closest to 0 (the sketch plane)
      startRad = Math.abs(startCands[0]) <= Math.abs(startCands[1]) ? startCands[0] : startCands[1];
    }
  } else {
    startRad = ((explicitStartAngle ?? 0) * Math.PI) / 180;
  }

  // End angle / sweep
  let sweepRad: number;
  if (to) {
    const endCands = resolveBoundaryCandidates(to, 'Termination');
    let bestSweep = Infinity;
    for (const phiEnd of endCands) {
      const rawDelta = dirSign > 0
        ? wrapRadians2Pi(phiEnd - startRad)
        : wrapRadians2Pi(startRad - phiEnd);
      if (rawDelta > 1e-6 && rawDelta < bestSweep) {
        bestSweep = rawDelta;
      }
    }
    if (!Number.isFinite(bestSweep) || bestSweep <= 1e-6) {
      fail('PARAMETER', '[REVOLVE_ZERO_SWEEP] Revolve termination target coincides with the start angle');
    }
    sweepRad = bestSweep;
  } else {
    const deg = explicitAngle ?? 360;
    if (!Number.isFinite(deg) || !(deg > 0 && deg <= 360)) {
      fail('INPUT', 'angle must be in (0, 360]');
    }
    sweepRad = (deg * Math.PI) / 180;
  }

  let finalStartDeg = (startRad * 180) / Math.PI;
  let finalAngleDeg = (sweepRad * 180) / Math.PI;
  if (dirSign < 0) {
    finalStartDeg -= finalAngleDeg;
  }
  // Normalize startAngle strictly into (-360, 360) for revolveProfile
  while (finalStartDeg >= 360) finalStartDeg -= 360;
  while (finalStartDeg <= -360) finalStartDeg += 360;
  if (Math.abs(finalStartDeg) < 1e-9) finalStartDeg = 0;
  finalAngleDeg = Math.min(360, Math.max(1e-6, finalAngleDeg));

  return { startAngle: finalStartDeg, angle: finalAngleDeg };
}

// ---- 3. Hole Construction Plane/Point `From`/`To` & Far-Side Seat -------------------------------

/** Compute scalar coordinate `s` along the hole axis `P(s) = axisOrigin + s * drillDir` where a plane or point lies. */
export function resolveHoleBoundaryAlongAxis(
  spec: HoleBoundarySpec,
  axisOrigin: Point,
  drillDir: Point,
  role: string,
  fail: FailFn,
): { readonly s: number; readonly tiltedPlane?: ResolvedPlane } {
  const d = unit(drillDir);
  if (spec.kind === 'point') {
    const s = dot(sub(spec.point, axisOrigin), d);
    return { s };
  }
  const n = unit(spec.plane.normal);
  const denom = dot(d, n);
  if (Math.abs(denom) <= 1e-6) {
    fail('GEOMETRY', `[HOLE_PLANE_PARALLEL] Hole ${role} plane is parallel to the hole axis`);
  }
  const s = dot(sub(spec.plane.point, axisOrigin), n) / denom;
  const isTilted = Math.abs(Math.abs(denom) - 1) > 1e-6;
  return { s, ...(isTilted ? { tiltedPlane: { point: spec.plane.point, normal: n } } : {}) };
}

export interface HoleEntryHit {
  readonly partIndex: number;
  readonly entryS: number;
  readonly entryPoint: Point;
  readonly entryNormal: Point;
}

export interface HoleExitHit {
  readonly partIndex: number;
  readonly exitS: number;
  readonly exitPoint: Point;
  readonly exitNormal: Point;
  readonly reachesExit: boolean;
}

/**
 * Find the earliest entry face and final exit face along `(axisOrigin, drillDir)` across ALL target
 * parts (single plate, stepped plate, bridged C-bracket, or 2 spaced plates). Also classifies whether
 * a hole ending at `sEnd` (or `null` for Through All) reaches that exit face or stops blind inside a body.
 */
export function analyzeHoleExitAcrossTargets(
  targetBreps: readonly Brep[],
  axisOrigin: Point,
  drillDir: Point,
  radius: number,
  sStart: number,
  sEnd: number | null, // null = Through All
): { readonly firstEntry: HoleEntryHit | null; readonly finalExit: HoleExitHit | null; readonly stopsBlindInside: boolean } {
  const d = unit(drillDir);
  const { u, v } = orthoBasisFromNormal(d);
  const sampleOffsets: Point[] = [
    [0, 0, 0],
    scale(u, 0.45 * radius),
    scale(u, -0.45 * radius),
    scale(v, 0.45 * radius),
    scale(v, -0.45 * radius),
  ];

  let firstEntry: HoleEntryHit | null = null;
  let bestExit: HoleExitHit | null = null;
  let stopsBlindInside = false;

  // Check if explicit sEnd terminates strictly inside any target solid
  if (sEnd !== null) {
    const endProbe = add(axisOrigin, scale(d, sEnd - 1e-3));
    const justPastEnd = add(axisOrigin, scale(d, sEnd + 2e-3));
    for (let pi = 0; pi < targetBreps.length; pi++) {
      if (isPointInsideBrep(justPastEnd, targetBreps[pi])) {
        stopsBlindInside = true;
        break;
      }
      if (!stopsBlindInside && isPointInsideBrep(endProbe, targetBreps[pi])) {
        const hitsAhead = castRayAgainstBrep(targetBreps[pi], add(axisOrigin, scale(d, sEnd)), d, 2e-3);
        const exitAhead = hitsAhead.find(h => !h.entering);
        if (exitAhead && exitAhead.t > 2e-3) {
          stopsBlindInside = true;
          break;
        }
      }
    }
  }

  const maxSearchS = sEnd === null ? Infinity : sEnd + 2e-3;
  for (let pi = 0; pi < targetBreps.length; pi++) {
    const brep = targetBreps[pi];
    let foundEntryForPart = false;
    let foundExitForPart = false;
    for (let si = 0; si < sampleOffsets.length; si++) {
      const rayOrigin = add(axisOrigin, sampleOffsets[si]);
      const hits = castRayAgainstBrep(brep, rayOrigin, d, sStart - 1e-3);
      for (const hit of hits) {
        if (hit.t > maxSearchS) continue;
        if (hit.entering) {
          foundEntryForPart = true;
          if (!firstEntry || hit.t < firstEntry.entryS - 1e-4) {
            firstEntry = {
              partIndex: pi,
              entryS: hit.t,
              entryPoint: add(axisOrigin, scale(d, hit.t)),
              entryNormal: hit.normal,
            };
          }
        } else {
          foundExitForPart = true;
          if (!bestExit || hit.t > bestExit.exitS + 1e-4) {
            bestExit = {
              partIndex: pi,
              exitS: hit.t,
              exitPoint: add(axisOrigin, scale(d, hit.t)),
              exitNormal: hit.normal,
              reachesExit: true,
            };
          }
        }
      }
      if (si === 0 && foundEntryForPart && foundExitForPart) break;
    }
  }

  return { firstEntry, finalExit: bestExit, stopsBlindInside };
}

/**
 * Build an exact analytic counterbore cylinder or countersink cone cutter at `seatOrigin`
 * oriented inward along `seatDir` (for near seat: `seatDir = drillDir`; for far seat: `seatDir = -drillDir`).
 */
export function buildHoleSeatCutter(
  seat: HoleSeatSpec,
  boreRadius: number,
  seatOrigin: Point,
  seatDir: Point,
  id: string,
  tagPrefix: string,
  overRim?: number,
): Solid {
  const dir = unit(seatDir);
  const { u, v } = orthoBasisFromNormal(dir);

  if (seat.type === 'counterbore') {
    const R = seat.diameter / 2;
    const e = overRim !== undefined ? overRim : Math.min(0.5, seat.depth * 0.5, R);
    const cylinder = prismaticFromProfile({
      outer: [{ kind: 'arc', start: [R, 0], center: [0, 0], direction: 'ccw' }],
      from: -e,
      height: seat.depth + e,
      tag: `${tagPrefix}counterbore`,
    });
    const raw = brepFromPrismatic(cylinder, { id });
    // Local +Z maps to `dir` (into material from seatOrigin)
    const matrix: BrepAffine['matrix'] = [
      u[0], v[0], dir[0],
      u[1], v[1], dir[1],
      u[2], v[2], dir[2],
    ];
    return { kind: 'brep', brep: transformBrep(raw, { matrix, offset: seatOrigin }) };
  }

  // Countersink cone revolved about local +Y, mapped so local +Y -> `dir` (det = +1: x->u, y->dir, z->-v)
  const R = seat.diameter / 2;
  const tanHalf = Math.tan((seat.angle * Math.PI) / 360);
  const cskDepth = (R - boreRadius) / tanHalf;
  const e = overRim !== undefined ? overRim : Math.min(0.5, R);
  const cone = revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, -e] },
      { kind: 'line', start: [R + e * tanHalf, -e] },
      { kind: 'line', start: [boreRadius, cskDepth] },
      { kind: 'line', start: [0, cskDepth] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  // Columns: col0 = u, col1 = dir, col2 = u × dir = -v => det([u, dir, -v]) = +1
  const wAxis = cross(u, dir);
  const matrix: BrepAffine['matrix'] = [
    u[0], dir[0], wAxis[0],
    u[1], dir[1], wAxis[1],
    u[2], dir[2], wAxis[2],
  ];
  const placed = transformBrep(
    cone,
    { matrix, offset: seatOrigin },
    name => name.split('|').map(q => q.replace(`${id}.`, `${tagPrefix}countersink-`)).join('|'),
  );
  return { kind: 'brep', brep: placed };
}

/** Validate a hole seat spec (`counterbore` or `countersink`) upfront with explicit finite/domain bounds. */
export function validateHoleSeatSpec(
  seat: HoleSeatSpec,
  boreRadius: number,
  role: string,
  fail: FailFn,
): void {
  if (seat.type === 'counterbore') {
    if (!Number.isFinite(seat.diameter) || !(seat.diameter > 2 * boreRadius)) {
      fail('INPUT', `${role} counterbore diameter (${seat.diameter} mm) must exceed the hole diameter (${2 * boreRadius} mm)`);
    }
    if (!Number.isFinite(seat.depth) || !(seat.depth > 0)) {
      fail('INPUT', `${role} counterbore depth must be positive`);
    }
  } else {
    if (!Number.isFinite(seat.diameter) || !(seat.diameter > 2 * boreRadius)) {
      fail('INPUT', `${role} countersink diameter (${seat.diameter} mm) must exceed the hole diameter (${2 * boreRadius} mm)`);
    }
    if (!Number.isFinite(seat.angle) || !(seat.angle > 0 && seat.angle < 180)) {
      fail('INPUT', `${role} countersink angle must be strictly between 0 and 180 degrees`);
    }
  }
}
