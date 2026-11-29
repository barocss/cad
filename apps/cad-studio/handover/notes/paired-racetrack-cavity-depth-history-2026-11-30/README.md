# D2332 — Edit the second rectangular racetrack cavity in History

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#786 profile work](https://github.com/barocss/cad/issues/786) · Base `01e569912`.

- **FAIL, original capability.** Open the saved D2331 two-cavity Sweep in headed Studio. History shows the existing sketch link and no cavity depth field. The accepted document and native output are intact.
- **Decision.** Add Cavity 2 axial depth to the original exact racetrack feature editor. Use the uniquely separated axial intervals to find the web-facing wall of the second authored rectangle. Keep its opposite wall and the first cavity fixed. Keep authored edge order and tags. Bind the field to the original unshared literal sketch and selected Sweep. Use native Apply validation for clearance.
- **PASS, desktop Studio.** Closing a draft preserves the original depth of 2 mm. A blank, zero or negative draft disables Apply. Studio refuses the 3 mm draft at web contact and retains the original document and native model. Correct the same field to 2.5 mm and Apply. Undo restores 2 mm. Redo, Save, Close, reload and Open restore 2.5 mm and the same native result. Browser errors, downloads and changes to 1,319 frozen source entries are zero.
- **PASS, native geometry.** Cavity 2 starts at −0.5 mm after the edit. Its far wall stays at 2 mm and the web changes from 1 to 0.5 mm. The exterior and first cavity are byte equal before and after. The accepted model has one solid, three closed shells, 48 faces and 192 pcurves. Native material volume changes from 3,640.460032938478 to 3,471.920216598743 mm³ and agrees with the independent section area and path length. The edited cavity contributes −842.699081698724 mm³. The axial centre is 0.05097087378640777 mm. Maximum pcurve gap is 3.973e-15 mm. The reopened second closure reads 0°. Display-mesh point tests show the moved wall on one straight and one bend. A WebGPU section shows both cavities at both cuts.
- **PASS, automated.** Node 22.19.0 passes 27 Model tests and 45 Studio tests, Model and Studio types, changed-file lint and Studio build. The focused controls cover both signed roll axes, both windings and both authored orders. Check stale and shared owners, native refusal and correction, preserved shell geometry and editable file reload.
- **NOT_RUN.** Agent edit and approval, generalized axis/profile editing, STEP, downstream Boolean and Fillet, mobile, live providers and full local kernel rerun. The native kernel source is unchanged.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
