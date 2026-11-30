# D2290 — Draft three consecutive original hexagon walls

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#14](https://github.com/barocss/cad/issues/14) · Base `c20eb6d00`.

- **FAIL, base capability.** Headed Studio picked the original front, right and sloping walls of the hexagonal extrusion. Exact Draft refused that selection at the interior neutral Z = 4 mm. Apply stayed disabled and the original document stayed intact.
- **Decision.** Allow three consecutive original walls in the native cyclic order on the admitted upright hexagonal extrusion. Solve their supports simultaneously, retaining the same original charts and corners. Require unique native wall names. Preserve the existing two-wall route, and leave other selections to their original routes. The Agent command description includes the new three-wall scope.
- **PASS, independent native geometry.** At offset `s = (z − 4) tan(angle)` for positive Z pull, the explicit polygon section has area `1100 − (60 + 10√2)s + (√2 − 1/2)s²` mm². The kernel agrees with the integrated volume for both angle signs and reversed pull. Both common edges agree with their analytic endpoints, retain their native names, and meet the original neutral points [40, 0, 4] and [40, 20, 4] mm. Reversed pick order and a continuous chain across the cyclic boundary pass. Disconnected and collapsing selections refuse.
- **PASS, actual desktop.** Three real viewport picks pass Preview, Cancel and Apply at +10°. A +40° collapse is refused before applying. The History edit to −12°, Undo, Redo, Save, Close and fresh Open retain all three planes, both common edges and the 4 mm neutral. Volumes 36,075.770726779025 and 54,729.262094733924 mm³ agree with an independent section integral. The strict native result retains 8 faces, 18 edges, 12 vertices and 36 original coedge chart IDs. No browser errors, source changes or downloads.
- **PASS, independent review.** Independent review checked the cyclic admission, fixed unselected supports, signed geometry and both shared edge criteria.
- **PASS, automated.** Node 22.19.0 passed 192 Kernel, 58 Model and 7 Studio focused tests. Full kernel passed 3,357 with zero failures and two existing skips. Kernel, Model and Studio types, changed-file lint and the Studio production build passed.
- **NOT_RUN.** General polygon counts, arbitrary pull, external STEP readers and mobile. Wider #14 acceptance remains open.

```sh
bash "$OUT/desktop.sh" baseline --baseline
node packages/barocss-cad/scripts/tool.mjs build:fast
bash "$OUT/desktop-final.sh" final
bash "$OUT/validate.sh"
git diff --check
```
