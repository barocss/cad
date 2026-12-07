# 3D Sketch (wireframes & space frames)

When a path or structural frame moves freely across all three axes (`X`, `Y`, and `Z`) rather than lying on a single 2D plane, use **3D sketch** to author a parametric 3D wireframe skeleton with live 3D plane switching, axis locking, and a dedicated 3D constraint solver.

## Live walkthrough: Advanced 2D constraints & 3D Sketch

<ModelingVideo
  src="/videos/studio/sketches/sketch-3d-and-advanced-constraints.mp4"
  poster="/shots/studio/sketches/stage-34-3d-sketch-wireframe.jpg"
  caption="End-to-end advanced Sketch walkthrough: inline = formulas (w = 80, w / 2), batch R8 Fillet + asymmetric Two distances Chamfer, About Y Revolve diameter & Active outline mobility, Slot + Arc extension snap, direct CREATE Extrude with Edit Sketch jump-back, and a 5-point 3D Sketch wireframe across XY, XZ, and YZ."
/>

## 1. Launching a 3D Sketch

- Open the **Command palette** and run **3D sketch**, or switch to the **Frames** ribbon tab and choose **3D sketch**.
- To edit an existing 3D skeleton later, open its history menu in the feature timeline and choose **Edit in 3D sketch** (or select it and click **Edit 3D Sketch** in the inspector).
- The right-hand inspector switches to `3D SKETCH` with tool controls, active work plane selectors, axis lock toggles, live 3D constraint diagnostics, and `Undo` / `Delete` / `Cancel` / `Apply`.

## 2. Drawing across 3D work planes & axis locks

A 3D sketch places every new point on the active work plane passing through the previous point, so you can turn corners in true 3D space without creating intermediate construction planes:

| Control | Key | Behavior |
|---|---|---|
| **Line** | <kbd>L</kbd> | Click points in 3D space; each new point connects to the previous point with a segment. Press <kbd>Escape</kbd> to end the current chain |
| **Select** | <kbd>S</kbd> | Pick and drag 3D points or select segments and constraints (<kbd>Shift</kbd> adds) |
| **XY** / **XZ** / **YZ** | <kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd> (<kbd>Tab</kbd> cycles) | Switches the active drawing plane through the last placed point |
| **X** / **Y** / **Z** | <kbd>X</kbd> / <kbd>Y</kbd> / <kbd>Z</kbd> | Locks the next placed point (or currently dragged point) strictly along the chosen world axis from the previous vertex |

![5-point 3D Sketch wireframe climbing across XY, XZ, and YZ work planes with Fixed origin anchor, blue free points, and live 12 degrees of freedom readout](/shots/studio/sketches/stage-34-3d-sketch-wireframe.jpg)

## 3. 3D constraints & live DOF diagnostics

Switch to **Select** (<kbd>S</kbd>) and click points or segments to apply 3D solver constraints offered directly in the **3D sketch** panel:

- Point constraints: **Fixed** (pins a 3D vertex with a golden anchor `⚓`), point-to-point **Distance**.
- Segment constraints: **Length**, **Along X** / **Along Y** / **Along Z**, **Parallel**, **Perpendicular**, **Equal**, and segment-to-segment **Angle**.
- Live solver banner: displays remaining 3D degrees of freedom (for example `Under-defined · 12 free · free points blue`), highlights unconstrained vertices in blue on canvas, and flags any `unmet` or `redundant` constraints inline beside each constraint row.
- Click a numeric constraint row to edit its length, distance, or angle directly; click **Undo** to revert individual 3D sketch steps, **Delete** to remove selected entities, and **Apply** to commit the 3D skeleton to the model history.

## 4. Using a 3D Sketch downstream

Once applied, a 3D skeleton is a first-class parametric feature in the document tree:

- Frames and weldments: attach structural profiles (`Frame`, `Frame member`, `Gusset`, `End cap`, `Weld bead`) directly along the 3D skeleton segments—see [Frames and weldments](/studio/frames).
- 3D Sweep and Pipe paths: use 3D wireframe chains as guide/spine paths for tubular routing and manifolds—see [Loft, Sweep & Pipe](/studio/modeling/loft-sweep-pipe).
