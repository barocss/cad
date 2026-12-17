# BaroCSS CAD — Strict Verification, Safe Save & Visual QA Skill

Use this skill as the mandatory sign-off gate before declaring any part, assembly, or modification complete.

## Mandatory Quality Gate Checklist
1. **Strict B-Rep & Requirement Check (`check`)**:
   - Confirm `ok: true` and `exitCode: 0` (closed manifold B-rep, positive volume, valid Euler-Poincaré genus, zero drawing/assembly errors, zero hard requirement failures).
2. **Deterministic Snapshot (`export_snapshot`)**:
   - Verify `totals.volumeMm3`, `totals.bboxMm`, `sdkVersion`, `disk` metadata, and `snapshotSha256`.
   - Record `document.revision` and pass it as `expectedRevision` on subsequent mutating calls (`feature_add`, `feature_modify`).
3. **Visual Multi-View Inspection (`render_preview`)**:
   - Render `iso`, `front`, `top`, and `right` views and visually verify symmetry, clearances, through-holes, chamfers, and zero unintended protrusions.
4. **Reference Silhouette Verification (`compare_picture`)**:
   - When modeling from a photo or reference silhouette, run `compare_picture` and iterate dimensions until IoU / silhouette alignment meets target precision.
5. **Atomic Safe Save (`doc_save`)**:
   - `doc_save` validates round-trip deserialization before replacing the `.bcad` file on disk so corrupt documents can never overwrite a working file.
