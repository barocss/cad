# D2279 — Propose an exact Box height match through the local Agent

P5 [row 04](../../roadmap-rows/04.md) and [row 31](../../roadmap-rows/31.md) · [#629](https://github.com/barocss/cad/issues/629) · Base `c8ac1b710`.

- **FAIL, base capability.** A real local stdio Agent found both original native endpoints and used the current revision. The proposal refused `boxVertexAxis: "z"` and kept the file bytes.
- **Decision.** Add the Z option to the existing two-endpoint proposal for the original Box at sketch index 0. Resolve the two native owners and the original +Z source before editing. Apply the same numeric height through the existing Box-aware Extrude edit. Height exclusion restores the changed Extrude itself. Preserve the existing approval policy and width and depth inputs.
- **PASS, local MCP.** Missing or stale revision, a bottom source, the wrong reference owner, the too-low target and mixed fields refuse. Direct Agent edit and Agent acceptance with autonomy 4 refuse. The accepted source top reaches Z = 13 mm from 8.125 mm. Its bottom stays at 2.125 mm and the entire reference B-rep stays identical. The native volume is 1,044 mm³ and the centroid is [8.25, −0.5, 7.5625] mm.
- **PASS, actual desktop.** Studio opens the pending proposal. Preview and Hide keep the original document. User Accept installs the exact candidate. Undo/Redo and project Save, Close and fresh Open retain the same two editable original Boxes and native shapes. The final run froze 1,645 sources with zero page and console errors and zero downloads.
- **PASS, affected checks.** Node 22.19.0 passed 56 Model and 28 Studio checks. Model and Studio types, affected lint and production build passed.
- **FAIL.** No post-change failure was observed.
- **NOT_RUN.** Dedicated browser Height grant, full kernel, mobile and live providers.

```sh
node "$OUT/baseline.mjs"
bash "$OUT/desktop.sh" first
bash "$OUT/validate.sh"
git diff --check
```
