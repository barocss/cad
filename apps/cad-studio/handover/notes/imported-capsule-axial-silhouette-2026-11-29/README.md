# D2301 — Restore the imported capsule axial silhouette

P2 [row 11](../../roadmap-rows/11.md) and [row 30](../../roadmap-rows/30.md) · [#16](https://github.com/barocss/cad/issues/16) · Base `bcae45f41`.

- **FAIL, original raw projection and desktop.** FRONT has zero raw edges and an empty SVG view. The smooth sphere-to-cylinder equator is skipped. The axial view supplies no generic cylinder generator. The exterior capsule end has the analytic contour `X² + Z² = 100` mm².
- **Decision.** Bind the native equator to the complete quarter-profile spherical and cylindrical patches and their original trim uses. Emit the view-facing outward cap's exact half circles and use their real 3D positions for visibility. The existing occluders and tolerances apply. Mark the new circular exterior silhouette for Drawing's hole collector. The centre and manual diameter reference stay available.
- **PASS, geometry.** Views along −Y and +Y each have two visible R10 half circles. They select the native equator at Y = 0 and Y = 40 mm respectively. The R8 cavity stays hidden. A front box hides the independently predicted `2 asin(0.2)` radians in both input orders. A rear box leaves the two complete arcs visible. An altered cylindrical carrier declines the native rim path. The B-rep, TOP, RIGHT and ISO raw outputs match the base byte for byte.
- **PASS, actual desktop and SVG.** The 2:1 FRONT view contains both exact arcs and two centre lines. The drawing retains the previously fixed TOP and the centre section. It reports no hole size or location issue for the exterior circle. Browser project Save, Close and fresh Open retain identical SVG bytes. Browser errors, downloads and source changes are all zero.
- **PASS, classification control.** The focused Model regression verifies no automatic front hole diameter for the capsule, a valid manual Ø20 dimension and the existing hole-size warning on a part with a real hole.
- **PASS, automated.** Node 22.19.0 passes 41 focused Kernel, 50 Model and 15 Studio tests. The full Kernel suite has 3,364 PASS, zero FAIL and two existing SKIP. Kernel, Model and Studio types, changed-source lint and Studio production build pass.
- **FAIL, intermediate candidates and drivers.** The first screen assertion counted the automatic centre lines as outline pieces. The resulting screen also exposed the exterior circle as a hole warning. The final assertions distinguish those marks and verify the corrected classification. The first manual-dimension test omitted the centre reference required by the existing schema. The corrected fixture uses the native centre.
- **NOT_RUN.** Other spherical or cylindrical representations, multiple bodies in one B-rep, PDF, external STEP readers and mobile. #16 remains open.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" final
bash "$OUT/validate.sh"
git diff --check
```
