# D2358 — Sweep across a double interior knot with separate wall charts

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `5910c367f96a89c97f5e4921c6e25f1393f74b22`.

The original rational six-pole spline refused as `OPEN_SWEEP_RAIL`. The same poles and knots with common weights reached the fitter and exceeded its 0.005 mm target with 0.02395 mm error. Headed Studio reproduced both refusals, disabled Apply and preserved the documents.

## Decision

Insert the double knot once in exact homogeneous coordinates to prove the original rational rail. The shared homogeneous pole uses the original left and right knot widths. Keep the source knot at 5 and its original C1 velocity. The transported section has two one-sided longitudinal derivatives at that knot.

Reserve a degree-multiplicity knot in the fitted quintic chart. The source proof and the fitted-solid clearance both run before building the result. The fitted clearance uses the same hull and strict diagonal-dominance checks on the continuous piecewise chart. Split each longitudinal carrier exactly at the original knot. The two native wall charts use separate clamped endpoints and share one ring with bit-identical boundary data, opposite coedge senses and two exterior caps. Preserve root ownership of the cap and side names. Apply the split fit to a common-weight double knot if the original uniform fit exceeds tolerance. The 16-pole and source-proof work limits still apply.

## Verification

- **PASS — independent geometry.** The rail length is 75.57269870947196 mm. Both source velocities at knot 5 are (20/3, 4/3, 4/3). The left acceleration is (5/9, 1/9, 10/9) and the right is (35/24, 1/2, 1/2). The exact homogeneous source audit passes at the tested section radius. Independent frame integration across the two intervals measures a maximum position deviation of 0.0008160632475727128 mm and a knot deviation of 0.000177233019733473 mm against the 0.005 mm target. The fitted report gives 0.0007916849748219688 mm across 129 stations. At 15 knot witnesses the maximum angle between fitted wall normals is 0.027303148358971786 degrees. The one-sided longitudinal derivative retains the change in speed.
- **PASS — native topology and mass.** One strict closed shell has eight faces, 15 edges, nine vertices, 30 bound coedge uses and genus zero. Each shared-section edge has exactly two opposite uses. The volume is 118.70928512459537 mm³ against 118.70931753881598 mm³ by integration. The same rail carries a square section with ten faces. The common-weight fallback fits the D-section with 0.0000882021415516147 mm sampled deviation. The oversized section still refuses as `SWEEP_SELF_INTERSECTS`.
- **PASS — desktop Studio and local MCP.** Headed Chrome WebGPU passes Preview, Cancel, Apply, Undo/Redo, and project Save, Close and fresh Open. Reopening shows the fitted inputs. The R100 fold disables Apply. Direct local MCP application and self-approval refuse. Manual Apply, fresh Open and explicit approval share digest `333c3dd91dd5eb5dd9eaec52b4ed010c00280c4eab60d463ec0aaca387d32799`. Native tessellation at 12 segments per quarter produces 22,184 triangles on eight faces with zero mesh edges of nonmanifold incidence by exact position. All 1,347 frozen source entries match after Studio closes.
- **PASS — focused and compatibility checks.** Kernel 67, Model 33 and Studio 29. Types, scoped lint and the Studio production build pass. Straight disk, quarter-arc disk and open square helix fingerprints match the exact parent. Existing single-, simple- and triple-knot rational fixtures and accepted simple- and double-knot polynomial fixtures are byte identical to the parent.
- **PASS — full kernel.** Node 22.19.0 runs 3,436 kernel tests. 3,434 pass, zero fail and two existing tests are skipped.
- **FAIL — retained initial attempts and policy.** The first sewing attempt tried to remove qualified face IDs using local cap IDs. Strict validation found four uses on each shared rim. The corrected assembly removes the qualified internal cap IDs. The first policy comparison identified a new loop spread, which was removed. The same 21 inherited policy findings remain.
- **NOT_RUN — outside this acceptance.** Longer rational rails, terminal cuts and fillets on the new split topology, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
