# D2315 — Verify a full circular Fillet above the existing ring notch

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `c93a63e86`.

- **Decision.** Apply the existing complete R23 and Z1 rim Fillet to the D2310 box-cut ring. The cutter ends at Z0.75 mm. At R0.35 the lower Fillet contact is at Z0.855025253169417 mm. The notch and round can be measured independently.
- **PASS, native geometry.** The expected and actual volumes are 2,758.7899856347503 and 2,758.789985638442 mm³ at R0.25, and 2,758.603659594751 and 2,758.6036596097247 mm³ at R0.35. The independent calculation adds the two removed volumes. Both results are strict closed genus-1 bodies. All five directed notch planes retain their original locations. Two blend faces and four contact half-circles match the independent meridian, radius and height checks.
- **PASS, actual desktop.** Pick the two original native half-circles on the cut body. Preview, Cancel, Apply and edit Radius from 0.25 to 0.35 mm. Undo, Redo, Save, Close and fresh Open keep the notch and the editable Fillet. The first five feature nodes remain exact. Browser errors, downloads and frozen source changes are zero.
- **FAIL, native binding retention.** The input Subtract has 38 bound uses and the Fillet result has zero. At both radii twelve untouched circular curves retain every coefficient and lose both pcurves. All four new contact edges lack pcurves as well. The native joint inspector reproduces the missing binding after fresh Open on a selected inherited cone and cap joint.
- **Next proof.** The reconstructed body carries Boolean provenance. Only the original trace-proved owners with complete curve and chart matches may inherit their old bindings through the single native tool operation. This starts D2316.
- **PASS, automated.** Node 22.19.0 passes 52 focused Kernel checks, desktop driver syntax and Git diff check.
- **NOT_RUN.** Other cuts, blended corners with notch overlap, variable Fillet, full local suite at this evidence-only commit and mobile. Wider #10 acceptance remains open.

```sh
bash "$OUT/studio.sh" baseline
bash "$OUT/studio.sh" verified
bash "$OUT/focused.sh"
git diff --check
```
