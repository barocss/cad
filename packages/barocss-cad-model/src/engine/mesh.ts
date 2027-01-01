// Turns a kernel B-rep into one display mesh: tessellateBrep (watertight, one sampling per edge).
// Display faces are B-rep faces, with coplanar neighbours and the pieces of one named face (`x#1`,
// `x#2`: a cylinder wall in halves) shown as one face; display edges are the real B-rep edges minus
// seams and smooth (tangent) joints, with connected pieces between the same two faces joined. Faces and
// edges carry their persistent B-rep names, which features use to refer to them.
import { closestPointOnSurface, createCylindricalBoreCheck, evaluateSurface, evaluateSurfaceD1, faceGeometry, pointTriangleDistance2, queryEdgeFilletCapability, revolutionOf, surfaceDomain, surfaceEvaluator, surfaceSeedGrid, tessellateBrep, type Brep, type BrepFace, type BrepMesh, type BrepMeshEdge, type SurfaceSeedGrid } from '@barocss/cad';
export { sub, cross, dot, len, unit as norm } from './vec3';
import { sub, cross, dot, len, unit as norm } from './vec3';
import { nativeStraightEdgeMatches } from './nativeStraightEdge';
import { nativeCircleOf, nativeCircularFilletFrame, sameNativeCircle, type NativeCircle } from './nativeCircle';
import { tryMeasureNativeCurveLength } from './nativeCurveLength';
import { nativeClosedCircularFilletRim } from './nativeClosedCircularFilletRim';
import { nativeCylinderAreaReader } from './nativeCylinderArea';
import { insetOutlineProblem } from './insetOutline';

// (R7.3c, conventions §10.2: the one Vec3, engine/vec3's.)
import type { Vec3 } from './vec3';
import type { Axis } from '../doc/types';
export type { Vec3 };

/** Canonical quality-8 geometry of one native member of a merged display face. */
export interface NativeDisplayFace { name: string; kind: 'plane' | 'curved'; normal: Vec3; centroid: Vec3; area: number; radius?: number }
export type FaceSemanticRole = 'skin' | 'edge-wall' | 'flange' | 'bend' | 'bead-crest' | 'dimple' | 'fillet-blend' | 'cap' | 'side' | 'unknown';
/** `radius`: a cylinder's or a sphere's. */
export interface DisplayFace { nativeFaces?: NativeDisplayFace[]; index: number; id: string; name: string; kind: 'plane' | 'curved'; normal: Vec3; centroid: Vec3; area: number; radius?: number; /** A mesh region (its triangles are the surface: no chord error, A6.3). */ facet?: true; /** O8: the lump (the B-rep body, 0 first) this face is on — only on a body of two or more lumps. */ lump?: number;
  /** The full native name of an unmerged planar face in the root body mesh. */
  nativePlaneName?: string;
  /** Exact constant coordinate of the unmerged native planar support. */
  nativeAxisPlane?: { axis: Axis; at: number };
  /** A single exact rectangular native trim on an unmerged axis plane. */
  nativeAlignFace?: { axis: Axis; sign: 1 | -1 };
  /** One native straight outer loop without holes, on one original planar face of a solid. */
  nativeInsetOutline?: true;
  /** A non-linear B-rep boundary of this planar face, including hidden tangent joints. */
  curvedBoundary?: true;
  /** The face's exact surface where the kernel knows it (A6.3: datums and measures to rounding, not to the Float32 mesh): a plane (a point, the normal out of the face) or a cylinder (a point on the axis, its direction, the radius). */
  exact?: { kind: 'plane'; o: Vec3; n: Vec3 } | { kind: 'cylinder'; c: Vec3; a: Vec3; r: number; out?: 1 | -1 };
  /** Exact axis of a conical/revolved ruled face (a point on the axis and its unit direction). */
  revolutionAxis?: { c: Vec3; a: Vec3 };
  /** Exact ruling unit direction of a straight-prismatic curved/NURBS wall face. */
  rulingAxis?: Vec3;
  /** Diameter in millimetres, verified on the current group of native B-rep faces. */
  nativeBoreDiameter?: number;
  /** Area in square millimetres of the full native source face, verified for one cylindrical member. */
  nativeArea?: number;
  /** A curved face of constant curvature along its circles — a cylinder, sphere, cone or torus (A6.3: the edge-sag bound holds, O55). */
  analytic?: true;
  /** A freeform curved face (a NURBS or SubD patch, its curvature varying inside a triangle; O59): its B-rep faces, measured on request. */
  freeform?: string[];
  /** A freeform face's chord depth (mm), measured against its exact surface at sampled points by measureChords (O59). */
  chordDepth?: number;
  /** 0-based indices into `brep.faces` backing this display face (#6448 Phase 1). */
  brepFaceIndices?: readonly number[];
  /** Exact unmerged native `brep.faces[i].name` entries backing this display face (#6448 Phase 1). */
  brepFaceNames?: readonly string[];
  /** True when this display face merges B-rep faces with distinct base names (`a+b+c`) (#6448 Phase 1). */
  isMergedDisplayFace?: boolean;
  /** Feature node ID that created this display face when unambiguous (e.g. `n2`) (#6448 Phase 2). */
  originFeatureId?: string;
  /** Structured semantic role classifying this display face without regex parsing (#6448 Phase 2). */
  semanticRole?: FaceSemanticRole;
  /** True when this display face is a synthetic merge or formed sub-feature surface (#6448 Phase 2). */
  isSynthetic?: boolean }
/** Native member coordinates belong only to the original unplaced body. */
export function withoutNativeFaces(face: DisplayFace): DisplayFace {
  const { nativeFaces, nativePlaneName, nativeAxisPlane, nativeAlignFace, nativeInsetOutline, ...display } = face;
  return nativeFaces || nativePlaneName !== undefined || nativeAxisPlane || nativeAlignFace || nativeInsetOutline ? display : face;
}
export interface DisplayEdge { index: number; faces: [number, number]; a: Vec3; b: Vec3; straight: boolean; axis: 'x' | 'y' | 'z' | null; names: string[];
  /** One ungrouped edge of the unplaced native body, with its two native face uses. */
  nativeJoint?: { edgeId: string; faces: readonly [string, string] };
  /** B-rep vertex IDs in display endpoint order, for one ungrouped native prism edge. */
  nativeVertices?: readonly [string, string];
  /** Accepted mesh-family B-rep welded vertex IDs, never raw file indices or native Sketch authority. */
  meshVertices?: readonly [string, string];
  /** Both display endpoints are exact native line poles and vertices on one unmerged prism edge. */
  nativeLine?: true;
  /** Exact native line between two unmerged planes of a single non-prismatic solid supported by Fillet. */
  nativeFinishLine?: true;
  /** Circular support shared by every native curve in this display edge. */
  nativeCircle?: NativeCircle;
  /** Exact native arc/curve length in millimetres from the source B-rep edge curve(s). */
  nativeLength?: number;
  /** Radius handle frame for one original convex circular prism rim. */
  nativeFilletRim?: { midpoint: Vec3; direction: Vec3; quarter?: true };
  /** True when this display edge is an open boundary edge incident to a single face (open sheet / surface). */
  boundary?: true;
}
export interface DisplayMesh {
  /** World XYZ millimetres: native bodyMesh retains doubles; legacy display generators can retain floats. */
  positions: Float32Array | Float64Array; normals: Float32Array; faceOfVertex: Float32Array; indices: Uint32Array;
  faces: DisplayFace[]; edgeLines: Float32Array | Float64Array; edgeOfSegment: Float32Array; edges: DisplayEdge[];
  bounds: { min: Vec3; max: Vec3 };
  /** The tessellation's segments per quarter turn (bodyMesh's quality): measureChords re-tessellates at it. */
  quality?: number;
  /** Optional display-only packets with the same face and edge owners as this mesh. */
  cylinderDetail?: { baseChordErrorMM: number; tiers: readonly CylinderDisplayTier[]; sweep?: { centres: readonly [Vec3, Vec3]; radius: number } };
  /** Viewport rails belong to one native face and stay outside the canonical two-face edge table. */
  bandDetail?: { rails: readonly { name: string; face: number }[]; tiers: readonly CylinderDisplayTier[] };
  /** A refined native Loft's viewport geometry with the canonical face and edge indices. */
  loftDetail?: LoftDisplayMesh;
  /** A refined native circular Sweep's viewport geometry in the accepted part frame. */
  arcSweepDetail?: BoundedDisplayMesh;
  /** Exact (u,v) boundary midpoints and outward tangents for open sheet B-reps (used by Extend surface 3D handles). */
  sheetBoundaries?: Readonly<Record<'u-min' | 'u-max' | 'v-min' | 'v-max', { point: Vec3; outDir: Vec3 }>>;
  /** Replacement exterior of the supported fillet on an exact arc Sweep bore. Owners index this mesh's tables. */
  arcSweepExteriorDetail?: BoundedDisplayMesh;
  /** General smoothed viewport buffers for curved/circular bodies with identical canonical face and edge owners. */
  smoothDetail?: DisplayBuffers;
}
export type DisplayBuffers = Pick<DisplayMesh, 'positions' | 'normals' | 'faceOfVertex' | 'indices' | 'edgeLines' | 'edgeOfSegment'>;
export type CylinderDisplayTier = DisplayBuffers & { chordErrorMM: number };
export type BoundedDisplayMesh = DisplayBuffers & { error: number; bounds: DisplayMesh['bounds'] };
export type SmoothTurnDisplayMesh = DisplayBuffers & { bounds: DisplayMesh['bounds']; kind: 'smooth-turn'; screwGrid?: true };
export type LoftDisplayMesh = BoundedDisplayMesh | SmoothTurnDisplayMesh;

const sweepCapSamples = new WeakMap<Brep, ReadonlyMap<string, BrepMeshEdge['points']>>();
/** Exact XYZ edge samples from the same full quality-8 tessellation used by bodyMesh. */
export const canonicalSweepCapSamples = (brep: Brep) => sweepCapSamples.get(brep);

interface Builder { p: number[]; n: number[]; f: number[]; i: number[]; faces: DisplayFace[] }

const newBuilder = (): Builder => ({ p: [], n: [], f: [], i: [], faces: [] });

function addFace(b: Builder, id: string, name: string, kind: DisplayFace['kind'], positions: ArrayLike<number>, normals: ArrayLike<number> | null, indices: ArrayLike<number>) {
  const faceIndex = b.faces.length, base = b.p.length / 3, count = positions.length / 3;
  for (let v = 0; v < count; v++) { b.p.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]); b.f.push(faceIndex); }
  let area = 0; const centroid: Vec3 = [0, 0, 0]; const normal: Vec3 = [0, 0, 0];
  const faceNormals = new Array(count * 3).fill(0);
  for (let t = 0; t < indices.length; t += 3) {
    const [ia, ib, ic] = [indices[t], indices[t + 1], indices[t + 2]];
    const a = vec(positions, ia), bb = vec(positions, ib), c = vec(positions, ic);
    const cr = cross(sub(bb, a), sub(c, a)); const ar = len(cr) / 2;
    area += ar; for (let k = 0; k < 3; k++) { centroid[k] += (a[k] + bb[k] + c[k]) / 3 * ar; normal[k] += cr[k]; }
    for (const ix of [ia, ib, ic]) for (let k = 0; k < 3; k++) faceNormals[ix * 3 + k] += cr[k];
    b.i.push(base + ia, base + ib, base + ic);
  }
  for (let v = 0; v < count; v++) {
    const src = normals ?? faceNormals; const nv = norm([src[v * 3], src[v * 3 + 1], src[v * 3 + 2]]);
    b.n.push(nv[0], nv[1], nv[2]);
  }
  b.faces.push({ index: faceIndex, id, name, kind, normal: norm(normal), centroid: area > 0 ? centroid.map(x => x / area) as Vec3 : vec(positions, 0), area: area });
}

const baseName = (name: string | undefined) => (name ?? '').replace(/#\d+$/, '');

function classifySemanticRole(name: string, kind?: 'plane' | 'curved'): FaceSemanticRole {
  const lower = baseName(name).toLowerCase();
  if (/\.(?:out|in)\.crest(?:\.|$)/.test(lower) || /\.crest(?:\.|$)/.test(lower)) return 'bead-crest';
  if (/\.dimple(?:\.|$)/.test(lower)) return 'dimple';
  if (/\.(?:fillet|blend|round)(?:\.|$)/.test(lower) || (kind === 'curved' && /\.face$/.test(lower))) return 'fillet-blend';
  if (/\.bend(?:\.|$)/.test(lower)) return 'bend';
  if (/\.(?:flange|leg)(?:\.|$)/.test(lower)) return 'flange';
  if (/\.(?:top|bottom|front|back|left|right|cap)(?:\.|$)/.test(lower)) return 'cap';
  if (/\.side\d*(?:\.|$)/.test(lower)) return 'side';
  if (/\.(?:edge|wall)(?:\.|$)/.test(lower)) return 'edge-wall';
  return 'unknown';
}

function extractOriginFeatureId(brepFaceNames: readonly string[]): string | undefined {
  let shared: string | undefined;
  for (const raw of brepFaceNames) {
    const m = /^([a-zA-Z]+\d+(?:_p\d+)?)\./.exec(raw);
    if (!m) continue;
    if (shared === undefined) shared = m[1];
    else if (shared !== m[1]) return undefined;
  }
  return shared;
}
/** Whether two edge ends are one point (to 1e-6 of the size). */
const near = (p: Vec3, q: Vec3) => len(sub(p, q)) < 1e-6 * Math.max(1, len(p));
const pushSegment = (lines: number[], p: Vec3, q: Vec3) => { lines.push(p[0], p[1], p[2], q[0], q[1], q[2]); };
/** Default dihedral crease threshold for facet/decimated display meshes (35°): hides smooth curved/decimated seams while preserving sharp creases (≥45° chamfers, 90° corners, rims). */
const FACET_CREASE_COS = Math.cos(35 * Math.PI / 180);

interface FacetCreaseFilter {
  /** Indices `k` of segments `(pts[k], pts[k + 1])` meeting the crease threshold, or null when all segments are kept. */
  keptSegments(faceA: string, faceB: string, points: Float64Array): number[] | null;
  /** Blends split vertex normals across hidden smooth facet seams while leaving sharp crease vertices untouched. */
  smoothSeamNormals(positions: readonly number[], normals: number[], faceOfVertex: readonly number[], faces: readonly DisplayFace[]): void;
}

/**
 * Per-segment dihedral-angle crease filter for facet-patch edges (e.g. halved smooth spheres or decimated regions).
 * Returns null immediately when the B-rep has no facet-to-facet boundaries so analytic/NURBS solids take zero overhead.
 */
function createFacetCreaseFilter(
  mesh: BrepMesh,
  meshFace: ReadonlyMap<string, BrepMesh['faces'][number]>,
  facesOfEdge: ReadonlyMap<string, readonly string[]>,
  find: (faceId: string) => string,
): FacetCreaseFilter | null {
  let hasFacet = false;
  for (const f of mesh.faces) if (f.kind === 'facet') { hasFacet = true; break; }
  if (!hasFacet) return null;

  const pointId = new Map<string, number>();
  let hasFacetEdge = false;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const intern = (x: number, y: number, z: number): number => {
    const k = `${x},${y},${z}`;
    let id = pointId.get(k);
    if (id === undefined) {
      id = pointId.size;
      pointId.set(k, id);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    return id;
  };
  for (const e of mesh.edges) {
    const fs = facesOfEdge.get(e.edgeId);
    if (!fs || fs.length !== 2 || find(fs[0]) === find(fs[1])) continue;
    if (meshFace.get(fs[0])?.kind !== 'facet' || meshFace.get(fs[1])?.kind !== 'facet') continue;
    hasFacetEdge = true;
    const ep = e.points;
    for (let k = 0; k + 2 < ep.length; k += 3) intern(ep[k], ep[k + 1], ep[k + 2]);
  }
  if (!hasFacetEdge) return null;

  const B = pointId.size, P = mesh.positions, I = mesh.indices;
  const normalsByFace = new Map<string, Map<number, Vec3>>();
  const faceNormals = (faceId: string): Map<number, Vec3> => {
    let map = normalsByFace.get(faceId);
    if (map) return map;
    map = new Map<number, Vec3>();
    normalsByFace.set(faceId, map);
    const f = meshFace.get(faceId);
    if (!f || f.kind !== 'facet') return map;
    const vId = new Int32Array(f.vertexCount).fill(-1);
    const vOff = f.vertexOffset;
    for (let i = 0; i < f.vertexCount; i++) {
      const o = (vOff + i) * 3;
      const x = P[o], y = P[o + 1], z = P[o + 2];
      if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
      const id = pointId.get(`${x},${y},${z}`);
      if (id !== undefined) vId[i] = id;
    }
    const put = (u: number, v: number, n: Vec3) => {
      if (u < 0 || v < 0 || u === v) return;
      const lo = u < v ? u : v, hi = u < v ? v : u;
      map!.set(lo * B + hi, n);
    };
    for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) {
      const i0 = I[t], i1 = I[t + 1], i2 = I[t + 2];
      const b0 = vId[i0 - vOff], b1 = vId[i1 - vOff], b2 = vId[i2 - vOff];
      if ((b0 < 0 ? 1 : 0) + (b1 < 0 ? 1 : 0) + (b2 < 0 ? 1 : 0) >= 2) continue;
      const o0 = i0 * 3, o1 = i1 * 3, o2 = i2 * 3;
      const ux = P[o1] - P[o0], uy = P[o1 + 1] - P[o0 + 1], uz = P[o1 + 2] - P[o0 + 2];
      const vx = P[o2] - P[o0], vy = P[o2 + 1] - P[o0 + 1], vz = P[o2 + 2] - P[o0 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (!(l > 0)) continue;
      const n: Vec3 = [nx / l, ny / l, nz / l];
      put(b0, b1, n);
      put(b1, b2, n);
      put(b2, b0, n);
    }
    return map;
  };

  const smoothPoints = new Set<number>(), sharpPoints = new Set<number>();

  return {
    keptSegments(faceA: string, faceB: string, points: Float64Array): number[] | null {
      const segCount = Math.floor(points.length / 3) - 1;
      if (segCount <= 0) return [];
      const ma = faceNormals(faceA), mb = faceNormals(faceB);
      const kept: number[] = [];
      for (let k = 0; k < segCount; k++) {
        const o0 = k * 3, o1 = o0 + 3;
        const ua = pointId.get(`${points[o0]},${points[o0 + 1]},${points[o0 + 2]}`);
        const ub = pointId.get(`${points[o1]},${points[o1 + 1]},${points[o1 + 2]}`);
        if (ua === undefined || ub === undefined || ua === ub) { kept.push(k); continue; }
        const sk = ua < ub ? ua * B + ub : ub * B + ua;
        const na = ma.get(sk), nb = mb.get(sk);
        if (na && nb && na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2] > FACET_CREASE_COS) {
          smoothPoints.add(ua);
          smoothPoints.add(ub);
          continue;
        }
        sharpPoints.add(ua);
        sharpPoints.add(ub);
        kept.push(k);
      }
      return kept.length === segCount ? null : kept;
    },
    smoothSeamNormals(positions: readonly number[], normals: number[], faceOfVertex: readonly number[], faces: readonly DisplayFace[]): void {
      if (!smoothPoints.size) return;
      const sumX = new Float64Array(B), sumY = new Float64Array(B), sumZ = new Float64Array(B);
      const count = new Uint32Array(B);
      const matched: number[] = [];
      const nv = Math.floor(positions.length / 3);
      for (let v = 0; v < nv; v++) {
        if (!faces[faceOfVertex[v]]?.facet) continue;
        const o = v * 3, x = positions[o], y = positions[o + 1], z = positions[o + 2];
        if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
        const id = pointId.get(`${x},${y},${z}`);
        if (id === undefined || !smoothPoints.has(id) || sharpPoints.has(id)) continue;
        sumX[id] += normals[o]; sumY[id] += normals[o + 1]; sumZ[id] += normals[o + 2];
        count[id]++;
        matched.push(v, id);
      }
      for (let i = 0; i < matched.length; i += 2) {
        const v = matched[i], id = matched[i + 1];
        if (count[id] < 2) continue;
        const l = Math.hypot(sumX[id], sumY[id], sumZ[id]);
        if (!(l > 0)) continue;
        const o = v * 3;
        normals[o] = sumX[id] / l; normals[o + 1] = sumY[id] / l; normals[o + 2] = sumZ[id] / l;
      }
    },
  };
}

function nativeFaceMetrics(brep: Brep, mesh: BrepMesh): Map<string, NativeDisplayFace> {
  const source = new Map<string, BrepFace>(), out = new Map<string, NativeDisplayFace>(), p = mesh.positions;
  for (const face of brep.faces) source.set(face.id, face);
  for (const mf of mesh.faces) {
    const face = source.get(mf.faceId)!;
    let area = 0; const centroid: Vec3 = [0, 0, 0], normal: Vec3 = [0, 0, 0];
    for (let t = mf.indexOffset; t < mf.indexOffset + mf.indexCount; t += 3) {
      const a = mesh.indices[t] * 3, b = mesh.indices[t + 1] * 3, c = mesh.indices[t + 2] * 3;
      const ab: Vec3 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], ac: Vec3 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const cr = cross(ab, ac), ar = len(cr) / 2; area += ar;
      for (let k = 0; k < 3; k++) { centroid[k] += (p[a + k] + p[b + k] + p[c + k]) / 3 * ar; normal[k] += cr[k]; }
    }
    let radius: number | undefined;
    if (mf.kind !== 'planar' && mf.kind !== 'facet') {
      try { const g = faceGeometry(face); if (g.kind === 'cylinder') radius = g.r; } catch { /* General surfaces have no radius. */ }
      if (radius === undefined && face.surface.kind === 'surface') { const r = revolutionOf(face.surface, 100); if (r?.profile.kind === 'arc' && Math.abs(r.profile.c[0]) < 1e-9 * (1 + r.profile.r)) radius = r.profile.r; }
    }
    out.set(face.id, { name: face.name ?? face.id, kind: mf.kind === 'planar' ? 'plane' : 'curved', normal: norm(normal), centroid: area > 0 ? [centroid[0] / area, centroid[1] / area, centroid[2] / area] : [p[mf.vertexOffset * 3], p[mf.vertexOffset * 3 + 1], p[mf.vertexOffset * 3 + 2]], area, ...(radius === undefined ? {} : { radius }) });
  }
  return out;
}

export function bodyMesh(brep: Brep, _revision: number, quality = 8, readBoundary?: (edge: string, face: number, points: readonly Vec3[]) => void): DisplayMesh {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: quality });
  if (quality === 8 && brep.source.family === 'analytic-boolean' && brep.bodies.length === 1) {
    const caps = new Set(brep.faces.filter(face => face.loops.length === 2 && /\.(start|end)$/.test(face.name ?? '')).map(face => face.id));
    const inner = new Set(brep.loops.filter(loop => loop.kind === 'inner' && caps.has(loop.face)).map(loop => loop.id));
    if (inner.size === 2) {
      const edges = new Set(brep.coedges.filter(use => inner.has(use.loop)).map(use => use.edge));
      sweepCapSamples.set(brep, new Map(mesh.edges.filter(edge => edges.has(edge.edgeId)).map(edge => [edge.edgeId, edge.points])));
    }
  }
  // Native member signatures must not depend on viewport quality.
  let native: Map<string, NativeDisplayFace> | undefined;
  let checkBore: ReturnType<typeof createCylindricalBoreCheck> | undefined;
  let readCylinderArea: ReturnType<typeof nativeCylinderAreaReader> | undefined;
  const nameOf = new Map(brep.faces.map(f => [f.id, f.name ?? f.id]));
  // Preserve individual signatures on a numbered bore group between the two trimmed Thicken skins.
  const radialBoreMembers = brep.source.family === 'analytic-boolean' && brep.faces.length === 8 &&
    brep.faces.some(({ name, loops }) => name?.endsWith('.normal') && loops.length === 2 &&
      brep.faces.some(peer => peer.name === name.replace(/\.normal$/, '.reverse') && peer.loops.length === 2));
  const P = mesh.positions, N = mesh.normals;
  const meshFace = new Map(mesh.faces.map(f => [f.faceId, f]));
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const facesOfEdge = new Map<string, string[]>();
  for (const c of brep.coedges) { const l = facesOfEdge.get(c.edge), f = loopFace.get(c.loop)!; if (l) l.push(f); else facesOfEdge.set(c.edge, [f]); }
  // Plane of a planar face (unit normal, offset) for merging coplanar neighbours.
  const planeOf = (id: string): [Vec3, number] | null => {
    const f = meshFace.get(id)!; if (f.kind !== 'planar') return null;
    const v = f.vertexOffset * 3, n: Vec3 = [N[v], N[v + 1], N[v + 2]]; return [n, n[0] * P[v] + n[1] * P[v + 1] + n[2] * P[v + 2]];
  };
  const coplanar = (a: string, b: string) => {
    const pa = planeOf(a), pb = planeOf(b); if (!pa || !pb) return false;
    return dot(pa[0], pb[0]) > 1 - 1e-9 && Math.abs(pa[1] - pb[1]) < 1e-6 * Math.max(1, Math.abs(pa[1]));
  };
  const parent = new Map(brep.faces.map(f => [f.id, f.id])), find = (f: string): string => { while (parent.get(f) !== f) f = parent.get(f)!; return f; };
  // Vertex normal of a B-rep face at a position, to hide smooth (tangent) joints and avoid merging sharp creases.
  const normalAt = (faceId: string, p: Vec3): Vec3 | null => {
    const f = meshFace.get(faceId)!;
    // (A mesh region's edges are its creases, drawn: no search through its vertices.)
    if (f.kind === 'facet') return null;
    for (let v = f.vertexOffset; v < f.vertexOffset + f.vertexCount; v++) if (P[v * 3] === p[0] && P[v * 3 + 1] === p[1] && P[v * 3 + 2] === p[2]) return [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]];
    return null;
  };
  const CREASE_COS = Math.cos(Math.PI / 9);
  const meshEdgeById = new Map(mesh.edges.map(e => [e.edgeId, e.points]));
  const nativeEdges = new Map(brep.edges.map(e => [e.id, e]));
  const faceByIdEarly = new Map(brep.faces.map(f => [f.id, f]));
  const sameAnalyticCylinder = (a: string, b: string): boolean => {
    try {
      const ga = faceGeometry(faceByIdEarly.get(a)!), gb = faceGeometry(faceByIdEarly.get(b)!);
      if (ga.kind !== 'cylinder' || gb.kind !== 'cylinder') return false;
      const tol = 1e-5 * Math.max(1, ga.r);
      return Math.abs(ga.r - gb.r) <= tol && Math.abs(dot(ga.a, gb.a)) > 1 - 1e-6 && len(cross(sub(gb.c, ga.c), ga.a)) <= tol;
    } catch { return false; }
  };
  const sharpPairs = new Set<string>();
  const sharpCreaseEdges = new Set<string>();
  {
    interface PairEdge { id: string; v0: string; v1: string; sharp: boolean; nonFlat: boolean }
    const byPair = new Map<string, PairEdge[]>();
    for (const [edgeId, fs] of facesOfEdge) {
      if (fs.length !== 2 || fs[0] === fs[1]) continue;
      if (coplanar(fs[0], fs[1]) || sameAnalyticCylinder(fs[0], fs[1])) continue;
      const pts = meshEdgeById.get(edgeId);
      if (!pts || pts.length < 6) continue;
      const count = pts.length / 3;
      // Sample interior stations when available to avoid degenerate normals at cone/sphere poles;
      // for 2-vertex edges, require both endpoints to disagree before calling the edge sharp.
      let minCos = Infinity, maxCos = -Infinity, regular = 0;
      const probes = count >= 3
        ? [1, Math.floor(count / 2), count - 2]
        : [0, 1];
      for (const idx of probes) {
        const k = idx * 3;
        const pt: Vec3 = [pts[k], pts[k + 1], pts[k + 2]];
        const na = normalAt(fs[0], pt), nb = normalAt(fs[1], pt);
        if (!na || !nb) continue;
        const la = len(na), lb = len(nb);
        if (la < 0.5 || lb < 0.5) continue;
        regular++;
        const d = dot(na, nb) / (la * lb);
        if (d < minCos) minCos = d;
        if (d > maxCos) maxCos = d;
      }
      if (!regular) continue;
      const sharp = count >= 3 ? minCos <= CREASE_COS : (regular === 2 && maxCos <= CREASE_COS);
      const nonFlat = minCos <= 1 - 1e-8;
      const pairKey = fs[0] < fs[1] ? `${fs[0]}\0${fs[1]}` : `${fs[1]}\0${fs[0]}`;
      if (sharp) { sharpPairs.add(pairKey); sharpCreaseEdges.add(edgeId); }
      const src = nativeEdges.get(edgeId);
      if (src) {
        let list = byPair.get(pairKey);
        if (!list) { list = []; byPair.set(pairKey, list); }
        list.push({ id: edgeId, v0: src.vertices[0], v1: src.vertices[1], sharp, nonFlat });
      }
    }
    for (const list of byPair.values()) {
      if (list.length < 2 || !list.some(e => e.sharp)) continue;
      const byVertex = new Map<string, PairEdge[]>();
      const queue: PairEdge[] = [];
      for (const item of list) {
        for (const v of [item.v0, item.v1]) {
          let incident = byVertex.get(v);
          if (!incident) { incident = []; byVertex.set(v, incident); }
          incident.push(item);
        }
        if (item.sharp) queue.push(item);
      }
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi];
        for (const v of [cur.v0, cur.v1]) {
          for (const next of byVertex.get(v) ?? []) {
            if (!next.nonFlat || sharpCreaseEdges.has(next.id)) continue;
            sharpCreaseEdges.add(next.id);
            queue.push(next);
          }
        }
      }
    }
  }
  const splitFaceNames = new Set<string>();
  for (const entry of brep.lineage?.entries ?? []) {
    if ((entry.opKind === 'split-face' || entry.opKind === 'split-line') && entry.relation === 'split') {
      for (const tid of entry.targetEntityIds) splitFaceNames.add(tid);
    }
  }
  const isSplitPair = (a: string, b: string) => {
    if (!splitFaceNames.size) return false;
    const na = nameOf.get(a), nb = nameOf.get(b);
    return Boolean(na && nb && na !== nb && (splitFaceNames.has(na) || splitFaceNames.has(nb)));
  };
  const sameNamed = (a: string, b: string) => baseName(nameOf.get(a)) !== '' && baseName(nameOf.get(a)) === baseName(nameOf.get(b))
    && !sharpPairs.has(a < b ? `${a}\0${b}` : `${b}\0${a}`);
  for (const [, fs] of facesOfEdge) if (fs.length === 2 && fs[0] !== fs[1] && !isSplitPair(fs[0], fs[1]) && (coplanar(fs[0], fs[1]) || sameNamed(fs[0], fs[1]))) parent.set(find(fs[0]), find(fs[1]));
  const groups = new Map<string, string[]>();
  for (const f of brep.faces) { const r = find(f.id), l = groups.get(r); if (l) l.push(f.id); else groups.set(r, [f.id]); }
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const faceIndexById = new Map(brep.faces.map((f, i) => [f.id, i]));
  const loopsById = new Map(brep.loops.map(loop => [loop.id, loop]));
  const coedgesById = new Map(brep.coedges.map(use => [use.id, use]));
  const edgesById = new Map(brep.edges.map(edge => [edge.id, edge]));

  // (O8: a body of two or more lumps — the kernel's D204, lumps touching along a line or at a point as lumps apart — each
  // display face on its lump; a face group never spans two, their edges are their own.)
  const shellBody = new Map(brep.shells.map(sh => [sh.id, sh.body])), lumpOf = new Map(brep.bodies.map((bd, k) => [bd.id, k])), lumps = brep.bodies.length > 1;
  const b = newBuilder(), displayOf = new Map<string, number>();
  for (const [root, members] of groups) {
    const pos: number[] = [], nor: number[] = [], idx: number[] = [];
    for (const id of members) {
      const f = meshFace.get(id)!, base = pos.length / 3;
      for (let k = f.vertexOffset * 3; k < (f.vertexOffset + f.vertexCount) * 3; k++) { pos.push(P[k]); nor.push(N[k]); }
      for (let k = f.indexOffset; k < f.indexOffset + f.indexCount; k++) idx.push(mesh.indices[k] - f.vertexOffset + base);
      displayOf.set(id, b.faces.length);
    }
    const names = [...new Set(members.map(m => baseName(nameOf.get(m))))];
    // (A mesh region that is flat shows as a plane: sketches and mates take it; a curved one as curved, no radius.)
    const rootKind = meshFace.get(root)!.kind, nativeFace = faceById.get(root)!;
    const flatRegion = rootKind === 'facet' && faceGeometry(nativeFace).kind === 'plane';
    const flatNurbs = rootKind !== 'planar' && rootKind !== 'facet' && brep.source.family !== 'drafted-extrusion'
      && members.every(id => { const m = faceById.get(id)!; return m.surface.kind === 'surface' && faceGeometry(m).kind === 'plane'; });
    // Drafted extrusion walls may have a trapezoidal planar chart. The planar tessellator
    // accepts parallelograms only, so classify these unmerged faces from the native support.
    const drafted = rootKind !== 'planar' && rootKind !== 'facet' && members.length === 1 && brep.source.family === 'drafted-extrusion'
      ? faceGeometry(nativeFace) : undefined;
    const draftedPlane = drafted?.kind === 'plane' ? drafted : undefined;
    addFace(b, root, names.length === 1 ? names[0] : members.map(m => nameOf.get(m)!).join('+'), rootKind === 'planar' || flatRegion || flatNurbs ? 'plane' : 'curved', pos, nor, idx);
    const addedDisplayFace = b.faces[b.faces.length - 1];
    addedDisplayFace.brepFaceIndices = members.map(id => faceIndexById.get(id)!);
    addedDisplayFace.brepFaceNames = members.map(id => nameOf.get(id) ?? '');
    addedDisplayFace.isMergedDisplayFace = names.length > 1;
    const ownerFeatureId = /^([a-zA-Z]+\d+(?:_p\d+)?)[_/]/.exec(root)?.[1];
    const originFeatureId = extractOriginFeatureId(addedDisplayFace.brepFaceNames) ?? ownerFeatureId;
    if (originFeatureId) addedDisplayFace.originFeatureId = originFeatureId;
    const role = classifySemanticRole(addedDisplayFace.brepFaceNames[0] ?? addedDisplayFace.name, addedDisplayFace.kind);
    addedDisplayFace.semanticRole = role;
    addedDisplayFace.isSynthetic = addedDisplayFace.isMergedDisplayFace || role === 'bead-crest' || role === 'dimple' || role === 'fillet-blend';
    const radialBore = radialBoreMembers && members.length === 2 && names.length === 1 && names[0].endsWith('.side0') &&
      members.every(id => nameOf.get(id) === names[0] + '#1' || nameOf.get(id) === names[0] + '#2');
    if ((brep.source.family === 'prismatic-solid' || radialBore) && members.length > 1 && rootKind !== 'planar' && rootKind !== 'facet') {
      native ??= nativeFaceMetrics(brep, quality === 8 ? mesh : tessellateBrep(brep, { segmentsPerQuarter: 8 }));
      const memberFaces: NativeDisplayFace[] = [];
      for (const id of members) memberFaces.push(native.get(id)!);
      b.faces[b.faces.length - 1].nativeFaces = memberFaces;
    }
    if (lumps) b.faces[b.faces.length - 1].lump = lumpOf.get(shellBody.get(faceById.get(root)!.shell)!)!;
    if (rootKind === 'facet') b.faces[b.faces.length - 1].facet = true;
    else if (rootKind === 'planar' || draftedPlane) {
      // (The exact plane, A6.3, from the face's own control points — cheap, no surface recognition: a point, and the
      // normal of the widest triangle of them, turned out of the face as the display normal is.)
      const sf = nativeFace.surface, df = b.faces[b.faces.length - 1];
      if (members.length === 1 && nativeFace.name && !nativeFace.name.includes('+')) df.nativePlaneName = nativeFace.name;
      if (df.nativePlaneName && brep.bodies.length === 1 && brep.bodies[0].kind === 'solid'
        && !insetOutlineProblem(nativeFace, loopsById, coedgesById, edgesById)) df.nativeInsetOutline = true;
      if (sf.kind === 'surface') {
        const pl = draftedPlane ?? planeOfPoints(sf.controlPoints);
        if (pl) {
          const sign = dot(pl.n, df.normal) < 0 ? -1 : 1;
          df.exact = { kind: 'plane', o: pl.o, n: [pl.n[0] * sign, pl.n[1] * sign, pl.n[2] * sign] };
          if (df.nativePlaneName) {
            const axis = (['x', 'y', 'z'] as const).find((_, k) => Number.isFinite(pl.o[k])
              && sf.controlPoints.every(row => row.every(point => point[k] === pl.o[k])));
            if (axis) {
              const k = 'xyz'.indexOf(axis);
              df.nativeAxisPlane = { axis, at: pl.o[k] };
              const loop = nativeFace.loops.length === 1 ? loopsById.get(nativeFace.loops[0]) : undefined;
              if (brep.bodies.length === 1 && brep.bodies[0].kind === 'solid' && !nativeFace.name?.includes('#')
                && sf.degreeU === 1 && sf.degreeV === 1 && sf.controlPoints.length === 2 && sf.controlPoints.every(row => row.length === 2)
                && loop?.kind === 'outer' && loop.coedges.length === 4 && loop.coedges.every(id => {
                  const use = coedgesById.get(id), edge = use && edgesById.get(use.edge), curve = edge?.curve;
                  return curve?.degree === 1 && curve.controlPoints.length === 2 && curve.weights.length === 2
                    && curve.weights[0] > 0 && curve.weights[0] === curve.weights[1]
                    && curve.controlPoints[0].filter((value, i) => value !== curve.controlPoints[1][i]).length === 1;
                })) df.nativeAlignFace = { axis, sign: df.exact.n[k] < 0 ? -1 : 1 };
            }
          }
        }
      }
    }
    if (rootKind !== 'planar' && rootKind !== 'facet') {
      // A round face's radius: a cylinder's, or a sphere's (a profile arc centred on its axis).
      const face = faceById.get(root)!, df = b.faces[b.faces.length - 1];
      let radius: number | undefined;
      try {
        const g = faceGeometry(face);
        if (g.kind === 'cylinder') {
          radius = g.r;
          df.exact = { kind: 'cylinder', c: [...g.c], a: [...g.a], r: g.r, out: g.out };
          if (members.length === 1) {
            readCylinderArea ??= nativeCylinderAreaReader(brep);
            const area = readCylinderArea(face);
            if (area !== undefined) df.nativeArea = area;
          }
          if (g.out === -1) {
            checkBore ??= createCylindricalBoreCheck(brep);
            const diameter = checkBore(members.map(id => faceById.get(id)!));
            if (diameter !== undefined) df.nativeBoreDiameter = diameter;
          }
        } else if (g.kind === 'plane' && !df.exact) {
          const sign = dot(g.n, df.normal) < 0 ? -1 : 1;
          df.exact = { kind: 'plane', o: [...g.o], n: [g.n[0] * sign, g.n[1] * sign, g.n[2] * sign] };
        }
      } catch { /* A general or unresolved native surface has no verified bore. */ }
      if (radius === undefined && face.surface.kind === 'surface') {
        const r = revolutionOf(face.surface, 100);
        if (r?.profile.kind === 'arc' && Math.abs(r.profile.c[0]) < 1e-9 * (1 + r.profile.r)) radius = r.profile.r;
        else if (!df.exact && r?.profile.kind === 'line') df.revolutionAxis = { c: [...r.c], a: [...r.a] };
      }
      if (!df.exact && !df.revolutionAxis && face.surface.kind === 'surface' && face.surface.degreeV === 1) {
        const sf = face.surface, u0 = sf.knotsU[0], u1 = sf.knotsU[sf.knotsU.length - 1];
        const v0 = sf.knotsV[0], v1 = sf.knotsV[sf.knotsV.length - 1];
        const pA = evaluateSurface(sf, 0.5 * (u0 + u1), v0), pB = evaluateSurface(sf, 0.5 * (u0 + u1), v1);
        const dirRaw = sub(pB, pA), dirLen = len(dirRaw);
        if (dirLen > 1e-9) {
          const ax = norm(dirRaw);
          const uniqueU = [...new Set(sf.knotsU)].sort((a, b) => a - b);
          const uniqueV = [...new Set(sf.knotsV)].sort((a, b) => a - b);
          let ok = true;
          for (let si = 0; si + 1 < uniqueU.length && ok; si++) {
            const a = uniqueU[si], b = uniqueU[si + 1];
            if (b - a <= 1e-12) continue;
            for (const fU of [a + 0.2 * (b - a), a + 0.5 * (b - a), a + 0.8 * (b - a)]) {
              const rA = evaluateSurface(sf, fU, v0), rB = evaluateSurface(sf, fU, v1);
              if (len(cross(norm(sub(rB, rA)), ax)) > 1e-7) { ok = false; break; }
              for (let vi = 0; vi + 1 < uniqueV.length && ok; vi++) {
                const va = uniqueV[vi], vb = uniqueV[vi + 1];
                if (vb - va <= 1e-12) continue;
                const d1 = evaluateSurfaceD1(sf, fU, 0.5 * (va + vb));
                const cr = cross(d1.du, d1.dv), cl = len(cr);
                if (cl > 1e-12 && Math.abs(dot(cr, ax) / cl) > 1e-6) { ok = false; break; }
              }
            }
          }
          if (ok) df.rulingAxis = ax;
        }
      }
      if (radius !== undefined) df.radius = radius;
      // (O59: the edge-sag bound is exact only at constant curvature along circles; a freeform face is measured instead.)
      // (Measured only on request, measureChords: twenty times the tessellation's own time.)
      if (members.every(id => analyticFace(faceById.get(id)!))) df.analytic = true; else df.freeform = [...members];
    }
  }

  // Measure uses the sampled boundary even when the viewport hides a tangent edge.
  for (const edge of brep.edges) {
    if (edge.curve.degree <= 1) continue;
    const incident = facesOfEdge.get(edge.id) ?? [];
    if (incident.length === 2 && displayOf.get(incident[0]) === displayOf.get(incident[1])) continue;
    for (const id of incident) {
      const index = displayOf.get(id);
      const face = index === undefined ? undefined : b.faces[index];
      if (face?.kind === 'plane' && !face.facet) face.curvedBoundary = true;
    }
  }

  const facetCrease = createFacetCreaseFilter(mesh, meshFace, facesOfEdge, find);
  // (The display edges by the pair of faces they run between, in the order made: a piece's mate is looked for among its
  // pair's alone — the first that fits, as a walk over all of them finds it; PERF3 C17.)
  const edges: DisplayEdge[] = [], lines: number[] = [], segmentEdge: number[] = [], byPair = new Map<number, DisplayEdge[]>(), F = brep.faces.length + 1;
  const nativeFinishFamily = brep.source.family === 'polyhedral-boolean' || brep.source.family === 'drafted-extrusion';
  const nativeSolid = (brep.source.family === 'prismatic-solid' || nativeFinishFamily) &&
    brep.bodies.length === 1 && brep.bodies[0].kind === 'solid'
    && brep.shells.length === 1 && brep.shells[0].closed && brep.bodies[0].shells.length === 1
    && brep.bodies[0].shells[0] === brep.shells[0].id && brep.faces.every(face => face.surface.kind === 'surface');
  const nativePrism = nativeSolid && brep.source.family === 'prismatic-solid';
  const nativePoints = nativeSolid ? new Map(brep.vertices.map(vertex => [vertex.id, vertex.point])) : null;
  // Duplicate vertex IDs invalidate this authority rather than silently selecting a map entry.
  const meshPoints = brep.source.family === 'mesh' && new Set(brep.vertices.map(v => v.id)).size === brep.vertices.length
    ? new Map(brep.vertices.filter(v => v.id && v.point.length === 3 && v.point.every(Number.isFinite)).map(v => [v.id, v.point])) : null;
  const mergedInto = new Map<number, number>();
  for (const e of mesh.edges) {
    const fs = facesOfEdge.get(e.edgeId) ?? [], pts: Vec3[] = [];
    for (let k = 0; k < e.points.length; k += 3) pts.push([e.points[k], e.points[k + 1], e.points[k + 2]]);
    if (fs.length === 1) readBoundary?.(e.edgeId, displayOf.get(fs[0])!, pts);
    const openBoundary = fs.length === 1 && brep.source.family !== 'band-surface';
    if (!openBoundary && (fs.length !== 2 || find(fs[0]) === find(fs[1]))) continue; // a seam, or between merged coplanar faces
    let kept: number[] | null = null;
    if (!openBoundary) {
      const faMesh = meshFace.get(fs[0])!, fbMesh = meshFace.get(fs[1])!;
      if (facetCrease && faMesh.kind === 'facet' && fbMesh.kind === 'facet') {
        kept = facetCrease.keptSegments(fs[0], fs[1], e.points);
        if (kept && kept.length === 0) continue; // smooth interior facet seam
      } else {
        const mid = pts[Math.floor(pts.length / 2)], na = normalAt(fs[0], mid), nb = normalAt(fs[1], mid);
        if (!sharpCreaseEdges.has(e.edgeId) && !isSplitPair(fs[0], fs[1]) && na && nb && dot(na, nb) > CREASE_COS) continue; // tangent joint
      }
    }
    const emitSegments = (edgeIndex: number) => {
      if (kept) {
        for (const k of kept) { pushSegment(lines, pts[k], pts[k + 1]); segmentEdge.push(edgeIndex, edgeIndex); }
      } else {
        for (let k = 0; k + 1 < pts.length; k++) { pushSegment(lines, pts[k], pts[k + 1]); segmentEdge.push(edgeIndex, edgeIndex); }
      }
    };
    const source = nativeEdges.get(e.edgeId)!, name = source.name ?? source.id;
    const straight = !kept && source.curve.degree === 1 && source.curve.controlPoints.length === 2;
    const nativeCircle = straight ? undefined : nativeCircleOf(source.curve);
    const pieceLength = kept
      ? kept.reduce((sum, seg) => sum + len(sub(pts[seg + 1], pts[seg])), 0)
      : tryMeasureNativeCurveLength(source.curve, nativeCircle);
    const a = kept ? pts[kept[0]] : pts[0], z = kept ? pts[kept[kept.length - 1] + 1] : pts[pts.length - 1], dir = norm(sub(z, a));
    const fa = displayOf.get(fs[0])!, fb = openBoundary ? fa : displayOf.get(fs[1])!;
    // Pieces between the same two faces show as one edge: collinear straight pieces (grid vertices split
    // them), and curved pieces joined end to end (a circle in halves). Collect every matching chain so
    // a bridging piece arriving out of order fuses both existing chains cleanly (order-independent).
    const key = fa < fb ? fa * F + fb : fb * F + fa, same = byPair.get(key);
    const matches: DisplayEdge[] = [];
    if (same) for (const d of same) {
      if (Boolean(d.boundary) !== openBoundary) continue;
      if (straight) {
        if (!d.straight) continue;
        const d0 = norm(sub(d.b, d.a));
        if (len(cross(d0, dir)) >= 1e-9 || len(cross(sub(a, d.a), dir)) >= 1e-6) continue;
        // Require touching or overlapping 1D intervals so disjoint collinear edges split by a hole/cut
        // never fuse into a single phantom edge spanning the gap (#6297). Out-of-order bridging pieces
        // still fuse both existing chains via the multi-match loop below.
        const joinTol = 1e-6 * Math.max(1, len(d.a), len(d.b), len(a), len(z));
        const dLen = len(d0);
        if (dLen < 0.5) {
          if (!(near(d.a, a) || near(d.a, z))) continue;
        } else {
          const td0 = dot(sub(d.b, d.a), d0);
          const tA = dot(sub(a, d.a), d0);
          const tZ = dot(sub(z, d.a), d0);
          if (Math.max(tA, tZ) < -joinTol || Math.min(tA, tZ) > td0 + joinTol) continue;
        }
        matches.push(d);
      } else if (!d.straight && (near(d.a, a) || near(d.a, z) || near(d.b, a) || near(d.b, z))) {
        matches.push(d);
      }
    }
    if (matches.length > 0) {
      const mate = matches[0];
      if (straight) {
        const ext = [mate.a, mate.b, a, z], d0 = norm(sub(mate.b, mate.a)), t = ext.map(p => dot(sub(p, mate.a), d0));
        mate.a = ext[t.indexOf(Math.min(...t))]; mate.b = ext[t.indexOf(Math.max(...t))];
      } else if (!near(a, z)) {
        // Keep the chain's two free ends (a closed chain has none left; its ends then coincide). (A piece shorter than
        // `near` — a general fillet's end meeting a face tangentially, D90 — joins as a point: the ends stay.)
        const ends = [mate.a, mate.b, a, z].filter((p, k, all) => all.filter(q => near(p, q)).length === 1);
        if (ends.length === 2) [mate.a, mate.b] = ends; else mate.b = mate.a;
      }
      delete mate.nativeVertices;
      delete mate.meshVertices;
      delete mate.nativeLine;
      delete mate.nativeFinishLine;
      delete mate.nativeJoint;
      delete mate.nativeFilletRim;
      if (!nativeCircle || !mate.nativeCircle || !sameNativeCircle(mate.nativeCircle, nativeCircle)) delete mate.nativeCircle;
      if (mate.nativeLength !== undefined && pieceLength !== undefined) mate.nativeLength += pieceLength;
      else delete mate.nativeLength;
      mate.names.push(name);
      for (let mi = 1; mi < matches.length; mi++) {
        const other = matches[mi];
        if (straight) {
          const ext = [mate.a, mate.b, other.a, other.b], d0 = norm(sub(mate.b, mate.a)), t = ext.map(p => dot(sub(p, mate.a), d0));
          mate.a = ext[t.indexOf(Math.min(...t))]; mate.b = ext[t.indexOf(Math.max(...t))];
        } else if (!near(other.a, other.b)) {
          const ends = [mate.a, mate.b, other.a, other.b].filter((p, k, all) => all.filter(q => near(p, q)).length === 1);
          if (ends.length === 2) [mate.a, mate.b] = ends; else mate.b = mate.a;
        }
        if (!other.nativeCircle || !mate.nativeCircle || !sameNativeCircle(mate.nativeCircle, other.nativeCircle)) delete mate.nativeCircle;
        if (mate.nativeLength !== undefined && other.nativeLength !== undefined) mate.nativeLength += other.nativeLength;
        else delete mate.nativeLength;
        mate.names.push(...other.names);
        if (same) {
          const pos = same.indexOf(other);
          if (pos >= 0) same.splice(pos, 1);
        }
        mergedInto.set(other.index, mate.index);
      }
      emitSegments(mate.index);
      continue;
    }
    const axis = straight ? (['x', 'y', 'z'] as const).find((_, k) => Math.abs(Math.abs(dir[k]) - 1) < 1e-9) ?? null : null;
    const index = edges.length;
    const made: DisplayEdge = { index, faces: [fa, fb], a, b: z, straight, axis, names: [name], ...(openBoundary ? { boundary: true } : {}), ...(nativeCircle ? { nativeCircle } : {}), ...(pieceLength !== undefined ? { nativeLength: pieceLength } : {}) };
    if (!openBoundary && brep.source.family !== 'mesh' && fs.every(face => faceById.get(face)?.surface.kind === 'surface')) {
      made.nativeJoint = { edgeId: source.id, faces: [fs[0], fs[1]] };
    }
    if (nativePrism && nativeCircle && made.nativeJoint && fs.every(id => groups.get(find(id))?.length === 1)) {
      const capIndex = b.faces[fa].exact?.kind === 'plane' ? 0 : 1;
      const cap = b.faces[made.faces[capIndex]].exact;
      const wallIndex = 1 - capIndex;
      if (cap?.kind === 'plane' && b.faces[made.faces[wallIndex]].exact?.kind === 'cylinder') {
        const frame = nativeCircularFilletFrame(source.curve, nativeCircle, cap, faceById.get(fs[wallIndex])!);
        if (frame) {
          const weights = source.curve.weights;
          const quarter = Math.abs(weights[1] / weights[0] - Math.SQRT1_2) < 1e-12
            && queryEdgeFilletCapability(brep, name, a, z).supportsQuarterRimFillet;
          made.nativeFilletRim = quarter ? { ...frame, quarter: true } : frame;
        }
      }
    }
    if (meshPoints && straight && source.vertices[0] !== source.vertices[1]) {
      const p = meshPoints.get(source.vertices[0]), q = meshPoints.get(source.vertices[1]);
      if (p && q && p.some((value, axis) => value !== q[axis])
        && a.every((value, axis) => value === p[axis]) && z.every((value, axis) => value === q[axis])
        && nativeStraightEdgeMatches(source.curve, a, z)) made.meshVertices = [...source.vertices];
    }
    // The tessellator replaces its first and last samples with the two native vertices in this order.
    if (nativePoints && straight && source.vertices[0] !== source.vertices[1] && dir.some(Boolean)) {
      if (nativePrism) made.nativeVertices = [...source.vertices];
      const p = nativePoints.get(source.vertices[0]), q = nativePoints.get(source.vertices[1]);
      if (p && q && a.every((value, axis) => value === p[axis]) && z.every((value, axis) => value === q[axis])
        && nativeStraightEdgeMatches(source.curve, a, z)) {
        if (nativePrism) made.nativeLine = true;
        else if (fs.every(id => groups.get(find(id))?.length === 1 && faceGeometry(faceById.get(id)!).kind === 'plane'))
          made.nativeFinishLine = true;
      }
    }
    edges.push(made); if (same) same.push(made); else byPair.set(key, [made]);
    emitSegments(index);
  }
  if (mergedInto.size > 0) {
    const resolveEdge = (idx: number): number => {
      let cur = idx;
      while (mergedInto.has(cur)) cur = mergedInto.get(cur)!;
      return cur;
    };
    const remap = new Int32Array(edges.length);
    const compacted: DisplayEdge[] = [];
    for (const edge of edges) {
      if (mergedInto.has(edge.index)) continue;
      const nextIdx = compacted.length;
      remap[edge.index] = nextIdx;
      edge.index = nextIdx;
      compacted.push(edge);
    }
    edges.length = 0;
    edges.push(...compacted);
    for (let k = 0; k < segmentEdge.length; k++) {
      segmentEdge[k] = remap[resolveEdge(segmentEdge[k])];
    }
  }
  if (nativePrism && brep.faces.length === 4) for (const edge of edges) {
    const frame = nativeClosedCircularFilletRim(brep, edge, b.faces);
    if (frame) edge.nativeFilletRim = frame;
  }
  facetCrease?.smoothSeamNormals(b.p, b.n, b.f, b.faces);
  smoothFreeformCurvedSeams(b.p, b.n, b.f, b.faces);
  const positions = new Float64Array(b.p), normals = new Float32Array(b.n), faceOfVertex = new Float32Array(b.f), indices = new Uint32Array(b.i);
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < positions.length; v += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], positions[v + k]); max[k] = Math.max(max[k], positions[v + k]); }
  const sheetBoundaries = computeSheetBoundaries(brep);
  return {
    positions, normals, faceOfVertex, indices, faces: b.faces, edgeLines: new Float64Array(lines), edgeOfSegment: new Float32Array(segmentEdge), edges, bounds: { min, max }, quality,
    ...(sheetBoundaries ? { sheetBoundaries } : {}),
  };
}

function computeSheetBoundaries(brep: Brep): DisplayMesh['sheetBoundaries'] {
  if (!brep.bodies.some(body => body.kind === 'sheet')) return undefined;
  const face = brep.faces[0];
  const surf = face?.surface;
  if (!surf || !('degreeU' in surf)) return undefined;
  try {
    const dom = surfaceDomain(surf);
    let u0 = dom.u[0], u1 = dom.u[1], v0 = dom.v[0], v1 = dom.v[1];
    // For trimmed sheets, clamp boundary midpoints to active trimmed face vertices rather than untrimmed carrier domain (#5445).
    if (brep.source?.family === 'trim-surface' && brep.vertices.length >= 2) {
      let tU0 = Infinity, tU1 = -Infinity, tV0 = Infinity, tV1 = -Infinity;
      for (const v of brep.vertices) {
        const hit = closestPointOnSurface(surf, v.point);
        if (hit && Number.isFinite(hit.u) && Number.isFinite(hit.v)) {
          if (hit.u < tU0) tU0 = hit.u; if (hit.u > tU1) tU1 = hit.u;
          if (hit.v < tV0) tV0 = hit.v; if (hit.v > tV1) tV1 = hit.v;
        }
      }
      if (tU1 > tU0 + 1e-6 && tV1 > tV0 + 1e-6) {
        u0 = Math.max(u0, tU0); u1 = Math.min(u1, tU1);
        v0 = Math.max(v0, tV0); v1 = Math.min(v1, tV1);
      }
    }
    const uMid = (u0 + u1) * 0.5, vMid = (v0 + v1) * 0.5;
    const sample = (u: number, v: number, axis: 'u' | 'v', sign: 1 | -1): { point: Vec3; outDir: Vec3 } | null => {
      const d1 = evaluateSurfaceD1(surf, u, v);
      const raw = axis === 'u' ? d1.du : d1.dv;
      const l = Math.hypot(raw[0], raw[1], raw[2]);
      if (!(l > 1e-9) || !d1.point.every(Number.isFinite)) return null;
      return {
        point: [d1.point[0], d1.point[1], d1.point[2]],
        outDir: [(raw[0] / l) * sign, (raw[1] / l) * sign, (raw[2] / l) * sign],
      };
    };
    const uMin = sample(u0, vMid, 'u', -1);
    const uMax = sample(u1, vMid, 'u', 1);
    const vMin = sample(uMid, v0, 'v', -1);
    const vMax = sample(uMid, v1, 'v', 1);
    if (!uMin || !uMax || !vMin || !vMax) return undefined;
    return { 'u-min': uMin, 'u-max': uMax, 'v-min': vMin, 'v-max': vMax };
  } catch {
    return undefined;
  }
}

/**
 * Blends split vertex normals across gentle (< 32°) seams between adjacent freeform curved
 * B-rep faces (such as polygonal-section `Loft · smooth` longitudinal strips, including after
 * Boolean Subtract/Intersect) while leaving planar faces, sharp creases (≥ 32°), chamfers,
 * and exact analytic cylinders/planes untouched.
 */
const FREEFORM_SMOOTH_SEAM_COS = Math.cos(32 * Math.PI / 180);

function smoothFreeformCurvedSeams(
  positions: readonly number[],
  normals: number[],
  faceOfVertex: readonly number[],
  faces: readonly DisplayFace[],
): void {
  const vertexCount = positions.length / 3;
  if (vertexCount < 6 || faces.length < 2) return;
  let hasFreeform = false;
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    if (f.kind === 'curved' && !f.facet && !f.exact) { hasFreeform = true; break; }
  }
  if (!hasFreeform) return;

  // Group vertices at identical spatial coordinates (quantized to 1e-4 mm)
  const buckets = new Map<string, number[]>();
  const q = (v: number) => Math.round(v * 1e4);
  for (let i = 0; i < vertexCount; i++) {
    const o = i * 3;
    const key = `${q(positions[o])},${q(positions[o + 1])},${q(positions[o + 2])}`;
    let list = buckets.get(key);
    if (!list) { list = []; buckets.set(key, list); }
    list.push(i);
  }

  for (const verts of buckets.values()) {
    if (verts.length < 2) continue;
    // Skip any vertex touching a planar, facet, or exact-analytic face so caps/rims stay crisp.
    let eligible = true;
    let firstFace = -1;
    let multiFace = false;
    for (let k = 0; k < verts.length; k++) {
      const fi = faceOfVertex[verts[k]];
      const f = faces[fi];
      if (!f || f.kind !== 'curved' || f.facet || f.exact) { eligible = false; break; }
      if (firstFace === -1) firstFace = fi;
      else if (fi !== firstFace) multiFace = true;
    }
    if (!eligible || !multiFace) continue;

    // Require every pair of normals at this seam vertex to be within the smooth dihedral threshold (< 32°).
    let smooth = true;
    for (let a = 0; a < verts.length && smooth; a++) {
      const oa = verts[a] * 3;
      const nax = normals[oa], nay = normals[oa + 1], naz = normals[oa + 2];
      for (let b = a + 1; b < verts.length; b++) {
        const ob = verts[b] * 3;
        const d = nax * normals[ob] + nay * normals[ob + 1] + naz * normals[ob + 2];
        if (d < FREEFORM_SMOOTH_SEAM_COS) { smooth = false; break; }
      }
    }
    if (!smooth) continue;

    // Deduplicate by face index so faces with multiple shared vertices don't bias the average.
    const seenFaces = new Set<number>();
    let sx = 0, sy = 0, sz = 0;
    for (let k = 0; k < verts.length; k++) {
      const fi = faceOfVertex[verts[k]];
      if (seenFaces.has(fi)) continue;
      seenFaces.add(fi);
      const o = verts[k] * 3;
      sx += normals[o]; sy += normals[o + 1]; sz += normals[o + 2];
    }
    const mag = Math.hypot(sx, sy, sz);
    if (!(mag > 1e-8)) continue;
    const nx = sx / mag, ny = sy / mag, nz = sz / mag;
    for (let k = 0; k < verts.length; k++) {
      const o = verts[k] * 3;
      normals[o] = nx; normals[o + 1] = ny; normals[o + 2] = nz;
    }
  }
}

/** Whether a mesh has a freeform face not yet measured (chordOf takes it as unbounded until measureChords runs). */
export const unmeasured = (m: DisplayMesh): boolean => m.faces.some(f => f.freeform !== undefined && f.chordDepth === undefined);
/**
 * Each freeform face's chord depth measured against its exact surface (O59), from the B-rep the mesh was made of: the
 * B-rep tessellated again at the mesh's quality (the same triangles), then sampledChord on each of its faces. The mesh's
 * faces get `chordDepth`; a rigid placement of the mesh keeps it (depth is invariant).
 */
export function measureChords(m: DisplayMesh, brep: Brep): void {
  if (!unmeasured(m)) return;
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: m.quality ?? 8 }), meshFace = new Map(mesh.faces.map(f => [f.faceId, f])), faceById = new Map(brep.faces.map(f => [f.id, f]));
  for (const f of m.faces) {
    if (!f.freeform || f.chordDepth !== undefined) continue;
    let c = 0;
    for (const id of f.freeform) { const bf = faceById.get(id), mf = meshFace.get(id); c = bf && mf ? Math.max(c, sampledChord(bf, mf, mesh)) : Infinity; if (c === Infinity) break; }
    f.chordDepth = c;
  }
}

/** A face of constant curvature along its circles: a cylinder, or a surface of revolution of a line or an arc (cone, sphere, torus). */
function analyticFace(face: BrepFace): boolean {
  try { const g = faceGeometry(face); if (g.kind === 'cylinder' || g.kind === 'plane') return true; } catch { /* a general surface */ }
  if (face.surface.kind !== 'surface') return false;
  const r = revolutionOf(face.surface, 100); return r !== null && (r.profile.kind === 'arc' || r.profile.kind === 'line');
}
/** The barycentric sample points of a triangle on an order-8 grid, its corners left out (42 points: λ₁, λ₂, λ₃, and 1 for
 * those on the order-4 grid — the 12 where the nearest point is also found by Gauss–Newton). */
const SAMPLES: readonly (readonly [number, number, number, number])[] = (() => { const o: [number, number, number, number][] = []; for (let i = 0; i <= 8; i++) for (let j = 0; i + j <= 8; j++) { const k = 8 - i - j; if (i === 8 || j === 8 || k === 8) continue; o.push([i / 8, j / 8, k / 8, i % 2 === 0 && j % 2 === 0 ? 1 : 0]); } return o; })();
/** The sampled depth's safety factor (O59): sampling may miss a peak between points; the worst shortfall measured was 2 %. */
export const CHORD_SAFETY = 1.25;
const Q = new Float64Array(3);
/**
 * A freeform face's chord depth (O59): its vertices' (u, v) on the exact surface by Gauss–Newton, then at 42 points of each
 * triangle the distance both ways — the triangle's point to the surface (its nearest, by Gauss–Newton from the
 * interpolated (u, v), at the 12 of them on the order-4 grid), and the surface's point there to the triangle's one-ring.
 * The max over them, times CHORD_SAFETY: sampled, not a bound, so chordOf takes it with the quadratic model's. Infinity
 * when a vertex cannot be put on the surface (to 10⁻⁷ of its size), or the face is not a parametric one.
 */
function sampledChord(face: BrepFace, mf: { vertexOffset: number; vertexCount: number; indexOffset: number; indexCount: number; kind: string }, mesh: BrepMesh): number {
  if (face.surface.kind !== 'surface' || mf.kind === 'facet') return Infinity;
  const surface = face.surface, S = surfaceEvaluator(surface), dom = surfaceDomain(surface), P = mesh.positions, n = mf.vertexCount, uv = new Float64Array(n * 2);
  let grid: SurfaceSeedGrid | undefined;
  let size = 0; for (let v = mf.vertexOffset; v < mf.vertexOffset + n; v++) size = Math.max(size, Math.abs(P[v * 3]), Math.abs(P[v * 3 + 1]), Math.abs(P[v * 3 + 2]));
  const tol = 1e-7 * (1 + size);
  let su = (dom.u[0] + dom.u[1]) / 2, sv = (dom.v[0] + dom.v[1]) / 2;
  for (let i = 0; i < n; i++) {
    const at = (mf.vertexOffset + i) * 3;
    // (From the last vertex's (u, v); failing that, from the face's seed grid — the kernel's closestPointOnSurface, K4.)
    Q[0] = P[at]; Q[1] = P[at + 1]; Q[2] = P[at + 2];
    let f = closestPointOnSurface(surface, Q, { seed: [su, sv], iterations: 40 });
    if (f.distance > tol) f = closestPointOnSurface(surface, Q, { grid: grid ??= surfaceSeedGrid(surface, 24), iterations: 40 });
    if (f.distance > tol) return Infinity;
    uv[i * 2] = f.u; uv[i * 2 + 1] = f.v; su = f.u; sv = f.v;
  }
  // (Each vertex's triangles, for a surface point's nearest among a triangle's one-ring: the interpolated (u, v) of an
  // uneven parametrization — a SubD cap's — lands over a neighbour.)
  const start = new Int32Array(n + 1), I = mesh.indices, o = mf.vertexOffset;
  for (let t = mf.indexOffset; t < mf.indexOffset + mf.indexCount; t++) start[I[t] - o + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const fill = start.slice(0, n), ring = new Int32Array(mf.indexCount);
  for (let t = mf.indexOffset; t < mf.indexOffset + mf.indexCount; t++) ring[fill[I[t] - o]++] = t - (t - mf.indexOffset) % 3;
  let worst = 0;
  for (let t = mf.indexOffset; t < mf.indexOffset + mf.indexCount; t += 3) {
    const a = mesh.indices[t] - mf.vertexOffset, b = mesh.indices[t + 1] - mf.vertexOffset, c = mesh.indices[t + 2] - mf.vertexOffset;
    const pa = (mf.vertexOffset + a) * 3, pb = (mf.vertexOffset + b) * 3, pc = (mf.vertexOffset + c) * 3;
    for (const [l1, l2, l3, coarse] of SAMPLES) {
      // (Both ways: the triangle's point to the surface, its nearest by Gauss–Newton from the interpolated (u, v); the
      // surface's point there to the triangle.)
      const u = l1 * uv[a * 2] + l2 * uv[b * 2] + l3 * uv[c * 2], v = l1 * uv[a * 2 + 1] + l2 * uv[b * 2 + 1] + l3 * uv[c * 2 + 1], q = S(u, v);
      const x = l1 * P[pa] + l2 * P[pb] + l3 * P[pc], y = l1 * P[pa + 1] + l2 * P[pb + 1] + l3 * P[pc + 1], z = l1 * P[pa + 2] + l2 * P[pb + 2] + l3 * P[pc + 2];
      Q[0] = x; Q[1] = y; Q[2] = z;
      const d = Math.max(coarse ? Math.min(Math.hypot(q[0] - x, q[1] - y, q[2] - z), closestPointOnSurface(surface, Q, { seed: [u, v], iterations: 8 }).distance) : 0, ringDistance(q[0], q[1], q[2], P, I, start, ring, o, a, b, c));
      if (d > worst) worst = d;
    }
  }
  return worst * CHORD_SAFETY;
}
/** A point's distance to the nearest triangle around the corners a, b, c (local vertices; `start`/`ring`: each vertex's triangles, as their first index; the kernel's point–triangle, K3). */
function ringDistance(x: number, y: number, z: number, P: ArrayLike<number>, I: ArrayLike<number>, start: Int32Array, ring: Int32Array, o: number, a: number, b: number, c: number): number {
  let best = Infinity;
  for (let j = 0; j < 3; j++) { const v = j === 0 ? a : j === 1 ? b : c; for (let k = start[v]; k < start[v + 1]; k++) { const d = pointTriangleDistance2(P, I, ring[k] / 3, x, y, z); if (d < best) best = d; } }
  return Math.sqrt(best);
}
const vec = (a: ArrayLike<number>, i: number): Vec3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];

/**
 * A display mesh straight from triangles (one face, named `name`; no edges): a SubD cage's preview while it is dragged,
 * or the cage itself in Box mode (R8.2, D81). `normals` null: each triangle's own (flat).
 */
export function triangleMesh(positions: ArrayLike<number>, indices: ArrayLike<number>, normals: ArrayLike<number> | null, name: string): DisplayMesh {
  const b = newBuilder();
  if (normals) addFace(b, name, name, 'curved', positions, normals, indices);
  else {
    // (Flat: every triangle its own corners, so each keeps its normal.)
    const p: number[] = [], idx: number[] = [];
    for (let t = 0; t < indices.length; t++) { const v = indices[t]; p.push(positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]); idx.push(t); }
    const n: number[] = [];
    for (let t = 0; t < idx.length; t += 3) { const a = vec(p, t), c = vec(p, t + 1), d = vec(p, t + 2), m = norm(cross(sub(c, a), sub(d, a))); n.push(...m, ...m, ...m); }
    addFace(b, name, name, 'plane', p, n, idx);
  }
  const P = new Float32Array(b.p), min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < P.length; v += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[v + k]); max[k] = Math.max(max[k], P[v + k]); }
  return { positions: P, normals: new Float32Array(b.n), faceOfVertex: new Float32Array(b.f), indices: new Uint32Array(b.i), faces: b.faces, edgeLines: new Float32Array(0), edgeOfSegment: new Float32Array(0), edges: [], bounds: { min, max } };
}

/** A plane through a planar face's control points (A6.3): the first point, and the unit normal of the widest triangle
 * it makes with two others (the farthest point, then the one farthest from that line); null if they are collinear. */
function planeOfPoints(grid: readonly (readonly (readonly number[])[])[]): { o: Vec3; n: Vec3 } | null {
  const o = grid[0]?.[0]; if (!o) return null;
  let a: readonly number[] | null = null, best = 0;
  for (const row of grid) for (const p of row) { const d = (p[0] - o[0]) ** 2 + (p[1] - o[1]) ** 2 + (p[2] - o[2]) ** 2; if (d > best) { best = d; a = p; } }
  if (!a) return null;
  const u0 = a[0] - o[0], u1 = a[1] - o[1], u2 = a[2] - o[2];
  let n0 = 0, n1 = 0, n2 = 0, area = 0;
  for (const row of grid) for (const p of row) { const v0 = p[0] - o[0], v1 = p[1] - o[1], v2 = p[2] - o[2], c0 = u1 * v2 - u2 * v1, c1 = u2 * v0 - u0 * v2, c2 = u0 * v1 - u1 * v0, k = c0 * c0 + c1 * c1 + c2 * c2; if (k > area) { area = k; n0 = c0; n1 = c1; n2 = c2; } }
  const l = Math.sqrt(area); if (!(l > 0)) return null;
  return { o: [o[0], o[1], o[2]], n: [n0 / l, n1 / l, n2 / l] };
}
