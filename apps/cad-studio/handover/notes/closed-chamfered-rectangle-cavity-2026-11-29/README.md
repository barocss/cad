# D2308 — Sweep a chamfered ring with one sealed rectangular cavity

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `3fea43da6`.

- **FAIL, original desktop.** Studio loads the 6 × 4 mm section with four 1 mm chamfers and one rectangular opening. It builds the R20 Direct rail and refuses the Exact Sweep. Apply stays disabled, and the source and rail stay intact.
- **Decision.** Reuse the convex wall clearance and native revolution used for the triangular cavity. Check each original cavity corner against all eight original inset walls. Centre both loops at the same authored bounds centre. Bind the original 16 exterior and 8 inward half-faces in producer order. This case admits one cavity.
- **PASS, native.** The strict result has one solid, two closed shells, 24 faces, 48 edges, 24 vertices and 96 pcurve uses. Independent signed quadrature gives `+880π` mm³ for the exterior and `−38π` mm³ for the initial cavity. The net volume is `842π` mm³. With the cavity centroid at world Z `+1` mm, the net centroid is Z `−19/421` mm. Exact tags, original circular trims, reverse travel, translated authored coordinates and the radial-Y frame pass. Contact, crossing, sub-tolerance clearance, a circular opening and multiple openings refuse.
- **PASS, actual desktop.** Preview, Cancel and Apply preserve the source. The cavity's authored left coordinate changes from 1.5 to 1 mm. The measured volume changes from 2,645.221014323 to 2,587.886948395 mm³, and world centroid Z changes from −0.045130641 to −0.068285281 mm. A change to 0.25 mm crosses the lower-left chamfer and is refused. Undo/Redo and Save, Close and fresh Open retain the edited native B-rep. The WebGPU section across Y shows the two cuts through the sealed cavity. Browser errors, downloads and frozen source changes are zero.
- **FAIL, first capture driver.** The first baseline capture reached the refusal but asked for the generic unsupported-section title. The repeated run verified the full kernel detail and the disabled Apply on the same source.
- **PASS, automated.** Node 22.19.0 passed 302 Sweep, 32 Model and 10 Studio tests. The full kernel run passed 3,370 with zero failures and 2 existing skips. Kernel, Model and Studio type checks, changed-file lint and Studio production build passed.
- **NOT_RUN.** Rotated or free-form cavities as accepted inputs, other closed rails, downstream Boolean and Fillet, STEP and mobile. The wider #10 acceptance remains open.

```sh
bash "$OUT/studio.sh" baseline-verified baseline
bash "$OUT/focused.sh"
bash "$OUT/studio.sh" verified fixed
bash "$OUT/validate.sh"
git diff --check
```
