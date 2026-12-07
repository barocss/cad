# Frames and weldments

A frame turns straight lines, arcs and bends into structural members — rectangular and round tubes, angles, channels, I/H beams and T-slot extrusions — trimmed cleanly at corners and T-joints, then finished with **Gusset**, **End cap**, **Weld bead**, and an automatic **Cut list**.

<ModelingVideo
  src="/videos/studio/frames-weldments-deep-dive.mp4"
  poster="/shots/studio/phase4-deep/stage-02-frame-table-hud.jpg"
  caption="Structural Frames & Weldments walkthrough: Table (top and legs) preset with 40×40×3 RHS tubes and mitred corners → committing 8 trimmed members → adding a Tangent bend 20×40 T-slot Structural member."
/>

## Frame & Weldment HUD reference

Run **Frame** or **Structural member** from the command palette (<kbd>Space</kbd>) — which automatically enables the **Frames** domain pack in the Design ribbon — or activate **Frames** under **Packs**:

| Command | Key HUD fields & options |
|---|---|
| **Frame** | **Skeleton** (`Table (top and legs)`, `Box (12 edges)`, `Rectangle`, `Picked edges`, `L (two members)`, `T (through and branch)`), **Width (X)** / **Depth (Y)** / **Height (Z)**, **Section** (`Rectangular tube`, `Round tube`, `Angle`, `Channel`, `I/H beam`, `T-slot (20 class)`, `From your library`), **Lines through**, **Roll**, **Corners (two members)** (`Mitre`, `Butt`, `None (overlap)`), **Three or more members** (`Ordered trim`, `None (overlap)`), **T-joints** (`Butt`, `Cope`, `None (overlap)`), **Weld end gap**, **Joint notch** (`None`, `Hole saw`, `V notch`) |
| **Structural member** | **Member path** (`Straight`, `Arc by center`, `Arc through point`, `Tangent bend` with **Bend radius**), **Section** & **Size** (`20 × 20`, `20 × 40` for T-slot), **Start X** / **Start Y** / **Start Z**, **End X** / **End Y** / **End Z**, **Line through**, **Roll** |
| **Gusset** | **Leg along the first member**, **Leg along the second member**, **Thickness**, **Corner clip (0: none)**, **Off the members' plane**, **Along the member running through** (on T-joints) |
| **End cap** | **End** (`Its end`, `Its start`), **Fit** (`Over the end`, `In the bore (a plug)`), **Thickness** |
| **Weld bead** | **Leg size**, **End** (`Its end`, `Its start`), **Inner bore fillet** (`Outer only`, `Include inner bore`) |

![Stage 1: Structural Frame live preview using the Table (top and legs) skeleton (600 × 400 × 450 mm) with 40 × 40 × 3 mm Rectangular tube, Mitre corners, and Ordered trim](/shots/studio/phase4-deep/stage-02-frame-table-hud.jpg)

![Stage 2: Committed 8-member RHS frame alongside a live Tangent bend T-slot (20 class) 20 × 40 Structural member preview](/shots/studio/phase4-deep/stage-03-frame-member-tslot.jpg)

## Frame presets and members

A frame is a set of structural members along a skeleton, each member a body of its own. The members share their
section, and their joints are cut to fit.

## A frame

![A table frame of eight 40 × 40 × 3 tubes, each member its own body](/shots/studio/frames/table-frame.jpg)

**Frame** builds members along a skeleton:

- **Skeleton:** **Table (top and legs)**, **Box (12 edges)**, **Rectangle**, **L (two members)**,
  **T (through and branch)**, or **Picked edges** — the straight edges you pick on bodies, such as a layout box or a
  sketch.
- **Width (X)**, **Depth (Y)** and the height size a preset skeleton.
- **Section:** the member's profile (below).
- **Corners:** **Mitre**, **Butt** (the larger section runs through) or **None (overlap)**.
- A weld gap holds member ends apart.
- Hole-saw and V cutters can replace the cope at one joint. A positive gap together with a notch isn't supported.

**Structural member** places one member on its own:

- **Member path:** **Straight**, **Arc by center**, **Arc through point** or **Tangent bend** (with its
  **Bend radius**).
- **Start** and **End** points.
- **Line through:** which point of the section the path runs through.
- **Roll:** the section's turn about the path.

Start, end and preset positions use the document's X, Y and Z coordinates in mm. A preset's position is its
starting corner; width extends along X, depth along Y and height along Z. Roll uses degrees about the member path,
not a rotation of the whole skeleton.

For **Picked edges**, every selected edge must be straight. This command copies their endpoints into the new
skeleton; it does not create a live link to those edges.

## Sections

A section is either typed or taken from your library:

- **Typed:** a **Rectangular tube**, **Round tube**, **Angle**, **Channel**, **I/H beam** or **T-slot** profile, by
  its dimensions. Corner, root and toe radii are prefilled as estimates and say so.
- **From your library:** a row of your own frame sections. The section library holds your rows; you add, edit or
  load them from a file, each row with where its sizes come from or flagged as an estimate. None is built in.
  - Editing a row moves every frame that uses it.
  - A row a frame still uses can't be removed.

## Skeletons

**Skeletons** edits a frame's 3D sketch:

- draw and select on a work plane, with an axis lock;
- the diagnosis says what is free, redundant or unmet;
- add constraints and bind values to parameters;
- **Apply** or **Cancel** the session.

A saved 3D sketch keeps its point and segment arrays, constraints, parameter bindings and feature ID when
opened again. A single point with no segment is also a valid saved sketch. Re-editing through the 3D sketch
session keeps the existing ID and metadata; removing all constraints removes them from the stored node.
Frames that follow the same skeleton retain that reference through edits, Undo/Redo and Save/Open.
The file reader checks structure without solving or changing the stored points.

When a frame follows a placed part's sketch, the link identifies that instance and the sketch's stable feature ID.
Its points use the sketch plane, then the instance's rotation and position. A frame inside a placed part can follow
its own features, but cannot follow a sibling part's sketch. This link accepts straight sketch outlines, not curves.

## Gussets, end caps and welds

- **Gusset** puts a triangular plate in the corner of two picked members, with its legs, thickness, corner clip and
  offset.
- **End cap** closes a member's end, either **Over the end** or **In the bore (a plug)**.
- **Weld bead** places a modeled fillet weld on a square member end (**Leg size**, optional **Inner bore fillet**) or along a gusset's seams (**Leg size**), authored in history via **Weld bead** or the agent's weld action. When frame joint ownership is configured, each joint's bead is owned once, so shared seams aren't counted twice. Oblique-end beads are refused until there's an independent check for them.

## The cut list

![The cut list of the table frame: rows of identical members with their lengths, end cuts and masses](/shots/studio/frames/cut-list.png)

**Cut list** groups identical members into rows: quantity, section, material, axis length, long point, each end's cut
and mass, with the totals and a CSV. The densities are the materials library's estimates. With your stock lengths
loaded, the pieces are nested into bars, with the waste and the kerf.

On a drawing, the **Cut list table**, **Weld list table** and **Weld symbols** put the same information on the sheet.
