# D2366 — Sweep a section with an oblique-radius quarter arc

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `b028d4a7a05bb01ee93417116b56f5b5a1db56a5`.

Desktop Studio refused the mixed section with its quarter arc from `(1/2, −1/2)` to `(1/2, 1/2)` about the origin. The cardinal-radius quarter arc on the same admitted rational cubic produced a preview.

## Decision

Compute exact dyadic radii from the authored center and endpoints. Compare the final radius against one, two or three exact counter-clockwise quarter rotations of the initial radius. Each quarter uses the original radius pair and their sum as the tangent intersection from the center. Preserve the rational quadratic knot and weight convention. Count winding across each exact quarter and at each join. Keep the original points, the exact affine section chart and the full-rail clearance checks.

## Verification

- **PASS — source and refusal.** Independent arithmetic gives squared radius `1/2`, tangent intersection `(1, 0)`, area `33/16+π/8` mm² and centroid `(-127/(192·area), 0)`. The original chart has dyadic coordinates with denominator at most eight and one complete tangent turn. The source rail passes the exact forward-direction test and each of the four quarter-interval clearance inequalities at padded radius 1.6250001 mm. A separate fixture with equal radii and a nonquarter turn refuses. A near-quarter arc with unequal original radii also refuses. A rotated positive section tests a winding cut inside the arc.
- **PASS — native geometry.** The independent maximum deviation is 0.003573046 mm against 0.01 mm. Native volume is 114.566348627 mm³ against 114.567648393 mm³ from independent area and rail length. The strict shell has eight faces, 18 edges, 12 vertices and 36 coedges with twins and parameter curves. Both caps retain the source quarter-arc chart and weights. Cap samples match their native edges within 1e-10 mm. Serialization restores the original document, native solid and fit report.
- **PASS — desktop Studio and local MCP.** Headed Chrome passes Preview, Cancel, Apply, Undo/Redo, project Save and fresh Open. The equal-radius nonquarter control disables Apply. Manual Apply, fresh Open and explicit local MCP approval yield native digest `01a234669b65710f3ed3007c1550a7bc65f6873a896c5c1eb5dfdf4fc70d6b92`. Both native cap trims match in the three results. Native tessellation at 12 segments per quarter gives 9,934 triangles with zero open or nonmanifold edges by exact position. All 1,348 frozen source entries match after cleanup. No page or console errors were recorded.
- **PASS — feature checks.** Kernel 94, Model 33 and Studio 29. Types, scoped lint and the Studio production build pass. Twenty prior native fixtures and three legacy Sweep fingerprints match the exact parent.
- **PASS — full kernel.** Node 22.19.0 runs 3,463 kernel tests. 3,461 pass, zero fail and two existing tests are skipped.
- **FAIL — inherited policy.** The code-shape check reports the same 21 inherited findings.
- **NOT_RUN — outside this acceptance.** Nonquarter arcs outside the refusal controls, broader affine charts, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
