# D2313 — Restore the two cone contacts of a full circular Fillet

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `24ee7c201`.

- **FAIL, original desktop.** The native edge inspector on a fresh Open reports a missing parameter curve for the cone and blend contact. Both of those semicircles lack both pcurves at R0.25 and R0.35. The two cylinder contacts repaired in D2312 remain measurable.
- **Decision.** Require the exact source cone chart and the exact traced tool blend chart with its cut direction. Compute the fixed interior cone parameter from the whole torus boundary. Match the complete chart curves. Check the raw knots, positive rational weights and interior poles against roundoff. Check the reconstructed endpoints against both owners' canonical endpoints and the stored edge and vertex allowances. The whole-curve bound includes the pole and normalized weight error. Apply the four cone uses together only after proving both opposite native halves.
- **PASS, native.** The complete cone and torus chart curves differ by at most 1.005e−14 mm at the poles. The saved result's whole-curve coefficient bounds are 1.311e−11 mm at R0.25 and 6.062e−12 mm at R0.35. The strict sampled pcurve gaps are 1.275e−11 mm and 5.699e−12 mm. Apply, edit, Undo and reopened before/after comparisons preserve geometry, topology, existing bindings and mass exactly. Bound uses increase from 36 to 40. Both newly bound contacts refuse together if an interior pole exceeds roundoff or a preserved endpoint allowance is insufficient.
- **PASS, actual Studio.** Canvas selection, Preview, Cancel, Apply, Radius edit from 0.25 to 0.35 mm, Undo, Redo, Save, Close and fresh Open pass. All four contacts measure 0° in the desktop inspector after reopen. The largest native face-normal angle is 2.513e−11 degrees. No browser errors, downloads or frozen source changes.
- **FAIL, first full kernel run.** The existing FRk S0 host timing ratio missed its 10× threshold. The two modes measured 117 ms and 346 ms. No geometry assertion failed.
- **PASS, automated.** Node 22.19.0 passes 52 focused native, 308 Sweep, 32 Model and 11 Studio tests. Kernel, Model and Studio types, lint and production Studio build pass. The separated FRk file passes 10 tests. The full kernel rerun with `--test-concurrency=3` passes 3,376 with zero failures and 2 existing skips. It measures 10 ms and 173 ms on the unchanged FRk timing assertion.
- **NOT_RUN.** Other original rims, other cutter families, other radii, downstream operations and mobile. The wider #10 acceptance remains open.

```sh
bash "$OUT/studio-baseline.sh"
bash "$OUT/focused.sh"
bash "$OUT/studio.sh" final
bash "$OUT/validate.sh"
bash "$OUT/studio-cone-capture.sh"
(cd packages/barocss-cad && node --test test/frk-s0.test.mjs)
(cd packages/barocss-cad && node --test --test-concurrency=3 test/*.test.mjs)
git diff --check
```
