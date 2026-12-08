# Booleans, Patterns, Transform & Direct Face Editing

Combine solids with **Union**, **Subtract**, and **Intersect**; multiply bodies and cuts along lines, circles, grids, regions, and 3D curves; align and mirror parts; and reshape native B-rep faces directly in feature history with **Offset face**, **Transform face**, **Replace face**, and **Delete face**.

<ModelingVideo
  src="/videos/studio/modeling/booleans-patterns-deep-dive.mp4"
  poster="/shots/studio/modeling/part3-deep/stage-01-linear-circular-pattern.jpg"
  caption="Patterns & Direct Face Edit deep dive: Linear pattern (Total span) → Circular pattern with live 3D center puck & 300° spread arc → Transform face (Rotate) ramping a solid top face."
/>

## 1. Booleans & Pattern command reference

| Command | Ribbon / shortcut | Selection precondition | Key HUD options |
|---|---|---|---|
| **Union** / **Subtract** / **Intersect** | **Solid** | 2+ overlapping solid bodies (pick target first, cutter second for **Subtract**) | Combines overlapping solids into a single watertight B-rep |
| **Linear pattern** | **Solid** (<kbd>P</kbd>) | 1 body | **Direction** (`X`, `Y`, `Z`), **Distance mode** (`Spacing`, `Total span`), **Spacing** / **Total span**, **Count**, **Result** (`One body`, `Separate bodies`, or `Join to plate` on a boss), live 3D spacing & count handles |
| **Circular pattern** | **Solid** | 1 body | **Axis** (`Z`, `X`, `Y`), **Count** (`2–36`), **Spread over** (`1°–360°`), **Axis at X** / **Axis at Y**, **Result** (`One body`, `Separate bodies`), live 3D center puck & arc handle |
| **Curve pattern** | <kbd>Space</kbd> palette | 1 body + direct or sketch curve | **Guide curve**, **Spacing mode** (`Count`, `Spacing (mm)`), host-face orientation |
| **Mirror** | **Solid** (<kbd>M</kbd>) | 1 body | Reflect across a coordinate plane or picked flat face with live drag arrow |
| **Duplicate** | **Solid** (<kbd>⌘D</kbd>) | 1 body | Independent body copy with live puck/arrow translation |
| **Linear cut pattern** / **Rectangular cut pattern** / **Fill cut pattern** / **Path cut pattern** | <kbd>Space</kbd> palette | Existing cut feature | Repeats a boolean cut along 1 axis, 2 global axes, a straight XY boundary mask (`≤ 16` vertices), or an open polyline / planar quadratic curve |

![Stage 1: Six-fin heatsink built with Linear pattern (Total span = 48 mm) beside a live Circular pattern preview (6 bosses over 300°) showing the 3D center puck and spread arc handle](/shots/studio/modeling/part3-deep/stage-01-linear-circular-pattern.jpg)

### Body Pattern vs. Feature Cut Pattern

Choose a **Body Pattern** (`Linear pattern`, `Circular pattern`, `Curve pattern`) when multiplying solid bodies or bosses, and choose a **Feature Cut Pattern** when repeating an existing boolean cut or pocket across a host solid without rebuilding the seed solid:

| Feature Cut Pattern | Axis / Guide input | Rules & capabilities |
|---|---|---|
| **Linear cut pattern** (`linear-feature-pattern`) | 1 axis (`X`, `Y`, `Z`), **Spacing**, **Count** | Repeats the picked cut feature cleanly along one global axis |
| **Rectangular cut pattern** (`rectangular-feature-pattern`) | 2 global axes (`Axis 1` / `Axis 2`), **Spacing**, **Count** | Creates a 2D grid of cutouts (e.g. `4 × 2` mounting pockets or ventilation slots) in a single history step |
| **Fill cut pattern** (`fill-feature-pattern`) | Straight world XY boundary mask (`≤ 16` vertices), **Spacing 1/2**, **Count 1/2** | Automatically populates cuts inside the captured polygon mask; original cut stays, reference points falling inside or on holes are skipped, and later sketch edits do not alter the captured mask |
| **Path cut pattern** (`curve-feature-pattern`) | Open polyline or single planar quadratic span | Repeats the cut along a curve path with fixed orientation |

![Rectangular Feature Cut Pattern (4 × 2) repeating a single pocket cutout across a 120 × 64 × 10 mm plate in one history feature](/shots/studio/modeling/part4-datums-direct/stage-04-feature-cut-patterns.jpg)

## 2. Transform & Alignment tools (**Move & Align**)

Open the **Transform** split menu in the **Solid** ribbon to position bodies precisely without breaking feature history:

- **Move**, **Rotate**, and **Scale** — translate, spin, or scale a body about its center with live 3D gizmos or numeric inputs.
- **Align** (<kbd>A</kbd>) and **Distribute** — line up faces/edges/bounds across multiple bodies or space bodies evenly along an axis.
- **Snap Move / Copy** — snap a source face or point directly onto a target face with optional copy mode.
- **Center between faces** — place a body midway between two parallel reference faces.
- **Place on face** — orient and seat a body directly onto a picked planar or curved face.

## 3. Direct Face Editing (**Face tools**)

Use the **Face tools** split menu in the **Solid** ribbon to modify existing solid faces parametrically in history — ideal for quick engineering revisions, clearance adjustments, or imported STEP geometry:

| Command | Selection precondition | Key HUD options & behavior |
|---|---|---|
| **Offset face** | 1+ faces on a solid | Moves planar, cylindrical, or conical faces along their outward/inward normal and re-intersects adjacent walls |
| **Transform face** | 1+ faces on a solid | **Mode** = **Translate** (**Offset X** / **Offset Y** / **Offset Z**), **Rotate** (**Pivot X** / **Pivot Y** / **Pivot Z**, **Axis X** / **Axis Y** / **Axis Z**, **Angle**), or **Normal offset** (**Normal distance**) |
| **Replace face** | 1 source face + reference plane/face | Extends or trims the solid so the source face conforms cleanly to a new target plane |
| **Delete face** | 1+ faces (for example a pocket, fillet, or boss face set) | Removes the picked faces and heals the surrounding faces back into a closed solid |
| **Pivot face** | 1 planar stock face + <kbd>Shift</kbd>-click 1 straight hinge edge | Tilts a rectangular stock or convex polygon wall about its picked edge (`-45°..+45°`) |
| **Remove History** | 1 solid body | Freezes the evaluated B-rep into a standalone `base-feature` for history-free direct edits |

For a full guide to **Pivot face**, **Remove History**, **Boundary fill**, and the **Direct Geometry** NURBS panels, see [Direct Modeling, Pivot Face & History-Free Editing](/studio/modeling/direct-modeling).

![Stage 2: Transform face live preview in Rotate mode tilting a flat top face by 18° around Pivot (-24, 0, 24) and Axis Y into a ramped wedge](/shots/studio/modeling/part3-deep/stage-02-direct-face-transform.jpg)

## Step-by-step showcase: finned heatsink + 6-bolt flanged hub

### 1. Build the seed solids

1. Sketch the heatsink base (`60 × 36` mm) and **Extrude** `6` mm, then sketch one fin (`3 × 34` mm) on its top face and **Extrude** `18` mm as a **New body**.
2. Alongside it, build a Ø62 mm × `8` mm flange disc, a Ø30 mm × `22` mm central hub, and a single Ø6 mm bolt-hole cutter cylinder at radius `22` mm.

![Step 1: Heatsink base with one seed fin on the left and concentric flange plus hub cylinders on the right](/shots/studio/modeling/patterns-step1-base.jpg)

### 2. Pattern the fins and bolt-hole cutters

1. Select the seed fin and run **Linear pattern** (`Count: 7`, `Spacing: 8` mm along `X`).
2. Select the bolt-hole cutter cylinder and run **Circular pattern** (`Axis: Z`, `Count: 6`, `Spread over: 360°`, `Axis at X: 54`, `Axis at Y: 0`).

![Step 2: Seven linearly patterned heatsink fins on the left and six circular-patterned bolt-hole cutter tools around the flange hub on the right](/shots/studio/modeling/patterns-step2-patterns.jpg)

### 3. Combine with Union & Subtract, then drill the center bore

1. **Union** the heatsink base with the 7 patterned fins into one monolithic heatsink solid.
2. **Union** the flange disc and central hub, then **Subtract** the 6 circular-patterned bolt-hole cutters and bore a Ø14 mm through-hole down the hub axis.

![Step 3: Completed monolithic 7-fin heatsink and 6-bolt flanged hub with center bore](/shots/studio/modeling/booleans-patterns.jpg)

## Same two-part showcase via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "sketch", "id": "hb_sk", "profile": "rectangle", "min": [-70, -18], "max": [-10, 18] },
    { "kind": "extrude", "id": "hb", "sketch": "hb_sk", "height": 6 },
    { "kind": "sketch", "id": "fin_sk", "profile": "rectangle", "min": [-66, -17], "max": [-63, 17], "plane": { "origin": [0, 0, 6], "normal": [0, 0, 1], "xAxis": [1, 0, 0] } },
    { "kind": "extrude", "id": "fin0", "sketch": "fin_sk", "height": 18 },
    { "kind": "linear-pattern", "id": "fins", "target": "fin0", "axis": "x", "count": 7, "spacing": 8 },
    { "kind": "union", "id": "heatsink", "a": "hb", "b": "fins" },
    { "kind": "sketch", "id": "fl_sk", "profile": "circle", "center": [54, 0], "radius": 31 },
    { "kind": "extrude", "id": "flange", "sketch": "fl_sk", "height": 8 },
    { "kind": "sketch", "id": "hub_sk", "profile": "circle", "center": [54, 0], "radius": 15, "plane": { "origin": [0, 0, 8], "normal": [0, 0, 1], "xAxis": [1, 0, 0] } },
    { "kind": "extrude", "id": "hub", "sketch": "hub_sk", "height": 14 },
    { "kind": "union", "id": "flange_hub", "a": "flange", "b": "hub" },
    { "kind": "sketch", "id": "bolt_sk", "profile": "circle", "center": [76, 0], "radius": 3 },
    { "kind": "extrude", "id": "bolt0", "sketch": "bolt_sk", "height": 12 },
    { "kind": "circular-pattern", "id": "bolts", "target": "bolt0", "axis": "z", "center": [54, 0], "count": 6, "angle": 360 },
    { "kind": "subtract", "id": "hub_bolted", "a": "flange_hub", "b": "bolts" }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Union** refuses with disjoint bodies | The two picked bodies do not touch or overlap | Overlap by `≥ 0.01` mm (or seat one sketch directly on the target face) before combining |
| **Subtract** removes the wrong body | Cutter and target were picked in reverse order | Click the base body first, then <kbd>Shift</kbd>-click the cutter tool second |
| **Transform face** refuses on large rotation angles | The rotated plane crosses an adjacent face edge and inverts a side wall | Reduce **Angle** or move **Pivot X** / **Pivot Y** / **Pivot Z** to the edge you want to hinge about |
| **Delete face** cannot heal the gap | Surrounding faces do not intersect cleanly to close the void | Select all faces of the feature together (for example every wall of a slot or fillet chain) |

## Next playbook

Continue to [Loft, Sweep & Pipe](/studio/modeling/loft-sweep-pipe).
