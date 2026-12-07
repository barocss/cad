# Modeling workflow

Use this hub to pick the right modeling technique, see what you must select before each command activates, and jump into step-by-step Studio playbooks with live viewport screenshots and matching MCP recipes.

## Choose a technique by shape

Start with the Design workspace ribbon tabs (**Solid**, **Surface**, **Sheet**, **Plastic**, **Parts**, **Mesh**) and pick the playbook that matches your part:

| What you want to build | Primary tools | Playbook |
|---|---|---|
| Brackets, plates, bosses, pockets, turned shafts | **Box**, **Cylinder**, **Sketch**, **Extrude**, **Thin extrude**, **Revolve**, **Hole** | [Solid basics: Sketch, Extrude, Revolve & Hole](/studio/modeling/solid-basics) |
| Rounded housings, variable blends, bevels, hollow cases, mold draft | **Fillet**, **Chamfer**, **Shell**, **Draft** | [Edge finishing: Fillet, Chamfer, Shell & Draft](/studio/modeling/fillet-chamfer-shell) |
| Multi-section nozzles, ducts, curved tubes, twisted/tapered 3D rails | **Loft**, **Sweep**, **Pipe**, exact NURBS sweep | [Multi-section & path solids: Loft, Sweep & Pipe](/studio/modeling/loft-sweep-pipe) |
| Injection-molded cases, bosses with ribs, snap latches, cooling vents | **Shell**, **Mounting Boss**, **Lip & Groove**, **Snap-Fit Hook**, **Vent / Grill**, **Rib** | [Plastic enclosures & CNC joinery](/studio/modeling/plastic-enclosures) |
| Finned heatsinks, bolt-circle flanges, boolean cuts, symmetric halves | **Union**, **Subtract**, **Intersect**, **Linear pattern**, **Circular pattern**, **Mirror**, **Align** | [Booleans, patterns & precision placement](/studio/modeling/booleans-patterns) |
| Double-curved canopies, aerodynamic fairings, organic SubD pods | **Surface patch**, **Ruled surface**, **Boundary fill**, **Thicken**, **SubD box**, **Edit cage** | [Freeform NURBS surfacing & SubD](/studio/modeling/surfacing-subd) |
| Press-brake trays, flat-pattern DXF, involute gears, helical springs | **Sheet plate**, **Flange**, **Perforate**, **Spur gear**, internal gear, helical spring | [Sheet metal & machine elements](/studio/modeling/sheet-metal-gears) |
| Structural tube/beam frames with cut lists | **Frame**, **Structural member**, **Gusset**, **End cap** | [Frames and weldments](/studio/frames) |
| Shared dimensions & family variants | **Parameters**, configurations, inline math expressions | [Parameters and configurations](/studio/parameters) |

For the full reference of every feature kind, sheet metal, surfacing, SubD cage editing, and machine elements, see [Part features](/studio/features).

## Selection preconditions cheat sheet

The most common reason a modeling command appears disabled in the ribbon is its selection precondition. Select the required geometry in the viewport or Browser tree *first*, then click the tool (or press its shortcut):

| Command | Shortcut | Select first (activation rule) | Result |
|---|---|---|---|
| **Box** / **Cylinder** / primitives | <kbd>B</kbd> | Nothing required | New solid body at origin or typed coordinates |
| **Sketch** | — | Nothing (starts on XY) or 1 flat face (sketches on that face) | Editable 2D profile with constraints |
| **Extrude** | <kbd>E</kbd> | 1 flat face (push/pull) or 1 closed sketch | Pulls profile along its normal (**Join to body**, **New body**, or **Cut from body**) |
| **Thin extrude** | — | 1 open sketch chain or 1 closed outer sketch loop | Uniform-wall solid along profile |
| **Revolve** | — | 1 closed sketch (profile must stay on one side of axis) | Axisymmetric solid around X, Y, or a straight edge |
| **Hole** | <kbd>H</kbd> | 1 flat face | Through, blind, counterbored, countersunk, or tapped hole (single or pattern) |
| **Fillet** | <kbd>Shift</kbd> <kbd>F</kbd> | 1+ edges (or 1 face for all its edges; 2 faces for **Face** fillet) | Circular, varying-radius, conic, G2, face, or full-round blend |
| **Chamfer** | <kbd>C</kbd> | 1+ edges (or 1 face for all its edges) | Equal 45°, two-distance, or distance-and-angle bevel |
| **Shell** | — | 1+ faces to open (or a whole body for a closed hollow) | Uniform-thickness hollow shell |
| **Draft** | — | 1+ side faces along a pull axis | Mold-release taper |
| **Loft** | — | 2+ sketches on parallel planes (<kbd>Shift</kbd>-click) or flat faces | Ruled, smooth, or guide-curve transition solid |
| **Pipe** / **Sweep** | — | 1 finished sketch (plus path curve for **Sweep**) | Swept solid along straight+bend segments or 3D NURBS rail |
| **Mounting Boss** / **Snap-Fit Hook** / **Vent / Grill** | — | 1 flat face (inner shell floor or outer wall) | Parametric enclosure feature joined/cut onto target |
| **Lip & Groove** | — | 1 flat open rim face of a shelled enclosure | Stepped mating lip or rabbet groove around the rim |
| **Union** / **Subtract** / **Intersect** | <kbd>U</kbd> / <kbd>D</kbd> / <kbd>I</kbd> | 2 solid bodies (<kbd>Shift</kbd>-click) | Boolean solid combination |

### Interactive handle & HUD tips

- Drag any yellow 3D viewport arrow to adjust distance, radius, or depth live; single-click the handle value pill to type an exact number directly in the viewport.
- Every numeric input in the HUD and feature editors evaluates inline math expressions such as `plateW / 2`, `wall * 2`, or `48 - 12`, and lets you bind named parameters from the `ƒ` picker.
- Wait for the HUD badge to show `preview` (green) before pressing <kbd>Enter</kbd> or clicking **Apply**. If a change is refused, the HUD states why before touching your accepted history.

## Goal

Build an editable, watertight B-rep part from sketches and solid features.
Use **Parameters** for shared sizes that must change together, and use **Frame** when the design needs separate structural members with cut lists.

## Inputs

- A sketch plane (XY, XZ, YZ, construction plane, or an existing flat face) and a profile for the intended feature.
- Explicit numeric dimensions or named parameters bound via `ƒ`.
- For a frame, a 3D skeleton and a typed section or section rows from your own file.

## Example: one plate with a through hole

Use the **Box** route for this quick first part (also in [Getting started](/guide/getting-started#a-first-part)):

1. Choose **New part**, then press <kbd>B</kbd> for **Box**.
   Set Width X to `64`, Depth Y to `32`, and Height Z to `8` mm. Keep origin at `(0, 0, 0)`, then press <kbd>Enter</kbd>.
2. Choose **Top** in the viewport view bar, then click the plate's top face.
3. Press <kbd>H</kbd> for **Hole**. Set **Type** to **Through** and **Diameter** to `8` mm.
   Set **Centre X** to `32` and **Centre Y** to `16` mm. Wait for `preview`, then press <kbd>Enter</kbd>.
4. Open **Parameters**, add `T = 8`, then edit the box feature in history and bind **Distance** to `T` from the `ƒ` list.
5. Choose **Save** to keep the editable `.bcad` document. See [Files and exports](/studio/files#the-bcad-document).

![Existing Getting started image: the top-face hole preview and its input fields](/shots/guide/getting-started/hole-preview.jpg)

For `64 × 32 × 8 mm` with a straight Ø8 through hole, the ideal remaining volume is `64 × 32 × 8 − π × 4² × 8 ≈ 15,981.876 mm³`.

## Work sequence

### 1. Draw and finish a profile

Choose **Sketch** (starts on XY when nothing is selected, or on a picked flat face). Draw the profile, add dimensions and constraints until the sketch panel reads fully defined, then choose **Finish sketch** (or jump straight into a solid command via auto-finish).

![Existing Studio image: a dimensioned rectangle and its sketch constraints](/shots/studio/sketches/rectangle.jpg)

### 2. Make a solid feature

Choose **Extrude** (<kbd>E</kbd>) to pull a profile or picked flat face along its normal (**Join to body**, **New body**, or **Cut from body**). Use **Revolve** for axisymmetric parts, **Sweep** / **Pipe** for paths, and **Loft** for multi-section transitions. Every step is stored in feature history so earlier edits rebuild downstream geometry cleanly.

### 3. Bind sizes that must change together

Add named values in **Parameters** and bind supported feature fields from the `ƒ` list. Use **Configurations** to save and switch between full sets of parameter values. Precision placement tools include **Align** (<kbd>A</kbd>) with arbitrary-normal face mating, point/edge snap move, normal-aligned place-on-face, multi-body distribute, and collision-aware contact stop while dragging gizmos.

### 4. Choose a frame for structural members

A frame creates separate solid bodies along a 3D skeleton with shared section profiles, corner miters/trims, and a **Cut list**. See [Frames and weldments](/studio/frames).

## Check the result

- Confirm the profile, plane, and operation mode before clicking **Apply**.
- Inspect the body count, mass properties, and feature history after edits.
- Read any kernel refusal in the HUD before retrying — a refused candidate never corrupts your accepted model.

## Refusals and support

- Overlapping sketch loops are refused; place nested cutouts as holes or separate sketches.
- Edge-only or point-only boolean contact is refused rather than silently producing non-manifold geometry; overlap joined solids clearly.
- See [Refusal codes](/reference/refusals) and [Part features](/studio/features) for full capability boundaries.

## Related details

- [Solid basics: Sketch, Extrude, Revolve & Hole](/studio/modeling/solid-basics)
- [Edge finishing: Fillet, Chamfer, Shell & Draft](/studio/modeling/fillet-chamfer-shell)
- [Multi-section & path solids: Loft, Sweep & Pipe](/studio/modeling/loft-sweep-pipe)
- [Plastic enclosures & CNC joinery](/studio/modeling/plastic-enclosures)
- [Booleans, patterns & precision placement](/studio/modeling/booleans-patterns)
- [Freeform NURBS surfacing & SubD](/studio/modeling/surfacing-subd)
- [Sheet metal & machine elements](/studio/modeling/sheet-metal-gears)
- [Sketches](/studio/sketches): planes, drawing tools, constraints, and profile limits.
- [Part features](/studio/features): complete feature reference.
- [Parameters and configurations](/studio/parameters): bindings and accepted values.
- [Frames and weldments](/studio/frames): sections, skeletons, joints, and cut lists.
