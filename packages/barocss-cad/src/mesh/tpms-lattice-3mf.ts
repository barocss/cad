// #1564: Additive Manufacturing TPMS Implicit Lattice Generator (Gyroid / Schwarz-P / Schwarz-D / Lidinoid),
// Marching-Tetrahedra Extraction, Overhang/Support Printability Analyzer, and 3MF Core Spec XML Builder.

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

export interface ThreeMfObjectInput {
  readonly id?: number;
  readonly name?: string;
  readonly mesh: IndexedTriangleMesh3D;
}

export interface ThreeMfBuildOptions {
  readonly title?: string;
  readonly designer?: string;
  readonly application?: string;
  readonly unit?: 'millimeter' | 'micron' | 'centimeter' | 'inch' | 'foot' | 'meter';
  readonly decimals?: number;
}

export interface ThreeMfPackageFiles {
  readonly contentTypesXml: string;
  readonly relsXml: string;
  readonly modelXml: string;
  readonly files: Readonly<Record<string, string>>;
}

// ---- TPMS Implicit Evaluators ----

/**
 * Evaluates a canonical Triply Periodic Minimal Surface (TPMS) implicit function f(x, y, z)
 * with periodic cell dimensions `(cx, cy, cz)` in mm. Zero-level set f = 0 is the minimal surface.
 */
export function evaluateTpmsField(
  kind: TpmsKind,
  x: number,
  y: number,
  z: number,
  cellSizeMM: number | readonly [number, number, number],
): number {
  const cx = typeof cellSizeMM === 'number' ? cellSizeMM : cellSizeMM[0];
  const cy = typeof cellSizeMM === 'number' ? cellSizeMM : cellSizeMM[1];
  const cz = typeof cellSizeMM === 'number' ? cellSizeMM : cellSizeMM[2];
  const X = (2 * Math.PI * x) / Math.max(1e-6, cx);
  const Y = (2 * Math.PI * y) / Math.max(1e-6, cy);
  const Z = (2 * Math.PI * z) / Math.max(1e-6, cz);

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

/**
 * Generates an indexed watertight triangle mesh of a TPMS lattice inside `spec.bounds`
 * (optionally clipped by `spec.domainSdf <= 0`) using ambiguity-free Marching Tetrahedra.
 */
export function generateTpmsLatticeMesh(spec: TpmsLatticeSpec): TpmsLatticeResult {
  const mode: TpmsSolidMode = spec.mode ?? 'sheet';
  const [minX, minY, minZ, maxX, maxY, maxZ] = spec.bounds;
  const [nx, ny, nz] = spec.resolution ?? [20, 20, 20];
  const gx = Math.max(2, Math.floor(nx));
  const gy = Math.max(2, Math.floor(ny));
  const gz = Math.max(2, Math.floor(nz));
  const defaultThresh = spec.isoThreshold ?? (mode === 'sheet' ? 0.35 : 0.0);

  const sx = (maxX - minX) / gx;
  const sy = (maxY - minY) / gy;
  const sz = (maxZ - minZ) / gz;

  const strideY = gx + 1;
  const strideZ = (gx + 1) * (gy + 1);
  const totalNodes = (gx + 1) * (gy + 1) * (gz + 1);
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
        const f = evaluateTpmsField(spec.kind, x, y, z, spec.cellSizeMM);
        const thresh = spec.thresholdFn ? spec.thresholdFn(x, y, z) : defaultThresh;
        let val = mode === 'sheet' ? Math.abs(f) - thresh : f - thresh;
        if (spec.domainSdf) {
          val = Math.max(val, spec.domainSdf(x, y, z));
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
    const denom = vb - va;
    const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, -va / denom)) : 0.5;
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
    const x0 = positionsArr[v0 * 3], y0 = positionsArr[v0 * 3 + 1], z0 = positionsArr[v0 * 3 + 2];
    const x1 = positionsArr[v1 * 3], y1 = positionsArr[v1 * 3 + 1], z1 = positionsArr[v1 * 3 + 2];
    const x2 = positionsArr[v2 * 3], y2 = positionsArr[v2 * 3 + 1], z2 = positionsArr[v2 * 3 + 2];
    const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
    const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
    const nxv = e1y * e2z - e1z * e2y;
    const nyv = e1z * e2x - e1x * e2z;
    const nzv = e1x * e2y - e1y * e2x;
    const po = nodeCoords(outNode);
    const dot = nxv * (po[0] - x0) + nyv * (po[1] - y0) + nzv * (po[2] - z0);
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

  const positions = new Float32Array(positionsArr);
  const indices = new Uint32Array(indicesArr);
  let surfaceAreaMM2 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i] * 3, i1 = indices[i + 1] * 3, i2 = indices[i + 2] * 3;
    const ax = positions[i1] - positions[i0], ay = positions[i1 + 1] - positions[i0 + 1], az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0], by = positions[i2 + 1] - positions[i0 + 1], bz = positions[i2 + 2] - positions[i0 + 2];
    surfaceAreaMM2 += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  }

  return {
    kind: spec.kind,
    mode,
    bounds: spec.bounds,
    positions,
    indices,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    estimatedVolumeFraction,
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

/**
 * Analyzes an indexed triangle mesh for additive manufacturing printability along `buildDirection`,
 * computing surface area, signed volume, overhang faces/area, estimated support column volume, and score.
 */
export function analyzeAmPrintability(
  mesh: IndexedTriangleMesh3D,
  options: AmPrintabilityOptions = {},
): AmPrintabilityReport {
  const bRaw = options.buildDirection ?? [0, 0, 1];
  const bLen = Math.hypot(bRaw[0], bRaw[1], bRaw[2]) || 1;
  const bx = bRaw[0] / bLen, by = bRaw[1] / bLen, bz = bRaw[2] / bLen;

  const maxOverhangDeg = Math.max(0, Math.min(90, options.maxOverhangDeg ?? 45));
  const cosOverhang = Math.cos((maxOverhangDeg * Math.PI) / 180);
  const bedTol = Math.max(0, options.bedToleranceMM ?? 0.2);

  const pos = mesh.positions;
  const idx = mesh.indices;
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

/**
 * Generates a 3MF Core Specification v1.2.3 `3D/3dmodel.model` XML document
 * for one or more indexed triangle meshes.
 */
export function build3mfModelXml(
  objects: readonly ThreeMfObjectInput[],
  options: ThreeMfBuildOptions = {},
): string {
  const unit = options.unit ?? 'millimeter';
  const decimals = Math.max(1, Math.min(8, Math.floor(options.decimals ?? 4)));
  const fmt = (v: number) => Number(v.toFixed(decimals)).toString();

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<model unit="${unit}" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">`,
  ];

  if (options.title) lines.push(`  <metadata name="Title">${escapeXml(options.title)}</metadata>`);
  if (options.designer) lines.push(`  <metadata name="Designer">${escapeXml(options.designer)}</metadata>`);
  lines.push(`  <metadata name="Application">${escapeXml(options.application ?? 'BaroCSS CAD')}</metadata>`);

  lines.push('  <resources>');
  const objectIds: number[] = [];
  for (let oi = 0; oi < objects.length; oi++) {
    const obj = objects[oi];
    const id = obj.id ?? oi + 1;
    objectIds.push(id);
    const nameAttr = obj.name ? ` name="${escapeXml(obj.name)}"` : '';
    lines.push(`    <object id="${id}" type="model"${nameAttr}>`);
    lines.push('      <mesh>');
    lines.push('        <vertices>');
    const pos = obj.mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      lines.push(`          <vertex x="${fmt(pos[i])}" y="${fmt(pos[i + 1])}" z="${fmt(pos[i + 2])}" />`);
    }
    lines.push('        </vertices>');
    lines.push('        <triangles>');
    const idx = obj.mesh.indices;
    for (let i = 0; i < idx.length; i += 3) {
      lines.push(`          <triangle v1="${idx[i]}" v2="${idx[i + 1]}" v3="${idx[i + 2]}" />`);
    }
    lines.push('        </triangles>');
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
  return lines.join('\n') + '\n';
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
