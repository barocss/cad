# D2306 — Draft a complete original hexagon after upright rigid placement

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#14](https://github.com/barocss/cad/issues/14) · Base `4d40ce898`.

- **FAIL, original desktop.** The selected six walls belong to one original hexagon extrusion placed by a +30° world Z rotation and [12, −7, 5] mm translation. Draft at +10° and world neutral Z = 9 mm refuses the selection with an out-of-range neutral-plane message. Apply stays disabled and the source stays intact.
- **Decision.** Reuse the original rigid placement ownership check for the complete six-wall selection. Each authored placement keeps world +Z. Pass the current placed native stock and the world neutral into the existing exact Draft constructor. The current world's cap, wall, curve and trim identities provide the source for the result.
- **PASS, native geometry.** Product volume is 31,293.83967498125 mm³ at +10° and 64,024.29568805197 mm³ at −12°. The independently transformed centres are [22.26833532661146, 15.21472150515459, 21.76499377396309] and [22.49815526939235, 14.81666168766552, 27.71185647232532] mm. The cap planes are at Z = 5 and 45 mm and the six edge axes pass their original placed corners at Z = 9 mm. The original native identities and all 36 pcurve IDs persist. A +25° collapse and the tilted X-rotation control still refuse.
- **PASS, actual desktop.** Preview, Cancel and Apply the complete selection. Refuse collapse, edit to −12°, Undo, Redo, Save, Close and fresh Open. The reopened Draft shows the same original selection and fixed world neutral. The native and viewport volumes match the oracle. Browser errors, downloads and source changes are all zero.
- **PASS, feature tier.** Node 22.19.0 passes 196 focused Kernel, 64 Model and nine Studio tests. Kernel, Model and Studio types, affected-source lint and Studio production build pass.
- **FAIL, initial independent driver.** The first native mass call omitted the required density argument. The corrected driver uses density 1 and verifies the same geometry.
- **NOT_RUN.** Full local Kernel on this commit, partial placed wall runs, downstream Fillets on this placed profile, tilted pulls, live Agent provider and mobile. #14 remains open.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
