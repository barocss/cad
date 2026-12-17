# SDF Smooth-Blend Rescue Evaluation (`#4603`)

## Decision

**Reject (Do not adopt into canonical B-Rep fillet rescue pipeline at this stage).**

B-Rep remains the canonical solid representation. The prototype pipeline (`SDF smoothMin` → `marchingTetrahedra` → `repairMesh` → `convertMeshToCad`) does not meet engineering B-Rep quality, topology watertightness, or face-count compactness thresholds when applied globally to rolling-ball fillet refusal cases.

---

## Existing Asset Reuse Audit

| Asset | Location | Reuse Assessment |
| --- | --- | --- |
| Analytic SDF primitives & C1 polynomial `smoothMin` | `packages/barocss-cad-cae/src/geometry-cam/implicit-sdf.ts` | Directly reusable math; lightweight helpers mirrored in `src/blend/sdf-smooth-blend-rescue.ts` to avoid upward `@barocss/cad` → `@barocss/cad-cae` dependency. |
| Voxel isosurface extraction | `packages/barocss-cad/src/mesh/voxel-field.ts` (`marchingTetrahedra`) | Fast, zero-dependency, but `emit()` drops degenerate micro-triangles (`|n|^2 < 1e-24`) created by `1e-9` edge clamping, leaving open boundary cracks even with irrational grid jitter. |
| Mesh repair | `packages/barocss-cad/src/mesh/mesh-repair.ts` (`repairMesh`) | Cleans duplicates/orientation, but does not reliably close all multi-edge cracks left by `marchingTetrahedra`. |
| Mesh-to-CAD reconstruction | `packages/barocss-cad/src/mesh/mesh-to-cad.ts` (`convertMeshToCad`) | Produces `strict valid` B-Rep when input mesh is watertight, but explodes face counts (hundreds of planar/facet regions) on voxelized smooth blends. |
| STEP exporter & strict checker | `src/io/step.ts`, `src/brep/brep-core.ts` | Works directly on restored B-Rep when watertight. |

---

## Corpus Subset Measurements (`h = 2.0 mm`, irrational grid jitter enabled)

Representative cases from `DEFAULT_FILLET_CORPUS` (`packages/barocss-cad/src/fillet-corpus.ts`) were tested with native rolling-ball fillet first, then passed through `evaluateSdfSmoothBlendRescue()`:

| Corpus Case | Source Faces | Native Rolling-Ball (`r` mm) | Extracted Tris | `convertMeshToCad` | `strictValid` | Restored Faces | Max / RMS Orig Dev (mm) | Max SDF Zero Err (mm) | Mean / Max Normal Err (°) | STEP Export | Time (ms) |
| --- | ---: | --- | ---: | --- | :---: | ---: | :---: | ---: | :---: | :---: | ---: |
| `boss-concave-plane-cylinder` | 9 | `r=4`: OK (11 faces); `r=12`: OK (14 faces) | 10,832 | `OPEN_MESH_BOUNDARY` (30 open edges) | `false` | — | `1.062 / 0.163` | `0.725` | `7.03 / 90.0` | `false` | 316 |
| `cross-junction-mixed-v4` | 14 | `r=2.5`: OK (90 faces); **`r=5.5`: REFUSED (`PARAMETER`)** | 4,180 | OK | **`true`** (0 issues) | **751** | `0.845 / 0.283` | `0.729` | `11.98 / 90.0` | **`true`** (696.8 KB) | 1,899 |
| `dome-convex-plane-sphere` | 8 | `r=3`: OK (18 faces); `r=9`: OK (18 faces) | 8,408 | `OPEN_MESH_BOUNDARY` (5 open edges) | `false` | — | `0.828 / 0.166` | `0.725` | `7.12 / 90.0` | `false` | 201 |
| `collar-concave-cylinder-torus` | 10 | `r=3`: OK (22 faces); `r=6`: OK (22 faces) | 4,704 | `OPEN_MESH_BOUNDARY` (25 open edges) | `false` | — | `1.262 / 0.179` | `1.044` | `10.37 / 90.0` | `false` | 101 |

---

## Quantitative Rationale for Rejection

1. **Watertightness Failure Rate (75%)**: Even with irrational grid origin offsets (`[0.137, 0.271, 0.413] * h`) and `repairMesh()`, 3 of 4 cases produced `5–30` open boundary edges from `marchingTetrahedra`, causing `convertMeshToCad` to reject with `OPEN_MESH_BOUNDARY`.
2. **Face-Count Explosion & Loss of Parametric Editability**: On the single watertight case (`cross-junction-mixed-v4`), a 14-face solid expanded to **751 B-Rep faces** (~53× source, ~8.3× native fillet) and a **696.8 KB** STEP file, degrading downstream selection, booleans, and drawing projection.
3. **Geometric & Tangent Accuracy Gap**: At `h = 2.0 mm`, SDF zero-set error reached `0.73–1.04 mm` and mean triangle normal error reached `7.0°–12.0°` (max `90°` on sharp feature transitions), well outside CAD tolerances (`<= 0.01 mm`, `<= 0.5°`). Shrinking `h` by 8× to `0.25 mm` increases voxel count by $512\times$, exceeding interactive browser memory/latency budgets.
4. **Native Rolling-Ball Coverage**: Native rolling-ball fillet already succeeded on 3 of the 4 large-radius configurations (`boss-concave`, `dome-plane-sphere`, `collar-cyl-torus`) with 11–22 exact analytic faces, and cleanly refused `cross-junction-mixed-v4` at `r = 5.5 mm` with `PARAMETER` (fillet radius exceeds available 4.5 mm edge length).

---

## Conditional Re-Evaluation Criteria & Proposed Rescue Interface

Re-evaluate as a **partial adoption** (opt-in rescue only for `TOPOLOGY` / `SELF_INTERSECTION` / `PARAMETER` refusal codes, never replacing canonical B-Rep faces) only if all three prerequisites are implemented:

1. **Local-only blend extraction**: Evaluate the implicit blend strictly inside a bounding tube around the refused edge chain, preserving untouched analytic faces of the original B-Rep.
2. **Sharp-feature isosurface + NURBS refit**: Replace global `marchingTetrahedra` with Dual Contouring (QEF) or direct local NURBS surface fitting (`<= 0.01 mm` deviation, `<= 0.5°` tangent continuity across trim boundaries).
3. **Strict face-budget gate**: Restored rescue patch count `<= 4×` the refused edge count and 100% `checkBrep({ strict: true })` + STEP round-trip pass rate.

The registration contract is defined in `packages/barocss-cad/src/blend/sdf-smooth-blend-rescue.ts` as `SdfSmoothBlendRescueCandidate`:

```ts
export interface SdfSmoothBlendRescueCandidate {
  readonly id: string;
  readonly supportedRefusalCodes: readonly string[];
  readonly maxAllowedDeviationMm: number;
  readonly maxAllowedNormalErrorDeg: number;
  readonly maxFaceExpansionRatio: number;
  canHandle(refusalCode: string, sourceBrep: Brep, radiusMm: number): boolean;
  attemptRescue(request: SdfSmoothBlendRescueRequest): SdfSmoothBlendRescueResult;
}
```
