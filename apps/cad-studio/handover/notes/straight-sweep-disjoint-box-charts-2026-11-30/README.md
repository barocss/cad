# D2350 — Keep straight circular Sweep rims after a disjoint box Subtract

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `594c2065f`.

- **FAIL, baseline.** The radius-2 mm straight Sweep follows [13, −7, 4] to [25, 9, 30]. An 8 mm inward cutter that starts 9 mm beyond its end leaves 1 mm of clearance. The Subtract preserves the closed solid and its 412.2076046959284 mm³ volume. The four rim edges lose both native face parameter curves. The two seam edges still measure. Desktop Studio reports the missing curves at both original ends before the new route is connected. The raw baseline uses the compiled base commit.
- **Decision.** Require one signed box plane to separate the whole finite cylinder. Subtract its transverse radius from the smaller signed distance at the rail endpoints. Require positive clearance above the existing coefficient roundoff bound. Require distinct original stock owners for all four final faces, the complete wall intervals and angular charts, and both original cap planes and orientations. Reuse the terminal cut's finite-tool proof and final boundary checks. Keep all stitched surfaces, curves, IDs and existing bindings. The original terminal cut still requires an owned tool cap.
- **PASS, native.** Both cutter directions at 1 and 2 mm clearance pass strict checks. Each result matches its baseline native data except for eight added parameter curves. The four face and two seam-edge ownership receipts match exactly. The other four parameter curves match exactly. The four rims measure 90° and the two seams measure 0°, with eight samples per edge. A separate 3,120-position check gives a maximum gap below 1.82e−14 mm. The eight q8 and q12 meshes are closed. Missing or duplicate ownership, a conflicting parameter curve, near-touch, exact contact and crossing tool controls cannot claim the disjoint proof.
- **PASS, desktop Studio and local Agent.** Apply Subtract to the straight Sweep and inward box in headed Studio. Change the cutter Distance draft from 8 to 7 mm and close the editor. The committed document stays unchanged. Apply the same edit, Undo, Redo, Project Save, Close, reload and fresh Open. Studio measures both original ends and one seam on the reopened result. The local Agent returns the same native samples on all six edges. All 1,342 source hashes match through cleanup on each desktop run.
- **PASS, automated.** Kernel types and changed-file lint pass. 162 focused tests pass. The full kernel suite has 3,421 PASS, 0 FAIL and 2 existing SKIP. Model 40, Studio 29, affected type checks and the Studio production build pass.
- **FAIL, retained.** The first baseline driver expected earlier error wording. The repeated desktop test reads the current unsupported state at both ends. Code shape reports the same 21 existing findings.
- **NOT_RUN.** Other stock families, arbitrary boxes without one separating plane, mobile, hosted inference and release.

```sh
bash "$OUT/studio.sh" baseline
node "$OUT/raw-probe.mjs" "$OUT"
bash "$OUT/check-focused.sh"
node "$OUT/raw-probe.mjs" "$OUT/raw-updated"
node "$OUT/check-raw.mjs"
bash "$OUT/studio.sh" verified
bash "$OUT/check-full.sh"
```
