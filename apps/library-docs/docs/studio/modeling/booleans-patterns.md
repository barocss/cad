# Booleans, patterns & precision placement

Combine bodies cleanly with **Union**, **Subtract**, and **Intersect**, multiply features across rows, rings, and grids with **Linear pattern**, **Circular pattern**, and **Mirror**, and position assemblies to exact faces with **Align**, **Move**, and **Rotate**.

<ModelingVideo
  src="/videos/studio/modeling/booleans-patterns-walkthrough.mp4"
  poster="/shots/studio/modeling/booleans-patterns.jpg"
  caption="Patterns & Booleans walkthrough: starting blanks → Linear fin array & Circular bolt ring → Union heatsink & Subtracted 6-bolt flange."
/>

## When to use these tools

- Use **Linear pattern** (<kbd>P</kbd>) and **Circular pattern** when repeating identical fins, ribs, bosses, or bolt-hole cutter tools — editing the original seed updates every copy automatically.
- Use **Union** (<kbd>U</kbd>) to fuse overlapping bodies into one watertight solid, **Subtract** (<kbd>D</kbd>) to carve pockets or patterned hole sets with a tool body, and **Intersect** (<kbd>I</kbd>) to keep only the overlapping volume.
- Use **Mirror** (<kbd>M</kbd>) to duplicate symmetric halves across `XY`, `XZ`, or `YZ`.
- Use **Align** (<kbd>A</kbd>) and **Move** (<kbd>G</kbd>) / **Rotate** (<kbd>R</kbd>) when mating faces flush, centering between two faces, or distributing multiple bodies evenly.

## Selection preconditions

| Command | Shortcut | Select before clicking | Notes |
|---|---|---|---|
| **Union** | <kbd>U</kbd> | 2 overlapping solid bodies (<kbd>Shift</kbd>-click) | Bodies must overlap in volume (not just touch along an edge or point) |
| **Subtract** | <kbd>D</kbd> | Target solid first, then tool solid (<kbd>Shift</kbd>-click) | Patterned bodies work directly as a single multi-piece tool |
| **Intersect** | <kbd>I</kbd> | 2 overlapping solid bodies | Keeps shared intersection volume |
| **Linear pattern** | <kbd>P</kbd> | 1 body | Set axis (`X`/`Y`/`Z`), **Spacing**, and **Count** |
| **Circular pattern** | — | 1 body | Set axis (`X`/`Y`/`Z`), **Angle**, **Count**, and pivot point |
| **Mirror** | <kbd>M</kbd> | 1 body | Choose mirror plane (`XY`, `XZ`, `YZ`) and whether to keep the original |
| **Align** | <kbd>A</kbd> | 1 source face on the body to move, then 1 target face | Supports flush or coplanar mating with optional gap and in-plane spin |

## Step-by-step in Studio: finned heatsink + 6-bolt flanged hub

### 1. Build the seed solids

1. On the left (`X = -75.. -11`), create the `64 × 52 × 6` mm heatsink base plate and one `4 × 46 × 22` mm cooling fin seated `1 mm` into the top of the base (`Z = 5..27`) so the upcoming **Union** overlaps cleanly in volume.
2. On the right (`center = [42, 0]`), create a Ø64 × 10 mm flange cylinder and a concentric Ø28 × 16 mm raised hub (`Z = 8..24`, overlapping `2 mm` into the flange).

![Step 1: Heatsink base with one seed fin on the left and concentric flange plus hub cylinders on the right](/shots/studio/modeling/patterns-step1-base.jpg)

### 2. Pattern the fins and bolt-hole cutters

1. Select the single cooling fin, press <kbd>P</kbd> (**Linear pattern**), choose axis `X`, set spacing to `9` mm and count to `7`, and click **Apply**.
2. Select the flange and hub together, press <kbd>U</kbd> (**Union**) to merge them into one solid.
3. Create one Ø7 mm cutter cylinder at `(65, 0, -2)` with height `14` mm (passing cleanly above and below the 10 mm flange), select it, and run **Circular pattern** around `Z` with pivot `(42, 0, 0)`, angle `60°`, and count `6`.

![Step 2: Seven linearly patterned heatsink fins on the left and six circular-patterned bolt-hole cutter tools around the flange hub on the right](/shots/studio/modeling/patterns-step2-patterns.jpg)

### 3. Combine with Union & Subtract, then drill the center bore

1. <kbd>Shift</kbd>-click the heatsink base and the 7-fin pattern, then press <kbd>U</kbd> (**Union**) to fuse all 7 fins into a single monolithic heatsink solid.
2. <kbd>Shift</kbd>-click the merged flange hub first and the 6-cylinder bolt ring second, then press <kbd>D</kbd> (**Subtract**) to carve all six bolt holes in one boolean step.
3. Select the top face of the hub, press <kbd>H</kbd> (**Hole**), and drill a Ø14 mm **Through** center bore at `(42, 0)`.

![Step 3: Completed monolithic 7-fin heatsink and 6-bolt flanged hub with center bore](/shots/studio/modeling/booleans-patterns.jpg)

## Same two-part showcase via MCP (`feature_add`)

```json
{
  "features": [
    { "kind": "box", "id": "hs_base", "origin": [-75, -26, 0], "width": 64, "depth": 52, "height": 6 },
    { "kind": "box", "id": "fin0", "origin": [-72, -23, 5], "width": 4, "depth": 46, "height": 22 },
    { "kind": "linear-pattern", "id": "fins", "parent": "fin0", "direction": [1, 0, 0], "spacing": 9, "count": 7 },
    { "kind": "union", "id": "heatsink", "left": "hs_base", "right": "fins" },
    { "kind": "cylinder", "id": "flange_raw", "center": [42, 0, 0], "radius": 32, "height": 10 },
    { "kind": "cylinder", "id": "hub", "center": [42, 0, 8], "radius": 14, "height": 16 },
    { "kind": "union", "id": "flange_hub", "left": "flange_raw", "right": "hub" },
    { "kind": "cylinder", "id": "bolt_tool", "center": [65, 0, -2], "radius": 3.5, "height": 14 },
    { "kind": "circular-pattern", "id": "bolt_ring", "parent": "bolt_tool", "axis": "z", "angle": 60, "count": 6, "pivot": [42, 0, 0] },
    { "kind": "difference", "id": "flange_bolted", "parent": "flange_hub", "tool": "bolt_ring" },
    { "kind": "hole", "id": "center_bore", "parent": "flange_bolted", "center": [42, 0], "radius": 7 }
  ]
}
```

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Union** leaves two separate bodies or refuses non-manifold contact | Solids touch only along a coplanar face, edge, or vertex with zero overlap | Extend one solid `0.5–1.0 mm` into the other before running **Union** |
| **Subtract** leaves a thin paper skin on the top/bottom face | Cutter height ends exactly coplanar with the target face (`Z = 0` or `Z = 10`) | Overshoot cutter tools past both entry and exit faces (e.g., `Z = -2..12` for a `0..10` plate) |
| **Circular pattern** overlaps copies | `angle × count > 360°` or copies intersect each other | Set `angle = 360 / count` (e.g., `60°` for 6 copies) |

## Next playbook

Continue to [Freeform NURBS surfacing & SubD](/studio/modeling/surfacing-subd).
