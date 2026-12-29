---
name: barocss-robot-cell-layout
description: End-to-end outcome workflow for parametric robot cell layout (conveyor, safety fence, work table, turntable, linear rail) with grounded/mated placement conventions, full-cell interference & BOM verification, and robot kinematic reach confirmation to the conveyor pick frame.
metadata:
  layer: workflow
  eval_case: wf-08-robot-cell-layout
  domains: assemblies, tolerances, checking, exchange
---

# BaroCSS CAD — Workflow: Parametric Robot Cell Layout & Reach Verification

## Domain Module References (Do Not Duplicate)
Load core domain rules on demand via `skill_reference`:
- `assemblies` (`../barocss-cad/domains/assemblies.md`) — multi-part instances, mates, grounding, solid interference/clearance, and mechanical design rules.
- `tolerances` (`../barocss-cad/domains/tolerances.md`) — pick/place clearance budgets and stack-up margin guidance.
- `checking` (`../barocss-cad/domains/checking.md`) — strict `check`, `check_design_rules`, `export_snapshot`, and atomic `doc_save`.
- `exchange` (`../barocss-cad/domains/exchange.md`) — multi-body `export_step` and robot URDF/MJCF deliverables.

## Parametric Cell Component Library & Parameter Selection
Use `@barocss/cad-model/robot` (`createRobotCellComponent`, `listRobotCellCatalog`, `placeRobotCellComponent`, `auditRobotCellPlacement`, `buildSampleRobotCellAssembly`) or structured MCP `assembly_insert_instance`:

| Component (`kind`) | Key Parameters (mm / deg) | Reference Frames | Parameter Selection Guidance |
| --- | --- | --- | --- |
| `conveyor` | `length`, `width`, `height`, `beltDirection` (`+x`/`-x`/`+y`/`-y`), `deckThickness`, `railHeight`, `legWidth` | `origin`, `entry`, `pick`, `exit` | Set `height` below the robot TCP hover plane (leave `>= 20 mm` clearance above `height + railHeight`). Align `beltDirection` with material flow. |
| `safety_fence` | `panelWidth`, `panelCount`, `height`, `doorWidth`, `doorPosition`, `postSize`, `panelThickness` | `origin`, `entry`, `door` | Place outside the robot's maximum swept reach envelope (`>= 150 mm` perimeter clearance) and verify `doorWidth <= panelWidth * panelCount - 2 * postSize`. |
| `work_table` | `length`, `width`, `height`, `topThickness`, `legSection` | `origin`, `entry`, `mount` | Match `height` to ergonomic/pick-plane elevation and keep `>= 50 mm` horizontal clearance from conveyor and pedestal footprints. |
| `turntable` | `diameter`, `height`, `rotationAxis` (`x`/`y`/`z`), `minAngleDeg`, `maxAngleDeg`, `platterThickness` | `origin`, `rotation_axis`, `mount` | Ensure `minAngleDeg < maxAngleDeg` and verify rotating fixture sweep stays clear of fence and conveyor rails. |
| `linear_rail` | `strokeLength`, `width`, `height`, `carriageLength`, `carriagePosition`, `carriageHeight` | `origin`, `entry`, `carriage` | Keep `carriagePosition` strictly within `[0, strokeLength - carriageLength]` and size `strokeLength` to span all stations. |

## Standard Placement Conventions & Execution Sequence
1. **Stage 1 — Robot Base Pedestal & Articulated Links**:
   - Create the cell document (`doc_create`), build the robot pedestal at `[0, 0, 0]` (`feature_add`), then insert each robot link (`assembly_insert_instance`) and constrain every joint via `assembly_add_mate` (`concentric` + `coincident` for revolute joints).
2. **Stage 2 — Grounded Floor-Mounted Cell Equipment**:
   - Insert `conveyor`, `work_table`, `safety_fence` (plus `turntable` / `linear_rail` as required) via `assembly_insert_instance` with explicit non-origin `position` (`z = 0` for floor-mounted frames) and `grounded: true` (or an explicit `assembly_add_mate`).
   - Never leave unmated cell components floating (`grounded: false` without mates) or abandoned at `[0, 0, 0]`; audit placement via `assembly_list_mates` and `auditRobotCellPlacement`.
3. **Stage 3 — Kinematic Reach & Pose Verification**:
   - Inspect the assembled robot joint tree with `robot_list_joints` (`get_joints`) and evaluate pick and place poses with `forward_kinematics` (and `set_pose` when limits are configured) to confirm the robot arm reaches both the conveyor `pick` point and the work table `mount` point without limit violations.
4. **Stage 4 — Full-Cell Interference, Design Rules & BOM Gate**:
   - Run `check` (`ok === true`, zero solid interferences across robot + conveyor + table + fence), `check_design_rules` (`defaultToleranceStackMm`) when checking assembly constraints/tolerances, and `export_snapshot` to confirm every cell component participates in the assembly snapshot and BOM.
5. **Stage 5 — Export & Persist**:
   - Export multi-body cell geometry via `export_step` and save the verified `.bcad` source via `doc_save`.

## Sample Cell Reference
The built-in reference cell (`buildSampleRobotCellAssembly` / `verifyRobotCellEndToEnd`) places:
- 2-DOF SCARA robot pedestal (`220 x 220 x 580 mm`) at `[0, 0, 0]` with `240 mm` upper arm + `200 mm` forearm (`TCP` at `R = 440 mm`, `Z = 610 mm`)
- `InfeedConveyor` (`700 x 250 x 550 mm`, `beltDirection: "+y"`) grounded at `[440, 0, 0]` (`pick` frame at `[440, 0, 550]`, `60 mm` hover clearance)
- `AssemblyWorkTable` (`500 x 360 x 550 mm`) grounded at `[0, 440, 0]` (`mount` frame at `[0, 440, 550]`, reached at `90°`)
- `FrontSafetyFence` (`3 x 800 mm` bays, `height: 1800 mm`, `doorWidth: 700 mm`) grounded at `[0, -680, 0]`

## Completion Gate & Deliverables
- Placement audit: zero `UNGROUNDED_FLOATING`, zero `ORIGIN_ABANDONED`, and zero `FLOOR_GAP`/`FLOOR_PENETRATION` findings
- `check`: `ok === true` and zero solid interferences across the full cell (`robot + conveyor + work_table + safety_fence`)
- `robot_list_joints` & `forward_kinematics`: articulated joint chain resolved and robot reaches the conveyor pick point and work table place point
- `export_snapshot`: all cell components present in assembly instance list and BOM rollup with positive mass
- Deliverables on disk: `.bcad` source + multi-body ISO 10303 `.step`

## Failure Recovery Paths
- **Floating or origin-abandoned cell component (`UNGROUNDED_FLOATING` / `ORIGIN_ABANDONED`)**: Re-place the component with explicit floor coordinates (`z = 0`), set `grounded: true` or add explicit mates via `assembly_add_mate`, and re-run `assembly_list_mates` and `check`.
- **Solid interference between conveyor, work table, pedestal, or fence**: Adjust component `length`/`width` or offset `position` to restore `>= 50 mm` horizontal clearance and `>= 20 mm` vertical TCP hover clearance, then re-run `check` and `forward_kinematics`.
- **Target pick point unreachable or joint limit exceeded**: Shorten station radial distance within `L1 + L2`, add a `linear_rail` 7th axis, or adjust conveyor `height` so the pick frame falls inside the robot's reachable workspace, then re-verify with `forward_kinematics` and `check`.
