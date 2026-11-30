# D2379 — Add a fixed world direction to fitted closed cubic Sweep

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#786](https://github.com/barocss/cad/issues/786) · Base `16b2ddee4a628e86632984ddb0cc72404dfeb1f1`.

## Decision

Save the original three world direction components with the fixed frame. Normalize the direction without depending on its magnitude. At each station, project the unit direction onto the plane perpendicular to the rail tangent and use the projection for section X. Differentiate the normalized projection using the same operation as the section guide.

On each extracted Bézier span, bound the cross product of the constant unit direction and the quadratic velocity. Check its Bernstein hull over the whole interval, with bounded subdivision and a numerical guard. The reported minimum is dimensionless and applies to the extracted cubic. Refuse any interval whose transversality cannot be established. Keep the existing rail clearance, fitted injectivity and native topology checks.

Studio and the local Agent use `sweepFrame: fixed` and three world components. The initial direction is +Z. The direction controls appear with the fixed frame. A frame and its components can be edited together with the current revision. Fixed and Frenet each exclude a section guide. Guide edits and previous saved defaults retain their existing behavior.

## Evidence

- Native tests compare +Z and the oblique direction [−1, 2, 4] against independent station positions and a derivative estimated from the original cubic. Each has a strict-valid ring, a closed seam with matching derivatives, stable edge names and identical native geometry after save and reopen.
- A direction parallel to the original rail at parameter 0.413 is refused between two of the fitted stations. The kernel also rejects the opposite direction, an endpoint tangent, a zero vector, a nonnumeric component and a simultaneous guide. The projection bound for the accepted oblique direction is 0.0785203516.
- Desktop Studio refuses the between-station tangent with Apply disabled, previews an oblique direction, and preserves the original rail during the History edit. It measures four native seam edges at 0°. Undo, Redo and fresh Open preserve the accepted direction. The local Agent's revision-checked direction edit uses the same topology and matches the result after proposal approval.

- A separate strict native control combines the oblique fixed direction, −25° midpoint twist, 1.2 midpoint scale and a rotated square opening. It has two closed shells, 128 faces and 256 edges.

## Validation

The first desktop attempt found missing direction controls when switching the saved automatic frame to fixed. Return the new numeric fields from History and clear the values when changing frames. A repeated desktop run verifies the controls, including an Automatic → Fixed reset of the direction inputs.

- PASS — CAD build, 78 focused kernel tests, 9 focused Studio tests, affected ESLint, Model types and Studio production build. The Model Sweep selection passes 42 cases.
- PASS — Node 22.19.0 runs 3,488 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,486 pass, zero fail and two existing tests are skipped.
- FAIL — The inherited Model robot-collision time discrepancy and the existing 21 code-shape findings reproduce. There are zero new code-shape entries.
- NOT_RUN — Mobile, external readers, hosted inference, the distinct binormal frame, and all-curve certification beyond the admitted fitted cubic rail.

Evidence stays outside Git. Issue #786 links the actual Studio scenes. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
