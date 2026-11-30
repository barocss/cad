# D2352 — Review the same placed plate in local Agent and Studio

FEATURE, rows 04, 12 and 16. [#789](https://github.com/barocss/cad/issues/789). Parent `cecd16d56db3d70d2a6a8caa45393aafb73ef2c1`. Reuse the original [D592](../proposal-approval-evidence-2026-11-11/README.md) and [D593](../placed-proposal-preview-2026-11-11/README.md) assembly proposal and Studio preview. The input file SHA-256 is `e3ebc44a72e03f8e95944246ebdd55b1c7de23d01b73cfbaab21864041e1f5e1`.

`proposals.list` publishes `modelReviewRevision` for an open single-height edit on an independent, visible, upright rectangular extrusion. `query.render` replays that proposal against the accepted root assembly. It checks the placed native solids and the target occurrence's hard requirements before drawing. It uses the existing four-view renderer with the same world-space B-reps that provide the dimensions and the face names. `query.inspect` requires the proposal and image pins, and accepts occurrence-qualified faces in that image. The image pin binds the accepted revision, candidate revision, proposal, orientation, edited body, assembly bodies and PNG bytes. Linked, nested, hidden, rotated and patterned occurrences are outside this case.

| Check | Result |
| --- | --- |
| Parent reproduction | **FAIL**. Local MCP omitted the review pin and refused assembly rendering with `MODEL_REVIEW_SCOPE`. The pending file was unchanged. |
| Native candidate and image | **PASS**. Both plates start 20 × 10 × 11 mm. P1 becomes 10 mm high and changes volume from 2200 to 2000 mm³. P2 stays 11 mm and 2200 mm³ at X40. Native top-face heights, placed bounds and the PNG face legend agree. Both target limits pass at 10 mm and 2000 mm³. The front PNG top edges differ by seven pixels at 7.4 px/mm, and the empty gap is present in both Front and Top. |
| Currentness and approval | **PASS**. A second saved candidate with the same P1 ID and a 9 mm height has a different image. An earlier proposal or image pin, the wrong orientation, and an unqualified face name are refused. The local Agent at L4 cannot approve the assembly edit. Failed and unknown hard requirements refuse before returning an image. |
| Actual desktop Chrome WebGPU | **PASS**. Preview shows −200 mm³. Before and Hide restore both 11 mm plates. These reads retain the accepted document and history, P2 selection, camera and named version. Direct Studio approval changes only P1 and adds one user approval. Project Save, Close, reload and Open restore the accepted proposal and both measured occurrences. The old image request is refused against the reopened document. Six Studio captures, two decoded Agent images, no console or page errors, and 727 verified source hashes before and after. |
| Focused checks | **PASS**. Model 45/45, Studio 28/28, lint, Model and Studio types, production build and diff check. The tool list and prompt use 24,972 of the 25,000 allowed characters. |

The first browser attempt timed out on initial navigation. The second used solid fill pixels as boundary pixels and stopped because the stroke covers the boundary. The final driver measures the ink boundary and checks uninterrupted fill separately. It uses the same synthetic product fixture, source readback and required checks.

Candidate Model revision `fbadd89230ab3974`. PNG SHA-256 `4d6387611572d075c0432c2c1a696867478e7fb3f5403d5d7a3294c1bcf701e4`. The second candidate PNG SHA-256 is `5bfd6f326d8ff9416968405338bb2213df3655e15c977be73c220a4d2a5853b7`. The reopened file SHA-256 for the final run is `26b824fd57a25824c49f860f60ed10fc7722eb1b2d388076401533d8637c117b`.

**NOT_RUN.** Full local suites, general assemblies, a separate live provider, mobile and release. This pass adds the placed case to #789. The drawing image check is next. The mechanical baseline remains 8/10. Whole CAD completion is unmeasured.

## Checks

Run in Node 22.19.0. Use the existing gate for the feature checks and the frozen desktop driver. Keep the driver, MCP transcripts, PNGs and source receipts in the external evidence directory.

```sh
TEST_CONCURRENCY=2 node packages/barocss-cad-model/scripts/test.mjs placed-height-proposal-review toolset tool-contract agent-direct-ruled-proposal racetrack-cavity-depth-proposal-review racetrack-cavity-width-proposal-review proposal-diff nested-parameter-proposal assembly-placement-input
(cd apps/cad-studio && TEST_CONCURRENCY=2 node scripts/test.mjs toolset-mcp proposal-review-availability proposal-drawing-callouts assembly-translate-selection version-tools-mcp)
node "$TSC" --noEmit -p packages/barocss-cad-model/tsconfig.json
node "$TSC" --noEmit -p apps/cad-studio/tsconfig.json
node node_modules/eslint/bin/eslint.js packages/barocss-cad-model/src/chat/{contract,placedHeightProposalReview,toolDefinitions,views}.ts packages/barocss-cad-model/src/chat/part/{modelCandidate,nativeFaceReview,proposals,views}.ts packages/barocss-cad-model/test/placed-height-proposal-review.test.ts
node node_modules/vite/bin/vite.js build apps/cad-studio --outDir "$OUT/dist"
D2352_SOURCE_FROZEN=1 node "$DRIVER" "$OUT/studio"
git diff --check
```
