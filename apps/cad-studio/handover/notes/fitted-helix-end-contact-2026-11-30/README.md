# D2348 — Finish the fitted square helix end Fillets

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `43034d53a`.

The first two end edges of the original fitted square helix refused a 0.15 mm or 0.25 mm circular Fillet before the running tool was built. The tool's wall contact reaches outside the original ruled wall's transverse trim near the selected rim. Preserve the original stock and run the tool on the same degree-one carrier for that end alone. Require the actual rim, two track uses, four native boundary curves, and their parameter curves. A runtime receipt binds an extended tool to that stock and rim.

The difference checks each blend patch's shared tool edge against the original wall. It bounds the complete source curve by piecewise affine parameter paths and clips those paths to the finite trim while retaining the original native subranges. The bound uses a Bernstein control-point hull and a binary64 allowance under the existing Boolean tolerance. When a new cut reaches a shared blend seam after its adjacent patch ran, revisit that pair once. This covers an actual missed cut on the neighboring wall at 0.25 mm without changing the ordinary pair order.

For a misclassified blend region, require its actual interior witness to have a certified preimage in the original complete stock. The proof uses outward-rounded interval arithmetic, positive Jacobian over the source spans, a Krawczyk interior enclosure, and boundary exclusion. The result must have one closed genus-zero body, pass the strict B-rep checker, and have a watertight mesh at eight segments per quarter. The native region classification and patch march retain their existing tolerance-based contract.

| Original rim | Radius in mm | Native volume in mm³ at 32 segments | Bodies / faces / edges |
|---|---:|---:|---:|
| `w_ende0` | 0.15 | 512.5840823699546 | 1 / 10 / 25 |
| `w_ende0` | 0.25 | 512.5665470435083 | 1 / 10 / 25 |
| `w_ende1` | 0.15 | 512.5842214930221 | 1 / 11 / 25 |
| `w_ende1` | 0.25 | 512.5671867024307 | 1 / 11 / 25 |

- **PASS, native.** All eight original end-edge and radius pairs pass the strict checker. The four new positives remove between 0.00962 and 0.02730 mm³. The 16-to-32 quadrature difference stays below 9e-8 mm³. The largest edge-to-surface gap is 1.086296e-6 mm under the existing report tolerance. Independent derivative samples of the four new positives put the ball centres within 1.42e-11 mm of the original cap's offset plane, with at most 3.96e-9 mm spread in a circular section. Both new workflows preserve the original cap and three adjacent stock wall owners across the Fillet, edit and native project reopen. The third and fourth edge volume and topology controls agree with their D2347 results.
- **PASS, automated.** Node 22.19.0, kernel types, changed-file lint, 151 focused tests, full kernel 3417 PASS, 0 FAIL and 2 existing SKIP, Model 40 PASS, Studio 29 PASS, affected type checks and the Studio production build. The code-shape check reports the 21 existing findings and no new findings.
- **PASS, desktop Studio.** In two headed Chrome sessions, physically pick `n1_ende0` and `n1_ende1` on the original part. Preview 0.15 mm, cancel and compare the unchanged document, preview and apply again, edit to 0.25 mm, Undo/Redo, Save, close the project and open it in a fresh Studio page. The reopened projects retain volumes 512.566547112456 and 512.567186616418 mm³ respectively. Both live results match their native inspector output, and the local Agent reads the same retained volumes, original edge names and 0.25 mm radius. Both source guards cover the same 1,340 files. The native inspector returns zero bound coedges. Actual scene references are in [#787](https://github.com/barocss/cad/issues/787#fitted-square-helix-end-fillet).
- **FAIL, recorded diagnostic.** Allowing only the end continuation made all four missing tools but left one-use edges or a tessellation error in three cases. The first integrated candidate still left an open edge on the adjacent wall at 0.25 mm. Direct-domain retry and bringing the cap forward in the cut order did not supply that missing cut. The shared native tool-seam endpoint identified the required revisit. Logs and captures stay outside Git.
- **NOT_RUN.** Other fitted sections or rails, variable radius, mobile, hosted inference and release. New blend contact pcurves remain absent, so differential continuity measurements on those joins are still unsupported.

Run the checks with Node 22.19.0 and one heavy gate at a time.

```sh
node --test --test-concurrency=3 packages/barocss-cad/test/{fitted-stock-volume-proof,quarter-sweep-radial-cut,exact-annular-ring-intersect,straight-sweep-end-cut,exact-straight-sweep,open-rmf-sweep,edge-continuity,exact-arc-sweep,exact-closed-circle-sweep,exact-perpendicular-sweep-inlet-subtract,brep-hidden-rim-support,brep-hidden-line,analytic-boolean,edge-finish,polynomial-face-fillet,fillet-body-reference-regression}.test.mjs
(cd packages/barocss-cad && node --test --test-concurrency=3 test/*.test.mjs)
node packages/barocss-cad-model/scripts/test.mjs native-continuity-tool edge-continuity toolset tool-contract sweep-agent-remap sweep-path-history paired-racetrack-cavity-history arc-sweep-display
(cd apps/cad-studio && node scripts/test.mjs sweep-path-geometry sweep-path-feedback toolset-mcp edge-continuity-scope proposal-review-availability)
tsc -p packages/barocss-cad/tsconfig.json
tsc --noEmit -p packages/barocss-cad-model/tsconfig.json
tsc --noEmit -p apps/cad-studio/tsconfig.json
node node_modules/vite/bin/vite.js build apps/cad-studio --outDir "$CAD_EVIDENCE_DIR/dist"
node packages/barocss-cad/scripts/code-shape.mjs --check
```

Next D2349. Use the stitched face ownership and original blend boundary coefficients to qualify parameter curves on the measured constant terminal Fillet contacts. Preserve native edge identity and compare normals after a radius edit and fresh Open.
