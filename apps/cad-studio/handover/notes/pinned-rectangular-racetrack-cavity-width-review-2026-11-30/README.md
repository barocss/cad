# D2330 — Pin image and native review for the pending rectangular racetrack cavity width edit

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `dd5954294`.

- **FAIL, original capability.** Open the D2329 pending width proposal in the local MCP client. Its receipt has no `modelReviewRevision`. Rendering with its proposal revision returns `MODEL_REVIEW_UNAVAILABLE` and preserves the file.
- **Decision.** Reuse the model proposal replay and image and inspection pins. Compare the replay to the exact change from the History field. Verify the native transverse rectangles at all four stations, the planes and cylinders on both shells, and each shell's direction. Measure the authored X width in either signed roll. Compare the whole exterior shell digest and check independent swept-area volume against both shell integrals and the material integral. Bounds use the rectangular rail support with both sectional half sizes.
- **PASS, local MCP.** The review reports width 2→3 mm, depth 1 mm, width wall 1→0.5 mm and depth wall 0.5 mm. The exterior digest and 60 × 24 × 2 mm bounds are common. Eight native straight planes can be inspected with the exact candidate image pin. Old base, proposal and image pins refuse. Changing the width in an open proposal with the same ID invalidates the old proposal pin. All review and refusal calls preserve their input files.
- **PASS, image and native evidence.** The 57,641-byte candidate PNG and its view metadata match a separate render of the manual History result. Candidate body digest `d487f388d62c338a11c440c91a8a8d32fb4b422808f46b0c88b20afddaabdd95` matches the manual, approved and reopened B-reps. The revised material volume is 674.1592653589788 mm³ by native quadrature. The signed shell contributions are 1,078.6548245743684 and −404.49555921538985 mm³. The largest measured chart gap is 3.973e-15 mm. The review and reopen use 17 MCP tool calls with 3,483 request and 215,037 response bytes, including images and excluding initialization.
- **PASS, actual desktop Studio.** Preview and Hide preserve the original 2 mm cavity. Explicit Accept applies 3 mm. Undo restores the pending proposal. Redo, Save, Close, reload and Open preserve the accepted result. The reopened section shows both cuts, and the local Agent measures eight samples at the 0° inner closure. Browser errors, downloads and changes to frozen source are zero.
- **PASS, automated.** Node 22.19.0 passes 53 Model tests and 54 Studio tests. Model and Studio types, changed-file lint, Studio build and Git diff check pass. The focused regressions cover both signed X/Y rolls, independent oblique edge bounds, unrelated replay changes and a misbound rail frame. The final type annotation erases to the same JavaScript as the Studio-pinned source.
- **NOT_RUN.** Pending section rendering, live natural-language providers, STEP, mobile and full local kernel rerun. #324 stays open for its broader evaluation.

```sh
node "$OUT/baseline.mjs"
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
