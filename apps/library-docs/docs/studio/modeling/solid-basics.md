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
