# D2317 — Bind the four new Fillet contacts above the notched ring

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `fd9576889`.

- **Decision.** Use the existing single-tool circular Fillet trace for both binding steps. Keep the inherited stock joints first. Then prove the two opposite cylinder contacts and the two opposite cone contacts against the actual stock faces, tool faces and current charts. Both steps keep their existing source, geometry and tolerance checks.
- **PASS, native geometry.** Both R0.25 and R0.35 gain eight directed uses on four new contacts and keep the 28 inherited uses. The rest of the B-rep data, including the five directed notch planes, is identical to D2316. The independent notch and Fillet volume calculation agrees within 1.5e−8 mm³ at both radii. The sampled pcurve gaps are at most 1.275e−11 mm and 5.699e−12 mm. All four new contacts have a sampled face-normal angle below 2.513e−11 degrees. The transverse curvature difference matches the independent `1 / radius` value.
- **PASS, actual Studio.** Select both original outer half-circles. Preview, Cancel, Apply, edit R0.25 to R0.35, Undo, Redo and save. Close the project and reopen the file in a fresh page. The native joint inspector reports 0° and 2.857143 mm⁻¹ on each of the four selected contacts with eight samples per contact. The captured documents after Apply, edit, Undo and reopen match the D2316 document bytes. Browser errors, downloads and frozen source changes are zero.
- **FAIL, first test driver.** The first focused test read optional curvature without requesting it. The corrected test requests and verifies curvature. The recorded first failure was in the test call.
- **PASS, automated.** Node 22.19.0 passes 53 focused kernel, 32 Model and 11 Studio checks. Kernel, Model and Studio types, changed-file lint and the Studio build pass. The full kernel run with three workers passes 3,377 tests with zero failures and two existing skips.
- **NOT_RUN.** Other cut profiles, cutter overlap, variable Fillet and live natural-language providers. The broader #10 stays open.

```sh
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
