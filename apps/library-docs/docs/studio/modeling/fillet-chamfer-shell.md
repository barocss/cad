# Edge finishing: Fillet, Chamfer, Shell & Draft

Turn raw prismatic blocks into manufacturable housings and industrial-design parts using **Fillet** (circular, variable-radius, conic `ρ`, G2 curvature-continuous, face, and full-round), **Chamfer**, **Shell**, and **Draft**.

<ModelingVideo
  src="/videos/studio/modeling/fillet-chamfer-shell-walkthrough.mp4"
  poster="/shots/studio/modeling/fillet-chamfer-shell.jpg"
  caption="Edge finishing walkthrough: raw starting blocks → variable-radius conic fillet & corner chamfers → 2.5 mm uniform Shell."
/>

## When to use each tool & recommended feature order

Order matters in parametric B-rep modeling. Following the classic engineering sequence prevents self-intersecting corners and maximizes wall-thickness consistency:

1. **Draft** first (on raw vertical walls before rounding, so pull direction and neutral planes stay clean).
2. Large structural **Chamfer** / **Fillet** blends next (outer corner blends that you want **Shell** to follow inside and out).
3. **Shell** to hollow the solid to uniform wall thickness — the inner cavity automatically inherits outer corner rounds/chamfers.
4. Small cosmetic **Fillet** / **Chamfer** breaks last (fine edge breaks that are smaller than the shell wall).

> Note: BaroCSS CAD also supports **Shell** after **Fillet** on drafted extrusions, as well as adding **Fillet** or **Chamfer** on post-shell edges.

## Selection preconditions

| Command | Shortcut | Select before clicking | Supported modes |
|---|---|---|---|
| **Fillet** | <kbd>Shift</kbd> <kbd>F</kbd> | 1+ edges (or 1 face for all its edges; 2 faces for **Face** type) | **Edge** (**Constant** / **Varying**, circular / conic `ρ` / G2), **Face**, **Full round** |
| **Chamfer** | <kbd>C</kbd> | 1+ edges (or 1 face for all its edges) | Equal 45°, two distances, or distance & angle |
| **Shell** | — | 1+ faces to leave open (e.g., top face of a case) | Uniform **Thickness** with sharp or arc corner join |
| **Draft** | — | 1+ side faces | Pull axis (`+Z` default or custom vector), angle, neutral plane or hinge edge |

## Step-by-step in Studio

### Part A: Variable-radius Conic fillet (`R3 → R9`, `ρ = 0.65`)

1. Start with the two raw starting solids (`48 × 36 × 24` mm on the left and `64 × 46 × 28` mm on the right).

![Step 1: Raw starting rectangular blocks before edge finishing](/shots/studio/modeling/fillet-step1-blocks.jpg)

2. Click the front top horizontal edge of the left block, then press <kbd>Shift</kbd> <kbd>F</kbd> (**Fillet**).
3. In the HUD:
   - Keep **Type** on **Edge**.
   - Switch **Radius mode** from **Constant** to **Varying**.
   - Set start radius to `3` mm and end radius to `9` mm (you can also drag each endpoint's handle directly in the viewport).
   - Under section shape, select **Conic** with `ρ = 0.65` (for a tighter peak use `ρ > 0.5`; for a softer elliptical blend use `ρ < 0.5`; choose **G2** for curvature-continuous Class-A transitions).
4. Confirm `preview` is green and click **Apply**.

### Part B: Corner chamfer followed by uniform Shell

1. Create a `64 × 46 × 28` mm **Box**.
2. <kbd>Shift</kbd>-click all four vertical corner edges of the right block, then press <kbd>C</kbd> (**Chamfer**).
3. Set **Distance** to `4` mm and click **Apply**.

![Step 2: Variable-radius conic fillet (R3 to R9, ρ = 0.65) on the left block and 4 mm corner chamfers on the right block](/shots/studio/modeling/fillet-step2-blends.jpg)

4. Click the top face of the chamfered block, then choose **Shell** from the **Solid** ribbon.
5. Set **Thickness** to `2.5` mm (drag the wall thickness arrow or type `2.5` directly), verify the inner walls follow all four 45° corner chamfers cleanly, and click **Apply**.

![Step 3: Completed variable-radius conic fillet block and hollowed 2.5 mm Shell case with chamfered interior corners](/shots/studio/modeling/fillet-chamfer-shell.jpg)

## Feature-by-feature option reference (Fillet, Chamfer, Shell, Draft & Split)

<ModelingVideo
  src="/videos/studio/modeling/solid-modify-deep-dive.mp4"
  poster="/shots/studio/modeling/solid-deep/stage-05-fillet-variable-g2.jpg"
  caption="Solid Modify option deep dive: Curvature (G2) Fillet with Tension control, Shell 3 mm followed by outer-corner Chamfer, and 8° Draft followed by an oblique X+Y=57 mitre Split into two bodies."
/>

### Fillet (`Shift+F`) advanced profiles & stations
- **Type**: **Edge** (picked edges or all edges of a picked face), **Face** (tangent blend between two faces), or **Full round** (center top face replaced by a full tangent arc).
- **Radius mode**: **Constant** or **Varying** (set **Radius**, **End radius**, and optional interior stations under **Radius controls**: **Ends**, **Ends and interior**, or **Ends and two interior points** by `%` position).
- **Section**: **Circular** (exact arc), **Conic** (adjustable **Rho** `0..1`), or **Curvature (G2)** (adjustable **Tension** `0..1` for smooth Class-A highlight transitions).
- **Step roll-over** (**Strict** vs **Roll over step**) and **Keep top edge** (**Off** vs **Keep edge**) control how large blends interact with neighboring steps and rims.

![80 mm top edge blended with Curvature (G2) Fillet at Tension 0.65 showing Type, Radius mode, Section, Step roll-over, and Keep top edge HUD controls](/shots/studio/modeling/solid-deep/stage-05-fillet-variable-g2.jpg)

### Chamfer (`C`) & Shell ordering
- **Chamfer** supports three profiles under **Type**: **Equal (45°)**, **Two distances** (independent **Distance** + **Distance 2** with **Flip**), and **Distance & angle** (**Distance** + **Angle** `0°..90°` with **Flip**).
- **Shell** removes one or more picked faces and offsets remaining walls inward by **Wall** thickness (`Uniform`).
- Opening-edge order rule: never fillet or chamfer the edges of the face you plan to open *before* **Shell** (Studio blocks it with `Round the opening after the shell`). Run **Shell** first, then apply **Chamfer** or **Fillet** to the opening rim or outer corners.

![70 x 50 x 26 mm block hollowed first with Shell 3 mm followed by live Chamfer on the outer vertical corner](/shots/studio/modeling/solid-deep/stage-06-chamfer-twodist-shell.jpg)

### Draft & oblique Split
- **Draft**: tapers selected side walls by **Angle** (`-45°..+45°`) along a pull axis (`+Z` default, cardinal axes, or an inferred tilted pull vector) so moulded and cast parts release cleanly from tooling.
- **Split**: cuts a solid into two independent bodies along a cardinal plane (**X**, **Y**, **Z**) or an arbitrary oblique mitre plane (**Normal**: **Any direction** with **Normal X**, **Normal Y**, **Normal Z**, and offset **At** in `mm`). Choose **Output side** (**Both**, **Negative**, or **Positive**) to keep both halves or trim away one side.

![Drafted 8 degree block bisected by an oblique Split plane (Normal 1, 1, 0 at X+Y=57 mm, Output side Both) producing 2 clean solids](/shots/studio/modeling/solid-deep/stage-07-draft-mitre-split.jpg)

## Same models via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "box", "id": "block", "origin": [-55, -22, 0], "width": 48, "depth": 36, "height": 24 },
    {
      "kind": "fillet",
      "id": "conic_fillet",
      "parent": "block",
      "edges": ["n1.side0|n1.top"],
      "radii": [
        { "at": [-55, -22, 24], "radius": 3, "atEnd": true },
        { "at": [-7, -22, 24], "radius": 9, "atEnd": true }
      ],
      "section": { "kind": "conic", "rho": 0.65 }
    },
    { "kind": "box", "id": "case_raw", "origin": [12, -25, 0], "width": 64, "depth": 46, "height": 28 },
    {
      "kind": "chamfer",
      "id": "case_chamfer",
      "parent": "case_raw",
      "edges": ["n4.side0|n4.side1", "n4.side1|n4.side2", "n4.side2|n4.side3", "n4.side0|n4.side3"],
      "distance": 4
    },
    {
      "kind": "shell",
      "id": "case_shell",
      "parent": "case_chamfer",
      "thickness": 2.5,
      "open": ["n4.top"]
    }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| Fillet drag stops at a maximum radius | Adjacent face or opposite fillet runs out of flat area (`wall` bisect protects the part) | Reduce **Radius**, switch to **Varying** radius, or enable rollover if crossing a narrow rim |
| `Shell` fails on a heavily filleted body | Wall **Thickness** exceeds an outer fillet radius, causing the inner offset surface to collapse to zero radius | Make outer fillet radius ≥ `thickness + 0.5 mm`, or apply small outer fillets *after* **Shell** |
| **Full round** refuses the pick | Selected face is not a flat wall top bounded by two parallel side faces | Pick the flat top face of the rib/wall and choose the matching **Along** direction |
| `Draft` fails on a face parallel to pull | Pull direction is perpendicular to the face normal only for side walls, not caps | Select only side walls, not top/bottom caps perpendicular to the pull axis |

## Next playbook

Continue to [Multi-section & path solids: Loft, Sweep & Pipe](/studio/modeling/loft-sweep-pipe).
