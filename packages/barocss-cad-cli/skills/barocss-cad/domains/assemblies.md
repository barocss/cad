# BaroCSS CAD — Assemblies, Mates & Clearance Skill

Use this skill when placing multiple parts, defining rigid transforms or kinematic mates, verifying zero interference, or generating assembly BOMs and exploded views.

## Workflow
1. **Discover instance IDs**: call `export_snapshot` to inspect `"base"` and all placed child `instances` along with per-body bounding boxes, centroids, and mass properties.
2. **Part-scoped edits**: pass `part: "<instanceId>"` (and `expectedRevision`) to `feature_add`, `feature_modify`, or `parameter_set` when modifying a specific sub-part inside an assembly.
3. **Apply the Mechanical Design Rules Checklist** (below) before finalizing mates, fits, or fastener placements.
4. **Mate, interference & design-rules verification**:
   - Run `check_design_rules` (or `barocss-cad check <file.bcad> --design-rules --tolerance-stack <mm>`) alongside `check` to verify disassembly order, zero interlock, DOF/axial retention, zero over-constraint, worst-case tolerance clearance, and fastener tool access.
   - Leave intentional radial/axial fit clearance (e.g. `0.1`–`0.25 mm` for slip fits, `0.2`–`0.3 mm` for 3D-printed snap fits) so mating bodies never trigger unintended interference.
5. **Visual verification**: inspect `render_preview` across `iso`, `front`, `top`, and `right` views to confirm fastener alignment, port access, and clearance envelopes.

## Mechanical Design Rules Checklist

Review every rule below during assembly design. Each item is actionable on its own (via geometry inspection and engineering calculations) and maps directly to an executable BaroCSS CAD verification tool.

| # | Design Rule | Rule ID | What to Verify (Standalone Guidance) | Executable Verification |
|---|---|---|---|---|
| 1 | **Assembly Sequence & Interlock Freedom** | `assembly_sequence`, `interlock` | Every non-grounded part has at least one collision-free insertion/extraction path into the stationary base; no two parts mutually trap or interlock each other inside closed pockets. | `check_design_rules` / `barocss-cad check <file.bcad> --design-rules` (`assemblySummary.fullyDisassemblable === true`, `interlockedIds === []`); inspect slide-out paths with `render_preview`. |
| 2 | **Axial & Radial Retention per Part** | `constraint_completeness` | Every shaft, pin, bearing, bushing, and cover has positive radial AND axial retention (shoulders, stepped bores, retaining rings/clips, or mated stop faces). Never leave a shaft with `concentric` alone (`unretained_axial`) or a floating unmated part (`dof=6`). | `check_design_rules` (`constraint_completeness === PASS`); verify stop-face contact and bounding-box overlap via `export_snapshot`. |
| 3 | **Over-/Under-Constraint Avoidance** | `constraint_completeness`, `over_constraint` | Use a clean 3-2-1 orthogonal datum scheme (primary plane + secondary plane/axis + tertiary stop = 0 residual DOF, 0 redundant mates). Eliminate duplicate parallel distance/coincident locks and closed mate loops; explicitly list intentional moving joints in `allowedFreeDofParts`. | `check_design_rules` (`over_constraint === PASS`, `constraint_completeness === PASS`); `check` (`assembly.problems === []`). |
| 4 | **Tolerance Stack-Up & Fit Clearances** | `tolerance_interference` | Confirm nominal radial/axial gaps strictly exceed worst-case tolerance stack-up (`nominalClearanceMm > toleranceStackMm`; e.g., `0.1–0.25 mm` machined slip fit, `0.2–0.3 mm` 3D-printed clearance, ISO 286 H7/g6). | `check_design_rules` (`defaultToleranceStackMm` / `tolerancePairs`), `barocss-cad check <file.bcad> --design-rules --tolerance-stack <mm>`, and `analyze_tolerance`. |
| 5 | **Interference & Clearance Matrix** | `tolerance_interference` | Confirm zero solid-solid penetration (`overlapMm3 === 0`, `clashCount === 0`) and adequate minimum clearance between all non-mated component pairs across nominal and extreme poses. | `check` (`assembly.interferences === []`), `barocss-cad assembly check-interference <file.bcad>`, and `check_design_rules` (`assemblySummary.clashCount === 0`). |
| 6 | **Fastener & Tool-Approach Access** | `fastener_accessibility` | Keep an unobstructed straight-line driver/socket/hex-key clearance cone above every screw or bolt head plus radial wrench swing clearance; avoid overhanging flanges, walls, or adjacent parts blocking tool insertion. | `check_design_rules` (`fasteners: [...]`, `fastener_accessibility === PASS`) and orthographic `render_preview` (`top`, `front`, `right`). |
| 7 | **Sequential Process State Carryover** *(when applicable)* | `state_carryover` | For multi-step thermal, clamp-preload, or wear sequences, carry residual deformation/clearance shifts forward across steps instead of evaluating steps independently. | `check_design_rules` (`processSequence`, `state_carryover === PASS`). |

### Self-Check Before Sign-Off
- Never assume an unexecuted or `UNVERIFIED` rule passed: supply `defaultToleranceStackMm` / `tolerancePairs` and `fasteners` when those features are present, and resolve every `FAIL` item using the reported `remediation` before running `doc_save`.
