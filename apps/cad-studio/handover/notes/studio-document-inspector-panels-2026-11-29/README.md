# D2302 — Group Studio document inspector panels

P4 [row 12](../../roadmap-rows/12.md) and [row 22](../../roadmap-rows/22.md) · [#44](https://github.com/barocss/cad/issues/44) · Base `5ffc10088`.

- **Decision.** Place the BOM, Rebuild, Variants, Library and Parameters views and their display rules in one inspector component. Place the existing Versions and Assembly Steps elements in order between Rebuild and Variants. App supplies the existing state and document-owned callbacks. App changes from 2,111 to 2,110 lines and from 177,161 to 176,350 bytes. The extracted component has 44 lines.
- **PASS, actual before and after.** Twelve desktop observations and five captured document, body, selection and history states match byte for byte. Rebuild and Variants coexist. BOM, Library and Parameters take their existing precedence. Closing each panel reveals the previous panels in order. Rebuild precedes Versions in the DOM.
- **PASS, current document.** Editing Height from 10 to 14 mm gives 2,000 to 2,800 mm³. Undo and Redo restore the accepted values. Drawing hides the document inspector panels. Model restores Parameters. Browser project Save, Close and fresh Open restore Height 14 mm. Browser errors, downloads and source changes are all zero.
- **PASS, affected checks.** Node 22.19.0 passes 28 focused Model and 29 Studio tests. Studio types, affected-source lint, the production build and diff check pass.
- **NOT_RUN.** Full Kernel, Assembly Steps overlap in a populated assembly, mobile and external library import for this refactor. #44 remains open.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
