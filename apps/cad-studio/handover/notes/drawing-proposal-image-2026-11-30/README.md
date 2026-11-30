# D2353 — Pin the drawing sheet image to a pending proposal

FEATURE, rows 04, 11, 12 and 16. [#789](https://github.com/barocss/cad/issues/789). Parent `f496123bd704f56bfd855f367fffdaa1a57ae3e7`. The [D1689](../drawing-proposal-callout-review-2026-11-22/README.md) two-sheet counterbore is the retained input. Its original file SHA-256 is `0ad88b52c61fb1d1701df7eea8f123cc6f70cfc928082cd7b2ec178b4ae49991`.

Use `drawing.dimensions` with `include_svg: true` to read a whole base-part sheet. The result includes the literal marks and the UTF-8 SVG with its SHA-256. The sheet that supplies the dimension values also supplies the SVG. Use the same option with the existing `review` input to read the working and candidate sheets. The candidate returns `reviewRevision`, which binds the proposal, both sheet revisions and both image digests. Pass it as `review.expectedReviewRevision` to require the same pair. The comparison follows the saved continuation-sheet ID. The exact SVG is carried as vector text in the existing result. The local visual check renders that image in Chrome.

The SVG option refuses unresolved dimensions and unsupported sheet scopes. The inline limit is 64 KiB per sheet. Candidate review verifies current hard requirements before returning the candidate. Missing or failing checks, stale sources and stale image pins return no image. The existing call without `include_svg` keeps its text-only result.

| Check | Result |
| --- | --- |
| Original local MCP | **FAIL for image evidence**. The pending proposal returned the Sheet 2 mark `Ø4 THRU  CBORE Ø8 × 2 DEEP` and source `0a9dd9d36631c69b`. It returned no sheet image. |
| Candidate and control | **PASS**. Working 4 mm, candidate 2 mm and alternative 3 mm produce three independently decoded SVGs. Sheet 2 owns `d4` in Top. Its paper geometry keeps the 80 × 40 mm outline and radii 2 and 4 mm. The candidate's through diameter remains 4 mm. The source mark changes from `8ca4d80d41e58a57` to `0a9dd9d36631c69b`. The alternative image pin is refused and repeating the correct pin is stable. Failed and unknown required volume and an unresolved `d4` return no SVG. |
| Actual desktop Chrome WebGPU | **PASS**. Studio reports +75.4 mm³ for the proposed depth change. Before/After, Hide, switch to a second proposal, a delayed real worker reply and Retry keep the working document until explicit user Accept. Agent L1 acceptance is refused. Save and fresh Open retain the user's approval and the 2 mm callout. The original three dimensions and circle radii match across seven non-title SVG mark groups in both working and reopened Studio exports. The fixture has no authored title. Studio uses the filename and the local Agent uses `part`. |
| Reopened native read | **PASS**. The independent browser oracle checks material volume and centroid in the original and approved model. The reopened Agent revision, dimensions, printed text and entire `image` record exactly match the pending candidate. A subsequent Studio edit can restore the 4 mm depth and draw its current callout. |
| Saved camera and selection | **PASS**. A second desktop file contains a saved orthographic camera. The local Agent checkpoint review returns the same 2 mm candidate. Actual Studio Preview, Before and Hide keep the accepted document, History, selected body and live camera. Explicit approval, native Save and fresh Open retain the authored camera. The five additional captures have no console or page errors. |
| Scope checks | **PASS**. Model 47/47, Studio 22/22, Model and Studio types, lint, production build and diff check. The 13-tool prompt stays at 24,986 of 25,000 characters. The browser verified 734 frozen source hashes, 17 Studio captures and nine SVG XML decodes without console or page errors. |

One camera harness attempt staged a proposal before Studio normalized default rendering settings. The resulting stale refusal was correct. Another compared JSON property order in the saved and reopened document. The final camera run stages after file admission and compares parsed document values. The first main browser control compared a geometric diameter of `4.000000000000001` with the integer `4`. The final driver uses a `1e-12` mm numeric tolerance for this check. Initial focus and type checks also caught test-harness assertions about session bookkeeping and fixture types. The final tests check the document and use valid test types.

The working, candidate and alternative SVG SHA-256 values are `25d4508502b7e53f18afd1d591dfb03586315bf832412cad1ca065a9feb5fb4e`, `6d70bc9ead314861b18e1c10d56f1cc286483f0637531c4187f962cf4ff0a974` and `92a6fec6275df9bfa9dcd9c63c835d9ff71d7972b5a27b0bc4c889cae5c8b4c2`.

**NOT_RUN.** Full local suites, general sheet and assembly SVG parity, external vision, mobile, manufacturing PDF and release. The mechanical baseline remains 8/10. Whole CAD completion is unmeasured.

## Checks

Use Node 22.19.0, the installed Chrome and Playwright, the existing heavy-job gate and an external evidence directory.

```sh
TEST_CONCURRENCY=2 node packages/barocss-cad-model/scripts/test.mjs drawing-proposal-image drawing-stack-tool drawing-radius-read drawing-diameter-read drawing-parameter-hole-callout toolset tool-contract output-requirement placed-height-proposal-review
(cd apps/cad-studio && TEST_CONCURRENCY=2 node scripts/test.mjs toolset-mcp proposal-drawing-callouts proposal-review-availability version-tools-mcp)
node "$TSC" --noEmit -p packages/barocss-cad-model/tsconfig.json
node "$TSC" --noEmit -p apps/cad-studio/tsconfig.json
node node_modules/eslint/bin/eslint.js packages/barocss-cad-model/src/chat/{contract,drawing,drawingToleranceStack,groups}.ts packages/barocss-cad-model/src/chat/part/drawingReview.ts packages/barocss-cad-model/test/drawing-proposal-image.test.ts
node node_modules/vite/bin/vite.js build apps/cad-studio --outDir "$OUT/dist"
D2353_SOURCE_FROZEN=1 node "$DRIVER" "$OUT/studio"
git diff --check
```
