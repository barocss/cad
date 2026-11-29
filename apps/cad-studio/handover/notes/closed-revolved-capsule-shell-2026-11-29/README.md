# D2295 — Verify the closed Shell of the original revolved capsule

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#13](https://github.com/barocss/cad/issues/13) · Base `1a1a5e3ed`.

- **Decision.** Qualify the existing uniform closed Shell on one original full positive-Y capsule Revolve. The 10 mm exterior radius and 40 mm barrel use the existing meridian erosion and inward cavity path.
- **PASS, independent geometry.** For wall `w`, the inward radius is `a = 10 − w` about the same Y = 0–40 mm segment. The exact material volume is `π[40(100 − a²) + 4(1000 − a³)/3]` mm³. The material centroid is [0, 20, 0] mm. The strict B-rep contains one solid with two closed shells, 12 faces and 20 edges. The positive outer shell has volume 16,755.16081914554 mm³ and retains the original surface samples. Its separate negative shell measures −13,232.38825692018 mm³ at wall 1 and −10,187.137778040455 mm³ at wall 2. Material volumes are 3,522.7725622253565 and 6,568.023041105062 mm³. Both native radii and the axial centres agree with the independent capsule distance calculation.
- **PASS, actual desktop.** Select the original body and use Shell with no face openings. Preview, Cancel, Apply and the 1 to 2 mm History edit pass. A 10 mm radius collapse refuses. Undo, Redo, project Save, Close and fresh Open retain the exact 2 mm native digest. The reopened WebGPU centre section shows the wall around the hollow. The volume evidence comes from the native shells. Browser errors, downloads and source changes are all zero.
- **PASS, affected checks.** Node 22.19.0 passes 9 Kernel, 14 Model and 31 Studio tests. Diff check passes.
- **FAIL, initial evidence drivers.** The palette shortcut was suppressed while the Browser row held focus. The verified driver starts Shell from the toolbar and flips the section to face the camera.
- **NOT_RUN.** Full local kernel and builds for this evidence-only change, STEP, mobile and general freeform Shell. The wider #13 acceptance remains open.

```sh
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
