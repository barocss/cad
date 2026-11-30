# D2357 — Sweep along a rational spline with one simple interior knot

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `541bc701cc3d57fb856eeea88370ccde8cae004b`.

The original kernel refused the five-pole nonplanar rational spline as `OPEN_SWEEP_RAIL`. In headed Studio the same poles and knots with common weights produced a preview. The unequal-weight case disabled Apply and preserved the part.

## Decision

Accept a clamped rational cubic with one simple interior knot and five positive weights. Derive two exact homogeneous Bézier spans for the source proof by inserting the knot twice. Use the original dyadic knot differences in the insertion and apply one common positive scale to both sets of homogeneous coefficients. Check the existing source clearance across both spans under the same proof budget. Run the independent fitted-solid clearance and strict B-rep checks.

Keep the original pole, knot and weight data in the document and use the original spline evaluator for the 129 frame stations. The initial fold calculation uses the simple knot's contribution to normal curvature. Reserve local quintic fit knots at the original interior value so the fitted wall can follow the section's first-order continuity there. Keep the 16-pole wall limit and fit target.

## Verification

- **PASS — independent native geometry.** The original domain [2, 11] has one simple knot at 5. Independent homogeneous de Boor evaluation gives the knot point (760/33, 8/3, 25/33) mm and native velocity (2320/363, 4/3, 250/363). The independent full-interval curvature and tangent checks pass at a conservative section radius of 2 mm.
- **PASS — fitted result.** The independent section witnesses give 0.00027662149173937964 mm maximum deviation and 0.000023027858927306638 mm at the join against the 0.005 mm target. The report gives 0.0002686203999564516 mm sampled deviation over 129 stations and 11 fitted spans. The fitted volume is 115.02249262557592 mm³ against independent integration of 115.0224936989321 mm³. The strict solid has five faces, nine edges, six vertices and 18 bound coedge uses. Save and load restore the exact document and native result.
- **PASS — refusal and unchanged controls.** The R90 section refuses for unproved clearance. The independent initial curvature places it below the fold threshold even though the uncorrected Bézier formula would have reported a fold. The R200 control crosses the measured curvature center and refuses as `SWEEP_SELF_INTERSECTS`. The single-span and triple-knot rational fixtures and the polynomial fixture match the exact parent byte for byte. The straight disk, quarter-arc disk and open square helix fingerprints also match.
- **PASS — desktop Studio and local MCP.** Headed Chrome WebGPU verifies Preview, Cancel, Apply, Undo/Redo, and project Save, Close and fresh Open. The reopened history shows the fitted inputs. The R200 fold disables Apply. Direct local MCP application and self-approval refuse the proposed change. Manual Apply, fresh Open and explicit user approval share native digest `de7c68cff4a78035ed4cea1c155ea15b946765f597a2251bb2aee42e1f9ac370`. The frozen run rechecks 1,346 source entries with zero page or console errors.
- **PASS — focused checks.** Kernel 63, Model 33 and Studio 29. Scoped lint, type checks, the Studio production build and the diff whitespace check pass.
- **PASS — full kernel.** Node 22.19.0 runs 3,432 kernel tests. 3,430 pass, zero fail and two existing tests are skipped.
- **FAIL — initial fit and existing policy.** The first candidate passed the source proof but missed the fit target at 0.007104 mm. The local knot fit fixes that result under the same work limits. The same 21 inherited code-shape findings remain and there are zero new findings.
- **NOT_RUN — outside this acceptance.** Double interior knots, more than two rational spans, mobile, hosted inference, external exchange and release.

```sh
node --version
node "$OUT/baseline.mjs"
bash "$OUT/studio-baseline.sh"
bash "$OUT/check-feature.sh"
bash "$OUT/studio.sh" final
bash "$OUT/check-full.sh"
```
