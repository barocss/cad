# Freeform NURBS surfacing & SubD

Create double-curved industrial design canopies, fairings, and organic housings using the **Surface** ribbon tab (**Surface patch**, **Ruled surface**, **Band surface**, **Trim surface**, **Extend surface**, **Boundary fill**, and **Thicken**) and **SubD** cage modeling converted to exact B-spline solids.

<ModelingVideo
  src="/videos/studio/modeling/surfacing-subd-walkthrough.mp4"
  poster="/shots/studio/modeling/surfacing-subd.jpg"
  caption="Freeform modeling walkthrough: thickened bicubic NURBS aero canopy → smooth exact B-spline SubD dome → creased SubD pod comparison."
/>

## Choosing between NURBS surfacing and SubD

| Technique | Best for | Output representation |
|---|---|---|
| **Surface patch** / **Ruled surface** / **Band surface** → **Thicken** / **Boundary fill** | Aerodynamic panels, fairings, transition sheets controlled by exact 3D boundary curves and NURBS poles | Open B-rep sheet or watertight thickened/boundary-filled B-rep solid |
| **SubD box** / **SubD tube** / **SubD torus** + **Edit cage** | Organic handheld shapes, enclosures, ergonomic grips sculpted by pushing/extruding cage faces and creasing sharp edges | Exact Catmull-Clark limit B-spline solid (editable by downstream holes, booleans, and STEP export) |

## Selection preconditions

Switch to the **Surface** domain sub-tab in the Design ribbon for surfacing tools, or open the command palette (<kbd>Space</kbd>) for **SubD box** and **Edit cage**:

| Command | Ribbon / entry | Select before clicking | Result |
|---|---|---|---|
| **Surface patch** | **Surface** | 2–N closed boundary edges or 3D curves | C0 or G1 smooth B-rep sheet |
| **Ruled surface** | **Surface** | Edge chain or curve | Straight rulings along normal, tangent, or vector |
| **Band surface** | **Surface** | First edge chain (then pick second chain) | Exact ruled sheet bridging two edge chains |
| **Trim surface** | **Surface** | Target sheet + intersecting cutter (body, plane, or curve) | Trimmed sheet keeping the chosen side |
| **Extend surface** | **Surface** | Open boundary edge(s) of a sheet | Linear (G1) or natural (G2) surface extension |
| **Boundary fill** | **Surface** | 2+ intersecting sheets/planes/solids forming a closed cell | Watertight solid materialized from selected volume cell(s) |
| **Thicken** | **Surface** | 1 open NURBS sheet | Uniform-thickness solid (`normal`, `reverse`, or `both`) |
| **SubD box** / **Edit cage** | <kbd>Space</kbd> palette | Nothing (new SubD) or 1 SubD feature (**Edit cage**) | Exact B-spline solid sculpted with vertex/edge/face gizmos and creases |

## Step-by-step in Studio

### 1. Create and thicken a double-curved bicubic NURBS canopy

1. Switch to the **Surface** ribbon tab to author a bicubic NURBS patch (or pass an explicit `degreeU: 3, degreeV: 3` control net with positive weights via `thicken` in MCP).
2. Apply **Thicken** with **Thickness** = `3.8` mm and side `both` so the double-curved sheet becomes a watertight solid ready for mounting bosses, holes, and STEP export.

![Step 1: Double-curved bicubic NURBS aero canopy thickened to a 3.8 mm watertight solid in the Surface tab](/shots/studio/modeling/surfacing-step1-canopy.jpg)

### 2. Sculpt a smooth SubD dome

1. Open the command palette (<kbd>Space</kbd>) and run **SubD box** to insert a subdivision cage.
2. Run **Edit cage** on the SubD feature:
   - Press <kbd>1</kbd>, <kbd>2</kbd>, or <kbd>3</kbd> to pick vertices, edges, or faces.
   - Drag faces with the gizmo to taper the crown, or hold <kbd>Shift</kbd> while dragging to extrude new quad loops.
   - Press <kbd>Tab</kbd> to toggle between **Box** control cage and **Smooth** exact B-spline preview.
3. Click **Done** (<kbd>Enter</kbd>) to commit the exact B-spline solid to feature history.

![Step 2: Smooth exact B-spline SubD dome placed alongside the thickened NURBS canopy](/shots/studio/modeling/surfacing-step2-subd.jpg)

### 3. Add sharp base creases in the Cage editor

1. Duplicate or create a second **SubD box** and open **Edit cage**.
2. Press <kbd>2</kbd> (edge mode), double-click one bottom perimeter edge to select the entire bottom loop, and press <kbd>C</kbd> (**Crease**).
3. Notice how the bottom rim snaps into a crisp flat seating plane while the upper dome remains C2-smooth — ideal for resting on a flat baseplate or receiving downstream **Hole** and **Union** features.

![Step 3: Side-by-side comparison of thickened bicubic NURBS canopy, smooth SubD dome, and base-creased SubD pod](/shots/studio/modeling/surfacing-subd.jpg)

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
| **Thicken** self-intersects on tight curvature | Wall **Thickness** exceeds the surface's smallest radius of curvature | Reduce **Thickness** or smooth the sharp control-pole pinch |
| **SubD** cage check warns of non-manifold edges | An edge is shared by 3+ faces or vertices are unmerged | Open **Edit cage**, run **Weld near** on duplicate vertices, and keep every face closed as clean quads |

## Next playbook

Continue to [Sheet metal & machine elements](/studio/modeling/sheet-metal-gears).
