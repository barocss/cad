# D2283 — Sweep a trapezoidal ring with two sealed cavities

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `2bd761475`.

- **FAIL, base capability.** Headed Studio drew an R20 native circular rail and selected the original two-cavity Sketch. Exact Sweep declined the profile, Apply stayed disabled and the accepted document stayed intact.
- **Decision.** Use the existing exact hollow Revolution and ring seam binder with four meridian sides per shell. Require both cavities to be axis-aligned rectangles with positive sloped-wall clearance. Require their intervals along the bend axis to have a web greater than ten local tolerances plus the existing roundoff form. Keep the profile and tag order from the Sketch.
- **PASS, native geometry.** Widths 4 and 6 mm yield net volumes `609π` and `830π` mm³, and axial centroids `290/609` and `54/83` mm. Independent signed shell quadrature gives `[704, -76, -19]π` and `[920, -72, -18]π` mm³. Each case has one strict body, three closed shells, 24 faces, 48 edges and 96 bound coedges. Reversed cavity order in the radial-Y frame retains both sets of side names and their distinct signed volumes. Contact, sub-tolerance web, radial-only separation, sloped-wall crossing and a third cavity refuse.
- **PASS, actual desktop.** Headed Chrome exercised Preview, Cancel, Apply and the width edit from 4 to 6 mm. The edit changed the native volume from 1,913.229926036184 to 2,607.521902479528 mm³. Setting the second cavity start to 4 mm would remove the 0.5 mm web. Studio refused the edit and kept the prior document. Undo/Redo, Save, Close and fresh Open restored the edited B-rep. Both cavities and the intervening wall appear in the reopened WebGPU Y section. No browser errors, downloads or writes to the frozen sources.
- **PASS, independent review and guard mutation.** Independent source review checked the exact enclosure, physical axial interval, signed volumes and original order. A scratch inspector confirmed the original web refusal and lost that diagnostic with the web guard removed.
- **FAIL, initial mutation driver.** The driver searched for the unsuffixed variable name. The final run used the compiled name and kept the same input.
- **PASS, affected checks.** Node 22.19.0 passed 298 Sweep, 32 Model and 10 Studio tests, Kernel, Model and Studio types, changed-file lint and the Studio production build. The full kernel run finished with 3,351 PASS, zero FAIL and two existing skips. The outer login shell rejected a reserved exit-status variable after the validation script emitted its complete results.
- **NOT_RUN.** STEP exchange for this profile, arbitrarily placed cavities, live Agent and mobile. Wider #10 acceptance remains open.

```sh
bash "$OUT/desktop.sh" baseline baseline
node packages/barocss-cad/scripts/tool.mjs build:fast
bash "$OUT/desktop.sh" final
node "$OUT/mutate.mjs"
bash "$OUT/validate.sh"
git diff --check
```
