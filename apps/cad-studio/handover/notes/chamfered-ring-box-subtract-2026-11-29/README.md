# D2309 — Retain chamfered ring joints through a native box Subtract

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `84bd2b438`.

- **FAIL, actual baseline binding.** Studio subtracts a native box at X 20–24, Y −0.75–0.75 and Z −0.5–0.5 mm from the unchanged D2307 filled ring. The subtraction crosses only the original R23 cylindrical exterior. It produces a strict genus-1 solid at the correct volume. The four outer R23 and four inner R17 half-circles at Z ±1 each lose both pcurves. Edit and fresh Open retain the same loss.
- **Decision.** Reuse the existing original Sweep and rectangular box qualification. Admit the coaxial cylinder and cone pair only after complete edge comparison, reciprocal winding and full boundary proof. Require the same cone coefficients, knot domains and face direction. Bind the cylinder against its current chart and apply both pcurves together.
- **PASS, native.** The qualified 1 mm cutter removes 4.493884893996665 mm³ by independent circular strip integration. The actual volume is 2,760.1076502650217 mm³. The 1.25 mm cutter leaves 2,758.9841790415226 mm³ and centroid Z −0.00025450291452229864 mm. Geometry, topology and all non-pcurve fields compare exactly before and after the change on Apply, edit, Undo and reopened edit. The eight measured cylinder and cone half-circles now carry both pcurves. Bound uses increase from 6 to 22. A changed cone chart or reversed cone owner loses binding authority even when the original circle still matches.
- **PASS, actual desktop.** Create the box and Subtract on the original saved ring. Edit Distance from 1 to 1.25 mm, Undo, Redo, Save, Close and fresh Open. The original edited native result reopens exactly. The native joint inspector measures 45° on all eight restored joints. Browser errors, downloads and frozen source changes are zero.
- **PASS, automated.** Node 22.19.0 passed 43 focused tests, 304 Sweep, 32 Model and 11 Studio tests. The full kernel run passed 3,372 tests with zero failures and 2 existing skips. Kernel, Model and Studio type checks, changed-file lint and the Studio production build passed.
- **FAIL, remaining original joints.** The eight R18 and R22 cone and plane half-circles at Z ±2 still have no pcurves. This observation defines D2310. The measured cylinder and cone pairs do not establish binding for those owners.
- **NOT_RUN.** Hollow chamfered ring Subtract, Fillet, additional cutter families, other contact cases and mobile. The broader #10 acceptance remains open.

```sh
bash "$OUT/focused.sh"
D2309_SOURCE_FROZEN=1 node "$OUT/probe.mjs" "$OUT/desktop-fixed"
bash "$OUT/validate.sh"
git diff --check
```
