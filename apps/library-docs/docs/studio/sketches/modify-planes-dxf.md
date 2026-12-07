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

## 2. Trim (`T`), Extend (`E`), Split (`K`) & diagnostics

| Key | Tool | Behavior |
|---|---|---|
| <kbd>T</kbd> | **Trim** | Click any segment to clip it back to the nearest crossing geometry, or drag across up to three straight segments in one stroke |
| <kbd>E</kbd> | **Extend** | Click near the open end of a line or arc to extend it smoothly until it meets the next sketch entity |
| <kbd>K</kbd> | **Split** | Click anywhere along a line, arc, or circle to insert a split vertex for selective trimming or constraining |

### Fixing open contours & duplicate lines
When a complex drawn outline refuses to close or extrude, use the two built-in diagnostics at the top of the sketch panel:

- **Find open ends**: highlights every unconnected endpoint (`Open A`, `Open B`, ...) with dashed orange callouts and coordinates so you can seal microscopic breaks immediately—or click **Finish open path (Thin extrude)** if the open chain is intentional.
- **Find overlaid lines**: detects collinear overlapping or duplicate segments so hidden double lines never corrupt downstream Booleans or extrusions.

![Trim tool clipping intersecting rectangle and circle segments, displaying 1 closed and 2 open ends alongside expanded 6/6 Object snaps](/shots/studio/sketches/stage-19-trim-and-osnaps.jpg)

## 3. Outline transforms (Translate, Rotate, Mirror)

When a closed outline is active in **Select** (<kbd>S</kbd>), you can reposition or duplicate it directly inside the sketch:

- **Translate** (`dx`, `dy` mm): shifts an outline precisely along sketch X/Y without recreating its constraints.
- **Rotate** (pivot X/Y + angle in degrees): rotates the outline cleanly about a chosen pivot point.
- **Mirror**: mirrors an outline across a chosen construction or reference edge.

## 4. Object snaps & Alignment guides

Expand **Object snaps** (`6/6`) in the sketch panel to toggle all 6 geometric snap modes independently:

- **Endpoint**, **Midpoint**, **Centre**, **Quadrant**, **Origin**, and **Edge crossing**.
- **Alignment guides**: projects live horizontal and vertical dashed inference lines from existing endpoints, midpoints, arc centres, and the sketch origin so points align cleanly as you draw or drag.
- Additional precision helpers activate automatically when relevant: **Two-point snap**, circle-from-chord placement, and **Arc extension snap**.

## 5. Face sketches, Link face outline + inset & tilted planes

When you select a planar face of a 3D solid before pressing <kbd>S</kbd> (**Sketch**), the panel header reads `SKETCH · ... · on face` (`Plane: Selected face`) and exposes three face-reuse actions:

- **Use its outline**: copies the face's outer boundary and inner holes into the sketch as editable profile shapes.
- **As references**: copies the face's edges as dashed construction geometry for snapping and dimensioning.
- **Link face outline + inset**: creates a live associative link to a single planar face with a straight outer loop and no holes, generating an automatic inward wall inset at your chosen **Offset** distance. Whenever the upstream solid changes size, the linked face outline and inset pocket regenerate automatically.

![Face-attached sketch on top of an extruded solid using Link face outline + inset, showing Closed profile ready (2) and Plane Selected face](/shots/studio/sketches/stage-12-face-link-inset.jpg)

### Offset, tilted & construction planes
- **Offset** (`mm`) and **Angle** (`°`) in the sketch panel lift or tilt any coordinate or face sketch plane (for example `Offset = 15 mm`, `Angle = 30°`, shown in the top pill as `Sketch · 30° tilted plane`) while keeping sketch-local coordinates intact.
- From the command palette (<kbd>Space</kbd>), you can also start sketches on **Midpoint**, **3-Vertex**, or named **Construction plane** references.

![30 degree tilted sketch plane offset by 15 mm with an open polyline diagnosed by Find open ends (Open A and Open B callouts) and Finish open path (Thin extrude)](/shots/studio/sketches/stage-21-tilted-plane-open-ends.jpg)

## 6. DXF import/export & Trace image

- DXF export: any finished sketch can be exported to standard `AC1015` DXF (preserving lines, arcs, circles, slots, and hole loops; Bézier curves are omitted from DXF).
- DXF import and underlay: import existing 2D `.dxf` drawings as editable sketch loops or reference underlays; `.dwg` files are detected with a clear conversion notice to save/convert to `.dxf` first.
- Reference image canvas: attach a calibrated image canvas to a plane (`CANVASES` in the left tree) to trace real-world profiles, brackets, or gaskets directly with **Line**, **Arc**, and **Spline**.
