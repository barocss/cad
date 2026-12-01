# AI Product Benchmark Report (Issue #932)

- **Benchmark Version**: `1.0.0`
- **Tool Contract**: `barocss-cad-tools-v2`
- **Mode**: `replay` (`scripted-replay` / `deterministic-v2-replay`)
- **Node**: `v20.18.0`
- **Timestamp**: `2026-12-01T01:14:29.104Z`

## Aggregate KPIs

| Metric | Value |
| --- | --- |
| Scenarios Evaluated | 20 (10 mechanical, 10 robotics) |
| Overall Pass Rate | 20/20 (100.0%) |
| First-Pass Success Rate | 19/20 (95.0%) |
| Multi-Turn Recovery Rate | 1/1 (100.0%) |
| Avg `describe` Round-Trips | 0.10 |
| Avg Tool Calls / Scenario | 8.25 |
| Median TTFE (ms) | 2.34 ms |
| Median Wall-Clock (ms) | 196.61 ms |
| Export Completion Rate | 7/7 (100.0%) |
| WVDS-Ready Count | 20/20 (100.0%) |
| Total Tokens (in / out / total) | 0 / 0 / 0 |

## Per-Scenario Results

| ID | Category | Title | Pass | 1st-Pass | Recovered | Turns | `describe` | Calls | TTFE (ms) | Total (ms) | Spec | Artifacts | WVDS |
| --- | --- | --- | :---: | :---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: | :---: |
| M01 | mechanical | Mounting bracket with holes, fillet & requirements | PASS | yes | — | 1 | 1 | 8 | 67.8 | 493.1 | pass | — | yes |
| M02 | mechanical | Electronics enclosure (box + shell + wall check) | PASS | yes | — | 1 | 0 | 7 | 12.4 | 122.4 | pass | — | yes |
| M03 | mechanical | Stepped shaft / flange (revolve + chamfer + mass check) | PASS | yes | — | 1 | 0 | 4 | 18.4 | 183.2 | pass | — | yes |
| M04 | mechanical | Swept conduit elbow | PASS | yes | — | 1 | 1 | 3 | 138.8 | 140.5 | pass | — | yes |
| M05 | mechanical | Static 2-part assembly with face mate & clearance check | PASS | yes | — | 1 | 0 | 8 | 4.2 | 118.1 | pass | — | yes |
| M06 | mechanical | 2D drawing generation + auto-dimension + SVG export check | PASS | yes | — | 1 | 0 | 6 | 1.2 | 755.8 | pass | svg:ok | yes |
| M07 | mechanical | Neutral exchange round-trip (STEP + 3MF export validation) | PASS | yes | — | 1 | 0 | 5 | 2.9 | 223.2 | pass | step:ok, 3mf:ok | yes |
| M08 | mechanical | Upstream parameter edit preserving downstream fillet | PASS | yes | — | 2 | 0 | 6 | 1.6 | 191.4 | pass | — | yes |
| M09 | mechanical | Refusal & self-repair (oversized shell triggers kernel refusal) | PASS | no | yes | 2 | 0 | 4 | 2.6 | 16.1 | pass | — | yes |
| M10 | mechanical | Multi-hole patterned mounting plate + BOM check | PASS | yes | — | 1 | 0 | 6 | 1.4 | 176.5 | pass | bom:ok | yes |
| R01 | robotics | NEMA-17 stepper motor L-bracket mount + STEP export | PASS | yes | — | 1 | 0 | 9 | 2.1 | 463.6 | pass | step:ok | yes |
| R02 | robotics | ESP32 enclosure parametric width resize preserving port clearance | PASS | yes | — | 2 | 0 | 8 | 1.9 | 201.8 | pass | — | yes |
| R03 | robotics | 2-link robot arm assembly with revolute joints & FK pose check | PASS | yes | — | 1 | 0 | 17 | 1.4 | 456.5 | pass | — | yes |
| R04 | robotics | Parallel gripper finger pair with clearance check | PASS | yes | — | 1 | 0 | 12 | 1.7 | 23.2 | pass | — | yes |
| R05 | robotics | Actuator housing with counterbored mounting holes & wall check | PASS | yes | — | 1 | 0 | 10 | 1.0 | 613.2 | pass | — | yes |
| R06 | robotics | LiDAR/camera turret mount with URDF export validation | PASS | yes | — | 1 | 0 | 12 | 3.4 | 128.0 | pass | urdf:ok | yes |
| R07 | robotics | 3D-printable servo horn with FDM printability check & orientation | PASS | yes | — | 1 | 0 | 9 | 61.0 | 305.3 | pass | — | yes |
| R08 | robotics | Cable-guide clamp with Hard Spec regression gate (proposal workflow) | PASS | yes | — | 2 | 0 | 8 | 1.6 | 296.4 | pass | — | yes |
| R09 | robotics | Gearbox end-plate with 2D drawing SVG & dimension verification | PASS | yes | — | 1 | 0 | 7 | 20.7 | 1384.3 | pass | svg:ok | yes |
| R10 | robotics | Multi-part rover chassis with mass properties & stability check | PASS | yes | — | 1 | 0 | 16 | 1.7 | 175.6 | pass | stability:ok | yes |
