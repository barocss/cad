# Plastic enclosures & CNC joinery

Build production-ready injection-molded housings and flat-pack CNC joinery in minutes using the **Plastic** ribbon tab: **Shell**, **Lip & Groove**, **Mounting Boss**, **Snap-Fit Hook**, **Vent / Grill**, **Rib**, and CNC joinery (**Dogbone**, tab-and-slot, finger joints).

<ModelingVideo
  src="/videos/studio/modeling/plastic-enclosures-walkthrough.mp4"
  poster="/shots/studio/modeling/plastic-enclosures.jpg"
  caption="Plastic enclosure build sequence: 3 mm Shell → Lip & Groove + radial/linear cooling vents → ribbed Mounting Bosses → Snap-Fit Hook."
/>

## Recommended enclosure modeling order

Building an enclosure in this order keeps every face reference stable and ensures draft/clearances propagate cleanly:

1. **Outer envelope**: Start with a **Box** or extruded rounded profile (plus outer **Draft** / corner **Fillet** if desired).
2. **Shell**: Pick the open mating face (`top`) and hollow to uniform nominal wall thickness (`2.4–3.0 mm` typical).
3. **Lip & Groove**: Pick the open rim face to add an interlocking stepped **Lip (raised)** on one half and a **Groove (recessed)** with clearance on the mating lid.
4. **Vent / Grill**: Cut cooling slot arrays into the inner floor or outer side walls before placing bosses nearby so airflow clearance is obvious.
5. **Mounting Boss** & **Rib**: Pick the inner floor face (`n2.floor`) to add screw standoffs with pilot holes, mold draft, and radial stiffening ribs.
6. **Snap-Fit Hook**: Pick the top rim or inner floor to place tapered cantilever latches facing the mating catch.

## Selection preconditions

Switch to the **Plastic** domain sub-tab in the Design ribbon to access all enclosure tools in one row:

| Command | Select before clicking | Key HUD parameters |
|---|---|---|
| **Shell** | 1+ faces to open | **Thickness** |
| **Lip & Groove** | 1 flat open rim face of a shelled body | **Type** (**Lip (raised)** / **Groove (recessed)**), **Side** (**Inner wall** / **Outer wall**), **Lip height**, **Lip thickness**, **Clearance** |
| **Mounting Boss** | 1 flat floor/wall face | **Outer Ø**, **Height**, **Pilot hole Ø**, **Hole depth**, **Draft angle**, **Radial ribs**, **Rib thickness**, **Rib height**, **Rib length**, **Centre U** / **Centre V** |
| **Snap-Fit Hook** | 1 flat rim or floor face | **Beam length**, **Width**, **Base thickness**, **Tip thickness**, **Hook undercut**, **Entry angle**, **Retention angle**, **Hook direction** |
| **Vent / Grill** | 1 flat wall face (or closed boundary sketch) | **Pattern** (**Linear slots** / **Honeycomb** / **Radial rings**), **Boundary** (**Rectangle** / **Circle**), **Width**, **Height**, slot/spar/rim widths |
| **Rib** | 1 flat face or parent body | **Min** / **Max** bounds or attached profile |

## Step-by-step in Studio: complete electronics housing

1. Create and shell the housing:
   - Press <kbd>B</kbd> (**Box**), set `110 × 70 × 30` mm centered at `(-55, -35, 0)`, and click **Apply**.
   - Click the top face, switch to **Shell**, set **Thickness** = `3` mm, and click **Apply**.

![Step 1: Outer 110 × 70 × 30 mm enclosure hollowed with 3 mm Shell leaving the top face open](/shots/studio/modeling/plastic-step1-shell.jpg)
2. Add the mating lip:
   - Switch to the **Plastic** ribbon tab.
   - Click the flat top rim face (`n1.top`), click **Lip & Groove**, choose **Lip (raised)** on **Inner wall**, set **Lip height** = `2.5` mm, **Lip thickness** = `1.5` mm, **Clearance** = `0.15` mm, and click **Apply**.
3. Cut cooling vents:
   - Click the inner floor face (`n2.floor`), click **Vent / Grill**, choose **Radial rings** with **Boundary** = **Circle**, **Diameter** = `30` mm, 6 spokes, and click **Apply**.
   - Click the right side wall (`n1.side1`), click **Vent / Grill**, choose **Linear slots** inside a `40 × 14` mm **Rectangle**, and click **Apply**.

![Step 2: Raised inner Lip & Groove rim plus radial floor and linear side cooling vents](/shots/studio/modeling/plastic-step2-lip-vents.jpg)
4. Place two ribbed PCB mounting bosses:
   - Click the inner floor face (`n2.floor`), click **Mounting Boss**.
   - Set **Outer Ø** = `10` mm, **Height** = `16` mm, **Pilot hole Ø** = `3.5` mm, **Hole depth** = `12` mm, **Draft angle** = `1.5°`, **Radial ribs** = `4` (`1.6` mm thick, `10` mm tall, `5` mm long), place at `(-38, -20)` and `(38, 20)`, and click **Apply**.

![Step 3: Two 4-ribbed PCB Mounting Bosses with pilot holes and mold draft placed on the inner shell floor](/shots/studio/modeling/plastic-step3-bosses.jpg)
5. Add a cantilever snap-fit hook:
   - Click the top rim face (`n1.top`), click **Snap-Fit Hook**.
   - Set **Beam length** = `10` mm, **Width** = `10` mm, **Base thickness** = `2.2` mm, **Tip thickness** = `1.3` mm, **Hook undercut** = `1.4` mm, **Entry angle** = `30°`, **Retention angle** = `85°`, and click **Apply**.

![Step 4: Completed injection-molded electronics enclosure with front cantilever Snap-Fit Hook](/shots/studio/modeling/plastic-enclosures.jpg)

## CNC joinery notes (flat-pack plywood / sheet fabrication)

When designing CNC-routed interlocking plates rather than molded plastic:
- **Dogbone**: Pick interior pocket corners (edges or pocket faces) and set **Bit diameter** (`classic-dogbone`, `t-bone`, or `minimal`) so square tabs seat cleanly into milled slots.
- **Tab-and-slot** & **Finger-joint**: Connect perpendicular plates (`plateA` edge to `plateB` face) with automatic kerf clearance validation that refuses overlapping clearance-expanded slots.

## Same enclosure via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "box", "id": "enc_raw", "origin": [-55, -35, 0], "width": 110, "depth": 70, "height": 30 },
    { "kind": "shell", "id": "enc_shell", "parent": "enc_raw", "thickness": 3, "open": ["n1.top"] },
    {
      "kind": "lip-groove", "id": "enc_lip", "parent": "enc_shell", "face": "n1.top",
      "mode": "lip", "side": "inner", "lipHeight": 2.5, "lipThickness": 1.5, "clearance": 0.15
    },
    {
      "kind": "vent", "id": "floor_vent", "parent": "enc_lip", "face": "n2.floor",
      "boundary": "circle", "center": [0, 0], "width": 30, "pattern": "radial",
      "rimWidth": 2, "sparWidth": 2.2, "slotWidth": 3, "spokeCount": 6
    },
    {
      "kind": "vent", "id": "side_vent", "parent": "floor_vent", "face": "n1.side1",
      "boundary": "rectangle", "center": [0, 14], "width": 40, "height": 14,
      "pattern": "linear", "rimWidth": 1.5, "sparWidth": 2, "slotWidth": 2.4
    },
    {
      "kind": "mounting-boss", "id": "boss_1", "parent": "side_vent", "face": "n2.floor",
      "center": [-38, -20], "outerDiameter": 10, "height": 16,
      "holeDiameter": 3.5, "holeDepth": 12, "draft": 1.5,
      "ribCount": 4, "ribThickness": 1.6, "ribHeight": 10, "ribLength": 5
    },
    {
      "kind": "mounting-boss", "id": "boss_2", "parent": "boss_1", "face": "n2.floor",
      "center": [38, 20], "outerDiameter": 10, "height": 16,
      "holeDiameter": 3.5, "holeDepth": 12, "draft": 1.5,
      "ribCount": 4, "ribThickness": 1.6, "ribHeight": 10, "ribLength": 5
    },
    {
      "kind": "snap-fit", "id": "latch", "parent": "boss_2", "face": "n1.top",
      "position": [0, -33.5], "direction": 90,
      "baseThickness": 2.2, "tipThickness": 1.3, "beamLength": 10,
      "width": 10, "hookUndercut": 1.4, "entryAngle": 30, "retentionAngle": 85
    }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Lip & Groove** refuses the face | Picked the inner floor instead of the narrow open top rim | Click the flat top rim strip (`n1.top`) around the shell opening |
| **Mounting Boss** pilot hole cuts through the bottom | **Hole depth** is deeper than `boss height + floor thickness` | Keep **Hole depth** shorter than **Height** (e.g., `12 mm` hole in a `16 mm` boss) |
| **Vent / Grill** produces zero slots | **Slot width** + **Spar width** + `2 × rimWidth` exceeds the boundary width/height | Increase boundary size or reduce `rimWidth` / `sparWidth` |
| **Snap-Fit Hook** points outward instead of inward | **Hook direction** angle is rotated 180° from the mating wall | Rotate **Hook direction** in 90° increments (`0°`, `90°`, `180°`, `270°`) while watching the live preview |

## Related guides

- [Modeling workflow hub](/studio/modeling)
- [Part features reference](/studio/features)
- [Manufacturing checks (Moulding, Print & CNC)](/studio/manufacturing)
