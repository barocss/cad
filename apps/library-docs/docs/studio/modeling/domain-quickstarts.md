# Domain quick-start recipes (all 8 ribbon tabs)

Every specialized vertical in BaroCSS CAD sits directly on the 8-tab Design Ribbon (**Solid**, **Surface**, **Sheet**, **Plastic**, **Parts**, **Mesh**, **Frames**, **SubD**). When a tile is dimmed with an amber prerequisite badge (`Sk`, `Face`, `Edge`, `2+`, `Shaft`, `Lib`, `Body`), it means the command expects either a specific selection, a starter catalog, or a matching domain base body.

Use the recipes below to go from an empty or starter part to a working 3D result in *3 clicks or fewer* on every tab.

## 1. Why a button is dimmed — 1-click fixes

Clicking *any* dimmed ribbon command opens a calm guidance card with a 1-click action instead of leaving you stuck:

| Badge on dimmed tile | What is missing | 1-click action inside the notice |
|---|---|---|
| `Lib` | No shop catalog rows loaded yet (**Pulley**, **Sprocket**, **Coupling**, **Bearing**, **Fastener**, **O-ring gland**, **Connector opening**) | Click `Load sample …` directly in the notice, or open **Library** and click **Load all starter samples** |
| `Sk` / `Sk/F` | A closed 2D sketch (or flat face) is required before **Extrude**, **Revolve**, **Sweep**, **Pipe**, **Thin extrude**, **Sheet plate** | Click **Start Sketch**, draw a closed loop, and click **Finish sketch** |
| `Face` / `Flat` / `Edge` / `2+` | Specific viewport geometry must be picked first | Click the target face, edge, or `Shift`-click two bodies — the ribbon context chip updates live (`1 face · 10/16 ready`) |
| Cross-domain body missing | Clicked a **Sheet**, **SubD**, **Frames**, **Mesh**, or **Parts** modifier on a plain solid | Click the notice's starter button: `Create Sheet profile`, `Create SubD box`, `Hollow part first`, `Create Frame first`, or `Create Shaft first` |

![Parts ribbon unlocked after clicking Load all starter samples in Library: Drives and Fastener turn ready immediately with starter Bearings, O-Rings, Mounts, and Fastener sizes loaded](/shots/studio/rows/library-starter-catalogs.jpg)

## 2. Three-click first-shape recipes by ribbon tab

| Ribbon tab | 3-click first shape from a fresh part | What unlocks immediately after |
|---|---|---|
| **Solid** | 1. Press <kbd>B</kbd> (**Box**) → **Apply** · 2. Click the top face · 3. Press <kbd>H</kbd> (**Hole**) → **Apply** | **Extrude**, **Fillet**, **Chamfer**, **Shell**, **Draft**, **Offset face**, **Linear pattern**, **Circular pattern** |
| **Surface** | 1. Click **Sketch**, draw a rectangle, **Finish sketch** · 2. Switch to **Surface** and click **Patch** (**Surface patch**) → **Apply** · 3. Select the open surface body and click **Thicken** | **Trim**, **Extend**, **Sew** (2+ open surfaces), **Emboss**, **Boundary fill** |
| **Sheet** | 1. Switch to **Sheet** and click **Profile** (**Sheet profile**, choose `U channel` or `L bracket`) → **Apply** · 2. Click a straight flange edge · 3. Click **Flange** → **Apply** | **Path Flange**, **Relief** (**Corner relief**), **Bead**, **Perforate**, and 1:1 flat-pattern DXF in **Draw** / **Manufacture** |
| **Plastic** | 1. Pick the top face of a **Box** and run **Shell** (`3` mm) · 2. Switch to **Plastic**, pick the inner floor, click **Boss** (**Mounting boss**) or **Vent / Grill** · 3. For **O-Ring** or **Connector**, click the tile once and click `Load sample …` in the notice | **Lip & Groove** (open rim face), **Snap-fit**, **Rib**, **Text Relief**, **Wrap** (on a native **Cylinder** `+Y` wall), **Profile** |
| **Parts** | 1. Switch to **Parts** · 2. Click **Gears** (**Spur gear**), **Shafts** (**Shaft**), **Spring**, or **Cam** → **Apply** · 3. Click **Drives** (**Pulley**) or **Fastener** → click `Load sample …` once to unlock | **Meshing gear**, **Gear rack**, **Belt or chain** (2 pulleys/sprockets), **Key**, **Bearing**, **Retaining ring**, **Pin** (on a **Shaft**) |
| **Mesh** | 1. Select any solid body and click **Hollow** (**Hollow for printing**) → **Apply** · 2. Click **Lattice** (**Fill with a lattice**) → **Apply** · 3. Click the Ghost icon on the outer shell in **BODIES** to inspect the Gyroid infill | **Split Bed** (**Split to fit the bed**), **Cell Grid** (on any flat face); import `.stl`/`.obj` to unlock **To B-Rep**, **Fit Section**, and **Simplify** |
| **Frames** | 1. Switch to **Frames** and click **Frame** → confirm the default 3D wireframe or pick a profile → **Apply** · 2. Pick a frame member · 3. Click **End Cap**, **Gusset** (2 meeting members), or **Weld Bead** | **Member**, **Gusset**, **End Cap**, **Weld Bead**, and automatic cut list nesting in **Manufacture** → **Frame** |
| **SubD** | 1. Switch to **SubD** and click **Box** (**SubD box**), **Torus**, or **Tube** → **Apply** · 2. Select the SubD body · 3. Click **Edit Cage** to push/pull vertices, edges, faces, and creases | Exact B-spline solid downstream (**Hole**, **Split**, Booleans, **Draw** & STEP export) |

## 3. Shared Transform & Construct groups across all 8 tabs

Every Design domain tab (**Solid**, **Surface**, **Sheet**, **Plastic**, **Parts**, **Mesh**, **Frames**, and **SubD**) shares the same right-hand **Transform & Bool** (`Move`, `Pattern`, `Combine`) and **Construct** (`Planes`, `Inspect`) ribbon groups. You can move, mirror, pattern, run booleans, drop construction planes/axes, or measure distances directly from **Surface**, **Sheet**, **Frames**, or **Mesh** without switching back to **Solid**.

![Surface domain tab displaying shared Transform & Bool (Move, Pattern, Combine) and Construct (Planes, Inspect) groups available across all 8 Design tabs](/shots/studio/modeling/shared-transform-construct-ribbon.jpg)

## 4. Fast troubleshooting for common domain constraints

- *Sheet tools stay dimmed on `Bracket-01`*: `Bracket-01` is an ordinary extruded solid, not a sheet-metal body. Start with **Sheet profile** (no sketch needed) or sketch a profile and run **Sheet plate**.
- *Parts / Plastic catalog tools show `Lib`*: Every starter catalog row is flagged `estimate: true` so unverified numbers are never silently injected. Click **Load all starter samples** in **Library** (or the 1-click button inside any `Lib` notice) to test immediately, then swap in your supplier JSON before manufacturing. See [Shop rows](/studio/rows).
- *Selecting faces vs edges vs bodies*: Check the bottom **Pick all** filter chip and the top-right context chip (`1 face · 10/16 ready`). See [Selection system: Point, Edge, Face, Body & Multi-Pick](/studio/modeling/selection-system).

## Related guides

- [Tour of the studio](/studio/tour)
- [Selection system: Point, Edge, Face, Body & Multi-Pick](/studio/modeling/selection-system)
- [Shop rows & Starter Catalogs](/studio/rows)
- [Modeling workflow hub](/studio/modeling)
