/**
 * Zero-boilerplate, zero-hard-runtime-dependency Three.js & React Three Fiber (R3F) CAD Bridge.
 *
 * Converts any `@barocss/cad` `Brep`, `CadPartOutput`, `CadPartDocument`, or fluent `Part` into:
 * - Three.js-ready typed solid buffers (`positions`, `normals`, `indices`) with per-B-Rep-face
 *   multi-material `groups` carrying persistent B-Rep face names & analytic metadata.
 * - Crisp B-Rep model edge `LineSegments` buffers (`edgePositions`, `edgeRanges`) — real CAD
 *   boundary & feature edges, never noisy triangle wireframes.
 * - 1-call `buildThreeCadGroup(THREE, ...)` / leak-free in-place `updateThreeCadGroup(...)` /
 *   idempotent `disposeThreeCadGroup(...)` lifecycle helpers.
 * - O(log N) exact B-Rep Raycaster picking (`resolveThreeFaceHit`, `resolveThreeEdgeHit`) and
 *   zero-allocation face highlighting (`highlightThreeFace`).
 * - Framework-agnostic React Three Fiber binding (`createR3fCadBinding`) requiring zero hard
 *   `react`, `three`, or `@react-three/fiber` runtime dependencies.
 */
import {
  evaluateCadPart,
  tessellateBrep,
  type Brep,
  type BrepMesh,
  type CadPartDocument,
  type CadPartOutput,
} from '@barocss/cad';
import {
  selectBody,
  type EdgeConvexity,
  type EdgeCurveKind,
  type EdgeInfo,
  type FaceInfo,
  type FaceSurfaceKind,
} from '@barocss/cad/api';

// ── Structural Three.js & R3F Interfaces (zero runtime 'three'/'react' import) ──

export interface ThreeVector3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface ThreeColorLike {
  set(value: number | string): unknown;
}

export interface ThreeBufferAttributeLike {
  readonly array: ArrayLike<number>;
  readonly itemSize: number;
  readonly count?: number;
  needsUpdate?: boolean;
}

export interface ThreeGeometryGroupLike {
  start: number;
  count: number;
  materialIndex?: number;
}

export interface ThreeBufferGeometryLike {
  groups: ThreeGeometryGroupLike[];
  setAttribute(name: string, attribute: ThreeBufferAttributeLike): unknown;
  setIndex(index: ThreeBufferAttributeLike | readonly number[] | null): unknown;
  clearGroups(): void;
  addGroup(start: number, count: number, materialIndex?: number): void;
  computeBoundingBox?(): void;
  computeBoundingSphere?(): void;
  dispose(): void;
}

export interface ThreeMaterialLike {
  color?: ThreeColorLike;
  emissive?: ThreeColorLike;
  metalness?: number;
  roughness?: number;
  opacity?: number;
  transparent?: boolean;
  polygonOffset?: boolean;
  polygonOffsetFactor?: number;
  polygonOffsetUnits?: number;
  needsUpdate?: boolean;
  dispose(): void;
}

export interface ThreeObject3DLike {
  name: string;
  userData: Record<string, unknown>;
  parent?: ThreeObject3DLike | null;
  castShadow?: boolean;
  receiveShadow?: boolean;
  removeFromParent?(): unknown;
}

export interface ThreeMeshLike extends ThreeObject3DLike {
  geometry: ThreeBufferGeometryLike;
  material: ThreeMaterialLike | ThreeMaterialLike[];
}

export interface ThreeLineSegmentsLike extends ThreeObject3DLike {
  geometry: ThreeBufferGeometryLike;
  material: ThreeMaterialLike | ThreeMaterialLike[];
}

export interface ThreeGroupLike extends ThreeObject3DLike {
  readonly children: ThreeObject3DLike[];
  add(...objects: ThreeObject3DLike[]): unknown;
  remove?(...objects: ThreeObject3DLike[]): unknown;
  clear?(): unknown;
}

export interface ThreeIntersectionLike {
  readonly faceIndex?: number | null;
  readonly index?: number | null;
  readonly distance?: number;
  readonly point?: ThreeVector3Like | readonly [number, number, number];
  readonly object?: unknown;
}

export interface R3fPointerEventLike extends ThreeIntersectionLike {
  stopPropagation?(): void;
}

export interface ThreeNamespaceLike {
  readonly Group: new () => ThreeGroupLike;
  readonly Mesh: new (
    geometry: ThreeBufferGeometryLike,
    material: ThreeMaterialLike | ThreeMaterialLike[],
  ) => ThreeMeshLike;
  readonly LineSegments: new (
    geometry: ThreeBufferGeometryLike,
    material: ThreeMaterialLike,
  ) => ThreeLineSegmentsLike;
  readonly BufferGeometry: new () => ThreeBufferGeometryLike;
  readonly BufferAttribute: new (
    array: ArrayLike<number>,
    itemSize: number,
  ) => ThreeBufferAttributeLike;
  readonly Float32BufferAttribute?: new (
    array: ArrayLike<number>,
    itemSize: number,
  ) => ThreeBufferAttributeLike;
  readonly MeshStandardMaterial: new (params?: Record<string, unknown>) => ThreeMaterialLike;
  readonly LineBasicMaterial: new (params?: Record<string, unknown>) => ThreeMaterialLike;
}

// ── Public Data Types ──

export type ThreeCadInput =
  | Brep
  | CadPartOutput
  | CadPartDocument
  | { readonly brep: Brep }
  | { readonly doc: CadPartDocument };

export type ThreeCadUpAxis = 'z' | 'y';

export interface ThreeCadMeshOptions {
  /** Curved edge/surface tessellation density per quarter-turn (default `12`). */
  readonly segmentsPerQuarter?: number;
  /** Coordinate scale factor applied to mm coordinates (default `1`; pass `0.001` for metres). */
  readonly scale?: number;
  /** Target scene up axis: `'z'` preserves CAD Z-up (default), `'y'` maps `(x, y, z) → (x, z, -y)`. */
  readonly upAxis?: ThreeCadUpAxis;
  /** Optional body id when passing a multi-body `CadPartDocument` or `Part`. */
  readonly bodyId?: string;
}

export interface ThreeCadFaceGroup {
  /** Start offset into `indices` (for `BufferGeometry.addGroup`). */
  readonly start: number;
  /** Number of indices in this face (for `BufferGeometry.addGroup`). */
  readonly count: number;
  /** Default material slot index (`0` = base material; `1` = highlight material). */
  readonly materialIndex: number;
  /** Zero-based B-Rep face index in `groups`. */
  readonly faceIndex: number;
  /** Persistent topological B-Rep face name (e.g. `extrude1.top`, `fillet1.0`). */
  readonly faceName: string;
  /** Coarse face family (`'plane' | 'curved'`). */
  readonly kind: 'plane' | 'curved';
  /** Specific analytic/NURBS surface kind (`'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'nurbs' | 'facet'`). */
  readonly surfaceKind: FaceSurfaceKind;
  /** Outward unit normal in output coordinate space. */
  readonly normal: readonly [number, number, number];
  /** Face centroid in output coordinate space. */
  readonly centroid: readonly [number, number, number];
  /** Exact face surface area in mm². */
  readonly area: number;
  /** Analytic radius in mm when cylindrical, spherical, conical, or toroidal. */
  readonly radius?: number;
  /** True for internal concave curved faces (e.g. bores / pockets). */
  readonly concave?: boolean;
  /** Originating feature id when inferable from persistent face name. */
  readonly featureId?: string;
  /** Zero-based starting triangle index (`start / 3`). */
  readonly triangleStart: number;
  /** Number of triangles belonging to this B-Rep face (`count / 3`). */
  readonly triangleCount: number;
}

export interface ThreeCadEdgeRange {
  /** Zero-based B-Rep edge index in `edgeRanges`. */
  readonly edgeIndex: number;
  /** Persistent topological B-Rep edge name. */
  readonly edgeName: string;
  /** Starting vertex index into `edgePositions` (`segmentStart * 2`). */
  readonly vertexStart: number;
  /** Number of vertices in `edgePositions` (`segmentCount * 2`). */
  readonly vertexCount: number;
  /** Starting line segment index (`vertexStart / 2`). */
  readonly segmentStart: number;
  /** Number of line segments belonging to this B-Rep edge. */
  readonly segmentCount: number;
  /** True when the B-Rep edge is a straight line segment. */
  readonly straight: boolean;
  /** Specific curve family (`'line' | 'circle' | 'arc' | 'curve'`). */
  readonly curveKind: EdgeCurveKind;
  /** Total B-Rep edge arc length in mm. */
  readonly length: number;
  /** Analytic radius in mm for circular/arc edges. */
  readonly radius?: number;
  /** Dihedral convexity classification (`'convex' | 'concave' | 'smooth' | 'boundary'`). */
  readonly convexity?: EdgeConvexity;
  /** Adjacent B-Rep face names meeting at this edge. */
  readonly faces: readonly [string, string];
}

export interface ThreeCadBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface ThreeCadMeshData {
  /** Interleaved XYZ solid vertex positions (`Float32Array`, 3 floats per vertex). */
  readonly positions: Float32Array;
  /** Interleaved unit vertex normals (`Float32Array`, 3 floats per vertex). */
  readonly normals: Float32Array;
  /** Triangle index buffer (`Uint32Array`, 3 indices per triangle). */
  readonly indices: Uint32Array;
  /** Per-B-Rep-face draw groups sorted by `start` / `triangleStart`. */
  readonly groups: readonly ThreeCadFaceGroup[];
  /** Crisp B-Rep model edge `LineSegments` vertex pairs (`Float32Array`, 6 floats per segment). */
  readonly edgePositions: Float32Array;
  /** Per-B-Rep-edge ranges into `edgePositions` sorted by `vertexStart`. */
  readonly edgeRanges: readonly ThreeCadEdgeRange[];
  /** Axis-aligned bounding box in output coordinate space. */
  readonly bounds: ThreeCadBounds;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly edgeSegmentCount: number;
  readonly scale: number;
  readonly upAxis: ThreeCadUpAxis;
}

export interface ThreeCadGroupOptions extends ThreeCadMeshOptions {
  /** Group root name (default `'BaroCadPart'`). */
  readonly name?: string;
  /** Base solid PBR color (default `0x9eb4cc`). */
  readonly color?: number | string;
  /** Base solid PBR metalness (default `0.35`). */
  readonly metalness?: number;
  /** Base solid PBR roughness (default `0.42`). */
  readonly roughness?: number;
  /** Highlighted face PBR color (default `0xf59e0b`). */
  readonly highlightColor?: number | string;
  /** Highlighted face PBR emissive tint (default `0x6b2e05`). */
  readonly highlightEmissive?: number | string;
  /** Highlighted face opacity (default `1`). */
  readonly highlightOpacity?: number;
  /** Crisp B-Rep edge line color (default `0x1e293b`). */
  readonly edgeColor?: number | string;
  /** Include crisp B-Rep edge `LineSegments` overlay (default `true`). */
  readonly showEdges?: boolean;
  /** Enable polygon offset on solid material to prevent z-fighting with CAD edge lines (default `true`). */
  readonly polygonOffset?: boolean;
  /** Shadow casting flag on solid mesh (default `true`). */
  readonly castShadow?: boolean;
  /** Shadow receiving flag on solid mesh (default `true`). */
  readonly receiveShadow?: boolean;
}

export interface ThreeCadHighlightOptions {
  /** Override highlight material color. */
  readonly color?: number | string;
  /** Override highlight material emissive color. */
  readonly emissive?: number | string;
  /** Override highlight material opacity (`< 1` enables `transparent = true`). */
  readonly opacity?: number;
}

export interface ThreeCadFacePick {
  readonly faceName: string;
  readonly faceIndex: number;
  readonly kind: 'plane' | 'curved';
  readonly surfaceKind: FaceSurfaceKind;
  readonly normal: readonly [number, number, number];
  readonly centroid: readonly [number, number, number];
  readonly area: number;
  readonly radius?: number;
  readonly concave?: boolean;
  readonly featureId?: string;
  readonly triangleIndex: number;
  readonly point?: readonly [number, number, number];
  readonly distance?: number;
}

export interface ThreeCadEdgePick {
  readonly edgeName: string;
  readonly edgeIndex: number;
  readonly straight: boolean;
  readonly curveKind: EdgeCurveKind;
  readonly length: number;
  readonly radius?: number;
  readonly convexity?: EdgeConvexity;
  readonly faces: readonly [string, string];
  readonly segmentIndex: number;
  readonly point?: readonly [number, number, number];
  readonly distance?: number;
}

export interface ThreeCadGroupUserData {
  readonly kind: 'barocss-cad-three-group';
  meshData: ThreeCadMeshData;
  readonly solidMesh: ThreeMeshLike;
  edgeLines: ThreeLineSegmentsLike | null;
  readonly baseMaterial: ThreeMaterialLike;
  readonly highlightMaterial: ThreeMaterialLike;
  edgeMaterial: ThreeMaterialLike | null;
  highlightedFaceName: string | null;
  version: number;
  disposed: boolean;
  options: ResolvedGroupStyleOptions;
}

export interface R3fAttributeDescriptor {
  readonly array: Float32Array | Uint32Array;
  readonly itemSize: number;
  readonly count: number;
}

export interface R3fSolidGeometryDescriptor {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly groups: readonly ThreeCadFaceGroup[];
  readonly attributes: {
    readonly position: R3fAttributeDescriptor;
    readonly normal: R3fAttributeDescriptor;
  };
  readonly index: R3fAttributeDescriptor;
}

export interface R3fEdgeGeometryDescriptor {
  readonly positions: Float32Array;
  readonly ranges: readonly ThreeCadEdgeRange[];
  readonly attributes: {
    readonly position: R3fAttributeDescriptor;
  };
}

export interface R3fCadMaterialDescriptors {
  readonly base: {
    readonly color: number | string;
    readonly metalness: number;
    readonly roughness: number;
    readonly polygonOffset: boolean;
    readonly polygonOffsetFactor: number;
    readonly polygonOffsetUnits: number;
  };
  readonly highlight: {
    readonly color: number | string;
    readonly emissive: number | string;
    readonly metalness: number;
    readonly roughness: number;
    readonly opacity: number;
    readonly transparent: boolean;
    readonly polygonOffset: boolean;
    readonly polygonOffsetFactor: number;
    readonly polygonOffsetUnits: number;
  };
  readonly edge: {
    readonly color: number | string;
  };
}

export interface R3fFacePointerHandlerOptions {
  readonly onHover?: (pick: ThreeCadFacePick | null, event?: R3fPointerEventLike) => void;
  readonly onSelect?: (pick: ThreeCadFacePick | null, event: R3fPointerEventLike) => void;
  readonly stopPropagation?: boolean;
}

export interface R3fEdgePointerHandlerOptions {
  readonly onHover?: (pick: ThreeCadEdgePick | null, event?: R3fPointerEventLike) => void;
  readonly onSelect?: (pick: ThreeCadEdgePick | null, event: R3fPointerEventLike) => void;
  readonly stopPropagation?: boolean;
}

export interface R3fPointerHandlers {
  readonly onPointerMove: (event: R3fPointerEventLike) => void;
  readonly onPointerOut: (event?: R3fPointerEventLike) => void;
  readonly onClick: (event: R3fPointerEventLike) => void;
}

export interface R3fCadBinding {
  readonly meshData: ThreeCadMeshData;
  readonly solidGeometry: R3fSolidGeometryDescriptor;
  readonly edgeGeometry: R3fEdgeGeometryDescriptor;
  readonly materials: R3fCadMaterialDescriptors;
  /** Populate an R3F `<bufferGeometry>` instance with solid positions, normals, indices, and B-Rep face groups. */
  applySolidGeometry(
    geometry: ThreeBufferGeometryLike,
    THREE?: Pick<ThreeNamespaceLike, 'BufferAttribute' | 'Float32BufferAttribute'>,
    highlightedFaceName?: string | null,
  ): void;
  /** Populate an R3F `<bufferGeometry>` instance with crisp B-Rep edge `LineSegments` positions. */
  applyEdgeGeometry(
    geometry: ThreeBufferGeometryLike,
    THREE?: Pick<ThreeNamespaceLike, 'BufferAttribute' | 'Float32BufferAttribute'>,
  ): void;
  /** Update face highlight material slots in place on an R3F solid `<bufferGeometry>`. */
  setHighlightedFace(geometry: ThreeBufferGeometryLike, faceName: string | null): boolean;
  /** Resolve an R3F pointer event or Three.js Raycaster hit into exact B-Rep face metadata. */
  pickFace(event: R3fPointerEventLike | ThreeIntersectionLike | null | undefined): ThreeCadFacePick | null;
  /** Resolve an R3F pointer event or Three.js Raycaster hit into exact B-Rep edge metadata. */
  pickEdge(event: R3fPointerEventLike | ThreeIntersectionLike | null | undefined): ThreeCadEdgePick | null;
  /** Create ready-to-spread `<mesh {...handlers}>` R3F event handlers with B-Rep face picking & hover deduplication. */
  createFacePointerHandlers(options?: R3fFacePointerHandlerOptions): R3fPointerHandlers;
  /** Create ready-to-spread `<lineSegments {...handlers}>` R3F event handlers with B-Rep edge picking & hover deduplication. */
  createEdgePointerHandlers(options?: R3fEdgePointerHandlerOptions): R3fPointerHandlers;
}

// ── Frozen Module-Level Defaults ──

interface ResolvedGroupStyleOptions {
  readonly name: string;
  readonly color: number | string;
  readonly metalness: number;
  readonly roughness: number;
  readonly highlightColor: number | string;
  readonly highlightEmissive: number | string;
  readonly highlightOpacity: number;
  readonly edgeColor: number | string;
  readonly showEdges: boolean;
  readonly polygonOffset: boolean;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  readonly segmentsPerQuarter: number;
  readonly scale: number;
  readonly upAxis: ThreeCadUpAxis;
  readonly bodyId?: string;
}

export const THREE_CAD_DEFAULTS = Object.freeze({
  name: 'BaroCadPart',
  segmentsPerQuarter: 12,
  scale: 1,
  upAxis: 'z' as ThreeCadUpAxis,
  color: 0x9eb4cc,
  metalness: 0.35,
  roughness: 0.42,
  highlightColor: 0xf59e0b,
  highlightEmissive: 0x6b2e05,
  highlightOpacity: 1,
  edgeColor: 0x1e293b,
  showEdges: true,
  polygonOffset: true,
  polygonOffsetFactor: 1,
  polygonOffsetUnits: 1,
  castShadow: true,
  receiveShadow: true,
});

const DEFAULT_NORMAL: readonly [number, number, number] = Object.freeze([0, 0, 1]);
const DEFAULT_NORMAL_Y_UP: readonly [number, number, number] = Object.freeze([0, 1, 0]);
const DEFAULT_ORIGIN: readonly [number, number, number] = Object.freeze([0, 0, 0]);
const DEFAULT_EDGE_FACES: readonly [string, string] = Object.freeze(['', '']);

// ── Internal Helpers ──

function isBrep(value: unknown): value is Brep {
  return (
    typeof value === 'object' &&
    value !== null &&
    'bodies' in value &&
    'faces' in value &&
    'edges' in value &&
    Array.isArray((value as Brep).bodies) &&
    Array.isArray((value as Brep).faces)
  );
}

function isCadPartDocument(value: unknown): value is CadPartDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    'features' in value &&
    Array.isArray((value as CadPartDocument).features)
  );
}

function resolveBrep(input: ThreeCadInput, bodyId?: string): Brep {
  if (isBrep(input)) return input;
  if (typeof input === 'object' && input !== null) {
    if ('brep' in input && isBrep(input.brep)) {
      return input.brep;
    }
    const doc =
      'doc' in input && isCadPartDocument(input.doc)
        ? input.doc
        : isCadPartDocument(input)
          ? input
          : null;
    if (doc) {
      const evalResult = evaluateCadPart(doc);
      const outputs = evalResult.outputs;
      if (outputs.length === 0) {
        throw new RangeError('Three CAD bridge: part document produced no solid bodies');
      }
      if (bodyId !== undefined) {
        const matched = outputs.find((o) => o.id === bodyId);
        if (!matched) {
          throw new RangeError(
            `Three CAD bridge: body "${bodyId}" not found (available: ${outputs.map((o) => o.id).join(', ')})`,
          );
        }
        return matched.brep;
      }
      return outputs[outputs.length - 1].brep;
    }
  }
  throw new TypeError(
    'Three CAD bridge: expected a Brep, CadPartOutput, CadPartDocument, or Part instance',
  );
}

function mapVec3(
  x: number,
  y: number,
  z: number,
  scale: number,
  upAxis: ThreeCadUpAxis,
): readonly [number, number, number] {
  if (upAxis === 'y') {
    return [x * scale, z * scale, -y * scale];
  }
  return [x * scale, y * scale, z * scale];
}

function defaultNormalForAxis(upAxis: ThreeCadUpAxis): readonly [number, number, number] {
  return upAxis === 'y' ? DEFAULT_NORMAL_Y_UP : DEFAULT_NORMAL;
}

function mapNormal3(
  nx: number,
  ny: number,
  nz: number,
  upAxis: ThreeCadUpAxis,
): readonly [number, number, number] {
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
    return defaultNormalForAxis(upAxis);
  }
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len <= 1e-12) {
    return defaultNormalForAxis(upAxis);
  }
  const ix = nx / len;
  const iy = ny / len;
  const iz = nz / len;
  if (!Number.isFinite(ix) || !Number.isFinite(iy) || !Number.isFinite(iz)) {
    return defaultNormalForAxis(upAxis);
  }
  if (upAxis === 'y') {
    return [ix, iz, -iy];
  }
  return [ix, iy, iz];
}

function computePolylineStats(points: Float64Array): {
  readonly length: number;
  readonly straight: boolean;
} {
  const vertexCount = Math.floor(points.length / 3);
  if (vertexCount < 2) return { length: 0, straight: true };
  let length = 0;
  for (let i = 0; i < vertexCount - 1; i++) {
    const a = i * 3;
    const b = (i + 1) * 3;
    length += Math.hypot(
      points[b] - points[a],
      points[b + 1] - points[a + 1],
      points[b + 2] - points[a + 2],
    );
  }
  const end = (vertexCount - 1) * 3;
  const chord = Math.hypot(
    points[end] - points[0],
    points[end + 1] - points[1],
    points[end + 2] - points[2],
  );
  const straight = vertexCount === 2 || (length > 1e-9 && Math.abs(length - chord) <= 1e-4 * length);
  return { length, straight };
}

function computeFaceAreaFromTriangles(
  positions: Float64Array,
  indices: Uint32Array,
  indexOffset: number,
  indexCount: number,
): { readonly area: number; readonly centroid: readonly [number, number, number] } {
  let areaSum = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  const end = indexOffset + indexCount;
  for (let i = indexOffset; i + 2 < end; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;
    const ax = positions[i0];
    const ay = positions[i0 + 1];
    const az = positions[i0 + 2];
    const bx = positions[i1];
    const by = positions[i1 + 1];
    const bz = positions[i1 + 2];
    const dx = positions[i2];
    const dy = positions[i2 + 1];
    const dz = positions[i2 + 2];
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = dx - ax;
    const acy = dy - ay;
    const acz = dz - az;
    const crx = aby * acz - abz * acy;
    const cry = abz * acx - abx * acz;
    const crz = abx * acy - aby * acx;
    const triArea = 0.5 * Math.hypot(crx, cry, crz);
    if (Number.isFinite(triArea) && triArea > 0) {
      areaSum += triArea;
      cx += ((ax + bx + dx) / 3) * triArea;
      cy += ((ay + by + dy) / 3) * triArea;
      cz += ((az + bz + dz) / 3) * triArea;
    }
  }
  if (!Number.isFinite(areaSum) || areaSum <= 1e-12) return { area: 0, centroid: DEFAULT_ORIGIN };
  return { area: areaSum, centroid: [cx / areaSum, cy / areaSum, cz / areaSum] };
}

function readIntersectionPoint(
  point: ThreeIntersectionLike['point'],
): readonly [number, number, number] | undefined {
  if (!point) return undefined;
  if (Array.isArray(point) && point.length >= 3) {
    return [Number(point[0]), Number(point[1]), Number(point[2])];
  }
  if (typeof point === 'object' && 'x' in point && 'y' in point && 'z' in point) {
    return [point.x, point.y, point.z];
  }
  return undefined;
}

function readGroupUserData(group: ThreeGroupLike): ThreeCadGroupUserData | null {
  const raw = group.userData?.barocssCad;
  if (
    typeof raw === 'object' &&
    raw !== null &&
    (raw as { kind?: unknown }).kind === 'barocss-cad-three-group'
  ) {
    return raw as ThreeCadGroupUserData;
  }
  return null;
}

function resolveStyleOptions(
  options?: ThreeCadGroupOptions,
  previous?: ResolvedGroupStyleOptions,
): ResolvedGroupStyleOptions {
  return {
    name: options?.name ?? previous?.name ?? THREE_CAD_DEFAULTS.name,
    color: options?.color ?? previous?.color ?? THREE_CAD_DEFAULTS.color,
    metalness: options?.metalness ?? previous?.metalness ?? THREE_CAD_DEFAULTS.metalness,
    roughness: options?.roughness ?? previous?.roughness ?? THREE_CAD_DEFAULTS.roughness,
    highlightColor:
      options?.highlightColor ?? previous?.highlightColor ?? THREE_CAD_DEFAULTS.highlightColor,
    highlightEmissive:
      options?.highlightEmissive ??
      previous?.highlightEmissive ??
      THREE_CAD_DEFAULTS.highlightEmissive,
    highlightOpacity:
      options?.highlightOpacity ??
      previous?.highlightOpacity ??
      THREE_CAD_DEFAULTS.highlightOpacity,
    edgeColor: options?.edgeColor ?? previous?.edgeColor ?? THREE_CAD_DEFAULTS.edgeColor,
    showEdges: options?.showEdges ?? previous?.showEdges ?? THREE_CAD_DEFAULTS.showEdges,
    polygonOffset:
      options?.polygonOffset ?? previous?.polygonOffset ?? THREE_CAD_DEFAULTS.polygonOffset,
    castShadow: options?.castShadow ?? previous?.castShadow ?? THREE_CAD_DEFAULTS.castShadow,
    receiveShadow:
      options?.receiveShadow ?? previous?.receiveShadow ?? THREE_CAD_DEFAULTS.receiveShadow,
    segmentsPerQuarter:
      options?.segmentsPerQuarter ??
      previous?.segmentsPerQuarter ??
      THREE_CAD_DEFAULTS.segmentsPerQuarter,
    scale: options?.scale ?? previous?.scale ?? THREE_CAD_DEFAULTS.scale,
    upAxis: options?.upAxis ?? previous?.upAxis ?? THREE_CAD_DEFAULTS.upAxis,
    bodyId: options?.bodyId ?? previous?.bodyId,
  };
}

function makeBufferAttribute(
  array: Float32Array | Uint32Array,
  itemSize: number,
  THREE?: Pick<ThreeNamespaceLike, 'BufferAttribute' | 'Float32BufferAttribute'>,
): ThreeBufferAttributeLike {
  if (THREE?.Float32BufferAttribute && array instanceof Float32Array) {
    return new THREE.Float32BufferAttribute(array, itemSize);
  }
  if (THREE?.BufferAttribute) {
    return new THREE.BufferAttribute(array, itemSize);
  }
  return {
    array,
    itemSize,
    count: Math.floor(array.length / itemSize),
    needsUpdate: true,
  };
}

function populateSolidBufferGeometry(
  geometry: ThreeBufferGeometryLike,
  meshData: ThreeCadMeshData,
  THREE?: Pick<ThreeNamespaceLike, 'BufferAttribute' | 'Float32BufferAttribute'>,
  highlightedFaceName: string | null = null,
): void {
  geometry.setAttribute('position', makeBufferAttribute(meshData.positions, 3, THREE));
  geometry.setAttribute('normal', makeBufferAttribute(meshData.normals, 3, THREE));
  geometry.setIndex(makeBufferAttribute(meshData.indices, 1, THREE));
  geometry.clearGroups();
  for (const group of meshData.groups) {
    const materialIndex =
      highlightedFaceName !== null && group.faceName === highlightedFaceName ? 1 : 0;
    geometry.addGroup(group.start, group.count, materialIndex);
  }
  geometry.computeBoundingBox?.();
  geometry.computeBoundingSphere?.();
}

function populateEdgeBufferGeometry(
  geometry: ThreeBufferGeometryLike,
  meshData: ThreeCadMeshData,
  THREE?: Pick<ThreeNamespaceLike, 'BufferAttribute' | 'Float32BufferAttribute'>,
): void {
  geometry.setAttribute('position', makeBufferAttribute(meshData.edgePositions, 3, THREE));
  geometry.computeBoundingBox?.();
  geometry.computeBoundingSphere?.();
}

function applyMaterialColor(material: ThreeMaterialLike, color: number | string | undefined): void {
  if (color !== undefined && material.color && typeof material.color.set === 'function') {
    material.color.set(color);
  }
}

function applyMaterialEmissive(
  material: ThreeMaterialLike,
  emissive: number | string | undefined,
): void {
  if (emissive !== undefined && material.emissive && typeof material.emissive.set === 'function') {
    material.emissive.set(emissive);
  }
}

function applyMaterialPolygonOffset(material: ThreeMaterialLike, enabled: boolean): void {
  material.polygonOffset = enabled;
  if (enabled) {
    material.polygonOffsetFactor = THREE_CAD_DEFAULTS.polygonOffsetFactor;
    material.polygonOffsetUnits = THREE_CAD_DEFAULTS.polygonOffsetUnits;
  }
  material.needsUpdate = true;
}

function safeDispose(resource: { dispose(): void } | null | undefined): void {
  if (!resource || typeof resource.dispose !== 'function') return;
  try {
    resource.dispose();
  } catch {
    // Best-effort cleanup so a throwing dispose cannot leak sibling GPU resources.
  }
}

// ── 1. createThreeCadMeshData ──

/**
 * Convert any `@barocss/cad` `Brep`, `CadPartOutput`, `CadPartDocument`, or fluent `Part` into
 * Three.js-ready typed solid buffers, per-B-Rep-face draw groups, and crisp B-Rep edge segments.
 */
export function createThreeCadMeshData(
  brepOrPart: ThreeCadInput,
  options?: ThreeCadMeshOptions,
): ThreeCadMeshData {
  const scale = options?.scale ?? THREE_CAD_DEFAULTS.scale;
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new RangeError(`Three CAD bridge: scale must be a positive finite number, got ${String(scale)}`);
  }
  const upAxis: ThreeCadUpAxis = options?.upAxis ?? THREE_CAD_DEFAULTS.upAxis;
  const segmentsPerQuarter = options?.segmentsPerQuarter ?? THREE_CAD_DEFAULTS.segmentsPerQuarter;

  const brep = resolveBrep(brepOrPart, options?.bodyId);
  const mesh: BrepMesh = tessellateBrep(brep, { segmentsPerQuarter });
  const query = selectBody(brep, mesh);

  const faceNameById = new Map<string, string>();
  for (const face of brep.faces) {
    faceNameById.set(face.id, face.name ?? face.id);
  }
  const edgeNameById = new Map<string, string>();
  for (const edge of brep.edges) {
    edgeNameById.set(edge.id, edge.name ?? edge.id);
  }

  const faceInfoByName = new Map<string, FaceInfo>();
  for (const info of query.faces().list()) {
    faceInfoByName.set(info.name, info);
  }
  const edgeInfoByName = new Map<string, EdgeInfo>();
  for (const info of query.edges().list()) {
    for (const name of info.names) {
      edgeInfoByName.set(name, info);
    }
  }

  // Convert solid positions & normals to Float32Array with scale & upAxis transform.
  const vertexCount = Math.floor(mesh.positions.length / 3);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vertexCount; i++) {
    const o = i * 3;
    const [px, py, pz] = mapVec3(
      mesh.positions[o],
      mesh.positions[o + 1],
      mesh.positions[o + 2],
      scale,
      upAxis,
    );
    positions[o] = px;
    positions[o + 1] = py;
    positions[o + 2] = pz;
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (pz < minZ) minZ = pz;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
    if (pz > maxZ) maxZ = pz;

    const [nx, ny, nz] = mapNormal3(
      mesh.normals[o],
      mesh.normals[o + 1],
      mesh.normals[o + 2],
      upAxis,
    );
    normals[o] = nx;
    normals[o + 1] = ny;
    normals[o + 2] = nz;
  }

  // Pack indices & per-B-Rep-face groups in strictly ascending start order for O(log F) picking.
  const sortedMeshFaces = [...mesh.faces].sort((a, b) => a.indexOffset - b.indexOffset);
  let totalIndices = 0;
  for (const mf of sortedMeshFaces) {
    totalIndices += mf.indexCount;
  }
  const indices = new Uint32Array(totalIndices);
  const groups: ThreeCadFaceGroup[] = [];
  let cursor = 0;

  for (let faceIndex = 0; faceIndex < sortedMeshFaces.length; faceIndex++) {
    const mf = sortedMeshFaces[faceIndex];
    const start = cursor;
    const count = mf.indexCount;
    for (let k = 0; k < count; k++) {
      indices[cursor + k] = mesh.indices[mf.indexOffset + k];
    }
    cursor += count;

    const canonicalFaceName = faceNameById.get(mf.faceId) ?? mf.faceId;
    const info = faceInfoByName.get(canonicalFaceName) ?? faceInfoByName.get(mf.faceId);
    const fallbackStats =
      info?.area !== undefined && info?.centroid !== undefined
        ? null
        : computeFaceAreaFromTriangles(mesh.positions, mesh.indices, mf.indexOffset, mf.indexCount);
    const rawNormal = info?.normal ?? DEFAULT_NORMAL;
    const rawCentroid = info?.centroid ?? fallbackStats?.centroid ?? DEFAULT_ORIGIN;
    const mappedNormal = mapNormal3(rawNormal[0], rawNormal[1], rawNormal[2], upAxis);
    const mappedCentroid = mapVec3(
      rawCentroid[0],
      rawCentroid[1],
      rawCentroid[2],
      scale,
      upAxis,
    );

    groups.push({
      start,
      count,
      materialIndex: 0,
      faceIndex,
      faceName: info?.name ?? canonicalFaceName,
      kind: info?.kind ?? (mf.kind === 'planar' ? 'plane' : 'curved'),
      surfaceKind: info?.surfaceKind ?? (mf.kind === 'planar' ? 'plane' : mf.kind === 'facet' ? 'facet' : 'nurbs'),
      normal: mappedNormal,
      centroid: mappedCentroid,
      area: info?.area ?? fallbackStats?.area ?? 0,
      ...(info?.radius !== undefined ? { radius: info.radius } : {}),
      ...(info?.concave !== undefined ? { concave: info.concave } : {}),
      ...(info?.featureId !== undefined ? { featureId: info.featureId } : {}),
      triangleStart: Math.floor(start / 3),
      triangleCount: Math.floor(count / 3),
    });
  }

  // Convert B-Rep model edge polylines into LineSegments vertex pairs (never triangle wireframes).
  let totalEdgeSegments = 0;
  for (const edge of mesh.edges) {
    const pts = Math.floor(edge.points.length / 3);
    if (pts >= 2) totalEdgeSegments += pts - 1;
  }

  const edgePositions = new Float32Array(totalEdgeSegments * 6);
  const edgeRanges: ThreeCadEdgeRange[] = [];
  let segCursor = 0;

  for (let i = 0; i < mesh.edges.length; i++) {
    const edge = mesh.edges[i];
    const pts = Math.floor(edge.points.length / 3);
    if (pts < 2) continue;

    const segmentStart = segCursor;
    const segmentCount = pts - 1;
    const vertexStart = segmentStart * 2;
    const vertexCountEdge = segmentCount * 2;

    for (let s = 0; s < segmentCount; s++) {
      const aOff = s * 3;
      const bOff = (s + 1) * 3;
      const [ax, ay, az] = mapVec3(
        edge.points[aOff],
        edge.points[aOff + 1],
        edge.points[aOff + 2],
        scale,
        upAxis,
      );
      const [bx, by, bz] = mapVec3(
        edge.points[bOff],
        edge.points[bOff + 1],
        edge.points[bOff + 2],
        scale,
        upAxis,
      );
      const dst = segCursor * 6;
      edgePositions[dst] = ax;
      edgePositions[dst + 1] = ay;
      edgePositions[dst + 2] = az;
      edgePositions[dst + 3] = bx;
      edgePositions[dst + 4] = by;
      edgePositions[dst + 5] = bz;
      segCursor++;
    }

    const canonicalEdgeName = edgeNameById.get(edge.edgeId) ?? edge.edgeId;
    const info = edgeInfoByName.get(canonicalEdgeName) ?? edgeInfoByName.get(edge.edgeId);
    const polyStats =
      info?.length !== undefined ? null : computePolylineStats(edge.points);
    const straight = info?.straight ?? polyStats?.straight ?? false;
    const length = info?.length ?? polyStats?.length ?? 0;

    edgeRanges.push({
      edgeIndex: edgeRanges.length,
      edgeName: info?.names[0] ?? canonicalEdgeName,
      vertexStart,
      vertexCount: vertexCountEdge,
      segmentStart,
      segmentCount,
      straight,
      curveKind: info?.curveKind ?? (straight ? 'line' : 'curve'),
      length,
      ...(info?.radius !== undefined ? { radius: info.radius } : {}),
      ...(info?.convexity !== undefined ? { convexity: info.convexity } : {}),
      faces: info?.faces ?? DEFAULT_EDGE_FACES,
    });
  }

  const bounds: ThreeCadBounds =
    vertexCount > 0 &&
    Number.isFinite(minX) &&
    Number.isFinite(minY) &&
    Number.isFinite(minZ) &&
    Number.isFinite(maxX) &&
    Number.isFinite(maxY) &&
    Number.isFinite(maxZ)
      ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
      : { min: DEFAULT_ORIGIN, max: DEFAULT_ORIGIN };

  return {
    positions,
    normals,
    indices,
    groups,
    edgePositions,
    edgeRanges,
    bounds,
    vertexCount,
    triangleCount: Math.floor(totalIndices / 3),
    edgeSegmentCount: totalEdgeSegments,
    scale,
    upAxis,
  };
}

// ── 2. buildThreeCadGroup / updateThreeCadGroup / disposeThreeCadGroup ──

/**
 * 1-call Three.js CAD builder returning a `Group` with:
 * - Child solid `Mesh` (multi-material `[baseMaterial, highlightMaterial]` + per-B-Rep-face groups)
 * - Child crisp B-Rep edge `LineSegments` overlay (no triangle wireframes, polygon-offset protected)
 * - Typed `group.userData.barocssCad` metadata for picking, highlighting, updates, and disposal.
 */
export function buildThreeCadGroup(
  THREE: ThreeNamespaceLike,
  brepOrPart: ThreeCadInput,
  options?: ThreeCadGroupOptions,
): ThreeGroupLike {
  const style = resolveStyleOptions(options);
  const meshData = createThreeCadMeshData(brepOrPart, {
    segmentsPerQuarter: style.segmentsPerQuarter,
    scale: style.scale,
    upAxis: style.upAxis,
    bodyId: style.bodyId,
  });

  const group = new THREE.Group();
  group.name = style.name;

  const solidGeometry = new THREE.BufferGeometry();
  populateSolidBufferGeometry(solidGeometry, meshData, THREE, null);

  const baseMaterial = new THREE.MeshStandardMaterial({
    color: style.color,
    metalness: style.metalness,
    roughness: style.roughness,
    ...(style.polygonOffset
      ? {
          polygonOffset: true,
          polygonOffsetFactor: THREE_CAD_DEFAULTS.polygonOffsetFactor,
          polygonOffsetUnits: THREE_CAD_DEFAULTS.polygonOffsetUnits,
        }
      : {}),
  });

  const highlightMaterial = new THREE.MeshStandardMaterial({
    color: style.highlightColor,
    emissive: style.highlightEmissive,
    metalness: Math.max(0.1, style.metalness * 0.6),
    roughness: Math.min(0.65, style.roughness),
    opacity: style.highlightOpacity,
    transparent: style.highlightOpacity < 1,
    ...(style.polygonOffset
      ? {
          polygonOffset: true,
          polygonOffsetFactor: THREE_CAD_DEFAULTS.polygonOffsetFactor,
          polygonOffsetUnits: THREE_CAD_DEFAULTS.polygonOffsetUnits,
        }
      : {}),
  });

  const solidMesh = new THREE.Mesh(solidGeometry, [baseMaterial, highlightMaterial]);
  solidMesh.name = `${style.name}:solid`;
  solidMesh.castShadow = style.castShadow;
  solidMesh.receiveShadow = style.receiveShadow;
  solidMesh.userData = { barocssCadRole: 'solid', partName: style.name };
  group.add(solidMesh);

  let edgeLines: ThreeLineSegmentsLike | null = null;
  let edgeMaterial: ThreeMaterialLike | null = null;
  if (style.showEdges) {
    const edgeGeometry = new THREE.BufferGeometry();
    populateEdgeBufferGeometry(edgeGeometry, meshData, THREE);
    edgeMaterial = new THREE.LineBasicMaterial({ color: style.edgeColor });
    edgeLines = new THREE.LineSegments(edgeGeometry, edgeMaterial);
    edgeLines.name = `${style.name}:edges`;
    edgeLines.userData = { barocssCadRole: 'edges', partName: style.name };
    group.add(edgeLines);
  }

  const userData: ThreeCadGroupUserData = {
    kind: 'barocss-cad-three-group',
    meshData,
    solidMesh,
    edgeLines,
    baseMaterial,
    highlightMaterial,
    edgeMaterial,
    highlightedFaceName: null,
    version: 1,
    disposed: false,
    options: style,
  };
  group.userData = { ...group.userData, barocssCad: userData };

  return group;
}

/**
 * Leak-free in-place parametric update for a group built by `buildThreeCadGroup`.
 * Disposes old solid & edge `BufferGeometry` objects, swaps in fresh buffers, preserves materials
 * and active face highlight when the face name persists across regeneration.
 */
export function updateThreeCadGroup(
  THREE: ThreeNamespaceLike,
  group: ThreeGroupLike,
  brepOrPart: ThreeCadInput,
  options?: ThreeCadGroupOptions,
): ThreeCadMeshData {
  const data = readGroupUserData(group);
  if (!data) {
    throw new TypeError('updateThreeCadGroup: group was not created by buildThreeCadGroup');
  }
  if (data.disposed) {
    throw new RangeError('updateThreeCadGroup: cannot update a disposed Three CAD group');
  }

  const style = resolveStyleOptions(options, data.options);
  const nextMeshData = createThreeCadMeshData(brepOrPart, {
    segmentsPerQuarter: style.segmentsPerQuarter,
    scale: style.scale,
    upAxis: style.upAxis,
    bodyId: style.bodyId,
  });

  // Preserve highlighted face only if it still exists in the updated B-Rep.
  const activeHighlight =
    data.highlightedFaceName !== null &&
    nextMeshData.groups.some((g) => g.faceName === data.highlightedFaceName)
      ? data.highlightedFaceName
      : null;

  const prevSolidGeometry = data.solidMesh.geometry;
  const nextSolidGeometry = new THREE.BufferGeometry();
  populateSolidBufferGeometry(nextSolidGeometry, nextMeshData, THREE, activeHighlight);
  data.solidMesh.geometry = nextSolidGeometry;
  safeDispose(prevSolidGeometry);

  if (options?.color !== undefined) applyMaterialColor(data.baseMaterial, style.color);
  if (options?.metalness !== undefined) {
    data.baseMaterial.metalness = style.metalness;
    data.baseMaterial.needsUpdate = true;
    data.highlightMaterial.metalness = Math.max(0.1, style.metalness * 0.6);
    data.highlightMaterial.needsUpdate = true;
  }
  if (options?.roughness !== undefined) {
    data.baseMaterial.roughness = style.roughness;
    data.baseMaterial.needsUpdate = true;
    data.highlightMaterial.roughness = Math.min(0.65, style.roughness);
    data.highlightMaterial.needsUpdate = true;
  }
  if (options?.highlightColor !== undefined) {
    applyMaterialColor(data.highlightMaterial, style.highlightColor);
  }
  if (options?.highlightEmissive !== undefined) {
    applyMaterialEmissive(data.highlightMaterial, style.highlightEmissive);
  }
  if (options?.highlightOpacity !== undefined) {
    data.highlightMaterial.opacity = style.highlightOpacity;
    data.highlightMaterial.transparent = style.highlightOpacity < 1;
    data.highlightMaterial.needsUpdate = true;
  }
  if (options?.polygonOffset !== undefined) {
    applyMaterialPolygonOffset(data.baseMaterial, style.polygonOffset);
    applyMaterialPolygonOffset(data.highlightMaterial, style.polygonOffset);
  }
  if (options?.castShadow !== undefined) {
    data.solidMesh.castShadow = style.castShadow;
  }
  if (options?.receiveShadow !== undefined) {
    data.solidMesh.receiveShadow = style.receiveShadow;
  }

  if (style.showEdges) {
    const nextEdgeGeometry = new THREE.BufferGeometry();
    populateEdgeBufferGeometry(nextEdgeGeometry, nextMeshData, THREE);
    if (data.edgeLines) {
      const prevEdgeGeometry = data.edgeLines.geometry;
      data.edgeLines.geometry = nextEdgeGeometry;
      safeDispose(prevEdgeGeometry);
      if (options?.edgeColor !== undefined && data.edgeMaterial) {
        applyMaterialColor(data.edgeMaterial, style.edgeColor);
      }
    } else {
      let edgeMaterial = data.edgeMaterial;
      if (!edgeMaterial) {
        edgeMaterial = new THREE.LineBasicMaterial({ color: style.edgeColor });
        data.edgeMaterial = edgeMaterial;
      } else {
        applyMaterialColor(edgeMaterial, style.edgeColor);
      }
      const edgeLines = new THREE.LineSegments(nextEdgeGeometry, edgeMaterial);
      edgeLines.name = `${style.name}:edges`;
      edgeLines.userData = { barocssCadRole: 'edges', partName: style.name };
      group.add(edgeLines);
      data.edgeLines = edgeLines;
    }
  } else if (data.edgeLines) {
    safeDispose(data.edgeLines.geometry);
    if (typeof group.remove === 'function') {
      group.remove(data.edgeLines);
    } else if (typeof data.edgeLines.removeFromParent === 'function') {
      data.edgeLines.removeFromParent();
    }
    data.edgeLines = null;
  }

  if (options?.name !== undefined) {
    group.name = style.name;
    data.solidMesh.name = `${style.name}:solid`;
    data.solidMesh.userData = {
      ...data.solidMesh.userData,
      barocssCadRole: 'solid',
      partName: style.name,
    };
    if (data.edgeLines) {
      data.edgeLines.name = `${style.name}:edges`;
      data.edgeLines.userData = {
        ...data.edgeLines.userData,
        barocssCadRole: 'edges',
        partName: style.name,
      };
    }
  }

  data.meshData = nextMeshData;
  data.highlightedFaceName = activeHighlight;
  data.version += 1;
  data.options = style;
  return nextMeshData;
}

/**
 * Idempotent GPU resource cleanup for a group created by `buildThreeCadGroup`.
 * Disposes solid/edge geometries and owned materials; safe to call multiple times.
 */
export function disposeThreeCadGroup(group: ThreeGroupLike): void {
  const data = readGroupUserData(group);
  if (!data || data.disposed) return;
  data.disposed = true;

  safeDispose(data.solidMesh?.geometry);
  safeDispose(data.edgeLines?.geometry);
  safeDispose(data.baseMaterial);
  safeDispose(data.highlightMaterial);
  safeDispose(data.edgeMaterial);
  if (typeof group.clear === 'function') {
    try {
      group.clear();
    } catch {
      // Best-effort scene-graph cleanup.
    }
  }
  if (typeof group.removeFromParent === 'function') {
    try {
      group.removeFromParent();
    } catch {
      // Best-effort parent detach.
    }
  }
}

// ── 3. Exact B-Rep Raycaster Picking & Highlighting ──

function extractMeshData(target: ThreeCadMeshData | ThreeGroupLike): ThreeCadMeshData {
  if ('groups' in target && 'edgeRanges' in target) {
    return target;
  }
  const userData = readGroupUserData(target);
  if (!userData) {
    throw new TypeError('Three CAD pick resolver: expected ThreeCadMeshData or a buildThreeCadGroup() Group');
  }
  return userData.meshData;
}

/**
 * Resolve a Three.js Raycaster `Mesh` intersection (`faceIndex`) into exact B-Rep face metadata
 * in O(log F) time.
 */
export function resolveThreeFaceHit(
  intersection: ThreeIntersectionLike | null | undefined,
  meshDataOrGroup: ThreeCadMeshData | ThreeGroupLike,
): ThreeCadFacePick | null {
  if (!intersection) return null;
  const triIndex = intersection.faceIndex;
  if (typeof triIndex !== 'number' || !Number.isInteger(triIndex) || triIndex < 0) {
    return null;
  }
  const meshData = extractMeshData(meshDataOrGroup);
  const groups = meshData.groups;
  let lo = 0;
  let hi = groups.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const g = groups[mid];
    if (triIndex < g.triangleStart) {
      hi = mid - 1;
    } else if (triIndex >= g.triangleStart + g.triangleCount) {
      lo = mid + 1;
    } else {
      const point = readIntersectionPoint(intersection.point);
      return {
        faceName: g.faceName,
        faceIndex: g.faceIndex,
        kind: g.kind,
        surfaceKind: g.surfaceKind,
        normal: g.normal,
        centroid: g.centroid,
        area: g.area,
        ...(g.radius !== undefined ? { radius: g.radius } : {}),
        ...(g.concave !== undefined ? { concave: g.concave } : {}),
        ...(g.featureId !== undefined ? { featureId: g.featureId } : {}),
        triangleIndex: triIndex,
        ...(point !== undefined ? { point } : {}),
        ...(typeof intersection.distance === 'number' ? { distance: intersection.distance } : {}),
      };
    }
  }
  return null;
}

/**
 * Resolve a Three.js Raycaster `LineSegments` intersection (`index`) into exact B-Rep edge
 * metadata in O(log E) time.
 */
export function resolveThreeEdgeHit(
  intersection: ThreeIntersectionLike | null | undefined,
  meshDataOrGroup: ThreeCadMeshData | ThreeGroupLike,
): ThreeCadEdgePick | null {
  if (!intersection) return null;
  const vertexIndex = intersection.index;
  if (typeof vertexIndex !== 'number' || !Number.isInteger(vertexIndex) || vertexIndex < 0) {
    return null;
  }
  const meshData = extractMeshData(meshDataOrGroup);
  const ranges = meshData.edgeRanges;
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const r = ranges[mid];
    if (vertexIndex < r.vertexStart) {
      hi = mid - 1;
    } else if (vertexIndex >= r.vertexStart + r.vertexCount) {
      lo = mid + 1;
    } else {
      const point = readIntersectionPoint(intersection.point);
      return {
        edgeName: r.edgeName,
        edgeIndex: r.edgeIndex,
        straight: r.straight,
        curveKind: r.curveKind,
        length: r.length,
        ...(r.radius !== undefined ? { radius: r.radius } : {}),
        ...(r.convexity !== undefined ? { convexity: r.convexity } : {}),
        faces: r.faces,
        segmentIndex: Math.floor(vertexIndex / 2),
        ...(point !== undefined ? { point } : {}),
        ...(typeof intersection.distance === 'number' ? { distance: intersection.distance } : {}),
      };
    }
  }
  return null;
}

/**
 * Zero-allocation hover/selection highlight for a B-Rep face on a group created by
 * `buildThreeCadGroup`. Pass `null` to clear the highlight.
 */
export function highlightThreeFace(
  group: ThreeGroupLike,
  faceName: string | null,
  options?: ThreeCadHighlightOptions,
): boolean {
  const data = readGroupUserData(group);
  if (!data || data.disposed) return false;

  if (options?.color !== undefined) {
    applyMaterialColor(data.highlightMaterial, options.color);
  }
  if (options?.emissive !== undefined) {
    applyMaterialEmissive(data.highlightMaterial, options.emissive);
  }
  if (options?.opacity !== undefined) {
    data.highlightMaterial.opacity = options.opacity;
    data.highlightMaterial.transparent = options.opacity < 1;
    data.highlightMaterial.needsUpdate = true;
  }

  const geomGroups = data.solidMesh.geometry.groups;
  const cadGroups = data.meshData.groups;
  const count = Math.min(geomGroups.length, cadGroups.length);
  let matched = faceName === null;

  for (let i = 0; i < count; i++) {
    const isTarget = faceName !== null && cadGroups[i].faceName === faceName;
    geomGroups[i].materialIndex = isTarget ? 1 : 0;
    if (isTarget) matched = true;
  }

  data.highlightedFaceName = matched ? faceName : null;
  return matched;
}

// ── 4. React Three Fiber Zero-Boilerplate Adapter ──

/**
 * Create a framework-agnostic React Three Fiber (R3F) binding for any `@barocss/cad` B-Rep or
 * fluent `Part`. Zero runtime dependency on `react`, `three`, or `@react-three/fiber`.
 */
export function createR3fCadBinding(
  brepOrPart: ThreeCadInput,
  options?: ThreeCadGroupOptions,
): R3fCadBinding {
  const style = resolveStyleOptions(options);
  const meshData = createThreeCadMeshData(brepOrPart, {
    segmentsPerQuarter: style.segmentsPerQuarter,
    scale: style.scale,
    upAxis: style.upAxis,
    bodyId: style.bodyId,
  });

  const solidGeometry: R3fSolidGeometryDescriptor = {
    positions: meshData.positions,
    normals: meshData.normals,
    indices: meshData.indices,
    groups: meshData.groups,
    attributes: {
      position: { array: meshData.positions, itemSize: 3, count: meshData.vertexCount },
      normal: { array: meshData.normals, itemSize: 3, count: meshData.vertexCount },
    },
    index: { array: meshData.indices, itemSize: 1, count: meshData.indices.length },
  };

  const edgeGeometry: R3fEdgeGeometryDescriptor = {
    positions: meshData.edgePositions,
    ranges: meshData.edgeRanges,
    attributes: {
      position: {
        array: meshData.edgePositions,
        itemSize: 3,
        count: meshData.edgeSegmentCount * 2,
      },
    },
  };

  const materials: R3fCadMaterialDescriptors = {
    base: {
      color: style.color,
      metalness: style.metalness,
      roughness: style.roughness,
      polygonOffset: style.polygonOffset,
      polygonOffsetFactor: THREE_CAD_DEFAULTS.polygonOffsetFactor,
      polygonOffsetUnits: THREE_CAD_DEFAULTS.polygonOffsetUnits,
    },
    highlight: {
      color: style.highlightColor,
      emissive: style.highlightEmissive,
      metalness: Math.max(0.1, style.metalness * 0.6),
      roughness: Math.min(0.65, style.roughness),
      opacity: style.highlightOpacity,
      transparent: style.highlightOpacity < 1,
      polygonOffset: style.polygonOffset,
      polygonOffsetFactor: THREE_CAD_DEFAULTS.polygonOffsetFactor,
      polygonOffsetUnits: THREE_CAD_DEFAULTS.polygonOffsetUnits,
    },
    edge: {
      color: style.edgeColor,
    },
  };

  const pickFace = (
    event: R3fPointerEventLike | ThreeIntersectionLike | null | undefined,
  ): ThreeCadFacePick | null => resolveThreeFaceHit(event, meshData);

  const pickEdge = (
    event: R3fPointerEventLike | ThreeIntersectionLike | null | undefined,
  ): ThreeCadEdgePick | null => resolveThreeEdgeHit(event, meshData);

  const setHighlightedFace = (
    geometry: ThreeBufferGeometryLike,
    faceName: string | null,
  ): boolean => {
    const geomGroups = geometry.groups;
    const cadGroups = meshData.groups;
    const count = Math.min(geomGroups.length, cadGroups.length);
    let matched = faceName === null;
    for (let i = 0; i < count; i++) {
      const isTarget = faceName !== null && cadGroups[i].faceName === faceName;
      geomGroups[i].materialIndex = isTarget ? 1 : 0;
      if (isTarget) matched = true;
    }
    return matched;
  };

  return {
    meshData,
    solidGeometry,
    edgeGeometry,
    materials,
    applySolidGeometry(geometry, THREE, highlightedFaceName = null) {
      populateSolidBufferGeometry(geometry, meshData, THREE, highlightedFaceName);
    },
    applyEdgeGeometry(geometry, THREE) {
      populateEdgeBufferGeometry(geometry, meshData, THREE);
    },
    setHighlightedFace,
    pickFace,
    pickEdge,
    createFacePointerHandlers(handlerOptions?: R3fFacePointerHandlerOptions): R3fPointerHandlers {
      const shouldStop = handlerOptions?.stopPropagation ?? true;
      let lastHoveredFace: string | null = null;
      return {
        onPointerMove(event: R3fPointerEventLike) {
          if (shouldStop) event.stopPropagation?.();
          const hit = pickFace(event);
          const nextName = hit?.faceName ?? null;
          if (nextName !== lastHoveredFace) {
            lastHoveredFace = nextName;
            handlerOptions?.onHover?.(hit, event);
          }
        },
        onPointerOut(event?: R3fPointerEventLike) {
          if (shouldStop) event?.stopPropagation?.();
          if (lastHoveredFace !== null) {
            lastHoveredFace = null;
            handlerOptions?.onHover?.(null, event);
          }
        },
        onClick(event: R3fPointerEventLike) {
          if (shouldStop) event.stopPropagation?.();
          const hit = pickFace(event);
          handlerOptions?.onSelect?.(hit, event);
        },
      };
    },
    createEdgePointerHandlers(handlerOptions?: R3fEdgePointerHandlerOptions): R3fPointerHandlers {
      const shouldStop = handlerOptions?.stopPropagation ?? true;
      let lastHoveredEdge: string | null = null;
      return {
        onPointerMove(event: R3fPointerEventLike) {
          if (shouldStop) event.stopPropagation?.();
          const hit = pickEdge(event);
          const nextName = hit?.edgeName ?? null;
          if (nextName !== lastHoveredEdge) {
            lastHoveredEdge = nextName;
            handlerOptions?.onHover?.(hit, event);
          }
        },
        onPointerOut(event?: R3fPointerEventLike) {
          if (shouldStop) event?.stopPropagation?.();
          if (lastHoveredEdge !== null) {
            lastHoveredEdge = null;
            handlerOptions?.onHover?.(null, event);
          }
        },
        onClick(event: R3fPointerEventLike) {
          if (shouldStop) event.stopPropagation?.();
          const hit = pickEdge(event);
          handlerOptions?.onSelect?.(hit, event);
        },
      };
    },
  };
}
