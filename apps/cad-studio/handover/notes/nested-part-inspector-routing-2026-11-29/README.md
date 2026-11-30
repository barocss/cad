# D2286 — Move nested part inspector routing out of Studio App

P4 [row 12](../../roadmap-rows/12.md) and [row 22](../../roadmap-rows/22.md) · [#44](https://github.com/barocss/cad/issues/44) · Base `a2305b93e`.

- **Decision.** Move the nested inspector presentation and face-diagnosis attachment binding into `useStudioNestedPartInspector`. Keep the active document and live Open owner with App. Keep the displayed placement checks and the worker-session panel key. App shrinks from 2,133 to 2,125 lines.
- **PASS, actual desktop parity.** Headed Chrome ran nested selection and attachment ownership on the base and final source. Expanded rows and the Block B card agree. Delete preserves the nested selection and document. Selecting Sub restores its original inspector. The current missing-face attachment has the same exact outbound pin for occurrence `p1/p1`, requirement `WIDTH` and face `n1.side3`. Selecting the passing sibling and restoring the version retire the attachment. Saved evidence stays identical. Both desktop observation records compare byte for byte between versions. No browser errors, source changes or downloads.
- **FAIL, broader desktop fixture.** Its native inspector process received SIGKILL before the attachment step. A focused driver ran the actual attachment, retirement, saved-evidence and outbound request checks on both versions. The local scripted CLI ended the selected turn with `error` in both versions. This receipt qualifies the Studio routing and exact request only.
- **FAIL, broader automated Chat checks.** The Studio selection that includes the full Chat suite passed 56 and failed 3. The failing suite has no inputs from the changed App or its new hook. The retained failures cover tool inventory, a scripted plate and the Loft guide field list.
- **PASS, affected checks.** Node 22.19.0 passed 33 Studio and 60 Model tests, Studio types, changed-file lint and the Studio production build.
- **NOT_RUN.** Paid live provider, mobile and a new full-kernel run for this Studio extraction. Wider #44 acceptance remains open.

```sh
bash "$OUT/desktop.sh" baseline-ownership
bash "$OUT/desktop.sh" final
bash "$OUT/validate.sh"
git diff --check
```
