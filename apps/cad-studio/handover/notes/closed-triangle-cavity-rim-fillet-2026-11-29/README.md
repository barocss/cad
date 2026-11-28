# D2282 — Finish the original triangular ring with its sealed cavity

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#12](https://github.com/barocss/cad/issues/12) · Tested source `d9516370431b4b7508616e57d4ef2b67efeb9ff1`.

- **Decision.** Qualify the existing constant Fillet on the two native halves of the original R18/Z3 inner cap rim. The sealed rectangular cavity is away from the R0.25 mm finish. The selected workflow needs no product code change.
- **PASS, actual Studio.** The operator selects an original half and the existing tangent expansion binds the second half. Preview and Cancel keep the original part. Apply creates both native Fillet faces. An upstream cavity-wall edit from −0.5 to 0 mm rebuilds the same Fillet with the same original edge owners. Undo/Redo and project Save, Close and fresh Open preserve the result. The reopened native feature still displays R0.25 and the actual Y section shows the two cavity cuts.
- **PASS, independent geometry.** The removed material is `2π[18r²(1−π/4)+r³(5/6−π/4)]` at `r = 0.25`, or 1.521637019268 mm³. Native net volume is 1,336.796833409995 mm³ before the cavity edit and 1,274.750378501594 mm³ after. The two closed shells pass strict validation. The cavity retains its analytic radii, two axial planes, expected boundary and complete surface area. Its signed volume changes from −38π to −231π/4 mm³ only when its own parameter changes. Fifty native Fillet samples match the independent torus meridian within 8.28e-14 mm.
- **FAIL, initial driver.** Its first assertion required eight cavity faces after the operation. Native output merges each pair of coplanar cavity cap halves into one annulus. The final driver verifies the resulting two annuli and four cylinder half-faces against signed volume, area, boundary and outward sense. Both original support planes and radii are retained.
- **PASS, scope guards.** Node 22.19.0 and headed desktop Chrome use the shared origin restriction. The final run freezes 1,310 sources and produces zero page or console errors, source changes or downloads.
- **NOT_RUN.** Full kernel and production build for this evidence-only change, alternative radii, other blends, external readers and mobile. Wider #12 remains open.

```sh
bash "$OUT/desktop.sh" cavity-proof
git diff --check
```
