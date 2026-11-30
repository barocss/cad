# D2372 — Project the original facet silhouette

## Decision

Use the original triangle edges for the Drawing outlines of native facet regions. A shared triangle edge contributes when it joins an oriented front-facing triangle to a non-front-facing one. Across a region split, require opposite coedges of the same B-rep shell and an exact shared mesh segment. Keep the existing triangle visibility tests for the owning body and other bodies. This is P2, rows 11 and 30, [issue #862](https://github.com/barocss/cad/issues/862).

## Reproduction and results

- Base `07cb674d789c23a92f22a794db212cfd912a26d3`, Node 22.19.0. Replayed both original fixtures from `packages/barocss-cad/test/facet-brep.test.mjs`: the 528-triangle sphere and the sphere with a native cylindrical Hole and 28,658 output triangles. Both pass strict B-rep checks. The camera is position `[340,-420,300]`, target `[65,0,65]`, up `[0,0,1]`, q12, hidden lines off. PNG is 900×700 with 40 px padding.
- The three gaps reproduce at 16.953, 14.467 and 6.071 px. Independent native ray checks put a real front triangle 0.848, 1.400 and 0.089 mm in front of the corresponding old interpolated silhouette points. The new outlines cover all 40 and 278 projected hull edges of the two original models. Native B-rep data and tessellated positions, indices and face records match the base. Before/after SVG and CPU PNG use the same inputs and camera.
- A 2×2×1 mm foreign box covers the selected outline segment when it is in front. The same box leaves the segment visible behind the sphere.
- Actual headed desktop Chrome Studio. Open both editable projects, use Drawing with hidden lines off, inspect the actual worker results and capture the rendered sheets. In the standard isometric view the base facet strokes miss the original mesh perimeter. All 40 and 256 projected hull edges are covered after the change. Save with the toolbar and open the saved bytes in fresh browser contexts. The four Drawing projections, strict shape digests and facet vertex streams match for each reopened project. The screenshots use a 3:1 preview scale, which displays the existing sheet-fit notice.

## Validation

- PASS — `node scripts/tool.mjs build` in the CAD package and `node --test --test-concurrency=3 test/facet-brep.test.mjs test/brep-hidden-line.test.mjs test/brep-hidden-facet-outline.test.mjs`, 23/23. Changed-file ESLint, Model types and Studio production build pass. Five focused Model Drawing files pass 15 tests.
- PASS — Node 22.19.0 runs 3,474 kernel tests in 461.6 s. 3,472 pass, zero fail and two existing tests are skipped.
- FAIL — `node packages/barocss-cad/scripts/code-shape.mjs --check` reports 21 inherited diagnostic entries, zero new or increased entries.
- NOT_RUN — Mobile, external CAD readers, PDF conformance and general NURBS contour quality. Explicit triangle outlines retain the resolution of the source mesh. Near-grazing classification uses a floating-point threshold. The selected contour tests do not qualify every nonconvex or mirrored model.

Evidence is kept outside Git. The GitHub issue carries the before/after and reopened scenes. The first mechanical CAD baseline remains eight of ten accepted scenarios. Whole-CAD completion is unmeasured.
