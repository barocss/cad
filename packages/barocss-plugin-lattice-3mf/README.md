# `@barocss/plugin-lattice-3mf`

Official BaroCSS CAD **SPI v3** vertical plugin (`barocss.plugin.lattice-3mf`) for **TPMS cellular implicit lattices**, **Additive Manufacturing (AM) overhang / manifold / tree-support DFM analysis**, **2D SIMP structural topology optimization**, **OPC-compliant 3MF Core + Beam Lattice packaging**, **voxel marching tetrahedra**, and **exact BVH mesh clearance**.

---

## 1. Overview & Architecture

`@barocss/plugin-lattice-3mf` isolates additive manufacturing, implicit cellular infill, topology optimization, and 3MF packaging workflows cleanly above `@barocss/cad` and `@barocss/cad/mesh` (`pnpm check:microkernel === 0`, zero reverse dependencies).

1. **TPMS Cellular Lattices & Additive DFM (`./tpms`)** — Evaluates `gyroid`, `schwarz-p`, `schwarz-d`, and `lidinoid` implicit fields in `sheet` ($|\phi| \le t$) or `network` ($\phi \le t$) solidification modes with optional spatial grading (`thresholdFn`) and custom SDF clipping (`domainSdf`); analyzes arbitrary build-direction overhangs, manifold watertightness, trapped powder/resin escape paths, and clustered tree-support pillars; runs 2D SIMP compliance optimization; and serializes 3MF Core + Beam Lattice XML packages.
2. **Voxel Field & Unambiguous Marching Tetrahedra (`./voxel`)** — Re-exports high-speed row-binned ray-parity voxelization (`voxelInsideFlags`), BVH-accelerated depth fields (`voxelDepth`), and 6-tet diagonal marching tetrahedra (`marchingTetrahedra`) with shared grid-edge vertices and zero ambiguous topologies.
3. **Exact Dual-BVH Triangle Mesh Clearance (`./clearance`)** — Re-exports exact surface-to-surface minimum distance and closest-point witness pairs (`meshClearance`) over every triangle pair using dual BVH branch-and-bound pruning.

```mermaid
flowchart LR
  Spec["TpmsLatticeSpec (Gyroid / Schwarz-P / Schwarz-D / Lidinoid)"] --> Field["evaluateTpmsField + domainSdf"]
  Field --> MT["marchingTetrahedra (./voxel)"]
  MT --> Mesh["IndexedTriangleMesh3D"]
  Mesh --> DFM["analyzeAmPrintability & analyzeAmManifoldAndSupports"]
  Mesh --> Clear["meshClearance (./clearance)"]
  Mesh --> Pack["build3mfModelXml & build3mfPackageFiles (.3mf OPC)"]
```

---

## 2. Installation & Requirements

- **Runtime**: Node.js `>= 22.19.0`, modern browsers, or Web Workers (pure ESM, `"type": "module"`, `"sideEffects": false`).
- **Peer / Workspace Dependency**: `@barocss/cad` (`0.5.25`).
- **License**: MIT.

### Install from GitHub Release Tarballs

```json
{
  "dependencies": {
    "@barocss/cad": "https://github.com/barocss/cad/releases/download/v0.5.25/barocss-cad-0.5.25.tgz",
    "@barocss/plugin-lattice-3mf": "https://github.com/barocss/cad/releases/download/v0.5.25/barocss-plugin-lattice-3mf-0.5.25.tgz"
  }
}
```

### Subpath Exports

| Import Path | Contents |
| :--- | :--- |
| `@barocss/plugin-lattice-3mf` | Full barrel (TPMS + AM DFM + SIMP 2D + 3MF Packaging + Voxel Field + Mesh Clearance + SPI v3 manifest) |
| `@barocss/plugin-lattice-3mf/tpms` | `evaluateTpmsField`, `generateTpmsLatticeMesh`, `analyzeAmPrintability`, `analyzeAmManifoldAndSupports`, `runSimpTopologyOptimization2D`, `build3mfModelXml`, `build3mfPackageFiles` |
| `@barocss/plugin-lattice-3mf/voxel` | `voxelInsideFlags`, `voxelDepth`, `marchingTetrahedra`, `voxelNode`, `VOXEL_CORNERS`, `VOXEL_TETRAHEDRA` |
| `@barocss/plugin-lattice-3mf/clearance` | `meshClearance`, `MeshClearance`, `MeshClearanceOptions` |
| `@barocss/plugin-lattice-3mf/plugin` | `lattice3mfPlugin`, `createLattice3mfPlugin`, `LATTICE_3MF_PLUGIN_ID`, `LATTICE_3MF_ACTION_IDS`, `LATTICE_3MF_VIEW_IDS` |

---

## 3. Quick Start (Runnable TypeScript Examples)

### Example 1: Functionally Graded Gyroid Lattice + AM Printability & 3MF Packaging

```ts
import {
  generateTpmsLatticeMesh,
  analyzeAmManifoldAndSupports,
  build3mfPackageFiles,
} from '@barocss/plugin-lattice-3mf/tpms';

// Generate a cylindrical-clipped Gyroid sheet lattice (40 mm diameter x 30 mm tall)
const lattice = generateTpmsLatticeMesh({
  kind: 'gyroid',
  mode: 'sheet',
  bounds: [-20, -20, 0, 20, 20, 30],
  cellSizeMM: 10,
  isoThreshold: 0.35,
  // Grade density thicker near the bottom mounting plate (z = 0)
  thresholdFn: (_x, _y, z) => 0.45 - 0.15 * (z / 30),
  // Cylindrical SDF domain (<= 0 inside radius 19 mm)
  domainSdf: (x, y, _z) => Math.hypot(x, y) - 19,
  resolution: [28, 28, 24],
});

// Run AM manifold, overhang, and tree-support analysis for a tilted build vector
const dfm = analyzeAmManifoldAndSupports(lattice, {
  buildDirection: [0, 0.25, 0.968],
  maxOverhangDeg: 45,
  bedToleranceMM: 0.2,
  supportSpacingMM: 6,
});

// Assemble OPC-compliant 3MF XML files
const pkg = build3mfPackageFiles(
  [{ name: 'GyroidCore', mesh: lattice, materialIndex: 0 }],
  {
    title: 'Graded Gyroid Insert',
    unit: 'millimeter',
    materials: [{ name: 'Ti-6Al-4V', displayColor: '#7DB4FFFF' }],
  },
);

console.log({
  triangles: lattice.triangleCount,
  volumeFraction: lattice.estimatedVolumeFraction,
  printabilityScore: dfm.printability.printabilityScore,
  treeSupports: dfm.treeSupports.length,
  opcFiles: Object.keys(pkg.files),
});
```

### Example 2: 2D SIMP Structural Topology Optimization

```ts
import { runSimpTopologyOptimization2D } from '@barocss/plugin-lattice-3mf/tpms';

const topo = runSimpTopologyOptimization2D({
  nx: 48,
  ny: 24,
  targetVolumeFraction: 0.40, // 60% mass reduction target
  penalization: 3.0,
  filterRadius: 1.5,
  maxIterations: 24,
  loadCase: 'mbb-bracket',
});

console.log({
  massReductionPct: topo.massReductionPct,
  stiffnessPerMassGainPct: topo.stiffnessPerMassGainPct,
  svgPreviewBytes: topo.svg.length,
});
```

### Example 3: Exact Dual-BVH Surface Clearance Between Two Meshes

```ts
import { generateTpmsLatticeMesh } from '@barocss/plugin-lattice-3mf/tpms';
import { meshClearance } from '@barocss/plugin-lattice-3mf/clearance';

const partA = generateTpmsLatticeMesh({
  kind: 'schwarz-p',
  bounds: [0, 0, 0, 10, 10, 10],
  cellSizeMM: 10,
  resolution: [12, 12, 12],
});
const partB = generateTpmsLatticeMesh({
  kind: 'schwarz-p',
  bounds: [14.5, 0, 0, 24.5, 10, 10],
  cellSizeMM: 10,
  resolution: [12, 12, 12],
});

const gap = meshClearance(partA.positions, partA.indices, partB.positions, partB.indices);
console.log({
  minClearanceMM: gap.distance,
  pointA: gap.pointA,
  pointB: gap.pointB,
});
```

---

## 4. Complete Public API Reference

### 4.1 TPMS, AM Printability, SIMP & 3MF Packaging (`./tpms`)

| Function | Parameters & Units | Defaults & Valid Domain Bounds | Returns |
| :--- | :--- | :--- | :--- |
| `evaluateTpmsField(kind, x, y, z, cellSizeMM)` | `kind: 'gyroid' \| 'schwarz-p' \| 'schwarz-d' \| 'lidinoid'`, `x, y, z: number` (`mm`), `cellSizeMM: number \| [number, number, number]` (`mm`) | `x, y, z` finite; `cellSizeMM` positive finite scalar (`> 0`) or 3-tuple of positive finite numbers | `number` (implicit scalar value) |
| `generateTpmsLatticeMesh(spec)` | `spec: TpmsLatticeSpec` (`kind`, `mode?`, `bounds` (`mm`), `cellSizeMM` (`mm`), `isoThreshold?`, `thresholdFn?`, `domainSdf?`, `resolution?`) | `mode = 'sheet'` (`'sheet' \| 'network'`); `bounds`: finite 6-tuple with `max > min` on all 3 axes; `isoThreshold = 0.35` (finite); `resolution = [20, 20, 20]` (3 integers `>= 2` with `nx * ny * nz <= 2,000,000`) | `TpmsLatticeResult` (`positions`, `indices`, `vertexCount`, `triangleCount`, `estimatedVolumeFraction`, `surfaceAreaMM2`) |
| `analyzeAmPrintability(mesh, options?)` | `mesh: IndexedTriangleMesh3D`, `options?: AmPrintabilityOptions` (`buildDirection?`, `maxOverhangDeg?` (`deg`), `bedToleranceMM?` (`mm`)) | All triangle indices in `[0, vertexCount - 1]`; `buildDirection = [0, 0, 1]` (finite non-zero 3D vector); `maxOverhangDeg = 45` (`[0, 90]`); `bedToleranceMM = 0.2` (finite `>= 0`) | `AmPrintabilityReport` (`overhangAreaMM2`, `overhangFraction`, `estimatedSupportVolumeMM3`, `connectivity`, `printabilityScore`) |
| `analyzeAmManifoldAndSupports(mesh, options?)` | Extends `AmPrintabilityOptions` with `supportSpacingMM?: number` (`mm`) | `supportSpacingMM = 6` (positive finite `> 0`); checks half-edge orientation & 2-manifold edge pairing | `AmManifoldDfmReport` (`printability`, `boundaryEdgeCount`, `nonManifoldEdgeCount`, `watertight`, `treeSupports`, `escapePathsClear`) |
| `runSimpTopologyOptimization2D(spec)` | `spec: SimpTopoOptSpec` (`nx`, `ny`, `targetVolumeFraction`, `penalization?`, `filterRadius?`, `maxIterations?`, `loadCase?`) | `nx, ny`: integers in `[4, 200]` with `nx * ny <= 20,000`; `targetVolumeFraction` in `[0.15, 0.90]`; `penalization = 3.0` (`(0, 20]`); `filterRadius = 1.5` (`(0, 50]`); `maxIterations = 24` (integer `[1, 200]`); `loadCase = 'cantilever'` (`'cantilever' \| 'mbb-bracket'`) | `SimpTopoOptResult` (`densities`, `volumeFraction`, `massReductionPct`, `initialCompliance`, `finalCompliance`, `stiffnessPerMassGainPct`, `svg`) |
| `build3mfModelXml(objects, options?)` | `objects: readonly ThreeMfObjectInput[]`, `options?: ThreeMfBuildOptions` | `unit = 'millimeter'` (`'millimeter' \| 'micron' \| 'centimeter' \| 'inch' \| 'foot' \| 'meter'`); `decimals = 5`; `maxTriangles = 2,000,000`; `maxBytes = 67,108,864` (`64 MiB`) | `string` (`3D/3dmodel.model` XML with optional Beam Lattice extension `b:beamlattice`) |
| `build3mfPackageFiles(objects, options?)` | Same as `build3mfModelXml` | Same budget caps (`maxTriangles`, `maxBytes`) | `ThreeMfPackageFiles` (`contentTypesXml`, `relsXml`, `modelXml`, `files` map for ZIP packaging) |

### 4.2 Voxel Field & Mesh Clearance (`./voxel`, `./clearance`)

| Function / Constant | Parameters & Units | Valid Bounds & Behavior | Returns |
| :--- | :--- | :--- | :--- |
| `voxelInsideFlags(positions, indices, o, h, n)` | `o: [x, y, z]` (`mm`), `h: number` (`mm`), `n: [nx, ny, nz]` | `o` finite 3D origin; `h > 0` finite spacing; `n` 3 non-negative integers | `Uint8Array` (`1` inside closed mesh, `0` outside) |
| `voxelDepth(positions, indices, o, h, n, cap, inside)` | `cap: number` (`mm`), `inside: Uint8Array` | Queries BVH nearest-triangle distance up to `cap` for every `inside[id] === 1` node | `Float64Array` (depth in `mm`) |
| `marchingTetrahedra(field)` | `field: VoxelField` (`{ o, h, n, phi }`) | Splits each voxel into 6 tetrahedra (`VOXEL_TETRAHEDRA`) around diagonal `0 -> 7` | `{ positions: number[], indices: number[], edges: Float64Array }` |
| `voxelNode(field, id)` | `field: VoxelField`, `id: number` | Linear node index `id = (k * n[1] + j) * n[0] + i` | `VoxelPoint` (`[x, y, z]` in `mm`) |
| `meshClearance(pa, ia, pb, ib, options?)` | Two triangle meshes `(pa, ia)` & `(pb, ib)`, optional `{ bvhA?, bvhB? }` | Returns `{ distance: Infinity, pointA: null, ... }` if either mesh has `< 1` valid finite triangle; `0` on intersection | `MeshClearance` (`distance` in `mm`, `pointA`, `pointB`, `triangleA`, `triangleB`) |

---

## 5. Error Handling, Refusal Codes & Safety Limits

| Error / Diagnostic Code | Thrown Class | Trigger Condition | Recovery Guidance |
| :--- | :--- | :--- | :--- |
| `RangeError` (TPMS grid / domain) | `RangeError` | Unknown `TpmsKind` or `TpmsSolidMode`, non-finite coordinates, `cellSizeMM <= 0`, `bounds` with `max <= min`, `resolution` axis `< 2`, or `nx * ny * nz > 2,000,000` (`MAX_TPMS_NODES`) | Reduce `resolution` so total voxel nodes stay `<= 2,000,000` (e.g., `[125, 125, 125]`), and ensure `max > min` on all `bounds` axes. |
| `RangeError` (AM DFM options) | `RangeError` | Out-of-range triangle index, zero/non-finite `buildDirection`, `maxOverhangDeg` outside `[0, 90]`, negative `bedToleranceMM`, or `supportSpacingMM <= 0` | Pass a non-zero finite `buildDirection` vector, `maxOverhangDeg` in `[0, 90]`, and `supportSpacingMM > 0`. |
| `RangeError` (SIMP 2D bounds) | `RangeError` | `nx` or `ny` outside integer `[4, 200]`, `nx * ny > 20,000`, `targetVolumeFraction` outside `[0.15, 0.90]`, `penalization` outside `(0, 20]`, `filterRadius` outside `(0, 50]`, `maxIterations` outside `[1, 200]`, or unknown `loadCase` | Keep `nx, ny <= 200` with `nx * ny <= 20,000` (e.g., `200 x 100`) and `targetVolumeFraction` in `[0.15, 0.90]`. |
| `THREEMF_BUDGET_EXCEEDED` | `BarocssError` / `KernelError` | Total triangles across `objects` exceed `maxTriangles` (default `2,000,000`) or serialized XML exceeds `maxBytes` (default `64 MiB`) | Use 3MF `beamLattice` representation for dense strut lattices, decimate meshes, or explicitly raise `maxTriangles` / `maxBytes`. |
| `RangeError` (`voxelInsideFlags`) | `RangeError` | `h <= 0` or non-finite, negative/fractional grid counts `n`, or non-finite origin `o` | Supply positive finite voxel pitch `h` and integer grid dimensions. |

---

## 6. SPI v3 & Studio Integration

```ts
import { CadPluginHostV3 } from '@barocss/cad/plugin';
import {
  lattice3mfPlugin,
  LATTICE_3MF_PLUGIN_ID,
  LATTICE_3MF_ACTION_IDS,
  LATTICE_3MF_VIEW_IDS,
} from '@barocss/plugin-lattice-3mf/plugin';

const host = new CadPluginHostV3();
host.register(lattice3mfPlugin);

console.log(LATTICE_3MF_PLUGIN_ID); // 'barocss.plugin.lattice-3mf'
console.log(LATTICE_3MF_ACTION_IDS); // tpmsLattice, export3mf, meshClearance
console.log(LATTICE_3MF_VIEW_IDS); // tpmsDesigner, voxelClearance
```

- **Declared Permissions**: `['brep:read', 'dfm:evaluate']`.
- **Contributed Actions**: `barocss.lattice-3mf.generate-tpms`, `barocss.lattice-3mf.export-3mf`, `barocss.lattice-3mf.mesh-clearance`.
- **Contributed Views**: `barocss.lattice-3mf.tpms-designer-view` (`dock`), `barocss.lattice-3mf.voxel-clearance-view` (`inspector`).

---

## 7. Geometry Invariants & Verification

1. **Crack-Free Shared-Edge Isosurfaces**: `marchingTetrahedra` interpolates zero-crossings strictly inside each grid edge (`s in [1e-9, 1 - 1e-9]`) keyed symmetrically by undirected grid-edge ID, preventing zero-area degenerate triangles and T-junction cracks.
2. **Arbitrary SO(3) Build-Direction Invariance**: `analyzeAmPrintability` and `analyzeAmManifoldAndSupports` project normals and bed heights onto the normalized `buildDirection` vector (never hardcoding `+Z`), rejecting non-orientable and non-manifold half-edges (`watertight === false`).
3. **Guaranteed SVG Pixel Visibility in SIMP**: `runSimpTopologyOptimization2D` enforces `cellPx >= 1` and `nx * ny <= 20,000` so density previews never collapse to zero-width SVG cells or OOM.
4. **Automated Boundary Fuzz Suite**: `test/lattice-3mf-boundary-fuzz-sweep-3953.test.mjs` systematically tests `[1000, 1000, 1000]` OOM attacks, `NaN`/`±Infinity` bounds, and invalid enums in `< 0.5s`.

### Verification Commands

```bash
pnpm --filter @barocss/plugin-lattice-3mf build:library
pnpm --filter @barocss/plugin-lattice-3mf type-check
pnpm --filter @barocss/plugin-lattice-3mf lint
pnpm --filter @barocss/plugin-lattice-3mf test
```
