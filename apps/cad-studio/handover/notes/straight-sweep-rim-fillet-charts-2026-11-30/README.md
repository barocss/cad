# D2351 — Measure the original straight circular Sweep Fillet

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `e94c7a3c9`.

- **FAIL, baseline.** The original radius-2 mm inclined straight Sweep passes strict native geometry and independent volume checks after a 0.2 or 0.3 mm end Fillet. The result has six faces and ten edges. All 20 face parameter curves are absent. In headed Studio the new contact and the original opposite rim report missing native parameter curves after the radius edit and fresh Open.
- **Decision.** Trace the single convex plane-cylinder tool on the original complete rim. Require four distinct source faces of the stock and two distinct faces of the actual revolved tool. Match the retained planes and cylinder charts to their original supports. Prove all coefficients of the two quarter-torus charts. Recover both end-rim pairs, the wall contacts and the cylinder and torus seams as one set of 20 directed bindings. Preserve the stitched geometry, topology, names, tolerances and existing curves. Share the cylinder and rectangular chart proof with the existing terminal and disjoint box paths.
- **PASS, native.** All six positive cases keep identical serialized baseline B-rep data except for 20 added curves. The same four stock faces, two tool faces and two inherited edge carriers retain their identities. The largest independent volume error is 1.2e−12 mm³. A 7,800-point comparison has a maximum position gap of 9.39e−14 mm. A separate 7,680-point comparison of first derivatives has a maximum relative error of 7.76e−13. All 60 edge reads and 12 q8/q12 meshes pass. In each solid the two opposite rim edges measure 90°. The four Fillet contacts and four seams measure 0° within the sampled angle precision. Sixteen binder refusal controls pass. The tested 2 and 3 mm radii retain their existing refusal.
- **PASS, desktop Studio and local Agent.** One physical pick selects both native rim halves. Preview, Cancel and Apply pass at 0.2 mm. History changes the radius to 0.3 mm. Undo/Redo and project Save, Close and fresh Open reproduce the edited native result. Studio displays 0° at the selected cap and wall contacts and 90° at the opposite rim. Local MCP returns the same native samples on all ten joints. The opened part measures 411.9730277467317 mm³. The 1,345 source hashes match before and after the verified run.
- **PASS, automated.** Node 22.19.0 passes 164 focused kernel tests and the full kernel suite has 3,422 PASS, 0 FAIL and 2 existing SKIP. Model 40, Studio 29, kernel and affected types, changed-file lint and the Studio production build pass. Removing the final extra blank line preserves all 464 emitted kernel JavaScript files byte for byte. All nine targeted tests and the final desktop run pass on the cleaned files.
- **Acceptance.** The original straight circle has D2345 and D2350 box evidence and the Fillet evidence here. The original planar-arc circle has D2346 radial-box and D2343–D2344 Fillet evidence. The fitted square helix has D2341–D2342 terminal-box and D2347–D2349 end-Fillet evidence. The three profiles have strict output, native ownership and independent volume or continuity evidence plus an edited fresh Open. #785 covers wider paths and fit. #786 covers frames and profile controls. The general blend and Boolean assessments remain separate.
- **FAIL, retained.** The focused regression fails on the baseline's missing curves. The first candidate added code-shape findings. The correction restores the earlier 21 findings. The first external audit tried to evaluate a first derivative at an exact interior knot. The final audit checks positions at the knot and derivatives inside both spans.
- **NOT_RUN.** General noncircular sections, radius cases beyond the checked values, general Boolean or Fillet admission, mobile, hosted inference and release.

```sh
D2351_EXPECT_MISSING=1 bash "$PREVIOUS/studio-d2351.sh" baseline
node "$OUT/capture-baseline.mjs"
bash "$OUT/check-focused.sh"
node "$OUT/check-native.mjs"
bash "$OUT/studio.sh" verified
bash "$OUT/check-full.sh"
```
