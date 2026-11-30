# @barocss/cad-projection

Project `@barocss/cad` geometry into one orthographic camera image. Export SVG vectors or CPU-rendered PNG bytes. No GPU, browser, DOM, canvas, React, CAD Model, or Studio is required.

The package calls the kernel's `projectBrepHiddenLines`. It does not implement another hidden-line projector. CAD Model reuses its standard view definitions, curve sampler, CPU stroke primitive, and PNG encoder. Dependencies flow from CAD Model to Projection to CAD.

## Use

```ts
import { projectGeometry, projectGeometryFourViews, renderSvg, renderPng } from '@barocss/cad-projection';
import { writeFile } from 'node:fs/promises';
import type { Brep, Curve, Surface } from '@barocss/cad';

async function exportGeometry(
  brep: Brep, curve: Curve, surface: Surface,
  positions: ArrayLike<number>, indices: ArrayLike<number> | null,
) {
  const items = [
    { id: 'solid', kind: 'brep', brep },
    { id: 'wire', kind: 'curve', curve },
    { id: 'sheet', kind: 'surface', surface },
    { id: 'triangles', kind: 'mesh', positions, indices, open: true },
  ] as const;
  const image = projectGeometry(items, {
    camera: { position: [320, -440, 280], target: [100, 0, 100], up: [0, 0, 1] },
  });
  await writeFile('part.svg', renderSvg(image));
  await writeFile('part.png', await renderPng(image)); // 500 × 500, visible edges
  await writeFile('part-hidden.png', await renderPng(image, { hiddenLines: true }));
  await writeFile('part-four.png', await renderPng(projectGeometryFourViews(items)));
  console.log(image.complete, image.coverage, image.diagnostics);
}
```

Run the independent two-hole plate example with Node 22.19.0 and the workspace's installed dependencies:

```sh
pnpm --filter @barocss/cad-projection example /tmp/cad-projection-example
```

The example runner bundles `examples/plate.ts` with the existing esbuild installation. It does not download dependencies or start a browser. The output directory defaults to `/tmp/cad-projection-example`. Generated evidence files belong outside the repository.

### Read a STEP file

```sh
pnpm --filter @barocss/cad-projection example:step-file /absolute/part.step /tmp/cad-projection-step-file
pnpm --filter @barocss/cad-projection example:step-file /absolute/part.step /tmp/cad-projection-step-file --fill '#dbeafe'
```

This example reads the file with the public `importStep` from `@barocss/cad` and passes the returned whole B-rep to `projectBreps`. It writes `step-camera.svg` and CPU `step-camera.png`: one 500 × 500 view, hidden lines off, camera `[340, -420, 300]`, target `[65, 0, 65]`, up `[0, 0, 1]`, and quality 12. Fill is optional. The output directory defaults to `/tmp/cad-projection-step-file`. Use an absolute input path with the workspace runner. Parser and projection errors propagate; the example does not replace unsupported input or select one body from the imported B-rep. No browser or GPU is required.

This file-input example is separate from the complete original STEP conformance tests; running it does not replace their direct imports, roundtrips, downstream operations or refusal checks.

Run `pnpm --filter @barocss/cad-projection test step-public step-source-control` to repeat the complete original STEP callback and its 17 live result batches. The tests retain the original assertions, both awaited fixture imports, 62 native calls and every snapshot output. They check single/four/small SVG and CPU PNG output, selected fills, dimensions and sparse through-hole image points. `test:consumer` repeats these checks with compiled package exports and source files removed, then runs the packed file example from a fresh original producer string. These are bounded checks; general curve accuracy and all STEP input families remain unqualified. Mesh-derived silhouette faceting is tracked in [#820](https://github.com/barocss/cad/issues/820).

### Repeat the original sweep case

Run `pnpm --filter @barocss/cad-projection test sweep-public sweep-source-control` to repeat the complete first callback from `barocss-cad/test/sweep-solid.test.mjs`. The test retains its original circle and quarter-turn path, all live outputs, the 1% volume criterion and bounding-box assertions. It renders single, four-view and small SVG/CPU PNG images with the camera above, hidden lines off and selected blue fill. Two fixed FRONT points check material and empty space in raw fills and PNG pixels. `test:consumer` repeats this case against compiled package exports with source files removed.

This default sweep produces a faceted native B-rep. The projector retains that geometry; it does not replace it with a smooth torus. These bounded tests do not qualify every sweep mode, continuous contour accuracy or the whole image.

### Repeat both exact sweep owners

Run `pnpm --filter @barocss/cad-projection test exact-sweep-public exact-sweep-source-control` to repeat both complete original exact sweep owners. The arc owner has 14 callbacks and 40 returned snapshots; the straight owner has four callbacks and 11 snapshots. All original assertions, expected refusals and every live snapshot output remain intact. The tests produce 102 single/four-view projections and 306 single/four/small SVG/CPU PNG renders, with the camera above, quality 12, hidden lines off and selected blue fill.

The portable tests check 36 source-fixed material/void pairs in selected TOP or FRONT four-view cells. They use JavaScript numbers, raw fill membership and decoded PNG RGB values. They do not check PNG CRCs, exact rational arithmetic, explicit stroke/boundary ambiguity or whole-own-value parity. A separate saved V5 audit passed 36 pairs / 72 rays with stronger saved-data checks. The other 15 snapshot occurrences retain original native criteria and image inventory only. This does not qualify all contours, bore-mouth visibility or the whole image.

Focused public tests (2/2), source controls (7/7) and strict conformance types have passed at this checkpoint. Full Projection tests (256/256), library types/build and coverage checks have passed. The packed source-removed Node/strict ES2022/no-DOM consumer also passed both complete owners, all 51 snapshots and 36 bounded pairs; existing smoke, STEP and default-sweep checks remain included. These are additional exact-mode cases. The default omitted-mode sweep remains the original faceted 3103-face B-rep; quality 12 does not replace it with an analytic surface. General contour qualification remains open in [#820](https://github.com/barocss/cad/issues/820). Primary feature/export statuses are unchanged.

### Repeat the complete Band owner

Run `pnpm --filter @barocss/cad-projection test band-public band-owner-control band-rewrite-control exact-sweep-source-control` to repeat all 19 original callbacks from `barocss-cad/test/band-surface.test.mjs`. The native inputs, assertions and expected refusals remain unchanged. The test retains all 80 producer attempts: `evaluateCadPart` returns 39 times and throws 21 times; `bandSurface` returns 14 times and throws six times. All 53 returned groups and 122 B-rep occurrences are retained, including setup outputs and repeated references. Nine original report calls are retained separately; four high-frequency query APIs retain counters and thrown references, without a full query argument/result trace.

Every returned group uses its actual B-reps for single/four-view projections and single/four/small SVG/CPU PNG renders: 106 projections and 318 renders with the camera above, quality 12, hidden lines off and all group bodies selected for blue fill. Six distinct first-group TOP points check JavaScript Number raw-fill membership and aggregate PNG RGB only. They do not prove pixel ownership, four-pixel clearance, exact Fraction geometry, exact circles, seams, complete contours or the whole image.

The following conformance checkpoint predates the post-image certificate below; its pipeline pass and then-unresolved quality notes remain historical.

Fresh focused public (1/1), source controls (28/28, including seven existing Exact controls) and strict conformance types have passed. Full Projection tests (278/278), library types/build and coverage checks have passed. The packed source-removed Node/strict ES2022/no-DOM consumer also passed all 53 groups, 122 B-rep occurrences, 106 raw documents, 318 assets and six weak CI points while retaining smoke, STEP, default Sweep and exact Sweep checks. Saved attribution links the short stroke in group018 to the upper cylinder bottom rim `k.bottom|k.side0#1`; its occlusion correctness remains unresolved. Group050 retains the original backtracking chain, native rulings and sampled silhouettes; general surface/contour correctness remains unqualified. These observations establish neither a core defect nor an image-quality pass. The stronger historical Band physical verifier remains held: three first-case default reports are missing. The original strict Band report and other original reports are retained; no query is added or result fabricated to fill that gap. Feature/export statuses remain unchanged. General contour qualification remains open in [#820](https://github.com/barocss/cad/issues/820).

#### Confirmed Band occlusion quality failure

The selected original six-feature Band case is now `recorded-failure`: callback 6/group 18 from `barocss-cad/test/band-surface.test.mjs`, with all three actual outputs `f`, `k` and `band` retained. The native input is admitted; this is a bounded drawing-quality failure, not an unsupported input or refusal. [#861](https://github.com/barocss/cad/issues/861) records an upper-cylinder bottom-rim arc marked visible despite a nearer opaque native Band face.

A later saved-coefficient proof passed 17 controls. It certifies a front-facing hit more than 0.495 mm nearer for one original NURBS edge point at parameter 5/16 and for a distinct nearby emitted ellipse point, each on its own unchanged viewing ray. Exact Fraction/Bernstein bounds cover a 1e-8 mm XY neighborhood, not the whole visible interval. No mesh/probe cause, fresh upstream-main reproduction, regression, general exact-HLR contract or whole-image pass is established. Group 050 remains unqualified, and the separate legacy verifier still lacks three first-case default reports. No runtime fix is claimed.

Current primary counts are 40 current-pass, 28 not-run, six historical-only, three recorded-pass and one recorded-failure (78 total). The other 77 feature rows, 748 runtime exports and 16 families are unchanged. Earlier pipeline/weak-CI passes remain valid within their recorded scope; they do not override this later bounded counterexample.

### Repeat the complete Part Model owner

Run `pnpm --filter @barocss/cad-projection test part-model-public part-model-owner-control` to repeat the whole original `barocss-cad/test/part-model.test.mjs`. Its 42 direct registrations and two registration loops queue all 47 callbacks. Original assertions, reports, expected refusals and inputs remain unchanged, including the complete 120-hole chain and its initial, unchanged, last-hole-edited and plate-edited states.

The fresh live capture retained 261 returned groups: 250 model snapshots and 11 original outward tessellations, with 259 B-rep occurrences and two genuine empty model groups. Every model output and mesh is retained. Empty outputs use explicit Scene empty items/reasons; mesh groups use their actual arrays with `open:false`. The original tessellations retain quality 8 (including its default); they are not counts of internal mass tessellation. Rendering uses the camera above, quality 12, hidden lines off and selected fills: 522 returned/saved/validated documents and 1566 returned/saved/validated SVG/CPU PNG assets. The 20 original exchange results comprise 19 CAD strings and one binary STL saved from its exact byte-offset/length view, without added parse/reimport calls.

Root's 17 pure controls and strict conformance declarations/tests (`skipLibCheck:false`) passed. This live run used one publication-shaped CAD/Projection stage; it is not a fresh packed-consumer run.

Fresh full Projection tests (296/296), library types/build and coverage have passed with source-after exact and unchanged production443/dist886 bytes. The fresh source-removed packed Node/strict ES2022/no-DOM consumer also passed all 47 callbacks and 261 groups. Its 1566 SVG/PNG assets match the live capture bytes; all 522 diagnostic raw JSON documents parse, and the binary STL bytes match.

Historical scope: the following paragraph records the complete-owner checkpoint before the later saved-point run below.

These are pipeline and artifact checks, not geometry proof. No sparse CI points, physical or whole-image qualification follows. The separate ten-point source proposal has not run and is not CI.

Group 042 (the original circle-square-circle Loft) has an unresolved visual follow-up: two selected raw HLR endpoint separations, also present in SVG, measure about 7.944567 px and 7.552291 px. These are not minimum gaps over all strokes or proof that native curves should meet. The selected original Loft `checkBrep` report is default-mode; other original strict checks retain their own scope. See the [#820 follow-up](https://github.com/barocss/cad/issues/820#issuecomment-7262927220). No cause or whole-image pass is established.

Standalone translate and other retained intermediate/circular-pattern/separate cases receive no primary promotion. Existing feature/export counts and the [#861](https://github.com/barocss/cad/issues/861) Band failure remain unchanged.

#### Later saved-point supplement (external)

A later saved-only run bound four whole original documents by callback/API (groups 8,10,152,153), matched the complete same-ID B-rep graphs in both actual single/four requests, and bound the raw TOP/SVG/PNG data. Fifteen fake-only controls passed. All ten raw-fill checks passed; nine qualified aggregate 8-bit RGB points passed. The exterior point is `RAW_ONLY_OUTSIDE_TOP_VIEWPORT`: no pixel was read, so this is not ten RGB passes.

This is weak JavaScript Number aggregate evidence outside CI. The helper's `sparseCIImplemented:false` remains unchanged. It adds no CAD/native/projection/render calls or model replay and does not qualify individual operations, exact arithmetic, stroke clearance, pixel ownership, physical geometry or the whole image. Existing primary statuses, Band #861 and Loft 042 remain unchanged.

The external source and inputs are recorded in the `6a4388feb-part-model-saved-point-supplement` evidence archive. From the frozen test-source directory, run `node --test controls.mjs`, then `node supplement.mjs /absolute/new/report.json PACKET_SHA256` against its pinned saved inputs. This is external test-source usage, not a new public API option.

### Repeat the complete Sew and Shell-walls owners

Run `pnpm --filter @barocss/cad-projection test sew-shell-public sew-shell-control` to repeat the whole original `barocss-cad/test/sew-solid.test.mjs` (five callbacks) and `part-shell-walls.test.mjs` (three callbacks). Original inputs, reports, assertions, expected refusals and every returned output remain intact. The Sew gap 0.5/tolerance 0.6 and roof dz 0.02/tolerance 0.021 are preserved, without repair or tighter geometry substituted for them.

Fresh live runs used a separate Node process for each complete unit, sharing the same immutable publication-shaped CAD/Projection stage. Sew produced ten groups (eight models and two actual `importStep` B-reps); Shell-walls produced 15 model groups. The 25 B-rep occurrences were retained; all 50 raw documents and 150 SVG/CPU PNG assets were returned/saved/validated, with the camera above, quality 12, hidden lines off and selected blue fills. The two original returned STEP texts and five saved CAD strings were saved before caller checks, without added parse/reimport. Both expected Sew STEP-export throws remain recorded.

Root passed 15 pure controls and strict conformance declarations/tests. Native before/after own-data parity and source/asset guards passed separately for each process. The saved audit verified 75 PNGs, 75 SVGs and 112 wire records; it did not parse every wire JSON and provides no geometry proof. Fresh full Projection tests (313/313), library types/build and coverage passed with source-after exact and unchanged runtime/dist bytes. The fresh source-removed packed Node/strict ES2022/no-DOM consumer also passed both complete units. All 150 new SVG/PNG files match the accepted live bytes and all 50 diagnostic raw JSON documents are complete. Five CAD strings are byte-exact; the two STEP texts differ only in their `FILE_NAME` ISO timestamp spans between processes, with all other bytes equal. Original files are retained without normalization or replay. No sparse CI, physical or whole-image qualification or primary status promotion is made. Loft 042/#820 and Band #861 remain unresolved in their recorded scope.

### Repeat the complete Mesh4 owner

Run `pnpm --filter @barocss/cad-projection test mesh4-public mesh4-control` to repeat the complete original `barocss-cad/test/mesh-brep.test.mjs` and all four callbacks. The awaited original binding, helpers, inputs, reports, assertions and expected refusals remain intact. Actual direct B-reps, ordered model outputs, indexed OBJ arrays and STL triangle soups retain their original references; the observer adds no native query, import replay or repair.

The fresh live publication-shaped CAD/Projection stage measured eleven groups: one model, four direct B-reps, four indexed OBJ meshes and two STL soups. All five B-rep occurrences, 22 raw documents and 66 SVG/CPU PNG assets were retained. The measured 28 imported calls comprise 27 retained call rows plus one counter-only selector; nine report rows and both original exchanges remain recorded. The STL exchange preserves its selected byte view and the STEP exchange preserves its original text. One original awaited binding is retained. Native before/after own-data parity and source/asset guards passed. These checks use the fixed camera above, q12, blue fills and hidden lines off.

Root 18 fake controls and strict conformance declarations/tests passed. A separate saved audit verified 33 PNGs, 33 SVGs and 50 wire records; it did not parse every wire JSON or establish geometry. Fresh full Projection 332/332, library types/build and coverage passed with source-after exact and all 1329 runtime/dist bytes unchanged. The first full run retained its 331/332 result: the bundled test namespace used generated getters where the unchanged awaited-binding observer required own-data function bindings. A test-only bridge now supplies the same eleven actual function references as data bindings within the same graph; focused public/strict checks and the fresh full run passed. Native geometry, input data and shared observation rules were not changed. The fresh source-removed packed Node/strict ES2022/no-DOM consumer passed the whole owner and all eleven groups, 22 documents and 66 assets, with source-after exact and unchanged runtime/dist bytes. All 66 new SVG/PNG assets are byte-exact to accepted live output; all 22 diagnostic raw JSON documents are complete and the selected binary STL view is byte-exact. The new STEP text differs only in its original FILE_NAME timestamp span between processes, with all other bytes equal. Original files remain unaltered. All 2472 prior SVG/PNG files are byte-exact; 3171 of 3174 prior files match exactly. The exceptions are the STEP file-caller receipt's fresh input/directory paths and two Sew STEP FILE_NAME timestamps, with complete prefixes/suffixes equal. This is artifact integrity, not geometric qualification.

A later external saved-only supplement passed 22 fake controls and three source-bound cases: the original OBJ box, frame and drilled model. All six raw TOP fill rows passed; five admitted RGB points passed and the exterior point remained RAW_ONLY_OUTSIDE_TOP_VIEWPORT, with no pixel read. allSixRGBQualified is false. Both actual single/four request geometry graphs and raw TOP/SVG viewport/PNG bindings are checked under the same global IDs. Source/input-after is exact, with no new CAD/native/query/projection/render calls or replay. This is weak Number aggregate fill/RGB evidence outside CI, without exact arithmetic, stroke clearance, pixel ownership, physical, whole-image or primary qualification. Existing helpers retain sparseCIImplemented:false. No sparse CI, physical, whole-image or primary status promotion is made. SubD14 and Facet9 remain separate native-only baselines, without 2D qualification here. Band #861 and Loft 042/#820 retain their recorded unresolved scopes.

### Repeat the complete Facet9 owner

Run `pnpm --filter @barocss/cad-projection test facet9-public facet9-control` to repeat the complete original `barocss-cad/test/facet-brep.test.mjs` and all nine callbacks. All late helpers, original 6240/25280-triangle inputs, caps, tolerances, expected refusals and the complete 2000-iteration classifier loop remain unchanged. The two actual CAD constant bindings and actual CadPartError class are retained. Ordered B-rep arrays keep every returned element and repeated reference; facetPieces remains a complete report, not a geometry producer.

The later fresh live publication-shaped CAD/Projection stage passed all nine callbacks and 36 measured groups: eight models, sixteen direct B-reps, one two-B-rep array, nine indexed OBJ meshes and two actual outward tessellations. It retained ten model outputs and 28 B-rep occurrences. All 72 raw documents and 216 SVG/CPU PNG assets returned, saved and validated with the fixed camera above, q12, selected blue fills and hidden lines off. There were 42 producer attempts, 2020 retained calls including 1976 reports, and seven counter-only selector invocations: 2027 original imported invocations in total. Both original exchange texts were saved before caller checks. No native query, reparse, repair or reduced model was added.

Root 26 fake controls and strict conformance declarations/tests passed. Native before/after own-data parity and source/inventory guards passed. A separate saved audit verified 108 PNGs, 108 SVGs and 150 wire records; it did not parse every wire JSON or establish geometry. Fresh focused public 1/1 and strict all-conformance declarations/tests passed; that focused test does not create a durable native basis, which remains separate in the accepted live capture. Fresh full Projection 359/359, library types/build and coverage passed with source-after exact and all 1329 runtime/dist bytes unchanged. The fresh source-removed packed Node/strict ES2022/no-DOM consumer passed the whole original owner and all 36 groups, 72 documents and 216 assets, with source-after exact and unchanged production443/dist886 bytes. All 216 new SVG/PNG assets match accepted live bytes, all 72 diagnostic raw JSON documents are complete, and the original saveCadPart text is byte-exact. The new STEP text differs only in its original FILE_NAME timestamp bytes [88,107], with full prefixes/suffixes equal. Original files remain unaltered, without normalization or replay. All prior 2538 SVG/PNG files also remain byte-exact; only four declared path/timestamp metadata exceptions occur among the 3266 prior files compared.

Selected sphere outline runs are marked hidden in the saved raw HLR and are omitted with hidden lines off. Native visibility correctness and its cause remain unresolved; this pipeline result does not qualify sphere quality. No sparse CI, physical, whole-image or primary status promotion follows. The earlier Mesh4 checkpoint's Facet9 native-only statement is historical; this later checkpoint adds the live pipeline evidence above. SubD14 remains separate. Band #861 and Loft 042/#820 retain their recorded unresolved scopes.

A later saved diagnostic records selected raw hidden two-point silhouette connectors and numerical visible-polyline/SVG parity in [#862](https://github.com/barocss/cad/issues/862). It does not prove incorrect native occlusion, a shared cause or an algorithmic cause. Sphere visibility correctness and general outline quality remain unresolved; no primary status changes. Durable diagnostic record: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/7be07c4c6-facet9-sphere-outline-diagnostic`.

## API

- `projectGeometry(items, options?)` projects a mixed scene and returns `{ views, diagnostics, notes, coverage, complete, partial }`.
- `projectGeometryFourViews(items, options?)` explicitly requests four standard views of a mixed scene.
- `projectDirectGeometry(data, options?)` resolves structural Direct sources/objects and projects them. `projectModel(model, options?)` accepts a compiled native geometry Model.
- `projectionGeometryFromDirect(data)` and `projectionGeometryFromModel(model)` return tagged inputs for combining with other geometry.
- `projectBreps(breps, options?)` projects one view and returns `{ views, diagnostics, notes }`. Each view contains the unchanged kernel `BrepProjection`, including persistent edge names, hidden/visible pieces, and analytic circle provenance. No B-rep is changed.
- `projectFourViews(breps, options?)` explicitly projects front, top, right, and isometric views. Its options omit `view` and `camera`.
- `renderSvg(document, options?)` returns a standalone SVG string.
- `renderPng(document, options?)` returns `Promise<Uint8Array>` containing an RGB PNG on a white background.

Projection options: `camera` accepts a `ProjectionCamera` with `position`, `target`, and `up` vectors. All three are required. Viewing direction is `position - target`; `up` sets roll. The camera is orthographic. The renderer auto-fits model bounds, so camera distance does not set zoom and target translation does not provide pan. There is no perspective camera. Position and target must differ; up must be nonzero and must not be parallel to the viewing direction.

Alternatively, `view` is `front`, `top`, `right`, `iso`, or `{ toward, up }`. `toward` points from the model to the viewer. Do not combine `camera` and `view`. Omit both for a single isometric view. `orientation` selects the standard front side (`y-`, `x+`, `y+`, or `x-`) and its related standard views; a custom camera supplies its own direction. Kernel options `tangentEdges` and `segmentsPerQuarter` pass through. The B-rep convenience functions also accept kernel `prefixes`. Mixed-scene functions assign prefixes from item IDs and reject external `prefixes` or `curves` overrides.

`faceGuides: true` adds light, illustrative logical-face guides on native SubD B-reps and genuine native tangent joins on other B-reps. It defaults to false on all projection routes. SubD guides follow boundaries between dominant outward-normal regions on the actual tessellation; their directions come from coefficient-planar native SubD spans, including rigidly placed outputs. This mode requires sufficient three-dimensional opposing directions. Fully curved, poorly constrained, raw, or arbitrarily merged surfaces can have no inferred SubD guides. Ordinary representation projection is unchanged.

Additional curves carry `faceGuide: true` and `guideSource`. The source is either `{ kind: 'native-tangent-join', bodyIndex }` for an existing native join, or `{ kind: 'normal-region-guide', bodyIndex, face, directions, sampling: 'tessellation' }` for a sampled guide on the referenced native face. These guides are illustrative and must not be used as physical CAD edges or measurement references. Same-face parameter seams, coplanar subdivisions, provably identical analytic-cylinder splits, and mesh facet triangulation remain suppressed. `tangentEdges` retains its existing meaning and `tangent: true` metadata. Visible guides use a 0.9-pixel gray stroke (`#6f7580`) beneath the 1.6-pixel dark outline in both SVG and PNG. `bodyIndex` identifies the kernel's input B-rep entry. Hidden guide pieces obey `hiddenLines` at rendering time.

`faceGuideStyle` is a render option. Its default, `'illustration'`, keeps short Y-junction strokes and outline-end hints while omitting the middle of visible logical guide chains. It selects normal-region pairs only when both source directions face the camera, groups chains by body and direction pair, and clips strokes within the original visible fragments. It creates no connecting stroke across an occluded gap. Genuine native tangent joins retain their complete visible curves. Use `'continuous'` to inspect the complete visible guide field. Both SVG and PNG use the same stroke plan, a thin gray pen, and round guide caps. Projection data and ordinary outlines remain whole. With `faceGuides` off, either style preserves the original output.

Render options: `width`, `height`, `padding` (28 pixels by default), and `hiddenLines` (false by default). Pass `{ hiddenLines: true }` to include dashed hidden edges in SVG or PNG. Projection data always retains hidden pieces. `projectGeometry` and `projectBreps` default to one 500 × 500 image. The explicit `projectFourViews` output defaults to 1000 × 1000 pixels: front at top left, top at top right, right at bottom left, and isometric at bottom right. Each cell fits its own bounds. This is an inspection layout, not an aligned drawing sheet at a shared engineering scale. Valid dimensions are positive integers up to 8192 per side and 32 million pixels total. Padding must leave a positive cell area.

Visible edges use solid dark strokes. When enabled, hidden edges use thin gray strokes with 4-pixel dashes and gaps. Duplicate pieces marked `ink: false` by the kernel are retained in projection data and omitted from output. Public images contain no view captions, face numbers, or face legend. Existing Agent outputs retain their face numbers, fill, legend, and layout through CAD Model's renderer.

Low-level exports include `viewsFor`, `VIEWS`, `VIEW_IDS`, `ORIENTATIONS`, `curvePoints`, `curveSvg`, `rasterSegment`, and `encodePng`. `@barocss/cad-projection/compression` supplies shared CRC-32 and deflate helpers. Most mixed-scene callers need only `projectGeometry`, `renderSvg`, and `renderPng`.

## Input coverage

All application representation families have explicit input routes. Inputs use millimetres and retain item IDs:

| Input | Route | Fidelity |
| --- | --- | --- |
| Native solid, sheet, or facet B-rep | `{ id, kind: 'brep', brep }` or `projectBreps` | Existing kernel hidden-line projection |
| Native NURBS Curve | `{ id, kind: 'curve', curve, interval? }` | Recognized lines/circular arcs stay analytic; other curves are sampled |
| Native NURBS Surface | `{ id, kind: 'surface', surface, trims? }` | Native boundary or sampled open-sheet adapter, with explicit diagnostics |
| UV-trimmed surface | `trims: [{ uv: [[u,v], ...], keep: 'inside' or 'outside' }]` | UV loops use the surface's actual parameter domain; retained regions share the kernel's occlusion path |
| Indexed triangle mesh | `{ id, kind: 'mesh', positions, indices, open: true }` | Triangle/facet geometry; approximation diagnostics retained |
| Triangle soup | Same mesh item with `indices: null` | Each nine position numbers supplies one triangle |
| Compiled native geometry Model | `projectModel(model)` or `projectionGeometryFromModel` | Each Curve/Surface becomes a named scene item |
| Structural Direct data | `projectDirectGeometry({ sources, objects })` | Visible authored sources compile through the kernel; object IDs and UV trims are preserved |

Mesh arrays accept numeric `ArrayLike` data, including typed arrays. A `FacetPatch` or tessellation packet can supply its `positions` and `indices` to a mesh item. Decode OBJ with the kernel's `readObj(text)` and pass its arrays; decode STL with `readStl(bytes)` and pass the returned positions with `indices: null`. This package does not add file parsers.

Native facet normalization may weld vertices within `1e-12` mm. The adapter checks for omitted nonzero triangles and uses explicit triangle-sheet fallback or failure when needed. This is not a byte-for-byte preservation claim for normalized mesh coordinates; the original input arrays remain unchanged.

`interval: [t0, t1]` uses a Curve's native parameter domain. Surface/mesh occluders and free curves enter the same kernel visibility computation as native bodies. A rear curve can show through a real trimmed opening; an overlaid display trace is not used as a substitute for occlusion. Surface and mesh adapters retain their sampled/facet limitations through diagnostics.

Native outputs from primitives, gears, springs, SubD, sweeps, lofts, Boolean operations, fillets, and placed assemblies use the B-rep route. Accepting every representation family does not guarantee that every geometry or parameter combination is valid or will tessellate successfully. Invalid, degenerate, or unsupported geometry is reported, not silently replaced or omitted.

### Coverage and failures

Every mixed-scene item has a unique nonempty `id`. Output edge namespaces use `encodeURIComponent(id) + '/'`. `coverage` contains one receipt per item, with `status: 'projected' | 'empty' | 'failed'`, any reason, adapter diagnostics, and per-view edge/visible/hidden counts. A valid edge-on curve can be `projected` with `pointLike: true`; a visible projected point is rendered as a round dot. Fully occluded geometry retains hidden metadata even when hidden-line rendering is disabled.

Set `hidden: true` on an item, or use `{ id, kind: 'hidden' }`, for a deliberately skipped input. The receipt has `status: 'empty'`, `skipped: true`, and a reason. Hidden Direct references are skipped before source compilation, so they need not resolve to visible geometry. A surface deliberately trimmed away is also `empty`, with its own reason. Neither case is reported as a projected object.

`strict` defaults to true. Failed adaptation or unexpected missing output throws `ProjectionSceneError` with `coverage` and an incomplete `document`. For exploration, `{ strict: false }` returns `complete: false, partial: true` and the same failure receipts. Inspect these flags before treating an image as a complete scene. Invalid camera/identity/options remain caller errors. Direct/Model conversion errors throw `ProjectionSourceError` atomically before scene projection, even with `strict: false`; its issues identify the affected object. Conversion does not silently return a subset.

Scene sampling controls are `chordTolerance` (positive millimetres) and `surfaceSegments` (integer from 2 to 128). These control sampling effort; they do not certify global geometric or visibility tolerance.

Adapter work is bounded. `surfaceSegments` defaults to 24. Surface trims permit up to 64 loops, 512 points per loop, and 1024 total segments; UV slab construction permits 8192 columns and 200000 triangles. Raw meshes permit 1 million vertices and 200000 triangles; the independent triangle-sheet fallback permits 20000 triangles. Generic raw curves permit 16384 adaptive sample points and depth 16. Independent-curve visibility permits 2 million triangle checks and 131072 crossing events. Exceeding a budget is an explicit failure, with no successful partial omission. Native Curve and Surface validation limits still apply; these adapters do not enlarge the kernel's admitted geometry profiles.

Independent curves use crossing/depth events against the shared triangle occluders to retain narrow visible or hidden intervals, including small off-grid UV openings. This avoids losing an interval solely because it is narrower than the ordinary visibility sample spacing. Occluder geometry and nonanalytic curves still have their stated sampling limits.

```ts
import { projectDirectGeometry, projectionGeometryFromModel, projectGeometry } from '@barocss/cad-projection';

// Direct data has sources: Record<string,string> and objects with id/source/geometry,
// optional hidden, and optional UV trims. No CAD Model or Studio import is needed.
const image = projectDirectGeometry(directData, { camera });
const combined = projectGeometry([
  ...projectionGeometryFromModel(compiledModel),
  { id: 'part', kind: 'brep', brep },
], { camera });
```

## Accuracy and limits

SVG preserves the kernel's lines and analytic projected circular arcs as vectors. Arcs use their full affine basis `center + u cos(t) + v sin(t)`. This supports non-orthogonal ellipse axes, reflection, full circles, and clipped parameter intervals without fitting a replacement circle or connecting trim endpoints with a chord. Singular edge-on arcs include interior line extrema. Arc path intervals are split into spans no larger than half a turn. Public curve render helpers refuse nonfinite values, coordinates or angles above magnitude 1e12, and sweeps above 10000π radians. SVG uses JavaScript number precision. It does not claim exact rational arithmetic or directed source-edge traversal.

The native B-rep must carry a representation that the kernel recognizes as circular. Other curves, including unsupported circular representations and general NURBS, can be returned as sampled polylines. Each such edge produces `POLYLINE_APPROXIMATION` in `diagnostics`. General silhouettes can also derive from tessellation, even when simplified to a straight segment. See `notes` for the general fidelity boundary.

The shared native circle recognizer also accepts a common positive global weight scale when the complete quadratic spans and original poles satisfy its circle checks ([#772](https://github.com/barocss/cad/issues/772)). It keeps original coefficients and native parameter intervals; unequal-endpoint reparameterizations and higher-degree circle representations are not covered by that recognition path.

Independent free curves use positive rational Bezier span hulls and weight-balanced subdivision to retain bends under compressed native parameterization ([#773](https://github.com/barocss/cad/issues/773)). The sampler keeps original native parameters and evaluates output points from the original Curve. It supports the native degree 1–5 profile, includes knot/trim boundaries, and refuses unresolved arithmetic or resource exhaustion atomically. Its hull and rounding guard are display estimates; `POLYLINE_APPROXIMATION` still applies and does not certify a global error bound. The separate public native adaptive-sampling APIs retain their existing degree 1–3 contracts.

The original geometric-progression native quadratic cap in [#774](https://github.com/barocss/cad/issues/774) is covered by narrow owning balanced native sampling/checker and mass corrections. Original weights, coefficients and native parameters stay intact; the fixed ordinary/compressed, thin, cubic, proper-placement and native-clipped controls pass, while genuine slivers still reject. The exact blind-drill regular half-cone TOP seam from [#775](https://github.com/barocss/cad/issues/775) also passes its four option modes and fixed positive/negative image witnesses. These are bounded original cases, not general native-NURBS or cone guarantees.

The original legal non-geometric-progression case in [#776](https://github.com/barocss/cad/issues/776), weights `[2e-6,1,1e6]`, now passes strict native checks and preserves its fixed native peak in raw/SVG/CPU under the exact owning D2246 correction. Its earlier false-sliver/display-loss evidence is retained. At the prior checkpoint, two additional provided-operation representations failed as documented in [#777](https://github.com/barocss/cad/issues/777). Their later D2250/D2251 bounded native-consumer checks pass with finite recorded errors as detailed below; zero error and whole-representation qualification are not implied. Native representation admission and exact SVG arcs do not establish complete geometric fidelity.

Visibility uses the kernel's tessellated faces, sampled curve probes, and tolerance policy. Exact SVG arc geometry does not make visibility boundaries exact. Increase `segmentsPerQuarter` when suitable; this does not certify a geometric tolerance. PNG rasterizes strokes on the CPU and uses the existing Agent curve sampler (64 steps per turn, at least four per arc). PNG pixels are not an exact curve representation. Optional selected-area fills use visible tessellation polygons. Fill boundaries have tessellation accuracy; they are not analytic surface trims. Stroke geometry retains the arc behavior described above.

Native B-rep visibility also merges short visible or hidden runs. The kernel measures a run from its projected endpoints and midpoint and compares that length with `0.002 * size`, where `size` is the 3D scene-bound diagonal used by the projection call. A small physically visible interval can therefore be omitted. This policy stays active with `hiddenLines: false`; that render option controls hidden strokes. Independent curves use a zero minimum-run length together with their separate event and sampling limits. This drawing simplification preserves the existing geometry tolerances and leaves visibility approximate.

Selected fill polygons use the exact sign of their represented binary64 area when floating arithmetic cannot determine that sign safely. Tiny nonzero polygons remain present. This improves winding and validation consistency; fill boundaries still come from tessellated geometry. If an exactly certified convex normalized source becomes a zero-signed-area but noncollinear ring only through rounded world mapping, internal output normalization may form a convex envelope from the same represented vertices. It adds no coordinate or tolerance margin. Truly collinear output can be omitted; an uncertified nonconvex source fails. Manual self-crossing polygon inputs retain strict rejection. This roundoff-envelope correction does not promise identical old SVG fill regions.

For an approximate native polyline edge bound to one plane and one general curved incident face, visibility can use a point on that curved surface when the displacement stays within the native edge's declared tolerance and agrees with the partner plane. The drawn polyline remains unchanged and sampled. All incident and foreign occluders remain active. This per-view boundary-probe path has a 16-million charged-work limit, including bounded seed-grid/query/refinement work, and fails explicitly when that limit is exceeded. It is separate from independent-curve and fill-work budgets. The probe does not certify exact global visibility or a manufacturing tolerance.


Empty input, invalid view directions, invalid output dimensions, and kernel failures throw errors. They do not produce a successful blank result. Unsupported geometry is subject to the kernel's own refusal or sampled-output behavior. This package does not create sections or repair geometry.

## Workspace checks

Use the existing Node 22.19.0 installation and installed dependencies. Build the kernel first. Run heavy checks through the workspace gate, one at a time:

```sh
pnpm --filter @barocss/cad-projection type-check
pnpm --filter @barocss/cad-projection build:library
pnpm --filter @barocss/cad-projection test
pnpm --filter @barocss/cad-projection test:consumer
```

The build writes package-only JavaScript and declarations into `dist`, using the kernel's built declarations. Packaged exports use `dist` and work in Node without a TypeScript loader. Workspace source exports follow the other CAD packages. Tests cover a native two-hole plate, all four views, analytic circles, hidden walls, actual PNG dash gaps, output sizes, clipped/reflected/full-turn SVG arcs, and edge-on extrema.

## Articulated robot fixture

`examples/robot-fixture.ts` exports the pure `buildRobot(pose)` builder. It creates 21 native B-rep components: a mounting plate with four bores, pedestal, support column, shoulder and elbow shafts and round housings, paired shaped links with pivot and lightening holes, wrist bearings and coupler, tool flange, gripper, and two jaws. The `home`, `reach`, and `folded` poses apply rigid transforms to the same component shapes. Part prefixes retain component identity in projected edge names.

This is a hand-posed visual assembly for projection tests. It does not certify robot kinematics, joint travel, collisions, loading, or dynamics. Shaft, housing, and support contacts are mechanical assembly details. The links use separate depth planes to avoid placing both link plates in the same solid space.

Run with the installed workspace dependencies and existing gate:

```sh
pnpm --filter @barocss/cad-projection test:robot
pnpm --filter @barocss/cad-projection example:robot /tmp/cad-projection-robot
```

The example writes one custom-camera SVG and PNG per pose (`robot-<pose>-camera.*`, 500 × 500). It also writes explicit four-view SVG and PNG files (`robot-<pose>-four.*`, 1000 × 1000). Each output has a separate `-hidden` comparison that enables hidden lines. It writes `robot-summary.json` with component names, view bounds, visible/hidden piece counts, fidelity notes, and approximation diagnostics. It uses Node only. Tests check distinct poses, deterministic repeats, input-order equivalence with matching prefixes, native input preservation, analytic arcs, hidden ink, output dimensions, and occlusion between components. There is no timing acceptance threshold. Select other test files with `pnpm --filter @barocss/cad-projection test projection`.

## Mixed-representation example

```sh
pnpm --filter @barocss/cad-projection test:representations
pnpm --filter @barocss/cad-projection example:mixed /tmp/cad-projection-mixed
```

The example combines a native bored solid, a free line behind a UV-trimmed sheet, a trimmed analytic circular arc, a sampled cubic curve, an indexed mesh, and a deliberately hidden item. It writes single-camera and explicit-four-view SVG/PNG pairs, optional-hidden comparisons, and item-level coverage outside the repository. Tests check numerical visibility inside/outside the trimmed opening, retained circular trim endpoints, pointlike projections, strict/report failure handling, and deliberate empty/hidden receipts.

## Attached robot with hollow cable tubes and SubD housing

```sh
pnpm --filter @barocss/cad-projection test:robot-mixed
pnpm --filter @barocss/cad-projection example:robot-mixed /tmp/cad-projection-robot-tube-subd
```

The pure `examples/robot-mixed-fixture.ts` builder uses the reach pose and retains the same custom camera: position `[340, -420, 300]`, target `[65, 0, 65]`, up `[0, 0, 1]`. The output remains one 1400 × 1100 image with 50-pixel padding and `hiddenLines: false`.

The two rerouted C2 cubic NURBS cable paths (seven poles each) generate real hollow tubes through the kernel's annular `sweepSolid` operation. Default outer radius is 1.6 mm (diameter 3.2 mm), inner radius 0.9 mm (diameter 1.8 mm), and wall thickness 0.7 mm. Both ends have annular rims and an open bore. End tangents follow the mating Y-face normal, and annular cuts lie 0.4 mm inside the cap or cover. The two elbow ports have separate centers with explicit wall clearance; their full outer disks fit inside the mesh cover face. Paths and circular profiles are sampled into a faceted B-rep; this is physical wall geometry, not an exact analytic swept surface. Source paths are construction data and are not drawn as thin centerlines over the tubes.

The original gripper box is replaced by a genuine closed quad SubD cage passed to `subdBrep`. The recorded source family is `subd`; the resulting projection item is a native B-rep. Support loops preserve the flange and jaw attachment faces while rounding the housing. The previous robot fixture did not include a SubD part; this version adds one explicitly.

The curved upper-link guard with four UV vent openings and the indexed-mesh elbow cover remain attached. The guard is an unthickened surface. Output counts are 23 B-reps (including two tube solids and one SubD-generated housing), zero free Curve items, one trimmed Surface, and one raw Mesh: 25 items total. Generator counts and source paths are recorded separately from output representation counts.

The example writes `robot-tube-subd-camera.png`, `.svg`, and `robot-tube-subd-receipt.json` in a new output directory. The receipt includes tube radii, diameters, walls, annular end conditions, actual SubD cage data, camera, item coverage, source-generator counts, visible/hidden counts, and sampling diagnostics. It adds no captions, numbers, legend, or surface fills. Tests check genus-one closed walls, actual cap triangles that exclude the bore and cover the annular wall, endpoint radii, genuine SubD provenance and cage, separate embedded ports, hidden annular end-cut edges in the assembled camera, visible ink for both tubes and the housing, one unchanged camera, no dashed output, and image dimensions. This visual fixture makes no engineering or collision certification claim.

To inspect illustrative SubD face guides and native tangent joins with the same camera and hidden lines still off:

```sh
pnpm --filter @barocss/cad-projection example:robot-mixed /tmp/cad-projection-robot-tube-subd --face-guides
```

This saves separate `robot-tube-subd-face-guides-camera.png` / `.svg` and `robot-tube-subd-face-guides-receipt.json` files. The default command and its existing filenames remain unchanged. For complete guide curves, add `--continuous-guides`; this enables guides and saves separate `robot-tube-subd-face-guides-continuous-*` files. Both receipts record `projectionFlags` and `render.faceGuideStyle`; the camera, 1400 × 1100 size, 50-pixel padding, and `hiddenLines: false` are unchanged.

## Selective color fills

Set `fills` during projection to color selected parts or faces. This is an optional illustration layer beneath all outlines and face guides. Hidden lines remain off unless enabled at render time. Omitting `fills`, or passing `fills: []`, preserves the existing projection and rendered output.

```ts
// Mixed scenes select an item by its stable ID. Omit face to color the whole part.
const highlighted = projectGeometry(items, {
  camera,
  faceGuides: true,
  fills: [{ item: 'housing', color: '#dbeafe' }],
});
await writeFile('highlighted.svg', renderSvg(highlighted));
await writeFile('highlighted.png', await renderPng(highlighted));

// Native B-rep convenience functions select the input body index.
const face = brep.faces[0];
const selectedFace = projectBreps([brep], {
  view: 'iso',
  fills: [{ bodyIndex: 0, face: face.name ?? face.id, color: '#dbeafe' }],
});
```

Both one-view and four-view functions accept fills. Colors must use six hexadecimal digits (`#rrggbb`). A face selector accepts the native face name or ID; use IDs from the current B-rep. Missing or ambiguous bodies, items, or faces, invalid colors, and selections without supported area geometry are errors. The last matching selector sets the color for each face. Free curves and deliberately hidden items cannot receive a fill.

Unselected geometry still occludes selected areas. Selected color therefore cannot show through a foreground part or cover a real hole. SVG contains vector paths, not an embedded image. PNG uses the same visible polygon regions on the CPU. Fills use the shared tessellation and its approximation limits, including for raw surfaces, meshes, and SubD output. They do not convert sampled geometry into exact analytic boundaries.

To color the robot hand pale blue while keeping short face-guide strokes, the existing camera, and hidden lines off:

```sh
pnpm --filter @barocss/cad-projection example:robot-mixed /tmp/cad-projection-robot-highlight --highlight-hand
```

This writes separate `robot-tube-subd-highlight-hand-camera.svg`, `.png`, and `robot-tube-subd-highlight-hand-receipt.json` files. The receipt records the fill selector and rendering options. The image is 1400 × 1100 with 50-pixel padding. The camera remains position `[340, -420, 300]`, target `[65, 0, 65]`, and up `[0, 0, 1]`. Add `--continuous-guides` only to inspect full guide curves; that comparison uses a separate filename.

## Robot reducer gripper

```sh
pnpm --filter @barocss/cad-projection example:robot-reducer /tmp/cad-projection-robot-reducer
pnpm --filter @barocss/cad-projection test:robot-reducer
```

This separate example adds an open inspection frame, a native spur-gear pair, shafts, fasteners, guide rods, and opposed gripper jaws to the mixed robot. The inspection front is physically open so the gear teeth remain visible with hidden lines off. The housing is pale blue and the drive gear is orange; other parts use line drawings. The fixture records native gear specifications, placement checks, and geometry checks. It is a posed mechanism example, without a certified motion or load model.

The output uses the same custom camera: position `[340, -420, 300]`, target `[65, 0, 65]`, and up `[0, 0, 1]`. Both images are 1400 × 1100 with 50-pixel padding, short illustrative face guides, and `hiddenLines: false`. The example writes `robot-reducer-camera.png` / `.svg`, `robot-reducer-gripper.png` / `.svg`, and `robot-reducer-receipt.json`. The gripper image changes only the viewport bounds; it retains the complete projected scene, including all jaw, gear, and arm occlusion. Images contain no labels or legend.

This example sets `segmentsPerQuarter: 12` for visibility and fill tessellation. The actual bearing-envelope models omit the small corner rounding to keep this illustration within the explicit fill-work budget. Their bore, outer diameter, and width remain specified native geometry. All 56 parts, generated gears, and threaded fasteners remain in the scene.

Fill clipping has separate CPU and storage limits. The measured 56-part scene needs about 14.7 million vertex operations and 12.6 million spatial candidate visits; both work caps are 16 million. Resident spatial-grid references, including retained-piece references, are capped at 2 million. Triangle input, triangle-pair, and fragment caps remain 200,000, 2 million, and 200,000. Exceeding a cap fails explicitly; it does not produce a successful partial illustration.

The receipt includes build, projection, and rendering times; part coverage; visible and hidden ink counts; selected face colors; visible vector fill counts; and image color-pixel counts. Fills and curve visibility retain the sampling limits described above. The original robot examples and their output names are unchanged.

This fixture exercises `extrude`, `hole`, `rectangular-relief`, `difference`, `spurGear`, `threadSolid`, and `bearingEnvelope`, plus the retained swept tubes, SubD housing, trimmed raw surface, and raw mesh. B-rep input support does not certify every modeling operation or parameter chain. This fixture does not exercise standalone `fillet`, `chamfer`, or `loft` operations.

The [implementation and coverage plan](./IMPLEMENTATION_PLAN.md) tracks this reducer example first, then the remaining operation groups in order.

## Fillet, chamfer, and loft examples

Run the cases in order, or select one case:

```sh
pnpm --filter @barocss/cad-projection example:operations fillet /tmp/cad-projection-operations
pnpm --filter @barocss/cad-projection example:operations chamfer /tmp/cad-projection-operations
pnpm --filter @barocss/cad-projection example:operations loft /tmp/cad-projection-operations
pnpm --filter @barocss/cad-projection example:operations all /tmp/cad-projection-operations
pnpm --filter @barocss/cad-projection test:operations
pnpm --filter @barocss/cad-projection check:coverage
```

With no arguments, the example uses `all` and `/tmp/cad-projection-operations`. Use an operation name or `all` before an output directory. Unknown operations and flags are errors. The `all` mode builds and renders fillet, then chamfer, then loft, without parallel work.

Each case uses an actual native modeling operation. The fillet rounds one vertical box corner with radius 3 mm. The chamfer cuts three selected box edges at 1 mm. The loft joins a 20 × 20 mm square at Z = 0 to a 10 × 10 mm square at Z = 12. Native changed-face selectors provide optional color beneath the original outlines. These bounded examples do not certify every edge selection, radius, section family, or feature chain.

The main image uses the existing custom camera, position `[340, -420, 300]`, target `[65, 0, 65]`, and up `[0, 0, 1]`. It is 900 × 700 with 40-pixel padding. Each case also writes an explicit front/top/right/isometric sheet at 1000 × 1000 and the same custom-camera view at 320 × 240. Hidden lines are off in every output; hidden pieces remain in the projection data. Images contain no labels or legend.

For each operation name, the example writes `<name>-camera.png` / `.svg`, `<name>-four.png` / `.svg`, `<name>-small.png` / `.svg`, and `<name>-receipt.json`. Receipts include native geometry checks, volume oracles, changed-face IDs, projection bounds, analytic-arc and sampled-polyline counts, visible/hidden counts, selected fills, timings, and input-immutability checks. SVG uses vector paths and CPU PNG uses the same prepared geometry. Analytic fillet arcs remain analytic where the kernel supplies them; fill visibility remains tessellation-based.

The [operation coverage ledger](./OPERATION_COVERAGE.md) records tested cases and refusals. Its machine-readable data is in [operations-coverage.json](./operations-coverage.json).

## Boolean examples and result semantics

```sh
pnpm --filter @barocss/cad-projection example:booleans planar-union /tmp/cad-projection-booleans
pnpm --filter @barocss/cad-projection example:booleans planar /tmp/cad-projection-booleans
pnpm --filter @barocss/cad-projection example:booleans analytic /tmp/cad-projection-booleans
pnpm --filter @barocss/cad-projection example:booleans facet /tmp/cad-projection-booleans
pnpm --filter @barocss/cad-projection example:booleans authored /tmp/cad-projection-authored-booleans
pnpm --filter @barocss/cad-projection example:booleans all /tmp/cad-projection-booleans
pnpm --filter @barocss/cad-projection example:booleans semantics /tmp/cad-projection-booleans
pnpm --filter @barocss/cad-projection test:booleans
```

Select one case ID, `planar`, `analytic`, `facet`, `authored`, `all`, or `semantics` before an output directory. No arguments means `all` in `/tmp/cad-projection-booleans`. Unknown names and flags fail explicitly. The fixed order is `planar-union`, `planar-difference`, `planar-intersect`, then `analytic-difference`, `analytic-union`, `analytic-intersect`, then `facet-difference`, `facet-union`, `facet-intersect`. The six `authored-analytic-*` and `authored-facet-*` cases follow in difference, union, intersection order for each family.

The planar group uses authored `evaluateCadPart` features. The analytic group calls `booleanAnalytic` directly. The facet group calls `facetBoolean` on an actual gridded facet cube and native curved tools; its results can retain both facet and parametric faces. The `authored` group uses actual `evaluateCadPart` sketch/extrude or mesh/revolve inputs for six distinct curved/facet cases. Its receipts retain complete authored features, actual operand bounds and face families, Boolean profile counts, source dispatch predicates and final representation. Profile counts alone do not identify an engine. These routes have separate coverage records. The examples do not claim that arbitrary Boolean inputs, contacts, or feature chains are supported.

Each nonempty main case writes `<id>-camera`, `<id>-four`, and `<id>-small` in SVG and PNG, plus `<id>-receipt.json`. Dimensions and padding match the operation examples: 900 × 700 / 40, 1000 × 1000 / 40, and 320 × 240 / 16. The custom camera is unchanged, hidden lines are off, and images have no labels. Union results are pale blue, differences orange, and intersections pale green. This optional whole-result color does not identify which faces changed.

Receipts record the native route, analytic volume formula and tolerance, actual volume and topology, original inputs, input preservation, sample-point oracles, projection counts, and approximation notes. Recognized analytic circles remain vector arcs. Facet cut rims can be sampled polylines even where the adjoining tool face is analytic. Test containment probes use the actual output tessellation at points away from boundaries; they are sampled checks, not a new exact CSG classifier.

The `all` mode then runs the semantic controls. `semantics` runs only those controls: disjoint algebra, empty operands, full removal, a two-body cut in one output, a genuine native empty B-rep, and explicit native refusals. Valid solid or empty controls write one camera SVG/PNG and a receipt. Expected refusals write a receipt with the native error and no success image. Authored `outputs: []` and a lower-level `outputs: [emptyBrep]` retain distinct output counts.

### Explicit empty projection results

```ts
const empty = projectGeometry([
  { id: 'intersection-result', kind: 'empty', reason: 'The native Boolean returned no material.' },
]);
// empty.complete === true; empty.coverage[0].status === 'empty'
await writeFile('empty.svg', renderSvg(empty));
await writeFile('empty.png', await renderPng(empty));
```

An explicit empty item requires a nonempty textual reason. It is distinct from a hidden item and has no `skipped` flag. A native B-rep is also accepted as an empty scene result when it passes `checkBrep` and all seven topology arrays are empty. Vertex-only or invalid partial topology is not discarded as empty. Both one-view and four-view scenes retain these empty receipts and render a blank white image without substitute geometry. Empty items cannot receive a fill. Missing input arrays, `projectGeometry([])` and `projectBreps([])`, still fail; an absent request is not an authored empty result.

The six authored representatives passed actual native checks and camera/four-view image review. This covers only those fixed inputs; other Boolean contacts, parameters and chains remain pending. Native physical-input equivalence to a direct-engine example does not require identical image bytes when native identities or sampling order differ. Same-input CLI/API images must agree; the previous nine images must remain unchanged. Its scoped proof and final frozen-source checks are recorded outside git at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/authored-booleans` after execution.

## Short authored chain examples

```sh
pnpm --filter @barocss/cad-projection example:chains extrude-hole-fillet /tmp/cad-projection-chains
pnpm --filter @barocss/cad-projection example:chains all /tmp/cad-projection-chains
pnpm --filter @barocss/cad-projection test:chains
```

The fixed order is `extrude-hole-fillet`, `boolean-fillet`, `loft-rotate`, `sweep-rotate`. No arguments selects `all` and `/tmp/cad-projection-chains`. Each case uses actual authored `evaluateCadPart` outputs. Native geometry and operation provenance are checked before projection; the round sweep has a solid circular section. The loft and sweep cases apply a rigid X quarter-turn about `[1,2,3]`.

Each writes `<id>-camera`, `<id>-four` and `<id>-small` SVG/PNG plus `<id>-receipt.json`. Sizes/padding are 900 × 700 / 40, 1000 × 1000 / 40 and 320 × 240 / 16. The custom camera remains `{position:[340,-420,300],target:[65,0,65],up:[0,0,1]}`; hidden lines are off and there are no labels. Receipts separate native input preservation, authored feature preservation across projection and native projection-input preservation. They retain native geometry/identity proofs, actual profile counters, approximation notes and measured timings. A missing loft/placement profile counter does not imply that the operation was bypassed.

The four bounded chain representatives passed actual native checks and reviewed production images after scoped native contour corrections. Source plans and existing standalone or mixed-representation tests do not establish complete chain coverage. The scoped native/image checks and final frozen-source outcome belong to `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/chains`. All other operation variants and chains remain separately pending.

### Native circular contour scope

The kernel can retain a whole circular contour at a smooth native join when it verifies the complete rational circle and both incident supports. This includes the admitted view-tangent circular boundaries used by these chain examples. The additional actual-curve-point visibility probe is narrower: a certified outer torus equator, with view parallel to its axis. Inner, cap and meridian cases keep the earlier chord-probe path. Native curve intervals remain unchanged. This does not turn every smooth join into a visible line.

A separate native torus witness can reject a hidden part of a sampled internal contour only after its retained chart and topology pass the private certificate. It keeps the original drawn contour points and every triangle/foreign occluder test. A real visible cusp remains visible; short strokes are not removed merely because they look unusual. Unsupported or partial charts do not gain this qualification.

One native projection call shares a 2-million-unit circular work cap across all input B-reps. It covers coefficient checks and certified rim queries, including the existing 64/128-unit query costs. Each candidate reserves capacity for its initial tests and then its actual visibility transitions. If optional query capacity is insufficient, the complete candidate uses the existing chord visibility predicate before output; all spent work remains charged. Actual cap exhaustion, invalid reservations and genuine errors fail explicitly. Torus self-visibility has a separate 2-million-unit cap per native projection call. These limits preserve the geometry tolerances and the stated approximation limits. Fill boundaries remain tessellated vector polygons shared by SVG and CPU PNG. The independent black-outline evidence checks actual projected pieces, SVG strokes and black PNG pixels at fixed physical samples; it is separate from fill coverage and is a finite check.

## Same-camera mixed chain example

```sh
pnpm --filter @barocss/cad-projection example:mixed-chain /tmp/cad-projection-mixed-chain
pnpm --filter @barocss/cad-projection test:mixed-chain
```

The example accepts one optional output directory. It rejects flags and extra positional arguments. It writes `mixed-chain-camera`, `mixed-chain-four` and `mixed-chain-small` in SVG/PNG, plus `mixed-chain-receipt.json`. Sizes/padding are 900 × 700 / 40, 1000 × 1000 / 40 and 320 × 240 / 16. The custom camera stays `[340,-420,300]` toward `[65,0,65]`, with Z up and hidden lines off. There are no labels.

The next bounded example combines the actual loft→rotate→two-copy linear-pattern result with a free Curve,a UV-trimmed Surface and a raw indexed Mesh through the existing scene API. It keeps the fixed camera and hidden lines off. The actual bounded native, physical mixed-visibility and camera/four/small image checks passed.

This repetition invokes a native Boolean that rebuilds opaque IDs. It preserves measured face names such as`L.top` and`L.top@1`; deterministic current name/ID maps and selector equivalence must be checked on the actual result. A pre-pattern ID is stale and must not silently select a new face. This is one count2/spacing30 pattern variant,not every pattern mode. Physical UV-window, line/color occlusion, item identity, input preservation and actual Node SVG/PNG checks cover this one scene. The full frozen-source result is recorded at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/mixed-chain/validation/validation-receipt.json`.

Internally generated fill rings can remove exact adjacent/cyclic repeated points and exactly reversible backtracking spurs. This cleanup keeps the existing coordinates, nonzero region and signed area, with work charged to the existing limit. It uses no distance threshold. The public manual-polygon checks remain strict. The mixed example exposed a nonzero triangle with a zero-area spur; removing the whole polygon would lose valid vector geometry. Its exact coordinate/edge proof and original failed render are preserved with the external evidence.

## Eight authored feature examples

```sh
pnpm --filter @barocss/cad-projection example:features mirror /tmp/cad-projection-features
pnpm --filter @barocss/cad-projection example:features placement /tmp/cad-projection-features
pnpm --filter @barocss/cad-projection example:features pattern /tmp/cad-projection-features
pnpm --filter @barocss/cad-projection example:features face-edit /tmp/cad-projection-features
pnpm --filter @barocss/cad-projection example:features all /tmp/cad-projection-features
pnpm --filter @barocss/cad-projection test:features
```

The ordered case IDs are `mirror`, `scale`, `linear-pattern-touching`, `linear-feature-pattern`, `rectangular-feature-pattern`, `offset-face`, `replace-face` and `delete-face-heal-bore`. No arguments selects `all` and `/tmp/cad-projection-features`. Unknown cases, flags and extra arguments fail explicitly. Each case writes `<id>-camera`, `<id>-four` and `<id>-small` SVG/PNG plus `<id>-receipt.json`, at 900 × 700 / 40, 1000 × 1000 / 40 and 320 × 240 / 16 pixels/padding. The fixed custom camera and hidden lines off remain unchanged. Images contain no labels.

These inputs use the actual authored evaluator and cached `reevaluate` prefix appends. Receipts keep the full input document, qualified feature ID/kind, final operation/output IDs, native proof, invalid controls and measured timings. The scale case qualifies feature `k: scale` within its input, then ends with `r: rotate`. A qualified feature need not be the final operation. Blue selects every actual native output; it does not mark changed faces.

All eight bounded inputs passed actual native geometry, operation-specific identity and reviewed CPU image checks. The full frozen-source result is recorded separately in `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/features/validation/validation-receipt.json`. The touching three-bore body pattern is separate from the already qualified disjoint two-copy loft pattern. Native operations may retain topology/support references or rebuild opaque IDs. Only the observed per-case contract is recorded. Healing a sole cylindrical bore does not imply arbitrary-face deletion. Other modes, parameters and feature combinations remain untested.

## Standalone generators — pending

The next source-selected inputs are stepped sleeve coupling, two-groove V pulley, open flat belt, filleted rack, 17-tooth sprocket, flat-follower cam, open-end-style spring and one whole straight bevel gear. Each is a literal standalone authored document evaluated once. No `reevaluate` or prior-operation identity is implied. These eight variants remain pending in the ledger until actual native and CPU image proof.

The actual native reports, ideal/numerical oracle and fit limits stay separate. Cam curves, including dwells, use a 0.002 mm cubic fit. The open-end-style spring is still a closed solid with end discs; its 0.0002 mm source fit is not the relative volume tolerance 4e-4. The single bevel gear has spherical ends and fitted flanks; its numerical oracle does not certify mating contact or manufacturing. Fitted curves retain approximation diagnostics. Exact vectors apply only to genuinely recognized carriers.

A current cam finding required a narrow native cubic-by-linear extrusion contour certificate. The repaired three-size cam output passed bounded review; the native geometry and ordinary occluders were retained. This is not general smooth-seam restoration. The spring still has a visibility issue under investigation. Native-UV refinement experiments are not a production fix or a passed generator stage.

The separate kernel contour milestone `575f37eac` includes the bounded cam certificate and certified convex outer cylinder-rim front probe. Its fresh compatibility receipt is stored outside the repository at `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/kernel-contours/audit/final-audit-summary.json`. The milestone does not complete the generator gallery. A standalone bevel trial has preliminary native/three-size review; spring visibility remains unresolved in production. Exact-field and C0 partition experiments remain external research.

## Independent body-operation examples — bounded pass

Four bounded inputs passed separate qualification: a tagged Y-axis revolve,an open-box shell,a flat both-side thicken and a positive10° one-wall draft. Their portable literal inputs retain exact source provenance. Only the revolve comes from conformance JSON; the other three expand admitted kernel test helpers. The thicken result is genuinely mesh-backed; the draft is the actual native Boolean result. The shell must retain its trimmed open mouth and floor.

These four exact variants passed native geometry,physical line/fill witnesses,reviewed camera/four/small outputs and independent frozen-source package/packed checks. The final record is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/body-operations/validation/final-check-summary.json`. Preliminary external trials remain separate historical observations. Shell/draft cached append checks use actual previous objects; no universal opaque-ID retention or STEP round-trip is claimed. This independent stage does not resolve Spring or complete the eight-generator gallery.

Fixture source may be saved in a tested checkpoint while its final image qualification remains pending. Such a checkpoint does not certify the eight-generator gallery or resolve the known Spring visibility failure. Each bounded body's final result is recorded separately from source inclusion and from a release.

## Literal internal gear

```sh
pnpm --filter @barocss/cad-projection example:hardware r12b-internal-m2-z40 /tmp/cad-projection-hardware
```

This independent example retains the complete literal m2/z40 internal-gear input and all actual one-shot native outputs. It writes camera (900 × 700), four-view (1000 × 1000) and small (320 × 240) SVG and CPU PNG with hidden lines off and whole-output blue. Native rational circular boundaries remain vectors; the involute flanks are fitted cubics. The schematic root warning and `manufacturingValidated=false` remain explicit. Only this internal-gear case is qualified.

The four focused tests and 184 fresh package tests passed, with types, builds and actual packed CPU consumers. All six image bytes equal the accepted external baseline. Forty native TOP tip arcs also passed a separate SVG parser and PNG checks at main and small sizes. Strict ES2022 consumers require no DOM. The final record is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/hardware/internal-gear-package/validation/final-check-summary.json`. This qualification covers only this literal case; unresolved Spring and other hardware generators remain separate.

## Bounded opaque fill capacity

Opaque fill work permits 500,000 input triangles. Generated fragments and output polygons each have a 250,000 limit; these are two counters with the same ceiling, not a combined sum. Other work limits and raw mesh/UV adapter limits are unchanged. Exceeding a limit fails explicitly, without a successful partial fill.

When every input triangle has the same defined normalized color, active targets stream through the shared normalization and polygon mapping. All normalized triangles are validated before output work. Mixed colors and unselected opaque triangles retain the existing clipping path and output order. This adds no exact visibility, SVG compaction or manufacturing guarantee.

The measured Wheel has 404,464 triangles and 202,380 output polygons. This does not guarantee capacity for arbitrary assemblies. Its known black line fragments remain unresolved; color capacity does not qualify the WormWheel feature or pending generator gallery.

The applied policy passed 47 focused and 211 whole-package tests, strict types/build/inventory, six Agent image comparisons, 67 Model drawing/printing tests and 96 selected prior color-image comparisons. Actual packed CPU Wheel outputs match four reference bytes and strict ES2022 imports require no DOM. The final record is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/fill-capacity/validation/final-check-summary.json`. Historical code-policy and PDF findings remain failures, not fresh passes.

### Connector literal

`pnpm --filter @barocss/cad-projection example:hardware r12c-connector-usb-c-opening /tmp/connector-example` runs the complete four-feature panel/opening/insert document. Both native outputs are retained. The CLI writes camera, four-view, small, TOP main and TOP small SVG/PNG files (ten files). The blind pocket floor touches the insert at Z=3.8 mm; lateral gaps are 0.045/0.08 mm. This is a row-defined envelope, with no electrical, fit, manufacturing or STEP certification. The literal passed fresh package construction, 214 package tests, packed Node/noDOM checks and all ten accepted connector image-byte comparisons. Other modes remain pending.

### Stepped shaft literal (bounded approximate scope)

`pnpm --filter @barocss/cad-projection example:hardware r12c-shaft-steps-fillets /tmp/shaft-example` keeps the full original shaft and all actual native output. Camera/four/small and TOP/FRONT/RIGHT main/small produce 18 SVG/PNG files without duplicate camera aliases. Native circles remain vectors. RIGHT generated silhouettes follow `POLYLINE_APPROXIMATION`: the reviewed whole-chain geometric envelope is at most 0.02120460 mm for this fixed case. Chamfer spurs, fillet-seat microgaps and a terminal backtrack remain. Exact continuous RIGHT outlines and all-mode accuracy remain unqualified. Small upper-chamfer pixels prove aggregate ink only; native/SVG owners remain distinct.

The shaft literal passed fresh owning construction, 10 focused hardware tests, strict six-file types/lint, 217 package tests, types/build/coverage and packed Node/noDOM checks. All 34 images across the three hardware literals match accepted bytes. Independent exact witnesses and the separate RIGHT whole-chain/serialized-SVG/CPU checks retain the limits above. Record: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/hardware/shaft-package/validation/final-check-summary.json`.


### Bearing 6204 literal (qualified bounded scope)

The exact `r12c-bearing-6204-seat` literal passed fresh owning construction with all seven authored features and all three native outputs `s`, `h` and `b`. The command is `pnpm --filter @barocss/cad-projection example:hardware r12c-bearing-6204-seat /tmp/bearing-example`. Camera/four/small, TOP main/small and selected-bearing camera main/small produce fourteen SVG/PNG files. All bodies remain opaque in selected-bearing views.

The 13 focused hardware tests, strict seven-file types/lint, 220 whole-package tests, package types/build/coverage, four fresh packed physical runtime tests and strict ES2022/noDOM consumers passed without GPU or browser APIs. All 48 SVG/PNG files across the four literal hardware cases match accepted bytes, including all 14 bearing files. Prior CAD HLR59/Sweep7 and Model67 checks plus six Agent images are reused through exact source/runtime identity; not rerun for this example. The six historical policy findings and PDF golden failure remain unpassed.

Native tensor-product quarter rounds, complete trims/pcurves, sensed normals, actual contact intervals and valid rigid controls retain their reviewed criteria. Public live mass-provider observations and direct q12 clone mass measurements remain separate. The physical checks bind native source owners and rays before raw visible intervals, separate SVG parsing and CPU pixels: custom camera, default four views, 24 TOP station-circle probes, material and selected-bearing R20 occlusion controls. Removing either actual foreground body exposes the same fixed bearing target in the negative scene. The small restored lower-housing-rim pixel is aggregate ink only; exact native/raw/SVG ownership is still required. Grazing/affine and sampled-contour limitations remain open.

The literal calls `seatedBearing` and `bearingEnvelope` indirectly through the authored evaluator. This bounds those routes to this assembly; it does not qualify their standalone option matrices. The missing housing outer shoulder warning, `notForStructuralCalculation=true` and shaft `manufacturingValidated=false` remain explicit. No fit, load, manufacturing, STEP, general torus/arc or all-mode qualification is claimed. Record: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/hardware/bearing-package/validation/final-check-summary.json`.

## Five authored operation regressions

The existing conformance documents for `sheet-base`, `sheet-contour`, `frame-member`, `split-face` and `decimate` now have bounded native-to-Projection smoke evidence. Each full input retains all actual outputs and the original source output checks, then uses the same custom camera, quality 12, opaque fills and hidden-lines-OFF main/small CPU images. A separate split-face material check selects only its actual left top face, with unchanged visibility geometry.

Development tests read the owning conformance JSON directly; no new public runtime API or shipping fixture copy is introduced. Fresh validation passed six focused tests and 226 full Projection tests, strict new-test types, changed-test lint, package types/build and coverage for 78 kinds / 748 exports. This does not qualify other modes, exact continuous silhouettes, STEP round-trip or manufacturing. Existing source flat-report checks are numerical metadata regressions only. See `OPERATION_COVERAGE.md` and `operations-coverage.json` for the exact cases, current evidence and remaining limits.

The scoped final evidence is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/five-authored-projections-429448405/final-check-summary.json`. Prior CAD HLR (59) / Sweep (7), Model (67), six Agent images, and the prior packed four-case / 48-image strict ES2022/noDOM checks are reused through exact source/runtime identity; they were not rerun for these examples. Known historical policy/PDF failures remain not passed.

The exact membership/hash reuse record is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/five-authored-projections-429448405/compatibility-reuse.json`.

## Original compound operation variants

The original cone-isocline, PCB enclosure, holed L bracket and angle-heel member documents passed bounded source predicates and fixed-camera main/small rendering without dropping any authored features or outputs. Their four added development regressions preserve the original five strict final-feature checks and reuse the same CPU renderer. Fresh validation passed all ten focused tests and 230 full Projection tests, strict changed-test types, changed-file lint, package types/build and coverage for 78 kinds / 748 exports.

The only new primary-kind scope is the four relief members and four flange members inside the exact 17-feature PCB document with final `n16` output. Full feature/profile records, original native/flat predicates and the complete result support that compound scope. It does not qualify standalone or all-mode relief/flange calls, direct builders, exact visibility, STEP or manufacturing. The simpler primary inputs and existing failure states remain preserved.

The exact cases and compound scopes are recorded in `OPERATION_COVERAGE.md`. Final evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/original-four-variants-65432c9d7/final-check-summary.json`. Prior CAD/Model/Agent and packed-consumer checks remain source-qualified reuse, not new executions.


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

## Scoped owning-core validation

The local branch uses narrow owning source hunks from D2236 `7ca0375c`, D2237 `1ad01968` and D2241 `02db82bd`, preserving existing local fallback/context. Independent algorithm candidates were not adopted. Initial nine fixed native cases and 39 kernel tests passed. The original blind document passed four modes with 24 SVG/PNG files; its prior radial-line failure remains recorded history. Broad validation passed all 237 Projection tests, Model 67, six exact Agent images/metadata, and fresh source-removed packed Node/ES2022/no-DOM consumers. Focused 16 is reused only through byte-identical type erasure and exact 439 runtime source identity. Six historical code-shape findings remain failures; PDF checks were not run.

Only the exact blind primary is promoted at this stage: 40 current-pass, 29 not-run, six historical-only, three recorded-pass. No new public API/schema/export is added. At that checkpoint, generic non-GP issue 776 and representation/visibility limits and independently unproved parametric-lineage details remain outside this closure. Evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/owning-core-public-165da252f/final-check-summary.json`.

The existing robot example also passed fresh local session 70349: complete=true, partial=false, coverage 56, with all scene occluders retained. Root viewed full and gripper-zoom PNGs at the unchanged custom camera and hiddenOFF settings. Runtime and example source bytes stayed exact. This adds no primary feature or general NURBS qualification. Images: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/owning-core-public-165da252f/robot/images`.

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


## Facet9 external saved classifier/display supplement

A later external saved-data phase passed 18/18 fake controls and checked all 1935 original callback8 classifier reports. The 1935 rows comprise 593 inside, 1338 outside, three on and one original refusal; they are not 1935 successful returns. Every row is retained without treating a 3D outside result as projected empty space. Every one of the 593 actual `inside` returns was bound to its unchanged world point, exact queried B-rep, unique original producer, and both actual single/four requests. All 593 passed aggregate opaque-fill checks in the original custom-single and TOP raw documents, and all 593 TOP pixels were RGB-qualified and nonwhite. No inside row failed or was dropped. Three actual display bindings were used. Of the inside pixels, 592 are blue and one is dark ink [68,72,81] at the unchanged near-edge box point [10,9.9999999,2.5]. This is intentional material-or-ink acceptance, not a flat-blue or interior-clearance guarantee. These samples do not qualify every image of all 36 producer groups.

The two fixed void controls remain separate: frame `f` at [0,0,1] passed empty TOP raw fill and white RGB; box `b` at [30,5,2.5] passed empty TOP raw fill but lies outside the TOP viewport. The box result is `RAW_ONLY_OUTSIDE_TOP_VIEWPORT`, with no pixel read or RGB qualification. Points were not moved or clamped. The frozen pre-image rule requires EVERY actual original inside report; neither witness criteria nor original points were changed after image review. Original loop inputs and skips remain unchanged.

This saved-only phase added zero native queries, projections or renders and performed no replay. Source/input-after and all 1329 runtime/dist hashes remained exact. It is weak Number aggregate fill/RGB consistency with original classifier reports, not an independent classifier-correctness, continuous-visibility, stroke-clearance, pixel-owner, private-state, exact-arithmetic, physical or whole-image proof. Nonwhite material-or-ink is not exclusive body ownership. The observed maximum RSS, 523485184 bytes, is a measurement rather than a memory ceiling. No repository CI/helper flag, sparse CI, primary row or operation count changes. All 78 primary rows/counts 40/28/6/3/1, 748 exports and 16 families remain unchanged, as do Band #861 and Loft 042/#820. Sphere #862 remains unresolved; these interior samples do not qualify its outline. The earlier Facet checkpoint's `NOT_EXECUTED_SOURCE_PENDING_NOT_ADOPTED` classifier label remains its historical scope.

External reproduction uses the frozen packet `/tmp/cad-projection-facet9-saved-point-source-7be`, source SHA256 `2dffec551f36ff1283c1e5f7694145ecd199a3a4e8d0ac3409bc55aee2955d3e`, and independent source review SHA256 `6af75232030df33d88e7ebc57bf5221ab5d7b93adb13e6e7121f46f6f2a75475`. Run the following with installed Node 22.19.0 under the existing serial gate, using the pinned saved inputs and a new external output path:

```sh
/Users/user/.volta/tools/image/node/22.19.0/bin/node --test /tmp/cad-projection-facet9-saved-point-source-7be/controls.mjs
/Users/user/.volta/tools/image/node/22.19.0/bin/node /tmp/cad-projection-facet9-saved-point-source-7be/supplement.mjs /absolute/new/facet9-report.json 2dffec551f36ff1283c1e5f7694145ecd199a3a4e8d0ac3409bc55aee2955d3e
```

The bounded saved report has SHA256 `da1499fe14ea77119462e49140c445956cb38eee87738e75ffc4edb49383b8c4`. Durable evidence: `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/4edc40817-facet9-all-inside-saved-consistency (inventory SHA256 a82d8f8c677c431bc37d090b7b87e6be86f78431059e03b227a65b89e3829f33)`. Final bounded review: `/tmp/cad-projection-facet9-saved-point-peer-7be/actual-result-1/ACTUAL_RESULT_REVIEW.json (SHA256 2ba244d643e1c6117fbb12f8fa15199ad5017ffacdabea4582d22fc87b7b95b7)`.


## Complete original SubD14 pipeline checkpoint

The complete original `packages/barocss-cad/test/subd.test.mjs` (SHA256 `5a9fd26d9eba80c121d1fd581877b6e81fa7fa6b03d5cfcc73aa3032639b0ffd`) retains all fourteen callbacks, late helpers, original loops/cages, refinement-five/six cases, expected refusals and original performance criteria, including warm below half cold. Nine mechanical source spans adapt five static imports, three awaited imports and one source URL; their full inverse preserves the original module. The actual SubdError class and one canonical public/private/builtin module graph are retained. No public export, original native input, extra validation/discovery query, geometry repair, quality or cap is added or changed.

The fresh live publication-shaped stage passed all fourteen original callbacks and 55 measured groups: three models with four ordered outputs, 31 public direct B-reps, six private build results, fourteen original outward meshes and one internal tessellation-wrapper mesh. The fifteen mesh groups retain five sheets and ten solid meshes. All 41 B-rep occurrences remain actual references. All 110 raw documents and 330 SVG/CPU PNG assets returned, saved and validated. Sixty-two producer attempts and 2006 retained original call rows include 1941 reports; two selector invocations retain counters/throw references only, giving 2008 original imported invocations overall. Three awaited bindings, two exact original STEP returns and the actual UTF-8 fixture text are retained; exchange and fixture returns were saved before caller checks. No added parse/reimport, replay, discovery query or replacement geometry is used.

Root passed 27/27 fake controls and strict all-conformance declarations/tests, focused public 1/1 with strict types, and fresh full Projection 387/387 with library types/build/coverage. Source-after remained exact, with production443/dist886 bytes unchanged. The focused test is not a durable native capture. The separate live capture passed native memory acceptance, persistence, inventory and source guards. Its native before/after own-descriptor data match at logical SHA256 `256266d62ed4d86d3c50cf251b5e7185d525ad68230a635c00589502e995bc3f`, 253061477 logical bytes; this does not prove private Map/cache/URL/internal-slot equivalence. A saved-integrity audit passed 165 PNG, 165 SVG and 226 wire-record checks, without parsing every wire JSON or proving geometry. Camera [340,-420,300], target [65,0,65], up Z, q12, blue fills and hiddenOFF remain unchanged.

The fresh source-removed packed Node/strict ES2022/no-DOM consumer passed the complete original owner and all 55 measured groups, 110 documents and 330 assets with source-after exact and unchanged production443/dist886 bytes. A separate saved comparison found all 330 new SVG/PNG files byte-exact to accepted live output and all 110 diagnostic raw JSON documents complete. The actual original UTF-8 fixture text is byte-exact (SHA256 d4b6c6bf78ba9c542447e3a7e3dac44e4a3f5248ac6901dce7f70be92660ab34). Both new STEP texts differ only in their original FILE_NAME timestamp spans [91,110] and [88,107], with complete prefixes/suffixes equal. Original files remain unmodified; there was no normalization or replay. All 2754 prior SVG/PNG files are byte-exact; 3553 of 3558 prior files match exactly. The five exceptions are the STEP file-caller receipt's fresh directory/input fields, two Sew STEP timestamps, one Mesh4 STEP timestamp and one Facet STEP timestamp. Each STEP exception is limited to FILE_NAME timestamp bytes with complete prefixes/suffixes equal. The saved comparison added no native query or render and is artifact integrity, not geometric or whole-image qualification.

The original pipe-clamp result at callback13/producer call1999/group52 has 424 native faces with literal surface.kind "surface"; this is not a facets or independently proved SubdSurface-kind claim. Saved review retained 101 raw edges and 107 pieces. All 62 visible coordinate arrays equal the actual SVG numerically, with no face-guide edges or explicit ink:false suppression. The selected left interval, original-52-brep/clamp.patch384_0~sil0, is already a three-point hidden middle polyline in raw HLR, so hiddenOFF omits it. Its endpoint separation is 15.168511292844073 pixels; this is not a minimum-gap measurement or proof of native curve meeting, incorrect occlusion, cause, common cause, fix, regression or main-branch reproduction. The bore observation remains unresolved, and group53's outward-mesh image is separate and unanalyzed. Drawing quality remains UNQUALIFIED. A bounded diagnostic was added under existing [#820](https://github.com/barocss/cad/issues/820#issuecomment-7267029564), without opening a new cause issue or transferring conclusions from other cases. Return/save/validation success is not proof of complete contours or the whole image. No sparse CI, physical, exact, whole-image or primary operation qualification follows. All old 78 primary rows/counts 40/28/6/3/1, 748 exports, sixteen families and quality scopes remain unchanged; Band #861, Loft 042/#820 and Facet sphere #862 retain their recorded scopes. Earlier native-only SubD statements remain historical checkpoint descriptions.

Repeat the package controls and public test with `pnpm --filter @barocss/cad-projection test subd14-control subd14-public` using installed Node 22.19.0. This test is memory acceptance, not the separate file-backed native capture. The separate diagnostic archive is `/Users/user/Documents/ChatGPT/cad-projection-evidence-20261128/operations/695dbb462-subd14-clamp-outline-diagnostic-v2` (inventory SHA256 `bcf845c3ede99ed03f4dfcb290e967e65c272ef685009f6267b08fd95f875339`). Complete live and packed receipts are retained externally at `/tmp/cad-projection-subd14-live-driver-source-next/final-695dbb46/bound/actual-1/receipt.json` and `/tmp/cad-projection-subd14-public-root-work-4edc4081/consumer-actual-1/receipt.json`; the saved comparison is `/tmp/cad-projection-subd14-public-root-work-4edc4081/packed-integrity-actual-1/receipt.json`. The final post-commit full archive is a later archival step, not a qualification claimed here.
