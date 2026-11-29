# D2337 — Show the stock removed by the reviewed access cut

P5 [row 04](../../roadmap-rows/04.md) and [row 07](../../roadmap-rows/07.md) · [#789](https://github.com/barocss/cad/issues/789) · Base `62b1b04b8`.

- **FAIL, original review display.** Studio showed `Volume change −5 mm³` in the proposal card and `−3 mm³` in the WebGPU overlay. The 2 mm³ removed from the stock did not appear. The card sums output volumes and the overlay differences the geometry of the unions. Both include effects of removing the cutter from the output.
- **Decision.** Ask the existing proposal diff worker for the stock-only value after it checks the current proposal and the actual candidate with D2336's native review. Present the value separately from `Output volume change`. Label the overlay `Scene` and retain its fractional volume. Bind the reply and cache to the displayed source, proposal and candidate. Unrelated proposals still use the original review.

| Cutter width | Stock removed | Scene removed | Change in summed output volumes |
| --- | --- | --- | --- |
| 2 mm | 2 mm³ | 3 mm³ | −5 mm³ |
| 3 mm | 3 mm³ | 4.5 mm³ | −7.5 mm³ |

- **PASS, actual desktop Studio.** Preview, Before, After and Hide preserve the pending model. Editing the source width clears the old preview and disables acceptance. The old ordered command refuses on Rebase because its source revision changed. Undo restores the 2 mm³ review. Opening the independently staged wider file in the same context tests the same `P1` ID on a new document and shows 3 mm³. User approval matches both pinned D2336 native bodies, each with 168 bindings and the first cavity sealed. Save, Close, reload and Open preserve the wider result. The WebGPU section shows both cavities and the single access. Seven checkpoints and 1,320 frozen source paths complete with zero browser errors or downloads.
- **PASS, affected checks.** Node 22.19.0 passes 44 Model and 69 Studio tests, changed-file lint, Studio types and production build. The card tests cover stale values and original labels. The chip test verifies the 4.5 mm³ value and preserves ordinary chip rounding. An unrelated drafted Fillet proposal preserves the 19.13 mm³ preview delta, Before and After, Hide, acceptance and Undo/Redo in both desktop viewports. Its 14 checkpoints and 1,319 frozen paths pass.
- **NOT_RUN.** Broad workflow and full kernel reruns, live language provider, mobile and release. #789 remains open for other workflows.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
bash "$OUT/control.sh"
```
