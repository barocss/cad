# D2361 — Sweep along a rational rail with two double knots

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `8da08ea9ba42661fbc33947af0fb653819caddbd`.

The original fitted Sweep refuses the three-span R1 D-section rail with double knots at 5 and 9. The common-weight rail with the same poles and knots exceeds the 0.005 mm target at 0.08034 mm. Headed Studio reproduces both outcomes.

## Decision

Admit both double knots under the existing positive-weight, clamped cubic rail checks. Insert the two authored knots exactly in homogeneous coordinates for the same source clearance proof. Keep the original source parameter and the two curvature jumps.

At both joins, use quintic knots of multiplicity five. Fit all three carriers together so adjacent walls share exact sections. Give each carrier up to two additional interior knots if the first fit misses tolerance. The largest working track has 22 poles and divides into three native carriers with at most eight poles each. Keep the full fitted-solid separation and injectivity checks. Keep the first fit for common-weight rails and use the split fit when it misses tolerance.

Sew adjacent carriers on the exact section edges. Require matching vertices and curve coefficients. Keep only the exterior caps. The existing two-carrier case uses the same assembly and keeps its face names and order.

## Verification

- **PASS — source clearance.** Independent exact arithmetic verifies the same location and velocity on both sides of each joint. The acceleration changes by about 2.847 at 5 and 2.546 at 9 in the source parameter. All 324 ordered velocity coefficient comparisons and 12 curvature ranges pass the sufficient bound at a 2 mm radius. The actual R200 section still refuses at its first fold.
- **PASS — native fit and topology.** Independent RK4 frame and surface witnesses give 0.003274658 mm maximum deviation against 0.005 mm. The product reports 0.003241547 mm over 193 stations. The native volume is 103.187399702 mm³. Independent Simpson integration gives 103.187511305 mm³. The two section boundaries are exact. Each has three edges with twin coedges, opposite senses and bound parameter curves. Maximum sampled normal angles are 0.08535° and 0.06443°. The closed shell has 11 faces, 21 edges, 12 vertices and 42 coedges. The common-weight control also passes through the split fit. Serialization restores both the native result and the fit report for the rational case.
- **PASS — desktop Studio and local MCP.** Headed Chrome passes Preview, Cancel, Apply, Undo/Redo, project Save and fresh Open. The R200 fold disables Apply. The local MCP direct apply and self-approval refuse. Manual Apply, fresh Open and explicit Studio approval yield native digest `d336152a7231310197cb2e8776efe9f69294d0d79f3585349c80317128696a83`. Tessellation at 12 segments per quarter gives 14,948 triangles with zero open or nonmanifold edges by exact position. All 1,348 frozen source entries match after Studio closes. No page or console errors were recorded.
- **PASS — feature checks.** Kernel 74 existing and 3 new, Model 33 and Studio 29. Types, scoped lint, the production Studio build and whitespace checks pass. Ten earlier native fixtures and three legacy Sweep fingerprints match the exact parent.
- **PASS — full kernel.** Node 22.19.0 runs 3,446 kernel tests. 3,444 pass, zero fail and two existing tests are skipped.
- **FAIL — retained attempts and policy.** The 16-pole trial gave 0.008304 mm. The bounded carrier refinement meets the original tolerance. The code-shape check still reports the same 21 inherited findings.
- **NOT_RUN — outside this acceptance.** A triple knot on a three-span rail, longer rational rails, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/check-validated-series.sh"
```
