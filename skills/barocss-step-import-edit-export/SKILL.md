---
name: barocss-step-import-edit-export
description: End-to-end outcome workflow for importing an external STEP B-rep solid, applying direct/parametric modifications, comparing body volume delta, and exporting verified STEP.
metadata:
  layer: workflow
  eval_case: wf-05-step-import-edit-export
  domains: exchange, modeling, checking
---

# BaroCSS CAD — Workflow: External STEP Import, Direct Edit & Re-Verification

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `exchange` (`../barocss-cad/domains/exchange.md`) — `import_step`, `export_step`, and `compare_bodies`.
- `modeling` (`../barocss-cad/domains/modeling.md`) — boolean cutouts, holes, direct face/edge edits (`move_face`, `move_edge`, `resize_cylinder`).
- `checking` (`../barocss-cad/domains/checking.md`) — strict `check` gate and `compare_bodies` audit.

## Execution Sequence
1. **Import Baseline STEP**: Call `import_step` on the incoming `.step` file, save baseline `.bcad`, and run `check` + `export_snapshot` to record baseline volume and topology.
2. **Apply Modification**: Add machining features (`hole`, `difference`, `chamfer`) via `feature_add` or direct B-rep edits (`move_face`, `resize_cylinder`).
3. **Re-Verify & Compare Bodies**: Run `check` (`ok: true`, `exitCode: 0`) and `compare_bodies` against the baseline STEP/document to confirm intentional volume/area delta.
4. **Export Revised STEP**: Call `doc_save` and `export_step` (`name`, `out`).

## Completion Gate & Deliverables
- `check`: `ok === true` and `exitCode === 0`
- `compare_bodies`: `ok === true` with expected non-zero `volumeDeltaMm3`
- Deliverables on disk: updated `.bcad` + verified revised `.step` (`ISO-10303-21;`)

## Failure Recovery Paths
- `import_step` open shell / healing warning: Run `delete_face_heal` or inspect defective faces before Boolean operations.
- Downstream Boolean/fillet refusal on imported seam: Offset cut away from grazing seam tangency or reduce chamfer/fillet radius, then re-run `check`.
