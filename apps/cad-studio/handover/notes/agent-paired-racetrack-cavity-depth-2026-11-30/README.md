# D2333 — Propose the second racetrack cavity depth through local MCP

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#789](https://github.com/barocss/cad/issues/789) · Base `e44b54273`.

- **FAIL, original capability.** Local MCP does not list the second cavity depth for Sweep `n1`. A proposal with `values.cavity2AxialDepth` refuses and preserves the file bytes.
- **Decision.** Use the existing History field to discover and edit the depth. Require the current part revision and one positive depth in millimetres. Stage the edit through the existing proposal workflow and require explicit Studio approval. Read the approval requirement from both stored operation forms. Native evaluation decides whether the web has sufficient clearance.
- **PASS, local MCP.** The tool discovers the 2 mm field at revision `b1d7f0233e064ca6`. A 2.5 mm proposal changes only sketch `n0` and predicts a −168.54 mm³ material change. The source model is unchanged. Direct edit, batch and L4 approval refuse. Removing the stored approval reason still refuses in both operation forms. Missing and stale revisions, an additional value, zero depth, the old depth, an input too small to move the wall and 3 mm web contact all refuse. Refusals preserve the input file bytes. The model tests also verify stale replay and rebase refusal.
- **PASS, actual desktop Studio.** Preview and Hide preserve the original 2 mm depth. Explicit Accept applies 2.5 mm with the decision attributed to the user. Undo restores the open proposal. Redo, project Save, Close, reload and Open preserve the accepted state. History and reopened MCP show 2.5 mm. Browser errors, downloads and changes to 1,324 frozen source entries are zero.
- **PASS, native evidence.** Manual History, approved and reopened inspection records are byte equal. The exterior and first cavity also equal the original. One solid has three closed shells, 48 faces and 192 bound coedges. Material volume is 3,471.920216598743 mm³ by native quadrature. The edited cavity contributes −842.699081698724 mm³ and leaves a 0.5 mm web. The reopened second cavity closure measures 0° to display precision with eight native samples. The actual WebGPU section shows both cavities on each cut. The local MCP stage, refusal and reopen checks use 25 tool calls, 4,813 request bytes and 74,800 response bytes, excluding initialization.
- **PASS, automated.** Node 22.19.0 passes 54 Model tests and 54 Studio tests. Model and Studio types, changed-file lint, the Studio build and Git diff check pass. The toolset size test reports 24,972 of 25,000 characters.
- **FAIL, initial test type check.** Two approval-test objects needed explicit types. The final annotation erases to the same JavaScript. The production files still match the frozen desktop run.
- **NOT_RUN.** Pinned pre-approval Agent image and cavity measurement, live natural-language providers, STEP, downstream Boolean and Fillet, mobile and full local kernel rerun. #789 retains its wider workflow acceptance.

```sh
node "$OUT/baseline.mjs"
bash "$OUT/studio.sh" accepted
bash "$OUT/validate.sh"
git diff --check
```
