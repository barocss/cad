# Direct Modeling, Pivot Face & History-Free Editing

Modify existing B-rep solids and imported STEP parts directly by pushing, rotating, pivoting, replacing, or deleting faces — without digging back through upstream sketches. When you want to freeze a complex parametric tree into a lightweight standalone body, use **Remove History**, or combine open freeform patches into solids with **Boundary fill** and the **Direct Geometry** panel.

## 1. Direct Face Editing (**Solid → Face tools**)

All six direct face and history tools live inside the **Face tools** split menu on the **Solid** ribbon:

| Command | Selection precondition | Key HUD options & behavior |
|---|---|---|
| **Offset face** | 1+ faces on a box, drafted extrusion, straight polygon extrusion, through-hole plate, or prior offset | Offsets planar, cylindrical, or conical faces along their outward/inward normal and cleanly re-intersects neighboring walls |
| **Replace face** | 1 source face + 1 target reference plane or planar face | Extends or trims the solid so the source face conforms flush to the target plane |
| **Transform face** | 1+ faces on a solid | Three modes: **Translate** (`Offset X/Y/Z`), **Rotate** (`Pivot X/Y/Z`, `Axis X/Y/Z`, `Angle`), and **Normal offset** (`Normal distance`) |
| **Delete face** | 1+ faces (e.g. a pocket, fillet chain, boss, or hole wall) | Removes the selected faces and heals surrounding faces back into a closed, watertight solid |
| **Pivot face** | 1 planar stock face + <kbd>Shift</kbd>-select 1 of its straight hinge edges | Hinges the planar face around the picked straight edge by **Angle** (`-45°` to `+45°`) with a live 3D angle handle — ideal for beveled stock ramps and chamfered mounting pads |
| **Remove History** | 1 solid body | Freezes the evaluated B-rep into a standalone **Base feature** (`base-feature`), collapsing upstream history nodes for fast downstream direct edits or clean STEP sharing |

![Direct Face Editing in Studio: a solid block widened with Offset face (+8 mm) and ramped with Transform face (Rotate 16°), with the Solid → Face tools split menu open showing Offset face, Replace face, Transform face, Delete face, Pivot face, and Remove History](/shots/studio/modeling/part4-datums-direct/stage-02-direct-face-edit.jpg)

### Pivot face vs. Transform face (Rotate) vs. Draft

- Use **Pivot face** when you have rectangular stock (or an original convex polygon wall) and want to tilt a planar face around one of its own straight edges — simply pick the face, <kbd>Shift</kbd>-click the hinge edge, and drag the live angle handle (`-45°..+45°`).
- Use **Transform face → Rotate** when you need an arbitrary 3D pivot point (`Pivot X/Y/Z`) or custom rotation axis (`Axis X/Y/Z`) that does not lie on an existing stock edge.
- Use **Draft** when tapering multiple vertical mold walls simultaneously relative to a single pull axis and neutral plane.

### When to use Remove History (`base-feature`)

- **Defeaturing / clean handoff**: Freeze a deep 40-feature tree into a single exact B-rep `base-feature` while keeping downstream direct edits (`Delete face`, `Offset face`, `Hole`, `Fillet`) lightweight.
- **Reversible via Undo**: **Remove History** is a regular history commit — pressing <kbd>⌘Z</kbd> restores your full upstream feature tree in one step.

### Recommended feature order for Direct Face edits

> [!IMPORTANT]
> Apply **Offset face** on prismatic / through-hole / drafted stock *before* rotating faces with **Transform face**, and apply cosmetic **Fillet** / **Chamfer** *after* direct face pushes so edge blends stay crisp and predictable.

## 2. Freeform Direct Geometry & NURBS Curve Editing

For imported IGES/STEP curves, sculptural surfaces, or custom 3D rails outside the parametric sketcher, open the **Direct** inspector panel (`CURVES AND SURFACES` in the left tree):

| Direct panel / tool | What it does | How it connects back to solids |
|---|---|---|
| **Direct Pole Editor** | Move individual 3D NURBS control points (poles) and adjust rational weights live on curves and surfaces | Changes update live; promote surfaces into feature history via **Thicken** or **Sew** |
| **Bridge Curve** | Creates a smooth **G1** (tangent) or **G2** (curvature-continuous) 3D connecting curve between two open curve endpoints or surface edges | Use the bridged curve as a **Sweep** rail, **Loft** guide, or **Direct Fill** boundary |
| **Direct Fill (4-curve patch)** | Fits a smooth Coons/Gordon NURBS surface across 3 or 4 boundary curves with optional tangent/curvature continuity along adjacent surfaces | Close a multi-patch quilt with **Sew** or **Boundary fill** |
| **NURBS Surface Join** | Stitches adjacent NURBS patches along matching boundaries and inspects edge continuity (`G0` gap, `G1` tangent angle, `G2` curvature ratio) | Convert joined watertight quilts into an editable solid via **Sew into a body** |

## 3. Boundary Fill (`boundary-fill`)

When a shape is easiest to define by intersecting **open surfaces**, **construction planes**, and **solid faces** rather than sequential Boolean cuts:

1. Build or position the enclosing open surfaces, planes, or solids so they completely bound one or more closed 3D volumes (every boundary must cross cleanly with no open gaps).
2. Run **Boundary fill** from the Command Palette (<kbd>Space</kbd>) or **Surface** workflow.
3. Select the bounding tools (bodies, open sheets, and/or construction planes) and choose the enclosed cells to keep.
4. Click **Apply** to emit a watertight solid B-rep body directly into your feature tree.

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Pivot face** refuses selection | Only a face was selected without its straight hinge edge, or the face is curved | Pick 1 planar stock face and <kbd>Shift</kbd>-click 1 of its straight edges on the same body |
| **Offset face** refuses after **Transform face** | **Offset face** requires a box, drafted extrusion, straight polygon extrusion, through-hole plate, or prior offset | Apply **Offset face** before **Transform face**, or use **Transform face → Normal offset** instead |
| **Delete face** cannot close the solid | Adjacent surfaces cannot extend to intersect cleanly around the removed region | Select the entire feature face set together (e.g., all walls of a pocket or all faces in a fillet chain) |
| **Boundary fill** finds 0 closed cells | Bounding sheets/planes have a tiny gap and do not fully enclose a volume | Extend open sheets past each other with **Extend surface** before running **Boundary fill** |

## Next playbook

Continue to [Booleans, Patterns & Precision Placement](/studio/modeling/booleans-patterns) or [Freeform NURBS Surfacing & SubD](/studio/modeling/surfacing-subd).
