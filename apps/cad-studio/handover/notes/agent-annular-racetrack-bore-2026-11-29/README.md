# D2321 — Approve a closed racetrack bore edit from the local Agent

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `e2de0c4af`.

- **Decision.** Open the saved D2320 part at R1 mm. Set `BoreRadius` to 1.5 mm in desktop Studio for the manual reference. Start the Agent from a second copy of the R1 mm part. Use the existing local MCP proposal and Studio approval paths.
- **PASS, local Agent.** `query.summary` discovers `BoreRadius` and the two authored features. `query.rebuild` reports `f621a27bf5d892ca`. A direct L1 edit, an R2 mm proposal that reaches the outer circle and Agent acceptance each refuse without writing to the document. The valid proposal reports an estimated material volume change of −529.483 mm³. It leaves the accepted parameter and feature nodes unchanged. The seven proposal calls use 1,063 request bytes and 9,129 response bytes, including JSON line delimiters and excluding initialization.
- **PASS, actual Studio.** Open the staged document in a fresh session. Preview and Hide preserve the accepted R1 mm part. Explicit Accept changes the bore to R1.5 mm. Undo returns to the pending proposal. Redo restores the approval. Save, Close, reload and Open preserve the approved document, the R1.5 mm parameter and the Y section through both sides. Browser errors, downloads and frozen source changes are zero.
- **PASS, native result.** The manual, approved and reopened B-reps are equal. The rail, both authored feature nodes and the native outer shell keep their original definitions. The body retains two closed shells, 16 faces and 64 directed pcurves. The independent swept-area volume at R1.5 mm is 741.2768283904416 mm³. Native material volume is 741.2768283904393 mm³. Signed outer and inner shell volumes are 1,694.3470363210138 and −953.0702079305664 mm³. The native B-rep digest is `22e2fa731debcf5a135d0c1ae72408cc4cc318675799026153f398bd3e562cbe`.
- **PASS, readback.** The reopened MCP revision is `52dcddd6388d7ae4`. The original inner closure uses eight native samples. The maximum normal angle is 8.767e−15 degrees. Four readback calls use 596 request bytes and 19,550 response bytes. The readback leaves the approved file byte-for-byte equal.
- **FAIL, pending Agent model review.** The open proposal has no `modelReviewRevision`. A separate local call confirms `MODEL_REVIEW_UNAVAILABLE` and preserves the staged file. Studio Preview is available. D2322 adds the Agent-side review of the pending bore.
- **PASS, automated.** Node 22.19.0 runs 35 Model checks, 20 Studio checks, driver syntax and Git diff check.
- **NOT_RUN.** Live natural-language providers, other closed paths, mobile and a new full kernel run for this evidence-only delivery. The broader #324 stays open.

```sh
bash "$OUT/studio.sh" verified
bash "$OUT/focused.sh"
node "$OUT/candidate-baseline.mjs"
git diff --check
```
