# D2328 — Edit the rectangular racetrack cavity width in History

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `20834fb0e`.

- **FAIL, original capability.** Open the saved D2327 shape in desktop Studio. The Exact Sweep editor has no cavity width field.
- **Decision.** Add a numeric History field for one literal centered rectangular cavity whose sketch belongs to the selected exact racetrack Sweep. Move the two sides along sketch X by the same distance about the outer rectangle center. Preserve the axial coordinates, authored edge order and tags, copied path and feature. Keep the field available while the worker checks an invalid draft. The existing native Apply validation decides wall clearance.
- **PASS, desktop Studio.** Close a 3.25 mm draft without changing the accepted 2 mm model. Blank, zero and negative drafts disable Apply. A 4 mm width touches the outer walls and is refused. The saved document and native output after refusal equal the original. Correct the same field to 3 mm and Apply. Undo restores 2 mm. Redo, project Save, Close, reload and Open restore 3 mm. The reopened field shows 3 mm. Browser errors, downloads and changes to frozen source are zero.
- **PASS, native geometry.** The 4 × 2 mm exterior and its native shell are identical through the edit. The cavity depth stays 1 mm. Both states have two closed shells, 32 faces and 128 bound coedges. Material volume changes from 808.9911184307753 to 674.1592653589794 mm³ and agrees with opening area × path length subtracted from the filled volume. The enlarged void gives −404.49555921538985 mm³ of signed shell volume. The largest measured pcurve gap is 3.973e-15 mm. The reopened transverse closure reads 0°. Two display-mesh point checks move from material to cavity, on a straight and a bend. The WebGPU Y section shows both cuts through the enlarged cavity.
- **PASS, automated.** Node 22.19.0 passes 23 Model tests and 45 Studio tests. Model and Studio types, changed-file lint, Studio build and Git diff check pass. The checks cover both authored hole windings, a displaced source rectangle, a stale Sweep owner, a shared sketch, a parameter reference and correction after a refused draft.
- **NOT_RUN.** Local Agent editing, cavity depth editing, parameter-bound profiles, downstream Boolean and Fillet, STEP, mobile, and a full local kernel rerun. #10 stays open for its wider acceptance scope.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
