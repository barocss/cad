# D2368 — Sweep a long nonquarter circular arc

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `35b498d7ad0f08ae1b8d10f7da1661561a1ab166`.

Desktop Studio refused the section with the long arc from `(1/2, −3/8)` to `(−3/8, 1/2)` about the origin. The admitted short-arc section produced a preview on the same rational cubic.

## Decision

Read the authored direction after loop orientation normalization. Find the exact quarter radii and the quadrant of any remaining short arc through exact cross and dot products. Use the original radius and exact 90-degree rotations for the full quarters. Require the remainder to have the same squared radius and an exactly representable tangent intersection. Keep a single rational quadratic carrier for the authored edge. Use a shared control point with common tangent direction at each internal knot. Count tangent winding over each span and preserve the existing source clearance and dyadic cap chart checks.

The tangent intersection and endpoints use exact dyadic coordinates. Each span uses its stored binary64 conic weight. The two spans can have different parameter speeds at their common point.

## Verification

- **PASS — independent source and refusal.** The positive arc spans `π/2 + 2atan(3/4)`, about 163.7398°, with squared radius `25/64`. The exact split is `(3/8, 1/2)` with tangent intersections `(7/8, 1/8)` and `(0, 25/32)`. Independent area is `227/128 + (25/128)·sweep` mm² and centroid is about `(-0.292662838, -0.303683505)` mm. UV denominator is at most 64. The source rail has a common acute cone and curvature below 1/8 mm⁻¹. The complete centered hull radius is below 1.6 mm. The longer negative example has a nondyadic remainder intersection `(41/72, 41/72)` and still refuses. The initial test gave the clockwise example the first sample's weight. Its exact final half-angle cosine is instead `sqrt(4/5)`. The corrected test verifies two quarters and the remainder in that outline.
- **PASS — native geometry.** Independent maximum deviation is 0.003612876 mm against 0.01 mm. Native volume is 108.798934835 mm³ against 108.800169170 mm³ from independent area and rail length. The strict shell has eight faces, 18 edges, 12 vertices and 36 coedges with twins and parameter curves. Both caps retain all five arc controls, knots and weights. Their samples match the native edges within 1e-10 mm. Serialization restores the source, native solid and fit report.
- **PASS — desktop Studio and local MCP.** The first Chrome run closed during Studio startup before any candidate checks. A fresh headed Chrome run passes Preview, Cancel, Apply, Undo/Redo, project Save and fresh Open. The inexact-remainder control disables Apply. Manual Apply, fresh Open and explicit local MCP approval yield native digest `dd3327b1b83e0f1ed95c4049c79383e1b03f266d5a7e820204f0cad670280706` with both cap trims identical. Native tessellation at 12 segments per quarter gives 33,090 triangles with zero edges whose exact-position incidence differs from two. All 1,348 frozen source entries match after cleanup. No page or console errors were recorded. The receipt qualification label still says short arc. The document, native inspector and assertions record the long-arc split.
- **PASS — feature checks.** Kernel 100, Model 33 and Studio 29. Types, scoped lint and the Studio production build pass. Twenty-two prior native fixtures and three legacy Sweep fingerprints match the exact parent. The focused square-helix timing first varied from 18 to 23 ms. A 21-run recheck gave 15 ms on both builds with the same fingerprint.
- **PASS — full kernel.** Node 22.19.0 runs 3,469 kernel tests. 3,467 pass, zero fail and two existing tests are skipped.
- **FAIL — inherited policy.** The code-shape check reports the same 21 inherited findings.
- **NOT_RUN — outside this acceptance.** Rounded tangent intersections or cap charts, downstream machining, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
