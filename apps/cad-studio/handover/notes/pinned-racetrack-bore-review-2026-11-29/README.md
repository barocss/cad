# D2322 — Review the pending closed racetrack bore

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#324](https://github.com/barocss/cad/issues/324) · Base `ae81b24db`.

- **FAIL, original capability.** D2321 verifies Studio approval of this bore edit. The same open proposal has no `modelReviewRevision`. A local query returns `MODEL_REVIEW_UNAVAILABLE` before approval.
- **Decision.** Admit one finite parameter edit bound to the concentric hole of the original exact racetrack Sweep. Use the existing candidate replay and revision pins. Verify the original and proposed native bodies, both closed shells, strict boundaries and both rational semicircles at all four rail joins. Require the native outer shell digest to match and verify shell volumes against the swept-area formula. Return the bore radius, wall thickness, volumes, cavity face names and the straight bore faces eligible for native inspection.
- **PASS, local MCP.** `proposals.list` returns a model review revision. `query.render` makes one 49,425-byte four-view PNG. A separate render of the manual R1.5 mm result matches the candidate image byte-for-byte and returns equal view metadata. `query.inspect` pins that image and finds four inward cylinder faces at radius 1.5000000000000002 mm. Wrong image and proposal pins refuse. A copied document with the bore edited to 1.25 mm refuses the old base pin and the stale proposal at its new base revision. Review calls preserve the source files.
- **PASS, native evidence.** The bore increases from 1 to 1.5 mm. The wall decreases from 1 to 0.5 mm. The cavity volume increases from 423.5867590802525 to 953.0702079305664 mm³. The candidate material volume is 741.2768283904576 mm³. The independent result agrees within 1e−7 mm³. The exterior keeps digest `9b6b73c0f7ace388f88ba6c761007a1bb213632ec8e61729caff4c0ba2f15649`. The candidate body digest `483bc4c3eaf6205b2e1e89fdf731d3fe4cfe1fd5021813bf11383a38d26f7dc8` matches the manual, explicitly approved and reopened native B-reps.
- **PASS, actual Studio.** Preview and Hide keep the accepted R1 mm bore. Accept, Undo, Redo, browser-project Save, Close and fresh Open preserve their expected states. The reopened R1.5 mm bore shows both cavity cuts in the WebGPU Y section. Browser errors, downloads and frozen source changes are zero.
- **PASS, automated.** Node 22.19.0 passes 40 Model tests and 22 Studio tests, including the new native proof and refusal cases. Model and Studio types, changed-file lint, Studio production build and Git diff check pass.
- **Image limit.** The Agent uses the existing exterior four-view renderer. Parts of the top outside outline are dashed in both candidate and manual PNGs. The radius and wall claims use the native geometry. Studio shows the actual section after approval.
- **NOT_RUN.** Live natural-language providers, pending Agent section rendering, mobile and a full local kernel run. The broader #324 stays open.

```sh
bash "$OUT/studio.sh" verified
node "$OUT/manual-render.mjs"
bash "$OUT/focused.sh"
git diff --check
```
