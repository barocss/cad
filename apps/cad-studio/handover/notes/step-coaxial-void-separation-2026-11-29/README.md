# D2289 — Reject intersecting STEP annular voids

P2 [row 13](../../roadmap-rows/13.md), [row 16](../../roadmap-rows/16.md) and [row 30](../../roadmap-rows/30.md) · [#16](https://github.com/barocss/cad/issues/16) · Base `2d1f235e1`.

- **FAIL, base import.** Moving only the second annular void of the captured D2288 width-4 STEP gives exact axial intervals [-1, 1] and [-1.25, -0.25] mm. Its full radial interval is within the first void. The common volume is `57π/4` mm³. Native import and actual Studio accepted the file and subtracted that volume twice. They also accepted a second file with zero axial web and the same positive radial overlap.
- **Decision.** For a complete inward eight-face annular boundary about the world Z axis, certify both complementary cylindrical halves, the four annular cap trims and reciprocal native edge ownership. Compare the certified axial stations and require radial overlap greater than the combined coefficient bound before refusing contact or overlap. Use the existing STEP input error for the conflicting void shells.
- **PASS, native controls.** The source STEP and voids with separate radial intervals remain valid. The overlapping, touching and nested axial cases refuse with either void order. Existing planar ownership and curved single-void checks pass. Bypassing the new relation check in a scratch inspector accepts both original failed browser documents.
- **PASS, actual desktop.** Headed Chrome opens the unchanged separate STEP and refuses both invalid files without replacing the current document. The accepted file survives project Save, Close and fresh Open. Its WebGPU section and native read retain both cavities, the original 0.5 mm dividing wall and `609π` mm³ of material. No browser errors, source changes or downloads.
- **PASS, independent review.** Independent review checked the exact axial stations, complementary half coverage, whole native boundary binding and disjoint radius controls.
- **FAIL, initial mutation driver.** The first driver expected the kernel's STEP prefix on the Model error. The final mutation uses the observed wrapper wording and tests the same input bytes.
- **PASS, automated.** Node 22.19.0 passed 246 Kernel, 16 Model and 21 Studio focused tests. The full kernel passed 3,355 with zero failures and two existing skips. Kernel, Model and Studio types, changed-file lint and the Studio production build passed.
- **NOT_RUN.** General curved outer containment, voids outside the bounded certificate, radial-only contact, external CAD and mobile. Wider #16 acceptance remains open.

```sh
node "$OUT/prepare.mjs"
bash "$OUT/desktop.sh" baseline baseline
node packages/barocss-cad/scripts/tool.mjs build:fast
bash "$OUT/desktop.sh" final fixed
node "$OUT/mutate.mjs"
bash "$OUT/validate.sh"
git diff --check
```
