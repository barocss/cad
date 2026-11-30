# D2323 — Replace the copied rail of a closed annular Sweep

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `fac49bcda`.

- **FAIL, original capability.** Actual Studio opens the History editor for both the manually edited and Agent-approved annular part. Both editors omit `Edit Sweep path`. The same command is available for the previously supported filled circle.
- **Decision.** Extend the saved-path command for an exact closed racetrack with one circular bore. Evaluate the original and proposed Sweeps with their resolved parameters. Require one strict solid, two closed shells, genus two and native boundary bindings. Copy the selected Direct curve into the existing Sweep node. Keep the sketch, parameters, source curves, output references and prior approvals. The captured document pin still covers the whole document.
- **PASS, desktop Studio.** Open the Agent-approved R1.5 mm bore. Select a rail whose closing point is displaced by 0.05 mm and a second rail with 1.75 mm bends against the R2 mm exterior section. Both refuse, disable Apply and preserve the accepted part. Cancel, then preview and apply the rail with 30 mm straights in place of 36 mm straights. Undo, Redo, Save, Close, reload and Open preserve their expected states. The reopened History shows the copied rail. The Y section shows both cavity cuts. Browser errors, downloads and frozen source changes are zero.
- **PASS, native geometry.** The shorter rail gives 675.3033826650538 mm³ against 675.3033826650558 mm³ from the swept-area formula. The signed shell volumes are 1,543.5505889486963 and −868.2472062836412 mm³. The reopened B-rep matches the applied B-rep. One solid has two closed shells, 16 faces, 32 edges and 64 directed pcurves. The inner closing joint displays 0° at eight native sample points.
- **PASS, revision and transform controls.** A separate regression copies a translated rail with 46 mm straights and 13 mm bends. It verifies the independent volume and translated centroid after file replay. It preserves the old approval and marks a previously current open proposal stale after the path changes. The old command refuses to run against the changed document.
- **PASS, automated.** Node 22.19.0 passes 39 Model checks and 17 Studio checks. Model and Studio types, changed-file lint, Studio production build and Git diff check pass.
- **FAIL and correction, first checks.** The extracted test fixture omitted one ending knot. The first desktop driver matched a shortened refusal phrase and stopped after the open rail correctly refused. The final runs use the complete knot vector and the actual UI text. The refusal panel still includes the kernel error class prefix.
- **NOT_RUN.** Agent proposal of the path change, downstream feature recovery, STEP, live natural-language providers, mobile and a full local kernel rerun. The broader #10 stays open.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" final
bash "$OUT/focused.sh"
git diff --check
```
