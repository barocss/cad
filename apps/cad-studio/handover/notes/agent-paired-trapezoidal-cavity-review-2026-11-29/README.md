# D2284 — Review the second cavity wall of a trapezoidal Sweep

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `154f23af3`.

- **FAIL, base capability.** The local stdio Agent staged the valid D2283 second-cavity edit and reported the net volume change. The pending proposal lacked a model review revision, so the pinned image returned `MODEL_REVIEW_UNAVAILABLE`.
- **Decision.** Admit the parameter shared by the two lower axial coordinates of the second authored rectangular cavity. Verify the eight named faces of each cavity, inward plane and cylinder orientation and positive native volume on isolated copies. Compare the material volume to both removed volumes. Require the exterior and first cavity B-rep digests to agree before and after. Deliver the axial web and first-cavity proof through the existing pinned review, with the existing Studio approval.
- **PASS, local MCP.** Moving `SecondStart` from 4.5 to 4.25 mm grows the second cavity from `19π` to `23.75π` mm³. The first cavity remains `76π` mm³ and the web changes from 0.5 to 0.25 mm. Net material volume changes from `609π` to `604.25π` mm³. The pinned image and face inspection agree. Axial contact, stale base, stale image and Agent acceptance refuse without a document change.
- **PASS, actual desktop.** Headed Chrome opened the original pending proposal. Preview and Hide kept the base document. User Accept installed the exact candidate B-rep with unchanged authored Sketch, Sweep and Direct source. Undo/Redo and project Save, Close and fresh Open retained the approved geometry and original source. The reopened WebGPU Y section shows both cavities and their remaining wall. No browser errors, downloads or writes to the 1,314 frozen sources.
- **PASS, independent review.** The moved plane is world Z −1.5 to −1.25 mm and retains its inward direction. The fixed opposing plane stays at Z −2.5 mm. Independent shell volumes and the restored native centroid at Z `9489/19336` mm match the actual result. The existing single-cavity radial wall review retains its original fields and measurements.
- **FAIL, initial type check.** The measured single and paired results needed an explicit optional paired receipt type. The final checks use that type.
- **PASS, affected checks.** Node 22.19.0 passed 75 Model and 19 Studio tests, Model and Studio type checks, changed-file lint and the production Studio build.
- **NOT_RUN.** Paid live provider, general cavity editing, mobile and a new full-kernel run for this Model-only change.

```sh
bash "$OUT/baseline.sh"
bash "$OUT/desktop.sh" final
bash "$OUT/validate.sh"
git diff --check
```
