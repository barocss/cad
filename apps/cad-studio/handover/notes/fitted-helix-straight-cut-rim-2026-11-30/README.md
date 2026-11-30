# D2342 — Measure the straight terminal rim of a fitted helix cut

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `08f06b7c3`.

- **FAIL, original rim measurement.** D2341 binds the new marched cubics to the fitted walls and cutter cap. All four rim edges still return `derivative-unavailable`. The default derivative samples hit exact C0 knots. Desktop Studio shows the refusal on the same joint used for the repaired check.
- **Decision.** After the D2341 finite terminal section and chart checks pass, qualify all four unit-weight marched cubics against the finite chords through the actual stitched vertices. Require their endpoint poles to match the vertices. The projected poles must increase strictly, and the transverse residual bound must fit the existing allowance with room for roundoff. The monotone projection and the positive basis bound the geometric locus across the entire curve. Build each line and both of its pcurves on the same domain. Commit the four replacements together after strict validation. If one proof fails or an operation already supplies a pcurve on the rim, keep the D2341 rebound form. The change preserves the edge IDs, vertices, topology, and all native wall and cap coefficients. The interior parameter speed of the new lines can differ from the original cubics.
- **PASS, independent shape and angle checks.** Exact rational evaluation of the stored binary64 coefficients bounds the 196 control points to within 8e−10 mm of the original vertex chords. The original fitted ruling endpoints also lie on the actual finite box cap within 2.7e−15 mm. The eight samples on each of the four new lines match independently computed face-normal angles within 1e−7 degrees. The measured range across the rim is 89.995422° to 90.005153°. Strict topology is one closed solid with six faces, twelve edges, eight vertices and 24 bound coedges. The largest reported pcurve gap is 1.792e−10 mm. Retained volume is 486.96354241570384 mm³ versus the independent 486.96354239033985 mm³. The other eight edges and sixteen pcurves match the D2341 baseline exactly. The bowed and backtracking curves decline. A backtracking stitched rim retains all D2341 bindings, and an existing rim pcurve is kept. The off-section, short box, incomplete source and altered coefficient controls retain their previous disposition.
- **PASS, desktop and local Agent.** Headed Chrome Studio opens the authored Sweep and box, runs Subtract, and measures the new rim joint. The cutter Distance changes from 12 mm to 10 mm. Undo and Redo restore the matching documents. Project Save, Close, reload and Open restore the edited feature and the same kernel receipt. All four new rim edges measure in the reopened model. The Studio panel and local MCP read the same eight samples on the selected new joint. The local MCP check also reads the original retained joint. The source hashes match before and after both browser runs.
- **PASS, automated.** Kernel types, changed-file lint and 63 focused regressions pass. The original straight disk, quarter-arc and full-turn square helix Sweep fingerprints match their recorded baselines. The full kernel suite reports 3405 PASS, 0 FAIL and 2 existing SKIP. Model 40, Studio 29, affected type checks and Studio production build pass.
- **FAIL, retained.** The first baseline driver read the collapsed measurement detail. Opening it exposes the expected refusal. The first focused run found two new code-shape loop-spread uses. The corrected source leaves the same 21 existing findings. No new policy findings remain.
- **NOT_RUN.** Other downstream Sweep Boolean and Fillet profiles, mobile, hosted inference, external interchange and release.

```sh
bash "$OUT/studio.sh" baseline
bash "$OUT/check.sh" focused
node "$OUT/audit.mjs"
node "$OUT/refusal-audit.mjs"
bash "$OUT/studio.sh" verified
bash "$OUT/check.sh" full
```
