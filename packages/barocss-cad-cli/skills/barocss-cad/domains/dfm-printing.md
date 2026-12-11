# BaroCSS CAD — DFM, 3D Printing & Machining Skill

Use this skill when auditing manufacturability via `analyze_dfm` before exporting STL/STEP for 3D printing (FDM/SLA/SLS), CNC machining, or injection molding.

## Process Guidelines
1. **3D Printing (FDM / SLA / SLS)**:
   - Run `analyze_dfm` with `process: '3d-print'` (or `'fdm'`/`'sla'`).
   - Minimum wall thickness: `>= 1.2 mm` (FDM with 0.4 mm nozzle, 3 perimeters), `>= 0.8 mm` (SLA/SLS).
   - Overhangs: keep unsupported overhangs `<= 45°` from vertical, add chamfers instead of bottom fillets on build-plate edges, and use teardrop top profiles for horizontal holes.
   - Mating clearance: `0.20`–`0.30 mm` radial gap for press/slip fits on desktop FDM.
2. **3-Axis / 5-Axis CNC Machining**:
   - Run `analyze_dfm` with `process: 'cnc'`.
   - Avoid sharp internal pocket corners — apply internal vertical fillets `>= toolRadius + 0.5 mm` and keep pocket depth `<= 4 * toolDiameter`.
   - Eliminate hidden undercuts or specify explicit multi-setup / 5-axis access.
3. **Injection Molding**:
   - Run `analyze_dfm` with `process: 'injection-mold'` and explicit `pullDirection`.
   - Maintain uniform nominal wall thickness (`1.5`–`3.5 mm`), apply `>= 1°`–`2°` draft on vertical walls, and keep rib thickness `<= 0.6 * nominalWall` to prevent sink marks.
