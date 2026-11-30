# D2329 — Propose a rectangular racetrack cavity width edit from the local Agent

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `fb084d9c2`.

- **FAIL, original capability.** The local MCP edit query for Exact Sweep `n1` has no cavity width field. A proposal with `values.cavityWidth` refuses and leaves the input byte equal.
- **Decision.** Reuse the History field and native evaluation. Discover the eligible width through `query.edit_fields` and stage one numeric width through `proposals.propose` with the current model revision. The operation itself requires user approval. Recognize both the stored handler and grouped edit forms when deciding whether an agent can accept. Leave the original sketch ID, feature, copied path, Direct curves and outer section in place.
- **PASS, local MCP.** Stage width 2→3 mm on model revision `c6ce2e8ba8286670`. The proposal reports a change to sketch `n0` and a material volume change of −134.83 mm³. A stale revision, missing pin, wall contact at 4 mm, zero width, unchanged width and additional values refuse. L4 direct edits, batch edits and Agent acceptance also refuse. A trial with the approval reason removed and the op written in grouped form no longer allows Agent acceptance. A saved proposal becomes stale if the width changes while it is open. Replaying the stale edit keeps the old pin and refuses.
- **PASS, actual desktop Studio.** Preview and Hide leave the accepted model at 2 mm. Explicit Accept applies the 3 mm width, with the decision attributed to the user. Undo restores the pending proposal. Redo, project Save, Close, reload and Open preserve the approved model. The reopened History field and local MCP both return 3 mm. Browser errors, downloads and changes to frozen source are zero.
- **PASS, native comparison.** The manual History, approved and reopened B-reps are byte equal. The exterior also matches the original. Two closed shells have 32 faces and 128 native pcurves. The material volume is 674.1592653589794 mm³. Separate native shell volumes are 1,078.6548245743684 and −404.49555921538985 mm³. The reopened inner closure has eight Agent samples and measures 0° to display precision. The WebGPU Y section shows both cuts. The local proposal, refusal controls and reopened inspection use 22 tool calls, 4,234 request bytes and 54,565 response bytes, excluding initialization.
- **PASS, automated.** Node 22.19.0 passes 50 Model tests and 54 Studio tests. Model and Studio types, changed-file lint, the Studio build and Git diff check pass.
- **NOT_RUN.** Pinned pre-approval Agent image and cavity measurement, live natural-language providers, downstream Boolean and Fillet, STEP, mobile and a full local kernel rerun. #324 stays open for its broader evaluation scope.

```sh
node "$OUT/baseline.mjs"
bash "$OUT/studio.sh" accepted
bash "$OUT/validate.sh"
git diff --check
```
