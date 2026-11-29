# D2293 — Extract Studio Browser panels and row edit routing

P4 [row 12](../../roadmap-rows/12.md) and [row 20](../../roadmap-rows/20.md) · [#44](https://github.com/barocss/cad/issues/44) · Base `5bd129894`.

- **Decision.** Move the document panels into `StudioBrowserPanels` and the body-row feature editor into `useBrowserActions`. Keep the current document and focus transition in the row handler, and keep the Browser's display state at its existing owner. `App.tsx` goes from 2,125 to 2,111 lines.
- **PASS, actual desktop before and after.** Starting Path cut pattern after opening the earlier Subtract through either Browser or History retains `Subtract 1 (n4)`. A fresh body selection defaults to `Subtract 4 (n13)`. Cancel retains the authored document and Undo label. The path field stays empty in this source-selection check. In the 36-body scene, the same face pick reveals the exact last body and focuses its row, including after reopening a collapsed Browser. The selected objects and view camera stay intact. All six scene JSON records and both observation arrays match between the before and after runs.
- **PASS, actual document panel.** The Drafts and requirement rows display in the Browser. Import a synthetic four-face OBJ reference. A placement value of X = 24 mm stays a draft on blur and applies on Enter. Undo restores X = 0 and Redo restores X = 24. Browser errors, downloads and source changes are all zero across the successful runs.
- **PASS, automated.** Node 22.19.0 passes 34 Studio and 89 affected Model checks. Studio types, changed-file lint and the production build pass.
- **FAIL, initial panel driver.** The first check tried to match the description alone as exact text. The corrected run targets the requirement's labelled row.
- **NOT_RUN.** New geometry, full kernel, mobile and the rest of the open desktop QA index.

```sh
bash "$OUT/studio.sh" baseline
bash "$OUT/final.sh"
bash "$OUT/panels.sh"
bash "$OUT/validate.sh"
git diff --check
```
