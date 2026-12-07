# Multi-section & path solids: Loft, Sweep & Pipe

Build organic transitions, air ducts, curved tubing, and twisted/tapered 3D NURBS arms using **Loft**, **Pipe**, and **Sweep** (`sweep-curve` with `sectionLaw`).

<ModelingVideo
  src="/videos/studio/modeling/loft-sweep-pipe-walkthrough.mp4"
  poster="/shots/studio/modeling/loft-sweep-pipe.jpg"
  caption="Multi-section & path walkthrough: smooth 4-section Loft nozzle → 3D cubic NURBS Sweep with twist & taper → 5-step bent Pipe."
/>

## Choosing between Loft, Pipe, and Sweep

| Technique | Best for | Inputs required |
|---|---|---|
| **Loft** | Shape transitions (square-to-round duct, nozzle, handle blending 2–8 different cross-sections) | 2+ sketches on parallel planes (or flat solid faces), optional 1 or 2 guide curves |
| **Pipe** | Deterministic straight runs + constant-radius bends (coolant lines, handrails, cable conduits) | 1 closed sketch + sequence of `straight` lengths and `bend` radii/angles |
| **Sweep** (`sweep-curve`) | Carrying one section along an arbitrary 3D cubic NURBS rail (open or closed), optionally with smooth `sectionLaw` twist (`±180°`) & scale (`> 0`) | 1 closed sketch + 3D NURBS path curve (plus optional guide / `sectionLaw` / `frameLaw`) |

## Selection preconditions

| Command | Ribbon tab | Select before clicking | Notes |
|---|---|---|---|
| **Loft** | **Solid** | 2+ sketches (or flat faces) via <kbd>Shift</kbd>-click | Sections must lie on distinct parallel planes (or specify `z` / explicit frames) |
| **Pipe** | **Solid** | 1 finished sketch | Path starts normal to the sketch plane |
| **Sweep** | **Solid** | 1 finished sketch (plus direct path curve) | Exact mode certifies curvature clearance and builds strict native B-rep + STEP |

## Step-by-step in Studio

### 1. Multi-section Smooth Loft (square-to-round transition duct)

1. Create four sketches stacked in Z (either on offset construction planes at `Z = 0, 20, 42, 60` or on XY with loft Z heights):
   - Section 0 (`Z = 0`): `44 × 44` mm square centered at `(-46, 0)`
   - Section 1 (`Z = 20`): Ø40 mm circle at `(-46, 0)`
   - Section 2 (`Z = 42`): Ø26 mm circle offset to `(-42, 4)`
   - Section 3 (`Z = 60`): Ø18 mm circle offset to `(-36, 8)`
2. <kbd>Shift</kbd>-click all four sketches in order from bottom to top in the Browser tree.
3. Click **Loft** in the **Solid** ribbon.
4. Toggle **Smooth** on for C2-smooth longitudinal skinning (or leave off for ruled linear transitions, and optionally pick **Guide (copied)** for explicit side rail control).
5. Confirm `preview` and click **Apply**.

![Step 1: Smooth 4-section square-to-circle Loft transition duct](/shots/studio/modeling/loft-step1-duct.jpg)

### 2. Bent Pipe (straight + bend segments)

1. Sketch a Ø14 mm circle on XY at `(92, 0)` and click **Finish sketch**.
2. Select the sketch and click **Pipe** in the **Solid** ribbon.
3. Add alternating straight and bend steps in the HUD:
   - Straight `24` mm → Bend `R = 14`, `90°` toward `+X` → Straight `22` mm → Bend `R = 14`, `90°` toward `+Y` → Straight `18` mm.
4. Click **Apply**.

![Step 3: Complete three-body comparison of Loft nozzle, twisted/tapered 3D NURBS Sweep arm, and 5-step bent Pipe](/shots/studio/modeling/loft-sweep-pipe.jpg)

### 3. Open 3D cubic NURBS Sweep with smooth twist & taper (`sectionLaw`)

For 3D nonplanar paths with progressive twist and taper (such as turbine blades, ergonomic arms, or sculpted brackets):

1. Orient the profile sketch plane normal to the starting tangent of the 3D cubic NURBS rail (here `normal = [22, 0, 14]`, `origin = [0, 0, 0]`).
2. Use `sweep-curve` in `mode: "exact"` with a clamped degree-3 NURBS path and `sectionLaw: { twist: 45, scale: 0.7 }`.
3. The kernel transports a rotation-minimizing frame (RMF) along the rail, smoothly twists the section linearly to `45°` and tapers it to `0.7×` at the end, certifies curvature clearance across the scaled section envelope, and emits a strict genus-0 native B-rep ready for STEP export.

![Step 2: Adding the open 3D cubic NURBS Sweep arm with 45° twist and 0.7× taper alongside the Loft nozzle](/shots/studio/modeling/loft-step2-sweep.jpg)

## Same 3-body showcase via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "sketch", "id": "l0", "profile": "rectangle", "min": [-68, -22], "max": [-24, 22] },
    { "kind": "sketch", "id": "l1", "profile": "circle", "center": [-46, 0], "radius": 20 },
    { "kind": "sketch", "id": "l2", "profile": "circle", "center": [-42, 4], "radius": 13 },
    { "kind": "sketch", "id": "l3", "profile": "circle", "center": [-36, 8], "radius": 9 },
    {
      "kind": "loft",
      "id": "duct",
      "smooth": true,
      "sections": [
        { "sketch": "l0", "z": 0 },
        { "sketch": "l1", "z": 20 },
        { "sketch": "l2", "z": 42 },
        { "sketch": "l3", "z": 60 }
      ]
    },
    {
      "kind": "sketch",
      "id": "sw_sk",
      "profile": "rectangle",
      "min": [-4, -4],
      "max": [4, 4],
      "plane": { "origin": [0, 0, 0], "normal": [22, 0, 14], "xAxis": [0, 1, 0] }
    },
    {
      "kind": "sweep-curve",
      "id": "twisted_arm",
      "name": "twisted_arm",
      "sketch": "sw_sk",
      "mode": "exact",
      "path": {
        "degree": 3,
        "knots": [0, 0, 0, 0, 1, 1, 1, 1],
        "controlPoints": [[0, 0, 0], [22, 0, 14], [38, 26, 36], [62, 26, 56]],
        "weights": [1, 1, 1, 1]
      },
      "sectionLaw": { "twist": 45, "scale": 0.7 }
    },
    { "kind": "sketch", "id": "p_sk", "profile": "circle", "center": [92, 0], "radius": 7 },
    {
      "kind": "sweep",
      "id": "coolant_pipe",
      "sketch": "p_sk",
      "path": [
        { "kind": "straight", "length": 24 },
        { "kind": "bend", "radius": 14, "angle": 90, "toward": "x" },
        { "kind": "straight", "length": 22 },
        { "kind": "bend", "radius": 14, "angle": 90, "toward": "y" },
        { "kind": "straight", "length": 18 }
      ]
    }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| `[OPEN_SWEEP_CLEARANCE]` | Section radius (times `max(1, scale)`) is larger than the rail's minimum radius of curvature | Increase rail bend radius, reduce section size, or reduce `sectionLaw.scale` |
| `[SWEEP_SECTION_LAW]` | `twist` outside `[-180, 180]` degrees, `scale <= 0`, or rail degree ≠ 3 | Keep `twist` in `-180..180`, `scale > 0`, and use a degree-3 cubic rail in `mode: "exact"` |
| `loft sections must be sketched on the same plane` | Sections passed `z` heights while their underlying sketches also carried conflicting tilted planes | Put sketches on the shared XY plane and supply `z` per section (or use MCP `loft.sketches` shorthand on XY-parallel planes) |
| Pipe bend self-intersects | Bend radius is smaller than or equal to the tube outer radius | Set bend `radius` strictly larger than the profile radius (recommended `≥ 1.5 × R`) |

## Next playbook

Continue to [Plastic enclosures & CNC joinery](/studio/modeling/plastic-enclosures).
