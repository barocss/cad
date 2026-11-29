# D2349 — Measure the fitted square helix Fillet contacts

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `1097daaa5`.

The admitted circular Fillets had no parameter curves. Trace the actual selected input edge and oriented parameter interval through the Boolean stitch. Require both result faces to have single-source ownership. Confirm the exact tool boundary row, its reciprocal uses, the unchanged selected stock wall chart and the source cap. Compare the complete source knot sequence, weights and interior poles to the result edge. The traced and ordinary Boolean gave identical unbound results in all eight cases.

Bind the original canonical interval where it passes the native reader. Where a moved end pole still allows the result's curve to lie on the blend chart, use the same source V interval with a small inward U path. A positive rational Bernstein enclosure checks positional error on each full span. Otherwise restore the traced original end poles only within the existing vertex and edge tolerances. The support chart uses positive-weight affine cap projection or a finite ruled-wall fit with a complete coefficient position check. These are numerical position bounds with a binary64 allowance. They do not establish a general continuity grade. Both parameter curves must pass the existing eight-point position and derivative checks before storage.

- **PASS, native.** The original four end edges at 0.15 and 0.25 mm produce 58 measured cap and selected-wall joints and 116 directed parameter curves. All eight B-reps pass strict validation and deterministic Save/Open. Vertices, surfaces, identifiers, coedge topology and stored tolerances compare exactly with D2348. Ten edges restore only original end poles, with maximum movement 1.874e-7 mm. The largest volume change is 3.56e-9 mm³. All 16 meshes at eight and twelve segments per quarter are closed. Across 7,540 stored pcurve samples the greatest point gap is 1.114e-8 mm. The 65-point audit found a relative derivative error of 5.18e-7 at an endpoint of the second rim's 0.15 mm wall joint. The eight reporting points are interior samples. Full-range derivative qualification remains open.
- **PASS, measurement scope.** The greatest reported face-normal angle is 0.000288567° on a retained cap edge. Three measured joints report curvature comparison unavailable because their sampled normals are outside the tangent threshold. The 46 transverse and section edges still report missing bindings. Modified rim trims and unrelated edge identities are refused by the planner.
- **PASS, automated.** Node 22.19.0, 160 focused tests, affected types, changed-file lint and full kernel 3419 PASS, 0 FAIL and 2 existing SKIP, Model 40 PASS, Studio 29 PASS, and the Studio production build. Code shape has the same 21 existing findings.
- **PASS, desktop Studio and local Agent.** Physically select each of `n1_ende0` and `n1_ende1` in a separate headed Chrome session. Preview 0.15 mm, cancel and compare the unchanged document, apply again, and measure the cap and wall joints. Edit to 0.25 mm, Undo/Redo, Save, Close, reload and fresh Open. Measure both joints on each reopened body. The first and second projects retain 14 and 16 directed bindings respectively. The first project also keeps an explicit missing-binding refusal on a transverse edge. The local Agent lists the reopened edges and returns the exact native measurements, including the revised document identity. The 1,344-file source receipts match before and after both flows. Actual scenes are in [#787](https://github.com/barocss/cad/issues/787#fitted-square-helix-end-fillet).
- **FAIL, retained trials.** The first binding candidate measured 40 of 58 contacts. Moved stitch end poles accounted for all 18 missing pairs. For 16 pairs direct native endpoint restoration passed in an external trial. The remaining cases required preserving the in-chart cap edge and fitting one finite wall endpoint without changing the tolerance. The first type attempt found an unguarded optional source, which was fixed before the reported tests.
- **NOT_RUN.** Other rails and profiles, variable radius, unsupported transverse and section bindings, mobile, hosted inference and release.

Run with Node 22.19.0 and one heavy gate at a time.

```sh
node --test --test-concurrency=3 packages/barocss-cad/test/{fitted-stock-volume-proof,quarter-sweep-radial-cut,exact-annular-ring-intersect,straight-sweep-end-cut,exact-straight-sweep,open-rmf-sweep,edge-continuity,exact-arc-sweep,exact-closed-circle-sweep,exact-perpendicular-sweep-inlet-subtract,brep-hidden-rim-support,brep-hidden-line,analytic-boolean,boolean-face-sources,edge-finish,polynomial-face-fillet,fillet-body-reference-regression}.test.mjs
(cd packages/barocss-cad && node --test --test-concurrency=3 test/*.test.mjs)
node packages/barocss-cad-model/scripts/test.mjs native-continuity-tool edge-continuity toolset tool-contract sweep-agent-remap sweep-path-history paired-racetrack-cavity-history arc-sweep-display
(cd apps/cad-studio && node scripts/test.mjs sweep-path-geometry sweep-path-feedback toolset-mcp edge-continuity-scope proposal-review-availability)
tsc -p packages/barocss-cad/tsconfig.json
tsc --noEmit -p packages/barocss-cad-model/tsconfig.json
tsc --noEmit -p apps/cad-studio/tsconfig.json
node node_modules/vite/bin/vite.js build apps/cad-studio --outDir "$CAD_EVIDENCE_DIR/dist"
node packages/barocss-cad/scripts/code-shape.mjs --check
```

Next D2350. Reproduce the disjoint cutter's loss of the straight circular Sweep rim bindings from D2345. Recover the retained native charts with the original finite box proof and verify both original rims after a cutter edit and fresh Open.
