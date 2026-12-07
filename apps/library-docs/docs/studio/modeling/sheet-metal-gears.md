# Sheet metal & machine elements

Design bendable sheet-metal trays with flat-pattern DXF export in the **Sheet** ribbon tab, and generate involute **Spur gear**s, internal ring gears, bevel gears, and helical springs in the **Parts** ribbon tab.

<ModelingVideo
  src="/videos/studio/modeling/sheet-metal-gears-walkthrough.mp4"
  poster="/shots/studio/modeling/sheet-metal-gears.jpg"
  caption="Sheet metal & machine elements walkthrough: 1.5 mm Sheet plate → 90° Flanges & hex Perforate → meshing Spur + Internal gears & helical spring."
/>

## When to use these tools

- Use **Sheet plate**, **Flange**, **Path flange**, **Bead**, **Perforate**, and **Corner relief** whenever a part will be laser-cut and press-brake bent — every bend tracks thickness, inner bend radius, and K-factor so **Show the flat pattern** and **Export flat DXF** produce shop-ready blanks.
- Use **Spur gear**, internal ring gear, bevel gear, helical spring, **Shaft**, and **Bearing** in the **Parts** tab instead of sketching tooth profiles by hand — the kernel generates exact involute flanks with center-distance meshing checks.

## Selection preconditions

| Command | Ribbon tab | Select before clicking | Notes |
|---|---|---|---|
| **Sheet plate** | **Sheet** | 1 closed sketch | Sets shared thickness, inner bend radius, and K-factor (or bend table) |
| **Flange** | **Sheet** | 1+ straight sheet edges | Drag length/angle handles directly on the viewport edge |
| **Corner relief** | **Sheet** | 1 bend corner edge | Cuts square or round tear relief before bending |
| **Perforate** | **Sheet** | 1 planar sheet face (or closed boundary sketch) | Punches hex, round, square, or slotted vent arrays respecting bend margins |
| **Bead** | **Sheet** | 1 planar sheet face + path | Forms stiffening rib along a path |
| **Spur gear** / internal gear / bevel gear / spring | **Parts** | Nothing required | Parametric module, teeth, face width, bore, and center coordinates |

## Step-by-step in Studio

### 1. Start a sheet-metal base plate

1. Sketch a `70 × 56` mm rectangle on XY and click **Finish sketch**.
2. Switch to the **Sheet** ribbon tab, select the sketch, and click **Sheet plate**.
3. Set thickness to `1.5` mm, inner bend radius to `2` mm, and K-factor to `0.5` (or bind your shop's bend table rows), then click **Apply**.

![Step 1: Flat 70 × 56 × 1.5 mm Sheet plate ready for edge flanges in the Sheet ribbon tab](/shots/studio/modeling/sheet-gears-step1-plate.jpg)

### 2. Bend 90° flanges and punch hex perforations

1. Click the front top edge (`n1.side0|n1.top`), click **Flange**, set length to `24` mm and angle to `90°`, and click **Apply**.
2. Repeat on the opposite top edge (`n1.side2|n1.top`) to form a U-channel tray.
3. Click the flat floor face (`n1.top`), click **Perforate**, choose `hex` pattern with hole size `5` mm, pitch `8.5` mm, margin `10` mm, and bend margin `6` mm, and click **Apply**.
4. Select the sheet body to inspect its **Flat pattern** dimensions in the Inspector, click **Show the flat pattern** to preview bend centerlines, or click **Export flat DXF** for laser/waterjet cutting.

![Step 2: U-channel sheet metal tray with two 90° edge flanges and hex cooling perforations respecting bend margins](/shots/studio/modeling/sheet-gears-step2-flanges.jpg)

### 3. Add a meshing planetary gear pair and helical spring

1. Switch to the **Parts** ribbon tab.
2. Insert a **Spur gear** sun (`module = 2`, `teeth = 18`, `faceWidth = 10`, `bore = 10`) at center `(30, 0)`.
3. Insert a concentric internal ring gear (`module = 2`, `teeth = 48`, `faceWidth = 10`, `rim = 112`) at the same center `(30, 0)` — pitch diameters are `36 mm` and `96 mm`, leaving an exact `30 mm` annulus for `15`-tooth planet gears (`(48 − 18) / 2 = 15`).
4. Add a helical compression spring (`wire = 2.2`, `diameter = 20`, `activeCoils = 6`, `freeLength = 42`) beside the gearset at `(108, 0)`.

![Step 3: Complete showcase of perforated sheet-metal U-tray, meshing m=2 spur and internal ring gears, and helical compression spring in the Parts tab](/shots/studio/modeling/sheet-metal-gears.jpg)

## Same multi-part showcase via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "sketch", "id": "sh_sk", "profile": "rectangle", "min": [-115, -28], "max": [-45, 28] },
    { "kind": "sheet-base", "id": "plate", "sketch": "sh_sk", "thickness": 1.5, "bendRadius": 2, "kFactor": 0.5 },
    { "kind": "sheet-flange", "id": "flange_l", "parent": "plate", "edges": ["n1.side0|n1.top"], "length": 24, "angleDegrees": 90 },
    { "kind": "sheet-flange", "id": "flange_r", "parent": "flange_l", "edges": ["n1.side2|n1.top"], "length": 24, "angleDegrees": 90 },
    {
      "kind": "sheet-perforate", "id": "perf", "parent": "flange_r", "face": "n1.top",
      "pattern": "hex", "holeSize": 5, "pitch": 8.5, "margin": 10, "bendMargin": 6
    },
    { "kind": "gear", "id": "sun_gear", "module": 2, "teeth": 18, "width": 10, "bore": 10, "center": [30, 0] },
    { "kind": "internal-gear", "id": "ring_gear", "module": 2, "teeth": 48, "width": 10, "rim": 112, "center": [30, 0] },
    { "kind": "spring", "id": "coil_spring", "wire": 2.2, "diameter": 20, "activeCoils": 6, "freeLength": 42, "center": [108, 0] }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Flange** is disabled on a box | The body is a regular extruded solid, not a sheet-metal body | Start from **Sheet plate** (not **Box** or **Extrude**) so the body carries sheet rules |
| Internal gear refused under 34 teeth | Unshifted internal gear tip falls inside its base circle | Increase tooth count (`≥ 34`) or add the positive profile shift `profileShift` suggested by the refusal |
| `internal-gear@1` asks for `cutter` | Shaper-cut generator requires pinion-cutter teeth `{ teeth }` | Supply `cutter: { teeth: 24 }` or omit `generator` (MCP defaults to schematic `internal-gear@0`) |
| **Perforate** cuts zero holes | `margin` + `bendMargin` leaves less space than `holeSize` | Reduce `margin` / `bendMargin` or shrink `holeSize` / `pitch` |

## Related guides

- [Modeling workflow hub](/studio/modeling)
- [Part features reference](/studio/features)
- [Shop rows (bend tables, fasteners & mounts)](/studio/rows)
- [Threads, gears and springs (kernel math)](/how/threads-gears)
