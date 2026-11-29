# D2312 — Retain both new cylinder contacts of a full circular Fillet

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `6875d253c`.

- **FAIL, original desktop.** The D2311 constant Fillet measures the right volume and preserves editable History. Its two new cylinder and blend semicircles lack both pcurves. The native inspector on a fresh reopen reports that it cannot measure the edge.
- **Decision.** Use the source trace of the single actual convex full-circle tool on the original Sweep. The original and result circles each have two opposite native halves. Confirm each result cylinder's original carrier and orientation, each result blend's exact tool chart and reversed direction, and both whole clamped circle boundaries. Restore all four directed pcurves together.
- **PASS, native.** The four exact before/after B-rep comparisons on Apply, radius edit, Undo and fresh Open preserve geometry, topology, mass and existing pcurves. Bound uses increase from 32 to 36. The largest strict pcurve gap is 1.306e−14 mm. The two cylinder contacts lie at Z 0.896446609406725 and 0.855025253169417 mm at R0.25 and R0.35. The largest measured face-normal angle is 1.368e−12 degrees.
- **PASS, actual Studio.** Canvas selection, Preview, Cancel, Apply, Radius edit, Undo, Redo, Save, Close and fresh Open pass. The native inspector reports 0° for both cylinder contacts after fresh Open. Browser errors, downloads and frozen source changes are zero.
- **FAIL, first focused run.** The new whole-circle helper omitted its curve evaluator import. The corrected build passes the positive fixture and prior Sweep and Fillet cases.
- **FAIL, remaining contacts.** The two cone and blend contacts still lack both pcurves. Their contact lies on the interior of the cone charts. The full coefficient residual requires a separate D2313 trace and numerical proof.
- **PASS, automated.** Node 22.19.0 passed 51 focused native, 307 Sweep, 32 Model and 11 Studio tests. The full kernel run passed 3,375 with zero failures and 2 existing skips. Kernel, Model and Studio type checks, changed-file lint and the production Studio build passed.
- **NOT_RUN.** Other original rims or cutter families, downstream operations, mobile and variable sections. Wider #10 acceptance remains open.

```sh
bash "$OUT/focused.sh"
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
