# NURBS Surfacing & SubD Cage Sculpting

Model double-curved aerodynamic canopies, drafted surface skirts, conformal curved embosses, watertight surface-to-solid transitions, and exact B-spline subdivision forms using the **Surface** ribbon domain, **Direct geometry** tools, and the **SubD** **Cage editor**.

<ModelingVideo
  src="/videos/studio/modeling/surfacing-subd-deep-dive.mp4"
  poster="/shots/studio/modeling/loft-surface-deep/stage-06-nurbs-thicken-both.jpg"
  caption="Surfacing & SubD deep dive: drafted Ruled surface → Natural G2 Extend surface → bicubic NURBS Thicken with live 3D handle → SubD box Cage editor with sharp bottom edge crease."
/>

## Choosing between NURBS Surfacing and SubD

| Approach | Best for | Output representation |
|---|---|---|
| **Surface** ribbon tools | Controlled open sheets, drafted skirts, edge-chain bands, G1/G2 extensions, trimming, conformal curved embosses, and watertight **Boundary fill** / **Sew** / **Thicken** solids | Native analytic & NURBS B-rep sheets and solids |
| **Direct geometry** (`Direct geometry` panel) | Direct NURBS pole & weight editing, 2–4 curve **Loft** / **Fill** (Coons patch), **Intersection curves**, **Trim by the curve**, and one-click **Thicken into a body** / **Sew into a body** | Independent NURBS curves and surfaces stored under `CURVES AND SURFACES` |
| **SubD** (**SubD box**, **SubD torus**, **SubD tube**, **Edit cage**) | Organic enclosures, ergonomic handles, smooth domes with selectively sharp creased edges and mirror symmetry | Exact Catmull-Clark limit surface converted to native B-spline B-rep (full STEP & Boolean compatibility) |

## Complete Surface ribbon command reference

Switch to the **Surface** tab in the Design ribbon to access the parametric surfacing tools (plus **Boundary fill** via the <kbd>Space</kbd> command palette):

| Command | Selection precondition | Key HUD fields & options |
|---|---|---|
| **Surface patch** | Closed 3D loop of 2+ edges (or a face loop) | **Continuity** (`C0 position`, `G1 tangent`), **Bulge** (`-2` to `+2`) |
| **Ruled surface** | 1+ edges (or a face) on one body | **Direction** (`Normal`, `Tangent`), **Length**, **Draft** (`-85°` to `+85°`), **Corners** (`Miter`, `Split`), **Flip direction** (`No`, `Yes`) |
| **Band surface** | First edge chain or face, then click second chain | **Flip** (`No`, `Yes`), **Chain** (`Tangent chain`, `Single edge`), **Re-pick** (when editing) |
| **Trim surface** | Open sheet body (+ optional cutting body) | **Keep side** (`Positive (+normal)`, `Negative (-normal)`, `Outside tool`, `Inside tool`, `Keep both split regions`), **Plane normal (when 1 body)** (`Z plane`, `X plane`, `Y plane`), **Plane offset** |
| **Extend surface** | Open sheet body or boundary edges | **Mode** (`Natural (G2 curved)`, `Linear (G1 tangent)`), **Distance**, **Boundary side (if no edges)** (`U max`, `U min`, `V max`, `V min`) |
| **Boundary fill** | 2+ intersecting sheets, solids, or planes | Materializes enclosed watertight volume cells into a solid |
| **Sew** | 2+ direct or sheet surfaces with matching boundaries | **Tolerance** (`0` = automatic up to `1` mm); copies surfaces into an independent body and hides the direct sources |
| **Thicken** | 1 open NURBS surface | **Thickness**, **Side** (`Normal`, `Reverse`, `Both`), **Geometry** (`Sampled`, `Exact planar`, `Exact cylinder`), live 3D thickness drag handle |
| **Surface emboss** | Closed sketch or outline + curved target face(s) | **Mode** (`Emboss`, `Deboss`, `Split face`), **Depth**, **Projection** (`Along sketch normal / vector`, `Closest surface normal`), **Dir X (0 = auto)** / **Dir Y (0 = auto)** / **Dir Z (0 = auto)** |
| **Project curve** | Sketch or direct curve + target face(s) | **Projection mode** (`Along direction`, `Closest point`), **Direction** (`Sketch normal`, `Custom vector` + X/Y/Z), **Boundary handling** (`Trim at face boundary`, `Require full face`) |

## 1. Drafted Ruled surface & Natural (G2) Extend surface

1. Switch to the **Surface** tab in the Design ribbon.
2. Select the top face (or boundary edges) of a base solid and click **Ruled surface**. Set **Direction** to **Normal**, **Length** to `16` mm, **Draft** to `22°`, and **Corners** to **Miter**, then click **Apply** to build an open drafted skirt sheet (`Ruled surface 16 · 22°`).
3. Select the resulting sheet in the Browser tree and click **Extend surface**.
4. Choose **Mode** = **Natural (G2 curved)** (or **Linear (G1 tangent)**), enter **Distance** = `10` mm, pick **Boundary side (if no edges)** = **U max** (or click specific boundary edges), confirm the live `preview`, and click **Apply**.

![Stage 1: Drafted Ruled surface skirt in the Surface tab extended by 10 mm with Natural (G2 curved) Extend surface](/shots/studio/modeling/loft-surface-deep/stage-05-surface-ruled-extend.jpg)

## 2. Direct NURBS control net & Thicken into a watertight solid

Direct NURBS curves and surfaces appear under `CURVES AND SURFACES` in the Browser tree. Selecting one or more opens the **Direct geometry** inspector on the right:

- One curve: inspect **Degree**, **Domain**, **Length**, and **Chord**, edit individual pole coordinates and NURBS weights (`P0..Pn`), split, refit, or transform (**Rotate**, **Scale**, **Duplicate**, **Shear**).
- One surface: edit `Pi,j` poles and weights, **Extend** by distance, trim by `u from`/`u to`/`v from`/`v to`, or run **Thicken into a body**.
- Two curves: **Join**, **Ruled surface**, **Sweep**, or **Loft**.
- 3–4 curves: **Loft** through curves in pick order, or **Fill** a 4-curve closed loop into a Coons patch.
- Surface + closed curve: **Trim by the curve** (`Outside the loop (a hole)` or `Inside the loop`).
- Two or more surfaces: compute **Intersection curves** or **Sew into a body** with tolerance (`0` = automatic).

To turn a double-curved bicubic NURBS canopy into a solid wall:

1. Select `Aero canopy patch` under `CURVES AND SURFACES` and click **Thicken** in the **Surface** ribbon.
2. Set **Thickness** = `4` mm, **Side** = **Both** (or **Normal** / **Reverse**), and **Geometry** = **Sampled** (use **Exact planar** or **Exact cylinder** for analytic sheets to emit exact 6-face native B-reps).
3. Drag the live 3D thickness arrow in the viewport or type the value, then click **Apply**.

![Stage 2: Double-curved bicubic NURBS canopy with control net and live 3D thickness handle in the Thicken HUD](/shots/studio/modeling/loft-surface-deep/stage-06-nurbs-thicken-both.jpg)

## 3. SubD Primitives & Cage Editor deep dive

Create a subdivision solid via the <kbd>Space</kbd> command palette (which automatically enables the **SubD** domain pack in the Design ribbon):

| SubD primitive | Key HUD parameters | Best for |
|---|---|---|
| **SubD box** | **Width X**, **Depth Y**, **Height Z**, **Quads along a side** | Enclosures, domes, pebbles, ergonomic grips |
| **SubD torus** | **Ring radius**, **Tube radius**, **Quads round**, **Quads across** | Smooth rings, gaskets, sculptural handles |
| **SubD tube** | **Outer radius**, **Inner radius**, **Length**, **Quads round**, **Quads along** | Sleeves, collars, clamps (insert holding loops to tighten rims) |

Select any SubD body and run **Edit cage** to open the **Cage editor** panel:

| Section | Controls & shortcuts | What it does |
|---|---|---|
| Pick mode | **Vertex** (<kbd>1</kbd>), **Edge** (<kbd>2</kbd>), **Face** (<kbd>3</kbd>) | Choose which control-cage elements respond to viewport clicks |
| Overlap depth | **Front candidate** / **Back candidate** | Disambiguate overlapping cage elements without orbiting |
| Display | **Box** / **Smooth** (<kbd>Tab</kbd>) | Switch between raw control cage and exact B-spline limit surface preview |
| Drag controls | **Drag tool**, **Drag frame** (`World axes`, `Edge tangent`, `Face normal`, `Face U`, `Face V`), **Pivot** | Constrain 3D gizmo drags to world or local cage frames |
| Selection helpers | **Loop** (double-click edge), **Ring** (Alt-double-click), **Grow**, **Shrink**, **Linked**, **Linked within creases**, **Shortest path** | Expand or narrow topological selections cleanly |
| Topology ops | **Extrude** (<kbd>E</kbd> or <kbd>Shift</kbd>-drag), **Insert loop** (<kbd>L</kbd> with `Loop ratio` preview), **Slide loop** (`Slide ratio`), **Inset face** / **Inset region**, **Bridge** (<kbd>B</kbd>), **Fill** (<kbd>F</kbd>), **Weld** (<kbd>W</kbd>), **Weld near**, **Delete** (<kbd>⌫</kbd>) | Add detail loops, pull lugs, close holes, or merge vertices within `0.01` mm |
| Creases & precision | **Crease** (<kbd>C</kbd>), **Smooth edges**, **Move selection**, **Rotate selection**, **Scale selection** | Sharpen specific edges (tracked under **Picked edge creases** and dart diagnostics) or enter numeric transforms |
| Symmetry & commit | **Mirror** (`None`, `+X`, `+Y`, `+Z`), **Undo**, **Redo**, **Cancel**, **Done** | Reflects the positive side across the chosen plane; **Done** commits only when **Cage checks** pass |

![Stage 3: SubD box inside Edit cage with bottom edge loop selected, Crease applied (3 sharp edges, 2 darts), and live 3D Move gizmo](/shots/studio/modeling/loft-surface-deep/stage-07-subd-cage-sculpt.jpg)

### Side-by-side NURBS canopy vs. smooth & creased SubD solids

![Side-by-side comparison of thickened bicubic NURBS canopy, smooth SubD dome, and base-creased SubD pod](/shots/studio/modeling/surfacing-subd.jpg)

## Thickened bicubic NURBS canopy via MCP (`feature_add`)

```json
{
  "features": [
    {
      "kind": "thicken",
      "name": "nurbs_aero_canopy",
      "thickness": 3.8,
      "side": "both",
      "surface": {
        "degreeU": 3,
        "degreeV": 3,
        "knotsU": [0, 0, 0, 0, 1, 1, 1, 1],
        "knotsV": [0, 0, 0, 0, 1, 1, 1, 1],
        "controlPoints": [
          [[-58, -26, 12], [-58, -8, 13], [-58, 8, 11], [-58, 26, 7]],
          [[-32, -26, 14], [-32, -8, 24], [-32, 8, 23], [-32, 26, 12]],
          [[-6, -26, 12], [-6, -8, 23], [-6, 8, 24], [-6, 26, 14]],
          [[20, -26, 7], [20, -8, 11], [20, 8, 13], [20, 26, 12]]
        ],
        "weights": [[1, 1, 1, 1], [1, 1.25, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]]
      }
    }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Boundary fill** finds zero enclosed cells | Two or more bounding sheets stop short of intersecting cleanly | Run **Extend surface** on the open boundary edges so all enclosing sheets clearly cross each other |
| **Thicken** refuses with `OFFSET_FOLDS` or self-intersects | Wall **Thickness** exceeds the surface's smallest radius of curvature | Reduce **Thickness**, switch **Side** outward, or relax the sharp control-pole pinch |
| **Sew into a body** is blocked on trimmed surfaces | **Sew** supports whole surfaces and single rectangular inside trims | Use Untrim on irregular openings before sewing, then apply **Trim surface** or boolean cuts afterward |
| **SubD** **Done** is disabled in **Edit cage** | Open non-manifold edge, unmerged vertices, or degenerate face detected by **Cage checks** | Run **Weld near** on duplicate vertices, close gaps with **Fill** / **Bridge**, and inspect **Cage details** |

## Next playbook

Continue to [Sheet metal & machine elements](/studio/modeling/sheet-metal-gears).
