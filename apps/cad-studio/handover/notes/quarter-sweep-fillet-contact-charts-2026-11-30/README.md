# D2344 — Bind the circular quarter Sweep Fillet contacts

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `62f927021`.

- **FAIL, baseline.** The 0.2 and 0.3 mm Fillets on the oblique R20/R2 quarter Sweep leave both contacts without parameter curves. Headed Studio refuses both measurements after the 0.3 mm edit and fresh Open. Independent torus projections give tangent residuals of 1.07e−6 and 3.40e−6 for the two radii. The continuity limit is 1e−7. Fixed-station and analytic-normal trials on the chord-table path also miss that limit.
- **Decision.** Reuse the complete cap and tube proof from D2343. For this rim, use the exact circular path, arc length, tangent and carrier normals. Refine against position and tangent samples in every native knot span within the existing 4096-station limit. Expected geometric refusals in this optional fit use the original rolling-ball path. The 2 and 3 mm radius guard stays in effect.
- **Decision, bindings.** Require complete single-source Boolean ownership for each support and blend patch. Match every coefficient of the original boundary or its recovered trim, with the existing stitch allowance for end poles. Headed Chrome exposed two clipped curves with moved end poles. The largest endpoint tangent residual was 1.632e−7. Restore the whole source row only when its original endpoints match the shared vertices to roundoff and the omitted positive-weight tail hulls are inside the stitch allowance. Keep the actual vertices, edge domain and topology. Bind affine planar and cubic C1 torus parameter curves, with at most 31 torus spans and 64 poles. Store the set after strict B-rep validation and native edge continuity checks.
- **Refactoring.** Keep rim fitting, contact binding and torus parameter fitting in private modules. Share the native surface-chart comparison with the fitted helix and circular join binders. Group related options at the rolling tool call.
- **PASS, native.** The fit uses 984 and 986 stations in 38 blend patches per radius. The recorded normalized support-tangent residuals are 1.6343e−8 and 1.6434e−8 before stitching. Each final result stores 152 contact bindings and measures all 76 contacts at eight samples each. The maximum normal angle is below 9.57e−7 degrees. In the Studio document's native readback the largest strict pcurve gap is 1.86e−10 mm. The measured volumes are 394.6787840450188 and 394.54980758228425 mm³. The independently calculated volumes are 394.67878403753366 and 394.54980756057716 mm³.
- **PASS, actual desktop and local Agent.** Headed Chrome refuses the 3 mm default. A real rim pick expands to both semicircles. A 0.2 mm preview and Apply pass, followed by a 0.3 mm History edit, Undo and Redo. Project Save, Close, reload and fresh Open reproduce the edited native readback. Studio measures the reopened cap and tube contacts. The local Agent reads the same native samples and reopened volume. Both browser runs keep their frozen sources.
- **PASS, automated.** Kernel types, changed-file lint and 70 focused controls pass. The straight disk, quarter-arc and fitted square helix Sweep fingerprints match the baseline. The full kernel suite reports 3407 PASS, 0 FAIL and 2 existing SKIP. Model 40, Studio 29, affected type checks and Studio production build pass.
- **FAIL, retained.** Early candidates missed the fit path or hit a compile error in the generic corner path. The first Chrome candidate still refused continuity after Open. The final run above replaces that result. The code-shape guard reports the same 21 existing findings.
- **NOT_RUN.** Continuous error bounds, noncircular and variable-radius rim Fillets, other downstream Sweep combinations, mobile, hosted inference and release.

```sh
bash "$OUT/studio.sh" baseline
node "$OUT/station-probe.mjs"
node "$OUT/native-contact-status.mjs"
bash "$OUT/check.sh" focused
bash "$OUT/studio.sh" verified
bash "$OUT/check.sh" full
```
