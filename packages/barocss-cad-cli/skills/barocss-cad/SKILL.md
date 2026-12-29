---
name: barocss-cad
description: Parametric B-rep CAD modeling, verification, visual inspection, CAE analysis, and manufacturing export using the barocss-cad MCP server and Live CAD Studio bridge. Use whenever designing, editing, checking, or exporting 3D mechanical parts, enclosures, brackets, assemblies, or engineering drawings (.bcad, STEP, STL, GLB, DXF, SVG, PDF).
---

# BaroCSS CAD — Parametric Engineering Skill

Use this skill whenever creating or modifying 3D CAD parts, assemblies, CAE analyses, or manufacturing exports through the `barocss-cad` MCP tools and CLI.

## 1. Core Engineering Protocol (Follow in Order)

1. **Inspect Workspace & Selection First**
   - Call `workspace_list` to discover existing `.bcad` files in the project workspace.
   - Call `studio_selection` when the user refers to "this face", "selected edge", or "highlighted body" — it returns the exact faces, edges, bodies, and instances currently selected in the live CAD Studio 3D viewport.
   - Open an existing model with `doc_open` or start cleanly with `doc_create`.

2. **Load Focused Domain Guidance On Demand (`skill_reference`)**
   - Call `skill_reference` with no arguments to list all modular domain skills, or pass `{ "topic": "<topic>" }` to load task-specific best practices:
     - `modeling` — 3D solids, feature ordering, booleans, fillets/chamfers (`overflow: 'auto'`), pipe manifold shell, draft
     - `sketching` — 2D profiles, closure rules, selective 2D edge extrude (`edgeIndices`), constraints, revolve axis safety
     - `sheet-metal` — base/edge flanges, corner overlaps & miters, perforations, flat pattern DXF
     - `assemblies` — instances, part-scoped edits, mates, interference & clearance, and the 6-rule Mechanical Design Rules Checklist (`check_design_rules`)
     - `drawings` — multi-view HLR projections, curved-edge Break Views (`export_drawing`), `mm`/`in` units, PDF/DXF
     - `fea-cae` — `analyze_fea` & `analyze_thermal` closed-loop stress/thermal verification
     - `dfm-printing` — `analyze_dfm` for FDM/SLA/SLS 3D printing, CNC machining, injection molding
     - `tolerances` — `analyze_tolerance` worst-case & RSS stack-up, Cpk, datum chains
     - `exchange` — STEP, STL, GLB, DXF, SVG, PDF export/import & timeline script replay
     - `checking` — strict `check` / `check_design_rules` / `readiness` gates, `expectedRevision` safety, `compare_picture`, Safe Save
     - `mechanical-verification` — end-to-end stage gates (design -> check -> tolerance -> FEA/thermal/fatigue/DFM -> assembly -> STEP cross-check) & pre-manufacturing revision re-run rules

3. **Model Parametrically & Edit Directly (Never Hardcode Critical Dimensions)**
   - For rapid CLI/script iteration, inspect the ultra-compact DSL spec (`barocss-cad spec` / MCP resource `barocss://script_spec`, `<= 1,000` tokens) and run single-pass evaluation + topology + semantic diagnostics via `barocss-cad eval <script|doc|-> --json` (or MCP `eval_script` in `--tools full`). Start `barocss-cad session serve` to auto-route repeat `eval --json` runs through the warm daemon.
   - Define named design variables first using `parameter_set` (e.g., `width`, `depth`, `height`, `wall`, `hole_d`, `fillet_r`).
   - Build features using `feature_add`, `feature_modify`, or deterministic scripts via `replay_script` referencing those named parameters so downstream edits propagate cleanly.
   - For Instant3D-style edits on an existing 3D face or edge, call `inspect_entity_provenance` then `edit_upstream_feature` to mutate the upstream feature or bound parameter **in place** without growing history. For direct push/pull, edge slide/tilt/fillet/chamfer (including `autoReblend`), or hole resizing, call `move_edge`, `move_face`, or `resize_cylinder`.
   - Call `commands_schemas` whenever you need exact input schemas for a modeling command.

4. **Run the Strict B-rep, Design-Rules & Manufacturing Gate (`check` / `check_design_rules`)**
   - After every modeling milestone, run `check` (or `barocss-cad check <file.bcad>`). For multi-part assemblies, also run `check_design_rules` (or `barocss-cad check <file.bcad> --design-rules`) against the Mechanical Design Rules Checklist in `assemblies` / `checking`.
   - Never treat a part as complete until `check` reports `ok: true` with `exitCode: 0` (closed manifold B-rep, positive volume, zero self-intersections, zero hard requirement failures).
   - If a refusal or geometry error occurs, read the structured `refusal.code` and `refusal.hint`, fix the root cause (e.g., reduce fillet radius below wall/edge limit), and re-run `check`.

5. **Verify Visually with Multi-View Previews**
   - Call `render_preview` across orthographic and isometric angles (`iso`, `front`, `top`, `right`) to confirm proportions, clearances, hole alignment, and feature orientation.
   - When matching a photo, sketch, or silhouette reference, call `compare_picture` to quantify IoU and alignment error.

6. **Save & Export Manufacturing Deliverables**
   - Persist validated changes with `doc_save` — if CAD Studio is running (`barocss-cad studio`), the 3D viewport live-reloads over SSE in under 50 ms.
   - Export verified deliverables using `export_step` (AP214/AP203 B-rep), `export_stl` (3D printing mesh), `export_drawing` (`svg`, `pdf`, `dxf` with optional curved-edge `breakView`), or `export_asset` (`glb`, `svg`, `dxf`, `pdf`).

## 2. Live Studio Bi-Directional Workflow

To give the user real-time 3D WebGPU feedback while you edit from Claude Code, Codex, or Cursor:

```bash
barocss-cad studio ./part.bcad --port 52024
barocss-cad mcp --print-config --client all
```

- Every `doc_save` / `feature_add` / `parameter_set` call on a bound `.bcad` document streams immediately to CAD Studio over `/api/mcp-live-doc/stream`.
- When the user clicks a face, edge, or body in CAD Studio, Studio syncs the selection to `/api/mcp-live-selection`, which you read via `studio_selection`.
- Manual edits saved in CAD Studio push back to disk atomically; re-run `doc_open` or inspect `revision` before applying dependent edits.

## 3. Refusal Recovery Quick Reference

| Refusal / Failure | Recommended Action |
|---|---|
| `FILLET_RADIUS_TOO_LARGE` / edge failure | Reduce fillet/chamfer radius, pass `overflow: 'auto'` to consume narrow adjacent bevels/fillets, or apply fillet after major Boolean cuts. |
| `NON_MANIFOLD` / open shell | Check sketch closure, avoid zero-thickness tangency, and re-run `check`. |
| `REVISION_MISMATCH` / `COMMAND_STALE` | Re-read current document revision via `export_snapshot` or `doc_open` before retrying. |
| `NO_PART` | Call `export_snapshot` to inspect valid instance IDs (`"base"` or assembly child IDs). |
| `UNKNOWN_SKILL` | Call `skill_reference` with no `topic` to list all valid domain skill topics. |
