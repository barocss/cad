# D2294 — Draft four consecutive original hexagon walls

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#14](https://github.com/barocss/cad/issues/14) · Base `c00515260`.

- **FAIL, base desktop.** Pick the four original front, right, diagonal and left walls. Positive Z Draft at +10° and fixed Z = 4 mm refuses the interior neutral. Apply stays disabled and the accepted stock remains intact.
- **Decision.** Admit up to four consecutive original walls on the exact upright convex hexagon extrusion at a strictly interior neutral plane. Reuse the support intersections, cyclic ownership, planar trim rebinding and strict noncollapse tests. The same selection scope appears in local Agent discovery.
- **PASS, independent geometry.** At `s = (z − 4) tan(angle)`, the explicit section polygon has area `1100 − (80 + 10√2)s + √2s²` mm². Its integrated volumes are 34,060.88221650328 and 57,801.78995710815 mm³ at +10° and −12°. The kernel agrees with these volumes and their first moments. Three retained common edges meet the original neutral corners at [0, 0, 4], [40, 0, 4] and [40, 20, 4] mm. The native result keeps 8 faces, 18 edges, 12 vertices and all 36 coedge chart IDs. Reversed picks and signed pull controls pass. Disconnected selection and cap collapse refuse.
- **PASS, actual desktop.** The four native face picks pass Preview, Cancel and Apply. +16° and −34° refuse when the cap section collapses. The −12° edit, Undo, Redo, project Save, Close and fresh Open retain the three common edges, 4 mm neutral coordinate and approved density-independent volume. Browser errors, downloads and source changes are all zero.
- **PASS, automated.** Node 22.19.0 passes 193 focused Kernel, 61 Model and 7 Studio tests. Full kernel result is 3,358 PASS, 0 FAIL and 2 existing skips. Kernel, Model and Studio types, changed-file lint and the Studio production build pass.
- **FAIL, initial desktop driver.** The second refusal re-created the closed Kernel detail disclosure. The corrected driver opens it before comparing the failure reason.
- **NOT_RUN.** Wider polygon selections, arbitrary pull, STEP, mobile and the broader #14 geometry.

```sh
bash "$OUT/studio.sh" baseline --baseline
node packages/barocss-cad/scripts/tool.mjs build:fast
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
