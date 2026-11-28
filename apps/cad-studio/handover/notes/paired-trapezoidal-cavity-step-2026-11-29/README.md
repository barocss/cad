# D2288 — Preserve both sealed cavities through Studio STEP exchange

P2 [row 13](../../roadmap-rows/13.md) and [row 30](../../roadmap-rows/30.md) · [#16](https://github.com/barocss/cad/issues/16) · Base `26b25d43e`.

- **PASS, original desktop exchange.** Headed Studio exported both unchanged D2283 widths and opened the captured STEP bytes. Each file contains one `BREP_WITH_VOIDS` with two distinct inward shell wrappers. Both imports have one strict solid, three closed shells, 24 faces, 48 edges and 96 coedges. Studio reports the omitted history, parameters and Direct geometry, then opens the solid without those items.
- **PASS, independent physical checks.** The signed shell volumes in cubic millimeters are `[704, -76, -19]π` and `[920, -72, -18]π`. The area is 3,328.929981277 and 3,590.420394543 mm² respectively. The independent formula, native read and Studio inspector agree. Both inward cavities retain their original coaxial radii, axial endpoints and orientation. The cylindrical and conical support measurements and analytic meridian show a positive cover and 0.5 mm of material between the two cavities.
- **PASS, native ownership controls.** A repeated void wrapper, distinct wrappers that share one closed shell and reusing the exterior as a void each refuse on both original captured files. Native direct read uses the unmodified kernel from D2285.
- **PASS, fresh desktop project Open.** The width-6 STEP import retains the same native result through project Save, Close and fresh Open. Both cavities remain visible in the WebGPU Y section. No browser errors, source changes or downloads.
- **FAIL, initial support driver.** The first read destructured the surface parameter domain as a tuple. The final read uses its named U and V intervals and retains the original captured bytes.
- **NOT_RUN.** Broad curved-shell placement rejection, external CAD readers, mobile and a new full kernel run. D2288 is evidence only. The importer spatial relation check for arbitrary curved shells stays outside this proof.

```sh
bash "$OUT/desktop.sh" final fixed
node "$OUT/owned-step.mjs"
git diff --check
```
