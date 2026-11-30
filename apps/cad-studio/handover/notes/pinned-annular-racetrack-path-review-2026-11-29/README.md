# D2325 — Review the pending annular racetrack path replacement

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `cebd9c59a`.

- **FAIL, original capability.** D2324 stages the P2 path replacement for Studio approval. Its open receipt has no model review revision. A local Agent image request returns `MODEL_REVIEW_UNAVAILABLE`.
- **Decision.** Use the existing pinned candidate replay and History path copy. Compare the selected Direct curve digest and copied Sweep node. Keep the original sketch, parameters, output and Direct inputs. Share native shell and rational meridian checks with the bore dimension review. Derive analytic world-axis bounds from the fitted rail frame after native qualification. An oblique regression compares the analytic support to independent native surface samples.
- **PASS, local Agent.** The candidate reports a change from 36 to 30 mm straight length. The exterior changes from 60 × 24 × 4 to 54 × 24 × 4 mm. The R1.5 mm bore and 0.5 mm wall are measured on the candidate. The response identifies four inward cylinder faces for inspection. An old model, proposal or image pin refuses. A geometry change to the source curve with the same Direct ID invalidates the proposal even with the same model revision. The input files remain byte equal.
- **PASS, image and native evidence.** The 53,040-byte candidate PNG and view metadata match a separate render of the manual path edit. The candidate body digest `1ba0b093b90c7e281c906ec1c31ef9d83b72325a3c083412ec49b48d0423ef11` matches the manual, approved and reopened B-reps. Native quadrature gives 675.3033826650542 mm³, with shell contributions of 1,543.5505889486963 and −868.2472062836412 mm³. One body has two closed shells and 64 native pcurves. The review, refusal controls and readback use 15 MCP tool calls and 3,088 request plus 183,809 response bytes, including image data and excluding initialization.
- **PASS, actual Studio.** Preview and Hide preserve the accepted long rail. Explicit Accept applies the shorter rail. Undo, Redo, Save, Close, reload and Open preserve the expected states. The reopened WebGPU Y section shows both cuts. MCP remeasures the reopened inner closure with eight native sample points. Browser errors, downloads and frozen source changes are zero.
- **PASS, automated.** Node 22.19.0 passes 42 Model tests and 22 Studio tests. Model and Studio types, changed-file lint, Studio production build and Git diff check pass.
- **Image limit.** The existing exterior renderer shows dashed portions of the outside contour in the top view of both PNGs. The bore measurements come from native geometry. The Studio section shows the cavity after approval.
- **NOT_RUN.** Live natural-language providers, pre-approval section rendering, STEP, mobile and a full local kernel rerun. The broader #324 stays open.

```sh
node "$OUT/preflight.mjs"
bash "$OUT/studio.sh" verified
bash "$OUT/focused.sh"
git diff --check
```
