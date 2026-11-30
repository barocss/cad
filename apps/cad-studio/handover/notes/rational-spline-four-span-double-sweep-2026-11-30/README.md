# D2364 — Sweep along a four-span rational rail with one double knot

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `939cce28fb162a262029d0667f92ce93224b1e0d`.

Headed Studio refused the three four-span rational rails. Each used two simple knots and one double knot, with the double knot at 5, 8.5 or 12.

## Decision

Use the same authored interior-knot admission for the rail and its exact proof. Four spans support three distinct interior knots in at most four entries. Reuse exact homogeneous knot insertion and test clearance and velocity direction across the whole rail. The original knots, poles, weights and parameter remain in the document.

Fit a single quintic track system with multiplicity five at the double knot and four at each simple knot. Its working fit needs 19 poles. Up to two additional poles can refine the approximation. Split the tracks at the exact shared section before building the native walls. Each clamped wall has at most 16 poles. Keep the two original exterior caps. The double knot has one shared set of native section edges. The simple knots remain inside their wall charts.

## Verification

- **PASS — source and refusal.** Independent exact de Boor and Bernstein calculations verify C2 at the two simple knots and C1 with a nonzero normal acceleration jump at the double knot for all three inputs. All 24 velocity coefficients meet the forward-direction condition. The 16 quarter clearance ranges prove a radius of at least 1.5 mm for each rail. The exact endpoint velocity dot product of the turn-back control is `−1575/16`. Its whole-rail direction check refuses.
- **PASS — native topology and fit.** Independent maximum deviations are 0.002365328 mm, 0.000230448 mm and 0.000321359 mm against 0.005 mm. Independent source volumes are 104.604078252 mm³, 104.600156523 mm³ and 104.592357463 mm³. Each native volume is within 0.00014 mm³. Each shell has eight faces, 15 edges, nine vertices and 30 coedges. Both wall charts use the same three native edges at the double knot with bound parameter curves and opposite twins. The largest sampled angle between normals across the shared section is 0.093°. Serialization restores each native solid and fit report.
- **PASS — desktop Studio and local MCP.** Headed Chrome passes Preview, Apply and Undo/Redo for all three double-knot positions. For the double-middle rail, Cancel restores the source and project Save and fresh Open restore the applied part. Manual Apply, fresh Open and explicit local MCP approval yield native digest `2891ad8d24e9e25b3d694c3343f2081379355fa6ad853d8cadbd1b7ef1bca51d`. The turn-back control disables Apply. Native tessellation at 12 segments per quarter gives 7,740, 19,418 and 19,936 triangles with zero open or nonmanifold edges by exact position. All 1,348 frozen source entries match after cleanup. No page or console errors were recorded.
- **PASS — feature checks.** Kernel 86, Model 33 and Studio 29. Types, scoped lint and the Studio production build pass. Sixteen prior native fixtures and three legacy Sweep fingerprints match the exact parent.
- **PASS — full kernel.** Node 22.19.0 runs 3,455 kernel tests. 3,453 pass, zero fail and two existing tests are skipped.
- **FAIL — inherited policy.** The code-shape check reports the same 21 inherited findings.
- **NOT_RUN — outside this acceptance.** Four-span rational rails with further repeated knots, longer rational rails, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
