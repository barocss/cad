# Sheet metal, CNC joinery & machine elements

Author bend-compensated sheet-metal enclosures with **Sheet plate**, **Sheet profile**, **Flange**, **Path flange**, **Corner relief**, **Bead**, **Perforate**, and custom bend tables; generate flat-pack **Tab & slot**, **Finger joint**, and **Dogbone** joinery; and generate exact involute gears, pulleys, shafts, bearings, threads, and fasteners from the **Parts** ribbon.

<ModelingVideo
  src="/videos/studio/modeling/sheet-metal-gears-deep-dive.mp4"
  poster="/shots/studio/modeling/part3-deep/stage-03-sheet-profile-flange.jpg"
  caption="Sheet & Parts deep dive: Sheet profile U-channel → partial-width Flange with Obround bend relief & live 3D length/angle handles → Spur gear & Bevel gear in the Parts tab."
/>

## 1. Sheet ribbon command reference

Switch to the **Sheet** tab in the Design ribbon for sheet-metal fabrication and CNC flat-pack joinery:

| Command | Selection precondition | Key HUD fields & options |
|---|---|---|
| **Sheet plate** | 1 finished sketch | **Thickness**, **Bend radius (inner)**, **K-factor (0.5: estimate)**, **Side** (`Along the normal`, `Against it`) |
| **Sheet profile** | Nothing (creates a bent bracket directly) | **Shape** (`L bracket`, `U channel`, `Z`, `Hat`), **Base (outside)**, **Leg (outside)**, **Lip** (Z/Hat), **Bend angle** (L), **Width (along Y)**, **Thickness**, **Bend radius (inner)**, **K-factor (0.5: estimate)** |
| **Flange** | 1 straight edge on a sheet-metal body | **Length**, **Angle** (`1°–179°`), **Position** (`Material inside`, `Material outside`, `Bend outside`), **Length to** (`Outer sharp`, `Inner sharp`, `From the bend`), **Bend radius (0: the sheet’s)**, **Offset at start** / **Offset at end**, **Relief** (`Rectangular`, `Obround`, `None`), **Corner overlap** (`None`, `Butt`, `Partial overlap`, `Full overlap`), live 3D length & angle arc handles |
| **Path flange** | Open or closed contour edge chain | **Flange height**, **Bend angle**, **Position** |
| **Corner relief** | Corner edge of a sheet-metal body | **Shape** (`Square`, `Round`), **Size (default R + T)** |
| **Bead** | Planar sheet face | Stiffening rib/bead embossed into sheet metal |
| **Perforate** | Planar sheet face | Punches structured cooling/lightening hole arrays while respecting bend margins |
| **Tab & slot** / **Finger joint** / **Dogbone** | Intersecting plate edges or inside CNC corners | Automated flat-pack tabs/slots, interlocking finger joints, and corner dogbone overcuts for circular endmills |

::: tip Custom shop bend tables & flat-pattern export
Select any sheet-metal body in the Browser tree to inspect its **K** factor in the right inspector, load a JSON shop bend table via **Bend table…**, and generate 1:1 flat-pattern DXF cutouts with bend-line callouts in the **Draw** workspace.
:::

![Stage 1: Sheet profile U-channel with a partial-width Flange preview (6 mm start/end offsets, Obround bend relief) showing live 3D bend-angle arc and flange-length arrow handles](/shots/studio/modeling/part3-deep/stage-03-sheet-profile-flange.jpg)

### Sheet forming (`Path flange`, `Bead`, `Perforate`, `Corner relief`) & CNC joinery

Beyond straight edge flanges, the **Sheet** ribbon's *Bend*, *Form*, and *Joinery* groups cover curved rims, stiffeners, cooling perforations, and flat-pack CNC / laser-cut plate joints:

| Command | Selection precondition | Exact HUD controls & fabrication rules |
|---|---|---|
| **Path flange** | Connected straight + tangent-arc sheet edges (or a finished sketch path for a standalone rim) | **Flange height**, **Bend angle** (`1°–179°`), **Position (attached)**, **Length to**, **Direction** (`Up (normal)`, `Down (reverse)`), plus standalone **Base width (standalone)**, **Thickness (standalone)**, **Bend radius (0: sheet default)**, **K-factor (standalone)**, **Side (standalone)** |
| **Bead** | 1 planar sheet skin face (+ optional sketch path; defaults to a centered stiffener) | **Width**, **Depth**, **Draft angle** (`0°–45°`), **Fillet radius**, **End condition** (`Rounded`, `Lance`, `Flat`), **Direction** (`Up (outward)`, `Down (inward)`) |
| **Perforate** | 1 planar sheet skin face (+ optional closed boundary sketch) | **Pattern** (`Hexagonal`, `Round`, `Square`, `Slotted`), **Hole size**, **Slot length** (slotted), **Pitch**, **Margin**, **Bend clearance**, **Angle** (`-180°..180°`) |
| **Corner relief** | Corner edge where two bend flanges meet | **Shape** (`Square`, `Round`), **Size (default R + T)** |
| **Tab & Slot** | 1 straight edge on plate A + 1 planar mating face on plate B (different bodies) | **Tab length**, **Tab height**, **Spacing by** (`Count` / `Pitch`), **Tab count** or **Pitch**, **Edge offset**, **Slot clearance** (default `0.1` mm), **Slot type** (`Through` / `Blind`), **Slot depth** |
| **Finger Joint** | 2 intersecting planar plates | **Sizing** (`Finger count` / `Finger width`), **Finger count** or **Finger width**, **Kerf clearance** (default `0.1` mm), **Plate A starts** (`Tab` / `Slot`) |
| **CNC Dogbone** | Concave pocket/slot corner edges or pocket faces on one body | **Bit diameter** (router endmill Ø), **Style** (`Classic dogbone`, `T-bone`, `Minimal`), **Flush wall** (`Longer wall` / `Adjacent wall` when `T-bone`) |

![Sheet forming and CNC joinery in the Sheet ribbon: a Sheet plate with a 90° Flange, rounded stiffening Bead, and hexagonal Perforate row alongside interlocking Finger Joint plates and a rectangular pocket with Classic dogbone CNC corner reliefs](/shots/studio/modeling/part6-joinery-sealing/stage-01-sheet-cnc-joinery.jpg)

## 2. Parts ribbon command reference (Machine Elements & Drives)

Switch to the **Parts** tab in the Design ribbon for parametric mechanical components organized into three split menus plus four direct tools:

| Split / tool | Commands included | Key parameters & notes |
|---|---|---|
| **Gears** | **Spur gear**, **Internal gear**, **Bevel gear**, **Gear mesh**, **Gear rack** | Involute **Module (heel)** / module, **Teeth**, **Mate's teeth**, **Shaft angle Σ**, **Face width**, **Bore**, **Spiral angle β** |
| **Belt & Chain** | **Sprocket**, **Pulley**, **Belt or chain** | **Belt row** (timing, V-belt, flat belt), **Grooves (teeth)**, **Datum Ø** / **Face Ø**, **Crown height (0: flat)**, **Second sprocket** link-distance snap |
| **Shafts & Keys** | **Shaft**, **Key**, **Keyway**, **Coupling**, **Retaining ring** | Stepped shafts, DIN/ISO keys & keyways, couplings, and circlip grooves |
| **Bearing** / **Fastener** / **Pin** / **Mount** | Direct buttons in **Parts** | Catalog bearings, hex/socket fasteners, dowel pins, and NEMA/bracket mounts; add custom JSON rows in **Library** |
| **Thread** | **Solid** ribbon (`face-thread`) | Cuts a modelled right- or left-hand ISO metric thread directly onto a picked shaft or tap-drill hole cylinder, with automatic shoulder relief grooves |

![Stage 2: Spur gear (m=2, z=20) alongside a live Bevel gear preview in the Parts tab showing Module (heel), Teeth, Mate's teeth, Shaft angle Σ, Face width, Bore, and Spiral angle β](/shots/studio/modeling/part3-deep/stage-04-parts-bevel-spur-gear.jpg)

### Advanced mechanical primitives & context-adaptive gear meshing

<ModelingVideo
  src="/videos/studio/modeling/mechanical-primitives-deep-dive.mp4"
  poster="/shots/studio/modeling/primitives-deep/stage-04-context-gear-mesh-rack.jpg"
  caption="Mechanical primitives & context-adaptive Parts walkthrough: Worm gear pair → Compression Spring → Cycloidal Roller Cam → Spur gear auto-coupled to Meshing gear and Gear rack."
/>

| Command | Key HUD fields & context behavior |
|---|---|
| **Worm gear pair** | **Axial module**, **Starts** (`1–4`), **Worm reference Ø**, **Hand** (`Right`, `Left`), **Wheel** (`Cylindrical (helical gear)`, `Throated (enveloping; ZA worm)`), **Worm form** (`ZI (involute helicoid)`, `ZA (straight axial sides)`), **Wheel teeth**, **Wheel face width**, **Wheel bore**, **Worm bore** |
| **Spring** | **Type** (`Compression`, `Extension`, `Torsion`), **Wire Ø**, **Mean coil Ø**, **Active coils**, **Pitch**, **Ends** (`Closed and ground`, `Closed`, `Open`), **Hooks** (`Machine loops`, `Crossover`), **Initial tension (N, yours)**, **Start leg** / **End leg** (torsion), **Hand**, **Shear modulus G (MPa)** / **Young's modulus E (MPa)**, **Working load (N)** / **Working moment (N·mm)** |
| **Cam** | **Follower** (`Roller`, `Flat face`), **Motion** (`Translating`, `Oscillating`), **Base circle radius**, **Roller radius**, **Offset** / **Pivot distance** / **Arm length**, **Lift (mm; swing ° when oscillating)**, **Rise angle**, **Rise law** (`Cycloidal`, `3-4-5 polynomial`, `Modified trapezoid`, `Harmonic`), **Dwell after the rise**, **Return angle**, **Return law**, **Thickness**, **Bore Ø (0: none)** |
| **Meshing gear** | Adapts automatically to the selected gear: next to a **Spur gear** at exact center distance, inside an **Internal gear** as a pinion, or sharing the apex and shaft angle of a **Bevel gear** (with **Direction** and **Bore**) |
| **Gear rack** | Standalone: asks for **Module**, **Teeth**, **Face width**, **Height**, and position; with a gear selected: drops **Module** and position and asks only for **Teeth**, **Height**, and **Direction**, meshing directly beneath the selected gear |

![Live Cam preview in the Parts tab showing Roller follower, Translating motion, Cycloidal rise/return laws, and live 3D drag puck and radius handle](/shots/studio/modeling/primitives-deep/stage-03-mech-worm-spring-cam.jpg)

![Context-adaptive Gear rack preview coupled directly under a selected Spur gear (m=2, z=18) alongside its Meshing gear (z=24), showing reduced Teeth / Height / Direction HUD](/shots/studio/modeling/primitives-deep/stage-04-context-gear-mesh-rack.jpg)

## Step-by-step showcase: perforated U-tray + meshing gears + spring

### 1. Start a sheet-metal base plate

1. Sketch a `70 × 56` mm rectangle on XY (`min: [-80, -28]`, `max: [-10, 28]`) and finish the sketch.
2. Switch to the **Sheet** tab, select the sketch, and click **Sheet plate** with **Thickness** = `1.5` mm, **Bend radius (inner)** = `2.0` mm, and **K-factor (0.5: estimate)** = `0.42`.

![Step 1: Flat 70 × 56 × 1.5 mm Sheet plate ready for edge flanges in the Sheet ribbon tab](/shots/studio/modeling/sheet-gears-step1-plate.jpg)

### 2. Bend 90° flanges and punch hex perforations

1. Pick the front and back outer edges and run **Flange** (`Length: 20` mm, `Angle: 90°`).
2. Select the base face and run **Perforate** to punch a hexagonal cooling array respecting the bend-zone setback margin.

![Step 2: U-channel sheet metal tray with two 90° edge flanges and hex cooling perforations respecting bend margins](/shots/studio/modeling/sheet-gears-step2-flanges.jpg)

### 3. Add a meshing gear pair and helical spring

1. Switch to the **Parts** tab and insert a **Spur gear** (`m = 2`, `z = 16`) meshing with an **Internal gear** (`m = 2`, `z = 36`, offset by `20` mm = `m · (z_ring − z_sun) / 2`).
2. Insert a helical compression spring (`wire: 2.2` mm, `diameter: 22` mm, `activeCoils: 6`, `freeLength: 38` mm).

![Step 3: Complete showcase of perforated sheet-metal U-tray, meshing m=2 spur and internal ring gears, and helical compression spring in the Parts tab](/shots/studio/modeling/sheet-metal-gears.jpg)

## Same multi-part showcase via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "sketch", "id": "plate_sk", "profile": "rectangle", "min": [-80, -28], "max": [-10, 28] },
    { "kind": "sheet-plate", "id": "tray", "sketch": "plate_sk", "thickness": 1.5, "bendRadius": 2.0, "kFactor": 0.42 },
    { "kind": "gear", "id": "sun", "module": 2, "teeth": 16, "faceWidth": 12, "center": [24, 0], "generator": "spur-gear@1" },
    { "kind": "internal-gear", "id": "ring", "module": 2, "teeth": 36, "faceWidth": 12, "rim": 86, "center": [44, 0], "generator": "internal-gear@1" },
    { "kind": "spring", "id": "coil", "wire": 2.2, "diameter": 22, "activeCoils": 6, "freeLength": 38, "hand": "right", "center": [108, 0], "generator": "spring@0" }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Flange** is unavailable after picking a face | **Flange** requires a straight thickness edge, not a planar face | Click a straight edge along the outer rim of the sheet plate or existing flange leg |
| **Flange** relief fields are hidden | Relief options only apply to partial-width flanges inset from the edge ends | Enter a non-zero **Offset at start** or **Offset at end** to reveal **Relief**, **Relief width (0: T, estimate)**, and **Relief depth (0: T, estimate)** |
| **Perforate** skips holes near bends | Holes would fall inside the bend deformation zone | Reduce the perforation boundary or keep a margin of at least `2 × T + R` from every bend line |
| Meshing gears interfere at teeth | Center distance does not match `m · (z1 + z2) / 2` (external) or `m · (z2 − z1) / 2` (internal) | Match the exact pitch-circle center distance or use **Gear mesh** to auto-position the mating gear |

## Related guides

- [Plastic enclosures, reliefs, wraps & additive mesh tools](/studio/modeling/plastic-enclosures)
- [2D Drawings & flat-pattern DXF export](/studio/drawings)
- [Assemblies & gear-ratio mates](/studio/assemblies)
