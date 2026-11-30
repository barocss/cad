# D2363 — Sweep along a four-span rational cubic

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `2aac197b7e6ad5c81bcde837c5af3793d2add3a5`.

Desktop Studio refused the original positive unequal-weight rail with four spans and the three simple knots 5, 8.5 and 12. The common-weight control with the same control points and knots produced a preview. Its native solid, volume and fit report match the original after this change.

## Decision

Admit a clamped rational cubic with four spans when all three interior knots are simple. Reuse exact homogeneous insertion to form one Bézier piece per span. Apply the existing exact curvature test over the 16 quarter ranges and compare the velocity coefficients across the full rail. Keep the source representation and authored parameter values.

Reserve space for each of the three source knots inside every fitted quintic wall. The single wall chart uses 16 poles and retains each authored knot with multiplicity three. The fitter measures the approximate frame and wall position in the original parameter. The independent source rail is C2 at the three joins. Its third derivatives change, so the wall fit is a bounded approximation to the transported section. The material still has one closed shell with the same profile boundaries on both caps.

## Verification

- **PASS — exact source and refusal.** Independent homogeneous de Boor and Bézier calculations agree in 80 coefficient-based samples through D3. At each of the three authored joins, the position, velocity and acceleration agree exactly. All 24 velocity coefficients pass the pairwise forward-direction condition. All 16 ranges prove clearance at 1.500001 mm. The turn-back control fails a full-rail dot product with exact value `−4725/4`. Four spans with a repeated knot remain outside the admission.
- **PASS — fit and native geometry.** Independent deviation is 0.001287291 mm against 0.005 mm, and the product reports 0.001296361 mm over 257 stations. Independent volume is 104.528984559 mm³ and native volume is 104.528675098 mm³. The shell has five faces, nine edges, six vertices and 18 coedges with parameter curves and twins. All three authored interior knots are present in all three wall charts. Save and load restore the exact source, native solid and fit report.
- **PASS — desktop Studio and local MCP.** Headed Chrome passes Preview, Cancel, Apply, Undo/Redo, project Save and fresh Open. The turn-back rail disables Apply. Manual Apply, fresh Open and explicit local MCP approval yield native digest `5bcbde2152a6668f6cb5cf038bb7fe5cdeefb835c24be9c97b386817eac04e7f`. Native tessellation at 12 segments per quarter gives 20,730 triangles with zero open or nonmanifold edges by exact position. All 1,348 frozen source entries match after cleanup. No page or console errors were recorded.
- **PASS — feature checks.** Kernel 82, Model 33 and Studio 29. Types, scoped lint and the Studio production build pass. Fifteen prior native fixtures and three legacy Sweep fingerprints match the exact parent.
- **PASS — full kernel.** Node 22.19.0 runs 3,451 kernel tests. 3,449 pass, zero fail and two existing tests are skipped.
- **FAIL — inherited policy.** The code-shape check reports the same 21 inherited findings.
- **NOT_RUN — outside this acceptance.** Four rational spans with repeated interior knots, longer rational rails, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
CONTROL_STATUS=preview bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
