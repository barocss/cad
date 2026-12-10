import type { Point } from '@barocss/cad/internal/part-kernel';
import type { Brep, BrepCoedge, BrepEdge, BrepFace } from '@barocss/cad/internal/part-kernel';
import { checkBrep } from '@barocss/cad/internal/part-kernel';
import type { BrepMesh } from '@barocss/cad/internal/part-kernel';
import type { BrepAffine } from '@barocss/cad/internal/part-kernel';
import { faceGeometry } from '@barocss/cad/internal/part-kernel';
import type { TriangleBvh } from '@barocss/cad/internal/part-kernel';
import { prismaticFromProfile, type PrismaticSolid } from '@barocss/cad/internal/part-kernel';
import type { ProfileSegmentInput, XY } from '@barocss/cad/internal/part-kernel';
import type { SheetReport } from './sheet-metal.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '@barocss/cad/internal/part-kernel';

export type JoineryErrorCategory = 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'CAPABILITY';
export type JoineryFail = (code: JoineryErrorCategory, detail: string) => never;

export type JoinerySolid =
  | { readonly kind: 'upright'; readonly solid: PrismaticSolid }
  | { readonly kind: 'brep'; readonly brep: Brep };

export interface JoineryPart {
  readonly solid: JoinerySolid;
  readonly sheet?: SheetReport;
}

export interface JoineryOps {
  readonly boolean: (a: JoinerySolid, b: JoinerySolid, op: 'union' | 'difference' | 'intersection', at: string, edgeFitTolerance?: number) => JoinerySolid;
  readonly brepOf: (p: JoineryPart, id: string) => Brep;
  readonly empty: (s: JoinerySolid) => boolean;
  readonly exactVolume: (s: JoinerySolid) => number;
  readonly affine: (s: JoinerySolid, m: BrepAffine['matrix'], o: readonly number[], rename?: ((n: string) => string) | string) => JoinerySolid;
}

export const JOINERY_OVERSHOOT = 1.0;

/** Snaps near-zero / near-unit components for exact cardinal frames. */
export function snapVec(v: Point): Point {
  const n = unit(v);
  return n.map(c => (Math.abs(c) < 1e-12 ? 0 : Math.abs(Math.abs(c) - 1) < 1e-12 ? Math.sign(c) : c)) as Point;
}

/** Right-handed orthonormal basis `(xAxis, yAxis)` perpendicular to unit `zAxis`. */
export function orthogonalBasis(zAxis: Point): readonly [Point, Point] {
  const z = snapVec(zAxis);
  const seed: Point = Math.abs(z[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const x = snapVec(sub(seed, scale(z, dot(seed, z))));
  const y = snapVec(cross(z, x));
  return [x, y];
}

/** Signed polygon area in 2D (`> 0` for counter-clockwise). */
export function polygonArea2D(poly: readonly XY[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * sum;
}

/** Ensures a 2D polygon is counter-clockwise and free of duplicate near-vertices. */
export function normalizeLoop2D(points: readonly XY[]): XY[] {
  const clean: XY[] = [];
  for (const p of points) {
    if (!clean.length || Math.hypot(p[0] - clean[clean.length - 1][0], p[1] - clean[clean.length - 1][1]) > 1e-6) {
      clean.push([p[0], p[1]]);
    }
  }
  if (clean.length > 1 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) <= 1e-6) {
    clean.pop();
  }
  if (polygonArea2D(clean) < 0) clean.reverse();
  return clean;
}

/**
 * Extrudes a 2D polygon (plus optional holes) from `z0` to `z1` along `zAxis` in frame `(origin, xAxis, yAxis, zAxis)`.
 * Preserves upright prismatic representation whenever `zAxis` aligns with ±world Z.
 */
export function extrudedPrism(
  outerPts: readonly XY[],
  z0: number,
  z1: number,
  origin: Point,
  xAxis: Point,
  yAxis: Point,
  zAxis: Point,
  tag: string,
  ops: JoineryOps,
  holesPts?: readonly (readonly XY[])[],
): JoinerySolid {
  const toSeg = (ring: readonly XY[]): ProfileSegmentInput[] => ring.map(start => ({ kind: 'line', start }));
  return extrudedSegmentsPrism(
    toSeg(normalizeLoop2D(outerPts)),
    z0,
    z1,
    origin,
    xAxis,
    yAxis,
    zAxis,
    tag,
    ops,
    holesPts?.map(h => toSeg(normalizeLoop2D(h))),
  );
}

/** Extrudes general profile segments (`line` / `arc`) in `(origin, xAxis, yAxis, zAxis)` with exact right-handed transform. */
export function extrudedSegmentsPrism(
  outerSegs: readonly ProfileSegmentInput[],
  z0: number,
  z1: number,
  origin: Point,
  xAxis: Point,
  yAxis: Point,
  zAxis: Point,
  tag: string,
  ops: JoineryOps,
  holeSegs?: readonly (readonly ProfileSegmentInput[])[],
): JoinerySolid {
  const xa = snapVec(xAxis);
  let ya = snapVec(yAxis);
  let za = snapVec(zAxis);
  let f0 = z0, f1 = z1;
  if (Math.abs(za[0]) < 1e-12 && Math.abs(za[1]) < 1e-12 && za[2] < 0) {
    za = [0, 0, 1];
    f0 = -z1;
    f1 = -z0;
  }
  const flipY = dot(cross(xa, ya), za) < 0;
  if (flipY) ya = scale(ya, -1);

  const mapSeg = (s: ProfileSegmentInput): ProfileSegmentInput =>
    !flipY
      ? s
      : s.kind === 'line'
        ? { kind: 'line', start: [s.start[0], -s.start[1]] }
        : s.kind === 'arc'
          ? {
              kind: 'arc',
              start: [s.start[0], -s.start[1]],
              center: [s.center[0], -s.center[1]],
              direction: s.direction === 'ccw' ? 'cw' : 'ccw',
            }
          : {
              ...s,
              start: [s.start[0], -s.start[1]],
              controlPoints: s.controlPoints.map(p => [p[0], -p[1]] as XY),
            };

  const solid = prismaticFromProfile({
    outer: outerSegs.map(mapSeg),
    ...(holeSegs?.length ? { holes: holeSegs.map(h => h.map(mapSeg)) } : {}),
    height: f1 - f0,
    from: f0,
    tag,
  });
  const m: BrepAffine['matrix'] = [xa[0], ya[0], za[0], xa[1], ya[1], za[1], xa[2], ya[2], za[2]];
  return ops.affine({ kind: 'upright', solid }, m, origin);
}

/** Finds a unique named edge on a B-rep, matching by exact id/name or split prefix `#k`. */
export function edgeByName(brep: Brep, name: string, fail: JoineryFail): BrepEdge {
  const exact = brep.edges.filter(e => e.name === name || e.id === name);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) fail('REFERENCE', `more than one edge named ${name}`);
  const base = name.replace(/#\d+$/, '');
  const split = brep.edges.filter(e => (e.name ?? e.id).replace(/#\d+$/, '') === base);
  if (split.length === 1) return split[0];
  if (split.length > 1) fail('REFERENCE', `more than one edge of ${base}: give a piece like ${split[0].name ?? split[0].id}`);
  fail('REFERENCE', `no edge named ${name}`);
}

/** Finds a unique named face on a B-rep, matching by exact id/name or split prefix `#k`. */
export function faceByName(brep: Brep, name: string, fail: JoineryFail): BrepFace {
  const exact = brep.faces.filter(f => f.name === name || f.id === name);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) fail('REFERENCE', `more than one face named ${name}`);
  const base = name.replace(/#\d+$/, '');
  const split = brep.faces.filter(f => (f.name ?? f.id).replace(/#\d+$/, '') === base);
  if (split.length === 1) return split[0];
  if (split.length > 1) fail('REFERENCE', `more than one face of ${base}: give a piece like ${split[0].name ?? split[0].id}`);
  fail('REFERENCE', `no face named ${name}`);
}

/** Vertices along a face's boundary loops. */
export function facePoints(brep: Brep, faceId: string): Point[] {
  const loops = new Set(brep.loops.filter(l => l.face === faceId).map(l => l.id));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const out: Point[] = [];
  for (const c of brep.coedges) {
    if (!loops.has(c.loop)) continue;
    const pts = edges.get(c.edge)!.curve.controlPoints;
    out.push(pts[0], pts[pts.length - 1]);
  }
  return out;
}

/** Start and end points of a straight B-rep edge (refusing curved edges). */
export function straightEdgeEndpoints(edge: BrepEdge, label: string, fail: JoineryFail): readonly [Point, Point] {
  const pts = edge.curve.controlPoints;
  if (pts.length < 2) fail('GEOMETRY', `${label} is degenerate`);
  const a = pts[0], b = pts[pts.length - 1];
  const L = len(sub(b, a));
  if (!(L > 1e-6)) fail('GEOMETRY', `${label} has zero length`);
  const dir = unit(sub(b, a));
  for (let i = 1; i < pts.length - 1; i++) {
    const d = sub(pts[i], a);
    const perp = len(sub(d, scale(dir, dot(d, dir))));
    if (perp > 1e-5 * Math.max(1, L)) fail('GEOMETRY', `${label} is curved; joinery requires a straight edge`);
  }
  return [a, b];
}

/** Returns all manifold incident `{ coedge, face }` pairs around `edgeId`. */
export function edgeIncidentFaces(brep: Brep, edgeId: string): { coedge: BrepCoedge; face: BrepFace }[] {
  const loopToFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const out: { coedge: BrepCoedge; face: BrepFace }[] = [];
  for (const c of brep.coedges) {
    if (c.edge !== edgeId) continue;
    const fid = loopToFace.get(c.loop);
    const face = fid ? faceById.get(fid) : undefined;
    if (face) out.push({ coedge: c, face });
  }
  return out;
}

/** Reads a planar face's origin & outward unit normal, failing with `[JOINERY_NON_PLANAR]` if curved. */
export function planarOfFace(face: BrepFace, label: string, fail: JoineryFail): { readonly o: Point; readonly n: Point } {
  const g = faceGeometry(face);
  if (g.kind !== 'plane') fail('CAPABILITY', `[JOINERY_NON_PLANAR] ${label} must be planar for joinery`);
  return { o: g.o, n: unit(g.n) };
}

/** Signed solid-angle winding test on a watertight triangle mesh (`true` when `p` is strictly inside). */
export function pointInsideMesh(mesh: BrepMesh, bvh: TriangleBvh, p: Point): boolean {
  const B = bvh.box;
  if (p[0] < B[0] - 1e-5 || p[0] > B[3] + 1e-5 || p[1] < B[1] - 1e-5 || p[1] > B[4] + 1e-5 || p[2] < B[2] - 1e-5 || p[2] > B[5] + 1e-5) {
    return false;
  }
  const P = mesh.positions, I = mesh.indices;
  let omega = 0;
  for (let t = 0; t < I.length; t += 3) {
    const i0 = 3 * I[t], i1 = 3 * I[t + 1], i2 = 3 * I[t + 2];
    const ax = P[i0] - p[0], ay = P[i0 + 1] - p[1], az = P[i0 + 2] - p[2];
    const bx = P[i1] - p[0], by = P[i1 + 1] - p[1], bz = P[i1 + 2] - p[2];
    const cx = P[i2] - p[0], cy = P[i2 + 1] - p[1], cz = P[i2 + 2] - p[2];
    const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz), lc = Math.hypot(cx, cy, cz);
    if (la < 1e-12 || lb < 1e-12 || lc < 1e-12) continue;
    const bcx = by * cz - bz * cy, bcy = bz * cx - bx * cz, bcz = bx * cy - by * cx;
    const num = ax * bcx + ay * bcy + az * bcz;
    const den = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb;
    omega += 2 * Math.atan2(num, den);
  }
  return Math.abs(omega) > 2 * Math.PI;
}

/** 2D Monotone-chain convex hull in counter-clockwise order. */
export function convexHull2D(points: readonly XY[]): XY[] {
  const unique: XY[] = [];
  for (const [x, y] of points) {
    if (!unique.some(q => Math.hypot(q[0] - x, q[1] - y) <= 1e-6)) unique.push([x, y]);
  }
  unique.sort((a, b) => a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]);
  if (unique.length < 3) return unique;
  const cross2 = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: XY[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-8) lower.pop();
    lower.push(p);
  }
  const upper: XY[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-8) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Outward-offsets each edge `i -> (i+1)` of a CCW convex polygon by `edgeOffsets[i]` (mm).
 * Intersects adjacent shifted half-plane lines cleanly (avoiding mitre blowups for near-collinear consecutive edges).
 */
export function offsetConvexPolygon2D(poly: readonly XY[], edgeOffsets: readonly number[], fail: JoineryFail): XY[] {
  const n = poly.length;
  if (n < 3) fail('GEOMETRY', 'degenerate cross section for joinery');
  const lines = poly.map((a, i) => {
    const b = poly[(i + 1) % n];
    const ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey) || 1;
    // CCW polygon: outward normal to edge (a -> b) is (+ey/l, -ex/l).
    const nx = ey / l, ny = -ex / l;
    const d = nx * a[0] + ny * a[1] + edgeOffsets[i];
    return { nx, ny, d };
  });
  const out: XY[] = [];
  for (let i = 0; i < n; i++) {
    const l0 = lines[(i + n - 1) % n], l1 = lines[i];
    const det = l0.nx * l1.ny - l0.ny * l1.nx;
    if (Math.abs(det) < 1e-9) {
      out.push([poly[i][0] + l1.nx * edgeOffsets[i], poly[i][1] + l1.ny * edgeOffsets[i]]);
    } else {
      out.push([(l0.d * l1.ny - l1.d * l0.ny) / det, (l0.nx * l1.d - l1.nx * l0.d) / det]);
    }
  }
  return normalizeLoop2D(out);
}

/** Validates single-body manifold strict B-rep invariants and wraps with optional retained sheet report. */
export function finalizeJoineryPart(solid: JoinerySolid, source: JoineryPart, id: string, ops: JoineryOps, fail: JoineryFail): JoineryPart {
  const part: JoineryPart = { solid, ...(source.sheet ? { sheet: source.sheet } : {}) };
  const brep = ops.brepOf(part, id.replace('/', '_'));
  if (brep.bodies.length !== 1) fail('GEOMETRY', `[JOINERY_IN_PIECES] ${id}: joinery cut leaves ${brep.bodies.length} disconnected bodies instead of one`);
  const rep = checkBrep(brep, { strict: true });
  if (!rep.valid) fail('GEOMETRY', `${id}: ${rep.issues[0] ?? 'joinery produced invalid B-rep topology'}`);
  return part;
}

/** Snap point distance metric between two 3D points. */
export function pointDist(a: Point, b: Point): number { return dist(a, b); }
export { add, cross, dot, len, scale, sub, unit };
