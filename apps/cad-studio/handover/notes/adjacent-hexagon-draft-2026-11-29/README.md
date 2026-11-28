# D2285 — Draft two adjacent hexagon walls about an interior neutral plane

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#14](https://github.com/barocss/cad/issues/14) · Base `db2593853`.

- **FAIL, base capability.** In headed Studio, the original 40 mm hexagonal extrusion and two actual viewport face picks refused Draft about Z = 4 mm. Apply stayed disabled and the document stayed intact.
- **Decision.** For exactly two adjacent original sides of one upright convex hexagonal extrusion and signed world Z pull, turn both support planes around a strict interior horizontal neutral. Intersect both turned supports and their existing neighbors at the caps. Positive end gaps protect every intermediate section. Rebind only affected native planar charts and edges in the original topology.
- **PASS, native kernel.** An independent oblique profile checks inward and outward angles, reversed pull and reversed face order. The volume follows `7680 − 2800t − 875t²/36` mm³ with signed slope `t`. Both cap-collapse controls refuse. Native save and load preserve the result. The strict body retains 8 faces, 18 edges, 12 vertices, 36 oriented coedges and their original chart IDs.
- **PASS, actual desktop.** The original front and right picks pass Preview, Cancel and Apply at +10°. A +40° collapse refuses with the accepted document intact. Editing to −12°, Undo, Redo and browser project Save, Close and fresh Open preserve both faces and the same neutral plane. The common straight edge crosses its original point [40, 0, 4] mm. All unmoved supports retain their planes. Native volumes 37,471.14078358756 and 52,513.97584112678 mm³ agree with the independent section integrals. No browser errors, source changes or downloads.
- **PASS, independent review and mutations.** Independent geometry review checked the two-support solution, end clearance, original chart ownership and signed volume. Single-wall and bypassed-clearance scratch inspectors lose the correct volume and collapse diagnostic respectively.
- **FAIL, initial desktop driver.** The file opened with its two original nodes. The first driver waited for one node. Both accepted desktop runs use the actual authored count.
- **PASS, automated.** Node 22.19.0 passed 190 Kernel, 51 Model and 7 Studio focused tests. Full kernel passed 3,353 with zero failures and two existing skips. Kernel, Model and Studio types, changed-file lint and the Studio production build passed.
- **NOT_RUN.** Curved or holed walls, general polygon sizes, arbitrary pull planes, STEP and mobile. Wider #14 acceptance remains open.

```sh
bash "$OUT/desktop.sh" baseline-r2 --baseline
node packages/barocss-cad/scripts/tool.mjs build:fast
bash "$OUT/desktop-final.sh" final
node "$OUT/mutate.mjs"
bash "$OUT/validate.sh"
git diff --check
```
