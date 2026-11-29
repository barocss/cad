# D2292 — Review a Draft angle edit with its original Fillet

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#12](https://github.com/barocss/cad/issues/12) · Base `a45e3d205`.

- **FAIL, base local Agent.** `query.edit_fields` reports `n2` and its current angle of +10°. A revision-pinned `features.edit` proposal with `values.deg = -12` refuses because the rematcher reports that `n1.side0|n1.side1` is gone. The stored document and revision remain identical.
- **Decision.** Apply the D2291 native corner proof when the existing Agent edits only the angle of the supported base-part Draft. Require the current revision and a proposal for this reference refresh. The Agent runs the ordinary candidate evaluations and Studio owns approval. The original edge owner and numeric radius remain in the approved recipe.
- **PASS, local stdio.** The real MCP server stages one proposal and keeps all accepted nodes until approval. Stale or missing revision, nonnumeric angle, wall collapse, direct L1 editing and Agent acceptance all refuse. The focused command test also exercises the proposal-only guard before any host autonomy gate.
- **PASS, actual desktop.** Headed Chrome Preview and Hide preserve the accepted +10° document. Explicit user Accept, Undo, Redo, browser project Save, Close and fresh Open preserve the −12° Draft and R0.5 Fillet. The approved and reopened authored nodes and B-rep digest match the manual D2291 revision. Volume is 54,727.237487848804 mm³. The strict result has one closed shell, 9 faces and 21 edges. Browser errors, downloads and source changes are all zero.
- **PASS, automated.** Node 22.19.0 passes 40 Model and 26 Studio checks. Model and Studio types, changed-file lint and the Studio production build pass.
- **FAIL, initial evidence drivers.** The first local driver queried the wrong action group for edit fields. The first desktop driver expected a feature-specific refusal where the L1 host refused the direct edit first. Both corrected drivers preserve those refusal receipts.
- **NOT_RUN.** Live natural-language provider, other Fillet and Draft families, mobile and full kernel suite. First mechanical CAD remains 8/10. Wider #12 acceptance remains open.

```sh
bash "$OUT/baseline.sh"
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
