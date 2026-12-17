# BaroCSS CAD — Assemblies, Mates & Clearance Skill

Use this skill when placing multiple parts, defining rigid transforms or kinematic mates, verifying zero interference, or generating assembly BOMs and exploded views.

## Workflow
1. **Discover instance IDs**: call `export_snapshot` to inspect `"base"` and all placed child `instances` along with per-body bounding boxes, centroids, and mass properties.
2. **Part-scoped edits**: pass `part: "<instanceId>"` (and `expectedRevision`) to `feature_add`, `feature_modify`, or `parameter_set` when modifying a specific sub-part inside an assembly.
3. **Mate & interference verification**:
   - Run `check` to verify every assembly mate solves within tolerance and reports zero solid-solid interference.
   - Leave intentional radial/axial fit clearance (e.g. `0.1`–`0.25 mm` for slip fits, `0.2`–`0.3 mm` for 3D-printed snap fits) so mating bodies never trigger unintended interference.
4. **Visual verification**: inspect `render_preview` across `iso`, `front`, `top`, and `right` views to confirm fastener alignment, port access, and clearance envelopes.
