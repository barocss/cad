# Display, sections and analysis

Everything on this page changes how the model is shown, never the model itself. Its controls are:

- **Display**, the popover on the view bar;
- the view bar's other buttons;
- the dock's **Preview & analysis** section.

## Display modes

![The Display popover: the CAD display mode and Isolate selection](/shots/studio/display/display-popover.png)

**CAD display mode** sets how bodies are drawn:

| Mode | What you see |
|---|---|
| Shaded with edges | Shaded surfaces with their edges and curved-face silhouettes |
| Hidden lines removed | Only the visible edges, as on a drawing |
| Hidden lines dashed | Visible edges, and hidden ones dashed |
| Wireframe | Every edge, seen through |
| X-ray | See-through surfaces, so you can see inside an assembly |

In an assembly, **Isolate selection** fades everything but the picked parts. **Restore view** brings the rest back.
You can also set per-body opacity, mark pass-through ghost parts so pointer picks reach geometry behind them, isolate context around a target component, and peek/restore hidden or ghosted occurrence bodies directly under the cursor.

Other view settings:

- **Ortho** switches between perspective and orthographic projection.
- **Toggle light or dark theme** switches the colour scheme.
- **Ambient occlusion** shades the corners.
- **Selection filter** chooses what a click picks: anything, or only faces, edges or whole bodies.
- **Snap** sets the step that sketch points, placing and moves land on: 1, 0.5, 0.1, 5 or 10 mm, or off.

## Sections

![A box with a hole cut open by one section plane, its cut faces hatched, the Section bar below](/shots/studio/display/section.jpg)

**Section view** cuts the part open to see inside. The model isn't changed.

- **Section mode** is **Plane**, one plane along X, Y or Z, or from a flat face you click; **Box**, six planes with a
  handle on each face; **Planes**, two or three planes; or **Cut-out**, a corner taken out.
- **Add a section plane** adds one. Each plane's offset can be typed, or dragged by its handle.
- The kept region is where every plane's kept side meets. With two or three planes it can be a cut-out instead: the
  corner where their cut-away sides meet is removed.
- **Reset the section box** puts the box a tenth in from each face of the part.
- Cut faces are capped. **Hatch the cut** draws hatch lines on them, each part's at its own angle.
- **Sketch the section** copies the visible cut outlines onto a single plane. **Section outlines** defaults to **All**.
  For a cut through one solid with one outer loop and up to two holes bounded by lines or circular arcs, choose
  **Outer only** to copy its perimeter or **Inner only** to copy its hole boundaries. The copied hole boundaries
  become independent closed contours that you can extrude. If the cut has no holes, **Inner only** keeps the section
  open. Review the sketch and choose **Finish sketch** to add it to the part.

## Preview & analysis

The dock's **Preview & analysis** section shows one preview on the model at a time. Its switch is **None**, **CNC**,
**Print**, **Clearance** or **Analysis**:

- **The switch turns the preview on.** Only the chosen preview's settings show under it.
- **None** shows a one-line hint.

![The Preview & analysis section with Analysis chosen: its Surface and Map choices](/shots/studio/display/preview-analysis.png)

The previews are:

- **CNC** and **Print**: see [Manufacturing](/studio/manufacturing).
- **Clearance**: see [Assemblies](/studio/assemblies).
- **Analysis**: below.

### Analysis

![Zebra stripes on a filleted box](/shots/studio/display/zebra.jpg)

- **Surface:** **Zebra** stripes or a **Curvature** map, for judging how smoothly faces meet. **Overhang** appears for
  a part with a printing process.
- **Map:** a coloured map with a legend that reads the value under the pointer.
  - The maps are **Thickness**, **Draft**, **Access**, **Parting** and **Halves**.
  - **Draft**, **Parting** and **Halves** appear for a part with a pull direction.
  - The maps draw only with WebGPU. On WebGL2 they are disabled, with the reason.
- **The view bar.** **Analyse** and **Maps** step through the same choices.
- **Turning it off.** With no surface analysis and no map, the Analysis preview turns off.

| Map | Colours |
|---|---|
| Thickness | Wall thickness: thin red, nominal green, thick orange, past the thick-section limit purple |
| Draft | Under the least draft red, positive green, negative blue, isoclines white |
| Access | The share a 3-axis mill doesn't reach, in red |
| Parting, Halves | The mould's parting line, then its two halves spread apart |

### 3D annotations

**3D annotations**, a toggle at the right of the section's header, shows the drawing's dimensions and notes on the
model, over any preview but the print and CNC previews. Clicking one picks what it dimensions.

They show only in the Model workspace, and not while an edit is under way, such as a sketch or a running command.

### Persistent named inspection views

Named inspection views (including saved camera framing, display mode, named section views, and WebGPU surface analysis modes such as Zebra stripes, Draft angle, and Curvature) persist directly inside the `.bcad` document across Save and fresh Open. Restoring a saved inspection view returns to the exact inspection state without modifying part geometry. Surface shaders and analysis maps are decoupled so you can inspect Zebra/Curvature shading independently of thickness or draft overlays.

## Reference canvases (image calibration & auto-trace to sketch)

Import any PNG, JPEG, or SVG blueprint, product photo, or gasket scan directly onto a 3D modeling plane via `+` next to `CANVASES` in the left Browser tree:

![Imported engineering blueprint SVG in CANVASES with the right REFERENCE CANVAS inspector showing Placement plane, Opacity, X/Y offset, Rotation, Scale, Flip H/V, Calibrate 2 points, and Canvas to Sketch](/shots/studio/display/reference-canvas-panel.jpg)

- *Placement & transform*: Choose **Placement plane** (`XY Plane`, `XZ Plane`, `YZ Plane`, or any planar face / construction plane), tune **Opacity**, nudge `X offset (mm)` / `Y offset (mm)` and `Rotation (°)`, or mirror with **Flip H** / **Flip V**.
- *Calibrate 2 points*: Click **Calibrate 2 points**, click two known landmarks on the reference image, and type the exact real-world distance in millimetres to set `Scale (mm/px)` accurately.
- *Canvas to Sketch*: Click **Canvas to Sketch** to auto-trace outer and inner hole contours (`Transparency` or `Brightness` channel) directly into an editable 2D sketch ready for **Extrude** or **Sheet plate**.

## Frame cost

For diagnosing slow scenes, the viewer can count each body's draw work per display mode: draw calls, triangles, lines
and render passes. This isn't shown in the interface yet. Counts aren't comparable between WebGPU and WebGL2, because
the two draw curved-face silhouettes differently.
