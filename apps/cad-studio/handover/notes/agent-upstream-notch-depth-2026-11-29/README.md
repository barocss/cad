# D2318 — Review the upstream notch depth with the original Fillet

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `c31015166`.

- **Decision.** Use the saved D2317 part with one box Subtract and one R0.35 Fillet. Change the cutter Extrude Distance from 1.25 to 1.15 mm. The cut top moves from Z0.75 to Z0.65 mm and remains below the lower Fillet contact at Z0.855025253169417 mm. Use the manual Studio History edit as the reference for the local Agent proposal.
- **PASS, local MCP.** Discover feature `n3`, field `h` and revision `f52b15001c162341`. Stage one proposal which changes that field. The Agent reports an estimated volume increase of 0.449 mm³. A stale revision, direct L1 edit and Agent-side acceptance each refuse and leave the accepted nodes unchanged. The six proposal calls use 1,119 request and 6,388 response JSON bytes from the line-delimited transcript.
- **PASS, actual Studio.** Edit the original cutter through History in one fresh session. In another session open the staged proposal, Preview, Hide and verify the accepted document. Explicitly Accept, Undo, Redo, Save, Close and reopen. The Agent-approved nodes and native B-rep digest match the manual result after approval and reopen. The reopened editors show the 1.15 mm Distance and original 0.35 mm Fillet radius. The edited source node is the only authored node that changes. Browser errors, downloads and frozen source changes are zero.
- **PASS, native geometry and reopened inspection.** Four directed trim supports keep their normal and signed plane station. The independent volume is 2,759.0530480841508 mm³. The actual volume is 2,759.053048099124 mm³. The reopened strict genus-1 body keeps all 36 directed bindings and the original four complete Fillet curves and measurements. Local MCP returns eight samples per contact with at most 2.513e−11 degrees normal difference and a transverse curvature difference of 2.857143 mm⁻¹. The read-only reopen uses six tool calls, 1,218 request bytes and 39,312 response bytes. The native digest is `fbc9d60ab2d94707d1e151344d3705f923b819693b9fb6f6af3c04da19a52590`.
- **FAIL, first test driver.** The first comparison required an equal chart origin on each unchanged support. The cutter's back-wall chart origin moved within the same plane. The final run compares the normal and its signed station. It preserves the failed run and checks the intended physical planes.
- **PASS, automated.** Node 22.19.0 passes 35 Model checks, 20 Studio checks, desktop driver syntax and Git diff check.
- **NOT_RUN.** Overlapping cutter and Fillet, other upstream feature families, live natural-language providers, provider token cost, full local kernel rerun at this evidence-only commit and mobile. The broader #324 acceptance remains open.

```sh
bash "$OUT/studio.sh" final
bash "$OUT/focused.sh"
git diff --check
```
