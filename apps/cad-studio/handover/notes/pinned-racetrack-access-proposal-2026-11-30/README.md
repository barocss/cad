# D2336 — Pin the Agent access Subtract to its image and native walls

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#789](https://github.com/barocss/cad/issues/789) · Base `1a035d686`.

- **FAIL, original review coverage.** Local MCP at L1 stages the ordered Box Subtract and preserves the active geometry. It has no `modelReviewRevision` for this proposal. `query.render` returns `MODEL_REVIEW_UNAVAILABLE`. The file stays unchanged during the failed review.
- **Decision.** Admit one ordered, revision-pinned Subtract of the original paired rectangular Exact Sweep and its separate Box. Replay the candidate on a copy. Verify the recorded operands and resulting body, strict B-rep, native edge bindings, the four port walls, removed stock and the sealed first cavity. Use the existing model review pins and four-view renderer. The user still approves the proposal in Studio at L1.
- **PASS, native geometry.** The two candidates retain all 168 directed edge bindings. They leave 3,469.920216598712 and 3,468.920216598712 mm³ of stock. The independent opening dimensions give 2 and 3 mm³ of removed stock. The first cavity's 24 noncoplanar boundary curves match across the native rebuild. Its oriented supports and positive 539.3274122871842 mm³ void volume match. Coplanar faces can merge. The four port walls agree with the independent Box plane positions and normal directions.
- **PASS, local MCP.** Both 1,000 × 1,000 PNGs decode and match separate manual renders byte for byte, including the four view legends. Their sizes are 74,545 and 74,708 bytes. The wall query reports the same candidate and image digests. Old model, proposal and image pins, another orientation and the other candidate's image refuse. The rendered candidate hash matches the approved and reopened Studio B-rep. The review fixture sends 35 tool calls with 8,317 request bytes and 501,617 response bytes, including images. Five initialization calls are excluded.
- **PASS, desktop Studio.** Preview and Hide leave the accepted document unchanged. Explicit user approval applies the candidate. Undo, Redo, Save, Close, reload and Open preserve it. The reopened rim measures 90°. History edits the cutter from 2 to 3 mm and produces the second pinned B-rep. The WebGPU section shows the port and both cavities. Six checkpoints preserve 1,324 frozen source paths with zero browser errors or downloads.
- **Open preview display case.** For the 2 mm cutter, the current Studio overlay shows a 3 mm³ change in the scene union. The proposal card shows a 5 mm³ reduction in the sum of output volumes. Both include effects of removing the cutter from the result. The actual stock removal is 2 mm³. D2337 will distinguish these measurements in Studio before approval.
- **PASS, automated.** Node 22.19.0 passes 52 affected Model and 54 Studio tests, changed-file lint, Model and Studio types, Studio build and `git diff --check`. The focused test verifies the two widths, opposite straight and reversed rail. It declines misplaced tools, invalid proposals and changed inputs.
- **FAIL, retained setup.** The first focused launch used the Mac's default Node 18 and stopped before tests. A subsequent test expected the unreversed local axis intervals on a reversed rail. The corrected expectation passes on Node 22.19.0. An initial type check also required explicit types for the numeric tolerance and the inspected face. Those annotations emit the same JavaScript. The final MCP images, native checks and desktop workflow pass after the type corrections.
- **NOT_RUN.** Full kernel rerun for this Model change, live language provider, mobile, unrelated Boolean shapes, assembly and drawing review, and release. #789 remains open.

```sh
node "$OUT/baseline.mjs"
bash "$OUT/gated.sh" review
bash "$OUT/gated.sh" studio verified
bash "$OUT/gated.sh" validate
```
