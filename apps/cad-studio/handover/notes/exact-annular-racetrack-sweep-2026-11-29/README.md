# D2320 — Sweep one concentric bore around a closed racetrack

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `533ff61fe`.

- **Previous limit.** The exact planar racetrack accepted a filled disk. Adding the R1 mm circular bore to the R2 mm disk returned `CAPABILITY`.
- **Decision.** Reuse the certified rail and preserve the filled-disk outer shell. Build the bore as a closed inward shell in the same body. Preserve each edge curve and its two pcurves. Reverse the inner face sense and coedge traversal. Require one concentric bore, the existing 0.01 mm minimum radius and wall clearance greater than ten path tolerances. Continue to require clearance from the bend axis.
- **PASS, native geometry.** One body has two closed shells, 16 faces, 32 edges, 16 vertices and 64 bound coedges. Complete chart boundary coefficients match the shared edges. The outer shell exactly matches the filled-disk result. The inner normals point into the cavity on the straights and bends. The test covers 1, 1.5 and 0.01 mm bores, including a clockwise input with a different start point. An off-center bore, two holes, a bore below the minimum, wall contact and an insufficient wall each refuse.
- **PASS, mass and closure.** The independent volume is `π(rOuter² − rBore²)(2L + 2πR)`. For L36 and R10 mm, the outer shell has signed volume 1,694.3470363210138 mm³. The inner shell contributes −423.5867590802525 mm³ at R1 and −953.0702079305664 mm³ at R1.5. The Studio results give 1,270.760277240756 and 741.2768283904393 mm³. Both agree with the independent formula within 1e−7 mm³. The largest sampled closure gap is 3.553e−15 mm. The largest sampled normal angle is 1.273e−14 degrees.
- **PASS, actual Studio.** Pick the saved Direct rail and annular sketch. Preview, Cancel and Apply. An edit to R2 mm reports wall contact and preserves the accepted document. Change `BoreRadius` from 1 to 1.5 mm, then Undo, Redo, Save, Close, reload and Open. The reopened native B-rep matches the edited result. The inner closure displays 0° with eight native samples. A Y section shows two rings. Six Studio Point Tests on a straight and a bend classify the bore as outside, the wall as inside and the exterior as outside using the display mesh. Browser errors and downloads are zero.
- **PASS, automated.** Node 22.19.0 passes five focused kernel tests, 33 Model checks and 13 Studio checks. Kernel, Model and Studio type checks, changed-file lint and the Studio build pass. The full kernel suite reports 3,382 passes, zero failures and two existing skips.
- **FAIL, existing policy check.** The kernel code-shape check reports the same 21 entries as the base.
- **NOT_RUN.** Local Agent bore edit, other closed rail families, downstream Boolean and Fillet, STEP, live providers and mobile. The broader #10 stays open.

```sh
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
