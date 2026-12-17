---
name: barocss-bracket-to-drawing-pdf
description: End-to-end outcome workflow for modeling a load-bearing mounting bracket, validating safety factor via analyze_fea, and exporting multi-view HLR engineering drawing PDF and STEP.
metadata:
  layer: workflow
  eval_case: wf-02-bracket-to-drawing-pdf
  domains: modeling, sketching, fea-cae, drawings, checking
---

# BaroCSS CAD — Workflow: Structural Bracket to FEA & 2D Drawing PDF

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `sketching` (`../barocss-cad/domains/sketching.md`) — closed 2D profiles and hole datum placement.
- `modeling` (`../barocss-cad/domains/modeling.md`) — extrude, holes, stress-relief fillets, chamfers.
- `fea-cae` (`../barocss-cad/domains/fea-cae.md`) — `analyze_fea` boundary conditions, material selection, safety factor target.
- `drawings` (`../barocss-cad/domains/drawings.md`) — multi-view HLR projection, sheet size, PDF 1.4 / DXF export.
- `checking` (`../barocss-cad/domains/checking.md`) — strict B-rep manifold gate.

## Execution Sequence
1. **Create Parametric Bracket**: Call `doc_create`, register key dimensions with `parameter_set`, and build base flange + mounting holes via `feature_add`.
2. **Verify Manifold Solid**: Call `check` (`ok: true`, `exitCode: 0`) and `export_snapshot` to confirm expected volume and bounding box.
3. **Verify Structural Safety Factor**: Call `analyze_fea` (`material: "aluminum-6061"`, `fixedFace`, `loadFace`, `loadForceN`, `targetSafetyFactor: 1.5`) and confirm `converged: true` and `passed: true`.
4. **Export Engineering Drawing & STEP**: Call `export_drawing` (`format: "pdf"`, `sheetSize: "A4"`) and `export_step`, then `doc_save`.

## Completion Gate & Deliverables
- `check`: `ok === true` and `exitCode === 0`
- `analyze_fea`: `ok === true`, `converged === true`, `minSafetyFactor >= targetSafetyFactor`
- Deliverables on disk: `.bcad` source + vector `.pdf` drawing (`%PDF-1.4`) + ISO 10303 `.step`

## Failure Recovery Paths
- `minSafetyFactor < targetSafetyFactor`: Increase flange thickness or add root fillet via `parameter_set` / `feature_add`, then re-run `check` and `analyze_fea`.
- `FEA_MESH_FAILED` / unconverged voxel grid: Coarsen `voxelSizeMM` to `1/8`–`1/4` of smallest thickness and verify positive solid volume first.
- Drawing view clipping / scale warning: Select a larger ISO sheet (`A3`) or enable `breakView` on long shafts/bars.
