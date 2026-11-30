# D2360 — Sweep along a rational rail with a simple and a double knot

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `044e4a456b3027fe5c2fddac0c8be33feba6a9c4`.

The original fitted Sweep refused the three-span rational rail with knots at 5 and 9 and the second knot repeated. The same poles and knots with common weights reached the fitter and exceeded the 0.005 mm fit target with 0.06315 mm error. Headed Studio reproduced both refusals.

## Decision

Take the interior multiplicities from the authored knot vector. Exactly insert the simple and double knots in homogeneous coefficients until each has cubic Bézier multiplicity. The same full-rail acute and bounded curvature proof applies to all three source pieces. Use the actual derivative evaluator at the simple and double knots and retain the separate, exactly matched one-sided evaluation for an authored triple knot.

Reserve four fitted quintic knots at the simple join and five at the double join. At most three placements for the remaining interior knot are tried within the existing 16-pole cap. The simple knot stays inside a wall chart. Split the fitted chart at the original double knot and connect the two wall charts by one exact shared section. Keep both exterior caps and proof of regularity and separation. Common-weight paths try their existing fit before the split layout.

## Verification

- **PASS — source and native geometry.** Independent exact arithmetic verifies C2 continuity at the simple knot and C1 continuity at the double knot with different accelerations. All 12 curvature subinterval inequalities and the whole-rail forward-direction condition pass for both orders at radius 1.5 mm. The initial reach test distinguishes the simple-first and double-first rails under the same R100 section. The actual first-knot fold remains a valid refusal on the double-first rail.
- **PASS — simple then double.** The maximum independent deviation is 0.0026873825856078373 mm against a 0.005 mm target. The sampled normal angle across the shared ring is at most 0.07175035322071965 degrees. The native volume is 103.22068538003256 mm³ against 103.22092317119548 mm³ from independent integration.
- **PASS — double then simple.** Repositioning the remaining fit knot into the first source interval gives a maximum independent deviation of 0.003737054077727384 mm against 0.005 mm. The sampled normal angle across the shared ring is at most 0.12145710172034913 degrees. The native volume is 103.20422300963682 mm³ against 103.20426271973918 mm³ by integration.
- **PASS — topology and stored data.** Both results have one strict, closed shell with eight faces, 15 edges and nine vertices. Their three shared-section edges have exact positions and opposite bound coedge uses. Strict checks pass and document serialization restores each B-rep. The original common-weight case also fits by using the split layout after the uniform fit fails.
- **PASS — desktop Studio and local MCP.** Headed Chrome WebGPU verifies Preview, Cancel, Apply, Undo/Redo, and project Save, Close and fresh Open for the simple-first rail. The R200 fold disables Apply. Direct local MCP application and self-approval refuse. Manual Apply, fresh Open and explicit approval share digest `739889d254c5bf9873580981f646cc5e9d7b8927c1751d40b1f467b68b177ac4`. The double-first rail also passes desktop Preview, Apply and Undo/Redo with the native split at 5. Native tessellation at 12 segments per quarter gives 19,778 and 22,550 triangles, respectively, with zero open or nonmanifold mesh edges by exact position. Studio groups matching native wall pieces into display faces. All 1,348 frozen source entries match after Studio closes, with zero console or page errors.
- **PASS — focused checks.** Kernel 74, Model 33 and Studio 29. Types, scoped lint, the Studio production build and whitespace checks pass. Earlier native fixtures of up to three spans and the three legacy Sweep fingerprints match the exact parent.
- **PASS — full kernel.** Node 22.19.0 runs 3,443 kernel tests. 3,441 pass, zero fail and two existing tests are skipped.
- **FAIL — retained initial attempt and policy.** In the double-first case the first extra-knot placement gave approximately 0.01036 mm sampled error. The bounded placement retry passes with the same pole and tolerance limits. The same 21 inherited code-shape findings remain.
- **NOT_RUN — outside this acceptance.** Two double knots, a triple knot on a three-span rail, longer rational input, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
