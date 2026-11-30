# D2335 — Keep native edge bindings after an Exact Sweep access cut

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `9f3228139`.

- **FAIL, original result.** Studio opens the second rectangular racetrack cavity with a Box Subtract. Strict geometry and the 2 mm³ removal pass. Only 48 of 168 coedges have a parameter curve. Edge continuity returns `missing-pcurve` at the new access rim and at two existing plane-to-cylinder joins. One axial cylinder join still measures 0°.
- **Decision.** Reuse the analytic Boolean face provenance for this cut. Require the complete paired rectangular Sweep and box coefficients, the two closed result shells, all four box walls and both rectangular cut rings. Connect only unbound coedges, using the existing affine plane and exact cylinder boundary routines. Require strict validation and preserve every existing parameter curve. The rule declines shallow pockets, contact and access that crosses both cavities.
- **PASS, independent native comparison.** The original, widened and opposite-straight fixtures and the authored Studio cut retain all coefficients and topology outside the new pcurves. Each comparison adds 120 bindings and checks 5,544 samples, with a maximum gap of 1.779e-14 mm. The shallow pocket is identical to its original B-rep. The accepted result has 34 faces, 84 edges and 168 coedges, two shells and total genus 3. The sealed first cavity retains a signed volume of −539.3274122871842 mm³. The independent volume and centroid expectations use a 25.75 mm² material section over a rail of `72 + 20π` mm and the removed box inside the cover. The 2 and 3 mm wide ports leave 3,469.920216598712 and 3,468.920216598712 mm³ of material, respectively.
- **PASS, actual desktop Studio.** Bindings increase from 48 to 168. The editor verifies an actual Box preview, Subtract, point classification, cutter width 2→3 mm, Undo, Redo and the browser project Save, Close, reload and Open. The widened and reopened B-reps match. The reopened native access rim measures 90° and a WebGPU section shows the access to the second cavity. The final capture has 4 checkpoints, zero browser errors or downloads and 1,319 unchanged frozen source paths through cleanup.
- **PASS, automated.** Node 22.19.0 runs 18 focused kernel, 43 Model and 45 Studio tests. The full kernel suite reports 3,395 passes, zero failures and 2 existing skips. Changed-file lint, kernel, Model and Studio types, kernel and Studio builds and `git diff --check` pass. The focused kernel cases include the opposite straight, reverse rail, proper rigid transform, incomplete source charts, altered coefficients and incomplete provenance.
- **FAIL, retained.** The first desktop driver expected the wrong Browser label. The corrected driver reruns the original inputs. The code-shape checker reports the same 21 pre-existing findings.
- **NOT_RUN.** Other Sweep paths and access types, broader Boolean and Fillet work, live providers, STEP, mobile and release. #787 remains open.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/validate.sh" prepare
D2335_PIN_BINDER=1 bash "$OUT/studio.sh" verified
D2335_PIN_BINDER=1 bash "$OUT/studio.sh" evidence
bash "$OUT/prove.sh"
bash "$OUT/validate.sh" full
```
