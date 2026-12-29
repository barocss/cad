# BaroCSS CAD Skill Evaluation Harness (`evals/`)

Regression evaluation suite for BaroCSS CAD core domain skills (`skills/barocss-cad/domains/*.md`) and outcome-oriented workflow skills (`skills/barocss-*/SKILL.md`).

## Scope & Boundary

- **External Skill Behavior & Contract Evals (`evals/`)**: Verifies that every distributed skill (`plugin.json`, `.claude-plugin/`, `.codex-plugin/`, `.github/plugin/`, and `@barocss/cad-cli/skills/`) maintains required domain links, tool guidance, completion gates, recovery instructions, and passes its 1:1 end-to-end MCP workflow execution (`check` gate, CAE/DFM verification, volume bounds, and STEP/STL/DXF/PDF deliverables).
- Kept separate from internal `AGENTS.md` rule-pruning audits; optional LLM token/cost telemetry attaches via `--model <model-id>` at manual/release gates.

## 1:1 Workflow Skill to Eval Case Mapping

| Eval Case ID | Workflow Skill | Core Domain Modules Referenced | Verified Deliverables |
| --- | --- | --- | --- |
| `wf-01-enclosure-to-3d-print` | `barocss-enclosure-to-3d-print` | `modeling`, `dfm-printing`, `checking`, `exchange` | `.bcad`, `.stl` (`analyze_dfm` passed) |
| `wf-02-bracket-to-drawing-pdf` | `barocss-bracket-to-drawing-pdf` | `modeling`, `sketching`, `fea-cae`, `drawings`, `checking` | `.bcad`, `.pdf`, `.step` (`analyze_fea` FoS >= 1.5) |
| `wf-03-assembly-clearance-bom` | `barocss-assembly-clearance-bom` | `assemblies`, `tolerances`, `checking`, `exchange` | `.bcad`, `.step`, snapshot BOM (`interferences === 0`) |
| `wf-04-sheet-metal-to-dxf` | `barocss-sheet-metal-to-dxf` | `sheet-metal`, `sketching`, `checking`, `exchange` | `.bcad`, `.dxf`, `.step` |
| `wf-05-step-import-edit-export` | `barocss-step-import-edit-export` | `exchange`, `modeling`, `checking` | `.bcad`, `.step` (`compare_bodies` verified) |
| `wf-06-mcad-ecad-verification` | `barocss-mcad-ecad-verification` | `assemblies`, `fea-cae`, `tolerances`, `checking`, `exchange` | `.bcad`, `pcb-fit-report.json`, `.step` (connection tracing, load handoff, PCB thermal margins & provenance, uninspected separation) |
| `wf-07-simulation-signoff` | `barocss-simulation-signoff` | `assemblies`, `fea-cae`, `dfm-printing`, `checking`, `mechanical-verification` | `.bcad`, `.step` (fail-fast `check` -> converged `analyze_fea` -> converged `analyze_thermal` -> `analyze_dfm` -> `analyze_tolerance`) |
| `wf-08-robot-cell-layout` | `barocss-robot-cell-layout` | `assemblies`, `tolerances`, `checking`, `exchange` | `.bcad`, `.step` (robot + conveyor + work_table + safety_fence placement, `robot_list_joints`, `forward_kinematics` reach, `check` zero interference & snapshot BOM) |
| `wf-09-photo-to-parametric` | `barocss-photo-to-parametric` | `sketching`, `modeling`, `checking`, `exchange` | `.bcad`, `.step`, `diff.png` (`compare_picture` silhouette IoU + verified parametric history-edit propagation) |

## Running Skill Evals on Skill PRs & Releases

1. **Capture baseline before editing a skill**:
   ```sh
   node evals/run-evals.mjs --out /tmp/skill-eval-before.json
   ```
2. **Edit `skills/<skill>/SKILL.md` (and sync `packages/barocss-cad-cli/skills/`)**, then run comparison:
   ```sh
   node evals/run-evals.mjs --compare /tmp/skill-eval-before.json --out /tmp/skill-eval-after.json
   ```
   The runner records `passRate`, `skillChanges` (before/after `skillSha256`), `regressions`, and `improvements`, exiting non-zero (`1`) if any case fails or regresses.
3. **Run a single workflow eval during iteration**:
   ```sh
   node evals/run-evals.mjs --case wf-04-sheet-metal-to-dxf
   ```

## A/B Mechanical Design-Rules Checklist Eval (`evals/design-rules-ab/`)

Measures the quantitative pass-rate delta between baseline assemblies (no checklist) and checklist-guided assemblies across all 6 mechanical design rules (`assembly_sequence` / `interlock`, `constraint_completeness` / axial retention, `over_constraint`, `tolerance_interference`, solid interference, and `fastener_accessibility`), backed by `evaluateDocDesignRules` and audited against `skills/barocss-cad/domains/{assemblies,checking}.md`:

```sh
node evals/design-rules-ab/run-design-rules-ab.mjs --out /tmp/design-rules-ab-report.json
```
