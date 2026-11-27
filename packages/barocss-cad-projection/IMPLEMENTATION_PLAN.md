# Native operation projection plan

This plan extends `@barocss/cad-projection` verification in an ordered sequence. It does not claim that every operation or parameter combination already passes. Code is the source of truth. The public package continues to accept native B-reps, curves, surfaces and meshes without GPU, browser, DOM, React or Studio requirements.

## Evidence states

- **Recorded pass:** an identified prior run passed its stated checks. This is not a new run against later source changes.
- **Current pass:** the exact current source manifest passed the stated checks.
- **Historical only:** saved artifacts exist, but current source equivalence and a fresh run are not established.
- **Open / not run:** acceptance is incomplete. A planned test is not evidence of support.
- **Explicit refusal:** a bounded case is rejected with its reason. Preserve the rejection; do not replace the geometry or omit failed parts silently.

At the start of this plan, commit `68210f756` has a recorded scoped validation: 54 package tests, 67 Model/Drawings tests, six exact Agent image comparisons, package/build/type/consumer checks, and unchanged default robot image bytes. The later reducer fixture is not covered by that earlier result. The reducer now has a complete production colored render and a reviewed full/inspection image. Its frozen-source final validation is tracked separately below; the earlier commit result does not cover the new geometry or changed fill backend.

Three saved native fillet projection cases exist from an earlier Node run: `rb3/fillet-all-edges.json`, `r10/coaxial-cone-rim.json`, and `r10/rounded-box-corner-balls.json`. They produced finite nonempty SVG/PNG output. Their receipt does not pin the source commit or source manifest. Treat them as historical only. At that earlier audit there was no dedicated native chamfer or loft Projection evidence. This stage now adds fresh bounded cases,as recorded below; their passing variants do not certify all modes.

The historical Model PDF golden mismatch and kernel code-shape failures remain recorded failures. They are not passing checks and are not rerun unless affected work requires them.

## Source inventory

The authored operation boundary is `CadPartFeature` in `packages/barocss-cad/src/part/part-types.ts`. It currently contains **78 distinct feature kind values**. The table below lists each value once. `sketch` has four profile variants: rectangle, circle, polygon and loop. Nested profile/step/trim discriminants are not separate authored feature kinds.

| Group | Actual `CadPartFeature.kind` values |
| --- | --- |
| Sketch | `sketch` |
| Primary solid construction | `extrude`, `revolve`, `sweep`, `sweep-curve`, `loft` |
| Boolean and body partition | `union`, `difference`, `intersect`, `split`, `separate` |
| Features, face edits and finishing | `rib`, `rectangular-relief`, `profile-relief`, `cylindrical-wrap`, `full-round`, `face-thread`, `face-fillet`, `hole`, `blind-drill-hole`, `draft`, `offset-face`, `replace-face`, `delete-face`, `split-face`, `thicken`, `shell`, `shell-walls`, `chamfer`, `fillet` |
| Placement and patterns | `translate`, `rotate`, `mirror`, `scale`, `linear-pattern`, `linear-feature-pattern`, `rectangular-feature-pattern`, `fill-feature-pattern`, `curve-feature-pattern`, `circular-pattern` |
| Representation construction and adaptation | `import`, `mesh`, `band-surface`, `subd`, `sew`, `decimate` |
| Gear generators | `spur-gear`, `spur-rack`, `internal-gear`, `bevel-gear`, `worm`, `worm-wheel` |
| Mechanism generators | `spring`, `cam`, `sprocket`, `pulley`, `belt`, `coupling` |
| Hardware and interfaces | `connector-opening`, `connector-body`, `shaft`, `key`, `keyway`, `retaining-ring`, `oring-gland`, `oring`, `bearing`, `pin`, `thread` |
| Sheet and structural fabrication | `gusset`, `end-cap`, `weld-bead`, `sheet-base`, `sheet-contour`, `frame`, `frame-member`, `sheet-corner-relief`, `sheet-flange` |

`packages/barocss-cad/src/part/part-model.ts` dispatches these authored features. `packages/barocss-cad/src/part/part-profile-solid.ts` handles primary profile solids. `packages/barocss-cad/src/part/part-finish.ts` handles edge fillet/chamfer evaluation. Admitted profiles, limits and explicit capability refusals in those owners remain authoritative.

The lower-level public modeling exports are a second inventory boundary, defined by `packages/barocss-cad/src/index.ts`. They include direct generators that need not appear as an authored feature with the same name:

| Public export family | Representative actual exports to map into the coverage ledger |
| --- | --- |
| Evaluation and native topology | `evaluateCadPart`, `loadCadPart`, `outputOf`, `buildBrep`, `BrepEditor`, `mergeBreps`, `checkBrep` |
| Profile solids | `buildExtrudedProfileSolid`, `extrudeProfileWithHoles`, `extrudePolygonBoolean`, `prismaticExtrude`, `prismaticFromProfile`, `brepFromPrismatic`, `draftedExtrusion`, `revolveProfile`, `sweepSolid`, `loftSolid` |
| Booleans and face operations | `booleanAnalytic`, `facetBoolean`, `booleanPrismatic`, `booleanPolyhedra`, `booleanPolygons`, `booleanCurveRegions`, `finishBrepEdges`, `splitFaceAlongCurve`, `splitFaceAlongIsocline`, `generalShell`, `thickenSolid`, `sewSolid` |
| Placement and mesh construction | `transformBrep`, `quarterTurn`, `brepFromTriangles`, `facetBrepFromTriangles`, `facetBrepsFromTriangles`, `splitFacetBrep`, `decimateMesh`, `readObj`, `readStl`, `importStep` |
| SubD and cage editing | `subdBrep`; cage topology, extrusion, bridge, weld, crease and preview exports from `features/subd-cage.ts` |
| Gear and motion generators | `spurGear`, `spurRack`, `internalGear`, `bevelGear`, `worm`, `throatedWormWheel`, `compressionSpring`, `hookedSpring`, `helicalSweep`, `discCam`, `sprocket`, `pulley`, `beltBand`, `couplingEnvelope` |
| Hardware generators | `threadSolid`, `bearingEnvelope`, `seatedBearing`, `shaftSolid`, `keySolid`, `keywayCut`, `ringSolid`, `pinSolid`, `connectorOpening`, `connectorBody`, `glandCut`, `oringInGland` |
| Surface and feature-graph builders | Surface/loft/sweep/Boolean feature builders exported earlier in `index.ts`, including `buildZAxisRevolvedSurface`, `buildTranslationalSweepSurface`, `buildThreeSectionLoftSurface`, `buildMultiSectionLoftSurface`, `buildPiecewiseRationalLoftSurface`, `buildSourceKnotAlignedLoft`, `evaluateNurbsSourceLoftFeatureGraph`, and `evaluateBooleanExtrusionFeatureGraph` |
| Sheet/frame helpers | Sheet allowance/contour/flat-pattern exports, `frameSection`, section-table helpers, cut-list and weldment helpers. Reports or 2D manufacturing data do not automatically constitute a projectable B-rep. |

This export table groups public modeling boundaries; it is not an exhaustive list of math, report, error, query, solver or I/O exports. Step 2 must identify the projectable output route of each relevant builder and record nongeometry outputs separately. An API name, kernel unit test or catalogue entry alone is not an end-to-end Projection pass.

## Ordered execution

Complete one step and record its evidence before advancing the next implementation step. Do useful read-only inventory work while a prior render runs. Preserve failures and source manifests. Do not ask for repeated approval for work already authorized; stop only for a material scope or permission requirement.

### 1. Complete the reducer-gripper image — production image pass; final checks tracked by receipt

Owners: the native fixture, public example runner, and bounded fill-visibility implementation remain separate responsibilities. Read current files before changing them:

- `packages/barocss-cad-projection/examples/robot-reducer-fixture.ts`
- `packages/barocss-cad-projection/examples/robot-reducer.ts`
- `packages/barocss-cad-projection/test/reducer-robot.test.ts`
- `packages/barocss-cad-projection/src/fill-visibility.ts`

Acceptance:

1. Produce the complete robot and a gripper inspection image through the public API in actual Node 22.19.0. Keep the existing camera, 1400 × 1100 image size, 50-pixel padding, short illustrative guides and `hiddenLines: false`.
2. Preserve the full modeled scene: the intended fixture currently has 56 items, with two real generated-root 20/40-tooth spur gears at module 0.5, 15 mm centers and 4 mm face width, ten actual native fasteners, shafts, estimated bearing envelopes, two guide rods, crank links and opposed sliding fingers. Replace only the two old simple jaws. Keep the other 23 original mixed-robot items unchanged.
3. Use actual open-front housing geometry. Independently derive tooth counts, gear dimensions and axial placement from native geometry. Check bolt head/shaft dimensions and axis placement. Check real bezel holes, the inspection opening, blind-pocket floor and visible gear/bolt ink in the complete scene. Do not isolate gears to bypass foreground occlusion.
4. Keep housing blue and drive gear orange as actual selected-area vector fills beneath outlines. Both colors must have visible vector regions and PNG pixels. SVG must contain no embedded raster image or hidden-line substitute. A crop may change viewport bounds; it must retain all projected scene occluders.
5. Resolve current bounded-work failure honestly. Save triangle/vertex/index/fragment refusal logs and receipts. Keep explicit work limits and the existing failure contract. A lower display tessellation, actual fixture geometry change, or fill algorithm change must be identified separately. Do not claim a geometry edit only changed image quality. Do not omit parts, loosen limits without evidence, or silently return incomplete color regions.
6. Record actual build/projection/render time and work/output counts. Avoid an unmeasured speed claim. Review the resulting full image and gripper image before declaring this step complete.
7. Freeze sources, then run package types, all example and changed/new test types, affected-file lint, build, all package tests, packed Node/TypeScript consumer, independent geometry/image checks, and exact original robot/default selective-fill comparisons. If projection or shared CAD Model core changes, rerun the six exact Agent baselines, Model types and nine Drawing/printing compatibility suites.

The first preview attempts at default/12, 8 and 6 segments encountered explicit triangle/vertex-work limits. A fixture revision set estimated bearing corner size from 0.1 to 0; this is a real geometry change and still does not apply a standalone chamfer or fillet. Retain the failed runs with the final evidence.

The implemented resolution indexes retained pieces, counts both global and live-piece index references against one resident-storage cap, and disables strictly back-facing color targets only for conservatively qualified closed native solids. Every triangle remains an opaque occluder. Raw/open sheets and independent triangles remain two-sided. Focused controls cover winding, mirrored/native left-handed bases, unselected opacity, resident-reference refusal/disposal, and a dense geometric oracle.

A diagnostic full-scene measurement used elevated measurement-only work ceilings and observed 14,661,404 vertex-work units, 12,595,905 candidate visits, 1,022,889 triangle pairs, 128,886 cumulative fragments, 1,273 peak retained pieces and 4,535 output polygons. Its projection took 7.677 seconds. This measured complete scene justified changing only the production vertex-work and candidate-visit caps from 4 million to 16 million each. Other caps remain unchanged: 200,000 triangles, 2 million combined resident index references, 2 million index visits, 2 million triangle pairs and 200,000 fragments. The production path does not use diagnostic ceiling overrides. A bounded work allowance is not a promise of constant render time or a geometric tolerance.

The actual production runner then rendered all 56 items at `segmentsPerQuarter: 12`, with no omitted parts, both selected colors, an actual open inspection window, the existing camera, short guides and hidden lines off. The recorded build took about 1.607 seconds and projection 5.159 seconds; these are observations from one run, not a universal performance guarantee. Both full and inspection images were reviewed. At that point, the source was ready for a frozen-source final run. The later durable receipt records its actual check outcome.

Final validation status, exact source hashes, default-image comparisons, actual selected-fill serialization differences if any, independent geometry checks, Agent/Model/Drawings reruns and preserved failures belong to the external receipt at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/reducer-robot/validation/validation-receipt.json`. That durable path is populated only after successful scoped checks. The operation audit and original failure/capacity logs are preserved beside it. Later steps below remain pending until executed and recorded.

### 2. Finish the operation coverage ledger — inventory checked; per-entry qualification continues

Turn the 78-kind inventory and relevant public modeling exports into a source-controlled coverage ledger. For each entry record the owning implementation, admitted representative input, actual output representation, positive/refusal status, evidence path and source manifest. Mark shared routes without treating them as independent test passes. Record helpers that return only reports, profiles or manufacturing data.

Acceptance: no authored kind is missing or counted twice; every relevant public geometry builder maps to a native B-rep, Curve, Surface or Mesh route, or has a documented nonprojectable/refused result. Use bounded representative cases. Do not promise all real numbers, arbitrary topology or every parameter chain.

`OPERATION_COVERAGE.md` and `operations-coverage.json` now enumerate every one of the78 authored kinds and748 runtime public exports,including export-star declarations. `scripts/check-coverage.mjs` verifies exact inventories,source owner/dispatch/helper mapping,public owner/return signatures,status/evidence IDs,exact evidence cases and readable-table agreement. Return signatures and named native result members take priority over function-name guesses. Structured unknown results remain pending route qualification; report/profile/math entries are not mislabeled unsupported3D geometry.

### 3. Add fresh native fillet, chamfer and loft projection cases — initial three variants passed; further variants pending

The initial stage passed sequential native validation and actual CLI images for: one convex vertical-edge constant-radius R3 fillet; three named convex chamfer edges at distance1; and a two-section ruled20-to10 square loft over12mm. Analytic volume/actual surfaces,fillet quarter-circle projection,invalid native controls,real foreground occlusion and one/four/small-view outputs are covered by7 focused tests. Variable-radius/conic/G2 fillets and smooth/framed/single-guide/two-guide lofts remain explicit ledger gaps. The full frozen-source check outcome belongs to `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/validation/validation-receipt.json`;do not infer that future test result from the focused pass.

The three initial independent native fixtures are complete. Use their recorded evidence before selecting another admitted variant. Keep historical fillet examples separate from fresh checks.

Acceptance: validate native geometry and the specific operation result; project a single camera and explicit four views; export standalone SVG and CPU PNG; verify dimensions, nonempty visible ink, real hidden pieces where applicable, input preservation, face/item selection and selected-color occlusion. Fillet tests must inspect actual rounded geometry, chamfer tests actual changed planar geometry, and loft tests actual section/side geometry. Preserve true analytic arcs where the kernel recognizes them. Report sampled general curves and tessellated fill boundaries without promoting them to exact curves. Include explicit invalid/unsupported inputs with stable error expectations. Add one test only when it proves an actual requirement.

### 4. Add the Boolean projection matrix — initial nine cases/semantic controls passed; expanded matrix pending

Exercise `union`, `difference` and `intersect` on admitted planar/prismatic, analytic curved and facet inputs in that order. Include overlapping, disjoint, contained and through-hole cases that the owning kernel admits. Include useful empty-result behavior and explicit unsupported/tangent/degenerate cases.

Acceptance: verify expected topology or volume/point membership before projection; then prove real opening/occlusion behavior, preserved native circle intervals, one/four views, selected fills and all unselected occluders. A hole-operation fixture does not by itself certify the general Boolean matrix. Do not expand the kernel's admitted geometry scope just to make a projection sample pass.

### 5. Add chained operations and mixed representations — bounded representatives passed; expanded matrix pending

Start with short admitted chains, such as extrusion → hole → finish, Boolean → finish, loft → placement, and sweep → placement. Expand only when the preceding chain has a clear oracle. Combine native bodies with a free Curve, UV-trimmed Surface and raw Mesh using the existing tagged scene API. Cover stable item/face identity after supported placement and repetition.

Acceptance: preserve every input and intended scene item; validate final geometry before projection; compare visible/hidden intervals and real hole exposure; retain per-item completeness/approximation/refusal receipts; prove a foreground unselected item blocks selected color. A fully occluded valid selection must retain its effective selection receipt without colored polygons. Invalid or ambiguous identities must fail explicitly.

### 6. Verify vector geometry, visibility and bounded work — existing tests recorded, expanded cases not run

Use and extend `test/projection.test.ts`, `test/fills.test.ts`, `test/fill-visibility.test.ts`, `test/fill-render-validation.test.ts`, and the curve/guide test owners. Avoid a second kernel projector.

Acceptance: retain exact SVG affine circular arcs, clipped parameter intervals, reflections and edge-on extrema; retain honest sampled-curve diagnostics; keep real openings, crossing-depth winners and near/far occlusion; keep fills as vector polygons shared with CPU rendering. Check finite geometry, invalid manual polygons, same-color seams, deterministic repeats, work-budget refusal, and a small affordable image. Verify budgets with the complex assembly that exposed them. Do not infer exact visibility or analytic fill trims from analytic outline arcs.

### 7. Verify existing consumers and defaults — recorded baseline, fresh checks after relevant changes

Run the configured package checks and external packed consumer. Check default/empty fills, guide OFF/illustration defaults, one/four views, dimensions and hidden-line behavior. Compare the original robot defaults against saved `0929fd828`/earlier fixed-contour evidence and selective-fill output against `68210f756` evidence.

For projection/core/shared helper changes, rerun six Agent image/metadata baselines, CAD Model types and nine scoped Drawing/printing suites. Keep source changes, check results and consumer adoption distinct. Record the existing unrelated PDF golden/code-shape failures without claiming they pass. Do not rerun unaffected broad suites solely to inflate a check count.

### 8. Finish documentation, external examples and reviewed commits — not run for this extension

Update README/API limits and the coverage ledger to match final code. Keep code and documents in English. Document actual operation use, sampling/accuracy limits, explicit refusals and measured performance. Include runnable Node-only examples and external SVG/PNG evidence. Keep images and validation artifacts outside git; preserve source manifests and failure history with them.

Acceptance: the packed package imports in Node with no TypeScript loader or DOM types; new public types compile; examples produce the stated outputs; affected existing paths retain their required behavior. Review the final diff and commit validated changes on `codex/cad-projection`. Do not publish npm, release, push directly to main, download dependencies, invoke paid/live services, or test mobile screens in this work.

## Execution constraints

Use the installed Node 22.19.0 and existing dependencies. Serialize heavy work through the existing lane gate. Snapshot all modified and untracked source file hashes before and after final checks; a moving source tree cannot have a final passing manifest. Preserve other sessions and unrelated WIP. Do not add projection code to `App.tsx` or make the public caller depend on CAD Model/Studio.

Use simple direct implementation for routine work. Delegate difficult Boolean/B-rep/tolerance/geometry judgments at the user's requested higher reasoning level. A test is needed when it proves meaningful behavior; avoid implementation-mirroring tests and unrelated cleanup.

The broad CAD2D-expression goal remains active. Completing this ledger and three standalone cases does not complete the operation matrix,variant queue or all feature chains. Continue the ordered pending gaps without replacing explicit refusals with successful-looking images.

The completed initial Boolean stage used nine fixed representatives in `examples/boolean-fixtures.ts`: three authored rotated-box operations,three direct curved analytic-engine operations,and three direct mixed facet/exact operations. Preserve each route in evidence. Authored planar success does not establish authored curved/facet coverage,and direct engine success is not an authored dispatcher pass. The facet cut rims retain their sampled approximation limits.

At the start of this stage,the empty-result API had a confirmed gap for actual authored `outputs:[]`. The narrow implementation now adds a reasoned explicit empty scene item and genuine all-topology-empty native B-rep handling. Missing input `[]` remains an error. No hidden placeholder,dummy body or global allow-empty flag is allowed. Its core changes required fresh six-Agent-image comparisons,CAD Model types and all nine scoped Drawings/printing suites in the final Boolean run; that run is now recorded in the durable receipt. Final evidence belongs outside git at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/booleans` after the actual phase images,controls and frozen-source checks pass.

The completed Boolean stage resolved these numeric findings, with final evidence retained: real nonzero tiny polygons must retain their exact represented orientation; fill-only raster coverage must not leave white internal gaps; a native F2 polyline chord self-occlusion issue requires a separately bounded kernel probe correction while preserving drawn curves and every foreign occluder. The existing arithmetic leaf export makes the current runtime inventory748,without adding an authored feature or geometry builder. Kernel type/build, the affected hidden-line regression scope and Agent/Model compatibility were rerun for that stage.

The initial Boolean stage now has actual native/public images for all nine listed representatives,reviewed sequentially,and27 focused Boolean/empty assertions plus13 native semantic controls. Planar authored U/D/I and the three direct analytic/direct facet cases remain separate coverage. Three new numeric/visibility regressions retain nonzero represented slivers,close fill-only shared-edge gaps without changing Agent strict coverage,and correct only binding-qualified approximate native boundary probes while drawing the original polyline and retaining all occluders. Kernel foreign-cover/same-BRep-cover/tighter-binding controls passed. These are bounded case successes,not all Boolean variants or all-operation completion. Capacity measurements,final declared probe work limit,full source-frozen checks and baseline differences belong to the external Boolean evidence receipt.

The new native boundary-probe capacity was measured on fresh typed fixture constructors,not raw JSON reloaded as B-reps. The original2-million work cap refused a legitimate two-copy right view. Diagnostic completion with actual iteration accounting observed approximately2.435million charged units/130ms for two-copy right and8.894million/348ms for six-copy right;other six-copy views stayed at or below1.32million,and all four six-copy views took about575ms total in that measurement. These observations justify a16-million per-view cap for this new probe path only. Independent-curve and fill budgets are unchanged. Seed-grid/query work is precharged and query caches remain bounded. A capacity refusal remains explicit. The original2m failures and invalid initial raw-JSON/zero-work harness attempt are preserved as failures/non-evidence. Final production copy smoke,kernel regressions and source-frozen compatibility status belong to the external receipt.

Production capacity then passed all12 actual typed2/6-copy calls under the normal16m cap:camera,each canonical view and the four-view call. The largest observed view was six-copy right at8,894,194charged units/10,374queries/about354ms;the six-copy four-view call took about587ms. Fresh kernel owner checks passed the5new approximate-boundary/capacity regressions and22existing hidden-line tests. These are scoped owner observations;the final full source-frozen package/compatibility outcome is recorded separately in the Boolean evidence receipt.

The first frozen Boolean run exposed one further strict Reducer SVG difference: an old4-point self-crossing ring had exact signed area0 but two nonzero microscopic lobes. Dropping it was not accepted as equivalent. Provenance showed its normalized source was exactly convex and only the world multiply/add rounding (within one coordinate ULP) crossed the output ring. The approved output-only correction uses the convex envelope of exactly the same represented vertices only after source certification,charges the work,omits only truly collinear output,and keeps manual self-cross rejection. Focused4/4 and the actual public Reducer then passed:both old PNGs and all non-fill SVG bytes match,all orange vertex multisets match,and both old lobes remain filled. The new microscopic convex envelope may add area within the mapping-error envelope;no exact old vector-region equivalence is claimed. Original strict failure,dropped-lobe proof,source provenance and the final semantic comparison remain external evidence. Full projection checks were rerun under the new source hashes. The unchanged kernel checks were reused with exact owning-source SHA proof. Agent/Model checks ran fresh.

## Recorded authored Boolean extension — commit `96271ff536`

The authored-six extension passed 101 package tests and 19 scoped validation groups. All 15 Boolean representatives and 13 controls passed actual native/public checks; previous nine/control images, three standalone operation examples, original robot modes and corrected Reducer outputs retained their required bytes. Kernel, projection core and CAD Model stayed unchanged, so prior 27 kernel tests, six Agent images and 67 Model/Drawings tests were referenced with source-hash proof, not reported as fresh reruns. The six known kernel code-shape findings and historical PDF golden failure remain recorded failures.

The exact result and source manifests are in `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/authored-booleans/validation/final-check-summary.json`. The real revolved-sphere tool is a dependency in one Boolean case; that does not establish a standalone revolve rendering pass. All Boolean parameter/variant coverage remains incomplete.

## Current bounded stage — four authored chains passed native/image review; final checks pending

1. `extrude-hole-fillet`: actual extrusion, through hole and named-edge finish. Verify real bore and rounded faces, changed/native face identities, remaining material, topology, bounds and final feature provenance.
2. `boolean-fillet`: actual authored union followed by the admitted boss-rim fillet. Verify the changed native finish patches with a reviewed geometric oracle, surviving stock/boss names and the bounded native volume tolerance. A successful mass check alone does not identify a rolling-ball surface.
3. `loft-rotate`: actual ruled loft followed by a rigid quarter-turn. Independently transform native samples and names; verify volume preservation, true placement bounds and cap/side geometry.
4. `sweep-rotate`: actual straight/bend/straight sweep followed by that rigid quarter-turn. Verify analytic supports/extrema, native section/segment provenance and rigid-placement identity. Sampled vertex bounds alone cannot prove curved extrema.

All four began as **not run** and now have bounded native/image acceptance, as recorded below. Preserve the actual native proofs, stable invalid-input refusals and separate image findings; preparation alone cannot earn a pass. Keep the exact camera `{position:[340,-420,300],target:[65,0,65],up:[0,0,1]}` and hidden lines off. Run one custom view, four canonical views and a small view through the existing public projector; retain all opaque scene geometry. Existing mixed Curve/Surface/Mesh adapter tests remain separate from authored native-chain coverage.

After source freeze, run fresh package types, all examples/new test types, changed-file lint, inventory validation, build, all tests, packed Node/TypeScript imports, independent native/image oracles and same-input CLI/API equality. Preserve prior 101-test source/fixture behavior and all 15 Boolean/13 control outputs byte-for-byte. Compare original robot modes, corrected Reducer and three standalone operation examples. Reuse prior core/kernel/Agent/Model checks only with exact unchanged owning-source hashes; any core change requires its affected compatibility scope again.

Evidence destination: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/chains`. Keep actual results, failures and source manifests outside git. Continue next with remaining admitted small feature representatives and variant gaps. Source-only future plans remain unrun. The broad CAD expression goal remains active.

These four cases cover short native-chain representatives only. Step 5 remains open for a same-camera assembly combining a newly qualified chain with a free Curve, UV-trimmed Surface and raw Mesh, plus identity through supported repetition. Existing public adapter tests cover their own mixed scenes and are not new chain-plus-mixed-assembly evidence. Finish the four current cases before expanding implementation.

Current chain-stage finding: all four native geometry proofs passed, but actual image acceptance is incomplete. The `boolean-fillet` four-view image exposed missing outer top-flat-cap contour spans in edge-on views and a missing top-view boss circle. This is a failed contour review, not an accepted tangent-guide omission. Preserve the original output and diagnose the native visibility path before earning image coverage or running final validation. No kernel change is assumed; any such change requires explicit affected compatibility checks instead of unchanged-source reuse.

The `sweep-rotate` actual image also remains unaccepted: semicircular cap/side silhouette gaps and a small protruding stroke require native visibility diagnosis. Native support, material and placement proofs remain separate passing owner observations. Original outputs are preserved externally under `before-outline-review` and the line-debug evidence; neither image case is promoted to a pass.

A later native investigation corrected the sweep finding: the positive tip is a genuine visible internal contour and must remain. The actual surface point residual was about2.22e-16, the view-normal dot product about8.33e-17, and both additional ray intersections were behind it. Independent higher-resolution analytic-mask/quality48 experiments corroborated this local visibility. These are external diagnostic experiments, not final production-render evidence. Do not require a tip-free result or classify all short protrusions as false. A separately overexposed negative-branch loop remains under scoped self-occlusion review; its proposed correction is not yet a production pass. Preserve `cusp-native-truth.json`, masks and snap/quality experiments with their outside-only provenance. Final acceptance still requires fresh production CLI images and the fixed black-outline checks.

A focused existing-torus regression then rejected a broader actual-curve-point G1 probe: it incorrectly hid two inner radius15 arcs on a major20/minor5 torus because of mesh-chord intrusion. No baseline waiver was accepted. The approved narrower probe is limited to an outer equator (rho=R+r, axial offset0) with view parallel to the torus axis. Inner, cap and meridian cases retain their earlier chord-probe path; whole-carrier promotion stays separately qualified. No tolerance increase or face exemption is introduced. Final acceptance remains held until the corrected existing regression, peer controls and actual production images pass. Preserve the independent wrong-transformBrep-call experiment as a harness error, not native geometry evidence.

Current bounded-chain acceptance: actual corrected production images for cases2/4 passed review; cases1/3 retained all12 previously accepted SVG/PNG bytes. The fixed independent305-point black-outline oracle passed actual projection pieces, SVG strokes and black PNG ink without changing thresholds. Native geometry remains separately qualified, and the real positive cusp is retained. All four registry entries are earned for these bounded complete sequences only. The final source-frozen package/kernel/Agent/Model/consumer outcome remains to be recorded in the external receipt. Entire Step5 mixed-assembly/repetition acceptance and the broad CAD expression goal remain open.

Final owner freeze passed full CAD JS/declarations/types,41 hidden-line tests (27 existing plus14 new),7 sweep/binding tests and8 chain tests. All835 CAD source/test hashes matched across that owner run. Native projection capacity passed2/6 copies in camera/front/top/right/iso:maximum observed97.38/196.54ms, coefficient work8032/24096 and torus self-visibility work165612/178884. Each independent2-million-unit cap is shared across all input B-reps in one projection call. Capacity excludes PNG rendering; actual production CLI images were generated separately. These are measured observations, not universal timing promises. The final harness may reuse only these exact-source owner checks with manifest proof; fresh package, code-shape, Agent and Model compatibility checks are still required. Original regression/experiment/type-annotation failure logs remain preserved and separately classified.

## Current queue after chain commit `fc46d26dc`

The four-chain stage is committed. Its frozen-source result passed109 package tests,67 Model/Drawings tests,six exact Agent image comparisons and34 passing fresh check groups. The same six code-shape policy findings remained failures with zero new finding; informational totals were kept separate. Exact835-file CAD source proof qualified reuse of the current-stage41 hidden-line and7 sweep/binding tests plus CAD type/build/lint records. All prior required image bytes remained exact. This is recorded evidence for that commit, not a claim about new mixed inputs.

The next bounded stage is initially **not run**:

1. Evaluate the real qualified loft→rotate chain followed by an authored two-copy X linear-pattern at spacing30 targeting`r`. Independently qualify two closed genus0 bodies,volume5600,bounds and the measured face-name/current-ID contract. Native admission observed one output containingtwo bodies,and`L.top`/`L.top@1` names. The native Boolean rebuilds opaque IDs: prove deterministic current ID maps and stale pre-pattern ID refusal; do not claim old IDs persist. Record other names as actually produced. This covers one specific repetition variant only.
2. Combine that actual native output with a free Curve,a UV-trimmed Surface and a raw indexed Mesh in one public visibility scene. Keep camera position[340,-420,300],target[65,0,65],up[0,0,1],hidden lines off. Reuse existing adapters. Physical sheet/UV-window dimensions may change only to obtain a valid independently proved scene; report the final geometry rather than freezing an invalid proposal.
3. Prove item IDs,native face selection,foreground depth,window exposure,free-line visible/hidden intervals,unselected opacity and input preservation from actual native/projected geometry. Existing mixed adapter tests and the earlier four chain tests remain separate evidence. Render single900×700,four1000×1000 and small320×240 SVG/CPU PNG,with no labels.
4. After actual image acceptance and source freeze,run package types,all examples/new-test types,changed-file lint,inventory,build,all tests,packed Node/TypeScript imports,independent native/scene/image proofs and exact prior-case/default baselines. No core change is planned. Reuse prior CAD/Agent/Model checks only after exact owning-source verification; rerun affected compatibility if the core changes.

Evidence destination:`/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/mixed-chain`. Later eight-feature/gallery plans remain unrun and outside this implementation stage until its verified commit. A successful representative will not certify every pattern,parameter range or mixed arrangement. The broad CAD expression goal remains active.

The first actual mixed render exposed a generated repeated-vertex fill-polygon defect and did not complete. Preserve its full debug document and refusal logs. Native repetition proof and the observed three-visible/two-hidden free-line intervals are separate observations; they do not earn image acceptance. The geometry owner is diagnosing the generated output. No correction or source-reuse assumption is approved by this note. A production projection-core change requires fresh affected compatibility checks rather than the planned unchanged-core reuse.

Exact generated-fill provenance: the normalized ring was already`A,B,C,D,B`,with a nonzero`B,C,D`triangle and a reversible`B→A→B`spur. This is separate from the earlier world-rounding bowtie. The approved generated-output correction removes only exact adjacent/cyclic duplicates and exact`previous==next`spurs,charges existing work and preserves the represented nonzero fill region. No epsilon,hull generalization,manual validator relaxation or polygon drop is authorized. The derived free-line endpoint error bound is3.614e-8mm; the final test bound is1e-7mm. The provisional1e-6mm threshold is discarded. Fresh Agent/Model checks are required for the projection-core correction; unchanged CAD proof can still be reused only by exact source SHA.

Current mixed-stage acceptance: the actual camera, four-view and small PNGs passed review. The scene uses the real two-body patterned native result, an intervening free line, an opaque UV-trimmed sheet with a physical window and a separate raw mesh. Native mass/topology, actual name/current-ID maps, stale-ID refusal, window/line/fill opacity and source preservation passed bounded owner checks. The normalized spur correction retains the exact nonzero triangle and leaves manual input checks strict. All current native/scene entries are earned only for this representative. Freeze sources now; final package, packed consumer, Agent and Model results belong to the external receipt. CAD835 source proof may be reused only after matching all owning hashes. Other patterns, remaining feature/gallery candidates and general arrangements remain open.

## Current queue after mixed commit `a83584ffc`

The mixed stage is committed with119 package tests, fresh67 Model/Drawings tests and six exact Agent image comparisons. Same-source checks from its initial attempt were reused after two external harness corrections; production sources did not change. The actual mixed scene, exact nonzero spur triangle and old134 case/control images passed. CAD835 owning hashes matched the earlier kernel proof, so41 hidden-line/7 sweep tests and CAD build/type/lint records were referenced, not rerun. The six known code-shape findings and historical PDF golden failure stayed recorded failures.

The next eight variants are initially **not run**: mirror, scale, touching three-bore linear-pattern, linear-feature-pattern, rectangular-feature-pattern, offset-face, replace-face and the admitted bore-healing delete-face. Keep the exact documents from `examples/feature-inputs.ts`. The qualified operation must be an actual ID/kind member of the input and cached prefix snapshots. Record it separately from the final operation: the scale case qualifies`k:scale`, then ends with`r:rotate`.

Native oracles must prove material, topology, bounds, true bores/cut walls/support planes and input preservation before projection. Identity rules are operation-specific: report actual preserved IDs/support references or rebuilt current maps as measured. Do not transfer the previous two-copy pattern's behavior to the new touching three-copy case. The whole-native-output blue fill does not identify changed faces. Preserve stable invalid-input refusals and every actual final output.

Use the fixed camera `[340,-420,300]` toward `[65,0,65]`, Z up and hidden lines off. Execute the eight ordered native/image representatives, then freeze sources. Final checks cover package types, all examples/new tests, changed-file lint, inventory, build, all package tests, packed Node/TypeScript imports, independent native/image agreement and exact old baselines. Derive comparison counts from the saved output directory; do not guess them. Unchanged CAD/Agent/Model evidence may be reused only with owning-source proof. A projection-core change requires fresh Agent/Model checks.

Evidence destination: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/features`. Future standalone generator preparation remains source-selected and unrun. Do not implement it before this stage is committed. These eight bounded representatives will not complete all feature parameters, modes or the broad CAD expression goal.

Current eight-case acceptance: native8/8 owner proofs,10 geometry tests and17 routine projection/control tests passed. All48 actual SVG/PNG images matched the reviewed sequential outputs. Every case keeps its exact input, qualified member, final operation and per-case source-prefix identity map. The first five contexts rebuild face IDs; face edits/healing have their separately measured retention contracts. The scale case remains qualified at`k` and ends at`r`. Freeze sources now; final package/types/build/import/baseline results belong to the external receipt. No current kernel or projection-core source changed, so owning-source hashes determine compatibility reuse. Remaining modes, parameter ranges and the future standalone generator stage remain open.
