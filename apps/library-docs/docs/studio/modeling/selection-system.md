# Selection system: Point, Edge, Face, Body & Multi-Pick

BaroCSS CAD uses a *selection-first* modeling grammar: what you pick in the viewport or Browser tree (*Point / Vertex*, *Edge*, *Planar Face*, *Cylindrical / Curved Face*, *Body*, *Sketch / Profile Region*, or a *Multi-Pick* combination) determines which commands light up in the Design ribbon, which quick-action pill bar appears over the viewport, and which fields a context-adaptive command opens.

<ModelingVideo
  src="/videos/studio/modeling/selection-system-deep-dive.mp4"
  poster="/shots/studio/modeling/part7-selection-system/stage-01-face-selection-ribbon.jpg"
  caption="Selection system walkthrough: idle ribbon prerequisite badges → planar Face pick (10/16 ready + floating face action bar) → Sharp Edges selection & Select popover menu → 2-Body multi-selection (Union / Subtract / Intersect / Align / Clash)."
/>

## 1. Reading live selection feedback in the UI

Before you memorize any command precondition, four live Studio indicators tell you immediately what is selected and what can run next:

1. *Ribbon selection context chip*: At the top-right of the Design ribbon, the live pill switches from `No selection · X/Y ready` to `1 face · 10/16 ready`, `5 edges · 6/16 ready`, or `2 bodies · 3/16 ready` as you pick.
2. *Command prerequisite badges & tooltips*: Dimmed ribbon tiles display compact amber micro-badges showing *exactly* what is missing before they unlock (`Sk`, `Sk/F`, `Face`, `Edge`, `Body`, `2+B`, `2+`, `Shaft`, `Surf`, `Frame`, `Lib`, `Sel`). Hovering any tile explains the requirement in a structured `Requires: …` tooltip; clicking a dimmed tile guides you directly into picking, sketching, or opening **Library**.
3. *Floating Selection Action Bar*: Picking a face, edge set, or multiple bodies pops a contextual pill bar near the bottom of the viewport so you can launch the highest-frequency actions (`Sketch on Face`, `Extrude`, `Hole`, `Shell`, `Offset Face`, `Fillet`, `Chamfer`, `Measure`, `Union`, `Subtract`, `Intersect`, `Align`, `Clash`) without moving to the ribbon.
4. *Right Selection Inspector & Quick measurement*: Displays exact geometric metrics (`Type`, `Normal`, `Area`, `Length`, `Direction`, combined `Together` mass/bounds for multi-body picks) plus live status-bar metrics when **Quick measurement** is toggled on in **Display**.

![Planar face selected on a stepped bracket: green 1 face · 10/16 ready context chip, floating face action bar (Sketch on Face, Extrude, Hole, Shell, Offset Face), amber prerequisite badges on non-face commands, and right Selection inspector showing Planar Normal and Area](/shots/studio/modeling/part7-selection-system/stage-01-face-selection-ribbon.jpg)

## 2. Entity-by-entity selection matrix (Point · Edge · Face · Body · Sketch)

Use this taxonomy to see every create, modify, datum, and inspection operation unlocked by each geometric entity type:

| Selected entity | How to pick it | Primary Create & Modify actions unlocked | Construction & Inspection actions unlocked |
|---|---|---|---|
| *Point / Vertex* (`vertices`) | Click a vertex or corner endpoint with **Pick all** active (or during **Measure**, **Move**, **Rotate**, or datum picking) | **Move** (point-to-point delta anchor), **Rotate** (pivot vertex), **Align** reference anchor | **Construct point**, **3-point plane**, **Measure** (point-to-point, point-to-edge, point-to-face distance) |
| *Edge* (`edges` — straight, circular, curved) | Click edges directly, switch filter to **Edges**, or expand with **Select Edge Loop** (<kbd>L</kbd>), **Select Boundary Edges** (<kbd>Shift</kbd> <kbd>B</kbd>), **Select Sharp Edges** (<kbd>Shift</kbd> <kbd>S</kbd>) | **Fillet** (<kbd>Shift</kbd> <kbd>F</kbd>), **Chamfer** (<kbd>C</kbd>), **Flange**, **Path flange**, **Corner relief** (sheet edges), **CNC Dogbone** (concave pocket corner edges), **As a curve** (extract edge to direct NURBS) | **Construct axis** (along straight edge), **Plane along path**, **Plane at angle** (with planar face), **Measure** (length, edge-to-edge distance/angle) |
| *Planar Face* (`faces` — flat) | Click any flat face (or filter **Faces**); **Shift**-click to add faces | **Sketch** (hosted on face), **Extrude** (<kbd>E</kbd>, push/pull), **Hole** (<kbd>H</kbd>, axis-aligned flat faces), **Shell** (faces to open), **Draft**, **Offset face**, **Transform face**, **Replace face**, **Delete face**, **Pivot face**, **Rib**, **Mounting boss**, **Lip & groove**, **Snap-fit**, **Vent / Grill**, **Connector opening**, **O-ring gland** (face seal), **Text relief**, **Profile relief**, **Bead**, **Perforate**, **Cell grid**, **Full round** (single rib top face) | **Offset plane**, **Midplane** (2 flat faces), **Print Face** (`Set Z=0`), **Section view** on picked face, **Measure** (area, face-to-face distance/angle) |
| *Cylindrical / Curved Face* (`faces` — round) | Click a shaft outer wall, bore inner wall, cone, sphere, or torus | **Thread** (auto-detects external shaft + **Relief groove** vs internal tap hole + clearance), **O-ring gland** (auto-detects *piston* on outer shaft vs *rod* on inner bore), **Cylindrical wrap** (native `+Y` wall of a **Cylinder** primitive), **Draft**, **Offset face** / **Replace face** / **Delete face** | **Construct axis** (cylinder/cone centerline), **Tangent plane**, **Fit class** / **Fit pair** (ISO 286 hole–shaft tolerance), **Measure** (diameter, radius, center-to-center distance) |
| *Single Body* (`bodies` — 1 body) | Click a row in the **BODIES** tree or switch Pick filter to **Bodies** and click in the viewport | **Move**, **Rotate**, **Mirror**, **Linear pattern**, **Circular pattern**, **Curve pattern**, **Split**, **Shell** (closed hollow), **Hollow for printing**, **Fill with a lattice**, **Split to fit the bed**, **Convert to B-Rep**, **Decimate**, **Fit section curves**, **Remove History**, **Thicken** (open sheet body) | Body mass, volume, centre of mass, bounding box, **Ghost**, opacity, material assignment, **Pin selected bodies' COM**, **Point test** |
| *Sketch / Profile Region* (`sketches` / `profileRegions`) | Pick a finished sketch in the tree/viewport or click an enclosed sketch region | **Extrude**, **Thin extrude**, **Revolve**, **Sweep**, **Pipe**, **Loft** (2+ sketches), **Sheet plate**, **Path flange** (standalone), **Profile relief**, **Explode text** (text sketch), **Fill** / **Surface patch** | Sketch edit reopen, **Project to sketch**, construction geometry toggle |
| *Direct Curve / Surface* (`direct`) | Pick under direct geometry or extract via **As a curve** | **Direct geometry** inspector (**Join**, **Ruled surface**, **Sweep**, **Loft**, 4-curve **Fill**, **Trim by the curve**, **Intersection curves**, **Thicken into a body**, **Sew into a body**, pole & weight editing) | Curvature / continuity checks and direct export |

## 3. Multi-pick combinations (what unlocks with `Shift`-click)

Many powerful CAD operations require a specific *combination* of entities selected together with <kbd>Shift</kbd>-click:

| Multi-pick combination | Commands unlocked | Notes |
|---|---|---|
| *2 Bodies* (`2+B`) | **Union** (<kbd>U</kbd>), **Subtract** (<kbd>D</kbd>), **Intersect** (<kbd>I</kbd>), **Align** (<kbd>A</kbd>), **Interference** (`Clash`), **Finger Joint** (two crossing plates), **Sew** (two open surface bodies) | First body picked is the target/stationary body for **Subtract** and **Align** |
| *1 Straight Edge (Body A) + 1 Planar Face (Body B)* | **Tab & Slot** | Must belong to two distinct plates; generates matching tabs on plate A and through/blind slots on plate B |
| *2 Non-touching Faces* | **Face fillet** | Bridges across an existing chamfer, step, or gap with a single rolling-ball blend |
| *2 Planar Faces* | **Midplane**, **Measure** (distance / angle) | Parallel faces create a centered midplane; angled faces create a bisecting midplane |
| *1 Straight Edge + 1 Planar Face* | **Plane at angle** | Pivots a new construction plane around the picked edge at any angle relative to the face |
| *3+ Intersecting Surfaces / Solids* | **Boundary fill** | Intersects bounding volumes and lets you keep individual enclosed cells as a watertight solid |
| *2+ Sketches on Separate Planes* | **Loft** | Transitions smoothly or ruled across ordered profiles (add guide curves for rail control) |
| *1 Profile Sketch + 1 Path Sketch / Edge Chain* | **Sweep** | Sweeps the profile section along a 2D or 3D rail |

## 4. Pick filters, drag selection & topology expansion

Control *what* a click or drag captures using the bottom viewport bar and **Select** popover menu:

- **Pick filter** (`Pick all` → `Faces` → `Edges` → `Bodies`): Click the filter chip next to **Select** (or pick directly inside the **Select** popover) to lock viewport clicks to a single entity kind. Locking to **Edges** prevents accidental face picks on dense fillets; locking to **Bodies** lets you grab whole parts in one click.
- **Drag selection** (**Box** vs **Lasso**): Drag a marquee rectangle in **Box** mode, or switch to **Lasso** inside the **Select** popover for freehand selection around irregular geometry. Hold <kbd>Shift</kbd> while dragging to add to the current selection.
- *Topology & smart selection*:
  - **Select Edge Loop** (<kbd>L</kbd>): Expands one picked edge along its continuous tangency/face loop.
  - **Select Boundary Edges** (<kbd>Shift</kbd> <kbd>B</kbd>): Selects open boundary loops on sheet/surface bodies.
  - **Select Sharp Edges** (<kbd>Shift</kbd> <kbd>S</kbd>): Selects every edge sharper than the **Sharp edges** threshold (`Angle > 30°` by default) for one-click beveling or filleting.
  - **Invert Selection** (<kbd>Shift</kbd> <kbd>I</kbd>) & **Clear selection** (<kbd>Esc</kbd>): Quickly flip or reset active picks.

![Five sharp edges selected with the Select popover open: 5 edges · 6/16 ready context chip, floating edge action bar (Fillet, Chamfer, Measure), Drag selection (Box / Lasso), Pick filter (All / Faces / Edges / Bodies), Sharp edges angle threshold, and Topology shortcuts](/shots/studio/modeling/part7-selection-system/stage-02-edge-selection-smart-menu.jpg)

## 5. Multi-body, property & saved selections in the Browser tree

In complex multi-body parts, picking directly in the left **BODIES** tree is often faster and more repeatable than clicking in 3D:

- *Tree multi-select*: Click any body row and <kbd>Shift</kbd>-click additional bodies to select whole solids simultaneously. The right inspector immediately aggregates combined **Together** mass, centre of mass, and bounds while enabling **Union** (<kbd>U</kbd>), **Subtract** (<kbd>D</kbd>), **Intersect** (<kbd>I</kbd>), **Align** (<kbd>A</kbd>), and `Clash`.
- **Select bodies by properties**: Expand `Select bodies by properties` in the left panel to filter visible base bodies by **Body name contains** or **Body material**, then click **Refresh matches** and **Select matches**.
- **Saved body selections**: Store frequently reused body groups (for example, all fasteners or enclosure halves) under `Saved body selections` so you can reselect, hide, or **Ghost** them in one click.

![Two bodies selected together via the Browser tree: 2 bodies · 3/16 ready context chip, Combine illuminated in the Solid ribbon, floating multi-body action bar (Union, Subtract, Intersect, Align, Clash), Select bodies by properties panel expanded on the left, and combined mass/bounds on the right](/shots/studio/modeling/part7-selection-system/stage-03-body-multi-selection.jpg)

## 6. Quick troubleshooting for selection refusals

| Symptom | Cause | Fix |
|---|---|---|
| A ribbon command is dimmed with an amber badge (`Face`, `Edge`, `Sk`, `2+B`, `Shaft`) | Current selection does not match the command's required entity type or count | Hover the tile to read `Requires: …` or click the tile for guided pick-to-start, then select the matching geometry |
| Clicking an edge keeps picking the adjacent face | **Pick all** favors larger face hit targets when zoomed out | Switch the Pick filter chip to **Edges** or zoom slightly closer before clicking |
| **Hole** (<kbd>H</kbd>) refuses a picked flat face | Face is tilted off `±X` / `±Y` / `±Z`, or is curved | Use an axis-aligned flat face, or sketch on the tilted face and run **Extrude** (`Cut`) |
| **Tab & Slot** stays disabled after picking two items | Both the edge and face are on the same body, or two faces were picked instead of `1 edge + 1 face` | Pick 1 straight edge on plate A and <kbd>Shift</kbd>-click 1 planar mating face on plate B |
| **Thread** or **O-ring gland** shows unexpected fields | The command adapts automatically to *external shaft* vs *internal bore* vs *flat face* | Verify the exact face type in the right **Selection** inspector (`Planar` vs `Cylinder`) |

## Related playbooks

- [Modeling workflow hub & body-type matrix](/studio/modeling)
- [Construction Datums, Smart Selection & ISO Fits](/studio/modeling/construction-datums)
- [Direct Modeling, Pivot Face & History-Free Editing](/studio/modeling/direct-modeling)
- [Booleans, patterns & precision placement](/studio/modeling/booleans-patterns)
