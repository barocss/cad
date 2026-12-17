---
name: barocss-enclosure-to-3d-print
description: End-to-end outcome workflow for designing a parametric electronics enclosure, verifying FDM/SLA manufacturability via analyze_dfm, passing strict B-rep check, and exporting verified STL.
metadata:
  layer: workflow
  eval_case: wf-01-enclosure-to-3d-print
  domains: modeling, dfm-printing, checking, exchange
---

# BaroCSS CAD — Workflow: Enclosure to 3D-Print STL

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `modeling` (`../barocss-cad/domains/modeling.md`) — parametric shell, wall thickness, boss/hole ordering, fillet overflow.
- `dfm-printing` (`../barocss-cad/domains/dfm-printing.md`) — minimum wall thickness, overhang limits, mating clearances.
- `checking` (`../barocss-cad/domains/checking.md`) — strict B-rep manifold check gate and Safe Save.
- `exchange` (`../barocss-cad/domains/exchange.md`) — deterministic STL/STEP mesh validation.

## Execution Sequence
1. **Initialize Document & Parameters**: Call `doc_create` (`units: "mm"`), then define named parameters (`width`, `depth`, `height`, `wall`) via `parameter_set` (keep `wall >= 1.6` mm for FDM).
2. **Build Enclosure Solid**: Add outer solid and internal cavity / mounting holes via `feature_add` (`box`, `shell` or `difference`, `fillet` with `overflow: "auto"`).
3. **Run Strict Geometry Gate**: Call `check` and confirm `ok: true`, `exitCode: 0`, `brep.valid: true`, and positive volume via `export_snapshot`.
4. **Run Additive DFM Gate**: Call `analyze_dfm` with `minWallMM: 1.5` and confirm `ok: true` and `passed: true`.
5. **Persist & Export Printable STL**: Call `doc_save` and `export_stl` (`meshValidationMode: "refuse"`).

## Completion Gate & Deliverables
- `check`: `ok === true` and `exitCode === 0`
- `analyze_dfm`: `ok === true` and `passed === true` (`wallThickness.passedMinWall === true`)
- Deliverables on disk: `.bcad` source + watertight `.stl` (`triangles >= 12`, `sha256` recorded)

## Failure Recovery Paths
- `FILLET_RADIUS_TOO_LARGE` / `FEATURE_REFUSED`: Reduce fillet radius below `0.8 * wall` or pass `overflow: "auto"`, then re-run `check`.
- `analyze_dfm` thin-wall failure (`passedMinWall: false`): Increase `wall` parameter via `parameter_set` and re-run `check` + `analyze_dfm`.
- `export_stl` mesh validation refusal: Inspect `check` topology counts for degenerate slivers, heal or simplify tiny chamfers, and re-export.
