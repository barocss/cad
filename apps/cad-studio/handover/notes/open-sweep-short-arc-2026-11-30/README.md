# D2367 — Sweep a short nonquarter circular arc

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `17583430439d087c548a6dba84fccefb3696fb8b`.

Headed Studio refused the mixed section containing a short circular arc from `(1/2, −3/8)` to `(1/2, 3/8)` about the origin. The existing quarter-arc section on the same rational cubic produced a preview.

## Decision

For a nonquarter arc, require exact equal squared radii and positive exact cross and dot products. This admits one counter-clockwise arc shorter than 90 degrees. Divide each coordinate of the exact tangent intersection and require a dyadic result. Build the rational quadratic from the authored endpoints and that intersection. Compute the middle weight from the squared half-angle cosine and convert it to binary64. Keep the existing exact affine chart check and full-rail clearance proof. Keep the quarter-turn path for the previously supported arcs.

## Verification

- **PASS — independent source and refusal tests.** The admitted arc spans about 73.7398°, with squared radius `25/64`, tangent intersection `(25/32, 0)` and ideal weight `4/5`. The stored binary64 weight `0.8` gives a maximum coefficient-only radius deviation of about 3.855e-18 mm for this section arc. The source section area is `301/128 + (25/64)atan(3/4)` mm². Its centroid is `(-7009/(6144·area), 0)`. Source UV coordinates have denominator at most 64. Exact Bernstein bounds give a source rail curvature below 1/8 mm⁻¹ and all velocity directions in a common acute cone. A rotated section tests winding through the short arc. Separate controls refuse a tangent intersection of `5/6`, a non-dyadic cap chart and a nonquarter arc greater than 90°.
- **PASS — native geometry.** Independent maximum deviation is 0.003600758 mm against 0.01 mm. Native volume is 121.459885626 mm³ against 121.461263600 mm³ from independent area and rail length. The strict shell has eight faces, 18 edges, 12 vertices and 36 coedges with twins and parameter curves. Both caps retain the dyadic short-arc chart with the same weight as their native edges. Cap samples agree with the edges within 1e-10 mm. Serialization restores the source, native solid and fit report.
- **PASS — desktop Studio and local MCP.** Headed Chrome passes Preview, Cancel, Apply, Undo/Redo, project Save and fresh Open. The inexact-intersection control disables Apply. Manual Apply, fresh Open and explicit local MCP approval yield native digest `1af4f61b204d0bf7a6fdc36d05a0b60870e33dff5fcb7aba0986cbea33ac7063`. Both cap trims match in the three native results. Native tessellation at 12 segments per quarter gives 6,858 triangles with zero open or nonmanifold edges by exact position. All 1,348 frozen source entries match after cleanup. No page or console errors were recorded.
- **PASS — feature checks.** Kernel 98, Model 33 and Studio 29. Types, scoped lint and the Studio production build pass. Twenty-one prior native fixtures and three legacy Sweep fingerprints match the exact parent.
- **PASS — full kernel.** Node 22.19.0 runs 3,467 kernel tests. 3,465 pass, zero fail and two existing tests are skipped.
- **FAIL — inherited policy.** The code-shape check reports the same 21 inherited findings.
- **NOT_RUN — outside this acceptance.** Longer nonquarter arcs, rounded tangent intersections or cap charts, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
