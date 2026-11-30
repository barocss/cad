# D2376 — Vary twist and scale along a closed cubic Sweep

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#786](https://github.com/barocss/cad/issues/786) · Base `2f7b92763ca378de3ebf12b1449fb55af9df11ca`.

## Decision

Use an independent signed twist and positive scale at the midpoint of the authored knot domain. Both changes follow a cosine weight that is one at the midpoint and zero with zero slope at the seam. The scale starts at one. Twist rotates the current automatic or guided section axes. Apply the angle and scale derivatives to both corner derivatives. Keep the original rail and the square profile.

Bound the swept radius by the largest requested scale before rail clearance. Check the fitted surfaces and the strict native shell separately. The guided and authored section-law modes both use four fitted carriers per span so edits keep the same chart intervals and edge ownership. Existing unguided files without a section law retain their original fit selection.

The document records `sectionLaw.twist` in degrees and `sectionLaw.scale` as a factor. Studio exposes Midpoint twist and Midpoint scale. Local Agent command arguments are `sweepTwist` and `sweepScale`. A local Agent edit checks the submitted part revision. Refuse a zero or negative scale, an excessive twist, and a section that fails clearance.

## Evidence

- Compare neutral, twist only, scale only and both changes against an independent calculation on the original guide and rail. Check positions at fitted joins and between stations. At a nonstationary edit boundary, compare the analytic fitted derivative with an independent finite difference. Check saved kernel part data and reopened native B-rep. Verify the automatic frame separately.
- Actual desktop Studio. Refuse scale zero without changing the document. Apply a 60° midpoint twist on a 2 mm square, then change scale to 1.5 in History. The midpoint width changes from 2 to 3 mm and keeps 60°. The seam width stays 2 mm and its four continuity measurements are 0°. Strict native checks pass on a single genus-one shell with 64 faces and 128 edges.
- Undo, Redo, Save and fresh Open preserve the rail, guide and current section parameters. The reopened native digest matches the applied edit. Local MCP refuses a stale revision and a fresh dry run leaves the file unchanged. Preview and explicit approval in Studio give the same native result as manual editing.
- An independent composite Simpson integration of the original cubic speed times the square of the scale gives 2284.25163 mm³ and 3525.29449 mm³. Measure the actual fitted bodies at 2284.21830 mm³ and 3525.25083 mm³. The largest observed fit deviation is 0.00074888 mm against 0.01 mm. The proof covers these fitted cases and sampled accuracy.

## Validation

- PASS — CAD build, 72 focused kernel tests, 9 focused Studio tests, affected ESLint, Model types and Studio production build. The Model Sweep selection passes 42 cases.
- PASS — Node 22.19.0 runs 3,482 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,480 pass, zero fail and two existing tests are skipped.
- FAIL — The inherited Model robot collision time test has the same numeric discrepancy as the frozen baseline. Code-shape reports 21 inherited findings with no new entries.
- NOT_RUN — Mobile, external readers, hosted inference, profiles with holes and the remaining frame laws.

Evidence stays outside Git. Issue #786 links the actual Studio stages. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
