---
name: barocss-simulation-signoff
description: End-to-end outcome workflow for multi-physics simulation sign-off in strict fail-fast order (geometry/interference -> converged structural FEA -> converged thermal conduction -> DFM manufacturability -> tolerance stack-up) producing a revision-pinned pass/fail/uninspected sign-off report.
metadata:
  layer: workflow
  eval_case: wf-07-simulation-signoff
  domains: assemblies, fea-cae, dfm-printing, checking, mechanical-verification
---

# BaroCSS CAD — Workflow: Multi-Physics Simulation Sign-Off

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `mechanical-verification` (`../barocss-cad/domains/mechanical-verification.md`) — fail-fast stage-gate rules and revision-change invalidation policy.
- `assemblies` (`../barocss-cad/domains/assemblies.md`) — solid interference and assembly design-rules checks.
- `fea-cae` (`../barocss-cad/domains/fea-cae.md`) — `analyze_fea` & `analyze_thermal` solver setup, `checkConvergence: true`, and Richardson extrapolation.
- `dfm-printing` (`../barocss-cad/domains/dfm-printing.md`) — `analyze_dfm` wall thickness, CNC, and mold draft gates.
- `checking` (`../barocss-cad/domains/checking.md`) — strict B-rep check, `export_snapshot`, and atomic `doc_save`.

## Execution Sequence
1. **Stage 1 — Baseline Geometry & Interference Gate**:
   - Open or create the model (`doc_open` or `doc_create` + `feature_add`), call `export_snapshot` to record `document.revision` and `snapshotSha256`, then run `check` (`ok: true`, `assembly.interferences: []`).
   - For multi-part assemblies, also run `check_design_rules` (`defaultToleranceStackMm`). Stop immediately if B-rep validity or interference fails.
2. **Stage 2 — Structural Stress / Safety Factor Gate (Mandatory Convergence)**:
   - Call `analyze_fea` (`material`, `voxelSizeMM`, `fixedFace`, `loadFace`, `loadForceN`, `targetSafetyFactor`, `checkConvergence: true`, `convergenceThresholdPct: 5`, `levels: 2` or `3`).
   - Require `converged === true`, `meshConverged === true`, `safetyStatus === "pass"`, and `minSafetyFactor >= targetSafetyFactor`. Never sign off when `meshConverged === false` or `safetyStatus === "unconverged"`.
3. **Stage 3 — Thermal Conduction Gate (Mandatory Convergence)**:
   - Call `analyze_thermal` (`material`, `resolution`, `mode`, `boundaries`, `maxAllowedTempC`, `includePcbHeatSources: true`, `checkConvergence: true`, `convergenceThresholdPct: 5`, `levels: 2` or `3`).
   - Require `converged === true`, `meshConverged === true`, `thermalStatus === "pass"`, and `passed === true`. If `pcbThermal` is present, verify `pcbThermal.summary.ok === true` and disclose any `pcbThermal.uninspected` components or `estimated` provenance.
4. **Stage 4 — DFM Manufacturability Gate**:
   - Call `analyze_dfm` (`minWallMM`, `minToolRadiusMM`, `maxHoleAspectRatio`, `maxPocketDepthRatio`, `minDraftAngleDeg`, `pullDirection`) and confirm `passed === true`.
5. **Stage 5 — Tolerance Stack-Up & Final Sign-Off Deliverables**:
   - Run `analyze_tolerance` when fit clearances govern assembly function (otherwise record tolerance stack-up explicitly as `uninspected`).
   - Export verified manufacturing geometry via `export_step` and persist via `doc_save`, pinning every stage outcome to the single verified `document.revision`.

## Sign-Off Report Format (`pass` / `fail` / `uninspected`)
Report every stage explicitly — never omit an unexecuted stage and never promote an unexecuted stage to `pass`:

| Stage | Tool | Status (`pass` / `fail` / `uninspected`) | Observed vs Target | Convergence | Revision |
| --- | --- | --- | --- | --- | --- |
| 1. Geometry & Interference | `check` / `check_design_rules` | `pass` / `fail` / `uninspected` | `interferences`, B-rep validity | N/A | `<revision>` |
| 2. Structural FEA | `analyze_fea` | `pass` / `fail` / `uninspected` | `minSafetyFactor >= targetSafetyFactor` | `meshConverged` (`maxDeltaPct`) | `<revision>` |
| 3. Thermal Analysis | `analyze_thermal` | `pass` / `fail` / `uninspected` | `maxTempC <= maxAllowedTempC` (+ `pcbThermal.summary.minMarginC`) | `meshConverged` (`maxDeltaPct`) | `<revision>` |
| 4. DFM Manufacturability | `analyze_dfm` | `pass` / `fail` / `uninspected` | `minWallMM`, CNC/mold checks | N/A | `<revision>` |
| 5. Tolerance Stack-Up | `analyze_tolerance` | `pass` / `fail` / `uninspected` | `worstCase.passesSpec`, `cpk >= targetCpk` | N/A | `<revision>` |

## Completion Gate & Deliverables
- `check`: `ok === true` and zero solid interferences
- `analyze_fea`: `ok === true`, `converged === true`, `meshConverged === true`, `passed === true`
- `analyze_thermal`: `ok === true`, `converged === true`, `meshConverged === true`, `passed === true`
- `analyze_dfm`: `ok === true`, `passed === true`
- Every skipped or non-applicable stage explicitly marked `uninspected` in the sign-off report; all passing stages pinned to the same `document.revision`
- Deliverables on disk: `.bcad` source + ISO 10303 `.step` + revision-pinned sign-off summary

## Failure Recovery Paths
- `safetyStatus === "unconverged"` or `thermalStatus === "unconverged"`: Re-run `analyze_fea` at `voxelSizeMM <= recommendedVoxelSizeMM` or `analyze_thermal` at `resolution >= recommendedResolution` until `meshConverged === true`.
- `minSafetyFactor < targetSafetyFactor`, `maxTempC > maxAllowedTempC`, or `analyze_dfm` failure: Modify geometry via `parameter_set` / `feature_modify`, then re-run **all** sign-off stages from Stage 1 against the new `document.revision`.
- `REVISION_MISMATCH` or stale prior stage result: Re-fetch `export_snapshot` and re-execute every invalidated downstream stage before issuing sign-off.
