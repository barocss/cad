# D2299 — Restore the imported capsule TOP silhouette

P2 [row 11](../../roadmap-rows/11.md) and [row 30](../../roadmap-rows/30.md) · [#16](https://github.com/barocss/cad/issues/16) · Base `b9fe1199f`.

- **FAIL, original desktop and raw projection.** The STEP capsule's lower and upper R10 caps each have a 7.6532 mm horizontal TOP gap. The two missing pieces exist in raw projection with `visible: false`. An external trace preserves the raw output byte for byte. All 432 recorded hidden queries near the two poles hit triangles on the opposite patch of the same spherical cap. One lower sample at [0.02719296, −9.99821768, 0] has a blocking triangle depth of 0.01137480 mm and a query threshold of 0.00066332 mm. The sampled chord lies inside the native outline.
- **Decision.** Verify the two complete rational spherical patches and their native three-edge trims within reconstruction roundoff. Bind every chord of the existing outline to one shared quarter-circle meridian in the current view. Move only the visibility query onto that meridian. The visible shape remains the tessellated polyline. The same triangle set and visibility tolerances still apply.
- **PASS, geometric controls.** The original full outline is continuous at 8, 12 and 16 segments per quarter. The inward cavity stays hidden. A real front box hides the lower pole in either body order. A rear box leaves the pole visible. An altered carrier, broken twin and off-axis view decline the native probe.
- **PASS, actual desktop.** TOP and the actual SVG retain the two 25-vertex cap outlines through [0, −10] and [0, 50] mm. FRONT, RIGHT, ISO and both Section A–A SVG groups match D2298 byte for byte. The section retains eight arcs and 74 hatch lines. Browser project Save, Close and fresh Open give identical Drawing SVG bytes. The B-rep, authoring record and input STEP bytes remain unchanged. Browser errors, downloads and source changes are all zero.
- **PASS, automated.** Node 22.19.0 passes 39 focused Kernel, 37 Model and 15 Studio tests. The full Kernel suite has 3,361 PASS, zero FAIL and two existing SKIP. Kernel, Model and Studio types, changed-source lint and Studio production build pass.
- **NOT_RUN.** PDF, external STEP readers, mobile, arbitrary spherical trims and general curved silhouettes. #16 remains open.

```sh
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
