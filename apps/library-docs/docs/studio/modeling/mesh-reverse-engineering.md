# Mesh, Reverse Engineering & Additive Printing

Turn imported STL, OBJ, or 3D scan meshes back into exact editable B-rep solids; slice mesh sections directly into constrained 2D sketches; simplify and repair faceted scans; and prepare parts for resin or powder 3D printing with **Hollow for printing**, **Fill with a lattice**, **Split to fit the bed**, and **Cell Grid**.

<ModelingVideo
  src="/videos/studio/modeling/mesh-reverse-engineering-deep-dive.mp4"
  poster="/shots/studio/modeling/part5-mesh-parts/stage-01-mesh-cell-grid.jpg"
  caption="Mesh ribbon deep dive: embossed hexagonal Cell Grid grip pad on a solid housing, followed by Hollow for printing + Gyroid TPMS Fill with a lattice infill."
/>

## 1. Mesh ribbon command reference (**Mesh**)

Switch to the **Mesh** tab in the **Design** workspace ribbon to access all seven mesh, reverse-engineering, and additive tools:

| Command | Selection precondition | Key HUD options & behavior |
|---|---|---|
| **Convert to B-Rep** (`convert-mesh-to-cad`) | 1 imported mesh body (STL / OBJ / scan) | Recognizes planar, cylindrical, conical, and spherical faces into a watertight editable B-rep solid exportable to STEP (`Planar angle`, `Smooth angle`, `Unrecognized regions`: `Preserve facets` or `Triangulate planar`) |
| **Fit section curves** (`fit-mesh-section`) | 1 mesh or solid body (not a point cloud) | Slices the body with an `XY`, `XZ`, or `YZ` plane at `Offset` (mm) and fits closed 2D lines, circular arcs, and circles ready for **Extrude** or **Revolve** |
| **Simplify mesh** (`decimate`) | 1 mesh body | Quadric edge-collapse decimation that preserves region boundaries and open edges (`Keep %`, `Max error`, `Crease angle`) |
| **Hollow for printing** (`hollow`) | 1 solid body | Hollows a solid part to uniform `Wall` thickness while keeping its outer surface exact and adding a `Drain Ø` hole into each internal cavity (requires `0 < Voxel ≤ Wall / 2`) |
| **Fill with a lattice** (`lattice`) | 1 hollowed body | Fills a hollowed part with a Gyroid TPMS lattice mesh body inside the exact outer wall (`Cell` mm, `Band k`, `Voxel` mm) with drainage into each empty region |
| **Split to fit the bed** (`split-bed`) | 1 solid body | Cuts an oversized part into printable pieces joined by `Dowel` (separate pin) or `Plug` (integrated pin) connectors (`Pin Ø`, `Pin length`, `Per cut`, `Fit (radial)`, `Wall round a bore`) |
| **Cell Grid** (`cell-grid`) | 1 planar, cylindrical, or curved face | Creates a raised knurl/grip pad (`emboss`) or blind/through perforation array (`diamond`, `hex`, `square`, `circle`) with configurable cell size, wall width, depth, and border margin |

![Mesh ribbon active with an embossed hexagonal Cell Grid grip pad applied directly to the top face of a 72 × 48 × 14 mm housing](/shots/studio/modeling/part5-mesh-parts/stage-01-mesh-cell-grid.jpg)

## 2. Reverse-engineering workflow (STL / OBJ / Point Cloud → Exact STEP)

When starting from a 3D scan (`.ply`, `.xyz`, `.pts`, `.e57`) or triangle mesh (`.stl`, `.obj`):

1. *Inspect & repair*: Open the imported mesh and use the Mesh Repair & Circle Inspector tools to close open boundaries, remove degenerate facets, or measure cylindrical scan bosses.
2. *Simplify if needed*: Run **Simplify mesh** (`Keep %` or `Max error`) on dense multi-million-triangle scans so downstream operations stay responsive.
3. *Choose your B-rep conversion path*:
   - Use **Convert to B-Rep** when the mesh is a prismatic or mechanical part with clean planes, cylinders, cones, and spheres. Once converted, you can run native **Fillet**, **Chamfer**, **Hole**, **Offset face**, and exact STEP export.
   - Use **Fit section curves** when you want clean parametric sketches extracted from cross-sections (`XY`, `XZ`, `YZ` at typed `Offset` mm) to rebuild the part with editable **Extrude**, **Revolve**, or **Loft** features.
4. *Reference datums on scans*: Use **Construct point**, **Construct axis**, and **3-point plane** to establish clean datum frames directly from snapped scan points.

## 3. Additive printing: Hollow, Gyroid TPMS Lattice & Bed Split

Prepare thick solids for SLA resin, SLS nylon, or FFF printing while preserving exact CAD outer tolerances:

1. Start with a single watertight solid body.
2. Run **Hollow for printing** and set `Wall` (e.g. `3` mm), `Voxel` (`≤ Wall / 2`, e.g. `1.2` mm), and `Drain Ø` (`5` mm) so uncured resin or loose powder escapes cleanly.
3. With the hollowed part selected, run **Fill with a lattice** (`Cell`: `9` mm, `Band k`: `0.65`, `Voxel`: `1.2` mm) to generate a separate Gyroid TPMS infill mesh body seated cleanly inside the hollowed shell.
4. Toggle **Ghost** on the outer shell in the Browser tree to inspect the internal Gyroid lattice structure before exporting **3MF** or sending to a slicer.

![Hollow for printing (3 mm wall, Ø5 mm drain) paired with a Gyroid TPMS Fill with a lattice infill body inside the ghosted outer shell](/shots/studio/modeling/part5-mesh-parts/stage-02-hollow-lattice.jpg)

## Common refusals & quick fixes

| Symptom / refusal | Why it happened | How to fix |
|---|---|---|
| **Hollow for printing** refuses `Voxel` size | Voxel resolution `h` exceeds half the wall thickness (`t / 2`) | Lower `Voxel` so `0 < Voxel ≤ Wall / 2` (for example `Wall = 3`, `Voxel = 1.2`) |
| **Fill with a lattice** disabled | The body has not been hollowed yet, or multiple bodies are present | Run **Hollow for printing** on a single body first, then apply **Fill with a lattice** |
| **Convert to B-Rep** or **Simplify mesh** disabled | Selected body is already a native B-rep solid rather than an imported mesh | Import an `.stl` or `.obj` mesh body first |
| **Split to fit the bed** refuses | Part already fits inside the selected printer build volume or multiple bodies are selected | Select one oversized solid body and pick a smaller bed directly from the **Printer** selector inside the **Split to fit the bed** HUD (Studio auto-selects a printer profile whose build volume the body exceeds when none is set) |

## Related guides

- [Plastic enclosures, reliefs & wraps](/studio/modeling/plastic-enclosures)
- [Mechanical parts, shafts & belt drives](/studio/modeling/mechanical-parts)
- [Manufacturing](/studio/manufacturing)
