# D2371 — Hide the cylinder rim behind the native Band

P2 [row 11](../../roadmap-rows/11.md) and [row 30](../../roadmap-rows/30.md) · [#861](https://github.com/barocss/cad/issues/861) · Base 630cc1afb28faf797260abd35d7368cdbcfa8b1b.

The original six features produce the rounded stock, upper cylinder and native Band sheet. In the reported q12 projection, k.bottom|k.side0#1 is visible from −1.044925 to −0.885166 radians. Its point at native parameter 5/16 lies inside that interval. The exact certificate on the current main coefficients proves a Band hit at least 0.495 mm closer on the view ray. Passive replay pins the actual query to the native rim. The q12 triangle on the covering Band face intersects the same ray 0.050408 mm behind that point. The positive-depth test rejects it before any ownership filter. Increasing the edge sample count through q64 still gives a behind-rim triangle hit in this scene.

## Decision

Keep the current sampled mesh and rim tests. On a circular edge that those tests leave visible, optionally test the emitted ellipse point against bound foreign Band sheets. Admit a complete open-sheet rectangle through its four exact world boundary images, actual coedge ownership and null parameter curves. Positive clamped linear rulings bind by endpoint image. Their native weights can differ. Keep the original quadratic U spans and positive rational v-linear surface.

Use exact dyadic coefficients in the represented view and depth coordinates. A strict sign change of the projected ruling determinant brackets a root inside a span. Strict opposite rail signs on one transverse axis keep the crossing inside the ruling. A forward Bernstein hull for the depth determinant proves the hit lies beyond the existing visibility epsilon. The mesh remains the fallback for unbound sheets and unproven hits.

Reserve work for the original stations and worst-case bisections. This fallback has a separate 2,000,000-visit reservation, a scene limit of 64 spans, and at most 48 visits and subdivision depth 14 per query. Reaching a limit supplies no additional hiding evidence. The mesh and existing circular-rim budgets retain their current behavior.

## Verification

- **PASS — current main diagnosis and exact proof.** The original part, q12 probe and three output objects match the reported leak. The observed and unobserved projection and native results are byte-identical. An independent Fraction/Bernstein replay on the current saved boundary and surface proves the strict depth lower bound at the native point and four corners around the emitted ellipse point.
- **PASS — covered and open controls.** The original target is hidden with the original Band, and visible with Band removed or moved behind the cylinder. The standard isometric view also hides the target. In the issue camera, two lower-rim transitions move and the original projected bounds and 51 edge names match. All three original B-reps are byte-identical before and after the fix. Focused controls admit a full patch with different positive ruling weights and reject a changed world trim, a boundary/outside hit, coincident or reverse depth, same-body cover and unreserved work.
- **PASS — independent image output.** The unchanged Projection consumer at 04b5f2ec uses the exact original camera, q12, three blue fill selections, 900 × 700 and hidden lines off. A scratch adapter supplies the existing internal exports. The old SVG contains the rim ink. The final SVG omits it. A standalone RGB check finds 10 dark pixels in the 5 × 5 window at the fixed PNG witness (450, 191) before, and zero after. The first private harness expected three fill records; the consumer groups this common-color fill into one. The final harness checks the actual blue polygons and the rim name.
- **PASS — desktop Studio.** Headed Chrome opens the editable six-node document, including the two solids and Band sheet. The actual isometric Drawing shows the selected rim before the fix and hides it after. Project Save and fresh Open restore identical native reports and all Drawing view payloads. Both desktop runs report zero page and console errors. Source capsules retain 1,350 baseline and 1,351 final entries. The final run writes one local native Save.
- **PASS — affected checks.** Kernel build, 33 focused checks including the full original 19-callback Band file, scoped lint, Model types, 15 relevant Model checks and Studio production build.
- **PASS — full kernel.** Node 22.19.0 runs 3,472 kernel tests in 529.0 s. 3,470 pass, zero fail and two existing tests are skipped.
- **FAIL — existing policy.** The same 21 inherited code-shape findings remain.
- **NOT_RUN — outside this acceptance.** General continuous HLR, unbound or other ruled families, broader image qualification, viewport rendering changes, PDF, mobile and release.

Commands used Node 22.19.0. The selected fixture and report are in the decision, and the raw measurements and images are kept outside Git.

    node "$OUT/band-probe.mjs" "$OUT/current.mjs" "$OUT/baseline"
    node "$OUT/mesh-hit.mjs" "$OUT/current.mjs" "$OUT"
    bash "$OUT/check-feature.sh"
    bash "$OUT/studio-pair.sh"
    bash "$OUT/check-final.sh"
