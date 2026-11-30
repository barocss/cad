# D2278 — Match the top of one Box to a native corner

P5 [row 07](../../roadmap-rows/07.md) and [row 31](../../roadmap-rows/31.md) · [#629](https://github.com/barocss/cad/issues/629) · Base `42602bda9`.

- **FAIL, base capability.** Actual Studio selected the two original native corners. The Selection inspector had no Height match action.
- **Decision.** Add Match Box Height for a source corner on the top of the first editable Box and a compatible corner of the second editable Box. The first bottom plane stays fixed. The reference supplies its current native Z once. Reuse the existing Box history replay, command preview and admission for two current native viewport points. Width and Depth keep their existing routes.
- **PASS, actual desktop.** The source top at Z = 8.125 mm matches the reference at 13 mm, with the source bottom at 2.125 mm. Height becomes 10.875 mm and native volume becomes 1,044 mm³. The original second Box B-rep and both feature groups retain their identity. Same-body, reversed, bottom-source and too-low target selections do not offer Height. The existing Width preview still accepts its independent X target. The user can Preview, Cancel and Apply. Undo/Redo and project Save, Close and fresh Open preserve the accepted exact geometry and replayable Box command.
- **PASS, verification.** Node 22.19.0 with 15 Model and 65 Studio checks, Studio types, changed-file lint and production build. The final desktop run froze 1,384 sources and reported no console errors or downloads.
- **FAIL.** No post-change failure was observed.
- **NOT_RUN.** Agent or browser tool entry for Height, other primitive families, full kernel and mobile.

```sh
bash "$OUT/desktop.sh" baseline baseline
bash "$OUT/desktop.sh" height fixed
bash "$OUT/validate.sh"
git diff --check
```
