# Modify, offsets, planes & DXF

BaroCSS CAD includes full 2D contour editing tools—**Trim**, **Extend**, **Split**, associative multi-instance **Offset**, outline transforms, **Object snaps**, face-linked inset sketches, and DXF / image tracing—so you can clean up intersecting profiles and link sketches directly to 3D solid faces.

## Live walkthrough

<ModelingVideo
  src="/videos/studio/sketches/sketch-modify-offset-planes.mp4"
  poster="/shots/studio/sketches/stage-11-associative-offset.jpg"
  caption="Generate a multi-instance Round associative offset around a rectangle, then start a face-attached sketch on a 3D solid and create a live Link face outline + inset profile."
/>

## 1. Associative multi-instance Offset

Select or draw any closed shape (or open chain) and configure **OFFSET** in the sketch panel:

- **Distance** (`mm`): spacing between adjacent offset contours (accepts numbers or parameter expressions).
- **Out** / **In**: offsets outward or inward from the source contour.
- **Count** (`x`): generate `1` or multiple stepped contours (`2x`, `3x`, ...) in a single associative offset recipe.
- **Corner style**: choose `Miter` (sharp intersections), `Round` (constant-radius rolling arcs), or `Bevel` (clipped corners).
- **Symmetric**: when checked, emits offset contours on both sides (`+k·d` and `-k·d`) simultaneously.

Every created offset stays listed under **OFFSET** (`#1`, `#2`, ...) with live inline editing for distance, count, side, corner style, **Symmetric**, **Detach** (bake to independent editable geometry), or **Remove**.

![Rectangle with associative 2x 4 mm Outward Round offset showing Closed profile ready (3) and live offset controls](/shots/studio/sketches/stage-11-associative-offset.jpg)

## 2. Trim (`T`), Extend (`E`), Split (`K`), Centre arc (`Q`) & gap cuts

| Key | Tool | Behavior |
|---|---|---|
| <kbd>T</kbd> | **Trim** | Click any segment to clip it back to the nearest crossing geometry, or drag across up to three straight segments in one stroke. On a single settled circle, line, arc, or polyline, **Trim** also unlocks `Cut circle gap` / `Cut line gap` / `Cut arc gap` / `Cut polyline gap` to punch an exact **Gap length** (`mm`) opening at your click point |
| <kbd>E</kbd> | **Extend** | Click near the open end of a line or arc to extend it smoothly until it meets the next sketch entity |
| <kbd>K</kbd> | **Split** | Click anywhere along a line, arc, or circle to insert a split vertex for selective trimming, constraining, or anchoring an arc |
| <kbd>Q</kbd> | **Centre arc** | Click the arc centre, the start point (setting radius), then sweep to the end point; joins neatly with lines meeting its ends |

![Open horizontal line extended to a vertical boundary with Extend, split at midpoint with Split, and anchored to a 90-degree Centre arc](/shots/studio/sketches/stage-22-centre-arc-extend-split.jpg)

![Trim tool clipping intersecting rectangle and circle segments, displaying 1 closed and 2 open ends alongside expanded 6/6 Object snaps](/shots/studio/sketches/stage-19-trim-and-osnaps.jpg)

### Fixing open contours & duplicate lines
When a complex drawn outline refuses to close or extrude, use the two built-in diagnostics in the sketch panel:

- **Find open ends**: highlights every unconnected endpoint (`Open A`, `Open B`, ...) with dashed orange callouts and coordinates so you can seal microscopic breaks immediately—or click **Finish open path (Thin extrude)** if the open chain is intentional.
- **Find overlaid lines** (available in **Select** <kbd>S</kbd>): scans all straight segments for exact collinear overlaps, groups every duplicate set (`Group 1 · 2 segments`), highlights each occurrence on canvas, and provides **Select highlighted edge** and **Trim highlighted edge** so hidden double lines never corrupt downstream Booleans or extrusions.

![Two adjacent rectangles sharing an exact vertical edge diagnosed by Find overlaid lines, highlighting Group 1 with Select highlighted edge and Trim highlighted edge actions](/shots/studio/sketches/stage-25-overlaid-lines.jpg)

## 3. In-place outline transforms (Move, Rotate, Mirror)

When a single closed straight polygon (3–16 points) is active in **Select** (<kbd>S</kbd>) or **Dimension** (<kbd>D</kbd>), three coordinate-level transform editors appear below **Constraints**:

- **Move outline…** (`ΔX`, `ΔY` mm → **Apply move**): shifts the active outline in sketch X/Y while preserving horizontal/vertical and edge-length constraints (replaces in place, no copy).
- **Rotate outline…** (**Angle** in degrees + **Pivot** → **Apply rotation**): rotates the outline about its first point or a custom pivot. Outlines with horizontal/vertical constraints accept exact `90°` multiples (`90°`, `180°`, `270°`) and automatically swap `H` ↔ `V` constraints rather than silently dropping them; unconstrained outlines rotate to any finite angle.
- **Mirror outline in place…** (**Mirror line** `X = coordinate` or `Y = coordinate` → **Apply mirror**): reflects the active outline across a sketch axis line while preserving side IDs and orthogonal constraints.

![Asymmetric L-profile translated by 15 mm X and 10 mm Y, rotated 90 degrees with H/V constraints preserved, and open Mirror outline in place controls](/shots/studio/sketches/stage-23-outline-transforms.jpg)

## 4. Object snaps, Alignment guides & precision helpers

Expand **Object snaps** (`6/6`) in the sketch panel to toggle all 6 geometric snap modes independently:

- **Endpoint**, **Midpoint**, **Centre**, **Quadrant**, **Origin**, and **Edge crossing**.
- **Alignment guides**: projects live horizontal and vertical dashed inference lines from existing endpoints, midpoints, arc centres, and the sketch origin so points align cleanly as you draw or drag.
- **Circle from two points** (available when **Circle** <kbd>C</kbd> is active before placing a centre): pick two chord points on canvas, type **Radius (mm)**, and click `Use circle 1` or `Use circle 2` to place the exact circle passing through both points.
- **Two-point snap** (available whenever two or more reference points exist in the sketch): pick two endpoints, choose **Ratio** (e.g. `0.5` for exact midpoint) or **Distance (mm)**, inspect the cyan `Calculated` marker on canvas, and press **Use point**.
- **Arc extension snap** (available while drawing lines next to an existing arc): toggles tangent/circular continuation snapping from an arc endpoint (`Pick the arc end.`).
- Construction visibility & clearing: click **Hide construction** / **Show construction** in the modify toolbar to temporarily hide construction lines (excluded from snapping and **Trim** while kept in the sketch), or click **Clear profile** to wipe all drawn shapes and start fresh on the same plane.

![Slot outline alongside an open Centre arc and Line tool showing Hide construction toggle and precision snap controls](/shots/studio/sketches/stage-32-slot-construction-arc-ext.jpg)

![Circle from two points placed through construction chord endpoints alongside active Two-point snap displaying the cyan Calculated midpoint at Ratio 0.5](/shots/studio/sketches/stage-24-precision-helpers.jpg)

## 5. Sketching anywhere in 3D space: faces, tilted & construction planes

You are never restricted to the ground `XY (top)` plane. Studio supports placing a 2D sketch on any plane in 3D space:

1. Coordinate planes: switch **Plane** between `XY (top)`, `XZ (front)`, and `YZ (right)`.
2. Offset and tilted planes: set **Offset** (`±10,000 mm` along plane normal) and **Angle** (`±89°` about the local X axis) directly in the sketch panel (blur or press <kbd>Tab</kbd> to apply without finishing).
3. Any planar 3D face (`Selected face`): select a planar face on a solid before pressing <kbd>S</kbd> (**Sketch**). The header reads `SKETCH · ... · on face` and exposes **Use its outline** (copies outer loop and holes as editable profile shapes), **As references** (projects edges and holes as dashed construction guides), and **Link face outline + inset** (for hole-free straight faces—associatively updates whenever the upstream solid changes).
4. Construction planes (**Construct** menu): create an **Offset Plane**, **Angle Plane**, **Tangent Plane** (tangent to cylindrical or curved surfaces), **3-Point Plane**, or **Midplane**, then pick that plane in the sketch **Plane** selector.
5. 3-vertex or midpoint planes: launch from the command palette (<kbd>Space</kbd>) with vertex selections.
6. True 3D wireframe sketches: when a curve or frame must move freely across X, Y, and Z rather than lying on one plane, use [3D Sketch (wireframes & frames)](/studio/sketches/3d-sketch).

### Direct 3D Create bar & instant Edit Sketch jump-back
- While sketching, the `CREATE` group on the right side of the sketch ribbon lets you launch **Extrude**, **Revolve**, **Sweep**, **Loft**, and related 3D tools in one click—Studio automatically finishes the sketch, starts the 3D operation, and shows a non-blocking **Edit Sketch** banner so you can jump straight back into the sketch anytime.

![Auto-finished Sketch 1 extruded directly from the Sketch Create bar into a 50 x 36 x 8 mm solid with center bore and Edit Sketch jump-back toast](/shots/studio/sketches/stage-33-sketch-direct-create.jpg)

![NEMA-17 motor bracket top face with Selected face sketch active and all outer edges plus five holes projected as dashed construction references via As references](/shots/studio/sketches/stage-26-face-projection.jpg)

![Face-attached sketch on top of an extruded solid using Link face outline + inset, showing Closed profile ready (2) and Plane Selected face](/shots/studio/sketches/stage-12-face-link-inset.jpg)

![30 degree tilted sketch plane offset by 15 mm with an open polyline diagnosed by Find open ends (Open A and Open B callouts) and Finish open path (Thin extrude)](/shots/studio/sketches/stage-21-tilted-plane-open-ends.jpg)

## 6. DXF import/export & Reference Canvas auto-trace

<ModelingVideo
  src="/videos/studio/sketches/sketch-transforms-dxf-canvas.mp4"
  poster="/shots/studio/sketches/stage-28-reference-canvas-trace.jpg"
  caption="Advanced sketch utilities walkthrough: Centre arc/Extend/Split, in-place Move/Rotate/Mirror, Circle from two points + Two-point snap, Find overlaid lines, face projection, DXF Draft import, and Reference Canvas auto-trace."
/>

- DXF export: any finished sketch can be exported from its history item to standard `AC1015` DXF (preserving lines, arcs, circles, slots, and hole loops; Bézier curves are omitted from DXF).
- DXF import (**Specs** tab → **Drafts** → **Add drawing** `+`): upload a `.dxf` file to create an editable sketch draft and reference underlay. Studio extracts the outer dimensions and hole diameters into the **Drafts** list so you can inspect, edit, and click **Confirm** per dimension. `.dwg` files are detected with a notice to convert to `.dxf` first.

![DXF flange imported into Specs Drafts showing editable sketch contours on XY and per-dimension Confirm controls with width confirmed at 80 mm](/shots/studio/sketches/stage-27-dxf-import-draft.jpg)

- **Reference Canvas** & **Canvas to Sketch** (**Construct** → **Reference Canvas** or `CANVASES +` in the left **Tree**): attach a PNG, JPEG, or SVG image to `XY Plane`, `XZ Plane`, `YZ Plane`, or a construction plane, tune **Opacity**, position, and **Calibrate 2 points** to real-world millimetres, then either trace manually in Sketch or click **Canvas to Sketch** to auto-extract outer and hole loops (**Channel** `Auto` / `Transparency` / `Brightness`, **Curve mode** `Polylines` / `Splines`, **Threshold**, **Simplify**, **Include holes**) and commit directly via **Create Sketch** or **Create & Edit**.

![Reference Canvas panel running Canvas to Sketch auto-trace on a mounting plate silhouette, previewing 1 outer and 3 hole loops in cyan ready for Create Sketch](/shots/studio/sketches/stage-28-reference-canvas-trace.jpg)
