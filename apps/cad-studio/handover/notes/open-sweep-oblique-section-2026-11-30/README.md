# D2365 — Sweep a convex section with an oblique straight edge

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `a6d043387a6ce5add0a41d4d3043c761404ac1f7`.

Desktop Studio refused the six-segment convex section with a top-right oblique edge and a bottom-left quarter arc on an admitted rational cubic. The cardinal D-section preview on the same rail worked.

## Decision

Use exact dyadic differences of the source endpoints for straight-line tangents. At each join, the exact tangent cross product and dot product admit a counter-clockwise turn between zero and 90 degrees. Count the crossings of the positive X-axis over the joins and the original cardinal quarter arcs. A single full turn of the closed tangent direction proves a global support line at each boundary tangent. Use the existing positive rational quarter-arc carriers, exact affine section chart and full-rail clearance proof.

Keep the original line, arc and trim coefficients. The oblique edge gives one degree-one wall direction. The circular arc gives one rational degree-two wall direction. Both exterior caps use the corresponding exact parameter curves.

## Verification

- **PASS — source profile and rail.** Independent arithmetic gives area `(58+π)/16` mm², centroid coordinates `(4−3π)/(6(58+π))` mm and section chart denominator at most four. The source rail's exact derivative cone and all four quarter clearance inequalities pass at radius 1.5000001 mm. The concave profile has a negative exact cross product at the reflex corner. The exact turn count also refuses a loop that traverses the same boundary twice. A half-turn rotation of the positive profile tests a join that crosses the winding cut.
- **PASS — native topology and fit.** The independent maximum deviation is 0.003723457 mm against 0.01 mm. The native volume is 178.314690237 mm³ against 178.316713234 mm³ from separate area and rail-length integration. The strict solid has eight faces, 18 edges, 12 vertices and 36 coedges with twins and parameter curves. Both caps preserve the exact dyadic oblique and arc trim controls and their stored weights. Cap samples match their native edges within 1e-10 mm. Serialization restores the original document, native solid and fit report.
- **PASS — desktop Studio and local MCP.** Headed Chrome passes Preview, Cancel, Apply, Undo/Redo, project Save and fresh Open. The concave control disables Apply. Manual Apply, fresh Open and explicit local MCP approval yield native digest `2c2a8101c2c1400c09e53d58a72e091de4453eb30bf7529bc3036a2e0960d2c3`. Both cap trim charts match in the three native results. Native tessellation at 12 segments per quarter gives 14,512 triangles with zero open or nonmanifold edges by exact position. All 1,348 frozen source entries match after cleanup. No page or console errors were recorded.
- **PASS — feature checks.** Kernel 90, Model 33 and Studio 29. Types, scoped lint and the Studio production build pass. Nineteen prior native fixtures and three legacy Sweep fingerprints match the exact parent.
- **PASS — full kernel.** Node 22.19.0 runs 3,459 kernel tests. 3,457 pass, zero fail and two existing tests are skipped.
- **FAIL — inherited policy.** The code-shape check reports the same 21 inherited findings.
- **NOT_RUN — outside this acceptance.** Quarter arcs with non-cardinal radial directions, general arc angles, broader affine charts, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
