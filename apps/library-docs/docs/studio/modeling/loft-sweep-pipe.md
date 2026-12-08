# Multi-section & path solids: Loft, Sweep & Pipe

Build organic transitions, air ducts, curved tubing, helical sweeps, and twisted 3D NURBS profiles using **Loft**, **Pipe**, **Ruled Turn**, **Smooth Turn**, **Smooth Screw**, and **Sweep**.

<ModelingVideo
  src="/videos/studio/modeling/loft-sweep-pipe-deep-dive.mp4"
  poster="/shots/studio/modeling/loft-surface-deep/stage-01-loft-smooth-vs-ruled.jpg"
  caption="Multi-section & path deep dive: 3-section Smooth Loft duct → 120° bent Pipe with live 3D handles → Smooth Turn & Smooth Screw → C2 closed cubic NURBS Sweep with 60° twist and 1.5× midpoint scale."
/>

## Choosing between Loft, Pipe, Turn/Screw, and Sweep

| Command | Best for | Required selection |
|---|---|---|
| **Loft** | Blending 2+ cross-sections on parallel planes (or flat solid faces) with optional 1–2 guide curves | 2+ sketches or solid flat faces (<kbd>Shift</kbd>-click) |
| **Pipe** | Deterministic run → constant-radius bend → run tubing with live 3D drag handles | 1 finished sketch |
| **Ruled Turn** / **Smooth Turn** | Twisting a single rectangular, triangular, or circular-segment sketch upward by height and turn angle | 1 finished sketch |
| **Smooth Screw** | Revolving and lifting a sketch helically around an external Z-parallel axis (`Axis X`, `Axis Y`, `Pitch per revolution`) | 1 finished sketch |
| **Sweep** | Carrying a finished sketch along an arbitrary 3D NURBS curve (`Faceted` or `Exact` / `Fitted` native B-rep with frame, twist, and scale laws) | 1 finished sketch + 1 direct or projected curve |

## 1. Multi-section Loft options (`Ruled`, `Smooth`, and Guides)

Select two or more sketches on distinct planes — or flat faces on existing solids — with <kbd>Shift</kbd>-click, then run **Loft** from the **Solid** ribbon or command palette (<kbd>Space</kbd>).

| Field | Options / range | Behavior |
|---|---|---|
| **Guide (copied)** | `None` or any eligible direct curve | Constrains the loft skin along a copied 3D guide curve (later edits to the source curve do not update the loft; general NURBS guides must pass through a vertex of each section) |
| **Second guide (copied)** | `None` or a second quadratic Bézier curve | Available when 2–3 sketches are picked; pick two different quadratic Bézier curves in section corner order |
| **Smooth (through the middle sections)** | **Ruled** / **Smooth** | Appears when 3+ sections are selected without guides; **Smooth** applies C2 longitudinal skinning through intermediate profiles, while **Ruled** connects consecutive stations linearly |

![Stage 1: Three-section square-to-circle-to-offset-circle Smooth Loft live preview showing Sections, Mode, Guide, and Smooth HUD options](/shots/studio/modeling/loft-surface-deep/stage-01-loft-smooth-vs-ruled.jpg)

::: tip Parameterized sections
If a selected loft sketch is driven by document parameters, the HUD adds a **Sizes** note confirming the values are copied at the current parameter state; editing the parameters later will not move the lofted stations unless you re-run or edit the loft.
:::

## 2. Pipe options & live 3D handles

Select a single closed sketch (for example a Ø14 mm circle on XY) and run **Pipe** from the **Solid** ribbon. The interactive HUD generates a `straight → bend → straight` tube starting normal to the sketch plane, with two live 3D arrow handles directly in the viewport for **Run** and **Bend radius**.

| Field | Default | Range / options | Notes |
|---|---|---|---|
| **Run** | `8` mm | `≥ 0.1` mm | Length of both the start and exit straight legs |
| **Bend radius** | `20` mm | `≥ 0.1` mm | Centerline arc radius (must exceed the profile half-width to avoid self-intersection) |
| **Bend angle** | `90°` | `0°`–`180°` (step `15°`) | Sweep angle of the bend (`120°` shown below) |
| **Bends toward** | **+X** | **+X**, **−X**, **+Y**, **−Y** | Local sketch-plane axis toward which the elbow turns |
| **Operation** | **Join** | **Join**, **Cut**, **New body** | Shown automatically when the sketch sits on a solid face |

![Stage 2: Interactive Pipe preview at 120° bend angle showing Run, Bend radius, Bend angle, Bends toward, and live 3D drag handles](/shots/studio/modeling/loft-surface-deep/stage-02-pipe-bend-handles.jpg)

For multi-bend runs with more than one elbow (such as a 5-step coolant line with alternating `+X` and `+Y` bends), chain multiple `straight` and `bend` path segments via MCP `feature_add` (see JSON example below).

## 3. Single-sketch twist & helix: Ruled Turn, Smooth Turn & Smooth Screw

When you need a twisted post, impeller fin, or helical ramp from a single sketch without manually authoring stacked planes, use the single-sketch loft generators from the command palette (<kbd>Space</kbd>) or **Solid** primitives menu:

| Command | Eligible sketch | HUD fields | Output |
|---|---|---|---|
| **Ruled Turn** | Rectangle | **Height**, **Turn angle** | Ruled loft built from rotated copies with a linear guide |
| **Smooth Turn** | Rectangle, straight triangle, or circular segment | **Height**, **Turn angle** | Smooth multi-section twisted solid (`Loft 7 sections · smooth`) |
| **Smooth Screw** | Straight convex or circular-segment outline | **Axis X**, **Axis Y**, **Pitch per revolution**, **Turn angle** | Smooth helical solid sweeping around an external axis normal to the sketch plane |

![Stage 3: Side-by-side Smooth Turn (90° twisted tower) and live Smooth Screw helical preview around Axis X = 14 mm with 36 mm pitch](/shots/studio/modeling/loft-surface-deep/stage-03-smooth-turn-screw.jpg)

## 4. Exact 3D NURBS Sweep (`Representation`, `Section frame`, `Midpoint twist`, `Midpoint scale`)

Select one finished profile sketch and one 3D curve (a direct NURBS curve under **CURVES AND SURFACES** or a curve created by **Project curve**), then click **Sweep** in the **Solid** ribbon.

| Field | Options / units | When shown & behavior |
|---|---|---|
| **Representation** | **Faceted**, **Exact circular arc** / **Fitted open path** / **Fitted closed path** / **Exact closed racetrack**, **Exact straight path** | **Faceted** requires an open curve and supports **Join**/**Cut** when on a face; exact/fitted modes always create a new strict native B-rep solid |
| **Section frame** | **Automatic**, **Frenet**, **Fixed direction**, **Binormal** | Shown for exact closed cubic sweeps; **Automatic** uses rotation-minimizing frame (RMF) transport with closure correction |
| **Direction X** / **Direction Y** / **Direction Z** | numeric vector | Shown when **Section frame** is set to **Fixed direction** |
| **Section guide** | **Automatic** or another visible closed cubic curve with matching knots | Shown when **Section frame** is **Automatic** and a compatible guide curve exists |
| **Midpoint twist** | `-180°` to `+180°` | Smoothly twists the profile along the loop (peaking at the midpoint on closed loops) |
| **Midpoint scale** | `> 0` (`×`) | Smoothly scales the profile cross-section along the loop (`1.5×` shown below) |

![Stage 4: Exact C2 closed cubic 3D NURBS Sweep live preview with Fitted closed path, Automatic frame, 60° Midpoint twist, and 1.5× Midpoint scale](/shots/studio/modeling/loft-surface-deep/stage-04-sweep-exact-twist-scale.jpg)

## Three-body showcase comparison

Combining all three path/section families in one part lets you compare a 4-section smooth square-to-round transition duct, an open 3D cubic NURBS sweep arm with `45°` twist and `0.7×` taper, and a 5-step multi-bend pipe side by side:

![Complete three-body comparison of Loft nozzle, twisted/tapered 3D NURBS Sweep arm, and 5-step bent Pipe](/shots/studio/modeling/loft-sweep-pipe.jpg)

### Same 3-body showcase via MCP (`feature_add`)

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
      "id": "sw_sec",
      "profile": "rectangle",
      "min": [-6, -4],
      "max": [6, 4],
      "plane": { "origin": [0, 0, 0], "normal": [22, 0, 14], "xAxis": [0, 1, 0] }
    },
    {
      "kind": "sweep-curve",
      "id": "sweep_arm",
      "sketch": "sw_sec",
      "mode": "exact",
      "path": {
        "degree": 3,
        "knots": [0, 0, 0, 0, 1, 1, 1, 1],
        "controlPoints": [[0, 0, 0], [22, 0, 14], [38, 22, 34], [54, 10, 56]],
        "weights": [1, 1, 1, 1]
      },
      "sectionLaw": { "twist": 45, "scale": 0.7 }
    },
    { "kind": "sketch", "id": "p_sec", "profile": "circle", "center": [92, 0], "radius": 7 },
    {
      "kind": "sweep",
      "id": "pipe_run",
      "sketch": "p_sec",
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

## Linked cable & tube bundles (`Route bundle`)

When routing two parallel hoses, wire looms, or coolant tubes that must stay clipped together at an intermediate clamp or grommet, you can tie one interior control point on each of two direct curves into a **Route bundle**:

1. *Prerequisites*: Create two open clamped cubic direct curves in millimetres (for example, draw two Bézier curves in sketches and promote each with **Make curves of the sketch**) and build a copied circular **Sweep** along each curve. As soon as a document contains two or more direct curves (or an existing route bundle), the **Route bundle** button appears in the top toolbar.
2. *Link members*: Click **Route bundle** to open the **ROUTE BUNDLE** dock panel, name the bundle, pick **Member A** and **Member B** (curve, interior control point, and copied sweep), enter the **Tie anchor** (`X`, `Y`, `Z` in mm), and click **Create**.
3. *Move together with live preview*: Select an **Active bundle**, drag its 3D gizmo or type a **Total translation** (`X`, `Y`, `Z` in mm), click **Preview** to validate both sweeps simultaneously, and click **Apply** to commit both paths in one step. Click **Detach** at any time to unlink the curves while preserving both current sweeps.

![Route bundle panel linking two parallel swept tubes (Member A and Member B) with an interactive 3D translation gizmo at the tied interior anchor point](/shots/studio/modeling/route-bundle-panel.jpg)

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| `Path is closed. Select an open curve.` | **Sweep** defaults to **Faceted**, which only accepts open curves | Change **Representation** from **Faceted** to **Fitted closed path** |
| `OPEN_SWEEP_PROFILE` (*Use one square with straight sides and no holes*) | A closed exact sweep was given a non-square rectangle or holed loop | Use an equal-sided square sketch centered on the rail start point |
| `OPEN_SWEEP_RAIL` (*matching velocity and acceleration at every span join and at the seam*) | A closed cubic rail lacks C2 continuity across its internal knots or start/end seam | Use a uniform-weight periodic C2 cubic loop (matching 1st and 2nd derivatives at the seam) |
| `OPEN_SWEEP_CLEARANCE` (*The Sweep section needs more clearance*) | The scaled profile radius approaches or exceeds the rail's tightest radius of curvature | Reduce section size, lower **Midpoint scale**, or widen the rail's bend radius |
| **Pipe** refuses or self-intersects at a bend | **Bend radius** is smaller than the cross-section radius | Increase **Bend radius** so `bendRadius > profileRadius + 1` mm |
| **Loft** shows **Ruled** only (no **Smooth** field) | Fewer than 3 sections are selected, or a guide curve is active | Add a third intermediate section or set **Guide (copied)** back to `None` |

## Next playbook

Continue to [NURBS surfacing & SubD cage sculpting](/studio/modeling/surfacing-subd).
