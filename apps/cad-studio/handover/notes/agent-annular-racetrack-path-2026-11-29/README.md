# D2324 — Propose a saved annular Sweep path replacement from the Agent

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `2f404ac52`.

- **FAIL, original capability.** Local `query.edit_fields` exposes only the diameter on the existing Sweep. An Agent proposal to edit `path` refuses on the D2323 base.
- **Decision.** Expose eligible copied path choices through the existing edit discovery. Require the model revision and the selected Direct curve revision. Reuse the History command for the native checks and copied geometry. The pinned operation requires Studio approval at every autonomy level. Replay follows the Sweep index by feature identity and keeps the external Direct curve ID literal.
- **PASS, local MCP.** Discover Sweep `n1` at model revision `52dcddd6388d7ae4` and Direct curve `track-short` at revision `02c5133d80b52b1a7bff451c0deedfef542fc05cc3e471d8b4398b8efa3a2275`. Stage `P2` with one changed feature and a reported volume change of −65.974 mm³. A stale model, changed curve with the same ID, open rail, tight bend, current path and missing curve pin refuse. At L4, direct and batch edits and Agent acceptance refuse. The acceptance guard also refuses a copied proposal with its stored approval reason removed. All refusals preserve their input documents. The 23 tool calls across the proposal, refusal controls and reopen readback use 4,934 request bytes and 50,029 response bytes, excluding session initialization.
- **PASS, actual Studio.** Preview and Hide preserve the accepted long rail. Explicit Accept replaces it with the shorter copy. Undo returns the pending proposal. Redo restores approval. Save, Close, reload and Open preserve the edited Sweep. The original sketch, 1.5 mm bore parameter, Direct source curves and prior approval remain equal. Browser errors, downloads and frozen source changes are zero.
- **PASS, native evidence.** The approved and reopened B-reps equal the manual History result. One solid retains two closed shells and 64 pcurves. The material volume is 675.3033826650538 mm³, with signed shell contributions of 1,543.5505889486963 and −868.2472062836412 mm³. The reopened Agent measures eight samples at the inner closure with a maximum normal angle of 8.767e−15 degrees. The Studio WebGPU section shows both cuts.
- **PASS, automated.** Node 22.19.0 passes 41 Model tests and 27 Studio tests. Model and Studio types, changed-file lint, Studio production build and Git diff check pass.
- **Review limit.** The Studio Browser shows accepted bounds during Preview and updates from 60 × 24 × 4 to 54 × 24 × 4 mm after approval. The Agent response reports the new bounding box. The open path proposal has no pinned Agent image review. D2325 covers that capability.
- **NOT_RUN.** Live natural-language providers, downstream feature recovery, STEP, mobile and a full local kernel rerun. The broader #324 stays open.

```sh
node "$OUT/preflight.mjs"
bash "$OUT/studio.sh" verified
bash "$OUT/focused.sh"
git diff --check
```
