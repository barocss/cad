# D2377 — Carry a centered square opening along a closed cubic Sweep

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#786](https://github.com/barocss/cad/issues/786) · Base `71c506535b3e3bd6efe2935c8a6dade6e65f9a69`.

## Decision

Accept one square opening with the same center as the outer square and positive surrounding wall clearance. Use the minimum section scale to check the clearance. Keep the existing upper bound on the outer radius and certify the same fitted bilinear volume chart. Restrict that chart to the original opening coordinates at every rail parameter. Its restricted face is quadratic in the transverse parameter and quintic along the rail. Compute the middle Bernstein coefficient from the mixed endpoint weights. This admits a rotated square without a separate inner fit.

Sew the two closed shells with exact shared section edges. Orient the inner shell toward the void. Reverse its face and coedge traversal together and retain the canonical pcurve parameters. Use the existing feature prefix and authored hole side tags for the public names. Preserve the outer face and edge names and coefficients.

## Evidence

- Strict native checks pass on guided, twisted and scaled sweeps with both aligned and 45° square openings. The cavity stays within the same injective fitted chart. Independent chart evaluations at seven rail parameters match the inner wall, including between fit stations. Inward normal checks use the direction toward the center of each section.
- Each 16-span result is one solid with two closed genus-one shells, 128 faces and 256 edges. All edge uses have bound pcurves and twins. The original 64 outer faces compare equal with the solid without the opening. Four outer and four inner seam edges meet within the continuity tolerance.
- Mass is three quarters of the matching filled Sweep for both square opening orientations. Independent integration of the rail and authored material section gives 6852.75489 mm³ and 10575.88348 mm³. Fitted native volumes are 6852.65491 mm³ and 10575.75248 mm³. The kernel refuses an eccentric opening, a touching wall, an oversized rotated opening, and multiple openings. Clockwise hole input retains the original side ownership.
- Actual desktop Studio creates the hollow Sweep, changes midpoint scale in History, and exercises the live WebGPU Section view across Y. The outside and inside section widths remain independent of the rail and give 4 and 2 mm at the seam, and 6 and 3 mm at the scaled midpoint. Undo, Redo, Save and fresh Open preserve the native result. A stale local Agent edit is refused. A fresh proposal leaves the file unchanged on dry run and reproduces the History result after explicit approval.

## Validation

The first full suite found one change to the established unsupported-section diagnostic for an open Sweep. Restore the original text. The hollow Sweep native digests, dimensions and material results match across both desktop runs.

- PASS — CAD build, 74 focused kernel tests, 9 focused Studio tests, affected ESLint, Model types and Studio production build. The Model Sweep selection passes 42 cases.
- PASS — Node 22.19.0 runs 3,484 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,482 pass, zero fail and two existing tests are skipped.
- FAIL — The previously recorded Model robot-collision time test has the same numeric discrepancy as the baseline. Code-shape reports the inherited diagnostics with zero new or increased entries. An earlier local candidate recorded three additional findings. The final implementation hoists those constants or avoids the object spread and repeats the checks.
- NOT_RUN — Mobile, exact Section output, external readers, hosted inference, other opening shapes, eccentric holes, and remaining frame laws.

Evidence stays outside Git. Issue #786 links the actual Studio stages. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
