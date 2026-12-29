# BaroCSS CAD — Strict Verification, Safe Save & Visual QA Skill

Use this skill as the mandatory sign-off gate before declaring any part, assembly, or modification complete.

## Mandatory Quality Gate Checklist
1. **Strict B-Rep & Requirement Check (`check`)**:
   - Confirm `ok: true` and `exitCode: 0` (closed manifold B-rep, positive volume, valid Euler-Poincaré genus, zero drawing/assembly errors, zero hard requirement failures).
2. **Assembly Mechanical Design-Rules Gate (`check_design_rules` / `check --design-rules`)**:
   - For every multi-part assembly, verify all 6 core mechanical design rules before sign-off (see `assemblies` for detailed guidance):
     - **Assembly sequence & interlock** (`assembly_sequence`, `interlock`): every part has a collision-free insertion/removal trajectory (`fullyDisassemblable === true`, `interlockedIds === []`).
     - **Axial & radial retention** (`constraint_completeness`): zero floating parts (`dof=6`) and zero axially unretained shafts/pins (`unretained_axial`; add shoulders, retainers, or stop mates).
     - **Over-/under-constraint freedom** (`constraint_completeness`, `over_constraint`): clean 3-2-1 datum mates with zero redundant parallel locks or closed mate loops.
     - **Tolerance stack-up & fit clearances** (`tolerance_interference`): nominal gaps exceed worst-case tolerance stack-up (`barocss-cad check <file.bcad> --design-rules --tolerance-stack <mm>`, `analyze_tolerance`).
     - **Interference & clearance** (`tolerance_interference`, `assembly`): zero solid-solid overlap (`assembly.interferences === []`, `barocss-cad assembly check-interference <file.bcad>`).
     - **Fastener & tool access** (`fastener_accessibility`): unobstructed driver/wrench approach cone above every fastener (`fasteners` spec + orthographic `render_preview`).
   - Treat `UNVERIFIED` or `NOT_RUN` as incomplete — never promote an unexecuted check to `PASS`.
3. **Manufacturing / Print Readiness Verdict (`barocss-cad readiness`)**:
   - Run `barocss-cad readiness <file.bcad|stl|obj>` to obtain a single aggregated verdict (`ready` vs `not_ready` / `incomplete` / `unverified_heuristics_only`) with provenance breakdown (`verified_tool`, `cited_standard`, `heuristic`) and itemized score deductions.
4. **Deterministic Snapshot (`export_snapshot`)**:
   - Verify `totals.volumeMm3`, `totals.bboxMm`, `sdkVersion`, `disk` metadata, and `snapshotSha256`.
   - Record `document.revision` and pass it as `expectedRevision` on subsequent mutating calls (`feature_add`, `feature_modify`).
5. **Visual Multi-View Inspection (`render_preview`)**:
   - Render `iso`, `front`, `top`, and `right` views (returned both as structured metadata and an inline `image/png` MCP image content block when inline output is enabled) and visually verify symmetry, clearances, through-holes, chamfers, and zero unintended protrusions.
6. **Reference Silhouette Verification (`compare_picture`)**:
   - When modeling from a photo or reference silhouette, run `compare_picture` (inspecting both numeric IoU/chamfer metrics and the inline diff PNG MCP image content block) and iterate dimensions until alignment meets target precision.
7. **External Mesh Gate (`mesh_check` / `mesh_repair`)**:
   - Before importing or converting external `.stl`/`.obj` files, run `mesh_check` (`strict: true`), repair to a new `--out` path via `mesh_repair` until `repairableDefectsRemaining === 0`, and halt for human review if `unrepairableDefectsRemaining > 0` (`selfIntersections`).
8. **Atomic Safe Save (`doc_save`)**:
   - `doc_save` validates round-trip deserialization before replacing the `.bcad` file on disk so corrupt documents can never overwrite a working file.
