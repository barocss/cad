# BaroCSS CAD — Strict Verification, Safe Save & Visual QA Skill

Use this skill as the mandatory sign-off gate before declaring any part, assembly, or modification complete.

## Mandatory Quality Gate Checklist
1. **Strict B-Rep & Requirement Check (`check`)**:
   - Confirm `ok: true` and `exitCode: 0` (closed manifold B-rep, positive volume, valid Euler-Poincaré genus, zero drawing/assembly errors, zero hard requirement failures).
2. **Deterministic Snapshot (`export_snapshot`)**:
   - Verify `totals.volumeMm3`, `totals.bboxMm`, `sdkVersion`, `disk` metadata, and `snapshotSha256`.
   - Record `document.revision` and pass it as `expectedRevision` on subsequent mutating calls (`feature_add`, `feature_modify`).
3. **Visual Multi-View Inspection (`render_preview`)**:
   - Render `iso`, `front`, `top`, and `right` views (returned both as structured metadata and an inline `image/png` MCP image content block when inline output is enabled) and visually verify symmetry, clearances, through-holes, chamfers, and zero unintended protrusions.
4. **Reference Silhouette Verification (`compare_picture`)**:
   - When modeling from a photo or reference silhouette, run `compare_picture` (inspecting both numeric IoU/chamfer metrics and the inline diff PNG MCP image content block) and iterate dimensions until alignment meets target precision.
5. **External Mesh Gate (`mesh_check` / `mesh_repair`)**:
   - Before importing or converting external `.stl`/`.obj` files, run `mesh_check` (`strict: true`), repair to a new `--out` path via `mesh_repair` until `repairableDefectsRemaining === 0`, and halt for human review if `unrepairableDefectsRemaining > 0` (`selfIntersections`).
6. **Atomic Safe Save (`doc_save`)**:
   - `doc_save` validates round-trip deserialization before replacing the `.bcad` file on disk so corrupt documents can never overwrite a working file.
