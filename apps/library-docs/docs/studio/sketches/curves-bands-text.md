# Curves, equation curves, bands & text

Beyond lines, arcs, and circles, BaroCSS CAD provides six specialized curve and profile generators inside the **CURVES** sketch group: **Equation curve**, **Spline**, **Ellipse**, **Bézier**, **Band**, and **Text** (**Explode text**).

## Live walkthrough

<ModelingVideo
  src="/videos/studio/sketches/sketch-curves-bands-text.mp4"
  poster="/shots/studio/sketches/stage-06-equation-harmonic-cam.jpg"
  caption="Three advanced curve workflows: generate a parametric Harmonic cam with Equation curve (U) and extrude it to 3D; inspect a closed Spline's fit points and tangent handles; wrap three construction pulleys with Band (M) and extrude a 3D belt strip."
/>

## 1. Equation curves (`U`)

Press <kbd>U</kbd> (**Equation curve**) to generate exact cubic B-spline profiles directly from mathematical formulas—ideal for harmonic cams, cycloidal lobes, airfoil cross-sections, wave plates, and hyperbolic arches.

### Modes & built-in presets

The **EQUATION CURVE** section supports two formula modes and four ready-to-use presets:

- **Parametric (x(t), y(t))**: defines both coordinates over `[t min, t max]`, with units in `rad`, `deg`, `mm`, `cm`, `m`, `in`, or `ft`.
- **Explicit y = f(x)**: defines `y` over `[x min, x max]`.
- Built-in presets:
  - **Harmonic cam**: `x(t) = 20 * cos(t) + 4 * cos(3 * t)`, `y(t) = 20 * sin(t) + 4 * sin(3 * t)`, `t ∈ [0, 2π]`
  - **Sine plate**: `y = 10 * sin(x / 10) + 16`, `x ∈ [0, 20π]`, closed to `x-axis`
  - **Teardrop foil**: `x(t) = 28 * (1 - cos(t))`, `y(t) = 14 * sin(t) * (0.75 + 0.25 * cos(t))`
  - **Hyperbolic arch**: `y = 22 - 4 * cosh(x / 18)`, `x ∈ [-25, 25]`, closed to `x-axis`

### Closure modes, sampling & parameters

- **Close**: choose `None (periodic / open)` when the start and end meet periodically (as in Harmonic cam), `Chord to start` to close with a straight chord, or `Close to X axis` / `Close to Y axis` to drop vertical/horizontal closing legs onto an axis.
- **Samples**: integer between `4` and `64` (evaluated against dense sub-samples to prevent periodic aliasing).
- Formulas support trigonometric (`sin`, `cos`, `tan`), hyperbolic (`sinh`, `cosh`, `tanh`), algebraic functions, and any document parameter name.

![Harmonic cam generated with Equation curve tool U showing Closed profile ready badge and quick Extrude button](/shots/studio/sketches/stage-06-equation-harmonic-cam.jpg)

Once the badge reads `Closed profile ready (1)`, click **Extrude** in the top bar (or finish and run **Extrude** / **Revolve** / **Loft**) to produce an exact 3D B-rep solid straight from the equation:

![3D Harmonic cam solid extruded directly from the parametric Equation curve sketch](/shots/studio/sketches/stage-07-equation-cam-3d.jpg)

For open wave or profile shapes defined as `y = f(x)`, switch to **Explicit y = f(x)** (for example the built-in **Sine plate** preset `10 * sin(x / 10) + 16` with `Close to X axis`):

![Explicit y = f(x) Sine plate equation curve closed cleanly to the X axis, ready for direct 3D extrusion](/shots/studio/sketches/stage-16-equation-sine-plate.jpg)

## 2. Splines (`P`) & draggable tangent handles

Press <kbd>P</kbd> (**Spline**) and click sequential fit points. Click the starting point to close the loop (or switch tools to leave it open).

- A spline is stored as smooth tangent biarcs through your fit points while retaining its editable fit-point definition.
- Switch to **Select** (<kbd>S</kbd>) to reveal the **SPLINE** table in the right-hand panel listing every fit point's `X`, `Y`, and tangent `Handle °` (leave blank for automatic smooth direction).
- On a closed spline in **Select** mode, drag any cyan handle tip directly in the viewport to rotate the tangent (`1°` steps; hold <kbd>Shift</kbd> for `0.1°`) or drag a fit point to reposition it (`1 mm` grid; hold <kbd>Shift</kbd> for `0.01 mm`). Pressing <kbd>Escape</kbd> cancels the active drag cleanly.
- Adding a dimensional constraint or editing individual arc vertices converts the spline into an ordinary tangent-arc outline.

![Closed spline in Select mode displaying cyan tangent handles on canvas and the SPLINE fit-point and handle angle table](/shots/studio/sketches/stage-08-closed-spline-handles.jpg)

## 3. Exact ellipses (`I`) & Bézier curves (`B`)

### Ellipse (`I`)
Click three points: centre, end of the first semi-axis (`Rx` and rotation angle), and a point setting `Ry`.

- In the sketch panel, **ELLIPSE** lets you type exact **Centre X**, **Centre Y**, **Rx**, **Ry**, and **Angle** (`0°–360°`).
- Kept as a closed 192-arc tangent outline accurate to `1e-5` of the longer semi-axis so it extrudes and cuts reliably while preserving side names.
- Aspect ratios narrower than `1 : 5` are refused (use **Slot** or **Spline** instead).
- Click **Make curves of the sketch** to convert a kept main-shape ellipse into an exact degree-2 rational ellipse curve for **Loft** or **Sweep**.

![Exact Ellipse drawn with tool I showing Rx, Ry, Angle controls in the ELLIPSE section and 192 tangent arcs](/shots/studio/sketches/stage-14-ellipse-exact.jpg)

### Bézier (`B`)
Click 3 control points for a quadratic Bézier or 4 control points for a cubic Bézier.

- The solid curve starts along the first control leg and arrives along the last without passing through the interior poles.
- Edit exact pole coordinates in the **BÉZIER** section while it is the active shape.
- Click **Make curves of the sketch** to promote it into a single exact polynomial 3D curve usable as a **Loft** guide or **Sweep** path, or click **Finish open path (Thin extrude)** to extrude a thin wall directly along the Bézier curve.

![Cubic Bézier curve with 4 control points, dashed control polygon, BÉZIER coordinate table, and Finish open path (Thin extrude)](/shots/studio/sketches/stage-15-cubic-bezier.jpg)

## 4. Pulley belt Bands (`M`)

A **Band** wraps two or more disjoint convex shapes (circles, rectangles, slots, or convex polygons) with exact outer common tangents and concentric arcs—ideal for timing belts, chain guards, ribbed brackets, and multi-boss flanges.

1. Toggle construction mode with <kbd>X</kbd> and draw two or more circles or convex shapes (for example, three pulleys of different radii).
2. Press <kbd>M</kbd> (**Band**) and click each pulley to add it to the band source list.
3. Set optional **Offset** (clearance standoff from the pulleys, e.g. `2 mm`) and **Width** (empty for a solid filled plate; positive value such as `4 mm` for a hollow belt strip), then click **Make band**.
4. The status strip updates immediately to `Closed profile ready (1)` and `Band profile`, unlocking the one-click **Extrude** button.

![Three construction pulleys wrapped by an exact tangent Band with 2 mm offset and 4 mm belt width, showing Closed profile ready and Band profile badges](/shots/studio/sketches/stage-09-pulley-band.jpg)

Moving a source pulley, changing its radius, or binding **Offset** / **Width** to a parameter regenerates the band associatively—and extruding directly yields a clean 3D belt solid:

![3D belt strip extruded directly from the three-pulley Band sketch](/shots/studio/sketches/stage-10-pulley-band-3d.jpg)

> **Band limits:** A band sketch holds one band and its construction sources. Overlapping, touching, nested, or non-convex sources are refused by name.

## 5. Sketch Text (`G`) & Explode text

Press <kbd>G</kbd> (**Text**) and click an anchor point on the sketch plane to configure 2D typography for engraving, embossing, or stencil cuts. Studio bundles a built-in default TrueType font (`ABeeZee-Regular.ttf`) and pre-fills starter text so a live glyph preview appears immediately without uploading a file:

1. In **SKETCH TEXT**, edit **Text** and adjust **Size** (mm), **Anchor X** / **Anchor Y**, **Angle**, **Tracking**, and curve **Tol** (mm). To switch typefaces, optionally choose any local `.ttf` TrueType font file.
2. Click on the sketch plane to drop the live preview at your anchor (or click **Add another** to place additional labels in the same sketch).
3. Click **Explode text** to convert the glyph outlines (including inner counters such as the holes inside `A` and `D`) into editable closed sketch curves ready for **Extrude** (boss emboss or cut engrave).

![Sketch Ribbon with large labeled DRAW, CURVES, MODIFY, and CREATE tiles and live BAROCSS text placed immediately with the built-in ABeeZee-Regular.ttf default font](/shots/studio/sketches/sketch-ribbon-v2-text-default.jpg)

![Exploded TrueType text CAD converted into 5 closed curve loops ready for direct extrusion](/shots/studio/sketches/stage-17-text-exploded.jpg)

Click **Extrude** in the top bar right after **Explode text** to generate exact 3D embossed lettering with preserved inner counters:

![3D solid CAD lettering extruded directly from exploded TrueType sketch text](/shots/studio/sketches/stage-18-text-extruded-3d.jpg)

<ModelingVideo
  src="/videos/studio/sketches/sketch-text-trim-advanced.mp4"
  poster="/shots/studio/sketches/stage-17-text-exploded.jpg"
  caption="Live walkthrough of exact Ellipse, TrueType Text + Explode text extruded to 3D lettering, tilted 30° offset plane with Find open ends, and closed outline editing."
/>
