# `@barocss/plugin-convergent-mesh`

Official BaroCSS CAD **SPI v3** vertical plugin (`barocss.plugin.convergent-mesh`) for **3D scan mesh-to-B-Rep analytic reverse engineering**, **convergent B-Rep x Mesh hybrid operations**, and **PLY / XYZ / CSV / PTS / ASTM E57 point-cloud IO & octree indexing**.

---

## 1. Overview & Architecture

`@barocss/plugin-convergent-mesh` bridges raw 3D laser/structured-light scan data and analytic B-Rep modeling cleanly above `@barocss/cad` (`pnpm check:microkernel === 0`, zero upward dependencies from Layer 0).

1. **Scan Mesh-to-B-Rep Reverse Engineering (`./convergent`)** — Segments triangle meshes into analytic primitive regions (`plane`, `cylinder`, `sphere`, `cone`, `torus`), fits exact NURBS surface patches with RMS and max deviation receipts, preserves sub-threshold curved clusters as residual patches without dropping geometry, synthesizes editable parametric feature history (`extrude`, `revolve`, `hole`, `shell-patch`), and outputs a strict-checked `Brep`.
2. **Convergent Hybrid Mesh Features (`./convergent`)** — Applies exact analytic CAD operations (`datum-plane-cut`, `cylindrical-hole`, `mounting-boss`) directly onto triangle scan meshes (`applyConvergentMeshFeature`), tagging newly created triangles as `'analytic-feature'` face groups (`plane` / `cylinder`) and verifying half-edge manifold watertightness.
3. **Multi-Format Point-Cloud IO & Octree Spatial Index (`./point-cloud`)** — Auto-detects and parses ASCII/Binary PLY (exact raw-byte `end_header` offset safe for non-UTF8 payloads), header-reordered XYZ/CSV, Leica PTS, and ASTM E57 binary scan containers (with round-trip `encodeBinaryE57`), scaling coordinates into `mm` while retaining `Float64Array` precision whenever `Float32` would lose accuracy, and indexing clouds into an octree (`indexPointCloud`).

```mermaid
flowchart LR
  Raw["PLY / XYZ / PTS / E57 Scan Bytes"] --> PC["readPointCloud & indexPointCloud (./point-cloud)"]
  Scan["ScanTriangleMesh"] --> RE["meshToBrep (Plane/Cyl/Cone/Sphere/Torus Fit)"]
  RE --> BRep["Analytic B-Rep + Synthesized Feature Tree"]
  Scan --> Hybrid["applyConvergentMeshFeature (Datum Cut / Hole / Boss)"]
  Hybrid --> Tagged["ConvergentTaggedMesh + Watertight Audit"]
```

---

## 2. Installation & Requirements

- **Runtime**: Node.js `>= 22.19.0`, modern browsers, or Web Workers (pure ESM, `"type": "module"`, `"sideEffects": false`).
- **Peer / Workspace Dependency**: `@barocss/cad` (`0.5.61`).
- **License**: MIT.

### Install from GitHub Release Tarballs

```json
{
  "dependencies": {
    "@barocss/cad": "https://github.com/barocss/cad/releases/download/v0.5.61/barocss-cad-0.5.61.tgz",
    "@barocss/plugin-convergent-mesh": "https://github.com/barocss/cad/releases/download/v0.5.61/barocss-plugin-convergent-mesh-0.5.61.tgz"
  }
}
```

### Subpath Exports

| Import Path | Contents |
| :--- | :--- |
| `@barocss/plugin-convergent-mesh` | Full barrel (Mesh-to-B-Rep + Convergent Hybrid Features + Point-Cloud IO + SPI v3 manifest) |
| `@barocss/plugin-convergent-mesh/convergent` | `meshToBrep`, `applyConvergentMeshFeature`, primitive fit & tagged mesh types |
| `@barocss/plugin-convergent-mesh/point-cloud` | `readPointCloud`, `detectPointCloudFormat`, `parsePlyPointCloud`, `parseXyzPointCloud`, `parsePtsPointCloud`, `parseE57PointCloud`, `encodeBinaryE57`, `unitScaleToMM`, `indexPointCloud`, `PointCloudImportError` |
| `@barocss/plugin-convergent-mesh/plugin` | `convergentMeshPlugin`, `createConvergentMeshPlugin`, `CONVERGENT_MESH_PLUGIN_ID`, `CONVERGENT_MESH_ACTION_IDS`, `CONVERGENT_MESH_VIEW_IDS` |

---

## 3. Quick Start (Runnable TypeScript Examples)

### Example 1: Reverse-Engineering a 3D Scan Mesh into an Analytic B-Rep

```ts
import { createBoxBrep, tessellateBrepToMeshData } from '@barocss/cad/api';
import { meshToBrep } from '@barocss/plugin-convergent-mesh/convergent';

// Convert a tessellated solid into a ScanTriangleMesh fixture
const box = createBoxBrep(50, 30, 20, { id: 'scanned_block' });
const tess = tessellateBrepToMeshData(box);
const positions: [number, number, number][] = [];
for (let i = 0; i < tess.positions.length; i += 3) {
  positions.push([tess.positions[i], tess.positions[i + 1], tess.positions[i + 2]]);
}

const reversed = meshToBrep(
  { id: 'scan_01', positions, indices: Array.from(tess.indices) },
  {
    distanceToleranceMM: 0.05,
    normalAngleDeg: 18,
    minRegionTriangles: 2,
    synthesizeFeatureTree: true,
  },
);

console.log({
  strictValid: reversed.strictCheck.valid,
  regionCount: reversed.regions.length,
  overallRmsDeviationMM: reversed.overallRmsDeviationMM,
  synthesizedFeatures: reversed.synthesizedFeatures.map(f => f.kind),
});
```

### Example 2: Applying Analytic Datum Cuts, Holes & Bosses to a Scan Mesh

```ts
import { applyConvergentMeshFeature } from '@barocss/plugin-convergent-mesh/convergent';

const cubeScan = {
  id: 'scan_cube',
  positions: [
    [0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0],
    [0, 0, 20], [20, 0, 20], [20, 20, 20], [0, 20, 20],
  ] as const,
  indices: [
    0, 2, 1, 0, 3, 2, // bottom
    4, 5, 6, 4, 6, 7, // top
    0, 1, 5, 0, 5, 4, // front
    1, 2, 6, 1, 6, 5, // right
    2, 3, 7, 2, 7, 6, // back
    3, 0, 4, 3, 4, 7, // left
  ],
};

// Cut off top 4 mm with a precise planar datum cut
const cut = applyConvergentMeshFeature(cubeScan, {
  kind: 'datum-plane-cut',
  origin: [0, 0, 16],
  normal: [0, 0, 1],
});

// Add an analytic cylindrical mounting boss onto the planar cut face
const withBoss = applyConvergentMeshFeature(cut.mesh, {
  kind: 'mounting-boss',
  origin: [10, 10, 16],
  axis: [0, 0, 1],
  radius: 4,
  height: 6,
  radialSegments: 32,
});

console.log({
  watertight: withBoss.watertight,
  analyticFaceGroups: withBoss.analyticFaceGroupCount,
});
```

### Example 3: Parsing & Round-Tripping Point Clouds (`XYZ`, `PLY`, `ASTM E57`)

```ts
import {
  readPointCloud,
  encodeBinaryE57,
  parseE57PointCloud,
  indexPointCloud,
} from '@barocss/plugin-convergent-mesh/point-cloud';

// Header-reordered XYZ/CSV scan in meters -> automatically scaled to mm
const xyzText = [
  'Z,X,Y,Intensity',
  '0.010,1.500,2.000,0.85',
  '0.020,1.510,2.005,0.92',
  '0.015,1.495,1.990,0.78',
].join('\n');

const cloud = readPointCloud(xyzText, { format: 'xyz', unit: 'm' });
const octree = indexPointCloud(cloud);

// Encode to ASTM E57 binary container and parse back losslessly
const e57Bytes = encodeBinaryE57({
  positions: cloud.positions,
  intensity: cloud.intensity,
  unit: 'mm',
});
const roundTripped = parseE57PointCloud(e57Bytes);

console.log({
  pointCount: roundTripped.pointCount, // 3
  boundsMM: roundTripped.bounds,
  octreeReady: Boolean(octree),
});
```

---

## 4. Complete Public API Reference

### 4.1 Mesh-to-B-Rep & Convergent Hybrid Features (`./convergent`)

| Function | Parameters & Units | Defaults & Valid Domain Bounds | Returns |
| :--- | :--- | :--- | :--- |
| `meshToBrep(mesh, options?)` | `mesh: ScanTriangleMesh` (`positions: Point[]`, `indices: number[]`), `options?: MeshToBrepOptions` | `positions.length >= 3` (all finite 3D points); `indices.length >= 3` (multiple of 3, in `[0, n - 1]`); `distanceToleranceMM = 0.05` (finite `> 0`); `normalAngleDeg = 18` (`(0, 180)`); `minRegionTriangles = 2` (positive integer `>= 1`); `synthesizeFeatureTree = true` | `MeshToBrepResult` (`brep`, `strictCheck`, `regions`, `overallRmsDeviationMM`, `maxDeviationMM`, `synthesizedFeatures`) |
| `applyConvergentMeshFeature(mesh, op)` | `mesh: ScanTriangleMesh`, `op: ConvergentFeatureOp` (`datum-plane-cut` \| `cylindrical-hole` \| `mounting-boss`) | Valid `mesh`; `op.origin`: finite 3D point; `op.normal` / `op.axis`: non-zero finite 3D vector; `radius > 0` (finite); `height` / `depth > 0` (finite); `radialSegments = 24` (integer `[3, 512]`) | `ConvergentMeshFeatureResult` (`mesh`, `watertight`, `openBoundaryEdgeCount`, `analyticFaceGroupCount`, `removedTriangleCount`, `addedTriangleCount`) |

### 4.2 Point-Cloud IO & Spatial Octree (`./point-cloud`)

| Function / Class | Parameters & Units | Defaults & Valid Bounds | Returns |
| :--- | :--- | :--- | :--- |
| `readPointCloud(input, options?)` | `input: string \| ArrayBuffer \| Uint8Array`, `options?: { filename?, format?, unit? }` | Auto-detects `'ply' \| 'xyz' \| 'pts' \| 'e57'`; `unit = 'mm'` (`'mm' \| 'cm' \| 'm' \| 'in' \| 'ft'`) | `PointCloudParsed` (`format`, `pointCount`, `unit`, `positions`, `colors?`, `normals?`, `intensity?`, `scalars`, `bounds`, `warnings`) |
| `detectPointCloudFormat(input, filename?)` | Raw payload + optional filename hint | Inspects magic bytes (`ASTM-E57`, `ply`) and extension/column structure | `PointCloudFormat \| null` |
| `unitScaleToMM(unit)` | `unit: PointCloudUnit \| undefined` | `'mm' -> 1`, `'cm' -> 10`, `'m' -> 1000`, `'in' -> 25.4`, `'ft' -> 304.8` | `number` |
| `parsePlyPointCloud(input, options?)` | ASCII, `binary_little_endian`, or `binary_big_endian` PLY | Locates `end_header` directly in raw `Uint8Array` bytes; requires finite `x, y, z` vertex properties | `PointCloudParsed` |
| `parseXyzPointCloud(input, options?)` | Whitespace/comma-delimited XYZ/CSV text or bytes | Dynamically maps reordered header columns (`X`, `Y`, `Z`, `NX`, `NY`, `NZ`, `R`, `G`, `B`, `Intensity`) | `PointCloudParsed` |
| `parsePtsPointCloud(input, options?)` | Leica PTS text or bytes | Supports leading point-count header line + `X Y Z [Intensity] [R G B]` rows | `PointCloudParsed` |
| `parseE57PointCloud(input, options?)` | `ArrayBuffer \| Uint8Array` (ASTM E57 v1.0) | Enforces 48-byte header, page-CRC physical/logical offset bounds, and DataPacket bytestream bounds | `PointCloudParsed` |
| `encodeBinaryE57(input)` | `{ positions, colors?, intensity?, scalars?, unit?, pageSize? }` | Encodes paged ASTM E57 v1.0 binary container with CRC32C page checksums and XML `<data3D>` footer | `Uint8Array` |
| `indexPointCloud(cloud)` | `Pick<PointCloudParsed, 'positions' \| 'bounds'>` | Builds spatial octree over finite 3D point positions | `PointCloudOctree` |

---

## 5. Error Handling, Refusal Codes & Safety Limits

| Error Class / Code | Trigger Condition | Recovery Guidance |
| :--- | :--- | :--- |
| `BrepError('INPUT')` (`[INVALID_INPUT] Convergent mesh/B-Rep: ...`) | `< 3` mesh vertices, `indices.length % 3 !== 0`, out-of-range vertex index, non-finite vertex/origin/normal/axis, zero normal/axis, `distanceToleranceMM <= 0`, `normalAngleDeg` outside `(0, 180)`, non-integer/non-positive `minRegionTriangles`, `radius <= 0`, `height`/`depth <= 0`, `radialSegments` outside `[3, 512]`, or unknown `op.kind` | Validate mesh buffers and keep `normalAngleDeg` in `(0, 180)` and `radialSegments` in `[3, 512]`. |
| `PointCloudImportError('EMPTY_INPUT')` | Empty string/byte buffer or zero point rows in PLY/XYZ/PTS | Provide a non-empty scan payload containing at least 1 valid 3D point. |
| `PointCloudImportError('INVALID_HEADER')` | Missing `ply` / `end_header`, unsupported PLY vertex list property, E57 `< 48` bytes, invalid `pageSize`, or missing `<data3D>` XML section | Verify file header integrity and ensure PLY vertex elements use scalar numeric properties. |
| `PointCloudImportError('INVALID_FORMAT')` | Unrecognized point-cloud format, non-finite coordinates (`NaN`/`Infinity`), `< 3` numeric columns in XYZ/PTS, or E57 packet stream-count mismatch | Specify `options.format` explicitly if headerless, and scrub non-finite sensor dropouts. |
| `PointCloudImportError('MISSING_COORDINATES')` | PLY `vertex` element lacks `x`/`y`/`z`, or E57 prototype lacks Cartesian/spherical coordinates | Export full 3D coordinates from scanner software. |
| `PointCloudImportError('TRUNCATED_DATA')` | Premature EOF in ASCII/binary PLY or E57 physical/logical/bytestream offsets exceeding buffer length | Re-transfer the complete untruncated scan file. |
| `PointCloudImportError('E57_UNSUPPORTED_VARIANT')` | Non-1.0 E57 major version or compressed/unknown E57 packet codec | Export uncompressed standard ASTM E57 v1.0 `CompressedVector` packets. |

---

## 6. SPI v3 & Studio Integration

```ts
import { CadPluginHostV3 } from '@barocss/cad/plugin';
import {
  convergentMeshPlugin,
  CONVERGENT_MESH_PLUGIN_ID,
  CONVERGENT_MESH_ACTION_IDS,
  CONVERGENT_MESH_VIEW_IDS,
} from '@barocss/plugin-convergent-mesh/plugin';

const host = new CadPluginHostV3();
host.register(convergentMeshPlugin);

console.log(CONVERGENT_MESH_PLUGIN_ID); // 'barocss.plugin.convergent-mesh'
console.log(CONVERGENT_MESH_ACTION_IDS); // meshToBrep, convergentFeature, pointCloudImport
console.log(CONVERGENT_MESH_VIEW_IDS); // reverseEngineering, pointCloudInspector
```

- **Declared Permissions**: `['brep:read']`.
- **Contributed Actions**: `barocss.convergent-mesh.mesh-to-brep`, `barocss.convergent-mesh.apply-feature`, `barocss.convergent-mesh.import-point-cloud`.
- **Contributed Views**: `barocss.convergent-mesh.reverse-engineering-view` (`dock`), `barocss.convergent-mesh.point-cloud-view` (`inspector`).

---

## 7. Geometry Invariants & Verification

1. **27-Neighbor Vertex Welding**: Internal mesh vertex deduplication uses `@barocss/cad`'s `weldPoints27` (`SpatialVertexIndex27`), preventing half-cell `(k + 0.5) * tol` boundary splits (`pnpm check:antipatterns === 0`).
2. **Strict Half-Edge Manifold Watertightness**: `applyConvergentMeshFeature` verifies that every undirected edge has exactly `2` oppositely oriented half-edges (`watertight === true` only when `openBoundaryEdgeCount === 0` and zero non-manifold/reversed edges exist), and only emits `'analytic-feature'` cap groups when `capTriCount > 0`.
3. **Zero Silent Cluster Loss**: Curved scan clusters smaller than `minRegionTriangles` are retained as residual mesh surface patches rather than silently creating holes in the reconstructed B-Rep.
4. **Raw-Byte Header Offset & Double-Precision Retention**: Binary PLY payload offsets are computed directly on raw `Uint8Array` bytes (immune to multi-byte UTF-8 comment expansion), and large UTM/geodetic point-cloud coordinates automatically upgrade `positions` to `Float64Array`.

### Verification Commands

```bash
pnpm --filter @barocss/plugin-convergent-mesh build:library
pnpm --filter @barocss/plugin-convergent-mesh type-check
pnpm --filter @barocss/plugin-convergent-mesh lint
pnpm --filter @barocss/plugin-convergent-mesh test
```
