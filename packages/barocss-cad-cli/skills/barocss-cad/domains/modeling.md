# BaroCSS CAD — Parametric 3D Modeling Skill

Use this skill when building or modifying 3D solid parts (`box`, `cylinder`, `sphere`, `extrude`, `revolve`, `sweep`, `loft`, `boolean`, `fillet`, `chamfer`, `shell`, `draft`, `hole`, `pattern`, direct face edits).

## Workflow
1. **Drive geometry with named parameters**: call `parameter_set` first (`width`, `depth`, `height`, `wall`, `fillet_r`, `hole_d`) so downstream feature edits rebuild cleanly.
2. **Inspect schemas before complex ops**: call `commands_schemas` (filtered by command id) for exact field names and selection requirements.
3. **Feature ordering best practices**:
   - Build primary massing (`extrude`, `revolve`, `sweep`, `loft`) first.
   - Apply major Boolean cuts/pockets and `shell` before cosmetic edge finishes.
   - Apply `fillet` and `chamfer` last, keeping radius strictly below half the smallest adjacent wall or edge length.
4. **Concurrency safety**: pass `expectedRevision` from `export_snapshot` / `doc_open` when editing an existing part so concurrent Studio edits never silently overwrite each other.
5. **Verify**: run `check` (`exitCode === 0`) and `render_preview` (`iso`, `front`, `top`, `right`).

## Common Refusal Recovery
- `FILLET_RADIUS_TOO_LARGE` / `CHAMFER_ANGLE_EXCEEDS_CORNER`: reduce radius/distance or reorder finish after Boolean cuts.
- `SHELL_SELF_INTERSECT`: keep `thickness` below minimum concave curvature radius or shell before adding internal ribs.
- `BOOLEAN_COPLANAR` / `NON_MANIFOLD`: extend cutting tools cleanly past boundary faces (`+1 mm` overcut) to avoid zero-thickness tangency.
