# Deterministic Export & Mesh Validation Contract

This document defines the machine-verifiable guarantees for 3D CAD exports (`STEP`, `STL`, `GLB`) across `@barocss/cad`, `@barocss/cad-model`, and `@barocss/cad-cli`.

## 1. Deterministic Export Contract (`#4068`)

Repeated exports of the same document or B-Rep input must produce **byte-identical** outputs and identical lowercase 64-character `sha256` content digests so agents, caches, and CI diffing can treat export outputs as reproducible artifacts.

### Per-Format Determinism Matrix

| Format | Byte-Identical Default | Pinned / Canonicalized Elements | Configurable / Non-Deterministic Elements |
| --- | --- | --- | --- |
| **STEP** (`exportDocument` / `export_step`) | Yes | `FILE_NAME.time_stamp` pinned to `1970-01-01T00:00:00Z` (`DETERMINISTIC_STEP_TIMESTAMP`), `-0` canonicalized to `0.`, deterministic entity numbering and traversal order. | Explicit caller `options.timestamp` overrides the pinned timestamp. **Low-level `exportStep()` / `exportStepAssembly()`** defaults to current wall-clock UTC time when `options.timestamp` is omitted; pass `{ timestamp: DETERMINISTIC_STEP_TIMESTAMP }` when calling the low-level writer directly for byte-identical output. |
| **STL** (`exportDocument` / `export_stl` / `encodeBinaryStl`) | Yes | No wall-clock timestamp in the 80-byte binary header, IEEE-754 Float32 `-0.0` canonicalized to `+0.0`, multi-body STL sorted deterministically by `body.key`. | None. |
| **GLB** (`exportDocument` / `encodeBodiesGlb`) | Yes | Bodies sorted deterministically by `body.key`, IEEE-754 Float32 `-0.0` canonicalized to `+0.0` in `POSITION` and `NORMAL` buffers, deterministic JSON chunk key ordering, `0x20` JSON padding and `0x00` BIN padding. | None. |

### Content Hash & Determinism Report

Every `exportDocument` (`STEP`, `STL`, `GLB`) and MCP export (`export_step`, `export_stl`, `export_asset`) result includes:
- Top-level `sha256` (lowercase 64-hex FIPS 180-4 SHA-256 of exact output bytes) and `bytes`.
- Structured `determinism` report (`schema: 'barocss-export-determinism'`, `version: 1`) carrying `deterministic`, `sha256`, `bytes`, `pinnedParameters`, and `nonDeterministicElements`.
- Zero-dependency pure-TS `computeExportSha256(payload)` and `EXPORT_DETERMINISM_CONTRACTS` exported from `@barocss/cad/io` and `@barocss/cad`.

## 2. Post-Tessellation Mesh Export Validation (`#4069`)

B-Rep validation (`checkBrep({ strict: true })`) certifies exact analytic/NURBS solid topology **before** tessellation. Post-tessellation mesh validation (`validateExportMesh`, `validateBinaryStlMesh`, `validateGlbMesh`) independently inspects the **actual serialized triangle mesh** written to STL or GLB.

### Measured Mesh Metrics

Every `MeshValidationReport` (`schema: 'barocss-mesh-export-validation'`, `version: 1`) reports:

| Metric | Meaning |
| --- | --- |
| `triangleCount` / `vertexCount` / `weldedVertexCount` / `edgeCount` / `componentCount` | Serialized mesh scale, position-welded topology counts, and connected shell count. |
| `openBoundaryEdgeCount` | Undirected edges incident to only 1 triangle (`0` for watertight closed solids). |
| `nonManifoldEdgeCount` | Undirected edges shared by `> 2` triangles (`0` for manifold meshes). |
| `inconsistentWindingEdgeCount` | Manifold shared edges where both incident triangles traverse the edge in the same direction (local flipped triangle). |
| `storedNormalMismatchCount` | Non-degenerate triangles whose stored STL facet normal or GLB vertex normals oppose the geometric right-hand winding normal. |
| `globallyInvertedComponentCount` | Closed, locally consistent manifold shell components with negative signed volume (inside-out solid). |
| `invertedNormalCount` | Total normal/winding violations (`inconsistentWindingEdgeCount + storedNormalMismatchCount + globallyInvertedComponentCount`). |
| `degenerateTriangleCount` | Collapsed (duplicate welded vertex) or zero-area / collinear triangles (`area <= areaTolerance`). |

### Per-Format Failure Policy (`DEFAULT_MESH_EXPORT_VALIDATION_POLICY`)

| Format | Default Policy | Rationale | Override |
| --- | --- | --- | --- |
| **STL** | **`refuse`** | 3D printing and manufacturing slicers require strictly watertight, manifold, outward-oriented triangle meshes without degenerate triangles. A defective mesh is refused before writing with a typed failure code (`MESH_OPEN_BOUNDARY_EDGES`, `MESH_NON_MANIFOLD_EDGES`, `MESH_INVERTED_NORMALS`, `MESH_DEGENERATE_TRIANGLES`, etc.) and the full `meshValidation` report in `details`. | Pass `meshValidationMode: 'warn' \| 'off'` (`--mesh-validation warn\|off` in CLI) when intentionally exporting open surface shells or raw preview meshes. |
| **GLB** | **`warn`** | Display and visualization pipelines benefit from surfacing mesh defects without blocking visual preview. Full metrics and `status: 'passed' \| 'warning'` are always attached in `metadata.meshValidation`. | Pass `meshValidationMode: 'refuse'` (`--mesh-validation refuse`) to enforce strict watertight manifold checks on GLB exports, or `'off'` to skip. |

### Meta-Validation Guarantees

Broken-mesh fixtures covering every defect class (open boundary / missing face, non-manifold 3-triangle edge, locally flipped triangle & globally inverted shell, degenerate zero-area/collapsed triangle) are verified in both unit tests and the CI validator meta-verification corpus (`scripts/validator-meta-corpus.mjs` under validator `export_mesh`).
