# Fillet, Chamfer & Shell Capability and Refusal Matrix

> Authoritative reference for `@barocss/cad` edge finishing (`edge-finish.ts`, `fillet-section.ts`, `part-finish.ts`) and hollowing (`part-shell.ts`, `general-shell.ts`, `offset-cavity.ts`, `region-shell.ts`). Updated for Issue `#3227`.

---

## 1. Supported Fillet & Chamfer Coverage

| Geometry / Edge Pair | Constant Fillet | Variable / Conic / G2 Fillet | Chamfer (`distance`, `d1/d2`, `distance+angle`) | Implementation Path |
|---|---|---|---|---|
| Straight edge: `plane × plane` (convex & concave) | Supported | Supported (linear/multi-station, conic, G2) | Supported (equal, asymmetric, angle, 3-edge/12-edge box corners) | `straightTool` / `cornerFinish` / `wedgeChamfer` |
| Straight edge: `plane × cylinder` (half-cylinder, D-profile, slot, keyway) | Supported | Rolling-ball chain | **Supported (`#3227`)** — equal, `d1/d2`, `distance+angle` | `translationalTool` (`filletSection` / `chamferSection`) |
| Straight edge: `cylinder × cylinder` (parallel intersecting cylinders) | Supported | Rolling-ball chain | **Supported (`#3227`)** — convex & concave seams | `translationalTool` (`filletSection` / `chamferSection`) |
| Circular edge: `plane × cylinder` (coaxial rim, bore, boss) | Supported | Supported (including open-circular variable) | Supported (equal, asymmetric, angle) | `arcTool` |
| Circular edge: coaxial surfaces of revolution (`cone`, `sphere`, `torus`, `plane`) | Supported | Rolling-ball chain | Small-cap conical frustum rim (`coneTopChamfer`); other curved coaxial pairs refused | `coaxialTool` |
| General curved edges (cylinder tees, oblique intersections, loft/sweep rims) | Supported (closed loops & open chains ending on planes) | Supported | Refused (`chamfers between general faces`) | `ringFillet` (rolling-ball) |
| 3-edge planar corners (all-convex or all-concave, e.g. 12-edge rounded box) | Supported (cached canonical ortho corner template `#3227`) | Two-pass mixed corners supported (equal radius) | Supported (planar corner mitres) | `cornerTool` / `straightTool` |
| Cliff / rollover fillets (`keepTopEdge`, `rollOver`) | Supported | — | Refused (fillet only) | `cliff-fillet.ts` / rolling-ball |
| Faceted / mesh bodies | Refused | Refused | Refused | Guarded in `part-finish.ts` |

---

## 2. Supported Shell & Thicken Coverage

| Target Body / Operation | Closed Cavity | Single Opening | Multiple Openings | Implementation Path |
|---|---|---|---|---|
| Upright extrusion (`rectangle`, `polygon`, `circle`, `loop`, with holes) | Supported | Supported | Supported (including curved side walls via `generalShell` fallback `#3227`) | `hollowOf` → `generalShell` fallback |
| Stepped / multi-slab upright solids (boss on plate, overhang) | Supported | Supported (including step/ledge faces `#3227`) | Supported | `hollowOf` → `generalShell` fallback |
| Filleted / chamfered solids (single-slab, multi-slab, chained finishes, opening borders fillet) | Supported | Supported (`#3227`) | Supported (`#3227`) | Offset-history fast-path → `generalShell` fallback |
| Full-turn revolved solids (360° cup, torus, capsule) | Supported (closed-form mass) | Supported (capsule & straight-wall openings) | Supported (through-capsule barrel) | `shellRevolved` / `openRevolvedCapsuleShell` |
| Partial-turn revolved straight-profile solids (`angle < 360°`, e.g. 180° half-cylinder, 90° annular sector) | **Supported (`#3227`)** | **Supported (`#3227`)** | **Supported (`#3227`)** | `shellRevolved` → `generalShell` fallback |
| Swept solids (straight runs, bends, hollow/holed profiles, side-face openings) | Supported | Supported (ends + planar/cylindrical side walls `#3227`) | Supported (ends + sides `#3227`) | `shellSwept` → `generalShell` fallback |
| General analytic B-Reps (arbitrary planes, cylinders, cones, tori) | Supported | Supported | Supported | `generalShell` (`sharp` & `arc` joins) |
| Smooth freeform / SubD B-Reps | Supported (`offsetCavity`) | Supported (`offsetShell`) | Supported (`offsetShell`) | `offset-cavity.ts` |
| Mixed freeform + planar/cylindrical B-Reps (sharp region boundaries) | Supported | Supported | Supported | `regionShellWithReport` |
| Faceted / mesh solids | Supported (`meshInnerOffset`) | Refused (closed shell only) | Refused | `mesh-offset.ts` |
| Per-face wall thicknesses (`shell-walls`) | Supported (boxes & general per-face) | Supported | Up to 4 openings / general `open` list | `part-box-shell.ts` / `part-per-face-shell.ts` |
| Independent floor / ceiling caps (`floorThickness`, `ceilingThickness`) | Supported (L-extrusion & XY cylinder) | Top (`floorThickness`) / Bottom (`ceilingThickness`) | Refused | `part-shell.ts` / `part-cylinder-shell-caps.ts` |

---

## 3. Typed Refusal Catalog

Every refusal throws a `CadPartError` (or `BrepError` at the B-Rep layer) with a structured category (`SELECTION`, `PARAMETER`, `CAPABILITY`, `INPUT`, `REFERENCE`) and optional `diagnosticCode`.

### 3.1 Edge Finish Refusals (`edge-finish.ts`, `fillet-section.ts`, `part-finish.ts`)

| Diagnostic / Refusal Code | Category | Trigger Condition | Recovery Guidance |
|---|---|---|---|
| `TANGENT_FACES` | `SELECTION` | Selected edge joins two smooth/tangent faces (including revolve seams or existing fillet tangent edges) | Select a sharp (non-tangent) edge |
| `RADIUS_EXCEEDS_FACE` | `PARAMETER` | Fillet setback or chamfer leg exceeds adjacent face reach (`planeReach` / `trueReach`) | Reduce radius/distance or enable `rollOver` where supported |
| `RADIUS_EXCEEDS_CURVATURE` | `PARAMETER` | Fillet radius exceeds adjacent concave cylinder/arc radius, or translational chamfer distance exceeds quarter-arc curvature limit `π·R/2` | Use a smaller radius or chamfer distance |
| `CONTACT_LEAVES_FACE` | `PARAMETER` / `CAPABILITY` | Rolling-ball contact crosses off the supporting face onto a smooth neighbor where the tool cannot close | Reduce radius, or finish the adjacent edge first |
| `VERTEX_BLEND_UNSUPPORTED` | `CAPABILITY` | >3 finished edges meeting at one vertex, unequal radii at mixed convex/concave corners, custom setback at mixed corners, or unchained inside-corner planar mitres | Split into sequential fillet features (≤3 edges per corner) |
| `NOT_ANALYTIC_PAIR` | `CAPABILITY` | Non-analytic face pair outside closed/open rolling-ball chain support | Use a rolling-ball-compatible chain or simplify adjacent surface |
| `APPROX_TOLERANCE_NOT_MET` | `CAPABILITY` | Rolling-ball NURBS approximation could not meet linear tolerance | Reduce radius or check for near-degenerate/sliver adjacent faces |
| `CONE_TOP_CHAMFER_SCOPE` | `CAPABILITY` | Conical chamfer selected on a non-small-cap or partial-circle frustum rim | Use fillet on arbitrary conical rims, or chamfer full small-cap frustum rims |
| *(no code — `chamfers between general faces`)* | `CAPABILITY` | Chamfer on general curved intersection edges (e.g. cylinder-cylinder tee) | Use `fillet` for general curved intersections |
| *(no code — `ending a general fillet`)* | `CAPABILITY` | Open rolling-ball chain terminating on a curved face or multiple non-coplanar faces | Extend selection into a closed loop or end on a single planar face |
| *(no code — `mesh faces`)* | `CAPABILITY` | Fillet or chamfer on faceted mesh bodies | Convert/reconstruct as analytic B-Rep first |

### 3.2 Shell & Thicken Refusals (`part-shell.ts`, `general-shell.ts`, `offset-cavity.ts`, `region-shell.ts`)

| Diagnostic / Refusal Code | Category | Trigger Condition | Recovery Guidance |
|---|---|---|---|
| `SHELL_NO_HOLLOW` | `PARAMETER` | Wall thickness consumes the entire solid (leaves zero cavity volume) | Reduce wall thickness below half the minimum cross-section |
| `SHELL_OPENING_WALL_LIMIT` | `PARAMETER` | Wall thickness closes off the selected opening face | Reduce wall thickness below the reported `limit` |
| `SHELL_NOT_CLOSED` | `CAPABILITY` / `GEOMETRY` | Offset/slab Boolean could not close a strict watertight manifold shell at the requested thickness | Reduce wall thickness or simplify thin/degenerate features |
| `SHELL_VARIABLE_RADIUS` | `CAPABILITY` | Fast-path variable-radius shell where >2 stations, curved chain, or radius drops below wall thickness partway along | Use uniform radius before shell or shell before variable-radius fillet |
| `SHELL_L_NO_CAVITY` / `SHELL_JOIN_WALL_LIMIT` | `PARAMETER` | Explicit `join` or independent cap thickness leaves no valid cavity in orthogonal L-extrusion | Reduce wall thickness below the arm limit |
| `SHELL_CAPS_NO_CAVITY` / `SHELL_FLOOR_NO_CAVITY` / `SHELL_CEILING_NO_CAVITY` | `PARAMETER` | `floorThickness` / `ceilingThickness` leaves no cavity height | Reduce cap thickness(es) |
| *(no code — `mesh body` opening)* | `CAPABILITY` | Shelling a faceted mesh solid with `open` faces | Shell mesh solid closed (no `open` faces) or thicken a mesh sheet |
| *(no code — `full turn`)* | `CAPABILITY` | Partial-turn (`angle < 360°`) revolved solid containing curved arc segments (e.g. partial capsule) | Use a full 360° revolve or straight-profile partial revolve |
| *(no code — `swept body` torus/bend)* | `CAPABILITY` | Opening a toroidal bend face on a circular swept pipe, or closed ends on a pure bend with no straight run | Open end faces on curved circular sweeps, or add straight lead-in/out runs |
| *(no code — explicit `join` / independent caps scope)* | `CAPABILITY` | Explicit `join` or `floorThickness`/`ceilingThickness` on targets outside orthogonal L-extrusions / XY cylinders | Use default shell or `shell-walls` for general per-face thicknesses |
