# D2359 — Sweep along a three-span rational cubic

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `367e7857a66e99f2072d3cfc606f83f4f5c5c721`.

The original rational six-pole spline refused as `OPEN_SWEEP_RAIL` with simple interior knots at 5 and 9. Headed Studio disabled Apply and preserved the document. The common-weight form of the same rail already produced a preview.

## Decision

Admit a clamped rational cubic with two simple interior knots. Insert each knot twice in homogeneous integers under one existing proof budget. Use the same exact knot-insertion routine for the rational rail and for the existing quintic fitted-chart proof. Check forward direction across all three spans and section curvature clearance on their 12 subdivisions. Keep the authored knots, weights, poles and parameter domain in the document and frame evaluator. At the start, the second knot controls the contribution of the third pole to the normal acceleration.

Use both authored interior values in the fitted wall knots under the existing 16-pole wall cap. Measure the fit over 193 distinct stations, including both joins. The existing independent fitted-solid clearance and strict topology checks still apply.

## Verification

- **PASS — source truth and native fit.** Independent homogeneous evaluation gives matching C0, C1 and C2 at both authored joins. The exact radius-2 clearance audit passes across the 12 subdivisions and all 171 pairs of forward-direction coefficients. Independent integration gives 63.03868981939447 mm length and 99.02094241426768 mm³ volume. The native solid gives 99.02065590578823 mm³. At 9,225 independent section witnesses the maximum measured deviation is 0.004355713259170319 mm against the 0.005 mm target. The two original knots give deviations of 0.001933995775410648 mm and 0.001157994949522119 mm. The native fit reports 0.00436758260319486 mm across three nonzero spans and 193 stations. The strict solid has five faces, nine edges, six vertices and 18 bound coedge uses.
- **PASS — refusals and legacy controls.** A returning three-span rail refuses when the whole rail cannot prove section separation. The R100 section refuses for unproved clearance without claiming an initial fold. The R200 control crosses the independently measured curvature center and refuses as `SWEEP_SELF_INTERSECTS`. Existing one- and two-span rational fixtures and simpler polynomial fixtures match their exact-parent native output byte for byte. The accepted three-span polynomial control and the straight disk, quarter-arc disk and open square helix fingerprints match the same parent.
- **PASS — desktop Studio and local MCP.** Headed Chrome WebGPU verifies Preview, Cancel, Apply, Undo/Redo, and project Save, Close and fresh Open. The history editor shows the fitted inputs after reopening. The R200 fold disables Apply. Direct local MCP application and self-approval refuse. Manual Apply, fresh Open and explicit Studio approval share digest `569b84eae761dd6b915de8186b276bd6421f650215e9950389aacedecab8f254`. Tessellation at 12 segments per quarter gives five meshed faces and 19,096 triangles with zero edges of nonmanifold incidence by exact position. All 1,348 frozen source entries match after Studio closes, with zero console or page errors.
- **PASS — focused checks.** Kernel 70, Model 33 and Studio 29. Scoped lint, types, the Studio production build and whitespace checks pass.
- **PASS — full kernel.** Node 22.19.0 runs 3,439 kernel tests. 3,437 pass, zero fail and two existing tests are skipped.
- **FAIL — retained prior behavior and policy.** The original rational path refused as reproduced above. The unchanged set of 21 code-shape findings still makes the policy command fail.
- **NOT_RUN — outside this acceptance.** Mixed knot multiplicities on a three-span rail, longer rational rails, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
