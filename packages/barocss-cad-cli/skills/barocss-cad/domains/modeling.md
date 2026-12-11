# BaroCSS CAD — Parametric 3D Modeling Skill

Use this skill when building or modifying 3D solid parts (`box`, `cylinder`, `sphere`, `extrude`, `revolve`, `sweep`, `loft`, `boolean`, `fillet`, `chamfer`, `shell`, `draft`, `hole`, `pattern`, direct face edits).

## Workflow
1. **Drive geometry with named parameters**: call `parameter_set` first (`width`, `depth`, `height`, `wall`, `fillet_r`, `hole_d`) so downstream feature edits rebuild cleanly.
2. **Inspect schemas before complex ops**: call `commands_schemas` (filtered by command id) for exact field names and selection requirements.
3. **Feature ordering best practices**:
   - Build primary massing (`extrude`, `revolve`, `sweep`, `loft`) first.
   - Apply major Boolean cuts/pockets and `shell` before cosmetic edge finishes.
   - Apply `fillet` and `chamfer` last, keeping radius strictly below half the smallest adjacent wall or edge length (on thin-walled shelled bodies, `fillet` and `chamfer` commands automatically clamp default preview sizes safely below `t / 2`).
   - **Smooth Overflow (`overflow: 'auto'`)**: when a new `fillet` or `chamfer` must cleanly consume an adjacent narrow bevel or prior fillet strip, pass `overflow: 'auto'` (default `'none'`) in `feature_add` (`command` values or raw `fillet`/`chamfer` node).
   - **Pipe Manifold & Curved-Extrusion Shelling**: `shell` natively hollows intersecting multi-cylinder manifolds (pipe tees, crosses, 60° Y-junctions — opening 1, 2, all caps, or closed hollow) and shells dense extruded ellipses/splines/beziers via fast analytic 2D offset (`< 2 ms`) and compact biarc thin-extrude walls.
   - **Direct 3D Body Edge Surface Extrude**: pass 3D solid edges directly to `surface-extrude` (supporting single-sided, symmetric, and two-sided sheets) to extend flanges or trim sheets without redrawing a sketch.
4. **Concurrency safety**: pass `expectedRevision` from `export_snapshot` / `doc_open` when editing an existing part so concurrent Studio edits never silently overwrite each other.
5. **Verify**: run `check` (`exitCode === 0`) and `render_preview` (`iso`, `front`, `top`, `right`).

## Direct Manipulation & Instant3D Parametric Reverse-Edit
- **Inspect before editing (`inspect_entity_provenance`)**: pass `{ face }` or `{ edge }` (optionally with `dragVector`) to see which upstream feature/sketch/parameter created that 3D entity and preview drag intent (`fillet`, `chamfer`, `slide-face`, `tilt-face`, `maxSafeDistance`).
- **Edit upstream IN PLACE (`edit_upstream_feature`)**: when adjusting an existing extrude height, sketch boundary, hole radius, fillet/chamfer size, or shell wall thickness, call `edit_upstream_feature` with `{ face | edge, value | delta }` (or `{ nodeIndex, path }`). It mutates the upstream node or bound document parameter in place without appending extra history nodes.
- **Direct modeling commits**:
  - `move_edge`: commit an undoable `direct-move-edge` node (`translate`, `slide`, `tilt`, `fillet`, `chamfer`, or auto-classified `dragVector`), supporting `propagation: "tangent-chain" | "face-loop"`, G2 fillets, and `autoReblend: true` to preserve adjacent blends automatically.
  - `move_face`: push/pull a planar face along its normal (`distance`) or translate faces (`offset: [dx, dy, dz]`).
  - `resize_cylinder`: resize cylindrical hole or boss faces directly to a new exact `radius`.

## Common Refusal Recovery
- `FILLET_RADIUS_TOO_LARGE` / `CHAMFER_ANGLE_EXCEEDS_CORNER`: reduce radius/distance or reorder finish after Boolean cuts.
- `SHELL_SELF_INTERSECT`: keep `thickness` below minimum concave curvature radius or shell before adding internal ribs.
- `BOOLEAN_COPLANAR` / `NON_MANIFOLD`: extend cutting tools cleanly past boundary faces (`+1 mm` overcut) to avoid zero-thickness tangency.
