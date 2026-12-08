# Mechanical Parts, Shafts, Bearings & Drives

Generate precision machine elements directly from the **Parts** ribbon without modeling teeth, grooves, or keyseats from scratch. BaroCSS CAD keeps every purchased or machined standard part traceable to explicit engineering rows (never silent hidden assumptions), and automatically couples mating gears, belts, shafts, bearings, and retaining rings.

<ModelingVideo
  src="/videos/studio/modeling/mechanical-parts-deep-dive.mp4"
  poster="/shots/studio/modeling/part5-mesh-parts/stage-03-shaft-bearing-stack.jpg"
  caption="Parts ribbon deep dive: Coaxial Shaft–Bearing Stack (stepped shaft, dual 6204 bearings, bore housing & snap ring) followed by a dual-groove SPZ V-belt pulley drive and DIN 740 jaw coupling."
/>

## 1. Shafts, Keys, Bearings & Retaining Rings (**Parts**)

Build complete coaxial drivetrain stacks with concentric shoulders, keyseats, circlip grooves, and rolling bearings:

| Command | Ribbon location | Key inputs & behavior |
|---|---|---|
| **Shaft** (`shaft`) | **Parts** → **Shafts & Keys** | Multi-stepped concentric shaft along Z with diameter/length per step, shoulder chamfers/fillets, optional keyseats, retaining-ring grooves, and cross-holes |
| **Key** (`key`) | **Parts** → **Shafts & Keys** | Parallel or feather key sized to a shaft keyseat (supports ISO 286 width **Fit class**) |
| **Keyway** (`keyway`) | **Parts** → **Shafts & Keys** | Cuts a matching broached hub keyway on a bore face sized to the shaft/key width |
| **Coupling** (`coupling`) | **Parts** → **Shafts & Keys** | Shaft coupling generated from a loaded coupling row (`bore` pair, `outside` Ø, `length`, `rotation`) |
| **Retaining ring** (`retaining-ring`) | **Parts** → **Shafts & Keys** | External or internal circlip / snap ring seated directly into a shaft or housing groove |
| **Bearing** (`bearing`) | **Parts** (direct) | Deep-groove ball or roller bearing mounted cleanly onto a chosen shaft step (`against` shoulder start or end) using rows loaded in **Library** — automatically matches the first loaded bearing row and shaft step whose bore and shoulder limits (`daMin..daMax`) fit |

![Coaxial Shaft–Bearing Stack with stepped shaft, dual 6204 bearings, bore housing, and retaining ring in the Parts ribbon](/shots/studio/modeling/part5-mesh-parts/stage-03-shaft-bearing-stack.jpg)

## 2. Belt & Chain Drives (**Parts** → **Belt & Chain**)

Load your shop's chain, timing-belt, V-belt, or flat-belt profile rows in **Library** (see [Shop rows](/studio/rows)), then drop wheels and automatically wrap the coupled belt or chain around them:

| Command | Supported drive row kinds | Key inputs & behavior |
|---|---|---|
| **Pulley** (`pulley`) | `timing-belt`, `v-belt`, `flat-belt` | Generates toothed timing pulleys (`teeth`), multi-groove V-belt sheaves (`diameter`, `grooves`), or crowned flat-belt pulleys (`diameter`, `width`, `crown`, `bore`) |
| **Sprocket** (`sprocket`) | `chain` | Roller-chain sprocket (`teeth`, `tip`, `width`, optional hub `seat` and `bore`) |
| **Belt or chain** (`belt-drive`) | `timing-belt`, `v-belt`, `flat-belt`, `chain` | Select 2 matching **Pulley** or **Sprocket** bodies — automatically computes center distance, tangent wrap geometry, and chain link rounding (`whole` / `even`) |

![Two multi-groove SPZ V-belt pulleys connected by an automatic tangent Belt or chain wrap beside a DIN 740 jaw Coupling](/shots/studio/modeling/part5-mesh-parts/stage-04-pulley-belt-drive.jpg)

### Same V-belt pulley drive & coupling via Shop Rows + features

Every drive row cites its standard or datasheet explicitly (`source` or `estimate: true`) — no hidden catalogue guesses:

```json
{
  "drives": {
    "version": 1,
    "rows": [
      { "kind": "v-belt", "id": "spz", "angle": 34, "datumWidth": 8.5, "aboveDatum": 2.0, "belowDatum": 9.0, "spacing": 12, "edge": 8, "thickness": 8, "source": "ISO 4184 SPZ" },
      { "kind": "coupling", "id": "jaw-40", "bore": [12, 16], "outside": 36, "length": 44, "source": "DIN 740 Jaw" }
    ]
  },
  "nodes": [
    { "kind": "pulley", "row": "spz", "diameter": 56, "grooves": 2, "bore": 14, "center": [-55, 0], "generator": "pulley@0" },
    { "kind": "pulley", "row": "spz", "diameter": 86, "grooves": 2, "bore": 20, "center": [55, 0], "generator": "pulley@0" },
    { "kind": "belt", "row": "spz", "wheels": [0, 1], "generator": "belt@0" },
    { "kind": "coupling", "row": "jaw-40", "center": [-55, -72], "generator": "coupling@0" }
  ]
}
```

## 3. Standard Hardware, Mounts, Springs, Cams & Helical Threads

| Command | Ribbon location | What it creates |
|---|---|---|
| **Fastener** (`fastener`) | **Parts** | Standard hex/socket head bolts, nuts, and washers tracked automatically as purchased items in [BOM and quotes](/studio/bom) |
| **Dowel pin** (`pin`) | **Parts** | Precision alignment dowel pin seated in a cross hole of a selected **Shaft** (edit the shaft to add a cross hole first if dimmed) |
| **Mount** (`mount`) | **Parts** | Parametric motor/sensor mounting pattern or bracket interface (e.g. NEMA bolt circles & pilot bosses); supports 1-click `Load sample mounts` from the `Lib` notice or **Library** |
| **Spring** (`spring`) & **Cam** (`cam`) | **Parts** | Exact helical coil spring and dwell/lift cam profiles (see [Sheet metal & machine elements](/studio/modeling/sheet-metal-gears)) |
| **Gears** (`gear`, `gear-mesh`, `gear-rack`, `internal-gear`, `bevel-gear`, `worm-pair`) | **Parts** → **Gears** | Full involute gear family with automatic pitch-circle meshing and coupled racks (see [Sheet metal & machine elements](/studio/modeling/sheet-metal-gears)) |
| **Smooth screw** (`smooth-screw`) | **Solid** primitives | Single-sketch helical screw / auger solid swept with smooth twist |
| **Thread** (`face-thread`) | **Solid** | Exact ISO 68-1 helical B-spline thread on external shafts (with `Relief groove`) or internal holes (with `Clearance on a bolt`) |

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Bearing** / **Pulley** / **Sprocket** reports missing row | No matching row is loaded in the document's shop rows | Open **Library** in the top bar and load your bearing or drive rows (see [Shop rows](/studio/rows)) |
| **Belt or chain** disabled | Fewer than 2 compatible wheels selected, or wheels use different drive rows | <kbd>Shift</kbd>-click 2 **Pulley** or 2 **Sprocket** bodies sharing the same drive row ID |
| **Keyway** disabled | Selected face is not a cylindrical bore | Pick the inner cylindrical bore face of the mating hub first |

## Related guides

- [Sheet metal, CNC joinery & gears](/studio/modeling/sheet-metal-gears)
- [Construction datums, smart selection & ISO fits](/studio/modeling/construction-datums)
- [Shop rows](/studio/rows) and [BOM and quotes](/studio/bom)
