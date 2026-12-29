---
name: barocss-mcad-ecad-verification
description: End-to-end outcome workflow for MCAD-ECAD integrated verification covering KiCad PCB import, board-to-enclosure fit, physical connection tracing, cross-model load handoff, PCB thermal junction margins with provenance honesty, enclosure clearance, BOM budget check, and explicit uninspected separation.
metadata:
  layer: workflow
  eval_case: wf-06-mcad-ecad-verification
  domains: assemblies, fea-cae, tolerances, checking, exchange
---

# BaroCSS CAD — Workflow: MCAD-ECAD Integrated Verification

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `assemblies` (`../barocss-cad/domains/assemblies.md`) — multi-part mates, clearance, and the 6-rule mechanical design-rules checklist.
- `fea-cae` (`../barocss-cad/domains/fea-cae.md`) — `analyze_thermal` boundary conditions, mesh convergence, and thermal limits.
- `tolerances` (`../barocss-cad/domains/tolerances.md`) — `analyze_tolerance` 1D stack-up and fit clearances.
- `checking` (`../barocss-cad/domains/checking.md`) — strict `check`, `check_design_rules`, `render_preview`, and atomic `doc_save`.
- `exchange` (`../barocss-cad/domains/exchange.md`) — deterministic `export_step` and `export_snapshot`.

## Execution Sequence
1. **Import Board & Establish Baseline**: Call `pcb_import` (`source` or `path`, `out`) to convert `.kicad_pcb` into a `.bcad` document (or call `doc_open` on an existing board/enclosure document). Run `check` (`ok: true`) and `export_snapshot` to record `document.revision`.
2. **Board-to-Enclosure Alignment & Fit Check**: Call `pcb_fit_check` (`docPath`, `fitSpecPath` or `fitSpec`, optional `manifestPath`, `evaluateBodies: true`, `out`) to verify mounting-hole alignment, lid clearance, connector wall cutouts, and cable-plug insertion envelopes. When updating a board revision, call `pcb_revision_diff` (`currentPath`, `candidatePath`) before re-running fit verification.
3. **Physical Connection Tracing (Mechanical, Electrical & Signal)**:
   - Verify every cross-domain connection matches on both ends:
     - **Mechanical fastening**: PCB mounting holes align with enclosure standoffs and fastener access cones (`pcb_fit_check` mounting checks + `check_design_rules`).
     - **Electrical connectors**: Board connector footprints align with enclosure port cutouts and plug-insertion clearance zones (`pcb_fit_check` connector ports).
     - **Signal & power paths**: Harness/cable corridors between board headers and actuators/sensors remain clear of moving or structural solids (`check`, `export_snapshot`, `render_preview`).
4. **Cross-Model Load Handoff & Component Thermal Declarations**:
   - Declare dissipating component specs on `doc.pcb.components[].thermal` (`powerW`, `thetaJaCPerW` or `thetaJcCPerW`, `maxJunctionTempC`, `source: "manual" | "datasheet" | "estimated"`, optional `sourceNote`; authored in the `.bcad` document or via `@barocss/cad-model` `setPcbComponentThermal` — note that no standalone MCP thermal-setter mutation tool is registered yet).
   - Whenever one model's output feeds another model's input (for example, actuator/motor torque demand -> driver stage `powerW` -> `analyze_thermal`, or thermal rise -> differential clearance stack-up in `analyze_tolerance`), record exact **units** (`N·m`, `W`, `°C/W`, `mm`), **assumptions** (ambient temperature, duty cycle, convection `h`), and **safety margin**.
5. **Thermal Conduction & Junction-Margin Verification**:
   - Call `analyze_thermal` (`path`, `material`, `resolution`, `ambientTempC`, `includePcbHeatSources: true`, `checkConvergence: true`).
   - Inspect `pcbThermal.components` (`estimatedJunctionTempC`, `maxJunctionTempC`, `marginC`, `pass`, `source`, `isEstimated`) and `pcbThermal.provenanceSummary`. Always preserve `source` verbatim — never present `source: "estimated"` values as confirmed datasheet limits.
   - Inspect `pcbThermal.uninspected`: undeclared PCB components MUST remain explicitly separated as `uninspected` (never silently omitted or reported as `pass`).
   - Pass `includePcbHeatSources: false` only when intentionally isolating bare-body conduction from PCB dissipation.
6. **Enclosure Clearance, Tolerance & Firmware/Control Boundary Cross-Check**:
   - Call `check_design_rules` (`path`, `defaultToleranceStackMm`) and `analyze_tolerance` to confirm enclosure clearance and assembly retention.
   - **Firmware & Control Interface Cross-Check**: Confirm declared sensor input ranges, actuator torque/travel limits, and safety-stop conditions match mechanical joint/stop declarations in the CAD assembly. *(Scope boundary: firmware source-code verification itself is out of scope; only the mechanical-to-control boundary contract is verified.)*
7. **BOM Budget Check & Deliverables**:
   - Call `bom_sourcing` (`action: "status"`, `lines`, optional `budgetLimit`, `targetCurrency`) to compare approved committed BOM totals against budget. Unpriced or unapproved items MUST be reported separately as `uninspected` / unpriced (never assumed zero cost).
   - Export verified deliverables via `export_step` and `doc_save`.

## Common Integration Failure-Mode Checklist
- **Connector interference & port mismatch**: Verify with `pcb_fit_check` (`connectorPorts` + `cablePlug` envelope) and orthographic `render_preview`.
- **Cable bend radius & routing clash**: Verify corridor width and minimum bend-radius clearance via `check`, `check_design_rules`, and `analyze_tolerance`.
- **Power / thermal budget shortfall**: Verify `pcbThermal.totalPowerW`, `pcbThermal.summary.minMarginC >= 0`, and resolve `provenanceSummary.hasEstimatedValues` against datasheets.
- **Sensor blind spot / mechanical occlusion**: Verify component height/lid clearance in `pcb_fit_check` and inspect sensor sightlines across `render_preview` (`iso`, `front`, `top`, `right`).

## Completion Gate & Deliverables
- Report every check using strict 3-way status (`pass` / `fail` / `uninspected`) and preserve thermal provenance (`datasheet` / `manual` / `estimated`):
  - `check`: `ok === true` and `exitCode === 0`
  - `pcb_fit_check`: zero failed checks, with any `untested` items explicitly listed
  - `analyze_thermal`: `ok === true`, `passed === true`, `meshConverged === true`, `pcbThermal.summary.ok === true`, and `pcbThermal.uninspected` explicitly disclosed
  - `bom_sourcing`: committed total within budget, or unpriced items explicitly separated as `uninspected`
- Deliverables on disk: `.bcad` source + `pcb-fit-report.json` + ISO 10303 `.step`

## Failure Recovery Paths
- `pcb_fit_check` hole/port fail: Adjust enclosure standoff coordinates or wall cutout via `parameter_set` / `feature_modify` and re-run `check` and `pcb_fit_check`.
- `analyze_thermal` component `marginC < 0`: Lower dissipation, add copper pour/heatsink, switch enclosure material, or improve convective boundary cooling, then re-run `analyze_thermal` (`checkConvergence: true`).
- `pcbThermal.provenanceSummary.hasEstimatedValues === true` or `uninspectedCount > 0`: Replace `estimated` specs with datasheet values and declare thermal specs on missing power-bearing components before release sign-off.
- `placementKind === "outside-domain"`: Select the enclosing body via `body` or verify board-to-enclosure placement coordinates before re-running `analyze_thermal`.
