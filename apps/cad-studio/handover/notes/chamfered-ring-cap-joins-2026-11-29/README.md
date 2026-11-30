# D2310 — Retain the chamfered ring cap joints through box Subtract

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `59d8996d1`.

- **FAIL, actual baseline.** The D2309 box Subtract preserves the eight original cylinder and cone joints. The four R18 and four R22 cap and cone half-circles at Z ±2 each lose both pcurves when the planar cap halves merge. Studio's native joint inspector reports the missing binding after fresh Open.
- **Decision.** Use the same unambiguous whole-edge and directed reciprocal-use checks for a cone and its perpendicular planar cap. Keep the cone chart and direction exact. Verify the same directed geometric plane, then map every rational pole to the current affine chart with all original knots and weights. Confirm the complete original bindings and apply both current bindings together.
- **PASS, native.** Apply, cutter edit, Undo and native reopen preserve the geometry, topology, mass and existing pcurves exactly. Sixteen additional coedges gain bindings, bringing the total from 22 to 38. The largest strict pcurve gap is 1.192e−14 mm. The full circular degree, knots and weights match on each planar use. A reversed cap, warped chart, nonuniform chart weights, poles outside the affine chart and altered original UV refuse.
- **PASS, actual Studio.** Create and apply the original box Subtract, edit cutter Distance from 1 to 1.25 mm, Undo, Redo, Save, Close and fresh Open. The volume changes from 2,760.1076502650217 to 2,758.9841790415226 mm³. After reopen each of the eight restored cap joints measures 45°. No browser errors, downloads or frozen source changes.
- **PASS, automated.** Node 22.19.0 passed 45 focused native tests, 306 Sweep, 32 Model and 11 Studio tests. The full kernel run passed 3,374 with zero failures and 2 existing skips. Kernel, Model and Studio type checks, changed-file lint and the Studio production build passed.
- **NOT_RUN.** Additional Boolean cutter types, arbitrary planar charts, Fillet, hollow chamfered ring Subtract and mobile. Wider #10 acceptance remains open.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/focused.sh"
bash "$OUT/studio.sh" fixed
bash "$OUT/validate.sh"
git diff --check
```
