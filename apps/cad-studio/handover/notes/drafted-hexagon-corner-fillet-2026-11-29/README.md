# D2291 — Keep a common-edge Fillet through a hexagon Draft edit

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#12](https://github.com/barocss/cad/issues/12) · Base `6aeab45e3`.

- **FAIL, base desktop.** Pick `n1.side0|n1.side1` on the original three-wall Draft and apply a 0.5 mm constant circular Fillet. Edit the Draft from +10° to −12° about Z = 4 mm. Preview refuses the downstream Fillet with `REFERENCE_MOVED` because the same line turns. Apply stays disabled. Cancel retains the accepted +10° document.
- **Decision.** Keep the authored Fillet edge when only the angle changes on an original two- or three-wall hexagon Draft and the one signed straight corner is common to two selected walls. Check the native topology and chart IDs against the original stock in both Draft results. Check the saved signature against the old edge, retain the ordered endpoints on the same two caps, and write the new signature. Use this proof in both History editors. Full evaluation still checks the finished part. Missing, stale, unsigned and substituted references receive the original behavior.
- **PASS, independent geometry.** Let `t = tan(angle)`, `D = sqrt(1 + 2t²)` and `β = acos(t² / (1 + t²))`. The exact circular cylinder has radius 0.5 mm and axis `[-t,t,1]/D`. Its two straight rails are tangent to the original walls. The reference removed volume is `40 × 0.5² × (1 − Dβ/2)` mm³, or 2.060919955616 at +10° and 2.024606911780 at −12°. Actual volumes are 36,073.70980681606 and 54,727.237487848804 mm³. Both strict B-reps have 9 faces, 21 edges and one closed shell. The cap intersections use the existing fitted cubic trim. Over 257 samples per cap the maximum radial error is 1.167 × 10⁻⁷ mm, within the stored 10⁻⁶ mm edge tolerance.
- **PASS, actual desktop.** Headed Chrome verifies the original edge pick, Fillet Preview, Cancel and Apply. A +40° wall collapse is refused. The −12° Draft edit keeps the same Fillet node, radius and owner. Undo, Redo, browser project Save, Close and fresh Open preserve the result. The reopened B-rep digest matches the accepted −12° digest. The numeric History editor returns to +10° with the original +10° B-rep digest, and its Undo and Redo pass. Browser errors, downloads and source changes are all zero.
- **PASS, automated.** Node 22.19.0 passes 39 focused Kernel, 56 Model and 18 Studio checks. Model and Studio types, changed-file lint and the Studio production build pass. The regression tests prove the prior raw refusal and guard the stored reference.
- **FAIL, initial evidence drivers.** The first driver expected no DOM element for zero tangent additions. Further driver runs incorrectly required a degree-2 cap trim and treated the fitted trim as exact. Corrected checks record zero additions, actual trim degree and the sampled error against the stored edge tolerance. The first type run also rejected the inferred union of test signature maps. The fixtures now use the authored Fillet type.
- **NOT_RUN.** Full kernel suite on this Model and Studio change, two-wall desktop replay, external STEP, mobile and other blend families. The broader vertex, setback and multi-face acceptance of #12 remains open.

```sh
D2291_BASELINE=1 bash "$OUT/studio.sh" baseline
bash "$OUT/studio.sh" fixed
bash "$OUT/validate.sh"
git diff --check
```
