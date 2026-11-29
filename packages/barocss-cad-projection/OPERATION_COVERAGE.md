# Operation projection coverage

This ledger records what was actually exercised. Native kernel availability does not establish a Projection pass. See `operations-coverage.json` for every authored kind and every runtime public export, with source owner, route, representative, status, evidence and next action.

The AST inventory contains **78 authored feature kinds** and **748 runtime exports** from `packages/barocss-cad/src/index.ts`, including recursively expanded `export *` declarations. Type-only exports are excluded. Reports, math, errors, I/O and intermediate profiles/cages are explicitly classified; they are not all claimed as geometry builders.

Current primary counts are **40 current-pass, 28 not-run, six historical-only, three recorded-pass and one recorded-failure** (78 total). The selected original Band group 18 is the recorded quality failure in [#861](https://github.com/barocss/cad/issues/861). Counts within earlier checkpoints retain their historical scope.

## Status and evidence

`recorded-pass` refers to the scoped implementation at `77f6864fb`, not a new run after later source changes. `historical-only` refers to saved smoke artifacts without a pinned source manifest. `not-run` means no pass is claimed for that exact feature/export. `current-pass` requires a fresh identified representative and scoped evidence. `recorded-failure` preserves an actual acceptance failure with its exact case and evidence. `refused` preserves an explicit input refusal. `not-projectable` identifies a helper/report/intermediate instead of a direct scene input.

The prior stage passed 57 package tests,67 Model/Drawings tests and six Agent image comparisons. Its real reducer uses authored extrusion,holes,rectangular relief and difference; bearing revolution is recorded as an internal public generator path, plus direct native gear/thread/SubD/sweep generators. A direct `spurGear` call does not certify the authored `spur-gear` evaluator route.

Fresh standalone constant-radius single-edge Fillet,three named constant-distance Chamfer edges and a two-section ruled Loft passed7 focused tests and actual one/four/small-view CLI rendering. Historical fillet output remains separate. Other modes are explicitly pending. Saved kernel tests are never substituted for native-to-Projection tests.

## Authored feature inventory

Each kind appears once below. Source paths are relative to the repository. Candidate conformance inputs are starting points only; they have not passed Projection until a scoped run records it.

| Kind | Owner | Route | Status | Representative / next selection |
| --- | --- | --- | --- | --- |
| `sketch` | `packages/barocss-cad/src/part/part-model.ts` | profile-intermediate | recorded-pass | `packages/barocss-cad-projection/examples/robot-reducer-fixture.ts` |
| `extrude` | `packages/barocss-cad/src/part/part-profile-solid.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/test/projection.test.ts` |
| `revolve` | `packages/barocss-cad/src/part/part-profile-solid.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/body-operation-inputs.ts#prep-tagged-revolve` |
| `union` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/boolean-fixtures.ts` |
| `difference` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/boolean-fixtures.ts` |
| `intersect` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/boolean-fixtures.ts` |
| `rib` | `packages/barocss-cad/src/part/part-prismatic-detail.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/test/rib-regression.test.mjs` |
| `rectangular-relief` | `packages/barocss-cad/src/part/part-prismatic-detail.ts` | native-brep-or-explicit-empty/refusal | recorded-pass | `packages/barocss-cad-projection/examples/robot-reducer-fixture.ts` |
| `profile-relief` | `packages/barocss-cad/src/part/part-prismatic-detail.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/test/profile-relief.test.mjs` |
| `cylindrical-wrap` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `full-round` | `packages/barocss-cad/src/part/part-face-finish.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `face-thread` | `packages/barocss-cad/src/part/part-face-finish.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `face-fillet` | `packages/barocss-cad/src/part/part-face-fillet.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `hole` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/test/fills.test.ts` |
| `blind-drill-hole` | `packages/barocss-cad/src/part/part-blind-drill-hole.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/test/blind-drill-hole.test.mjs` |
| `translate` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r11/shell-inside-corner-225.json` |
| `rotate` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/chain-fixtures.ts` |
| `mirror` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/feature-inputs.ts` |
| `scale` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/feature-inputs.ts` |
| `linear-pattern` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/repeated-loft-fixture.ts` |
| `linear-feature-pattern` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/feature-inputs.ts` |
| `rectangular-feature-pattern` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/feature-inputs.ts` |
| `fill-feature-pattern` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `curve-feature-pattern` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `circular-pattern` | `packages/barocss-cad/src/part/part-transform.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `split` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | historical-only | `packages/barocss-cad/conformance/r2/mesh-split-y.json` |
| `sweep` | `packages/barocss-cad/src/part/part-profile-solid.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/chain-fixtures.ts` |
| `loft` | `packages/barocss-cad/src/part/part-profile-solid.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/operation-fixtures.ts` |
| `import` | `packages/barocss-cad/src/part/part-mesh.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `mesh` | `packages/barocss-cad/src/part/part-mesh.ts` | native-brep-or-explicit-empty/refusal | historical-only | `packages/barocss-cad/conformance/perf3/mesh-frame-facets.json` |
| `sweep-curve` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `draft` | `packages/barocss-cad/src/part/part-face-finish.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/body-operation-inputs.ts#prep-draft-one-wall` |
| `offset-face` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/feature-inputs.ts` |
| `replace-face` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/feature-inputs.ts` |
| `delete-face` | `packages/barocss-cad/src/part/part-delete-face.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/feature-inputs.ts` |
| `split-face` | `packages/barocss-cad/src/part/part-model.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/sf/plane-line.json` |
| `thicken` | `packages/barocss-cad/src/part/part-shell.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/body-operation-inputs.ts#prep-thicken-flat-both` |
| `band-surface` | `packages/barocss-cad/src/part/part-band.ts` | native-brep-or-explicit-empty/refusal | recorded-failure | `band-surface.test.mjs` callback 6/group 18, all `f`/`k`/`band` outputs; [#861](https://github.com/barocss/cad/issues/861) |
| `subd` | `packages/barocss-cad/src/part/part-mesh.ts` | native-brep-or-explicit-empty/refusal | historical-only | `packages/barocss-cad/conformance/r11/shell-subd-cube-open-top.json` |
| `sew` | `packages/barocss-cad/src/part/part-mesh.ts` | native-brep-or-explicit-empty/refusal | historical-only | `packages/barocss-cad/conformance/r2/sewn-cube.json` |
| `spur-gear` | `packages/barocss-cad/src/part/part-gears.ts` | native-brep-or-explicit-empty/refusal | historical-only | `packages/barocss-cad/conformance/r12b/accept-planetary.json` |
| `spur-rack` | `packages/barocss-cad/src/part/part-gears.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12b/rack-filleted-m2-n10.json` |
| `internal-gear` | `packages/barocss-cad/src/part/part-gears.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/hardware-inputs.ts#r12b-internal-m2-z40` |
| `bevel-gear` | `packages/barocss-cad/src/part/part-gears.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12b/bevel-m2-z20-z40.json` |
| `worm` | `packages/barocss-cad/src/part/part-gears.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12b/accept-worm-reducer.json` |
| `worm-wheel` | `packages/barocss-cad/src/part/part-gears.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12b/accept-worm-reducer.json` |
| `spring` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/spring-open.json` |
| `cam` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/cam-flat-345.json` |
| `sprocket` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/sprocket-z17.json` |
| `pulley` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/pulley-v-two-grooves.json` |
| `belt` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/belt-flat-open.json` |
| `coupling` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/r12c/coupling-stepped-sleeve.json` |
| `connector-opening` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/connector-usb-c-opening.json` |
| `connector-body` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/hardware-inputs.ts#r12c-connector-usb-c-opening` |
| `gusset` | `packages/barocss-cad/src/part/part-frame.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/frk/accept-weldment-table.json` |
| `end-cap` | `packages/barocss-cad/src/part/part-frame.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/frk/accept-weldment-table.json` |
| `weld-bead` | `packages/barocss-cad/src/part/part-frame.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/frk/accept-weldment-table.json` |
| `shaft` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/hardware-inputs.ts#r12c-shaft-steps-fillets` |
| `key` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/accept-gearbox-shaft.json` |
| `keyway` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/accept-gearbox-shaft.json` |
| `retaining-ring` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/accept-gearbox-shaft.json` |
| `oring-gland` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/accept-gearbox-shaft.json` |
| `oring` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/accept-gearbox-shaft.json` |
| `bearing` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/hardware-inputs.ts#r12c-bearing-6204-seat` |
| `pin` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | not-run | `packages/barocss-cad/conformance/r12c/shaft-key-hub-ring-pin.json` |
| `thread` | `packages/barocss-cad/src/part/part-machine.ts` | native-brep-or-explicit-empty/refusal | historical-only | `packages/barocss-cad/conformance/r2/thread-bolt-m8.json` |
| `separate` | `packages/barocss-cad/src/part/part-mesh.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `decimate` | `packages/barocss-cad/src/part/part-mesh.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/r9/decimate-grid-box.json` |
| `sheet-base` | `packages/barocss-cad/src/part/part-sheet.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/r12/base-plate-with-hole.json` |
| `sheet-contour` | `packages/barocss-cad/src/part/part-sheet.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/r12/flat-l-bracket-120.json` |
| `frame` | `packages/barocss-cad/src/part/part-frame.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/fr/accept-tslot-frame.json` |
| `frame-member` | `packages/barocss-cad/src/part/part-frame.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/fr/member-round-tube-vertical.json` |
| `sheet-corner-relief` | `packages/barocss-cad/src/part/part-sheet.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/r12/accept-pcb-enclosure.json` |
| `sheet-flange` | `packages/barocss-cad/src/part/part-sheet.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad/conformance/r12/accept-pcb-enclosure.json` |
| `shell` | `packages/barocss-cad/src/part/part-shell.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/body-operation-inputs.ts#prep-shell-open-box` |
| `shell-walls` | `packages/barocss-cad/src/part/part-shell.ts` | native-brep-or-explicit-empty/refusal | not-run | `not yet selected` |
| `chamfer` | `packages/barocss-cad/src/part/part-finish.ts` | native-brep-or-explicit-empty/refusal | recorded-pass | `packages/barocss-cad-projection/examples/operation-fixtures.ts` |
| `fillet` | `packages/barocss-cad/src/part/part-finish.ts` | native-brep-or-explicit-empty/refusal | current-pass | `packages/barocss-cad-projection/examples/operation-fixtures.ts` |

## Public export boundaries

Every runtime symbol is individually listed in `publicRuntimeExports` and belongs to exactly one family below. Family membership is an inventory map,not a pass. `inspect-result`/`needs-route-qualification` entries require explicit extraction/adapter work before a direct scene route can be claimed. No public geometry builder is silently dropped merely because its return is an owned result bundle rather than a `Brep`.

| Family | Runtime members | Output routes |
| --- | ---: | --- |
| `authored-native-evaluation` | 3 | native-output[].brep |
| `curve-builders-and-operations` | 31 | native-curve; result.curve |
| `errors-constants-types` | 170 | none |
| `io-persistence` | 33 | none-or-decoded-geometry-needs-adapter |
| `math-core-helpers` | 17 | none-exact-arithmetic-helper; none-or-intermediate |
| `mesh-array-adapters` | 13 | inspect-result-sampled-mesh-positions/indices; mesh-positions/indices |
| `model-compilation` | 1 | compiled-model-to-tagged-scene |
| `native-brep-builders` | 52 | native-brep; native-brep-array; result.below/above-nonnull-breps; result.brep |
| `native-source-import` | 3 | inspect-result-native-geometry |
| `native-topology-editors` | 1 | native-brep-after-edit |
| `other-helpers-and-boundaries` | 72 | needs-explicit-result-route-review; none-or-intermediate-needs-review; none-report/query/math/manufacturing/intermediate |
| `owned-geometry-builders` | 81 | structured-owned-geometry-needs-route-qualification; structured-result-needs-route-review |
| `profiles-cages-intermediate` | 37 | profile/cage/intermediate-needs-construction; profile/topology/intermediate-needs-construction |
| `projection-engine` | 1 | projected-curve-data |
| `queries-reports-sampling` | 212 | none-or-explicit-sampled-adapter; none-report |
| `surface-builders-and-operations` | 21 | native-surface; result.surface |

## Ordered next work

1. Build,validate and render native Fillet,then Chamfer,then Loft. Record actual geometry evidence and one/four/small-view SVG/PNG. Keep approximations/refusals explicit.
2. Complete the bounded Boolean matrix for union,difference and intersection,then short admitted chains and mixed representations.
3. Advance the remaining authored kinds from their selected kernel conformance input or choose a small admitted input when the ledger says not yet selected. The queue is bounded representative coverage,not all numerical parameters.
4. Qualify geometry-bearing public result bundles and their extraction routes individually. Query/report/error/profile helpers remain separate.
5. Rerun affected compatibility,packed consumers and exact defaults; preserve source hashes and external evidence. Overall CAD expression work remains active after three standalone cases.

See `IMPLEMENTATION_PLAN.md` for acceptance criteria. Run `pnpm --filter @barocss/cad-projection check:coverage` to check the source inventory and ledger contract. Evidence stays outside git. The historical PDF golden and kernel code-shape failures are retained as failures,not passing checks.

## Variant gaps

A pass is scoped to one actual variant. The first fresh passing cases are constant-radius single-edge fillet,three named convex-edge constant-distance chamfer,and two-section ruled loft. Variable-radius stations, conic/G2 fillets, additional edge/chained finish cases, smooth multi-section loft, framed loft, single-guide loft and two-guide loft remain pending in each feature's machine-readable `variants` queue. Profiles/reports/math helpers are intermediate or nonprojectable directly; this does not label them unsupported 3D results.

Authored historical rows identify exact case IDs in `evidenceCases`; the saved report confirms each case actually contains the authored kind. Recorded sketch coverage is a dependency profile in native plate/robot evaluation,not a standalone sketch-render pass. The public internal `revolveProfile` use is separate from the authored `revolve` row.

Public routes prioritize actual return signatures and named result fields. For example,`splitFaceAlongCurve` returns `FaceSplit.brep`,while `extractSurfaceIsoCurve` returns `SurfaceIsoCurveResult.curve`; curvature evaluators return numeric reports. Structured results without a qualified native member remain `needs-route-review`,not direct native inputs.

Final frozen-source checks and source manifests are tracked at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/validation/validation-receipt.json`,populated only after successful scoped validation. Focused case evidence is not a claim that every ledger entry or the overall CAD-expression goal is complete.

## Initial Boolean representatives

The new case registry is ordered: `planar-union`, `planar-difference`, `planar-intersect`, then `analytic-difference`, `analytic-union`, `analytic-intersect`, then `facet-difference`, `facet-union`, `facet-intersect`. The nine exact native/public-image representatives and13 named semantic controls now have scoped evidence. Refusals remain refusal receipts,not successful geometry. Final frozen-source checks and copy-capacity evidence are recorded separately.

The first three use explicit authored `union`/`difference`/`intersect` features through `evaluateCadPart`. The next three call `booleanAnalytic` directly; the final three call `facetBoolean` directly. A direct lower-level pass does not certify the matching authored dispatcher path. Sampled mixed facet/exact cut rims remain polylines with diagnostics; they are not relabeled analytic SVG arcs.

Empty-result controls are separate from missing input. The implemented narrow public contract has a reasoned explicit empty item and genuine all-topology-empty native B-rep handling,while `[]` still rejects. Hidden items and fabricated geometry are not substitutes. Five focused explicit-empty controls and native/CLI empty semantics passed. Final packed Node/TypeScript and compatibility checks remain tied to the external receipt.

The current export inventory is748 after exposing the existing `binary64Dyadic` arithmetic leaf from `core/dyadic.ts`. It is a nonprojectable math helper,not an additional CAD operation or geometry-builder pass. The authored feature inventory remains78.


The three encountered defects are separate regression records: a fill-only raster shared-edge pinhole; two truly nonzero tiny fill polygons whose floating area sign was unstable; and a native sampled sphere-boundary chord hidden by its own exact incident surface. Fixes preserve the actual represented polygons/drawn polyline and all real occluders. The visibility probe stays within the declared edge binding and partner-plane check,with explicit bounded work. Numeric correctness here does not make sampled facet rims analytic.

Overall Boolean coverage is still incomplete. The authored pass is the rotated-box planar U/D/I group. Direct analytic/facet cases do not establish authored curved/facet combinations. Extra contacts,larger scenes and feature chains remain executable gaps. Final current-stage evidence is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/booleans/validation/validation-receipt.json`,populated only after scoped checks complete.

## Authored curved/facet extension — scoped native/image pass

The committed `30a437fab` stage records nine Boolean representatives and 13 semantic controls. The next six cases use `evaluateCadPart`: `authored-analytic-{difference,union,intersect}` and `authored-facet-{difference,union,intersect}`. Each has a distinct earned registry/feature-variant entry after actual native checks and camera/four-view review. Actual operand families and source dispatch predicates must agree with profile counters; counts alone cannot identify the engine. The old direct-engine cases retain their own evidence.

Independent physical-input/volume/topology/probe checks compare with admitted direct references. Image bytes across distinct authored/direct native identities are not an equality oracle. New same-input CLI/API output must agree, and the old nine outputs must remain byte-exact. The six native/render representatives passed; the full frozen-source outcome is recorded separately at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/authored-booleans`.

## Short authored chains — bounded native/image pass

The next four case IDs are `extrude-hole-fillet`, `boolean-fillet`, `loft-rotate` and `sweep-rotate`. Their route is the actual authored evaluator. Changed-face and rigid-placement geometry/identity oracles must qualify the final result before one/four/small-view projection. Existing standalone operation cases and mixed representation adapter tests do not establish these chains. All four now have actual native proof and reviewed production images. Their earned entries cover those complete sequences only; preparation alone was not promoted.

The preceding authored Boolean commit `96271ff536` records 101 package tests and 19 scoped validation groups. New chain results will be recorded separately at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/chains`. Additional variants and feature chains remain pending after these four bounded representatives.

Completing these four representatives will not close the entire chained/mixed-representation stage. A same-camera chain-plus-Curve/UV-trimmed-Surface/raw-Mesh assembly and identity through supported repetition remain explicit next gaps.

The initial chain images exposed missing outer cap/circular contours and a hidden negative sweep branch. The corrected production outputs passed review and all305 fixed black-outline samples passed native pieces, SVG and PNG. The genuine positive cusp remains. Accepted chain1/3 output retained all12 earlier image bytes. Final frozen-source package/kernel/compatibility results belong to the external receipt; Step5 mixed assembly and repetition remain open.

## Same-camera mixed chain and repetition — bounded native/image pass

After recorded commit`fc46d26dc`,the bounded representative uses a real two-copy rotated loft plus a free Curve,UV-trimmed Surface and raw Mesh in one existing public visibility scene. The new authored operation is one bounded`linear-pattern` variant:count2,spacing30,target`r`. Actual native admission,body/material/topology and persistent names must precede any earned status. The physical window/line/color occlusion and item/face selection proofs passed for the actual scene.

Reusing public adapters does not earn a new native chain scene automatically. Keep camera[340,-420,300]→[65,0,65],upZ,hidden lines off,and retain every area occluder. The current109-package/67-Model/six-Agent record belongs to the preceding chain stage. New scoped evidence will be recorded separately at`/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/mixed-chain`. Other pattern modes,feature/gallery candidates and mixed arrangements remain pending.

Native admission for the pending repetition observed one B-rep output with two closed genus0 bodies,volume5600 and planar-exact mass. The actual copied top name is`L.top@1`. The native Boolean rebuilds opaque IDs: the required contract is preserved face names,deterministic current name/ID maps,equivalent current-name/current-ID selection and stale pre-pattern ID refusal. Old IDs are not claimed to survive. Full native identity, physical mixed-scene probes and actual camera/four/small image checks passed for this representative.

The corrected production scene passed actual image review. The generated nonzero triangle remains with identical binary64 coordinates after exact reverse-edge cancellation. Current name/ID selector equivalence, actual stale-ID refusal, opaque sheet/window behavior and three-visible/two-hidden line intervals are scoped to this scene. Final package/consumer/compatibility checks are recorded in the frozen-source receipt. Other patterns, arrangements and the remaining feature/gallery queue stay open.

## Eight authored variants — bounded native/image pass

All eight exact variants now have native owner proof and reviewed CPU outputs. Their exact authored features and parameter dictionaries are recorded in the machine ledger and checked against `examples/feature-inputs.ts` with the TypeScript AST. Nested profile discriminants are not extra authored kinds. `examples/feature-fixtures.ts` evaluates the first prefix with `evaluateCadPart` and appends later prefixes with the actual public `reevaluate` API. Admission alone does not establish a native-to-Projection pass.

| Case | Qualified input feature | Final operation | Verified bounded scope |
| --- | --- | --- | --- |
| `mirror` | `m: mirror` | mirror | Reflected polygon joined with its source; actual surviving names and rebuilt/retained IDs were measured. |
| `scale` | `k: scale` | `r: rotate` | Factor2, then translate and Z30° rotation. Scale is an actual input member, not the final operation. |
| `linear-pattern-touching` | `p: linear-pattern` | linear-pattern | Three touching bored bodies. Distinct from the earned separated two-copy loft pattern. |
| `linear-feature-pattern` | `repeat: linear-feature-pattern` | linear-feature-pattern | Three rectangular through cuts with the exact two source parameters. |
| `rectangular-feature-pattern` | `repeat: rectangular-feature-pattern` | rectangular-feature-pattern | Three-by-two rectangular cuts with the exact four source parameters. |
| `offset-face` | `offset: offset-face` | offset-face | Move the named box top by5mm; actual native geometry and identity checks passed. |
| `replace-face` | `replace: replace-face` | replace-face | Replace the named box wall by the admitted tilted plane; no general face replacement claim. |
| `delete-face-heal-bore` | `heal: delete-face` | delete-face | One admitted cylindrical half heals the sole whole bore; no arbitrary-face deletion claim. |

Identity is operation-specific. The native proof must distinguish retained topology/support references from Boolean-rebuilt opaque IDs. Measure actual names and current ID maps; do not claim universal ID retention. Whole-output blue color identifies a native output, not a changed-face set. New evidence belongs at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/features` after native proof, reviewed actual CPU images and frozen-source checks. All other modes and parameter ranges remain pending.

Actual identity is measured against each case's declared source prefix. The first five case contexts retained0 face IDs; they have10,6,16,18 and30 final faces respectively. Offset and replace retained all6 face IDs and1/2 identical surface objects respectively. Bore healing retained6 face IDs and6 surface objects. Scale's comparison is from prefix`t` to final`r`,not a standalone claim about the scale step alone. The exact maps, native geometry and source references are retained in each proof. Full source-frozen validation is recorded separately.

## Standalone generator inputs — pending

The next eight inputs are exact literal copies of reviewed `input.partDocument` source data. The checker pins the complete documents, protocol, parameters, qualified feature IDs/kinds and source JSON SHA-256. The source inventory is preparation, not a native or Projection pass. All eight new variants remain `not-run`. Each uses one actual `evaluateCadPart` call for its model; no cached `reevaluate` workflow or previous-operand identity is claimed.

| Order | Source case | Qualified kind | Oracle and accuracy scope |
| --- | --- | --- | --- |
| 1 | `r12c-coupling-stepped-sleeve` | coupling | Closed-form two-annulus material and centroid. This is an estimated sleeve envelope. |
| 2 | `r12c-pulley-v-two-grooves` | pulley | Closed-form revolution integral; preserve real conical flanks, cylindrical floors and estimate provenance. |
| 3 | `r12c-belt-flat-open` | belt | Closed-form tangent/arc length and offset-band area; this one open flat-belt path only. |
| 4 | `r12b-rack-filleted-m2-n10` | spur-rack | Closed-form area; centroid reference uses independent numerical Green integration. |
| 5 | `r12c-sprocket-z17` | sprocket | Independent radial numerical integration, not exact analytic mass. |
| 6 | `r12c-cam-flat-345` | cam | Independent envelope/Green integral. Native cubic fit tolerance0.002mm includes dwells; no exact-circle claim for those fitted curves. |
| 7 | `r12c-spring-open` | spring | One open-end-style solid spring with real end discs. Native0.0002mm fit is distinct from relative volume tolerance4e-4. |
| 8 | `r12b-bevel-m2-z20-z40` | bevel-gear | One whole straight bevel gear with spherical ends and fitted flanks. Independent numerical spherical integration is not exact analytic mass or mating-contact proof. |

This standalone spring does not qualify the earlier plunger assembly or closed-ground spring. This whole bevel gear does not qualify the earlier two-gear Boolean corner or a mating assembly. Actual generator reports must come from the same native output. Numerical integration, source fitting, HLR/tessellation and raster sampling limits remain separate. Native genus/material/support and visible-contour witnesses, actual CPU images and final source-frozen checks must precede an earned status.

Current preliminary evidence: coupling,pulley,belt,rack,sprocket and repaired cam have bounded native/three-size review. The whole bevel gear also has native numerical/support evidence and preliminary six-image review at `/tmp/cad-projection-bevel-trial-20261128/root-visual-review.json`. Spring native material/fit checks are separate from its unresolved production visibility failure. Outside exact-field/C0 predicate or cell counts do not earn a native-to-Projection pass. The six-file kernel milestone `575f37eac` passed scoped compatibility independently; all eight final generator ledger statuses remain `not-run`. External revolve/shell/thicken/draft public trials likewise do not change their ledger statuses.

## Four independent body-operation representatives — bounded pass

The machine ledger pins `bodyOperationCaseIds` and the complete portable inputs from `examples/body-operation-inputs.ts`: tagged Y revolve,open-box shell,both-side flat thicken and positive10° one-wall draft. All four exact rows are `current-pass`,with identified durable evidence. Only the corresponding authored revolve/shell/thicken/draft representative rows are promoted; historical inputs and all other modes remain separate. Only revolve is an existing conformance document. The other three are literal expansions of admitted kernel test helpers. Raw source,prepared input and compact portable input checksums have distinct meanings.

The external575 trials already produced actual native evidence and24 public SVG/PNG files. They establish preliminary observations,not package passes. The independent source/native-oracle review is `/tmp/cad-projection-body-operation-review-20261128`. Current qualification passed fixed physical SVG/PNG witnesses,wrong-geometry controls,reviewed actual package images,source freeze and package/import checks. The durable final summary is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/body-operations/validation/final-check-summary.json`. Shell and draft alone have separate actual-prefix cached append controls. Thicken must retain its real mesh-backed output. Profile/sketch dependencies and internal revolve use are not standalone authored qualification. Area-only/open-sheet band,other shell/thicken/draft modes and all unresolved Spring production visibility remain open.

The final record includes180 actual whole-package tests,13 owner tests,106 independent physical checks and24 CLI/API image byte comparisons. The first attempt stopped on external JSON/live negative-zero comparison; its failure remains preserved and the corrected wire comparison did not alter production geometry or probes. Runtime/type/build results were reused only on identical source19 and the unchanged actual test script. All eight generator final rows remain `not-run`; Spring production image visibility is unresolved.

## Independent internal-gear candidate

The first hardware qualification registered `r12b-internal-m2-z40`: the positive literal direct internal gear m2/z40, width 10, rim 100. Source protocol, parameters, features, raw/portable SHA and source expectations are pinned. External native and reviewed images are accepted. Applied package focused checks passed four tests, strict types, lint, inventory and the CLI, with six image bytes unchanged. Final frozen-source qualification passed 184 fresh package tests, types/build/coverage, actual packed public CPU output, strict ES2022/no-DOM consumers and all 40 independent native TOP tip witnesses through separate SVG parsing and PNG checks at main and small sizes. This exact row is `current-pass`. Other internal-gear modes and seven further hardware kinds are not qualified by this example.

The proof separates numerical area convergence, sampled fitted-involute distance and actual rational circle, trim and phase checks. A valid half-tooth rotation retains mass, centroid and topology but fails the authored tooth phases. Package image tests retain real TOP outline, void and material probes at main and small sizes. The separate 40-tip final witness check also passed on fresh packed results. The final record is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/hardware/internal-gear-package/validation/final-check-summary.json`. Prior 2261-file compatibility and 212-image records are retained by exact source proof, not rerun. No cache-prior, STEP, manufacturing or whole-stage pass is claimed.

## Validated fill capacity policy

The default permits 500,000 input triangles. Generated fragments and output polygons each use 250,000 as an independent ceiling. Other fill limits and raw mesh/UV adapter limits are unchanged. The single-color route shares the original validation and output math. Mixed and unselected opacity, ordering and budget failures remain explicit.

This capacity policy passed 211 fresh package tests, types/build/inventory, 47 focused tests, six Agent images, 67 Model tests and Model types, 96 selected colored baseline images, and four fresh packed public Wheel images with strict ES2022/no-DOM checks. The source-qualified 54 CAD HLR tests, seven sweep tests and CAD build were not rerun. The six known code-policy findings and historical PDF golden failure remain failures and were not rerun.

The measured Wheel with 404,464 triangles and 202,380 polygons is one capacity representative, not an arbitrary-assembly guarantee. Its known black-line gaps and every pending WormWheel/generator visibility status remain pending. Original default-capacity failures and the run 55518 reference data are preserved. The final record is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/fill-capacity/validation/final-check-summary.json`.

### Connector literal checkpoint (qualified scope)

The registered `r12c-connector-usb-c-opening` retains its full panel/opening/insert document and both outputs. Plane/cylinder trims, rational semicircles, native stations, source mass/centroid tolerances and report contracts have accepted external evidence. Fresh owning construction, 214 package tests, types/build/coverage and actual packed CPU output checks passed. Both hardware cases produced 16 accepted SVG/PNG files; separate native/raw/SVG/CPU checks retained 34 connector outline witnesses plus material probes at main and small sizes. The floor and TOP center are material; no white subpixel-gap requirement or all-modes qualification is claimed. Shaft, bearing, Worm and Wheel status is unchanged.

### Stepped shaft bounded-approximation qualification

The exact original one-output shaft passed fresh owning package validation. Its native net, trims, senses, reports and valid rigid controls passed external review. RIGHT polyline silhouettes have a measured fixed-case whole-chain envelope; this is not a relaxed native tolerance or a universal accuracy guarantee. Chamfer spurs, microgaps, reverse tail and two resolution-limited small upper-chamfer CPU ownership probes remain explicit. The `shaft` global row is current-pass only for this bounded approximate literal: 217 tests/types/build/coverage, actual packed public output and independent witness validation passed. Prior historical evidence and other shaft documents are not promoted.


### Bearing 6204 literal (qualified bounded scope)

The exact `r12c-bearing-6204-seat` literal passed fresh owning construction with all seven authored features and all three native outputs `s`, `h` and `b`. The command is `pnpm --filter @barocss/cad-projection example:hardware r12c-bearing-6204-seat /tmp/bearing-example`. Camera/four/small, TOP main/small and selected-bearing camera main/small produce fourteen SVG/PNG files. All bodies remain opaque in selected-bearing views.

The 13 focused hardware tests, strict seven-file types/lint, 220 whole-package tests, package types/build/coverage, four fresh packed physical runtime tests and strict ES2022/noDOM consumers passed without GPU or browser APIs. All 48 SVG/PNG files across the four literal hardware cases match accepted bytes, including all 14 bearing files. Prior CAD HLR59/Sweep7 and Model67 checks plus six Agent images are reused through exact source/runtime identity; not rerun for this example. The six historical policy findings and PDF golden failure remain unpassed.

Native tensor-product quarter rounds, complete trims/pcurves, sensed normals, actual contact intervals and valid rigid controls retain their reviewed criteria. Public live mass-provider observations and direct q12 clone mass measurements remain separate. The physical checks bind native source owners and rays before raw visible intervals, separate SVG parsing and CPU pixels: custom camera, default four views, 24 TOP station-circle probes, material and selected-bearing R20 occlusion controls. Removing either actual foreground body exposes the same fixed bearing target in the negative scene. The small restored lower-housing-rim pixel is aggregate ink only; exact native/raw/SVG ownership is still required. Grazing/affine and sampled-contour limitations remain open.

The literal calls `seatedBearing` and `bearingEnvelope` indirectly through the authored evaluator. This bounds those routes to this assembly; it does not qualify their standalone option matrices. The missing housing outer shoulder warning, `notForStructuralCalculation=true` and shaft `manufacturingValidated=false` remain explicit. No fit, load, manufacturing, STEP, general torus/arc or all-mode qualification is claimed. Record: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/hardware/bearing-package/validation/final-check-summary.json`.

At the bearing checkpoint, the 78 authored-kind rows contained 25 `current-pass`, 43 `not-run`, seven `historical-only` and three `recorded-pass` entries. That change promoted only the bearing literal above.

### Historical three-circle smooth Loft: native pass, original outline failure

The existing R6/R10/R5, Z0/6/14, `smooth:true` literal ran once on commit `5a149344f` in Node22.19.0 without GPU or browser APIs. Complete native tensors, boundaries, caps, senses, closed genus-0 topology, independent volume/centroid and six controls passed. Nine layouts produced eighteen provisional SVG/PNG files, with the existing camera and hidden lines disabled.

FRONT and RIGHT each contain three false-hidden spans on both outer profiles, about1.1509733561mm of missing height per side. Independent raw-to-SVG parsing and CPU observations confirm the omission. The complete native meridians are visible by a whole-body ray proof. Inward sampled chords and visibility integration are implicated; the exact covering triangle/support guard is not yet observed. [Core issue #769](https://github.com/barocss/cad/issues/769) was shared with the designated handoff chat. Main reproduction remains unperformed.

At that checkpoint, the `multi-section-smooth` variant was `recorded-failure`; the passing two-section ruled representative was unchanged. No new whole-package, types, packed consumer or full-image qualification follows from this external trial. That checkpoint required a core fix and renewed acceptance before promotion; the bounded local branch result is recorded below. Evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/loft-smooth3-5a149344f/actual-geometry-review/REVIEW.md`.

## Five additional authored representatives — bounded source regression

The exact positive documents `r12-base-plate-with-hole`, `r12-flat-l-bracket-120`, `fr-member-round-tube-vertical`, `sf-plane-line` and `r9-decimate-grid-box` now have bounded representative evidence. This promotes only `sheet-base`, `sheet-contour`, `frame-member`, `split-face` and `decimate`. At that five-case checkpoint, the primary inventory contained 30 `current-pass`, 38 `not-run`, seven `historical-only` and three `recorded-pass` rows. Every other status, including the smooth three-section Loft recorded failure, is unchanged.

Actual session 19620 retained all native outputs, checked the original source volume/centroid/topology/name/report predicates, and saved 20 fixed-camera main/small SVG/CPU PNG files with hidden lines OFF. Root reviewed the five main images. The flat-pattern report checks remain existing numerical source regressions, not manufacturing qualification. Session 9449 used only the saved actual split-face body: one real `b.top.left` face became orange while every other face stayed opaque blue. Its full visibility geometry matched the original all-blue raw projection; four additional files and fixed native-trim/SVG/CPU material checks preserve the coplanar partition without adding an edge.

At that checkpoint, the originally selected `sf/cone-isocline.json`, `r12/accept-pcb-enclosure.json`, `r12/accept-l-bracket.json` and `fr/member-angle-heel.json` remained explicit `not-run` variants. The simpler primary passes did not replace or supersede those targets. Their later bounded qualification is recorded below.

The additive public test reads the existing owning conformance JSON in development; callers do not receive a new runtime API or copied fixture package. Fresh validation passed six focused tests and 226 full Projection tests, strict new-test types, changed-test lint, package types/build, coverage for 78 kinds / 748 exports and primary MD/JSON agreement for all 78 rows. The runtime and compiled outputs stayed byte-identical. No STEP round-trip, universal operation theorem, exact continuous silhouette, all-mode coverage or overall CAD completion follows from this bounded regression.

Prior CAD HLR (59) / Sweep (7), Model (67), six Agent images, and the prior packed four-case / 48-image strict ES2022/noDOM checks are reused through exact source/runtime/config/dist identity; they were not rerun for these examples. Old Projection 217 is not reused as a fresh count. The initial TypeScript optional-distance failure remains preserved; its one existence assertion did not change native tolerances. Known policy/PDF failures remain not passed. Final scoped evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/five-authored-projections-429448405/final-check-summary.json`.

The exact membership/hash reuse record is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/five-authored-projections-429448405/compatibility-reuse.json`.

## Original variants and compound sheet members — bounded source pass

The four preserved original documents now have bounded variant evidence: cone isocline, the complete PCB enclosure, the holed L bracket and the angle-heel member. Their original 3/17/7/1-feature chains, parameters, tools, source output predicates and all final outputs remain intact. Actual session 67664 passed four cases and saved 16 main/small SVG/CPU PNG files; Root viewed all four main images. The simpler primary representatives are retained.

Only two additional authored kinds are promoted: `sheet-corner-relief` members `n2`–`n5` and `sheet-flange` members `n6`–`n9`, solely inside the unchanged 17-feature `r12-accept-pcb-enclosure` document and its final `n16` difference output. All eight members had real feature/profile entries and fresh recomputation. The final result passed original volume/centroid tolerances, genus 5, six flat loops and four named bends, and its actual corner slots/walls were reviewed. Profile call counts are observations, not test constants. This is compound authored-to-native-to-image evidence, not a standalone/all-mode/direct-builder or manufacturing theorem.

The primary counts are now 32 `current-pass`, 36 `not-run`, seven `historical-only` and three `recorded-pass`. At that checkpoint, every other status and the smooth Loft recorded failure remained unchanged. Four added public regressions reuse the same render/native checks; the original five strict final-feature predicates are preserved. Fresh focused 10 / full Projection 230 and affected strict types/lint/build/coverage checks passed in session 66597; all 78 primary MD/JSON rows agree and the 1397 source/runtime/dist pins are unchanged. STEP round-trip, exact continuous visibility, all parameter ranges and manufacturing remain unqualified.

Final scoped evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/original-four-variants-65432c9d7/final-check-summary.json`. Prior CAD HLR 59 / Sweep 7, Model 67, six Agent images and the prior packed four-case / 48-image ES2022/noDOM checks remain explicitly reused through `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/five-authored-projections-429448405/compatibility-reuse.json`; no fresh execution of those checks or resolution of known policy/PDF failures is claimed.


## Smooth three-circle native seam — bounded local branch pass

The exact R6/R10/R5, Z0/6/14, `smooth:true`, quality-12 Loft variant now passes the bounded public native-seam regression. The original native success and FRONT/RIGHT image failure remain preserved as history. [Issue #769](https://github.com/barocss/cad/issues/769) remains OPEN; this local branch fix is not yet adopted on main. Other smooth Loft variants remain unqualified.

Fresh session 53150 completed 25 validation phases with exact source postguards: CAD types/full build, eight new kernel tests, existing HLR 59, tessellation 14, Sweep 7, changed-file lint, Projection 230 tests/types/build/coverage, Model 67 scoped tests/types, six Agent images with exact metadata/image bytes, and packed strict ES2022/noDOM consumers. The six historical code-shape findings remain failures with zero new or increased findings; historical PDF goldens were not rerun or passed. Coverage remains 78 kinds / 748 exports.

The earlier external wire diagnostic checked six saved native scenes in four modes, saved 24 raw documents and reused 24 accepted image references without new rendering. The fresh source-removed packed replay now matches all six complete V1 raw documents and 24 newly rendered main/small SVG/CPU PNG files, including sizes and unchanged native inputs. Packed CAD 838 / Projection 30 dist members and bytes match the current builds. No browser, DOM or GPU API was required.

The new tests cover the exact Loft display chains, four real foreign-cover arrangements, same-object and structured-clone calls, one proper quarter-turn with a matching camera, long-identifier optional decline, query leases, metadata lifetime and cleanup/error identity. Logical work/reference/query/mesh admission budgets are not measured heap ceilings. Existing public B-rep/projector primitives, default views, hidden-line options and admitted circle/cylinder behavior remain unchanged. No all-smooth, all-transform, arbitrarily large valid-input, connected self-cover, exact continuous native contour, STEP or manufacturing pass is claimed. Primary counts remain 32 current-pass, 36 not-run, seven historical-only and three recorded-pass.

Evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/native-seam-public-beab53cc/final-check-summary.json`. Status: `validated-local-branch`.


## Exact coupling and complete weldment table — validated local branch

The original `r12c-coupling-stepped-sleeve` and complete `frk-accept-weldment-table` documents passed external session 41401 with exact source/native predicates and unchanged inputs. Coupling retains its one feature/output, stepped R6/R7 bore and R15 outside. Its estimate, bought-item and envelope-only flags remain explicit; no manufacturing-validation or warning field is invented. This is an estimated bought envelope, not a supplier-certified manufacturing model. The table retains all 17 features and 28 ordered outputs: twelve frame members, four gussets, four caps and eight bead outputs, with 44 actual native bodies. Supplemental report checks remain distinct from the original mass/centroid/body/topology wants. All eight complete seam-sharing manifests, producer profiles and four paired ownership records are retained.

Seven Projection documents produce twelve layouts / 24 SVG/PNG files using the unchanged fixed camera, quality 12, hidden-lines OFF and main/four/small sizes. Baseline scenes are blue. Highlight scenes color only the selected coupling/gussets/caps orange; every other face remains opaque white. The coupling TOP proof binds native coefficients and trims before three complete raw and independent SVG circle unions, 72 fixed-angle ink witnesses and three bore/step/top material witnesses; actual material/stroke clearance is at least seven pixels. Root reviewed seven PNG files and the separate cap display record. Thin table caps are not guaranteed flat-color pixels: the saved cap review found 16 orange polygons, 29 tint pixels at main size and zero at small size. These aggregate observations are not independent raster-owner proof. Their native and SVG geometry is checked separately.

Fresh public session 83531 passed all seven phases: twelve focused tests, 232 full Projection tests, strict four-file types, changed-file lint, package types, coverage for 78 kinds / 748 exports, package build and primary-table agreement. Source postguards were clear; runtime sources and all 868 CAD/Projection dist members remained byte-identical. Prior CAD 88, Model 67, six Agent images, types and strict packed consumers are reused only through the exact Root base-compatibility record; they are not fresh checks. The runtime 434-file membership, Model/Agent loaded inputs, Node/configuration/tool bytes and 868 dist members retain that source-qualified reuse scope. Historical policy/PDF failures remain unpassed.

Only coupling, gusset, end-cap and weld-bead receive this bounded primary qualification, giving 36 current-pass, 32 not-run, seven historical-only and three recorded-pass. At that coupling/weldment checkpoint, the selected `frame` original `fr/accept-tslot-frame.json` remained pending in its historical-only row; the table was additional compound evidence and did not replace it. The later original T-slot qualification is recorded below. All other feature statuses and the bounded fixed-Loft/history records remain unchanged. STEP round-trip, standalone option matrices, all-frame/all-weld modes, manufacturing and a pairwise independent bead-intersection theorem are not claimed. Evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/coupling-weldment-8c590f819/final-check-summary.json`.


## Original T-slot frame — validated local branch

The selected original `fr-accept-tslot-frame` now has bounded native-to-Projection qualification. Its unchanged one-feature document produces twelve ordered outputs and twelve bodies. External session 77784 passed the original volume, centroid, body/topology and density-2.7 cut-list predicates, plus separately labeled native source/pose, 48 slot-floor faces and 24 inward R2.1 core faces. The original frame dimensions and slotted section remain authored estimates, not manufacturing or structural certification.

Fresh public session 75452 passed seven phases: thirteen focused tests, 233 full Projection tests, strict two-file types, two-file lint, package types, coverage for 78 kinds / 748 exports, package build and primary-table agreement. Source postguards were clear and runtime/dist bytes were unchanged. The earlier nullable-report type failure remains preserved; the fix adds a numeric mitre/bevel precondition before the unchanged original cut-list comparisons.

The full opaque scene uses the same custom camera, quality 12, hidden-lines OFF and main/small/default-four sizes: two raw documents, three layouts and six SVG/PNG files. Root viewed all three PNG files. Dense physical edges can cover the small view's fill: its exact-blue pixel count is zero. No per-slot pixel resolution, image-owner or flat-RGB guarantee follows. Native identity is scoped by the actual output/bodyIndex and native ID; separate B-reps may legitimately repeat native IDs.

Only `frame` changes from historical-only to current-pass for this exact selected source. The older `frk/frame-arc-hollow.json` evidence remains historical. Primary counts are now 37 current-pass, 32 not-run, six historical-only and three recorded-pass; all other 77 feature rows remain unchanged. This original T-slot case is distinct from the earlier weldment-table compound evidence. Prior CAD 88, Model 67, six Agent images, types and strict packed consumers remain source-qualified reuse through the exact base record: 434 runtime sources and 868 dist files are unchanged. They were not rerun for this example. The six historical policy findings and historical PDF failures remain not passed.

STEP, rigid-transform and negative controls, manufacturing, arbitrary frame options and exact continuous contours were not qualified by this packet. Evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/tslot-frame-8e4fafe2c/final-check-summary.json`.

## Prismatic detail originals: prior bounded pass and recorded failure

The exact default rib and EMBOSS profile-relief owning-test documents are validated on the local branch. Their complete three/five-feature chains and single final outputs retain original native assertions, supplemental mass/centroid/topology and fixed actual TOP native-owner → raw interval → independent SVG → CPU checks. Camera main/small and default four views retain all geometry opaque. At that checkpoint primary counts were 39 current-pass, 29 not-run, one recorded-failure, six historical-only, three recorded-pass. Other 75 primary rows were unchanged.

Public session 97556 passed strict helper/test typing, changed-file lint, package types, all 236 Projection tests, coverage and build. Focused 15 tests from session 50225 are reused through exact source identity and a type-only helper correction with byte-identical erased JavaScript. Capture attempt 1 preserved a sketch-recomputation harness error; capture attempt 2 retained all originals and positive native/TOP witnesses. The first public strict-type failure is also preserved. Runtime 437 and Model/Agent/configuration identities are unchanged. Prior 82c CAD/native, Model 67, six Agent images and packed Node/no-DOM checks are source-qualified reuse, not fresh runs. Six known policy findings and historical PDF failures remain not passed.

At that checkpoint the original blind-drill-hole remained unregistered in the public test set and was recorded-failure for issue [#775](https://github.com/barocss/cad/issues/775). Its valid native cone, mass, trim and entrance circle checks do not excuse the extra TOP line: actual edge `drill_e18`, owner `drill.point#1|drill.point#2#1`, draws a 52.5px radial stroke along a regular smooth half-cone join. Fixed interior world witnesses `[7,9]`, `[8,9]`, `[9,9]` have RGB `[30,32,38]` in the saved image. Its apex is singular; the actual mesh-callback cause is not yet measured. Blind-hole center material may be blue and is not a through-white oracle. That checkpoint made no image qualification,STEP,manufacturing or all-parameter claim; the later exact-original correction is recorded below.

Evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/prismatic-detail-82c570cb9/final-check-summary.json`.

## Owning correction: exact blind original now current-pass

The exact original three-feature blind-drill-hole body now passes its default/tangentEdges/faceGuides/both-mode TOP regression. Session26538 saved all eight raw documents and 24 SVG/PNG files before image assertions, then verified complete actual native stock/entrance intervals and owners through raw/independentSVG, 24 rim plus 4 stock ink witnesses, and six fixed ±radial deep-cone blue/no-black/no-gray witnesses. The center is not a through-white oracle. Default camera main/small stays bounded to its existing checks. Earlier issue 775 radial-ink evidence remains in a recorded-failure historical variant.

Initial session 38906 passed the nine fixed native cap controls and 39 tests from seven selected owning/native files. Narrow D2236/D2237/D2241 source hunks preserve local fallback/context; independent algorithm candidates were not adopted. A separate canonical typed baseline confirms the old native issue without relying on historical untyped `reverse`; the constructor-normalization assumption is retracted and old records remain intact. Broad session 82562 passed strict/lint/types/full builds, all 237 Projection tests/coverage, fresh packed Node/ES2022/no-DOM, Model 67 and six exact Agent comparisons. Focused 16 is reused only through exact type-erased JavaScript/runtime 439 identity. Known six policy findings remain failures; PDF is unrun.

Primary counts are 40 current-pass, 29 not-run, six historical-only, three recorded-pass. Other 77 rows remain unchanged. At that checkpoint, generic legal non-GP weights `[2e-6, 1, 1e6]` reproduced physical false-sliver/display loss in [#776](https://github.com/barocss/cad/issues/776). That original failure is retained; the later D2246 result is recorded below. Representation, sampled visibility and independently unproved full parametric-lineage scope remain bounded; this is not all-NURBS or whole-goal closure.

Evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/owning-core-public-165da252f/final-check-summary.json`.

## Bounded D2246 owning-core follow-up (historical checkpoint)

Validated local branch: exact owning D2246 `6b22a5461576dcc6ac16821dd82c1281468cee86` changes only the balanced quadratic station helper and its two owning test files. No other kernel change or independent algorithm candidate is adopted. Mandatory session 66618 passed fresh CAD types/full build, the original nine fixed controls (seven positives and two genuine sliver rejections), the unchanged canonical typed pair, and the original legal non-GP case. The non-GP strict report is now valid; its original native peak has zero observed named raw/SVG distance and CPU ink. The same seven kernel files pass 41 tests. Eighteen SVG/PNG files from existing controls remain byte-exact against prior evidence.

Broad session 11414 reuses that mandatory CAD/native/kernel proof only through exact 439 runtime, configuration, tool and built-byte guards. Fresh strict 3/scoped lint 3, Projection types/237 tests/build/coverage, Model types/67 scoped tests, Agent six exact images/metadata, and a source-removed packed Node/strict ES2022/no-DOM consumer passed. Coverage remains 78 authored kinds, 748 runtime exports and 16 builder families. Six historical code-shape findings remain failures with no new or increased finding; PDF checks were not run.

At that historical checkpoint, two additional native representations made by the public degree-elevation operation and owning internal full knot-insertion operation were recorded failures, not qualified variants: both strict reports classify a sliver at 7e-8 mm while independent exact saved-coefficient proofs support physical width above 0.0018 mm. Their fixed native peak is lost by about 0.00499999 mm in the actual named raw/SVG output, with white CPU peak neighborhoods. Complete operator results and original coefficients are retained in [#777](https://github.com/barocss/cad/issues/777). That record describes the prior local observed scope; later native-consumer adoption requires separate actual evidence below. No general representation, native q-error, continuous visibility or full parametric-lineage certificate is claimed.

All 78 primary rows remain unchanged: 40 current-pass, 29 not-run, six historical-only, three recorded-pass. The original776 failure history remains evidence. Durable record: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/d2246-7df50d864/final-check-summary.json`.

## D2250/D2251 bounded owner native-consumer validation

Validated local branch: the bounded adaptation of owning D2250 `230301da0ce564f93204832e5858cc4685f667d9` and D2251 `dd0e06213a1b11b1c638fe1f55e459dcd5386435` changes six files, comprising four runtime files and two existing kernel test files. The new internal compressed-edge helper raises runtime source membership to 440. The private pre-allocation callback and scalar extrema loops are explicit adaptations. The local no-`sphericalAreas` mass signature and existing mesh-face area behavior are retained rather than copying the whole owning mass file verbatim. Full inverse/source proofs are archived in `combined-candidate/SOURCE_PROOF.json`, `HELPER_ADAPTATIONS.json` and `MASS_COMPAT_ADAPTATIONS.json`. Existing capacity limits and spherical-mass compatibility are retained in their tested scope. Resource counts are logical accounting, not a whole-process heap certificate. No public export, schema or option is added.

Mandatory session 58231 passed fresh CAD types/full build, the same seven kernel files with 49 tests, and the unchanged 14 native controls: native nine, canonical typed two, legal non-GP original, and two provided-operation representations. The original two representations from [#777](https://github.com/barocss/cad/issues/777) now pass bounded strict/native/noncollapse/fixed raw/SVG/CPU checks. Original coefficients, knots, weights and complete operator outputs remain intact. Every fixed source-query distance is recorded under the existing native q12 benchmark; operator observation tolerance is not a global display error bound, and zero peak error is not assumed. The largest original eight-query raw/SVG distance is about 0.000069446 mm; the inserted peak retains a finite distance about 8.752e-9 mm. Twenty SVG/PNG files from the other ten positive controls are byte-exact against the prior owning runtime; two real slivers still reject. Earlier #777 false-sliver/loss evidence remains historical.

Additional session 17234 passed both complete closed owner representations under their original strict/topology/method-quadrature/2500 mm3 volume, centroid, moment and area predicates. Actual operator/source curves and translated bottom Z0/top Z15 curves are bound separately. Both full case captures precede deferred image acceptance. Thirty fixed TOP query observations across main/small/four retain same-owner raw/SVG geometry and CPU ink; the largest recorded closed-control query distance is about 0.000006566 mm. RIGHT center material is blue in raw/SVG/CPU with about 35 pixels of measured ink clearance, and five fixed RIGHT mesh points are each covered by two actual side-face triangles. These points do not prove the entire projected rectangle union. Main/small are explicit TOP diagnostics, not the assembly custom camera. Twelve new SVG/PNG files are retained. STEP is not run.

The closed controls do not qualify their whole projection. The independently confirmed sharp-rail removal in [#779](https://github.com/barocss/cad/issues/779) remains unresolved locally. Its HLR classification code is unchanged by these six source paths, so it is not claimed as an introduced regression. Root inspected both four-view images; missing ends remain visible. The first private SVG-group/mesh-face checker failure and its complete native/image data are separate retained history, not the core cause. Default options remain unchanged; no tangent-edge workaround is used.

Broad session 52818 passed 19 executed tests across five additional CAD files, strict three/scoped lint six, Projection types/full 237/build/coverage, Model types/67 scoped tests, Agent six exact images/metadata, and a fresh source-removed packed Node/strict ES2022/no-DOM consumer. Mandatory CAD types/full build/kernel 49/native 14 are qualified reuse through exact runtime/config/tool/built-byte identity. The additional 19 comprise 14 mass-translation cases and 2+1+1+1 in the other four files; they do not repeat the seven-file kernel set. Six historical code-shape findings remain failures with no new or increased finding; cleanPass is false. PDF checks are not run.

Hardware quality issue [#778](https://github.com/barocss/cad/issues/778) is separate prior-runtime evidence: exact O-ring native/raw/SVG circles and 48 rim plus six material CPU witnesses pass, but four additional declared sampled contour owners violate the stricter circle-only target. It is not missing native-circle evidence or an automatically established mathematics bug. Those assembly/component records are not transferred to source 440 by this native-consumer campaign; no primary hardware kind is promoted.

All 78 primary rows remain unchanged: 40 current-pass, 29 not-run, six historical-only and three recorded-pass. Inventory remains 748 runtime exports and 16 families. No whole-representation, native-q, general visibility/provenance, manufacturing, STEP or whole-goal certificate is claimed. Durable record: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/d2251-33db12e8c/final-check-summary.json`.

## Exact arc and straight Sweep checkpoint

Both complete original owners are retained: `exact-arc-sweep.test.mjs` (14 callbacks, 40 snapshots) and `exact-straight-sweep.test.mjs` (four callbacks, 11 snapshots). Native baseline verification passed 271 tests across 25 complete owning files. Separate live native-to-Projection captures passed all 18 callbacks and 51 snapshots, producing 102 projections and 306 SVG/CPU PNG assets. All outputs and the original expected refusals remain present. The failed aggregate-observer OOM attempt remains separate failure history.

The added portable tests `test/exact-sweep-public.test.ts` and `test/exact-sweep-source-control.test.ts` passed fresh focused public 2/2, seven pure source controls and strict conformance types. Their CI scope is in-memory original native assertions, all live snapshot outputs, raw fill checks, SVG layout checks, decoded PNG RGB points and dimensions. They use JavaScript Number arithmetic. PNG CRC validation, exact Fraction arithmetic, explicit stroke/boundary ambiguity checks and whole-own-value parity are not CI claims. Fresh full Projection 256/256, library types/build and coverage checks have passed with source-after exact and unchanged runtime443/dist886. The fresh packed source-removed Node/strict ES2022/no-DOM consumer also passed both complete owners, all 51 snapshots, 102 projections, 306 assets and 36 bounded CI pairs, while retaining existing smoke, STEP and default-sweep checks. Source-after and runtime443/dist886 guards remained exact.

A separate external saved V5 audit passed all 36 source-fixed material/void pairs (72 rays). Its stronger saved-data checks remain external evidence, not assertions silently attributed to CI. The other 15 snapshot occurrences retain complete native criteria and image inventory only. Neither result qualifies complete contours, arbitrary parameters, all bore-mouth visibility or the whole image. Default omitted-mode sweep remains the original faceted 3103-face source. General q12 contour accuracy remains unqualified; see [#820](https://github.com/barocss/cad/issues/820).

All primary rows and counts remain unchanged: 40 current-pass, 29 not-run, six historical-only and three recorded-pass. No feature/export promotion is made. Existing default-sweep and STEP checkpoints remain separate and unchanged. External evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/f604-exact-sweep-live51-and-sparse36-pass/SUMMARY.json`.

## Complete Band owner checkpoint (historical pre-certificate record)

The complete original `band-surface.test.mjs` owner runs all 19 callbacks without changing native calls, arguments, assertions, tolerances or expected refusals. Fresh focused public 1/1, source controls 28/28 (17 owner controls, four new rewrite controls and seven existing Exact controls) and strict conformance types passed. Fresh full Projection 278/278, library types/build and coverage checks passed with exact source-after guards and unchanged production443/dist886 bytes. The 28 scoped controls reran the 17 owner controls with the current rewriter; the prior standalone owner run remains separate evidence. The fresh packed source-removed Node/strict ES2022/no-DOM consumer also passed all 19 callbacks, 53 groups, 122 B-rep occurrences, 106 raw documents, 318 assets and six weak CI points, retaining smoke, STEP, default Sweep and exact Sweep checks. Source-after and production443/dist886 bytes remained exact. Saved attribution identifies group018's short stroke as the upper cylinder bottom rim `k.bottom|k.side0#1`, already marked visible in the raw projection. Its occlusion correctness remains unresolved. Group050 retains the original backtracking A chain, actual rulings and q12 sampled silhouettes; general surface/contour correctness remains unqualified. No core defect or image-quality pass is established.

The capture retains 80 producer attempts: 39 `evaluateCadPart` returns and 21 throws, plus 14 `bandSurface` returns and six throws. All 53 returned groups retain 122 B-rep occurrences, including every part output, setup group and repeated reference. Nine original report calls (six `checkBrep`: three strict and three default; three `surfaceAreaOf`) are retained with arguments/results/errors, yielding 89 retained base call rows. These are not the total native query count. Four high-frequency query APIs keep per-API/module/callback counters and thrown references only; their successful arguments/results are not recorded. Observation copies are never native inputs, and direct groups use only the actual returned `.brep`. Diagnostic JSON copies do not prove whole-own-value preservation or native private-provider state.

The public test validates 106 projections and 318 SVG/CPU PNG renders. Its six distinct fixed TOP points in the first complete scene use JavaScript Number raw-fill membership and aggregate RGB. This is a weak bounded CI check, not the stronger historical Band oracle: no owner-specific pixel claim, four-pixel clearance, exact Fraction arithmetic, exact-circle/seam validation or whole-image/general physical proof follows. The first-case strict Band report is retained, but three missing first-case default reports keep the historical physical verifier HELD. No extra query, fabricated report or removed predicate supplies those reports.

Primary rows/counts remained unchanged at that earlier checkpoint: 40 current-pass, 29 not-run, six historical-only and three recorded-pass. The existing STEP, default Sweep and exact Sweep checkpoints remain separate and unchanged. General contour accuracy and [#820](https://github.com/barocss/cad/issues/820) remain unqualified.

## Current Band recorded quality failure: #861

The primary `band-surface` row now selects the complete original six-feature input from `packages/barocss-cad/test/band-surface.test.mjs` (SHA-256 `ff5b11e0ecc006705419aace1344c6d92b47110f05306bf1d60115a42e0752fa`), callback 6/group 18/retained call 23. All actual `f`, `k` and `band` outputs remain present and opaque. Native acceptance and the original reports pass, but actual HLR marks a bottom-rim arc of upper cylinder `k` visible through a native Band sheet. This is `recorded-failure`, not native unsupported/refused/not-projectable and not a Projection quality pass.

The later post-image certificate passed 17 saved-math controls with zero new CAD queries or renders. Exact Fraction/Bernstein bounds on the stored native NURBS and complete selected-face boundaries certify a nearer front-facing Band hit for the original edge point at parameter 5/16 and for the distinct emitted ellipse point, each at its own projected coordinates. The depth margin exceeds 99/200 mm (0.495 mm); the 1e-8 mm XY enclosure covers the emitted point without changing the original 1e-7 mm edge tolerance. This is one point/neighborhood, not the whole visible interval or image.

Issue [#861](https://github.com/barocss/cad/issues/861) is open. Internal mesh/probe cause and fresh upstream-main reproduction remain unproved; no regression, general exact-HLR contract violation or runtime fix is claimed. Group 050 remains unqualified. The separate historical first-group physical verifier remains HELD for three missing default reports. Earlier complete-owner/public/packed pipeline passes and six weak aggregate CI points remain historical scoped results, not stronger physical acceptance.

Current primary counts are 40 current-pass, 28 not-run, six historical-only, three recorded-pass and one recorded-failure (78 total). Every other 77 primary row, all 748 runtime exports and 16 families retain their prior values. Evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/04b5f2ec6-band-native-ray-counterexample/root-work/actual-saved-1/report.json` (SHA-256 `20941254d6b27bdb4758016eed6acebfa4a936bdaa650fe874b3f2c6b0515fcd`). Next work is to investigate the actual ordinary occluder/probe route under the unchanged original inputs and camera in #861.

## Complete original Part Model47 conformance checkpoint

The original `packages/barocss-cad/test/part-model.test.mjs` (SHA-256 `21e2e53465bc5cc7ece42016dcb48751fcdc656d61192e5327f5d46000562c6a`) retains 42 direct registrations and both registration loops, yielding all 47 callbacks. Original criteria, tolerances, reports, expected refusals and every actual output remain unchanged. The 120-hole chain retains all four original states: initial, unchanged, last-hole-edited and plate-edited; no shorter fixture replaces it.

The fresh live capture measured G=261, comprising 250 model snapshots and 11 mesh groups, with 259 B-rep occurrences. Genuine empty groups 18/20 are explicit Scene empty items with reasons. All 11 meshes are the original outward public `tessellateBrep` returns at source quality 8/default 8, routed with `open:false`; internal mass tessellations are not additional producer groups. The fixed custom camera, quality 12, original caps, selected fills and hidden-lines-off layouts produced 522 documents and 1566 SVG/CPU PNG assets, all attempted/returned/saved/validated. The 20 original exchanges comprise 19 CAD strings and one binary STL; the binary file uses its actual byte-offset/length view, with no added parse/reimport.

The original imported API counters total 957 invocations across 12 functions: 840 retained rows across 11 APIs plus 117 `outputOf` calls with counters/throw references only. `evaluateCadPart` invoked 316 times (228 returns/88 throws), `reevaluate` 13 (12/1), `loadCadPart` 12 (10/2), and `tessellateBrep` 11 (all return). The capture retains 467 original report calls, 20 exchange calls and one factory call. These are original imported-call counts, not internal kernel/mass activity or new validation queries.

Root passed 17 generic controls and strict types for all conformance declarations/tests with `skipLibCheck:false`. The live stage uses canonical published CAD/Projection module paths; it is not a fresh packed-consumer test. Native before/after own-descriptor logical SHA-256 is `0671829bfc392d17111ee35a79a15ca9522df09000f30f7678b89c02294242d5` across 167,334,629 logical bytes. This is retained own-data parity, not private-provider/internal-slot proof. Fresh full Projection 296/296, library types/build and coverage passed with source-after exact and production443/dist886 bytes unchanged. The fresh source-removed packed Node/strict ES2022/no-DOM consumer passed all 47 callbacks, 261 groups, 522 documents and 1566 assets with source-after exact and unchanged production443/dist886 bytes. All 1566 new SVG/PNG assets match accepted live bytes; 783 PNG CRC/dimension and 783 SVG XML/dimension checks pass, 522 diagnostic raw JSON documents parse, and the one binary STL matches exactly. All 756 prior SVG/PNG files remain byte-exact; 871 of 872 prior files match, with only two fresh path fields (`input`, `directory`) changed in `step-conformance/file-caller-receipt.json`. These are separate artifact-integrity checks, not geometric qualification.

A separate saved-artifact integrity audit passed 783 PNG chunk-CRC/RGB/dimension checks and 783 SVG XML/dimension/no-dash checks, including exactly six blank PNGs for the two empty groups. It also verified physical/logical SHA and all gzip-member CRCs for 1050 wire files; it did not parse every wire JSON and is not geometry proof.

Group 042 is the original circle radius 8 Z0 → square half-size 5 Z8 → circle radius 4 Z14 smooth Loft, not a new fixture. Saved raw HLR and SVG contain two selected lower endpoint separations of 7.944567 px and 7.552291 px. These are pairwise endpoint distances, not the minimum gap to all strokes, a proof of native curve meeting, or a visibility contradiction. The selected original `checkBrep` call uses default options, without `strict:true`; strict checks in other callbacks retain their original scope. Cause and visual correctness remain UNRESOLVED/UNQUALIFIED. The [#820 follow-up](https://github.com/barocss/cad/issues/820#issuecomment-7262927220) records the observation; it makes no new primary Loft status change.

Historical scope: the following paragraph records the earlier complete-owner checkpoint, before the saved-only supplement below.

No sparse CI, physical or whole-image proof is claimed. The separate ten-point source proposal is unexecuted and is not CI. Standalone translate is not qualified by a consumed intermediate; circular-pattern and separate observations remain retained without primary promotion. All 78 primary rows and current 40/28/6/3/1 counts, 748 exports and 16 families are unchanged. The selected Band [#861](https://github.com/barocss/cad/issues/861) quality failure and legacy missing-report hold remain separate and unchanged.

## Later external Part Model saved-point supplement

The later saved-only supplement matched four whole original document/callback/API bindings: group 8 scale/translate/rotate composition, group 10 circular bosses, and groups 152/153 separate cases. The complete same-ID B-rep own-data graph matches both actual single/four projection requests; raw TOP, SVG layout and PNG bindings are retained. No original model or query was replayed, and no CAD/native/projection/render function was called.

Fifteen fake-only controls and the actual saved run passed with source/input-after exact. All ten raw-fill rows passed. Nine admitted 8-bit aggregate RGB points passed; the one exterior row is `RAW_ONLY_OUTSIDE_TOP_VIEWPORT`, with no pixel read or RGB qualification. Ten raw rows must not be reported as ten RGB passes.

This remains external weak Number/aggregate fill-RGB evidence, not CI or exact arithmetic, stroke clearance, pixel-owner, physical, whole-image or operator-primary qualification. The ten rays do not isolate every operation effect. Existing helpers still declare `sparseCIImplemented:false`. All 78 primary rows/counts 40/28/6/3/1, 748 exports, 16 families, Band #861 and Loft 042's unresolved scope remain unchanged. The older complete-owner checkpoint's unexecuted-proposal statement is retained as historical scope.

External source reproduction uses the frozen `controls.mjs` and `supplement.mjs` with their pinned saved inputs: `node --test controls.mjs`, then `node supplement.mjs /absolute/new/report.json PACKET_SHA256`. It adds no public API option or code change. Evidence archive: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/6a4388feb-part-model-saved-point-supplement`.

## Complete original Sew / Shell-walls pipeline checkpoint

Both complete original owners are retained: `packages/barocss-cad/test/sew-solid.test.mjs` (five callbacks) and `packages/barocss-cad/test/part-shell-walls.test.mjs` (three callbacks). Original native calls, inputs, reports, assertions and expected refusals are unchanged. The Sew gap 0.5/tolerance 0.6 and roof dz 0.02/tolerance 0.021 remain original data, not repaired geometry. Direct `importStep` results are the actual returned B-reps; `faceGeometry` reports are not producer groups.

The fresh live stage used one Node process per unit. Sew measured ten groups: eight model snapshots and two direct B-reps, with ten total B-rep occurrences, 20 documents and 60 assets. Shell-walls measured 15 model groups/B-rep occurrences, 30 documents and 90 assets. All 25 groups, 50 documents and 150 SVG/CPU PNG assets passed return/save/validation checks. The two original returned STEP strings and five CAD strings were saved before caller checks without new parse/reimport. Two expected Sew STEP-export throws remain retained. Counts are measured outputs, not lexical source guesses.

Root 15 pure controls and strict declarations/tests passed. Each child's complete native before/after own-descriptor data matched within that child's identity scope; no cross-process cache/private-state equivalence is claimed. The source/runtime/helper/tool/asset guards passed. A separate saved-integrity audit verified 75 PNGs, 75 SVGs and 112 wire records; it did not parse every wire JSON and is not geometric qualification. Fresh full Projection 313/313, library types/build and coverage passed with source-after exact and all 1329 runtime/dist hashes unchanged. The fresh source-removed packed Node/strict ES2022/no-DOM consumer also passed both complete units with source-after exact and all 1329 runtime/dist hashes unchanged. All 150 new SVG/PNG assets are byte-exact to accepted live output and all 50 diagnostic raw JSON documents are complete. Five original `saveCadPart` texts match byte-for-byte; the two original STEP returns differ only in `FILE_NAME` ISO timestamp spans between distinct processes, with full prefixes/suffixes equal. Original files were kept unchanged; no normalization, model replay or added STEP parse/import was performed. All 2322 prior SVG/PNG files are byte-exact. Of 2963 prior files, 2962 match exactly; only the STEP file-caller receipt's fresh `directory`/`input` path fields differ. This is scoped artifact equivalence, not geometric or whole-image proof.

No sparse CI, physical, whole-image or primary operation qualification follows from these pipeline checks. All 78 primary rows/counts 40/28/6/3/1, 748 exports and 16 families remain unchanged. Loft 042/#820 and Band #861 remain unresolved; their earlier records are unchanged.
