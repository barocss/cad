# D2300 — Draft five original hexagon walls around an interior plane

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#14](https://github.com/barocss/cad/issues/14) · Base `9651a696e`.

- **FAIL, base desktop.** Select the original walls `side4`, `side5`, `side0`, `side1` and `side2`. A +10° Draft with neutral Z = 4 mm refuses with an out-of-range neutral-plane message. Apply stays disabled and the original extrusion stays intact.
- **Decision.** Admit five consecutive original walls to the existing exact convex hexagon Draft. Keep the signed pull, interior neutral plane, original support ownership, cyclic adjacency, positive wall and strict native checks. Update local Agent discovery for the same supported selection.
- **PASS, independent geometry.** With `s = (Z − 4) tan θ`, the explicit six-corner section has area `1100 − (80 + 20√2)s + (2√2 − 1)s²`. The measured +10° and −12° volumes are 32,665.512159694757 and 60,017.07621071529 mm³. The independent integrals agree within 10⁻⁷ mm³. Side 3 keeps `Y = 30` and normal `[0, 1, 0]`. The four original common edges still pass through their original neutral-plane corners. The 36 pcurve IDs and all original native topology IDs persist. The maximum measured edge-to-surface gap is 4.45 × 10⁻¹⁵ mm.
- **PASS, actual desktop.** Preview, Cancel, Apply, +12° and −34° collapse refusals, +10° to −12° edit, Undo, Redo, Save, Close and fresh Open. The reopened feature shows five original walls, −12° and neutral Z = 4 mm. Browser errors, downloads and source changes are all zero.
- **PASS, feature tier.** Node 22.19.0 passes 194 focused Kernel, 62 Model and seven Studio tests. Signed negative pull, reversed selection order, native save/load and the six-wall fixed-neutral refusal are covered by the kernel regression. Kernel, Model and Studio types, changed-source lint and Studio production build pass.
- **NOT_RUN.** Full local kernel on this commit, downstream Fillet edits on the five-wall profile, live Agent provider and mobile. #14 remains open.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
