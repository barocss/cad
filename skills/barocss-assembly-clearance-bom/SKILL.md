---
name: barocss-assembly-clearance-bom
description: End-to-end outcome workflow for assembling linked part occurrences, running strict assembly interference/clearance verification, and exporting deterministic multi-body STEP and snapshot BOM.
metadata:
  layer: workflow
  eval_case: wf-03-assembly-clearance-bom
  domains: assemblies, tolerances, checking, exchange
---

# BaroCSS CAD — Workflow: Multi-Part Assembly Interference Check & Snapshot BOM

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `assemblies` (`../barocss-cad/domains/assemblies.md`) — linked occurrences, part-scoped edits, mates, interference & clearance gates, and the Mechanical Design Rules Checklist (`check_design_rules`).
- `tolerances` (`../barocss-cad/domains/tolerances.md`) — 1D worst-case / RSS fit stack-up across mating interfaces.
- `checking` (`../barocss-cad/domains/checking.md`) — strict `check` gate (`assembly.ok === true`).
- `exchange` (`../barocss-cad/domains/exchange.md`) — multi-body STEP export and snapshot digests.

## Execution Sequence
1. **Prepare Component Parts**: Build or verify component `.bcad` files in workspace (`workspace_list`, `doc_create`, `feature_add`, `doc_save`).
2. **Compose Assembly Occurrences**: Create assembly `.bcad` and insert occurrences with `insert_linked_design` (grounding the base component and positioning mating parts).
3. **Run Interference, Design-Rules & Tolerance Audit**: Call `check` and `check_design_rules` (following the 6-rule Mechanical Design Rules Checklist in `assemblies` / `checking`) and verify `assembly.present === true`, `assembly.ok === true`, `assembly.interferences.length === 0`, and zero design-rule failures. Optionally run `analyze_tolerance` across mating stack dimensions.
4. **Export Assembly BOM Snapshot & STEP**: Call `export_snapshot` (recording per-body volumes, bounding boxes, and `snapshotSha256`), `export_step`, and `doc_save`.

## Completion Gate & Deliverables
- `check`: `ok === true`, `assembly.ok === true`, `assembly.interferences.length === 0`
- `export_snapshot`: `bodies.length >= 2` with positive volume per occurrence
- Deliverables on disk: assembly `.bcad` + multi-body `.step` + deterministic JSON snapshot BOM

## Failure Recovery Paths
- `check` fails with `assembly.interferences.length > 0`: Inspect reported `overlapMm3` and pair IDs, adjust occurrence `position` or mating feature clearance, and re-run `check`.
- `NO_PART` / broken linked source: Call `refresh_linked_designs` or `relink_occurrence` within the workspace root.
