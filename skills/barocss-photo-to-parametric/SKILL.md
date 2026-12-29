---
name: barocss-photo-to-parametric
description: End-to-end outcome workflow turning a single part reference photo and dimensional anchor into a history-editable parametric B-rep part (anchor calibration -> named parameters -> ordered sketches/features -> compare_picture silhouette verification -> history-edit propagation check -> verified STEP/BCAD).
metadata:
  layer: workflow
  eval_case: wf-09-photo-to-parametric
  domains: sketching, modeling, checking, exchange
---

# BaroCSS CAD — Workflow: Photo to Parametric B-Rep Part

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `sketching` (`../barocss-cad/domains/sketching.md`) — closed 2D profile rules, interior hole clearance, and parameter bindings.
- `modeling` (`../barocss-cad/domains/modeling.md`) — parametric feature ordering (primary massing -> Boolean cuts/holes -> finishes), `expectedRevision` safety, and `edit_upstream_feature`.
- `checking` (`../barocss-cad/domains/checking.md`) — strict B-rep `check` gate, `export_snapshot`, `render_preview`, `compare_picture`, and atomic `doc_save`.
- `exchange` (`../barocss-cad/domains/exchange.md`) — deterministic `export_step` and replayable timeline scripts.

## Execution Sequence
1. **Dimensional Anchor & Scale Calibration (Never Guess Absolute Scale)**:
   - Require at least one physical reference dimension from the prompt or photo (e.g., overall length, flange OD, mounting hole pitch, or plate thickness).
   - Acknowledge `silhouetteFraming.notDimensionalProof === true`: 2D silhouette overlap cannot prove absolute 3D scale without a dimensional anchor. If no physical scale anchor is available, record a `dimension_estimation` blocker and ask the user for one anchor dimension.
   - Create the document with `doc_create` and declare named driving parameters first via `parameter_set` (`add` or `inline`).
2. **History-Editable Parametric Sketch & Feature Construction**:
   - Build ordered sketches and solid features via `feature_add` (`sketch`, `extrude`, `hole`, `difference`, `union`, `fillet`, `chamfer`) — never bake static un-editable meshes.
   - Bind driving parameters to upstream sketch/extrude/hole fields using `parameter_set` (`bind: [{ feature, value, parameter }]`) so future edits propagate through the feature tree cleanly.
3. **Baseline Geometry Gate & Multi-View Inspection**:
   - Run `check` and require `ok: true` and `exitCode: 0` (closed manifold B-rep, positive volume).
   - Call `export_snapshot` to record `document.revision`, `totals.volumeMm3`, and `totals.bboxMm`.
   - Call `render_preview` (`iso`, `front`, `top`, `right`) to inspect overall proportions, holes, and orientation.
4. **Reference Photo Silhouette Comparison (`compare_picture`)**:
   - Call `compare_picture` with `referencePath` (or `referenceImage`), matching projection `view` (`isometric`, `front`, `top`, `right`, or custom `camera`), `alignMode: "bbox-fit"` (or `"pixel"`), and `diffOut` for visual overlay review.
   - Evaluate `metrics.silhouetteIoU`, `metrics.normalizedEdgeChamfer`, `metrics.bboxMatchRatio`, `metrics.aspectRatioMatch`, and `segmentation.confidence`.
5. **History-Edit Revision Loop & Propagation Verification**:
   - If `silhouetteIoU` is below target or `diffOut` reveals misaligned proportions, edit driving parameters via `parameter_set` or upstream features via `feature_modify` / `edit_upstream_feature` (passing `expectedRevision` from `export_snapshot`), then re-run `check` and `compare_picture`.
   - Verify true parametric history propagation before sign-off: change a driving parameter via `parameter_set`, confirm `check` stays `ok: true` (`exitCode: 0`), and confirm `export_snapshot` reflects the expected `totals.bboxMm` and `totals.volumeMm3` change (then restore or keep the target nominal revision).
6. **Persist & Export Deliverables**:
   - Export verified B-rep manufacturing geometry via `export_step` and save the parametric history source via `doc_save`.

## Bottleneck Telemetry & Honest Escalation
When a photo-to-parametric run cannot converge within tolerance, classify the root bottleneck honestly instead of faking geometry:
- `dimension_estimation` — missing/ambiguous physical scale anchor or perspective foreshortening prevents metric calibration.
- `curved_surface_sketch` — complex freeform/organic curves or multi-view curvature cannot be recovered cleanly from a single orthographic view.
- `reference_selection` — downstream face/edge/hole reference breaks or drifts after upstream sketch/feature edits (`inspect_entity_provenance`).
- `history_propagation` — mutating a driving parameter fails to update B-rep geometry or breaks topology on rebuild.
- `visual_mismatch` — B-rep builds cleanly, but `compare_picture` `silhouetteIoU` / chamfer error remains outside tolerance.

## Completion Gate & Deliverables
- `check`: `ok === true` and `exitCode === 0` before and after parametric history edit
- `compare_picture`: `ok === true`, `metrics.silhouetteIoU >= 0.85` (or case target), `silhouetteFraming.notDimensionalProof === true` acknowledged with explicit physical dimensional anchor
- History-edit propagation verified: mutating a bound driving parameter updates `totals.bboxMm` / `totals.volumeMm3` cleanly with zero broken topology
- Deliverables on disk: `.bcad` history source + ISO 10303 `.step` + silhouette comparison `diff.png`

## Failure Recovery Paths
- `AMBIGUOUS_SILHOUETTE` or `EMPTY_SILHOUETTE` from `compare_picture`: retry with `segmentationMode: "color"` and explicit `backgroundColor: [r, g, b]`, or pass an explicit binary `mask` override.
- `silhouetteIoU` below target (`visual_mismatch`): inspect the red (model-only) and blue (reference-only) diff regions in `diffOut`, adjust driving parameters via `parameter_set` or `edit_upstream_feature`, and re-verify.
- `dimension_estimation` missing anchor: stop guessing scale and ask the user for one known length, diameter, or pitch in millimeters.
- `reference_selection` or `history_propagation` failure after edit: inspect entity bindings via `inspect_entity_provenance`, rebind parameters cleanly via `parameter_set`, and re-run `check`.
