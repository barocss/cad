// #1564: Additive Manufacturing TPMS Implicit Lattice Generator (Gyroid / Schwarz-P / Schwarz-D / Lidinoid),
// Marching-Tetrahedra Extraction, Overhang/Support Printability Analyzer, and 3MF Core Spec XML Builder.
import { kernelRefusal } from '@barocss/cad/spi';

export type TpmsKind = 'gyroid' | 'schwarz-p' | 'schwarz-d' | 'lidinoid';
export type TpmsSolidMode = 'sheet' | 'network';

export interface TpmsLatticeSpec {
  readonly kind: TpmsKind;
  /** Solidification mode: 'sheet' (double-walled shell |f| <= t) or 'network' (f <= iso). Default: 'sheet'. */
  readonly mode?: TpmsSolidMode;
  /** Bounding box [minX, minY, minZ, maxX, maxY, maxZ] in mm. */
  readonly bounds: readonly [number, number, number, number, number, number];
  /** Periodic unit cell size in mm (scalar or [cx, cy, cz]). */
  readonly cellSizeMM: number | readonly [number, number, number];
  /** Sheet half-thickness threshold in implicit field units (default: 0.35; larger = denser lattice). */
  readonly isoThreshold?: number;
  /** Optional spatially varying threshold function (x, y, z) => threshold for functionally graded lattices. */
  readonly thresholdFn?: (x: number, y: number, z: number) => number;
  /** Optional custom signed-distance domain (<= 0 inside part) to clip the lattice cleanly to a 3D shape. */
  readonly domainSdf?: (x: number, y: number, z: number) => number;
  /** Voxel grid resolution [nx, ny, nz] (default: [20, 20, 20]). */
  readonly resolution?: readonly [number, number, number];
  /**
   * When false (default), prunes disconnected boundary islands/slivers and retains only the single
   * largest connected watertight lattice component so the TPMS lattice stays one unified body (#5470).
   */
  readonly keepDisconnectedComponents?: boolean;
}

export interface IndexedTriangleMesh3D {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
}

export interface TpmsLatticeResult extends IndexedTriangleMesh3D {
  readonly kind: TpmsKind;
  readonly mode: TpmsSolidMode;
  readonly bounds: readonly [number, number, number, number, number, number];
  readonly estimatedVolumeFraction: number;
  readonly surfaceAreaMM2: number;
}

export interface AmPrintabilityOptions {
  /** Build direction unit vector (default: [0, 0, 1] = +Z). */
  readonly buildDirection?: readonly [number, number, number];
  /** Maximum self-supporting overhang angle from horizontal in degrees (default: 45°). */
  readonly maxOverhangDeg?: number;
  /** Height above build plate within which downward faces rest directly on the bed (default: 0.2 mm). */
  readonly bedToleranceMM?: number;
}

export interface AmPrintabilityReport {
  readonly triangleCount: number;
  readonly bounds: readonly [number, number, number, number, number, number];
  readonly buildHeightMM: number;
  readonly surfaceAreaMM2: number;
  readonly signedVolumeMM3: number;
  readonly overhangTriangleCount: number;
  readonly overhangAreaMM2: number;
  readonly overhangFraction: number;
  readonly estimatedSupportVolumeMM3: number;
  /** Number of groups of triangles connected by shared vertex indices. */
  readonly indexedComponentCount: number;
  /** Diagnostic for single-piece designs, not a watertightness or fusion certificate. */
  readonly connectivity: 'empty' | 'single-indexed-component' | 'multiple-indexed-components';
  /** Overhang-only score; 100 does not certify that the mesh is one printable part. */
  readonly printabilityScore: number;
}

export interface ThreeMfBeamSpec {
  readonly v1: number;
  readonly v2: number;
  readonly r1?: number;
  readonly r2?: number;
}

export interface ThreeMfBeamLatticeInput {
  readonly radiusMM: number;
  readonly minLengthMM?: number;
  readonly capMode?: 'sphere' | 'hemisphere' | 'butt';
  readonly beams: readonly ThreeMfBeamSpec[];
}

export interface ThreeMfBaseMaterial {
  readonly name: string;
  /** Hex RGBA display color e.g. `#3B82F6FF`. */
  readonly displayColor: string;
}

export interface ThreeMfObjectInput {
  readonly id?: number;
  readonly name?: string;
  readonly mesh: IndexedTriangleMesh3D;
  /** Optional 3MF Beam Lattice extension payload (avoids triangle explosion on strut lattices). */
  readonly beamLattice?: ThreeMfBeamLatticeInput;
  /** Optional 0-based index into `options.materials`. */
  readonly materialIndex?: number;
}

export interface ThreeMfBuildOptions {
  readonly title?: string;
  readonly designer?: string;
  readonly application?: string;
  readonly unit?: 'millimeter' | 'micron' | 'centimeter' | 'inch' | 'foot' | 'meter';
  readonly decimals?: number;
  readonly materials?: readonly ThreeMfBaseMaterial[];
  /** Maximum total triangle count accepted when assembling 3MF XML (default: 2,000,000, #30836). */
  readonly maxTriangles?: number;
  /** Maximum serialized 3MF XML byte budget (default: 64 MiB, #30836). */
  readonly maxBytes?: number;
}

export interface ThreeMfPackageFiles {
  readonly contentTypesXml: string;
  readonly relsXml: string;
  readonly modelXml: string;
  readonly files: Readonly<Record<string, string>>;
}

// ---- TPMS Implicit Evaluators ----

const VALID_TPMS_KINDS: ReadonlySet<TpmsKind> = new Set([
  'gyroid',
  'schwarz-p',
  'schwarz-d',
  'lidinoid',
]);
const VALID_TPMS_MODES: ReadonlySet<TpmsSolidMode> = new Set(['sheet', 'network']);
const VALID_SIMP_LOAD_CASES: ReadonlySet<'cantilever' | 'mbb-bracket'> = new Set([
  'cantilever',
  'mbb-bracket',
]);
const MAX_TPMS_NODES = 2_000_000;
const MAX_SIMP_GRID_AXIS = 200;
const MAX_SIMP_ELEMENTS = 20_000;
const MAX_SIMP_ITERATIONS = 200;
const MAX_SIMP_PENALIZATION = 20;
const MAX_SIMP_FILTER_RADIUS = 50;

function resolveValidatedCellSize(
  cellSizeMM: number | readonly [number, number, number],
): readonly [number, number, number] {
  if (typeof cellSizeMM === 'number') {
    if (!Number.isFinite(cellSizeMM) || cellSizeMM <= 0) {
      throw new RangeError(`cellSizeMM must be a positive finite number (got ${cellSizeMM})`);
    }
    return [cellSizeMM, cellSizeMM, cellSizeMM];
  }
  if (
    !Array.isArray(cellSizeMM)
    || cellSizeMM.length !== 3
    || !Number.isFinite(cellSizeMM[0]) || cellSizeMM[0] <= 0
    || !Number.isFinite(cellSizeMM[1]) || cellSizeMM[1] <= 0
    || !Number.isFinite(cellSizeMM[2]) || cellSizeMM[2] <= 0
  ) {
    throw new RangeError('cellSizeMM must be a positive finite number or 3-tuple [cx, cy, cz]');
  }
  return [cellSizeMM[0], cellSizeMM[1], cellSizeMM[2]];
}

/**
 * Evaluates a canonical Triply Periodic Minimal Surface (TPMS) implicit function f(x, y, z)
 * with periodic cell dimensions `(cx, cy, cz)` in mm. Zero-level set f = 0 is the minimal surface.
 */
const fmtL = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : '[object]';

export function evaluateTpmsField(
  kind: TpmsKind,
  x: number,
  y: number,
  z: number,
  cellSizeMM: number | readonly [number, number, number],
): number {
  if (!VALID_TPMS_KINDS.has(kind)) {
    throw new RangeError(`Unknown TPMS kind "${fmtL(kind)}" (expected gyroid, schwarz-p, schwarz-d, or lidinoid)`);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(`TPMS evaluation coordinates (x, y, z) must be finite (got ${fmtL(x)}, ${fmtL(y)}, ${fmtL(z)})`);
  }
  const [cx, cy, cz] = resolveValidatedCellSize(cellSizeMM);
  const X = (2 * Math.PI * x) / cx;
  const Y = (2 * Math.PI * y) / cy;
  const Z = (2 * Math.PI * z) / cz;

  switch (kind) {
    case 'gyroid':
      return Math.sin(X) * Math.cos(Y) + Math.sin(Y) * Math.cos(Z) + Math.sin(Z) * Math.cos(X);
    case 'schwarz-p':
      return Math.cos(X) + Math.cos(Y) + Math.cos(Z);
    case 'schwarz-d': {
      const sX = Math.sin(X), cX = Math.cos(X);
      const sY = Math.sin(Y), cY = Math.cos(Y);
      const sZ = Math.sin(Z), cZ = Math.cos(Z);
      return sX * sY * sZ + sX * cY * cZ + cX * sY * cZ + cX * cY * sZ;
    }
    case 'lidinoid': {
      const s2X = Math.sin(2 * X), c2X = Math.cos(2 * X);
      const s2Y = Math.sin(2 * Y), c2Y = Math.cos(2 * Y);
      const s2Z = Math.sin(2 * Z), c2Z = Math.cos(2 * Z);
      return (
        0.5 * (s2X * Math.cos(Y) * Math.sin(Z) + s2Y * Math.cos(Z) * Math.sin(X) + s2Z * Math.cos(X) * Math.sin(Y))
        - 0.5 * (c2X * c2Y + c2Y * c2Z + c2Z * c2X)
        + 0.15
      );
    }
  }
}

// ---- Marching Tetrahedra Isosurface Extraction ----

// 6 tetrahedra decomposing a unit cube with consistent diagonal (0 -> 7)
// Corner indices: (ix, iy, iz) -> ix + 2*iy + 4*iz
const CUBE_TETS: readonly (readonly [number, number, number, number])[] = [
  [0, 5, 1, 7],
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
];

function latticeInputRefusal(detail: string): never {
  throw kernelRefusal('lattice-3mf', 'INPUT', `[INVALID_INPUT] ${detail}`, undefined, {
    diagnosticCode: 'LATTICE_INVALID_INPUT',
    recoveryHint: 'Provide a non-null specification object and numeric array or TypedArray triangle mesh buffers.',
  });
}

function isNumericMeshBuffer(value: unknown): value is ArrayLike<number> {
  return (
    Array.isArray(value)
    || (
      ArrayBuffer.isView(value)
      && !(value instanceof DataView)
      && !(value instanceof BigInt64Array)
      && !(value instanceof BigUint64Array)
    )
  );
}

function assertAmMeshAndOptions(
  mesh: unknown,
  options: unknown,
  caller: string,
): asserts mesh is IndexedTriangleMesh3D {
  if (!mesh || typeof mesh !== 'object' || Array.isArray(mesh)) {
    latticeInputRefusal(`${caller} requires a mesh object with positions and indices`);
  }
  const m = mesh as { positions?: unknown; indices?: unknown };
  if (!isNumericMeshBuffer(m.positions) || m.positions.length < 3 || m.positions.length % 3 !== 0) {
    latticeInputRefusal(`${caller} requires mesh.positions as an array or TypedArray of length >= 3 divisible by 3`);
  }
  if (!isNumericMeshBuffer(m.indices) || m.indices.length < 3 || m.indices.length % 3 !== 0) {
    latticeInputRefusal(`${caller} requires mesh.indices as an array or TypedArray of length >= 3 divisible by 3`);
  }
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options))) {
    latticeInputRefusal(`${caller} options must be an object`);
  }
}

/**
 * Generates an indexed watertight triangle mesh of a TPMS lattice inside `spec.bounds`
 * (optionally clipped by `spec.domainSdf <= 0`) using ambiguity-free Marching Tetrahedra.
 */
export function generateTpmsLatticeMesh(spec: TpmsLatticeSpec): TpmsLatticeResult {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    latticeInputRefusal('generateTpmsLatticeMesh requires a TpmsLatticeSpec object');
  }
  if (spec.kind === undefined) {
    latticeInputRefusal('generateTpmsLatticeMesh requires spec.kind');
  }
  if (spec.thresholdFn !== undefined && typeof spec.thresholdFn !== 'function') {
    latticeInputRefusal('generateTpmsLatticeMesh spec.thresholdFn must be a function');
  }
  if (spec.domainSdf !== undefined && typeof spec.domainSdf !== 'function') {
    latticeInputRefusal('generateTpmsLatticeMesh spec.domainSdf must be a function');
  }
  if (!VALID_TPMS_KINDS.has(spec.kind)) {
    throw new RangeError(`Unknown TPMS kind "${fmtL(spec.kind)}" (expected gyroid, schwarz-p, schwarz-d, or lidinoid)`);
  }
  const mode: TpmsSolidMode = spec.mode ?? 'sheet';
  if (!VALID_TPMS_MODES.has(mode)) {
    throw new RangeError(`Unknown TPMS solid mode "${fmtL(mode)}" (expected sheet or network)`);
  }
  if (
    !Array.isArray(spec.bounds)
    || spec.bounds.length !== 6
    || !spec.bounds.every(Number.isFinite)
  ) {
    throw new RangeError('spec.bounds must be a finite 6-element [minX, minY, minZ, maxX, maxY, maxZ] tuple');
  }
  const [minX, minY, minZ, maxX, maxY, maxZ] = spec.bounds;
  if (!(maxX > minX && maxY > minY && maxZ > minZ)) {
    throw new RangeError('spec.bounds must satisfy maxX > minX, maxY > minY, and maxZ > minZ');
  }
  const cellSize = resolveValidatedCellSize(spec.cellSizeMM);
  const res = spec.resolution ?? [20, 20, 20];
  if (
    !Array.isArray(res)
    || res.length !== 3
    || !Number.isInteger(res[0]) || res[0] < 2
    || !Number.isInteger(res[1]) || res[1] < 2
    || !Number.isInteger(res[2]) || res[2] < 2
  ) {
    throw new RangeError(`spec.resolution must be 3 finite integers >= 2 (got [${fmtL(res)}])`);
  }
  const [gx, gy, gz] = res;
  const totalNodes = (gx + 1) * (gy + 1) * (gz + 1);
  if (!Number.isSafeInteger(totalNodes) || totalNodes > MAX_TPMS_NODES) {
    throw new RangeError(
      `spec.resolution [${gx}, ${gy}, ${gz}] requires ${totalNodes} grid nodes, exceeding the ${MAX_TPMS_NODES} node budget`,
    );
  }
  const defaultThresh = spec.isoThreshold ?? (mode === 'sheet' ? 0.35 : 0.0);
  if (!Number.isFinite(defaultThresh)) {
    throw new RangeError(`spec.isoThreshold must be finite (got ${fmtL(defaultThresh)})`);
  }

  const sx = (maxX - minX) / gx;
  const sy = (maxY - minY) / gy;
  const sz = (maxZ - minZ) / gz;

  const strideY = gx + 1;
  const strideZ = (gx + 1) * (gy + 1);
  const field = new Float64Array(totalNodes);

  let interiorInside = 0;
  let interiorTotal = 0;
  for (let iz = 0; iz <= gz; iz++) {
    const z = minZ + iz * sz;
    for (let iy = 0; iy <= gy; iy++) {
      const y = minY + iy * sy;
      const rowOff = iz * strideZ + iy * strideY;
      for (let ix = 0; ix <= gx; ix++) {
        const x = minX + ix * sx;
        const f = evaluateTpmsField(spec.kind, x, y, z, cellSize);
        const thresh = spec.thresholdFn ? spec.thresholdFn(x, y, z) : defaultThresh;
        if (typeof thresh !== 'number' || !Number.isFinite(thresh)) {
          throw new RangeError(`TPMS thresholdFn must return a finite number (got ${String(thresh)} at [${x}, ${y}, ${z}]).`);
        }
        let val = mode === 'sheet' ? Math.abs(f) - thresh : f - thresh;
        if (spec.domainSdf) {
          const sdfVal = spec.domainSdf(x, y, z);
          if (typeof sdfVal !== 'number' || Number.isNaN(sdfVal)) {
            throw new RangeError(`TPMS domainSdf must not return NaN (got ${String(sdfVal)} at [${x}, ${y}, ${z}]).`);
          }
          val = Math.max(val, sdfVal);
        }
        const isBoundary = ix === 0 || ix === gx || iy === 0 || iy === gy || iz === 0 || iz === gz;
        if (isBoundary) {
          val = Math.max(val, 1e-4);
        } else {
          interiorTotal++;
          if (val <= 0) interiorInside++;
        }
        field[rowOff + ix] = val;
      }
    }
  }

  const estimatedVolumeFraction = interiorInside / Math.max(1, interiorTotal);
  const positionsArr: number[] = [];
  const indicesArr: number[] = [];
  const edgeVertexMap = new Map<string, number>();

  const nodeCoords = (id: number): [number, number, number] => {
    const iz = Math.floor(id / strideZ);
    const rem = id - iz * strideZ;
    const iy = Math.floor(rem / strideY);
    const ix = rem - iy * strideY;
    return [minX + ix * sx, minY + iy * sy, minZ + iz * sz];
  };

  const interpEdge = (a: number, b: number): number => {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = `${lo}:${hi}`;
    const cached = edgeVertexMap.get(key);
    if (cached !== undefined) return cached;

    const va = field[lo], vb = field[hi];
    // Clamp strictly inside (0, 1) above Float32 ULP so grid-vertex zero hits do not collapse distinct
    // edge intersections onto a shared Float32 node (#3810), while handling ±Infinity / huge SDF sentinels (#4090).
    let t: number;
    if (!Number.isFinite(va) && !Number.isFinite(vb)) {
      t = 0.5;
    } else if (!Number.isFinite(va)) {
      t = 1 - 1e-5;
    } else if (!Number.isFinite(vb)) {
      t = 1e-5;
    } else {
      const denom = vb - va;
      const rawT = Number.isFinite(denom)
        ? (Math.abs(denom) > 1e-12 ? -va / denom : 0.5)
        : (Math.abs(vb * 0.5 - va * 0.5) > 1e-12 ? -(va * 0.5) / (vb * 0.5 - va * 0.5) : 0.5);
      // Keep edge interpolation strictly separated from grid vertices (1e-3..1-1e-3) so exact iso=0
      // grid hits never produce sub-1e-10 triangles that get dropped and punch holes in the manifold (#4280).
      t = Number.isFinite(rawT) ? Math.max(1e-3, Math.min(1 - 1e-3, rawT)) : 0.5;
    }
    const pa = nodeCoords(lo);
    const pb = nodeCoords(hi);
    const idx = positionsArr.length / 3;
    positionsArr.push(
      pa[0] + t * (pb[0] - pa[0]),
      pa[1] + t * (pb[1] - pa[1]),
      pa[2] + t * (pb[2] - pa[2]),
    );
    edgeVertexMap.set(key, idx);
    return idx;
  };

  const emitOrientedTri = (v0: number, v1: number, v2: number, outNode: number) => {
    if (v0 === v1 || v1 === v2 || v0 === v2) return;
    const x0 = positionsArr[v0 * 3], y0 = positionsArr[v0 * 3 + 1], z0 = positionsArr[v0 * 3 + 2];
    const x1 = positionsArr[v1 * 3], y1 = positionsArr[v1 * 3 + 1], z1 = positionsArr[v1 * 3 + 2];
    const x2 = positionsArr[v2 * 3], y2 = positionsArr[v2 * 3 + 1], z2 = positionsArr[v2 * 3 + 2];
    // Verify non-degenerate area in Float32 storage precision (matching the output Float32Array positions).
    const fx0 = Math.fround(x0), fy0 = Math.fround(y0), fz0 = Math.fround(z0);
    const fx1 = Math.fround(x1), fy1 = Math.fround(y1), fz1 = Math.fround(z1);
    const fx2 = Math.fround(x2), fy2 = Math.fround(y2), fz2 = Math.fround(z2);
    const fe1x = fx1 - fx0, fe1y = fy1 - fy0, fe1z = fz1 - fz0;
    const fe2x = fx2 - fx0, fe2y = fy2 - fy0, fe2z = fz2 - fz0;
    const fnx = fe1y * fe2z - fe1z * fe2y;
    const fny = fe1z * fe2x - fe1x * fe2z;
    const fnz = fe1x * fe2y - fe1y * fe2x;
    if (!(Math.hypot(fnx, fny, fnz) > 1e-12)) return;

    const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
    const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
    const nxv = e1y * e2z - e1z * e2y;
    const nyv = e1z * e2x - e1x * e2z;
    const nzv = e1x * e2y - e1y * e2x;
    if (!(Math.hypot(nxv, nyv, nzv) > 1e-12)) return;
    const po = nodeCoords(outNode);
    const dot = nxv * (po[0] - x0) + nyv * (po[1] - y0) + nzv * (po[2] - z0);
    if (!Number.isFinite(dot)) return;
    if (dot >= 0) {
      indicesArr.push(v0, v1, v2);
    } else {
      indicesArr.push(v0, v2, v1);
    }
  };

  const cIds = new Int32Array(8);
  for (let iz = 0; iz < gz; iz++) {
    for (let iy = 0; iy < gy; iy++) {
      for (let ix = 0; ix < gx; ix++) {
        const b = iz * strideZ + iy * strideY + ix;
        cIds[0] = b;
        cIds[1] = b + 1;
        cIds[2] = b + strideY;
        cIds[3] = b + strideY + 1;
        cIds[4] = b + strideZ;
        cIds[5] = b + strideZ + 1;
        cIds[6] = b + strideZ + strideY;
        cIds[7] = b + strideZ + strideY + 1;

        for (let ti = 0; ti < 6; ti++) {
          const tet = CUBE_TETS[ti];
          const inside: number[] = [];
          const outside: number[] = [];
          for (let k = 0; k < 4; k++) {
            const nid = cIds[tet[k]];
            if (field[nid] <= 0) inside.push(nid);
            else outside.push(nid);
          }
          if (inside.length === 0 || inside.length === 4) continue;
          if (inside.length === 1) {
            const i0 = inside[0];
            const v0 = interpEdge(i0, outside[0]);
            const v1 = interpEdge(i0, outside[1]);
            const v2 = interpEdge(i0, outside[2]);
            emitOrientedTri(v0, v1, v2, outside[0]);
          } else if (inside.length === 3) {
            const o0 = outside[0];
            const v0 = interpEdge(inside[0], o0);
            const v1 = interpEdge(inside[1], o0);
            const v2 = interpEdge(inside[2], o0);
            emitOrientedTri(v0, v1, v2, o0);
          } else {
            // 2 inside, 2 outside -> quad split into 2 triangles
            const [i0, i1] = inside;
            const [o0, o1] = outside;
            const e00 = interpEdge(i0, o0);
            const e01 = interpEdge(i0, o1);
            const e10 = interpEdge(i1, o0);
            const e11 = interpEdge(i1, o1);
            emitOrientedTri(e00, e01, e11, o0);
            emitOrientedTri(e00, e11, e10, o0);
          }
        }
      }
    }
  }

  let positions = new Float32Array(positionsArr);
  let indices = new Uint32Array(indicesArr);

  // Prune disconnected boundary slivers/islands so TPMS lattice emits a single connected watertight
  // body by default instead of fragmenting into dozens of loose shells (#5470, #5429).
  if (!spec.keepDisconnectedComponents && indices.length > 0) {
    const nv = positions.length / 3;
    const parent = new Int32Array(nv);
    for (let i = 0; i < nv; i++) parent[i] = i;
    const find = (x: number): number => {
      let r = x;
      while (parent[r] !== r) r = parent[r];
      while (parent[x] !== r) { const p = parent[x]; parent[x] = r; x = p; }
      return r;
    };
    const unite = (a: number, b: number): void => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };
    for (let i = 0; i < indices.length; i += 3) {
      unite(indices[i], indices[i + 1]);
      unite(indices[i + 1], indices[i + 2]);
    }
    const compVol6 = new Map<number, number>();
    const compTris = new Map<number, number>();
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      const root = find(a);
      const i0 = a * 3, i1 = b * 3, i2 = c * 3;
      const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
      const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
      const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];
      const v6 = x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2);
      compVol6.set(root, (compVol6.get(root) ?? 0) + v6);
      compTris.set(root, (compTris.get(root) ?? 0) + 1);
    }
    if (compVol6.size > 1) {
      let bestRoot = -1;
      let bestVol = -1;
      let bestTris = -1;
      for (const [root, v6] of compVol6) {
        const av = Math.abs(v6);
        const tc = compTris.get(root) ?? 0;
        if (av > bestVol || (av === bestVol && tc > bestTris)) {
          bestRoot = root;
          bestVol = av;
          bestTris = tc;
        }
      }
      const remap = new Int32Array(nv).fill(-1);
      const keptPos: number[] = [];
      const keptIdx: number[] = [];
      for (let i = 0; i < indices.length; i += 3) {
        if (find(indices[i]) !== bestRoot) continue;
        for (let k = 0; k < 3; k++) {
          const v = indices[i + k];
          let mapped = remap[v];
          if (mapped < 0) {
            mapped = keptPos.length / 3;
            remap[v] = mapped;
            keptPos.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
          }
          keptIdx.push(mapped);
        }
      }
      positions = new Float32Array(keptPos);
      indices = new Uint32Array(keptIdx);
    }
  }
  let surfaceAreaMM2 = 0;
  let signedVol6 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i] * 3, i1 = indices[i + 1] * 3, i2 = indices[i + 2] * 3;
    const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
    const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
    const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];
    const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
    const bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
    surfaceAreaMM2 += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    signedVol6 += x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2);
  }
  const [bx0, by0, bz0, bx1, by1, bz1] = spec.bounds;
  const boxVolumeMM3 = (bx1 - bx0) * (by1 - by0) * (bz1 - bz0);
  // Use exact signed volume of the generated watertight mesh when triangles exist so thin sheet
  // walls report true physical mesh volume fraction rather than coarse grid-sample bias (#4374).
  const resolvedVolumeFraction = indices.length > 0 && boxVolumeMM3 > 1e-12
    ? Math.max(0, Math.min(1, Math.abs(signedVol6 / 6) / boxVolumeMM3))
    : estimatedVolumeFraction;

  return {
    kind: spec.kind,
    mode,
    bounds: spec.bounds,
    positions,
    indices,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    estimatedVolumeFraction: resolvedVolumeFraction,
    surfaceAreaMM2,
  };
}

// ---- Additive Manufacturing Overhang & Support Estimator ----

function countIndexedComponents(indices: Uint32Array, vertexCount: number): number {
  const parent = new Int32Array(vertexCount).fill(-1);
  const root = (start: number): number => {
    let i = start;
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  let count = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (!(a < vertexCount && b < vertexCount && c < vertexCount)) {
      throw new RangeError('AM printability requires in-range triangle indices');
    }
    for (const v of [a, b, c]) {
      if (parent[v] === -1) {
        parent[v] = v;
        count++;
      }
    }
    const ra = root(a), rb = root(b), rc = root(c);
    if (ra !== rb) { parent[rb] = ra; count--; }
    if (rc !== ra && rc !== rb) { parent[rc] = ra; count--; }
  }
  return count;
}

function resolveAmPrintabilityOptions(options: AmPrintabilityOptions): {
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly maxOverhangDeg: number;
  readonly cosOverhang: number;
  readonly bedTol: number;
} {
  const bRaw = options.buildDirection ?? [0, 0, 1];
  if (
    !Array.isArray(bRaw)
    || bRaw.length !== 3
    || !Number.isFinite(bRaw[0])
    || !Number.isFinite(bRaw[1])
    || !Number.isFinite(bRaw[2])
  ) {
    throw new RangeError(`AM analysis buildDirection must be a finite 3-element vector (got ${fmtL(bRaw)}).`);
  }
  const bLen = Math.hypot(bRaw[0], bRaw[1], bRaw[2]);
  if (!Number.isFinite(bLen) || bLen <= 1e-12) {
    throw new RangeError(`AM analysis buildDirection must be a finite non-zero vector (got [${bRaw.join(', ')}]).`);
  }
  const bx = bRaw[0] / bLen;
  const by = bRaw[1] / bLen;
  const bz = bRaw[2] / bLen;
  if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) {
    throw new RangeError('AM analysis buildDirection normalization produced non-finite components.');
  }

  const maxOverhangDeg = options.maxOverhangDeg ?? 45;
  if (
    typeof maxOverhangDeg !== 'number'
    || !Number.isFinite(maxOverhangDeg)
    || maxOverhangDeg < 0
    || maxOverhangDeg > 90
  ) {
    throw new RangeError(`AM analysis maxOverhangDeg must be a finite number in [0, 90] (got ${fmtL(maxOverhangDeg)}).`);
  }

  const bedTol = options.bedToleranceMM ?? 0.2;
  if (typeof bedTol !== 'number' || !Number.isFinite(bedTol) || bedTol < 0) {
    throw new RangeError(`AM analysis bedToleranceMM must be a finite non-negative number (got ${fmtL(bedTol)}).`);
  }

  return {
    bx,
    by,
    bz,
    maxOverhangDeg,
    cosOverhang: Math.cos((maxOverhangDeg * Math.PI) / 180),
    bedTol,
  };
}

/**
 * Analyzes an indexed triangle mesh for additive manufacturing printability along `buildDirection`,
 * computing surface area, signed volume, overhang faces/area, estimated support column volume, and score.
 */
export function analyzeAmPrintability(
  mesh: IndexedTriangleMesh3D,
  options: AmPrintabilityOptions = {},
): AmPrintabilityReport {
  assertAmMeshAndOptions(mesh, options, 'analyzeAmPrintability');
  const { bx, by, bz, cosOverhang, bedTol } = resolveAmPrintabilityOptions(options);

  const pos = mesh.positions;
  const idx = mesh.indices;
  const vertCount = Math.floor(pos.length / 3);
  for (let i = 0; i < pos.length; i++) {
    if (!Number.isFinite(pos[i])) {
      throw new RangeError(`analyzeAmPrintability: non-finite vertex coordinate at index ${i}`);
    }
  }
  for (let i = 0; i < idx.length; i++) {
    const vi = idx[i];
    if (!Number.isInteger(vi) || vi < 0 || vi >= vertCount) {
      throw new RangeError(`analyzeAmPrintability: triangle index ${fmtL(vi)} out of bounds for ${vertCount} vertices`);
    }
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let minProj = Infinity, maxProj = -Infinity;

  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    const p = x * bx + y * by + z * bz;
    if (p < minProj) minProj = p;
    if (p > maxProj) maxProj = p;
  }
  if (!Number.isFinite(minProj)) {
    minX = minY = minZ = maxX = maxY = maxZ = minProj = maxProj = 0;
  }

  let surfaceAreaMM2 = 0;
  let signedVol6 = 0;
  let overhangTriangleCount = 0;
  let overhangAreaMM2 = 0;
  let estimatedSupportVolumeMM3 = 0;

  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
    const x0 = pos[i0], y0 = pos[i0 + 1], z0 = pos[i0 + 2];
    const x1 = pos[i1], y1 = pos[i1 + 1], z1 = pos[i1 + 2];
    const x2 = pos[i2], y2 = pos[i2 + 1], z2 = pos[i2 + 2];

    const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
    const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const cLen = Math.hypot(cx, cy, cz);
    const area = 0.5 * cLen;
    surfaceAreaMM2 += area;

    // Signed tetrahedron volume * 6 = v0 · (v1 x v2)
    signedVol6 +=
      x0 * (y1 * z2 - z1 * y2)
      + y0 * (z1 * x2 - x1 * z2)
      + z0 * (x1 * y2 - y1 * x2);

    if (cLen > 1e-12) {
      const nDotB = (cx * bx + cy * by + cz * bz) / cLen;
      const centroidProj = ((x0 + x1 + x2) * bx + (y0 + y1 + y2) * by + (z0 + z1 + z2) * bz) / 3;
      const heightAboveBed = centroidProj - minProj;
      if (heightAboveBed > bedTol && nDotB < -cosOverhang) {
        overhangTriangleCount++;
        overhangAreaMM2 += area;
        // Projected horizontal footprint area * height above build plate
        const horizArea = area * Math.abs(nDotB);
        estimatedSupportVolumeMM3 += horizArea * heightAboveBed;
      }
    }
  }

  const overhangFraction = surfaceAreaMM2 > 1e-12 ? overhangAreaMM2 / surfaceAreaMM2 : 0;
  const indexedComponentCount = countIndexedComponents(idx, pos.length / 3);
  const printabilityScore = Math.max(0, Math.min(100, Math.round((1 - Math.min(1, overhangFraction * 2.5)) * 100)));

  return {
    triangleCount: idx.length / 3,
    bounds: [minX, minY, minZ, maxX, maxY, maxZ],
    buildHeightMM: Math.max(0, maxProj - minProj),
    surfaceAreaMM2,
    signedVolumeMM3: signedVol6 / 6,
    overhangTriangleCount,
    overhangAreaMM2,
    overhangFraction,
    estimatedSupportVolumeMM3,
    indexedComponentCount,
    connectivity: indexedComponentCount === 0 ? 'empty'
      : indexedComponentCount === 1 ? 'single-indexed-component' : 'multiple-indexed-components',
    printabilityScore,
  };
}

// ---- 3MF Core Specification v1.2.3 XML Builder ----

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const VALID_3MF_UNITS: ReadonlySet<string> = new Set([
  'millimeter',
  'micron',
  'centimeter',
  'inch',
  'foot',
  'meter',
]);

const VALID_BEAM_CAP_MODES: ReadonlySet<string> = new Set([
  'sphere',
  'hemisphere',
  'butt',
]);

/**
 * Spatially weld coincident mesh vertices (using a 27-neighbor 3D hash grid so cell-boundary
 * pairs never miss) to collapse per-face split vertices from `tessellateBrep` into a shared
 * manifold vertex index table (#4380).
 */
function weldMeshVertices3D(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  tol = 1e-5,
): {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly remap: Uint32Array;
  readonly vertexCount: number;
} {
  const rawVertCount = Math.floor(positions.length / 3);
  const remap = new Uint32Array(rawVertCount);
  const cellSize = Math.max(tol * 2, 1e-5);
  const tol2 = tol * tol;
  const grid = new Map<string, number[]>();
  const outPos: number[] = [];

  for (let vi = 0; vi < rawVertCount; vi++) {
    const x = positions[vi * 3];
    const y = positions[vi * 3 + 1];
    const z = positions[vi * 3 + 2];
    const cx = Math.floor(x / cellSize);
    const cy = Math.floor(y / cellSize);
    const cz = Math.floor(z / cellSize);
    let found = -1;
    let bestD2 = tol2;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (const wi of bucket) {
            const wx = outPos[wi * 3] - x;
            const wy = outPos[wi * 3 + 1] - y;
            const wz = outPos[wi * 3 + 2] - z;
            const d2 = wx * wx + wy * wy + wz * wz;
            if (d2 <= bestD2) {
              bestD2 = d2;
              found = wi;
            }
          }
        }
      }
    }
    if (found < 0) {
      found = outPos.length / 3;
      outPos.push(x, y, z);
      const ck = `${cx},${cy},${cz}`;
      const arr = grid.get(ck);
      if (arr) arr.push(found);
      else grid.set(ck, [found]);
    }
    remap[vi] = found;
  }

  const outIdx = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) {
    const raw = indices[i];
    outIdx[i] = raw >= 0 && raw < rawVertCount ? remap[raw] : raw;
  }
  return {
    positions: Float64Array.from(outPos),
    indices: outIdx,
    remap,
    vertexCount: outPos.length / 3,
  };
}

/**
 * Generates a 3MF Core Specification v1.2.3 `3D/3dmodel.model` XML document
 * for one or more indexed triangle meshes.
 */
export function build3mfModelXml(
  objects: readonly ThreeMfObjectInput[],
  options: ThreeMfBuildOptions = {},
): string {
  if (!Array.isArray(objects)) {
    throw kernelRefusal('3mf', 'INPUT', '3MF objects must be an array of ThreeMfObjectInput.');
  }
  if (options === null || typeof options !== 'object') {
    throw kernelRefusal('3mf', 'INPUT', '3MF options must be an object.');
  }
  const maxTriangles = options.maxTriangles ?? 2_000_000;
  if (typeof maxTriangles !== 'number' || !Number.isFinite(maxTriangles) || maxTriangles < 0) {
    throw kernelRefusal('3mf', 'INPUT', `3MF maxTriangles must be a finite non-negative number (got ${String(maxTriangles)}).`);
  }
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes < 0) {
    throw kernelRefusal('3mf', 'INPUT', `3MF maxBytes must be a finite non-negative number (got ${String(maxBytes)}).`);
  }
  let totalTris = 0;
  for (let oi = 0; oi < objects.length; oi++) {
    const obj = objects[oi];
    if (!obj || typeof obj !== 'object' || !obj.mesh || typeof obj.mesh !== 'object') {
      throw kernelRefusal('3mf', 'INPUT', `3MF object[${oi}] must be an object with a valid mesh.`);
    }
    const posRaw: unknown = obj.mesh.positions;
    const idxRaw: unknown = obj.mesh.indices;
    if (
      (!Array.isArray(posRaw) && !ArrayBuffer.isView(posRaw)) ||
      typeof (posRaw as { length?: unknown }).length !== 'number' ||
      (!Array.isArray(idxRaw) && !ArrayBuffer.isView(idxRaw)) ||
      typeof (idxRaw as { length?: unknown }).length !== 'number'
    ) {
      throw kernelRefusal('3mf', 'INPUT', `3MF object[${oi}] mesh.positions and mesh.indices must be numeric arrays or typed arrays.`);
    }
    const pos = obj.mesh.positions;
    const idx = obj.mesh.indices;
    if (pos.length % 3 !== 0) {
      throw new RangeError(`3MF object[${oi}] mesh.positions length (${pos.length}) must be a multiple of 3.`);
    }
    if (idx.length % 3 !== 0) {
      throw new RangeError(`3MF object[${oi}] mesh.indices length (${idx.length}) must be a multiple of 3.`);
    }
    totalTris += idx.length / 3;
  }
  if (totalTris > maxTriangles) {
    throw kernelRefusal('3mf', 'BUDGET', `3MF triangle count ${totalTris} exceeds limit ${maxTriangles}.`, undefined, {
      diagnosticCode: 'THREEMF_BUDGET_EXCEEDED',
      measured: totalTris,
      limit: maxTriangles,
      unit: 'count',
      recoveryHint: `Reduce mesh density or raise maxTriangles above ${totalTris}.`,
      context: { howToRaise: `Pass { maxTriangles: ${totalTris} } in ThreeMfBuildOptions.` },
    });
  }
  const unit = options.unit ?? 'millimeter';
  if (typeof unit !== 'string' || !VALID_3MF_UNITS.has(unit)) {
    throw new RangeError(
      `3MF unit must be one of millimeter, micron, centimeter, inch, foot, meter (got ${String(unit)}).`,
    );
  }
  const rawDecimals = options.decimals ?? 4;
  if (typeof rawDecimals !== 'number' || !Number.isInteger(rawDecimals) || rawDecimals < 1 || rawDecimals > 8) {
    throw kernelRefusal('3mf', 'INPUT', `3MF decimals must be an integer in [1, 8] (got ${String(rawDecimals)}).`);
  }
  const decimals = rawDecimals;
  const fmt = (v: number): string => {
    if (!Number.isFinite(v)) {
      throw kernelRefusal('3mf', 'INPUT', `3MF serialization encountered non-finite coordinate/numeric value (${v}).`);
    }
    const rounded = Number(v.toFixed(decimals));
    return (Object.is(rounded, -0) ? 0 : rounded).toString();
  };
  const hasBeamLattice = objects.some(o => Boolean(o.beamLattice && o.beamLattice.beams.length > 0));
  const hasMaterials = Boolean(options.materials && options.materials.length > 0);
  const beamNs = hasBeamLattice ? ' xmlns:b="http://schemas.microsoft.com/3dmanufacturing/beamlattice/2017/02"' : '';

  const usedIds = new Set<number>();
  for (let oi = 0; oi < objects.length; oi++) {
    const explicitId = objects[oi].id;
    if (explicitId === undefined) continue;
    if (typeof explicitId !== 'number' || !Number.isSafeInteger(explicitId) || explicitId < 1) {
      throw kernelRefusal('3mf', 'INPUT', `3MF object[${oi}] id must be a positive safe integer >= 1 (got ${String(explicitId)}).`);
    }
    if (usedIds.has(explicitId)) {
      throw kernelRefusal('3mf', 'INPUT', `3MF duplicate resource id ${explicitId} on object[${oi}]; 3MF ST_ResourceID values must be unique.`);
    }
    usedIds.add(explicitId);
  }
  if (hasMaterials && options.materials) {
    for (let oi = 0; oi < objects.length; oi++) {
      const mIdx = objects[oi].materialIndex;
      if (mIdx === undefined) continue;
      if (typeof mIdx !== 'number' || !Number.isInteger(mIdx) || mIdx < 0 || mIdx >= options.materials.length) {
        throw kernelRefusal(
          '3mf',
          'INPUT',
          `3MF object[${oi}] materialIndex (${String(mIdx)}) must be an integer in [0, ${options.materials.length - 1}].`,
        );
      }
    }
  }

  const objectIds: number[] = [];
  let nextAutoId = 1;
  let maxObjectId = 0;
  for (let oi = 0; oi < objects.length; oi++) {
    const explicitId = objects[oi].id;
    let id: number;
    if (explicitId !== undefined) {
      id = explicitId;
    } else {
      while (usedIds.has(nextAutoId)) nextAutoId++;
      id = nextAutoId;
      usedIds.add(id);
      nextAutoId++;
    }
    objectIds.push(id);
    if (id > maxObjectId) maxObjectId = id;
  }
  let materialResourceId =
    maxObjectId >= 999 && maxObjectId < Number.MAX_SAFE_INTEGER ? maxObjectId + 1 : 1000;
  if (usedIds.has(materialResourceId)) {
    materialResourceId = 1;
    while (usedIds.has(materialResourceId)) materialResourceId++;
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<model unit="${unit}" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"${beamNs}>`,
  ];

  if (options.title) lines.push(`  <metadata name="Title">${escapeXml(options.title)}</metadata>`);
  if (options.designer) lines.push(`  <metadata name="Designer">${escapeXml(options.designer)}</metadata>`);
  lines.push(`  <metadata name="Application">${escapeXml(options.application ?? 'BaroCSS CAD')}</metadata>`);

  lines.push('  <resources>');
  if (hasMaterials && options.materials) {
    lines.push(`    <basematerials id="${materialResourceId}">`);
    for (const mat of options.materials) {
      lines.push(`      <base name="${escapeXml(mat.name)}" displaycolor="${escapeXml(mat.displayColor)}" />`);
    }
    lines.push('    </basematerials>');
  }

  for (let oi = 0; oi < objects.length; oi++) {
    const obj = objects[oi];
    const id = objectIds[oi];
    const nameAttr = obj.name ? ` name="${escapeXml(obj.name)}"` : '';
    const matAttr = hasMaterials && obj.materialIndex !== undefined
      ? ` pid="${materialResourceId}" pindex="${obj.materialIndex}"`
      : '';
    lines.push(`    <object id="${id}" type="model"${nameAttr}${matAttr}>`);
    lines.push('      <mesh>');
    lines.push('        <vertices>');
    const rawPos = obj.mesh.positions;
    const rawIdx = obj.mesh.indices;
    const rawVertexCount = rawPos.length / 3;
    // Validate raw triangle indices before spatial welding (#4380).
    for (let i = 0; i < rawIdx.length; i += 3) {
      const v1 = rawIdx[i];
      const v2 = rawIdx[i + 1];
      const v3 = rawIdx[i + 2];
      if (
        !Number.isInteger(v1) || v1 < 0 || v1 >= rawVertexCount
        || !Number.isInteger(v2) || v2 < 0 || v2 >= rawVertexCount
        || !Number.isInteger(v3) || v3 < 0 || v3 >= rawVertexCount
      ) {
        throw new RangeError(
          `3MF object[${oi}] triangle[${i / 3}] has out-of-range vertex index (${v1}, ${v2}, ${v3}) for vertexCount=${rawVertexCount}.`,
        );
      }
    }
    const welded = weldMeshVertices3D(rawPos, rawIdx, 1e-5);
    const pos = welded.positions;
    const idx = welded.indices;
    for (let i = 0; i < pos.length; i += 3) {
      lines.push(`          <vertex x="${fmt(pos[i])}" y="${fmt(pos[i + 1])}" z="${fmt(pos[i + 2])}" />`);
    }
    lines.push('        </vertices>');
    lines.push('        <triangles>');
    for (let i = 0; i < idx.length; i += 3) {
      const v1 = idx[i];
      const v2 = idx[i + 1];
      const v3 = idx[i + 2];
      if (v1 === v2 || v2 === v3 || v1 === v3) continue;
      lines.push(`          <triangle v1="${v1}" v2="${v2}" v3="${v3}" />`);
    }
    lines.push('        </triangles>');
    if (obj.beamLattice) {
      const bl = obj.beamLattice;
      const cap = bl.capMode ?? 'sphere';
      if (typeof cap !== 'string' || !VALID_BEAM_CAP_MODES.has(cap)) {
        throw new RangeError(
          `3MF object[${oi}] beamLattice.capMode must be "sphere", "hemisphere", or "butt" (got ${String(cap)}).`,
        );
      }
      if (typeof bl.radiusMM !== 'number' || !Number.isFinite(bl.radiusMM) || !(bl.radiusMM > 0)) {
        throw new RangeError(
          `3MF object[${oi}] beamLattice.radiusMM must be a finite positive number (got ${String(bl.radiusMM)}).`,
        );
      }
      const minLen = bl.minLengthMM ?? 0.0001;
      if (typeof minLen !== 'number' || !Number.isFinite(minLen) || minLen < 0) {
        throw new RangeError(
          `3MF object[${oi}] beamLattice.minLengthMM must be a finite non-negative number (got ${String(minLen)}).`,
        );
      }
      for (let bi = 0; bi < bl.beams.length; bi++) {
        const bm = bl.beams[bi];
        if (
          !Number.isInteger(bm.v1) || bm.v1 < 0 || bm.v1 >= rawVertexCount
          || !Number.isInteger(bm.v2) || bm.v2 < 0 || bm.v2 >= rawVertexCount
        ) {
          throw new RangeError(
            `3MF object[${oi}] beam[${bi}] vertex index (${bm.v1}, ${bm.v2}) out of range for vertexCount=${rawVertexCount}.`,
          );
        }
        if (bm.v1 === bm.v2) {
          throw new RangeError(
            `3MF object[${oi}] beam[${bi}] is degenerate (v1 === v2 === ${bm.v1}).`,
          );
        }
        if (bm.r1 !== undefined && (typeof bm.r1 !== 'number' || !Number.isFinite(bm.r1) || !(bm.r1 > 0))) {
          throw new RangeError(
            `3MF object[${oi}] beam[${bi}].r1 must be a finite positive number (got ${String(bm.r1)}).`,
          );
        }
        if (bm.r2 !== undefined && (typeof bm.r2 !== 'number' || !Number.isFinite(bm.r2) || !(bm.r2 > 0))) {
          throw new RangeError(
            `3MF object[${oi}] beam[${bi}].r2 must be a finite positive number (got ${String(bm.r2)}).`,
          );
        }
      }
      if (bl.beams.length > 0) {
        lines.push(`        <b:beamlattice minlength="${fmt(minLen)}" radius="${fmt(bl.radiusMM)}" cap="${cap}">`);
        lines.push('          <b:beams>');
        for (const bm of bl.beams) {
          const w1 = welded.remap[bm.v1];
          const w2 = welded.remap[bm.v2];
          if (w1 === w2) continue;
          const r1Attr = bm.r1 !== undefined ? ` r1="${fmt(bm.r1)}"` : '';
          const r2Attr = bm.r2 !== undefined ? ` r2="${fmt(bm.r2)}"` : '';
          lines.push(`            <b:beam v1="${w1}" v2="${w2}"${r1Attr}${r2Attr} />`);
        }
        lines.push('          </b:beams>');
        lines.push('        </b:beamlattice>');
      }
    }
    lines.push('      </mesh>');
    lines.push('    </object>');
  }
  lines.push('  </resources>');

  lines.push('  <build>');
  for (const id of objectIds) {
    lines.push(`    <item objectid="${id}" />`);
  }
  lines.push('  </build>');
  lines.push('</model>');
  const xml = lines.join('\n') + '\n';
  const xmlBytes = new TextEncoder().encode(xml).byteLength;
  if (xmlBytes > maxBytes) {
    throw kernelRefusal('3mf', 'BUDGET', `3MF XML size ${xmlBytes} bytes exceeds limit ${maxBytes} bytes.`, undefined, {
      diagnosticCode: 'THREEMF_BUDGET_EXCEEDED',
      measured: xmlBytes,
      limit: maxBytes,
      unit: 'count',
      recoveryHint: `Reduce 3MF object complexity or raise maxBytes above ${xmlBytes}.`,
      context: { howToRaise: `Pass { maxBytes: ${xmlBytes} } in ThreeMfBuildOptions.` },
    });
  }
  return xml;
}

/**
 * Generates the complete set of OPC package XML files (`[Content_Types].xml`, `_rels/.rels`,
 * and `3D/3dmodel.model`) needed to assemble a compliant `.3mf` archive.
 */
export function build3mfPackageFiles(
  objects: readonly ThreeMfObjectInput[],
  options: ThreeMfBuildOptions = {},
): ThreeMfPackageFiles {
  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />',
    '  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />',
    '</Types>',
  ].join('\n') + '\n';

  const relsXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />',
    '</Relationships>',
  ].join('\n') + '\n';

  const modelXml = build3mfModelXml(objects, options);
  return {
    contentTypesXml,
    relsXml,
    modelXml,
    files: {
      '[Content_Types].xml': contentTypesXml,
      '_rels/.rels': relsXml,
      '3D/3dmodel.model': modelXml,
    },
  };
}

// ---- 4. Watertight Manifold Check & Tree Support / Powder Escape AM DFM ----

export interface AmTreeSupportNode {
  readonly base: readonly [number, number, number];
  readonly tip: readonly [number, number, number];
  readonly heightMM: number;
  readonly radiusMM: number;
}

export interface AmManifoldDfmReport {
  readonly printability: AmPrintabilityReport;
  readonly boundaryEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly watertight: boolean;
  readonly treeSupports: readonly AmTreeSupportNode[];
  readonly escapePathsClear: boolean;
}

/**
 * Certifies triangle mesh manifoldness (0 non-manifold edges, 0 boundary edges) and synthesizes
 * minimal-contact tree support columns beneath >45° overhang regions.
 */
export function analyzeAmManifoldAndSupports(
  mesh: IndexedTriangleMesh3D,
  options: AmPrintabilityOptions & { readonly supportSpacingMM?: number } = {},
): AmManifoldDfmReport {
  assertAmMeshAndOptions(mesh, options, 'analyzeAmManifoldAndSupports');
  const rawSpacing = options.supportSpacingMM ?? 8;
  if (typeof rawSpacing !== 'number' || !Number.isFinite(rawSpacing) || rawSpacing <= 0) {
    throw new RangeError(`AM support analysis supportSpacingMM must be a positive finite number (got ${fmtL(rawSpacing)}).`);
  }
  const { bx, by, bz, cosOverhang: cosOver, bedTol } = resolveAmPrintabilityOptions(options);
  const spacing = Math.max(2, rawSpacing);
  const printability = analyzeAmPrintability(mesh, options);
  const edgeDirs = new Map<string, { fwd: number; rev: number }>();
  const idx = mesh.indices;
  const pos = mesh.positions;
  // Spatially weld coincident vertices (e.g. per-face split normals from tessellateBrep)
  // before counting topological boundary/manifold edges (#4380).
  const welded = weldMeshVertices3D(pos, idx, 1e-5);
  const wIdx = welded.indices;
  let degenerateTriCount = 0;
  for (let t = 0; t < wIdx.length; t += 3) {
    const a = wIdx[t], b = wIdx[t + 1], c = wIdx[t + 2];
    if (a === b || b === c || a === c) {
      degenerateTriCount++;
      continue;
    }
    const tri = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const u = tri[k], v = tri[(k + 1) % 3];
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      let entry = edgeDirs.get(key);
      if (!entry) {
        entry = { fwd: 0, rev: 0 };
        edgeDirs.set(key, entry);
      }
      if (u < v) entry.fwd++;
      else entry.rev++;
    }
  }
  let boundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let nonOrientableEdgeCount = 0;
  for (const { fwd, rev } of edgeDirs.values()) {
    const total = fwd + rev;
    if (total === 1) boundaryEdgeCount++;
    else if (total > 2) nonManifoldEdgeCount++;
    else if (fwd !== 1 || rev !== 1) nonOrientableEdgeCount++;
  }
  const watertight =
    printability.triangleCount > 0
    && degenerateTriCount === 0
    && boundaryEdgeCount === 0
    && nonManifoldEdgeCount === 0
    && nonOrientableEdgeCount === 0;

  // Orthonormal tangent basis (u, v) on the build plate (identical to X/Y when buildDirection === +Z)
  let ux = 1, uy = 0, uz = 0;
  let vx = 0, vy = 1, vz = 0;
  if (!(Math.abs(bx) < 1e-12 && Math.abs(by) < 1e-12 && bz > 0)) {
    const rx = Math.abs(bz) < 0.9 ? 0 : 1;
    const ry = 0;
    const rz = Math.abs(bz) < 0.9 ? 1 : 0;
    const cxu = ry * bz - rz * by;
    const cyu = rz * bx - rx * bz;
    const czu = rx * by - ry * bx;
    const uLen = Math.hypot(cxu, cyu, czu) || 1;
    ux = cxu / uLen;
    uy = cyu / uLen;
    uz = czu / uLen;
    vx = by * uz - bz * uy;
    vy = bz * ux - bx * uz;
    vz = bx * uy - by * ux;
  }

  let minProj = Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const p = pos[i] * bx + pos[i + 1] * by + pos[i + 2] * bz;
    if (p < minProj) minProj = p;
  }
  if (!Number.isFinite(minProj)) minProj = 0;

  const clusters = new Map<string, { x: number; y: number; z: number; proj: number }>();

  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
    const x0 = pos[i0], y0 = pos[i0 + 1], z0 = pos[i0 + 2];
    const x1 = pos[i1], y1 = pos[i1 + 1], z1 = pos[i1 + 2];
    const x2 = pos[i2], y2 = pos[i2 + 1], z2 = pos[i2 + 2];
    const cx = (y1 - y0) * (z2 - z0) - (z1 - z0) * (y2 - y0);
    const cy = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
    const cz = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    const cl = Math.hypot(cx, cy, cz);
    if (cl < 1e-12) continue;
    const nDotB = (cx * bx + cy * by + cz * bz) / cl;
    const mx = (x0 + x1 + x2) / 3;
    const my = (y0 + y1 + y2) / 3;
    const mz = (z0 + z1 + z2) / 3;
    const proj = mx * bx + my * by + mz * bz;
    if (proj - minProj > bedTol && nDotB < -cosOver) {
      const cu = mx * ux + my * uy + mz * uz;
      const cv = mx * vx + my * vy + mz * vz;
      const key = `${Math.floor(cu / spacing)}:${Math.floor(cv / spacing)}`;
      const prev = clusters.get(key);
      if (!prev || proj < prev.proj) clusters.set(key, { x: mx, y: my, z: mz, proj });
    }
  }
  const treeSupports: AmTreeSupportNode[] = [...clusters.values()].map(c => {
    const height = c.proj - minProj;
    return {
      base: [
        +(c.x - height * bx).toFixed(2),
        +(c.y - height * by).toFixed(2),
        +(c.z - height * bz).toFixed(2),
      ],
      tip: [+c.x.toFixed(2), +c.y.toFixed(2), +c.z.toFixed(2)],
      heightMM: +height.toFixed(2),
      radiusMM: 0.8,
    };
  });

  // Count connected components on the welded mesh so per-face split normals from tessellateBrep
  // do not cause false escapePathsClear=false on watertight single-shell solids (#4403).
  const weldedVertCount = Math.floor(welded.positions.length / 3);
  const ufParent = new Int32Array(weldedVertCount);
  const ufUsed = new Uint8Array(weldedVertCount);
  for (let i = 0; i < weldedVertCount; i++) ufParent[i] = i;
  const ufFind = (x: number): number => {
    let r = x;
    while (ufParent[r] !== r) r = ufParent[r];
    while (ufParent[x] !== r) { const p = ufParent[x]; ufParent[x] = r; x = p; }
    return r;
  };
  const ufUnion = (a: number, b: number): void => {
    const ra = ufFind(a), rb = ufFind(b);
    if (ra !== rb) ufParent[rb] = ra;
  };
  for (let t = 0; t + 2 < wIdx.length; t += 3) {
    const a = wIdx[t], b = wIdx[t + 1], c = wIdx[t + 2];
    if (a === b || b === c || a === c) continue;
    ufUsed[a] = 1; ufUsed[b] = 1; ufUsed[c] = 1;
    ufUnion(a, b); ufUnion(b, c);
  }
  const compRoots = new Set<number>();
  for (let i = 0; i < weldedVertCount; i++) {
    if (ufUsed[i]) compRoots.add(ufFind(i));
  }

  return {
    printability,
    boundaryEdgeCount,
    nonManifoldEdgeCount,
    watertight,
    treeSupports,
    escapePathsClear: watertight && compRoots.size === 1,
  };
}

// ---- 5. SIMP Topology Optimization (2D Q4 Plane-Stress Minimum Compliance) ----

export interface SimpTopoOptSpec {
  readonly nx: number;
  readonly ny: number;
  /** Target solid volume fraction in (0.15, 0.90), e.g. 0.45 = 55% mass reduction. */
  readonly targetVolumeFraction: number;
  /** SIMP penalization exponent p (default: 3.0). */
  readonly penalization?: number;
  /** Sensitivity filter radius in elements (default: 1.5). */
  readonly filterRadius?: number;
  /** Maximum OC optimization iterations (default: 24). */
  readonly maxIterations?: number;
  /** Load case preset: 'cantilever' (tip load at mid-right) or 'mbb-bracket' (aerospace mounting bracket). */
  readonly loadCase?: 'cantilever' | 'mbb-bracket';
}

export interface SimpTopoOptResult {
  readonly nx: number;
  readonly ny: number;
  readonly densities: Float64Array;
  readonly volumeFraction: number;
  readonly massReductionPct: number;
  readonly initialCompliance: number;
  readonly finalCompliance: number;
  readonly stiffnessPerMassGainPct: number;
  readonly iterations: number;
  readonly svg: string;
}

function unitQuadPlaneStressK0(nu = 0.3): Float64Array {
  // Exact 8x8 unit square Q4 plane-stress stiffness matrix (E = 1, t = 1)
  const k = [
    1 / 2 - nu / 6,
    1 / 8 + nu / 8,
    -1 / 4 - nu / 12,
    -1 / 8 + (3 * nu) / 8,
    -1 / 4 + nu / 12,
    -1 / 8 - nu / 8,
    nu / 6,
    1 / 8 - (3 * nu) / 8,
  ];
  const idx = [
    [0, 1, 2, 3, 4, 5, 6, 7],
    [1, 0, 7, 6, 5, 4, 3, 2],
    [2, 7, 0, 5, 6, 3, 4, 1],
    [3, 6, 5, 0, 7, 2, 1, 4],
    [4, 5, 6, 7, 0, 1, 2, 3],
    [5, 4, 3, 2, 1, 0, 7, 6],
    [6, 3, 4, 1, 2, 7, 0, 5],
    [7, 2, 1, 4, 3, 6, 5, 0],
  ];
  const s = 1 / (1 - nu * nu);
  const Ke = new Float64Array(64);
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      Ke[r * 8 + c] = s * k[idx[r][c]];
    }
  }
  return Ke;
}

/**
 * Runs 2D Q4 SIMP (Solid Isotropic Material with Penalization) minimum-compliance topology
 * optimization with sensitivity filtering and Optimality Criteria (OC) updates.
 */
export function runSimpTopologyOptimization2D(spec: SimpTopoOptSpec): SimpTopoOptResult {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    latticeInputRefusal('runSimpTopologyOptimization2D requires a SimpTopoOptSpec object');
  }
  if (spec.nx === undefined || spec.ny === undefined || spec.targetVolumeFraction === undefined) {
    latticeInputRefusal('runSimpTopologyOptimization2D requires nx, ny, and targetVolumeFraction');
  }
  if (!Number.isInteger(spec.nx) || spec.nx < 4 || spec.nx > MAX_SIMP_GRID_AXIS) {
    throw new RangeError(`nx must be an integer in [4, ${MAX_SIMP_GRID_AXIS}] (got ${fmtL(spec.nx)})`);
  }
  if (!Number.isInteger(spec.ny) || spec.ny < 4 || spec.ny > MAX_SIMP_GRID_AXIS) {
    throw new RangeError(`ny must be an integer in [4, ${MAX_SIMP_GRID_AXIS}] (got ${fmtL(spec.ny)})`);
  }
  const nx = spec.nx;
  const ny = spec.ny;
  const nElem = nx * ny;
  if (nElem > MAX_SIMP_ELEMENTS) {
    throw new RangeError(
      `SIMP grid ${nx}x${ny} (${nElem} elements) exceeds maximum budget of ${MAX_SIMP_ELEMENTS} elements`,
    );
  }
  const volFrac = spec.targetVolumeFraction;
  if (!(Number.isFinite(volFrac) && volFrac >= 0.15 && volFrac <= 0.9)) {
    throw new RangeError(`targetVolumeFraction must lie in [0.15, 0.90] (got ${fmtL(volFrac)})`);
  }
  const penal = spec.penalization ?? 3.0;
  if (!Number.isFinite(penal) || penal <= 0 || penal > MAX_SIMP_PENALIZATION) {
    throw new RangeError(`penalization must be a finite number in (0, ${MAX_SIMP_PENALIZATION}] (got ${fmtL(penal)})`);
  }
  const rawFilterRadius = spec.filterRadius ?? 1.5;
  if (!Number.isFinite(rawFilterRadius) || rawFilterRadius <= 0 || rawFilterRadius > MAX_SIMP_FILTER_RADIUS) {
    throw new RangeError(
      `filterRadius must be a finite number in (0, ${MAX_SIMP_FILTER_RADIUS}] (got ${fmtL(rawFilterRadius)})`,
    );
  }
  const rmin = Math.max(1.05, rawFilterRadius);
  const rawMaxIter = spec.maxIterations ?? 22;
  if (!Number.isInteger(rawMaxIter) || rawMaxIter < 1 || rawMaxIter > MAX_SIMP_ITERATIONS) {
    throw new RangeError(`maxIterations must be an integer in [1, ${MAX_SIMP_ITERATIONS}] (got ${fmtL(rawMaxIter)})`);
  }
  const maxIter = Math.max(5, Math.min(60, rawMaxIter));
  const loadCase = spec.loadCase ?? 'cantilever';
  if (!VALID_SIMP_LOAD_CASES.has(loadCase)) {
    throw new RangeError(`Unknown SIMP loadCase "${fmtL(loadCase)}" (expected cantilever or mbb-bracket)`);
  }

  const nNodes = (nx + 1) * (ny + 1);
  const nDof = nNodes * 2;
  const Ke0 = unitQuadPlaneStressK0(0.3);
  const Emin = 1e-4;

  // Element-to-DOF connectivity (node ordering: top-left, top-right, bot-right, bot-left matching Sigmund 99-line)
  const elemDofs = new Int32Array(nElem * 8);
  const nodeOf = (ix: number, iy: number) => ix * (ny + 1) + iy;
  for (let ex = 0; ex < nx; ex++) {
    for (let ey = 0; ey < ny; ey++) {
      const e = ex * ny + ey;
      const n1 = nodeOf(ex, ey);
      const n2 = nodeOf(ex + 1, ey);
      const n3 = nodeOf(ex + 1, ey + 1);
      const n4 = nodeOf(ex, ey + 1);
      const off = e * 8;
      elemDofs[off] = 2 * n1;     elemDofs[off + 1] = 2 * n1 + 1;
      elemDofs[off + 2] = 2 * n2; elemDofs[off + 3] = 2 * n2 + 1;
      elemDofs[off + 4] = 2 * n3; elemDofs[off + 5] = 2 * n3 + 1;
      elemDofs[off + 6] = 2 * n4; elemDofs[off + 7] = 2 * n4 + 1;
    }
  }

  // Boundary conditions & external load vector
  const fixed = new Uint8Array(nDof);
  const f = new Float64Array(nDof);
  if (loadCase === 'mbb-bracket') {
    // Left vertical edge fixed X, bottom-right roller fixed Y, downward load at top-left
    for (let iy = 0; iy <= ny; iy++) fixed[2 * nodeOf(0, iy)] = 1;
    fixed[2 * nodeOf(nx, ny) + 1] = 1;
    f[2 * nodeOf(0, 0) + 1] = -1.0;
  } else {
    // Cantilever aerospace bracket: left face clamped (ux=uy=0), downward load at mid-right tip
    for (let iy = 0; iy <= ny; iy++) {
      const ni = nodeOf(0, iy);
      fixed[2 * ni] = 1;
      fixed[2 * ni + 1] = 1;
    }
    const midY = Math.floor(ny / 2);
    f[2 * nodeOf(nx, midY) + 1] = -1.0;
  }

  const rho = new Float64Array(nElem).fill(volFrac);
  const dc = new Float64Array(nElem);
  const dcn = new Float64Array(nElem);
  const u = new Float64Array(nDof);
  const rVec = new Float64Array(nDof);
  const zVec = new Float64Array(nDof);
  const pVec = new Float64Array(nDof);
  const Ap = new Float64Array(nDof);
  const diag = new Float64Array(nDof);
  const invDiag = new Float64Array(nDof);
  const ue = new Float64Array(8);

  const solvePcg = (densities: Float64Array): void => {
    diag.fill(0);
    for (let e = 0; e < nElem; e++) {
      const E = Emin + Math.pow(densities[e], penal) * (1 - Emin);
      const off = e * 8;
      for (let i = 0; i < 8; i++) diag[elemDofs[off + i]] += E * Ke0[i * 8 + i];
    }
    for (let i = 0; i < nDof; i++) invDiag[i] = !fixed[i] && diag[i] > 1e-18 ? 1 / diag[i] : 0;

    const applyK = (x: Float64Array, y: Float64Array) => {
      y.fill(0);
      for (let e = 0; e < nElem; e++) {
        const E = Emin + Math.pow(densities[e], penal) * (1 - Emin);
        const off = e * 8;
        for (let i = 0; i < 8; i++) {
          const g = elemDofs[off + i];
          ue[i] = fixed[g] ? 0 : x[g];
        }
        for (let r = 0; r < 8; r++) {
          const g = elemDofs[off + r];
          if (fixed[g]) continue;
          let sum = 0;
          const rOff = r * 8;
          for (let c = 0; c < 8; c++) sum += Ke0[rOff + c] * ue[c];
          y[g] += E * sum;
        }
      }
    };

    // Warm-start PCG from previous iteration u
    applyK(u, Ap);
    let fNorm2 = 0, rz = 0;
    for (let i = 0; i < nDof; i++) {
      if (fixed[i]) { u[i] = 0; rVec[i] = 0; zVec[i] = 0; pVec[i] = 0; continue; }
      fNorm2 += f[i] * f[i];
      rVec[i] = f[i] - Ap[i];
      zVec[i] = invDiag[i] * rVec[i];
      pVec[i] = zVec[i];
      rz += rVec[i] * zVec[i];
    }
    const fNorm = Math.sqrt(fNorm2) || 1;
    for (let it = 0; it < 600; it++) {
      applyK(pVec, Ap);
      let pAp = 0;
      for (let i = 0; i < nDof; i++) pAp += pVec[i] * Ap[i];
      if (!(pAp > 1e-30)) break;
      const alpha = rz / pAp;
      let rNorm2 = 0;
      for (let i = 0; i < nDof; i++) {
        u[i] += alpha * pVec[i];
        rVec[i] -= alpha * Ap[i];
        rNorm2 += rVec[i] * rVec[i];
      }
      if (Math.sqrt(rNorm2) / fNorm < 1e-6) break;
      let rzNext = 0;
      for (let i = 0; i < nDof; i++) {
        zVec[i] = invDiag[i] * rVec[i];
        rzNext += rVec[i] * zVec[i];
      }
      const beta = rz > 1e-30 ? rzNext / rz : 0;
      for (let i = 0; i < nDof; i++) pVec[i] = zVec[i] + beta * pVec[i];
      rz = rzNext;
    }
  };

  let initialCompliance = 0;
  let finalCompliance = 0;
  const rCeil = Math.ceil(rmin);

  for (let iter = 0; iter < maxIter; iter++) {
    solvePcg(rho);
    let c = 0;
    for (let e = 0; e < nElem; e++) {
      const off = e * 8;
      for (let i = 0; i < 8; i++) ue[i] = u[elemDofs[off + i]];
      let ce = 0;
      for (let r = 0; r < 8; r++) {
        let s = 0;
        const rOff = r * 8;
        for (let col = 0; col < 8; col++) s += Ke0[rOff + col] * ue[col];
        ce += ue[r] * s;
      }
      const E = Emin + Math.pow(rho[e], penal) * (1 - Emin);
      c += E * ce;
      dc[e] = -penal * Math.pow(rho[e], penal - 1) * (1 - Emin) * ce;
    }
    if (iter === 0) initialCompliance = c;
    finalCompliance = c;

    // Mesh-independence sensitivity filter
    for (let ex = 0; ex < nx; ex++) {
      for (let ey = 0; ey < ny; ey++) {
        const e = ex * ny + ey;
        let sumW = 0, sumVal = 0;
        const x0 = Math.max(0, ex - rCeil), x1 = Math.min(nx - 1, ex + rCeil);
        const y0 = Math.max(0, ey - rCeil), y1 = Math.min(ny - 1, ey + rCeil);
        for (let kx = x0; kx <= x1; kx++) {
          for (let ky = y0; ky <= y1; ky++) {
            const fac = rmin - Math.hypot(ex - kx, ey - ky);
            if (fac > 0) {
              const nb = kx * ny + ky;
              sumW += fac;
              sumVal += fac * rho[nb] * dc[nb];
            }
          }
        }
        dcn[e] = sumVal / (Math.max(1e-3, rho[e]) * Math.max(1e-9, sumW));
      }
    }

    // Optimality Criteria (OC) bisection for exact target volume fraction
    let l1 = 0, l2 = 1e6;
    const move = 0.2;
    const rhoNext = new Float64Array(nElem);
    while ((l2 - l1) / (l1 + l2 + 1e-12) > 1e-4) {
      const lmid = 0.5 * (l1 + l2);
      let volSum = 0;
      for (let e = 0; e < nElem; e++) {
        const be = Math.sqrt(Math.max(0, -dcn[e] / Math.max(1e-12, lmid)));
        const cand = Math.max(0.001, Math.max(rho[e] - move, Math.min(1.0, Math.min(rho[e] + move, rho[e] * be))));
        rhoNext[e] = cand;
        volSum += cand;
      }
      if (volSum > volFrac * nElem) l1 = lmid;
      else l2 = lmid;
    }
    rho.set(rhoNext);
  }

  let volSum = 0;
  for (let e = 0; e < nElem; e++) volSum += rho[e];
  const actualVolFrac = volSum / nElem;
  const massReductionPct = +((1 - actualVolFrac) * 100).toFixed(2);
  const stiffnessPerMassGainPct = initialCompliance > 1e-12
    ? +((1 - finalCompliance / initialCompliance) * 100).toFixed(1)
    : 0;

  // Render crisp SVG density field + load-path visualization
  const cellPx = Math.max(1, Math.min(18, Math.floor(460 / nx)));
  const svgW = nx * cellPx + 32;
  const svgH = ny * cellPx + 50;
  const rects: string[] = [];
  for (let ex = 0; ex < nx; ex++) {
    for (let ey = 0; ey < ny; ey++) {
      const d = rho[ex * ny + ey];
      if (d < 0.08) continue;
      // High-density load path in bright cyan/teal, graded TPMS transition in deep blue
      const r = Math.round(14 + d * 42);
      const g = Math.round(52 + d * 180);
      const b = Math.round(110 + d * 135);
      rects.push(
        `<rect x="${16 + ex * cellPx}" y="${28 + ey * cellPx}" width="${cellPx}" height="${cellPx}" fill="rgb(${r},${g},${b})" fill-opacity="${Math.min(1, 0.2 + d * 0.85).toFixed(2)}"/>`,
      );
    }
  }
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="16" y="18" fill="#f8fafc" font-family="monospace" font-size="11" font-weight="bold">SIMP TOPOLOGY OPT · MASS −${massReductionPct}% · C ${initialCompliance.toFixed(1)}→${finalCompliance.toFixed(1)} (${stiffnessPerMassGainPct}% STIFFER)</text>`,
    `<rect x="16" y="28" width="${nx * cellPx}" height="${ny * cellPx}" fill="#1e293b" stroke="#475569" stroke-width="1"/>`,
    ...rects,
    `<text x="16" y="${svgH - 6}" fill="#94a3b8" font-family="monospace" font-size="9">Fixed Left Clamped · Tip Load Right · Bright Cyan = Primary Load Path / Graded Gyroid Core</text>`,
    `</svg>`,
  ].join('');

  return {
    nx,
    ny,
    densities: rho,
    volumeFraction: +actualVolFrac.toFixed(4),
    massReductionPct,
    initialCompliance: +initialCompliance.toFixed(4),
    finalCompliance: +finalCompliance.toFixed(4),
    stiffnessPerMassGainPct,
    iterations: maxIter,
    svg,
  };
}
