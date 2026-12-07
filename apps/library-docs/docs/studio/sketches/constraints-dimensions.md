# Constraints, dimensions & parametric solver

BaroCSS CAD includes a live numerical 2D constraint solver that runs after every sketch edit, counts remaining degrees of freedom (`DOF`), highlights exact local mobility directions, supports formula-driven dimensions, and prevents silent geometry drift by rejecting redundant or conflicting rules with plain-language diagnostics.

## Live walkthrough

<ModelingVideo
  src="/videos/studio/sketches/sketch-constraints-solver.mp4"
  poster="/shots/studio/sketches/stage-03-constraints-mobility.jpg"
  caption="Draw an L-bracket with Line (L), inspect Active outline mobility and 4 DOF in Select (S), batch-fillet convex and reflex corners together, and add a corner chamfer."
/>

## 1. Geometric constraints

Switch to **Select** (<kbd>S</kbd>), click one or more entities (<kbd>Shift</kbd> adds to the selection), and apply rules from **ADD CONSTRAINT**:

| Symbol | Constraint | Valid selections | Effect |
|---|---|---|---|
| `H` | **Horizontal** | 1+ straight edges | Locks edge parallel to sketch X axis |
| `V` | **Vertical** | 1+ straight edges | Locks edge parallel to sketch Y axis |
| `∥` | **Parallel** | 2 straight edges | Keeps edges at the same heading (`0°` or `180°`) |
| `⊥` | **Perpendicular** | 2 straight edges, or line + arc sharing an endpoint | Enforces `90°` between edges (or perpendicular tangent at a shared line-arc endpoint) |
| `=` | **Equal** | 2+ straight edges, or 2 arcs | Locks equal lengths or equal arc radii |
| `◎` | **Coincident** / concentric | Point + arc, 2 circles, or arc + circle | Snaps a point onto an arc centre, or makes circles/arcs concentric |
| `⌒` | **Tangent** | Line + arc joint, edge + circle, arc + circle, or 2 circles | Enforces smooth tangent contact |
| `⟷` | **Symmetric** | 2 points + mirror edge, or 2 circles + mirror edge | Keeps both entities mirrored symmetrically across the chosen line |
| `⚓` | **Fix** | 1+ outline vertices | Pins the vertex at its current `(X, Y)` coordinate |

Hovering **Parallel**, **Perpendicular**, or **Equal** on two straight edges previews the solved outline before you commit, so you can see immediately how the solver will adjust neighboring segments.

## 2. Live DOF & Active outline mobility

Whenever a closed outline still has free degrees of freedom (`Under-constrained (N DOF)`), expand **Active outline mobility** in the right-hand sketch panel:

- Lists every point and edge that can still move along with its exact first-order freedom direction (`Along ±(1, 0)`, `Along ±(0, 1)`, or `Two independent directions`).
- Clicking a free point or edge highlights it on canvas so you know which length, distance, or constraint to add next to reach `Fully constrained` (`0 DOF`).

![L-bracket in Select mode showing Under-constrained 4 DOF badge, Active outline mobility breakdown, and inferred H/V glyphs](/shots/studio/sketches/stage-03-constraints-mobility.jpg)

## 3. Driving dimensions, formulas & auto-scale

Press <kbd>D</kbd> (**Dimension**) or double-click an existing dimension pill on canvas:

- Supported dimension types: edge length (`len`), arc radius or diameter (`rad`), point-to-point Euclidean / `dx` / `dy` distances, edge-to-edge angles, circle diameter (`Ø`), circle-to-point / circle-to-circle distances, and edge-to-circle wall gap.
- Tab cycling: while editing an inline dimension, press <kbd>Tab</kbd> or <kbd>Shift+Tab</kbd> to commit the current value and jump straight to the next editable dimension.
- Formulas and parameter creation: press <kbd>=</kbd> inside any sketch dimension or panel input (**Width**, **Height**, radius, edge length, distance, or angle) to open the live expression editor. Declare a brand-new parameter inline (for example `w = 80`) or bind an expression (`w / 2`, `width * 0.5 + 4`)—bound fields display live `= w` / `= w / 2` formula pills and stage new parameters cleanly until **Finish**. Clicking another dimension pill while an expression editor is open inserts a live reference to it.
- Auto-scale on first dimension: when you enter the very first driving dimension on a freshly drawn unconstrained outline, the entire outline scales proportionally to match that dimension so your drawn proportions never invert or tangle.
- In-sketch undo and redo: press <kbd>⌘Z</kbd> / <kbd>Ctrl+Z</kbd> and <kbd>⌘⇧Z</kbd> / <kbd>Ctrl+Y</kbd> inside Sketch mode to step back and forth through individual strokes, constraints, trims, and offsets without leaving the sketch.
- Draggable dimension labels: in **Select** or **Dimension** mode, drag any straight driving length chip outward or inward to organize crowded drawings; press <kbd>Escape</kbd> mid-drag to cancel, or click the reset icon beside a moved label to restore automatic placement.

![Rectangle with inline formula expressions w = 80 on Width and w / 2 = 40 on Height showing live = w and = w / 2 expression pills in the Sketch panel](/shots/studio/sketches/stage-29-inline-formulas.jpg)

## 4. Driven reference dimensions

When two outline points are selected in **Select** (<kbd>S</kbd>), you can place a read-only **Reference** dimension (`Distance`, `Horizontal`, or `Vertical`):

- Displayed in parentheses such as `(58.4)` on the canvas—it never adds a solver equation and cannot over-constrain the sketch.
- Give a reference dimension a name in the panel to expose its live solved value as a driven parameter to downstream 3D feature expressions (for example, sizing a rib or boss depth from a sketch span).
- Convert a reference dimension into a driving constraint at any time with one click (or revert a driving length to `REF` in the **CONSTRAINTS** list).

## 5. Axis diameter dimensions (`Ø`) for Revolve {#revolve-axis-diameter}

When sketching a half-profile for a turned shaft, hub, or flange that will be revolved about sketch `Y` or `X`:

1. Draw the half-section cleanly on one side of the revolution axis.
2. Switch to **Select** (<kbd>S</kbd>) and pick an outer corner vertex.
3. Click **About Y** or **About X** under **ADD CONSTRAINT** and enter the full finished diameter (for example `96` for `Ø96 mm`).
4. The solver places the vertex at exact radius `D / 2` (`48 mm`) and draws a mirrored dashed diameter callout (`Ø96`) across the revolution axis.

![Stepped shaft half-profile with mirrored Ø96 Axis Diameter constraint about the Y axis](/shots/studio/sketches/stage-05-revolve-axis-dia.jpg)

![Stepped shaft profile editing an active About Y diameter (70 mm) alongside expanded Active outline mobility listing per-point first-order freedom directions](/shots/studio/sketches/stage-31-revolve-dia-and-mobility.jpg)

## 6. Batch corner Fillet & asymmetric Chamfer {#batch-corner-fillet-and-chamfer}

Instead of leaving corner rounding only to 3D features, you can round or bevel 2D sketch corners directly before extrusion:

1. In **Select** (<kbd>S</kbd>), click one corner vertex—or <kbd>Shift</kbd>-click multiple corners (convex and reflex corners work together in the same batch).
2. Click **Fillet** (tangent arc) or **Chamfer** (straight bevel). For **Chamfer**, switch **Distance mode** between **Equal** (symmetric `45°` bevel) and **Two distances** to enter independent **Incoming distance** and **Outgoing distance** values (for example `12 mm` × `5 mm`).
3. Verify the live yellow preview on canvas and click **Apply**. The solver automatically adds tangent (`T`) markers, `TANGENCY` toggles, `ARC PAIRS` (`= R` / concentric chips), and editable radius/bevel rows in **CONSTRAINTS** (click **Edit** on any fillet or chamfer row later to resize it cleanly).

![Batch R8 Fillet on both top corners with ARC PAIRS controls plus live Two distances Chamfer preview (12 mm incoming, 5 mm outgoing) on the bottom-right corner](/shots/studio/sketches/stage-30-batch-fillet-two-dist-chamfer.jpg)

![L-bracket after batch R2 Fillet on both convex and reflex corners plus 2 mm Chamfer on the top-left corner, showing 17/17 solver constraints](/shots/studio/sketches/stage-04-corner-fillet-chamfer.jpg)

## 7. Attached holes & Linear Circle Patterns

Circles drawn inside a closed polygon outline attach to that outline so you can constrain them directly against outline edges and vertices:

- Constrain a hole's centre distance (`dx` / `dy` / Euclidean), wall clearance gap to an edge, or tangency / concentricity with other circles or arcs.
- Select a single attached circle in **Select** (<kbd>S</kbd>) to create a 1D linear pattern (`LINEAR PATTERNS`) along `X` or `Y` with parametric spacing (`20 mm`) and count (`× 3`). Derived copies stay linked to the seed circle and can themselves be referenced by pattern-copy dimensions.

![Closed outline with a 3x Linear Circle Pattern (sp1, 20 mm spacing along +X) and a diagonal read-only Reference Dimension (73.79)](/shots/studio/sketches/stage-20-pattern-and-refdim.jpg)

## 8. Constraint filtering, redundancy & conflict diagnostics

- Constraint list filtering: use the **Kind** dropdown (`All kinds`, `Horizontal`, `Vertical`, `Length`, `Radius`, `Tangent`, etc.) and **Picked only** checkbox under **CONSTRAINTS** to isolate the rules attached to the currently selected vertex, edge, or circle.
- Over-constrained / redundant: if a new constraint is already implied by existing rules, Studio refuses it and names the implied relation instead of silently adding redundant equations.
- Proven conflict: on orthogonal (`H`/`V`/length/`dx`/`dy`/fix) outlines with inconsistent values, the solver identifies the exact conflicting constraint set and highlights the conflicting rows in the **CONSTRAINTS** list.
- Non-convergence: if a complex curved edit cannot converge numerically, the sketch stays cleanly at its last valid solved outline with the refusal reason displayed.
