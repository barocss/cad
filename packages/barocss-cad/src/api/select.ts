// R7 (the facades): typed selectors over a body's edges and faces, shared by cad's and cad-model's facades. Each facade
// fills the same records from what its core already worked out — cad from the B-rep (brepSelection below), cad-model
// from its display mesh — and the queries hand back the persistent names a feature stores. No string selectors
// (CadQuery's ">Z"): every filter is a typed method. Each query is immutable: a filter returns a new query.
import type { Brep, BrepFace } from '../brep/brep-core.js';
import { readFaceGeometry } from '../brep/analytic-surface.js';
import { tessellateBrep, type BrepMesh, type BrepMeshFace } from '../brep/brep-tessellate.js';
import { geometryScaleMM } from '../numeric-policy.js';
import { refuse } from './refusal.js';
import type { Point } from '../types.js';

/** A point or direction, mm, Z up: the facades' one shape (api-conventions §10.2), the same tuple gpu's core/geometry-types.ts declares. */
export type Vec3 = Readonly<Point>;
export type AxisName = 'x' | 'y' | 'z';
/** An outward direction along an axis, for faces: '+z' is a face whose normal points up. */
export type Direction = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';
/** Specific surface geometry family of a face. */
export type FaceSurfaceKind = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'nurbs' | 'facet';
/** Specific curve geometry family of an edge. */
export type EdgeCurveKind = 'line' | 'circle' | 'arc' | 'curve';
/** Dihedral convexity classification of an edge. */
export type EdgeConvexity = 'convex' | 'concave' | 'smooth' | 'boundary';
/** Sort key for FaceQuery.sortBy(). */
export type FaceSortKey = AxisName | 'area' | 'radius';
/** Sort key for EdgeQuery.sortBy(). */
export type EdgeSortKey = AxisName | 'length' | 'radius';

export interface Bounds3 {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** One edge of a body: its persistent names (a closed curve may carry two), straight or not, its ends and its faces' names. */
export interface EdgeInfo {
  readonly names: readonly string[];
  readonly straight: boolean;
  /** The axis a straight edge runs along, when it runs along one. */
  readonly axis: AxisName | null;
  readonly a: Vec3; readonly b: Vec3;
  readonly faces: readonly [string, string];
  /** Curve family (`line`, `circle`, `arc`, `curve`), when computed. */
  readonly curveKind?: EdgeCurveKind;
  /** Total edge arc length in mm, when computed. */
  readonly length?: number;
  /** True curve midpoint (distinct from `(a + b) / 2` on closed circles and arcs). */
  readonly midpoint?: Vec3;
  /** Unit tangent direction at the edge midpoint. */
  readonly direction?: Vec3;
  /** Unit tangent directions at the start (`a`) and end (`b`) of the edge, for tangent-chain traversal. */
  readonly startTangent?: Vec3;
  readonly endTangent?: Vec3;
  /** Circle or arc radius in mm, when circular. */
  readonly radius?: number;
  /** Circle or arc center in mm, when circular. */
  readonly center?: Vec3;
  /** Dihedral convexity (`convex`, `concave`, `smooth`, `boundary`). */
  readonly convexity?: EdgeConvexity;
  /** Dihedral angle between adjacent outward face normals in degrees (`0` = smooth, `90` = right angle). */
  readonly dihedralAngleDeg?: number;
  /** True when the edge is an open sheet boundary (single incident face). */
  readonly boundary?: boolean;
  /** Originating feature id inferred from persistent edge or face names. */
  readonly featureId?: string;
  /** Axis-aligned 3D bounding box of the edge. */
  readonly bounds?: Bounds3;
}

/** One face of a body: its persistent name, plane or curved, its outward normal (a plane's) and centroid. */
export interface FaceInfo {
  readonly name: string;
  readonly kind: 'plane' | 'curved';
  readonly normal: Vec3; readonly centroid: Vec3;
  /** Its area (mm²), where the facade's core gives one. */
  readonly area?: number;
  /** The edges that bound it, by their index in the body's edge list. */
  readonly edges: readonly number[];
  /** Specific surface family (`plane`, `cylinder`, `cone`, `sphere`, `torus`, `nurbs`, `facet`). */
  readonly surfaceKind?: FaceSurfaceKind;
  /** Analytic radius (mm) for cylinders, spheres, cones, or tori (minorRadius). */
  readonly radius?: number;
  /** Major radius (mm) for toroidal faces. */
  readonly majorRadius?: number;
  /** Axis direction for cylindrical, conical, or toroidal faces. */
  readonly axis?: Vec3;
  /** Analytic center or axis origin point. */
  readonly origin?: Vec3;
  /** True for internal concave curved faces (e.g. cylindrical bores), false for external convex bosses. */
  readonly concave?: boolean;
  /** True when the face contains one or more inner trim loops (holes or bosses). */
  readonly hasHoles?: boolean;
  /** Originating feature id inferred from the persistent face name. */
  readonly featureId?: string;
  /** Indices into the body's edge list belonging to the face's outer loop. */
  readonly outerEdges?: readonly number[];
  /** Indices into the body's edge list belonging to the face's inner loops. */
  readonly innerEdges?: readonly number[];
  /** Axis-aligned 3D bounding box of the face. */
  readonly bounds?: Bounds3;
}

const AXIS_INDEX: Record<AxisName, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };
const AXIS_VECTOR: Readonly<Record<AxisName, Vec3>> = Object.freeze({
  x: Object.freeze([1, 0, 0] as const),
  y: Object.freeze([0, 1, 0] as const),
  z: Object.freeze([0, 0, 1] as const),
});
const DIRECTION_VECTOR: Readonly<Record<Direction, Vec3>> = Object.freeze({
  '+x': Object.freeze([1, 0, 0] as const),
  '-x': Object.freeze([-1, 0, 0] as const),
  '+y': Object.freeze([0, 1, 0] as const),
  '-y': Object.freeze([0, -1, 0] as const),
  '+z': Object.freeze([0, 0, 1] as const),
  '-z': Object.freeze([0, 0, -1] as const),
});
const FACE_SORT_KEYS: ReadonlySet<string> = new Set(['x', 'y', 'z', 'area', 'radius']);
const EDGE_SORT_KEYS: ReadonlySet<string> = new Set(['x', 'y', 'z', 'length', 'radius']);

const checkedAxis = (axis: AxisName): AxisName => {
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw refuse('VALUE', `an axis is x, y or z, not ${String(axis)}`);
  return axis;
};
const checkedCount = (count: number): number => {
  if (!Number.isInteger(count) || count < 0) throw refuse('VALUE', `a selection count must be a non-negative integer, not ${String(count)}`);
  return count;
};
const checkedFinite = (value: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw refuse('VALUE', `${label} must be a finite number, not ${String(value)}`);
  return value;
};
const checkedTol = (tol: number, label = 'tolerance'): number => {
  if (typeof tol !== 'number' || !Number.isFinite(tol) || tol < 0) throw refuse('VALUE', `${label} must be a non-negative finite number, not ${String(tol)}`);
  return tol;
};
const checkedVec3 = (v: Vec3, label: string): [number, number, number] => {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(n => typeof n === 'number' && Number.isFinite(n))) {
    throw refuse('VALUE', `${label} must be a finite 3D tuple [x, y, z]`);
  }
  return [v[0], v[1], v[2]];
};
const checkedDirectionVec = (dir: Direction | Vec3): [number, number, number] => {
  if (typeof dir === 'string') {
    if (!Object.prototype.hasOwnProperty.call(DIRECTION_VECTOR, dir)) {
      throw refuse('VALUE', `a face direction is +x, -x, +y, -y, +z or -z, not ${String(dir)}`);
    }
    const v = DIRECTION_VECTOR[dir as Direction];
    return [v[0], v[1], v[2]];
  }
  if (Array.isArray(dir) && dir.length === 3 && dir.every(n => typeof n === 'number' && Number.isFinite(n))) {
    const l = Math.hypot(dir[0], dir[1], dir[2]);
    if (l > 1e-12) return [dir[0] / l, dir[1] / l, dir[2] / l];
  }
  throw refuse('VALUE', `a face direction is +x, -x, +y, -y, +z, -z or a nonzero [x, y, z] vector, not ${String(dir)}`);
};
const checkedAxisOrVec = (target: AxisName | Direction | Vec3): [number, number, number] => {
  if (target === 'x' || target === 'y' || target === 'z') {
    const v = AXIS_VECTOR[target];
    return [v[0], v[1], v[2]];
  }
  return checkedDirectionVec(target as Direction | Vec3);
};

// (A plane's normal along an axis within this cosine; a straight edge along an axis within this, as cad-model's mesh has it.)
const ALONG = 1 - 1e-6, AXIS_TOL = 1e-9;
const DEFAULT_LEN_TOL = 1e-3;
const DEFAULT_ANG_TOL_DEG = 1;

const dot3 = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: readonly number[], b: readonly number[]): [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dist3 = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const unit = (v: readonly number[]): [number, number, number] => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-15 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
};

// Snapshot caller data before freezing: no input record or tuple belongs to a query.
const vector = (v: Vec3): Vec3 => Object.freeze([v[0], v[1], v[2]] as const);
const boundsSnapshot = (b: Bounds3): Bounds3 => Object.freeze({ min: vector(b.min), max: vector(b.max) });
const edgeSnapshot = (e: EdgeInfo): EdgeInfo => Object.freeze({
  ...e,
  names: Object.freeze([...e.names]),
  a: vector(e.a),
  b: vector(e.b),
  faces: Object.freeze([e.faces[0], e.faces[1]] as const),
  ...(e.midpoint !== undefined ? { midpoint: vector(e.midpoint) } : {}),
  ...(e.direction !== undefined ? { direction: vector(e.direction) } : {}),
  ...(e.startTangent !== undefined ? { startTangent: vector(e.startTangent) } : {}),
  ...(e.endTangent !== undefined ? { endTangent: vector(e.endTangent) } : {}),
  ...(e.center !== undefined ? { center: vector(e.center) } : {}),
  ...(e.bounds !== undefined ? { bounds: boundsSnapshot(e.bounds) } : {}),
});
const faceSnapshot = (f: FaceInfo): FaceInfo => Object.freeze({
  ...f,
  normal: vector(f.normal),
  centroid: vector(f.centroid),
  edges: Object.freeze([...f.edges]),
  ...(f.axis !== undefined ? { axis: vector(f.axis) } : {}),
  ...(f.origin !== undefined ? { origin: vector(f.origin) } : {}),
  ...(f.outerEdges !== undefined ? { outerEdges: Object.freeze([...f.outerEdges]) } : {}),
  ...(f.innerEdges !== undefined ? { innerEdges: Object.freeze([...f.innerEdges]) } : {}),
  ...(f.bounds !== undefined ? { bounds: boundsSnapshot(f.bounds) } : {}),
});
const edgeSnapshots = (edges: readonly EdgeInfo[]): readonly EdgeInfo[] => Object.freeze(edges.map(edgeSnapshot));
const faceSnapshots = (faces: readonly FaceInfo[]): readonly FaceInfo[] => Object.freeze(faces.map(faceSnapshot));

const edgeKey = (e: EdgeInfo): string => `${e.names.join('|')}#${e.a[0]},${e.a[1]},${e.a[2]}:${e.b[0]},${e.b[1]},${e.b[2]}`;
const edgeMidpoint = (e: EdgeInfo): Vec3 => e.midpoint ?? [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
const edgeLength = (e: EdgeInfo): number => e.length ?? dist3(e.a, e.b);
const edgeDirection = (e: EdgeInfo): Vec3 => {
  if (e.direction) return e.direction;
  if (e.straight) return unit([e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]]);
  return [0, 0, 0];
};
const faceArea = (f: FaceInfo): number => f.area ?? 0;
const faceSurfaceKindOf = (f: FaceInfo): FaceSurfaceKind => f.surfaceKind ?? (f.kind === 'plane' ? 'plane' : 'nurbs');
const faceOrientationDir = (f: FaceInfo): Vec3 | null => {
  if (f.kind === 'plane') {
    const u = unit(f.normal);
    return Math.hypot(u[0], u[1], u[2]) > 0.5 ? u : null;
  }
  if (f.axis) {
    const u = unit(f.axis);
    return Math.hypot(u[0], u[1], u[2]) > 0.5 ? u : null;
  }
  return null;
};

function inferFeatureId(name: string): string | undefined {
  if (!name) return undefined;
  const part = name.split('|')[0];
  const dot = part.indexOf('.');
  if (dot > 0) return part.slice(0, dot);
  const colon = part.indexOf(':');
  if (colon > 0) return part.slice(0, colon);
  return undefined;
}

function edgeMatchesFeature(e: EdgeInfo, featureId: string): boolean {
  if (e.featureId === featureId) return true;
  const prefix = `${featureId}.`;
  const colon = `${featureId}:`;
  for (const name of e.names) {
    for (const seg of name.split('|')) {
      if (seg === featureId || seg.startsWith(prefix) || seg.startsWith(colon)) return true;
    }
  }
  for (const f of e.faces) {
    if (f === featureId || f.startsWith(prefix) || f.startsWith(colon)) return true;
  }
  return false;
}

function faceMatchesFeature(f: FaceInfo, featureId: string): boolean {
  if (f.featureId === featureId) return true;
  return f.name === featureId || f.name.startsWith(`${featureId}.`) || f.name.startsWith(`${featureId}:`);
}

function extractFaceNames(target: string | FaceInfo | FaceQuery): Set<string> {
  if (typeof target === 'string') return new Set([target]);
  if (target instanceof FaceQuery) return new Set(target.names());
  if (target && typeof target === 'object' && 'name' in target && typeof target.name === 'string') {
    return new Set([target.name]);
  }
  throw refuse('VALUE', 'expected a face name, FaceInfo, or FaceQuery');
}

function resolveRefDirection(target: AxisName | Direction | Vec3 | FaceQuery | FaceInfo): [number, number, number] {
  if (target instanceof FaceQuery) {
    if (target.count !== 1) throw refuse('SELECTION_ONE', `expected 1 reference face, got ${target.count}`);
    const dir = faceOrientationDir(target.list()[0]);
    if (!dir) throw refuse('VALUE', `reference face ${target.list()[0].name} has no plane normal or axis`);
    return [dir[0], dir[1], dir[2]];
  }
  if (target && typeof target === 'object' && !Array.isArray(target) && 'name' in target) {
    const dir = faceOrientationDir(target);
    if (!dir) throw refuse('VALUE', `reference face ${target.name} has no plane normal or axis`);
    return [dir[0], dir[1], dir[2]];
  }
  return checkedAxisOrVec(target as AxisName | Direction | Vec3);
}

/** A body's edges and faces, from the records its facade filled. */
export class BodyQuery {
  readonly #edges: readonly EdgeInfo[];
  readonly #faces: readonly FaceInfo[];
  readonly #smoothEdges: readonly EdgeInfo[];
  constructor(edges: readonly EdgeInfo[], faces: readonly FaceInfo[], smoothEdges: readonly EdgeInfo[] = []) {
    this.#edges = edgeSnapshots(edges);
    this.#faces = faceSnapshots(faces);
    this.#smoothEdges = edgeSnapshots(smoothEdges);
  }
  /** Every pickable edge of the body, in the core's order. */
  edges(): EdgeQuery { return new EdgeQuery(this.#edges, this.#edges, this.#faces, this.#smoothEdges, true); }
  /** Every face of the body, in the core's order. */
  faces(): FaceQuery { return new FaceQuery(this.#faces, this.#edges, this.#faces, this.#smoothEdges); }
}

export class EdgeQuery {
  readonly #items: readonly EdgeInfo[];
  readonly #bodyEdges: readonly EdgeInfo[];
  readonly #bodyFaces: readonly FaceInfo[];
  readonly #smoothPool: readonly EdgeInfo[];
  readonly #isRoot: boolean;

  constructor(
    items: readonly EdgeInfo[],
    bodyEdges?: readonly EdgeInfo[],
    bodyFaces?: readonly FaceInfo[],
    smoothPool?: readonly EdgeInfo[],
    isRoot = false,
  ) {
    this.#items = edgeSnapshots(items);
    this.#bodyEdges = bodyEdges ? edgeSnapshots(bodyEdges) : this.#items;
    this.#bodyFaces = bodyFaces ? faceSnapshots(bodyFaces) : [];
    this.#smoothPool = smoothPool ? edgeSnapshots(smoothPool) : [];
    this.#isRoot = isRoot;
  }

  #derive(items: readonly EdgeInfo[]): EdgeQuery {
    return new EdgeQuery(items, this.#bodyEdges, this.#bodyFaces, this.#smoothPool, false);
  }

  // ── Geometric ──────────────────────────────────────────────────────────────

  /** Straight edges running along an axis. */
  along(axis: AxisName): EdgeQuery { checkedAxis(axis); return this.#derive(this.#items.filter(e => e.straight && e.axis === axis)); }
  straight(): EdgeQuery { return this.#derive(this.#items.filter(e => e.straight)); }
  curved(): EdgeQuery { return this.#derive(this.#items.filter(e => !e.straight)); }
  /** Circular edges (full circles and circular arcs). */
  circular(): EdgeQuery {
    return this.#derive(this.#items.filter(e => e.curveKind === 'circle' || e.curveKind === 'arc' || (!e.straight && e.radius !== undefined)));
  }
  /** Open circular arc edges (excludes closed 360° circles). */
  arc(): EdgeQuery {
    return this.#derive(this.#items.filter(e => e.curveKind === 'arc'));
  }
  /** Circular/arc edges whose radius matches `r` within `tol` (mm, default 1e-3). */
  withRadius(r: number, tol = DEFAULT_LEN_TOL): EdgeQuery {
    checkedFinite(r, 'radius');
    checkedTol(tol);
    return this.#derive(this.#items.filter(e => e.radius !== undefined && Math.abs(e.radius - r) <= tol));
  }
  /** Straight edges parallel to an axis or 3D vector within `tolDeg` (default 1°). */
  parallelTo(axis: AxisName | Direction | Vec3, tolDeg = DEFAULT_ANG_TOL_DEG): EdgeQuery {
    const ref = checkedAxisOrVec(axis);
    const minCos = Math.cos((checkedTol(tolDeg, 'angle tolerance') * Math.PI) / 180);
    return this.#derive(this.#items.filter(e => e.straight && Math.abs(dot3(edgeDirection(e), ref)) >= minCos));
  }
  /** Straight edges perpendicular to an axis or 3D vector within `tolDeg` (default 1°). */
  perpendicularTo(axis: AxisName | Direction | Vec3, tolDeg = DEFAULT_ANG_TOL_DEG): EdgeQuery {
    const ref = checkedAxisOrVec(axis);
    const maxSin = Math.sin((checkedTol(tolDeg, 'angle tolerance') * Math.PI) / 180);
    return this.#derive(this.#items.filter(e => {
      if (e.straight) return Math.abs(dot3(edgeDirection(e), ref)) <= maxSin;
      // Planar curved edge perpendicular to `ref` (e.g. horizontal circular edge perpendicular to Z)
      const mid = edgeMidpoint(e);
      const da = dot3(e.a, ref), db = dot3(e.b, ref), dm = dot3(mid, ref);
      const span = Math.max(edgeLength(e), 1);
      return Math.abs(da - db) <= span * maxSin + 1e-4 && Math.abs(dm - da) <= span * maxSin + 1e-4;
    }));
  }
  /** Vertical straight edges parallel to Z. */
  vertical(tolDeg = DEFAULT_ANG_TOL_DEG): EdgeQuery { return this.parallelTo('z', tolDeg); }
  /** Horizontal edges lying in a constant-Z plane (straight or curved). */
  horizontal(tolDeg = DEFAULT_ANG_TOL_DEG): EdgeQuery { return this.perpendicularTo('z', tolDeg); }

  // ── Convexity / Dihedral Semantics ─────────────────────────────────────────

  /** External sharp convex edges (ideal for chamfers & exterior edge fillets). */
  convex(): EdgeQuery { return this.#derive(this.#items.filter(e => e.convexity === 'convex')); }
  /** Internal re-entrant concave edges (ideal for boss-base & pocket floor fillets). */
  concave(): EdgeQuery { return this.#derive(this.#items.filter(e => e.convexity === 'concave')); }
  /** Smooth/tangent transition edges between distinct faces (e.g. fillet-to-plane transitions). */
  smooth(): EdgeQuery {
    const inCurrent = this.#items.filter(e => e.convexity === 'smooth');
    if (inCurrent.length > 0 || !this.#isRoot) return this.#derive(inCurrent);
    return this.#derive(this.#smoothPool);
  }
  /** Alias for `.smooth()`. */
  tangent(): EdgeQuery { return this.smooth(); }
  /** Sharp non-smooth edges (convex or concave). */
  sharp(): EdgeQuery {
    return this.#derive(this.#items.filter(e => e.convexity === 'convex' || e.convexity === 'concave' || (e.convexity === undefined && !e.boundary)));
  }

  // ── Topological / Lineage ──────────────────────────────────────────────────

  /** The edges on a face, given by its persistent name. */
  on(face: string): EdgeQuery { return this.#derive(this.#items.filter(e => e.faces[0] === face || e.faces[1] === face)); }
  /** The edges incident to any face in `face` (name, FaceInfo, or FaceQuery). */
  onFace(face: string | FaceInfo | FaceQuery): EdgeQuery {
    const names = extractFaceNames(face);
    return this.#derive(this.#items.filter(e => names.has(e.faces[0]) || names.has(e.faces[1])));
  }
  /** Edges shared between a face in `faceA` and a face in `faceB`. */
  sharedBy(faceA: string | FaceInfo | FaceQuery, faceB: string | FaceInfo | FaceQuery): EdgeQuery {
    const setA = extractFaceNames(faceA), setB = extractFaceNames(faceB);
    return this.#derive(this.#items.filter(e =>
      (setA.has(e.faces[0]) && setB.has(e.faces[1])) || (setA.has(e.faces[1]) && setB.has(e.faces[0])),
    ));
  }
  /** Edges belonging to the outer loop of the given face(s). */
  outerLoopOf(face: string | FaceInfo | FaceQuery): EdgeQuery {
    const names = extractFaceNames(face);
    const wanted = new Set<string>();
    const faceList = face instanceof FaceQuery ? face.list() : this.#bodyFaces.filter(f => names.has(f.name));
    for (const f of faceList) {
      const idxs = f.outerEdges ?? f.edges;
      for (const idx of idxs) {
        const edge = this.#bodyEdges[idx];
        if (edge) wanted.add(edgeKey(edge));
      }
    }
    return this.#derive(this.#items.filter(e => wanted.has(edgeKey(e))));
  }
  /** Edges belonging to any inner loop (holes or bosses) of the given face(s). */
  innerLoopsOf(face: string | FaceInfo | FaceQuery): EdgeQuery {
    const names = extractFaceNames(face);
    const wanted = new Set<string>();
    const faceList = face instanceof FaceQuery ? face.list() : this.#bodyFaces.filter(f => names.has(f.name));
    for (const f of faceList) {
      for (const idx of f.innerEdges ?? []) {
        const edge = this.#bodyEdges[idx];
        if (edge) wanted.add(edgeKey(edge));
      }
    }
    return this.#derive(this.#items.filter(e => wanted.has(edgeKey(e))));
  }
  /** Transitively expands selected edges across shared vertices with tangent continuity within `tolDeg` (default 15°). */
  tangentChain(tolDeg = 15): EdgeQuery {
    const minCos = Math.cos((checkedTol(tolDeg, 'tangent tolerance') * Math.PI) / 180);
    if (this.#items.length === 0) return this.#derive([]);
    const pool = this.#bodyEdges.length > 0 ? this.#bodyEdges : this.#items;
    const selected = new Set<string>(this.#items.map(edgeKey));
    const queue: EdgeInfo[] = [...this.#items];
    const VERT_TOL = 1e-3;
    const endPairs = (e: EdgeInfo): readonly [Vec3, Vec3][] => {
      const d = edgeDirection(e);
      const tStart = e.startTangent ?? d;
      const tEnd = e.endTangent ?? d;
      return [[e.a, tStart], [e.b, tEnd]];
    };
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const curEnds = endPairs(cur);
      for (const cand of pool) {
        const key = edgeKey(cand);
        if (selected.has(key)) continue;
        const candEnds = endPairs(cand);
        let tangentMatch = false;
        for (const [p1, t1] of curEnds) {
          for (const [p2, t2] of candEnds) {
            if (dist3(p1, p2) <= VERT_TOL && Math.abs(dot3(t1, t2)) >= minCos) {
              tangentMatch = true;
              break;
            }
          }
          if (tangentMatch) break;
        }
        if (tangentMatch) {
          selected.add(key);
          queue.push(cand);
        }
      }
    }
    return this.#derive(pool.filter(e => selected.has(edgeKey(e))));
  }
  /** Open-sheet boundary edges (edges with only 1 incident face). */
  boundary(): EdgeQuery { return this.#derive(this.#items.filter(e => e.boundary === true || e.convexity === 'boundary')); }
  /** Edges originating from the given feature id. */
  fromFeature(featureId: string): EdgeQuery {
    if (typeof featureId !== 'string' || !featureId) throw refuse('VALUE', 'featureId must be a non-empty string');
    return this.#derive(this.#items.filter(e => edgeMatchesFeature(e, featureId)));
  }

  // ── Spatial / Size ─────────────────────────────────────────────────────────

  /** Longest edge(s) by arc length. */
  longest(count = 1): EdgeQuery {
    const n = checkedCount(count);
    return this.#derive([...this.#items].sort((p, q) => edgeLength(q) - edgeLength(p)).slice(0, n));
  }
  /** Shortest edge(s) by arc length. */
  shortest(count = 1): EdgeQuery {
    const n = checkedCount(count);
    return this.#derive([...this.#items].sort((p, q) => edgeLength(p) - edgeLength(q)).slice(0, n));
  }
  /** Edges with arc length in `[min, max]` (mm). */
  lengthBetween(min: number, max: number): EdgeQuery {
    checkedFinite(min, 'min length');
    checkedFinite(max, 'max length');
    return this.#derive(this.#items.filter(e => { const l = edgeLength(e); return l >= min - 1e-9 && l <= max + 1e-9; }));
  }
  /** Edges whose midpoint Z equals `z` within `tol` (mm, default 1e-3). */
  atZ(z: number, tol = DEFAULT_LEN_TOL): EdgeQuery {
    checkedFinite(z, 'z');
    checkedTol(tol);
    return this.#derive(this.#items.filter(e => Math.abs(edgeMidpoint(e)[2] - z) <= tol));
  }
  /** Edges whose midpoint Z is above `z`. */
  aboveZ(z: number): EdgeQuery {
    checkedFinite(z, 'z');
    return this.#derive(this.#items.filter(e => edgeMidpoint(e)[2] > z - 1e-6));
  }
  /** Edges whose midpoint Z is below `z`. */
  belowZ(z: number): EdgeQuery {
    checkedFinite(z, 'z');
    return this.#derive(this.#items.filter(e => edgeMidpoint(e)[2] < z + 1e-6));
  }
  /** Edges whose midpoint lies within the 3D axis-aligned box `[min, max]`. */
  withinBox(min: Vec3, max: Vec3): EdgeQuery {
    const lo = checkedVec3(min, 'min'), hi = checkedVec3(max, 'max');
    return this.#derive(this.#items.filter(e => {
      const m = edgeMidpoint(e);
      return m[0] >= lo[0] - 1e-6 && m[0] <= hi[0] + 1e-6
        && m[1] >= lo[1] - 1e-6 && m[1] <= hi[1] + 1e-6
        && m[2] >= lo[2] - 1e-6 && m[2] <= hi[2] + 1e-6;
    }));
  }
  /** Edge(s) whose midpoint is nearest to `point`. */
  nearestTo(point: Vec3, count = 1): EdgeQuery {
    const p = checkedVec3(point, 'point');
    const n = checkedCount(count);
    return this.#derive([...this.#items].sort((u, v) => dist3(edgeMidpoint(u), p) - dist3(edgeMidpoint(v), p)).slice(0, n));
  }

  // ── Set Algebra & Ordering ─────────────────────────────────────────────────

  /** Set intersection with `other`, preserving this query's order. */
  and(other: EdgeQuery): EdgeQuery {
    if (!(other instanceof EdgeQuery)) throw refuse('VALUE', 'and() expects an EdgeQuery');
    const keys = new Set(other.list().map(edgeKey));
    return this.#derive(this.#items.filter(e => keys.has(edgeKey(e))));
  }
  /** Set union with `other`, deduplicated, preserving order. */
  or(other: EdgeQuery): EdgeQuery {
    if (!(other instanceof EdgeQuery)) throw refuse('VALUE', 'or() expects an EdgeQuery');
    const seen = new Set(this.#items.map(edgeKey));
    const merged = [...this.#items];
    for (const e of other.list()) {
      const k = edgeKey(e);
      if (!seen.has(k)) { seen.add(k); merged.push(e); }
    }
    return this.#derive(merged);
  }
  /** Set difference: edges in this query not in `other`. */
  not(other: EdgeQuery): EdgeQuery {
    if (!(other instanceof EdgeQuery)) throw refuse('VALUE', 'not() expects an EdgeQuery');
    const keys = new Set(other.list().map(edgeKey));
    return this.#derive(this.#items.filter(e => !keys.has(edgeKey(e))));
  }
  /** Alias for `.not(other)`. */
  exclude(other: EdgeQuery): EdgeQuery { return this.not(other); }
  /** Any test of your own on an edge's data. */
  where(test: (edge: EdgeInfo) => boolean): EdgeQuery { return this.#derive(this.#items.filter(test)); }
  /** Sorted by midpoint axis (`x` | `y` | `z`), `length`, `radius`, or a custom numeric extractor (lowest first, stable). */
  sortBy(key: EdgeSortKey | ((edge: EdgeInfo) => number)): EdgeQuery {
    if (typeof key === 'function') {
      return this.#derive([...this.#items].sort((p, q) => key(p) - key(q)));
    }
    if (typeof key !== 'string' || !EDGE_SORT_KEYS.has(key)) {
      throw refuse('VALUE', `an edge sort key is x, y, z, length, radius, or a function, not ${String(key)}`);
    }
    if (key === 'length') return this.#derive([...this.#items].sort((p, q) => edgeLength(p) - edgeLength(q)));
    if (key === 'radius') return this.#derive([...this.#items].sort((p, q) => (p.radius ?? Infinity) - (q.radius ?? Infinity)));
    const i = AXIS_INDEX[key as AxisName];
    return this.#derive([...this.#items].sort((p, q) => edgeMidpoint(p)[i] - edgeMidpoint(q)[i]));
  }
  first(count = 1): EdgeQuery { return this.#derive(this.#items.slice(0, checkedCount(count))); }
  last(count = 1): EdgeQuery { return this.#derive(this.#items.slice(Math.max(0, this.#items.length - checkedCount(count)))); }
  slice(start?: number, end?: number): EdgeQuery { return this.#derive(this.#items.slice(start, end)); }
  get count(): number { return this.#items.length; }
  list(): readonly EdgeInfo[] { return this.#items; }
  /** The persistent names a feature stores, every name of every edge, in the query's order. */
  names(): string[] { return this.#items.flatMap(e => e.names); }
}

export class FaceQuery {
  readonly #items: readonly FaceInfo[];
  readonly #edges: readonly EdgeInfo[];
  readonly #allFaces: readonly FaceInfo[];
  readonly #smoothEdges: readonly EdgeInfo[];

  constructor(
    items: readonly FaceInfo[],
    edges: readonly EdgeInfo[],
    allFaces?: readonly FaceInfo[],
    smoothEdges?: readonly EdgeInfo[],
  ) {
    this.#items = faceSnapshots(items);
    this.#edges = edgeSnapshots(edges);
    this.#allFaces = allFaces ? faceSnapshots(allFaces) : this.#items;
    this.#smoothEdges = smoothEdges ? edgeSnapshots(smoothEdges) : [];
  }

  #derive(items: readonly FaceInfo[]): FaceQuery {
    return new FaceQuery(items, this.#edges, this.#allFaces, this.#smoothEdges);
  }

  // ── Directional ────────────────────────────────────────────────────────────

  /** Plane faces whose outward normal points in `direction` (cardinal string or 3D vector) within `tolDeg`. */
  facing(direction: Direction | Vec3, tolDeg?: number): FaceQuery {
    const ref = checkedDirectionVec(direction);
    const minCos = tolDeg !== undefined ? Math.cos((checkedTol(tolDeg, 'angle tolerance') * Math.PI) / 180) : ALONG;
    return this.#derive(this.#items.filter(f => f.kind === 'plane' && dot3(f.normal, ref) >= minCos));
  }
  top(tolDeg?: number): FaceQuery { return this.facing('+z', tolDeg); }
  bottom(tolDeg?: number): FaceQuery { return this.facing('-z', tolDeg); }
  front(tolDeg?: number): FaceQuery { return this.facing('-y', tolDeg); }
  back(tolDeg?: number): FaceQuery { return this.facing('+y', tolDeg); }
  left(tolDeg?: number): FaceQuery { return this.facing('-x', tolDeg); }
  right(tolDeg?: number): FaceQuery { return this.facing('+x', tolDeg); }
  /** Plane faces whose normal is parallel (either + or -) to `axis` within `tolDeg` (default 1°). */
  normalTo(axis: AxisName | Vec3, tolDeg = DEFAULT_ANG_TOL_DEG): FaceQuery {
    const ref = checkedAxisOrVec(axis);
    const minCos = Math.cos((checkedTol(tolDeg, 'angle tolerance') * Math.PI) / 180);
    return this.#derive(this.#items.filter(f => f.kind === 'plane' && Math.abs(dot3(f.normal, ref)) >= minCos));
  }
  /** Vertical walls: planar faces with horizontal normal OR cylindrical/conical faces with vertical axis. */
  vertical(tolDeg = DEFAULT_ANG_TOL_DEG): FaceQuery {
    const ang = (checkedTol(tolDeg, 'angle tolerance') * Math.PI) / 180;
    const maxSin = Math.sin(ang);
    const minCos = Math.cos(ang);
    return this.#derive(this.#items.filter(f => {
      if (f.kind === 'plane') return Math.abs(f.normal[2]) <= maxSin;
      if ((f.surfaceKind === 'cylinder' || f.surfaceKind === 'cone') && f.axis) {
        return Math.abs(f.axis[2]) >= minCos;
      }
      return false;
    }));
  }
  /** Horizontal planar faces (normal parallel to +Z or -Z). */
  horizontal(tolDeg = DEFAULT_ANG_TOL_DEG): FaceQuery { return this.normalTo('z', tolDeg); }

  // ── Geometric ──────────────────────────────────────────────────────────────

  planar(): FaceQuery { return this.#derive(this.#items.filter(f => f.kind === 'plane')); }
  curved(): FaceQuery { return this.#derive(this.#items.filter(f => f.kind === 'curved')); }
  cylindrical(): FaceQuery { return this.#derive(this.#items.filter(f => faceSurfaceKindOf(f) === 'cylinder')); }
  conical(): FaceQuery { return this.#derive(this.#items.filter(f => faceSurfaceKindOf(f) === 'cone')); }
  spherical(): FaceQuery { return this.#derive(this.#items.filter(f => faceSurfaceKindOf(f) === 'sphere')); }
  toroidal(): FaceQuery { return this.#derive(this.#items.filter(f => faceSurfaceKindOf(f) === 'torus')); }
  /** Internal concave cylindrical faces (holes / bores). */
  bores(): FaceQuery { return this.#derive(this.#items.filter(f => faceSurfaceKindOf(f) === 'cylinder' && f.concave === true)); }
  /** External convex cylindrical faces (shafts / bosses). */
  bosses(): FaceQuery { return this.#derive(this.#items.filter(f => faceSurfaceKindOf(f) === 'cylinder' && f.concave === false)); }
  /** Curved faces whose analytic radius matches `r` within `tol` (mm, default 1e-3). */
  withRadius(r: number, tol = DEFAULT_LEN_TOL): FaceQuery {
    checkedFinite(r, 'radius');
    checkedTol(tol);
    return this.#derive(this.#items.filter(f => f.radius !== undefined && Math.abs(f.radius - r) <= tol));
  }
  /** Curved faces whose analytic radius lies in `[min, max]` (mm). */
  radiusBetween(min: number, max: number): FaceQuery {
    checkedFinite(min, 'min radius');
    checkedFinite(max, 'max radius');
    return this.#derive(this.#items.filter(f => f.radius !== undefined && f.radius >= min - 1e-9 && f.radius <= max + 1e-9));
  }

  // ── Spatial / Size ─────────────────────────────────────────────────────────

  /** Largest face(s) by surface area (mm²). */
  largest(count = 1): FaceQuery {
    const n = checkedCount(count);
    return this.#derive([...this.#items].sort((p, q) => faceArea(q) - faceArea(p)).slice(0, n));
  }
  /** Smallest face(s) by surface area (mm²). */
  smallest(count = 1): FaceQuery {
    const n = checkedCount(count);
    return this.#derive([...this.#items].sort((p, q) => faceArea(p) - faceArea(q)).slice(0, n));
  }
  /** Faces whose area lies in `[min, max]` (mm²). */
  areaBetween(min: number, max: number): FaceQuery {
    checkedFinite(min, 'min area');
    checkedFinite(max, 'max area');
    return this.#derive(this.#items.filter(f => { const a = faceArea(f); return a >= min - 1e-9 && a <= max + 1e-9; }));
  }
  /** Faces whose centroid Z equals `z` within `tol` (mm, default 1e-3). */
  atZ(z: number, tol = DEFAULT_LEN_TOL): FaceQuery {
    checkedFinite(z, 'z');
    checkedTol(tol);
    return this.#derive(this.#items.filter(f => Math.abs(f.centroid[2] - z) <= tol));
  }
  /** Faces whose centroid Z is above `z`. */
  aboveZ(z: number): FaceQuery {
    checkedFinite(z, 'z');
    return this.#derive(this.#items.filter(f => f.centroid[2] > z - 1e-6));
  }
  /** Faces whose centroid Z is below `z`. */
  belowZ(z: number): FaceQuery {
    checkedFinite(z, 'z');
    return this.#derive(this.#items.filter(f => f.centroid[2] < z + 1e-6));
  }
  /** Faces whose centroid lies within the 3D axis-aligned box `[min, max]`. */
  withinBox(min: Vec3, max: Vec3): FaceQuery {
    const lo = checkedVec3(min, 'min'), hi = checkedVec3(max, 'max');
    return this.#derive(this.#items.filter(f =>
      f.centroid[0] >= lo[0] - 1e-6 && f.centroid[0] <= hi[0] + 1e-6
      && f.centroid[1] >= lo[1] - 1e-6 && f.centroid[1] <= hi[1] + 1e-6
      && f.centroid[2] >= lo[2] - 1e-6 && f.centroid[2] <= hi[2] + 1e-6,
    ));
  }
  /** Face(s) whose centroid is nearest to `point`. */
  nearestTo(point: Vec3, count = 1): FaceQuery {
    const p = checkedVec3(point, 'point');
    const n = checkedCount(count);
    return this.#derive([...this.#items].sort((u, v) => dist3(u.centroid, p) - dist3(v.centroid, p)).slice(0, n));
  }

  // ── Topological / Lineage ──────────────────────────────────────────────────

  /** Faces sharing at least one edge with `target` (FaceQuery, EdgeQuery, or face names; excludes faces in `target` itself). */
  adjacentTo(target: FaceQuery | EdgeQuery | readonly string[]): FaceQuery {
    if (target instanceof EdgeQuery) {
      const incident = new Set<string>();
      for (const e of target.list()) {
        if (e.faces[0]) incident.add(e.faces[0]);
        if (e.faces[1]) incident.add(e.faces[1]);
      }
      return this.#derive(this.#items.filter(f => incident.has(f.name)));
    }
    const seedNames = target instanceof FaceQuery ? new Set(target.names()) : new Set(target);
    const neighborNames = new Set<string>();
    for (const e of [...this.#edges, ...this.#smoothEdges]) {
      if (seedNames.has(e.faces[0]) && e.faces[1] && !seedNames.has(e.faces[1])) neighborNames.add(e.faces[1]);
      if (seedNames.has(e.faces[1]) && e.faces[0] && !seedNames.has(e.faces[0])) neighborNames.add(e.faces[0]);
    }
    return this.#derive(this.#items.filter(f => neighborNames.has(f.name)));
  }
  /** Faces whose normal (planes) or axis (cylinders/cones/tori) is parallel to `target` within `tolDeg` (default 1°). */
  parallelTo(target: AxisName | Direction | Vec3 | FaceQuery | FaceInfo, tolDeg = DEFAULT_ANG_TOL_DEG): FaceQuery {
    const ref = resolveRefDirection(target);
    const minCos = Math.cos((checkedTol(tolDeg, 'angle tolerance') * Math.PI) / 180);
    return this.#derive(this.#items.filter(f => {
      const d = faceOrientationDir(f);
      return d !== null && Math.abs(dot3(d, ref)) >= minCos;
    }));
  }
  /** Faces whose normal (planes) or axis (cylinders/cones/tori) is perpendicular to `target` within `tolDeg` (default 1°). */
  perpendicularTo(target: AxisName | Direction | Vec3 | FaceQuery | FaceInfo, tolDeg = DEFAULT_ANG_TOL_DEG): FaceQuery {
    const ref = resolveRefDirection(target);
    const maxSin = Math.sin((checkedTol(tolDeg, 'angle tolerance') * Math.PI) / 180);
    return this.#derive(this.#items.filter(f => {
      const d = faceOrientationDir(f);
      return d !== null && Math.abs(dot3(d, ref)) <= maxSin;
    }));
  }
  /** Faces originating from the given feature id (e.g. `'extrude1'`, `'hole1'`). */
  fromFeature(featureId: string): FaceQuery {
    if (typeof featureId !== 'string' || !featureId) throw refuse('VALUE', 'featureId must be a non-empty string');
    return this.#derive(this.#items.filter(f => faceMatchesFeature(f, featureId)));
  }
  /** Faces that contain one or more inner loops (holes or bosses). */
  hasHoles(): FaceQuery {
    return this.#derive(this.#items.filter(f => f.hasHoles === true || (f.innerEdges !== undefined && f.innerEdges.length > 0)));
  }

  // ── Set Algebra & Ordering ─────────────────────────────────────────────────

  /** Set intersection with `other` by face name, preserving this query's order. */
  and(other: FaceQuery): FaceQuery {
    if (!(other instanceof FaceQuery)) throw refuse('VALUE', 'and() expects a FaceQuery');
    const names = new Set(other.names());
    return this.#derive(this.#items.filter(f => names.has(f.name)));
  }
  /** Set union with `other` by face name, deduplicated, preserving order. */
  or(other: FaceQuery): FaceQuery {
    if (!(other instanceof FaceQuery)) throw refuse('VALUE', 'or() expects a FaceQuery');
    const seen = new Set(this.#items.map(f => f.name));
    const merged = [...this.#items];
    for (const f of other.list()) {
      if (!seen.has(f.name)) { seen.add(f.name); merged.push(f); }
    }
    return this.#derive(merged);
  }
  /** Set difference: faces in this query not in `other`. */
  not(other: FaceQuery): FaceQuery {
    if (!(other instanceof FaceQuery)) throw refuse('VALUE', 'not() expects a FaceQuery');
    const names = new Set(other.names());
    return this.#derive(this.#items.filter(f => !names.has(f.name)));
  }
  /** Alias for `.not(other)`. */
  exclude(other: FaceQuery): FaceQuery { return this.not(other); }
  where(test: (face: FaceInfo) => boolean): FaceQuery { return this.#derive(this.#items.filter(test)); }
  /** Sorted by centroid axis (`x` | `y` | `z`), `area`, `radius`, or a custom numeric extractor (lowest first, stable). */
  sortBy(key: FaceSortKey | ((face: FaceInfo) => number)): FaceQuery {
    if (typeof key === 'function') {
      return this.#derive([...this.#items].sort((p, q) => key(p) - key(q)));
    }
    if (typeof key !== 'string' || !FACE_SORT_KEYS.has(key)) {
      throw refuse('VALUE', `a face sort key is x, y, z, area, radius, or a function, not ${String(key)}`);
    }
    if (key === 'area') return this.#derive([...this.#items].sort((p, q) => faceArea(p) - faceArea(q)));
    if (key === 'radius') return this.#derive([...this.#items].sort((p, q) => (p.radius ?? Infinity) - (q.radius ?? Infinity)));
    const i = AXIS_INDEX[key as AxisName];
    return this.#derive([...this.#items].sort((p, q) => p.centroid[i] - q.centroid[i]));
  }
  first(count = 1): FaceQuery { return this.#derive(this.#items.slice(0, checkedCount(count))); }
  last(count = 1): FaceQuery { return this.#derive(this.#items.slice(Math.max(0, this.#items.length - checkedCount(count)))); }
  slice(start?: number, end?: number): FaceQuery { return this.#derive(this.#items.slice(start, end)); }
  get count(): number { return this.#items.length; }
  list(): readonly FaceInfo[] { return this.#items; }
  names(): string[] { return this.#items.map(f => f.name); }
  /** The edges that bound these faces, each once, in the body's order. */
  edges(): EdgeQuery {
    const picked = new Set<number>();
    for (const f of this.#items) for (const k of f.edges) picked.add(k);
    return new EdgeQuery(
      [...picked].sort((p, q) => p - q).map(k => this.#edges[k]),
      this.#edges,
      this.#allFaces,
      this.#smoothEdges,
      false,
    );
  }
}

// (A tangent joint — two faces meeting smoothly, a cylinder's halves — is no corner to select, as the studio's display
// leaves it out: their tessellation normals at the edge's middle point within 20°, cad-model's engine/mesh.ts rule.)
const TANGENT_COS = Math.cos(Math.PI / 9);
// (Facet/decimated display meshes filter interior region-boundary seams by 35° dihedral angle: hides smooth curved/decimated seams while preserving sharp creases.)
const FACET_CREASE_COS = Math.cos(35 * Math.PI / 180);

interface FacetCreaseFilter {
  keptSegments(faceA: string, faceB: string, points: Float64Array): number[] | null;
}

function createFacetCreaseFilter(
  mesh: BrepMesh,
  meshFace: ReadonlyMap<string, BrepMeshFace>,
  uses: ReadonlyMap<string, readonly string[]>,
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
    const fs = uses.get(e.edgeId);
    if (!fs || fs.length !== 2 || fs[0] === fs[1]) continue;
    if (meshFace.get(fs[0])?.kind !== 'facet' || meshFace.get(fs[1])?.kind !== 'facet') continue;
    hasFacetEdge = true;
    const ep = e.points;
    for (let k = 0; k + 2 < ep.length; k += 3) intern(ep[k], ep[k + 1], ep[k + 2]);
  }
  if (!hasFacetEdge) return null;

  const B = pointId.size, P = mesh.positions, I = mesh.indices;
  const normalsByFace = new Map<string, Map<number, [number, number, number]>>();
  const faceNormals = (faceId: string): Map<number, [number, number, number]> => {
    let map = normalsByFace.get(faceId);
    if (map) return map;
    map = new Map<number, [number, number, number]>();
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
    const put = (u: number, v: number, n: [number, number, number]) => {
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
      const n: [number, number, number] = [nx / l, ny / l, nz / l];
      put(b0, b1, n);
      put(b1, b2, n);
      put(b2, b0, n);
    }
    return map;
  };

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
        if (na && nb && na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2] > FACET_CREASE_COS) continue;
        kept.push(k);
      }
      return kept.length === segCount ? null : kept;
    },
  };
}

function normalAt(mesh: BrepMesh, face: BrepMeshFace, x: number, y: number, z: number): [number, number, number] | null {
  const P = mesh.positions, N = mesh.normals;
  if (face.kind === 'facet') return null;
  let bestDist = Infinity;
  let best: [number, number, number] | null = null;
  for (let v = face.vertexOffset; v < face.vertexOffset + face.vertexCount; v++) {
    const dx = P[v * 3] - x, dy = P[v * 3 + 1] - y, dz = P[v * 3 + 2] - z;
    if (dx === 0 && dy === 0 && dz === 0) return unit([N[v * 3], N[v * 3 + 1], N[v * 3 + 2]]);
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestDist) { bestDist = d2; best = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]]; }
  }
  return best && bestDist <= 1e-4 ? unit(best) : null;
}

function analyticNormalAt(face: BrepFace | undefined, pt: readonly [number, number, number]): [number, number, number] | null {
  const a = face?.analytic;
  if (!a) return null;
  if (a.kind === 'plane') return unit(a.normal);
  if (a.kind === 'sphere') {
    const v = unit([pt[0] - a.center[0], pt[1] - a.center[1], pt[2] - a.center[2]]);
    return [v[0] * a.outward, v[1] * a.outward, v[2] * a.outward];
  }
  if (a.kind === 'cylinder') {
    const ax = unit(a.axis);
    const rel: [number, number, number] = [pt[0] - a.origin[0], pt[1] - a.origin[1], pt[2] - a.origin[2]];
    const proj = dot3(rel, ax);
    const rad = unit([rel[0] - ax[0] * proj, rel[1] - ax[1] * proj, rel[2] - ax[2] * proj]);
    return [rad[0] * a.outward, rad[1] * a.outward, rad[2] * a.outward];
  }
  return null;
}

function tangent(mesh: BrepMesh, fa: BrepMeshFace | undefined, fb: BrepMeshFace | undefined, points: Float64Array | undefined): boolean {
  if (!fa || !fb || !points || points.length < 3) return false;
  const k = Math.floor(points.length / 6) * 3, na = normalAt(mesh, fa, points[k], points[k + 1], points[k + 2]), nb = normalAt(mesh, fb, points[k], points[k + 1], points[k + 2]);
  return !!na && !!nb && na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2] > TANGENT_COS;
}

/** Each edge's faces through its coedges, by face id. */
function usesOf(brep: Brep): Map<string, string[]> {
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face])), uses = new Map<string, string[]>();
  for (const c of brep.coedges) { const f = loopFace.get(c.loop)!, l = uses.get(c.edge); if (l) l.push(f); else uses.set(c.edge, [f]); }
  return uses;
}

// (An edge a person sees and picks: two different faces meeting at it, not smoothly — no seam, no tangent joint.)
function shown(uses: readonly string[] | undefined, mesh: BrepMesh, meshFace: ReadonlyMap<string, BrepMeshFace>, points: Float64Array | undefined): boolean {
  return !!uses && uses.length === 2 && uses[0] !== uses[1] && !tangent(mesh, meshFace.get(uses[0]), meshFace.get(uses[1]), points);
}

/**
 * A B-rep's display lines (api-conventions.md §10.3): the edges the selectors offer — seams and tangent joints left out,
 * as the studio's display leaves them — as segment pairs of their tessellated polylines, in mm.
 */
export function brepLines(brep: Brep, mesh: BrepMesh): Float32Array {
  const uses = usesOf(brep), meshFace = new Map(mesh.faces.map(f => [f.faceId, f])), out: number[] = [];
  const facetCrease = createFacetCreaseFilter(mesh, meshFace, uses);
  for (const e of mesh.edges) {
    const fs = uses.get(e.edgeId);
    if (!fs || fs.length !== 2 || fs[0] === fs[1]) continue;
    const fa = meshFace.get(fs[0]), fb = meshFace.get(fs[1]);
    const P = e.points;
    if (facetCrease && fa?.kind === 'facet' && fb?.kind === 'facet') {
      const kept = facetCrease.keptSegments(fs[0], fs[1], P);
      if (kept) {
        for (const k of kept) { const o = k * 3; out.push(P[o], P[o + 1], P[o + 2], P[o + 3], P[o + 4], P[o + 5]); }
        continue;
      }
    } else if (!shown(fs, mesh, meshFace, P)) {
      continue;
    }
    for (let k = 0; k + 5 < P.length; k += 3) out.push(P[k], P[k + 1], P[k + 2], P[k + 3], P[k + 4], P[k + 5]);
  }
  return Float32Array.from(out);
}

function fitCircleFromPolyline(pts: Float64Array): { center: [number, number, number]; radius: number; closed: boolean } | null {
  const n = Math.floor(pts.length / 3);
  if (n < 4) return null;
  const get = (i: number): [number, number, number] => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]];
  const p0 = get(0), pLast = get(n - 1);
  const closed = dist3(p0, pLast) <= 1e-3;
  const i1 = Math.floor(n / 3), i2 = Math.floor((2 * n) / 3);
  if (i1 <= 0 || i2 <= i1 || i2 >= n) return null;
  const a = p0, b = get(i1), c = get(i2);
  const ab: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac: [number, number, number] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cr = cross3(ab, ac);
  const crLen2 = dot3(cr, cr);
  if (!(crLen2 > 1e-12)) return null;
  const ab2 = dot3(ab, ab), ac2 = dot3(ac, ac);
  const c1 = cross3(cr, ab), c2 = cross3(ac, cr);
  const center: [number, number, number] = [
    a[0] + (ac2 * c1[0] + ab2 * c2[0]) / (2 * crLen2),
    a[1] + (ac2 * c1[1] + ab2 * c2[1]) / (2 * crLen2),
    a[2] + (ac2 * c1[2] + ab2 * c2[2]) / (2 * crLen2),
  ];
  const radius = dist3(center, a);
  if (!(Number.isFinite(radius) && radius > 1e-4)) return null;
  const planeN = unit(cr);
  const tol = Math.max(2e-3, radius * 2e-3);
  for (let i = 0; i < n; i++) {
    const p = get(i);
    if (Math.abs(dist3(p, center) - radius) > tol) return null;
    if (Math.abs(dot3([p[0] - center[0], p[1] - center[1], p[2] - center[2]], planeN)) > tol) return null;
  }
  return { center, radius, closed };
}

function polylineMetrics(
  pts: Float64Array | undefined,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): {
  length: number;
  midpoint: [number, number, number];
  midTangent: [number, number, number];
  startTangent: [number, number, number];
  endTangent: [number, number, number];
  bounds: Bounds3;
} {
  if (!pts || pts.length < 6) {
    const dir = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    return {
      length: dist3(a, b),
      midpoint: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
      midTangent: dir,
      startTangent: dir,
      endTangent: dir,
      bounds: {
        min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
        max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
      },
    };
  }
  const n = Math.floor(pts.length / 3);
  let len = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    if (i > 0) len += Math.hypot(x - pts[(i - 1) * 3], y - pts[(i - 1) * 3 + 1], z - pts[(i - 1) * 3 + 2]);
  }
  const midIdx = Math.floor(n / 2);
  let midpoint: [number, number, number] = n <= 2
    ? [(pts[0] + pts[(n - 1) * 3]) / 2, (pts[1] + pts[(n - 1) * 3 + 1]) / 2, (pts[2] + pts[(n - 1) * 3 + 2]) / 2]
    : [pts[midIdx * 3], pts[midIdx * 3 + 1], pts[midIdx * 3 + 2]];
  if (n > 2 && len > 1e-12) {
    const half = len * 0.5;
    let acc = 0;
    for (let i = 1; i < n; i++) {
      const seg = Math.hypot(pts[i * 3] - pts[(i - 1) * 3], pts[i * 3 + 1] - pts[(i - 1) * 3 + 1], pts[i * 3 + 2] - pts[(i - 1) * 3 + 2]);
      if (acc + seg >= half && seg > 1e-12) {
        const t = (half - acc) / seg;
        midpoint = [
          pts[(i - 1) * 3] + (pts[i * 3] - pts[(i - 1) * 3]) * t,
          pts[(i - 1) * 3 + 1] + (pts[i * 3 + 1] - pts[(i - 1) * 3 + 1]) * t,
          pts[(i - 1) * 3 + 2] + (pts[i * 3 + 2] - pts[(i - 1) * 3 + 2]) * t,
        ];
        break;
      }
      acc += seg;
    }
  }
  const prevIdx = Math.max(0, midIdx - 1), nextIdx = Math.min(n - 1, midIdx + 1);
  let midTangent = unit([pts[nextIdx * 3] - pts[prevIdx * 3], pts[nextIdx * 3 + 1] - pts[prevIdx * 3 + 1], pts[nextIdx * 3 + 2] - pts[prevIdx * 3 + 2]]);
  let startTangent = unit([pts[3] - pts[0], pts[4] - pts[1], pts[5] - pts[2]]);
  let endTangent = unit([pts[(n - 1) * 3] - pts[(n - 2) * 3], pts[(n - 1) * 3 + 1] - pts[(n - 2) * 3 + 1], pts[(n - 1) * 3 + 2] - pts[(n - 2) * 3 + 2]]);
  // Ensure polyline tangent orientation aligns with edge forward direction a -> b (for open edges)
  const abDist = dist3(a, b);
  if (abDist > 1e-6) {
    const d0a = Math.hypot(pts[0] - a[0], pts[1] - a[1], pts[2] - a[2]);
    const d0b = Math.hypot(pts[0] - b[0], pts[1] - b[1], pts[2] - b[2]);
    if (d0b + 1e-6 < d0a) {
      midTangent = [-midTangent[0], -midTangent[1], -midTangent[2]];
      const oldStart = startTangent;
      startTangent = [-endTangent[0], -endTangent[1], -endTangent[2]];
      endTangent = [-oldStart[0], -oldStart[1], -oldStart[2]];
    }
  }
  return {
    length: len,
    midpoint,
    midTangent,
    startTangent,
    endTangent,
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
  };
}

function faceTriangleAreaAndBounds(mesh: BrepMesh, mf: BrepMeshFace): { area: number; bounds: Bounds3 } {
  const P = mesh.positions, I = mesh.indices;
  let area = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let v = mf.vertexOffset; v < mf.vertexOffset + mf.vertexCount; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  for (let t = mf.indexOffset; t + 2 < mf.indexOffset + mf.indexCount; t += 3) {
    const o0 = I[t] * 3, o1 = I[t + 1] * 3, o2 = I[t + 2] * 3;
    const ux = P[o1] - P[o0], uy = P[o1 + 1] - P[o0 + 1], uz = P[o1 + 2] - P[o0 + 2];
    const vx = P[o2] - P[o0], vy = P[o2 + 1] - P[o0 + 1], vz = P[o2 + 2] - P[o0 + 2];
    area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  const bounds: Bounds3 = minX <= maxX
    ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
    : { min: [0, 0, 0], max: [0, 0, 0] };
  return { area, bounds };
}

export function brepSelection(brep: Brep, mesh: BrepMesh): BodyQuery {
  const faceName = new Map(brep.faces.map(f => [f.id, f.name ?? f.id]));
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const vertex = new Map(brep.vertices.map(v => [v.id, v.point]));
  const faceUses = usesOf(brep);

  // Map edgeId -> coedges with face & loop kind for exact dihedral convexity & outer/inner loop classification
  const coedgesByEdge = new Map<string, { faceId: string; sense: 'forward' | 'reversed'; loopKind: 'outer' | 'inner' }[]>();
  for (const c of brep.coedges) {
    const loop = loopById.get(c.loop);
    if (!loop) continue;
    const list = coedgesByEdge.get(c.edge);
    const rec = { faceId: loop.face, sense: c.sense, loopKind: loop.kind };
    if (list) list.push(rec); else coedgesByEdge.set(c.edge, [rec]);
  }

  const edges: EdgeInfo[] = [];
  const smoothEdges: EdgeInfo[] = [];
  const edgesOfFace = new Map<string, number[]>();
  const outerEdgesOfFace = new Map<string, number[]>();
  const innerEdgesOfFace = new Map<string, number[]>();
  const meshFace = new Map(mesh.faces.map(f => [f.faceId, f]));
  const meshEdge = new Map(mesh.edges.map(e => [e.edgeId, e.points]));
  const facetCrease = createFacetCreaseFilter(mesh, meshFace, faceUses);

  for (const e of brep.edges) {
    const uses = faceUses.get(e.id) ?? [];
    if (uses.length === 0) continue;
    if (uses.length === 2 && uses[0] === uses[1]) continue; // skip self-seam edge on same face
    if (uses.length > 2) continue;

    const isBoundary = uses.length === 1;
    const fa = meshFace.get(uses[0]);
    const fb = uses.length === 2 ? meshFace.get(uses[1]) : undefined;
    const pts = meshEdge.get(e.id);

    let isSmoothHidden = false;
    if (!isBoundary) {
      if (facetCrease && fa?.kind === 'facet' && fb?.kind === 'facet' && pts) {
        const kept = facetCrease.keptSegments(uses[0], uses[1], pts);
        if (kept && kept.length === 0) isSmoothHidden = true;
      } else if (!shown(uses, mesh, meshFace, pts)) {
        isSmoothHidden = true;
      }
    }

    const a = vertex.get(e.vertices[0])!, b = vertex.get(e.vertices[1])!;
    const straight = e.curve.degree === 1 && e.curve.controlPoints.length === 2;
    const metrics = polylineMetrics(pts, a, b);
    const dir = straight ? unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]) : metrics.midTangent;
    const axis = straight ? (['x', 'y', 'z'] as const).find((_, idx) => Math.abs(Math.abs(dir[idx]) - 1) < AXIS_TOL) ?? null : null;

    let curveKind: EdgeCurveKind = straight ? 'line' : 'curve';
    let radius: number | undefined;
    let center: [number, number, number] | undefined;
    if (!straight && pts) {
      const circle = fitCircleFromPolyline(pts);
      if (circle) {
        curveKind = circle.closed ? 'circle' : 'arc';
        radius = circle.radius;
        center = circle.center;
      }
    }

    // Exact 3D dihedral convexity classification
    let convexity: EdgeConvexity = isBoundary ? 'boundary' : (isSmoothHidden ? 'smooth' : 'convex');
    let dihedralAngleDeg: number | undefined;
    if (!isBoundary) {
      const na = (fa ? normalAt(mesh, fa, metrics.midpoint[0], metrics.midpoint[1], metrics.midpoint[2]) : null)
        ?? analyticNormalAt(faceById.get(uses[0]), metrics.midpoint);
      const nb = (fb ? normalAt(mesh, fb, metrics.midpoint[0], metrics.midpoint[1], metrics.midpoint[2]) : null)
        ?? analyticNormalAt(faceById.get(uses[1]), metrics.midpoint);
      if (na && nb) {
        const cosA = Math.max(-1, Math.min(1, dot3(na, nb)));
        dihedralAngleDeg = (Math.acos(cosA) * 180) / Math.PI;
        if (cosA > TANGENT_COS || isSmoothHidden) {
          convexity = 'smooth';
        } else {
          const ceList = coedgesByEdge.get(e.id) ?? [];
          const ceA = ceList.find(c => c.faceId === uses[0]);
          // For closed periodic curves (a === b), verify forward tangent from NURBS control points at t=0
          let tForward = metrics.midTangent;
          if (!straight && dist3(a, b) <= 1e-6 && pts && pts.length >= 6 && e.curve.controlPoints.length >= 2) {
            const cp0 = e.curve.controlPoints[0], cp1 = e.curve.controlPoints[1];
            const cDir = unit([cp1[0] - cp0[0], cp1[1] - cp0[1], cp1[2] - cp0[2]]);
            const pDir = unit([pts[3] - pts[0], pts[4] - pts[1], pts[5] - pts[2]]);
            if (dot3(cDir, pDir) < 0) tForward = [-tForward[0], -tForward[1], -tForward[2]];
          }
          const senseSign = ceA?.sense === 'reversed' ? -1 : 1;
          const tA: [number, number, number] = [
            tForward[0] * senseSign,
            tForward[1] * senseSign,
            tForward[2] * senseSign,
          ];
          const inA = cross3(na, tA);
          const sign = dot3(nb, inA);
          convexity = sign > 1e-5 ? 'concave' : sign < -1e-5 ? 'convex' : 'smooth';
        }
      }
    }

    const name = e.name ?? e.id;
    const face0 = faceName.get(uses[0])!;
    const face1 = uses.length === 2 ? faceName.get(uses[1])! : '';
    const record: EdgeInfo = {
      names: [name],
      straight,
      axis,
      a: [a[0], a[1], a[2]],
      b: [b[0], b[1], b[2]],
      faces: [face0, face1],
      curveKind,
      length: metrics.length,
      midpoint: metrics.midpoint,
      direction: dir,
      startTangent: metrics.startTangent,
      endTangent: metrics.endTangent,
      ...(radius !== undefined ? { radius } : {}),
      ...(center !== undefined ? { center } : {}),
      convexity,
      ...(dihedralAngleDeg !== undefined ? { dihedralAngleDeg } : {}),
      boundary: isBoundary,
      ...(inferFeatureId(name) ?? inferFeatureId(face0) ? { featureId: inferFeatureId(name) ?? inferFeatureId(face0) } : {}),
      bounds: metrics.bounds,
    };

    if (isSmoothHidden) {
      smoothEdges.push(record);
      continue;
    }

    const k = edges.length;
    edges.push(record);
    const ceList = coedgesByEdge.get(e.id) ?? [];
    for (const fId of uses) {
      const l = edgesOfFace.get(fId); if (l) l.push(k); else edgesOfFace.set(fId, [k]);
      const ce = ceList.find(c => c.faceId === fId);
      const targetMap = ce?.loopKind === 'inner' ? innerEdgesOfFace : outerEdgesOfFace;
      const list = targetMap.get(fId);
      if (list) list.push(k); else targetMap.set(fId, [k]);
    }
  }

  const P = mesh.positions, N = mesh.normals;
  const faces: FaceInfo[] = mesh.faces.map(f => {
    const v0 = f.vertexOffset * 3, centroid: [number, number, number] = [0, 0, 0];
    for (let v = f.vertexOffset; v < f.vertexOffset + f.vertexCount; v++) {
      centroid[0] += P[v * 3]; centroid[1] += P[v * 3 + 1]; centroid[2] += P[v * 3 + 2];
    }
    const n = Math.max(1, f.vertexCount);
    let kind: FaceInfo['kind'] = f.kind === 'planar' ? 'plane' : 'curved';
    let normal: Vec3 = kind === 'plane' ? unit([N[v0], N[v0 + 1], N[v0 + 2]]) : [0, 0, 0];
    const native = faceById.get(f.faceId);
    let surfaceKind: FaceSurfaceKind = f.kind === 'facet' ? 'facet' : (kind === 'plane' ? 'plane' : 'nurbs');
    let radius: number | undefined;
    let majorRadius: number | undefined;
    let axis: Vec3 | undefined;
    let origin: Vec3 | undefined;
    let concave: boolean | undefined;

    if (native?.analytic) {
      const a = native.analytic;
      surfaceKind = a.kind;
      if (a.kind === 'plane') {
        kind = 'plane';
        normal = unit(a.normal);
        origin = [a.origin[0], a.origin[1], a.origin[2]];
      } else if (a.kind === 'cylinder') {
        radius = a.radius;
        axis = unit(a.axis);
        origin = [a.origin[0], a.origin[1], a.origin[2]];
        concave = a.outward < 0;
      } else if (a.kind === 'cone') {
        radius = a.radius;
        axis = unit(a.axis);
        origin = [a.origin[0], a.origin[1], a.origin[2]];
        concave = a.outward < 0;
      } else if (a.kind === 'sphere') {
        radius = a.radius;
        origin = [a.center[0], a.center[1], a.center[2]];
        concave = a.outward < 0;
      } else if (a.kind === 'torus') {
        radius = a.minorRadius;
        majorRadius = a.majorRadius;
        axis = unit(a.axis);
        origin = [a.center[0], a.center[1], a.center[2]];
        concave = a.outward < 0;
      }
    } else if (native && kind !== 'plane') {
      try {
        const scaleMM = native.surface.kind === 'surface' ? Math.max(1, geometryScaleMM(...native.surface.controlPoints)) : 1;
        const g = readFaceGeometry(native, scaleMM);
        if (g.kind === 'plane') { kind = 'plane'; surfaceKind = 'plane'; normal = unit(g.n); origin = [g.o[0], g.o[1], g.o[2]]; }
        else if (g.kind === 'cylinder') { surfaceKind = 'cylinder'; radius = g.r; axis = unit(g.a); origin = [g.c[0], g.c[1], g.c[2]]; concave = g.out < 0; }
      } catch { /* general or invalid surface stays curved */ }
    }

    const { area, bounds } = faceTriangleAreaAndBounds(mesh, f);
    const name = faceName.get(f.faceId) ?? f.faceId;
    const outerEdges = outerEdgesOfFace.get(f.faceId) ?? [];
    const innerEdges = innerEdgesOfFace.get(f.faceId) ?? [];
    const hasHoles = (native ? native.loops.length > 1 : false) || innerEdges.length > 0;
    const fId = inferFeatureId(name);

    return {
      name,
      kind,
      normal,
      centroid: [centroid[0] / n, centroid[1] / n, centroid[2] / n],
      area,
      edges: edgesOfFace.get(f.faceId) ?? [],
      surfaceKind,
      ...(radius !== undefined ? { radius } : {}),
      ...(majorRadius !== undefined ? { majorRadius } : {}),
      ...(axis !== undefined ? { axis } : {}),
      ...(origin !== undefined ? { origin } : {}),
      ...(concave !== undefined ? { concave } : {}),
      hasHoles,
      ...(fId ? { featureId: fId } : {}),
      outerEdges,
      innerEdges,
      bounds,
    };
  });
  return new BodyQuery(edges, faces, smoothEdges);
}

/** Standalone declarative body query over a raw `Brep` (tessellating lazily if `mesh` is omitted). */
export function selectBody(brep: Brep, mesh?: BrepMesh): BodyQuery {
  return brepSelection(brep, mesh ?? tessellateBrep(brep));
}

/** Standalone declarative face query over a raw `Brep`. */
export function selectFaces(brep: Brep, mesh?: BrepMesh): FaceQuery {
  return selectBody(brep, mesh).faces();
}

/** Standalone declarative edge query over a raw `Brep`. */
export function selectEdges(brep: Brep, mesh?: BrepMesh): EdgeQuery {
  return selectBody(brep, mesh).edges();
}
