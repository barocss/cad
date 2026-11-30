# D2362 — Sweep along a rational rail with a simple and a triple knot

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `631e3065ce2810a0e0d859a6d01a50cc192e141f`.

The original fitted Sweep refused the R1 D-section on both three-span inputs. One rail has a triple knot at 5 and a simple knot at 9. The other has a simple knot at 5 and a triple knot at 9. Headed Studio reproduces both refusals.

## Decision

Read the original interior knot entries. Admit one simple knot and one triple knot on a clamped cubic with positive unequal weights. Keep the existing scope for one or two simple and double knots. Extract the required Bézier spans in exact homogeneous coordinates for the full source clearance proof.

Compare the original one-sided velocities using exact weight, control point and knot-width products. Equal tangent direction with a different speed remains a refusal. After agreement, sample the native triple knot once with the original shared pole and its left derivative in authored parameter units. Keep the simple join inside a wall chart. Split at the triple knot so the two wall charts can retain distinct longitudinal derivatives. Sew their shared section with the exact edges and parameter curves.

## Verification

- **PASS — source geometry.** Independent exact arithmetic gives the same positions and velocities at the triple knots. The triple-first velocity is `[9, 3, 3]`. The triple-last velocity is `[3, 3/4, 0]`. Each triple knot has distinct one-sided curvature. The simple joins have continuous second derivatives. The exact source clearance bounds exceed 9.7138 mm and 3.5394 mm respectively. The refusal control keeps the direction and scales the outgoing velocity by exactly `1281/1280`.
- **PASS — native geometry.** The triple-first and triple-last fits give independent maximum deviations of 0.003593977 mm and 0.002517172 mm against 0.005 mm. Native volumes are 132.856587289 mm³ and 91.655459886 mm³. Independent integration gives 132.856630323 mm³ and 91.654968017 mm³. Each closed shell has eight faces, 15 edges, nine vertices and 30 coedges. At the triple knot, all three section edges have shared points and opposite twin coedges with parameter curves. Both serializations restore the exact source, native result and fit report.
- **PASS — desktop Studio and local MCP.** Headed Chrome passes Preview, Cancel, Apply, Undo/Redo, project Save and fresh Open for the triple-last rail. The speed mismatch disables Apply. Manual Apply, fresh Open and explicit local MCP approval yield native digest `37db8a9cd5584d227c45aeb2a35fdaa3d7305a38287512a4b1882ca978ae80c0`. The triple-first case passes Preview, Apply and Undo/Redo in Studio. Tessellation at 12 segments per quarter gives 21,104 and 19,030 triangles with zero open or nonmanifold edges by exact position. All 1,348 frozen source entries match after cleanup. No page or console errors were recorded.
- **PASS — feature checks.** Kernel 80, Model 33 and Studio 29. Types, scoped lint and the Studio production build pass. Twelve prior native fixtures and three legacy Sweep fingerprints match the exact parent. The MCP tool list and system prompt stay at 24,986 characters.
- **PASS — full kernel.** Node 22.19.0 runs 3,449 kernel tests. 3,447 pass, zero fail and two existing tests are skipped.
- **FAIL — retained verification and policy.** The first test calculated the expected right velocity with an extra binary64 rounding step. The exact rational value and native refusal pass. The code-shape check reports the same 21 inherited findings.
- **NOT_RUN — outside this acceptance.** A triple knot next to another repeated knot, longer rational rails, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/reproduce.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
