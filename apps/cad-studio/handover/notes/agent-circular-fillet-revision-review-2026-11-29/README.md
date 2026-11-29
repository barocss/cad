# D2314 — Review a saved circular Fillet radius through the local Agent

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `bf359d6cc`.

- **Decision.** Use the existing structured MCP tools at L1 on the D2313 Fillet. Discover its current `r` field and pin the R0.25 to R0.35 mm change to the current revision. Use the manual Studio edit as the native reference.
- **PASS, local proposal.** The original revision is `81db53393f72896a`. A stale revision, direct L1 edit and Agent-side acceptance all refuse. The current proposal records an estimated volume delta of −0.186 mm³ while preserving the accepted nodes. The staged file remains byte-identical through the rejected Agent acceptance and the later Studio session.
- **PASS, desktop approval.** Preview and Hide keep the source nodes. Explicit Accept, Undo, Redo, browser project Save, Close and fresh Open preserve the 0.35 mm radius and user approval. The approved authored nodes and native hash match the manual edit exactly. The restored volume is 2,764.2210157338327 mm³ and the native SHA256 is `8e8885a81a971e3fc8a00b442cdea98258457ea0b5aef7e59b2b3c5b37536ec5`. No browser errors, downloads or frozen source changes.
- **PASS, reopened local inspection.** MCP discovers and measures both cylinder contacts and both cone contacts at the reopened revision. Each returns eight samples, at most 2.513e−11 degrees face-normal difference and 2.857143 mm⁻¹ maximum transverse curvature difference. The inspection leaves the reopened document bytes unchanged.
- **PASS, focused automation.** Node 22.19.0 passes 35 Model and 20 Studio tests and the desktop driver syntax check. The six proposal tool calls total 1,097 request and 4,181 response JSON bytes in the transcript. The six reopen queries total 1,218 request and 32,114 response JSON bytes. Counts use newline-delimited JSON serialization of the captured frames.
- **NOT_RUN.** Live natural-language provider, provider token cost, other Fillet families, mobile and full local kernel at this evidence-only commit. Wider #324 acceptance remains open.

```sh
bash "$OUT/studio.sh" verified
bash "$OUT/focused.sh"
git diff --check
```
