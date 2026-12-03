# Part features

Every command adds a feature to the part's history. Each feature is kept as data — its kind, its values and what it
is built on — so the part can be edited and rebuilt. Start a command from its key, from the shapes in the top bar,
from the **Tools** rail or from the command palette (<kbd>Space</kbd>).

While the part is computing, wait or use **Cancel** before making another document change.
The app refuses that change before adding it to history. Camera and workspace controls remain available.
Cancel takes back only the accepted change that started the computation. If the computation has no accepted
change to take back, the document stays unchanged and the view remains out of date until recomputed.

## Shapes

**Box**, **Cylinder**, **Sphere**, **Cone**, **Torus**, **Tube**, **Wedge** and **Polygon prism** make a body from
their sizes. The HUD shows the fields, and the viewport shows handles you can drag.

## Text

**Text** creates an independent solid from an original static `.ttf` file. Enter **Text**, load **Font file**, then
set **Em size**, positive **Height**, **Curve tolerance** and **Tracking**. Preview the result and choose **Apply**.
Em size is the font em height, not its visible letter height. One history feature/output can contain separate
physical bodies, such as letters, dots and Korean components.

Edit the Text feature in history to change the original string or dimensions. Bound dimensions stay bound;
change their numbers in **Parameters**. Undo/Redo and `.bcad` Save/Open keep the recipe and original font bytes,
so reopened text remains editable. Font-bearing templates are currently refused; use a `.bcad` file.

The selected Latin and precomposed Korean examples use outline data, not browser-rendered glyphs. Shaping,
kerning, bidi, Unicode normalization and text wrapping are not implemented. The separate bounded **Text relief**
modifier below embosses or engraves a supported top face. Missing glyphs and
unsupported font/profile cases are refused. See [Text from font outlines](/how/text) for the admitted range.

### Text relief

Pick one flat, uniquely named top face facing +Z and choose **Text relief**. Set the original font and text,
**Em size**, positive **Depth**, **Curve tolerance**, **Tracking**, **Baseline X** and **Baseline Y** and **Operation**: **Emboss**
or **Engrave**. Baseline X/Y are world XY coordinates in the part. Preview the candidate, then **Apply** or **Cancel**.

The source must be one physical solid with one straight-sided native upright slab. Every stroke must fit in the
actual material and selected face, clear of outer edges and holes by the required margin. Components that overlap
or touch are refused. Engrave must leave a bottom web; both operations keep one physical solid. The source top is
derived again after an ordinary height edit, rather than stored as an absolute Z coordinate.

Edit the relief in history to change its original recipe. Change bound dimension numbers in **Parameters**.
Font source, selected face/signature and dimensions use the existing Undo/Redo and `.bcad` paths.
A smaller curve tolerance can exceed the fixed work budget and be refused. It is never automatically increased. Curved, tilted
or side-face relief and text wrap remain unsupported. See [Text relief](/how/text#emboss-or-engrave-a-top-face).

### Profile relief

Pick one flat, uniquely named top face facing +Z and choose **Profile relief**. Choose **Profile sketch** (1–64
closed line-only sketches), set positive **Depth**, optional **Edge clearance** (or **Clearance** when editing in
history) and **Operation**: **Emboss** or **Engrave**. Preview, then choose **Apply** or **Cancel**.

Like text relief, the source must be one physical solid with a straight-sided native upright slab, and every stroke
must fit inside the selected face with positive web thickness remaining under cuts.

## From a sketch

| Command | What it makes |
|---|---|
| **Extrude** (<kbd>E</kbd>) | Pulls a flat face or a finished sketch along its normal: join, a new body, or a cut to a distance or through all |
| **Thin extrude** | Pulls a constant-thickness wall from an open curve (line, arc, polyline, spline) or closed outer loop, with side, end-cap, extent (`blind`, `symmetric`, `two-sided`, `to-object`), draft and boolean options |
| **Revolve** | Turns a finished sketch about an axis: a sketch axis or a straight edge you click |
| **Sweep** | Carries a finished sketch along a curve, square to it as it goes |
| **Pipe** | Carries a finished sketch along a run, a bend and a run |
| **Loft** | A solid through two or more sketches on parallel planes (<kbd>Shift</kbd>-click to pick them) |

### Thin extrude

**Thin extrude** creates constant-thickness walls from either open sketch chains (lines, circular arcs, polylines, splines, or direct NURBS curves) or closed outer sketch loops without holes. Set positive **Thickness** (`wallThickness`), **Side** (**One side**, **Other side**, or **Symmetric**), open **End cap** (**Miter**, **Round**, or **Square**), **Extent** (**Distance**, **Symmetric**, **Two sides**, or **To object**), optional **Start offset** and **Draft** angles, and **Operation** (**New body**, **Join**, **Cut**, or **Intersect**). An open chain stays open without closing back onto its start point, and existing `thin` mode on `extrude` follows the same offset and validation rules.

In **Loft**, **Guide (copied)** selects one polynomial direct curve. A general B-spline guide (degree 1–5) takes
2–8 ruled sections on parallel planes and must pass through a vertex of each section. The guide is copied; later
curve edits do not update the loft. A single quadratic or cubic Bézier span keeps the two-frame path.
A section sketch with parameter-bound sizes is copied at the parameters' values then (the Sizes step lists them, as "Copied at W = 40"): later parameter changes do not update the loft.
See [Lofts and guides](/how/loft-sweep#one-polynomial-guide-on-height-sections) for the input rules and limits.

For two axis-aligned rectangular sections facing +Z, select **Guide (copied)** and **Second guide (copied)**.
Choose two quadratic Bézier curves that go from the lower section to the upper section. For the first guide, use the
minimum X corner of each section. For the second guide, use the maximum X corner. All four corners must be at minimum Y.
Put both middle controls halfway between the sections in Z. Put the second guide's middle control to the right of the first.
The two rectangles can have different widths and depths. The depth-to-width ratio changes linearly with height.
Edit the middle X and Y in Loft History to change the shape between the sections.

## Route bundles

**Route bundle** ties one interior control point on each of two direct curves. Both selected points move by the
same world XYZ displacement; the other control points and curve endpoints stay fixed. It does not translate the
whole curves or solve general mates or free-form curve constraints.

![Two selected curve control points move by the same displacement while endpoints stay fixed](/diagrams/route-bundle-poles.svg)

The diagram uses two unit-weight cubic curves in the world XY plane. Both selected points move by `[8, 5, 0]` mm.
[Open the coordinate diagram at full size](/diagrams/route-bundle-poles.svg).

Prepare two distinct open, clamped cubic curves in millimetres. Each needs its own matching copied **Sweep** and
an independent, positive circular sketch in the default XY plane, without holes or extra regions. Placed or
associative profiles and placed or trimmed curve objects are outside this tool's scope.

1. Select the two direct curves and choose **Route bundle**. If a bundle already exists, open the same tool and
   choose it under **Active bundle**. The tool requires an up-to-date document and no other active edit.
2. For a new bundle, enter **Bundle name**. For each member, choose **Curve**, **Control point**
   and **Copied sweep**. The control point must be interior; use different curves, sweeps and profiles for the two
   members. Enter finite world XYZ coordinates in **Tie anchor**, in mm, then choose **Create**. This prepares a
   draft preview. Wait for **Preview ready. Apply to keep this edit.**, then choose **Apply** to create the bundle.
3. For the accepted bundle, enter **Total translation** in mm and choose **Preview**. Values are measured from the start of this edit, not
   added to the previous preview. The app prepares a preview and then evaluates the complete candidate document.
   Wait for **Preview ready. Apply to keep this edit.**, then choose **Apply** to keep the candidate.
4. Choose **Cancel**, press **Escape**, or close the panel to discard the uncommitted edit. An error clears the
   candidate display and keeps the accepted document. If the document, bindings or draft changes, preview the
   current draft again; an old evaluation reply cannot make it ready to apply.

**Detach** prepares removal of the link while keeping the current curves and copied sweeps. It also needs a
successful check and **Apply**. Reopening a bundle starts a new edit from its accepted state.

The source curve primitives come from the document's direct CAD geometry. They are not complete Studio model
documents. The route helpers create private Studio document candidates; the app owns full-document evaluation
and commit. A valid binding alone does not establish that every resulting sweep can be evaluated.

For the public helpers, see [Route bundles in code](/packages/cad-model/#route-bundles-in-code).

## Holes

![Hole with Copies set to On a circle: four holes previewed round the plate's centre](/shots/studio/features/holes-on-a-circle.jpg)

**Hole** (<kbd>H</kbd>) cuts a round hole into a flat face: through, to a depth, counterbored, countersunk or tapped.
Place it by its centre, or by dimensions from an outline's corner, an edge or another hole. **Copies** makes them
**In a row** or **On a circle**, with a **Count**. On a circle, the first hole must sit away from the circle's centre,
since the copies turn round it.

A tapped hole and a **Fastener** (a bolt, cap screw, nut or washer fitted to a hole's rim) take their sizes from the
fastener sizes you have loaded; without them they are refused with `[FASTENER_SIZE_ROW]`. See
[Shop rows](/studio/rows).

## Modify

| Command | What it does |
|---|---|
| **Fillet** (<kbd>Shift</kbd> <kbd>F</kbd>) | One entry with Edge, Face and Full round types |
| **Chamfer** (<kbd>C</kbd>) | Bevel the picked edges; a picked face takes all its edges |
| **Shell** | Hollows a body, leaving the picked faces open |
| **Draft** | Tapers the picked side faces for a pull along Z |
| **Offset face** | Moves a flat face along its normal, adding or taking off material |
| **Split** | Cuts a body in two along a plane |
| **Move** (<kbd>G</kbd>), **Rotate** (<kbd>R</kbd>), **Scale**, **Align** (<kbd>A</kbd>) | Place a body: by the gizmo, by typed values, or by putting one face on another |
| **Hollow for printing**, **Fill with a lattice**, **Split to fit the bed** | Prepare a part for 3D printing |
| **Simplify mesh** | Fewer triangles on a mesh body, such as an STL or a scan |

### Fillet types

Wait for the part to finish updating, choose **Fillet**, then choose **Type** and pick the required edges or faces.

- **Edge** rounds picked edges; a picked face takes all its edges. **Radius mode** is **Constant** or **Varying**;
  varying mode also shows the end radius. The existing circular, conic and G2 section choices remain.
- **Face** rounds between two picked faces. Meeting polynomial Bezier sides of a guided loft can use the rolling ball;
  unsupported free-form pairs are refused. See [Face fillets](/how/fillets).
- **Full round** rounds the flat top of a rib or wall. It retains the existing Along choice and geometry limits.

Changing Type replaces the unapplied preview and keeps only a selection valid for the new type. Set the values after
choosing the type. Apply remains unavailable until the current type has valid input. When editing an existing feature,
its Type stays fixed. Palette searches for **Face fillet** or **Full round** open the same Fillet interface with that type
chosen; the existing search words and shortcuts remain available.

### Cylindrical wrap

Select an original upright cylinder wall and choose **Cylindrical wrap**. This profile adds
one rectangular pad to the first native quarter of the original +Y half on an upright cylinder
at any XY center. The selected display wall keeps its usual merged appearance;
the feature stores the individual original half and its reference signature.

Set **U start (native)** and **U end (native)** with `0 < start < end < 0.5`. Set
**V start (native)** and **V end (native)** with `0 < start < end < 1`. These are the original
surface parameters. Set **Height** to any positive value within the modeling range.
Preview the pad, then Apply. Edit its bounds or height from History; Undo/Redo and Save/Open
retain the same recipe and individual face reference.

The reported mass uses the closed wrap reference. Surface joins retain the model tolerance.
This profile has no holes, text or engraving. Downstream features (transforms, booleans, holes,
fillets and exports) can consume the resulting solid; uncertified native SI inertia exports
remain refused. A saved document rebuilds the evaluated mass provider when it opens; a copied
output alone does not carry that provider.

![Editing a reopened cylindrical wrap in Studio at 1024 by 768 pixels](/shots/studio/cylindrical-wrap.png)

### Qualified solid profiles, draft, loft and split boundaries

- Bounded countersink and counterbore hole profiles validate depth, angle, and diameter bounds deterministically and refuse self-intersecting or under-thick cuts rather than clipping geometry.
- Blind drill holes (118° drill tip) are supported on solids that already contain holes, draft faces, or multi-loop faces, and planar B-spline SubD/NURBS faces are recognized directly by Hole.
- Solid chamfer edge profiles support editable feature history alongside rolling-ball fillets (including G2 curvature-continuous fillets with canonical face numbering and tangent miters, fillet rollover with top-edge preservation, L-shape closed top-loop miters, and custom 90° threads).
- Thin Extrude builds uniform-wall solids from both open and closed sketch profiles, including drafted terminations onto oblique target planes.
- Remove History freezes a solid body into a clean base feature when you want to detach or simplify upstream history.
- Draft supports arbitrary sketch planes, non-tangent line-arc joints, holed regions, and adjacent planar wall groups while preserving exact analytic/NURBS surfaces; Shell after Fillet is also supported on drafted extrusions.
- Open NURBS sweeps and general 3D sweep curves emit smooth B-spline skins and support in-place path edits from feature history; both Sweep and Loft accept multi-loop (holed) sketches, and Loft also accepts flat solid faces directly.
- Two-guide lofts are qualified beyond rectangular profiles across general smooth and multi-segment profile chains, with minimum-twist seam alignment on mixed-profile circular lofts.
- Conserved solid splits support constant-X, constant-Z, and oblique planar cuts while conserving exact solid volume, refusing out-of-envelope or unreachable cuts cleanly, and preserving split-face references across save/open round-trips and assembly flattening.
- Feature patterns and transformed copies generalize beyond difference cuts with zero-effect diagnostics and 360° circular-pattern overlap warnings; curve-driven body patterns support tangent-following, surface-normal, and bank-twist alignment.
- Sheet metal flange length and angle drag handles orient automatically to the selected sheet edge, sheet metal supports Path Flange and Formed Beads alongside standard bends, and profile reliefs and weld beads are stored natively in `.bcad` documents.

### Extended construction planes

Beyond the default XY/XZ/YZ planes and flat face sketches, Studio supports five extended construction planes: tangent plane, plane at angle, 3-point plane, midplane (preserving shallow nonparallel tilts), and plane along path.

### Freeform surfacing, direct editing and reverse engineering

- Freeform surfacing tools build and edit open B-Rep sheets with surface patch, ruled surface, trim/extend surface, boundary fill, and open-sheet STEP round-trip support.
- Project curve onto surface creates exact 3D wall-riding curves, while conformal surface emboss, deboss, and split-face project features cleanly onto curved faces (refusing partial solid intersections).
- Direct face transform edits move or rotate faces while validating adjacent loops, and SubD surfaces expose configurable refinement steps.
- Reverse engineering converts imported triangle meshes into analytic B-Rep solids and fits exact section curves directly in the browser.

### Injection-molded enclosure features and CNC joinery

- Enclosure design tools generate parametric mounting bosses, lip-and-groove joints, snap-fit hooks, and vent/grill arrays directly on solid shells.
- Fabrication joinery tools build tab-and-slot, finger-joint, and CNC dogbone corner reliefs with clearance validation that refuses overlapping clearance-expanded slots.

## Patterns and Booleans

- **Linear pattern** (<kbd>P</kbd>), **Circular pattern** and **Mirror** (<kbd>M</kbd>) copy a body in a row, round
  an axis or across a plane. **Duplicate** (<kbd>⌘</kbd> <kbd>D</kbd>) makes one copy.
- **Union** (<kbd>U</kbd>), **Subtract** (<kbd>D</kbd>) and **Intersect** (<kbd>I</kbd>) combine two picked bodies.
  Results can be combined again, and a hole can go into a combined body.

Two bodies that touch only along an edge or at a point stay two bodies after a union; the manufacturing checks warn
that they only touch, and exports keep them as separate pieces.

See [Boolean operations](/packages/cad/robustness#boolean-operations) for the set rules, a tested example, and how the
kernel chooses and runs its prismatic, polyhedral, curved-surface or mixed mesh algorithm.

## Machine elements

**Spur gear** (and helical), **Meshing gear**, **Gear rack**, **Cam**, **Shaft**, **Key**, **Keyway**,
**Dowel pin**, **Retaining ring**, **Bearing**, **Coupling**, **O-ring gland** and **Connector opening**.

**Pulley**, **Sprocket** and **Belt or chain** work from your own belt and chain rows; none are built in.

**Mount** fixes a motor, a servo or a bearing unit to a flat face facing ±X, ±Y or ±Z, as one of your `mounts` rows
says (see [Shop rows](/studio/rows)):

- **Where.** Pick the row, then place its output axis with the two **Axis at** values, and **Turn** it a quarter at a
  time. **Pilot** is **Through**, or a recess of its depth.
- **What it cuts.** Ordinary features: the bolt holes, the pilot and the shaft's clearance hole, or a servo's body cut
  through the face. The row the mount came from stays loaded while it is used.
- **What is refused, never clipped.**
  - A mount that goes off the face, a recess as deep as the plate, or a bearing that isn't loaded or has another bore
    is refused with `[MOUNT_RANGE]`.
  - A face that isn't flat and square to an axis is refused with `[MOUNT_FACE]`.
  - A row that isn't loaded is refused with `[MOUNT_ROW]`.
- **The axis.**
  - The result reports the output axis, for a mate or a tool frame.
  - A concentric mate on the pilot puts a revolute joint on the motor's axis.
  - No frame is made automatically.
- **Loading the rows.** The Library can't load mount rows yet. Attach the file in the chat and ask the agent to load it,
  then run **Mount** from the command palette.
**Fit class** and **Fit pair** (under Inspect) declare tolerance classes and fits, with clearances from your tables.

## Sheet metal, frames and smooth shapes

### Sheet metal

- **Sheet plate** and **Sheet profile** start a sheet-metal part. **Flange** adds a bend along a straight edge (with optional `cornerOverlap` `butt`/`partial`/`full`),
  **Path flange** sweeps a flange along connected lines and tangent arcs, **Bead** forms a stiffening rib along a
  path on a planar sheet face, **Perforate** punches hex, round, square, or slotted whole-hole arrays inside a planar sheet face or closed sketch boundary, and **Corner relief** cuts a corner free.
- **The sheet's rules.** Each part carries its thickness, its bends' inner radius and its K-factor.
  - The prefilled rules (1.5 mm, R = T, K 0.5) are estimates, not material data, and their labels say so.
  - A bend table you load (the `bend` rows; see [Shop rows](/studio/rows)) gives each bend's K instead.
- **The flat pattern.** A sheet body's properties show its **Flat pattern** size. **Show the flat pattern** draws it
  to scale: the outline, and each bend's centre line dashed, up and down in two colours, with its note. **Export flat
  DXF** writes it as DXF 2000 or R12.

### Frames

**Frame**, **Structural member**, **Gusset** and **End cap** build welded frames. See
[Frames and weldments](/studio/frames).

### Band surface

**Band surface** joins two edge chains of two bodies with an exact ruled sheet that stays in step with them. Select
the first chain (its edges, or a face for all its edges), choose **Band surface**, then click the second chain; both
chains are open or both closed. Chains follow tangent edges by default (set **Chain** to **Single edge** to turn that off);
clicking an edge again removes it. Unequal edge counts are paired by normalized length. **Flip** runs the second chain
the other way. In the History edit, **Re-pick** replaces one side with your next clicks (a body made at or after the
band cannot be picked: roll back first). The band's bodies stay bodies, and the sheet reports its boundary deviation
from the source edges.

The band stores the edges' persistent names and never follows a renamed edge on its own: a lost or moved edge refuses
a lost or moved edge refuses the edit with the reason, a saved file that no longer has one opens with the band held (its reason shown) while the rest builds, and only your explicit choice in the reference decisions names another edge. A band cannot be placed in
an assembly or a library part yet, and STEP export leaves the band sheet out and says so (the facade's STEP call refuses instead). Band thickening waits on exact thicken and is refused until then; a raw
`band-surface` node is accepted through the checked `add_features`, with no chat command or facade verb yet.

### Freeform surfaces and boundary solids

Complete freeform sheet workflows and turn enclosed sheets into solids:

- **Surface patch** fills a closed 3D edge loop (2 to N sides) with a C0 or G1 smooth patch sheet (`continuity`, optional `bulge`).
- **Ruled surface** sweeps straight rulings of a given **Length** and **Draft** angle along a selected edge chain or curves in `normal`, `tangent`, or explicit direction mode, with mitered or split corners.
- **Trim surface** cuts a sheet body against an intersecting body, plane, or curve tool while keeping the selected side (and leaving solid cutter tools intact).
- **Extend surface** lengthens open sheet boundary edges in **Linear (G1 tangent)** or **Natural (G2 curved)** mode along surface curvature.
- **Boundary fill** finds all enclosed 3D volume cells partitioned by 2 or more intersecting surfaces, solids, or planes, and materializes selected cells into a watertight solid (optionally consuming source sheets).

### SubD and the cage editor

**SubD box**, **SubD tube** and **SubD torus** make smooth bodies from a subdivision cage, with exact B-spline faces.

![A SubD box: one smooth body from a box cage](/shots/studio/features/subd-box.jpg)

**Edit cage**, from the command palette, opens the **Cage editor** on a SubD feature:

- **Pick** vertices, edges or faces with <kbd>1</kbd>, <kbd>2</kbd> and <kbd>3</kbd>. Double-click an edge for its
  loop, and Alt-double-click for its ring.
- **Move** what is picked with the gizmo. Holding <kbd>Shift</kbd> as a drag starts extrudes instead.
- **Show** the cage as **Box** or **Smooth** (<kbd>Tab</kbd>).
- **Operations** on the picked items:

  | Operation | Key | What it does |
  |---|---|---|
  | **Extrude** | <kbd>E</kbd> | The picked faces, or boundary edges, out as a new region |
  | **Insert loop** | <kbd>L</kbd> | An edge loop across the ring through the picked edge |
  | **Bridge** | <kbd>B</kbd> | Quads between two boundary loops of as many edges |
  | **Fill** | <kbd>F</kbd> | One face over a hole |
  | **Weld** | <kbd>W</kbd> | The picked vertices merged at their middle; **Weld near** merges those within 0.01 mm |
  | **Crease** | <kbd>C</kbd> | The picked edges made sharp; **Smooth edges** takes creases off |
  | **Delete** | <kbd>⌫</kbd> | The picked faces removed, leaving a hole |

- **Mirror** the cage **Across X**, **Y** or **Z**, or **None**.
- **Checks.** The panel says what the cage's checks flag.
- **Undo, Done and Cancel.** <kbd>⌘</kbd> <kbd>Z</kbd> steps back within the session. **Done** (<kbd>Enter</kbd>)
  writes the cage as one step of the part's history; **Cancel** (<kbd>Esc</kbd>) leaves it as it was.

Moving vertices is a value edit of the feature; changing its faces or creases changes its structure. This matters
for what the agent may change directly (see [Proposals and autonomy](/agent/proposals)).

### From a picture

Attach an image in the chat, such as a logo, a character or an icon, and ask the agent to build it:

- **Tracing.** The studio traces the image into outlines: the background is found, and the foreground is split into a
  few flat colours, each with its holes.
- **Building.** The agent extrudes or inflates a traced layer, at the width you ask for.
- **A draft.** Features made from a picture are a draft. Their dimensions stay unconfirmed until you confirm them,
  and an export says the part is a draft. See [Designing with the agent](/agent/).

## Inspect

**Measure** (<kbd>Shift</kbd> <kbd>M</kbd>) gives distances, angles and sizes between picked faces and edges.
**Interference** shows where bodies overlap, and by how much.

## Editing and the history

- Click a feature in the history to open it in the feature editor, change its values or what it is built on, and
  apply. The features after it rebuild.
- A sketch a feature is made from can be changed in the feature editor too.
- <kbd>⌘</kbd> <kbd>Z</kbd> and <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>Z</kbd> step back and forward.
- When a change can't be built, the HUD says why before you apply it.
