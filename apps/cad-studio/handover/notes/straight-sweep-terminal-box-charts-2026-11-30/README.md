# D2345 — Retain charts on a straight circular Sweep box cut

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `b5c4e85f7`.

- **FAIL, baseline.** The finite box removes the last 3 or 5 mm of an inclined straight circular Sweep with a 2 mm radius. Strict topology and independent volume pass. All 12 directed boundary uses lose their native parameter curves. The original rim and the new rim report missing parameter curves in actual desktop Studio. A disjoint box keeps the two seam bindings but still loses the four rim binding pairs.
- **Decision.** Apply the repair only to the proved terminal subtraction. Require complete, single-source Boolean ownership for both half-cylinder walls, the original cap and the oppositely oriented cutter cap. Verify both original quarter-span coefficients and the two rebuilt cylindrical charts. Match the angular halves after translation and check the signed finite box contains the entire removed interval and radius. Match the two retained seam chords to their original finite segments. Build the planar and cylindrical bindings together after complete loop and reciprocal-use checks. Keep existing bindings or refuse the whole set when they disagree. The stitched curves, native faces, vertices and source IDs remain unchanged.
- **Refactoring.** Share the clamped chart boundary, coefficient direction and ruling helpers used by the analytic Boolean and circular join readers. Share the complete finite box proof with the fitted helix cut. The original callers keep their existing admission tests.
- **PASS, native.** Four traced 3 and 5 mm cuts cover the two cutter directions. Their original geometry and ownership receipts match exactly after ignoring the new pcurves. All 12 bindings pass strict validation with maximum parameter-curve gap below 2.26e−14 mm. All six edges measure at eight samples per edge. The four rim angles are 90° and the two seams are 0°. The independent cylinder volume agrees within 1e−12 mm³ on these captures. The tests reject incomplete receipts, wrong cap ownership, swapped half-cylinder ownership and a conflicting existing pcurve. Both disjoint controls reproduce the original output exactly.
- **PASS, desktop Studio and local Agent.** Use the public Subtract command on the inclined Sweep and inward extruded cutter. Edit Distance from 12 to 14 mm in History. Undo, Redo, Project Save, Close, reload and fresh Open pass. The retained volume moves from 374.5084928528508 to 349.3757516241328 mm³. Studio measures the reopened original rim, new rim and seam. The local Agent returns the same samples. The source is frozen through both desktop runs.
- **PASS, automated.** Kernel types, changed-file lint and 119 focused tests pass. Straight disk, quarter-arc and fitted square helix Sweep fingerprints match the baseline. The full kernel suite has 3409 PASS, 0 FAIL and 2 existing SKIP. Model 40, Studio 29, affected type checks and the Studio production build pass.
- **FAIL, retained.** The first baseline driver did not blur the Browser input before opening the command palette. The corrected run reproduces the binding failure. The first candidate type check refused the possibly absent loop owner. The corrected candidate checks both owners before use. Code shape still reports the same 21 existing findings.
- **NOT_RUN.** Other cutter shapes, partial or oblique section cuts, other Sweep families, mobile, hosted inference and release. The disjoint-box rim limitation remains open.

```sh
bash "$OUT/studio.sh" baseline
node "$OUT/straight-sweep-box-probe.mjs"
node "$OUT/verify-raw-geometry.mjs"
bash "$OUT/check.sh" focused
bash "$OUT/studio.sh" verified
bash "$OUT/check.sh" full
```
