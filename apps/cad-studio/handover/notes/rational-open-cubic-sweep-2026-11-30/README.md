# D2355 — Sweep a mixed section along a rational open cubic

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `7370ed522296c569f91ca389d8720f1b5d2393e6`.

The original kernel refused the nonplanar rail as `OPEN_SWEEP_RAIL` when its four positive weights differed. The same control points with uniform weights produced a strict-valid D-section Sweep. The rational case uses the original knot interval [2, 5], poles (0, 0, 0), (14, 0, 0), (29, 6, 0), (45, 9, 6) mm, and weights [1, 0.75, 1.25, 1].

## Decision

Admit one clamped cubic span with four positive weights. Evaluate its position and tangent at the authored parameters and fit the section tracks with the existing rotation-minimizing frame. Preserve the original section weights, edge identities and parameter curves. The same fitted track and strict B-rep checks apply before the model is published.

Use homogeneous Bernstein coefficients from the original binary64 inputs to establish a common forward direction and bound the section radius against the rail curvature. The proof uses exact integer arithmetic and four bounded subintervals. A proof that exceeds 16,384 bits or 100,000 operations, or cannot establish clearance, refuses the result. The initial fold check uses the acceleration term normal to the tangent. Removing the tangent component from that calculation avoids floating-point cancellation when the weight ratios are large.

## Verification

- **PASS — independent native geometry.** The R1 D-section has area π/2 mm². Independent homogeneous de Casteljau, Bishop-frame integration and length quadrature give rail length 46.66328252049868 mm and ideal volume 73.2985127793 mm³. The native volume is 73.29768121002314 mm³. At 3,075 off-grid points the maximum same-parameter deviation is 0.003409879631912813 mm. The fit report gives a sampled deviation of 0.003412940034639457 mm against a 0.005 mm target over three fitted spans and 65 frame stations. Strict validation reports five faces, nine edges, six vertices and genus zero. It checks the two planar caps and all shared edge uses.
- **PASS — independent second rail and controls.** A separate four-pole fixture with weights [1, 9/8, 7/8, 5/4] has a sampled deviation of 0.00010574945038033502 mm and native volume 189.69104135922314 mm³ against 189.691043043197 mm³. Doubling every weight leaves the result byte identical. The exact-parent uniform-weight fixture and the straight disk, quarter-arc disk and open square helix fingerprints are unchanged. A true oversized-section fold, an uncertified return, multiple unequal-weight spans and the extreme-weight false-fold case all produce their expected refusal codes.
- **PASS — desktop Studio and local MCP.** On headed Chrome WebGPU the folded shape disables Apply. The accepted shape passes Preview, Cancel, Apply, Undo/Redo, and project Save, Close and fresh Open. The history editor opens the fitted Sweep inputs after reopening. Direct application and self-approval through the local MCP proposal path are refused. Explicit user approval in Studio produces the same native shape and fit as the manual Apply and reopened document. All three native receipts share digest `7021b8764007e639c54dbb1a823d1be7e5e094357803d3931e3ef287f34f9e5c`. The final run freezes and rechecks 1,346 source entries with zero page or console errors.
- **PASS — focused checks.** Kernel 58, Model 33 and Studio 29. Scoped lint, kernel and consumer types, the Studio production build and the diff whitespace check pass.
- **PASS — full kernel.** Node 22.19.0 runs 3,427 kernel tests. 3,425 pass, zero fail and two existing tests are skipped.
- **FAIL — preliminary checks and existing policy.** The first implementation reported `SWEEP_SELF_INTERSECTS` for a synthetic high-weight-ratio curve with independent initial corner projection 0.9999999000000002. The corrected code returns `OPEN_SWEEP_CLEARANCE` because it cannot establish whole-rail clearance. An older helix fingerprint differed from the current parent. Exact-parent and candidate reruns have the same fingerprint `6917838e83bf9193`. The code-shape policy still reports the same 21 inherited findings and zero new findings.
- **NOT_RUN — outside this acceptance.** General rational multi-span geometry, mobile, hosted model inference, external exchange and release. Open #785 retains the broader rail and profile scope.

```sh
node --version
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
