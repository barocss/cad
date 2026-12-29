# BaroCSS CAD — Mechanical Verification Stage-Gate Skill

Use this skill to orchestrate an end-to-end mechanical part or assembly from parametric design through pre-manufacturing sign-off. It defines the **execution order, stage-gate pass criteria, fail-fast rule, and revision-invalidation re-run rule** across existing BaroCSS CAD verification tools.

For detailed per-tool options, boundary conditions, or format matrices, load the linked domain skills via `skill_reference` rather than duplicating their checklists here.

## Stage-Gate Pipeline (Execute Strictly in Order)

| Stage | Gate Name | Primary MCP Tools | Pass Criteria | Detailed Domain Reference |
|---|---|---|---|---|
| 1 | **Design Baseline & Snapshot** | `export_snapshot` | Valid parametric model; record `document.revision`, `snapshotSha256`, `totals.volumeMm3`, and `totals.bboxMm`. | `modeling`, `sketching` |
| 2 | **Strict B-Rep & Requirement Check** | `check` | `ok === true`, `exitCode === 0`, watertight closed manifold B-rep, positive volume, zero self-intersections, zero hard requirement failures. | `checking` |
| 3 | **Tolerance Stack-Up & Fit** | `analyze_tolerance` | All critical functional loops satisfy worst-case `min >= 0` (or approved RSS / `Cpk` production yield target). | `tolerances` |
| 4 | **Structural FEA, Thermal, Fatigue & DFM** | `analyze_fea`, `analyze_thermal`, `analyze_dfm` | `passed === true`, `meshConverged === true` (`checkConvergence: true`), safety factor meets static/fatigue target, thermal limits respected, and zero blocking DFM violations for the target process. | `fea-cae`, `dfm-printing` |
| 5 | **Assembly Interference & Clearance** | `check`, `render_preview` | *(Assemblies only)* All mates converge within tolerance, zero unintended solid-solid interference, and multi-view visual clearances confirmed. | `assemblies`, `checking` |
| 6 | **STEP Cross-Verification** | `export_step`, `import_step`, `compare_bodies` | Deterministic STEP export succeeds with `sha256` receipt, re-imported B-rep passes strict validation, and body volume/bounding-box deltas stay within manufacturing tolerance. | `exchange` |
| 7 | **Pre-Manufacturing Re-Run & Safe Save** | `export_snapshot`, `check`, `doc_save` | Current `document.revision` matches the revision verified in Stages 2–6 with zero unverified edits; atomic `doc_save` completes cleanly. | `checking`, `exchange` |

## Fail-Fast Rule (Do Not Run Downstream Stages After a Failure)

- **Stop immediately on any gate failure.** Never run `analyze_fea`, `analyze_thermal`, `analyze_dfm`, or `export_step` on a model that failed Stage 2 (`check`), and never proceed to STEP export if Stage 3–5 gates fail.
- Read the structured `refusal.code` and `refusal.hint`, fix the root cause in the parametric model (passing `expectedRevision`), and restart verification from Stage 2 (`check`).
- Skip a stage **only** when it does not apply to the part (e.g., Stage 5 for a single-body part, or `analyze_thermal` when no thermal load exists) and explicitly record why it was skipped.

## Revision-Change Invalidation & Pre-Manufacturing Re-Run Rule

- **Every verification artifact is bound to a single `document.revision` (and `snapshotSha256`).**
- If `document.revision` changes at any point—whether from `parameter_set`, `feature_add`, `feature_modify`, direct edits (`move_face`, `move_edge`, `resize_cylinder`), undo/redo, or a live CAD Studio save—**discard all prior Stage 2–6 pass results as stale**.
- Before exporting final manufacturing deliverables (`export_step`, `export_stl`, `export_drawing`) or declaring a part ready for production, confirm `export_snapshot.document.revision` equals the revision of the latest passing gate suite. If it differs, re-run Stages 2–6 on the current revision before calling `doc_save` and exporting.

## Cross-References

- `checking` — strict `check` criteria, `expectedRevision` concurrency safety, `render_preview`, `compare_picture`, and Safe Save.
- `tolerances` — signed loop chains, worst-case vs. RSS/Cpk targets, and shop tolerance ranges.
- `fea-cae` — `analyze_fea` / `analyze_thermal` boundary conditions, material presets, safety factors, and mandatory `checkConvergence: true` mesh convergence checks (and cyclic-load fatigue margin targets).
- `dfm-printing` — process-specific manufacturability rules for 3D printing, CNC machining, and injection molding.
- `assemblies` — instance discovery, part-scoped edits, mates, and clearance rules.
- `exchange` — STEP/STL/DXF/PDF export receipts, `import_step` round-trip verification, and replay scripts.
