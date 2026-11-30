# D2356 — Sweep a mixed section across a rational cubic join

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `8d2c7fe7198e1c60d90567c448071ab22f2020f3`.

The original kernel refused a nonplanar rational rail with two cubic spans as `OPEN_SWEEP_RAIL`. Headed Studio left Apply disabled and preserved the part. The same rail poles and knots with uniform weights produced a preview successfully.

## Decision

Admit two authored cubic Bézier spans with positive weights, seven poles and knot multiplicities [4, 3, 4]. Keep the original rail parameters and check physical velocity on both sides of the join. Compare the exact stored knot widths and weighted control-point differences. A match in tangent direction with a different speed refuses the input.

Check the positive inner-product margin across all velocity coefficients from both spans in one pass. The per-span curvature proof uses four exact homogeneous subdivisions for each span under one existing proof budget. The existing fitted-solid clearance and strict B-rep validation still run. The fitter samples each original knot interval and uses one station at the join. At that knot the general derivative evaluator refuses multiplicity three, so the fitter uses the proved common derivative from the authored endpoint.

## Verification

- **PASS — independent native geometry.** The authored intervals are [2, 5] and [5, 11]. The two spans meet at (30, 4, 2) mm and share the authored velocity (10, 2, 2). Independent homogeneous evaluation and Bishop-frame integration give a length of 97.46562198876248 mm and ideal volume of 153.098641008728 mm³. The fitted solid measures 153.09878900172217 mm³. Independent section witnesses give maximum deviation 0.004999593632963784 mm and sampled deviation at the join 0.004303760067046342 mm. The native fit reports 0.004982533729747913 mm against a target of 0.005 mm, with 129 stations and 11 fitted spans. The strict B-rep has one shell, five faces, nine edges and six vertices. The estimated fit error applies to the measured points.
- **PASS — negative and unchanged controls.** Changing the adjoining weight or the final knot changes the authored speed while preserving direction. Both cases refuse. A separate rail passes curvature and separation checks on each span alone but refuses when the whole rail turns back. The D2355 one-span rational result and the two-span polynomial control match their exact parent byte for byte. Straight disk, quarter-arc disk and square helix fingerprints also match.
- **PASS — desktop Studio and local MCP.** Headed Chrome WebGPU shows the velocity mismatch with Apply disabled. The accepted shape passes Preview, Cancel, Apply, Undo/Redo, and project Save, Close and fresh Open. The history editor shows the fitted inputs after reopening. Local MCP direct Apply and self-approval refuse the change. Explicit Studio approval, manual Apply and fresh Open share native digest `ac430f4675140b2424fdb889978c74ea7bf660161bf97a3ddd91dceb84275620`. The final run freezes and rechecks 1,346 source entries with zero page or console errors.
- **PASS — focused checks.** Kernel 61, Model 33 and Studio 29. Scoped lint, type checks, the Studio production build and the diff whitespace check pass.
- **PASS — full kernel.** Node 22.19.0 runs 3,430 kernel tests. 3,428 pass, zero fail and two existing tests are skipped.
- **FAIL — preliminary checks and existing policy.** The first candidate asked the generic derivative evaluator for a derivative at the triple knot, which raised its C0 refusal despite the proved match. The local join evaluation resolves that refusal. The preliminary spread finding in the code-shape check was removed. The same 21 inherited policy findings remain.
- **NOT_RUN — outside this acceptance.** Generic rational B-spline knot extraction, longer rational rails, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
