# Construction Datums, Smart Selection & ISO Fits

Build accurate off-axis features on Construction Planes, Axes, and Points; speed up complex fillet and shell workflows with **Smart Selection**; and verify clearances directly during modeling using **Measure**, **Interference**, and ISO 286 Fit classes.

<ModelingVideo
  src="/videos/studio/modeling/datums-direct-modeling-deep-dive.mp4"
  poster="/shots/studio/modeling/part4-datums-direct/stage-01-construction-planes.jpg"
  caption="Construction planes (Tangent 35°, Center Midplane, 30° Mounting Plane), Direct Face Editing, Select Sharp Edges (Shift+S), and Rectangular Feature Cut Patterns live in CAD Studio."
/>

## 1. Construction Geometry (Planes, Axes & Points)

When a sketch or mirror needs a plane that does not exist on the world axes (`XY`, `XZ`, `YZ`) or on a flat solid face, create a parametric construction datum via the Command Palette (<kbd>Space</kbd> / <kbd>⇧⌘K</kbd>) or **Sketch** plane picker. Every construction datum updates automatically when its parent faces, edges, or curves move.

| Tool | Command ID | Select first / inputs | Key HUD options & geometry behavior |
|---|---|---|---|
| **Midplane** | `midplane` | 2 planar faces or planes | Bisects two parallel faces halfway between them, or bisects the dihedral angle between two non-parallel planes (**Alternate** switches to the perpendicular bisector; **Flip** reverses normal) |
| **Plane at angle** | `plane-at-angle` | 1 linear edge, datum axis (`X`/`Y`/`Z`), or sketch/skeleton segment | Rotates a reference plane around the chosen axis by **Angle (°)** (`Flip` reverses normal) |
| **3-point plane** | `three-point-plane` | 3 non-collinear vertices, edge endpoints, sketch/skeleton points, or scan points | Passes cleanly through all three 3D points (refuses if points are collinear) |
| **Tangent plane** | `tangent-plane` | 1 cylindrical, conical, or spherical face | Places a plane tangent to the curved face at **Angle (°)** (plus `Elevation (°)` on spheres, or aligned parallel to a reference plane / passing through a reference point) |
| **Plane along path** | `plane-along-path` | 1 2D/3D curve, sketch chain, or skeleton path | Creates a plane normal to the path tangent using a rotation-minimizing frame at normalized `Parameter t` (`0..1`) or exact **Distance (mm)** (**From end**, **Flip**) |
| **Construct point** | `construct-point` | Vertex, scan point, or typed `[X, Y, Z]` coordinates | Creates a persistent 3D reference point for 3-point planes, measurements, and reverse-engineering alignments |
| **Construct axis** | `construct-axis` | 2 vertices / scan points, or a cylindrical/conical face | Creates a persistent 3D reference axis for **Revolve**, **Circular pattern**, and **Plane at angle** |

![Construction planes on a stepped flange hub: Tangent 35° on the cylindrical boss, Center Midplane bisecting parallel flange walls, and a 30° Mounting Plane rotated about Y](/shots/studio/modeling/part4-datums-direct/stage-01-construction-planes.jpg)

### Hosting sketches on construction planes

1. Create the construction plane (`Tangent plane`, `Midplane`, `Plane at angle`, `3-point plane`, or `Plane along path`).
2. Select the plane in the viewport or Browser tree and click **Sketch** (<kbd>S</kbd>).
3. Draw your profile and run **Extrude** (<kbd>E</kbd>) — choosing **Join** or **Cut** automatically merges your off-axis feature into the solid with full parametric associativity.

### Same construction planes via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "sketch", "id": "base_sk", "profile": "rectangle", "min": [-36, -24], "max": [36, 24] },
    { "kind": "extrude", "id": "base", "sketch": "base_sk", "height": 10 },
    { "kind": "sketch", "id": "boss_sk", "profile": "circle", "center": [0, 0], "radius": 18, "plane": { "origin": [0, 0, 10], "normal": [0, 0, 1], "xAxis": [1, 0, 0] } },
    { "kind": "extrude", "id": "boss", "sketch": "boss_sk", "height": 30 },
    { "kind": "union", "id": "hub", "a": "base", "b": "boss" },
    { "kind": "plane-at-angle", "id": "mount_plane", "name": "30° Mounting Plane", "axis": { "kind": "datum", "axis": "y" }, "angleDeg": 30 }
  ]
}
```

## 2. Smart Selection Tools (Inspect / **Select**)

For the complete entity-by-entity guide covering *Point*, *Edge*, *Planar / Cylindrical Face*, *Body*, *Multi-Pick*, **Pick all** filters, and property-based body selection, see [Selection system: Point, Edge, Face, Body & Multi-Pick](/studio/modeling/selection-system).

Picking dozens of edges manually before **Fillet** (<kbd>Shift+F</kbd>) or **Chamfer** (<kbd>C</kbd>) is slow and error-prone. Studio provides four topological selection accelerators accessible by shortcut, the bottom viewport **Select** popover, or the Command Palette:

| Tool | Shortcut | Select first | What it selects |
|---|---|---|---|
| **Select Edge Loop** | <kbd>L</kbd> | 1+ seed edges | Walks the connected tangent chain, quad loop, open boundary loop, or face perimeter loop containing each seed edge |
| **Select Boundary Edges** | <kbd>Shift</kbd>+<kbd>B</kbd> | 1+ faces (or open sheet body) | Selects the outer and inner perimeter edges of picked faces, or all open free edges on a surface sheet |
| **Select Sharp Edges** | <kbd>Shift</kbd>+<kbd>S</kbd> | 1 body (or whole model) | Selects all sharp mechanical edges whose adjacent faces meet above the dihedral angle threshold — skipping smooth tangent seams |
| **Invert Selection** | <kbd>Shift</kbd>+<kbd>I</kbd> | Any active face, edge, or body selection | Inverts the selection within the active entity kind (an empty selection selects all visible bodies) |

![Select Sharp Edges (Shift+S) highlighting every crisp mechanical edge on a stepped bearing flange hub in one keystroke](/shots/studio/modeling/part4-datums-direct/stage-03-selection-sharp-edges.jpg)

> [!TIP]
> Press <kbd>Shift+S</kbd> (**Select Sharp Edges**) on a finished bracket or flange, then immediately press <kbd>C</kbd> (**Chamfer**) or <kbd>Shift+F</kbd> (**Fillet**) to break all sharp edges uniformly in two keystrokes.

## 3. In-Modeling Inspection & ISO 286 Fits

Check clearances, distances, and mechanical tolerances directly inside the **Design** workspace before moving to **Draw** or **Manufacture**:

| Tool | Shortcut / access | Selection precondition | What it reports & checks |
|---|---|---|---|
| **Measure** | <kbd>Shift</kbd>+<kbd>M</kbd> | 1–2 faces, edges, vertices, or bodies | Exact minimum distance, center-to-center distance, parallel face gap, dihedral angle, cylinder diameter/radius, edge length, and planar area; pins live callouts in the viewport (<kbd>Alt+M</kbd> focuses pins in the dock) |
| **Interference** | Command Palette / Inspect | 2+ bodies (or empty selection to check all bodies) | Exact Boolean overlap volume (mm³) and highlighted clash regions between colliding bodies |
| **Fit class** | Command Palette (`fit-class`) | 1 cylindrical face (bore or shaft) or a side face of a key, keyseat, or keyway | Assigns an ISO 286 tolerance class loaded from **Library → FITS** (capital letter such as `H7` for holes, lowercase such as `g6` for shafts) and records upper/lower size limits on the body |
| **Fit pair** | Command Palette (`fit-pair`) | 2 cylindrical faces that already carry one hole class (`H7`) and one shaft class (`g6`) | Declares a mating hole–shaft fit pair, computes minimum/maximum clearance from the fit table, and runs an exact Boolean check at MMC/LMC limit sizes (refusing a clearance fit if actual geometry contradicts it) |

### Assigning and verifying an ISO hole–shaft fit

1. Open **Library → FITS** in the top bar and load your ISO 286 fit table (Studio ships with no hard-coded hidden assumptions — every limit traces back to the loaded table).
2. Click the cylindrical bearing bore face, run **Fit class**, and choose a hole tolerance class such as **`H7`**.
3. Click the mating shaft cylindrical face, run **Fit class**, and choose a shaft tolerance class such as **`g6`**.
4. <kbd>Shift</kbd>-click both cylindrical faces and run **Fit pair** → **Declare it**. Studio computes the exact clearance range and attaches the fit note for downstream 2D engineering drawings and inspection sheets.

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **3-point plane** refuses with collinear points | All 3 picked points lie on a single straight line | Pick a third vertex or point offset from the line joining the first two |
| **Fit class** reports no fit tables loaded | No ISO 286 fit table has been loaded into the document yet | Open **Library → FITS** and load a fit table first |
| **Fit pair** refuses with matching classes | Both selected faces carry hole classes (e.g. `H7` + `H8`) or both carry shaft classes | Assign one capital-letter hole class (`H7`) and one lowercase shaft class (`g6`) |
| **Tangent plane** disabled | Selected face is planar rather than cylindrical, conical, or spherical | Pick a curved cylindrical/conical/spherical face first |

## Next playbook

Continue to [Direct Modeling, Pivot Face & History-Free Editing](/studio/modeling/direct-modeling).
