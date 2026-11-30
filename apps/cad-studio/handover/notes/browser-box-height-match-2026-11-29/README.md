# D2280 — Share one browser proposal to match Box height

P5 [row 04](../../roadmap-rows/04.md) and [row 31](../../roadmap-rows/31.md) · [#204](https://github.com/barocss/cad/issues/204) · Base `c2d6fd4ed`.

- **FAIL, base capability.** Actual Chrome on the production Studio build has the shared summary, plane measurements and existing dimension grants. Height has no grant or proposal descriptor.
- **Decision.** Share `cad_part_propose_box_height_match` through its own one-use grant for two current original Boxes. Accept only the two body keys, expected revision and `min-z` or `max-z`. Resolve the original native endpoints and reuse the local Agent height proposal, including explicit Studio approval.
- **PASS, actual browser.** Headed Chrome with real browser WebMCP and WebGPU exercised the production build. The Width grant retires an issued Height descriptor. Each successful Height proposal consumes its descriptor. Wrong side, unexpected scalar, wrong owners and stale revision refuse. The Max Z proposal at 13 mm previews a 468 mm³ increase and is rejected. The Min Z proposal at 9 mm previews 84 mm³ and is explicitly accepted. No geometry changes during review.
- **PASS, history and native geometry.** Approved height is 6.875 mm. The bottom remains Z = 2.125 mm, volume is 660 mm³ and centroid is [8.25, −0.5, 5.5625] mm. The second native B-rep is byte-identical. Undo/Redo and browser project Save, Close and fresh Open restore the same accepted result. Grants reset on the new page. No browser errors or downloads.
- **PASS, affected checks.** Node 22.19.0 passed 34 Model and 19 Studio checks, changed-file lint, Model and Studio types, native file readback and production build.
- **FAIL.** No post-change failure was observed.
- **NOT_RUN.** Browser direct edit, live provider, mobile and full kernel. The broader L2 direct-edit decision in #204 remains open.

```sh
bash "$OUT/build.sh"
bash "$OUT/built.sh" desktop-fixed fixed
bash "$OUT/validate.sh"
git diff --check
```
