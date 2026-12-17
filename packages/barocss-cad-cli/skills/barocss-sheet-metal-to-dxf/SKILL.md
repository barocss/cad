---
name: barocss-sheet-metal-to-dxf
description: End-to-end outcome workflow for modeling a uniform-thickness bent sheet-metal bracket/tray, passing unfold & B-rep verification, and exporting shop-ready DXF and STEP.
metadata:
  layer: workflow
  eval_case: wf-04-sheet-metal-to-dxf
  domains: sheet-metal, sketching, checking, exchange
---

# BaroCSS CAD — Workflow: Bent Sheet-Metal Part to Shop DXF

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `sheet-metal` (`../barocss-cad/domains/sheet-metal.md`) — `sheet-base`, `sheet-flange`, corner overlap/relief, bend radius, K-factor, flat-pattern rules.
- `sketching` (`../barocss-cad/domains/sketching.md`) — base tab 2D profile rules.
- `checking` (`../barocss-cad/domains/checking.md`) — strict manifold and unfold check gate.
- `exchange` (`../barocss-cad/domains/exchange.md`) — DXF and STEP deliverables.

## Execution Sequence
1. **Create Base Sheet Tab**: Call `doc_create`, add a closed base `sketch` and `sheet-base` (`thickness`, `bendRadius >= thickness`, `kFactor: 0.44`) via `feature_add`.
2. **Add Flanges & Cutouts**: Add `sheet-corner-relief`, `sheet-flange`, and clearance `hole` features outside bend zones.
3. **Run Strict Sheet & B-rep Gate**: Call `check` (`ok: true`, `exitCode: 0`) and `export_snapshot` to confirm positive single-body manifold volume.
4. **Export Shop DXF & STEP**: Call `export_asset` (`format: "dxf"`) or `export_drawing` (`format: "dxf"`), `export_step`, and `doc_save`.

## Completion Gate & Deliverables
- `check`: `ok === true` and `exitCode === 0` (zero `FLANGES_COLLIDE` or `FLAT_OVERLAPS`)
- Deliverables on disk: `.bcad` source + valid ASCII `.dxf` (`SECTION` ... `EOF`) + `.step`

## Failure Recovery Paths
- `FLANGES_COLLIDE`: Add `sheet-corner-relief` or set `cornerOverlap: "butt"` with positive `cornerGap` (`0.3` mm).
- `FLAT_OVERLAPS`: Reduce return flange length so unfolded bend legs do not overlap in 2D.
