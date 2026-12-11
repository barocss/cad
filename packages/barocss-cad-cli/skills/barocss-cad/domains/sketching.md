# BaroCSS CAD — 2D Sketching & Constraints Skill

Use this skill when authoring 2D sketch profiles on datum planes (`XY`, `XZ`, `YZ`), offset planes, or planar solid faces prior to `extrude`, `thin-extrude`, `revolve`, `sweep`, `loft`, or `sheet-base`.

## Rules for Strict Manifold Profiles
1. **Closed loops for solids**: every solid `extrude` / `revolve` / `sheet-base` outer loop must close cleanly with zero self-intersections and zero duplicate zero-length segments.
2. **Interior holes**: nested inner loops must lie strictly inside the outer boundary with positive clearance (`> 1e-3 mm`).
3. **Open profiles**: use `thin-extrude` (with explicit wall `thickness`) or `sweep` guide paths — never pass an open loop to solid `extrude`.
4. **Revolve axis clearance**: keep revolve profile vertices strictly on one side of the axis (`r >= 0`); never cross the revolve axis.
5. **Parametric bindings**: bind sketch dimensions (`width`, `height`, `radius`, `pitch`) to document parameters via `parameter_set` so regenerating the part scales profiles proportionally.

## Debugging Sketch Refusals
- `OPEN_PROFILE` / `SELF_INTERSECTING_SKETCH`: inspect loop endpoints and arc tangent continuity (`G1`) before extruding.
- `DEGENERATE_SKETCH`: ensure all segments have length `> 1e-4 mm` and circles/arcs have positive radius.
