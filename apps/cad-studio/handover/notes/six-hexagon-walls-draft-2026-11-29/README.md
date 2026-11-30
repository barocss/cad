# D2304 — Draft all six original hexagon walls about an interior plane

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#14](https://github.com/barocss/cad/issues/14) and [#12](https://github.com/barocss/cad/issues/12) · Base `42e53f9d6`.

- **FAIL, original desktop.** All six original walls with neutral Z = 4 mm and +10° refuse with an out-of-range neutral-plane message. With six-wall Draft enabled, the original R0.5 Fillet applies on `n1.side0|n1.side5`. The valid −12° edit then refuses with `REFERENCE_MOVED` until the existing angle-only proof admits the complete original wall set.
- **Decision.** Admit the complete six-wall cycle to the existing exact convex hexagon constructor. The original stock, signed pull, fixed interior plane and strict geometry checks determine admission. The single signed Fillet still has to prove its original owners, topology and old signature.
- **PASS, independent geometry.** With `s = (Z − 4) tan θ`, the explicit section has area `1100 − (100 + 20√2)s + (4√2 − 2)s²`. The +10° and −12° material volumes are 31,293.839674981245 and 64,024.29568805196 mm³. The product and independent integral agree within 10⁻⁷ mm³. All six original edges pass through their original corners at Z = 4 mm. All 36 pcurve IDs persist. The first positive collapse is 21.446741521°. Studio refuses +25°.
- **PASS, actual desktop.** The bare Draft previews, cancels, applies and supports the signed History edit, Undo, Redo and fresh Open. The original R0.5 Fillet then retains its owner through the same Draft angle edit and both History editors. The rounded volumes are 31,291.778754994826 and 64,022.27108111814 mm³. Independent rounded-wedge checks and native cap and cylinder checks pass. Save, Close and fresh Open retain the exact final digest. Browser errors, downloads and source changes are all zero in the verified workflows.
- **PASS, feature tier.** Node 22.19.0 passes 195 focused Kernel, 64 Model and nine Studio tests. The Model test also previews the same terminal Fillet edit in the revision-pinned local Agent proposal. Kernel, Model and Studio types, affected-source lint and Studio production build pass.
- **NOT_RUN.** Full local Kernel on this commit, general polygon families, live Agent provider and mobile. #14 and #12 remain open.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
D2304_FILLET_BASELINE=1 bash "$OUT/fillet.sh" baseline
bash "$OUT/fillet.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
