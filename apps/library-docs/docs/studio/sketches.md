# Sketches

A sketch is a parametric 2D profile drawn on a coordinate plane, an offset or tilted plane, or an existing planar solid face. Closed profiles drive 3D features such as **Extrude**, **Revolve**, **Sweep**, and **Loft**; open or exact curve sketches can also be promoted into 3D guide and path curves with **Make curves of the sketch**.

## Deep-dive sketch playbooks

Each major sketch capability has its own step-by-step visual guide with live stage screenshots and walkthrough videos:

| Playbook | What you build & master |
|---|---|
| [Constraints, dimensions & solver](/studio/sketches/constraints-dimensions) | All geometric constraints, inline `=` formulas (`w = 80`, `w / 2`), live **Active outline mobility** (DOF), **Reference** dimensions, **About Y** / **About X** Revolve diameters (`Ø`), batch **Fillet** & **Two distances** **Chamfer**, constraint filtering, and linear circle patterns |
| [Curves, equations, bands & text](/studio/sketches/curves-bands-text) | Parametric & explicit **Equation curve** presets (Harmonic cam, Sine plate, Teardrop foil, Hyperbolic arch), **Spline** tangent handles, exact **Ellipse** & **Bézier** curves, **Band** pulley belts, and **Text** + **Explode text** |
| [Modify, offsets, planes & DXF](/studio/sketches/modify-planes-dxf) | **Trim**, **Extend**, **Split**, **Centre arc**, gap cuts, **Find open ends**, **Find overlaid lines**, in-place **Move** / **Rotate** / **Mirror** transforms, **Circle from two points**, **Two-point snap**, **Arc extension snap**, **Hide construction**, associative **Offset**, 3D-space planes & face projection, direct 3D **Create** bar, **DXF** Drafts, and **Reference Canvas** auto-trace (**Canvas to Sketch**) |
| [3D sketch (wireframes & frames)](/studio/sketches/3d-sketch) | Full 3D space wireframe sketching across **XY**, **XZ**, and **YZ** work planes (<kbd>1</kbd>/<kbd>2</kbd>/<kbd>3</kbd>/<kbd>Tab</kbd>), **X**/**Y**/**Z** axis locks, 3D constraints (**Fixed**, **Length**, **Angle**, **Parallel**, **Perpendicular**), and 3D DOF diagnostics |

---

## Live walkthrough: Sketch-to-solid fast loop

<ModelingVideo
  src="/videos/studio/sketches/sketch-fast-loop.mp4"
  poster="/shots/studio/sketches/stage-01-rect-tab-dim.jpg"
  caption="End-to-end sketch loop: draw a rectangle, double-click width → type 80 → Tab → 50 → Enter, add an inner circle bore and slot, then launch Extrude directly from the Sketch bar."
/>

## 1. Start a sketch and choose a plane

Press <kbd>S</kbd> (**Sketch**) from the **Design** workspace:

- With nothing selected, the sketch opens on the `XY (top)` plane.
- With a planar face selected, it opens directly on that face (`SKETCH · ... · on face`) and unlocks face reuse actions (**Use its outline**, **As references**, and **Link face outline + inset**).
- In the right-hand sketch panel, **Plane** switches between `XY (top)`, `XZ (front)`, and `YZ (right)`, **Offset** shifts the sketch plane along its normal, and **Angle** tilts it about its local X axis.

## 2. All 17 sketch tools & shortcuts

Every tool key works even while a numeric field has focus (pressing a tool key exits the input and switches tools cleanly). The Sketch Ribbon displays large labeled tiles grouped into `DRAW`, `CURVES`, `MODIFY`, and `CREATE` (`Extrude`, `Thin`, `Revolve`, `Loft`, `Sweep`). Press <kbd>X</kbd> at any time to toggle construction geometry (dashed guide lines excluded from the profile); once construction lines exist, **Hide construction** appears directly in the ribbon so you can toggle guide visibility without losing references.

### Draw group

| Key | Tool | How to draw |
|---|---|---|
| <kbd>R</kbd> | **Rectangle** | Click two opposite corners; double-click width or height pills on canvas to edit inline |
| <kbd>C</kbd> | **Circle** | Click centre, then radius; a circle inside another closed shape becomes a bore |
| <kbd>L</kbd> | **Line** | Click sequential points; click the start point to close, or press <kbd>A</kbd> mid-chain to transition into a tangent arc |
| <kbd>A</kbd> | **Arc** | Click arc end, move pointer to bend curvature, click to place; press <kbd>L</kbd> to return to lines |
| <kbd>Q</kbd> | **Centre arc** | Click centre, start point (sets radius), then sweep to the end point and click |
| <kbd>O</kbd> | **Slot** | Click both arc centres, then click to set slot width |

### Curves group

| Key | Tool | How to draw |
|---|---|---|
| <kbd>I</kbd> | **Ellipse** | Click centre, end of first semi-axis (`Rx` & angle), then a point setting `Ry`; kept as 192 tangent arcs (or exact rational ellipse via **Make curves of the sketch**) |
| <kbd>P</kbd> | **Spline** | Click fit points the curve interpolates smoothly; click the first point to close, then press <kbd>S</kbd> (**Select**) to edit fit points or drag tangent handles |
| <kbd>B</kbd> | **Bézier** | Click 3 control points for quadratic or 4 for cubic; never part of a closed profile—convert with **Make curves of the sketch** for **Loft** guides or **Sweep** paths |
| <kbd>U</kbd> | **Equation curve** | Author parametric `x(t), y(t)` or explicit `y = f(x)` formulas (or pick built-in presets) in the **EQUATION CURVE** panel section |
| <kbd>G</kbd> | **Text** | Click an anchor point to place text immediately using the built-in default font (`ABeeZee-Regular.ttf`), optionally upload a custom `.ttf` font and tune size/tracking/angle, then run **Explode text** to turn glyphs into extrudable closed curves |
| <kbd>M</kbd> | **Band** | Pick two or more convex construction shapes (circles, rectangles, slots, polygons) and press **Make band** to wrap an exact tangent belt |

### Modify & constrain group

| Key | Tool | How to use |
|---|---|---|
| <kbd>T</kbd> | **Trim** | Click a segment to trim back to its nearest intersection, or drag across up to three straight lines |
| <kbd>E</kbd> | **Extend** | Click near an open line or arc endpoint to extend it to the next intersecting boundary |
| <kbd>K</kbd> | **Split** | Click any line, arc, or circle to split it into two independent segments at that point |
| <kbd>S</kbd> | **Select** | Click points, edges, circles, or pattern copies (<kbd>Shift</kbd> multi-selects) to apply constraints, corner fillets/chamfers, reference dimensions, or patterns |
| <kbd>D</kbd> | **Dimension** | Click an edge, arc, circle, or pair of points to place or edit a driving dimension |

## 3. Inline Tab dimensioning & live status badges

While drawing or editing a profile, the right-hand sketch inspector shows live readiness badges right under the `SKETCH` title:

- Profile readiness badge: shows `Draw a profile` when empty, `Open contour (N open ends)` when segments are not yet closed, or `Closed profile ready (N)` once one or more valid closed loops (including **Equation curve** loops and **Band** belts) are ready for 3D modeling.
- Constraint status badge: shows `Fully constrained`, `Under-constrained (N DOF)`, `Over-constrained (N redundant)`, `Constraint conflict`, `Ellipse`, `Band profile`, or `Complex outline (64+ seg)` (for dense exploded text or imported contours beyond the 64-segment solver cap; Studio automatically suppresses stacked per-segment length chips and collapses the point table on dense outlines to keep the canvas readable).

Double-click any inline dimension pill on the canvas (`width` / `height` on a rectangle, or `len` / `rad` on a closed polygon) to edit it directly on screen:

- Type a number or arithmetic parameter expression (such as `width * 0.5` or `W = 80`) and press <kbd>Tab</kbd> (or <kbd>Shift+Tab</kbd>) to commit and jump immediately to the next dimension without touching the mouse.
- Press <kbd>Enter</kbd> to confirm and close the inline editor.

![Rectangle with inline Tab dimension editor, Closed profile ready badge, Fully constrained badge, and quick Extrude button](/shots/studio/sketches/stage-01-rect-tab-dim.jpg)

## 4. Nested holes & one-click Extrude from Sketch

Any closed shape drawn completely inside another closed shape automatically forms a hole in the outer profile (for example, a circular bore and a through-slot inside an `80 × 50 mm` plate). Overlapping loops and islands inside a hole in the same sketch are refused—place an island in a second sketch on the same plane or face.

As soon as the sketch reaches `Closed profile ready`, a quick **Extrude** button appears right next to **Finish** in the top bar:

1. Click **Extrude** (or finish with <kbd>Enter</kbd> and press <kbd>E</kbd>).
2. The sketch finishes automatically, selects the closed profile, and opens the **Extrude** HUD immediately.
3. Set the depth and click **Apply** to produce the exact 3D B-rep solid.

![Extruded 80 x 50 x 8 mm plate with circular bore and slot created directly from one multi-loop sketch](/shots/studio/sketches/stage-02-multi-loop-plate-3d.jpg)

## 5. Mixed Line + Arc tangent chains & Thin Extrude open paths

Press <kbd>L</kbd> (**Line**) to start a chain, then press <kbd>A</kbd> (**Arc**) mid-chain to sweep a tangent arc and <kbd>L</kbd> again to continue straight segments back to the start point. Studio automatically infers tangency markers (`T`) at smooth line-arc joints and displays live arc radius pills (`R26`).

![Closed arch profile built with a single Line and Arc chain showing R26 arc, H/V glyphs, tangency markers, and Under-constrained 4 DOF](/shots/studio/sketches/stage-13-line-arc-arch.jpg)

- Open paths: an open polyline or Bézier curve does not need to close if you want a thin-walled rib or stiffener—click **Finish open path (Thin extrude)** in the right-hand panel to finish directly as an open path for Thin Extrude.

## 6. Corner fillet & chamfer quick reference {#chamfer-a-sketch-corner}

With **Select** (<kbd>S</kbd>), pick one or more corners on an independent closed outline (<kbd>Shift</kbd> adds corners or selects a chain of straight edges):

- Choose **Fillet** for a tangent arc or **Chamfer** for a straight bevel, enter the radius or setback distance in mm, inspect the live preview, and click **Apply**.
- Convex and reflex corners can be edited in the same batch; one **Undo** restores the entire pre-batch outline.
- See [Constraints, dimensions & solver](/studio/sketches/constraints-dimensions#batch-corner-fillet-and-chamfer) for full stage screenshots and rules.

## 7. Reopening sketches & parameter bindings

Any finished sketch can be reopened from the feature tree or via the **Edit Sketch** toast action. Reopening preserves geometric constraints, side IDs, and parameter bindings:

- Leaving a bound dimension untouched keeps its parameter binding intact on **Finish**; editing another dimension on a rectangle or circle keeps the untouched binding alive.
- On point-based outlines, modifying only driving dimensions preserves bindings; adding/removing vertices or replacing the main shape converts affected bindings to numeric values and reports which ones changed.
- For full parametric expression rules, see [Parameters and configurations](/studio/parameters) and [Constraints, dimensions & solver](/studio/sketches/constraints-dimensions).
