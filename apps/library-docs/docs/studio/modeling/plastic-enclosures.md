# Plastic enclosures, reliefs, wraps & additive mesh tools

Build injection-molded and 3D-printed housings in the **Plastic** ribbon (**Rib**, **Lip & groove**, **Snap-fit**, **Mounting boss**, **Vent / Grill**, **Connector**, **O-ring gland**, **Text relief**, **Cylindrical wrap**, **Profile relief**, **Explode text**), and prepare parts for additive manufacturing or reverse engineering in the **Mesh** ribbon (**Hollow for printing**, **Fill with a lattice**, **Split to fit the bed**, **Convert mesh to CAD**, **Fit section curves**).

<ModelingVideo
  src="/videos/studio/modeling/plastic-enclosures-deep-dive.mp4"
  poster="/shots/studio/modeling/part3-deep/stage-05-plastic-vent-honeycomb.jpg"
  caption="Plastic & Wrap deep dive: shelled enclosure → Honeycomb Vent / Grill punched through the inner floor → native Cylindrical wrap radial lug on a Ø24 mm cylinder."
/>

## 1. Plastic ribbon command reference

Switch to the **Plastic** tab in the Design ribbon after hollowing your housing with **Shell**:

| Command | Selection precondition | Key HUD fields & options |
|---|---|---|
| **Rib** | Planar attachment face (top/bottom) | **Length**, **Width**, **Protrusion**, **Centre X**, **Centre Y** |
| **Lip & groove** | Open rim face of a shelled enclosure | Stepped mating lip or groove around the perimeter for alignment & dust sealing |
| **Snap-fit** | Inner wall or rim face | Cantilever snap hook with beam thickness, overhang, lead-in angle, and clearance |
| **Mounting boss** | Inner floor face | Outer diameter, pilot bore, height, gusset ribs, and mold draft |
| **Vent / Grill** | Planar face (+ optional sketch outline) | **Pattern** (`Linear slots`, `Honeycomb`, `Radial rings`), **Boundary** (`Rectangle`, `Circle`), **Width** / **Diameter**, **Height**, **Rim width**, **Spar width**, **Slot width**, **Radial spars** (radial), **Pattern angle**, **Centre U** / **Centre V** |
| **Connector** | Enclosure wall face | Standard connector panel cutouts (USB, RJ45, barrel jack, custom rows in **Library**) |
| **O-ring gland** | Cylindrical shaft/bore or planar face | **O-ring row** (AS568/metric), **Rod Ø it seals on** / **Bore Ø it seals on**, **Groove bottom Ø** / **Groove inner Ø**, **Groove width**, **Groove depth** (auto-estimated for 20–25% squeeze and 80% fill) |
| **Text relief** | Planar face | Auto-loads the built-in default TrueType font (`ABeeZee-Regular.ttf`) and starter text on open; tune **Text**, optional custom **Font file** (`.ttf`), **Em size**, **Depth**, **Curve tolerance**, **Tracking**, **Baseline X** / **Baseline Y**, **Operation** (`Emboss`, `Engrave`), and live 3D depth arrow |
| **Cylindrical wrap** | Original `+Y` wall of a **Cylinder** primitive | **U start (native)**, **U end (native)** (`0 < U < 0.5`), **V start (native)**, **V end (native)** (`0 < V < 1`), **Height** (equal to cylinder radius for native wrap) |
| **Profile relief** / **Explode text** | Sketch outline or sketch text | Emboss/engrave custom profiles or convert sketch TrueType text into editable native spline/line outlines |

### Recommended enclosure modeling order

1. Create the outer solid envelope and add exterior **Draft** and outer **Fillet** rounds.
2. Run **Shell** leaving the mating split face open (`2–3` mm uniform wall).
3. Add **Lip & groove** on the open rim, **Vent / Grill** cutouts, **Mounting boss** standoffs, **Rib** stiffeners, and **Snap-fit** hooks.
4. Apply interior **Text relief** labels or **O-ring gland** seals last so earlier shell/lip faces remain stable.

![Stage 1: Shelled electronics enclosure in the Plastic ribbon with live Honeycomb Vent / Grill preview punched cleanly through the inner floor face](/shots/studio/modeling/part3-deep/stage-05-plastic-vent-honeycomb.jpg)

## 2. Cylindrical wrap on a native cylinder

To wrap a raised pad onto a curved cylindrical wall:

1. Create a native **Cylinder** primitive (for example **Radius** = `12` mm, **Height** = `36` mm).
2. Switch to the **Plastic** tab, orbit to view the `+Y` cylindrical wall, and click that cylindrical face.
3. Run **Cylindrical wrap**, set **U start (native)** = `0.1`, **U end (native)** = `0.4`, **V start (native)** = `0.2`, **V end (native)** = `0.75`, and set **Height** equal to the cylinder radius (`12` mm).
4. Confirm the green `preview` showing `Region: Original +Y half, first native quarter` and click **Apply**.

![Stage 2: Cylindrical wrap green preview in the Plastic tab wrapping a raised radial sector onto the +Y first quarter of a Ø24 mm Cylinder primitive](/shots/studio/modeling/part3-deep/stage-06-cylindrical-wrap.jpg)

## 3. O-ring glands, connector openings, reliefs & KiCad PCB fit

### O-ring glands & connector openings

Both **O-ring gland** and **Connector opening** work from your own shop or datasheet rows loaded into **Library** (no proprietary dimensions are hard-coded) and automatically attach real engineering diagnostics to the evaluated bodies:

| Command | Pick first | Automatic geometry & engineering checks |
|---|---|---|
| **O-ring gland** | 1 outer shaft cylinder (*piston*), 1 bore cylinder (*rod*), or 1 planar face (*face seal*) | Cuts the groove and inserts the seated O-ring body; prefills **Groove bottom Ø (from 20 % squeeze, an estimate)** (radial) or **Groove depth (from 25 % squeeze, an estimate)** (face) and **Groove width (from 80 % fill, an estimate)**; reports exact *stretch %*, *squeeze %*, *fill %*, and warning flags when outside target guidance ranges |
| **Connector opening** | 1 flat panel face | Cuts the panel cutout from your connector row (e.g., stadium USB-C or rectangular RJ45), seats the mating connector envelope body (`connector-body`), reports side clearances and protrusion, and writes a front plug *keep-out* box into the part's references so colliding enclosure walls are flagged automatically |
| **Profile relief** | 1 flat `+Z` top face + 1+ closed line-only sketches | Embosses or engraves custom sketch silhouettes (**Operation**: `Emboss` / `Engrave`, **Depth**, **Edge clearance**) with a live 3D depth handle |
| **Explode text** | 1 text feature or sketch containing text | Converts TrueType glyph text into editable closed contours (**Output curves**: `Arcs & lines (smooth G1)` or `Lines only`, plus **Tolerance override (0 = keep)**) for custom CNC engraving or extrusion |

![Plastic ribbon sealing and openings showcase: radial piston AS568-214 O-ring gland with seated orange O-ring, enclosure wall USB-C Connector opening with cyan seated body and translucent plug keep-out envelope, and circular flange axial face O-ring gland](/shots/studio/modeling/part6-joinery-sealing/stage-02-oring-connector-sealing.jpg)

### KiCad PCB import (`.kicad_pcb`) & enclosure fit checks

Open any `.kicad_pcb` board directly via **Open** (or place it inside an enclosure assembly) to inspect real copper layers, mounting drills, and enclosure clearances without manually re-sketching board outlines:

- *Copper Stackup & X-Ray*: Toggle `F.Cu`, `B.Cu`, `F.Mask`, `B.Mask`, and `Edge.Cuts` visibility, or click `X-Ray Inner Cu` in the right-hand KiCad PCB inspector to see internal copper routing through the translucent FR-4 substrate.
- *Selectable 3D Drills*: Include or exclude `Plated Thru-Hole Pads`, `Mounting Holes (NPTH)`, `Castellated Edge Half-Holes`, and `Stitching Vias` directly in the 3D board solid.
- *Linked Reload & Enclosure Fit Check*: Click `Reload .kicad_pcb…` when ECAD updates the board revision; Studio reports added/moved holes and preserved references, invalidates stale enclosure fit results with an amber banner, and lets you click `Re-run fit check` to re-verify clearance against the housing.

![Imported 50 × 35 × 1.6 mm KiCad PCB in Studio showing plated mounting drills and the right-hand KiCad PCB inspector with X-Ray Inner Cu, Reload .kicad_pcb…, Copper Stackup Layers, and Selectable 3D Drills](/shots/studio/modeling/part6-joinery-sealing/stage-03-kicad-pcb-enclosure.jpg)

## 4. Mesh & Additive Printing tools (**Mesh** ribbon)

For the full walkthrough with live screenshots and H.264 video, see [Mesh, reverse engineering & additive lattices](/studio/modeling/mesh-reverse-engineering). Switch to the **Mesh** tab in the Design ribbon for 3D-printing optimization and reverse engineering imported `.stl` / `.obj` scans:

| Command | What it does |
|---|---|
| **Hollow for printing** | Hollows a solid part to a target wall thickness (exact outside kept) with an automatic drain hole into every internal cavity |
| **Fill with a lattice** | Fills a hollowed cavity with a gyroid TPMS lattice mesh body and drain channels to cut weight while keeping stiffness |
| **Split to fit the bed** | Splits an oversized part into printable sections joined by clearance-fitted dowels or plugs |
| **Cell grid** | Generates structured cellular grid infill geometry |
| **Convert mesh to CAD** | Fits exact analytic planes, cylinders, and B-rep surfaces to an imported mesh body for STEP export |
| **Fit section curves** | Slices a mesh body with a plane and fits closed 2D lines, arcs, and circles ready for **Extrude** or **Revolve** |
| **Decimate** | Reduces triangle count on dense imported meshes while preserving sharp feature edges |

## Step-by-step showcase: complete electronics housing

### 1. Hollow the outer housing with Shell

Create a `110 × 70 × 30` mm outer solid and run **Shell** (`Thickness: 3` mm) with the top face open.

![Step 1: Outer 110 × 70 × 30 mm enclosure hollowed with 3 mm Shell leaving the top face open](/shots/studio/modeling/plastic-step1-shell.jpg)

### 2. Add Lip & groove and cooling Vents

Add a raised inner **Lip & groove** rim around the top opening, plus radial floor and linear side **Vent / Grill** cutouts.

![Step 2: Raised inner Lip & Groove rim plus radial floor and linear side cooling vents](/shots/studio/modeling/plastic-step2-lip-vents.jpg)

### 3. Place ribbed PCB Mounting bosses

Place two 4-ribbed **Mounting boss** standoffs with pilot holes and mold draft on the inner floor face.

![Step 3: Two 4-ribbed PCB Mounting Bosses with pilot holes and mold draft placed on the inner shell floor](/shots/studio/modeling/plastic-step3-bosses.jpg)

### 4. Finish with a front cantilever Snap-fit hook

Attach a front cantilever **Snap-fit** latch on the mating wall to complete the injection-molded housing.

![Step 4: Completed injection-molded electronics enclosure with front cantilever Snap-Fit Hook](/shots/studio/modeling/plastic-enclosures.jpg)

## Same enclosure via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "sketch", "id": "enc_sk", "profile": "rectangle", "min": [-55, -35], "max": [55, 35] },
    { "kind": "extrude", "id": "enc_box", "sketch": "enc_sk", "height": 30 },
    { "kind": "shell", "id": "enc_shell", "parent": "enc_box", "thickness": 3, "faces": ["enc_box.top"] },
    { "kind": "vent", "id": "floor_vent", "parent": "enc_shell", "face": "enc_shell.floor", "pattern": "radial", "boundary": "circle", "width": 36, "rimWidth": 2, "sparWidth": 2, "slotWidth": 3, "spokeCount": 6, "x": 0, "y": 0 },
    { "kind": "mounting-boss", "id": "boss_l", "parent": "floor_vent", "face": "enc_shell.floor", "outerDiameter": 10, "holeDiameter": 3.2, "height": 12, "ribCount": 4, "x": -34, "y": -18 },
    { "kind": "mounting-boss", "id": "boss_r", "parent": "boss_l", "face": "enc_shell.floor", "outerDiameter": 10, "holeDiameter": 3.2, "height": 12, "ribCount": 4, "x": 34, "y": 18 }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Cylindrical wrap** refuses with `CAPABILITY` (*place one rectangle inside its +Y first quarter (height = radius)*) | Target was a sketch-extruded cylinder, `-Y` face was picked, or **Height** did not match the cylinder radius | Start from a **Cylinder** primitive, pick its `+Y` wall, keep `0 < U < 0.5` and `0 < V < 1`, and set **Height** equal to the cylinder radius |
| **Vent / Grill** refuses or produces zero slots | **Width** / **Height** is smaller than `2 × Rim width + Slot width` | Increase the vent boundary or reduce **Rim width** and **Spar width** |
| **Mounting boss** clips through outer wall | Boss center is too close to the shelled wall boundary | Shift **Position U** / **Position V** inward by at least `outerDiameter / 2 + wallThickness + 1` mm |
| **O-ring gland** shows empty **O-ring row** dropdown | No O-ring standard catalog JSON is loaded yet | Open **Library** and load an O-ring rows JSON file via **Add an O-ring rows file…** |

## Related guides

- [Fillet, Chamfer, Shell, Draft & Split](/studio/modeling/fillet-chamfer-shell)
- [Sheet metal, CNC joinery & machine elements](/studio/modeling/sheet-metal-gears)
- [Manufacturing: Cost, DFM, Print Prep & CNC CAM](/studio/manufacturing)
