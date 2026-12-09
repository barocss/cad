# Solid basics: Sketch, Extrude, Revolve & Hole

Master the four core operations that build 80% of mechanical parts: **Box** / **Cylinder** primitives, **Sketch** → **Extrude** (including direct face push/pull and **Thin extrude**), **Revolve**, and **Hole**.

<ModelingVideo
  src="/videos/studio/modeling/solid-basics-walkthrough.mp4"
  poster="/shots/studio/modeling/solid-basics.jpg"
  caption="Full workflow walkthrough: base plate → live Extrude 3D handle drag → L-bracket union → through holes → revolved stepped collar."
/>

## When to use these tools

- Use **Box** or **Cylinder** when you want an immediate rectangular or round starting block without drawing a sketch first.
- Use **Sketch** + **Extrude** (<kbd>E</kbd>) for arbitrary 2D outlines, pockets, stepped bosses, or direct push/pull on any existing flat face (including filleted or conic-rounded flat faces).
- Use **Thin extrude** to turn an open polyline/arc/spline chain or closed loop into a uniform-thickness wall without manually offsetting a double profile.
- Use **Revolve** for shafts, pulleys, bushings, flanges, and any axisymmetric solid.
- Use **Hole** (<kbd>H</kbd>) instead of manual boolean cylinders whenever you need through, blind, counterbored, countersunk, or tapped holes (single or patterned).

## Selection preconditions

| Command | Ribbon tab | Select before clicking | Notes |
|---|---|---|---|
| **Box** / **Cylinder** | **Solid** | Nothing required | Starts at origin; drag gizmo or type dimensions |
| **Sketch** | **Solid** | Nothing (XY plane) or 1 flat face | Curved faces cannot host a 2D sketch |
| **Extrude** (<kbd>E</kbd>) | **Solid** | 1 flat face *or* 1 closed sketch | Pick a flat face directly for push/pull without creating a new sketch |
| **Thin extrude** | **Solid** | 1 open sketch chain or closed outer loop | Works on lines, arcs, polylines, splines, and NURBS curves |
| **Revolve** | **Solid** | 1 closed sketch | Profile must lie entirely on one side of the revolution axis |
| **Hole** (<kbd>H</kbd>) | **Solid** | 1 flat face | Click the face where the hole enters |

## Step-by-step in Studio: L-bracket + stepped collar

### 1. Create the base plate and bind shared parameters

1. Open **Parameters** and add `plateW = 76` and `plateD = 48`.
2. In the **Solid** ribbon tab, press <kbd>B</kbd> (**Box**).
3. Bind Width X to `plateW` and Depth Y to `plateD` using the `ƒ` picker, set Height Z to `10` mm, and click **Apply** (or press <kbd>Enter</kbd>).

![Step 1: Parametric 76 × 48 × 10 mm base plate created from Box](/shots/studio/modeling/solid-basics-step1-base.jpg)

### 2. Push/pull a vertical wall directly from a sketch on the top face

1. Click the top face of the plate (`Z = 10`), then click **Sketch**.
2. Draw a `12 × 48` mm rectangle flush against the left edge (`X = 0..12`, `Y = 0..48`), then click **Finish sketch**.
3. With that sketch selected, press <kbd>E</kbd> (**Extrude**):
   - Drag the yellow +Z arrow upward to `32` mm (or single-click the viewport `Distance` pill and type `32`).
   - Confirm **Operation** is **Join to body** and `Result` shows `1 piece`, then press <kbd>Enter</kbd>.

> Tip: You can also click any existing flat face (even one bounded by circular or conic corner fillets) and press <kbd>E</kbd> directly to push/pull its exact boundary with **Join to body**, **New body**, or **Cut from body**.

![Step 2: Direct flat-face Extrude preview showing the yellow +Z drag arrow, viewport Distance pill, and Join to body HUD](/shots/studio/modeling/solid-basics-step2-extrude-drag.jpg)

### 3. Drill mounting holes on the base flange

1. Click the exposed flat top face of the base flange, then press <kbd>H</kbd> (**Hole**).
2. Set **Type** to **Through**, **Diameter** to `8` mm, **Centre X** to `58`, **Centre Y** to `12`, wait for `preview`, and click **Apply**.
3. Repeat for the second bolt hole at `(58, 36)` (or set **Copies** to **In a row** with **Count** = `2` and spacing `24` mm) and a Ø14 center clearance hole at `(34, 24)`.

![Step 3: Completed L-bracket with two Ø8 bolt holes and one Ø14 center clearance hole](/shots/studio/modeling/solid-basics-step3-holes.jpg)

### 4. Revolve a stepped bushing beside the bracket

1. Choose **Sketch** on a vertical XZ plane (or create a construction plane offset to `X = 108`).
2. Draw a closed half-section polygon staying strictly on the `+X` side of the axis (`X = 6..18`, `Y = 0..34`) so the inner bore (`R = 6`) stays clear of the revolution axis.
3. Click **Finish sketch**, then choose **Revolve** with axis `Y` and angle `360°`.
4. Verify the preview shows a closed axisymmetric solid and click **Apply**.

![Step 4: Final two-body assembly showing the L-bracket alongside the 360° revolved stepped collar](/shots/studio/modeling/solid-basics.jpg)

## Individual Solid Primitives (Box through Polygon prism & Text)

Start solid parts directly without sketching using the **Solid** primitives menu (or <kbd>Space</kbd> palette). Every primitive shows live 3D drag handles (a base translation puck plus size arrows) and lets you click the ground or a flat face to place it:

| Primitive | Shortcut / anchor | HUD fields & limits | Behavior & tips |
|---|---|---|---|
| **Box** | <kbd>B</kbd> · corner (`At X`, `At Y`, `At Z`) | **Width X**, **Depth Y**, **Height Z**, **At X**, **At Y**, **At Z** | Selecting a horizontal `+Z` top face before pressing <kbd>B</kbd> auto-seats a `16 × 16 × 16` mm block centered on that face |
| **Cylinder** | <kbd>Y</kbd> · base center (`Centre X`, `Centre Y`, `At Z`) | **Radius**, **Height**, **Centre X**, **Centre Y**, **At Z** | Required native primitive if you plan to run **Cylindrical wrap** on its `+Y` wall |
| **Sphere** | Base standing on **At Z** | **Radius**, **Centre X**, **Centre Y**, **At Z** | Stands on **At Z** (sphere center is at `At Z + Radius`) |
| **Cone** | Base center on **At Z** | **Base radius**, **Top radius** (`≥ 0`), **Height**, **Centre X**, **Centre Y**, **At Z** | Set **Top radius** = `0` for a pointed cone, or `> 0` for a flat-topped frustum |
| **Torus** | Base standing on **At Z** | **Ring radius**, **Tube radius**, **Centre X**, **Centre Y**, **At Z** | **Tube radius** must stay strictly smaller than **Ring radius** |
| **Tube** | Base center on **At Z** | **Outer radius**, **Inner radius**, **Length**, **Centre X**, **Centre Y**, **At Z** | Hollow round sleeve (`Inner radius < Outer radius`) |
| **Wedge** | Corner (`At X`, `At Y`, `At Z`) | **Width X**, **Depth Y**, **Height Z**, **At X**, **At Y**, **At Z** | Right-triangular ramp sloping down along `+X` |
| **Polygon prism** | Base center on **At Z** | **Sides** (`3–12`, default `6`), **Across flats**, **Height**, **Centre X**, **Centre Y**, **At Z** | Regular hex nut / bolt head / polygonal boss sized directly across opposite flats |
| **Text** | `.ttf` outline solid | **Text**, **Font file**, **Em size**, **Height**, **Curve tolerance**, **Tracking** | Creates independent editable B-rep bodies from original static TrueType font outlines |

![All eight Solid primitives side by side: Box, Cylinder, Sphere, Cone frustum, Torus, Tube, Wedge, and live Polygon prism HUD preview](/shots/studio/modeling/primitives-deep/stage-01-solid-primitives-gallery.jpg)

## Feature-by-feature option reference

<ModelingVideo
  src="/videos/studio/modeling/solid-create-deep-dive.mp4"
  poster="/shots/studio/modeling/solid-deep/stage-01-extrude-draft-cut.jpg"
  caption="Solid Create option deep dive: tapered 8° Extrude + Through all Cut, Symmetric Round-cap Two-sided Thin extrude on an open curve, 270° cutaway Revolve with live 3D arc handle, and 4x Counterbored bolt circle + center Countersunk Hole."
/>

### Extrude (`E`) options
- **Distance** & **Draft** (`-60°..+60°`): extrude straight or tapered mold-ready walls in one step.
- **Operation**: **Join to body**, **Cut from body**, **New body**, or **Intersect**.
- **Depth**: **Distance** (exact mm), **Through all** (cuts cleanly through the entire target body regardless of thickness), or **To face** (terminates flush on another body's face).
- **Region**: when a sketch contains multiple enclosed loops, extrude **All regions** or pick an individual `Region 1`, `Region 2`, etc.

![Tapered 22 mm 8 degree Extrude block with live Cut from body Through all rectangular pocket preview](/shots/studio/modeling/solid-deep/stage-01-extrude-draft-cut.jpg)

### Thin extrude options
- Works on both open sketch chains (`Finish open path (Thin extrude)`) and hole-free closed loops.
- **Thickness** (`mm`), **Side** (**One side**, **Other side**, **Symmetric**), and **End cap** (**Miter**, **Round**, **Square** for open curves).
- **Extent**: **Distance**, **Symmetric**, **Two sides** (independent **Distance 1**, **Distance 2**, **Draft**, and **Draft 2**), or **To object**, plus **Start offset** (`mm`).

![Open L-curve extruded with Thin extrude using 3 mm Symmetric wall, Round end caps, Two sides (16 mm and 6 mm), and 4 degree Draft](/shots/studio/modeling/solid-deep/stage-02-thin-extrude-open.jpg)

### Revolve options
- **Axis**: choose **Sketch X**, **Sketch Y**, or click any straight 3D edge lying in the sketch plane (linked associatively to the upstream edge).
- **Angle** (`1°..360°`): enter any partial cutaway angle (for example `270°`) or drag the live 3D circular arc handle in the viewport to inspect internal bores and shoulders.

![Stepped hub revolved 270 degrees about Sketch Y showing cutaway internal bore and interactive 3D angle drag arc](/shots/studio/modeling/solid-deep/stage-03-revolve-cutaway.jpg)

### Hole (`H`) types, bolt patterns & presets
- Six hole types under **Type**:
  - **Through**: straight clearance bore through the entire body.
  - **To a depth**: flat-bottom blind bore to exact **Depth**.
  - **Blind with drill point**: conical twist-drill tip on `+Z` top faces with configurable **Drill point angle** (`60°–170°`, defaulting to `118°` standard HSS or `90°`/`135°`/`140°`), showing live total depth including the cone height.
  - **Counterbored**: socket-head cap screw seat (**Counterbore Ø** + **Counterbore depth**), **Through** or **To a depth**.
  - **Countersunk**: `90°` flat-head seat (**Countersink Ø**), **Through** or **To a depth**.
  - **Tapped**: ISO metric threads (`M3`–`M20`, auto-sizing the tap-drill diameter and carrying cosmetic thread callouts into 2D Drawings—load fastener sizes in **Library** first when starting from a blank part).
- Built-in patterning under **Copies**: **One hole**, **In a row** (**Count** `2..64`, `Step X` / `Step Y`), or **On a circle** (instant bolt circle with **Count** `2..64` and `Circle centre` coordinates), plus **Hole presets** for one-click standard clearances.

![Flange block with 4x Counterbored bolt circle (On a circle) and live center Countersunk Ø16 x 90 degree Hole preview with 3D rim drag handles](/shots/studio/modeling/solid-deep/stage-04-hole-cbore-tapped.jpg)

## Same model via MCP (`feature_add`)

With the ergonomic MCP normalizer, you can create the exact two-body scene above in one `feature_add` call after setting `plateW = 76` and `plateD = 48`:

```json
{
  "features": [
    { "kind": "box", "id": "base", "width": "plateW", "depth": "plateD", "height": 10 },
    { "kind": "box", "id": "rib_wall", "origin": [0, 0, 0], "width": 12, "depth": "plateD", "height": 42 },
    { "kind": "union", "id": "bracket", "left": "base", "right": "rib_wall" },
    { "kind": "hole", "id": "h1", "parent": "bracket", "center": [58, 12], "radius": 4 },
    { "kind": "hole", "id": "h2", "parent": "h1", "center": [58, 36], "radius": 4 },
    { "kind": "hole", "id": "h3", "parent": "h2", "center": [34, 24], "radius": 7 },
    {
      "kind": "sketch",
      "id": "rev_sk",
      "profile": "polygon",
      "points": [[6, 0], [18, 0], [18, 8], [13, 8], [13, 28], [16, 28], [16, 34], [6, 34]],
      "plane": { "origin": [108, 24, 0], "normal": [0, 1, 0], "xAxis": [1, 0, 0] }
    },
    { "kind": "revolve", "id": "collar", "sketch": "rev_sk", "axis": "y", "angle": 360 }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Extrude** button is greyed out | A curved face (cylinder/fillet wall) or nothing is selected | Click a *flat* face or select a closed sketch in the Browser tree |
| `The hole misses the body` | A blind hole started from the top bounding Z of a stepped part where only the thin flange sits below | Omit `depth` (use **Through**) or select the exact lower flange face before pressing <kbd>H</kbd> |
| `Revolve` refuses the profile | The sketch crosses the revolution axis (`X < 0` and `X > 0`) | Move all sketch points to one side of the axis (`X ≥ 0`) |
| `Join to body` refused on touching faces | Two solids meet only along an edge or point with zero volume overlap | Overlap the joined solid into the target body, or switch **Operation** to **New body** |

## Next playbook

Continue to [Edge finishing: Fillet, Chamfer, Shell & Draft](/studio/modeling/fillet-chamfer-shell).
