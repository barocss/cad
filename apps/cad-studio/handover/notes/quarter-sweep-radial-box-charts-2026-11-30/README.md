# D2346 — Bind the edges of a quarter Sweep radial box cut

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `bfdb1efba`.

- **FAIL, baseline.** The radial terminal Subtract returns the correct strict solid and retained volume. Neither the original rim nor the new rim can measure in actual desktop Studio. The result and original quarter Sweep each lack all 12 parameter curves. D1293 proves the geometry of radial Intersect. Its current result still lacks the bindings and serves as the unchanged control.
- **Decision.** Prove both complete and complementary native torus charts, the signed end caps, the finite tool and the single radial crossing. The five inactive tool planes must strictly contain the positive-weight wall control hull. Require all result faces to have exactly one complete source. Keep the whole source charts on the two walls and compare the signed plane of the retained cap after chart reconstruction.
- **Decision, boundary charts.** Match the complete original and retained loops against the four native isocurves of each wall. Contract the fixed chart basis in homogeneous coordinates. Normalize the trimmed quadratic spans and use their rational-linear inverse UV map. Match every canonical coefficient under a whole-curve positive rational bound. Project the actual rim curves into the two affine cap charts. Check reciprocal uses, signed loop orientation and the final strict result before storing all 12 bindings. Existing conflicting bindings cause refusal.
- **Refactoring.** Share native isocurve contraction and the quadratic trim parameter map with the existing exact ring intersection. Its admission and boundary checks stay at their original call site.
- **PASS, native.** Three saved source cases cover 45° cuts at radii 2 and 2.5 mm and a 60° cut at radius 2 mm. All three keep exactly the same stitched geometry and face-source receipts. Each result stores 12 pcurves and measures four 90° rims and two 0° seams. The largest strict pcurve gap is 6.68e−11 mm. Three opposite-end Node controls also measure all six edges. Both terminal directions agree with the independent swept-volume formula to 6e−9 mm³. The D1293-style 45° Intersect stays byte identical. Tests refuse incomplete and swapped ownership and a box that lacks full coverage.
- **PASS, desktop Studio and local Agent.** Apply the 45° box Subtract to the 4 mm diameter Sweep. Edit the upstream diameter to 5 mm, then Undo, Redo, Save, Close, reload and fresh Open. Retained volume moves from 197.39208802480437 to 308.4251375391778 mm³. Studio measures the reopened original rim, new rim and trimmed seam. The local Agent reads the same samples. Both desktop runs keep the source frozen.
- **PASS, automated.** Kernel types, changed-file lint and 125 focused tests pass. The straight disk, quarter-arc and fitted square helix Sweep fingerprints match the baseline. The full kernel suite has 3411 PASS, 0 FAIL and 2 existing SKIP. Model 40, Studio 29, affected type checks and the Studio production build pass.
- **FAIL, retained.** The first loop check expected two UV poles on every edge. A full semicircle has two spans and three UV poles. The corrected check uses the endpoints for orientation after checking the complete coefficients. The code-shape guard reports the same 21 existing findings.
- **NOT_RUN.** Other cutter shapes, offset or oblique cuts, general torus Boolean, mobile, hosted inference and release. The original uncut Sweep and radial Intersect parameter curves remain open.

```sh
bash "$OUT/studio.sh" baseline
node "$OUT/radial-box-probe.mjs"
node "$OUT/verify-raw-geometry.mjs"
node "$OUT/opposite-end-probe.mjs"
bash "$OUT/check.sh" focused
bash "$OUT/studio.sh" verified
bash "$OUT/check.sh" full
```
