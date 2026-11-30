# D2287 — Propose an exact Draft with a fixed neutral coordinate

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#14](https://github.com/barocss/cad/issues/14) · Base `80c32a4b2`.

- **FAIL, base capability.** The local stdio Agent omitted the original Draft neutral coordinate when a caller supplied the coordinate without the mode. This refused the D2285 two-wall hexagon proposal. The same operation succeeded with an explicit fixed mode. The command description omitted both neutral values.
- **Decision.** Treat a provided Draft neutral coordinate as fixed when the mode is omitted. Keep explicit modes and the existing Draft builder. Describe both neutral inputs and the supported two-wall hexagon scope through the existing command description.
- **PASS, actual local MCP.** The Agent discovers the fixed world coordinate and stages the original two native face names with Z = 4 mm and +10°. A stale revision, invalid coordinate and collapsing angle refuse without applying changes. At L1 the Agent cannot accept its own proposal.
- **PASS, actual desktop.** Preview and Hide keep the pending document intact. User Accept installs the same exact native B-rep as the manual D2285 Draft, including both wall names, original common edge, native charts and 37,471.14078358756 mm³ volume. Undo/Redo and project Save, Close and fresh Open preserve the approved B-rep. History still displays the editable 4 mm coordinate. No browser errors, source changes or downloads.
- **FAIL, initial baseline driver.** The first driver expected the lower-level kernel wording. The second recognizes the actual outer MCP refusal and verifies the explicit-mode control.
- **PASS, affected checks.** Node 22.19.0 passed 63 Model and 12 Studio checks, Model and Studio types, changed-file lint and Studio production build.
- **FAIL, broad Chat checks.** The broad Chat run retains the same three failures as D2286. The failing test names and count are unchanged.
- **NOT_RUN.** Paid live provider, mobile and a new full-kernel run for this Agent input change. Wider #14 acceptance remains open.

```sh
bash "$OUT/baseline.sh"
bash "$OUT/desktop.sh" final
bash "$OUT/validate.sh"
git diff --check
```
